// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Basic > Look's Colors, under the pad: the photo's main colors as small squares. in a
// square, up is lighter and down darker, right richer and left more muted;
// a square writes the HSL panel's Luminance and Saturation of the bands its
// color falls between (palette.ts), and reads them back, so it is another
// view of those sliders, not settings of its own. + then a click on the
// photo adds the color there, up to five
import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { RemoveButton } from "./RemoveButton";
import type { Values } from "./manifest";
import type { Histogram } from "./histogram";
import type { Session } from "./session";
import type { Snapshot } from "./uiUpdates";
import { extractPalette, findSwatch, MAX_SWATCHES, noteSquareWrite, pickSwatch, shade, squareName, squareRead,
         squaresResetEntries, squareWrite, type SquareMemory, type Swatch } from "./palette";
import { usePickButton } from "./modulePicking";
import { fieldText } from "./fieldText";
import { t } from "./i18n";

type Entry = { swatch: Swatch; added: boolean };
// the squares of each photo this session: kept in memory only, as they
// are a view of the HSL sliders, which the photo keeps (bounded LRU)
const KEPT_MAX = 200;
const kept = new Map<number, { key: string; list: Entry[] }>();
function setKept(photo: number, entry: { key: string; list: Entry[] }) {
  kept.delete(photo);
  kept.set(photo, entry);
  if (kept.size > KEPT_MAX) {
    const oldest = kept.keys().next().value;
    if (oldest !== undefined) kept.delete(oldest);
  }
}
// once a photo opens, or its profile or Treatment changes, the colors
// follow its new frames for at least this long after the first, and on
// until the session is idle: the first frames may still be the old look
const SETTLE_MS = 2000;
// each photo's sliders the squares moved this session, for the Look
// section's Reset (palette.ts, noteSquareWrite)
const before: SquareMemory = new Map();
export const colorsChanged = (photo: number | null, values: Values) =>
  squaresResetEntries(before, photo, values).length > 0;
export const colorsResetEntries = (photo: number | null, values: Values): [string, number][] =>
  squaresResetEntries(before, photo, values);
const SIZE = 48;
let nextGesture = 0;

