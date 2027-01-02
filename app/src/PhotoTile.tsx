// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What a photo's tile shows, apart from what a click on it does: shared by the
// filmstrip, the grid and the large map's Geotag strip.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "./i18n";
import { EditedIcon } from "./icons";
import { type Known, LABEL_COLORS, type ThumbLoader, isVideo } from "./library";
import { VideoBadge } from "./VideoMedia";

// a photo whose drive is offline: listed from the local copy of the catalog,
// its original out of reach. the red of the drive heading's offline dot
export function OfflineDot() {
  return <span className="thumb-offline" role="img" aria-label={t("library.filmstrip.offline")} title={t("library.filmstrip.offline")} />;
}

// an edited photo's mark, in its file type tag: altered, as darktable counts
// it, so its lighttable agrees
export const EditedMark = () => <span className="thumb-edited" title={t("library.filmstrip.edited")}><EditedIcon /></span>;

export function ThumbCanvas({ loader, imgid, dogEar = false }: { loader?: Pick<ThumbLoader, "get" | "watch">; imgid?: number | string; dogEar?: boolean }) {
  const [bitmap, setBitmap] = useState(() => (imgid === undefined ? undefined : loader?.get(imgid)));
  useEffect(() => {
    if (!loader || imgid === undefined) return;
    setBitmap(loader.get(imgid));
    return loader.watch(imgid, () => setBitmap(loader.get(imgid)));
  }, [loader, imgid]);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !bitmap?.width) return;
    c.width = bitmap.width;
    c.height = bitmap.height;
    // WebKitGTK stops showing GPU-backed thumbnail canvases once a photo is
    // open, though their pixels are intact; unaccelerated ones are painted
    // with the page
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.drawImage(bitmap, 0, 0);
    if (!dogEar) return;
    const d = Math.round(Math.max(c.width, c.height) * 0.09), h = c.height;
    // the corner cut away, showing the cell behind, and the flap folded over
    g.globalCompositeOperation = "destination-out";
    g.beginPath(); g.moveTo(0, h - d); g.lineTo(d, h); g.lineTo(0, h); g.closePath(); g.fill();
    g.globalCompositeOperation = "source-over";
    g.fillStyle = "#d9d9d9";
    g.beginPath(); g.moveTo(0, h - d); g.lineTo(d, h - d); g.lineTo(d, h); g.closePath(); g.fill();
  }, [bitmap, dogEar]);
  // a photo's outline until its thumbnail is built
  return bitmap ? <canvas ref={ref} /> : (
    <div className="placeholder">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
           strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="2" />
        <circle cx="9" cy="10" r="1.6" /><path d="m4 17 5-4.5 3.5 3 3-2.5 4.5 4" /></svg>
    </div>
  );
}

// a virtual copy's name after its file's, as "Copy 1"
export const copyName = (i: Known | null | undefined) => (i?.copy ? ` · Copy ${i.version}` : "");

// a tile's name, type tag, picture and marks, for a tile that does not change
// them: its marks are not buttons, so the whole tile can be one
export function PhotoTileFace({ entry: i, picture, overlay }: { entry: Known; picture: ReactNode; overlay?: ReactNode }) {
  return <>
    <div className="thumb-head">
      <span className="thumb-name">{i.filename.replace(/\.[^.]+$/, "")}</span>
      <span className={`thumb-type${i.edited ? " edited" : ""}`}>{i.edited && <EditedMark />}{(i.filename.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase()}{copyName(i)}</span>
    </div>
    <div className="thumb-image">{isVideo(i) ? <VideoBadge /> : picture}{overlay}</div>
    <div className="thumb-foot read-only">
      {i.rejected && <span className="thumb-reject on">✕</span>}
      <span className="thumb-stars">
        {[1, 2, 3, 4, 5].map((n) => <span key={n} className={`thumb-star${!i.rejected && i.rating >= n ? " on" : ""}`}>★</span>)}
      </span>
      <span className="labels">
        {LABEL_COLORS.map((c, k) => (i.labels & (1 << k)
          ? <span key={k} className="dot" style={{ background: c }} /> : null))}
      </span>
    </div>
  </>;
}
