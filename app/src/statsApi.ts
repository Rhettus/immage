// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What the Statistics view asks of the outside world, as one small interface so the view
// can be mounted on fixtures (harness/statistics.tsx) and so no component calls a command.
// The real one goes through commands.ts; thumbnails come from the existing thumbnail cache.
import { createContext, useContext } from "react";
import { commands } from "./commands";
import { fetchThumb } from "./library";
import { normalizePlace, normalizeReply } from "./statsNormalize";
import type { CatalogStats } from "./bindings";
import type { Coverage, PhotoRef, PlaceDetail, StatsFilter, StatsRequest, StatsResponse, StatsScope } from "./statsTypes";

export interface StatsApi {
  query(req: StatsRequest): Promise<StatsResponse | { notModified: true }>;
  /** cheap; polled every 2 s while indexing */
  coverage(): Promise<Coverage>;
  /** the photos that match, as the handles the grid takes */
  openInGrid(scope: StatsScope, filter: StatsFilter): Promise<{ ids: string[] }>;
  /** the search cache changed (a rating edit, indexing finished); returns the unsubscribe */
  onDirty(cb: () => void): () => void;
  /** an image address for a photo's thumbnail (a blob or object URL), null when it has none */
  thumb(photo: PhotoRef, size: number): Promise<string | null>;
  /** pause or resume the background indexing */
  setPaused(paused: boolean): Promise<void>;
  /** the Places side panel: one map cell under the filter (its own place selection ignored) */
  place(key: string, filter: StatsFilter, scope: StatsScope): Promise<PlaceDetail>;
  /** the next page of top images from a cursor `query` or this gave; rejects with "stats-changed" when the index was rebuilt since */
  topPage(cursor: string): Promise<{ items: PhotoRef[]; next: string | null }>;
  /** a map tile (PNG bytes) through the app's cached OpenStreetMap command; rejects when offline */
  mapTile(z: number, x: number, y: number): Promise<ArrayBuffer>;
  /** the Catalog tab: aggregates over what catalog.sqlite already holds; reads no file and never starts a scan */
  catalog(): Promise<CatalogStats>;
  /** a catalog, metadata, thumbnail or faces event fired (progress or finish); returns the unsubscribe */
  onCatalogEvent(cb: () => void): () => void;
}

const CATALOG_EVENTS = ["catalog://scan-progress", "catalog://scan-finished", "catalog://metadata-progress", "catalog://metadata-finished",
  "catalog://thumbnails-progress", "catalog://thumbnails-finished", "faces-changed", "faces-progress"];

/** the one size the disk cache holds (the grid's THUMB_SIZE, the catalog thumbnail job's GRID_SIZE) */
const CACHED_THUMB_SIZE = 240;

/** the picture as a JPEG blob: cards show an <img>, where the engine answers with pixels */
async function toJpeg(picture: ImageBitmap): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = picture.width; canvas.height = picture.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) { picture.close(); return null; }
  ctx.drawImage(picture, 0, 0);
  picture.close();
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
}

export const commandsApi: StatsApi = {
  async query(req) { return normalizeReply(await commands.statsQuery({ yearMode: null, etag: null, ...req, places: req.places ? { bbox: null, heat: null, ...req.places } : null })); },
  coverage: () => commands.statsCoverage(),
  openInGrid: (scope, filter) => commands.statsOpenInGrid(scope, filter),
  onDirty(cb) {
    let off: (() => void) | undefined;
    let gone = false;
    void import("@tauri-apps/api/event").then(({ listen }) => listen("stats_dirty", cb)).then((un) => { if (gone) un(); else off = un; }).catch(() => {});
    return () => { gone = true; off?.(); };
  },
  async thumb(photo, _size) {
    // found by its path alone, or in the Accelerator's local copy, without asking the drive. Only the grid's
    // size is there (a larger one always misses), so the cards scale that picture to their box.
    const buf = await commands.thumbKnown(photo.path, 0, CACHED_THUMB_SIZE, true);
    if (buf.byteLength) return URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
    // a photo of the Accelerator's folder: its server has the picture (empty for any other photo)
    const served = await commands.morfPhotoThumbnail(photo.path, null, null).catch(() => null);
    if (served?.byteLength) return URL.createObjectURL(new Blob([served], { type: "image/jpeg" }));
    // never shown before: the engine draws it, as the grid has it do, and keeps it for both. A drive that is
    // away makes this fail, and the card says it has no preview.
    const drawn = await toJpeg(await fetchThumb(Number(photo.id), CACHED_THUMB_SIZE, { path: photo.path, version: 0 }));
    return drawn && URL.createObjectURL(drawn);
  },
  async setPaused(paused) { await commands.searchPause(paused); },
  async place(key, filter, scope) { return normalizePlace(await commands.statsPlace(key, filter, scope)); },
  topPage: (cursor) => commands.statsTopPage(cursor),
  mapTile: (z, x, y) => commands.mapTile(z, x, y),
  catalog: () => commands.catalogStats(),
  onCatalogEvent(cb) {
    const offs: (() => void)[] = [];
    let gone = false;
    void import("@tauri-apps/api/event").then(({ listen }) => Promise.all(CATALOG_EVENTS.map((name) => listen(name, cb)))).then((un) => {
      if (gone) un.forEach((f) => f()); else offs.push(...un);
    }).catch(() => {});
    return () => { gone = true; offs.forEach((f) => f()); };
  },
};

export const StatsApiContext = createContext<StatsApi>(commandsApi);
export const useStatsApi = () => useContext(StatsApiContext);
