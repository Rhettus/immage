// SPDX-License-Identifier: GPL-3.0-or-later
import { Camera, LoaderCircle } from "lucide-react";
import { t } from "./i18n";

export function ShutterButton({ disabled = false, capturing = false, onClick }: {
  disabled?: boolean;
  capturing?: boolean;
  onClick?: () => void;
}) {
  const label = t(capturing ? "app.library.omTakingPhoto" : "app.library.omTakePhoto");
  return <button type="button" className="om-take-photo" disabled={disabled || capturing}
    aria-label={label} aria-busy={capturing} title={label} onClick={onClick}>
    {capturing && <LoaderCircle className="analysis-spin" size={19} aria-hidden="true" />}
    {!capturing && <Camera size={28} aria-hidden="true" />}
  </button>;
}
