// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Face, chosen in the mask menu: the parts to mask, then the faces they are
// taken from, then the button that makes the mask. nothing is made before
// that. the faces found are outlined on the photo (MaskOverlay's `faces`)
// while the card is open, which is while the face tool is in hand
import { useEffect, useRef } from "react";
import { t } from "./i18n";
import { PanelAction, PanelHead } from "./PanelCard";
import { SegmentedControl } from "./SegmentedControl";
import { X } from "lucide-react";

// the parts a face mask can take, in the card's order (engine/facemask.c,
// facemask_classes); "face" is all of the face but hair and neck
export const FACE_PARTS = ["face", "skin", "eyebrows", "eyes", "nose", "lips", "mouth", "ears", "hair", "neck"] as const;
export type FacePart = typeof FACE_PARTS[number];
export type FaceCard = {
  parts: FacePart[]; onParts: (parts: FacePart[]) => void;
  installed: boolean | null;       // its model, null while that is asked; it downloads only from Preferences
  onSetUp: () => void;
  count: number | null;            // the faces found, null until they are
  error: string | null;            // why none were
  pick: boolean; picked: number;   // only the picked ones, and how many those are
  onPick: (pick: boolean) => void;
  onCreate: () => void;
  onClose: () => void;
};

export function FaceMaskCard({ face, target, busy }: {
  face: FaceCard; target: "new" | "add" | "subtract"; busy: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  // the menu that opened it is gone, and Add can sit far below it
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const toggle = (p: FacePart) => face.onParts(FACE_PARTS.filter((x) => (x === p) !== face.parts.includes(x)));
  const { count } = face;
  const ready = !!count && !!face.parts.length && (count === 1 || !face.pick || face.picked > 0);
  return (
    <div className="face-card subcard" ref={box} tabIndex={-1} role="group" aria-label={t("fields.masks.faceTitle")} data-face-card>
      <PanelHead title={t("fields.masks.faceTitle")}>
        <PanelAction label={t("fields.masks.faceClose")} onClick={face.onClose}><X className="icon" aria-hidden="true" /></PanelAction>
      </PanelHead>
      {face.installed === false ? <>
        <div className="note-plain">{t("fields.masks.faceNeedsModel")}</div>
        <button type="button" className="btn small" data-face-setup onClick={face.onSetUp}>{t("fields.masks.faceSetUp")}</button>
      </> : <>
        <div className="face-step"><span className="num" aria-hidden="true">1</span>{t("fields.masks.faceParts")}</div>
        <div className="segmented wrap small" role="group" aria-label={t("fields.masks.faceParts")}>
          {FACE_PARTS.map((p) => {
            const on = face.parts.includes(p);
            return <button key={p} type="button" className={on ? "active" : ""} aria-pressed={on} data-face-part={p}
                           onClick={() => toggle(p)}>{t(`fields.masks.facePart.${p}`)}</button>;
          })}
        </div>
        <div className="face-step"><span className="num" aria-hidden="true">2</span>{t("fields.masks.faceFaces")}</div>
        {/* one face leaves nothing to choose */}
        {count !== null && count > 1 && (
          <SegmentedControl label={t("fields.masks.faceFaces")} size="small" value={face.pick ? "pick" : "all"}
                            onChange={(v) => face.onPick(v === "pick")}
                            options={[{ value: "all", label: t("fields.masks.faceAll"), data: { "data-face-all": "" } },
                                      { value: "pick", label: t("fields.masks.facePick"), data: { "data-face-pick": "" } }]} />
        )}
        <div className="note-plain" role="status" data-face-count={count ?? ""}>
          {face.error ?? (count === null ? t("app.status.findingFaces")
            : count > 1 && face.pick ? face.picked ? t("fields.masks.facePicked", { n: face.picked, total: count }) : t("fields.masks.facePickHint")
            : t("fields.masks.faceCount", { n: count ?? 0, count: count ?? 0 }))}
        </div>
        <button type="button" className="btn small primary" data-face-create disabled={busy || !ready} onClick={face.onCreate}>
          {t(target === "new" ? "fields.masks.faceCreate" : target === "add" ? "fields.masks.faceAddTo" : "fields.masks.faceSubtractFrom")}</button>
      </>}
    </div>
  );
}
