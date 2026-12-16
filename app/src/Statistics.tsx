// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Statistics view, in the grid's place beside the Folders list (which picks the folder it shows), loaded on
// first use. Header (what is shown, dates, top-images threshold, labels), the tabs and the filter bar, then a
// scroll body with the hero, the coverage banner, six stat cards and the sections.
// The numbers come from the search index through one StatsApi; every chart element filters (statsModel.ts),
// photos open. Fonts and styles load with this chunk only.
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "./statistics.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n";
import { StatsApiContext, commandsApi, type StatsApi } from "./statsApi";
import { chips, clearAll, clearLast, removeChip } from "./statsModel";
import { chipText, nf } from "./statsFormat";
import { useStatsData, useStatsState, viewMemory } from "./statsStore";
import { useCatalogStats } from "./catalogStatsStore";
import { CatalogNote, CatalogSections } from "./stats/CatalogSection";
import { CatalogCards } from "./stats/CatalogCards";
import { ago } from "./stats/catalogFormat";
import { NO_STATS, lastScanOf, pageState } from "./statsCatalog";
import type { PhotoRef, StatsFilter } from "./statsTypes";
import { CamerasSection } from "./stats/CamerasSection";
import { CoverageBanner } from "./stats/CoverageBanner";
import { ExposureSection } from "./stats/ExposureSection";
import { FilterBar } from "./stats/FilterBar";
import { FirstRun } from "./stats/FirstRun";
import { LensesSection } from "./stats/LensesSection";
import { ErrorCard } from "./stats/Section";
import { StatCards } from "./stats/StatCards";
import { StatsHeader } from "./stats/StatsHeader";
import { StatsHero } from "./stats/StatsHero";
import { StatsNav, type Tab } from "./stats/StatsNav";
import { PlacesSection } from "./stats/PlacesSection";
import { TimeSection } from "./stats/TimeSection";
import { TopImagesSection } from "./stats/TopImagesSection";
import { TipLayer } from "./stats/Tip";
import { ViewContext, type ViewCtx } from "./stats/ctx";

/** The sections on the page; the later phases add Exposure, Time, Places and Top images here. */
const SECTION_IDS = ["cameras", "lenses", "exposure", "time", "places", "top"] as const;
const ANCHOR: Record<string, string> = { overview: "st-top", cameras: "cameras", lenses: "lenses", exposure: "exposure", time: "time", places: "places", top: "top" };

export interface StatisticsProps {
  onClose(): void;
  /** the grid, showing the photos with these handles (ids from stats_open_in_grid), titled with the filter */
  onOpenInGrid(ids: string[], title: string): void;
  onOpenPhoto(photo: PhotoRef, list: PhotoRef[]): void;
  onAddFolders(): void;
  onLearnMore?(): void;
  api?: StatsApi;
}

/** the tabs: the Library Index tab swaps the body of the same page (it takes no filters), the rest scroll the stats body */
function statsTabs(overview?: { gear: { bodies: number; lenses: number }; matches: { top: number } } | null): Tab[] {
  return [
    { id: "overview", label: t("stats.nav.overview") },
    { id: "cameras", label: t("stats.nav.cameras"), count: overview?.gear.bodies },
    { id: "lenses", label: t("stats.nav.lenses"), count: overview?.gear.lenses },
    { id: "exposure", label: t("stats.nav.exposure") },
    { id: "time", label: t("stats.nav.time") },
    { id: "places", label: t("stats.nav.places") },
    { id: "top", label: t("stats.nav.top"), count: overview?.matches.top },
    { id: "catalog", label: t("stats.nav.catalog") },
  ];
}

/** The view: one shell (header, nav, scroll, tips) with two bodies. The photo tabs read the search index and take the filters;
 *  the Library Index tab reads only the index's database (its own data hook, which asks nothing until that tab is open) and takes none. */
