// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's Copy Settings: which parts of an edit to copy, by panel and
// section, kept between uses; Paste and Previous apply the same parts
import { isMoodMask, MOOD_C985, MOOD_L22, MOOD_L50, MOOD_SUBJECT } from "./moodModel";
import { useEffect, useRef, useState } from "react";
import { useDialogFocus } from "./useDialogFocus";
import { mapsFor, NEG_CHOICES, NEG_ROUTED, panels, SF_CHOICES, TM_AGX, TM_SIGMOID, type Params, type Values } from "./manifest";
import type { AgxCopy } from "./session";
import { isPixel, type Mask, type Shape } from "./masks";
import type { CustomHslColor } from "./bindings";
import { fixesOf, isMeaning, keptOf, shapesOf, type Desc, type MaskResult } from "./maskReading";
import type { MaskReadings } from "./maskScene";
import { AI_KINDS } from "./aiSelect";
import type { AiKind } from "./MasksPanel";

// the entry stays behind (`pixels: null` marks where one was, so the paste
// keeps the feather, the blur its owner chose for the stored mask)
const forPaste = (s: Shape): Shape => {
  if (s.type !== "object" || !s.pixels) return s;
  const { pixels: _pixels, missing: _missing, ...rest } = s;
  return { ...rest, pixels: null };
};
import { settings } from "./settings";
import type { AdvancedCopy, CopyModule } from "./advancedEdits";
import { formatList, formatNumber, t } from "./i18n";
import { fieldText } from "./fieldText";
import { SegmentedControl } from "./SegmentedControl";

export type CopyGroup = { id: string; label: string; ids: string[] };

export const MOOD_GROUP = "colorgrading:Mood";
const isMoodId = (id: string) => id.startsWith("mood_");
const MOOD_PHOTO_IDS = new Set([MOOD_L22, MOOD_L50, MOOD_C985, MOOD_SUBJECT]);

// the Basic, Detail and Effects panels copy by section, as Lightroom's do;
// the point curve goes with the tone curve
const BY_SECTION = new Set(["basic", "detail", "effects"]);
const controlsOf = (id: string) =>
  panels.find((p) => p.id === id)?.sections.flatMap((s) => s.controls.map((c) => c.id)) ?? [];
export const COPY_GROUPS: CopyGroup[] = [
  ...panels.filter((p) => !p.hidden).flatMap((p) => BY_SECTION.has(p.id)
    ? p.sections.filter((s) => s.controls.length)
        // Basic's Look section is the pad, named so beside the applied look's row
        .map((s) => ({ id: `${p.id}:${s.title}`, label: p.id === "basic" && s.title === "Look" ? "Look pad" : s.title,
                         // the vignette's center is dragged on the photo, not a slider
                         ids: s.controls.flatMap((c) => c.id === "vig_amount" ? [c.id, "vig_cx", "vig_cy"]
                           // and whether the camera's exposure bias is undone goes with Exposure
                           : c.id === "exposure" ? [c.id, "exp_bias"] : [c.id]) }))
    : p.id === "colorgrading"
      // Mood is a group of its own beside the wheels. its measurements and its
      // subject are the photo's; the ball hues go along so a paste can match
      // each ball's strength to the nearest hue on the photo it lands on
      ? [{ id: p.id, label: p.title, ids: controlsOf(p.id).filter((id) => !isMoodId(id)) },
         { id: MOOD_GROUP, label: "Mood", ids: controlsOf(p.id).filter((id) => isMoodId(id) && !MOOD_PHOTO_IDS.has(id)) }]
    : [{ id: p.id, label: p.title,
         ids: [...controlsOf(p.id), ...(p.id === "tonecurve" ? controlsOf("tonecurve-points") : [])] }]),
  { id: "crop", label: "Crop", ids: controlsOf("crop") },
  // the conversion, with the modules its tools move to: one frame's, pasted
  // onto the rest of the roll
  { id: "negative", label: "Negative", ids: [...controlsOf("negative"), ...Object.keys(NEG_CHOICES)] },
  // the film simulation, with the modules its tools move to
  { id: "film", label: "Film Simulation", ids: [...controlsOf("film"), ...Object.keys(SF_CHOICES)] },
  { id: "look", label: "Look", ids: [] },
  // Advanced mode's instances Simple's sliders do not show (advancedCopies)
  { id: "advanced", label: "Advanced modules", ids: [] },
  { id: "masks", label: "Masks", ids: [] },
];
// left out unless asked for, as in Lightroom: they belong to one framing.
// so is a negative's conversion, which pasted from a positive would undo
// it, and a film simulation, which replaces the photo's tone mapper
const OFF_BY_DEFAULT = ["crop", "masks", "negative", "film"];

