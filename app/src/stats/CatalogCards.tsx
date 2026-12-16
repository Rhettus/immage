// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The six cards under the Catalog hero, the Overview's StatCard with a mini chart each. A card jumps to the section it comes
// from; none filters, as nothing on this tab does. Unknown values are a dash, never a zero.
import type { CatalogStats } from "../bindings";
import { t } from "../i18n";
import { health, lastScanOf, pageState, pipelineFractions, yearBars } from "../statsCatalog";
import { nf } from "../statsFormat";
import { MiniBars } from "./MiniBars";
import { StatCard } from "./StatCard";
import { DASH, ago, shortDate, sizeParts } from "./catalogFormat";

export function CatalogCards({ stats, jump }: { stats: CatalogStats | null; jump(id: string): void }) {
  const s = stats;
  const ld = !s;
  const state = s ? pageState(s) : "firstIndex";
  const indexing = state === "firstIndex";
  const issues = s ? health(s).length : 0;
  const last = s ? lastScanOf(s) : null;
  const size = s ? sizeParts(s.db_bytes) : null;
  const years = s ? yearBars(s.time) : [];
  const bySource = s ? [...s.sources].sort((a, b) => b.photos - a.photos).slice(0, 7).map((x) => x.photos) : [];
  const classBytes = s ? [s.totals.raw_bytes, s.totals.jpeg_bytes, s.totals.other_bytes] : [];
  return (
    <div className="st-stats st-stats-cat" role="group" aria-label={t("stats.cat.cards")}>
      <StatCard k={t("stats.cat.head.photos")} accent="cyan" loading={ld} value={s ? nf(s.totals.photos) : ""}
                sub={s ? t("stats.cat.card.nMissing", { n: s.totals.missing, count: nf(s.totals.missing) }) : ""}
                mini={years.length ? <MiniBars values={years.map((y) => y.n)} accent="cyan" /> : null}
                title={t("stats.cat.card.photos.tip")} onClick={() => jump("cat-dates")} />
      <StatCard k={t("stats.cat.head.sources")} accent="green" loading={ld} value={s ? nf(s.totals.sources) : ""}
                sub={s ? t("stats.cat.head.sourcesSub", { online: nf(s.totals.online), offline: nf(s.totals.offline) }) : ""}
                mini={bySource.length ? <MiniBars values={bySource} accent="green" /> : null}
                title={t("stats.cat.card.sources.tip")} onClick={() => jump("cat-sources")} />
      <StatCard k={t("stats.cat.head.lastScan")} accent="violet" loading={ld} value={s ? (last ? shortDate(last) : DASH) : ""}
                sub={s ? (last ? ago(last) : t("stats.cat.head.never")) : ""}
                title={t("stats.cat.card.scan.tip")} onClick={() => jump("cat-sources")} />
      <StatCard k={t("stats.cat.head.size")} accent="rose" loading={ld} value={size ? size.value : ""} unit={size ? ` ${size.unit}` : undefined}
                sub={s ? t("stats.cat.card.size.sub", { files: sizeParts(s.totals.bytes).value + " " + sizeParts(s.totals.bytes).unit }) : ""}
                mini={classBytes.some((n) => n > 0) ? <MiniBars values={classBytes} accent="rose" /> : null}
                title={t("stats.cat.card.size.tip")} onClick={() => jump("cat-types")} />
      <StatCard k={t("stats.cat.card.added.k")} accent="amber" loading={ld} value={s ? (indexing ? DASH : nf(s.time.added_30d)) : ""}
                sub={s ? (indexing ? DASH : t("stats.cat.card.added.sub", { n: nf(s.time.added_7d) })) : ""}
                mini={s && !indexing && s.time.added_30d > 0 ? <MiniBars values={[s.time.added_30d - s.time.added_7d, s.time.added_7d]} accent="amber" /> : null}
                title={t("stats.cat.card.added.tip")} onClick={() => jump("cat-dates")} />
      <StatCard k={t("stats.cat.head.health")} accent={issues ? "amber" : "green"} loading={ld}
                value={s ? (indexing ? DASH : issues ? nf(issues) : t("stats.cat.head.ok")) : ""}
                sub={s ? (indexing ? DASH : issues ? t("stats.cat.card.health.issues", { n: issues, count: nf(issues) }) : t("stats.cat.health.ok")) : ""}
                mini={s ? <MiniBars values={pipelineFractions(s)} accent={issues ? "amber" : "green"} /> : null}
                title={t("stats.cat.card.health.tip")} onClick={() => jump("cat-health")} />
    </div>
  );
}
