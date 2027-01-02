// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Select Subject model (BiRefNet lite) in Preferences > General > AI models. It is not a pack: the editor's
// AI masks and Auto Cull's Subject focus share the one file, which the engine finds by its id. It is drawn as a
// pack card so the page reads as one list, with its uses spelled out. Nothing downloads without the press on
// Download and its confirmation; a cull never fetches it on its own.
import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "./commands";
import type { AiModelStatus } from "./bindings";
import { PillIconSvg } from "./PackCard";
import { sizeLabel, uiFmt } from "./aiPacks";
import { t } from "./i18n";
import { FACE_MODEL } from "./aiModel";
import { LAMA_MODEL, SUBJECT_MODEL, useInstall } from "./modelInstall";

type Phase = "idle" | "confirm" | "downloading" | "removing";

// which model a card is for: its text keys (`aimodels.<kind>.*`), the size before it is known, and its original repository
export type Kind = "subject" | "eyes" | "lama" | "face";
const KINDS: Record<Kind, { size: number; repo: string; licence?: string; licenceKey?: string }> = {
  subject: { size: 224_005_088, repo: "https://github.com/ZhengPeng7/BiRefNet", licence: "MIT" },
  eyes: { size: 494_000, repo: "https://github.com/PINTO0309/OCEC", licence: "MIT" },
  lama: { size: 208_044_816, repo: "https://github.com/advimman/lama", licenceKey: "aimodels.lama.chip" },
  face: { size: 55_793_492, repo: "https://github.com/yakhyo/face-parsing", licenceKey: "aimodels.face.chip" },
};

export function SubjectModelCard({ kind = "subject", detector = true, status, phase, busy = false, error, license, onDownload, onConfirm, onCancel, onRemove }: {
  kind?: Kind;
  /** the eye model reads the eyes of the faces the Faces model finds; without that model it has nothing to read */
  detector?: boolean;
  /** the license text, read when "Read the license" is pressed (a card whose model ships its text) */
  license?: () => Promise<string>;
  status: AiModelStatus | null;
  phase: Phase;
  /** true while a batch download of all models is running */
  busy?: boolean;
  error: string;
  onDownload: () => void; onConfirm: () => void; onCancel: () => void; onRemove: () => void;
}) {
  const installed = !!status?.installed;
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const readLicense = () => {
    if (text != null) { setText(null); return; }
    license?.().then(setText, () => setFailed(true));
  };
  const size = sizeLabel(installed ? status!.bytes : (status?.download_bytes || KINDS[kind].size), uiFmt);
  const licence = KINDS[kind].licenceKey ? t(KINDS[kind].licenceKey!) : KINDS[kind].licence!;
  const licenceTitle = kind === "lama" || kind === "face" ? t(`aimodels.${kind}.licence`)
    : t(kind === "eyes" ? "aimodels.eyes.licence" : "aimodels.licence", { name: licence });
  const downloading = phase === "downloading";
  const pill = downloading ? { kind: "prog", icon: "spinner" as const, text: t(`aimodels.${kind}.downloading`) }
    : installed ? { kind: "ok", icon: "check" as const, text: t("aimodels.st.installed") }
    : { kind: "off", icon: "dashed" as const, text: t("aimodels.st.notInstalled") };
  const message = error ? error
    : phase === "confirm" ? t(`aimodels.${kind}.confirm`, { size })
    : downloading ? t(`aimodels.${kind}.wait`)
    : installed && !detector ? t(`aimodels.${kind}.noDetector`)
    : installed ? t(`aimodels.${kind}.ready`) : t(`aimodels.${kind}.missing`);
  return (
    <section className="pack" data-pref-card={`ai-models/${kind}`} data-pack={kind} data-state={installed ? "installed" : "none"}>
      <div className="pack-h">
        <div className="pack-t">
          <h5>{t(`aimodels.${kind}.name`)}</h5>
          <a className="pack-chip pack-chip-link" href={KINDS[kind].repo} onClick={(e) => { e.preventDefault(); void openUrl(KINDS[kind].repo); }} title={licenceTitle}>{licence}</a>
          <span className="pack-chip">{size}</span>
        </div>
        <span className={`pack-st ${pill.kind}`} role="status"><PillIconSvg icon={pill.icon} /><span className="pack-st-text">{pill.text}</span></span>
      </div>
      <dl className="pack-dl">
        <dt>{t("aimodels.whatItDoes")}</dt><dd>{t(`aimodels.${kind}.does`)}</dd>
        <dt>{t("aimodels.usedFor")}</dt><dd>{t(`aimodels.${kind}.usedFor`)}</dd>
        <dt>{t("aimodels.whatHappens")}</dt><dd className="quiet">{t(`aimodels.${kind}.photos`)}</dd>
        {license && <><dt>{t("aimodels.consent.license")}</dt>
          <dd>{licence} <button type="button" className="pack-link" onClick={readLicense} aria-expanded={text != null}>{t("aimodels.consent.readLicense")}</button>
            {failed && <span className="pack-bad"> {t("aimodels.consent.licenseFailed")}</span>}
            {text != null && <pre className="pack-license" tabIndex={0}>{text}</pre>}</dd></>}
      </dl>
      <div className="pack-slot" data-tone={error ? "bad" : "plain"}>
        <div className="pack-msg" role={error ? "alert" : undefined}><span className="pack-msg-text">{message}</span><span className="pack-msg-right" /></div>
        <div className="pack-bar" aria-hidden="true"><i style={{ width: "0%" }} /></div>
      </div>
      <div className="pack-acts">
        <span className="pack-acts-grow" />
        {phase === "confirm" && <>
          <button className="btn small pack-btn" onClick={onCancel}>{t(`aimodels.${kind}.cancel`)}</button>
          <button className="btn small pack-btn primary" disabled={busy} onClick={onConfirm}>{t(`aimodels.${kind}.confirmButton`, { size })}</button>
        </>}
        {phase !== "confirm" && !installed && <button className="btn small pack-btn primary" disabled={downloading || busy} onClick={onDownload}>{t(`aimodels.${kind}.download`, { size })}</button>}
        {phase !== "confirm" && installed && <button className="btn small pack-btn" disabled={phase === "removing" || busy} onClick={onRemove}>{t(`aimodels.${kind}.remove`)}</button>}
      </div>
    </section>
  );
}

