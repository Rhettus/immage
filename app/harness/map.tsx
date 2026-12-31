// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Dev-only harness for the Map panel: the real MapPanel over made-up photos.
//
//   /harness/map.html?trip=world&theme=dark&tiles=net
//   /harness/map.html?mode=geotag&trip=city&large=1
//
//   trip   world (default) | city | one | undated | none | pacific (over the date line)
//   tiles  none (default: every tile fails, as offline) | net (from the map servers) | names (the trip's places as cities, and nothing else)
//   look   dark (default) | light | satellite        theme  a built-in theme id
//   mode   places (default) | geotag (the real draft, selection, target strip, Apply and Undo path)
//   large  1 starts on the large map, where Geotag shows its target strip and a picked place its photos
//   hover  ring (default) | card: the photos of the dot under the pointer
// `window.trip` is the panel's state store, for a test to read the pick.
// `window.geotag` exposes the real store, current selection/photos and mock calls.
import "./tauriShim";
import { StrictMode, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "../src/styles.css";
import { runGeotagJob, stopJob, useJobs } from "../src/background";
import { commands } from "../src/commands";
import { planGeotagApply, planGeotagUndo, runGeotagApply, runGeotagUndo } from "../src/geotagApply";
import { geotagPublicationValue, type GeotagWireReply } from "../src/geotagWire";
import {
  geotagTargetEligibility, geotagTargetKey, geotagTargetProposal, geotagTargets, sameCoordinates,
  type EngineGeolocation, type GeoCoordinates, type GeolocationValue, type GeotagAuthoritativeRead,
  type GeotagDraftTarget, type GeotagUndoTarget,
} from "../src/geotagModel";
import {
  assignGeotagDraft, geotagOperationActive, geotagState, labelGeotagGroup, recoverGeotagDraftTarget,
  revalidateGeotagTarget, rereadGeotagTarget, rereadGeotagUndoTarget, reviewGeotagGroup, useGeotag,
} from "../src/geotagStore";
import { GeotagPanel, GeotagTargetStrip } from "../src/GeotagPanel";
import { formatNumber, t } from "../src/i18n";
import { cmd } from "../src/keys";
import type { ImageEntry } from "../src/library";
import { MapPanel, type MapDropReader, type MapGeotagPoint, type MapMode, type MapPointReader, type MapRefineReader, type Thumbs } from "../src/MapPanel";
import { gridActivePhoto, gridSelectionRange } from "../src/gridSelection";
import { pressPhoto } from "../src/photoDrag";
import { passes } from "../src/filter";
import { NO_FIND } from "../src/findModel";
import { MapDates } from "../src/MapDates";
import type * as maplibregl from "maplibre-gl";
import { settings } from "../src/settings";
import { BUILTIN_THEMES, THEME_TOKENS } from "../src/themes";
import { keepMapSize, setTrip, tripState, useTrip } from "../src/tripStore";
import type { MapLook } from "../src/mapStyles";

const q = new URLSearchParams(location.search);
const geotagMode = q.get("mode") === "geotag";
const EPOCH = 7;
const theme = BUILTIN_THEMES.find((t) => t.id === q.get("theme")) ?? BUILTIN_THEMES[0];
for (const token of THEME_TOKENS) document.documentElement.style.setProperty(`--${token}`, theme.colors[token]);
document.documentElement.style.colorScheme = theme.colorScheme;
document.body.style.cssText = "margin:0;background:var(--window);color:var(--text)";

const TRIPS: Record<string, [string, string, number, number, number, number][]> = {   // name, country, lat, lng, first day, photos
  world: [["Lisbon", "PT", 38.72, -9.14, 3, 48], ["Marrakech", "MA", 31.63, -7.99, 7, 112], ["Cairo", "EG", 30.04, 31.24, 12, 67], ["Reykjavík", "IS", 64.15, -21.94, 18, 205]],
  city: [["Alfama", "PT", 38.712, -9.13, 3, 9], ["Belém", "PT", 38.697, -9.206, 4, 12], ["Parque das Nações", "PT", 38.768, -9.094, 5, 5]],
  one: [["Lisbon", "PT", 38.72, -9.14, 3, 3]],
  pacific: [["Suva", "FJ", -18.14, 178.44, 3, 5], ["Apia", "WS", -13.83, -171.77, 6, 7], ["Papeete", "PF", -17.54, -149.57, 9, 4]],
  none: [],
};
const name = q.get("trip") ?? "world";
const trip = TRIPS[name === "undated" ? "world" : name];
let id = 0;
const images = trip.flatMap(([, , latitude, longitude, day, count]) => Array.from({ length: count }, (_, n) => ({
  imgid: ++id, path: `/p/${id}.ORF`, filename: `${id}.ORF`, rating: n === 1 ? 5 : 0, rejected: false, labels: 0, edited: false, width: 6000, height: 4000,
  location: { latitude: latitude + Math.sin(n) * 0.0008, longitude: longitude + Math.cos(n * 2) * 0.0008 },
  exif: { datetime: name === "undated" ? "" : `2026:05:${String(day + Math.floor(n / 60)).padStart(2, "0")} ${String(8 + Math.floor((n % 60) / 6)).padStart(2, "0")}:${String((n % 6) * 10).padStart(2, "0")}:00` },
}) as unknown as ImageEntry));
images.push({ path: "/p/none.ORF", filename: "none.ORF", rating: 0, rejected: false, labels: 0, edited: false, width: 6000, height: 4000, ...(images[0] as ImageEntry | undefined), imgid: ++id, location: null, exif: {} } as unknown as ImageEntry);
// The Places fixture only needs one unplaced row. Geotag keys real writes by
// path+version, so its extra row needs its own identity.
if (geotagMode) {
  const extra = images[images.length - 1];
  extra.path = `/p/unplaced-${extra.imgid}.ORF`;
  extra.filename = `unplaced-${extra.imgid}.ORF`;
}

// a vector tile (Mapbox Vector Tile 2) with one layer, `place`: a city for each place of the trip that is in it
function cities(z: number, x: number, y: number): ArrayBuffer {
  const num = (n: number): number[] => n < 128 ? [n] : [n % 128 + 128, ...num(Math.floor(n / 128))];
  const part = (field: number, body: number[]) => [...num(field * 8 + 2), ...num(body.length), ...body], text = (s: string) => [...new TextEncoder().encode(s)];
  const inside = trip.flatMap(([city, , lat, lng]) => {
    const r = lat * Math.PI / 180, px = ((lng + 180) / 360 * 2 ** z - x) * 4096, py = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * 2 ** z - y) * 4096;
    return px >= 0 && px < 4096 && py >= 0 && py < 4096 ? [{ city, px: Math.floor(px), py: Math.floor(py) }] : [];
  });
  return new Uint8Array(part(3, [...part(1, text("place")),
    ...inside.flatMap(({ px, py }, i) => part(2, [...part(2, [0, 0, 1, i + 1, 2, inside.length + 1]), 24, 1, ...part(4, [9, ...num(px * 2), ...num(py * 2)])])),
    ...part(3, text("class")), ...part(3, text("name")), ...part(3, text("rank")), ...part(4, part(1, text("city"))), ...inside.flatMap(({ city }) => part(4, part(1, text(city)))), ...part(4, [40, 1]),
    40, ...num(4096), 120, 2])).buffer;
}

