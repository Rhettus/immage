// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Variant metadata, warm folder-read cache, and CLIP analysis access over
//! `catalog.sqlite` (`CatalogDb`, schema v3).
//!
//! All reads open independent WAL read-only connections (`CatalogDb::read`),
//! so Find, Facets, Statistics, warm folder opens, and embedding lookups never
//! serialize against background writes. Interactive writes go through
//! `CatalogDb::exec_priority` so they preempt queued scan batches.
//!
//! Excluded directories and the Immage Accelerator's folder are strictly
//! rejected on writes (nothing persisted to `catalog.sqlite`).

use crate::catalog_container::{accelerator_overlap, KIND as ACCELERATOR};
use crate::catalog_db::{now_s, CatalogDb};
use crate::catalog_settings::{is_excluded, normalize_path};
use crate::catalog_sources::join_path;
use crate::clip_providers::path_within;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

// a photo the engine could not decode is tried again by another Immage
// version (another darktable), or after this long in case the failure passes
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const RENDER_FAILURE_RETRY: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 3600);

/// A stable catalog-owned identity for one source file (`photos.id`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Asset {
    pub id: i64,
    pub path: String,
    pub original_fingerprint: String,
}

/// The FROM and WHERE of a pending analysis, shared by `pending_analyses` and
/// `pending_analysis_paths` so the count and the work never disagree.
// a failure of the 'edited' subject stops only that version's analysis; one of
// the 'original' is a file the engine cannot open, and stops all work on it
macro_rules! pending_analysis_from {
    () => {
        "FROM variants v JOIN photos p ON p.id=v.photo_id
          LEFT JOIN analyses e ON e.variant_id=v.id AND e.subject='edited' AND e.analysis_version=?3 AND e.model_version=?4
          LEFT JOIN render_failures fe ON fe.subject='edited' AND fe.owner_id=v.id AND fe.fingerprint=v.edited_fingerprint AND fe.analysis_version=?3 AND fe.model_version=?4 AND fe.app_version=?5 AND fe.failed_at>unixepoch()-?6
          LEFT JOIN render_failures fo ON fo.subject='original' AND fo.owner_id=p.id AND fo.fingerprint=p.original_fingerprint AND fo.analysis_version=?3 AND fo.model_version=?4 AND fo.app_version=?5 AND fo.failed_at>unixepoch()-?6
          WHERE v.id>?1 AND p.status='present' AND p.media_kind != 'video'
            AND (CASE WHEN json_valid(v.metadata_json) THEN json_extract(v.metadata_json, '$.media_kind') END) IS NOT 'video'
            AND fo.owner_id IS NULL
            AND (v.metadata_json IS NULL OR v.metadata_refresh OR (e.embedding IS NULL AND fe.owner_id IS NULL))"
    };
}

#[derive(Clone)]
pub struct PendingAnalysis {
    pub variant_id: i64,
    pub asset_id: i64,
    pub path: String,
    pub copy_key: String,
    pub original: String,
    pub edited: String,
    pub needs_metadata: bool,
    pub needs_edited: bool,
}

/// One photo version for `CatalogIndex::upsert_metadata_batch`.
pub struct BatchItem<'a> {
    pub path: &'a str,
    pub copy_key: &'a str,
    pub original: &'a str,
    pub edited: &'a str,
    pub capture_time_ns: Option<i64>,
    pub capture_time_raw: Option<&'a str>,
    pub timezone_offset_seconds: Option<i32>,
    /// Stored only if the fingerprints are still current.
    pub metadata: Option<&'a str>,
}