const signed = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v)}`;

function Square({ entry, values, disabled, onSet, onRemove }: {
  entry: Entry; values: Values; disabled: boolean;
  onSet: (light: number, rich: number, gesture?: number) => void; onRemove: () => void;
}) {
  const { swatch } = entry;
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; gesture: number } | null>(null);
  const { light, rich } = squareRead(swatch.hue, values);
  const name = fieldText(squareName(swatch.hue));
  useEffect(() => {
    const c = canvas.current!;
    c.width = SIZE; c.height = SIZE;
    const img = new ImageData(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const [r, g, b] = shade(swatch.rgb, 100 - (200 * y) / (SIZE - 1), (200 * x) / (SIZE - 1) - 100);
      const i = 4 * (y * SIZE + x);
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
    c.getContext("2d")!.putImageData(img, 0, 0);
  }, [swatch]);
  const at = (e: React.PointerEvent) => {
    const el = box.current!, r = el.getBoundingClientRect();
    const fx = (e.clientX - r.left) / r.width;
    const rtl = getComputedStyle(el).direction === "rtl";
    return { rich: ((rtl ? 1 - fx : fx) * 2 - 1) * 100, light: (1 - ((e.clientY - r.top) / r.height) * 2) * 100 };
  };
  const end = (e: React.PointerEvent) => {
    if (drag.current?.pointer === e.pointerId) drag.current = null;
  };
  const dot = shade(swatch.rgb, light, rich);
  return (
    <div className="color-square" data-color-square={squareName(swatch.hue)}>
      <div ref={box} className={`color-square-pad${disabled ? " disabled" : ""}`} role="slider"
           tabIndex={disabled ? -1 : 0} aria-disabled={disabled || undefined}
           aria-label={t("fields.colors.squareLabel", { name })}
           aria-valuetext={t("fields.colors.valueText", { light: signed(light), rich: signed(rich) })}
           title={t("fields.colors.squareHint")}
           onPointerDown={(e) => {
             if (disabled || e.button !== 0 || drag.current) return;
             e.currentTarget.setPointerCapture(e.pointerId);
             e.currentTarget.focus();
             const gesture = ++nextGesture;
             drag.current = { pointer: e.pointerId, gesture };
             const p = at(e);
             onSet(p.light, p.rich, gesture);
           }}
           onPointerMove={(e) => {
             const d = drag.current;
             if (disabled || d?.pointer !== e.pointerId) return;
             const p = at(e);
             onSet(p.light, p.rich, d.gesture);
           }}
           onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
           onDoubleClick={() => !disabled && onSet(0, 0, ++nextGesture)}
           onKeyDown={(e) => {
             if (disabled) return;
             const step = e.shiftKey ? 10 : 1;
             const rtl = getComputedStyle(e.currentTarget).direction === "rtl" ? -1 : 1;
             const move: Record<string, [number, number]> = {
               ArrowLeft: [0, -step * rtl], ArrowRight: [0, step * rtl], ArrowUp: [step, 0], ArrowDown: [-step, 0],
             };
             if (e.code === "Backspace" || e.code === "Delete") { e.preventDefault(); e.stopPropagation(); onSet(0, 0); return; }
             const m = move[e.code];
             if (!m) return;
             e.preventDefault();
             e.stopPropagation();
             onSet(light + m[0], rich + m[1]);
           }}>
        <canvas ref={canvas} />
        <span className="color-square-dot" aria-hidden="true"
              style={{ insetInlineStart: `${(Math.max(-100, Math.min(100, rich)) + 100) / 2}%`,
                       top: `${(100 - Math.max(-100, Math.min(100, light))) / 2}%`,
                       background: `rgb(${dot.map(Math.round).join(",")})` }} />
      </div>
      {/* on the square's corner, so the name has the full width under it */}
      <RemoveButton className="color-square-remove" disabled={disabled} label={t("fields.colors.remove", { name })}
                    onClick={onRemove} />
      <div className="color-square-name" title={name}>{name}</div>
    </div>
  );
}

export function ColorSquares({ values, histograms, session, disabled, onChange }: {
  values: Values;   // the HSL sliders, and Profile and Treatment
  histograms: Snapshot<Histogram | null>;
  session: Session | null;
  disabled: boolean;
  onChange: (entries: [string, number][], label?: string, gesture?: number) => void;
}) {
  const live = useRef(session);
  live.current = session;
  const photo = session?.imgid ?? null;
  const key = `${photo}:${values.profile}:${values.bw_mode}`;
  const [list, setList] = useState<Entry[]>(() => (photo !== null ? kept.get(photo)?.list : undefined) ?? []);
  const [status, setStatus] = useState("");
  const { on: picking, press } = usePickButton();
  // a pick ended without a photo click (Escape, a press elsewhere): its hint goes
  useEffect(() => {
    if (!picking) setStatus((was) => (was === t("fields.colors.pickHint") ? "" : was));
  }, [picking]);
  const keep = (next: Entry[]) => {
    setList(next);
    if (photo !== null) setKept(photo, { key, list: next });
  };
  // the photo's own colors, found again for a new photo or a new profile
  // or Treatment; the ones added by hand stay
  useEffect(() => {
    if (photo === null) { setList([]); return; }
    const was = kept.get(photo);
    if (was?.key === key) { setKept(photo, was); setList(was.list); return; }
    setStatus("");
    const read = () => {
      const h = histograms.get();
      if (!h) return;
      const found = extractPalette(h.small.px).map((swatch) => ({ swatch, added: false }));
      const added = (kept.get(photo)?.list ?? was?.list ?? []).filter((e) => e.added);
      const next = [...found, ...added.filter((e) => findSwatch(found.map((f) => f.swatch), e.swatch.hue) < 0)]
        .slice(0, MAX_SWATCHES);
      setKept(photo, { key, list: next });
      setList(next);
    };
    read();
    // found again with every frame until the photo's opening renders are
    // done (the session idle, and SETTLE_MS since the first frame), so the
    // squares come from the photo with its saved edit, not from the first
    // frame, which on a slow machine is rendered before that edit is sent;
    // never once a square of this photo has been used, so none moves
    // under the pointer
    // done is decided on a timer, not on a frame: no frame may come once
    // the opening renders are over, and the next one, a Look pad drag's,
    // would read a darker photo and lose its smaller colors
    let first = 0, done = false, timer = 0;
    const settle = () => {
      timer = 0;
      if (live.current?.idle) done = true;
      else timer = window.setTimeout(settle, 250);
    };
    const stop = histograms.subscribe(() => {
      if (done) return;
      if (!first) { first = performance.now(); timer = window.setTimeout(settle, SETTLE_MS); }
      if (before.has(photo)) { done = true; return; }
      read();
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [key, photo, histograms]);

  const set = (swatch: Swatch, light: number, rich: number, gesture?: number) => {
    const entries = squareWrite(swatch.hue, light, rich);
    if (photo !== null) noteSquareWrite(before, photo, entries, values);
    onChange(entries, t("fields.colors.step"), gesture);
  };
  const pick = () => press(() => {
    if (!session?.onModuleAreaPick) return;
    setStatus(t("fields.colors.pickHint"));
    session.onModuleAreaPick(([ix, iy]) => {
      const h = histograms.get();
      const sw = h && pickSwatch(h.small.px, h.small.width, h.small.height, ix, iy);
      const now = photo !== null ? kept.get(photo)?.list ?? list : list;
      if (!sw) { setStatus(t("fields.colors.tooGray")); return; }
      const same = findSwatch(now.map((e) => e.swatch), sw.hue);
      if (same >= 0) {
        setStatus(t("fields.colors.already", { name: fieldText(squareName(now[same].swatch.hue)) }));
        return;
      }
      if (now.length >= MAX_SWATCHES) { setStatus(t("fields.colors.full", { n: MAX_SWATCHES })); return; }
      keep([...now, { swatch: sw, added: true }]);
      setStatus(t("fields.colors.added", { name: fieldText(squareName(sw.hue)) }));
    }, true);
  });
  return (
    <div className="color-squares" data-color-squares>
      <div className="color-squares-head">
        <span>{t("fields.colors.title")}</span>
        <span className="color-squares-key">{t("fields.colors.key")}</span>
      </div>
      <div className="color-squares-row">
        {list.map((e) => (
          <Square key={`${e.swatch.hue.toFixed(1)}-${e.added}`} entry={e} values={values} disabled={disabled}
                  onSet={(l, r, g) => set(e.swatch, l, r, g)}
                  onRemove={() => { keep(list.filter((x) => x !== e)); setStatus(""); }} />
        ))}
        {list.length < MAX_SWATCHES && (
          <button type="button" className={`color-square-add${picking ? " on" : ""}`} disabled={disabled || !session}
                  aria-pressed={picking} aria-label={t("fields.colors.add")} title={t("fields.colors.addHint")}
                  onClick={pick}><Plus size={16} aria-hidden="true" /></button>
        )}
      </div>
      {list.length === 0 && !status && <div className="note-plain">{t("fields.colors.none")}</div>}
      {status && <div className="note-plain" role="status">{status}</div>}
    </div>
  );
}
