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
    self as sources, availability, list_sources, system_uuid_of, AddError, AddOptions, Availability, MountTable, RelinkCheck,
    RemovePreview, Source, SourceStatus, SourceUpdate,
};
use crate::typed_catalog::*;
use crate::AppState;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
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
}

struct ActiveMeta {
    source_id: i64,
    ctl: Arc<ScanControl>,
    progress: Arc<Mutex<Option<MetaProgress>>>,
    done: Arc<(Mutex<bool>, Condvar)>,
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
    source_id: i64,
    done: Arc<(Mutex<bool>, Condvar)>,
}

impl Drop for ActiveMetaGuard {
    fn drop(&mut self) {
        self.cat.metas.lock().unwrap_or_else(|e| e.into_inner()).retain(|a| a.source_id != self.source_id);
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

/// Cancels active scan and metadata workers for `ids` and waits (bounded) for them to exit
/// before their source rows are deleted from SQLite.
fn cancel_and_drain(cat: &Catalog, ids: &[i64]) {
    let mut waits: Vec<Arc<(Mutex<bool>, Condvar)>> = Vec::new();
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
            a.ctl.cancel();
            waits.push(a.done.clone());
        }
    }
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

/// Keeps catalog.sqlite's Accelerator source in step with the Accelerator's setting.
fn sync_accelerator(app: &AppHandle, cat: &Catalog) -> Result<(), String> {
    crate::catalog_container::sync(&cat.db, accelerator(app).as_deref())?;
    cat.accel_source_id.store(lookup_accel_source_id(&cat.db), Ordering::Release);
    Ok(())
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
            sources::remove_source(&cat.db, id)?;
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

fn scan_one(app: &AppHandle, cat: &Arc<Catalog>, id: i64, light: bool) {
    let summary = |state: &str, error: Option<String>| ScanSummary {
        source_id: id, job_id: 0, state: state.into(), resumed: false, elapsed_s: 0.0, found: 0, folders: 0, new: 0, changed: 0,
        unchanged: 0, missing: 0, unreadable: 0, incomplete_dirs: vec![], files_per_s_list: 0.0, error,
    };
    let fail = |m: String| {
        let _ = app.emit(EVENT_FINISHED, summary("failed", Some(m)));
    };
    let ctl = Arc::new(ScanControl::default());
    let progress = Arc::new(Mutex::new(None));
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    {
        let mut scans = cat.scans.lock().unwrap();
        if scans.iter().any(|a| a.source_id == id) {
            return fail("A scan of this source is already running.".into());
        }
        scans.push(Active { source_id: id, ctl: ctl.clone(), progress: progress.clone(), done: done.clone() });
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
        return;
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
            return;
        }
    };
    let network = sources::treats_as_network(&src, crate::volumes::is_network_fs(&src.fs_type));
    let mut cfg = ScanConfig::for_network(network);
    cfg.progress_every = Duration::from_millis(250);
    let opts = ScanOptions {
        root: PathBuf::from(&abs_root),
        include_subfolders: src.include_subfolders,
        dir_skip: src.dir_skip,
        light,
        fresh: false,
    };
    let fs = RealFs::new(PathBuf::from(&abs_root));
    let result = run_scan(&cat.db, &fs, &src, &opts, &cfg, &ctl, &mut |p| {
        *progress.lock().unwrap() = Some(p.clone());
        let _ = app.emit(EVENT_PROGRESS, p);
    });
    drop(_guard);
    let _ = match result {
        Ok(r) => app.emit(EVENT_FINISHED, ScanSummary::from(&r)),
        Err(e) => app.emit(EVENT_FINISHED, summary("failed", Some(e))),
    };
}

fn for_jobs(cat: &Catalog, job_id: Option<i64>, f: impl Fn(&ScanControl)) {
    for a in cat.scans.lock().unwrap().iter() {
        let this = a.progress.lock().unwrap().as_ref().map(|p| p.job_id);
        if job_id.is_none() || this == job_id {
            f(&a.ctl);
        }
    }
    for a in cat.metas.lock().unwrap().iter() {
        let this = a.progress.lock().unwrap().as_ref().map(|p| p.job_id);
        if job_id.is_none() || this == job_id {
            f(&a.ctl);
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

fn meta_one(app: &AppHandle, cat: &Arc<Catalog>, id: i64) {
    let summary = |state: &str, error: Option<String>| MetaSummary {
        source_id: id, job_id: 0, state: state.into(), resumed: false, elapsed_s: 0.0, total: 0, done: 0, sidecar_only: 0, failed: 0,
        unparsed: 0, skipped: 0, now_failed: 0, now_unparsed: 0, reads: 0, escalations: 0, bytes_read: 0, per_s: 0.0, p50_ms: 0.0, p95_ms: 0.0, relinked: 0, ambiguous: 0, error,
    };
    let fail = |m: String| {
        let _ = app.emit(EVENT_META_FINISHED, summary("failed", Some(m)));
    };
    let ctl = Arc::new(ScanControl::default());
    let progress = Arc::new(Mutex::new(None));
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    {
        let mut metas = cat.metas.lock().unwrap();
        if metas.iter().any(|a| a.source_id == id) {
            return fail("The metadata of this source is already being read.".into());
        }
        metas.push(ActiveMeta { source_id: id, ctl: ctl.clone(), progress: progress.clone(), done: done.clone() });
    }
    let _guard = ActiveMetaGuard { cat: cat.clone(), source_id: id, done };
    let table = MountTable::current();
    let statuses = match sources::reconcile(&cat.db, &table, &system_uuid_of) {
        Ok(s) => s,
        Err(e) => return fail(e),
    };
    let Some(st) = statuses.into_iter().find(|s| s.source.id == id) else { return fail("No such source.".into()) };
    let (src, avail) = (st.source, st.availability);
    if let Some(why) = covered(app, &table, &src) {
        let _ = app.emit(EVENT_META_FINISHED, summary(COVERED, Some(why)));
        return;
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
            let _ = app.emit(EVENT_META_FINISHED, summary("offline", Some("The source is not reachable.".into())));
            return;
        }
    };
    let network = sources::treats_as_network(&src, crate::volumes::is_network_fs(&src.fs_type));
    let fs = RealFs::new(PathBuf::from(&abs_root));
    let result = run_metadata(&cat.db, &fs, &src, &MetaConfig::for_network(network), &ctl, &mut |p| {
        *progress.lock().unwrap() = Some(p.clone());
        let _ = app.emit(EVENT_META_PROGRESS, p);
    });
    drop(_guard);
    let _ = match result {
        Ok(r) => app.emit(EVENT_META_FINISHED, MetaSummary::from(&r)),
        Err(e) => app.emit(EVENT_META_FINISHED, summary("failed", Some(e))),
    };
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
    if let Some(cat) = catalog_if_open() {
        for_jobs(&cat, job_id, |c| c.cancel());
    }
    Ok(())
}

/// The last progress of every running scan.
#[tauri::command]
#[specta::specta]
pub async fn jobs_active(_app: AppHandle) -> Result<Vec<Progress>, String> {
    let Some(cat) = catalog_if_open() else { return Ok(Vec::new()) };
    let v = cat.scans.lock().unwrap().iter().filter_map(|a| a.progress.lock().unwrap().clone()).collect();
    Ok(v)
}

/// What a rebuild forgets: that any photo's metadata was read. The next metadata run
/// reads every present photo again; sources, photos, ratings in sidecars
/// and the files themselves are untouched. Returns the number of photos queued.
pub fn reset_for_rebuild(db: &CatalogDb) -> Result<i64, String> {
    db.exec(|c| {
        c.execute("UPDATE photos SET meta_state=0 WHERE status='present'", [])
            .map(|n| n as i64)
            .map_err(|e| e.to_string())
    })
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
        reset_for_rebuild(&cat.db)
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
            photos: n("SELECT COUNT(*) FROM photos WHERE status='present'") + if accelerator(&app).is_some() { app.state::<AppState>().mirror.status().photos() as i64 } else { 0 },
            missing: n("SELECT COUNT(*) FROM photos WHERE status='missing'"),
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
        let o = ScanOptions { root: fs.root.clone(), include_subfolders: true, dir_skip: false, light: false, fresh: false };
        let mut cfg = ScanConfig::for_network(false);
        cfg.workers = 2;
        run_scan(&db, &fs, &src, &o, &cfg, &ScanControl::default(), &mut |_| {}).unwrap();
        db.exec(|c| c.execute("UPDATE photos SET meta_state=1, rating=4", []).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert_eq!(reset_for_rebuild(&db).unwrap(), 3);
        let c = db.read().unwrap();
        let q = |sql: &str| c.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(q("SELECT COUNT(*) FROM photos WHERE meta_state=0"), 3);
        // what was read stays until the next run replaces it
        assert_eq!(q("SELECT COUNT(*) FROM photos WHERE rating=4"), 3);
        assert_eq!(q("SELECT COUNT(*) FROM sources"), 1);
    }
}
