// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { ADJUST_KEYS, adjustLetter, trackFraction } from "./adjustMode";
import { fieldText } from "./fieldText";
import { t } from "./i18n";
import { controlById, routedControl, type Values } from "./manifest";

// the bar at the bottom edge of the photo while adjust mode is on: the picked
// slider's label, value and a read-only track, or the letter map when none is
export function AdjustBar({ id, value, typed, usable, values }: {
  id: string | null; value: number; typed: string | null; usable: boolean; values: Values;
}) {
  const c0 = id ? controlById.get(id) : undefined;
  const c = c0 && routedControl(c0, values);
  return (
    <div className="adjust-bar" role="status" aria-label={t("app.adjustMode.bar")}>
      {c ? <>
        <span className="adjust-name">{fieldText(c.label)}</span>
        {usable ? <>
          <span className={`adjust-value${typed !== null ? " typing" : ""}`}>{typed !== null ? typed : c.format(value)}</span>
          <span className="adjust-track"><i style={{ insetInlineStart: `${trackFraction(c, value) * 100}%` }} /></span>
        </> : <span className="adjust-na">{t("app.adjustMode.unavailable")}</span>}
      </> : <>
        <span className="adjust-hint">{t("app.adjustMode.pick")}</span>
        <span className="adjust-map">
          {ADJUST_KEYS.map((k) => (
            <span key={k.code}><kbd>{adjustLetter(k.code)}</kbd>{fieldText(controlById.get(k.id)?.label ?? k.id)}</span>
          ))}
        </span>
      </>}
    </div>
  );
}
