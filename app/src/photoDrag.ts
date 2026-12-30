// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a thumbnail dragged onto a folder of the Folders panel, to move the photos
// there (⌥/Alt held at the drop copies them). drawn with pointer events, not
// HTML drag and drop: the window's own file drop (App.tsx, onDragDropEvent)
// takes HTML drags on WebKitGTK and Windows. a folder row takes a drop by
// its data-folder-path; one marked data-folder-refuse does not
import { useEffect, useState } from "react";
import { commands } from "./commands";
import { formatNumber } from "./i18n";
import { parentDir, within } from "./paths";

export type PhotoDrag = {
  count: number;
  folder: string | null;
  over: string | null;      // the folder under the pointer, when it takes the drop
  mapOver: boolean;         // the map under the pointer, when it takes the drop
  mapActive: boolean;       // this drag belongs to the map, not a folder or set
  rest: string | null;      // the folder under the pointer, taking the drop or not
  copy: boolean;
  from: string[];           // the dragged photos' folders
  spring: string | null;    // the review's folded section under the pointer, about to open
};

let drag: PhotoDrag | null = null;
const listeners = new Set<() => void>();
const set = (d: PhotoDrag | null) => {
  drag = d;
  listeners.forEach((l) => l());
};

export function usePhotoDrag(): PhotoDrag | null {
  const [shown, setShown] = useState(drag);
  useEffect(() => {
    const l = () => setShown(drag);
    listeners.add(l);
    l();
    return () => { listeners.delete(l); };
  }, []);
  return shown;
}

// how far the pointer goes before a press is a drag, CSS pixels
export const SLOP = 6;

// a drag held over a folded section of the review opens it, so a set inside can take the drop. The grid (Filmstrip.tsx)
// opens it, and puts the folds and the scroll back when the drag ends, however it ends
export const SPRING_MS = 500;
export type Springs = { begin: () => void; open: (section: string) => void; end: () => void };
let springs: Springs | null = null;
export function listenSprings(s: Springs): () => void {
  springs = s;
  return () => { if (springs === s) springs = null; };
}

export type DragStart = {
  // photos dragged in a cull's By-set review drop on a set: a header, its tiles or its rejects (`data-drop-set`),
  // else on a folder as ever; `zone` is called with the zone's value
  zone?: (value: string) => void;
  // sets dragged in the review (CullGroups.tsx): only its zones take them, each asked by `accepts` for the zone it
  // stands for (null: none), and the ghost says `name`
  sets?: { accepts: (value: string) => string | null; name: () => string };
  // a map takes the drag itself, rather than a folder or set
  map?: { over(x: number, y: number): boolean; drop(x: number, y: number): void };
  folder?: { path: string; name: string };
  count: () => number;          // asked when the drag begins: the photos it takes
  from: () => string[];
  paths?: () => string[];       // the photos' files: leaving the window drags them to another application
  drop: (folder: string, copy: boolean) => void;
};

// the files being dragged out of the window to another application, so the
// window's own file drop (App.tsx) can ignore them coming back. cleared when
// the system drag ends ("drag-out-done"), when it fails to start, or after a
// minute if neither is heard
const outgoing = new Set<string>();
export const draggingOut = (paths: string[]) => paths.length > 0 && paths.every((p) => outgoing.has(p));
export const finishDragOut = () => outgoing.clear();

// Windows' shell looks at the files while it takes them, on the thread that
// draws the window: one on a share that stopped answering would hold it. So
// the folders are asked first, and a drag they do not answer at once for is
// dropped, as the button is long released by then
const ASK_MS = 1000;
export async function startDragOut(paths: string[], windows = /Windows/.test(navigator.userAgent)): Promise<void> {
  if (windows) {
    const one = [...new Map(paths.map((p) => [parentDir(p), p])).values()];
    const there = await Promise.race([
      Promise.all(one.map((p) => commands.pathKind(p))).then((kinds) => kinds.every(Boolean)),
      new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), ASK_MS); }),
    ]);
    if (!there) throw new Error("the photos' folder is not answering");
  }
  await commands.dragOut(paths);
}

