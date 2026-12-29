// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The People view's grid: one virtualised grid of one or more blocks, each under its heading. Rows are a fixed height,
// so the scroll height follows from the counts with no measuring and only the rows in view (and two each side) are
// mounted. One tab stop and aria-activedescendant (the tiles come and go as they scroll, so none can hold focus);
// click, cmd/ctrl-click, shift-click and a marquee select; a tile's name is edited in place; a right-click or a tile's
// ... button opens its menu. The keyboard map is peopleModel's gridKey.
import { Check, Ellipsis } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { formatNumber, t } from "./i18n";
import {
  CAPTION, FOOT, HEAD, geometry, gridKey, layoutOf, rowStep, tilePos, tilesInRect, visibleRange,
  type Intent, type Layout, type Section, type Sel, type SelAction, type Tile,
} from "./peopleModel";
import { cropSizeFor, placeholderStyle, wantCrop } from "./peopleCrops";
import { holdRefresh } from "./peopleStore";

// A face, drawn on a canvas: WebKitGTK loads an <img> here and then often leaves it blank until something else repaints
// its tile. The picture is drawn at its own size and the canvas is fitted by CSS.
export function Crop({ face, tile, className = "pcrop", style }: { face: number | null; tile: number; className?: string; style?: React.CSSProperties }) {
  const [url, setUrl] = useState<string | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    setUrl(null);
    if (face === null) return;
    return wantCrop(face, cropSizeFor(tile), setUrl);
  }, [face, tile]);
  useEffect(() => {
    if (!url) return;
    let stale = false;
    const img = new Image();
    img.onload = () => {
      const c = canvas.current;
      if (stale || !c) return;
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d")?.drawImage(img, 0, 0);
      c.dataset.drawn = "";
    };
    // the picture was dropped from the cache before it was read, or is no picture
    img.onerror = () => { if (!stale) setUrl(null); };
    img.src = url;
    return () => { stale = true; };
  }, [url]);
  return (
    <div className={className} style={style} aria-hidden="true">
      {url ? <canvas key={url} ref={canvas} /> : <div className="pph" style={placeholderStyle(face ?? 0)} />}
    </div>
  );
}

// a tile's two lines. `edit`: the name is a field that a click opens; an empty `name` there reads "Add a name"
export type TileLabel = { name: string; sub: string; edit: boolean; title?: string };
export const tileLabel = (tile: Tile, byId: ReadonlyMap<number, string>, o: { look?: string; personPage?: boolean } = {}): TileLabel => {
  switch (tile.kind) {
    case "person": return { name: tile.name, sub: t("people.tile.photos", { n: tile.photos, count: formatNumber(tile.photos) }), edit: !tile.ignored };
    case "group": {
      const faces = t("people.tile.faces", { n: tile.size, count: formatNumber(tile.size) });
      return { name: "", sub: o.look ? t("people.suggest.looks", { name: o.look }) : faces, edit: true, title: o.look ? faces : t("people.group.hint") };
    }
    case "face": {
      if (tile.doubtful) return { name: t("people.tile.unlikely"), sub: "", edit: false, title: t("people.tile.unlikely.title") };
      const maybe = tile.maybe != null && tile.person == null ? byId.get(tile.maybe) : undefined;
      const sub = maybe ? t("people.suggest.maybe", { name: maybe }) : "";
      return { name: "", sub, edit: !tile.ignored && !o.personPage };
    }
  }
};
const spoken = (tile: Tile, l: TileLabel) => [l.name || t(tile.kind === "group" ? "people.group.name" : "people.face.unnamed"), l.sub].filter(Boolean).join(", ");

