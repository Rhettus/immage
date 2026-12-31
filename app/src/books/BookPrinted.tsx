// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Proof's As printed: the pages of the view in front of the reader laid flat,
// each a separate sheet as the printer gets it, with the bleed (the part cut
// off) shaded and the trim line drawn. Holding the pointer over a sheet shows
// a loupe at print resolution, one of the page's 300 ppi pixels to each screen
// pixel, so softness shows before it is printed. Sizes come from the stage's
// own box, so nothing around it moves.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { t } from "../i18n";
import type { BookGeometry } from "../bindings";
import type { BooksApi } from "./booksApi";
import type { BookView } from "./bookModel";
import { PRINT_PX_PER_MM, screenPxPerMm, useProof, type ProofSource } from "./bookProof";

const GAP = 28;
const LOUPE = 220;
/** The pointer rests this long before the page is drawn at print size, so passing over a sheet costs nothing. */
const REST_MS = 350;

function Sheet({ api, geo, page, w, h, proof }: {
  api: BooksApi; geo: BookGeometry; page: number; w: number; h: number; proof: Omit<ProofSource, "pxPerMm" | "bleed">;
}) {
  const b = geo.bleed_mm;
  const fullW = geo.width_mm + 2 * b;
  const screen = useProof(api, { ...proof, pxPerMm: screenPxPerMm(w, fullW), bleed: true }, page);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [rested, setRested] = useState(false);
  const over = at !== null;
  useEffect(() => {
    if (!over) { setRested(false); return; }
    const timer = setTimeout(() => setRested(true), REST_MS);
    return () => clearTimeout(timer);
  }, [over]);
  const fine = useProof(api, rested ? { ...proof, pxPerMm: PRINT_PX_PER_MM, bleed: true } : null, page);
  const trim = { left: (b / fullW) * w, top: (b / (geo.height_mm + 2 * b)) * h };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt({ x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) });
  };
  // the print picture's size in CSS pixels at one of its pixels to a screen pixel
  const dpr = window.devicePixelRatio || 1;
  const bigW = (fullW * PRINT_PX_PER_MM) / dpr;
  const bigH = ((geo.height_mm + 2 * b) * PRINT_PX_PER_MM) / dpr;
  const label = page === 0 ? t("books.view.cover") : t("books.view.page", { page });
  return (
    <figure className="bk-sheet" style={{ width: w }}>
      <div className="bk-sheet-paper" style={{ width: w, height: h }} onPointerMove={move} onPointerLeave={() => setAt(null)}
           role="img" aria-label={t("books.proof.sheetLabel", { page: label })}>
        {screen.url ? <img className="bk-proof-img" src={screen.url} alt="" draggable={false} /> : <div className="bk-loading" />}
        {screen.drawing && screen.url && <span className="bk-proof-drawing" aria-hidden="true" />}
        <div className="bk-bleed" style={{ borderWidth: `${trim.top}px ${trim.left}px` }} aria-hidden="true" />
        <div className="bk-trim" style={{ inset: `${trim.top}px ${trim.left}px` }} aria-hidden="true" />
        {at && rested && (
          <div className="bk-loupe" aria-hidden="true"
               style={{ left: at.x * w - LOUPE / 2, top: at.y * h - LOUPE / 2, width: LOUPE, height: LOUPE,
                        backgroundImage: fine.url ? `url(${fine.url})` : undefined, backgroundSize: `${bigW}px ${bigH}px`,
                        backgroundPosition: `${LOUPE / 2 - at.x * bigW}px ${LOUPE / 2 - at.y * bigH}px` }}>
            {!fine.url && <span className="bk-loupe-wait">{t("books.proof.loupeDrawing")}</span>}
          </div>
        )}
      </div>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

export function BookPrinted({ api, geo, view, proof }: {
  api: BooksApi; geo: BookGeometry; view: BookView; proof: Omit<ProofSource, "pxPerMm" | "bleed">;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);
  const pages = [view.left, view.right].filter((p): p is number => p !== null);
  const fullW = geo.width_mm + 2 * geo.bleed_mm;
  const fullH = geo.height_mm + 2 * geo.bleed_mm;
  // room for the captions under the sheets
  const h = Math.max(0, Math.min(size.h - 44, ((size.w - 40 - GAP * (pages.length - 1)) / pages.length) * (fullH / fullW)));
  const w = Math.floor((h * fullW) / fullH);
  return (
    <div className="bk-stage bk-printed" ref={box}>
      {w > 0 && pages.map((p) => <Sheet key={p} api={api} geo={geo} page={p} w={w} h={Math.round(h)} proof={proof} />)}
    </div>
  );
}
