// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// @tauri-apps/api/core for the app's Session (app/src/session.ts) run under
// Node: invoke() goes straight to a darktable-engine child, as the Rust
// commands in app/src-tauri/src/main.rs would send it. those commands are
// one-line pass-throughs; where one shapes its request or reply, the table
// below does the same
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

// main.rs's FRAME_HEAD: six u32 of geometry, six f32 of timings, the u64
// hash, the edits' f32 timing and padding
export const FRAME_HEAD = 64;

// the commands the Rust layer registers (bindings.rs, collect_commands!): one
// it lacks fails in the app, as mask_rename did before 0.10.1
const registered = (file, macro) => readFileSync(new URL(`../app/src-tauri/src/${file}`, import.meta.url), "utf8")
  .match(new RegExp(`${macro}!\\[([^\\]]*)\\]`))[1].replace(/\/\/[^\n]*/g, "")
  .split(",").map((s) => s.trim().split("::").pop()).filter(Boolean);
const HANDLERS = new Set(registered("bindings.rs", "collect_commands"));

// a built app carries ONNX Runtime in darktable's plugin folder
// (bundle_engine.py), where the engine looks for it (backend_onnx.c,
// _init_ort_api); the dev build's engine has none beside it, so it is
// pointed at the copy the build downloaded
const ORT = fileURLToPath(new URL("../build/_deps/onnxruntime/lib/libonnxruntime.so", import.meta.url));
const ortEnv = () => !process.env.DT_ORT_LIBRARY && existsSync(ORT) ? { DT_ORT_LIBRARY: ORT } : {};

let engine = null, frame = null, preview = null, range = null, denoised = null;
const waiting = [];
// requestTagged()'s and expectTagged()'s, by tag
const tagged = new Map();
let lastTag = 0;

