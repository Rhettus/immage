// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The aggregate over synthetic catalogs. Nothing here has a file system: the sources are paths
//! that do not exist, and the Accelerator's copy is an in-memory table.

use super::*;
use crate::catalog_db::CatalogDb;

const NOW: i64 = 1_800_000_000; // 2027-01-15
const DAY: i64 = 86_400;

fn table() -> MountTable {
    MountTable::parse("30 1 8:1 / /mnt/a rw - ext4 /dev/sda1 rw\n")
}

fn open() -> (tempfile::TempDir, CatalogDb) {
    let dir = tempfile::tempdir().unwrap();
    let db = CatalogDb::open(&dir.path().join("catalog.sqlite")).unwrap();
    (dir, db)
}

fn source(c: &Connection, id: i64, name: &str, point: &str, last_ok: Option<i64>) {
    c.execute(
        "INSERT INTO sources(id,name,kind,volume_key,rel_root,state,last_scan_end,last_ok,created_at) VALUES(?1,?2,'drive',?3,'',?4,?5,?5,1)",
        rusqlite::params![id, name, format!("pending:{point}"), "idle", last_ok],
    )
    .unwrap();
    c.execute("INSERT INTO dirs(id,source_id,rel_path) VALUES(?1,?1,'')", [id]).unwrap();
}

#[allow(clippy::too_many_arguments)]
fn photo(c: &Connection, source: i64, name: &str, ext: &str, size: i64, status: &str, taken: Option<i64>, found: i64, meta: i64) {
    c.execute(
        "INSERT INTO photos(source_id,dir_id,name,rel_path,ext,size,mtime_ns,status,discovered_at,seen_at,meta_state,taken_at)
         VALUES(?1,?1,?2,?2,?3,?4,1,?5,?6,1,?7,?8)",
        rusqlite::params![source, name, ext, size, status, found, meta, taken],
    )
    .unwrap();
}

fn run(db: &CatalogDb, live: &Live) -> CatalogStats {
    let conn = db.read().unwrap();
    aggregate(&conn, &table(), &|_| None, &Live { now: NOW, schema: 3, db_bytes: 4096, ..live.clone() }, None).unwrap()
}

#[test]
fn an_empty_catalog_has_zero_everything_and_no_range() {
    let (_d, db) = open();
    let s = run(&db, &Live::default());
    assert_eq!((s.totals.photos, s.totals.bytes, s.totals.sources), (0, 0, 0));
    assert!(s.sources.is_empty() && s.types.is_empty());
    assert!(s.time.oldest.is_none() && s.time.newest.is_none() && s.time.years.is_empty());
    assert_eq!(s.time.months.len(), 24);
    assert!(s.time.months.iter().all(|m| m.photos == 0));
    assert_eq!((s.time.months[23].year, s.time.months[23].month), (2027, 1));
    assert_eq!((s.time.months[0].year, s.time.months[0].month), (2025, 2));
    assert_eq!(s.pipelines.metadata.total, 0);
    assert!(!s.pipelines.search.known);
    assert_eq!(s.db_bytes, 4096);
}

