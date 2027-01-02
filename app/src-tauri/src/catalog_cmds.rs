// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Catalog commands for the page: sources, scans, status. The database is
//! opened on first use from the runtime directory and kept; a scan runs on its
//! own thread and reports through two events:
//!
//! * `catalog://scan-progress` with a `Progress` (at most about 4 a second per scan)
//! * `catalog://scan-finished` with a `ScanSummary` (never dropped)
//!
//! `jobs_active` answers the same thing for a page that missed an event.

use crate::catalog_db::{CatalogDb, FILE, SCHEMA_VERSION};
use crate::catalog_meta_job::{coverage, run_metadata, MetaConfig, MetaProgress};
use crate::catalog_scan::{run_scan, Progress, RealFs, ScanConfig, ScanControl, ScanOptions};
use crate::catalog_sources::{
    self as sources, availability, list_sources, rescan_key, system_uuid_of, AddError, AddOptions, Availability, MountTable, RelinkCheck,
    RemovePreview, Source, SourceStatus, SourceUpdate,
};
use crate::typed_catalog::*;
use crate::AppState;
use rusqlite::OptionalExtension;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

pub const EVENT_PROGRESS: &str = "catalog://scan-progress";
pub const EVENT_FINISHED: &str = "catalog://scan-finished";
/// A `MetaProgress` (at most about 4 a second per source) and, at the end, a `MetaSummary`.
pub const EVENT_META_PROGRESS: &str = "catalog://metadata-progress";
pub const EVENT_META_FINISHED: &str = "catalog://metadata-finished";

struct Active {
    source_id: i64,
    ctl: Arc<ScanControl>,
    progress: Arc<Mutex<Option<Progress>>>,
    done: Arc<(Mutex<bool>, Condvar)>,
    /// The exclusions the scan works with; None until it has read them. Taken alone, or after
    /// `Catalog.scans`; no disk, database or settings call while it is held.
    using: Arc<Mutex<Option<Using>>>,
}

/// The exclusions a scan was started with.
struct Using {
    /// The list as the settings have it, sorted (`plain_excluded`).
    plain: Vec<PathBuf>,
    /// What of it lies in the scan's source (`excluded_rel_paths`).
    rels: Vec<String>,
}

/// The excluded folders as the settings have them, to tell one list from another. Reads no disk.
fn plain_excluded(settings: &crate::settings::Settings) -> Vec<PathBuf> {
    let mut v = crate::catalog_settings::effective_excluded(settings);
    v.sort();
    v
}

/// What a scan of the source at `root` leaves out, noted in `using` for a sync to compare with.
/// A sync that finds nothing noted yet leaves the scan alone: it runs after its change was saved,
/// so the second look here, which comes after the note, sees that change.
fn take_exclusions(settings: &crate::settings::Settings, root: &Path, using: &Mutex<Option<Using>>) -> Vec<String> {
    loop {
        let plain = plain_excluded(settings);
        let rels = crate::catalog_settings::excluded_rel_paths(root, &crate::catalog_settings::resolve_excluded(plain.clone()));
        *using.lock().unwrap_or_else(|e| e.into_inner()) = Some(Using { plain: plain.clone(), rels: rels.clone() });
        if plain_excluded(settings) == plain {
            return rels;
        }
    }
}

struct ActiveMeta {
    source_id: i64,
    ctl: Arc<ScanControl>,
    progress: Arc<Mutex<Option<MetaProgress>>>,
    done: Arc<(Mutex<bool>, Condvar)>,
    /// A scan of the source ended while this job read: it runs once more, for photos it may have
    /// passed. Changed and looked at only with `Catalog.metas` locked.
    again: AtomicBool,
}

impl ActiveMeta {
    /// Ends the job, with the run it still owed. A scan that ends later can ask for one again.
    fn cancel(&self) {
        self.again.store(false, Ordering::Relaxed);
        self.ctl.cancel();
    }
}

struct ActiveScanGuard {
    cat: Arc<Catalog>,
    source_id: i64,
    done: Arc<(Mutex<bool>, Condvar)>,
}

impl Drop for ActiveScanGuard {
    fn drop(&mut self) {
        self.cat.scans.lock().unwrap_or_else(|e| e.into_inner()).retain(|a| a.source_id != self.source_id);
        let (lock, cv) = &*self.done;
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
        cv.notify_all();
    }
}

struct ActiveMetaGuard {
    cat: Arc<Catalog>,
    done: Arc<(Mutex<bool>, Condvar)>,
}

impl Drop for ActiveMetaGuard {
    fn drop(&mut self) {
        // by the job, not the source: `read_in_turn` took this one off, and another may be there by now
        self.cat.metas.lock().unwrap_or_else(|e| e.into_inner()).retain(|a| !Arc::ptr_eq(&a.done, &self.done));
        let (lock, cv) = &*self.done;
        *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
        cv.notify_all();
    }
}

struct Catalog {
    db: Arc<CatalogDb>,
    scans: Mutex<Vec<Active>>,
    metas: Mutex<Vec<ActiveMeta>>,
    /// Cached source_id of the Accelerator source (0 when none), so `catalog_tree_children`
    /// can dispatch without opening SQLite or querying `sources` on cache hits.
    accel_source_id: AtomicI64,
}

static CATALOG: Mutex<Option<Arc<Catalog>>> = Mutex::new(None);

fn lookup_accel_source_id(db: &CatalogDb) -> i64 {
    db.read()
        .ok()
        .and_then(|c| {
            c.query_row(
                "SELECT id FROM sources WHERE kind=?1 LIMIT 1",
                rusqlite::params![crate::catalog_container::KIND],
                |r| r.get::<_, i64>(0),
            )
            .ok()
        })
        .unwrap_or(0)
}

