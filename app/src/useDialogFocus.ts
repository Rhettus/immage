// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Shared modal dialog accessibility hook: traps Tab focus inside the dialog,
// focuses the dialog on mount if nothing inside it has focus, restores focus
// to the trigger on unmount, and optionally closes on Escape when topmost.
import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function visibleFocusable(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[hidden]")) return false;
    return el.offsetParent !== null || getComputedStyle(el).position === "fixed";
  });
}

function isTopmostModal(el: HTMLElement): boolean {
  const backdrop = el.closest(".modal-backdrop");
  if (!backdrop) return true;
  const all = document.querySelectorAll(".modal-backdrop");
  return all.length === 0 || all[all.length - 1] === backdrop;
}

export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(
  onClose?: () => void,
  active = true,
): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = ref.current;
    if (node && !node.contains(document.activeElement)) {
      const first = visibleFocusable(node)[0];
      if (first) first.focus();
      else {
        if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "-1");
        node.focus();
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const el = ref.current;
      if (!el || !isTopmostModal(el)) return;
      const items = visibleFocusable(el);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const current = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!current || !el.contains(current) || current === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (!current || !el.contains(current) || current === last) {
        e.preventDefault();
        first.focus();
      }
    };

    // Handle Escape in the bubble phase so inner tooltips, popovers and inputs
    // (including document-capture handlers like PrefHelp) can dismiss on Escape
    // without closing the dialog.
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !closeRef.current) return;
      const el = ref.current;
      if (!el || !isTopmostModal(el)) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keydown", onEscape);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", onEscape);
      if (prev && prev.isConnected) prev.focus();
    };
  }, [active]);

  return ref;
}