function TileView({ tile, label, x, y, index, selected, active, size, rename, onRename }: {
  tile: Tile; label: TileLabel; x: number; y: number; index: number; selected: boolean; active: boolean; size: number;
  rename: boolean; onRename: (name: string | null) => void;
}) {
  const cover = tile.kind === "person" ? tile.cover : tile.kind === "group" ? tile.rep : tile.id;
  const done = useRef(false);
  useEffect(() => { if (rename) done.current = false; }, [rename]);
  return (
    <div role="gridcell" id={`ptile-${tile.key}`} className="ptile" data-tile={index} data-kind={tile.kind} aria-selected={selected} aria-label={spoken(tile, label)}
         data-active={active || undefined} data-maybe={(tile.kind === "face" && tile.maybe != null && tile.person == null) || undefined}
         data-dim={(tile.kind !== "group" && tile.ignored) || undefined}
         style={{ left: x, top: y, width: size, height: size + CAPTION }} title={label.title ?? (label.name || undefined)}>
      <Crop face={cover} tile={size} style={{ height: size }} />
      <button type="button" className="ptile-corner ptile-check" data-check="" tabIndex={-1} aria-label={t("people.tile.select")} title={t("people.tile.select")}><Check size={13} aria-hidden="true" /></button>
      <button type="button" className="ptile-corner ptile-more" data-more="" tabIndex={-1} aria-label={t("people.tile.more")} title={t("people.tile.more")}><Ellipsis size={14} aria-hidden="true" /></button>
      <div className="pcap">
        {rename ? (
          <input className="pname-input" autoFocus defaultValue={label.name} aria-label={t("people.rename.label")} spellCheck={false}
                 onFocus={(e) => e.currentTarget.select()}
                 onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
                 onKeyDown={(e) => {
                   e.stopPropagation();
                   if (e.key === "Enter") { done.current = true; onRename(e.currentTarget.value); }
                   else if (e.key === "Escape") { done.current = true; onRename(null); }
                 }}
                 // the focus leaving ends it like Enter does; the flag stops the second call
                 onBlur={(e) => { if (!done.current && document.hasFocus()) { done.current = true; onRename(e.currentTarget.value); } }} />
        ) : label.edit ? (
          <button type="button" className="pname" data-edit="" data-add={!label.name || undefined} tabIndex={-1} title={t(label.name ? "people.tile.rename" : "people.tile.name")}>{label.name || t("people.tile.add")}</button>
        ) : <span className="pname" title={label.name}>{label.name}</span>}
        <span className="psub">{label.sub || " "}</span>
      </div>
    </div>
  );
}

export type GridBlock = { title?: string; count: number };
// what floats in the grid with its tiles: a tile's place in the scroll content, and what is in view
export type GridOverlay = { pos: (key: string) => { x: number; y: number } | null; scrollTop: number; width: number; height: number; tile: number };