type LocationValue = NonNullable<ImageEntry["location"]>;
const locationKey = (path: string, version: number | undefined) => `${version ?? 0}:${path}`;
const copyLocation = (value: LocationValue | null | undefined): LocationValue | null => value ? { ...value } : null;
const locationValues = new Map<string, LocationValue | null>();
for (const image of images) locationValues.set(locationKey(image.path, image.version),
  image.location ? { ...image.location, elevation: image.location.elevation ?? null } : null);
const geotagCalls: { cmd: string; args: Record<string, unknown> }[] = [];
// Tests can hold one IPC write for Stop, or inject one failed/lost reply. The
// location map itself remains the source for both location_get and location_set.
const locationMock: { next: "failed" | "unknown" | null; holdNext: boolean; release: (() => void) | null } =
  { next: null, holdNext: false, release: null };

const VERSION = fetch("https://tiles.openfreemap.org/planet").then((r) => r.json()).then((d) => d.tiles[0] as string);
VERSION.catch(() => {});
(window as unknown as { __TAURI_INTERNALS__: { invoke: unknown } }).__TAURI_INTERNALS__.invoke = async (cmd: string, a: Record<string, never>) => {
  if (cmd.startsWith("plugin:event|")) return 1;
  if (cmd === "place_names" || cmd === "location_get" || cmd === "location_set") geotagCalls.push({ cmd, args: { ...a } });
  // `window.placeSearch`: "key" for no key yet, else one place
  if (cmd === "map_search") {
    if ((window as unknown as { placeSearch?: string }).placeSearch === "key") throw "Add a Geoapify API key in map settings";
    return [{ label: "Vienna, Austria", latitude: 48.21, longitude: 16.37, bounds: [48.12, 16.18, 48.32, 16.58] }];
  }
  if (cmd === "place_names") return (a.points as [number, number][]).map(([lat, lng]) => {
    const t = trip.find((p) => Math.hypot(p[2] - lat, p[3] - lng) < 0.05);
    return { name: t?.[0] ?? null, country: t?.[1] ?? null };
  });
  if (cmd === "location_get") {
    const args = a as unknown as { path: string; version: number; epoch: number };
    if (args.epoch !== EPOCH) throw new Error("engine restarted");
    const photo = images.find((candidate) => candidate.path === args.path
      && (candidate.version ?? 0) === args.version);
    if (!photo) throw new Error("unknown photo");
    return {
      path: photo.path, version: photo.version ?? 0, imgid: photo.imgid, epoch: args.epoch,
      current: copyLocation(locationValues.get(locationKey(args.path, args.version))),
    };
  }
  if (cmd === "location_set") {
    const args = a as unknown as {
      path: string; version: number; epoch: number; expected: LocationValue | null; after: LocationValue | null;
      restoring: boolean; force: boolean;
    };
    if (locationMock.holdNext) {
      locationMock.holdNext = false;
      await new Promise<void>((resolve) => { locationMock.release = () => resolve(); });
      locationMock.release = null;
    }
    const key = locationKey(args.path, args.version), before = locationValues.get(key) ?? null;
    if (args.epoch !== EPOCH) return { outcome: "not_attempted", reason: "engine restarted", before: copyLocation(before), after: copyLocation(before) };
    const injected = locationMock.next;
    locationMock.next = null;
    if (injected === "failed") return { outcome: "failed", reason: "harness write failed", before: copyLocation(before), after: copyLocation(before) };
    if (injected === "unknown") return { outcome: "unknown", reason: "harness reply lost" };
    // Unchanged wins over a stale baseline, as it does in the engine. Elevation
    // is carried in full before/after values but is not part of the comparison.
    if (sameCoordinates(before, args.after)) return { outcome: "unchanged", before: copyLocation(before), after: copyLocation(before) };
    if (!args.force && !sameCoordinates(before, args.expected)) return { outcome: "conflict", current: copyLocation(before) };
    locationValues.set(key, copyLocation(args.after));
    return { outcome: "applied", before: copyLocation(before), after: copyLocation(args.after) };
  }
  if (cmd === "map_source_tile" && q.get("tiles") === "net") {
    const { source, z, x, y } = a as unknown as Record<string, string>;
    const url = source === "satellite" ? `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`
      : (await VERSION).replace("{z}", z).replace("{x}", x).replace("{y}", y);
    const r = await fetch(url);
    if (!r.ok) throw new Error(String(r.status));
    return r.arrayBuffer();
  }
  if (cmd === "map_source_tile" && q.get("tiles") === "names" && String(a.source) === "vector") return cities(Number(a.z), Number(a.x), Number(a.y));
  // a video: its frames are kept on the window, for a test to look at
  const w = window as unknown as { frames: string[]; finished: boolean; canceled: boolean };
  if (cmd === "trip_export_begin") { w.frames = []; w.finished = w.canceled = false; return { id: 1, path: "/v/Spring.mp4" }; }
  if (cmd === "trip_export_frame") { if (Number(a.n) !== w.frames.length) throw new Error("out of order"); w.frames.push(a.jpeg); if (q.has("hang")) await new Promise(() => {}); return null; }
  if (cmd === "trip_export_finish") { w.finished = true; return null; }
  if (cmd === "trip_export_cancel") { w.canceled = true; return null; }
  throw new Error("harness: no Tauri");
};

