// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences' Plugins tab: the applications a photo can be handed to with
// right-click > Edit In, one card each, and adding another
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { t } from "./i18n";
import { heliconModes, heliconStrategy, photoCraftModes, photoCraftStrategy, offeredModes, offeredPureRawModes } from "./editInChoice";
import { appName, choosePluginApp, findApps, KINDS, kindOf, newPlugin, setPluginApp, storePlugins,
         type PluginConfig, type PluginKind } from "./plugins";

const macroActions = [
  ["ask", "plugins.defaultAction.ask"],
  ["raw", "plugins.helicon.mode.raw"],
  ["tiff", "plugins.helicon.mode.tiff"],
] as const;
const macroLooks = [
  ["natural", "plugins.look.natural"],
  ["enhanced", "plugins.look.enhanced"],
  ["", "plugins.look.default"],
] as const;
const tiffDestinations = [
  ["beside", "plugins.helicon.beside"],
  ["temp", "plugins.helicon.temp"],
] as const;

function PluginSegments<Value extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly (readonly [Value, string])[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  return (
    <div className="segmented stacker-segments" role="group" aria-label={label}>
      {options.map(([choice, key]) =>
        <button key={choice} type="button" className={choice === value ? "active" : undefined}
          aria-pressed={choice === value} onClick={() => onChange(choice)}>{t(key)}</button>)}
    </div>
  );
}

type ModeOption = { value: string; label: string };

function capableModes(p: PluginConfig): readonly ModeOption[] {
  if (p.kind === "photocraft") return photoCraftModes;
  if (p.kind === "dxo-pureraw") return offeredPureRawModes(p.rawCopy);
  return heliconModes.filter(value => value !== "auto-dng" || (p.kind === "helicon-focus" && p.autoDng !== false))
    .map(value => ({ value, label: `plugins.helicon.mode.${value}` }));
}

function defaultAction(p: PluginConfig) {
  return p.defaultAction || (p.kind === "macro-studio" ? "raw" : p.kind === "dxo-pureraw" ? "original" : "ask");
}

function isCustomized(p: PluginConfig, kind: PluginKind) {
  const preset = newPlugin(kind, p.app);
  return p.name !== preset.name || defaultAction(p) !== defaultAction(preset) || !!p.hiddenModes?.length
    || (kind.handoff === "helicon" && (p.autoDng === false || p.tiffWhere === "beside"))
    || (kind.handoff === "macrostudio" && p.look !== preset.look)
    || (kind.handoff === "pureraw" && (p.rawCopy === false || !!p.outputDir
      || kind.onReturn.some(({ id }) => !!p.onReturn[id] !== preset.onReturn[id])));
}

function OfferedModes({ modes, offered, onChange }: {
  modes: readonly ModeOption[];
  offered: readonly ModeOption[];
  onChange: (value: string, checked: boolean) => void;
}) {
  return (
    <details className="pref-reveal">
      <summary>{t("plugins.modes.summary")}
        <svg className="pref-reveal-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
      </summary>
      <div className="plugin-modes">
        {modes.map(({ value, label }) => {
          const checked = offered.some(mode => mode.value === value);
          const last = checked && offered.length === 1;
          return (
            <label key={value}>{t(label)}
              <PrefSwitch checked={checked} disabled={last} title={last ? t("plugins.modes.last") : undefined}
                aria-label={t("plugins.modes.offer", { mode: t(label) })}
                onChange={on => onChange(value, on)} />
            </label>
          );
        })}
        <span className="pref-hint">{t("plugins.modes.hint")}</span>
      </div>
    </details>
  );
}

