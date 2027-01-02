// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A durable local copy of the Immage Accelerator catalog: the fields Find's filters
//! use, for every photo and version under the mapped server folder.
//!
//! Threads and locks. One sync thread owns the only writer connection to
//! `<runtime>/morfphoto-mirror.sqlite`; an exclusive lock file (`File::try_lock`,
//! flock on Unix, LockFileEx on Windows) makes one Immage instance the writer,
//! others only read. Nothing else writes the mirror, so syncs are single-flight.
//!
//! The one lock is `Mirror.state`, a strict leaf: it guards in-memory status
//! values only, is never held across HTTP, SQLite, disk or keychain work, and
//! is never taken while holding any other lock. Callers that may hold other
//! locks (the engine's, the analysis queue's) use `kick`, which sets an atomic
//! and notifies without waiting for `state`. A notify that races the sync
//! thread's check is lost, so the thread waits in slices of `WAIT_SLICE` and a
//! lost kick costs at most that long. Reset, stop and generation are atomics
//! too.
//!
//! The sync thread yields to the user: before each page it waits while
//! `Tagged::quiet_for()` is under `QUIET` (the user opened, rendered or browsed
//! a photo a moment ago), at most `QUIET_CAP` per page. Every command here
//! only reads or sets in-memory state.
//!
//! Readers (`folder`, `subfolders`) open their own read-only connection per
//! call and take no lock at all, so they run on any blocking thread, never on
//! the event loop. After a page that changed rows commits, the sync thread
//! reports the changed directories through `events` (set once, no lock) with
//! no lock held.
//!
//! The second lock is `Mirror.overrides` (mirror_overrides.rs), also a leaf: it
//! guards what Immage changed itself (ratings, moves, ...) until the server
//! re-indexes it. It is never held together with `Mirror.state`; should that
//! ever change, `state` is taken before `overrides`. It is held only to insert,
//! remove or clone in-memory values (`with_overrides`), never across SQLite,
//! HTTP, disk, an emit or an engine call. `note_*` take it alone and are
//! constant time, so a command may call them wherever it stands; readers clone
//! what they need first (`snapshot`) and query without it. Debug builds assert
//! the two are never nested.

