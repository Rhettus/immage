// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Installs the review's keys (cullKeys.ts) while Auto Cull is reviewed by set. A capture listener on `window`,
// as the lightbox's Auto Cull block has, so a key it consumes never reaches App.tsx's handler; every other key
// is left alone. The keyboard is "in the By-set area" when focus is inside it (the grid, the tray and
// selection bars), or on the page itself after a press in the area: the grid's tiles are not focusable, so a
// click on a photo leaves focus on the body. A press on the review bar, or select all, keeps it there. A press anywhere
// else (a panel, the toolbar) ends that, except for the keys a bar under the grid shows (keyFor), and a field,
// menu, dialog or the lightbox keeps its keys.
import { useEffect } from "react";
import { cullKey, frameStep, OWN, type CullKey } from "./cullKeys";
import { reviewBridge, runKey, setMenuFrom } from "./cullEdits";
import { canRedoEdit, canUndoEdit, viewFor } from "./cullModel";
import { barShown, cullState, keywordUndoNext } from "./cullStore";
import { fieldKeeps, IS_MAC } from "./keys";

const AREA = "[data-cull-area]";
// the review bar gives the keyboard to the grid too: after a click on a chip, X must decide the cull and not set the
// library's reject flag. Its focused buttons keep the keys that work a button or a chip row
const BAR = ".cull-bar";
const HOLDS = `${AREA}, ${BAR}`;
const BAR_KEYS = /^(Arrow.*|Home|End|Enter|NumpadEnter|Space)$/;
// whether the keyboard belongs to the By-set area. It follows the user: a press or focus inside the area gives it
// to the area, a press or focus anywhere else takes it away. The focused element alone cannot say: a press on a
// tile or a menu item may leave the focus where it was (a button of the card, the toolbar, a dialog's opener),
// and a key must still reach the area then
let armed = true;

// a field, a menu, a dialog or the lightbox has the keyboard
const MODAL = ".modal-backdrop, .context-menu, [role='menu'], [role='dialog'], .culling-lightbox, [data-grid-keywords-dialog]";
const isField = (el: Element | null) => !!el && (el as HTMLElement).isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? "");

export const inArea = (): boolean => {
  const a = document.activeElement as HTMLElement | null;
  return !!a?.closest(HOLDS) || armed;
};
const typing = (e: KeyboardEvent): boolean => {
  const t = e.target as HTMLElement | null;
  return fieldKeeps(t, e.key) || !!t?.isContentEditable || !!t?.closest?.("select, [role='menu']") || !!document.querySelector(MODAL);
};

// whether the review takes this key now: another capture listener (the culling grid's K for keywords) yields to it
let active = 0;
export function reviewTakes(e: KeyboardEvent): boolean {
  if (!active) return false;
  const s = cullState();
  if (!s.plan) return false;
  const k = keyFor(e, contextOf(e));
  return !!k && OWN.has(k);
}
// what the bars under the grid (CullTray.tsx) write on their buttons. While one shows, its keys are the review's wherever the
// last press was: X beside "Reject" must not set the library's flag
const SELECTION_KEYS: ReadonlySet<CullKey> = new Set<CullKey>(["keep", "flip", "moveMenu", "newSet", "remove", "pickUp", "clearSelection"]);
const TRAY_KEYS: ReadonlySet<CullKey> = new Set<CullKey>(["drop", "putBack"]);
const keyFor = (e: KeyboardEvent, ctx: ReturnType<typeof contextOf>): CullKey | null => {
  if (ctx.focus) return cullKey(e, ctx);
  const bar = barShown(cullState()), shown = bar === "tray" ? TRAY_KEYS : bar ? SELECTION_KEYS : null;
  const k = shown && cullKey(e, { ...ctx, focus: true });
  return k && shown.has(k) ? k : null;
};
const contextOf = (e: KeyboardEvent) => {
  const s = cullState();
  return {
    mac: IS_MAC, focus: inArea(), typing: typing(e), applying: s.applying !== null,
    sets: !!s.plan && s.plan.sets.length > 0 && viewFor(s.view, s.plan) === "set",
    tray: s.tray.length, selected: s.picked.size ? 2 : s.sel.size, canUndo: canUndoEdit(s.history) || keywordUndoNext(s), canRedo: canRedoEdit(s.history),
  };
};

export function useCullKeys(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    ++active;
    // a hook that was off (another view, no plan) has no memory of where the keyboard was: start in the area, as the page loads
    armed = true;
    const press = (e: PointerEvent) => {
      // as for focus below: a click in a menu or dialog of the review leaves the keyboard where it was, so Undo works after it
      if ((e.target as Element | null)?.closest?.("[role='menu'], [role='dialog'], .modal-backdrop")) return;
      armed = !!(e.target as Element | null)?.closest?.(HOLDS);
      // a press in the area takes the focus from a control outside it (not from a field: that is being typed in)
      const a = document.activeElement as HTMLElement | null;
      if (armed && a && a !== document.body && !a.closest(HOLDS) && !isField(a)) a.blur();
    };
    // focus moving into a menu or dialog the review opened does not take the keyboard from the grid: it is handed back when they close
    const focus = (e: FocusEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.("[role='menu'], [role='dialog'], .modal-backdrop")) return;
      armed = !!t?.closest?.(HOLDS);
    };
    const on = (e: KeyboardEvent) => {
      const s = cullState();
      if (!s.plan) return;
      // a drag has the keyboard: its Escape cancels it (photoDrag.ts), and no key edits what is being dragged
      if (document.body.classList.contains("dragging-photos")) return;
      if (BAR_KEYS.test(e.code) && !e.ctrlKey && !e.metaKey && (e.target as Element | null)?.closest?.(BAR)) return;
      // selecting every photo gives the keyboard to the selection, wherever the last press was
      if (e.code === "KeyA" && (IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && !typing(e)) armed = true;
      const ctx = contextOf(e);
      // Left, Right, Home and End stay inside the open set
      const b = reviewBridge();
      const card = (e.target as Element | null)?.closest?.(".cg-card");
      if (ctx.focus && !ctx.typing && ctx.sets && !ctx.applying && !card && s.open !== null && b && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.code)) {
        const ids = b.displayed().filter((id) => b.decision(id)?.group === s.open);
        const step = frameStep(e, ids, b.cursor());
        if (step) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (step.to !== null) { b.select([step.to], step.to); window.dispatchEvent(new CustomEvent("cull-reveal", { detail: { imgid: step.to } })); }
          return;
        }
      }
      const k = keyFor(e, ctx);
      if (!k || !OWN.has(k)) return;
      // a focused button keeps its Space: it presses the button, it does not select a frame
      if (k === "toggleSelect" && (e.target as HTMLElement | null)?.closest?.("button, a, summary, [role='button']")) return;
      // a held key does nothing twice, and does not reach the app either
      if (e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      // on a set's card or header the context menu is the set's
      if (k === "frameMenu" && setMenuFrom(e.target as Element | null)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (runKey(k)) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("focusin", focus, true);
    window.addEventListener("keydown", on, true);
    return () => { --active; window.removeEventListener("pointerdown", press, true); window.removeEventListener("focusin", focus, true); window.removeEventListener("keydown", on, true); };
  }, [enabled]);
}