/// Returns the already-opened catalog without touching disk or SQLite.
fn catalog_if_open() -> Option<Arc<Catalog>> {
    CATALOG.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub(crate) fn db_if_open() -> Option<Arc<CatalogDb>> {
    catalog_if_open().map(|c| c.db.clone())
}

/// Registers the startup-opened `CatalogDb` so `catalog(app)` reuses the same
/// handle instead of trying to acquire a second exclusive lock on `catalog.sqlite`.
pub(crate) fn share_db(db: Arc<CatalogDb>) {
    let accel_id = lookup_accel_source_id(&db);
    let created = Arc::new(Catalog {
        db,
        scans: Mutex::new(Vec::new()),
        metas: Mutex::new(Vec::new()),
        accel_source_id: AtomicI64::new(accel_id),
    });
    let mut slot = CATALOG.lock().unwrap_or_else(|e| e.into_inner());
    let _ = slot.get_or_insert(created);
}

/// One sync, or one Remove from Library Index, at a time. Taken before every other lock here: the settings'
/// (catalog_settings.rs, `WRITE`), then `Catalog.scans` with `Active.using`, or `Catalog.metas`, each let go before the
/// sync waits for a job or uses the database. No job takes it, so the wait cannot be for itself.
static SYNC_LOCK: Mutex<()> = Mutex::new(());

/// Syncs `settings.json` (`immage.library.folders`, `immage.catalog.excluded`,
/// `immage.catalog.autoIndex`) into `catalog.sqlite`.
/// - Cancels the scans that work with other exclusions, and offers their sources again.
/// - Purges excluded paths from existing sources and updates `exclusions`.
/// - When `autoIndex` is on, registers non-excluded, non-Accelerator Folders
///   roots as `role = 'auto'` sources (local drives: `scan_policy = 'launch'`;
///   network/NAS mounts: `scan_policy = 'manual'`).
pub(crate) fn sync_auto_sources(
    db: &CatalogDb,
    settings: &crate::settings::Settings,
    accelerator_root: Option<&Path>,
) -> Result<Vec<i64>, String> {
    sync_sources(catalog_if_open().as_deref(), db, settings, accelerator_root)
}

/// `sync_auto_sources` with the jobs running on `db`, if any can.
fn sync_sources(
    jobs: Option<&Catalog>,
    db: &CatalogDb,
    settings: &crate::settings::Settings,
    accelerator_root: Option<&Path>,
) -> Result<Vec<i64>, String> {
    let _sync_guard = SYNC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let cfg = crate::catalog_settings::prune_removed(settings)?;
    let plain = plain_excluded(settings);
    let excluded = crate::catalog_settings::resolve_excluded(plain.clone());

    let table = MountTable::current();
    let (existing, auto) = {
        let conn = db.read().map_err(|e| e.to_string())?;
        (list_sources(&conn).map_err(|e| e.to_string())?, auto_sources(&conn).map_err(|e| e.to_string())?)
    };
    let excl_rows: Vec<Exclusions> = existing
        .iter()
        .filter(|s| s.kind != crate::catalog_container::KIND)
        .filter_map(|s| {
            let root = crate::catalog_stats::root_of(s, &availability(&table, s, &system_uuid_of));
            // not known where it is: nothing says its exclusions changed
            (!root.is_empty()).then(|| Exclusions {
                source_id: s.id,
                auto: auto.contains(&s.id),
                rels: crate::catalog_settings::excluded_rel_paths(Path::new(&root), &excluded),
            })
        })
        .collect();
    let cancelled = match jobs {
        Some(cat) => cancel_outdated(cat, db, &plain, &excl_rows)?,
        None => Vec::new(),
    };
    let _ = purge_excluded_paths(db, &excluded)?;

    // Sync `exclusions` for every non-accelerator source. A folder that is no longer excluded has
    // no rows left, so its source is marked for a full scan, until one ends (`rescan_key`).
    db.exec_priority(move |c| {
        let e = |e: rusqlite::Error| e.to_string();
        let tx = c.transaction().map_err(e)?;
        for Exclusions { source_id: sid, rels, .. } in excl_rows {
            if rels.iter().any(|r| r.is_empty()) {
                let auto: bool = tx
                    .query_row("SELECT EXISTS(SELECT 1 FROM sources WHERE id=?1 AND role='auto')", [sid], |r| r.get(0))
                    .map_err(e)?;
                if auto {
                    sources::delete_source(&tx, sid)?;
                    continue;
                }
            }
            let before: Vec<String> = {
                let mut q = tx.prepare("SELECT rel_path FROM exclusions WHERE source_id=?1").map_err(e)?;
                let rows = q.query_map([sid], |r| r.get(0)).map_err(e)?;
                rows.collect::<Result<_, _>>().map_err(e)?
            };
            // one cancelled above has its mark, or Stop has changed that since
            if !cancelled.contains(&sid) && before.iter().any(|b| !crate::catalog_scan::is_rel_excluded(b, &rels)) {
                mark_rescan(&tx, sid).map_err(e)?;
            }
            tx.execute("DELETE FROM exclusions WHERE source_id=?1", [sid]).map_err(e)?;
            for rel in rels {
                tx.execute("INSERT OR IGNORE INTO exclusions(source_id,rel_path) VALUES(?1,?2)", rusqlite::params![sid, rel])
                    .map_err(e)?;
            }
        }
        tx.commit().map_err(e)
    })?;

    // read again: an automatic source whose whole folder is excluded is gone
    let (existing, rescan) = {
        let conn = db.read().map_err(|e| e.to_string())?;
        let mut rescan = Vec::new();
        for s in &existing {
            if rescan_mark(&conn, s.id).map_err(|e| e.to_string())?.as_deref() == Some(RESCAN_NOW) {
                rescan.push(s.id);
            }
        }
        (list_sources(&conn).map_err(|e| e.to_string())?, rescan)
    };
    // one that overlaps the Accelerator's folder would be refused (`covered`), and offered for ever
    let can_scan = |s: &Source| {
        matches!(availability(&table, s, &system_uuid_of), Availability::Online { .. })
            && source_root(&table, s).is_some_and(|at| crate::catalog_container::accelerator_overlap(accelerator_root, &at).is_none())
    };
    // asked for by name, so a network folder too, and with automatic indexing off
    let mut to_scan: Vec<i64> = existing.iter().filter(|s| rescan.contains(&s.id) && can_scan(s)).map(|s| s.id).collect();

    if !cfg.auto_index {
        return Ok(to_scan);
    }

    let mut covered_roots: Vec<PathBuf> = existing
        .iter()
        .filter(|s| s.kind != crate::catalog_container::KIND)
        .filter_map(|s| {
            let r = crate::catalog_stats::root_of(s, &availability(&table, s, &system_uuid_of));
            (!r.is_empty()).then(|| crate::catalog_settings::normalize_path(Path::new(&r)))
        })
        .collect();

    // Also include existing auto/launch local sources that were never scanned yet.
    for s in &existing {
        if s.kind == crate::catalog_container::KIND
            || s.scan_policy != "launch"
            || s.state != "never_indexed"
            || to_scan.contains(&s.id)
        {
            continue;
        }
        let is_net = sources::treats_as_network(s, crate::volumes::is_network_fs(&s.fs_type));
        if !is_net && can_scan(s) {
            to_scan.push(s.id);
        }
    }

    let mut added_local = to_scan;
    for folder in crate::catalog_settings::library_folders(settings) {
        let path = crate::catalog_settings::normalize_path(Path::new(&folder));
        if !path.is_absolute()
            || cfg.removed.contains(&folder)
            || crate::catalog_settings::is_excluded(&path, &excluded)
            || crate::catalog_container::accelerator_overlap(accelerator_root, &path).is_some()
            || covered_roots.iter().any(|r| crate::clip_providers::path_within(&path, r))
        {
            continue;
        }
        if !crate::volumes::answering(&path) || !path.is_dir() {
            continue;
        }
        let is_net = match sources::resolve(&table, &path, &system_uuid_of) {
            sources::Resolved::Mounted { id, .. } => id.kind == "nas" || crate::volumes::is_network_fs(&id.fs_type),
            sources::Resolved::Asleep { .. } => true,
            sources::Resolved::Unknown => false,
        };
        let opts = AddOptions {
            name: None,
            policy: if is_net { "manual".into() } else { "launch".into() },
            include_subfolders: true,
            treat_as_network: is_net.then_some(true),
            allow_offline: false,
            accelerator: accelerator_root.map(Path::to_path_buf),
            replace_inside: false,
        };
        if let Ok(src) = sources::add_source(db, &path, &opts) {
            let sid = src.id;
            let _ = db.exec_priority(move |c| {
                c.execute("UPDATE sources SET role='auto' WHERE id=?1", [sid])
                    .map(|_| ())
                    .map_err(|e| e.to_string())
            });
            covered_roots.push(path);
            if !is_net {
                added_local.push(sid);
            }
        }
    }
    Ok(added_local)
}

/// The sources automatic indexing added.
fn auto_sources(c: &rusqlite::Connection) -> rusqlite::Result<Vec<i64>> {
    let mut q = c.prepare("SELECT id FROM sources WHERE role='auto'")?;
    let rows = q.query_map([], |r| r.get(0))?;
    rows.collect()
}

/// What the current settings exclude of a source.
struct Exclusions {
    source_id: i64,
    /// Added by automatic indexing: its row goes when all of it is excluded.
    auto: bool,
    rels: Vec<String>,
}

/// Cancels the scans working with other exclusions than `now`, marks their sources to be scanned
/// again, paused ones too, and waits (bounded) for them to end. Returns those sources.
///
/// A scan is outdated only if the settings' list and what of it lies in its source both changed:
/// the first alone is about another source, the second alone a drive that did not answer when a
/// link was resolved. Any other scan never writes below a folder excluded now, so purging beside it is safe,
/// and so is a metadata job, which skips the photos that are gone.
fn cancel_outdated(cat: &Catalog, db: &CatalogDb, plain: &[PathBuf], now: &[Exclusions]) -> Result<Vec<i64>, String> {
    // the whole folder of an automatic source: its row is about to go
    let going: Vec<i64> = now.iter().filter(|x| x.auto && x.rels.iter().any(|r| r.is_empty())).map(|x| x.source_id).collect();
    let mut waits = cancel_jobs(cat, &going);
    let mut again = Vec::new();
    for a in cat.scans.lock().unwrap_or_else(|e| e.into_inner()).iter() {
        if going.contains(&a.source_id) {
            continue;
        }
        let Some(x) = now.iter().find(|x| x.source_id == a.source_id) else { continue };
        let using = a.using.lock().unwrap_or_else(|e| e.into_inner());
        if using.as_ref().is_some_and(|u| u.plain != plain && u.rels != x.rels) {
            // one the user stopped is not started again, but the folder it is still listing can be one
            // to purge: it is waited for too
            if a.ctl.stopped() == crate::catalog_scan::RUN {
                a.ctl.cancel();
                again.push(a.source_id);
            }
            waits.push(a.done.clone());
        }
    }
    if !again.is_empty() {
        // before the wait: the app can be quit, or the user press Stop, during it
        let ids = again.clone();
        db.exec_priority(move |c| ids.iter().try_for_each(|id| mark_rescan(c, *id)).map_err(|e| e.to_string()))?;
    }
    drain(waits);
    Ok(again)
}

/// A sync offers the source for a scan.
/// (Values of `rescan_key`.)
const RESCAN_NOW: &str = "1";
/// The user stopped that scan: it is started only when asked for.
const RESCAN_WHEN_ASKED: &str = "0";

fn rescan_mark(c: &rusqlite::Connection, id: i64) -> rusqlite::Result<Option<String>> {
    c.query_row("SELECT value FROM meta WHERE key=?1", [rescan_key(id)], |r| r.get(0)).optional()
}

fn mark_rescan(c: &rusqlite::Connection, id: i64) -> rusqlite::Result<()> {
    // not one removed meanwhile, whose id the next source gets
    c.execute(
        "INSERT OR REPLACE INTO meta(key,value) SELECT ?1,?2 WHERE EXISTS(SELECT 1 FROM sources WHERE id=?3)",
        rusqlite::params![rescan_key(id), RESCAN_NOW, id],
    )
    .map(|_| ())
}

/// A scan that read the whole source ended in `state`: its mark is done with. Folders it could not
/// read do not keep it, or every sync would scan the source again. The flag is looked at on the
/// writer's thread, so a mark written after the scan was cancelled is never the one taken away.
fn clear_rescan(db: &CatalogDb, id: i64, state: &str, ctl: &Arc<ScanControl>) -> Result<(), String> {
    if !matches!(state, "complete" | "incomplete") {
        return Ok(());
    }
    let ctl = ctl.clone();
    db.exec(move |c| {
        if ctl.stopped() != crate::catalog_scan::RUN {
            return Ok(());
        }
        c.execute("DELETE FROM meta WHERE key=?1", [rescan_key(id)]).map(|_| ()).map_err(|e| e.to_string())
    })
}

/// Whether a source a sync offered still waits for its scan. Its turn can come long after, when
/// it was scanned, or stopped, meanwhile.
fn still_offered(db: &CatalogDb, id: i64) -> bool {
    let Ok(c) = db.read() else { return false };
    rescan_mark(&c, id).is_ok_and(|m| m.as_deref() == Some(RESCAN_NOW))
        || sources::get_source(&c, id).is_ok_and(|s| s.is_some_and(|s| s.state == "never_indexed"))
}

/// Takes a source out of the index. The folders of the Folders list it covered are kept out of
/// automatic indexing first: a crash in between leaves the folder indexed, not added back later.
fn remove_and_keep_out(db: &CatalogDb, settings: &crate::settings::Settings, id: i64) -> Result<(), String> {
    // a sync that loaded the settings before this change would add the folder again
    let _sync_guard = SYNC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let source = sources::get_source(&db.read().map_err(|e| e.to_string())?, id)?;
    if let Some(s) = source {
        let root = crate::catalog_stats::root_of(&s, &availability(&MountTable::current(), &s, &system_uuid_of));
        let root = crate::catalog_settings::normalize_path(Path::new(&root));
        let inside = |f: &String| {
            let path = crate::catalog_settings::normalize_path(Path::new(f));
            crate::clip_providers::path_within(&path, &root)
                // a source keeps the real path of a folder listed through a link
                || (crate::volumes::answering(&path)
                    && std::fs::canonicalize(&path)
                        .is_ok_and(|p| crate::clip_providers::path_within(&crate::cli_process::plain_path(p), &root)))
        };
        let folders: Vec<String> = crate::catalog_settings::library_folders(settings).into_iter().filter(inside).collect();
        crate::catalog_settings::keep_out(settings, &folders)?;
    }
    sources::remove_source(db, id)
}

/// Quiet spell before background auto-scans start, so launch and active
/// browsing/editing are not contended by directory walkers and metadata readers.
const AUTO_SCAN_QUIET: Duration = Duration::from_secs(2);
const AUTO_SCAN_QUIET_POLL: Duration = Duration::from_millis(100);

fn wait_for_quiet_app(app: &AppHandle) {
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        match app.try_state::<AppState>() {
            Some(state) => {
                if state.tagged.quiet_for() >= AUTO_SCAN_QUIET {
                    return;
                }
            }
            None => {
                if std::time::Instant::now() >= deadline {
                    return;
                }
            }
        }
        std::thread::sleep(AUTO_SCAN_QUIET_POLL);
    }
}

/// Starts background scan + metadata jobs for newly registered or pending
/// `auto` local sources. Never blocks the caller; yields to active UI/engine work.
pub(crate) fn start_auto_scans(app: &AppHandle, ids: Vec<i64>) {
    if ids.is_empty() {
        return;
    }
    let Some(cat) = catalog_if_open() else {
        return;
    };
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("catalog-auto-scan".into())
        .spawn(move || {
            for id in ids {
                wait_for_quiet_app(&app);
                // a sync offers a source until its scan ends
                if cat.scans.lock().unwrap().iter().any(|a| a.source_id == id) || !still_offered(&cat.db, id) {
                    continue;
                }
                index_one(|| scan_one(&app, &cat, id, false), || meta_one(&app, &cat, id));
            }
        });
}

/// Scans, then reads the photos' metadata, but only if the scan got to its end (as
/// `goodEnough` in catalogEvents.ts): after one that was stopped, the metadata job would go on with
/// what the user stopped, or hold up the metadata of the scan that takes its place.
fn index_one(scan: impl FnOnce() -> &'static str, read: impl FnOnce()) {
    if matches!(scan(), "complete" | "incomplete") {
        read();
    }
}

/// Opens `catalog.sqlite` on first use (must be called from a blocking thread).
/// Unlike `OnceLock<Result<...>>`, transient open errors such as `Locked` are not cached forever.
fn catalog(app: &AppHandle) -> Result<Arc<Catalog>, String> {
    if let Some(existing) = catalog_if_open() {
        return Ok(existing);
    }
    let runtime = app.state::<AppState>().runtime.clone();
    let db = CatalogDb::open(&runtime.join(FILE)).map_err(|e| e.to_string())?;
    let accel_id = lookup_accel_source_id(&db);
    let created = Arc::new(Catalog {
        db: Arc::new(db),
        scans: Mutex::new(Vec::new()),
        metas: Mutex::new(Vec::new()),
        accel_source_id: AtomicI64::new(accel_id),
    });
    let mut slot = CATALOG.lock().unwrap_or_else(|e| e.into_inner());
    Ok(slot.get_or_insert(created).clone())
}

type Done = Arc<(Mutex<bool>, Condvar)>;

/// Cancels active scan and metadata workers for `ids` and waits (bounded) for them to exit
/// before their source rows are deleted from SQLite.
fn cancel_and_drain(cat: &Catalog, ids: &[i64]) {
    drain(cancel_jobs(cat, ids));
}

