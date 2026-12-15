// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What the two compare views share (LightboxCompare.tsx, the editor's CandPane.tsx): a pane's photo loaded at Fit and,
// zoomed in, at full resolution, and the Fit scale.
import { useEffect, useRef, useState } from "react";
import { paneSize, type Size } from "./cullLightbox";
import { fetchCachedThumb, fetchThumb, fileKind, type ImageEntry } from "./library";

// a photo's preview drawn on `canvas`: the pane's size at Fit, full resolution zoomed in. `onSize` gets the
// photo's pixel size in the bitmap's orientation (scaled to the library's long edge for previews, exact at full res)
// the size the panes last asked for a Fit preview at, in device pixels: culling reads ahead into the disk cache at it
let paneAsk = 0;
export const comparePreviewSize = () => paneAsk;

export function usePane(entry: ImageEntry | null, box: React.RefObject<HTMLDivElement | null>, canvas: React.RefObject<HTMLCanvasElement | null>,
                 full: boolean, thumbnail: (id: number) => ImageBitmap | undefined, prepare: (id: number) => Promise<void>,
                 onSize: (s: Size) => void, gate?: (stale: () => boolean) => Promise<void>) {
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  // the photo the canvas holds and its long edge
  const held = useRef<{ id: string; long: number } | null>(null);
  useEffect(() => {
    const el = box.current, cv = canvas.current;
    if (!entry || !el || !cv) { held.current = null; setState("idle"); return; }
    let stale = false;
    const id = `${entry.imgid}:${entry.path}:${entry.version}:${entry.edited}`;
    const known = entry.width > 0 && entry.height > 0 ? { w: entry.width, h: entry.height } : null;
    const draw = (b: ImageBitmap, isFull: boolean) => {
      cv.width = b.width; cv.height = b.height; cv.getContext("2d")?.drawImage(b, 0, 0);
      held.current = { id, long: Math.max(b.width, b.height) };
      onSize({ ...paneSize(b, known, isFull), bw: b.width });
    };
    const size = full ? 0 : Math.ceil(Math.max(el.clientWidth, el.clientHeight) * (window.devicePixelRatio || 1));
    if (!full) paneAsk = size;
    // back to Fit: the full photo (or the Fit preview) already drawn stays, and the zoom eases out of it
    if (!full && held.current?.id === id && held.current.long >= size) { setState("idle"); return; }
    // paint at once from the grid's thumbnail (the shown size is the photo's, so a small bitmap is only blurrier);
    // zooming in keeps what is drawn until the full photo arrives
    const small = thumbnail(entry.imgid);
    if (!full) {
      if (small && small.width > 0 && small.height > 0) draw(small, false);
      else { cv.getContext("2d")?.clearRect(0, 0, cv.width, cv.height); held.current = null; }
    }
    setState("loading");
    void (async () => {
      try {
        // the editor's compare waits for its session to be idle, so loading never delays the open photo's render
        await gate?.(() => stale);
        if (stale) return;
        const kind = fileKind(entry.filename);
        const preferSource = !full && !entry.edited && (kind === "RAW" || kind === "JPEG");
        const bitmap = (await fetchCachedThumb(entry, size, preferSource, false, !full && entry.edited))
          ?? (await prepare(entry.imgid), await fetchThumb(entry.imgid, size, entry, false, true, preferSource, false, !full && entry.edited));
        if (stale) { bitmap.close(); return; }
        draw(bitmap, full); bitmap.close(); setState("idle");
      } catch { if (!stale) setState("failed"); }
    })();
    return () => { stale = true; };
  }, [entry?.imgid, entry?.path, entry?.version, entry?.edited, full]);
  return state;
}

// the scale that fits a photo of `s` pixels in `el`, as a zoom (1 is 100%)
// Fit, as a zoom of the photo's full size; never past the drawn bitmap's own pixels (a preview is not upscaled)
export const fitIn = (el: HTMLElement | null, s: Size | null) => {
  const dpr = window.devicePixelRatio || 1;
  if (!el || !s) return 1;
  const fit = Math.min(el.clientWidth / Math.max(1, s.w / dpr), el.clientHeight / Math.max(1, s.h / dpr));
  return Math.min(fit, (s.bw ?? s.w) / Math.max(1, s.w));
};

