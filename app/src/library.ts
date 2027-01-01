// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the open folder's images as the engine's in-memory library reports them,
// and their thumbnails
import { commands } from "./commands";
import { listen } from "@tauri-apps/api/event";
import { fetchImmichThumb } from "./immich";
import { settings } from "./settings";
import { t } from "./i18n";
import type { FolderSource } from "./folderSource";
import { bitmapAspectRatio } from "./aspectRatio";

export type Exif = {
  maker: string; model: string; lens: string;
  body_serial?: string; // absent in older cached entries and Immich search results
  exposure: number; aperture: number; iso: number; focal_length: number;
  exposure_bias: number; focus_distance: number; datetime: string;
  crop_factor?: number; // 0 or absent when not recorded
  // the file's modified time, sent only when there is no capture time
  file_datetime?: string;
  capture_time_raw?: string;
  capture_offset?: string;
  file_width?: number;
  file_height?: number;
};

export function usableLensLabel(value?: string | null): string {
  const lens = value?.trim() ?? "";
  return /^(?:n\/a|none|unknown|\(unknown\)|other lens|manual lens|unknown lens.*|unknown \(.*|no lens.*|0x[0-9a-f]+|[0-9 .+()\/\-]*)$/i.test(lens)
    ? "" : lens;
}

// when a photo was taken, for its order and the date filters: its file's
// modified time when the camera recorded none. "YYYY:MM:DD HH:MM:SS", or ""
export const takenAt = (i: Known) => i.exif.datetime || i.exif.file_datetime || "";

export type MetadataIncomplete = {
  metadata_incomplete?: boolean | null;
  metadata_incomplete_fields?: string[] | null;
};

// An older engine reports only the boolean. Automatic writes fail closed for
// that reply; a new reply's field IDs let unrelated valid fields keep working.
export function metadataFieldIncomplete(image: MetadataIncomplete, ...fields: string[]): boolean {
  const listed = image.metadata_incomplete_fields;
  if (listed?.some((field) => fields.includes(field))) return true;
  return image.metadata_incomplete === true && !listed?.length;
}

// The engine's ID for a value the Metadata panel or a preset can replace.
export function metadataFieldId(field: string): string | null {
  if (["title", "description", "creator", "publisher", "rights", "notes", "lens_override"].includes(field))
    return `metadata.${field}`;
  if (field === "capture_time" || field === "captureTime") return "exif.datetime";
  if (field === "rejected") return "rating";
  return ["rating", "labels", "location", "keywords"].includes(field) ? field : null;
}

// A successful explicit edit replaces that field, not the other unreadable
// ones. Without field IDs the old boolean stays, so automatic writes still
// fail closed until a fresh meta reply arrives.
export function clearedMetadataFields(image: MetadataIncomplete, writes: string[]): Partial<MetadataIncomplete> {
  const listed = image.metadata_incomplete_fields;
  if (!listed?.length) return {};
  const replaced = new Set(writes.map(metadataFieldId).filter((field): field is string => !!field));
  const remaining = listed.filter((field) => !replaced.has(field));
  if (remaining.length === listed.length) return {};
  return {
    metadata_incomplete: remaining.length ? true : null,
    metadata_incomplete_fields: remaining.length ? remaining : null,
  };
}

const METADATA_ERROR_LABELS: Record<string, string> = {
  "metadata.title": "dialogs.metadata.field.title",
  "metadata.description": "dialogs.metadata.field.caption",
  "metadata.creator": "dialogs.metadata.field.creator",
  "metadata.publisher": "dialogs.metadata.field.publisher",
  "metadata.rights": "dialogs.metadata.field.copyright",
  "metadata.notes": "dialogs.metadata.field.notes",
  "metadata.lens_override": "dialogs.metadata.exif.lens",
};

// The engine keeps this error stable and machine-readable. Only its field IDs
// are translated; a rollback/recovery suffix stays attached. Other errors and
// their text are returned unchanged.
export function metadataErrorText(error: unknown): string {
  const text = String(error);
  const suffixFrom = (at: number) => {
    const rest = text.slice(at), semicolon = rest.indexOf(";");
    return semicolon < 0 ? "" : rest.slice(semicolon).trimEnd();
  };
  const encoding = /engine reply was not valid UTF-8/.exec(text);
  if (encoding) return t("app.status.engineReplyEncoding")
    + suffixFrom(encoding.index + encoding[0].length);
  const match = /unreadable metadata fields: ([a-z0-9_., -]+?)(?=\s*(?:;|$))/i.exec(text);
  if (!match) return text;
  const fields = match[1].split(", ").map((id) => {
    const label = METADATA_ERROR_LABELS[id];
    return label ? t(label) : id;
  }).join(", ");
  return t("app.status.metadataSaveError", { fields }) + suffixFrom(match.index + match[0].length);
}

export type ImageEntry = MetadataIncomplete & {
  localIndex?: { assetId: string; variantId: string; subject: string };
  // a search result known from the Library Index alone, whose drive may be away
  indexOnly?: boolean;
  imgid: number;
  media_kind?: "photo" | "video" | null;
  video_fingerprint?: string | null;
  location?: { latitude: number; longitude: number; elevation?: number | null } | null;
  path: string;
  filename: string;
  derived_from?: string | null;
  rating: number;     // 0-5
  rejected: boolean;
  labels: number;     // bits: red 1, yellow 2, green 4, blue 8, purple 16
  edited: boolean;
  width: number;
  height: number;
  exif: Exif;
  keywords?: string[];  // darktable's tags, "|" between levels (absent on Immich results)
  metadata?: Partial<Record<"title" | "description" | "creator" | "publisher" | "rights" | "notes" | "lens_override", string>> | null;
  version_name?: string | null;
  // darktable's version of the file: Lightroom's virtual copies are every
  // version but the lowest, which is the original (absent on Immich results)
  version?: number;
  copy?: boolean;
  morfphotoPreview?: boolean | null;
  // an Immich search result (immich.ts): the server's asset, and the file on
  // this computer when its external library is here too; mappedPath is where
  // that file would be, there or not
  remote?: { assetId: string; originalPath: string; localPath: string | null; mappedPath?: string };
};

// an image as the folder's last read found it (open_folder's snapshot),
// shown before this read has reached it; the engine's imgid comes then
export type Known = Omit<ImageEntry, "imgid">;

// The XMP keyword is shared by Immage, morfPhoto and Immich; keep it language-independent.
export const PICK_KEYWORD = "Pick";
export const isPicked = (photo: Pick<ImageEntry, "keywords">) => photo.keywords?.includes(PICK_KEYWORD) ?? false;
// a known image's thumbnail in the ThumbLoader, until it has an imgid
// a thumbnail shown before its photo was listed, found to be current
const SAME_THUMB = Symbol("same thumbnail");
export const knownKey = (i: Known) => `${i.version ?? 0}:${i.path}`;

export { LABEL_COLORS } from "./starRating";

// with `recursive`, the photos of its subfolders too, as Lightroom's
// Include Photos from Subfolders. `onBatch` hears each batch as the engine
// reads it, with how far it has got, and once before the first with every
// file to be read (`files`, in the order they will come). before that, for
// a folder read before, it hears what the last read found (`known`). `skip` lists
// subfolders taken off the folder tree, left out of `recursive`. `onSource`
// hears, after the photos of a folder under the morfPhoto mapping are out,
// whether its drive is offline and whether they are the local copy of the
// catalog (folderSource.ts). opening
// another folder stops this one, which then rejects with "superseded"
let folderToken = 0;
export async function openFolder(path: string, recursive = false, skip: string[] = [],
                                 onBatch?: (images: ImageEntry[], done: number, total: number, files?: string[],
                                            known?: Known[], syncedThumbnails?: boolean) => void,
                                 onSource?: (source: FolderSource) => void,
                                 onSkipped?: (names: string[]) => void,
): Promise<ImageEntry[]> {
  const token = ++folderToken;
  type Progress = { token: number; done: number; total: number; images: ImageEntry[]; files?: string[]; known?: Known[]; syncedThumbnails?: boolean };
  // as JSON in a string: an event runs as script in the page, and rows written
  // out in it take many times longer to read than JSON.parse does
  const off = await listen<string>("folder-progress", (e) => {
    const p = JSON.parse(e.payload) as Progress;
    if (p.token === token && token === folderToken) onBatch?.(p.images, p.done, p.total, p.files, p.known, p.syncedThumbnails);
  });
  const offSource = await listen<FolderSource & { token: number }>("folder-source", (e) => {
    const { token: from, ...source } = e.payload;
    if (from === token && token === folderToken) onSource?.(source);
  });
  try {
    if (token !== folderToken) throw "superseded";
    const reply = await commands.openFolder(path, recursive, skip, token);
    if (token !== folderToken) throw "superseded";
    onSkipped?.(reply.skipped ?? []);
    return reply.images;
  } catch (e) {
    if (token !== folderToken) throw "superseded";
    throw e;
  } finally {
    off();
    // the event follows the rows, and may land just after the reply
    window.setTimeout(offSource, 1500);
  }
}

// a folder's photos by capture time, as Lightroom's default sort. the
// engine's "YYYY:MM:DD HH:MM:SS" sorts as text; a photo without one goes by
// its file's time (takenAt), photos with neither go last, and ties keep the
// name order the folder was read in
const editSource = (path: string) => path.replace(/-Edit(?=\.tiff?$)/i, "");
// a file byCaptureTime may set beside its source rather than at its own time
export const isDerived = (i: Known) => !!i.derived_from || editSource(i.path) !== i.path;

export function byCaptureTime<T extends Known>(images: T[]): T[] {
  const sorted = [...images].sort((a, b) => {
    const p = takenAt(a), q = takenAt(b);
    return !p || !q ? Number(!p) - Number(!q) : p < q ? -1 : p > q ? 1 : 0;
  });
  if (!sorted.some(image => image.derived_from || editSource(image.path) !== image.path)) return sorted;

  const photos = new Map<string, T[]>();
  for (const image of sorted) {
    if (!photos.has(image.path)) photos.set(image.path, []);
    photos.get(image.path)!.push(image);
  }
  const derived = new Set<string>();
  const children = new Map<string, string[]>();
  for (const [path, versions] of photos) {
    const source = versions.find(image => image.derived_from)?.derived_from ?? editSource(path);
    if (source === path || !photos.has(source)) continue;
    derived.add(path);
    if (!children.has(source)) children.set(source, []);
    children.get(source)!.push(path);
  }
  for (const paths of children.values()) paths.sort().reverse();

  const anchors = new Map<string, T>();
  for (const path of children.keys()) {
    if (derived.has(path)) continue;
    const versions = photos.get(path)!;
    anchors.set(path, versions.find(image => !image.copy) ?? versions[0]);
  }
  const result: T[] = [];
  for (const image of sorted) {
    if (derived.has(image.path)) continue;
    const anchor = anchors.get(image.path);
    if (!anchor || takenAt(image) !== takenAt(anchor)) {
      result.push(image);
      continue;
    }
    if (image !== anchor) continue;
    result.push(anchor);
    for (const copy of photos.get(image.path)!) {
      if (copy !== anchor && takenAt(copy) === takenAt(anchor)) result.push(copy);
    }
    const pending = [...children.get(image.path)!];
    while (pending.length) {
      const path = pending.pop()!;
      const versions = photos.get(path);
      if (!versions) continue;
      photos.delete(path);
      for (const version of versions) result.push(version);
      for (const child of children.get(path) ?? []) pending.push(child);
    }
  }
  for (const image of sorted) {
    if (derived.has(image.path) && photos.has(image.path)) result.push(image);
  }
  return result;
}

// byCaptureTime's list turned newest first. What sits together stays together, in
// its order: a file's versions and pair, the files made from it, and an open
// stack's (`stackOf`). Photos without a time still go last
export function newestFirst<T extends Known>(images: readonly T[], stackOf: (image: T) => string | undefined = () => undefined): T[] {
  const blocks: T[][] = [], undated: T[] = [];
  let pairs = new Set<string>(), paths = new Set<string>(), stack: string | undefined;
  for (const image of images) {
    if (!takenAt(image)) { undated.push(image); continue; }
    const pair = pairKey(image.path), key = stackOf(image);
    const joins = blocks.length > 0 && (pairs.has(pair) || (key !== undefined && key === stack)
      || paths.has(image.derived_from ?? editSource(image.path)));
    if (joins) blocks[blocks.length - 1].push(image);
    else { blocks.push([image]); pairs = new Set(); paths = new Set(); }
    pairs.add(pair); paths.add(image.path); stack = key;
  }
  return [...blocks.reverse().flat(), ...undated];
}

// the photos read so far and the known ones not yet read, in the order the
// read will end with, so a known cell keeps its place when its photo is
// read. the read ones go first: they are the folder's first files, so ties
// keep the folder's order
export const withKnown = (read: ImageEntry[], unread: Known[]) => byCaptureTime<ImageEntry | Known>([...read, ...unread]);

// the file's kind as the filmstrip's badge and the type filter name it:
// its extension, but every raw format is "RAW"
const NOT_RAW: Record<string, string> = {
  jpg: "JPEG", jpeg: "JPEG", jpe: "JPEG", tif: "TIFF", tiff: "TIFF", heic: "HEIF", heif: "HEIF", hif: "HEIF",
  png: "PNG", avif: "AVIF", webp: "WEBP", jxl: "JXL", exr: "EXR", pfm: "PFM", ppm: "PNM", pgm: "PNM",
  pnm: "PNM", gif: "GIF", j2k: "JPEG 2000", jp2: "JPEG 2000", qoi: "QOI", bmp: "BMP",
};
const VIDEO_EXTENSIONS = new Set(["mov", "mp4", "m4v", "mts", "m2ts", "avi", "webm", "mkv"]);
export const isVideo = (item: Pick<Known, "media_kind" | "filename">) =>
  item.media_kind ? item.media_kind === "video" : fileKind(item.filename) === "VIDEO";

export const fileKind = (filename: string) => {
  const ext = filename.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "";
  return VIDEO_EXTENSIONS.has(ext) ? "VIDEO" : NOT_RAW[ext] ?? "RAW";
};

// the file's extension as Find's File type lists it, upper case: ORF, DNG,
// JPG (also .jpeg and .jpe) and TIFF (also .tif). fileKind stays the
// coarser name, and a saved filter's older "RAW" or "JPEG" still matches
export const fileExt = (filename: string) => {
  const ext = filename.match(/\.([^.]+)$/)?.[1].toUpperCase() ?? "";
  return ext === "JPEG" || ext === "JPE" ? "JPG" : ext === "TIF" ? "TIFF" : ext;
};
// whether a file passes a list of ticked types: one of its extension, its
// kind ("RAW" is every raw format) or, from older saved filters, its kind name
export const kindsInclude = (kinds: string[], filename: string, kind = fileKind(filename)) =>
  !kinds.length || kinds.includes(fileExt(filename)) || kinds.includes(kind);

// a camera's RAW+JPEG (or RAW+HEIF) pair shares its folder and name; this
// is that shared part, the same for both files
export const pairKey = (path: string) => path.replace(/\.[^./\\]+$/, "").toLowerCase();
// what stacks behind a raw: its JPEG or HEIF, and an OM System / Olympus
// .ORI (the original frame kept beside a High Res Shot's .ORF), which is a
// raw of its own when alone
export const isCompanion = (name: string) => {
  const kind = fileKind(name);
  return kind === "JPEG" || kind === "HEIF" || /\.ori$/i.test(name);
};
// a raw that others can stack behind
export const isPrimaryRaw = (name: string) => fileKind(name) === "RAW" && !/\.ori$/i.test(name);

// the name endings Immage gives the files it makes from a raw: AI Denoise,
// generative removal and both in one, numbered when the name was taken
const GENERATED_SUFFIX = /(?:_raw-denoise|-removed|-enhanced)(?:_([1-9]\d*))?$/;

export type StackFile = { path: string; filename: string; copy?: boolean };
// one photo's files: the camera original, the DNGs Immage made from it (the
// most finished first) and the rest (JPEG, HEIF, .ORI)
export type StackGroup<T> = { original: T; finished: T[]; others: T[] };

// the stacks of a list, each with more than one file. linear: folders reach
// 140,000 photos
export function stackGroups<T extends StackFile>(images: readonly T[]): StackGroup<T>[] {
  // a name's only primary raw; null when it has several, which stack nothing
  const raws = new Map<string, T | null>();
  for (const i of images) {
    if (i.copy || !isPrimaryRaw(i.filename)) continue;
    const k = pairKey(i.path);
    raws.set(k, raws.has(k) ? null : i);
  }
  // the original a generated file's name leads back to: the shortest stem with
  // a raw, so a chain resolves to the root even with a step of it deleted
  const rootOf = (i: T, key: string) => {
    if (!/\.(dng|jpe?g)$/i.test(i.filename)) return null;
    let found: { original: T; steps: number; enhanced: boolean; number: number } | null = null;
    let stem = key, steps = 0, enhanced = false, number = 0;
    for (let m; (m = GENERATED_SUFFIX.exec(stem));) {
      if (!steps) number = Number(m[1] ?? 0);
      enhanced ||= m[0].startsWith("-enhanced");
      stem = stem.slice(0, m.index);
      steps++;
      const original = raws.get(stem);
      if (original) found = { original, steps, enhanced, number };
    }
    return found;
  };
  type Ranked = { file: T; steps: number; enhanced: boolean; number: number };
  const groups = new Map<T, { ranked: Ranked[]; others: T[] }>();
  for (const i of images) {
    // a virtual copy stands alone, as Lightroom shows one
    const primary = isPrimaryRaw(i.filename);
    if (i.copy || (!primary && !isCompanion(i.filename))) continue;
    const key = pairKey(i.path);
    const root = rootOf(i, key);
    let original = root?.original ?? (primary ? i : null);
    if (!original) {
      const beside = raws.get(key);
      original = beside ? rootOf(beside, key)?.original ?? beside : null;
    }
    if (!original) continue;
    let group = groups.get(original);
    if (!group) groups.set(original, group = { ranked: [], others: [] });
    if (i === original) continue;
    if (primary && root) group.ranked.push({ file: i, ...root });
    else group.others.push(i);
  }
  const out: StackGroup<T>[] = [];
  for (const [original, { ranked, others }] of groups) {
    if (!ranked.length && !others.length) continue;
    ranked.sort((a, b) => Number(b.enhanced) - Number(a.enhanced) || b.steps - a.steps || b.number - a.number);
    // the camera's own JPEG before one made from the raw
    others.sort((a, b) => pairKey(a.path).length - pairKey(b.path).length);
    out.push({ original, finished: ranked.map((r) => r.file), others });
  }
  return out;
}

export const groupFiles = <T>(g: StackGroup<T>): T[] => [...g.finished, g.original, ...g.others];

// the file a collapsed stack shows: the most finished DNG that passes, else the
// original; a JPEG or HEIF never. `originalOnly`: an Auto Cull, which works on
// the original
function coverOf<T>(g: StackGroup<T>, passes: (i: T) => boolean, originalOnly: boolean): T | undefined {
  return originalOnly ? (passes(g.original) ? g.original : undefined) : [...g.finished, g.original].find(passes);
}

// with versions stacked: cover -> the files behind it. a stack none of whose
// raw or DNG passes is left out, so its files show alone
export function coverPartners<T extends StackFile & { imgid: number }>(
  groups: readonly StackGroup<T>[], passes: (i: T) => boolean,
): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const g of groups) {
    const cover = coverOf(g, passes, false);
    if (cover) out.set(cover.imgid, groupFiles(g).filter((i) => i !== cover));
  }
  return out;
}

