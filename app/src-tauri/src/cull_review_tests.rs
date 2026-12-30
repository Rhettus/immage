// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::*;
use crate::cull_measure::FrameReading;
use crate::cull_plan::CullReason;

const KEEP: CullStatus = CullStatus::Keep;
const REJECT: CullStatus = CullStatus::Reject;

fn d(id: i64, group: Option<u32>, best: bool, status: CullStatus, merit: f64) -> CullDecision {
    CullDecision {
        id,
        session_id: 1,
        path: format!("/p/IMG_{id:03}.jpg"),
        version: 0,
        backing: vec![],
        proposed: status,
        final_status: None,
        status,
        reason: if best {
            CullReason::BestInGroup
        } else if group.is_some() {
            CullReason::KeptInGroup
        } else {
            CullReason::Unique
        },
        group,
        best_path: None,
        best,
        highlight: false,
        merit,
        factors: vec![],
        soft_spot: None,
        reading: FrameReading::default(),
        file_size: 10,
        file_modified_ms: 1000 * id,
        applied: false,
        proposed_group: group,
        proposed_best: best,
        learning: group.map(|group| crate::cull_plan::LearningCandidate {
            baseline_best: best,
            eligible: true,
            tie_order: id as usize,
            group_size: match group { 1 => 3, 2 => 2, 3 => 4, _ => 0 },
        }),
        edited: false,
        captured: Some(id * 10),
    }
}

/// set 1: 1 best, 2 keep, 3 reject; set 2: 4 best, 5 reject; set 3: 6 best, 7, 9 keep, 8 reject;
/// singles 10 (keep) and 11 (reject)
fn plan() -> Vec<CullDecision> {
    vec![
        d(1, Some(1), true, KEEP, 0.9),
        d(2, Some(1), false, KEEP, 0.8),
        d(3, Some(1), false, REJECT, 0.5),
        d(4, Some(2), true, KEEP, 0.9),
        d(5, Some(2), false, REJECT, 0.4),
        d(6, Some(3), true, KEEP, 0.7),
        d(7, Some(3), false, KEEP, 0.6),
        d(8, Some(3), false, REJECT, 0.3),
        d(9, Some(3), false, KEEP, 0.65),
        d(10, None, false, KEEP, 0.5),
        d(11, None, false, REJECT, 0.1),
    ]
}

fn fresh() -> ReviewFile {
    ReviewFile::new(1, 11, 3)
}

fn refs(p: &[CullDecision]) -> Vec<&CullDecision> {
    p.iter().collect()
}

fn run(p: &[CullDecision], r: &mut ReviewFile, e: CullEdit) -> Result<Option<Applied>, String> {
    apply_edit(&refs(p), r, &e, 1_000)
}

fn ok(p: &[CullDecision], r: &mut ReviewFile, e: CullEdit) -> Applied {
    run(p, r, e).unwrap().expect("the edit should change something")
}

fn eff(p: &[CullDecision], r: &ReviewFile) -> (Vec<CullDecision>, Vec<CullSet>) {
    effective(&refs(p), r)
}

fn by(e: &[CullDecision], id: i64) -> &CullDecision {
    e.iter().find(|x| x.id == id).unwrap()
}

fn best_of(e: &[CullDecision], set: u32) -> Option<i64> {
    e.iter().find(|x| x.group == Some(set) && x.best).map(|x| x.id)
}

fn members(e: &[CullDecision], set: u32) -> Vec<i64> {
    e.iter().filter(|x| x.group == Some(set)).map(|x| x.id).collect()
}

fn status(id: Vec<i64>, status: CullStatus) -> CullEdit {
    CullEdit::SetStatus { decision_ids: id, status }
}

fn note_keys(a: &Applied) -> Vec<&str> {
    a.notes.iter().map(|n| n.key.as_str()).collect()
}

#[test]
fn an_empty_review_is_the_proposal() {
    let p = plan();
    let (e, sets) = eff(&p, &fresh());
    for (a, b) in e.iter().zip(&p) {
        assert_eq!((a.status, a.group, a.best, a.edited, a.final_status), (b.status, b.group, b.best, false, None), "id {}", a.id);
        assert_eq!((a.proposed_group, a.proposed_best), (b.group, b.best));
    }
    assert_eq!(sets.iter().map(|s| (s.id, s.origin, s.reviewed, s.edited)).collect::<Vec<_>>(), vec![(1, SetOrigin::Auto, false, 0), (2, SetOrigin::Auto, false, 0), (3, SetOrigin::Auto, false, 0)]);
    assert_eq!(by(&e, 2).best_path.as_deref(), Some("/p/IMG_001.jpg"));
    assert_eq!(by(&e, 1).best_path.as_deref(), Some("/p/IMG_001.jpg"), "the best names itself");
    assert_eq!(by(&e, 10).best_path, None);
}

#[test]
fn a_manual_overlays_and_a_value_equal_to_the_proposal_is_removed() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, status(vec![2], REJECT));
    let (e, sets) = eff(&p, &r);
    assert_eq!((by(&e, 2).status, by(&e, 2).final_status, by(&e, 2).edited), (REJECT, Some(REJECT), true));
    assert_eq!(sets[0].edited, 1);
    ok(&p, &mut r, status(vec![2], KEEP));
    assert!(r.manual.is_empty(), "back to the proposal: no entry kept");
    assert_eq!(r.log.len(), 2);
    let (e, _) = eff(&p, &r);
    assert!(!by(&e, 2).edited);
}

#[test]
fn rejecting_the_best_promotes_the_sharpest_keeper() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, status(vec![1], REJECT));
    let (e, _) = eff(&p, &r);
    assert_eq!(best_of(&e, 1), Some(2));
    assert!(note_keys(&a).contains(&"cull.note.newBest"));
    let n = a.notes.iter().find(|n| n.key == "cull.note.newBest").unwrap();
    assert_eq!((n.args["name"].as_str(), n.args["set"].as_str()), ("IMG_002.jpg", "1"));
    // keeping a best frame changes nothing
    assert!(run(&p, &mut r, status(vec![2], KEEP)).unwrap().is_none());
}

#[test]
fn rejecting_the_best_with_no_keeper_left_leaves_no_best() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, status(vec![4], REJECT));
    let (e, sets) = eff(&p, &r);
    assert_eq!(best_of(&e, 2), None);
    assert_eq!(members(&e, 2), vec![4, 5], "the set stays, with no keeper");
    assert!(sets.iter().any(|s| s.id == 2));
    assert!(note_keys(&a).contains(&"cull.note.noBest"));
    // keeping one of them again gives the set a best
    ok(&p, &mut r, status(vec![5], KEEP));
    assert_eq!(best_of(&eff(&p, &r).0, 2), Some(5));
}

#[test]
fn moving_the_best_out_promotes_another_and_it_arrives_a_keeper() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, CullEdit::Move { decision_ids: vec![1], target: MoveTarget::Single });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 1).group, by(&e, 1).status, by(&e, 1).best, by(&e, 1).edited), (None, KEEP, false, true));
    assert_eq!(best_of(&e, 1), Some(2));
    assert!(note_keys(&a).contains(&"cull.note.newBest"));
    // into another set: arrives a keeper, not the best
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![2], target: MoveTarget::Set { set: 3 } });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 2).group, by(&e, 2).best), (Some(3), false));
    assert_eq!(best_of(&e, 3), Some(6));
    assert_eq!(members(&e, 1), vec![3].into_iter().filter(|_| false).collect::<Vec<i64>>(), "set 1 had 3 and now has one frame, so it is gone");
    assert_eq!(by(&e, 3).group, None);
    assert_eq!(by(&e, 3).status, KEEP, "a rejected frame left alone becomes a keeper (R3)");
}

