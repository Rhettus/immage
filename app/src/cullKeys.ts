// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The keys of reviewing an Auto Cull by set, as one pure function so a node test can run it: given a key
// event and where the keyboard is, which review action it is, or null when it is not ours. The page
// (useCullKeys.ts) consumes only the keys this returns an action for, so every other key reaches the app's
// own handlers untouched. Tab, plain Enter and the letters the app already uses (F, P, Y, I, L, G, W, O, H, S, J, M,
// R, Q, Z, A, D, T, the digits, Delete and Backspace) are never ours, nor is any Alt chord. K and X are the exception: in
// the By-set area they act on the cull's decision, as everywhere else they open keywords and reject.
// The table is BUILD-SPEC section 4; verify/cull-keys.test.mjs fails when the app grows a key that collides.

export type CullKey =
  | "keep" | "reject" | "best" | "flip" | "remove" | "moveMenu" | "newSet" | "split" | "mergeNext" | "mergePrev"
  | "compare" | "pickUp" | "drop" | "putBack" | "clearSelection" | "toggleSelect" | "extend"
  | "confirmNext" | "unreview" | "nextSet" | "prevSet" | "undoEdit" | "redoEdit" | "cheatSheet" | "frameMenu" | "ask";

export type KeyEvent = {
  key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean;
  repeat?: boolean; isComposing?: boolean;
};
export type KeyCtx = {
  mac: boolean;
  // the keyboard is inside the By-set area (the grid, the tray and selection bars)
  focus: boolean;
  // a field, menu, dialog or composition has the keyboard (`fieldKeeps` in keys.ts), or a modal is open
  typing: boolean;
  // an Apply or Undo is running: edits are off
  applying: boolean;
  // the plan has sets to review
  sets: boolean;
  tray: number;
  selected: number;
  // what the review's history allows, so Ctrl+Z falls through to the app's own undo when it does not
  canUndo: boolean;
  canRedo: boolean;
};

const PLAIN: Record<string, CullKey> = {
  // K and X are the app's own keywords and reject keys: in a review they decide the cull's proposal instead (keep; flip
  // between keep and reject), so the library's flag does not change. B is the only letter Auto Cull adds for deciding
  k: "keep", x: "flip", b: "best", e: "remove", v: "moveMenu", c: "compare", u: "mergeNext",
};

// the keys the page runs itself rather than leaving to a handler that already exists: the next and previous set and
// extending a selection by Shift and the arrows are the grid's (Filmstrip.tsx, App.tsx). Compare is ours too: App.tsx
// would otherwise take C for the editor's compare before the grid's own handler saw it
export const OWN: ReadonlySet<CullKey> = new Set<CullKey>([
  "keep", "reject", "best", "compare", "flip", "remove", "moveMenu", "newSet", "split", "mergeNext", "mergePrev", "pickUp", "drop", "putBack",
  "clearSelection", "toggleSelect", "confirmNext", "unreview", "undoEdit", "redoEdit", "cheatSheet", "frameMenu", "ask",
]);

