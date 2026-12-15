// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The review's progress: one segment per set in display order and, when photos in no set were rejected for blur, a wider last one
// for them, each filled once checked, the stop open in the lightbox outlined. Each segment opens its set in Compare. Shared by the review bar over the grid and the lightbox, so
// both show where the review stands and let the user jump to any set.
import { useId } from "react";
import { BLUR, blurStopState, reviewProgress, setsInOrder, type Stop } from "./cullModel";
import { useCull } from "./cullStore";
import { formatNumber, t } from "./i18n";

// `label` false drops the visible text (the review bar's title already says it); the progress value stays for assistive technology
export function CullSetStrip({ current = null, onOpen, label: showText = true }: { current?: Stop | null; onOpen: (stop: Stop) => void; label?: boolean }) {
  const { plan, numbers, blurChecked } = useCull();
  const labelId = useId();
  if (!plan || plan.sets.length === 0) return null;
  const ordered = setsInOrder(plan.decisions, plan.sets);
  // the Blurry photos stop, when there are any, is one more segment at the end
  const blur = blurStopState(plan.decisions, blurChecked);
  const { done, total } = reviewProgress(plan.sets, blur);
  // in the lightbox the text also names the set that is open
  const checked = t("cull.strip.checked", { done: formatNumber(done), n: total });
  const text = current === BLUR ? `${t("cull.strip.blurry")} · ${checked}`
    : current !== null && numbers.has(current) ? `${t("cull.lightbox.setNo", { n: formatNumber(numbers.get(current)!) })} · ${checked}` : checked;
  return <div className="cull-prog" role="group" aria-labelledby={labelId}>
    <div className={`cull-prog-segs${ordered.length > 60 ? " dense" : ""}`}>
      {ordered.map((s) => {
        const n = formatNumber(numbers.get(s.id) ?? s.id);
        const label = t(s.reviewed ? "cull.strip.setChecked" : "cull.lightbox.setNo", { n });
        return <button key={s.id} type="button" className={`cull-prog-seg${s.reviewed ? " done" : ""}${s.id === current ? " current" : ""}`}
          aria-label={label} title={label} aria-current={s.id === current ? "true" : undefined} onClick={() => onOpen(s.id)} />;
      })}
      {blur !== null && <button type="button" className={`cull-prog-seg blur${blur ? " done" : ""}${current === BLUR ? " current" : ""}`}
        aria-label={t(blur ? "cull.strip.blurryChecked" : "cull.strip.blurry")} title={t(blur ? "cull.strip.blurryChecked" : "cull.strip.blurry")}
        aria-current={current === BLUR ? "true" : undefined} onClick={() => onOpen(BLUR)} />}
    </div>
    {showText ? <span className="cull-prog-text" id={labelId}>{text}</span> : <span className="sr-only" id={labelId}>{text}</span>}
    <span className="sr-only" role="progressbar" aria-labelledby={labelId} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={checked} />
  </div>;
}
