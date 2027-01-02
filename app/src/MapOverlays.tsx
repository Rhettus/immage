// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// what the Map view shows over its map: the photos of the dot under the pointer,
// the photos of the picked place or area along the bottom, and the place search
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands, type Place, type PlaceName } from "./commands";
import { formatNumber, t } from "./i18n";
import type { ImageEntry } from "./library";
import { CARD_PHOTOS, SMALL_PHOTOS, bestPhotos, type Card, type Ring } from "./mapModel";
import { PhotoTileFace } from "./PhotoTile";
import { ownPlaceName, useOwnPlaces } from "./ownPlaces";
import { needsPlaceKey } from "./placeSearch";
import { placeTitle } from "./placeTitle";
import type { LngLat } from "./tripModel";

export interface Thumbs {
  get(id: number): ImageBitmap | undefined;
  request(ids: number[]): void;
  watch(id: number, on: () => void): () => void;
  retain?(id: number): () => void;
}

export function MapThumb({ id, thumbs, width = 88, height = 60 }: { id: number; thumbs: Thumbs; width?: number; height?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const draw = () => {
      const c = ref.current, b = thumbs.get(id);
      if (!c || !b) return;
      const k = Math.max(c.width / b.width, c.height / b.height), w = b.width * k, h = b.height * k;
      c.getContext("2d")!.drawImage(b, (c.width - w) / 2, (c.height - h) / 2, w, h);
    };
    draw();
    const unwatch = thumbs.watch(id, draw);
    const release = thumbs.retain?.(id);
    thumbs.request([id]);
    return () => { unwatch(); release?.(); };
  }, [id, thumbs, width, height]);
  return <canvas ref={ref} width={width} height={height} aria-hidden="true" />;
}

/** What the place at a point is called: the user's own name, else the town once it is known. */
export function usePlaceName(at: LngLat | null): string {
  const key = at ? `${at[1]},${at[0]}` : "";
  const [found, setFound] = useState<{ key: string; name: PlaceName } | null>(null);
  useOwnPlaces();
  useEffect(() => {
    let live = true;
    if (at) commands.placeNames([[at[1], at[0]]]).then(([place]) => { if (live) setFound({ key, name: place }); }, () => {});
    return () => { live = false; };
  }, [key]);
  if (!at) return "";
  return found?.key === key ? placeTitle({ at }, found.name) : ownPlaceName(at) ?? "";
}

export interface Hovered { photos: ImageEntry[]; at: LngLat; layout: Ring | Card }

function HoverPhoto({ image, thumbs, large, style, onOpen }: { image: ImageEntry; thumbs: Thumbs; large?: boolean; style?: CSSProperties; onOpen(image: ImageEntry): void }) {
  const label = t("map.openPhoto", { name: image.filename });
  return (
    <button type="button" className="map-photo" style={style} title={label} aria-label={label} onClick={() => onOpen(image)}>
      <MapThumb id={image.imgid} thumbs={thumbs} width={large ? 376 : 184} height={large ? 250 : 124} />
      {image.rating > 0 && !image.rejected && <span className="map-photo-stars" aria-hidden="true">{"★".repeat(image.rating)}</span>}
    </button>
  );
}

/** The best photos of the dot under the pointer: in a ring around it, or on a card beside it. */
export function MapHoverPhotos({ hovered, thumbs, onHold, onOpen, onAll }: {
  hovered: Hovered; thumbs: Thumbs;
  /** the pointer came onto them, or left */
  onHold(on: boolean): void;
  onOpen(image: ImageEntry): void; onAll(): void;
}) {
  const { photos, layout, at } = hovered, n = photos.length;
  const shown = useMemo(() => bestPhotos(photos, layout.kind === "ring" ? layout.at.length : layout.small ? SMALL_PHOTOS : CARD_PHOTOS), [photos, layout]);
  const name = usePlaceName(at);
  const hold = { onPointerEnter: () => onHold(true), onPointerLeave: () => onHold(false) };
  if (layout.kind === "ring") return (
    <div className="map-ring">
      {shown.map((image, i) => <div key={image.imgid} {...hold}>
        <HoverPhoto image={image} thumbs={thumbs} style={layout.at[i]} onOpen={onOpen} /></div>)}
      {n > 1 && <button type="button" className="btn small map-ring-all" style={{ left: layout.more.x, top: layout.more.y }} {...hold} onClick={onAll}>
        {t("map.showPhotos", { n: formatNumber(n) })}</button>}
    </div>
  );
  return (
    <div className={`map-hover-card${layout.small ? " small" : ""}`} style={{ left: layout.left, top: layout.top, width: layout.width }} {...hold}>
      <header><b>{name}</b><span>{t("map.photos", { n })}</span></header>
      <div className={`map-card-photos n${Math.min(shown.length, 4)}`}>
        {shown.map((image, i) => <HoverPhoto key={image.imgid} image={image} thumbs={thumbs} large={!i && !layout.small} onOpen={onOpen} />)}
      </div>
      {n > 1 && <button type="button" className="btn small" onClick={onAll}>{t("map.showPhotos", { n: formatNumber(n) })}</button>}
    </div>
  );
}