// original -> every other file of its stack, whatever the filters say
export function originalPartners<T extends StackFile & { imgid: number }>(
  groups: readonly StackGroup<T>[],
): Map<number, T[]> {
  return new Map(groups.map((g) => [g.original.imgid, [...g.finished, ...g.others]]));
}

// the files a stack's cover hides
export function behindCover<T extends StackFile>(
  groups: readonly StackGroup<T>[], passes: (i: T) => boolean, originalOnly = false,
): Set<T> {
  const out = new Set<T>();
  for (const g of groups) {
    const cover = coverOf(g, passes, originalOnly);
    if (cover) for (const i of groupFiles(g)) if (i !== cover) out.add(i);
  }
  return out;
}

// Auto Cull stacks the local files behind the original
export function cullStackPartners(images: ImageEntry[]): Map<number, ImageEntry[]> {
  return originalPartners(stackGroups(images.filter((i) => !i.remote)));
}

// the stem a stacked file takes when its original is renamed to `stem`: its own
// ending after the original's name stays, so it stays in the stack
export function renamedStem(stem: string, originalName: string, filename: string): string {
  const bare = (name: string) => name.replace(/\.[^.]+$/, "");
  const from = bare(originalName), own = bare(filename);
  return own.toLowerCase().startsWith(from.toLowerCase()) ? stem + own.slice(from.length) : stem;
}

