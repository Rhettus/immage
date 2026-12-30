// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Applying a cull to the library, and taking it back. A session's decisions
//! are written through `Library`, which in the app is darktable's own rating,
//! reject and color-label path (so they show in the filmstrip, in Find and in
//! XMP sidecars). Rejects are flagged in place: nothing is moved or deleted.
//! Each decision records what every file looked like before and after, so
//! Undo restores the previous entry, and leaves alone any photo something
//! else has changed since.
use crate::cull_plan::CullStatus;
use crate::cull_store::{CullApplied, CullDecision, CullFailure, CullSession, CullTarget, CullLibraryState, CullSessionState, Store};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::Path;

/// Reads and writes a photo's rating, reject flag, labels and keywords.
pub trait Library {
    fn read(&self, target: &CullTarget) -> Result<CullLibraryState, String>;
    fn write(&self, target: &CullTarget, state: &CullLibraryState) -> Result<(), String>;
    /// `read` with the photo's keywords, in one request, when set tagging is requested.
    fn read_with_keywords(&self, target: &CullTarget) -> Result<(CullLibraryState, Vec<String>), String> {
        Ok((self.read(target)?, Vec::new()))
    }
    /// Adds and removes keywords on a photo, returning its keywords afterwards.
    fn set_keywords(&self, _target: &CullTarget, _add: &[String], _remove: &[String]) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
    /// Gets every target ready for `read` and `write` in one pass, calling
    /// `progress(done, total)` after each. The engine learns a photo it has not
    /// seen this session by importing it, one at a time, and an import in
    /// between writes made each photo cost three times as much as the two
    /// done apart (measured: 470 ms against 160 ms). Errors are left to the
    /// read, which names the photo.
    fn prepare(&self, _targets: &[CullTarget], _progress: &dyn Fn(usize, usize)) {}
    /// Called once after a batch of writes, with the photos written: what
    /// `write` leaves for later, such as the search index, is brought up to date.
    fn finish(&self, _written: &[CullTarget]) {}
    /// Whether Apply checks that each file is still the one analyzed. Only a test library over made-up
    /// paths says no.
    fn verifies_files(&self) -> bool {
        true
    }
}

/// Where an apply or undo is: getting the photos ready, then writing them.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Prepare,
    Write,
}

#[cfg(test)]
fn nothing(_: Stage, _: usize, _: usize) {}

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullApplyOptions {
    /// flag the rejects (default). Off applies only the highlight and set options.
    #[serde(default = "default_true")]
    pub reject: bool,
    /// give each highlight at least this many stars (1-5); never lowers one
    #[serde(default)]
    pub highlight_rating: Option<u8>,
    /// add this color label (one of the bits red 1, yellow 2, green 4, blue 8,
    /// purple 16) to each highlight
    #[serde(default)]
    pub highlight_label: Option<u32>,
    /// tag every photo in a look-alike set with a hierarchical keyword (`Look-alikes|Set N`)
    #[serde(default)]
    pub tag_sets: bool,
    /// cycle color labels across look-alike sets so adjacent sets stand out in the grid
    #[serde(default)]
    pub color_sets: bool,
}

impl Default for CullApplyOptions {
    fn default() -> Self {
        Self { reject: true, highlight_rating: None, highlight_label: None, tag_sets: false, color_sets: false }
    }
}

/// A photo's entry after an apply or undo.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullChange {
    pub target: CullTarget,
    pub state: CullLibraryState,
    /// updated keywords when Apply or Undo changed them
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullApplyResult {
    pub session: CullSession,
    /// every photo whose entry now differs, with it, so the page can update
    /// its thumbnails without reading the library again
    pub changes: Vec<CullChange>,
    /// decisions not applied (or not undone), each with the reason
    pub skipped: Vec<CullFailure>,
    /// photos flagged as rejected, and photos given a highlight rating or label
    pub rejected: i64,
    pub highlighted: i64,
    /// photos an undo put back (a RAW and its JPEG are one photo); 0 for an apply
    pub restored: i64,
    /// the review edits in force when this ran: the changes by the user an Apply includes
    pub by_you: u32,
}

/// the file as it is now, as the analysis saw it: size and mtime in ms
pub fn file_identity(path: &Path) -> Option<(i64, i64)> {
    // a drive that stopped answering (a share whose server went) would hold the stat for good
    if !crate::volumes::answering(path) {
        return None;
    }
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64;
    Some((meta.len() as i64, modified))
}

fn targets(decision: &CullDecision) -> Vec<CullTarget> {
    let mut all = vec![CullTarget { path: decision.path.clone(), version: decision.version }];
    all.extend(decision.backing.iter().cloned());
    all
}

/// The photos a session can change, or (once applied) the ones it did change,
/// deduplicated and in decision order: what the engine has to know about
/// before an Apply or Undo can write, so `cull_prepare` can import them
/// while the user reviews. Planned: every reject and highlight, whatever
/// options Apply is later given, and with `sets` (the last Apply tagged or
/// colored the look-alike sets) every photo in a set; another keep needs nothing.
pub fn prepare_targets(store: &Store, session_id: i64, sets: bool) -> Result<Vec<CullTarget>, String> {
    let session = store.session(session_id)?.ok_or("no such cull session")?;
    let mut all: Vec<CullTarget> = Vec::new();
    for decision in store.decisions(session_id)? {
        if session.state == CullSessionState::Applied {
            if decision.applied {
                all.extend(store.applied_records(decision.id)?.into_iter().map(|r| r.target));
            }
        } else if decision.status == CullStatus::Reject || decision.highlight || (sets && decision.group.is_some()) {
            all.extend(targets(&decision));
        }
    }
    let mut seen = std::collections::HashSet::new();
    all.retain(|t| seen.insert((t.path.clone(), t.version)));
    Ok(all)
}

/// Whether the photo is still as Apply left it. A rejected photo's stars are
/// not compared: sessions applied before rejects kept their stars recorded 0
/// for them, and the flag is what Apply wrote.
fn same_marks(now: &CullLibraryState, applied: &CullLibraryState) -> bool {
    now.rejected == applied.rejected && now.labels == applied.labels && (now.rejected || now.rating == applied.rating)
}

/// Hierarchical keyword parent written when `tag_sets` is enabled.
pub const SET_KEYWORD_PREFIX: &str = "Look-alikes";
const LABEL_BITS: [u32; 5] = [1, 2, 4, 8, 16];

/// Display order (1-based) of each look-alike set, matching `cullModel.ts::setNumbers`.
fn set_numbers(decisions: &[CullDecision]) -> std::collections::HashMap<u32, usize> {
    let mut first: std::collections::HashMap<u32, &CullDecision> = std::collections::HashMap::new();
    for d in decisions {
        let Some(g) = d.group else { continue };
        match first.get(&g) {
            Some(cur) if crate::cull_review::frame_key(d) >= crate::cull_review::frame_key(cur) => {}
            _ => {
                first.insert(g, d);
            }
        }
    }
    let mut order: Vec<(u32, &CullDecision)> = first.into_iter().collect();
    order.sort_by(|a, b| crate::cull_review::frame_key(a.1).cmp(&crate::cull_review::frame_key(b.1)).then(a.0.cmp(&b.0)));
    order.into_iter().enumerate().map(|(i, (g, _))| (g, i + 1)).collect()
}

fn set_keyword(set_number: usize) -> String {
    format!("{SET_KEYWORD_PREFIX}|Set {set_number}")
}

/// A set keyword other than `wanted`: an earlier cull's number, which would put the photo in two sets.
fn is_older_set_keyword(keyword: &str, wanted: &str) -> bool {
    let number = |k: &str| k.strip_prefix(SET_KEYWORD_PREFIX)?.strip_prefix("|Set ")?.parse::<u32>().ok();
    number(keyword).is_some() && keyword != wanted
}