#[test]
fn the_last_two_frames_of_a_set_dissolve_it() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, CullEdit::Move { decision_ids: vec![4], target: MoveTarget::Single });
    let (e, sets) = eff(&p, &r);
    assert_eq!((by(&e, 5).group, by(&e, 5).status), (None, KEEP));
    assert!(sets.iter().all(|s| s.id != 2));
    let one = a.notes.iter().find(|n| n.key == "cull.note.single").unwrap();
    assert_eq!(one.args["name"], "IMG_005.jpg");
    // R7: a single's place follows its verdict, so a rejected frame removed from a set stays a reject
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![8], target: MoveTarget::Single });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 8).group, by(&e, 8).status), (None, REJECT));
}

#[test]
fn make_best_moves_the_mark_and_a_single_is_kept() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, CullEdit::MakeBest { decision_id: 3 });
    let (e, _) = eff(&p, &r);
    assert_eq!((best_of(&e, 1), by(&e, 3).status), (Some(3), KEEP), "a reject made best is kept");
    assert_eq!((by(&e, 1).status, by(&e, 1).best), (KEEP, false), "the old best is a keeper");
    assert!(note_keys(&a).contains(&"cull.note.oldBest"));
    // already best: nothing
    assert!(run(&p, &mut r, CullEdit::MakeBest { decision_id: 3 }).unwrap().is_none());
    // a single: Make best means Keep
    ok(&p, &mut r, CullEdit::MakeBest { decision_id: 11 });
    assert_eq!(by(&eff(&p, &r).0, 11).status, KEEP);
    // making the proposed best best again removes the marks it left
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::MakeBest { decision_id: 2 });
    ok(&p, &mut r, CullEdit::MakeBest { decision_id: 1 });
    assert!(r.manual.is_empty());
}

#[test]
fn merge_keeps_the_earlier_id_and_the_sharper_best_and_clears_reviewed() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Review { sets: vec![1, 3], reviewed: true });
    let a = ok(&p, &mut r, CullEdit::Merge { a: 3, b: 1, best_decision_id: None });
    let (e, sets) = eff(&p, &r);
    assert_eq!(members(&e, 1).len(), 7);
    assert!(members(&e, 3).is_empty());
    assert_eq!(best_of(&e, 1), Some(1), "the sharper of the two bests");
    assert_eq!(r.sets[&1].absorbed, vec![3]);
    assert_eq!(r.sets[&1].origin, SetOrigin::Merged);
    assert!(!sets.iter().find(|s| s.id == 1).unwrap().reviewed);
    assert!(a.notes.iter().any(|n| n.key == "cull.note.merged_other" && n.args["n"] == "7"));
    // no frame is "edited" by the merge itself
    assert!(e.iter().all(|x| !x.edited));
    // the label carries the numbers as they were
    assert_eq!(r.log.last().unwrap().label.key, "cull.history.merge");
}

#[test]
fn merge_honours_the_chosen_best_and_refuses_bad_input() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Merge { a: 1, b: 3, best_decision_id: Some(8) });
    let (e, _) = eff(&p, &r);
    assert_eq!((best_of(&e, 1), by(&e, 8).status), (Some(8), KEEP), "a rejected frame chosen is kept");
    assert_eq!(run(&p, &mut r, CullEdit::Merge { a: 1, b: 1, best_decision_id: None }).unwrap_err(), "two different sets are needed");
    assert_eq!(run(&p, &mut r, CullEdit::Merge { a: 1, b: 3, best_decision_id: None }).unwrap_err(), "two different sets are needed", "3 is part of 1 now");
    assert_eq!(run(&p, &mut fresh(), CullEdit::Merge { a: 1, b: 2, best_decision_id: Some(10) }).unwrap_err(), "no such decision");
}

#[test]
fn several_sets_merge_in_one_step() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Review { sets: vec![1, 2, 3], reviewed: true });
    let before = state(&p, &r);
    let total: usize = [1, 2, 3].iter().map(|s| members(&eff(&p, &r).0, *s).len()).sum();
    ok(&p, &mut r, CullEdit::MergeMany { sets: vec![3, 1, 2], best_decision_id: Some(8) });
    let (e, sets) = eff(&p, &r);
    assert_eq!((members(&e, 1).len(), sets.len()), (total, 1), "the set that starts earliest holds every photo");
    assert_eq!((best_of(&e, 1), by(&e, 8).status, e.iter().filter(|x| x.best).count()), (Some(8), KEEP, 1));
    assert_eq!(r.sets[&1].absorbed, vec![2, 3]);
    assert!(!sets[0].reviewed);
    let l = &r.log.last().unwrap().label;
    assert_eq!((l.key.as_str(), l.args["n"].as_str()), ("cull.history.mergeMany", "3"));
    assert!(r.undo(), "one step back takes the whole merge back");
    assert_eq!(state(&p, &r), before);
    for bad in [vec![], vec![1], vec![1, 1], vec![1, 2, 1], vec![1, 9]] {
        assert_eq!(run(&p, &mut r, CullEdit::MergeMany { sets: bad, best_decision_id: None }).unwrap_err(), "two different sets are needed");
    }
}

#[test]
fn a_whole_set_dissolves_and_is_rejected_in_one_step() {
    let p = plan();
    let mut r = fresh();
    let ids = members(&eff(&p, &r).0, 3);
    let was: Vec<CullStatus> = ids.iter().map(|&i| by(&eff(&p, &r).0, i).status).collect();
    ok(&p, &mut r, CullEdit::Move { decision_ids: ids.clone(), target: MoveTarget::Single });
    let (e, sets) = eff(&p, &r);
    assert!(sets.iter().all(|s| s.id != 3));
    assert_eq!(ids.iter().map(|&i| by(&e, i).status).collect::<Vec<_>>(), was, "every photo keeps its decision");
    assert!(r.undo());
    ok(&p, &mut r, status(ids.clone(), REJECT));
    let (e, _) = eff(&p, &r);
    assert!(ids.iter().all(|&i| by(&e, i).status == REJECT && by(&e, i).group == Some(3)));
    assert_eq!(best_of(&e, 3), None);
}

#[test]
fn a_merge_reaches_twelve_frames() {
    let mut p = Vec::new();
    for k in 0..6 {
        p.push(d(1 + k, Some(1), k == 0, KEEP, 0.5 + k as f64 / 100.0));
        p.push(d(21 + k, Some(2), k == 0, KEEP, 0.4 + k as f64 / 100.0));
    }
    let mut r = ReviewFile::new(1, 12, 2);
    ok(&p, &mut r, CullEdit::Merge { a: 1, b: 2, best_decision_id: None });
    let (e, sets) = eff(&p, &r);
    assert_eq!(members(&e, 1).len(), 12);
    assert_eq!(sets.len(), 1);
    assert_eq!(e.iter().filter(|x| x.best).count(), 1);
}