#[test]
fn totals_sources_time_and_pipelines_over_a_fixture() {
    let (_d, db) = open();
    let t = |y: i32, m: u8, d: i64| crate::catalog_stats::tests_ts(y, m, d);
    db.exec(move |c| {
        source(c, 1, "Online", "/mnt/a", Some(NOW - 3600));
        source(c, 2, "Away", "/mnt/b", Some(NOW - 90 * DAY));
        // source 1: 3 raw (one undated, unread), 2 jpeg, 1 heic; one missing raw
        photo(c, 1, "a.arw", "arw", 100, "present", Some(t(2019, 5, 3)), NOW - 2 * DAY, 1);
        photo(c, 1, "b.arw", "arw", 100, "present", Some(t(2019, 5, 20)), NOW - 10 * DAY, 1);
        photo(c, 1, "c.arw", "arw", 100, "present", None, NOW - DAY, 0);
        photo(c, 1, "d.jpg", "jpg", 10, "present", Some(t(2027, 1, 2)), NOW - 100 * DAY, 1);
        photo(c, 1, "e.jpeg", "jpeg", 10, "present", Some(t(2021, 12, 31)), NOW - 100 * DAY, 2);
        photo(c, 1, "f.heic", "heic", 50, "present", Some(t(2025, 6, 1)), NOW - 100 * DAY, 3);
        photo(c, 1, "g.arw", "arw", 100, "missing", Some(t(2000, 1, 1)), NOW - 100 * DAY, 1);
        // a bogus clock
        photo(c, 1, "h.jpg", "jpg", 10, "present", Some(0), NOW - 100 * DAY, 1);
        // source 2 (offline): 2 raw
        photo(c, 2, "x.dng", "dng", 200, "present", Some(t(2015, 8, 8)), NOW - 100 * DAY, 1);
        photo(c, 2, "y.dng", "dng", 200, "present", Some(t(2015, 8, 9)), NOW - 100 * DAY, 0);
        Ok(())
    })
    .unwrap();
    let live = Live {
        search: Some(AnalysisProgress { installed: true, enabled: true, pending: Some(3), running: 0, active: false, paused: false }),
        jobs_running: 2,
        ..Default::default()
    };
    let s = run(&db, &live);

    assert_eq!((s.totals.photos, s.totals.missing, s.totals.bytes), (9, 1, 780));
    assert_eq!((s.totals.raw, s.totals.jpeg, s.totals.other), (5, 3, 1));
    assert_eq!((s.totals.raw_bytes, s.totals.jpeg_bytes, s.totals.other_bytes), (700, 30, 50));
    assert_eq!((s.totals.sources, s.totals.online, s.totals.offline), (2, 1, 1));
    assert_eq!(s.jobs_running, 2);
    assert_eq!(s.types[0].ext, "arw");
    assert_eq!(s.types[0].class, "raw");
    assert!(s.types.iter().any(|t| t.ext == "heic" && t.class == "other" && t.photos == 1));

    let a = &s.sources[0];
    let b = &s.sources[1];
    assert_eq!((a.state.as_str(), a.photos, a.missing, a.bytes, a.raw, a.jpeg, a.other), ("online", 7, 1, 380, 3, 3, 1));
    assert_eq!((b.state.as_str(), b.photos, b.bytes, b.raw), ("offline", 2, 400, 2));
    assert_eq!(b.as_of, Some(NOW - 90 * DAY));

    // time: the bogus clock and the undated photo stay out of the charts
    let tm = &s.time;
    assert_eq!((tm.undated, tm.odd_dates), (1, 1));
    assert_eq!(tm.oldest, Some(t(2015, 8, 8)));
    assert_eq!(tm.newest, Some(t(2027, 1, 2)));
    assert_eq!(tm.years.first().map(|y| (y.year, y.photos)), Some((2015, 2)));
    assert_eq!(tm.years.last().map(|y| (y.year, y.photos)), Some((2027, 1)));
    assert_eq!(tm.years.len(), 13);
    assert_eq!(tm.years.iter().find(|y| y.year == 2019).unwrap().photos, 2);
    assert_eq!(tm.years.iter().find(|y| y.year == 2017).unwrap().photos, 0, "an empty year is a zero, not a gap");
    assert_eq!(tm.years.iter().map(|y| y.photos).sum::<i64>(), 9 - 1 - 1);
    assert_eq!(tm.months.iter().map(|m| m.photos).sum::<i64>(), 2, "June 2025 and January 2027");
    assert_eq!((tm.added_7d, tm.added_30d), (2, 3), "c.arw and a.arw are under 7 days; b.arw is within 30");

    // pipelines
    let p = &s.pipelines;
    assert_eq!((p.metadata.done, p.metadata.pending, p.metadata.failed), (5, 2, 1 + 1), "failed holds unparsed too");
    assert_eq!(p.metadata.done + p.metadata.pending + p.metadata.failed + p.metadata.not_scanned, p.metadata.total);
    assert_eq!((p.search.done, p.search.pending, p.search.known), (6, 3, true));
    assert!(p.search.enabled);
}

#[test]
fn a_search_count_not_available_is_reported_unknown_not_zero() {
    let (_d, db) = open();
    db.exec(move |c| {
        source(c, 1, "S", "/mnt/a", None);
        photo(c, 1, "a.jpg", "jpg", 1, "present", None, NOW, 0);
        Ok(())
    })
    .unwrap();
    let s = run(&db, &Live::default());
    assert_eq!(s.pipelines.search.total, 1);
    assert!(!s.pipelines.search.known);
    assert_eq!(s.sources[0].as_of, None);
    assert_eq!(s.pipelines.metadata.pending, 1);
}

