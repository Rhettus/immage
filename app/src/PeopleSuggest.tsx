// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The "Same person?" row over People's grid: cards that ask one question each, strongest first. Faces suggested for
// someone named, a group that looks like someone, two groups, or two people. Yes and No are both remembered; the X
// (or Escape) puts a card away for this session. Nothing is ever joined without an answer. A card's faces open to be
// looked at one by one.
import { X } from "lucide-react";
import type { ClusterRow, PersonRow } from "./bindings";
import { formatNumber, t } from "./i18n";
import { Crop } from "./PeopleGrid";
import { capRows, type SuggestRow } from "./peopleModel";

export type Ask = { key: string; kind: "maybe"; person: number; n: number } | SuggestRow;
const MAX_CARDS = 24;

export function PeopleSuggest({ asks, people, groups, onYes, onNo, onLook, onDismiss }: {
  asks: Ask[]; people: readonly PersonRow[]; groups: readonly ClusterRow[];
  onYes: (a: Ask) => void; onNo: (a: Ask) => void; onLook: (a: Ask) => void; onDismiss: (a: Ask) => void;
}) {
  const person = (id: number) => people.find((p) => p.id === id);
  const group = (id: number) => groups.find((g) => g.id === id);
  const { shown } = capRows(asks, MAX_CARDS);
  const text = (a: Ask) => a.kind === "maybe" ? t("people.ask.faces", { name: person(a.person)?.name ?? "", n: a.n, count: formatNumber(a.n) })
    : a.kind === "group_person" ? t("people.ask.person", { name: person(a.b)?.name ?? "" })
    : a.kind === "people" ? t("people.ask.people", { a: person(a.a)?.name ?? "", b: person(a.b)?.name ?? "" }) : t("people.ask.groups");
  const covers = (a: Ask): (number | null)[] => a.kind === "maybe" ? [person(a.person)?.cover_face_id ?? null]
    : a.kind === "group_person" ? [person(a.b)?.cover_face_id ?? null, group(a.a)?.rep_face_id ?? null]
    : a.kind === "people" ? [person(a.a)?.cover_face_id ?? null, person(a.b)?.cover_face_id ?? null] : [group(a.a)?.rep_face_id ?? null, group(a.b)?.rep_face_id ?? null];
  return (
    <section className="people-asks" aria-label={t("people.ask.title")}>
      <h2 className="people-asks-head">{t("people.ask.title")}<span>{formatNumber(asks.length)}</span></h2>
      <div className="people-asks-row">
        {shown.map((a) => (
          <div key={a.key} className="people-ask" role="group" aria-label={text(a)} data-ask={a.kind}
               onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDismiss(a); } }}>
            <button type="button" className="people-ask-faces" title={t("people.ask.look")} aria-label={t("people.ask.look")} onClick={() => onLook(a)}>
              {covers(a).map((f, i) => <Crop key={i} face={f} tile={52} />)}
            </button>
            <div className="people-ask-body">
              <p title={text(a)}>{text(a)}</p>
              <div>
                <button type="button" className="people-btn primary" onClick={() => onYes(a)}>{t("people.ask.yes")}</button>
                <button type="button" className="people-btn" onClick={() => onNo(a)}>{t("people.ask.no")}</button>
              </div>
            </div>
            <button type="button" className="people-ask-x" aria-label={t("people.suggest.dismiss")} title={t("people.suggest.dismiss")} onClick={() => onDismiss(a)}><X size={12} aria-hidden="true" /></button>
          </div>
        ))}
        {!asks.length && <p className="people-asks-none">{t("people.ask.none")}</p>}
      </div>
    </section>
  );
}
