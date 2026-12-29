// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! One-time migration from legacy `search-cache.sqlite` into `catalog.sqlite` (schema v3).
//!
//! Imports `assets` -> `photos`, `variants`, `analyses` (preserving expensive
//! CLIP embeddings), and `render_failures`, skipping excluded directories and
//! the Immage Accelerator's folder. Once verified, deletes `search-cache.sqlite`
//! (and its WAL/SHM sidecars) and marks `meta['migrated_search_cache'] = '1'`.

use crate::catalog_container::{accelerator_overlap, KIND as ACCELERATOR};
use crate::catalog_db::{now_s, CatalogDb};
use crate::catalog_settings::{is_excluded, normalize_path};
use crate::catalog_sources::{availability, list_sources, system_uuid_of, MountTable};
use crate::clip_providers::path_within;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const LEGACY_FILE: &str = "search-cache.sqlite";
const META_KEY: &str = "migrated_search_cache";
const BATCH_SIZE: i64 = 500;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct MigrateStats {
    pub already_done: bool,
    pub assets_imported: u64,
    pub assets_skipped: u64,
    pub variants_imported: u64,
    pub analyses_imported: u64,
    pub failures_imported: u64,
    pub legacy_deleted: bool,
}

struct LegacyAsset {
    id: i64,
    path: String,
    original_fingerprint: String,
}

struct LegacyVariant {
    id: i64,
    copy_key: String,
    edited_fingerprint: String,
    capture_time_ns: Option<i64>,
    capture_time_raw: Option<String>,
    tz_offset: Option<i32>,
    metadata_json: Option<String>,
    metadata_refresh: i64,
}

struct LegacyAnalysis {
    variant_id: Option<i64>,
    subject: String,
    analysis_version: i64,
    model_version: String,
    embedding: Vec<u8>,
    analyzed_at: i64,
}

struct LegacyFailure {
    subject: String,
    owner_id: i64,
    fingerprint: String,
    analysis_version: i64,
    model_version: String,
    app_version: String,
    failed_at: i64,
}

struct Bundle {
    asset: LegacyAsset,
    source_id: Option<i64>,
    browsed_parent: Option<String>,
    rel_path: String,
    name: String,
    ext: String,
    media_kind: String,
    variants: Vec<LegacyVariant>,
    analyses: Vec<LegacyAnalysis>,
    failures: Vec<LegacyFailure>,
}

