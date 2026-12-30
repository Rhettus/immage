// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP server's view of Simple's controls (mcp.ts): which sliders, toggles
// and choices apply to the open photo, and whether a value may be set. It
// applies the rules PanelView.tsx does when it draws a panel, so an agent is
// offered what a user would see, and refuses what Session.setMany would drop
// without a word (an id it does not map, a tone mapper a photo cannot take).
import { DELETE_PRESET, LOAD_PRESET, NO_TM_CHOICES, NON_RAW_PROFILE_OPTIONS, TM_AGX, TM_NONE, choiceShows,
  controlUsable, panels, routedControl, type Control, type Panel } from "../manifest";
import type { Session } from "../session";
import { SF_FIELDS, SF_PACK_FIELDS, sfId } from "../spektrafilm";

export type Listed = {
  c: Control; id: string; panel: Panel; section: string; options?: [string, number][];
  lo: number; hi: number;
};

const EPS = 1e-9;

// the film simulation's switch, stocks and data pack: mcp/film.ts sets them,
// as a stock is a hash here and choosing one sets other controls too
export const FILM_TOOL_IDS = new Set(["sf_on", ...["film_hash", "paper_hash", "scan_film", ...SF_PACK_FIELDS].map(sfId)]);
const FILM_IDS = new Set([...FILM_TOOL_IDS, ...SF_FIELDS.map((x) => sfId(x.field))]);

// a choice's values the photo can take
function optionsOf(s: Session, c: Control): [string, number][] | undefined {
  if (c.kind === "toggle") return [["Off", 0], ["On", 1]];
  if (c.kind !== "choice") return undefined;
  const base = c.id === "profile" && !s.toneMappable ? NON_RAW_PROFILE_OPTIONS
    : c.optionsFor ? c.optionsFor(s.context, s.values[c.id] ?? s.neutral[c.id] ?? 0) : c.options ?? [];
  // the menu's own actions (load a preset, delete one) are not values
  const real = base.filter(([, v]) => v !== LOAD_PRESET && v !== DELETE_PRESET);
  // Session.setMany drops any other tone mapper on a photo with none to give
  return c.id === "tm_mode" && !s.toneMappable ? real.filter(([, v]) => v === TM_NONE) : real;
}

/**
 * Every control that applies to the open photo, by id, in the panels' order.
 * A converted negative's own slider stands in for Temp, Tint, Whites and
 * Dehaze (routedControl), so an agent edits that.
 */
export function listed(s: Session): Map<string, Listed> {
  const v = s.values, out = new Map<string, Listed>();
  for (const panel of panels) {
    // Simple hides a panel its showIf refuses (B&W Mix in color); a hidden
    // panel belongs to a tool (Crop, Upright) but its controls are Simple's too
    if (panel.showIf && !panel.showIf(v)) continue;
    for (const sec of panel.sections) for (const c0 of sec.controls) {
      if (c0.internal || !choiceShows(c0.id, v) || (c0.id === "whites_brilliance" && v.tm_mode !== TM_AGX)) continue;
      // the film's other controls wait for the simulation, as the panel's steps do
      if (FILM_TOOL_IDS.has(c0.id) || (FILM_IDS.has(c0.id) && v.sf_on !== 1)) continue;
      // a RAW-only control on a JPEG, a negative's or a film simulation's greyed ones
      if (!controlUsable(c0, v, s.raw)) continue;
      const c = routedControl(c0, v);
      if (out.has(c.id)) continue;
      out.set(c.id, { c, id: c.id, panel, section: sec.title, options: optionsOf(s, c),
                      lo: c.typed?.min ?? c.min, hi: c.typed?.max ?? c.max });
    }
  }
  return out;
}

const shown = (c: Control, v: number): string | undefined => { try { return c.format(v); } catch { return undefined; } };

