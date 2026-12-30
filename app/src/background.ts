// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// work running in the background, for the activity lines under the photo:
// exports, which the Export dialog starts and leaves, and HDR and Panorama
// Merge, on the engine's export thread, and AI Denoise on its thread, while
// the photo is edited. each shows its progress, then what it did: for a
// while, or until dismissed when anything went wrong
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { loadCullLearn } from "./cullLearn";
import { commands, type CullPlan, type CullScope, type CullSettings, type ExportReply } from "./commands";
import { formatNumber, t } from "./i18n";
import { outputErrorText } from "./exportResult";
import { cullState, endFill, markMeasured, setCull, setFillJob } from "./cullStore";
import { addMark, applyNext, applyStart, finishOf, type ApplyEvent, type ApplyKind, type FinishKind } from "./cullModel";
import { askNotifyPermission, notifyCullEnded, type NotifyApi } from "./cullNotify";
import { UserAttentionType, getCurrentWindow } from "@tauri-apps/api/window";

export type Action = { label: string; run: () => void };

export type Job = {
  id: number;
  what: string;            // "Exporting", "Uploading"..., translated
  done: number;
  total: number;           // 0 for work with no count, as a denoise
  stage: string | null;    // past the count, as a panorama's "blending"
  cancel: "export" | "merge" | "move" | "cull" | "faces" | "trip" | "geotag" | null;   // the kind of command that stops it, if any
  stopping: boolean;
  summary: string | null;  // set once it is over
  failed: boolean;
  action: Action | null;   // offered with the summary, as Open
};

// what a job did, and whether all went well
export type Outcome = { text: string; ok: boolean; action?: Action };

let jobs: Job[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const update = (id: number, change: Partial<Job>) => {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...change } : j));
  emit();
};

// unique while the page runs, and across a reload while an older page's
// export still runs in Rust
let next = Date.now();

export const nextJobId = () => next++;

const start = (what: string, total: number, cancel: Job["cancel"]) => {
  const id = nextJobId();
  jobs = [...jobs, { id, what, done: 0, total, stage: null, cancel, stopping: false, summary: null, failed: false,
                     action: null }];
  emit();
  return id;
};

const track = async <R,>(id: number, run: () => Promise<R>, summarize: (r: R) => Outcome | null,
                         failed: string, stopped?: string): Promise<R | null> => {
  try {
    const r = await run();
    const s = summarize(r);
    // nothing to report (a print's save dialog cancelled): the job leaves quietly
    if (!s) {
      dismissJob(id);
      return r;
    }
    update(id, { summary: s.text, failed: !s.ok, action: s.action ?? null });
    return r;
  } catch (e) {
    // a merge stopped from its Stop answers so (main.c, _merge_step)
    if (String(e) === "stopped") {
      update(id, { summary: stopped ?? t("app.status.jobStopped", { what: jobs.find((j) => j.id === id)?.what ?? t("app.status.jobFallback") }), failed: false });
      return null;
    }
    // an engine that exited meanwhile is restarted; the rest of the job is not resumed
    update(id, { summary: `${failed}: ${outputErrorText(e)}`, failed: true });
    return null;
  }
};

let progress: Promise<unknown> | null = null;
const afterRender = new Map<number, string>();

// `denoise`: a photo's AI Denoise prepared before it exports (export_cmds.rs),
// its share done
const listenForExports = () => progress ??= listen<{ job: number; done: number; total: number; denoise?: number }>(
  "export-progress", ({ payload: { job, done, total, denoise } }) => {
    const finishing = afterRender.get(job);
    const stage = typeof denoise === "number"
      ? t("app.aidenoise.exportStage", { pct: Math.round(denoise * 100) }) : null;
    update(job, finishing && done === total ? { what: finishing, done, total: 0, stage: null } : { done, stage });
  });

