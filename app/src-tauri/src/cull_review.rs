// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The user's own decisions about an Auto Cull plan: who is best, which photos
//! are kept or rejected, which set a photo belongs to, merged and split sets,
//! reviewed flags and keep-at-least/at-most limits. Pure: no files, no locks
//! (cull_store.rs keeps a `ReviewFile` beside each session and persists it).
//!
//! The planner's session stays what it was. The *effective* decision of a photo
//! is the proposal overlaid with its `Manual` entry and then normalized at read
//! time (`resolve`): merges are `absorbed` ids on the surviving set, a group of
//! one frame is a single, a set's best is picked by fixed rules. An edit only
//! changes the `manual` and `sets` maps and records the before/after of what it
//! changed as one history entry, so undo, redo and jump swap those values and
//! run no logic. The log holds at most `LOG_CAP` entries and `CHANGES_CAP` stored changes.
use crate::cull_plan::CullStatus;
use crate::cull_store::CullDecision;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// The most history entries kept per session; the oldest is dropped past it.
pub const LOG_CAP: usize = 500;
/// The log also holds at most this many stored changes (a photo's or a set's before and after) in all. One
/// rules pass over a 20,000-photo cull stores a change for every photo it touches, and the whole file is
/// rewritten on every flush, so 500 such entries would be hundreds of megabytes. The oldest entries go first;
/// the newest is always kept, however big.
pub const CHANGES_CAP: usize = 200_000;

/// The version of the review file; a file of another version is set aside.
pub const REVIEW_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum PlaceKind {
    Set,
    Single,
}

/// Where the user put a photo. `by_set` marks a placement that follows from
/// a set-level edit (a split or a set made of frames), not a move of this frame:
/// it does not make the frame "edited".
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub kind: PlaceKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set: Option<u32>,
    #[serde(default)]
    pub by_set: bool,
}

impl Placement {
    pub(crate) fn set(set: u32, by_set: bool) -> Self {
        Self { kind: PlaceKind::Set, set: Some(set), by_set }
    }
    pub(crate) fn single() -> Self {
        Self { kind: PlaceKind::Single, set: None, by_set: false }
    }
    fn group(&self) -> Option<u32> {
        if self.kind == PlaceKind::Set {
            self.set
        } else {
            None
        }
    }
}

/// How a set came to be.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub enum SetOrigin {
    Auto,
    Merged,
    Split,
    New,
}

/// What the user changed about one photo; a field is absent while it equals the
/// proposal, and an all-absent `Manual` is never stored.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default, Type)]
#[serde(rename_all = "camelCase")]
pub struct Manual {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<CullStatus>,
    /// `Some(true)`: made best by the user; `Some(false)`: no longer best
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub best: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placement: Option<Placement>,
}

impl Manual {
    fn is_empty(&self) -> bool {
        self.status.is_none() && self.best.is_none() && self.placement.is_none()
    }
}

/// What is stored about a set the user touched; the default record is never stored.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetRec {
    pub origin: SetOrigin,
    /// ids of the sets merged into this one (all of them, transitively)
    #[serde(default)]
    pub absorbed: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<u32>,
    /// seconds since the epoch
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewed_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(skip)]
    pub learning_token: Option<String>,
}

impl SetRec {
    pub(crate) fn new(origin: SetOrigin) -> Self {
        Self { origin, absorbed: Vec::new(), min: None, max: None, reviewed_at: None, learning_token: None }
    }
    fn is_default(&self) -> bool {
        self.origin == SetOrigin::Auto && self.absorbed.is_empty() && self.min.is_none() && self.max.is_none() && self.reviewed_at.is_none()
    }
}

/// A set as the page sees it.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullSet {
    pub id: u32,
    pub origin: SetOrigin,
    pub min: Option<u32>,
    pub max: Option<u32>,
    pub reviewed: bool,
    /// frames of the set that differ from the proposal (R12)
    pub edited: u32,
}

/// A line of text for the page to translate: `key` is a locale key and `args` fill its
/// placeholders. Also the shape of a note, the side remarks of one edit.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub key: String,
    pub args: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub struct ManualChange {
    pub id: i64,
    pub before: Option<Manual>,
    pub after: Option<Manual>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetChange {
    pub id: u32,
    pub before: Option<SetRec>,
    pub after: Option<SetRec>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub seq: u64,
    pub at: i64,
    pub label: Label,
    pub manual: Vec<ManualChange>,
    pub sets: Vec<SetChange>,
}

/// The review file, `session-<id>.review.json`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReviewFile {
    pub version: u32,
    pub session_id: i64,
    pub decision_count: i64,
    /// never decreases: set ids are not reused, even after an undo
    pub next_set: u32,
    pub sets: BTreeMap<u32, SetRec>,
    pub manual: BTreeMap<i64, Manual>,
    pub log: Vec<Entry>,
    pub cursor: u32,
}

/// One line of the History list.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullHistoryEntry {
    pub seq: u64,
    pub label: Label,
    pub at: i64,
}