export function PluginPrefs({ plugins, onPlugins }: {
  plugins: PluginConfig[];
  onPlugins: (list: PluginConfig[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [findingApp, setFindingApp] = useState(false);
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  const photoCraftKind = kindOf("photocraft")!;
  const photoCraft = plugins.find((plugin) => plugin.kind === photoCraftKind.id);
  const helicon = kindOf("helicon-focus");
  const addable = KINDS.filter((kind) => kind.handoff === "pureraw" || kind.handoff === "macrostudio");
  const update = (id: string, patch: Partial<PluginConfig>) => {
    setNotice(undefined);
    onPlugins(plugins.map(p => p.id === id ? { ...p, ...patch } : p));
  };
  const updateModes = (p: PluginConfig, patch: Partial<PluginConfig>) => {
    const next = { ...p, ...patch };
    const saved = defaultAction(p);
    const previous = offeredModes(capableModes(p), p.hiddenModes, mode => mode.value);
    const offered = offeredModes(capableModes(next), next.hiddenModes, mode => mode.value);
    const lostDefault = !offered.some(mode => mode.value === saved) && previous.find(mode => mode.value === saved);
    update(p.id, { ...patch, defaultAction: lostDefault ? "ask" : p.defaultAction });
    if (lostDefault) setNotice({ id: p.id, text: t("plugins.modes.resetDefault", { mode: t(lostDefault.label) }) });
  };
  const modeDisclosure = (p: PluginConfig) => {
    const modes = capableModes(p);
    const offered = offeredModes(modes, p.hiddenModes, mode => mode.value);
    return <OfferedModes modes={modes} offered={offered} onChange={(value, checked) => {
      if (!checked && offered.length === 1) return;
      const hiddenModes = p.hiddenModes?.filter(mode => mode !== value) ?? [];
      if (!checked) hiddenModes.push(value);
      updateModes(p, { hiddenModes });
    }} />;
  };
  const presetBadges = (p: PluginConfig, kind: PluginKind, strategy: string) => <>
    <span className="plugin-pill preset">{t("plugins.preset.name", { name: t(`plugins.kind.${kind.id}`) })}</span>
    <span className="plugin-pill strategy">{t(strategy)}</span>
    {isCustomized(p, kind) && <>
      <span className="plugin-pill">{t("plugins.preset.customized")}</span>
      <button className="plugin-reset" type="button" onClick={e => {
        e.currentTarget.closest("section")?.querySelector("summary")?.focus();
        setNotice(undefined);
        onPlugins(plugins.map(row => row.id === p.id ? { ...newPlugin(kind, p.app), id: p.id } : row));
      }}>{t("plugins.preset.reset")}</button>
    </>}
  </>;
  const add = async (kind: PluginKind) => {
    setAdding(false);
    setFindingApp(true);
    const plugin = newPlugin(kind, "");
    try {
      const [app] = await findApps(kind);
      const saved = await storePlugins([...plugins, plugin]);
      if (saved) onPlugins((app && await setPluginApp(plugin.id, app)) || saved);
    } finally {
      setFindingApp(false);
    }
  };
  const chooseApp = async (id: string) => {
    const set = await choosePluginApp(id);
    if (set) onPlugins(set);
  };
  const chooseDir = async (id: string) => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") update(id, { outputDir: dir });
  };

  const photoCraftOffered = photoCraft && offeredModes(photoCraftModes, photoCraft.hiddenModes, mode => mode.value);
  const photoCraftDefault = photoCraftOffered?.find(({ value }) => value === photoCraft?.defaultAction);
  return (
    <div inert={findingApp}>
      <p className="prefs-lead">{t("plugins.lead")}</p>
      <PrefCard title={t("plugins.kind.photocraft")} card="photocraft"
        badges={photoCraft && presetBadges(photoCraft, photoCraftKind, "plugins.strategy.raster")}>
        {photoCraft && notice?.id === photoCraft.id && <p className="plugin-mode-notice" role="status">{notice.text}</p>}
        <PrefRow label={t("plugins.row.strategy")} hint={t("plugins.kind.photocraft.note")}>
          <span className="pref-value">{t("plugins.strategy.raster")}</span>
        </PrefRow>
        {photoCraft && <>
          <PrefRow id="Application" label={t("plugins.row.app")}
                   hint={photoCraft.app || t("plugins.notfound", { name: t("plugins.kind.photocraft") })}>
            <div className="pref-inline">
              <span className="pref-value">{photoCraft.app ? appName(photoCraft.app) : t("plugins.none")}</span>
              <button className="btn small" onClick={() => void chooseApp(photoCraft.id)}>{t("prefs.choose")}</button>
            </div>
          </PrefRow>
          <PrefRow label={t("plugins.row.defaultAction")} hint={[
            photoCraftDefault ? t("plugins.stacker.defaultRun", { name: photoCraft.name, mode: t(photoCraftDefault.label) })
              : t("plugins.stacker.defaultAsk", { name: photoCraft.name }),
            !isCustomized(photoCraft, photoCraftKind) && t("plugins.photocraft.defaultPreset"),
          ].filter(Boolean).join(" ")}>
            <select aria-label={t("plugins.stacker.defaultLabel", { name: photoCraft.name })}
                    value={photoCraftDefault?.value ?? ""}
                    onChange={(e) => update(photoCraft.id, {
                      strategy: photoCraftStrategy, defaultAction: e.target.value || undefined,
                    })}>
              <option value="">{t("plugins.defaultAction.ask")}</option>
              {photoCraftOffered?.map(({ value, label }) => <option key={value} value={value}>{t(label)}</option>)}
            </select>
          </PrefRow>
          <PrefRow label={t("plugins.stacker.fallbackLabel")}>
            <span className="stacker-fallback">{t("plugins.stacker.fallback")} {t("plugins.photocraft.psbFallback")}</span>
          </PrefRow>
          {modeDisclosure(photoCraft)}
        </>}
        <PrefRow label="">
          {photoCraft
            ? <button className="btn small danger" onClick={() => onPlugins(plugins.filter((p) => p.kind !== photoCraftKind.id))}>
                {t("plugins.remove")}</button>
            : <button className="btn small" onClick={() => void add(photoCraftKind)}>{t("plugins.enable")}</button>}
        </PrefRow>
      </PrefCard>
      {helicon && !plugins.some(p => p.kind === helicon.id) && (
        <PrefCard title={t("plugins.kind.helicon-focus")}>
          <PrefRow label="">
            <button className="btn small" onClick={() => void add(helicon)}>{t("plugins.enable")}</button>
          </PrefRow>
        </PrefCard>
      )}
      {plugins.filter((p) => p.kind !== photoCraftKind.id).map((p) => {
        const kind = kindOf(p.kind)!;
        const kindLabel = t(`plugins.kind.${kind.id}`);
        const helicon = kind.handoff === "helicon";
        const macro = kind.handoff === "macrostudio";
        const pureRaw = kind.handoff === "pureraw";
        const stacker = helicon || macro;
        const name = p.name.trim() ? p.name : kindLabel;
        const offered = offeredModes(capableModes(p), p.hiddenModes, mode => mode.value);
        const legacyAutoDng = helicon && p.autoDng === false && p.defaultAction === "auto-dng"
          && !p.hiddenModes?.includes("auto-dng");
        const heliconOptions = legacyAutoDng ? [...offered, { value: "auto-dng", label: "plugins.helicon.mode.auto-dng" }] : offered;
        const saved = heliconOptions.find(({ value }) => value === defaultAction(p));
        const macroOptions = macroActions.filter(([value]) => value === "ask" || offered.some(mode => mode.value === value));
        const macroAction = macroOptions.find(([value]) => value === defaultAction(p)) ?? macroActions[0];
        const rawActions = [
          ["ask", "plugins.defaultAction.ask"],
          ...offered.map(({ value, label }) => [value, label] as const),
        ] as const;
        const rawAction = rawActions.find(([value]) => value === defaultAction(p)) ?? rawActions[0];
        const customized = isCustomized(p, kind);
        return (
          <PrefCard key={p.id} title={macro || pureRaw ? name : kindLabel} card={kind.id}
            badges={presetBadges(p, kind, pureRaw ? "plugins.strategy.raw" : "plugins.strategy.stacker")}>
            {notice?.id === p.id && <p className="plugin-mode-notice" role="status">{notice.text}</p>}
            {!helicon && <PrefRow id="Name" label={t("plugins.row.name")} hint={t("plugins.row.name.hint")}>
              <input className="field" type="text" value={p.name} spellCheck={false}
                     aria-label={macro || pureRaw ? t("plugins.nameLabel", { name }) : t("plugins.row.name")}
                     onChange={(e) => update(p.id, { name: e.target.value })}
                     onBlur={() => { if (!p.name.trim()) update(p.id, { name: kind.label }); }} />
            </PrefRow>}
            <PrefRow id="Application" label={t("plugins.row.app")} hint={p.app ? p.app : t("plugins.notfound", { name: kindLabel })}>
              <div className="pref-inline">
                <span className="pref-value">{p.app ? appName(p.app) : t("plugins.none")}</span>
                <button className="btn small" type="button" onClick={() => void chooseApp(p.id)}>{t("prefs.choose")}</button>
              </div>
            </PrefRow>
            {pureRaw && (
              <PrefRow label={t("plugins.row.strategy")} hint={t("plugins.pureraw.strategyHint")}>
                <span className="pref-value">{t("plugins.strategy.raw")}</span>
              </PrefRow>
            )}
            {stacker && (
              <PrefRow label={t("plugins.row.strategy")} hint={t(macro ? "plugins.macro.strategyHint" : "plugins.helicon.strategyHint")}>
                <span className="pref-value">{t("plugins.strategy.stacker")}</span>
              </PrefRow>
            )}
            {helicon && <>
              <PrefRow label={t("plugins.helicon.autoDng")} hint={t("plugins.helicon.autoDngHint")}>
                <PrefSwitch checked={p.autoDng !== false} aria-label={t("plugins.helicon.autoDng")}
                  onChange={autoDng => updateModes(p, { strategy: heliconStrategy, autoDng })} />
              </PrefRow>
              <PrefRow label={t("plugins.helicon.tiffWhere")} hint={t(p.tiffWhere === "beside"
                ? "plugins.helicon.besideHint" : "plugins.helicon.tempHint")}>
                <PluginSegments label={t("plugins.helicon.tiffWhere")} options={tiffDestinations}
                  value={p.tiffWhere ?? "temp"} onChange={tiffWhere => update(p.id, { strategy: heliconStrategy, tiffWhere })} />
              </PrefRow>
              <PrefRow label={t("plugins.row.defaultAction")} hint={[
                legacyAutoDng ? t("dialogs.editIn.helicon.autoDngOff")
                  : saved ? t("plugins.stacker.defaultRun", { name: kindLabel, mode: t(saved.label) })
                  : t("plugins.stacker.defaultAsk", { name: kindLabel }),
                !customized && t("plugins.helicon.defaultPreset"),
              ].filter(Boolean).join(" ")}>
                <select aria-label={t("plugins.stacker.defaultLabel", { name: kindLabel })}
                  value={saved?.value ?? "ask"} onChange={e => update(p.id, {
                    strategy: heliconStrategy, defaultAction: e.target.value,
                  })}>
                  <option value="ask">{t("plugins.defaultAction.ask")}</option>
                  {heliconOptions.map(({ value, label }) => <option key={value} value={value} disabled={legacyAutoDng && value === "auto-dng"}>{t(label)}</option>)}
                </select>
              </PrefRow>
            </>}
            {macro && <>
              <PrefRow id="Look" label={t("plugins.row.look")} hint={t("plugins.row.look.hint")}>
                <PluginSegments label={t("plugins.row.look")} options={macroLooks} value={p.look ?? ""}
                  onChange={look => update(p.id, { look })} />
              </PrefRow>
              <PrefRow label={t("plugins.row.defaultAction")} hint={[
                macroAction[0] === "ask" ? t("plugins.stacker.defaultAsk", { name })
                  : t("plugins.stacker.defaultRun", { name, mode: t(macroAction[1]) }),
                !customized && t("plugins.macro.defaultMigration"),
              ].filter(Boolean).join(" ")}>
                <PluginSegments label={t("plugins.stacker.defaultLabel", { name })} options={macroOptions}
                  value={macroAction[0]} onChange={defaultAction => update(p.id, { defaultAction })} />
              </PrefRow>
            </>}
            {pureRaw && <>
              <PrefRow label={t("plugins.pureraw.offerCopy")} hint={t("plugins.pureraw.offerCopyHint")}>
                <PrefSwitch checked={p.rawCopy !== false} aria-label={t("plugins.pureraw.offerCopy")}
                  onChange={rawCopy => updateModes(p, { rawCopy })} />
              </PrefRow>
              <PrefRow id="Results folder" label={t("plugins.row.results")}
                hint={t(p.outputDir ? "plugins.pureraw.resultsSet" : "plugins.pureraw.resultsEmpty")}>
                <div className="pref-inline">
                  <input className="field" type="text" placeholder={t("plugins.usual")} value={p.outputDir} spellCheck={false}
                    aria-label={t("plugins.row.results")} onChange={e => update(p.id, { outputDir: e.target.value })} />
                  <button className="btn small" type="button" onClick={() => void chooseDir(p.id)}>{t("prefs.choose")}</button>
                </div>
              </PrefRow>
              {kind.onReturn.map(({ id }) => {
                const label = t(`plugins.kind.${kind.id}.return.${id}.label`);
                return (
                  <PrefRow key={id} label={label} hint={t(`plugins.kind.${kind.id}.return.${id}.hint`)}>
                    <PrefSwitch checked={!!p.onReturn[id]} aria-label={label}
                      onChange={on => update(p.id, { onReturn: { ...p.onReturn, [id]: on } })} />
                  </PrefRow>
                );
              })}
              <PrefRow label={t("plugins.row.defaultAction")} hint={[
                rawAction[0] === "ask" ? t("plugins.stacker.defaultAsk", { name })
                  : t("plugins.stacker.defaultRun", { name, mode: t(rawAction[1]) }),
                !customized && t("plugins.pureraw.defaultPreset"),
              ].filter(Boolean).join(" ")}>
                <PluginSegments label={t("plugins.stacker.defaultLabel", { name })} options={rawActions}
                  value={rawAction[0]} onChange={defaultAction => update(p.id, { defaultAction })} />
              </PrefRow>
            </>}
            {(stacker || pureRaw) && (
              <PrefRow label={t("plugins.stacker.fallbackLabel")}>
                <span className="stacker-fallback">{t("plugins.stacker.fallback")}</span>
              </PrefRow>
            )}
            {modeDisclosure(p)}
            <PrefRow label="">
              <button className="btn small danger" type="button" onClick={() => onPlugins(plugins.filter((q) => q.id !== p.id))}>
                {t("plugins.remove")}</button>
            </PrefRow>
          </PrefCard>
        );
      })}
      {!plugins.length && <p className="prefs-lead">{t("plugins.empty")}</p>}
      <div className="plugin-add">
        <button className="btn small" onClick={() => setAdding(!adding)}>{t("plugins.add")} {adding ? "▴" : "▾"}</button>
        {adding && (
          <div className="context-menu plugin-kinds">
            {addable.map((k) => <button key={k.id} onClick={() => void add(k)}>{t(`plugins.kind.${k.id}`)}</button>)}
          </div>
        )}
      </div>
    </div>
  );
}
