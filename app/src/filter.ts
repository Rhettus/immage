// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the filmstrip's filter over a folder's photos: the toolbar's stars,
// flags and labels, and the Filters popup's fields. Immich results are
// narrowed by the server instead (immich.ts), all but the stars and type
import { shutter } from "./exportTokens";
import { inRange, roundAs } from "./rangeModel";
import { NO_PEOPLE, faceAllows, faceSets, faceSetsVersion, immichAnswers, peopleOnFilter, type PeopleFilter } from "./facesFilter";
import { PICK_KEYWORD, fileExt, fileKind, kindsInclude, isVideo, takenAt, type ImageEntry, type Known } from "./library";

export const EXPOSURE = ["iso", "aperture", "focal", "shutter"] as const;
export type ExposureKey = typeof EXPOSURE[number];
// the settings Exposure has a tab for; focal length is a filter of its own
export const EXPOSURE_TABS = ["iso", "aperture", "shutter"] as const;
// the settings a range narrows, beside their ticks, and the fields it is in
export const RANGE_FIELDS = {
  iso: ["minIso", "maxIso"], aperture: ["minAperture", "maxAperture"], shutter: ["minShutter", "maxShutter"],
  focal: ["minFocal", "maxFocal"],
} as const;
export type RangedKey = keyof typeof RANGE_FIELDS;
export const isRanged = (k: ExposureKey): k is RangedKey => k in RANGE_FIELDS;
export const rangeOf = (f: Filter, k: ExposureKey) =>
  isRanged(k) ? { min: f[RANGE_FIELDS[k][0]] ?? 0, max: f[RANGE_FIELDS[k][1]] ?? 0 } : { min: 0, max: 0 };
export const rangePatch = (k: RangedKey, min: number, max: number): Partial<Filter> =>
  ({ [RANGE_FIELDS[k][0]]: min, [RANGE_FIELDS[k][1]]: max });
// a setting with neither ticks nor a range, as its own value list is counted
export const settingCleared = (k: ExposureKey): Partial<Filter> => ({ [k]: [], ...(isRanged(k) ? rangePatch(k, 0, 0) : {}) });
export const settingOn = (f: Filter, k: ExposureKey) => {
  const { min, max } = rangeOf(f, k);
  return !!(f[k].length || min || max);
};
export type GpsFilter = "any" | "has" | "none";
export const ORIENTATIONS = ["landscape", "portrait", "square"] as const;
export type Orientation = typeof ORIENTATIONS[number];
const DESCRIPTIVE_TEXT_FIELDS = ["title", "description", "creator", "publisher", "rights", "notes"] as const;
export const TEXT_FIELDS = ["any", ...DESCRIPTIVE_TEXT_FIELDS, "version_name"] as const;
export type TextField = typeof TEXT_FIELDS[number];

// `rejected` hides rejected photos or shows only them; `edited` picks those
// darktable counts as altered, or those it does not; `kinds` are file
// extensions as fileExt() names them, "RAW" for every raw format; an empty list means all
export type Filter = {
  unrated: boolean; noKeywords: boolean; noMetadataText: boolean;
  minRating: number; rejected: "all" | "hide" | "only"; edited: "all" | "edited" | "unedited";
  labels: number; unlabeled: boolean;
  // any of each list, as a photo has one of each; keywords all of them;
  // exposure settings as exposureLabel() writes them
  kinds: string[]; cameras: string[]; bodies: string[]; lenses: string[]; keywords: string[];
  takenFrom: string; takenTo: string;       // YYYY-MM-DD or YYYY-MM-DDTHH:MM, "" for open
  gps: GpsFilter;
  people: PeopleFilter;                       // who is in the photo, by source (facesFilter.ts); local photos by path sets
  orientations: Orientation[]; aspectRatios: string[];
  width: number; height: number; minMegapixels: number; maxMegapixels: number;
  // exposure ranges, shutter in seconds; 0 is open
  minIso: number; maxIso: number; minAperture: number; maxAperture: number; minShutter: number; maxShutter: number;
  // the focal range, in 35 mm equivalent lengths while `focal35` is on
  minFocal: number; maxFocal: number; focal35: boolean;
  textField: TextField; textQuery: string;
} & Record<ExposureKey, string[]>;

