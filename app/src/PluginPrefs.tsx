// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences' Plugins tab: the applications a photo can be handed to with
// right-click > Edit In, one card each, and adding another
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { t } from "./i18n";
import { heliconModes, heliconStrategy, photoCraftModes, photoCraftStrategy, pureRawModes } from "./editInChoice";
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

function StackerSegments<Value extends string>({ label, options, value, onChange }: {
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

export function PluginPrefs({ plugins, onPlugins }: {
  plugins: PluginConfig[];
  onPlugins: (list: PluginConfig[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [findingApp, setFindingApp] = useState(false);
  const photoCraftKind = kindOf("photocraft")!;
  const photoCraft = plugins.find((plugin) => plugin.kind === photoCraftKind.id);
  const helicon = kindOf("helicon-focus");
  const addable = KINDS.filter((kind) => kind.handoff === "pureraw" || kind.handoff === "macrostudio");
  const update = (id: string, patch: Partial<PluginConfig>) =>
    onPlugins(plugins.map((p) => (p.id === id ? { ...p, ...patch } : p)));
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

  return (
    <div inert={findingApp}>
      <p className="prefs-lead">{t("plugins.lead")}</p>
      <PrefCard title={t("plugins.kind.photocraft")}>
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
          <PrefRow label={t("plugins.row.defaultAction")} hint={t("plugins.defaultAction.hint")}>
            <select aria-label={t("plugins.row.defaultAction")}
                    value={photoCraftModes.find(({ value }) => value === photoCraft.defaultAction)?.value ?? ""}
                    onChange={(e) => update(photoCraft.id, {
                      strategy: photoCraftStrategy, defaultAction: e.target.value || undefined,
                    })}>
              <option value="">{t("plugins.defaultAction.ask")}</option>
              {photoCraftModes.map(({ value, label }) => <option key={value} value={value}>{t(label)}</option>)}
            </select>
          </PrefRow>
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
        const stacker = helicon || macro;
        const name = p.name.trim() ? p.name : kindLabel;
        const saved = heliconModes.find(mode => mode === p.defaultAction);
        const macroAction = macroActions.find(([value]) => value === (p.defaultAction ?? "raw")) ?? macroActions[0];
        return (
          <PrefCard key={p.id} title={macro ? name : kindLabel} card={stacker ? kind.id : undefined}>
            {!helicon && <PrefRow id="Name" label={t("plugins.row.name")} hint={t("plugins.row.name.hint")}>
              <input className="field" type="text" value={p.name} spellCheck={false}
                     aria-label={macro ? t("plugins.macro.nameLabel", { name }) : t("plugins.row.name")}
                     onChange={(e) => update(p.id, { name: e.target.value })}
                     onBlur={() => { if (!p.name.trim()) update(p.id, { name: kind.label }); }} />
            </PrefRow>}
            <PrefRow id="Application" label={t("plugins.row.app")} hint={p.app ? p.app : t("plugins.notfound", { name: kindLabel })}>
              <div className="pref-inline">
                <span className="pref-value">{p.app ? appName(p.app) : t("plugins.none")}</span>
                <button className="btn small" type="button" onClick={() => void chooseApp(p.id)}>{t("prefs.choose")}</button>
              </div>
            </PrefRow>
            {stacker && (
              <PrefRow label={t("plugins.row.strategy")} hint={t(macro ? "plugins.macro.strategyHint" : "plugins.helicon.strategyHint")}>
                <span className="pref-value">{t("plugins.strategy.stacker")}</span>
              </PrefRow>
            )}
            {helicon && <>
              <PrefRow label={t("plugins.helicon.autoDng")} hint={t("plugins.helicon.autoDngHint")}>
                <PrefSwitch checked={p.autoDng !== false} aria-label={t("plugins.helicon.autoDng")}
                  onChange={autoDng => update(p.id, { strategy: heliconStrategy, autoDng })} />
              </PrefRow>
              <PrefRow label={t("plugins.helicon.tiffWhere")} hint={t(p.tiffWhere === "beside"
                ? "plugins.helicon.besideHint" : "plugins.helicon.tempHint")}>
                <StackerSegments label={t("plugins.helicon.tiffWhere")} options={tiffDestinations}
                  value={p.tiffWhere ?? "temp"} onChange={tiffWhere => update(p.id, { strategy: heliconStrategy, tiffWhere })} />
              </PrefRow>
              <PrefRow label={t("plugins.row.defaultAction")} hint={saved
                ? t("plugins.stacker.defaultRun", { name: kindLabel, mode: t(`plugins.helicon.mode.${saved}`) }) : t("plugins.stacker.defaultAsk", { name: kindLabel })}>
                <select aria-label={t("plugins.stacker.defaultLabel", { name: kindLabel })}
                  value={saved ?? "ask"} onChange={e => update(p.id, {
                    strategy: heliconStrategy, defaultAction: e.target.value,
                  })}>
                  <option value="ask">{t("plugins.defaultAction.ask")}</option>
                  {heliconModes.filter(value => value !== "auto-dng" || p.autoDng !== false || saved === value)
                    .map(value => <option key={value} value={value}>{t(`plugins.helicon.mode.${value}`)}</option>)}
                </select>
              </PrefRow>
            </>}
            {macro && <>
              <PrefRow id="Look" label={t("plugins.row.look")} hint={t("plugins.row.look.hint")}>
                <StackerSegments label={t("plugins.row.look")} options={macroLooks} value={p.look ?? ""}
                  onChange={look => update(p.id, { look })} />
              </PrefRow>
              <PrefRow label={t("plugins.row.defaultAction")} hint={[
                macroAction[0] === "ask" ? t("plugins.stacker.defaultAsk", { name })
                  : t("plugins.stacker.defaultRun", { name, mode: t(macroAction[1]) }),
                p.name === kind.label && p.look === "natural" && macroAction[0] === "raw"
                  ? t("plugins.macro.defaultMigration") : "",
              ].filter(Boolean).join(" ")}>
                <StackerSegments label={t("plugins.stacker.defaultLabel", { name })} options={macroActions}
                  value={macroAction[0]} onChange={defaultAction => update(p.id, { defaultAction })} />
              </PrefRow>
            </>}
            {stacker && (
              <PrefRow label={t("plugins.stacker.fallbackLabel")}>
                <span className="stacker-fallback">{t("plugins.stacker.fallback")}</span>
              </PrefRow>
            )}
            {kind.handoff === "pureraw" && <PrefRow id="Results folder" label={t("plugins.row.results")} summary={t("plugins.row.results.summary")}
                     hint={t("plugins.results.hint", { app: appName(p.app || kind.label), list: kind.subfolders
                       .map((s) => (s ? t("plugins.results.sub", { name: s }) : t("plugins.results.beside"))).join(t("plugins.results.or")) })}>
              <div className="pref-inline">
                <input className="field" placeholder={t("plugins.usual")} value={p.outputDir} spellCheck={false}
                       onChange={(e) => update(p.id, { outputDir: e.target.value })} />
                <button className="btn small" onClick={() => void chooseDir(p.id)}>{t("prefs.choose")}</button>
              </div>
            </PrefRow>}
            {kind.handoff === "pureraw" && <PrefRow label={t("plugins.row.defaultAction")} hint={t("plugins.pureraw.defaultHint")}>
              <select aria-label={t("plugins.row.defaultAction")} value={p.defaultAction ?? "original"}
                onChange={e => update(p.id, { defaultAction: e.target.value })}>
                <option value="ask">{t("plugins.defaultAction.ask")}</option>
                {pureRawModes.map(({ value, label }) => <option key={value} value={value}>{t(label)}</option>)}
              </select>
            </PrefRow>}
            {kind.onReturn.map((o) => (
              <PrefRow key={o.id} label={t(`plugins.kind.${kind.id}.return.${o.id}.label`)}
                       summary={t("plugins.onreturn.summary", { hint: t(`plugins.kind.${kind.id}.return.${o.id}.hint`) })}
                       hint={t("plugins.onreturn.hint", { hint: t(`plugins.kind.${kind.id}.return.${o.id}.hint`) })}>
                <PrefSwitch checked={!!p.onReturn[o.id]}
                            onChange={(on) => update(p.id, { onReturn: { ...p.onReturn, [o.id]: on } })} />
              </PrefRow>
            ))}
            <PrefRow label="" summary={stacker ? undefined : t("plugins.pureraw")}
              hint={stacker ? undefined : t(`plugins.kind.${kind.id}.note`)}>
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
