// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Focus, Image as ImageIcon, Layers, Thermometer, Timer, Zap, type LucideIcon } from "lucide-react";
import type { Setting, SettingChange } from "./bindings";
import { menuKeys, useCardMenu } from "./cardMenu";
import { t } from "./i18n";
import { moreLabel } from "./omMoreValues";

// The groups and names of the camera's further vendor properties, by hex code.
// The Rust list `MORE` in src-tauri/src/om_capture/more.rs is the write guard
// and holds the same codes: change them together.
type Group = { key: string; icon: LucideIcon; codes: [string, string][]; on?: (values: Map<string, string>) => boolean };
const is = (values: Map<string, string>, code: string, code1: string) => values.has(code) && values.get(code) !== code1;
const groups: Group[] = [
  { key: "bracketing", icon: Layers,
    // on: a bracketing or HDR value is not Off (1), or Art or Focus bracketing is On (1)
    on: v => ["d0a7", "d0a8", "d0a9", "d0aa", "d0ab", "d0ad"].some(c => is(v, c, "1"))
      || v.get("d0ac") === "1" || v.get("d0cb") === "1",
    codes: [
    ["d0a7", "aeBracketing"], ["d0a8", "isoBracketing"], ["d0a9", "wbBracketingAB"],
    ["d0aa", "wbBracketingGM"], ["d0ab", "flashBracketing"], ["d0ac", "artBracketing"], ["d0ad", "hdr"],
    ["d0cb", "focusBracketing"], ["d0cc", "focusBracketingShots"], ["d0cd", "focusBracketingStep"],
  ] },
  { key: "shooting", icon: Timer, codes: [
    ["d0c7", "highResResolution"], ["d0c9", "highResWait"], ["d1d1", "highResBitDepth"],
    ["d1a1", "seqMaxFps"], ["d1a4", "silentSeqMaxFps"], ["d1ad", "proCaptureMaxFps"],
    ["d1b0", "proCaptureFrames"], ["d0a2", "liveBulb"], ["d0a3", "liveTime"], ["d0a4", "liveComposite"],
  ] },
  { key: "focus", icon: Focus, on: v => is(v, "d1d0", "1"), codes: [
    ["d00c", "afArea"], ["d050", "priorityS"], ["d069", "priorityC"], ["d1d0", "subjectDetection"],
    ["d1cd", "afScanner"], ["d1cc", "starryAf"], ["d1cb", "afOnMf"],
  ] },
  { key: "image", icon: ImageIcon, codes: [
    ["d00d", "imageQuality"], ["d01b", "aspectRatio"], ["d01d", "stabilizer"], ["d0ae", "keystone"],
  ] },
  { key: "wb", icon: Thermometer, codes: [
    ["d00e", "colorTemperature"], ["d01f", "keepWarm"], ["d031", "autoWbAB"], ["d032", "autoWbGM"],
  ] },
  { key: "flash", icon: Zap, codes: [
    ["d005", "flashMode"], ["d00f", "flashComp"], ["d04c", "flashPower"], ["d07a", "flashSync"],
    ["d07b", "flashSlowLimit"], ["d07c", "flashCompLink"], ["d1bf", "flashMetering"],
  ] },
];

const hex = (setting: Setting) => (typeof setting.key === "object" ? setting.key.Other : "");

