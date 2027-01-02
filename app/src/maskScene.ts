// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The source photo's side of Copy Settings' masks by meaning: the maps
// maskReading.ts reads the photo's drawn masks against, from the engine of
// the open session, and the readings, in maskReading.worker.ts. Nothing runs
// until the copy asks to match a mask. Each AI area is asked of its model
// only if that model is installed (no download here); the scene luminance
// comes from luminance range maps, as the pasted ranges will draw it.
import { commands, type Value } from "./commands";
import { outlineReply, SCENE_MODEL, SUBJECT_MODEL } from "./aiSelect";
import { shapeCoverage } from "./masks";
import { AREA_KINDS, planOf, readAll, type MaskResult, type ReadJob, type Scene } from "./maskReading";
import { isMoodMask } from "./moodModel";
import type { Session } from "./session";

// the grid the masks are read on, its longer side in pixels
const GRID = 256;
// the luminance ranges the scene luminance is read from: each fades over
// STEP EV below its level, linearly in luminance, so a point inside one fade
// gives its exact level, and one past every level is clamped
const FROM = -16, TO = 8, STEP = 2;

// each point's scene luminance in EV, on a w x h grid of the shown image
async function luminance(w: number, h: number, wanted: () => boolean): Promise<Float32Array | null> {
  const ev = new Float32Array(w * h).fill(FROM - STEP);
  for (let e = FROM; e <= TO; e += STEP) {
    if (!wanted()) return null;
    const range = { type: "luminance", lo: e, hi: null, feather: STEP };
    const buf = await commands.rangeMap([range as unknown as Value], w, h, null, null, null, null);
    const d = new Uint8Array(buf, 8);
    if (d.length < w * h) return null;
    const y0 = 2 ** (e - STEP), y1 = 2 ** e;
    for (let i = 0; i < w * h; i++) {
      if (d[i] >= 255) ev[i] = e;
      else if (d[i] > 0) ev[i] = Math.log2(y0 + (d[i] / 255) * (y1 - y0));
    }
  }
  return ev;
}

// the masks a copy can match on each photo, by name: the dialog offers
// these (planOf). Mood's masks are the photo's own and never copied
export const matchable = (s: Session) =>
  s.masks.filter((m) => !isMoodMask(m.name) && planOf(m)).map((m) => m.name);

// `lowMemory`: an unsure reading went without the Subject model, for want of
// free memory
export type MaskReadings = { results: Record<string, MaskResult>; models: { subject: boolean; scene: boolean }; lowMemory: boolean };

// the readings, in a worker so the page keeps painting; inline where there
// is none (under Node) or it fails to start
function readOffThread(job: ReadJob, wanted: () => boolean): Promise<Record<string, MaskResult> | null> {
  if (typeof Worker === "undefined") return Promise.resolve(readAll(job));
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try { worker = new Worker(new URL("./maskReading.worker.ts", import.meta.url), { type: "module" }); }
    catch { resolve(readAll(job)); return; }
    // closing the dialog ends it
    const poll = setInterval(() => { if (!wanted()) { done(); resolve(null); } }, 100);
    const done = () => { clearInterval(poll); worker.terminate(); };
    worker.onmessage = ({ data }) => { done(); if (data.error) reject(Error(data.error)); else resolve(data.results); };
    worker.onerror = () => { done(); try { resolve(readAll(job)); } catch (e) { reject(e); } };
    worker.postMessage(job);
  });
}

// what each of `names` among the session's masks covers. the models run
// only here, when the copy asks to match a mask. null once `wanted` turns
// false, checked before each step: a model already running finishes first
export async function readMaskMeanings(s: Session, names: string[], wanted: () => boolean): Promise<MaskReadings | null> {
  const models = { subject: false, scene: false };
  const plans = s.masks.flatMap((m) => {
    const p = names.includes(m.name) ? planOf(m) : null;
    return p ? [{ name: m.name, plan: p }] : [];
  });
  if (!wanted()) return null;
  if (!plans.length) return { results: {}, models, lowMemory: false };
  await s.settled();
  const frame = await s.preview(GRID, {});
  const w = frame.width, h = frame.height;
  const scene: Scene = { w, h, areas: {}, ev: null, paths: {} };
  models.subject = (await commands.aiModelStatus(SUBJECT_MODEL)).installed;
  models.scene = (await commands.aiModelStatus(SCENE_MODEL)).installed;
  // one AI area into the scene; false once `wanted` turns false
  const area = async (kind: string) => {
    if (!wanted()) return false;
    try {
      const { paths } = outlineReply(await commands.aiMask(kind, null, null, null, null));
      if (paths.length) {
        scene.paths![kind] = paths;
        scene.areas[kind] = shapeCoverage({ type: "object", paths }, w, h, w, h);
      }
    } catch {
      // that area is not offered
    }
    return true;
  };
  // the landscape model's areas and the tones first: one run of a fast model
  if (models.scene) for (const kind of Object.keys(AREA_KINDS).filter((k) => AREA_KINDS[k] === "scene"))
    if (!await area(kind)) return null;
  scene.ev = await luminance(w, h, wanted).catch(() => null);
  if (!wanted()) return null;
  const masks = plans.map(({ name, plan }) => ({ name, plan, covs: plan.shapes.map((x) => shapeCoverage(x, w, h, w, h)) }));
  const results = await readOffThread({ scene, masks }, wanted);
  if (!results) return null;
  // the Subject model takes several times as long: only for the masks the
  // rest could not read surely, and read again with it
  // (an AI mask of the subject is never read against it)
  const unsure = masks.filter((m) => results[m.name]?.unsure && !(m.plan.kind === "ai" && m.plan.base.includes("subject")));
  if (!models.subject || !unsure.length) return { results, models, lowMemory: false };
  // nobody asked for this model by name, and a run takes several GB: the
  // first readings stand where that would leave the computer short
  if (!await commands.subjectModelFits().catch(() => true)) return { results, models, lowMemory: true };
  if (!await area("subject")) return null;
  if (!scene.areas.subject) return { results, models, lowMemory: false };
  // a new scene: the readings keep their candidates by scene (candidates())
  const again = await readOffThread({ scene: { ...scene, areas: { ...scene.areas } }, masks: unsure }, wanted);
  return again && { results: { ...results, ...again }, models, lowMemory: false };
}
