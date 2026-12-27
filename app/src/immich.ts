// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Library panel's Immich card: searches the server (immich_search.rs),
// turns its assets into filmstrip entries, and builds links into Immich's
// web app. the key stays in the backend; the page only sees the URL
import { timeTunerWork } from "./tunerWorkload";
import { commands, type Asset } from "./commands";
import { api } from "@immporter/api";
import type { Exif, ImageEntry } from "./library";
import { settings } from "./settings";

export type ImmichSearch = {
  source: "local" | "immich" | "both";
  scope: "folder" | "library";
  subject: "original" | "edited";
  mode: "smart" | "filename";
  text: string;
  library: string;            // "external", "all" or a library id
  takenFrom: string;          // YYYY-MM-DD, "" for none
  takenTo: string;
  minRating: number;          // 0 for any
  favorites: boolean;
  rawOnly: boolean;
  make: string; model: string; lens: string;
  country: string; city: string;
  personIds: string[]; tagIds: string[]; albumIds: string[];
  personAny: boolean;   // photos with any of `personIds`, not only those with all of them
};

export const NO_SEARCH: ImmichSearch = {
  source: "local", scope: "folder", subject: "edited",
  mode: "smart", text: "", library: "external", takenFrom: "", takenTo: "", minRating: 0, favorites: false,
  rawOnly: false, make: "", model: "", lens: "", country: "", city: "", personIds: [], personAny: false, tagIds: [], albumIds: [],
};

const SEARCH_KEY = "immage.immichSearch";
export function loadSearch(): ImmichSearch {
  try {
    const saved = JSON.parse(settings.get(SEARCH_KEY) ?? "null");
    return saved ? { ...NO_SEARCH, source: "immich", ...saved } : { ...NO_SEARCH };
  } catch { return { ...NO_SEARCH }; }
}
export function storeSearch(s: ImmichSearch) {
  try { settings.set(SEARCH_KEY, JSON.stringify(s)); } catch { /* not kept */ }
}

// where the server's paths are on this computer. unset, it is the
// importer's: the destination as Immich sees it, and the folder it imports to
export type PathMap = { immich: string; local: string };
const MAP_KEY = "immage.immichPathMap";
export function storedPathMap(): Partial<PathMap> {
  try { return JSON.parse(settings.get(MAP_KEY) ?? "{}"); } catch { return {}; }
}
export function storePathMap(m: Partial<PathMap>) {
  try { settings.set(MAP_KEY, JSON.stringify(m)); } catch { /* not kept */ }
}
export async function importerPathMap(): Promise<PathMap> {
  const [immich, ui] = await Promise.all([api.getImmichSettings().catch(() => null), api.getSettings().catch(() => null)]);
  return { immich: immich?.pathPrefix ?? "", local: ui?.destRoot ?? "" };
}
// the stored value when it has text, else the importer's (what search uses)
export function effectivePathMap(stored: Partial<PathMap>, dflt: PathMap): PathMap {
  return { immich: stored.immich || dflt.immich, local: stored.local || dflt.local };
}
export async function pathMap(): Promise<PathMap> {
  return effectivePathMap(storedPathMap(), await importerPathMap());
}

// a server path as immich_search.rs `server_path` reads it: a root ("/",
// a drive, or UNC) and its components; both separators; null when relative
function serverParts(p: string): { root: string; parts: string[] } | null {
  let root: string, rest: string;
  if (p.startsWith("\\\\") || p.startsWith("//")) { root = "\\\\"; rest = p.slice(2); }
  else if (p.startsWith("/") || p.startsWith("\\")) { root = "/"; rest = p.slice(1); }
  else if (/^[A-Za-z]:[\\/]/.test(p)) { root = p.slice(0, 2).toUpperCase(); rest = p.slice(3); }
  else return null;
  return { root, parts: rest.split(/[\\/]/).filter((c) => c) };
}
export type OpenPlan = { local: string } | { reason: "nolocal" | "outside" };
// where a result opens on this computer: mirrors `local_path` in
// immich_search.rs (component-wise prefix, strictly inside the folder, no
// "." or ".."), without the file checks. `local` must be absolute here
export function planOpen(original: string, map: PathMap): OpenPlan {
  const to = map.local.trim();
  const from = serverParts(map.immich.trim());
  const absolute = to.startsWith("/") || /^[A-Za-z]:[\\/]/.test(to) || to.startsWith("\\\\");
  if (!to || !absolute) return { reason: "nolocal" };
  if (!from || from.parts.length === 0) return { reason: "outside" };
  const o = serverParts(original.trim());
  if (!o || o.root !== from.root || o.parts.length <= from.parts.length
      || from.parts.some((c, i) => o.parts[i] !== c)
      || o.parts.slice(from.parts.length).some((c) => c === "." || c === "..")) return { reason: "outside" };
  const sep = to.includes("\\") && !to.includes("/") ? "\\" : "/";
  return { local: to.replace(/[\\/]+$/, "") + sep + o.parts.slice(from.parts.length).join(sep) };
}

// the server's URL when Immich is enabled and set up (a URL and a stored key), else null
export async function immichUrl(): Promise<string | null> {
  try {
    const s = await api.getImmichSettings();
    return s.enabled && s.url.trim() && s.hasKey ? s.url.trim().replace(/\/+$/, "").replace(/\/api$/, "") : null;
  } catch { return null; }
}

