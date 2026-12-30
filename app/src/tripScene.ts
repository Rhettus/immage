// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the Map view's map: the one file that knows MapLibre. it is loaded when a map
// is first shown (MapPanel.tsx), so the app starts without it. a scene draws
// either the photos, to look around, or one moment of the trip; the panel's
// playback and a video's frames use the same `showMoment`
import * as maplibre from "maplibre-gl";
import type { GeoJSONSource, StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { commands, type MapSource } from "./commands";
import { language } from "./i18n";
import { FONT, MAP_SCHEME, mapStyle, type MapLook, type MapProjection } from "./mapStyles";
import { camera, distanceKm, flight, moment, overview, path, timeline, type Flight, type LngLat, type Moment, type Stop, type Timeline } from "./tripModel";

let ready = false;
function setUp() {
  if (ready) return;
  ready = true;
  maplibre.setWorkerUrl(workerUrl);
  // tiles come over the app's own channel: the page may not reach a server (its CSP), and Rust keeps them on disk
  maplibre.addProtocol(MAP_SCHEME, async ({ url }, abort) => {
    const m = /^immage-map:\/\/(vector|satellite)\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
    if (!m) throw new Error("not a map tile");
    const data = await commands.mapSourceTile(m[1] as MapSource, Number(m[2]), Number(m[3]), Number(m[4]));
    abort.signal.throwIfAborted();
    return { data };
  });
}

export const canDrawMap = (): boolean => {
  const gl = document.createElement("canvas").getContext("webgl2");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return !!gl;
};

export interface MapPhoto { id: number; at: LngLat }
export interface SceneOptions {
  look: MapLook;
  projection: MapProjection;
  /** a map to look at only, of an exact size: a video's */
  still?: { pixelRatio: number };
  /** the photos of a pin that was clicked */
  onPick?: (ids: number[]) => void;
  /** the user took hold of the map */
  onGrab?: () => void;
  onTrouble?: (offline: boolean) => void;
}
export interface Shown { plane: boolean; route: boolean; names: boolean }

const ACCENT = "#f2a33a", ON_ACCENT = "#1a1206";
/** shorter ways than this have a dot, not a plane */
const FLIGHT_KM = 300;
type Feature = { type: "Feature"; id?: number; properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } };
const collection = (features: Feature[]) => ({ type: "FeatureCollection", features }) as never;
const point = (at: LngLat, properties: Record<string, unknown> = {}): Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: at } });

function planeIcon(): ImageData {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d")!;
  x.translate(4, 4);
  x.scale(5, 5);
  x.shadowColor = "#000a"; x.shadowBlur = 8; x.shadowOffsetY = 4;
  x.fillStyle = "#fff";
  x.fill(new Path2D("M21 16v-2l-8-5V3.500a1.500 1.500 0 0 0-3 0V9l-8 5v2l8-2.500V19l-2 1.500V22l3.500-1 3.500 1v-1.500L13 19v-5.500z"));
  return x.getImageData(0, 0, 128, 128);
}

export class TripScene {
  readonly map: maplibre.Map;
  private photos: Feature[] = [];
  private stops: Stop[] = [];
  private times: Timeline = { legs: [], duration: 0 };
  private plan: { side: number; flight: Flight } | null = null;
  private playing = false;
  private shown: Shown = { plane: true, route: true, names: true };
  private done: { stop: number; lines: LngLat[][] } = { stop: -1, lines: [] };
  private failed = 0;
  // what the trip shows now, for a style that loads after it was set
  private route: Feature[] = [];
  private mover: Feature[] = [];
  private gone = false;
  private styled = false;
  /** some of the map could not be read */
  incomplete = false;

  constructor(private readonly holder: HTMLElement, private options: SceneOptions) {
    setUp();
    this.map = new maplibre.Map({
      container: holder, style: this.style(), center: [5, 30], zoom: 1, maxPitch: 60, attributionControl: false,
      interactive: !options.still, fadeDuration: options.still ? 0 : 200, pixelRatio: options.still?.pixelRatio,
      canvasContextAttributes: { antialias: true, preserveDrawingBuffer: !!options.still },
    });
    // a new style has none of the old one's images: it asks for them when it first draws one
    this.map.setMissingStyleImageResolver((id) => {
      if (this.map.hasImage(id)) return;
      if (id === "plane") this.map.addImage(id, planeIcon());
      if (id === "room") this.map.addImage(id, new ImageData(20, 20));
    });
    this.map.on("error", () => { this.incomplete = true; if (++this.failed === 3) this.options.onTrouble?.(true); });
    this.map.on("sourcedata", (e) => { if (this.failed && e.tile) { this.failed = 0; this.options.onTrouble?.(false); } });
    // a style is read on a later frame, and until then has nothing to set: what was set meanwhile goes in now
    this.map.on("style.load", () => {
      this.styled = true;
      this.applyVisibility();
      this.set("photos", this.photos);
      this.set("stops", this.stopFeatures());
      this.set("route", this.route);
      this.set("mover", this.mover);
    });
    if (options.still) return;
    for (const event of ["mousedown", "wheel", "touchstart"] as const) this.map.on(event, () => this.options.onGrab?.());
    for (const layer of ["pin", "stop"]) {
      this.map.on("mouseenter", layer, () => { this.map.getCanvas().style.cursor = "pointer"; });
      this.map.on("mouseleave", layer, () => { this.map.getCanvas().style.cursor = ""; });
    }
    this.map.on("click", "pin", (e) => void this.pickPin(e.features?.[0]));
    this.map.on("click", "stop", (e) => {
      const stop = this.stops[Number(e.features?.[0]?.properties.stop)];
      if (stop) this.options.onPick?.(stop.photos);
    });
  }

