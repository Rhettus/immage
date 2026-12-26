// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Lightroom's Copy Settings: which parts of an edit to copy, by panel and
// section, kept between uses; Paste and Previous apply the same parts
import { useEffect, useState } from "react";
import { useDialogFocus } from "./useDialogFocus";
import { NEG_CHOICES, NEG_ROUTED, panels, SF_CHOICES, TM_AGX, TM_SIGMOID, type Params, type Values } from "./manifest";
import { isPixel, type Mask, type Shape } from "./masks";
import type { CustomHslColor } from "./bindings";

// the entry stays behind (`pixels: null` marks where one was, so the paste
// keeps the feather, the blur its owner chose for the stored mask)
const forPaste = (s: Shape): Shape => {
  if (s.type !== "object" || !s.pixels) return s;
  const { pixels: _pixels, missing: _missing, ...rest } = s;
  return { ...rest, pixels: null };
};
import { settings } from "./settings";
import type { AdvancedCopy } from "./advancedEdits";
import { t } from "./i18n";
import { fieldText } from "./fieldText";
import { SegmentedControl } from "./SegmentedControl";

export type CopyGroup = { id: string; label: string; ids: string[] };

// the Basic, Denoise, Detail and Effects panels copy by section, as
// Lightroom's do;
// the point curve goes with the tone curve
const BY_SECTION = new Set(["basic", "denoise", "detail", "effects"]);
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
};

const KEY = "immage.copy.groups";
// the groups a selection saved as a bare list, before it kept the groups the
// dialog had: every one but those added since, which it never showed
const ADDED_SINCE_LIST = new Set(["basic:Look"]);
const defaultOn = (id: string) => !OFF_BY_DEFAULT.includes(id);
// Profiled and AI Denoise moved from Detail to the Denoise panel: a choice
// saved before keeps them as it had them
const MOVED: Record<string, string> = { "detail:Profiled Denoise": "denoise:Profiled Denoise",
                                        "detail:AI Denoise": "denoise:AI Denoise" };
const moved = (id: string) => MOVED[id] ?? id;
// the saved choice, with a group added to the dialog since it was saved
// ticked as a new choice is, rather than left out of every copy unseen
export const readCopyGroups = (saved: string | null): Set<string> => {
  try {
    const v = JSON.parse(saved ?? "null");
    const list = Array.isArray(v) ? v : Array.isArray(v?.on) ? v.on : null;
    if (list) {
      const known: Set<string> = Array.isArray(v?.known) ? new Set((v.known as string[]).map(moved))
        : new Set(COPY_GROUPS.map((g) => g.id).filter((id) => !ADDED_SINCE_LIST.has(id)));
      const on = new Set<string>(list.filter((id: unknown): id is string => typeof id === "string").map(moved));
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

// the chosen parts of an edit
export const makeClip = (on: Set<string>, values: Values, look: Clip["look"], masks: Mask[],
                         advanced?: AdvancedCopy[], customHsl?: CustomHslColor[], agx?: Params): Clip => {
  const clip: Clip = { values: {} };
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
      if (agx) clip.agx = { ...agx };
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
  if (on.has("masks")) clip.masks = structuredClone(masks).map((m) => ({ ...m, shapes: m.shapes.filter((s) => !isPixel(s)).map(forPaste) }))
    .filter((m, i) => m.shapes.length || !masks[i].shapes.length);
  // Transform's settings frame one photo and Sigmoid is its tone mapper:
  // they go only with their own group too
  if (on.has("advanced") && advanced) clip.advanced = structuredClone(advanced.filter((c) => !c.fields
    || (c.op === "ashift" ? on.has("transform") : c.op !== "sigmoid" || on.has(PROFILE) && values.tm_mode === TM_SIGMOID)));
  return clip;
};

export function CopyDialog({ onCopy, onClose }: { onCopy: (on: Set<string>) => void; onClose: () => void }) {
  const [on, setOn] = useState(loadCopyGroups);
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
  const copy = () => { saveCopyGroups(on); onCopy(on); onClose(); };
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
          {COPY_GROUPS.map((g) => (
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
            </div>
          ))}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>{t("fields.copy.cancel")}</button>
          <button className="btn primary" disabled={!on.size} onClick={copy}>{t("fields.copy.copy")}</button>
        </div>
      </div>
    </div>
  );
}
