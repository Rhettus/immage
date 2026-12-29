// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map panel: where the photos in the grid were taken, on a globe to turn
// and zoom, and the trip they make played along the map. a place clicked here
// is shown alone in the grid. the map itself can move to the middle of the
// window and back; it is one element that changes places, so it never reloads
import { Maximize2, Minimize2, Minus, Pause, Play, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { commands, type PlaceName } from "./commands";
import { formatDate, formatNumber, language, t } from "./i18n";
import { takenAt, type ImageEntry } from "./library";
import { mapCredit, type MapLook, type MapProjection } from "./mapStyles";
import "./map.css";
import { SegmentedControl } from "./SegmentedControl";
import { hasLocation } from "./filter";
import { baseName } from "./paths";
import { photoShown, timeline, tripStops, type LngLat, type Stop } from "./tripModel";
import { drawCard } from "./tripOverlay";
import type { TripScene } from "./tripScene";
import { setTrip, tripState, useTrip } from "./tripStore";
import { TripVideoDialog } from "./TripVideoDialog";
import type { VideoSettings } from "./tripVideo";
import { runTripVideo, useJobs } from "./background";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

export interface Thumbs { get(id: number): ImageBitmap | undefined; request(ids: number[]): void; watch(id: number, on: () => void): () => void }

const at = (i: ImageEntry): LngLat => [i.location!.longitude, i.location!.latitude];
const samePlaces = (a: readonly ImageEntry[], b: readonly ImageEntry[]) => a.length === b.length && a.every((i, n) => {
  const j = b[n];
  return i === j || (i.imgid === j.imgid && i.location!.latitude === j.location!.latitude && i.location!.longitude === j.location!.longitude && takenAt(i) === takenAt(j));
});

let regions: Intl.DisplayNames | null = null;
const countryName = (code: string) => {
  try { return (regions ??= new Intl.DisplayNames([language], { type: "region" })).of(code) ?? code; } catch { return code; }
};
const degrees = (n: number) => formatNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** the nearest town, else the country, else the position: a photo at sea still has a line of its own */
export const placeTitle = (stop: Stop, name: PlaceName | undefined) =>
  name?.name ?? (name?.country ? countryName(name.country) : `${degrees(stop.at[1])}°, ${degrees(stop.at[0])}°`);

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

function Thumb({ id, thumbs }: { id: number; thumbs: Thumbs }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const draw = () => {
      const c = ref.current, b = thumbs.get(id);
      if (!c || !b) return;
      const k = Math.max(c.width / b.width, c.height / b.height), w = b.width * k, h = b.height * k;
      c.getContext("2d")!.drawImage(b, (c.width - w) / 2, (c.height - h) / 2, w, h);
    };
    draw();
    thumbs.request([id]);
    return thumbs.watch(id, draw);
  }, [id, thumbs]);
  return <canvas ref={ref} width={88} height={60} aria-hidden="true" />;
}