// one group's icon button and its popover (the Capture options popover's mechanism)
function GroupButton({ group, settings, locked, working, error, call }: {
  group: Group; settings: Setting[]; locked: boolean; working: boolean; error: boolean;
  call: (change: SettingChange) => Promise<void>;
}) {
  const { at, toggle, box, menu } = useCardMenu(settings);
  const rows = group.codes.flatMap(([code, name]) => {
    const setting = settings.find(s => hex(s) === code);
    return setting ? [{ code, name, setting }] : [];
  });
  if (!rows.length) return null;
  const Icon = group.icon;
  const name = t(`app.omMore.group.${group.key}`);
  const on = !!group.on?.(new Map(settings.map(s => [hex(s), s.current.code])));
  const label = on ? t("app.omMore.groupOn", { name }) : name;
  return <span className="om-opt-box" ref={box}>
    <button type="button" className={`btn om-more-button${at ? " on" : ""}`} aria-haspopup="dialog" aria-expanded={!!at}
      aria-label={label} title={label} onClick={e => toggle(e, true)}>
      <Icon size={18} aria-hidden="true" />
      {on && <span className="om-shutter-badge" aria-hidden="true" />}
    </button>
    {at && createPortal(
      <div ref={menu} className="context-menu om-opt-menu om-more-menu" role="dialog" aria-label={name}
        style={{ position: "fixed", left: at.x, top: at.y, maxHeight: "70vh", overflowY: "auto" }} onKeyDown={menuKeys}>
        <div className="om-more-heading">{name}</div>
        {working && <div role="status">{t("app.omMore.reading")}</div>}
        {error && <div role="status">{t("app.omMore.failed")}</div>}
        <fieldset className="om-more-group" disabled={locked}>
          {rows.map(({ code, name: rowName, setting }) => {
            const known = setting.choices.some(c => c.code === setting.current.code);
            const values = known ? setting.choices : [setting.current, ...setting.choices];
            const label = t(`app.omMore.name.${rowName}`);
            return <label key={code} className="om-more-row">
              <span className="om-more-name">{label}</span>
              <select aria-label={label} value={setting.current.code}
                disabled={!setting.writable}
                onChange={event => void call({ key: { Other: code }, code: event.target.value })}>
                {values.map(value => <option key={value.code} value={value.code}>{moreLabel(code, value)}</option>)}
              </select>
            </label>;
          })}
        </fieldset>
        <div className="om-more-note">{t("app.omMore.note")}</div>
      </div>, document.body)}
  </span>;
}

export function MoreSettings({ disabled, refresh = 0, run }: {
  disabled: boolean;
  // changes when the camera's settings were changed elsewhere: read them again
  refresh?: number;
  run: (change: SettingChange | null) => Promise<Setting[]>;
}) {
  const [settings, setSettings] = useState<Setting[]>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState(false);
  // a re-read is owed: the camera changed a setting, or a read found the
  // camera busy with another (the Camera tiles read at the same moment)
  const [stale, setStale] = useState(false);
  const retries = useRef(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const call = useCallback(async (change: SettingChange | null) => {
    setError(false);
    setWorking(true); // paint "Reading…" before the call
    try {
      const result = await run(change);
      if (!alive.current) return;
      retries.current = 0;
      setSettings(result);
      if (change) {
        const sent = result.find(s => typeof change.key === "object" && hex(s) === change.key.Other);
        if (!sent || sent.current.code !== change.code) setError(true);
      } else if (result.length === 0) setError(true);
    } catch (e) {
      if (!alive.current) return;
      const busy = String(e instanceof Error ? e.message : e);
      // try again shortly, a few times: live view may also be paused (the
      // camera's menu), and its return asks for a read anyway
      if (!change && (busy === "busy" || busy === t("app.library.omPreviewBusy"))) {
        if (++retries.current <= 5) window.setTimeout(() => { if (alive.current) setStale(true); }, 1000);
      }
      else setError(true);
    } finally {
      if (alive.current) setWorking(false);
    }
  }, [run]);

  // Read once when first shown, or when it first can be. A failed read is not
  // repeated here: `disabled` flickers whenever the preview rechecks after a
  // camera action, and re-reading on each flicker looped at USB speed when
  // every read failed (Windows without the WinUSB driver).
  const firstRead = useRef(false);
  useEffect(() => {
    if (disabled || firstRead.current || settings !== undefined || working) return;
    firstRead.current = true;
    void call(null);
    // later reads follow `refresh`, and the busy retries above
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  const seenRefresh = useRef(refresh);
  useEffect(() => {
    if (seenRefresh.current === refresh) return;
    seenRefresh.current = refresh;
    retries.current = 0;
    setStale(true);
  }, [refresh]);
  // read once nothing else holds the camera
  useEffect(() => {
    if (!stale || disabled || working) return;
    setStale(false);
    void call(null);
  }, [stale, disabled, working, call]);

  const locked = disabled || working;
  const title = t("app.omMore.title");
  return <section className="om-more-row-icons" aria-label={title}>
    {settings && groups.map(group => <GroupButton key={group.key} group={group} settings={settings}
      locked={locked} working={working} error={error} call={call} />)}
  </section>;
}
