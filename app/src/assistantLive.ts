// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The window host of the assistant's tools: Rust's link (assistant_window.rs)
// emits `assistant-call {id, tool, args}` to this window, and the answer goes
// back with `assistant_reply(id, reply)`. The tools are the ones `immage mcp`
// runs headless (mcp/tools.ts); here they run on the photo open in the editor.
//
// One call at a time. Each call that changes the photo is one History step,
// opened by its first change (a read-only or refused call never touches the
// undo stack) and closed when it ends. The user always wins: every change is
// preceded by a check that the photo, its engine and the user's own edits are
// as they were when the call began, that Immage is not busy with something of
// the user's, and that the call was not cancelled. A failed check stops the
// call; what it applied stays as one step labelled "(stopped)", and the reply
// says what that was.
//
// App.tsx supplies the bridge (its undo stack, panels and busy flags); this
// file holds no React state.
import { listen } from "@tauri-apps/api/event";
import { commands } from "./commands";
import { t } from "./i18n";
import type { Session } from "./session";
import { stepName } from "./HistoryPanel";
import { fieldText } from "./fieldText";
import { LAYOUTS } from "./advancedLayout";
import { AUTO_TONE_IDS } from "./autoTone";
import { LOOK_X, LOOK_Y } from "./lookPadModel";
import { applyFilmSimulation, filmStepDetail, listFilmSimulations } from "./mcp/film";
import { runAiCommand, type AiHost } from "./aiSelect";
import { addMask, deleteMask, editMask, listMasks, maskStepName, overlayMask } from "./mcp/masks";
import { forgetSchemas } from "./mcp/modules";
import { all, findPreset } from "./mcp/presets";
import {
  applyPreset, auto, describe, getAdjustments, getModuleTool, listControls, listModulesTool, listPresets, look,
  moduleSchemaTool, setAdjustments, setModuleTool, type Ctx,
} from "./mcp/tools";

// why Immage cannot take an edit now: the first that holds (App.tsx, busy)
export type BusyReason = "noPhoto" | "switching" | "restarting" | "userAuto" | "userDrag" | "paste" | "ai" | "crop" | "dialog";

export type Bridge<Step = unknown> = {
  // the editor's session, when a photo is open in it (not the grid)
  session(): Session | null;
  // the engine epoch the session's photo is open in; null while it restarts
  epoch(): number | null;
  // bumped by every edit, undo, redo, History jump and engine restore of the user's
  userEdits(): number;
  // the first reason that holds, leaving out those in `ignore`
  busy(ignore?: ReadonlySet<BusyReason>): BusyReason | null;
  // a History step for this call: the state before its first change
  pushStep(label: string): Step;
  // the call is over: `label` replaces the step's own (a stopped call), and
  // `touched` says the tool reported a change. Says what became of the step:
  // kept, undone by the user, removed (nothing changed), gone with the photo
  // (closed, or another opened), or lost with the engine: the photo opens
  // again from its last save, with a new History
  finishStep(step: Step, label: string | null, touched: boolean): StepOutcome;
  // the panels follow the session: after each change (ids that changed), and
  // in full (null) when the call ends
  sync(s: Session, ids: string[] | null): void;
};

export type StepOutcome = "kept" | "undone" | "removed" | "photo" | "engine";

export type Reply = Record<string, unknown>;
export type Io = { reply(id: number, reply: Reply): void };

// the read-only tools run while a dialog is open, the crop tool is up or the
// user holds a control; edits refuse on any reason
const READ_IGNORES: ReadonlySet<BusyReason> = new Set(["dialog", "crop", "userDrag"]);
const ALL_REASONS: BusyReason[] = ["noPhoto", "switching", "restarting", "userAuto", "userDrag", "paste", "ai", "crop", "dialog"];
const ONLY_AUTO: ReadonlySet<BusyReason> = new Set(ALL_REASONS.filter((r) => r !== "userAuto"));
// settle, save_edits and photo_info only need a photo and its engine
const ONLY_PHOTO: ReadonlySet<BusyReason> = new Set(ALL_REASONS.filter((r) => r !== "noPhoto" && r !== "switching" && r !== "restarting"));
// a new call waits this long for the previous run to finish (after a cancel or timeout)
export const WAIT_PREVIOUS_MS = 5000;
// step() gives up after this: WebKit stretches timers in a hidden window
export const STEP_MS = 30000;
const POLL_MS = 20;
// a request to an engine that died fails before the page hears of the death
// (`engine-state`): a tool's failure waits this long for the news
const NEWS_MS = 300;

