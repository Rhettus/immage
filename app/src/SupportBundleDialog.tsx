// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useMemo, useRef, useState } from "react";
import { commands, type BundleView as Bundle, type Value } from "./commands";
import { immichUrl } from "./immich";
import { settings } from "./settings";
import { t, formatNumber } from "./i18n";
import { SegmentedControl } from "./SegmentedControl";

// what only the page knows and the scrubber must find in the text: folders,
// photo names, the Immich server, and the preferences the user has set
export type SupportValues = { folders: string[]; photos: string[]; extra: string[]; prefs: Record<string, unknown> };

// storage keys that could hold a credential are never read
const SECRET = /token|password|passwd|secret|api[-_.]?key|credential|auth/i;

// what the user wrote or named: people, clients, places. The scrubber cannot tell such text from any other, so it is
// not taken along: whole preferences, and these fields of the others
const WRITTEN = new Set(["editedMeta", "editedKeywords", "recentKeywords", "dismissedKeywordSuggestions", "hiddenKeywordSuggestions",
  "savedFilters", "shootingSessions", "movePattern", "immichSearch"]);
const WRITTEN_FIELD = /^(name|label|title|caption|creator|copyright|description|text|query|keywords|customName|template|subfolder|pattern|album)$/i;
const LEFT_OUT = "<left out>";
const leaveOut = (v: unknown): unknown => typeof v === "string" ? (v ? LEFT_OUT : v)
  : Array.isArray(v) ? v.map(leaveOut)
  : v && typeof v === "object" ? LEFT_OUT : v;
const withoutWritten = (v: unknown): unknown => Array.isArray(v) ? v.map(withoutWritten)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, WRITTEN_FIELD.test(k) ? leaveOut(x) : withoutWritten(x)]))
  : v;

// the folders a preference names, for the scrubber to find in the logs too; programs' own folders tell nothing
const SYSTEM_PATH = /^(\/(usr|opt|bin|snap|app|nix|System|Applications)\/|[a-z]:[\\/](Program Files|Windows))/i;
const pathsIn = (v: unknown): string[] => typeof v === "string" ? (/^(\/[^/]|[a-z]:[\\/]|\\\\)./i.test(v) && !SYSTEM_PATH.test(v) ? [v] : [])
  : v && typeof v === "object" ? Object.values(v).flatMap(pathsIn) : [];

export async function supportValues(known: { folders: (string | null | undefined)[]; photos: string[] }): Promise<SupportValues> {
  const prefs: Record<string, unknown> = {};
  try {
    for (const k of settings.keys()) {
      if (!k.startsWith("immage.") || SECRET.test(k)) continue;
      const v = settings.get(k);
      if (v === null) continue;
      let parsed: unknown = v;
      try { parsed = JSON.parse(v); } catch { /* a plain string */ }
      const key = k.slice("immage.".length);
      prefs[key] = WRITTEN.has(key) ? LEFT_OUT : withoutWritten(parsed);
    }
  } catch { /* storage unavailable */ }
  const extra: string[] = [];
  const url = await immichUrl();
  if (url) {
    try { extra.push(new URL(url).host, url); } catch { extra.push(url); }
  }
  const folders = new Set<string>(known.folders.filter((f): f is string => !!f));
  const lib = prefs["library"] as { folders?: string[]; recent?: string[]; current?: string | null; image?: string | null } | undefined;
  for (const f of [...(lib?.folders ?? []), ...(lib?.recent ?? []), lib?.current, lib?.image]) if (f) folders.add(f);
  for (const f of pathsIn(prefs)) folders.add(f);
  return { folders: [...folders], photos: known.photos.slice(0, 5000), extra, prefs };
}

const KINDS: Record<string, string> = {
  home: "homeFolder", user: "userName", host: "computerName", folder: "folder", photo: "photoName", extra: "server",
  email: "emailAddress", url: "webAddress", path: "path", serial: "serialNumber",
};
const ROW = 18;
const VIEW = 300;

