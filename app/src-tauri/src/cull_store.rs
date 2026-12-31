// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The auto-cull store: plain files under the app's runtime directory
//! (`<runtime>/cull/`), no database. Each session (its decisions, every
//! override and what Apply wrote, for Undo) is one JSON file,
//! `session-<id>.json`, written beside and renamed so a reader never finds half
//! a file. Only the newest session of a scope label is kept, plus any older
//! one that is still applied (its Undo is pending). The measurements of each
//! photo are cached in an evictable [`DiskCache`] folder (`analysis/`), one
//! small file per photo. It is not darktable's library: a decision only
//! reaches ratings, flags and XMP sidecars when it is applied (cull_cmds.rs). Photos are keyed by file identity, the path, the
//! version (virtual copy) and the file's size and modification time, so an
//! edited or replaced file is measured again and never applied to by mistake.
use crate::cull_features::{Features, LAYOUT_LEN};
use crate::cull_measure::{FrameReading, Patch};
use crate::cull_review::{resolve, CullEdit, Light, Manual, ReviewFile};
use crate::cull_plan::{CullFactor, CullGrouping, CullReason, CullSettings, CullStatus, LearningCandidate, Planned, FEATURE_SET_VERSION};
use crate::cache::DiskCache;
use sha2::{Digest, Sha256};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[path = "cull_review_store.rs"]
mod review_store;

/// A photo, as the library names it: its file and which version of the file.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Hash, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullTarget {
    pub path: String,
    #[serde(default)]
    pub version: i64,
}

/// What a photo's library entry says now: the three things a cull writes.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullLibraryState {
    /// 0-5; 0 when rejected
    pub rating: u8,
    pub rejected: bool,
    /// bits: red 1, yellow 2, green 4, blue 8, purple 16
    pub labels: u32,
}