/// `entries.len() >= cursor`; `entries[cursor..]` is the redo tail.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Default, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullHistory {
    pub entries: Vec<CullHistoryEntry>,
    pub cursor: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum MoveTarget {
    Set { set: u32 },
    Single,
    NewSet,
}

/// One edit of the review: ids are decision ids and set ids.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, Type)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CullEdit {
    SetStatus { decision_ids: Vec<i64>, status: CullStatus },
    Flip { decision_ids: Vec<i64> },
    MakeBest { decision_id: i64 },
    Move { decision_ids: Vec<i64>, target: MoveTarget },
    Merge { a: u32, b: u32, best_decision_id: Option<i64> },
    /// several sets into one (sets picked together in the grid), one history entry
    MergeMany { sets: Vec<u32>, best_decision_id: Option<i64> },
    Split { set: u32, at_decision_id: i64 },
    Review { sets: Vec<u32>, reviewed: bool },
    Limits { set: u32, min: Option<u32>, max: Option<u32> },
    /// the same limits for every set (the rules dialog before a pass), one history entry
    LimitsAll { min: Option<u32>, max: Option<u32> },
    KeepAll { set: u32 },
    BestOnly { set: u32 },
    Revert { decision_ids: Vec<i64> },
}

/// What an edit changed, for the page to merge into its plan.
#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullEditResult {
    /// effective, only those whose value changed
    pub decisions: Vec<CullDecision>,
    /// sets created or changed
    pub sets: Vec<CullSet>,
    /// sets that dissolved, merged away or were undone away
    pub removed_sets: Vec<u32>,
    pub notes: Vec<Label>,
    pub history: CullHistory,
    pub session: crate::cull_store::CullSession,
    /// library entries rewritten (applied sessions only)
    pub changes: Vec<crate::cull_apply::CullChange>,
}

pub(crate) fn label(key: &str, args: &[(&str, String)]) -> Label {
    Label { key: key.to_string(), args: args.iter().map(|(k, v)| (k.to_string(), v.clone())).collect() }
}

fn plural(base: &str, n: usize) -> String {
    format!("cull.history.{base}_{}", if n == 1 { "one" } else { "other" })
}

fn file_name(path: &str) -> String {
    std::path::Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path).to_string()
}

/// The order frames are shown and tie-broken in.
pub(crate) fn frame_key(d: &CullDecision) -> (i64, &str, i64) {
    (d.captured.unwrap_or(d.file_modified_ms / 1000), d.path.as_str(), d.version)
}

impl ReviewFile {
    pub fn new(session_id: i64, decision_count: i64, planner_groups: u32) -> Self {
        Self {
            version: REVIEW_VERSION,
            session_id,
            decision_count,
            next_set: planner_groups + 1,
            sets: BTreeMap::new(),
            manual: BTreeMap::new(),
            log: Vec::new(),
            cursor: 0,
        }
    }

    /// An empty review needs no file.
    pub fn is_empty(&self) -> bool {
        self.manual.is_empty() && self.sets.is_empty() && self.log.is_empty()
    }

    /// Whether a file read for session `id` of `count` decisions can be used.
    pub fn fits(&self, id: i64, count: i64) -> bool {
        self.version == REVIEW_VERSION && self.session_id == id && self.decision_count == count && self.cursor as usize <= self.log.len()
    }

    pub fn history(&self) -> CullHistory {
        CullHistory { entries: self.log.iter().map(|e| CullHistoryEntry { seq: e.seq, label: e.label.clone(), at: e.at }).collect(), cursor: self.cursor }
    }

    fn apply_entry(&mut self, index: usize, forward: bool) {
        let entry = self.log[index].clone();
        for c in &entry.manual {
            match if forward { c.after } else { c.before } {
                Some(m) => self.manual.insert(c.id, m),
                None => self.manual.remove(&c.id),
            };
        }
        for c in &entry.sets {
            match if forward { c.after.clone() } else { c.before.clone() } {
                Some(r) => self.sets.insert(c.id, r),
                None => self.sets.remove(&c.id),
            };
        }
    }

    /// Takes the newest entry in force back; false when there is none.
    pub fn undo(&mut self) -> bool {
        if self.cursor == 0 {
            return false;
        }
        self.cursor -= 1;
        self.apply_entry(self.cursor as usize, false);
        true
    }

    /// Brings the next undone entry back; false when there is none.
    pub fn redo(&mut self) -> bool {
        if self.cursor as usize >= self.log.len() {
            return false;
        }
        self.apply_entry(self.cursor as usize, true);
        self.cursor += 1;
        true
    }

    /// Undoes or redoes until `cursor` entries are in force.
    pub fn jump(&mut self, cursor: u32) -> Result<(), String> {
        if cursor as usize > self.log.len() {
            return Err("no such history point".into());
        }
        while self.cursor > cursor {
            self.undo();
        }
        while self.cursor < cursor {
            self.redo();
        }
        Ok(())
    }

