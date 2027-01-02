// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences > General > AI models: the optional model packs that run on this
// computer (the Faces model Auto Cull's face and closed-eyes checks use), the other
// models they need (Select Subject, Eye state), and how much they use.
// `AiModelsView` draws it from plain data (the dev harness can render it with
// fixtures); `AiModelsPrefs` connects it to the pack commands.
// Nothing here downloads without an explicit press: Download opens the consent
// dialog, or its own confirmation for the single-file models.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { commands } from "./commands";
import type { PackId, PackInfo } from "./bindings";
import { PackCard } from "./PackCard";
import { EyesModel, FaceModel, LamaModel, SubjectModel } from "./ModelCard";
import { ClipPrefs } from "./SearchPrefs";
import { AllModels } from "./AllModels";
import { useInstall } from "./modelInstall";
import { PackConsentDialog, PackRemoveDialog } from "./PackDialogs";
import { packView, summaryOf, uiFmt, usePacks, sizeLabel, type ActionId } from "./aiPacks";
import { t } from "./i18n";
import "./aiModels.css";

export type Dialog = { kind: "consent" | "remove"; id: PackId } | null;

export type ViewProps = {
  packs: PackInfo[];
  flash: Partial<Record<PackId, string>>;
  busy: boolean;
  error: string;
  dialog: Dialog;
  onAction: (id: PackId, action: ActionId) => void;
  onShowFolder: () => void;
  onConsent: (id: PackId) => void;
  onRemove: (id: PackId) => void;
  onClose: () => void;
  license: (id: PackId) => Promise<string>;
  /** the panel above the summary (the connected page adds the download of every model) */
  top?: ReactNode;
  /** cards placed first, before the packs */
  first?: ReactNode;
  /** more cards below the packs (the connected page adds the single-file models) */
  extra?: ReactNode;
};

const NAMES: Record<PackId, () => { name: string; does: string; usedFor: string; photos: string; what: string; analysis: string; card: string }> = {
  faces: () => ({
    name: t("aimodels.faces.name"), does: t("aimodels.faces.does"), usedFor: t("aimodels.faces.usedFor"), photos: t("aimodels.faces.photos"),
    what: t("aimodels.faces.what", { n: 2 }), analysis: t("aimodels.faces.analysisName"), card: "ai-models/faces",
  }),
};

export function AiModelsView(p: ViewProps) {
  const sum = summaryOf(p.packs);
  const dialogPack = p.dialog ? p.packs.find((x) => x.id === p.dialog!.id) : undefined;
  return (
    <div className="ai-models" data-pref-card="ai-models">
      <div className="ai-head"><h3>{t("aimodels.title")}</h3></div>
      <p className="ai-lead">{t("aimodels.lead")}</p>
      {p.top}
      <div className="ai-sum" role="group" aria-label={t("aimodels.title")}>
        <div>
          <span className="k">{t("aimodels.sum.installed")}</span>
          <span className="v">{t("aimodels.sum.packs", { n: sum.total, done: sum.installed })}</span>
          <span className="s">{t("aimodels.sum.nothingElse")}</span>
        </div>
        <div>
          <span className="k">{t("aimodels.sum.disk")}</span>
          <span className="v">{sizeLabel(sum.bytes, uiFmt)}</span>
          <span className="s"><button type="button" className="pack-link" disabled={sum.bytes === 0} onClick={p.onShowFolder}>{t("aimodels.sum.showFolder")}</button></span>
        </div>
      </div>
      {p.first}
      {p.packs.map((info) => {
        const copy = NAMES[info.id]();
        const view = packView(info, t, uiFmt, !!p.flash[info.id]);
        return <PackCard key={info.id} info={info} view={view} name={copy.name} does={copy.does} usedFor={copy.usedFor} photos={copy.photos} card={copy.card}
          busy={p.busy} flash={p.flash[info.id] ?? null} onAction={(a) => p.onAction(info.id, a)} />;
      })}
      {p.extra}
      {p.error && <p role="alert" className="prefs-error">{p.error}</p>}
      {p.dialog?.kind === "consent" && dialogPack && <PackConsentDialog info={dialogPack} name={NAMES[dialogPack.id]().name} what={NAMES[dialogPack.id]().what}
        license={() => p.license(dialogPack.id)} onConfirm={() => p.onConsent(dialogPack.id)} onClose={p.onClose} />}
      {p.dialog?.kind === "remove" && dialogPack && <PackRemoveDialog info={dialogPack} name={NAMES[dialogPack.id]().name} analysis={NAMES[dialogPack.id]().analysis}
        onConfirm={() => p.onRemove(dialogPack.id)} onClose={p.onClose} />}
    </div>
  );
}

const FLASH_MS = 6000;

export function AiModelsPrefs() {
  const { all } = useInstall();
  const { packs, error: listError, refresh } = usePacks();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [flash, setFlash] = useState<Partial<Record<PackId, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const showFlash = (id: PackId, text: string) => {
    setFlash((f) => ({ ...f, [id]: text }));
    timers.current.push(setTimeout(() => setFlash((f) => { const { [id]: _gone, ...rest } = f; return rest; }), FLASH_MS));
  };
  const guard = useCallback(async (job: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await job(); } catch (e) { setError(String(e)); } finally {
      setBusy(false);
      void refresh();
      window.dispatchEvent(new Event("ai-models-changed"));
    }
  }, [refresh]);

  const onAction = (id: PackId, action: ActionId) => {
    if (action === "download") setDialog({ kind: "consent", id });
    else if (action === "remove") setDialog({ kind: "remove", id });
    else if (action === "cancel") void commands.packCancel(id).catch((e) => setError(String(e)));
    else if (action === "resume" || action === "repair") void guard(async () => { await commands.packDownload(id, false); });
    else if (action === "removePartial") void guard(async () => { await commands.packRemove(id, true); });
    else if (action === "check") void guard(async () => {
      const r = await commands.packVerify(id);
      showFlash(id, r.failed.length ? t("aimodels.check.bad", { bad: r.failed.length, n: r.files }) : t("aimodels.check.ok", { n: r.files }));
    });
  };
  return <AiModelsView packs={packs ?? []} flash={flash} busy={busy || all.running} error={error || listError} dialog={dialog}
    onAction={onAction}
    onShowFolder={() => { const folder = packs?.find((p) => p.bytes_on_disk > 0)?.folder; if (folder) void revealItemInDir(folder).catch(() => {}); }}
    onConsent={(id) => { setDialog(null); void guard(async () => { await commands.packDownload(id, true); }); }}
    onRemove={(id) => { setDialog(null); void guard(async () => { await commands.packRemove(id, false); }); }}
    onClose={() => setDialog(null)}
    license={(id) => commands.packLicense(id)}
    top={<AllModels />}
    first={<ClipPrefs />}
    extra={<><SubjectModel /><LamaModel /><FaceModel /><EyesModel /></>} />;
}
