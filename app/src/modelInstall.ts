// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The optional models of Preferences > General as one list: what each is and weighs, all the
// missing ones downloaded in turn after one consent (AllModels.tsx), and the question whether to
// index the library again once a model that library analysis uses has arrived (ReindexPrompt.tsx).
// Page-wide state, so a download goes on and the question comes with Preferences closed.
import { useSyncExternalStore } from "react";
import { commands } from "./commands";
import type { PackInfo, PackState } from "./bindings";
import { getCatalog, indexSource, refresh } from "./catalogStore";
import { isAccelerator } from "./catalogModel";
import { FACE_MODEL } from "./aiModel";
import { t } from "./i18n";

export const SUBJECT_MODEL = "mask-subject-birefnet-lite";
export const LAMA_MODEL = "lama";

export type ModelKey = "clip" | "faces" | "subject" | "lama" | "face" | "eyes";
/** the models that read the whole library; the others work on a photo when asked */
export type LibraryModel = "clip" | "faces";

export type ModelItem = {
  key: ModelKey; name: string; installed: boolean; bytes: number;
  licence: string;
  /** the weights may not be used commercially */
  restricted: boolean;
  /** the license in full, for a model whose text Immage carries */
  text?: () => Promise<string>;
  /** the model's repository, for one it does not */
  repo?: string;
};
export type AllState = {
  running: boolean;
  /** the model being downloaded, and its place among them */
  at: { key: ModelKey; name: string; i: number; n: number } | null;
  failed: { name: string; why: string }[];
  done: number;
};
export type InstallState = { all: AllState; offer: LibraryModel[] | null };

const IDLE: AllState = { running: false, at: null, failed: [], done: 0 };
let state: InstallState = { all: IDLE, offer: null };
const listeners = new Set<() => void>();
const set = (next: Partial<InstallState>) => { state = { ...state, ...next }; listeners.forEach((l) => l()); };
export const getInstall = () => state;
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useInstall = () => useSyncExternalStore(subscribe, getInstall, getInstall);

const message = (e: unknown) => String(e instanceof Error ? e.message : e);
const packReady = (s: PackState) => s === "installed" || s === "updateAvailable";

/** Every model that can run here, and the space free for them (null when not known). */
export async function listModels(): Promise<{ items: ModelItem[]; free: number | null }> {
  const [search, packs, subject, lama, face, eyes] = await Promise.all([
    commands.searchStatus(), commands.packList(), commands.aiModelStatus(SUBJECT_MODEL),
    commands.aiModelStatus(LAMA_MODEL), commands.aiModelStatus(FACE_MODEL), commands.eyesModelStatus(),
  ]);
  const faces = packs.find((p) => p.id === "faces");
  const single = (key: "subject" | "lama" | "face", s: { installed: boolean; bytes: number; download_bytes: number }, size: number) =>
    ({ key, name: t(`aimodels.${key}.name`), installed: s.installed, bytes: s.installed ? s.bytes : s.download_bytes || size });
  const items: ModelItem[] = [
    { key: "clip", name: t("library.clip.title"), installed: search.model_installed, bytes: search.model.bytes,
      licence: "MIT", restricted: false, repo: "https://github.com/openai/CLIP" },
    ...(faces && faces.state !== "unsupported" ? [{ key: "faces" as const, name: t("aimodels.faces.name"), installed: packReady(faces.state),
      bytes: packReady(faces.state) ? faces.bytes : faces.bytes_left || faces.bytes, licence: faces.license, restricted: false, text: () => commands.packLicense("faces") }] : []),
    { ...single("subject", subject, 224_005_088), licence: "MIT", restricted: false, repo: "https://github.com/ZhengPeng7/BiRefNet" },
    { ...single("lama", lama, 208_044_816), licence: t("aimodels.lama.chip"), restricted: true, text: () => Promise.resolve(t("aimodels.lama.licenseText")) },
    { ...single("face", face, 55_793_492), licence: t("aimodels.face.chip"), restricted: true, text: () => Promise.resolve(t("aimodels.face.licenseText")) },
    { key: "eyes", name: t("aimodels.eyes.name"), installed: eyes.installed, bytes: eyes.bytes || 494_000, licence: "MIT", restricted: false, text: () => commands.eyesModelLicense() },
  ];
  return { items, free: faces?.free_bytes ?? null };
}