    /// Records the difference between the current maps and `manual` / `sets` as one entry and
    /// makes them current. False (and nothing recorded) when they are the same.
    pub(crate) fn commit(&mut self, text: Label, manual: BTreeMap<i64, Manual>, sets: BTreeMap<u32, SetRec>, next_set: u32, now: i64) -> bool {
        let mut changes = Vec::new();
        for id in self.manual.keys().chain(manual.keys()).copied().collect::<BTreeSet<_>>() {
            let (before, after) = (self.manual.get(&id).copied(), manual.get(&id).copied());
            if before != after {
                changes.push(ManualChange { id, before, after });
            }
        }
        let mut set_changes = Vec::new();
        for id in self.sets.keys().chain(sets.keys()).copied().collect::<BTreeSet<_>>() {
            let (before, after) = (self.sets.get(&id).cloned(), sets.get(&id).cloned());
            if before != after {
                set_changes.push(SetChange { id, before, after });
            }
        }
        if changes.is_empty() && set_changes.is_empty() {
            return false;
        }
        self.log.truncate(self.cursor as usize);
        let seq = self.log.last().map_or(1, |e| e.seq + 1);
        self.log.push(Entry { seq, at: now, label: text, manual: changes, sets: set_changes });
        self.cursor = self.log.len() as u32;
        let weight = |e: &Entry| e.manual.len() + e.sets.len();
        let mut total: usize = self.log.iter().map(weight).sum();
        let mut drop = 0;
        while drop + 1 < self.log.len() && (self.log.len() - drop > LOG_CAP || total > CHANGES_CAP) {
            total -= weight(&self.log[drop]);
            drop += 1;
        }
        // the cursor is at the end here (the redo tail was cut), so it follows the entries that remain
        self.log.drain(..drop);
        self.cursor -= drop as u32;
        self.manual = manual;
        self.sets = sets;
        self.next_set = self.next_set.max(next_set);
        true
    }
}

// ---- the effective state ----

/// One photo's effective values.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EF {
    pub status: CullStatus,
    pub group: Option<u32>,
    pub best: bool,
    pub edited: bool,
}

/// The effective state of a whole session, without cloning the decisions.
pub struct Light {
    pub frames: Vec<EF>,
    /// the members of each set, in frame order
    pub members: BTreeMap<u32, Vec<usize>>,
    pub best_of: BTreeMap<u32, usize>,
    pub sets: BTreeMap<u32, CullSet>,
}

/// Highest `merit`; ties go to the earlier frame.
fn sharpest(dec: &[&CullDecision], list: &[usize]) -> Option<usize> {
    let mut best: Option<usize> = None;
    for &i in list {
        best = match best {
            None => Some(i),
            Some(b) => {
                let (m, bm) = (dec[i].merit, dec[b].merit);
                if m > bm || (m == bm && frame_key(dec[i]) < frame_key(dec[b])) {
                    Some(i)
                } else {
                    Some(b)
                }
            }
        };
    }
    best
}

/// The effective state: steps 1 to 6 and 8 of the algorithm (the proposal overlaid with
/// `manual`, merges resolved through `absorbed`, one-frame groups made singles, the best of
/// each set chosen).
pub fn resolve(dec: &[&CullDecision], manual: &BTreeMap<i64, Manual>, sets: &BTreeMap<u32, SetRec>) -> Light {
    let mut absorbed_into: HashMap<u32, u32> = HashMap::new();
    for (survivor, rec) in sets {
        for x in &rec.absorbed {
            absorbed_into.insert(*x, *survivor);
        }
    }
    let resolve_id = |x: u32| absorbed_into.get(&x).copied().unwrap_or(x);
    let mut group: Vec<Option<u32>> = Vec::with_capacity(dec.len());
    let mut members: BTreeMap<u32, Vec<usize>> = BTreeMap::new();
    for (i, d) in dec.iter().enumerate() {
        let g0 = match manual.get(&d.id).and_then(|m| m.placement) {
            Some(p) => p.group(),
            None => d.group,
        };
        let g = g0.map(resolve_id);
        group.push(g);
        if let Some(g) = g {
            members.entry(g).or_default().push(i);
        }
    }
    // a group of one frame is not a set
    members.retain(|_, list| list.len() >= 2);
    for list in members.values_mut() {
        list.sort_by(|&a, &b| frame_key(dec[a]).cmp(&frame_key(dec[b])));
    }
    let mut frames: Vec<EF> = dec
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let m = manual.get(&d.id).copied().unwrap_or_default();
            let g = group[i].filter(|g| members.contains_key(g));
            EF { status: m.status.unwrap_or(d.proposed), group: g, best: false, edited: false }
        })
        .collect();
    let mut best_of = BTreeMap::new();
    for (s, list) in &members {
        let keeper = |i: &usize| frames[*i].status == CullStatus::Keep;
        let flag = |i: &usize| manual.get(&dec[*i].id).and_then(|m| m.best);
        let made: Vec<usize> = list.iter().copied().filter(|i| keeper(i) && flag(i) == Some(true)).collect();
        let proposed: Vec<usize> = list.iter().copied().filter(|i| keeper(i) && dec[*i].best && flag(i) != Some(false)).collect();
        let keepers: Vec<usize> = list.iter().copied().filter(keeper).collect();
        let pick = [made, proposed, keepers].iter().find(|l| !l.is_empty()).and_then(|l| sharpest(dec, l));
        if let Some(b) = pick {
            best_of.insert(*s, b);
        }
    }
    for &b in best_of.values() {
        frames[b].best = true;
    }
    for (i, d) in dec.iter().enumerate() {
        let m = manual.get(&d.id).copied().unwrap_or_default();
        let resolved_proposal = d.group.map(resolve_id);
        let moved = m.placement.is_some_and(|p| !p.by_set) && frames[i].group != resolved_proposal;
        frames[i].edited = frames[i].status != d.proposed || (m.best.is_some() && frames[i].best != d.best) || moved;
    }
    let mut out_sets = BTreeMap::new();
    for (s, list) in &members {
        let rec = sets.get(s);
        out_sets.insert(
            *s,
            CullSet {
                id: *s,
                origin: rec.map_or(SetOrigin::Auto, |r| r.origin),
                min: rec.and_then(|r| r.min),
                max: rec.and_then(|r| r.max),
                reviewed: rec.is_some_and(|r| r.reviewed_at.is_some()),
                edited: list.iter().filter(|&&i| frames[i].edited).count() as u32,
            },
        );
    }
    Light { frames, members, best_of, sets: out_sets }
}

