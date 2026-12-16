// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences' Modules tab: the darktable module each tool runs on, as
// README's table lists them. a tool with more than one gets a menu, set by
// the tool's preferred module in Default or by hand under Custom
import { useEffect, useState } from "react";
import { Pin } from "lucide-react";
import { MASK_MODULE_CHOICES, moduleTools, type ModuleChoice } from "./manifest";
import { loadModuleChoice, loadModuleMode, storeModuleChoice, storeModuleMode, type ModuleMode } from "./moduleChoice";
import { Chevron, Collapse } from "./Collapse";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { SegmentedControl } from "./SegmentedControl";
import { t } from "./i18n";
import { fieldText } from "./fieldText";
import { LAYOUTS, groupLayouts } from "./advancedLayout";
import {
  type AdvancedModulePreset,
  BUILTIN_PRESET_ALL,
  BUILTIN_PRESET_ESSENTIALS,
  applyAdvancedPreset,
  deleteAdvancedPreset,
  hiddenKey,
  isPresetModified,
  loadActiveAdvancedPresetId,
  loadAdvancedPresets,
  loadHiddenModules,
  loadPinnedModules,
  renameAdvancedPreset,
  saveAdvancedPreset,
  storeHiddenModules,
  subscribeModuleVisibility,
  togglePinnedModule,
  updateAdvancedPreset,
} from "./hiddenModules";
import { panels } from "./manifest";
import { loadLutFolder, storeLutFolder } from "./lutFolder";
import { commands } from "./commands";

const TOOLS = moduleTools().filter((group) => group.panel !== "Masks");
// Advanced mode's groups, as Adjustments shows them
const ADVANCED_GROUPS = [...panels.filter((p) => !p.hidden).map((p) => ({ id: p.id, title: p.advancedTitle ?? p.title })),
                         { id: "technical", title: t("modules.technical") }];

export type ModulePrefsFold = "global" | "masks" | "advanced";

const CUSTOM_PRESET_VALUE = "__custom__";

function initialOpenFolds(focusMode: boolean, initialFold?: ModulePrefsFold): Set<string> {
  if (focusMode) return new Set([initialFold ?? "global"]);
  return new Set(initialFold ? ["global", "masks", initialFold] : ["global", "masks"]);
}

function presetLabel(preset: AdvancedModulePreset): string {
  if (preset.id === BUILTIN_PRESET_ALL) return t("modules.presets.all");
  if (preset.id === BUILTIN_PRESET_ESSENTIALS) return t("modules.presets.essentials");
  return preset.name;
}

