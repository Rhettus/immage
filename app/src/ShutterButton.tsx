// SPDX-License-Identifier: GPL-3.0-or-later
import { Camera, LoaderCircle, Square } from "lucide-react";
import { t } from "./i18n";

// `running`: a capture sequence is under way, so the button stops it;
// `stopping`: the stop was asked for and is being finished
export function ShutterButton({ disabled = false, capturing = false, running = false, stopping = false, badge = false, onClick }: {
  disabled?: boolean;
  capturing?: boolean;
  running?: boolean;
  stopping?: boolean;
  badge?: boolean;
  onClick?: () => void;
}) {
  const label = t(stopping ? "app.tethering.captureStopping" : running ? "app.tethering.captureStop"
    : capturing ? "app.library.omTakingPhoto" : "app.library.omTakePhoto");
  const busy = capturing && !running;
  return <button type="button" className={`om-take-photo${running ? " om-stop-run" : ""}`}
    disabled={running ? stopping : disabled || capturing}
    aria-label={label} aria-busy={busy || stopping} title={label} onClick={onClick}>
    {(busy || stopping) && <LoaderCircle className="analysis-spin" size={19} aria-hidden="true" />}
    {running && !stopping && <Square size={20} fill="currentColor" aria-hidden="true" />}
    {!busy && !running && <Camera size={28} aria-hidden="true" />}
    {badge && !running && <span className="om-shutter-badge" aria-hidden="true" />}
  </button>;
}
