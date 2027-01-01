// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n";

// Preferences' building blocks: a titled card of settings, and a row with
// the setting's name and a short explanation on the left, its control on
// the right
export function PrefCard({ title, card, badges, current, children }: {
  title: string; card?: string; badges?: ReactNode; current?: boolean; children: ReactNode;
}) {
  return (
    <section className={current ? "pref-card plugin-card-current" : "pref-card"} data-pref-card={card}>
      {badges ? <div className="plugin-card-head"><h4>{title}</h4>{badges}</div> : <h4>{title}</h4>}
      {children}
    </section>
  );
}

// Portal help stays outside the scrolling pane and cannot be clipped by it.
export function PrefHelp({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  function close() { clearTimeout(timer.current); setPosition(null); }
  function show() {
    clearTimeout(timer.current);
    const r = button.current?.getBoundingClientRect();
    if (r) setPosition({ left: Math.max(8, Math.min(r.left, window.innerWidth - 336)), top: r.bottom + 6 });
  }
  function leave() {
    timer.current = setTimeout(() => {
      if (document.activeElement !== button.current) setPosition(null);
    }, 150);
  }
  useEffect(() => {
    if (!position) return;
    const r = tip.current?.getBoundingClientRect();
    if (r && r.bottom > window.innerHeight - 8) {
      const anchor = button.current!.getBoundingClientRect();
      setPosition(p => p && ({ ...p, top: Math.max(8, anchor.top - r.height - 6) }));
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") { e.stopPropagation(); close(); }
    }
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    // Scroll changes the anchor position, so dismiss stale help.
    function scroll(e: Event) {
      if (!(e.target instanceof Node) || !tip.current?.contains(e.target)) close();
    }
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [!!position]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <>
    <button ref={button} type="button" className="pref-help" aria-label={t("prefs.help", { label: label || t("prefs.help.this") })}
            aria-describedby={position ? id : undefined} onMouseEnter={show} onMouseLeave={leave}
            onFocus={show} onBlur={close} onClick={show}>?</button>
    {position && createPortal(<div ref={tip} id={id} role="tooltip" className="pref-help-tip"
      style={position} onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={leave}>{children}</div>, document.body)}
  </>;
}

// id: the row's stable name, English whatever the language (the GUI checks find a row by it); the label by default
export function PrefRow({ id, label, hint, summary, title, help, children }: {
  id?: string; label: string; hint?: ReactNode; summary?: ReactNode; title?: string; help?: ReactNode; children: ReactNode;
}) {
  const tip = help ?? (summary !== undefined ? hint : title);
  const sub = summary ?? (help !== undefined ? undefined : hint);
  return (
    <div className="pref-row" data-pref-label={id ?? label}>
      <div className="pref-label">
        <span className="pref-label-heading">{label}{tip && <PrefHelp label={label}>{tip}</PrefHelp>}</span>
        {sub && <span className="pref-hint">{sub}</span>}
      </div>
      <div className="pref-control">{children}</div>
    </div>
  );
}

// an on/off setting
export function PrefSwitch({ checked, onChange, disabled, title, "aria-label": label }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string; "aria-label"?: string;
}) {
  return <input type="checkbox" className="switch" checked={checked} disabled={disabled} title={title} aria-label={label}
                onChange={(e) => onChange(e.target.checked)} />;
}