/// Cycles color labels across sets, skipping `highlight_label` when one is chosen so highlights keep their own color.
fn set_color_bit(set_number: usize, highlight_label: Option<u32>) -> u32 {
    let skip = highlight_label.filter(|b| LABEL_BITS.contains(b));
    let palette: Vec<u32> = LABEL_BITS.into_iter().filter(|&b| Some(b) != skip).collect();
    palette[(set_number.saturating_sub(1)) % palette.len()]
}

fn wanted(
    before: CullLibraryState,
    decision: &CullDecision,
    status: CullStatus,
    options: &CullApplyOptions,
    set_number: Option<usize>,
) -> CullLibraryState {
    let mut after = before;
    match status {
        CullStatus::Reject if options.reject => {
            // only the flag: the stars and labels stay, so un-rejecting keeps them
            after.rejected = true;
        }
        CullStatus::Keep if decision.highlight => {
            if let Some(stars) = options.highlight_rating.filter(|s| (1..=5).contains(s)) {
                if !before.rejected {
                    after.rating = before.rating.max(stars);
                }
            }
            if let Some(bit) = options.highlight_label.filter(|b| *b != 0 && *b < 32) {
                after.labels |= bit;
            }
        }
        _ => {}
    }
    if options.color_sets {
        if let Some(n) = set_number {
            after.labels |= set_color_bit(n, options.highlight_label);
        }
    }
    after
}

/// A photo as it now is, with its keywords when those changed.
type Marked = (CullTarget, CullLibraryState, Option<Vec<String>>);
/// The record of a write, with the photo's keywords when those changed.
type Applied = (CullApplied, Option<Vec<String>>);

/// whether `wanted` or `tag_sets` could differ from the photo's state, whatever that state is
fn can_change(decision: &CullDecision, options: &CullApplyOptions) -> bool {
    if decision.group.is_some() && (options.tag_sets || options.color_sets) {
        return true;
    }
    match decision.status {
        CullStatus::Reject => options.reject,
        CullStatus::Keep => {
            decision.highlight
                && (options.highlight_rating.is_some_and(|s| (1..=5).contains(&s)) || options.highlight_label.is_some_and(|b| b != 0 && b < 32))
        }
    }
}

/// Writes one decision's effect, returning the records of what this call wrote (and any updated keywords). A changed or missing
/// file is refused: the verdict was for a different picture.
///
/// Records are merged into the ones already stored, never replaced by a shorter list: a repeated or
/// interrupted Apply finds its photos already written (nothing to do, so nothing new to record), and
/// the Undo records of those writes must survive it. Every target is read before any is written, so a
/// photo that cannot be read costs nothing; a write that fails keeps what was written undoable.
fn apply_decision(
    store: &Store,
    decision: &CullDecision,
    options: &CullApplyOptions,
    set_number: Option<usize>,
    library: &dyn Library,
    check_file: bool,
) -> Result<Vec<Applied>, String> {
    if check_file {
        // a missing file is as changed as an edited one; a backing file (a RAW's twin) must be there too
        match file_identity(Path::new(&decision.path)) {
            Some(now) if now == (decision.file_size, decision.file_modified_ms) => {}
            _ => return Err("cull.error.fileChanged".into()),
        }
        if decision.backing.iter().any(|b| file_identity(Path::new(&b.path)).is_none()) {
            return Err("cull.error.backingChanged".into());
        }
    }
    // a decision that cannot change a photo (a plain keep) must not touch the library: each read imports
    // the photo into the engine, which made applying a 400-keep session take minutes for no change
    if !can_change(decision, options) {
        return Ok(Vec::new());
    }
    let want_kw = if options.tag_sets { set_number.map(set_keyword) } else { None };
    let set_label = if options.color_sets { set_number.map_or(0, |n| set_color_bit(n, options.highlight_label)) } else { 0 };
    let mut records = store.applied_records(decision.id)?;
    let mut fresh: Vec<Applied> = Vec::new();
    let mut now = Vec::new();
    for target in targets(decision) {
        let (before, keywords) = if want_kw.is_some() { library.read_with_keywords(&target)? } else { (library.read(&target)?, Vec::new()) };
        now.push((target, before, keywords));
    }
    for (target, before, keywords) in now {
        let (mut add, mut remove) = (Vec::new(), Vec::new());
        if let Some(want) = &want_kw {
            if !keywords.iter().any(|k| k.eq_ignore_ascii_case(want)) {
                add.push(want.clone());
            }
            remove.extend(keywords.into_iter().filter(|k| is_older_set_keyword(k, want)));
        }
        let mut record = match records.iter().position(|r| r.target == target) {
            Some(i) => {
                let mut held = records.remove(i);
                // a photo still as an earlier Apply left it keeps that record (its `before` is the original);
                // changed since, its marks are no longer what the record describes, but its keywords are
                if !same_marks(&before, &held.after) {
                    (held.before, held.after, held.set_label) = (before, before, 0);
                }
                held
            }
            None => CullApplied { target: target.clone(), before, after: before, set_label: 0, added_keywords: Vec::new(), removed_keywords: Vec::new() },
        };
        let after = wanted(before, decision, decision.status, options, set_number);
        let mut result = Ok(None);
        if after != before {
            result = library.write(&target, &after).map(|()| None);
            if result.is_ok() {
                record.after = after;
                record.set_label |= set_label & !before.labels;
            }
        }
        if result.is_ok() && !(add.is_empty() && remove.is_empty()) {
            result = library.set_keywords(&target, &add, &remove).map(Some);
            if result.is_ok() {
                record.added_keywords.extend(add);
                record.removed_keywords.extend(remove);
            }
        }
        let changed = after != before || matches!(result, Ok(Some(_)));
        if record.before != record.after || record.has_keywords() {
            records.push(record.clone());
        }
        match result {
            Ok(keywords) if changed => fresh.push((record, keywords)),
            Ok(_) => {}
            Err(error) => {
                // keep what did change undoable
                let _ = store.set_applied(decision.id, &records);
                return Err(error);
            }
        }
    }
    store.set_applied(decision.id, &records)?;
    Ok(fresh)
}

fn change_list(records: impl IntoIterator<Item = Marked>) -> Vec<CullChange> {
    records.into_iter().map(|(target, state, keywords)| CullChange { target, state, keywords }).collect()
}

/// `apply_session_with` without progress, for the tests.
#[cfg(test)]
pub fn apply_session(store: &Store, session_id: i64, options: &CullApplyOptions, library: &dyn Library) -> Result<CullApplyResult, String> {
    apply_session_with(store, session_id, options, library, &nothing)
}

