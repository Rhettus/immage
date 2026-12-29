// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Local review examples. Inactive captures can be restored by history until
//! Forget or the retention limit removes them.
use crate::cull_learn::{features, version, Example, MAX_SETS};
use crate::cull_review::Light;
use crate::cull_store::{CullDecision, CullSession};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::path::Path;

const FILE: &str = "learning.sqlite";
const LEGACY_FILE: &str = "learning.json";
const BACKUP_FORMAT: u32 = 1;
pub const MAX_BACKUP_BYTES: u64 = 64 << 20;

#[derive(Serialize, Deserialize)]
struct Backup {
    format: u32,
    examples: Vec<Example>,
}

pub enum Delta {
    Capture { token: String, generation: i64, example: Example },
    Activate { token: String, active: bool },
}

fn open(dir: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let db = Connection::open(dir.join(FILE)).map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_millis(500)).map_err(|e| e.to_string())?;
    db.pragma_update(None, "secure_delete", true).map_err(|e| e.to_string())?;
    if db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0)).map_err(|e| e.to_string())? == 0 {
        db.execute_batch(
            "BEGIN IMMEDIATE;
             CREATE TABLE IF NOT EXISTS learning_state (id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL);
             INSERT OR IGNORE INTO learning_state VALUES (1, 0);
             CREATE TABLE IF NOT EXISTS learning_examples (
                 ordinal INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, set_key TEXT NOT NULL,
                 active INTEGER NOT NULL, example TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS learning_set ON learning_examples (set_key, active, ordinal);
             PRAGMA user_version = 1;
             COMMIT;",
        ).map_err(|e| e.to_string())?;
    }
    Ok(db)
}

fn open_existing(dir: &Path, timeout: std::time::Duration) -> Result<Option<Connection>, String> {
    let path = dir.join(FILE);
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    db.busy_timeout(timeout).map_err(|e| e.to_string())?;
    let initialized = db.query_row(
        "SELECT 1 FROM sqlite_schema WHERE name = 'learning_state'", [], |_| Ok(()),
    ).optional().map_err(|e| e.to_string())?.is_some();
    Ok(initialized.then_some(db))
}

pub fn generation(dir: &Path) -> Result<i64, String> {
    open_existing(dir, std::time::Duration::ZERO)?.as_ref().map_or(Ok(0), read_generation)
}

fn read_generation(db: &Connection) -> Result<i64, String> {
    db.query_row("SELECT generation FROM learning_state WHERE id = 1", [], |row| row.get(0))
        .map_err(|e| e.to_string())
}

pub fn load(dir: &Path) -> Result<Vec<Example>, String> {
    let Some(db) = open_existing(dir, std::time::Duration::from_millis(500))? else { return Ok(Vec::new()) };
    active_examples(&db)
}

fn active_examples(db: &Connection) -> Result<Vec<Example>, String> {
    let mut statement = db.prepare(
        "SELECT example FROM learning_examples WHERE ordinal IN (
             SELECT MAX(ordinal) FROM learning_examples WHERE active = 1 GROUP BY set_key
         ) ORDER BY ordinal DESC LIMIT ?1",
    ).map_err(|e| e.to_string())?;
    let rows = statement.query_map([MAX_SETS as i64], |row| row.get::<_, String>(0)).map_err(|e| e.to_string())?;
    rows.map(|row| {
        let json = row.map_err(|e| e.to_string())?;
        serde_json::from_str(&json).map_err(|e| e.to_string())
    }).collect()
}