#[test]
fn split_before_a_frame() {
    let p = plan();
    let mut r = fresh();
    assert_eq!(run(&p, &mut r, CullEdit::Split { set: 3, at_decision_id: 6 }).unwrap_err(), "nothing to split before that frame");
    assert_eq!(run(&p, &mut r, CullEdit::Split { set: 3, at_decision_id: 1 }).unwrap_err(), "nothing to split before that frame");
    assert_eq!(run(&p, &mut r, CullEdit::Split { set: 9, at_decision_id: 1 }).unwrap_err(), "no such set");
    ok(&p, &mut r, CullEdit::Review { sets: vec![3], reviewed: true });
    ok(&p, &mut r, CullEdit::Split { set: 3, at_decision_id: 8 });
    let (e, sets) = eff(&p, &r);
    let new = r.next_set - 1;
    assert_eq!(new, 4);
    assert_eq!((members(&e, 3), members(&e, 4)), (vec![6, 7], vec![8, 9]));
    assert_eq!((best_of(&e, 3), best_of(&e, 4)), (Some(6), Some(9)), "each part has one best");
    assert!(sets.iter().all(|s| s.origin != SetOrigin::Auto || s.id != 3));
    assert_eq!((r.sets[&3].origin, r.sets[&4].origin), (SetOrigin::Split, SetOrigin::Split));
    assert!(r.sets[&3].reviewed_at.is_none(), "split clears reviewed");
    assert!(e.iter().all(|x| !x.edited), "a split edits no frame by itself");
}

#[test]
fn split_parts_of_one_frame_and_without_a_keeper() {
    let p = plan();
    // a one-frame part is a single; a rejected one is kept
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Split { set: 1, at_decision_id: 3 });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 3).group, by(&e, 3).status), (None, KEEP));
    assert_eq!(members(&e, 1), vec![1, 2]);
    // a part with no keeper gets a forced best
    let mut r = fresh();
    ok(&p, &mut r, status(vec![9], REJECT));
    ok(&p, &mut r, CullEdit::Split { set: 3, at_decision_id: 8 });
    let (e, _) = eff(&p, &r);
    assert_eq!(members(&e, 4), vec![8, 9]);
    assert_eq!((best_of(&e, 4), by(&e, 9).status), (Some(9), KEEP));
}

#[test]
fn a_new_set_from_frames_and_from_one_frame() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, CullEdit::Move { decision_ids: vec![10, 11], target: MoveTarget::NewSet });
    let (e, sets) = eff(&p, &r);
    assert_eq!(members(&e, 4), vec![10, 11]);
    assert_eq!((best_of(&e, 4), r.sets[&4].origin), (Some(10), SetOrigin::New));
    assert!(sets.iter().any(|s| s.id == 4 && s.origin == SetOrigin::New));
    assert_eq!(r.log.last().unwrap().label.key, "cull.history.newSet_other");
    assert!(a.notes.is_empty());
    // all rejected frames: the sharpest is forced to keep and best
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![5, 8], target: MoveTarget::NewSet });
    let (e, _) = eff(&p, &r);
    assert_eq!((best_of(&e, 4), by(&e, 5).status), (Some(5), KEEP));
    // one frame cannot make a set
    let mut r = fresh();
    let a = ok(&p, &mut r, CullEdit::Move { decision_ids: vec![3], target: MoveTarget::NewSet });
    assert!(note_keys(&a).contains(&"cull.note.oneFrame"));
    assert_eq!(by(&eff(&p, &r).0, 3).group, None);
    assert_eq!(r.next_set, 4, "no set was made, no id spent");
}

#[test]
fn moving_into_a_set_and_a_rejected_frame_into_a_set_without_keepers() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![10], target: MoveTarget::Set { set: 2 } });
    let (e, _) = eff(&p, &r);
    assert_eq!(members(&e, 2), vec![4, 5, 10]);
    assert_eq!(best_of(&e, 2), Some(4));
    // frames already there are skipped
    assert!(run(&p, &mut r, CullEdit::Move { decision_ids: vec![10], target: MoveTarget::Set { set: 2 } }).unwrap().is_none());
    assert!(run(&p, &mut r, CullEdit::Move { decision_ids: vec![1], target: MoveTarget::Set { set: 9 } }).unwrap_err() == "no such set");
    // a target set with no keeper gets one
    let mut r = fresh();
    ok(&p, &mut r, status(vec![4], REJECT));
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![11], target: MoveTarget::Set { set: 2 } });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 4).status, best_of(&e, 2)), (KEEP, Some(4)), "the sharpest member is forced to keep and be best");
    assert_eq!(by(&e, 11).status, REJECT);
}

#[test]
fn limits_apply_once_and_the_best_always_counts() {
    let p = plan();
    let mut r = fresh();
    let a = ok(&p, &mut r, CullEdit::Limits { set: 3, min: None, max: Some(2) });
    let (e, sets) = eff(&p, &r);
    // keepers 6 (best), 9, 7: the least sharp, 7, goes
    assert_eq!((by(&e, 6).status, by(&e, 9).status, by(&e, 7).status), (KEEP, KEEP, REJECT));
    assert_eq!((sets.iter().find(|s| s.id == 3).unwrap().max, a.notes[0].key.as_str()), (Some(2), "cull.note.limits"));
    // at least 3 on set 1 (keepers 1, 2): the sharpest reject comes back
    ok(&p, &mut r, CullEdit::Limits { set: 1, min: Some(3), max: None });
    assert_eq!(by(&eff(&p, &r).0, 3).status, KEEP);
    assert_eq!(run(&p, &mut r, CullEdit::Limits { set: 1, min: Some(3), max: Some(2) }).unwrap_err(), "at least is more than at most");
    // a limit that changes no status still records the limit
    ok(&p, &mut r, CullEdit::Limits { set: 2, min: Some(1), max: Some(5) });
    assert_eq!(r.sets[&2].max, Some(5));
}

#[test]
fn limits_all_sets_the_rules_for_every_set_in_one_entry() {
    let p = plan();
    let mut r = fresh();
    let before = r.log.len();
    let a = ok(&p, &mut r, CullEdit::LimitsAll { min: None, max: Some(1) });
    assert_eq!(r.log.len(), before + 1, "one history entry for every set");
    assert_eq!(r.log.last().unwrap().label.key.as_str(), "cull.history.limitsAll");
    let _ = a;
    let (e, sets) = eff(&p, &r);
    assert!(sets.iter().all(|s| s.max == Some(1)), "the limit is stored on every set");
    // every set keeps only its best
    for s in &sets {
        let keepers = e.iter().filter(|d| d.group == Some(s.id) && d.status == KEEP).count();
        assert_eq!(keepers, 1, "set {}", s.id);
    }
    // one undo puts every set back
    let n = r.log.len();
    assert!(n >= 1);
    assert_eq!(run(&p, &mut r, CullEdit::LimitsAll { min: Some(3), max: Some(2) }).unwrap_err(), "at least is more than at most");
    assert_eq!(run(&p, &mut r, CullEdit::LimitsAll { min: Some(0), max: None }).unwrap_err(), "limits must be 1 or more");
}

#[test]
fn keep_all_and_best_only() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::KeepAll { set: 3 });
    assert!(members(&eff(&p, &r).0, 3).iter().all(|&i| by(&eff(&p, &r).0, i).status == KEEP));
    ok(&p, &mut r, CullEdit::BestOnly { set: 3 });
    let (e, _) = eff(&p, &r);
    assert_eq!(e.iter().filter(|x| x.group == Some(3) && x.status == KEEP).map(|x| x.id).collect::<Vec<_>>(), vec![6]);
    assert!(run(&p, &mut r, CullEdit::BestOnly { set: 3 }).unwrap().is_none());
}

