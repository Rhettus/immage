// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// how AI Denoise works, chosen where it is used: the switch at the top of its
// section, and the warning every way of turning the edit in place on goes
// through (denoiseMode.ts). the choice is the app's, not the photo's, so no
// photo is left in a mode the rest are not

import { useSyncExternalStore } from "react";
import { answerInPlace, chooseDenoiseMode, inPlaceAsked, loadDenoiseMode, subscribe } from "./denoiseMode";
import { SegmentedControl } from "./SegmentedControl";
import { useDialogFocus } from "./useDialogFocus";
import { t } from "./i18n";

export const useDenoiseMode = () => useSyncExternalStore(subscribe, loadDenoiseMode);

export function AiDenoiseModeSwitch({ label }: { label?: string }) {
  const mode = useDenoiseMode();
  return (
    <SegmentedControl size="small" label={label ?? t("app.aidenoise.modeLabel")} value={mode}
                      onChange={chooseDenoiseMode}
                      options={[
                        { value: "dng", label: t("app.aidenoise.modeDng") },
                        { value: "inplace", label: t("app.aidenoise.modeInplace") },
                      ]} />
  );
}

export function InPlaceDialog() {
  const what = useSyncExternalStore(subscribe, inPlaceAsked);
  return what ? <Warning paste={what === "paste"} /> : null;
}

function Warning({ paste }: { paste: boolean }) {
  const ref = useDialogFocus<HTMLDivElement>(() => answerInPlace(false));
  return (
    <div className="modal-backdrop">
      <div ref={ref} className="modal neg-warn" role="alertdialog" aria-modal="true"
           aria-labelledby="inplace-title" aria-describedby="inplace-body">
        <div className="modal-head"><h2 id="inplace-title">{t("app.aidenoise.warnTitle")}</h2></div>
        <div className="modal-body" id="inplace-body">
          {paste && <p>{t("app.aidenoise.warnPaste")}</p>}
          <p>{t("app.aidenoise.warnDarktable")}</p>
          <p>{t("app.aidenoise.warnFiles")}</p>
        </div>
        <div className="modal-foot">
          <button className="btn" autoFocus onClick={() => answerInPlace(false)}>
            {t(paste ? "app.aidenoise.warnLeaveOut" : "app.aidenoise.warnKeepDng")}</button>
          <button className="btn primary" onClick={() => answerInPlace(true)}>{t("app.aidenoise.warnAccept")}</button>
        </div>
      </div>
    </div>
  );
}