impl Light {
    /// R11: each set's displayed number, its rank by first frame.
    pub fn numbers(&self, dec: &[&CullDecision]) -> BTreeMap<u32, u32> {
        let mut ranked: Vec<(u32, usize)> = self.members.iter().map(|(s, l)| (*s, l[0])).collect();
        ranked.sort_by(|a, b| frame_key(dec[a.1]).cmp(&frame_key(dec[b.1])).then(a.0.cmp(&b.0)));
        ranked.into_iter().enumerate().map(|(n, (s, _))| (s, n as u32 + 1)).collect()
    }

    /// keep, reject, set count, reviewed sets, edited photos
    pub fn counts(&self) -> (i64, i64, i64, u32, u32) {
        let keep = self.frames.iter().filter(|f| f.status == CullStatus::Keep).count() as i64;
        let reviewed = self.sets.values().filter(|s| s.reviewed).count() as u32;
        let edited = self.frames.iter().filter(|f| f.edited).count() as u32;
        (keep, self.frames.len() as i64 - keep, self.sets.len() as i64, reviewed, edited)
    }

    /// The full decision of frame `i`.
    pub fn decision(&self, dec: &[&CullDecision], manual: &BTreeMap<i64, Manual>, i: usize) -> CullDecision {
        let (d, f) = (dec[i], &self.frames[i]);
        let mut o = (*d).clone();
        o.proposed_group = d.group;
        o.proposed_best = d.best;
        o.group = f.group;
        o.status = f.status;
        o.final_status = manual.get(&d.id).and_then(|m| m.status);
        o.best = f.best;
        o.best_path = f.group.and_then(|g| self.best_of.get(&g)).map(|&b| dec[b].path.clone());
        o.edited = f.edited;
        o
    }

    pub fn all(&self, dec: &[&CullDecision], manual: &BTreeMap<i64, Manual>) -> Vec<CullDecision> {
        (0..dec.len()).map(|i| self.decision(dec, manual, i)).collect()
    }
}

/// The decisions and sets as the user now sees them.
#[cfg(test)]
pub fn effective(dec: &[&CullDecision], review: &ReviewFile) -> (Vec<CullDecision>, Vec<CullSet>) {
    let light = resolve(dec, &review.manual, &review.sets);
    (light.all(dec, &review.manual), light.sets.values().cloned().collect())
}

// ---- edits ----

pub(crate) struct Draft {
    pub manual: BTreeMap<i64, Manual>,
    pub sets: BTreeMap<u32, SetRec>,
    pub next_set: u32,
}

struct Ctx<'a> {
    learning_capture: Option<&'a str>,
    dec: &'a [&'a CullDecision],
    by_id: HashMap<i64, usize>,
    l0: Light,
    nums0: BTreeMap<u32, u32>,
    d: Draft,
    notes: Vec<Label>,
    now: i64,
}

/// What a recorded edit produced besides the entry.
#[derive(Debug)]
pub struct Applied {
    pub notes: Vec<Label>,
}

impl<'a> Ctx<'a> {
    fn light(&self) -> Light {
        resolve(self.dec, &self.d.manual, &self.d.sets)
    }

    fn name(&self, i: usize) -> String {
        file_name(&self.dec[i].path)
    }

    /// A set's number as it was when the edit began, else as it is now.
    fn num(&self, set: u32) -> String {
        let n = self.nums0.get(&set).copied().or_else(|| self.light().numbers(self.dec).get(&set).copied());
        n.map_or_else(|| set.to_string(), |n| n.to_string())
    }

    fn entry(&mut self, i: usize) -> &mut Manual {
        let id = self.dec[i].id;
        self.d.manual.entry(id).or_default()
    }

    fn prune(&mut self, i: usize) {
        let id = self.dec[i].id;
        if self.d.manual.get(&id).is_some_and(Manual::is_empty) {
            self.d.manual.remove(&id);
        }
    }