/// One photo's library entry before and after an apply, kept so Undo can put
/// it back (and tell when something else changed it since).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullApplied {
    pub target: CullTarget,
    pub before: CullLibraryState,
    pub after: CullLibraryState,
    /// the color label the photo's look-alike set gave it (0 none, or it had that color before)
    #[serde(default, skip_serializing_if = "is_zero")]
    pub set_label: u32,
    /// keywords this Apply added (not present before), so Undo removes only those
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub added_keywords: Vec<String>,
    /// an earlier cull's set keywords this Apply took off, which Undo gives back
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed_keywords: Vec<String>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl CullApplied {
    /// Whether Apply gave the photo a highlight rating or color, its set's color aside.
    pub fn highlighted(&self) -> bool {
        !self.after.rejected && (self.after.rating != self.before.rating || self.after.labels & !self.set_label != self.before.labels)
    }

    pub fn has_keywords(&self) -> bool {
        !(self.added_keywords.is_empty() && self.removed_keywords.is_empty())
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum CullSessionState {
    Planned,
    Applied,
    Undone,
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullFailure {
    pub path: String,
    pub error: String,
}

/// One past or current cull run.
#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullSession {
    pub id: i64,
    /// what was culled, for the History list (a folder's name, "Selection")
    pub scope_label: String,
    /// which scope was culled: `folder:<path>`, or `set:<hash>` of a selection's photos. Runs of one scope
    /// replace each other; a label (a folder's base name, "Selection") is only for display, and shared by
    /// unrelated scopes. Empty on a session made before the key: it is compared by its label.
    #[serde(default)]
    pub scope_key: String,
    pub state: CullSessionState,
    pub settings: CullSettings,
    pub total_count: i64,
    pub keep_count: i64,
    pub reject_count: i64,
    pub highlight_count: i64,
    pub group_count: i64,
    /// seconds since the epoch
    pub created_at: i64,
    pub updated_at: i64,
    /// photos that could not be analyzed, left out of the decisions
    pub failed: Vec<CullFailure>,
    /// how look-alikes were found in this run; None when none were looked for or the session
    /// was made before it was kept
    #[serde(default)]
    pub grouping: Option<CullGrouping>,
    /// the review history entries in force (what Undo steps back through)
    #[serde(default)]
    pub edit_count: u32,
    /// sets the user marked reviewed, and photos that differ from the proposal
    #[serde(default)]
    pub reviewed_count: u32,
    #[serde(default)]
    pub edited_count: u32,
    /// photos Apply gave a highlight rating or color (`highlight_count` is those it could)
    #[serde(default)]
    pub highlighted_count: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullDecision {
    pub id: i64,
    pub session_id: i64,
    pub path: String,
    pub version: i64,
    /// other files that take this photo's decision (a RAW's JPEG, say)
    pub backing: Vec<CullTarget>,
    /// the planner's verdict
    pub proposed: CullStatus,
    /// the user's override, if any
    pub final_status: Option<CullStatus>,
    /// the verdict that counts: the override, else the proposal
    pub status: CullStatus,
    pub reason: CullReason,
    /// 1-based set number, when the photo is one of a set of look-alikes
    pub group: Option<u32>,
    /// the set's best frame (for a duplicate, the one it lost to)
    pub best_path: Option<String>,
    /// the set's best frame is this photo
    pub best: bool,
    pub highlight: bool,
    pub merit: f64,
    pub factors: Vec<CullFactor>,
    /// where a frame rejected as soft is softest
    pub soft_spot: Option<Patch>,
    pub reading: FrameReading,
    /// the file's size and modification time (ms) when it was analyzed
    pub file_size: i64,
    pub file_modified_ms: i64,
    /// written to the library by Apply and not yet undone
    pub applied: bool,
    /// the planner's set for this frame, `group` being the effective one (a review may move it)
    #[serde(default)]
    pub proposed_group: Option<u32>,
    /// the planner's best mark, `best` being the effective one
    #[serde(default)]
    pub proposed_best: bool,
    /// Original candidate metadata. Older sessions cannot supply a baseline for learning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(skip)]
    pub learning: Option<LearningCandidate>,
    /// this frame's status, best mark or set differs from the proposal (the "You" tag)
    #[serde(default)]
    pub edited: bool,
    /// capture time (seconds since the epoch) when the file has one; orders a set's frames
    #[serde(default)]
    pub captured: Option<i64>,
}

/// A cull that can be resumed: one row of the Culling card's "Unfinished culls" and of the folder tree's rings.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullUnfinished {
    pub id: i64,
    pub label: String,
    pub key: String,
    /// the folder to open to review it: a folder cull's own, else the deepest one holding all its photos
    /// (None when there is none but a filesystem root)
    pub folder: Option<String>,
    /// some photo is in a subfolder of `folder`, not directly in it
    pub nested: bool,
    pub set_count: i64,
    pub reviewed_count: i64,
    pub edit_count: i64,
    pub photo_count: i64,
    pub updated_at: i64,
}

/// A path's folder as its parts, split at either separator ("" first for one starting with a separator).
fn dir_parts(path: &str) -> Vec<&str> {
    let mut parts: Vec<&str> = path.split(['/', '\\']).collect();
    parts.pop();
    parts
}

/// The deepest folder holding every path, and whether some path is below it rather than directly in it.
/// None when they share only a filesystem root, a drive letter or a network host, or nothing.
fn common_folder<'a>(mut paths: impl Iterator<Item = &'a str>) -> Option<(String, bool)> {
    let first = paths.next()?;
    let mut common = dir_parts(first);
    let mut nested = false;
    for path in paths {
        let parts = dir_parts(path);
        let same = common.iter().zip(&parts).take_while(|(a, b)| a == b).count();
        nested |= same < common.len() || same < parts.len();
        common.truncate(same);
    }
    let named = common.iter().filter(|p| !p.is_empty()).count();
    let drive = common.first().is_some_and(|p| p.len() == 2 && p.ends_with(':'));
    let unc = common.len() > 1 && common[0].is_empty() && common[1].is_empty();
    if named == 0 || (drive && named == 1) || (unc && named == 1) {
        return None;
    }
    // the part of the first path up to there, with its own separators
    let length = common.iter().map(|p| p.len()).sum::<usize>() + common.len() - 1;
    Some((first[..length].to_string(), nested))
}

/// The folder a cull is opened in: a `folder:` key names it; a selection's (or an old, keyless) cull
/// has the deepest folder of its photos.
fn cull_folder(key: &str, records: &[Record]) -> (Option<String>, bool) {
    let paths = records.iter().map(|r| r.decision.path.as_str());
    let Some(folder) = key.strip_prefix("folder:") else {
        return common_folder(paths).map_or((None, false), |(f, nested)| (Some(f), nested));
    };
    // the key drops trailing separators, which leaves nothing of "/" and a drive-relative "C:"
    let nested = paths.map(|p| dir_parts(p).join("/")).any(|d| d != folder.replace('\\', "/"));
    let folder = match folder {
        "" => "/".to_string(),
        f if f.len() == 2 && f.ends_with(':') => format!("{f}\\"),
        f => f.to_string(),
    };
    (Some(folder), nested)
}

/// A photo with what the planner needs about its file.
pub struct Item {
    pub target: CullTarget,
    pub backing: Vec<CullTarget>,
    pub size: i64,
    pub modified_ms: i64,
    pub captured: Option<i64>,
    pub planned: Planned,
}

/// The file format version of a session file; a file of another version is
/// skipped (with a log line), never guessed at. 2: the reading is `cull_measure`'s.
const FILE_VERSION: u32 = 2;

/// Decision ids are `session id * ID_STRIDE + index + 1`, so a decision names
/// its session without a lookup and ids never repeat across sessions.
const ID_STRIDE: i64 = 1 << 24;

/// How long an Apply's per-photo notes may wait in memory before they are
/// written: rewriting a whole session file for each of thousands of photos
/// would cost more than the apply. The store's drop and every state change
/// write at once.
const FLUSH_EVERY: Duration = Duration::from_millis(500);

/// What a photo's analysis caches: its reading, the color layout and histogram that group it and
/// its capture time (None when the file has none, which a later run does not look up again).
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Cached {
    pub reading: FrameReading,
    pub layout: Vec<u8>,
    pub histogram: Vec<u8>,
    pub captured: Option<i64>,
    /// the modified time of the photo's sidecar when `captured` was read, None without one; a sidecar
    /// written since may hold a corrected capture time
    #[serde(default)]
    pub sidecar_ms: Option<i64>,
}

impl Cached {
    pub fn of(features: &Features, captured: Option<i64>, sidecar_ms: Option<i64>) -> Self {
        Self { reading: features.reading.clone(), layout: features.layout.clone(), histogram: features.histogram.clone(), captured, sidecar_ms }
    }

    /// The measurements back, None when the cached fingerprint, layout or histogram no longer
    /// reads (then the photo is measured again).
    pub fn into_features(self) -> Option<(Features, Option<i64>)> {
        let ok = self.reading.fingerprint().is_some() && self.layout.len() == LAYOUT_LEN && self.histogram.len() == 64;
        ok.then_some((Features { reading: self.reading, layout: self.layout, histogram: self.histogram }, self.captured))
    }
}

/// The cached CLIP embeddings: a different model or preprocessing needs a new value, so old ones are not read.
pub const EMBEDDING_VERSION: &str = "clip-vit-base-patch32-immage-1";
pub const EMBEDDING_LEN: usize = 512;

/// The most the analysis cache may hold (a few hundred bytes per photo).
const CACHE_LIMIT: u64 = 256 * 1024 * 1024;

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct Record {
    decision: CullDecision,
    #[serde(default)]
    applied_records: Vec<CullApplied>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    version: u32,
    feature_set_version: String,
    session: CullSession,
    decisions: Vec<Record>,
}

struct Slot {
    file: SessionFile,
    dirty: bool,
    flushed: Instant,
    /// what the user decided over the proposal in `file` (cull_review.rs), in its own file
    review: ReviewFile,
    /// the effective state of every photo, rebuilt when the review changes
    light: Light,
    /// the effective decisions in full, built when a reader asks and dropped when anything changes
    eff: Option<Vec<CullDecision>>,
    review_dirty: bool,
    review_flushed: Instant,
    /// a new session whose first write is still on its way: a prune neither counts it as its scope's
    /// newest nor removes it, and the session list leaves it out, since a failed write drops it
    unwritten: bool,
}

impl Slot {
    /// An Apply that was cut off (Immage quit, or the disk failed): photos were written, and the records that take
    /// them back are here only. An undone session has none to protect: `undo_session_with` leaves the session applied
    /// while any could still be used.
    fn half_applied(&self) -> bool {
        self.file.session.state == CullSessionState::Planned && self.file.decisions.iter().any(|d| !d.applied_records.is_empty())
    }

    fn new(file: SessionFile, review: ReviewFile) -> Self {
        let light = {
            let proposal: Vec<&CullDecision> = file.decisions.iter().map(|r| &r.decision).collect();
            resolve(&proposal, &review.manual, &review.sets)
        };
        let mut slot = Self { file, dirty: false, flushed: Instant::now(), review, light, eff: None, review_dirty: false, review_flushed: Instant::now(), unwritten: false };
        slot.refresh_counts();
        slot
    }

    fn proposal(&self) -> Vec<&CullDecision> {
        self.file.decisions.iter().map(|r| &r.decision).collect()
    }

    /// Recomputes the effective state after the review changed.
    fn rebuild(&mut self) {
        self.light = resolve(&self.proposal(), &self.review.manual, &self.review.sets);
        self.eff = None;
        self.refresh_counts();
    }

    fn refresh_counts(&mut self) {
        let (keep, reject, groups, reviewed, edited) = self.light.counts();
        let s = &mut self.file.session;
        s.keep_count = keep;
        s.reject_count = reject;
        s.group_count = groups;
        s.edit_count = self.review.cursor;
        s.reviewed_count = reviewed;
        s.edited_count = edited;
        s.highlighted_count = self.file.decisions.iter().filter(|r| r.applied_records.iter().any(CullApplied::highlighted)).count() as u32;
    }

    fn decisions(&mut self) -> &Vec<CullDecision> {
        if self.eff.is_none() {
            let all = self.light.all(&self.proposal(), &self.review.manual);
            self.eff = Some(all);
        }
        self.eff.as_ref().expect("built above")
    }
}

struct Shared {
    dir: PathBuf,
    sessions: BTreeMap<i64, Slot>,
    last_id: i64,
    cache: Arc<DiskCache>,
    /// sessions an Apply or Undo is writing: their review cannot be edited meanwhile
    applying: std::collections::HashSet<i64>,
    /// sessions a re-run superseded while the user had edited them, kept in memory (their files are
    /// gone) so `cull_carry_edits` can still bring the edits over; at most `RETIRED_KEPT`
    retired: BTreeMap<i64, Slot>,
    /// does every file write, rename and removal of this folder, so none happens under the lock
    writer: Writer,
}

/// How many superseded, edited sessions wait in memory for a carry.
const RETIRED_KEPT: usize = 4;

/// A file job of the store's writer.
enum Op {
    Write(Vec<u8>),
    Remove,
    Learning(Box<dyn FnOnce() + Send>),
}

struct Job {
    path: PathBuf,
    op: Op,
    done: Option<mpsc::Sender<Result<(), String>>>,
    learning: Vec<crate::cull_learn_log::Delta>,
}

fn run_job(job: Job) {
    let result = match job.op {
        Op::Write(bytes) => job
            .path
            .parent()
            .map_or(Ok(()), |dir| std::fs::create_dir_all(dir).map_err(|e| format!("culling store: {e}")))
            .and_then(|_| write_atomic(&job.path, &bytes)),
        Op::Remove => {
            let _ = std::fs::remove_file(&job.path);
            Ok(())
        }
        Op::Learning(task) => {
            task();
            return;
        }
    };
    let written = result.is_ok();
    if let Some(done) = job.done {
        let _ = done.send(result);
    }
    if written && !job.learning.is_empty() {
        if let Some(dir) = job.path.parent() {
            if let Err(error) = crate::cull_learn_log::apply(dir, job.learning) {
                eprintln!("[cull] learning update failed: {error}");
            }
        }
    }
}

/// The folder's file writer: one thread taking jobs in the order they were queued. Jobs are queued
/// under the `Shared` lock, so they reach the disk in the order the state changed and an older
/// snapshot never lands over a newer one. The thread takes no lock; callers wait for a job's answer
/// (`Pending`) after releasing theirs. Without a thread (spawn failed, or it died) a job runs where it is
/// queued, under the caller's lock: a degraded path that keeps the order and writes under the lock.
struct Writer(Option<mpsc::Sender<Job>>);

impl Writer {
    fn start() -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        match std::thread::Builder::new().name("cull-store".into()).spawn(move || rx.into_iter().for_each(run_job)) {
            Ok(_) => Self(Some(tx)),
            Err(error) => {
                eprintln!("cull: no store writer thread ({error}); writing in place");
                Self(None)
            }
        }
    }

    fn queue(&self, path: PathBuf, op: Op) {
        self.send(Job { path, op, done: None, learning: Vec::new() });
    }

    /// Queues a job whose outcome the caller waits for.
    fn queue_waited(&self, path: PathBuf, op: Op) -> mpsc::Receiver<Result<(), String>> {
        let (done, rx) = mpsc::channel();
        self.send(Job { path, op, done: Some(done), learning: Vec::new() });
        rx
    }

    /// Learning jobs never fall back to I/O under the Store lock.
    fn try_queue(&self, job: Job) -> Result<(), String> {
        self.0.as_ref().ok_or("culling store: no writer")?.send(job)
            .map_err(|_| "culling store: the writer stopped".into())
    }

    fn send(&self, job: Job) {
        match &self.0 {
            Some(tx) => {
                if let Err(mpsc::SendError(job)) = tx.send(job) {
                    run_job(job);
                }
            }
            None => run_job(job),
        }
    }
}

/// Removals queued by a delete or a prune; `wait` (outside the lock) returns once the files are gone.
#[derive(Default)]
#[must_use]
struct Removals(Vec<mpsc::Receiver<Result<(), String>>>);

impl Removals {
    fn wait(self) {
        for rx in self.0 {
            let _ = rx.recv();
        }
    }
}

/// A session or review file queued for writing; `Store::finish` waits for it, outside the lock.
#[must_use]
struct Pending {
    session: i64,
    review: bool,
    rx: mpsc::Receiver<Result<(), String>>,
}

/// One `Shared` per folder for the life of the process: commands open a
/// `Store` each, and all of them see the same sessions behind one lock. The
/// registry's lock only finds a folder's cell; the folder is loaded in the
/// cell's `get_or_init`, with no lock held.
type Cell = Arc<OnceLock<Arc<Mutex<Shared>>>>;

fn registry() -> &'static Mutex<HashMap<PathBuf, Cell>> {
    static REGISTRY: OnceLock<Mutex<HashMap<PathBuf, Cell>>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

