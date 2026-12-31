// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { ActivityBar } from "./ActivityBar";
import { type ImageEntry, type Known, LABEL_COLORS, ThumbLoader, fetchThumb, isVideo, knownKey } from "./library";
import { type StackBadge } from "./stacking";
import { ThumbnailMarks } from "./PhotoMarkControls";
import { summarizeMarks, type PhotoMark } from "./photoMarks";
import { starMeta } from "./starRating";
import { CullingIcon, EditedIcon } from "./icons";
import { anchorAt, arrowTarget, badgeOf, dockedRows, dockInsets, sectionScroll, nextSet, reasonOf, scrollFor, spotOf, type GroupedGeometry, type RowAnchor } from "./cullModel";
import { GRID_GAP, GroupBands, useGroupedGrid, type Arranged } from "./CullGroups";
import { useDecision, useHeld, useOpenSet, useSetNumber, useWaiting, springSection } from "./cullStore";
import { listenSprings, type Springs } from "./photoDrag";
import { useCullKeys } from "./useCullKeys";
import { frameGuard } from "./loopGuard";
import { baseName } from "./paths";
import { captureDate, known, shutter } from "./MetadataPanel";
import { isRemote } from "./immich";
import { settings, type LibraryLayoutMode } from "./settings";
import { loadGridPosition, saveGridPosition } from "./layoutPrefs";
import { findRowAtY, type JustifiedLayout } from "./justifiedLayout";
import { gridRoom, justifiedDestination, justifiedWindow, useJustifiedFilmstrip, type LibraryNavigation } from "./useJustifiedFilmstrip";
import { SecondaryClickGuard } from "./secondaryClick";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n";
import { isOffline, type FolderSource } from "./folderSource";
import { VideoBadge, VideoThumb } from "./VideoMedia";
import { fixedPlace, justifiedPlace, type GridPlace } from "./timeline";
import { GridTimeline } from "./GridTimeline";
import { type FilmWindow, cellStart, filmGeometry, filmWindow, revealAt } from "./filmWindow";