const pictures = new Map<number, ImageBitmap>(), watching = new Map<number, Set<() => void>>();
const thumbs: Thumbs = {
  get: (i) => pictures.get(i),
  request: (ids) => ids.forEach((i) => {
    if (pictures.has(i)) return;
    const c = new OffscreenCanvas(480, 320), x = c.getContext("2d")!, sky = x.createLinearGradient(0, 0, 0, 320);
    sky.addColorStop(0, `hsl(${i * 37} 60% 45%)`); sky.addColorStop(1, `hsl(${i * 37 + 40} 70% 75%)`);
    x.fillStyle = sky; x.fillRect(0, 0, 480, 320);
    x.fillStyle = `hsl(${i * 37} 30% 20%)`; x.beginPath(); x.moveTo(0, 320); x.lineTo(150, 150); x.lineTo(260, 260); x.lineTo(360, 180); x.lineTo(480, 320); x.fill();
    pictures.set(i, c.transferToImageBitmap());
    queueMicrotask(() => watching.get(i)?.forEach((on) => on()));
  }),
  watch: (i, on) => { const s = watching.get(i) ?? new Set(); s.add(on); watching.set(i, s); return () => { s.delete(on); }; },
};
const NO_COMPANIONS = new Map<number, readonly ImageEntry[]>();

