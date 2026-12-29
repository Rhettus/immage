// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Naming faces. `InlineName` is the field in a tile's own caption (People's grid); `NamePopover` is the box on a face in
// the open photo; `PersonPicker` is the combobox of the latter and of Find's People row.
import { useEffect, useId, useRef, useState } from "react";
import type { PersonRow } from "./bindings";
import { formatNumber, t } from "./i18n";
import { nameOptions, typedOption, type NameOption } from "./peopleModel";
import { Crop, type GridOverlay } from "./PeopleGrid";
import type { NameTarget } from "./peopleStore";

const W = 260, ROW = 30, HEAD = 74, BELOW = 36;

// where the box on a face in the photo goes: under the face, or above it near the bottom
export type PopAt = { pos: () => { x: number; y: number }; width: number; height: number; tile: number };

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

export function NamePopover({ o, count, group, seed, people, onPick, onClose, extra }: {
  o: PopAt; count: number; group: boolean; seed: string; people: PersonRow[];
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
  const p = o.pos();
  const height = HEAD + Math.max(1, options.length) * ROW;
  const left = Math.min(Math.max(8, p.x), Math.max(8, o.width - W - 8));
  const below = p.y + o.tile + BELOW + 4;
  const flipped = below + height > o.height ? Math.max(4, p.y - height - 4) : below;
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

// how a name was finished: Enter or a click in the list, Tab, or the focus going elsewhere
export type NameEnd = "enter" | "next" | "blur";

// The name field, in the place of the tile's "Add a name": what is typed is the name. People already named that match
// are listed under it (above it near the bottom): Down and Up choose one, a click takes it. Enter, or the focus leaving,
// saves; Tab saves and goes on to the next one with no name; Escape leaves everything as it was. It lies over the
// caption in the scroll content, so it moves nothing and scrolls with its tile.
export function InlineName({ o, at, count, group, seed, people, onPick, onClose, onSkip }: {
  o: GridOverlay; at: string; count: number; group: boolean; seed: string; people: PersonRow[];
  onPick: (to: NameTarget, how: NameEnd) => void; onClose: () => void; onSkip: () => void;
}) {
  const [q, setQ] = useState(seed);
  const [hi, setHi] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const id = useId();
  const title = t(group ? "people.name.group" : "people.name.title", { n: count, count: formatNumber(count) });
  useEffect(() => { input.current?.focus(); const n = input.current?.value.length ?? 0; input.current?.setSelectionRange(n, n); }, []);
  const p = o.pos(at);
  if (!p) return null;
  const options = q.trim() ? nameOptions(q, people, 6).filter((x) => x.kind === "person") : [];
  const take = (opt: NameOption, how: NameEnd) => {
    done.current = true;
    onPick(opt.kind === "create" ? { kind: "create", name: opt.name } : { kind: "person", id: opt.id, name: opt.name }, how);
  };
  const save = (how: NameEnd) => {
    const opt = options[hi] ?? typedOption(q, people);
    if (opt) take(opt, how);
    else { done.current = true; if (how === "next") onSkip(); else onClose(); }
  };
  const top = p.y + o.tile + 4, listH = options.length * ROW + 10;
  const above = top + 30 + listH > o.scrollTop + o.height && top - listH > o.scrollTop;
  const wide = Math.max(o.tile, 220), left = Math.max(8, Math.min(p.x + (o.tile - wide) / 2, o.width - wide - 8));
  return (
    <div className="people-inline" style={{ left: p.x, top, width: o.tile }}
         onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
      <input ref={input} className="pname-input" role="combobox" aria-expanded={options.length > 0} aria-controls={`${id}-list`} aria-autocomplete="list"
             aria-activedescendant={hi >= 0 ? `${id}-${hi}` : undefined} aria-label={title} title={title} placeholder={t("people.tile.add")} spellCheck={false} autoComplete="off"
             value={q} onChange={(e) => { setQ(e.target.value); setHi(-1); }}
             onBlur={() => { if (!done.current && document.hasFocus()) save("blur"); }}
             onKeyDown={(e) => {
               e.stopPropagation();
               if (e.nativeEvent.isComposing) return;
               if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                 e.preventDefault();
                 if (options.length) setHi((h) => (e.key === "ArrowDown" ? (h + 1 >= options.length ? 0 : h + 1) : h <= 0 ? options.length - 1 : h - 1));
               } else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); save(e.key === "Tab" ? "next" : "enter"); }
               else if (e.key === "Escape") { e.preventDefault(); done.current = true; onClose(); }
             }} />
      {options.length > 0 && (
        <ul id={`${id}-list`} role="listbox" aria-label={t("people.name.people")} style={{ left: left - p.x, width: wide, ...(above ? { bottom: 34 } : { top: 34 }) }}>
          {options.map((x, i) => x.kind === "person" && (
            <li key={x.id} id={`${id}-${i}`} role="option" aria-selected={i === hi} onPointerMove={() => setHi(i)}
                onMouseDown={(e) => e.preventDefault()} onClick={() => take(x, "enter")}>
              <Crop face={people.find((y) => y.id === x.id)?.cover_face_id ?? null} tile={24} />
              <b>{x.name}</b><span>{t("people.tile.photos", { n: x.photos, count: formatNumber(x.photos) })}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
