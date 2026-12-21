// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Catalog tab's sections, in the Overview's parts: SectionHead, st-card, the Seasonality-style column chart, Donut,
// RankedBars, Insight. Every box has a fixed height and every number a fixed-width slot, so a live refresh swaps values in place
// and moves nothing (verify/catalog-stats-shift.test.mjs). Unknown values are an em dash, a switched-off analysis says "Off".
// It reads only the reply of `catalog_stats`; there is no button here that scans, reads or probes anything. Nothing here
// filters: bars, arcs and rows are plain, labelled marks.
import { useMemo, useRef, useState } from "react";
import type { CatalogStats, StatsSource } from "../bindings";
import { t } from "../i18n";
import {
  NO_STATS, PIPELINES, classCounts, classShares, health, monthBars, pageState, rangeOf, sourceCoverage, sourceOffline, yearBars, type Issue,
} from "../statsCatalog";
import { barHeights } from "../statsExposure";
import { compact, share, type Mark } from "../statsMath";
import { monthName, nf, pct, pct0, photosText } from "../statsFormat";
import { Seg } from "./Controls";
import { CoverageLegend } from "./CoverageBar";
import { CoverageRow } from "./CoverageRow";
import { Donut } from "./Donut";
import { RankedBars, type RankRow } from "./RankedBars";
import { Insight, KnownFact, SectionHead } from "./Section";
import { ShapeMark } from "./Shapes";
import { DASH, dateText, sizeText } from "./catalogFormat";

const ROW = 40;
const WINDOW_AT = 50;
const VISIBLE_ROWS = 12;
const SOURCE_BARS = 6;
const TYPE_BARS = 6;
const CHART_PX = 168;

const eyebrow = (n: number, key: string) => `${t("stats.cat.eyebrow")} · ${n} · ${t(key)}`;

/** a number, or the dash while it is not known: the slot keeps its width either way */
function Num({ n, show = true }: { n: number | null; show?: boolean }) {
  return <span className="st-cat-num">{show && n !== null ? nf(n) : DASH}</span>;
}

type Bar = ReturnType<typeof yearBars>[number];

/** the capture-date columns, in the Seasonality chart's frame: tinted track, a bright column per bar, the busiest one lit.
 *  The columns are plain (nothing here filters); a bar's number is printed above it while there is room, and is in its tooltip. */
function DateColumns({ bars, mode, title }: { bars: Bar[]; mode: "years" | "months"; title: string }) {
  const hs = barHeights(bars.map((b) => b.n), CHART_PX);
  const peak = bars.reduce((a, b) => (b.n > a.n ? b : a), bars[0]);
  const every = bars.length > 28 ? 4 : bars.length > 16 ? 2 : 1;
  const labelOf = (b: Bar) => (b.month ? `${monthName(b.month, "short")} ${b.label}` : String(b.label));
  return (
    <div className="st-months st-cat-months" role="img" aria-label={title} style={{ gridTemplateColumns: `repeat(${Math.max(bars.length, 1)}, minmax(0, 1fr))` }}>
      {bars.map((b, i) => (
        <div key={b.key} className="st-month" data-tip={labelOf(b)} data-tip-sub={photosText(b.n)}>
          <span className="st-month-col" style={{ height: hs[i] || 2 }}>
            <i className={b.n ? "top" : "all"} style={{ height: "100%", ...(b === peak && b.n ? { background: "linear-gradient(180deg, var(--stat-amber), color-mix(in srgb, var(--stat-amber) 55%, var(--track)))" } : null) }} />
            {bars.length <= 14 && b.n > 0 && <span className="v">{compact(b.n)}</span>}
          </span>
          <span className="m">{i % every === 0 ? (mode === "years" ? String(b.label) : b.month === 1 || i === 0 ? `${monthName(b.month, "short")} ’${String(b.label).slice(2)}` : monthName(b.month, "short")) : ""}</span>
        </div>
      ))}
    </div>
  );
}

