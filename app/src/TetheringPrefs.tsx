// SPDX-License-Identifier: GPL-3.0-or-later
import { useCallback, useEffect, useState } from "react";
import { commands, type OmPairing } from "./commands";
import { t } from "./i18n";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";

const emptyPairing = { address: "", name: "", guid: "" };

export function useOmPairing(enabled: boolean) {
  const [pairing, setPairing] = useState<OmPairing | null>(null);
  const [ready, setReady] = useState(false);
  const [requested, setRequested] = useState(false);
  const requestLoad = useCallback(() => setRequested(true), []);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const shouldLoad = enabled || requested;
  useEffect(() => {
    if (!shouldLoad || ready) return;
    let active = true;
    void commands.loadOmPairing().then(value => {
      if (active) setPairing(value);
    }).catch(error => {
      if (active) setStatus(String(error) === "settings" ? "app.library.omSettings" : "prefs.tethering.keychainError");
    }).finally(() => {
      if (active) setReady(true);
    });
    return () => { active = false; };
  }, [shouldLoad, ready]);

  const save = async (value: OmPairing | null) => {
    if (busy || !ready) return;
    setBusy(true);
    setStatus("");
    try {
      await commands.saveOmPairing(value);
      setPairing(value);
      setStatus(value ? "prefs.tethering.saved" : "prefs.tethering.forgotten");
    } catch (error) {
      setStatus(String(error) === "settings" ? "app.library.omSettings" : "prefs.tethering.keychainError");
    } finally {
      setBusy(false);
    }
  };

  const useSession = (value: OmPairing) => {
    setPairing(value);
    setStatus("prefs.tethering.sessionOnly");
  };

  return { pairing, ready, busy, status, save, useSession, requestLoad };
}

export function TetheringPrefs({ enabled, onEnabled, camera }: {
  enabled: boolean;
  onEnabled: (enabled: boolean) => void;
  camera: ReturnType<typeof useOmPairing>;
}) {
  const [draft, setDraft] = useState(camera.pairing ?? emptyPairing);
  useEffect(camera.requestLoad, [camera.requestLoad]);
  useEffect(() => { setDraft(camera.pairing ?? emptyPairing); }, [camera.pairing]);
  const value = { address: draft.address.trim(), name: draft.name, guid: draft.guid.trim() };
  const valid = !!value.address && !!value.name && /^[a-f\d]{32}$/i.test(value.guid);
  const disabled = !camera.ready || camera.busy;

  return <>
    <PrefCard title={t("prefs.tab.tethering")}>
      <PrefRow id="Experimental tethering" label={t("prefs.row.tethering")} hint={t("prefs.row.tethering.hint")}>
        <PrefSwitch aria-label={t("prefs.row.tethering")} checked={enabled} disabled={camera.busy} onChange={onEnabled} />
      </PrefRow>
    </PrefCard>
    <PrefCard title={t("app.library.omCamera")}>
      <PrefRow label={t("app.library.omAddress")}>
        <input className="field" aria-label={t("app.library.omAddress")} value={draft.address}
          disabled={disabled} onChange={event => setDraft({ ...draft, address: event.target.value })} />
      </PrefRow>
      <PrefRow label={t("app.library.omName")}>
        <input className="field" aria-label={t("app.library.omName")} value={draft.name}
          disabled={disabled} onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </PrefRow>
      <PrefRow label={t("app.library.omGuid")}>
        <input className="field" aria-label={t("app.library.omGuid")} value={draft.guid}
          type="password" autoComplete="off" maxLength={32}
          disabled={disabled} onChange={event => setDraft({ ...draft, guid: event.target.value })} />
      </PrefRow>
      <PrefRow label={t("prefs.tethering.pairing")} hint={t("prefs.tethering.keychainHint")}>
        <div className="tethering-pref-actions">
          <button className="btn" disabled={disabled || !valid} onClick={() => void camera.save(value)}>
            {t("prefs.tethering.save")}
          </button>
          <button className="btn" data-om-use-session disabled={disabled || !valid} onClick={() => camera.useSession(value)}>
            {t("prefs.tethering.useSession")}
          </button>
          <button className="btn" disabled={disabled} onClick={() => void camera.save(null)}>
            {t("prefs.tethering.forget")}
          </button>
        </div>
      </PrefRow>
      {!camera.ready && <p role="status">{t("prefs.tethering.loading")}</p>}
      {camera.status && <p role="status">{t(camera.status)}</p>}
    </PrefCard>
  </>;
}