export type Page = { entries: ImageEntry[]; next: string | null };

// "1/250" or "0.5" as seconds
const seconds = (s: string | null) => {
  if (!s) return 0;
  const [a, b] = s.split("/").map(Number);
  return b ? a / b : a || 0;
};

// result entries take ids below zero, which the engine never gives, so the
// filmstrip, selection and thumbnails tell them apart; a search's ids stay
// unique for the session, so an old result's bitmap is never taken for a new one
let nextId = -1;
const assets = new Map<number, string>();

function entry(a: Asset, map: PathMap): ImageEntry {
  const imgid = nextId--;
  assets.set(imgid, a.id);
  const plan = planOpen(a.path, map);
  const exif: Exif = {
    maker: a.exif.make ?? "", model: a.exif.model ?? "", lens: a.exif.lens ?? "", exposure: seconds(a.exif.exposure),
    aperture: a.exif.aperture ?? 0, iso: a.exif.iso ?? 0, focal_length: a.exif.focal ?? 0, exposure_bias: 0,
    focus_distance: 0, datetime: a.exif.datetime ?? a.date ?? "",
  };
  return {
    imgid, path: `immich:${a.path}`, filename: a.name, rating: Math.min(5, a.rating), rejected: false, labels: 0,
    edited: false, width: a.width, height: a.height, exif,
    media_kind: a.mediaKind,
    ...(a.videoMetadata ?? {}),
    remote: { assetId: a.id, originalPath: a.path, localPath: a.localPath, ...("local" in plan ? { mappedPath: plan.local } : {}) },
  };
}

export function nativeSearchArgs(s: ImmichSearch, next: string | null) {
  return {
    mode: s.mode, text: s.text, library: s.library, favorites: s.favorites, rawOnly: s.rawOnly,
    personIds: s.personIds, personAny: s.personAny, tagIds: s.tagIds, albumIds: s.albumIds,
    takenFrom: s.takenFrom || null, takenTo: s.takenTo || null, minRating: s.minRating || null,
    make: s.make || null, model: s.model || null, lens: s.lens || null, country: s.country || null,
    city: s.city || null, next, size: 250,
  };
}
// the same for this computer's sources: Immich's people are left out, as the filter's own `people` says there who is
// wanted (a server person among them would leave out every local photo, those of the local people included)
export const localSearchArgs = (s: ImmichSearch) => ({ ...nativeSearchArgs(s, null), personIds: [], personAny: false });
export async function search(s: ImmichSearch, next: string | null): Promise<Page> {
  const map = await pathMap();
  const r = await commands.immichSearch(nativeSearchArgs(s, next), map);
  return { entries: r.items.map((a) => entry(a, map)), next: r.next };
}

// an entry not yet opened: a search result, still the server's
export const isRemote = (i: ImageEntry) => i.imgid < 0;

export async function fetchImmichThumb(imgid: number): Promise<ImageBitmap> {
  const id = assets.get(imgid);
  if (!id) throw new Error("not an Immich result");
  const buf = await commands.immichThumb(id);
  // WebKit decodes a Blob by its type, not its bytes: named from the
  // signature (Immich sends WebP, or JPEG when set to)
  const b = new Uint8Array(buf, 0, Math.min(12, buf.byteLength));
  const type = b[0] === 0xff && b[1] === 0xd8 ? "image/jpeg"
    : String.fromCharCode(...b.slice(8, 12)) === "WEBP" ? "image/webp" : "image/png";
  return createImageBitmap(new Blob([buf], { type }));
}

// the file to open for a result: its own, or the downloaded original
export async function resolve(i: ImageEntry): Promise<{ path: string; downloaded: boolean }> {
  return timeTunerWork("Immich original resolve", async () => {
    const r = i.remote!;
    return commands.immichResolve(r.assetId, i.filename, r.originalPath, await pathMap());
  });
}

export const photoUrl = (base: string, assetId: string) => `${base}/photos/${assetId}`;

// the search in Immich's web app, which reads its search page's query as
// the older flat search fields. it has no "any external library" or raw
// filter, so those two do not carry over; nor does "any of these people", which
// its list of people cannot say (it means all of them)
export function searchUrl(base: string, s: ImmichSearch): string {
  const q: Record<string, unknown> = {};
  const text = s.text.trim();
  if (text) q[s.mode === "smart" ? "query" : "originalFileName"] = text;
  if (s.library !== "external" && s.library !== "all") q.libraryId = s.library;
  if (s.takenFrom) q.takenAfter = `${s.takenFrom}T00:00:00.000Z`;
  if (s.takenTo) q.takenBefore = `${s.takenTo}T23:59:59.999Z`;
  if (s.minRating) q.rating = s.minRating;
  if (s.favorites) q.isFavorite = true;
  for (const [k, v] of [["make", s.make], ["model", s.model], ["lensModel", s.lens], ["country", s.country],
                        ["city", s.city]] as const) if (v) q[k] = v;
  if (s.personIds.length && !s.personAny) q.personIds = s.personIds;
  if (s.tagIds.length) q.tagIds = s.tagIds;
  if (s.albumIds.length) q.albumIds = s.albumIds;
  return `${base}/search?query=${encodeURIComponent(JSON.stringify(q))}`;
}
