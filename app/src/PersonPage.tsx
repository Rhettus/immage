// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The head of a person's page: back to People, the cover, the name (a click edits it), Open in Grid, the ... menu with
// the person's other actions, and the Photos and Faces tabs. A fixed height, so the tabs move nothing.
import { ChevronLeft, Ellipsis } from "lucide-react";
import { useRef } from "react";
import type { PersonRow } from "./bindings";
import { formatNumber, t } from "./i18n";
import { Crop } from "./PeopleGrid";
import { SegmentedControl } from "./SegmentedControl";

export type PageTab = "photos" | "faces";

export function PersonHeader({ person, tab, editing, onEditing, onTab, onBack, onRename, onOpenGrid, onMenu }: {
  person: PersonRow; tab: PageTab; editing: boolean; onEditing: (on: boolean) => void; onTab: (t: PageTab) => void; onBack: () => void; onRename: (name: string) => void;
  onOpenGrid?: () => void; onMenu: (x: number, y: number) => void;
}) {
  const over = useRef(false);
  const done = (v: string | null) => { over.current = true; onEditing(false); if (v && v.trim() && v.trim() !== person.name) onRename(v.trim()); };
  return (
    <div className="person-head">
      <div className="person-top">
        <button type="button" className="people-icon" aria-label={t("people.page.back")} title={t("people.page.back")} onClick={onBack}><ChevronLeft size={18} aria-hidden="true" /></button>
        <Crop face={person.cover_face_id} tile={72} className="pcrop person-cover" />
        <div className="person-info">
          {editing
            ? <input className="person-name-input" autoFocus defaultValue={person.name} aria-label={t("people.rename.label")} spellCheck={false}
                     onFocus={(e) => { over.current = false; e.currentTarget.select(); }}
                     onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") done(e.currentTarget.value); else if (e.key === "Escape") done(null); }}
                     onBlur={(e) => { if (!over.current && document.hasFocus()) done(e.currentTarget.value); }} />
            : <h2 className="person-name"><button type="button" title={t("people.tile.rename")} onClick={() => onEditing(true)}>{person.name}</button></h2>}
          <p className="person-facts">{t("people.page.facts", { photos: formatNumber(person.photos), faces: formatNumber(person.faces) })}</p>
        </div>
        <div className="person-actions">
          <button type="button" className="people-btn" disabled={!onOpenGrid} onClick={onOpenGrid}>{t("people.page.openGrid")}</button>
          <button type="button" className="people-icon" aria-haspopup="menu" aria-label={t("people.tile.more")} title={t("people.tile.more")}
                  onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); onMenu(r.left, r.bottom + 4); }}><Ellipsis size={16} aria-hidden="true" /></button>
        </div>
      </div>
      <div className="person-tabs">
        <SegmentedControl role="tablist" label={t("people.page.tabs")} value={tab} onChange={onTab}
                          options={[{ value: "photos", label: t("people.page.photos"), id: "person-tab-photos" },
                                    { value: "faces", label: t("people.page.faces", { n: person.faces, count: formatNumber(person.faces) }), id: "person-tab-faces" }]} />
      </div>
    </div>
  );
}