// the folder's images along the bottom, as Lightroom's filmstrip: a cell
// each with the file's name and type above its thumbnail, and its reject
// flag and stars below, shown on hover or once it has a rating
export function Filmstrip({ images, stackBadges, pending, empty, current, loader, height, grid, gridViewKey, gridFolderKey, restoreSavedGrid, readingGrid, gridSize = 200, onGridZoom, selection, candidate, onPick, onDouble,
                     onOpenKnown, onMenu, onMeta, markPartners, onMark, onPress, more, onBackMenu, onToggleStack, revealThumb = 0, source = null, libraryLayout = "grid", navigation, currentKey = null, arranged = null, reviewFiltered = false, timeline = false }: {
  // photos, and those known from the folder's last read (library.ts)
  images: (ImageEntry | Known)[]; current: number | null; loader: ThumbLoader; height: number;
  // the open photo's knownKey(), for its cell while that is still a known
  // one: in a folder still being read, opening it gives it an imgid first
  currentKey?: string | null;
  pending: string[];                      // files not yet read, shown as empty cells
  stackBadges: Map<number, StackBadge>;   // a stacked raw's stack badge info, by its imgid
  empty: string;                          // what an empty grid says
  grid: boolean;                          // spread over the editing area, in rows
  gridViewKey: string;                    // folder or search whose grid is shown
  gridFolderKey: string | null;
  restoreSavedGrid: boolean;
  readingGrid: boolean;
  gridSize?: number;                      // the grid's cell height, CSS pixels
  onGridZoom?: (factor: number) => void;  // a pinch or ⌘ wheel over the grid
  selection: Set<number>;
  candidate: number | null;               // the photo compared with the open one
  onPick: (i: ImageEntry, e: React.MouseEvent) => void;
  onDouble: (i: ImageEntry) => void;
  onOpenKnown: (k: Known, double: boolean) => void;
  onMenu: (e: React.MouseEvent, imgid: number) => void;
  onMeta: (i: ImageEntry, fields: Partial<ImageEntry>) => void;
  markPartners: ReadonlyMap<number, ImageEntry[]>;
  onMark: (i: ImageEntry, mark: PhotoMark) => void;
  onPress?: (i: ImageEntry, e: React.PointerEvent<HTMLElement>) => void; // may become a drag (photoDrag.ts)
  more?: () => void;                      // there are more results: called as the end scrolls into view
  onBackMenu: (e: React.MouseEvent) => void; // right-click beside the photos
  onToggleStack?: (badge: StackBadge) => void; // expand or collapse stack
  revealThumb?: number;
  libraryLayout?: LibraryLayoutMode;
  navigation?: React.RefObject<LibraryNavigation | null>;
  // an Auto Cull reviewed by set: the grid draws these rows (bands and photo lines) in fixed columns
  // instead of its own layout, whatever the Library's layout is. `images` is then the photos on screen, in order
  arranged?: Arranged | null;
  // Auto Cull review in Folder order with a Show chip filtering the grid: keep flatView so returning restores scroll
  reviewFiltered?: boolean;
  timeline?: boolean;                     // the dates at the grid's edge (GridTimeline.tsx); its photos are in date order
  source?: FolderSource | null;           // the morfPhoto folder's drive: photos on it offline get a red dot
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [hoveredVideo, setHoveredVideo] = useState<number | null>(null);
  // By set: a rectangle dragged over the empty space between photos selects the photos it touches (Ctrl or Cmd adds)
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverVideo = (id: number | null, tile?: HTMLDivElement) => {
    clearTimeout(hoverTimer.current);
    setHoveredVideo(null);
    if (id !== null) hoverTimer.current = setTimeout(() => {
      if (tile?.matches(":hover") && !document.querySelector(".modal-backdrop")) setHoveredVideo(id);
    }, 140);
  };
  useEffect(() => {
    const stop = () => hoverVideo(null);
    window.addEventListener("blur", stop);
    window.addEventListener("grid-culling-open", stop);
    window.addEventListener("grid-video-hover-stop", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      clearTimeout(hoverTimer.current);
      window.removeEventListener("blur", stop);
      window.removeEventListener("grid-culling-open", stop);
      window.removeEventListener("grid-video-hover-stop", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, []);
  useEffect(() => { hoverVideo(null); }, [grid]);
  // a grid's cells are a fixed height, and share each row's width
  // (styles.css, .filmstrip.grid); the strip's follow its height
  const gridColumn = Math.round(gridSize * 1.15);
  const cellSize = grid ? Math.round(gridSize) : Math.round((height - 12) * 1.15);
  const cell = useMemo(() => (grid ? { height: cellSize } : { width: cellSize }), [grid, cellSize]);
  // the cells in view and a few lines either side are drawn, the rest stand
  // as two spacers (filmWindow.ts). `more`'s cell after the last is one of them
  const count = images.length + pending.length + (more ? 1 : 0);
  const hook = useJustifiedFilmstrip(
    grid && libraryLayout === "justified" && !arranged, strip, images, pending, !!more, loader, gridSize,
  );
  // By set feeds the same windowing, scrolling and arrow-key code a justified layout
  // has, with rows of different heights (cullModel.ts groupedGeometry); the fixed grid's cannot hold bands
  const blocks = arranged ? arranged.blocks : null;
  // nothing to draw: not so when every section of By set is folded, whose headers are the way back to the photos
  const nothing = !images.length && !pending.length && !(blocks && dockedRows(blocks).length);
  // the section header the user just folded or opened, until the rows it changes are laid out
  const toggledSection = useRef<string | null>(null);
  // the sections a drag opened, with the grid as it was when the drag began; and that place, once they are folded again
  type SpringPlace = { keys: string[]; top: number; anchor: RowAnchor; geo: GroupedGeometry };
  const sprung = useRef<SpringPlace | null>(null);
  const springReturn = useRef<SpringPlace | null>(null);
  const group = useGroupedGrid(blocks, strip, gridColumn, cellSize, arranged?.compact);
  const justified = (arranged ? group.geo : hook.layout) as JustifiedLayout | null;
  const indices = arranged ? group.indices : hook.indices;
  const arrangedEntries = useMemo(() => arranged ? new Map(
    images.flatMap((i) => "imgid" in i ? [[i.imgid, i] as const] : []),
  ) : null, [images, !!arranged]);
  const fixedGrid = libraryLayout === "grid" && !arranged;
  // Cache computed CSS spacing across scroll ticks so 60-120 Hz scrolling does
  // not call getComputedStyle() three times per event.
  const cssMetricsRef = useRef<{
    root: HTMLElement; grid: boolean; gap: number; pad: number; crossPad: number; paddingTop: number;
  } | null>(null);
  const readCssMetrics = (root: HTMLElement) => {
    const css = getComputedStyle(root);
    const paddingTop = parseFloat(css.paddingTop) || 0;
    const m = {
      root, grid,
      gap: parseFloat(grid ? css.rowGap : css.columnGap) || 0,
      pad: parseFloat(grid ? css.paddingTop : css.paddingInlineStart) || 0,
      crossPad: parseFloat(css.paddingInlineStart) || 0,
      paddingTop,
    };
    cssMetricsRef.current = m;
    return m;
  };
  const cssMetrics = (root: HTMLElement) => {
    const cached = cssMetricsRef.current;
    return cached && cached.root === root && cached.grid === grid ? cached : readCssMetrics(root);
  };
  useLayoutEffect(() => { cssMetricsRef.current = null; }, [grid, cellSize, libraryLayout]);
  const padding = (root: HTMLElement) => cssMetrics(root).paddingTop;
  const geometry = (root: HTMLElement) => {
    const { gap, pad, crossPad } = cssMetrics(root);
    return filmGeometry(grid, cellSize, gridColumn, gap, pad, crossPad, root.clientWidth);
  };
  // the scroll position along the strip, from its start: a right-to-left
  // strip's scrollLeft runs negative
  const scrollPos = (root: HTMLElement) => grid ? root.scrollTop : Math.abs(root.scrollLeft);
  const viewLength = (root: HTMLElement) => grid ? root.clientHeight : root.clientWidth;
  const scrollTo = (root: HTMLElement, pos: number) => {
    const max = grid ? root.scrollHeight - root.clientHeight : root.scrollWidth - root.clientWidth;
    pos = Math.max(0, Math.min(max, pos));
    if (grid) root.scrollTop = pos;
    else root.scrollLeft = getComputedStyle(root).direction === "rtl" ? -pos : pos;
  };
  const rowStart = (root: HTMLElement, index: number) => justified
    ? padding(root) + justified.y[index]
    : cellStart(geometry(root), index);
  const anchoredTop = (root: HTMLElement, index: number, offset: number) => {
    const rowHeight = justified ? justified.rowHeights[justified.rowByIndex[index]] : cellSize;
    // A rebuilt row can be shorter after stacking or thumbnail reflow.
    // Align it to the top when the old offset would scroll past the photo.
    return rowStart(root, index) - (offset > -rowHeight ? offset : 0);
  };
  const reveal = (root: HTMLElement, index: number, center: boolean) => {
    let to: number | null;
    if (justified) {
      const top = rowStart(root, index);
      const bottom = top + justified.rowHeights[justified.rowByIndex[index]];
      const view = root.clientHeight;
      // the section headers docked over the grid's edges cover part of it
      const dock = arranged && group.geo ? dockInsets(group.geo.rows, justified.rowByIndex[index]) : { top: 0, bottom: 0 };
      to = center ? (top + bottom - view) / 2
        : top - dock.top < root.scrollTop || bottom - top > view - dock.top - dock.bottom ? top - dock.top
        : bottom + dock.bottom > root.scrollTop + view ? bottom + dock.bottom - view : null;
    } else to = revealAt(geometry(root), index, scrollPos(root), viewLength(root), center);
    if (to !== null) { scrollTo(root, to); measure.current(); }
  };
  // Keep the previous visible row and selected photo across geometry changes.
  const reflowAnchor = useRef<{ first?: number | string; selected?: number; firstOffset: number; selectedOffset: number } | null>(null);
  const anchorKey = (index: number) => {
    const image = images[index];
    return image ? ("imgid" in image ? image.imgid : knownKey(image)) : pending[index - images.length];
  };
  // By set: the first row in view, named by its first photo or its band, kept as the rows change
  const rowAnchor = useRef<RowAnchor | null>(null);
  const previousRows = useRef(group.geo);
  const [bandRows, setBandRows] = useState<[number, number]>([0, 0]);
  const inReviewView = !!arranged || reviewFiltered;
  const viewKey = JSON.stringify([gridViewKey, libraryLayout, inReviewView]);
  const savedViewKey = gridFolderKey ? JSON.stringify([gridFolderKey, libraryLayout]) : null;
  const [savedGrid] = useState(loadGridPosition);
  const consumedSavedGrid = useRef(false);
  const matchingSavedGrid = restoreSavedGrid && !consumedSavedGrid.current &&
    savedGrid?.key === savedViewKey ? savedGrid : null;
  // the plain grid's first row in view, kept while By set or a review chip alters the grid
  // (which measures over gridView), so closing the review returns to it
  const flatView = useRef<{ key: string; photo: number | string; offset: number; top: number } | null>(null);
  const setsMode = !arranged ? "" : arranged.compact ? "sets" : "filling";
  const wasArranged = useRef(setsMode);
  const wasInReviewView = useRef(inReviewView);
  const leavingSets = useRef(false);
  const saveGridTimer = useRef<number | null>(null);
  const pendingGridSave = useRef<Parameters<typeof saveGridPosition>[0] | null>(null);
  const scheduleGridSave = (pos: Parameters<typeof saveGridPosition>[0]) => {
    pendingGridSave.current = pos;
    if (saveGridTimer.current !== null) window.clearTimeout(saveGridTimer.current);
    saveGridTimer.current = window.setTimeout(() => {
      saveGridTimer.current = null;
      const next = pendingGridSave.current;
      pendingGridSave.current = null;
      if (next) saveGridPosition(next);
    }, 200);
  };
  useEffect(() => () => {
    if (saveGridTimer.current !== null) {
      window.clearTimeout(saveGridTimer.current);
      saveGridTimer.current = null;
    }
    if (pendingGridSave.current) {
      saveGridPosition(pendingGridSave.current);
      pendingGridSave.current = null;
    }
  }, []);
  const rememberView = (root: HTMLElement) => {
    if (inReviewView) { reflowAnchor.current = null; return; }
    if (!grid || !count) { reflowAnchor.current = null; return; }
    const top = root.scrollTop;
    const pad = padding(root);
    const fixed = justified ? null : geometry(root);
    const start = (index: number) => justified ? pad + justified.y[index] : cellStart(fixed!, index);
    const lastLine = justified ? 0 : Math.floor((count - 1) / fixed!.cols);
    let first = justified
      ? justified.rowStarts[findRowAtY(justified, top - pad)]
      : Math.min(lastLine, Math.max(0, Math.floor((top - pad) / fixed!.step))) * fixed!.cols;
    // a top inside the gap under a row has that row already out of view: the first row in view is the next one
    if (!justified && start(first) + fixed!.cell <= top && Math.floor(first / fixed!.cols) < lastLine) first += fixed!.cols;
    const firstPhoto = images[first];
    if (firstPhoto && !leavingSets.current && restoreGrid.current === null) flatView.current = { key: viewKey, photo: knownKey(firstPhoto), offset: start(first) - top, top };
    if (savedViewKey && !readingGrid && firstPhoto && restoreGrid.current === null &&
        (!matchingSavedGrid || consumedSavedGrid.current)) {
      scheduleGridSave({ key: savedViewKey, top, photo: knownKey(firstPhoto), offset: start(first) - top });
    }
    const bottom = top + root.clientHeight;
    let chosen: number | undefined;
    let selected: number | undefined;
    for (let index = first; index < images.length && start(index) < bottom; index++) {
      const image = images[index];
      if (!("imgid" in image)) continue;
      if (image.imgid === current || (chosen === undefined && selection.has(image.imgid))) {
        chosen = index;
        selected = image.imgid;
        if (image.imgid === current) break;
      }
    }
    reflowAnchor.current = {
      first: anchorKey(first), firstOffset: start(first) - top,
      selected, selectedOffset: chosen === undefined ? 0 : start(chosen) - top,
    };
    if (fixedGrid) {
      const a = anchor.current;
      if (!a || Math.abs(top - a.set) > 1) {
        const chosenImg = chosen !== undefined ? images[chosen] : undefined;
        const activeInView = !!chosenImg && "imgid" in chosenImg && chosenImg.imgid === current;
        const idx = activeInView ? chosen! : first;
        anchor.current = { index: idx, offset: start(idx) - top, set: -1 };
      }
    }
  };
  const [win, setWin] = useState<FilmWindow>({ first: 0, last: Math.min(count, 60), before: 0, after: 0 });
  const winRef = useRef(win);
  winRef.current = win;
  const gridView = useRef<{ key: string; top: number } | null>(null);
  const wasGrid = useRef(grid);
  const restoreGrid = useRef<number | null>(null);
  const restoredGrid = useRef(false);
  const lastReveal = useRef(0);
  const sameWindow = (a: FilmWindow, b: FilmWindow) =>
    a.first === b.first && a.last === b.last && a.before === b.before && a.after === b.after;
  const measure = useRef(() => {});
  measure.current = () => {
    const root = strip.current;
    if (!root || restoreGrid.current !== null) return;
    if (grid) gridView.current = { key: viewKey, top: root.scrollTop };
    const next = justified
      ? justifiedWindow(justified, root.scrollTop - padding(root), root.clientHeight)
      : filmWindow(geometry(root), count, scrollPos(root), viewLength(root), grid ? 3 : 12);
    rememberView(root);
    if (arranged && group.geo) {
      rowAnchor.current = anchorAt(group.geo, root.scrollTop - padding(root));
      const first = Math.max(0, findRowAtY(group.geo, root.scrollTop - padding(root)) - 3);
      const last = Math.min(group.geo.rows.length - 1, findRowAtY(group.geo, root.scrollTop - padding(root) + root.clientHeight) + 3);
      setBandRows((b) => (b[0] === first && b[1] === last ? b : [first, last]));
    }
    setWin((w) => sameWindow(w, next) ? w : next);
  };
  useLayoutEffect(() => {
    const entering = grid && !wasGrid.current;
    wasGrid.current = grid;
    if (wasInReviewView.current && !inReviewView) leavingSets.current = true;
    if (inReviewView) leavingSets.current = false;
    wasInReviewView.current = inReviewView;
    // By set starts at the top, with the first set to review: not at the photo that was open in the plain grid, nor where the
    // grid had followed a run still measuring
    const enteringSets = setsMode !== "" && wasArranged.current !== setsMode && (setsMode === "sets" || !wasArranged.current);
    wasArranged.current = setsMode;
    restoredGrid.current = false;
    if (!grid) {
      restoreGrid.current = null;
      return;
    }
    if (revealThumb && revealThumb !== lastReveal.current) {
      consumedSavedGrid.current = true;
      restoreGrid.current = null;
      return;
    }
    if (gridView.current?.key !== viewKey) {
      gridView.current = null;
      restoreGrid.current = null;
    }
    if (entering) restoreGrid.current = gridView.current?.top ?? null;
    if (enteringSets && grid) {
      restoreGrid.current = 0;
      gridView.current = { key: viewKey, top: 0 };
    }
    const root = strip.current;
    if (!root || ((arranged || libraryLayout === "justified") && !justified)) return;
    const flat = flatView.current;
    if (leavingSets.current && images.length && !readingGrid) {
      leavingSets.current = false;
      if (flat?.key === viewKey && restoreGrid.current === null) {
        const index = images.findIndex(image => knownKey(image) === flat.photo);
        restoreGrid.current = index < 0 ? flat.top : anchoredTop(root, index, flat.offset);
        gridView.current = { key: viewKey, top: restoreGrid.current };
      }
    }
    // not before the grid has a width (gridRoom): its rows are not the ones saved
    if (matchingSavedGrid && !readingGrid && images.length && gridRoom(root) && !consumedSavedGrid.current) {
      consumedSavedGrid.current = true;
      const index = images.findIndex(image => knownKey(image) === matchingSavedGrid.photo);
      restoreGrid.current = index < 0 ? matchingSavedGrid.top : anchoredTop(root, index, matchingSavedGrid.offset);
      gridView.current = { key: viewKey, top: restoreGrid.current };
    }
    const top = restoreGrid.current;
    if (top === null) return;
    if (!justified) {
      // Commit the vertical spacers before assigning scrollTop. The strip's
      // horizontal spacers can leave the grid too short on the first commit.
      const next = filmWindow(geometry(root), count, top, root.clientHeight, 3);
      if (!sameWindow(win, next)) {
        setWin(next);
        return;
      }
    }
    restoreGrid.current = null;
    restoredGrid.current = true;
    scrollTo(root, top);
    measure.current();
  }, [grid, viewKey, count, images.length, justified, win, revealThumb, current, matchingSavedGrid, readingGrid]);
  // rows came or went above the first one in view (a fold, an override, a new width): keep that row where it was
  useLayoutEffect(() => {
    const root = strip.current, old = previousRows.current;
    previousRows.current = group.geo;
    const section = toggledSection.current, back = springReturn.current;
    toggledSection.current = null;
    springReturn.current = null;
    if (!arranged || !root || !group.geo || !old || old === group.geo || !rowAnchor.current ||
        restoreGrid.current !== null || restoredGrid.current) return;
    // a section opened under a drag is folded again: back to where the drag began
    if (back) {
      const to = scrollFor(group.geo, back.anchor, back.geo);
      scrollTo(root, to === null ? back.top : to + padding(root));
      return;
    }
    const at = section === null ? -1 : dockedRows(group.geo.rows).find((n) => group.geo!.rows[n].key === section) ?? -1;
    if (at >= 0) {
      const top = sectionScroll(group.geo, at, root.scrollTop - padding(root), root.clientHeight);
      if (top !== null) scrollTo(root, top && top + padding(root));
      return;
    }
    const to = scrollFor(group.geo, rowAnchor.current, old);
    if (to !== null) scrollTo(root, to + padding(root));
  }, [group.geo]);
  const previousLayout = useRef(justified);
  const timelineWas = useRef(timeline);
  // however the deps come to change, this effect measures at most a few times a frame: a loop here would end the page
  const layoutGuard = useRef<ReturnType<typeof frameGuard> | null>(null);
  layoutGuard.current ??= frameGuard(8, () => measure.current());
  useLayoutEffect(() => {
    if (!layoutGuard.current!.allow()) return;
    const old = previousLayout.current;
    previousLayout.current = justified;
    const root = strip.current;
    // the timeline turns the photos round: the photo chosen or first in view keeps its place, but a grid at its top stays there
    const turned = timelineWas.current !== timeline;
    timelineWas.current = timeline;
    if (turned && grid && root && !arranged && restoreGrid.current === null && !restoredGrid.current) {
      const a = reflowAnchor.current;
      const find = (key: number | string | undefined) => key === undefined ? -1
        : images.findIndex((image) => typeof key === "number" ? "imgid" in image && image.imgid === key : knownKey(image) === key);
      const chosen = find(a?.selected), index = chosen >= 0 ? chosen : find(a?.first);
      if (root.scrollTop <= 1) anchor.current = { index: 0, offset: justified ? 0 : cellStart(geometry(root), 0), set: root.scrollTop };
      else if (index >= 0) anchor.current = { index, offset: chosen >= 0 ? a!.selectedOffset : a!.firstOffset, set: root.scrollTop };
      else anchor.current = null;   // other photos came with it (a search): the grid stays where it is
      if (justified && index >= 0 && root.scrollTop > 1) scrollTo(root, anchoredTop(root, index, anchor.current!.offset));
    } else if (turned && !grid && root) {
      const index = activeIndex();
      if (index >= 0) reveal(root, index, false);
    } else if (grid && root && restoreGrid.current === null && !restoredGrid.current && old !== justified) {
      const a = reflowAnchor.current;
      if (a) {
        const locate = (key: number | string | undefined) => {
          if (typeof key === "number") return indices?.get(key) ?? images.findIndex((image) => "imgid" in image && image.imgid === key);
          return key === undefined ? -1 : indices?.get(key) ?? images.findIndex((image) => knownKey(image) === key);
        };
        // The selected thumbnail takes precedence on a mode switch. During
        // reflow keep the first visible photo to minimize loading-induced shifts.
        const chosen = !!old !== !!justified ? locate(a.selected) : -1;
        const first = chosen < 0 ? locate(a.first) : -1;
        const ghost = first < 0 && chosen < 0 && typeof a.first === "string" ? pending.indexOf(a.first) : -1;
        const index = chosen >= 0 ? chosen : first >= 0 ? first : ghost >= 0 ? images.length + ghost : -1;
        if (index >= 0) scrollTo(root, anchoredTop(root, index, chosen >= 0 ? a.selectedOffset : a.firstOffset));
      }
    }
    measure.current();
  }, [count, images, grid, gridSize, height, justified, timeline]);

  // By set: a new row layout (a saved plan arriving over photos already on screen, a fold, a merge) changes which rows are
  // in view without a scroll, a resize or a new photo list, so nothing else measures it: the band window stayed on the old rows
  // and the grid drew nothing until the next scroll. Guarded like the effect above.
  const geoGuard = useRef<ReturnType<typeof frameGuard> | null>(null);
  geoGuard.current ??= frameGuard(8, () => measure.current());
  useLayoutEffect(() => {
    if (arranged && group.geo && geoGuard.current!.allow()) measure.current();
  }, [group.geo]);

  // Refresh the switch anchor when selection changes without scrolling.
  useLayoutEffect(() => { if (strip.current) rememberView(strip.current); }, [current, selection]);

  // By set: a band the keyboard moved to is scrolled into view and focused once it is drawn
  const focusBand = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = focusBand.current, root = strip.current;
    if (!key || !root) return;
    const el = root.querySelector<HTMLElement>(`[data-band="${CSS.escape(key)}"]`);
    if (el) { focusBand.current = null; el.focus({ preventScroll: true }); }
  }, [bandRows, group.geo]);
  // the arrow keys and Home, End and the pages over the arrangement (cullModel.ts arrowTarget): a photo
  // is selected by the caller; a band takes the focus
  const arrowFrom = (root: HTMLElement, from: { row: number; col: number } | null, code: string): number | null => {
    const geo = group.geo;
    if (!geo || !indices) return null;
    const stepRows = Math.max(1, Math.floor(root.clientHeight / (cellSize + GRID_GAP)));
    const to = arrowTarget(geo.rows, from, code, stepRows);
    if (!to) return null;
    const row = geo.rows[to.row];
    if (row.kind === "photos") {
      const id = row.ids[to.col];
      reveal(root, indices.get(id)!, false);
      return id;
    }
    const top = padding(root) + geo.rowTops[to.row], dock = dockInsets(geo.rows, to.row);
    if (top - dock.top < root.scrollTop || top + geo.rowHeights[to.row] + dock.bottom > root.scrollTop + root.clientHeight) { scrollTo(root, top - dock.top - 8); measure.current(); }
    focusBand.current = row.kind === "cards" ? row.cards[to.col].header.key : row.key;
    setBandRows((b) => [b[0], b[1]]);
    return null;
  };
  useLayoutEffect(() => {
    if (!navigation || !justified || !indices) return;
    if (arranged) {
      navigation.current = { move: (id, code) => {
        const root = strip.current, geo = group.geo;
        if (!root || !geo) return null;
        return arrowFrom(root, id === null ? null : spotOf(geo.rows, id), code);
      } };
      return () => { navigation.current = null; };
    }
    navigation.current = { move: (id, code) => {
      const root = strip.current;
      if (!root) return null;
      const next = justifiedDestination(justified, images, id === null ? -1 : indices.get(id) ?? -1, code, root.clientHeight);
      if (next !== null) reveal(root, indices.get(next)!, false);
      return next;
    } };
    return () => { navigation.current = null; };
  }, [navigation, justified, indices, images, !!arranged]);
  // from a band: leave it by a key (its handler in CullGroups.tsx), to the nearest photo or the next band
  const leaveBand = (code: string, row: number, col = 0) => {
    const root = strip.current;
    if (!root) return;
    const id = arrowFrom(root, { row, col }, code);
    if (id !== null) {
      (document.activeElement as HTMLElement | null)?.blur();
      arranged?.onFocusPhoto(id);
    }
  };
  // ] and [ jump to the next and previous set, with Shift to the next and previous section; C compares the set
  // of the open photo; typing in a field or a dialog is never taken
  // the review's own keys (cullKeys.ts) while the arrangement is by set
  useCullKeys(!!arranged);
  // the review asked to scroll a set's header, or a photo, into view (a set opened or confirmed from the keyboard,
  // an edit that moved the cursor). The handler is kept current in a ref: it reads this render's geometry
  const onReveal = useRef((_: Event) => {});
  onReveal.current = (e) => {
    const root = strip.current, geo = group.geo;
    const { set, imgid } = (e as CustomEvent<{ set?: number; imgid?: number }>).detail ?? {};
    if (!root || !geo) return;
    if (imgid !== undefined) { const at = indices?.get(imgid); if (at !== undefined) reveal(root, at, false); return; }
    if (set === undefined) return;
    const row = geo.rows.findIndex((r) => r.kind === "cards"
      ? r.cards.some((card) => card.header.set === set)
      : r.kind === "header" && r.id === "set" && r.set === set);
    if (row < 0) return;
    // the open set at the top, with the set before it still in view when the viewport has room for both
    const top = geo.rowTops[row];
    const before = row > 0 ? geo.rowTops[row - 1] : top;
    const dock = dockInsets(geo.rows, row);
    const room = root.clientHeight - dock.top - dock.bottom - (geo.rowHeights[row] + 480 + 12);
    scrollTo(root, padding(root) + (top - before < room * 0.4 ? before : top) - dock.top - 4);
    measure.current();
  };
  useEffect(() => {
    if (!arranged) return;
    const on = (e: Event) => onReveal.current(e);
    window.addEventListener("cull-reveal", on);
    return () => window.removeEventListener("cull-reveal", on);
  }, [!!arranged]);
  const onSpring = useRef<Springs>({ begin: () => {}, open: () => {}, end: () => {} });
  onSpring.current = {
    begin: () => {
      const root = strip.current, geo = group.geo, top = root?.scrollTop ?? 0;
      const anchor = root && geo && anchorAt(geo, top - padding(root));
      sprung.current = anchor && geo ? { keys: [], top, anchor, geo } : null;
    },
    open: (key) => {
      if (!sprung.current) return;
      sprung.current.keys.push(key);
      toggledSection.current = key;
      springSection(key, true);
    },
    end: () => {
      const s = sprung.current;
      sprung.current = null;
      if (!s?.keys.length) return;
      springReturn.current = s;
      s.keys.forEach((key) => springSection(key, false));
    },
  };
  useEffect(() => {
    if (!arranged) return;
    const stop = listenSprings({ begin: () => onSpring.current.begin(), open: (key) => onSpring.current.open(key), end: () => onSpring.current.end() });
    return () => { stop(); sprung.current = null; };
  }, [!!arranged]);
  const startMarquee = (e: React.PointerEvent<HTMLDivElement>) => {
    const root = strip.current, geo = group.geo;
    if (!arranged || !root || !geo || e.button !== 0 || e.pointerType === "touch") return;
    // only the empty space starts one: not a photo, a band, the viewer, a button or the scrollbar
    if ((e.target as Element).closest(".thumb, button, a, select, input, .cg-band, .cg-join, .cg-label, .cg-card")) return;
    const box = root.getBoundingClientRect();
    if (e.clientX > box.left + root.clientWidth) return;
    const pad = padding(root);
    const at = (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX - box.left + root.scrollLeft, y: ev.clientY - box.top + root.scrollTop });
    const from = at(e), additive = e.ctrlKey || e.metaKey;
    let live = false;
    const move = (ev: PointerEvent) => {
      const to = at(ev);
      if (!live && Math.hypot(to.x - from.x, to.y - from.y) < 6) return;
      live = true;
      const r = { x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y), x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y) };
      setMarquee(r);
      const hit: number[] = [];
      for (let i = 0; i < geo.ids.length; i++) {
        const x = pad + geo.x[i], y = pad + geo.y[i];
        if (x < r.x1 && x + geo.photoWidth[i] > r.x0 && y < r.y1 && y + geo.photoHeight[i] > r.y0) hit.push(geo.ids[i]);
      }
      arranged.onSelect(hit, additive);
    };
    const up = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      setMarquee(null);
      if (live) {
        // the release's click is not a deselect
        const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      }
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
  };
  const sets = useRef({ arranged, geo: group.geo, selection, current, indices });
  sets.current = { arranged, geo: group.geo, selection, current, indices };
  useEffect(() => {
    if (!arranged) return;
    const onKey = (e: KeyboardEvent) => {
      const { arranged: a, geo, selection: picked, current: open, indices: at } = sets.current;
      const root = strip.current;
      const t = e.target as HTMLElement | null;
      if (!a || !geo || !root || !at || e.ctrlKey || e.metaKey || e.altKey) return;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector(".modal-backdrop, .culling-lightbox")) return;
      const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-band]");
      if (a.compact && !e.shiftKey) {
        const cards = geo.rows.flatMap((r, row) => r.kind === "cards" ? r.cards.map((card) => ({ ...card, row })) : []);
        const focusedKey = focused?.closest(".cg-card")?.querySelector<HTMLElement>("[data-band]")?.dataset.band;
        const focusedCard = cards.findIndex((c) => c.header.key === focusedKey);
        const currentCard = focusedCard >= 0 ? focusedCard : cards.findIndex((c) => !c.header.collapsed);
        if (e.code === "KeyC" && currentCard >= 0) {
          e.preventDefault();
          a.onCompare(cards[currentCard].header.set!);
          return;
        }
        if (e.code === "BracketRight" || e.code === "BracketLeft") {
          const dir = e.code === "BracketRight" ? 1 : -1;
          const card = cards[currentCard < 0 ? (dir > 0 ? 0 : cards.length - 1) : currentCard + dir];
          if (!card) return;
          e.preventDefault();
          if (card.header.collapsed) a.onToggle(card.header.key);
          scrollTo(root, padding(root) + geo.rowTops[card.row] - dockInsets(geo.rows, card.row).top - 4);
          measure.current();
          focusBand.current = card.header.key;
          setBandRows((b) => [b[0], b[1]]);
          return;
        }
      }
      const mine = [...picked].find((id) => at.has(id)) ?? (open !== null && at.has(open) ? open : null);
      if (e.code === "KeyC" && !e.shiftKey && mine !== null) { e.preventDefault(); a.onCompareOf(mine); return; }
      if (e.code !== "BracketRight" && e.code !== "BracketLeft") return;
      e.preventDefault();
      const dir = e.code === "BracketRight" ? 1 : -1;
      const bandAt = focused ? geo.rows.findIndex((r) => r.kind !== "photos" && r.key === focused.dataset.band) : -1;
      let from = bandAt >= 0 ? bandAt : mine !== null ? (spotOf(geo.rows, mine)?.row ?? -1) : -1;
      // [ from a set's first photo goes to the set before it: the header it would otherwise find is its own
      if (dir < 0 && bandAt < 0 && mine !== null && from >= 0) {
        const own = (() => { for (let k = from; k >= 0; k--) { const r = geo.rows[k]; if (r.kind === "header" && r.id === "set") return k; if (r.kind === "header") return -1; } return -1; })();
        const first = own < 0 ? -1 : geo.rows.findIndex((r, k) => k > own && r.kind === "photos" && r.ids.length > 0);
        if (first === from && spotOf(geo.rows, mine)?.col === 0) from = own;
      }
      const next = nextSet(geo.rows, from < 0 && dir > 0 ? -1 : from < 0 ? geo.rows.length : from, dir, e.shiftKey);
      if (!next) return;
      scrollTo(root, padding(root) + geo.rowTops[next.header] - dockInsets(geo.rows, next.header).top - 4);
      measure.current();
      const row = next.photo ? geo.rows[next.photo.row] : null;
      if (row && row.kind === "photos") { (document.activeElement as HTMLElement | null)?.blur(); a.onFocusPhoto(row.ids[next.photo!.col]); }
      else { focusBand.current = geo.rows[next.header].key; setBandRows((b) => [b[0], b[1]]); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [!!arranged]);
  useEffect(() => {
    const root = strip.current;
    if (!root) return;
    const update = () => measure.current();
    const onResize = () => { cssMetricsRef.current = null; measure.current(); };
    const ro = new ResizeObserver(onResize);
    ro.observe(root);
    root.addEventListener("scroll", update, { passive: true });
    return () => {
      ro.disconnect();
      root.removeEventListener("scroll", update);
    };
  }, [grid, nothing]);
  // a drawn cell's index among all the cells
  const cellIndex = (root: HTMLElement, el: Element) =>
    winRef.current.first + Array.prototype.indexOf.call(root.querySelectorAll(":scope > .thumb"), el);
  // the cell after the last, which asks for the next page of results
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = strip.current, el = end.current;
    if (!root || !el || !more) return;
    const seen = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) more(); },
                                          { root, rootMargin: grid ? "600px 0px" : "0px 600px" });
    seen.observe(el);
    return () => seen.disconnect();
  }, [more, images, grid, win.last]);
  // the open photo's index, to scroll to: its cell may not be drawn
  const activeIndex = () => {
    if (current === null) return -1;
    const index = indices?.get(current) ?? images.findIndex((i) => "imgid" in i && i.imgid === current);
    if (index >= 0 || !currentKey) return index;
    const known = indices?.get(currentKey) ?? images.findIndex((i) => !("imgid" in i) && knownKey(i) === currentKey);
    if (known >= 0) return known;
    const unread = pending.findIndex((path) => `0:${path}` === currentKey);
    return unread < 0 ? -1 : images.length + unread;
  };
  // keep the open image in view as the arrows step through the folder.
  // the strip alone scrolls: scrollIntoView would also scroll its
  // ancestors, and a hidden floating strip, parked below the center
  // column, then pushes the whole column up out of its overflow: hidden
  useLayoutEffect(() => {
    const root = strip.current;
    if (!root || (grid && (matchingSavedGrid || restoreGrid.current !== null || restoredGrid.current))) return;
    const index = activeIndex();
    if (index >= 0) reveal(root, index, false);
  }, [current, grid, !!arranged, !!group.geo]);
  // explicit jump ("Show in Library"): center the active thumbnail inside the
  // strip even if its numeric imgid did not change across folder reload
  useLayoutEffect(() => {
    if (!revealThumb || revealThumb === lastReveal.current || current === null) return;
    const root = strip.current;
    const index = activeIndex();
    if (!root || index < 0) return;
    lastReveal.current = revealThumb;
    reveal(root, index, grid);
  }, [revealThumb, current, grid, images]);
  // a grid resized keeps one photo where it was: the one under the pointer
  // for a pinch, otherwise the open photo when it shows, or the top left one.
  // the column count changes as the size does, so without this the rows
  // under the pointer would run off. a scroll the page makes itself (`set`)
  // keeps the anchor; any other picks a new one, so it is there before the
  // next resize. the anchor is the cell's index, as its element may not be
  // drawn at the new size
  const anchor = useRef<{ index: number; offset: number; set: number } | null>(null);
  const takeAnchor = (x?: number, y?: number) => {
    const root = strip.current;
    if (!root) return;
    const r = root.getBoundingClientRect();
    const at = (px: number, py: number) => document.elementFromPoint(px, py)?.closest(".thumb");
    let el: Element | null | undefined = x !== undefined && y !== undefined ? at(x, y) : null;
    if (!el) {
      const active = root.querySelector(".thumb.active");
      const c = active?.getBoundingClientRect();
      el = c && c.top >= r.top && c.bottom <= r.bottom ? active : at(r.left + 30, r.top + 30);
    }
    const index = el && el.parentElement === root ? cellIndex(root, el) : -1;
    anchor.current = el && index >= winRef.current.first
      ? { index, offset: el.getBoundingClientRect().top - r.top, set: -1 } : null;
  };
  const zoom = useRef(onGridZoom);
  zoom.current = onGridZoom;
  useEffect(() => {
    const root = strip.current;
    if (!root || !grid) return;
    // about 4% per wheel notch, as the photo's zoom; capped, as macOS wheel
    // acceleration can report several notches in one event. a plain wheel
    // scrolls
    const wheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !zoom.current) return;
      e.preventDefault();
      const delta = Math.max(-50, Math.min(50, e.deltaY));
      if (fixedGrid) takeAnchor(e.clientX, e.clientY);
      zoom.current(Math.exp(-delta * 0.006));
    };
    takeAnchor();
    root.addEventListener("wheel", wheel, { passive: false });
    return () => {
      root.removeEventListener("wheel", wheel);
    };
  }, [grid, libraryLayout, !!arranged]);
  // The resize anchor belongs to the current visit to the grid.
  const anchorGrid = useRef(grid);
  useLayoutEffect(() => {
    const root = strip.current;
    const entering = grid !== anchorGrid.current;
    anchorGrid.current = grid;
    if (entering) anchor.current = null;
    if (!root || !grid || entering || !fixedGrid) return;
    if (!anchor.current) takeAnchor();
    const a = anchor.current;
    if (!a) return;
    const fixed = geometry(root), top = cellStart(fixed, a.index) - a.offset;
    const next = filmWindow(fixed, count, top, root.clientHeight, 3);
    // the new rows can need more height than the old spacers give: lay them out before the scroll, which would stop short
    if (!sameWindow(winRef.current, next)) { settle.current = top; setWin(next); return; }
    root.scrollTop = top;
    a.set = root.scrollTop;
    measure.current();
  }, [gridSize, grid, fixedGrid, timeline]);
  const settle = useRef<number | null>(null);
  useLayoutEffect(() => {
    const root = strip.current, top = settle.current;
    settle.current = null;
    if (!root || top === null) return;
    root.scrollTop = top;
    if (anchor.current) anchor.current.set = root.scrollTop;
    measure.current();
  }, [win]);
  // persistent IntersectionObserver across scroll windows: only newly mounted
  // cells are observed and removed cells unobserved, avoiding churn that
  // previously hid and re-requested every visible thumbnail on each scroll step
  const justifiedRef = useRef(justified);
  justifiedRef.current = justified;
  const arrangedRef = useRef(arranged);
  arrangedRef.current = arranged;
  const thumbObserver = useRef<{
    seen: IntersectionObserver;
    observed: Set<Element>;
    visible: Map<Element, number | string>;
  } | null>(null);
  useEffect(() => {
    const root = strip.current;
    if (!root || nothing) return;
    const observed = new Set<Element>();
    const visible = new Map<Element, number | string>();
    const idOf = (el: Element) => {
      const d = (el as HTMLElement).dataset;
      const imgid = d.imgid ?? d.cardPhoto;
      return imgid !== undefined ? Number(imgid) : d.known!;
    };
    const seen = new IntersectionObserver((entries) => {
      const ids = [...new Set(entries.filter((e) => e.isIntersecting).map((e) => idOf(e.target)))];
      for (const entry of entries) {
        if (entry.isIntersecting) visible.set(entry.target, idOf(entry.target));
        else visible.delete(entry.target);
      }
      const stillVisible = new Set(visible.values());
      const hidden = entries.filter((e) => !e.isIntersecting).map((e) => idOf(e.target)).filter((id) => !stillVisible.has(id));
      if (ids.length) loader.show(ids, true);
      if (hidden.length) loader.show(hidden, false);
      const j = justifiedRef.current;
      if (j && !arrangedRef.current) {
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.justifiedIndex);
          const imgid = idOf(entry.target);
          if (entry.isIntersecting && typeof imgid === "number" && Number.isInteger(index)) {
            loader.requestDisplaySize(imgid, Math.max(j.photoWidth[index], j.photoHeight[index]) * window.devicePixelRatio);
          }
        }
      }
      if (ids.length) loader.request(ids, true);
    }, { root });
    thumbObserver.current = { seen, observed, visible };
    return () => {
      seen.disconnect();
      if (visible.size) loader.show([...new Set(visible.values())], false);
      observed.clear();
      visible.clear();
      thumbObserver.current = null;
    };
  }, [loader, nothing]);
  useEffect(() => {
    const root = strip.current;
    const obs = thumbObserver.current;
    if (!root || !obs) return;
    const currentEls = new Set<Element>();
    root.querySelectorAll<HTMLElement>(".thumb[data-imgid], .thumb[data-known], [data-card-photo]").forEach((el) => {
      if (el.dataset.mediaKind !== "video" || Number(el.dataset.imgid) < 0) currentEls.add(el);
    });
    const removedIds: (number | string)[] = [];
    for (const el of obs.observed) {
      if (!currentEls.has(el)) {
        obs.seen.unobserve(el);
        obs.observed.delete(el);
        const visId = obs.visible.get(el);
        if (visId !== undefined) {
          obs.visible.delete(el);
          removedIds.push(visId);
        }
      }
    }
    if (removedIds.length) {
      const stillVisible = new Set(obs.visible.values());
      const hidden = [...new Set(removedIds)].filter((id) => !stillVisible.has(id));
      if (hidden.length) loader.show(hidden, false);
    }
    for (const el of currentEls) {
      if (!obs.observed.has(el)) {
        obs.observed.add(el);
        obs.seen.observe(el);
      }
    }
  }, [images, loader, grid, justified, win.first, win.last, bandRows, nothing]);
  // the cells are memoized, and call through this, so a folder's next
  // batch or a new selection redraws only the cells that changed
  const on = useRef({ onPick, onDouble, onMenu, onMeta, onMark, onPress, onToggleStack, hoverVideo });
  on.current = { onPick, onDouble, onMenu, onMeta, onMark, onPress, onToggleStack, hoverVideo };
  const openKnown = useRef(onOpenKnown);
  openKnown.current = onOpenKnown;
  const place = useRef<(root: HTMLElement) => GridPlace>(null!);
  const tileStyles = useMemo(() => new Map<number, React.CSSProperties>(), [justified]);
  // an empty grid still covers the photo, and says why it is empty
  if (nothing) {
    if (arranged) return <div className="filmstrip grid empty" onContextMenu={onBackMenu}>
      <div className="grid-empty">{empty}{arranged.onShowAll && <> <button type="button" className="cg-showall" onClick={arranged.onShowAll}>{t("cull.group.showAll")}</button></>}</div></div>;
    return grid ? <div className="filmstrip grid empty" onContextMenu={onBackMenu}><div className="grid-empty">{empty}</div></div>
      : null;
  }
  const toggleBand = (key: string, alt?: boolean) => {
    toggledSection.current = group.geo && dockedRows(group.geo.rows).some((n) => group.geo!.rows[n].key === key) ? key : null;
    arranged?.onToggle(key, alt);
  };
  const tile = (index: number): React.CSSProperties => {
    if (!justified || index >= justified.ids.length) return cell;
    let cached = tileStyles.get(index);
    if (!cached) {
      cached = {
        position: "absolute",
        insetInlineStart: `calc(var(--justified-padding) + ${justified.x[index]}px)`,
        top: `calc(var(--justified-padding) + ${justified.y[index]}px)`,
        width: justified.photoWidth[index],
        height: justified.rowHeights[justified.rowByIndex[index]],
      };
      tileStyles.set(index, cached);
    }
    return cached;
  };
  const timed = timeline && grid && !arranged;
  place.current = (root) => justified ? justifiedPlace(justified, padding(root)) : fixedPlace(geometry(root), count);
  const cellCount = arranged ? (justified?.ids.length ?? 0) : count;
  const first = Math.min(win.first, cellCount);
  const last = Math.min(win.last, cellCount);
  // Cards have their own previews; only the drawer and singles use FilmCells.
  const drawn = arranged && justified && arrangedEntries
    ? justified.ids.slice(first, last).map((id) => arrangedEntries.get(Number(id))!)
    : arranged ? [] : images.slice(first, last);
  return (<>
    <div className={`filmstrip${grid ? " grid" : ""}${justified && !arranged ? " justified" : ""}${arranged ? " arranged" : ""}${timed ? " timed" : ""}`} ref={strip}
         {...(arranged ? { role: "region", "aria-label": t("cull.group.region") } : {})}
         style={grid ? { "--grid-column": `${gridColumn}px` } as React.CSSProperties : { height }}
         onContextMenu={onBackMenu}
         onPointerDown={arranged ? startMarquee : undefined}
         onScrollCapture={() => hoverVideo(null)}
         onWheel={(e) => { if (strip.current && !grid) strip.current.scrollLeft += e.deltaY + e.deltaX; }}>
      {justified && <div aria-hidden="true" style={{ height: justified.contentHeight }} />}
      {arranged && group.geo && <GroupBands geo={group.geo} range={bandRows} on={{ ...arranged, onToggle: toggleBand }} selected={selection} go={leaveBand}
        renderCardThumb={(id) => <span className="cg-card-photo" data-card-photo={id}><ThumbCanvas loader={loader} imgid={id} /></span>} />}
      {arranged && <div className="sr-only" role="status" aria-live="polite">{arranged.announce}</div>}
      {marquee && <div className="cg-marquee" aria-hidden="true" style={{ left: marquee.x0, top: marquee.y0, width: marquee.x1 - marquee.x0, height: marquee.y1 - marquee.y0 }} />}
      {!justified && win.before > 0 && <div className="film-spacer" style={grid ? { height: win.before } : { width: win.before }} />}
      {drawn.map((i, offset) => !("imgid" in i)
        ? <KnownCell key={`k${knownKey(i)}`} entry={i} loader={loader} cell={tile(first + offset)} open={openKnown} doubleOpens={grid}
                     offline={isOffline(i.path, source)} />
        : (
        (() => {
          const stack = stackBadges.get(i.imgid);
          const types = stack ? stack.types : (i.filename.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase();
          return (
            <FilmCell key={i.imgid} entry={i} loader={loader} cell={tile(first + offset)} on={on}
                      hoverPreview={grid && hoveredVideo === i.imgid}
                      justifiedIndex={justified && !arranged ? first + offset : undefined} arranged={!!arranged}
                      stack={stack} types={types} grid={grid} compactMarks={(justified?.photoWidth[first + offset] ?? gridColumn) < 176} showCullReason={arranged?.compact}
                      markPartners={grid ? markPartners.get(i.imgid) : undefined}
                      active={i.imgid === current} selected={selection.size > 1 && selection.has(i.imgid)}
                      candidate={i.imgid === candidate} doubleOpens={grid || candidate !== null}
                      offline={isOffline(i.path, source)} />
          );
        })()
      ))}
      {!arranged && pending.slice(Math.max(0, first - images.length), Math.max(0, last - images.length))
        .map((p, offset) => <GhostCell key={p} path={p} cell={tile(Math.max(first, images.length) + offset)} />)}
      {!arranged && more && last === count && <div ref={end} className="thumb ghost more" style={tile(count - 1)} />}
      {!justified && win.after > 0 && <div className="film-spacer" style={grid ? { height: win.after } : { width: win.after }} />}
    </div>
    {timed && <GridTimeline images={images} scroller={strip} place={place} layout={justified ?? `${cellSize}|${count}`} />}
  </>);
}

