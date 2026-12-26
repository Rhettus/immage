// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP film simulation tools, for both hosts (tools.ts): the data pack's
// films and papers and darktable's film presets by name, applied as the Film
// Simulation panel applies them (App.tsx, sfTurnOn, sfFilm, sfPaper). The
// photo's params hold a stock as a hash, which an assistant cannot pick, and
// choosing one sets more than the hash (spektrafilm.ts, filmChanges).
import { applyClip } from "../batchPaste";
import { commands } from "../commands";
import { SF_CHOICES } from "../manifest";
import type { Session } from "../session";
import { autoPaper, availablePresets, filmChanges, filmOf, PAPER_AUTO, PAPER_SCAN, paperChanges, paperOf, presetLabel, presetValues,
         SF_PRESETS, type SfPreset, type Stock, type Stocks } from "../spektrafilm";
import { FILM_TOOL_IDS } from "./controls";
import type { Ctx, Request } from "./tools";

const NO_PACK = "the film data is not installed; ask the user to open the Film Simulation panel in Immage and select Download Film Data";

const typeOf = (x: Stock) => `${x.bw ? "black and white" : "color"} ${x.printing ? "paper" : x.positive ? "slide" : "negative"}`;

// what the photo renders with, or would when turned on
function current(s: Session, { stocks }: Stocks) {
  const v = s.values, scan = v.sf_scan_film === 1, film = filmOf(stocks, v.sf_film_hash ?? 0, scan);
  return { enabled: v.sf_on === 1, film: film?.name ?? null,
           paper: scan ? "scan" : paperOf(stocks, v.sf_paper_hash ?? 0, film)?.name ?? null,
           ...(!scan && !v.sf_paper_hash ? { paper_auto: true } : {}) };
}

export async function listFilmSimulations(ctx: Ctx) {
  await ctx.step();
  const { s } = ctx, list = await commands.spektraStocks();
  if (!list.pack || !list.stocks.length) return { available: false, note: NO_PACK, enabled: s.values.sf_on === 1 };
  const films = list.stocks.filter((x) => !x.printing);
  return {
    available: true, current: current(s, list),
    films: films.map((x) => ({ id: x.stock, name: x.name, type: typeOf(x),
      ...(x.positive ? {} : { auto_paper: autoPaper(list.stocks, x)?.name ?? null }) })),
    papers: list.stocks.filter((x) => x.printing).map((x) => ({ id: x.stock, name: x.name, type: typeOf(x) })),
    presets: availablePresets(list).map((p) => {
      const { group, label } = presetLabel(p.name);
      return { id: p.name, name: label, group };
    }),
  };
}

const given = (request: Request, key: string): string | undefined => {
  const v = request[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.trim()) throw new Error(`${key} is a name or id from list_film_simulations`);
  return v.trim();
};

function find<T>(list: T[], what: string, query: string, id: (x: T) => string, name: (x: T) => string): T {
  const q = query.toLowerCase();
  const exact = list.find((x) => id(x).toLowerCase() === q);
  if (exact) return exact;
  const named = list.filter((x) => name(x).toLowerCase() === q);
  if (named.length === 1) return named[0];
  throw new Error(named.length ? `more than one ${what} is called ${query}; give its id: ${named.map(id).join(", ")}`
    : `no ${what} is called ${query}; list_film_simulations shows them`);
}
const findFilmPreset = (query: string): SfPreset =>
  find(SF_PRESETS, "film preset", query, (p) => p.name, (p) => presetLabel(p.name).label);

// the History step's detail in the window: the film's or preset's own name
export function filmStepDetail(request: Request): string {
  const { film, preset, paper } = request;
  if (typeof film === "string") return film;
  if (typeof preset === "string") {
    try { return presetLabel(findFilmPreset(preset).name).label; } catch { return preset; }
  }
  return typeof paper === "string" ? paper : "";
}

export async function applyFilmSimulation(ctx: Ctx, request: Request) {
  await ctx.step();
  const { s } = ctx, { enabled } = request;
  if (enabled !== undefined && enabled !== null && typeof enabled !== "boolean") throw new Error("enabled is true or false");
  const film = given(request, "film"), paper = given(request, "paper"), preset = given(request, "preset");
  let entries: [string, number][];
  if (enabled === false) {
    if (film || paper || preset) throw new Error("enabled false turns the film simulation off; give no film, paper or preset with it");
    entries = s.values.sf_on === 1
      ? [["sf_on", 0], ...Object.keys(SF_CHOICES).map((id): [string, number] => [id, s.neutral[id]])] : [];
  } else {
    // the app asks the user before a film simulation replaces a conversion
    if (s.values.neg_on === 1)
      throw new Error("this photo is a converted negative, which a film simulation would replace; ask the user to turn the conversion off first");
    const list = await commands.spektraStocks(), { stocks } = list;
    if (!list.pack || !stocks.length) throw new Error(NO_PACK);
    if (preset && !availablePresets(list).length) throw new Error("the film presets are not available with the installed film data");
    const p = preset ? findFilmPreset(preset) : null;
    if (p && !availablePresets(list).includes(p)) throw new Error(`the installed film pack does not have the films ${p.name} needs`);
    const stock = film ? find(stocks.filter((x) => !x.printing), "film", film, (x) => x.stock, (x) => x.name) : null;
    const word = paper?.toLowerCase();
    const pick = !paper ? null : word === "auto" ? PAPER_AUTO : word === "scan" ? PAPER_SCAN
      : find(stocks.filter((x) => x.printing), "paper", paper, (x) => x.stock, (x) => x.name).hash;
    // each choice as the panel makes it, on top of the one before
    const next: Record<string, number> = { ...s.values, sf_on: 1 };
    const add = (more: [string, number][]) => { Object.assign(next, Object.fromEntries(more)); };
    if (s.values.sf_on !== 1) add(Object.entries(SF_CHOICES));
    if (p) {
      // the identity the undo step has to hold, as the panel reads it first
      await s.refreshFilmPackIdentity();
      await ctx.step();
      add(presetValues(p, list.default_pack));
    }
    if (stock) add(filmChanges(stocks, next, stock));
    if (pick !== null) {
      const on = filmOf(stocks, next.sf_film_hash ?? 0, next.sf_scan_film === 1);
      if (on?.positive && pick !== PAPER_SCAN) throw new Error(`${on.name} is a slide film, which is scanned and has no print; leave paper out`);
      add(paperChanges(stocks, next, pick));
    }
    // a preset goes whole: applyClip writes the pack identity only with all its fields
    const whole = new Set(p ? presetValues(p).map(([id]) => id) : []);
    entries = Object.entries(next).filter(([id, v]) => whole.has(id) || s.values[id] !== v);
  }
  const before = { ...s.values };
  if (entries.some(([id, v]) => s.values[id] !== v)) ctx.mutate(() => applyClip(s, { values: Object.fromEntries(entries) }));
  await ctx.step();
  const moved = Object.keys(s.values).filter((id) => before[id] !== undefined && Math.abs(before[id] - s.values[id]) > 1e-9);
  if (moved.length) ctx.touched();
  return {
    ...current(s, await commands.spektraStocks()),
    simple_controls_changed: Object.fromEntries(moved.filter((id) => !FILM_TOOL_IDS.has(id))
      .map((id) => [id, { before: before[id], after: s.values[id] }])),
  };
}
