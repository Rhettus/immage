// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Library column's People card (notes/faces-ux-spec.md 1.4, 3.3): the open photo's faces as chips (a crop and a
// name, or "Unnamed face"), the overlay switch and one status line. A PanelCard like the others, with Keywording's
// body and chips; it exists only while People is on. A chip selects its face in the overlay (and turns it on).
import { faceTitle } from "./faceOverlayModel";
import { Crop } from "./PeopleGrid";
import { PanelCard } from "./PanelCard";
import { formatNumber, t } from "./i18n";
import { usePeople } from "./peopleStore";
import { usePhotoFaces } from "./usePhotoFaces";

export function PeopleCard({ path, open, onToggle, overlay, onOverlay, selected, onSelect }: {
  path: string | null; open: boolean; onToggle: (alt: boolean) => void;
  overlay: boolean; onOverlay: (on: boolean) => void; selected: number | null; onSelect: (face: number | null) => void;
}) {
  const { faces, loading } = usePhotoFaces(path, true);
  const scan = usePeople().scan;
  const status = scan.kind === "scanning" ? t("people.card.scanning", { done: formatNumber(scan.done) }) : t("people.card.upToDate");
  const count = faces.length;
  return (
    <PanelCard title={t("people.card.title")} open={open} onToggle={onToggle} data-card="people" bodyClassName="kw-body"
               actions={<span className="panel-title-count">{path && !loading ? t("people.card.count", { n: count, count: formatNumber(count) }) : ""}</span>}>
      <div className="kw-chips" role="list" aria-label={t("people.card.inPhoto")} aria-busy={loading}>
        {faces.map((f) => (
          <button key={f.face} type="button" role="listitem" className="kw-chip people-chip" data-state={f.state}
                  aria-pressed={selected === f.face} title={faceTitle(f, t)} onClick={() => { onSelect(f.face); onOverlay(true); }}>
            <Crop face={f.face} tile={24} className="people-chip-crop" />
            <span>{faceTitle(f, t)}</span>
          </button>
        ))}
        {!count && <span className="kw-none">{!path ? t("people.card.noPhoto") : loading ? t("people.state.loading") : t("people.card.none")}</span>}
      </div>
      <div className="meta-grid">
        <span className="k">{t("people.card.show")}</span>
        <input type="checkbox" className="switch" checked={overlay} onChange={(e) => onOverlay(e.target.checked)} aria-label={t("people.card.show")} />
      </div>
      <p className="note-plain" role="status">{status}</p>
    </PanelCard>
  );
}
