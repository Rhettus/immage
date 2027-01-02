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
import { dotRadius, dotRadiusOf, dotTextOf, within, type Box, type Dot } from "./mapModel";
import { areaEdge, areaOutline, areaRadius, camera, distanceKm, inArea, type Area, flight, longitudeDistance, moment, normalizeLngLat, overview, path, screenDistance, timeline, type Flight, type LngLat, type Moment, type Stop, type Timeline } from "./tripModel";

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
export interface MapDraft { id: number; at: LngLat; count: number; approximate?: boolean; label?: string }
/** Whether reapplying pins would change what the scene renders or picks. */
export function sameMapDrafts(a: readonly MapDraft[], b: readonly MapDraft[]): boolean {
  return a.length === b.length && a.every((draft, index) => {
    const other = b[index];
    return draft.id === other.id && draft.at[0] === other.at[0] && draft.at[1] === other.at[1]
      && draft.count === other.count && !!draft.approximate === !!other.approximate
      && (draft.label ?? "") === (other.label ?? "");
  });
}
export interface ScenePoint { at: LngLat; approximate: boolean }
/** What one Geotag pointer action at a client point resolves to. The click
 * dispatcher and the photo-drop reader share it, so both mean the same target:
 * a draft pin, a saved place (an exact pin, an identical-coordinate cluster or
 * a validated empty-map point), or a mixed cluster that only expands. */
export type GeotagTarget =
  | { kind: "draft"; id: number; at: LngLat; approximate: boolean; label?: string }
  | { kind: "place"; at: LngLat; approximate: boolean }
  | { kind: "expand"; at: LngLat; clusterId: number };
export interface SceneOptions {
  look: MapLook;
  projection: MapProjection;
  /** a map to look at only, of an exact size: a video's */
  still?: { pixelRatio: number };
  /** Geotag mode turns pin and empty-map clicks into location choices. */
  geotag?: boolean;
  /** the photos of a pin that was clicked */
  onPick?: (ids: number[]) => void;
  /** a pin's own coordinates, or a validated empty-map position */
  onLocation?: (at: LngLat, approximate: boolean) => void;
  /** synchronously captures click targets, then returns their commit closure */
  captureLocation?: () => ((point: ScenePoint & { label?: string }) => void) | undefined;
  /** an existing draft pin asks to review that group, not retarget the selection */
  onDraft?: (id: number) => void;
  /** the user took hold of the map */
  onGrab?: () => void;
  onTrouble?: (offline: boolean) => void;
  /** the pointer rests on a dot. the answer is where on the stage the pointer may go before `onHover(null)` */
  onHover?: (dot: HoveredDot | null) => Box | null;
  /** the area was drawn, moved or resized, and the pointer let go of it */
  onArea?: (area: Area) => void;
  /** what the area's label says while it changes */
  areaLabel?: (area: Area) => string;
  /** the next drag no longer draws an area */
  onArmed?: (on: boolean) => void;
}
export interface HoveredDot extends Dot { ids: number[]; at: LngLat }
export interface Shown { plane: boolean; route: boolean; names: boolean }

const ACCENT = "#f2a33a", ON_ACCENT = "#1a1206";
/** every visible layer a click or a photo drop can land on, topmost first.
 * Glow, room and count badges belong to their pin too: dropping on one must
 * never fall through to an empty-map coordinate underneath it. */
const PICK_LAYERS = [
  "draft-pin-label", "draft-pin-count", "draft-pin", "draft-pin-glow",
  "stop-count", "stop-room", "stop", "stop-glow",
  "pin-count", "pin-room", "pin", "pin-glow",
];
/** the area's parts a drag can take hold of */
const AREA_LAYERS = ["area-size", "area-center", "area-edge"];
const OPEN_MS = 140, SWITCH_MS = 450, CLOSE_MS = 200;
const pickKind = (layer: string): "draft" | "stop" | "pin" | null =>
  layer.startsWith("draft-pin") ? "draft" : layer.startsWith("stop") ? "stop" : layer.startsWith("pin") ? "pin" : null;