    fn set_status(&mut self, i: usize, status: CullStatus) {
        let proposed = self.dec[i].proposed;
        self.entry(i).status = (status != proposed).then_some(status);
        self.prune(i);
    }

    fn set_best(&mut self, i: usize, best: bool) {
        let proposed = self.dec[i].best;
        self.entry(i).best = (best != proposed).then_some(best);
        self.prune(i);
    }

    /// A placement equal to the proposal is removed instead of stored.
    fn place(&mut self, i: usize, p: Placement) {
        let same = !p.by_set && p.group() == self.dec[i].group;
        self.entry(i).placement = (!same).then_some(p);
        self.prune(i);
    }

    fn made_best(&self, i: usize) -> bool {
        self.d.manual.get(&self.dec[i].id).and_then(|m| m.best) == Some(true)
    }

    fn resolve_ids(&self, ids: &[i64]) -> Result<Vec<usize>, String> {
        let mut out: Vec<usize> = Vec::new();
        for id in ids {
            if let Some(&i) = self.by_id.get(id) {
                if !out.contains(&i) {
                    out.push(i);
                }
            }
        }
        if out.is_empty() && !ids.is_empty() {
            return Err("no such decision".into());
        }
        Ok(out)
    }

    fn set_members(&self, set: u32) -> Result<Vec<usize>, String> {
        self.l0.members.get(&set).cloned().ok_or_else(|| "no such set".to_string())
    }

    fn who(&self, targets: &[usize], base: &str) -> Label {
        label(&plural(base, targets.len()), &[("name", targets.first().map_or(String::new(), |&i| self.name(i))), ("n", targets.len().to_string())])
    }

    /// A set left without a keeper keeps its sharpest frame, as its best (a forced best).
    fn force_keeper(&mut self, set: u32) {
        let l = self.light();
        let Some(list) = l.members.get(&set) else { return };
        if list.iter().any(|&i| l.frames[i].status == CullStatus::Keep) {
            return;
        }
        if let Some(p) = sharpest(self.dec, list) {
            self.set_status(p, CullStatus::Keep);
            self.set_best(p, true);
        }
    }

    /// R3: a frame left alone by an edit, rejected, becomes a keeper ("nothing is left for it to duplicate").
    fn rescue_lone(&mut self, former: &[usize]) {
        let l = self.light();
        for &i in former {
            if l.frames[i].group.is_none() && l.frames[i].status == CullStatus::Reject {
                self.set_status(i, CullStatus::Keep);
            }
        }
    }

    /// Takes the best mark off every frame of `list` but `keep`.
    fn clear_other_bests(&mut self, list: &[usize], keep: usize) {
        for &j in list {
            if j != keep && (self.l0.frames[j].best || self.made_best(j)) {
                self.set_best(j, false);
            }
        }
    }

