// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { LayoutList } from "lucide-react";
import { Collapse } from "./Collapse";
import { PanelHead } from "./PanelCard";
import { commands, type ModuleSchema } from "./commands";
import { importedProfiles } from "./agxProfiles";
import { ModuleCard } from "./ModuleCard";
import type { InstanceChoice } from "./InstanceMenu";
import type { Instance } from "./commands";
import type { Session } from "./session";
import type { Turn } from "./manifest";
import { checkerBoxPaths } from "./ModuleChecker";
import { patchPaths } from "./colorchecker";
import { clusterPaths } from "./colormapping";
import { LAYOUTS, editOf, groupLayouts, layoutPaths, layoutFor, layoutRank, shows } from "./advancedLayout";
import { searchModules, type SearchHit } from "./advancedSearch";
import { familyOf } from "./advancedJump";
import { AGX_FIELDS, MASK_MODULES, TONE_MAPPER_OPS, localMaps, panels } from "./manifest";
import { useDismiss } from "./MasksPanel";
import { AddModuleMenu } from "./AddModuleMenu";
import { GRAPHS } from "./graphMaps";
import { MAX_NODES } from "./tonecurve";
import {
  BUILTIN_PRESET_ALL,
  BUILTIN_PRESET_ESSENTIALS,
  applyAdvancedPreset,
  deleteAdvancedPreset,
  getModuleVisibilityRevision,
  isHidden,
  isPinned,
  isPresetModified,
  loadActiveAdvancedPresetId,
  loadAdvancedPresets,
  loadHiddenModules,
  loadPinnedModules,
  saveAdvancedPreset,
  subscribeModuleVisibility,
  togglePinnedModule,
  updateAdvancedPreset,
  visibleLayouts,
} from "./hiddenModules";
import type { ImageEntry } from "./library";
import { t } from "./i18n";
import { ModuleOrderIcon } from "./icons";
import { fieldText } from "./fieldText";
import { presetLabel } from "./presetName";
import { loadFocusMode } from "./Preferences";

// Advanced mode's Adjustments: the same fold-out groups as Simple, each
// holding darktable's modules as cards
export const TECHNICAL_ID = "technical";

const useModuleVisibility = () => useSyncExternalStore(subscribeModuleVisibility, getModuleVisibilityRevision);

function presetDisplayName(id: string, name: string) {
  if (id === BUILTIN_PRESET_ALL) return t("modules.presets.all");
  if (id === BUILTIN_PRESET_ESSENTIALS) return t("modules.presets.essentials");
  return name;
}

function AdvancedPresetMenu({ onCustomize }: { onCustomize?: () => void }) {
  useModuleVisibility();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, () => { setOpen(false); setSaving(false); setName(""); }, box);
  const hidden = loadHiddenModules();
  const pinned = loadPinnedModules();
  const presets = loadAdvancedPresets(LAYOUTS);
  const activeId = loadActiveAdvancedPresetId();
  const activePreset = presets.find((p) => p.id === activeId) ?? null;
  const modified = activePreset ? isPresetModified(activePreset, hidden, pinned) : false;
  const activeLabel = activePreset
    ? (modified ? t("modules.presets.modified", { name: presetDisplayName(activePreset.id, activePreset.name) })
                : presetDisplayName(activePreset.id, activePreset.name))
    : t("modules.presets.custom");
  const commitSave = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    saveAdvancedPreset(trimmed, hidden, pinned);
    setSaving(false);
    setName("");
    setOpen(false);
  };
  return (
    <div className="advanced-preset-wrap" ref={box}>
      <button type="button" className={`tool${open ? " on" : ""}`} data-action="advanced-presets"
              aria-haspopup="menu" aria-expanded={open}
              title={`${t("fields.advanced.presets")}: ${activeLabel}`}
              aria-label={t("fields.advanced.presets")}
              onClick={() => { setOpen((v) => !v); setSaving(false); setName(""); }}>
        <LayoutList size={15} strokeWidth={1.8} />
      </button>
      {open && (
        <div className="context-menu module-menu advanced-preset-menu" role="menu">
          <div className="menu-label">{activeLabel}</div>
          {presets.map((p) => {
            const label = presetDisplayName(p.id, p.name);
            const selected = activePreset?.id === p.id;
            return (
              <button key={p.id} type="button" role="menuitemradio" aria-checked={selected && !modified}
                      data-advanced-preset={p.id}
                      onClick={() => { applyAdvancedPreset(p.id, LAYOUTS); setOpen(false); }}>
                <span className="check">{selected ? (modified ? "•" : "✓") : ""}</span>
                <span className="name">{label}</span>
              </button>
            );
          })}
          <div className="menu-sep" />
          {saving ? (
            <div className="advanced-preset-save" onClick={(e) => e.stopPropagation()}>
              <input className="field" autoFocus placeholder={t("modules.presets.namePlaceholder")}
                     aria-label={t("modules.presets.namePlaceholder")} spellCheck={false}
                     value={name} onChange={(e) => setName(e.target.value)}
                     onKeyDown={(e) => {
                       e.stopPropagation();
                       if (e.key === "Enter") commitSave();
                       else if (e.key === "Escape") { setSaving(false); setName(""); }
                     }} />
              <div className="advanced-preset-save-actions">
                <button type="button" className="btn small primary" disabled={!name.trim()} onClick={commitSave}>
                  {t("modules.presets.confirmSave")}
                </button>
                <button type="button" className="btn small" onClick={() => { setSaving(false); setName(""); }}>
                  {t("modules.presets.cancel")}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" role="menuitem" data-advanced-preset-action="save"
                    onClick={() => setSaving(true)}>
              <span className="check" /><span className="name">{t("modules.presets.save")}</span>
            </button>
          )}
          {activePreset && !activePreset.builtin && modified && (
            <button type="button" role="menuitem" data-advanced-preset-action="update"
                    onClick={() => { updateAdvancedPreset(activePreset.id, hidden, pinned); setOpen(false); }}>
              <span className="check" /><span className="name">{t("modules.presets.update")}</span>
            </button>
          )}
          {activePreset && !activePreset.builtin && (
            <button type="button" role="menuitem" data-advanced-preset-action="delete"
                    onClick={() => { deleteAdvancedPreset(activePreset.id); setOpen(false); }}>
              <span className="check" /><span className="name">{t("modules.presets.delete")}</span>
            </button>
          )}
          {onCustomize && <>
            <div className="menu-sep" />
            <button type="button" role="menuitem" data-advanced-preset-action="customize"
                    onClick={() => { setOpen(false); onCustomize(); }}>
              <span className="check" /><span className="name">{t("fields.advanced.customizeModules")}</span>
            </button>
          </>}
        </div>
      )}
    </div>
  );
}