/** shorter ways than this have a dot, not a plane */
const FLIGHT_KM = 300;
type Feature = { type: "Feature"; id?: number; properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } };
type ClusterLeaf = { geometry: unknown; properties?: Record<string, unknown> | null };
const collection = (features: Feature[]) => ({ type: "FeatureCollection", features }) as never;
const point = (at: LngLat, properties: Record<string, unknown> = {}): Feature => ({ type: "Feature", properties, geometry: { type: "Point", coordinates: at } });
const featureAt = (feature: { geometry: unknown }): LngLat | null => {
  const geometry = feature.geometry as { type?: string; coordinates?: unknown };
  return geometry?.type === "Point" ? geometry.coordinates as LngLat : null;
};
const sameAt = (a: LngLat, b: LngLat) =>
  longitudeDistance(a[0], b[0]) <= 1e-6 && Math.abs(a[1] - b[1]) <= 1e-6;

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
  private drafts: Feature[] = [];
  // Rendered GeoJSON is quantized; pointer staging reads these originals by ID.
  private photoCoordinates = new Map<number, LngLat>();
  private draftRecords = new Map<number, MapDraft>();
  private stops: Stop[] = [];
  private times: Timeline = { legs: [], duration: 0 };
  private dragSuspended = false;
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
  /** Invalidates pointer work when the scene or its mode changes. */
  private generation = 0;
  /** Source data revisions stamped onto rendered features. MapLibre replaces
   * GeoJSON asynchronously, so a rendered pin can predate the lookup maps. */
  private photoRevision = 0;
  private draftRevision = 0;
  private stopRevision = 0;
  private area: Area | null = null;
  private armed = false;
  /** the drag that draws, moves or resizes the area */
  private hold: { kind: "move" | "size"; km: number; from: LngLat; start: LngLat; drawn: boolean; moved: boolean } | null = null;
  /** the click MapLibre sends after a press that only touched the area is not one on the map */
  private pressedArea = false;
  private found: Feature[] = [];
  private hovered: { key: string; keep: Box | null } | null = null;
  private waiting: { key: string | null; timer: number } | null = null;
  /** the pointer is on the open photos. a flag, as the map hears that it left only after they hear that it came */
  private held = false;
  /** the dot whose photos are being read */
  private opening: string | null = null;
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
      this.set("drafts", this.drafts);
      this.set("stops", this.stopFeatures());
      this.set("route", this.route);
      this.set("mover", this.mover);
      this.set("area", this.areaFeatures());
      this.set("found", this.found);
    });
    if (options.still) return;
    for (const event of ["mousedown", "wheel", "touchstart"] as const) this.map.on(event, () => this.options.onGrab?.());
    for (const layer of PICK_LAYERS) {
      this.map.on("mouseenter", layer, () => { if (!this.armed) this.map.getCanvas().style.cursor = "pointer"; });
      this.map.on("mouseleave", layer, () => this.resetCursor());
    }
    this.map.on("mousedown", (e) => this.press(e));
    this.map.on("mousemove", (e) => this.rest(e));
    this.map.on("mouseout", () => this.wait(null));
    this.map.on("movestart", () => this.closeHover());
    for (const layer of AREA_LAYERS) {
      this.map.on("mouseenter", layer, () => { if (!this.armed) this.map.getCanvas().style.cursor = layer === "area-size" ? "nwse-resize" : "move"; });
      this.map.on("mouseleave", layer, () => this.resetCursor());
    }
    // One dispatcher prevents a pin click from also becoming an empty-map drop.
    this.map.on("click", (e) => void this.click(e));
  }

  private resetCursor() { this.map.getCanvas().style.cursor = this.armed ? "crosshair" : ""; }

  // ---- the area: a circle that stays on its place while the map turns

  /** Shows this area, or none. */
  setArea(area: Area | null) {
    if (this.hold || (area === this.area && !area)) return;
    const same = area && this.area && area.km === this.area.km && sameAt(area.center, this.area.center);
    this.area = area;
    this.set("area", this.areaFeatures());
    if (!same) this.markArea();
  }

  /** The next drag draws an area instead of turning the map. */
  armArea(on: boolean) {
    if (!!this.armed === on) return;
    this.armed = on;
    this.closeHover();
    this.resetCursor();
    this.options.onArmed?.(on);
  }

  private areaFeatures(): Feature[] {
    const { area } = this;
    if (!area) return [];
    return [{ type: "Feature", properties: { part: "fill" }, geometry: { type: "Polygon", coordinates: [areaOutline(area)] } },
      point(area.center, { part: "center" }),
      ...[0, 90, 180, 270].map((bearing) => point(areaEdge(area, bearing), { part: "size" })),
      point(areaEdge(area, 0), { part: "label", label: this.options.areaLabel?.(area) ?? "" })];
  }

  // the dots outside step back. a dot that is partly inside does not
  private markArea() {
    for (const f of this.photos) f.properties.inside = this.insideArea(f.geometry.coordinates as LngLat);
    this.set("photos", this.photos);
  }
  private insideArea(at: LngLat) { return !this.area || inArea(this.area, at) ? 1 : 0; }

  private press(e: maplibre.MapMouseEvent) {
    this.pressedArea = false;
    this.closeHover();
    if (e.originalEvent.button !== 0 || this.options.geotag || this.playing || this.hold) return;
    const near: [[number, number], [number, number]] = [[e.point.x - 7, e.point.y - 7], [e.point.x + 7, e.point.y + 7]];
    const parts = !this.area || this.armed || e.originalEvent.shiftKey ? []
      : this.map.queryRenderedFeatures(near, { layers: AREA_LAYERS }).map((f) => f.layer.id);
    const draws = this.armed || e.originalEvent.shiftKey;
    if (!draws && !parts.length) return;   // the map's own drag
    const at = this.pointAt(e.originalEvent.clientX, e.originalEvent.clientY)?.at;
    if (!at) return;
    e.preventDefault();
    this.pressedArea = true;
    if (draws) this.area = { center: at, km: areaRadius(at, 0) };
    this.hold = { kind: draws || parts.includes("area-size") ? "size" : "move", km: this.area!.km, from: at, start: [e.originalEvent.clientX, e.originalEvent.clientY], drawn: draws, moved: false };
    const end = new AbortController();
    const finish = () => {
      end.abort();
      const { hold } = this;
      this.hold = null;
      if (!hold || !this.area || this.gone) return;
      if (hold.drawn && !hold.moved) {   // a click: an area to start from
        const middle = this.map.project(this.area.center), side = this.map.unproject([middle.x + 60, middle.y]);
        this.area = { center: this.area.center, km: areaRadius(this.area.center, distanceKm(this.area.center, [side.lng, side.lat])) };
      }
      this.armArea(false);
      this.set("area", this.areaFeatures());
      this.markArea();
      this.options.onArea?.(this.area);
    };
    window.addEventListener("mousemove", (move) => this.drag(move), { signal: end.signal });
    window.addEventListener("mouseup", finish, { signal: end.signal });
    window.addEventListener("blur", finish, { signal: end.signal });
  }

  private drag(e: MouseEvent) {
    const { hold, area } = this;
    if (!hold || !area || this.gone) return;
    const rect = this.map.getCanvas().getBoundingClientRect(), read = this.map.unproject([e.clientX - rect.left, e.clientY - rect.top]);
    const at = normalizeLngLat(read.lng, read.lat);
    if (!at || (!hold.moved && screenDistance([e.clientX, e.clientY], hold.start) < 3)) return;
    hold.moved = true;
    if (hold.kind === "size") this.area = { center: area.center, km: areaRadius(area.center, distanceKm(area.center, at)) };
    else {
      const center = normalizeLngLat(area.center[0] + at[0] - hold.from[0], Math.max(-85, Math.min(85, area.center[1] + at[1] - hold.from[1])));
      if (!center) return;
      hold.from = at;
      this.area = { center, km: areaRadius(center, hold.km) };
    }
    this.set("area", this.areaFeatures());
  }

  // ---- the photos of the dot under the pointer

  /** The pointer is on the photos around a dot, which are over the map: they stay. */
  holdHover(on: boolean) { this.held = on; if (on) this.stopWaiting(); else this.wait(null); }

  closeHover() {
    this.held = false;
    this.stopWaiting();
    if (!this.hovered) return;
    this.hovered = null;
    this.options.onHover?.(null);
  }
  private stopWaiting() { if (this.waiting) window.clearTimeout(this.waiting.timer); this.waiting = null; this.opening = null; }

  /** After a moment, shows a dot's photos, or closes them. Asked again for the same, it goes on waiting. */
  private wait(key: string | null, then?: () => void) {
    if (this.waiting?.key === key || (key && this.opening === key)) return;
    this.stopWaiting();
    if (!key && (!this.hovered || this.held)) return;
    // a dot among the photos of another one takes longer: the pointer may only be passing over it
    const ms = !key ? CLOSE_MS : this.hovered ? SWITCH_MS : OPEN_MS;
    this.waiting = { key, timer: window.setTimeout(() => { this.waiting = null; if (then) then(); else this.closeHover(); }, ms) };
  }

  private rest(e: maplibre.MapMouseEvent) {
    if (!this.options.onHover || this.options.geotag || this.playing || this.armed || this.hold || e.originalEvent.buttons) return;
    const pin = this.map.queryRenderedFeatures(e.point, { layers: ["pin", "pin-count"] })[0];
    if (!pin || !this.renderedCurrent(pin, "pin")) {
      if (this.hovered?.keep && within(this.hovered.keep, e.point.x, e.point.y)) this.stopWaiting(); else this.wait(null);
      return;
    }
    const { cluster_id, photo } = pin.properties, key = cluster_id === undefined ? `p${photo}` : `c${cluster_id}`;
    if (this.hovered?.key === key) { this.stopWaiting(); return; }
    this.wait(key, () => void this.openHover(pin, key));
  }

  private async openHover(pin: maplibre.MapGeoJSONFeature, key: string) {
    const revision = this.photoRevision, at = featureAt(pin);
    this.opening = key;
    try {
      const { cluster_id, point_count, photo } = pin.properties;
      const ids = cluster_id === undefined ? [Number(photo)]
        : (await this.clusterLeaves(Number(cluster_id), Number(point_count))).map((f) => Number(f.properties?.photo));
      // the pointer went on, or the photos changed, while they were read
      if (this.gone || !at || revision !== this.photoRevision || this.opening !== key || this.playing || this.hold || !ids.length) return;
      this.opening = null;
      const { x, y } = this.map.project(at);
      this.hovered = { key, keep: null };
      this.hovered.keep = this.options.onHover?.({ ids, at, x, y, radius: dotRadius(ids.length) }) ?? null;
    } catch { /* the photos changed under the pointer: the pin is gone */ }
  }

  /** Shows a place that was searched for, with a mark on it. */
  find(at: LngLat, bounds?: [west: number, south: number, east: number, north: number]) {
    this.browse();
    this.set("found", this.found = [point(at)]);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const view = (bounds && this.map.cameraForBounds(bounds, { padding: 40, maxZoom: 14 })) ?? { center: at, zoom: 12 };
    if (calm) this.map.jumpTo(view); else this.map.flyTo({ ...view, duration: 1600 });
  }
  clearFound() { if (this.found.length) this.set("found", this.found = []); }

  /** Whether a rendered feature belongs to the same source data as the
   * synchronous lookup maps. Cluster features carry the maximum leaf revision
   * through MapLibre's clusterProperties aggregation. */
  private renderedCurrent(feature: { properties?: Record<string, unknown> | null },
    kind: "draft" | "stop" | "pin" | null): boolean {
    if (!kind) return false;
    const revision = kind === "draft" ? this.draftRevision : kind === "stop" ? this.stopRevision : this.photoRevision;
    return Number(feature.properties?.revision) === revision;
  }

  private async click(e: maplibre.MapMouseEvent) {
    if (this.pressedArea) return;
    const generation = this.generation;
    if (this.options.geotag) {
      // Capture exact targets before the first await. A selection change alone
      // does not invalidate them; a mode or scene change does.
      const capture = this.options.captureLocation?.();
      const target = await this.geotagTargetAt(e.originalEvent.clientX, e.originalEvent.clientY);
      if (!target || this.gone || generation !== this.generation) return;
      const commit = (point: ScenePoint & { label?: string }) => {
        if (capture) capture(point);
        else this.options.onLocation?.(point.at, point.approximate);
      };
      if (target.kind === "draft") {
        // a click reviews the draft's group; only a photo drop stages there
        if (this.options.onDraft) this.options.onDraft(target.id);
        else commit({ at: target.at, approximate: target.approximate,
          ...(target.label ? { label: target.label } : {}) });
      } else if (target.kind === "expand") await this.expandCluster(target.clusterId, target.at, generation);
      else commit({ at: target.at, approximate: target.approximate });
      return;
    }
    const feature = this.map.queryRenderedFeatures(e.point, { layers: PICK_LAYERS })[0];
    if (!feature) return;
    const kind = pickKind(feature.layer.id);
    // A style/source replacement can leave the previous frame visible while
    // the new lookup maps are already installed. Never pick through that frame.
    if (!this.renderedCurrent(feature, kind)) return;
    if (kind === "stop") {
      const stop = this.stops[Number(feature.properties.stop)];
      if (stop) this.options.onPick?.(stop.photos);
      return;
    }
    if (kind === "draft") {
      // draft pins are hidden outside Geotag; kept so a style in flight cannot misread a click
      const id = Number(feature.properties?.draft);
      if (this.options.onDraft && Number.isFinite(id)) this.options.onDraft(id);
      return;
    }
    if (kind === "pin") await this.pickPin(feature, generation);
  }

  /** The shared Geotag click/drop dispatcher: what a pointer action at a client
   * point means. Draft pins come first, then a saved pin or cluster — one place
   * when every leaf shares its coordinates within the comparison tolerance, an
   * expansion when they differ — then a validated empty-map point. Overlays,
   * points outside the canvas and reads the globe cannot back all reject. A pin
   * always means its own coordinates, never the pointer's. */
  async geotagTargetAt(clientX: number, clientY: number): Promise<GeotagTarget | null> {
    const local = this.localPoint(clientX, clientY);
    if (!local) return null;
    const feature = this.map.queryRenderedFeatures(local, { layers: PICK_LAYERS })[0];
    if (feature) {
      const kind = pickKind(feature.layer.id);
      // setData is asynchronous. A visible old pin must not resolve its ID
      // through a newer coordinate/record map while its replacement is pending.
      if (!this.renderedCurrent(feature, kind)) return null;
      if (kind === "draft") {
        const id = Number(feature.properties?.draft);
        const draft = this.draftRecords.get(id);
        if (!draft) return null;
        return { kind: "draft", id, at: draft.at, approximate: !!draft.approximate,
          ...(typeof draft.label === "string" && draft.label ? { label: draft.label } : {}) };
      }
      if (kind === "stop") {
        const stop = this.stops[Number(feature.properties?.stop)];
        return stop ? { kind: "place", at: stop.at, approximate: false } : null;
      }
      return kind === "pin" ? this.pinTarget(feature) : null;
    }
    const point = this.pointAt(clientX, clientY);
    return point ? { kind: "place", at: point.at, approximate: point.approximate } : null;
  }

  /** Whether a photo drag may drop at a client point: on the map surface rather
   * than an overlay, and on a pin, cluster or draft as much as on valid empty
   * map. Synchronous, so the drag can track the pointer. */
  geotagOver(clientX: number, clientY: number): boolean {
    const local = this.localPoint(clientX, clientY);
    if (!local) return false;
    if (this.map.queryRenderedFeatures(local, { layers: PICK_LAYERS }).length) return true;
    return this.pointAt(clientX, clientY) !== null;
  }

  /** A photo drop reads the same dispatcher as a click, but stages: a draft
   * means its own coordinates, so the photos join that group, and a mixed
   * cluster only expands — a drop there never stages or changes a draft. */
  async geotagDrop(clientX: number, clientY: number): Promise<(ScenePoint & { label?: string }) | null> {
    const generation = this.generation;
    const target = await this.geotagTargetAt(clientX, clientY);
    if (!target || this.gone || generation !== this.generation) return null;
    if (target.kind === "expand") { await this.expandCluster(target.clusterId, target.at, generation); return null; }
    return { at: target.at, approximate: target.approximate,
      ...(target.kind === "draft" && target.label ? { label: target.label } : {}) };
  }

  /** A saved pin or cluster as a Geotag target: an exact pin means its own
   * coordinates; a cluster is one place only when every leaf agrees within the
   * comparison tolerance, and expands otherwise. */
  private async pinTarget(pin: maplibre.MapGeoJSONFeature): Promise<GeotagTarget | null> {
    const revision = this.photoRevision;
    if (Number(pin.properties?.revision) !== revision) return null;
    const { cluster_id, point_count, photo } = pin.properties;
    if (cluster_id === undefined) {
      const at = this.photoCoordinates.get(Number(photo));
      return at ? { kind: "place", at, approximate: false } : null;
    }
    try {
      const clusterId = Number(cluster_id), count = Number(point_count);
      const state: { first: LngLat | null; same: boolean; current: boolean } = { first: null, same: true, current: true };
      const leaves = await this.clusterLeaves(clusterId, count, (leaf) => {
        // The rendered cluster and the worker's leaves must describe the same
        // source revision as the coordinate map, including during a page read.
        if (Number(leaf.properties?.revision) !== revision) { state.current = false; return false; }
        const at = this.photoCoordinates.get(Number(leaf.properties?.photo)) ?? null;
        if (!state.first) { state.first = at; return !!at; }
        if (!at || !sameAt(state.first, at)) { state.same = false; return false; }
        return true;
      });
      if (!state.current || revision !== this.photoRevision || Number(pin.properties?.revision) !== revision) return null;
      // A cluster is a place only when every leaf has the same coordinates.
      // Otherwise expand around the cluster, never the arbitrary pointer point.
      if (state.first && state.same && leaves.length === count) return { kind: "place", at: state.first, approximate: false };
      const at = featureAt(pin);
      return at && Number.isFinite(clusterId) ? { kind: "expand", at, clusterId } : null;
    } catch { return null; }   // the photos changed under the pointer: the pin is gone
  }

  /** Zoom a mixed cluster's leaves apart; never a staging target. */
  private async expandCluster(clusterId: number, at: LngLat, generation = this.generation) {
    try {
      const source = this.source("photos");
      const expansion = source ? await source.getClusterExpansionZoom(clusterId) : this.map.getZoom() + 2;
      if (this.gone || generation !== this.generation) return;
      this.map.easeTo({ center: at, zoom: Math.max(this.map.getZoom() + 1, expansion) });
    } catch { /* the photos changed under the pointer: the pin is gone */ }
  }

  private async pickPin(pin: maplibre.MapGeoJSONFeature | undefined, generation = this.generation) {
    if (!pin) return;
    const revision = this.photoRevision;
    if (Number(pin.properties?.revision) !== revision) return;
    const { cluster_id, point_count, photo } = pin.properties;
    if (cluster_id === undefined) { this.options.onPick?.([Number(photo)]); return; }
    try {
      const leaves = await this.clusterLeaves(Number(cluster_id), Number(point_count));
      if (this.gone || generation !== this.generation || revision !== this.photoRevision) return;
      this.options.onPick?.(leaves.map((f) => Number(f.properties?.photo)));
    } catch { /* the photos changed under the click: the pin is gone */ }
  }

  /** Read cluster leaves in bounded pages; Geotag can stop at the first
   * mismatch instead of fetching a whole large cluster. */
  private async clusterLeaves(clusterId: number, count: number, visit?: (leaf: ClusterLeaf) => boolean): Promise<ClusterLeaf[]> {
    const source = this.source("photos");
    if (!source || !Number.isFinite(clusterId) || !Number.isFinite(count) || count <= 0) return [];
    const leaves: ClusterLeaf[] = [];
    const pageSize = 256;
    for (let offset = 0; offset < count; offset += pageSize) {
      const limit = Math.min(pageSize, count - offset);
      const page = await source.getClusterLeaves(clusterId, limit, offset);
      for (const leaf of page) {
        leaves.push(leaf);
        if (visit && !visit(leaf)) return leaves;
      }
      if (page.length < limit) break;
    }
    return leaves;
  }

  private source(id: string) { return this.map.getSource<GeoJSONSource>(id); }

  // the world and, over it, the photos and the trip as they are now: a new look keeps them
  private style(): StyleSpecification {
    const style = mapStyle(this.options.look, this.options.projection, language);
    const line = (id: string, width: number, opacity: number, blur: number) => ({
      id, type: "line" as const, source: "route", layout: { "line-cap": "round" as const, "line-join": "round" as const },
      paint: { "line-color": ACCENT, "line-width": width, "line-opacity": opacity, "line-blur": blur } });
    const disc = (id: string, source: string, count: unknown) => [
      { id: `${id}-glow`, type: "circle", source, paint: { "circle-radius": ["+", 6, radius(count)], "circle-color": ACCENT, "circle-opacity": near(0.25, 0), "circle-blur": 0.4 } },
      { id, type: "circle", source, paint: { "circle-radius": radius(count), "circle-color": ACCENT, "circle-opacity": near(1, 0.3), "circle-stroke-color": "#fff", "circle-stroke-width": 1.5, "circle-stroke-opacity": near(1, 0.3) } },
      // nothing to see: names make room for symbols only, not for circles. less than the disc, as a name has some
      // space of its own: beside the largest one it still fits at the smallest size
      { id: `${id}-room`, type: "symbol", source, layout: { "icon-image": "room", "icon-size": ["/", ["-", radius(count), 4], 10], "icon-padding": 0, "icon-allow-overlap": true } },
      { id: `${id}-count`, type: "symbol", source, filter: [">", count, 1],
        layout: { "text-field": ["to-string", count], "text-font": FONT, "text-size": dotTextOf(count), "text-allow-overlap": true, "text-ignore-placement": true },
        paint: { "text-color": ON_ACCENT, "text-opacity": near(1, 0.5) } }];
    const near = (inside: number, outside: number) => ["case", ["==", ["coalesce", ["get", "inside"], 1], 0], outside, inside];
    const radius = dotRadiusOf;
    // Drafts use the same amber family but a dark centre and a small pixel
    // offset, so a saved and a draft pin at one coordinate both remain visible.
    const draftDisc = (id: string, source: string, count: unknown) => [
      { id: `${id}-glow`, type: "circle", source, paint: { "circle-radius": ["+", 7, radius(count)], "circle-color": ACCENT, "circle-opacity": 0.28, "circle-blur": 0.4, "circle-translate": [4, -4] } },
      { id, type: "circle", source, paint: { "circle-radius": radius(count), "circle-color": ON_ACCENT, "circle-stroke-color": ACCENT, "circle-stroke-width": 2, "circle-translate": [4, -4] } },
      { id: `${id}-count`, type: "symbol", source, filter: [">", count, 1],
        layout: { "text-field": ["to-string", count], "text-font": FONT, "text-size": 11, "text-allow-overlap": true, "text-ignore-placement": true },
        paint: { "text-color": ACCENT, "text-translate": [4, -4] } },
      { id: `${id}-label`, type: "symbol", source,
        layout: { "text-field": ["get", "label"], "text-font": FONT, "text-size": 11, "text-allow-overlap": true, "text-ignore-placement": true },
        paint: { "text-color": ACCENT, "text-halo-color": "#000", "text-halo-width": 1, "text-translate": [4, 18] } }];
    Object.assign(style.sources, {
      photos: { type: "geojson", data: collection(this.photos), cluster: true, clusterRadius: 60, clusterMaxZoom: 17,
        clusterProperties: { revision: ["max", ["get", "revision"]], inside: ["max", ["get", "inside"]] } },
      drafts: { type: "geojson", data: collection(this.drafts) },
      stops: { type: "geojson", data: collection(this.stopFeatures()) },
      route: { type: "geojson", data: collection([]) },
      mover: { type: "geojson", data: collection([]) },
      area: { type: "geojson", data: collection(this.areaFeatures()) },
      found: { type: "geojson", data: collection(this.found) },
    });
    const count = ["coalesce", ["get", "point_count"], 1];
    // drawn as a radial mask's guide is: a thin white line that dark edges keep visible, with the same handles
    const part = (name: string) => ["==", ["get", "part"], name], handle = (name: string, fill: string) => ({
      id: `area-${name}`, type: "circle", source: "area", filter: part(name),
      paint: { "circle-radius": 5.5, "circle-color": fill, "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
    const edge = (id: string, color: string, width: number) => ({ id, type: "line", source: "area", filter: part("fill"), paint: { "line-color": color, "line-width": width } });
    const area = [
      { id: "area-fill", type: "fill", source: "area", filter: part("fill"), paint: { "fill-color": "#fff", "fill-opacity": 0.1 } },
      edge("area-shadow", "rgba(0, 0, 0, 0.45)", 3.5), edge("area-edge", "#fff", 1.5)];
    const areaHandles = [handle("size", "#181818"), handle("center", "#fff"),
      { id: "area-label", type: "symbol", source: "area", filter: part("label"),
        layout: { "text-field": ["get", "label"], "text-font": FONT, "text-size": 13, "text-max-width": 60, "text-anchor": "bottom", "text-offset": [0, -0.9], "text-allow-overlap": true, "text-ignore-placement": true },
        paint: { "text-color": "#fff", "text-halo-color": "rgba(0, 0, 0, 0.85)", "text-halo-width": 2 } }];
    style.layers.push(...area as never[], line("route-glow", 11, 0.3, 8), line("route", 2.5, 1, 0),
      ...disc("pin", "photos", count) as never[], ...disc("stop", "stops", ["get", "count"]) as never[],
      ...draftDisc("draft-pin", "drafts", ["get", "count"]) as never[],
      ...areaHandles as never[],
      { id: "found", type: "circle", source: "found",
        paint: { "circle-radius": 7, "circle-color": "rgba(0, 0, 0, 0.35)", "circle-stroke-color": "#fff", "circle-stroke-width": 3 } },
      { id: "dot", type: "circle", source: "mover", filter: ["!", ["get", "flies"]],
        paint: { "circle-radius": 7, "circle-color": "#fff", "circle-stroke-color": ACCENT, "circle-stroke-width": 3 } },
      { id: "plane", type: "symbol", source: "mover", filter: ["get", "flies"],
        layout: { "icon-image": "plane", "icon-size": 0.38, "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map",
                  "icon-allow-overlap": true, "icon-ignore-placement": true } });
    for (const layer of style.layers) if (!this.visible(layer.id)) layer.layout = { ...layer.layout, visibility: "none" } as never;
    return style;
  }

  private visible(layer: string): boolean {
    if (layer.startsWith("draft-")) return !!this.options.geotag;
    if (layer.startsWith("pin") || layer === "found") return !this.playing;
    if (layer.startsWith("area")) return !this.playing && !this.options.geotag;
    if (layer.startsWith("stop")) return this.playing;
    if (layer.startsWith("name-")) return this.shown.names;
    return true;
  }

  private stopFeatures = () => this.stops.map((s, stop) =>
    point(s.at, { stop, count: s.photos.length, revision: this.stopRevision }));

  private applyVisibility() {
    for (const id of this.map.getLayersOrder()) this.map.setLayoutProperty(id, "visibility", this.visible(id) ? "visible" : "none");
  }

  // nothing yet while a style loads: "style.load" sets it then
  private set(id: string, features: Feature[]) { this.source(id)?.setData(collection(features)); }

  setPhotos(photos: readonly MapPhoto[]) {
    this.generation++;
    this.photoRevision++;
    this.photoCoordinates = new Map(photos.map((p) => [p.id, p.at] as const));
    this.closeHover();
    this.photos = photos.map((p) => point(p.at, { photo: p.id, revision: this.photoRevision, inside: this.insideArea(p.at) }));
    this.set("photos", this.photos);
  }

  setDrafts(drafts: readonly MapDraft[]) {
    // A replace-rule or outcome update can rebuild the same pins. Only real
    // pin changes invalidate pointer work; drag suspension never calls this.
    if (sameMapDrafts([...this.draftRecords.values()], drafts)) return;
    this.generation++;
    this.draftRevision++;
    this.draftRecords = new Map(drafts.map((draft) => [draft.id, draft] as const));
    this.drafts = drafts.map((draft) => point(draft.at, {
      draft: draft.id, count: draft.count, approximate: !!draft.approximate, label: draft.label ?? "",
      revision: this.draftRevision,
    }));
    this.set("drafts", this.drafts);
  }

  setGeotag(on: boolean) {
    if (this.options.geotag === on) return;
    this.generation++;
    this.options.geotag = on;
    this.closeHover();
    this.armArea(false);
    if (on) this.browse();
    this.applyVisibility();
  }

  /** Suspend MapLibre's handlers while the shared photo drag is active. */
  setDragSuspended(on: boolean) {
    if (this.dragSuspended === on) return;
    this.dragSuspended = on;
    const handlers = [this.map.dragPan, this.map.scrollZoom, this.map.doubleClickZoom,
      this.map.dragRotate, this.map.boxZoom, this.map.touchZoomRotate, this.map.keyboard];
    for (const handler of handlers) {
      if (on) handler.disable();
      else handler.enable();
    }
  }

  /** A client pointer as canvas coordinates, or null when it is outside the
   * canvas or on an overlay above it. */
  private localPoint(clientX: number, clientY: number): [number, number] | null {
    const canvas = this.map.getCanvas();
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;
    // The stage also contains tools, the target strip and credit. A drop on
    // one of those overlays is not a drop on the map underneath it.
    if (typeof document !== "undefined") {
      const hit = document.elementFromPoint(clientX, clientY);
      if (hit && hit !== canvas && !canvas.contains(hit)) return null;
    }
    return [x, y];
  }

  /** Read a client pointer as a location only when it is on the map surface.
   * MapLibre snaps an outside-globe point to the horizon, so also require the
   * project(unproject(point)) round-trip to return to the same screen point. */
  pointAt(clientX: number, clientY: number): ScenePoint | null {
    const local = this.localPoint(clientX, clientY);
    if (!local) return null;
    const screen: LngLat = local;
    try {
      const read = this.map.unproject(screen);
      const at = normalizeLngLat(read.lng, read.lat);
      if (!at) return null;
      // Try adjacent world copies as well: wrapping at the antimeridian must
      // not make a valid drop look like a failed round-trip.
      const distance = Math.min(...[-360, 0, 360].map((turn) => {
        const projected = this.map.project({ lng: at[0] + turn, lat: at[1] });
        return screenDistance([projected.x, projected.y], screen);
      }));
      if (!Number.isFinite(distance) || distance > 3) return null;
      return { at, approximate: this.options.projection === "globe" && this.map.getZoom() < 3 };
    } catch { return null; }
  }

  setTrip(stops: Stop[], speed = 1) {
    this.generation++;
    this.stopRevision++;
    this.stops = stops;
    this.times = timeline(stops, speed);
    this.plan = null;
    this.done = { stop: -1, lines: [] };
    this.set("stops", this.stopFeatures());
  }

  get timeline() { return this.times; }

  setLook(look: MapLook) {
    if (look === this.options.look) return;
    this.generation++;
    this.options.look = look;
    this.map.setStyle(this.style(), { diff: false });
  }

  setProjection(projection: MapProjection) {
    if (projection === this.options.projection) return;
    this.generation++;
    this.options.projection = projection;
    this.map.setProjection({ type: projection });
  }

  setShown(shown: Shown) {
    this.generation++;
    this.shown = shown;
    this.applyVisibility();
  }

  private get side() { return Math.max(1, Math.min(this.holder.clientWidth, this.holder.clientHeight)); }

  private play(on: boolean) {
    if (this.playing === on) return;
    this.playing = on;
    if (on) { this.closeHover(); this.armArea(false); }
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
  destroy() { this.gone = true; this.stopWaiting(); this.generation++; this.map.remove(); }
}

// the last point of the leg under way comes straight from the moment: put it on the line's side of the date line
function unwrap(line: LngLat[]): LngLat[] {
  const last = line[line.length - 1], before = line[line.length - 2];
  if (!before || Math.abs(last[0] - before[0]) <= 180) return line;
  return [...line.slice(0, -1), [last[0] + 360 * Math.round((before[0] - last[0]) / 360), last[1]]];
}