#[test]
fn civil_dates_round_trip() {
    for (y, m, d) in [(1970, 1, 1), (2000, 2, 29), (2024, 12, 31), (2027, 1, 15)] {
        assert_eq!(ym_of(crate::catalog_stats::tests_ts(y, m, d)), (y, m));
    }
}

#[test]
fn the_photo_scan_uses_no_index_on_taken_at() {
    // every aggregate reads all rows, so no index on taken_at would be used: keep it that way unless a query appears that needs one
    let (_d, db) = open();
    let conn = db.read().unwrap();
    let plan: String = conn
        .prepare("EXPLAIN QUERY PLAN SELECT source_id, ext, status, strftime('%Y-%m', taken_at, 'unixepoch'), COUNT(*), SUM(size), MIN(taken_at), MAX(taken_at) FROM photos GROUP BY 1,2,3,4")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(3))
        .unwrap()
        .flatten()
        .collect::<Vec<_>>()
        .join(" | ");
    assert!(plan.contains("SCAN photos"), "{plan}");
}

#[test]
fn the_accelerator_folder_counts_from_its_local_copy() {
    let (_d, db) = open();
    db.exec(|c| {
        source(c, 1, "Card", "/mnt/a", Some(NOW - DAY));
        photo(c, 1, "a.jpg", "jpg", 100, "present", Some(tests_ts(2024, 5, 1)), NOW, 1);
        c.execute(
            "INSERT INTO sources(id,name,kind,volume_key,mount_path,rel_root,created_at) VALUES(2,'NAS','accelerator','accelerator','/mnt/nas','',1)",
            [],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
    .unwrap();
    let mirror = Connection::open_in_memory().unwrap();
    mirror
        .execute_batch(
            "CREATE TABLE photos(id INTEGER PRIMARY KEY, extension TEXT, size INTEGER, exif_taken_at TEXT);
             INSERT INTO photos(extension,size,exif_taken_at) VALUES('CR2',1000,'2019-01-11 15:11:53'),('.CR2',1000,'2019-02-01 10:00:00'),
                                                                   ('JPG',50,'2025-06-01 08:00:00'),('JPG',50,NULL);",
        )
        .unwrap();
    let conn = db.read().unwrap();
    let live = Live { now: NOW, schema: 3, ..Default::default() };
    let acc = Accelerator { mirror: &mirror, complete: true, synced_at: Some(NOW - 60) };
    let s = aggregate(&conn, &table(), &|_| None, &live, Some(&acc)).unwrap();
    // one photo of the source, four of the Accelerator: counted once each
    assert_eq!((s.totals.photos, s.totals.raw, s.totals.jpeg), (5, 2, 3));
    assert_eq!(s.totals.bytes, 2200);
    let nas = s.sources.iter().find(|r| r.id == 2).unwrap();
    assert_eq!((nas.kind.as_str(), nas.photos, nas.raw, nas.metadata_done, nas.metadata_pending), ("accelerator", 4, 2, 4, 0));
    assert_eq!(nas.last_scan, Some(NOW - 60));
    assert_eq!(s.types.iter().map(|t| (t.ext.as_str(), t.photos)).collect::<Vec<_>>(), vec![("jpg", 3), ("cr2", 2)]);
    assert_eq!(s.time.years.first().map(|y| y.year), Some(2019));
    assert_eq!(s.time.undated, 1);
    assert_eq!((s.pipelines.metadata.total, s.pipelines.metadata.done), (5, 5));
    // a copy still syncing: its photos are counted, not yet read
    let acc = Accelerator { complete: false, ..acc };
    let s = aggregate(&conn, &table(), &|_| None, &live, Some(&acc)).unwrap();
    assert_eq!((s.pipelines.metadata.done, s.pipelines.metadata.pending), (1, 4));
    // without the copy the row holds nothing, as before
    let s = aggregate(&conn, &table(), &|_| None, &live, None).unwrap();
    assert_eq!(s.totals.photos, 1);
}
