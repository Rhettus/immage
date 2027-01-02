// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map panel: where the photos in the grid were taken, on a globe to turn
// and zoom, and the trip they make played along the map. a place clicked here
// is shown alone in the grid. the map itself can move to the middle of the
// window and back; it is one element that changes places, so it never reloads
import { ChevronLeft, ChevronRight, CircleDot, Maximize2, Minimize2, Minus, Pause, Play, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { commands, type Place, type PlaceName } from "./commands";
import { formatDate, formatNumber, language, t } from "./i18n";
import { takenAt, type ImageEntry } from "./library";
import { mapCredit, type MapLook, type MapProjection } from "./mapStyles";
import "./map.css";
import { SegmentedControl } from "./SegmentedControl";
import { hasLocation } from "./filter";
import { baseName } from "./paths";
import { MAX_STOPS, inArea, photoShown, timeline, tripStops, type Area, type LngLat, type Stop } from "./tripModel";
import { drawCard } from "./tripOverlay";
import type { HoveredDot, TripScene } from "./tripScene";
import { keepMapSize, keptLarge, setTrip, tripState, useTrip } from "./tripStore";
import { hoverLayout, type MapHover } from "./mapModel";
import { MapHoverPhotos, MapPhotoStrip, MapSearch, MapThumb, usePlaceName, type Hovered, type OwnPlace, type Thumbs } from "./MapOverlays";
import { automaticTitle, countryName, degrees, placeTitle } from "./placeTitle";
import { NAME_LENGTH, namePlace, ownPlaceName, useOwnPlaces } from "./ownPlaces";
import { PeopleMenu, type MenuState } from "./PeopleMenu";
import { COORDINATE_TOLERANCE, geotagGroups, sameCoordinates, type GeoCoordinates } from "./geotagModel";
import { clearGeotagDraft, geotagState as readGeotagState, useGeotag } from "./geotagStore";
import { GeotagDiscardDialog } from "./GeotagPanel";
import { usePhotoDrag } from "./photoDrag";
import { TripVideoDialog } from "./TripVideoDialog";
import type { VideoSettings } from "./tripVideo";
import { runTripVideo, useJobs } from "./background";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

export type { Thumbs };

const at = (i: ImageEntry): LngLat => [i.location!.longitude, i.location!.latitude];
const photosIn = (area: Area, images: readonly ImageEntry[]) => new Set(images.filter((i) => inArea(area, at(i))).map((i) => i.imgid));
const kilometers = (km: number) => formatNumber(km, { style: "unit", unit: "kilometer", maximumFractionDigits: km < 10 ? 1 : 0 });
const samePlaces = (a: readonly ImageEntry[], b: readonly ImageEntry[]) => a.length === b.length && a.every((i, n) => {
  const j = b[n];
  return i === j || (i.imgid === j.imgid && i.location!.latitude === j.location!.latitude && i.location!.longitude === j.location!.longitude && takenAt(i) === takenAt(j));
});

export { placeTitle };

/** The name in a row of the list, as a field. Enter or the focus leaving saves, Escape leaves it as it was; emptied, the automatic name comes back. */
function PlaceNameField({ name, automatic, onSave, onClose }: { name: string; automatic: string; onSave(name: string): void; onClose(): void }) {
  const [text, setText] = useState(name);
  const input = useRef<HTMLInputElement>(null), done = useRef(false);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const end = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save && text.trim() !== name) onSave(text);
    onClose();
  };
  return <input ref={input} className="map-place-name" value={text} placeholder={automatic} maxLength={NAME_LENGTH} spellCheck={false}
    aria-label={t("map.renameField")} onChange={(e) => setText(e.target.value)} onBlur={() => { if (document.hasFocus()) end(true); }}
    onKeyDown={(e) => {
      e.stopPropagation();   // typing is not the grid's shortcuts
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); end(e.key === "Enter"); }
    }} />;
}

export type GeotagSavedPlace = { at: LngLat; photos: number[] };
const savedDegrees = (n: number) => formatNumber(n, { minimumFractionDigits: 6, maximumFractionDigits: 6 });
/** Labels for one bounded saved-place page. Distinct places never hide behind
 * an aggregate stop name or the same two-decimal coordinate fallback. */
export function geotagSavedPlaceTitles(places: readonly GeotagSavedPlace[], names: readonly PlaceName[] = []): string[] {
  const coordinates = places.map((place) => `${savedDegrees(place.at[1])}°, ${savedDegrees(place.at[0])}°`);
  const bases = places.map((place, index) => ownPlaceName(place.at) ?? names[index]?.name
    ?? (names[index]?.country ? countryName(names[index].country) : ""));
  const counts = new Map<string, number>();
  for (const base of bases) if (base) counts.set(base, (counts.get(base) ?? 0) + 1);
  return bases.map((base, index) => !base ? coordinates[index]
    : `${base}${counts.get(base)! > 1 ? ` · ${coordinates[index]}` : ""}`);
}
export const geotagSavedPlaceNamePoints = (places: readonly GeotagSavedPlace[]): [number, number][] =>
  places.map((place) => [place.at[1], place.at[0]]);
