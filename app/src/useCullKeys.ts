// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Installs the review's keys (cullKeys.ts) while Auto Cull is reviewed by set. A capture listener on `window`,
// as the lightbox's Auto Cull block has, so a key it consumes never reaches App.tsx's handler; every other key
// is left alone. The keyboard is "in the By-set area" when focus is inside it (the grid, its viewer, the tray and
// selection bars), or on the page itself after a press in the area: the grid's tiles are not focusable, so a
// click on a photo leaves focus on the body. A press anywhere else (a panel, the toolbar) ends that, and a field,
// menu, dialog or the lightbox keeps its keys.
import { useEffect } from "react";
import { cullKey, frameStep, OWN } from "./cullKeys";
import { reviewBridge, runKey } from "./cullEdits";
import { canRedoEdit, canUndoEdit, viewFor } from "./cullModel";
import { cullState } from "./cullStore";
import { fieldKeeps, IS_MAC } from "./keys";

const AREA = "[data-cull-area]";
// whether the keyboard belongs to the By-set area. It follows the user: a press or focus inside the area gives it
// to the area, a press or focus anywhere else takes it away. The focused element alone cannot say: a press on a
// tile or a viewer button may leave the focus where it was (a button of the card, the toolbar, a dialog's opener),
// and a key must still reach the area then
let armed = true;

// a field, a menu, a dialog or the lightbox has the keyboard
const MODAL = ".modal-backdrop, .cc-backdrop, .context-menu, [role='menu'], [role='dialog'], .culling-lightbox, [data-grid-keywords-dialog]";
const isField = (el: Element | null) => !!el && (el as HTMLElement).isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName ?? "");

export const inArea = (): boolean => {
  const a = document.activeElement as HTMLElement | null;
  return !!a?.closest(AREA) || armed;
};
const typing = (e: KeyboardEvent): boolean => {
  const t = e.target as HTMLElement | null;
  return fieldKeeps(t, e.key) || !!t?.isContentEditable || !!t?.closest?.("select, [role='menu']") || !!document.querySelector(MODAL);
};

export function useCullKeys(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    // a hook that was off (another view, no plan) has no memory of where the keyboard was: start in the area, as the page loads
    armed = true;
    const press = (e: PointerEvent) => {
      armed = !!(e.target as Element | null)?.closest?.(AREA);
      // a press in the area takes the focus from a control outside it (not from a field: that is being typed in)
      const a = document.activeElement as HTMLElement | null;
      if (armed && a && a !== document.body && !a.closest(AREA) && !isField(a)) a.blur();
    };
    // focus moving into a menu or dialog the review opened does not take the keyboard from the grid: it is handed back when they close
    const focus = (e: FocusEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.("[role='menu'], [role='dialog'], .modal-backdrop")) return;
      armed = !!t?.closest?.(AREA);
    };
    const on = (e: KeyboardEvent) => {
      const s = cullState();
      if (!s.plan) return;
      const ctx = {
        mac: IS_MAC, focus: inArea(), typing: typing(e), applying: s.applying !== null,
        sets: s.plan.sets.length > 0 && viewFor(s.view, s.plan) === "set",
        tray: s.tray.length, selected: s.sel.size, canUndo: canUndoEdit(s.history), canRedo: canRedoEdit(s.history),
      };
      // Left, Right, Home and End stay inside the open set
      const b = reviewBridge();
      if (ctx.focus && !ctx.typing && ctx.sets && !ctx.applying && s.open !== null && b && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key)) {
        const ids = b.displayed().filter((id) => b.decision(id)?.group === s.open);
        const step = frameStep(e, ids, b.cursor());
        if (step) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (step.to !== null) { b.select([step.to], step.to); window.dispatchEvent(new CustomEvent("cull-reveal", { detail: { imgid: step.to } })); }
          return;
        }
      }
      const k = cullKey(e, ctx);
      if (!k || !OWN.has(k)) return;
      // a focused button keeps its Space: it presses the button, it does not select a frame
      if (k === "toggleSelect" && (e.target as HTMLElement | null)?.closest?.("button, a, summary, [role='button']")) return;
      // a held key does nothing twice, and does not reach the app either
      if (e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (runKey(k)) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("focusin", focus, true);
    window.addEventListener("keydown", on, true);
    return () => { window.removeEventListener("pointerdown", press, true); window.removeEventListener("focusin", focus, true); window.removeEventListener("keydown", on, true); };
  }, [enabled]);
}