setTrip({ look: (q.get("look") as MapLook) ?? "dark", projection: "globe", pick: null, hover: q.get("hover") === "card" ? "card" : "ring" });
keepMapSize(q.get("large") === "1");
Object.assign(window, { trip: { state: tripState, set: setTrip }, images });
const scene = () => (window as unknown as { mapScene: { map: maplibregl.Map } }).mapScene.map;
Object.assign(window, {
  mapDot: (n: number) => {
    const { x, y } = scene().project([trip[n][3], trip[n][2]]), stage = scene().getCanvas().getBoundingClientRect();
    return { x: stage.left + x, y: stage.top + y };
  },
  mapCenter: () => scene().getCenter().toArray(),
  mapKept: () => [settings.get("immage.mapLarge"), settings.get("immage.mapHover")],
});
function Page() {
  const [list, setList] = useState(images);
  const listRef = useRef(list);
  listRef.current = list;
  const [selection, setSelection] = useState<Set<number>>(() => new Set(geotagMode
    ? images.filter((image) => image.location).slice(0, 3).map((image) => image.imgid) : []));
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [find, setFind] = useState(NO_FIND);
  const mapped = useMemo(() => list.filter((i) => passes(i, find.filter)), [list, find.filter]);
  const [mode, setMode] = useState<MapMode>(geotagMode ? "geotag" : "places");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [needsOnly, setNeedsOnly] = useState(false);
  const [status, setStatus] = useState("");
  const [slot, setSlot] = useState<HTMLElement | null>(null), { large } = useTrip(), jobs = useJobs(), geotag = useGeotag();
  const pointReader = useRef<MapPointReader["current"]>(null);
  const dropReader = useRef<MapDropReader["current"]>(null);
  const refineReader = useRef<MapRefineReader["current"]>(null);
  const geotagJobRef = useRef<number | null>(null);
  const stripAnchor = useRef<number | null>(null);
  const targetPhotos = needsOnly ? list.filter((image) => !image.location) : list;
  const patchImages = (patches: Map<number, Partial<ImageEntry>>) => {
    if (!patches.size) return;
    setList((old) => old.map((image) => {
      const patch = patches.get(image.imgid);
      return patch ? { ...image, ...patch } : image;
    }));
  };
  Object.assign(window, {
    drop: (from: number, to: number) => setList((l) => l.filter((_, at) => at < from || at >= to)),
    rate: (n: number) => setList((l) => l.map((i, at) => (at === n ? { ...i, rating: 4 } : { ...i }))),
    stopVideo: () => jobs.forEach(stopJob),
    geotag: {
      state: geotagState, selection: () => new Set(selection), photos: () => listRef.current,
      targetPhotos: () => targetPhotos, needsOnly: () => needsOnly, mode: () => modeRef.current, jobs: () => jobs,
      jobsSettled: () => {
        const runs = jobs.filter((job) => job.cancel === "geotag");
        return runs.length > 0 && runs.every((job) => job.summary !== null);
      },
      calls: geotagCalls, locations: locationValues, mock: locationMock,
    },
  });

  // These are the App's Geotag handlers with its engine/session replaced by the
  // fixture list and EPOCH above; the panel, store and apply coordinators are real.
  const geotagExpected = (photo: ImageEntry): EngineGeolocation => ({
    known: true,
    value: photo.location ? { ...photo.location, elevation: photo.location.elevation ?? null } : null,
  });
  const stageGeotagTargets = (proposed: GeoCoordinates, targets: ImageEntry[], options: { approximate?: boolean; label?: string } = {}) => {
    if (geotagOperationActive()) return;
    if (!targets.length) { setStatus(t("geotag.noSelection")); return; }
    const assignment = assignGeotagDraft({ proposed, photos: targets, epoch: EPOCH, expected: geotagExpected, ...options });
    if (!assignment) return;
    const moved = assignment.moved.reduce((sum, group) => sum + group.count, 0);
    setStatus(t(moved ? "geotag.stagedMoved" : "geotag.staged", {
      n: targets.length, count: formatNumber(targets.length), moved: formatNumber(moved),
    }));
    void commands.placeNames([[proposed.latitude, proposed.longitude]]).then(([place]) => {
      if (place?.name) labelGeotagGroup(assignment.groupId, proposed, place.name);
    }).catch(() => {});
  };
  const stageGeotagPoint = (point: MapGeotagPoint, from: ImageEntry | null = null) => {
    stageGeotagTargets(point.coordinates, geotagTargets(from, listRef.current, selectionRef.current), point);
  };
  const captureGeotagPoint = () => {
    const targets = geotagTargets(null, listRef.current, selectionRef.current);
    return (point: MapGeotagPoint) => {
      if (modeRef.current === "geotag") stageGeotagTargets(point.coordinates, targets, point);
    };
  };
  const geotagPublication = () => {
    const patches = new Map<string, {
      path: string; version: number; epoch: number; location: GeolocationValue | null;
    }>();
    let timer: number | null = null;
    const flush = () => {
      const pending = [...patches.values()];
      patches.clear();
      const byId = new Map<number, Partial<ImageEntry>>();
      for (const item of pending) {
        if (item.epoch !== EPOCH) continue;
        const photo = listRef.current.find((candidate) =>
          candidate.path === item.path && (candidate.version ?? 0) === item.version);
        if (photo) byId.set(photo.imgid, { location: item.location });
      }
      if (byId.size) patchImages(byId);
    };
    const queue = (target: { path: string; version?: number; epoch: number }, location: GeolocationValue | null) => {
      patches.set(geotagTargetKey(target), {
        path: target.path, version: target.version ?? 0, epoch: target.epoch,
        location: location ? { ...location } : null,
      });
      if (timer === null) timer = window.setTimeout(() => { timer = null; flush(); }, 250);
    };
    const queueReply = (target: { path: string; version?: number; epoch: number }, reply: GeotagWireReply) => {
      const location = geotagPublicationValue(reply);
      if (location !== undefined) queue(target, location);
    };
    const finish = () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      flush();
    };
    return { queue, queueReply, finish };
  };
  const geotagEligibility = (target: GeotagDraftTarget) => {
    const draft = geotagState().draft;
    return draft ? geotagTargetEligibility(listRef.current, target, geotagTargetProposal(draft, target), draft.replaceExisting) : "index-only";
  };
  const stopGeotag = () => {
    const id = geotagJobRef.current;
    const job = jobs.find((candidate) => candidate.id === id && candidate.cancel === "geotag" && candidate.summary === null);
    if (job) stopJob(job);
  };
  const applyGeotag = (applyMode: "apply" | "retry") => {
    const draft = geotagState().draft;
    if (!draft || geotagOperationActive()) return;
    const planned = planGeotagApply(applyMode, geotagEligibility, EPOCH);
    if (!planned.length) return;
    const publication = geotagPublication();
    void runGeotagJob(t("geotag.jobApply"), planned.length, async (advance, stopping, jobId) => {
      geotagJobRef.current = jobId;
      try {
        return await runGeotagApply(applyMode, {
          candidates: planned,
          epoch: () => EPOCH,
          eligibility: geotagEligibility,
          stopped: stopping,
          progress: (done) => advance(done),
          write: async (target, epoch, proposed) => {
            const expected = target.expected.known ? target.expected.value : null;
            if (!proposed) throw new Error(t("geotag.draftDisappeared"));
            const reply = await commands.locationSet(target.path, target.version, epoch, expected, { ...proposed, elevation: null }, false, false);
            publication.queueReply(target, reply);
            return reply;
          },
        });
      } finally {
        publication.finish();
        if (geotagJobRef.current === jobId) geotagJobRef.current = null;
      }
    }, (runId) => {
      if (runId === null) return null;
      const run = geotagState().run;
      const incomplete = !!run && !!(run.counts.failed || run.counts.conflicted || run.counts.unknown || run.counts.notAttempted);
      return { text: t(incomplete ? "geotag.jobFailed" : "geotag.jobDone"), ok: !incomplete };
    });
  };
  const undoGeotag = (selection?: readonly string[]) => {
    const entry = geotagState().undo;
    if (!entry || geotagOperationActive()) return;
    const planned = planGeotagUndo(selection, EPOCH);
    if (!planned.length) return;
    const publication = geotagPublication();
    void runGeotagJob(t("geotag.jobUndo"), planned.length, async (advance, stopping, jobId) => {
      geotagJobRef.current = jobId;
      try {
        return await runGeotagUndo({
          epoch: () => EPOCH,
          stopped: stopping,
          progress: (done) => advance(done),
          write: async (target: GeotagUndoTarget, epoch) => {
            const reply = await commands.locationSet(target.path, target.version, epoch, target.after, target.before, true, false);
            publication.queueReply(target, reply);
            return reply;
          },
        }, planned);
      } finally {
        publication.finish();
        if (geotagJobRef.current === jobId) geotagJobRef.current = null;
      }
    }, (runId) => {
      if (runId === null) return null;
      const complete = !geotagState().undo;
      return { text: t(complete ? "geotag.jobUndone" : "geotag.jobFailed"), ok: complete };
    });
  };
  const acceptGeotagRead = (target: GeotagDraftTarget | GeotagUndoTarget, read: GeotagAuthoritativeRead): boolean => {
    if ("expected" in target) {
      if (target.outcome.status === "unknown") return rereadGeotagTarget(target, read, target.runId);
      if (read.epoch > target.epoch) return recoverGeotagDraftTarget(target, read);
      if (target.outcome.status === "conflicted") return revalidateGeotagTarget(target, read);
      return false;
    }
    if (target.outcome.status === "unknown" || read.epoch > target.epoch)
      return rereadGeotagUndoTarget(target, read, target.runId);
    if (target.outcome.status === "conflicted") return revalidateGeotagTarget(target, read);
    return false;
  };
  const rereadGeotag = async (target: GeotagDraftTarget | GeotagUndoTarget) => {
    const publication = geotagPublication();
    try {
      const reply = await commands.locationGet(target.path, target.version, EPOCH);
      const accepted = acceptGeotagRead(target, {
        path: reply.path, version: reply.version, imgid: reply.imgid, epoch: reply.epoch, current: reply.current,
      });
      if (accepted) publication.queue(reply, reply.current);
    } catch (error) { setStatus(t("geotag.rereadFailed", { error: String(error) })); }
    finally { publication.finish(); }
  };
  const pressPhotoForMap = (photo: ImageEntry, event: PointerEvent<HTMLElement>) => {
    if (modeRef.current !== "geotag") return;
    // Capture exact targets at pointer-down, as App does; a selection change
    // while travelling must not change the meaning of this drag.
    const targets = geotagTargets(photo, listRef.current, selectionRef.current);
    pressPhoto(event, {
      count: () => targets.length,
      from: () => [],
      drop: () => {},
      map: {
        over: (x, y) => modeRef.current === "geotag" && !!dropReader.current?.over(x, y),
        drop: (x, y) => {
          if (modeRef.current !== "geotag") return;
          void dropReader.current?.drop(x, y).then((point) => {
            if (point && modeRef.current === "geotag") stageGeotagTargets(point.coordinates, targets, point);
          }).catch(() => {});
        },
      },
    });
  };
  const pickStripPhoto = (photo: ImageEntry, event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const order = targetPhotos;
    const base = gridActivePhoto(order, selectionRef.current, stripAnchor.current)?.imgid ?? null;
    const from = event.shiftKey && !cmd(event) ? (stripAnchor.current ?? base) : null;
    if (from === null || !order.some((image) => image.imgid === from)) stripAnchor.current = photo.imgid;
    if (cmd(event)) {
      setSelection((old) => {
        const next = new Set(old);
        if (next.has(photo.imgid)) next.delete(photo.imgid); else next.add(photo.imgid);
        return next;
      });
      return;
    }
    if (from !== null) {
      const range = gridSelectionRange(order, from, photo.imgid);
      if (range) { setSelection(range); return; }
    }
    setSelection(new Set([photo.imgid]));
  };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 340px", gap: 8, height: "100vh", padding: 8, boxSizing: "border-box" }}>
      <section className="center" id="center">{large && <div className="map-large" ref={setSlot} />}</section>
      <aside className="right" id="panel" style={{ width: 340, overflow: "auto" }}><div className="panel-head"><h1>Map</h1></div>
        <div className="panel-body" style={{ padding: "0 12px" }}><MapPanel images={mapped} dates={<MapDates state={find} onChange={setFind} images={list} immichAvailable={false} />} thumbs={thumbs} largeSlot={slot} folder="Spring" selection={selection}
          onPickPhoto={(photo) => setSelection(new Set([photo.imgid]))} onOpenPhoto={(photo) => Object.assign(window, { opened: photo.imgid })}
          onShowGrid={() => setTrip({ large: false })} onSearchSetUp={() => Object.assign(window, { searchSetUp: true })}
          mode={mode} onMode={geotagMode ? setMode : () => {}} geotag={<GeotagPanel photos={list} view={list} selection={selection} companions={NO_COMPANIONS}
            busy={geotagOperationActive(geotag)} epoch={EPOCH} onStage={stageGeotagTargets} onApply={applyGeotag}
            onRefine={() => refineReader.current?.()} onStop={stopGeotag} onUndo={undoGeotag}
            onReread={(target) => void rereadGeotag(target)} />}
          targetStrip={<GeotagTargetStrip photos={targetPhotos} thumbs={thumbs} selection={selection}
            epoch={EPOCH} busy={geotagOperationActive(geotag)} needsOnly={needsOnly} onNeedsOnly={setNeedsOnly}
            onSelectAll={() => setSelection(new Set(targetPhotos.map((photo) => photo.imgid)))}
            onPick={pickStripPhoto} onPress={pressPhotoForMap} />}
          pointReader={pointReader} dropReader={dropReader} refineReader={refineReader}
          onGeotagPoint={(point) => stageGeotagPoint(point)}
          captureGeotagPoint={captureGeotagPoint}
          onGeotagDraft={reviewGeotagGroup} />
        {!!status && <p className="note-plain" data-geotag-status role="status">{status}</p>}
        </div></aside>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