use crate::cache::DiskCache;
use crate::edited_thumbs::EditedThumbs;
use crate::morf_photo::{
    encode_plus_query, header_str, library_image, read_response_body, Api, Config, ExifFields,
    PageOutcome, Version, VersionFields, MAX_PAGE_BYTES, PAGE_SIZE, REQUEST_TIMEOUT,
};
use crate::mirror_overrides::{FieldOverride, Overrides, PhotoRow};
use crate::search_filters as sf;
use crate::typed_library::LibraryImage;
use reqwest::header::{ACCEPT_ENCODING, AUTHORIZATION, ETAG, IF_NONE_MATCH};
use reqwest::StatusCode;
use rusqlite::{params, params_from_iter, Connection, OpenFlags, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    cell::Cell,
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs::File,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Condvar, Mutex, OnceLock, PoisonError,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub(crate) const FILE: &str = "morfphoto-mirror.sqlite";
const LOCK: &str = "morfphoto-mirror.lock";
const USER_VERSION: i64 = 6;
const TICK: Duration = Duration::from_secs(60);
const WAIT_SLICE: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_millis(300);
const QUIET_CAP: Duration = Duration::from_secs(10);
const SNAPSHOT_MIN_INTERVAL: Duration = Duration::from_secs(600);
const NO_FEED_RETRY: Duration = Duration::from_secs(3600);
const BACKOFF_FIRST: Duration = Duration::from_secs(30);
const BACKOFF_MAX: Duration = Duration::from_secs(900);
const BACKOFF_DISK_FULL: Duration = Duration::from_secs(300);
const PAGE_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_STATUS_BYTES: u64 = 65536;
const CHANGES_LIMIT: usize = 500;
// how long a folder read waits for the server's status before it shows the
// local copy as final
pub(crate) const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
// directories one `mirror-changed` event names; more says "everything"
const EVENT_DIRS: usize = 200;

const SCHEMA: &str = "
CREATE TABLE mirror_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE photos (
    id INTEGER PRIMARY KEY,
    server_path TEXT NOT NULL UNIQUE,
    dir TEXT NOT NULL,
    filename TEXT NOT NULL,
    extension TEXT, kind TEXT,
    size INTEGER, mtime INTEGER, sidecar_fp TEXT,
    make TEXT, model TEXT, lens TEXT, body_key TEXT, body_serial TEXT,
    camera_label TEXT, iso_label TEXT, aperture_label TEXT, focal_label TEXT, shutter_label TEXT,
    exif_taken_at TEXT, original_width INTEGER NOT NULL, original_height INTEGER NOT NULL,
    exposure_program TEXT, metering_mode TEXT,
    sensor_width INTEGER NOT NULL, sensor_height INTEGER NOT NULL,
    iso REAL, aperture REAL, focal REAL, shutter_s REAL, exp_bias REAL, focal35 REAL,
    seq INTEGER NOT NULL DEFAULT 0,
    gen INTEGER NOT NULL DEFAULT 0,
    -- what Find's filters compare, worked out when the row is written by the
    -- same functions `search_filters::passes` uses (make, model and lens above
    -- are already in darktable's spelling): extension, coarse kind, raw by
    -- Immich's list, camera, body and the four exposure labels
    f_ext TEXT NOT NULL DEFAULT '', f_kind TEXT NOT NULL DEFAULT '',
    f_raw INTEGER NOT NULL DEFAULT 0, f_photo INTEGER NOT NULL DEFAULT 0,
    nver INTEGER NOT NULL DEFAULT 0,
    f_camera TEXT NOT NULL DEFAULT '', f_body TEXT NOT NULL DEFAULT '',
    f_iso TEXT NOT NULL DEFAULT '', f_aperture TEXT NOT NULL DEFAULT '',
    f_focal TEXT NOT NULL DEFAULT '', f_shutter TEXT NOT NULL DEFAULT ''
);
CREATE INDEX photos_dir ON photos(dir);
CREATE INDEX photos_lower_path ON photos(lower(server_path));
CREATE INDEX photos_camera ON photos(f_camera);
CREATE INDEX photos_lens ON photos(lens);
CREATE INDEX photos_ext ON photos(f_ext);
CREATE TABLE versions (
    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    copy INTEGER NOT NULL, rating INTEGER NOT NULL, rejected INTEGER NOT NULL,
    labels INTEGER NOT NULL, edited INTEGER NOT NULL, taken_at TEXT,
    -- the capture day, YYYY-MM-DD, of a valid taken_at; NULL otherwise
    day TEXT,
    latitude REAL, longitude REAL,
    title TEXT, description TEXT, creator TEXT, publisher TEXT, rights TEXT, notes TEXT, version_name TEXT,
    PRIMARY KEY (photo_id, version)
) WITHOUT ROWID;
CREATE INDEX versions_rating ON versions(rating, rejected);
CREATE INDEX versions_day ON versions(day);
CREATE TABLE keywords (
    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    keyword TEXT NOT NULL,
    PRIMARY KEY (photo_id, version, keyword)
) WITHOUT ROWID;
CREATE INDEX keywords_keyword ON keywords(keyword);
";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Phase {
    // Immage Accelerator is off or not configured
    Off,
    // the mirror could not be opened; Immage runs without it
    Unavailable,
    Idle,
    Syncing,
    Error,
}

// Which of the two leaf locks this thread holds, so debug builds can assert they
// are never nested (see the module docs). The bit is set while a guard lives.
thread_local! {
    static HELD: Cell<u8> = const { Cell::new(0) };
}
const HOLDS_STATE: u8 = 1;
const HOLDS_OVERRIDES: u8 = 2;

struct Held(u8);

impl Held {
    fn take(lock: u8, other: u8) -> Held {
        HELD.with(|h| {
            debug_assert_eq!(h.get() & other, 0, "Mirror.state and Mirror.overrides are never nested");
            h.set(h.get() | lock);
        });
        Held(lock)
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        HELD.with(|h| h.set(h.get() & !self.0));
    }
}

// in-memory values only: the leaf lock's data
struct SyncState {
    phase: Phase,
    done: u64,
    total: u64,
    synced_at: Option<i64>,
    photos: u64,
    complete: bool,
    error: Option<String>,
    disk_full: bool,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MirrorStatus {
    phase: Phase,
    // sync progress in the server's change numbers; total is 0 when unknown
    done: u64,
    total: u64,
    // seconds since the epoch of the last complete sync
    synced_at: Option<i64>,
    // photos in the local copy
    photos: u64,
    complete: bool,
    error: Option<String>,
    disk_full: bool,
}

impl MirrorStatus {
    pub(crate) fn photos(&self) -> u64 {
        self.photos
    }
    pub(crate) fn complete(&self) -> bool {
        self.complete
    }
    pub(crate) fn syncing(&self) -> bool {
        self.phase == Phase::Syncing
    }
    pub(crate) fn error(&self) -> Option<String> {
        self.error.clone()
    }
    pub(crate) fn synced_at(&self) -> Option<i64> {
        self.synced_at
    }
}

pub(crate) struct Mirror {
    // where the reader connections find the file
    runtime: PathBuf,
    state: Mutex<SyncState>,
    // what Immage changed itself and the server has not indexed yet; a leaf lock
    // beside `state`, never nested with it
    overrides: Mutex<Overrides>,
    wake: Condvar,
    kicked: AtomicBool,
    reset: AtomicBool,
    stopping: AtomicBool,
    // bumped by a reset; a page fetched under an older value is dropped
    generation: AtomicU64,
    // bumped whenever mirror rows are written or cleared, so TreeCache can skip
    // opening SQLite and scanning folder_counts on cache hits
    revision: AtomicU64,
    quiet: Box<dyn Fn() -> Duration + Send + Sync>,
    // told the changed local directories (and whether there were too many to
    // list) after a page commits; set once by the app
    events: OnceLock<Events>,
}

type Events = Box<dyn Fn(Vec<String>, bool) + Send + Sync>;

// everything the sync thread keeps between cycles
struct Worker {
    conn: Connection,
    status_etag: Option<String>,
    last_status: Option<ServerStatus>,
    retry_at: Option<Instant>,
    failures: u32,
    last_snapshot: Option<Instant>,
    no_feed_until: Option<Instant>,
}

#[derive(Clone)]
struct ServerStatus {
    catalog_id: Option<String>,
    high_water: Option<i64>,
    revision: Option<String>,
}

#[derive(Debug)]
enum Fail {
    // a reset, stop or identity change landed; run again from the top
    Aborted,
    // the server's catalog_id changed mid-run; the next cycle clears
    CatalogChanged,
    // /library/changes answered 404: an older server
    NoFeed,
    Error { message: String, disk_full: bool },
}

impl Fail {
    fn message(message: impl Into<String>) -> Self {
        Fail::Error {
            message: message.into(),
            disk_full: false,
        }
    }
}

impl From<rusqlite::Error> for Fail {
    fn from(error: rusqlite::Error) -> Self {
        let disk_full = matches!(&error, rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == rusqlite::ErrorCode::DiskFull);
        Fail::Error {
            message: format!("local catalog database: {error}"),
            disk_full,
        }
    }
}

type ThumbnailRow = (String, Option<i64>, Option<i64>, Option<String>);

fn thumbnail_rows(conn: &Connection, after: &str) -> rusqlite::Result<Vec<ThumbnailRow>> {
    let mut stmt = conn.prepare_cached(
        "SELECT server_path, size, mtime, sidecar_fp FROM photos
         WHERE server_path > ?1 AND f_photo = 1 ORDER BY server_path LIMIT 128",
    )?;
    let rows = stmt.query_map([after], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
    })?;
    rows.collect()
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

impl Mirror {
    // starts the sync thread; nothing here touches a file on the caller's thread
    pub(crate) fn start(
        runtime: &Path,
        thumbnails: Arc<DiskCache>,
        edited: Arc<EditedThumbs>,
        quiet: impl Fn() -> Duration + Send + Sync + 'static,
    ) -> Arc<Mirror> {
        let mirror = Arc::new(Mirror::new(runtime.to_path_buf(), quiet));
        let thread = mirror.clone();
        let runtime = runtime.to_path_buf();
        if std::thread::Builder::new()
            .name("morfphoto-mirror".into())
            .spawn(move || thread.run(&runtime, &thumbnails, &edited))
            .is_err()
        {
            mirror.with_state(|s| s.phase = Phase::Unavailable);
        }
        mirror
    }

    fn new(runtime: PathBuf, quiet: impl Fn() -> Duration + Send + Sync + 'static) -> Mirror {
        Mirror {
            runtime,
            overrides: Mutex::new(Overrides::default()),
            state: Mutex::new(SyncState {
                phase: Phase::Off,
                done: 0,
                total: 0,
                synced_at: None,
                photos: 0,
                complete: false,
                error: None,
                disk_full: false,
            }),
            wake: Condvar::new(),
            kicked: AtomicBool::new(true),
            reset: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            revision: AtomicU64::new(1),
            quiet: Box::new(quiet),
            events: OnceLock::new(),
        }
    }

    // `mirror-changed`: the sync thread calls it with no lock held
    pub(crate) fn set_events(&self, emit: impl Fn(Vec<String>, bool) + Send + Sync + 'static) {
        let _ = self.events.set(Box::new(emit));
    }

    fn announce(&self, config: &Config, dirs: &BTreeSet<String>) {
        if dirs.is_empty() {
            return;
        }
        if let Some(emit) = self.events.get() {
            let (list, all) = local_dirs(config, dirs, EVENT_DIRS);
            emit(list, all);
        }
    }

    fn with_state<R>(&self, f: impl FnOnce(&mut SyncState) -> R) -> R {
        let _held = Held::take(HOLDS_STATE, HOLDS_OVERRIDES);
        f(&mut self.state.lock().unwrap_or_else(PoisonError::into_inner))
    }

    // The only way to the overrides: in-memory work inside `f`, nothing else.
    fn with_overrides<R>(&self, f: impl FnOnce(&mut Overrides) -> R) -> R {
        let _held = Held::take(HOLDS_OVERRIDES, HOLDS_STATE);
        f(&mut self.overrides.lock().unwrap_or_else(PoisonError::into_inner))
    }

    // Safe while holding any other lock: sets an atomic and notifies without
    // taking `state`. A notify that lands between the sync thread's check and
    // its wait is lost; the thread's wait slice bounds that to WAIT_SLICE.
    pub(crate) fn kick(&self) {
        self.kicked.store(true, Ordering::Release);
        self.wake.notify_one();
    }

    pub(crate) fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }

    fn bump_revision(&self) {
        self.revision.fetch_add(1, Ordering::AcqRel);
    }

    // Forget, a changed server or server folder, or the Resync button: the sync
    // thread empties the tables (never the file) and syncs again. The flag is
    // set before the generation moves, so a run that sees the new generation
    // finds the flag set.
    pub(crate) fn request_reset(&self) {
        self.reset.store(true, Ordering::Release);
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.bump_revision();
        // nothing of ours outlives the catalog it was laid over
        self.with_overrides(Overrides::clear);
        self.kick();
    }

    pub(crate) fn stop(&self) {
        self.stopping.store(true, Ordering::Release);
        self.wake.notify_all();
    }

    // memory only
    pub(crate) fn status(&self) -> MirrorStatus {
        self.with_state(|s| MirrorStatus {
            phase: s.phase,
            done: s.done,
            total: s.total,
            synced_at: s.synced_at,
            photos: s.photos,
            complete: s.complete,
            error: s.error.clone(),
            disk_full: s.disk_full,
        })
    }

    fn aborted(&self, generation: u64) -> bool {
        self.stopping.load(Ordering::Acquire)
            || self.reset.load(Ordering::Acquire)
            || self.generation.load(Ordering::Acquire) != generation
    }

    // waits while the user is busy with photos; false when the run is stale
    fn wait_quiet(&self, generation: u64) -> bool {
        let started = Instant::now();
        while (self.quiet)() < QUIET && started.elapsed() < QUIET_CAP {
            if self.aborted(generation) {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        !self.aborted(generation)
    }

    fn wait_for_work(&self, deadline: Instant) {
        let _held = Held::take(HOLDS_STATE, HOLDS_OVERRIDES);
        let mut guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if self.kicked.load(Ordering::Acquire)
                || self.reset.load(Ordering::Acquire)
                || self.stopping.load(Ordering::Acquire)
            {
                return;
            }
            let now = Instant::now();
            if now >= deadline {
                return;
            }
            guard = self
                .wake
                .wait_timeout(guard, (deadline - now).min(WAIT_SLICE))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    fn run(self: Arc<Self>, runtime: &Path, thumbnails: &DiskCache, edited: &EditedThumbs) {
        let _ = std::fs::create_dir_all(runtime);
        // held until the thread ends; the lock goes with the file handle
        let lock = take_writer_lock(&runtime.join(LOCK));
        let path = runtime.join(FILE);
        let mut worker = if lock.is_some() {
            let conn = open_or_quarantine(&path);
            if conn.is_none() {
                self.with_state(|s| s.phase = Phase::Unavailable);
            }
            conn.map(|conn| Worker {
                conn,
                status_etag: None,
                last_status: None,
                retry_at: None,
                failures: 0,
                last_snapshot: None,
                no_feed_until: None,
            })
        } else {
            None
        };
        if let Some(w) = &worker {
            self.load_summary(&w.conn);
        }
        let mut thumbnail_cursor = String::new();
        loop {
            if self.stopping.load(Ordering::Acquire) {
                return;
            }
            let next = Instant::now() + TICK;
            self.kicked.store(false, Ordering::Release);
            match worker.as_mut() {
                Some(w) => self.cycle(runtime, w, thumbnails, edited, &mut thumbnail_cursor, next),
                None if lock.is_none() => self.read_only_summary(&path),
                None => {}
            }
            self.wait_for_work(next);
        }
    }

    fn load_summary(&self, conn: &Connection) {
        let photos = count_photos(conn).unwrap_or(0);
        let complete = meta_get(conn, "complete").ok().flatten().as_deref() == Some("1");
        let synced = meta_get(conn, "synced_at")
            .ok()
            .flatten()
            .and_then(|v| v.parse().ok());
        self.with_state(|s| {
            s.photos = photos;
            s.complete = complete;
            s.synced_at = synced;
        });
    }

    // another Immage instance writes; show what it has committed
    fn read_only_summary(&self, path: &Path) {
        if let Ok(conn) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
            let _ = conn.busy_timeout(Duration::from_secs(2));
            self.load_summary(&conn);
            self.with_state(|s| {
                if s.phase != Phase::Syncing {
                    s.phase = Phase::Idle;
                }
            });
        }
    }

    fn cycle(
        &self, runtime: &Path, w: &mut Worker, thumbnails: &DiskCache, edited: &EditedThumbs, cursor: &mut String, deadline: Instant,
    ) {
        self.with_overrides(|o| o.expire_age(Instant::now()));
        let reset = self.reset.swap(false, Ordering::AcqRel);
        let generation = self.generation.load(Ordering::Acquire);
        let config = crate::morf_photo::load(runtime);
        if reset {
            cursor.clear();
            w.retry_at = None;
            w.failures = 0;
            w.status_etag = None;
            w.last_status = None;
            w.last_snapshot = None;
            w.no_feed_until = None;
            self.with_overrides(Overrides::clear);
            if let Err(fail) = clear_all(&mut w.conn) {
                self.record_failure(w, fail);
                return;
            }
            self.bump_revision();
            self.load_summary(&w.conn);
            self.with_state(|s| {
                s.done = 0;
                s.total = 0;
                s.error = None;
                s.disk_full = false;
            });
        }
        let enabled = config.enabled && config.validate_mapping().is_ok() && config.origin().is_ok();
        if !enabled {
            self.with_state(|s| s.phase = Phase::Off);
            return;
        }
        if !reset && w.retry_at.is_some_and(|at| Instant::now() < at) {
            return;
        }
        let mut api = match config.client(None) {
            Ok(api) => api,
            Err(message) => {
                self.record_failure(w, Fail::message(message));
                return;
            }
        };
        match self.sync(w, &config, &mut api, generation) {
            Ok(()) => {
                w.failures = 0;
                w.retry_at = None;
                self.with_state(|s| {
                    s.phase = Phase::Idle;
                    s.error = None;
                    s.disk_full = false;
                });
                if config.sync_thumbnails {
                    let should_yield = || {
                        self.aborted(generation) || self.kicked.load(Ordering::Acquire) || Instant::now() >= deadline
                    };
                    let synced = edited.sync_offline(&config, &mut api, || self.quiet_unless(&should_yield))
                        .and_then(|()| self.sync_thumbnails(&w.conn, &config, &mut api, thumbnails, cursor, should_yield));
                    if let Err(error) = synced {
                        eprintln!("Immage Accelerator thumbnail sync: {error}");
                    }
                }
            }
            Err(Fail::Aborted) => {
                self.with_state(|s| s.phase = Phase::Idle);
                self.kick();
            }
            Err(Fail::CatalogChanged) => {
                w.status_etag = None;
                w.last_status = None;
                self.kick();
            }
            Err(fail) => self.record_failure(w, fail),
        }
    }

    // waits while the user is busy with photos; false when it is time to stop
    fn quiet_unless(&self, should_yield: &impl Fn() -> bool) -> bool {
        while (self.quiet)() < QUIET && !should_yield() {
            std::thread::sleep(Duration::from_millis(50));
        }
        !should_yield()
    }

    // The catalog gets the next turn at TICK. Within a turn, only one JPEG
    // request is in flight and foreground photo work takes precedence.
    fn sync_thumbnails(
        &self,
        conn: &Connection,
        config: &Config,
        api: &mut Api,
        cache: &DiskCache,
        cursor: &mut String,
        should_yield: impl Fn() -> bool,
    ) -> Result<(), String> {
        use crate::morf_photo::{offline_thumbnail_name, offline_thumbnail_stamp, ThumbnailOutcome};

        let Some(scope) = config.offline_thumbnail_scope() else { return Ok(()) };
        let catalog = meta_get(conn, "catalog_id").map_err(|e| e.to_string())?.unwrap_or_default();
        // Make the cache directory available for its free-space check.
        std::fs::create_dir_all(cache.dir()).map_err(|e| e.to_string())?;
        while !should_yield() {
            let rows = thumbnail_rows(conn, cursor).map_err(|e| e.to_string())?;
            if rows.is_empty() {
                cursor.clear();
                break;
            }
            for (path, size, mtime, sidecar) in rows {
                if !self.quiet_unless(&should_yield) {
                    return Ok(());
                }
                let name = offline_thumbnail_name(&scope, &path);
                let stamp = offline_thumbnail_stamp(
                    &path,
                    &format!("{catalog}\0{size:?}\0{mtime:?}\0{sidecar:?}"),
                );
                let stamp: &[u8; 64] = stamp.as_bytes().try_into().expect("SHA-256 hex length");
                if !cache.prefix_matches(&name, stamp) {
                    match api.thumbnail_with_etag(&path, None) {
                        Some(ThumbnailOutcome::Ok { bytes, .. }) => {
                            if should_yield() {
                                return Ok(());
                            }
                            let mut stored = Vec::with_capacity(stamp.len() + bytes.len());
                            stored.extend_from_slice(stamp);
                            stored.extend_from_slice(&bytes);
                            cache.write(&name, &stored)?;
                        }
                        Some(ThumbnailOutcome::Unreachable) => return Ok(()),
                        _ => {}
                    }
                }
                *cursor = path;
            }
        }
        Ok(())
    }

    fn record_failure(&self, w: &mut Worker, fail: Fail) {
        let (message, disk_full) = match fail {
            Fail::Error { message, disk_full } => (message, disk_full),
            Fail::NoFeed => ("Immage Accelerator has no change feed".into(), false),
            Fail::Aborted | Fail::CatalogChanged => return,
        };
        w.failures = w.failures.saturating_add(1);
        let mut wait = BACKOFF_FIRST
            .saturating_mul(1u32 << w.failures.saturating_sub(1).min(10))
            .min(BACKOFF_MAX);
        if disk_full {
            wait = wait.max(BACKOFF_DISK_FULL);
        }
        w.retry_at = Some(Instant::now() + wait);
        eprintln!("Immage Accelerator local catalog: {message}");
        self.with_state(|s| {
            s.phase = Phase::Error;
            s.error = Some(message);
            s.disk_full = disk_full;
        });
    }

    // one pass: probe the server, then delta or snapshot
    fn sync(
        &self,
        w: &mut Worker,
        config: &Config,
        api: &mut Api,
        generation: u64,
    ) -> Result<(), Fail> {
        let origin = config.origin().map_err(Fail::message)?;
        if ensure_identity(&mut w.conn, &origin, &config.server_root())? {
            self.with_overrides(Overrides::clear);
        }
        self.load_summary(&w.conn);
        let status = self.probe(w, api)?;
        let delta = status.catalog_id.is_some()
            && status.high_water.is_some()
            && w.no_feed_until.is_none_or(|at| Instant::now() >= at);
        if delta {
            match self.sync_delta(w, api, config, &status, generation) {
                Err(Fail::NoFeed) => {
                    w.no_feed_until = Some(Instant::now() + NO_FEED_RETRY);
                }
                other => return other,
            }
        }
        self.sync_snapshot(w, api, config, &status, generation)
    }

    fn probe(&self, w: &mut Worker, api: &mut Api) -> Result<ServerStatus, Fail> {
        let etag = w
            .status_etag
            .clone()
            .filter(|_| w.last_status.is_some());
        match fetch(api, Route::Status, &[], etag.as_deref(), REQUEST_TIMEOUT, MAX_STATUS_BYTES)? {
            Fetched::NotModified => w
                .last_status
                .clone()
                .ok_or_else(|| Fail::message("Unexpected HTTP 304 from Immage Accelerator")),
            Fetched::NotFound => Err(Fail::message("Immage Accelerator index status unavailable")),
            Fetched::Body { bytes, etag } => {
                let status = parse_status(&bytes)?;
                w.status_etag = etag;
                w.last_status = Some(status.clone());
                Ok(status)
            }
        }
    }

    fn set_syncing(&self, done: u64, total: u64) {
        self.with_state(|s| {
            s.phase = Phase::Syncing;
            s.done = done;
            s.total = total;
        });
    }

    fn sync_delta(
        &self,
        w: &mut Worker,
        api: &mut Api,
        config: &Config,
        status: &ServerStatus,
        generation: u64,
    ) -> Result<(), Fail> {
        let (Some(catalog_id), Some(high_water)) = (status.catalog_id.as_deref(), status.high_water)
        else {
            return Err(Fail::NoFeed);
        };
        if meta_get(&w.conn, "catalog_id")?.as_deref() != Some(catalog_id) {
            let tx = w.conn.transaction()?;
            clear_tables(&tx)?;
            meta_set(&tx, "catalog_id", catalog_id)?;
            write_identity(&tx, config)?;
            tx.commit()?;
            self.bump_revision();
            self.with_overrides(Overrides::clear);
            self.load_summary(&w.conn);
        }
        let complete = meta_get(&w.conn, "complete")?.as_deref() == Some("1");
        if complete && meta_get(&w.conn, "high_water")?.and_then(|v| v.parse().ok()) == Some(high_water)
        {
            meta_set(&w.conn, "synced_at", &now_secs().to_string())?;
            self.load_summary(&w.conn);
            return Ok(());
        }
        let mut cursor = read_cursor(&w.conn)?;
        let root = config.server_root();
        self.set_syncing(cursor.0.max(0) as u64, high_water.max(0) as u64);
        loop {
            if !self.wait_quiet(generation) {
                return Err(Fail::Aborted);
            }
            let query = [
                ("after_seq", cursor.0.to_string()),
                ("after_id", cursor.1.to_string()),
                ("limit", CHANGES_LIMIT.to_string()),
            ];
            let bytes = match fetch(api, Route::Changes, &query, None, PAGE_TIMEOUT, MAX_PAGE_BYTES)? {
                Fetched::NotFound => return Err(Fail::NoFeed),
                Fetched::NotModified => {
                    let tx = w.conn.transaction()?;
                    finish(&tx, high_water)?;
                    tx.commit()?;
                    self.load_summary(&w.conn);
                    return Ok(());
                }
                Fetched::Body { bytes, .. } => bytes,
            };
            let reply: Changes = serde_json::from_slice(&bytes)
                .map_err(|_| Fail::message("Invalid Immage Accelerator change feed"))?;
            if reply.catalog_id != catalog_id {
                return Err(Fail::CatalogChanged);
            }
            let next = reply.next.map(|c| (c.seq, c.id));
            if next == Some(cursor) {
                return Err(Fail::message("Immage Accelerator change feed did not advance"));
            }
            let new_cursor = end_cursor(next, &reply.items, reply.high_water, cursor);
            let changed = self.apply_delta(
                &mut w.conn,
                &root,
                &reply.items,
                new_cursor,
                reply.high_water,
                next.is_none(),
                generation,
            )?;
            self.announce(config, &changed);
            cursor = new_cursor;
            self.set_syncing(cursor.0.max(0) as u64, reply.high_water.max(0) as u64);
            self.load_summary(&w.conn);
            if next.is_none() {
                return Ok(());
            }
        }
    }

    // Returns the directories where a photo looks different to readers: our own
    // writes come back from the server too, and re-reading the open folder for
    // them would follow every saved edit.
    //
    // One page in one write transaction: whole-file replace of versions and
    // keywords, tombstones remove rows, the cursor is committed with the page.
    // The generation is checked again just before COMMIT.
    #[allow(clippy::too_many_arguments)]
    fn apply_delta(
        &self,
        conn: &mut Connection,
        root: &str,
        items: &[ChangeItem],
        cursor: (i64, i64),
        high_water: i64,
        complete: bool,
        generation: u64,
    ) -> Result<BTreeSet<String>, Fail> {
        // a copy, so no lock is held across the page's SQLite work
        let ours = self.snapshot();
        let now = Instant::now();
        let tx = conn.transaction()?;
        let mut changed = BTreeSet::new();
        for item in items {
            let dir = server_dir(&item.path);
            // one changed photo is enough to report its directory
            let before = if changed.contains(&dir) { None } else { Some(shown_photo(&tx, &ours, &item.path)?) };
            if item.state == "present" && under_root(root, &item.path) {
                upsert_file(&tx, item.id, &item.path, &item.fields, &item.versions, item.seq, 0)?;
            } else {
                tx.prepare_cached("DELETE FROM photos WHERE id = ?1")?
                    .execute(params![item.id])?;
            }
            if let Some((row, sidecar)) = before {
                // what readers see once this page has retired our changes
                // (expire_for): one the server answers with another value, more
                // than NEWER_AFTER on, gives way to it
                let mut left = ours.restrict(&[&item.path]);
                left.expire_path(&item.path, read_photo(&tx, &item.path)?.as_ref(), now);
                let (row_now, sidecar_now) = shown_photo(&tx, &left, &item.path)?;
                // a sidecar Immage did not write holds an edit from elsewhere,
                // which no field of the row tells
                if row != row_now || (sidecar != sidecar_now && !ours.wrote(&item.path, now)) {
                    changed.insert(dir);
                }
            }
        }
        meta_set(&tx, "cursor_seq", &cursor.0.to_string())?;
        meta_set(&tx, "cursor_id", &cursor.1.to_string())?;
        // high_water is written only by `finish`: it says the rows have caught
        // up with the server. Written per page, an interrupted catch-up would
        // look current and the next cycle would skip the remaining pages.
        if complete {
            finish(&tx, high_water)?;
        }
        if self.aborted(generation) {
            return Err(Fail::Aborted);
        }
        tx.commit()?;
        self.bump_revision();
        // the page is committed: what the server now says can retire our changes
        let paths: Vec<&str> = items.iter().map(|i| i.path.as_str()).collect();
        self.expire_for(conn, &paths, Instant::now());
        Ok(changed)
    }

    // Servers without /library/changes: page the whole recursive listing,
    // stamp each row with the run's generation and sweep unstamped rows only
    // after an uninterrupted run. An interrupted run leaves extra rows, never
    // missing ones, and `complete` stays as it was.
    fn sync_snapshot(
        &self,
        w: &mut Worker,
        api: &mut Api,
        config: &Config,
        status: &ServerStatus,
        generation: u64,
    ) -> Result<(), Fail> {
        let stored_id = meta_get(&w.conn, "catalog_id")?;
        if stored_id.as_deref() != Some("snapshot") {
            let tx = w.conn.transaction()?;
            clear_tables(&tx)?;
            meta_set(&tx, "catalog_id", "snapshot")?;
            write_identity(&tx, config)?;
            tx.commit()?;
            self.bump_revision();
            self.with_overrides(Overrides::clear);
            self.load_summary(&w.conn);
        }
        let complete = meta_get(&w.conn, "complete")?.as_deref() == Some("1");
        let stored_revision = meta_get(&w.conn, "snapshot_revision")?;
        if complete && status.revision.is_some() && stored_revision == status.revision {
            meta_set(&w.conn, "synced_at", &now_secs().to_string())?;
            self.load_summary(&w.conn);
            return Ok(());
        }
        if w.last_snapshot.is_some_and(|at| at.elapsed() < SNAPSHOT_MIN_INTERVAL) {
            return Ok(());
        }
        w.last_snapshot = Some(Instant::now());
        let run: i64 = meta_get(&w.conn, "gen")?
            .and_then(|v| v.parse().ok())
            .unwrap_or(0)
            + 1;
        meta_set(&w.conn, "gen", &run.to_string())?;
        let root = config.server_root();
        let folder = (!root.is_empty()).then_some(root.as_str());
        let mut seen = 0usize;
        let mut revision: Option<String> = None;
        let mut total: Option<usize> = None;
        let mut cursor: Option<String> = None;
        self.set_syncing(0, 0);
        for page in 1..=1_000_000usize {
            if !self.wait_quiet(generation) {
                return Err(Fail::Aborted);
            }
            let (items, page_total, has_more, next_cursor, page_revision) = match &cursor {
                Some(cursor) => {
                    let (reply, rev) = api
                        .cursor_page(folder, true, cursor, PAGE_SIZE, PAGE_TIMEOUT)
                        .map_err(Fail::message)?;
                    (reply.items, None, reply.has_more, reply.next_cursor, rev)
                }
                None => match api
                    .page(folder, true, None, page, PAGE_SIZE, PAGE_TIMEOUT)
                    .map_err(Fail::message)?
                {
                    PageOutcome::Ok { page: reply, revision, .. } => {
                        (reply.items, reply.total, reply.has_more, reply.next_cursor, revision)
                    }
                    PageOutcome::NotModified => {
                        return Err(Fail::message("Unexpected HTTP 304 on catalog page"))
                    }
                },
            };
            if page == 1 {
                revision = page_revision.clone();
                total = page_total;
            } else if page_revision != revision {
                return Err(Fail::message("Immage Accelerator catalog changed during the sync"));
            }
            let count = items.len();
            let tx = w.conn.transaction()?;
            for item in &items {
                let Some(id) = item.exif.get("id").and_then(Value::as_i64) else {
                    return Err(Fail::message("Immage Accelerator listing has no file ids"));
                };
                if under_root(&root, &item.path) {
                    upsert_file(&tx, id, &item.path, &item.exif, &item.versions, 0, run)?;
                }
            }
            if self.aborted(generation) {
                return Err(Fail::Aborted);
            }
            tx.commit()?;
            self.bump_revision();
            seen += count;
            self.set_syncing(seen as u64, total.unwrap_or(0) as u64);
            self.load_summary(&w.conn);
            let finished = match total {
                Some(total) => seen >= total,
                None => has_more != Some(true),
            };
            if finished {
                if total.is_some_and(|total| seen != total) {
                    return Err(Fail::message("Immage Accelerator listing changed during pagination"));
                }
                break;
            }
            if count == 0 {
                return Err(Fail::message("Immage Accelerator listing ended early"));
            }
            if total.is_none() {
                cursor = Some(
                    next_cursor.ok_or_else(|| Fail::message("Invalid Immage Accelerator pagination"))?,
                );
            }
        }
        let tx = w.conn.transaction()?;
        tx.execute("DELETE FROM photos WHERE gen != ?1", params![run])?;
        if let Some(revision) = &revision {
            meta_set(&tx, "snapshot_revision", revision)?;
        } else {
            tx.execute("DELETE FROM mirror_meta WHERE key = 'snapshot_revision'", [])?;
        }
        finish(&tx, 0)?;
        if self.aborted(generation) {
            return Err(Fail::Aborted);
        }
        tx.commit()?;
        self.bump_revision();
        // a whole listing is in: every change of ours can be checked against it
        let paths: Vec<String> = self.with_overrides(|o| o.paths().into_iter().map(str::to_owned).collect());
        let paths: Vec<&str> = paths.iter().map(String::as_str).collect();
        self.expire_for(&w.conn, &paths, Instant::now());
        self.load_summary(&w.conn);
        Ok(())
    }
}

#[derive(Deserialize)]
struct Cursor {
    seq: i64,
    id: i64,
}

#[derive(Deserialize)]
struct Changes {
    catalog_id: String,
    high_water: i64,
    #[serde(default)]
    next: Option<Cursor>,
    items: Vec<ChangeItem>,
}

#[derive(Deserialize)]
struct ChangeItem {
    id: i64,
    seq: i64,
    state: String,
    path: String,
    #[serde(default)]
    versions: Vec<Version>,
    #[serde(flatten)]
    fields: Map<String, Value>,
}

enum Route {
    Status,
    Changes,
}

enum Fetched {
    NotModified,
    NotFound,
    Body { bytes: Vec<u8>, etag: Option<String> },
}

fn fetch(
    api: &mut Api,
    route: Route,
    query: &[(&str, String)],
    if_none_match: Option<&str>,
    timeout: Duration,
    limit: u64,
) -> Result<Fetched, Fail> {
    let mut url = api.endpoint.clone();
    {
        let mut segments = url
            .path_segments_mut()
            .map_err(|_| Fail::message("Invalid Immage Accelerator endpoint"))?;
        match route {
            Route::Status => {
                segments.pop().extend(["index", "status"]);
            }
            Route::Changes => {
                segments.push("changes");
            }
        }
    }
    if !query.is_empty() {
        let mut pairs = url.query_pairs_mut();
        for (key, value) in query {
            pairs.append_pair(key, value);
        }
    }
    encode_plus_query(&mut url);
    let response = api
        .send_authed(|api| {
            let mut request = api
                .client
                .get(url.clone())
                .header(AUTHORIZATION, api.auth.clone())
                .header(ACCEPT_ENCODING, "gzip")
                .timeout(timeout);
            if let Some(etag) = if_none_match {
                if let Ok(value) = reqwest::header::HeaderValue::from_str(etag) {
                    request = request.header(IF_NONE_MATCH, value);
                }
            }
            request
        })
        .map_err(|error| {
            Fail::message(if error.is_timeout() {
                "Immage Accelerator request timed out"
            } else {
                "Immage Accelerator request failed"
            })
        })?;
    match response.status() {
        StatusCode::NOT_MODIFIED => return Ok(Fetched::NotModified),
        StatusCode::NOT_FOUND => return Ok(Fetched::NotFound),
        status if !status.is_success() => {
            return Err(Fail::message(format!("Immage Accelerator returned HTTP {}", status.as_u16())))
        }
        _ => {}
    }
    let etag = header_str(response.headers(), ETAG);
    let bytes = read_response_body(response, limit).map_err(Fail::message)?;
    Ok(Fetched::Body { bytes, etag })
}

// Where the next run starts. A page with `next` continues there. The last page
// (`next` null) ends at the feed's high_water with the largest id, so a later
// row (seq above high_water) is fetched and nothing is fetched twice; the last
// item's (seq, id) counts if it is larger.
fn end_cursor(
    next: Option<(i64, i64)>,
    items: &[ChangeItem],
    high_water: i64,
    cursor: (i64, i64),
) -> (i64, i64) {
    if let Some(next) = next {
        return next;
    }
    let last = items.last().map_or(cursor, |item| (item.seq, item.id));
    (high_water, i64::MAX).max(last).max(cursor)
}

fn under_root(root: &str, path: &str) -> bool {
    path.strip_prefix(root).is_some_and(|rest| rest.starts_with('/'))
}

fn text(fields: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| match fields.get(*key) {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    })
}

fn real(fields: &Map<String, Value>, key: &str) -> Option<f64> {
    fields.get(key).and_then(Value::as_f64)
}

fn int(fields: &Map<String, Value>, key: &str) -> Option<i64> {
    fields.get(key).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
}

// Replaces one photo: another row with the same path under a different id is
// removed first, the row upserted, and its versions and keywords rewritten
// whole.
fn upsert_file(
    tx: &Transaction,
    id: i64,
    path: &str,
    fields: &Map<String, Value>,
    versions: &[Version],
    seq: i64,
    generation: i64,
) -> Result<(), Fail> {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    let filename = text(fields, &["filename"]).unwrap_or_else(|| name.to_owned());
    let taken = text(fields, &["exif_taken_at", "taken_at"])
        .or_else(|| versions.iter().find_map(|v| v.taken_at.clone()));
    tx.prepare_cached("DELETE FROM photos WHERE server_path = ?1 AND id != ?2")?
        .execute(params![path, id])?;
    let (make, model) = crate::camera_names::make_model(
        &text(fields, &["make"]).unwrap_or_default(),
        &text(fields, &["camera_model", "model"]).unwrap_or_default(),
    );
    let lens = crate::camera_names::lens(&text(fields, &["lens"]).unwrap_or_default());
    let serial = text(fields, &["body_serial"]).unwrap_or_default();
    let number = |key: &str| real(fields, key).unwrap_or(0.0);
    let keys = [
        sf::ext_name(&filename),
        sf::kind(&filename).to_owned(),
        sf::camera_key(&make, &model),
        sf::body_key(&make, &model, &serial),
        sf::iso_key(number("iso")),
        sf::aperture_key(number("aperture")),
        sf::focal_key(number("focal_length")),
        sf::shutter_key(number("shutter_speed_s")),
    ];
    tx.prepare_cached(
        "INSERT INTO photos (id, server_path, dir, filename, extension, kind, size, mtime,
             sidecar_fp, make, model, lens, body_key, body_serial, camera_label, iso_label,
             aperture_label, focal_label, shutter_label, exif_taken_at, iso, aperture, focal,
             shutter_s, exp_bias, seq, gen, f_ext, f_kind, f_raw, f_camera, f_body, f_iso,
             f_aperture, f_focal, f_shutter, f_photo, nver, original_width, original_height, focal35,
             exposure_program, metering_mode, sensor_width, sensor_height)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
             ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33,
             ?34, ?35, ?36, ?37, ?38, ?39, ?40, ?41, ?42, ?43, ?44, ?45)
         ON CONFLICT(id) DO UPDATE SET
             server_path = excluded.server_path, dir = excluded.dir,
             filename = excluded.filename, extension = excluded.extension,
             kind = excluded.kind, size = excluded.size, mtime = excluded.mtime,
             sidecar_fp = excluded.sidecar_fp, make = excluded.make, model = excluded.model,
             lens = excluded.lens, body_key = excluded.body_key,
             body_serial = excluded.body_serial, camera_label = excluded.camera_label,
             iso_label = excluded.iso_label, aperture_label = excluded.aperture_label,
             focal_label = excluded.focal_label, shutter_label = excluded.shutter_label,
             exif_taken_at = excluded.exif_taken_at, iso = excluded.iso,
             aperture = excluded.aperture, focal = excluded.focal,
             shutter_s = excluded.shutter_s, exp_bias = excluded.exp_bias,
             seq = excluded.seq, gen = excluded.gen, f_ext = excluded.f_ext,
             f_kind = excluded.f_kind, f_raw = excluded.f_raw, f_camera = excluded.f_camera,
             f_body = excluded.f_body, f_iso = excluded.f_iso,
             f_aperture = excluded.f_aperture, f_focal = excluded.f_focal,
             f_shutter = excluded.f_shutter, f_photo = excluded.f_photo,
             nver = excluded.nver, original_width = excluded.original_width,
             original_height = excluded.original_height, focal35 = excluded.focal35,
             exposure_program = excluded.exposure_program, metering_mode = excluded.metering_mode,
             sensor_width = excluded.sensor_width, sensor_height = excluded.sensor_height",
    )?
    .execute(params![
        id,
        path,
        dir,
        filename,
        text(fields, &["file_ext", "extension"]),
        text(fields, &["kind"]),
        int(fields, "size"),
        int(fields, "mtime"),
        text(fields, &["sidecars", "sidecar_fp"]),
        make,
        model,
        lens,
        text(fields, &["body_key"]),
        text(fields, &["body_serial"]),
        text(fields, &["camera", "camera_label"]),
        text(fields, &["iso_label"]),
        text(fields, &["aperture_label"]),
        text(fields, &["focal_label"]),
        text(fields, &["shutter_label"]),
        taken,
        real(fields, "iso"),
        real(fields, "aperture"),
        real(fields, "focal_length"),
        real(fields, "shutter_speed_s"),
        real(fields, "exposure_compensation"),
        seq,
        generation,
        keys[0],
        keys[1],
        sf::is_raw_file(&filename),
        keys[2],
        keys[3],
        keys[4],
        keys[5],
        keys[6],
        keys[7],
        crate::library_cmds::library_candidate(Path::new(&filename)),
        versions.len() as i64,
        ExifFields::dimension(fields, "original_width"),
        ExifFields::dimension(fields, "original_height"),
        real(fields, "focal_length_35mm"),
        text(fields, &["exposure_program"]),
        text(fields, &["metering_mode"]),
        ExifFields::dimension(fields, "sensor_width"),
        ExifFields::dimension(fields, "sensor_height"),
    ])?;
    tx.prepare_cached("DELETE FROM versions WHERE photo_id = ?1")?
        .execute(params![id])?;
    tx.prepare_cached("DELETE FROM keywords WHERE photo_id = ?1")?
        .execute(params![id])?;
    let mut insert_version = tx.prepare_cached(
        "INSERT OR REPLACE INTO versions (photo_id, version, copy, rating, rejected, labels,
             edited, taken_at, day, latitude, longitude,
             title, description, creator, publisher, rights, notes, version_name)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
    )?;
    let mut insert_keyword = tx.prepare_cached(
        "INSERT OR IGNORE INTO keywords (photo_id, version, keyword) VALUES (?1, ?2, ?3)",
    )?;
    let video_file_day = (keys[1] == "VIDEO").then(|| {
        int(fields, "mtime").filter(|mtime| *mtime > 0)
            .and_then(|mtime| chrono::DateTime::from_timestamp(mtime, 0))
            .map(|mtime| mtime.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string())
    }).flatten();
    for version in versions {
        insert_version.execute(params![
            id,
            version.version,
            version.copy,
            version.rating.min(5),
            version.rejected,
            version.labels & 31,
            version.edited.unwrap_or(false),
            version.taken_at,
            version.taken_at.as_deref().and_then(sf::capture_day).or_else(|| video_file_day.clone()),
            version.latitude,
            version.longitude,
            version.text.title,
            version.text.description,
            version.text.creator,
            version.text.publisher,
            version.text.rights,
            version.text.notes,
            version.text.version_name,
        ])?;
        for keyword in &version.keywords {
            insert_keyword.execute(params![id, version.version, keyword])?;
        }
    }
    Ok(())
}