// runs `run`, which starts export_images under the job number it is given,
// as job `what` of `total` images, and returns its result; `summarize` says
// what it did
export async function runExport(what: string, total: number, run: (job: number) => Promise<ExportReply>,
                                summarize: (r: ExportReply) => Outcome): Promise<ExportReply | null> {
  await listenForExports();
  const id = start(what, total, "export");
  return track(id, () => run(id), summarize, t("dialogs.export.job.failed"));
}

export async function runRenderedEditIn<R>(what: string, total: number, finishing: string,
                                           run: (job: number) => Promise<R>,
                                           summarize: (r: R) => Outcome | null, failed: string): Promise<R | null> {
  await listenForExports();
  const id = start(what, total, null);
  afterRender.set(id, finishing);
  try {
    return await track(id, () => run(id), summarize, failed);
  } finally {
    afterRender.delete(id);
  }
}

let merging: Promise<unknown> | null = null;
const mergeCreated = new Map<number, (path: string, imgid?: number, request?: number) => void>();

// runs `run`, which starts a merge command (hdr_merge, pano_merge, print_sheet)
// under the job number it is given, as job `what` of `total` photos: their
// count as the engine reads them, then the
// merge's own stages, which the engine names and counts (main.c,
// _merge_report). past its last stop it can no longer be stopped
export async function runMerge<R>(what: string, total: number, run: (job: number, hideStop: () => void) => Promise<R>,
                                  summarize: (r: R) => Outcome | null, failed: string,
                                  created?: (path: string, imgid?: number, request?: number) => void): Promise<R | null> {
  merging ??= listen<{ job: number; done: number; total: number; stage: string; last: boolean;
                       path?: string; imgid?: number; request?: number }>("merge-progress",
    (e) => {
      const { job, done, total, stage, last, path, imgid, request } = e.payload;
      const progressLabel =
        stage === "baseline" ? t("dialogs.common.preparing")
        : stage === "denoise" ? t("dialogs.denoise.title")
        : stage === "inference" ? t("fields.heal.generative.busy")
        : stage === "write" || stage === "publish" || stage === "import" || stage === "inherit" ? t("dialogs.common.saving")
        : stage === "photos" || stage === "created" ? null : stage;
      update(job, { done, total, stage: progressLabel?.replace(/…$/, "") ?? null,
                    ...(last || stage === "created" ? { cancel: null } : {}) });
      // A generated file becomes visible at publication, before import and
      // history inheritance finish. The optional callback is per job: the
      // listener itself is shared by every merge for the page's lifetime.
      if (stage === "created" && path) mergeCreated.get(job)?.(path, imgid, request);
    });
  await merging;
  const id = start(what, total, "merge");
  if (created) mergeCreated.set(id, created);
  try {
    return await track(id, () => run(id, () => update(id, { cancel: null })), summarize, failed);
  } finally {
    mergeCreated.delete(id);
  }
}

let moving: Promise<unknown> | null = null;

// a size as the activity line shows it
export const bytesText = (n: number) => {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let u = 0;
  while (n >= 1000 && u < units.length - 1) { n /= 1000; u++; }
  return u ? `${n.toFixed(n < 10 ? 1 : 0)} ${units[u]}` : `${n} bytes`;
};

// runs `run`, which starts move_files under the job number it is given,
// as job `what` of `total` photos: the bar follows the bytes copied
// (move_cmds.rs, "move-progress")
export async function runMove<R>(what: string, total: number, run: (job: number) => Promise<R>,
                                 summarize: (r: R) => Outcome | null, failed: string): Promise<R | null> {
  const id = start(what, total, "move");
  moving ??= listen<{ job: number; done: number; total: number; bytes: number; bytesTotal: number; phase?: string }>("move-progress",
    (e) => {
      const { job, done, total, bytes, bytesTotal, phase } = e.payload;
      const count = t("dialogs.folderMove.progress", {
        current: formatNumber(Math.min(done, total)), total: formatNumber(total),
      });
      const size = bytesTotal ? t("dialogs.folderMove.progress", { current: bytesText(bytes), total: bytesText(bytesTotal) }) : "";
      const label = phase === "removing" ? t("dialogs.folderMove.removingPhase")
        : phase === "copying" ? t("dialogs.folderMove.copyingPhase") : "";
      update(job, { done: bytesTotal ? bytes : done, total: bytesTotal || total,
                    stage: [label, count, size].filter(Boolean).join(" · ") });
    });
  return track(id, async () => { await moving; return run(id); }, summarize, failed);
}