// AI Denoise in place: listed only once it is in use, as a DNG has nothing to copy
const AI_DENOISE = "detail:AI Denoise";
const PROFILE = "basic:Profile";
const WHITE_BALANCE = "basic:White Balance";
const AUTO_WB_ON_PASTE = "auto-wb-on-paste";

export type Clip = {
  values: Values;
  autoWB?: boolean;
  look?: { name: string | null; path: string | null; amount: number };
  masks?: Mask[];
  customHsl?: CustomHslColor[];
  advanced?: AdvancedCopy[];
  // all of AgX's settings, when Profile's values do not say them (Session.copyAgx)
  agx?: Params;
  // on Match Camera: added to the range of each photo's own match
  agxRange?: [number, number];
};

const KEY = "immage.copy.groups";
// the groups a selection saved as a bare list, before it kept the groups the
// dialog had: every one but those added since, which it never showed
const ADDED_SINCE_LIST = new Set(["basic:Look", "detail:AI Denoise", "colorgrading:Mood"]);
const defaultOn = (id: string) => !OFF_BY_DEFAULT.includes(id);
// the saved choice, with a group added to the dialog since it was saved
// ticked as a new choice is, rather than left out of every copy unseen
export const readCopyGroups = (saved: string | null): Set<string> => {
  try {
    const v = JSON.parse(saved ?? "null");
    const list = Array.isArray(v) ? v : Array.isArray(v?.on) ? v.on : null;
    if (list) {
      const known: Set<string> = Array.isArray(v?.known) ? new Set(v.known)
        : new Set(COPY_GROUPS.map((g) => g.id).filter((id) => !ADDED_SINCE_LIST.has(id)));
      const on = new Set<string>(list.filter((id: unknown) => typeof id === "string"));
      for (const g of COPY_GROUPS) if (!known.has(g.id) && defaultOn(g.id)) on.add(g.id);
      return on;
    }
  } catch { /* the defaults */ }
  return new Set(COPY_GROUPS.map((g) => g.id).filter(defaultOn));
};
export const writeCopyGroups = (on: Set<string>) =>
  JSON.stringify({ on: [...on], known: COPY_GROUPS.map((g) => g.id) });
export const loadCopyGroups = (): Set<string> => readCopyGroups(settings.get(KEY));
const saveCopyGroups = (on: Set<string>) => {
  try { settings.set(KEY, writeCopyGroups(on)); } catch { /* not remembered */ }
};

// a kind of module under Advanced modules that is not to be copied: kept in
// the same set as the groups, so it is remembered with them and Previous
// follows it too. one not listed is copied, as a new kind has no choice yet
const skipId = (op: string) => `skip:${op}`;
const isSkip = (id: string) => id.startsWith("skip:");
export const copiesModule = (on: Set<string>, op: string) => on.has("advanced") && !on.has(skipId(op));
// a click on one module's row. with the group off, it turns on that one alone
export function toggleCopyModule(on: Set<string>, op: string, listed: string[]): Set<string> {
  const next = new Set(on);
  if (!on.has("advanced")) {
    next.add("advanced");
    for (const other of listed) if (other !== op) next.add(skipId(other));
    next.delete(skipId(op));
  } else if (!next.delete(skipId(op))) next.add(skipId(op));
  return next;
}

// a conversion's group holds Basic's sliders too, for the modules it moves
// them to: those are its own only while the photo is converted
const CONVERTED: Record<string, string> = { negative: "neg_on", film: "sf_on" };
const groupsWith = (controls: string[], values: Values) => COPY_GROUPS.filter((g) =>
  (!(g.id in CONVERTED) || values[CONVERTED[g.id]] === 1) && g.ids.some((id) => controls.includes(id))).map((g) => g.id);

