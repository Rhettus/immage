// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Review by set, the grid's side of it. cullModel.ts decides the rows (pure, tested); this file measures
// the grid, turns the rows into the geometry the grid windows over, and draws the bands between the
// photo lines: the Sets heading, each set's header, its rejects summary, the sub-labels and the
// singles' headings. Every band has a fixed height (BAND_HEIGHT) and one line of text, so nothing
// here can move the photos; counts are tabular digits and long texts end in an ellipsis, the whole
// sentence in the title and the accessible name. The photos are still `FilmCell`s, drawn by Filmstrip.
import { Check, Columns2, ChevronRight, EyeOff, Merge, MoreHorizontal } from "lucide-react";
import { Fragment, useLayoutEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { confirmNext, dragSetsLabel, dropSets, dropTray, focusSet, openSetMenu, reviewBridge, setDropZone, setMenuFrom, setReviewed, setTargets, togglePicked } from "./cullEdits";
import {
  BAND_HEIGHT, chunkRows, compactRows, dockedRows, groupedGeometry, headerDetail, spanIsRange, type GroupedGeometry, type Span, type HeaderDetail, type Row, type SectionCounts, type SetHeader, type SetTag,
} from "./cullModel";
import { openDialog, openSet, pickSets, setBlurChecked, setEyesChecked, useCull } from "./cullStore";
import { formatDate, formatNumber, t } from "./i18n";
import { IS_MAC } from "./keys";
import { pressPhoto, usePhotoDrag } from "./photoDrag";
import { SecondaryClickGuard } from "./secondaryClick";
import { SegmentedControl } from "./SegmentedControl";

export const GRID_GAP = 6;

// what Filmstrip is given to draw By set instead of its own layout
export type Arranged = {
  blocks: Row[];                                  // arrange(): bands and whole runs of photos
  onToggle: (key: string, alt?: boolean) => void;   // fold or open a section, a set, a rejects row or the blurry singles
  onFoldAll: (fold: boolean) => void;             // the Sets heading's button
  onCompare: (group: number) => void;
  onCompareOf: (id: number) => void;              // C on a photo: Compare its set, if it has one
  onShowAll?: () => void;                         // an empty arrangement's button back to the whole plan
  compact?: boolean;
  sort?: "quality" | "time";
  onSort?: (sort: "quality" | "time") => void;
  onSelect: (ids: number[], add: boolean) => void;   // a header's click: its shown photos
  onFocusPhoto: (id: number) => void;             // the keyboard moved onto a photo from a band
  announce: string;                               // the polite live region's text
};

// the grid's columns and geometry for the arrangement: the root's width decides how many photos a line
// holds, the same count as the fixed grid's `repeat(auto-fill, column)`
export function useGroupedGrid(blocks: Row[] | null, root: RefObject<HTMLDivElement | null>, column: number, cell: number, compact = false) {
  const [width, setWidth] = useState(0);
  const enabled = blocks !== null;
  useLayoutEffect(() => {
    const node = root.current;
    if (!enabled || !node) return;
    const measure = () => {
      const css = getComputedStyle(node);
      setWidth(Math.max(1, Math.floor(node.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight))));
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    });
    observer.observe(node);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [enabled, root]);
  const cols = width ? Math.max(1, Math.floor((width + GRID_GAP) / (column + GRID_GAP))) : 1;
  const geo = useMemo<GroupedGeometry | null>(
    () => (blocks && width ? groupedGeometry(compact ? compactRows(blocks, cols) : chunkRows(blocks, cols), { cols, cell, column, gap: GRID_GAP, width, compact }) : null),
    [blocks, cols, width, cell, column, compact]);
  const indices = useMemo(() => (geo ? new Map(geo.ids.map((id, n) => [id, n])) : undefined), [geo]);
  return { geo, indices, cols, width };
}

