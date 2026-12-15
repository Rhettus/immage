// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Tethering's capture options: a self-timer, several shots at an interval,
// and exposure bracketing. Pure: the plan is worked out from the camera's
// settings, and the run takes its camera calls, clock and wait as arguments.
// Design: notes/tethering-capture-options-design.md.
import type { CameraSettings, SettingChange } from "./bindings";

export type CaptureOptions = {
  timer: number; // seconds before the first shot: 0, 2, 5 or 10
  shots: number; // 1 to 999; with bracketing, the number of sets
  interval: number; // seconds from the start of one shot (or set) to the next; 0 = straight after
  bracket: number; // frames per set: 0 (off), 3, 5 or 7
  step: number; // the bracket step in thirds of an EV: 1, 2, 3, 6 or 9
};

export const TIMERS = [0, 2, 5, 10] as const;
export const BRACKETS = [0, 3, 5, 7] as const;
export const STEPS = [1, 2, 3, 6, 9] as const;
export const MAX_SHOTS = 999;
export const MAX_INTERVAL = 3600;

export const SINGLE: CaptureOptions = { timer: 0, shots: 1, interval: 0, bracket: 0, step: 3 };

const pick = <T extends number>(list: readonly T[], value: unknown, fallback: T): T =>
  list.includes(value as T) ? value as T : fallback;
const whole = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

// stored options, or anything else, made valid
export function sanitize(raw: unknown): CaptureOptions {
  const o = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  return {
    timer: pick(TIMERS, o.timer, 0),
    shots: whole(o.shots, 1, MAX_SHOTS, 1),
    interval: whole(o.interval, 0, MAX_INTERVAL, 0),
    bracket: pick(BRACKETS, o.bracket, 0),
    step: pick(STEPS, o.step, 3),
  };
}

// whether pressing the shutter runs more than one plain shot
export const isSequence = (o: CaptureOptions) => o.timer > 0 || o.shots > 1 || o.bracket > 0;

export type Shot = { set: number; frame: number; change: SettingChange | null };
export type Plan = {
  shots: Shot[];
  // the bracketed setting's starting value, written back at the end
  restore: SettingChange | null;
  timer: number;
  interval: number;
  frames: number; // shots per set
};
export type Refusal = "mode" | "range";

// OM codes: shutter time in 1/10000 s, compensation in signed 1/1000 EV
const MANUAL = 1;
const PRIORITY = [2, 3, 4]; // P, A, S
const MAX_SHUTTER = 60 * 10_000; // longer codes are Bulb, Time and Live modes
const signed = (v: number) => (v >= 0x8000 ? v - 0x10000 : v);
// a choice this far from the target (in EV) is not the bracket frame asked for
const TOLERANCE = 1 / 6;

// 0, -1, +1, -2, +2, ...: the offsets of a set's frames, in steps
export function offsets(frames: number): number[] {
  const out = [0];
  for (let k = 1; out.length < frames; k++) out.push(-k, k);
  return out.slice(0, Math.max(1, frames));
}

export function planSequence(o: CaptureOptions, settings: CameraSettings | null): Plan | Refusal {
  const frames = o.bracket > 0 ? o.bracket : 1;
  const base = { timer: o.timer, interval: o.shots > 1 ? o.interval : 0, frames };
  if (frames === 1) {
    const shots = Array.from({ length: o.shots }, (_, set) => ({ set, frame: 0, change: null }));
    return { ...base, shots, restore: null };
  }
  const find = (key: string) => settings?.settings.find(s => s.key === key);
  const mode = Number(find("Mode")?.current.code);
  const key = mode === MANUAL ? "Shutter" : PRIORITY.includes(mode) ? "Ev" : null;
  const setting = key ? find(key) : undefined;
  if (!key || !setting?.writable || !setting.choices.length) return "mode";
  const current = Number(setting.current.code);
  // each choice as EV from the current value (more light is positive)
  const ev = (code: number) => key === "Shutter" ? Math.log2(code / current) : (signed(code) - signed(current)) / 1000;
  const choices = setting.choices.map(c => Number(c.code))
    .filter(code => Number.isFinite(code) && (key === "Ev" || (code > 0 && code <= MAX_SHUTTER)));
  if (key === "Shutter" && !(current > 0 && current <= MAX_SHUTTER)) return "mode";
  const codes: string[] = [];
  for (const k of offsets(frames)) {
    if (k === 0) {
      codes.push(setting.current.code);
      continue;
    }
    const target = k * o.step / 3;
    let best: number | null = null;
    for (const code of choices) {
      if (best === null || Math.abs(ev(code) - target) < Math.abs(ev(best) - target)) best = code;
    }
    if (best === null || Math.abs(ev(best) - target) > TOLERANCE) return "range";
    codes.push(String(best));
  }
  const shots: Shot[] = [];
  let last = setting.current.code;
  for (let set = 0; set < o.shots; set++) {
    codes.forEach((code, frame) => {
      shots.push({ set, frame, change: code === last ? null : { key: setting.key, code } });
      last = code;
    });
  }
  return { ...base, shots, restore: { key: setting.key, code: setting.current.code } };
}

export type Progress =
  | { kind: "timer"; until: number }
  | { kind: "shot"; shot: number; total: number }
  | { kind: "waiting"; shot: number; total: number; until: number }
  | { kind: "restoring" };

export type Deps = {
  capture: () => Promise<string | undefined>;
  setting: (change: SettingChange) => Promise<void>;
  // resolves after about ms; the run races it against the signal
  wait: (ms: number) => Promise<void>;
  now: () => number;
  signal: AbortSignal;
  progress: (p: Progress) => void;
};

export type Outcome = {
  taken: string[];
  stopped: boolean;
  error?: unknown;
  // set when the bracketed setting could not be written back
  restoreError?: unknown;
};

const aborted = (signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) resolve();
  else signal.addEventListener("abort", () => resolve(), { once: true });
});

export async function runSequence(plan: Plan, deps: Deps): Promise<Outcome> {
  const { signal } = deps;
  const stop = aborted(signal);
  const wait = (ms: number) => Promise.race([deps.wait(ms), stop]);
  const outcome: Outcome = { taken: [], stopped: false };
  // the code last written to the camera, if any bracket frame was
  let written: string | null = null;
  try {
    if (plan.timer > 0) {
      deps.progress({ kind: "timer", until: deps.now() + plan.timer * 1000 });
      await wait(plan.timer * 1000);
    }
    let setStart = deps.now();
    for (let i = 0; i < plan.shots.length; i++) {
      const shot = plan.shots[i];
      if (shot.frame === 0 && shot.set > 0) {
        const until = setStart + plan.interval * 1000;
        const left = until - deps.now();
        if (left > 0 && !signal.aborted) {
          deps.progress({ kind: "waiting", shot: i + 1, total: plan.shots.length, until });
          await wait(left);
        }
        setStart = deps.now();
      }
      if (signal.aborted) break;
      if (shot.change) {
        await deps.setting(shot.change);
        written = shot.change.code;
        if (signal.aborted) break;
      }
      deps.progress({ kind: "shot", shot: i + 1, total: plan.shots.length });
      const filename = await deps.capture();
      if (filename) outcome.taken.push(filename);
    }
  } catch (error) {
    outcome.error = error;
  }
  outcome.stopped = signal.aborted;
  if (plan.restore && written !== null && written !== plan.restore.code) {
    deps.progress({ kind: "restoring" });
    try {
      await deps.setting(plan.restore);
    } catch (error) {
      outcome.restoreError = error;
    }
  }
  return outcome;
}
