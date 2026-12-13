// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The lightbox's inspector while an Auto Cull is under review: why the cull
// decided as it did, in plain words. Folded, one line over the photo (CullStrip);
// opened, a column of a fixed width beside it (CullSide). The buttons to overrule
// it are in the bottom bar (CullDecide). The softest area is outlined over the
// photo by CullOverlay. Hover, focus and press
// only paint (background, outline); nothing here changes a size.
import { Check, CircleMinus, Minus, PanelRightClose, PanelRightOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { commands, type CullChange, type CullDecision, type CullStatus } from "./commands";
import { badgeOf, reasonOf } from "./cullModel";
import { factorText } from "./cullFactor";
import { decideOne } from "./cullEdits";
import { useDecision, useSetNumber } from "./cullStore";
import type { ImageEntry } from "./library";
import { formatNumber, t } from "./i18n";

const pct = (n: number | null) => `${Math.min(100, Math.max(0, (n ?? 0) * 100))}%`;

// the outline of the softest area over the photo's canvas (its box is the photo's)
export function CullOverlay({ decision, show }: { decision?: CullDecision; show: boolean }) {
  const r = decision?.softSpot;
  if (!show || !r) return null;
  return <div className="cull-overlay" aria-hidden="true">
    <div className="cull-region" style={{ left: pct(r.left), top: pct(r.top), width: pct(r.width), height: pct(r.height) }}>
      <span className="cull-region-label">{t(decision?.factors.some((f) => f.id === "crispness" && f.variant === "subject") ? "cull.inspector.subject" : "cull.inspector.softest")}</span>
    </div>
  </div>;
}

// the user's call on one photo, as one review edit (cullEdits.ts): the history keeps it, and a session already
// applied rewrites the library's entries (reported to `onChanges`). An error shows in the review's toast
export async function overrideDecision(d: CullDecision, status: CullStatus, makeBest: boolean | null,
                                onChanges: (changes: CullChange[]) => void) {
  await decideOne(d, status, makeBest, onChanges);
}

// Keep, Reject and Make best for each photo displayed in Culling Preview.
export function CullDecide({ image, onChanges }: { image: ImageEntry; onChanges: (changes: CullChange[]) => void }) {
  const d = useDecision(image.path, image.version);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => { setProblem(""); }, [image.imgid]);
  async function decide(status: CullStatus, makeBest: boolean | null) {
    if (!d || busy) return;
    setBusy(true); setProblem("");
    try { await overrideDecision(d, status, makeBest, onChanges); }
    catch (e) { setProblem(String(e)); }
    finally { setBusy(false); }
  }
  const badge = d ? badgeOf(d) : null;
  // three buttons of one size, all there whatever the photo's state
  return <div className="cull-override cull-decide" role="group" aria-label={`${t("cull.inspector.override")} · ${image.filename}`}>
    <button type="button" className="cull-btn keep" aria-pressed={badge === "keep"} disabled={!d || busy || d.status === "keep"}
            title={t("cull.inspector.keepHint")} onClick={() => void decide("keep", null)}>{t("cull.inspector.keep")} <kbd aria-hidden="true">K</kbd></button>
    <button type="button" className="cull-btn reject" aria-pressed={badge === "reject"} disabled={!d || busy || d.status === "reject"}
            title={t("cull.inspector.rejectHint")} onClick={() => void decide("reject", null)}>{t("cull.inspector.reject")} <kbd aria-hidden="true">X</kbd></button>
    <button type="button" className="cull-btn best" aria-pressed={badge === "best"} disabled={!d || busy || d.best || d.group === null}
            title={d && d.group === null ? t("cull.inspector.bestNone") : t("cull.inspector.bestHint")}
            onClick={() => void decide("keep", true)}>{t("cull.inspector.best")} <kbd aria-hidden="true">B</kbd></button>
    {problem && <span role="alert" className="cull-note warn" title={problem}>{t("cull.inspector.failed")}</span>}
  </div>;
}