// "5 photos · 1 best · 1 kept · 3 rejected": the counts that are not 0, shortened as the width asks
export function countParts(c: SectionCounts, detail: HeaderDetail, highlights = true): string[] {
  if (detail === "name") return [];
  const parts = [t("cull.group.photos", { n: c.photos })];
  if (detail === "photos") return parts;
  if (c.best) parts.push(t("cull.group.best", { n: c.best }));
  if (c.kept) parts.push(t("cull.group.kept", { n: c.kept }));
  if (c.rejected) parts.push(t("cull.group.rejected", { n: c.rejected }));
  if (highlights && c.highlights) parts.push(t("cull.group.highlight", { n: c.highlights }));
  return parts;
}
// "14 Mar 2026, 09:41:12 – 09:41:19": the first frame's time, or a range when the set spans more than a few
// seconds; the date once when it is one day. Wall-clock seconds, as the camera wrote them (cullModel.ts exifSeconds)
export function spanText(span: Span | null | undefined): string {
  if (!span) return "";
  const at = (sec: number, o: Intl.DateTimeFormatOptions) => formatDate(sec * 1000, { timeZone: "UTC", ...o });
  const day = (sec: number) => at(sec, { dateStyle: "medium" }), clock = (sec: number) => at(sec, { timeStyle: "medium" });
  const first = `${day(span.from)}, ${clock(span.from)}`;
  if (!spanIsRange(span)) return first;
  const sameDay = day(span.from) === day(span.to);
  return t("cull.group.span", { from: first, to: sameDay ? clock(span.to) : `${day(span.to)}, ${clock(span.to)}` });
}
const sentence = (c: SectionCounts) => countParts(c, "full").join(", ");

function Toggle({ open }: { open: boolean }) {
  return <ChevronRight className={`cg-chevron${open ? " open" : ""}`} size={14} aria-hidden="true" />;
}

// Left folds and Right opens a header or summary that has focus, as in a tree (swapped when the
// text runs right to left); true when the key was one of those
function foldKey(e: React.KeyboardEvent, row: Row, on: Arranged): boolean {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return false;
  e.preventDefault(); e.stopPropagation();
  const open = (e.key === "ArrowRight") !== (getComputedStyle(e.currentTarget as Element).direction === "rtl");
  if (row.kind === "header" && row.collapsible && row.collapsed === open) on.onToggle(row.key);
  return true;
}

// a tag on a set's header: text, never color alone
const tagText = (tag: SetTag, limits: { min: number | null; max: number | null } | null) =>
  tag === "merged" ? t("cull.edit.merged") : tag === "split" ? t("cull.edit.split") : tag === "large" ? t("cull.edit.large")
    : t("cull.edit.keeps", { min: limits?.min ?? t("cull.edit.any"), max: limits?.max ?? t("cull.edit.any") });

const stopArrows = (e: React.KeyboardEvent) => { if (e.key.startsWith("Arrow")) e.stopPropagation(); };

// a press on a set's card or header: a drag takes the set (and the others picked with it) to another set or the singles.
// The controls inside keep their own press
const pressSet = (e: React.PointerEvent<HTMLElement>, set: number) => {
  if ((e.target as Element).closest(".cg-dot, .cg-right, .cg-rejects")) return;
  pressPhoto(e, {
    sets: { accepts: (value) => setDropZone(set, value), name: () => dragSetsLabel(set) },
    zone: (value) => void dropSets(set, value),
    count: () => setTargets(set).length, from: () => [], drop: () => {},
  });
};
// WebKit may follow a right-click with a primary click: on a card or header it would open or fold the set under the menu
const setClickGuard = new SecondaryClickGuard();
const guardClick = (e: React.MouseEvent) => { if (setClickGuard.click(e.detail)) { e.preventDefault(); e.stopPropagation(); } };
const clickGuard = {
  onPointerDownCapture: (e: React.PointerEvent) => { setClickGuard.pointerDown(e.button); },
  // a key pressed after the menu closed is a new press: its click is the user's
  onKeyDownCapture: () => { setClickGuard.pointerDown(0); },
  onClickCapture: guardClick,
};
const setContextMenu = (e: React.MouseEvent<HTMLElement>, set: number) => {
  setClickGuard.contextMenu(e.button);
  e.preventDefault(); e.stopPropagation();
  // the keyboard's context menu has no pointer to open at
  if (e.clientX === 0 && e.clientY === 0) { setMenuFrom(e.target as Element); return; }
  openSetMenu(set, { x: e.clientX, y: e.clientY, opener: (e.target as Element).closest("button") });
};
// Ctrl+click is the right-click on macOS, so only Cmd picks there
const picks = (e: React.MouseEvent) => (IS_MAC ? e.metaKey : e.ctrlKey || e.metaKey);
const isMenuClick = (e: React.MouseEvent) => IS_MAC && e.ctrlKey;