// what the ticked groups take of a module Basic drives (AdvancedCopy.fields).
// a setting a slider maps goes with that slider's group. one no slider maps
// goes with any group of the module's, as nothing says which it belongs to.
// null when none of it goes
function basicShare(c: AdvancedCopy, on: Set<string>, values: Values): AdvancedCopy | null {
  const maps = mapsFor(c.priority === 0 && mapsFor(c.op).length ? c.op : `${c.op}#${c.name}`);
  // Sigmoid is the photo's tone mapper: only with Profile, and only when in use
  const own = c.op === "sigmoid" ? (values.tm_mode === TM_SIGMOID ? [PROFILE] : [])
    : groupsWith(maps.flatMap((m) => m.controls), values);
  // no group shows its sliders (exposure compensation, zone placement)
  const groups = own.length || c.op === "sigmoid" ? own : ["basic:Tone"];
  // color calibration's channel mixer is more than White Balance, which is
  // often unticked: Advanced modules takes it too
  if (c.op === "channelmixerrgb" && c.priority === 0) groups.push("advanced");
  if (!groups.some((id) => on.has(id))) return null;
  if (c.op === "sigmoid" || groups.every((id) => on.has(id))) return c;
  // switched off in Advanced: that would take the unticked groups' sliders
  // on the other photo with it
  if (!c.state.enabled) return null;
  const fields = Object.fromEntries(Object.entries(c.fields!).filter(([path]) => {
    const mapped = maps.filter((m) => m.fields.includes(path));
    return !mapped.length || groupsWith(mapped.flatMap((m) => m.controls), values).some((id) => on.has(id));
  }));
  return Object.keys(fields).length ? { ...c, fields } : null;
}

// whether any ticked group carries module settings, which the engine is
// asked for (Session.copyAdvanced)
const NO_MODULES = new Set(["crop", "look", "masks", AUTO_WB_ON_PASTE]);
export const copiesModules = (on: Set<string>) => [...on].some((id) => !NO_MODULES.has(id) && !isSkip(id));

// masks pasted by what they cover, by name, with the shapes that make them
// again on each photo and their opacity as a share of the mask's own
// (maskReading.ts)
export type ByMeaning = Record<string, { shapes: Shape[]; opacity: number }>;
// the chosen parts of an edit
export const makeClip = (on: Set<string>, values: Values, look: Clip["look"], masks: Mask[],
                         advanced?: AdvancedCopy[], customHsl?: CustomHslColor[], agx?: AgxCopy,
                         byMeaning?: ByMeaning): Clip => {
  const clip: Clip = { values: {} };
  if (agx?.values) values = agx.values;
  for (const g of COPY_GROUPS) {
    if (!on.has(g.id)) continue;
    if (g.id === WHITE_BALANCE && on.has(AUTO_WB_ON_PASTE)) clip.autoWB = true;
    else for (const id of g.ids) if (id in values) clip.values[id] = values[id];
  }
  // a converted negative's Temp and Tint are measured on each photo too, once
  // it is pasted (batchPaste.ts), so they are not copied
  if (on.has(AUTO_WB_ON_PASTE) && on.has("negative") && values.neg_on === 1) {
    clip.autoWB = true;
    delete clip.values.neg_temp;
    delete clip.values.neg_tint;
  }
  // a converted negative's routed controls (NEG_ROUTED) are its own: copy those, not the
  // Basic values beneath, which are not shown and mean something else
  if (values.neg_on === 1) {
    for (const [id, neg] of Object.entries(NEG_ROUTED)) {
      if (!(id in clip.values)) continue;
      delete clip.values[id];
      if (neg in values) clip.values[neg] = values[neg];
    }
    if ("whites_brilliance" in clip.values) delete clip.values.whites_brilliance;
  }
  if (on.has(PROFILE) && "tm_mode" in values) {
    clip.values.tm_mode = values.tm_mode;
    if (values.tm_mode === TM_AGX) {
      if (agx?.params) clip.agx = { ...agx.params };
      if (agx?.range) clip.agxRange = agx.range;
      for (const id of ["agx_black", "agx_white"]) {
        if (id in values) clip.values[id] = values[id];
      }
    }
  }
  if (on.has("hsl")) clip.customHsl = structuredClone(customHsl ?? []);
  if (on.has("look")) clip.look = look;
  // a pixel or raster mask belongs to this photo's sidecar: it stays here. so
  // does an AI object's stored mask: only its recipe and coarse outline travel,
  // and the paste traces it again for the photo it lands on (batchPaste.ts)
  // Mood's subject is its photo's own: picked again on each photo, never copied
  masks = masks.filter((m) => !isMoodMask(m.name));
  if (on.has("masks")) clip.masks = structuredClone(masks).map((m) => {
    const read = byMeaning?.[m.name];
    return { ...m, shapes: structuredClone(read?.shapes ?? m.shapes).filter((s) => !isPixel(s)).map(forPaste),
             ...(read && read.opacity < 1 && { opacity: Math.round((m.opacity ?? 100) * read.opacity) }) };
  })
    .filter((m, i) => m.shapes.length || !masks[i].shapes.length);
  // the modules Basic drives go with its groups, the others with their own rows
  const modules = advanced?.flatMap((c) => c.fields ? basicShare(c, on, values) ?? [] : copiesModule(on, c.op) ? [c] : []);
  if (modules?.length) clip.advanced = structuredClone(modules);
  return clip;
};