const STRIDE = 136, OVERSCAN = 4;
/** The picked photos over the large map, which covers the grid that shows them. The filmstrip's tiles, and only those in view. */
export function MapPhotoStrip({ title, photos, thumbs, selection, onPick, onOpen, onGrid, clearLabel, onClear }: {
  title: string; photos: readonly ImageEntry[]; thumbs: Thumbs; selection: ReadonlySet<number>;
  onPick(image: ImageEntry, e: MouseEvent, order: readonly ImageEntry[]): void;
  onOpen(image: ImageEntry): void; onGrid(): void; clearLabel: string; onClear(): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 1200 });
  const measure = () => { const el = list.current; if (el) setView({ left: Math.abs(el.scrollLeft), width: el.clientWidth }); };
  const first = photos[0]?.imgid;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollLeft = 0;
    measure();
    if (!list.current) return;
    const sized = new ResizeObserver(measure);
    sized.observe(list.current);
    return () => sized.disconnect();
  }, [first, photos.length > 0]);
  const from = Math.max(0, Math.floor(view.left / STRIDE) - OVERSCAN), to = Math.min(photos.length, Math.ceil((view.left + view.width) / STRIDE) + OVERSCAN);
  return (
    <div className="geotag-target-strip map-strip">
      <div className="geotag-target-strip-head">
        <b>{title}</b><span>{photos.length ? t("map.photos", { n: photos.length }) : t("map.areaNone")}</span>
        <div className="geotag-target-strip-actions">
          {photos.length > 0 && <button type="button" className="btn small" data-map-grid onClick={onGrid}>{t("map.showGrid")}</button>}
          <button type="button" className="btn small" data-map-clear onClick={onClear}>{clearLabel}</button>
        </div>
      </div>
      {photos.length > 0 && <div className="geotag-target-strip-list" ref={list} tabIndex={0} role="region" aria-label={title} onScroll={measure}>
        <div className="geotag-target-strip-spacer" style={{ inlineSize: `${photos.length * STRIDE}px` }}>
          {photos.slice(from, to).map((image, i) => (
            <button type="button" key={image.imgid} title={image.filename} aria-pressed={selection.has(image.imgid)} style={{ insetInlineStart: `${(from + i) * STRIDE}px` }}
              className={`thumb geotag-strip-photo${image.rejected ? " rejected" : ""}${image.rating || image.rejected || image.labels ? " rated" : ""}${selection.has(image.imgid) ? " selected" : ""}`}
              onClick={(e) => onPick(image, e, photos)} onDoubleClick={() => onOpen(image)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); onOpen(image); } }}>
              <PhotoTileFace entry={image} picture={<MapThumb id={image.imgid} thumbs={thumbs} width={240} height={160} />} />
            </button>
          ))}
        </div>
      </div>}
    </div>
  );
}

export interface OwnPlace { title: string; photos: number[] }

/** Finds a place: the photos' own as the user types, any other from Geoapify on Enter. */
export function MapSearch({ own, onOwn, onPlace, onClear, onSetUp }: {
  own: readonly OwnPlace[]; onOwn(place: OwnPlace): void; onPlace(place: Place): void;
  /** the field was emptied */
  onClear(): void;
  onSetUp?(): void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<Place[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; key: boolean } | null>(null);
  const turn = useRef(0), box = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const mine = term ? own.filter((p) => p.title.toLocaleLowerCase().includes(term)).slice(0, 5) : [];
  useEffect(() => {
    if (!open) return;
    const away = (e: globalThis.PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [open]);
  const change = (text: string) => {
    turn.current++;
    setQuery(text); setFound(null); setError(null); setBusy(false); setOpen(!!text.trim());
    if (!text) onClear();
  };
  const search = async () => {
    if (!term || busy) return;
    const now = ++turn.current;
    setBusy(true); setError(null); setOpen(true);
    try {
      const places = await commands.mapSearch(query.trim());
      if (now === turn.current) setFound(places);
    } catch (e) {
      if (now !== turn.current) return;
      const key = needsPlaceKey(String(e));
      setError({ key, text: key ? t("library.location.apiKey") : t("map.search.failed", { error: String(e) }) });
    } finally { if (now === turn.current) setBusy(false); }
  };
  const took = (title: string) => { turn.current++; setQuery(title); setOpen(false); input.current?.blur(); };
  // the arrow keys go through the field and its results
  const step = (e: React.KeyboardEvent) => {
    e.stopPropagation();   // typing is not the grid's shortcuts
    if (e.key === "Escape") { e.preventDefault(); if (open) { setOpen(false); input.current?.focus(); } else { change(""); input.current?.blur(); } return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [input.current, ...box.current!.querySelectorAll<HTMLElement>(".map-search-result")], i = all.indexOf(document.activeElement as HTMLInputElement);
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };
  return (
    <form className="map-search" role="search" ref={box} onKeyDown={step} onSubmit={(e) => { e.preventDefault(); void search(); }}>
      <input ref={input} type="search" className="field" value={query} placeholder={t("library.location.searchPlaces")} aria-label={t("library.location.searchPlaces")}
             onChange={(e) => change(e.target.value)} onFocus={() => setOpen(!!term)} />
      {open && <div className="map-search-results" role="group" aria-label={t("library.location.results")}>
        {mine.length > 0 && <h4>{t("map.search.own")}</h4>}
        {mine.map((p) => <button type="button" className="map-search-result" key={p.title} onClick={() => { took(p.title); onOwn(p); }}>
          <span>{p.title}</span><small>{t("map.photos", { n: p.photos.length })}</small></button>)}
        {found && found.length > 0 && <h4>{t("library.location.results")}</h4>}
        {found?.map((p, i) => <button type="button" className="map-search-result" data-found key={`${i}:${p.label}`} onClick={() => { took(p.label); onPlace(p); }}><span>{p.label}</span></button>)}
        <p className="note-plain" role="status">{busy ? t("library.location.searching") : error ? error.text
          : !found ? t("map.search.enter") : found.length ? "" : t("library.location.noneFound")}</p>
        {error?.key && onSetUp && <button type="button" className="btn small" onClick={onSetUp}>{t("map.search.setUp")}</button>}
        {found && <button type="button" className="map-search-credit" onClick={() => void openUrl("https://www.geoapify.com/")}>{t("map.search.credit")}</button>}
      </div>}
    </form>
  );
}