pub struct Store {
    shared: Arc<Mutex<Shared>>,
    cache: Arc<DiskCache>,
    /// the session this store holds busy for its own edit (`edit_session`)
    held: Option<i64>,
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

fn session_name(id: i64) -> String {
    format!("session-{id}.json")
}

/// The user's review of a session, beside it.
fn review_name(id: i64) -> String {
    format!("session-{id}.review.json")
}

/// Written beside and renamed, so a crash leaves the old file or the new one.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("culling store: bad path")?;
    let part = path.with_file_name(format!(".{name}.part"));
    std::fs::write(&part, bytes).map_err(|e| format!("culling store: {e}"))?;
    std::fs::rename(&part, path).map_err(|e| {
        let _ = std::fs::remove_file(&part);
        format!("culling store: {e}")
    })
}

fn read_session_file(path: &Path) -> Option<SessionFile> {
    let loaded = std::fs::read(path)
        .map_err(|e| e.to_string())
        .and_then(|bytes| serde_json::from_slice::<SessionFile>(&bytes).map_err(|e| e.to_string()))
        .and_then(|file| if file.version == FILE_VERSION { Ok(file) } else { Err(format!("version {}", file.version)) });
    match loaded {
        Ok(file) => Some(file),
        Err(error) => {
            eprintln!("cull: skipping {}: {error}", path.display());
            None
        }
    }
}

/// A review file that fits its session, or None: a damaged one, or one of another session, size or
/// version, is renamed `.bad` (with a log line) and the review starts empty. The proposal is never at risk.
fn read_review_file(path: &Path, id: i64, count: i64) -> Option<ReviewFile> {
    let loaded = std::fs::read(path)
        .map_err(|e| e.to_string())
        .and_then(|bytes| serde_json::from_slice::<ReviewFile>(&bytes).map_err(|e| e.to_string()))
        .and_then(|r| if r.fits(id, count) { Ok(r) } else { Err("it is not for this session".to_string()) });
    match loaded {
        Ok(review) => Some(review),
        Err(error) => {
            eprintln!("cull: setting aside {}: {error}", path.display());
            let mut bad = path.as_os_str().to_owned();
            bad.push(".bad");
            let _ = std::fs::rename(path, PathBuf::from(bad));
            None
        }
    }
}

impl Shared {
    fn load(dir: &Path) -> Self {
        let mut sessions = BTreeMap::new();
        let mut last_id = std::fs::read_to_string(dir.join("counter")).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(0);
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            // a leftover .part is a write that never finished
            if name.starts_with('.') && name.ends_with(".part") {
                let _ = std::fs::remove_file(entry.path());
                continue;
            }
            let Some(id) = name.strip_prefix("session-").and_then(|n| n.strip_suffix(".json")).and_then(|n| n.parse::<i64>().ok()) else {
                continue;
            };
            if let Some(mut file) = read_session_file(&entry.path()).filter(|f| f.session.id == id) {
                last_id = last_id.max(id);
                let review_path = dir.join(review_name(id));
                let had_file = review_path.exists();
                let count = file.decisions.len() as i64;
                let groups = file.decisions.iter().filter_map(|r| r.decision.group).max().unwrap_or(0);
                let fresh = ReviewFile::new(id, count, groups);
                let mut review = if had_file { read_review_file(&review_path, id, count).unwrap_or(fresh) } else { fresh };
                // a session saved before reviews existed kept the user's calls in the decision itself
                let legacy = !had_file && file.decisions.iter().any(|r| r.decision.final_status.is_some());
                if legacy {
                    for r in file.decisions.iter_mut() {
                        if let Some(status) = r.decision.final_status.take() {
                            if status != r.decision.proposed {
                                review.manual.insert(r.decision.id, Manual { status: Some(status), ..Default::default() });
                            }
                        }
                        r.decision.status = r.decision.proposed;
                    }
                }
                let mut slot = Slot::new(file, review);
                slot.dirty = legacy;
                slot.review_dirty = legacy;
                sessions.insert(id, slot);
            }
        }
        let cache = DiskCache::new(dir.join("analysis"), CACHE_LIMIT, false);
        Self { dir: dir.to_path_buf(), sessions, last_id, cache, applying: Default::default(), retired: BTreeMap::new(), writer: Writer::start() }
    }

    /// Queues the session file; the slot counts as clean from here (a failed write marks it dirty
    /// again, `Store::finish`). None when there is no such session.
    fn save(&mut self, id: i64) -> Result<Option<Pending>, String> {
        let dir = self.dir.clone();
        let Some(slot) = self.sessions.get_mut(&id) else { return Ok(None) };
        let bytes = serde_json::to_vec(&slot.file).map_err(|e| e.to_string())?;
        slot.dirty = false;
        slot.flushed = Instant::now();
        let rx = self.writer.queue_waited(dir.join(session_name(id)), Op::Write(bytes));
        Ok(Some(Pending { session: id, review: false, rx }))
    }

    /// Queues the review file (an empty review has none).
    fn save_review(&mut self, id: i64) -> Result<Option<Pending>, String> {
        self.save_review_with_learning(id, Vec::new())
    }

    fn save_review_with_learning(&mut self, id: i64, learning: Vec<crate::cull_learn_log::Delta>) -> Result<Option<Pending>, String> {
        let path = self.dir.join(review_name(id));
        let Some(slot) = self.sessions.get_mut(&id) else { return Ok(None) };
        let op = if slot.review.is_empty() { Op::Remove } else { Op::Write(serde_json::to_vec(&slot.review).map_err(|e| e.to_string())?) };
        let rx = if learning.is_empty() {
            self.writer.queue_waited(path, op)
        } else {
            let (done, rx) = mpsc::channel();
            self.writer.try_queue(Job { path, op, done: Some(done), learning })?;
            rx
        };
        slot.review_dirty = false;
        slot.review_flushed = Instant::now();
        Ok(Some(Pending { session: id, review: true, rx }))
    }

    /// Queues every changed session and review file.
    fn flush_dirty(&mut self) -> Vec<Pending> {
        let ids: Vec<i64> = self.sessions.iter().filter(|(_, s)| s.dirty || s.review_dirty).map(|(id, _)| *id).collect();
        let mut pending = Vec::new();
        for id in ids {
            let dirty = self.sessions.get(&id).is_some_and(|s| s.dirty);
            let review_dirty = self.sessions.get(&id).is_some_and(|s| s.review_dirty);
            let queued = [dirty.then(|| self.save(id)), review_dirty.then(|| self.save_review(id))];
            for result in queued.into_iter().flatten() {
                match result {
                    Ok(p) => pending.extend(p),
                    Err(error) => eprintln!("cull: {error}"),
                }
            }
        }
        pending
    }

    fn slot(&mut self, id: i64) -> Result<&mut Slot, String> {
        self.sessions.get_mut(&id).ok_or_else(|| "no such cull session".to_string())
    }

    fn decision_slot(&mut self, decision_id: i64) -> Option<(i64, usize)> {
        let (session, index) = (decision_id.div_euclid(ID_STRIDE), (decision_id.rem_euclid(ID_STRIDE) - 1) as usize);
        let found = self.sessions.get(&session)?.file.decisions.get(index).is_some_and(|r| r.decision.id == decision_id);
        found.then_some((session, index))
    }

    /// Keeps the newest session of a scope, and any older one still
    /// applied (its Undo is pending) or cut off while it was; the rest of that scope are deleted. A session of another scope is
    /// never touched, whatever its label says.
    /// Returns the removals it queued, for the caller to wait on outside the lock.
    fn prune(&mut self, key: &str, label: &str) -> Removals {
        // a session from before the key has none: it is the same scope when its label is, as it always was
        let same = |s: &CullSession| if key.is_empty() { s.scope_key.is_empty() && s.scope_label == label } else { s.scope_key == key || (s.scope_key.is_empty() && s.scope_label == label) };
        let Some(newest) = self.sessions.values().filter(|s| !s.unwritten && same(&s.file.session)).map(|s| s.file.session.id).max() else {
            return Removals::default();
        };
        // a session an Apply or Undo is writing is never pruned: it is the one holding the records
        let stale: Vec<i64> = self
            .sessions
            .values()
            .filter(|s| !s.unwritten && same(&s.file.session) && s.file.session.id != newest && s.file.session.state != CullSessionState::Applied && !s.half_applied() && !self.applying.contains(&s.file.session.id))
            .map(|s| s.file.session.id)
            .collect();
        let mut removals = Removals::default();
        for id in stale {
            if let Some(slot) = self.sessions.remove(&id) {
                if !slot.review.is_empty() {
                    self.retired.insert(id, slot);
                    while self.retired.len() > RETIRED_KEPT {
                        self.retired.pop_first();
                    }
                }
            }
            removals.0.extend(self.remove_files(id).0);
        }
        removals
    }

    /// Queues the removal of a session's files.
    fn remove_files(&self, id: i64) -> Removals {
        Removals(vec![
            self.writer.queue_waited(self.dir.join(session_name(id)), Op::Remove),
            self.writer.queue_waited(self.dir.join(review_name(id)), Op::Remove),
        ])
    }

    fn next_id(&mut self) -> i64 {
        self.last_id += 1;
        // queued ahead of the new session's file, which its creator waits for
        self.writer.queue(self.dir.join("counter"), Op::Write(self.last_id.to_string().into_bytes()));
        self.last_id
    }
}