/// `apply_session`, calling `progress(stage, done, total)`: first as the photos
/// are made ready, then after each photo written. The total is the photos that
/// can change, not every decision: a plain keep needs nothing.
pub fn apply_session_with(
    store: &Store,
    session_id: i64,
    options: &CullApplyOptions,
    library: &dyn Library,
    progress: &dyn Fn(Stage, usize, usize),
) -> Result<CullApplyResult, String> {
    // no review edit may land while the decisions are being written, and a second Apply or Undo of the
    // session must not run beside this one
    let _busy = store.try_busy(session_id)?;
    let session = store.session(session_id)?.ok_or("no such cull session")?;
    if session.state == CullSessionState::Applied {
        return Err("cull.error.alreadyApplied".into());
    }
    // what is pending (review edits) is on disk before the first write. The records of the writes themselves are
    // saved by `set_applied` at most one flush interval (500 ms) behind each write, not forced per photo: that would
    // rewrite the whole session file for every photo of a large cull; the end of the run flushes the rest
    store.flush()?;
    let (mut changes, mut skipped, mut rejected, mut highlighted) = (Vec::new(), Vec::new(), 0, 0);
    let decisions = store.decisions(session_id)?;
    let numbers = set_numbers(&decisions);
    let all: Vec<CullDecision> = decisions.into_iter().filter(|d| can_change(d, options)).collect();
    let total = all.len();
    let wanted_targets: Vec<CullTarget> = all.iter().flat_map(targets).collect();
    library.prepare(&wanted_targets, &|done, of| progress(Stage::Prepare, done, of));
    let mut written: Vec<CullTarget> = Vec::new();
    for (n, decision) in all.into_iter().enumerate() {
        progress(Stage::Write, n, total);
        let set_number = decision.group.and_then(|g| numbers.get(&g).copied());
        match apply_decision(store, &decision, options, set_number, library, library.verifies_files()) {
            Ok(records) => {
                written.extend(records.iter().map(|(r, _)| r.target.clone()));
                // a photo counts once, however many files back it (a RAW and its JPEG are one photo), as in the dialog
                if records.iter().any(|(r, _)| r.after.rejected && !r.before.rejected) {
                    rejected += 1;
                } else if decision.highlight && records.iter().any(|(r, _)| r.highlighted()) {
                    highlighted += 1;
                }
                changes.extend(change_list(records.into_iter().map(|(r, kw)| (r.target, r.after, kw))));
            }
            Err(error) => skipped.push(CullFailure { path: decision.path.clone(), error }),
        }
    }
    progress(Stage::Write, total, total);
    library.finish(&written);
    store.flush()?;
    store.set_state(session_id, CullSessionState::Applied)?;
    Ok(CullApplyResult { session: store.session(session_id)?.ok_or("session vanished")?, changes, skipped, rejected, highlighted, restored: 0, by_you: store.edit_count(session_id) })
}

/// Restores what the session wrote. Photos that something else changed since
/// are left as they are and reported.
#[cfg(test)]
pub fn undo_session(store: &Store, session_id: i64, library: &dyn Library) -> Result<CullApplyResult, String> {
    undo_session_with(store, session_id, library, &nothing)
}

/// `undo_session`, reporting as `apply_session_with` does.
pub fn undo_session_with(
    store: &Store,
    session_id: i64,
    library: &dyn Library,
    progress: &dyn Fn(Stage, usize, usize),
) -> Result<CullApplyResult, String> {
    let _busy = store.try_busy(session_id)?;
    let session = store.session(session_id)?.ok_or("no such cull session")?;
    if session.state != CullSessionState::Applied {
        return Err("cull.error.notApplied".into());
    }
    store.flush()?;
    let (mut changes, mut skipped, mut restored_photos) = (Vec::new(), Vec::new(), 0);
    let mut pending = false;
    let applied: Vec<CullDecision> = store.decisions(session_id)?.into_iter().filter(|d| d.applied).collect();
    let total = applied.len();
    let mut wanted_targets: Vec<CullTarget> = Vec::new();
    for decision in &applied {
        wanted_targets.extend(store.applied_records(decision.id)?.into_iter().map(|r| r.target));
    }
    library.prepare(&wanted_targets, &|done, of| progress(Stage::Prepare, done, of));
    for (n, decision) in applied.into_iter().enumerate() {
        progress(Stage::Write, n, total);
        let Restored { back, untagged, mut failed, problem, .. } = put_back(store, &decision, library, false)?;
        // this Undo is done with a photo changed since, or gone. One that could not be read or written keeps its
        // records, for another Undo
        failed.retain(|r| !gone(&r.target));
        store.set_applied(decision.id, &failed)?;
        pending |= !failed.is_empty();
        match problem {
            Some(error) if back.is_empty() || !failed.is_empty() => skipped.push(CullFailure { path: decision.path.clone(), error }),
            _ => {}
        }
        restored_photos += i64::from(!back.is_empty());
        changes.extend(change_list(back.into_iter().chain(untagged)));
    }
    progress(Stage::Write, total, total);
    library.finish(&changes.iter().map(|c| c.target.clone()).collect::<Vec<_>>());
    store.flush()?;
    // with photos left to restore (a drive that went away, an engine that stopped) the cull stays applied, which keeps
    // its records and its Undo
    if !pending {
        store.set_state(session_id, CullSessionState::Undone)?;
    }
    Ok(CullApplyResult { session: store.session(session_id)?.ok_or("session vanished")?, changes, skipped, rejected: 0, highlighted: 0, restored: restored_photos, by_you: store.edit_count(session_id) })
}

/// What putting a decision's photos back came to.
#[derive(Default)]
struct Restored {
    back: Vec<Marked>,
    /// changed since by something else, so only the set keyword was taken back
    untagged: Vec<Marked>,
    /// changed since by something else, which keeps its change
    changed: Vec<CullApplied>,
    /// could not be read or written
    failed: Vec<CullApplied>,
    /// back as before the cull but for what its set was given, which a later Undo takes back
    kept: Vec<CullApplied>,
    problem: Option<String>,
}

/// Puts a decision's photos back. With `keep_set` (a call on one photo after Apply) each keeps its
/// set's keyword and color, and the record of them.
fn put_back(store: &Store, decision: &CullDecision, library: &dyn Library, keep_set: bool) -> Result<Restored, String> {
    let mut out = Restored::default();
    for mut record in store.applied_records(decision.id)? {
        let mut state = record.before;
        if keep_set {
            state.labels |= record.set_label;
        }
        let mut unchanged = true;
        if record.before != record.after {
            let written = library.read(&record.target).and_then(|now| {
                unchanged = same_marks(&now, &record.after);
                if !unchanged {
                    state = now;
                } else if state != record.after {
                    library.write(&record.target, &state)?;
                }
                Ok(())
            });
            if let Err(error) = written {
                out.problem = Some(error);
                out.failed.push(record);
                continue;
            }
        }
        if !unchanged {
            out.problem = Some("cull.error.changedSince".to_string());
        }
        if keep_set {
            if !unchanged {
                out.changed.push(record);
                continue;
            }
            if state != record.after {
                out.back.push((record.target.clone(), state, None));
            }
            record.after = state;
            if record.before != record.after || record.has_keywords() {
                out.kept.push(record);
            }
            continue;
        }
        let mut keywords = None;
        if record.has_keywords() {
            match library.set_keywords(&record.target, &record.removed_keywords, &record.added_keywords) {
                Ok(list) => keywords = Some(list),
                Err(error) => {
                    out.problem = Some(error);
                    if unchanged && record.before != record.after {
                        out.back.push((record.target.clone(), state, None));
                    }
                    // the marks are done with; another Undo owes the keywords
                    (record.before, record.after, record.set_label) = (state, state, 0);
                    out.failed.push(record);
                    continue;
                }
            }
        }
        if unchanged {
            out.back.push((record.target, state, keywords));
        } else {
            if keywords.is_some() {
                out.untagged.push((record.target.clone(), state, keywords));
            }
            out.changed.push(record);
        }
    }
    Ok(out)
}

/// Whether the photo is gone for good: its file is missing from a folder that is there. A folder that is missing too
/// may be on a drive that is not connected.
fn gone(target: &CullTarget) -> bool {
    let path = Path::new(&target.path);
    path.parent().is_some_and(|folder| crate::volumes::answering(folder) && folder.is_dir()) && matches!(path.try_exists(), Ok(false))
}

fn restore(store: &Store, decision: &CullDecision, library: &dyn Library) -> Result<Vec<Marked>, String> {
    let Restored { back, changed, failed, kept, problem, .. } = put_back(store, decision, library, true)?;
    store.set_applied(decision.id, &[changed, failed, kept].concat())?;
    match problem {
        Some(error) if back.is_empty() => Err(error),
        _ => Ok(back),
    }
}