fn is_already_migrated(db: &CatalogDb) -> Result<bool, String> {
    let conn = db.read().map_err(|e| e.to_string())?;
    let val: Option<String> = conn
        .query_row("SELECT value FROM meta WHERE key=?1", [META_KEY], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(val.as_deref() == Some("1"))
}

fn mark_migrated(db: &CatalogDb) -> Result<(), String> {
    db.exec_priority(|c| {
        c.execute(
            "INSERT INTO meta(key,value) VALUES(?1,'1') ON CONFLICT(key) DO UPDATE SET value='1'",
            [META_KEY],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
}

fn source_roots(db: &CatalogDb) -> Result<Vec<(i64, PathBuf)>, String> {
    let conn = db.read().map_err(|e| e.to_string())?;
    let sources = list_sources(&conn).map_err(|e| e.to_string())?;
    let table = MountTable::current();
    let mut roots: Vec<(i64, PathBuf)> = sources
        .iter()
        .filter(|s| s.kind != ACCELERATOR)
        .filter_map(|s| {
            let root = crate::catalog_stats::root_of(s, &availability(&table, s, &system_uuid_of));
            if root.is_empty() {
                None
            } else {
                Some((s.id, normalize_path(Path::new(&root))))
            }
        })
        .collect();
    // Longest root first so nested sources match the most specific root.
    roots.sort_by_key(|a| std::cmp::Reverse(a.1.as_os_str().len()));
    Ok(roots)
}

fn ensure_dir_chain(tx: &rusqlite::Transaction, source_id: i64, dir_rel: &str) -> rusqlite::Result<i64> {
    if let Some(id) = tx
        .query_row("SELECT id FROM dirs WHERE source_id=?1 AND rel_path=?2", params![source_id, dir_rel], |r| r.get(0))
        .optional()?
    {
        return Ok(id);
    }
    let parent_id = if dir_rel.is_empty() {
        None
    } else {
        let parent_rel = dir_rel.rsplit_once('/').map_or("", |(p, _)| p);
        Some(ensure_dir_chain(tx, source_id, parent_rel)?)
    };
    tx.execute(
        "INSERT INTO dirs(source_id,parent_id,rel_path,status) VALUES(?1,?2,?3,'ok')",
        params![source_id, parent_id, dir_rel],
    )?;
    Ok(tx.last_insert_rowid())
}

fn ensure_browsed_source(tx: &rusqlite::Transaction, parent: &str, now: i64) -> rusqlite::Result<i64> {
    let volume_key = format!("browsed:{parent}");
    if let Some(id) = tx
        .query_row(
            "SELECT id FROM sources WHERE role='browsed' AND volume_key=?1 LIMIT 1",
            [&volume_key],
            |r| r.get(0),
        )
        .optional()?
    {
        return Ok(id);
    }
    let name = Path::new(parent)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| parent.to_string());
    tx.execute(
        "INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,scan_policy,state,role,created_at)
         VALUES(?1,'local',?2,?3,'','manual','never_indexed','browsed',?4)",
        params![name, volume_key, parent, now],
    )?;
    Ok(tx.last_insert_rowid())
}

fn detect_media_kind(variants: &[LegacyVariant]) -> String {
    for v in variants {
        if let Some(raw) = &v.metadata_json {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
                if val.get("media_kind").and_then(|m| m.as_str()) == Some("video") {
                    return "video".to_string();
                }
            }
        }
    }
    "photo".to_string()
}

fn delete_legacy_files(legacy: &Path) -> bool {
    let mut ok = true;
    if legacy.exists() && std::fs::remove_file(legacy).is_err() {
        ok = false;
    }
    for ext in ["sqlite-wal", "sqlite-shm"] {
        let side = legacy.with_extension(ext);
        if side.exists() {
            let _ = std::fs::remove_file(&side);
        }
    }
    ok
}

/// Runs the one-time migration from `<runtime>/search-cache.sqlite` into `db`.
pub fn migrate_legacy_search_cache(
    runtime: &Path,
    db: &CatalogDb,
    excluded: &[PathBuf],
    accelerator_root: Option<&Path>,
) -> Result<MigrateStats, String> {
    if is_already_migrated(db)? {
        return Ok(MigrateStats { already_done: true, ..Default::default() });
    }
    let legacy_path = runtime.join(LEGACY_FILE);
    if !legacy_path.exists() {
        mark_migrated(db)?;
        return Ok(MigrateStats::default());
    }

    let legacy = match Connection::open_with_flags(&legacy_path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(c) => c,
        Err(e) => {
            let permanent = matches!(
                e.sqlite_error_code(),
                Some(rusqlite::ErrorCode::NotADatabase | rusqlite::ErrorCode::DatabaseCorrupt)
            );
            if permanent {
                eprintln!("catalog migrate: {} is corrupt ({e}); skipping legacy import", legacy_path.display());
                mark_migrated(db)?;
                return Ok(MigrateStats::default());
            }
            return Err(format!("cannot open {}: {e}", legacy_path.display()));
        }
    };
    let has_assets: bool = legacy
        .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='assets')", [], |r| r.get(0))
        .unwrap_or(false);
    if !has_assets {
        mark_migrated(db)?;
        return Ok(MigrateStats::default());
    }
    let has_failures: bool = legacy
        .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='render_failures')", [], |r| r.get(0))
        .unwrap_or(false);

    // schema 7 (0.49.0) added metadata_refresh; before it, metadata without its text fields was not
    // known to need reading again, so it is marked here, as 0.49.0 did
    let has_refresh: bool = legacy
        .query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('variants') WHERE name='metadata_refresh')", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let refresh = if has_refresh {
        "metadata_refresh"
    } else {
        "metadata_json IS NOT NULL AND CASE WHEN json_valid(metadata_json) THEN json_type(metadata_json, '$.metadata') IS NULL ELSE 0 END"
    };
    let variants_sql = format!(
        "SELECT id, copy_key, edited_fingerprint, capture_time_ns, capture_time_raw,
                timezone_offset_seconds, metadata_json, {refresh}
         FROM variants WHERE asset_id=?1 ORDER BY id"
    );

    let roots = source_roots(db)?;
    let mut stats = MigrateStats::default();
    let mut after_id = 0i64;

    loop {
        let assets: Vec<LegacyAsset> = {
            let mut st = legacy
                .prepare("SELECT id, path, original_fingerprint FROM assets WHERE id > ?1 ORDER BY id LIMIT ?2")
                .map_err(|e| e.to_string())?;
            let rows = st
                .query_map(params![after_id, BATCH_SIZE], |r| {
                    Ok(LegacyAsset { id: r.get(0)?, path: r.get(1)?, original_fingerprint: r.get(2)? })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
        };
        if assets.is_empty() {
            break;
        }
        after_id = assets.last().unwrap().id;

        let mut bundles: Vec<Bundle> = Vec::with_capacity(assets.len());
        for asset in assets {
            let norm = normalize_path(Path::new(&asset.path));
            if !norm.is_absolute()
                || is_excluded(&norm, excluded)
                || accelerator_overlap(accelerator_root, &norm).is_some()
            {
                stats.assets_skipped += 1;
                continue;
            }
            let Some(name) = norm.file_name().map(|n| n.to_string_lossy().into_owned()).filter(|n| !n.is_empty()) else {
                stats.assets_skipped += 1;
                continue;
            };
            let ext = name.rsplit_once('.').map_or(String::new(), |(_, x)| x.to_ascii_lowercase());

            let (source_id, browsed_parent, rel_path) = if let Some((sid, root)) =
                roots.iter().find(|(_, r)| path_within(&norm, r))
            {
                let Ok(rel) = norm.strip_prefix(root) else {
                    stats.assets_skipped += 1;
                    continue;
                };
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                if rel_s.is_empty() {
                    stats.assets_skipped += 1;
                    continue;
                }
                (Some(*sid), None, rel_s)
            } else {
                let Some(parent) = norm.parent().map(|p| p.to_string_lossy().into_owned()).filter(|p| !p.is_empty()) else {
                    stats.assets_skipped += 1;
                    continue;
                };
                (None, Some(parent), name.clone())
            };

            let variants: Vec<LegacyVariant> = {
                let mut st = legacy
                    .prepare(&variants_sql)
                    .map_err(|e| e.to_string())?;
                let rows = st
                    .query_map([asset.id], |r| {
                        Ok(LegacyVariant {
                            id: r.get(0)?,
                            copy_key: r.get(1)?,
                            edited_fingerprint: r.get(2)?,
                            capture_time_ns: r.get(3)?,
                            capture_time_raw: r.get(4)?,
                            tz_offset: r.get(5)?,
                            metadata_json: r.get(6)?,
                            metadata_refresh: r.get(7)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
            };

            let analyses: Vec<LegacyAnalysis> = {
                let mut st = legacy
                    .prepare(
                        "SELECT variant_id, subject, analysis_version, model_version, embedding, analyzed_at
                         FROM analyses WHERE asset_id=?1",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = st
                    .query_map([asset.id], |r| {
                        Ok(LegacyAnalysis {
                            variant_id: r.get(0)?,
                            subject: r.get(1)?,
                            analysis_version: r.get(2)?,
                            model_version: r.get(3)?,
                            embedding: r.get(4)?,
                            analyzed_at: r.get(5)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?
            };

            let mut failures = Vec::new();
            if has_failures {
                let mut st = legacy
                    .prepare(
                        "SELECT subject, owner_id, fingerprint, analysis_version, model_version, app_version, failed_at
                         FROM render_failures WHERE subject='original' AND owner_id=?1",
                    )
                    .map_err(|e| e.to_string())?;
                for r in st
                    .query_map([asset.id], |r| {
                        Ok(LegacyFailure {
                            subject: r.get(0)?,
                            owner_id: r.get(1)?,
                            fingerprint: r.get(2)?,
                            analysis_version: r.get(3)?,
                            model_version: r.get(4)?,
                            app_version: r.get(5)?,
                            failed_at: r.get(6)?,
                        })
                    })
                    .map_err(|e| e.to_string())?
                {
                    failures.push(r.map_err(|e| e.to_string())?);
                }
                let mut st_v = legacy
                    .prepare(
                        "SELECT subject, owner_id, fingerprint, analysis_version, model_version, app_version, failed_at
                         FROM render_failures WHERE subject='edited' AND owner_id=?1",
                    )
                    .map_err(|e| e.to_string())?;
                for v in &variants {
                    for r in st_v
                        .query_map([v.id], |r| {
                            Ok(LegacyFailure {
                                subject: r.get(0)?,
                                owner_id: r.get(1)?,
                                fingerprint: r.get(2)?,
                                analysis_version: r.get(3)?,
                                model_version: r.get(4)?,
                                app_version: r.get(5)?,
                                failed_at: r.get(6)?,
                            })
                        })
                        .map_err(|e| e.to_string())?
                    {
                        failures.push(r.map_err(|e| e.to_string())?);
                    }
                }
            }

            let media_kind = detect_media_kind(&variants);
            bundles.push(Bundle {
                asset,
                source_id,
                browsed_parent,
                rel_path,
                name,
                ext,
                media_kind,
                variants,
                analyses,
                failures,
            });
        }

        if bundles.is_empty() {
            continue;
        }

        let (a_cnt, v_cnt, an_cnt, f_cnt) = db.exec(move |conn| {
            let e = |e: rusqlite::Error| e.to_string();
            let tx = conn.transaction().map_err(e)?;
            let now = now_s();
            let (mut a_cnt, mut v_cnt, mut an_cnt, mut f_cnt) = (0u64, 0u64, 0u64, 0u64);
            for b in bundles {
                let sid = match b.source_id {
                    Some(id) => id,
                    None => ensure_browsed_source(&tx, b.browsed_parent.as_deref().unwrap_or(""), now).map_err(e)?,
                };
                let dir_rel = b.rel_path.rsplit_once('/').map_or("", |(d, _)| d);
                let dir_id = ensure_dir_chain(&tx, sid, dir_rel).map_err(e)?;
                let known: Option<(i64, Option<String>)> = tx
                    .query_row(
                        "SELECT id,original_fingerprint FROM photos WHERE source_id=?1 AND rel_path=?2",
                        params![sid, b.rel_path],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(e)?;
                // its folder was opened before the import got here, and the file is not the one
                // these rows describe
                if known.as_ref().and_then(|(_, f)| f.as_ref()).is_some_and(|f| *f != b.asset.original_fingerprint) {
                    continue;
                }
                let photo_id: i64 = match known.map(|(id, _)| id) {
                    Some(id) => {
                        tx.execute(
                            "UPDATE photos SET original_fingerprint=COALESCE(original_fingerprint,?2), media_kind=?3 WHERE id=?1",
                            params![id, b.asset.original_fingerprint, b.media_kind],
                        )
                        .map_err(e)?;
                        id
                    }
                    None => {
                        tx.execute(
                            "INSERT INTO photos(source_id,dir_id,name,rel_path,ext,size,mtime_ns,status,discovered_at,seen_at,original_fingerprint,media_kind)
                             VALUES(?1,?2,?3,?4,?5,0,0,'present',?6,?6,?7,?8)",
                            params![sid, dir_id, b.name, b.rel_path, b.ext, now, b.asset.original_fingerprint, b.media_kind],
                        )
                        .map_err(e)?;
                        tx.last_insert_rowid()
                    }
                };
                a_cnt += 1;

                let mut variant_map: HashMap<i64, i64> = HashMap::new();
                for v in b.variants {
                    // edited since: what the open found is newer than this row and its analysis
                    let edited: Option<String> = tx
                        .query_row(
                            "SELECT edited_fingerprint FROM variants WHERE photo_id=?1 AND copy_key=?2",
                            params![photo_id, v.copy_key],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(e)?;
                    if edited.is_some_and(|f| f != v.edited_fingerprint) {
                        continue;
                    }
                    tx.execute(
                        "INSERT INTO variants(photo_id,copy_key,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset,metadata_json,metadata_refresh,updated_at)
                         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
                         ON CONFLICT(photo_id, copy_key) DO UPDATE SET
                           edited_fingerprint=excluded.edited_fingerprint,
                           capture_time_ns=COALESCE(excluded.capture_time_ns, variants.capture_time_ns),
                           capture_time_raw=COALESCE(excluded.capture_time_raw, variants.capture_time_raw),
                           tz_offset=COALESCE(excluded.tz_offset, variants.tz_offset),
                           metadata_json=COALESCE(excluded.metadata_json, variants.metadata_json),
                           metadata_refresh=excluded.metadata_refresh,
                           updated_at=excluded.updated_at",
                        params![
                            photo_id,
                            v.copy_key,
                            v.edited_fingerprint,
                            v.capture_time_ns,
                            v.capture_time_raw,
                            v.tz_offset,
                            v.metadata_json,
                            v.metadata_refresh,
                            now,
                        ],
                    )
                    .map_err(e)?;
                    let new_vid: i64 = tx
                        .query_row(
                            "SELECT id FROM variants WHERE photo_id=?1 AND copy_key=?2",
                            params![photo_id, v.copy_key],
                            |r| r.get(0),
                        )
                        .map_err(e)?;
                    variant_map.insert(v.id, new_vid);
                    v_cnt += 1;
                }

                for an in b.analyses {
                    let mapped_vid = match (an.subject.as_str(), an.variant_id) {
                        ("original", _) => None,
                        ("edited", Some(old_vid)) => {
                            let Some(&new_vid) = variant_map.get(&old_vid) else { continue };
                            Some(new_vid)
                        }
                        _ => continue,
                    };
                    let changed = tx
                        .execute(
                            "INSERT OR IGNORE INTO analyses(photo_id,variant_id,subject,analysis_version,model_version,embedding,analyzed_at)
                             VALUES(?1,?2,?3,?4,?5,?6,?7)",
                            params![photo_id, mapped_vid, an.subject, an.analysis_version, an.model_version, an.embedding, an.analyzed_at],
                        )
                        .map_err(e)?;
                    an_cnt += changed as u64;
                }

                for rf in b.failures {
                    let owner_id = match rf.subject.as_str() {
                        "original" => photo_id,
                        "edited" => {
                            let Some(&new_vid) = variant_map.get(&rf.owner_id) else { continue };
                            new_vid
                        }
                        _ => continue,
                    };
                    let changed = tx
                        .execute(
                            "INSERT OR IGNORE INTO render_failures(subject,owner_id,fingerprint,analysis_version,model_version,app_version,failed_at)
                             VALUES(?1,?2,?3,?4,?5,?6,?7)",
                            params![rf.subject, owner_id, rf.fingerprint, rf.analysis_version, rf.model_version, rf.app_version, rf.failed_at],
                        )
                        .map_err(e)?;
                    f_cnt += changed as u64;
                }
            }
            tx.commit().map_err(e)?;
            Ok((a_cnt, v_cnt, an_cnt, f_cnt))
        })?;
        stats.assets_imported += a_cnt;
        stats.variants_imported += v_cnt;
        stats.analyses_imported += an_cnt;
        stats.failures_imported += f_cnt;
    }

    drop(legacy);

    // Verify committed counts in catalog.sqlite before marking done and deleting the legacy DB.
    let verified = {
        let conn = db.read().map_err(|e| e.to_string())?;
        let variants_in_db: i64 = conn.query_row("SELECT COUNT(*) FROM variants", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        let analyses_in_db: i64 = conn.query_row("SELECT COUNT(*) FROM analyses", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        variants_in_db as u64 >= stats.variants_imported && analyses_in_db as u64 >= stats.analyses_imported
    };
    if !verified {
        return Err("legacy search cache migration verification failed; keeping search-cache.sqlite".into());
    }
    mark_migrated(db)?;
    stats.legacy_deleted = delete_legacy_files(&legacy_path);
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog_db::FILE as CATALOG_FILE;

    fn seed_legacy_v7(path: &Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE search_cache_meta(key TEXT PRIMARY KEY, value INTEGER NOT NULL);
             INSERT INTO search_cache_meta VALUES('schema_version', 7);
             CREATE TABLE assets(id INTEGER PRIMARY KEY AUTOINCREMENT, path TEXT NOT NULL UNIQUE, original_fingerprint TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 1);
             CREATE TABLE variants(id INTEGER PRIMARY KEY AUTOINCREMENT, asset_id INTEGER NOT NULL, copy_key TEXT NOT NULL DEFAULT '', edited_fingerprint TEXT NOT NULL, capture_time_ns INTEGER, capture_time_raw TEXT, timezone_offset_seconds INTEGER, metadata_json TEXT, metadata_refresh INTEGER NOT NULL DEFAULT 0, UNIQUE(asset_id, copy_key));
             CREATE TABLE analyses(asset_id INTEGER NOT NULL, variant_id INTEGER, subject TEXT NOT NULL, analysis_version INTEGER NOT NULL, model_version TEXT NOT NULL, embedding BLOB NOT NULL, analyzed_at INTEGER NOT NULL DEFAULT 1);
             CREATE TABLE render_failures(subject TEXT NOT NULL, owner_id INTEGER NOT NULL, fingerprint TEXT NOT NULL, analysis_version INTEGER NOT NULL, model_version TEXT NOT NULL, app_version TEXT NOT NULL, failed_at INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(subject, owner_id));

             INSERT INTO assets(id, path, original_fingerprint) VALUES
               (1, '/photos/2026/keep.jpg', 'orig-1'),
               (2, '/photos/Exports/skip.jpg', 'o-ex'),
               (3, '/mnt/accel/a.jpg', 'o-acc');
             INSERT INTO variants(id, asset_id, copy_key, edited_fingerprint, capture_time_ns, capture_time_raw, timezone_offset_seconds, metadata_json) VALUES
               (10, 1, '', 'edit-1', 123, '2026:01:01 12:00:00', 0, '{\"path\":\"/photos/2026/keep.jpg\",\"version\":0}'),
               (11, 1, 'version:1', 'edit-2', 123, '2026:01:01 12:00:00', 0, '{\"path\":\"/photos/2026/keep.jpg\",\"version\":1}'),
               (12, 2, '', 'e-ex', NULL, NULL, NULL, NULL),
               (13, 3, '', 'e-acc', NULL, NULL, NULL, NULL);
             INSERT INTO analyses(asset_id, variant_id, subject, analysis_version, model_version, embedding) VALUES
               (1, NULL, 'original', 1, 'm1', X'01020304'),
               (1, 11, 'edited', 1, 'm1', X'05060708'),
               (2, NULL, 'original', 1, 'm1', X'09090909'),
               (3, NULL, 'original', 1, 'm1', X'08080808');
             INSERT INTO render_failures(subject, owner_id, fingerprint, analysis_version, model_version, app_version) VALUES
               ('edited', 10, 'edit-1', 1, 'm1', '0.53.0');",
        )
        .unwrap();
    }

    #[test]
    fn migrates_variants_analyses_and_failures_skips_excluded_and_deletes_legacy() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = dir.path();

        // Seed a real v7 search-cache.sqlite
        seed_legacy_v7(&runtime.join(LEGACY_FILE));
        assert!(runtime.join(LEGACY_FILE).exists());

        // Open catalog.sqlite with one explicit source for /photos
        let db = CatalogDb::open(&runtime.join(CATALOG_FILE)).unwrap();
        db.exec(|c| {
            c.execute(
                "INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,created_at) VALUES('Photos','local','uuid:p','/photos','',1)",
                [],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
        })
        .unwrap();

        let excluded = vec![PathBuf::from("/photos/Exports")];
        let stats = migrate_legacy_search_cache(runtime, &db, &excluded, Some(Path::new("/mnt/accel"))).unwrap();
        assert!(!stats.already_done);
        assert_eq!(stats.assets_imported, 1);
        assert_eq!(stats.assets_skipped, 2);
        assert_eq!(stats.variants_imported, 2);
        assert_eq!(stats.analyses_imported, 2);
        assert_eq!(stats.failures_imported, 1);
        assert!(stats.legacy_deleted);
        assert!(!runtime.join(LEGACY_FILE).exists(), "legacy DB deleted after verification");

        let conn = db.read().unwrap();
        let photo_rel: String = conn.query_row("SELECT rel_path FROM photos", [], |r| r.get(0)).unwrap();
        assert_eq!(photo_rel, "2026/keep.jpg");
        let orig_emb: Vec<u8> = conn
            .query_row("SELECT embedding FROM analyses WHERE subject='original'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(orig_emb, vec![1u8, 2, 3, 4]);
        let edit_emb: Vec<u8> = conn
            .query_row("SELECT embedding FROM analyses WHERE subject='edited'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(edit_emb, vec![5u8, 6, 7, 8]);
        let fail_cnt: i64 = conn.query_row("SELECT COUNT(*) FROM render_failures", [], |r| r.get(0)).unwrap();
        assert_eq!(fail_cnt, 1);

        // Second call is an idempotent no-op
        let second = migrate_legacy_search_cache(runtime, &db, &excluded, Some(Path::new("/mnt/accel"))).unwrap();
        assert!(second.already_done);
    }

    fn one<T: rusqlite::types::FromSql>(db: &CatalogDb, sql: &str) -> T {
        db.read().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn without_a_legacy_file_it_only_marks_itself_done() {
        let dir = tempfile::tempdir().unwrap();
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        let first = migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert_eq!(first, MigrateStats::default());
        assert!(migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap().already_done);
    }

    #[test]
    fn an_unreadable_legacy_file_does_not_stop_the_app_and_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        std::fs::write(&legacy, b"not a sqlite database").unwrap();
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        let got = migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert_eq!((got.assets_imported, got.legacy_deleted), (0, false));
        assert!(legacy.exists(), "only a verified import deletes the file");
    }

    #[test]
    fn a_folder_outside_the_index_is_found_by_its_path_after_the_import() {
        let dir = tempfile::tempdir().unwrap();
        seed_legacy_v7(&dir.path().join(LEGACY_FILE));
        let db = std::sync::Arc::new(CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap());
        let got = migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert_eq!((got.assets_imported, got.analyses_imported), (3, 4));
        // a browsed folder is not one the user added
        assert_eq!(list_sources(&db.read().unwrap()).unwrap().len(), 0);
        let cache = crate::catalog_index::CatalogIndex::from_catalog(db.clone(), Vec::new(), None);
        let v = cache.variant("/photos/2026/keep.jpg", "version:1").unwrap().unwrap();
        assert_eq!(cache.analysis(v.id, "edited", 1, "m1").unwrap(), Some(vec![5, 6, 7, 8]));
        assert_eq!(v.capture_time_raw.as_deref(), Some("2026:01:01 12:00:00"));
        // opening the folder with nothing changed keeps the analyses
        let again = cache.upsert_variant("/photos/2026/keep.jpg", "version:1", "orig-1", "edit-2", None, None, None).unwrap();
        assert_eq!(again.id, v.id);
        assert_eq!(cache.analysis(v.id, "original", 1, "m1").unwrap(), Some(vec![1, 2, 3, 4]));
    }

    #[test]
    fn a_photo_the_index_already_has_gets_its_analyses_on_that_row() {
        let dir = tempfile::tempdir().unwrap();
        seed_legacy_v7(&dir.path().join(LEGACY_FILE));
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        db.exec(|c| {
            c.execute_batch(
                "INSERT INTO sources(id,name,kind,volume_key,mount_path,rel_root,created_at) VALUES(1,'P','local','uuid:p','/photos','',1);
                 INSERT INTO dirs(id,source_id,parent_id,rel_path) VALUES(1,1,NULL,''),(2,1,1,'2026');
                 INSERT INTO photos(id,source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at,rating)
                   VALUES(9,1,2,'keep.jpg','2026/keep.jpg','jpg',10,1,1,1,4);",
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
        migrate_legacy_search_cache(dir.path(), &db, &[PathBuf::from("/photos/Exports")], Some(Path::new("/mnt/accel"))).unwrap();
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM photos"), 1);
        assert_eq!(one::<i64>(&db, "SELECT rating FROM photos WHERE id=9"), 4);
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM analyses WHERE photo_id=9"), 2);
    }

    #[test]
    fn an_import_stopped_half_way_finishes_on_the_next_start() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        seed_legacy_v7(&legacy);
        let kept = std::fs::read(&legacy).unwrap();
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        // as if Immage was closed after the rows were stored and before the end was noted
        std::fs::write(&legacy, kept).unwrap();
        db.exec(|c| c.execute("DELETE FROM meta WHERE key=?1", [META_KEY]).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        let got = migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert!(got.legacy_deleted && !legacy.exists());
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM photos"), 3);
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM variants"), 4);
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM analyses"), 4);
    }

    #[test]
    fn a_large_cache_is_imported_past_a_batch_that_is_all_excluded() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        seed_legacy_v7(&legacy);
        Connection::open(&legacy).unwrap().execute_batch(
            "DELETE FROM render_failures; DELETE FROM analyses; DELETE FROM variants; DELETE FROM assets;
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1700)
               INSERT INTO assets(id,path,original_fingerprint)
               SELECT i, CASE WHEN i<=1000 THEN '/photos/Exports/' ELSE '/photos/Keep/' END || i || '.jpg', 'o'||i FROM n;
             INSERT INTO variants(asset_id,edited_fingerprint) SELECT id,'e'||id FROM assets;
             INSERT INTO analyses(asset_id,variant_id,subject,analysis_version,model_version,embedding)
               SELECT id,NULL,'original',1,'m1',X'01' FROM assets;",
        ).unwrap();
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        let got = migrate_legacy_search_cache(dir.path(), &db, &[PathBuf::from("/photos/Exports")], None).unwrap();
        assert_eq!((got.assets_skipped, got.assets_imported, got.analyses_imported), (1000, 700, 700));
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM analyses"), 700);
    }

    #[test]
    fn a_cache_from_before_0_49_keeps_its_analyses() {
        // 0.46 to 0.48 wrote schema 6, without metadata_refresh
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        seed_legacy_v7(&legacy);
        Connection::open(&legacy).unwrap().execute_batch(
            "ALTER TABLE variants DROP COLUMN metadata_refresh;
             UPDATE search_cache_meta SET value=6 WHERE key='schema_version';",
        ).unwrap();
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        let got = migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert_eq!(got.analyses_imported, 4);
        assert!(got.legacy_deleted);
    }

    #[test]
    fn an_analysis_of_a_photo_that_changed_since_is_not_imported() {
        let dir = tempfile::tempdir().unwrap();
        seed_legacy_v7(&dir.path().join(LEGACY_FILE));
        let db = std::sync::Arc::new(CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap());
        // the folder was opened before the import got to it, and the file is another picture by now
        let cache = crate::catalog_index::CatalogIndex::from_catalog(db.clone(), Vec::new(), None);
        let v = cache.upsert_variant("/photos/2026/keep.jpg", "", "orig-new", "edit-new", None, None, None).unwrap();
        migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert_eq!(cache.analysis(v.id, "original", 1, "m1").unwrap(), None);
        assert_eq!(cache.variant("/photos/2026/keep.jpg", "").unwrap().unwrap().edited_fingerprint, "edit-new");
    }

    #[test]
    fn an_edit_since_keeps_its_version_and_only_the_original_s_analysis_is_imported() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        seed_legacy_v7(&legacy);
        let original: String = Connection::open(&legacy).unwrap()
            .query_row("SELECT original_fingerprint FROM assets WHERE id=1", [], |r| r.get(0)).unwrap();
        let db = std::sync::Arc::new(CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap());
        let cache = crate::catalog_index::CatalogIndex::from_catalog(db.clone(), Vec::new(), None);
        let v = cache.upsert_variant("/photos/2026/keep.jpg", "", &original, "edit-new", None, None, None).unwrap();
        migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert_eq!(cache.variant("/photos/2026/keep.jpg", "").unwrap().unwrap().edited_fingerprint, "edit-new");
        assert_eq!(cache.analysis(v.id, "edited", 1, "m1").unwrap(), None);
        assert!(cache.analysis(v.id, "original", 1, "m1").unwrap().is_some());
    }

    #[test]
    fn a_folder_added_after_the_import_keeps_its_analyses() {
        // a drive that was not connected at the first start: its photos are imported as browsed
        // ones, and the folder joins the index once the drive is back
        let dir = tempfile::tempdir().unwrap();
        let photos = std::fs::canonicalize(dir.path()).unwrap().join("Drive");
        std::fs::create_dir_all(photos.join("2026")).unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        seed_legacy_v7(&legacy);
        Connection::open(&legacy).unwrap()
            .execute("UPDATE assets SET path=?1 WHERE id=1", [photos.join("2026/keep.jpg").to_str().unwrap()]).unwrap();
        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        crate::catalog_sources::add_source(&db, &photos, &Default::default()).unwrap();
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM analyses a JOIN photos p ON p.id=a.photo_id WHERE p.name='keep.jpg'"), 2);
    }

    #[test]
    fn duplicate_normalized_paths_with_distinct_copies_merge_and_preserve_video_and_original_failures() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join(LEGACY_FILE);
        seed_legacy_v7(&legacy);
        Connection::open(&legacy)
            .unwrap()
            .execute_batch(
                "DELETE FROM render_failures; DELETE FROM analyses; DELETE FROM variants; DELETE FROM assets;
                 INSERT INTO assets(id, path, original_fingerprint) VALUES
                   (1, '/photos/2026/./clip.mp4', 'orig-v'),
                   (2, '/photos/2026/clip.mp4', 'orig-v');
                 INSERT INTO variants(id, asset_id, copy_key, edited_fingerprint, metadata_json) VALUES
                   (10, 1, '', 'edit-0', '{\"media_kind\":\"video\"}'),
                   (20, 2, 'version:1', 'edit-1', '{\"media_kind\":\"video\"}');
                 INSERT INTO analyses(asset_id, variant_id, subject, analysis_version, model_version, embedding) VALUES
                   (1, NULL, 'original', 1, 'm1', X'0102'),
                   (2, 20, 'edited', 1, 'm1', X'0304');
                 INSERT INTO render_failures(subject, owner_id, fingerprint, analysis_version, model_version, app_version) VALUES
                   ('original', 1, 'orig-v', 1, 'm1', '0.53.0');",
            )
            .unwrap();

        let db = CatalogDb::open(&dir.path().join(CATALOG_FILE)).unwrap();
        let stats = migrate_legacy_search_cache(dir.path(), &db, &[], None).unwrap();
        assert!(stats.legacy_deleted);
        assert_eq!((stats.variants_imported, stats.analyses_imported, stats.failures_imported), (2, 2, 1));
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM photos"), 1);
        assert_eq!(one::<String>(&db, "SELECT media_kind FROM photos"), "video");
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM variants"), 2);
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM analyses"), 2);
        assert_eq!(one::<i64>(&db, "SELECT COUNT(*) FROM render_failures WHERE subject='original'"), 1);
    }
}
