// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The numbers behind Statistics > Catalog and `immage catalog stats`. Read only, and it reads only
//! stored state: catalog.sqlite and the job counters the
//! caller hands over in `Live`. No photo, folder or source is statted, listed or opened, and "offline"
//! is the stored mount state (`availability`), never a fresh check.
//!
//! One pass over `photos` groups by source, extension, status and capture month; everything else (totals,
//! the file types, both histograms, the range) is folded from those groups. Every one of those aggregates
//! reads all rows, so an index on `taken_at` would not shorten them (EXPLAIN QUERY PLAN shows a scan of
//! `photos` either way); none was added.

use crate::catalog_meta_job::coverage as meta_coverage;
use crate::catalog_sources::{availability, join_path, list_sources, Availability, MountTable, Source};
use crate::search_analysis::AnalysisProgress;
use crate::typed_catalog::*;
use rusqlite::Connection;
use std::collections::BTreeMap;

/// The Immage Accelerator's part of the Catalog: its local copy of the server's catalog (morf_mirror.rs). Its
/// folder's photos are counted from there, under the Accelerator's source row, never from catalog.sqlite.
pub struct Accelerator<'a> {
    pub mirror: &'a Connection,
    /// The copy is complete for the server set now: its photos count as read.
    pub complete: bool,
    /// Unix seconds of the last complete sync.
    pub synced_at: Option<i64>,
}

/// In-memory state of the running services and switches.
#[derive(Default, Clone)]
pub struct Live {
    pub search: Option<AnalysisProgress>,
    pub jobs_running: i64,
    /// Unix seconds the numbers are as of (the `time` charts count back from it).
    pub now: i64,
    pub schema: i64,
    /// catalog.sqlite on disk.
    pub db_bytes: u64,
}

const RAW: &[&str] = &[
    "arw", "sr2", "srf", "nef", "nrw", "cr2", "cr3", "crw", "raf", "orf", "rw2", "pef", "dng", "srw", "3fr", "iiq", "erf", "mef", "mrw", "kdc",
    "dcr", "x3f", "rwl", "fff", "gpr", "rwz", "ari", "cap",
];
const JPEG: &[&str] = &["jpg", "jpeg", "jpe", "jfif"];

pub fn class_of(ext: &str) -> &'static str {
    if RAW.contains(&ext) {
        "raw"
    } else if JPEG.contains(&ext) {
        "jpeg"
    } else {
        "other"
    }
}

/// (year, month) of a unix time, proleptic Gregorian (Hinnant's civil_from_days).
pub(crate) fn ym_of(secs: i64) -> (i32, u8) {
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y as i32, m as u8)
}

/// Where the source's folder is by the stored state, for matching stored paths. Never touches the disk.
pub(crate) fn root_of(s: &Source, a: &Availability) -> String {
    match a {
        Availability::Online { abs_root, .. } => abs_root.clone(),
        _ => {
            let base = s.mount_path.clone().or_else(|| s.volume_key.strip_prefix("pending:").map(str::to_string)).unwrap_or_default();
            join_path(&base, &s.rel_root)
        }
    }
}

