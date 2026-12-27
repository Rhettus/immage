// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Simple's badge for Advanced edits: instances on and changed from
// darktable's defaults that no Simple slider shows (a second instance, a
// module Simple has no map for), counted per Adjustments group
import type { Instance, ModuleState, SchemaField } from "./commands";
import { LAYOUTS, shows } from "./advancedLayout";
import { mapsFor, REMOVAL_OP } from "./manifest";

type Inst = Pick<Instance, "op" | "priority" | "name" | "hand_edited" | "enabled" | "changed" | "owner">;

// Simple drives the module's first instance, or the instance its map names
// (B&W's "channelmixerrgb#bw")
export const simpleShows = (i: Inst) =>
  i.priority === 0 && mapsFor(i.op).length > 0 || i.hand_edited && mapsFor(`${i.op}#${i.name}`).length > 0;

// group id -> how many such instances its cards hold. masks', shared and
// looks' instances belong to their tools, not to a group
export function advancedEdits<T extends Inst>(list: T[]) {
  const counts = new Map<string, number>();
  const modules: { instance: T; title: string }[] = [];
  for (const i of list) {
    if (i.owner !== null || !i.enabled || !i.changed || simpleShows(i)) continue;
    const l = LAYOUTS.find((x) => x.op === i.op && shows(x, i));
    if (!l) continue;
    counts.set(l.group, (counts.get(l.group) ?? 0) + 1);
    modules.push({ instance: i, title: l.title });
  }
  return { counts, modules };
}

// Copy Settings' Advanced modules: the same instances, on or off, except
// those darktable's own copy leaves out (per-camera, hidden, deprecated:
// `copyable`) and those with a drawn mask, whose shapes are this photo's
export const advancedCopies = (list: Instance[]) =>
  list.filter((i) => i.owner === null && i.changed && i.copyable && i.op !== REMOVAL_OP && !i.masked && !simpleShows(i));

// what the Copy Settings dialog lists under Advanced modules: one row for each
// kind of module advancedCopies takes, with its instances' names, and one for
// each it cannot take, with the reason. white balance and orientation are
// left out, as their own groups say what happens to them
export type CopyModule = { op: string; title: string; labels: string[]; blocked?: "masked" | "camera" };
const SAID_ELSEWHERE = new Set(["temperature", "flip", "lens", REMOVAL_OP]);
export function copyModules(list: Instance[]): CopyModule[] {
  const rows = new Map<string, CopyModule>();
  for (const i of list) {
    if (i.owner !== null || !i.changed || !i.in_history || simpleShows(i) || SAID_ELSEWHERE.has(i.op)) continue;
    const blocked = i.masked ? "masked" : i.copyable ? undefined : "camera";
    const title = LAYOUTS.find((x) => x.op === i.op && shows(x, i))?.title;
    // a module Immage has no card for is still copied, so it is still listed
    if (!title && blocked) continue;
    const key = `${i.op} ${blocked ?? ""}`;
    const row = rows.get(key) ?? { op: i.op, title: title ?? i.op, labels: [], ...(blocked ? { blocked } : {}) };
    if (i.label) row.labels.push(i.label);
    rows.set(key, row);
  }
  return [...rows.values()];
}

// and the changed instances Simple drives, whose Advanced settings its
// sliders may not say (Session.copyAdvanced asks, field by field). AgX goes
// with Profile (Session.copyAgx), the conversions, Crop, Orientation and the
// input profile with their own groups. darktable copies no lens module, as
// its params name the lens; its other settings are safe (photoField)
const OWN_GROUP = new Set(["agx", "negadoctor", "spektrafilm", "crop", "flip", "colorin"]);
export const basicCopies = (list: Instance[]) =>
  list.filter((i) => i.owner === null && i.changed && (i.copyable || i.op === "lens") && !i.masked && simpleShows(i) && !OWN_GROUP.has(i.op));

// settings that describe the photo, its camera or its lens: never copied.
// white balance goes with its own group
const PHOTO_FIELDS: Record<string, RegExp> = {
  lens: /^(crop|focal|aperture|distance|camera|lens|lens_pick|lens_lensfun|md_version|has_been_set|reserved\b.*)$/,
  channelmixerrgb: /^(illuminant|illum_fluo|illum_led|x|y|temperature|wb_x|wb_y|checker_box.*)$/,
  denoiseprofile: /^[ab]\[/,
  ashift: /^last_/,
};
export const photoField = (op: string, path: string) => !!PHOTO_FIELDS[op]?.test(path);

// every number a module's schema holds, as the engine names it
// ("center.x", "x[2][0]")
export function schemaPaths(fields: SchemaField[]): string[] {
  const indexed = (path: string, dims: number[]): string[] => dims.length
    ? Array.from({ length: dims[0] }, (_, i) => indexed(`${path}[${i}]`, dims.slice(1))).flat() : [path];
  return fields.flatMap((f) => {
    if (f.type === "char" || f.element === "char") return [];
    const paths = indexed(f.path, f.dims ?? []);
    return f.members?.length ? paths.flatMap((p) => schemaPaths(f.members!).map((m) => `${p}.${m}`)) : paths;
  });
}

// one copied instance: its whole state, as module_state replies it, or with
// `fields` only those settings, on top of what the sliders paste. `sensor`
// is the source's when the settings suit that kind of sensor alone
export type AdvancedCopy = { op: string; priority: number; name: string; state: ModuleState;
  fields?: Record<string, number>; sensor?: string };

// the instance of the target's `list` a copy pastes onto, as darktable's
// paste picks it (history.c, _merge_target): one with the same name, else an
// unnamed one with the same priority; none means a new instance. a tool's
// instance, a masked one or one already pasted onto is never picked. masks'
// instances take priorities too, so an unnamed copy that finds its own taken
// goes to the next unnamed one: else each paste would add another
export function pasteTarget(list: Instance[], c: AdvancedCopy, used: Set<string>) {
  const free = list.filter((i) => i.op === c.op && i.owner === null && !i.masked && !used.has(`${i.op}#${i.priority}`));
  const unnamed = free.filter((i) => !i.hand_edited);
  return (c.name ? free.find((i) => i.hand_edited && i.name === c.name) : undefined)
    ?? unnamed.find((i) => i.priority === c.priority)
    ?? (!c.name && c.priority > 0 ? unnamed.find((i) => i.priority > 0) : undefined);
}