// a photo whose drive is offline: listed from the local copy of the catalog,
// its original out of reach. the red of the drive heading's offline dot
function OfflineDot() {
  return <span className="thumb-offline" role="img" aria-label={t("library.filmstrip.offline")} title={t("library.filmstrip.offline")} />;
}

// an edited photo's mark, in its file type tag: altered, as darktable counts
// it, so its lighttable agrees
const EditedMark = () => <span className="thumb-edited" title={t("library.filmstrip.edited")}><EditedIcon /></span>;

// `dogEar` turns the bottom left corner over, as Lightroom marks a virtual
// copy: drawn on the thumbnail, which the cell fits, so it sits on the
// photo's own corner whatever its shape
export type CellHandlers = Pick<Parameters<typeof Filmstrip>[0], "onPick" | "onDouble" | "onMenu" | "onMeta" | "onMark" | "onPress" | "onToggleStack"> & { hoverVideo?: (id: number | null, tile?: HTMLDivElement) => void };

// one photo's filmstrip cell
export const FilmCell = memo(function FilmCell({ entry: i, loader, cell, on, stack, types, active, selected, candidate, doubleOpens, grid, compactMarks, markPartners, hoverPreview = false, offline = false, justifiedIndex, arranged = false, showCullReason = false }: {
  entry: ImageEntry; loader: ThumbLoader; cell: React.CSSProperties; on: React.RefObject<CellHandlers>;
  stack?: StackBadge; types: string; active: boolean; selected: boolean; candidate: boolean; doubleOpens: boolean;
  grid?: boolean; compactMarks?: boolean; markPartners?: ImageEntry[];
  offline?: boolean; hoverPreview?: boolean; justifiedIndex?: number;
  // drawn in a set's section (By set): the section names the set, so the badge does not, and a reject is dimmed
  arranged?: boolean;
  showCullReason?: boolean;
}) {
  const video = isVideo(i);
  const readOnly = isRemote(i) && !video;
  const gridMarks = grid && !readOnly;
  const footerPress = useRef(false);
  const clickGuard = useRef(new SecondaryClickGuard());
  // an Auto Cull under review: the verdict, in the tile's name and as a badge. The review is the Library's:
  // the editing filmstrip shows the photos as they are, not the cull's proposal
  const decision = useDecision(i.path, i.version);
  const cull = grid ? decision : undefined;
  const setNo = useSetNumber(cull?.group);
  const badge = cull && badgeOf(cull);
  const label = cull && badge ? `${i.filename}, ${t("cull.thumb.label", { verdict: t(`cull.verdict.${badge}`), reason: t(`cull.reason.${reasonOf(cull)}`) })}` : i.filename;
  const held = useHeld(i.imgid);
  // a photo of a run still measuring that is not measured yet: a quiet placeholder, no thumbnail asked for
  const waiting = useWaiting(i.imgid);
  const openSet = useOpenSet();
  const yours = arranged && !!cull?.edited;
  const base = arranged && cull && badge === "best" && cull.group !== null ? `${t("cull.group.bestOf", { n: setNo })}, ${label}` : label;
  const name = `${base}${yours ? `, ${t("cull.edit.changedByYou")}` : ""}${arranged && held ? `, ${t("cull.tray.held")}` : ""}`;
  return (
    <div className={`thumb${active ? " active" : ""}${i.rejected ? " rejected" : ""}`
                    + `${i.rating || i.rejected ? " rated" : ""}${selected ? " selected" : ""}`
                    + `${candidate ? " candidate" : ""}${arranged && badge === "best" ? " cull-best" : ""}${arranged && badge === "reject" ? " cull-dim" : ""}${arranged && held ? " held" : ""}${waiting ? " cg-waiting" : ""}${selected ? " multi" : ""}${arranged && openSet && cull?.group === openSet ? ` ring-${badge === "best" ? "best" : badge}` : ""}`
                    + `${stack ? (stack.expanded ? ` stack-expanded stack-${stack.position}` : " stack-collapsed") : ""}`}
         style={cell}
         title={name} data-imgid={i.imgid} data-drop-set={arranged && cull ? (cull.group ?? "single") : undefined} data-justified-index={justifiedIndex} data-media-kind={video ? "video" : undefined}
         onPointerEnter={grid && video && !offline ? (e) => {
           if (e.pointerType === "mouse" && !e.buttons) on.current?.hoverVideo?.(i.imgid, e.currentTarget);
         } : undefined}
         onPointerLeave={grid && video ? () => on.current?.hoverVideo?.(null) : undefined}
         data-stack-count={stack && !stack.expanded ? (stack.count >= 3 ? "3" : "2") : undefined}
         onPointerDownCapture={(e) => {
           // A release outside a control can retarget the resulting click to the tile.
           footerPress.current = !!(e.target as Element).closest(".thumb-foot, .photo-mark-menu");
         }}
         onClick={(e) => {
           if ((footerPress.current && e.detail > 0) || clickGuard.current.click(e.detail)) return;
           on.current!.onPick(i, e);
         }}
         onPointerDown={(e) => {
           if (video && e.button !== 0) on.current?.hoverVideo?.(null);
           if (clickGuard.current.pointerDown(e.button)) return;
           if (!video && !(e.target as Element).closest(".thumb-foot, .thumb-stack-toggle, .photo-mark-menu")) on.current!.onPress?.(i, e);
         }}
         onDoubleClick={() => { if (doubleOpens && !footerPress.current) on.current!.onDouble(i); }}
         onContextMenu={(e) => { clickGuard.current.contextMenu(e.button); e.stopPropagation(); on.current!.onMenu(e, i.imgid); }}>
      <div className="thumb-head">
        <span className="thumb-name">{i.filename.replace(/\.[^.]+$/, "")}</span>
        {stack ? (
          <button type="button" className={`thumb-type thumb-stack-toggle${i.edited ? " edited" : ""}`}
                  aria-expanded={stack.expanded}
                  title={stack.expanded ? t("library.filmstrip.collapseStack") : t("library.filmstrip.expandStack", { types: stack.types })}
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); on.current!.onToggleStack?.(stack); }}>
            {i.edited && <EditedMark />}{types}{copyName(i)}<span className="thumb-stack-chevron" aria-hidden="true">{stack.expanded ? "▾" : "▸"}</span>
          </button>
        ) : (
          <span className={`thumb-type${i.edited ? " edited" : ""}`}>{i.edited && <EditedMark />}{types}{copyName(i)}</span>
        )}
      </div>
      <div className="thumb-image">
        {video ? <VideoThumb entry={i} hover={hoverPreview} offline={offline}>
          <ThumbCanvas loader={loader} imgid={i.imgid} />
        </VideoThumb> : <ThumbCanvas loader={loader} imgid={i.imgid} dogEar={!!i.copy} />}
        {offline && <OfflineDot />}
        {cull && badge && <span className={`cull-badge ${badge}`} aria-hidden="true">
          <span>{{ best: "★", keep: "✓", reject: "✕" }[badge]}</span>
          <span className="cull-word"> {showCullReason && badge === "reject" ? t(`cull.reason.${reasonOf(cull)}`) : t(`cull.badge.${badge}`)}{!arranged && cull.group !== null && ` · ${t("cull.badge.set", { n: setNo })}`}</span></span>}
        {yours && <span className="cg-you" aria-hidden="true" title={t("cull.edit.yoursTitle")}>{t("cull.edit.yours")}</span>}
      </div>
      {/* rated without opening the photo, as Lightroom's filmstrip does;
          an Immich result shows Immich's rating, set only once opened */}
      <div className={`thumb-foot${readOnly ? " read-only" : ""}${gridMarks ? " grid-marks" : ""}`}
           onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {gridMarks ? <ThumbnailMarks compact={!!compactMarks} summary={summarizeMarks([i, ...(markPartners ?? [])])}
          onMark={(mark) => on.current!.onMark(i, mark)} /> : <>
        {!readOnly && <button className={`thumb-reject${i.rejected ? " on" : ""}`} title={t("library.filmstrip.reject")}
                onClick={() => on.current!.onMeta(i, { rejected: !i.rejected })}>✕</button>}
        <span className="thumb-stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} className={!i.rejected && i.rating >= n ? "on" : ""}
                    title={readOnly ? t("library.filmstrip.immichRating") : t("library.filmstrip.stars", { count: n })}
                    disabled={readOnly}
                    onClick={() => on.current!.onMeta(i, starMeta(i, n))}>★</button>
          ))}
        </span>
        <span className="labels">
          {LABEL_COLORS.map((c, k) => (i.labels & (1 << k)
            ? <span key={k} className="dot" style={{ background: c }} /> : null))}
        </span>
        </>}
        {/* grid only (styles.css): the culling lightbox on this photo */}
        {grid && <button className="thumb-cull" title={t("library.filmstrip.culling")}
                onClick={() => window.dispatchEvent(new CustomEvent("grid-culling-open", { detail: { imgid: i.imgid } }))}><CullingIcon /></button>}
      </div>
    </div>
  );
});