let culling: Promise<unknown> | null = null;
const cullWarnings = new Map<number, string[]>();

const cullWarningStage = (job: number, stage: string | null) => {
  const warnings = cullWarnings.get(job) ?? [];
  return [...warnings, stage].filter(Boolean).join(" · ") || null;
};

// the app's window and notifications for notifyCullEnded; the permissions are in capabilities/default.json
const notifyApi = (): NotifyApi => {
  const w = getCurrentWindow();
  return {
    isFocused: () => w.isFocused(),
    requestAttention: () => w.requestUserAttention(UserAttentionType.Informational),
    permitted: async () => (await import("@tauri-apps/plugin-notification")).isPermissionGranted(),
    send: async (title, body, icon) => { (await import("@tauri-apps/plugin-notification")).sendNotification({ title, body, ...(icon ? { icon } : {}) }); },
    // Linux shows an icon given by file path; the bundled icon.png (tauri.conf.json resources) is a real file next to the
    // app in dev, installed and AppImage runs alike. macOS and Windows take the app's own icon.
    icon: async () => navigator.userAgent.includes("Linux") ? (await import("@tauri-apps/api/path")).resolveResource("icon.png") : undefined,
  };
};

// an Auto Cull of `scope` as job `what`: the activity line names the photo being
// measured (cull-run-progress) and Stop cancels it, which stores nothing. Resolves
// with the plan, or null when it was stopped (`stopped` is the line) or failed
export async function runCull(what: string, scope: CullScope, settings: CullSettings, groupingStage: string,
                              summarize: (r: CullPlan) => Outcome, failed: string, stopped: string): Promise<CullPlan | null> {
  culling ??= listen<{ job: number; stage: string; done: number; total: number; file: string; path?: string }>("cull-run-progress",
    (e) => {
      const { job, stage, done, total, file, path } = e.payload;
      if (stage === "analyzing" && file) markMeasured(file, path, job);
      const current = stage === "grouping" ? groupingStage : stage === "waiting" ? t("cull.stage.paused") : stage === "eyes" ? t("cull.stage.eyes", { file }) : file || null;
      update(job, { done, total, stage: cullWarningStage(job, current) });
      const p = cullState().progress;
      if (p && p.job === job) {
        const now = Date.now();
        const startsEyes = stage === "eyes" && p.eyes === undefined;
        const marks = stage === "waiting" || stage === "grouping"
          ? p.marks
          : addMark(startsEyes ? undefined : p.marks, now, done);
        setCull({ progress: { ...p, done, total, grouping: stage === "grouping", eyes: startsEyes ? now : p.eyes, marks } });
      }
    });
  // the progress line shows the run from this moment, however the rest goes
  void askNotifyPermission();
  const startedAt = Date.now();
  setCull({ running: true, notice: null, progress: { job: 0, done: 0, total: scope.items.length, grouping: false, startedAt, stopping: false, marks: [[startedAt, 0]] } });
  let id = 0;
  let plan: CullPlan | null = null;
  try {
    try { await culling; } catch { /* no live counts; the run still goes */ }
    id = start(what, scope.items.length, "cull");
    cullWarnings.set(id, []);
    const p = cullState().progress;
    if (p) setCull({ progress: { ...p, job: id } });
    setFillJob(id);
    plan = await track(id, async () => {
      // the subject check needs the Faces or the Select Subject model, which Preferences > General > AI models downloads and a
      // cull never does: without it the run goes on judging the whole frame, and says so
      let run = settings;
      if (run.rejectBlurry !== false && run.subjectFocus !== "off") {
        // faces are asked first and the subject mask second (cull_cmds.rs `subject_reading`), so either model is enough
        const [mask, faces] = await Promise.all([
          commands.aiModelStatus("mask-subject-birefnet-lite").then((m) => m.installed, () => false),
          commands.eyesModelStatus().then((m) => m.detector, () => false),
        ]);
        if (!mask && !faces) {
          run = { ...run, subjectFocus: "off" };
          cullWarnings.get(id)?.push(t("cull.stage.noModel"));
          update(id, { stage: cullWarningStage(id, null) });
        }
      }
      // closed eyes need the Faces model and the eye model: without them the run goes on without that check, and says so
      if (run.rejectClosedEyes) {
        const have = await commands.eyesModelStatus().then((m) => m.installed && m.detector, () => false);
        if (!have) {
          run = { ...run, rejectClosedEyes: false };
          cullWarnings.get(id)?.push(t("cull.stage.noEyes"));
          update(id, { stage: cullWarningStage(id, null) });
        }
      }
      try { return await commands.cullPlan(id, scope, run, loadCullLearn()); }
      catch (e) { throw String(e) === "cancelled" ? "stopped" : e; }
    }, summarize, failed, stopped);
    return plan;
  } finally {
    // never left running: a stop, an error or a dropped event all end here
    endFill();
    const warnings = cullWarnings.get(id) ?? [];
    const j = jobs.find((x) => x.id === id);
    const summary = warnings.length && j?.summary ? [...warnings, j.summary].join(" · ") : j?.summary;
    if (summary !== j?.summary) update(id, { summary });
    const kind: FinishKind = plan ? "done" : j?.failed ? "failed" : "stopped";
    setCull({ running: false, progress: null, notice: summary ? finishOf(kind, summary, plan, Date.now()) : null });
    // the result stays in the progress line and the card's note; a window in the background is also flashed and notified
    if (j?.summary) {
      const body = kind === "done" && plan
        ? t("cull.notify.body.done", { keep: formatNumber(plan.session.keepCount), reject: formatNumber(plan.session.rejectCount), scope: scope.label })
        : t(`cull.notify.body.${kind}`, { scope: scope.label });
      void notifyCullEnded(notifyApi(), t(`cull.notify.title.${kind}`), body);
    }
    cullWarnings.delete(id);
  }
}