function Verdict({ d, setNo }: { d: CullDecision; setNo: number | null }) {
  return <div className="cull-verdict">
    <span className={`cull-tile ${d.status}`} aria-hidden="true">{d.status === "reject" ? <Minus size={18} /> : <Check size={18} />}</span>
    <div className="cull-verdict-text"><h3>{t(`cull.verdict.${badgeOf(d)}`)}</h3>
      <div className="cull-sub">{d.group !== null ? t("cull.inspector.set", { n: formatNumber(setNo ?? d.group) }) : t("cull.inspector.noSet")}
        {d.highlight && d.status === "keep" && ` · ${t("cull.verdict.highlight")}`}{d.applied && ` · ${t("cull.inspector.applied")}`}</div></div>
  </div>;
}

function SoftSwitch({ outline, onOutline }: { outline: boolean; onOutline: (on: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={outline} className="cull-switch"
    onClick={() => onOutline(!outline)}>{t("cull.inspector.showSoft")}<span className="cull-track" aria-hidden="true" /></button>;
}

// The inspector folded to one line over the photo: the verdict, its reason, the softest-area switch and the
// button that opens the full column. It takes the photo's height, not its width
export function CullStrip({ image, outline, onOutline, onOpen }: {
  image: ImageEntry; outline: boolean; onOutline: (on: boolean) => void; onOpen: () => void;
}) {
  const d = useDecision(image.path, image.version);
  const setNo = useSetNumber(d?.group);
  return <section className="cull-strip" aria-label={t("cull.inspector.title")}>
    {d ? <>
      <Verdict d={d} setNo={setNo} />
      <p className="cull-reason" title={t(`cull.reason.${reasonOf(d)}`)}>{t(`cull.reason.${reasonOf(d)}`)}</p>
      {d.softSpot && <SoftSwitch outline={outline} onOutline={onOutline} />}
    </> : <p className="cull-note cull-reason">{t("cull.inspector.noDecision")}</p>}
    <button type="button" className="cull-why" aria-expanded={false} title={t("cull.inspector.expand")} onClick={onOpen}>
      {t("cull.inspector.why")}{d && <span className="cull-count">{formatNumber(d.factors.length)}</span>}
      <PanelRightOpen size={16} aria-hidden="true" /></button>
  </section>;
}

// The inspector opened: why the cull decided as it did, beside the photo
export function CullSide({ image, outline, onOutline, onClose }: {
  image: ImageEntry; outline: boolean; onOutline: (on: boolean) => void; onClose: () => void;
}) {
  const d = useDecision(image.path, image.version);
  const setNo = useSetNumber(d?.group);
  return <aside className="cull-side" aria-label={t("cull.inspector.title")}>
    <div className="cull-head"><h2>{t("cull.inspector.title")}</h2>
      <button type="button" className="tool" aria-expanded={true} aria-label={t("cull.inspector.collapse")} title={t("cull.inspector.collapse")}
        onClick={onClose}><PanelRightClose size={16} aria-hidden="true" /></button></div>
    <section className="cull-pane">
      {d ? <>
        <Verdict d={d} setNo={setNo} />
        <p className="cull-reason">{t(`cull.reason.${reasonOf(d)}`)}</p>
        <h4 className="cull-group">{t("cull.inspector.why")} <span className="cull-count">{formatNumber(d.factors.length)}</span></h4>
        <ul className="cull-factors">
          {d.factors.map((f) => {
            const kind = f.impact === "reject" ? "no" : f.impact === "supporting" ? "ok" : "cx";
            return <li key={f.id}>
              <span className={`cull-glyph ${kind}`} role="img" aria-label={t(`cull.impact.${f.impact === "reject" ? "reject" : f.impact === "supporting" ? "supporting" : "context"}`)}>
                {kind === "no" ? <CircleMinus size={18} /> : kind === "ok" ? <Check size={18} /> : <Minus size={18} />}</span>
              <div><strong>{factorText(f).label}</strong><span className="cull-note">{factorText(f).detail}</span></div>
            </li>;
          })}
        </ul>
        {d.softSpot && <SoftSwitch outline={outline} onOutline={onOutline} />}
        <p className="cull-note cull-keys">{t("cull.inspector.keys")}</p>
      </> : <p className="cull-note">{t("cull.inspector.noDecision")}</p>}
    </section>
  </aside>;
}
