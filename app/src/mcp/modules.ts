// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The MCP server's Advanced tools (mcp.ts): darktable's modules by their own
// fields. Edits go through the Session paths an Advanced card uses (setFields,
// setAdvancedEnabled, reloadAdvanced), with the card layout's own side
// effects (editOf), so the Simple controls on the same module read the new
// settings afterwards. Fields come from the engine's schema: an unknown path,
// a value past its limits or a name the enum lacks refuses the whole call.
import { LAYOUTS, editOf, shows } from "../advancedLayout";
import { TONE_MAPPER_OPS, REMOVAL_OP } from "../manifest";
import { IN_PLACE_REFUSED, inPlaceAllowed } from "../denoiseMode";
import { commands, type Instance, type ModuleSchema, type SchemaField } from "../commands";
import type { Session } from "../session";
import type { Ctx } from "./tools";

// the cards that edit more than numbers in a module's fields: spots and warps
// are shapes, a raster file is one the photo's own sidecar holds, and removals
// made in place are pixels only the Heal panel makes
const DENIED = new Set(["liquify", "retouch", "rasterfile", REMOVAL_OP]);
const WHOLE = new Set(["bool", "char", "int8", "uint8", "short", "ushort", "int", "uint", "long", "ulong", "enum"]);
const NUMBER = new Set([...WHOLE, "float", "double"]);
// arrays past this many elements (curves, tables) are left to the module's own tools
const MAX_LEAVES = 64;

export type Leaf = {
  path: string; type: string; min: number | null; max: number | null; default: number | null;
  values?: { name: string; value: number }[]; description?: string | null;
};

const schemas = new Map<string, Promise<ModuleSchema>>();
export const forgetSchemas = () => schemas.clear();
export function schemaOf(op: string): Promise<ModuleSchema> {
  let p = schemas.get(op);
  if (!p) { p = commands.moduleSchema(op); schemas.set(op, p); p.catch(() => schemas.delete(op)); }
  return p;
}

const leafOf = (f: SchemaField, path: string, def: number | null | undefined): Leaf => ({
  path, type: f.type, min: f.min ?? null, max: f.max ?? null, default: def ?? null,
  ...(f.values ? { values: f.values.map(({ name, value }) => ({ name, value })) } : {}), description: f.description,
});

// the numeric fields a module's params hold, one per number, with arrays
// spelled out as darktable's introspection names their elements
export function leavesOf(schema: ModuleSchema): { leaves: Leaf[]; skipped: string[] } {
  const leaves: Leaf[] = [], skipped: string[] = [];
  for (const f of schema.fields) {
    if (NUMBER.has(f.type)) { leaves.push(leafOf(f, f.path, f.default)); continue; }
    if (f.type !== "array" || !f.dims) { if (f.type !== "string") skipped.push(f.path); continue; }
    const total = f.dims.reduce((a, b) => a * b, 1);
    const names: string[] = [];
    for (let k = 0; k < total; k++) {
      let rest = total, name = f.path;
      for (const d of f.dims) { rest /= d; name += `[${Math.floor(k / rest) % d}]`; }
      names.push(name);
    }
    if (f.element && NUMBER.has(f.element) && total <= MAX_LEAVES) {
      names.forEach((name, k) => leaves.push(leafOf(f, name, f.defaults?.[k])));
    } else if (f.element === "struct" && f.members && total * f.members.length <= MAX_LEAVES) {
      names.forEach((name, k) => {
        for (const m of f.members!) if (NUMBER.has(m.type)) leaves.push(leafOf(m, `${name}.${m.path}`, f.member_defaults?.[k]?.[m.path]));
      });
    } else skipped.push(f.path);
  }
  return { leaves, skipped };
}

async function target(op: unknown, instance: unknown) {
  if (typeof op !== "string" || !op) throw new Error("op is the module's darktable name (list_modules shows them)");
  if (DENIED.has(op)) throw new Error(`${op} cannot be edited through this server`);
  const schema = await schemaOf(op).catch((e) => { throw new Error(`${op}: ${e instanceof Error ? e.message : e}`); });
  const list = (await commands.instances()).filter((i) => i.op === op && i.owner === null);
  const inst = instance === undefined || instance === null ? list.find((i) => i.priority === 0) ?? list[0]
    : list.find((i) => typeof instance === "number" ? i.priority === instance : i.hand_edited && i.name === instance)
      ?? (typeof instance === "string" && /^\d+$/.test(instance) ? list.find((i) => i.priority === Number(instance)) : undefined);
  if (!inst) throw new Error(`${op} has no instance ${JSON.stringify(instance)}; its instances: ${
    list.map((i) => `${i.priority}${i.hand_edited ? ` (${i.name})` : ""}`).join(", ") || "none"}`);
  return { schema, inst };
}