/// One original or virtual-copy editing state of a photo.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Variant {
    pub id: i64,
    pub asset_id: i64,
    pub copy_key: String,
    pub edited_fingerprint: String,
    pub capture_time_ns: Option<i64>,
    pub capture_time_raw: Option<String>,
    pub timezone_offset_seconds: Option<i32>,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct RootStatus {
    pub path: String,
    pub mount: Option<String>,
    pub state: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct Counts {
    pub assets: i64,
    pub variants: i64,
    pub metadata: i64,
    pub analyses: i64,
    pub analysed_photos: i64,
}

pub struct Candidate {
    pub asset_id: i64,
    pub variant_id: i64,
    pub path: String,
    pub copy_key: String,
    pub capture_raw: Option<String>,
    pub metadata: Option<String>,
    pub embedding: Option<Vec<u8>>,
}

/// A variant's copy key, original fingerprint, edited fingerprint and metadata JSON.
pub type VariantMetadata = (String, String, String, String);

/// Search, warm-metadata, and CLIP analysis facade backed by `CatalogDb`.
pub struct CatalogIndex {
    db: Arc<CatalogDb>,
    excluded: RwLock<Vec<PathBuf>>,
    accelerator: RwLock<Option<PathBuf>>,
    #[cfg(test)]
    _temp: Option<tempfile::TempDir>,
}

// ---- path <-> (source_id, rel_path) helpers -------------------------------

/// Loads non-accelerator sources as `(id, normalized_root, raw_root)` sorted longest-root-first.
/// Resolves real sources through `catalog_sources::availability` so btrfs subvolumes
/// and remounted drives map to their actual filesystem paths.
fn load_source_roots(conn: &Connection) -> Result<Vec<(i64, PathBuf, String)>, String> {
    let sources = crate::catalog_sources::list_all_sources(conn)?;
    let table = crate::catalog_sources::MountTable::current();
    let uuid_of = crate::catalog_sources::cached_uuid_lookup(&table);
    let mut roots: Vec<(i64, PathBuf, String)> = sources
        .into_iter()
        .filter(|s| s.kind != ACCELERATOR)
        .filter_map(|s| {
            let root = if s.volume_key.starts_with("browsed:") {
                s.mount_path.clone().unwrap_or_default()
            } else {
                let avail = crate::catalog_sources::availability(&table, &s, &uuid_of);
                crate::catalog_stats::root_of(&s, &avail)
            };
            (!root.is_empty()).then(|| {
                let norm = normalize_path(Path::new(&root));
                (s.id, norm, root)
            })
        })
        .collect();
    roots.sort_by_key(|a| std::cmp::Reverse(a.1.as_os_str().len()));
    Ok(roots)
}

fn root_map(conn: &Connection) -> Result<HashMap<i64, String>, String> {
    Ok(load_source_roots(conn)?.into_iter().map(|(id, _, raw)| (id, raw)).collect())
}

fn find_photo_id_with_roots(
    conn: &Connection,
    path: &str,
    roots: &[(i64, PathBuf, String)],
) -> Result<Option<i64>, String> {
    let norm = normalize_path(Path::new(path));
    for (sid, root, _) in roots {
        if path_within(&norm, root) {
            if let Ok(rel) = norm.strip_prefix(root) {
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                if rel_s.is_empty() {
                    continue;
                }
                if let Some(id) = conn
                    .query_row(
                        "SELECT id FROM photos WHERE source_id=?1 AND rel_path=?2",
                        params![sid, rel_s],
                        |r| r.get::<_, i64>(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                {
                    return Ok(Some(id));
                }
            }
        }
    }
    Ok(None)
}

/// Finds an existing `(source_id, rel_path)` for `path` without creating any rows.
fn find_photo_id(conn: &Connection, path: &str) -> Result<Option<i64>, String> {
    let roots = load_source_roots(conn)?;
    find_photo_id_with_roots(conn, path, &roots)
}

pub(crate) fn ensure_dir_chain(conn: &Connection, source_id: i64, dir_rel: &str) -> Result<i64, String> {
    if let Some(id) = conn
        .query_row("SELECT id FROM dirs WHERE source_id=?1 AND rel_path=?2", params![source_id, dir_rel], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    let parent_id = if dir_rel.is_empty() {
        None
    } else {
        let parent_rel = dir_rel.rsplit_once('/').map_or("", |(p, _)| p);
        Some(ensure_dir_chain(conn, source_id, parent_rel)?)
    };
    conn.execute(
        "INSERT INTO dirs(source_id,parent_id,rel_path,status) VALUES(?1,?2,?3,'ok')",
        params![source_id, parent_id, dir_rel],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

fn ensure_browsed_source(conn: &Connection, parent: &str) -> Result<i64, String> {
    let volume_key = format!("browsed:{parent}");
    if let Some(id) = conn
        .query_row(
            "SELECT id FROM sources WHERE role='browsed' AND volume_key=?1 LIMIT 1",
            [&volume_key],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    let name = Path::new(parent)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| parent.to_string());
    conn.execute(
        "INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,scan_policy,state,role,created_at)
         VALUES(?1,'local',?2,?3,'','manual','never_indexed','browsed',?4)",
        params![name, volume_key, parent, now_s()],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Resolves `path` to `(source_id, rel_path, name, ext)`, creating a `browsed`
/// source for its parent directory if no existing source covers it.
fn resolve_or_create_source_with_roots(
    conn: &Connection,
    path: &str,
    roots: &mut Vec<(i64, PathBuf, String)>,
) -> Result<(i64, String, String, String), String> {
    let norm = normalize_path(Path::new(path));
    let name = norm
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| format!("invalid photo path: {path}"))?;
    let ext = name.rsplit_once('.').map_or(String::new(), |(_, x)| x.to_ascii_lowercase());
    for (sid, root, _) in roots.iter() {
        if path_within(&norm, root) {
            if let Ok(rel) = norm.strip_prefix(root) {
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                if !rel_s.is_empty() {
                    return Ok((*sid, rel_s, name, ext));
                }
            }
        }
    }
    let parent = norm
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| "/".to_string());
    let sid = ensure_browsed_source(conn, &parent)?;
    let norm_parent = normalize_path(Path::new(&parent));
    if !roots.iter().any(|(id, _, _)| *id == sid) {
        roots.push((sid, norm_parent, parent));
        roots.sort_by_key(|a| std::cmp::Reverse(a.1.as_os_str().len()));
    }
    Ok((sid, name.clone(), name, ext))
}

fn resolve_or_create_source(conn: &Connection, path: &str) -> Result<(i64, String, String, String), String> {
    let mut roots = load_source_roots(conn)?;
    resolve_or_create_source_with_roots(conn, path, &mut roots)
}

fn photo_abs_path(roots: &HashMap<i64, String>, source_id: i64, rel_path: &str) -> String {
    roots.get(&source_id).map_or_else(|| rel_path.to_string(), |r| join_path(r, rel_path))
}

impl CatalogIndex {
    /// Wraps an existing shared `CatalogDb` handle (the production path).
    pub fn from_catalog(db: Arc<CatalogDb>, excluded: Vec<PathBuf>, accelerator: Option<PathBuf>) -> Self {
        Self {
            db,
            excluded: RwLock::new(excluded),
            accelerator: RwLock::new(accelerator),
            #[cfg(test)]
            _temp: None,
        }
    }

    /// Opens a standalone `CatalogDb` at `path` (used by unit tests).
    #[allow(dead_code)]
    pub fn open(path: &Path) -> Result<Self, String> {
        let (db, _) = CatalogDb::open_or_recover(path).map_err(|e| e.to_string())?;
        Ok(Self::from_catalog(Arc::new(db), Vec::new(), None))
    }

    #[allow(dead_code)]
    pub fn set_exclusions(&self, excluded: Vec<PathBuf>) {
        *self.excluded.write().unwrap_or_else(|e| e.into_inner()) = excluded;
    }

    #[allow(dead_code)]
    pub fn set_accelerator(&self, accelerator: Option<PathBuf>) {
        *self.accelerator.write().unwrap_or_else(|e| e.into_inner()) = accelerator;
    }

    #[allow(dead_code)]
    pub fn catalog(&self) -> &Arc<CatalogDb> {
        &self.db
    }

    pub(crate) fn is_blocked_path(&self, path: &str) -> bool {
        let p = Path::new(path);
        let ex = self.excluded.read().unwrap_or_else(|e| e.into_inner());
        if is_excluded(p, &ex) {
            return true;
        }
        let acc = self.accelerator.read().unwrap_or_else(|e| e.into_inner());
        accelerator_overlap(acc.as_deref(), p).is_some()
    }

    /// Register a path and its original/edited fingerprints. A fingerprint
    /// change drops only analyses for that version; stable IDs survive refresh.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_variant(
        &self,
        path: &str,
        copy_key: &str,
        original_fingerprint: &str,
        edited_fingerprint: &str,
        capture_time_ns: Option<i64>,
        capture_time_raw: Option<&str>,
        timezone_offset_seconds: Option<i32>,
    ) -> Result<Variant, String> {
        if self.is_blocked_path(path) {
            return Err("path is excluded from the Library Index".into());
        }
        let path = path.to_string();
        let copy_key = copy_key.to_string();
        let original = original_fingerprint.to_string();
        let edited = edited_fingerprint.to_string();
        let raw = capture_time_raw.map(str::to_string);
        self.db.exec_priority(move |conn| {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            let variant = Self::upsert_in(
                &tx,
                &path,
                &copy_key,
                &original,
                &edited,
                capture_time_ns,
                raw.as_deref(),
                timezone_offset_seconds,
            )?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(variant)
        })
    }

    /// Register many variants, and store their metadata where still current,
    /// in one high-priority transaction. Excluded and Accelerator paths are
    /// skipped (`None`).
    pub fn upsert_metadata_batch(&self, items: &[BatchItem<'_>]) -> Result<Vec<Option<Variant>>, String> {
        self.upsert_batch(items, true)
    }

    /// As `upsert_metadata_batch`, behind the writes a user waits for.
    pub fn upsert_metadata_in_background(&self, items: &[BatchItem<'_>]) -> Result<Vec<Option<Variant>>, String> {
        self.upsert_batch(items, false)
    }

    /// The Library Index's sources that hold photos of this computer's own index.
    pub fn indexed_sources(&self) -> Result<Vec<i64>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let sources = crate::catalog_sources::list_sources(&conn)?;
        Ok(sources.into_iter().filter(|s| s.kind != ACCELERATOR && s.enabled).map(|s| s.id).collect())
    }

    /// The folders a scan found in a source: `(dir_id, path)`.
    pub fn source_dirs(&self, source_id: i64) -> Result<Vec<(i64, String)>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let Some(root) = roots.get(&source_id) else { return Ok(Vec::new()) };
        let mut q = conn
            .prepare("SELECT id,rel_path FROM dirs WHERE source_id=?1 AND status != 'gone' ORDER BY rel_path")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([source_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        rows.map(|r| r.map(|(id, rel)| (id, if rel.is_empty() { root.clone() } else { join_path(root, &rel) })).map_err(|e| e.to_string()))
            .collect()
    }

    /// What is known of a folder's photos: file name, copy key, `(original, edited)` fingerprints.
    #[allow(clippy::type_complexity)]
    pub fn dir_versions(&self, dir_id: i64) -> Result<HashMap<String, HashMap<String, (String, String)>>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let mut q = conn
            .prepare(
                "SELECT p.name,v.copy_key,COALESCE(p.original_fingerprint,''),v.edited_fingerprint
                 FROM photos p JOIN variants v ON v.photo_id=p.id WHERE p.dir_id=?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([dir_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| e.to_string())?;
        let mut out: HashMap<String, HashMap<String, (String, String)>> = HashMap::new();
        for row in rows {
            let (name, key, original, edited) = row.map_err(|e| e.to_string())?;
            out.entry(name).or_default().insert(key, (original, edited));
        }
        Ok(out)
    }

    fn upsert_batch(&self, items: &[BatchItem<'_>], priority: bool) -> Result<Vec<Option<Variant>>, String> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        struct OwnedItem {
            blocked: bool,
            path: String,
            copy_key: String,
            original: String,
            edited: String,
            capture_time_ns: Option<i64>,
            capture_time_raw: Option<String>,
            timezone_offset_seconds: Option<i32>,
            metadata: Option<String>,
        }
        let owned: Vec<OwnedItem> = items
            .iter()
            .map(|i| OwnedItem {
                blocked: self.is_blocked_path(i.path),
                path: i.path.to_string(),
                copy_key: i.copy_key.to_string(),
                original: i.original.to_string(),
                edited: i.edited.to_string(),
                capture_time_ns: i.capture_time_ns,
                capture_time_raw: i.capture_time_raw.map(str::to_string),
                timezone_offset_seconds: i.timezone_offset_seconds,
                metadata: i.metadata.map(str::to_string),
            })
            .collect();
        let write = move |conn: &mut Connection| {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            let mut roots = load_source_roots(&tx)?;
            let mut out = Vec::with_capacity(owned.len());
            for item in owned {
                if item.blocked {
                    out.push(None);
                    continue;
                }
                tx.execute_batch("SAVEPOINT item").map_err(|e| e.to_string())?;
                let done = Self::upsert_in_with_roots(
                    &tx,
                    &mut roots,
                    &item.path,
                    &item.copy_key,
                    &item.original,
                    &item.edited,
                    item.capture_time_ns,
                    item.capture_time_raw.as_deref(),
                    item.timezone_offset_seconds,
                )
                .and_then(|variant| {
                    if let Some(json) = &item.metadata {
                        if let Ok(val) = serde_json::from_str::<serde_json::Value>(json) {
                            if val.get("media_kind").and_then(|m| m.as_str()) == Some("video") {
                                let _ = tx.execute(
                                    "UPDATE photos SET media_kind='video' WHERE id=?1 AND media_kind != 'video'",
                                    [variant.asset_id],
                                );
                            }
                        }
                        tx.execute(
                            "UPDATE variants SET metadata_json=?4,metadata_refresh=0,updated_at=unixepoch()
                             WHERE id=?1 AND edited_fingerprint=?3
                             AND (metadata_json IS NOT ?4 OR metadata_refresh)
                             AND photo_id IN (SELECT id FROM photos WHERE original_fingerprint=?2)",
                            params![variant.id, item.original, item.edited, json],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    Ok(variant)
                });
                match done {
                    Ok(variant) => {
                        tx.execute_batch("RELEASE item").map_err(|e| e.to_string())?;
                        out.push(Some(variant));
                    }
                    Err(_) => {
                        tx.execute_batch("ROLLBACK TO item; RELEASE item")
                            .map_err(|e| e.to_string())?;
                        out.push(None);
                    }
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(out)
        };
        if priority { self.db.exec_priority(write) } else { self.db.exec(write) }
    }

    #[allow(clippy::too_many_arguments)]
    fn upsert_in(
        tx: &Connection,
        path: &str,
        copy_key: &str,
        original_fingerprint: &str,
        edited_fingerprint: &str,
        capture_time_ns: Option<i64>,
        capture_time_raw: Option<&str>,
        timezone_offset_seconds: Option<i32>,
    ) -> Result<Variant, String> {
        let mut roots = load_source_roots(tx)?;
        Self::upsert_in_with_roots(
            tx,
            &mut roots,
            path,
            copy_key,
            original_fingerprint,
            edited_fingerprint,
            capture_time_ns,
            capture_time_raw,
            timezone_offset_seconds,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn upsert_in_with_roots(
        tx: &Connection,
        roots: &mut Vec<(i64, PathBuf, String)>,
        path: &str,
        copy_key: &str,
        original_fingerprint: &str,
        edited_fingerprint: &str,
        capture_time_ns: Option<i64>,
        capture_time_raw: Option<&str>,
        timezone_offset_seconds: Option<i32>,
    ) -> Result<Variant, String> {
        let existing_photo = find_photo_id_with_roots(tx, path, roots)?;
        let old_original: Option<String> = match existing_photo {
            Some(pid) => tx
                .query_row("SELECT original_fingerprint FROM photos WHERE id=?1", [pid], |r| r.get(0))
                .optional()
                .map(Option::flatten)
                .map_err(|e| e.to_string())?,
            None => None,
        };
        if let Some(pid) = existing_photo {
            if old_original.as_deref() == Some(original_fingerprint) {
                #[allow(clippy::type_complexity)]
                let row: Option<(i64, String, Option<i64>, Option<String>, Option<i32>)> = tx
                    .query_row(
                        "SELECT id,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset
                         FROM variants WHERE photo_id=?1 AND copy_key=?2",
                        params![pid, copy_key],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some((id, edited, ns, raw, offset)) = row {
                    if edited == edited_fingerprint
                        && capture_time_ns.is_none_or(|n| Some(n) == ns)
                        && capture_time_raw.is_none_or(|r| Some(r) == raw.as_deref())
                        && timezone_offset_seconds.is_none_or(|o| Some(o) == offset)
                    {
                        return Ok(Variant {
                            id,
                            asset_id: pid,
                            copy_key: copy_key.into(),
                            edited_fingerprint: edited,
                            capture_time_ns: ns,
                            capture_time_raw: raw,
                            timezone_offset_seconds: offset,
                        });
                    }
                }
            }
        }

        let photo_id = match existing_photo {
            Some(pid) => {
                if old_original.as_deref() != Some(original_fingerprint) {
                    tx.execute(
                        "UPDATE photos SET original_fingerprint=?2, status='present' WHERE id=?1",
                        params![pid, original_fingerprint],
                    )
                    .map_err(|e| e.to_string())?;
                }
                pid
            }
            None => {
                let (sid, rel_path, name, ext) = resolve_or_create_source_with_roots(tx, path, roots)?;
                let dir_rel = rel_path.rsplit_once('/').map_or("", |(d, _)| d);
                let dir_id = ensure_dir_chain(tx, sid, dir_rel)?;
                let now = now_s();
                tx.execute(
                    "INSERT INTO photos(source_id,dir_id,name,rel_path,ext,size,mtime_ns,status,discovered_at,seen_at,original_fingerprint)
                     VALUES(?1,?2,?3,?4,?5,0,0,'present',?6,?6,?7)",
                    params![sid, dir_id, name, rel_path, ext, now, original_fingerprint],
                )
                .map_err(|e| e.to_string())?;
                tx.last_insert_rowid()
            }
        };

        let original_changed = old_original.as_deref().is_some_and(|old| old != original_fingerprint);
        if original_changed {
            tx.execute(
                "UPDATE variants SET metadata_json=NULL,capture_time_ns=NULL,capture_time_raw=NULL,tz_offset=NULL,
                 edited_fingerprint='invalid:' || ?2 || ':' || edited_fingerprint WHERE photo_id=?1",
                params![photo_id, original_fingerprint],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM analyses WHERE photo_id=?1", [photo_id])
                .map_err(|e| e.to_string())?;
        }
        let old_edited: Option<String> = tx
            .query_row(
                "SELECT edited_fingerprint FROM variants WHERE photo_id=?1 AND copy_key=?2",
                params![photo_id, copy_key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO variants(photo_id,copy_key,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset)
             VALUES(?1,?2,?3,?4,?5,?6)
             ON CONFLICT(photo_id,copy_key) DO UPDATE SET
             edited_fingerprint=excluded.edited_fingerprint,
             capture_time_ns=CASE WHEN ?7 OR (?5 IS NOT NULL AND variants.capture_time_raw IS NOT NULL AND ?5 != variants.capture_time_raw) THEN excluded.capture_time_ns ELSE coalesce(excluded.capture_time_ns,variants.capture_time_ns) END,
             capture_time_raw=CASE WHEN ?7 THEN excluded.capture_time_raw ELSE coalesce(excluded.capture_time_raw,variants.capture_time_raw) END,
             tz_offset=CASE WHEN ?7 OR (?5 IS NOT NULL AND variants.capture_time_raw IS NOT NULL AND ?5 != variants.capture_time_raw) THEN excluded.tz_offset ELSE coalesce(excluded.tz_offset,variants.tz_offset) END,
             updated_at=unixepoch()",
            params![photo_id, copy_key, edited_fingerprint, capture_time_ns, capture_time_raw, timezone_offset_seconds, original_changed],
        )
        .map_err(|e| e.to_string())?;
        let id: i64 = tx
            .query_row(
                "SELECT id FROM variants WHERE photo_id=?1 AND copy_key=?2",
                params![photo_id, copy_key],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if old_edited.as_deref().is_some_and(|old| old != edited_fingerprint)
            && old_original.as_deref().is_some_and(|old| old == original_fingerprint)
        {
            tx.execute("UPDATE variants SET metadata_json=NULL WHERE id=?1", [id])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM analyses WHERE variant_id=?1 AND subject='edited'", [id])
                .map_err(|e| e.to_string())?;
        }
        let (capture_time_ns, capture_time_raw, timezone_offset_seconds) = tx
            .query_row(
                "SELECT capture_time_ns,capture_time_raw,tz_offset FROM variants WHERE id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| e.to_string())?;
        Ok(Variant {
            id,
            asset_id: photo_id,
            copy_key: copy_key.into(),
            edited_fingerprint: edited_fingerprint.into(),
            capture_time_ns,
            capture_time_raw,
            timezone_offset_seconds,
        })
    }

    /// Store an embedding only if the source/edit fingerprint still matches.
    pub fn put_analysis(
        &self,
        variant_id: i64,
        subject: &str,
        expected_fingerprint: &str,
        analysis_version: i64,
        model_version: &str,
        embedding: &[u8],
    ) -> Result<bool, String> {
        if !matches!(subject, "original" | "edited") {
            return Err("invalid analysis subject".into());
        }
        let subject = subject.to_string();
        let expected = expected_fingerprint.to_string();
        let model = model_version.to_string();
        let emb = embedding.to_vec();
        self.db.exec_priority(move |conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let column = if subject == "original" {
                "COALESCE(photos.original_fingerprint, '')"
            } else {
                "variants.edited_fingerprint"
            };
            let query = format!("SELECT {column}, variants.photo_id FROM variants JOIN photos ON photos.id=variants.photo_id WHERE variants.id=?1");
            let (fingerprint, photo_id): (String, i64) = tx
                .query_row(&query, [variant_id], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            if fingerprint != expected {
                return Ok(false);
            }
            tx.execute(
                "INSERT OR REPLACE INTO analyses(photo_id,variant_id,subject,analysis_version,model_version,embedding)
                 VALUES(?1,?2,?3,?4,?5,?6)",
                params![photo_id, (subject == "edited").then_some(variant_id), subject, analysis_version, model, emb],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(true)
        })
    }

    pub fn put_analysis_failure(
        &self,
        row: &PendingAnalysis,
        subject: &str,
        analysis_version: i64,
        model_version: &str,
    ) -> Result<bool, String> {
        let (owner, expected) = match subject {
            "original" => (row.asset_id, row.original.clone()),
            "edited" => (row.variant_id, row.edited.clone()),
            _ => return Err("invalid analysis subject".into()),
        };
        let subject = subject.to_string();
        let model = model_version.to_string();
        let variant_id = row.variant_id;
        let photo_id = row.asset_id;
        self.db.exec_priority(move |conn| {
            conn.execute(
                "INSERT OR REPLACE INTO render_failures(subject,owner_id,fingerprint,analysis_version,model_version,app_version)
                 SELECT ?1,?2,?3,?4,?5,?8 WHERE EXISTS(
                   SELECT 1 FROM variants v JOIN photos p ON p.id=v.photo_id
                   WHERE v.id=?6 AND p.id=?7 AND
                     CASE WHEN ?1='original' THEN COALESCE(p.original_fingerprint,'') ELSE v.edited_fingerprint END=?3)",
                params![subject, owner, expected, analysis_version, model, variant_id, photo_id, APP_VERSION],
            )
            .map(|n| n == 1)
            .map_err(|e| e.to_string())
        })
    }

    #[cfg(test)]
    pub fn set_render_failures(&self, age_secs: i64, app_version: &str) {
        let ver = app_version.to_string();
        self.db
            .exec_priority(move |conn| {
                conn.execute(
                    "UPDATE render_failures SET failed_at=unixepoch()-?1, app_version=?2",
                    params![age_secs, ver],
                )
                .map(|_| ())
                .map_err(|e| e.to_string())
            })
            .unwrap();
    }

    #[cfg(test)]
    pub fn analysis(
        &self,
        variant_id: i64,
        subject: &str,
        analysis_version: i64,
        model_version: &str,
    ) -> Result<Option<Vec<u8>>, String> {
        if !matches!(subject, "original" | "edited") {
            return Err("invalid analysis subject".into());
        }
        let conn = self.db.read().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT embedding FROM analyses WHERE subject=?2 AND analysis_version=?3 AND model_version=?4
             AND ((?2='edited' AND variant_id=?1) OR (?2='original' AND photo_id=(SELECT photo_id FROM variants WHERE id=?1)))",
            params![variant_id, subject, analysis_version, model_version],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn asset(&self, id: i64) -> Result<Option<Asset>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        conn.query_row(
            "SELECT id,source_id,rel_path,COALESCE(original_fingerprint,'') FROM photos WHERE id=?1",
            [id],
            |r| {
                let sid: i64 = r.get(1)?;
                let rel: String = r.get(2)?;
                Ok(Asset {
                    id: r.get(0)?,
                    path: photo_abs_path(&roots, sid, &rel),
                    original_fingerprint: r.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn variant(&self, path: &str, copy_key: &str) -> Result<Option<Variant>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let Some(pid) = find_photo_id(&conn, path)? else {
            return Ok(None);
        };
        conn.query_row(
            "SELECT id,photo_id,copy_key,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset
             FROM variants WHERE photo_id=?1 AND copy_key=?2",
            params![pid, copy_key],
            |r| {
                Ok(Variant {
                    id: r.get(0)?,
                    asset_id: r.get(1)?,
                    copy_key: r.get(2)?,
                    edited_fingerprint: r.get(3)?,
                    capture_time_ns: r.get(4)?,
                    capture_time_raw: r.get(5)?,
                    timezone_offset_seconds: r.get(6)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    #[cfg(test)]
    pub fn store_metadata(&self, variant_id: i64, metadata: &str) -> Result<(), String> {
        let meta = metadata.to_string();
        self.db.exec_priority(move |conn| {
            conn.execute("UPDATE variants SET metadata_json=?2 WHERE id=?1", params![variant_id, meta])
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
    }

    pub fn metadata(&self, variant_id: i64) -> Result<Option<String>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        conn.query_row("SELECT metadata_json FROM variants WHERE id=?1", [variant_id], |r| r.get(0))
            .optional()
            .map(|v| v.flatten())
            .map_err(|e| e.to_string())
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub fn store_metadata_if_current(
        &self,
        variant_id: i64,
        original: &str,
        edited: &str,
        metadata: &str,
    ) -> Result<bool, String> {
        let (orig, ed, meta) = (original.to_string(), edited.to_string(), metadata.to_string());
        self.db.exec_priority(move |conn| {
            conn.execute(
                "UPDATE variants SET metadata_json=?4 WHERE id=?1 AND edited_fingerprint=?3
                 AND photo_id IN (SELECT id FROM photos WHERE original_fingerprint=?2)",
                params![variant_id, orig, ed, meta],
            )
            .map(|n| n == 1)
            .map_err(|e| e.to_string())
        })
    }

    #[cfg(test)]
    pub fn path_metadata(&self, path: &str) -> Result<Vec<VariantMetadata>, String> {
        Ok(self.path_metadata_batch(&[path])?.into_iter().next().unwrap_or_default())
    }

    /// Reads cached variant metadata for many paths on a single read-only SQLite
    /// connection and a single `load_source_roots` pass.
    pub fn path_metadata_batch(&self, paths: &[&str]) -> Result<Vec<Vec<VariantMetadata>>, String> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = load_source_roots(&conn)?;
        let mut find_stmt = conn
            .prepare_cached("SELECT id FROM photos WHERE source_id=?1 AND rel_path=?2")
            .map_err(|e| e.to_string())?;
        let mut meta_stmt = conn
            .prepare_cached(
                "SELECT v.copy_key,COALESCE(p.original_fingerprint,''),v.edited_fingerprint,v.metadata_json
                 FROM variants v JOIN photos p ON p.id=v.photo_id
                 WHERE p.id=?1 AND v.metadata_json IS NOT NULL ORDER BY v.id",
            )
            .map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(paths.len());
        for path in paths {
            let norm = normalize_path(Path::new(path));
            let mut pid = None;
            for (sid, root, _) in &roots {
                if path_within(&norm, root) {
                    if let Ok(rel) = norm.strip_prefix(root) {
                        let rel_s = rel.to_string_lossy().replace('\\', "/");
                        if rel_s.is_empty() {
                            continue;
                        }
                        if let Some(id) = find_stmt
                            .query_row(params![sid, rel_s], |r| r.get::<_, i64>(0))
                            .optional()
                            .map_err(|e| e.to_string())?
                        {
                            pid = Some(id);
                            break;
                        }
                    }
                }
            }
            let Some(pid) = pid else {
                out.push(Vec::new());
                continue;
            };
            let rows = meta_stmt
                .query_map([pid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            out.push(rows);
        }
        Ok(out)
    }

    pub fn revision(&self) -> Result<String, String> {
        Ok(self.db.revision().to_string())
    }

    pub fn candidates(
        &self,
        after: i64,
        subject: &str,
        version: i64,
        model: &str,
        with_embedding: bool,
    ) -> Result<Vec<Candidate>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let join = match subject {
            "edited" => "n.variant_id=v.id",
            "original" => "n.photo_id=p.id",
            _ => return Err("Invalid analysis subject".into()),
        };
        let sql = if with_embedding {
            format!(
                "SELECT p.id,v.id,p.source_id,p.rel_path,v.copy_key,v.capture_time_raw,v.metadata_json,n.embedding
                 FROM variants v JOIN photos p ON p.id=v.photo_id LEFT JOIN analyses n
                 ON n.analysis_version=?2 AND n.model_version=?3 AND n.subject='{subject}' AND {join}
                 WHERE v.id>?1 AND p.status='present' ORDER BY v.id LIMIT 256"
            )
        } else {
            "SELECT p.id,v.id,p.source_id,p.rel_path,v.copy_key,v.capture_time_raw,v.metadata_json,NULL
             FROM variants v JOIN photos p ON p.id=v.photo_id
             WHERE v.id>?1 AND p.status='present' ORDER BY v.id LIMIT 256"
                .into()
        };
        let mut query = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut rows = if with_embedding {
            query.query(params![after, version, model])
        } else {
            query.query([after])
        }
        .map_err(|e| e.to_string())?;
        let mut result = Vec::new();
        while let Some(row) = rows.next().map_err(|e| e.to_string())? {
            let sid: i64 = row.get(2).map_err(|e| e.to_string())?;
            let rel: String = row.get(3).map_err(|e| e.to_string())?;
            result.push(Candidate {
                asset_id: row.get(0).map_err(|e| e.to_string())?,
                variant_id: row.get(1).map_err(|e| e.to_string())?,
                path: photo_abs_path(&roots, sid, &rel),
                copy_key: row.get(4).map_err(|e| e.to_string())?,
                capture_raw: row.get(5).map_err(|e| e.to_string())?,
                metadata: row.get(6).map_err(|e| e.to_string())?,
                embedding: row.get(7).map_err(|e| e.to_string())?,
            });
        }
        Ok(result)
    }

    pub fn stats_page(&self, after: i64, limit: u32) -> Result<Vec<crate::stats::RawRow>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let mut query = conn
            .prepare_cached(
                "SELECT v.id,p.source_id,p.rel_path,v.capture_time_ns,v.capture_time_raw,v.tz_offset,v.metadata_json
                 FROM variants v JOIN photos p ON p.id=v.photo_id
                 WHERE v.id>?1 AND v.copy_key='' AND p.status='present' ORDER BY v.id LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map(params![after, limit], |r| {
                let sid: i64 = r.get(1)?;
                let rel: String = r.get(2)?;
                Ok(crate::stats::RawRow {
                    variant_id: r.get(0)?,
                    path: photo_abs_path(&roots, sid, &rel),
                    capture_time_ns: r.get(3)?,
                    capture_time_raw: r.get(4)?,
                    timezone_offset_seconds: r.get(5)?,
                    metadata: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn same_db(&self, path: &Path) -> bool {
        self.db.path == path
    }

    pub fn original_metadata(&self, paths: &[&str]) -> Result<Vec<Option<String>>, String> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = load_source_roots(&conn)?;
        let mut out = Vec::with_capacity(paths.len());
        let mut query = conn
            .prepare_cached("SELECT metadata_json FROM variants WHERE photo_id=?1 AND copy_key=''")
            .map_err(|e| e.to_string())?;
        for p in paths {
            let meta = match find_photo_id_with_roots(&conn, p, &roots)? {
                Some(pid) => query
                    .query_row([pid], |r| r.get::<_, Option<String>>(0))
                    .optional()
                    .map(Option::flatten)
                    .map_err(|e| e.to_string())?,
                None => None,
            };
            out.push(meta);
        }
        Ok(out)
    }

    pub fn read_originals(&self, paths: &[String]) -> Result<Vec<bool>, String> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = load_source_roots(&conn)?;
        let mut query = conn
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM variants WHERE photo_id=?1 AND copy_key='' AND metadata_json IS NOT NULL)")
            .map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(paths.len());
        for p in paths {
            let found = match find_photo_id_with_roots(&conn, p, &roots)? {
                Some(pid) => query.query_row([pid], |r| r.get(0)).map_err(|e| e.to_string())?,
                None => false,
            };
            out.push(found);
        }
        Ok(out)
    }

    pub fn image_query(
        &self,
        variant: i64,
        subject: &str,
        version: i64,
        model: &str,
    ) -> Result<Option<(i64, Vec<u8>)>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT v.photo_id,n.embedding FROM variants v JOIN analyses n
             ON n.subject=?2 AND n.analysis_version=?3 AND n.model_version=?4
             AND ((?2='edited' AND n.variant_id=v.id) OR (?2='original' AND n.photo_id=v.photo_id))
             WHERE v.id=?1",
            params![variant, subject, version, model],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn reusable_embedding(
        &self,
        path: &str,
        copy_key: &str,
        original_now: &str,
        edited_now: &str,
        unedited: bool,
    ) -> Result<Option<Vec<f32>>, String> {
        let (analysis, model) = (crate::local_search::ANALYSIS_VERSION, crate::local_search::MODEL_VERSION);
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let Some(pid) = find_photo_id(&conn, path)? else {
            return Ok(None);
        };
        let original: Option<Vec<u8>> = conn
            .query_row(
                "SELECT n.embedding FROM photos p JOIN analyses n ON n.photo_id=p.id AND n.subject='original'
                 AND n.analysis_version=?2 AND n.model_version=?3 WHERE p.id=?1 AND p.original_fingerprint=?4",
                params![pid, analysis, model, original_now],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let edited: Option<Vec<u8>> = if original.is_none() && unedited {
            conn.query_row(
                "SELECT n.embedding FROM photos p JOIN variants v ON v.photo_id=p.id AND v.copy_key=?5
                 AND v.edited_fingerprint=?6 JOIN analyses n ON n.variant_id=v.id AND n.subject='edited'
                 AND n.analysis_version=?2 AND n.model_version=?3 WHERE p.id=?1 AND p.original_fingerprint=?4",
                params![pid, analysis, model, original_now, copy_key, edited_now],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        } else {
            None
        };
        Ok(original.or(edited).and_then(|bytes| crate::local_search::decode(&bytes).ok()))
    }

    /// The stored vector of the photo itself (not a virtual copy) for this file: of the original, else of its
    /// edited picture. An edited vector is dropped when the edit changes, so no edit fingerprint is needed and
    /// no file is touched.
    pub fn photo_embedding(&self, path: &str, original: &str) -> Result<Option<Vec<f32>>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let Some(pid) = find_photo_id(&conn, path)? else {
            return Ok(None);
        };
        let bytes: Option<Vec<u8>> = conn
            .query_row(
                "SELECT n.embedding FROM photos p JOIN analyses n ON n.photo_id=p.id AND n.analysis_version=?2 AND n.model_version=?3
                 LEFT JOIN variants v ON v.id=n.variant_id
                 WHERE p.id=?1 AND p.original_fingerprint=?4 AND (n.subject='original' OR v.copy_key='')
                 ORDER BY n.subject='original' DESC LIMIT 1",
                params![pid, crate::local_search::ANALYSIS_VERSION, crate::local_search::MODEL_VERSION, original],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(bytes.and_then(|b| crate::local_search::decode(&b).ok()))
    }

    #[cfg(test)]
    pub fn visible_embedding(
        &self,
        path: &str,
        copy_key: &str,
        original_now: &str,
        edited_now: &str,
    ) -> Result<Option<Vec<f32>>, String> {
        let edited: Option<Vec<u8>> = {
            let conn = self.db.read().map_err(|e| e.to_string())?;
            let Some(pid) = find_photo_id(&conn, path)? else {
                return Ok(None);
            };
            conn.query_row(
                "SELECT n.embedding FROM photos p JOIN variants v ON v.photo_id=p.id AND v.copy_key=?5
                 AND v.edited_fingerprint=?6 JOIN analyses n ON n.variant_id=v.id AND n.subject='edited'
                 AND n.analysis_version=?2 AND n.model_version=?3 WHERE p.id=?1 AND p.original_fingerprint=?4",
                params![
                    pid,
                    crate::local_search::ANALYSIS_VERSION,
                    crate::local_search::MODEL_VERSION,
                    original_now,
                    copy_key,
                    edited_now
                ],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        };
        match edited.and_then(|bytes| crate::local_search::decode(&bytes).ok()) {
            Some(vector) => Ok(Some(vector)),
            None => self.reusable_embedding(path, copy_key, original_now, edited_now, false),
        }
    }

    /// Reads visible embeddings for many photos on a single read-only SQLite
    /// connection and a single `load_source_roots` pass.
    pub fn visible_embeddings_batch(
        &self,
        items: &[(&str, &str, &str, &str)],
    ) -> Result<Vec<Option<Vec<f32>>>, String> {
        if items.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = load_source_roots(&conn)?;
        let analysis = crate::local_search::ANALYSIS_VERSION;
        let model = crate::local_search::MODEL_VERSION;
        let mut edited_stmt = conn
            .prepare_cached(
                "SELECT n.embedding FROM photos p JOIN variants v ON v.photo_id=p.id AND v.copy_key=?5
                 AND v.edited_fingerprint=?6 JOIN analyses n ON n.variant_id=v.id AND n.subject='edited'
                 AND n.analysis_version=?2 AND n.model_version=?3 WHERE p.id=?1 AND p.original_fingerprint=?4",
            )
            .map_err(|e| e.to_string())?;
        let mut orig_stmt = conn
            .prepare_cached(
                "SELECT n.embedding FROM photos p JOIN analyses n ON n.photo_id=p.id AND n.subject='original'
                 AND n.analysis_version=?2 AND n.model_version=?3 WHERE p.id=?1 AND p.original_fingerprint=?4",
            )
            .map_err(|e| e.to_string())?;
        let mut out = Vec::with_capacity(items.len());
        for &(path, copy_key, original_now, edited_now) in items {
            let Some(pid) = find_photo_id_with_roots(&conn, path, &roots)? else {
                out.push(None);
                continue;
            };
            let edited: Option<Vec<u8>> = edited_stmt
                .query_row(params![pid, analysis, model, original_now, copy_key, edited_now], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(vec) = edited.and_then(|b| crate::local_search::decode(&b).ok()) {
                out.push(Some(vec));
                continue;
            }
            let orig: Option<Vec<u8>> = orig_stmt
                .query_row(params![pid, analysis, model, original_now], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            out.push(orig.and_then(|b| crate::local_search::decode(&b).ok()));
        }
        Ok(out)
    }

    pub fn finish_analysis_metadata(
        &self,
        row: &PendingAnalysis,
        edited: &str,
        metadata: &str,
        capture: (Option<i64>, Option<&str>, Option<i32>),
    ) -> Result<bool, String> {
        let (ns, raw, offset) = (capture.0, capture.1.map(str::to_string), capture.2);
        let edited = edited.to_string();
        let metadata = metadata.to_string();
        let row = row.clone();
        self.db.exec_priority(move |conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let updated = tx
                .execute(
                    "UPDATE variants SET edited_fingerprint=?1,metadata_json=?2,capture_time_ns=?3,capture_time_raw=?4,tz_offset=?5,metadata_refresh=0,updated_at=unixepoch()
                     WHERE id=?6 AND photo_id=?7 AND edited_fingerprint=?8 AND (metadata_json IS NULL OR metadata_refresh)
                     AND EXISTS(SELECT 1 FROM photos WHERE id=?7 AND original_fingerprint=?9)",
                    params![edited, metadata, ns, raw, offset, row.variant_id, row.asset_id, row.edited, row.original],
                )
                .map_err(|e| e.to_string())?
                == 1;
            // the vector of the edit before is not the vector of this one (`photo_embedding` relies on it)
            if updated && edited != row.edited {
                tx.execute("DELETE FROM analyses WHERE variant_id=?1 AND subject='edited'", [row.variant_id]).map_err(|e| e.to_string())?;
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(updated)
        })
    }

    /// Restore the real edited fingerprint after an incomplete reply without
    /// publishing its partial JSON or capture values. The CAS rejects stale
    /// replies. Last-good values survive only for the same file state; a changed
    /// fingerprint drops them so folder reads cannot accept them as current.
    pub fn finish_incomplete_metadata(&self, row: &PendingAnalysis, edited: &str) -> Result<bool, String> {
        let edited = edited.to_string();
        let row = row.clone();
        self.db.exec_priority(move |conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            let updated = tx
                .execute(
                    "UPDATE variants SET edited_fingerprint=?1,
                     metadata_json=CASE WHEN edited_fingerprint=?1 THEN metadata_json ELSE NULL END,
                     capture_time_ns=CASE WHEN edited_fingerprint=?1 THEN capture_time_ns ELSE NULL END,
                     capture_time_raw=CASE WHEN edited_fingerprint=?1 THEN capture_time_raw ELSE NULL END,
                     tz_offset=CASE WHEN edited_fingerprint=?1 THEN tz_offset ELSE NULL END,
                     metadata_refresh=1,updated_at=unixepoch()
                     WHERE id=?2 AND photo_id=?3 AND edited_fingerprint=?4
                     AND EXISTS(SELECT 1 FROM photos WHERE id=?3 AND original_fingerprint=?5)",
                    params![edited, row.variant_id, row.asset_id, row.edited, row.original],
                )
                .map_err(|e| e.to_string())?
                == 1;
            if updated && edited != row.edited {
                tx.execute("DELETE FROM analyses WHERE variant_id=?1 AND subject='edited'", [row.variant_id])
                    .map_err(|e| e.to_string())?;
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(updated)
        })
    }

    pub fn pending_analyses(&self, after: i64, limit: u32) -> Result<Vec<PendingAnalysis>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let mut query = conn
            .prepare(concat!(
                "SELECT v.id,v.photo_id,p.source_id,p.rel_path,v.copy_key,COALESCE(p.original_fingerprint,''),v.edited_fingerprint,e.embedding IS NULL AND fe.owner_id IS NULL,(v.metadata_json IS NULL OR v.metadata_refresh) ",
                pending_analysis_from!(),
                " ORDER BY v.id LIMIT ?2"
            ))
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map(
                params![
                    after,
                    limit.min(64),
                    crate::local_search::ANALYSIS_VERSION,
                    crate::local_search::MODEL_VERSION,
                    APP_VERSION,
                    RENDER_FAILURE_RETRY.as_secs() as i64
                ],
                |r| {
                    let sid: i64 = r.get(2)?;
                    let rel: String = r.get(3)?;
                    Ok(PendingAnalysis {
                        variant_id: r.get(0)?,
                        asset_id: r.get(1)?,
                        path: photo_abs_path(&roots, sid, &rel),
                        copy_key: r.get(4)?,
                        original: r.get(5)?,
                        edited: r.get(6)?,
                        needs_edited: r.get(7)?,
                        needs_metadata: r.get(8)?,
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn pending_analysis_paths(&self, after: i64, limit: u32) -> Result<Vec<PendingAnalysis>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let mut query = conn
            .prepare(concat!(
                "SELECT v.id,v.photo_id,p.source_id,p.rel_path,v.copy_key,COALESCE(p.original_fingerprint,''),v.edited_fingerprint,e.embedding IS NULL AND fe.owner_id IS NULL,(v.metadata_json IS NULL OR v.metadata_refresh) ",
                pending_analysis_from!(),
                " ORDER BY v.id LIMIT ?2"
            ))
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map(
                params![
                    after,
                    limit,
                    crate::local_search::ANALYSIS_VERSION,
                    crate::local_search::MODEL_VERSION,
                    APP_VERSION,
                    RENDER_FAILURE_RETRY.as_secs() as i64
                ],
                |r| {
                    let sid: i64 = r.get(2)?;
                    let rel: String = r.get(3)?;
                    Ok(PendingAnalysis {
                        variant_id: r.get(0)?,
                        asset_id: r.get(1)?,
                        path: photo_abs_path(&roots, sid, &rel),
                        copy_key: r.get(4)?,
                        original: r.get(5)?,
                        edited: r.get(6)?,
                        needs_edited: r.get(7)?,
                        needs_metadata: r.get(8)?,
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn counts(&self) -> Result<Counts, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT
               (SELECT count(*) FROM photos WHERE status='present'),
               (SELECT count(*) FROM variants),
               (SELECT count(*) FROM variants WHERE metadata_json IS NOT NULL),
               (SELECT count(*) FROM analyses),
               (SELECT count(DISTINCT photo_id) FROM analyses)",
            [],
            |row| {
                Ok(Counts {
                    assets: row.get(0)?,
                    variants: row.get(1)?,
                    metadata: row.get(2)?,
                    analyses: row.get(3)?,
                    analysed_photos: row.get(4)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    /// Updates the in-memory excluded directories list immediately (no restart).
    pub fn set_excluded(&self, excluded: Vec<PathBuf>) {
        if let Ok(mut guard) = self.excluded.write() {
            *guard = excluded;
        }
    }

    /// Clears only CLIP embeddings (`analyses`) and `render_failures`, keeping
    /// indexed sources, exclusions, directories, photos, variants, and keywords.
    pub fn clear_embeddings(&self) -> Result<(), String> {
        self.db.exec_priority(|conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(
                "DELETE FROM analyses;
                 DELETE FROM render_failures;",
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())
        })
    }

    /// Clears disposable search/analysis state (`analyses`, `render_failures`,
    /// `variants`, and ad-hoc `browsed` sources) while preserving user-configured
    /// `explicit`/`auto` sources, `exclusions`, and indexed `dirs`/`photos`.
    pub fn clear(&self) -> Result<(), String> {
        self.db.exec_priority(|conn| {
            let tx = conn.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(
                "DELETE FROM analyses;
                 DELETE FROM render_failures;
                 DELETE FROM variants;
                 DELETE FROM sources WHERE role='browsed';",
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())
        })
    }

    pub fn assets_after(&self, after: i64, limit: u32) -> Result<Vec<Asset>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let mut q = conn
            .prepare(
                "SELECT id,source_id,rel_path,COALESCE(original_fingerprint,'')
                 FROM photos WHERE id>?1 AND status='present' ORDER BY id LIMIT ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map(params![after, limit.min(1024)], |r| {
                let sid: i64 = r.get(1)?;
                let rel: String = r.get(2)?;
                Ok(Asset {
                    id: r.get(0)?,
                    path: photo_abs_path(&roots, sid, &rel),
                    original_fingerprint: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn assets(&self) -> Result<Vec<Asset>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let roots = root_map(&conn)?;
        let mut q = conn
            .prepare("SELECT id,source_id,rel_path,COALESCE(original_fingerprint,'') FROM photos WHERE status='present' ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([], |r| {
                let sid: i64 = r.get(1)?;
                let rel: String = r.get(2)?;
                Ok(Asset {
                    id: r.get(0)?,
                    path: photo_abs_path(&roots, sid, &rel),
                    original_fingerprint: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn roots(&self) -> Result<Vec<RootStatus>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let sources = crate::catalog_sources::list_sources(&conn)?;
        let table = crate::catalog_sources::MountTable::current();
        let mut out: Vec<RootStatus> = sources
            .into_iter()
            .filter(|s| s.kind != ACCELERATOR)
            .filter_map(|s| {
                let avail = crate::catalog_sources::availability(&table, &s, &crate::catalog_sources::system_uuid_of);
                let path = crate::catalog_stats::root_of(&s, &avail);
                if path.is_empty() {
                    return None;
                }
                let state = match &avail {
                    crate::catalog_sources::Availability::Online { .. } => "online".to_string(),
                    _ => "offline".to_string(),
                };
                Some(RootStatus {
                    path,
                    mount: Some(s.volume_key),
                    state,
                    error: s.error,
                })
            })
            .collect();
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    #[cfg(test)]
    pub fn root_mount(&self, path: &str) -> Result<Option<String>, String> {
        let norm = normalize_path(Path::new(path));
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let mut q = conn
            .prepare("SELECT mount_path, rel_root, volume_key FROM sources WHERE kind != ?1 AND mount_path IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([ACCELERATOR], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
            .map_err(|e| e.to_string())?;
        for r in rows {
            let (mount, rel, vol) = r.map_err(|e| e.to_string())?;
            let full = if rel.is_empty() { mount } else { join_path(&mount, &rel) };
            if normalize_path(Path::new(&full)) == norm {
                return Ok(Some(vol));
            }
        }
        Ok(None)
    }

    pub fn root_state(&self, path: &str, _mount: Option<&str>, state: &str, error: Option<&str>) -> Result<(), String> {
        let norm = normalize_path(Path::new(path));
        let state = state.to_string();
        let error = error.map(str::to_string);
        self.db.exec_priority(move |conn| {
            let roots = load_source_roots(conn)?;
            if let Some((sid, _, _)) = roots.into_iter().find(|(_, r, _)| *r == norm) {
                conn.execute("UPDATE sources SET state=?2, error=?3 WHERE id=?1", params![sid, state, error])
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    #[cfg(test)]
    pub fn remove_unchanged_asset(&self, asset: &Asset) -> Result<(), String> {
        let id = asset.id;
        let orig = asset.original_fingerprint.clone();
        self.db.exec_priority(move |conn| {
            conn.execute(
                "DELETE FROM photos WHERE id=?1 AND COALESCE(original_fingerprint,'')=?2",
                params![id, orig],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
        })
    }

    pub(crate) fn folder_assets(&self, folder: &Path) -> Result<Vec<Asset>, String> {
        let norm_folder = normalize_path(folder);
        Ok(self
            .assets()?
            .into_iter()
            .filter(|a| path_within(&normalize_path(Path::new(&a.path)), &norm_folder))
            .collect())
    }

    pub fn path_variants(&self, path: &str) -> Result<Vec<Variant>, String> {
        let conn = self.db.read().map_err(|e| e.to_string())?;
        let Some(pid) = find_photo_id(&conn, path)? else {
            return Ok(Vec::new());
        };
        let mut q = conn
            .prepare(
                "SELECT id,photo_id,copy_key,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset
                 FROM variants WHERE photo_id=?1 ORDER BY id",
            )
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([pid], |r| {
                Ok(Variant {
                    id: r.get(0)?,
                    asset_id: r.get(1)?,
                    copy_key: r.get(2)?,
                    edited_fingerprint: r.get(3)?,
                    capture_time_ns: r.get(4)?,
                    capture_time_raw: r.get(5)?,
                    timezone_offset_seconds: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Applies a batch of `(path, copy_key, removed)` updates in one priority
    /// transaction and one `load_source_roots` pass.
    pub fn apply_updates(&self, updates: Vec<(String, String, bool)>) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }
        self.db.exec_priority(move |conn| {
            let roots = load_source_roots(conn)?;
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            for (path, copy_key, removed) in updates {
                let Some(pid) = find_photo_id_with_roots(&tx, &path, &roots)? else {
                    continue;
                };
                if removed {
                    tx.execute("DELETE FROM variants WHERE photo_id=?1 AND copy_key=?2", params![pid, copy_key])
                        .map_err(|e| e.to_string())?;
                    tx.execute("DELETE FROM photos WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM variants WHERE photo_id=?1)", [pid])
                        .map_err(|e| e.to_string())?;
                } else {
                    tx.execute(
                        "DELETE FROM analyses WHERE subject='edited' AND variant_id IN (SELECT id FROM variants WHERE photo_id=?1 AND copy_key=?2)",
                        params![pid, copy_key],
                    )
                    .map_err(|e| e.to_string())?;
                    tx.execute(
                        "UPDATE variants SET metadata_json=NULL,edited_fingerprint='invalid:' || lower(hex(randomblob(16))),updated_at=unixepoch()
                         WHERE photo_id=?1 AND copy_key=?2",
                        params![pid, copy_key],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            tx.commit().map_err(|e| e.to_string())
        })
    }

    #[cfg(test)]
    pub fn invalidate_edited(&self, path: &str, copy_key: &str) -> Result<(), String> {
        let path = path.to_string();
        let copy_key = copy_key.to_string();
        self.db.exec_priority(move |conn| {
            let Some(pid) = find_photo_id(conn, &path)? else {
                return Ok(());
            };
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM analyses WHERE subject='edited' AND variant_id IN (SELECT id FROM variants WHERE photo_id=?1 AND copy_key=?2)",
                params![pid, copy_key],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "UPDATE variants SET metadata_json=NULL,edited_fingerprint='invalid:' || lower(hex(randomblob(16))),updated_at=unixepoch()
                 WHERE photo_id=?1 AND copy_key=?2",
                params![pid, copy_key],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())
        })
    }

    pub fn remove_path(&self, path: &str) -> Result<(), String> {
        let path = path.to_string();
        self.db.exec_priority(move |conn| {
            if let Some(pid) = find_photo_id(conn, &path)? {
                conn.execute("DELETE FROM photos WHERE id=?1", [pid]).map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    pub fn remove_variant(&self, path: &str, copy_key: &str) -> Result<(), String> {
        let path = path.to_string();
        let copy_key = copy_key.to_string();
        self.db.exec_priority(move |conn| {
            if let Some(pid) = find_photo_id(conn, &path)? {
                conn.execute("DELETE FROM variants WHERE photo_id=?1 AND copy_key=?2", params![pid, copy_key])
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    /// Called only after a verified transfer with matching source/destination
    /// fingerprints. Moves retain identities; copies allocate independent ones.
    pub fn transferred(
        &self,
        source: &str,
        dest: &str,
        original: &str,
        variants: &[Variant],
        moved: bool,
    ) -> Result<bool, String> {
        if variants.is_empty() || source == dest {
            return Ok(false);
        }
        if self.is_blocked_path(dest) {
            if moved {
                let _ = self.remove_path(source);
            }
            return Ok(false);
        }
        let source = source.to_string();
        let dest = dest.to_string();
        let original = original.to_string();
        let variants = variants.to_vec();
        self.db.exec_priority(move |conn| {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            let asset_id = variants[0].asset_id;
            let current_pid = find_photo_id(&tx, &source)?;
            if current_pid != Some(asset_id) {
                return Ok(false);
            }
            let valid: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM photos WHERE id=?1 AND original_fingerprint=?2)",
                    params![asset_id, original],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !valid {
                return Ok(false);
            }
            let count: i64 = tx
                .query_row("SELECT COUNT(*) FROM variants WHERE photo_id=?1", [asset_id], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            if count != variants.len() as i64 {
                return Ok(false);
            }
            for v in &variants {
                let ok: bool = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM variants WHERE id=?1 AND photo_id=?2 AND copy_key=?3 AND edited_fingerprint=?4)",
                        params![v.id, asset_id, v.copy_key, v.edited_fingerprint],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if !ok {
                    return Ok(false);
                }
            }
            if let Some(existing_dest) = find_photo_id(&tx, &dest)? {
                tx.execute("DELETE FROM photos WHERE id=?1", [existing_dest])
                    .map_err(|e| e.to_string())?;
            }
            let (dest_sid, dest_rel, dest_name, dest_ext) = resolve_or_create_source(&tx, &dest)?;
            let dest_dir_rel = dest_rel.rsplit_once('/').map_or("", |(d, _)| d);
            let dest_dir_id = ensure_dir_chain(&tx, dest_sid, dest_dir_rel)?;
            let target_id = if moved {
                tx.execute(
                    "UPDATE photos SET source_id=?2,dir_id=?3,name=?4,rel_path=?5,ext=?6 WHERE id=?1",
                    params![asset_id, dest_sid, dest_dir_id, dest_name, dest_rel, dest_ext],
                )
                .map_err(|e| e.to_string())?;
                asset_id
            } else {
                let now = now_s();
                tx.execute(
                    "INSERT INTO photos(source_id,dir_id,name,rel_path,ext,size,mtime_ns,status,discovered_at,seen_at,original_fingerprint)
                     VALUES(?1,?2,?3,?4,?5,0,0,'present',?6,?6,?7)",
                    params![dest_sid, dest_dir_id, dest_name, dest_rel, dest_ext, now, original],
                )
                .map_err(|e| e.to_string())?;
                let id = tx.last_insert_rowid();
                tx.execute(
                    "INSERT INTO analyses(photo_id,variant_id,subject,analysis_version,model_version,embedding,analyzed_at)
                     SELECT ?1,NULL,subject,analysis_version,model_version,embedding,analyzed_at FROM analyses WHERE photo_id=?2 AND subject='original'",
                    params![id, asset_id],
                )
                .map_err(|e| e.to_string())?;
                id
            };
            for v in &variants {
                let json: Option<String> = tx
                    .query_row("SELECT metadata_json FROM variants WHERE id=?1", [v.id], |r| r.get(0))
                    .map_err(|e| e.to_string())?;
                let rebased = json
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                    .and_then(|mut value| {
                        let fields = value.as_object_mut()?;
                        fields.insert("path".into(), serde_json::json!(dest));
                        fields.insert(
                            "filename".into(),
                            serde_json::json!(Path::new(&dest).file_name()?.to_str()?),
                        );
                        serde_json::to_string(&value).ok()
                    });
                if moved {
                    tx.execute("UPDATE variants SET metadata_json=?2 WHERE id=?1", params![v.id, rebased])
                        .map_err(|e| e.to_string())?;
                } else {
                    tx.execute(
                        "INSERT INTO variants(photo_id,copy_key,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset,metadata_json,metadata_refresh)
                         SELECT ?1,copy_key,edited_fingerprint,capture_time_ns,capture_time_raw,tz_offset,?3,metadata_refresh FROM variants WHERE id=?2",
                        params![target_id, v.id, rebased],
                    )
                    .map_err(|e| e.to_string())?;
                    let new_variant = tx.last_insert_rowid();
                    tx.execute(
                        "INSERT INTO analyses(photo_id,variant_id,subject,analysis_version,model_version,embedding,analyzed_at)
                         SELECT ?1,?2,subject,analysis_version,model_version,embedding,analyzed_at FROM analyses WHERE variant_id=?3 AND subject='edited'",
                        params![target_id, new_variant, v.id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(true)
        })
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub fn relocate_verified(&self, id: i64, new_path: &str) -> Result<bool, String> {
        let new_path = new_path.to_string();
        self.db.exec_priority(move |conn| {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            let (sid, rel, name, ext) = resolve_or_create_source(&tx, &new_path)?;
            let dir_rel = rel.rsplit_once('/').map_or("", |(d, _)| d);
            let dir_id = ensure_dir_chain(&tx, sid, dir_rel)?;
            let n = tx
                .execute(
                    "UPDATE photos SET source_id=?2,dir_id=?3,name=?4,rel_path=?5,ext=?6 WHERE id=?1",
                    params![id, sid, dir_id, name, rel, ext],
                )
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(n == 1)
        })
    }

    #[cfg(test)]
    #[allow(dead_code)]
    pub fn remove_asset(&self, id: i64) -> Result<bool, String> {
        self.db.exec_priority(move |conn| {
            conn.execute("DELETE FROM photos WHERE id=?1", [id])
                .map(|n| n == 1)
                .map_err(|e| e.to_string())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cache() -> CatalogIndex {
        let dir = tempfile::tempdir().unwrap();
        let (db, _) = CatalogDb::open_or_recover(&dir.path().join("catalog.sqlite")).unwrap();
        CatalogIndex {
            db: Arc::new(db),
            excluded: RwLock::new(Vec::new()),
            accelerator: RwLock::new(None),
            _temp: Some(dir),
        }
    }

    #[test]
    fn upsert_variant_and_embeddings_round_trip() {
        let c = cache();
        let v0 = c.upsert_variant("/photos/a.jpg", "", "orig-1", "edit-1", Some(10), Some("2026:01:01 00:00:00"), Some(0)).unwrap();
        let v1 = c.upsert_variant("/photos/a.jpg", "version:1", "orig-1", "edit-2", Some(10), Some("2026:01:01 00:00:00"), Some(0)).unwrap();
        assert_eq!(v0.asset_id, v1.asset_id);
        assert!(c.put_analysis(v0.id, "original", "orig-1", 1, "m1", &[1, 2, 3, 4]).unwrap());
        assert!(c.put_analysis(v1.id, "edited", "edit-2", 1, "m1", &[5, 6, 7, 8]).unwrap());
        // original analysis is shared across copies
        assert_eq!(c.analysis(v1.id, "original", 1, "m1").unwrap(), Some(vec![1, 2, 3, 4]));
        assert_eq!(c.analysis(v1.id, "edited", 1, "m1").unwrap(), Some(vec![5, 6, 7, 8]));
        // editing v1 invalidates only v1's edited analysis
        let _ = c.upsert_variant("/photos/a.jpg", "version:1", "orig-1", "edit-3", None, None, None).unwrap();
        assert_eq!(c.analysis(v1.id, "original", 1, "m1").unwrap(), Some(vec![1, 2, 3, 4]));
        assert_eq!(c.analysis(v1.id, "edited", 1, "m1").unwrap(), None);
        // changing original invalidates everything
        let _ = c.upsert_variant("/photos/a.jpg", "", "orig-2", "edit-4", None, None, None).unwrap();
        assert_eq!(c.analysis(v0.id, "original", 1, "m1").unwrap(), None);
    }

    #[test]
    fn excluded_and_accelerator_paths_are_not_persisted() {
        let c = cache();
        c.set_exclusions(vec![PathBuf::from("/photos/Exports")]);
        c.set_accelerator(Some(PathBuf::from("/mnt/accel")));
        assert!(c.upsert_variant("/photos/Exports/a.jpg", "", "o", "e", None, None, None).is_err());
        assert!(c.upsert_variant("/mnt/accel/b.jpg", "", "o", "e", None, None, None).is_err());
        let batch = c
            .upsert_metadata_batch(&[
                BatchItem {
                    path: "/photos/Exports/a.jpg",
                    copy_key: "",
                    original: "o",
                    edited: "e",
                    capture_time_ns: None,
                    capture_time_raw: None,
                    timezone_offset_seconds: None,
                    metadata: Some("{}"),
                },
                BatchItem {
                    path: "/photos/Keep/c.jpg",
                    copy_key: "",
                    original: "o",
                    edited: "e",
                    capture_time_ns: None,
                    capture_time_raw: None,
                    timezone_offset_seconds: None,
                    metadata: Some("{}"),
                },
            ])
            .unwrap();
        assert!(batch[0].is_none());
        assert!(batch[1].is_some());
        assert_eq!(c.counts().unwrap().assets, 1);
    }

    #[test]
    fn clear_preserves_explicit_sources_while_clearing_analyses_and_browsed() {
        let c = cache();
        c.db.exec_priority(|conn| {
            conn.execute(
                "INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,role,created_at) VALUES('Mine','local','uuid:m','/mine','','explicit',1)",
                [],
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
        })
        .unwrap();
        let v1 = c.upsert_variant("/mine/a.jpg", "", "o1", "e1", None, None, None).unwrap();
        let v2 = c.upsert_variant("/browsed/b.jpg", "", "o2", "e2", None, None, None).unwrap();
        c.put_analysis(v1.id, "original", "o1", 1, "m1", &[1, 2]).unwrap();
        c.put_analysis(v2.id, "original", "o2", 1, "m1", &[3, 4]).unwrap();
        c.clear().unwrap();
        let cnt = c.counts().unwrap();
        assert_eq!(cnt.analyses, 0);
        assert_eq!(cnt.variants, 0);
        // explicit source and its photo row survived; browsed source was cleared
        assert_eq!(cnt.assets, 1);
    }

    /// Rows the writer has changed so far: a call that writes nothing leaves it alone.
    fn writes(c: &CatalogIndex) -> u64 {
        c.db.exec_priority(|conn| Ok(conn.total_changes())).unwrap()
    }

    #[test]
    fn unchanged_upsert_writes_nothing() {
        let cache = cache();
        let first = cache.upsert_variant("/p/a.jpg", "", "raw", "edit", Some(5), Some("t"), Some(60)).unwrap();
        let before = writes(&cache);
        let again = cache.upsert_variant("/p/a.jpg", "", "raw", "edit", Some(5), Some("t"), Some(60)).unwrap();
        let absent = cache.upsert_variant("/p/a.jpg", "", "raw", "edit", None, None, None).unwrap();
        assert_eq!(writes(&cache), before);
        assert_eq!(first, again);
        assert_eq!(first, absent);
        cache.upsert_variant("/p/a.jpg", "", "raw", "edit2", None, None, None).unwrap();
        assert!(writes(&cache) > before);
    }

    #[test]
    fn batch_matches_per_row_calls() {
        let rows = [
            ("/p/a.jpg", "", "raw1", "e1", Some(7), Some("x"), Some(0), Some("{\"a\":1}")),
            ("/p/a.jpg", "version:2", "raw1", "c1", None, None, None, Some("{}")),
            ("/p/b.jpg", "", "raw2", "e2", None, None, None, None),
        ];
        let single = cache();
        for (p, k, o, e, ns, raw, off, json) in rows {
            let v = single.upsert_variant(p, k, o, e, ns, raw, off).unwrap();
            if let Some(j) = json {
                single.store_metadata_if_current(v.id, o, e, j).unwrap();
            }
        }
        let batch = cache();
        let items: Vec<_> = rows.iter().map(|(p, k, o, e, ns, raw, off, json)| BatchItem {
            path: p, copy_key: k, original: o, edited: e, capture_time_ns: *ns,
            capture_time_raw: *raw, timezone_offset_seconds: *off, metadata: *json,
        }).collect();
        let out = batch.upsert_metadata_batch(&items).unwrap();
        assert!(out.iter().all(Option::is_some));
        for p in ["/p/a.jpg", "/p/b.jpg"] {
            assert_eq!(single.path_variants(p).unwrap(), batch.path_variants(p).unwrap());
            assert_eq!(single.path_metadata(p).unwrap(), batch.path_metadata(p).unwrap());
        }
        // a stale second pass changes nothing
        let before = writes(&batch);
        batch.upsert_metadata_batch(&items).unwrap();
        assert_eq!(writes(&batch), before);
    }

    #[test]
    fn analysed_photo_count_deduplicates_original_and_edited_versions() {
        let cache = cache();
        let a = cache.upsert_variant("/photos/a.jpg", "", "source", "edit", None, None, None).unwrap();
        let b = cache.upsert_variant("/photos/b.jpg", "", "source", "edit", None, None, None).unwrap();
        cache.put_analysis(a.id, "original", "source", 1, "model", b"vector").unwrap();
        cache.put_analysis(a.id, "edited", "edit", 1, "model", b"vector").unwrap();
        cache.put_analysis(b.id, "edited", "edit", 1, "model", b"vector").unwrap();
        let counts = cache.counts().unwrap();
        assert_eq!(counts.analysed_photos, 2);
        assert_eq!(counts.analyses, 3);
        cache.clear().unwrap();
        assert_eq!(cache.counts().unwrap().analysed_photos, 0);
    }

    #[test]
    fn source_and_metadata_changes_reject_late_jobs_for_all_versions() {
        let cache = cache();
        let a = cache
            .upsert_variant(
                "/p/a.jpg",
                "",
                "raw1",
                "edit1",
                Some(12),
                Some("time1"),
                Some(3600),
            )
            .unwrap();
        let b = cache
            .upsert_variant(
                "/p/a.jpg",
                "version:2",
                "raw1",
                "copy1",
                Some(12),
                Some("time1"),
                Some(3600),
            )
            .unwrap();
        let refreshed = cache
            .upsert_variant("/p/a.jpg", "", "raw1", "edit1", None, None, None)
            .unwrap();
        assert_eq!(refreshed.capture_time_ns, Some(12));
        cache.invalidate_edited("/p/a.jpg", "").unwrap();
        assert!(!cache
            .put_analysis(a.id, "edited", "edit1", 1, "m", &[1])
            .unwrap());
        cache
            .upsert_variant("/p/a.jpg", "", "raw2", "edit2", None, None, None)
            .unwrap();
        assert!(!cache
            .put_analysis(b.id, "edited", "copy1", 1, "m", &[1])
            .unwrap());
        let copy = cache.variant("/p/a.jpg", "version:2").unwrap().unwrap();
        assert_eq!(copy.capture_time_ns, None);
        assert_eq!(copy.capture_time_raw, None);
        assert_eq!(copy.timezone_offset_seconds, None);
        cache
            .upsert_variant(
                "/p/a.jpg",
                "",
                "raw2",
                "edit2",
                Some(10),
                Some("new time"),
                Some(3600),
            )
            .unwrap();
        let retimed = cache
            .upsert_variant("/p/a.jpg", "", "raw2", "edit3", None, Some("changed time"), None)
            .unwrap();
        assert_eq!(retimed.capture_time_ns, None);
        assert_eq!(retimed.timezone_offset_seconds, None);
    }

    #[test]
    fn incomplete_fingerprint_change_drops_stale_folder_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("a.jpg");
        std::fs::write(&photo, b"photo").unwrap();
        let path = photo.to_string_lossy().into_owned();
        let cache = CatalogIndex::open(&dir.path().join("cache.sqlite")).unwrap();
        let variant = cache
            .upsert_variant(&path, "", "original", "edit-1", Some(12), Some("time1"), Some(60))
            .unwrap();
        cache.store_metadata(variant.id, "{\"rating\":4}").unwrap();
        assert_eq!(cache.path_metadata(&path).unwrap().len(), 1);

        let row = cache.pending_analyses(0, 8).unwrap().remove(0);
        assert!(cache.finish_incomplete_metadata(&row, "edit-1").unwrap());
        assert_eq!(cache.metadata(variant.id).unwrap().as_deref(), Some("{\"rating\":4}"),
                   "the same file state keeps its last-good values");
        let same = cache.variant(&path, "").unwrap().unwrap();
        assert_eq!(same.capture_time_ns, Some(12));
        assert_eq!(same.capture_time_raw.as_deref(), Some("time1"));
        assert_eq!(same.timezone_offset_seconds, Some(60));

        let row = cache.pending_analyses(0, 8).unwrap().remove(0);
        assert!(cache.finish_incomplete_metadata(&row, "edit-2").unwrap());
        assert_eq!(cache.metadata(variant.id).unwrap(), None,
                   "a changed sidecar cannot inherit the old JSON");
        let changed = cache.variant(&path, "").unwrap().unwrap();
        assert_eq!(changed.edited_fingerprint, "edit-2");
        assert_eq!(changed.capture_time_ns, None);
        assert_eq!(changed.capture_time_raw, None);
        assert_eq!(changed.timezone_offset_seconds, None);
        assert!(cache.path_metadata(&path).unwrap().is_empty(),
                "folder reads cannot accept stale JSON as current");
    }

    #[test]
    fn cache_transfer_rejects_changed_snapshots_and_invalidation_keeps_original_analysis() {
        let cache = cache();
        let a = cache
            .upsert_variant("/p/a.jpg", "", "raw", "edit1", None, None, None)
            .unwrap();
        cache
            .put_analysis(a.id, "original", "raw", 1, "m", &[1])
            .unwrap();
        cache
            .put_analysis(a.id, "edited", "edit1", 1, "m", &[2])
            .unwrap();
        cache.store_metadata(a.id, "{}").unwrap();
        cache.invalidate_edited("/p/a.jpg", "").unwrap();
        assert_eq!(
            cache.analysis(a.id, "original", 1, "m").unwrap(),
            Some(vec![1])
        );
        assert_eq!(cache.analysis(a.id, "edited", 1, "m").unwrap(), None);
        assert_eq!(cache.metadata(a.id).unwrap(), None);
        cache
            .upsert_variant("/p/a.jpg", "", "raw", "edit2", None, None, None)
            .unwrap();
        assert!(!cache
            .transferred("/p/a.jpg", "/p/b.jpg", "raw", std::slice::from_ref(&a), true)
            .unwrap());
        assert!(cache.variant("/p/b.jpg", "").unwrap().is_none());
        assert!(cache.variant("/p/a.jpg", "").unwrap().is_some());
        cache.remove_variant("/p/a.jpg", "").unwrap();
        assert_eq!(cache.analysis(a.id, "original", 1, "m").unwrap(), None);
    }

    #[test]
    fn stale_metadata_writes_are_rejected_and_source_changes_clear_siblings() {
        let cache = cache();
        let a = cache
            .upsert_variant("/p/a.jpg", "", "raw1", "edit1", None, None, None)
            .unwrap();
        let b = cache
            .upsert_variant("/p/a.jpg", "version:2", "raw1", "copy1", None, None, None)
            .unwrap();
        assert!(cache
            .store_metadata_if_current(a.id, "raw1", "edit1", "{}")
            .unwrap());
        assert!(cache
            .store_metadata_if_current(b.id, "raw1", "copy1", "{}")
            .unwrap());
        cache
            .upsert_variant("/p/a.jpg", "", "raw1", "edit2", None, None, None)
            .unwrap();
        assert_eq!(cache.metadata(a.id).unwrap(), None);
        assert!(!cache
            .store_metadata_if_current(a.id, "raw1", "edit1", "stale")
            .unwrap());
        assert_eq!(cache.metadata(b.id).unwrap().as_deref(), Some("{}"));
        cache
            .upsert_variant("/p/a.jpg", "", "raw2", "edit3", None, None, None)
            .unwrap();
        assert_eq!(cache.metadata(b.id).unwrap(), None);
        assert!(!cache
            .store_metadata_if_current(b.id, "raw1", "copy1", "stale source")
            .unwrap());
    }

    #[test]
    fn ids_are_cache_owned_stable_and_copies_are_separate() {
        let cache = cache();
        let original = cache
            .upsert_variant(
                "/photos/a.raw",
                "",
                "raw-v1",
                "edit-v1",
                Some(1_735_000_123_456_789_123),
                Some("2024:12:31 23:59:59.123456789"),
                Some(-28800),
            )
            .unwrap();
        let again = cache
            .upsert_variant(
                "/photos/a.raw",
                "",
                "raw-v1",
                "edit-v1",
                Some(1_735_000_123_456_789_123),
                Some("2024:12:31 23:59:59.123456789"),
                Some(-28800),
            )
            .unwrap();
        let copy = cache
            .upsert_variant(
                "/photos/a.raw",
                "darktable-copy-2",
                "raw-v1",
                "edit-copy",
                Some(1_735_000_123_456_789_123),
                Some("2024:12:31 23:59:59.123456789"),
                Some(-28800),
            )
            .unwrap();
        assert_eq!(original.id, again.id);
        assert_eq!(original.asset_id, copy.asset_id);
        assert_ne!(original.id, copy.id);
        assert_eq!(original.capture_time_ns, Some(1_735_000_123_456_789_123));
        assert_eq!(
            original.capture_time_raw.as_deref(),
            Some("2024:12:31 23:59:59.123456789")
        );
        assert_eq!(original.timezone_offset_seconds, Some(-28800));
        cache
            .store_metadata(original.id, r#"{"maker":"Example"}"#)
            .unwrap();
        assert_eq!(
            cache.metadata(original.id).unwrap().as_deref(),
            Some(r#"{"maker":"Example"}"#)
        );
    }

    #[test]
    fn original_or_edited_changes_invalidate_analysis_and_version_is_keyed() {
        let cache = cache();
        let v = cache
            .upsert_variant("/photos/a.raw", "", "raw-v1", "edit-v1", None, None, None)
            .unwrap();
        assert!(cache
            .put_analysis(v.id, "original", "raw-v1", 1, "clip-vit-b32-a", &[1, 2, 3])
            .unwrap());
        assert!(cache
            .put_analysis(v.id, "edited", "edit-v1", 1, "clip-vit-b32-a", &[4, 5, 6])
            .unwrap());
        assert_eq!(
            cache
                .analysis(v.id, "original", 1, "clip-vit-b32-a")
                .unwrap(),
            Some(vec![1, 2, 3])
        );
        assert_eq!(
            cache.analysis(v.id, "edited", 2, "clip-vit-b32-a").unwrap(),
            None
        );
        let copy = cache
            .upsert_variant(
                "/photos/a.raw",
                "darktable-copy-2",
                "raw-v1",
                "edit-copy",
                None,
                None,
                None,
            )
            .unwrap();
        assert_eq!(
            cache
                .analysis(copy.id, "original", 1, "clip-vit-b32-a")
                .unwrap(),
            Some(vec![1, 2, 3])
        );
        cache
            .upsert_variant("/photos/a.raw", "", "raw-v1", "edit-v2", None, None, None)
            .unwrap();
        assert_eq!(
            cache
                .analysis(v.id, "original", 1, "clip-vit-b32-a")
                .unwrap(),
            Some(vec![1, 2, 3])
        );
        assert_eq!(
            cache.analysis(v.id, "edited", 1, "clip-vit-b32-a").unwrap(),
            None
        );
        assert!(!cache
            .put_analysis(v.id, "edited", "edit-v1", 1, "clip-vit-b32-a", &[4])
            .unwrap());
        assert!(cache
            .put_analysis(v.id, "edited", "edit-v2", 1, "clip-vit-b32-a", &[4])
            .unwrap());
        cache
            .upsert_variant("/photos/a.raw", "", "raw-v2", "edit-v2", None, None, None)
            .unwrap();
        assert_eq!(
            cache
                .analysis(v.id, "original", 1, "clip-vit-b32-a")
                .unwrap(),
            None
        );
        assert_eq!(
            cache.analysis(v.id, "edited", 1, "clip-vit-b32-a").unwrap(),
            None
        );
    }

    #[test]
    fn verified_move_preserves_id_and_analysis_but_delete_cascades() {
        let cache = cache();
        let v = cache
            .upsert_variant("/old/a.raw", "", "raw-v1", "edit-v1", None, None, None)
            .unwrap();
        assert!(cache
            .put_analysis(v.id, "edited", "edit-v1", 1, "clip-vit-b32-a", &[9])
            .unwrap());
        assert!(cache.relocate_verified(v.asset_id, "/new/a.raw").unwrap());
        assert_eq!(cache.asset(v.asset_id).unwrap().unwrap().path, "/new/a.raw");
        assert_eq!(
            cache.analysis(v.id, "edited", 1, "clip-vit-b32-a").unwrap(),
            Some(vec![9])
        );
        assert!(cache.remove_asset(v.asset_id).unwrap());
        assert_eq!(
            cache.analysis(v.id, "edited", 1, "clip-vit-b32-a").unwrap(),
            None
        );
    }

    fn unit(axis: usize) -> Vec<f32> {
        let mut v = vec![0.0f32; 512];
        v[axis] = 1.0;
        v
    }
    fn bytes(v: &[f32]) -> Vec<u8> {
        v.iter().flat_map(|x| x.to_le_bytes()).collect()
    }
    fn store(cache: &CatalogIndex, variant: i64, subject: &str, fingerprint: &str, model: &str, v: &[f32]) {
        assert!(cache
            .put_analysis(variant, subject, fingerprint, crate::local_search::ANALYSIS_VERSION, model, &bytes(v))
            .unwrap());
    }

    #[test]
    fn reusable_embedding_hit_miss_and_stale_fingerprint() {
        let cache = cache();
        let model = crate::local_search::MODEL_VERSION;
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", true).unwrap(), None, "unknown photo");
        let v = cache.upsert_variant("/p/a.jpg", "", "raw", "edit", None, None, None).unwrap();
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", true).unwrap(), None, "no analysis yet");
        store(&cache, v.id, "original", "raw", model, &unit(3));
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", false).unwrap(), Some(unit(3)));
        // the file changed since: the stored vector describes another picture
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw-newer", "edit", false).unwrap(), None);
        assert_eq!(cache.reusable_embedding("/p/other.jpg", "", "raw", "edit", false).unwrap(), None);
    }

    #[test]
    fn reusable_embedding_needs_the_pinned_model_and_a_unit_vector() {
        let cache = cache();
        let v = cache.upsert_variant("/p/a.jpg", "", "raw", "edit", None, None, None).unwrap();
        store(&cache, v.id, "original", "raw", "some-other-revision", &unit(1));
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", true).unwrap(), None, "wrong model");
        let b = cache.upsert_variant("/p/b.jpg", "", "raw", "edit", None, None, None).unwrap();
        let mut odd = unit(1);
        odd[0] = 0.5; // not unit length
        store(&cache, b.id, "original", "raw", crate::local_search::MODEL_VERSION, &odd);
        assert_eq!(cache.reusable_embedding("/p/b.jpg", "", "raw", "edit", true).unwrap(), None, "not normalized");
    }

    #[test]
    fn reusable_embedding_edited_rule() {
        let cache = cache();
        let model = crate::local_search::MODEL_VERSION;
        let copy = cache.upsert_variant("/p/a.jpg", "", "raw", "edit", None, None, None).unwrap();
        let virtual_copy = cache.upsert_variant("/p/a.jpg", "version:2", "raw", "edit-v2", None, None, None).unwrap();
        store(&cache, copy.id, "edited", "edit", model, &unit(5));
        store(&cache, virtual_copy.id, "edited", "edit-v2", model, &unit(6));
        // an unedited photo (no sidecar) may use its edited analysis
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", true).unwrap(), Some(unit(5)));
        // a photo with a sidecar never does, whatever the sidecar holds
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", false).unwrap(), None);
        // the edit fingerprint must still be the stored one
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit-changed", true).unwrap(), None);
        // each copy reads its own edited analysis only
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "version:2", "raw", "edit-v2", true).unwrap(), Some(unit(6)));
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "version:3", "raw", "edit-v2", true).unwrap(), None);
        // an original analysis serves every copy and wins over an edited one
        store(&cache, copy.id, "original", "raw", model, &unit(9));
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "version:2", "raw", "edit-v2", false).unwrap(), Some(unit(9)));
        assert_eq!(cache.reusable_embedding("/p/a.jpg", "", "raw", "edit", true).unwrap(), Some(unit(9)));
    }

    #[test]
    fn a_cleared_row_never_comes_back_under_the_same_id() {
        let c = cache();
        let v = c.upsert_variant("/p/a.jpg", "", "o", "e", None, None, None).unwrap();
        c.put_analysis(v.id, "edited", "e", 1, "m", &[1]).unwrap();
        c.clear().unwrap();
        let after = c.counts().unwrap();
        assert_eq!((after.assets, after.variants, after.metadata, after.analyses), (0, 0, 0, 0));
        let new = c.upsert_variant("/p/a.jpg", "", "o", "e", None, None, None).unwrap();
        assert!(new.id > v.id);
        // a job that started before the clear cannot store its result on the new row
        assert!(c.put_analysis(v.id, "edited", "e", 1, "m", &[1]).is_err());
    }

    #[test]
    fn clear_embeddings_keeps_everything_but_the_analyses() {
        let c = cache();
        let v = c.upsert_variant("/p/a.jpg", "", "o", "e", None, None, None).unwrap();
        c.store_metadata(v.id, "{}").unwrap();
        c.put_analysis(v.id, "original", "o", 1, "m", &[1]).unwrap();
        c.put_analysis(v.id, "edited", "e", 1, "m", &[1]).unwrap();
        c.clear_embeddings().unwrap();
        let n = c.counts().unwrap();
        assert_eq!((n.assets, n.variants, n.metadata, n.analyses), (1, 1, 1, 0));
        assert_eq!(c.variant("/p/a.jpg", "").unwrap().unwrap().id, v.id);
        // the photo is waiting to be analyzed again
        assert!(c.pending_analyses(0, 8).unwrap()[0].needs_edited);
    }

    #[test]
    fn a_verified_move_or_copy_into_another_folder_carries_the_analyses() {
        let c = cache();
        let v = c.upsert_variant("/old/a.jpg", "", "o", "e", Some(5), Some("t"), Some(0)).unwrap();
        let copy = c.upsert_variant("/old/a.jpg", "version:1", "o", "e1", Some(5), Some("t"), Some(0)).unwrap();
        c.store_metadata(v.id, r#"{"path":"/old/a.jpg","filename":"a.jpg","iso":100}"#).unwrap();
        c.put_analysis(v.id, "original", "o", 1, "m", &[1]).unwrap();
        c.put_analysis(copy.id, "edited", "e1", 1, "m", &[2]).unwrap();
        let rows = c.path_variants("/old/a.jpg").unwrap();

        // a copy gets rows of its own
        assert!(c.transferred("/old/a.jpg", "/copy/b.jpg", "o", &rows, false).unwrap());
        let copied = c.path_variants("/copy/b.jpg").unwrap();
        assert_eq!(copied.len(), 2);
        assert_ne!(copied[0].asset_id, v.asset_id);
        assert_eq!(c.analysis(copied[1].id, "edited", 1, "m").unwrap(), Some(vec![2]));
        assert_eq!(c.analysis(copied[0].id, "original", 1, "m").unwrap(), Some(vec![1]));

        // a move keeps them, and replaces a stale row at the destination
        c.upsert_variant("/new/a.jpg", "", "stale", "stale", None, None, None).unwrap();
        assert!(c.transferred("/old/a.jpg", "/new/a.jpg", "o", &rows, true).unwrap());
        assert!(c.variant("/old/a.jpg", "").unwrap().is_none());
        let moved = c.variant("/new/a.jpg", "").unwrap().unwrap();
        assert_eq!((moved.id, moved.asset_id), (v.id, v.asset_id));
        assert_eq!(c.analysis(moved.id, "original", 1, "m").unwrap(), Some(vec![1]));
        let json: serde_json::Value = serde_json::from_str(&c.metadata(moved.id).unwrap().unwrap()).unwrap();
        assert_eq!((json["path"].as_str(), json["iso"].as_i64()), (Some("/new/a.jpg"), Some(100)));
    }

    #[test]
    fn a_move_into_an_excluded_folder_leaves_nothing_behind() {
        let c = cache();
        let v = c.upsert_variant("/p/a.jpg", "", "o", "e", None, None, None).unwrap();
        c.set_excluded(vec![PathBuf::from("/p/Exports")]);
        // a copy leaves the original's rows alone
        assert!(!c.transferred("/p/a.jpg", "/p/Exports/a.jpg", "o", std::slice::from_ref(&v), false).unwrap());
        assert!(c.variant("/p/a.jpg", "").unwrap().is_some());
        assert!(!c.transferred("/p/a.jpg", "/p/Exports/a.jpg", "o", std::slice::from_ref(&v), true).unwrap());
        assert_eq!(c.counts().unwrap().assets, 0);
    }

    #[test]
    fn a_photo_in_an_indexed_folder_uses_the_index_s_own_row() {
        let c = cache();
        c.db.exec_priority(|conn| {
            conn.execute_batch(
                "INSERT INTO sources(id,name,kind,volume_key,mount_path,rel_root,role,created_at) VALUES(7,'P','local','uuid:p','/p','','explicit',1);
                 INSERT INTO dirs(id,source_id,parent_id,rel_path) VALUES(1,7,NULL,''),(2,7,1,'2026');
                 INSERT INTO photos(id,source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at)
                   VALUES(40,7,2,'a.jpg','2026/a.jpg','jpg',10,1,1,1);",
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
        let v = c.upsert_variant("/p/2026/a.jpg", "", "o", "e", None, None, None).unwrap();
        assert_eq!(v.asset_id, 40, "no second row for a photo the scan found");
        let new = c.upsert_variant("/p/2026/sub/b.jpg", "", "o", "e", None, None, None).unwrap();
        assert_eq!(c.asset(new.asset_id).unwrap().unwrap().path, "/p/2026/sub/b.jpg");
        let browsed: i64 = c.db.read().unwrap()
            .query_row("SELECT COUNT(*) FROM sources WHERE role='browsed'", [], |r| r.get(0)).unwrap();
        assert_eq!(browsed, 0);
    }

    #[test]
    fn a_failed_photo_is_tried_again_by_a_new_version_or_after_a_month() {
        let c = cache();
        c.upsert_variant("/p/a.jpg", "", "o", "e", None, None, None).unwrap();
        let row = c.pending_analyses(0, 1).unwrap().remove(0);
        assert!(c.finish_analysis_metadata(&row, "e", "{}", (None, None, None)).unwrap());
        let (version, model) = (crate::local_search::ANALYSIS_VERSION, crate::local_search::MODEL_VERSION);
        assert!(c.put_analysis_failure(&row, "edited", version, model).unwrap());
        assert!(c.pending_analyses(0, 1).unwrap().is_empty());
        assert!(c.pending_analysis_paths(0, 1).unwrap().is_empty());
        c.set_render_failures(0, "0.0.1");
        assert_eq!(c.pending_analyses(0, 1).unwrap().len(), 1);
        c.set_render_failures(31 * 24 * 3600, APP_VERSION);
        assert_eq!(c.pending_analyses(0, 1).unwrap().len(), 1);
        // a failure of a picture that has changed since is not stored
        c.upsert_variant("/p/a.jpg", "", "o", "e2", None, None, None).unwrap();
        assert!(!c.put_analysis_failure(&row, "edited", version, model).unwrap());
    }

    #[test]
    fn candidates_pages_past_256_with_virtual_copies_and_embeddings() {
        let c = cache();
        let mut items = Vec::with_capacity(300);
        let paths: Vec<String> = (0..150).map(|i| format!("/p/img_{i:03}.jpg")).collect();
        for p in &paths {
            items.push(BatchItem {
                path: p,
                copy_key: "",
                original: "orig",
                edited: "edit-0",
                capture_time_ns: None,
                capture_time_raw: None,
                timezone_offset_seconds: None,
                metadata: None,
            });
            items.push(BatchItem {
                path: p,
                copy_key: "version:1",
                original: "orig",
                edited: "edit-1",
                capture_time_ns: None,
                capture_time_raw: None,
                timezone_offset_seconds: None,
                metadata: None,
            });
        }
        let inserted: Vec<Variant> = c
            .upsert_metadata_batch(&items)
            .unwrap()
            .into_iter()
            .map(Option::unwrap)
            .collect();
        assert_eq!(inserted.len(), 300);

        // Attach an original embedding to photo 0 and an edited embedding to photo 149's copy.
        let first_base = &inserted[0];
        let first_copy = &inserted[1];
        let last_base = &inserted[298];
        let last_copy = &inserted[299];
        assert!(c.put_analysis(first_base.id, "original", "orig", 1, "m1", &[1, 2]).unwrap());
        assert!(c.put_analysis(last_copy.id, "edited", "edit-1", 1, "m1", &[9, 8]).unwrap());

        assert!(c.candidates(0, "invalid", 1, "m1", true).is_err());

        // Page with edited embeddings: 256 then 44 then empty.
        let p1 = c.candidates(0, "edited", 1, "m1", true).unwrap();
        assert_eq!(p1.len(), 256);
        let p2 = c.candidates(p1.last().unwrap().variant_id, "edited", 1, "m1", true).unwrap();
        assert_eq!(p2.len(), 44);
        assert!(c.candidates(p2.last().unwrap().variant_id, "edited", 1, "m1", true).unwrap().is_empty());

        let all_edited: Vec<Candidate> = p1.into_iter().chain(p2).collect();
        assert!(all_edited.windows(2).all(|w| w[0].variant_id < w[1].variant_id));
        let last_base_row = all_edited.iter().find(|r| r.variant_id == last_base.id).unwrap();
        let last_copy_row = all_edited.iter().find(|r| r.variant_id == last_copy.id).unwrap();
        assert_eq!(last_base_row.embedding, None);
        assert_eq!(last_copy_row.embedding, Some(vec![9, 8]));

        // Original embedding is shared by both copies of photo 0.
        let orig_page = c.candidates(0, "original", 1, "m1", true).unwrap();
        let base_row = orig_page.iter().find(|r| r.variant_id == first_base.id).unwrap();
        let copy_row = orig_page.iter().find(|r| r.variant_id == first_copy.id).unwrap();
        assert_eq!(base_row.embedding, Some(vec![1, 2]));
        assert_eq!(copy_row.embedding, Some(vec![1, 2]));

        // with_embedding = false returns NULL embeddings even when analyses exist.
        let no_emb = c.candidates(0, "original", 1, "m1", false).unwrap();
        assert_eq!(no_emb.len(), 256);
        assert!(no_emb.iter().all(|r| r.embedding.is_none()));
    }

    #[test]
    fn finish_analysis_metadata_guards_stale_fingerprints_and_existing_metadata() {
        let c = cache();
        let v = c.upsert_variant("/p/a.jpg", "", "orig-1", "edit-1", None, None, None).unwrap();
        let row = c.pending_analyses(0, 1).unwrap().remove(0);

        assert!(c
            .finish_analysis_metadata(&row, "edit-1", r#"{"camera":"OM-1"}"#, (Some(42), Some("2026:01:01 00:00:00"), Some(3600)))
            .unwrap());
        assert_eq!(c.metadata(v.id).unwrap().as_deref(), Some(r#"{"camera":"OM-1"}"#));
        let refreshed = c.variant("/p/a.jpg", "").unwrap().unwrap();
        assert_eq!(refreshed.capture_time_ns, Some(42));
        assert_eq!(refreshed.capture_time_raw.as_deref(), Some("2026:01:01 00:00:00"));
        assert_eq!(refreshed.timezone_offset_seconds, Some(3600));

        // Second call without metadata_refresh is rejected so it cannot overwrite newer metadata.
        assert!(!c.finish_analysis_metadata(&row, "edit-1", r#"{"camera":"STALE"}"#, (None, None, None)).unwrap());
        assert_eq!(c.metadata(v.id).unwrap().as_deref(), Some(r#"{"camera":"OM-1"}"#));

        // If the photo was edited since `row` was read, finish_analysis_metadata returns false.
        c.upsert_variant("/p/a.jpg", "", "orig-1", "edit-2", None, None, None).unwrap();
        assert!(!c.finish_analysis_metadata(&row, "edit-1", r#"{"camera":"STALE"}"#, (None, None, None)).unwrap());
        assert_eq!(c.metadata(v.id).unwrap(), None);
    }

    #[test]
    fn the_photos_own_vector_needs_the_same_file_and_model_and_goes_with_its_edit() {
        use crate::local_search::{ANALYSIS_VERSION as A, MODEL_VERSION as M};
        let c = cache();
        let mut raw = vec![0u8; 2048];
        raw[..4].copy_from_slice(&1.0f32.to_le_bytes());
        let v = c.upsert_variant("/p/a.jpg", "", "orig", "edit", None, None, None).unwrap();
        let copy = c.upsert_variant("/p/a.jpg", "version:1", "orig", "edit-copy", None, None, None).unwrap();
        c.put_analysis(copy.id, "edited", "edit-copy", A, M, &raw).unwrap();
        assert!(c.photo_embedding("/p/a.jpg", "orig").unwrap().is_none(), "a virtual copy is not the photo");
        c.put_analysis(v.id, "edited", "edit", A, "another-model", &raw).unwrap();
        assert!(c.photo_embedding("/p/a.jpg", "orig").unwrap().is_none(), "another model");
        c.put_analysis(v.id, "edited", "edit", A, M, &raw).unwrap();
        assert_eq!(c.photo_embedding("/p/a.jpg", "orig").unwrap().unwrap()[0], 1.0);
        assert!(c.photo_embedding("/p/a.jpg", "other").unwrap().is_none(), "another file");
        // a metadata read that finds another edit drops the vector of the old one
        let row = c.pending_analyses(0, 8).unwrap().into_iter().find(|r| r.variant_id == v.id).unwrap();
        assert!(c.finish_analysis_metadata(&row, "edit-2", "{}", (None, None, None)).unwrap());
        assert!(c.photo_embedding("/p/a.jpg", "orig").unwrap().is_none(), "the edit changed");
        c.put_analysis(v.id, "original", "orig", A, M, &raw).unwrap();
        assert!(c.photo_embedding("/p/a.jpg", "orig").unwrap().is_some());
    }
}