// The letter a key stands for. On a layout whose letters are not Latin (Russian, Greek, Hebrew) `key` is the local
// letter, so B, E, N, U, V, X, K and C would never match: the physical key (`code`, KeyA) says which it is.
// A Latin key, or a symbol, is read as typed, so AZERTY and Dvorak keep their own letters
export function letterOf(e: Pick<KeyEvent, "key" | "code">): string {
  if (e.key.length === 1 && /^\p{L}$/u.test(e.key) && !/^[a-z]$/i.test(e.key)) {
    const code = /^Key([A-Z])$/.exec(e.code ?? "");
    if (code) return code[1].toLowerCase();
  }
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

// The set keys the culling lightbox runs on its photo while it is open over a review, as the grid does on its
// cursor: N splits before it, V moves it, U and Shift+U merge with the next and previous set, E removes it from
// its set, and / or Ctrl+K (Cmd+K) open More. K, X, B, [ and ] are the lightbox's own (GridCulling.tsx)
export function lightboxKey(e: Pick<KeyEvent, "key" | "code" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey"> & { repeat?: boolean }): CullKey | "more" | null {
  if (e.repeat || e.altKey) return null;
  if (e.ctrlKey || e.metaKey) return !e.shiftKey && e.code === "KeyK" ? "more" : null;
  if (e.key === "/") return "more";
  const k = letterOf(e);
  if (k === "u") return e.shiftKey ? "mergePrev" : "mergeNext";
  if (e.shiftKey) return null;
  return k === "n" ? "split" : k === "v" ? "moveMenu" : k === "e" ? "remove" : null;
}

// The digit a key stands for, by its physical key: on AZERTY the unshifted top row types symbols, so `key` is no
// guide. The numpad counts only when it types digits (NumLock on), else it is End, Home and the arrows
export function digitOf(e: Pick<KeyEvent, "key" | "code">): string | null {
  const top = /^Digit([0-9])$/.exec(e.code ?? "");
  if (top) return top[1];
  return /^Numpad[0-9]$/.test(e.code ?? "") && /^[0-9]$/.test(e.key) ? e.key : null;
}

export function cullKey(e: KeyEvent, c: KeyCtx): CullKey | null {
  if (!c.sets || !c.focus || c.typing || c.applying || e.isComposing || e.altKey) return null;
  const command = c.mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const k = letterOf(e);
  if (command) {
    if (e.shiftKey) {
      if (k === "z") return c.canRedo ? "redoEdit" : null;
      if (k === "Enter") return "unreview";
      return null;
    }
    if (k === "x") return "pickUp";
    if (k === "k") return "ask";
    // upstream's Ctrl+V needs Shift or Alt (paste settings), so the plain chord is free for a drop
    if (k === "v") return c.tray > 0 ? "drop" : null;
    if (k === "Enter") return "confirmNext";
    if (k === "z") return c.canUndo ? "undoEdit" : null;
    if (k === "y") return c.canRedo ? "redoEdit" : null;
    return null;
  }
  if (e.metaKey || e.ctrlKey) return null;
  if (k === "?") return "cheatSheet";
  // the search over every operation (More)
  if (k === "/") return "ask";
  // the keyboard's context menu, as on any focused item
  if (k === "ContextMenu" || (k === "F10" && e.shiftKey)) return "frameMenu";
  if (e.shiftKey) {
    if (k === "u") return "mergePrev";
    if (k === "ArrowLeft" || k === "ArrowRight" || k === "ArrowUp" || k === "ArrowDown" || k === "Home" || k === "End") return "extend";
    return null;
  }
  if (k === "n") return c.selected >= 2 ? "newSet" : "split";
  if (k === " ") return "toggleSelect";
  if (k === "Escape") return c.tray > 0 ? "putBack" : c.selected >= 2 ? "clearSelection" : null;
  if (k === "]" || e.code === "BracketRight") return "nextSet";
  if (k === "[" || e.code === "BracketLeft") return "prevSet";
  return Object.hasOwn(PLAIN, k) ? PLAIN[k] : null;
}

// Left and Right step through the frames of the open set and stop at its ends (the grid's arrows would go on into the
// next set); Home and End go to its first and last frame. `ids` are the open set's photos in the order the grid
// draws them, `cursor` the photo the keyboard is on. null: not ours, the grid's own arrows move; otherwise the key is
// taken, and `to` is the photo to move to (null: stay where it is)
export function frameStep(e: Pick<KeyEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">, ids: readonly number[], cursor: number | null): { to: number | null } | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || cursor === null) return null;
  const at = ids.indexOf(cursor);
  if (at < 0) return null;
  if (e.key === "Home") return { to: ids[0] === cursor ? null : ids[0] };
  if (e.key === "End") return { to: ids[ids.length - 1] === cursor ? null : ids[ids.length - 1] };
  if (e.key === "ArrowLeft" && at === 0) return { to: null };
  if (e.key === "ArrowRight" && at === ids.length - 1) return { to: null };
  return null;
}

// Compare's keys: K keeps, X toggles reject and keep, B makes best; digits and arrows, 0 and Esc are the dialog's own
export function compareKey(e: Pick<KeyEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">): "keep" | "toggle" | "best" | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const k = letterOf(e);
  return k === "k" ? "keep" : k === "x" ? "toggle" : k === "b" ? "best" : null;
}

// the cheat sheet, one row per key: [keys as written on a Mac, locale key of its meaning]; the page
// writes them for the platform with keys() (keys.ts)
export type KeyRow = readonly [string, string];
export const KEY_SHEET: readonly (readonly [string, readonly KeyRow[]])[] = [
  ["cull.keys.move", [
    ["← →", "cull.keys.rowLeftRight"], ["Home End", "cull.keys.rowHomeEnd"], ["↑ ↓", "cull.keys.rowUpDown"],
    ["] [", "cull.keys.rowSkip"], ["C", "cull.keys.rowCompare"]]],
  ["cull.keys.decide", [
    ["K", "cull.keys.rowKeep"], ["X", "cull.keys.rowFlip"], ["B", "cull.keys.rowBest"]]],
  ["cull.keys.select", [
    ["Space", "cull.keys.rowSpace"], ["⇧← ⇧→", "cull.keys.rowExtend"], ["Esc", "cull.keys.rowEsc"]]],
  ["cull.keys.frames", [
    ["⌘X", "cull.keys.rowPick"], ["⌘V", "cull.keys.rowDrop"], ["V", "cull.keys.rowMove"], ["E", "cull.keys.rowRemove"],
    ["N", "cull.keys.rowNew"]]],
  ["cull.keys.sets", [
    ["⌘↩", "cull.keys.rowConfirm"], ["⇧⌘↩", "cull.keys.rowUnreview"], ["U", "cull.keys.rowUnite"], ["⇧U", "cull.keys.rowUnitePrev"]]],
  ["cull.keys.everywhere", [
    ["⌘Z", "cull.keys.rowUndo"], ["⇧⌘Z", "cull.keys.rowRedo"], ["/ ⌘K", "cull.keys.rowAsk"], ["?", "cull.keys.rowHelp"]]],
];