/// A call on one photo of a cull that is already applied: puts the photo
/// back as it was and, for a reject, flags it again.
pub fn override_applied(store: &Store, decision_id: i64, library: &dyn Library) -> Result<Vec<CullChange>, String> {
    let decision = store.decision(decision_id)?.ok_or("no such decision")?;
    let mut changes = Vec::new();
    if decision.applied {
        changes.extend(change_list(restore(store, &decision, library)?));
    }
    if decision.status == CullStatus::Reject {
        let options = CullApplyOptions { reject: true, ..Default::default() };
        let records = apply_decision(store, &decision, &options, None, library, false)?;
        changes.extend(change_list(records.into_iter().map(|(r, kw)| (r.target, r.after, kw))));
    }
    Ok(changes)
}

/// After a review edit of an applied session: every decision whose status flipped (`before` holds the
/// earlier statuses) is put through `override_applied`. A photo that fails does not stop the others: it
/// is a note on the result (`cull.note.libraryFailed`), since the edit itself is already recorded.
pub(crate) fn follow_library(store: &Store, result: &mut crate::cull_review::CullEditResult, before: &std::collections::HashMap<i64, CullStatus>, library: &dyn Library) {
    let mut seen = std::collections::HashSet::new();
    let flipped: Vec<CullDecision> = result.decisions.iter().filter(|d| before.get(&d.id).is_some_and(|s| *s != d.status) && seen.insert(d.id)).cloned().collect();
    for d in flipped {
        match override_applied(store, d.id, library) {
            Ok(changes) => result.changes.extend(changes),
            Err(error) => {
                let name = Path::new(&d.path).file_name().and_then(|n| n.to_str()).unwrap_or(&d.path).to_string();
                result.notes.push(crate::cull_review::label("cull.note.libraryFailed", &[("name", name), ("error", error)]));
            }
        }
    }
}

