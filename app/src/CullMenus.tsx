// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review's menus, one at a time (cullStore.ts `menu`): the move menu (V, the selection bar),
// the frame menu (the keyboard's context menu, Shift+F10 or the Menu key) and a set's menu (a right-click on it, or its ...).
// Each is a fixed-position list kept on screen, opened with its first item focused, Up and Down between items,
// Escape and a click elsewhere close it and give the focus back to the control that opened it.
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { actions, search, setActions, type Action } from "./cullActions";
import { FrameImage } from "./FrameImage";
import { menuKeys } from "./cardMenu";
import {
  bestOf, bestOnly, cursorDecision, decide, keepAll, makeBest, markReviewed, membersOf, moveTo, neighbor, pickUpTargets, removeFromSet, reviewBridge, revert, setReviewed,
} from "./cullEdits";
import { moveTargets } from "./cullModel";
import { openDialog, openMenu, useCull, type CullMenu } from "./cullStore";
import { formatNumber, t } from "./i18n";
import { keys } from "./keys";

function Menu({ at, label, children }: { at: CullMenu; label: string; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = (back = true) => {
    openMenu(null);
    if (back && at.opener?.isConnected) at.opener.focus();
  };
  // placed at the point, flipped and clamped so the whole menu is on screen
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect(), gap = 8;
    const x = at.end ? at.x - width : at.x;
    el.style.left = `${Math.max(gap, Math.min(x, window.innerWidth - width - gap))}px`;
    el.style.top = `${Math.max(gap, Math.min(at.y + height > window.innerHeight - gap ? at.y - height - 36 : at.y, window.innerHeight - height - gap))}px`;
  });
  useEffect(() => {
    (box.current?.querySelector<HTMLElement>("input") ?? box.current?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc, true);
    window.addEventListener("resize", () => close(false), { once: true });
    return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", esc, true); };
  }, []);
  return <div ref={box} className="context-menu cg-menu" role="menu" aria-label={label} onKeyDown={(e) => {
    menuKeys(e);
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    }
    if (e.key === "Tab") { e.preventDefault(); close(); }
  }} style={{ position: "fixed", left: 0, top: 0 }}>{children}</div>;
}
const Item = ({ onPick, children, disabled, hint }: { onPick: () => void; children: React.ReactNode; disabled?: boolean; hint?: string }) =>
  <button type="button" role="menuitem" disabled={disabled} onClick={() => { openMenu(null); onPick(); }}>
    <span>{children}</span>{hint && <kbd aria-hidden="true">{keys(hint)}</kbd>}</button>;

function MoveMenu({ at }: { at: CullMenu }) {
  const b = reviewBridge();
  const ds = (at.ids ?? []).flatMap((id) => { const d = b?.decision(id); return d ? [d] : []; });
  const { plan } = useCull();
  if (!plan || !ds.length) return null;
  const ids = ds.map((d) => d.id);
  const mt = moveTargets(plan.decisions, ids);
  const title = ds.length === 1 ? t("cull.move.title", { n: 1, name: b?.entry?.(ds[0])?.filename ?? ds[0].path.split(/[\\/]/).pop() }) : t("cull.move.title", { n: ds.length });
  return <Menu at={at} label={title}>
    <div className="menu-head">{title}</div>
    {mt.sets.map((s) => {
      const best = bestOf(s.id) ?? membersOf(s.id)[0];
      const name = t("cull.move.set", { set: formatNumber(s.number), n: s.count });
      return <Item key={s.id} onPick={() => void moveTo(ids, { type: "set", set: s.id })}>
        <FrameImage photo={best && b?.entry?.(best)} edge={56} className="cg-menu-thumb" label="" />{name}</Item>;
    })}
    {(mt.canNew || mt.canSingle) && <div className="menu-sep" />}
    {mt.canNew && <Item onPick={() => void moveTo(ids, { type: "newSet" })}>{t("cull.move.newSet")}</Item>}
    {mt.canSingle && <Item onPick={() => void moveTo(ids, { type: "single" })}>{t("cull.move.noSet")}</Item>}
  </Menu>;
}

// More and the frame's context menu are one list (cullActions.ts) with a search box on top: type to find
// an operation by name ("merge", "discard"), Up and Down to choose, Enter to run it
function ActionMenu({ at }: { at: CullMenu }) {
  const [q, setQ] = useState("");
  const all = actions(cursorDecision());
  const list = search(all, q);
  const run = (x: Action) => { if (!x.off) { openMenu(null); x.run(); } };
  return <Menu at={at} label={t("cull.more.title")}>
    <input className="cg-ask" type="search" value={q} placeholder={t("cull.more.ask")} aria-label={t("cull.more.ask")}
           onChange={(e) => setQ(e.target.value)}
           onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); const first = list.find((x) => !x.off); if (first) run(first); } }} />
    {list.length === 0 && <div className="menu-head">{t("cull.more.none")}</div>}
    {list.map((x) => <Item key={x.id} disabled={x.off} hint={x.key} onPick={() => run(x)}>{x.label}</Item>)}
  </Menu>;
}

// a set's menu, or the picked sets': what acts on whole sets, in groups
function SetMenu({ at }: { at: CullMenu }) {
  const { numbers } = useCull();
  const sets = at.sets ?? [];
  const title = sets.length === 1 ? t("cull.group.set", { n: formatNumber(numbers.get(sets[0]) ?? sets[0]) }) : t("cull.sets.selected", { n: sets.length });
  return <Menu at={at} label={title}>
    <div className="menu-head">{title}</div>
    {setActions(sets).map((group, n) => <Fragment key={n}>
      {n > 0 && <div className="menu-sep" />}
      {group.map((x) => <Item key={x.id} disabled={x.off} onPick={x.run}>{x.label}</Item>)}
    </Fragment>)}
  </Menu>;
}

export function CullMenus() {
  const { menu } = useCull();
  if (!menu) return null;
  return menu.kind === "move" ? <MoveMenu at={menu} /> : menu.kind === "set" ? <SetMenu at={menu} /> : <ActionMenu at={menu} />;
}