// one engine for the process, in its own runtime folder, started as the
// app starts it (engine.rs): OpenCL on, with edits on the GPU when `gpu`
// (Preferences, Edit on the GPU), and export and the base there either way.
// with AI models from `modelsDir` when given; `onPerf` gets each line of
// darktable's -d perf timings, for the checks that look at the pipe; `env`
// added to the engine's environment
export function startEngine(binary, home, modelsDir = null, { gpu = false, onPerf = null, pipeTrace = false, env = null, filmPack = null } = {}) {
  mkdirSync(home, { recursive: true });
  frame = join(home, "frame.rgba");
  preview = join(home, "preview.rgba");
  range = join(home, "range.bin");
  denoised = join(home, "denoise-preview.f32");
  models.dir = modelsDir;
  // the engine takes --models ahead of darktable's own options
  const me = spawn(binary, [...(modelsDir ? ["--models", modelsDir] : []), ...(filmPack === null ? [] : ["--film-pack", filmPack]), "--core", "--configdir", join(home, "config"),
                            "--cachedir", join(home, "cache"), "--conf", "opencl=true",
                            "--conf", `opencl_device_priority=${gpu ? "*//*//" : "//*//"}`,
                            "--conf", "opencl_scheduling_profile=default",
                            ...(onPerf ? ["-d", "perf", ...(pipeTrace ? ["-d", "pipe"] : [])] : [])],
                   { stdio: ["pipe", "pipe", onPerf ? "pipe" : "ignore"], env: { ...process.env, ...ortEnv(), ...env } });
  engine = me;
  if (onPerf) createInterface({ input: me.stderr }).on("line", onPerf);
  exited = new Promise((r) => me.on("exit", r));
  createInterface({ input: me.stdout }).on("line", (line) => {
    const tag = /^\{"tag":(\d+)/.exec(line)?.[1];
    // a merge's progress lines come ahead of its answer, with its tag
    // (main.c, _merge_report); the app shows them (engine.rs, read_stdout)
    if (tag && /^\{"tag":\d+,"progress":true/.test(line)) { progressLog.push(JSON.parse(line)); return; }
    const w = tag && tagged.get(Number(tag));
    if (w) { tagged.delete(Number(tag)); w(line); } else waiting.shift()?.(line);
  });
  // only this engine's requests fail with it: a restart's are the next one's
  me.on("exit", () => {
    if (engine !== me) return;
    for (const w of waiting.splice(0)) w(null);
    for (const w of tagged.values()) w(null);
    tagged.clear();
  });
}
let exited = Promise.resolve();
// the progress lines heard, for the checks that count them
export const progressLog = [];
// the running engine's process, for the checks that measure it
export const enginePid = () => engine?.pid ?? null;

// one request at a time, as the Rust layer's Mutex<Engine> serializes them
let chain = Promise.resolve();
// the sharp renders numbered so far (session_cmds.rs, render)
let sharpRenders = 0;
export function request(req) {
  const run = () => new Promise((resolve, reject) => {
    // an engine that has exited has already failed what it was waiting on,
    // so a request queued behind those would never be answered
    if (engine.exitCode !== null || engine.signalCode !== null) return reject(new Error("the engine exited"));
    waiting.push((line) => {
      if (line === null) return reject(new Error("the engine exited"));
      const r = JSON.parse(line);
      if (r.ok) resolve(r); else reject(new Error(r.error ?? "engine request failed"));
    });
    engine.stdin.write(JSON.stringify(req) + "\n");
  });
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

// a line the engine's reader takes at once, with no reply (cancel_base)
export const sendAtOnce = (req) => { engine.stdin.write(JSON.stringify(req) + "\n"); };

// a request the engine serves off its main loop (main.rs, Tagged): sent at
// once, beside whatever request() waits on, and answered by its tag
export function requestTagged(req) {
  const tag = ++lastTag;
  const answer = expectTagged(tag);
  engine.stdin.write(JSON.stringify({ ...req, tag }) + "\n");
  return answer;
}

// the answer to `tag`, waited for before it is asked (engine.rs, expect):
// for a request the main loop answers first and a thread of the engine's
// later, as ai_denoise
function expectTagged(tag) {
  return new Promise((resolve, reject) => {
    tagged.set(tag, (line) => {
      if (line === null) return reject(new Error("the engine exited"));
      const r = JSON.parse(line);
      if (r.ok) resolve(r); else reject(new Error(r.error ?? "engine request failed"));
    });
  });
}

// a request the main loop answers first and a thread of the engine's later,
// with the tag (main.rs, on_engine_thread): ai_denoise, the AI selections
async function onEngineThread(req) {
  const tag = ++lastTag;
  const answer = expectTagged(tag);
  try {
    await request({ ...req, tag });
  } catch (e) {
    tagged.delete(tag);
    throw e;
  }
  const { ok, tag: _, ...r } = await answer;
  return r;
}

// ai_cmds.rs, ai_outline: the paths, or with `backdrop` the paths and the
// backdrop (its hue range and edge outline), and with `pixels` and a stored
// mask, the paths, backdrop and pixels
async function aiOutline(req, backdrop, pixels) {
  const r = await onEngineThread({ ...req, ...(backdrop ? { backdrop: true } : {}), ...(pixels ? { pixels: true } : {}) });
  if (!backdrop && !r.pixels) return r.paths;
  return { paths: r.paths, backdrop: r.backdrop ?? null, pixels: r.pixels ?? null };
}

// it saves the open photo and writes its library before it exits; one
// still there after `wait` ms is killed, as engine.rs's reap does, and
// stopEngine() gives false
export async function stopEngine(wait = 5000) {
  if (!engine) return true;
  const me = engine;
  await request({ cmd: "quit" }).catch(() => {});
  let timer;
  const gone = await Promise.race([exited.then(() => true), new Promise((r) => { timer = setTimeout(r, wait, false); })]);
  clearTimeout(timer);
  if (!gone) {
    me.kill();
    await exited;
  }
  engine = null;
  return gone;
}

// the header render() puts ahead of the frame
function framed(r) {
  // a frame of no size names one the client holds: no pixels follow
  const pixels = r.kept ? new Uint8Array(0) : readFileSync(frame);
  const out = new ArrayBuffer(FRAME_HEAD + pixels.length);
  const v = new DataView(out);
  ["width", "height", "full_width", "full_height", "x", "y"].forEach((k, i) => v.setUint32(4 * i, r[k] ?? 0, true));
  // the engine's timings, as main.rs places them (Session's drafts read the pipeline's)
  v.setFloat32(32, r.process_ms ?? 0, true);
  v.setFloat32(36, r.write_ms ?? 0, true);
  v.setBigUint64(48, BigInt("0x" + (r.hash || "0")), true);
  new Uint8Array(out, FRAME_HEAD).set(pixels);
  return out;
}

// a map the engine wrote to the range file, behind its size
function sized(width, height) {
  const map = readFileSync(range);
  const out = new ArrayBuffer(8 + map.length);
  const v = new DataView(out);
  v.setUint32(0, width, true);
  v.setUint32(4, height, true);
  new Uint8Array(out, 8).set(map);
  return out;
}

// print_photo's export jobs, apart from the tests' own numbers
let printJobs = 0;
// the save dialog's answer in main.rs (pick_pdf): the suggested name, in a directory of its own
let pdfDir = null;
const pdfChoice = (name) => {
  if (!name) return null;
  pdfDir ??= mkdtempSync(join(tmpdir(), "immage-pdf-"));
  return join(pdfDir, name);
};
// the engine's `set` request for a ModuleEdit, as ModuleEdit::request builds it
const setRequest = ({ op, params, enabled, after, before, instance, priority, mask, anchored, invert, opacity, refine }) => {
  const req = { cmd: "set", op, params, enabled };
  if (after != null) req.after = after;
  if (before != null) req.before = before;
  if (instance != null) req.instance = instance;
  if (priority != null) req.priority = priority;
  if (anchored != null) req.anchored = anchored;
  if (mask != null) {
    req.mask = mask;
    req.invert = invert ?? false;
    if (opacity != null) req.opacity = opacity;
    if (refine != null) req.refine = refine;
  }
  return req;
};

const COMMANDS = {
  display_scale: () => (screen.scale === "error" ? Promise.reject(new Error("not on a screen yet")) : screen.scale),
  meta: ({ imgid }) => request({ cmd: "meta", imgid }),
  paste_batch: (args) => request({ cmd: "paste_batch", ...args }),
  history_discard: async ({ imgid, token, options }) => {
    const { ok, ms, ...r } = await request({ cmd: "history_discard", imgid, token: token ?? 0, ...options });
    return r;
  },
  spektra_stocks: async () => { const { ok, ms, ...r } = await request({ cmd: "spektra_stocks" }); return r; },
  film_packs: async ({ pick }) => { const { ok, ms, ...r } = await request({ cmd: "spektra_packs", ...(pick == null ? {} : { use: pick }) }); return r; },
  spektra_fetch: async ({ action }) => { const { ok, ms, ...r } = await request({ cmd: "spektra_fetch", action }); return r; },
  open_image: ({ path, imgid, editOnly }) => request({ cmd: "open", path, imgid: imgid ?? -1,
    ...(editOnly ? { pipe: "none", needs_decoded: editOnly === "decoded" } : {}) }),
  close_image: () => request({ cmd: "close" }).catch((e) => { if (e?.message !== "no image open") throw e; }),
  module_schema: ({ op }) => request({ cmd: "module_schema", op }),
  // the size, the reply's statistics, then the map, as edit_cmds.rs frames them
  zones: async ({ width, height, transition, stage }) => {
    const stats = Buffer.from(JSON.stringify(await request({ cmd: "zones", width, height, transition, stage, out: range })));
    const head = Buffer.alloc(12);
    [width, height, stats.length].forEach((v, k) => head.writeUInt32LE(v, 4 * k));
    return new Uint8Array(Buffer.concat([head, stats, readFileSync(range)])).buffer;
  },
  agx_auto: () => request({ cmd: "agx_auto" }),
  match_camera: ({ imgid, exposure, fields }) => request({ cmd: "match_camera", imgid, exposure, fields }),
  get_params: ({ modules }) => request({ cmd: "get", modules }),
  // session_cmds.rs match_stamp
  match_stamp: ({ path }) => ["", "JPG", "jpg", "JPEG", "jpeg", "Jpg"].map((ext) => {
    const m = statSync(ext ? path.replace(/[^.]*$/, ext) : path, { throwIfNoEntry: false });
    return m ? `${m.size}:${m.mtimeMs}` : "";
  }).join("|"),
  color_profiles: () => request({ cmd: "color_profiles" }),
  history: async ({ saved } = {}) => (await request({ cmd: "history", saved: saved ?? false })).items,
  presets: ({ op, priority, action, name, version, imgid }) => request({ cmd: "presets", op, priority, action, name, version, imgid }),
  module_state: ({ op, priority, enabled, reset, restore, preset }) => {
    const req = { cmd: "module_state", op, priority, reset: reset ?? false };
    if (enabled != null) req.enabled = enabled;
    if (restore != null) req.restore = restore;
    if (preset != null) req.preset = preset;
    return request(req);
  },
  masks: async ({ fields }) => (await request({ cmd: "masks", fields })).masks,
  spots: ({ spots, observedFormIds } = {}) => request({ cmd: "spots",
    ...(spots ? { spots } : {}), ...(observedFormIds ? { observed_form_ids: observedFormIds } : {}) }),
  spots_fill: async ({ layer, blend, opacity, ranges } = {}) => (await request({ cmd: "spots_fill", layer: layer ?? 0, ...(blend != null ? { blend } : {}), ...(opacity != null ? { opacity } : {}), ...(ranges != null ? { ranges } : {}) })).fill,
  hsl_custom: (args = {}) => request({ cmd: "hsl_custom",
    ...Object.fromEntries(Object.entries(args).filter(([, v]) => v != null)) }),
  spots_enable: ({ on }) => request({ cmd: "spots_enable", on }),
  mask_shapes: ({ name, shapes }) => request({ cmd: "mask", name, shapes }),
  mask_rename: ({ name, to }) => request({ cmd: "mask_rename", name, to }),
  mask_delete: ({ name }) => request({ cmd: "mask_delete", name }),
  instances: async () => (await request({ cmd: "instances" })).instances,
  instance: async ({ action, op, priority, name, other, after, mask }) => {
    const req = { cmd: "instance", action, op, priority };
    if (name != null) req.name = name;
    if (other != null) req.other = other;
    if (after != null) req.after = after;
    if (mask != null) req.mask = mask;
    const { ok, ms, ...r } = await request(req);
    return r;
  },
  combine: ({ name, members, ranges }) => request({ cmd: "combine", name, members, ranges: ranges ?? null }),
  set_params: ({ edit }) => request(setRequest(edit)),
  // a move's module edits go first, as set_params sends them
  render: async ({ request: { width, height, scale, x, y, skip, draft, reduced, quick, warmup, have, edits, cancelable } }) => {
    // numbered before it waits, as session_cmds.rs does, so cancel_render reaches it
    const id = cancelable && !draft ? ++sharpRenders : 0;
    for (const e of edits ?? []) await request(setRequest(e));
    const req = { cmd: "render", width, height, ...(warmup ? { warmup } : { rgba: frame }) };
    if (id) req.id = id;
    if (skip) req.skip = skip;
    if (draft) req.draft = true;
    if (draft && reduced) req.reduced = true;
    if (draft && quick) req.quick = true;
    if (have) req.have = have;
    if (scale != null) Object.assign(req, { scale, x: x ?? 0, y: y ?? 0 });
    const reply = await request(req);
    return framed(warmup ? { ...reply, kept: true, width: 0, height: 0 } : reply);
  },
  // an 8-byte header, width and height, then RGBA
  preview: async ({ size, edits, withLook, look }) => {
    const req = { cmd: "preview", size, edits, rgba: preview };
    if (withLook) req.look = look;
    const r = await request(req);
    const pixels = readFileSync(preview);
    const out = new ArrayBuffer(8 + pixels.length);
    const v = new DataView(out);
    v.setUint32(0, r.width, true);
    v.setUint32(4, r.height, true);
    new Uint8Array(out, 8).set(pixels);
    return out;
  },
  sample: ({ x, y, area, stage, layer, mask }) => request({ cmd: "sample", x, y, box: area ?? null, stage: stage ?? null, layer: layer ?? 0, ...(mask != null ? { mask } : {}) }),
  // u32 width and height, then a byte a point
  range_map: async ({ ranges, width, height, retouchInput, layer, stage, mask }) =>
    sized(width, height, await request({ cmd: "range_map", ranges, width, height, retouchInput, layer: layer ?? 0, ...(stage != null ? { stage } : {}), ...(mask != null ? { mask } : {}), out: range })),
  mask_map: async ({ name, op, width, height, view, invert }) => {
    const req = { cmd: "mask_map", width, height, out: range };
    if (name != null) req.name = name;
    if (op != null) req.op = op;
    if (view) for (const k of ["x", "y", "scale"]) req[k] = view[k];
    if (invert != null) req.invert = invert;
    const r = await request(req);
    return sized(r.width ?? width, r.height ?? height, r);
  },
  save: () => request({ cmd: "save" }),
  baseline_end: () => request({ cmd: "baseline_end" }),
  before_view: ({ on }) => request({ cmd: "before", on }),
  look_amount: ({ amount }) => request({ cmd: "look_amount", amount }),
  look_apply: async ({ path }) => (await request({ cmd: "look", path })).look,
  // only the idle base can be canceled, and the harness never asks for one
  cancel_base: () => Promise.resolve(),
  // installed: in startEngine's models folder
  ai_model_status: async ({ id }) => ({ installed: !!models.dir && existsSync(join(models.dir, id, "config.json")), bytes: 0, download_bytes: 0 }),
  // the tests that need the Subject model run it whatever is free
  subject_model_fits: async () => true,
  // written past the queue, as engine.rs does: the render it stops holds the engine
  cancel_render: async () => {
    if (sharpRenders) engine.stdin.write(JSON.stringify({ cmd: "cancel_render", id: sharpRenders }) + "\n");
  },
  // a model is copied from models.source in place of the download
  ai_model_ensure: async ({ id }) => {
    if (!existsSync(join(models.dir, id, "config.json"))) cpSync(join(models.source, id), join(models.dir, id), { recursive: true });
  },
  ai_model_reinstall: async ({ id }) => {
    rmSync(join(models.dir, id), { recursive: true, force: true });
    cpSync(join(models.source, id), join(models.dir, id), { recursive: true });
  },
  // the main loop takes the edit and answers, then the denoise thread
  ai_denoise: ({ strength, imgid }) => onEngineThread({ cmd: "ai_denoise", strength, imgid }),
  ai_denoise_preview: ({ u, v, size, imgid }) =>
    request({ cmd: "ai_denoise_preview", u, v, size, imgid, out: denoised }),
  // the main loop renders the model's input and answers, then the AI thread
  ai_object: ({ points, box, inset, backdrop, pixels }) =>
    aiOutline({ cmd: "ai_object", points, ...(box ? { box } : {}), ...(inset === false ? { inset } : {}) }, backdrop, pixels),
  // Mood's subject: the object and the model's other candidates (ai_cmds.rs)
  ai_object_candidates: async ({ points, box, pixels }) => {
    const r = await onEngineThread({ cmd: "ai_object", points, candidates: true, ...(box ? { box } : {}), ...(pixels ? { pixels: true } : {}) });
    return { paths: r.paths, pixels: r.pixels ?? null, candidates: r.candidates ?? null, chosen: r.chosen ?? null };
  },
  ai_mask: ({ kind, range, inset, backdrop, pixels }) =>
    aiOutline({ cmd: "ai_mask", kind, ...(range ? { range } : {}), ...(inset === false ? { inset } : {}) }, backdrop, pixels),
  ai_depth: ({ size }) => onEngineThread({ cmd: "ai_depth", size }),
  // on the export thread
  hdr_merge: ({ imgids, align }) => requestTagged({ cmd: "hdr_merge", imgids, align }),
  hdr_can_align: async () => (await request({ cmd: "version" })).hdr_align ?? false,
  pano_merge: ({ imgids, projection, crop }) => requestTagged({ cmd: "pano_merge", imgids, projection, crop }),
  pano_can_merge: async () => (await request({ cmd: "version" })).pano ?? false,
  meta_set: ({ imgid, fields }) => request({ cmd: "meta_set", imgid, ...fields }),
  // Engine-level checks supply the current imgid; the app's Rust commands
  // resolve their cached path+version handle before sending these requests.
  location_get: async ({ imgid }) => {
    const location = (await request({ cmd: "meta", imgid })).image.location;
    return { current: location ? {
      latitude: location.latitude, longitude: location.longitude, elevation: location.elevation ?? null,
    } : null };
  },
  location_set: ({ imgid, path, version, epoch, expected, after, restoring, force }) => request({
    cmd: "location_set", imgid, path, version, epoch, expected, after,
    restoring: restoring ?? false, force: force ?? false,
  }),
  // the Print panel, as main.rs sends it (engine/print.c)
  rasterfile_info: ({ priority }) => request({ cmd: "rasterfile_info", priority }),
  rasterfile_import: ({ priority, path }) => request({ cmd: "rasterfile_import", priority, ...(path != null ? { path } : {}) }),
  rasterfile_clear: ({ priority }) => request({ cmd: "rasterfile_clear", priority }),
  liquify_get: ({ priority }) => request({ cmd: "liquify_get", priority }),
  liquify_set: ({ priority, paths, enabled }) => request({
    cmd: "liquify_set",
    priority,
    paths,
    ...(enabled !== null && enabled !== undefined ? { enabled } : {}),
  }),
  print_profiles: async () => (await request({ cmd: "print_profiles" })).profiles,
  print_profile_add: async ({ path }) => { const { ok, ms, ...r } = await request({ cmd: "print_profile_add", path }); return r; },
  softproof: async ({ mode, profile, intent }) =>
    (await request({ cmd: "softproof", mode, profile: profile ?? "", intent: intent ?? 0 })).changed,
  rawoverexposed: async ({ enabled, mode, colorscheme, threshold }) => {
    const { ok, ms, ...r } = await request({
      cmd: "rawoverexposed",
      ...(enabled !== null && enabled !== undefined ? { enabled } : {}),
      ...(mode !== null && mode !== undefined ? { mode } : {}),
      ...(colorscheme !== null && colorscheme !== undefined ? { colorscheme } : {}),
      ...(threshold !== null && threshold !== undefined ? { threshold } : {}),
    });
    return r;
  },
  printers: async () => { const { ok, ms, ...r } = await request({ cmd: "printers" }); return r; },
  printer_info: async ({ name }) => { const { ok, ms, ...r } = await request({ cmd: "printer", name }); return r; },
  print_photo: async ({ imgid, request: req, pdfName }) => {
    const pdf = pdfChoice(pdfName);
    if (pdf) req = { ...req, pdf };
    const job = 900000 + ++printJobs;
    await request({ cmd: "export_hold", job, imgids: [imgid] });
    try {
      const { ok, ms, tag, ...r } = await requestTagged({ ...req, cmd: "print", job, imgid });
      return pdf ? { ...r, pdf } : r;
    } finally {
      await requestTagged({ cmd: "export_release", job });
    }
  },
  print_sheet: async ({ imgids, request: req, pdfName }) => {
    const pdf = pdfChoice(pdfName);
    if (pdf) req = { ...req, pdf };
    const job = 900000 + ++printJobs;
    await request({ cmd: "export_hold", job, imgids });
    try {
      const { ok, ms, tag, ...r } = await requestTagged({ ...req, cmd: "print", job });
      return pdf ? { ...r, pdf } : r;
    } finally {
      await requestTagged({ cmd: "export_release", job });
    }
  },
  // as main.rs, with the files removed rather than put in the trash
  trash_files: async ({ imgids }) => {
    const gone = [], kept = [];
    for (const imgid of imgids) {
      const { image } = await request({ cmd: "meta", imgid });
      if (!image.rejected) throw new Error(`${image.filename} is not rejected; nothing was deleted`);
      if (!image.copy) {
        const { images } = await request({ cmd: "import", files: [image.path] });
        const versions = images.filter((i) => i.imgid !== imgid && !i.rejected).map((i) => i.version);
        if (versions.length) { kept.push({ filename: image.filename, versions }); continue; }
      }
      const cmd = image.copy ? "remove_copy" : "sidecars";
      const { files } = await request({ cmd, imgid });
      for (const f of [...(image.copy ? [] : [image.path]), ...files]) rmSync(f, { force: true });
      if (!image.copy) {
        await request({ cmd: "forget", imgid });
        gone.push(image.path);
      }
    }
    return { gone, kept };
  },
};

// the engine's models folder (startEngine's), and where a check's models
// are installed from
export const models = { dir: null, source: null };

// a check's hook on each request as it goes to the engine, to change the
// edit while the engine has it, as a user can
export const sent = { hook: null };

// library.ts's imports: no events reach a check, and Immich is not reached
export const listen = async () => () => {};
export const api = {};

// the screen's scale display_scale gives (none, a number, or "error" for a
// window not on a screen yet), and pixelRatio.ts's window: it never moves
export const screen = { scale: null };
export const getCurrentWindow = () => ({ onMoved: async () => () => {}, onScaleChanged: async () => () => {} });

export async function invoke(cmd, args = {}) {
  if (!HANDLERS.has(cmd)) throw new Error(`the app registers no command ${cmd} (bindings.rs, collect_commands!)`);
  const f = COMMANDS[cmd];
  if (!f) throw new Error(`verify/shim.mjs has no ${cmd}`);
  const reply = f(args);
  sent.hook?.(cmd, args);
  return reply;
}