// a photo known from the folder's last read, not yet read by this one: as
// it was then, and read-only until it is read, when a FilmCell takes its place
export const KnownCell = memo(function KnownCell({ entry: i, loader, cell, open, doubleOpens, offline = false }: {
  entry: Known; loader: ThumbLoader; cell: React.CSSProperties; offline?: boolean;
  open: React.RefObject<(k: Known, double: boolean) => void>; doubleOpens: boolean;
}) {
  return (
    <div className={`thumb known${i.rejected ? " rejected" : ""}${i.rating || i.rejected ? " rated" : ""}`} style={cell}
         title={i.filename} data-known={knownKey(i)} data-media-kind={isVideo(i) ? "video" : undefined} onClick={() => { if (!doubleOpens) open.current!(i, false); }}
         onDoubleClick={() => { if (doubleOpens) open.current!(i, true); }}>
      <div className="thumb-head">
        <span className="thumb-name">{i.filename.replace(/\.[^.]+$/, "")}</span>
        <span className={`thumb-type${i.edited ? " edited" : ""}`}>{i.edited && <EditedMark />}{(i.filename.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase()}{copyName(i)}</span>
      </div>
      <div className="thumb-image">{isVideo(i) ? <VideoBadge /> : <ThumbCanvas loader={loader} imgid={knownKey(i)} dogEar={!!i.copy} />}{offline && <OfflineDot />}</div>
      <div className="thumb-foot read-only">
        {i.rejected && <button className="thumb-reject on" disabled>✕</button>}
        <span className="thumb-stars">
          {[1, 2, 3, 4, 5].map((n) => <button key={n} className={!i.rejected && i.rating >= n ? "on" : ""} disabled>★</button>)}
        </span>
        <span className="labels">
          {LABEL_COLORS.map((c, k) => (i.labels & (1 << k)
            ? <span key={k} className="dot" style={{ background: c }} /> : null))}
        </span>
      </div>
    </div>
  );
});

// a file not yet read, shown as an empty cell
export const GhostCell = memo(function GhostCell({ path, cell }: { path: string; cell: React.CSSProperties }) {
  const name = baseName(path);
  return (
    <div className="thumb ghost" style={cell} title={name}>
      <div className="thumb-head">
        <span className="thumb-name">{name.replace(/\.[^.]+$/, "")}</span>
        <span className="thumb-type">{(name.match(/\.([^.]+)$/)?.[1] ?? "").toUpperCase()}</span>
      </div>
      <div className="thumb-image"><ThumbCanvas /></div>
      <div className="thumb-foot" />
    </div>
  );
});

// the folder's thumbnails loading, redrawn a few times a second rather
// than for each one
export function ThumbProgress({ loader }: { loader: ThumbLoader }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    let timer = 0;
    const off = loader.watchProgress(() => {
      if (!timer) timer = window.setTimeout(() => { timer = 0; setTick((n) => n + 1); }, 250);
    });
    return () => { off(); window.clearTimeout(timer); };
  }, [loader]);
  const progress = loader.progress();
  // held while a photo is edited: the rest of the folder is not loading
  return progress.done < progress.total && !loader.holding ? <ActivityBar what={t("library.filmstrip.loading")} done={progress.done} total={progress.total} /> : null;
}