  private async pickPin(pin: maplibre.MapGeoJSONFeature | undefined) {
    if (!pin) return;
    const { cluster_id, point_count, photo } = pin.properties;
    if (cluster_id === undefined) { this.options.onPick?.([Number(photo)]); return; }
    try {
      const leaves = await this.source("photos")!.getClusterLeaves(cluster_id, point_count, 0);
      this.options.onPick?.(leaves.map((f) => Number(f.properties?.photo)));
    } catch { /* the photos changed under the click: the pin is gone */ }
  }

  private source(id: string) { return this.map.getSource<GeoJSONSource>(id); }

  // the world and, over it, the photos and the trip as they are now: a new look keeps them
  private style(): StyleSpecification {
    const style = mapStyle(this.options.look, this.options.projection, language);
    const line = (id: string, width: number, opacity: number, blur: number) => ({
      id, type: "line" as const, source: "route", layout: { "line-cap": "round" as const, "line-join": "round" as const },
      paint: { "line-color": ACCENT, "line-width": width, "line-opacity": opacity, "line-blur": blur } });
    const disc = (id: string, source: string, count: unknown) => [
      { id: `${id}-glow`, type: "circle", source, paint: { "circle-radius": ["+", 6, radius(count)], "circle-color": ACCENT, "circle-opacity": 0.25, "circle-blur": 0.4 } },
      { id, type: "circle", source, paint: { "circle-radius": radius(count), "circle-color": ACCENT, "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } },
      // nothing to see: names make room for symbols only, not for circles. less than the disc, as a name has some
      // space of its own: beside the largest one it still fits at the smallest size
      { id: `${id}-room`, type: "symbol", source, layout: { "icon-image": "room", "icon-size": ["/", ["-", radius(count), 4], 10], "icon-padding": 0, "icon-allow-overlap": true } },
      { id: `${id}-count`, type: "symbol", source, filter: [">", count, 1],
        layout: { "text-field": ["to-string", count], "text-font": FONT, "text-size": 11, "text-allow-overlap": true, "text-ignore-placement": true },
        paint: { "text-color": ON_ACCENT } }];
    const radius = (count: unknown) => ["step", count, 6, 2, 11, 10, 13, 100, 16, 1000, 19];
    Object.assign(style.sources, {
      photos: { type: "geojson", data: collection(this.photos), cluster: true, clusterRadius: 42, clusterMaxZoom: 17 },
      stops: { type: "geojson", data: collection(this.stopFeatures()) },
      route: { type: "geojson", data: collection([]) },
      mover: { type: "geojson", data: collection([]) },
    });
    const count = ["coalesce", ["get", "point_count"], 1];
    style.layers.push(line("route-glow", 11, 0.3, 8), line("route", 2.5, 1, 0),
      ...disc("pin", "photos", count) as never[], ...disc("stop", "stops", ["get", "count"]) as never[],
      { id: "dot", type: "circle", source: "mover", filter: ["!", ["get", "flies"]],
        paint: { "circle-radius": 7, "circle-color": "#fff", "circle-stroke-color": ACCENT, "circle-stroke-width": 3 } },
      { id: "plane", type: "symbol", source: "mover", filter: ["get", "flies"],
        layout: { "icon-image": "plane", "icon-size": 0.38, "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map",
                  "icon-allow-overlap": true, "icon-ignore-placement": true } });
    for (const layer of style.layers) if (!this.visible(layer.id)) layer.layout = { ...layer.layout, visibility: "none" } as never;
    return style;
  }

  private visible(layer: string): boolean {
    if (layer.startsWith("pin")) return !this.playing;
    if (layer.startsWith("stop")) return this.playing;
    if (layer.startsWith("name-")) return this.shown.names;
    return true;
  }

  private stopFeatures = () => this.stops.map((s, stop) => point(s.at, { stop, count: s.photos.length }));

  private applyVisibility() {
    for (const id of this.map.getLayersOrder()) this.map.setLayoutProperty(id, "visibility", this.visible(id) ? "visible" : "none");
  }

  // nothing yet while a style loads: "style.load" sets it then
  private set(id: string, features: Feature[]) { this.source(id)?.setData(collection(features)); }

  setPhotos(photos: readonly MapPhoto[]) {
    this.photos = photos.map((p) => point(p.at, { photo: p.id }));
    this.set("photos", this.photos);
  }

  setTrip(stops: Stop[], speed = 1) {
    this.stops = stops;
    this.times = timeline(stops, speed);
    this.plan = null;
    this.done = { stop: -1, lines: [] };
    this.set("stops", this.stopFeatures());
  }

  get timeline() { return this.times; }

  setLook(look: MapLook) {
    if (look === this.options.look) return;
    this.options.look = look;
    this.map.setStyle(this.style(), { diff: false });
  }

  setProjection(projection: MapProjection) {
    if (projection === this.options.projection) return;
    this.options.projection = projection;
    this.map.setProjection({ type: projection });
  }

  setShown(shown: Shown) {
    this.shown = shown;
    this.applyVisibility();
  }

  private get side() { return Math.max(1, Math.min(this.holder.clientWidth, this.holder.clientHeight)); }

  private play(on: boolean) {
    if (this.playing === on) return;
    this.playing = on;
    this.applyVisibility();
  }

  /** Back to looking around: every photo's pin, and nothing of the trip. */
  browse() {
    this.play(false);
    this.set("route", this.route = []);
    this.set("mover", this.mover = []);
  }

  /** Shows all these points. */
  look(at: readonly LngLat[], smooth: boolean) {
    this.browse();
    const view = overview(at, this.side);
    const calm = !smooth || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (calm) this.map.jumpTo({ ...view, pitch: 0, bearing: 0 });
    else this.map.flyTo({ ...view, pitch: 0, bearing: 0, duration: 1600 });
  }

  /** The trip at a moment. Says where it is, or null when there is no trip. */
  showMoment(seconds: number): Moment | null {
    const now = moment(this.stops, this.times, seconds);
    if (!now) return null;
    this.play(true);
    if (this.plan?.side !== this.side) this.plan = { side: this.side, flight: flight(this.stops, this.side) };
    // the legs behind stay as they are: only the one under way is worked out again
    if (this.done.stop !== now.stop) this.done = { stop: now.stop, lines: this.stops.slice(1, now.stop + 1).map((s, i) => path(this.stops[i].at, s.at)) };
    const from = this.stops[now.stop].at, to = this.stops[now.stop + 1]?.at;
    const lines = now.moving ? [...this.done.lines, [...path(from, to, now.progress).slice(0, -1), now.at]] : this.done.lines;
    this.route = this.shown.route && lines.length ? [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: lines.map(unwrap) } }] : [];
    this.set("route", this.route);
    this.mover = now.moving && this.shown.plane ? [point(now.at, { heading: now.heading, flies: distanceKm(from, to) >= FLIGHT_KM })] : [];
    this.set("mover", this.mover);
    this.map.jumpTo({ center: now.at, bearing: 0, ...camera(this.plan.flight, now) });
    return now;
  }