export function GroupBands({ geo, range, on, go, selected, renderCardThumb }: {
  geo: GroupedGeometry; range: [number, number]; on: Arranged; selected: ReadonlySet<number>;
  // the keyboard asked to leave a band by a key: Filmstrip finds the stop and moves there
  go: (key: string, from: number, col?: number) => void;
  renderCardThumb?: (id: number) => ReactNode;
}) {
  const detail = headerDetail(geo.width);
  const { tray, open: openId, applying, picked } = useCull();
  const drag = usePhotoDrag();
  const docks = useMemo(() => dockedRows(geo.rows), [geo]);
  const shown = geo.bands.filter((n) => n >= range[0] && n <= range[1] && !docks.includes(n));
  const setNames = useMemo(() => geo.rows.filter((r) => r.kind === "header" && r.id === "set").map((r) => (r as Extract<Row, { kind: "header" }>).set!), [geo]);
  const allFolded = setNames.length > 0 && geo.rows.every((r) => r.kind !== "header" || r.id !== "set" || r.collapsed);
  const numberOf = useMemo(() => new Map(geo.rows.flatMap((r) => (r.kind === "header" && r.id === "set" ? [[r.set!, r.number ?? r.set!] as const] : []))), [geo]);
  // To review, Reviewed and No look-alikes: each header lies on its row and sticks to the grid's top and bottom edges, so the
  // three are always in view. They are all drawn, whatever rows are
  const dock = (n: number, k: number) => {
    const r = geo.rows[n] as SetHeader;
    const open = !r.collapsed, above = k ? geo.rowTops[docks[k - 1]] + geo.rowHeights[docks[k - 1]] : 0;
    const name = t(`cull.group.${r.id}`);
    const sum = r.id === "singles" ? t("cull.group.singlesSum", { n: r.counts.photos })
      : [r.sets ? t("cull.group.setsSum", { n: r.sets }) : "", r.counts.blurry ? t("cull.group.blurryN", { n: r.counts.blurry }) : "",
        r.counts.eyes ? t("cull.group.eyesN", { n: r.counts.eyes }) : ""].filter(Boolean).join(" · ") || t(r.id === "todo" ? "cull.review.allDone" : "cull.group.doneEmpty");
    const single = r.id === "singles";
    const inside = <><span className="cg-name">{name}</span><span className="cg-sum">{detail === "name" ? "" : sum}</span></>;
    // the space above is an element: as a margin, sticky would keep it inside the layer and the header could not rise to the edge
    // while photos or sets are dragged the headers above stack at the top edge instead of covering each other: each can take the drag
    const stacked = drag?.folder === null ? { top: `calc(${k * BAND_HEIGHT.header}px - var(--justified-padding))` } : {};
    return <Fragment key={r.key}><div aria-hidden="true" style={{ flex: "none", height: geo.rowTops[n] - above }} />
      <div className={`cg-band cg-top cg-section${single && drag?.over === "set:single" ? " drop-over" : ""}${drag?.spring === r.key ? " springing" : ""}`} data-section={r.id}
                data-folded={r.collapsible && !open ? r.key : undefined}
                data-drop-set={single ? "single" : undefined}
                style={{ height: geo.rowHeights[n], ...stacked, bottom: `calc(${(docks.length - 1 - k) * BAND_HEIGHT.header}px - var(--justified-padding))` }}>
      <h2 className="cg-title">{r.collapsible
        ? <button type="button" className="cg-section-main" data-band={r.key} aria-expanded={open} title={`${name} · ${sum}`}
                  onKeyDown={(e) => {
                    if (["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) { e.preventDefault(); e.stopPropagation(); go(e.key, n); return; }
                    foldKey(e, r, on);
                  }} onClick={(e) => on.onToggle(r.key, e.altKey)}>
            <ChevronRight className={`cg-chevron${open ? " open" : ""}`} size={18} aria-hidden="true" />{inside}
            {detail === "full" && !!r.peek?.length && <span className="cg-peek" aria-hidden="true">
              {r.peek.map((id) => <span key={id}>{renderCardThumb?.(id)}</span>)}</span>}
          </button>
        : <span className="cg-section-main">{inside}</span>}</h2>
      {single && tray.length > 0 && <button type="button" className="cg-drop" data-band="sec:singles:drop" onKeyDown={stopArrows}
              onClick={() => void dropTray({ type: "single" })}>{t("cull.tray.dropHere", { n: formatNumber(tray.length) })}</button>}
    </div></Fragment>;
  };
  return <>{docks.length > 0 && <div className="cg-docks" style={{ height: geo.contentHeight }}>{docks.map(dock)}</div>}{shown.map((n) => {
    const r = geo.rows[n];
    const style: React.CSSProperties = { position: "absolute", insetInline: "var(--justified-padding)", top: `calc(var(--justified-padding) + ${geo.rowTops[n]}px)`, height: geo.rowHeights[n] };
    const keys = (e: React.KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) { e.preventDefault(); e.stopPropagation(); go(e.key, n); return; }
      foldKey(e, r, on);
    };
    if (r.kind === "cards") {
      return <div key={r.key} className="cg-cards" style={{ ...style, gridTemplateColumns: `repeat(${geo.cols}, minmax(0, 1fr))` }}>
        {r.cards.map(({ header, image, ids }, col) => {
          const set = header.set!;
          const name = t("cull.group.set", { n: formatNumber(header.number ?? set) });
          const shownIds = header.collapsed ? [image] : ids;
          const allSelected = picked.size ? picked.has(set) : shownIds.length > 0 && shownIds.every((id) => selected.has(id));
          const move = (e: React.KeyboardEvent<HTMLButtonElement>) => {
            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.code)) return;
            e.preventDefault();
            e.stopPropagation();
            const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
            const code = rtl && e.code === "ArrowLeft" ? "ArrowRight" : rtl && e.code === "ArrowRight" ? "ArrowLeft" : e.code;
            go(code, n, col);
          };
          const when = spanText(header.span);
          const parts = countParts(header.counts, "full");
          const label = [name, when, ...parts, header.noKeeper ? t("cull.group.noKeeper") : "", header.reviewed ? t("cull.review.reviewed") : "", picked.has(set) ? t("cull.sets.picked") : ""].filter(Boolean).join(" · ");
          return <article key={header.key} className={`cg-card${!header.collapsed ? " drawer-open" : ""}${allSelected ? " selected" : ""}${picked.has(set) ? " picked" : ""}${drag?.over === `set:${set}` ? " drop-over" : ""}`} data-drop-set={set} data-set-menu={set}
            {...clickGuard}
            onPointerDown={(e) => { if (!applying) pressSet(e, set); }} onContextMenu={(e) => setContextMenu(e, set)}>
            <button type="button" className="cg-card-image" data-band={header.key} aria-label={label} aria-expanded={!header.collapsed} title={label}
              onKeyDown={move}
              onClick={(e) => {
                if (isMenuClick(e)) return;
                if (picks(e)) { togglePicked(set); return; }
                if (picked.size) pickSets([]);
                on.onToggle(header.key);
              }}
              onDoubleClick={() => on.onCompare(set)}>
              {renderCardThumb?.(image)}
              <span className="cg-card-stack">{formatNumber(header.counts.photos)}</span>
              {header.counts.best > 0 && <span className="cg-card-best">{t("cull.group.best", { n: 1 })}</span>}
            </button>
            <div className="cg-card-foot">
              <button type="button" className={`cg-dot${header.reviewed ? " on" : ""}`} aria-pressed={header.reviewed} disabled={!!applying}
                title={t(header.reviewed ? "cull.timeline.reviewed" : "cull.timeline.todo")} aria-label={`${t("cull.review.mark")}: ${name}`}
                onClick={() => void setReviewed(set, !header.reviewed)}><span aria-hidden="true" /></button>
              <button type="button" className="cg-card-meta" data-band={`${header.key}:meta`}
                onKeyDown={move}
                onClick={(e) => {
                  if (isMenuClick(e)) return;
                  if (picks(e)) { togglePicked(set); return; }
                  if (picked.size) pickSets([]);
                  on.onToggle(header.key);
                }} onDoubleClick={() => on.onCompare(set)}>
                <span className="cg-card-title">{name}</span>
                {when && <span className="cg-card-when">{when}</span>}
                <span className="cg-card-counts">{parts.join(" · ")}</span>
              </button>
              {header.edited > 0 && <span className="cg-tag you">{t("cull.edit.setEdited", { n: header.edited })}</span>}
            </div>
          </article>;
        })}
      </div>;
    }
    if (r.kind === "label") {
      return <div key={r.key} className={`cg-label ${r.id}`} style={style} role="presentation">
        <span>{t(`cull.group.${r.id}`)}</span></div>;
    }
    if (r.kind === "join") {
      const a = numberOf.get(r.a) ?? r.a, b = numberOf.get(r.b) ?? r.b;
      const text = t("cull.history.merge", { a: formatNumber(a), b: formatNumber(b) });
      return <div key={r.key} className="cg-join" style={style}>
        <button type="button" data-band={r.key} aria-label={text} title={text} disabled={!!applying}
                onKeyDown={stopArrows} onClick={(e) => openDialog({ kind: "merge", a: r.a, b: r.b })}>
          <Merge size={14} aria-hidden="true" /><span>{text}</span></button></div>;
    }
    if (r.kind === "scene") {
      // a provisional scene of a run still measuring: a dotted dot, its time and photos, and the words that say it is not final
      const when = r.untimed ? t("cull.fill.untimed") : spanText(r.span);
      return <div key={r.key} className="cg-band cg-set cg-scene" style={style} role="heading" aria-level={3}
                  aria-label={`${t("cull.fill.scene", { n: formatNumber(r.n) })}, ${when}, ${t("cull.group.photos", { n: r.count })}, ${t("cull.fill.provisional")}`}>
        <span className="cg-dot prov" aria-hidden="true"><span /></span>
        <span className="cg-hh"><span className="cg-main"><span className="cg-text"><span className="cg-set-name">{t("cull.fill.scene", { n: formatNumber(r.n) })}</span>
          {when && <span className="cg-when">{when}</span>}<span className="cg-counts">{t("cull.group.photos", { n: r.count })}</span></span>
          <span className="cg-tags"><span className="cg-tag">{t("cull.fill.provisional")}</span></span></span></span>
      </div>;
    }
    if (r.kind !== "header") return null;
    if (r.id === "sets") {
      const text = t("cull.group.setsSum", { n: r.sets ?? 0 });
      return <div key={r.key} className="cg-band cg-top" style={style}>
        <h2 className="cg-title"><span className="cg-name">{t("cull.group.sets")}</span><span className="cg-sum" title={text}>{detail === "name" ? "" : text}</span></h2>
        {!on.compact && <button type="button" className="cg-fold" data-band="sec:sets:fold" onKeyDown={(e) => { if (e.key.startsWith("Arrow")) e.stopPropagation(); }}
                onClick={() => on.onFoldAll(!allFolded)}>{t(allFolded ? "cull.group.expandAll" : "cull.group.collapseAll")}</button>
        }
      </div>;
    }
    if (r.id === "singles") {
      const text = t("cull.group.singlesSum", { n: r.counts.photos });
      return <div key={r.key} className={`cg-band cg-top${drag?.over === "set:single" ? " drop-over" : ""}`} style={style} data-drop-set="single">
        <h2 className="cg-title"><span className="cg-name">{t("cull.group.singles")}</span><span className="cg-sum" title={text}>{detail === "name" ? "" : text}</span></h2>
        {tray.length > 0 && <button type="button" className="cg-drop" data-band="sec:singles:drop" onKeyDown={stopArrows}
                onClick={() => void dropTray({ type: "single" })}>{t("cull.tray.dropHere", { n: formatNumber(tray.length) })}</button>}
      </div>;
    }
    if (r.id === "blurrySingles" || r.id === "eyesSingles") {
      const open = !r.collapsed;
      const text = `${t(r.id === "eyesSingles" ? "cull.group.eyesSingles" : "cull.group.blurrySingles")} · ${t("cull.group.rejects", { n: r.counts.photos })}`;
      return <div key={r.key} className="cg-band cg-top cg-summary" style={style}>
        <h2 className="cg-hh"><button type="button" className="cg-main" data-band={r.key} aria-expanded={open}
                aria-label={`${text}, ${t(open ? "cull.group.expanded" : "cull.group.collapsed")}`}
                title={text} onKeyDown={keys} onClick={() => on.onToggle(r.key)}>
          <Toggle open={open} /><span className="cg-text">{text}</span>
          <span className="cg-action" aria-hidden="true">{t(open ? "cull.group.hide" : "cull.group.show")}</span>
        </button></h2>
        {docks.length > 0 && <button type="button" className="cg-reviewed" data-band={`${r.key}:reviewed`} disabled={!!applying} onKeyDown={stopArrows}
                onClick={() => (r.id === "eyesSingles" ? setEyesChecked : setBlurChecked)(!r.reviewed)}>{t(r.reviewed ? "cull.keys.rowUnreview" : "cull.review.mark")}</button>}
      </div>;
    }
    // a set
    const open = !r.collapsed;
    const parts = countParts(r.counts, detail);
    const number = r.number ?? r.set!;
    const name = t("cull.group.set", { n: formatNumber(number) });
    const when = spanText(r.span);
    // the date goes first when the width shrinks (then the counts, then all but the name)
    const showWhen = detail === "full" && geo.width >= 980 && !!when;
    const text = [name, ...(showWhen ? [when] : []), ...parts].join(" · ");
    const quiet = parts.join(", ");
    const tags = r.tags.map((x) => tagText(x, r.limits));
    const full = [`${name}${when ? `, ${when}` : ""}, ${sentence(r.counts)}`, r.noKeeper ? t("cull.group.noKeeper") : "",
      ...tags, r.edited ? t("cull.edit.setEdited", { n: r.edited }) : "", r.reviewed ? t("cull.review.reviewed") : ""].filter(Boolean).join(", ");
    const ids = (() => {
      const out: number[] = [];
      for (let k = n + 1; k < geo.rows.length; k++) {
        const row = geo.rows[k];
        if (row.kind === "header" || row.kind === "cards") break;
        if (row.kind === "photos") out.push(...row.ids);
      }
      return out;
    })();
    const allSelected = picked.size ? picked.has(r.set!) : ids.length > 0 && ids.every((id) => selected.has(id));
    const focused = openId === r.set;
    return <div key={r.key} className={`cg-band cg-set${on.compact ? " cg-drawer-head" : ""}${open ? "" : " folded"}${allSelected ? " selected" : ""}${focused ? " focused" : ""}${drag?.over === `set:${r.set}` ? " drop-over" : ""}`}
                style={style} data-drop-set={r.set} data-set-menu={r.set}
                {...clickGuard}
                onPointerDown={(e) => { if (!applying) pressSet(e, r.set!); }} onContextMenu={(e) => setContextMenu(e, r.set!)}>
      <button type="button" className={`cg-dot${r.reviewed ? " on" : ""}`} data-band={`${r.key}:reviewed`} aria-pressed={r.reviewed} disabled={!!applying}
              title={t(r.reviewed ? "cull.timeline.reviewed" : "cull.timeline.todo")} aria-label={`${t("cull.review.mark")}: ${name}`}
              onKeyDown={stopArrows} onClick={() => void setReviewed(r.set!, !r.reviewed)}><span aria-hidden="true" /></button>
      <h3 className="cg-hh"><button type="button" className="cg-main" data-band={r.key} aria-expanded={open} aria-label={full} title={full}
              // the keyboard arriving on the header opens its set; a press on the chevron or the text decides for itself
              onKeyDown={keys} onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) openSet(r.set!); }}
              onClick={(e) => {
                // the keyboard (detail 0) and the chevron fold it; the text opens the set in the lightbox's Compare, on its best,
                // with Ctrl or Cmd it adds its photos to the selection
                const chevron = (e.target as Element).closest(".cg-chevron");
                if (on.compact) {
                  if (isMenuClick(e)) return;
                  if (picks(e)) togglePicked(r.set!);
                  else {
                    const root = e.currentTarget.closest(".filmstrip");
                    const card = root?.querySelector<HTMLElement>(`[data-band="set:${r.set}"]`);
                    on.onToggle(`set:${r.set}`);
                    card?.focus({ preventScroll: true });
                  }
                } else if (chevron || e.detail === 0) {
                  if (!open) focusSet(r.set!); else if (focused) openSet(null);
                  on.onToggle(r.key);
                } else if (e.ctrlKey || e.metaKey) { if (ids.length) on.onSelect(ids, true); }
                else {
                  focusSet(r.set!);
                  const id = reviewBridge()?.cursor();
                  if (id !== null && id !== undefined) window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: id } }));
                }
              }}>
        <Toggle open={open} />
        <span className="cg-text"><span className="cg-set-name">{name}</span>
          {showWhen && <span className="cg-when">{when}</span>}
          {quiet && <span className="cg-counts">{quiet}</span>}</span>
        <span className="cg-tags">
          {tags.map((x, k) => <span key={k} className="cg-tag">{x}</span>)}
          {r.noKeeper && <span className="cg-tag muted">{t("cull.group.noKeeper")}</span>}
          {r.edited > 0 && <span className="cg-tag you" title={t("cull.edit.setEditedTitle")}>{t("cull.edit.setEdited", { n: r.edited })}</span>}
          {r.reviewed && <span className="cg-tag done">{t("cull.review.reviewed")}</span>}
        </span>
      </button></h3>
      {r.rejects && !r.collapsed && (() => {
        const rj = r.rejects!;
        const picked = rj.ids.filter((id) => selected.has(id)).length;
        const parts = [r.counts.dups ? t("cull.group.dupsN", { n: r.counts.dups }) : "", r.counts.blurry ? t("cull.group.blurryN", { n: r.counts.blurry }) : "", r.counts.eyes ? t("cull.group.eyesN", { n: r.counts.eyes }) : ""].filter(Boolean);
        const label = t("cull.group.rejects", { n: r.counts.rejected });
        const text = `${label}${detail === "full" && parts.length ? ` · ${parts.join(", ")}` : ""}${picked ? ` · ${t("cull.group.selectedN", { n: picked })}` : ""}`;
        return <button type="button" className="cg-rejects" data-band={rj.key} aria-expanded={rj.open} data-drop-set={`reject:${r.set}`}
                aria-label={`${label}, ${t(rj.open ? "cull.group.expanded" : "cull.group.collapsed")}`} title={text}
                onKeyDown={(e) => { if (e.key.startsWith("Arrow")) e.stopPropagation(); }} onClick={() => on.onToggle(rj.key)}>
          <span className="cg-text">{detail === "name" ? "" : text}</span>
          <span className="cg-action" aria-hidden="true">{t(rj.open ? "cull.group.hide" : "cull.group.show")}</span></button>;
      })()}
      <span className="cg-right">
        {on.compact && !r.collapsed && <>
          <SegmentedControl
            role="group"
            size="small"
            wrap
            className="cg-sort"
            label={t("cull.compact.sort")}
            value={on.sort ?? "quality"}
            onChange={(sort) => on.onSort?.(sort)}
            options={(["quality", "time"] as const).map((sort) => ({
              value: sort,
              label: t(`cull.compact.${sort}`),
            }))}
          />
          <button type="button" className="cg-compare" onClick={() => on.onCompare(r.set!)}>{t("cull.lightbox.compare")}</button>
          <button type="button" className="cg-reviewed" disabled={!!applying} onClick={() => void confirmNext()}>{t("cull.review.confirmNext")}</button>
          <button type="button" className="cg-more" aria-label={t("cull.more.title")} title={t("cull.more.title")} disabled={!!applying}
                  onClick={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    openSetMenu(r.set!, { x: box.right, y: box.bottom, end: true, opener: e.currentTarget });
                  }}><MoreHorizontal size={15} aria-hidden="true" /></button>
        </>}
        {tray.length > 0 && <button type="button" className="cg-drop" data-band={`${r.key}:drop`} onKeyDown={stopArrows}
                onClick={() => void dropTray({ type: "set", set: r.set! })}>{t("cull.tray.dropHere", { n: formatNumber(tray.length) })}</button>}
      </span>
    </div>;
  })}{geo.tiles.filter((x) => x.row >= range[0] && x.row <= range[1]).map(({ row, x, y, w, h, tile }) => {
    // the placeholder cell at the end of a run: it says the rejects are folded away, and unfolds or folds them
    const label = t(tile.open ? "cull.group.tileHideLabel" : "cull.group.tileLabel", { n: tile.count });
    return <button key={`${geo.rows[row].key}:tile`} type="button" className={`cg-tile${tile.open ? " open" : ""}${drag?.over === `set:reject:${tile.set}` ? " drop-over" : ""}`} aria-expanded={tile.open}
      aria-label={label} title={label} data-band={`${geo.rows[row].key}:tile`} data-drop-set={tile.set !== undefined ? `reject:${tile.set}` : undefined}
      style={{ position: "absolute", left: `calc(var(--justified-padding) + ${x}px)`, top: `calc(var(--justified-padding) + ${y}px)`, width: w, height: h }}
      onKeyDown={(e) => { if (e.key.startsWith("Arrow")) e.stopPropagation(); }} onClick={() => on.onToggle(tile.toggle)}>
      <EyeOff size={22} aria-hidden="true" />
      <span className="cg-tile-main">{t(tile.open ? "cull.group.tileHide" : "cull.group.rejected", { n: tile.count })}</span>
      <span className="cg-tile-sub" aria-hidden="true">{tile.open ? t("cull.group.rejected", { n: tile.count }) : t("cull.group.tileSub")}</span>
    </button>;
  })}</>;
}
