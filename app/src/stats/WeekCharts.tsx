// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Two heat maps of the Time section: the hours of the week, and every week of every year. The idea for both is
// Immich Insights' (https://github.com/laurinml/Immich-Insights, MIT), credited under them; the code is ours.
import { useMemo } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "../i18n";
import { clearAll, selectedSet, toggleDayHour, toggleValue } from "../statsModel";
import { hourText, monthName, nf, photosText, weekText, weekdayName } from "../statsFormat";
import { WEEKS, monthOfWeek, weekNow, weekRows } from "../statsMath";
import { HeatGrid, HeatNote } from "./HeatGrid";
import { NoMatch } from "./Section";
import { useView } from "./ctx";

const INSIGHTS = "https://github.com/laurinml/Immich-Insights";
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const NO_DAYS: number[][] = Array.from({ length: 7 }, () => HOURS.map(() => 0));

export function WeekCharts() {
  const { state, update, response, loading } = useView();
  const tm = response?.time;
  const days = selectedSet(state, "weekdays"), hours = selectedSet(state, "hours"), picked = selectedSet(state, "weeks");

  const week = tm?.weekdayByHour ?? NO_DAYS;
  const weekMax = Math.max(0, ...week.flat());
  const peak = weekMax > 0 ? (() => { const d = week.findIndex((r) => r.includes(weekMax)); return { d, h: week[d].indexOf(weekMax) }; })() : null;
  const weekCells = week.map((row, d) => ({
    label: weekdayName(d, "short"),
    cells: row.map((n, h) => ({
      // a day or an hour chosen alone, in another chart, marks its whole row or column
      n, on: (days.size > 0 || hours.size > 0) && (!days.size || days.has(String(d))) && (!hours.size || hours.has(String(h))),
      label: t("stats.week.aria", { day: weekdayName(d), hour: hourText(h), photos: photosText(n) }),
      tip: { title: `${weekdayName(d)} ${hourText(h)}`, sub: photosText(n) },
    })),
  }));

  const rows = useMemo(() => weekRows(tm?.weeks ?? []), [tm]);
  const yearMax = Math.max(0, ...rows.flatMap((r) => r.n));
  const busiest = useMemo(() => (tm?.weeks ?? []).reduce<{ year: number; week: number; n: number } | null>((a, w) => (!a || w.n > a.n ? w : a), null), [tm]);
  const now = weekNow(new Date());
  const yearCells = rows.map((r) => ({
    label: String(r.year),
    cells: r.n.map((n, w) => ({
      n: n === 0 && (r.year > now.year || (r.year === now.year && w > now.week)) ? null : n,
      on: picked.has(String(r.year * 100 + w)),
      label: t("stats.weeks.aria", { week: weekText(r.year, w), photos: photosText(n) }),
      tip: { title: weekText(r.year, w), sub: photosText(n) },
    })),
  }));
  const months = Array.from({ length: WEEKS }, (_, w) => { const m = monthOfWeek(w); return m ? monthName(m, "short") : ""; });

  return (
    <>
      <div className="st-card st-heat-card">
        <h3>{t("stats.week.title")}</h3>
        <p className="st-sub">{t("stats.week.sub")}</p>
        {tm && !weekMax ? <NoMatch onClear={() => update(clearAll)} /> : <>
          <HeatGrid rows={weekCells} cols={HOURS.map((h) => (h % 3 ? "" : String(h).padStart(2, "0")))} loading={loading} label={t("stats.week.title")}
                    desc={peak ? t("stats.week.desc", { day: weekdayName(peak.d), hour: hourText(peak.h), photos: photosText(weekMax) }) : ""}
                    onPick={(d, h) => update((s) => toggleDayHour(s, d, h))} />
          <HeatNote max={nf(weekMax)}>{t("stats.week.note")}</HeatNote>
        </>}
      </div>
      <div className="st-card st-heat-card">
        <h3>{t("stats.weeks.title")}</h3>
        <p className="st-sub">{t("stats.weeks.sub")}</p>
        {tm && !rows.length ? <NoMatch onClear={() => update(clearAll)} /> : <>
          <HeatGrid rows={yearCells} cols={months} curve={0.5} square loading={loading} label={t("stats.weeks.title")}
                    desc={busiest ? t("stats.weeks.desc", { week: weekText(busiest.year, busiest.week), photos: photosText(busiest.n) }) : ""}
                    onPick={(r, w) => update((s) => toggleValue(s, "weeks", rows[r].year * 100 + w))} />
          <HeatNote max={nf(yearMax)}>{t("stats.weeks.note")}</HeatNote>
        </>}
      </div>
      <p className="st-credit">{t("stats.week.credit")} <a className="st-link" href={INSIGHTS} onClick={(e) => { e.preventDefault(); void openUrl(INSIGHTS).catch(() => {}); }}>Immich Insights</a></p>
    </>
  );
}