fn finish(tx: &Connection, high_water: i64) -> Result<(), rusqlite::Error> {
    meta_set(tx, "complete", "1")?;
    meta_set(tx, "synced_at", &now_secs().to_string())?;
    if high_water != 0 {
        meta_set(tx, "high_water", &high_water.to_string())?;
    }
    Ok(())
}

fn read_cursor(conn: &Connection) -> Result<(i64, i64), rusqlite::Error> {
    let get = |key| {
        meta_get(conn, key).map(|v| v.and_then(|v| v.parse().ok()).unwrap_or(0))
    };
    Ok((get("cursor_seq")?, get("cursor_id")?))
}

fn meta_get(conn: &Connection, key: &str) -> Result<Option<String>, rusqlite::Error> {
    conn.query_row("SELECT value FROM mirror_meta WHERE key = ?1", params![key], |r| r.get(0))
        .optional()
}

fn meta_set(conn: &Connection, key: &str, value: &str) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO mirror_meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

fn count_photos(conn: &Connection) -> Result<u64, rusqlite::Error> {
    conn.query_row("SELECT COUNT(*) FROM photos", [], |r| r.get::<_, i64>(0))
        .map(|n| n.max(0) as u64)
}

fn clear_tables(tx: &Connection) -> Result<(), rusqlite::Error> {
    tx.execute_batch(
        "DELETE FROM keywords; DELETE FROM versions; DELETE FROM photos; DELETE FROM mirror_meta;",
    )
}

fn write_identity(tx: &Connection, config: &Config) -> Result<(), Fail> {
    meta_set(tx, "origin", &config.origin().map_err(Fail::message)?)?;
    meta_set(tx, "server_root", &config.server_root())?;
    Ok(())
}

// the mirror belongs to one server and one server folder; the local mount is
// not part of it, as paths are stored the server's way
// true when the tables were cleared because the identity changed
fn ensure_identity(conn: &mut Connection, origin: &str, root: &str) -> Result<bool, Fail> {
    let tx = conn.transaction()?;
    let changed = meta_get(&tx, "origin")?.as_deref() != Some(origin)
        || meta_get(&tx, "server_root")?.as_deref() != Some(root);
    if changed {
        clear_tables(&tx)?;
        meta_set(&tx, "origin", origin)?;
        meta_set(&tx, "server_root", root)?;
    }
    tx.commit()?;
    Ok(changed)
}

fn clear_all(conn: &mut Connection) -> Result<(), Fail> {
    let tx = conn.transaction()?;
    clear_tables(&tx)?;
    tx.commit()?;
    Ok(())
}

fn take_writer_lock(path: &Path) -> Option<File> {
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .ok()?;
    file.try_lock().ok()?;
    Some(file)
}

pub(crate) fn open_conn(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    conn.pragma_update(None, "foreign_keys", "ON").map_err(|e| e.to_string())?;
    conn.pragma_update(None, "journal_mode", "WAL").map_err(|e| e.to_string())?;
    // disposable: a power loss may cost the last pages, never the file
    conn.pragma_update(None, "synchronous", "NORMAL").map_err(|e| e.to_string())?;
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if version != USER_VERSION {
        reset_schema(&conn).map_err(|e| e.to_string())?;
    }
    Ok(conn)
}

// a version mismatch empties the mirror; the next sync fills it again
fn reset_schema(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(&format!(
        "BEGIN;
         DROP TABLE IF EXISTS keywords;
         DROP TABLE IF EXISTS versions;
         DROP TABLE IF EXISTS photos;
         DROP TABLE IF EXISTS mirror_meta;
         {SCHEMA}
         PRAGMA user_version = {USER_VERSION};
         COMMIT;"
    ))
}

// A damaged file is kept aside for inspection, as CatalogIndex::open does. No
// in-memory fallback: without a usable file Immage runs without a mirror.
fn open_or_quarantine(path: &Path) -> Option<Connection> {
    let first = match open_conn(path) {
        Ok(conn) => return Some(conn),
        Err(first) => first,
    };
    let lower = first.to_ascii_lowercase();
    let corrupt = [
        "file is not a database",
        "database disk image is malformed",
        "malformed database schema",
        "unsupported file format",
    ]
    .iter()
    .any(|pattern| lower.contains(pattern));
    if corrupt && path.exists() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let backup = path.with_file_name(format!("{name}.unusable-{suffix}"));
        if std::fs::rename(path, &backup).is_ok() {
            for ext in ["-wal", "-shm"] {
                let side = path.with_file_name(format!("{name}{ext}"));
                if side.exists() {
                    let _ = std::fs::rename(
                        &side,
                        path.with_file_name(format!("{name}.unusable-{suffix}{ext}")),
                    );
                }
            }
        }
    }
    match open_conn(path) {
        Ok(conn) => {
            eprintln!("Immage Accelerator local catalog reset after startup error ({first})");
            Some(conn)
        }
        Err(second) => {
            eprintln!("Immage Accelerator local catalog unavailable ({first}; {second})");
            None
        }
    }
}

fn parse_status(bytes: &[u8]) -> Result<ServerStatus, Fail> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| Fail::message("Invalid Immage Accelerator index status"))?;
    let text = |key: &str| {
        value
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    };
    Ok(ServerStatus {
        catalog_id: text("catalog_id"),
        high_water: value.get("high_water").and_then(Value::as_i64),
        revision: text("catalog_revision"),
    })
}

// the local directory of a server directory (the mapped root itself included)
fn local_dir(config: &Config, server_dir: &str) -> Option<PathBuf> {
    if server_dir == config.server_root() {
        return Some(PathBuf::from(config.local_path.trim()));
    }
    config.local_file(server_dir).ok()
}

// The local directories a page changed, at most `cap`; `true` when there were
// more, which tells the page to treat every open folder as changed.
fn local_dirs(config: &Config, server_dirs: &BTreeSet<String>, cap: usize) -> (Vec<String>, bool) {
    let dirs: BTreeSet<String> = server_dirs
        .iter()
        .filter_map(|dir| local_dir(config, dir))
        .map(|dir| dir.to_string_lossy().into_owned())
        .collect();
    let all = dirs.len() > cap;
    (dirs.into_iter().take(cap).collect(), all)
}