    fn run(&mut self, edit: &CullEdit) -> Result<Label, String> {
        match edit {
            CullEdit::SetStatus { decision_ids, status } => {
                let targets: Vec<usize> = self
                    .resolve_ids(decision_ids)?
                    .into_iter()
                    .filter(|&i| self.l0.frames[i].status != *status && !(*status == CullStatus::Keep && self.l0.frames[i].best))
                    .collect();
                for &i in &targets {
                    self.set_status(i, *status);
                }
                Ok(self.who(&targets, if *status == CullStatus::Keep { "keep" } else { "reject" }))
            }
            CullEdit::Flip { decision_ids } => {
                let targets = self.resolve_ids(decision_ids)?;
                for &i in &targets {
                    let now = if self.l0.frames[i].status == CullStatus::Reject { CullStatus::Keep } else { CullStatus::Reject };
                    self.set_status(i, now);
                }
                Ok(self.who(&targets, "flip"))
            }
            CullEdit::MakeBest { decision_id } => {
                let i = *self.by_id.get(decision_id).ok_or("no such decision")?;
                let Some(set) = self.l0.frames[i].group else {
                    // a single has no best to be: making it best means keeping it
                    if self.l0.frames[i].status == CullStatus::Reject {
                        self.set_status(i, CullStatus::Keep);
                    }
                    return Ok(self.who(&[i], "keep"));
                };
                if !self.l0.frames[i].best {
                    let list = self.l0.members[&set].clone();
                    self.clear_other_bests(&list, i);
                    self.set_best(i, true);
                    if self.l0.frames[i].status == CullStatus::Reject {
                        self.set_status(i, CullStatus::Keep);
                    }
                }
                Ok(label("cull.history.best", &[("name", self.name(i))]))
            }
            CullEdit::Move { decision_ids, target } => self.run_move(decision_ids, *target),
            CullEdit::Merge { a, b, best_decision_id } => self.run_merge(&[*a, *b], *best_decision_id),
            CullEdit::MergeMany { sets, best_decision_id } => self.run_merge(sets, *best_decision_id),
            CullEdit::Split { set, at_decision_id } => self.run_split(*set, *at_decision_id),
            CullEdit::Review { sets, reviewed } => {
                let mut changed = Vec::new();
                for &s in sets {
                    if !self.l0.sets.contains_key(&s) {
                        return Err("no such set".into());
                    }
                    let now = self.now;
                    let rec = self.d.sets.entry(s).or_insert_with(|| SetRec::new(SetOrigin::Auto));
                    if rec.reviewed_at.is_some() != *reviewed {
                        rec.reviewed_at = reviewed.then_some(now);
                        rec.learning_token = self.learning_capture.filter(|_| *reviewed).map(|capture| format!("{capture}:{s}"));
                        changed.push(s);
                    }
                }
                Ok(match (changed.len(), *reviewed) {
                    (1, true) => label("cull.history.reviewed", &[("set", self.num(changed[0]))]),
                    (1, false) => label("cull.history.unreviewed", &[("set", self.num(changed[0]))]),
                    (n, _) => label("cull.history.reviewedMany", &[("n", n.to_string())]),
                })
            }
            CullEdit::Limits { set, min, max } => {
                self.apply_limits(*set, *min, *max)?;
                let any = |v: &Option<u32>| v.map_or_else(|| "any".to_string(), |n| n.to_string());
                Ok(label("cull.history.limits", &[("set", self.num(*set)), ("min", any(min)), ("max", any(max))]))
            }
            // the rules dialog before a pass: the same limits for every set, one history entry
            CullEdit::LimitsAll { min, max } => {
                if min == &Some(0) || max == &Some(0) {
                    return Err("limits must be 1 or more".into());
                }
                if let (Some(lo), Some(hi)) = (min, max) {
                    if lo > hi {
                        return Err("at least is more than at most".into());
                    }
                }
                let sets: Vec<u32> = self.l0.sets.keys().copied().collect();
                for set in sets {
                    self.apply_limits(set, *min, *max)?;
                }
                let any = |v: &Option<u32>| v.map_or_else(|| "any".to_string(), |n| n.to_string());
                Ok(label("cull.history.limitsAll", &[("min", any(min)), ("max", any(max))]))
            }
            CullEdit::KeepAll { set } => {
                for i in self.set_members(*set)? {
                    if self.l0.frames[i].status == CullStatus::Reject {
                        self.set_status(i, CullStatus::Keep);
                    }
                }
                Ok(label("cull.history.keepAll", &[("set", self.num(*set))]))
            }
            CullEdit::BestOnly { set } => {
                for i in self.set_members(*set)? {
                    if self.l0.frames[i].status == CullStatus::Keep && !self.l0.frames[i].best {
                        self.set_status(i, CullStatus::Reject);
                    }
                }
                Ok(label("cull.history.bestOnly", &[("set", self.num(*set))]))
            }
            CullEdit::Revert { decision_ids } => {
                let targets = self.resolve_ids(decision_ids)?;
                for &i in &targets {
                    let id = self.dec[i].id;
                    self.d.manual.remove(&id);
                }
                Ok(self.who(&targets, "revert"))
            }
        }
    }

    /// Stores a set's limits and applies them once: above `max` the least sharp keepers become rejects, below `min` the
    /// sharpest rejects come back; the best always counts.
    fn apply_limits(&mut self, set: u32, min: Option<u32>, max: Option<u32>) -> Result<(), String> {
        let (set, min, max) = (&set, &min, &max);
        let list = self.set_members(*set)?;
        if min == &Some(0) || max == &Some(0) {
            return Err("limits must be 1 or more".into());
        }
        if let (Some(lo), Some(hi)) = (min, max) {
            if lo > hi {
                return Err("at least is more than at most".into());
            }
        }
        let rec = self.d.sets.entry(*set).or_insert_with(|| SetRec::new(SetOrigin::Auto));
        rec.min = *min;
        rec.max = *max;
        let best = self.l0.best_of.get(set).copied();
        // the best first, then the keepers by merit: the tail is dropped first
        let mut kept: Vec<usize> = list.iter().copied().filter(|&i| self.l0.frames[i].status == CullStatus::Keep && Some(i) != best).collect();
        kept.sort_by(|&x, &y| {
            self.dec[y].merit.partial_cmp(&self.dec[x].merit).unwrap_or(std::cmp::Ordering::Equal).then(frame_key(self.dec[x]).cmp(&frame_key(self.dec[y])))
        });
        if let Some(b) = best {
            kept.insert(0, b);
        }
        let before = kept.len();
        if let Some(hi) = max {
            while kept.len() > *hi as usize && kept.len() > 1 {
                let Some(worst) = kept.pop() else { break };
                self.set_status(worst, CullStatus::Reject);
            }
        }
        if let Some(lo) = min {
            while kept.len() < *lo as usize {
                let rejects: Vec<usize> = list.iter().copied().filter(|&i| self.l0.frames[i].status == CullStatus::Reject && !kept.contains(&i)).collect();
                let Some(pick) = sharpest(self.dec, &rejects) else { break };
                self.set_status(pick, CullStatus::Keep);
                kept.push(pick);
            }
        }
        if kept.len() != before {
            let args = [("set", self.num(*set)), ("kept", kept.len().to_string()), ("total", list.len().to_string())];
            self.notes.push(label("cull.note.limits", &args));
        }
        Ok(())
    }

