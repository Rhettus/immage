// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The review half of the cull store: edits, undo, redo, jump, history and
//! carrying edits over to a new plan. A child module of cull_store.rs so it
//! can reach the store's private slots. Every change recomputes the session's
//! effective state under the folder's one lock and writes the review file
//! beside the session file (debounced like Apply's records).
use super::*;
use crate::cull_learn_log::{self, Delta};
use crate::cull_review::{apply_edit_with_learning, carry, CarryReport, CullEditResult, CullHistory, CullSet, Label};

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
    fn change(&mut self, session: i64, held: Option<i64>, generation: Option<i64>, change: impl FnOnce(&mut ReviewFile, &[&CullDecision]) -> Result<Vec<Label>, String>) -> Result<(CullEditResult, Option<Pending>), String> {
        if self.applying.contains(&session) && held != Some(session) {
            return Err("cull.error.sessionBusy".into());
        }
        let slot = self.slot(session)?;
        let before_tokens: BTreeMap<_, _> = slot.review.sets.iter()
            .filter_map(|(&id, rec)| rec.learning_token.clone().map(|token| (id, token))).collect();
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
        let mut learning = Vec::new();
        for (id, token) in &before_tokens {
            let current = slot.review.sets.get(id).and_then(|r| r.learning_token.as_ref());
            if current != Some(token) {
                learning.push(Delta::Activate { token: token.clone(), active: false });
            }
        }
        for (&id, rec) in &slot.review.sets {
            let Some(token) = &rec.learning_token else { continue };
            if before_tokens.get(&id) == Some(token) {
                continue;
            }
            if let Some(generation) = generation {
                if let Some(example) = cull_learn_log::example_of(&slot.file.session, &proposal, after, id, rec.reviewed_at.unwrap_or_default()) {
                    learning.push(Delta::Capture { token: token.clone(), generation, example });
                }
            } else {
                learning.push(Delta::Activate { token: token.clone(), active: true });
            }
        }
        let history = slot.review.history();
        slot.review_dirty = true;
        slot.file.session.updated_at = now();
        let result_session = slot.file.session.clone();
        let pending = if learning.is_empty() {
            if slot.review_flushed.elapsed() >= FLUSH_EVERY { self.save_review(session)? } else { None }
        } else {
            self.save_review_with_learning(session, learning)?
        };
        Ok((CullEditResult { decisions, sets, removed_sets, notes, history, session: result_session, changes: Vec::new() }, pending))
    }
}

impl Store {
    /// Applies one edit of the user's review. An edit that changes nothing returns an empty result
    /// and records no history.
    pub fn edit(&mut self, session: i64, edit: &CullEdit) -> Result<CullEditResult, String> {
        self.edit_learning(session, edit, None)
    }

    pub fn edit_learning(&mut self, session: i64, edit: &CullEdit, generation: Option<i64>) -> Result<CullEditResult, String> {
        let at = now();
        let capture = generation.map(|_| uuid::Uuid::new_v4().to_string());
        let changed = self.lock().change(session, self.held, generation, |review, proposal| {
            Ok(apply_edit_with_learning(proposal, review, edit, at, capture.as_deref())?.map(|a| a.notes).unwrap_or_default())
        });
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
        let changed = self.lock().change(session, self.held, None, |review, _| {
            review.undo();
            Ok(Vec::new())
        });
        self.written(changed)
    }

    pub fn redo_edit(&mut self, session: i64) -> Result<CullEditResult, String> {
        let changed = self.lock().change(session, self.held, None, |review, _| {
            review.redo();
            Ok(Vec::new())
        });
        self.written(changed)
    }

    /// Undoes or redoes to `cursor` entries in force (a click in the History list).
    pub fn jump_edit(&mut self, session: i64, cursor: u32) -> Result<CullEditResult, String> {
        let changed = self.lock().change(session, self.held, None, |review, _| {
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

    /// Runs `work`, an edit of an applied session and the library writes that follow it, with the
    /// session busy: an Apply or Undo is refused until the library is as the edit left it.
    pub fn while_busy<T>(&mut self, session: i64, work: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        let _busy = self.try_busy(session).map_err(|_| "cull.error.sessionBusy".to_string())?;
        self.held = Some(session);
        let result = work(self);
        self.held = None;
        result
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

#[cfg(test)]
mod learning_tests {
    use super::*;

    fn items() -> Vec<Item> {
        (1..=2).flat_map(|group| {
            (0..2).map(move |index| {
                let path = format!("/trip/set{group}-{index}.jpg");
                let best = index == 0;
                Item {
                    target: CullTarget { path: path.clone(), version: 0 },
                    backing: Vec::new(), size: 1, modified_ms: 1, captured: None,
                    planned: Planned {
                        path, group: Some(group), best_path: Some(format!("/trip/set{group}-0.jpg")),
                        proposed: if best { CullStatus::Keep } else { CullStatus::Reject },
                        reason: if best { CullReason::BestInGroup } else { CullReason::DuplicateOf },
                        highlight: false, merit: if best { 0.8 } else { 0.5 },
                        learning: Some(LearningCandidate { baseline_best: best, eligible: true, group_size: 2, tie_order: index }),
                        set_score: None, learned_ranked: false, factors: Vec::new(), soft_spot: None,
                        reading: Default::default(), captured: None,
                    },
                }
            })
        }).collect()
    }

    #[test]
    fn learning_follows_eligible_review_history_and_forget() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Store::open(dir.path()).unwrap();
        let id = store.create_session("Trip", &CullSettings::default(), items(), vec![]).unwrap().0.id;
        let review = |set| CullEdit::Review { sets: vec![set], reviewed: true };

        store.edit(id, &review(1)).unwrap();
        let generation = cull_learn_log::generation(dir.path()).unwrap();
        store.edit_learning(id, &review(1), Some(generation)).unwrap();
        store.edit_learning(id, &review(2), Some(generation)).unwrap();
        assert_eq!(store.learning_examples().unwrap().len(), 1);

        store.jump_edit(id, 0).unwrap();
        assert!(store.learning_examples().unwrap().is_empty());
        store.jump_edit(id, 2).unwrap();
        assert_eq!(store.learning_examples().unwrap().len(), 1);
        store.undo_edit(id).unwrap();
        assert!(store.learning_examples().unwrap().is_empty());
        store.redo_edit(id).unwrap();
        assert_eq!(store.learning_examples().unwrap().len(), 1);

        let next_best = store.decisions(id).unwrap().into_iter().find(|d| d.path.ends_with("set2-1.jpg")).unwrap();
        store.edit(id, &CullEdit::MakeBest { decision_id: next_best.id }).unwrap();
        assert!(store.learning_examples().unwrap().is_empty());
        store.undo_edit(id).unwrap();
        assert_eq!(store.learning_examples().unwrap().len(), 1);

        store.undo_edit(id).unwrap();
        assert_eq!(store.forget_learning().unwrap(), 0, "Forget also clears inactive captures");
        store.redo_edit(id).unwrap();
        store.edit(id, &CullEdit::Review { sets: vec![1], reviewed: false }).unwrap();
        assert!(store.learning_examples().unwrap().is_empty());

        let generation = cull_learn_log::generation(dir.path()).unwrap();
        store.edit_learning(id, &review(1), Some(generation)).unwrap();
        assert_eq!(store.learning_examples().unwrap().len(), 1);
    }
}
