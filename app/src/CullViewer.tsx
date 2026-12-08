// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The open set's viewer: a band of a fixed height under the set's header with the frame at the grid's cursor
// large, that frame's actions on the left and the set's on the right. The set's tile grid below it lists
// every frame (its rejects too), so the viewer needs no frame list of its own. Nothing here changes size with
// what it shows: the picture sits in a box of its own, and the right column scrolls inside the band.
import { Check, MoreHorizontal, Star, X } from "lucide-react";
import { useMemo } from "react";
import { FrameImage } from "./FrameImage";
import type { CullDecision } from "./commands";
import { confirmNext, decide, makeBest } from "./cullEdits";
import { badgeOf, exifSeconds, viewerFrames } from "./cullModel";
import { decisionKey } from "./cullModel";
import { openMenu, useCull } from "./cullStore";
import { formatDate, formatNumber, t } from "./i18n";
import type { ImageEntry } from "./library";
import { keys } from "./keys";

// how a frame differs from the proposal, as the caption says it
function caption(d: CullDecision): string {
  if (!d.edited) return t("cull.viewer.proposed");
  if (d.status !== d.proposed) return t(d.proposed === "reject" ? "cull.viewer.wasReject" : "cull.viewer.wasKeep");
  if (d.best !== !!d.proposedBest) return t(d.best ? "cull.viewer.wasBestNot" : "cull.viewer.wasBest");
  return t(d.proposedGroup != null ? "cull.viewer.wasSet" : "cull.viewer.wasSingle");
}

const Key = ({ k }: { k: string }) => <kbd aria-hidden="true">{keys(k)}</kbd>;

export function ViewerRow({ set, number, entries, style }: {
  set: number; number: number; entries: ReadonlyMap<number, ImageEntry>; style: React.CSSProperties;
}) {
  const { decisions, cursor, sets, applying } = useCull();
  const rec = sets.get(set);
  const frames = useMemo(
    () => viewerFrames([...entries.values()], decisions, set, (i) => exifSeconds(i.exif?.datetime)),
    [entries, decisions, set]);
  // the frame at the cursor, else the set's best (the first of the list)
  const shown = frames.find((f) => f.imgid === cursor) ?? frames[0];
  const d = shown ? decisions.get(decisionKey(shown.path, shown.version)) : undefined;
  const at = shown ? frames.indexOf(shown) : -1;
  const off = !d || !!applying;
  const badge = d ? badgeOf(d) : null;
  const total = frames.length;
  const when = shown ? exifSeconds(shown.exif?.datetime) : null;
  const choice = !d ? "" : d.status === "reject" ? "reject" : d.best ? "best" : "keep";
  const label = t("cull.viewer.decision");
  // one three-way control: Reject, Keep or Best for the frame at the cursor
  const pick = (to: "reject" | "keep" | "best") => {
    if (!d || to === choice) return;
    if (to === "best") void makeBest(d.id); else void decide([d.id], to);
  };
  const radio = (e: React.KeyboardEvent) => {
    const order = ["reject", "keep", "best"] as const;
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!by) return;
    // the grid's own arrows step frames: inside the control they choose
    e.preventDefault(); e.stopPropagation();
    const to = order[Math.min(2, Math.max(0, order.indexOf(choice as "keep") + by))];
    pick(to);
    e.currentTarget.querySelector<HTMLElement>(`[data-d="${to}"]`)?.focus();
  };
  return <div className="cg-viewer" style={style} role="group" aria-label={t("cull.viewer.label", { n: formatNumber(number) })} data-band={`viewer:${set}`}>
    <div className="cgv-main">
      <div className={`cgv-box${badge === "best" ? " best" : ""}${badge === "reject" ? " reject" : ""}`}>
        <FrameImage photo={shown} edge={1800} label={shown?.filename ?? ""} />
        {badge && <span className={`cull-badge ${badge}`} aria-hidden="true">
          <span>{{ best: "★", keep: "✓", reject: "✕" }[badge]}</span><span> {t(`cull.badge.${badge}`)}</span></span>}
        {d && <span className={`cgv-caption${d.edited ? " yours" : ""}`}>{caption(d)}</span>}
      </div>
      <p className="cgv-info">
        <strong title={shown?.filename}>{shown?.filename ?? ""}</strong>
        {total > 0 && <span>{t("cull.viewer.frame", { at: formatNumber(at + 1), total: formatNumber(total) })}</span>}
        {when !== null && <span>{formatDate(when * 1000, { timeZone: "UTC", timeStyle: "medium" })}</span>}
        {d && <span>{t("cull.compare.crispness", { n: formatNumber(Math.round(d.reading.crispness ?? 0)) })}</span>}
      </p>
    </div>
    <div className="cgv-side">
      <div className="cgv-seg" role="radiogroup" aria-label={label} onKeyDown={radio}>
        {([["reject", X, "X"], ["keep", Check, "P"], ["best", Star, "B"]] as const).map(([k, Icon, key]) =>
          <button key={k} type="button" role="radio" data-d={k} aria-checked={choice === k} aria-keyshortcuts={key} tabIndex={choice === k || (!choice && k === "keep") ? 0 : -1}
                  className={`cgv-seg-${k}${choice === k ? " on" : ""}`} disabled={off} onClick={() => pick(k)}>
            <Icon size={16} aria-hidden="true" />{{ reject: t("cull.viewer.reject"), keep: t("cull.viewer.keep"), best: t("cull.viewer.best") }[k]}</button>)}
      </div>
      <button type="button" className="cgv-confirm" aria-keyshortcuts="Control+Enter Meta+Enter" disabled={!!applying} onClick={() => void confirmNext()}>
        {t(rec?.reviewed ? "cull.viewer.confirmed" : "cull.review.confirmNext")} <kbd aria-hidden="true">{keys("⌘↩")}</kbd></button>
      <button type="button" className="cgv-more" aria-haspopup="menu" aria-keyshortcuts="/" disabled={!!applying}
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); openMenu({ kind: "more", x: r.left, y: r.bottom + 4, opener: e.currentTarget }); }}>
        <MoreHorizontal size={16} aria-hidden="true" />{t("cull.viewer.more")} <kbd aria-hidden="true">/</kbd></button>
    </div>
    <p className="cgv-hint">
      <span><kbd>←</kbd><kbd>→</kbd> {t("cull.hint.frame")}</span><span><kbd>P</kbd> {t("cull.hint.keep")}</span><span><kbd>X</kbd> {t("cull.hint.reject")}</span>
      <span><kbd>B</kbd> {t("cull.hint.best")}</span><span><kbd>{keys("⌘↩")}</kbd> {t("cull.hint.confirm")}</span><span>{t("cull.hint.more")}</span></p>
  </div>;
}