// A complete mirror of `items` (feed items as JSON) in `dir` for the config, for
// tests of the readers in other files.
#[cfg(test)]
pub(crate) fn test_fill(dir: &Path, config: &Config, items: Vec<Value>) {
    let mut conn = open_conn(&dir.join(FILE)).unwrap();
    let tx = conn.transaction().unwrap();
    for value in items {
        let item: ChangeItem = serde_json::from_value(value).unwrap();
        upsert_file(&tx, item.id, &item.path, &item.fields, &item.versions, item.seq, 0).unwrap();
    }
    write_identity(&tx, config).unwrap();
    meta_set(&tx, "catalog_id", "cat-1").unwrap();
    meta_set(&tx, "high_water", "10").unwrap();
    finish(&tx, 10).unwrap();
    tx.commit().unwrap();
}

// ---- local overrides ----

// The server path of a local file under the mapped folder, None for any other.
// A test has no network mount to ask about, so it asks for the mapping alone.
fn server_path(config: &Config, path: &Path) -> Option<String> {
    #[cfg(not(test))]
    let covered = config.covers_local_copy(path);
    #[cfg(test)]
    let covered = config.enabled && path.starts_with(config.local_path.trim());
    covered.then(|| config.server_folder(path).ok()).flatten()
}

fn server_dir(path: &str) -> String {
    path.rsplit_once('/').map_or("", |(dir, _)| dir).to_owned()
}

// One photo's row as the server has it, for a path; None when it has none.
pub(crate) fn read_photo(conn: &Connection, path: &str) -> Result<Option<PhotoRow>, rusqlite::Error> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT {ROW_COLUMNS} FROM photos p JOIN versions v ON v.photo_id = p.id
         WHERE p.server_path = ?1 ORDER BY v.version"
    ))?;
    let rows = statement.query_map(params![path], row_from)?.collect::<Result<Vec<_>, _>>()?;
    drop(statement);
    let Some(id) = rows.first().map(|r| r.id) else { return Ok(None) };
    let mut keywords = keywords_of(conn, &[id])?;
    let exif = rows[0].exif.clone();
    let versions = rows
        .into_iter()
        .map(|mut row| {
            row.version.keywords = keywords.remove(&(id, row.version.version)).unwrap_or_default();
            row.version
        })
        .collect();
    Ok(Some(PhotoRow { exif, versions }))
}

// The photo at a path as readers see it, with our changes laid over, and its
// sidecar fingerprint.
fn shown_photo(
    conn: &Connection, ours: &Overrides, path: &str,
) -> Result<(Option<PhotoRow>, Option<String>), rusqlite::Error> {
    let sidecar = conn
        .prepare_cached("SELECT sidecar_fp FROM photos WHERE server_path = ?1")?
        .query_row(params![path], |r| r.get(0))
        .optional()?
        .flatten();
    let mut row = ours.effective(path, read_photo(conn, path)?);
    for version in row.iter_mut().flat_map(|r| &mut r.versions) {
        version.keywords.sort_unstable();
    }
    Ok((row, sidecar))
}

impl Mirror {
    /// A copy of every override, for a reader to lay over its rows. Constant
    /// time apart from the copy; takes `overrides` alone.
    pub(crate) fn snapshot(&self) -> Overrides {
        self.with_overrides(|o| o.clone())
    }

    pub(crate) fn note_fields(&self, server_path: &str, version: u32, patch: FieldOverride) {
        self.with_overrides(|o| o.note_fields(server_path, version, patch, Instant::now()));
    }

    pub(crate) fn note_gone(&self, server_path: &str) {
        self.with_overrides(|o| o.note_gone(server_path, Instant::now()));
    }

    pub(crate) fn note_added(&self, server_path: &str, row: PhotoRow) {
        self.with_overrides(|o| o.note_added(server_path, row, Instant::now()));
    }

    pub(crate) fn note_version_removed(&self, server_path: &str, version: u32) {
        self.with_overrides(|o| o.note_version_removed(server_path, version, Instant::now()));
    }

    pub(crate) fn note_version_added(&self, server_path: &str, version: crate::morf_photo::VersionFields) {
        self.with_overrides(|o| o.note_version_added(server_path, version, Instant::now()));
    }

    // The photo at a server path as the mirror shows it now, for the row a moved
    // or copied photo takes with it. A read of the local file; never the share.
    fn source_photo(&self, config: &Config, server_path: &str) -> Option<PhotoRow> {
        let mut conn = open_reader(&self.runtime)?;
        let tx = conn.transaction().ok()?;
        read_identity(&tx, config)?;
        let base = read_photo(&tx, server_path).ok()?;
        drop(tx);
        self.with_overrides(|o| o.restrict(&[server_path])).effective(server_path, base)
    }

    // Tells the open folders the photos in these server directories changed.
    // No lock is held: the callers have released `overrides`.
    fn announce_paths(&self, config: &Config, paths: &[&str]) {
        let dirs: BTreeSet<String> = paths.iter().map(|p| server_dir(p)).collect();
        self.announce(config, &dirs);
    }

    // ---- the callers' side: local paths, after their file work succeeded ----

    /// A sidecar's fields changed on one version of the photo at `path`. The
    /// page made the change and shows it already, as in a folder outside the
    /// mapping, so no event: it would re-read the open folder after every save.
    pub(crate) fn fields_changed(&self, config: &Config, path: &Path, version: u32, patch: FieldOverride) {
        let Some(server) = server_path(config, path) else { return };
        self.note_fields(&server, version, patch);
    }

    /// The photo at `path` was deleted or trashed, with every version.
    pub(crate) fn file_gone(&self, config: &Config, path: &Path) {
        let Some(server) = server_path(config, path) else { return };
        self.note_gone(&server);
        self.announce_paths(config, &[&server]);
    }

    /// A photo went from `from` to `to`: moved (`moved`; also a rename) or copied.
    /// The new place takes the old one's mirror row; a source outside the
    /// mapped folder, or unknown to the mirror, leaves the server to index it.
    pub(crate) fn file_placed(&self, config: &Config, from: &Path, to: &Path, moved: bool) {
        let (from, to) = (server_path(config, from), server_path(config, to));
        let row = from.as_deref().and_then(|from| self.source_photo(config, from));
        let mut touched: Vec<&str> = Vec::new();
        if let (true, Some(from)) = (moved, from.as_deref()) {
            self.note_gone(from);
            touched.push(from);
        }
        if let (Some(to), Some(row)) = (to.as_deref(), row) {
            self.note_added(to, row);
            touched.push(to);
        }
        self.announce_paths(config, &touched);
    }

    /// A virtual copy of the photo at `path` was removed.
    pub(crate) fn copy_removed(&self, config: &Config, path: &Path, version: u32) {
        let Some(server) = server_path(config, path) else { return };
        self.note_version_removed(&server, version);
        self.announce_paths(config, &[&server]);
    }

    /// A virtual copy was made; `image` is the engine's account of it.
    pub(crate) fn copy_created(&self, config: &Config, image: &LibraryImage) {
        let Some(server) = server_path(config, Path::new(&image.path)) else { return };
        self.note_version_added(&server, crate::mirror_overrides::version_from_image(image));
        self.announce_paths(config, &[&server]);
    }

    // After a committed page: for each path that has an override, the server's
    // row as committed, then the override's expiry rules. The rows are read
    // with no lock held.
    fn expire_for(&self, conn: &Connection, paths: &[&str], now: Instant) {
        let touched: Vec<String> = self.with_overrides(|o| {
            paths.iter().filter(|p| o.touches(p)).map(|p| (*p).to_owned()).collect()
        });
        if touched.is_empty() {
            return;
        }
        let rows: Vec<(String, Option<PhotoRow>)> = touched
            .into_iter()
            .filter_map(|path| read_photo(conn, &path).ok().map(|row| (path, row)))
            .collect();
        self.with_overrides(|o| {
            for (path, row) in &rows {
                o.expire_path(path, row.as_ref(), now);
            }
        });
    }
}

// ---- readers ----

// what a folder read needs to know about a listing to compare it with the
// server: the catalog it came from, how far the copy had caught up, and
// whether a full sync had finished
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Stamp {
    pub(crate) catalog_id: String,
    pub(crate) high_water: Option<i64>,
    pub(crate) complete: bool,
}

pub(crate) struct MirrorListing {
    pub(crate) images: Vec<LibraryImage>,
    pub(crate) catalog_id: String,
    pub(crate) high_water: Option<i64>,
    pub(crate) complete: bool,
    // seconds since the epoch of the last time the copy was checked current
    pub(crate) synced_at: Option<i64>,
}

impl MirrorListing {
    pub(crate) fn stamp(&self) -> Stamp {
        Stamp {
            catalog_id: self.catalog_id.clone(),
            high_water: self.high_water,
            complete: self.complete,
        }
    }
}

// a read-only connection of its own; None when there is no mirror file yet
pub(crate) fn open_reader(runtime: &Path) -> Option<Connection> {
    let path = runtime.join(FILE);
    if !path.exists() {
        return None;
    }
    let conn = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    conn.busy_timeout(Duration::from_secs(2)).ok()?;
    conn.pragma_update(None, "query_only", "ON").ok()?;
    conn.create_scalar_function(
        "find_text_contains",
        2,
        rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,
        |context| {
            let text: Option<String> = context.get(0)?;
            let lowered_query: String = context.get(1)?;
            Ok(text.is_some_and(|text| text.to_lowercase().contains(&lowered_query)))
        },
    ).ok()?;
    conn.create_scalar_function(
        "find_text_blank",
        1,
        rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,
        |context| {
            let text: Option<String> = context.get(0)?;
            Ok(text.as_deref().is_some_and(sf::descriptive_text_blank))
        },
    ).ok()?;
    conn.create_scalar_function(
        "find_megapixels",
        2,
        rusqlite::functions::FunctionFlags::SQLITE_DETERMINISTIC,
        |context| {
            let width = u64::from(context.get::<u32>(0)?);
            let height = u64::from(context.get::<u32>(1)?);
            Ok((width * height) as f64 / 1_000_000.0)
        },
    ).ok()?;
    Some(conn)
}

pub(crate) struct Identity {
    pub(crate) catalog_id: String,
    pub(crate) high_water: Option<i64>,
    pub(crate) complete: bool,
    pub(crate) synced_at: Option<i64>,
}

// Read inside the same read transaction as the rows, so a reset between the two
// cannot pair one catalog's identity with another's rows. None unless the copy
// belongs to the server and folder the Accelerator is set to now.
pub(crate) fn read_identity(conn: &Connection, config: &Config) -> Option<Identity> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).ok()?;
    if version != USER_VERSION {
        return None;
    }
    if meta_get(conn, "origin").ok()??.as_str() != config.origin().ok()?
        || meta_get(conn, "server_root").ok()??.as_str() != config.server_root()
    {
        return None;
    }
    let number = |key: &str| meta_get(conn, key).ok().flatten().and_then(|v| v.parse::<i64>().ok());
    Some(Identity {
        catalog_id: meta_get(conn, "catalog_id").ok()??,
        high_water: number("high_water"),
        complete: meta_get(conn, "complete").ok().flatten().as_deref() == Some("1"),
        synced_at: number("synced_at"),
    })
}

// The edited photos and the virtual copies, the last changed first: server path,
// version and the photo's number in the catalog's changes. Read from the local
// copy alone; None when there is no copy of this server and folder.
pub(crate) fn edited_versions(runtime: &Path, config: &Config) -> Option<Vec<(String, i64, i64)>> {
    let mut conn = open_reader(runtime)?;
    let tx = conn.transaction().ok()?;
    read_identity(&tx, config)?;
    let mut st = tx.prepare(
        "SELECT p.server_path, v.version, p.seq FROM versions v JOIN photos p ON p.id = v.photo_id
         WHERE p.f_photo = 1 AND (v.edited <> 0 OR v.version > 0) ORDER BY p.seq DESC, p.server_path, v.version",
    ).ok()?;
    let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).ok()?;
    rows.collect::<rusqlite::Result<_>>().ok()
}