impl Drop for Store {
    fn drop(&mut self) {
        let pending = self.lock().flush_dirty();
        if let Err(error) = self.finish(pending) {
            eprintln!("cull: {error}");
        }
    }
}

impl Store {
    /// Opens the store in `dir` (made when the first session is written).
    pub fn open(dir: &Path) -> Result<Self, String> {
        let cell = registry().lock().unwrap_or_else(|e| e.into_inner()).entry(dir.to_path_buf()).or_default().clone();
        let shared = cell.get_or_init(|| Arc::new(Mutex::new(Shared::load(dir)))).clone();
        let cache = shared.lock().unwrap_or_else(|e| e.into_inner()).cache.clone();
        Ok(Self { shared, cache, held: None })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Shared> {
        self.shared.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn learning_examples(&self) -> Result<Vec<crate::cull_learn::Example>, String> {
        self.learning_task(crate::cull_learn_log::load)
    }

    pub fn backup_learning(&self) -> Result<Option<Vec<u8>>, String> {
        self.learning_task(crate::cull_learn_log::backup)
    }

    pub fn restore_learning_backup(&self, bytes: Vec<u8>, pre: &Path) -> Result<(), String> {
        let pre = pre.to_path_buf();
        self.learning_task(move |dir| crate::cull_learn_log::restore_backup(dir, &bytes, &pre))
    }

    pub fn forget_learning(&self) -> Result<u32, String> {
        self.learning_task(crate::cull_learn_log::clear)
    }

    fn learning_task<T: Send + 'static>(&self, work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static) -> Result<T, String> {
        let (done, rx) = mpsc::channel();
        {
            let shared = self.lock();
            let dir = shared.dir.clone();
            let task = Box::new(move || { let _ = done.send(work(&dir)); });
            shared.writer.try_queue(Job { path: PathBuf::new(), op: Op::Learning(task), done: None, learning: Vec::new() })?;
        }
        rx.recv().map_err(|_| "culling store: the writer stopped".to_string())?
    }

    /// Waits for queued writes; call it with the lock released. A write that failed marks its slot
    /// dirty again, so the next flush retries it; the first error is returned.
    fn finish(&self, pending: impl IntoIterator<Item = Pending>) -> Result<(), String> {
        let mut first = None;
        for p in pending {
            if let Err(error) = p.rx.recv().unwrap_or_else(|_| Err("culling store: the writer stopped".into())) {
                if let Some(slot) = self.lock().sessions.get_mut(&p.session) {
                    if p.review { slot.review_dirty = true } else { slot.dirty = true }
                }
                first.get_or_insert(error);
            }
        }
        first.map_or(Ok(()), Err)
    }

    /// Forgets the in-memory sessions of `dir`, as a restart would, so the
    /// next `open` reads the files again.
    #[cfg(test)]
    pub fn forget(dir: &Path) {
        let cell = registry().lock().unwrap().remove(dir);
        if let Some(shared) = cell.as_ref().and_then(|c| c.get()) {
            let pending = shared.lock().unwrap().flush_dirty();
            for p in pending {
                let _ = p.rx.recv();
            }
        }
    }

    fn cache_name(target: &CullTarget, size: i64, modified_ms: i64) -> String {
        let key = format!("{}\0{}\0{size}\0{modified_ms}\0{FEATURE_SET_VERSION}", target.path, target.version);
        let digest = Sha256::digest(key.as_bytes());
        format!("a-{}.json", digest.iter().map(|b| format!("{b:02x}")).collect::<String>())
    }

    /// The cached measurements of a photo, if its file is the one measured.
    pub fn cached(&self, target: &CullTarget, size: i64, modified_ms: i64) -> Option<Cached> {
        let bytes = self.cache.read(&Self::cache_name(target, size, modified_ms))?;
        serde_json::from_slice::<Cached>(&bytes).ok()
    }

    pub fn cache_put(&self, target: &CullTarget, size: i64, modified_ms: i64, cached: &Cached) -> Result<(), String> {
        let bytes = serde_json::to_vec(cached).map_err(|e| e.to_string())?;
        self.cache.write(&Self::cache_name(target, size, modified_ms), &bytes)
    }

    fn embedding_name(target: &CullTarget, size: i64, modified_ms: i64) -> String {
        let key = format!("{}\0{}\0{size}\0{modified_ms}\0{EMBEDDING_VERSION}", target.path, target.version);
        let digest = Sha256::digest(key.as_bytes());
        format!("e-{}.bin", digest.iter().map(|b| format!("{b:02x}")).collect::<String>())
    }

    /// The photo's CLIP embedding (512 floats), kept apart from the measurements so a run
    /// that does not use CLIP never pays for it and one that does measures each photo once.
    pub fn embedding(&self, target: &CullTarget, size: i64, modified_ms: i64) -> Option<Vec<f32>> {
        let bytes = self.cache.read(&Self::embedding_name(target, size, modified_ms))?;
        if bytes.len() != EMBEDDING_LEN * 4 {
            return None;
        }
        let values: Vec<f32> = bytes.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes(*c)).collect();
        values.iter().all(|v| v.is_finite()).then_some(values)
    }

    pub fn embedding_put(&self, target: &CullTarget, size: i64, modified_ms: i64, values: &[f32]) -> Result<(), String> {
        if values.len() != EMBEDDING_LEN {
            return Err("not a CLIP embedding".into());
        }
        let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
        self.cache.write(&Self::embedding_name(target, size, modified_ms), &bytes)
    }

    /// Drops all cached measurements; returns how many.
    pub fn cache_clear(&self) -> Result<usize, String> {
        let count = std::fs::read_dir(self.cache.dir()).map_or(0, |d| d.flatten().filter(|e| !e.file_name().to_string_lossy().starts_with('.')).count());
        self.cache.clear();
        Ok(count)
    }

    /// Records a plan as a new session and returns it with its decisions.
    /// An older session of the same scope label is dropped unless it is still
    /// applied.
    #[cfg(test)]
    pub fn create_session(
        &mut self,
        scope_label: &str,
        settings: &CullSettings,
        items: Vec<Item>,
        failed: Vec<CullFailure>,
    ) -> Result<(CullSession, Vec<CullDecision>), String> {
        self.create_session_with(scope_label, "", settings, items, failed, None)
    }

    /// `create_session`, also recording how the look-alikes were found.
    pub fn create_session_with(
        &mut self,
        scope_label: &str,
        scope_key: &str,
        settings: &CullSettings,
        items: Vec<Item>,
        failed: Vec<CullFailure>,
        grouping: Option<CullGrouping>,
    ) -> Result<(CullSession, Vec<CullDecision>), String> {
        let total = items.len() as i64;
        if total >= ID_STRIDE - 1 {
            return Err("too many photos for one cull".into());
        }
        // a run that could read no photo (a drive that went away) has nothing to show, and must not replace
        // the scope's earlier cull and its review
        if items.is_empty() && !failed.is_empty() {
            return Err("cull.error.nothingRead".into());
        }
        let rejects = items.iter().filter(|i| i.planned.proposed == CullStatus::Reject).count() as i64;
        let highlights = items.iter().filter(|i| i.planned.highlight).count() as i64;
        let groups = items.iter().filter_map(|i| i.planned.group).max().unwrap_or(0) as i64;
        let when = now();
        let mut shared = self.lock();
        let id = shared.next_id();
        let session = CullSession {
            id,
            scope_label: scope_label.to_string(),
            scope_key: scope_key.to_string(),
            state: CullSessionState::Planned,
            settings: settings.clone(),
            total_count: total,
            keep_count: total - rejects,
            reject_count: rejects,
            highlight_count: highlights,
            group_count: groups,
            created_at: when,
            updated_at: when,
            failed,
            grouping,
            edit_count: 0,
            reviewed_count: 0,
            edited_count: 0,
            highlighted_count: 0,
        };
        // the same order the review reads: by path, then version
        let mut items = items;
        items.sort_by(|a, b| (&a.target.path, a.target.version).cmp(&(&b.target.path, b.target.version)));
        let decisions: Vec<Record> = items
            .into_iter()
            .enumerate()
            .map(|(index, item)| {
                let p = item.planned;
                Record {
                    decision: CullDecision {
                        id: id * ID_STRIDE + index as i64 + 1,
                        session_id: id,
                        path: item.target.path,
                        version: item.target.version,
                        backing: item.backing,
                        proposed: p.proposed,
                        final_status: None,
                        status: p.proposed,
                        // the set's best frame is the one a duplicate lost to, or a BestInGroup
                        best: p.reason == CullReason::BestInGroup,
                        reason: p.reason,
                        group: p.group,
                        best_path: p.best_path,
                        highlight: p.highlight,
                        merit: p.merit,
                        factors: p.factors,
                        soft_spot: p.soft_spot,
                        reading: p.reading,
                        file_size: item.size,
                        file_modified_ms: item.modified_ms,
                        applied: false,
                        proposed_group: p.group,
                        proposed_best: p.reason == CullReason::BestInGroup,
                        learning: p.learning,
                        edited: false,
                        captured: item.captured,
                    },
                    applied_records: Vec::new(),
                }
            })
            .collect();
        let file = SessionFile { version: FILE_VERSION, feature_set_version: FEATURE_SET_VERSION.to_string(), session: session.clone(), decisions };
        let out = file.decisions.iter().map(|r| r.decision.clone()).collect();
        let review = ReviewFile::new(id, file.decisions.len() as i64, groups as u32);
        let mut slot = Slot::new(file, review);
        slot.dirty = true;
        slot.unwritten = true;
        shared.sessions.insert(id, slot);
        let pending = match shared.save(id) {
            Ok(p) => p,
            Err(error) => {
                shared.sessions.remove(&id);
                return Err(error);
            }
        };
        drop(shared);
        // written first: a failed write must not delete the session it replaces
        if let Err(error) = self.finish(pending) {
            self.lock().sessions.remove(&id);
            return Err(error);
        }
        let removals = {
            let mut shared = self.lock();
            if let Some(slot) = shared.sessions.get_mut(&id) {
                slot.unwritten = false;
            }
            shared.prune(scope_key, scope_label)
        };
        removals.wait();
        Ok((session, out))
    }