const keyOf = (i: Pick<Instance, "op" | "priority">) => `${i.op}#${i.priority}`;
const toneMapperOk = (s: Session, op: string) => !TONE_MAPPER_OPS.has(op) || s.toneMappable;

export async function listModules(s: Session, request: { active_only?: boolean }) {
  const list = (await commands.instances()).filter((i) => i.owner === null);
  const out: unknown[] = [], seen = new Set<string>();
  for (const l of LAYOUTS) {
    if (seen.has(l.op)) continue;
    seen.add(l.op);
    const mine = list.filter((i) => i.op === l.op);
    if (!mine.length) continue;
    const first = mine.find((i) => i.priority === 0) ?? mine[0];
    const on = mine.some((i) => i.enabled);
    if (request.active_only && !on) continue;
    const reason = !toneMapperOk(s, l.op) ? "a tone mapper needs a RAW photo" : first.switchable === false ? "darktable cannot apply it to this photo" : undefined;
    out.push({
      op: l.op, title: l.title, group: l.group, can_edit: !DENIED.has(l.op) && !reason, ...(reason ? { reason } : {}),
      instances: mine.map((i) => ({ priority: i.priority, ...(i.hand_edited ? { name: i.name } : {}), enabled: i.enabled, changed: i.changed })),
    });
  }
  return { modules: out };
}

export async function moduleSchema(request: { op?: unknown }) {
  if (typeof request.op !== "string" || !request.op) throw new Error("op is the module's darktable name (list_modules shows them)");
  if (DENIED.has(request.op)) throw new Error(`${request.op} cannot be edited through this server`);
  const schema = await schemaOf(request.op).catch((e) => { throw new Error(`${request.op}: ${e instanceof Error ? e.message : e}`); });
  const { leaves, skipped } = leavesOf(schema);
  return { op: schema.op, name: schema.name, groups: schema.groups, flags: schema.flags, fields: leaves,
           ...(skipped.length ? { not_editable: skipped } : {}) };
}

// after the host's step (the edits are in the engine; the window's also stops on a cancel)
async function read(ctx: Ctx, inst: Instance, leaves: Leaf[], reload: boolean) {
  const { s } = ctx;
  await ctx.step();
  if (reload) await s.reloadAdvanced(inst.op, inst.priority);
  // loadAdvanced keeps only what it is asked for, so also ask for what an
  // open card loaded: its curve has more elements than the leaves do
  else await s.loadAdvanced(inst.op, inst.priority,
    [...new Set([...(s["advancedFields"].get(keyOf(inst)) ?? []), ...leaves.map((l) => l.path)])]);
  const card = s.advanced.get(keyOf(inst));
  if (!card) throw new Error(`${inst.op} could not be read`);
  return card;
}

export async function getModule(ctx: Ctx, request: { op?: unknown; instance?: unknown; all?: boolean }) {
  const { schema, inst } = await target(request.op, request.instance);
  const { leaves, skipped } = leavesOf(schema);
  const card = await read(ctx, inst, leaves, false);
  const params: Record<string, number> = {}, changed: Record<string, { value: number; default: number | null }> = {};
  for (const l of leaves) {
    const value = card.params[l.path];
    if (typeof value !== "number") continue;
    params[l.path] = value;
    const d = card.defaults[l.path] ?? l.default;
    if (d === null || d === undefined || Math.abs(value - d) > 1e-6) changed[l.path] = { value, default: d ?? null };
  }
  return { op: inst.op, priority: inst.priority, ...(inst.hand_edited ? { name: inst.name } : {}), enabled: card.enabled,
           ...(request.all ? { params } : { changed, unchanged_fields: Object.keys(params).length - Object.keys(changed).length }),
           ...(skipped.length ? { not_editable: skipped } : {}) };
}

// one value as the field takes it: an enum by name or number, a switch as
// true or false, a whole-number field only a whole number, within its limits
function field(l: Leaf, v: unknown): number | string {
  if (l.values) {
    const hit = typeof v === "string" ? l.values.find((e) => e.name.toLowerCase() === v.toLowerCase())
      : typeof v === "number" ? l.values.find((e) => e.value === v) : undefined;
    return hit ? hit.value : `${JSON.stringify(v)} is not one of ${l.values.map((e) => `${e.value} = ${e.name}`).join(", ")}`;
  }
  const n = typeof v === "boolean" && l.type === "bool" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return `${JSON.stringify(v)} is not a finite number`;
  if (WHOLE.has(l.type) && !Number.isInteger(n)) return `${n} is not a whole number`;
  if (l.type === "bool" && n !== 0 && n !== 1) return `${n} is not 0 or 1`;
  if ((l.min !== null && n < l.min) || (l.max !== null && n > l.max)) return `${n} is outside ${l.min ?? "-inf"} to ${l.max ?? "inf"}`;
  return n;
}

