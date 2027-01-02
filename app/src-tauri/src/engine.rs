// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the darktable-engine child process: one JSON request per line on its stdin,
// one JSON reply per line on its stdout
use crate::settings::Settings;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

// where an engine on a copy of darktable's data keeps AI Denoise's planes:
// the app's, set by `immage process` and `immage mcp` (cli_process.rs,
// share_aidenoise_cache) before they start one
pub(crate) static AIDENOISE_CACHE: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

pub struct Engine {
    conn: Arc<Conn>,
    link: Arc<Link>,
    // replies to request(), in order; read_stdout passes them on
    replies: Receiver<Value>,
    perf: Arc<Perf>,
    cache_trace: bool,
    // last request rid sent (not "id", which render uses for base cancel); ids are never reused
    last_id: u64,
    // the startup probe given up on (started), whose late answer is expected
    probe_id: u64,
    // set once the engine has echoed a rid; old engines never do
    echoes_ids: bool,
    // the arguments to start the engine again with
    bin: PathBuf,
    runtime: PathBuf,
    models: PathBuf,
    // false for one started with --no-sidecars
    sidecars: bool,
    // what the request under way is (AppState::engine), for its soft deadline
    operation: &'static str,
    #[cfg(test)]
    deadline_override: Option<Duration>,
    // set once respawn() has replaced this one, so dropping it is not a quit
    retired: bool,
}

// one engine child and its pipes. a respawn makes a new one with the next epoch
pub struct Conn {
    epoch: u64,
    stdin: Arc<Mutex<ChildStdin>>,
    waiting: Waiting,
    progress: Progress,
    // shared so that a restart can kill the child without the engine lock
    child: Arc<Mutex<Child>>,
    dead: AtomicBool,
    // the engine answered quit_within's request: the open photo is saved
    saved: AtomicBool,
    // set when read_stderr has written the child's last line to the log: a
    // crash's backtrace comes on stderr, after stdout has closed (dead)
    stderr_done: Arc<AtomicBool>,
}

// what outlives a respawn: the current Conn, the counters (never reset, so a
// number from an old epoch cannot meet a new one), whether the app means to
// stop the engine, and where the page hears of the engine's state
pub struct Link {
    current: Mutex<Arc<Conn>>,
    changed: Condvar,
    tags: AtomicU64,
    bases: AtomicU64,
    renders: AtomicU64,
    quitting: AtomicBool,
    // a restart the user asked for: not a crash, and not counted against the limit
    manual: AtomicBool,
    // set once an engine died in OpenCL or the GPU driver (gpu_crash): every
    // later engine of this app session starts without OpenCL
    cpu_only: AtomicBool,
    exited: String,
    events: Mutex<Arc<dyn Fn(Value) + Send + Sync>>,
    library_ids: Mutex<crate::library_ids::LibraryIds>,
    catalog_index: Mutex<Option<Arc<crate::catalog_index::CatalogIndex>>>,
    // when the user last opened, rendered or browsed photos (mark_active), in ms after `started`
    // (0: the app's start). background work that may hold the engine's
    // import for long, as Smart search reading a network drive, waits for
    // a quiet spell (Tagged::quiet_for)
    started: Instant,
    active_ms: AtomicU64,
    // drives the engine reported held (engine/drives.c), by mount, and when:
    // a hint for HOLD_HINT, so their photos fail at once rather than wait on
    // the engine; the engine stays the one to ask after that. LOCK ORDER: a
    // leaf, taken while the Engine mutex or a photo's import gate may be held,
    // with nothing taken under it and no I/O inside
    holds: Holds,
    // network drives found slow, and those with a background import under
    // way (Slow). LOCK ORDER: leaves, as `holds`
    slow: Slow,
}

#[derive(Default)]
struct Holds(Mutex<HashMap<String, Instant>>);

impl Holds {
    // a reply's "held" drives, kept as a hint
    fn note(&self, reply: &Value, now: Instant) {
        let Some(held) = reply["held"].as_array().filter(|h| !h.is_empty()) else { return };
        let mut holds = self.0.lock().unwrap();
        holds.retain(|_, at| now.duration_since(*at) < HOLD_HINT);
        for m in held.iter().filter_map(Value::as_str) { holds.insert(m.to_string(), now); }
    }

    fn covering(&self, path: &str, now: Instant) -> Option<String> {
        let holds = self.0.lock().unwrap();
        covering(holds.iter().filter(|(_, at)| now.duration_since(**at) < HOLD_HINT).map(|(m, _)| m), path)
    }
}

// a network drive an import took SLOW_IMPORT or more on is slow for
// SLOW_HINT: background work there (Smart search, previews rendered ahead,
// thumbnails off screen) is refused at once, so the one import thread and
// the share are left to what the user waits on. one under FAST_IMPORT ends
// it. and one background import at a time on each network drive, the
// others waiting for its lane (a mutex of its own, taken before the photo's
// import gate and never under it, nor under the Engine mutex). the times are the engine's own (`ms`), not the wait in
// its queue, so a fast drive queued behind a slow one is not marked
#[derive(Default)]
struct Slow {
    until: Mutex<HashMap<String, Instant>>,
    lanes: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

const SLOW_IMPORT: Duration = Duration::from_secs(5);
const FAST_IMPORT: Duration = Duration::from_secs(1);
const SLOW_HINT: Duration = Duration::from_secs(60);

impl Slow {
    fn is_slow(&self, mount: &str, now: Instant) -> bool {
        self.until.lock().unwrap().get(mount).is_some_and(|until| now < *until)
    }

    fn note(&self, mount: &str, took: Duration, now: Instant) {
        let mut until = self.until.lock().unwrap();
        until.retain(|_, u| now < *u);
        if took >= SLOW_IMPORT {
            until.insert(mount.to_string(), now + SLOW_HINT);
        } else if took < FAST_IMPORT {
            until.remove(mount);
        }
    }

    // the drive's background lane, to hold for one import
    fn lane(&self, mount: &str) -> Arc<Mutex<()>> {
        self.lanes.lock().unwrap().entry(mount.to_string()).or_default().clone()
    }
}

// the network drive `path` is on, from the mount table alone; None on a
// local disk, which is never marked slow
fn network_mount(path: &str) -> Option<String> {
    let path = Path::new(path);
    crate::volumes::on_network(path).then(|| crate::volumes::mount_identity(path)).flatten()
}

// the error for background work refused on a slow drive. the page never
// shows it: a thumbnail keeps its placeholder until asked for again, and
// Smart search tries the photo at a later pass
pub fn busy(mount: &str) -> String {
    format!("{mount} is slow: background work there waits")
}

// how long a drive the engine reported held is taken as still held
const HOLD_HINT: Duration = Duration::from_secs(10);

// begins the error for a file whose import answered with no photo at all: a
// format this build cannot open (a GIF on some systems), not a missing version
pub(crate) const UNOPENABLE: &str = "the engine cannot open ";
// Engine::request's error for a cached photo not imported yet: the caller
// imports it with the engine lock let go (Tagged::resolve) and asks again
pub const NEEDS_IMPORT: &str = "cached photo not imported yet";

// The stage at which a request failed. The existing string-returning request
// APIs remain as compatibility wrappers; geotag uses these phases so it never
// has to guess whether a write occurred from an error message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RequestPhase {
    // Import, drive, or validation work before the location request is sent.
    Resolve,
    // A resolve failure for which the existing retry policy may try again.
    ResolveRestart,
    // The requested path+version and handle/real id do not agree.
    Identity,
    // The requested engine epoch no longer matches.
    Epoch,
    // The cached photo must be imported before another attempt.
    NeedsImport,
    // Writing the request may have partially reached the engine.
    Write,
    // The request was sent, but its reply was lost or the engine exited.
    Reply,
    // A reply was readable but violated the request/reply protocol.
    Protocol,
    // The engine returned an explicit error reply, without a structured
    // location outcome or rollback value.
    Refused,
    // A reply arrived, but the caller's reply callback failed.
    Callback,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RequestError {
    phase: RequestPhase,
    message: String,
}

impl RequestError {
    pub(crate) fn new(phase: RequestPhase, message: impl Into<String>) -> Self {
        Self { phase, message: message.into() }
    }

    pub(crate) fn phase(&self) -> RequestPhase {
        self.phase
    }

    pub(crate) fn message(&self) -> &str {
        &self.message
    }
}

impl From<RequestError> for String {
    fn from(error: RequestError) -> Self {
        error.message
    }
}

impl std::fmt::Display for RequestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

fn check_request_identity(
    req: &Value,
    identity: Option<&crate::library_ids::Photo>,
) -> Result<(), RequestError> {
    let Some(expected) = identity else { return Ok(()) };
    if req.get("path").and_then(Value::as_str) == Some(expected.path.as_str())
        && req.get("version").and_then(Value::as_i64) == Some(expected.version)
    {
        Ok(())
    } else {
        Err(RequestError::new(
            RequestPhase::Identity,
            crate::library_ids::location_id_message(
                crate::library_ids::LocationIdError::Mismatch,
                expected,
            ),
        ))
    }
}

// the error for a photo on a drive that is not answering, as the folder
// read words it (library_cmds.rs, open_folder)
pub fn not_answering(at: &str) -> String {
    format!("{at} is not answering: its drive or network share may be disconnected")
}

// the mount among `holds` that `path` is on, by whole components
fn covering<'a>(holds: impl Iterator<Item = &'a String>, path: &str) -> Option<String> {
    let sep = |c: char| c == '/' || (cfg!(windows) && c == '\\');
    holds.filter(|m| {
        let m = m.trim_end_matches(sep);
        !m.is_empty() && path.len() >= m.len() && path.is_char_boundary(m.len())
            && if cfg!(windows) { path[..m.len()].eq_ignore_ascii_case(m) } else { &path[..m.len()] == m }
            && path[m.len()..].chars().next().is_none_or(sep)
    }).max_by_key(|m| m.len()).cloned()
}

impl Link {
    fn new(conn: Arc<Conn>, runtime: &Path) -> Arc<Self> {
        Arc::new(Link {
            current: Mutex::new(conn),
            changed: Condvar::new(),
            tags: AtomicU64::new(0),
            bases: AtomicU64::new(0),
            renders: AtomicU64::new(0),
            quitting: AtomicBool::new(false),
            manual: AtomicBool::new(false),
            cpu_only: AtomicBool::new(false),
            exited: format!("the engine exited; see {}", runtime.join("engine.log").display()),
            events: Mutex::new(Arc::new(|_| {})),
            library_ids: Mutex::new(Default::default()),
            catalog_index: Mutex::new(None),
            started: Instant::now(),
            active_ms: AtomicU64::new(0),
            holds: Holds::default(),
            slow: Slow::default(),
        })
    }

    fn current(&self) -> Arc<Conn> {
        self.current.lock().unwrap().clone()
    }

    fn held(&self, path: &str) -> Option<String> {
        self.holds.covering(path, Instant::now())
    }

    fn install(&self, conn: Arc<Conn>) {
        let mut current = self.current.lock().unwrap();
        self.library_ids.lock().unwrap().restart();
        *current = conn;
        self.changed.notify_all();
    }

    fn after_success(&self, req: &Value, reply: &Value) {
        let affected = self.note_ids(req, reply);
        self.update_catalog_index(affected);
    }

    // what the request changed of the photos' ids, and which is open: in the
    // engine's order, so under the Engine mutex
    pub(crate) fn note_ids(&self, req: &Value, reply: &Value) -> Vec<(crate::library_ids::Photo, bool)> {
        self.library_ids.lock().unwrap().changed(req, reply)
    }

    // the search cache's SQLite work for those photos, once the Engine mutex
    // is let go (AppState::request)
    pub(crate) fn update_catalog_index(&self, affected: Vec<(crate::library_ids::Photo, bool)>) {
        if affected.is_empty() { return; }
        let cache=self.catalog_index.lock().unwrap().clone();
        if let Some(cache)=cache {
            let updates: Vec<(String, String, bool)> = affected.into_iter().map(|(photo, removed)| {
                let key = if photo.version == 0 { String::new() } else { format!("version:{}", photo.version) };
                (photo.path, key, removed)
            }).collect();
            if let Err(e) = cache.apply_updates(updates) {
                eprintln!("search cache metadata update: {e}");
            }
        }
    }

    pub fn set_events(&self, f: impl Fn(Value) + Send + Sync + 'static) {
        *self.events.lock().unwrap() = Arc::new(f);
    }

    pub fn emit(&self, event: Value) {
        let f = self.events.lock().unwrap().clone();
        f(event);
    }

    pub fn quitting(&self) -> bool {
        self.quitting.load(Ordering::SeqCst)
    }

    // the app is stopping the engine for good: no respawn after this
    fn begin_quit(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        // the lock orders this after a waiter's check, so no wake-up is missed
        drop(self.current.lock().unwrap());
        self.changed.notify_all();
    }

    // blocks until the current engine has gone, and returns its epoch; None
    // once the app is quitting
    pub fn wait_dead(&self) -> Option<u64> {
        let mut cur = self.current.lock().unwrap();
        loop {
            if self.quitting() {
                return None;
            }
            if cur.dead.load(Ordering::SeqCst) {
                return Some(cur.epoch);
            }
            cur = self.changed.wait(cur).unwrap();
        }
    }

