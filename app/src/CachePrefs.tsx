// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import { useEffect, useState } from "react";
import { commands, type Limits, type Usage } from "./commands";
import { Trash } from "lucide-react";
import { PrefCard, PrefRow } from "./PrefsUI";
import { settings } from "./settings";
import { formatNumber, t } from "./i18n";
import { DENOISE_SIZES, forgetAll, loadDenoiseLimit, storeDenoiseLimit } from "./aidenoiseQueue";

const MB = 1024 * 1024;
const GB = 1024 * MB;
// Keep the total in step with DEFAULT_LIMITS in cache.rs.
const DEFAULTS: Limits = { total: 11 * GB + 512 * MB };
const LIMITS_KEY = "immage.cacheLimits";
export const SIZES = [2, 5, 10, 11.5, 15, 20, 50].map((n) => n * GB);

export function loadLimits(): Limits {
  try {
    const saved = JSON.parse(settings.get(LIMITS_KEY) ?? "{}");
    const limit = (value: unknown, fallback: number) =>
      typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
    const oldTotal = limit(saved.thumbs, GB) + limit(saved.immichThumbs, 512 * MB)
      + limit(saved.immichOriginals, 10 * GB);
    return { total: limit(saved.total, limit(oldTotal, DEFAULTS.total)) };
  } catch { return DEFAULTS; }
}

export async function storeLimits(limits: Limits) {
  await commands.cacheLimits(limits);
  settings.set(LIMITS_KEY, JSON.stringify(limits));
}

export function applyCacheLimits(limits = loadLimits()) {
  commands.cacheLimits(limits).catch(() => {});
}

export const formatCacheSize = (n: number) => n >= GB
  ? `${formatNumber(n / GB, { maximumFractionDigits: 1 })} ${t("unit.gb")}`
  : `${formatNumber(Math.round(n / MB))} ${t("unit.mb")}`;

// what counts toward the limit; the thumbnails synced for offline browsing do not
function cacheParts(usage: Usage) {
  return [
    { color: "cache-standard", label: "cache.standard", bytes: Math.max(0, usage.thumbs - usage.thumbsEdited - usage.morfphotoThumbs) },
    { color: "cache-edited", label: "cache.edited", bytes: usage.thumbsEdited },
    { color: "cache-morfphoto", label: "cache.morfphoto", bytes: usage.morfphotoBrowsed },
    { color: "cache-immich-thumbs", label: "cache.immichThumbs", bytes: usage.immichThumbs },
    { color: "cache-immich-originals", label: "cache.immichOriginals", bytes: usage.immichOriginals },
  ];
}

export function CachePrefs() {
  const [limits, setLimits] = useState(loadLimits);
  const [usage, setUsage] = useState<Usage | null>(null);
  const measure = () => commands.cacheUsage().then(setUsage).catch(() => {});
  useEffect(() => { void measure(); }, []);
  // AI Denoise's prepared photos, kept apart: clearing them means the network
  // runs again for each photo with the switch on
  const [planes, setPlanes] = useState<{ bytes: number; count: number } | null>(null);
  const [denoiseLimit, setDenoiseLimit] = useState(loadDenoiseLimit);
  const measurePlanes = (clear = false, limit = denoiseLimit) =>
    commands.aidenoiseCache(clear, Math.round(limit / MB)).then((r) => setPlanes({ bytes: r.bytes ?? 0, count: r.count })).catch(() => {});
  useEffect(() => { void measurePlanes(); }, []);

  const choose = (total: number) => {
    const next = { total };
    setLimits(next);
    try { settings.set(LIMITS_KEY, JSON.stringify(next)); } catch { /* not kept */ }
    // Lowering the limit trims the cache before usage is measured again.
    void commands.cacheLimits(next).then(measure).catch(() => {});
  };

  const parts = usage ? cacheParts(usage) : [];
  const used = parts.reduce((sum, part) => sum + part.bytes, 0);
  const synced = usage?.morfphotoThumbs ?? 0;
  const graphWidth = Math.min(1, used / limits.total) * 100;
  const breakdown = parts.map(({ label, bytes }) => t(label, { size: formatCacheSize(bytes) }));
  const summary = usage
    ? t("cache.usage", { used: formatCacheSize(used), limit: formatCacheSize(limits.total) })
    : t("cache.measuring");

  return (
    <PrefCard title={t("cache.title")}>
      <div className="cache-rows">
        <PrefRow id="Cache" label={t("cache.limit")}
                 summary={synced > 0 ? <>{summary}<br />{t("cache.synced", { size: formatCacheSize(synced) })}</> : summary}
                 hint={usage && parts.map(({ color, label }, i) => (
                   <div key={label}><span className={`cache-swatch ${color}`} />{breakdown[i]}</div>
                 ))}>
          <span className={`cache-bar${used >= 0.9 * limits.total ? " full" : ""}`}
                title={usage ? breakdown.join("\n") : summary}>
            <span style={{ width: `${graphWidth}%` }}>
              {parts.filter(({ bytes }) => bytes > 0).map(({ color, bytes }) => (
                <span key={color} className={color} style={{ width: `${bytes / used * 100}%` }} />
              ))}
            </span>
          </span>
          <select className="field cache-size" value={limits.total} onChange={(e) => choose(Number(e.target.value))}>
            {[...new Set([...SIZES, limits.total])].sort((a, b) => a - b)
              .map((value) => <option key={value} value={value}>{formatCacheSize(value)}</option>)}
          </select>
          <button className="tool" style={{ marginLeft: 8 }} disabled={!used && !synced} title={t("cache.clear", { name: t("cache.title") })}
                  onClick={() => void commands.cacheClear("all").then(measure).catch(() => {})}>
            <Trash className="icon" strokeWidth={1.8} />
          </button>
        </PrefRow>
        <PrefRow id="AiDenoiseCache" label={t("cache.aidenoise")}
                 summary={planes ? t("cache.aidenoiseUsage", { size: formatCacheSize(planes.bytes), n: planes.count })
                                 : t("cache.measuring")}
                 hint={t("cache.aidenoiseHint")}>
          <select className="field cache-size" value={denoiseLimit}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setDenoiseLimit(v);
                    storeDenoiseLimit(v);
                    void measurePlanes(false, v);
                  }}>
            {[...new Set([...DENOISE_SIZES, denoiseLimit])].sort((a, b) => a - b)
              .map((value) => <option key={value} value={value}>{formatCacheSize(value)}</option>)}
          </select>
          <button className="tool" style={{ marginLeft: 8 }} disabled={!planes?.count}
                  title={t("cache.clear", { name: t("cache.aidenoise") })}
                  onClick={() => void measurePlanes(true).then(forgetAll)}>
            <Trash className="icon" strokeWidth={1.8} />
          </button>
        </PrefRow>
      </div>
    </PrefCard>
  );
}