const SUBFOLDERS_KEY = "immage.includeSubfolders";
export function loadIncludeSubfolders(): boolean {
  try { return settings.get(SUBFOLDERS_KEY) === "1"; } catch { return false; }
}
export function storeIncludeSubfolders(on: boolean) {
  try { settings.set(SUBFOLDERS_KEY, on ? "1" : "0"); } catch { /* not kept */ }
}

// The local engine takes a square request and rounds it up to a mipmap.
const JUSTIFIED_THUMB_SIZES = [450, 900, 1200, 1600];
const MORFPHOTO_THUMB_SIZES = [800, 1600, 2400];
const SAVED_BATCH = 200; // photos asked about at once (skipSaved)
const FULL = 0.85;       // of the memory for thumbnails: the rest of the folder stays on disk
const THUMB_SIZE = 240; // device pixels; the engine picks the next cached size up

// an image as darktable's thumbnail pipe renders it, edits and all, at the
// cached size next up from this one. given its entry, the thumbnail is also
// kept on disk for fetchCachedThumb(). `background`: no one waits on it (off
// screen, rendered ahead), so a photo it must import first waits behind the
// imports the user waits on
export async function fetchThumb(imgid: number, size: number, entry?: Pick<ImageEntry, "path" | "version"> & Partial<Known>, proof = false,
  foreground = false, preferSource = false, cameraPreview = false, editedPreview = false,
  background = false): Promise<ImageBitmap> {
  const buf = await commands.thumb(imgid, size, entry?.path ?? null, entry?.version ?? 0, proof, foreground,
    { preferSource, cameraPreview, editedPreview, shared: !!entry && sharedThumb(entry) }, background);
  const head = new DataView(buf, 0, 8);
  const w = head.getUint32(0, true), h = head.getUint32(4, true);
  return createImageBitmap(new ImageData(new Uint8ClampedArray(buf, 8), w, h));
}

// the thumbnail kept on disk for the file as it is now (its sidecar too),
// without the engine; null when there is none
export async function fetchCachedThumb(entry: ImageEntry, size: number, preferSource = false, cameraPreview = false, editedPreview = false): Promise<ImageBitmap | null> {
  const buf = await commands.thumbCached(entry.path, entry.version ?? 0, size, preferSource, cameraPreview, editedPreview);
  return buf.byteLength ? createImageBitmap(new Blob([buf], { type: "image/jpeg" })) : null;
}

