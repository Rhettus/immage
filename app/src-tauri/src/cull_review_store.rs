// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The review half of the cull store: edits, undo, redo, jump, history and
//! carrying edits over to a new plan. A child module of cull_store.rs so it
//! can reach the store's private slots. Every change recomputes the session's
//! effective state under the folder's one lock and writes the review file
//! beside the session file (debounced like Apply's records).
use super::*;
use crate::cull_review::{apply_edit, carry, CarryReport, CullEditResult, CullHistory, CullSet, Label};

/// Keeps a session marked busy (an Apply or Undo is writing it) until dropped.
pub struct Busy {
    shared: Arc<Mutex<Shared>>,
    session: i64,
}

impl Drop for Busy {
    fn drop(&mut self) {
        self.shared.lock().unwrap_or_else(|e| e.into_inner()).applying.remove(&self.session);
    }
}

impl Shared {
    /// Runs `change` on a session's review, then reports what differs in the effective plan.
    /// The review file's write, when due, is queued and returned for the caller to wait on outside the lock.
    fn change(&mut self, session: i64, change: impl FnOnce(&mut ReviewFile, &[&CullDecision]) -> Result<Vec<Label>, String>) -> Result<(CullEditResult, Option<Pending>), String> {
        if self.applying.contains(&session) {
            return Err("cull.error.sessionBusy".into());
        }
        let slot = self.slot(session)?;
        let before_light = std::mem::replace(&mut slot.light, resolve(&[], &Default::default(), &Default::default()));
        let notes = {
            let proposal: Vec<&CullDecision> = slot.file.decisions.iter().map(|r| &r.decision).collect();
            match change(&mut slot.review, &proposal) {
                Ok(n) => n,
                Err(e) => {
                    slot.light = before_light;
                    return Err(e);
                }
            }
        };
        slot.rebuild();
        let after = &slot.light;
        let path_of = |l: &Light, i: usize| l.frames[i].group.and_then(|g| l.best_of.get(&g)).copied();
        let changed: Vec<usize> = (0..after.frames.len()).filter(|&i| after.frames[i] != before_light.frames[i] || path_of(after, i) != path_of(&before_light, i)).collect();
        let proposal: Vec<&CullDecision> = slot.file.decisions.iter().map(|r| &r.decision).collect();
        let decisions: Vec<CullDecision> = changed.iter().map(|&i| after.decision(&proposal, &slot.review.manual, i)).collect();
        let sets: Vec<CullSet> = after.sets.values().filter(|s| before_light.sets.get(&s.id) != Some(*s)).cloned().collect();
        let removed_sets: Vec<u32> = before_light.sets.keys().copied().filter(|id| !after.sets.contains_key(id)).collect();
        let history = slot.review.history();
        slot.review_dirty = true;
        slot.file.session.updated_at = now();
        let result_session = slot.file.session.clone();
        let pending = if slot.review_flushed.elapsed() >= FLUSH_EVERY { self.save_review(session)? } else { None };
        Ok((CullEditResult { decisions, sets, removed_sets, notes, history, session: result_session, changes: Vec::new() }, pending))
    }
}

impl Store {
    /// Applies one edit of the user's review. An edit that changes nothing returns an empty result
    /// and records no history.
    pub fn edit(&mut self, session: i64, edit: &CullEdit) -> Result<CullEditResult, String> {
        let at = now();
        let changed = self.lock().change(session, |review, proposal| Ok(apply_edit(proposal, review, edit, at)?.map(|a| a.notes).unwrap_or_default()));
        self.written(changed)
    }

    /// A review change's result once its file write (if one was due) is done, outside the lock.
    fn written(&self, changed: Result<(CullEditResult, Option<Pending>), String>) -> Result<CullEditResult, String> {
        let (result, pending) = changed?;
        self.finish(pending)?;
        Ok(result)
    }

    /// Takes the newest review edit back (an empty result when there is none).
    pub fn undo_edit(&mut self, session: i64) -> Result<CullEditResult, String> {
        let changed = self.lock().change(session, |review, _| {
            review.undo();
            Ok(Vec::new())
        });
        self.written(changed)
    }

    pub fn redo_edit(&mut self, session: i64) -> Result<CullEditResult, String> {
        let changed = self.lock().change(session, |review, _| {
            review.redo();
            Ok(Vec::new())
        });
        self.written(changed)
    }

    /// Undoes or redoes to `cursor` entries in force (a click in the History list).
    pub fn jump_edit(&mut self, session: i64, cursor: u32) -> Result<CullEditResult, String> {
        let changed = self.lock().change(session, |review, _| {
            review.jump(cursor)?;
            Ok(Vec::new())
        });
        self.written(changed)
    }

    pub fn history(&self, session: i64) -> Result<CullHistory, String> {
        Ok(self.lock().slot(session)?.review.history())
    }

    /// The sets of the effective plan.
    pub fn sets(&self, session: i64) -> Result<Vec<CullSet>, String> {
        Ok(self.lock().slot(session)?.light.sets.values().cloned().collect())
    }

    /// How many review edits are in force: what an Apply includes "by you".
    pub fn edit_count(&self, session: i64) -> u32 {
        self.lock().sessions.get(&session).map_or(0, |s| s.review.cursor)
    }

    /// Marks `session` busy while an Apply or Undo writes it; its review cannot be edited meanwhile.
    #[cfg(test)]
    pub fn busy(&self, session: i64) -> Busy {
        self.lock().applying.insert(session);
        Busy { shared: self.shared.clone(), session }
    }

    /// Like `busy`, but refused when an Apply or Undo of `session` is already running.
    pub fn try_busy(&self, session: i64) -> Result<Busy, String> {
        if !self.lock().applying.insert(session) {
            return Err("cull.error.busy".into());
        }
        Ok(Busy { shared: self.shared.clone(), session })
    }

    /// Writes every changed session and review file now, past the usual flush interval: an Apply or
    /// Undo calls it so a crash cannot leave library flags without the records that undo them.
    pub fn flush(&self) -> Result<(), String> {
        let pending = self.lock().flush_dirty();
        self.finish(pending)
    }

    /// Whether an Apply or Undo is writing `session`.
    #[cfg(test)]
    pub fn is_busy(&self, session: i64) -> bool {
        self.lock().applying.contains(&session)
    }

    /// Brings the user's edits of an earlier plan over to a new one (a re-run of the same scope);
    /// see `cull_review::carry`. The new session must have no edits yet; the old one is untouched.
    pub fn carry_edits(&mut self, from: i64, to: i64) -> Result<CarryReport, String> {
        if from == to {
            return Err("a cull cannot carry edits to itself".into());
        }
        let mut shared = self.lock();
        if shared.applying.contains(&to) {
            return Err("cull.error.sessionBusy".into());
        }
        // the earlier session may already have been superseded by the new one: it waits in `retired`
        let (old_eff, old_review) = {
            let slot = match shared.sessions.contains_key(&from) {
                true => shared.sessions.get_mut(&from),
                false => shared.retired.get_mut(&from),
            }
            .ok_or("no such cull session")?;
            (slot.decisions().clone(), slot.review.clone())
        };
        let slot = shared.slot(to)?;
        if !slot.review.log.is_empty() {
            return Err("the new cull already has changes by you".into());
        }
        let proposal: Vec<&CullDecision> = slot.file.decisions.iter().map(|r| &r.decision).collect();
        let (review, report) = carry(&old_eff, &old_review, &proposal, to, now());
        slot.review = review;
        slot.rebuild();
        slot.review_dirty = true;
        let pending = shared.save_review(to)?;
        drop(shared);
        self.finish(pending)?;
        Ok(report)
    }
}