let applyListener: Promise<unknown> | null = null;

// an Apply or Undo of `session` (`call`): the card shows its stage and count
// from the moment it is asked for, and from `cull-apply-progress` after that.
// Cleared in one place, whatever the end. It cannot be stopped: a half-applied
// session could only be undone, and the run is seconds
export async function runCullApply<R>(session: number, kind: ApplyKind, call: () => Promise<R>): Promise<R> {
  setCull({ applying: applyStart(session, kind, Date.now()) });
  try {
    applyListener ??= listen<ApplyEvent>("cull-apply-progress",
      (e) => setCull({ applying: applyNext(cullState().applying, e.payload, Date.now()) }));
    try { await applyListener; } catch { /* no live counts; the run still goes */ }
    return await call();
  } finally {
    setCull({ applying: null });
  }
}

// Stop on the Culling card or the grid's pill: the same as the activity line's
export function stopCull() {
  const p = cullState().progress;
  const job = p && jobs.find((j) => j.id === p.job);
  if (!p || !job || p.stopping) return;
  setCull({ progress: { ...p, stopping: true } });
  stopJob(job);
}

// `run` as job `what`, which cannot be stopped; `failed` heads its error
export function runInBackground<R>(what: string, run: () => Promise<R>, summarize: (r: R) => Outcome | null,
                                   failed: string): Promise<R | null> {
  return track(start(what, 0, null), run, summarize, failed);
}

// as runInBackground, the work told how to show a stage on its line, as
// "preparing AI Denoise 40%" (null clears it)
export function runInBackgroundStaged<R>(what: string, run: (stage: (text: string | null) => void) => Promise<R>,
                                         summarize: (r: R) => Outcome | null, failed: string): Promise<R | null> {
  const id = start(what, 0, null);
  return track(id, () => run((stage) => update(id, { stage })), summarize, failed);
}

