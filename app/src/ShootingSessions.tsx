// SPDX-License-Identifier: GPL-3.0-or-later
import { useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { formatNumber, t } from "./i18n";
import type { CropRect } from "./CropTool";
import { settings } from "./settings";
import { loadCalibration, validCalibration, type RollCalibration } from "./rollCalibration";

export type { RollCalibration };

const key = "immage.shootingSessions";
const reviewSecondsKey = "immage.captureReviewSeconds";
const maxSequence = 999_999_999;
export const reviewDurations = [3, 5, 10];

export function defaultReviewDuration() {
  const value = Number(settings.get(reviewSecondsKey));
  return reviewDurations.includes(value) ? value : 3;
}

export function saveDefaultReviewDuration(value: number) {
  settings.set(reviewSecondsKey, String(value));
}

type Setup = { destination: string; pattern: string; reviewSeconds: number; filmScanning?: boolean };
export type ShootingSession = Setup & { id: string; name: string; sequence: number; calibration?: RollCalibration; crop?: CropRect | null };
type Sessions = { active: string | null; saved: ShootingSession[] };
type Draft = Omit<ShootingSession, "sequence"> & { sequence: string };

function validPattern(pattern: string) {
  return pattern.length <= 120 && !pattern.startsWith(" ")
    && pattern.includes("{seq}") && !/[^a-z0-9 _-]/i.test(pattern.replace("{seq}", ""));
}

function validSession(value: unknown): value is ShootingSession {
  if (!value || typeof value !== "object") return false;
  const entry = value as ShootingSession;
  return typeof entry.id === "string" && typeof entry.name === "string"
    && typeof entry.destination === "string" && typeof entry.pattern === "string"
    && validPattern(entry.pattern) && reviewDurations.includes(entry.reviewSeconds)
    && Number.isInteger(entry.sequence) && entry.sequence >= 1 && entry.sequence <= maxSequence + 1;
}

function load(): Sessions {
  try {
    const data = JSON.parse(settings.get(key) ?? "null");
    if (data && Array.isArray(data.saved)) {
      const saved = (data.saved as unknown[]).filter(validSession).map(entry => ({
        ...entry,
        filmScanning: entry.filmScanning === true,
        calibration: loadCalibration(entry.calibration),
      }));
      return { saved, active: saved.some(entry => entry.id === data.active) ? data.active : null };
    }
  } catch { /* use an empty list if the saved settings are unreadable */ }
  return { saved: [], active: null };
}

export function useShootingSessions() {
  const [state, setState] = useState(load);
  const current = useRef(state);
  const update = (next: Sessions) => {
    current.current = next;
    setState(next);
    settings.set(key, JSON.stringify(next));
    void settings.flush();
  };
  const save = (entry: ShootingSession) => {
    const saved = current.current.saved;
    update({ active: entry.id, saved: saved.some(item => item.id === entry.id)
      ? saved.map(item => item.id === entry.id ? entry : item)
      : [...saved, entry] });
  };
  const activate = (entry: ShootingSession | null) => {
    const active = entry?.id ?? null;
    if (active !== current.current.active) update({ ...current.current, active });
  };
  const advance = (entry: ShootingSession, sequence: number) => {
    const { active, saved } = current.current;
    update({ active, saved: saved.map(item => item.id === entry.id ? { ...item, sequence: Math.max(item.sequence, sequence) } : item) });
  };
  const active = state.saved.find(entry => entry.id === state.active);
  const [defaultFilmScanning, setDefaultFilmScanning] = useState(() =>
    settings.get("immage.captureFilmScanning") === "1");
  const setFilmScanning = (filmScanning: boolean) => {
    const { active, saved } = current.current;
    if (active) {
      update({ active, saved: saved.map(entry => entry.id === active ? { ...entry, filmScanning } : entry) });
    } else {
      setDefaultFilmScanning(filmScanning);
      settings.set("immage.captureFilmScanning", filmScanning ? "1" : "0");
    }
  };
  const isCurrent = (entry: ShootingSession | undefined) =>
    current.current.saved.find(item => item.id === current.current.active) === entry;
  const calibrate = (id: string, calibration: RollCalibration) => {
    const { active, saved } = current.current;
    if (active !== id || !validCalibration(calibration)) return;
    update({ active, saved: saved.map(entry => entry.id === id ? { ...entry, calibration } : entry) });
  };
  // the session goes back to asking for a reference frame
  const clearCalibration = (id: string) => {
    const { active, saved } = current.current;
    if (active !== id) return;
    update({ active, saved: saved.map(entry => entry.id === id ? { ...entry, calibration: undefined } : entry) });
  };
  const setCrop = (entry: ShootingSession, crop: CropRect | null) => {
    const { active, saved } = current.current;
    if (active !== entry.id) return;
    update({ active, saved: saved.map(item => item.id === entry.id ? { ...item, crop } : item) });
  };
  return { saved: state.saved, active, activate, save, advance, isCurrent, calibrate, clearCalibration, setCrop,
    filmScanning: active ? active.filmScanning === true : defaultFilmScanning, setFilmScanning };
}

export function ShootingSessions({ sessions, folder, busy, onResume, onClose, captureWatch, filmReference, reviewDefault, onReviewDefault }: {
  sessions: ReturnType<typeof useShootingSessions>;
  folder: string | null;
  busy: boolean;
  onResume: (entry: ShootingSession) => void;
  onClose: () => void;
  captureWatch?: React.ReactNode;
  // the active film-scanning session's reference frame, or how to set one
  filmReference?: React.ReactNode;
  reviewDefault: number;
  onReviewDefault: (seconds: number) => void;
}) {
  const [selectedId, setSelectedId] = useState(sessions.active?.id ?? "");
  const [draft, setDraft] = useState<Draft>();
  const [choosing, setChoosing] = useState(false);
  const [status, setStatus] = useState("");
  const selected = sessions.saved.find(entry => entry.id === selectedId);
  const active = sessions.active;
  const newSession = (setup?: Setup) => {
    setStatus("");
    setDraft({
      id: crypto.randomUUID(), name: "",
      destination: setup?.destination ?? folder ?? "",
      pattern: setup?.pattern ?? "Capture-{seq}",
      reviewSeconds: setup?.reviewSeconds ?? reviewDefault,
      sequence: "1",
      filmScanning: setup ? setup.filmScanning === true : sessions.filmScanning,
    });
  };
  const sequence = Number(draft?.sequence);
  const valid = draft && draft.name.trim() && draft.destination && validPattern(draft.pattern)
    && Number.isInteger(sequence) && sequence >= 1 && sequence <= maxSequence;
  return <>
    {active && <>
      <div>{t("app.shooting.active", { name: active.name, sequence: formatNumber(active.sequence) })}</div>
      <div className="tethering-destination" title={active.destination}>{active.destination}</div>
      {active.sequence <= maxSequence && <div className="tethering-destination">{t("app.tethering.nextFilename", {
        name: active.pattern.replace("{seq}", String(active.sequence).padStart(4, "0")),
      })}</div>}
    </>}
    {!draft && captureWatch}
    {!draft && <label className="tethering-check">
      <input type="checkbox" checked={sessions.filmScanning} disabled={busy}
        onChange={event => sessions.setFilmScanning(event.target.checked)} />
      {t("app.tethering.filmScanning")}
    </label>}
    {!draft && active && sessions.filmScanning && filmReference}
    {!draft && !active && !sessions.filmScanning && <label>{t("app.library.omReviewDuration")}
      <select className="field" value={reviewDefault} disabled={busy}
        onChange={event => onReviewDefault(Number(event.target.value))}>
        {reviewDurations.map(seconds => <option key={seconds} value={seconds}>
          {t("app.library.omReviewSeconds", { seconds: formatNumber(seconds) })}
        </option>)}
      </select>
    </label>}
    {sessions.saved.length > 0 && <label>{t("app.shooting.saved")}
      <select className="field shooting-saved" value={selectedId} disabled={busy || !!draft}
        onChange={event => setSelectedId(event.target.value)}>
        <option value="">{t("app.shooting.select")}</option>
        {sessions.saved.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>}
    {draft ? <form className="shooting-session-form" onSubmit={event => {
      event.preventDefault();
      if (!valid || busy || choosing) return;
      const entry = { ...draft, name: draft.name.trim(), sequence };
      sessions.save(entry);
      setSelectedId(entry.id);
      setDraft(undefined);
      onResume(entry);
    }}>
      <fieldset disabled={busy || choosing}>
        <label>{t("app.shooting.name")}
          <input className="field" value={draft.name} required maxLength={100}
            onChange={event => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <label>{t("app.shooting.destination")}
          <input className="field" value={draft.destination} readOnly />
        </label>
        <button className="btn" type="button" onClick={async () => {
          setChoosing(true);
          setStatus("");
          try {
            const destination = await open({ directory: true, defaultPath: draft.destination || undefined });
            if (destination) setDraft({ ...draft, destination });
          } catch {
            setStatus(t("app.library.omDestination"));
          } finally {
            setChoosing(false);
          }
        }}>{t("app.shooting.choose")}</button>
        <label>{t("app.shooting.pattern")}
          <input className="field" value={draft.pattern} required maxLength={120}
            aria-describedby="shooting-pattern-help"
            onChange={event => setDraft({ ...draft, pattern: event.target.value })} />
        </label>
        <small id="shooting-pattern-help">{t("app.shooting.patternHelp", { token: "{seq}" })}</small>
        <label>{t("app.shooting.sequence")}
          <input className="field" type="number" value={draft.sequence} min={1} max={maxSequence} required
            onChange={event => setDraft({ ...draft, sequence: event.target.value })} />
        </label>
        <label className="tethering-check">
          <input type="checkbox" checked={draft.filmScanning === true}
            onChange={event => setDraft({ ...draft, filmScanning: event.target.checked })} />
          {t("app.tethering.filmScanning")}
        </label>
        {!draft.filmScanning && <label>{t("app.library.omReviewDuration")}
          <select className="field" value={draft.reviewSeconds}
            onChange={event => setDraft({ ...draft, reviewSeconds: Number(event.target.value) })}>
            {reviewDurations.map(seconds => <option key={seconds} value={seconds}>
              {t("app.library.omReviewSeconds", { seconds: formatNumber(seconds) })}
            </option>)}
          </select>
        </label>}
        {status && <div role="status">{status}</div>}
        <div className="tethering-actions">
          <button className="btn" type="button" onClick={() => setDraft(undefined)}>{t("app.shooting.cancel")}</button>
          <button className="btn primary" type="submit" disabled={!valid}>{t("app.shooting.save")}</button>
        </div>
      </fieldset>
    </form> : <>
      <div className="tethering-actions">
        <button className="btn" disabled={busy} onClick={() => newSession()}>{t("app.shooting.new")}</button>
        {selected && <button className="btn" disabled={busy}
          onClick={() => onResume(selected)}>{t("app.shooting.resume")}</button>}
      </div>
      {(selected || active) && <div className="tethering-session-row">
        {selected && <details className="tethering-session-actions">
          <summary>{t("app.tethering.sessionOptions")}</summary>
          <div className="tethering-actions">
            <button className="btn" disabled={busy} onClick={() => {
              setStatus("");
              setDraft({ ...selected, sequence: String(selected.sequence) });
            }}>{t("app.shooting.edit")}</button>
            <button className="btn" disabled={busy}
              onClick={() => newSession(selected)}>{t("app.shooting.preset")}</button>
          </div>
        </details>}
        {active && <button className="btn" disabled={busy} onClick={onClose}>{t("app.shooting.end")}</button>}
      </div>}
    </>}
  </>;
}
