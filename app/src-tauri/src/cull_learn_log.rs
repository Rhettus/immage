// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! What Auto Cull remembers of the user's reviews, for `cull_learn.rs`: one example per reviewed set, in a single file
//! (`<runtime>/cull/learning.json`) kept apart from the sessions, so running a folder again does not forget what was
//! learned from it. An example holds numbers only (the measurements of each frame and which frame was best), no paths
//! or names. Marking a set reviewed writes its example, whether or not any photo was changed; undoing the review, or
//! changing the set afterwards, takes it out again, so an unreviewed set is never read as agreement.
use crate::cull_learn::{features, version, Example, MAX_SETS};
use crate::cull_review::{CullSet, SetOrigin};
use crate::cull_store::{CullDecision, CullSession};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

const FILE: &str = "learning.json";
const FILE_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Default)]
struct File {
    version: u32,
    examples: Vec<Example>,
}

fn file(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

/// The logged examples; none when there is no file, and none (with a line in the log) when it cannot be read.
pub fn load(dir: &Path) -> Vec<Example> {
    let Ok(bytes) = std::fs::read(file(dir)) else { return Vec::new() };
    match serde_json::from_slice::<File>(&bytes) {
        Ok(f) if f.version == FILE_VERSION => f.examples,
        Ok(f) => {
            eprintln!("[cull] the learning log is of version {}, not {FILE_VERSION}: not read", f.version);
            Vec::new()
        }
        Err(e) => {
            eprintln!("[cull] the learning log could not be read: {e}");
            Vec::new()
        }
    }
}

fn save(dir: &Path, examples: Vec<Example>) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec(&File { version: FILE_VERSION, examples }).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file(dir)).map_err(|e| e.to_string())
}

/// Forgets everything. Returns how many examples there were.
pub fn clear(dir: &Path) -> Result<usize, String> {
    let n = load(dir).len();
    match std::fs::remove_file(file(dir)) {
        Ok(()) => Ok(n),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e.to_string()),
    }
}

/// Replaces what a session contributed: its earlier examples go, and so does any example of the same set (key) from
/// another session, then `fresh` is added. The oldest are dropped past `MAX_SETS`.
pub fn sync(dir: &Path, session: i64, fresh: Vec<Example>) -> Result<(), String> {
    let mut examples = load(dir);
    let before = examples.len();
    examples.retain(|e| e.session != session && !fresh.iter().any(|f| f.key == e.key));
    if fresh.is_empty() && examples.len() == before {
        return Ok(());
    }
    examples.extend(fresh);
    if examples.len() > MAX_SETS {
        examples.sort_by_key(|e| e.at);
        examples.drain(..examples.len() - MAX_SETS);
    }
    save(dir, examples)
}

/// The examples a session's reviewed sets make. A set counts when it is reviewed, has two frames or more, and the
/// planner's best and the user's best can both be told.
pub fn examples_of(session: &CullSession, decisions: &[CullDecision], sets: &[CullSet], at: i64) -> Vec<Example> {
    let mut out = Vec::new();
    for set in sets.iter().filter(|s| s.reviewed) {
        let members: Vec<&CullDecision> = decisions.iter().filter(|d| d.group == Some(set.id)).collect();
        if members.len() < 2 {
            continue;
        }
        // a merged or split set has no single planner's pick unless a member still carries one
        let planned = members.iter().position(|d| d.proposed_best);
        let chosen = members.iter().position(|d| d.best);
        let (Some(planned), Some(chosen)) = (planned, chosen) else { continue };
        if set.origin != SetOrigin::Auto && members.iter().filter(|d| d.proposed_best).count() != 1 {
            continue;
        }
        let mut paths: Vec<&str> = members.iter().map(|d| d.path.as_str()).collect();
        paths.sort_unstable();
        let mut hash = Sha256::new();
        hash.update(session.scope_key.as_bytes());
        for p in paths {
            hash.update([0]);
            hash.update(p.as_bytes());
        }
        let key: String = hash.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect();
        out.push(Example {
            key,
            session: session.id,
            at,
            version: version(),
            merit: members.iter().map(|d| d.reading.ranked(session.settings.focus())).collect(),
            x: members.iter().map(|d| features(&d.reading)).collect(),
            planned,
            chosen,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example(key: &str, session: i64, at: i64) -> Example {
        Example { key: key.into(), session, at, version: version(), merit: vec![0.2, 0.4], x: vec![[0.0; 7]; 2], planned: 1, chosen: 0 }
    }

    #[test]
    fn examples_round_trip_and_a_missing_or_broken_file_is_empty() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(dir.path()).is_empty());
        sync(dir.path(), 1, vec![example("a", 1, 10), example("b", 1, 11)]).unwrap();
        assert_eq!(load(dir.path()), vec![example("a", 1, 10), example("b", 1, 11)]);
        std::fs::write(dir.path().join(FILE), b"{ not json").unwrap();
        assert!(load(dir.path()).is_empty());
    }

    #[test]
    fn a_session_rewrites_only_its_own_examples_and_the_same_set_is_kept_once() {
        let dir = tempfile::tempdir().unwrap();
        sync(dir.path(), 1, vec![example("a", 1, 10), example("b", 1, 10)]).unwrap();
        sync(dir.path(), 2, vec![example("c", 2, 20)]).unwrap();
        // session 1 un-reviews set b: only a stays of its examples, session 2's is untouched
        sync(dir.path(), 1, vec![example("a", 1, 30)]).unwrap();
        let keys: Vec<String> = load(dir.path()).into_iter().map(|e| e.key).collect();
        assert_eq!(keys, vec!["c", "a"]);
        // a later session reviewing the same set (same key) replaces the earlier example
        sync(dir.path(), 3, vec![example("a", 3, 40)]).unwrap();
        let all = load(dir.path());
        assert_eq!(all.iter().filter(|e| e.key == "a").count(), 1);
        assert_eq!(all.iter().find(|e| e.key == "a").unwrap().session, 3);
    }

    #[test]
    fn running_a_folder_again_does_not_forget_what_was_learned_from_it() {
        // the log is its own file: no session deletion or pruning touches it
        let dir = tempfile::tempdir().unwrap();
        sync(dir.path(), 1, vec![example("a", 1, 10)]).unwrap();
        // another session syncing with nothing to add leaves the log alone
        sync(dir.path(), 2, vec![]).unwrap();
        assert_eq!(load(dir.path()).len(), 1);
    }

    #[test]
    fn the_log_is_capped_and_the_oldest_go_first() {
        let dir = tempfile::tempdir().unwrap();
        let many: Vec<Example> = (0..MAX_SETS as i64 + 10).map(|i| example(&format!("k{i}"), 1, i)).collect();
        sync(dir.path(), 1, many).unwrap();
        let kept = load(dir.path());
        assert_eq!(kept.len(), MAX_SETS);
        assert!(kept.iter().all(|e| e.at >= 10));
    }

    #[test]
    fn clearing_forgets_everything() {
        let dir = tempfile::tempdir().unwrap();
        sync(dir.path(), 1, vec![example("a", 1, 10)]).unwrap();
        assert_eq!(clear(dir.path()).unwrap(), 1);
        assert!(load(dir.path()).is_empty());
        assert_eq!(clear(dir.path()).unwrap(), 0);
    }
}