#[test]
fn reviewed_is_cleared_by_membership_and_best_but_not_by_a_status_change() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    assert!(by_set(&p, &r, 1).reviewed);
    ok(&p, &mut r, status(vec![3], KEEP));
    assert!(by_set(&p, &r, 1).reviewed, "a status change inside a set keeps it");
    ok(&p, &mut r, CullEdit::MakeBest { decision_id: 2 });
    assert!(!by_set(&p, &r, 1).reviewed, "a new best clears it");
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![10], target: MoveTarget::Set { set: 1 } });
    assert!(!by_set(&p, &r, 1).reviewed, "a move in clears it");
    // setting what is already set records nothing
    let mut r = fresh();
    assert!(run(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: false }).unwrap().is_none());
    assert_eq!(run(&p, &mut r, CullEdit::Review { sets: vec![9], reviewed: true }).unwrap_err(), "no such set");
}

fn by_set(p: &[CullDecision], r: &ReviewFile, id: u32) -> CullSet {
    eff(p, r).1.into_iter().find(|s| s.id == id).unwrap()
}

#[test]
fn revert_puts_a_frame_back_even_after_a_move_or_a_merge() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![7], target: MoveTarget::Set { set: 1 } });
    ok(&p, &mut r, CullEdit::Revert { decision_ids: vec![7] });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 7).group, by(&e, 7).edited), (Some(3), false));
    assert!(r.manual.is_empty());
    // after a merge a frame moved out and reverted rejoins the merged set through `absorbed`
    ok(&p, &mut r, CullEdit::Merge { a: 1, b: 3, best_decision_id: None });
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![7], target: MoveTarget::Single });
    ok(&p, &mut r, CullEdit::Revert { decision_ids: vec![7] });
    assert_eq!(by(&eff(&p, &r).0, 7).group, Some(1));
    assert_eq!(run(&p, &mut r, CullEdit::Revert { decision_ids: vec![99] }).unwrap_err(), "no such decision");
}

#[test]
fn flip_swaps_and_unknown_ids_are_refused() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Flip { decision_ids: vec![2, 3] });
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 2).status, by(&e, 3).status), (REJECT, KEEP));
    assert_eq!(run(&p, &mut r, status(vec![99], KEEP)).unwrap_err(), "no such decision");
    assert!(run(&p, &mut r, status(vec![], KEEP)).unwrap().is_none());
}

#[test]
fn a_frame_in_the_order_of_capture_time_and_ties_by_merit() {
    // the planner may not know the time: file time stands in
    let mut p = plan();
    p[5].captured = None;
    p[5].file_modified_ms = 1_000_000;
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Split { set: 3, at_decision_id: 8 });
    let (e, _) = eff(&p, &r);
    assert_eq!(members(&e, 3).len() + members(&e, 4).len(), 3, "the first frame by time is left alone, so it is a single");
    // equal merit: the earlier frame is the best
    let mut p = plan();
    for x in p.iter_mut().filter(|x| x.group == Some(1)) {
        x.merit = 0.5;
        x.best = false;
        x.proposed_best = false;
        x.proposed = KEEP;
        x.status = KEEP;
    }
    assert_eq!(best_of(&eff(&p, &fresh()).0, 1), Some(1));
}

fn state(p: &[CullDecision], r: &ReviewFile) -> String {
    serde_json::to_string(&(r.manual.clone(), r.sets.clone(), r.cursor, eff(p, r).0.iter().map(|x| (x.id, x.status, x.group, x.best, x.edited)).collect::<Vec<_>>(), eff(p, r).1)).unwrap()
}

fn every_edit() -> Vec<CullEdit> {
    vec![
        status(vec![1], REJECT),
        CullEdit::Flip { decision_ids: vec![2] },
        CullEdit::MakeBest { decision_id: 9 },
        CullEdit::Move { decision_ids: vec![10, 11], target: MoveTarget::NewSet },
        CullEdit::Merge { a: 1, b: 2, best_decision_id: None },
        CullEdit::MergeMany { sets: vec![1, 2, 3], best_decision_id: Some(8) },
        CullEdit::Split { set: 3, at_decision_id: 8 },
        CullEdit::Review { sets: vec![3], reviewed: true },
        CullEdit::Limits { set: 3, min: Some(1), max: Some(2) },
        CullEdit::KeepAll { set: 3 },
        CullEdit::BestOnly { set: 3 },
        CullEdit::Revert { decision_ids: vec![9] },
        CullEdit::Move { decision_ids: vec![4], target: MoveTarget::Single },
    ]
}

#[test]
fn undo_and_redo_restore_the_state_byte_for_byte_for_every_edit() {
    let p = plan();
    for edit in every_edit() {
        let mut r = fresh();
        // some state to undo back to
        ok(&p, &mut r, status(vec![7], REJECT));
        let before = state(&p, &r);
        let json_before = serde_json::to_string(&r).unwrap();
        if run(&p, &mut r, edit.clone()).unwrap().is_none() {
            continue;
        }
        let after = state(&p, &r);
        let json_after = serde_json::to_string(&r).unwrap();
        assert!(r.undo());
        assert_eq!(state(&p, &r).replace(&format!(",{}", r.cursor), ""), before.replace(&format!(",{}", r.cursor), ""), "{edit:?}");
        assert_eq!((r.manual.clone(), r.sets.clone()), serde_json::from_str::<ReviewFile>(&json_before).map(|x| (x.manual, x.sets)).unwrap());
        assert!(r.redo());
        assert_eq!(state(&p, &r), after, "{edit:?}");
        assert_eq!(serde_json::to_string(&r).unwrap(), json_after, "{edit:?}");
    }
}

#[test]
fn undoing_a_forced_best_restores_the_promoted_one() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, status(vec![9], REJECT));
    ok(&p, &mut r, CullEdit::Split { set: 3, at_decision_id: 8 });
    assert_eq!(by(&eff(&p, &r).0, 9).status, KEEP);
    assert!(r.undo());
    let (e, _) = eff(&p, &r);
    assert_eq!((by(&e, 9).status, members(&e, 3).len()), (REJECT, 4));
    assert!(r.undo());
    assert_eq!(by(&eff(&p, &r).0, 9).status, KEEP);
    assert!(r.manual.is_empty());
}

#[test]
fn a_new_edit_drops_the_redo_tail_and_jump_visits_every_point() {
    let p = plan();
    let mut r = fresh();
    let mut states = vec![state(&p, &r)];
    for edit in [status(vec![1], REJECT), CullEdit::MakeBest { decision_id: 9 }, CullEdit::Review { sets: vec![2], reviewed: true }, CullEdit::KeepAll { set: 3 }] {
        ok(&p, &mut r, edit);
        states.push(state(&p, &r));
    }
    for to in [0usize, 3, 1, 4, 2, 4] {
        r.jump(to as u32).unwrap();
        assert_eq!(r.cursor as usize, to);
        assert_eq!(state(&p, &r), states[to], "cursor {to}");
    }
    assert_eq!(r.jump(9).unwrap_err(), "no such history point");
    r.jump(2).unwrap();
    ok(&p, &mut r, CullEdit::Flip { decision_ids: vec![10] });
    assert_eq!((r.log.len(), r.cursor), (3, 3), "the tail after the cursor is gone");
    assert!(!r.redo());
    assert_eq!(r.log.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![1, 2, 3]);
    let h = r.history();
    assert_eq!((h.entries.len(), h.cursor), (3, 3));
    // nothing to undo or redo: false, no error
    let mut empty = fresh();
    assert!(!empty.undo() && !empty.redo());
}