/** The Geotag keyboard choices for saved places: one per distinct located-photo
 * coordinate, grouped by the same ~1e-6° rule as identical map clusters and
 * draft groups, in the photos' own order. These are actual photo coordinates —
 * including undated photos, which a trip's stops leave out — never stop
 * aggregates, and a choice always means its own coordinates.
 *
 * Representatives live in buckets twice the comparison tolerance. Only the
 * nine neighboring buckets are read, rather than scanning every earlier place.
 * The wider buckets keep a matching pair within one bucket even when floating
 * point rounds a quotient across an integer boundary; sameCoordinates makes
 * the exact final comparison, and the lowest matching index preserves the
 * original first-place rule. */
export function geotagSavedPlaces(images: readonly ImageEntry[]): GeotagSavedPlace[] {
  const places: GeotagSavedPlace[] = [];
  const buckets = new Map<string, number[]>();
  const bucketDegrees = COORDINATE_TOLERANCE * 2;
  const latitudeMax = Math.round(180 / bucketDegrees);
  const longitudeCount = Math.round(360 / bucketDegrees);
  const wrapLongitude = (bucket: number) => (bucket % longitudeCount + longitudeCount) % longitudeCount;
  for (const image of images) {
    if (!hasLocation(image)) continue;
    const coordinates = { latitude: image.location!.latitude, longitude: image.location!.longitude };
    const latitude = Math.floor((coordinates.latitude + 90) / bucketDegrees);
    const longitude = wrapLongitude(Math.floor((coordinates.longitude + 180) / bucketDegrees));
    let match = -1;
    for (let lat = latitude - 1; lat <= latitude + 1; lat++) {
      if (lat < 0 || lat > latitudeMax) continue;
      for (let lon = longitude - 1; lon <= longitude + 1; lon++) {
        const indices = buckets.get(`${lat}:${wrapLongitude(lon)}`);
        if (!indices) continue;
        for (const index of indices) {
          if (match >= 0 && index > match) continue;
          const candidate = places[index];
          if (sameCoordinates({ latitude: candidate.at[1], longitude: candidate.at[0] }, coordinates)) match = index;
        }
      }
    }
    if (match >= 0) {
      places[match].photos.push(image.imgid);
      continue;
    }
    const index = places.length;
    places.push({ at: [coordinates.longitude, coordinates.latitude], photos: [image.imgid] });
    const key = `${latitude}:${longitude}`;
    const indices = buckets.get(key);
    if (indices) indices.push(index);
    else buckets.set(key, [index]);
  }
  return places;
}

/** The clamped quick-choice page. The complete saved-place array stays in
 * memory, but only this slice is mounted and labelled at once. */
export function geotagSavedPlacePage(count: number, requested: number, max = MAX_STOPS) {
  const total = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  const size = Math.max(1, Math.floor(Number.isFinite(max) && max > 0 ? max : MAX_STOPS));
  const pages = Math.max(1, Math.ceil(total / size));
  const request = Number.isFinite(requested) ? Math.floor(requested) : 0;
  const page = Math.max(0, Math.min(request, pages - 1));
  const start = page * size;
  return { page, pages, start, end: Math.min(total, start + size) };
}

const day = (taken: string) => {
  const m = /^(\d{4}):(\d\d):(\d\d)/.exec(taken);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};
const DATE = { day: "numeric", month: "short", year: "numeric" } as const;
const dates = (stop: Stop) => {
  const from = day(stop.from), to = day(stop.to);
  if (!from) return "";
  return !to || +from === +to ? formatDate(from, DATE) : new Intl.DateTimeFormat(language, DATE).formatRange(from, to);
};
const clock = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;

/** a stop's photo in the playback: the best rated, and of those the one nearest the middle of the stay */
export function coverOf(stop: Stop, byId: ReadonlyMap<number, ImageEntry>): number {
  const middle = (stop.photos.length - 1) / 2;
  let best = 0;
  for (let i = 1; i < stop.photos.length; i++) {
    const by = (byId.get(stop.photos[i])?.rating ?? 0) - (byId.get(stop.photos[best])?.rating ?? 0);
    if (by > 0 || (by === 0 && Math.abs(i - middle) < Math.abs(best - middle))) best = i;
  }
  return stop.photos[best];
}

export type MapMode = "places" | "geotag";
export type MapGeotagPoint = {
  coordinates: GeoCoordinates;
  approximate: boolean;
  label?: string;
};
export type MapPointReader = {
  current: ((x: number, y: number) => MapGeotagPoint | null) | null;
};
/** App's photo-drag adapter reads the map's shared Geotag click/drop
 * dispatcher through this. `over` is synchronous so the drag can track the
 * pointer and accepts pins, clusters and valid empty map alike; `drop`
 * resolves what a release stages, or null when it stages nothing (an overlay,
 * a point off the canvas or the globe, or a mixed cluster that only expands). */
export type MapDropReader = {
  current: { over(x: number, y: number): boolean; drop(x: number, y: number): Promise<MapGeotagPoint | null> } | null;
};
export type MapRefineReader = { current: (() => void) | null };