export function describe(s: Session, l: Listed) {
  const { c } = l, neutral = s.neutral[l.id] ?? c.neutral ?? 0, value = s.values[l.id] ?? neutral;
  return {
    id: l.id, label: c.label, panel: l.panel.id, panel_title: l.panel.title, section: l.section,
    kind: c.kind ?? "slider", min: l.lo, max: l.hi, step: c.step, neutral, value,
    units_example: shown(c, neutral), value_display: shown(c, value),
    ...(l.options ? { options: l.options.map(([label, v]) => ({ label, value: v })) } : {}),
    ...(l.panel.hidden ? { edited_by_tool: true } : {}),
    ...(c.rawOnly ? { raw_only: true } : {}),
  };
}

// a panel's controls; "basic" when none is named
export function panelControls(s: Session, panel: string) {
  const all = listed(s);
  if (!panels.some((p) => p.id === panel)) throw new Error(`no panel is called ${panel}; panels: ${panels.map((p) => p.id).join(", ")}`);
  return [...all.values()].filter((l) => l.panel.id === panel).map((l) => describe(s, l));
}

export function index(s: Session) {
  const counts = new Map<string, number>();
  for (const l of listed(s).values()) counts.set(l.panel.id, (counts.get(l.panel.id) ?? 0) + 1);
  return panels.filter((p) => counts.has(p.id)).map((p) => ({
    id: p.id, title: p.title, controls: counts.get(p.id), ...(p.hidden ? { edited_by_tool: true } : {}),
  }));
}

// a value on the control's step, as Session.snap and typedValue round it
// (a non-linear slider keeps its value), with float noise removed
export const onStep = (c: Control, v: number) => c.slider ? v : Number((Math.round(v / c.step) * c.step).toPrecision(12));

export type Checked = { entries: [string, number][]; snapped: Record<string, { asked: number; applied: number }>; rejected: string[] };

/**
 * Every entry checked before any is applied: the caller changes nothing when
 * `rejected` is not empty.
 */
export function check(s: Session, request: unknown): Checked {
  const out: Checked = { entries: [], snapped: {}, rejected: [] };
  if (!request || typeof request !== "object" || Array.isArray(request) || !Object.keys(request).length) {
    out.rejected.push("values must be an object of control ids and numbers");
    return out;
  }
  const all = listed(s), asked = request as Record<string, unknown>;
  const nextTm = typeof asked.tm_mode === "number" ? asked.tm_mode : s.values.tm_mode;
  for (const [id, v] of Object.entries(asked)) {
    const l = all.get(id);
    if (!l && FILM_IDS.has(id)) {
      out.rejected.push(`${id}: ${FILM_TOOL_IDS.has(id) ? "set it with apply_film_simulation" : "turn the film simulation on first (apply_film_simulation)"}`);
      continue;
    }
    if (!l) { out.rejected.push(`${id}: no such control for this photo (list_controls shows the ones that apply)`); continue; }
    if (typeof v !== "number" || !Number.isFinite(v)) { out.rejected.push(`${id}: ${JSON.stringify(v)} is not a finite number`); continue; }
    if (l.options) {
      const hit = l.options.find(([, o]) => o === v);
      if (!hit) {
        out.rejected.push(`${id}: ${v} is not one of its options (${l.options.map(([n, o]) => `${o} = ${n}`).join(", ")})`);
        continue;
      }
    } else if (v < l.lo - EPS || v > l.hi + EPS) {
      out.rejected.push(`${id}: ${v} is outside ${l.lo} to ${l.hi}`);
      continue;
    }
    // Session.setMany leaves these modules choices at the tone mapper alone when there is none
    if (id in NO_TM_CHOICES && v === 0 && (!s.toneMappable || nextTm === TM_NONE)) {
      out.rejected.push(`${id}: ${v} needs a tone mapper, and this photo has none`);
      continue;
    }
    const applied = l.options ? v : Math.min(l.hi, Math.max(l.lo, onStep(l.c, v)));
    if (applied !== v) out.snapped[id] = { asked: v, applied };
    out.entries.push([id, applied]);
  }
  return out;
}