    // a restart on request: kills the engine, whatever it is doing, and the
    // supervisor starts another. needs no engine lock
    pub fn restart(&self) {
        self.manual.store(true, Ordering::SeqCst);
        let conn = self.current();
        let _ = conn.child.lock().unwrap().kill();
    }

    // the app is about to go: the engine saves the open photo, with at most
    // `limit` for it. without the engine lock, which a long request may hold.
    // returns once the engine answers and does not wait for its dt_cleanup(),
    // which can hang (Engine::quit). "answered" is not "saved": the engine says
    // ok even when the sidecar cannot be written
    pub fn quit_within(&self, limit: Duration) {
        self.begin_quit();
        let conn = self.current();
        let over = || conn.saved.load(Ordering::SeqCst) || conn.dead.load(Ordering::SeqCst);
        if over() {
            return;
        }
        // a write can block behind another writer or a full pipe
        let (stdin, base) = (conn.stdin.clone(), self.bases.load(Ordering::SeqCst));
        std::thread::spawn(move || {
            if let Ok(mut stdin) = stdin.lock() {
                let _ = writeln!(stdin, "{}", json!({ "cmd": "cancel_base", "id": base }))
                    .and_then(|_| writeln!(stdin, "{}", json!({ "cmd": "quit", "rid": QUIT_RID })))
                    .and_then(|_| stdin.flush());
            }
        });
        let until = Instant::now() + limit;
        while !over() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    // whether the last death was asked for with restart()
    pub fn take_manual(&self) -> bool {
        self.manual.swap(false, Ordering::SeqCst)
    }

    // waits, at most `limit`, until the current engine's stderr has all reached
    // the log, so a dead engine's backtrace can be read. polls: no lock is held
    pub fn wait_stderr(&self, limit: Duration) {
        let conn = self.current();
        let until = Instant::now() + limit;
        while !conn.stderr_done.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    // whether engines now start without OpenCL, after a GPU crash
    pub fn cpu_only(&self) -> bool {
        self.cpu_only.load(Ordering::SeqCst)
    }

    // the next engine, and every one after it this session, starts without
    // OpenCL. true when this call made the change
    pub fn set_cpu_only(&self) -> bool {
        !self.cpu_only.swap(true, Ordering::SeqCst)
    }
}

// whether the newest crash in an engine log, after its last start, died in
// OpenCL or a GPU driver: macOS's driver aborts a client whose GPU job runs
// too long (gpusKillClientExt), as an AMD Radeon Pro 5500M did in
// colorequal's process_cl, and the engine restarted into the same kill.
// the backtrace is the one engine/main.c's _crash writes, which Windows
// lacks. only the frames nearest the crash count
pub fn gpu_crash(log: &str) -> bool {
    // "_cl +" is a darktable *_cl function as macOS prints it, "_cl+0x" as glibc does
    const MARKERS: [&str; 16] = ["gpusKillClient", "gpusGenerateCrashLog", "libGPUSupport", "dt_opencl_", "_cl +", "_cl+0x",
                                 "clFinish", "clFlush", "clEnqueue", "OpenCL", "amdocl", "nvopencl",
                                 "libnvidia-opencl", "igdrcl", "AMDRadeon", "AGXMetal"];
    let since = log.rfind("===== engine start").map_or(log, |at| &log[at..]);
    let Some(at) = since.rfind("[engine] crashed, backtrace:") else { return false };
    since[at..].lines().skip(1).take(32).any(|line| MARKERS.iter().any(|m| line.contains(m)))
}

// gpu_crash on the end of the runtime's engine.log: at most its last 256 KB,
// enough for a backtrace of 64 frames and the requests before it
pub fn last_crash_was_gpu(runtime: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(runtime.join("engine.log")) else { return false };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if f.seek(SeekFrom::Start(len.saturating_sub(256 * 1024))).is_err() { return false }
    let mut buf = Vec::new();
    if f.read_to_end(&mut buf).is_err() { return false }
    gpu_crash(&String::from_utf8_lossy(&buf))
}

// at most `max` respawns in `window`: past that the engine is crashing in a
// loop, and the app stops trying
pub struct RestartBudget {
    times: Vec<Instant>,
    max: usize,
    window: Duration,
}

impl RestartBudget {
    pub fn new(max: usize, window: Duration) -> Self {
        Self { times: Vec::new(), max, window }
    }

    // whether a respawn at `now` is allowed; counts it if so
    pub fn allow(&mut self, now: Instant) -> bool {
        let window = self.window;
        self.times.retain(|t| now.duration_since(*t) < window);
        if self.times.len() >= self.max {
            return false;
        }
        self.times.push(now);
        true
    }
}

// how long a request may wait for its reply before the page is told the
// engine is slow, by the operation AppState::engine was given. None: slow
// by nature (a merge, an export, AI, a base render), no deadline
pub fn soft_deadline(op: &str, req: &Value) -> Option<Duration> {
    let secs = if req["base"].as_bool() == Some(true)
        || matches!(op, "base" | "hdr_merge" | "pano_merge" | "engine_respawn" | "engine_quit" | "unpack"
                        | "on_engine_thread" | "positive_export")
        || ["gpu_check", "ai_", "export", "print", "lama_"].iter().any(|p| op.starts_with(p)) {
        return None;
    } else if matches!(op, "render" | "module_state")
        || ["set", "mask", "before", "look"].iter().any(|p| op.starts_with(p)) {
        10
    } else if matches!(op, "open_image" | "save" | "paste_batch") || op.starts_with("close") {
        30
    } else {
        20
    };
    Some(Duration::from_secs(secs))
}

// the requests the engine serves on threads of its own beside its main loop:
// thumbnails (main.c, _thumb_run), folder imports (_import_run),
// background exports (_export_run), AI denoise (_denoise_run) and the AI
// selections' models (_ai_run).
// they are sent and answered while a request holds the engine. each is
// tagged, and read_stdout hands its reply to the caller waiting on that tag.
// they follow the current engine, so a respawn needs no new handle
#[derive(Clone)]
pub struct Tagged {
    link: Arc<Link>,
}

// the tagged requests sent and not yet answered, by tag; None once the
// engine has gone
type Waiting = Arc<Mutex<Option<HashMap<u64, Sender<Value>>>>>;

// what follows a tagged request's progress, by tag: the lines a merge
// writes before its reply (main.c, _merge_step), which have no `ok`
type Progress = Arc<Mutex<HashMap<u64, Box<dyn Fn(&Value) + Send>>>>;

impl Tagged {
    // a tag for the next request, unique for the app's run
    pub fn tag(&self) -> u64 {
        self.link.tags.fetch_add(1, Ordering::SeqCst) + 1
    }

    // blocks until the engine replies
    pub fn cached_photo(&self, path: &str, version: i64) -> i64 {
        self.link.library_ids.lock().unwrap().advertise(path, version)
    }

    // Geotag identity starts with a handle, never the real-id fast path in
    // cached_photo. The handle is revalidated with path+version under the
    // engine lock after the epoch check.
    pub(crate) fn location_handle(
        &self,
        path: &str,
        version: i64,
    ) -> Result<i64, crate::library_ids::LocationIdError> {
        self.link.library_ids.lock().unwrap().location_handle(path, version)
    }

    pub(crate) fn resolve_location_reply(
        &self,
        imgid: i64,
        expected: &crate::library_ids::Photo,
    ) -> Result<i64, crate::library_ids::LocationIdError> {
        self.link.library_ids.lock().unwrap().resolve_location_reply(imgid, expected)
    }

    // Resolve an image id known to the current engine session back to its
    // library identity, including both cached handles and imported ids.
    pub fn known_photo(&self, imgid: i64) -> Option<crate::library_ids::Photo> {
        self.link.library_ids.lock().unwrap().lookup(imgid)
    }

    pub(crate) fn known_versions(&self, path: &str) -> Option<Vec<i64>> {
        self.link.library_ids.lock().ok()?.versions(path)
    }

    pub fn active_photo(&self) -> Option<crate::library_ids::Photo> {
        self.link.library_ids.lock().unwrap().active_photo()
    }

    // the user is at work: opening or rendering a photo (Engine::request),
    // reading a folder or loading thumbnails in the grid or lightbox
    pub fn mark_active(&self) {
        let ms = self.link.started.elapsed().as_millis() as u64;
        self.link.active_ms.fetch_max(ms, Ordering::Relaxed);
    }

    // how long since the user last opened, rendered or browsed photos
    // (mark_active), or since the app started
    // the mount of a drive the engine said is not answering, if `path` is
    // on one: its photos fail at once for a while (Link::holds)
    pub fn held(&self, path: &str) -> Option<String> {
        self.link.held(path)
    }

    // whether `path` is on a network drive found slow (Slow): Smart search
    // leaves it, as for a quiet spell
    pub fn slow(&self, path: &str) -> bool {
        network_mount(path).is_some_and(|m| self.link.slow.is_slow(&m, Instant::now()))
    }

    pub fn quiet_for(&self) -> Duration {
        let at = Duration::from_millis(self.link.active_ms.load(Ordering::Relaxed));
        self.link.started.elapsed().saturating_sub(at)
    }

    // imports the request's cached photos the engine has no id for yet, so
    // that Engine::request finds them (prepare_cached). LOCK ORDER: never
    // with the Engine mutex held, as an import waits on the photo's gate and
    // on the engine's one import thread, behind any slow share's
    pub fn resolve(&self, req: &Value) -> Result<(), String> {
        self.resolve_phased(req, None).map_err(String::from)
    }

    pub(crate) fn resolve_phased(
        &self,
        req: &Value,
        identity: Option<&crate::library_ids::Photo>,
    ) -> Result<(), RequestError> {
        check_request_identity(req, identity)?;
        if let Some(expected) = identity {
            let handle = req.get("imgid").and_then(Value::as_i64)
                .ok_or_else(|| Self::location_error(crate::library_ids::LocationIdError::Mismatch, expected))?;
            let actual = self.link.library_ids.lock().unwrap().photo(handle)
                .map_err(|error| RequestError::new(RequestPhase::Identity, error))?;
            if actual.as_ref() != Some(expected) {
                return Err(Self::location_error(crate::library_ids::LocationIdError::Mismatch, expected));
            }
        }
        // The copy may take the legacy real-id fast path while importing.
        // Its rewritten id is deliberately discarded: prepare_cached resolves
        // the original stable handle again after the engine epoch check.
        let mut copy = req.clone();
        let conn = self.link.current();
        let result = self.prepare(&mut copy, &conn);
        if identity.is_some() && conn.epoch != self.link.current().epoch {
            return Err(RequestError::new(RequestPhase::Epoch, "engine restarted"));
        }
        if let Err(error) = result {
            return Err(self.resolve_error(error, identity.is_some()));
        }
        Ok(())
    }

    // an error resolve() gives when the engine went, or was replaced, while
    // it imported: worth asking again once the respawn is done
    pub fn restarted(&self, e: &str) -> bool {
        e == self.link.exited || e == "engine restarted" || e.starts_with("engine write")
    }

    // these ids less the cached photos not imported yet, which a prefetch
    // leaves out rather than import
    pub fn imported_only(&self, ids: &[i64]) -> Vec<i64> {
        let library = self.link.library_ids.lock().unwrap();
        ids.iter().copied().filter(|&id| match library.photo(id) {
            Ok(None) => true,
            Ok(Some(photo)) => library.resolved(&photo).is_some(),
            Err(_) => false,
        }).collect()
    }

    fn location_error(
        error: crate::library_ids::LocationIdError,
        photo: &crate::library_ids::Photo,
    ) -> RequestError {
        use crate::library_ids::LocationIdError;
        let phase = if error == LocationIdError::NotImported {
            RequestPhase::NeedsImport
        } else {
            RequestPhase::Identity
        };
        RequestError::new(phase, crate::library_ids::location_id_message(error, photo))
    }

    // Only legacy requests use restart text to decide whether to retry an
    // import. Exact geotag requests keep a structural pre-send phase and do
    // not retry resolve failures into another epoch.
    fn resolve_error(&self, error: String, exact_identity: bool) -> RequestError {
        let phase = if !exact_identity && self.restarted(&error) {
            RequestPhase::ResolveRestart
        } else {
            RequestPhase::Resolve
        };
        RequestError::new(phase, error)
    }

    // the request's cached photos as the engine's ids, without importing:
    // NEEDS_IMPORT for one that resolve() has not imported (a respawn since
    // cleared it), so that the caller imports it with the engine lock let go.
    // An exact location identity is resolved again here, under the engine
    // lock and after the caller's epoch check.
    fn prepare_cached(
        &self,
        req: &mut Value,
        identity: Option<&crate::library_ids::Photo>,
    ) -> Result<(), RequestError> {
        crate::library_ids::request_ids_with(req, &mut |id| {
            if let Some(expected) = identity {
                let resolved = self.link.library_ids.lock().unwrap().resolve_location(id, expected);
                return match resolved {
                    Ok(real) => Ok(real),
                    Err(crate::library_ids::LocationIdError::NotImported) => {
                        match self.link.held(&expected.path) {
                            Some(mount) => Err(RequestError::new(
                                RequestPhase::Resolve,
                                not_answering(&mount),
                            )),
                            None => Err(RequestError::new(RequestPhase::NeedsImport, NEEDS_IMPORT)),
                        }
                    }
                    Err(error) => Err(Self::location_error(error, expected)),
                };
            }
            let library = self.link.library_ids.lock().unwrap();
            let photo = library.photo(id).map_err(|error| RequestError::new(RequestPhase::Resolve, error))?;
            let Some(photo) = photo else { return Ok(id) };
            if let Some(real) = library.resolved(&photo) { return Ok(real); }
            drop(library);
            match self.link.held(&photo.path) {
                Some(mount) => Err(RequestError::new(RequestPhase::Resolve, not_answering(&mount))),
                None => Err(RequestError::new(RequestPhase::NeedsImport, NEEDS_IMPORT)),
            }
        })
    }

    fn prepare(&self, req: &mut Value, conn: &Arc<Conn>) -> Result<(), String> {
        // work no one waits on (`background`: Smart search, previews rendered
        // ahead, thumbnails off screen) imports behind what the user waits on
        let background = req.get("background").and_then(Value::as_bool) == Some(true);
        crate::library_ids::request_ids(req, &mut |id| {
            let photo = self.link.library_ids.lock().unwrap().photo(id)?;
            let Some(photo) = photo else { return Ok(id) };
            // a drive known to be stuck is not asked: this import would wait
            // behind its stuck read, up to 30 s for each photo
            if let Some(mount) = self.link.held(&photo.path) { return Err(not_answering(&mount)); }
            if let Some(real) = self.link.library_ids.lock().unwrap().resolved(&photo) { return Ok(real); }
            let mount = network_mount(&photo.path);
            // background work: not on a slow drive, and one import at a time on
            // each; the drive may have been found slow while this one waited
            let lane = mount.as_deref().filter(|_| background).map(|m| self.link.slow.lane(m));
            let _in_lane = match (&lane, &mount) {
                (Some(lane), Some(m)) => {
                    if self.link.slow.is_slow(m, Instant::now()) { return Err(busy(m)); }
                    let held = lane.lock().map_err(|_| "background import lane poisoned")?;
                    if self.link.slow.is_slow(m, Instant::now()) { return Err(busy(m)); }
                    Some(held)
                }
                _ => None,
            };
            let gate = self.link.library_ids.lock().unwrap().gate(&photo.path);
            let _importing = gate.lock().map_err(|_| "cached photo import lock poisoned")?;
            if conn.epoch != self.link.current().epoch { return Err("engine restarted".into()); }
            if let Some(real) = self.link.library_ids.lock().unwrap().resolved(&photo) { return Ok(real); }
            // Use the existing import worker and deadlines. The engine still
            // reads the real sidecar before any rendering or metadata mutation.
            let tag = self.tag();
            let mut import = json!({"cmd":"import","files":[photo.path],"tag":tag});
            import["budget"] = json!(30000);
            if background { import["background"] = json!(true); }
            let answer = self.expect_on(conn, tag)?;
            let result = (|| {
                { let mut stdin = conn.stdin.lock().unwrap();
                  writeln!(stdin, "{import}").and_then(|_| stdin.flush()).map_err(|e| format!("engine write: {e}"))?; }
                answer.wait_until(Duration::from_secs(30), || conn.dead.load(Ordering::SeqCst))
            })();
            Self::forget_on(conn, tag);
            let reply = result?;
            if let (Some(m), Some(ms)) = (&mount, reply["ms"].as_u64()) {
                self.link.slow.note(m, Duration::from_millis(ms), Instant::now());
            }
            if reply["unanswered"].as_array().is_some_and(|u| u.iter().any(|p| p.as_str() == Some(photo.path.as_str()))) {
                let mount = reply["held"].as_array().and_then(|h| h.first()).and_then(Value::as_str);
                return Err(not_answering(mount.unwrap_or(&photo.path)));
            }
            if conn.epoch != self.link.current().epoch { return Err("engine restarted".into()); }
            self.link.library_ids.lock().unwrap().resolved(&photo)
                .ok_or_else(|| if reply["images"].as_array().is_some_and(Vec::is_empty) {
                    format!("{UNOPENABLE}{}", photo.path)
                } else {
                    format!("photo version {} is no longer available: {}", photo.version, photo.path)
                })
        })
    }

    pub fn request(&self, tag: u64, mut req: Value) -> Result<Value, String> {
        // a background thumbnail or preview of a photo on a slow drive reads
        // that drive too, imported or not: refused before it is sent
        if req.get("background").and_then(Value::as_bool) == Some(true) {
            let path = req["path"].as_str().map(str::to_string)
                .or_else(|| req["imgid"].as_i64().and_then(|id| self.known_photo(id)).map(|p| p.path));
            if let Some(m) = path.as_deref().and_then(network_mount) {
                if self.link.slow.is_slow(&m, Instant::now()) { return Err(busy(&m)); }
            }
        }
        let conn = self.link.current();
        self.prepare(&mut req, &conn)?;
        self.request_on(&conn, tag, req)
    }

    fn request_on(&self, conn: &Arc<Conn>, tag: u64, mut req: Value) -> Result<Value, String> {
        req["tag"] = json!(tag);
        let answer = self.expect_on(conn, tag)?;
        let sent = {
            let mut stdin = conn.stdin.lock().unwrap();
            writeln!(stdin, "{req}").and_then(|_| stdin.flush())
        };
        if let Err(e) = sent {
            Self::forget_on(conn, tag);
            return Err(format!("engine write: {e}"));
        }
        let reply = answer.wait()?;
        self.link.after_success(&req, &reply);
        Ok(reply)
    }

    // Folder reads must release their caller even if an import worker stalls.
    // Late replies retain their tag and are discarded after forget().
    pub fn request_until(&self, tag: u64, mut req: Value, timeout: Duration,
                         cancelled: impl Fn() -> bool) -> Result<Value, String> {
        req["tag"] = json!(tag);
        let conn = self.link.current();
        let answer = self.expect_on(&conn, tag)?;
        let result = (|| {
            {
                let mut stdin = conn.stdin.lock().unwrap();
                writeln!(stdin, "{req}").and_then(|_| stdin.flush())
                    .map_err(|e| format!("engine write: {e}"))?;
            }
            answer.wait_until(timeout, cancelled)
        })();
        Self::forget_on(&conn, tag);
        result
    }

    // the answer to `tag`, waited for once it is asked: before, so that it
    // is never read with no one waiting. a request the main loop answers
    // first, and a thread of the engine's later (ai_denoise), asks it
    // through Engine::request()
    pub fn expect(&self, tag: u64) -> Result<Answer, String> {
        self.expect_on(&self.link.current(), tag)
    }

    fn expect_on(&self, conn: &Conn, tag: u64) -> Result<Answer, String> {
        let (tx, rx) = channel();
        let mut waiting = conn.waiting.lock().unwrap();
        waiting.as_mut().ok_or_else(|| self.link.exited.clone())?.insert(tag, tx);
        Ok(Answer(rx, self.link.exited.clone()))
    }

    // `tag` no longer waited for, as its request failed
    pub fn forget(&self, tag: u64) {
        Self::forget_on(&self.link.current(), tag);
    }

    fn forget_on(conn: &Conn, tag: u64) {
        conn.waiting.lock().unwrap().as_mut().map(|w| w.remove(&tag));
    }

    // request() with each progress line of its handed to `progress`, on the
    // thread reading the engine's replies
    pub fn request_with_progress(&self, tag: u64, req: Value, progress: impl Fn(&Value) + Send + 'static)
                                 -> Result<Value, String> {
        let conn = self.link.current();
        conn.progress.lock().unwrap().insert(tag, Box::new(progress));
        let reply = self.request(tag, req);
        conn.progress.lock().unwrap().remove(&tag);
        reply
    }

    // hands the progress lines of `tag` to `progress` until unwatch(), for a
    // request answered later on an engine thread (ai_cmds.rs, on_engine_thread)
    pub fn watch(&self, tag: u64, progress: impl Fn(&Value) + Send + 'static) {
        self.link.current().progress.lock().unwrap().insert(tag, Box::new(progress));
    }

    pub fn unwatch(&self, tag: u64) {
        self.link.current().progress.lock().unwrap().remove(&tag);
    }

    // a line that gets no reply, written while others wait on theirs, as
    // `merge_cancel` (main.c, _read_requests)
    pub fn send(&self, req: Value) -> Result<(), String> {
        let conn = self.link.current();
        let mut stdin = conn.stdin.lock().unwrap();
        writeln!(stdin, "{req}").and_then(|_| stdin.flush()).map_err(|e| format!("engine write: {e}"))
    }
}

// the answer, and what to say if the engine goes first
pub struct Answer(Receiver<Value>, String);

impl Answer {
    fn wait_until(self, timeout: Duration, cancelled: impl Fn() -> bool) -> Result<Value, String> {
        let deadline = Instant::now() + timeout;
        loop {
            if cancelled() { return Err("superseded".into()); }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("Reading photos timed out waiting for the engine. A file or drive may be unresponsive. Try another folder; if it also stalls, restart Immage.".into());
            }
            match self.0.recv_timeout(left.min(Duration::from_millis(100))) {
                Ok(reply) => return outcome(reply),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {},
                Err(_) => return Err(self.1),
            }
        }
    }

    // blocks until the engine replies
    pub fn wait(self) -> Result<Value, String> {
        // the sender is dropped unanswered when the engine exits
        let reply = self.0.recv().map_err(|_| self.1.clone())?;
        outcome(reply)
    }
}

const PROTOCOL_ERROR: &str = "_immage_protocol_error";

fn outcome_phased(reply: Value) -> Result<Value, RequestError> {
    let message = reply["error"].as_str().unwrap_or("engine request failed").to_string();
    if reply.get(PROTOCOL_ERROR).and_then(Value::as_bool) == Some(true) {
        return Err(RequestError::new(RequestPhase::Protocol, message));
    }
    if reply["ok"].as_bool() == Some(true) {
        Ok(reply)
    } else {
        Err(RequestError::new(RequestPhase::Refused, message))
    }
}

fn outcome(reply: Value) -> Result<Value, String> {
    outcome_phased(reply).map_err(String::from)
}

// the engine's replies: a tagged one to the caller waiting on it, a tagged
// request's progress to what follows it, the rest to request() in order.
// at the end both sides' waits fail
fn read_stdout(stdout: ChildStdout, replies: Sender<Value>, conn: Arc<Conn>, link: Arc<Link>) {
    let (waiting, progress) = (&conn.waiting, &conn.progress);
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let mut reply: Value = serde_json::from_str(&line).unwrap_or_else(|e| json!({
            "ok": false,
            "error": format!("engine reply: {e}"),
            "_immage_protocol_error": true,
        }));
        { let current = link.current.lock().unwrap();
          if conn.epoch == current.epoch { link.library_ids.lock().unwrap().reply(&mut reply); } }
        link.holds.note(&reply, Instant::now());
        if reply["rid"].as_u64() == Some(QUIT_RID) {
            conn.saved.store(true, Ordering::SeqCst);
            continue;
        }
        match reply["tag"].as_u64() {
            Some(tag) if reply["progress"].as_bool() == Some(true) => {
                if let Some(f) = progress.lock().unwrap().get(&tag) {
                    f(&reply);
                }
            }
            Some(tag) => {
                if let Some(tx) = waiting.lock().unwrap().as_mut().and_then(|w| w.remove(&tag)) {
                    let _ = tx.send(reply);
                }
            }
            None => {
                if replies.send(reply).is_err() {
                    break;
                }
            }
        }
    }
    *waiting.lock().unwrap() = None;
    // the supervisor learns the engine has gone; the lock orders this after
    // its check, so the wake-up is not missed
    conn.dead.store(true, Ordering::SeqCst);
    drop(link.current.lock().unwrap());
    link.changed.notify_all();
}

// stops the engine's idle base render while a request holds the engine: an
// edit need not wait out a base it makes stale. the line gets no reply, so
// it may go in between another request and its reply (main.c,
// _read_requests). bases are numbered, and a cancel stops every one so far
#[derive(Clone)]
pub struct BaseCancel {
    link: Arc<Link>,
}

// the same for the full pipe's sharp frame, which a newer edit makes out of
// date: with Capture Sharpening on a large RAW it runs for seconds, and the
// edit's own first frame would wait for it (main.c, cancel_render)
#[derive(Clone)]
pub struct RenderCancel {
    link: Arc<Link>,
}

// one cancel line, written past the engine lock the render holds
fn write_cancel(link: &Link, cmd: &str, id: u64) -> Result<(), String> {
    if id == 0 {
        return Ok(());
    }
    let conn = link.current();
    let mut stdin = conn.stdin.lock().unwrap();
    writeln!(stdin, "{}", json!({ "cmd": cmd, "id": id })).map_err(|e| format!("engine write: {e}"))?;
    stdin.flush().map_err(|e| format!("engine write: {e}"))
}

// darktable's resource level, from Preferences: how much memory its caches
// and pipes may take (darktable.c, dt_get_available_mem). darktable reads
// it once, as it starts (dt_init sizes the mipmap cache from it), so a new
// level waits for the engine's next start
pub const RESOURCE_LEVELS: [&str; 3] = ["small", "default", "large"];

pub fn resource_level(runtime: &Path) -> String {
    crate::settings::read_key(runtime, crate::settings::RESOURCES)
        .map(|s| s.trim().to_string())
        .filter(|s| RESOURCE_LEVELS.contains(&s.as_str()))
        .unwrap_or_else(|| "default".into())
}

// Preferences' 3D LUT folder; none when not set, which leaves darktable's
// default, the home folder
pub fn lut_folder(runtime: &Path) -> Option<String> {
    crate::settings::read_key(runtime, crate::settings::LUT_FOLDER).map(|s| s.trim().to_string())
}

// the film pack chosen for new edits; none when never chosen, which leaves
// darktable's own setting
fn film_pack(runtime: &Path) -> Option<String> {
    crate::settings::read_key(runtime, crate::settings::FILM_PACK)
        .filter(|id| id.is_empty() || crate::film_packs::is_id(id))
}

// Preferences' thumbnail threads, 1 to THUMB_THREADS_MAX (main.c's
// _THUMB_THREADS_MAX); two unless set. a network drive may want fewer
pub const THUMB_THREADS_MAX: u32 = 8;
pub fn thumb_threads(runtime: &Path) -> u32 {
    crate::settings::read_key(runtime, crate::settings::THUMB_THREADS)
        .and_then(|s| s.trim().parse::<u32>().ok())
        .filter(|n| (1..=THUMB_THREADS_MAX).contains(n))
        .unwrap_or(2)
}

pub fn set_resource_level(settings: &Settings, level: &str) -> Result<(), String> {
    if !RESOURCE_LEVELS.contains(&level) {
        return Err(format!("no resource level '{level}'"));
    }
    settings.set(crate::settings::RESOURCES, level)
}

// edits on the GPU, from Preferences: the engine's edit pipes get OpenCL as
// well as the idle base, read as the engine starts like the resource level.
// on by default: slider frames came 1.5-3x sooner on the GPU on an M4, and
// on an RTX 4070 Ti SUPER under Windows and Linux (GUI benchmark). without
// a usable GPU darktable runs them on the CPU anyway; a weak one is what
// the switch is for
pub fn gpu_edits(runtime: &Path) -> bool {
    match crate::settings::read_key(runtime, crate::settings::GPU_EDITS).as_deref().map(str::trim) {
        Some("on") => true,
        Some("off") => false,
        _ => true,
    }
}

pub fn set_gpu_edits(settings: &Settings, on: bool) -> Result<(), String> {
    settings.set(crate::settings::GPU_EDITS, if on { "on" } else { "off" })
}

impl BaseCancel {
    // the id of a base about to be sent
    pub fn next_id(&self) -> u64 {
        self.link.bases.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn cancel(&self) -> Result<(), String> {
        write_cancel(&self.link, "cancel_base", self.link.bases.load(Ordering::SeqCst))
    }
}

impl RenderCancel {
    // the id of a sharp render about to be sent
    pub fn next_id(&self) -> u64 {
        self.link.renders.fetch_add(1, Ordering::SeqCst) + 1
    }