  /** Settles when the map can draw. Its style is read on an animation frame, which a hidden window does not get. */
  async loaded(): Promise<void> { if (!this.styled) await this.map.once("style.load"); }

  /** Draws the trip at a moment, whole: with the map it needs. False when that did not come in time. */
  async frame(seconds: number, patience: number): Promise<boolean> {
    this.showMoment(seconds);
    let idle = false;
    const done = this.map.on("idle", () => { idle = true; }), end = Date.now() + patience;
    try {
      for (;;) {
        // drawn here and not when the browser asks, as it stops asking in a hidden window
        this.map.redraw();
        if (idle) return true;
        if (this.gone) return false;
        if (Date.now() > end) return false;
        let timer = 0;
        await Promise.race([this.map.once("sourcedata"), new Promise((next) => { timer = window.setTimeout(next, 30); })]);
        clearTimeout(timer);
      }
    } finally { done.unsubscribe(); }
  }

  zoomBy(step: number) { this.map.zoomTo(this.map.getZoom() + step, { duration: 250 }); }
  resize() { this.map.resize(); }
  destroy() { this.gone = true; this.map.remove(); }
}

// the last point of the leg under way comes straight from the moment: put it on the line's side of the date line
function unwrap(line: LngLat[]): LngLat[] {
  const last = line[line.length - 1], before = line[line.length - 2];
  if (!before || Math.abs(last[0] - before[0]) <= 180) return line;
  return [...line.slice(0, -1), [last[0] + 360 * Math.round((before[0] - last[0]) / 360), last[1]]];
}
