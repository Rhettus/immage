// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the foot of the Negative and Film Simulation panels, below the sections
// that scroll: the format Export to Library writes (the Generated positive
// format preference), the export itself, and turning the conversion off
import type { NegativeExportFormat } from "./Preferences";
import { t } from "./i18n";
import { SegmentedControl } from "./SegmentedControl";

export function PositiveFooter({ format, onFormat, onExport, exporting, onTurnOff, turnOffLabel, turnOffTitle,
                                 disabled }: {
  format: NegativeExportFormat; onFormat: (f: NegativeExportFormat) => void;
  onExport: () => void; exporting: boolean;
  onTurnOff: () => void; turnOffLabel: string; turnOffTitle: string;
  disabled: boolean;
}) {
  return (
    <div className="positive-foot">
      <div className="positive-row">
        <SegmentedControl
          size="small"
          label={t("fields.positive.format")}
          disabled={disabled || exporting}
          value={format}
          onChange={(v) => onFormat(v as NegativeExportFormat)}
          options={([["dng", t("fields.positive.dngHint")], ["tiff", t("fields.positive.tiffHint")]] as const).map(([f, hint]) => ({
            value: f,
            label: f.toUpperCase(),
            title: hint,
          }))}
        />
        <button className="btn small" disabled={disabled || exporting} onClick={onExport}
                title={t("fields.positive.exportHint", { format: format === "dng" ? "DNG" : "TIFF" })}>
          {exporting ? t("fields.positive.exporting") : t("fields.positive.export")}
        </button>
      </div>
      <button className="btn small" disabled={disabled} onClick={onTurnOff} title={turnOffTitle}>{turnOffLabel}</button>
    </div>
  );
}