// The Catalog's view of the Accelerator's folder: how many photos each server
// folder under the configured one holds directly, as (folder under it, '/'
// separated, "" for itself; count), and a stamp that changes whenever the copy
// does. Read from the local copy alone, so it answers with the server and the
// share away. None when there is no copy of this server and folder.
pub(crate) fn folder_counts(runtime: &Path, config: &Config) -> Option<(u64, Vec<(String, u32)>)> {
    let base = config.server_root();
    let mut conn = open_reader(runtime)?;
    let tx = conn.transaction().ok()?;
    let identity = read_identity(&tx, config)?;
    let (predicate, bound) = scope(&base, true);
    let sql = format!("SELECT p.dir, COUNT(*) FROM photos p WHERE {predicate} GROUP BY p.dir");
    let mut st = tx.prepare(&sql).ok()?;
    let rows = st
        .query_map(params_from_iter(bound.iter()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .ok()?
        .filter_map(Result::ok)
        .map(|(dir, n)| {
            let rel = dir.strip_prefix(base.as_str()).unwrap_or("").trim_start_matches('/').to_owned();
            (rel, n.clamp(0, u32::MAX as i64) as u32)
        })
        .collect::<Vec<_>>();
    let total: u64 = rows.iter().map(|(_, n)| *n as u64).sum();
    let stamp = (identity.high_water.unwrap_or(0) as u64).wrapping_mul(1_000_003) ^ total ^ ((rows.len() as u64) << 40);
    Some((stamp, rows))
}

// Range predicates, not LIKE: `dir` is the folder, or in a subtree every
// string from "<folder>/" up to (not including) "<folder>0", '0' being the
// character after '/'. A sibling "<folder>b" falls outside both.
fn scope(base: &str, recursive: bool) -> (&'static str, Vec<String>) {
    if recursive {
        (
            "(p.dir = ?1 OR (p.dir >= ?2 AND p.dir < ?3))",
            vec![base.to_owned(), format!("{base}/"), format!("{base}0")],
        )
    } else {
        ("p.dir = ?1", vec![base.to_owned()])
    }
}

pub(crate) struct Row {
    pub(crate) id: i64,
    pub(crate) path: String,
    pub(crate) exif: ExifFields,
    pub(crate) version: VersionFields,
}

// Where Immage runs on a case-insensitive file system, two server paths that
// differ only in case are one local file.
pub(crate) const FOLD_CASE: bool = cfg!(any(windows, target_os = "macos"));

// The photos of one folder (and with `recursive` its subfolders) from the local
// copy, as the server's listing would give them. None when there is no copy of
// this server and folder, or the file cannot be read. Never on the event loop.
pub(crate) fn folder(
    runtime: &Path,
    config: &Config,
    local: &Path,
    recursive: bool,
    overrides: &Overrides,
) -> Option<MirrorListing> {
    let base = config.server_folder(local).ok()?;
    let base = base.trim_end_matches('/');
    let mut conn = open_reader(runtime)?;
    let tx = conn.transaction().ok()?;
    let identity = read_identity(&tx, config)?;
    let (rows, mut keywords) = read_rows(&tx, base, recursive).ok()?;
    drop(tx);
    // what Immage changed itself, over what the server has indexed
    let rows = merge_rows(rows, &mut keywords, overrides);
    let images = build_images(config, local, recursive, rows, keywords, FOLD_CASE);
    Some(MirrorListing {
        images,
        catalog_id: identity.catalog_id,
        high_water: identity.high_water,
        complete: identity.complete,
        synced_at: identity.synced_at,
    })
}

pub(crate) type Keywords = HashMap<(i64, u32), Vec<String>>;

// Rows in server path and version order with the overrides laid over them: a
// photo with changes is rebuilt (its keywords moved onto its rows first, as
// the overrides see them there), one that is gone leaves, one moved or copied
// in takes its place in the order, under an id below every real one.
pub(crate) fn merge_rows(rows: Vec<Row>, keywords: &mut Keywords, overrides: &Overrides) -> Vec<Row> {
    if overrides.is_empty() {
        return rows;
    }
    let mut out = Vec::with_capacity(rows.len());
    let mut seen: HashSet<String> = HashSet::new();
    let mut rows = rows.into_iter().peekable();
    while let Some(first) = rows.next() {
        if !overrides.touches(&first.path) {
            out.push(first);
            continue;
        }
        let (id, path, exif) = (first.id, first.path.clone(), first.exif.clone());
        let mut versions = Vec::new();
        let mut next = Some(first);
        while let Some(mut row) = next {
            row.version.keywords = keywords.remove(&(id, row.version.version)).unwrap_or_default();
            versions.push(row.version);
            next = rows.next_if(|r| r.path == path);
        }
        if let Some(photo) = overrides.effective(&path, Some(PhotoRow { exif, versions })) {
            out.extend(photo.versions.into_iter().map(|version| Row {
                id,
                path: path.clone(),
                exif: photo.exif.clone(),
                version,
            }));
        }
        seen.insert(path);
    }
    let mut added = false;
    for (n, path) in overrides.added_paths().into_iter().filter(|p| !seen.contains(*p)).enumerate() {
        if let Some(photo) = overrides.effective(path, None) {
            added = true;
            out.extend(photo.versions.into_iter().map(|version| Row {
                id: -1 - n as i64,
                path: path.to_owned(),
                exif: photo.exif.clone(),
                version,
            }));
        }
    }
    if added {
        out.sort_by(|a, b| (a.path.as_str(), a.version.version).cmp(&(b.path.as_str(), b.version.version)));
    }
    out
}


/// The server's own listing of a mapped folder (or one page of it) with the
/// overrides laid over it, the way `merge_rows` does for the local copy's rows:
/// fields replaced, gone photos and removed versions dropped, moved or copied
/// in photos rebuilt from their override row. `seen` collects the server paths
/// the images name, for `added_outside`. Touched photos follow the untouched.
/// The snapshot is a clone: no lock is held. `in_scope` says whether a local
/// path belongs to this listing (scope, recursion, hidden folders, skips).
pub(crate) fn apply_to_images(
    images: &mut Vec<LibraryImage>,
    config: &Config,
    overrides: &Overrides,
    seen: &mut HashSet<String>,
    in_scope: &dyn Fn(&Path) -> bool,
) {
    if overrides.is_empty() {
        return;
    }
    let mut kept = Vec::with_capacity(images.len());
    let mut touched: BTreeMap<String, Vec<LibraryImage>> = BTreeMap::new();
    for image in std::mem::take(images) {
        match config.server_folder(Path::new(&image.path)) {
            Ok(server) if overrides.touches(&server) => {
                seen.insert(server.clone());
                touched.entry(server).or_default().push(image);
            }
            Ok(server) => {
                seen.insert(server);
                kept.push(image);
            }
            Err(_) => kept.push(image),
        }
    }
    for (server, mut own) in touched {
        own.sort_by_key(|i| i.version);
        let present = overrides.present_after(&server);
        if present == Some(false) {
            continue;
        }
        if present == Some(true) {
            kept.extend(added_images(config, overrides, &server, in_scope));
            continue;
        }
        let exif = ExifFields {
            maker: String::new(),
            model: String::new(),
            lens: String::new(),
            body_serial: String::new(),
            shutter: 0.0,
            aperture: 0.0,
            iso: 0.0,
            focal: 0.0,
            focal35: 0.0,
            bias: 0.0,
            mtime: None,
            size: None,
            width: 0,
            height: 0,
            exposure_program: String::new(),
            metering_mode: String::new(),
            sensor_width: 0,
            sensor_height: 0,
        };
        let versions = own.iter().map(crate::mirror_overrides::version_from_image).collect();
        let Some(photo) = overrides.effective(&server, Some(PhotoRow { exif, versions })) else { continue };
        for version in photo.versions {
            let Some(mut image) = own.iter().find(|i| i.version == version.version).or_else(|| own.first()).cloned()
            else {
                continue;
            };
            // a version the server has not indexed is built from a sibling
            let before = crate::mirror_overrides::version_from_image(&image);
            image.version = version.version;
            image.copy = version.copy;
            image.rating = version.rating.min(5);
            image.rejected = version.rejected;
            image.labels = version.labels & 31;
            image.edited = version.edited.unwrap_or(false);
            image.keywords = version.keywords;
            if version.text != before.text {
                image.metadata = version.text.metadata();
                image.version_name = version.text.version_name;
            }
            if version.taken_at != before.taken_at {
                if let Some(taken) = version.taken_at {
                    image.exif.datetime = crate::morf_photo::exif_datetime(&taken);
                    image.exif.capture_time_raw = taken;
                    image.exif.file_datetime = String::new();
                }
            }
            if (version.latitude, version.longitude) != (before.latitude, before.longitude) {
                image.location = version.latitude.zip(version.longitude).and_then(|(lat, lon)| {
                    Some(crate::bindings::Location {
                        latitude: serde_json::Number::from_f64(lat)?,
                        longitude: serde_json::Number::from_f64(lon)?,
                        elevation: None,
                    })
                });
            }
            kept.push(image);
        }
    }
    *images = kept;
}

fn added_images(config: &Config, overrides: &Overrides, server: &str, in_scope: &dyn Fn(&Path) -> bool) -> Vec<LibraryImage> {
    let Some(photo) = overrides.effective(server, None) else { return Vec::new() };
    let Ok(path) = config.local_file(server) else { return Vec::new() };
    let Some(filename) = path.file_name().and_then(|n| n.to_str()) else { return Vec::new() };
    if !crate::library_cmds::library_candidate(&path) || !in_scope(&path) {
        return Vec::new();
    }
    photo
        .versions
        .into_iter()
        .filter_map(|version| library_image(&path, filename, &photo.exif, version).ok())
        .collect()
}

/// Photos moved or copied in that no part of the listing named: the ones the
/// server has not indexed in this folder yet.
pub(crate) fn added_outside(
    config: &Config,
    overrides: &Overrides,
    seen: &HashSet<String>,
    in_scope: &dyn Fn(&Path) -> bool,
) -> Vec<LibraryImage> {
    overrides
        .added_paths()
        .into_iter()
        .filter(|p| !seen.contains(*p))
        .flat_map(|p| added_images(config, overrides, p, in_scope))
        .collect()
}


// the columns `row_from` reads, of photos `p` joined to versions `v`
pub(crate) const ROW_COLUMNS: &str = "p.id, p.server_path, p.make, p.model, p.lens, p.body_serial,
    p.iso, p.aperture, p.focal, p.shutter_s, p.exp_bias, p.mtime,
    v.version, v.copy, v.rating, v.rejected, v.labels, v.edited, v.taken_at,
    v.latitude, v.longitude, p.original_width, p.original_height,
    v.title, v.description, v.creator, v.publisher, v.rights, v.notes, v.version_name, p.size, p.focal35,
    p.exposure_program, p.metering_mode, p.sensor_width, p.sensor_height";

pub(crate) fn row_from(r: &rusqlite::Row) -> Result<Row, rusqlite::Error> {
    let text = |i: usize| -> Result<String, rusqlite::Error> {
        Ok(r.get::<_, Option<String>>(i)?.unwrap_or_default())
    };
    let real = |i: usize| -> Result<f64, rusqlite::Error> {
        Ok(r.get::<_, Option<f64>>(i)?.unwrap_or(0.0))
    };
    Ok(Row {
        id: r.get(0)?,
        path: r.get(1)?,
        exif: ExifFields {
            maker: text(2)?,
            model: text(3)?,
            lens: text(4)?,
            body_serial: text(5)?,
            iso: real(6)?,
            aperture: real(7)?,
            focal: real(8)?,
            focal35: real(31)?,
            shutter: real(9)?,
            bias: real(10)?,
            mtime: r.get(11)?,
            size: r.get(30)?,
            width: r.get(21)?,
            height: r.get(22)?,
            exposure_program: text(32)?,
            metering_mode: text(33)?,
            sensor_width: r.get(34)?,
            sensor_height: r.get(35)?,
        },
        version: VersionFields {
            version: r.get(12)?,
            copy: r.get(13)?,
            rating: r.get(14)?,
            rejected: r.get(15)?,
            labels: r.get(16)?,
            edited: Some(r.get(17)?),
            taken_at: r.get(18)?,
            latitude: r.get(19)?,
            longitude: r.get(20)?,
            text: crate::morf_photo::VersionText {
                title: r.get(23)?,
                description: r.get(24)?,
                creator: r.get(25)?,
                publisher: r.get(26)?,
                rights: r.get(27)?,
                notes: r.get(28)?,
                version_name: r.get(29)?,
            },
            keywords: Vec::new(),
        },
    })
}

// the keywords of the given photos, by photo and version
pub(crate) fn keywords_of(tx: &Connection, ids: &[i64]) -> Result<Keywords, rusqlite::Error> {
    let mut keywords: Keywords = HashMap::new();
    for chunk in ids.chunks(500) {
        let marks = vec!["?"; chunk.len()].join(",");
        let mut statement = tx.prepare(&format!(
            "SELECT photo_id, version, keyword FROM keywords WHERE photo_id IN ({marks})
             ORDER BY photo_id, version, keyword"
        ))?;
        for found in statement.query_map(params_from_iter(chunk.iter()), |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, u32>(1)?, r.get::<_, String>(2)?))
        })? {
            let (id, version, keyword) = found?;
            keywords.entry((id, version)).or_default().push(keyword);
        }
    }
    Ok(keywords)
}

fn read_rows(
    tx: &Connection,
    base: &str,
    recursive: bool,
) -> Result<(Vec<Row>, Keywords), rusqlite::Error> {
    let (predicate, bound) = scope(base, recursive);
    let mut statement = tx.prepare(&format!(
        "SELECT {ROW_COLUMNS}
         FROM photos p JOIN versions v ON v.photo_id = p.id
         WHERE {predicate} ORDER BY p.server_path, v.version"
    ))?;
    let rows = statement
        .query_map(params_from_iter(bound.iter()), row_from)?
        .collect::<Result<Vec<_>, _>>()?;
    let mut statement = tx.prepare(&format!(
        "SELECT k.photo_id, k.version, k.keyword FROM keywords k
         JOIN photos p ON p.id = k.photo_id WHERE {predicate}
         ORDER BY k.photo_id, k.version, k.keyword"
    ))?;
    let mut keywords: Keywords = HashMap::new();
    for found in statement.query_map(params_from_iter(bound.iter()), |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, u32>(1)?, r.get::<_, String>(2)?))
    })? {
        let (id, version, keyword) = found?;
        keywords.entry((id, version)).or_default().push(keyword);
    }
    Ok((rows, keywords))
}

// the rows' images, mapped to local paths exactly as `Photo::images` maps the
// server's listing; a row that does not map (or is not a photo) is left out
fn build_images(
    config: &Config,
    local: &Path,
    recursive: bool,
    rows: Vec<Row>,
    mut keywords: Keywords,
    fold_case: bool,
) -> Vec<LibraryImage> {
    // the lowest id wins a path that exists twice in different case
    let mut winners: HashMap<String, i64> = HashMap::new();
    let mut mapped: HashMap<i64, PathBuf> = HashMap::new();
    for row in &rows {
        if mapped.contains_key(&row.id) {
            continue;
        }
        let Ok(path) = config.local_file(&row.path) else { continue };
        if !path.starts_with(local) || (!recursive && path.parent() != Some(local)) {
            continue;
        }
        if !crate::library_cmds::library_candidate(&path) {
            continue;
        }
        if fold_case {
            let key = path.to_string_lossy().to_lowercase();
            match winners.get(&key) {
                Some(&first) if first != row.id => {
                    eprintln!("Immage Accelerator local catalog: {} repeats a path in another case", row.path);
                    if row.id < first {
                        winners.insert(key, row.id);
                    }
                }
                Some(_) => {}
                None => {
                    winners.insert(key, row.id);
                }
            }
        }
        mapped.insert(row.id, path);
    }
    let mut images = Vec::with_capacity(rows.len());
    for mut row in rows {
        let Some(path) = mapped.get(&row.id) else { continue };
        if fold_case && winners.get(&path.to_string_lossy().to_lowercase()) != Some(&row.id) {
            continue;
        }
        let Some(filename) = path.file_name().and_then(|n| n.to_str()) else { continue };
        // a row an override rebuilt already carries its keywords
        if let Some(found) = keywords.remove(&(row.id, row.version.version)) {
            row.version.keywords = found;
        }
        if let Ok(image) = library_image(path, filename, &row.exif, row.version) {
            images.push(image);
        }
    }
    images
}

