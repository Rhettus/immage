// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Mood's measurements of a photo, taken through the session's preview with
// Mood itself neutral: for the Mood tab (MoodPanel.tsx) and for a paste,
// which measures each photo it lands on (batchPaste.ts)
import { BALLS, hueId, measure, MOOD_C985, MOOD_IDS, MOOD_L22, MOOD_L50, moodNeutral, strId, tintId,
         type Ball, type Measure } from "./moodModel";
import type { Session } from "./session";
import type { Values } from "./manifest";

// the photo before Mood, once per photo and edit generation: its L22, L50,
// chroma98.5 and balls, and the small frame they came from (a color kept
// from the photo is read from it). never from the edited result
export type Measured = { imgid: number; meas: Measure; balls: Ball[]; frame: { w: number; h: number; px: Uint8ClampedArray } };
const measuredFor = new WeakMap<Session, Measured>();
const MEASURE_SIZE = 320;
export async function measureMood(s: Session, quiet = true): Promise<Measured | null> {
  const had = measuredFor.get(s);
  if (had && had.imgid === s.imgid) return had;
  const imgid = s.imgid;
  // waits for a quiet engine, as the pad's map does, so it never holds up an edit's render
  for (let n = 0; quiet && n < 200 && !(s.idle && !s.comparing); n++) await new Promise((r) => setTimeout(r, 50));
  const neutral = Object.fromEntries(MOOD_IDS.map((id) => [id, moodNeutral(id)]));
  const f = await s.preview(MEASURE_SIZE, neutral);
  if (s.imgid !== imgid) return null;
  const { meas, balls } = measure(f.pixels);
  const m = { imgid, meas, balls, frame: { w: f.width, h: f.height, px: f.pixels } };
  measuredFor.set(s, m);
  return m;
}
export const forgetMood = (s: Session) => measuredFor.delete(s);
// the measurements and the balls as values, for the first gesture on a photo
export function measuredValues(m: Measured): [string, number][] {
  const out: [string, number][] = [[MOOD_L22, +m.meas.l22.toFixed(4)], [MOOD_L50, +m.meas.l50.toFixed(4)],
                                    [MOOD_C985, +m.meas.c985.toFixed(4)]];
  for (let k = 0; k < BALLS; k++) out.push([hueId(k), m.balls[k] ? Math.round(m.balls[k].hue * 10) / 10 : -1]);
  return out;
}
// the measurements a photo already holds, unchanged: sent with every Mood change
// after the first, so a drag's changes name the same settings and stay one
// History step
export function heldMeasures(values: Record<string, number>): [string, number][] {
  const ids = [MOOD_L22, MOOD_L50, MOOD_C985, ...Array.from({ length: BALLS }, (_, k) => hueId(k))];
  return ids.filter((id) => id in values).map((id) => [id, values[id]]);
}
// the hue at a point of the photo (0..1 of the shown image), from the measured frame: a kept color
export function hueAt(m: Measured, x: number, y: number): number | null {
  const { w, h, px } = m.frame;
  let a = 0, b = 0, n = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const i = Math.min(w - 1, Math.max(0, Math.round(x * w) + dx)), j = Math.min(h - 1, Math.max(0, Math.round(y * h) + dy));
    const o = (j * w + i) * 4;
    const lin = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const r = lin(px[o]), g = lin(px[o + 1]), bl = lin(px[o + 2]);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
    const mm = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    a += 1.9779984951 * l - 2.428592205 * mm + 0.4505937099 * s;
    b += 0.0259040371 * l + 0.7827717662 * mm - 0.808675766 * s;
    n++;
  }
  a /= n; b /= n;
  if (Math.hypot(a, b) < 0.02) return null;
  return Math.round((((Math.atan2(b, a) * 180) / Math.PI + 360) % 360) * 10) / 10;
}

// a pasted Mood on another photo: that photo's measurements and balls, each
// ball taking the strength and tint of the copied ball nearest its hue
// (within 30 degrees; none near, left as it is). the pad, Black, White, kept
// colors and the light travel as they are
export function pasteMoodValues(copied: Values, m: Measured): [string, number][] {
  const from = Array.from({ length: BALLS }, (_, k) => ({ hue: copied[hueId(k)] ?? -1, str: copied[strId(k)] ?? 0,
                                                            tint: copied[tintId(k)] ?? 0 })).filter((b) => b.hue >= 0);
  const out = measuredValues(m);
  for (let k = 0; k < BALLS; k++) {
    const hue = m.balls[k]?.hue;
    let best: (typeof from)[number] | null = null, gap = 30;
    if (hue !== undefined) for (const b of from) {
      const d = Math.min(Math.abs(b.hue - hue), 360 - Math.abs(b.hue - hue));
      if (d <= gap) { gap = d; best = b; }
    }
    out.push([strId(k), best?.str ?? 0], [tintId(k), best?.tint ?? 0]);
  }
  return out;
}
export const MOOD_PASTE_NEUTRAL = (): Values => Object.fromEntries(MOOD_IDS.map((id) => [id, moodNeutral(id)]));
