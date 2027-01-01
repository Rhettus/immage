// SPDX-License-Identifier: GPL-3.0-or-later
import { useCallback, useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands, type OmPairing, type OmUsbCamera } from "./commands";
import { t } from "./i18n";
import { PrefCard, PrefRow, PrefSwitch } from "./PrefsUI";
import { SegmentedControl } from "./SegmentedControl";

const emptyPairing = { address: "", name: "", guid: "" };
const utf8 = new TextEncoder();
const isWindows = navigator.userAgent.includes("Windows");
// Windows reaches the camera's tether interface only through WinUSB; Zadig
// binds it. The user guide's Windows USB section has the same steps.
const ZADIG_URL = "https://zadig.akeo.ie/";
const WINUSB_STEPS = [
  "prefs.tethering.winusbStep1",
  "prefs.tethering.winusbStep2",
  "prefs.tethering.winusbStep3",
  "prefs.tethering.winusbStep4",
  "prefs.tethering.winusbStep5",
];

function usbErrorKey(error: unknown): string {
  const code = error instanceof Error ? error.message : String(error);
  switch (code) {
    case "no_camera": return "prefs.tethering.usbNoCamera";
    case "busy": return "prefs.tethering.usbBusy";
    case "settings": return "prefs.tethering.usbInvalidName";
    case "unsupported": return "prefs.tethering.usbUnsupported";
    case "usbMode": return "prefs.tethering.usbMode";
    case "usbPermission": return "prefs.tethering.usbPermission";
    case "usbHeld": return "prefs.tethering.usbHeld";
    default: return "prefs.tethering.usbFailed";
  }
}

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

export type OmTransport = "wifi" | "usb";
type ConfirmAction = { kind: "replace" | "clear"; slot: number } | null;
type UsbStatus = { text: string; warn?: boolean } | null;