    // every sharp render sent so far
    pub fn cancel(&self) -> Result<(), String> {
        write_cancel(&self.link, "cancel_render", self.link.renders.load(Ordering::SeqCst))
    }
}

// one line of darktable's -d perf timings: a module processed, a colorspace
// conversion ahead of one, or other work (the raw loaded, a buffer set up)
#[derive(Clone, Serialize, Deserialize, specta::Type)]
pub struct Timing {
    pub label: String,
    pub kind: String, // "module", "colorspace", "other" or "pass"
    // an f64 would export as `number | null`; these are always finite
    #[specta(type = serde_json::Number)]
    pub ms: f64,
    #[specta(type = serde_json::Number)]
    pub cpu_ms: f64,
    pub pipe: String,
    pub gpu: bool,
    pub tiled: bool,
}

const CACHE_RECORD_LIMIT: usize = 10000;

#[derive(Default)]
struct CacheLog {
    records: Vec<Value>,
    dropped: usize,
    sequence: u64,
    context: Option<(u64, String)>,
}

impl CacheLog {
    fn consume(&mut self, line: &str) -> bool {
        if let Some(begin) = line.strip_prefix("[engine-cache] begin ") {
            if let Some((id, command)) = begin.split_once(' ') {
                self.sequence += 1;
                self.context = id.parse().ok().map(|id| (id, command.to_string()));
            }
            return true;
        }
        if line == "[engine-cache] end" {
            self.context = None;
            return true;
        }
        let Some((request, command)) = &self.context else { return false };
        let mut words = line.split_whitespace();
        let Some(seconds) = words.next().and_then(|s| s.parse::<f64>().ok()) else { return false };
        let (Some(first), Some(second)) = (words.next(), words.next()) else { return false };
        let event = format!("{first} {second}");
        if !matches!(event.as_str(), "checkpoint lookup" | "cache replace" | "cache invalidate" | "cache clear" | "cache evict") {
            return false;
        }
        if self.records.len() >= CACHE_RECORD_LIMIT {
            self.dropped += 1;
            return true;
        }
        // hashes remain strings: JavaScript numbers cannot represent all u64 values
        let fields: serde_json::Map<String, Value> = line.split_whitespace()
            .filter_map(|word| word.split_once('='))
            .map(|(key, value)| (key.to_string(), json!(value.trim_end_matches(';'))))
            .collect();
        self.records.push(json!({ "event":event, "engineAt":seconds * 1000.0,
            "sequence":self.sequence, "requestId":if *request == 0 { None } else { Some(*request) },
            "command":command, "fields":fields, "line":line }));
        true
    }