function Dates({ s, unknown }: { s: CatalogStats; unknown: boolean }) {
  const [mode, setMode] = useState<"years" | "months">("years");
  const tm = s.time;
  const bars = useMemo(() => (mode === "years" ? yearBars(tm) : monthBars(tm)), [mode, tm]);
  const range = rangeOf(tm);
  const md = s.pipelines.metadata;
  const reading = unknown && md.known && md.total > 0;
  const ym = (x: { year: number; month: number }) => `${monthName(x.month, "short")} ${x.year}`;
  const top = bars.reduce((a, b) => (b.n > a.n ? b : a), bars[0]);
  const labelOf = (b: { label: number; month: number }) => (b.month ? `${monthName(b.month, "short")} ${b.label}` : String(b.label));
  const dated = Math.max(0, s.totals.photos - tm.undated);
  const title = `${t(mode === "years" ? "stats.cat.time.chartYears" : "stats.cat.time.chartMonths")}${top && top.n ? `. ${t("stats.cat.time.busiest", { label: labelOf(top), n: top.n, count: nf(top.n) })}` : ""}`;
  return (
    <section className="st-sec st-sec-cat" id="cat-dates" data-fixed="dates">
      <SectionHead eyebrow={eyebrow(1, "stats.cat.sec.dates")} title={t("stats.cat.sec.datesTitle")} em={t("stats.cat.sec.datesEm")}
        aside={unknown ? null : <KnownFact known={dated} of={s.totals.photos} label={t("stats.cat.time.known")} />} lede={t("stats.cat.sec.datesLede")} />
      <div className="st-card st-cat-dates">
        <div className="st-card-head">
          <div>
            <h3>{t("stats.cat.time.title")}</h3>
            <p className="st-sub">{reading ? t("stats.cat.time.reading", { done: nf(md.done), total: nf(md.total) })
              : range ? t("stats.cat.time.range", { from: ym(range.from), to: ym(range.to) }) : unknown ? DASH : t("stats.cat.time.none")}</p>
          </div>
          <Seg<"years" | "months"> value={mode} label={t("stats.cat.time.switch")} onChange={setMode}
               options={[{ id: "years", label: t("stats.cat.time.years") }, { id: "months", label: t("stats.cat.time.months") }]} />
        </div>
        <DateColumns bars={bars} mode={mode} title={title} />
        <div className="st-cat-notes">
          <p>{unknown ? DASH : tm.undated > 0 ? t("stats.cat.time.undated", { n: tm.undated, count: nf(tm.undated) }) : t("stats.cat.time.allDated")}</p>
          <p>{!unknown && tm.odd_dates > 0 ? t("stats.cat.time.odd", { n: tm.odd_dates, count: nf(tm.odd_dates) }) : " "}</p>
        </div>
        <div className="st-insight-slot">
          {!unknown && (
            <Insight tag={t("stats.cat.time.addedTag")}>
              {t("stats.cat.time.added", { n7: nf(tm.added_7d), n30: nf(tm.added_30d) })}
            </Insight>
          )}
        </div>
      </div>
    </section>
  );
}

function Coverage({ s, paused, onTogglePause }: { s: CatalogStats; paused: boolean | null; onTogglePause(paused: boolean): void }) {
  return (
    <section className="st-sec st-sec-cat" id="cat-coverage" data-fixed="coverage">
      <SectionHead eyebrow={eyebrow(2, "stats.cat.sec.coverage")} title={t("stats.cat.sec.coverageTitle")} em={t("stats.cat.sec.coverageEm")} lede={t("stats.cat.sec.coverageLede")} />
      <div className="st-card st-cat-pipes" data-fixed="pipes">
        <div className="st-card-head"><h3>{t("stats.cat.pipes.title")}</h3><CoverageLegend /></div>
        <ul className="st-cat-pipelist">
          {PIPELINES.map((id) => (
            <CoverageRow key={id} id={id} p={s.pipelines[id]}
                         action={id === "search" && paused !== null && s.pipelines.search.enabled
                           ? <button type="button" className="st-link" onClick={() => onTogglePause(!paused)}>{paused ? t("stats.coverage.resume") : t("stats.coverage.pause")}</button> : undefined} />
          ))}
        </ul>
      </div>
    </section>
  );
}