fn cancel_jobs(cat: &Catalog, ids: &[i64]) -> Vec<Done> {
    let mut waits: Vec<Done> = Vec::new();
    {
        let scans = cat.scans.lock().unwrap_or_else(|e| e.into_inner());
        for a in scans.iter().filter(|a| ids.contains(&a.source_id)) {
            a.ctl.cancel();
            waits.push(a.done.clone());
        }
    }
    {
        let metas = cat.metas.lock().unwrap_or_else(|e| e.into_inner());
        for a in metas.iter().filter(|a| ids.contains(&a.source_id)) {
            a.cancel();
            waits.push(a.done.clone());
        }
    }
    waits
}

/// Waits for cancelled jobs to exit, five seconds in all. Called with neither list of jobs locked: a job
/// takes its list to leave it.
fn drain(waits: Vec<Done>) {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    for w in waits {
        let (lock, cv) = &*w;
        let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
        while !*finished {
            let Some(rem) = deadline.checked_duration_since(std::time::Instant::now()) else { break };
            let (guard, res) = cv.wait_timeout(finished, rem).unwrap_or_else(|e| e.into_inner());
            finished = guard;
            if res.timed_out() {
                break;
            }
        }
    }
}

/// The Immage Accelerator's folder, when it is on (catalog_container.rs).
fn accelerator(app: &AppHandle) -> Option<PathBuf> {
    crate::catalog_container::accelerator_root(&app.state::<AppState>().runtime)
}

/// Serializes reading the Accelerator setting and syncing `catalog.sqlite`'s Accelerator source
/// (never nested with `SYNC_LOCK`, `Catalog.scans`, or `Catalog.metas`).
static ACCEL_SYNC_LOCK: Mutex<()> = Mutex::new(());

/// Keeps catalog.sqlite's Accelerator source and `CatalogIndex` in step with the Accelerator's setting.
fn sync_accelerator(app: &AppHandle, cat: &Catalog) -> Result<(), String> {
    let _guard = ACCEL_SYNC_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = accelerator(app);
    if let Some(index) = app.state::<AppState>().catalog_index.as_ref() {
        index.set_accelerator(root.clone());
    }
    crate::catalog_container::sync(&cat.db, root.as_deref())?;
    cat.accel_source_id.store(lookup_accel_source_id(&cat.db), Ordering::Release);
    Ok(())
}

/// Immediately updates `CatalogIndex`'s in-memory Accelerator root, then syncs `catalog.sqlite`
/// and auto-indexed sources off the save/forget path and notifies the page when done.
pub(crate) fn sync_accelerator_now(app: &AppHandle) {
    let root = accelerator(app);
    if let Some(index) = app.state::<AppState>().catalog_index.as_ref() {
        index.set_accelerator(root);
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(cat) = catalog_if_open() {
            if let Err(e) = sync_accelerator(&app, &cat) {
                eprintln!("[catalog] accelerator sync failed: {e}");
                return;
            }
            let accel = accelerator(&app);
            match sync_sources(Some(&cat), &cat.db, &app.state::<crate::settings::Settings>(), accel.as_deref()) {
                Ok(ids) => start_auto_scans(&app, ids),
                Err(e) => eprintln!("[catalog] auto-source sync after accelerator change failed: {e}"),
            }
            let _ = app.emit("catalog://sources-changed", ());
        }
    });
}

fn is_accelerator(src: &Source) -> bool {
    src.kind == crate::catalog_container::KIND
}

/// The finished state of a job refused because the Accelerator indexes the source's folder.
const COVERED: &str = "accelerator";

fn source_root(table: &MountTable, src: &Source) -> Option<PathBuf> {
    if let Availability::Online { abs_root, .. } = availability(table, src, &system_uuid_of) {
        return Some(PathBuf::from(abs_root));
    }
    Some(Path::new(src.mount_path.as_deref()?).join(src.rel_root.trim_start_matches('/')))
}

/// Why this source is not scanned or read: its folder overlaps the Accelerator's.
fn covered(app: &AppHandle, table: &MountTable, src: &Source) -> Option<String> {
    let root = accelerator(app)?;
    crate::catalog_container::accelerator_overlap(Some(&root), &source_root(table, src)?).map(crate::catalog_container::overlap_message)
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Every source with where it is now; relinks a volume that was remounted elsewhere.
#[tauri::command]
#[specta::specta]
pub async fn sources_list(app: AppHandle) -> Result<Vec<SourceStatus>, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        sync_accelerator(&app, &cat)?;
        let mut list = sources::reconcile(&cat.db, &MountTable::current(), &system_uuid_of)?;
        // the Accelerator's photos are in its own index, not in catalog.sqlite
        let mirror = app.state::<AppState>().mirror.status();
        for s in list.iter_mut().filter(|s| is_accelerator(&s.source)) {
            s.source.photos = mirror.photos() as i64;
            s.source.error = mirror.error();
        }
        Ok(list)
    })
    .await
}

fn add_error(e: AddError) -> String {
    e.to_string()
}

#[tauri::command]
#[specta::specta]
pub async fn source_add(app: AppHandle, args: SourceAdd) -> Result<Source, String> {
    let handle = app.clone();
    let src = blocking(move || {
        let cat = catalog(&app)?;
        let opts = AddOptions {
            name: args.name.filter(|n| !n.trim().is_empty()),
            policy: args.policy,
            include_subfolders: args.include_subfolders,
            allow_offline: args.allow_offline,
            treat_as_network: None,
            accelerator: accelerator(&app),
            replace_inside: args.replace_inside,
        };
        let src = sources::add_source(&cat.db, Path::new(&args.path), &opts).map_err(add_error)?;
        crate::catalog_settings::let_in(&app.state::<crate::settings::Settings>(), Path::new(&args.path))?;
        if args.replace_inside {
            // the folders it took the place of may still be being read
            let left: Vec<i64> = list_sources(&cat.db.read().map_err(|e| e.to_string())?)?.iter().map(|s| s.id).collect();
            let mut gone: Vec<i64> = cat.scans.lock().unwrap().iter().filter(|a| !left.contains(&a.source_id)).map(|a| a.source_id).collect();
            for a in cat.metas.lock().unwrap().iter().filter(|a| !left.contains(&a.source_id)) {
                if !gone.contains(&a.source_id) {
                    gone.push(a.source_id);
                }
            }
            if !gone.is_empty() {
                cancel_and_drain(&cat, &gone);
            }
        }
        Ok((src, args.index_now))
    })
    .await?;
    if src.1 {
        start_scans(handle, vec![src.0.id], false).await?;
    }
    Ok(src.0)
}

#[tauri::command]
#[specta::specta]
pub async fn source_update(app: AppHandle, id: i64, patch: SourcePatch) -> Result<(), String> {
    blocking(move || {
        let cat = catalog(&app)?;
        let net = match patch.treat_as_network.as_deref() {
            Some("yes") => Some(Some(true)),
            Some("no") => Some(Some(false)),
            Some("auto") => Some(None),
            Some(other) => return Err(format!("treat_as_network must be auto, yes or no, not {other}")),
            None => None,
        };
        sources::update_source(
            &cat.db,
            id,
            SourceUpdate { name: patch.name, policy: patch.policy, enabled: patch.enabled, treat_as_network: net, dir_skip: patch.dir_skip },
        )
    })
    .await
}

/// With `dry_run` only what removing would forget; otherwise removes. Never touches a file.
#[tauri::command]
#[specta::specta]
pub async fn source_remove(app: AppHandle, id: i64, dry_run: bool) -> Result<RemovePreview, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        let conn = cat.db.read().map_err(|e| e.to_string())?;
        if sources::get_source(&conn, id)?.is_some_and(|s| is_accelerator(&s)) {
            return Err("The Immage Accelerator's folder stays in the Library Index while the Accelerator is on. Turn the Accelerator off in Preferences to take it out.".into());
        }
        let preview = sources::remove_preview(&conn, id)?;
        drop(conn);
        if !dry_run {
            cancel_and_drain(&cat, &[id]);
            remove_and_keep_out(&cat.db, &app.state::<crate::settings::Settings>(), id)?;
        }
        Ok(preview)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn source_relink(app: AppHandle, id: i64, new_path: String, dry_run: bool) -> Result<RelinkCheck, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        let to = sources::normalize(Path::new(&new_path));
        if sources::get_source(&cat.db.read().map_err(|e| e.to_string())?, id)?.is_some_and(|s| is_accelerator(&s)) {
            return Err("The Immage Accelerator's folder is set in Preferences, not here.".into());
        }
        if let Some(root) = crate::catalog_container::accelerator_overlap(accelerator(&app).as_deref(), &to) {
            return Err(crate::catalog_container::overlap_message(root));
        }
        sources::relink(&cat.db, id, Path::new(&new_path), dry_run, &MountTable::current(), &|p| {
            crate::volumes::answering(p) && std::fs::metadata(p).is_ok()
        })
    })
    .await
}

/// Starts scanning the given sources one after another (one NAS at a time);
/// returns at once. Progress arrives as events.
#[tauri::command]
#[specta::specta]
pub async fn scan_start(app: AppHandle, source_ids: Vec<i64>, light: bool) -> Result<(), String> {
    start_scans(app, source_ids, light).await
}

