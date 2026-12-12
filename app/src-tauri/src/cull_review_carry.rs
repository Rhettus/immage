// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Carrying the user's edits from one cull to a re-run of it (section 9.9 of the
//! build specification). A child module of cull_review.rs.
//!
//! Photos are matched by identity (path and version) and only when the file is
//! the one analyzed in both runs (size and modification time), so an edit never
//! lands on a different picture. The whole carry is one history entry: one Undo
//! takes all of it back.
use super::*;

/// What a carry did, in items: one per edited photo, per set the user made and
/// per reviewed flag or limit on an automatic set.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub struct CarryReport {
    pub carried: u32,
    pub dropped: u32,
}

/// `old` is the earlier session's effective decisions and `old_review` its review; `new` is the
/// new session's proposal. Returns the new session's review (one history entry, none when
/// nothing carried) and the counts.
pub fn carry(old: &[CullDecision], old_review: &ReviewFile, new: &[&CullDecision], new_session: i64, now: i64) -> (ReviewFile, CarryReport) {
    let planner_groups = new.iter().filter_map(|d| d.group).max().unwrap_or(0);
    let mut review = ReviewFile::new(new_session, new.len() as i64, planner_groups);
    let idx: HashMap<(&str, i64), usize> = new.iter().enumerate().map(|(i, d)| ((d.path.as_str(), d.version), i)).collect();
    // the new frame of an old decision, when the same file is in both runs
    let twin = |d: &CullDecision| -> Option<usize> {
        let i = *idx.get(&(d.path.as_str(), d.version))?;
        (new[i].file_size == d.file_size && new[i].file_modified_ms == d.file_modified_ms).then_some(i)
    };
    let old_by_id: HashMap<i64, &CullDecision> = old.iter().map(|d| (d.id, d)).collect();
    let old_members = |set: u32| -> Vec<&CullDecision> { old.iter().filter(|d| d.group == Some(set)).collect() };

    let mut manual: BTreeMap<i64, Manual> = BTreeMap::new();
    let mut sets: BTreeMap<u32, SetRec> = BTreeMap::new();
    let mut next_set = review.next_set;
    let (mut carried, mut dropped) = (0u32, 0u32);
    let mut map_set: BTreeMap<u32, u32> = BTreeMap::new();
    let edit = |manual: &mut BTreeMap<i64, Manual>, id: i64, f: &dyn Fn(&mut Manual)| {
        let m = manual.entry(id).or_default();
        f(m);
        if m.is_empty() {
            manual.remove(&id);
        }
    };

    // step 2: the sets the user made, with at least two of their photos still here
    for (old_id, rec) in old_review.sets.iter().filter(|(_, r)| r.origin != SetOrigin::Auto) {
        let present: Vec<usize> = old_members(*old_id).into_iter().filter_map(&twin).collect();
        if present.len() < 2 {
            dropped += 1;
            continue;
        }
        let n = next_set;
        next_set += 1;
        let mut made = SetRec::new(SetOrigin::New);
        made.min = rec.min;
        made.max = rec.max;
        sets.insert(n, made);
        map_set.insert(*old_id, n);
        for i in present {
            edit(&mut manual, new[i].id, &|m| m.placement = Some(Placement::set(n, true)));
        }
        carried += 1;
    }

    // steps 1 and 3: the calls on single photos
    for (id, m) in &old_review.manual {
        let by_set_only = m.status.is_none() && m.best.is_none() && m.placement.is_some_and(|p| p.by_set);
        if by_set_only {
            // belongs to a set the user made; counted with that set
            continue;
        }
        let Some(&d) = old_by_id.get(id) else { dropped += 1; continue };
        let Some(i) = twin(d) else {
            dropped += 1;
            continue;
        };
        let np = new[i];
        let mut used = false;
        if let Some(status) = m.status {
            edit(&mut manual, np.id, &|x| x.status = (status != np.proposed).then_some(status));
            used = true;
        }
        let mut placed_in_set = np.group.is_some() || manual.get(&np.id).and_then(|x| x.placement).is_some_and(|p| p.kind == PlaceKind::Set);
        if let Some(p) = m.placement.filter(|p| !p.by_set) {
            if p.kind == PlaceKind::Single {
                edit(&mut manual, np.id, &|x| x.placement = (np.group.is_some()).then(Placement::single));
                placed_in_set = false;
                used = true;
            } else if let Some(og) = d.group {
                let target = map_set.get(&og).copied().or_else(|| {
                    // the new plan's group that holds at least half of the old set's photos
                    let present: Vec<usize> = old_members(og).into_iter().filter_map(&twin).collect();
                    let mut votes: BTreeMap<u32, usize> = BTreeMap::new();
                    for j in &present {
                        if let Some(g) = new[*j].group {
                            *votes.entry(g).or_default() += 1;
                        }
                    }
                    let top = votes.values().copied().max()?;
                    let winners: Vec<u32> = votes.iter().filter(|(_, n)| **n == top).map(|(g, _)| *g).collect();
                    (winners.len() == 1 && top * 2 >= present.len()).then(|| winners[0])
                });
                if let Some(t) = target {
                    edit(&mut manual, np.id, &|x| x.placement = Some(Placement::set(t, false)));
                    placed_in_set = true;
                    used = true;
                }
            }
        }
        // a best mark only means something inside a set
        if let (Some(best), true) = (m.best, placed_in_set) {
            edit(&mut manual, np.id, &|x| x.best = (best != np.best).then_some(best));
            used = true;
        }
        if used {
            carried += 1;
        } else {
            dropped += 1;
        }
    }

    // step 4: a flag on a whole set carries only when the set holds exactly the same photos
    let l = resolve(new, &manual, &sets);
    let new_sets: Vec<(u32, BTreeSet<usize>)> = l.members.iter().map(|(s, m)| (*s, m.iter().copied().collect())).collect();
    for (old_id, rec) in old_review.sets.iter() {
        let auto = rec.origin == SetOrigin::Auto;
        if rec.reviewed_at.is_none() && !(auto && (rec.min.is_some() || rec.max.is_some())) {
            continue;
        }
        let members = old_members(*old_id);
        let all: Option<BTreeSet<usize>> = members.iter().map(|d| twin(d)).collect();
        let target = all.and_then(|a| new_sets.iter().find(|(_, m)| *m == a).map(|(s, _)| *s));
        match target {
            Some(t) => {
                let r = sets.entry(t).or_insert_with(|| SetRec::new(SetOrigin::Auto));
                r.reviewed_at = rec.reviewed_at;
                if auto {
                    r.min = rec.min;
                    r.max = rec.max;
                }
                if auto {
                    carried += 1;
                }
            }
            None if auto => dropped += 1,
            None => {}
        }
    }
    sets.retain(|_, r| !r.is_default());
    let text = label("cull.history.carried", &[("n", carried.to_string())]);
    review.commit(text, manual, sets, next_set, now);
    (review, CarryReport { carried, dropped })
}
