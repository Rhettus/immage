// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// "Merge with..." and "Move to another person...": the people (and, for a merge, the unnamed groups) as faces to click,
// with a search field. Moving faces also takes a new name.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ClusterRow, PersonRow } from "./bindings";
import { formatNumber, t } from "./i18n";
import { Crop } from "./PeopleGrid";
import { nameOptions, typedOption } from "./peopleModel";
import { Modal } from "./PeopleModal";

export type Picked = { kind: "person"; id: number; name: string } | { kind: "group"; id: number } | { kind: "create"; name: string };
const MAX_PEOPLE = 60, MAX_GROUPS = 60;   // the rest are found by typing: every tile loads a picture

export function PeoplePick({ title, people, groups, create, onPick, onClose }: {
  title: string; people: PersonRow[]; groups: ClusterRow[]; create: boolean; onPick: (p: Picked) => void; onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const matches = useMemo(() => nameOptions(q, people, people.length).flatMap((x) => (x.kind === "person" ? [x] : [])), [q, people]);
  const found = matches.slice(0, MAX_PEOPLE), more = matches.length - found.length;
  const typed = create ? typedOption(q, people) : null;
  const shown = q.trim() ? [] : [...groups].sort((a, b) => b.size - a.size).slice(0, MAX_GROUPS);
  const covers = useMemo(() => new Map(people.map((p) => [p.id, p.cover_face_id])), [people]);
  return (
    <Modal title={title} onClose={onClose} foot={<button type="button" className="btn" onClick={onClose}>{t("aimodels.act.cancel")}</button>}>
      <input ref={input} className="people-find people-pick-find" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("people.find")} aria-label={t("people.find")}
             onKeyDown={(e) => { if (e.key === "Enter" && q.trim()) { e.preventDefault(); if (typed) onPick(typed); else if (found.length === 1) onPick(found[0]); } }} />
      <div className="people-pick">
        {typed?.kind === "create" && <button type="button" className="people-pick-new" onClick={() => onPick(typed)}>{t("people.name.create", { q: typed.name })}</button>}
        {found.map((p) => (
          <button key={p.id} type="button" onClick={() => onPick({ kind: "person", id: p.id, name: p.name })}><Crop face={covers.get(p.id) ?? null} tile={72} /><b title={p.name}>{p.name}</b></button>
        ))}
        {shown.map((g) => (
          <button key={`g${g.id}`} type="button" onClick={() => onPick({ kind: "group", id: g.id })}><Crop face={g.rep_face_id} tile={72} /><span>{t("people.tile.faces", { n: g.size, count: formatNumber(g.size) })}</span></button>
        ))}
        {more > 0 && <p>{t("people.pick.more", { n: more, count: formatNumber(more) })}</p>}
        {!found.length && !shown.length && !typed && <p>{t("people.empty.search")}</p>}
      </div>
    </Modal>
  );
}