// from a cell's pointer down: becomes a drag once the pointer has moved, and
// swallows the click that would otherwise follow its release
export function pressPhoto(e: React.PointerEvent<HTMLElement>, start: DragStart) {
  if (e.button !== 0 || e.pointerType === "touch") return;
  const cell = e.currentTarget;
  const x0 = e.clientX, y0 = e.clientY;
  let ghost: HTMLDivElement | null = null;
  let copy = e.altKey;
  const rowAt = (x: number, y: number) =>
    document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-folder-path]") ?? null;
  // a set of the review under the pointer: "set:" and its value, so it never reads as a folder
  const zoneAt = (x: number, y: number) => {
    const value = start.zone ? document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-set]")?.dataset.dropSet : undefined;
    const zone = value && start.sets ? start.sets.accepts(value) : value;
    return zone ? `set:${zone}` : null;
  };
  // the folded section whose heading is under the pointer. One that takes the drop itself (No look-alikes) does not open:
  // the grid would move and take the target away
  const foldedAt = (x: number, y: number) =>
    start.zone ? document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-folded]") ?? null : null;
  let spring: { key: string; timer: number } | null = null;
  // where the pointer was when a section opened under it: a release before it moves again would drop on whatever set
  // the grid brought there
  let opened: { x: number; y: number } | null = null;
  const at = { x: x0, y: y0 };
  const springOn = (key: string | null) => {
    if (spring?.key === (key ?? undefined)) return;
    if (spring) clearTimeout(spring.timer);
    spring = key === null ? null : { key, timer: window.setTimeout(() => {
      spring = null;
      opened = { ...at };
      springs?.open(key);
      if (drag) set({ ...drag, over: null, spring: null });
    }, SPRING_MS) };
  };
  const target = (x: number, y: number) => {
    if (start.map) return null;
    if (opened) {
      if (Math.hypot(x - opened.x, y - opened.y) < SLOP) return null;
      opened = null;
    }
    const zone = zoneAt(x, y);
    if (zone || start.sets) return zone;
    const row = rowAt(x, y);
    const path = row?.dataset.folderPath;
    if (!row || !path || row.dataset.folderRefuse) return null;
    const from = start.folder?.path;
    if (from && (within(path, from) || parentDir(from) === path)) return null;
    return path;
  };
  const begin = () => {
    const count = start.count();
    if (!count) return false;
    ghost = document.createElement("div");
    ghost.className = "photo-drag";
    const src = start.folder ? cell.querySelector("svg:not(.twisty svg)") : cell.querySelector("canvas");
    if (start.folder && src) ghost.appendChild(src.cloneNode(true));
    if (src instanceof HTMLCanvasElement && src.width && src.height) {
      const k = Math.min(1, 96 / Math.max(src.width, src.height));
      const c = document.createElement("canvas");
      c.width = Math.round(src.width * k);
      c.height = Math.round(src.height * k);
      c.getContext("2d")?.drawImage(src, 0, 0, c.width, c.height);
      ghost.appendChild(c);
    }
    const badge = document.createElement("span");
    badge.className = "count";
    badge.textContent = start.sets?.name() ?? start.folder?.name ?? formatNumber(count);
    ghost.appendChild(badge);
    document.body.appendChild(ghost);
    if (start.zone && !start.map) springs?.begin();
    document.body.classList.add("dragging-photos");
    set({ count, folder: start.folder?.path ?? null, over: null, mapOver: false, mapActive: !!start.map, rest: null, copy, from: start.from(), spring: null });
    return true;
  };
  // a drag over the review's grid scrolls it when the pointer is near its top or bottom edge, so a set far from the photo can be
  // reached. The edges are inside the section headings docked there; a folded heading holds the grid still, to be dropped on or opened
  let scroll: number | null = null, edge = 0;
  const autoscroll = (y: number, folded: boolean) => {
    const box = start.zone ? document.querySelector<HTMLElement>(".filmstrip.arranged") : null;
    if (!box) return;
    let { top, bottom } = box.getBoundingClientRect();
    const heads = [...box.querySelectorAll(".cg-section")].map((h) => h.getBoundingClientRect());
    for (const h of heads) if (h.top <= top + 2) top = Math.max(top, h.bottom);
    for (const h of heads.reverse()) if (h.bottom >= bottom - 2 && h.top > top) bottom = Math.min(bottom, h.top);
    edge = folded ? 0 : y < top + 70 ? -Math.min(30, (top + 70 - y) / 2) : y > bottom - 70 ? Math.min(30, (y - (bottom - 70)) / 2) : 0;
    if (edge && scroll === null) scroll = window.setInterval(() => { box.scrollTop += edge; }, 30);
    if (!edge && scroll !== null) { clearInterval(scroll); scroll = null; }
  };
  const place = (ev: PointerEvent) => {
    const folded = start.map ? null : foldedAt(ev.clientX, ev.clientY);
    if (!start.map) autoscroll(ev.clientY, !!folded);
    const waits = folded && !folded.dataset.dropSet ? folded.dataset.folded! : null;
    at.x = ev.clientX; at.y = ev.clientY;
    springOn(waits);
    copy = ev.altKey;
    ghost!.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
    ghost!.classList.toggle("copy", copy);
    const mapOver = start.map?.over(ev.clientX, ev.clientY) ?? false;
    const over = target(ev.clientX, ev.clientY);
    const rest = start.map ? null : start.sets ? null : start.folder ? over : rowAt(ev.clientX, ev.clientY)?.dataset.folderPath ?? null;
    if (drag && (drag.over !== over || drag.mapOver !== mapOver || drag.rest !== rest || drag.copy !== copy || drag.spring !== waits)) set({ ...drag, over, mapOver, rest, copy, spring: waits });
  };
  const end = () => {
    window.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerleave", leave, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("keyup", key, true);
    window.removeEventListener("blur", cancel);
    if (scroll !== null) { clearInterval(scroll); scroll = null; }
    if (spring) clearTimeout(spring.timer);
    if (ghost && !start.map) springs?.end();
    ghost?.remove();
    document.body.classList.remove("dragging-photos");
    if (ghost) {
      // the release's click lands on whatever is under it: not a pick
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    }
    set(null);
  };
  // the pointer has left the window: a folder drag goes to the system, once;
  // a map drag cancels instead, since there is no system drop target
  let handedOff = false;
  const handOff = () => {
    if (start.map) { end(); return; }
    if (handedOff || !ghost || !start.paths) return;
    const paths = start.paths();
    if (!paths.length) return;
    handedOff = true;
    end();
    paths.forEach((p) => outgoing.add(p));
    window.setTimeout(() => { if (outgoing.size) finishDragOut(); }, 60000);
    startDragOut(paths).catch(() => finishDragOut());
  };
  const outside = (ev: PointerEvent) =>
    ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= window.innerWidth || ev.clientY >= window.innerHeight;
  const leave = (ev: PointerEvent) => { if (ev.relatedTarget === null && ev.pointerId === e.pointerId) handOff(); };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < SLOP) return;
      if (!begin()) { end(); return; }
    }
    if (outside(ev)) { handOff(); return; }
    place(ev);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    const over = ghost && !start.map ? target(ev.clientX, ev.clientY) : null;
    const mapOver = ghost && start.map ? start.map.over(ev.clientX, ev.clientY) : false;
    const alt = ev.altKey;
    end();
    if (start.map) {
      if (mapOver) start.map.drop(ev.clientX, ev.clientY);
    } else if (over?.startsWith("set:") && start.zone) start.zone(over.slice(4));
    else if (over) start.drop(over, alt);
  };
  const cancel = () => end();
  const key = (ev: KeyboardEvent) => {
    if (ev.key === "Escape" && ev.type === "keydown" && ghost) { ev.stopPropagation(); ev.preventDefault(); end(); }
    else if (ev.key === "Alt" && ghost && drag) {
      ghost.classList.toggle("copy", ev.altKey);
      set({ ...drag, copy: ev.altKey });
    }
  };
  window.addEventListener("pointermove", move, true);
  document.addEventListener("pointerleave", leave, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
  window.addEventListener("keyup", key, true);
  window.addEventListener("blur", cancel);
}
