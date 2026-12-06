// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { Chevron } from "./Collapse";
import { t } from "./i18n";

export function CullingPanel({ disabled, onPreview, expanded, onToggle }: {
  disabled: boolean; onPreview: () => void; expanded: boolean; onToggle: (alt: boolean) => void;
}) {
  return <section className={`culling-card panel${expanded ? " expanded" : ""}`}>
    <div className="panel-head"><button type="button" className="panel-title panel-title-toggle" aria-expanded={expanded}
      onClick={(e) => onToggle(e.altKey)}>{t("app.panel.culling")}<Chevron open={expanded} /></button></div>
    {expanded && <div className="culling-panel">
    <h2 className="group-label">{t("app.culling.previewSection")}</h2>
    <button className="culling-action" disabled={disabled} onClick={onPreview}>
      <span>{t("menu.culling-preview")}</span><kbd>F</kbd>
    </button>
    </div>}
  </section>;
}