function SourceRow({ src }: { src: StatsSource }) {
  const off = sourceOffline(src) || !src.enabled;
  const sh = classShares(src.raw, src.jpeg, src.other);
  const cov = sourceCoverage(src);
  const MiniCov = ({ value, label }: { value: number | null; label: string }) => (
    <span className="st-cat-mini" role="img" aria-label={`${label}: ${value === null ? DASH : pct0(value)}`}>
      <span className="st-cat-mini-track"><i style={{ transform: `scaleX(${value ?? 0})` }} /></span>
      <span className="st-cat-mini-n">{value === null ? DASH : pct0(value)}</span>
    </span>
  );
  return (
    <div className={`st-cat-src${off ? " off" : ""}`} role="row" data-source={src.id} style={{ height: ROW }}>
      <span role="cell" className="st-cat-src-name" title={src.name}><b>{src.name}</b><em>{t(`stats.cat.kind.${src.kind === "nas" || src.kind === "drive" || src.kind === "accelerator" ? src.kind : "local"}`)}</em></span>
      <span role="cell">{src.enabled ? t(`stats.cat.state.${src.state === "asleep" || src.state === "offline" ? src.state : "online"}`) : t("stats.cat.state.disabled")}</span>
      <span role="cell" className="r"><Num n={src.photos} /></span>
      <span role="cell" className="r">{sizeText(src.bytes)}</span>
      <span role="cell" title={t("stats.cat.src.shares", { raw: sh.raw, jpeg: sh.jpeg })}>{src.photos ? `${sh.raw}% / ${sh.jpeg}%` : DASH}</span>
      <span role="cell" className="st-cat-src-scan">
        {off && src.as_of ? t("stats.cat.src.asOf", { date: dateText(src.as_of) }) : src.last_scan ? dateText(src.last_scan) : t("stats.cat.src.never")}
      </span>
      <span role="cell"><MiniCov value={cov.metadata} label={t("stats.cat.src.meta")} /></span>
    </div>
  );
}