export default function Statistics({ onClose, onOpenInGrid, onOpenPhoto, onAddFolders, onLearnMore, api = commandsApi }: StatisticsProps) {
  const [state, update] = useStatsState();
  const data = useStatsData(api, state);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState("overview");
  const [view, setViewState] = useState<"stats" | "catalog">(viewMemory.view);
  const catalog = view === "catalog";
  const cat = useCatalogStats(api, catalog);
  const setView = useCallback((v: "stats" | "catalog") => { viewMemory.view = v; setViewState(v); }, []);
  const [gridBusy, setGridBusy] = useState(false);
  const [gridError, setGridError] = useState<string | null>(null);

  const response = data.response;
  const cov = data.coverage;
  const firstRun = cov?.state === "no-roots" || cov?.state === "empty" ? cov.state : null;
  const loading = data.phase === "loading" && !response;
  const stale = data.phase === "refreshing";
  const list = useMemo(() => chips(state), [state]);
  const defs = response?.defs;
  const has = useCallback((id: string) => id === "overview" || (SECTION_IDS as readonly string[]).includes(id), []);

  const jumps = useRef(0);
  const scrollTo = useCallback((id: string) => {
    jumps.current++;
    const sc = scroller.current;
    if (id === "catalog") { viewMemory.scrollTop = 0; if (sc) sc.scrollTop = 0; setView("catalog"); return; }
    // a photo tab clicked on the Library Index tab: the stats body comes back, then the jump runs once its numbers are in
    if (viewMemory.view === "catalog" && !id.startsWith("cat-")) { viewMemory.jump = id; setView("stats"); return; }
    const el = document.getElementById(ANCHOR[id] ?? id);
    if (!sc || !el) return;
    if (id === "overview") { sc.scrollTop = 0; return; }
    // sections above can still grow as they come near the screen (the map, the top images): stay with the one
    // asked for until it settles, or the user scrolls or presses anything
    const until = performance.now() + 2500;
    const jump = ++jumps.current;
    const hold = () => {
      if (jump !== jumps.current || !el.isConnected) return;
      const off = el.getBoundingClientRect().top - sc.getBoundingClientRect().top;
      if (Math.abs(off) >= 1) sc.scrollTop += off;
      if (performance.now() < until) requestAnimationFrame(hold);
    };
    hold();
  }, [setView]);
  useEffect(() => {
    const stop = () => { jumps.current++; };
    const kinds = ["wheel", "pointerdown", "keydown"] as const;
    for (const k of kinds) window.addEventListener(k, stop, { capture: true, passive: true });
    return () => { for (const k of kinds) window.removeEventListener(k, stop, { capture: true }); };
  }, []);
  // a tab clicked on the Library Index tab lands here: scroll to its section once the numbers are in
  useEffect(() => {
    const id = viewMemory.jump;
    const ready = catalog ? !!cat.stats : !!data.response;
    if (!id || !ready || catalog !== id.startsWith("cat-")) return;
    viewMemory.jump = null;
    requestAnimationFrame(() => scrollTo(id));
  }, [data.response, cat.stats, scrollTo, catalog]);

  const openGrid = useCallback(async (override?: Partial<StatsFilter>, named?: string) => {
    setGridBusy(true);
    setGridError(null);
    try {
      const filter: StatsFilter = override ? { minRating: state.filter.minRating, onlyTop: false, ...override } : state.filter;
      const { ids } = await api.openInGrid(state.scope, filter);
      const title = named ?? (override ? "" : list.map((c) => { const x = chipText(c, defs); return `${x.kind}: ${x.text}`; }).join(", "));
      onOpenInGrid(ids, title);
    } catch (e) {
      setGridError(String(e instanceof Error ? e.message : e));
    } finally { setGridBusy(false); }
  }, [api, state, list, defs, onOpenInGrid]);

  const ctx: ViewCtx = {
    state, update, response, loading, stale, error: data.phase === "error" ? data.error : null, retry: data.reload,
    openPhoto: onOpenPhoto, openGrid: (o, title) => { void openGrid(o, title); }, scrollTo, has,
  };

  // Esc: an open popover closes itself first (it listens in the capture phase and stops the event), then the
  // last chip goes, then the view closes
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // a dialog, a menu or a field over or beside the page has the key
      if (document.querySelector(".modal-backdrop, .context-menu, .select-menu, dialog[open]") || (e.target instanceof Element && e.target.closest("input, textarea, [role='dialog']"))) return;
      e.preventDefault();
      e.stopPropagation();
      const next = catalog ? null : clearLast(state);
      if (next) update(next); else onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [state, update, onClose, catalog]);

  // scroll position is kept while the app is open; the tab follows the scroll
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = viewMemory.scrollTop; root.current?.focus({ preventScroll: true }); }, []);
  const spy = useCallback(() => {
    const sc = scroller.current;
    if (!sc) return;
    const top = sc.getBoundingClientRect().top + 40;
    let cur = "overview";
    for (const id of SECTION_IDS) { const el = document.getElementById(id); if (el && el.getBoundingClientRect().top <= top) cur = id; }
    setActive(cur);
  }, []);
  const onScroll = () => { if (scroller.current) viewMemory.scrollTop = scroller.current.scrollTop; spy(); };
  // sections change height as their answers arrive: the tab is worked out again then, not only on the next scroll
  useEffect(() => { const id = requestAnimationFrame(spy); return () => cancelAnimationFrame(id); }, [response, spy]);

  const overview = response?.overview;
  const tabs = statsTabs(overview);
  const matches = overview?.matches ?? null;
  const cs = cat.stats;
  const catState = cs ? pageState(cs) : "firstIndex";
  const catEmpty = !!cs && catState === "empty";
  const togglePause = useCallback((p: boolean) => { void api.setPaused(p).catch(() => {}).then(data.reload); }, [api, data.reload]);
  const heroWords = {
    eyebrow: t("stats.cat.hero.eyebrow"), title: t("stats.cat.hero.title"), titleEm: t("stats.cat.hero.titleEm"),
    body: !cs ? null : catEmpty ? t("stats.cat.first.body") : t("stats.cat.hero.body", {
      photos: t("stats.hero.nPhotos", { n: cs.totals.photos, count: nf(cs.totals.photos) }), sources: t("stats.cat.hero.nSources", { n: cs.totals.sources, count: nf(cs.totals.sources) }),
      scanned: lastScanOf(cs) ? t("stats.cat.hero.scanned", { when: ago(lastScanOf(cs)!) }) : t("stats.cat.hero.notScanned") }),
  };

  return (
    <StatsApiContext.Provider value={api}>
      <ViewContext.Provider value={ctx}>
        <div className="stats-view" role="region" aria-label={t("stats.title")} ref={root} tabIndex={-1}>
          <StatsHeader state={state} update={update} onRefresh={catalog ? cat.reload : data.reload} onClose={onClose} catalog={catalog}
                       busy={catalog ? cat.loading : data.phase === "loading" || stale} />
          {(catalog || !firstRun) && <StatsNav tabs={tabs} active={catalog ? "catalog" : active} onJump={scrollTo} refreshing={catalog ? cat.loading : stale} busy={gridBusy} openCount={matches?.n ?? null} onOpenGrid={() => { void openGrid(); }}
                          catalog={catalog}
                          filterBar={catalog ? <div className="st-fbar"><span className="st-fbar-lbl">{t("stats.filters.label")}</span><span className="st-fbar-hint">{t("stats.cat.noFilters")}</span></div>
                            : <FilterBar chips={list} defs={defs} matches={matches} total={cov?.indexed ?? null} loading={loading}
                                         onRemove={(k) => update(removeChip(state, k))} onClear={() => update(clearAll)} />} />}
          <div className="st-body">
            <div className="st-scroll" ref={scroller} onScroll={onScroll}>
              <div className="st-wrap">
                {catalog ? <>
                  <StatsHero response={response} loading={false} catalog={heroWords} />
                  {catEmpty ? <FirstRun kind="no-roots" title={t("stats.cat.first.title")} body={t("stats.cat.first.body")} onAdd={onAddFolders} onLearn={() => onLearnMore?.()} />
                    : <div className={`st-dimmable${cat.loading && cs ? " is-stale" : ""}`}><CatalogCards stats={cs} jump={scrollTo} /></div>}
                </> : <>
                  <StatsHero response={response} loading={loading} firstRun={!!firstRun} />
                  {firstRun ? <FirstRun kind={firstRun} onAdd={onAddFolders} onLearn={() => onLearnMore?.()} /> : <>
                    <CoverageBanner coverage={cov} onAddFolders={onAddFolders} onTogglePause={togglePause} onDetails={() => { viewMemory.jump = "cat-coverage"; setView("catalog"); }} />
                    {data.phase === "error" && !response ? <div className="st-stats-error"><ErrorCard message={data.error ?? ""} onRetry={data.reload} /></div>
                      : <div className={`st-dimmable${stale ? " is-stale" : ""}`}><StatCards /></div>}
                  </>}
                </>}
              </div>
              {(catalog || !firstRun) && <>
                {catalog ? (catEmpty ? null : (
                  <div className={`st-wrap st-cat st-dimmable${cat.loading && cs ? " is-stale" : ""}`} aria-busy={!cs}>
                    <CatalogNote s={cs ?? NO_STATS} error={cat.error} onRetry={cat.reload} firstIndex={catState === "firstIndex" && !!cs} />
                    <CatalogSections stats={cs} paused={cov && (cov.state === "indexing" || cov.state === "paused") ? cov.state === "paused" : null} onTogglePause={togglePause} />
                    <div className="st-foot"><span>{cs ? t("stats.cat.foot", { n: cs.totals.photos, count: nf(cs.totals.photos) }) : " "}</span><span>{t("stats.foot.private")}</span></div>
                  </div>
                )) : (
                <div className={`st-wrap st-dimmable${stale ? " is-stale" : ""}`}>
                  <CamerasSection />
                  <LensesSection />
                  <ExposureSection />
                  <TimeSection />
                  <PlacesSection />
                  <TopImagesSection />
                  {gridError && <p className="st-grid-error" role="alert">{gridError}</p>}
                  <div className="st-foot"><span>{overview ? t("stats.foot.computed", { n: overview.photos, count: nf(overview.photos) }) : " "}</span><span>{t("stats.foot.private")}</span></div>
                </div>)}
              </>}
            </div>
            <TipLayer root={root} />
          </div>
        </div>
      </ViewContext.Provider>
    </StatsApiContext.Provider>
  );
}