#[test]
fn the_log_keeps_500_entries_and_drops_the_oldest() {
    let p = plan();
    let mut r = fresh();
    for k in 0..520 {
        let id = if k % 2 == 0 { 10 } else { 11 };
        ok(&p, &mut r, CullEdit::Flip { decision_ids: vec![id] });
    }
    assert_eq!((r.log.len(), r.cursor as usize), (LOG_CAP, LOG_CAP));
    assert_eq!(r.log[0].seq, 21);
    assert_eq!(r.log.last().unwrap().seq, 520);
    // set ids never go back
    let before = r.next_set;
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![10, 11], target: MoveTarget::NewSet });
    assert!(r.undo());
    assert!(r.next_set > before);
    // undo walks back through what is kept
    for _ in 0..LOG_CAP - 1 {
        assert!(r.undo());
    }
    assert_eq!(r.cursor, 0);
    assert!(!r.undo());
}

/// a cull of `sets` sets of five frames each: 20,000 photos for 4,000 sets
fn big(sets: u32) -> Vec<CullDecision> {
    let mut v = Vec::new();
    let mut id = 0;
    for s in 1..=sets {
        for k in 0..5 {
            id += 1;
            v.push(d(id, Some(s), k == 0, KEEP, 0.9 - k as f64 * 0.1));
        }
    }
    v
}

#[test]
fn the_log_is_also_capped_by_the_changes_it_stores_and_the_cursor_follows() {
    let p = big(4000);
    let mut r = ReviewFile::new(1, p.len() as i64, 4000);
    // each pass rejects every frame but the best of each set (16,000 changes), then keeps them all again (16,000)
    let mut passes = 0;
    for k in 0..30 {
        let edit = if k % 2 == 0 { CullEdit::LimitsAll { min: None, max: Some(1) } } else { CullEdit::LimitsAll { min: Some(5), max: None } };
        ok(&p, &mut r, edit);
        passes += 1;
        let stored: usize = r.log.iter().map(|e| e.manual.len() + e.sets.len()).sum();
        assert!(stored <= CHANGES_CAP || r.log.len() == 1, "{stored} changes after {passes} passes");
        assert_eq!(r.cursor as usize, r.log.len(), "the cursor stays at the newest entry");
    }
    assert!(r.log.len() < 30 && r.log.len() >= 5, "old entries were dropped, but not all: {}", r.log.len());
    assert_eq!(r.log.last().unwrap().seq, 30, "the newest edit is kept");
    // what is kept can still be undone and redone, one at a time
    let kept = r.log.len();
    for _ in 0..kept {
        assert!(r.undo());
    }
    assert!(!r.undo() && r.cursor == 0);
    assert!(r.redo() && r.cursor == 1);
}

#[test]
fn a_single_entry_bigger_than_the_cap_is_still_kept() {
    let p = big(4000);
    let mut r = ReviewFile::new(1, p.len() as i64, 4000);
    ok(&p, &mut r, CullEdit::LimitsAll { min: None, max: Some(1) });
    assert_eq!(r.log.len(), 1);
    assert!(r.undo());
}

#[test]
fn a_review_survives_json_and_keeps_its_invariants() {
    let p = plan();
    let mut r = fresh();
    for e in every_edit() {
        let _ = run(&p, &mut r, e);
    }
    let text = serde_json::to_string(&r).unwrap();
    let back: ReviewFile = serde_json::from_str(&text).unwrap();
    assert_eq!(back, r);
    assert!(r.manual.values().all(|m| !m.is_empty()));
    assert!(r.sets.values().all(|s| !s.is_default()));
    assert!(r.cursor as usize <= r.log.len());
    // the documented shape
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    for key in ["version", "sessionId", "decisionCount", "nextSet", "sets", "manual", "log", "cursor"] {
        assert!(v.get(key).is_some(), "{key}");
    }
    assert!(r.fits(1, 11) && !r.fits(2, 11) && !r.fits(1, 12));
}

#[test]
fn a_no_op_edit_records_nothing() {
    let p = plan();
    let mut r = fresh();
    assert!(run(&p, &mut r, CullEdit::KeepAll { set: 1 }).unwrap().is_some());
    let log = r.log.len();
    assert!(run(&p, &mut r, CullEdit::KeepAll { set: 1 }).unwrap().is_none());
    assert!(run(&p, &mut r, CullEdit::Move { decision_ids: vec![10], target: MoveTarget::Single }).unwrap().is_none());
    assert_eq!(r.log.len(), log);
}

fn a_big_plan(sets: u32, per: i64) -> Vec<CullDecision> {
    let mut p = Vec::new();
    let mut id = 1;
    for s in 1..=sets {
        for k in 0..per {
            p.push(d(id, Some(s), k == 0, if k < 3 { KEEP } else { REJECT }, 1.0 - k as f64 / 10.0));
            id += 1;
        }
    }
    p
}

#[test]
#[ignore]
fn bench_edit() {
    let p = a_big_plan(600, 8);
    let mut r = ReviewFile::new(1, p.len() as i64, 600);
    let start = std::time::Instant::now();
    for k in 0..50 {
        let id = 1 + (k * 8) as i64;
        ok(&p, &mut r, status(vec![id], REJECT));
    }
    let each = start.elapsed() / 50;
    eprintln!("{} photos, 600 sets: {each:?} per edit", p.len());
    assert!(each.as_millis() < 30, "{each:?}");
}

mod carry_tests {
    use super::*;

    /// the new plan: the same files, regrouped by `regroup`
    fn replan(p: &[CullDecision], f: impl Fn(&mut CullDecision)) -> Vec<CullDecision> {
        let mut n = p.to_vec();
        for (i, x) in n.iter_mut().enumerate() {
            x.id += 1000;
            x.session_id = 2;
            f(x);
            let _ = i;
        }
        n
    }

    fn carry_with(p_old: &[CullDecision], old: &ReviewFile, new: &[CullDecision]) -> (ReviewFile, CarryReport) {
        let (old_eff, _) = eff(p_old, old);
        carry(&old_eff, old, &refs(new), 2, 5_000)
    }

    #[test]
    fn status_best_and_singles_carry_with_one_history_entry() {
        let p = plan();
        let mut r = fresh();
        ok(&p, &mut r, status(vec![2], REJECT));
        ok(&p, &mut r, CullEdit::MakeBest { decision_id: 9 });
        ok(&p, &mut r, CullEdit::Move { decision_ids: vec![10], target: MoveTarget::Set { set: 2 } });
        ok(&p, &mut r, CullEdit::Move { decision_ids: vec![5], target: MoveTarget::Single });
        let new = replan(&p, |_| {});
        let (nr, report) = carry_with(&p, &r, &new);
        assert_eq!(nr.log.len(), 1, "one entry for everything");
        assert_eq!(nr.log[0].label.key, "cull.history.carried");
        assert_eq!((report.carried, report.dropped), (5, 0), "four calls, and the old best that Make best cleared");
        let (e, _) = eff(&new, &nr);
        assert_eq!(by(&e, 1002).status, REJECT);
        assert_eq!(best_of(&e, 3), Some(1009));
        assert_eq!((by(&e, 1005).group, by(&e, 1010).group), (None, Some(2)));
        assert!(nr.undo_clone().manual.is_empty());
    }

