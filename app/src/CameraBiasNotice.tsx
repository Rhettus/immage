// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// 0.54.0 stopped undoing the exposure compensation set on the camera. someone
// who used an earlier Immage is told so once, on the first photo it changes,
// with the choice to go back (cameraBias.ts)
import { formatNumber, t } from "./i18n";
import { keepPointer } from "./ActivityBar";

export function CameraBiasNotice({ ev, onKeep, onUndo }: { ev: number; onKeep: () => void; onUndo: () => void }) {
  const amount = formatNumber(ev, { signDisplay: "always", maximumFractionDigits: 1 });
  return (
    <div className="update-banner bias-notice" role="status" {...keepPointer} onDoubleClick={(e) => e.stopPropagation()}>
      <div className="update-head">{ev < 0 ? t("app.cameraBias.darker", { ev: amount }) : t("app.cameraBias.brighter", { ev: amount })}</div>
      <div className="update-line">{t("app.cameraBias.body", { preferences: t("prefs.title"), tab: t("prefs.tab.photos") })}</div>
      <div className="update-foot">
        <button className="btn" onClick={onUndo}>{t("app.cameraBias.undo")}</button>
        <button className="btn primary" onClick={onKeep}>{t("app.cameraBias.keep")}</button>
      </div>
    </div>
  );
}