// the module search above the groups: a drop-down of the modules (by title)
// and settings (by label) it finds in every group. `applicable` says whether
// darktable can apply a module to this photo; a module it cannot, or any with
// no photo open, is greyed out
export function AdvancedSearch({ photo, applicable, reasonFor, onPick, onOrder, onCustomize }: {
  photo: boolean; applicable: (op: string) => boolean; reasonFor?: (op: string) => string | undefined; onPick: (hit: SearchHit) => void;
  onOrder?: () => void;   // the Module order button beside the search
  onCustomize?: () => void; // opens Preferences > Modules > Advanced modules
}) {
  useModuleVisibility();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => [...panels.filter((p) => !p.hidden).map((p) => ({ id: p.id, title: p.advancedTitle ?? p.title })),
                                { id: TECHNICAL_ID, title: t("fields.advanced.technical") }], []);
  // read on each render: closing Preferences re-renders the panel
  const hidden = loadHiddenModules();
  const hits = useMemo(() => searchModules(visibleLayouts(LAYOUTS, hidden), groups, text), [groups, text, hidden]);
  const ok = (h: SearchHit) => photo && applicable(h.op);
  const close = () => { setText(""); setOpen(false); };
  useDismiss(open, () => setOpen(false), box);
  const pick = (h: SearchHit) => { if (!ok(h)) return; close(); onPick(h); };
  const move = (by: 1 | -1) => {
    for (let k = 1; k <= hits.length; k++) {
      const i = (active + by * k + hits.length * k) % hits.length;
      if (ok(hits[i])) { setActive(i); return; }
    }
  };
  return (
    <div className="advanced-search" ref={box}>
      <input type="search" className="field" placeholder={t("fields.advanced.search")} aria-label={t("fields.advanced.search")} spellCheck={false}
             value={text} role="combobox" aria-expanded={open && hits.length > 0} aria-controls="advanced-search-results"
             onChange={(e) => { setText(e.target.value); setActive(0); setOpen(true); }}
             onFocus={() => setOpen(true)}
             onKeyDown={(e) => {
               if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); move(e.key === "ArrowDown" ? 1 : -1); }
               else if (e.key === "Enter" && open && hits[active]) { e.preventDefault(); pick(hits[active]); }
               else if (e.key === "Escape") { e.stopPropagation(); close(); }
             }} />
      <AdvancedPresetMenu onCustomize={onCustomize} />
      {onOrder && <button type="button" className="tool" title={t("dialogs.moduleOrder.title")} aria-label={t("dialogs.moduleOrder.title")}
                          disabled={!photo} onClick={onOrder}><ModuleOrderIcon /></button>}
      {open && hits.length > 0 && (
        <div id="advanced-search-results" className="context-menu module-menu advanced-search-results" role="listbox">
          {hits.map((h, i) => (
            <button key={`${h.group}:${h.op}:${h.title}`} type="button" role="option" aria-selected={i === active}
                    className={i === active ? "active" : ""} data-search-hit={h.op} disabled={!ok(h)}
                    title={!photo ? t("fields.advanced.openPhoto") : ok(h) ? undefined : (reasonFor?.(h.op) ?? t("fields.advanced.notApplicable"))}
                    onMouseEnter={() => { if (ok(h)) setActive(i); }}
                    onClick={() => pick(h)}>
              <span className="name">{fieldText(h.title)}{h.setting && <span className="tag"> · {fieldText(h.setting)}</span>}</span>
              <span className="tag">{fieldText(h.groupTitle)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// the search's pick of a module in a group: `nonce` tells one pick from the
// next, so the group acts on each once
export type AdvancedPick = { op: string; group: string; nonce: number; priority?: number; addIfMissing?: boolean };
export type MaskAdvancedPick = { mask: string; op: string; priority: number; nonce: number };

// darktable's introspection does not change between photos
const schemas = new Map<string, Promise<ModuleSchema>>();
const schemaOf = (op: string) => {
  let s = schemas.get(op);
  if (!s) { s = commands.moduleSchema(op); schemas.set(op, s); s.catch(() => schemas.delete(op)); }
  return s;
};

export type AdvancedEdit = (ids: string[], label?: string, gesture?: number) => void;
export type ToneMapperGuardRequest = {
  current: string;
  next: string;
  onSwitch: () => void;
  onEnableAnyway: () => void;
};

// modules that do one job and share a card: imported from ./advancedJump

// one group: its title row folds like Simple's (Focus mode and Alt-click
// are the caller's onToggle), with no More controls icon. with a photo open
// it holds the cards of the instances its modules have, in pipe order
// every field a card reads: its controls, and the curve or graph it draws.
// those must be in the card's snapshot, or an undo cannot put them back
const cardFields = (layout: NonNullable<ReturnType<typeof layoutFor>>) => {
  const c = layout.curves;
  const curve = c ? c.channels.flatMap((_, ch) => [c.count(ch), c.type(ch),
    ...Array.from({ length: MAX_NODES }, (__, k) => [c.node(ch, k, "x"), c.node(ch, k, "y")]).flat()]) : [];
  const levels = layout.levels ? [0, 1, 2].flatMap((c) => [0, 1, 2].map((k) => `levels[${c}][${k}]`)) : [];
  const b = layout.bands;
  const bands = b ? Array.from({ length: b.channels }, (_, c) => Array.from({ length: b.count }, (__, k) => [`x[${c}][${k}]`, `y[${c}][${k}]`]).flat()).flat() : [];
  const monochrome = layout.op === "monochrome" ? ["a", "b", "size"] : [];
  return [...layout.fields.flatMap(layoutPaths), ...monochrome, ...(layout.op === "denoiseprofile" ? ["a[0]", "a[1]", "a[2]", "b[0]", "b[1]", "b[2]"] : []), ...(layout.op === "channelmixerrgb" ? ["x", "y", ...checkerBoxPaths] : []), ...(layout.op === "colorcorrection" ? ["hia", "hib", "loa", "lob"] : []), ...(layout.op === "lowlight" ? Array.from({ length: 6 }, (_, k) => [`transition_x[${k}]`, `transition_y[${k}]`]).flat() : []), ...(layout.op === "colorharmonizer" ? ["anchor_hue", "custom_hue[0]", "custom_hue[1]", "custom_hue[2]", "custom_hue[3]"] : []), ...(layout.op === "graduatednd" ? ["offset"] : []), ...levels, ...bands, ...(layout.patches ? patchPaths() : []), ...(layout.clusters ? clusterPaths() : []), ...(layout.lensPick ? ["lens_pick"] : []), ...curve,
    ...(layout.op === "satcurvergb" ? ["gf_protect_from", "gf_protect_to"] : []),
    ...(layout.graph ? GRAPHS[layout.graph].fields : []), ...(layout.op === "retouch" ? ["shape_scales"] : [])];
};

// the cards opened or folded by hand, by group and instance, while the app
// runs: a group folded and shown again keeps its cards as they were left
const cardFolds = new Map<string, boolean>();

let activeGraduatednd: Instance | null = null;
const graduatedndListeners = new Set<(inst: Instance | null) => void>();
export function setActiveGraduatednd(inst: Instance | null, onlyIf?: Instance) {
  if (onlyIf && (!activeGraduatednd || activeGraduatednd.op !== onlyIf.op || activeGraduatednd.priority !== onlyIf.priority)) return;
  activeGraduatednd = inst;
  for (const fn of graduatedndListeners) fn(inst);
}
export function subscribeActiveGraduatednd(fn: (inst: Instance | null) => void): () => void {
  graduatedndListeners.add(fn);
  fn(activeGraduatednd);
  return () => { graduatedndListeners.delete(fn); };
}

let activeVignette: Instance | null = null;
const vignetteListeners = new Set<(inst: Instance | null) => void>();
export function setActiveVignette(inst: Instance | null, onlyIf?: Instance) {
  if (onlyIf && (!activeVignette || activeVignette.op !== onlyIf.op || activeVignette.priority !== onlyIf.priority)) return;
  activeVignette = inst;
  for (const fn of vignetteListeners) fn(inst);
}
export function subscribeActiveVignette(fn: (inst: Instance | null) => void): () => void {
  vignetteListeners.add(fn);
  fn(activeVignette);
  return () => { vignetteListeners.delete(fn); };
}

let activeLiquify: Instance | null = null;
const liquifyListeners = new Set<(inst: Instance | null) => void>();
export function setActiveLiquify(inst: Instance | null, onlyIf?: Instance) {
  if (onlyIf && (!activeLiquify || activeLiquify.op !== onlyIf.op || activeLiquify.priority !== onlyIf.priority)) return;
  activeLiquify = inst;
  for (const fn of liquifyListeners) fn(inst);
}
export function subscribeActiveLiquify(fn: (inst: Instance | null) => void): () => void {
  liquifyListeners.add(fn);
  fn(activeLiquify);
  return () => { liquifyListeners.delete(fn); };
}

export function AdvancedGroup({ id, title, open, onToggle, session, revision = 0, record, onToneMapperGuard, onSimple, onTurn, pick, onPicked, photos, onGraduatedndActive }: {
  id: string; title: string; open: boolean; onToggle: (solo: boolean) => void;
  session?: Session | null; revision?: number; record?: AdvancedEdit;
  onGraduatedndActive?: (instance: Instance | null) => void;
  onToneMapperGuard?: (req: ToneMapperGuardRequest) => void;
  // Simple's values set as one undo step, for a card of a Simple instance
  onSimple?: (entries: [string, number][], label: string) => void;
  // the toolbar's turn of the photo, for a card's turn buttons
  onTurn?: (how: Turn) => void;
  // the module search's pick, acted on once the group's modules have loaded
  pick?: AdvancedPick | null; onPicked?: (nonce: number) => void;
  // the photos of the folder being browsed, for Composite's photo
  photos?: ImageEntry[];
}) {
  useModuleVisibility();
  const [, refold] = useReducer((n: number) => n + 1, 0);
  // Focus mode, read live: cards start folded and one opens at a time, as
  // the panels do; Alt-click opens one alone without it, and with it opens
  // one without folding the rest
  const focusMode = loadFocusMode();
  const [loaded, setLoaded] = useState<{ session: Session; schemas: Map<string, ModuleSchema> } | null>(null);
  // the cards this group could show, and the data they need, once per photo
  // (deferred until the group is open or targeted by module search)
  const wantLoad = open || !!pick;
  useEffect(() => {
    if (!session || !wantLoad) return;
    if (loaded?.session === session) return;
    let live = true;
    void (async () => {
      const insts = await session.loadInstances();
      const matched: Array<{ i: Instance; layout: NonNullable<ReturnType<typeof layoutFor>> }> = [];
      const ops = new Set<string>();
      for (const i of insts) {
        const layout = i.owner === null ? layoutFor(i.op, id) : undefined;
        if (!layout) continue;
        if (layout.existingOnly && !i.in_history && !i.enabled) continue;
        matched.push({ i, layout });
        ops.add(i.op);
      }
      const batch = matched
        .filter(({ i, layout }) => shows(layout, i))
        .map(({ i, layout }) => ({ op: i.op, priority: i.priority, fields: cardFields(layout) }));
      const [schemaEntries] = await Promise.all([
        Promise.all([...ops].map(async (op) => [op, await schemaOf(op)] as const)),
        session.loadAdvancedBatch(batch),
      ]);
      if (live) setLoaded({ session, schemas: new Map(schemaEntries) });
    })().catch(() => {});
    return () => { live = false; };
  }, [session, id, wantLoad]);   // eslint-disable-line react-hooks/exhaustive-deps
  // a card for each instance the photo uses: on, in its history, or added or
  // changed here. the rest wait in Add module. cards follow the group's
  // curated order, a module's instances together in pipe order
  const all = session && loaded?.session === session
    ? session.instances.flatMap((i) => {
      const layout = i.owner === null ? layoutFor(i.op, id) : undefined;
      if (!layout || !shows(layout, i)) return [];
      const schema = loaded.schemas.get(i.op);
      const state = session.advanced.get(`${i.op}#${i.priority}`);
      if (!schema || !state) return [];
      if (layout.existingOnly && !i.in_history && !state.enabled) return [];
      return [{ i, layout, schema, state }];
    })
    : [];
  const tmAllowed = (op: string) => !TONE_MAPPER_OPS.has(op) || !!session?.toneMappable;
  const tmReason = (op: string) => TONE_MAPPER_OPS.has(op) && session && !session.toneMappable
    ? t("fields.advanced.toneMapperNonRaw") : undefined;
  const hiddenSet = loadHiddenModules();
  const pinnedSet = loadPinnedModules();
  const shown = (c: typeof all[number]) =>
    c.state.enabled || c.i.in_history || session!.cardsShown.has(`${c.i.op}#${c.i.priority}`)
    || (c.i.priority === 0 && !c.layout.instance && !c.layout.existingOnly
      && isPinned(pinnedSet, id, c.i.op) && c.i.switchable !== false && tmAllowed(c.i.op));
  // a family member that is off gives way to one that is on
  const familyOn = (f: { ops: string[] }) => all.some((c) => f.ops.includes(c.i.op) && c.state.enabled);
  const cards = all.filter((c) => {
    const f = familyOf(c.i.op);
    return shown(c) && (!f || c.state.enabled || !familyOn(f));
  }).sort((a, b) => layoutRank(a.i.op, id) - layoutRank(b.i.op, id));
  // Pop-up warning when an Advanced action would leave two tone mappers enabled.
  const guardToneMapper = (op: string, priority: number | null, label: string,
                           onEnableAnyway: () => void, onSwitch: () => void) => {
    if (!session || !TONE_MAPPER_OPS.has(op)) { onEnableAnyway(); return; }
    const others = session.activeToneMappers(priority === null ? undefined : { op, priority });
    if (!others.length || !onToneMapperGuard) { onEnableAnyway(); return; }
    const current = others.map((x) => fieldText(layoutFor(x.op, id)?.title ?? x.title)).join(", ");
    onToneMapperGuard({ current, next: fieldText(label), onSwitch, onEnableAnyway });
  };
  // hidden modules leave the tone mapper switch, but not the one the card is on
  const familyOptions = (f: { ops: string[] }, current: string) => f.ops.flatMap((op) => {
    if (op !== current && isHidden(hiddenSet, id, op)) return [];
    const l = layoutFor(op, id), first = all.find((c) => c.i.op === op && c.i.priority === 0);
    return l && first ? [{ op, title: l.title, applicable: first.i.switchable !== false && tmAllowed(op),
                           reason: tmReason(op) }] : [];
  });
  const switchTo = (c: typeof all[number], f: { label: string }, to: string) => {
    if (!tmAllowed(to)) return;
    record?.([`adv:${c.i.op}#${c.i.priority}:switch:${performance.now()}`], `Switch ${f.label}: ${layoutFor(to, id)!.title}`);
    session!.switchModule(c.i.op, c.i.priority, to);
  };
  // Add module's action, for its menu and the search
  const add = (op: string) => {
    if (!tmAllowed(op)) return;
    const l = layoutFor(op, id)!;
    if (l.existingOnly) return;
    if (l.instance) {
      session!.addNamedModule(op, l.instance.name);
      onSimple!(l.instance.add, `Add module: ${l.title}`);
      return;
    }
    const doAdd = () => {
      record?.([`adv:${op}#0:add:${performance.now()}`], `Add module: ${l.title}`);
      session!.addModule(op);
    };
    const doSwitch = () => {
      record?.([`adv:${op}#0:switch:${performance.now()}`], `Switch tone mapper: ${l.title}`);
      session!.disableOtherToneMappers({ op, priority: 0 });
      session!.addModule(op);
    };
    guardToneMapper(op, 0, l.title, doAdd, doSwitch);
  };
  const choices = visibleLayouts(groupLayouts(id), hiddenSet).flatMap((l) => {
    if (l.existingOnly) return [];
    // a named card's instance may not exist yet: the module's first says
    // whether darktable can apply it
    const first = session?.instances.find((i) => i.op === l.op && i.priority === 0);
    if (!first || !loaded || loaded.session !== session || !loaded.schemas.has(l.op) || (l.instance && !onSimple)) return [];
    // a family member counts as shown while its family's card is: the
    // card's switch is how to reach it
    const f = familyOf(l.op);
    return [{ op: l.op, title: l.title, shown: cards.some((c) => c.i.op === l.op || (!!f && f.ops.includes(c.i.op) && c.state.enabled)),
              applicable: first.switchable !== false && tmAllowed(l.op), reason: tmReason(l.op) }];
  });
  // the module search's pick: the card shown is focused, a tone mapper's
  // shared card switches to it, and a module not shown is added
  const [focused, setFocused] = useState<{ key: string; nonce: number } | null>(null);
  useEffect(() => {
    if (!pick || !session || loaded?.session !== session) return;
    const l = layoutFor(pick.op, id);
    const choice = choices.find((c) => c.op === pick.op);
    const f = familyOf(pick.op);
    const own = (pick.priority !== undefined
      ? cards.find((c) => c.i.op === pick.op && c.i.priority === pick.priority)
      : undefined) ?? cards.find((c) => c.i.op === pick.op);
    const other = f && cards.find((c) => f.ops.includes(c.i.op));
    if (own) {
      if (focusMode)
        for (const c of cards) cardFolds.set(`${id}:${c.i.op}#${c.i.priority}`, false);
      cardFolds.set(`${id}:${own.i.op}#${own.i.priority}`, true);
      refold();
      setFocused({ key: `${own.i.op}#${own.i.priority}`, nonce: pick.nonce });
    } else if (pick.addIfMissing !== false) {
      if (l && f && other) { switchTo(other, f, pick.op); setFocused({ key: `${pick.op}#0`, nonce: pick.nonce }); }
      else if (l && choice?.applicable && !choice.shown) { add(pick.op); setFocused({ key: `${pick.op}#0`, nonce: pick.nonce }); }
    }
    onPicked?.(pick.nonce);
  }, [pick?.nonce, loaded, session]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focused) return;
    const t = window.setTimeout(() => setFocused(null), 2000);
    return () => window.clearTimeout(t);
  }, [focused]);
  return (
    <div className="panel adjust" data-panel-id={id}>
      <PanelHead title={fieldText(title)} open={open} onToggle={onToggle} />
      <Collapse open={open}>
        <div className="panel-body">
          {cards.length === 0 && choices.length === 0 && <div className="advanced-empty">{t("fields.advanced.noModules")}</div>}
          {cards.map(({ i, layout, schema, state }) => {
            const key = `${i.op}#${i.priority}`;
            const cardSchema = i.op === "retouch" ? {
              ...schema,
              fields: schema.fields.map((field) => field.path === "merge_from_scale"
                ? { ...field, max: Math.max(0, Math.min(15, state.params.num_scales ?? state.defaults.num_scales ?? 0)) }
                : field),
            } : schema;
            const sib = cards.filter((c) => c.i.op === i.op).map((c) => c.i);
            const index = sib.indexOf(i);
            const onInstance = (c: InstanceChoice, name?: string) => {
              const s = session!;
              const steps: Record<InstanceChoice, string> = { new: "New instance", duplicate: "Duplicate instance",
                rename: "Rename instance", up: "Move instance", down: "Move instance", delete: "Delete instance",
                remove: "Remove from mask", reset: "Reset module", pin: "Toggle pin" };
              if (c === "remove" || c === "reset" || c === "pin") return;
              if ((c === "new" || c === "duplicate") && (layout.existingOnly || !tmAllowed(i.op))) return;
              const runInstance = () => {
                // each action its own step, however quickly the next follows
                record?.([`adv:${key}:${c}:${performance.now()}`], `${steps[c]}: ${layout.title}`);
                if (c === "up") s.instanceAction({ action: "move", op: i.op, priority: i.priority, other: sib[index - 1].priority, after: false });
                else if (c === "down") s.instanceAction({ action: "move", op: i.op, priority: i.priority, other: sib[index + 1].priority, after: true });
                else s.instanceAction({ action: c, op: i.op, priority: i.priority, name });
              };
              if (c === "duplicate" && TONE_MAPPER_OPS.has(i.op) && (state.enabled || s.activeToneMappers().length > 0)) {
                guardToneMapper(i.op, null, layout.title, runInstance, () => {
                  record?.([`adv:${key}:switch:${performance.now()}`], `${steps[c]}: ${layout.title}`);
                  s.disableOtherToneMappers();
                  s.instanceAction({ action: c, op: i.op, priority: i.priority, name });
                });
                return;
              }
              runInstance();
            };
            const pickPreset = (apply: () => void) => {
              if (!state.enabled && !tmAllowed(i.op)) return;
              const doPreset = () => {
                record?.([`adv:${key}:preset:${performance.now()}`], `Preset: ${layout.title}`);
                apply();
              };
              if (!state.enabled && TONE_MAPPER_OPS.has(i.op)) {
                guardToneMapper(i.op, i.priority, layout.title, doPreset, () => {
                  record?.([`adv:${key}:switch:${performance.now()}`], `Switch tone mapper: ${layout.title}`);
                  session!.disableOtherToneMappers({ op: i.op, priority: i.priority });
                  apply();
                });
                return;
              }
              doPreset();
            };
            const applyFieldEdit = (edit: Record<string, number>, coalesce: boolean, editId: string, gesture?: number) => {
              // a reply or file picked after the photo was left (Color mapping, LUT)
              if (session!.closing || session!.closed) return;
              if (!state.enabled && !tmAllowed(i.op)) return;
              const doEdit = () => {
                record?.([`adv:${key}:${editId}`], layout.title, gesture);
                session!.setFields(i.op, i.priority, edit, coalesce);
              };
              if (!state.enabled && TONE_MAPPER_OPS.has(i.op)) {
                guardToneMapper(i.op, i.priority, layout.title, doEdit, () => {
                  record?.([`adv:${key}:switch:${performance.now()}`], `Switch tone mapper: ${layout.title}`);
                  session!.disableOtherToneMappers({ op: i.op, priority: i.priority });
                  session!.setFields(i.op, i.priority, edit, coalesce);
                });
                return;
              }
              doEdit();
            };
            const folds = {
              open: cardFolds.get(`${id}:${key}`) ?? null, closed: focusMode,
              onFold: (open: boolean, alt: boolean) => {
                if (open && (focusMode ? !alt : alt))
                  for (const c of cards) cardFolds.set(`${id}:${c.i.op}#${c.i.priority}`, false);
                cardFolds.set(`${id}:${key}`, open);
                refold();
              },
            };
            return (
              <ModuleCard key={key} folds={folds} hidden={isHidden(hiddenSet, id, i.op)}
                pinned={!layout.instance && !layout.existingOnly && i.priority === 0 ? isPinned(pinnedSet, id, i.op) : undefined}
                onTogglePin={!layout.instance && !layout.existingOnly && i.priority === 0 ? () => togglePinnedModule(id, i.op) : undefined}
                blockEnable={!tmAllowed(i.op)} blockReason={tmReason(i.op)}
                instance={i} layout={layout} schema={cardSchema} state={state}
                family={(() => {
                  const f = familyOf(i.op);
                  return f && familyOptions(f, i.op).length > 1 ? { label: f.label, options: familyOptions(f, i.op), onPick: (to: string) => switchTo(cards.find((c) => c.i === i)!, f, to) } : undefined;
                })()}
                photo={session} photos={photos} onSettled={() => void session!.reloadAdvanced(i.op, i.priority)}
                onRasterEdit={i.op === "rasterfile" ? (action) => session!.rasterfileEdit(i.priority, action, () => record?.([`adv:${key}:raster:${performance.now()}`], layout.title)) : undefined}
                settle={() => session!.settled()} wbInModule={session?.wbInModule} wbLocked={session?.wbLocked} trouble={i.op === "temperature" ? session?.wbTrouble : i.op === "channelmixerrgb" ? session?.catTrouble.get(i.priority) : 0} siblings={sib.length} index={index} fresh={session!.lastAdded === key} focus={focused?.key === key ? focused.nonce : undefined} onInstance={onInstance} onTurn={onTurn}
                readExposureInfo={i.op === "exposure" ? () => session!.exposureInfo(i) : undefined}
                onExposurePick={i.op === "exposure" ? (target, apply) => session!.exposurePick(i, target, apply) : undefined}
                onMonochromePick={i.op === "monochrome" ? () => session!.monochromePick(i, (edit) =>
                  applyFieldEdit(edit, false, `monochrome-pick:${performance.now()}`)) : undefined}
                onHarmonizerAuto={i.op === "colorharmonizer" ? () => session!.colorharmonizerAuto(i) : undefined}
                onHarmonizerPick={i.op === "colorharmonizer" ? (field) => session!.colorharmonizerPick(i, (hue) =>
                  applyFieldEdit({ [field]: hue }, false, `colorharmonizer-pick:${performance.now()}`)) : undefined}
                onGraduatedndPick={i.op === "graduatednd" ? () => session!.graduatedndPick(i, (edit) =>
                  applyFieldEdit(edit, false, `graduatednd-pick:${performance.now()}`)) : undefined}
                onChannelmixerrgbPick={i.op === "channelmixerrgb" ? () => session!.channelmixerrgbPick(i, (edit) =>
                  applyFieldEdit(edit, false, `channelmixerrgb-pick:${performance.now()}`)) : undefined}
                onSplittoningPick={i.op === "splittoning" ? (section) => session!.splittoningPick(i, section, (edit) =>
                  applyFieldEdit(edit, false, `splittoning-pick-${section}:${performance.now()}`)) : undefined}
                onColorizePick={i.op === "colorize" ? () => session!.colorizePick(i, (edit) =>
                  applyFieldEdit(edit, false, `colorize-pick:${performance.now()}`)) : undefined}
                onBordersPick={i.op === "borders" ? (field) => session!.bordersPick(i, field, (edit) =>
                  applyFieldEdit(edit, false, `borders-pick-${field}:${performance.now()}`)) : undefined}
                onWatermarkPick={i.op === "watermark" ? () => session!.watermarkPick(i, (edit) =>
                  applyFieldEdit(edit, false, `watermark-pick:${performance.now()}`)) : undefined}
                onTonecurvePick={i.op === "tonecurve" ? (apply) => session!.tonecurvePick(i, apply) : undefined}
                onRgbcurvePick={i.op === "rgbcurve" ? (apply) => session!.rgbcurvePick(i, apply) : undefined}
                onRgbcurveSetValues={i.op === "rgbcurve" ? (channel) => session!.rgbcurveSetValues(i, channel, (edit) =>
                  applyFieldEdit(edit, false, `rgbcurve-set-${channel}:${performance.now()}`)) : undefined}
                onColorzonesPick={i.op === "colorzones" ? (apply) => session!.colorzonesPick(i, apply) : undefined}
                onSatcurvergbPick={i.op === "satcurvergb" ? (apply) => session!.satcurvergbPick(i, apply) : undefined}
                onOpenChange={i.op === "graduatednd" ? (isOpen) => {
                  setActiveGraduatednd(isOpen ? i : null, isOpen ? undefined : i);
                  onGraduatedndActive?.(isOpen ? i : null);
                } : i.op === "vignette" ? (isOpen) => {
                  setActiveVignette(isOpen ? i : null, isOpen ? undefined : i);
                } : i.op === "liquify" ? (isOpen) => {
                  setActiveLiquify(isOpen ? i : null, isOpen ? undefined : i);
                } : undefined}
                liquifyState={i.op === "liquify" ? session!.liquify.get(i.priority) ?? null : undefined}
                liquifyImageSize={i.op === "liquify" ? (() => {
                  const c = session!.context;
                  return (c.orientation & 4) ? { w: c.sensorHeight, h: c.sensorWidth } : { w: c.sensorWidth, h: c.sensorHeight };
                })() : undefined}
                onLiquifyChange={i.op === "liquify" ? (paths, enabled, coalesce, editId, gesture) => {
                  record?.([`adv:${key}:${editId}`], layout.title, gesture);
                  session!.setLiquify(i.priority, paths, enabled, coalesce);
                } : undefined}
                onHuePick={i.op === "colorequal" ? (apply) => session!.colorequalHuePick(i, apply) : undefined}
                onLevelPick={["profile_gamma", "agx", "colorequal", "colorbalancergb", "filmicrgb"].includes(i.op) ? (field) => {
                  const apply = (picked: Record<string, number>) => {
                    const { sensorWidth: width, sensorHeight: height } = session!.context;
                    const edit = Object.keys(picked).length === 1
                      ? editOf(layout, field, picked[field], state.params, { width, height })
                      : picked;
                    applyFieldEdit(edit, false, `level-pick:${performance.now()}`);
                  };
                  if (i.op === "agx") session!.agxPick(i, field, apply);
                  else if (i.op === "filmicrgb") session!.filmicPick(i, field, apply);
                  else if (i.op === "colorbalancergb") session!.colorbalancePick(i, field, apply);
                  else if (i.op === "colorequal") session!.colorequalWhitePick(i, (value) => apply({ [field]: value }));
                  else session!.profilegammaPick(i, field, (value) => apply({ [field]: value }));
                } : undefined}
                onProfilegammaAuto={i.op === "profile_gamma" ? () => session!.profilegammaAuto(i) : undefined}
                onAgxAuto={i.op === "agx" ? () => session!.agxAutoLevels(i) : undefined}
                onRgbLevelsAuto={i.op === "rgblevels" ? channel => session!.rgbLevelsAuto(i, channel) : undefined}
                onRgbLevelsPick={i.op === "rgblevels" ? (channel, mode) =>
                  session!.rgbLevelsPick(i, channel, mode, edit => applyFieldEdit(edit, false, `rgb-levels-pick:${performance.now()}`)) : undefined}
                onFilmicAuto={i.op === "filmicrgb" ? () => session!.filmicAuto(i) : undefined}
                readFilmicCurve={i.op === "filmicrgb" ? () => session!.filmicDiagnostics(i) : undefined}
                readFilmicMask={i.op === "filmicrgb" ? () => session!.filmicMask(i) : undefined}
                readAgxCurve={i.op === "agx" ? () => session!.agxDiagnostics(i, false) : undefined}
                onAgxReadExposure={i.op === "agx" ? async () => (await session!.agxDiagnostics(i))?.agx_read_exposure ?? null : undefined}
                toneequalRevision={revision}
                readToneequalHistogram={i.op === "toneequal" ? () => session!.toneequalHistogram(i) : undefined}
                readToneequalMask={i.op === "toneequal" ? () => session!.toneequalMask(i) : undefined}
                readColorequalMask={i.op === "colorequal" ? (mode) => session!.colorequalMask(i, mode) : undefined}
                colorequalRevision={revision}
                readColorBalanceMask={i.op === "colorbalancergb" ? (settings) => session!.colorBalanceMask(i, settings) : undefined}
                colorBalanceRevision={revision}
                readColorzonesMask={i.op === "colorzones" ? (mode) => session!.colorzonesMask(i, mode) : undefined}
                readSatcurvergbMask={i.op === "satcurvergb" ? () => session!.satcurvergbMask(i) : undefined}
                readSatHistogram={i.op === "satcurvergb" ? () => session!.satcurvergbHistogram(i) : undefined}
                readContrastMask={i.op === "contrastntexture" ? (band) => session!.contrastntextureMask(i, band) : undefined}
                onColorcheckerPick={i.op === "colorchecker" ? (apply) => session!.colorcheckerPick(i, apply) : undefined}
                onColorbalancePick={i.op === "colorbalance" ? (apply) => session!.colorbalanceLggPick(i, apply) : undefined}
                onToneequalAuto={i.op === "toneequal" ? (action) => session!.toneequalAuto(i, action) : undefined}
                onField={(path, v, coalesce) => {
                  const c = session!.context;
                  applyFieldEdit(editOf(layout, path, v, state.params, { width: c.sensorWidth, height: c.sensorHeight }), coalesce, path);
                }}
                onFields={(edit, coalesce, editId, gesture) => {
                  // Filmic auto returns the complete native adjustment, which
                  // already includes the gray shift and hardness calculation.
                  if (i.op === "filmicrgb" && editId.startsWith("filmic-auto:")) {
                    applyFieldEdit(edit, coalesce, editId, gesture);
                    return;
                  }
                  const c = session!.context;
                  const size = { width: c.sensorWidth, height: c.sensorHeight };
                  const all = Object.entries(edit).reduce((acc, [path, v]) => ({ ...acc, ...editOf(layout, path, v, { ...state.params, ...acc }, size) }), {});
                  if (gesture !== undefined && !session!.changesFields(i.op, i.priority, all)) return;
                  applyFieldEdit(all, coalesce, editId, gesture);
                }}
                onEnabled={(on) => {
                  if (on && !tmAllowed(i.op)) return;
                  const doToggle = () => {
                    record?.([`adv:${key}:enabled`], layout.title);
                    session!.setAdvancedEnabled(i.op, i.priority, on);
                  };
                  if (on && TONE_MAPPER_OPS.has(i.op)) {
                    guardToneMapper(i.op, i.priority, layout.title, doToggle, () => {
                      record?.([`adv:${key}:switch:${performance.now()}`], `Switch tone mapper: ${layout.title}`);
                      session!.disableOtherToneMappers({ op: i.op, priority: i.priority });
                      session!.setAdvancedEnabled(i.op, i.priority, true);
                    });
                    return;
                  }
                  doToggle();
                }}
                loadPresets={(change) => session!.loadPresets(i.op, i.priority, change)}
                importPreset={(xml) => session!.importModulePreset(i.op, i.priority, xml)}
                onPreset={(name) => pickPreset(() => session!.applyPreset(i.op, i.priority, name))}
                loadedPresets={i.op === "agx" ? importedProfiles().map((p) => ({ value: p.value, label: p.label,
                  active: AGX_FIELDS.every((f) => state.params[f] === undefined || Math.abs(state.params[f] - p.params[f]) < 1e-4) })) : undefined}
                onLoadedPreset={(value) => {
                  const p = importedProfiles().find((x) => x.value === value);
                  if (p) pickPreset(() => session!.setFields(i.op, i.priority, p.params));
                }}
                onReset={() => { record?.([`adv:${key}:reset`], layout.title); session!.resetAdvanced(i.op, i.priority); }} />
            );
          })}
          {choices.length > 0 && (
            <AddModuleMenu group={title} choices={choices} onAdd={add} />
          )}
        </div>
      </Collapse>
    </div>
  );
}

// A mask owns its own module instances. They use the same full cards as the
// global Advanced panels, with add/remove actions scoped to the selected mask.
export function AdvancedMaskCards({ mask, session, revision = 0, record, photos, pick, onPicked }: {
  mask: string; session?: Session | null; revision?: number; record?: AdvancedEdit; photos?: ImageEntry[];
  pick?: MaskAdvancedPick | null; onPicked?: (nonce: number) => void;
}) {
  useModuleVisibility();
  const signature = session?.instances.filter((i) => i.owner === "mask" && i.mask === mask)
    .map((i) => `${i.op}#${i.priority}`).join(",") ?? "";
  const [loaded, setLoaded] = useState<{ session: Session; mask: string; signature: string; schemas: Map<string, ModuleSchema> } | null>(null);
  useEffect(() => {
    if (!session) return;
    let live = true;
    void (async () => {
      await session.loadInstances();
      const owned = session.instances.filter((i) => i.owner === "mask" && i.mask === mask);
      const matched: Array<{ i: Instance; layout: typeof LAYOUTS[number] }> = [];
      const ops = new Set<string>();
      for (const i of owned) {
        const layout = LAYOUTS.find((l) => l.op === i.op && !l.instance) ?? LAYOUTS.find((l) => l.op === i.op);
        if (!layout) continue;
        matched.push({ i, layout });
        ops.add(i.op);
      }
      const [schemaEntries] = await Promise.all([
        Promise.all([...ops].map(async (op) => [op, await schemaOf(op)] as const)),
        session.loadAdvancedBatch(matched.map(({ i, layout }) => ({ op: i.op, priority: i.priority, fields: cardFields(layout) }))),
      ]);
      if (live) setLoaded({ session, mask, signature: session.instances.filter((i) => i.owner === "mask" && i.mask === mask)
        .map((i) => `${i.op}#${i.priority}`).join(","), schemas: new Map(schemaEntries) });
    })().catch(() => {});
    return () => { live = false; };
  }, [session, mask, signature]);

  const ready = !!session && loaded?.session === session && loaded.mask === mask && loaded.signature === signature;
  const instances = session && ready
    ? session.instances.filter((i) => i.owner === "mask" && i.mask === mask)
        .flatMap((i) => {
          const layout = LAYOUTS.find((l) => l.op === i.op && !l.instance) ?? LAYOUTS.find((l) => l.op === i.op);
          const schema = loaded.schemas.get(i.op);
          const state = session.advanced.get(`${i.op}#${i.priority}`);
          return layout && schema && state ? [{ i, layout, schema, state }] : [];
        }).sort((a, b) => a.i.iop_order - b.i.iop_order)
    : [];
  const present = new Set(instances.map(({ i }) => i.op));
  const [focused, setFocused] = useState<{ key: string; nonce: number } | null>(null);
  useEffect(() => {
    if (!pick || pick.mask !== mask || !ready) return;
    const own = instances.find((c) => c.i.op === pick.op && c.i.priority === pick.priority)
      ?? instances.find((c) => c.i.op === pick.op);
    if (own) setFocused({ key: `${own.i.op}#${own.i.priority}`, nonce: pick.nonce });
    onPicked?.(pick.nonce);
  }, [pick?.nonce, pick?.mask, mask, ready]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!focused) return;
    const t = window.setTimeout(() => setFocused(null), 2000);
    return () => window.clearTimeout(t);
  }, [focused]);
  const hidden = loadHiddenModules();
  const choices = MASK_MODULES.flatMap(({ op }) => {
    if (present.has(op)) return [];
    const layout = LAYOUTS.find((l) => l.op === op && !l.instance) ?? LAYOUTS.find((l) => l.op === op);
    if (layout && isHidden(hidden, layout.group, op)) return [];
    const first = session?.instances.find((i) => i.op === op && i.owner === null);
    return layout ? [{ op, title: layout.title, shown: false, applicable: !!first && first.switchable !== false }] : [];
  });
  const add = (op: string) => {
    const layout = LAYOUTS.find((l) => l.op === op && !l.instance) ?? LAYOUTS.find((l) => l.op === op);
    if (!session || !layout) return;
    record?.([`mask:${mask}:${op}:add:${performance.now()}`], `Add ${layout.title} to mask`);
    const module = MASK_MODULES.find((m) => m.op === op);
    if (module) session.addMaskModule(mask, op);
  };
  return <div className="mask-advanced-cards" data-mask-advanced={mask}>
    {instances.map(({ i, layout, schema, state }, index) => {
      const s = session!;
      const key = `${i.op}#${i.priority}`;
      const siblings = instances.filter((c) => c.i.op === i.op).map((c) => c.i);
      const siblingIndex = siblings.indexOf(i);
      return <ModuleCard key={`${mask}:${key}`} maskOwned simple={localMaps.some((m) => m.op === i.op)}
        instance={i} layout={layout} schema={schema} state={state} siblings={siblings.length} index={siblingIndex}
        focus={focused?.key === key ? focused.nonce : undefined}
        photo={s} photos={photos} onSettled={() => void s.reloadAdvanced(i.op, i.priority)}
        onRasterEdit={i.op === "rasterfile" ? (action) => s.rasterfileEdit(i.priority, action, () => record?.([`mask:${mask}:${key}:raster:${performance.now()}`], layout.title)) : undefined}
        settle={() => s.settled()}
        readExposureInfo={i.op === "exposure" ? () => s.exposureInfo(i) : undefined}
        onExposurePick={i.op === "exposure" ? (target, apply) => s.exposurePick(i, target, apply) : undefined}
        onHarmonizerAuto={i.op === "colorharmonizer" ? () => s.colorharmonizerAuto(i) : undefined}
        onHarmonizerPick={i.op === "colorharmonizer" ? (field) => s.colorharmonizerPick(i, (hue) => {
          record?.([`mask:${mask}:${key}:harmonizer-pick`], layout.title);
          s.setFields(i.op, i.priority, { [field]: hue }, false);
        }) : undefined}
        onGraduatedndPick={i.op === "graduatednd" ? () => s.graduatedndPick(i, (edit) => {
          record?.([`mask:${mask}:${key}:graduatednd-pick`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onChannelmixerrgbPick={i.op === "channelmixerrgb" ? () => s.channelmixerrgbPick(i, (edit) => {
          record?.([`mask:${mask}:${key}:channelmixerrgb-pick`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onSplittoningPick={i.op === "splittoning" ? (section) => s.splittoningPick(i, section, (edit) => {
          record?.([`mask:${mask}:${key}:splittoning-pick-${section}`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onColorizePick={i.op === "colorize" ? () => s.colorizePick(i, (edit) => {
          record?.([`mask:${mask}:${key}:colorize-pick`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onBordersPick={i.op === "borders" ? (field) => s.bordersPick(i, field, (edit) => {
          record?.([`mask:${mask}:${key}:borders-pick-${field}`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onWatermarkPick={i.op === "watermark" ? () => s.watermarkPick(i, (edit) => {
          record?.([`mask:${mask}:${key}:watermark-pick`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onTonecurvePick={i.op === "tonecurve" ? (apply) => s.tonecurvePick(i, apply) : undefined}
        onRgbcurvePick={i.op === "rgbcurve" ? (apply) => s.rgbcurvePick(i, apply) : undefined}
        onRgbcurveSetValues={i.op === "rgbcurve" ? (channel) => s.rgbcurveSetValues(i, channel, (edit) => {
          record?.([`mask:${mask}:${key}:rgbcurve-set-${channel}`], layout.title);
          s.setFields(i.op, i.priority, edit, false);
        }) : undefined}
        onColorzonesPick={i.op === "colorzones" ? (apply) => s.colorzonesPick(i, apply) : undefined}
        onSatcurvergbPick={i.op === "satcurvergb" ? (apply) => s.satcurvergbPick(i, apply) : undefined}
        onOpenChange={i.op === "graduatednd" ? (isOpen) => setActiveGraduatednd(isOpen ? i : null, isOpen ? undefined : i)
          : i.op === "vignette" ? (isOpen) => setActiveVignette(isOpen ? i : null, isOpen ? undefined : i)
          : undefined}
        toneequalRevision={revision}
        readToneequalHistogram={i.op === "toneequal" ? () => s.toneequalHistogram(i) : undefined}
        readToneequalMask={i.op === "toneequal" ? () => s.toneequalMask(i) : undefined}
        readColorequalMask={i.op === "colorequal" ? (mode) => s.colorequalMask(i, mode) : undefined}
        colorequalRevision={revision}
        readColorBalanceMask={i.op === "colorbalancergb" ? (settings) => s.colorBalanceMask(i, settings) : undefined}
        colorBalanceRevision={revision}
        readColorzonesMask={i.op === "colorzones" ? (mode) => s.colorzonesMask(i, mode) : undefined}
        readSatcurvergbMask={i.op === "satcurvergb" ? () => s.satcurvergbMask(i) : undefined}
        readSatHistogram={i.op === "satcurvergb" ? () => s.satcurvergbHistogram(i) : undefined}
        readContrastMask={i.op === "contrastntexture" ? (band) => s.contrastntextureMask(i, band) : undefined}
        onColorcheckerPick={i.op === "colorchecker" ? (apply) => s.colorcheckerPick(i, apply) : undefined}
        onColorbalancePick={i.op === "colorbalance" ? (apply) => s.colorbalanceLggPick(i, apply) : undefined}
        wbInModule={s.wbInModule}
        wbLocked={s.wbLocked}
        trouble={i.op === "channelmixerrgb" ? s.catTrouble.get(i.priority) : 0}
        onField={(path, value, coalesce) => {
          record?.([`mask:${mask}:${key}:${path}`], layout.title);
          const c = s.context;
          s.setFields(i.op, i.priority, editOf(layout, path, value, state.params, { width: c.sensorWidth, height: c.sensorHeight }), coalesce);
        }}
        onFields={(edit, coalesce, editId, gesture) => {
          if (s.closing || s.closed) return;
          const c = s.context, size = { width: c.sensorWidth, height: c.sensorHeight };
          const all = Object.entries(edit).reduce((acc, [path, value]) => ({ ...acc, ...editOf(layout, path, value, { ...state.params, ...acc }, size) }), {} as Record<string, number>);
          if (gesture !== undefined && !s.changesFields(i.op, i.priority, all)) return;
          record?.([`mask:${mask}:${key}:${editId}`], layout.title, gesture);
          s.setFields(i.op, i.priority, all, coalesce);
        }}
        onEnabled={(on) => { record?.([`mask:${mask}:${key}:enabled`], layout.title); s.setAdvancedEnabled(i.op, i.priority, on); }}
        onReset={() => { record?.([`mask:${mask}:${key}:reset`], `Reset ${layout.title}`); s.resetAdvanced(i.op, i.priority); }}
        onInstance={(action) => {
          if (action === "reset") { record?.([`mask:${mask}:${key}:reset-menu`], `Reset ${layout.title}`); s.resetAdvanced(i.op, i.priority); }
          else if (action === "remove") {
            record?.([`mask:${mask}:${key}:remove`], `Remove ${layout.title} from mask`);
            s.removeMaskModule(mask, i.op, i.priority);
          }
        }}
        loadPresets={(change) => s.loadPresets(i.op, i.priority, change)}
        importPreset={(xml) => s.importModulePreset(i.op, i.priority, xml)}
        onPreset={(name) => {
          record?.([`mask:${mask}:${key}:preset:${performance.now()}`], presetLabel(name));
          s.applyPreset(i.op, i.priority, name);
        }}
      />;
    })}
    {session && ready && choices.length > 0 && <AddModuleMenu group={`mask ${mask}`} choices={choices} onAdd={add} />}
    {!session && <div className="advanced-empty">{t("fields.advanced.maskOpenPhoto")}</div>}
    {session && !ready && <div className="advanced-empty">{t("fields.advanced.maskLoading")}</div>}
    {instances.length === 0 && session && ready && choices.length === 0 && <div className="advanced-empty">{t("fields.advanced.maskNoModules")}</div>}
  </div>;
}
