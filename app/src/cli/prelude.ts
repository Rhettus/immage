// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What a browser gives the page's modules and QuickJS does not, for the
// command line's script (cli/main.ts, run by cli_js.rs). Imported first, so
// it is in place before any module of the app runs. English only: the
// command line's text is English, and no photo's edit depends on a locale.
/* eslint-disable @typescript-eslint/no-explicit-any */
const g = globalThis as any;

g.window = g;
g.self = g;
g.addEventListener = () => {};
g.removeEventListener = () => {};
g.dispatchEvent = () => true;
g.navigator = { language: "en", languages: ["en"], platform: "", userAgent: "immage-cli" };
g.console = { log() {}, info() {}, debug() {}, warn() {}, error() {} };
const kept = new Map<string, string>();
g.localStorage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, String(v)),
  removeItem: (k: string) => void kept.delete(k),
};
g.structuredClone ??= (v: unknown) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

// timers on a clock of their own: cli_js.rs runs the next one when no other
// work is left, so a wait costs no real time and the order stays the browser's
let now = 0, lastId = 0;
const timers = new Map<number, { at: number; f: (...a: unknown[]) => void; a: unknown[] }>();
g.setTimeout = (f: (...a: unknown[]) => void, ms = 0, ...a: unknown[]) => {
  timers.set(++lastId, { at: now + Math.max(0, Number(ms) || 0), f, a });
  return lastId;
};
g.clearTimeout = (id: number) => void timers.delete(id);
g.setInterval = () => { throw new Error("setInterval is not available here"); };
g.clearInterval = g.clearTimeout;
g.requestAnimationFrame = (f: (t: number) => void) => g.setTimeout(() => f(now), 16);
g.cancelAnimationFrame = g.clearTimeout;
g.performance = { now: () => now };
// cli_js.rs: false when no timer is left
g.__nextTimer = () => {
  let next: [number, { at: number; f: (...a: unknown[]) => void; a: unknown[] }] | null = null;
  for (const t of timers) if (!next || t[1].at < next[1].at) next = t;
  if (!next) return false;
  timers.delete(next[0]);
  now = Math.max(now, next[1].at);
  next[1].f(...next[1].a);
  return true;
};

// cli_js.rs, when a call ends
g.__clearTimers = () => timers.clear();

// identifiers only; nothing secret is made here
g.crypto ??= {
  getRandomValues<T extends ArrayBufferView>(a: T): T {
    const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
    return a;
  },
  randomUUID: () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (Number(c) ^ (Math.floor(Math.random() * 256) & (15 >> (Number(c) / 4)))).toString(16)),
};

const fixed = (n: number, o: { maximumFractionDigits?: number; minimumFractionDigits?: number } = {}) => {
  const max = o.maximumFractionDigits ?? 3;
  let s = Number(n).toFixed(Math.max(max, o.minimumFractionDigits ?? 0));
  if ((o.minimumFractionDigits ?? 0) < max && s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
};
g.Intl ??= {
  getCanonicalLocales: (l?: string | string[]) => [l ?? []].flat().map(String),
  Locale: class { baseName: string; language: string;
    constructor(t: string) { this.baseName = String(t); this.language = this.baseName.split("-")[0]; }
    maximize() { return this; } toString() { return this.baseName; } },
  NumberFormat: class { o: any; constructor(_l?: unknown, o: any = {}) { this.o = o; }
    format(n: number) { return fixed(n, this.o); }
    formatToParts(n: number) { return [{ type: "integer", value: this.format(n) }]; }
    resolvedOptions() { return { locale: "en", ...this.o }; } },
  DateTimeFormat: class { format(d: number | Date) { return new Date(d).toISOString(); }
    formatToParts(d: number | Date) { return [{ type: "literal", value: this.format(d) }]; }
    resolvedOptions() { return { locale: "en", timeZone: "UTC" }; } },
  PluralRules: class { select(n: number) { return n === 1 ? "one" : "other"; }
    resolvedOptions() { return { locale: "en" }; } },
  Collator: class { compare(a: string, b: string) { return a < b ? -1 : a > b ? 1 : 0; } },
  ListFormat: class { format(l: Iterable<string>) { return [...l].join(", "); } },
  RelativeTimeFormat: class { format(n: number, u: string) { return `${n} ${u}`; } },
  DisplayNames: class { of(c: string) { return c; } },
  Segmenter: class { segment(s: string) { return [...s].map((segment, index) => ({ segment, index })); } },
  supportedValuesOf: () => [],
};

// UTF-8 only, as the engine speaks
g.TextEncoder ??= class {
  encode(s = "") {
    const out: number[] = [];
    for (const ch of s) {
      const c = ch.codePointAt(0)!;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }
};
g.TextDecoder ??= class {
  decode(b?: ArrayBuffer | ArrayBufferView) {
    if (!b) return "";
    const u = b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    let s = "";
    for (let i = 0; i < u.length;) {
      const a = u[i++];
      let c = a;
      if (a >= 0xf0) c = ((a & 7) << 18) | ((u[i++] & 63) << 12) | ((u[i++] & 63) << 6) | (u[i++] & 63);
      else if (a >= 0xe0) c = ((a & 15) << 12) | ((u[i++] & 63) << 6) | (u[i++] & 63);
      else if (a >= 0xc0) c = ((a & 31) << 6) | (u[i++] & 63);
      s += String.fromCodePoint(c);
    }
    return s;
  }
};
