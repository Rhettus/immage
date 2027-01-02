// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands } from "./commands";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { t } from "./i18n";
import { MorfPhotoMetrics } from "./MorfPhotoMetrics";
import { MorfPhotoMirror } from "./MorfPhotoMirror";
import { parseConnectionCode, serverOrigin as origin } from "./accelConnection";
import { refresh as refreshCatalog } from "./catalogStore";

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

export function MorfPhotoPrefs() {
  const [saved, setSaved] = useState<Status | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [key, setKey] = useState("");
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState<"test" | "forget" | "choose" | "rescan" | "thumbnails" | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [rescanMessage, setRescanMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState<string | null>(null);
  // set by a pasted code: the folder on this computer is still to be chosen
  const [pasted, setPasted] = useState(false);
  const localRef = useRef<HTMLInputElement>(null);
  const focusLocal = useRef(false);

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
        void refreshCatalog();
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
  // after a pasted code's Test ends, the folder field is the next step
  useEffect(() => {
    if (!busy && focusLocal.current) {
      focusLocal.current = false;
      localRef.current?.focus();
    }
  }, [busy]);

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

  async function run(action: "test" | "forget" | "choose", pasteTest?: { settings: Settings; key: string }) {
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
        const tested = pasteTest ?? { settings, key: key.trim() };
        await commands.morfPhotoTest(tested.settings, tested.key || null);
        setMessage({ text: t("morfphoto.testPassed") });
        return;
      }
      await saves;
      await commands.morfPhotoForget();
      void refreshCatalog();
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

  // fills the fields from a pasted code, saves the key the same way a typed one
  // is saved, then runs Test on the pasted values
  function applyConnection() {
    const code = parseConnectionCode(pasteText);
    if (!code) {
      setPasteError(t("morfphoto.paste.invalid"));
      return;
    }
    const next = { ...form!, url: code.url, serverPath: code.root };
    setPasteError(null);
    setPasteOpen(false);
    setPasteText("");
    setPasted(true);
    setReplace(false);
    setKey(code.key);
    update({ url: code.url, serverPath: code.root });
    commit(next, code.key);
    focusLocal.current = true;
    void run("test", { settings: trimmed(next), key: code.key });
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

  async function setShareEdited(shareEdited: boolean) {
    const show = (on: boolean) => setSaved(current => current && ({ ...current, shareEdited: on }));
    setBusy("thumbnails");
    show(shareEdited);
    try {
      await commands.morfPhotoSetShareEdited(shareEdited);
    } catch {
      show(!shareEdited);
      setMessage({ text: t("morfphoto.shareEditedFailed"), error: true });
    } finally {
      setBusy(null);
    }
  }

  async function setFillEdited(fillEdited: boolean) {
    const show = (on: boolean) => setSaved(current => current && ({ ...current, fillEdited: on }));
    setBusy("thumbnails");
    show(fillEdited);
    try {
      await commands.morfPhotoSetFillEdited(fillEdited);
    } catch {
      show(!fillEdited);
      setMessage({ text: t("morfphoto.fillEditedFailed"), error: true });
    } finally {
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
      <PrefRow label={t("morfphoto.syncThumbnails")} help={t("morfphoto.syncThumbnailsHint")}>
        <PrefSwitch checked={form.syncThumbnails} onChange={value => void setSyncThumbnails(value)} disabled={!!busy}
                    aria-label={t("morfphoto.syncThumbnails")} />
      </PrefRow>
      <PrefRow label={t("morfphoto.shareEdited")} help={t("morfphoto.shareEditedHint")}>
        <PrefSwitch checked={saved.shareEdited} onChange={value => void setShareEdited(value)} disabled={!!busy}
                    aria-label={t("morfphoto.shareEdited")} />
      </PrefRow>
      <PrefRow label={t("morfphoto.fillEdited")} help={t("morfphoto.fillEditedHint")}>
        <PrefSwitch checked={saved.fillEdited} onChange={value => void setFillEdited(value)} disabled={!!busy || !saved.shareEdited}
                    aria-label={t("morfphoto.fillEdited")} />
      </PrefRow>
      <PrefRow label={t("immich.row.url")} hint={/^http:\/\//i.test(settings.url)
        ? <span className="warn">{t("immich.row.url.hint")}</span> : undefined}>
        <input className="field" type="url" aria-label={t("immich.row.url")} disabled={!!busy}
               value={form.url} spellCheck={false} onChange={event => updateUrl(event.target.value)}
               onBlur={() => commit()} />
      </PrefRow>
      <PrefRow label={t("morfphoto.paste.label")} help={t("morfphoto.paste.hint")}>
        <div className="pref-inline">
          {pasteOpen ? <>
            <input className="field" type="text" autoFocus spellCheck={false} disabled={!!busy}
                   aria-label={t("morfphoto.paste.label")} placeholder={t("morfphoto.paste.placeholder")}
                   value={pasteText} onChange={event => { setPasteText(event.target.value); setPasteError(null); }}
                   onKeyDown={event => { if (event.key === "Enter") applyConnection(); }} />
            <button className="btn small" disabled={!!busy || !pasteText.trim()} onClick={applyConnection}>
              {t("morfphoto.paste.apply")}
            </button>
            <button className="btn small" disabled={!!busy} onClick={() => { setPasteOpen(false); setPasteText(""); setPasteError(null); }}>
              {t("morfphoto.paste.cancel")}
            </button>
          </> : <button className="btn small" disabled={!!busy} onClick={() => setPasteOpen(true)}>
            {t("morfphoto.paste.button")}
          </button>}
        </div>
        {pasteError && <p role="alert" className="pref-hint warn">{pasteError}</p>}
      </PrefRow>
      <PrefRow label={t("immich.row.key")} help={t("morfphoto.keyHint")}>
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
      <PrefRow label={t("morfphoto.serverPath")} help={t("morfphoto.serverPathHint")}>
        <input className="field" aria-label={t("morfphoto.serverPath")} disabled={!!busy} spellCheck={false}
               value={form.serverPath} onChange={event => update({ serverPath: event.target.value })}
               onBlur={() => commit()} />
      </PrefRow>
      <PrefRow label={t("immich.row.local")} help={t("morfphoto.localPathHint")}>
        <div className="pref-inline">
          <input className="field" ref={localRef} aria-label={t("immich.row.local")} disabled={!!busy} spellCheck={false}
                 value={form.localPath} onChange={event => { update({ localPath: event.target.value }); setPasted(false); }}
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
      {pasted && !settings.localPath && <p role="status" className="pref-hint">{t("morfphoto.paste.chooseLocal")}</p>}
      {settings.enabled && !ready && <p role="status" className="pref-hint warn">{t("morfphoto.incomplete")}</p>}
    </PrefCard>
    {saved.settings.enabled && <PrefCard title={t("morfphoto.rescan.title")}>
      <PrefRow label={t("morfphoto.rescan.label")} help={t("morfphoto.rescan.hint")}>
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