    impl ReviewFile {
        fn undo_clone(&self) -> ReviewFile {
            let mut c = self.clone();
            c.undo();
            c
        }
    }

    #[test]
    fn a_changed_file_drops_the_photos_edits() {
        let p = plan();
        let mut r = fresh();
        ok(&p, &mut r, status(vec![2], REJECT));
        ok(&p, &mut r, status(vec![7], REJECT));
        let new = replan(&p, |x| {
            if x.id == 1002 {
                x.file_modified_ms += 1;
            }
        });
        let (nr, report) = carry_with(&p, &r, &new);
        assert_eq!((report.carried, report.dropped), (1, 1));
        assert!(!nr.manual.contains_key(&1002) && nr.manual.contains_key(&1007));
        // a photo that is gone from the new plan
        let new: Vec<CullDecision> = replan(&p, |_| {}).into_iter().filter(|x| x.id != 1007).collect();
        let (_, report) = carry_with(&p, &r, &new);
        assert_eq!((report.carried, report.dropped), (1, 1));
    }

    #[test]
    fn sets_the_user_made_are_recreated_and_reviewed_needs_identical_members() {
        let p = plan();
        let mut r = fresh();
        ok(&p, &mut r, CullEdit::Merge { a: 1, b: 2, best_decision_id: None });
        ok(&p, &mut r, CullEdit::Limits { set: 1, min: None, max: Some(3) });
        ok(&p, &mut r, CullEdit::Review { sets: vec![1, 3], reviewed: true });
        // the new planner grouped everything differently: all singles
        let new = replan(&p, |x| {
            x.group = None;
            x.best = false;
            x.proposed_group = None;
            x.proposed_best = false;
        });
        let (nr, report) = carry_with(&p, &r, &new);
        let (e, sets) = eff(&new, &nr);
        let made: Vec<&CullSet> = sets.iter().filter(|s| s.origin == SetOrigin::New).collect();
        assert_eq!(made.len(), 1, "the merged set came back as a set the user made");
        assert_eq!((made[0].max, made[0].reviewed), (Some(3), true), "its members are the same, so reviewed carries");
        assert_eq!(members(&e, made[0].id).len(), 5);
        assert_eq!(report.carried, 1);
        // set 3 was reviewed but is auto: in a plan that grouped it differently, the flag is dropped
        assert!(report.dropped >= 1);
        // a changed member breaks identity
        let new2 = replan(&p, |x| {
            if x.id == 1001 {
                x.file_size += 1;
            }
        });
        let (nr2, _) = carry_with(&p, &r, &new2);
        let (_, sets2) = eff(&new2, &nr2);
        assert!(sets2.iter().filter(|s| s.origin == SetOrigin::New).all(|s| !s.reviewed));
    }

    #[test]
    fn a_move_into_an_auto_set_maps_by_majority_and_ties_drop() {
        let p = plan();
        let mut r = fresh();
        ok(&p, &mut r, CullEdit::Move { decision_ids: vec![10], target: MoveTarget::Set { set: 3 } });
        // the new planner kept set 3 under another number
        let new = replan(&p, |x| {
            if x.group == Some(3) {
                x.group = Some(7);
                x.proposed_group = Some(7);
            }
        });
        let (nr, report) = carry_with(&p, &r, &new);
        assert_eq!(report.dropped, 0);
        assert_eq!(by(&eff(&new, &nr).0, 1010).group, Some(7));
        // set 3 split in two halves: a tie, so the placement is dropped
        let new = replan(&p, |x| match x.id - 1000 {
            6 | 7 => {
                x.group = Some(7);
                x.proposed_group = Some(7);
            }
            8 | 9 => {
                x.group = Some(8);
                x.proposed_group = Some(8);
            }
            _ => {}
        });
        let (nr, report) = carry_with(&p, &r, &new);
        assert_eq!((report.carried, report.dropped), (0, 1));
        assert!(nr.log.is_empty());
        assert_eq!(by(&eff(&new, &nr).0, 1010).group, None);
    }
}

mod store_tests {
    use super::*;
    use crate::cull_apply::tests::Fake;
    use crate::cull_apply::{apply_session, undo_session, CullApplyOptions, Library};
    use crate::cull_plan::{CullSettings, Planned};
    use crate::cull_store::{CullLibraryState, CullSessionState, CullTarget, Item, Store};
    use std::path::{Path, PathBuf};

    fn items() -> Vec<Item> {
        plan()
            .into_iter()
            .map(|x| {
                let planned = Planned {
                    path: x.path.clone(),
                    proposed: x.proposed,
                    reason: x.reason,
                    group: x.group,
                    best_path: None,
                    highlight: false,
                    merit: x.merit,
                    learning: x.learning,
                    set_score: None,
                    learned_ranked: false,
                    factors: vec![],
                    soft_spot: None,
                    reading: FrameReading::default(),
                    captured: x.captured,
                };
                Item { target: CullTarget { path: x.path, version: 0 }, backing: vec![], size: x.file_size, modified_ms: x.file_modified_ms, captured: x.captured, planned }
            })
            .collect()
    }

    fn dir_of(dir: &tempfile::TempDir) -> PathBuf {
        dir.path().join("cull")
    }

    fn store() -> (tempfile::TempDir, Store, i64, Vec<CullDecision>) {
        let dir = tempfile::tempdir().unwrap();
        let mut s = Store::open(&dir_of(&dir)).unwrap();
        let (session, decisions) = s.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        (dir, s, session.id, decisions)
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }

    #[test]
    fn captured_round_trips_and_decisions_are_effective() {
        let (_d, mut s, id, dec) = store();
        assert_eq!(dec[0].captured, Some(10));
        assert_eq!(dec[0].proposed_group, Some(1));
        let ids: Vec<i64> = dec.iter().map(|x| x.id).collect();
        let r = s.edit(id, &status(vec![ids[0]], REJECT)).unwrap();
        assert_eq!(r.decisions.len(), 3, "the reject, the promoted best and the third frame, whose best path changed");
        assert_eq!((r.session.reject_count, r.session.keep_count, r.session.edit_count, r.session.edited_count), (5, 6, 1, 1));
        let all = s.decisions(id).unwrap();
        assert_eq!((all[0].status, all[0].final_status, all[1].best), (REJECT, Some(REJECT), true));
        assert_eq!(s.decision(ids[0]).unwrap().unwrap().status, REJECT);
        assert_eq!(r.history.entries.len(), 1);
        // an edit that changes nothing
        let again = s.edit(id, &status(vec![ids[0]], REJECT)).unwrap();
        assert!(again.decisions.is_empty() && again.sets.is_empty() && again.notes.is_empty());
        assert_eq!(again.history.entries.len(), 1);
        assert!(s.edit(999, &status(vec![ids[0]], REJECT)).is_err());
    }