export function PeopleGrid({ tiles, blocks, lead, foot, looks, section, personPage = false, size, sel, byId, renameKey, label, dir, onSel, onIntent, onRename, onMenu, onNearEnd, overlay, empty }: {
  tiles: Tile[]; blocks?: GridBlock[]; lead?: { height: number; node: ReactNode }; foot?: ReactNode; looks?: ReadonlyMap<string, string>; section: Section; personPage?: boolean; size: number; sel: Sel; byId: ReadonlyMap<number, string>; renameKey: string | null; label: string;
  dir: "ltr" | "rtl"; onSel: (a: SelAction) => void; onIntent: (i: Intent, tile?: Tile) => void; onRename: (key: string, name: string | null) => void;
  onMenu: (tile: Tile, x: number, y: number) => void; onNearEnd?: () => void; overlay?: (o: GridOverlay) => ReactNode; empty?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 800, h: 500 });
  const [top, setTop] = useState(0);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const holding = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.current!;
    const read = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => () => { if (holding.current) { holding.current = false; holdRefresh(false); } }, []);
  const g = geometry(box.w, size);
  const titled = !!blocks?.some((b) => b.title);
  const l: Layout = layoutOf(g, blocks ? blocks.map((b) => b.count) : [tiles.length], { lead: lead?.height, head: titled ? HEAD : 0 });
  const range = visibleRange(top, box.h, l);
  const active = Math.min(sel.active, Math.max(0, tiles.length - 1));

  useEffect(() => { if (onNearEnd && range.to >= tiles.length - g.cols * 3) onNearEnd(); }, [range.to, tiles.length, g.cols, onNearEnd]);

  // keep the keyboard's tile in view
  const reveal = useCallback((index: number) => {
    const el = scroller.current;
    if (!el) return;
    const y = tilePos(index, l).y;
    if (y < el.scrollTop) el.scrollTop = Math.max(0, y - g.pad);
    else if (y + g.rowH > el.scrollTop + el.clientHeight) el.scrollTop = y + g.rowH - el.clientHeight + g.pad;
  }, [g.cols, g.rowH, g.tile, g.pad, l.height, l.blocks[0]?.count]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;   // a card's button or a field has its own keys
    const intent = gridKey({ key: e.key, shift: e.shiftKey, meta: e.metaKey || e.ctrlKey, alt: e.altKey },
      { section, person: tiles[active]?.kind === "person", count: tiles.length, active, dir, row: (n) => rowStep(active, n, l) });
    if (!intent) return;
    e.preventDefault();
    e.stopPropagation();   // the app's own letters (G, L, Y...) must not fire while naming
    if (intent.kind === "move") { onSel({ type: "move", index: intent.index, extend: intent.extend }); reveal(intent.index); return; }
    if (intent.kind === "all") { onSel({ type: "all" }); return; }
    if (intent.kind === "clear") { onSel({ type: "clear" }); onIntent(intent); return; }
    onIntent(intent);
  };

  const indexAt = (e: React.PointerEvent | React.MouseEvent) => Number((e.target as HTMLElement).closest<HTMLElement>("[data-tile]")?.dataset.tile ?? -1);
  const onClick = (e: React.MouseEvent) => {
    const i = indexAt(e);
    if (i < 0) return;
    const hit = (what: string) => (e.target as HTMLElement).closest<HTMLElement>(what);
    if (hit("[data-more]")) { const r = hit("[data-more]")!.getBoundingClientRect(); onMenu(tiles[i], dir === "rtl" ? r.right : r.left, r.bottom + 4); return; }
    if (hit("[data-edit]") && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      onSel({ type: "click", index: i });
      onIntent(tiles[i].kind === "person" ? { kind: "rename" } : { kind: "name", seed: "" }, tiles[i]);
      return;
    }
    scroller.current?.focus({ preventScroll: true });
    if (hit("[data-check]") && !e.shiftKey) { onSel({ type: "toggle", index: i }); return; }
    if (e.metaKey || e.ctrlKey) onSel({ type: "toggle", index: i });
    else if (e.shiftKey) onSel({ type: "range", index: i });
    else onSel({ type: "click", index: i });
  };

  // a drag on empty space draws a rectangle; the tiles it touches are computed from the geometry, so ones that
  // are not mounted count; near the top or bottom edge it scrolls
  const drag = useRef<{ x: number; y: number; base: ReadonlySet<string>; additive: boolean; cx: number; cy: number; raf: number } | null>(null);
  const rectOf = (d: NonNullable<typeof drag.current>) => {
    const el = scroller.current!, r = el.getBoundingClientRect();
    const x = d.cx - r.left, y = d.cy - r.top + el.scrollTop;
    return { x: Math.min(d.x, x), y: Math.min(d.y, y), w: Math.abs(x - d.x), h: Math.abs(y - d.y) };
  };
  const apply = () => {
    const d = drag.current;
    if (!d) return;
    const rc = rectOf(d);
    setMarquee(rc);
    onSel({ type: "marquee", indexes: tilesInRect(rc, l), additive: d.additive, base: d.base });
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || indexAt(e) >= 0 || (e.target !== e.currentTarget && !(e.target as HTMLElement).matches(".people-canvas, .people-block-head"))) return;
    const el = scroller.current!, r = el.getBoundingClientRect();
    if (e.clientX > r.left + el.clientWidth) return;     // the scrollbar
    try { el.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer (the harness) has none to capture */ }
    const additive = e.metaKey || e.ctrlKey || e.shiftKey;
    drag.current = { x: e.clientX - r.left, y: e.clientY - r.top + el.scrollTop, base: additive ? sel.keys : new Set(), additive, cx: e.clientX, cy: e.clientY, raf: 0 };
    if (!additive) onSel({ type: "clear" });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.cx = e.clientX; d.cy = e.clientY;
    const el = scroller.current!, r = el.getBoundingClientRect();
    const edge = e.clientY < r.top + 24 ? -18 : e.clientY > r.bottom - 24 ? 18 : 0;
    cancelAnimationFrame(d.raf);
    const tick = () => { if (edge && drag.current) { el.scrollTop += edge; apply(); d.raf = requestAnimationFrame(tick); } };
    if (edge) d.raf = requestAnimationFrame(tick);
    apply();
  };
  const end = () => { if (drag.current) { cancelAnimationFrame(drag.current.raf); drag.current = null; setMarquee(null); } };

  const items: ReactNode[] = [];
  for (let i = range.from; i < range.to && i < tiles.length; i++) {
    const tile = tiles[i];
    const p = tilePos(i, l);
    items.push(<TileView key={tile.key} tile={tile} label={tileLabel(tile, byId, { look: looks?.get(tile.key), personPage })} x={p.x} y={p.y} index={i} size={g.tile} selected={sel.keys.has(tile.key)} active={i === active}
                         rename={renameKey === tile.key} onRename={(name) => onRename(tile.key, name)} />);
  }
  const activeTile = tiles[active];
  return (
    <div className="people-gridwrap" style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div ref={scroller} className="people-scroll" role="grid" tabIndex={0} aria-label={label} aria-multiselectable="true" dir={dir}
           aria-activedescendant={activeTile ? `ptile-${activeTile.key}` : undefined} aria-rowcount={Math.ceil(tiles.length / g.cols)}
           onScroll={(e) => setTop(e.currentTarget.scrollTop)} onKeyDown={onKeyDown} onClick={onClick}
           onDoubleClick={(e) => { const i = indexAt(e); if (i >= 0 && !(e.target as HTMLElement).closest("button, input")) onIntent({ kind: "open" }, tiles[i]); }}
           onContextMenu={(e) => {
             if ((e.target as HTMLElement).closest("input")) return;
             const i = indexAt(e);
             // the menu key has no tile under it: the active one's menu, at its place
             const at = i >= 0 ? i : e.button !== 2 && tiles.length ? active : -1;
             if (at < 0) return;
             e.preventDefault(); e.stopPropagation();
             const r = document.getElementById(`ptile-${tiles[at].key}`)?.getBoundingClientRect();
             if (!sel.keys.has(tiles[at].key)) onSel({ type: "click", index: at });
             onMenu(tiles[at], i >= 0 ? e.clientX : (r?.left ?? 0) + 24, i >= 0 ? e.clientY : (r?.top ?? 0) + 24);
           }}
           onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={end} onPointerCancel={end}
           onPointerEnter={() => { if (!holding.current) { holding.current = true; holdRefresh(true); } }}
           onPointerLeave={() => { if (holding.current) { holding.current = false; holdRefresh(false); } }}>
        <div className="people-canvas" style={{ height: l.height }}>
          {lead && <div className="people-lead" style={{ top: g.pad, height: lead.height }}>{lead.node}</div>}
          {blocks && titled && blocks.filter((b) => b.count).map((b, i) => (
            <h2 key={b.title} className="people-block-head" style={{ top: l.blocks[i].head }}>{b.title}<span>{formatNumber(b.count)}</span></h2>
          ))}
          {items}
          {foot && <div className="people-foot" style={{ top: l.height - FOOT + 4 }}>{foot}</div>}
          {overlay?.({ pos: (k) => { const i = tiles.findIndex((x) => x.key === k); return i < 0 ? null : tilePos(i, l); }, scrollTop: top, width: box.w, height: box.h, tile: g.tile })}
          {marquee && <div className="pmarquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
        </div>
      </div>
      {empty}
    </div>
  );
}
