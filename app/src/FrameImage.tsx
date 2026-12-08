// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// One photo drawn on a canvas at the size it is shown, from the thumbnail on disk or else a render: the open
// set's viewer, the merge dialog's two candidates and the move menu's thumbnails. The canvas keeps the last
// picture until the next one arrives, so stepping through frames never blinks. Its box is the caller's:
// nothing here sizes itself by the picture.
import { useEffect, useRef, useState } from "react";
import { fetchCachedThumb, fetchThumb, fileKind, type ImageEntry } from "./library";

export function FrameImage({ photo, edge, className, label }: {
  photo: ImageEntry | undefined; edge: number; className?: string; label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!photo) return;
    let stale = false, bitmap: ImageBitmap | null = null;
    setFailed(false);
    const size = Math.ceil(edge * (window.devicePixelRatio || 1));
    void (async () => {
      try {
        const kind = fileKind(photo.filename);
        const source = !photo.edited && (kind === "RAW" || kind === "JPEG");
        const edited = !!photo.edited;
        bitmap = await fetchCachedThumb(photo, size, source, false, edited) ?? await fetchThumb(photo.imgid, size, photo, false, true, source, false, edited);
        if (stale) { bitmap.close(); return; }
        const c = canvas.current;
        if (c) { c.width = bitmap.width; c.height = bitmap.height; c.getContext("2d")?.drawImage(bitmap, 0, 0); }
      } catch { if (!stale) setFailed(true); }
    })();
    return () => { stale = true; bitmap?.close(); };
  }, [photo?.imgid, photo?.path, photo?.version, photo?.edited, edge]);
  return <canvas ref={canvas} className={`frame-image${failed ? " failed" : ""}${className ? ` ${className}` : ""}`} role="img" aria-label={label} />;
}