export const NO_FILTER: Filter = {
  unrated: false, noKeywords: false, noMetadataText: false,
  minRating: 0, rejected: "all", edited: "all", labels: 0, unlabeled: false, kinds: [], cameras: [], bodies: [], lenses: [],
  keywords: [], takenFrom: "", takenTo: "", gps: "any", people: NO_PEOPLE, iso: [], aperture: [], focal: [], shutter: [],
  orientations: [], aspectRatios: [], width: 0, height: 0, minMegapixels: 0, maxMegapixels: 0,
  minIso: 0, maxIso: 0, minAperture: 0, maxAperture: 0, minShutter: 0, maxShutter: 0,
  minFocal: 0, maxFocal: 0, focal35: true,
  textField: "any", textQuery: "",
};

export const cameraOf = (i: Known) => `${i.exif.maker} ${i.exif.model}`.trim();

// An empty identity is explicitly unknown; never infer a body from its lens.
export const bodyOf = (i: Known) => i.exif.body_serial?.trim()
  ? JSON.stringify([i.exif.maker, i.exif.model, i.exif.body_serial.trim()]) : "";
export const bodyLabel = (key: string) => {
  if (!key) return "Serial not recorded";
  const [maker, model, serial] = JSON.parse(key) as string[];
  return `${`${maker} ${model}`.trim()} · Serial ${serial}`;
};

// the exposure value each setting reads; 0 where the camera did not record it
const value = (i: Known, k: ExposureKey) =>
  k === "iso" ? i.exif.iso : k === "aperture" ? i.exif.aperture : k === "focal" ? i.exif.focal_length
    : i.exif.exposure;

// the 35 mm equivalent of the length used, or the real one where the camera
// recorded no crop factor, or one no camera has
export function equivalentFocal({ exif: { focal_length: focal, crop_factor: crop = 0 } }: Known): number {
  return focal > 0 && crop >= 0.5 && crop <= 12 ? focal * crop : focal;
}

// a setting as the camera shows it, which is what is picked: 1/250 is one
// value whatever the exact fraction recorded, and f/2.8 is not f/2.79
export const exposureLabel = (k: ExposureKey, v: number) =>
  !(v > 0) ? "" : k === "iso" ? String(Math.round(v)) : k === "aperture" ? `f/${Number(v.toFixed(1))}`
    : k === "focal" ? `${Number(v.toFixed(0))} mm` : shutter(v);

// a photo's size as Find lists and matches it, "" where not recorded
const megapixelLabel = ({ exif: { file_width: w = 0, file_height: h = 0 } }: Known) =>
  w > 0 && h > 0 ? String(roundAs("megapixels", w * h / 1e6)) : "";

// a keyword is chosen with everything under it, as darktable's "a|b"
// hierarchy nests b in a
const hasKeyword = (i: Known, k: string) => (i.keywords ?? []).some((x) => x === k || x.startsWith(`${k}|`));

export const dateOfBound = (value: string) => value.slice(0, 10);
export const timeOfBound = (value: string) => value.slice(11, 16);
export const hasCaptureTime = (f: Pick<Filter, "takenFrom" | "takenTo">) =>
  !!(timeOfBound(f.takenFrom) || timeOfBound(f.takenTo));

// "YYYY:MM:DD HH:MM:SS" and ISO timestamps use the same recorded wall time.
const day = (i: Known) => dateOfBound(takenAt(i)).replace(/:/g, "-");

function passesCapture(i: Known, f: Filter): boolean {
  const { takenFrom: from, takenTo: to } = f;
  if (!from && !to) return true;
  const timed = hasCaptureTime(f);
  const { datetime: recorded = "", capture_time_raw: raw = "" } = i.exif;
  const precise = raw && (!recorded || raw.slice(0, 19) === recorded.slice(0, 19)) ? raw : recorded;
  const datetime = timed ? precise : takenAt(i);
  const date = dateOfBound(datetime).replace(/:/g, "-");
  const clock = timeOfBound(datetime);
  if (!date || (timed && !/^[T ](?:[01]\d|2[0-3]):[0-5]\d$/.test(datetime.slice(10, 16)))) return false;
  const minute = `${date}T${clock}`;
  return (!from || (timeOfBound(from) ? minute : date) >= from)
    && (!to || (timeOfBound(to) ? minute : date) <= to);
}

export function hasLocation({ location }: Known): boolean {
  return location != null && Math.abs(location.latitude) <= 90 && Math.abs(location.longitude) <= 180;
}

export function aspectRatio(value: string): string {
  const parts = /^([0-9]{1,4}):([0-9]{1,4})$/.exec(value.trim());
  if (!parts) return "";
  const a = Number(parts[1]), b = Number(parts[2]);
  if (Math.min(a, b) < 1 || Math.max(a, b) > 1000) return "";
  let divisor = a, remainder = b;
  while (remainder) [divisor, remainder] = [remainder, divisor % remainder];
  return `${Math.max(a, b) / divisor}:${Math.min(a, b) / divisor}`;
}