const REFUSALS: Record<BusyReason, string> = {
  noPhoto: "No photo is open in Immage's editor. Ask the user to open one.",
  switching: "Immage is opening another photo or reopening this one; try again in a moment.",
  restarting: "Immage's engine is restarting; try again in a moment.",
  userAuto: "Immage is still finishing an Auto adjustment. Ask the user to finish or undo the Auto in Immage, then try again.",
  userDrag: "The user is adjusting the photo in Immage; try again when they let go.",
  paste: "Immage is pasting settings; try again when it has finished.",
  ai: "Immage is running an AI tool; try again when it has finished.",
  crop: "The crop tool is open in Immage. Ask the user to finish the crop, then try again.",
  dialog: "A dialog is open in Immage. Ask the user to close it, then try again.",
};
export const refusal = (r: BusyReason) => REFUSALS[r];

// whether the assistant last waited for the user to finish an Auto
// adjustment: the toolbar indicator tells the user why (AssistantIndicator.tsx)
let waitingForAuto = false;
// whether the Auto the last refusal named is still unfinished
let autoRuns: () => boolean = () => false;
const waitWatchers = new Set<(waiting: boolean) => void>();
function setWaiting(waiting: boolean) {
  if (waiting === waitingForAuto) return;
  waitingForAuto = waiting;
  for (const f of [...waitWatchers]) f(waiting);
}
export function watchAssistantWait(f: (waiting: boolean) => void): () => void {
  waitWatchers.add(f);
  f(waitingForAuto);
  return () => { waitWatchers.delete(f); };
}

// the Auto ends without telling this file: the indicator asks while it shows
// the notice, and ends it when the assistant has gone (`connected` false)
export function recheckAssistantWait(connected: boolean) {
  if (waitingForAuto && !(connected && autoRuns())) setWaiting(false);
}

const EDIT_REFUSED = "Ask the user, or use set_adjustments to put values back; every change is in the window's History.";
// the client refuses these in window mode; this is the backstop
const REFUSED: Record<string, string> = {
  open_photo: "In the window the user chooses the photo; ask them to open it in Immage.",
  close_photo: EDIT_REFUSED,
  reset_edits: EDIT_REFUSED,
  export: "Ask the user to export from the window.",
};

type StopReason = BusyReason | "cancelled" | "photo" | "engine" | "user" | "timeout";
const STOPS: Record<Exclude<StopReason, BusyReason>, string> = {
  cancelled: "cancelled",
  photo: "the photo open in Immage changed or was closed",
  engine: "Immage's engine restarted",
  user: "the user changed the photo in Immage",
  timeout: "Immage did not finish applying the change in time",
};

export class Stopped extends Error {
  constructor(readonly reason: StopReason) {
    super(reason in STOPS ? STOPS[reason as keyof typeof STOPS] : REFUSALS[reason as BusyReason]);
  }
}

const text = (s: string) => ({ type: "text", text: s });
const ok = (v: unknown): Reply => ({ content: [text(JSON.stringify(v))], isError: false });
const fail = (msg: string): Reply => ({ content: [text(msg)], isError: true });
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

type Args = Record<string, unknown>;
export type Tool = {
  // changes the photo: one History step, refused while Immage is busy
  edit: boolean;
  run(ctx: Ctx, args: Args): Promise<unknown>;
  // the step's name, known before the tool runs (undo copies it into redo)
  label?(s: Session, args: Args): string | Promise<string>;
};

const AUTO_LABELS: Record<string, string> = {
  tone: "fields.history.assistantAutoTone",
  agx_levels: "fields.history.assistantAutoAgx",
  toneequal_exposure: "fields.history.assistantAutoToneeqExposure",
  toneequal_contrast: "fields.history.assistantAutoToneeqContrast",
};

// AI selections in the window: as the Masks panel makes them, stored as pixels
const windowAi: AiHost = {
  installed: async (model) => (await commands.aiModelStatus(model)).installed,
  run: (a) => runAiCommand(a, true), faces: true, traced: false,
};

