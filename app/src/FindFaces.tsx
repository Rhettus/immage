// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Find's one People row (notes/faces-ux-spec.md 4.1): pick people by typing, from this computer's People and from
// Immich, keep them as include chips, flip a chip to exclude, choose Any of them or All together, and, for this
// computer's photos, the two special cases: photos with no people and photos with faces still to name. A person is
// kept by their source and permanent id (facesFilter.ts), so a saved filter keeps meaning the same person.
import { SegmentedControl } from "./SegmentedControl";
import { Ban, Plus, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Named } from "./commands";
import { NO_PEOPLE, normalizePeople, sameRef, setsUnavailable, refKey, type PeopleFilter, type PersonRef } from "./facesFilter";
import { setPeople, type FindState } from "./findModel";
import { t } from "./i18n";
import { useFaceSetsVersion } from "./useFaceSets";
import { PersonPicker } from "./PeopleName";
import { ensurePeople, usePeople } from "./peopleStore";

type Option = { ref: PersonRef; name: string; photos: number | null };

export function PeopleEditor({ state, send, local, immich, immichPeople }: {
  state: FindState; send: (next: FindState) => void;
  local: boolean;            // this computer's People is on and its photos are searched
  immich: boolean;           // Immich is searched
  immichPeople: Named[];
}) {
  const f = normalizePeople(state.filter.people);
  const s = usePeople();
  useFaceSetsVersion();
  useEffect(() => { if (local) void ensurePeople(); }, [local]);
  const [q, setQ] = useState("");
  const all: Option[] = [
    ...(local ? s.data.people.filter((p) => p.state === "active").map((p) => ({ ref: { source: "local" as const, id: p.uid }, name: p.name, photos: p.photos })) : []),
    ...(immich ? immichPeople.map((p) => ({ ref: { source: "immich" as const, id: p.id }, name: p.name, photos: null })) : []),
  ];
  // the source is named only when both are listed
  const both = local && immich;
  const label = (o: Option) => both ? t(o.ref.source === "local" ? "library.find.faces.fromHere" : "library.find.faces.fromImmich", { name: o.name }) : o.name;
  const known = (r: PersonRef): Option => all.find((o) => sameRef(o.ref, r)) ?? { ref: r, name: t("library.find.faces.gone"), photos: null };
  const patch = (p: Partial<PeopleFilter>) => send(setPeople(state, { ...f, ...p }));
  const taken = new Set([...f.include, ...f.exclude].map(refKey));
  const norm = (x: string) => x.trim().toLowerCase();
  const options = all.filter((o) => !taken.has(refKey(o.ref)) && (!q.trim() || norm(o.name).includes(norm(q)))).slice(0, 8);
  const without = (list: PersonRef[], r: PersonRef) => list.filter((x) => !sameRef(x, r));
  const add = (r: PersonRef) => { patch({ include: [...f.include, r] }); setQ(""); };
  const flip = (r: PersonRef, to: "include" | "exclude") =>
    patch(to === "exclude" ? { include: without(f.include, r), exclude: [...f.exclude, r] }
                           : { exclude: without(f.exclude, r), include: [...f.include, r] });
  const drop = (r: PersonRef) => patch({ include: without(f.include, r), exclude: without(f.exclude, r) });
  const chip = (r: PersonRef, kind: "include" | "exclude") => {
    const name = label(known(r));
    return (
      <span key={`${kind}${refKey(r)}`} className="ff-chip" data-kind={kind}>
        {kind === "exclude" && <Ban size={11} aria-hidden="true" />}
        <span>{kind === "exclude" ? t("library.find.faces.not", { name }) : name}</span>
        <button type="button" className="ff-chip-btn" aria-label={t(kind === "include" ? "library.find.faces.excludeOne" : "library.find.faces.includeOne", { name })}
                title={t(kind === "include" ? "library.find.faces.excludeOne" : "library.find.faces.includeOne", { name })} onClick={() => flip(r, kind === "include" ? "exclude" : "include")}>
          {kind === "include" ? <Ban size={11} aria-hidden="true" /> : <Plus size={11} aria-hidden="true" />}
        </button>
        <button type="button" className="ff-chip-btn" aria-label={t("library.find.faces.remove", { name })} onClick={() => drop(r)}><X size={11} aria-hidden="true" /></button>
      </span>
    );
  };
  return (
    <div className="ff">
      <p className="fe-hint">{t(local ? "library.find.faces.hint" : "library.find.faces.hintImmich")}</p>
      {(f.include.length > 0 || f.exclude.length > 0) && <div className="ff-chips">{f.include.map((r) => chip(r, "include"))}{f.exclude.map((r) => chip(r, "exclude"))}</div>}
      <div className="ff-pick">
        <PersonPicker className="ff-input" value={q} onValue={setQ} label={t("library.find.faces.add")} listLabel={t("library.find.faces.people")}
                      placeholder={t("library.find.faces.add")} onAccept={(i) => add(options[i].ref)}
                      empty={<span className="ff-n">{all.length ? t("library.find.faces.none") : t("library.find.faces.noPeople")}</span>}
                      options={options.map((o) => ({ key: refKey(o.ref), label: <><span>{label(o)}</span>{o.photos !== null && <span className="ff-n">{o.photos}</span>}</> }))} />
      </div>
      <SegmentedControl size="small" label={t("library.find.faces.match")} value={f.together ? "together" : "any"}
                        onChange={(v) => patch({ together: v === "together" })}
                        options={[{ value: "any", label: t("library.find.faces.any") },
                                  { value: "together", label: t("library.find.faces.together"), disabled: f.include.length < 2 }]} />
      {local && <div className="meta-grid">
        <span className="k">{t("library.find.faces.noPeopleRow")}</span>
        <input type="checkbox" className="switch" aria-label={t("library.find.faces.noPeopleRow")} checked={f.none} onChange={(e) => patch({ none: e.target.checked })} />
        <span className="k">{t("library.find.faces.unnamed")}</span>
        <input type="checkbox" className="switch" aria-label={t("library.find.faces.unnamed")} checked={f.unnamed} onChange={(e) => patch({ unnamed: e.target.checked })} />
      </div>}
      {(f.none || f.unnamed) && setsUnavailable() && <p className="fe-hint after">{t("library.find.faces.unavailable")}</p>}
      {JSON.stringify(f) !== JSON.stringify(NO_PEOPLE) && <button type="button" className="people-link" onClick={() => patch({ ...NO_PEOPLE })}>{t("library.find.faces.clear")}</button>}
    </div>
  );
}
