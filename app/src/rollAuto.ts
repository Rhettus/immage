// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Calibrating a roll of camera-scanned negatives from the frames chosen: the
// film base and the hand-set fields are the reference photo's, each frame's
// photo area is measured under the same conversion and box, the rest of the
// roll's negadoctor set and its white balance are the medians (negRoll.ts),
// and every frame gets that one set. Everything is inside one paste batch (the engine's
// token), so a cancel or an error puts every frame's history back, and one
// undo does the same afterwards.
//
// The caller must quiesce the viewer session first, as for runPaste: the
// engine holds one session. Each frame is opened up to three times (measure,
// neutral point, apply): the roll's balance is known only after every frame's
// neutral point. Work runs on the page's async chain; it holds the engine only
// request by request, as paste does, and yields to nothing else.
import { Session } from "./session";
import { commands, type PasteUpdate } from "./commands";
import { rollbackBatch, type PasteTarget } from "./batchPaste";
import { toValues, type NegParams, type Stats } from "./negadoctor";
import { areaMean, poolRoll, rollBalance } from "./negRoll";
import { neutralizeNegative, NEGATIVE_WB_REFINEMENTS } from "./wb";

export type Box = [number, number, number, number];
export type RollPhase = "measure" | "balance" | "apply";

export type RollResult = {
  // the batch token to hang the undo entry on; null when nothing was kept
  token: number | null;
  recovery: boolean;
  error: string | null;
  canceled: boolean;
  // frames the roll's set was taken from, and frames left out of it (all
  // frames still got the roll's set)
  kept: number;
  dropped: number;
  // no frame gave a usable reading: nothing was changed
  tooFew: boolean;
};

export type RollOptions = {
  // the reference photo's negadoctor set, its film base picked there; no
  // other frame's border is read
  reference: NegParams;
  // in the uncropped frame the pickers show: a frame's crop is bypassed
  // while it is measured, as applyCaptureEdits does for a capture
  area: Box;
  // the conversion exactly as the Negative panel does it for one photo
  convert: (s: Session) => Promise<void>;
  // a new photo's defaults, as runPaste's `prepare`
  prepare?: (s: Session, path: string) => Promise<void>;
  progress: (phase: RollPhase, done: number, total: number) => void;
  saved: (update: PasteUpdate) => void;
  canceled: () => boolean;
};

class Canceled extends Error { constructor() { super("canceled"); } }

export async function runRollCalibration(targets: PasteTarget[], opts: RollOptions): Promise<RollResult> {
  const { token } = await commands.pasteBatch("begin", null, targets.map((i) => i.imgid));
  if (token == null) throw Error("the engine gave no paste token");
  const check = () => { if (opts.canceled()) throw new Canceled(); };
  // one frame: open, run, settle, close (which saves what changed)
  const frame = async <T,>(target: PasteTarget, prepare: boolean, run: (s: Session) => Promise<T>): Promise<T> => {
    check();
    let failure: string | null = null;
    const s = await Session.open(target.path, target.imgid, () => ({ width: 1, height: 1 }),
      () => {}, (e) => { failure ??= e; }, true, null);
    let out: T;
    try {
      if (prepare && !s.wasEdited && opts.prepare) {
        await opts.prepare(s, target.path);
        if (failure) throw Error(failure);
        await commands.pasteBatch("rebase", token, [s.imgid]);
      }
      out = await run(s);
    } finally { await s.settled(); }
    if (failure) throw Error(failure);
    await s.close();
    if (failure) throw Error(failure);
    return out;
  };
  const sampleAt = async (box: Box): Promise<Stats> =>
    (await commands.sample((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, box, "negadoctor", null, null)).picker!;
  try {
    // 1. measure
    const stats: Stats[] = [];
    for (const [n, target] of targets.entries()) {
      opts.progress("measure", n, targets.length);
      stats.push(await frame(target, true, async (s) => {
        await opts.convert(s);
        s.bypass("crop", true);
        await s.settled();
        const out = await sampleAt(opts.area);
        s.bypass("crop", false);
        return out;
      }));
    }
    opts.progress("measure", targets.length, targets.length);
    // 2. pool
    const pooled = poolRoll(opts.reference, stats);
    if (!pooled) {
      const r = await rollbackBatch(token, "no usable frames", opts.saved);
      return { token: r.token, recovery: r.recovery, error: r.recovery ? r.error : null, canceled: false,
        kept: 0, dropped: targets.length, tooFew: true };
    }
    const { params, kept, dropped } = pooled;
    const roll = toValues(params);
    // 3. each kept frame's neutral point under the roll's set
    const points: { temp: number; tint: number }[] = [];
    for (const [n, i] of kept.entries()) {
      opts.progress("balance", n, kept.length);
      const point = await frame(targets[i], false, async (s) => {
        await opts.convert(s);
        s.setMany([...roll, ["neg_temp", 0], ["neg_tint", 0]]);
        s.bypass("crop", true);
        await s.settled();
        let current = { temp: 0, tint: 0 };
        let found = false;
        for (let round = 0; ; round++) {
          const f = await s.preview(640, { neg_temp: current.temp, neg_tint: current.tint });
          const rgb = areaMean(f.pixels, f.width, f.height, opts.area);
          const next = rgb && neutralizeNegative(current, rgb);
          if (!next) break;
          found = true;
          if (Math.abs(next.temp - current.temp) <= 1 && Math.abs(next.tint - current.tint) <= 1
              || round >= NEGATIVE_WB_REFINEMENTS) break;
          current = next;
        }
        s.bypass("crop", false);
        return found ? current : null;
      });
      if (point) points.push(point);
    }
    opts.progress("balance", kept.length, kept.length);
    const balance = rollBalance(points);
    if (!balance) throw Error("no frame gave a neutral point");
    // 4. apply to every frame, the dropped ones included
    for (const [n, target] of targets.entries()) {
      opts.progress("apply", n, targets.length);
      await frame(target, false, async (s) => {
        await opts.convert(s);
        s.setMany([...roll, ["neg_temp", balance.temp], ["neg_tint", balance.tint]]);
      });
      const r = await commands.meta(target.imgid);
      opts.saved({ imgid: target.imgid, edited: r.image.edited, error: null });
    }
    check();
    await commands.pasteBatch("commit", token, null);
    opts.progress("apply", targets.length, targets.length);
    return { token, recovery: false, error: null, canceled: false, kept: kept.length, dropped: dropped.length, tooFew: false };
  } catch (e) {
    const canceled = e instanceof Canceled;
    const r = await rollbackBatch(token, e, opts.saved);
    return { token: r.token, recovery: r.recovery, canceled, kept: 0, dropped: 0, tooFew: false,
      error: canceled && !r.recovery ? null : r.error };
  }
}
