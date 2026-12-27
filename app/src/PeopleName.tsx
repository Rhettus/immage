// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The name combobox (spec 2.5): type to filter the existing people, with a Create row last when the name is
// new. Up and Down move, Enter accepts the highlighted row, Escape closes with nothing changed, Tab accepts
// and goes on to the next group. It floats over the grid under the tile it is for (flipping above near the
// bottom), so it moves nothing, and its first letter can be the key that opened it.
import { useEffect, useId, useRef, useState } from "react";
import type { PersonRow } from "./bindings";
import { formatNumber, t } from "./i18n";
import { CAPTION, nameOptions, type NameOption } from "./peopleModel";
import type { GridOverlay } from "./PeopleGrid";
import type { NameTarget } from "./peopleStore";

const W = 260, ROW = 30, HEAD = 74;

// The one person picker (Find's People row uses it too): a combobox over a list of options. Up and Down move, Enter
// accepts the highlighted row, Tab accepts it and asks for the next (when `onTab` is given), Escape is the caller's.
export type PickOption = { key: string; label: React.ReactNode };
export function PersonPicker({ value, onValue, options, onAccept, onTab, onEscape, label, listLabel, placeholder, empty, inputRef, className }: {
  value: string; onValue: (v: string) => void; options: PickOption[];
  onAccept: (i: number) => void; onTab?: (i: number) => void; onEscape?: () => void;
  label: string; listLabel: string; placeholder: string; empty: React.ReactNode;
  inputRef?: React.Ref<HTMLInputElement>; className?: string;
}) {
  const [hi, setHi] = useState(0);
  const id = useId();
  const at = Math.min(hi, Math.max(0, options.length - 1));
  return (
    <>
      <input ref={inputRef} className={className} role="combobox" aria-expanded={options.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list"
             autoComplete="off" spellCheck={false} aria-label={label} aria-activedescendant={options.length ? `${id}-${at}` : undefined}
             value={value} placeholder={placeholder}
             onChange={(e) => { onValue(e.target.value); setHi(0); }}
             onKeyDown={(e) => {
               if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); setHi(Math.min(at + 1, options.length - 1)); }
               else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); setHi(Math.max(at - 1, 0)); }
               else if (e.key === "Enter" && options.length) { e.preventDefault(); e.stopPropagation(); onAccept(at); }
               else if (e.key === "Tab" && onTab && options.length) { e.preventDefault(); e.stopPropagation(); onTab(at); }
               else if (e.key === "Escape" && onEscape) { e.preventDefault(); e.stopPropagation(); onEscape(); }
             }} />
      <ul id={`${id}-list`} role="listbox" aria-label={listLabel}>
        {options.map((o, i) => (
          <li key={o.key} id={`${id}-${i}`} role="option" aria-selected={i === at} onPointerMove={() => setHi(i)} onClick={() => onAccept(i)}>{o.label}</li>
        ))}
        {!options.length && <li aria-disabled="true">{empty}</li>}
      </ul>
    </>
  );
}

export function NamePopover({ o, index, count, group, seed, people, onPick, onClose, extra }: {
  o: GridOverlay; index: number; count: number; group: boolean; seed: string; people: PersonRow[];
  onPick: (to: NameTarget, next: boolean) => void; onClose: () => void; extra?: React.ReactNode;
}) {
  const [q, setQ] = useState(seed);
  const input = useRef<HTMLInputElement>(null);
  const options = nameOptions(q, people);
  // what is being named, by what is selected: one group is "this group", anything else is its faces
  const title = t(group ? "people.name.group" : "people.name.title", { n: count, count: formatNumber(count) });
  useEffect(() => { input.current?.focus(); const n = input.current?.value.length ?? 0; input.current?.setSelectionRange(n, n); }, []);
  const accept = (opt: NameOption | undefined, next: boolean) => {
    if (!opt) return;
    onPick(opt.kind === "create" ? { kind: "create", name: opt.name } : { kind: "person", id: opt.id, name: opt.name }, next);
  };
  const p = o.pos(index);
  const height = HEAD + Math.max(1, options.length) * ROW;
  const left = Math.min(Math.max(8, p.x), Math.max(8, o.width - W - 8));
  const below = p.y - o.scrollTop + o.g.tile + CAPTION + 4;
  const flipped = below + height > o.height ? Math.max(4, p.y - o.scrollTop - height - 4) : below;
  const top = Math.min(Math.max(4, flipped), Math.max(4, o.height - height - 4));
  return (
    <div className="people-name" style={{ left, top }} role="dialog" aria-label={title}
         onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <span className="people-name-title">{title}</span>
      <PersonPicker inputRef={input} value={q} onValue={setQ} label={title} listLabel={t("people.name.people")} placeholder={t("people.name.placeholder")}
                    empty={<span>{t("people.name.type")}</span>} onAccept={(i) => accept(options[i], false)} onTab={(i) => accept(options[i], true)} onEscape={onClose}
                    options={options.map((opt) => ({ key: opt.kind === "create" ? "create" : String(opt.id),
                      label: opt.kind === "create" ? <b>{t("people.name.create", { q: opt.name })}</b>
                        : <><b>{opt.name}</b><span>{t("people.tile.photos", { n: opt.photos, count: formatNumber(opt.photos) })}</span></> }))} />
      {extra}
    </div>
  );
}