// puts a preview in the disk cache without bringing its pixels to the page: nothing when one is there, else a
// render at background priority, which waits behind every thumbnail someone is looking at (culling's read-ahead)
export async function warmThumb(entry: ImageEntry, size: number, preferSource: boolean, cameraPreview: boolean, editedPreview: boolean): Promise<void> {
  const hit = await commands.thumbCached(entry.path, entry.version ?? 0, size, preferSource, cameraPreview, editedPreview);
  if (hit.byteLength) return;
  await commands.thumb(entry.imgid, size, entry.path, entry.version ?? 0, false, false, { preferSource, cameraPreview, editedPreview, cacheOnly: true }, true);
}

// an unedited original in a morfPhoto folder: the server's thumbnail is
// the one to show, and asking for it reads nothing on the share, where the
// disk cache's check (fetchCachedThumb) looks at the file and the engine
// reads it. edits and virtual copies are Immage's to render
const serverThumb = (entry: Known) =>
  !!entry.morfphotoPreview && !entry.edited && !entry.copy && (entry.version ?? 0) === 0;

// an edited photo or virtual copy: the Accelerator may have the thumbnail
// another Immage, or this one, rendered and uploaded. it looks at the photo and
// sidecar on its own disk, so what it has is the edit's as it is now, and
// nothing is read on the share. Rust knows which folders it serves; one it does
// not is not asked about again for a while
const UNSHARED_MS = 60_000;
const unshared = new Map<string, number>(); // folder: when to ask again
const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");
const sharedThumb = (entry: Pick<ImageEntry, "path"> & Partial<Known>) =>
  (!!entry.edited || !!entry.copy || (entry.version ?? 0) > 0) && !((unshared.get(folderOf(entry.path)) ?? 0) > Date.now());

// "current": the copy saved here (`known`) is the edit's as it is now. null:
// the server has none, or is not asked
async function askSharedThumb(entry: Known, size: number, known: boolean): Promise<ImageBitmap | "current" | null> {
  if (!sharedThumb(entry)) return null;
  try {
    const reply = await commands.editedThumbnail(entry.path, entry.version ?? 0, size, known);
    if (reply.byteLength === 1) {
      if (new Uint8Array(reply)[0] === 1) return "current";
      unshared.set(folderOf(entry.path), Date.now() + UNSHARED_MS);
      return null;
    }
    return reply.byteLength ? await createImageBitmap(new Blob([reply], { type: "image/jpeg" })) : null;
  } catch {
    return null;
  }
}
// one to show where there is none yet
const fetchSharedThumb = async (entry: Known, size: number) => {
  const got = await askSharedThumb(entry, size, false);
  return got === "current" ? null : got;
};

// Prefer the offline copy, then the server thumbnail or its on-demand cache.
// `ask` "saved": the copy on this computer or nothing, without the server;
// "changed": the server's where it is another than that copy, else nothing
async function fetchMorfPhotoThumb(path: string, edge: number | null = null, ask: "saved" | "changed" | null = null): Promise<ImageBitmap | null> {
  try {
    const jpeg = await commands.morfPhotoThumbnail(path, edge, ask);
    return jpeg.byteLength ? await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" })) : null;
  } catch {
    return null;
  }
}

// the thumbnail last made of the file, found by its path alone, which on
// a network share is quicker than looking at the file; it may be of the file
// as it was, so it stands in until fetchCachedThumb() or the engine says
export async function fetchKnownThumb(key: string, size: number, morfphoto: boolean): Promise<ImageBitmap | null> {
  const at = key.indexOf(":");
  const buf = await commands.thumbKnown(key.slice(at + 1), Number(key.slice(0, at)), size, morfphoto);
  return buf.byteLength ? createImageBitmap(new Blob([buf], { type: "image/jpeg" })) : null;
}

// the thumbnail of a photo listed without its folder being read (a person's
// page): the Accelerator's where it serves the photo, synced or asked for,
// else the disk's, and only then one the engine makes from the file
export async function fetchListedThumb(entry: ImageEntry): Promise<ImageBitmap | null> {
  const known = () => fetchKnownThumb(knownKey(entry), THUMB_SIZE, false).catch(() => null);
  const ready = serverThumb(entry) ? await fetchMorfPhotoThumb(entry.path) ?? await known()
    : await fetchCachedThumb(entry, THUMB_SIZE).catch(() => null);
  // a file that cannot be read now (its drive is away) keeps the last one made of it
  return ready ?? fetchThumb(entry.imgid, THUMB_SIZE, entry).catch(known);
}

// the engine's thumbnail threads (main.c, _THUMB_THREADS), set in
// Preferences > Performance: two unless set, as a render keeps most of the
// cores; a network drive may do better with fewer reads at once.
// thumb_threads keeps it for the engine's next start too
export const THUMB_THREADS = [1, 2, 3, 4, 6, 8];
export const THUMB_THREADS_DEFAULT = 2;
const THUMB_THREADS_KEY = "immage.thumbThreads";
export function loadThumbThreads(): number {
  try {
    const v = Number(settings.get(THUMB_THREADS_KEY));
    return THUMB_THREADS.includes(v) ? v : THUMB_THREADS_DEFAULT;
  } catch { return THUMB_THREADS_DEFAULT; }
}
export function storeThumbThreads(v: number) {
  try { settings.set(THUMB_THREADS_KEY, String(v)); } catch { /* not kept */ }
  commands.thumbThreads(v).catch(() => {});
}

// fetches thumbnails: those kept on disk (or morfPhoto's) first, several at a time, then
// the rest from the engine, as many at a time as it has threads
// (loadThumbThreads). the engine builds them
// on threads of its own (main.c, _thumb_run), so they come in while a photo
// is edited, and no render waits behind one. past `limit` bytes (the memory budget), those off screen
// longest are let go, and come back from disk when scrolled to.
// a known image's thumbnail goes by its knownKey() until the image has an
// imgid, then stands in for it until checked (fetchKnownThumb)

type Id = number | string;
const CHECKS = 2;