function Sources({ list, unknown }: { list: StatsSource[]; unknown: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const windowed = list.length > WINDOW_AT;
  const from = windowed ? Math.max(0, Math.floor(top / ROW) - 4) : 0;
  const to = windowed ? Math.min(list.length, from + VISIBLE_ROWS + 8) : list.length;
  const ranked = useMemo(() => [...list].sort((a, b) => b.photos - a.photos || a.name.localeCompare(b.name)).slice(0, SOURCE_BARS), [list]);
  const max = Math.max(1, ...ranked.map((x) => x.photos));
  const total = list.reduce((a, x) => a + x.photos, 0);
  const kind = (x: StatsSource) => t(`stats.cat.kind.${x.kind === "nas" || x.kind === "drive" || x.kind === "accelerator" ? x.kind : "local"}`);
  const rows: RankRow[] = ranked.map((x) => {
    const read = x.photos > 0 ? Math.min(1, x.metadata_done / x.photos) : 0;
    const off = sourceOffline(x) || !x.enabled;
    const stateText = x.enabled ? t(`stats.cat.state.${x.state === "asleep" || x.state === "offline" ? x.state : "online"}`) : t("stats.cat.state.disabled");
    return { id: String(x.id), name: x.name, sub: off ? `${kind(x)} · ${stateText}` : kind(x), all: x.photos / max, top: (x.photos / max) * read, v1: nf(x.photos), v2: sizeText(x.bytes),
      tip: { title: x.name, sub: `${photosText(x.photos)} · ${pct(share(x.photos, total))} · ${t("stats.cat.src.metaRead", { pct: pct0(read) })}` } };
  });
  return (
    <section className="st-sec st-sec-cat" id="cat-sources" data-fixed="sources">
      <SectionHead eyebrow={eyebrow(3, "stats.cat.sec.sources")} title={t("stats.cat.sec.sourcesTitle")} em={t("stats.cat.sec.sourcesEm")} lede={t("stats.cat.sec.sourcesLede")} />
      <div className="st-card st-cat-srcbars">
        <div className="st-card-head">
          <div><h3>{t("stats.cat.src.byPhotos")}</h3><p className="st-sub">{list.length > SOURCE_BARS ? t("stats.cat.src.top", { n: SOURCE_BARS, total: nf(list.length) }) : " "}</p></div>
          <div className="st-legend-note"><span><i className="all" />{t("stats.cat.src.legendAll")}</span><span><i className="top" />{t("stats.cat.src.legendRead")}</span></div>
        </div>
        <RankedBars rows={rows} accent="green" selected={new Set()} onToggle={() => {}} v2Kind="muted" readOnly loadingRows={unknown && !list.length ? 3 : 0}
                    ariaFor={(r) => `${r.name}: ${r.v1} ${t("stats.cat.src.col.photos")}, ${r.v2}`} />
      </div>
      <div className="st-card st-cat-sources" data-fixed="sources-table">
        <h3>{t("stats.cat.src.title")}</h3>
        <div role="table" aria-label={t("stats.cat.src.title")} aria-rowcount={list.length + 1}>
          <div className="st-cat-src head" role="row" style={{ height: 28 }}>
            {["name", "state", "photos", "size", "types", "scan", "meta"].map((k, i) => <span key={k} role="columnheader" className={i === 2 || i === 3 ? "r" : ""}>{t(`stats.cat.src.col.${k}`)}</span>)}
          </div>
          <div className="st-cat-src-body" ref={box} style={{ minHeight: ROW * 3, maxHeight: ROW * VISIBLE_ROWS }} onScroll={windowed ? (e) => setTop(e.currentTarget.scrollTop) : undefined}>
            {windowed && <div style={{ height: from * ROW }} aria-hidden="true" />}
            {list.slice(from, to).map((x) => <SourceRow key={x.id} src={x} />)}
            {windowed && <div style={{ height: (list.length - to) * ROW }} aria-hidden="true" />}
          </div>
        </div>
      </div>
    </section>
  );
}

const CLASS_STYLE = { raw: { accent: "cyan", shape: "circle" }, jpeg: { accent: "violet", shape: "square" }, other: { accent: "neutral", shape: "diamond" } } as const;

function Types({ s, unknown }: { s: CatalogStats; unknown: boolean }) {
  const counts = classCounts(s);
  const total = counts.reduce((a, x) => a + x.n, 0);
  const marks: Mark[] = counts.filter((x) => x.n > 0).sort((a, b) => b.n - a.n)
    .map((x) => ({ id: x.id, label: t(`stats.cat.types.${x.id}`), n: x.n, top: 0, ...CLASS_STYLE[x.id] }));
  const rawShare = share(s.totals.raw, total);
  const ext = s.types.slice(0, TYPE_BARS);
  const topN = Math.max(1, ...ext.map((r) => r.photos));
  const rows: RankRow[] = ext.map((r) => {
    const cls = r.class === "raw" || r.class === "jpeg" ? r.class : "other";
    return { id: r.ext, name: r.ext.toUpperCase(), sub: t(`stats.cat.types.${cls}`), all: r.photos / topN, top: r.photos / topN, v1: nf(r.photos), v2: sizeText(r.bytes),
      tip: { title: r.ext.toUpperCase(), sub: t("stats.cat.types.row", { ext: r.ext.toUpperCase(), n: r.photos, count: nf(r.photos), size: sizeText(r.bytes) }) } };
  });
  return (
    <section className="st-sec st-sec-cat" id="cat-types" data-fixed="types">
      <SectionHead eyebrow={eyebrow(4, "stats.cat.sec.types")} title={t("stats.cat.sec.typesTitle")} em={t("stats.cat.sec.typesEm")}
        aside={s.types.length > TYPE_BARS ? <span className="st-fact">{t("stats.cat.types.more", { n: s.types.length - TYPE_BARS, count: nf(s.types.length - TYPE_BARS) })}</span> : null}
        lede={t("stats.cat.sec.typesLede")} />
      <div className="st-grid st-grid-cameras st-cat-types">
        <div className="st-card">
          <h3>{t("stats.cat.types.byClass")}</h3>
          <p className="st-sub">{unknown || !total ? " " : t("stats.cat.types.classSub", { raw: pct(rawShare), n: nf(total) })}</p>
          <div className="st-donut-wrap">
            <Donut marks={marks} readOnly loading={unknown && !total} selected={new Set()} onToggle={() => {}}
                   center={{ value: total ? pct0(rawShare) : DASH, caption: t("stats.cat.types.raw") }}
                   title={t("stats.cat.types.byClass")} desc={marks.map((m) => `${m.label} ${pct(share(m.n, total))}`).join(", ")}
                   ariaFor={(m) => `${m.label}: ${photosText(m.n)}, ${pct(share(m.n, total))}`} tipFor={(m) => ({ title: m.label, sub: `${photosText(m.n)} · ${pct(share(m.n, total))}` })} />
            <div className="st-rows st-legend st-cat-legend">
              {marks.map((m) => (
                <div className="st-row" key={m.id} role="group" aria-label={`${m.label}: ${photosText(m.n)}, ${pct(share(m.n, total))}`}>
                  <ShapeMark kind={m.shape} accent={m.accent} />
                  <span className="st-nm">{m.label}</span>
                  <span className="st-num">{nf(m.n)}</span>
                  <span className="st-pc-muted">{pct(share(m.n, total))}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="st-card">
          <h3>{t("stats.cat.types.byExt")}</h3>
          <p className="st-sub">{t("stats.cat.types.extSub")}</p>
          {rows.length ? <RankedBars rows={rows} accent="cyan" selected={new Set()} onToggle={() => {}} v2Kind="muted" readOnly ariaFor={(r) => `${r.name}: ${r.v1}, ${r.v2}`} />
            : <p className="st-cat-none">{unknown ? DASH : t("stats.cat.types.none")}</p>}
        </div>
      </div>
    </section>
  );
}

function issueText(i: Issue): string {
  switch (i.kind) {
    case "offline": return i.asOf ? t("stats.cat.health.offline", { name: i.name, date: dateText(i.asOf) }) : t("stats.cat.health.offlineNever", { name: i.name });
    case "error": return t("stats.cat.health.error", { name: i.name, why: i.message });
    case "attention": return t("stats.cat.health.attention", { name: i.name });
    case "failed": return t("stats.cat.health.failed", { n: i.n, count: nf(i.n), pipe: t(`stats.cat.pipe.${i.pipeline}`) });
    case "missing": return t("stats.cat.health.missing", { n: i.n, count: nf(i.n) });
  }
}

function Health({ issues, unknown }: { issues: Issue[]; unknown: boolean }) {
  return (
    <section className="st-sec st-sec-cat" id="cat-health" data-fixed="health" tabIndex={-1}>
      <SectionHead eyebrow={eyebrow(5, "stats.cat.sec.health")} title={t("stats.cat.sec.healthTitle")} em={t("stats.cat.sec.healthEm")} lede={t("stats.cat.sec.healthLede")} />
      <div className="st-card st-cat-health">
        <ul>
          {unknown ? <li><Insight tag={t("stats.cat.health.tagOk")}>{DASH}</Insight></li>
            : issues.length === 0 ? <li><Insight tag={t("stats.cat.health.tagOk")}>{t("stats.cat.health.ok")}</Insight></li>
            : issues.map((i, n) => <li key={n}><Insight tone="amber" tag={t("stats.cat.health.tag")}>{issueText(i)}</Insight></li>)}
        </ul>
      </div>
    </section>
  );
}

/** the note line: an error with its retry, else the offline note, else the first index; one slot, one height */
export function CatalogNote({ s, error, onRetry, firstIndex }: { s: CatalogStats; error: string | null; onRetry(): void; firstIndex: boolean }) {
  if (error) {
    return (
      <div className="st-cat-note err" role="alert">
        <span>{t("stats.cat.note.error", { why: error })}</span>
        <button type="button" className="st-btn" onClick={onRetry}>{t("stats.error.retry")}</button>
      </div>
    );
  }
  const text = s.totals.offline > 0 ? t("stats.cat.note.offline", { n: s.totals.offline, count: nf(s.totals.offline) })
    : firstIndex ? t("stats.cat.note.indexing") : t("stats.cat.note.default");
  return <div className="st-cat-note" role="status"><span>{text}</span></div>;
}

/** the sections under the cards (the hero, cards, nav and note are the page's) */
export function CatalogSections({ stats, paused, onTogglePause }: { stats: CatalogStats | null; paused: boolean | null; onTogglePause(paused: boolean): void }) {
  const s = stats ?? NO_STATS;
  const state = stats ? pageState(stats) : "firstIndex";
  const unknown = !stats || state === "firstIndex";
  // what the database already knows in the first index (counts, sources, sizes) is shown; only what needs the capture dates is a dash
  const bare = !stats;
  const issues = useMemo(() => (stats ? health(stats) : []), [stats]);
  return (
    <>
      <Dates s={s} unknown={unknown} />
      <Coverage s={s} paused={paused} onTogglePause={onTogglePause} />
      <Sources list={s.sources} unknown={bare} />
      <Types s={s} unknown={bare} />
      <Health issues={issues} unknown={bare} />
    </>
  );
}