pub fn aggregate(
    conn: &Connection,
    table: &MountTable,
    uuid_of: &dyn Fn(&str) -> Option<String>,
    live: &Live,
    accelerator: Option<&Accelerator>,
) -> Result<CatalogStats, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let now = live.now;
    let sources = list_sources(conn)?;
    let avail: Vec<Availability> = sources.iter().map(|s| availability(table, s, uuid_of)).collect();
    let accelerator_id = sources.iter().find(|s| s.kind == crate::catalog_container::KIND).map(|s| s.id);

    // one pass: (source, ext, status, capture month) -> photos and bytes
    #[derive(Default, Clone, Copy)]
    struct Acc {
        photos: i64,
        bytes: i64,
    }
    let mut by_source: BTreeMap<i64, [Acc; 3]> = BTreeMap::new(); // present: raw, jpeg, other
    let mut missing: BTreeMap<i64, i64> = BTreeMap::new();
    let mut by_ext: BTreeMap<String, Acc> = BTreeMap::new();
    let mut by_month: BTreeMap<(i32, u8), i64> = BTreeMap::new();
    let (mut undated, mut odd) = (0i64, 0i64);
    let (mut oldest, mut newest): (Option<i64>, Option<i64>) = (None, None);
    let (this_year, _) = ym_of(now);
    {
        let mut st = conn
            .prepare(
                "SELECT source_id, ext, status, CASE WHEN taken_at IS NULL THEN NULL ELSE strftime('%Y-%m', taken_at, 'unixepoch') END,
                        COUNT(*), COALESCE(SUM(size),0), MIN(taken_at), MAX(taken_at) FROM photos GROUP BY 1,2,3,4",
            )
            .map_err(e)?;
        let mut rows = st
            .query_map([], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, i64>(4)?, r.get::<_, i64>(5)?, r.get::<_, Option<i64>>(6)?, r.get::<_, Option<i64>>(7)?))
            })
            .map_err(e)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(e)?;
        // the Accelerator's folder, grouped the same way from its local copy; all of it is present
        if let (Some(acc), Some(sid)) = (accelerator, accelerator_id) {
            let mut st = acc
                .mirror
                .prepare(
                    "SELECT ltrim(lower(COALESCE(extension,'')), '.'), strftime('%Y-%m', exif_taken_at), COUNT(*), COALESCE(SUM(size),0),
                            MIN(CAST(strftime('%s', exif_taken_at) AS INTEGER)), MAX(CAST(strftime('%s', exif_taken_at) AS INTEGER))
                     FROM photos GROUP BY 1,2",
                )
                .map_err(e)?;
            let more = st
                .query_map([], |r| {
                    Ok((sid, r.get::<_, String>(0)?, "present".to_string(), r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?, r.get::<_, Option<i64>>(4)?, r.get::<_, Option<i64>>(5)?))
                })
                .map_err(e)?;
            for row in more {
                rows.push(row.map_err(e)?);
            }
        }
        for (sid, ext, status, ym, n, bytes, lo, hi) in rows {
            if status != "present" {
                *missing.entry(sid).or_default() += n;
                continue;
            }
            let class = match class_of(&ext) {
                "raw" => 0,
                "jpeg" => 1,
                _ => 2,
            };
            let a = &mut by_source.entry(sid).or_default()[class];
            a.photos += n;
            a.bytes += bytes;
            let t = by_ext.entry(ext).or_default();
            t.photos += n;
            t.bytes += bytes;
            match ym.as_deref().and_then(|s| s.split_once('-')).and_then(|(y, m)| Some((y.parse::<i32>().ok()?, m.parse::<u8>().ok()?))) {
                None => undated += n,
                Some((y, _)) if y < 1990 || y > this_year + 1 => odd += n,
                Some(k) => {
                    *by_month.entry(k).or_default() += n;
                    oldest = oldest.into_iter().chain(lo).min();
                    newest = newest.into_iter().chain(hi).max();
                }
            }
        }
    }
    let (added_7d, added_30d) = conn
        .query_row(
            "SELECT COALESCE(SUM(discovered_at>=?1),0), COALESCE(SUM(discovered_at>=?2),0) FROM photos WHERE status='present'",
            [now - 7 * 86_400, now - 30 * 86_400],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .map_err(e)?;

    let mut totals = StatsTotals { sources: sources.len() as i64, ..Default::default() };
    for a in &avail {
        if matches!(a, Availability::Online { .. }) {
            totals.online += 1;
        } else {
            totals.offline += 1;
        }
    }
    totals.missing = missing.values().sum();
    for accs in by_source.values() {
        totals.raw += accs[0].photos;
        totals.jpeg += accs[1].photos;
        totals.other += accs[2].photos;
        totals.raw_bytes += accs[0].bytes;
        totals.jpeg_bytes += accs[1].bytes;
        totals.other_bytes += accs[2].bytes;
    }
    totals.photos = totals.raw + totals.jpeg + totals.other;
    totals.bytes = totals.raw_bytes + totals.jpeg_bytes + totals.other_bytes;

    let mut types: Vec<StatsType> =
        by_ext.into_iter().map(|(ext, a)| StatsType { class: class_of(&ext).into(), ext, photos: a.photos, bytes: a.bytes }).collect();
    types.sort_by(|a, b| b.photos.cmp(&a.photos).then(a.ext.cmp(&b.ext)));
    types.truncate(24);

    // time
    let years = match (by_month.keys().next(), by_month.keys().next_back()) {
        (Some(&(y0, _)), Some(&(y1, _))) => (y0..=y1)
            .map(|y| StatsYear { year: y, photos: by_month.range((y, 0)..=(y, 13)).map(|(_, n)| *n).sum() })
            .collect(),
        _ => Vec::new(),
    };
    let (cy, cm) = ym_of(now);
    let mut months: Vec<StatsMonth> = (0..24)
        .map(|back| {
            let idx = i32::from(cm) - 1 - back;
            let (y, m) = (cy + idx.div_euclid(12), (idx.rem_euclid(12) + 1) as u8);
            StatsMonth { year: y, month: m, photos: by_month.get(&(y, m)).copied().unwrap_or(0) }
        })
        .collect();
    months.reverse();
    let time = StatsTime { oldest, newest, undated, odd_dates: odd, added_7d, added_30d, years, months };

    // sources
    let mut rows = Vec::new();
    for (s, a) in sources.iter().zip(&avail) {
        let accs = by_source.get(&s.id).copied().unwrap_or_default();
        let p = accs.iter().map(|a| a.photos).sum::<i64>();
        let mut meta = meta_coverage(conn, Some(s.id)).map_err(e)?;
        let (mut last_scan, mut as_of) = (s.last_scan_end, s.last_ok);
        if Some(s.id) == accelerator_id {
            if let Some(acc) = accelerator {
                // read by the Accelerator's server: done once the copy is complete
                (meta.done, meta.pending) = if acc.complete { (p, 0) } else { (0, p) };
                (last_scan, as_of) = (acc.synced_at, acc.synced_at);
            }
        }
        rows.push(StatsSource {
            id: s.id,
            name: s.name.clone(),
            kind: s.kind.clone(),
            state: a.word().into(),
            scan_state: s.state.clone(),
            enabled: s.enabled,
            photos: p,
            missing: missing.get(&s.id).copied().unwrap_or(0),
            bytes: accs.iter().map(|a| a.bytes).sum(),
            raw: accs[0].photos,
            jpeg: accs[1].photos,
            other: accs[2].photos,
            last_scan,
            as_of,
            error: s.error.clone(),
            metadata_done: meta.done,
            metadata_pending: meta.pending,
        });
    }

    // pipelines
    let present = totals.photos;
    let meta = meta_coverage(conn, None).map_err(e)?;
    let accelerator_row = rows.iter().find(|r| Some(r.id) == accelerator_id);
    let metadata = StatsPipeline {
        enabled: true,
        known: true,
        total: present,
        done: meta.done + accelerator_row.map_or(0, |r| r.metadata_done),
        pending: meta.pending + accelerator_row.map_or(0, |r| r.metadata_pending),
        failed: meta.failed + meta.unparsed,
        ..Default::default()
    };
    let search = match &live.search {
        None => StatsPipeline { total: present, ..Default::default() },
        Some(s) => match s.pending {
            None => StatsPipeline { enabled: s.enabled, total: present, ..Default::default() },
            Some(p) => {
                let pending = i64::from(p).min(present);
                StatsPipeline { enabled: s.enabled, known: true, total: present, done: present - pending, pending, ..Default::default() }
            }
        },
    };

    Ok(CatalogStats {
        as_of: now,
        schema: live.schema,
        db_bytes: live.db_bytes,
        jobs_running: live.jobs_running,
        totals,
        types,
        sources: rows,
        time,
        pipelines: StatsPipelines { metadata, search },
    })
}

#[cfg(test)]
#[path = "catalog_stats_tests.rs"]
mod tests;

/// Unix seconds of a UTC calendar day, for the tests.
#[cfg(test)]
pub(crate) fn tests_ts(y: i32, m: u8, d: i64) -> i64 {
    let y = i64::from(y) - i64::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (i64::from(m) + 9) % 12;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + (153 * mp + 2) / 5 + d - 1;
    (era * 146_097 + doe - 719_468) * 86_400
}