/// Runs a review edit. On an applied session the library follows it, photo by photo; an Undo that ran
/// beside those writes would be written over by the ones still to come, so the session is busy meanwhile.
pub(crate) fn edit_session(
    store: &mut Store,
    session_id: i64,
    library: &dyn Library,
    change: impl FnOnce(&mut Store) -> Result<crate::cull_review::CullEditResult, String>,
) -> Result<crate::cull_review::CullEditResult, String> {
    let applied = |store: &Store| Ok::<_, String>(store.session(session_id)?.ok_or("no such cull session")?.state == CullSessionState::Applied);
    if !applied(store)? {
        return change(store);
    }
    store.while_busy(session_id, |store| {
        // an Undo may have ended before the session was ours
        if !applied(store)? {
            return change(store);
        }
        let before = store.decisions(session_id)?.into_iter().map(|d| (d.id, d.status)).collect();
        let mut result = change(store)?;
        follow_library(store, &mut result, &before, library);
        Ok(result)
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::cull_features::{features_of, tests::sharp_scene};
    use crate::cull_plan::{plan, CullSettings, Input};
    use crate::cull_store::Item;
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct Fake(pub Mutex<HashMap<String, CullLibraryState>>);

    impl Library for Fake {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            self.0.lock().unwrap().get(&t.path).copied().ok_or_else(|| format!("{} is not in the library", t.path))
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            self.0.lock().unwrap().insert(t.path.clone(), *s);
            Ok(())
        }
    }

    fn state(rating: u8, rejected: bool, labels: u32) -> CullLibraryState {
        CullLibraryState { rating, rejected, labels }
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        store: Store,
        library: Fake,
        session: i64,
        sharp: String,
        soft: String,
    }

    /// two files on disk: a sharp frame and a blurred twin, so the twin is a duplicate reject
    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(&dir.path().join("cull")).unwrap();
        let (sharp, soft) = (dir.path().join("sharp.jpg"), dir.path().join("soft.jpg"));
        let scene = sharp_scene(320, 240, 0);
        scene.save(&sharp).unwrap();
        image::imageops::blur(&scene, 1.5).save(&soft).unwrap();
        let (a, b) = (features_of(&scene), features_of(&image::imageops::blur(&scene, 1.5)));
        let inputs = vec![
            Input { starred: false, path: sharp.to_string_lossy().into(), reading: a.reading, layout: a.layout, histogram: a.histogram, captured: None, embedding: None },
            Input { starred: false, path: soft.to_string_lossy().into(), reading: b.reading, layout: b.layout, histogram: b.histogram, captured: None, embedding: None },
        ];
        let settings = CullSettings { duplicate_ratio: crate::cull_plan::DuplicateRatio::More, highlight_percent: 100, ..Default::default() };
        let items = plan(&inputs, &settings)
            .into_iter()
            .map(|planned| {
                let (size, modified_ms) = file_identity(Path::new(&planned.path)).unwrap();
                Item { target: CullTarget { path: planned.path.clone(), version: 0 }, backing: vec![], size, modified_ms, captured: planned.captured, planned }
            })
            .collect();
        let (session, _) = store.create_session("Test", &settings, items, vec![]).unwrap();
        let library = Fake::default();
        let (sharp, soft): (String, String) = (sharp.to_string_lossy().into(), soft.to_string_lossy().into());
        library.0.lock().unwrap().insert(sharp.clone(), state(3, false, 2));
        library.0.lock().unwrap().insert(soft.clone(), state(2, false, 0));
        Fixture { _dir: dir, store, library, session: session.id, sharp, soft }
    }

    fn lib(f: &Fixture, path: &str) -> CullLibraryState {
        f.library.0.lock().unwrap()[path]
    }

    #[test]
    fn apply_flags_rejects_in_place_and_undo_restores_them() {
        let f = fixture();
        let result = apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!((result.rejected, result.highlighted, result.skipped.len()), (1, 0, 0));
        assert_eq!(lib(&f, &f.soft), state(2, true, 0), "a reject keeps its stars");
        assert_eq!(lib(&f, &f.sharp), state(3, false, 2), "the keeper is untouched");
        assert_eq!(result.session.state, CullSessionState::Applied);
        assert!(std::path::Path::new(&f.soft).exists(), "nothing is moved or deleted");
        assert_eq!(result.changes, vec![CullChange { target: CullTarget { path: f.soft.clone(), version: 0 }, state: state(2, true, 0), keywords: None }]);

        assert!(apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).is_err(), "applies once");

        let undone = undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!(lib(&f, &f.soft), state(2, false, 0));
        assert_eq!((undone.session.state, undone.changes.len(), undone.skipped.len()), (CullSessionState::Undone, 1, 0));
        assert!(undo_session(&f.store, f.session, &f.library).is_err());
        // an undone session can be applied again
        assert_eq!(apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap().rejected, 1);
    }

    #[test]
    fn undo_of_a_session_applied_with_zero_stars_still_restores() {
        let f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        let soft = f.store.decisions(f.session).unwrap().into_iter().find(|d| d.path == f.soft).unwrap();
        // what an older Apply recorded: the reject with its stars set to 0
        let mut records = f.store.applied_records(soft.id).unwrap();
        records[0].after = state(0, true, 0);
        f.store.set_applied(soft.id, &records).unwrap();
        // the engine now reports the stars a rejected photo kept
        assert_eq!(lib(&f, &f.soft), state(2, true, 0));
        let undone = undo_session(&f.store, f.session, &f.library).unwrap();
        assert!(undone.skipped.is_empty(), "{:?}", undone.skipped);
        assert_eq!(lib(&f, &f.soft), state(2, false, 0));
    }

    #[test]
    fn highlights_raise_ratings_and_add_labels_without_lowering() {
        let f = fixture();
        let options = CullApplyOptions { reject: true, highlight_rating: Some(4), highlight_label: Some(4), ..Default::default() };
        let result = apply_session(&f.store, f.session, &options, &f.library).unwrap();
        assert_eq!(result.highlighted, 1);
        assert_eq!(lib(&f, &f.sharp), state(4, false, 2 | 4));
        undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!(lib(&f, &f.sharp), state(3, false, 2));
        // a 5-star photo keeps its stars
        f.library.0.lock().unwrap().insert(f.sharp.clone(), state(5, false, 0));
        apply_session(&f.store, f.session, &options, &f.library).unwrap();
        assert_eq!(lib(&f, &f.sharp).rating, 5);
    }

    /// a library that fails the test if it is touched
    struct Untouchable;
    impl Library for Untouchable {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            panic!("a keep with nothing to write read {}", t.path)
        }
        fn write(&self, t: &CullTarget, _: &CullLibraryState) -> Result<(), String> {
            panic!("a keep with nothing to write wrote {}", t.path)
        }
    }

    #[test]
    fn plain_keeps_never_touch_the_library_and_progress_reaches_the_total() {
        let f = fixture();
        let keep_only = f.store.decisions(f.session).unwrap().into_iter().filter(|d| d.status == CullStatus::Keep).count();
        assert!(keep_only >= 1);
        // reject = false and no highlight: every decision is a no-op
        let options = CullApplyOptions { reject: false, highlight_rating: None, highlight_label: None, ..Default::default() };
        let seen = Mutex::new(Vec::new());
        let result = apply_session_with(&f.store, f.session, &options, &Untouchable, &|s, d, t| seen.lock().unwrap().push((s, d, t))).unwrap();
        assert_eq!((result.rejected, result.highlighted, result.changes.len(), result.skipped.len()), (0, 0, 0, 0));
        let seen = seen.into_inner().unwrap();
        // nothing can change, so there is nothing to count
        assert_eq!(seen.last(), Some(&(Stage::Write, 0, 0)));
        assert_eq!(f.store.session(f.session).unwrap().unwrap().state, CullSessionState::Applied);
        // an applied session can be undone, and undoing touches nothing either
        undo_session(&f.store, f.session, &Untouchable).unwrap();
    }

    /// a library that records the order of what it is asked
    struct Spy<'a>(&'a Fake, Mutex<Vec<String>>);
    impl Library for Spy<'_> {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            self.1.lock().unwrap().push("read".into());
            self.0.read(t)
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            self.1.lock().unwrap().push("write".into());
            self.0.write(t, s)
        }
        fn prepare(&self, targets: &[CullTarget], progress: &dyn Fn(usize, usize)) {
            self.1.lock().unwrap().push(format!("prepare {}", targets.len()));
            progress(targets.len(), targets.len());
        }
        fn finish(&self, written: &[CullTarget]) {
            self.1.lock().unwrap().push(format!("finish {}", written.len()));
        }
    }

    #[test]
    fn photos_are_made_ready_before_any_write_and_finished_once_after() {
        let f = fixture();
        let spy = Spy(&f.library, Mutex::new(Vec::new()));
        let seen = Mutex::new(Vec::new());
        apply_session_with(&f.store, f.session, &CullApplyOptions::default(), &spy, &|s, d, t| seen.lock().unwrap().push((s, d, t))).unwrap();
        // one reject can change: it is the whole total, and the plain keep is not asked about
        assert_eq!(*spy.1.lock().unwrap(), ["prepare 1", "read", "write", "finish 1"]);
        let seen = seen.into_inner().unwrap();
        assert_eq!(seen.first(), Some(&(Stage::Prepare, 1, 1)));
        assert_eq!(seen.last(), Some(&(Stage::Write, 1, 1)));
        assert!(seen.iter().all(|(_, d, t)| d <= t));
        spy.1.lock().unwrap().clear();
        let undone = Mutex::new(Vec::new());
        undo_session_with(&f.store, f.session, &spy, &|s, d, t| undone.lock().unwrap().push((s, d, t))).unwrap();
        assert_eq!(*spy.1.lock().unwrap(), ["prepare 1", "read", "write", "finish 1"]);
        assert_eq!(undone.into_inner().unwrap().last(), Some(&(Stage::Write, 1, 1)));
    }

    #[test]
    fn prepare_targets_are_what_can_change_then_what_changed() {
        let f = fixture();
        let (sharp, soft) = (CullTarget { path: f.sharp.clone(), version: 0 }, CullTarget { path: f.soft.clone(), version: 0 });
        // the fixture highlights the keeper (100 percent) and rejects the soft frame
        assert_eq!(prepare_targets(&f.store, f.session, false).unwrap(), vec![sharp, soft.clone()]);
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(prepare_targets(&f.store, f.session, false).unwrap(), vec![soft], "an applied session: only what it wrote");
        assert!(prepare_targets(&f.store, 9999, false).is_err());
    }

    #[test]
    fn a_changed_file_is_not_applied_to() {
        let f = fixture();
        std::fs::write(&f.soft, b"replaced with something else").unwrap();
        let result = apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(result.rejected, 0);
        assert_eq!(result.skipped.len(), 1);
        assert_eq!(lib(&f, &f.soft), state(2, false, 0));
    }

    #[test]
    fn undo_leaves_photos_changed_since() {
        let f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        // the user rated it again after the cull
        f.library.0.lock().unwrap().insert(f.soft.clone(), state(5, false, 0));
        let undone = undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!((undone.session.state, undone.skipped.len()), (CullSessionState::Undone, 1));
        assert_eq!(lib(&f, &f.soft), state(5, false, 0));
        // nothing of it is left to undo, so the cull can be deleted
        assert!(f.store.delete_session(f.session).unwrap());
    }

    #[test]
    fn an_undo_that_could_not_reach_a_photo_can_be_run_again() {
        let mut f = fixture();
        let (session, extra) = pair_session(&mut f);
        apply_session(&f.store, session, &CullApplyOptions::default(), &f.library).unwrap();
        // the drive with one file of the pair does not answer during the undo
        let undone = undo_session(&f.store, session, &Flaky(&f.library, Mutex::new(vec![extra.clone()]))).unwrap();
        assert_eq!((undone.session.state, undone.restored, undone.skipped.len()), (CullSessionState::Applied, 1, 1));
        assert_eq!(lib(&f, &extra), state(1, true, 0));
        assert!(f.store.delete_session(session).is_err());
        // and is back for the next one
        let undone = undo_session(&f.store, session, &f.library).unwrap();
        assert_eq!((undone.session.state, undone.restored, undone.skipped.len()), (CullSessionState::Undone, 1, 0));
        assert_eq!(lib(&f, &extra), state(1, false, 0));
        assert!(f.store.delete_session(session).unwrap());
    }

    #[test]
    fn an_undo_does_not_wait_for_a_deleted_photo() {
        let f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        f.library.0.lock().unwrap().remove(&f.soft);
        std::fs::remove_file(&f.soft).unwrap();
        let undone = undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!((undone.session.state, undone.skipped.len()), (CullSessionState::Undone, 1));
    }

    #[test]
    fn a_missing_library_entry_is_reported_not_fatal() {
        let f = fixture();
        f.library.0.lock().unwrap().remove(&f.soft);
        let result = apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(result.skipped.len(), 1);
        assert_eq!(result.session.state, CullSessionState::Applied);
    }

    #[test]
    fn overriding_after_apply_rewrites_just_that_photo() {
        let mut f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        let soft = f.store.decisions(f.session).unwrap().into_iter().find(|d| d.path == f.soft).unwrap();
        // keep the rejected twin after all
        f.store.override_decision(soft.id, CullStatus::Keep, false).unwrap();
        let changes = override_applied(&f.store, soft.id, &f.library).unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(lib(&f, &f.soft), state(2, false, 0));
        assert!(!f.store.decision(soft.id).unwrap().unwrap().applied);
        // and reject the keeper
        let sharp = f.store.decisions(f.session).unwrap().into_iter().find(|d| d.path == f.sharp).unwrap();
        f.store.override_decision(sharp.id, CullStatus::Reject, false).unwrap();
        override_applied(&f.store, sharp.id, &f.library).unwrap();
        assert_eq!(lib(&f, &f.sharp), state(3, true, 2));
        assert!(f.store.decision(sharp.id).unwrap().unwrap().applied);
        // undo still restores it
        undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!(lib(&f, &f.sharp), state(3, false, 2));
    }

    /// a session over the fixture's two photos whose reject has a backing file, which the library knows too
    fn pair_session(f: &mut Fixture) -> (i64, String) {
        let extra = format!("{}.raw", f.soft);
        std::fs::write(&extra, b"the raw").unwrap();
        f.library.0.lock().unwrap().insert(extra.clone(), state(1, false, 0));
        let inputs: Vec<_> = [&f.sharp, &f.soft]
            .into_iter()
            .map(|p| {
                let a = features_of(&image::open(p).unwrap().to_rgb8());
                Input { starred: false, path: p.clone(), reading: a.reading, layout: a.layout, histogram: a.histogram, captured: None, embedding: None }
            })
            .collect();
        // the hash tier: these checkerboard scenes have no layout to tell them apart
        let settings = CullSettings { duplicate_ratio: crate::cull_plan::DuplicateRatio::More, similarity_mode: crate::cull_features::SimilarityMode::Hash, ..Default::default() };
        let items = plan(&inputs, &settings)
            .into_iter()
            .map(|planned| {
                let (size, modified_ms) = file_identity(Path::new(&planned.path)).unwrap();
                let backing = if planned.path == f.soft { vec![CullTarget { path: extra.clone(), version: 0 }] } else { vec![] };
                Item { target: CullTarget { path: planned.path.clone(), version: 0 }, backing, size, modified_ms, captured: planned.captured, planned }
            })
            .collect();
        let (session, _) = f.store.create_session("Pair", &settings, items, vec![]).unwrap();
        (session.id, extra)
    }

    #[test]
    fn backing_files_take_the_same_decision() {
        let mut f = fixture();
        let (session, extra) = pair_session(&mut f);
        let result = apply_session(&f.store, session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(result.rejected, 1, "one photo, two files");
        assert_eq!(lib(&f, &extra), state(1, true, 0));
        // undo gives both files of the pair their old marks back
        let undone = undo_session(&f.store, session, &f.library).unwrap();
        assert_eq!(undone.restored, 1, "one photo, two files");
        assert_eq!(lib(&f, &extra), state(1, false, 0));
    }

    /// a library whose reads of some files fail
    struct Flaky<'a>(&'a Fake, Mutex<Vec<String>>);
    impl Library for Flaky<'_> {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            if self.1.lock().unwrap().contains(&t.path) {
                return Err(format!("{} cannot be read", t.path));
            }
            self.0.read(t)
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            self.0.write(t, s)
        }
    }

    #[test]
    fn an_interrupted_apply_run_again_keeps_the_undo_exact() {
        let f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(lib(&f, &f.soft), state(2, true, 0));
        // the app died after the writes, before the session said Applied
        f.store.set_state(f.session, CullSessionState::Planned).unwrap();
        let again = apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(again.rejected, 0, "nothing new was written");
        let soft = f.store.decisions(f.session).unwrap().into_iter().find(|d| d.path == f.soft).unwrap();
        assert!(soft.applied, "still undoable");
        assert_eq!(f.store.applied_records(soft.id).unwrap().len(), 1);
        let undone = undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!((undone.skipped.len(), undone.changes.len()), (0, 1));
        assert_eq!(lib(&f, &f.soft), state(2, false, 0), "the photo is back as it was");
    }

    #[test]
    fn an_apply_or_undo_already_running_refuses_another() {
        let f = fixture();
        let running = f.store.busy(f.session);
        assert!(apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap_err().contains("cull.error.busy"));
        assert_eq!(lib(&f, &f.soft), state(2, false, 0), "nothing was written");
        drop(running);
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        let running = f.store.busy(f.session);
        assert!(undo_session(&f.store, f.session, &f.library).unwrap_err().contains("cull.error.busy"));
        drop(running);
        assert!(undo_session(&f.store, f.session, &f.library).is_ok(), "the guard is released when the run ends");
    }

    #[test]
    fn a_backing_file_that_cannot_be_read_keeps_the_primarys_record() {
        let mut f = fixture();
        let (session, extra) = pair_session(&mut f);
        apply_session(&f.store, session, &CullApplyOptions::default(), &f.library).unwrap();
        f.store.set_state(session, CullSessionState::Planned).unwrap();
        let flaky = Flaky(&f.library, Mutex::new(vec![extra.clone()]));
        let again = apply_session(&f.store, session, &CullApplyOptions::default(), &flaky).unwrap();
        assert_eq!(again.skipped.len(), 1);
        let soft = f.store.decisions(session).unwrap().into_iter().find(|d| d.path == f.soft).unwrap();
        let held: Vec<String> = f.store.applied_records(soft.id).unwrap().into_iter().map(|r| r.target.path).collect();
        assert!(held.contains(&f.soft) && held.contains(&extra), "both records survive: {held:?}");
        undo_session(&f.store, session, &f.library).unwrap();
        assert_eq!((lib(&f, &f.soft), lib(&f, &extra)), (state(2, false, 0), state(1, false, 0)));
    }

    #[test]
    fn a_read_failure_before_any_write_leaves_the_library_alone() {
        let mut f = fixture();
        let (session, extra) = pair_session(&mut f);
        let flaky = Flaky(&f.library, Mutex::new(vec![extra]));
        let result = apply_session(&f.store, session, &CullApplyOptions::default(), &flaky).unwrap();
        assert_eq!(result.skipped.len(), 1);
        assert_eq!(lib(&f, &f.soft), state(2, false, 0), "the primary was not written alone");
    }

    #[test]
    fn a_missing_file_is_refused_like_a_changed_one() {
        let f = fixture();
        std::fs::remove_file(&f.soft).unwrap();
        let result = apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!((result.rejected, result.skipped.len()), (0, 1));
        assert_eq!(lib(&f, &f.soft), state(2, false, 0));
    }

    #[test]
    fn a_missing_backing_file_is_refused() {
        let mut f = fixture();
        let (session, extra) = pair_session(&mut f);
        std::fs::remove_file(&extra).unwrap();
        let result = apply_session(&f.store, session, &CullApplyOptions::default(), &f.library).unwrap();
        assert_eq!(result.skipped.len(), 1);
        assert_eq!(lib(&f, &f.soft), state(2, false, 0));
    }

    /// a library whose writes to some files fail
    struct Refusing<'a>(&'a Fake, Mutex<Vec<String>>);
    impl Library for Refusing<'_> {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            self.0.read(t)
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            if self.1.lock().unwrap().contains(&t.path) {
                return Err("the engine refused".into());
            }
            self.0.write(t, s)
        }
    }

    /// an Undo, from another command, that comes while the library is being written
    struct UndoesMeanwhile<'a>(&'a Fake, std::path::PathBuf, i64, Mutex<Vec<Result<(), String>>>);

    impl Library for UndoesMeanwhile<'_> {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            self.0.read(t)
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            let other = Store::open(&self.1).unwrap();
            let undone = undo_session(&other, self.2, self.0).map(|_| ());
            self.3.lock().unwrap().push(undone);
            self.0.write(t, s)
        }
    }

    #[test]
    fn an_undo_waits_for_the_library_to_follow_an_edit() {
        let mut f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        let sharp = f.store.decisions(f.session).unwrap().into_iter().find(|d| d.path == f.sharp).unwrap().id;
        let was = lib(&f, &f.sharp);
        let library = UndoesMeanwhile(&f.library, f._dir.path().join("cull"), f.session, Mutex::default());
        let edit = crate::cull_review::CullEdit::SetStatus { decision_ids: vec![sharp], status: CullStatus::Reject };
        edit_session(&mut f.store, f.session, &library, |s| s.edit(f.session, &edit)).unwrap();
        let tried = library.3.into_inner().unwrap();
        assert!(!tried.is_empty() && tried.iter().all(|r| r.as_ref().is_err_and(|e| e.contains("cull.error.busy"))), "{tried:?}");
        assert!(lib(&f, &f.sharp).rejected);
        // once the edit is through, Undo takes everything back, and edits are taken again
        undo_session(&f.store, f.session, &f.library).unwrap();
        assert_eq!(lib(&f, &f.sharp), was);
        edit_session(&mut f.store, f.session, &f.library, |s| s.undo_edit(f.session)).unwrap();
    }

    #[test]
    fn a_photo_the_library_cannot_follow_is_a_note_and_the_others_still_do() {
        let mut f = fixture();
        apply_session(&f.store, f.session, &CullApplyOptions::default(), &f.library).unwrap();
        let all = f.store.decisions(f.session).unwrap();
        let before: std::collections::HashMap<i64, CullStatus> = all.iter().map(|d| (d.id, d.status)).collect();
        // keep the rejected soft frame and reject the sharp one, in one edit
        let (soft, sharp) = (all.iter().find(|d| d.path == f.soft).unwrap().id, all.iter().find(|d| d.path == f.sharp).unwrap().id);
        let edit = crate::cull_review::CullEdit::SetStatus { decision_ids: vec![soft], status: CullStatus::Keep };
        let mut result = f.store.edit(f.session, &edit).unwrap();
        let edit = crate::cull_review::CullEdit::SetStatus { decision_ids: vec![sharp], status: CullStatus::Reject };
        let second = f.store.edit(f.session, &edit).unwrap();
        result.decisions.extend(second.decisions);
        let refusing = Refusing(&f.library, Mutex::new(vec![f.soft.clone()]));
        follow_library(&f.store, &mut result, &before, &refusing);
        assert_eq!(result.notes.len(), 1, "{:?}", result.notes);
        assert_eq!(result.notes[0].key, "cull.note.libraryFailed");
        assert_eq!(result.notes[0].args["name"], "soft.jpg");
        assert_eq!(lib(&f, &f.sharp), state(3, true, 2), "the other photo was still followed");
        assert_eq!(lib(&f, &f.soft), state(2, true, 0), "the refused one stays as the library has it");
    }

    #[derive(Default)]
    struct KwFake {
        marks: Mutex<HashMap<String, CullLibraryState>>,
        keywords: Mutex<HashMap<String, Vec<String>>>,
    }

    impl Library for KwFake {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            self.marks.lock().unwrap().get(&t.path).copied().ok_or_else(|| format!("{} is not in the library", t.path))
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            self.marks.lock().unwrap().insert(t.path.clone(), *s);
            Ok(())
        }
        fn read_with_keywords(&self, t: &CullTarget) -> Result<(CullLibraryState, Vec<String>), String> {
            Ok((self.read(t)?, self.keywords.lock().unwrap().get(&t.path).cloned().unwrap_or_default()))
        }
        fn set_keywords(&self, t: &CullTarget, add: &[String], remove: &[String]) -> Result<Vec<String>, String> {
            let mut map = self.keywords.lock().unwrap();
            let list = map.entry(t.path.clone()).or_default();
            list.retain(|k| !remove.iter().any(|r| r.eq_ignore_ascii_case(k)));
            for kw in add {
                if !list.iter().any(|e| e.eq_ignore_ascii_case(kw)) {
                    list.push(kw.clone());
                }
            }
            Ok(list.clone())
        }
    }

    fn set_fixture() -> (tempfile::TempDir, Store, i64, Vec<String>, KwFake) {
        let dir = tempfile::tempdir().unwrap();
        let mut paths = Vec::new();
        for name in ["s1a.jpg", "s1b.jpg", "s2a.jpg", "s2b.jpg", "solo.jpg"] {
            let p = dir.path().join(name);
            std::fs::write(&p, b"photo").unwrap();
            paths.push(p.to_string_lossy().into_owned());
        }
        let meta = |p: &str| file_identity(Path::new(p)).unwrap();
        let reading = features_of(&sharp_scene(80, 60, 0)).reading;
        let mk_item = |i: usize, group: Option<u32>, status: CullStatus, best: bool, highlight: bool, captured: i64| {
            let (size, modified_ms) = meta(&paths[i]);
            let reason = match (status, group.is_some(), best) {
                (CullStatus::Reject, _, _) => crate::cull_plan::CullReason::DuplicateOf,
                (CullStatus::Keep, true, true) => crate::cull_plan::CullReason::BestInGroup,
                (CullStatus::Keep, true, false) => crate::cull_plan::CullReason::KeptInGroup,
                (CullStatus::Keep, false, _) => crate::cull_plan::CullReason::Unique,
            };
            Item {
                target: CullTarget { path: paths[i].clone(), version: 0 },
                backing: vec![],
                size,
                modified_ms,
                captured: Some(captured),
                planned: crate::cull_plan::Planned {
                    path: paths[i].clone(),
                    proposed: status,
                    reason,
                    group,
                    best_path: if group.is_some() { Some(paths[if group == Some(1) { 0 } else { 2 }].clone()) } else { None },
                    highlight,
                    merit: if best { 0.9 } else { 0.5 },
                    learning: None,
                    set_score: None,
                    learned_ranked: false,
                    factors: vec![],
                    soft_spot: None,
                    reading: reading.clone(),
                    captured: Some(captured),
                },
            }
        };
        let items = vec![
            mk_item(0, Some(1), CullStatus::Keep, true, true, 100),
            mk_item(1, Some(1), CullStatus::Reject, false, false, 101),
            mk_item(2, Some(2), CullStatus::Keep, true, false, 200),
            mk_item(3, Some(2), CullStatus::Reject, false, false, 201),
            mk_item(4, None, CullStatus::Keep, false, false, 300),
        ];
        let mut store = Store::open(&dir.path().join("cull")).unwrap();
        let (session, _) = store.create_session("Sets", &CullSettings::default(), items, vec![]).unwrap();
        let lib = KwFake::default();
        for p in &paths {
            lib.marks.lock().unwrap().insert(p.clone(), state(0, false, 0));
        }
        // pre-existing user keyword on s1a
        lib.keywords.lock().unwrap().insert(paths[0].clone(), vec!["Vacation".into()]);
        (dir, store, session.id, paths, lib)
    }

    #[test]
    fn tag_sets_and_color_sets_apply_to_all_set_members_and_undo_cleanly() {
        let (_dir, store, session, paths, lib) = set_fixture();
        // Highlight label is Red (1), so set colors skip Red and cycle Yellow (2), Green (4), ...
        let options = CullApplyOptions {
            reject: true,
            highlight_rating: Some(4),
            highlight_label: Some(1),
            tag_sets: true,
            color_sets: true,
        };
        let result = apply_session(&store, session, &options, &lib).unwrap();
        assert!(result.skipped.is_empty(), "{:?}", result.skipped);
        assert_eq!(result.rejected, 2);
        assert_eq!(result.highlighted, 1);

        // Set 1: both keep (highlight) and reject get Look-alikes|Set 1 and Yellow (2); highlight also gets Red (1) + 4 stars
        assert_eq!(lib.marks.lock().unwrap()[&paths[0]], state(4, false, 1 | 2));
        assert_eq!(lib.marks.lock().unwrap()[&paths[1]], state(0, true, 2));
        assert_eq!(lib.keywords.lock().unwrap()[&paths[0]], vec!["Vacation", "Look-alikes|Set 1"]);
        assert_eq!(lib.keywords.lock().unwrap()[&paths[1]], vec!["Look-alikes|Set 1"]);

        // Set 2: both keep and reject get Look-alikes|Set 2 and Green (4)
        assert_eq!(lib.marks.lock().unwrap()[&paths[2]], state(0, false, 4));
        assert_eq!(lib.marks.lock().unwrap()[&paths[3]], state(0, true, 4));
        assert_eq!(lib.keywords.lock().unwrap()[&paths[2]], vec!["Look-alikes|Set 2"]);
        assert_eq!(lib.keywords.lock().unwrap()[&paths[3]], vec!["Look-alikes|Set 2"]);

        // Solo photo (no look-alikes) is untouched
        assert_eq!(lib.marks.lock().unwrap()[&paths[4]], state(0, false, 0));
        assert!(!lib.keywords.lock().unwrap().contains_key(&paths[4]));

        // Simulate user adding another keyword later; Undo removes ONLY the Look-alikes keyword
        lib.set_keywords(&CullTarget { path: paths[0].clone(), version: 0 }, &["Favorite".into()], &[]).unwrap();
        let undone = undo_session(&store, session, &lib).unwrap();
        assert!(undone.skipped.is_empty(), "{:?}", undone.skipped);
        assert_eq!(lib.marks.lock().unwrap()[&paths[0]], state(0, false, 0));
        assert_eq!(lib.marks.lock().unwrap()[&paths[1]], state(0, false, 0));
        assert_eq!(lib.marks.lock().unwrap()[&paths[2]], state(0, false, 0));
        assert_eq!(lib.marks.lock().unwrap()[&paths[3]], state(0, false, 0));
        assert_eq!(lib.keywords.lock().unwrap()[&paths[0]], vec!["Vacation", "Favorite"]);
        assert!(lib.keywords.lock().unwrap()[&paths[1]].is_empty());
        assert!(lib.keywords.lock().unwrap()[&paths[2]].is_empty());
        assert!(lib.keywords.lock().unwrap()[&paths[3]].is_empty());
    }

    #[test]
    fn override_applied_preserves_set_keyword_for_later_undo() {
        let (_dir, mut store, session, paths, lib) = set_fixture();
        let options = CullApplyOptions { reject: true, tag_sets: true, ..Default::default() };
        apply_session(&store, session, &options, &lib).unwrap();
        let s1b = store.decisions(session).unwrap().into_iter().find(|d| d.path == paths[1]).unwrap().id;
        // User un-rejects s1b after Apply
        let edit = crate::cull_review::CullEdit::SetStatus { decision_ids: vec![s1b], status: CullStatus::Keep };
        edit_session(&mut store, session, &lib, |s| s.edit(session, &edit)).unwrap();
        assert!(!lib.marks.lock().unwrap()[&paths[1]].rejected);
        assert_eq!(lib.keywords.lock().unwrap()[&paths[1]], vec!["Look-alikes|Set 1"], "set keyword stays across status override");
        // Full Undo still removes the set keyword
        undo_session(&store, session, &lib).unwrap();
        assert!(lib.keywords.lock().unwrap()[&paths[1]].is_empty());
    }

    fn edit_status(store: &mut Store, session: i64, lib: &KwFake, path: &str, status: CullStatus) {
        let id = store.decisions(session).unwrap().into_iter().find(|d| d.path == path).unwrap().id;
        let edit = crate::cull_review::CullEdit::SetStatus { decision_ids: vec![id], status };
        edit_session(store, session, lib, |s| s.edit(session, &edit)).unwrap();
    }

    #[test]
    fn a_call_on_one_photo_after_apply_keeps_its_set_color() {
        let (_dir, mut store, session, paths, lib) = set_fixture();
        let options = CullApplyOptions { reject: true, tag_sets: true, color_sets: true, ..Default::default() };
        apply_session(&store, session, &options, &lib).unwrap();
        // a reject kept, and a keep rejected, then both turned back again
        for (reject, keep) in [(0, 1), (1, 0)] {
            edit_status(&mut store, session, &lib, &paths[keep], CullStatus::Keep);
            edit_status(&mut store, session, &lib, &paths[reject], CullStatus::Reject);
            assert_eq!(lib.marks.lock().unwrap()[&paths[keep]], state(0, false, 1));
            assert_eq!(lib.marks.lock().unwrap()[&paths[reject]], state(0, true, 1));
        }
        assert!(undo_session(&store, session, &lib).unwrap().skipped.is_empty());
        for path in &paths {
            assert_eq!(lib.marks.lock().unwrap()[path], state(0, false, 0));
        }
        assert_eq!(lib.keywords.lock().unwrap()[&paths[0]], vec!["Vacation"]);
        assert!(lib.keywords.lock().unwrap()[&paths[1]].is_empty());
    }

    #[test]
    fn undo_lists_a_changed_photo_whose_set_keyword_it_took_back() {
        let (_dir, store, session, paths, lib) = set_fixture();
        let options = CullApplyOptions { reject: true, tag_sets: true, ..Default::default() };
        apply_session(&store, session, &options, &lib).unwrap();
        lib.marks.lock().unwrap().insert(paths[1].clone(), state(5, false, 0));
        let undone = undo_session(&store, session, &lib).unwrap();
        let listed: Vec<_> = undone.skipped.iter().map(|s| (s.path.as_str(), s.error.as_str())).collect();
        assert_eq!(listed, vec![(paths[1].as_str(), "cull.error.changedSince")]);
        assert_eq!(undone.restored, 3);
        assert_eq!(lib.marks.lock().unwrap()[&paths[1]], state(5, false, 0), "the user's change stays");
        assert!(lib.keywords.lock().unwrap()[&paths[1]].is_empty());
        let change = undone.changes.iter().find(|c| c.target.path == paths[1]).expect("the page hears of the keyword");
        assert_eq!((change.state, change.keywords.as_deref()), (state(5, false, 0), Some(&[][..])));
    }

    #[test]
    fn a_set_color_is_not_counted_as_a_highlight() {
        let (_dir, store, session, _paths, lib) = set_fixture();
        let options = CullApplyOptions { reject: true, tag_sets: true, color_sets: true, ..Default::default() };
        let result = apply_session(&store, session, &options, &lib).unwrap();
        assert_eq!((result.highlighted, result.session.highlighted_count), (0, 0));
        assert_eq!(undo_session(&store, session, &lib).unwrap().session.highlighted_count, 0);
        // with a color chosen the highlight counts, and no longer once Undo took it back
        let options = CullApplyOptions { highlight_label: Some(1), ..options };
        let result = apply_session(&store, session, &options, &lib).unwrap();
        assert_eq!((result.highlighted, result.session.highlighted_count), (1, 1));
        assert_eq!(undo_session(&store, session, &lib).unwrap().session.highlighted_count, 0);
    }

    #[test]
    fn a_new_cull_replaces_the_set_keyword_of_an_earlier_one_and_undo_gives_it_back() {
        let (_dir, store, session, paths, lib) = set_fixture();
        let old: Vec<String> = vec!["Look-alikes|Set 7".into(), "Look-alikes|Set list".into(), "Look-alikes".into()];
        lib.keywords.lock().unwrap().insert(paths[1].clone(), old.clone());
        let options = CullApplyOptions { reject: true, tag_sets: true, ..Default::default() };
        apply_session(&store, session, &options, &lib).unwrap();
        assert_eq!(lib.keywords.lock().unwrap()[&paths[1]], vec!["Look-alikes|Set list", "Look-alikes", "Look-alikes|Set 1"]);
        undo_session(&store, session, &lib).unwrap();
        let mut now = lib.keywords.lock().unwrap()[&paths[1]].clone();
        now.sort();
        let mut was = old;
        was.sort();
        assert_eq!(now, was);
    }

    #[test]
    fn kept_photos_of_a_set_are_prepared_when_sets_are_tagged() {
        let (_dir, store, session, _paths, _lib) = set_fixture();
        assert_eq!(prepare_targets(&store, session, false).unwrap().len(), 3);
        assert_eq!(prepare_targets(&store, session, true).unwrap().len(), 4);
    }
}