export const hasGeometry = (f: Filter) =>
  !!(f.orientations?.length || f.aspectRatios?.length || f.width || f.height || f.minMegapixels || f.maxMegapixels);

function passesGeometry(i: Known, f: Filter): boolean {
  if (!hasGeometry(f)) return true;
  const { file_width: width = 0, file_height: height = 0 } = i.exif;
  const { orientations = [], aspectRatios = [] } = f;
  if (!(width > 0 && height > 0)) return false;
  if ((f.width && width !== f.width) || (f.height && height !== f.height)) return false;
  const orientation = width > height ? "landscape" : width < height ? "portrait" : "square";
  if (orientations.length && !orientations.includes(orientation)) return false;
  const megapixels = width * height / 1e6;
  if (!inRange("megapixels", megapixels, f.minMegapixels, f.maxMegapixels)) return false;
  const long = Math.max(width, height), short = Math.min(width, height);
  return !aspectRatios.length || aspectRatios.some((ratio) => {
    const parts = aspectRatio(ratio);
    if (!parts) return false;
    const [a, b] = parts.split(":").map(Number);
    return Math.abs(long * b - short * a) * 100 <= short * a;
  });
}

export const hasTextQuery = (f: Filter) => !!f.textQuery?.trim();

function passesText(i: Known, f: Filter): boolean {
  if (!hasTextQuery(f)) return true;
  const query = f.textQuery.trim().toLowerCase();
  const field = f.textField;
  const fields = !field || field === "any" ? TEXT_FIELDS : [field];
  return fields.some((key) => key !== "any" &&
    (key === "version_name" ? i.version_name : i.metadata?.[key])?.toLowerCase().includes(query));
}

// a known image (library.ts) too, before this read reaches it
export const passes = (i: Known, f: Filter) =>
  (f.rejected === "all" || (f.rejected === "only") === i.rejected)
  && (f.edited === "all" || (f.edited === "edited") === i.edited)
  && kindsInclude(f.kinds, i.filename, isVideo(i) ? "VIDEO" : undefined)
  && (!f.unrated || (!i.rejected && i.rating === 0))
  && (!f.noKeywords || !!i.keywords?.every((keyword) => keyword === PICK_KEYWORD))
  && (!f.noMetadataText || (DESCRIPTIVE_TEXT_FIELDS.every((key) => i.metadata?.[key]?.trim() === "")))
  && (f.minRating === 0 || (!i.rejected && i.rating >= f.minRating))
  // label filters admit an image carrying any of the chosen labels
  && ((!f.labels && !f.unlabeled) || (i.labels & f.labels) !== 0 || (f.unlabeled && i.labels === 0))
  && (!f.cameras.length || f.cameras.includes(cameraOf(i)))
  && (!f.bodies.length || f.bodies.includes(bodyOf(i)))
  && (!f.lenses.length || f.lenses.includes(i.exif.lens))
  && f.keywords.every((k) => hasKeyword(i, k))
  && passesCapture(i, f)
  && (!f.gps || f.gps === "any" || (f.gps === "has") === hasLocation(i))
  // Immich has matched its own results' people; the path sets know only this computer's photos
  && (!peopleOnFilter(f.people) || (i.remote ? immichAnswers(f.people) : faceAllows(i.path, f.people, faceSets())))
  && passesGeometry(i, f)
  && passesText(i, f)
  && EXPOSURE.every((k) => !f[k].length || f[k].includes(exposureLabel(k, value(i, k))))
  && (Object.keys(RANGE_FIELDS) as RangedKey[]).every((k) => {
    const { min, max } = rangeOf(f, k);
    // a photo not read yet has no settings: read them only for a range that is on
    return (!min && !max) || inRange(k, k === "focal" && f.focal35 ? equivalentFocal(i) : value(i, k), min, max);
  });

// the Rejected category's rows and their counts: of the photos every other
// filter admits, all of them, the ones not rejected, and the rejected ones
export function rejectedOptions(images: Known[], f: Filter) {
  const eligible = images.filter((i) => passes(i, { ...f, rejected: "all" }));
  return [
    { value: "all", count: eligible.length },
    { value: "hide", count: eligible.filter((i) => !i.rejected).length },
    { value: "only", count: eligible.filter((i) => i.rejected).length },
  ] as const;
}

