// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the AI Denoise section's status line, under its switch: whether the
// photo's plane is ready, being prepared or waiting its turn (aidenoiseQueue.ts).
// one line of fixed height, so the sliders below never move. the DNG way
// is AiDenoiseMode.tsx's, shown instead of this in DNG mode

import { retry, stop, usePlane } from "./aidenoiseQueue";
import { t } from "./i18n";

type Props = {
  imgid: number | null;
  on: boolean;
  profiled: boolean;     // Profiled Denoise is also on
};

export function AiDenoiseStatus({ imgid, on, profiled }: Props) {
  const plane = usePlane(imgid);
  let text: string;
  let tone = "";
  let done: number | null = null;
  let looking = false;   // asking the engine whether the photo is prepared
  if (!on) text = t("app.aidenoise.off");
  else switch (plane.kind) {
    case "ready": text = t("app.aidenoise.ready"); tone = "ok"; break;
    case "waiting": text = t("app.aidenoise.waiting"); break;
    case "preparing":
      done = plane.done;
      text = t("app.aidenoise.preparingPct", { pct: Math.round(plane.done * 100) });
      break;
    case "failed": text = t("app.aidenoise.failed"); tone = "bad"; break;
    case "stopped": text = t("app.aidenoise.stopped"); break;
    case "unsupported": text = t("app.aidenoise.unsupported"); tone = "bad"; break;
    default: text = t("app.aidenoise.checking"); looking = true;
  }
  return (
    <div className="aidn">
      <div className={`aidn-status ${tone}`} role="status" title={plane.kind === "failed" ? plane.error : undefined}>
        <span className="aidn-text">{text}</span>
        {on && plane.kind === "failed" && imgid != null && (
          <button className="btn small" onClick={() => retry(imgid)}>{t("app.aidenoise.retry")}</button>
        )}
        {on && plane.kind === "stopped" && imgid != null && (
          <button className="btn small" onClick={() => retry(imgid)}>{t("app.aidenoise.prepare")}</button>
        )}
        {on && (plane.kind === "waiting" || plane.kind === "preparing") && imgid != null && (
          <button className="btn small" onClick={() => stop(imgid)}>{t("app.aidenoise.stop")}</button>
        )}
        {looking
          ? <span className="aidn-bar on looking" aria-hidden="true"><span /></span>
          : <span className={`aidn-bar${done === null ? "" : " on"}`} aria-hidden="true">
              <span style={{ transform: `scaleX(${done ?? 0})`, opacity: done === null ? 0 : 1 }} />
            </span>}
      </div>
      {/* the reason, as the activity line has it: a model that did not
          download, a photo that cannot be read */}
      {on && plane.kind === "failed" && plane.error && (
        <div className="note-plain aidn-hint aidn-error">{plane.error}</div>
      )}
      {on && profiled && <div className="note-plain aidn-hint">{t("app.aidenoise.withProfiled")}</div>}
    </div>
  );
}
