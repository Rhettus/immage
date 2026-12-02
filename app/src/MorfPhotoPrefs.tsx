// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands } from "./commands";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { t } from "./i18n";
import { MorfPhotoMetrics } from "./MorfPhotoMetrics";
import { MorfPhotoMirror } from "./MorfPhotoMirror";

type Status = Awaited<ReturnType<typeof commands.morfPhotoStatus>>;
type Settings = Required<Status["settings"]>;

let thumbnailSave: ReturnType<typeof commands.morfPhotoSetSyncThumbnails> | undefined;
// settings saves in order; outlives the tab, so one made as Preferences
// closes finishes before the tab reads the settings again
let saves: Promise<void> = Promise.resolve();

function formSettings({ enabled = false, url = "", serverPath = "", localPath = "", syncThumbnails = false }: Status["settings"]): Settings {
  return { enabled, url, serverPath, localPath, syncThumbnails };
}

function trimmed(form: Settings): Settings {
  return { ...form, url: form.url.trim(), serverPath: form.serverPath.trim(), localPath: form.localPath.trim() };
}

function origin(url: string) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password
      && !parsed.search && !parsed.hash ? parsed.origin : "";
  } catch {
    return "";
  }
}

export function MorfPhotoPrefs() {
  const [saved, setSaved] = useState<Status | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [key, setKey] = useState("");
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState<"test" | "forget" | "choose" | "rescan" | "thumbnails" | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [rescanMessage, setRescanMessage] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    let mounted = true;
    // This tab can be reopened while its previous saves are still in flight.
    void Promise.all([Promise.resolve(thumbnailSave).catch(() => {}), saves]).then(commands.morfPhotoStatus).then(status => {
      if (!mounted) return;
      setSaved(status);
      setForm(formSettings(status.settings));
    }, () => {
      if (mounted) setMessage({ text: t("morfphoto.loadFailed"), error: true });
    });
    return () => { mounted = false; };
  }, []);

  // Settings apply as they change, like the rest of Preferences: switches and
  // the folder picker save at once, text fields when they lose focus, and
  // whatever is still waiting when Preferences closes. Saves run one after
  // another, so the last edit is the one stored.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const pending = useRef({ form, key });
  pending.current = { form, key };
  // the last settings sent, so an unchanged field leaving focus saves nothing
  const sent = useRef("");
  const commit = (next = pending.current.form, nextKey = pending.current.key) => {
    const stored = savedRef.current;
    if (!next || !stored) return;
    const settings = trimmed(next);
    const keyText = nextKey.trim();
    const serverOrigin = origin(settings.url);
    const storedForOrigin = stored.hasKey && !!serverOrigin && serverOrigin === origin(stored.settings.url ?? "");
    const ready = !!(serverOrigin && settings.serverPath && settings.localPath && (storedForOrigin || keyText));
    if ((settings.enabled && !ready) || (keyText && !serverOrigin)) return;
    const snapshot = JSON.stringify([settings, keyText]);
    const current = formSettings(stored.settings);
    const unchanged = !keyText && (Object.keys(settings) as (keyof Settings)[]).every(name => settings[name] === current[name]);
    if (snapshot === sent.current || (unchanged && !sent.current)) return;
    sent.current = snapshot;
    saves = saves.then(async () => {
      try {
        await commands.morfPhotoSave(settings, keyText || null);
        const status = await commands.morfPhotoStatus();
        setSaved(status);
        // the key was stored: the field gives way to the stored-key pill,
        // unless something else was typed meanwhile
        if (keyText) {
          setKey(typed => (typed.trim() === keyText ? "" : typed));
          setReplace(false);
        }
        setMessage({ text: t("morfphoto.saved") });
      } catch {
        sent.current = "";
        setMessage({ text: t("morfphoto.saveFailed"), error: true });
      }
    });
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  // closing Preferences saves what is still waiting
  useEffect(() => () => commitRef.current(), []);

  if (!form || !saved) {
    return <p className={message?.error ? "warn" : "pref-hint"} role="status">
      {message?.text ?? t("morfphoto.loading")}
    </p>;
  }

  const settings = trimmed(form);
  const serverOrigin = origin(settings.url);
  const savedSettings = formSettings(saved.settings);
  const storedForOrigin = saved.hasKey && !!serverOrigin && serverOrigin === origin(savedSettings.url);
  const ready = !!(serverOrigin && settings.serverPath && settings.localPath && (storedForOrigin || key.trim()));
  const changed = Object.keys(settings).some(field => {
    const name = field as keyof Settings;
    return settings[name] !== savedSettings[name];
  }) || !!key.trim();

  function update(patch: Partial<Settings>) {
    setForm(current => current && ({ ...current, ...patch }));
    setMessage(null);
  }

  function updateUrl(url: string) {
    if (serverOrigin && origin(url.trim()) !== serverOrigin) {
      setKey("");
      setReplace(false);
    }
    update({ url });
  }

  async function run(action: "test" | "forget" | "choose") {
    setBusy(action);
    setMessage(null);
    try {
      if (action === "choose") {
        const directory = await open({ directory: true });
        if (typeof directory === "string") {
          update({ localPath: directory });
          commit({ ...form!, localPath: directory });
        }
        return;
      }
      if (action === "test") {
        await commands.morfPhotoTest(settings, key.trim() || null);
        setMessage({ text: t("morfphoto.testPassed") });
        return;
      }
      await saves;
      await commands.morfPhotoForget();
      const status = await commands.morfPhotoStatus();
      setSaved(status);
      sent.current = "";
      setForm(current => current && ({ ...current, enabled: formSettings(status.settings).enabled }));
      setKey("");
      setReplace(false);
      setMessage({ text: t("morfphoto.forgotten") });
    } catch {
      setMessage({
        text: t(action === "test" ? "morfphoto.testFailed" : action === "choose" ? "morfphoto.chooseFailed"
          : "morfphoto.forgetFailed"),
        error: true,
      });
    } finally {
      setBusy(null);
    }
  }

  async function setSyncThumbnails(syncThumbnails: boolean) {
    setBusy("thumbnails");
    update({ syncThumbnails });
    try {
      thumbnailSave = commands.morfPhotoSetSyncThumbnails(syncThumbnails);
      await thumbnailSave;
      setSaved(current => current && ({ ...current, settings: { ...current.settings, syncThumbnails } }));
    } catch {
      update({ syncThumbnails: savedSettings.syncThumbnails });
      setMessage({ text: t("morfphoto.syncThumbnailsFailed"), error: true });
    } finally {
      thumbnailSave = undefined;
      setBusy(null);
    }
  }

  async function rescanLibrary() {
    setBusy("rescan");
    setRescanMessage({ text: t("morfphoto.rescan.starting") });
    try {
      const accepted = await commands.morfPhotoRescan();
      setRescanMessage({
        text: t(accepted ? "morfphoto.rescan.accepted" : "morfphoto.rescan.alreadyRunning"),
        error: !accepted,
      });
    } catch {
      setRescanMessage({ text: t("morfphoto.rescan.failed"), error: true });
    } finally {
      setBusy(null);
    }
  }

  return <>
    <p className="prefs-lead">{t("morfphoto.lead")}</p>
    <PrefCard title={t("morfphoto.server")}>
      <PrefRow id="Use morfPhoto" label={t("morfphoto.enable")}>
        <PrefSwitch checked={form.enabled} onChange={enabled => { update({ enabled }); commit({ ...form, enabled }); }} disabled={!!busy}
                    aria-label={t("morfphoto.enable")} />
      </PrefRow>
      <PrefRow label={t("morfphoto.syncThumbnails")} hint={t("morfphoto.syncThumbnailsHint")}>
        <PrefSwitch checked={form.syncThumbnails} onChange={value => void setSyncThumbnails(value)} disabled={!!busy}
                    aria-label={t("morfphoto.syncThumbnails")} />
      </PrefRow>
      <PrefRow label={t("immich.row.url")} hint={/^http:\/\//i.test(settings.url)
        ? <span className="warn">{t("immich.row.url.hint")}</span> : undefined}>
        <input className="field" type="url" aria-label={t("immich.row.url")} disabled={!!busy}
               value={form.url} spellCheck={false} onChange={event => updateUrl(event.target.value)}
               onBlur={() => commit()} />
      </PrefRow>
      <PrefRow label={t("immich.row.key")} hint={t("morfphoto.keyHint")}>
        <div className="pref-inline">
          {storedForOrigin && !replace
            ? <><span className="pill ok">{t("immich.key.stored")}</span>
                <button className="btn small" disabled={!!busy} onClick={() => setReplace(true)}>{t("immich.key.replace")}</button></>
            : <input className="field" type="password" autoComplete="new-password" aria-label={t("immich.row.key")}
                     disabled={!!busy} value={key} onChange={event => { setKey(event.target.value); setMessage(null); }}
                     onBlur={() => commit()} />}
          {saved.hasStoredKey && <button className="btn small" disabled={!!busy} onClick={() => void run("forget")}>
            {t("immich.key.forget")}
          </button>}
        </div>
      </PrefRow>
    </PrefCard>
    <PrefCard title={t("morfphoto.mapping")}>
      <PrefRow label={t("morfphoto.serverPath")} hint={t("morfphoto.serverPathHint")}>
        <input className="field" aria-label={t("morfphoto.serverPath")} disabled={!!busy} spellCheck={false}
               value={form.serverPath} onChange={event => update({ serverPath: event.target.value })}
               onBlur={() => commit()} />
      </PrefRow>
      <PrefRow label={t("immich.row.local")} hint={t("morfphoto.localPathHint")}>
        <div className="pref-inline">
          <input className="field" aria-label={t("immich.row.local")} disabled={!!busy} spellCheck={false}
                 value={form.localPath} onChange={event => update({ localPath: event.target.value })}
                 onBlur={() => commit()} />
          <button className="btn small" disabled={!!busy} onClick={() => void run("choose")}>{t("prefs.choose")}</button>
        </div>
      </PrefRow>
      <PrefRow label={t("immich.row.connection")}>
        <div className="pref-inline">
          <button className="btn" disabled={!!busy || !ready} onClick={() => void run("test")}>
            {busy === "test" ? t("immich.test.testing") : t("immich.test.run")}
          </button>
        </div>
      </PrefRow>
      {settings.enabled && !ready && <p role="status" className="pref-hint warn">{t("morfphoto.incomplete")}</p>}
    </PrefCard>
    {saved.settings.enabled && <PrefCard title={t("morfphoto.rescan.title")}>
      <PrefRow label={t("morfphoto.rescan.label")} hint={t("morfphoto.rescan.hint")}>
        <button className="btn" disabled={!!busy || changed} onClick={() => void rescanLibrary()}>
          {busy === "rescan" ? t("morfphoto.rescan.starting") : t("morfphoto.rescan.button")}
        </button>
      </PrefRow>
      {rescanMessage && <p role="status" className={`pref-hint${rescanMessage.error ? " warn" : ""}`}>{rescanMessage.text}</p>}
    </PrefCard>}
    {saved.settings.enabled && <MorfPhotoMirror key={saved.settings.url} />}
    {saved.settings.enabled && <MorfPhotoMetrics key={saved.settings.url} />}
    {message && <div role="status" className={`prefs-status${message.error ? " warn" : ""}`}>{message.text}</div>}
    <p className="pref-hint">{t("morfphoto.credit")}</p>
  </>;
}