// what a reading names, as the dialog says it
const areaName = (area: string) => fieldText(AI_KINDS[area as AiKind]?.label ?? area);
export function describeMeaning(d: Desc): string {
  if (d.kind === "area") return areaName(d.area);
  const dark = d.hi !== null;
  if (d.kind === "tone") return t(dark ? "fields.copy.meaning.shadows" : "fields.copy.meaning.highlights");
  return t(dark ? "fields.copy.meaning.areaDark" : "fields.copy.meaning.areaBright", { area: areaName(d.area) });
}
// the line for one mask the copy matches, once it is read
export function meaningLine(name: string, r: MaskResult): string {
  if (!isMeaning(r)) return t(`fields.copy.none.${r.none}`, { name, what: r.desc ? describeMeaning(r.desc) : "" });
  if (!r.ai) {
    const what = describeMeaning(r.read[0].desc), kept = keptOf(r);
    return kept ? t("fields.copy.keptInPlace", { name, what, n: kept, count: formatNumber(kept) })
      : t("fields.copy.byMeaning", { name, what });
  }
  if (!r.read.length) return t("fields.copy.strokesNoArea", { name });
  const parts = r.read.map((x) => t(x.subtract ? "fields.copy.meaning.removes" : "fields.copy.meaning.adds",
                                    { what: describeMeaning(x.desc) }));
  return t("fields.copy.strokesByMeaning", { name, what: formatList(parts) });
}
// the masks matched on each photo, as makeClip takes them; `leaveOut`: the
// AI masks whose strokes that matched nothing are left out
export function matchedShapes(results: Record<string, MaskResult>, match: Set<string>, leaveOut: Set<string>): ByMeaning {
  return Object.fromEntries(Object.entries(results).flatMap(([name, r]) => match.has(name) && isMeaning(r)
    ? [[name, { shapes: shapesOf(r, !leaveOut.has(name)), opacity: r.opacity }]] : []));
}

// the masks the dialog reads next: those set to match that were neither read
// nor failed, and none while a read is running. a read that failed is not
// asked again, so it cannot loop
export function masksToRead(matchable: string[], match: Set<string>, read: Record<string, unknown>,
                            failed: Set<string>, running: boolean): string[] {
  return running ? [] : matchable.filter((n) => match.has(n) && !(n in read) && !failed.has(n));
}