// The folders directly under `local` that hold photos, or have folders with
// photos below them, and whether each has folders of its own. None when the
// copy knows nothing under this folder, so the caller reads the file system.
pub(crate) fn subfolders(
    runtime: &Path,
    config: &Config,
    local: &Path,
    overrides: &Overrides,
) -> Option<Vec<(PathBuf, bool)>> {
    let base = config.server_folder(local).ok()?;
    let base = base.trim_end_matches('/');
    let mut conn = open_reader(runtime)?;
    let tx = conn.transaction().ok()?;
    read_identity(&tx, config)?;
    let (low, high) = (format!("{base}/"), format!("{base}0"));
    let mut statement = tx
        .prepare("SELECT dir, COUNT(*) FROM photos WHERE dir >= ?1 AND dir < ?2 GROUP BY dir")
        .ok()?;
    let mut counts = statement
        .query_map(params![low, high], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .ok()?
        .collect::<Result<BTreeMap<_, _>, _>>()
        .ok()?;
    drop(statement);
    // a photo moved or deleted by Immage, and one moved or copied in, count
    // for the directories they leave and reach
    for path in overrides.paths() {
        let Some(after) = overrides.present_after(path) else { continue };
        let dir = server_dir(path);
        if !(dir.as_str() >= low.as_str() && dir.as_str() < high.as_str()) {
            continue;
        }
        let before = tx
            .query_row("SELECT 1 FROM photos WHERE server_path = ?1", params![path], |_| Ok(()))
            .optional()
            .ok()?
            .is_some();
        *counts.entry(dir).or_insert(0) += i64::from(after) - i64::from(before);
    }
    drop(tx);
    let dirs: Vec<String> = counts.into_iter().filter(|(_, n)| *n > 0).map(|(dir, _)| dir).collect();
    let children = child_names(&low, &dirs);
    let found: Vec<(PathBuf, bool)> = children
        .into_iter()
        .filter_map(|(name, has_children)| {
            config.local_file(&format!("{low}{name}")).ok().map(|path| (path, has_children))
        })
        .collect();
    (!found.is_empty()).then_some(found)
}

// the first folder name after `prefix` in each directory, and whether any
// directory goes deeper. A hidden (dot) folder, and anything below one, is
// left out as the folder tree leaves it out.
fn child_names(prefix: &str, dirs: &[String]) -> BTreeMap<String, bool> {
    let mut children: BTreeMap<String, bool> = BTreeMap::new();
    for dir in dirs {
        let Some(rest) = dir.strip_prefix(prefix) else { continue };
        let mut parts = rest.split('/');
        let Some(name) = parts.next().filter(|n| !n.is_empty()) else { continue };
        if rest.split('/').any(|part| part.starts_with('.')) {
            continue;
        }
        let deeper = parts.next().is_some();
        let entry = children.entry(name.to_owned()).or_insert(false);
        *entry |= deeper;
    }
    children
}

// ---- the folder read's decision ----

// what the server's status said, within PROBE_TIMEOUT
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Probe {
    // no answer, or an error answer: the server cannot confirm anything
    Unreachable,
    Status { catalog_id: Option<String>, high_water: Option<i64> },
}

// Asks /index/status once, for at most PROBE_TIMEOUT. Blocking: runs on a
// blocking thread, never the event loop.
pub(crate) fn probe_status(config: &Config) -> Probe {
    match config.client(None) {
        Ok(mut api) => probe_with(&mut api, PROBE_TIMEOUT),
        Err(_) => Probe::Unreachable,
    }
}

fn probe_with(api: &mut Api, timeout: Duration) -> Probe {
    match fetch(api, Route::Status, &[], None, timeout, MAX_STATUS_BYTES) {
        Ok(Fetched::Body { bytes, .. }) => match parse_status(&bytes) {
            Ok(status) => Probe::Status { catalog_id: status.catalog_id, high_water: status.high_water },
            Err(_) => Probe::Unreachable,
        },
        // an older server without the status route cannot confirm the copy
        Ok(Fetched::NotFound | Fetched::NotModified) => {
            Probe::Status { catalog_id: None, high_water: None }
        }
        Err(_) => Probe::Unreachable,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Plan {
    // the local copy is the final list; `local_copy` says the server did not
    // confirm it, so the page tells the user
    Mirror { local_copy: bool },
    // today's listing from the server; if it fails the local copy stands
    Server,
}

// The folder read's order after the local copy has been shown (AGENTS.md:
// visible result first). No rows: the server. The server's catalog and
// high-water mark equal the copy's and the copy is complete: the copy is final
// with no catalog request. Not confirmed: the server's listing. Unreachable:
// the copy stands, marked as the local copy.
pub(crate) fn plan(listing: Option<&Stamp>, probe: &Probe) -> Plan {
    let Some(stamp) = listing else { return Plan::Server };
    match probe {
        Probe::Unreachable => Plan::Mirror { local_copy: true },
        Probe::Status { catalog_id, high_water } => {
            let current = stamp.complete
                && catalog_id.as_deref() == Some(stamp.catalog_id.as_str())
                && high_water.is_some()
                && *high_water == stamp.high_water;
            if current {
                Plan::Mirror { local_copy: false }
            } else {
                Plan::Server
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        sync::atomic::AtomicUsize,
        thread,
    };

    fn mirror() -> Mirror {
        Mirror::new(PathBuf::new(), || Duration::from_secs(60))
    }

    fn worker(dir: &Path) -> Worker {
        Worker {
            conn: open_conn(&dir.join(FILE)).unwrap(),
            status_etag: None,
            last_status: None,
            retry_at: None,
            failures: 0,
            last_snapshot: None,
            no_feed_until: None,
        }
    }

    fn version(number: u32, rating: u8, keywords: &[&str]) -> Value {
        json!({"version": number, "copy": number > 0, "rating": rating, "rejected": false,
               "labels": 1, "edited": null, "taken_at": "2026-06-01T10:11:12",
               "latitude": null, "longitude": null, "keywords": keywords})
    }

    fn item(id: i64, seq: i64, path: &str, versions: Vec<Value>) -> Value {
        json!({"id": id, "seq": seq, "state": "present", "path": path,
               "camera_model": "Camera", "camera": "Maker Camera", "lens": "50mm",
               "iso_label": "100", "versions": versions})
    }

    fn tombstone(id: i64, seq: i64, state: &str, path: &str) -> Value {
        json!({"id": id, "seq": seq, "state": state, "path": path})
    }

    fn items(values: Vec<Value>) -> Vec<ChangeItem> {
        values.into_iter().map(|v| serde_json::from_value(v).unwrap()).collect()
    }

    fn apply(m: &Mirror, conn: &mut Connection, values: Vec<Value>, cursor: (i64, i64), complete: bool) {
        match m.apply_delta(conn, "/photos", &items(values), cursor, 10, complete, 0) {
            Ok(_) => {}
            Err(Fail::Error { message, .. }) => panic!("{message}"),
            Err(_) => panic!("apply failed"),
        }
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn delta_pages_replace_versions_and_apply_tombstones() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        apply(&m, &mut w.conn, vec![
            item(1, 1, "/photos/a.ARW", vec![version(0, 3, &["Trips|June"]), version(1, 5, &["x"])]),
            item(2, 2, "/photos/b.ARW", vec![version(0, 1, &[])]),
            item(3, 3, "/photos/c.ARW", vec![version(0, 1, &[])]),
        ], (3, 3), false);
        assert_eq!((count(&w.conn, "photos"), count(&w.conn, "versions"), count(&w.conn, "keywords")), (3, 4, 2));
        // the cursor is committed with the page, and a partial run is not complete
        assert_eq!(read_cursor(&w.conn).unwrap(), (3, 3));
        assert_eq!(meta_get(&w.conn, "complete").unwrap(), None);

        // a changed photo replaces its versions and keywords whole
        apply(&m, &mut w.conn, vec![
            item(1, 4, "/photos/a.ARW", vec![version(0, 4, &["Trips|July"])]),
            tombstone(2, 5, "missing", "/photos/b.ARW"),
            tombstone(3, 6, "deleted", "/photos/c.ARW"),
            // not under the mapped server folder
            item(9, 7, "/other/z.ARW", vec![version(0, 1, &[])]),
        ], (7, 9), true);
        assert_eq!((count(&w.conn, "photos"), count(&w.conn, "versions"), count(&w.conn, "keywords")), (1, 1, 1));
        let (rating, keyword): (i64, String) = w.conn.query_row(
            "SELECT v.rating, k.keyword FROM versions v JOIN keywords k USING (photo_id, version)",
            [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((rating, keyword.as_str()), (4, "Trips|July"));
        assert_eq!(read_cursor(&w.conn).unwrap(), (7, 9));
        assert_eq!(meta_get(&w.conn, "complete").unwrap().as_deref(), Some("1"));
        let camera: String = w.conn.query_row(
            "SELECT camera_label FROM photos WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(camera, "Maker Camera");
    }

    #[test]
    fn same_path_under_another_id_replaces_the_old_row() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        apply(&m, &mut w.conn, vec![item(1, 1, "/photos/a.ARW", vec![version(0, 1, &["old"])])], (1, 1), false);
        apply(&m, &mut w.conn, vec![item(5, 2, "/photos/a.ARW", vec![version(0, 2, &[])])], (2, 5), false);
        let ids: Vec<i64> = w.conn.prepare("SELECT id FROM photos").unwrap()
            .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(ids, [5]);
        assert_eq!(count(&w.conn, "keywords"), 0);
    }

    #[test]
    fn a_stale_generation_rolls_the_page_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        m.request_reset();
        let result = m.apply_delta(
            &mut w.conn, "/photos",
            &items(vec![item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])])]),
            (1, 1), 1, false, 0);
        assert!(matches!(result, Err(Fail::Aborted)));
        assert_eq!(count(&w.conn, "photos"), 0);
        assert_eq!(meta_get(&w.conn, "cursor_seq").unwrap(), None);
    }

    #[test]
    fn a_changed_identity_clears_the_tables() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        ensure_identity(&mut w.conn, "http://nas", "/photos").unwrap();
        apply(&m, &mut w.conn, vec![item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])])], (1, 1), true);
        ensure_identity(&mut w.conn, "http://nas", "/photos").unwrap();
        assert_eq!(count(&w.conn, "photos"), 1);
        ensure_identity(&mut w.conn, "http://nas", "/other").unwrap();
        assert_eq!(count(&w.conn, "photos"), 0);
        assert_eq!(meta_get(&w.conn, "complete").unwrap(), None);
        assert_eq!(meta_get(&w.conn, "server_root").unwrap().as_deref(), Some("/other"));
    }

    #[test]
    fn the_last_page_ends_the_cursor_at_high_water() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        let last = items(vec![item(3, 3, "/photos/c.ARW", vec![version(0, 1, &[])])]);
        let cursor = end_cursor(None, &last, 10, (0, 0));
        assert_eq!(cursor, (10, i64::MAX));
        assert_eq!(end_cursor(None, &[], 10, (12, 5)), (12, 5));
        m.apply_delta(&mut w.conn, "/photos", &last, cursor, 10, true, 0).ok().unwrap();
        assert_eq!(read_cursor(&w.conn).unwrap(), (10, i64::MAX));
        // a row stamped after high_water is strictly after the stored cursor
        assert!((11, 1) > read_cursor(&w.conn).unwrap());
        assert!((10, 99) < read_cursor(&w.conn).unwrap());
    }

    // a routed fake server: the handler gets the request target and answers
    // (status, body). it keeps serving until dropped.
    struct Fake {
        url: String,
        requests: Arc<Mutex<Vec<String>>>,
        stop: Arc<AtomicBool>,
        handle: Option<thread::JoinHandle<()>>,
    }

    impl Fake {
        fn new(handler: impl Fn(&str) -> (u16, Value) + Send + 'static) -> Fake {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let requests = Arc::new(Mutex::new(Vec::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let (log, halt) = (requests.clone(), stop.clone());
            let handle = thread::spawn(move || {
                while !halt.load(Ordering::Acquire) {
                    let Ok((mut stream, _)) = listener.accept() else {
                        thread::sleep(Duration::from_millis(2));
                        continue;
                    };
                    stream.set_nonblocking(false).unwrap();
                    stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                    let mut reader = BufReader::new(&mut stream);
                    let mut target = String::new();
                    let mut first = true;
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        if first {
                            target = line.split_whitespace().nth(1).unwrap_or_default().to_owned();
                            first = false;
                        }
                    }
                    log.lock().unwrap().push(target.clone());
                    let (status, body) = handler(&target);
                    let body = body.to_string();
                    let _ = write!(stream, "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                }
            });
            Fake { url, requests, stop, handle: Some(handle) }
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Release);
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }

    fn config(url: &str) -> Config {
        Config {
            enabled: true,
            sync_thumbnails: false,
            url: url.into(),
            server_path: "/photos/".into(),
            local_path: "/mnt/photos".into(),
        }
    }

    #[test]
    fn thumbnail_sweep_downloads_unvisited_photos_and_reuses_them_offline() {
        let dir = tempfile::tempdir().unwrap();
        let m = mirror();
        let mut w = worker(dir.path());
        let cache = DiskCache::new(dir.path().join("thumbs"), u64::MAX, false);
        let jpeg = [0xff, 0xd8, 0xff, 0xd9];
        let mut server = mockito::Server::new();
        let first = server.mock("GET", "/api/v1/thumbnail/cached?path=%2Fphotos%2Fa.ARW")
            .with_header("Content-Type", "image/jpeg")
            .with_body(jpeg)
            .create();
        let second = server.mock("GET", "/api/v1/thumbnail/cached?path=%2Fphotos%2Fsub%2Fb.jpg")
            .with_header("Content-Type", "image/jpeg")
            .with_body(jpeg)
            .create();
        let mut config = config(&server.url());
        config.sync_thumbnails = true;
        config.local_path = dir.path().join("disconnected").to_string_lossy().into_owned();
        apply(&m, &mut w.conn, vec![
            item(1, 1, "/photos/a.ARW", vec![version(0, 0, &[])]),
            item(2, 2, "/photos/sub/b.jpg", vec![version(0, 0, &[])]),
        ], (10, i64::MAX), true);

        let raw = Path::new(&config.local_path).join("a.ARW");
        let scope = config.offline_thumbnail_scope().unwrap();
        let old_name = crate::morf_photo::offline_thumbnail_name(&scope, "/photos/a.ARW");
        let mut old_thumbnail = vec![b'a'; 64];
        old_thumbnail.extend_from_slice(&jpeg);
        cache.write(&old_name, &old_thumbnail).unwrap();
        assert!(config.offline_thumbnail(&raw, &cache).is_none());

        let mut api = config.client(Some("key")).unwrap();
        let mut cursor = String::new();
        for _ in 0..2 {
            m.sync_thumbnails(&w.conn, &config, &mut api, &cache, &mut cursor, || false).unwrap();
        }
        assert_eq!(config.offline_thumbnail(&raw, &cache).as_deref(), Some(&jpeg[..]));
        first.assert();
        second.assert();
        drop(server);
        let path = Path::new(&config.local_path).join("sub/b.jpg");
        assert_eq!(config.offline_thumbnail(&path, &cache).as_deref(), Some(&jpeg[..]));
        config.sync_thumbnails = false;
        assert!(config.offline_thumbnail(&path, &cache).is_none());
    }

    #[test]
    fn the_edited_photos_and_copies_are_listed_last_changed_first() {
        let dir = tempfile::tempdir().unwrap();
        let m = mirror();
        let mut w = worker(dir.path());
        let config = config("http://127.0.0.1:1");
        let edited = |n: u32| { let mut v = version(n, 0, &[]); v["edited"] = json!(true); v };
        apply(&m, &mut w.conn, vec![
            item(1, 1, "/photos/a.ARW", vec![edited(0), version(1, 0, &[])]),
            item(2, 2, "/photos/b.ARW", vec![version(0, 0, &[])]),
            item(3, 3, "/photos/c.ARW", vec![edited(0)]),
        ], (10, i64::MAX), true);
        assert_eq!(edited_versions(dir.path(), &config), None, "of another server, or none");
        meta_set(&w.conn, "origin", &config.origin().unwrap()).unwrap();
        meta_set(&w.conn, "server_root", &config.server_root()).unwrap();
        meta_set(&w.conn, "catalog_id", "c").unwrap();
        let listed: Vec<_> = edited_versions(dir.path(), &config).unwrap().into_iter().map(|(p, v, _)| (p, v)).collect();
        assert_eq!(listed, [("/photos/c.ARW".to_string(), 0), ("/photos/a.ARW".into(), 0), ("/photos/a.ARW".into(), 1)]);
    }

    fn run_sync(m: &Mirror, w: &mut Worker, config: &Config) -> Result<(), Fail> {
        let mut api = config.client(Some("key")).unwrap();
        m.sync(w, config, &mut api, m.generation.load(Ordering::Acquire))
    }

    fn feed(catalog: &'static str) -> impl Fn(&str) -> (u16, Value) {
        move |target| {
            if target.contains("/index/status") {
                return (200, json!({"catalog_id": catalog, "high_water": 3}));
            }
            if target.contains("after_seq=0") {
                return (200, json!({"catalog_id": catalog, "high_water": 3,
                    "next": {"seq": 2, "id": 2},
                    "items": [item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])]),
                              item(2, 2, "/photos/b.ARW", vec![version(0, 2, &[])])]}));
            }
            (200, json!({"catalog_id": catalog, "high_water": 3, "next": null,
                "items": [item(3, 3, "/photos/c.ARW", vec![version(0, 3, &[])])]}))
        }
    }

    #[test]
    fn delta_sync_pages_the_feed_and_a_new_catalog_id_starts_over() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        let fake = Fake::new(feed("aaaa"));
        let config = config(&fake.url);
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(count(&w.conn, "photos"), 3);
        assert_eq!(meta_get(&w.conn, "complete").unwrap().as_deref(), Some("1"));
        assert_eq!(read_cursor(&w.conn).unwrap(), (3, i64::MAX));
        let status = m.status();
        assert_eq!((status.photos, status.complete, status.synced_at.is_some()), (3, true, true));
        // up to date: only the status probe is repeated
        let before = fake.requests.lock().unwrap().len();
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(fake.requests.lock().unwrap().len(), before + 1);
        drop(fake);

        // a rebuilt catalog on the server: everything is dropped and fetched again
        let fake = Fake::new(feed("bbbb"));
        let config = Config { url: fake.url.clone(), ..config };
        w.status_etag = None;
        w.last_status = None;
        // the origin changed with the port, so identity clears too; the id
        // change alone is covered by the catalog_id check
        meta_set(&w.conn, "origin", &config.origin().unwrap()).unwrap();
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(meta_get(&w.conn, "catalog_id").unwrap().as_deref(), Some("bbbb"));
        assert_eq!(count(&w.conn, "photos"), 3);
    }

    #[test]
    fn an_interrupted_catch_up_resumes_instead_of_looking_current() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        // stage 0: a full sync to high_water 1. stage 1: the server moves to 3;
        // the first catch-up page commits, the second fails. stage 2: it answers.
        let stage = Arc::new(AtomicU64::new(0));
        let s = stage.clone();
        let fake = Fake::new(move |target: &str| {
            let stage = s.load(Ordering::SeqCst);
            let hw = if stage == 0 { 1 } else { 3 };
            if target.contains("/index/status") {
                return (200, json!({"catalog_id": "aaaa", "high_water": hw}));
            }
            if target.contains("after_seq=0") {
                return (200, json!({"catalog_id": "aaaa", "high_water": 1, "next": null,
                    "items": [item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])])]}));
            }
            if target.contains("after_seq=1") {
                return (200, json!({"catalog_id": "aaaa", "high_water": 3,
                    "next": {"seq": 2, "id": 2},
                    "items": [item(2, 2, "/photos/b.ARW", vec![version(0, 2, &[])])]}));
            }
            if stage == 1 {
                return (500, json!({"error": "busy"}));
            }
            (200, json!({"catalog_id": "aaaa", "high_water": 3, "next": null,
                "items": [item(3, 3, "/photos/c.ARW", vec![version(0, 3, &[])])]}))
        });
        let config = config(&fake.url);
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(meta_get(&w.conn, "complete").unwrap().as_deref(), Some("1"));
        stage.store(1, Ordering::SeqCst);
        w.status_etag = None;
        assert!(run_sync(&m, &mut w, &config).is_err());
        assert_eq!(count(&w.conn, "photos"), 2);
        assert_eq!(meta_get(&w.conn, "high_water").unwrap().as_deref(), Some("1"));
        // still complete from the first sync, but not current: the next cycle
        // fetches the rest
        stage.store(2, Ordering::SeqCst);
        w.status_etag = None;
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(count(&w.conn, "photos"), 3);
        assert_eq!(meta_get(&w.conn, "high_water").unwrap().as_deref(), Some("3"));
    }

    fn listing(paths: &[(i64, &str)]) -> Value {
        json!({"page": 1, "page_size": PAGE_SIZE, "total": paths.len(),
               "items": paths.iter().map(|(id, path)|
                   item(*id, 0, path, vec![version(0, 1, &[])])).collect::<Vec<_>>()})
    }

    #[test]
    fn an_old_server_falls_back_to_a_swept_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        let round = Arc::new(AtomicUsize::new(0));
        let handler_round = round.clone();
        let fake = Fake::new(move |target| {
            if target.contains("/index/status") {
                return (200, json!({"catalog_id": "x", "high_water": 9}));
            }
            if target.contains("/library/changes") {
                return (404, json!({}));
            }
            match handler_round.load(Ordering::Acquire) {
                0 => (200, listing(&[(1, "/photos/a.ARW"), (2, "/photos/b.ARW"), (3, "/photos/c.ARW")])),
                1 => (200, listing(&[(1, "/photos/a.ARW"), (2, "/photos/b.ARW")])),
                _ => (500, json!({})),
            }
        });
        let config = config(&fake.url);
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(count(&w.conn, "photos"), 3);
        assert_eq!(meta_get(&w.conn, "complete").unwrap().as_deref(), Some("1"));

        // within 10 minutes the snapshot is not repeated
        round.store(1, Ordering::Release);
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(count(&w.conn, "photos"), 3);

        // a failed run sweeps nothing
        w.last_snapshot = None;
        round.store(2, Ordering::Release);
        assert!(run_sync(&m, &mut w, &config).is_err());
        assert_eq!(count(&w.conn, "photos"), 3);

        // an uninterrupted run removes what the server no longer lists
        w.last_snapshot = None;
        round.store(1, Ordering::Release);
        assert!(run_sync(&m, &mut w, &config).is_ok());
        assert_eq!(count(&w.conn, "photos"), 2);
    }

    #[test]
    fn an_interrupted_snapshot_keeps_unstamped_rows() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        let fake = Fake::new(|target| {
            if target.contains("/index/status") {
                return (200, json!({}));
            }
            if target.contains("page=2&") {
                return (503, json!({}));
            }
            let items: Vec<Value> = (1..=PAGE_SIZE as i64)
                .map(|id| item(id, 0, &format!("/photos/{id}.ARW"), vec![version(0, 1, &[])]))
                .collect();
            (200, json!({"page": 1, "page_size": PAGE_SIZE, "total": PAGE_SIZE + 1, "items": items}))
        });
        let config = config(&fake.url);
        ensure_identity(&mut w.conn, &config.origin().unwrap(), "/photos").unwrap();
        meta_set(&w.conn, "catalog_id", "snapshot").unwrap();
        meta_set(&w.conn, "complete", "1").unwrap();
        let tx = w.conn.transaction().unwrap();
        upsert_file(&tx, 9000, "/photos/old.ARW", &Map::new(), &[], 0, 0).unwrap_or_else(|_| panic!());
        tx.commit().unwrap();
        // page 2 fails: the first page is kept, the old row is not swept and
        // the mirror stays as complete as it was
        assert!(run_sync(&m, &mut w, &config).is_err());
        assert_eq!(count(&w.conn, "photos"), PAGE_SIZE as i64 + 1);
        assert_eq!(meta_get(&w.conn, "complete").unwrap().as_deref(), Some("1"));
    }

    #[test]
    fn a_user_version_mismatch_clears_and_a_corrupt_file_is_quarantined() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        {
            let mut w = worker(dir.path());
            let m = mirror();
            apply(&m, &mut w.conn, vec![item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])])], (1, 1), true);
            w.conn.pragma_update(None, "user_version", USER_VERSION + 1).unwrap();
        }
        let conn = open_conn(&path).unwrap();
        assert_eq!(count(&conn, "photos"), 0);
        assert_eq!(meta_get(&conn, "complete").unwrap(), None);
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, USER_VERSION);
        drop(conn);

        std::fs::write(&path, b"this is not a database, and it is long enough to be read as one").unwrap();
        let conn = open_or_quarantine(&path).expect("a fresh mirror replaces the damaged one");
        assert_eq!(count(&conn, "photos"), 0);
        let kept = std::fs::read_dir(dir.path()).unwrap().flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".unusable-"));
        assert!(kept, "the damaged file stays for inspection");
    }

    #[test]
    fn only_one_instance_holds_the_writer_lock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(LOCK);
        let first = take_writer_lock(&path);
        assert!(first.is_some());
        assert!(take_writer_lock(&path).is_none());
        drop(first);
        assert!(take_writer_lock(&path).is_some());
    }

    #[test]
    fn a_kick_does_not_wait_for_the_state_lock() {
        let m = Arc::new(mirror());
        m.kicked.store(false, Ordering::Release);
        let held = m.clone();
        let (locked, release) = std::sync::mpsc::channel();
        let (done, finished) = std::sync::mpsc::channel();
        let holder = thread::spawn(move || {
            let _guard = held.state.lock().unwrap();
            locked.send(()).unwrap();
            let _ = finished.recv_timeout(Duration::from_secs(10));
        });
        release.recv().unwrap();
        // the state lock is held elsewhere; kick, reset and stop return anyway
        m.kick();
        m.request_reset();
        m.stop();
        assert!(m.kicked.load(Ordering::Acquire) && m.reset.load(Ordering::Acquire));
        done.send(()).unwrap();
        holder.join().unwrap();
    }

    // ---- readers ----

    fn reader_config() -> Config {
        config("http://nas.example:8080")
    }

    // a mirror in `dir` belonging to the reader config, holding `values`
    fn filled(dir: &Path, values: Vec<Value>) {
        let mut w = worker(dir);
        let m = mirror();
        apply(&m, &mut w.conn, values, (9, 9), true);
        let tx = w.conn.transaction().unwrap();
        write_identity(&tx, &reader_config()).unwrap();
        meta_set(&tx, "catalog_id", "cat-1").unwrap();
        meta_set(&tx, "high_water", "10").unwrap();
        tx.commit().unwrap();
    }

    fn names(listing: &MirrorListing) -> Vec<String> {
        listing.images.iter().map(|i| i.path.clone()).collect()
    }

    #[test]
    fn a_reader_returns_nothing_unless_the_identity_matches() {
        let dir = tempfile::tempdir().unwrap();
        assert!(folder(dir.path(), &reader_config(), Path::new("/mnt/photos"), false, &Overrides::default()).is_none());
        filled(dir.path(), vec![item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])])]);
        let found = folder(dir.path(), &reader_config(), Path::new("/mnt/photos"), false, &Overrides::default()).unwrap();
        assert_eq!((found.catalog_id.as_str(), found.high_water, found.complete), ("cat-1", Some(10), true));
        assert_eq!(names(&found), vec!["/mnt/photos/a.ARW"]);
        let mut other = reader_config();
        other.url = "http://elsewhere.example:8080".into();
        assert!(folder(dir.path(), &other, Path::new("/mnt/photos"), false, &Overrides::default()).is_none());
        let mut moved = reader_config();
        moved.server_path = "/other".into();
        assert!(folder(dir.path(), &moved, Path::new("/mnt/photos"), false, &Overrides::default()).is_none());
        assert!(subfolders(dir.path(), &other, Path::new("/mnt/photos"), &Overrides::default()).is_none());
    }

    #[test]
    fn a_reader_does_not_use_a_mirror_of_another_schema() {
        let dir = tempfile::tempdir().unwrap();
        filled(dir.path(), vec![item(1, 1, "/photos/a.ARW", vec![version(0, 1, &[])])]);
        let conn = Connection::open(dir.path().join(FILE)).unwrap();
        conn.pragma_update(None, "user_version", USER_VERSION + 1).unwrap();
        drop(conn);
        assert!(folder(dir.path(), &reader_config(), Path::new("/mnt/photos"), false, &Overrides::default()).is_none());
    }

    #[test]
    fn recursive_reads_a_subtree_and_not_a_sibling_with_the_same_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let v = || vec![version(0, 1, &[])];
        filled(dir.path(), vec![
            item(1, 1, "/photos/top.ARW", v()),
            item(2, 2, "/photos/2024/a.ARW", v()),
            item(3, 3, "/photos/2024/june/b.ARW", v()),
            item(4, 4, "/photos/2024b/c.ARW", v()),
            item(5, 5, "/photos/2024-x/d.ARW", v()),
            item(6, 6, "/photos/2023/e.ARW", v()),
        ]);
        let cfg = reader_config();
        let year = Path::new("/mnt/photos/2024");
        assert_eq!(names(&folder(dir.path(), &cfg, year, false, &Overrides::default()).unwrap()), vec!["/mnt/photos/2024/a.ARW"]);
        assert_eq!(
            names(&folder(dir.path(), &cfg, year, true, &Overrides::default()).unwrap()),
            vec!["/mnt/photos/2024/a.ARW", "/mnt/photos/2024/june/b.ARW"]
        );
        let root = Path::new("/mnt/photos");
        assert_eq!(names(&folder(dir.path(), &cfg, root, false, &Overrides::default()).unwrap()), vec!["/mnt/photos/top.ARW"]);
        assert_eq!(folder(dir.path(), &cfg, root, true, &Overrides::default()).unwrap().images.len(), 6);
    }

    #[test]
    fn the_local_copy_maps_exactly_as_the_server_listing_does() {
        let dir = tempfile::tempdir().unwrap();
        let versions = vec![
            json!({"version": 0, "copy": false, "rating": 4, "rejected": false, "labels": 33,
                   "edited": true, "taken_at": "2026-06-01T10:11:12", "latitude": 48.5,
                   "longitude": 2.25, "keywords": ["Trips|June", "Family"]}),
            json!({"version": 2, "copy": true, "rating": 9, "rejected": true, "labels": 4,
                   "edited": null, "taken_at": null, "latitude": 95.0, "longitude": 1.0,
                   "keywords": []}),
        ];
        let json = json!({"id": 7, "seq": 7, "state": "present", "path": "/photos/2024/x.ARW",
            "make": "Maker", "camera_model": "Model", "lens": "50mm", "body_serial": "S1",
            "iso": 400, "aperture": 2.8, "focal_length": 50, "shutter_speed_s": 0.004,
            "exposure_compensation": -0.7, "mtime": 1780000000, "versions": versions});
        filled(dir.path(), vec![json.clone()]);
        let photo: crate::morf_photo::Photo = serde_json::from_value(json).unwrap();
        let mut expected = photo.images(Path::new("/mnt/photos/2024/x.ARW")).unwrap();
        let mut found = folder(dir.path(), &reader_config(), Path::new("/mnt/photos/2024"), false, &Overrides::default())
            .unwrap()
            .images;
        // keywords come back in the copy's alphabetical order
        for image in expected.iter_mut().chain(found.iter_mut()) {
            image.keywords.sort();
        }
        assert_eq!(found.len(), 2);
        assert_eq!(serde_json::to_value(&found).unwrap(), serde_json::to_value(&expected).unwrap());
        assert_eq!(found[0].morfphoto_preview, Some(true));
    }

    #[test]
    fn a_path_repeated_in_another_case_keeps_the_lowest_id_where_case_is_folded() {
        let dir = tempfile::tempdir().unwrap();
        let v = || vec![version(0, 1, &[])];
        filled(dir.path(), vec![
            item(8, 1, "/photos/Photo.ARW", v()),
            item(3, 2, "/photos/photo.arw", v()),
            item(5, 3, "/photos/other.ARW", v()),
        ]);
        let conn = open_reader(dir.path()).unwrap();
        let read = |fold| {
            let (rows, keywords) = read_rows(&conn, "/photos", false).unwrap();
            build_images(&reader_config(), Path::new("/mnt/photos"), false, rows, keywords, fold)
                .iter()
                .map(|i| i.filename.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(read(true), vec!["other.ARW", "photo.arw"]);
        assert_eq!(read(false).len(), 3);
    }

    #[test]
    fn subfolders_come_from_the_directories_with_photos() {
        let dir = tempfile::tempdir().unwrap();
        let v = || vec![version(0, 1, &[])];
        filled(dir.path(), vec![
            item(1, 1, "/photos/top.ARW", v()),
            item(2, 2, "/photos/2024/a.ARW", v()),
            item(3, 3, "/photos/2024/june/b.ARW", v()),
            item(4, 4, "/photos/2024b/c.ARW", v()),
            item(5, 5, "/photos/.hidden/d.ARW", v()),
            item(6, 6, "/photos/trips/europe/paris/e.ARW", v()),
        ]);
        let cfg = reader_config();
        let root = subfolders(dir.path(), &cfg, Path::new("/mnt/photos"), &Overrides::default()).unwrap();
        assert_eq!(
            root,
            vec![
                (PathBuf::from("/mnt/photos/2024"), true),
                (PathBuf::from("/mnt/photos/2024b"), false),
                (PathBuf::from("/mnt/photos/trips"), true),
            ]
        );
        let year = subfolders(dir.path(), &cfg, Path::new("/mnt/photos/2024"), &Overrides::default()).unwrap();
        assert_eq!(year, vec![(PathBuf::from("/mnt/photos/2024/june"), false)]);
        // a folder the copy knows nothing under: the caller reads the files
        assert!(subfolders(dir.path(), &cfg, Path::new("/mnt/photos/2024/june"), &Overrides::default()).is_none());
        assert!(subfolders(dir.path(), &cfg, Path::new("/mnt/photos/2023"), &Overrides::default()).is_none());
    }

    fn stamp(catalog: &str, high_water: Option<i64>, complete: bool) -> Stamp {
        Stamp { catalog_id: catalog.into(), high_water, complete }
    }

    fn status(catalog: Option<&str>, high_water: Option<i64>) -> Probe {
        Probe::Status { catalog_id: catalog.map(str::to_owned), high_water }
    }

    #[test]
    fn the_folder_read_plan_covers_every_branch() {
        let current = stamp("c", Some(5), true);
        // no rows: today's server listing
        assert_eq!(plan(None, &status(Some("c"), Some(5))), Plan::Server);
        assert_eq!(plan(None, &Probe::Unreachable), Plan::Server);
        // the server confirms the copy: final, no catalog request
        assert_eq!(plan(Some(&current), &status(Some("c"), Some(5))), Plan::Mirror { local_copy: false });
        // a newer high-water mark, another catalog or a copy still catching up
        assert_eq!(plan(Some(&current), &status(Some("c"), Some(6))), Plan::Server);
        assert_eq!(plan(Some(&current), &status(Some("d"), Some(5))), Plan::Server);
        assert_eq!(plan(Some(&stamp("c", Some(5), false)), &status(Some("c"), Some(5))), Plan::Server);
        // an old server cannot confirm anything
        assert_eq!(plan(Some(&current), &status(None, None)), Plan::Server);
        assert_eq!(plan(Some(&stamp("snapshot", None, true)), &status(None, None)), Plan::Server);
        // no answer: the copy stands, marked as the local copy
        assert_eq!(plan(Some(&current), &Probe::Unreachable), Plan::Mirror { local_copy: true });
        assert_eq!(plan(Some(&stamp("c", None, false)), &Probe::Unreachable), Plan::Mirror { local_copy: true });
    }

    #[test]
    fn the_probe_reads_the_status_and_gives_up_on_a_dead_server() {
        let server = Fake::new(|_| (200, json!({"catalog_id": "c", "high_water": 5})));
        let mut api = config(&server.url).client(Some("key")).unwrap();
        assert_eq!(
            probe_with(&mut api, PROBE_TIMEOUT),
            Probe::Status { catalog_id: Some("c".into()), high_water: Some(5) }
        );
        let old = Fake::new(|_| (404, json!({})));
        let mut api = config(&old.url).client(Some("key")).unwrap();
        assert_eq!(probe_with(&mut api, PROBE_TIMEOUT), Probe::Status { catalog_id: None, high_water: None });
        let broken = Fake::new(|_| (500, json!({})));
        let mut api = config(&broken.url).client(Some("key")).unwrap();
        assert_eq!(probe_with(&mut api, PROBE_TIMEOUT), Probe::Unreachable);
        let mut api = config("http://127.0.0.1:1").client(Some("key")).unwrap();
        assert_eq!(probe_with(&mut api, PROBE_TIMEOUT), Probe::Unreachable);
    }

    #[test]
    fn changed_directories_become_local_ones_and_are_capped() {
        let cfg = reader_config();
        let dirs: BTreeSet<String> =
            ["/photos", "/photos/2024", "/photos/2024/june", "/elsewhere"].iter().map(|d| d.to_string()).collect();
        let (list, all) = local_dirs(&cfg, &dirs, 10);
        assert_eq!(list, vec!["/mnt/photos", "/mnt/photos/2024", "/mnt/photos/2024/june"]);
        assert!(!all);
        let (list, all) = local_dirs(&cfg, &dirs, 2);
        assert_eq!(list.len(), 2);
        assert!(all);
        let (list, all) = local_dirs(&cfg, &BTreeSet::new(), 2);
        assert!(list.is_empty() && !all);
    }

    #[test]
    fn a_committed_page_reports_each_changed_directory_once_and_no_lock_is_held() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = Arc::new(mirror());
        let heard = Arc::new(Mutex::new(Vec::new()));
        let (sink, probe) = (heard.clone(), m.clone());
        m.set_events(move |dirs, all| {
            // the state lock is free while the sync thread emits
            assert!(probe.state.try_lock().is_ok());
            sink.lock().unwrap().push((dirs, all));
        });
        let v = || vec![version(0, 1, &[])];
        let changed = m
            .apply_delta(
                &mut w.conn,
                "/photos",
                &items(vec![
                    item(1, 1, "/photos/a.ARW", v()),
                    item(2, 2, "/photos/b.ARW", v()),
                    item(3, 3, "/photos/2024/c.ARW", v()),
                    tombstone(4, 4, "missing", "/photos/2024/d.ARW"),
                ]),
                (4, 4),
                10,
                true,
                0,
            )
            .ok()
            .unwrap();
        assert_eq!(changed.len(), 2);
        m.announce(&reader_config(), &changed);
        m.announce(&reader_config(), &BTreeSet::new());
        let heard = heard.lock().unwrap();
        assert_eq!(*heard, vec![(vec!["/mnt/photos".to_owned(), "/mnt/photos/2024".to_owned()], false)]);
    }

    #[test]
    fn our_own_saves_coming_back_do_not_report_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let m = mirror();
        let cfg = reader_config();
        let row = |id: i64, seq: i64, name: &str, sidecar: &str, edited: bool, rating: u8| {
            let mut v = version(0, rating, &["b", "a"]);
            v["edited"] = json!(edited);
            let mut i = item(id, seq, &format!("/photos/{name}"), vec![v]);
            i["sidecars"] = json!(sidecar);
            i
        };
        let mut seq = 0;
        let mut page = |values: Vec<Value>| {
            seq += 1;
            m.apply_delta(&mut w.conn, "/photos", &items(values), (seq, 1), 10, true, 0).ok().unwrap().len()
        };
        let edited = || FieldOverride { edited: Some(true), ..Default::default() };
        assert_eq!(page(vec![row(1, 1, "a.ARW", "1", false, 1), row(2, 1, "b.ARW", "1", false, 1)]), 1);
        // a save, reported twice: the second time its override has gone
        m.fields_changed(&cfg, Path::new("/mnt/photos/a.ARW"), 0, edited());
        assert_eq!(page(vec![row(1, 2, "a.ARW", "2", true, 1)]), 0);
        assert!(m.snapshot().is_empty());
        assert_eq!(page(vec![row(1, 3, "a.ARW", "3", true, 1)]), 0);
        // a rating from elsewhere shows, on that photo too
        assert_eq!(page(vec![row(1, 4, "a.ARW", "4", true, 5)]), 1);
        // an edit from elsewhere changes only the sidecar
        assert_eq!(page(vec![row(2, 5, "b.ARW", "2", false, 1)]), 1);
        // a rating of ours the server never took: another's, reported long
        // after it, shows once ours gives way
        m.with_overrides(|o| o.note_fields("/photos/a.ARW", 0, rated(3), Instant::now() - Duration::from_secs(90)));
        assert_eq!(page(vec![row(1, 6, "a.ARW", "5", true, 2)]), 1);
        assert!(m.snapshot().is_empty());
        // ours still stands over a stale report, and a change of another field shows beside it
        m.fields_changed(&cfg, Path::new("/mnt/photos/a.ARW"), 0, rated(4));
        assert_eq!(page(vec![row(1, 7, "a.ARW", "6", true, 2)]), 0);
        assert_eq!(page(vec![row(1, 8, "a.ARW", "7", false, 2)]), 1);
        // the same row again, and a photo that went
        assert_eq!(page(vec![row(2, 9, "b.ARW", "2", false, 1)]), 0);
        assert_eq!(page(vec![tombstone(2, 10, "deleted", "/photos/b.ARW")]), 1);
    }

    // ---- local overrides ----

    fn mirror_in(dir: &Path) -> Arc<Mirror> {
        Arc::new(Mirror::new(dir.to_path_buf(), || Duration::from_secs(60)))
    }

    fn rated(rating: u8) -> FieldOverride {
        FieldOverride { rating: Some(rating), ..Default::default() }
    }

    // (file, version, rating) of a recursive read of the whole mapped folder
    fn listed(dir: &Path, overrides: &Overrides) -> Vec<(String, u32, u8)> {
        folder(dir, &reader_config(), Path::new("/mnt/photos"), true, overrides)
            .unwrap()
            .images
            .iter()
            .map(|i| (i.path.trim_start_matches("/mnt/photos/").to_owned(), i.version, i.rating))
            .collect()
    }

    fn two() -> Vec<Value> {
        vec![
            item(1, 1, "/photos/a.ARW", vec![version(0, 1, &["x"])]),
            item(2, 2, "/photos/b.ARW", vec![version(0, 2, &[]), version(1, 3, &[])]),
            item(3, 3, "/photos/c.ARW", vec![version(0, 3, &[])]),
            item(4, 4, "/photos/2024/d.ARW", vec![version(0, 4, &[])]),
        ]
    }

    #[test]
    fn a_folder_read_shows_every_kind_of_override() {
        let dir = tempfile::tempdir().unwrap();
        filled(dir.path(), two());
        let m = mirror_in(dir.path());
        assert_eq!(listed(dir.path(), &m.snapshot()).len(), 5);
        m.note_fields(
            "/photos/a.ARW",
            0,
            FieldOverride { rating: Some(5), keywords: Some(vec!["k".into()]), ..Default::default() },
        );
        m.note_gone("/photos/c.ARW");
        m.note_version_removed("/photos/b.ARW", 1);
        let source = read_photo(&open_reader(dir.path()).unwrap(), "/photos/a.ARW").unwrap().unwrap();
        m.note_added("/photos/2024/new.ARW", source);
        let all = listed(dir.path(), &m.snapshot());
        let names: Vec<_> = all.iter().map(|(n, v, r)| (n.as_str(), *v, *r)).collect();
        assert_eq!(names, [
            ("2024/d.ARW", 0, 4),
            ("2024/new.ARW", 0, 1),
            ("a.ARW", 0, 5),
            ("b.ARW", 0, 2),
        ]);
        let images = folder(dir.path(), &reader_config(), Path::new("/mnt/photos"), true, &m.snapshot()).unwrap().images;
        assert_eq!(images.iter().find(|i| i.filename == "a.ARW").unwrap().keywords, ["k"]);
        // the copy added in carries its source's keywords
        assert_eq!(images.iter().find(|i| i.filename == "new.ARW").unwrap().keywords, ["x"]);
        // one folder, not recursive: only what is in it
        let top = folder(dir.path(), &reader_config(), Path::new("/mnt/photos"), false, &m.snapshot()).unwrap();
        assert_eq!(names_of(&top), ["a.ARW", "b.ARW"]);
        let year = folder(dir.path(), &reader_config(), Path::new("/mnt/photos/2024"), false, &m.snapshot()).unwrap();
        assert_eq!(names_of(&year), ["d.ARW", "new.ARW"]);
    }

    fn names_of(listing: &MirrorListing) -> Vec<String> {
        listing.images.iter().map(|i| i.filename.clone()).collect()
    }

    #[test]
    fn subfolders_follow_what_was_moved_in_and_out() {
        let dir = tempfile::tempdir().unwrap();
        filled(dir.path(), vec![
            item(1, 1, "/photos/top.ARW", vec![version(0, 1, &[])]),
            item(2, 2, "/photos/2024/a.ARW", vec![version(0, 1, &[])]),
            item(3, 3, "/photos/2024/b.ARW", vec![version(0, 1, &[])]),
        ]);
        let m = mirror_in(dir.path());
        let root = Path::new("/mnt/photos");
        let read = |m: &Mirror| subfolders(dir.path(), &reader_config(), root, &m.snapshot());
        assert_eq!(read(&m).unwrap(), vec![(PathBuf::from("/mnt/photos/2024"), false)]);
        // one of two leaves, the folder stays; both go, it goes
        m.note_gone("/photos/2024/a.ARW");
        assert_eq!(read(&m).unwrap().len(), 1);
        m.note_gone("/photos/2024/b.ARW");
        assert!(read(&m).is_none());
        // a photo moved into a new folder makes it
        let source = read_photo(&open_reader(dir.path()).unwrap(), "/photos/top.ARW").unwrap().unwrap();
        m.note_added("/photos/2025/x/new.ARW", source);
        assert_eq!(read(&m).unwrap(), vec![(PathBuf::from("/mnt/photos/2025"), true)]);
    }

    #[test]
    fn the_callers_tell_the_copy_in_local_paths() {
        let dir = tempfile::tempdir().unwrap();
        filled(dir.path(), two());
        let m = mirror_in(dir.path());
        let heard = Arc::new(Mutex::new(Vec::new()));
        let (sink, probe) = (heard.clone(), m.clone());
        m.set_events(move |dirs, all| {
            // neither leaf lock is held while the page is told
            assert!(probe.state.try_lock().is_ok() && probe.overrides.try_lock().is_ok());
            sink.lock().unwrap().push((dirs, all));
        });
        let cfg = reader_config();
        let p = |name: &str| PathBuf::from(format!("/mnt/photos/{name}"));
        // rating
        m.fields_changed(&cfg, &p("a.ARW"), 0, rated(5));
        // a move into a folder, a copy, a rename (a move to a new name)
        m.file_placed(&cfg, &p("b.ARW"), &p("2025/b.ARW"), true);
        m.file_placed(&cfg, &p("c.ARW"), &p("2025/c-copy.ARW"), false);
        m.file_placed(&cfg, &p("2024/d.ARW"), &p("2024/renamed.ARW"), true);
        // a source the copy knows nothing about adds nothing; a path outside the mapped folder is not ours
        m.file_placed(&cfg, &p("nope.ARW"), &p("2025/nope.ARW"), true);
        m.file_gone(&cfg, Path::new("/elsewhere/z.ARW"));
        m.fields_changed(&cfg, Path::new("/elsewhere/z.ARW"), 0, rated(1));
        // a virtual copy made and one removed
        let made = crate::morf_photo::library_image(
            &p("a.ARW"), "a.ARW", &read_photo(&open_reader(dir.path()).unwrap(), "/photos/a.ARW").unwrap().unwrap().exif,
            { let mut v = crate::mirror_overrides::tests::version(2, 4); v.copy = true; v },
        ).unwrap();
        m.copy_created(&cfg, &made);
        m.copy_removed(&cfg, &p("2025/b.ARW"), 1);
        let all = listed(dir.path(), &m.snapshot());
        let names: Vec<_> = all.iter().map(|(n, v, r)| (n.as_str(), *v, *r)).collect();
        assert_eq!(names, [
            ("2024/renamed.ARW", 0, 4),
            ("2025/b.ARW", 0, 2),
            ("2025/c-copy.ARW", 0, 3),
            ("a.ARW", 0, 5),
            ("a.ARW", 2, 4),
            ("c.ARW", 0, 3),
        ]);
        let heard = heard.lock().unwrap();
        // every call that added or removed a photo told the open folders where;
        // the rating, which the page shows already, did not
        assert_eq!(heard.len(), 6);
        assert_eq!(heard[0], (vec!["/mnt/photos".to_owned(), "/mnt/photos/2025".to_owned()], false));
        // a copy adds a photo only where it lands
        assert_eq!(heard[1].0, vec!["/mnt/photos/2025".to_owned()]);
    }

    #[test]
    fn a_reset_clears_every_override() {
        let m = mirror();
        m.note_fields("/photos/a.ARW", 0, rated(3));
        m.note_gone("/photos/b.ARW");
        assert_eq!(m.snapshot().len(), 2);
        m.request_reset();
        assert!(m.snapshot().is_empty());
        // the same when the sync thread finds the identity changed
        m.note_gone("/photos/b.ARW");
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open_conn(&dir.path().join(FILE)).unwrap();
        assert!(ensure_identity(&mut conn, "http://nas", "/photos").unwrap());
        assert!(!ensure_identity(&mut conn, "http://nas", "/photos").unwrap());
    }

    #[test]
    fn notes_and_snapshots_never_wait_for_the_state_lock() {
        let m = mirror_in(&std::env::temp_dir());
        let held = m.clone();
        let (locked, release) = std::sync::mpsc::channel();
        let (done, finished) = std::sync::mpsc::channel();
        let holder = thread::spawn(move || {
            let _guard = held.state.lock().unwrap();
            locked.send(()).unwrap();
            let _ = finished.recv_timeout(Duration::from_secs(10));
        });
        release.recv().unwrap();
        let source = PhotoRow { exif: crate::mirror_overrides::tests::exif(), versions: vec![crate::mirror_overrides::tests::version(0, 1)] };
        m.note_fields("/photos/a.ARW", 0, rated(1));
        m.note_gone("/photos/b.ARW");
        m.note_added("/photos/c.ARW", source);
        m.note_version_removed("/photos/d.ARW", 1);
        let cfg = reader_config();
        m.file_gone(&cfg, Path::new("/mnt/photos/e.ARW"));
        let seen = m.snapshot();
        assert_eq!(seen.len(), 5);
        // a reader works from the copy of the overrides alone
        assert!(folder(&std::env::temp_dir(), &cfg, Path::new("/mnt/photos"), true, &seen).is_none());
        done.send(()).unwrap();
        holder.join().unwrap();
        // and the other way: the status does not wait for a lock on the overrides
        let held = m.clone();
        let (locked, release) = std::sync::mpsc::channel();
        let (done, finished) = std::sync::mpsc::channel();
        let holder = thread::spawn(move || {
            held.with_overrides(|_| {
                locked.send(()).unwrap();
                let _ = finished.recv_timeout(Duration::from_secs(10));
            });
        });
        release.recv().unwrap();
        let _ = m.status();
        m.kick();
        done.send(()).unwrap();
        holder.join().unwrap();
    }

    #[cfg(debug_assertions)]
    #[test]
    #[should_panic(expected = "never nested")]
    fn nesting_the_two_leaf_locks_is_caught_in_debug_builds() {
        let m = mirror();
        m.with_overrides(|_| m.with_state(|_| ()));
    }

    #[cfg(debug_assertions)]
    #[test]
    #[should_panic(expected = "never nested")]
    fn nesting_them_the_other_way_is_caught_too() {
        let m = mirror();
        m.with_state(|_| m.with_overrides(|_| ()));
    }

    #[test]
    fn a_rating_shows_before_the_server_catches_up_and_goes_when_it_has() {
        let dir = tempfile::tempdir().unwrap();
        filled(dir.path(), two());
        let mut w = worker(dir.path());
        let m = mirror_in(dir.path());
        let cfg = reader_config();
        let rating_of_a = |ov: &Overrides| listed(dir.path(), ov).iter().find(|(n, ..)| n == "a.ARW").unwrap().2;
        assert_eq!(rating_of_a(&m.snapshot()), 1);
        // the user rates a photo; the folder read has it at once
        m.fields_changed(&cfg, Path::new("/mnt/photos/a.ARW"), 0, rated(4));
        assert_eq!(rating_of_a(&m.snapshot()), 4);
        assert_eq!(rating_of_a(&Overrides::default()), 1, "the mirror itself still has the server's value");
        // the server re-indexes something else of the photo (its keywords): not ours yet
        apply(&m, &mut w.conn, vec![item(1, 10, "/photos/a.ARW", vec![version(0, 1, &["y"])])], (10, 1), true);
        assert_eq!(m.snapshot().len(), 1);
        assert_eq!(rating_of_a(&m.snapshot()), 4);
        // a photo the user did not touch changes: the override stays
        apply(&m, &mut w.conn, vec![item(2, 11, "/photos/b.ARW", vec![version(0, 2, &[])])], (11, 2), true);
        assert_eq!(m.snapshot().len(), 1);
        // the feed delivers the same value: the override is dropped, the server's row shows
        apply(&m, &mut w.conn, vec![item(1, 12, "/photos/a.ARW", vec![version(0, 4, &["y"])])], (12, 1), true);
        assert!(m.snapshot().is_empty());
        assert_eq!(rating_of_a(&m.snapshot()), 4);
    }

    #[test]
    fn a_move_is_gone_and_added_until_the_feed_reports_both() {
        let dir = tempfile::tempdir().unwrap();
        filled(dir.path(), two());
        let mut w = worker(dir.path());
        let m = mirror_in(dir.path());
        let cfg = reader_config();
        m.file_placed(&cfg, Path::new("/mnt/photos/c.ARW"), Path::new("/mnt/photos/2025/c.ARW"), true);
        assert_eq!(m.snapshot().len(), 2);
        // the feed reports the old path missing: its override goes, the new one stays
        apply(&m, &mut w.conn, vec![tombstone(3, 20, "missing", "/photos/c.ARW")], (20, 3), true);
        assert_eq!(m.snapshot().paths(), ["/photos/2025/c.ARW"]);
        assert!(listed(dir.path(), &m.snapshot()).iter().any(|(n, ..)| n == "2025/c.ARW"));
        apply(&m, &mut w.conn, vec![item(9, 21, "/photos/2025/c.ARW", vec![version(0, 3, &[])])], (21, 9), true);
        assert!(m.snapshot().is_empty());
        let all = listed(dir.path(), &m.snapshot());
        assert!(all.iter().any(|(n, ..)| n == "2025/c.ARW") && !all.iter().any(|(n, ..)| n == "c.ARW"));
    }

    #[test]
    fn expiry_runs_in_the_sync_threads_cycle_by_age() {
        let m = mirror();
        m.note_gone("/photos/a.ARW");
        m.with_overrides(|o| o.expire_age(Instant::now()));
        assert_eq!(m.snapshot().len(), 1);
        m.with_overrides(|o| o.expire_age(Instant::now() + crate::mirror_overrides::MAX_AGE * 2));
        assert!(m.snapshot().is_empty());
    }

    // ---- overrides over the server's own listing ----

    fn served(path: &str, number: u32, rating: u8) -> LibraryImage {
        let local = Path::new("/mnt").join(path.trim_start_matches('/'));
        let name = local.file_name().unwrap().to_str().unwrap().to_owned();
        library_image(&local, &name, &crate::mirror_overrides::tests::exif(),
                      crate::mirror_overrides::tests::version(number, rating)).unwrap()
    }

    fn overlaid(images: Vec<LibraryImage>, overrides: &Overrides, recursive: bool) -> Vec<(String, u32, u8)> {
        let scope = Path::new("/mnt/photos");
        let in_scope = |p: &Path| p.starts_with(scope) && (recursive || p.parent() == Some(scope));
        let mut images = images;
        let mut seen = HashSet::new();
        apply_to_images(&mut images, &reader_config(), overrides, &mut seen, &in_scope);
        images.extend(added_outside(&reader_config(), overrides, &seen, &in_scope));
        let mut out: Vec<_> = images
            .iter()
            .map(|i| (i.path.trim_start_matches("/mnt/photos/").to_owned(), i.version, i.rating))
            .collect();
        out.sort();
        out
    }

    #[test]
    fn the_servers_listing_gets_the_overrides_too() {
        let dir = tempfile::tempdir().unwrap();
        let m = mirror_in(dir.path());
        let listing = || vec![
            served("/photos/a.ARW", 0, 1),
            served("/photos/b.ARW", 0, 2),
            served("/photos/b.ARW", 1, 3),
            served("/photos/c.ARW", 0, 3),
        ];
        assert_eq!(overlaid(listing(), &m.snapshot(), true).len(), 4);
        // fields replace, with the capture time and keywords
        m.note_fields("/photos/a.ARW", 0, FieldOverride {
            rating: Some(5), keywords: Some(vec!["k".into()]), taken_at: Some("2027-01-02T03:04:05".into()),
            ..Default::default()
        });
        let mut images = listing();
        let mut seen = HashSet::new();
        apply_to_images(&mut images, &reader_config(), &m.snapshot(), &mut seen, &|_| true);
        let a = images.iter().find(|i| i.filename == "a.ARW").unwrap();
        assert_eq!((a.rating, a.keywords.clone()), (5, vec!["k".to_owned()]));
        assert_eq!(a.exif.capture_time_raw, "2027-01-02T03:04:05");
        assert_eq!(a.exif.datetime, "2027:01:02 03:04:05");
        // gone leaves; a removed version leaves alone
        m.note_gone("/photos/c.ARW");
        m.note_version_removed("/photos/b.ARW", 1);
        let got = overlaid(listing(), &m.snapshot(), true);
        assert_eq!(got, [("a.ARW".to_owned(), 0, 5), ("b.ARW".to_owned(), 0, 2)]);
        // a virtual copy made and not indexed yet
        m.note_version_added("/photos/a.ARW", crate::mirror_overrides::tests::version(1, 4));
        assert!(overlaid(listing(), &m.snapshot(), true).contains(&("a.ARW".to_owned(), 1, 4)));
    }

    #[test]
    fn added_photos_come_in_only_inside_the_scope() {
        let dir = tempfile::tempdir().unwrap();
        let m = mirror_in(dir.path());
        let row = || PhotoRow {
            exif: crate::mirror_overrides::tests::exif(),
            versions: vec![crate::mirror_overrides::tests::version(0, 4)],
        };
        m.note_added("/photos/new.ARW", row());
        m.note_added("/photos/2024/deep.ARW", row());
        m.note_added("/elsewhere/out.ARW", row());
        m.note_added("/photos/notes.txt", row());
        let flat = overlaid(vec![served("/photos/a.ARW", 0, 1)], &m.snapshot(), false);
        assert_eq!(flat, [("a.ARW".to_owned(), 0, 1), ("new.ARW".to_owned(), 0, 4)]);
        let deep = overlaid(vec![served("/photos/a.ARW", 0, 1)], &m.snapshot(), true);
        assert_eq!(deep.len(), 3);
        assert!(deep.contains(&("2024/deep.ARW".to_owned(), 0, 4)));
        // one the server already lists is rebuilt from the override, not repeated
        let again = overlaid(vec![served("/photos/new.ARW", 0, 1)], &m.snapshot(), false);
        assert_eq!(again, [("new.ARW".to_owned(), 0, 4)]);
    }

    #[test]
    fn mirror_preserves_exposure_program_metering_mode_and_sensor_dimensions() {
        let dir = tempfile::tempdir().unwrap();
        let row = serde_json::json!({
            "id": 7,
            "seq": 1,
            "state": "present",
            "path": "/photos/2026/a.RAF",
            "directory": "/photos/2026",
            "filename": "a.RAF",
            "extension": ".raf",
            "kind": "RAW",
            "make": "FUJIFILM",
            "model": "X-T5",
            "original_width": 1920,
            "original_height": 1280,
            "exposure_program": "Aperture-priority AE",
            "metering_mode": "Multi-segment",
            "sensor_width": 4936,
            "sensor_height": 3296,
            "versions": [{
                "version": 0, "copy": false, "rating": 3, "rejected": false,
                "labels": 0, "edited": false, "keywords": []
            }]
        });
        filled(dir.path(), vec![row]);
        let listing = folder(dir.path(), &reader_config(), Path::new("/mnt/photos/2026"), false, &Overrides::default()).unwrap();
        assert_eq!(listing.images.len(), 1);
        let exif = &listing.images[0].exif;
        assert_eq!(exif.exposure_program, "Aperture-priority AE");
        assert_eq!(exif.metering_mode, "Multi-segment");
        assert_eq!((exif.file_width, exif.file_height), (1920, 1280));
        assert_eq!((exif.sensor_width, exif.sensor_height), (4936, 3296));
    }
}
