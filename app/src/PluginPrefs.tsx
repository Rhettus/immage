// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Preferences' Plugins tab: the applications a photo can be handed to with
// right-click > Edit In, one card each, and adding another
import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { EditInChoiceDialog } from "./EditInChoiceDialog";
import { t } from "./i18n";
import { IS_MAC } from "./keys";
import { editorFormat, editorFormats, editorModes, heliconModes, heliconStrategy, photoCraftModes, photoCraftStrategy, offeredModes, offeredPureRawModes, planHeliconEdit, planPhotoCraftEdit, planPureRawEdit } from "./editInChoice";
import { appName, candidateName, choosePluginApp, customStrategies, customStrategy, discoverPluginApps, isZereneStacker, kindOf, newPlugin,
         pickPluginApp, pluginHandoff, resetCustomStrategy, suggestCustomStrategy, type CustomStrategy,
         type PluginCandidate, type PluginConfig, type PluginKind } from "./plugins";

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
const rasterDelivery = [["layers", "plugins.editor.layers"], ["each", "plugins.editor.each"]] as const;
const genericDelivery = [["each", "plugins.editor.each"], ["together", "plugins.editor.together"]] as const;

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
  if (p.kind === "custom" && pluginHandoff(p) === "photocraft") return editorModes(p);
  if (p.kind === "custom" && customStrategy(p) === "raw") return offeredPureRawModes(p.rawCopy === true);
  if (p.kind === "custom" && isZereneStacker(p.app)) return [{ value: "tiff", label: "plugins.helicon.mode.tiff" }];
  if (p.kind === "dxo-pureraw") return offeredPureRawModes(p.rawCopy);
  return heliconModes.filter(value => value !== "auto-dng" || (p.kind === "custom" ? p.autoDng === true : p.kind === "helicon-focus" && p.autoDng !== false))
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

const strategyLabel = (kind: PluginKind) => t(
  kind.handoff === "photocraft" ? "plugins.strategy.raster"
    : kind.handoff === "pureraw" ? "plugins.strategy.raw" : "plugins.strategy.stacker");

function actionLabel(plugin: PluginConfig) {
  const mode = capableModes(plugin).find(mode => mode.value === defaultAction(plugin));
  return t(mode?.label ?? "plugins.defaultAction.ask");
}

