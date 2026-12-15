// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Names for the values of the OM vendor properties in More settings (see
// MoreSettings.tsx). Pure: `moreLabel` gives a translated label for a known
// code and value and the camera's own number for anything else. The meanings
// are the camera's; keep the codes in step with `groups` in MoreSettings.tsx.
import { formatNumber, t } from "./i18n";

type Value = { code: string; text: string | null };
type Format = (n: number) => string | undefined;

const v = (key: string, vars?: Record<string, unknown>) => t(`app.omMore.value.${key}`, vars);
const num = (n: number, digits = 1, min = 0) =>
  formatNumber(n, { minimumFractionDigits: min, maximumFractionDigits: digits, useGrouping: false });

// a table of value to translation key
const named = (table: Record<number, string>): Format => n => table[n] === undefined ? undefined : v(table[n]);
const onOff = named({ 1: "on", 2: "off" });
const offOn = named({ 1: "off", 2: "on" });
const plain: Format = n => num(n, 0);

// seconds: a fraction of a second as 1/x, longer times as a number
const seconds = (s: number) => s < 1 ? v("secFraction", { den: num(1 / s) }) : v("sec", { s: num(s) });
// seconds as numerator << 16 | denominator
const packed: Format = n => {
  const top = n >>> 16, bottom = n & 0xffff;
  if (n === 0) return v("sec", { s: num(0) });
  if (!bottom) return undefined;
  return top === 1 ? v("secFraction", { den: num(bottom) }) : v("sec", { s: num(top / bottom) });
};
// a list of times by value, 1 being Off
const timed = (list: number[]): Format => n =>
  n === 1 ? v("off") : list[n - 2] === undefined ? undefined : seconds(list[n - 2]);

const frames = ([count, step]: number[]) => v("bracketEv", { n: count, frames: num(count, 0), step: num(step, 1, 1) });
const bracket = (table: Record<number, number[]>): Format => n =>
  n === 1 ? v("off") : table[n] ? frames(table[n]) : undefined;
const wbBracket: Format = n =>
  n === 1 ? v("off") : n >= 2 && n <= 4 ? v("bracketSteps", { frames: num(3, 0), steps: num((n - 1) * 2, 0) }) : undefined;

const AF: Record<number, string> = { 0x8100: "all", 0x8801: "single", 0x8802: "small", 0x8803: "cross", 0x8804: "mid", 0x8805: "large" };
const HDR: Record<number, number[]> = { 4: [3, 2], 5: [5, 2], 6: [7, 2], 7: [3, 3], 8: [5, 3] };
const RES: Record<number, [number, string]> = {
  294: [50, "resRaw"], 295: [25, "resRaw"], 296: [80, "resRaw"], 262: [50, "resJpeg"], 263: [25, "resJpeg"], 264: [80, "resJpeg"],
};
const COMPOSITE = [1 / 2, 1 / 1.6, 1 / 1.3, 1, 1.3, 1.6, 2, 2.5, 3.2, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30, 40, 50, 60];
const fps: Format = n => v("fps", { rate: num(n, 0) });

const FORMATS: Record<string, Format> = {
  d01f: onOff, d050: onOff, d069: onOff, d07c: onOff, d0ac: onOff, d0ae: onOff, d0cb: onOff, d1cd: onOff,
  d1bf: offOn, d1cb: named({ 1: "yes", 2: "no" }),
  d00c: n => n >= 0x8901 && n <= 0x8904 ? v("afCustom", { n: num(n - 0x8900, 0) }) : named(AF)(n),
  d00d: n => n === 0x20 ? v("raw")
    : n >= 0x101 && n <= 0x104 ? v("jpeg", { n: num(n - 0x100, 0) })
    : n >= 0x121 && n <= 0x124 ? v("jpegRaw", { n: num(n - 0x120, 0) }) : undefined,
  // signed 16-bit thousandths of an EV
  d00f: n => {
    const ev = ((n << 16) >> 16) / 1000;
    return v("ev", { ev: `${ev > 0 ? "+" : ev < 0 ? "−" : ""}${num(Math.abs(ev), 1, 1)}` });
  },
  d01b: n => n >>> 16 && n & 0xffff ? v("ratio", { a: num(n >>> 16, 0), b: num(n & 0xffff, 0) }) : undefined,
  d01d: n => n === 0 ? v("off") : n >= 1 && n <= 3 ? v("sis", { n: num(n, 0) }) : n === 4 ? v("sisAuto") : undefined,
  // 1/x of full power, as numerator << 16 | denominator (0xffffffff is full)
  d04c: n => {
    const top = n >>> 16, bottom = n & 0xffff;
    if (n === 0xffffffff) return v("flashPower", { x: num(1) });
    return top && bottom ? v("flashPower", { x: num(bottom / top) }) : undefined;
  },
  d07a: packed, d07b: packed, d0c9: packed,
  d0a2: timed([0.5, 1, 2, 4, 8, 15, 30, 60]), d0a3: timed([0.5, 1, 2, 4, 8, 15, 30, 60]),
  d0a4: n => COMPOSITE[n - 1] === undefined ? undefined : seconds(COMPOSITE[n - 1]),
  d0a7: bracket({ 6: [3, 0.3], 8: [3, 0.7], 9: [3, 1], 10: [5, 0.3], 12: [5, 0.7], 13: [5, 1], 14: [7, 0.3], 16: [7, 0.7] }),
  d0a8: bracket({ 2: [3, 0.3], 3: [3, 0.7], 4: [3, 1] }),
  d0ab: bracket({ 2: [3, 0.3], 4: [3, 0.7], 5: [3, 1] }),
  d0a9: wbBracket, d0aa: wbBracket,
  d0ad: n => n === 1 ? v("off") : n === 2 ? v("hdr1") : n === 3 ? v("hdr2") : HDR[n] ? frames(HDR[n]) : undefined,
  d0c7: n => RES[n] ? v(RES[n][1], { mp: num(RES[n][0], 0) }) : undefined,
  d1d0: named({ 1: "off", 2: "motorsports", 3: "airplanes", 4: "trains", 5: "birds", 6: "dogsCats", 7: "people" }),
  d1cc: named({ 1: "halfPress", 2: "afOn", 3: "afOnStartStop" }),
  d00e: n => v("kelvin", { k: num(n, 0) }),
  d0cc: plain, d0cd: plain, d1b0: plain, d1a1: fps, d1a4: fps, d1ad: fps,
};

/** The label for one value of the property `hex`: its name when known, else the camera's own number. */
export function moreLabel(hex: string, value: Value): string {
  const n = Number(value.code);
  const known = Number.isFinite(n) ? FORMATS[hex]?.(n) : undefined;
  return known ?? value.text ?? formatNumber(n, { useGrouping: false });
}