// Photo results require a recorded capture date. Videos may use the file date
// for day filters. Keep precise capture text when it agrees with EXIF.
export function passesSearch(i: ImageEntry, f: Filter): boolean {
  const datetime = i.exif.datetime || "";
  const raw = i.exif.capture_time_raw || "";
  const capture = datetime && raw.slice(0, 19) === datetime.slice(0, 19) ? raw : datetime;
  return passes({ ...i, exif: { ...i.exif, datetime: capture, file_datetime: isVideo(i) ? i.exif.file_datetime : "" } }, f);
}

// the popup's fields in use, one each, for its button and the toolbar
export const popupCount = (f: Filter) =>
  [f.rejected !== "all", f.kinds.length, f.cameras.length, f.bodies.length, f.lenses.length, f.keywords.length || f.noKeywords,
    f.takenFrom || f.takenTo, f.gps && f.gps !== "any", hasGeometry(f), hasTextQuery(f) || f.noMetadataText]
    .filter(Boolean).length + EXPOSURE.filter((k) => settingOn(f, k)).length;

// whether the filter asks for what only reading the file tells: everything
// but the file type, which its name gives
export const needsRead = (f: Filter) =>
  !!(f.unrated || f.minRating || f.rejected !== "all" || f.edited !== "all" || f.labels || f.unlabeled)
  || popupCount(f) > (f.kinds.length ? 1 : 0);

export type Facets = {
  kinds: [string, number][]; cameras: [string, number][]; bodies: [string, number][]; lenses: [string, number][];
  keywords: [string, number][];
  months: [string, number][];              // YYYY-MM, newest first
  megapixels: [string, number][];          // smallest first, for the range slider
  focal35: [string, number][];             // 35 mm equivalent lengths, likewise
} & Record<ExposureKey, [string, number][]>;

const counted = (values: Iterable<string>) => {
  const m = new Map<string, number>();
  for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
  return m;
};
const byName = (m: Map<string, number>) => [...m].sort(([a], [b]) => a.localeCompare(b));

// what the shown photos hold, to choose from, with how many of each
export function facets(images: ImageEntry[]): Facets {
  // the RAW group (every raw format) first, then each raw extension, then the
  // other extensions, each by name
  const exts = counted(images.map((i) => fileExt(i.filename)));
  const isRaw = (ext: string) => fileKind(`.${ext}`) === "RAW";
  const rawCount = images.filter(i => !isVideo(i) && fileKind(i.filename) === "RAW").length;
  const byExt = (raw: boolean) => [...exts].filter(([e]) => isRaw(e) === raw).sort(([a], [b]) => a.localeCompare(b));
  const videoCount = images.filter(isVideo).length;
  const kinds: [string, number][] = [
    ...(rawCount ? [["RAW", rawCount] as [string, number]] : []),
    ...(videoCount ? [["VIDEO", videoCount] as [string, number]] : []),
    ...byExt(true), ...byExt(false),
  ];
  // a keyword counts its photo once, and each level above it counts it too
  const keywords = counted(images.flatMap((i) => [...new Set((i.keywords ?? []).flatMap((k) =>
    k.split("|").map((_, n, parts) => parts.slice(0, n + 1).join("|"))))]));
  // exposure settings from lowest to highest
  const lowestFirst = (of: (i: ImageEntry) => number, label: (v: number) => string): [string, number][] => {
    const m = new Map<string, { v: number; n: number }>();
    for (const i of images) {
      const v = of(i), l = label(v);
      if (l) m.set(l, { v: Math.min(v, m.get(l)?.v ?? v), n: (m.get(l)?.n ?? 0) + 1 });
    }
    return [...m].sort(([, a], [, b]) => a.v - b.v).map(([l, { n }]) => [l, n]);
  };
  const settings = (k: ExposureKey) => lowestFirst((i) => value(i, k), (v) => exposureLabel(k, v));
  return {
    kinds, cameras: byName(counted(images.map(cameraOf))), lenses: byName(counted(images.map((i) => i.exif.lens))),
    bodies: byName(images.reduce((m, i) => {
      const key = bodyOf(i);
      m.set(key, (m.get(key) ?? 0) + 1);
      return m;
    }, new Map<string, number>())),
    keywords: byName(keywords),
    months: [...counted(images.map((i) => takenAt(i) && day(i).slice(0, 7)))].sort(([a], [b]) => b.localeCompare(a)),
    focal35: lowestFirst(equivalentFocal, (v) => v > 0 ? `${roundAs("focal", v)} mm` : ""),
    megapixels: [...counted(images.map(megapixelLabel))].sort(([a], [b]) => Number(a) - Number(b)),
    iso: settings("iso"), aperture: settings("aperture"), focal: settings("focal"), shutter: settings("shutter"),
  };
}

