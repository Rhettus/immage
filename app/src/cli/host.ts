// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Tauri packages, for the command line's script (cli/main.ts): the
// bundle (cli.rolldown.config.mjs) puts this module in place of
// @tauri-apps/* and @immporter/api. invoke() sends the engine the request
// the Rust command of that name would (verify/shim.mjs does the same under
// Node), through functions cli_js.rs gives the script:
//   __engine(line)  one request line to the engine, its reply line back
//   __read(name)    "preview" or "range": the file the engine just wrote there
//   __settings()    the app's settings.json, as JSON text
//   __presets()     the app's presets.json as text, "" when there is none
//   __exportPresets()  its export-presets.json the same way
//   __files         { preview, range }: the paths the engine writes them to
// The script has no other way to files, the network or the app's state. A
// command missing here fails the photo: runPaste lets some failures pass
// silently, so main.ts also checks `missing` before it reports success.
/* eslint-disable @typescript-eslint/no-explicit-any */
const host = globalThis as any;

export const missing: string[] = [];

function engine(req: Record<string, unknown>): any {
  const reply = JSON.parse(host.__engine(JSON.stringify(req)));
  if (!reply.ok) throw new Error(reply.error ?? "engine request failed");
  return reply;
}

const without = ({ ok: _ok, ms: _ms, ...rest }: any) => rest;
const given = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

// width and height, then the bytes, as the Rust commands frame them
function sized(width: number, height: number, bytes: ArrayBuffer, head: Uint8Array = new Uint8Array(0)): ArrayBuffer {
  const out = new ArrayBuffer(8 + head.length + bytes.byteLength);
  const v = new DataView(out);
  v.setUint32(0, width, true);
  v.setUint32(4, height, true);
  new Uint8Array(out, 8).set(head);
  new Uint8Array(out, 8 + head.length).set(new Uint8Array(bytes));
  return out;
}

// whether an AI model is in the models folder. Not a command: `process` has no
// way to ask, so a preset with an AI mask stops there as before
export const modelInstalled = (id: string): boolean => host.__model_installed(id);

// the last photo opened: a RAW-only preset skips a photo that is not (cli/main.ts)
export const opened = { raw: true };

