// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// makes the video of a trip: a second map, out of sight and of the video's exact
// size, is moved from frame to frame, each drawn whole before it is taken, and
// sent to Rust, which encodes it (trip_export.rs). it does not use the
// browser's animation frames, which stop in a hidden window. the map on screen
// stays free to use. loaded when a first video is made
import { commands } from "./commands";
import { t } from "./i18n";
import { mapCredit, type MapLook, type MapProjection } from "./mapStyles";
import { moment, photoShown, type Stop } from "./tripModel";
import { drawCard, drawCredit } from "./tripOverlay";
import { TripScene, type Shown } from "./tripScene";
import type { Thumbs } from "./MapPanel";

export type VideoShape = "wide" | "square" | "vertical";
export interface VideoSettings { shape: VideoShape; size: 1080 | 2160; speed: number; plane: boolean; route: boolean; names: boolean; photos: boolean }

export const FPS = 30;
export function videoSize({ shape, size }: Pick<VideoSettings, "shape" | "size">): [number, number] {
  const long = size * 16 / 9;
  return shape === "wide" ? [long, size] : shape === "square" ? [size, size] : [size, long];
}

/** the map of a video is laid out as one this many points across its short side, so its names and lines have a readable size */
const LAID_OUT = 620;
/** a frame waits this long for its map before it is taken as it is */
const FRAME_MS = 6000;
const PICTURES_MS = 6000;
/** this many frames in a row without their map end the video: it would be an empty one */
const GIVE_UP = 4;

const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

// the photos shown on the way, as copies: the grid may let go of its own meanwhile
async function pictures(ids: readonly number[], thumbs: Thumbs, stopping: () => boolean): Promise<Map<number, ImageBitmap>> {
  const out = new Map<number, ImageBitmap>(), end = Date.now() + PICTURES_MS;
  for (;;) {
    for (const id of ids) {
      const b = out.has(id) ? undefined : thumbs.get(id);
      if (b) out.set(id, await createImageBitmap(b));
    }
    const missing = ids.filter((id) => !out.has(id));
    if (!missing.length || Date.now() > end || stopping()) return out;
    thumbs.request(missing);
    await wait(100);
  }
}

export interface Video {
  stops: Stop[];
  /** each stop's photo and name */
  covers: number[];
  titles: string[];
  thumbs: Thumbs;
  look: MapLook;
  projection: MapProjection;
  settings: VideoSettings;
}

/** Draws and sends every frame, and finishes the file. `begin` asks for the file and gives its number, or null when the user chose none.
    Says whether the whole map was there. */
export async function makeVideo(video: Video, begin: () => Promise<number | null>, advance: (done: number, total: number) => void, stopping: () => boolean): Promise<{ whole: boolean } | null> {
  const { stops, covers, titles, settings } = video, [width, height] = videoSize(settings);
  const shown: Shown = { plane: settings.plane, route: settings.route, names: settings.names };
  const ratio = Math.min(width, height) / LAID_OUT;
  const holder = document.body.appendChild(document.createElement("div"));
  holder.inert = true;
  holder.style.cssText = `position:fixed;inset-block-start:0;left:-20000px;width:${width / ratio}px;height:${height / ratio}px;pointer-events:none`;
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  const x = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!;
  let scene: TripScene | null = null, photos = new Map<number, ImageBitmap>(), whole = true, late = 0, id: number | null = null, watch = 0;
  // Stop is heard whatever is being waited for, a drive that no longer answers included
  const halt = new Promise<never>((_, fail) => { watch = window.setInterval(() => { if (stopping()) fail("stopped"); }, 100); });
  halt.catch(() => {});
  const heard = <T,>(work: Promise<T>) => Promise.race([work, halt]);
  try {
    scene = new TripScene(holder, { look: video.look, projection: video.projection, still: { pixelRatio: ratio } });
    scene.setShown(shown);
    scene.setTrip(stops, settings.speed);
    // before the file is asked for: a window hidden from then on could not load it
    await heard(scene.loaded());
    id = await begin();
    if (id === null) return null;
    await document.fonts.load("600 20px Poppins").catch(() => {});
    if (settings.photos) photos = await pictures([...new Set(covers)], video.thumbs, stopping);
    const times = scene.timeline, total = Math.round(times.duration * FPS) + 1;
    let sent: Promise<unknown> = Promise.resolve();
    for (let n = 0; n < total; n++) {
      if (stopping()) throw "stopped";
      const s = n / FPS, now = moment(stops, times, s)!;
      if (await heard(scene.frame(s, FRAME_MS))) late = 0;
      else {
        whole = false;
        if (++late === GIVE_UP) throw t("map.video.noMap");
      }
      const sky = x.createRadialGradient(width / 2, height * 0.45, 0, width / 2, height * 0.45, Math.max(width, height) * 0.6);
      sky.addColorStop(0, "#1b1f2a"); sky.addColorStop(1, "#08090d");
      x.fillStyle = sky;
      x.fillRect(0, 0, width, height);
      x.drawImage(scene.map.getCanvas(), 0, 0, width, height);
      drawCard(x, width, height, { photo: photos.get(covers[now.stop]) ?? null, title: settings.names ? titles[now.stop] : "", alpha: photoShown(times, now, s) });
      drawCredit(x, width, height, mapCredit(video.look));
      const data = canvas.toDataURL("image/jpeg", 0.95);
      // one frame is on its way while the next is drawn, and no more: they arrive in order
      await heard(sent);
      sent = commands.tripExportFrame(id, n, data.slice(data.indexOf(",") + 1));
      sent.catch(() => {});   // told at the next `await sent`
      advance(n + 1, total);
    }
    await heard(sent);
    await heard(commands.tripExportFinish(id));
    id = null;
    return { whole: whole && !scene.incomplete };
  } finally {
    clearInterval(watch);
    if (id !== null) commands.tripExportCancel(id).catch(() => {});
    scene?.destroy();
    holder.remove();
    photos.forEach((p) => p.close());
  }
}