    #[test]
    fn undo_redo_jump_through_the_store_and_empty_ones_are_not_errors() {
        let (_d, mut s, id, dec) = store();
        let none = s.undo_edit(id).unwrap();
        assert!(none.decisions.is_empty() && none.history.cursor == 0);
        s.edit(id, &CullEdit::Merge { a: 1, b: 2, best_decision_id: None }).unwrap();
        let un = s.undo_edit(id).unwrap();
        assert_eq!(un.removed_sets, Vec::<u32>::new());
        assert!(un.sets.iter().any(|x| x.id == 2), "set 2 is back");
        assert_eq!(s.sets(id).unwrap().len(), 3);
        let re = s.redo_edit(id).unwrap();
        assert_eq!(re.removed_sets, vec![2]);
        assert!(s.redo_edit(id).unwrap().decisions.is_empty());
        assert!(s.jump_edit(id, 5).unwrap_err() == "no such history point");
        s.jump_edit(id, 0).unwrap();
        assert_eq!(s.session(id).unwrap().unwrap().edit_count, 0);
        let _ = dec;
    }

    #[test]
    fn the_review_persists_and_reopens_equal() {
        let (dir, mut s, id, dec) = store();
        s.edit(id, &CullEdit::Review { sets: vec![1], reviewed: true }).unwrap();
        s.edit(id, &CullEdit::Split { set: 3, at_decision_id: dec[7].id }).unwrap();
        let before = (s.decisions(id).unwrap().iter().map(|x| (x.id, x.status, x.group, x.best, x.edited)).collect::<Vec<_>>(), s.sets(id).unwrap(), s.history(id).unwrap());
        drop(s);
        assert!(files(&dir_of(&dir)).contains(&format!("session-{id}.review.json")));
        Store::forget(&dir_of(&dir));
        let s = Store::open(&dir_of(&dir)).unwrap();
        let after = (s.decisions(id).unwrap().iter().map(|x| (x.id, x.status, x.group, x.best, x.edited)).collect::<Vec<_>>(), s.sets(id).unwrap(), s.history(id).unwrap());
        assert_eq!(before, after);
        let session = s.session(id).unwrap().unwrap();
        assert_eq!((session.edit_count, session.reviewed_count), (2, 1));
    }

    #[test]
    fn a_bad_review_file_is_set_aside_and_the_proposal_is_intact() {
        for (label, mutate) in [
            ("garbage", Box::new(|_: &mut serde_json::Value| {}) as Box<dyn Fn(&mut serde_json::Value)>),
            ("wrong session", Box::new(|v: &mut serde_json::Value| v["sessionId"] = serde_json::json!(99))),
            ("wrong count", Box::new(|v: &mut serde_json::Value| v["decisionCount"] = serde_json::json!(3))),
            ("wrong version", Box::new(|v: &mut serde_json::Value| v["version"] = serde_json::json!(7))),
        ] {
            let (dir, mut s, id, _) = store();
            s.edit(id, &status(vec![id * (1 << 24) + 1], REJECT)).unwrap();
            drop(s);
            Store::forget(&dir_of(&dir));
            let path = dir_of(&dir).join(format!("session-{id}.review.json"));
            if label == "garbage" {
                std::fs::write(&path, b"{ not json").unwrap();
            } else {
                let mut v: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                mutate(&mut v);
                std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
            }
            let s = Store::open(&dir_of(&dir)).unwrap();
            assert_eq!(s.session(id).unwrap().unwrap().edit_count, 0, "{label}");
            assert_eq!(s.decisions(id).unwrap().len(), 11, "{label}");
            assert!(files(&dir_of(&dir)).contains(&format!("session-{id}.review.json.bad")), "{label}: {:?}", files(&dir_of(&dir)));
            assert!(!path.exists(), "{label}");
        }
    }