export function ModulePrefs({ focusMode, initialFold }: { focusMode: boolean; initialFold?: ModulePrefsFold }) {
  const [open, setOpen] = useState(() => initialOpenFolds(focusMode, initialFold));
  useEffect(() => {
    if (!initialFold) return;
    setOpen((old) => {
      if (focusMode) return old.size === 1 && old.has(initialFold) ? old : new Set([initialFold]);
      if (old.has(initialFold)) return old;
      const next = new Set(old);
      next.add(initialFold);
      return next;
    });
  }, [initialFold]);
  const toggle = (id: string, alt: boolean) => setOpen((old) => {
    const solo = focusMode ? !alt && !old.has(id) : alt;
    if (solo) return new Set(old.has(id) && old.size === 1 ? [] : [id]);
    const next = new Set(old);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const globalOpen = open.has("global");
  const masksOpen = open.has("masks");
  const advancedOpen = open.has("advanced");
  const [hidden, setHidden] = useState(() => new Set(loadHiddenModules()));
  const [pinned, setPinned] = useState(() => new Set(loadPinnedModules()));
  const [presets, setPresets] = useState(() => loadAdvancedPresets(LAYOUTS));
  const [activePresetId, setActivePresetId] = useState(() => loadActiveAdvancedPresetId());
  const [presetForm, setPresetForm] = useState<null | { mode: "save" } | { mode: "rename"; id: string }>(null);
  const [presetName, setPresetName] = useState("");
  const [find, setFind] = useState("");
  useEffect(() => {
    const sync = () => {
      setHidden(new Set(loadHiddenModules()));
      setPinned(new Set(loadPinnedModules()));
      setPresets(loadAdvancedPresets(LAYOUTS));
      setActivePresetId(loadActiveAdvancedPresetId());
    };
    sync();
    return subscribeModuleVisibility(sync);
  }, []);
  const setHiddenKeys = (keys: Iterable<string>) => {
    storeHiddenModules(keys);
  };
  const setGroup = (group: string, hide: boolean) => {
    const next = new Set(hidden);
    for (const l of groupLayouts(group)) { const k = hiddenKey(group, l.op); if (hide) next.add(k); else next.delete(k); }
    setHiddenKeys(next);
  };
  const activePreset = activePresetId ? presets.find((p) => p.id === activePresetId) ?? null : null;
  const activeModified = activePreset ? isPresetModified(activePreset, hidden, pinned) : false;
  const fallbackPreset = !activePreset ? presets.find((p) => !isPresetModified(p, hidden, pinned)) ?? null : null;
  const currentPreset = activePreset ? (activeModified ? null : activePreset) : fallbackPreset;
  const selectValue = currentPreset ? currentPreset.id : CUSTOM_PRESET_VALUE;
  const activeUserPreset = activePreset && !activePreset.builtin ? activePreset : null;
  const userPresets = presets.filter((p) => !p.builtin);
  const openSaveForm = () => { setPresetName(""); setPresetForm({ mode: "save" }); };
  const openRenameForm = () => {
    if (!activeUserPreset) return;
    setPresetName(activeUserPreset.name);
    setPresetForm({ mode: "rename", id: activeUserPreset.id });
  };
  const cancelPresetForm = () => { setPresetForm(null); setPresetName(""); };
  const submitPresetForm = () => {
    if (!presetForm) return;
    const trimmed = presetName.trim();
    if (!trimmed) return;
    if (presetForm.mode === "save") saveAdvancedPreset(trimmed, hidden, pinned);
    else renameAdvancedPreset(presetForm.id, trimmed);
    setPresetForm(null);
    setPresetName("");
  };
  const needle = find.trim().toLowerCase();
  const [lutFolder, setLutFolder] = useState(loadLutFolder);
  const chooseLutFolder = (v: string) => { setLutFolder(v); storeLutFolder(v); };
  const browseLutFolder = () => { commands.pickFolder(lutFolder).then((f) => { if (f) chooseLutFolder(f); }).catch(() => {}); };
  const [mode, setMode] = useState(loadModuleMode);
  // bumped on a pick, so the menus read their stored values again
  const [, setPicked] = useState(0);
  const chooseMode = (v: ModuleMode) => { setMode(v); storeModuleMode(v); };
  const menu = (choice: ModuleChoice, scope: "global" | "masks") => {
    const label = `${scope === "global" ? t("modules.global") : t("modules.masks")} ${fieldText(choice.label)}`;
    const selected = loadModuleChoice(choice.id, scope);
    if (mode === "default") {
      const name = choice.options.find((o) => o.value === selected)?.name ?? "";
      return <span className="pref-value" aria-label={label} title={name}>{name}</span>;
    }
    return (
      <select className="field" aria-label={label} value={selected}
              onChange={(e) => { storeModuleChoice(choice.id, Number(e.target.value), scope); setPicked((n) => n + 1); }}>
        {choice.options.map((o) => (
          <option key={o.value} value={o.value}>{fieldText(o.name)}{o.preferred ? ` ${t("modules.default")}` : ""}</option>
        ))}
      </select>
    );
  };
  return (
    <>
      <p className="prefs-lead">{t("modules.lead")}</p>
      <PrefCard title={t("modules.title")}>
        <PrefRow id="Modules" label={t("modules.title")}
                 summary={mode === "default" ? t("modules.row.summary.default") : t("modules.row.summary.custom")}
                 hint={mode === "default" ? t("modules.row.hint.default") : t("modules.row.hint.custom")}>
          <SegmentedControl
            size="small"
            label={t("modules.title")}
            value={mode}
            onChange={chooseMode}
            options={[
              { value: "default", label: t("modules.mode.default") },
              { value: "custom", label: t("modules.mode.custom") },
            ]}
          />
        </PrefRow>
      </PrefCard>
      <button className="module-prefs-fold" aria-expanded={globalOpen} aria-controls="module-prefs-global"
              onClick={(e) => toggle("global", e.altKey)}>
        {t("modules.global")} <Chevron open={globalOpen} />
      </button>
      <Collapse open={globalOpen}>
        <div id="module-prefs-global">
        {TOOLS.map(({ panel, tools }) => (
          <PrefCard key={panel} title={fieldText(panel)}>
            {tools.map((tool) => (
              <PrefRow key={tool.title} id={tool.title} label={fieldText(tool.title)}>
                {tool.choice ? (
                  menu(tool.choice, "global")
                ) : <span className="pref-value" title={tool.modules.map(fieldText).join(", ")}>{tool.modules.map(fieldText).join(", ")}</span>}
              </PrefRow>
            ))}
          </PrefCard>
        ))}
        </div>
      </Collapse>
      <button className="module-prefs-fold" aria-expanded={masksOpen} aria-controls="module-prefs-masks"
              onClick={(e) => toggle("masks", e.altKey)}>
        {t("modules.masks")} <Chevron open={masksOpen} />
      </button>
      <Collapse open={masksOpen}>
        <div id="module-prefs-masks">
          <PrefCard title={t("modules.maskcard")}>
            {MASK_MODULE_CHOICES.map((c) => (
              <PrefRow key={c.id} id={c.label} label={fieldText(c.label)}>{menu(c, "masks")}</PrefRow>
            ))}
            <PrefRow label={t("fields.maskModule.whiteBalance")}><span className="pref-value">{t("fields.darktable.colorCalibration")}</span></PrefRow>
            <PrefRow label={t("fields.maskModule.exposureBlacks")}><span className="pref-value">{t("fields.darktable.exposure")}</span></PrefRow>
            <PrefRow label={t("fields.maskModule.whitesHueSaturation")}><span className="pref-value">{t("fields.darktable.colorBalanceRgb")}</span></PrefRow>
            <PrefRow label={t("fields.maskModule.hsl")}><span className="pref-value">{t("fields.darktable.colorEqualizer")}</span></PrefRow>
            <PrefRow label={t("fields.maskModule.colorGrading")}><span className="pref-value">{t("fields.darktable.colorBalanceRgb")}</span></PrefRow>
            <PrefRow label={t("fields.maskModule.dehaze")}><span className="pref-value">{t("fields.darktable.hazeRemoval")}</span></PrefRow>
            <PrefRow label={t("fields.maskModule.noise")}><span className="pref-value">{t("fields.darktable.denoiseProfiled")}</span></PrefRow>
          </PrefCard>
        </div>
      </Collapse>
      <button className="module-prefs-fold" aria-expanded={advancedOpen} aria-controls="module-prefs-advanced"
              onClick={(e) => toggle("advanced", e.altKey)}>
        {t("modules.advanced")} <Chevron open={advancedOpen} />
      </button>
      <Collapse open={advancedOpen}>
        <div id="module-prefs-advanced">
          <p className="prefs-lead">{t("modules.advanced.lead")}</p>
          <PrefCard title={t("modules.lut.card")}>
            <PrefRow id="LUT folder" label={t("modules.lut.row")} summary={t("modules.lut.summary")}
                     hint={t("modules.lut.hint")}>
              <div className="module-prefs-tools">
                <input className="field" placeholder={t("modules.lut.home")} aria-label={t("modules.lut.card")} spellCheck={false}
                       value={lutFolder} onChange={(e) => chooseLutFolder(e.target.value)} />
                <button className="btn small" onClick={browseLutFolder}>{t("prefs.choose")}</button>
              </div>
            </PrefRow>
          </PrefCard>
          <PrefCard title={t("modules.presets.card")}>
            <PrefRow id="AdvancedPreset" label={t("modules.presets.row")} summary={t("modules.presets.summary")}>
              <div className="module-prefs-preset-controls">
                <select className="field" aria-label={t("modules.presets.row")} value={selectValue}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === CUSTOM_PRESET_VALUE) return;
                          setPresetForm(null);
                          applyAdvancedPreset(val, LAYOUTS);
                        }}>
                  {selectValue === CUSTOM_PRESET_VALUE && (
                    <option value={CUSTOM_PRESET_VALUE}>
                      {activePreset ? t("modules.presets.modified", { name: presetLabel(activePreset) }) : t("modules.presets.custom")}
                    </option>
                  )}
                  <option value={BUILTIN_PRESET_ALL}>{t("modules.presets.all")}</option>
                  <option value={BUILTIN_PRESET_ESSENTIALS}>{t("modules.presets.essentials")}</option>
                  {userPresets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <div className="module-prefs-preset-actions">
                  <button type="button" className="btn small" onClick={openSaveForm}>{t("modules.presets.save")}</button>
                  {activeUserPreset && activeModified && (
                    <button type="button" className="btn small"
                            onClick={() => updateAdvancedPreset(activeUserPreset.id, hidden, pinned)}>
                      {t("modules.presets.update")}
                    </button>
                  )}
                  {activeUserPreset && (
                    <button type="button" className="btn small" onClick={openRenameForm}>
                      {t("modules.presets.rename")}
                    </button>
                  )}
                  {activeUserPreset && (
                    <button type="button" className="btn small"
                            onClick={() => { setPresetForm(null); deleteAdvancedPreset(activeUserPreset.id); }}>
                      {t("modules.presets.delete")}
                    </button>
                  )}
                </div>
                {presetForm && (
                  <div className="module-prefs-preset-form">
                    <input type="text" className="field" autoFocus value={presetName}
                           placeholder={t("modules.presets.namePlaceholder")}
                           aria-label={t("modules.presets.namePlaceholder")}
                           onChange={(e) => setPresetName(e.target.value)}
                           onKeyDown={(e) => {
                             if (e.key === "Enter") { e.preventDefault(); submitPresetForm(); }
                             else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelPresetForm(); }
                           }} />
                    <button type="button" className="btn small" disabled={!presetName.trim()} onClick={submitPresetForm}>
                      {t("modules.presets.confirmSave")}
                    </button>
                    <button type="button" className="btn small" onClick={cancelPresetForm}>
                      {t("modules.presets.cancel")}
                    </button>
                  </div>
                )}
              </div>
            </PrefRow>
          </PrefCard>
          <div className="module-prefs-tools">
            <input type="search" className="field" placeholder={t("modules.filter")} aria-label={t("modules.filter")} spellCheck={false}
                   value={find} onChange={(e) => setFind(e.target.value)} />
            <button className="btn small" onClick={() => { setPresetForm(null); applyAdvancedPreset(BUILTIN_PRESET_ESSENTIALS, LAYOUTS); }}
                    title={t("modules.essentials.title")}>{t("modules.essentials")}</button>
          </div>
          {ADVANCED_GROUPS.map(({ id, title }) => {
            const rows = groupLayouts(id).filter((l) => !needle || l.title.toLowerCase().includes(needle));
            if (!rows.length) return null;
            return (
              <PrefCard key={id} title={title}>
                <PrefRow id="Modules" label={t("modules.title")} summary={t("modules.shown", { shown: rows.filter((l) => !hidden.has(hiddenKey(id, l.op))).length, total: rows.length })}>
                  <div className="module-prefs-bulk">
                    <button className="btn small" onClick={() => setGroup(id, false)}>{t("modules.showall")}</button>
                    <button className="btn small" onClick={() => setGroup(id, true)}>{t("modules.hideall")}</button>
                  </div>
                </PrefRow>
                {rows.map((l) => {
                  const k = hiddenKey(id, l.op);
                  const isRowPinned = pinned.has(k);
                  return (
                    <PrefRow key={l.op} label={l.title}>
                      <div className="module-pref-controls">
                        {!l.instance && (
                          <button type="button"
                                  className={`module-pref-pin${isRowPinned ? " active" : ""}`}
                                  aria-pressed={isRowPinned}
                                  aria-label={isRowPinned ? t("modules.unpin") : t("modules.pin")}
                                  title={isRowPinned ? t("modules.unpin") : t("modules.pin")}
                                  onClick={() => togglePinnedModule(id, l.op)}>
                            <Pin size={13} strokeWidth={1.8} />
                          </button>
                        )}
                        <PrefSwitch checked={!hidden.has(k)}
                                    onChange={(on) => {
                                      const next = new Set(hidden);
                                      if (on) next.delete(k);
                                      else next.add(k);
                                      setHiddenKeys(next);
                                    }} />
                      </div>
                    </PrefRow>
                  );
                })}
              </PrefCard>
            );
          })}
        </div>
      </Collapse>
    </>
  );
}