    fn run_move(&mut self, ids: &[i64], target: MoveTarget) -> Result<Label, String> {
        let all = self.resolve_ids(ids)?;
        let dest: Option<u32> = match target {
            MoveTarget::Set { set } => {
                if !self.l0.sets.contains_key(&set) {
                    return Err("no such set".into());
                }
                Some(set)
            }
            MoveTarget::Single | MoveTarget::NewSet => None,
        };
        let new_set = matches!(target, MoveTarget::NewSet) && all.len() >= 2;
        if matches!(target, MoveTarget::NewSet) && !new_set && !all.is_empty() {
            // one frame cannot make a set: it becomes a single
            self.notes.push(label("cull.note.oneFrame", &[]));
        }
        // frames already where they are going stay put
        let targets: Vec<usize> = all.iter().copied().filter(|&i| new_set || self.l0.frames[i].group != dest).collect();
        let (placed, kind) = if new_set {
            let n = self.d.next_set;
            self.d.next_set += 1;
            self.d.sets.insert(n, SetRec::new(SetOrigin::New));
            (Placement::set(n, false), "newSet")
        } else if let Some(s) = dest {
            (Placement::set(s, false), "move")
        } else {
            (Placement::single(), "remove")
        };
        let sources: BTreeSet<u32> = targets.iter().filter_map(|&i| self.l0.frames[i].group).collect();
        for &i in &targets {
            self.place(i, placed);
            // a moved best arrives as a keeper
            if self.l0.frames[i].best {
                self.set_best(i, false);
            }
        }
        if let Some(g) = placed.group() {
            self.force_keeper(g);
        }
        // R3: frames the move left alone
        let l = self.light();
        let left: Vec<usize> = sources.iter().flat_map(|s| self.l0.members[s].iter().copied()).filter(|i| !targets.contains(i) && l.frames[*i].group.is_none()).collect();
        self.rescue_lone(&left);
        let mut text = self.who(&targets, kind);
        if let Some(s) = dest {
            text.args.insert("set".into(), self.num(s));
        }
        Ok(text)
    }

    fn run_merge(&mut self, sets: &[u32], best: Option<i64>) -> Result<Label, String> {
        let distinct: BTreeSet<u32> = sets.iter().copied().collect();
        if distinct.len() < 2 || distinct.len() != sets.len() || !distinct.iter().all(|s| self.l0.sets.contains_key(s)) {
            return Err("two different sets are needed".into());
        }
        let all: Vec<usize> = sets.iter().flat_map(|s| self.l0.members[s].iter().copied()).collect();
        let text = match sets {
            [a, b] => label("cull.history.merge", &[("a", self.num(*a)), ("b", self.num(*b))]),
            _ => label("cull.history.mergeMany", &[("n", sets.len().to_string())]),
        };
        let x = match best {
            Some(id) => {
                let x = *self.by_id.get(&id).ok_or("no such decision")?;
                if !all.contains(&x) {
                    return Err("no such decision".into());
                }
                Some(x)
            }
            None => None,
        };
        // the set that starts earliest survives
        let start = |s: &u32| (frame_key(self.dec[self.l0.members[s][0]]), *s);
        let keep = distinct.iter().copied().min_by(|a, b| start(a).cmp(&start(b))).ok_or("two different sets are needed")?;
        let mut rec = self.d.sets.get(&keep).cloned().unwrap_or_else(|| SetRec::new(SetOrigin::Auto));
        rec.origin = SetOrigin::Merged;
        rec.reviewed_at = None;
        rec.learning_token = None;
        for gone in distinct.into_iter().filter(|s| *s != keep) {
            rec.absorbed.push(gone);
            rec.absorbed.extend(self.d.sets.remove(&gone).map(|l| l.absorbed).unwrap_or_default());
        }
        rec.absorbed.sort_unstable();
        rec.absorbed.dedup();
        self.d.sets.insert(keep, rec);
        if let Some(x) = x {
            self.clear_other_bests(&all, x);
            self.set_status(x, CullStatus::Keep);
            self.set_best(x, true);
        }
        let n = all.len();
        self.notes.push(label(&format!("cull.note.merged_{}", if n == 1 { "one" } else { "other" }), &[("n", n.to_string())]));
        Ok(text)
    }

    fn run_split(&mut self, set: u32, at: i64) -> Result<Label, String> {
        let list = self.set_members(set)?;
        let pos = self.by_id.get(&at).and_then(|i| list.iter().position(|m| m == i)).filter(|&p| p >= 1);
        let Some(pos) = pos else { return Err("nothing to split before that frame".into()) };
        let text = label("cull.history.split", &[("set", self.num(set)), ("name", self.name(list[pos]))]);
        let n = self.d.next_set;
        self.d.next_set += 1;
        for &i in &list[pos..] {
            // a frame the user moved here by hand stays a frame-level move
            let by_set = self.d.manual.get(&self.dec[i].id).and_then(|m| m.placement).is_none_or(|p| p.by_set);
            self.place(i, Placement::set(n, by_set));
        }
        self.d.sets.insert(n, SetRec::new(SetOrigin::Split));
        let rec = self.d.sets.entry(set).or_insert_with(|| SetRec::new(SetOrigin::Auto));
        rec.origin = SetOrigin::Split;
        rec.reviewed_at = None;
        rec.learning_token = None;
        self.force_keeper(set);
        self.force_keeper(n);
        self.rescue_lone(&list);
        Ok(text)
    }
}