export function SupportBundleDialog({ values, onClose }: { values: SupportValues; onClose: () => void }) {
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [tab, setTab] = useState(0);
  const [removed, setRemoved] = useState<Record<string, Set<number>>>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [top, setTop] = useState(0);
  const last = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    commands.supportBundlePreview({ ...values, prefs: values.prefs as Value })
      .then((b) => { if (live) setBundle(b); })
      .catch((e) => { if (live) setError(String(e)); })
      .finally(() => { if (live) setBusy(false); });
    const previous = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    return () => { live = false; previous?.focus(); };
  }, [values]);

  const close = () => {
    if (busy) return;
    if (!saved) void commands.supportBundleDiscard().catch(() => {});
    onClose();
  };
  // on the window, not the backdrop: opened from the menu, focus is not in
  // the dialog yet, and Escape should not also reach the editor's shortcuts
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); e.stopPropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const file = bundle?.files[tab];
  const gone = (file && removed[file.name]) || new Set<number>();
  const select = (i: number, shift: boolean) => {
    if (!file || saved) return;
    setRemoved((r) => {
      const next = new Set(r[file.name] ?? []);
      const from = shift && last.current !== null ? Math.min(last.current, i) : i;
      const to = shift && last.current !== null ? Math.max(last.current, i) : i;
      const on = !next.has(i);
      for (let n = from; n <= to; n++) { if (on) next.add(n); else next.delete(n); }
      return { ...r, [file.name]: next };
    });
    last.current = i;
  };
  const switchTab = (n: number) => {
    setTab(n); setTop(0); last.current = null;
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const addBenchmark = async () => {
    setBusy(true); setError("");
    try {
      const b = await commands.supportBundleAddBenchmark();
      if (b) { setBundle(b); switchTab(b.files.findIndex((f) => f.name === "benchmark.json")); }
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setError("");
    try {
      const out: Record<string, number[]> = {};
      for (const [name, set] of Object.entries(removed)) if (set.size) out[name] = [...set];
      const path = await commands.supportBundleSave(out);
      if (path) setSaved(path);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const total = Object.values(removed).reduce((n, s) => n + s.size, 0);
  const counts = useMemo(() => Object.entries(bundle?.counts ?? {}).filter(([, n]) => n > 0), [bundle]);
  const lines = file?.lines ?? [];
  const first = Math.max(0, Math.floor(top / ROW) - 10);
  const end = Math.min(lines.length, first + Math.ceil(VIEW / ROW) + 20);

  return <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={(e) => e.stopPropagation()}>
    <div ref={box} className="modal support-bundle" role="dialog" aria-modal="true" aria-labelledby="support-bundle-title">
      <div className="modal-head"><h2 id="support-bundle-title">{t("dialogs.support.title")}</h2></div>
      <div className="modal-body">
        <p>{t("dialogs.support.description")}</p>
        {bundle && <p className="note-plain">{counts.length
          ? t("dialogs.support.replaced", { counts: counts.map(([k, n]) => t(`dialogs.support.kind.${KINDS[k] ?? k}`, { count: formatNumber(n) })).join(", ") })
          : t("dialogs.support.nothingToReplace")} {t("dialogs.support.selectionHelp")}</p>}
        {busy && !bundle && <p role="status">{t("dialogs.common.collecting")}</p>}
        {bundle && <>
          <SegmentedControl
            role="tablist"
            wrap
            className="sb-tabs"
            label={t("dialogs.support.title")}
            value={tab}
            onChange={switchTab}
            options={bundle.files.map((f, n) => ({
              value: n,
              id: `support-bundle-${n}-tab`,
              ariaControls: `support-bundle-${n}-panel`,
              label: <>{f.name}{removed[f.name]?.size ? ` (${t("dialogs.support.leftOut", { count: formatNumber(removed[f.name].size) })})` : ""}</>,
            }))}
          />
          <div ref={scroller} id={`support-bundle-${tab}-panel`} role="tabpanel" aria-labelledby={`support-bundle-${tab}-tab`}
               className="sb-lines" style={{ height: VIEW }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
            <div style={{ height: lines.length * ROW, position: "relative" }}>
              {lines.slice(first, end).map((l, k) => {
                const i = first + k;
                return <div key={i} className={`sb-line${gone.has(i) ? " gone" : ""}`} title={l}
                  style={{ top: i * ROW, height: ROW }} onClick={(e) => select(i, e.shiftKey)}>{l || " "}</div>;
              })}
            </div>
          </div>
        </>}
        {error && <p role="alert">{error}</p>}
        {saved && <p role="status">{t("dialogs.support.saved", { path: saved })}</p>}
      </div>
      <div className="modal-foot">
        <button className="btn" disabled={busy || !bundle || !!saved} onClick={() => void addBenchmark()}
          style={{ marginRight: "auto" }}>{t("dialogs.support.addBenchmark")}</button>
        <button className="btn" disabled={busy} onClick={close}>{saved ? t("dialogs.common.done") : t("dialogs.common.cancel")}</button>
        {!saved && <button className="btn primary" disabled={busy || !bundle} onClick={() => void save()}>
          {busy && bundle ? t("dialogs.common.saving") : total ? t("dialogs.support.saveWithLeftOut", { count: formatNumber(total) }) : t("dialogs.support.save")}</button>}
      </div>
    </div>
  </div>;
}