export const TOOLS: Record<string, Tool> = {
  list_controls: { edit: false, run: listControls },
  get_adjustments: { edit: false, run: getAdjustments },
  list_modules: { edit: false, run: listModulesTool },
  module_schema: { edit: false, run: moduleSchemaTool },
  get_module: { edit: false, run: getModuleTool },
  set_adjustments: {
    edit: true, run: setAdjustments,
    label: (_s, a) => stepName(plain(a.values) ? Object.keys(a.values) : []),
  },
  auto: {
    edit: true, run: auto,
    // an unknown tool is refused by auto() before it changes anything
    label: (_s, a) => (typeof a.tool === "string" && AUTO_LABELS[a.tool] ? t(AUTO_LABELS[a.tool]) : String(a.tool ?? "")),
  },
  set_module: {
    edit: true, run: setModuleTool,
    label: (_s, a) => {
      const title = LAYOUTS.find((l) => l.op === a.op)?.title;
      return title ? fieldText(title) : String(a.op ?? "");
    },
  },
  apply_preset: {
    edit: true, run: applyPreset,
    label: async (_s, a) => {
      try { return findPreset(await all(), String(a.name)).name; } catch { return String(a.name ?? ""); }
    },
  },
  apply_look: { edit: true, run: look, label: (_s, a) => String(a.name) },
  list_masks: { edit: false, run: listMasks },
  add_mask: {
    edit: true, run: addMask,
    label: (s, a) => t("fields.history.assistantMaskNew", { name: maskStepName(s, "add_mask", a) }),
  },
  edit_mask: {
    edit: true, run: editMask,
    label: (s, a) => t("fields.history.assistantMask", { name: maskStepName(s, "edit_mask", a) }),
  },
  delete_mask: {
    edit: true, run: deleteMask,
    label: (s, a) => t("fields.history.assistantMaskDelete", { name: maskStepName(s, "delete_mask", a) }),
  },
  list_film_simulations: { edit: false, run: listFilmSimulations },
  apply_film_simulation: {
    edit: true, run: applyFilmSimulation,
    label: (_s, a) => {
      if (a.enabled === false) return t("fields.history.assistantFilmOff");
      const detail = filmStepDetail(a), title = t("app.panel.filmSimulation");
      return detail ? `${title}: ${detail}` : title;
    },
  },
};

// the Simple controls whose values differ between two readings
const changedIds = (before: Record<string, number>, after: Record<string, number>) =>
  Object.keys(after).filter((id) => before[id] === undefined ? after[id] !== undefined : Math.abs(before[id] - after[id]) > 1e-9);

// the arguments as the tools take them; Rust allowlists only the tool names
function validate(tool: string, raw: unknown): Args | string {
  if (raw === undefined || raw === null) raw = {};
  if (!plain(raw)) return "the arguments must be an object";
  const args: Args = { ...raw };
  if (tool !== "apply_look") {
    // only apply_look takes a path, and that one comes from Immage (assistant_window.rs)
    delete args.path;
    return args;
  }
  if (typeof args.name !== "string" || !args.name) return "apply_look needs a name";
  if (typeof args.path !== "string" || !args.path) return "the look's file was not found";
  const a = args.amount;
  if (a !== undefined && a !== null && (typeof a !== "number" || !Number.isFinite(a) || a < 0 || a > 100))
    return "amount is a number from 0 to 100";
  if (a === null) delete args.amount;
  return args;
}

// `wake` ends a wait for the previous run when the call is cancelled
type Run = { id: number; cancelled: boolean; wake: () => void; woken: Promise<void> };