// A series of independent photos processed by an existing single-photo command.
export function runPhotoBatch<R>(what: string, total: number, run: (advance: (done: number) => void) => Promise<R>,
                                 summarize: (r: R) => Outcome): Promise<R | null> {
  const id = start(what, total, null);
  return track(id, () => run((done) => update(id, { done })), summarize, what);
}

// a trip's video, which the page itself draws frame by frame; `stopping` says whether Stop was pressed
export function runTripVideo<R>(what: string, run: (advance: (done: number, total: number) => void, stopping: () => boolean) => Promise<R>,
                                summarize: (r: R) => Outcome | null): Promise<R | null> {
  const id = start(what, 0, "trip");
  return track(id, () => run((done, total) => update(id, { done, total }), () => !!jobs.find((j) => j.id === id)?.stopping), summarize, t("map.video.failed"));
}

// A bulk geotag Apply/Retry or metadata Undo. Like a trip, the page checks
// `stopping` between one-photo operations; the in-flight write is never cut off.
export function runGeotagJob<R>(what: string, total: number,
                                run: (advance: (done: number) => void, stopping: () => boolean, jobId: number) => Promise<R>,
                                summarize: (r: R) => Outcome | null): Promise<R | null> {
  const id = start(what, total, "geotag");
  return track(id, () => run((done) => update(id, { done }), () => !!jobs.find((j) => j.id === id)?.stopping, id), summarize, t("geotag.jobFailed"));
}

// stops an export before its next image, a merge before its next photo, a
// move at once (the photo being copied stays where it was)
export function stopJob(job: Job) {
  if (!job.cancel) return;
  update(job.id, { stopping: true });
  if (job.cancel === "trip" || job.cancel === "geotag") return;   // their page loops look before the next operation
  // the face scan's Stop is People's own (faces_pause): Smart search and the rest carry on
  void (job.cancel === "faces" ? commands.facesPause(true)
    : job.cancel === "export" ? commands.exportCancel(job.id)
    : job.cancel === "cull" ? commands.cullCancel(job.id)
    : job.cancel === "move" ? commands.moveCancel(job.id) : commands.mergeCancel(job.id));
}

// the face scan (peopleStore.ts) as an activity line: its count, and Stop, which pauses it (what was found
// is kept; Resume is in the People view). `null` removes the line.
const SCAN_JOB = -4201;
export function setScanJob(p: { done: number; total: number; paused: boolean } | null) {
  if (!p) { if (jobs.some((j) => j.id === SCAN_JOB)) dismissJob(SCAN_JOB); return; }
  const what = t(p.paused ? "people.activity.paused" : "people.activity.what");
  const cancel = p.paused ? null : "faces";
  const cur = jobs.find((j) => j.id === SCAN_JOB);
  if (!cur) {
    jobs = [...jobs, { id: SCAN_JOB, what, done: p.done, total: p.total, stage: null, cancel, stopping: false, summary: null, failed: false, action: null }];
    emit();
  } else if (cur.what !== what || cur.done !== p.done || cur.total !== p.total || cur.cancel !== cancel || cur.stopping) {
    update(SCAN_JOB, { what, done: p.done, total: p.total, cancel, stopping: false });
  }
}

export const activeJobs = (): readonly Job[] => jobs;

export function dismissJob(id: number) {
  jobs = jobs.filter((j) => j.id !== id);
  emit();
}

// what is still running, for the question before Immage starts again
export const runningWork = (): Pick<Job, "id" | "what">[] => jobs.filter((j) => j.summary === null);

export function useJobs(): Job[] {
  const [shown, setShown] = useState(jobs);
  useEffect(() => {
    const l = () => setShown(jobs);
    listeners.add(l);
    l();
    return () => { listeners.delete(l); };
  }, []);
  return shown;
}