export function EyesModel() {
  const { all } = useInstall();
  const [status, setStatus] = useState<AiModelStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [detector, setDetector] = useState(true);
  const [error, setError] = useState("");
  const refresh = useCallback(() => commands.eyesModelStatus().then((r) => { setDetector(r.detector); setStatus({ installed: r.installed, bytes: r.bytes, download_bytes: 0 }); }).catch((e) => setError(String(e))), []);
  useEffect(() => { void refresh(); }, [refresh]);
  // downloaded with the others, from the top of the page
  useEffect(() => { window.addEventListener("ai-models-changed", refresh); return () => window.removeEventListener("ai-models-changed", refresh); }, [refresh]);
  const done = () => {
    setPhase("idle");
    void refresh();
    window.dispatchEvent(new Event("ai-models-changed"));
  };
  const effectivePhase: Phase = all.running && all.at?.key === "eyes" ? "downloading" : phase;
  return <SubjectModelCard kind="eyes" detector={detector} status={status} phase={effectivePhase} busy={all.running} error={error} license={() => commands.eyesModelLicense()}
    onDownload={() => { setError(""); setPhase("confirm"); }}
    onCancel={() => setPhase("idle")}
    onConfirm={() => { setPhase("downloading"); setError(""); void commands.eyesModelDownload().catch((e) => setError(String(e))).finally(done); }}
    onRemove={() => { setPhase("removing"); setError(""); void commands.eyesModelRemove().catch((e) => setError(String(e))).finally(done); }} />;
}

export function SubjectModel() {
  const { all } = useInstall();
  const [status, setStatus] = useState<AiModelStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const refresh = useCallback(() => commands.aiModelStatus(SUBJECT_MODEL).then(setStatus).catch((e) => setError(String(e))), []);
  useEffect(() => {
    void refresh();
    // the editor's masks can install it too: follow that
    const un = listen<{ id: string; stage: string }>("ai-model", (e) => { if (e.payload.id === SUBJECT_MODEL && e.payload.stage === "ready") void refresh(); });
    window.addEventListener("ai-models-changed", refresh);
    return () => { void un.then((f) => f()); window.removeEventListener("ai-models-changed", refresh); };
  }, [refresh]);
  const done = () => {
    setPhase("idle");
    void refresh();
    window.dispatchEvent(new Event("ai-models-changed"));
  };
  const effectivePhase: Phase = all.running && all.at?.key === "subject" ? "downloading" : phase;
  return <SubjectModelCard status={status} phase={effectivePhase} busy={all.running} error={error}
    onDownload={() => { setError(""); setPhase("confirm"); }}
    onCancel={() => setPhase("idle")}
    onConfirm={() => { setPhase("downloading"); setError(""); void commands.aiModelEnsure(SUBJECT_MODEL).catch((e) => setError(String(e))).finally(done); }}
    onRemove={() => { setPhase("removing"); setError(""); void commands.aiModelRemove(SUBJECT_MODEL).catch((e) => setError(String(e))).finally(done); }} />;
}

// a model whose weights carry terms the user agrees to here: downloaded only
// after this card's confirmation, never by the tool that uses it (Heal's
// generative removal, the mask menu's Face)
function ConsentModel({ kind, id }: { kind: "lama" | "face"; id: string }) {
  const { all } = useInstall();
  const [status, setStatus] = useState<AiModelStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const refresh = useCallback(() => commands.aiModelStatus(id).then(setStatus).catch((e) => setError(String(e))), [id]);
  useEffect(() => {
    void refresh();
    const un = listen<{ id: string; stage: string }>("ai-model", (e) => { if (e.payload.id === id && e.payload.stage === "ready") void refresh(); });
    window.addEventListener("ai-models-changed", refresh);
    return () => { void un.then((f) => f()); window.removeEventListener("ai-models-changed", refresh); };
  }, [refresh, id]);
  const done = () => {
    setPhase("idle");
    void refresh();
    window.dispatchEvent(new Event("ai-models-changed"));
  };
  const effectivePhase: Phase = all.running && all.at?.key === kind ? "downloading" : phase;
  return <SubjectModelCard kind={kind} status={status} phase={effectivePhase} busy={all.running} error={error}
    license={() => Promise.resolve(t(`aimodels.${kind}.licenseText`))}
    onDownload={() => { setError(""); setPhase("confirm"); }}
    onCancel={() => setPhase("idle")}
    onConfirm={() => { setPhase("downloading"); setError(""); void commands.aiModelEnsure(id).catch((e) => setError(String(e))).finally(done); }}
    onRemove={() => { setPhase("removing"); setError(""); void commands.aiModelRemove(id).catch((e) => setError(String(e))).finally(done); }} />;
}

export function LamaModel() {
  return <ConsentModel kind="lama" id={LAMA_MODEL} />;
}

export function FaceModel() {
  return <ConsentModel kind="face" id={FACE_MODEL} />;
}