pub fn apply(dir: &Path, deltas: Vec<Delta>) -> Result<(), String> {
    let mut db = open(dir)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let current = read_generation(&tx)?;
    for delta in deltas {
        match delta {
            Delta::Capture { token, generation, example } if current == generation => {
                let json = serde_json::to_string(&example).map_err(|e| e.to_string())?;
                tx.execute(
                    "INSERT OR IGNORE INTO learning_examples (token, set_key, active, example) VALUES (?1, ?2, 1, ?3)",
                    params![token, example.key, json],
                ).map_err(|e| e.to_string())?;
            }
            Delta::Capture { .. } => {}
            Delta::Activate { token, active } => {
                tx.execute("UPDATE learning_examples SET active = ?2 WHERE token = ?1", params![token, active])
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    // Keep recent captures for undo/redo as well as the newest active examples.
    tx.execute(
        "DELETE FROM learning_examples WHERE ordinal < (
             SELECT ordinal FROM learning_examples ORDER BY ordinal DESC LIMIT 1 OFFSET ?1
         ) AND ordinal NOT IN (
             SELECT MAX(ordinal) FROM learning_examples WHERE active = 1 GROUP BY set_key
             ORDER BY MAX(ordinal) DESC LIMIT ?2
         )",
        params![MAX_SETS as i64 - 1, MAX_SETS as i64],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub fn clear(dir: &Path) -> Result<u32, String> {
    // The experimental JSON format did not preserve an independent baseline.
    match std::fs::remove_file(dir.join(LEGACY_FILE)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    let mut db = open(dir)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    let count: u32 = tx.query_row(
        "SELECT COUNT(DISTINCT set_key) FROM learning_examples WHERE active = 1", [], |row| row.get(0),
    ).map_err(|e| e.to_string())?;
    reset(&tx)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(count)
}

fn reset(db: &Connection) -> Result<(), String> {
    db.execute("DELETE FROM learning_examples", []).map_err(|e| e.to_string())?;
    db.execute("UPDATE learning_state SET generation = generation + 1 WHERE id = 1", []).map_err(|e| e.to_string())?;
    Ok(())
}

fn portable(example: &Example, current: &str) -> bool {
    example.version == current && example.usable()
        && example.key.len() == 32 && example.key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn encode_backup(examples: &[Example]) -> Result<Option<Vec<u8>>, String> {
    let current = version();
    let examples: Vec<_> = examples.iter().filter(|e| portable(e, &current)).cloned().collect();
    if examples.is_empty() {
        return Ok(None);
    }
    let bytes = serde_json::to_vec(&Backup { format: BACKUP_FORMAT, examples }).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BACKUP_BYTES {
        return Err("Auto Cull learning backup is too large".into());
    }
    Ok(Some(bytes))
}

fn parse_backup(bytes: &[u8]) -> Result<Backup, String> {
    if bytes.len() as u64 > MAX_BACKUP_BYTES {
        return Err("Auto Cull learning backup is too large".into());
    }
    let backup: Backup = serde_json::from_slice(bytes).map_err(|e| format!("Auto Cull learning backup is damaged: {e}"))?;
    if backup.format != BACKUP_FORMAT {
        return Err("This Auto Cull learning backup requires a compatible version of Immage".into());
    }
    let current = version();
    let mut keys = HashSet::new();
    if backup.examples.is_empty() || backup.examples.len() > MAX_SETS
        || !backup.examples.iter().all(|e| portable(e, &current) && keys.insert(&e.key))
    {
        return Err("Auto Cull learning backup contains invalid or incompatible examples".into());
    }
    Ok(backup)
}

pub fn validate_backup(bytes: &[u8]) -> Result<(), String> {
    parse_backup(bytes).map(|_| ())
}

pub fn backup(dir: &Path) -> Result<Option<Vec<u8>>, String> {
    encode_backup(&load(dir)?)
}

pub fn backup_info(dir: &Path) -> Result<Option<u64>, String> {
    backup(dir).map(|bytes| bytes.map(|bytes| bytes.len() as u64))
}

pub fn restore_backup(dir: &Path, bytes: &[u8], pre: &Path) -> Result<(), String> {
    let backup = parse_backup(bytes)?;
    let mut db = open(dir)?;
    let previous = active_examples(&db)?;
    if let Some(bytes) = encode_backup(&previous)? {
        if let Some(parent) = pre.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(pre, bytes).map_err(|e| e.to_string())?;
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
    // A second process may write even though this process queued the whole
    // restore as one operation. Preserve the live data if its pre-copy changed.
    if active_examples(&tx)? != previous {
        return Err("Auto Cull learning changed during restore. Try restoring again.".into());
    }
    reset(&tx)?;
    let generation = read_generation(&tx)?;
    for (index, example) in backup.examples.into_iter().rev().enumerate() {
        let token = format!("backup:{generation}:{index}");
        let json = serde_json::to_string(&example).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO learning_examples (token, set_key, active, example) VALUES (?1, ?2, 1, ?3)",
            params![token, example.key, json],
        ).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn example_of(
    session: &CullSession, proposal: &[&CullDecision], light: &Light, group: u32, at: i64,
) -> Option<Example> {
    let members = light.members.get(&group)?;
    if !light.sets.get(&group)?.reviewed {
        return None;
    }
    let chosen = *light.best_of.get(&group)?;
    let mut eligible = Vec::with_capacity(members.len());
    let mut identities = Vec::with_capacity(members.len());
    for &i in members {
        let d = proposal[i];
        let candidate = d.learning.as_ref()?;
        if d.proposed_group != Some(group) || members.len() != candidate.group_size {
            return None;
        }
        identities.push((d.path.as_str(), d.version));
        if candidate.eligible {
            eligible.push((candidate, d, i));
        }
    }
    if eligible.len() < 2 {
        return None;
    }
    eligible.sort_by_key(|(candidate, _, _)| candidate.tie_order);
    let chosen = eligible.iter().position(|(_, _, i)| *i == chosen)?;
    let planned = eligible.iter().position(|(candidate, _, _)| candidate.baseline_best)?;
    identities.sort_unstable();
    let mut hash = Sha256::new();
    for (path, copy) in identities {
        hash.update((path.len() as u64).to_le_bytes());
        hash.update(path.as_bytes());
        hash.update(copy.to_le_bytes());
    }
    let key: String = hash.finalize().iter().take(16).map(|b| format!("{b:02x}")).collect();
    Some(Example {
        key, session: session.id, at, version: version(), planned, chosen,
        merit: eligible.iter().map(|(_, d, _)| d.merit).collect(),
        x: eligible.iter().map(|(_, d, _)| features(&d.reading)).collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    fn capture(key: &str, generation: i64) -> Delta {
        Delta::Capture {
            token: key.to_string(), generation,
            example: Example {
                key: key.to_string(), session: 1, at: 0, version: version(),
                merit: vec![0.8, 0.4], x: vec![[0.0; 7]; 2], planned: 0, chosen: 0,
            },
        }
    }

    #[test]
    fn concurrent_captures_keep_both_examples() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let gate = Barrier::new(2);
        std::thread::scope(|scope| {
            for key in ["first", "second"] {
                let gate = &gate;
                scope.spawn(move || {
                    gate.wait();
                    apply(path, vec![capture(key, 0)]).unwrap();
                });
            }
        });
        let mut keys: Vec<_> = load(path).unwrap().into_iter().map(|e| e.key).collect();
        keys.sort();
        assert_eq!(keys, ["first", "second"]);
    }

    #[test]
    fn forget_wins_on_either_side_of_a_capture_from_an_old_generation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let old = generation(path).unwrap();
        apply(path, vec![capture("before", old)]).unwrap();
        assert_eq!(clear(path).unwrap(), 1);
        apply(path, vec![capture("delayed", old), Delta::Activate { token: "before".into(), active: true }]).unwrap();
        assert!(load(path).unwrap().is_empty());

        let current = generation(path).unwrap();
        let gate = Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                gate.wait();
                apply(path, vec![capture("racing", current)]).unwrap();
            });
            gate.wait();
            clear(path).unwrap();
        });
        assert!(load(path).unwrap().is_empty());
        apply(path, vec![capture("fresh", generation(path).unwrap())]).unwrap();
        assert_eq!(load(path).unwrap().len(), 1);
    }

    fn hex_key(n: usize) -> String {
        format!("{n:032x}")
    }

    fn portable_example(n: usize, ver: &str) -> Example {
        Example {
            key: hex_key(n),
            session: 1,
            at: n as i64,
            version: ver.to_string(),
            merit: vec![0.8, 0.4],
            x: vec![[0.1; 7], [0.2; 7]],
            planned: 0,
            chosen: 1,
        }
    }

    #[test]
    fn backup_rejects_damaged_wrong_format_duplicate_key_and_other_version() {
        let cur = version();
        let valid = portable_example(1, &cur);

        assert!(parse_backup(b"{not json").is_err());

        let wrong_fmt = serde_json::to_vec(&Backup { format: BACKUP_FORMAT + 1, examples: vec![valid.clone()] }).unwrap();
        assert!(parse_backup(&wrong_fmt).is_err());

        let empty = serde_json::to_vec(&Backup { format: BACKUP_FORMAT, examples: vec![] }).unwrap();
        assert!(parse_backup(&empty).is_err());

        let dup = serde_json::to_vec(&Backup { format: BACKUP_FORMAT, examples: vec![valid.clone(), valid.clone()] }).unwrap();
        assert!(parse_backup(&dup).is_err());

        let other_ver = serde_json::to_vec(&Backup { format: BACKUP_FORMAT, examples: vec![portable_example(2, "0.0-old")] }).unwrap();
        assert!(parse_backup(&other_ver).is_err());

        let mut bad_key = valid.clone();
        bad_key.key = "not-a-32-hex-key".into();
        let bad_key_bytes = serde_json::to_vec(&Backup { format: BACKUP_FORMAT, examples: vec![bad_key] }).unwrap();
        assert!(parse_backup(&bad_key_bytes).is_err());

        // Valid backup restores and writes the prior active set to `pre`.
        let dir = tempfile::tempdir().unwrap();
        let pre = dir.path().join("pre-restore.json");
        let gen0 = generation(dir.path()).unwrap();
        apply(dir.path(), vec![Delta::Capture { token: "t1".into(), generation: gen0, example: portable_example(10, &cur) }]).unwrap();
        let incoming = serde_json::to_vec(&Backup { format: BACKUP_FORMAT, examples: vec![portable_example(20, &cur)] }).unwrap();
        restore_backup(dir.path(), &incoming, &pre).unwrap();
        assert!(pre.is_file(), "pre-restore backup should be written");
        let loaded = load(dir.path()).unwrap();
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].key, hex_key(20));
    }

    #[test]
    fn retention_prunes_past_max_sets_and_activate_toggles_visibility() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let gen0 = generation(path).unwrap();
        let total = MAX_SETS + 5;
        let deltas: Vec<Delta> = (0..total)
            .map(|i| Delta::Capture {
                token: format!("tok-{i}"),
                generation: gen0,
                example: portable_example(i + 1, &version()),
            })
            .collect();
        apply(path, deltas).unwrap();
        let loaded = load(path).unwrap();
        assert_eq!(loaded.len(), MAX_SETS);
        assert!(loaded.iter().any(|e| e.key == hex_key(total)));
        assert!(!loaded.iter().any(|e| e.key == hex_key(1)));

        // Deactivate newest token, then reactivate it.
        let newest = format!("tok-{}", total - 1);
        apply(path, vec![Delta::Activate { token: newest.clone(), active: false }]).unwrap();
        assert!(!load(path).unwrap().iter().any(|e| e.key == hex_key(total)));
        apply(path, vec![Delta::Activate { token: newest, active: true }]).unwrap();
        assert!(load(path).unwrap().iter().any(|e| e.key == hex_key(total)));
    }
}