    fn report(&self) -> Value {
        json!({ "records":self.records, "droppedRecords":self.dropped, "limit":CACHE_RECORD_LIMIT,
            "tracedRequests":self.sequence,
            "clock":"engine monotonic milliseconds; independent of frontend and native clocks",
            "scope":"request thread only; tagged/background workers excluded; cache contents before recording are unknown" })
    }
}

// the timings of the request under way, and of the last one marked
#[derive(Default)]
struct PerfLog {
    current: Vec<Timing>,
    last: Vec<Timing>,
    marks: u64,
    cache: CacheLog,
}

#[derive(Default)]
struct Perf {
    log: Mutex<PerfLog>,
    marked: Condvar,
    // engine.log, written by read_stderr and by LogSink::note. LOCK ORDER:
    // a leaf; its write goes to the local runtime folder
    file: Mutex<Option<File>>,
}

// engine.log's time of day for each line, so a support bundle shows how far
// apart its requests and imports were
fn log_line(file: &mut File, line: &str) {
    let _ = writeln!(file, "{} {line}", chrono::Local::now().format("%H:%M:%S%.3f"));
}

// writes Immage's own lines into engine.log beside the engine's
#[derive(Clone)]
pub struct LogSink(Arc<Perf>);

impl LogSink {
    pub fn note(&self, line: &str) {
        if let Some(file) = self.0.file.lock().unwrap().as_mut() { log_line(file, line); }
    }
}

// "     1.6279 [dev_pixelpipe] took 0.004 secs (0.018 CPU) [full] processed `exposure' on CPU"
fn parse_timing(line: &str) -> Option<Timing> {
    let (_, rest) = line.split_once(" took ")?;
    let (secs, rest) = rest.split_once(" secs (")?;
    let (cpu, tail) = rest.split_once(" CPU)")?;
    let ms = secs.trim().parse::<f64>().ok()? * 1000.0;
    let cpu_ms = cpu.trim().parse::<f64>().ok()? * 1000.0;
    let tail = tail.trim();
    let bracket = |s: &str| s.split_once('[').and_then(|(_, r)| r.split_once(']')).map(|(b, _)| b.to_string());
    let (label, kind, pipe) = if let Some((_, r)) = tail.split_once("processed `") {
        (r.split_once('\'').map(|(op, _)| op).unwrap_or(r).to_string(), "module", bracket(tail).unwrap_or_default())
    } else if line.contains("transform_image_colorspace") {
        // the module the conversion is for closes the line
        let op = tail.rsplit_once('[').map(|(_, r)| r.trim_end_matches(']')).unwrap_or("");
        (format!("colorspace for {op}"), "colorspace", String::new())
    } else {
        (tail.to_string(), "other", String::new())
    };
    Some(Timing { label, kind: kind.into(), ms, cpu_ms, pipe, gpu: tail.contains(" on GPU"), tiled: tail.contains("with tiling") })
}

// the engine's stderr, to its log: darktable's timings are kept apart, each
// request's from its start ("[engine] > ...") to the mark after it
fn read_stderr(stderr: ChildStderr, perf: Arc<Perf>, done: Arc<AtomicBool>) {
    let mut reader = BufReader::new(stderr);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim_end_matches(['\r', '\n']);
        if perf.log.lock().unwrap().cache.consume(line) {
            continue;
        }
        if let Some(req) = line.strip_prefix("[engine] > ") {
            let mut p = perf.log.lock().unwrap();
            if req.contains("\"perf_mark\"") {
                p.last = std::mem::take(&mut p.current);
                p.marks += 1;
                perf.marked.notify_all();
                continue;
            }
            p.current.clear();
        } else if let Some(pass) = line.strip_prefix("[engine] | ") {
            // the GPU check's passes (main.c, _parity_pass): the module
            // timings after each marker are that pass's
            perf.log.lock().unwrap().current.push(Timing {
                label: pass.to_string(), kind: "pass".into(), ms: 0.0, cpu_ms: 0.0,
                pipe: String::new(), gpu: false, tiled: false,
            });
            continue;
        } else if let Some(t) = parse_timing(line) {
            perf.log.lock().unwrap().current.push(t);
            continue;
        }
        if let Some(file) = perf.file.lock().unwrap().as_mut() { log_line(file, line); }
    }
    done.store(true, Ordering::SeqCst);
}

// darktable 5.6 turned ROCm's OpenCL off by default in favor of Mesa's
// RustiCL (darktable 5d782a3b06), so a system with ROCm installed got no
// GPU at all when RustiCL was missing (the platform found, 0 devices), and
// on an AMD card on Wayland with both installed, RustiCL gave no usable GPU
// where ROCm did. installed ROCm is taken as the user's choice: its platform
// on and RustiCL off, so the GPU is not taken twice (darktable's own advice
// for RustiCL). the ICD files name the driver library they load; `root` is
// "/" but in the tests
#[cfg(any(target_os = "linux", test))]
fn rocm_installed(root: &Path) -> bool {
    let Ok(dir) = std::fs::read_dir(root.join("etc/OpenCL/vendors")) else { return false };
    let libs: Vec<String> = dir.flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "icd"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .map(|s| s.to_lowercase())
        .collect();
    libs.iter().any(|l| l.contains("amdocl"))
}

// glibc backs each of the pipe cache's large buffers with a fresh mapping,
// and darktable frees and reallocates them as a drag runs (an OpenCL
// module's host input is released after each frame), so every frame faulted
// in its buffers 4 KB at a time: the GPU's copy back of a 3072 px frame took
// 46 ms where touched memory took 11. transparent huge pages fault 2 MB at a
// time: a 3072 px drag frame went from 96 to 67 ms, a window-sized draft
// from 18 to 14, with the same peak memory (GTX 1080, glibc 2.39, THP in
// its default madvise mode). older glibc ignores the tunable. a hugetlb
// setting of the user's own is left as it is
#[cfg(any(target_os = "linux", test))]
fn with_huge_pages(tunables: Option<&std::ffi::OsStr>) -> Option<std::ffi::OsString> {
    const HUGE: &str = "glibc.malloc.hugetlb=1";
    let Some(tunables) = tunables.filter(|t| !t.is_empty()) else { return Some(HUGE.into()) };
    if tunables.to_string_lossy().contains("glibc.malloc.hugetlb") { return None; }
    let mut all = tunables.to_os_string();
    all.push(":");
    all.push(HUGE);
    Some(all)
}

const STARTUP_PROBE_LIMIT: Duration = Duration::from_millis(400);

impl Engine {
    // config, cache and the engine's log live under `runtime`, never in the
    // user's own darktable directories; AI models are looked for in `models`
    // an engine left over from a moment ago (the app restarted) can still
    // hold darktable's database lock, and a new one then gives up at once;
    // it is started again until the old one has gone, for a few seconds
    pub fn spawn(bin: &Path, runtime: &Path, models: &Path) -> std::io::Result<Self> {
        Self::spawn_with(bin, runtime, models, 1, None, 0, STARTUP_PROBE_LIMIT, true)
    }

    /// One that writes nothing beside a photo, whatever it is asked (main.c,
    /// --no-sidecars), for the command line's `process`.
    pub fn spawn_without_sidecars(bin: &Path, runtime: &Path, models: &Path) -> std::io::Result<Self> {
        Self::spawn_with(bin, runtime, models, 1, None, 0, STARTUP_PROBE_LIMIT, false)
    }

    // `last_id` carries request ids on across a respawn
    #[allow(clippy::too_many_arguments)]
    fn spawn_with(bin: &Path, runtime: &Path, models: &Path, epoch: u64, link: Option<&Arc<Link>>,
                  last_id: u64, probe_limit: Duration, sidecars: bool) -> std::io::Result<Self> {
        let mut link = link.cloned();
        let mut last_id = last_id;
        for attempt in 0..10 {
            let mut engine = Self::spawn_once(bin, runtime, models, epoch, link.as_ref(), sidecars)?;
            // later attempts replace this one's Conn in the same Link
            link = Some(engine.link.clone());
            engine.last_id = last_id;
            if engine.started(probe_limit) { return Ok(engine) }
            last_id = engine.last_id;
            let Some(status) = engine.conn.child.lock().unwrap().try_wait()? else { return Ok(engine) };
            // a start that failed is not a quit
            engine.retired = true;
            if attempt == 9 {
                return Err(std::io::Error::other(format!("the engine exited at start ({status})")));
            }
            std::thread::sleep(std::time::Duration::from_millis(600));
        }
        unreachable!()
    }