export function MapPanel({ images, thumbs, largeSlot, folder, mode, onMode, geotag, targetStrip, pointReader, dropReader, refineReader, onGeotagPoint, captureGeotagPoint, onGeotagDraft, geotagBusy, onGeotagBusy, selection, onPickPhoto, onOpenPhoto, onShowGrid, onSearchSetUp, dates: dateFilter }: {
  /** the grid's photos before a place was picked, a stack as its cover */
  images: readonly ImageEntry[];
  thumbs: Thumbs;
  /** where the map goes while it is large */
  largeSlot: HTMLElement | null;
  /** the open folder's name, for a video's file */
  folder: string;
  mode: MapMode;
  onMode: (mode: MapMode) => void;
  /** the connected GeotagPanel, rendered only in Geotag mode */
  geotag: ReactNode;
  /** the large-map target strip, portaled over the map only in Geotag mode */
  targetStrip?: ReactNode;
  /** App's photo-drag adapter reads validated map coordinates through this */
  pointReader: MapPointReader;
  /** App's photo-drag adapter reads the shared Geotag click/drop dispatcher through this */
  dropReader?: MapDropReader;
  /** zooms an approximate draft so it can be staged precisely again */
  refineReader?: MapRefineReader;
  onGeotagPoint: (point: MapGeotagPoint) => void;
  /** captures exact targets before an asynchronous map click resolves */
  captureGeotagPoint?: () => (point: MapGeotagPoint) => void;
  /** an existing draft pin opens its review dialog */
  onGeotagDraft?: (id: number) => void;
  /** an Apply/Undo or the recovery lock owns Geotag: mode changes and draft discards refuse while it is set */
  geotagBusy?: boolean;
  /** called when a mode change or discard is refused because geotagBusy is set */
  onGeotagBusy?: () => void;
  /** the grid's selection, and a click in the picked photos over the large map: they stand in for the grid it covers */
  selection: ReadonlySet<number>;
  onPickPhoto(image: ImageEntry, e: MouseEvent, order: readonly ImageEntry[]): void;
  onOpenPhoto(image: ImageEntry): void;
  /** the date filter (MapDates), over the list of places */
  dates?: ReactNode;
  /** the grid, with the picked photos in it */
  onShowGrid(): void;
  /** Preferences, where the key for the place search goes */
  onSearchSetUp?(): void;
}) {
  const trip = useTrip();
  const geotagState = useGeotag();
  const photoDrag = usePhotoDrag();
  // Only a drag created with DragStart.map belongs to this surface. Folder
  // and cull-set drags must not suspend the map or show its drop hint.
  const mapDragging = !!photoDrag?.mapActive;
  const draftPins = useMemo(() => {
    const draft = geotagState.draft;
    if (mode !== "geotag" || !draft) return [];
    return geotagGroups(draft).flatMap((group) => {
      const count = draft.targets.filter((target) => (target.groupId ?? 0) === group.id).length;
      return count ? [{ id: group.id, at: [group.proposed.longitude, group.proposed.latitude] as [number, number], count, approximate: group.approximate, label: group.label }] : [];
    });
  }, [geotagState.draft, mode]);
  const pointCallback = useRef(onGeotagPoint);
  pointCallback.current = onGeotagPoint;
  const captureCallback = useRef(captureGeotagPoint);
  captureCallback.current = captureGeotagPoint;
  const draftCallback = useRef(onGeotagDraft);
  draftCallback.current = onGeotagDraft;
  const now = useMemo(() => images.filter((i) => hasLocation(i)), [images]);
  const byId = useMemo(() => new Map(now.map((i) => [i.imgid, i])), [now]);
  // the list is a new one after every rating or edit: the trip and the map start over only when a place or a time changed
  const kept = useRef(now);
  if (kept.current !== now && !samePlaces(kept.current, now)) kept.current = now;
  const located = kept.current;
  const stops = useMemo(() => tripStops(located.map((i) => ({ id: i.imgid, latitude: i.location!.latitude, longitude: i.location!.longitude, taken: takenAt(i) }))), [located]);
  const times = useMemo(() => timeline(stops), [stops]);
  // Geotag's keyboard choices read the photos' own coordinates, not the trip's
  // stop aggregates: an undated photo has a place but no turn on the route.
  const savedPlaces = useMemo(() => geotagSavedPlaces(located), [located]);
  // Bound the mounted choices; names reuse the trip's bounded lookups below.
  // Previous/Next are ordinary buttons, so every page is keyboard reachable.
  const [savedPageRequest, setSavedPageRequest] = useState(0);
  const { page: savedPage, pages: savedPageCount, start: savedStart, end: savedEnd } =
    geotagSavedPlacePage(savedPlaces.length, savedPageRequest);
  const savedChoices = useMemo(() => savedPlaces.slice(savedStart, savedEnd),
    [savedPlaces, savedStart, savedEnd]);
  const cycleSavedPage = (step: number) => setSavedPageRequest((current) => {
    const page = Math.max(0, Math.min(current, savedPageCount - 1));
    return (page + step + savedPageCount) % savedPageCount;
  });
  const [names, setNames] = useState<{ stops: Stop[]; names: PlaceName[] } | null>(null);
  useEffect(() => {
    let live = true;
    if (stops.length) commands.placeNames(stops.map((s): [number, number] => [s.at[1], s.at[0]]))
      .then((found) => { if (live) setNames({ stops, names: found }); }, () => {});
    return () => { live = false; };
  }, [stops]);
  // until the new names arrive, a place that has not moved keeps the one it had
  const nameOf = (stop: Stop) => names?.names[names.stops.findIndex((s) => s === stop || (s.at[0] === stop.at[0] && s.at[1] === stop.at[1]))];
  const ownNames = useOwnPlaces();
  const [renaming, setRenaming] = useState<string | null>(null);   // the row whose name is a field
  const [placeMenu, setPlaceMenu] = useState<MenuState | null>(null);
  const title = (i: number) => placeTitle(stops[i], nameOf(stops[i]));
  // Name only the mounted page, at each place's own coordinates. Late answers
  // from an earlier page cannot relabel the current choices.
  const [savedNames, setSavedNames] = useState<{ choices: readonly GeotagSavedPlace[]; names: PlaceName[] } | null>(null);
  useEffect(() => {
    let live = true;
    if (!savedChoices.length) { setSavedNames(null); return () => { live = false; }; }
    commands.placeNames(geotagSavedPlaceNamePoints(savedChoices))
      .then((found) => { if (live) setSavedNames({ choices: savedChoices, names: found }); }, () => {});
    return () => { live = false; };
  }, [savedChoices]);
  const savedTitles = geotagSavedPlaceTitles(savedChoices,
    savedNames?.choices === savedChoices ? savedNames.names : []);

  // the map's own element, moved between the panel and the middle of the window
  const [stage] = useState(() => { const el = document.createElement("div"); el.className = "map-stage"; return el; });
  const small = useRef<HTMLDivElement>(null);
  const scene = useRef<TripScene | null>(null);
  const card = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [leaveGeotag, setLeaveGeotag] = useState(false);
  const [offline, setOffline] = useState(false);
  const large = trip.large && !!largeSlot;
  useLayoutEffect(() => {
    (large ? largeSlot! : small.current!).appendChild(stage);
    scene.current?.resize();
    return () => { stage.remove(); };
  }, [large, largeSlot, stage]);

  const [armed, setArmed] = useState(false);
  const [hovered, setHovered] = useState<Hovered | null>(null);
  const showHovered = (dot: HoveredDot | null) => {
    if (!dot) { setHovered(null); return null; }
    const { byId: known, hover } = latest.current;
    const photos = dot.ids.flatMap((id) => known.get(id) ?? []);
    if (!photos.length) return null;
    const layout = hoverLayout(hover, dot, { width: stage.clientWidth, height: stage.clientHeight }, photos.length);
    setHovered({ photos, at: dot.at, layout });
    return layout.keep;
  };
  // Escape takes away the last thing put on the map, before the grid hears it
  const escape = useRef<() => boolean>(() => false);
  escape.current = () => {
    if (armed) { scene.current?.armArea(false); return true; }
    if (hovered) { scene.current?.closeHover(); return true; }
    if (trip.area || (trip.pick && large)) { all(); return true; }
    return false;
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as HTMLElement | null)?.closest?.("input:not([type=range]), textarea, select") || document.querySelector(".modal-backdrop, [role=dialog], dialog[open], .context-menu")) return;
      if (escape.current()) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  const seconds = useRef(0);
  const [shownAt, setShownAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const pick = (ids: number[]) => { setPlaying(false); setTrip({ pick: new Set(ids) }); };
  // closed, the panel leaves nothing picked: opened again, it shows every place
  // and at the size it was last given, whatever it was shown at for a moment
  useEffect(() => () => setTrip({ pick: null, large: keptLarge() }), []);
  // a picked place that gained or lost photos stays picked, with the photos it has now
  const before = useRef(stops);
  useEffect(() => {
    const old = before.current, { pick: ids } = tripState();
    before.current = stops;
    if (!ids || old === stops) return;
    const { area } = tripState();
    if (area) { setTrip({ pick: photosIn(area, located), area }); return; }
    const was = old.some((s) => s.photos.length === ids.size && s.photos.every((id) => ids.has(id)));
    const next = was ? stops.find((s) => s.photos.some((id) => ids.has(id))) : null;
    if (next) setTrip({ pick: new Set(next.photos) });
    else if (was || !located.some((i) => ids.has(i.imgid))) setTrip({ pick: null });
  }, [stops, located]);
  const latest = useRef({ located, stops, pick, look: trip.look, projection: trip.projection, mode, hover: trip.hover, byId });
  latest.current = { located, stops, pick, look: trip.look, projection: trip.projection, mode, hover: trip.hover, byId };

  useEffect(() => {
    let live = true;
    const holder = stage.appendChild(document.createElement("div"));
    holder.className = "map-canvas";
    const over = card.current = stage.appendChild(document.createElement("canvas"));
    over.className = "map-card";
    void import("./tripScene").then(({ TripScene, canDrawMap }) => {
      if (!live) return;
      if (!canDrawMap()) { setState("failed"); return; }
      const now = latest.current;
      const s = scene.current = new TripScene(holder, { look: now.look, projection: now.projection, onTrouble: setOffline,
        geotag: now.mode === "geotag",
        onPick: (ids) => latest.current.pick(ids), onGrab: () => setPlaying(false),
        onLocation: (at, approximate) => pointCallback.current({
          coordinates: { latitude: at[1], longitude: at[0] }, approximate,
        }),
        captureLocation: () => {
          const commit = captureCallback.current?.();
          return commit ? (point: { at: LngLat; approximate: boolean; label?: string }) => commit({
            coordinates: { latitude: point.at[1], longitude: point.at[0] }, approximate: point.approximate,
            ...(point.label ? { label: point.label } : {}),
          }) : undefined;
        },
        onDraft: (id) => draftCallback.current?.(id),
        onHover: (dot) => showHovered(dot),
        onArmed: setArmed,
        onArea: (area) => setTrip({ pick: photosIn(area, latest.current.located), area }),
        areaLabel: (area) => {
          const { located: all } = latest.current;
          let n = 0;
          for (const i of all) if (inArea(area, at(i))) n++;
          return t("map.areaLabel", { photos: t("map.photos", { n }), distance: kilometers(area.km) });
        },
      });
      if (import.meta.env.DEV) Object.assign(window, { mapScene: s });   // for the harness
      const canvas = s.map.getCanvas();
      canvas.setAttribute("aria-label", t("map.canvas"));
      s.setPhotos(now.located.map((i) => ({ id: i.imgid, at: at(i) })));
      s.setTrip(now.stops);
      if (now.mode !== "geotag") s.look(now.located.map(at), false);
      void s.map.once("idle").then(() => { stage.dataset.drawn = ""; });   // for the app's tests: the first map is there
      setState("ready");
    }).catch(() => { if (live) setState("failed"); });
    const sized = new ResizeObserver(() => scene.current?.resize());
    sized.observe(stage);
    return () => {
      live = false;
      sized.disconnect();
      scene.current?.destroy();
      scene.current = null;
      holder.remove();
      over.remove();
    };
  }, [stage]);

  useEffect(() => {
    const s = scene.current;
    if (!s || state !== "ready") return;
    s.setGeotag(mode === "geotag");
    s.setDrafts(draftPins);
  }, [mode, draftPins, state]);
  // Drag suspension is not a scene-data change. In particular, pointerup
  // clears mapDragging before the asynchronous drop resolves; this effect must
  // not reapply drafts and invalidate that drop's captured generation.
  useEffect(() => {
    const s = scene.current;
    if (!s || state !== "ready") return;
    s.setDragSuspended(mapDragging && mode === "geotag");
  }, [mapDragging, mode, state]);
  useEffect(() => () => scene.current?.setDragSuspended(false), []);

  useEffect(() => {
    pointReader.current = (x, y) => {
      const point = scene.current?.pointAt(x, y);
      return point ? {
        coordinates: { latitude: point.at[1], longitude: point.at[0] },
        approximate: point.approximate,
      } : null;
    };
    return () => { pointReader.current = null; };
  }, [pointReader, state]);

  // The photo-drag adapter reads the same dispatcher a click uses, in Geotag
  // mode only: `over` tracks the pointer synchronously, `drop` resolves what
  // a release stages. pointReader stays for callers that read empty map only.
  useEffect(() => {
    if (!dropReader) return;
    const s = scene.current;
    if (state !== "ready" || mode !== "geotag" || !s) { dropReader.current = null; return; }
    dropReader.current = {
      over: (x, y) => s.geotagOver(x, y),
      drop: async (x, y) => {
        const point = await s.geotagDrop(x, y);
        return point ? {
          coordinates: { latitude: point.at[1], longitude: point.at[0] },
          approximate: point.approximate,
          ...(point.label ? { label: point.label } : {}),
        } : null;
      },
    };
    return () => { dropReader.current = null; };
  }, [dropReader, state, mode]);

  useEffect(() => {
    if (!refineReader) return;
    refineReader.current = () => scene.current?.zoomBy(2);
    return () => { refineReader.current = null; };
  }, [refineReader, state]);

  useEffect(() => {
    const ready = mode === "geotag" && !!photoDrag?.mapActive && !!photoDrag.mapOver;
    stage.classList.toggle("map-drop-ready", ready);
    if (ready) stage.dataset.dropReady = "";
    else delete stage.dataset.dropReady;
    return () => { stage.classList.remove("map-drop-ready"); delete stage.dataset.dropReady; };
  }, [stage, mode, photoDrag?.mapActive, photoDrag?.mapOver]);

  // a folder read bit by bit brings its photos in bits: the view follows only until the user moves the map
  const fitted = useRef("");
  useEffect(() => {
    const s = scene.current;
    if (!s || state !== "ready") return;
    s.setPhotos(located.map((i) => ({ id: i.imgid, at: at(i) })));
    s.setTrip(stops);
    setPlaying(false);
    seconds.current = 0;
    setShownAt(0);
    clearCard();
    const extent = stops.map((x) => x.at.map((n) => n.toFixed(1)).join()).join(";");
    if (mode !== "geotag" && extent !== fitted.current) {
      fitted.current = extent;
      // a filter changed while an area is picked: the view stays on the area
      if (!tripState().area) s.look(located.map(at), true);
    }
  }, [located, stops, state, mode]);
  useEffect(() => { if (state === "ready") scene.current?.setArea(trip.area); }, [trip.area, state, located]);   // its label counts the photos
  useEffect(() => { scene.current?.closeHover(); }, [trip.hover, large]);
  useEffect(() => { scene.current?.setLook(trip.look); }, [trip.look, state]);
  useEffect(() => { scene.current?.setProjection(trip.projection); }, [trip.projection, state]);

  const clearCard = () => { const c = card.current; c?.getContext("2d")!.clearRect(0, 0, c.width, c.height); };
  const titleRef = useRef(title);
  titleRef.current = title;
  const show = (s: number) => {
    seconds.current = s;
    setShownAt(s);
    const now = scene.current?.showMoment(s), c = card.current;
    if (!now || !c) return;
    const k = window.devicePixelRatio || 1, w = Math.round(stage.clientWidth * k), h = Math.round(stage.clientHeight * k);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } else clearCard();
    const cover = coverOf(stops[now.stop], byId);
    thumbs.request([cover]);
    drawCard(c.getContext("2d")!, w, h, { photo: thumbs.get(cover) ?? null, title: titleRef.current(now.stop), alpha: photoShown(times, now, s) });
  };
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    if (!playing) return;
    let frame = 0, last = 0;
    const step = (ms: number) => {
      // a window that was hidden goes on from where it was, not from where it would have been
      const s = seconds.current + (last ? Math.min(100, ms - last) / 1000 : 0);
      last = ms;
      if (s >= times.duration) { showRef.current(times.duration); setPlaying(false); return; }
      showRef.current(s);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [playing, times]);

  const open = (image: ImageEntry) => { scene.current?.closeHover(); onOpenPhoto(image); };
  // a place visited twice is two stops, but one place to look for
  const own = useMemo(() => {
    const places = new Map<string, OwnPlace>();
    stops.forEach((s, i) => {
      const name = title(i), known = places.get(name);
      if (known) known.photos.push(...s.photos); else places.set(name, { title: name, photos: [...s.photos] });
    });
    return [...places.values()];
  }, [stops, names, ownNames]);
  const goTo = (place: Place) => {
    setPlaying(false); clearCard();
    const b = place.bounds;   // south, west, north, east
    scene.current?.find([place.longitude, place.latitude], b ? [b[1], b[0], b[3], b[2]] : undefined);
  };
  const goToOwn = (place: OwnPlace) => {
    setPlaying(false); clearCard();
    scene.current?.clearFound();
    scene.current?.look(place.photos.flatMap((id) => { const e = byId.get(id); return e ? [at(e)] : []; }), true);
    if (mode === "places") pick(place.photos);
  };
  const strip = useMemo(() => trip.pick ? now.filter((i) => trip.pick!.has(i.imgid)) : [], [now, trip.pick]);
  const stripName = usePlaceName(large && mode === "places" && trip.pick && !trip.area && strip.length ? at(strip[0]) : null);
  const pickedStop = trip.pick ? stops.findIndex((_, i) => picked(i)) : -1;   // called what its row is
  const all = () => { setPlaying(false); clearCard(); setTrip({ pick: null }); scene.current?.look(located.map(at), true); };
  const choose = (i: number) => {
    const ids = stops[i].photos;
    if (picked(i)) { all(); return; }
    clearCard();
    pick(ids);
    scene.current?.look(ids.flatMap((id) => { const e = byId.get(id); return e ? [at(e)] : []; }), true);
  };
  function picked(i: number) { return !!trip.pick && trip.pick.size === stops[i].photos.length && stops[i].photos.every((id) => trip.pick!.has(id)); }
  const [asking, setAsking] = useState(false);
  const exporting = useJobs().some((j) => j.cancel === "trip" && j.summary === null);
  const exportVideo = async (settings: VideoSettings) => {
    setAsking(false);
    setPlaying(false);
    const { makeVideo, videoSize, FPS } = await import("./tripVideo");
    const made = { stops, covers: stops.map((s) => coverOf(s, byId)), titles: stops.map((_, i) => title(i)), thumbs, look: trip.look, projection: trip.projection, settings };
    const [width, height] = videoSize(settings);
    let path = "";
    const begin = async () => {
      const file = await commands.tripExportBegin(t("map.video.title"), `${folder || t("app.panel.map")}.mp4`, width, height, FPS);
      path = file?.path ?? "";
      return file?.id ?? null;
    };
    await runTripVideo(t("map.video.exporting"), (advance, stopping) => makeVideo(made, begin, advance, stopping), (r) => r && ({ text: t(r.whole ? "map.video.done" : "map.video.donePartly", { name: baseName(path) }), ok: r.whole,
                      action: { label: t("library.import.text.showInFolder"), run: () => void revealItemInDir(path).catch(() => {}) } }));
  };
  const unplaced = images.length - located.length;
  const changeMode = (next: MapMode) => {
    if (next === mode) return;
    // an Apply/Undo or the recovery lock owns the panel until it finishes
    if (geotagBusy) { onGeotagBusy?.(); return; }
    if (next === "places" && mode === "geotag" && readGeotagState().draft) { setLeaveGeotag(true); return; }
    setPlaying(false);
    setAsking(false);
    clearCard();
    if (next === "geotag") setTrip({ pick: null });
    onMode(next);
  };

  const tools = (
    <div className="map-tools">
      <button className="tool" title={t("map.zoomIn")} aria-label={t("map.zoomIn")} onClick={() => scene.current?.zoomBy(1)}><Plus size={16} /></button>
      <button className="tool" title={t("map.zoomOut")} aria-label={t("map.zoomOut")} onClick={() => scene.current?.zoomBy(-1)}><Minus size={16} /></button>
      <button className="tool" title={t(large ? "map.smaller" : "map.larger")} aria-label={t(large ? "map.smaller" : "map.larger")}
              onClick={() => keepMapSize(!trip.large)}>{large ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
      {mode === "places" && located.length > 0 && <button className={`tool${armed || trip.area ? " on" : ""}`} title={t("map.area")} aria-label={t("map.area")} aria-pressed={armed || !!trip.area} data-map-area
              onClick={() => { if (armed) scene.current?.armArea(false); else if (trip.area) all(); else { setPlaying(false); clearCard(); scene.current?.browse(); scene.current?.armArea(true); } }}><CircleDot size={16} /></button>}
    </div>
  );
  return (
    <div className="map-panel">
      <SegmentedControl<MapMode> label={t("map.mode")} role="tablist" value={mode} onChange={changeMode}
        options={[{ value: "places", label: t("map.placesTab") }, { value: "geotag", label: t("geotag.tab") }]} />
      <div ref={small} className="map-small" hidden={large} />
      {createPortal(<>
        {state === "ready" && tools}
        {state === "ready" && <MapSearch own={own} onOwn={goToOwn} onPlace={goTo} onClear={() => scene.current?.clearFound()} onSetUp={onSearchSetUp} />}
        {armed && <p className="map-drag-hint">{t("map.areaHint")}</p>}
        {mode === "places" && hovered && <MapHoverPhotos hovered={hovered} thumbs={thumbs} onHold={(on) => scene.current?.holdHover(on)} onOpen={open}
          onAll={() => { pick(hovered.photos.map((i) => i.imgid)); scene.current?.closeHover(); }} />}
        {large && mode === "places" && trip.pick && !playing && <MapPhotoStrip title={trip.area ? t("map.areaTitle") : pickedStop >= 0 ? title(pickedStop) : stripName} photos={strip} thumbs={thumbs}
          selection={selection} onPick={onPickPhoto} onOpen={open} onGrid={onShowGrid} clearLabel={t(trip.area ? "map.areaClear" : "map.showAll")} onClear={all} />}
        {mode === "geotag" && mapDragging && <p className="map-drag-hint">{t("geotag.dragHint")}</p>}
        {large && mode === "geotag" && targetStrip}
        <p className="map-credit" dir="ltr">{mapCredit(trip.look)}</p>
      </>, stage)}
      {state === "failed" && <p className="note-plain" role="status">{t("map.noWebgl")}</p>}
      {offline && <p className="note-plain" role="status">{t("map.offline")}</p>}
      {mode === "places" && dateFilter}
      {mode === "places" && <>
        <SegmentedControl<MapLook> label={t("map.look")} value={trip.look} onChange={(look) => setTrip({ look })}
          options={[{ value: "dark", label: t("map.dark") }, { value: "light", label: t("map.light") }, { value: "satellite", label: t("map.satellite") }]} />
        <SegmentedControl<MapProjection> label={t("map.shape")} value={trip.projection} onChange={(projection) => setTrip({ projection })}
          options={[{ value: "globe", label: t("map.globe") }, { value: "mercator", label: t("map.flat") }]} />
        <div className="map-hover-choice"><span>{t("map.hover")}</span>
          <SegmentedControl<MapHover> label={t("map.hover")} value={trip.hover} onChange={(hover) => setTrip({ hover })}
            options={[{ value: "ring", label: t("map.ring") }, { value: "card", label: t("map.card") }]} /></div>
      </>}
      {mode === "places" && <>
      {stops.length > 1 && state === "ready" && (
        <div className="map-play">
          <button className="tool" title={t(playing ? "map.pause" : "map.play")} aria-label={t(playing ? "map.pause" : "map.play")}
                  onClick={() => { if (!playing && seconds.current >= times.duration) seconds.current = 0; setPlaying(!playing); }}>
            {playing ? <Pause size={17} /> : <Play size={17} />}</button>
          <input type="range" min={0} max={times.duration} step={0.05} value={shownAt} aria-label={t("map.position")}
                 aria-valuetext={clock(shownAt)} onChange={(e) => { setPlaying(false); show(Number(e.target.value)); }} />
          <span className="map-time">{clock(shownAt)} / {clock(times.duration)}</span>
        </div>
      )}
      {(stops.length > 0 || trip.pick) && (
        <div className="map-actions">
          {stops.length > 1 && state === "ready" && <button className="btn small map-export" disabled={exporting} onClick={() => setAsking(true)}>{t("map.video.open")}</button>}
          {trip.pick && <button className="btn small map-all" onClick={all}>{t("map.showAll")}</button>}
        </div>
      )}
      {asking && createPortal(<TripVideoDialog length={(speed) => clock(timeline(stops, speed).duration)} onExport={(s) => void exportVideo(s)} onClose={() => setAsking(false)} />, document.body)}
      {located.length === 0 ? <p className="note-plain">{t("map.none")}</p> : (
        <ul className="map-places" aria-label={t("map.places")}>
          {stops.map((s, i) => { const row = `${s.from}:${s.photos[0]}`; return (
            <li key={row}>
              {renaming === row ? <div className="map-place-edit">
                <MapThumb id={coverOf(s, byId)} thumbs={thumbs} />
                <span className="map-place"><PlaceNameField name={title(i)} automatic={automaticTitle(s, nameOf(s))}
                  onSave={(name) => namePlace(s.at, name)} onClose={() => setRenaming(null)} /><small>{dates(s)}</small></span>
                <span className="map-count" aria-hidden="true">{formatNumber(s.photos.length)}</span>
              </div> :
              <button className={picked(i) ? "on" : ""} aria-pressed={picked(i)}
                onClick={(e) => { if (e.detail < 2) choose(i); }} onDoubleClick={() => setRenaming(row)}
                onKeyDown={(e) => { if (e.key === "F2") { e.preventDefault(); e.stopPropagation(); setRenaming(row); } }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect(), keyed = !e.clientX && !e.clientY;
                  setPlaceMenu({ x: keyed ? r.left + 16 : e.clientX, y: keyed ? r.bottom : e.clientY, items: [
                    { label: t("map.rename"), run: () => setRenaming(row) },
                    ...(ownPlaceName(s.at) ? [{ label: t("map.renameRemove"), run: () => namePlace(s.at, "") }] : []),
                  ] });
                }}>
                <MapThumb id={coverOf(s, byId)} thumbs={thumbs} />
                <span className="map-place"><b>{title(i)}</b><small>{dates(s)}</small></span>
                <span className="map-count" aria-label={t("map.photos", { n: s.photos.length })}>{formatNumber(s.photos.length)}</span>
              </button>}
            </li>
          ); })}
        </ul>
      )}
      {placeMenu && <PeopleMenu menu={placeMenu} label={t("map.rename")} onClose={() => setPlaceMenu(null)} />}
      {located.length > 0 && unplaced > 0 && <p className="note-plain">{t("map.unplaced", { n: unplaced })}</p>}
      </>}
      {mode === "geotag" && <>
        {(savedPlaces.length > 0 || draftPins.length > 0) && <div className="geotag-map-choices" role="group" aria-label={t("map.places")}>
          {savedPageCount > 1 && <div className="geotag-map-pages">
            <button type="button" className="btn small" data-geotag-map-page="previous"
              aria-label={t("geotag.previousPlaces")} title={t("geotag.previousPlaces")} onClick={() => cycleSavedPage(-1)}>
              <ChevronLeft className="geotag-map-page-icon" size={14} />
            </button>
            <span aria-live="polite">{t("geotag.placePage", { page: formatNumber(savedPage + 1), pages: formatNumber(savedPageCount) })}</span>
            <button type="button" className="btn small" data-geotag-map-page="next"
              aria-label={t("geotag.nextPlaces")} title={t("geotag.nextPlaces")} onClick={() => cycleSavedPage(1)}>
              <ChevronRight className="geotag-map-page-icon" size={14} />
            </button>
          </div>}
          {savedChoices.map((place, index) => <button type="button" className="geotag-map-choice" key={`${place.at[1]}:${place.at[0]}`}
            data-geotag-map-choice="saved" onClick={() => pointCallback.current({
              coordinates: { latitude: place.at[1], longitude: place.at[0] }, approximate: false,
            })}>{savedTitles[index]}</button>)}
          {draftPins.map((draft) => <button type="button" className="geotag-map-choice draft" key={draft.id}
            data-geotag-map-choice="draft" onClick={() => {
              if (draftCallback.current) draftCallback.current(draft.id);
              else pointCallback.current({ coordinates: { latitude: draft.at[1], longitude: draft.at[0] }, approximate: !!draft.approximate });
            }}>
            {draft.label ?? `${degrees(draft.at[1])}°, ${degrees(draft.at[0])}°`}
            <small>{t("geotag.draftBadge")}{draft.approximate ? ` · ${t("geotag.approximate")}` : ""}</small>
          </button>)}
        </div>}
        {geotag}
      </>}
      {!!leaveGeotag && <GeotagDiscardDialog text={t("geotag.leaveConfirmText")}
        onClose={() => setLeaveGeotag(false)} onDiscard={() => {
          // the dialog may have opened before the operation started: refuse now
          if (geotagBusy) { onGeotagBusy?.(); return; }
          clearGeotagDraft();
          setLeaveGeotag(false);
          changeMode("places");
        }} onReview={() => {
          setLeaveGeotag(false);
          document.querySelector<HTMLElement>(".geotag-apply")?.scrollIntoView({ block: "nearest" });
        }} />}
    </div>
  );
}