// `tools`, `waitMs` and `stepMs` are for verify/assistant-live.test.mjs
export function makeHost<Step>(bridge: () => Bridge<Step>, io: Io,
                               { tools = TOOLS, waitMs = WAIT_PREVIOUS_MS, stepMs = STEP_MS }:
                                 { tools?: Record<string, Tool>; waitMs?: number; stepMs?: number } = {}) {
  const runs = new Map<number, Run>();
  let active: Promise<void> | null = null;
  // the session the tools last saw: the module schemas are read again for another
  let seen: Session | null = null;
  autoRuns = () => bridge().busy(ONLY_AUTO) === "userAuto";

  async function call(id: number, tool: string, args: unknown) {
    let wake!: () => void;
    const woken = new Promise<void>((r) => { wake = r; });
    const run: Run = { id, cancelled: false, wake, woken };
    runs.set(id, run);
    try {
      // one run at a time; a cancelled or timed-out run may still be finishing
      const until = Date.now() + waitMs;
      while (active) {
        const left = until - Date.now();
        if (left <= 0) { io.reply(id, fail("the previous call is still finishing; try again")); return; }
        await Promise.race([active, sleep(left), run.woken]);
        // cancelled while it waited its turn: answered at once
        if (run.cancelled) { io.reply(id, fail(STOPS.cancelled)); return; }
      }
      let done!: () => void;
      active = new Promise<void>((r) => { done = r; });
      let reply: Reply;
      try {
        reply = run.cancelled ? fail(STOPS.cancelled) : await serve(run, tool, args);
      } catch (e) {
        reply = fail(message(e));
      } finally {
        active = null;
        done();
      }
      io.reply(id, reply);
    } finally {
      runs.delete(id);
    }
  }

  async function serve(run: Run, tool: string, raw: unknown): Promise<Reply> {
    if (REFUSED[tool]) return fail(REFUSED[tool]);
    const b = bridge();
    const s = b.session();
    if (s !== seen) { forgetSchemas(); seen = s; }
    if (tool === "list_presets") {
      try { return ok(await listPresets()); } catch (e) { return fail(message(e)); }
    }
    if (tool === "settle") return settle(run, b, s, plain(raw) ? raw.mask : undefined);
    if (tool === "save_edits") return saveEdits(run, b, s);
    if (tool !== "photo_info" && !tools[tool]) return fail(`unknown tool ${tool}`);
    const args = validate(tool, raw);
    if (typeof args === "string") return fail(args);
    const spec = tools[tool];
    const reason = b.busy(tool === "photo_info" ? ONLY_PHOTO : spec.edit ? undefined : READ_IGNORES);
    if (tool === "photo_info" && reason === "noPhoto") return ok({ open: false });
    setWaiting(reason === "userAuto");
    if (reason) {
      console.warn(`assistant: ${tool} refused: ${reason}`);
      return fail(REFUSALS[reason]);
    }
    if (tool === "photo_info") return readOnly(run, b, s!, (ctx) => describe(ctx));
    if (!spec.edit) return readOnly(run, b, s!, (ctx) => spec.run(ctx, args));
    return edit(run, b, s!, tool, spec, args);
  }

  // the checks every wait and every change repeat; a change also needs the
  // user's edits untouched and Immage not busy
  function guard(run: Run, s: Session, epoch: number | null, edits: number) {
    return (change: boolean) => {
      const b = bridge();
      if (run.cancelled) throw new Stopped("cancelled");
      // a photo being left has no epoch either, so this comes before the engine
      if (s.closing) throw new Stopped("photo");
      // before the session: the photo may already be open again in the new engine
      if (s.closed) throw new Stopped("engine");
      if (b.session() !== s) throw new Stopped("photo");
      const now = b.epoch();
      if (now === null || now !== epoch) throw new Stopped("engine");
      if (!change) return;
      if (b.userEdits() !== edits) throw new Stopped("user");
      const r = b.busy();
      if (r) throw new Stopped(r);
    };
  }

  // until the edits have reached the engine, rechecking the photo after every wait
  function stepper(s: Session, check: (change: boolean) => void) {
    return async () => {
      const start = Date.now();
      for (;;) {
        check(false);
        if (s.editsSent) return;
        if (Date.now() - start > stepMs) throw new Stopped("timeout");
        await sleep(POLL_MS);
      }
    };
  }

  // what stopped a call whose tool failed with an ordinary error after a
  // change (its engine request rejected): the photo or engine going away, if so
  async function stopBehind(check: (change: boolean) => void): Promise<Stopped | null> {
    const until = Date.now() + NEWS_MS;
    for (;;) {
      try { check(false); } catch (e) { if (e instanceof Stopped) return e; throw e; }
      if (Date.now() >= until) return null;
      await sleep(POLL_MS);
    }
  }

  async function readOnly(run: Run, b: Bridge<Step>, s: Session, f: (ctx: Ctx) => Promise<unknown>): Promise<Reply> {
    const check = guard(run, s, b.epoch(), b.userEdits());
    const ctx: Ctx = {
      s, ai: windowAi, step: stepper(s, check),
      mutate: () => { throw new Error("a read-only tool changed the photo"); },
      touched: () => {},
    };
    try {
      check(false);
      return ok(await f(ctx));
    } catch (e) {
      return fail(message(e));
    }
  }

  // Rust's render and image_stats: the edits are in the engine, and which
  // photo and engine epoch it renders for (null epoch: restarting), and for a
  // mask overlay, which mask
  async function settle(run: Run, b: Bridge<Step>, s: Session | null, mask?: unknown): Promise<Reply> {
    const reason = b.busy(ONLY_PHOTO);
    if (reason || !s) return fail(REFUSALS[reason ?? "noPhoto"]);
    const check = guard(run, s, b.epoch(), b.userEdits());
    try {
      await stepper(s, check)();
      return { imgid: s.imgid, epoch: bridge().epoch(), ...(mask === undefined ? {} : { mask: overlayMask(s, mask) }) };
    } catch (e) {
      return fail(message(e));
    }
  }

  // edits in the window are saved as the user's are: this only lets what is
  // queued reach the engine, and never refuses (the client says "automatic")
  async function saveEdits(run: Run, b: Bridge<Step>, s: Session | null): Promise<Reply> {
    if (s && !b.busy(ONLY_PHOTO)) {
      try { await stepper(s, guard(run, s, b.epoch(), b.userEdits()))(); } catch { /* saved as usual all the same */ }
    }
    return ok({ saved: "automatic" });
  }

  async function edit(run: Run, b: Bridge<Step>, s: Session, tool: string, spec: Tool, args: Args): Promise<Reply> {
    const check = guard(run, s, b.epoch(), b.userEdits());
    const name = spec.label ? await spec.label(s, args) : tool;
    const label = t("fields.history.assistant", { step: name });
    const start = { ...s.values };
    // what this call's own changes left each Simple control at, and in how
    // many of its changes each moved
    const applied = new Map<string, number>(), moves = new Map<string, number>();
    let step: Step | null = null, touched = false;
    const ctx: Ctx = {
      s,
      ai: windowAi,
      step: stepper(s, check),
      mutate: (f) => {
        check(true);
        if (step === null) step = bridge().pushStep(label);
        const before = { ...s.values };
        try {
          return f();
        } finally {
          const ids = changedIds(before, s.values);
          for (const id of ids) { applied.set(id, s.values[id]); moves.set(id, (moves.get(id) ?? 0) + 1); }
          bridge().sync(s, ids);
        }
      },
      touched: () => { touched = true; },
    };
    let result: unknown, failure: unknown = null, stop: Stopped | null = null;
    const sendError = s.sendError;
    try {
      check(false);
      result = await spec.run(ctx, args);
      if (step !== null && s.sendError !== sendError)
        throw new Error(`Immage reported an error while applying the change: ${s.sendError?.error}`);
    } catch (e) {
      stop = e instanceof Stopped ? e : step === null ? null : await stopBehind(check);
      if (stop) {
        console.warn(`assistant: ${tool} stopped: ${stop.reason}`);
        if (stop.reason === "userAuto") setWaiting(true);
      } else {
        failure = e;
      }
    }
    // the step is closed before the reply is written, which says what became of it
    let outcome: StepOutcome = "removed";
    if (step !== null) {
      const b2 = bridge();
      try {
        b2.sync(s, null);
      } finally {
        outcome = b2.finishStep(step, stop ? t("fields.history.assistantStopped", { step: name }) : null, touched);
      }
    }
    const became = () => outcomeLines(tool, args, start, applied, moves, outcome);
    if (stop) return fail([`Stopped: ${stop.message}.`, ...became(), lookAgain(tool)].join("\n"));
    // a tool refused before its first change says so itself
    if (failure !== null) return fail(step === null ? message(failure) : [message(failure), ...became(), lookAgain(tool)].join("\n"));
    // done, but the user undid it or left the photo while it finished
    if (step !== null && outcome !== "kept" && outcome !== "removed" && plain(result))
      return ok({ ...result, note: [...became(), lookAgain(tool)].join(" ") });
    return ok(result);
  }

  return {
    call: (id: number, tool: string, args: unknown) => call(id, tool, args),
    // a cancel for a call still waiting its turn, or running: it stops at its next wait or change
    cancel(id: number) {
      const run = runs.get(id);
      if (run) { run.cancelled = true; run.wake(); }
    },
    // the page is going: every call stops
    dispose() {
      for (const run of runs.values()) { run.cancelled = true; run.wake(); }
    },
    get busy() { return active !== null; },
  };
}