    // whether the engine got through dt_init, which is where a lock held by
    // an engine still exiting makes it give up: true once it answers a
    // `version` (main.c answers only after dt_init), false when it has not
    // by `limit` or has gone. a late answer carries a stale rid, which
    // request() drops
    fn started(&mut self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        self.last_id += 1;
        let req = json!({ "cmd": "version", "rid": self.last_id });
        let sent = {
            let mut stdin = self.conn.stdin.lock().unwrap();
            writeln!(stdin, "{req}").and_then(|_| stdin.flush()).is_ok()
        };
        if sent && self.replies.recv_timeout(limit).is_ok() { return true }
        // its answer may still come: request() drops it without a word
        self.probe_id = self.last_id;
        // a closed pipe comes before the exit is reaped; wait out the limit
        // for the status, as a failed start is told by it
        while Instant::now() < deadline {
            if !matches!(self.conn.child.lock().unwrap().try_wait(), Ok(None)) { break }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    }

    fn spawn_once(bin: &Path, runtime: &Path, models: &Path, epoch: u64, link: Option<&Arc<Link>>,
                  sidecars: bool) -> std::io::Result<Self> {
        std::fs::create_dir_all(runtime)?;
        std::fs::create_dir_all(models)?;
        // kept across restarts, so a crash's backtrace survives the engine
        // started after it; begun afresh once it passes 5 MB
        let path = runtime.join("engine.log");
        let fresh = std::fs::metadata(&path).map(|m| m.len() > 5_000_000).unwrap_or(true);
        if fresh {
            std::fs::File::create(&path)?;
        }
        // always O_APPEND: stall_watch.rs appends its lines through its own
        // handle, which a positioned write here would overwrite
        let mut log = std::fs::OpenOptions::new().create(true).append(true).open(&path)?;
        let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        writeln!(log, "\n===== engine start ({since} s since 1970) =====")?;
        // after a GPU crash, this session's engines run on the CPU (Link::cpu_only)
        let cpu_only = link.is_some_and(|l| l.cpu_only());
        if cpu_only {
            writeln!(log, "[immage] the last engine crashed in the GPU driver: this one runs without OpenCL until Immage restarts")?;
        }
        let mut cmd = Command::new(bin);
        if let Some(dir) = AIDENOISE_CACHE.get() {
            cmd.env("IMMAGE_AIDENOISE_CACHE", dir);
        }
        cmd
            .arg("--models")
            .arg(models)
            .arg("--thumb-threads")
            .arg(thumb_threads(runtime).to_string())
            .args(film_pack(runtime).map(|id| ["--film-pack".to_string(), id]).into_iter().flatten())
            // lut3d reads the LUT folder from darktable's config, so a photo
            // that uses a LUT renders after a restart too; not a --conf, which
            // would win over lut_folder's later changes. empty is the home folder
            .args(["--lut-folder", &lut_folder(runtime).unwrap_or_default()])
            .args((!sidecars).then_some("--no-sidecars"))
            .arg("--core")
            .arg("--configdir")
            .arg(runtime.join("config"))
            .arg("--cachedir")
            .arg(runtime.join("cache"))
            // OpenCL for whole-image work, export and the idle base (which
            // the engine renders with export's priority), 2-3x faster on
            // the GPU. edits and drags (the engine's full pipes) join them
            // with gpu_edits: headless, darktable kept no GPU results in a
            // pipe's cache and every frame reran from the raw, until
            // patches/darktable-engine.patch kept the edited module's input.
            // thumbnails stay on the CPU. the priority is full/preview/
            // export/thumbnail/preview2, empty for none; darktable falls
            // back to the CPU when no device is free or a module fails
            .args(["--conf", if cpu_only { "opencl=false" } else { "opencl=true" }])
            .args(["--conf", if gpu_edits(runtime) { "opencl_device_priority=*//*//" } else { "opencl_device_priority=//*//" }])
            // the other profiles replace the priority (opencl.c,
            // _opencl_apply_scheduling_profile)
            .args(["--conf", "opencl_scheduling_profile=default"])
            .args(["--conf", &format!("resourcelevel={}", resource_level(runtime))])
            // per-module timings, for Preferences' performance overlay; they
            // only print, and stay out of the log
            .args(["-d", "perf"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // on Windows a console program gets a console window of its own
        // unless told not to (CREATE_NO_WINDOW)
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        // ROCm's platform instead of RustiCL, when ROCm is installed. with
        // ROCm 7.1 darktable's kernels failed to build on read_imagef and
        // write_imagef, and built as OpenCL C 2.0 (darktable #20084; RX 9070
        // XT, Ubuntu 26.04). _APPEND keeps darktable's own build options
        #[cfg(target_os = "linux")]
        if rocm_installed(Path::new("/")) {
            cmd.args(["--conf", "clplatform_amdacceleratedparallelprocessing=true",
                      "--conf", "clplatform_rusticl=false"]);
            if std::env::var_os("AMD_OCL_BUILD_OPTIONS_APPEND").is_none() {
                cmd.env("AMD_OCL_BUILD_OPTIONS_APPEND", "-cl-std=CL2.0");
            }
        }
        // libgomp's threads spin while they wait, and when anything else
        // wants the cores (a web view drawn by llvmpipe, say) each module
        // ran 3-25x slower and some frames stalled 200 ms; passive gave
        // Windows' module times on the same PC (GUI benchmark, Mint 22.3)
        #[cfg(target_os = "linux")]
        if std::env::var_os("OMP_WAIT_POLICY").is_none() {
            cmd.env("OMP_WAIT_POLICY", "passive");
        }
        #[cfg(target_os = "linux")]
        if let Some(tunables) = with_huge_pages(std::env::var_os("GLIBC_TUNABLES").as_deref()) {
            cmd.env("GLIBC_TUNABLES", tunables);
        }
        // the web view's EGL selection is not the engine's
        #[cfg(target_os = "linux")]
        if crate::app_cmds::WEBVIEW_EGL_OVERRIDE.load(Ordering::Relaxed) {
            cmd.env_remove(crate::renderer::EGL_VENDOR);
            cmd.env_remove("IMMAGE_WEBVIEW_EGL_VENDOR");
        }
        kill_with_parent(&mut cmd);
        let mut child = cmd.spawn()?;
        let stdin = Arc::new(Mutex::new(child.stdin.take().expect("piped stdin")));
        let stdout = child.stdout.take().expect("piped stdout");
        let stderr = child.stderr.take().expect("piped stderr");
        let perf = Arc::new(Perf { file: Mutex::new(Some(log)), ..Perf::default() });
        let shared = perf.clone();
        let stderr_done = Arc::new(AtomicBool::new(false));
        let done = stderr_done.clone();
        std::thread::spawn(move || read_stderr(stderr, shared, done));
        let (tx, replies) = channel();
        let conn = Arc::new(Conn {
            epoch,
            stdin,
            waiting: Arc::new(Mutex::new(Some(HashMap::new()))),
            progress: Arc::new(Mutex::new(HashMap::new())),
            child: Arc::new(Mutex::new(child)),
            dead: AtomicBool::new(false),
            saved: AtomicBool::new(false),
            stderr_done,
        });
        let link = match link {
            Some(link) => {
                link.install(conn.clone());
                link.clone()
            }
            None => Link::new(conn.clone(), runtime),
        };
        let (reading, shared) = (conn.clone(), link.clone());
        std::thread::spawn(move || read_stdout(stdout, tx, reading, shared));
        Ok(Self {
            conn, link, replies, perf, cache_trace: false, last_id: 0, probe_id: 0, echoes_ids: false,
            bin: bin.to_path_buf(), runtime: runtime.to_path_buf(), models: models.to_path_buf(),
            sidecars,
            operation: "",
            #[cfg(test)]
            deadline_override: None,
            retired: false,
        })
    }

    // starts the engine again after it has gone, with the arguments it
    // started with. the Link, and so every Tagged and BaseCancel handed out,
    // follows to the new one. request ids keep counting
    pub fn respawn(&mut self) -> std::io::Result<()> {
        // a dead child is reaped; one that is not (a closed pipe, a hang) is killed
        {
            let mut child = self.conn.child.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
        }
        let mut new = Self::spawn_with(&self.bin, &self.runtime, &self.models, self.conn.epoch + 1, Some(&self.link),
                                       self.last_id, STARTUP_PROBE_LIMIT, self.sidecars)?;
        new.operation = self.operation;
        std::mem::swap(self, &mut new);
        // the old one has nothing left to stop, and its drop is no quit
        new.retired = true;
        Ok(())
    }

    pub fn set_catalog_index(&self, cache: Option<Arc<crate::catalog_index::CatalogIndex>>) {
        *self.link.catalog_index.lock().unwrap() = cache;
    }

    pub fn epoch(&self) -> u64 {
        self.conn.epoch
    }

    pub fn log_sink(&self) -> LogSink {
        LogSink(self.perf.clone())
    }

    pub fn link(&self) -> Arc<Link> {
        self.link.clone()
    }

    // the request being served, for its deadline
    pub fn set_operation(&mut self, op: &'static str) {
        self.operation = op;
    }

    // darktable's timings of the request just made: a cheap request after it
    // marks where they end, once its start has come through stderr
    pub fn perf_mark(&mut self) -> Vec<Timing> {
        let seen = self.perf.log.lock().unwrap().marks;
        if self.request(json!({ "cmd": "version", "perf_mark": seen + 1 })).is_err() {
            return Vec::new();
        }
        let deadline = Instant::now() + Duration::from_millis(200);
        let mut p = self.perf.log.lock().unwrap();
        while p.marks <= seen {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Vec::new();
            }
            p = self.perf.marked.wait_timeout(p, left).unwrap().0;
        }
        p.last.clone()
    }

    pub fn base_cancel(&self) -> BaseCancel {
        BaseCancel { link: self.link.clone() }
    }

    pub fn render_cancel(&self) -> RenderCancel {
        RenderCancel { link: self.link.clone() }
    }

    pub fn tagged(&self) -> Tagged {
        Tagged { link: self.link.clone() }
    }

    pub fn cache_trace(&mut self, on: bool) -> Result<(), String> {
        self.cache_trace = false;
        let seen = self.perf.log.lock().unwrap().marks;
        self.perf_mark(); // drain stderr from the previous recording before reset
        if self.perf.log.lock().unwrap().marks <= seen {
            return Err("cache diagnostics: engine stderr did not drain".into());
        }
        if on { self.perf.log.lock().unwrap().cache = CacheLog::default(); }
        self.cache_trace = on;
        Ok(())
    }

    pub fn cache_report(&mut self) -> Value {
        let seen = self.perf.log.lock().unwrap().marks;
        self.perf_mark();
        let log = self.perf.log.lock().unwrap();
        let mut report = log.cache.report();
        report["stderrDrained"] = json!(log.marks > seen);
        report
    }

    pub fn request(&mut self, req: Value) -> Result<Value, String> {
        let (sent, reply) = self.request_unsettled(req)?;
        self.link.after_success(&sent, &reply);
        Ok(reply)
    }

    // request() without its id and search cache work, which the caller does
    // (Link::note_ids under the lock, update_catalog_index after it): the
    // request as sent, and the reply. a cached photo not imported yet is
    // NEEDS_IMPORT, before anything is sent
    pub fn request_unsettled(&mut self, req: Value) -> Result<(Value, Value), String> {
        self.request_unsettled_phased(req, None).map_err(String::from)
    }

    // With an exact identity, the caller must hold the engine lock and have
    // checked its epoch; AppState::request_in_epoch_phased enforces that pair.
    pub(crate) fn request_unsettled_phased(
        &mut self,
        mut req: Value,
        identity: Option<&crate::library_ids::Photo>,
    ) -> Result<(Value, Value), RequestError> {
        check_request_identity(&req, identity)?;
        if matches!(req.get("cmd").and_then(Value::as_str), Some("open" | "render")) {
            self.tagged().mark_active();
        }
        self.tagged().prepare_cached(&mut req, identity)?;
        if self.cache_trace { req["cache_trace"] = json!(true); }
        self.last_id += 1;
        let id = self.last_id;
        req["rid"] = json!(id);
        #[cfg(test)]
        let deadline = self.deadline_override.or_else(|| soft_deadline(self.operation, &req));
        #[cfg(not(test))]
        let deadline = soft_deadline(self.operation, &req);
        {
            let mut stdin = self.conn.stdin.lock().unwrap();
            writeln!(stdin, "{req}").map_err(|e| {
                RequestError::new(RequestPhase::Write, format!("engine write: {e}"))
            })?;
            stdin.flush().map_err(|e| {
                RequestError::new(RequestPhase::Write, format!("engine write: {e}"))
            })?;
        }
        let started = Instant::now();
        let mut slow = false;
        // a late reply to an abandoned request must not answer this one
        loop {
            let waited = match deadline {
                Some(d) if !slow => self.replies.recv_timeout(d.saturating_sub(started.elapsed())),
                _ => self.replies.recv().map_err(|_| std::sync::mpsc::RecvTimeoutError::Disconnected),
            };
            let reply = match waited {
                Ok(reply) => reply,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    // one message; the request keeps waiting, since it cannot be cancelled
                    slow = true;
                    self.link.emit(json!({ "state": "slow", "op": self.operation,
                                           "seconds": deadline.map_or(0, |d| d.as_secs()) }));
                    continue;
                }
                Err(_) => return Err(RequestError::new(RequestPhase::Reply, self.link.exited.clone())),
            };
            let result = match reply.get("rid").and_then(Value::as_u64) {
                Some(got) if got == id => {
                    self.echoes_ids = true;
                    outcome_phased(reply)
                }
                Some(got) => {
                    self.echoes_ids = true;
                    if got != self.probe_id {
                        eprintln!("engine: dropped reply with stale rid {got} (waiting for {id})");
                    }
                    continue;
                }
                // an engine that has echoed ids and now does not is out of step
                None if self.echoes_ids => Err(RequestError::new(
                    RequestPhase::Protocol,
                    "engine reply without rid",
                )),
                None => outcome_phased(reply),
            };
            if slow {
                self.link.emit(json!({ "state": "ready", "epoch": self.conn.epoch }));
            }
            return result.map(|reply| (req, reply));
        }
    }

    // the engine saves the open photo and exits; requests after it fail
    // the engine has saved by the time it replies to quit; what follows is
    // dt_cleanup(), which can hang on some drivers (NVIDIA's OpenCL on Linux
    // held an update on "installing" for good), so it gets a few seconds
    pub fn quit(&mut self) {
        // first, so the supervisor never respawns what is being stopped
        self.link.begin_quit();
        if !matches!(self.conn.child.lock().unwrap().try_wait(), Ok(None)) { return; }
        // Writing can also block behind another writer or a full pipe. Let
        // the child exit normally, but enforce the deadline independently
        // of both the write and the reply (which a stalled engine never sends).
        let stdin = self.conn.stdin.clone();
        std::thread::spawn(move || {
            if let Ok(mut stdin) = stdin.lock() {
                let _ = writeln!(stdin, "{}", json!({ "cmd": "quit" }))
                    .and_then(|_| stdin.flush());
            }
        });
        reap(&self.conn.child, QUIT_WAIT);
    }
}

impl Engine {
    // stops the engine so a file it holds open can be replaced, and leaves the
    // supervisor to start another once the caller lets go of the engine lock
    // (it waits for that lock before it respawns). unlike quit() this is a
    // restart: the link keeps running, and it is not counted as a crash
    pub fn stop_for_restart(&mut self) {
        if !matches!(self.conn.child.lock().unwrap().try_wait(), Ok(None)) { return; }
        self.link.manual.store(true, Ordering::SeqCst);
        let stdin = self.conn.stdin.clone();
        std::thread::spawn(move || {
            if let Ok(mut stdin) = stdin.lock() {
                let _ = writeln!(stdin, "{}", json!({ "cmd": "quit" })).and_then(|_| stdin.flush());
            }
        });
        reap(&self.conn.child, QUIT_WAIT);
    }
}

const QUIT_WAIT: Duration = Duration::from_secs(5);
// Link::quit_within's request: its reply is read_stdout's, not a caller's. no
// counter reaches it, and it fits the engine's signed 64-bit integer
const QUIT_RID: u64 = (1 << 53) - 1;

// EOF alone cannot stop an engine stuck in an import or driver call. Linux
// sends the child SIGTERM when the thread that started it ends, so also when
// Immage aborts and no Rust destructors run. The engine then saves the open
// photo and is gone in 5 s at most (main.c, _end_soon).
fn kill_with_parent(cmd: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        let parent = std::process::id() as libc::pid_t;
        // Only async-signal-safe calls in the child before exec.
        unsafe {
            cmd.pre_exec(move || {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                // The parent could have died before prctl was installed.
                if libc::getppid() != parent {
                    libc::_exit(1);
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = cmd;
}

// waits for the child to exit, and kills it after `wait`. the lock is held
// only for a check, so a restart can still kill the child meanwhile
fn reap(child: &Mutex<Child>, wait: Duration) {
    let until = Instant::now() + wait;
    while Instant::now() < until {
        match child.lock().unwrap().try_wait() {
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            _ => return,
        }
    }
    let mut child = child.lock().unwrap();
    let _ = child.kill();
    let _ = child.wait();
}

impl Drop for Engine {
    fn drop(&mut self) {
        if !self.retired {
            self.quit();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{gpu_edits, thumb_threads, parse_timing, resource_level, set_resource_level, reap, rocm_installed, with_huge_pages, set_gpu_edits, CacheLog, CACHE_RECORD_LIMIT, covering, Holds, HOLD_HINT, outcome_phased, check_request_identity, RequestPhase};
    use serde_json::json;
    use crate::settings::Settings;
    use std::time::{Duration, Instant};

    #[test]
    fn reply_errors_keep_protocol_and_refusal_phases() {
        let protocol = outcome_phased(json!({
            "ok": false,
            "error": "engine reply: bad json",
            "_immage_protocol_error": true,
        })).unwrap_err();
        assert_eq!(protocol.phase(), RequestPhase::Protocol);
        let refused = outcome_phased(json!({"ok": false, "error": "invalid request"})).unwrap_err();
        assert_eq!(refused.phase(), RequestPhase::Refused);
        assert!(outcome_phased(json!({"ok": true})).is_ok());
    }

    #[test]
    fn location_request_rejects_path_version_envelope_mismatch() {
        let photo = crate::library_ids::Photo { path: "/a.raw".into(), version: 2 };
        assert!(check_request_identity(
            &json!({"path": "/a.raw", "version": 2}),
            Some(&photo),
        ).is_ok());
        let error = check_request_identity(
            &json!({"path": "/a.raw", "version": 3}),
            Some(&photo),
        ).unwrap_err();
        assert_eq!(error.phase(), RequestPhase::Identity);
        assert!(check_request_identity(&json!({"path": "/b.raw", "version": 2}), Some(&photo)).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn quit_stops_engine_that_never_reads_or_replies() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("immage-stuck-engine-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let bin = root.join("engine");
        std::fs::write(&bin, "#!/bin/sh\nexec sleep 60\n").unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let started = Instant::now();
        engine.quit();
        assert!(started.elapsed() < Duration::from_secs(8));
        assert!(engine.conn.child.lock().unwrap().try_wait().unwrap().is_some());
        // Explicit quit followed by Drop must not wait again.
        drop(engine);
        assert!(started.elapsed() < Duration::from_secs(8));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    fn fake_engine(name: &str, script: &str) -> (std::path::PathBuf, super::Engine) {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("immage-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let bin = root.join("engine");
        std::fs::write(&bin, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        (root, engine)
    }

    #[cfg(unix)]
    #[test]
    fn cached_photos_import_only_on_use_share_sibling_import_and_preserve_handles() {
        use serde_json::json;
        let script = r#"exec python3 -u -c '
import json, sys
from pathlib import Path
log = Path(sys.argv[1]).with_name("requests")
for line in sys.stdin:
    req = json.loads(line)
    with log.open("a") as f: f.write(json.dumps(req) + "\n")
    cmd = req.get("cmd")
    if cmd == "quit": break
    out = {"ok": True}
    for key in ["rid", "tag"]:
        if key in req: out[key] = req[key]
    if cmd == "import":
        out["images"] = [{"imgid": 7, "path": req["files"][0], "version": 0}, {"imgid": 8, "path": req["files"][0], "version": 2}]
    else:
        out["imgid"] = req.get("imgid", 7)
        out["imgids"] = req.get("imgids", [])
    print(json.dumps(out), flush=True)
' "$0""#;
        let (root, mut engine) = fake_engine("lazy-library", script);
        let tagged = engine.tagged();
        let a = tagged.cached_photo("/photo.raw", 0);
        let b = tagged.cached_photo("/photo.raw", 2);
        assert!(!root.join("requests").exists(), "listing must not contact the engine");
        // Concurrent rendering/metadata callers for sibling versions import once.
        let threads: Vec<_> = (0..4).map(|n| {
            let tagged = tagged.clone();
            std::thread::spawn(move || {
                let id = if n % 2 == 0 { a } else { b };
                assert_eq!(tagged.request(tagged.tag(), json!({"cmd":"thumb","imgid":id})).unwrap()["imgid"], id);
            })
        }).collect();
        for thread in threads { thread.join().unwrap(); }
        assert_eq!(engine.request(json!({"cmd":"open","imgid":b,"path":"/photo.raw"})).unwrap()["imgid"], b);
        assert_eq!(engine.request(json!({"cmd":"export_hold","imgids":[a,b],"job":b})).unwrap()["imgids"], json!([a,b]));
        let requests: Vec<serde_json::Value> = std::fs::read_to_string(root.join("requests")).unwrap()
            .lines().map(|line| serde_json::from_str(line).unwrap()).collect();
        assert_eq!(requests.iter().filter(|r| r["cmd"] == "import").count(), 1);
        assert_eq!(requests.iter().find(|r| r["cmd"] == "open").unwrap()["imgid"], 8);
        let held = requests.iter().find(|r| r["cmd"] == "export_hold").unwrap();
        assert_eq!(held["imgids"], json!([7,8]));
        assert_eq!(held["job"], b);
        // Missing copy cannot silently open the original.
        let missing = tagged.cached_photo("/photo.raw", 9);
        let open = json!({"cmd":"open","imgid":missing});
        // under the engine lock nothing is imported: the caller is told to
        // import first (AppState::request), and nothing is sent
        let sent = requests.len();
        assert_eq!(engine.request(open.clone()).unwrap_err(), super::NEEDS_IMPORT);
        assert_eq!(std::fs::read_to_string(root.join("requests")).unwrap().lines().count(), sent);
        assert!(tagged.resolve(&open).unwrap_err().contains("version 9"));
        // a prefetch leaves out what is not imported yet
        assert_eq!(tagged.imported_only(&[a, b, missing, 3]), vec![a, b, 3]);
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn request_skips_reply_with_stale_id() {
        let (root, mut engine) = fake_engine("stale-id", "read line\necho '{\"ok\":true,\"rid\":999,\"which\":\"stale\"}'\necho '{\"ok\":true,\"rid\":1,\"which\":\"right\"}'\nexec sleep 60");
        let reply = engine.request(serde_json::json!({ "cmd": "x" })).unwrap();
        assert_eq!(reply["which"], "right");
        let _ = engine.conn.child.lock().unwrap().kill();
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn request_keeps_caller_id() {
        // the fake engine saves the request line it receives
        let (root, mut engine) = fake_engine("keep-id", "read line\necho \"$line\" > \"$(dirname \"$0\")/seen\"\necho '{\"ok\":true,\"rid\":1}'\nexec sleep 60");
        engine.request(serde_json::json!({ "cmd": "render", "id": 42 })).unwrap();
        let seen: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root.join("seen")).unwrap()).unwrap();
        assert_eq!(seen["id"], 42);
        assert_eq!(seen["rid"], 1);
        let _ = engine.conn.child.lock().unwrap().kill();
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn request_accepts_untagged_reply_from_old_engine() {
        let (root, mut engine) = fake_engine("old-engine", "read line\necho '{\"ok\":true}'\nexec sleep 60");
        assert!(engine.request(serde_json::json!({ "cmd": "x" })).is_ok());
        let _ = engine.conn.child.lock().unwrap().kill();
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn request_rejects_reply_without_id_after_ids_seen() {
        let (root, mut engine) = fake_engine("id-lost", "read line\necho '{\"ok\":true,\"rid\":1}'\nread line\necho '{\"ok\":true}'\nexec sleep 60");
        assert!(engine.request(serde_json::json!({ "cmd": "x" })).is_ok());
        assert!(engine.request(serde_json::json!({ "cmd": "y" })).is_err());
        let _ = engine.conn.child.lock().unwrap().kill();
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    fn script_engine(name: &str, script: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("immage-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let bin = root.join("engine");
        std::fs::write(&bin, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        (root, bin)
    }

    // The first process exits after a request. Keep the fake engine in the shell
    // so parallel tests do not make its startup depend on spawning other programs.
    #[cfg(unix)]
    const DIE_ONCE: &str = r#"
d=${0%/*}
if [ ! -e "$d/runs" ]; then
    echo x >> "$d/runs"
    read -r line
    exit 1
fi
echo x >> "$d/runs"
while read -r line; do
    printf '%s\n' "$line" >> "$d/seen"
    case "$line" in
        *'"rid":'*)
            rid=${line##*'"rid":'}
            rid=${rid%%[!0-9]*}
            printf '{"ok":true,"rid":%s}\n' "$rid"
            ;;
    esac
done
"#;

    #[cfg(unix)]
    #[test]
    fn request_fails_at_exit_and_works_after_respawn() {
        let (root, bin) = script_engine("respawn", DIE_ONCE);
        let mut engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let err = engine.request(serde_json::json!({ "cmd": "x" })).unwrap_err();
        assert!(err.contains("engine.log"), "{err}");
        assert!(err.contains(&root.display().to_string()), "{err}");
        let link = engine.link();
        assert_eq!(link.wait_dead(), Some(1));
        engine.respawn().unwrap();
        assert_eq!(engine.epoch(), 2);
        engine.request(serde_json::json!({ "cmd": "y" })).unwrap();
        // ids go on counting across the respawn
        let seen = std::fs::read_to_string(root.join("seen")).unwrap();
        assert!(seen.contains("\"rid\":2"), "{seen}");
        engine.quit();
        assert!(link.quitting());
        assert_eq!(link.wait_dead(), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    // it must not wait for the engine lock: request() holds it here
    #[cfg(unix)]
    #[test]
    fn quit_within_saves_while_a_request_holds_the_engine() {
        // the engine finishes the request it is at, then answers quit and hangs in its cleanup
        let (root, bin) = script_engine("quit-within", r#"
d=${0%/*}
read -r line
echo x > "$d/busy"
sleep 0.5
echo '{"ok":true,"rid":1}'
while read -r line; do
    printf '%s\n' "$line" >> "$d/seen"
    case "$line" in *'"quit"'*)
        rid=${line##*'"rid":'}
        printf '{"ok":true,"rid":%s}\n' "${rid%%[!0-9]*}"
        exec sleep 60;;
    esac
done
"#);
        let mut engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let link = engine.link();
        let busy = std::thread::spawn(move || {
            let reply = engine.request(serde_json::json!({ "cmd": "x" }));
            (engine, reply)
        });
        while !root.join("busy").exists() { std::thread::sleep(Duration::from_millis(5)); }
        let started = Instant::now();
        link.quit_within(Duration::from_secs(10));
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
        assert!(std::fs::read_to_string(root.join("seen")).unwrap().contains("\"quit\""));
        assert_eq!(link.wait_dead(), None, "no other engine is started");
        // answered already: at once
        let again = Instant::now();
        link.quit_within(Duration::from_secs(10));
        assert!(again.elapsed() < Duration::from_millis(500));
        let (engine, reply) = busy.join().unwrap();
        assert_eq!(reply.unwrap()["rid"], 1, "the request got its own reply, not quit's");
        let _ = engine.conn.child.lock().unwrap().kill();
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn quit_within_gives_up_on_a_stuck_engine_and_skips_a_dead_one() {
        let (root, bin) = script_engine("quit-stuck", "exec sleep 60");
        let engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let link = engine.link();
        let started = Instant::now();
        link.quit_within(Duration::from_millis(300));
        assert!(started.elapsed() >= Duration::from_millis(300) && started.elapsed() < Duration::from_secs(3));
        let _ = engine.conn.child.lock().unwrap().kill();
        let until = Instant::now() + Duration::from_secs(5);
        while !link.current().dead.load(std::sync::atomic::Ordering::SeqCst) { assert!(Instant::now() < until); std::thread::sleep(Duration::from_millis(5)); }
        let started = Instant::now();
        link.quit_within(Duration::from_secs(10));
        assert!(started.elapsed() < Duration::from_secs(1));
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    // An answer releases startup before the probe limit. Give the fake engine
    // extra time to be scheduled when the full test suite runs in parallel.
    #[cfg(unix)]
    #[test]
    fn spawn_goes_on_once_answered() {
        let (root, bin) = script_engine("answered", DIE_ONCE);
        let probe_limit = Duration::from_secs(4);
        let t = Instant::now();
        let mut engine = super::Engine::spawn_with(&bin, &root, &root, 1, None, 0, probe_limit, true).unwrap();
        // The first process exits, the retry pauses, and the second process answers.
        assert!(t.elapsed() < probe_limit, "{:?}", t.elapsed());
        engine.request(serde_json::json!({ "cmd": "x" })).unwrap();
        let seen = std::fs::read_to_string(root.join("seen")).unwrap();
        // the second run's probe; ids go on from the first run's
        assert!(seen.contains("\"rid\":2") && seen.contains("\"rid\":3"), "{seen}");
        engine.quit();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn tagged_base_and_render_cancel_follow_a_respawn() {
        // the first run holds still until killed; later runs log what they read
        let (root, bin) = script_engine("follow", "d=$(dirname \"$0\")\necho x >> \"$d/runs\"\nif [ $(wc -l < \"$d/runs\") -eq 1 ]; then exec sleep 60; fi\nwhile read line; do echo \"$line\" >> \"$d/seen\"; case \"$line\" in *'\"tag\":'*) echo '{\"ok\":true,\"tag\":'$(echo \"$line\" | sed 's/.*\"tag\":\\([0-9]*\\).*/\\1/')'}';; esac; done");
        let mut engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let (tagged, base, link) = (engine.tagged(), engine.base_cancel(), engine.link());
        let render = engine.render_cancel();
        // nothing numbered yet: nothing to stop, and nothing written
        render.cancel().unwrap();
        let tag = tagged.tag();
        let answer = tagged.expect(tag).unwrap();
        // the first run counts itself before it is killed
        while !root.join("runs").exists() { std::thread::sleep(Duration::from_millis(10)); }
        link.restart();
        let err = answer.wait().unwrap_err();
        assert!(err.contains("engine.log"), "{err}");
        assert_eq!(link.wait_dead(), Some(1));
        assert!(link.take_manual());
        assert!(tagged.expect(tagged.tag()).is_err());
        engine.respawn().unwrap();
        let tag = tagged.tag();
        assert_eq!(tag, 3);
        tagged.request(tag, serde_json::json!({ "cmd": "x" })).unwrap();
        base.next_id();
        base.cancel().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !std::fs::read_to_string(root.join("seen")).is_ok_and(|s| s.contains("cancel_base")) {
            assert!(Instant::now() < deadline, "cancel never reached the new engine");
            std::thread::sleep(Duration::from_millis(20));
        }
        // a sharp render's cancel names the latest render numbered
        assert_eq!(render.next_id(), 1);
        assert_eq!(render.next_id(), 2);
        render.cancel().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !std::fs::read_to_string(root.join("seen")).is_ok_and(|s| s.contains(r#""cmd":"cancel_render","id":2"#)) {
            assert!(Instant::now() < deadline, "cancel_render never reached the new engine");
            std::thread::sleep(Duration::from_millis(20));
        }
        engine.quit();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn holds_cover_their_drive_for_a_while() {
        let holds = Holds::default();
        let t = Instant::now();
        holds.note(&json!({"held": []}), t);
        assert_eq!(holds.covering("/Volumes/A/x.nef", t), None);
        holds.note(&json!({"ok": true, "held": ["/Volumes/A"]}), t);
        assert_eq!(holds.covering("/Volumes/A/2015/x.nef", t).as_deref(), Some("/Volumes/A"));
        assert_eq!(holds.covering("/Volumes/A", t).as_deref(), Some("/Volumes/A"));
        // by whole components
        assert_eq!(holds.covering("/Volumes/AB/x.nef", t), None);
        assert_eq!(holds.covering("/Users/me/x.nef", t), None);
        // a hint only: the engine is asked again after HOLD_HINT
        assert_eq!(holds.covering("/Volumes/A/x.nef", t + HOLD_HINT), None);
        holds.note(&json!({"held": ["/Volumes/A"]}), t + HOLD_HINT);
        assert!(holds.covering("/Volumes/A/x.nef", t + HOLD_HINT).is_some());
    }

    #[test]
    fn slow_drives_follow_the_engines_import_times() {
        use std::time::{Duration, Instant};
        let slow = super::Slow::default();
        let now = Instant::now();
        // a long wait in the queue is not the drive's: only `ms` counts
        slow.note("/mnt/nas", Duration::from_millis(4999), now);
        assert!(!slow.is_slow("/mnt/nas", now));
        slow.note("/mnt/nas", super::SLOW_IMPORT, now);
        assert!(slow.is_slow("/mnt/nas", now));
        assert!(!slow.is_slow("/mnt/other", now));
        // in between neither marks nor clears; under FAST_IMPORT clears
        slow.note("/mnt/nas", Duration::from_secs(2), now);
        assert!(slow.is_slow("/mnt/nas", now));
        slow.note("/mnt/nas", Duration::from_millis(500), now);
        assert!(!slow.is_slow("/mnt/nas", now));
        // and it passes by itself
        slow.note("/mnt/nas", Duration::from_secs(9), now);
        assert!(!slow.is_slow("/mnt/nas", now + super::SLOW_HINT));
        // the local disk is never a network drive to mark
        assert_eq!(super::network_mount(std::env::temp_dir().to_str().unwrap()), None);
    }

    #[test]
    fn a_drives_background_imports_take_turns() {
        let slow = std::sync::Arc::new(super::Slow::default());
        let first = slow.lane("/mnt/nas");
        let held = first.lock().unwrap();
        // another drive's lane is its own
        assert!(slow.lane("/mnt/other").try_lock().is_ok());
        let waiter = { let slow = slow.clone(); std::thread::spawn(move || drop(slow.lane("/mnt/nas").lock().unwrap())) };
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!waiter.is_finished(), "the second import must wait for the lane");
        drop(held);
        waiter.join().unwrap();
    }

    #[test]
    fn covering_never_matches_an_empty_or_root_mount() {
        let roots = ["/".to_string(), String::new()];
        assert_eq!(covering(roots.iter(), "/Users/me/x.nef"), None);
        let nested = ["/run/user/1000/gvfs".to_string(), "/run/user/1000/gvfs/smb-share:server=nas".to_string()];
        assert_eq!(covering(nested.iter(), "/run/user/1000/gvfs/smb-share:server=nas/p.nef").as_deref(),
                   Some("/run/user/1000/gvfs/smb-share:server=nas"));
    }

    #[test]
    fn restart_budget_allows_three_in_a_window() {
        let mut b = super::RestartBudget::new(3, Duration::from_secs(60));
        let t = Instant::now();
        assert!(b.allow(t));
        assert!(b.allow(t + Duration::from_secs(10)));
        assert!(b.allow(t + Duration::from_secs(20)));
        assert!(!b.allow(t + Duration::from_secs(30)));
        // the first has aged out
        assert!(b.allow(t + Duration::from_secs(61)));
        assert!(!b.allow(t + Duration::from_secs(62)));
    }

    // the crash an AMD Radeon Pro 5500M's driver caused, as engine.log has it
    const GPU_KILL: &str = "\
21:04:58.108 [engine] > {\"base\":true,\"cmd\":\"render\",\"scale\":1}
21:05:00.593 [engine] crashed, backtrace:
21:05:00.597 0   darktable-engine                    0x000000010bbd6384 _crash + 52
21:05:00.597 1   libsystem_platform.dylib            0x00007ff8128943bd _sigtramp + 29
21:05:00.598 3   libsystem_c.dylib                   0x00007ff81279a754 abort + 126
21:05:00.598 4   libGPUSupportMercury.dylib          0x00007ff92da16a9c gpusGenerateCrashLog + 147
21:05:00.598 5   AMDRadeonX6000GLDriver              0x0000000111108a44 gpusKillClientExt + 9
21:05:00.613 17  libdarktable.dylib                  0x000000010d2170cc dt_opencl_finish + 76
21:05:00.615 21  libcolorequal.so                    0x00000001131e413c process_cl + 3436
";
    const CPU_CRASH: &str = "\
10:00:00.000 [engine] crashed, backtrace:
10:00:00.001 0   darktable-engine                    0x0000000100000000 _crash + 52
10:00:00.001 1   libsystem_platform.dylib            0x0000000100000001 _sigtramp + 29
10:00:00.002 2   libcolorequal.so                    0x0000000100000002 process + 120
10:00:00.002 3   libdarktable.dylib                  0x0000000100000003 _dev_pixelpipe_process_rec + 943
";

    #[test]
    fn gpu_crash_finds_a_driver_kill() {
        assert!(super::gpu_crash(GPU_KILL));
        assert!(!super::gpu_crash(CPU_CRASH));
        assert!(!super::gpu_crash("21:05:01 [engine] > {\"cmd\":\"open\"}\n"));
    }

    #[test]
    fn gpu_crash_reads_only_the_newest_engine() {
        // a GPU crash before the engine's last start was dealt with then
        let started_since = format!("{GPU_KILL}\n===== engine start (1 s since 1970) =====\n");
        assert!(!super::gpu_crash(&started_since));
        // the newest crash decides
        assert!(!super::gpu_crash(&format!("===== engine start =====\n{GPU_KILL}{CPU_CRASH}")));
        assert!(super::gpu_crash(&format!("===== engine start =====\n{CPU_CRASH}{GPU_KILL}")));
    }

    #[test]
    fn soft_deadlines_by_class() {
        use super::soft_deadline as d;
        let none = serde_json::json!({});
        let secs = |op, req: &serde_json::Value| d(op, req).map(|x| x.as_secs());
        assert_eq!(secs("render", &none), Some(10));
        assert_eq!(secs("render", &serde_json::json!({ "base": true })), None);
        assert_eq!(secs("base", &none), None);
        assert_eq!(secs("set_params", &none), Some(10));
        assert_eq!(secs("open_image", &none), Some(30));
        assert_eq!(secs("history", &none), Some(20));
        assert_eq!(secs("ai_model_ensure", &none), None);
        assert_eq!(secs("export_images", &none), None);
        assert_eq!(secs("print_photo", &none), None);
        assert_eq!(secs("engine_respawn", &none), None);
        assert_eq!(secs("", &none), Some(20));
    }

    // replies after a sleep of 1.2 s; the first run only
    #[cfg(unix)]
    const SLOW: &str = "read line\nsleep 1.2\necho '{\"ok\":true,\"rid\":1}'\nexec sleep 60";

    #[cfg(unix)]
    fn recording(engine: &super::Engine) -> std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>> {
        let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = events.clone();
        engine.link().set_events(move |e| sink.lock().unwrap().push(e));
        events
    }

    #[cfg(unix)]
    #[test]
    fn slow_request_says_so_once_then_ready() {
        let (root, bin) = script_engine("slow", SLOW);
        let mut engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let events = recording(&engine);
        engine.set_operation("set_params");
        engine.deadline_override = Some(Duration::from_millis(300));
        engine.request(serde_json::json!({ "cmd": "x" })).unwrap();
        let events = events.lock().unwrap().clone();
        assert_eq!(events, vec![serde_json::json!({ "state": "slow", "op": "set_params", "seconds": 0 }),
                                serde_json::json!({ "state": "ready", "epoch": 1 })]);
        drop(events);
        let _ = engine.conn.child.lock().unwrap().kill();
        drop(engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn restart_during_a_slow_request_releases_it() {
        let (root, bin) = script_engine("slow-kill", "read line\nexec sleep 60");
        let mut engine = super::Engine::spawn_once(&bin, &root, &root, 1, None, true).unwrap();
        let events = recording(&engine);
        engine.deadline_override = Some(Duration::from_millis(200));
        let link = engine.link();
        let killer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(600));
            link.restart();
        });
        let started = Instant::now();
        assert!(engine.request(serde_json::json!({ "cmd": "x" })).is_err());
        assert!(started.elapsed() < Duration::from_secs(3));
        killer.join().unwrap();
        assert_eq!(events.lock().unwrap().len(), 1);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn parent_death_helper() {
        let Some(path) = std::env::var_os("IMMAGE_PARENT_DEATH_TEST") else { return };
        let mut cmd = std::process::Command::new("sleep");
        cmd.arg("60");
        super::kill_with_parent(&mut cmd);
        let child = cmd.spawn().unwrap();
        std::fs::write(path, child.id().to_string()).unwrap();
        // Simulate abrupt application exit without dropping the child.
        std::process::exit(0);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn engine_dies_with_parent() {
        let path = std::env::temp_dir().join(format!("immage-parent-death-{}", std::process::id()));
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "engine::tests::parent_death_helper"])
            .env("IMMAGE_PARENT_DEATH_TEST", &path).status().unwrap();
        assert!(status.success());
        let pid = std::fs::read_to_string(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat"));
            if stat.as_ref().is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
                || stat.as_ref().is_ok_and(|s| s.split_once(") ").is_some_and(|(_, rest)| rest.starts_with('Z'))) {
                break;
            }
            assert!(Instant::now() < deadline, "orphan engine survived parent exit: {pid}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn folder_wait_times_out_cancels_and_handles_replies() {
        let (tx, rx) = std::sync::mpsc::channel();
        let started = Instant::now();
        assert!(super::Answer(rx, "gone".into()).wait_until(Duration::from_millis(10), || false)
            .unwrap_err().starts_with("Reading photos timed out"));
        assert!(started.elapsed() < Duration::from_secs(1));
        drop(tx);
        let (_tx, rx) = std::sync::mpsc::channel();
        assert_eq!(super::Answer(rx, "gone".into()).wait_until(Duration::from_secs(30), || true).unwrap_err(), "superseded");
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(serde_json::json!({"ok":true,"images":[]})).unwrap();
        assert!(super::Answer(rx, "gone".into()).wait_until(Duration::from_secs(1), || false).is_ok());
        let (tx, rx) = std::sync::mpsc::channel();
        drop(tx);
        assert_eq!(super::Answer(rx, "gone".into()).wait_until(Duration::from_secs(1), || false).unwrap_err(), "gone");
    }

    #[test]
    fn checkpoint_records_are_scoped_bounded_and_preserve_hashes() {
        let mut cache = CacheLog::default();
        let lookup = " 1.25 checkpoint lookup CL0 [full] demosaic 3 none --> (0/0) 4286x2844 sc=1.0000; pipe=0xabc run=2 hash=fffffffffffffffe state=abcdef bytes=195033216 hit=0";
        assert!(!cache.consume(lookup));
        assert!(cache.consume("[engine-cache] begin 42 render"));
        assert!(cache.consume(lookup));
        assert!(!cache.consume(" 1.26 pipe data: cache HIT"));
        assert!(cache.consume("[engine-cache] end"));
        assert!(!cache.consume(lookup));
        assert!(cache.consume("[engine-cache] begin 0 set"));
        assert!(cache.consume(" 1.27 cache invalidate [full] pipe=0xabc hash=abcdef reason=history"));
        let report = cache.report();
        assert_eq!(report["records"][0]["requestId"], 42);
        assert_eq!(report["records"][0]["engineAt"], 1250.0);
        assert_eq!(report["records"][0]["fields"]["hash"], "fffffffffffffffe");
        assert_eq!(report["records"][0]["line"], lookup);
        assert!(report["records"][1]["requestId"].is_null());
        assert_eq!(report["records"][1]["command"], "set");
        assert_eq!(report["records"][1]["sequence"], 2);
        for _ in 2..CACHE_RECORD_LIMIT + 3 { cache.consume(lookup); }
        assert_eq!(cache.records.len(), CACHE_RECORD_LIMIT);
        assert_eq!(cache.dropped, 3);
        cache = CacheLog::default();
        assert!(cache.records.is_empty() && cache.context.is_none() && cache.dropped == 0);
    }

    #[test]
    #[ignore = "requires IMMAGE_TEST_ENGINE and IMMAGE_TEST_RAW"]
    fn native_checkpoint_export() {
        let bin = std::env::var("IMMAGE_TEST_ENGINE").expect("engine binary");
        let raw = std::env::var("IMMAGE_TEST_RAW").expect("raw fixture");
        let runtime = std::env::temp_dir().join(format!("immage-cache-export-{}", std::process::id()));
        let mut engine = super::Engine::spawn(std::path::Path::new(&bin), &runtime, &runtime).unwrap();
        let fixture = runtime.join(std::path::Path::new(&raw).file_name().unwrap());
        std::fs::copy(&raw, &fixture).unwrap();
        engine.request(serde_json::json!({"cmd":"open", "path":fixture})).unwrap();
        engine.cache_trace(true).unwrap();
        engine.request(serde_json::json!({"cmd":"render", "width":700, "height":525, "draft":true,
            "diagnostic_request":42, "rgba":runtime.join("frame.rgba")})).unwrap();
        let report = engine.cache_report();
        let records = report["records"].as_array().unwrap();
        assert!(records.iter().any(|r| r["event"] == "checkpoint lookup" && r["requestId"] == 42
            && r["line"].as_str().unwrap().contains("demosaic")));
        assert!(records.iter().any(|r| r["event"] == "cache replace"));
        assert_eq!(report["droppedRecords"], 0);
        engine.cache_trace(false).unwrap();
        let stopped = engine.cache_report();
        engine.request(serde_json::json!({"cmd":"render", "width":500, "height":375,
            "draft":true, "rgba":runtime.join("frame.rgba")})).unwrap();
        assert_eq!(engine.cache_report()["records"], stopped["records"]);
        engine.cache_trace(true).unwrap();
        assert_eq!(engine.cache_report()["records"], serde_json::json!([]));
        engine.cache_trace(false).unwrap();
        engine.quit();
        std::fs::remove_dir_all(runtime).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn reap_kills_a_child_that_stays() {
        let child = std::sync::Mutex::new(std::process::Command::new("sleep").arg("30").spawn().unwrap());
        let t = Instant::now();
        reap(&child, Duration::from_millis(300));
        assert!(t.elapsed() < Duration::from_secs(5));
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
    }

    #[test]
    fn huge_pages_join_the_users_tunables() {
        use std::ffi::OsStr;
        assert_eq!(with_huge_pages(None).unwrap(), "glibc.malloc.hugetlb=1");
        assert_eq!(with_huge_pages(Some(OsStr::new(""))).unwrap(), "glibc.malloc.hugetlb=1");
        assert_eq!(with_huge_pages(Some(OsStr::new("glibc.malloc.arena_max=2"))).unwrap(),
                   "glibc.malloc.arena_max=2:glibc.malloc.hugetlb=1");
        assert!(with_huge_pages(Some(OsStr::new("glibc.malloc.hugetlb=0"))).is_none());
    }

    #[test]
    fn rocm_installed_with_or_without_rusticl() {
        let root = std::env::temp_dir().join(format!("immage-icd-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let vendors = root.join("etc/OpenCL/vendors");
        assert!(!rocm_installed(&root));
        std::fs::create_dir_all(&vendors).unwrap();
        std::fs::write(vendors.join("nvidia.icd"), "libnvidia-opencl.so.1\n").unwrap();
        assert!(!rocm_installed(&root));
        std::fs::write(vendors.join("rusticl.icd"), "libRusticlOpenCL.so.1\n").unwrap();
        assert!(!rocm_installed(&root));
        // AMD's own packages name the file by version
        std::fs::write(vendors.join("amdocl64_70100.icd"), "libamdocl64.so\n").unwrap();
        assert!(rocm_installed(&root));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn gpu_edits_on_by_default() {
        let root = std::env::temp_dir().join(format!("immage-gpu-edits-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let settings = Settings::load(&root);
        assert!(gpu_edits(&root));
        set_gpu_edits(&settings, false).unwrap();
        assert!(!gpu_edits(&root));
        set_gpu_edits(&settings, true).unwrap();
        assert!(gpu_edits(&root));
        // anything but on and off is the default
        settings.set(crate::settings::GPU_EDITS, "bogus").unwrap();
        assert!(gpu_edits(&root));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn thumb_threads_default_and_range() {
        let root = std::env::temp_dir().join(format!("immage-thumb-threads-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let settings = Settings::load(&root);
        assert_eq!(thumb_threads(&root), 2);
        for n in ["1", "4", "8", " 6 "] {
            settings.set(crate::settings::THUMB_THREADS, n).unwrap();
            assert_eq!(thumb_threads(&root), n.trim().parse::<u32>().unwrap(), "{n:?}");
        }
        // out of range or not a number: the default, never a count the engine would clamp
        for bad in ["0", "9", "-1", "many", ""] {
            settings.set(crate::settings::THUMB_THREADS, bad).unwrap();
            assert_eq!(thumb_threads(&root), 2, "{bad:?}");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    // main.c reads everything before --core as its own options and passes the
    // rest to darktable: the count must come before --core and --configdir
    // after it (bdff11e: the count's value once swallowed --configdir)
    #[cfg(unix)]
    #[test]
    fn engine_starts_with_thumb_threads_before_core_and_configdir_after() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("immage-engine-args-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let settings = Settings::load(&root);
        settings.set(crate::settings::THUMB_THREADS, "5").unwrap();
        settings.set(crate::settings::FILM_PACK, "89d780cd").unwrap();
        settings.set(crate::settings::LUT_FOLDER, "/looks/my luts").unwrap();
        let bin = root.join("engine");
        let seen = root.join("args");
        std::fs::write(&bin, format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nexec sleep 60\n", seen.display())).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut engine = super::Engine::spawn_once(&bin, &root, &root.join("models"), 1, None, true).unwrap();
        let mut args = String::new();
        for _ in 0..100 {
            args = std::fs::read_to_string(&seen).unwrap_or_default();
            if args.contains("--cachedir") { break; }
            std::thread::sleep(Duration::from_millis(50));
        }
        engine.quit();
        let list: Vec<&str> = args.lines().collect();
        let at = |a: &str| list.iter().position(|x| *x == a).unwrap_or_else(|| panic!("{a} missing in {list:?}"));
        assert_eq!(list[at("--thumb-threads") + 1], "5");
        assert!(at("--thumb-threads") < at("--core"));
        assert_eq!(list[at("--film-pack") + 1], "89d780cd");
        assert!(at("--film-pack") < at("--core"));
        assert_eq!(list[at("--lut-folder") + 1], "/looks/my luts");
        assert!(at("--lut-folder") < at("--core"));
        assert!(!args.contains("def_path"), "a --conf would keep the folder from changing");
        assert!(at("--models") < at("--core"));
        assert!(at("--core") < at("--configdir"));
        assert_eq!(list[at("--configdir") + 1], root.join("config").to_string_lossy());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn resource_level_validates() {
        let root = std::env::temp_dir().join(format!("immage-resources-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let settings = Settings::load(&root);
        assert_eq!(resource_level(&root), "default");
        set_resource_level(&settings, "large").unwrap();
        assert_eq!(resource_level(&root), "large");
        assert!(set_resource_level(&settings, "huge").is_err());
        settings.set(crate::settings::RESOURCES, "huge").unwrap();
        assert_eq!(resource_level(&root), "default");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn timings() {
        let m = parse_timing("     1.6279 [dev_pixelpipe] took 0.004 secs (0.018 CPU) [full] processed `rawprepare' on CPU").unwrap();
        assert_eq!((m.label.as_str(), m.kind.as_str(), m.pipe.as_str(), m.gpu), ("rawprepare", "module", "full", false));
        assert!((m.ms - 4.0).abs() < 1e-9 && (m.cpu_ms - 18.0).abs() < 1e-9);
        let c = parse_timing("     1.7357 [dt_ioppr_transform_image_colorspace] IOP_CS_LAB-->IOP_CS_RGB took 0.005 secs (0.008 CPU) [channelmixerrgb]").unwrap();
        assert_eq!((c.label.as_str(), c.kind.as_str()), ("colorspace for channelmixerrgb", "colorspace"));
        let g = parse_timing("     2.0 [dev_pixelpipe] took 0.010 secs (0.001 CPU) [full] processed `diffuse' on GPU with tiling, blended on GPU").unwrap();
        assert!(g.gpu && g.tiled);
        assert!(parse_timing("[engine] > {\"cmd\": \"render\"}").is_none());
    }
}
