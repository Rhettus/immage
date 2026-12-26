// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// how AI Denoise works on a raw, in its own section, so the choice is met
// where it is used rather than in Preferences: the first time, a card with
// the two ways and what each costs, the DNG preselected as the default;
// after that, a switch at the top of the section. the choice is the app's,
// not the photo's (aidenoiseQueue.ts, loadDenoiseMode), so no photo is left
// in a mode the rest are not

import { Check, FileImage, Sparkles, X } from "lucide-react";
import { dismissDngNudge, storeDenoiseMode, type DenoiseMode } from "./denoiseMode";
import { SegmentedControl } from "./SegmentedControl";
import { formatNumber, t } from "./i18n";

// a Bayer DNG holds one 16-bit value per photosite of the whole sensor,
// a little more than the photo, and a small preview
export function dngMegabytes(width: number, height: number): number {
  return Math.max(5, Math.ceil((width * height * 2.1) / 1e6 / 5) * 5);
}

type ChoiceProps = { megabytes: number | null };

export function AiDenoiseChoice({ megabytes }: ChoiceProps) {
  const size = megabytes ? t("app.aidenoise.choiceSize", { mb: formatNumber(megabytes) }) : "";
  return (
    <div className="aidn-choice" role="group" aria-label={t("app.aidenoise.choose")}>
      <div className="aidn-choice-title">{t("app.aidenoise.choose")}</div>
      <button className="aidn-option default" onClick={() => storeDenoiseMode("dng")}>
        <FileImage size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="aidn-option-body">
          <span className="aidn-option-name">
            {t("app.aidenoise.choiceDng")}
            <span className="tag">{t("app.aidenoise.default")}</span>
          </span>
          <span className="aidn-option-text">{t("app.aidenoise.choiceDngText", { size })}</span>
        </span>
      </button>
      <button className="aidn-option" onClick={() => storeDenoiseMode("inplace")}>
        <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="aidn-option-body">
          <span className="aidn-option-name">{t("app.aidenoise.choiceInplace")}</span>
          <span className="aidn-option-text">{t("app.aidenoise.choiceInplaceText")}</span>
        </span>
      </button>
      <div className="note-plain">{t("app.aidenoise.choiceLater")}</div>
    </div>
  );
}

export function AiDenoiseModeSwitch({ mode }: { mode: DenoiseMode }) {
  return (
    <div className="aidn-mode" title={t("app.aidenoise.modeTitle")}>
      <SegmentedControl size="small" label={t("app.aidenoise.modeLabel")} value={mode}
                        onChange={(m) => storeDenoiseMode(m)}
                        options={[
                          { value: "dng", label: t("app.aidenoise.modeDng") },
                          { value: "inplace", label: t("app.aidenoise.modeInplace") },
                        ]} />
    </div>
  );
}

type DngProps = {
  busy: boolean;
  onExportDng: () => void;
  nudge: string | null;   // the DNG just written, for the offer of the edit in place
  denoised: boolean;      // the open photo is itself a denoised DNG
};

// DNG mode: the denoised DNG as the section's action, and once one is
// written, the other way offered beside it
export function AiDenoiseDng({ busy, onExportDng, nudge, denoised }: DngProps) {
  return (
    <div className="aidn">
      <button className="btn small aidn-todng" disabled={busy} onClick={onExportDng}>
        {t(denoised ? "app.aidenoise.changeDng" : "app.aidenoise.toDng")}
      </button>
      <div className="note-plain aidn-hint">{t(denoised ? "app.aidenoise.changeNote" : "app.aidenoise.dngNote")}</div>
      {nudge && (
        <div className="aidn-nudge" role="status">
          <span>{t("app.aidenoise.nudge", { name: nudge })}</span>
          <span className="aidn-nudge-actions">
            <button className="btn small" onClick={() => { storeDenoiseMode("inplace"); dismissDngNudge(false); }}>
              <Check size={12} strokeWidth={2} aria-hidden="true" />{t("app.aidenoise.nudgeSwitch")}
            </button>
            <button className="aidn-x" aria-label={t("app.aidenoise.nudgeDismiss")}
                    title={t("app.aidenoise.nudgeDismiss")} onClick={() => dismissDngNudge(true)}>
              <X size={12} strokeWidth={2} />
            </button>
          </span>
        </div>
      )}
    </div>
  );
}