// what the photos the rest of a filter leaves hold, so choosing a camera
// narrows the lenses to those used on it. `clear` takes out the list being
// shown's own choice, or choosing one value would hide the others
export const facetsWithin = (images: ImageEntry[], f: Filter, clear: Partial<Filter>) =>
  facets(images.filter((i) => passes(i, { ...f, ...clear })));

const facetWithinCache = new WeakMap<ImageEntry[], Map<string, [string, number][]>>();

// Compute and cache a single facet for `images` under `{ ...f, ...clear }`,
// avoiding computing all 12 facets on every render of FindPanel/FilterEditor.
export function facetWithin<K extends keyof Facets>(
  images: ImageEntry[], f: Filter, clear: Partial<Filter>, key: K,
): Facets[K] {
  let byKey = facetWithinCache.get(images);
  if (!byKey) { byKey = new Map(); facetWithinCache.set(images, byKey); }
  const merged = { ...f, ...clear };
  // who is in the photos arrives, and changes, with the photos and the filter as they were
  const cacheKey = `${key}\0${peopleOnFilter(merged.people) ? faceSetsVersion() : ""}\0${JSON.stringify(merged)}`;
  const cached = byKey.get(cacheKey);
  if (cached) return cached as Facets[K];

  const subset = images.filter((i) => passes(i, merged));
  const lowestFirst = (of: (i: ImageEntry) => number, label: (v: number) => string): [string, number][] => {
    const m = new Map<string, { v: number; n: number }>();
    for (const i of subset) {
      const v = of(i), l = label(v);
      if (l) m.set(l, { v: Math.min(v, m.get(l)?.v ?? v), n: (m.get(l)?.n ?? 0) + 1 });
    }
    return [...m].sort(([, a], [, b]) => a.v - b.v).map(([l, { n }]) => [l, n]);
  };
  let result: [string, number][];
  switch (key) {
    case "kinds": {
      const exts = counted(subset.map((i) => fileExt(i.filename)));
      const isRaw = (ext: string) => fileKind(`.${ext}`) === "RAW";
      const rawCount = subset.filter((i) => !isVideo(i) && fileKind(i.filename) === "RAW").length;
      const byExt = (raw: boolean) => [...exts].filter(([e]) => isRaw(e) === raw).sort(([a], [b]) => a.localeCompare(b));
      const videoCount = subset.filter(isVideo).length;
      result = [
        ...(rawCount ? [["RAW", rawCount] as [string, number]] : []),
        ...(videoCount ? [["VIDEO", videoCount] as [string, number]] : []),
        ...byExt(true), ...byExt(false),
      ];
      break;
    }
    case "cameras":
      result = byName(counted(subset.map(cameraOf)));
      break;
    case "lenses":
      result = byName(counted(subset.map((i) => i.exif.lens)));
      break;
    case "bodies":
      result = byName(subset.reduce((m, i) => {
        const k = bodyOf(i);
        m.set(k, (m.get(k) ?? 0) + 1);
        return m;
      }, new Map<string, number>()));
      break;
    case "keywords":
      result = byName(counted(subset.flatMap((i) => [...new Set((i.keywords ?? []).flatMap((k) =>
        k.split("|").map((_, n, parts) => parts.slice(0, n + 1).join("|"))))])));
      break;
    case "months":
      result = [...counted(subset.map((i) => takenAt(i) && day(i).slice(0, 7)))].sort(([a], [b]) => b.localeCompare(a));
      break;
    case "focal35":
      result = lowestFirst(equivalentFocal, (v) => v > 0 ? `${roundAs("focal", v)} mm` : "");
      break;
    case "megapixels":
      result = [...counted(subset.map(megapixelLabel))].sort(([a], [b]) => Number(a) - Number(b));
      break;
    case "iso":
    case "aperture":
    case "focal":
    case "shutter":
      result = lowestFirst((i) => value(i, key), (v) => exposureLabel(key, v));
      break;
    default:
      result = facets(subset)[key];
  }
  // Keep cache bounded per images array in case a user toggles many filter combos
  if (byKey.size >= 64) byKey.clear();
  byKey.set(cacheKey, result);
  return result as Facets[K];
}