const lookAgain = (tool: string) => isMaskTool(tool) ? "Call list_masks to see the masks now." : "Call get_adjustments to see the photo now.";
const isMaskTool = (tool: string) => tool.endsWith("_mask");

// for a call that did not run to its end: what became of its step, what it
// had applied, and for Auto tone the sliders it set to 0 before measuring
function outcomeLines(tool: string, args: Args, start: Record<string, number>,
                      applied: Map<string, number>, moves: Map<string, number>, outcome: StepOutcome): string[] {
  const lines: string[] = [];
  const values = Object.fromEntries([...applied].filter(([id, v]) => start[id] === undefined || Math.abs(start[id] - v) > 1e-9));
  if (outcome === "removed") lines.push("Nothing was changed.");
  else if (outcome === "undone") lines.push("The user undid this call's step in Immage, so what it had applied was taken back.");
  else if (outcome === "photo") lines.push("The photo it was editing was closed or opened again in Immage; what it had applied stays with that photo, but may no longer be a step in the window's History.");
  else if (outcome === "engine") lines.push("Immage goes back to the photo's last saved edit and starts a new History, so what this call had applied may be lost.");
  else {
    lines.push(`What it had applied stays as one step in the window's History${Object.keys(values).length ? `. values_after: ${JSON.stringify(values)}` : "."}`);
    if (isMaskTool(tool)) lines.push("Mask changes may have been applied, in part or in full.");
  }
  if ((outcome === "kept" || outcome === "photo") && tool === "auto" && args.tool === "tone") {
    // moved once, by the zeroing, and 0 now; a measurement that also gave
    // exactly 0 cannot be told apart, so the sentence allows for it
    const zeroed = [...AUTO_TONE_IDS, LOOK_X, LOOK_Y].filter((id) => applied.get(id) === 0 && moves.get(id) === 1 && start[id] !== 0);
    if (zeroed.length)
      lines.push(`${zeroed.join(", ")} ${zeroed.length === 1 ? "is" : "are"} at 0: the call set ${zeroed.length === 1 ? "it" : "them"} to 0 before the measurement and may not have set ${zeroed.length === 1 ? "it" : "them"} again (values before: ${JSON.stringify(Object.fromEntries(zeroed.map((id) => [id, start[id]])))}).`);
  }
  return lines;
}