async fn start_scans(app: AppHandle, ids: Vec<i64>, light: bool) -> Result<(), String> {
    blocking(move || {
        let cat = catalog(&app)?;
        std::thread::Builder::new()
            .name("catalog-scan".into())
            .spawn(move || {
                for id in ids {
                    scan_one(&app, &cat, id, light);
                }
            })
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
    .await
}

/// Scans one source and says how that ended (`ScanReport::state`).
fn scan_one(app: &AppHandle, cat: &Arc<Catalog>, id: i64, light: bool) -> &'static str {
    let summary = |state: &str, error: Option<String>| ScanSummary {
        source_id: id, job_id: 0, state: state.into(), resumed: false, elapsed_s: 0.0, found: 0, folders: 0, new: 0, changed: 0,
        unchanged: 0, missing: 0, unreadable: 0, incomplete_dirs: vec![], files_per_s_list: 0.0, error,
    };
    let fail = |m: String| {
        let _ = app.emit(EVENT_FINISHED, summary("failed", Some(m)));
        "failed"
    };
    let ctl = Arc::new(ScanControl::default());
    let progress = Arc::new(Mutex::new(None));
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let using = Arc::new(Mutex::new(None));
    {
        let mut scans = cat.scans.lock().unwrap();
        if scans.iter().any(|a| a.source_id == id) {
            return fail("A scan of this source is already running.".into());
        }
        scans.push(Active { source_id: id, ctl: ctl.clone(), progress: progress.clone(), done: done.clone(), using: using.clone() });
    }
    let _guard = ActiveScanGuard { cat: cat.clone(), source_id: id, done };
    let table = MountTable::current();
    let statuses = match sources::reconcile(&cat.db, &table, &system_uuid_of) {
        Ok(s) => s,
        Err(e) => return fail(e),
    };
    let Some(st) = statuses.into_iter().find(|s| s.source.id == id) else { return fail("No such source.".into()) };
    let (src, avail) = (st.source, st.availability);
    if let Some(why) = covered(app, &table, &src) {
        let _ = app.emit(EVENT_FINISHED, summary(COVERED, Some(why)));
        return COVERED;
    }
    // an idle automount is woken by a scan: it is an explicit act
    let avail = match avail {
        Availability::Asleep { mount_point } => {
            let _ = crate::volumes::answering(Path::new(&mount_point));
            let table = MountTable::current();
            availability(&table, &src, &system_uuid_of)
        }
        other => other,
    };
    let abs_root = match avail {
        Availability::Online { abs_root, .. }
            if crate::volumes::answering(Path::new(&abs_root)) && Path::new(&abs_root).is_dir() =>
        {
            abs_root
        }
        _ => {
            let _ = app.emit(EVENT_FINISHED, summary("offline", Some("The source is not reachable.".into())));
            return "offline";
        }
    };
    let network = sources::treats_as_network(&src, crate::volumes::is_network_fs(&src.fs_type));
    let mut cfg = ScanConfig::for_network(network);
    cfg.progress_every = Duration::from_millis(250);
    let excluded = take_exclusions(&app.state::<crate::settings::Settings>(), Path::new(&abs_root), &using);
    let opts = scan_options(&cat.db, &src, Path::new(&abs_root), light, excluded);
    let fs = RealFs::new(PathBuf::from(&abs_root));
    let result = run_scan(&cat.db, &fs, &src, &opts, &cfg, &ctl, &mut |p| {
        *progress.lock().unwrap() = Some(p.clone());
        let _ = app.emit(EVENT_PROGRESS, p);
    });
    if let (true, Ok(r)) = (opts.fresh, &result) {
        let _ = clear_rescan(&cat.db, id, r.state, &ctl);
    }
    drop(_guard);
    let state = result.as_ref().map_or("failed", |r| r.state);
    if matches!(state, "complete" | "incomplete") {
        // before the page hears of it, which then asks for the metadata too
        read_again(cat, id);
    }
    let _ = match result {
        Ok(r) => app.emit(EVENT_FINISHED, ScanSummary::from(&r)),
        Err(e) => app.emit(EVENT_FINISHED, summary("failed", Some(e))),
    };
    state
}

/// How `src` is scanned. One marked for a rescan is read whole: the folder above one included again
/// looks unchanged, so no directory is skipped, and an interrupted run, which has that folder
/// behind it, is not continued.
fn scan_options(db: &CatalogDb, src: &Source, root: &Path, light: bool, excluded: Vec<String>) -> ScanOptions {
    let whole = db.read().ok().is_some_and(|c| rescan_mark(&c, src.id).is_ok_and(|m| m.is_some()));
    ScanOptions {
        root: root.to_path_buf(),
        include_subfolders: src.include_subfolders,
        dir_skip: src.dir_skip && !whole,
        light: light && !whole,
        fresh: whole,
        excluded,
    }
}

fn for_jobs(cat: &Catalog, job_id: Option<i64>, f: impl Fn(&ScanControl)) {
    each_job(cat, job_id, |a| f(&a.ctl), |a| f(&a.ctl));
}

fn each_job(cat: &Catalog, job_id: Option<i64>, scan: impl Fn(&Active), meta: impl Fn(&ActiveMeta)) {
    for a in cat.scans.lock().unwrap().iter() {
        let this = a.progress.lock().unwrap().as_ref().map(|p| p.job_id);
        if job_id.is_none() || this == job_id {
            scan(a);
        }
    }
    for a in cat.metas.lock().unwrap().iter() {
        let this = a.progress.lock().unwrap().as_ref().map(|p| p.job_id);
        if job_id.is_none() || this == job_id {
            meta(a);
        }
    }
}

/// Reads the headers and sidecars of every photo of the sources that a scan found new or
/// changed (and retries earlier failures), then relinks renamed and moved photos. Progress comes as
/// `catalog://metadata-progress`, the end as `catalog://metadata-finished`. Pause, resume and
/// cancel are `job_pause`, `job_resume` and `job_cancel`, like a scan's.
#[tauri::command]
#[specta::specta]
pub async fn metadata_start(app: AppHandle, source_ids: Vec<i64>) -> Result<(), String> {
    blocking(move || {
        let cat = catalog(&app)?;
        std::thread::Builder::new()
            .name("catalog-metadata".into())
            .spawn(move || {
                for id in source_ids {
                    meta_one(&app, &cat, id);
                }
            })
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
    .await
}

type MetaProgressSlot = Arc<Mutex<Option<MetaProgress>>>;

/// Runs a metadata job of source `id`, and runs it once more for each scan that ends meanwhile
/// (`read_again`). Returns what the last run did; the page is told of the job's end once. None: a job of the source is
/// running already, and does or will read what this one was for, so it is no failure.
///
/// Leaving the list and looking at `again` is one step under the lock, so a scan either finds the
/// job there and is heard, or finds it gone and starts its own.
fn read_in_turn<T>(cat: &Arc<Catalog>, id: i64, mut run: impl FnMut(&Arc<ScanControl>, &MetaProgressSlot) -> T) -> Option<T> {
    let mut ctl = Arc::new(ScanControl::default());
    let progress: MetaProgressSlot = Arc::default();
    let done: Done = Arc::default();
    {
        let mut metas = cat.metas.lock().unwrap_or_else(|e| e.into_inner());
        if metas.iter().any(|a| a.source_id == id) {
            return None;
        }
        metas.push(ActiveMeta { source_id: id, ctl: ctl.clone(), progress: progress.clone(), done: done.clone(), again: AtomicBool::new(false) });
    }
    let _guard = ActiveMetaGuard { cat: cat.clone(), done: done.clone() };
    loop {
        let result = run(&ctl, &progress);
        let mut metas = cat.metas.lock().unwrap_or_else(|e| e.into_inner());
        let Some(at) = metas.iter().position(|a| Arc::ptr_eq(&a.done, &done)) else { return Some(result) };
        if !metas[at].again.swap(false, Ordering::Relaxed) {
            metas.remove(at);
            return Some(result);
        }
        // a paused job stays paused; one stopped before that scan ended gets a new start
        if ctl.stopped() != crate::catalog_scan::RUN {
            ctl = Arc::new(ScanControl::default());
            metas[at].ctl = ctl.clone();
        }
    }
}

/// A scan of the source got to its end: a metadata job that is running reads once more after this run.
fn read_again(cat: &Catalog, id: i64) {
    for a in cat.metas.lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|a| a.source_id == id) {
        a.again.store(true, Ordering::Relaxed);
    }
}

fn meta_one(app: &AppHandle, cat: &Arc<Catalog>, id: i64) {
    let mut ran = false;
    let ended = read_in_turn(cat, id, |ctl, progress| {
        let (summary, read) = read_metadata(app, cat, id, ctl, progress);
        ran |= read;
        summary
    });
    if let Some(summary) = ended {
        let _ = app.emit(EVENT_META_FINISHED, summary);
    }
    if ran {
        crate::search_discovery::submit_for(app, Some(vec![id]));
    }
}

/// One run of a metadata job: how it ended, and whether it got as far as reading.
fn read_metadata(app: &AppHandle, cat: &Catalog, id: i64, ctl: &ScanControl, progress: &MetaProgressSlot) -> (MetaSummary, bool) {
    let summary = |state: &str, error: Option<String>| MetaSummary {
        source_id: id, job_id: 0, state: state.into(), resumed: false, elapsed_s: 0.0, total: 0, done: 0, sidecar_only: 0, failed: 0,
        unparsed: 0, skipped: 0, now_failed: 0, now_unparsed: 0, reads: 0, escalations: 0, bytes_read: 0, per_s: 0.0, p50_ms: 0.0, p95_ms: 0.0, relinked: 0, ambiguous: 0, error,
    };
    let fail = |m: String| (summary("failed", Some(m)), false);
    let table = MountTable::current();
    let statuses = match sources::reconcile(&cat.db, &table, &system_uuid_of) {
        Ok(s) => s,
        Err(e) => return fail(e),
    };
    let Some(st) = statuses.into_iter().find(|s| s.source.id == id) else { return fail("No such source.".into()) };
    let (src, avail) = (st.source, st.availability);
    if let Some(why) = covered(app, &table, &src) {
        return (summary(COVERED, Some(why)), false);
    }
    let avail = match avail {
        Availability::Asleep { mount_point } => {
            let _ = crate::volumes::answering(Path::new(&mount_point));
            let table = MountTable::current();
            availability(&table, &src, &system_uuid_of)
        }
        other => other,
    };
    let abs_root = match avail {
        Availability::Online { abs_root, .. }
            if crate::volumes::answering(Path::new(&abs_root)) && Path::new(&abs_root).is_dir() =>
        {
            abs_root
        }
        _ => {
            return (summary("offline", Some("The source is not reachable.".into())), false);
        }
    };
    let network = sources::treats_as_network(&src, crate::volumes::is_network_fs(&src.fs_type));
    let fs = RealFs::new(PathBuf::from(&abs_root));
    let result = run_metadata(&cat.db, &fs, &src, &MetaConfig::for_network(network), ctl, &mut |p| {
        *progress.lock().unwrap() = Some(p.clone());
        let _ = app.emit(EVENT_META_PROGRESS, p);
    });
    let summary = match result {
        Ok(r) => MetaSummary::from(&r),
        Err(e) => summary("failed", Some(e)),
    };
    (summary, true)
}

/// The last progress of every running metadata job.
#[tauri::command]
#[specta::specta]
pub async fn metadata_jobs_active(_app: AppHandle) -> Result<Vec<MetaProgress>, String> {
    let Some(cat) = catalog_if_open() else { return Ok(Vec::new()) };
    let v = cat.metas.lock().unwrap().iter().filter_map(|a| a.progress.lock().unwrap().clone()).collect();
    Ok(v)
}

/// `job_id` None means every running scan.
#[tauri::command]
#[specta::specta]
pub async fn job_pause(_app: AppHandle, job_id: Option<i64>) -> Result<(), String> {
    if let Some(cat) = catalog_if_open() {
        for_jobs(&cat, job_id, |c| c.pause());
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn job_resume(_app: AppHandle, job_id: Option<i64>) -> Result<(), String> {
    if let Some(cat) = catalog_if_open() {
        for_jobs(&cat, job_id, |c| c.resume());
    }
    Ok(())
}

/// Stops for good: the run is closed `cancelled` and a later scan starts afresh.
#[tauri::command]
#[specta::specta]
pub async fn job_cancel(_app: AppHandle, job_id: Option<i64>) -> Result<(), String> {
    blocking(move || {
        if let Some(cat) = catalog_if_open() {
            stop_jobs(&cat, job_id);
        }
        Ok(())
    })
    .await
}

/// The user stops a job. A scan of a source marked for one is not started again by a sync: the mark
/// changes before the scan is cancelled, so that no sync finds the source idle and still marked.
fn stop_jobs(cat: &Catalog, job_id: Option<i64>) {
    let ids: Vec<i64> = {
        let scans = cat.scans.lock().unwrap();
        let this = |a: &&Active| job_id.is_none() || a.progress.lock().unwrap().as_ref().map(|p| p.job_id) == job_id;
        scans.iter().filter(this).map(|a| a.source_id).collect()
    };
    if !ids.is_empty() {
        let kept = cat.db.exec_priority(move |c| {
            for id in ids {
                c.execute("UPDATE meta SET value=?2 WHERE key=?1", [rescan_key(id).as_str(), RESCAN_WHEN_ASKED]).map_err(|e| e.to_string())?;
            }
            Ok(())
        });
        if let Err(e) = kept {
            eprintln!("catalog: the stopped scan may start again: {e}");
        }
    }
    each_job(cat, job_id, |a| a.ctl.cancel(), |a| a.cancel());
}

/// The last progress of every running scan.
#[tauri::command]
#[specta::specta]
pub async fn jobs_active(_app: AppHandle) -> Result<Vec<Progress>, String> {
    let Some(cat) = catalog_if_open() else { return Ok(Vec::new()) };
    let v = cat.scans.lock().unwrap().iter().filter_map(|a| a.progress.lock().unwrap().clone()).collect();
    Ok(v)
}

/// What a rebuild forgets, of every source or of `source` alone: that any photo's metadata was
/// read. The next metadata run reads every present photo again; sources, photos, ratings in
/// sidecars, analyses and the files themselves are untouched. Returns the number of photos queued.
pub fn reset_for_rebuild(db: &CatalogDb, source: Option<i64>) -> Result<i64, String> {
    db.exec_priority(move |c| {
        let e = |e: rusqlite::Error| e.to_string();
        let tx = c.transaction().map_err(e)?;
        let n = tx
            .execute("UPDATE photos SET meta_state=0 WHERE status='present' AND (?1 IS NULL OR source_id=?1)", [source])
            .map_err(e)? as i64;
        tx.execute(
            "UPDATE variants SET metadata_json=NULL, metadata_refresh=1
             WHERE ?1 IS NULL OR photo_id IN (SELECT id FROM photos WHERE source_id=?1)",
            [source],
        )
        .map_err(e)?;
        tx.commit().map_err(e)?;
        Ok(n)
    })
}

/// Whether a scan or a metadata job of the source runs. Takes one lock at a time.
fn busy(cat: &Catalog, id: i64) -> bool {
    let scanning = cat.scans.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|a| a.source_id == id);
    scanning || cat.metas.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|a| a.source_id == id)
}

/// Marks the metadata of one source's photos as not read, so the page can index it again (scan,
/// then metadata). Refused while a job of the source runs, and for a folder the Accelerator serves.
/// Never opens or changes a photo file.
#[tauri::command]
#[specta::specta]
pub async fn catalog_reindex(app: AppHandle, source_id: i64) -> Result<i64, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        let src = sources::get_source(&cat.db.read().map_err(|e| e.to_string())?, source_id)?.ok_or("No such source.")?;
        if is_accelerator(&src) {
            return Err("The Immage Accelerator keeps this folder's index.".into());
        }
        if busy(&cat, source_id) {
            return Err("Wait for the running index to finish, or stop it, before indexing again.".into());
        }
        reset_for_rebuild(&cat.db, Some(source_id))
    })
    .await
}

