// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The selected photo's place on its page, in the Spread tab: how large a
// photo alone on a page is (to the edge, inside the safe area, or with a
// border), whether it fills its frame or shows whole, the size of a frame
// placed by hand, and which photo lies on top.
import { BringToFront, Maximize, SendToBack, Shrink } from "lucide-react";
import { t } from "../i18n";
import type { Book, BookGeometry, BookLayout, BookOp } from "../bindings";
import { pageGeom, pagePlan } from "./bookModel";
import { insets } from "./bookGuides";
import { arrangeOps, framesOf, framesOps, placeable, type Box } from "./bookFrames";
import { refOf, setPage } from "./bookEdits";
import type { Apply } from "./BookInspector";

const SIZES: readonly BookLayout[] = ["full", "safe", "border"];

function Seg<T extends string>({ label, value, options, onPick }: { label: string; value: T | null; options: readonly { id: T; name: string }[]; onPick: (v: T) => void }) {
  return (
    <div className="bk-field">
      <span className="bk-field-label">{label}</span>
      <div className="bk-seg" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={value === o.id ? "on" : ""}
                  onClick={() => { if (value !== o.id) onPick(o.id); }}>{o.name}</button>
        ))}
      </div>
    </div>
  );
}

export function FrameControls({ book, geo, page, slot, apply, onSlot }: {
  book: Book; geo: BookGeometry; page: number; slot: number; apply: Apply;
  /** the selection follows the photo to its new place in the order */
  onSlot: (slot: number) => void;
}) {
  if (!placeable(book, page)) return null;
  const plan = pagePlan(book, page);
  if (!plan) return null;
  const photos = plan.photos ?? [];
  const s = photos[slot];
  if (!s) return null;
  const layout = plan.layout;
  const alone = photos.length === 1;
  const run = (ops: BookOp[], label: string) => { if (ops.length) apply(ops, label); };

  // one photo on its page: how large it prints
  const size = alone && (SIZES.includes(layout) || layout === "free") ? (
    <Seg label={t("books.frame.size")} value={SIZES.includes(layout) ? layout : null}
         options={SIZES.map((l) => ({ id: l, name: t(`books.frame.size.${l}`) }))}
         onPick={(l) => run(setPage(book, page, l, [s.ref]), t("books.undo.layout"))} />
  ) : null;

  // fill the frame or show the photo whole; a full page fills, a bordered one shows whole, always
  const fits = layout !== "full" && layout !== "border";
  const fitNow = s.fit ?? "fill";
  const fit = fits ? (
    <Seg label={t("books.frame.fit")} value={fitNow}
         options={[{ id: "fill", name: t("books.frame.fit.fill") }, { id: "whole", name: t("books.frame.fit.whole") }]}
         onPick={(f) => run(fitOps(book, page, slot, f), t("books.undo.fit"))} />
  ) : null;

  // a frame placed by hand: to the page's edges or the safe area, in one click
  const frames = framesOf(pageGeom(geo, page));
  const resize = (to: Box) => {
    const next = frames.map((f, i) => (i === slot ? to : f));
    run(framesOps(book, page, next), t("books.undo.frame"));
  };
  const w = geo.width_mm, h = geo.height_mm, b = geo.bleed_mm;
  const [l, tp, r, bt] = insets(book.binding, page);
  const free = layout === "free" ? (
    <div className="bk-btnrow">
      <button type="button" className="bk-btn" onClick={() => resize([-b, -b, w + 2 * b, h + 2 * b])}><Maximize size={14} />{t("books.frame.toPage")}</button>
      <button type="button" className="bk-btn" onClick={() => resize([l, tp, w - l - r, h - tp - bt])}><Shrink size={14} />{t("books.frame.toSafe")}</button>
    </div>
  ) : null;

  // which lies on top, where photos may overlap
  const stack = photos.length > 1 && (layout === "free" || layout === "collage") ? (
    <div className="bk-btnrow">
      <button type="button" className="bk-btn" disabled={slot === photos.length - 1}
              onClick={() => { run(arrangeOps(book, geo, page, slot, photos.length - 1), t("books.undo.arrange")); onSlot(photos.length - 1); }}><BringToFront size={14} />{t("books.frame.front")}</button>
      <button type="button" className="bk-btn" disabled={slot === 0}
              onClick={() => { run(arrangeOps(book, geo, page, slot, 0), t("books.undo.arrange")); onSlot(0); }}><SendToBack size={14} />{t("books.frame.back")}</button>
    </div>
  ) : null;

  return <div className="bk-frame-ctl">{size}{fit}{free}{stack}<p className="bk-hint">{t("books.frame.hint")}</p></div>;
}

function fitOps(book: Book, page: number, slot: number, fit: "fill" | "whole"): BookOp[] {
  const ref = refOf(book, page);
  return ref ? [{ op: "set_fit", page: ref as never, slot, fit }] : [];
}