// `readModules` lists the photo's Advanced modules and the masks a copy can
// match on each photo (maskScene.ts, matchable). it may have to open the
// photo, so the dialog shows first and can be used meanwhile. `readMasks`
// reads what they cover: it runs the AI models, so only once a mask is set to
// match, and it stops when none is
export type CopySource = { modules: CopyModule[]; masks: string[] };
export function CopyDialog({ onCopy, onClose, readModules, readMasks, inPlace }: {
  onCopy: (on: Set<string>, byMeaning?: ByMeaning) => void; onClose: () => void; inPlace: boolean;
  readModules: (wanted: () => boolean) => Promise<CopySource>;
  readMasks?: (names: string[], wanted: () => boolean) => Promise<MaskReadings | null> }) {
  const [on, setOn] = useState(loadCopyGroups);
  const [modules, setModules] = useState<CopyModule[] | null>(null);
  const [matchable, setMatchable] = useState<string[]>([]);
  // the masks to find again on each photo; copied in place otherwise
  const [match, setMatch] = useState<Set<string>>(new Set());
  // the AI masks whose strokes that match nothing are left out
  const [leaveOut, setLeaveOut] = useState<Set<string>>(new Set());
  // what each mask set to match was read as, gathered as masks are checked:
  // only the checked ones are read, as an unclear one runs the Subject model
  const [readings, setReadings] = useState<MaskReadings>({ results: {}, models: { subject: true, scene: true }, lowMemory: false });
  // the masks being read, and those that could not be: copied in place
  const [reading, setReading] = useState<string[]>([]);
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const opened = useRef(true);
  const matching = useRef(false);
  useEffect(() => {
    let live = true;
    opened.current = true;
    readModules(() => live).catch(() => ({ modules: [], masks: [] }))
      .then((src) => { if (live) { setModules(src.modules); setMatchable(src.masks); } });
    return () => { live = false; opened.current = false; };
  }, []);
  const masksOn = on.has("masks");
  matching.current = masksOn && match.size > 0;
  useEffect(() => {
    if (!matching.current || !readMasks) return;
    const names = masksToRead(matchable, match, readings.results, failed, reading.length > 0);
    if (!names.length) return;
    setReading(names);
    const wanted = () => opened.current && matching.current;
    const fail = () => setFailed((old) => new Set([...old, ...names]));
    readMasks(names, wanted).then((r) => {
      if (!opened.current) return;
      setReading([]);
      if (r) setReadings((old) => ({ results: { ...old.results, ...r.results }, models: r.models, lowMemory: old.lowMemory || r.lowMemory }));
      // stopped part way is asked again when a mask is set to match again; a
      // read that gave nothing while still wanted would only fail again
      else if (wanted()) fail();
    }, () => { if (opened.current) { setReading([]); fail(); } });
  }, [masksOn, match, readings, reading, failed]);
  const flip = (set: (f: (old: Set<string>) => Set<string>) => void, name: string) => set((old) => {
    const next = new Set(old);
    if (!next.delete(name)) next.add(name);
    return next;
  });
  const toggle = (id: string) => setOn((old) => {
    const next = new Set(old);
    if (next.has(id)) {
      next.delete(id);
      if ((id === WHITE_BALANCE && !next.has("negative")) || (id === "negative" && !next.has(WHITE_BALANCE)))
        next.delete(AUTO_WB_ON_PASTE);
    } else next.add(id);
    return next;
  });
  const checkAll = () => {
    const next = new Set(COPY_GROUPS.map((g) => g.id));
    if (on.has(AUTO_WB_ON_PASTE)) next.add(AUTO_WB_ON_PASTE);
    setOn(next);
  };
  // a checked mask still to be read holds Copy, also while it waits for the
  // read of one unchecked meanwhile
  const readingMasks = masksOn && !!readMasks && masksToRead(matchable, match, readings.results, failed, false).length > 0;
  const canCopy = [...on].some((id) => !isSkip(id)) && !readingMasks;
  const copy = () => {
    if (!canCopy) return;
    saveCopyGroups(on);
    onCopy(on, masksOn ? matchedShapes(readings.results, match, leaveOut) : undefined);
    onClose();
  };
  const dialogRef = useDialogFocus();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "Enter") copy();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="modal copy-settings" role="dialog" aria-modal="true" aria-labelledby="copy-settings-title">
        <div className="modal-head">
          <h2 id="copy-settings-title">{t("fields.copy.title")}</h2>
          <SegmentedControl
            size="small"
            role="group"
            label={t("fields.copy.title")}
            value={"" as "all" | "none" | ""}
            onChange={(v) => {
              if (v === "all") checkAll();
              else if (v === "none") setOn(new Set());
            }}
            options={[
              { value: "all", label: t("fields.copy.checkAll") },
              { value: "none", label: t("fields.copy.checkNone") },
            ]}
          />
        </div>
        <div className="modal-body copy-groups">
          {COPY_GROUPS.filter((g) => g.id !== AI_DENOISE || inPlace || modules?.some((m) => m.op === "aidenoise")).map((g) => (
            <div key={g.id}>
              <label className="row check">
                <input type="checkbox" data-copy-group={g.id} checked={on.has(g.id)} onChange={() => toggle(g.id)} />
                {fieldText(g.label)}
              </label>
              {((g.id === WHITE_BALANCE && on.has(g.id)) || (g.id === "negative" && on.has(g.id) && !on.has(WHITE_BALANCE))) && (
                <label className="row check copy-auto-wb">
                  <input type="checkbox" checked={on.has(AUTO_WB_ON_PASTE)} onChange={() => toggle(AUTO_WB_ON_PASTE)} />
                  {t("fields.copy.autoWhiteBalance")}
                </label>
              )}
              {g.id === "masks" && masksOn && matchable.map((name) => {
                const r = match.has(name) ? readings.results[name] : undefined;
                const fixes = r && isMeaning(r) ? fixesOf(r) : 0;
                const line = r ? meaningLine(name, r) : match.has(name) && failed.has(name)
                  ? t("fields.copy.readFailed", { name }) : t("fields.copy.matchMask", { name });
                return (
                  <div key={name}>
                    <label className="row check copy-module" title={t("fields.copy.matchTip")}>
                      <input type="checkbox" data-copy-mask={name} checked={match.has(name)} onChange={() => flip(setMatch, name)} />
                      {line}
                    </label>
                    {fixes > 0 && (
                      <label className="row check copy-module copy-mask-fixes">
                        <input type="checkbox" data-copy-fixes={name} checked={leaveOut.has(name)} onChange={() => flip(setLeaveOut, name)} />
                        {t(r && isMeaning(r) && !r.ai ? "fields.copy.leaveOutTrims" : "fields.copy.leaveOutFixes", { n: fixes, count: formatNumber(fixes) })}
                      </label>
                    )}
                  </div>
                );
              })}
              {g.id === "masks" && masksOn && readingMasks && (
                <div className="row copy-module" role="status">{t("fields.copy.readingMasks")}</div>
              )}
              {g.id === "masks" && masksOn && match.size > 0 && !(readings.models.subject && readings.models.scene) && (
                <div className="row copy-module" role="note">{t("fields.copy.modelsMissing")}</div>
              )}
              {g.id === "masks" && masksOn && match.size > 0 && readings.lowMemory && (
                <div className="row copy-module" role="note">{t("fields.copy.lowMemory")}</div>
              )}
              {g.id === "advanced" && (modules
                ? modules.map((m) => {
                  const name = [fieldText(m.title), m.labels.join(", ")].filter(Boolean).join(" ");
                  return (
                    <label key={`${m.op} ${m.blocked ?? ""}`} className={`row check copy-module${m.blocked ? " blocked" : ""}`}>
                      <input type="checkbox" data-copy-module={m.op} disabled={!!m.blocked}
                             checked={!m.blocked && copiesModule(on, m.op)}
                             onChange={() => setOn((old) => toggleCopyModule(old, m.op, modules.filter((x) => !x.blocked).map((x) => x.op)))} />
                      {m.blocked === "masked" ? t("fields.copy.moduleMasked", { name })
                        : m.blocked ? t("fields.copy.moduleCamera", { name }) : name}
                    </label>
                  );
                })
                : <div className="row copy-module" role="status">{t("fields.copy.readingModules")}</div>)}
            </div>
          ))}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("fields.copy.cancel")}</button>
          <button className="btn primary" disabled={!canCopy} onClick={copy}>{t("fields.copy.copy")}</button>
        </div>
      </div>
    </div>
  );
}