export async function setModule(ctx: Ctx, request: { op?: unknown; instance?: unknown; params?: unknown; enabled?: unknown }) {
  const { s } = ctx;
  const { schema, inst } = await target(request.op, request.instance);
  const { leaves } = leavesOf(schema);
  const asked = request.params, enable = request.enabled;
  if (asked !== undefined && (!asked || typeof asked !== "object" || Array.isArray(asked))) throw new Error("params is an object of field paths and values");
  if (enable !== undefined && typeof enable !== "boolean") throw new Error("enabled is true or false");
  const entries = Object.entries((asked ?? {}) as Record<string, unknown>);
  if (!entries.length && enable === undefined) throw new Error("give params, enabled, or both");
  const known = new Map(leaves.map((l) => [l.path, l]));
  const rejected: string[] = [], edit: Record<string, number> = {};
  for (const [path, v] of entries) {
    const l = known.get(path);
    if (!l) { rejected.push(`${path}: no such field (module_schema shows ${inst.op}'s)`); continue; }
    const r = field(l, v);
    if (typeof r === "string") rejected.push(`${path}: ${r}`); else edit[path] = r;
  }
  // a change to a field switches the module on, as in darktable and the cards
  const turnsOn = enable === true || (enable === undefined && entries.length > 0 && !inst.enabled);
  if (turnsOn && inst.switchable === false) rejected.push(`${inst.op} cannot be applied to this photo`);
  if (turnsOn && inst.op === "aidenoise" && !inst.enabled && !inPlaceAllowed()) rejected.push(IN_PLACE_REFUSED);
  if (turnsOn && !toneMapperOk(s, inst.op)) rejected.push(`${inst.op} is a tone mapper, and this photo has none to give (not a RAW)`);
  if (turnsOn && TONE_MAPPER_OPS.has(inst.op) && toneMapperOk(s, inst.op)) {
    await s.loadInstances();
    const others = s.activeToneMappers({ op: inst.op, priority: inst.priority });
    if (others.length) rejected.push(`${others.map((o) => o.title).join(", ")} is on, and two tone mappers would apply together: turn it off first (set_module enabled false, or set_adjustments tm_mode)`);
  }
  if (rejected.length) throw new Error(`nothing was changed; rejected: ${rejected.join("; ")}`);

  const before = { ...s.values }, card = await read(ctx, inst, leaves, false);
  const was = { enabled: card.enabled, params: JSON.stringify(card.params) };
  const layout = LAYOUTS.find((l) => l.op === inst.op && shows(l, inst));
  const c = s.context, size = { width: c.sensorWidth, height: c.sensorHeight };
  const full = layout ? Object.entries(edit).reduce((acc, [path, v]) => ({ ...acc, ...editOf(layout, path, v, { ...card.params, ...acc }, size) }), {} as Record<string, number>) : edit;
  // setting a module's params turns it on. the engine holds them as floats
  const differs = (path: string, v: number) => {
    const was = card.params[path];
    return typeof was !== "number" || Math.fround(was) !== Math.fround(v);
  };
  const changes = (enable !== undefined && enable !== card.enabled)
    || (Object.keys(full).length > 0 && (!card.enabled || Object.entries(full).some(([path, v]) => differs(path, v))));
  ctx.mutate(() => {
    if (changes) s.endBaseline();
    if (Object.keys(full).length) s.setFields(inst.op, inst.priority, full);
    if (enable !== undefined && (enable === false || !Object.keys(full).length)) s.setAdvancedEnabled(inst.op, inst.priority, enable);
  });
  const after = await read(ctx, inst, leaves, true);
  const applied: Record<string, number> = {}, also: Record<string, number> = {};
  for (const [path, v] of Object.entries(full)) (path in edit ? applied : also)[path] = after.params[path] ?? v;
  const simple: Record<string, { before: number; after: number }> = {};
  for (const [id, v] of Object.entries(s.values)) if (before[id] !== undefined && Math.abs(before[id] - v) > 1e-9) simple[id] = { before: before[id], after: v };
  // mcp.ts keeps this out of the reply
  const changed = after.enabled !== was.enabled || JSON.stringify(after.params) !== was.params || Object.keys(simple).length > 0;
  return { changed, op: inst.op, priority: inst.priority, enabled: after.enabled, applied,
           ...(Object.keys(also).length ? { also_set_by_the_module: also } : {}),
           ...(Object.keys(simple).length ? { simple_controls_changed: simple } : {}) };
}