const COMMANDS: Record<string, (a: any) => unknown> = {
  settings_all: () => JSON.parse(host.__settings()),
  // the app's settings are never changed from here
  settings_set: () => null,
  presets_load: () => { const text = host.__presets(); return text ? JSON.parse(text) : []; },
  export_presets_load: () => { const text = host.__exportPresets(); return text ? JSON.parse(text) : null; },
  meta: ({ imgid }) => engine({ cmd: "meta", imgid }),
  paste_batch: (a) => engine({ cmd: "paste_batch", ...a }),
  history_discard: ({ imgid, token, options }) => engine({ cmd: "history_discard", imgid, token: token ?? 0, ...options }),
  open_image: ({ path, imgid, editOnly }) => {
    const r = engine({ cmd: "open", path, imgid: imgid ?? -1,
      ...(editOnly ? { pipe: "none", needs_decoded: editOnly === "decoded" } : {}) }) as { raw?: boolean };
    opened.raw = r.raw !== false;
    return r;
  },
  close_image: () => {
    try { return engine({ cmd: "close" }); } catch (e: any) { if (e?.message !== "no image open") throw e; return null; }
  },
  get_params: ({ modules }) => engine({ cmd: "get", modules }),
  color_profiles: () => engine({ cmd: "color_profiles" }),
  history: ({ saved } = {}) => engine({ cmd: "history", saved: saved ?? false }).items,
  presets: ({ op, priority, action, name, version, imgid }) => engine({ cmd: "presets", op, priority, action, name, version, imgid }),
  module_state: ({ op, priority, enabled, reset, restore, preset }) =>
    engine({ cmd: "module_state", op, priority, reset: reset ?? false, ...given({ enabled, restore, preset }) }),
  masks: ({ fields }) => engine({ cmd: "masks", fields }).masks,
  // read-only, for the MCP mask tools: what the masks see at a point
  sample: ({ x, y, area, stage, layer, mask }) =>
    without(engine({ cmd: "sample", x, y, box: area ?? null, stage: stage ?? null, layer: layer ?? 0, ...given({ mask }) })),
  spots: ({ spots, observedFormIds } = {}) => engine({ cmd: "spots", ...given({ spots, observed_form_ids: observedFormIds }) }),
  spots_enable: ({ on }) => engine({ cmd: "spots_enable", on }),
  hsl_custom: ({ mask, colors, bwMode, invert, opacity, refine } = {}) =>
    engine({ cmd: "hsl_custom", ...given({ mask, colors, bwMode, invert, opacity, refine }) }),
  mask_shapes: ({ name, shapes }) => engine({ cmd: "mask", name, shapes }),
  mask_rename: ({ name, to }) => engine({ cmd: "mask_rename", name, to }),
  mask_delete: ({ name }) => engine({ cmd: "mask_delete", name }),
  instances: () => engine({ cmd: "instances" }).instances,
  instance: ({ action, op, priority, name, other, after, mask }) =>
    without(engine({ cmd: "instance", action, op, priority, ...given({ name, other, after, mask }) })),
  combine: ({ name, members, ranges }) => engine({ cmd: "combine", name, members, ranges: ranges ?? null }),
  set_params: ({ edit: { op, params, enabled, after, before, instance, priority, mask, anchored, invert, opacity, refine } }) =>
    engine({ cmd: "set", op, params, enabled, ...given({ after, before, instance, priority, anchored }),
             ...(mask != null ? { mask, invert: invert ?? false, ...given({ opacity, refine }) } : {}) }),
  save: () => engine({ cmd: "save" }),
  baseline_end: () => engine({ cmd: "baseline_end" }),
  cancel_base: () => null,
  look_amount: ({ amount }) => engine({ cmd: "look_amount", amount }),
  look_apply: ({ path }) => engine({ cmd: "look", path }).look,
  meta_set: ({ imgid, fields }) => engine({ cmd: "meta_set", imgid, ...fields }),
  spektra_stocks: () => without(engine({ cmd: "spektra_stocks" })),
  agx_auto: () => without(engine({ cmd: "agx_auto" })),
  match_camera: ({ imgid, exposure, fields }) => without(engine({ cmd: "match_camera", imgid, exposure, fields })),
  // read-only for `immage mcp`: a module's field layout, and the tone equalizer's measured boost
  module_schema: ({ op }) => without(engine({ cmd: "module_schema", op })),
  toneequal_auto: ({ imgid, priority, name, action }) => engine({ cmd: "toneequal_auto", imgid, priority, name, action }).value,
  // the AI selections, for the MCP mask tools: models the app already has, run
  // untagged and with no `pixels`, so the reply is traced paths and the engine
  // writes nothing. Built from named fields: a `pixels` argument is dropped
  ai_mask: ({ kind, range, inset, backdrop }) =>
    without(engine({ cmd: "ai_mask", kind, ...given({ range, inset }), ...(backdrop ? { backdrop: true } : {}) })),
  ai_object: ({ points, box, inset, backdrop }) =>
    without(engine({ cmd: "ai_object", points, ...given({ box, inset }), ...(backdrop ? { backdrop: true } : {}) })),
  ai_depth: ({ size }) => without(engine({ cmd: "ai_depth", size })),
  // edit_cmds.rs, zones: the size, the reply's statistics, then the map
  zones: ({ width, height, transition, stage }) => {
    const reply = engine({ cmd: "zones", width, height, transition, stage, out: host.__files.range });
    const stats = new TextEncoder().encode(JSON.stringify(reply));
    const head = new Uint8Array(4 + stats.length);
    new DataView(head.buffer).setUint32(0, stats.length, true);
    head.set(stats, 4);
    return sized(width, height, host.__read("range"), head);
  },
  preview: ({ size, edits, withLook, look }) => {
    const reply = engine({ cmd: "preview", size, edits, rgba: host.__files.preview, ...(withLook ? { look } : {}) });
    return sized(reply.width, reply.height, host.__read("preview"));
  },
};

export async function invoke(cmd: string, args: any = {}): Promise<unknown> {
  const run = COMMANDS[cmd];
  if (!run) {
    missing.push(cmd);
    throw new Error(`the command line cannot run ${cmd}`);
  }
  return run(args);
}

// what the app's modules import besides invoke; none of it is used on the paths the command line runs
export class Channel<T = unknown> { onmessage: (m: T) => void = () => {}; }
export const convertFileSrc = (p: string) => p;
export const transformCallback = () => 0;
export const isTauri = () => false;
export const listen = async () => () => {};
export const once = listen;
export const emit = async () => {};
export const getCurrentWindow = () => ({ listen, once, emit });
export const getCurrentWebviewWindow = getCurrentWindow;
export const api: any = new Proxy({}, { get: () => () => { throw new Error("Immich is not available here"); } });
// the opener, process, updater and Immich modules: on a path the command line runs, a call is a fault
const absent = (name: string) => (..._a: unknown[]): never => { throw new Error(`${name} is not available here`); };
export const openUrl = absent("openUrl");
export const revealItemInDir = absent("revealItemInDir");
export const check = absent("check");
export const open = absent("open");
export const relaunch = absent("relaunch");
export const EMPTY = absent("EMPTY");
export const insecureRemote = absent("insecureRemote");
export const serverChanged = absent("serverChanged");
export const suggestPrefix = absent("suggestPrefix");