export function MapPanel({ images, thumbs, largeSlot, folder }: {
  /** the grid's photos before a place was picked, a stack as its cover */
  images: readonly ImageEntry[];
  thumbs: Thumbs;
  /** where the map goes while it is large */
  largeSlot: HTMLElement | null;
  /** the open folder's name, for a video's file */
  folder: string;
}) {
  const trip = useTrip();
  const now = useMemo(() => images.filter((i) => hasLocation(i)), [images]);
  const byId = useMemo(() => new Map(now.map((i) => [i.imgid, i])), [now]);
  // the list is a new one after every rating or edit: the trip and the map start over only when a place or a time changed
  const kept = useRef(now);
  if (kept.current !== now && !samePlaces(kept.current, now)) kept.current = now;
  const located = kept.current;
  const stops = useMemo(() => tripStops(located.map((i) => ({ id: i.imgid, latitude: i.location!.latitude, longitude: i.location!.longitude, taken: takenAt(i) }))), [located]);
  const times = useMemo(() => timeline(stops), [stops]);
  const [names, setNames] = useState<{ stops: Stop[]; names: PlaceName[] } | null>(null);
  useEffect(() => {
    let live = true;
    if (stops.length) commands.placeNames(stops.map((s): [number, number] => [s.at[1], s.at[0]]))
      .then((found) => { if (live) setNames({ stops, names: found }); }, () => {});
    return () => { live = false; };
  }, [stops]);
  const title = (i: number) => placeTitle(stops[i], names?.stops === stops ? names.names[i] : undefined);

  // the map's own element, moved between the panel and the middle of the window
  const [stage] = useState(() => { const el = document.createElement("div"); el.className = "map-stage"; return el; });
  const small = useRef<HTMLDivElement>(null);
  const scene = useRef<TripScene | null>(null);
  const card = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [offline, setOffline] = useState(false);
  const large = trip.large && !!largeSlot;
  useLayoutEffect(() => {
    (large ? largeSlot! : small.current!).appendChild(stage);
    scene.current?.resize();
    return () => { stage.remove(); };
  }, [large, largeSlot, stage]);

  const seconds = useRef(0);
  const [shownAt, setShownAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const pick = (ids: number[]) => { setPlaying(false); setTrip({ pick: new Set(ids) }); };
  // closed, the panel leaves nothing picked: opened again, it shows every place
  useEffect(() => () => setTrip({ pick: null }), []);
  // a picked place that gained or lost photos stays picked, with the photos it has now
  const before = useRef(stops);
  useEffect(() => {
    const old = before.current, { pick: ids } = tripState();
    before.current = stops;
    if (!ids || old === stops) return;
    const was = old.some((s) => s.photos.length === ids.size && s.photos.every((id) => ids.has(id)));
    const next = was ? stops.find((s) => s.photos.some((id) => ids.has(id))) : null;
    if (next) setTrip({ pick: new Set(next.photos) });
    else if (was || !located.some((i) => ids.has(i.imgid))) setTrip({ pick: null });
  }, [stops, located]);
  const latest = useRef({ located, stops, pick, look: trip.look, projection: trip.projection });
  latest.current = { located, stops, pick, look: trip.look, projection: trip.projection };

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
        onPick: (ids) => latest.current.pick(ids), onGrab: () => setPlaying(false) });
      const canvas = s.map.getCanvas();
      canvas.setAttribute("aria-label", t("map.canvas"));
      s.setPhotos(now.located.map((i) => ({ id: i.imgid, at: at(i) })));
      s.setTrip(now.stops);
      s.look(now.located.map(at), false);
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
    if (extent !== fitted.current) { fitted.current = extent; s.look(located.map(at), true); }
  }, [located, stops, state]);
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

  const all = () => { setPlaying(false); clearCard(); setTrip({ pick: null }); scene.current?.look(located.map(at), true); };
  const choose = (i: number) => {
    const ids = stops[i].photos;
    if (picked(i)) { all(); return; }
    clearCard();
    pick(ids);
    scene.current?.look(ids.flatMap((id) => { const e = byId.get(id); return e ? [at(e)] : []; }), true);
  };
  const picked = (i: number) => !!trip.pick && trip.pick.size === stops[i].photos.length && stops[i].photos.every((id) => trip.pick!.has(id));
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

  const tools = (
    <div className="map-tools">
      <button className="tool" title={t("map.zoomIn")} aria-label={t("map.zoomIn")} onClick={() => scene.current?.zoomBy(1)}><Plus size={16} /></button>
      <button className="tool" title={t("map.zoomOut")} aria-label={t("map.zoomOut")} onClick={() => scene.current?.zoomBy(-1)}><Minus size={16} /></button>
      <button className="tool" title={t(large ? "map.smaller" : "map.larger")} aria-label={t(large ? "map.smaller" : "map.larger")}
              onClick={() => setTrip({ large: !trip.large })}>{large ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
    </div>
  );
  return (
    <div className="map-panel">
      <div ref={small} className="map-small" hidden={large} />
      {createPortal(<>
        {state === "ready" && tools}
        <p className="map-credit" dir="ltr">{mapCredit(trip.look)}</p>
      </>, stage)}
      {state === "failed" && <p className="note-plain" role="status">{t("map.noWebgl")}</p>}
      {offline && <p className="note-plain" role="status">{t("map.offline")}</p>}
      <SegmentedControl<MapLook> label={t("map.look")} value={trip.look} onChange={(look) => setTrip({ look })}
        options={[{ value: "dark", label: t("map.dark") }, { value: "light", label: t("map.light") }, { value: "satellite", label: t("map.satellite") }]} />
      <SegmentedControl<MapProjection> label={t("map.shape")} value={trip.projection} onChange={(projection) => setTrip({ projection })}
        options={[{ value: "globe", label: t("map.globe") }, { value: "mercator", label: t("map.flat") }]} />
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
          {stops.map((s, i) => (
            <li key={`${s.from}:${s.photos[0]}`}>
              <button className={picked(i) ? "on" : ""} aria-pressed={picked(i)} onClick={() => choose(i)}>
                <Thumb id={coverOf(s, byId)} thumbs={thumbs} />
                <span className="map-place"><b>{title(i)}</b><small>{dates(s)}</small></span>
                <span className="map-count" aria-label={t("map.photos", { n: s.photos.length })}>{formatNumber(s.photos.length)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {located.length > 0 && unplaced > 0 && <p className="note-plain">{t("map.unplaced", { n: unplaced })}</p>}
    </div>
  );
}
