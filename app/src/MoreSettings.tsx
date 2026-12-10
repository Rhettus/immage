// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useCallback, useEffect, useRef, useState } from "react";
import type { Setting, SettingChange } from "./bindings";
import { Chevron, Collapse } from "./Collapse";
import { formatNumber, t } from "./i18n";

// The groups and names of the camera's further vendor properties, by hex code.
// The Rust list `MORE` in src-tauri/src/om_capture/more.rs is the write guard
// and holds the same codes: change them together.
const groups: { key: string; codes: [string, string][] }[] = [
  { key: "drive", codes: [
    ["d0a7", "aeBracketing"], ["d0a8", "isoBracketing"], ["d0a9", "wbBracketingAB"],
    ["d0aa", "wbBracketingGM"], ["d0ab", "flashBracketing"], ["d0ac", "artBracketing"], ["d0ad", "hdr"],
    ["d0cb", "focusBracketing"], ["d0cc", "focusBracketingShots"], ["d0cd", "focusBracketingStep"],
    ["d0c7", "highResResolution"], ["d0c9", "highResWait"], ["d1d1", "highResBitDepth"],
    ["d1a1", "seqMaxFps"], ["d1a4", "silentSeqMaxFps"], ["d1ad", "proCaptureMaxFps"],
    ["d1b0", "proCaptureFrames"], ["d0a2", "liveBulb"], ["d0a3", "liveTime"], ["d0a4", "liveComposite"],
  ] },
  { key: "focus", codes: [
    ["d00c", "afArea"], ["d050", "priorityS"], ["d069", "priorityC"], ["d1d0", "subjectDetection"],
    ["d1cd", "afScanner"], ["d1cc", "starryAf"], ["d1cb", "afOnMf"],
  ] },
  { key: "image", codes: [
    ["d00d", "imageQuality"], ["d01b", "aspectRatio"], ["d01d", "stabilizer"], ["d0ae", "keystone"],
  ] },
  { key: "wb", codes: [
    ["d00e", "colorTemperature"], ["d01f", "keepWarm"], ["d031", "autoWbAB"], ["d032", "autoWbGM"],
  ] },
  { key: "flash", codes: [
    ["d005", "flashMode"], ["d00f", "flashComp"], ["d04c", "flashPower"], ["d07a", "flashSync"],
    ["d07b", "flashSlowLimit"], ["d07c", "flashCompLink"], ["d1bf", "flashMetering"],
  ] },
];

const hex = (setting: Setting) => (typeof setting.key === "object" ? setting.key.Other : "");

// the camera's own number: the signed form when the driver gave one
const shown = (value: { code: string; text: string | null }) =>
  value.text ?? formatNumber(Number(value.code), { useGrouping: false });

export function MoreSettings({ disabled, refresh = 0, run }: {
  disabled: boolean;
  // changes when the camera's settings were changed elsewhere: read them again
  refresh?: number;
  run: (change: SettingChange | null) => Promise<Setting[]>;
}) {
  const [open, setOpen] = useState(false);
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

  useEffect(() => {
    if (open && !disabled && settings === undefined && !working) void call(null);
    // read when opened (or when it first can be); later reads follow `refresh`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, disabled]);

  const seenRefresh = useRef(refresh);
  useEffect(() => {
    if (seenRefresh.current === refresh) return;
    seenRefresh.current = refresh;
    retries.current = 0;
    if (open) setStale(true);
  }, [refresh, open]);
  // read once nothing else holds the camera
  useEffect(() => {
    if (!stale || !open || disabled || working) return;
    setStale(false);
    void call(null);
  }, [stale, open, disabled, working, call]);

  const locked = disabled || working;
  const title = t("app.omMore.title");
  return <section className="om-more" aria-label={title}>
    <button type="button" className="om-more-toggle" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>
      <span>{title}</span>
      <Chevron open={open} />
    </button>
    <Collapse open={open}>
      <div className="om-more-body">
        <div className="om-more-note">{t("app.omMore.note")}</div>
        {working && <div role="status">{t("app.omMore.reading")}</div>}
        {error && <div role="status">{t("app.omMore.failed")}</div>}
        {settings && groups.map(group => {
          const rows = group.codes.flatMap(([code, name]) => {
            const setting = settings.find(s => hex(s) === code);
            return setting ? [{ code, name, setting }] : [];
          });
          if (!rows.length) return null;
          return <fieldset key={group.key} className="om-more-group" disabled={locked}>
            <legend>{t(`app.omMore.group.${group.key}`)}</legend>
            {rows.map(({ code, name, setting }) => {
              const known = setting.choices.some(c => c.code === setting.current.code);
              const values = known ? setting.choices : [setting.current, ...setting.choices];
              const label = t(`app.omMore.name.${name}`);
              return <label key={code} className="om-more-row">
                <span className="om-more-name">{label}</span>
                <select aria-label={label} value={setting.current.code}
                  disabled={!setting.writable}
                  onChange={event => void call({ key: { Other: code }, code: event.target.value })}>
                  {values.map(value => <option key={value.code} value={value.code}>{shown(value)}</option>)}
                </select>
              </label>;
            })}
          </fieldset>;
        })}
      </div>
    </Collapse>
  </section>;
}