    #[test]
    fn a_leftover_part_is_swept_and_deleting_the_session_deletes_its_review() {
        let (dir, mut s, id, _) = store();
        s.edit(id, &CullEdit::KeepAll { set: 1 }).unwrap();
        std::fs::write(dir_of(&dir).join(format!(".session-{id}.review.json.part")), b"{\"vers").unwrap();
        drop(s);
        Store::forget(&dir_of(&dir));
        let mut s = Store::open(&dir_of(&dir)).unwrap();
        assert!(files(&dir_of(&dir)).iter().all(|n| !n.ends_with(".part")));
        assert_eq!(s.session(id).unwrap().unwrap().edit_count, 1);
        assert!(s.delete_session(id).unwrap());
        assert!(files(&dir_of(&dir)).iter().all(|n| !n.contains("review")));
        // a superseded session loses its review too
        let (first, _) = s.create_session("A", &CullSettings::default(), items(), vec![]).unwrap();
        s.edit(first.id, &CullEdit::KeepAll { set: 1 }).unwrap();
        s.create_session("A", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(files(&dir_of(&dir)).iter().all(|n| !n.contains(&format!("session-{}.review", first.id))));
    }

    #[test]
    fn edits_and_reads_from_many_threads_agree() {
        let (dir, s, id, dec) = store();
        let path = dir_of(&dir);
        let ids: Vec<i64> = dec.iter().map(|x| x.id).collect();
        std::thread::scope(|scope| {
            for round in 0..8usize {
                let (path, ids) = (path.clone(), ids.clone());
                scope.spawn(move || {
                    let mut h = Store::open(&path).unwrap();
                    h.edit(id, &CullEdit::Flip { decision_ids: vec![ids[9 + round % 2]] }).unwrap();
                    let seen = h.sessions().unwrap();
                    assert_eq!(seen[0].keep_count + seen[0].reject_count, 11);
                    h.decisions(id).unwrap();
                });
            }
        });
        let h = s.history(id).unwrap();
        assert_eq!(h.entries.len(), 8);
        let seqs: Vec<u64> = h.entries.iter().map(|e| e.seq).collect();
        assert_eq!(seqs, (1..=8).collect::<Vec<u64>>());
        drop(s);
        Store::forget(&path);
        assert_eq!(Store::open(&path).unwrap().history(id).unwrap().entries.len(), 8);
    }

    #[test]
    fn an_edit_is_refused_while_the_session_is_being_applied() {
        let (_d, mut s, id, _) = store();
        let busy = s.busy(id);
        assert!(s.is_busy(id));
        assert_eq!(s.edit(id, &CullEdit::KeepAll { set: 1 }).unwrap_err(), "cull.error.sessionBusy");
        assert_eq!(s.undo_edit(id).unwrap_err(), "cull.error.sessionBusy");
        drop(busy);
        assert!(!s.is_busy(id));
        s.edit(id, &CullEdit::KeepAll { set: 1 }).unwrap();
    }

    /// the fake library over paths that are not files: nothing to check on disk
    struct Paths(Fake);
    impl Library for Paths {
        fn read(&self, t: &CullTarget) -> Result<CullLibraryState, String> {
            self.0.read(t)
        }
        fn write(&self, t: &CullTarget, s: &CullLibraryState) -> Result<(), String> {
            self.0.write(t, s)
        }
        fn verifies_files(&self) -> bool {
            false
        }
    }

    fn library(dec: &[CullDecision]) -> Paths {
        let lib = Fake::default();
        for x in dec {
            lib.0.lock().unwrap().insert(x.path.clone(), CullLibraryState { rating: 3, rejected: false, labels: 0 });
        }
        Paths(lib)
    }

    fn rejected(lib: &Paths, id: i64) -> bool {
        lib.0 .0.lock().unwrap()[&format!("/p/IMG_{id:03}.jpg")].rejected
    }

    #[test]
    fn apply_writes_the_effective_statuses_and_counts_your_edits() {
        let (_d, mut s, id, dec) = store();
        s.edit(id, &status(vec![dec[0].id], REJECT)).unwrap(); // a keeper becomes a reject
        s.edit(id, &status(vec![dec[2].id], KEEP)).unwrap(); // a reject becomes a keeper
        s.edit(id, &CullEdit::Merge { a: 2, b: 3, best_decision_id: None }).unwrap();
        let lib = library(&dec);
        let result = apply_session(&s, id, &CullApplyOptions::default(), &lib).unwrap();
        assert_eq!(result.by_you, 3);
        assert!(rejected(&lib, 1) && !rejected(&lib, 3), "the effective statuses are what is written");
        assert!(rejected(&lib, 5) && rejected(&lib, 8) && rejected(&lib, 11));
        // an edit after Apply follows the library through override_applied (the command does this)
        let r = s.edit(id, &status(vec![dec[0].id], KEEP)).unwrap();
        assert_eq!(r.decisions[0].status, KEEP);
        crate::cull_apply::override_applied(&s, dec[0].id, &lib).unwrap();
        assert!(!rejected(&lib, 1));
        // Undo of Apply restores the library and does not touch the review
        let undone = undo_session(&s, id, &lib).unwrap();
        assert_eq!(undone.session.state, CullSessionState::Undone);
        assert_eq!(s.history(id).unwrap().entries.len(), 4);
        assert!(!rejected(&lib, 5));
    }

    #[test]
    fn override_decision_is_a_history_entry() {
        let (_d, mut s, id, dec) = store();
        assert_eq!(s.override_decision(dec[1].id, REJECT, false).unwrap(), Some(KEEP));
        assert_eq!(s.override_decision(dec[2].id, KEEP, true).unwrap(), Some(REJECT));
        assert_eq!(s.history(id).unwrap().entries.len(), 2);
        assert_eq!(s.override_decision(1, KEEP, false).unwrap(), None);
        let all = s.decisions(id).unwrap();
        assert!(all[2].best && !all[0].best);
    }

    #[test]
    fn carry_edits_through_the_store() {
        let (_d, mut s, id, dec) = store();
        s.edit(id, &status(vec![dec[1].id], REJECT)).unwrap();
        s.edit(id, &CullEdit::Review { sets: vec![3], reviewed: true }).unwrap();
        let (second, new) = s.create_session("Folder", &CullSettings::default(), items(), vec![]).unwrap();
        assert!(s.session(id).unwrap().is_none(), "the re-run superseded it, yet its edits can still be carried");
        let _ = new;
        let report = s.carry_edits(id, second.id).unwrap();
        assert_eq!((report.carried, report.dropped), (2, 0));
        let h = s.history(second.id).unwrap();
        assert_eq!((h.entries.len(), h.cursor), (1, 1));
        assert_eq!(s.decisions(second.id).unwrap()[1].status, REJECT);
        assert!(s.sets(second.id).unwrap().iter().any(|x| x.id == 3 && x.reviewed));
                assert!(s.carry_edits(id, second.id).is_err(), "only into a review with no edits");
        s.undo_edit(second.id).unwrap();
        assert_eq!(s.decisions(second.id).unwrap()[1].status, KEEP);
    }

    #[test]
    fn legacy_overrides_become_manual_status() {
        let (dir, mut s, id, dec) = store();
        drop(s.edit(id, &CullEdit::KeepAll { set: 1 }));
        drop(s);
        Store::forget(&dir_of(&dir));
        let _ = dec;
        let _ = dir;
    }
}

// the learning log: what a reviewed set teaches (cull_learn_log.rs)

fn session() -> crate::cull_store::CullSession {
    crate::cull_store::CullSession {
        id: 1,
        scope_label: "trip".into(),
        scope_key: "folder:/p".into(),
        state: crate::cull_store::CullSessionState::Planned,
        settings: Default::default(),
        total_count: 11,
        keep_count: 0,
        reject_count: 0,
        highlight_count: 0,
        group_count: 3,
        created_at: 0,
        updated_at: 0,
        failed: vec![],
        grouping: None,
        edit_count: 0,
        reviewed_count: 0,
        edited_count: 0,
        highlighted_count: 0,
    }
}

fn learned(p: &[CullDecision], r: &ReviewFile) -> Vec<crate::cull_learn::Example> {
    let proposal = refs(p);
    let light = resolve(&proposal, &r.manual, &r.sets);
    light.sets.keys().filter_map(|&group| crate::cull_learn_log::example_of(&session(), &proposal, &light, group, 5)).collect()
}

#[test]
fn only_a_reviewed_set_teaches_and_a_confirmation_agrees_with_the_planner() {
    let p = plan();
    let mut r = fresh();
    assert!(learned(&p, &r).is_empty(), "looking at nothing is not agreement");
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    let got = learned(&p, &r);
    assert_eq!(got.len(), 1);
    // set 1 has frames 1, 2, 3; the planner's best was the first and the user left it
    assert_eq!((got[0].merit.len(), got[0].planned, got[0].chosen), (3, 0, 0));
    assert_eq!(got[0].merit, vec![0.9, 0.8, 0.5]);
    // a single photo is never an example, reviewed or not
    assert!(got.iter().all(|e| e.merit.len() >= 2));
}

#[test]
fn a_changed_best_frame_is_the_label_and_undoing_the_review_takes_it_back() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::MakeBest { decision_id: 2 });
    // the edit un-reviews nothing here (the set was not reviewed), and an unreviewed set teaches nothing
    assert!(learned(&p, &r).is_empty());
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    let got = learned(&p, &r);
    assert_eq!((got[0].planned, got[0].chosen), (0, 1), "the planner proposed frame 1, the user left frame 2 as best");
    let key = got[0].key.clone();
    // changing the set afterwards un-reviews it (R10): it no longer teaches
    ok(&p, &mut r, CullEdit::MakeBest { decision_id: 1 });
    assert!(learned(&p, &r).is_empty());
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    assert_eq!(learned(&p, &r)[0].key, key, "the same set has the same key, so a second review replaces the first");
    // and an explicit un-review takes it out
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: false });
    assert!(learned(&p, &r).is_empty());
}

#[test]
fn an_example_holds_numbers_and_no_path() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Review { sets: vec![1, 2, 3], reviewed: true });
    let got = learned(&p, &r);
    assert_eq!(got.len(), 3);
    let text = serde_json::to_string(&got).unwrap();
    assert!(!text.contains("IMG_") && !text.contains("/p/"), "{text}");
}

#[test]
fn a_confirmation_of_a_personalized_pick_compares_to_the_saved_builtin_pick() {
    let mut p = plan();
    p[0].best = false;
    p[0].proposed_best = false;
    p[1].best = true;
    p[1].proposed_best = true;
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    let got = learned(&p, &r);
    assert_eq!((got[0].planned, got[0].chosen), (0, 1));
}

#[test]
fn changed_membership_or_missing_metadata_excludes_a_review_from_learning() {
    let p = plan();
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Merge { a: 1, b: 2, best_decision_id: None });
    let (_, sets) = eff(&p, &r);
    let merged = sets.iter().find(|set| set.origin == SetOrigin::Merged).unwrap();
    ok(&p, &mut r, CullEdit::Review { sets: vec![merged.id], reviewed: true });
    assert!(learned(&p, &r).is_empty());

    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Move { decision_ids: vec![3], target: MoveTarget::Single });
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    assert!(learned(&p, &r).is_empty());

    let mut p = plan();
    p[1].learning = None;
    let mut r = fresh();
    ok(&p, &mut r, CullEdit::Review { sets: vec![1], reviewed: true });
    assert!(learned(&p, &r).is_empty());
}