    pub fn session(&self, id: i64) -> Result<Option<CullSession>, String> {
        Ok(self.lock().sessions.get(&id).map(|s| s.file.session.clone()))
    }

    /// Newest first.
    pub fn sessions(&self) -> Result<Vec<CullSession>, String> {
        let mut all: Vec<CullSession> = self.lock().sessions.values().filter(|s| !s.unwritten).map(|s| s.file.session.clone()).collect();
        all.sort_by_key(|s| std::cmp::Reverse((s.updated_at, s.id)));
        Ok(all)
    }

    /// The culls not applied yet (planned, or applied and undone), newest first. Sessions being written by an
    /// Apply or Undo are left out. Reads only what is in memory: no photo's file is touched.
    pub fn unfinished(&self) -> Result<Vec<CullUnfinished>, String> {
        let shared = self.lock();
        let mut all: Vec<CullUnfinished> = shared
            .sessions
            .values()
            .filter(|s| !s.unwritten && s.file.session.state != CullSessionState::Applied && !shared.applying.contains(&s.file.session.id))
            .map(|s| {
                let session = &s.file.session;
                let (folder, nested) = cull_folder(&session.scope_key, &s.file.decisions);
                // a review edit writes only the review file, so after a restart its time is in the review's log
                let reviewed_at = s.review.log.iter().map(|e| e.at).max().unwrap_or(0);
                CullUnfinished {
                    id: session.id,
                    label: session.scope_label.clone(),
                    key: session.scope_key.clone(),
                    folder,
                    nested,
                    set_count: s.light.sets.len() as i64,
                    reviewed_count: s.light.sets.values().filter(|set| set.reviewed).count() as i64,
                    edit_count: i64::from(s.review.cursor),
                    photo_count: s.file.decisions.len() as i64,
                    updated_at: session.updated_at.max(reviewed_at),
                }
            })
            .collect();
        drop(shared);
        all.sort_by_key(|s| std::cmp::Reverse((s.updated_at, s.id)));
        Ok(all)
    }

    /// Deleting an applied session would drop the records that undo it (the photos would stay flagged for
    /// good), so it is refused: undo it first.
    pub fn delete_session(&self, id: i64) -> Result<bool, String> {
        let mut shared = self.lock();
        if shared.sessions.get(&id).is_some_and(|s| s.file.session.state == CullSessionState::Applied) {
            return Err("cull.error.deleteApplied".into());
        }
        if shared.applying.contains(&id) {
            return Err("cull.error.busy".into());
        }
        if shared.sessions.get(&id).is_some_and(Slot::half_applied) {
            return Err("cull.error.deleteHalfApplied".into());
        }
        let had = shared.sessions.remove(&id).is_some();
        let removals = if had { shared.remove_files(id) } else { Removals::default() };
        drop(shared);
        removals.wait();
        Ok(had)
    }

    /// The effective decisions (the proposal with the user's review over it), in the session's own
    /// order (path, then version).
    pub fn decisions(&self, session_id: i64) -> Result<Vec<CullDecision>, String> {
        Ok(self.lock().sessions.get_mut(&session_id).map(|s| s.decisions().clone()).unwrap_or_default())
    }

    /// One effective decision.
    pub fn decision(&self, id: i64) -> Result<Option<CullDecision>, String> {
        let mut shared = self.lock();
        Ok(shared.decision_slot(id).map(|(s, i)| {
            let slot = &shared.sessions[&s];
            slot.light.decision(&slot.proposal(), &slot.review.manual, i)
        }))
    }

    /// Records the user's call on a photo as a review edit (so it has a history entry and is
    /// undoable). `make_best` also takes the set's best mark from the frame that had it. Returns the
    /// previous effective status, None when there is no such decision.
    #[cfg(test)]
    pub fn override_decision(&mut self, id: i64, status: CullStatus, make_best: bool) -> Result<Option<CullStatus>, String> {
        let Some(before) = self.decision(id)? else { return Ok(None) };
        let edit = if make_best { CullEdit::MakeBest { decision_id: id } } else { CullEdit::SetStatus { decision_ids: vec![id], status } };
        self.edit(before.session_id, &edit)?;
        Ok(Some(before.status))
    }

    /// The previously recorded library entries of one decision.
    pub fn applied_records(&self, id: i64) -> Result<Vec<CullApplied>, String> {
        let mut shared = self.lock();
        Ok(shared.decision_slot(id).map(|(s, i)| shared.sessions[&s].file.decisions[i].applied_records.clone()).unwrap_or_default())
    }

    /// Notes what Apply wrote for a decision, or (empty) that Undo took it
    /// back. Written within `FLUSH_EVERY`, and at once by a state change.
    pub fn set_applied(&self, id: i64, records: &[CullApplied]) -> Result<(), String> {
        let mut shared = self.lock();
        let Some((session, index)) = shared.decision_slot(id) else { return Ok(()) };
        let slot = shared.slot(session)?;
        let record = &mut slot.file.decisions[index];
        record.decision.applied = !records.is_empty();
        let count = &mut slot.file.session.highlighted_count;
        *count -= u32::from(record.applied_records.iter().any(CullApplied::highlighted)).min(*count);
        *count += u32::from(records.iter().any(CullApplied::highlighted));
        record.applied_records = records.to_vec();
        slot.eff = None;
        slot.dirty = true;
        let pending = if slot.flushed.elapsed() >= FLUSH_EVERY { shared.save(session)? } else { None };
        drop(shared);
        self.finish(pending)
    }