let stopped = false;
let current: ModelKey | null = null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// a pack's download runs on in the backend after the command has answered
async function installFaces(): Promise<void> {
  const state = async () => (await commands.packList()).find((x) => x.id === "faces")?.state;
  // one started from its own card is waited for
  if (await state() !== "downloading") await commands.packDownload("faces", true);
  // a Stop that came before the download had begun
  if (stopped) await commands.packCancel("faces");
  for (;;) {
    const p = (await commands.packList()).find((x) => x.id === "faces");
    if (!p || packReady(p.state)) return;
    if (p.state !== "downloading") throw new Error(p.error?.detail || t("aimodels.st.stopped"));
    await wait(1000);
  }
}

const install: Record<ModelKey, () => Promise<unknown>> = {
  clip: () => commands.searchModelDownload(true),
  faces: installFaces,
  subject: () => commands.aiModelEnsure(SUBJECT_MODEL),
  lama: () => commands.aiModelEnsure(LAMA_MODEL),
  face: () => commands.aiModelEnsure(FACE_MODEL),
  eyes: () => commands.eyesModelDownload(),
};

/** Downloads each of `items` in turn, the user having agreed to all of them. One that fails does not keep the rest. */
export async function downloadAll(items: ModelItem[]): Promise<void> {
  if (state.all.running) return;
  stopped = false;
  const failed: AllState["failed"] = [], arrived: LibraryModel[] = [];
  let done = 0;
  set({ all: { ...IDLE, running: true } });
  for (const [i, m] of items.entries()) {
    if (stopped) break;
    current = m.key;
    set({ all: { running: true, at: { key: m.key, name: m.name, i: i + 1, n: items.length }, failed, done } });
    try {
      await install[m.key]();
      done++;
      if (m.key === "clip" || m.key === "faces") arrived.push(m.key);
    } catch (e) { if (!stopped) failed.push({ name: m.name, why: message(e) }); }
    window.dispatchEvent(new Event("ai-models-changed"));
  }
  current = null;
  set({ all: { running: false, at: null, failed, done } });
  await offerReindex(arrived);
}

/** No more models after the one being downloaded, which stops too where it can. */
export async function stopAll(): Promise<void> {
  stopped = true;
  if (current === "clip") await commands.searchModelCancel();
  else if (current === "faces") await commands.packCancel("faces");
}

const indexed = () => getCatalog().sources.filter((s) => s.availability.state === "Online" && !isAccelerator(s));

/** A model arrived: asks whether to index again, when there is an indexed folder that answers. */
export async function offerReindex(models: LibraryModel[]): Promise<void> {
  if (!models.length) return;
  await refresh();
  if (!indexed().length) return;
  set({ offer: [...new Set([...(state.offer ?? []), ...models])] });
}
export const dismissOffer = () => set({ offer: null });

/** Looks for new and changed photos in the indexed folders, which also queues what Smart search has not analysed yet, and has People read every photo again. */
export async function reindexFor(models: LibraryModel[]): Promise<void> {
  const { jobs } = getCatalog();
  const busy = (id: number) => Boolean(jobs[id]?.pipeline || jobs[id]?.scan || jobs[id]?.meta);
  for (const s of indexed()) if (!busy(s.source.id)) void indexSource(s.source.id);
  // with People off there is nothing to read again, and no face data is made
  if (models.includes("faces") && (await commands.facesStatus()).enabled) await commands.facesReprocess();
}

/** What a change of the Faces pack's state says: true once a download of a model that was not here ends well. A repair brings back the same model. */
export function arrivals() {
  let before: PackState | null = null, from: PackState | null = null;
  return (next: PackInfo["state"]): boolean => {
    if (next === "downloading" && before !== "downloading") from = before;
    const arrived = before === "downloading" && next === "installed" && from !== "needsRepair";
    before = next;
    return arrived;
  };
}

/** Listens for the Faces model, which three places of the page download. Returns what ends it. */
export function watchFaces(): () => void {
  const arrived = arrivals();
  let off: (() => void) | null = null, gone = false;
  void (async () => {
    const first = (await commands.packList()).find((p) => p.id === "faces");
    if (first) arrived(first.state);
    const { listen } = await import("@tauri-apps/api/event");
    const un = await listen<PackInfo>("pack-state", (e) => {
      // one of several models: asked about once, when they have all been tried
      if (e.payload.id === "faces" && arrived(e.payload.state) && !state.all.running) void offerReindex(["faces"]);
    });
    if (gone) un(); else off = un;
  })().catch(() => { /* no event bridge (a plain browser) */ });
  return () => { gone = true; off?.(); };
}