export function PluginPrefs({ plugins, onPlugins, addingPlugin, onAddPlugin }: {
  plugins: PluginConfig[];
  onPlugins: (edit: (list: PluginConfig[]) => PluginConfig[], saved?: boolean) => void;
  addingPlugin: boolean;
  onAddPlugin: (plugin: PluginConfig) => Promise<boolean>;
}) {
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const busy = picking || addingPlugin;
  const [apps, setApps] = useState<PluginCandidate[] | null>(null);
  const [picked, setPicked] = useState<PluginCandidate & { fromDisk?: boolean; strategy?: CustomStrategy }>();
  const [previewCard, setPreviewCard] = useState<string>();
  const [addStatus, setAddStatus] = useState("");
  const [target, setTarget] = useState<string>();
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusFirstApp = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const added = useRef<string>(undefined);
  const customKind = kindOf("custom")!;
  const alreadyAdded = ({ kind, path }: PluginCandidate) =>
    plugins.some(p => p.app === path || p.kind === kind?.id);
  const preview = picked?.kind && newPlugin(picked.kind, picked.path);
  const suggestion = picked && !picked.kind ? suggestCustomStrategy(picked.path) : undefined;
  const chosenStrategy = picked?.strategy ?? suggestion ?? "generic";
  const canAdd = picked && !alreadyAdded(picked);
  const previewProgram = plugins.find(p => p.id === previewCard);
  const previewFrames = ["DSC04812.ARW", "DSC04813.ARW", "DSC04814.ARW"].map(file => ({
    file, path: file, raw: true, writable: true, sourceWritable: true, resultsWritable: true, volumeReadOnly: false,
  }));
  const previewPlan = previewProgram && (customStrategy(previewProgram) === "stacker"
    ? planHeliconEdit(previewFrames, previewProgram, true, undefined, { stacker: { name: previewProgram.name, renderedOnly: isZereneStacker(previewProgram.app) } })
    : customStrategy(previewProgram) === "raw" ? planPureRawEdit(previewFrames.slice(0, 1), previewProgram, true)
      : planPhotoCraftEdit({ kind: "TIFF", photo: {
        file: "DSC04812.TIF", adjustedName: "DSC04812-Edit.tif", copyName: "DSC04812-Edit.TIF", psbName: "",
        writable: true, folderWritable: true, volumeReadOnly: false, otherVersions: 0, canEditOriginal: true,
      } }, previewProgram.name, previewProgram.defaultAction, true,
      { custom: previewProgram, hiddenModes: previewProgram.hiddenModes }));
  const candidates = picked && !apps?.some(app => app.path === picked.path) ? [...(apps ?? []), picked] : apps;
  const hasSameName = (app: PluginCandidate) =>
    candidates?.some(other => other.path !== app.path && candidateName(other) === candidateName(app));
  useEffect(() => {
    if (!adding) return;
    let closed = false;
    void discoverPluginApps().then(list => { if (!closed) setApps(list); }, () => {
      if (closed) return;
      setApps([]);
      setAddStatus(t("plugins.add.failed"));
    });
    return () => { closed = true; };
  }, [adding]);
  const presetLabel = (kind: PluginKind) => t("plugins.preset.name", { name: t(`plugins.kind.${kind.id}`) });
  useEffect(() => {
    if (!adding || !apps || busy || !focusFirstApp.current) return;
    focusFirstApp.current = false;
    panel.current?.querySelector<HTMLButtonElement>(".plugin-apps button:not(:disabled)")?.focus();
  }, [adding, apps, busy]);
  useEffect(() => {
    if (picked?.fromDisk) {
      panel.current?.querySelector<HTMLButtonElement>('.plugin-apps button[aria-pressed="true"]')?.focus();
    }
  }, [picked?.path, picked?.fromDisk]);
  const jumpToCard = (program: PluginConfig) => {
    const index = plugins.filter(plugin => plugin.kind === program.kind).findIndex(plugin => plugin.id === program.id);
    const card = root.current?.querySelectorAll<HTMLElement>(`[data-pref-card="${program.kind}"]`)[index];
    if (!card) return;
    card.scrollIntoView({ block: "nearest" });
    card.querySelector<HTMLElement>('input[type=text], .pref-inline button')?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!added.current || busy) return;
    const program = plugins.find(plugin => plugin.id === added.current);
    if (!program) return;
    added.current = undefined;
    jumpToCard(program);
  }, [target, busy]);
  const update = (id: string, patch: Partial<PluginConfig>) => {
    setNotice(undefined);
    onPlugins(list => list.map(p => p.id === id ? { ...p, ...patch } : p));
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
  const presetBadges = (p: PluginConfig, kind: PluginKind) => <>
    <span className="plugin-pill preset">{presetLabel(kind)}</span>
    <span className="plugin-pill strategy">{strategyLabel(kind)}</span>
    {isCustomized(p, kind) && <>
      <span className="plugin-pill">{t("plugins.preset.customized")}</span>
      <button className="plugin-reset" type="button" onClick={e => {
        e.currentTarget.closest("section")?.querySelector("summary")?.focus();
        setNotice(undefined);
        onPlugins(list => list.map(row => row.id === p.id ? { ...newPlugin(kind, row.app), id: row.id } : row));
      }}>{t("plugins.preset.reset")}</button>
    </>}
  </>;
  const closeAdd = () => {
    setAdding(false);
    setPicked(undefined);
    trigger.current?.focus();
  };
  const usePicker = async (work: () => Promise<void>) => {
    setAddStatus("");
    setPicking(true);
    try { await work(); }
    catch { setAddStatus(t("plugins.add.failed")); }
    finally { setPicking(false); }
  };
  const toggleAdd = () => {
    if (adding) return closeAdd();
    focusFirstApp.current = true;
    trigger.current?.focus();
    setAdding(true);
    setApps(null);
    setAddStatus("");
  };
  const pickFromDisk = () => usePicker(async () => {
    focusFirstApp.current = false;
    const app = await pickPluginApp();
    if (!app) return;
    setPicked(undefined);
    if (alreadyAdded(app)) {
      setAddStatus(t("plugins.add.present"));
      return;
    }
    setPicked({ ...app, fromDisk: true });
  });
  const add = async ({ kind, path }: PluginCandidate) => {
    const fresh = newPlugin(kind ?? customKind, path);
    const strategy = chosenStrategy;
    const plugin = kind ? fresh : resetCustomStrategy({ ...fresh, name: candidateName({ path }) }, strategy);
    if (!await onAddPlugin(plugin)) {
      setAddStatus(t("plugins.add.failed"));
      return;
    }
    closeAdd();
    added.current = plugin.id;
    setTarget(plugin.id);
    setAddStatus(kind ? t("plugins.add.success", { name: plugin.name, preset: kind.label })
      : t("plugins.add.customSuccess", { name: plugin.name, strategy: t(`plugins.strategy.${strategy}`) }));
  };
  const chooseApp = async (id: string) => {
    const chosen = (await choosePluginApp(id))?.find(p => p.id === id);
    if (chosen) onPlugins(list => list.map(p => p.id === id ? { ...p, app: chosen.app } : p), true);
  };
  const chooseDir = async (id: string) => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") update(id, { outputDir: dir });
  };

  const photoCraftKind = kindOf("photocraft")!;
  const photoCraft = plugins.find(p => p.kind === photoCraftKind.id);
  const photoCraftOffered = photoCraft && offeredModes(photoCraftModes, photoCraft.hiddenModes, mode => mode.value);
  const photoCraftDefault = photoCraftOffered?.find(({ value }) => value === photoCraft?.defaultAction);
  const photoCraftCard = photoCraft && (
    <PrefCard key={photoCraft.id} title={t("plugins.kind.photocraft")} card="photocraft"
      badges={presetBadges(photoCraft, photoCraftKind)}>
      {notice?.id === photoCraft.id && <p className="plugin-mode-notice" role="status">{notice.text}</p>}
      <PrefRow id="Application" label={t("plugins.row.app")}
               hint={photoCraft.app || t("plugins.notfound", { name: t("plugins.kind.photocraft") })}>
        <div className="pref-inline">
          <span className="pref-value">{photoCraft.app ? appName(photoCraft.app) : t("plugins.none")}</span>
          <button className="btn small" type="button" onClick={() => void chooseApp(photoCraft.id)}>{t("prefs.choose")}</button>
        </div>
      </PrefRow>
      <PrefRow label={t("plugins.row.strategy")} hint={t("plugins.kind.photocraft.note")}>
        <span className="pref-value">{t("plugins.strategy.raster")}</span>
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
      <PrefRow label="">
        <button className="btn small danger" type="button"
          onClick={() => onPlugins(list => list.filter(p => p.id !== photoCraft.id))}>{t("plugins.remove")}</button>
      </PrefRow>
    </PrefCard>
  );

  return (
    <div ref={root}>
      <p className="prefs-lead">{t("plugins.lead")}</p>
      {plugins.length ? <PrefCard title={t("plugins.add.programs")}>
        <ul className="plugin-list" aria-label={t("plugins.add.programs")}>
          {plugins.map(p => {
            const kind = kindOf(p.kind)!;
            const custom = kind === customKind;
            return <li key={p.id}><button type="button" aria-current={target === p.id || undefined}
              onClick={() => { setTarget(p.id); jumpToCard(p); }}>
              <strong>{p.name || (custom ? appName(p.app) : kind.label)}</strong>
              <span className={custom ? "plugin-pill custom" : "plugin-pill preset"}>
                {t(custom ? "plugins.custom.short" : "plugins.add.preset")}
              </span>
              <span className="plugin-pill strategy">{custom ? t(`plugins.strategy.${customStrategy(p)}`) : strategyLabel(kind)}</span>
              {!custom && isCustomized(p, kind) && <span className="plugin-pill">{t("plugins.preset.customized")}</span>}
              <span>{actionLabel(p)}</span>
            </button></li>;
          })}
        </ul>
      </PrefCard> : <p className="prefs-lead">{t("plugins.empty")}</p>}
      <div className="plugin-add">
        <button ref={trigger} className="btn small" type="button" aria-expanded={adding} aria-controls="add-program"
          aria-disabled={busy || undefined} onBlur={() => { focusFirstApp.current = false; }}
          onClick={() => { if (!busy) toggleAdd(); }}>
          {t("plugins.add")} <span aria-hidden="true">{adding ? "▴" : "▾"}</span>
        </button>
        <output className="pref-hint" role="status">{adding && !apps && !addStatus ? t("plugins.add.loading") : addStatus}</output>
      </div>
      <div ref={panel} id="add-program" className="pref-card plugin-picker" hidden={!adding}>
        {adding && <>
          <h4>{t("plugins.add.title")}</h4>
          <p className="pref-hint">{t("plugins.add.hint")}</p>
          <div className="plugin-apps" role="group" aria-label={t(IS_MAC ? "plugins.add.found" : "plugins.add.applications")}>
            {candidates?.map(candidate => {
              const duplicate = alreadyAdded(candidate);
              return <button type="button" key={candidate.path} title={candidate.path} disabled={duplicate} aria-disabled={busy || undefined}
                aria-pressed={picked?.path === candidate.path} onClick={() => {
                  if (!busy) {
                    if (picked?.path !== candidate.path) setPicked(candidate);
                    setAddStatus("");
                  }
                }}>
                {candidateName(candidate)}<small>{duplicate ? t("plugins.add.present")
                  : candidate.kind ? presetLabel(candidate.kind) : t("plugins.add.noPreset")}</small>
                {hasSameName(candidate) && <small>{candidate.path}</small>}
              </button>;
            })}
            <button type="button" aria-pressed={false} aria-disabled={busy || undefined}
              onClick={() => { if (!busy) void pickFromDisk(); }}>{t("plugins.add.other")}<small>{t("plugins.add.system")}</small></button>
          </div>
          {picked?.kind && preview && <div className="plugin-detect" role="status">
            <b>{t("plugins.add.recognized", { name: candidateName(picked) })}</b>
            {t("plugins.add.applies")}<b>{presetLabel(picked.kind)}</b>
            {t("plugins.add.details", {
              strategy: strategyLabel(picked.kind),
              modes: capableModes(preview).map(mode => t(mode.label)).join(", "),
              action: actionLabel(preview),
            })}
            {(picked.fromDisk || hasSameName(picked)) && <div className="pref-hint">{picked.path}</div>}
          </div>}
          {picked && !picked.kind && <>
            <div className="plugin-detect" role="status">
              <b>{t("plugins.add.unsupported", { name: candidateName(picked) })}</b>{suggestion
                ? t("plugins.add.suggestStrategy", { strategy: t(`plugins.strategy.${suggestion}`) }) : t("plugins.add.chooseStrategy")}
              {(picked.fromDisk || hasSameName(picked)) && <div className="pref-hint">{picked.path}</div>}
            </div>
            <div role="radiogroup" aria-label={t("plugins.row.strategy")} onKeyDown={e => {
              if (busy || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) return;
              const radios = [...e.currentTarget.querySelectorAll("button")];
              const previous = e.code === "ArrowUp" || e.code === "ArrowLeft";
              const index = radios.indexOf(document.activeElement as HTMLButtonElement);
              const next = radios[(index + (previous ? -1 : 1) + radios.length) % radios.length];
              e.preventDefault();
              next.focus();
              next.click();
            }}>
              {customStrategies.map(strategy => <button key={strategy} type="button"
                className="edit-in-option plugin-strategy-choice" role="radio"
                aria-checked={chosenStrategy === strategy} tabIndex={chosenStrategy === strategy ? 0 : -1}
                aria-disabled={busy || undefined}
                onClick={() => { if (!busy) setPicked({ ...picked, strategy }); }}>
                <span className="edit-in-dot" aria-hidden="true" />
                <span className="edit-in-option-copy">
                  <span className="edit-in-label">{t(`plugins.strategy.${strategy}`)}
                    {suggestion === strategy && <> <span className="plugin-pill">{t("plugins.add.suggested")}</span></>}
                  </span>
                  <span className="edit-in-description">{t(`plugins.custom.${strategy}Hint`)}</span>
                </span>
              </button>)}
            </div>
          </>}
          <div className="plugin-add-actions">
            <button className="btn" type="button" aria-disabled={busy || undefined}
              onClick={() => { if (!busy) closeAdd(); }}>{t("dialogs.common.cancel")}</button>
            <button className="btn primary" type="button" disabled={!canAdd}
              aria-disabled={busy || undefined} onClick={() => { if (picked && canAdd && !busy) void add(picked); }}>
              {picked ? t("plugins.add.confirm", { name: candidateName(picked) })
                : t("plugins.add.title")}
            </button>
          </div>
        </>}
      </div>
      <div inert={busy}>
      {plugins.map((p) => {
        const kind = kindOf(p.kind)!;
        if (p === photoCraft) return photoCraftCard;
        const custom = kind === customKind;
        const kindLabel = custom ? appName(p.app) : t(`plugins.kind.${kind.id}`);
        const strategy = customStrategy(p);
        const handoff = pluginHandoff(p);
        const helicon = handoff === "helicon";
        const macro = kind.handoff === "macrostudio";
        const pureRaw = handoff === "pureraw";
        const stacker = helicon || macro;
        const editor = custom && handoff === "photocraft";
        const raster = strategy === "raster";
        const format = editorFormat(p);
        const multi = p.editMulti === "layers" && raster ? "layers" : p.editMulti === "together" && !raster ? "together" : "each";
        const multiRow = editor && <PrefRow label={t("plugins.editor.multi")} hint={t(
          multi === "each" && raster ? "plugins.editor.windowsHint" : `plugins.editor.${multi}Hint`)}>
          <PluginSegments label={t("plugins.editor.multi")} options={raster ? rasterDelivery : genericDelivery}
            value={multi} onChange={editMulti => update(p.id, { editMulti })} />
        </PrefRow>;
        const name = p.name.trim() ? p.name : kindLabel;
        const offered = offeredModes(capableModes(p), p.hiddenModes, mode => mode.value);
        const legacyAutoDng = helicon && !custom && p.autoDng === false && p.defaultAction === "auto-dng"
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
        const customized = !custom && isCustomized(p, kind);
        return (
          <PrefCard key={p.id} title={custom || macro || pureRaw ? name : kindLabel} card={kind.id}
            current={custom && target === p.id} badges={custom ? <>
              <span className="plugin-pill custom">{t("plugins.custom.program")}</span>
              <span className="plugin-pill strategy">{t(`plugins.strategy.${strategy}`)}</span>
              <button className="plugin-reset plugin-preview" type="button" aria-expanded={previewCard === p.id}
                onClick={() => setPreviewCard(previewCard === p.id ? undefined : p.id)}>{t("plugins.custom.preview")}</button>
            </> : presetBadges(p, kind)}>
            {notice?.id === p.id && <p className="plugin-mode-notice" role="status">{notice.text}</p>}
            {previewCard === p.id && previewPlan && "spec" in previewPlan &&
              <EditInChoiceDialog spec={previewPlan.spec} onClose={() => setPreviewCard(undefined)} />}
            {(!helicon || custom) && <PrefRow id="Name" label={t("plugins.row.name")} hint={t("plugins.row.name.hint")}>
              <input className="field" type="text" value={p.name} spellCheck={false}
                     aria-label={custom || macro || pureRaw ? t("plugins.nameLabel", { name }) : t("plugins.row.name")}
                     onChange={(e) => update(p.id, { name: e.target.value })}
                     onBlur={() => { if (!p.name.trim()) update(p.id, { name: custom ? kindLabel : kind.label }); }} />
            </PrefRow>}
            <PrefRow id="Application" label={t("plugins.row.app")} hint={p.app ? p.app : t("plugins.notfound", { name: kindLabel })}>
              <div className="pref-inline">
                <span className="pref-value">{p.app ? appName(p.app) : t("plugins.none")}</span>
                <button className="btn small" type="button" onClick={() => void chooseApp(p.id)}>{t("prefs.choose")}</button>
              </div>
            </PrefRow>
            {custom && <PrefRow label={t("plugins.row.strategy")} hint={t(`plugins.custom.${strategy}Hint`)}>
              <select aria-label={t("plugins.custom.strategyLabel", { name })} value={strategy} onChange={e => {
                const next = customStrategies.find(value => value === e.target.value);
                if (!next || next === strategy) return;
                onPlugins(list => list.map(row => row.id === p.id ? resetCustomStrategy(row, next) : row));
                setNotice({ id: p.id, text: t("plugins.custom.strategyChanged", { strategy: t(`plugins.strategy.${next}`) }) });
              }}>
                {customStrategies.map(value => <option key={value} value={value}>{t(`plugins.strategy.${value}`)}</option>)}
              </select>
            </PrefRow>}
            {pureRaw && !custom && (
              <PrefRow label={t("plugins.row.strategy")} hint={t("plugins.pureraw.strategyHint")}>
                <span className="pref-value">{t("plugins.strategy.raw")}</span>
              </PrefRow>
            )}
            {stacker && !custom && (
              <PrefRow label={t("plugins.row.strategy")} hint={t(macro ? "plugins.macro.strategyHint" : "plugins.helicon.strategyHint")}>
                <span className="pref-value">{t("plugins.strategy.stacker")}</span>
              </PrefRow>
            )}
            {editor && <>
              {raster && multiRow}
              <PrefRow label={t(raster ? "plugins.editor.copyFormat" : "plugins.editor.sends")}
                hint={t(raster ? "plugins.editor.copyFormatHint" : format === "original" ? "plugins.editor.originalHint" : "plugins.editor.renderedHint")}>
                <select aria-label={t(raster ? "plugins.editor.copyFormat" : "plugins.editor.sends")} value={format}
                  onChange={e => updateModes(p, { editFormat: e.target.value })}>
                  {editorFormats.slice(raster ? 1 : 0).map(value => <option key={value} value={value}>{t(`plugins.editor.format.${value}`)}</option>)}
                </select>
              </PrefRow>
              <PrefRow label={t("plugins.editor.saveBack")} hint={t(`plugins.editor.${raster ? "raster" : "generic"}.${p.saveBack ? "on" : "off"}`)}>
                <PrefSwitch checked={p.saveBack === true} aria-label={t("plugins.editor.saveBack")}
                  onChange={saveBack => updateModes(p, { saveBack })} />
              </PrefRow>
              {!raster && multiRow}
              <PrefRow label={t("plugins.row.defaultAction")} hint={rawAction[0] === "ask" ? t("plugins.stacker.defaultAsk", { name })
                : t("plugins.stacker.defaultRun", { name, mode: t(rawAction[1]) })}>
                <select aria-label={t("plugins.stacker.defaultLabel", { name })}
                  value={rawAction[0]} onChange={e => update(p.id, { defaultAction: e.target.value })}>
                  {rawActions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                </select>
              </PrefRow>
            </>}
            {helicon && <>
              {(!custom || !isZereneStacker(p.app)) && <PrefRow label={t("plugins.helicon.autoDng")} hint={t(custom ? "plugins.custom.autoDngHint" : "plugins.helicon.autoDngHint")}>
                <PrefSwitch checked={custom ? p.autoDng === true : p.autoDng !== false} aria-label={t("plugins.helicon.autoDng")}
                  onChange={autoDng => updateModes(p, { strategy: heliconStrategy, autoDng })} />
              </PrefRow>}
              <PrefRow label={t("plugins.helicon.tiffWhere")} hint={t(p.tiffWhere === "beside"
                ? "plugins.helicon.besideHint" : "plugins.helicon.tempHint")}>
                <PluginSegments label={t("plugins.helicon.tiffWhere")} options={tiffDestinations}
                  value={p.tiffWhere ?? "temp"} onChange={tiffWhere => update(p.id, { strategy: heliconStrategy, tiffWhere })} />
              </PrefRow>
              <PrefRow label={t("plugins.row.defaultAction")} hint={[
                legacyAutoDng ? t("dialogs.editIn.helicon.autoDngOff")
                  : saved ? t("plugins.stacker.defaultRun", { name: custom ? name : kindLabel, mode: t(saved.label) })
                  : t("plugins.stacker.defaultAsk", { name: custom ? name : kindLabel }),
                !custom && !customized && t("plugins.helicon.defaultPreset"),
              ].filter(Boolean).join(" ")}>
                <select aria-label={t("plugins.stacker.defaultLabel", { name: custom ? name : kindLabel })}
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
                <PrefSwitch checked={p.rawCopy ?? !custom} aria-label={t("plugins.pureraw.offerCopy")}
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
                !custom && !customized && t("plugins.pureraw.defaultPreset"),
              ].filter(Boolean).join(" ")}>
                {custom ? <select aria-label={t("plugins.stacker.defaultLabel", { name })}
                  value={rawAction[0]} onChange={e => update(p.id, { defaultAction: e.target.value })}>
                  {rawActions.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
                </select> : <PluginSegments label={t("plugins.stacker.defaultLabel", { name })} options={rawActions}
                  value={rawAction[0]} onChange={defaultAction => update(p.id, { defaultAction })} />}
              </PrefRow>
            </>}
            {(stacker || pureRaw || editor) && (
              <PrefRow label={t("plugins.stacker.fallbackLabel")}>
                <span className="stacker-fallback">{t("plugins.stacker.fallback")}</span>
              </PrefRow>
            )}
            {modeDisclosure(p)}
            <PrefRow label="">
              <button className="btn small danger" type="button" onClick={() => onPlugins(list => list.filter(q => q.id !== p.id))}>
                {t("plugins.remove")}</button>
            </PrefRow>
          </PrefCard>
        );
      })}
      </div>
    </div>
  );
}