    pub fn set_state(&self, id: i64, state: CullSessionState) -> Result<(), String> {
        let mut shared = self.lock();
        let slot = shared.slot(id)?;
        slot.file.session.state = state;
        slot.file.session.updated_at = now();
        let (label, key) = (slot.file.session.scope_label.clone(), slot.file.session.scope_key.clone());
        let pending = shared.save(id)?;
        drop(shared);
        self.finish(pending)?;
        // an Undo ends the reason an older session was kept
        let removals = self.lock().prune(&key, &label);
        removals.wait();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cull_features::{features_of, tests::sharp_scene};
    use crate::cull_plan::{plan, Input};

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("cull")).unwrap();
        (dir, store)
    }

    fn dir_of(dir: &tempfile::TempDir) -> PathBuf {
        dir.path().join("cull")
    }

    fn files(dir: &tempfile::TempDir) -> Vec<String> {
        let mut names: Vec<String> =
            std::fs::read_dir(dir_of(dir)).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    fn items() -> Vec<Item> {
        let frame = features_of(&sharp_scene(160, 120, 0));
        let other = features_of(&sharp_scene(160, 120, 1));
        let inputs = vec![
            Input { starred: false, path: "/p/a.jpg".into(), reading: frame.reading, layout: frame.layout, histogram: frame.histogram, captured: None, embedding: None },
            Input { starred: false, path: "/p/b.jpg".into(), reading: other.reading, layout: other.layout, histogram: other.histogram, captured: None, embedding: None },
        ];
        let settings = CullSettings { group_look_alikes: false, ..Default::default() };
        plan(&inputs, &settings)
            .into_iter()
            .map(|planned| Item {
                target: CullTarget { path: planned.path.clone(), version: 0 },
                backing: vec![],
                size: 10,
                modified_ms: 20,
                captured: planned.captured,
                planned,
            })
            .collect()
    }

    #[test]
    fn a_rerun_that_read_no_photo_leaves_the_earlier_cull_alone() {
        let (dir, mut store) = store();
        let first = store.create_session_with("trip", "folder:/p", &CullSettings::default(), items(), vec![], None).unwrap().0.id;
        let failed = vec![CullFailure { path: "/p/a.jpg".into(), error: "gone".into() }];
        let before = files(&dir);
        assert_eq!(store.create_session_with("trip", "folder:/p", &CullSettings::default(), vec![], failed, None).unwrap_err(), "cull.error.nothingRead");
        assert_eq!(store.sessions().unwrap().into_iter().map(|s| s.id).collect::<Vec<_>>(), [first]);
        assert_eq!(files(&dir), before);
    }

    #[test]
    fn two_folders_with_one_base_name_keep_their_sessions_and_a_rerun_replaces_only_its_own() {
        let (_dir, mut store) = store();
        let run = |store: &mut Store, label: &str, key: &str| store.create_session_with(label, key, &CullSettings::default(), items(), vec![], None).unwrap().0.id;
        let a = run(&mut store, "trip", "folder:/a/trip");
        let b = run(&mut store, "trip", "folder:/b/trip");
        assert_eq!(store.sessions().unwrap().len(), 2, "culling /b/trip left /a/trip's session alone");
        // the same scope again replaces its own older session only
        let b2 = run(&mut store, "trip", "folder:/b/trip");
        let ids: Vec<i64> = store.sessions().unwrap().into_iter().map(|s| s.id).collect();
        assert!(ids.contains(&a) && ids.contains(&b2) && !ids.contains(&b), "{ids:?}");
        // a selection is its own scope, whatever the language names it
        let s1 = run(&mut store, "Selection", "set:1");
        let s2 = run(&mut store, "Auswahl", "set:2");
        let ids: Vec<i64> = store.sessions().unwrap().into_iter().map(|s| s.id).collect();
        assert!(ids.contains(&s1) && ids.contains(&s2));
        let s1b = run(&mut store, "Auswahl", "set:1");
        let ids: Vec<i64> = store.sessions().unwrap().into_iter().map(|s| s.id).collect();
        assert!(!ids.contains(&s1) && ids.contains(&s1b) && ids.contains(&s2), "a re-run of the same photos replaces it, in any language: {ids:?}");
    }

    #[test]
    fn an_applied_session_cannot_be_deleted_until_it_is_undone() {
        let (dir, mut store) = store();
        let (session, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        store.set_state(session.id, CullSessionState::Applied).unwrap();
        assert!(store.delete_session(session.id).unwrap_err().contains("cull.error.deleteApplied"));
        assert!(store.session(session.id).unwrap().is_some() && files(&dir).iter().any(|f| f.contains(&session.id.to_string())), "its file is still there");
        store.set_state(session.id, CullSessionState::Undone).unwrap();
        assert!(store.delete_session(session.id).unwrap());
        assert!(!store.delete_session(session.id).unwrap(), "nothing left to delete is not an error");
    }

    #[test]
    fn a_session_being_applied_is_neither_deleted_nor_pruned() {
        let (_dir, mut store) = store();
        let run = |store: &mut Store| store.create_session_with("trip", "folder:/a/trip", &CullSettings::default(), items(), vec![], None).unwrap().0.id;
        let old = run(&mut store);
        let running = store.try_busy(old).unwrap();
        assert!(store.delete_session(old).unwrap_err().contains("cull.error.busy"));
        let new = run(&mut store);
        let ids: Vec<i64> = store.sessions().unwrap().into_iter().map(|s| s.id).collect();
        assert!(ids.contains(&old) && ids.contains(&new), "the running session survived the re-run: {ids:?}");
        drop(running);
        let newer = run(&mut store);
        let ids: Vec<i64> = store.sessions().unwrap().into_iter().map(|s| s.id).collect();
        assert!(!ids.contains(&old) && ids.contains(&newer), "once it is idle it is replaced: {ids:?}");
    }

    #[test]
    fn a_session_from_before_the_key_is_replaced_when_its_folder_is_run_with_one() {
        let (_dir, mut store) = store();
        let (old, _) = store.create_session("trip", &CullSettings::default(), items(), vec![]).unwrap();
        let (new, _) = store.create_session_with("trip", "folder:/a/trip", &CullSettings::default(), items(), vec![], None).unwrap();
        assert!(store.session(old.id).unwrap().is_none() && store.session(new.id).unwrap().is_some());
        // another label is left alone
        let (other, _) = store.create_session("other", &CullSettings::default(), items(), vec![]).unwrap();
        store.create_session_with("trip", "folder:/b/trip", &CullSettings::default(), items(), vec![], None).unwrap();
        assert!(store.session(other.id).unwrap().is_some());
    }

    #[test]
    fn a_session_without_a_key_is_still_replaced_by_its_label() {
        let (_dir, mut store) = store();
        let (old, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let (new, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(store.session(old.id).unwrap().is_none() && store.session(new.id).unwrap().is_some());
    }

    #[test]
    fn a_session_persists_with_its_decisions() {
        let (_dir, mut store) = store();
        let failed = vec![CullFailure { path: "/p/bad.jpg".into(), error: "cannot decode".into() }];
        let (session, decisions) = store.create_session("Folder", &CullSettings::default(), items(), failed).unwrap();
        assert_eq!((session.state, session.total_count, session.failed.len()), (CullSessionState::Planned, 2, 1));
        assert_eq!(decisions.len(), 2);
        assert!(decisions.iter().all(|d| d.final_status.is_none() && d.status == d.proposed && !d.applied));
        assert_eq!(store.sessions().unwrap().len(), 1);
        assert_eq!(store.decisions(session.id).unwrap()[0].path, "/p/a.jpg");
        assert!(store.delete_session(session.id).unwrap());
        assert!(store.decisions(session.id).unwrap().is_empty(), "decisions go with the session");
        assert!(!dir_of(&_dir).join(session_name(session.id)).exists());
        assert!(!store.delete_session(session.id).unwrap());
    }

    #[test]
    fn an_override_updates_counts_and_records_an_event() {
        let (_dir, mut store) = store();
        let (session, decisions) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let first = &decisions[0];
        assert_eq!(first.status, CullStatus::Keep);
        let before = store.override_decision(first.id, CullStatus::Reject, false).unwrap();
        assert_eq!(before, Some(CullStatus::Keep));
        let after = store.decision(first.id).unwrap().unwrap();
        assert_eq!((after.proposed, after.final_status, after.status), (CullStatus::Keep, Some(CullStatus::Reject), CullStatus::Reject));
        let s = store.session(session.id).unwrap().unwrap();
        assert_eq!((s.keep_count, s.reject_count), (1, 1));
        assert_eq!(store.edit_count(session.id), 1, "a history entry");
        assert_eq!(store.override_decision(9999, CullStatus::Keep, false).unwrap(), None);
    }

    #[test]
    fn make_best_moves_the_mark_within_a_set() {
        let (_dir, mut store) = store();
        let mut grouped = items();
        for (i, item) in grouped.iter_mut().enumerate() {
            item.planned.group = Some(1);
            item.planned.reason = if i == 0 { CullReason::BestInGroup } else { CullReason::DuplicateOf };
        }
        let (session, decisions) = store.create_session("Folder", &CullSettings::default(), grouped, vec![]).unwrap();
        assert!(decisions[0].best && !decisions[1].best);
        store.override_decision(decisions[1].id, CullStatus::Keep, true).unwrap();
        let now = store.decisions(session.id).unwrap();
        assert!(!now[0].best && now[1].best);
    }

    #[test]
    fn applied_records_round_trip_and_clear() {
        let (_dir, mut store) = store();
        let (_, decisions) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let id = decisions[0].id;
        let record = CullApplied {
            target: CullTarget { path: "/p/a.jpg".into(), version: 0 },
            before: CullLibraryState { rating: 3, rejected: false, labels: 2 },
            after: CullLibraryState { rating: 0, rejected: true, labels: 2 },
            set_label: 0,
            added_keywords: Vec::new(),
            removed_keywords: Vec::new(),
        };
        store.set_applied(id, std::slice::from_ref(&record)).unwrap();
        assert!(store.decision(id).unwrap().unwrap().applied);
        assert_eq!(store.applied_records(id).unwrap(), vec![record]);
        store.set_applied(id, &[]).unwrap();
        assert!(!store.decision(id).unwrap().unwrap().applied);
        assert!(store.applied_records(id).unwrap().is_empty());
    }

    #[test]
    fn the_analysis_cache_is_keyed_by_file_identity() {
        let (_dir, store) = store();
        let target = CullTarget { path: "/p/a.jpg".into(), version: 0 };
        let frame = features_of(&sharp_scene(64, 64, 0));
        let cached = Cached::of(&frame, Some(1_000), Some(7));
        store.cache_put(&target, 100, 200, &cached).unwrap();
        let back = store.cached(&target, 100, 200).unwrap();
        assert_eq!(back.reading, frame.reading);
        assert_eq!((back.layout.clone(), back.histogram.clone(), back.captured, back.sidecar_ms), (frame.layout, frame.histogram, Some(1_000), Some(7)));
        assert!(back.into_features().is_some());
        // a record whose fingerprint or histogram does not read is measured again
        let mut bad = cached.clone();
        bad.histogram.pop();
        assert!(bad.into_features().is_none());
        let mut bad = cached;
        bad.reading.look = "zz".into();
        assert!(bad.into_features().is_none());
        assert!(store.cached(&target, 101, 200).is_none(), "size changed");
        assert!(store.cached(&target, 100, 201).is_none(), "modified");
        assert!(store.cached(&CullTarget { version: 1, ..target.clone() }, 100, 200).is_none(), "another version");
        assert_eq!(store.cache_clear().unwrap(), 1);
        assert!(store.cached(&target, 100, 200).is_none());
    }

    #[test]
    fn state_changes_stick() {
        let (_dir, mut store) = store();
        let (session, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        store.set_state(session.id, CullSessionState::Applied).unwrap();
        assert_eq!(store.session(session.id).unwrap().unwrap().state, CullSessionState::Applied);
        store.set_state(session.id, CullSessionState::Undone).unwrap();
        assert_eq!(store.session(session.id).unwrap().unwrap().state, CullSessionState::Undone);
    }

    // threads change the session at once; the writer takes their jobs in the order they were queued,
    // so whatever state memory ends in is the one on disk
    #[test]
    fn the_newest_state_is_the_one_written() {
        let (dir, mut store) = store();
        let (session, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let path = dir_of(&dir);
        std::thread::scope(|scope| {
            for round in 0..16 {
                let path = path.clone();
                scope.spawn(move || {
                    let handle = Store::open(&path).unwrap();
                    let state = if round % 2 == 0 { CullSessionState::Applied } else { CullSessionState::Undone };
                    handle.set_state(session.id, state).unwrap();
                });
            }
        });
        let in_memory = store.session(session.id).unwrap().unwrap().state;
        let on_disk = read_session_file(&path.join(session_name(session.id))).unwrap().session.state;
        assert_eq!(on_disk, in_memory);
    }

    // a new session whose first write has not landed is not its scope's newest: a prune meanwhile
    // keeps the session it would replace, since a failed write drops the new one
    #[test]
    fn an_unwritten_session_replaces_nothing_yet() {
        let (dir, mut store) = store();
        let (old, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let (new, _) = store.create_session("Other", &CullSettings::default(), items(), vec![]).unwrap();
        {
            let mut shared = store.lock();
            let slot = shared.sessions.get_mut(&new.id).unwrap();
            slot.file.session.scope_label = "Folder".into();
            slot.unwritten = true;
        }
        assert!(store.sessions().unwrap().iter().all(|s| s.id != new.id), "not listed yet");
        store.lock().prune("", "Folder").wait();
        assert!(store.session(old.id).unwrap().is_some());
        assert!(dir_of(&dir).join(session_name(old.id)).exists());
        store.lock().sessions.get_mut(&new.id).unwrap().unwritten = false;
        store.lock().prune("", "Folder").wait();
        assert!(store.session(old.id).unwrap().is_none(), "written, it replaces the older one");
    }

    // a write the disk refused leaves the session to be written again, by the next flush
    #[cfg(unix)]
    #[test]
    fn a_failed_write_is_retried_by_the_next_flush() {
        use std::os::unix::fs::PermissionsExt;
        // the folder is writable again however the test ends, so its temporary folder can go
        struct Writable(PathBuf);
        impl Drop for Writable {
            fn drop(&mut self) {
                let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
            }
        }
        let (dir, mut store) = store();
        let (session, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let folder = dir_of(&dir);
        let writable = Writable(folder.clone());
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o555)).unwrap();
        // root writes regardless: then there is nothing to test
        if std::fs::write(folder.join("probe"), b"").is_ok() {
            return;
        }
        assert!(store.set_state(session.id, CullSessionState::Applied).is_err());
        assert!(store.lock().sessions[&session.id].dirty, "marked for a retry");
        drop(writable);
        store.flush().unwrap();
        drop(store);
        Store::forget(&folder);
        let store = Store::open(&folder).unwrap();
        assert_eq!(store.session(session.id).unwrap().unwrap().state, CullSessionState::Applied);
    }

    #[test]
    fn an_atomic_write_leaves_no_partial_file() {
        let (dir, mut store) = store();
        let (session, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        store.set_state(session.id, CullSessionState::Applied).unwrap();
        let names = files(&dir);
        assert!(names.iter().all(|n| !n.ends_with(".part")), "{names:?}");
        assert!(names.contains(&session_name(session.id)));
        let parsed = read_session_file(&dir_of(&dir).join(session_name(session.id))).unwrap();
        assert_eq!((parsed.version, parsed.session.state, parsed.decisions.len()), (FILE_VERSION, CullSessionState::Applied, 2));
        // a write that died half way is swept at the next load and never read
        std::fs::write(dir_of(&dir).join(".session-99.json.part"), b"{\"vers").unwrap();
        Store::forget(&dir_of(&dir));
        let store = Store::open(&dir_of(&dir)).unwrap();
        assert_eq!(store.sessions().unwrap().len(), 1);
        assert!(files(&dir).iter().all(|n| !n.ends_with(".part")));
    }

    #[test]
    fn a_corrupt_or_foreign_file_is_skipped() {
        let (dir, mut store) = store();
        let (session, _) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        std::fs::write(dir_of(&dir).join("session-77.json"), b"not json at all").unwrap();
        std::fs::write(dir_of(&dir).join("session-78.json"), br#"{"version":99}"#).unwrap();
        std::fs::write(dir_of(&dir).join("session-79.json"), b"").unwrap();
        // a session file of the previous format is skipped, never read as the new one
        std::fs::write(dir_of(&dir).join("session-80.json"), br#"{"version":1,"featureSetVersion":"culling-v4-immage","decisions":[]}"#).unwrap();
        Store::forget(&dir_of(&dir));
        let store = Store::open(&dir_of(&dir)).unwrap();
        let all = store.sessions().unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].id, session.id);
        assert!(store.session(77).unwrap().is_none());
    }

    #[test]
    fn a_newer_session_of_a_scope_replaces_the_older_unless_it_is_applied() {
        let (_dir, mut store) = store();
        let (first, _) = store.create_session("A", &CullSettings::default(), items(), vec![]).unwrap();
        let (second, _) = store.create_session("A", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(second.id > first.id);
        assert!(store.session(first.id).unwrap().is_none(), "superseded while only planned");
        let (other, _) = store.create_session("B", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(store.session(second.id).unwrap().is_some() && store.session(other.id).unwrap().is_some(), "other scopes stay");
        // an applied session keeps its Undo until it is undone
        store.set_state(second.id, CullSessionState::Applied).unwrap();
        let (third, _) = store.create_session("A", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(store.session(second.id).unwrap().is_some() && store.session(third.id).unwrap().is_some());
        store.set_state(second.id, CullSessionState::Undone).unwrap();
        assert!(store.session(second.id).unwrap().is_none(), "undone and superseded");
        assert!(store.session(third.id).unwrap().is_some());
        // ids never repeat, even after the newest is deleted and the store reloads
        store.delete_session(third.id).unwrap();
        Store::forget(&dir_of(&_dir));
        let mut store = Store::open(&dir_of(&_dir)).unwrap();
        let (next, _) = store.create_session("A", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(next.id > third.id);
    }

    #[test]
    fn sessions_survive_a_restart_with_overrides_and_applied_records() {
        let (dir, mut store) = store();
        let (session, decisions) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        store.override_decision(decisions[0].id, CullStatus::Reject, false).unwrap();
        let record = CullApplied {
            target: CullTarget { path: "/p/a.jpg".into(), version: 0 },
            before: CullLibraryState { rating: 3, rejected: false, labels: 0 },
            after: CullLibraryState { rating: 0, rejected: true, labels: 0 },
            set_label: 0,
            added_keywords: Vec::new(),
            removed_keywords: Vec::new(),
        };
        store.set_applied(decisions[0].id, std::slice::from_ref(&record)).unwrap();
        drop(store);
        Store::forget(&dir_of(&dir));
        let store = Store::open(&dir_of(&dir)).unwrap();
        assert_eq!(store.session(session.id).unwrap().unwrap().reject_count, 1);
        let back = store.decision(decisions[0].id).unwrap().unwrap();
        assert_eq!((back.final_status, back.applied), (Some(CullStatus::Reject), true));
        assert_eq!(store.applied_records(decisions[0].id).unwrap(), vec![record]);
        assert_eq!(store.edit_count(session.id), 1);
    }

    #[test]
    fn embeddings_are_cached_per_file_identity_and_validated() {
        let (_dir, store) = store();
        let target = CullTarget { path: "/p/a.jpg".into(), version: 0 };
        let mut v = vec![0.0f32; EMBEDDING_LEN];
        v[3] = 1.0;
        store.embedding_put(&target, 5, 6, &v).unwrap();
        assert_eq!(store.embedding(&target, 5, 6), Some(v.clone()));
        assert!(store.embedding(&target, 5, 7).is_none(), "modified");
        assert!(store.embedding_put(&target, 5, 6, &[1.0]).is_err());
        assert_eq!(store.cache_clear().unwrap(), 1);
        assert!(store.embedding(&target, 5, 6).is_none());
    }

    #[test]
    fn a_session_keeps_how_it_grouped_and_an_older_file_has_none() {
        let (_dir, mut store) = store();
        let grouping = CullGrouping { requested: crate::cull_features::SimilarityMode::Clip, used: crate::cull_features::SimilarityMode::Layout, untimed: 2 };
        let (session, _) = store.create_session_with("Folder", "", &CullSettings::default(), items(), vec![], Some(grouping)).unwrap();
        assert_eq!(store.session(session.id).unwrap().unwrap().grouping, Some(grouping));
        let mut json = serde_json::to_value(&session).unwrap();
        json.as_object_mut().unwrap().remove("grouping");
        assert!(serde_json::from_value::<CullSession>(json).unwrap().grouping.is_none());
    }

    #[test]
    fn the_analysis_cache_survives_a_restart_and_clears() {
        let (dir, store) = store();
        let target = CullTarget { path: "/p/a.jpg".into(), version: 0 };
        let frame = features_of(&sharp_scene(64, 64, 0));
        store.cache_put(&target, 1, 2, &Cached::of(&frame, None, None)).unwrap();
        Store::forget(&dir_of(&dir));
        let store = Store::open(&dir_of(&dir)).unwrap();
        assert!(store.cached(&target, 1, 2).is_some());
        assert!(store.cached(&target, 1, 3).is_none());
        assert_eq!(store.cache_clear().unwrap(), 1);
        assert!(store.cached(&target, 1, 2).is_none());
    }

    #[test]
    fn overrides_and_reads_from_many_threads_agree() {
        let (dir, mut store) = store();
        let (session, decisions) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let path = dir_of(&dir);
        std::thread::scope(|scope| {
            for round in 0..8 {
                let (path, id) = (path.clone(), decisions[round % 2].id);
                scope.spawn(move || {
                    let mut handle = Store::open(&path).unwrap();
                    let status = if round % 2 == 0 { CullStatus::Reject } else { CullStatus::Keep };
                    handle.override_decision(id, status, false).unwrap();
                    let seen = handle.sessions().unwrap();
                    assert_eq!(seen.len(), 1);
                    assert_eq!(seen[0].keep_count + seen[0].reject_count, 2);
                });
            }
        });
        assert_eq!(store.history(session.id).unwrap().entries.len(), 1, "the first reject records; the repeats and the keep of a keeper change nothing");
        let s = store.session(session.id).unwrap().unwrap();
        assert_eq!((s.keep_count, s.reject_count), (1, 1));
        // what is on disk is whole and equal to memory
        let on_disk = read_review_file(&path.join(review_name(session.id)), session.id, 2).unwrap();
        assert_eq!((on_disk.log.len(), on_disk.cursor), (1, 1));
    }

    /// Two sets of two look-alikes, at these paths.
    fn items_at(paths: [&str; 4]) -> Vec<Item> {
        let mut base = items();
        let two = items();
        base.extend(two);
        for (i, (item, path)) in base.iter_mut().zip(paths).enumerate() {
            item.target.path = path.to_string();
            item.planned.path = path.to_string();
            item.planned.group = Some(i as u32 / 2 + 1);
        }
        base
    }

    const FLAT: [&str; 4] = ["/p/a.jpg", "/p/b.jpg", "/p/c.jpg", "/p/d.jpg"];

    #[test]
    fn a_session_whose_apply_was_cut_off_is_not_deleted_or_pruned() {
        let (_dir, mut store) = store();
        let (session, decisions) = store
            .create_session_with("trip", "folder:/a/trip", &CullSettings::default(), items(), vec![], None)
            .unwrap();
        let record = CullApplied {
            target: CullTarget { path: "/p/a.jpg".into(), version: 0 },
            before: CullLibraryState { rating: 3, rejected: false, labels: 0 },
            after: CullLibraryState { rating: 0, rejected: true, labels: 0 },
            set_label: 0,
            added_keywords: Vec::new(),
            removed_keywords: Vec::new(),
        };
        store.set_applied(decisions[0].id, std::slice::from_ref(&record)).unwrap();
        assert_eq!(store.session(session.id).unwrap().unwrap().state, CullSessionState::Planned);

        assert!(
            store.delete_session(session.id).is_err(),
            "delete_session must refuse a session that still holds applied_records"
        );

        let (newer, _) = store
            .create_session_with("trip", "folder:/a/trip", &CullSettings::default(), items(), vec![], None)
            .unwrap();
        assert_ne!(newer.id, session.id);
        assert!(
            store.session(session.id).unwrap().is_some(),
            "prune must keep an older session that still holds applied_records"
        );
    }

    #[test]
    fn unfinished_culls_leave_out_applied_and_busy_ones_and_keep_undone_ones_newest_first() {
        let (_dir, mut store) = store();
        let run = |store: &mut Store, key: &str| store.create_session_with("p", key, &CullSettings::default(), items_at(FLAT), vec![], None).unwrap().0.id;
        let planned = run(&mut store, "folder:/a");
        let applied = run(&mut store, "folder:/b");
        let undone = run(&mut store, "folder:/c");
        let busy = run(&mut store, "folder:/d");
        store.set_state(applied, CullSessionState::Applied).unwrap();
        store.set_state(undone, CullSessionState::Applied).unwrap();
        store.set_state(undone, CullSessionState::Undone).unwrap();
        let running = store.try_busy(busy).unwrap();
        for (id, when) in [(planned, 200), (undone, 100)] {
            store.lock().sessions.get_mut(&id).unwrap().file.session.updated_at = when;
        }
        let ids = |store: &Store| store.unfinished().unwrap().into_iter().map(|u| u.id).collect::<Vec<_>>();
        assert_eq!(ids(&store), [planned, undone]);
        store.lock().sessions.get_mut(&undone).unwrap().file.session.updated_at = 300;
        assert_eq!(ids(&store), [undone, planned]);
        drop(running);
        assert!(ids(&store).contains(&busy));
    }

    #[test]
    fn unfinished_counts_follow_the_review_and_merged_sets_and_survive_a_restart() {
        let (dir, mut store) = store();
        let id = store.create_session_with("p", "folder:/p", &CullSettings::default(), items_at(FLAT), vec![], None).unwrap().0.id;
        let one = |store: &Store| store.unfinished().unwrap().remove(0);
        let before = one(&store);
        assert_eq!((before.set_count, before.reviewed_count, before.edit_count, before.photo_count), (2, 0, 0, 4));
        assert_eq!((before.folder.as_deref(), before.nested), (Some("/p"), false));
        store.edit(id, &CullEdit::Review { sets: vec![1], reviewed: true }).unwrap();
        let after = one(&store);
        assert_eq!((after.set_count, after.reviewed_count, after.edit_count), (2, 1, 1));
        store.edit(id, &CullEdit::Merge { a: 1, b: 2, best_decision_id: None }).unwrap();
        let merged = one(&store);
        assert_eq!((merged.set_count, merged.edit_count), (1, 2));
        // the session file still has the run's time: the review's log gives the time of the edits
        store.lock().sessions.get_mut(&id).unwrap().file.session.updated_at = 0;
        store.flush().unwrap();
        assert!(one(&store).updated_at >= before.updated_at);
        Store::forget(&dir_of(&dir));
        let reopened = Store::open(&dir_of(&dir)).unwrap();
        assert!(one(&reopened).updated_at >= before.updated_at);
    }

    #[test]
    fn a_folder_is_found_for_a_folder_key_and_for_a_selection() {
        let folder = |key: &str, paths: [&str; 4]| {
            let (_dir, mut store) = store();
            store.create_session_with("s", key, &CullSettings::default(), items_at(paths), vec![], None).unwrap();
            let u = store.unfinished().unwrap().remove(0);
            (u.folder, u.nested)
        };
        let some = |f: &str, nested: bool| (Some(f.to_string()), nested);
        assert_eq!(folder("folder:/trip", ["/trip/a", "/trip/b", "/trip/day/c", "/trip/d"]), some("/trip", true));
        assert_eq!(folder("set:1:4", FLAT), some("/p", false));
        // keyless, as before the key
        assert_eq!(folder("", ["/x/a/1", "/x/a/2", "/x/b/3", "/x/a/4"]), some("/x", true));
        assert_eq!(folder("set:1:4", ["/x/1", "/x/y/2", "/x/y/3", "/x/y/4"]), some("/x", true));
        // whole names, not prefixes
        assert_eq!(folder("set:1:4", ["/x/ab/1", "/x/a/2", "/x/ab/3", "/x/a/4"]), some("/x", true));
        assert_eq!(folder("set:1:4", ["/a/1", "/b/2", "/a/3", "/b/4"]), (None, false));
        assert_eq!(folder("set:1:4", ["/1", "/2", "/3", "/4"]), (None, false));
        assert_eq!(folder("set:1:4", [r"C:\p\1", r"C:\p\2", r"C:\p\3", r"C:\p\4"]), some(r"C:\p", false));
        assert_eq!(folder("set:1:4", [r"C:\a\1", r"C:\b\2", r"C:\a\3", r"C:\b\4"]), (None, false));
        assert_eq!(folder("set:1:4", [r"\\nas\one\1", r"\\nas\two\2", r"\\nas\one\3", r"\\nas\two\4"]), (None, false));
        assert_eq!(folder("set:1:4", [r"\\nas\one\1", r"\\nas\one\2", r"\\nas\one\3", r"\\nas\one\4"]), some(r"\\nas\one", false));
    }

    #[test]
    fn damaged_review_file_is_renamed_bad_and_legacy_final_status_migrates() {
        let (dir, mut store) = store();
        let (session, decisions) = store.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        let folder = dir_of(&dir);
        let rev_path = folder.join(review_name(session.id));

        // 1. Corrupt review file is set aside as `.bad` and the session loads with an empty review.
        std::fs::write(&rev_path, b"{not valid json").unwrap();
        drop(store);
        Store::forget(&folder);
        let store = Store::open(&folder).unwrap();
        assert!(!rev_path.exists());
        assert!(folder.join(format!("{}.bad", review_name(session.id))).exists());
        assert_eq!(store.edit_count(session.id), 0);
        assert_eq!(store.decision(decisions[0].id).unwrap().unwrap().status, CullStatus::Keep);
        drop(store);
        Store::forget(&folder);

        // 2. Legacy session without a review file migrates `final_status` into the review.
        let sess_path = folder.join(session_name(session.id));
        let mut parsed = read_session_file(&sess_path).unwrap();
        parsed.decisions[0].decision.final_status = Some(CullStatus::Reject);
        parsed.decisions[0].decision.status = CullStatus::Reject;
        std::fs::write(&sess_path, serde_json::to_vec(&parsed).unwrap()).unwrap();

        let store = Store::open(&folder).unwrap();
        let migrated = store.decision(decisions[0].id).unwrap().unwrap();
        assert_eq!((migrated.proposed, migrated.final_status, migrated.status), (CullStatus::Keep, Some(CullStatus::Reject), CullStatus::Reject));
        let s = store.session(session.id).unwrap().unwrap();
        assert_eq!((s.keep_count, s.reject_count), (1, 1));
    }
}