// the image's thumbnail as the loader has it, redrawn when that changes
// a print cell's photo: the engine's thumbnail at the size the cell shows it
// (the filmstrip's is 240 pixels, soft in a big cell), soft proofed when the
// proof is on. it lasts as long as the cell, so it is not kept in the loader
export function CellCanvas({ loader, imgid, proof, proofKey, pixels }:
                    { loader?: ThumbLoader; imgid: number; proof: boolean; proofKey: string; pixels: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  // the engine could not make it: the library's thumbnail stands in, unproofed
  const [failed, setFailed] = useState(false);
  // the cached sizes are steps; asking in steps keeps a resize from refetching
  const size = Math.min(1440, Math.max(256, Math.ceil(pixels / 128) * 128));
  useEffect(() => {
    let stale = false;
    fetchThumb(imgid, size, undefined, proof).then((bitmap) => {
      const c = ref.current;
      if (stale || !c) return;
      c.width = bitmap.width;
      c.height = bitmap.height;
      c.getContext("2d", { willReadFrequently: true })!.drawImage(bitmap, 0, 0);
      setReady(true);
      setFailed(false);
    }).catch((e) => { if (!stale) { console.error(`print cell thumbnail ${imgid}: ${e}`); setFailed(true); } });
    return () => { stale = true; };
  }, [imgid, size, proofKey]);
  return <>
    <canvas ref={ref} style={ready ? undefined : { display: "none" }} />
    {!ready && <ThumbCanvas loader={failed ? loader : undefined} imgid={failed ? imgid : undefined} />}
  </>;
}

export function ThumbCanvas({ loader, imgid, dogEar = false }: { loader?: ThumbLoader; imgid?: number | string; dogEar?: boolean }) {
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

// a virtual copy's name after its file's, as Lightroom's "Copy 1"
// the info over the photo, as Lightroom's I cycles it: 0 the file (its
// folder, capture time and size), 1 the exposure and lens, 2 none
export const INFO_MODE_KEY = "immage.infoMode";
export function loadInfoMode(): number {
  try { const v = Number(settings.get(INFO_MODE_KEY)); return v >= 0 && v <= 2 ? v : 0; } catch { return 0; }
}
export function InfoOverlay({ mode, name, dir, entry }: { mode: number; name: string; dir: string; entry: ImageEntry | null }) {
  const e = entry?.exif;
  const lines = mode === 0
    ? [dir, e?.datetime ? captureDate(e.datetime) : "",
       entry && entry.width > 0 && entry.height > 0 ? `${entry.width} × ${entry.height}` : ""]
    : [[shutter(e?.exposure ?? 0),
        e && known(e.aperture) && e.aperture > 0 ? `ƒ / ${e.aperture.toFixed(1)}` : "",
        e && known(e.iso) && e.iso > 0 ? `ISO ${Math.round(e.iso)}` : ""]
         .filter(Boolean).join(", ").replace(/^(.*sec), (ƒ)/, "$1 at $2"),
       [e && known(e.focal_length) && e.focal_length > 0 ? `${+e.focal_length.toFixed(0)} mm` : "",
        e?.lens ? `(${e.lens})` : ""].filter(Boolean).join(" ")];
  return (
    <div className="info-overlay">
      <div className="info-name">{name}</div>
      {lines.filter(Boolean).map((l, k) => <div key={k}>{l}</div>)}
    </div>
  );
}

export const copyName = (i: Known | null | undefined) => (i?.copy ? ` · Copy ${i.version}` : "");