type CallEvent = { id: number; tool: string; args?: unknown };

/**
 * Listens for the link's calls and cancels, and says so to Rust once both
 * listeners are in place (a reload makes Rust fail the calls the previous
 * page held). Returns the function that stops listening.
 */
export function startAssistantLive<Step>(bridge: () => Bridge<Step>): () => void {
  const host = makeHost(bridge, {
    reply: (id, reply) => { void commands.assistantReply(id, reply as never).catch((e) => console.warn("assistant: reply failed", e)); },
  });
  let gone = false, ready = false;
  const offs = [
    listen<CallEvent>("assistant-call", (e) => {
      const { id, tool, args } = e.payload ?? ({} as CallEvent);
      if (typeof id !== "number" || typeof tool !== "string") return;
      void host.call(id, tool, args);
    }),
    listen<{ id: number }>("assistant-cancel", (e) => {
      if (typeof e.payload?.id === "number") host.cancel(e.payload.id);
    }),
  ];
  void Promise.all(offs).then(() => {
    if (gone) return;
    ready = true;
    return commands.assistantReady(true);
  }).catch((e) => console.warn("assistant: listeners failed", e));
  return () => {
    gone = true;
    host.dispose();
    for (const off of offs) void off.then((f) => f()).catch(() => {});
    if (ready) void commands.assistantReady(false).catch(() => {});
  };
}