/// Applies `edit` to `review` over the proposal `dec`, recording one history entry. `Ok(None)`:
/// nothing changed and nothing was recorded.
#[cfg(test)]
pub fn apply_edit(dec: &[&CullDecision], review: &mut ReviewFile, edit: &CullEdit, now: i64) -> Result<Option<Applied>, String> {
    apply_edit_with_learning(dec, review, edit, now, None)
}

pub(crate) fn apply_edit_with_learning(dec: &[&CullDecision], review: &mut ReviewFile, edit: &CullEdit, now: i64, learning_capture: Option<&str>) -> Result<Option<Applied>, String> {
    let by_id: HashMap<i64, usize> = dec.iter().enumerate().map(|(i, d)| (d.id, i)).collect();
    let l0 = resolve(dec, &review.manual, &review.sets);
    let nums0 = l0.numbers(dec);
    let mut ctx = Ctx { learning_capture, dec, by_id, l0, nums0, d: Draft { manual: review.manual.clone(), sets: review.sets.clone(), next_set: review.next_set }, notes: Vec::new(), now };
    let text = ctx.run(edit)?;
    let l1 = ctx.light();
    // R10: a set whose members or best changed is no longer reviewed, unless this is the Review edit
    if !matches!(edit, CullEdit::Review { .. }) {
        let ids: BTreeSet<u32> = ctx.l0.members.keys().chain(l1.members.keys()).copied().collect();
        for s in ids {
            if ctx.l0.members.get(&s) != l1.members.get(&s) || ctx.l0.best_of.get(&s) != l1.best_of.get(&s) {
                if let Some(rec) = ctx.d.sets.get_mut(&s) {
                    rec.reviewed_at = None;
                    rec.learning_token = None;
                }
            }
        }
    }
    // a record with nothing to say, or of a set that is gone and absorbed none, is not kept
    let live: BTreeSet<u32> = l1.members.keys().copied().collect();
    ctx.d.sets.retain(|s, r| !r.is_default() && (live.contains(s) || !r.absorbed.is_empty()));
    let l1 = ctx.light();
    notes_for(&mut ctx, &l1, edit);
    let Ctx { d, notes, .. } = ctx;
    let recorded = review.commit(text, d.manual, d.sets, d.next_set, now);
    Ok(recorded.then_some(Applied { notes }))
}

/// The remarks of an edit, from the state before and after.
fn notes_for(ctx: &mut Ctx, l1: &Light, edit: &CullEdit) {
    let quiet = matches!(edit, CullEdit::MakeBest { .. } | CullEdit::Merge { .. } | CullEdit::MergeMany { .. } | CullEdit::Split { .. });
    let targets: BTreeSet<i64> = match edit {
        CullEdit::SetStatus { decision_ids, .. } | CullEdit::Flip { decision_ids } | CullEdit::Move { decision_ids, .. } | CullEdit::Revert { decision_ids } => decision_ids.iter().copied().collect(),
        _ => BTreeSet::new(),
    };
    let mut out: Vec<Label> = Vec::new();
    if let CullEdit::MakeBest { decision_id } = edit {
        let old = ctx.by_id.get(decision_id).and_then(|&i| ctx.l0.frames[i].group.map(|g| (i, g))).and_then(|(i, g)| ctx.l0.best_of.get(&g).map(|&b| (i, b)));
        if let Some((i, b)) = old {
            if b != i {
                out.push(label("cull.note.oldBest", &[("name", ctx.name(b))]));
            }
        }
    }
    let nums1 = l1.numbers(ctx.dec);
    for (s, &b0) in &ctx.l0.best_of {
        if quiet || !l1.members.contains_key(s) {
            continue;
        }
        let set = ctx.nums0.get(s).or_else(|| nums1.get(s)).map_or_else(|| s.to_string(), |n| n.to_string());
        match l1.best_of.get(s).copied() {
            Some(b) if b != b0 => out.push(label("cull.note.newBest", &[("name", ctx.name(b)), ("set", set)])),
            None => out.push(label("cull.note.noBest", &[("set", set)])),
            _ => {}
        }
    }
    if !matches!(edit, CullEdit::Merge { .. } | CullEdit::MergeMany { .. }) {
        for (i, f) in ctx.l0.frames.iter().enumerate() {
            if f.group.is_some() && l1.frames[i].group.is_none() && !targets.contains(&ctx.dec[i].id) {
                out.push(label("cull.note.single", &[("name", ctx.name(i))]));
            }
        }
    }
    ctx.notes.extend(out);
}

#[path = "cull_review_carry.rs"]
mod carry_over;
pub use carry_over::{carry, CarryReport};

#[cfg(test)]
#[path = "cull_review_tests.rs"]
mod tests;