/// Marks every photo's metadata as not read so the page can index again (scan, then
/// metadata). Refused while a job runs. Never opens or changes a photo file.
#[tauri::command]
#[specta::specta]
pub async fn catalog_rebuild(app: AppHandle) -> Result<i64, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        let scans = cat.scans.lock().unwrap().len();
        let metas = cat.metas.lock().unwrap().len();
        if scans + metas > 0 {
            return Err("Wait for the running index to finish, or stop it, before rebuilding.".into());
        }
        reset_for_rebuild(&cat.db, None)
    })
    .await
}

/// The folders under each of `parents` ("" is the source's root) with their photo counts, from the
/// catalog alone: it never touches the source's path. `generation` is the one the last reply gave;
/// while nothing about the source moved the reply is `unchanged`.
#[tauri::command]
#[specta::specta]
pub async fn catalog_tree_children(app: AppHandle, source_id: i64, parents: Vec<String>, generation: Option<u32>) -> Result<crate::catalog_tree::TreeReply, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        if source_id != 0 && cat.accel_source_id.load(Ordering::Acquire) == source_id {
            // from the Accelerator's local copy: works with its server and share away;
            // only opens SQLite and scans folder_counts when the mirror revision moved
            let state = app.state::<AppState>();
            let shape = state.mirror.revision();
            let runtime = state.runtime.clone();
            return Ok(crate::catalog_tree::cache().children_from(
                source_id,
                shape,
                || {
                    let config = crate::morf_photo::load(&runtime);
                    let counts = crate::morf_mirror::folder_counts(&runtime, &config).map(|(_, c)| c).unwrap_or_default();
                    crate::catalog_tree::from_counts(counts, shape)
                },
                &parents,
                generation,
            ));
        }
        crate::catalog_tree::cache().children(&cat.db, source_id, &parents, generation)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn catalog_status(app: AppHandle) -> Result<CatalogStatus, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        sync_accelerator(&app, &cat)?;
        let conn = cat.db.read().map_err(|e| e.to_string())?;
        let n = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap_or(0);
        let table = MountTable::current();
        let list = list_sources(&conn)?;
        let online = list.iter().filter(|s| matches!(availability(&table, s, &system_uuid_of), Availability::Online { .. })).count() as i64;
        let scans_n = cat.scans.lock().unwrap().len();
        let metas_n = cat.metas.lock().unwrap().len();
        let running = (scans_n + metas_n) as i64;
        Ok(CatalogStatus {
            path: cat.db.path.to_string_lossy().into_owned(),
            schema: SCHEMA_VERSION,
            bytes: std::fs::metadata(&cat.db.path).map(|m| m.len()).unwrap_or(0),
            photos: n("SELECT COUNT(*) FROM photos p JOIN sources s ON s.id=p.source_id WHERE p.status='present' AND s.role != 'browsed'") + if accelerator(&app).is_some() { app.state::<AppState>().mirror.status().photos() as i64 } else { 0 },
            missing: n("SELECT COUNT(*) FROM photos p JOIN sources s ON s.id=p.source_id WHERE p.status='missing' AND s.role != 'browsed'"),
            sources: list.len() as i64,
            online,
            offline: list.len() as i64 - online,
            jobs_running: running,
            metadata: coverage(&conn, None).map_err(|e| e.to_string())?,
            accelerator: accelerator(&app).map(|root| {
                let mirror = app.state::<AppState>().mirror.status();
                let covered_sources = list
                    .iter()
                    .filter(|s| !is_accelerator(s))
                    .filter(|s| source_root(&table, s).is_some_and(|at| crate::catalog_container::accelerator_overlap(Some(&root), &at).is_some()))
                    .map(|s| s.id)
                    .collect();
                crate::catalog_container::AcceleratorPart {
                    folder: root.to_string_lossy().into_owned(),
                    photos: mirror.photos(),
                    complete: mirror.complete(),
                    syncing: mirror.syncing(),
                    error: mirror.error(),
                    covered_sources,
                    source_id: list.iter().find(|s| is_accelerator(s)).map(|s| s.id),
                }
            }),
        })
    })
    .await
}

/// The Catalog statistics page: totals, sources, capture dates and analysis coverage. Read only, from
/// stored state (catalog_stats.rs); no photo or source is touched.
#[tauri::command]
#[specta::specta]
pub async fn catalog_stats(app: AppHandle) -> Result<CatalogStats, String> {
    blocking(move || {
        let cat = catalog(&app)?;
        let conn = cat.db.read().map_err(|e| e.to_string())?;
        let state = app.state::<AppState>();
        let scans = cat.scans.lock().unwrap_or_else(|e| e.into_inner()).len();
        let metas = cat.metas.lock().unwrap_or_else(|e| e.into_inner()).len();
        let live = crate::catalog_stats::Live {
            search: Some(state.search_analysis.status(state.analysis_queue.status().paused)),
            jobs_running: (scans + metas) as i64,
            now: crate::catalog_db::now_s(),
            schema: SCHEMA_VERSION,
            db_bytes: std::fs::metadata(&cat.db.path).map(|m| m.len()).unwrap_or(0),
        };
        // the Accelerator's folder is counted from its local copy, as the Catalog card counts it
        let mirror = accelerator(&app).and_then(|_| crate::morf_mirror::open_reader(&state.runtime));
        let status = state.mirror.status();
        let acc = mirror.as_ref().map(|m| crate::catalog_stats::Accelerator { mirror: m, complete: status.complete(), synced_at: status.synced_at() });
        crate::catalog_stats::aggregate(&conn, &MountTable::current(), &system_uuid_of, &live, acc.as_ref())
    })
    .await
}

/// Purges indexed photos and directories under any excluded path from `db`. Scans that may still
/// write there are cancelled first (`cancel_outdated`).
pub(crate) fn purge_excluded_paths(db: &CatalogDb, excluded: &[PathBuf]) -> Result<u64, String> {
    if excluded.is_empty() {
        return Ok(0);
    }
    let table = MountTable::current();
    let targets: Vec<(i64, Vec<String>)> = {
        let conn = db.read().map_err(|e| e.to_string())?;
        sources::list_all_sources(&conn)
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|s| s.kind != crate::catalog_container::KIND)
            .filter_map(|s| {
                let root = if s.volume_key.starts_with("browsed:") {
                    s.mount_path.clone().unwrap_or_default()
                } else {
                    crate::catalog_stats::root_of(&s, &availability(&table, &s, &system_uuid_of))
                };
                if root.is_empty() {
                    return None;
                }
                let rels = crate::catalog_settings::excluded_rel_paths(Path::new(&root), excluded);
                (!rels.is_empty()).then_some((s.id, rels))
            })
            .collect()
    };
    if targets.is_empty() {
        return Ok(0);
    }
    let touched: Vec<i64> = targets.iter().map(|(id, _)| *id).collect();
    let removed = db.exec_priority(move |c| {
        let e = |e: rusqlite::Error| e.to_string();
        let tx = c.transaction().map_err(e)?;
        let mut total = 0u64;
        for (source_id, rels) in targets {
            if rels.iter().any(|r| r.is_empty()) {
                total += tx.execute("DELETE FROM photos WHERE source_id=?1", [source_id]).map_err(e)? as u64;
                tx.execute("DELETE FROM dirs WHERE source_id=?1", [source_id]).map_err(e)?;
            } else {
                for rel in rels {
                    let prefix = format!("{rel}/");
                    let hi = format!("{rel}0");
                    total += tx
                        .execute(
                            "DELETE FROM photos WHERE source_id=?1 AND rel_path >= ?2 AND rel_path < ?3",
                            rusqlite::params![source_id, prefix, hi],
                        )
                        .map_err(e)? as u64;
                    tx.execute(
                        "DELETE FROM dirs WHERE source_id=?1 AND (rel_path = ?2 OR (rel_path >= ?3 AND rel_path < ?4))",
                        rusqlite::params![source_id, rel, prefix, hi],
                    )
                    .map_err(e)?;
                }
            }
        }
        tx.commit().map_err(e)?;
        Ok(total)
    })?;
    for id in touched {
        db.touch_shape(id);
    }
    Ok(removed)
}

/// User-configured Library Index settings and effective exclusions.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct CatalogSettingsStatus {
    pub auto_index: bool,
    pub excluded: Vec<String>,
    pub effective_excluded: Vec<String>,
}