export function TetheringPrefs({ enabled, onEnabled, camera, transport, onTransport }: {
  enabled: boolean;
  onEnabled: (enabled: boolean) => void;
  camera: ReturnType<typeof useOmPairing>;
  transport: OmTransport;
  onTransport: (transport: OmTransport) => void;
}) {
  const [draft, setDraft] = useState(camera.pairing ?? emptyPairing);
  useEffect(camera.requestLoad, [camera.requestLoad]);
  useEffect(() => { setDraft(camera.pairing ?? emptyPairing); }, [camera.pairing]);
  const [usbTetheringSupported, setUsbTetheringSupported] = useState<boolean | null>(null);
  const [usbPairingSupported, setUsbPairingSupported] = useState<boolean | null>(null);
  const [usbCamera, setUsbCamera] = useState<OmUsbCamera | null>(null);
  const [usbName, setUsbName] = useState("Immage");
  const [usbBusy, setUsbBusy] = useState<"scan" | "pair" | "clear" | null>(null);
  const [usbStatus, setUsbStatus] = useState<UsbStatus>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);

  useEffect(() => {
    let active = true;
    void commands.omUsbTetheringSupported()
      .then(supported => { if (active) setUsbTetheringSupported(supported); })
      .catch(() => { if (active) setUsbTetheringSupported(false); });
    void commands.omUsbPairingSupported()
      .then(supported => { if (active) setUsbPairingSupported(supported); })
      .catch(() => { if (active) setUsbPairingSupported(false); });
    return () => { active = false; };
  }, []);

  const usbNameBytes = utf8.encode(usbName).length;
  const usbNameValid = usbNameBytes >= 1 && usbNameBytes <= 15 && !usbName.includes("\0");

  const scanUsb = async () => {
    if (usbBusy) return;
    setConfirmAction(null);
    setUsbBusy("scan");
    setUsbStatus({ text: t("prefs.tethering.usbScanning") });
    try {
      const detected = await commands.omUsbReadSlots();
      setUsbCamera(detected);
      setUsbStatus(null);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (code === "no_camera") setUsbCamera(null);
      setUsbStatus({ text: t(usbErrorKey(error)), warn: true });
    } finally {
      setUsbBusy(null);
    }
  };

  const pairSlot = async (slot: number) => {
    if (usbBusy || !usbNameValid) return;
    setConfirmAction(null);
    setUsbBusy("pair");
    setUsbStatus({ text: t("prefs.tethering.usbPairing", { slot }) });
    try {
      const result = await commands.omUsbPairSlot(slot, usbName);
      setDraft(prev => ({ ...prev, name: result.name, guid: result.guid }));
      setUsbCamera(prev => prev ? {
        ...prev,
        slots: prev.slots.map(s => s.slot === result.slot ? { slot: result.slot, name: result.name, macCount: 1 } : s),
      } : prev);
      setUsbStatus({ text: t("prefs.tethering.usbPaired", { slot: result.slot }) });
    } catch (error) {
      setUsbStatus({ text: t(usbErrorKey(error)), warn: true });
    } finally {
      setUsbBusy(null);
    }
  };

  const clearSlot = async (slot: number) => {
    if (usbBusy) return;
    setConfirmAction(null);
    setUsbBusy("clear");
    setUsbStatus({ text: t("prefs.tethering.usbClearing", { slot }) });
    try {
      await commands.omUsbClearSlot(slot);
      setUsbCamera(prev => prev ? {
        ...prev,
        slots: prev.slots.map(s => s.slot === slot ? { slot, name: null, macCount: 0 } : s),
      } : prev);
      setUsbStatus({ text: t("prefs.tethering.usbCleared", { slot }) });
    } catch (error) {
      setUsbStatus({ text: t(usbErrorKey(error)), warn: true });
    } finally {
      setUsbBusy(null);
    }
  };

  const value = { address: draft.address.trim(), name: draft.name, guid: draft.guid.trim() };
  const valid = !!value.address && !!value.name && /^[a-f\d]{32}$/i.test(value.guid);
  const disabled = !camera.ready || camera.busy;
  const usbTetherHint = usbTetheringSupported === false
    ? "prefs.tethering.usbTetherUnsupportedHint"
    : isWindows ? "prefs.tethering.usbTetherWindowsHint" : "prefs.tethering.usbTetherHint";

  return <>
    <PrefCard title={t("prefs.tab.tethering")}>
      <PrefRow id="Experimental tethering" label={t("prefs.row.tethering")} help={t("prefs.row.tethering.hint")}>
        <PrefSwitch aria-label={t("prefs.row.tethering")} checked={enabled} disabled={camera.busy} onChange={onEnabled} />
      </PrefRow>
    </PrefCard>
    <PrefCard title={t("prefs.tethering.omSystem")}>
      <PrefRow
        id="OM connection"
        label={t("prefs.tethering.connection")}
        help={t(transport === "usb" ? usbTetherHint : "prefs.tethering.wifiTetherHint")}
      >
        <SegmentedControl
          label={t("prefs.tethering.connection")}
          value={transport}
          disabled={camera.busy}
          onChange={onTransport}
          options={[
            { value: "wifi", label: t("prefs.tethering.connectionWifi") },
            { value: "usb", label: t("prefs.tethering.connectionUsb"), disabled: usbTetheringSupported !== true },
          ]}
        />
      </PrefRow>
      {transport === "usb" && isWindows && usbTetheringSupported !== false && <>
        <PrefRow id="WinUSB driver" label={t("prefs.tethering.winusb")} help={t("prefs.tethering.winusbHint")}>
          <button type="button" className="btn" onClick={() => void openUrl(ZADIG_URL)}>
            {t("prefs.tethering.winusbDownload")}
          </button>
        </PrefRow>
        <ol className="tethering-winusb-steps">
          {WINUSB_STEPS.map(step => <li key={step}>{t(step)}</li>)}
        </ol>
        <p className="tethering-winusb-undo">{t("prefs.tethering.winusbUndo")}</p>
      </>}
      {transport === "wifi" && <>
      {usbPairingSupported === false && (
        <PrefRow label={t("prefs.tethering.usbPair")} help={t("prefs.tethering.usbUnsupportedHint")}>
          {null}
        </PrefRow>
      )}
      {usbPairingSupported === true && <>
        <PrefRow label={t("prefs.tethering.usbPair")} help={t("prefs.tethering.usbPairHint")}>
          <button type="button" className="btn" disabled={!!usbBusy} onClick={() => void scanUsb()}>
            {usbBusy === "scan" ? t("prefs.tethering.usbScanning") : t("prefs.tethering.usbScan")}
          </button>
        </PrefRow>
        {usbCamera && <>
          <PrefRow
            label={t("prefs.tethering.usbPcName")}
            summary={usbNameValid ? undefined : <span className="warn">{t("prefs.tethering.usbInvalidName")}</span>}
            help={t("prefs.tethering.usbPcNameHint")}
          >
            <input
              className="field"
              aria-label={t("prefs.tethering.usbPcName")}
              value={usbName}
              disabled={!!usbBusy}
              onChange={event => setUsbName(event.target.value)}
            />
          </PrefRow>
          <div className="tethering-usb-slots">
            <div className="tethering-usb-camera">{usbCamera.name}</div>
            {usbCamera.slots.map(slot => {
              const occupied = slot.name !== null;
              const confirming = confirmAction?.slot === slot.slot ? confirmAction : null;
              return (
                <div className="tethering-usb-slot" key={slot.slot}>
                  <div className="tethering-usb-slot-meta">
                    <span>{t("prefs.tethering.usbSlot", { slot: slot.slot })}</span>
                    <span className={occupied ? undefined : "empty"}>
                      {occupied ? slot.name : t("prefs.tethering.usbSlotEmpty")}
                    </span>
                  </div>
                  <div className="tethering-usb-slot-actions">
                    {!occupied ? (
                      <button
                        type="button"
                        className="btn small"
                        disabled={!!usbBusy || !usbNameValid}
                        onClick={() => void pairSlot(slot.slot)}
                      >
                        {t("prefs.tethering.usbPairAction")}
                      </button>
                    ) : confirming ? <>
                      <span className="pref-hint">
                        {t(confirming.kind === "replace" ? "prefs.tethering.usbConfirmReplace" : "prefs.tethering.usbConfirmClear", { slot: slot.slot })}
                      </span>
                      <button
                        type="button"
                        className={confirming.kind === "clear" ? "btn small danger" : "btn small primary"}
                        disabled={!!usbBusy || (confirming.kind === "replace" && !usbNameValid)}
                        onClick={() => void (confirming.kind === "replace" ? pairSlot(slot.slot) : clearSlot(slot.slot))}
                      >
                        {t("prefs.tethering.usbConfirm")}
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        disabled={!!usbBusy}
                        onClick={() => setConfirmAction(null)}
                      >
                        {t("prefs.tethering.usbCancel")}
                      </button>
                    </> : <>
                      <button
                        type="button"
                        className="btn small"
                        disabled={!!usbBusy || !usbNameValid}
                        onClick={() => setConfirmAction({ kind: "replace", slot: slot.slot })}
                      >
                        {t("prefs.tethering.usbReplaceAction")}
                      </button>
                      <button
                        type="button"
                        className="btn small"
                        disabled={!!usbBusy}
                        onClick={() => setConfirmAction({ kind: "clear", slot: slot.slot })}
                      >
                        {t("prefs.tethering.usbClearAction")}
                      </button>
                    </>}
                  </div>
                </div>
              );
            })}
          </div>
        </>}
        {usbStatus && <p role="status" className={`tethering-usb-status${usbStatus.warn ? " warn" : ""}`}>{usbStatus.text}</p>}
      </>}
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
      <PrefRow label={t("prefs.tethering.pairing")} help={t("prefs.tethering.keychainHint")}>
        <div className="tethering-pref-actions">
          <button type="button" className="btn" disabled={disabled || !valid} onClick={() => void camera.save(value)}>
            {t("prefs.tethering.save")}
          </button>
          <button type="button" className="btn" data-om-use-session disabled={disabled || !valid} onClick={() => camera.useSession(value)}>
            {t("prefs.tethering.useSession")}
          </button>
          <button type="button" className="btn" disabled={disabled} onClick={() => void camera.save(null)}>
            {t("prefs.tethering.forget")}
          </button>
        </div>
      </PrefRow>
      {!camera.ready && <p role="status">{t("prefs.tethering.loading")}</p>}
      {camera.status && <p role="status">{t(camera.status)}</p>}
      </>}
    </PrefCard>
  </>;
}
