// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// People's menu: a tile's (right-click or its ... button), a person page's and the view's own options. The app's
// .context-menu at a point, kept on screen; arrows move, Escape and a press elsewhere close it, and the focus goes back.
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { menuKeys } from "./cardMenu";
import { useDismiss } from "./MasksPanel";

export type MenuItem = "sep" | { note: string } | { label: string; run: () => void; hint?: string; danger?: boolean; disabled?: boolean };
export type MenuState = { x: number; y: number; items: MenuItem[]; options?: boolean };

export function PeopleMenu({ menu, label, onClose }: { menu: MenuState; label: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useDismiss(true, onClose, box, false);
  useLayoutEffect(() => {
    const el = box.current!, r = el.getBoundingClientRect(), gap = 8;
    el.style.left = `${Math.max(gap, Math.min(menu.x, window.innerWidth - r.width - gap))}px`;
    el.style.top = `${Math.max(gap, Math.min(menu.y, window.innerHeight - r.height - gap))}px`;
  }, [menu]);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = box.current;
    el?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    // before the app's own Escape, which would leave People
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close.current(); } };
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("keydown", esc, true);
      // only when nothing the menu opened has taken the focus
      const now = document.activeElement;
      if (!now || now === document.body || el?.contains(now)) prev?.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div ref={box} className="context-menu people-menu" role="menu" aria-label={label} onContextMenu={(e) => e.preventDefault()}
         onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Tab") { e.preventDefault(); onClose(); } else menuKeys(e); }}>
      {menu.items.map((x, i) => x === "sep" ? <div key={i} className="menu-sep" /> : "note" in x ? <p key={i} className="people-menu-note">{x.note}</p> : (
        <button key={i} type="button" role="menuitem" className={`hinted${x.danger ? " danger" : ""}`} disabled={x.disabled} onClick={() => { onClose(); x.run(); }}>
          <span className="name">{x.label}</span>{x.hint && <span className="hint">{x.hint}</span>}
        </button>
      ))}
    </div>, document.body);
}