fn settings_status(settings: &crate::settings::Settings) -> CatalogSettingsStatus {
    let cfg = crate::catalog_settings::load(settings);
    let effective_excluded = crate::catalog_settings::effective_excluded(settings)
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    CatalogSettingsStatus {
        auto_index: cfg.auto_index,
        excluded: cfg.excluded,
        effective_excluded,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn catalog_settings_get(app: AppHandle) -> Result<CatalogSettingsStatus, String> {
    blocking(move || {
        let s = app.state::<crate::settings::Settings>();
        Ok(settings_status(&s))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn catalog_set_auto_index(app: AppHandle, enabled: bool) -> Result<CatalogSettingsStatus, String> {
    blocking(move || {
        let s = app.state::<crate::settings::Settings>();
        crate::catalog_settings::set_auto_index(&s, enabled)?;
        let accel = crate::catalog_container::accelerator_root(&app.state::<AppState>().runtime);
        if let Some(db) = db_if_open() {
            let added = sync_auto_sources(&db, &s, accel.as_deref())?;
            start_auto_scans(&app, added);
        }
        Ok(settings_status(&s))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn catalog_set_excluded(app: AppHandle, path: String, excluded: bool) -> Result<CatalogSettingsStatus, String> {
    blocking(move || {
        let s = app.state::<crate::settings::Settings>();
        crate::catalog_settings::set_excluded(&s, Path::new(&path), excluded)?;
        let effective = crate::catalog_settings::effective_excluded_resolved(&s);
        let state = app.state::<AppState>();
        if let Some(cache) = state.catalog_index.as_ref() {
            cache.set_excluded(effective);
        }
        let accel = crate::catalog_container::accelerator_root(&state.runtime);
        if let Some(db) = db_if_open() {
            let added = sync_auto_sources(&db, &s, accel.as_deref())?;
            start_auto_scans(&app, added);
        }
        Ok(settings_status(&s))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn catalog_clear_embeddings(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let _control = state
            .search_clear_lock
            .lock()
            .map_err(|_| "Cache control lock poisoned")?;
        let cache = state
            .catalog_index
            .as_ref()
            .ok_or("Library Index is unavailable")?;
        state.analysis_queue.cancel();
        cache.clear_embeddings()?;
        // cancel() dropped it, if it was running
        crate::search_discovery::submit_for(&app, None);
        Ok(())
    })
    .await
}

/// Reconciles `catalog.sqlite` after `settings.json` is restored from a backup.
/// Opens the database only if it already exists (never creates one on restore).
pub(crate) fn sync_after_settings_restore(runtime: &Path, settings: &crate::settings::Settings) {
    let accel = crate::catalog_container::accelerator_root(runtime);
    if let Some(cat) = catalog_if_open() {
        if let Err(e) = sync_auto_sources(&cat.db, settings, accel.as_deref()) {
            eprintln!("catalog restore sync: {e}");
        }
        return;
    }
    let path = runtime.join(FILE);
    if !path.exists() {
        return;
    }
    match CatalogDb::open(&path) {
        Ok(db) => {
            if let Err(e) = sync_auto_sources(&db, settings, accel.as_deref()) {
                eprintln!("catalog restore sync: {e}");
            }
        }
        Err(e) => eprintln!("catalog restore sync skipped: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog_fakefs::{FakeFs, BASE_MTIME};

    #[test]
    fn rebuild_queues_every_present_photo_and_changes_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let db = CatalogDb::open(&dir.path().join("catalog.sqlite")).unwrap();
        db.exec(|c| {
            c.execute("INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,created_at) VALUES('S','nas','smb:x/y','/fake','',1)", [])
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .unwrap();
        let fs = FakeFs::new();
        for n in ["a.jpg", "b.jpg", "c.jpg"] {
            fs.add_blob(n, vec![0u8; 64], BASE_MTIME);
        }
        let src = sources::get_source(&db.read().unwrap(), 1).unwrap().unwrap();
        let o = ScanOptions { root: fs.root.clone(), include_subfolders: true, dir_skip: false, light: false, fresh: false, excluded: Vec::new() };
        let mut cfg = ScanConfig::for_network(false);
        cfg.workers = 2;
        run_scan(&db, &fs, &src, &o, &cfg, &ScanControl::default(), &mut |_| {}).unwrap();
        db.exec(|c| c.execute("UPDATE photos SET meta_state=1, rating=4", []).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert_eq!(reset_for_rebuild(&db, None).unwrap(), 3);
        let c = db.read().unwrap();
        let q = |sql: &str| c.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(q("SELECT COUNT(*) FROM photos WHERE meta_state=0"), 3);
        // what was read stays until the next run replaces it
        assert_eq!(q("SELECT COUNT(*) FROM photos WHERE rating=4"), 3);
        assert_eq!(q("SELECT COUNT(*) FROM sources"), 1);
    }

    #[test]
    fn reindexing_one_source_leaves_the_others_read() {
        let dir = tempfile::tempdir().unwrap();
        let db = CatalogDb::open(&dir.path().join("catalog.sqlite")).unwrap();
        db.exec(|c| {
            c.execute_batch(
                "INSERT INTO sources(id,name,kind,volume_key,mount_path,rel_root,created_at) VALUES
                   (1,'A','nas','smb:x/a','/a','',1),(2,'B','nas','smb:x/b','/b','',1);
                 INSERT INTO dirs(id,source_id,rel_path) VALUES(1,1,''),(2,2,'');
                 INSERT INTO photos(id,source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at,meta_state,status) VALUES
                   (1,1,1,'a.jpg','a.jpg','jpg',1,1,1,1,1,'present'),
                   (2,1,1,'gone.jpg','gone.jpg','jpg',1,1,1,1,1,'missing'),
                   (3,2,2,'b.jpg','b.jpg','jpg',1,1,1,1,1,'present');
                 INSERT INTO variants(photo_id,edited_fingerprint,metadata_json) VALUES(1,'e','{}'),(3,'e','{}');",
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
        assert_eq!(reset_for_rebuild(&db, Some(1)).unwrap(), 1);
        let c = db.read().unwrap();
        let ids = |sql: &str| -> Vec<i64> { c.prepare(sql).unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect() };
        assert_eq!(ids("SELECT id FROM photos WHERE meta_state=0"), [1]);
        assert_eq!(ids("SELECT photo_id FROM variants WHERE metadata_json IS NULL AND metadata_refresh=1"), [1]);
    }

    /// A runtime folder with settings, an empty index, and a real folder for photos.
    fn rig() -> (tempfile::TempDir, crate::settings::Settings, CatalogDb, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let settings = crate::settings::Settings::load(dir.path());
        let db = CatalogDb::open(&dir.path().join(FILE)).unwrap();
        let photos = std::fs::canonicalize(dir.path()).unwrap().join("Photos");
        std::fs::create_dir_all(photos.join("Exports")).unwrap();
        (dir, settings, db, photos)
    }
    fn list(settings: &crate::settings::Settings, folders: &[&Path], hidden: &[&Path]) {
        let v = serde_json::json!({ "folders": folders, "hidden": hidden });
        settings.set(crate::catalog_settings::LIBRARY_KEY, &v.to_string()).unwrap();
    }
    fn roles(db: &CatalogDb) -> Vec<(String, String)> {
        let c = db.read().unwrap();
        let mut q = c.prepare("SELECT role, scan_policy FROM sources ORDER BY id").unwrap();
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.map(Result::unwrap).collect()
    }
    fn count(db: &CatalogDb, sql: &str) -> i64 {
        db.read().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
    }
    /// The index's rows for `photos`, as a finished scan leaves them.
    fn scanned(db: &CatalogDb, id: i64) {
        db.exec(move |c| {
            c.execute_batch(&format!(
                "INSERT INTO dirs(id,source_id,parent_id,rel_path) VALUES(1,{id},NULL,''),(2,{id},1,'Exports'),(3,{id},1,'Exports 2');
                 INSERT INTO photos(source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at) VALUES
                   ({id},1,'a.jpg','a.jpg','jpg',1,1,1,1),({id},1,'Exports.jpg','Exports.jpg','jpg',1,1,1,1),
                   ({id},2,'b.jpg','Exports/b.jpg','jpg',1,1,1,1),({id},3,'c.jpg','Exports 2/c.jpg','jpg',1,1,1,1);
                 UPDATE sources SET state='complete' WHERE id={id};"
            )).map_err(|e| e.to_string())
        }).unwrap();
    }

    #[test]
    fn folders_in_the_list_are_indexed_by_themselves_once() {
        let (_d, s, db, photos) = rig();
        // a folder inside another is covered by it, and one that is not there is left for later
        list(&s, &[&photos, &photos.join("Exports"), &photos.join("gone")], &[]);
        let added = sync_auto_sources(&db, &s, None).unwrap();
        assert_eq!(added.len(), 1);
        assert_eq!(roles(&db), [("auto".into(), "launch".into())]);
        // still to be scanned: offered again, not added again
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap(), added);
        scanned(&db, added[0]);
        assert!(sync_auto_sources(&db, &s, None).unwrap().is_empty());
        assert_eq!(roles(&db).len(), 1);
    }

    #[test]
    fn automatic_indexing_leaves_out_what_it_was_told_to() {
        let (_d, s, db, photos) = rig();
        let (hidden, excluded, accel) = (photos.join("H"), photos.join("X"), photos.join("A"));
        for p in [&hidden, &excluded, &accel] { std::fs::create_dir(p).unwrap(); }
        list(&s, &[&hidden, &excluded, &accel], &[&hidden]);
        crate::catalog_settings::set_excluded(&s, &excluded, true).unwrap();
        assert!(sync_auto_sources(&db, &s, Some(&accel)).unwrap().is_empty());
        assert!(roles(&db).is_empty());
        // turned off, it adds nothing, and turned on again it does
        list(&s, &[&photos.join("Exports")], &[]);
        crate::catalog_settings::set_auto_index(&s, false).unwrap();
        assert!(sync_auto_sources(&db, &s, None).unwrap().is_empty());
        assert!(roles(&db).is_empty());
        crate::catalog_settings::set_auto_index(&s, true).unwrap();
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap().len(), 1);
    }

    #[test]
    fn excluding_a_subfolder_forgets_it_and_nothing_beside_it() {
        let (_d, s, db, photos) = rig();
        list(&s, &[&photos], &[]);
        let id = sync_auto_sources(&db, &s, None).unwrap()[0];
        scanned(&db, id);
        crate::catalog_settings::set_excluded(&s, &photos.join("Exports"), true).unwrap();
        sync_auto_sources(&db, &s, None).unwrap();
        assert_eq!(count(&db, "SELECT COUNT(*) FROM photos"), 3);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM photos WHERE name='b.jpg'"), 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM dirs WHERE rel_path='Exports'"), 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM exclusions WHERE rel_path='Exports'"), 1);
    }

    #[test]
    fn excluding_a_whole_folder_drops_an_automatic_one_and_keeps_an_added_one() {
        let (_d, s, db, photos) = rig();
        list(&s, &[&photos], &[]);
        sync_auto_sources(&db, &s, None).unwrap();
        crate::catalog_settings::set_excluded(&s, &photos, true).unwrap();
        sync_auto_sources(&db, &s, None).unwrap();
        assert!(roles(&db).is_empty());

        crate::catalog_settings::set_excluded(&s, &photos, false).unwrap();
        crate::catalog_settings::set_auto_index(&s, false).unwrap();
        let id = sources::add_source(&db, &photos, &AddOptions::default()).unwrap().id;
        scanned(&db, id);
        crate::catalog_settings::set_excluded(&s, &photos, true).unwrap();
        sync_auto_sources(&db, &s, None).unwrap();
        assert_eq!(roles(&db), [("explicit".into(), "launch".into())]);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM photos"), 0);
    }

    #[test]
    fn a_folder_excluded_before_its_first_scan_is_not_scanned() {
        let (_d, s, db, photos) = rig();
        list(&s, &[&photos], &[]);
        sync_auto_sources(&db, &s, None).unwrap();
        crate::catalog_settings::set_excluded(&s, &photos, true).unwrap();
        assert!(sync_auto_sources(&db, &s, None).unwrap().is_empty());
    }

    #[test]
    fn browsed_photos_in_an_excluded_folder_are_forgotten_too() {
        let (_d, s, db, photos) = rig();
        let db = Arc::new(db);
        let cache = crate::catalog_index::CatalogIndex::from_catalog(db.clone(), Vec::new(), None);
        for f in ["Exports/a.jpg", "b.jpg"] {
            cache.upsert_variant(photos.join(f).to_str().unwrap(), "", "o", "e", None, None, None).unwrap();
        }
        crate::catalog_settings::set_excluded(&s, &photos.join("Exports"), true).unwrap();
        sync_auto_sources(&db, &s, None).unwrap();
        let left: Vec<String> = cache.assets().unwrap().into_iter().map(|a| a.path).collect();
        assert_eq!(left, [photos.join("b.jpg").to_str().unwrap()]);
    }

    #[test]
    fn a_subfolder_included_again_is_scanned_again() {
        let (_d, s, db, photos) = rig();
        list(&s, &[&photos], &[]);
        let id = sync_auto_sources(&db, &s, None).unwrap()[0];
        scanned(&db, id);
        crate::catalog_settings::set_excluded(&s, &photos.join("Exports"), true).unwrap();
        sync_auto_sources(&db, &s, None).unwrap();
        crate::catalog_settings::set_excluded(&s, &photos.join("Exports"), false).unwrap();
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap(), [id], "its photos are not in the index until a scan");
    }

    #[test]
    fn metadata_is_read_only_after_a_scan_that_got_to_its_end() {
        let (_d, _s, db, photos) = rig();
        std::fs::write(photos.join("a.jpg"), b"x").unwrap();
        let src = sources::add_source(&db, &photos, &AddOptions::default()).unwrap();
        let o = ScanOptions { root: photos.clone(), include_subfolders: true, dir_skip: false, light: false, fresh: false, excluded: Vec::new() };
        // the state the scan ended in, and whether the metadata was read after it
        let index = |ctl: &ScanControl| {
            let (mut ended, mut read) = ("", false);
            index_one(
                || {
                    ended = run_scan(&db, &RealFs::new(photos.clone()), &src, &o, &ScanConfig::for_network(false), ctl, &mut |_| {}).unwrap().state;
                    ended
                },
                || read = true,
            );
            (ended, read)
        };
        let stopped = ScanControl::default();
        stopped.cancel();
        assert_eq!(index(&stopped), ("cancelled", false));
        assert_eq!(index(&ScanControl::default()), ("complete", true));
        for (state, reads) in [("incomplete", true), ("offline", false), ("interrupted", false), ("failed", false), (COVERED, false)] {
            let mut read = false;
            index_one(|| state, || read = true);
            assert_eq!(read, reads, "{state}");
        }
    }

    fn catalog_of(db: CatalogDb) -> Catalog {
        Catalog { db: Arc::new(db), scans: Mutex::new(Vec::new()), metas: Mutex::new(Vec::new()), accel_source_id: AtomicI64::new(0) }
    }
    /// A scan of the source as `scan_one` registers it, with the job the page names it by.
    fn scanning(cat: &Catalog, source_id: i64, job_id: i64) -> Arc<ScanControl> {
        let ctl = Arc::new(ScanControl::default());
        let p = Progress {
            source_id, job_id, run_id: 1, phase: "finding".into(), dirs_done: 0, dirs_queued: 0, found: 0, new: 0, changed: 0, unchanged: 0,
            errors: 0, elapsed_s: 0.0, rate_per_s: 0.0, eta_s: None, current_dir: None, paused: false,
        };
        cat.scans.lock().unwrap().push(Active {
            source_id,
            ctl: ctl.clone(),
            progress: Arc::new(Mutex::new(Some(p))),
            // nothing runs, so nothing is waited for
            done: Arc::new((Mutex::new(true), Condvar::new())),
            using: Arc::default(),
        });
        ctl
    }
    /// `photos` indexed, with Exports excluded and included again: the source is marked for a scan.
    fn included_again() -> (tempfile::TempDir, crate::settings::Settings, CatalogDb, PathBuf, i64) {
        let (d, s, db, photos) = rig();
        list(&s, &[&photos], &[]);
        let id = sync_auto_sources(&db, &s, None).unwrap()[0];
        scanned(&db, id);
        for excluded in [true, false] {
            crate::catalog_settings::set_excluded(&s, &photos.join("Exports"), excluded).unwrap();
            sync_auto_sources(&db, &s, None).unwrap();
        }
        (d, s, db, photos, id)
    }

    #[test]
    fn a_stopped_rescan_is_not_started_again_by_a_sync() {
        let (_d, s, db, _photos, id) = included_again();
        let cat = catalog_of(db);
        let ctl = scanning(&cat, id, 7);
        // another job's Stop is not this scan's
        stop_jobs(&cat, Some(8));
        assert_eq!(sync_auto_sources(&cat.db, &s, None).unwrap(), [id]);
        assert!(still_offered(&cat.db, id));
        assert_eq!(ctl.stopped(), crate::catalog_scan::RUN);

        stop_jobs(&cat, Some(7));
        assert_eq!(ctl.stopped(), crate::catalog_scan::CANCEL);
        cat.scans.lock().unwrap().clear();
        assert!(sync_auto_sources(&cat.db, &s, None).unwrap().is_empty(), "Stop lasts");
        assert!(!still_offered(&cat.db, id), "also for a sync that offered it before");
        // the scan the user asks for later still reads everything
        let src = sources::get_source(&cat.db.read().unwrap(), id).unwrap().unwrap();
        assert!(scan_options(&cat.db, &src, Path::new("/x"), true, Vec::new()).fresh);
    }

    #[test]
    fn a_source_removed_with_its_mark_leaves_none_to_the_next() {
        // Remove from Library Index, then all of an automatic source excluded
        for exclude in [false, true] {
            let (_d, s, db, photos, id) = included_again();
            if exclude {
                crate::catalog_settings::set_excluded(&s, &photos, true).unwrap();
                sync_auto_sources(&db, &s, None).unwrap();
            } else {
                remove_and_keep_out(&db, &s, id).unwrap();
            }
            assert_eq!(count(&db, "SELECT COUNT(*) FROM sources"), 0);
            // marked too late, by a sync that had listed it
            db.exec(move |c| mark_rescan(c, id).map_err(|e| e.to_string())).unwrap();
            let other = photos.with_file_name("Other");
            std::fs::create_dir(&other).unwrap();
            let next = sources::add_source(&db, &other, &AddOptions::default()).unwrap().id;
            assert_eq!(next, id, "the id is used again");
            assert_eq!(rescan_mark(&db.read().unwrap(), next).unwrap(), None);
        }
    }

    #[test]
    fn a_source_the_accelerator_covers_is_not_offered() {
        let (_d, s, db, photos, id) = included_again();
        for accel in [photos.join("Exports"), photos.clone(), photos.parent().unwrap().to_path_buf()] {
            assert!(sync_auto_sources(&db, &s, Some(&accel)).unwrap().is_empty(), "{}", accel.display());
        }
        // one beside it is, and this one when the Accelerator is turned off
        assert_eq!(sync_auto_sources(&db, &s, Some(&photos.with_file_name("Else"))).unwrap(), [id]);
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap(), [id]);
        // the same for one that was never scanned
        db.exec(move |c| {
            c.execute_batch("DELETE FROM meta WHERE key LIKE 'rescan:%'; UPDATE sources SET state='never_indexed';").map_err(|e| e.to_string())
        })
        .unwrap();
        assert!(sync_auto_sources(&db, &s, Some(&photos)).unwrap().is_empty());
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap(), [id]);
    }

    #[test]
    fn a_rescan_with_an_unreadable_folder_is_not_repeated() {
        for (state, left) in [("complete", 0), ("incomplete", 0), ("cancelled", 1), ("offline", 1), ("interrupted", 1), ("failed", 1)] {
            let (_d, s, db, _photos, id) = included_again();
            clear_rescan(&db, id, state, &Arc::default()).unwrap();
            assert_eq!(sync_auto_sources(&db, &s, None).unwrap().len(), left, "{state}");
        }
        // cancelled after its last folder: the mark may be a newer one
        let (_d, s, db, _photos, id) = included_again();
        let ctl = Arc::new(ScanControl::default());
        ctl.cancel();
        clear_rescan(&db, id, "complete", &ctl).unwrap();
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap(), [id]);
    }

    #[test]
    fn a_marked_scan_does_not_continue_an_interrupted_one() {
        let (_d, _s, db, photos, id) = included_again();
        std::fs::write(photos.join("a.jpg"), b"x").unwrap();
        std::fs::write(photos.join("Exports/b.jpg"), b"x").unwrap();
        std::fs::create_dir(photos.join("Later")).unwrap();
        let fs = RealFs::new(photos.clone());
        // a run that had listed the top folder, without Exports, when the app was killed
        let identity = crate::catalog_scan::ScanFs::identity(&fs);
        let cp = serde_json::json!({ "frontier": [["Later", 1]], "dirs_done": 1, "files_listed": 1, "identity": identity }).to_string();
        let old = db
            .exec(move |c| {
                let e = |e: rusqlite::Error| e.to_string();
                let job = crate::catalog_db::create_job(c, "scan", id, "{}").map_err(e)?;
                let run = crate::catalog_db::start_run(c, id, job, "full").map_err(e)?;
                crate::catalog_db::save_checkpoint(c, job, &cp, "{}", "interrupted").map_err(e)?;
                Ok(run)
            })
            .unwrap();
        let src = sources::get_source(&db.read().unwrap(), id).unwrap().unwrap();
        let scan = || {
            let opts = scan_options(&db, &src, &photos, false, Vec::new());
            run_scan(&db, &fs, &src, &opts, &ScanConfig::for_network(false), &ScanControl::default(), &mut |_| {}).unwrap()
        };
        let r = scan();
        assert_eq!((r.state, r.resumed), ("complete", false));
        assert_eq!(count(&db, "SELECT COUNT(*) FROM photos WHERE status='present' AND rel_path='Exports/b.jpg'"), 1);
        clear_rescan(&db, id, r.state, &Arc::default()).unwrap();
        // and the run it replaced is over: continuing it now would take what it never saw for gone
        let r = scan();
        assert!(!r.resumed && r.run_id != old);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM photos WHERE status='present'"), 2);
    }

    /// `photos` and a second folder, both indexed, with Exports excluded, and a scan of each
    /// that has read its exclusions.
    struct Two {
        _dir: tempfile::TempDir,
        settings: crate::settings::Settings,
        cat: Catalog,
        photos: PathBuf,
        other: PathBuf,
        ids: [i64; 2],
        ctls: [Arc<ScanControl>; 2],
    }
    impl Two {
        fn new() -> Two {
            let (_dir, settings, db, photos) = rig();
            let other = photos.with_file_name("Other");
            std::fs::create_dir_all(other.join("Drafts")).unwrap();
            list(&settings, &[&photos, &other], &[]);
            crate::catalog_settings::set_excluded(&settings, &photos.join("Exports"), true).unwrap();
            let cat = catalog_of(db);
            let ids: [i64; 2] = sync_auto_sources(&cat.db, &settings, None).unwrap().try_into().unwrap();
            cat.db.exec(|c| c.execute("UPDATE sources SET state='indexing'", []).map(|_| ()).map_err(|e| e.to_string())).unwrap();
            let ctls = [scanning(&cat, ids[0], 1), scanning(&cat, ids[1], 2)];
            let t = Two { _dir, settings, cat, photos, other, ids, ctls };
            for (i, root) in [&t.photos, &t.other].into_iter().enumerate() {
                let using = t.cat.scans.lock().unwrap()[i].using.clone();
                take_exclusions(&t.settings, root, &using);
            }
            t
        }
        fn exclude(&self, path: &Path, on: bool) {
            crate::catalog_settings::set_excluded(&self.settings, path, on).unwrap();
        }
        /// What a sync offers, and which of the two scans are cancelled after it.
        fn sync(&self) -> (Vec<i64>, [bool; 2]) {
            let offered = sync_sources(Some(&self.cat), &self.cat.db, &self.settings, None).unwrap();
            (offered, [0, 1].map(|i| self.ctls[i].stopped() != crate::catalog_scan::RUN))
        }
    }

    #[test]
    fn opening_a_photo_leaves_a_running_scan_alone() {
        let t = Two::new();
        for image in ["a.jpg", "b.jpg"] {
            // what the page saves for each photo opened
            let v = serde_json::json!({ "folders": [&t.photos, &t.other], "hidden": [], "image": image });
            t.settings.set(crate::catalog_settings::LIBRARY_KEY, &v.to_string()).unwrap();
            assert_eq!(t.sync(), (vec![], [false, false]));
        }
    }

    #[test]
    fn a_scan_whose_exclusions_change_is_started_again() {
        // a folder hidden, and one shown again: also when it was the last, with nothing left to purge
        for (folder, on) in [("Later", true), ("Exports", false)] {
            let t = Two::new();
            // paused or not
            t.ctls[0].pause();
            t.exclude(&t.photos.join(folder), on);
            assert_eq!(t.sync(), (vec![t.ids[0]], [true, false]), "{folder}");
            assert!(still_offered(&t.cat.db, t.ids[0]));
            // offered until it is started, but Stop on the way there counts
            assert_eq!(t.sync().0, [t.ids[0]]);
            stop_jobs(&t.cat, Some(1));
            assert!(t.sync().0.is_empty());
        }
    }

    #[test]
    fn a_scan_is_cancelled_only_for_its_own_exclusions() {
        // another source's
        let t = Two::new();
        t.exclude(&t.other.join("Drafts"), true);
        assert_eq!(t.sync(), (vec![t.ids[1]], [false, true]));
        // changed and changed back before the sync
        let t = Two::new();
        t.exclude(&t.photos.join("Exports"), false);
        t.exclude(&t.photos.join("Exports"), true);
        assert_eq!(t.sync(), (vec![], [false, false]));
        // a scan that has not read them yet: it will read the new ones
        let t = Two::new();
        *t.cat.scans.lock().unwrap()[0].using.lock().unwrap() = None;
        t.exclude(&t.photos.join("Later"), true);
        assert_eq!(t.sync(), (vec![], [false, false]));
        // a drive that did not answer: the settings are the same
        let t = Two::new();
        t.cat.scans.lock().unwrap()[0].using.lock().unwrap().as_mut().unwrap().rels.push("Linked".into());
        assert_eq!(t.sync(), (vec![], [false, false]));
        // one the user stopped, still on its way out
        let t = Two::new();
        stop_jobs(&t.cat, Some(1));
        t.exclude(&t.photos.join("Later"), true);
        assert_eq!(t.sync(), (vec![], [true, false]));
    }

    #[test]
    fn a_scan_sees_a_folder_excluded_while_it_reads_the_exclusions() {
        let (_d, s, _db, photos) = rig();
        let using = Mutex::new(None);
        let rels = std::thread::scope(|scope| {
            // the scan has read the old list and cannot note it yet
            let held = using.lock().unwrap();
            let scan = scope.spawn(|| take_exclusions(&s, &photos, &using));
            std::thread::sleep(Duration::from_millis(100));
            crate::catalog_settings::set_excluded(&s, &photos.join("Exports"), true).unwrap();
            drop(held);
            scan.join().unwrap()
        });
        assert_eq!(rels, ["Exports"]);
        assert_eq!(using.lock().unwrap().as_ref().unwrap().rels, ["Exports"]);
    }

    #[test]
    fn a_folder_excluded_while_a_stopped_scan_ends_is_purged() {
        let t = Two::new();
        let (id, db) = (t.ids[0], t.cat.db.clone());
        let done: Done = Arc::default();
        t.cat.scans.lock().unwrap()[0].done = done.clone();
        stop_jobs(&t.cat, Some(1));
        t.exclude(&t.photos.join("Later"), true);
        std::thread::scope(|scope| {
            // the listing it was in arrives after Stop
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(200));
                db.exec(move |c| {
                    c.execute_batch(&format!(
                        "INSERT INTO dirs(id,source_id,parent_id,rel_path) VALUES(1,{id},NULL,'Later');
                         INSERT INTO photos(source_id,dir_id,name,rel_path,ext,size,mtime_ns,discovered_at,seen_at) VALUES({id},1,'a.jpg','Later/a.jpg','jpg',1,1,1,1);"
                    ))
                    .map_err(|e| e.to_string())
                })
                .unwrap();
                *done.0.lock().unwrap() = true;
                done.1.notify_all();
            });
            assert_eq!(t.sync(), (vec![], [true, false]), "and it stays stopped");
        });
        assert_eq!(count(&t.cat.db, "SELECT COUNT(*) FROM photos"), 0);
    }

    #[test]
    fn a_metadata_job_ends_only_with_its_source() {
        let t = Two::new();
        let ctls = t.ids.map(|source_id| {
            let ctl = Arc::new(ScanControl::default());
            let done = Arc::new((Mutex::new(true), Condvar::new()));
            t.cat.metas.lock().unwrap().push(ActiveMeta { source_id, ctl: ctl.clone(), progress: Arc::default(), done, again: AtomicBool::new(false) });
            ctl
        });
        let ended = || [0, 1].map(|i| ctls[i].stopped() != crate::catalog_scan::RUN);
        t.exclude(&t.photos.join("Later"), true);
        t.sync();
        assert_eq!(ended(), [false, false]);
        t.exclude(&t.photos, true);
        assert_eq!(t.sync(), (vec![], [true, false]), "nothing of it is left to scan");
        assert_eq!(ended(), [true, false]);
        assert_eq!(roles(&t.cat.db).len(), 1);
    }

    /// `photos` indexed with one photo, and what a scan and a metadata job do with it.
    struct Reading {
        _dir: tempfile::TempDir,
        cat: Arc<Catalog>,
        photos: PathBuf,
        src: Source,
    }
    impl Reading {
        fn new() -> Reading {
            let (_dir, _s, db, photos) = rig();
            let src = sources::add_source(&db, &photos, &AddOptions::default()).unwrap();
            let t = Reading { _dir, cat: Arc::new(catalog_of(db)), photos, src };
            t.scan("a.jpg");
            t
        }
        /// A scan that finds a new photo, up to where `scan_one` ends.
        fn scan(&self, name: &str) {
            std::fs::write(self.photos.join(name), b"x").unwrap();
            let opts = scan_options(&self.cat.db, &self.src, &self.photos, false, Vec::new());
            let fs = RealFs::new(self.photos.clone());
            let r = run_scan(&self.cat.db, &fs, &self.src, &opts, &ScanConfig::for_network(false), &ScanControl::default(), &mut |_| {}).unwrap();
            assert_eq!(r.state, "complete");
            read_again(&self.cat, self.src.id);
        }
        fn read(&self, ctl: &ScanControl) -> &'static str {
            let fs = RealFs::new(self.photos.clone());
            run_metadata(&self.cat.db, &fs, &self.src, &MetaConfig::for_network(false), ctl, &mut |_| {}).unwrap().state
        }
        fn unread(&self) -> i64 {
            count(&self.cat.db, "SELECT COUNT(*) FROM photos WHERE meta_state=0")
        }
    }

    #[test]
    fn photos_found_while_metadata_is_read_are_read_too() {
        let t = Reading::new();
        let mut runs = 0;
        let ended = read_in_turn(&t.cat, t.src.id, |ctl, _| {
            runs += 1;
            let state = t.read(ctl);
            if runs == 1 {
                // the job has closed its queue, and is still in the list
                t.scan("b.jpg");
                assert!(read_in_turn(&t.cat, t.src.id, |_, _| ()).is_none(), "the scan's own job leaves it to this one");
            }
            state
        });
        assert_eq!((ended, runs, t.unread()), (Some("complete"), 2, 0));
        assert!(t.cat.metas.lock().unwrap().is_empty());
        // asked for twice after one scan, by the page and the automatic index: read once
        let mut runs = 0;
        read_in_turn(&t.cat, t.src.id, |_, _| {
            runs += 1;
            read_in_turn(&t.cat, t.src.id, |_, _| ());
        });
        assert_eq!(runs, 1);
    }

    #[test]
    fn stop_on_a_metadata_job_drops_the_run_it_still_owed() {
        let t = Reading::new();
        let mut runs = 0;
        let ended = read_in_turn(&t.cat, t.src.id, |ctl, _| {
            runs += 1;
            if runs == 1 {
                t.scan("b.jpg");
                stop_jobs(&t.cat, None);
            }
            t.read(ctl)
        });
        assert_eq!((ended, runs), (Some("cancelled"), 1));
        // a scan that ends after the Stop has its photos read, by a run that is not stopped
        let mut runs = 0;
        let ended = read_in_turn(&t.cat, t.src.id, |ctl, _| {
            runs += 1;
            if runs == 1 {
                stop_jobs(&t.cat, None);
                t.scan("c.jpg");
            }
            t.read(ctl)
        });
        assert_eq!((ended, runs, t.unread()), (Some("complete"), 2, 0));
        // paused stays paused
        let mut paused = Vec::new();
        read_in_turn(&t.cat, t.src.id, |ctl, _| {
            if paused.is_empty() {
                for_jobs(&t.cat, None, |c| c.pause());
                read_again(&t.cat, t.src.id);
            }
            paused.push(ctl.is_paused());
        });
        assert_eq!(paused, [true, true]);
    }

    #[test]
    fn a_folder_removed_from_the_index_stays_out_of_it() {
        let (_d, s, db, photos) = rig();
        list(&s, &[&photos], &[]);
        let id = sync_auto_sources(&db, &s, None).unwrap()[0];
        remove_and_keep_out(&db, &s, id).unwrap();
        assert!(sync_auto_sources(&db, &s, None).unwrap().is_empty());
        assert!(roles(&db).is_empty(), "Remove from Library Index keeps the folder in the list, not in the index");
        // Include brings it back, and so does listing it anew
        crate::catalog_settings::set_excluded(&s, &photos, false).unwrap();
        let id = sync_auto_sources(&db, &s, None).unwrap()[0];
        remove_and_keep_out(&db, &s, id).unwrap();
        list(&s, &[], &[]);
        sync_auto_sources(&db, &s, None).unwrap();
        list(&s, &[&photos], &[]);
        assert_eq!(sync_auto_sources(&db, &s, None).unwrap().len(), 1);
    }

    #[test]
    fn a_scan_gives_smart_search_the_photos_of_folders_never_opened() {
        let dir = tempfile::tempdir().unwrap();
        let photos = std::fs::canonicalize(dir.path()).unwrap().join("Photos");
        std::fs::create_dir_all(&photos).unwrap();
        for n in ["a.jpg", "b.jpg"] { std::fs::write(photos.join(n), b"x").unwrap(); }
        let db = Arc::new(CatalogDb::open(&dir.path().join(FILE)).unwrap());
        let src = sources::add_source(&db, &photos, &AddOptions::default()).unwrap();
        let fs = RealFs::new(photos.clone());
        let o = ScanOptions { root: photos.clone(), include_subfolders: true, dir_skip: false, light: false, fresh: false, excluded: Vec::new() };
        let ctl = ScanControl::default();
        assert_eq!(run_scan(&db, &fs, &src, &o, &ScanConfig::for_network(false), &ctl, &mut |_| {}).unwrap().state, "complete");
        run_metadata(&db, &fs, &src, &MetaConfig::for_network(false), &ctl, &mut |_| {}).unwrap();
        let cache = crate::catalog_index::CatalogIndex::from_catalog(db.clone(), Vec::new(), None);
        let cache = Arc::new(cache);
        crate::search_discovery::tests::run_all(&cache);
        assert_eq!(cache.pending_analyses(0, 8).unwrap().len(), 2);
    }

    #[test]
    fn a_rebuild_reads_every_version_again_and_keeps_its_analyses() {
        let (_d, _s, db, photos) = rig();
        let db = Arc::new(db);
        let cache = crate::catalog_index::CatalogIndex::from_catalog(db.clone(), Vec::new(), None);
        let v = cache.upsert_variant(photos.join("a.jpg").to_str().unwrap(), "", "o", "e", None, None, None).unwrap();
        cache.store_metadata(v.id, "{}").unwrap();
        cache.put_analysis(v.id, "original", "o", 1, "m", &[1]).unwrap();
        reset_for_rebuild(&db, None).unwrap();
        assert_eq!(cache.metadata(v.id).unwrap(), None);
        assert!(cache.pending_analyses(0, 8).unwrap()[0].needs_metadata);
        assert_eq!(cache.analysis(v.id, "original", 1, "m").unwrap(), Some(vec![1]));
    }
}