export class ThumbLoader {
  private cache = new Map<Id, ImageBitmap>();
  private bytes = 0;
  // on screen now (show), and when each was last
  private visible = new Set<Id>();
  // Independent owners such as the large-map target strip retain a bitmap
  // without being able to hide the grid's own visibility (or vice versa).
  private retained = new Map<Id, number>();
  private visibleSizes = new Map<number, { size: number; pixels: number }>();
  private attemptedSizes = new Map<number, number>();
  private seen = new Map<Id, number>();
  private clock = 0;
  // asked for and not yet looked for on disk, and those the engine (or
  // Immich) makes: looked for and missed, stale, remote or without an
  // entry. sets keep the order asked and drop one in constant time; a
  // 140,000-photo folder made array filters over the whole queue at every
  // step quadratic. `urgent` are those asked for first, newest first, each
  // still in one of the two; let go once in neither
  private toDisk = new Set<Id>();
  private toEngine = new Set<number>();
  private urgent = new Set<Id>();
  private running = false;
  // engine thumbnails under way, and run() waiting for one to finish
  private inFlight = 0;
  private rendering = new Set<Id>();
  private wake: (() => void) | null = null;
  // the photo in the editor is being worked on: only thumbnails on screen
  // and those asked for first are fetched, the rest of the folder waits.
  // on a computer rendering on its CPU, the engine's thumbnail threads took
  // the cores the photo's own render needed, and every thumbnail that
  // arrived was work for the page
  private held = false;
  holdOffscreen(on: boolean) {
    if (this.held === on) return;
    this.held = on;
    this.progressed();
    this.poke();
    if (!on) void this.run();
  }
  get holding() { return this.held; }
  // the photo opening in the editor: its own thumbnail waits for the
  // engine until its first frame is up, which it would only slow down, and
  // which then stands in for it (App's standInThumb)
  private deferredPath: string | null = null;
  deferEngine(path: string | null) {
    if (this.deferredPath === path) return;
    this.deferredPath = path;
    this.poke();
    if (path === null) void this.run();
  }
  // the defer of this photo's open is over, unless a later open set another
  undefer(path: string) {
    if (this.deferredPath === path) this.deferEngine(null);
  }
  // run() sleeping for want of work it may do wakes to look again
  private poke() {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
  // edited images whose cached thumbnail is out of date; it stays on show
  // until the fresh one is ready, so the filmstrip does not flicker
  private stale = new Set<number>();
  private refreshTimers = new Map<number, number>();
  // known thumbnails standing in for these until the disk or the engine
  // has one of the file as it is now
  private unverified = new Set<number>();
  // known thumbnails whose images have been read: theirs now go by imgid
  private adopted = new Set<string>();
  private knownServerThumbs = new Set<string>();
  // Accelerator thumbnails shown from the copy saved here, each with its size
  // (null: the standard one), until the server is asked whether it has
  // another; and those asked about since the folder opened. only photos on
  // screen are asked about, CHECKS at a time beside the thumbnails loading
  private unchecked = new Map<number, number | null>();
  // our own thumbnails shown by path alone (fetchKnownThumb), each with its
  // size, until the photo is looked at: on a share that takes seconds. checked
  // on screen only, beside those above, so no other thumbnail waits for it
  private unsure = new Map<number, number>();
  private asking = new Set<number>(); // of those, the ones being checked
  // off screen and found to have no saved copy (skipSaved)
  private unsaved = new Set<number>();
  private checked = new Set<string>();
  private checking = 0;
  // the folder's thumbnails asked for since it opened, and those done
  // (loaded, or found to have none), for the progress shown
  private asked = new Set<number>();
  private done = new Set<number>();
  // looked for on disk already; a miss goes to the engine
  private tried = new Set<Id>();
  // a clear() while disk reads are out makes their results another folder's
  private generation = 0;
  // each filmstrip cell hears of its own thumbnail, so one landing redraws
  // that cell rather than the window
  private watchers = new Map<Id, Set<() => void>>();
  private progressWatchers = new Set<() => void>();
  // Ratios survive bitmap eviction so scrolling back does not perturb geometry.
  private aspectRatios = new Map<Id, number>();
  private aspectWatchers = new Set<(id: Id | null) => void>();

  constructor(private entryOf: (imgid: number) => ImageEntry | undefined,
              private limit: () => number,
              private onFailed?: (imgid: number, error: unknown) => void,
              // where a known image's thumbnail comes from, when not the disk alone
              private fetchKnown?: (key: string) => Promise<ImageBitmap | null>) {}

  get(imgid: Id) { return this.cache.get(imgid); }

  private shown(id: Id): boolean { return this.visible.has(id) || this.retained.has(id); }
  private shownIds(): Set<Id> {
    return this.retained.size ? new Set([...this.visible, ...this.retained.keys()]) : this.visible;
  }

  /** Retain one independent owner until its returned release is called. */
  retain(id: Id): () => void {
    this.retained.set(id, (this.retained.get(id) ?? 0) + 1);
    this.seen.set(id, ++this.clock);
    this.checkSaved();
    this.poke();
    let mounted = true;
    return () => {
      if (!mounted) return;
      mounted = false;
      const count = this.retained.get(id) ?? 0;
      if (count <= 1) this.retained.delete(id);
      else this.retained.set(id, count - 1);
    };
  }

  // Reads only observed in-memory dimensions; this does not touch bitmap LRU.
  aspectRatio(id: Id, fallback = 1) {
    const ratio = this.aspectRatios.get(id);
    return ratio ?? (Number.isFinite(fallback) && fallback > 0 ? fallback : 1);
  }

  // `null` means clear() discarded every known ratio.
  watchAspects(on: (id: Id | null) => void) {
    this.aspectWatchers.add(on);
    return () => { this.aspectWatchers.delete(on); };
  }

  private aspectChanged(id: Id, ratio: number) {
    const old = this.aspectRatios.get(id);
    // Ignore sub-half-percent changes from thumbnail pixel rounding.
    if (old !== undefined && Math.abs(old - ratio) <= Math.max(old, ratio) * 0.005) return;
    this.aspectRatios.set(id, ratio);
    this.aspectWatchers.forEach((on) => on(id));
  }

  // `on` is called when the image's thumbnail arrives or is let go
  watch(imgid: Id, on: () => void) {
    let set = this.watchers.get(imgid);
    if (!set) this.watchers.set(imgid, set = new Set());
    set.add(on);
    return () => {
      set.delete(on);
      if (!set.size) this.watchers.delete(imgid);
    };
  }

  // `on` is called as progress() moves
  watchProgress(on: () => void) {
    this.progressWatchers.add(on);
    return () => { this.progressWatchers.delete(on); };
  }

  private changed(imgid: Id) {
    this.watchers.get(imgid)?.forEach((on) => on());
  }

  private progressed() {
    this.progressWatchers.forEach((on) => on());
  }

  requestKnown(images: Known[], syncedThumbnails = false) {
    const ids = images.map(image => {
      const id = knownKey(image);
      if (syncedThumbnails && serverThumb(image)) this.knownServerThumbs.add(id);
      return id;
    });
    this.request(ids);
  }

  // load these, in this order, after anything already asked for first
  request(ids: Id[], first = false) {
    const imageThumbnails = ids.filter(id => {
      if (typeof id === "string") return fileKind(id) !== "VIDEO";
      const entry = this.entryOf(id);
      return !entry || !!entry.remote || !isVideo(entry);
    });
    for (const id of imageThumbnails) if (typeof id === "number") this.adopt(id);
    const wanted = imageThumbnails.filter((id) => !this.rendering.has(id) &&
      (!this.cache.has(id) || (typeof id === "number" && this.unverified.has(id))));
    const queued: Id[] = [];
    for (const id of wanted) {
      if (typeof id === "number") this.asked.add(id);
      // looked for on disk already: a known one has had its only chance,
      // an image goes to the engine
      if (this.toDisk.has(id) || (typeof id === "number" && this.toEngine.has(id))) { /* queued */ }
      else if (!this.tried.has(id)) this.toDisk.add(id);
      else if (typeof id === "number") this.toEngine.add(id);
      else continue;
      queued.push(id);
    }
    if (first && queued.length) this.hurry(queued);
    if (wanted.length) this.progressed();
    void this.run();
  }

  // what waits goes in this order, the grid's when it is turned newest first,
  // and what is not in `ids` after it. a large folder takes so long to load
  // that the end of the queue may not be reached before the folder is left
  reorder(ids: Iterable<Id>) {
    if (this.toDisk.size + this.toEngine.size < 2) return;
    const turn = <T extends Id>(queue: Set<T>, order: Iterable<Id>) => {
      const first = new Set<T>();
      for (const id of order) if (queue.has(id as T)) first.add(id as T);
      for (const id of first) queue.delete(id);
      const rest = [...queue];
      queue.clear();
      for (const id of first) queue.add(id);
      for (const id of rest) queue.add(id);
    };
    const order = [...ids];
    turn(this.toDisk, order);
    turn(this.toEngine, order);
  }

  // these go before the rest of their stage, the first of them first
  private hurry(ids: Id[]) {
    const first = new Set(ids);
    // those queued nowhere are done with
    for (const id of this.urgent) if (this.toDisk.has(id) || (typeof id === "number" && this.toEngine.has(id))) first.add(id);
    this.urgent = first;
  }

  // an image that needs the engine, before the others
  private toEngineFirst(id: number) {
    this.toDisk.delete(id);
    this.toEngine.add(id);
    this.hurry([id]);
  }

  // an image just read takes its known thumbnail, unchecked
  private adopt(id: number) {
    if (this.cache.has(id)) return;
    const entry = this.entryOf(id);
    if (!entry) return;
    const key = knownKey(entry);
    this.adopted.add(key);
    this.visible.delete(key);
    this.retained.delete(key);
    const ratio = this.aspectRatios.get(key);
    if (ratio !== undefined) {
      this.aspectRatios.delete(key);
      this.aspectChanged(id, ratio);
    }
    const bitmap = this.cache.get(key);
    if (!bitmap) return;
    this.cache.delete(key);
    this.cache.set(id, bitmap);
    this.seen.set(id, this.seen.get(key) ?? 0);
    this.unverified.add(id);
    this.changed(id);
  }

  // these came on screen, or went off it
  show(ids: Id[], on: boolean) {
    for (const id of ids) {
      if (on) {
        if (this.held && !this.visible.has(id)) this.poke();
        this.visible.add(id);
        this.seen.set(id, ++this.clock);
      } else {
        this.visible.delete(id);
        if (typeof id === "number") this.visibleSizes.delete(id);
      }
    }
    if (on) this.checkSaved();
  }

  // an Accelerator thumbnail: the copy saved here at once, to be checked
  // once it is on screen (checkSaved), else the server's
  private async fetchServer(id: number, path: string, edge: number | null = null): Promise<ImageBitmap | null> {
    const generation = this.generation;
    const saved = await fetchMorfPhotoThumb(path, edge, "saved");
    if (!saved) return fetchMorfPhotoThumb(path, edge);
    if (generation === this.generation && !this.checked.has(`${id}:${edge}`)) this.unchecked.set(id, edge);
    return saved;
  }

  private checkSaved() {
    if (!this.unchecked.size && !this.unsure.size) return;
    for (const id of this.shownIds()) {
      if (this.checking >= CHECKS) return;
      if (typeof id !== "number" || !this.cache.has(id)) continue;
      const size = this.unsure.get(id);
      if (size !== undefined) {
        // not one an edit is about to replace, which would be asked about over and over
        if (!this.asking.has(id) && !this.refreshPending(id)) this.checkOwn(id, size);
        continue;
      }
      const edge = this.unchecked.get(id);
      if (edge === undefined) continue;
      this.unchecked.delete(id);
      this.checked.add(`${id}:${edge}`);
      const entry = this.entryOf(id);
      if (!entry || !serverThumb(entry)) continue;
      this.checking++;
      const generation = this.generation;
      void fetchMorfPhotoThumb(entry.path, edge, "changed").then((bitmap) => {
        if (!bitmap) return;
        const old = this.cache.get(id), now = this.entryOf(id);
        // not over a larger one that came meanwhile, nor an edit's own
        if (generation === this.generation && old && now && serverThumb(now) && !this.stale.has(id) && !this.refreshTimers.has(id)
            && Math.max(bitmap.width, bitmap.height) >= Math.max(old.width, old.height)) this.keep(id, bitmap);
        else bitmap.close();
      }).finally(() => {
        this.checking--;
        this.checkSaved();
      });
    }
  }

  // whether the photo still is what its saved thumbnail was made of; the
  // engine makes another when it is not, and the old one shows until then
  private checkOwn(id: number, size: number) {
    const entry = this.entryOf(id), shown = this.cache.get(id);
    if (!entry || !shown) { this.unsure.delete(id); return; }
    this.checking++;
    this.asking.add(id);
    const generation = this.generation;
    // not when an edit, or another picture, came meanwhile
    const same = () => generation === this.generation && this.cache.get(id) === shown
      && !this.stale.has(id) && !this.refreshTimers.has(id);
    void (async () => {
      const shared = await askSharedThumb(entry, size, true);
      if (!same()) { if (shared && shared !== "current") shared.close(); return; }
      if (shared) {
        if (shared !== "current") this.keep(id, shared);
        this.unsure.delete(id);
        return;
      }
      const current = await commands.thumbKnownCurrent(entry.path, entry.version ?? 0, size, sharedThumb(entry));
      if (!same()) return;
      if (!current) {
        const bitmap = await fetchCachedThumb(entry, size).catch(() => null);
        if (!same()) { bitmap?.close(); return; }
        if (bitmap) this.keep(id, bitmap);
        else {
          this.attemptedSizes.delete(id);
          this.stale.add(id);
          this.toEngineFirst(id);
          void this.run();
        }
      }
      this.unsure.delete(id);
    })().catch(() => {
      // its drive does not answer: kept as it is
      if (same()) this.unsure.delete(id);
    }).finally(() => {
      this.checking--;
      if (generation === this.generation) this.asking.delete(id);
      this.checkSaved();
    });
  }

  // memory is full, so the rest of the folder is not read into it only to be let
  // go again: off screen, a photo with a saved thumbnail is done, and is read
  // when it is scrolled to. its shape is kept, for the rows of Justified
  private async skipSaved() {
    const ids: number[] = [], photos: { path: string; version: number; server: boolean }[] = [];
    for (const id of this.toDisk) {
      if (ids.length === SAVED_BATCH) break;
      if (this.shown(id) || this.urgent.has(id)) continue;
      // a known one is only a stand-in: it is asked for again on screen
      if (typeof id === "string") { this.toDisk.delete(id); continue; }
      const entry = id >= 0 ? this.entryOf(id) : undefined;
      if (!entry || this.cache.has(id) || this.stale.has(id) || this.tried.has(id) || this.unsaved.has(id)) { this.unsaved.add(id); continue; }
      ids.push(id);
      photos.push({ path: entry.path, version: entry.version ?? 0, server: serverThumb(entry) });
    }
    if (!ids.length) return;
    const generation = this.generation;
    const saved = await commands.thumbsSaved(photos, THUMB_SIZE).catch(() => [] as ([number, number] | null)[]);
    if (generation !== this.generation) return;
    ids.forEach((id, k) => {
      const shape = saved[k];
      if (!shape) { this.unsaved.add(id); return; }
      // it came on screen meanwhile
      if (this.shown(id) || this.urgent.has(id)) return;
      this.toDisk.delete(id);
      if (this.asked.has(id)) this.done.add(id);
      this.aspectChanged(id, shape[0] / shape[1]);
    });
    this.progressed();
  }

  // Keep the standard thumbnail while a visible Justified tile upgrades.
  requestDisplaySize(id: number, pixels: number) {
    const entry = id > 0 ? this.entryOf(id) : undefined;
    if (!entry || entry.remote || isVideo(entry) || !Number.isFinite(pixels)) return;
    const server = serverThumb(entry);
    if (pixels <= (server ? 400 : THUMB_SIZE)) {
      this.visibleSizes.delete(id);
      return;
    }
    const tiers = server ? MORFPHOTO_THUMB_SIZES : JUSTIFIED_THUMB_SIZES;
    const size = tiers.find((tier) => tier >= pixels) ?? tiers[tiers.length - 1];
    this.visibleSizes.set(id, { size, pixels });
    if (this.queueUpgrade(id)) void this.run();
  }

  private upgradeSize(id: number) {
    const target = this.visibleSizes.get(id);
    const bitmap = this.cache.get(id);
    return target && bitmap && Math.max(bitmap.width, bitmap.height) < target.pixels &&
      (this.attemptedSizes.get(id) ?? 0) < target.size ? target.size : undefined;
  }

  private queueUpgrade(id: number) {
    if (this.rendering.has(id) || this.toDisk.has(id) || this.unverified.has(id) ||
        this.refreshTimers.has(id) || !this.upgradeSize(id)) return false;
    this.toEngine.add(id);
    return true;
  }

  // the image was edited: render a fresh thumbnail once edits have paused
  // for a while, as each one is a full render on the shared engine.
  // `stand`: the edit as the editor shows it, shown until then, which lets
  // the render wait longer (`delay`) without an old thumbnail in view
  invalidate(imgid: number, stand?: ImageBitmap, delay = 2000) {
    if (stand) this.keep(imgid, stand);
    window.clearTimeout(this.refreshTimers.get(imgid));
    this.refreshTimers.set(imgid, window.setTimeout(() => {
      this.refreshTimers.delete(imgid);
      this.attemptedSizes.delete(imgid);
      this.stale.add(imgid);
      this.toEngineFirst(imgid);
      void this.run();
    }, delay));
  }

  // how many of the folder's thumbnails are ready, of how many
  progress() { return { done: this.done.size, total: this.asked.size }; }

  // an edit's refresh is waiting or under way, or an engine render is: until
  // that render, the photo's cache names still go by the folder's listing,
  // from before the edit (cache.rs `refresh`)
  refreshing() { return this.refreshTimers.size > 0 || this.stale.size > 0 || this.rendering.size > 0; }
  // the same for one photo: its edit's refresh is waiting or under way
  refreshPending(imgid: number) { return this.refreshTimers.has(imgid) || this.stale.has(imgid) || this.rendering.has(imgid); }

  // its refresh is waiting for its time, not begun
  refreshWaiting(imgid: number) { return this.refreshTimers.has(imgid); }

  clear() {
    this.generation++;
    this.tried.clear();
    this.asked.clear();
    this.done.clear();
    this.cache.forEach((b) => b.close());
    this.cache.clear();
    this.aspectRatios.clear();
    this.aspectWatchers.forEach((on) => on(null));
    this.bytes = 0;
    this.visible.clear();
    this.retained.clear();
    this.visibleSizes.clear();
    this.attemptedSizes.clear();
    this.seen.clear();
    this.toDisk.clear();
    this.toEngine.clear();
    this.urgent.clear();
    this.stale.clear();
    this.unverified.clear();
    this.adopted.clear();
    this.knownServerThumbs.clear();
    this.unchecked.clear();
    this.unsure.clear();
    this.asking.clear();
    this.unsaved.clear();
    this.checked.clear();
    this.refreshTimers.forEach((t) => window.clearTimeout(t));
    this.refreshTimers.clear();
    [...this.watchers.keys()].forEach((id) => this.changed(id));
    this.progressed();
    this.poke();
  }

  // up to eight from `from` still to be looked for on disk, with their
  // entries (none for a known thumbnail). each one looked at leaves
  // toDisk: for the disk, for the engine, or done with
  private nextOnDisk(from: Iterable<Id>): [Id, ImageEntry | null][] {
    const out: [Id, ImageEntry | null][] = [];
    for (const id of from) {
      if (out.length === 8) break;
      if (!this.toDisk.delete(id)) {
        // an urgent one done with, or for the engine
        if (from === this.urgent && !(typeof id === "number" && this.toEngine.has(id))) this.urgent.delete(id);
        continue;
      }
      if (typeof id === "string") {
        // a known one has the disk or nothing
        if (this.tried.has(id) || this.cache.has(id) || this.adopted.has(id)) continue;
        this.tried.add(id);
        out.push([id, null]);
        continue;
      }
      if (this.cache.has(id) && !this.unverified.has(id) && !this.stale.has(id)) continue;
      if (id < 0 || this.tried.has(id) || this.stale.has(id)) { this.toEngine.add(id); continue; }
      this.tried.add(id);
      const entry = this.entryOf(id);
      if (entry) out.push([id, entry]);
      else this.toEngine.add(id);
    }
    return out;
  }

  // the first of `ids` in `set`, letting go of urgent ones queued nowhere
  private firstIn<T extends Id>(ids: Iterable<Id>, set: Set<T>, prune = false): T | undefined {
    for (const id of ids) {
      if (set.has(id as T) && !this.rendering.has(id)
          && !(this.deferredPath !== null && (set as Set<Id>) === this.toEngine && typeof id === "number"
               && this.entryOf(id)?.path === this.deferredPath)) return id as T;
      if (prune && !this.toDisk.has(id) && !(typeof id === "number" && this.toEngine.has(id))) this.urgent.delete(id);
    }
    return undefined;
  }

  private keep(id: Id, bitmap: ImageBitmap) {
    const old = this.cache.get(id);
    if (old) this.bytes -= old.width * old.height * 4;
    this.cache.set(id, bitmap);
    if (typeof id === "number") this.unsure.delete(id);
    const ratio = bitmapAspectRatio(bitmap);
    if (ratio !== undefined) this.aspectChanged(id, ratio);
    if (old && old !== bitmap) old.close();
    this.bytes += bitmap.width * bitmap.height * 4;
    if (typeof id === "number" && this.asked.has(id)) this.done.add(id);
    this.changed(id);
    this.trim();
    this.checkSaved();
  }

  // the computer is short of memory: every bitmap off screen goes, whatever
  // the limit; those on screen stay. they come back from disk when scrolled to
  release() {
    this.trim(0);
  }

  // over the limit, down to 90% of it, so a folder being read does not
  // sort the cache for every thumbnail; never one on screen. a tile's larger
  // picture takes several times a standard one's memory: while those off
  // screen hold over half the limit, the longest unseen of them go first,
  // rather than many standard ones of the rest of the folder
  private trim(limit = this.limit()) {
    if (this.bytes <= limit && limit > 0) return;
    const gone = [...this.cache.keys()].filter((id) => !this.shown(id))
      .sort((a, b) => (this.seen.get(a) ?? 0) - (this.seen.get(b) ?? 0));
    const size = (id: Id) => { const b = this.cache.get(id)!; return b.width * b.height * 4; };
    const large = gone.filter((id) => { const b = this.cache.get(id)!; return Math.max(b.width, b.height) >= JUSTIFIED_THUMB_SIZES[0]; });
    let largeBytes = large.reduce<number>((sum, id) => sum + size(id), 0);
    const first = new Set<Id>();
    for (const id of large) {
      if (largeBytes <= limit / 2) break;
      first.add(id);
      largeBytes -= size(id);
    }
    for (const id of [...first, ...gone.filter((id) => !first.has(id))]) {
      if (this.bytes <= limit * 0.9) break;
      const b = this.cache.get(id)!;
      this.bytes -= size(id);
      this.cache.delete(id);
      // its pixels go now rather than at the next garbage collection, which
      // the small script heap gives WebKit little reason to run. a closed
      // bitmap measures 0 x 0, which the canvases that draw them skip
      b.close();
      // read from disk again when it is next asked for
      this.tried.delete(id);
      if (typeof id === "number") this.attemptedSizes.delete(id);
      this.changed(id);
    }
  }

  private async run() {
    // asleep with nothing it might do (held, or an open's thumbnail put off):
    // what was queued since may be on screen
    if (this.running) { this.poke(); return; }
    this.running = true;
    try {
      while (this.toDisk.size || this.toEngine.size) {
        // Re-evaluate visibility after every await. Visible cache misses render
        // before checking the rest of the folder's disk cache: on screen, the
        // disk then the engine; then the disk, then the engine, those asked
        // for first before the rest
        const shown = this.shownIds();
        let disk = this.nextOnDisk(shown);
        let id = disk.length ? undefined : this.firstIn(shown, this.toEngine);
        if (!disk.length && id === undefined) {
          disk = this.nextOnDisk(this.urgent);
          if (!disk.length && !this.held) {
            const next = this.toDisk.values().next().value;
            if (next !== undefined && !this.unsaved.has(next as number) && this.bytes >= this.limit() * FULL) {
              await this.skipSaved();
              continue;
            }
            disk = this.nextOnDisk(this.toDisk);
          }
        }
        if (disk.length) {
          const generation = this.generation;
          const byPath = new Map<Id, number>();
          const got = await Promise.all(disk.map(async ([id, entry]): Promise<ImageBitmap | null | typeof SAME_THUMB> => {
            try {
              // shown from the folder's snapshot until listed: the same file
              // as the listing names needs no second read and decode. not one
              // that may be the Accelerator's, which shows no local edit
              if (entry && typeof id === "number" && this.unverified.has(id) && this.cache.has(id) && !this.stale.has(id) && !serverThumb(entry)
                  && !this.knownServerThumbs.has(knownKey(entry))) {
                const shared = await askSharedThumb(entry, THUMB_SIZE, true);
                if (shared === "current") return SAME_THUMB;
                if (shared) return shared;
                if (await commands.thumbKnownCurrent(entry.path, entry.version ?? 0, THUMB_SIZE, sharedThumb(entry)).catch(() => false)) return SAME_THUMB;
              }
              if (entry && serverThumb(entry))
                return await this.fetchServer(id as number, entry.path) ?? await fetchKnownThumb(knownKey(entry), THUMB_SIZE, false);
              if (entry) {
                // the one last made of it at once, and checked afterwards
                const wanted = typeof id === "number" ? this.visibleSizes.get(id)?.size : undefined;
                for (const size of this.cache.has(id) ? [] : wanted ? [wanted, THUMB_SIZE] : [THUMB_SIZE]) {
                  const saved = await fetchKnownThumb(knownKey(entry), size, false).catch(() => null);
                  if (saved) { byPath.set(id, size); return saved; }
                }
                return await fetchSharedThumb(entry, THUMB_SIZE) ?? await fetchCachedThumb(entry, THUMB_SIZE);
              }
              const key = id as string;
              if (this.fetchKnown) return await this.fetchKnown(key);
              return await fetchKnownThumb(key, THUMB_SIZE, this.knownServerThumbs.has(key));
            } catch {
              return null;
            }
          }));
          if (generation !== this.generation) continue;
          let any = false;
          disk.forEach(([id], k) => {
            const bitmap = got[k];
            if (bitmap === SAME_THUMB) {
              this.unverified.delete(id as number);
              // edited during the check: the engine renders it again
              if (this.stale.has(id as number)) { this.toEngine.add(id as number); any = true; return; }
              if (this.asked.has(id as number)) this.done.add(id as number);
              this.queueUpgrade(id as number);
              any = true;
              return;
            }
            // a known thumbnail is the disk's or none; the engine has no imgid for it
            if (typeof id === "string") {
              // its image was read meanwhile, and has it from the disk or the engine
              if (!bitmap || this.adopted.has(id)) return;
            } else {
              // none on disk, or an edit while it was read wants a fresh render
              if (!bitmap || this.stale.has(id)) { bitmap?.close(); this.toEngine.add(id); return; }
              this.unverified.delete(id);
            }
            this.keep(id, bitmap);
            if (typeof id === "number") {
              const size = byPath.get(id);
              if (size) this.unsure.set(id, size);
              this.queueUpgrade(id);
            }
            any = true;
          });
          if (byPath.size) this.checkSaved();
          if (any) this.progressed();
          continue;
        }
        if (this.inFlight >= loadThumbThreads()) {
          await new Promise<void>((r) => { this.wake = r; });
          continue;
        }
        id ??= this.firstIn(this.urgent, this.toEngine, true) ?? (this.held ? undefined : this.firstIn(this.toEngine, this.toEngine));
        if (id === undefined) {
          // held, the rest of the folder waits for holdOffscreen(false), a
          // cell coming on screen or a request asked first
          if (this.toEngine.size || this.held) await new Promise<void>((r) => { this.wake = r; });
          continue;
        }
        this.toEngine.delete(id);
        const refresh = this.stale.has(id) || this.unverified.has(id);
        // with no picture to keep on show meanwhile, the size its tile wants is
        // made at once, not after the standard one
        const making = refresh || !this.cache.has(id);
        const size = making ? this.visibleSizes.get(id)?.size : this.upgradeSize(id);
        if (!making && !size) continue;
        this.stale.delete(id);
        this.unverified.delete(id);
        this.inFlight++;
        this.rendering.add(id);
        const work = size && !making
          ? this.fetchUpgrade(id, size)
          : this.fetch(id, !this.shown(id), size, refresh);
        void work.finally(() => {
          this.rendering.delete(id);
          const queued = !this.stale.has(id) && this.queueUpgrade(id);
          this.inFlight--;
          const wake = this.wake;
          this.wake = null;
          wake?.();
          if (queued) void this.run();
        });
      }
      // nothing is queued, so no urgent one is: those served on screen are
      // otherwise left in it
      this.urgent.clear();
    } finally {
      this.running = false;
    }
  }

  private async fetchUpgrade(id: number, size: number) {
    const entry = this.entryOf(id);
    if (!entry) return;
    const generation = this.generation;
    this.attemptedSizes.set(id, size);
    const stillCurrent = () => generation === this.generation && !this.stale.has(id) && !this.refreshTimers.has(id);
    try {
      let bitmap: ImageBitmap | null, byPath = false;
      if (serverThumb(entry)) {
        bitmap = await this.fetchServer(id, entry.path, size);
      } else {
        // by path only over one shown by path: over one known to be right, it
        // could bring back an earlier edit
        bitmap = this.unsure.has(id) ? await fetchKnownThumb(knownKey(entry), size, false).catch(() => null) : null;
        // checked, or replaced, while it was read
        if (bitmap && !this.unsure.has(id)) { bitmap.close(); bitmap = null; }
        byPath = !!bitmap;
        if (!bitmap && stillCurrent()) bitmap = await fetchSharedThumb(entry, size);
        bitmap ??= await fetchCachedThumb(entry, size).catch(() => null);
        if (!bitmap && stillCurrent()) {
          if (!this.visibleSizes.has(id)) {
            this.attemptedSizes.delete(id);
            return;
          }
          bitmap = await fetchThumb(id, size, entry);
        }
      }
      if (!bitmap) return;
      const old = this.cache.get(id);
      if (stillCurrent() && (!old || Math.max(bitmap.width, bitmap.height) > Math.max(old.width, old.height))) {
        this.keep(id, bitmap);
        if (byPath) { this.unsure.set(id, size); this.checkSaved(); }
      } else {
        bitmap.close();
      }
    } catch {
      // The standard thumbnail is already visible.
    }
  }

  // morfPhoto had none for a server row (nextOnDisk asked it), so the
  // engine renders it as any other.
  private async fetch(id: number, background: boolean, size?: number, refresh = false) {
    const generation = this.generation;
    try {
      // below zero, an Immich result: the server's own thumbnail
      const entry = id >= 0 ? this.entryOf(id) : undefined;
      const localSize = size && entry && !serverThumb(entry) ? size : THUMB_SIZE;
      if (localSize > THUMB_SIZE) this.attemptedSizes.set(id, localSize);
      const bitmap = id < 0 ? await fetchImmichThumb(id) :
        (localSize > THUMB_SIZE && !refresh ? await fetchCachedThumb(entry!, localSize).catch(() => null) : null) ??
        await fetchThumb(id, localSize, entry, false, false, false, false, false, background);
      if (generation === this.generation) this.keep(id, bitmap);
      else bitmap.close();
    } catch (e) {
      if (generation !== this.generation) return;
      // refused as background work (its share is slow, engine.rs `busy`)
      // but on screen by now: asked again, as one the user waits on
      if (background && this.shown(id)) {
        this.toEngineFirst(id);
        // once this fetch's own cleanup in run() has let it go
        window.setTimeout(() => void this.run(), 0);
        return;
      }
      // an image without a thumbnail keeps its placeholder
      this.onFailed?.(id, e);
      if (this.asked.has(id)) this.done.add(id);
    }
    this.progressed();
  }
}
