// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! `faces.sqlite`: the faces found in the user's photos, who they were named as, and how the
//! unnamed ones group. This is biometric data and lives only here, in the app's data folder.
//!
//! A photo is its path and original fingerprint (as in tags.sqlite); a changed file or a new model
//! version makes its faces stale and the photo is scanned again. A scan keeps what the user decided:
//! a new face that overlaps (IoU >= 0.5) a reviewed one of the same photo inherits its person and
//! state. Every change returns an undo entry that restores the rows it touched.
//! A name the user gave is never dropped by a scan, a failed scan or the Accelerator's sync: it waits in
//! `kept_answers` until its face is seen again. Photos Immage moves or renames take their rows along (`move_photos`).
//! RAW+JPG companions (same folder and stem) are scanned once: the second file's faces are copies
//! (`companion_of`), and a review decision on one face is applied to its twin in the companion. Two files
//! scanned at the same moment each find their own faces; the second write links them (`put_scan_at`).
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

pub const SCHEMA_VERSION: i64 = 8;
pub const MAX_NAME: usize = 80;
const UNDO_DEPTH: usize = 20;

/// One migration per schema version; `LADDER[i]` takes the database from version i to i + 1.
const LADDER: &[&str] = &["
CREATE TABLE photos (
    path TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    model TEXT NOT NULL,
    scanned_at INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'done',
    error TEXT,
    companion_of TEXT
);
CREATE TABLE people (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','ignored','merged')),
    merged_into INTEGER,
    cover_face_id INTEGER,
    cover_manual INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX people_name ON people(name COLLATE NOCASE) WHERE state = 'active';
CREATE TABLE faces (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL REFERENCES photos(path) ON DELETE CASCADE,
    x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
    score REAL NOT NULL,
    lm BLOB NOT NULL,
    frontal REAL NOT NULL,
    roll REAL NOT NULL,
    aligned INTEGER NOT NULL,
    emb BLOB NOT NULL,
    model TEXT NOT NULL,
    person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
    state TEXT NOT NULL DEFAULT 'unreviewed' CHECK (state IN ('unreviewed','confirmed','rejected')),
    suggested_person INTEGER,
    suggested_sim REAL,
    cluster_id INTEGER,
    CHECK (x >= 0 AND y >= 0 AND w > 0 AND h > 0 AND x + w <= 1.0001 AND y + h <= 1.0001)
);
CREATE INDEX faces_path ON faces(path);
CREATE INDEX faces_person ON faces(person_id);
CREATE INDEX faces_cluster ON faces(cluster_id);
CREATE TABLE person_rejections (
    face_id INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL,
    PRIMARY KEY (face_id, person_id)
) WITHOUT ROWID;
CREATE TABLE clusters (
    id INTEGER PRIMARY KEY,
    rep_face_id INTEGER NOT NULL,
    size INTEGER NOT NULL
);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
", "
-- the user's answers about pairs: groups are recomputed, so a group pair is remembered by faces of each
CREATE TABLE groups_not_same (
    face_a INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
    face_b INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
    PRIMARY KEY (face_a, face_b)
) WITHOUT ROWID;
CREATE TABLE face_links (
    face_a INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
    face_b INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
    PRIMARY KEY (face_a, face_b)
) WITHOUT ROWID;
CREATE TABLE people_not_same (
    person_a INTEGER NOT NULL,
    person_b INTEGER NOT NULL,
    PRIMARY KEY (person_a, person_b)
) WITHOUT ROWID;
", "
-- the shot a file belongs to (shot_key), so counts are of photos and not of files
ALTER TABLE photos ADD COLUMN shot TEXT;
CREATE INDEX photos_shot ON photos(shot);
", "
-- the eye verdict of a face (faces_eyes.rs): the worse eye's probability of being open, the label (open, semi,
-- closed, or unknown when the face cannot be judged) and the eye model that made it; NULL until computed
ALTER TABLE faces ADD COLUMN eye_open REAL;
ALTER TABLE faces ADD COLUMN eye_state TEXT;
ALTER TABLE faces ADD COLUMN eye_model TEXT;
", "
-- a person's permanent id: what saved filters keep, never reused (row ids can be, after a delete or a restore)
ALTER TABLE people ADD COLUMN uid TEXT;
UPDATE people SET uid = lower(hex(randomblob(16))) WHERE uid IS NULL;
CREATE UNIQUE INDEX people_uid ON people(uid);
", "
-- the unlikely faces (faces_doubt.rs): the SFace embedding's length before normalising (NULL = unknown), whether
-- the last grouping set the face aside, and whether the user restored it (never set aside again)
ALTER TABLE faces ADD COLUMN strength REAL;
ALTER TABLE faces ADD COLUMN doubt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE faces ADD COLUMN vouched INTEGER NOT NULL DEFAULT 0;
", "
-- CLIP person share synced from Immage Accelerator (0..1, NULL when unknown or read locally from search.sqlite)
ALTER TABLE photos ADD COLUMN person_share REAL;
", "
-- the names the user gave whose face or photo is gone for now (a scan missed the face, the Accelerator reported the
-- photo deleted): given back when the face is seen again (`give_back`). `path` is empty when another photo took the
-- place, `face_id` is the id the face had (an undo knows it by that)
CREATE TABLE kept_answers (
    id INTEGER PRIMARY KEY,
    face_id INTEGER NOT NULL,
    path TEXT NOT NULL,
    name TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    width INTEGER NOT NULL, height INTEGER NOT NULL,
    x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
    emb BLOB NOT NULL,
    model TEXT NOT NULL,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kept_at INTEGER NOT NULL
);
CREATE INDEX kept_face ON kept_answers(face_id);
CREATE INDEX kept_path ON kept_answers(path);
CREATE INDEX kept_fingerprint ON kept_answers(fingerprint);
CREATE INDEX kept_person ON kept_answers(person_id);
CREATE INDEX photos_fingerprint ON photos(fingerprint);
"];

/// A face set aside as doubtful and hidden for it: naming it or a "not a face" answer overrules the grouping.
macro_rules! hidden_doubtful {
    () => {
        "(doubt=1 AND state='unreviewed' AND person_id IS NULL)"
    };
}
const HIDDEN_DOUBTFUL: &str = hidden_doubtful!();

/// The shot a file belongs to: its folder (a trailing `Processed` folder is the folder it was made from) and its
/// file name without extension, lower case. A RAW, its JPG and the same-named copy in `Processed/` are one shot;
/// a derivative with another name (`IMG_1-edit.jpg`) is not matched, since nothing says it is the same shot.
pub fn shot_key(path: &str) -> String {
    let p = Path::new(path);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
    let mut dir = p.parent().unwrap_or(Path::new(""));
    if dir.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("processed")) {
        dir = dir.parent().unwrap_or(dir);
    }
    format!("{}/{}", dir.to_string_lossy(), stem)
}

/// A consistent copy of a faces.sqlite at `dest` through SQLite's online backup, safe while the app has it open.
pub fn snapshot_to(src: &Path, dest: &Path) -> Result<(), String> {
    let from = Connection::open_with_flags(src, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
    from.busy_timeout(std::time::Duration::from_secs(10)).map_err(|e| e.to_string())?;
    let mut to = Connection::open(dest).map_err(|e| e.to_string())?;
    let backup = rusqlite::backup::Backup::new(&from, &mut to).map_err(|e| e.to_string())?;
    backup.run_to_completion(256, std::time::Duration::from_millis(5), None).map_err(|e| e.to_string())
}

/// Whether a file is a faces.sqlite this build can restore: a SQLite database that passes its integrity check, has the
/// People tables, and was not written by a newer Immage. Returns its schema version.
pub fn check_backup(file: &Path) -> Result<i64, String> {
    let db = Connection::open_with_flags(file, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| "not a SQLite database".to_string())?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|_| "not a SQLite database".to_string())?;
    if version > SCHEMA_VERSION {
        return Err(format!("it was made by a newer Immage (face data version {version}, this one reads {SCHEMA_VERSION})"));
    }
    if version < 1 {
        return Err("it is not face data".into());
    }
    let ok: String = db.query_row("PRAGMA integrity_check", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if ok != "ok" {
        return Err("it is damaged".into());
    }
    for table in ["photos", "faces", "people"] {
        let n: i64 = db.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?1", [table], |r| r.get(0)).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("it has no {table} table"));
        }
    }
    Ok(version)
}

/// Puts a checked backup into the live faces.sqlite through the online backup (the app may have it open: its next read sees
/// the restored pages), then brings an older schema up to date.
pub fn restore_into(staged: &Path, live: &Path) -> Result<(), String> {
    check_backup(staged)?;
    {
        let from = Connection::open_with_flags(staged, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| e.to_string())?;
        let mut to = Connection::open(live).map_err(|e| e.to_string())?;
        to.busy_timeout(std::time::Duration::from_secs(10)).map_err(|e| e.to_string())?;
        let backup = rusqlite::backup::Backup::new(&from, &mut to).map_err(|e| e.to_string())?;
        backup.run_to_completion(256, std::time::Duration::from_millis(5), None).map_err(|e| e.to_string())?;
    }
    // a store of an older version is migrated now: the open app does not do it again. The folders another
    // computer (or an earlier day) asked to scan are not asked for here, and its pictures are not this one's
    let store = FaceStore::open(live)?;
    store.forget_after_restore()
}

pub struct FaceStore {
    db: Mutex<Connection>,
    /// Bumped by `delete_all` while it holds the connection: a scan that read an older epoch may not write.
    epoch: std::sync::atomic::AtomicU64,
    undo: Mutex<Vec<Undo>>,
    path: Option<std::path::PathBuf>,
    /// Named faces a re-scan found again / did not find again, since this process started (the orientation migration reports them).
    kept: std::sync::atomic::AtomicU64,
    lost: std::sync::atomic::AtomicU64,
}

/// A face as the scan produces it.
#[derive(Debug, Clone)]
pub struct NewFace {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub score: f32,
    pub lm: [f32; 10],
    pub frontal: f32,
    pub roll: f32,
    pub aligned: bool,
    pub emb: Vec<f32>,
    /// The embedding's length before normalising (SFace only).
    pub strength: Option<f32>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct FaceRow {
    pub id: i64,
    pub path: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub score: f32,
    pub frontal: f32,
    pub person_id: Option<i64>,
    pub state: String,
    pub suggested_person: Option<i64>,
    pub suggested_sim: Option<f32>,
    pub cluster_id: Option<i64>,
    /// Set aside as probably no face, and nobody has said otherwise.
    pub doubtful: bool,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct PersonRow {
    pub id: i64,
    /// The permanent id saved filters keep (row ids can be given again after a delete or a restore).
    pub uid: String,
    pub name: String,
    pub state: String,
    pub faces: u32,
    pub photos: u32,
    pub cover_face_id: Option<i64>,
    pub cover_manual: bool,
    /// Unreviewed faces the analysis suggests for this person.
    pub suggestions: u32,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct ClusterRow {
    pub id: i64,
    pub rep_face_id: i64,
    pub size: u32,
    /// The photos (shots) the group's faces are in.
    pub photos: u32,
    /// Up to four faces of the group for a collage, the representative first.
    pub members: Vec<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
pub struct FaceTotals {
    pub photos: u32,
    pub faces: u32,
    pub people: u32,
    pub unreviewed: u32,
    pub groups: u32,
    pub suggestions: u32,
    /// Unreviewed faces nobody is suggested for and no group holds (the loose ones).
    pub unknown: u32,
    /// Faces marked "not a face" or set aside as doubtful (the Ignored section).
    pub ignored_faces: u32,
    /// People who were removed and can be restored.
    pub ignored_people: u32,
    /// Photos the scan gave up on (could not be read).
    pub failed_photos: u32,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct ModelCount {
    pub model: String,
    pub faces: u32,
}
#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct StoreStats {
    /// Files scanned, and the photos (shots) they make up.
    pub files: u32,
    pub photos: u32,
    pub faces: u32,
    pub people: u32,
    pub ignored_people: u32,
    pub groups: u32,
    pub unassigned: u32,
    pub rejected: u32,
    pub failed: u32,
    pub db_bytes: u64,
    /// Faces per model version stored (more than one while a recognizer change is being re-scanned).
    pub models: Vec<ModelCount>,
}

/// The photos of a person (confirmed first), one page of them and the total.
#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct PersonPhotos {
    pub paths: Vec<String>,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct EyePair {
    pub left_open: f32,
    pub right_open: f32,
}

/// A face of one photo for the editor's overlay. The box is in the picture's displayed orientation
/// (faces are found on the oriented picture) and does not follow crops or rotations made in the editor.
#[derive(Debug, Clone, PartialEq, serde::Serialize, specta::Type)]
pub struct PhotoFace {
    pub face: i64,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub person: Option<i64>,
    pub name: Option<String>,
    /// "confirmed", "suggested", "unassigned" or "rejected"
    pub state: String,
    pub detector_confidence: f32,
    /// Only with the optional eye model, which this read never runs (`faces_eye_state` does).
    pub eyes: Option<EyePair>,
}

/// Which photos a People filter allows: `allow` (when the filter names a positive condition) and `deny`.
#[derive(Debug, Clone, Default)]
pub struct PathSets {
    pub allow: Option<std::collections::HashSet<String>>,
    pub deny: std::collections::HashSet<String>,
}
impl PathSets {
    pub fn passes(&self, path: &str) -> bool {
        self.allow.as_ref().is_none_or(|a| a.contains(path)) && !self.deny.contains(path)
    }
}

/// One side of a suggested pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Side {
    Group { id: i64 },
    Person { id: i64 },
}

/// The pairs the suggestions skip, by current group and person ids (each pair ordered low, high).
#[derive(Debug, Clone, Default)]
pub struct Skips {
    pub groups: std::collections::HashSet<(i64, i64)>,
    pub people: std::collections::HashSet<(i64, i64)>,
    /// (group, person): the user said the group is not them.
    pub group_person: std::collections::HashSet<(i64, i64)>,
}

/// An unnamed face with what the grouping judges it by: size in pixels of the analysed picture, detector confidence, how frontal.
#[derive(Debug, Clone)]
pub struct Unnamed {
    pub id: i64,
    pub emb: Vec<f32>,
    /// People the user said this face is not.
    pub skip: Vec<i64>,
    pub px: f32,
    pub score: f32,
    pub frontal: f32,
    pub strength: Option<f32>,
    /// The user restored it: never set aside as doubtful.
    pub vouched: bool,
}

/// An unnamed face the grouping may set aside, with the files whose CLIP vector can speak for its photo.
#[derive(Debug, Clone, PartialEq)]
pub struct Doubtable {
    pub id: i64,
    /// (path, fingerprint) of each file of the shot, the mirrored one first: a pair's faces share one answer.
    pub files: Vec<(String, String)>,
    /// Precomputed CLIP person share (0..1) synced from Immage Accelerator, if available.
    pub person_share: Option<f32>,
}

/// Where a list of faces comes from.
#[derive(Debug, Clone, PartialEq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FaceFilter {
    Person { id: i64 },
    Cluster { id: i64 },
    /// Unreviewed faces suggested for this person.
    Suggested { id: i64 },
    /// Unreviewed faces with no suggestion and no group.
    Unknown,
    Photo { path: String },
    /// Faces marked "not a face", then those set aside as doubtful.
    Ignored,
}

#[derive(Debug, Clone)]
struct FaceState {
    id: i64,
    person_id: Option<i64>,
    state: String,
    suggested_person: Option<i64>,
    suggested_sim: Option<f64>,
    cluster_id: Option<i64>,
    doubt: i64,
    vouched: i64,
}
#[derive(Debug, Clone)]
struct PersonState {
    id: i64,
    name: String,
    state: String,
    merged_into: Option<i64>,
    cover_face_id: Option<i64>,
    cover_manual: i64,
}
/// What one change touched, before it: restoring these rows undoes it.
#[derive(Debug, Clone, Default)]
pub struct Undo {
    pub label: String,
    faces: Vec<FaceState>,
    people: Vec<PersonState>,
    rejections_added: Vec<(i64, i64)>,
    rejections_removed: Vec<(i64, i64)>,
    created_person: Option<i64>,
    /// Group rows as they were (id, representative, size), put back by an undo.
    clusters: Vec<(i64, i64, i64)>,
    links_added: Vec<(i64, i64)>,
    groups_not_same_added: Vec<(i64, i64)>,
    people_not_same_added: Vec<(i64, i64)>,
}

/// The `meta` key of how far the Accelerator's changes were read (`morf_faces.rs`). Missing: read them all again.
pub const ACCEL_SEQ: &str = "accel_faces_seq";

/// A photo whose file Immage moved: its old and new path, and the new file's stamp (`cache::stamp`).
#[derive(Debug, Clone)]
pub struct PhotoMove {
    pub from: String,
    pub to: String,
    pub stamp: Option<String>,
}

/// A photo's file name as `kept_answers` compares it.
fn file_name(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// Whether two fingerprints are of one file: the size, and the time to the second. A file on this computer is
/// "size:nanoseconds" (`cache::stamp`), one from the Accelerator "accel:seconds:size". An empty one says nothing.
fn same_file(a: &str, b: &str) -> bool {
    fn parts(f: &str) -> Option<(u64, u128)> {
        match f.strip_prefix("accel:") {
            Some(rest) => rest.split_once(':').and_then(|(t, size)| Some((size.parse().ok()?, t.parse().ok()?))),
            None => f.split_once(':').and_then(|(size, t)| Some((size.parse().ok()?, t.parse::<u128>().ok()? / 1_000_000_000))),
        }
    }
    !a.is_empty() && (a == b || (a.starts_with("accel:") != b.starts_with("accel:") && parts(a).is_some_and(|x| parts(b) == Some(x))))
}

/// How alike two faces in one place must be to be the same face when the file is not known to be the same: far above
/// what two people reach, as the same face in the same picture is nearly identical.
const SAME_PICTURE_FACE: f32 = 0.6;

fn emb_blob(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}
pub fn emb_from(b: &[u8]) -> Vec<f32> {
    b.as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn clean_name(name: &str) -> Result<String, String> {
    let n: String = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if n.is_empty() || n.chars().count() > MAX_NAME || n.chars().any(char::is_control) {
        return Err(format!("A name needs 1 to {MAX_NAME} characters"));
    }
    Ok(n)
}

pub(crate) fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

fn face_from(r: &rusqlite::Row) -> rusqlite::Result<FaceRow> {
    Ok(FaceRow {
        id: r.get(0)?,
        path: r.get(1)?,
        x: r.get(2)?,
        y: r.get(3)?,
        w: r.get(4)?,
        h: r.get(5)?,
        score: r.get(6)?,
        frontal: r.get(7)?,
        person_id: r.get(8)?,
        state: r.get(9)?,
        suggested_person: r.get(10)?,
        suggested_sim: r.get::<_, Option<f64>>(11)?.map(|v| v as f32),
        cluster_id: r.get(12)?,
        doubtful: r.get(13)?,
    })
}
const FACE_COLS: &str = concat!("id,path,x,y,w,h,score,frontal,person_id,state,suggested_person,suggested_sim,cluster_id,", hidden_doubtful!());

fn iou(a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)) -> f64 {
    let iw = ((a.0 + a.2).min(b.0 + b.2) - a.0.max(b.0)).max(0.0);
    let ih = ((a.1 + a.3).min(b.1 + b.3) - a.1.max(b.1)).max(0.0);
    let inter = iw * ih;
    let union = a.2 * a.3 + b.2 * b.3 - inter;
    if union <= 0.0 {
        0.0
    } else {
        inter / union
    }
}

/// How much two boxes overlap (IoU) to be the same face, in another scan or in the other file of the shot.
const SAME_FACE: f64 = 0.5;

/// A cluster or person id with the embeddings of its faces.
pub type Members = Vec<(i64, Vec<Vec<f32>>)>;

impl FaceStore {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let db = Connection::open(path).map_err(|e| e.to_string())?;
        Self::from_connection(db).map(|s| FaceStore { path: Some(path.to_path_buf()), ..s })
    }
    pub fn from_connection(mut db: Connection) -> Result<Self, String> {
        db.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e| e.to_string())?;
        let _ = db.pragma_update(None, "journal_mode", "WAL");
        let _ = db.pragma_update(None, "synchronous", "NORMAL");
        // deleted names and faces are overwritten, not left in free pages
        db.pragma_update(None, "secure_delete", true).map_err(|e| e.to_string())?;
        db.pragma_update(None, "foreign_keys", true).map_err(|e| e.to_string())?;
        let mut version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if version > SCHEMA_VERSION {
            return Err("faces.sqlite was written by a newer Immage".into());
        }
        // each step under the write lock, with the version read again inside it: another connection (the command line,
        // or a second open of a new file) may have taken the store a step further meanwhile
        while (version as usize) < LADDER.len() {
            db.execute_batch("BEGIN IMMEDIATE;").map_err(|e| e.to_string())?;
            let now: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
            if now != version {
                db.execute_batch("ROLLBACK;").map_err(|e| e.to_string())?;
                version = now;
                continue;
            }
            if let Err(e) = db.execute_batch(&format!("{} PRAGMA user_version = {}; COMMIT;", LADDER[version as usize], version + 1)) {
                let _ = db.execute_batch("ROLLBACK;");
                return Err(e.to_string());
            }
            version += 1;
        }
        // files scanned before shots were recorded get theirs now
        {
            let mut q = db.prepare("SELECT path FROM photos WHERE shot IS NULL").map_err(|e| e.to_string())?;
            let paths: Vec<String> = q.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?.collect::<Result<_, _>>().map_err(|e| e.to_string())?;
            drop(q);
            for p in paths {
                db.execute("UPDATE photos SET shot=?2 WHERE path=?1", params![p, shot_key(&p)]).map_err(|e| e.to_string())?;
            }
        }
        // photos whose faces are in the displayed orientation (every scan since the RAW preview rotation fix writes one;
        // the rows of earlier scans of RAW files may hold faces of the unturned preview, see `rotate_photo`)
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS rot_done (path TEXT PRIMARY KEY) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS faces_suggested ON faces(suggested_person) WHERE suggested_person IS NOT NULL;
             CREATE INDEX IF NOT EXISTS photos_companion ON photos(companion_of) WHERE companion_of IS NOT NULL;",
        )
        .map_err(|e| e.to_string())?;
        Self::link_stored_pairs(&mut db)?;
        Ok(Self { db: Mutex::new(db), epoch: Default::default(), undo: Mutex::new(Vec::new()), path: None, kept: Default::default(), lost: Default::default() })
    }
    pub(crate) fn db(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.db.lock().map_err(|_| "face store lock poisoned".to_string())
    }
    #[cfg(test)]
    pub fn schema_version(&self) -> Result<i64, String> {
        self.db()?.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())
    }

    // ---- scanning ---------------------------------------------------------------

    pub fn is_current(&self, path: &str, fingerprint: &str, model: &str) -> Result<bool, String> {
        self.db()?
            .query_row("SELECT 1 FROM photos WHERE path=?1 AND fingerprint=?2 AND model=?3", params![path, fingerprint, model], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
            .map_err(|e| e.to_string())
    }

    /// The photo of the same folder and stem that was scanned already (a RAW and its JPG), with
    /// the same picture shape, if any.
    pub fn companion(&self, path: &str, width: u32, height: u32, model: &str) -> Result<Option<String>, String> {
        Self::companion_in(&*self.db()?, path, width, height, model)
    }
    fn companion_in(db: &Connection, path: &str, width: u32, height: u32, model: &str) -> Result<Option<String>, String> {
        let mut q = db
            .prepare("SELECT path,width,height FROM photos WHERE shot=?1 AND path<>?2 AND model=?3 AND status='done' AND companion_of IS NULL AND fingerprint<>'' ORDER BY path")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map(params![shot_key(path), path, model], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (other, w, h) = row.map_err(|e| e.to_string())?;
            // a shot also holds the copy in `Processed/`, which is a picture of its own
            if Path::new(&other).parent() != Path::new(path).parent() {
                continue;
            }
            // the same stem but another shape is another picture; the aspect ratio must agree within 1 %
            let (a, b) = (width as f64 / height as f64, w as f64 / h as f64);
            if (a / b - 1.0).abs() < 0.01 {
                return Ok(Some(other));
            }
        }
        Ok(None)
    }

    /// Makes a stored photo mirror `primary`, with the photos that mirrored it, and gives each file of the shot the
    /// answers the user gave in another.
    fn link_companion(db: &Connection, path: &str, primary: &str) -> Result<(), String> {
        // the files of a shot, which is indexed (companion_of is not)
        let shot = shot_key(path);
        db.execute("UPDATE photos SET companion_of=?2 WHERE shot=?3 AND (path=?1 OR companion_of=?1)", params![path, primary, shot]).map_err(|e| e.to_string())?;
        let mirrors: Vec<String> = db
            .prepare("SELECT path FROM photos WHERE shot=?2 AND companion_of=?1 ORDER BY path")
            .and_then(|mut q| q.query_map([primary, shot.as_str()], |r| r.get(0)).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        for m in &mirrors {
            Self::copy_answers(db, m, primary)?;
        }
        for m in &mirrors {
            Self::copy_answers(db, primary, m)?;
        }
        Ok(())
    }

    /// What the user decided about the faces of `from`, for the same faces of `to` they have not reviewed. A person
    /// they said a face is not is not put on it.
    fn copy_answers(db: &Connection, from: &str, to: &str) -> Result<(), String> {
        type Face = (i64, (f64, f64, f64, f64), Option<i64>, String);
        let faces = |path: &str, state: &str| -> Result<Vec<Face>, String> {
            db.prepare(&format!("SELECT id,x,y,w,h,person_id,state FROM faces WHERE path=?1 AND state{state}'unreviewed' ORDER BY id"))
                .and_then(|mut q| {
                    q.query_map([path], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?), r.get(5)?, r.get(6)?))).and_then(|m| m.collect())
                })
                .map_err(|e| e.to_string())
        };
        let answered = faces(from, "<>")?;
        // a face the user restored is still unreviewed: that answer is copied on its own
        let restored: Vec<(f64, f64, f64, f64)> = db
            .prepare("SELECT x,y,w,h FROM faces WHERE path=?1 AND vouched=1")
            .and_then(|mut q| q.query_map([from], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        if !restored.is_empty() {
            for (id, bbox, _, _) in faces(to, "=")? {
                if restored.iter().any(|b| iou(*b, bbox) >= SAME_FACE) {
                    db.execute("UPDATE faces SET vouched=1,doubt=0 WHERE id=?1", [id]).map_err(|e| e.to_string())?;
                }
            }
        }
        if answered.is_empty() {
            return Ok(());
        }
        for (id, bbox, _, _) in faces(to, "=")? {
            let twin = answered.iter().map(|f| (iou(f.1, bbox), f)).filter(|(v, _)| *v >= SAME_FACE).max_by(|a, b| a.0.total_cmp(&b.0));
            let Some((_, (_, _, person, state))) = twin else { continue };
            db.execute(
                "UPDATE faces SET person_id=?2,state=?3,suggested_person=NULL,suggested_sim=NULL,cluster_id=NULL
                 WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM person_rejections WHERE face_id=?1 AND person_id=?2)",
                params![id, person, state],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Sets the names the user gave a photo's faces aside before the faces go. They come back to the photo at `at`,
    /// or, with `at` empty, only to the same file seen elsewhere.
    fn keep_answers(db: &Connection, path: &str, at: &str) -> Result<(), String> {
        db.execute(
            "INSERT INTO kept_answers(face_id,path,name,fingerprint,width,height,x,y,w,h,emb,model,person_id,kept_at)
             SELECT f.id,?2,?3,p.fingerprint,p.width,p.height,f.x,f.y,f.w,f.h,f.emb,f.model,f.person_id,?4 FROM faces f JOIN photos p ON p.path=f.path
             WHERE f.path=?1 AND f.state='confirmed' AND f.person_id IS NOT NULL",
            params![path, at, file_name(if at.is_empty() { path } else { at }), now()],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    }

    /// Gives the unanswered faces of a stored photo the names kept for it: those of its path, and those of the same
    /// file (name and fingerprint) whose photo is no longer stored. At its path the file may be another picture by now,
    /// so there a changed file must also show the same face. A name whose face has an answer by now is let go.
    fn give_back(db: &Connection, path: &str) -> Result<(), String> {
        type Box4 = (f64, f64, f64, f64);
        struct Kept {
            id: i64,
            bbox: Box4,
            emb: Vec<f32>,
            model: String,
            fingerprint: String,
            person: i64,
        }
        let Some(fingerprint) = db.query_row("SELECT fingerprint FROM photos WHERE path=?1", [path], |r| r.get::<_, String>(0)).optional().map_err(|e| e.to_string())? else {
            return Ok(());
        };
        let kept: Vec<Kept> = db
            .prepare(
                "SELECT id,x,y,w,h,emb,model,fingerprint,person_id FROM kept_answers WHERE path=?1 OR id IN (
                     SELECT k.id FROM kept_answers k WHERE ?2<>'' AND k.fingerprint=?2 AND k.name=?3 AND NOT EXISTS (SELECT 1 FROM photos o WHERE o.path=k.path))
                 ORDER BY id DESC",
            )
            .and_then(|mut q| {
                q.query_map(params![path, fingerprint, file_name(path)], |r| {
                    Ok(Kept { id: r.get(0)?, bbox: (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?), emb: emb_from(&r.get::<_, Vec<u8>>(5)?), model: r.get(6)?, fingerprint: r.get(7)?, person: r.get(8)? })
                })
                .and_then(|m| m.collect())
            })
            .map_err(|e| e.to_string())?;
        // the latest answer first
        for k in kept {
            // someone merged meanwhile is who they became
            let person = Self::merged_person(db, k.person)?;
            let same = same_file(&k.fingerprint, &fingerprint);
            // the faces in its place: (id, overlap, whether it may take the name)
            let mut there: Vec<(i64, f64, bool)> = db
                .prepare(
                    "SELECT id,x,y,w,h,emb,model,state='unreviewed' AND person_id IS NULL
                            AND NOT EXISTS (SELECT 1 FROM person_rejections WHERE face_id=faces.id AND person_id=?2) FROM faces WHERE path=?1",
                )
                .and_then(|mut q| {
                    q.query_map(params![path, person], |r| {
                        let overlap = iou((r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?), k.bbox);
                        let alike = same || (overlap >= SAME_FACE && r.get::<_, String>(6)? == k.model && {
                            let emb = emb_from(&r.get::<_, Vec<u8>>(5)?);
                            emb.len() == k.emb.len() && crate::faces_detect::cosine(&emb, &k.emb) >= SAME_PICTURE_FACE
                        });
                        Ok((r.get(0)?, if alike { overlap } else { 0.0 }, r.get(7)?))
                    })
                    .and_then(|m| m.collect())
                })
                .map_err(|e| e.to_string())?;
            there.retain(|t| t.1 >= SAME_FACE);
            if there.is_empty() {
                continue;
            }
            if let Some((face, _, _)) = there.iter().filter(|t| t.2).max_by(|a, b| a.1.total_cmp(&b.1)) {
                db.execute("UPDATE faces SET person_id=?2,state='confirmed',suggested_person=NULL,suggested_sim=NULL,cluster_id=NULL WHERE id=?1", params![face, person])
                    .map_err(|e| e.to_string())?;
                Self::refresh_cover(db, person)?;
            }
            db.execute("DELETE FROM kept_answers WHERE id=?1", [k.id]).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Deletes a photo's record and faces. Whoever had their cover picture there gets another.
    fn drop_photo(db: &Connection, path: &str) -> Result<bool, String> {
        let people: Vec<i64> = db
            .prepare("SELECT id FROM people WHERE cover_face_id IN (SELECT id FROM faces WHERE path=?1)")
            .and_then(|mut q| q.query_map([path], |r| r.get(0)).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        let gone = db.execute("DELETE FROM photos WHERE path=?1", [path]).map_err(|e| e.to_string())?;
        db.execute("DELETE FROM rot_done WHERE path=?1", [path]).map_err(|e| e.to_string())?;
        for p in people {
            Self::refresh_cover(db, p)?;
        }
        Ok(gone > 0)
    }

    /// Who a person is now: whoever they were merged into, else themselves (also when removed).
    fn merged_person(db: &Connection, mut id: i64) -> Result<i64, String> {
        for _ in 0..16 {
            let next: Option<Option<i64>> =
                db.query_row("SELECT merged_into FROM people WHERE id=?1 AND state='merged'", [id], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
            match next.flatten() {
                Some(n) => id = n,
                None => break,
            }
        }
        Ok(id)
    }

    /// Photos Immage moved or renamed take their faces, names and scan record to the new path. Called after the files
    /// moved, with no lock held. Returns how many were known here.
    pub fn move_photos(&self, moves: &[PhotoMove]) -> Result<usize, String> {
        let mut known = 0;
        // in steps, so the page's own reads get a turn during a large folder
        for step in moves.chunks(200) {
            let mut db = self.db()?;
            let tx = db.transaction().map_err(|e| e.to_string())?;
            // a photo's path is what its faces refer to: both change before the commit
            tx.execute_batch("PRAGMA defer_foreign_keys=ON;").map_err(|e| e.to_string())?;
            for m in step.iter().filter(|m| m.from != m.to) {
                known += usize::from(Self::move_one(&tx, m)?);
            }
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok(known)
    }

    /// Every photo under the folder `from`, which is now the folder `to`.
    pub fn move_folder(&self, from: &Path, to: &Path) -> Result<usize, String> {
        let mut prefix = from.to_str().ok_or("the folder's name is not text")?.to_string();
        if !prefix.ends_with(std::path::MAIN_SEPARATOR) {
            prefix.push(std::path::MAIN_SEPARATOR);
        }
        let paths: Vec<String> = self
            .db()?
            .prepare("SELECT path FROM photos WHERE path>=?1 AND path<?2 UNION SELECT path FROM kept_answers WHERE path>=?1 AND path<?2 ORDER BY 1")
            .and_then(|mut q| q.query_map(params![prefix, format!("{prefix}\u{10FFFF}")], |r| r.get(0)).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        let moves: Vec<PhotoMove> = paths
            .into_iter()
            .filter_map(|p| {
                let new = to.join(p.strip_prefix(&prefix)?).to_str()?.to_string();
                Some(PhotoMove { from: p, to: new, stamp: None })
            })
            .collect();
        self.move_photos(&moves)
    }

    fn move_one(db: &Connection, PhotoMove { from, to, stamp }: &PhotoMove) -> Result<bool, String> {
        let e = |e: rusqlite::Error| e.to_string();
        let fingerprint = |p: &str| -> Result<Option<String>, String> { db.query_row("SELECT fingerprint FROM photos WHERE path=?1", [p], |r| r.get(0)).optional().map_err(e) };
        let mirrors = |p: &str| -> Result<Vec<String>, String> {
            db.prepare("SELECT path FROM photos WHERE companion_of=?1 ORDER BY path").and_then(|mut q| q.query_map([p], |r| r.get(0)).and_then(|m| m.collect())).map_err(e)
        };
        let Some(moved) = fingerprint(from)? else {
            // no scan of it, but answers may wait for it
            let n = db.execute("UPDATE kept_answers SET path=?2,name=?3 WHERE path=?1", params![from, to, file_name(to)]).map_err(e)?;
            if n > 0 {
                Self::give_back(db, to)?;
            }
            return Ok(n > 0);
        };
        let mut pairs = mirrors(from)?;
        if let Some(there) = fingerprint(to)? {
            pairs.extend(mirrors(to)?);
            if same_file(&there, &moved) || stamp.as_deref().is_some_and(|now| same_file(&there, now)) {
                // the same picture was there and stays: it gets the answers given at the old place
                Self::keep_answers(db, from, to)?;
                db.execute("UPDATE kept_answers SET path=?2,name=?3 WHERE path=?1", params![from, to, file_name(to)]).map_err(e)?;
                Self::drop_photo(db, from)?;
                Self::give_back(db, to)?;
                Self::pair_again(db, &pairs)?;
                Self::pair_again(db, std::slice::from_ref(to))?;
                return Ok(true);
            }
            // the record of another file that was once there: its names are not about this photo. One marked for a new
            // scan cannot say which file it was of, so there the faces decide (`give_back`)
            Self::keep_answers(db, to, if there.is_empty() { to } else { "" })?;
            Self::drop_photo(db, to)?;
        }
        db.execute("UPDATE kept_answers SET path='' WHERE path=?1 AND fingerprint<>''", [to]).map_err(e)?;
        db.execute("UPDATE kept_answers SET path=?2,name=?3 WHERE path=?1", params![from, to, file_name(to)]).map_err(e)?;
        db.execute("UPDATE photos SET path=?2,shot=?3,companion_of=NULL WHERE path=?1", params![from, to, shot_key(to)]).map_err(e)?;
        db.execute("UPDATE faces SET path=?2 WHERE path=?1", params![from, to]).map_err(e)?;
        db.execute("UPDATE OR REPLACE rot_done SET path=?2 WHERE path=?1", params![from, to]).map_err(e)?;
        Self::give_back(db, to)?;
        pairs.retain(|p| p != to);
        Self::pair_again(db, &pairs)?;
        Self::pair_again(db, std::slice::from_ref(to))?;
        Ok(true)
    }

    /// Finds the RAW+JPG companion of photos whose shot changed: one left behind stands alone until its other file
    /// follows.
    fn pair_again(db: &Connection, paths: &[String]) -> Result<(), String> {
        for p in paths {
            db.execute("UPDATE photos SET companion_of=NULL WHERE path=?1", [p]).map_err(|e| e.to_string())?;
        }
        for p in paths {
            let row: Option<(u32, u32, String)> = db
                .query_row(
                    "SELECT width,height,model FROM photos WHERE path=?1 AND status='done' AND fingerprint<>'' AND companion_of IS NULL AND width>0 AND height>0",
                    [p],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((w, h, model)) = row else { continue };
            if let Some(primary) = Self::companion_in(db, p, w, h, &model)? {
                Self::link_companion(db, p, &primary)?;
            }
        }
        Ok(())
    }

    /// Links the pairs stored apart by a scan of both files at once, before the write looked for the companion. Once per store.
    fn link_stored_pairs(db: &mut Connection) -> Result<(), String> {
        let done = |db: &Connection| -> Result<bool, String> {
            db.query_row("SELECT EXISTS(SELECT 1 FROM meta WHERE key='pairs_linked')", [], |r| r.get(0)).map_err(|e| e.to_string())
        };
        if done(db)? {
            return Ok(());
        }
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(|e| e.to_string())?;
        // another connection may have done it meanwhile
        if done(&tx)? {
            return Ok(());
        }
        let apart: Vec<(String, u32, u32, String)> = tx
            .prepare(
                "SELECT path,width,height,model FROM photos WHERE status='done' AND companion_of IS NULL AND fingerprint<>''
                 AND shot IN (SELECT shot FROM photos GROUP BY shot HAVING COUNT(*)>1) ORDER BY path",
            )
            .and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        // the first file of a shot stays the primary: the later ones find it, and it finds none left
        for (path, width, height, model) in apart.iter().rev() {
            if let Some(primary) = Self::companion_in(&tx, path, *width, *height, model)? {
                Self::link_companion(&tx, path, &primary)?;
            }
        }
        tx.execute("INSERT INTO meta(key,value) VALUES('pairs_linked','1')", []).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    /// Stores a photo's faces, replacing the earlier result, keeping what the user decided about
    /// faces that are still there.
    #[allow(clippy::too_many_arguments)]
    /// The tests' write, at the store's current epoch (the scan uses the `_at` form).
    #[cfg(test)]
    pub fn put_scan(&self, path: &str, fingerprint: &str, model: &str, width: u32, height: u32, faces: &[NewFace], companion_of: Option<&str>) -> Result<Vec<i64>, String> {
        self.put_scan_at(self.epoch(), path, fingerprint, model, width, height, faces, companion_of)
    }
    /// `put_scan` for a scan that started at `epoch`: refused when the face data was deleted since.
    #[allow(clippy::too_many_arguments)]
    pub fn put_scan_at(&self, epoch: u64, path: &str, fingerprint: &str, model: &str, width: u32, height: u32, faces: &[NewFace], companion_of: Option<&str>) -> Result<Vec<i64>, String> {
        self.put_scan_with_share_at(epoch, path, fingerprint, model, width, height, faces, companion_of, None)
    }
    /// `put_scan_at` with an optional precomputed CLIP `person_share` (0..1) from Immage Accelerator.
    #[allow(clippy::too_many_arguments)]
    pub fn put_scan_with_share_at(
        &self,
        epoch: u64,
        path: &str,
        fingerprint: &str,
        model: &str,
        width: u32,
        height: u32,
        faces: &[NewFace],
        companion_of: Option<&str>,
        person_share: Option<f32>,
    ) -> Result<Vec<i64>, String> {
        let mut db = self.db()?;
        self.same_epoch(epoch)?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        struct Old {
            id: i64,
            bbox: (f64, f64, f64, f64),
            person: Option<i64>,
            state: String,
            vouched: bool,
        }
        let mut old: Vec<Old> = Vec::new();
        {
            let mut q = tx.prepare("SELECT id,x,y,w,h,person_id,state,vouched FROM faces WHERE path=?1").map_err(|e| e.to_string())?;
            let rows = q
                .query_map([path], |r| Ok(Old { id: r.get(0)?, bbox: (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?), person: r.get(5)?, state: r.get(6)?, vouched: r.get(7)? }))
                .map_err(|e| e.to_string())?;
            for row in rows {
                old.push(row.map_err(|e| e.to_string())?);
            }
        }
        // what hangs on the old faces: "not this person" answers, joined or separate groups, covers
        let pairs_of = |table: &str, a: &str, b: &str| -> Result<Vec<(i64, i64)>, String> {
            let mut out = Vec::new();
            let mut q = tx.prepare(&format!("SELECT {a},{b} FROM {table}")).map_err(|e| e.to_string())?;
            for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
                let (x, y) = row.map_err(|e| e.to_string())?;
                if old.iter().any(|o| o.id == x || o.id == y) {
                    out.push((x, y));
                }
            }
            Ok(out)
        };
        let links = pairs_of("face_links", "face_a", "face_b")?;
        let apart = pairs_of("groups_not_same", "face_a", "face_b")?;
        let rejections = pairs_of("person_rejections", "face_id", "person_id")?;
        let covers: Vec<(i64, i64)> = {
            let mut q = tx.prepare("SELECT id,cover_face_id FROM people WHERE cover_face_id IS NOT NULL").map_err(|e| e.to_string())?;
            let rows = q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?.into_iter().filter(|(_, f)| old.iter().any(|o| o.id == *f)).collect()
        };
        // asked again here, where writes take turns: the companion may have been stored, or linked to a photo of its own,
        // since the scan began
        let companion_of = match companion_of {
            Some(c) => {
                let root: Option<Option<String>> =
                    tx.query_row("SELECT companion_of FROM photos WHERE path=?1", [c], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
                Some(root.flatten().unwrap_or_else(|| c.to_string())).filter(|c| c != path)
            }
            None => Self::companion_in(&tx, path, width, height, model)?,
        };
        // every name is set aside with the file it was given on; those found again are taken out below
        Self::keep_answers(&tx, path, path)?;
        tx.execute("DELETE FROM faces WHERE path=?1", [path]).map_err(|e| e.to_string())?;
        tx.execute(
            "INSERT INTO photos(path,fingerprint,model,scanned_at,width,height,status,error,companion_of,shot,person_share) VALUES(?1,?2,?3,?4,?5,?6,'done',NULL,?7,?8,?9)
             ON CONFLICT(path) DO UPDATE SET fingerprint=?2,model=?3,scanned_at=?4,width=?5,height=?6,status='done',error=NULL,companion_of=?7,shot=?8,person_share=?9",
            params![path, fingerprint, model, now(), width, height, companion_of, shot_key(path), person_share.map(f64::from)],
        )
        .map_err(|e| e.to_string())?;
        // a new face is the old one it overlaps most (IoU >= 0.5), each old face at most once: a face is known by
        // where it is in its photo, so a re-embed by another model keeps who it was named as
        let mut candidates: Vec<(f64, usize, usize)> = Vec::new();
        for (n, f) in faces.iter().enumerate() {
            let bbox = (f64::from(f.x), f64::from(f.y), f64::from(f.w), f64::from(f.h));
            for (k, o) in old.iter().enumerate() {
                let v = iou(o.bbox, bbox);
                if v >= SAME_FACE {
                    candidates.push((v, n, k));
                }
            }
        }
        candidates.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut matched: Vec<Option<usize>> = vec![None; faces.len()];
        let mut taken = vec![false; old.len()];
        for (_, n, k) in candidates {
            if matched[n].is_none() && !taken[k] {
                matched[n] = Some(k);
                taken[k] = true;
            }
        }
        // how many faces named by the user were found again
        let named_old = old.iter().filter(|o| o.person.is_some() && o.state == "confirmed").count();
        let named_kept = old.iter().enumerate().filter(|(k, o)| o.person.is_some() && o.state == "confirmed" && taken[*k]).count();
        self.kept.fetch_add(named_kept as u64, std::sync::atomic::Ordering::AcqRel);
        self.lost.fetch_add((named_old - named_kept) as u64, std::sync::atomic::Ordering::AcqRel);
        tx.execute("INSERT OR IGNORE INTO rot_done(path) VALUES(?1)", [path]).map_err(|e| e.to_string())?;
        let mut ids = Vec::new();
        let mut renamed: HashMap<i64, i64> = HashMap::new();
        // a face id is never given twice in one store (crops and the page know faces by id): above every id given before
        let floor: i64 = tx.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key='face_next'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?.unwrap_or(1);
        let top: i64 = tx.query_row("SELECT COALESCE(MAX(id), 0) + 1 FROM faces", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        let mut next = floor.max(top);
        for (n, f) in faces.iter().enumerate() {
            let inherit = matched[n].map(|k| &old[k]);
            let (person, state) = match inherit {
                Some(o) if o.state != "unreviewed" => (o.person, o.state.clone()),
                _ => (None, "unreviewed".to_string()),
            };
            tx.execute(
                "INSERT INTO faces(id,path,x,y,w,h,score,lm,frontal,roll,aligned,emb,model,person_id,state,strength,vouched) VALUES(?15,?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?16,?17)",
                params![path, f.x, f.y, f.w, f.h, f.score, emb_blob(&f.lm), f.frontal, f.roll, f.aligned, emb_blob(&f.emb), model, person, state, next, f.strength, inherit.is_some_and(|o| o.vouched)],
            )
            .map_err(|e| e.to_string())?;
            let id = next;
            next += 1;
            if let Some(o) = inherit {
                renamed.insert(o.id, id);
            }
            ids.push(id);
        }
        tx.execute("INSERT INTO meta(key,value) VALUES('face_next',?1) ON CONFLICT(key) DO UPDATE SET value=?1", [next.to_string()]).map_err(|e| e.to_string())?;
        for (o, _) in old.iter().zip(&taken).filter(|(_, found)| **found) {
            tx.execute("DELETE FROM kept_answers WHERE face_id=?1", [o.id]).map_err(|e| e.to_string())?;
        }
        // a photo marked for a new scan had no fingerprint: it is the file scanned now
        tx.execute("UPDATE kept_answers SET fingerprint=?2 WHERE path=?1 AND fingerprint=''", params![path, fingerprint]).map_err(|e| e.to_string())?;
        let new_id = |x: i64| -> Option<i64> { if old.iter().any(|o| o.id == x) { renamed.get(&x).copied() } else { Some(x) } };
        for (f, p) in rejections {
            if let Some(f) = new_id(f) {
                tx.execute("INSERT OR IGNORE INTO person_rejections(face_id,person_id) VALUES(?1,?2)", params![f, p]).map_err(|e| e.to_string())?;
            }
        }
        for (table, rows) in [("face_links", links), ("groups_not_same", apart)] {
            for (x, y) in rows {
                if let (Some(x), Some(y)) = (new_id(x), new_id(y)) {
                    tx.execute(&format!("INSERT OR IGNORE INTO {table}(face_a,face_b) VALUES(?1,?2)"), params![x.min(y), x.max(y)]).map_err(|e| e.to_string())?;
                }
            }
        }
        for (person, cover) in covers {
            match renamed.get(&cover) {
                Some(n) => {
                    tx.execute("UPDATE people SET cover_face_id=?2 WHERE id=?1", params![person, n]).map_err(|e| e.to_string())?;
                }
                None => {
                    tx.execute("UPDATE people SET cover_face_id=NULL,cover_manual=0 WHERE id=?1", [person]).map_err(|e| e.to_string())?;
                }
            }
        }
        Self::give_back(&tx, path)?;
        // a person who lost a face (it is no longer found) may need another cover
        let people: Vec<i64> = old.iter().filter_map(|o| o.person).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
        for p in people {
            Self::refresh_cover(&tx, p)?;
        }
        if let Some(primary) = &companion_of {
            Self::link_companion(&tx, path, primary)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(ids)
    }

    /// The faces of a photo as a scan would store them (for a RAW+JPG companion to copy).
    pub fn new_faces_of(&self, path: &str) -> Result<Vec<NewFace>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare("SELECT x,y,w,h,score,lm,frontal,roll,aligned,emb,strength FROM faces WHERE path=?1 AND state<>'rejected' ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([path], |r| {
                let lm: Vec<f32> = emb_from(&r.get::<_, Vec<u8>>(5)?);
                Ok(NewFace {
                    x: r.get(0)?,
                    y: r.get(1)?,
                    w: r.get(2)?,
                    h: r.get(3)?,
                    score: r.get(4)?,
                    lm: lm.try_into().unwrap_or([0.0; 10]),
                    frontal: r.get(6)?,
                    roll: r.get(7)?,
                    aligned: r.get::<_, i64>(8)? != 0,
                    emb: emb_from(&r.get::<_, Vec<u8>>(9)?),
                    strength: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// The smallest set of folders that hold every scanned photo (a folder that is under another one is left out): where a
    /// scan of folders happened, for a store that did not record the folders it was asked for.
    pub fn scanned_roots(&self) -> Result<Vec<String>, String> {
        let db = self.db()?;
        let mut q = db.prepare("SELECT DISTINCT path FROM photos").map_err(|e| e.to_string())?;
        let paths: Vec<String> = q.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?.collect::<Result<_, _>>().map_err(|e| e.to_string())?;
        let mut dirs: Vec<String> = paths.iter().filter_map(|p| Path::new(p).parent().and_then(|d| d.to_str()).map(str::to_string)).collect();
        dirs.sort();
        dirs.dedup();
        let mut roots: Vec<String> = Vec::new();
        for d in dirs {
            if !roots.iter().any(|r| d == *r || d.starts_with(&format!("{}/", r.trim_end_matches('/')))) {
                roots.push(d);
            }
        }
        Ok(roots)
    }

    /// Stored photos that need scanning again (another model version, or marked stale), in path order after `after`:
    /// work that comes from the store's own rows, whatever the scope or the folders asked for.
    pub fn stale_after(&self, after: &str, model: &str, limit: u32) -> Result<Vec<String>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare("SELECT path FROM photos WHERE path>?1 AND (model<>?2 OR fingerprint='') ORDER BY path LIMIT ?3")
            .map_err(|e| e.to_string())?;
        let rows = q.query_map(params![after, model, limit], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }
    pub fn stale_total(&self, model: &str) -> Result<u32, String> {
        self.db()?.query_row("SELECT COUNT(*) FROM photos WHERE model<>?1 OR fingerprint=''", [model], |r| r.get(0)).map_err(|e| e.to_string())
    }
    /// `stale_total` without the photos under `root`: those the Accelerator answers for, which no scan here reads.
    pub fn stale_total_outside(&self, model: &str, root: &Path) -> Result<u32, String> {
        let mut prefix = root.to_string_lossy().into_owned();
        if !prefix.ends_with(std::path::MAIN_SEPARATOR) {
            prefix.push(std::path::MAIN_SEPARATOR);
        }
        self.db()?
            .query_row(
                "SELECT COUNT(*) FROM photos WHERE (model<>?1 OR fingerprint='') AND NOT (path>=?2 AND path<?3)",
                params![model, prefix, format!("{prefix}\u{10FFFF}")],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
    }
    /// Makes every record this many seconds older.
    #[cfg(test)]
    pub fn age_scans(&self, seconds: i64) {
        self.db().unwrap().execute("UPDATE photos SET scanned_at=scanned_at-?1", [seconds]).unwrap();
    }
    /// Whether the photo has a row (it was scanned, or given up on).
    pub fn knows(&self, path: &str) -> Result<bool, String> {
        self.db()?.query_row("SELECT 1 FROM photos WHERE path=?1", [path], |_| Ok(())).optional().map(|r| r.is_some()).map_err(|e| e.to_string())
    }

    /// Photos under a folder that need scanning again: made by another model version, or marked stale.
    #[cfg(test)]
    pub fn stale_under(&self, folder: &str, model: &str) -> Result<u32, String> {
        let like = format!("{}/%", folder.trim_end_matches('/').replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        self.db()?
            .query_row(
                "SELECT COUNT(*) FROM photos WHERE path LIKE ?1 ESCAPE '\\' AND (model<>?2 OR fingerprint='')",
                params![like, model],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
    }

    /// (found again, not found again): named faces of re-scanned photos since this process started.
    pub fn rescan_counts(&self) -> (u64, u64) {
        (self.kept.load(std::sync::atomic::Ordering::Acquire), self.lost.load(std::sync::atomic::Ordering::Acquire))
    }

    /// Stored photos whose faces may still be in the unturned frame of a RAW preview (scanned before the rotation fix).
    pub fn rotation_pending(&self, after: &str, limit: u32) -> Result<Vec<String>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare("SELECT path FROM photos WHERE status='done' AND path>?1 AND path NOT IN (SELECT path FROM rot_done) ORDER BY path LIMIT ?2")
            .map_err(|e| e.to_string())?;
        let rows = q.query_map(params![after, limit], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Records that a photo's faces are in the displayed frame as they are (a JPEG, an upright preview, a preview with its own turn).
    /// Marks a photo's faces as in the displayed orientation, for work that started at `epoch` (see `put_scan_at`).
    pub fn mark_rotated_at(&self, epoch: u64, path: &str) -> Result<(), String> {
        let db = self.db()?;
        self.same_epoch(epoch)?;
        db.execute("INSERT OR IGNORE INTO rot_done(path) VALUES(?1)", [path]).map(|_| ()).map_err(|e| e.to_string())
    }

    /// Turns a photo's stored faces into the displayed orientation `turn` (EXIF 2 to 8) that an old scan of its RAW preview
    /// lacked: boxes and landmarks move with the picture (roll and frontal are worked out again, the picture's size swaps for a
    /// quarter turn), and the photo is marked stale so the next scan finds its faces in the right frame. The re-scan then
    /// matches the new faces to these by overlap, which is what keeps names, review states, covers and "not this person"
    /// answers. Returns the ids of the faces turned.
    #[cfg(test)]
    pub fn rotate_photo(&self, path: &str, turn: u8) -> Result<Vec<i64>, String> {
        self.rotate_photo_at(self.epoch(), path, turn)
    }
    /// `rotate_photo` for work that started at `epoch` (see `put_scan_at`).
    pub fn rotate_photo_at(&self, epoch: u64, path: &str, turn: u8) -> Result<Vec<i64>, String> {
        use crate::analysis_image::{orient_point, swaps_axes};
        let mut db = self.db()?;
        self.same_epoch(epoch)?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let (w, h): (i64, i64) = tx
            .query_row("SELECT width,height FROM photos WHERE path=?1", [path], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("no such photo")?;
        let (nw, nh) = if swaps_axes(turn) { (h, w) } else { (w, h) };
        let rows: Vec<(i64, f32, f32, f32, f32, Vec<u8>)> = {
            let mut q = tx.prepare("SELECT id,x,y,w,h,lm FROM faces WHERE path=?1").map_err(|e| e.to_string())?;
            let r = q.query_map([path], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).map_err(|e| e.to_string())?;
            r.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        let mut ids = Vec::new();
        for (id, x, y, bw, bh, lm) in rows {
            let (a, b) = (orient_point(turn, (x, y)), orient_point(turn, (x + bw, y + bh)));
            let (nx, ny) = (a.0.min(b.0).max(0.0), a.1.min(b.1).max(0.0));
            let (nbw, nbh) = ((a.0 - b.0).abs().min(1.0 - nx), (a.1 - b.1).abs().min(1.0 - ny));
            let old = emb_from(&lm);
            let mut moved = [0f32; 10];
            for i in 0..5 {
                let p = orient_point(turn, (old.get(2 * i).copied().unwrap_or(0.0), old.get(2 * i + 1).copied().unwrap_or(0.0)));
                moved[2 * i] = p.0;
                moved[2 * i + 1] = p.1;
            }
            let face = crate::faces_detect::Face { x: nx, y: ny, w: nbw, h: nbh, score: 1.0, lm: std::array::from_fn(|i| (moved[2 * i], moved[2 * i + 1])) };
            let (frontal, roll) = (crate::faces_detect::frontal_score(&face), crate::faces_detect::roll_degrees(&face, nw as u32, nh as u32));
            tx.execute("UPDATE faces SET x=?2,y=?3,w=?4,h=?5,lm=?6,frontal=?7,roll=?8 WHERE id=?1", params![id, nx, ny, nbw, nbh, emb_blob(&moved), frontal, roll]).map_err(|e| e.to_string())?;
            ids.push(id);
        }
        tx.execute("UPDATE photos SET width=?2,height=?3,fingerprint='' WHERE path=?1", params![path, nw, nh]).map_err(|e| e.to_string())?;
        tx.execute("INSERT OR IGNORE INTO rot_done(path) VALUES(?1)", [path]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(ids)
    }

    /// Marks every scanned photo stale (its file fingerprint is cleared), so the scan reads them all again. People,
    /// review decisions, covers and pair answers stay: a re-scan matches new faces to old ones by where they are in the
    /// photo. The Accelerator's photos are not scanned here, so its place in the changes is forgotten with them and it
    /// sends them all again. Returns how many photos were marked.
    pub fn mark_all_stale(&self) -> Result<u32, String> {
        let mut db = self.db()?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let marked = tx.execute("UPDATE photos SET fingerprint='' WHERE fingerprint<>''", []).map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM meta WHERE key=?1", [ACCEL_SEQ]).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(marked as u32)
    }

    /// Moves the Accelerator sync's place from `from` to `to`. False, and nothing written, when it is no longer at `from`:
    /// a reprocess asked for everything again while the pass ran, and must not be overwritten.
    pub fn advance_accel_seq_at(&self, epoch: u64, from: i64, to: i64) -> Result<bool, String> {
        let db = self.db()?;
        self.same_epoch(epoch)?;
        db.execute("UPDATE meta SET value=?3 WHERE key=?1 AND value=?2", params![ACCEL_SEQ, from.to_string(), to.to_string()]).map(|n| n > 0).map_err(|e| e.to_string())
    }

    /// When the photo's record was written, if it came from the Accelerator (its fingerprint is "accel:...").
    pub fn accel_written_at(&self, path: &str) -> Result<Option<i64>, String> {
        self.db()?
            .query_row("SELECT scanned_at FROM photos WHERE path=?1 AND fingerprint LIKE 'accel:%'", [path], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())
    }

    /// A photo the scan could not process: remembered so it is not retried at every pass.
    /// The tests' write, at the store's current epoch (the scan uses the `_at` form).
    #[cfg(test)]
    pub fn put_failure(&self, path: &str, fingerprint: &str, model: &str, status: &str, error: &str) -> Result<(), String> {
        self.put_failure_at(self.epoch(), path, fingerprint, model, status, error)
    }
    /// `put_failure` for a scan that started at `epoch` (see `put_scan_at`).
    pub fn put_failure_at(&self, epoch: u64, path: &str, fingerprint: &str, model: &str, status: &str, error: &str) -> Result<(), String> {
        let mut db = self.db()?;
        self.same_epoch(epoch)?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        Self::keep_answers(&tx, path, path)?;
        Self::drop_photo(&tx, path)?;
        tx.execute(
            "INSERT INTO photos(path,fingerprint,model,scanned_at,width,height,status,error,companion_of,shot) VALUES(?1,?2,?3,?4,0,0,?5,?6,NULL,?7)
             ON CONFLICT(path) DO UPDATE SET fingerprint=?2,model=?3,scanned_at=?4,width=0,height=0,status=?5,error=?6,companion_of=NULL,shot=?7",
            params![path, fingerprint, model, now(), status, error, shot_key(path)],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Forgets a photo that no longer exists (its faces go with it; people stay).
    #[cfg(test)]
    pub fn forget_photo(&self, path: &str) -> Result<(), String> {
        self.db()?.execute("DELETE FROM photos WHERE path=?1", [path]).map(|_| ()).map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- reading ------------------------------------------------------------------

    pub fn face(&self, id: i64) -> Result<Option<FaceRow>, String> {
        self.db()?
            .query_row(&format!("SELECT {FACE_COLS} FROM faces WHERE id=?1"), [id], face_from)
            .optional()
            .map_err(|e| e.to_string())
    }
    #[cfg(test)]
    pub fn embedding(&self, id: i64) -> Result<Option<Vec<f32>>, String> {
        self.db()?
            .query_row("SELECT emb FROM faces WHERE id=?1", [id], |r| r.get::<_, Vec<u8>>(0))
            .optional()
            .map(|o| o.map(|b| emb_from(&b)))
            .map_err(|e| e.to_string())
    }
    #[allow(dead_code)] // closed eyes for Find and the cull ranking: not wired up yet
    pub fn landmarks(&self, id: i64) -> Result<Option<[f32; 10]>, String> {
        let blob: Option<Vec<u8>> = self.db()?.query_row("SELECT lm FROM faces WHERE id=?1", [id], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
        Ok(blob.and_then(|b| emb_from(&b).try_into().ok()))
    }
    #[cfg(test)]
    pub fn faces_of_photo(&self, path: &str) -> Result<Vec<FaceRow>, String> {
        self.list_faces(&FaceFilter::Photo { path: path.to_string() }, 0, 10_000)
    }

    pub fn list_faces(&self, filter: &FaceFilter, offset: u32, limit: u32) -> Result<Vec<FaceRow>, String> {
        let unknown = format!("state='unreviewed' AND person_id IS NULL AND suggested_person IS NULL AND cluster_id IS NULL AND NOT {HIDDEN_DOUBTFUL} AND ?1=0");
        let ignored = format!("(state='rejected' OR {HIDDEN_DOUBTFUL}) AND ?1=0");
        let (clause, arg): (&str, rusqlite::types::Value) = match filter {
            FaceFilter::Person { id } => ("person_id=?1 AND state<>'rejected'", (*id).into()),
            FaceFilter::Cluster { id } => ("cluster_id=?1 AND state='unreviewed' AND person_id IS NULL", (*id).into()),
            FaceFilter::Suggested { id } => ("suggested_person=?1 AND state='unreviewed' AND person_id IS NULL", (*id).into()),
            FaceFilter::Unknown => (&unknown, 0i64.into()),
            FaceFilter::Photo { path } => ("path=?1 AND state<>'rejected'", path.clone().into()),
            FaceFilter::Ignored => (&ignored, 0i64.into()),
        };
        let order = match filter {
            FaceFilter::Suggested { .. } => "suggested_sim DESC, id",
            FaceFilter::Ignored => "state='rejected' DESC, score DESC, id",
            _ => "score DESC, id",
        };
        let db = self.db()?;
        let mut q = db
            .prepare(&format!("SELECT {FACE_COLS} FROM faces WHERE {clause} ORDER BY {order} LIMIT ?2 OFFSET ?3"))
            .map_err(|e| e.to_string())?;
        let rows = q.query_map(params![arg, limit.min(10_000), offset], face_from).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn list_people(&self, include_ignored: bool) -> Result<Vec<PersonRow>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare(
                "WITH confirmed AS (
                   SELECT f.person_id, COUNT(*) AS faces, COUNT(DISTINCT ph.shot) AS photos
                   FROM faces f
                   JOIN photos ph ON ph.path = f.path
                   WHERE f.person_id IS NOT NULL AND f.state = 'confirmed'
                   GROUP BY f.person_id
                 ),
                 suggested AS (
                   SELECT f.suggested_person AS person_id, COUNT(*) AS suggestions
                   FROM faces f
                   WHERE f.suggested_person IS NOT NULL AND f.state = 'unreviewed' AND f.person_id IS NULL
                   GROUP BY f.suggested_person
                 )
                 SELECT p.id, p.name, p.state,
                        COALESCE(c.faces, 0),
                        COALESCE(c.photos, 0),
                        p.cover_face_id, p.cover_manual,
                        COALESCE(s.suggestions, 0),
                        p.uid
                 FROM people p
                 LEFT JOIN confirmed c ON c.person_id = p.id
                 LEFT JOIN suggested s ON s.person_id = p.id
                 WHERE p.state = 'active' OR (?1 AND p.state = 'ignored')
                 ORDER BY p.name COLLATE NOCASE",
            )
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([include_ignored], |r| {
                Ok(PersonRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    state: r.get(2)?,
                    faces: r.get(3)?,
                    photos: r.get(4)?,
                    cover_face_id: r.get(5)?,
                    cover_manual: r.get::<_, i64>(6)? != 0,
                    suggestions: r.get(7)?,
                    uid: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn list_clusters(&self) -> Result<Vec<ClusterRow>, String> {
        let db = self.db()?;
        let mut members: HashMap<i64, Vec<i64>> = HashMap::new();
        {
            let mut q = db
                .prepare(
                    "SELECT cluster_id,id FROM (
                         SELECT f.cluster_id,f.id,ROW_NUMBER() OVER (PARTITION BY f.cluster_id ORDER BY (f.id=c.rep_face_id) DESC, f.score DESC, f.id) AS rn
                         FROM faces f JOIN clusters c ON c.id=f.cluster_id WHERE f.state='unreviewed' AND f.person_id IS NULL)
                     WHERE rn<=4 ORDER BY cluster_id, rn",
                )
                .map_err(|e| e.to_string())?;
            for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
                let (c, f) = row.map_err(|e| e.to_string())?;
                members.entry(c).or_default().push(f);
            }
        }
        let mut shots: HashMap<i64, u32> = HashMap::new();
        {
            let mut q = db
                .prepare("SELECT f.cluster_id,COUNT(DISTINCT p.shot) FROM faces f JOIN photos p ON p.path=f.path WHERE f.cluster_id IS NOT NULL AND f.state='unreviewed' AND f.person_id IS NULL GROUP BY f.cluster_id")
                .map_err(|e| e.to_string())?;
            for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, u32>(1)?))).map_err(|e| e.to_string())? {
                let (c, n) = row.map_err(|e| e.to_string())?;
                shots.insert(c, n);
            }
        }
        let mut q = db.prepare("SELECT id,rep_face_id,size FROM clusters ORDER BY size DESC, id").map_err(|e| e.to_string())?;
        let rows = q
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, u32>(2)?)))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let (id, rep, size) = row.map_err(|e| e.to_string())?;
            let photos = shots.get(&id).copied().unwrap_or(0);
            out.push(ClusterRow { id, rep_face_id: rep, size, photos, members: members.remove(&id).unwrap_or_default() });
        }
        Ok(out)
    }

    /// Photos the scan gave up on, for the strip's "could not be read".
    pub fn failed_photos(&self, limit: u32) -> Result<Vec<String>, String> {
        let db = self.db()?;
        let mut q = db.prepare("SELECT path FROM photos WHERE status='failed' ORDER BY path LIMIT ?1").map_err(|e| e.to_string())?;
        let rows = q.query_map([limit], |r| r.get(0)).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// Takes faces back from "not a face" or from the doubtful ones, and vouches for them: no grouping sets them
    /// aside again.
    pub fn unignore_faces(&self, faces: &[i64]) -> Result<(), String> {
        let db = self.db()?;
        let ids = Self::with_twins(&db, faces)?;
        let undo = Undo { label: "Restore".into(), faces: Self::snapshot_faces(&db, &ids)?, ..Undo::default() };
        for id in &ids {
            db.execute(
                "UPDATE faces SET state='unreviewed',vouched=1,doubt=0 WHERE id=?1 AND (state='rejected' OR (state='unreviewed' AND person_id IS NULL))",
                [id],
            )
            .map_err(|e| e.to_string())?;
        }
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// Small durable values of the service (the folders waiting for a one-off scan).
    pub fn meta_get(&self, key: &str) -> Result<Option<String>, String> {
        self.db()?.query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0)).optional().map_err(|e| e.to_string())
    }
    #[cfg(test)]
    pub fn meta_set(&self, key: &str, value: &str) -> Result<(), String> {
        self.meta_set_at(self.epoch(), key, value)
    }
    /// `meta_set` for work that started at `epoch` (see `put_scan_at`).
    pub fn meta_set_at(&self, epoch: u64, key: &str, value: &str) -> Result<(), String> {
        let db = self.db()?;
        self.same_epoch(epoch)?;
        db
            .execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2", params![key, value])
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub fn totals(&self) -> Result<FaceTotals, String> {
        let db = self.db()?;
        let (photos, failed_photos): (u32, u32) = db
            .query_row(
                "SELECT COUNT(DISTINCT CASE WHEN status='done' THEN shot END),
                        COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END), 0)
                 FROM photos",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let shown = format!("NOT {HIDDEN_DOUBTFUL}");
        let (faces, unreviewed, suggestions, unknown, ignored_faces): (u32, u32, u32, u32, u32) = db
            .query_row(
                &format!(
                    "SELECT
                       COALESCE(SUM(CASE WHEN state<>'rejected' AND {shown} THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN state='unreviewed' AND person_id IS NULL AND {shown} THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN state='unreviewed' AND person_id IS NULL AND suggested_person IS NOT NULL THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN state='unreviewed' AND person_id IS NULL AND suggested_person IS NULL AND cluster_id IS NULL AND {shown} THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN state='rejected' OR {HIDDEN_DOUBTFUL} THEN 1 ELSE 0 END), 0)
                     FROM faces"
                ),
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|e| e.to_string())?;
        let (people, ignored_people): (u32, u32) = db
            .query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN state='active' THEN 1 ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN state='ignored' THEN 1 ELSE 0 END), 0)
                 FROM people",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        let groups: u32 = db
            .query_row("SELECT COUNT(*) FROM clusters", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        Ok(FaceTotals {
            photos,
            faces,
            people,
            unreviewed,
            groups,
            suggestions,
            unknown,
            ignored_faces,
            ignored_people,
            failed_photos,
        })
    }

    /// The files of a person's photos, confirmed first, then those with only a suggested face of theirs. All files are
    /// returned (a RAW, its JPG and a same-named `Processed/` copy each appear), but files of one shot sit together, and
    /// `total` counts shots, not files. Within a group of equal rank, path order. `offset` and `limit` count files.
    pub fn person_photos(&self, person: i64, offset: u32, limit: u32) -> Result<PersonPhotos, String> {
        let db = self.db()?;
        let inner = "SELECT f.path AS path, ph.shot AS shot, MAX(f.person_id=?1 AND f.state='confirmed') AS c
                     FROM faces f JOIN photos ph ON ph.path=f.path
                     WHERE (f.person_id=?1 AND f.state='confirmed') OR (f.suggested_person=?1 AND f.state='unreviewed' AND f.person_id IS NULL)
                     GROUP BY f.path";
        let total: u32 = db.query_row(&format!("SELECT COUNT(DISTINCT shot) FROM ({inner})"), [person], |r| r.get(0)).map_err(|e| e.to_string())?;
        let mut q = db
            .prepare(&format!("SELECT path FROM (SELECT path, shot, MAX(c) OVER (PARTITION BY shot) AS sc FROM ({inner})) ORDER BY sc DESC, shot, path LIMIT ?2 OFFSET ?3"))
            .map_err(|e| e.to_string())?;
        let rows = q.query_map(params![person, limit.min(10_000), offset], |r| r.get(0)).map_err(|e| e.to_string())?;
        Ok(PersonPhotos { paths: rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?, total })
    }

    /// Whether this photo has a completed scan row in the store (even if it has zero faces).
    pub fn photo_done(&self, path: &str) -> Result<bool, String> {
        let db = self.db()?;
        let found: Option<i64> = db
            .query_row("SELECT 1 FROM photos WHERE path=?1 AND status='done'", [path], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(found.is_some())
    }

    /// Removes a photo and its faces (via ON DELETE CASCADE) at `epoch` when deleted on the Accelerator.
    pub fn delete_photo_at(&self, epoch: u64, path: &str) -> Result<bool, String> {
        let mut db = self.db()?;
        self.same_epoch(epoch)?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        // the photo may be gone only for a while, or moved: the user's answers wait for it
        Self::keep_answers(&tx, path, path)?;
        let fingerprint: Option<String> = tx.query_row("SELECT fingerprint FROM photos WHERE path=?1", [path], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
        let removed = Self::drop_photo(&tx, path)?;
        // moved on the server, and its new place was heard of first
        if let Some(f) = fingerprint.filter(|f| !f.is_empty()) {
            let same: Vec<String> = tx
                .prepare("SELECT path FROM photos WHERE fingerprint=?1 ORDER BY path")
                .and_then(|mut q| q.query_map([&f], |r| r.get(0)).and_then(|m| m.collect()))
                .map_err(|e| e.to_string())?;
            for p in same.iter().filter(|p| file_name(p) == file_name(path)) {
                Self::give_back(&tx, p)?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    /// The faces of one photo, left to right: one indexed read, no model and no file access.
    pub fn photo_faces(&self, path: &str) -> Result<Vec<PhotoFace>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare(
                "SELECT f.id,f.x,f.y,f.w,f.h,f.person_id,f.suggested_person,f.state,f.score,pc.name,ps.name
                 FROM faces f LEFT JOIN people pc ON pc.id=f.person_id LEFT JOIN people ps ON ps.id=f.suggested_person
                 WHERE f.path=?1 ORDER BY f.x, f.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = q
            .query_map([path], |r| {
                let (person, suggested, state): (Option<i64>, Option<i64>, String) = (r.get(5)?, r.get(6)?, r.get(7)?);
                let (name, sname): (Option<String>, Option<String>) = (r.get(9)?, r.get(10)?);
                let (state, person, name) = if state == "rejected" {
                    ("rejected", None, None)
                } else if person.is_some() {
                    ("confirmed", person, name)
                } else if suggested.is_some() {
                    ("suggested", suggested, sname)
                } else {
                    ("unassigned", None, None)
                };
                Ok(PhotoFace { face: r.get(0)?, x: r.get(1)?, y: r.get(2)?, w: r.get(3)?, h: r.get(4)?, person, name, state: state.to_string(), detector_confidence: r.get(8)?, eyes: None })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    /// An id as it stands now: a merged person is the one they were merged into, a removed or unknown one nobody.
    fn live_person(db: &Connection, mut id: i64) -> Result<Option<i64>, String> {
        for _ in 0..16 {
            let row: Option<(String, Option<i64>)> =
                db.query_row("SELECT state,merged_into FROM people WHERE id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(|e| e.to_string())?;
            match row {
                Some((s, _)) if s == "active" => return Ok(Some(id)),
                Some((s, Some(next))) if s == "merged" => id = next,
                _ => return Ok(None),
            }
        }
        Ok(None)
    }

    /// The photos a People filter allows or denies (see `PeopleFilter`). Merged people count as who they became;
    /// removed or unknown people are ignored, so a saved filter with one still works.
    pub fn filter_paths(&self, f: &crate::search_filters::PeopleFilter) -> Result<PathSets, String> {
        use std::collections::HashSet;
        let max = crate::search_filters::MAX_FILTER_PEOPLE;
        if f.include.len() > max || f.exclude.len() > max {
            return Err("Too many people in the filter".into());
        }
        use crate::search_filters::{PeopleFilter, PersonSource};
        let db = self.db()?;
        // a person by their permanent id, followed to whoever they were merged into; a deleted one is nobody
        // (the people found, and how many of the list are nobody here)
        let live = |uids: Vec<&str>| -> Result<(Vec<i64>, usize), String> {
            let (mut v, mut missing) = (Vec::new(), 0);
            for uid in uids {
                let row: Option<i64> = db.query_row("SELECT id FROM people WHERE uid=?1", [uid], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
                match row.map(|id| Self::live_person(&db, id)).transpose()?.flatten() {
                    Some(p) if !v.contains(&p) => v.push(p),
                    Some(_) => {}
                    None => missing += 1,
                }
            }
            Ok((v, missing))
        };
        let (include, missing) = live(PeopleFilter::ids(&f.include, PersonSource::Local))?;
        let missing = missing + f.include.len() - PeopleFilter::ids(&f.include, PersonSource::Local).len();
        let (exclude, _) = live(PeopleFilter::ids(&f.exclude, PersonSource::Local))?;
        let paths = |sql: &str, args: Vec<rusqlite::types::Value>| -> Result<HashSet<String>, String> {
            let mut q = db.prepare(sql).map_err(|e| e.to_string())?;
            let rows = q.query_map(rusqlite::params_from_iter(args), |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
            rows.collect::<Result<HashSet<_>, _>>().map_err(|e| e.to_string())
        };
        let marks = |n: usize| vec!["?"; n].join(",");
        let ids = |v: &[i64]| -> Vec<rusqlite::types::Value> { v.iter().map(|i| (*i).into()).collect() };
        let mut sets = PathSets::default();
        let narrow = |sets: &mut PathSets, s: HashSet<String>| {
            sets.allow = Some(match sets.allow.take() {
                Some(a) => a.intersection(&s).cloned().collect(),
                None => s,
            });
        };
        // people were asked for, but none this store knows (another source's, or deleted ones): no photo here has them.
        // Together, a person this store does not know is in none of its photos either
        let unknown = missing > 0 && (f.together || include.is_empty());
        if !f.include.is_empty() && (include.is_empty() || unknown) {
            narrow(&mut sets, HashSet::new());
        } else if !include.is_empty() {
            let having = if f.together { format!(" GROUP BY path HAVING COUNT(DISTINCT person_id)={}", include.len()) } else { " GROUP BY path".into() };
            narrow(&mut sets, paths(&format!("SELECT path FROM faces WHERE state='confirmed' AND person_id IN ({}){having}", marks(include.len())), ids(&include))?);
        }
        if !exclude.is_empty() {
            sets.deny = paths(&format!("SELECT DISTINCT path FROM faces WHERE state='confirmed' AND person_id IN ({})", marks(exclude.len())), ids(&exclude))?;
        }
        if f.unnamed {
            narrow(&mut sets, paths(&format!("SELECT DISTINCT path FROM faces WHERE state='unreviewed' AND person_id IS NULL AND NOT {HIDDEN_DOUBTFUL}"), vec![])?);
        }
        if f.none {
            narrow(&mut sets, paths(&format!("SELECT path FROM photos p WHERE status='done' AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.path=p.path AND f.state<>'rejected' AND NOT {HIDDEN_DOUBTFUL})"), vec![])?);
        }
        Ok(sets)
    }

    /// Read-only aggregates for the Faces card in Preferences.
    pub fn stats(&self) -> Result<StoreStats, String> {
        let t = self.totals()?;
        let db = self.db()?;
        let one = |sql: &str| -> Result<u32, String> { db.query_row(sql, [], |r| r.get(0)).map_err(|e| e.to_string()) };
        let files = one("SELECT COUNT(*) FROM photos WHERE status='done'")?;
        let mut q = db.prepare("SELECT model,COUNT(*) FROM faces GROUP BY model ORDER BY COUNT(*) DESC").map_err(|e| e.to_string())?;
        let models: Vec<(String, u32)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?.collect::<Result<_, _>>().map_err(|e| e.to_string())?;
        let db_bytes = self.path.as_ref().map_or(0, |p| {
            ["", "-wal", "-shm"].iter().map(|x| std::fs::metadata(format!("{}{x}", p.display())).map_or(0, |m| m.len())).sum()
        });
        Ok(StoreStats { files, photos: t.photos, faces: t.faces, people: t.people, ignored_people: t.ignored_people, groups: t.groups, unassigned: t.unreviewed, rejected: t.ignored_faces, failed: t.failed_photos, db_bytes, models: models.into_iter().map(|(model, faces)| ModelCount { model, faces }).collect() })
    }

    /// Every confirmed face of an active person made by this model: what new faces are compared with.
    pub fn exemplars(&self, model: &str) -> Result<Vec<(i64, i64, Vec<f32>)>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare("SELECT f.person_id,f.id,f.emb FROM faces f JOIN people p ON p.id=f.person_id WHERE f.state='confirmed' AND p.state='active' AND f.model=?1 ORDER BY f.id")
            .map_err(|e| e.to_string())?;
        let rows = q.query_map([model], |r| Ok((r.get(0)?, r.get(1)?, emb_from(&r.get::<_, Vec<u8>>(2)?)))).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }
    /// The unreviewed faces nobody is named for (made by this model), with what the grouping needs to judge them.
    pub fn unnamed(&self, model: &str) -> Result<Vec<Unnamed>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare(
                "SELECT f.id,f.emb,MAX(f.w*p.width, f.h*p.height),f.score,f.frontal,f.strength,f.vouched FROM faces f JOIN photos p ON p.path=f.path
                 WHERE f.state='unreviewed' AND f.person_id IS NULL AND f.model=?1 ORDER BY f.id",
            )
            .map_err(|e| e.to_string())?;
        let faces: Vec<Unnamed> = q
            .query_map([model], |r| {
                Ok(Unnamed { id: r.get(0)?, emb: emb_from(&r.get::<_, Vec<u8>>(1)?), skip: Vec::new(), px: r.get::<_, f64>(2)? as f32, score: r.get::<_, f64>(3)? as f32, frontal: r.get::<_, f64>(4)? as f32, strength: r.get(5)?, vouched: r.get(6)? })
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        let mut rej: HashMap<i64, Vec<i64>> = HashMap::new();
        let mut q = db.prepare("SELECT face_id,person_id FROM person_rejections").map_err(|e| e.to_string())?;
        for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
            let (f, p) = row.map_err(|e| e.to_string())?;
            rej.entry(f).or_default().push(p);
        }
        Ok(faces.into_iter().map(|mut u| { u.skip = rej.remove(&u.id).unwrap_or_default(); u }).collect())
    }
    /// The unnamed faces of this model with a detector score under `below` that the user has not vouched for. A
    /// read of this store only: the caller looks the vectors up after it, without this store's lock.
    pub fn doubtable(&self, model: &str, below: f32) -> Result<Vec<Doubtable>, String> {
        let db = self.db()?;
        let mut q = db
            .prepare(
                "SELECT f.id,p.path,p.shot,p.companion_of FROM faces f JOIN photos p ON p.path=f.path
                 WHERE f.state='unreviewed' AND f.person_id IS NULL AND f.vouched=0 AND f.model=?1 AND f.score<?2 ORDER BY f.id",
            )
            .map_err(|e| e.to_string())?;
        type Row = (i64, String, Option<String>, Option<String>);
        let rows: Vec<Row> = q
            .query_map(params![model, f64::from(below)], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .and_then(|m| m.collect())
            .map_err(|e| e.to_string())?;
        // every file of a pair in the same order, the mirrored one first: its faces are judged by one vector
        let mut pair = db
            .prepare("SELECT path,fingerprint,person_share FROM photos WHERE path=?2 OR (shot=?1 AND (path=?3 OR companion_of=?2 OR companion_of=?3)) ORDER BY companion_of IS NOT NULL, path")
            .map_err(|e| e.to_string())?;
        rows.into_iter()
            .map(|(id, path, shot, primary)| {
                let mut person_share: Option<f32> = None;
                let files: Vec<(String, String)> = pair
                    .query_map(params![shot, path, primary], |r| {
                        let p: String = r.get(0)?;
                        let fp: String = r.get(1)?;
                        let ps: Option<f64> = r.get(2)?;
                        Ok((p, fp, ps))
                    })
                    .and_then(|m| m.collect::<Result<Vec<_>, _>>())
                    .map_err(|e| e.to_string())?
                    .into_iter()
                    .map(|(p, fp, ps)| {
                        if person_share.is_none() {
                            person_share = ps.map(|v| v as f32);
                        }
                        (p, fp)
                    })
                    .collect();
                Ok(Doubtable { id, files, person_share })
            })
            .collect()
    }

    /// The embeddings of each group (made by this model), for comparing groups with each other and with people.
    pub fn group_members(&self, model: &str) -> Result<Members, String> {
        let db = self.db()?;
        let mut q = db
            .prepare("SELECT cluster_id,emb FROM faces WHERE cluster_id IS NOT NULL AND state='unreviewed' AND person_id IS NULL AND model=?1 ORDER BY cluster_id,id")
            .map_err(|e| e.to_string())?;
        let mut out: Members = Vec::new();
        for row in q.query_map([model], |r| Ok((r.get::<_, i64>(0)?, emb_from(&r.get::<_, Vec<u8>>(1)?)))).map_err(|e| e.to_string())? {
            let (c, e) = row.map_err(|e| e.to_string())?;
            match out.last_mut() {
                Some(l) if l.0 == c => l.1.push(e),
                _ => out.push((c, vec![e])),
            }
        }
        Ok(out)
    }
    /// The confirmed faces of each active person (made by this model).
    pub fn people_members(&self, model: &str) -> Result<Members, String> {
        let mut out: Members = Vec::new();
        for (p, _, e) in self.exemplars(model)? {
            match out.iter_mut().find(|x| x.0 == p) {
                Some(l) => l.1.push(e),
                None => out.push((p, vec![e])),
            }
        }
        Ok(out)
    }

    /// Replaces every suggestion, group and doubt of the unreviewed faces: `suggestions` is (face, person, cosine),
    /// `groups` the face ids of each cluster with its representative, `doubtful` the faces set aside.
    #[cfg(test)]
    pub fn set_analysis(&self, suggestions: &[(i64, i64, f32)], groups: &[(i64, Vec<i64>)]) -> Result<(), String> {
        self.set_analysis_at(self.epoch(), suggestions, groups, &[])
    }
    /// The id a new group may take, above every id given before in this store (the page names a group by its id).
    fn next_cluster(db: &Connection) -> Result<i64, String> {
        let floor: i64 = db.query_row("SELECT CAST(value AS INTEGER) FROM meta WHERE key='cluster_next'", [], |r| r.get(0)).optional().map_err(|e| e.to_string())?.unwrap_or(1);
        let top: i64 = db.query_row("SELECT COALESCE(MAX(id), 0) + 1 FROM clusters", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        Ok(floor.max(top))
    }
    /// `set_analysis` for an analysis that read the faces at `epoch`: one read before Delete all or a restore names faces
    /// and people that are not there any more, so it writes nothing. A group with exactly the faces it had keeps its id;
    /// any other gets one never used before. An id the page still holds so finds the faces it showed, or none.
    pub fn set_analysis_at(&self, epoch: u64, suggestions: &[(i64, i64, f32)], groups: &[(i64, Vec<i64>)], doubtful: &[i64]) -> Result<(), String> {
        let mut db = self.db()?;
        self.same_epoch(epoch)?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let mut had: HashMap<Vec<i64>, i64> = HashMap::new();
        {
            let mut old: HashMap<i64, Vec<i64>> = HashMap::new();
            let mut q = tx
                .prepare("SELECT cluster_id,id FROM faces WHERE cluster_id IN (SELECT id FROM clusters) AND state='unreviewed' AND person_id IS NULL ORDER BY id")
                .map_err(|e| e.to_string())?;
            for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
                let (c, f) = row.map_err(|e| e.to_string())?;
                old.entry(c).or_default().push(f);
            }
            had.extend(old.into_iter().map(|(c, faces)| (faces, c)));
        }
        let mut next = Self::next_cluster(&tx)?;
        tx.execute("UPDATE faces SET suggested_person=NULL,suggested_sim=NULL,cluster_id=NULL,doubt=0 WHERE state='unreviewed' AND person_id IS NULL", []).map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM clusters", []).map_err(|e| e.to_string())?;
        for (face, person, sim) in suggestions {
            tx.execute("UPDATE faces SET suggested_person=?2,suggested_sim=?3 WHERE id=?1 AND state='unreviewed' AND person_id IS NULL", params![face, person, f64::from(*sim)])
                .map_err(|e| e.to_string())?;
        }
        for (rep, members) in groups {
            let mut key = members.clone();
            key.sort_unstable();
            let id = had.remove(&key).unwrap_or_else(|| {
                next += 1;
                next - 1
            });
            tx.execute("INSERT INTO clusters(id,rep_face_id,size) VALUES(?1,?2,?3)", params![id, rep, members.len() as i64]).map_err(|e| e.to_string())?;
            for m in members {
                tx.execute("UPDATE faces SET cluster_id=?2 WHERE id=?1", params![m, id]).map_err(|e| e.to_string())?;
            }
        }
        tx.execute("INSERT INTO meta(key,value) VALUES('cluster_next',?1) ON CONFLICT(key) DO UPDATE SET value=?1", [next.to_string()]).map_err(|e| e.to_string())?;
        for face in doubtful {
            // restored or named since the analysis read it: the user's answer stands
            tx.execute("UPDATE faces SET doubt=1 WHERE id=?1 AND vouched=0 AND state='unreviewed' AND person_id IS NULL", [face])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    // ---- people and review --------------------------------------------------------

    fn snapshot_faces(db: &Connection, ids: &[i64]) -> Result<Vec<FaceState>, String> {
        let mut out = Vec::new();
        for id in ids {
            if let Some(s) = db
                .query_row("SELECT id,person_id,state,suggested_person,suggested_sim,cluster_id,doubt,vouched FROM faces WHERE id=?1", [id], |r| {
                    Ok(FaceState { id: r.get(0)?, person_id: r.get(1)?, state: r.get(2)?, suggested_person: r.get(3)?, suggested_sim: r.get(4)?, cluster_id: r.get(5)?, doubt: r.get(6)?, vouched: r.get(7)? })
                })
                .optional()
                .map_err(|e| e.to_string())?
            {
                out.push(s);
            }
        }
        Ok(out)
    }
    fn snapshot_person(db: &Connection, id: i64) -> Result<Option<PersonState>, String> {
        db.query_row("SELECT id,name,state,merged_into,cover_face_id,cover_manual FROM people WHERE id=?1", [id], |r| {
            Ok(PersonState { id: r.get(0)?, name: r.get(1)?, state: r.get(2)?, merged_into: r.get(3)?, cover_face_id: r.get(4)?, cover_manual: r.get(5)? })
        })
        .optional()
        .map_err(|e| e.to_string())
    }
    /// Refuses ids that are all gone (their photo was scanned again): a change to no face is not a change.
    fn some_exist(db: &Connection, ids: &[i64]) -> Result<(), String> {
        for id in ids {
            if db.query_row("SELECT 1 FROM faces WHERE id=?1", [id], |_| Ok(())).optional().map_err(|e| e.to_string())?.is_some() {
                return Ok(());
            }
        }
        if ids.is_empty() { Ok(()) } else { Err("No such faces".into()) }
    }
    /// The faces themselves and their twins in a RAW+JPG companion.
    fn with_twins(db: &Connection, ids: &[i64]) -> Result<Vec<i64>, String> {
        let mut all: Vec<i64> = ids.to_vec();
        Self::some_exist(db, ids)?;
        for id in ids {
            let Some((path, x, y, w, h)) = db
                .query_row("SELECT path,x,y,w,h FROM faces WHERE id=?1", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?, r.get::<_, f64>(4)?)))
                .optional()
                .map_err(|e| e.to_string())?
            else {
                continue;
            };
            // the photos linked to this one: the one it mirrors, and the ones mirroring it
            let mut linked: Vec<String> = db
                .prepare("SELECT companion_of FROM photos WHERE path=?1 AND companion_of IS NOT NULL UNION SELECT path FROM photos WHERE companion_of=?1")
                .and_then(|mut s| s.query_map([&path], |r| r.get(0)).and_then(|m| m.collect()))
                .map_err(|e| e.to_string())?;
            if let Some(primary) = linked.first().cloned() {
                // a mirror of a primary also links its other mirrors
                let siblings: Vec<String> = db
                    .prepare("SELECT path FROM photos WHERE companion_of=?1 AND path<>?2")
                    .and_then(|mut s| s.query_map(params![primary, path], |r| r.get(0)).and_then(|m| m.collect()))
                    .map_err(|e| e.to_string())?;
                linked.extend(siblings);
            }
            for other in linked {
                let mut q = db.prepare("SELECT id,x,y,w,h FROM faces WHERE path=?1").map_err(|e| e.to_string())?;
                let rows = q
                    .query_map([&other], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?, r.get::<_, f64>(2)?, r.get::<_, f64>(3)?, r.get::<_, f64>(4)?)))
                    .map_err(|e| e.to_string())?;
                for row in rows {
                    let (oid, ox, oy, ow, oh) = row.map_err(|e| e.to_string())?;
                    if iou((x, y, w, h), (ox, oy, ow, oh)) >= SAME_FACE && !all.contains(&oid) {
                        all.push(oid);
                    }
                }
            }
        }
        Ok(all)
    }
    fn push_undo(&self, u: Undo) {
        let mut stack = self.undo.lock().unwrap();
        stack.push(u);
        if stack.len() > UNDO_DEPTH {
            stack.remove(0);
        }
    }
    pub fn can_undo(&self) -> Option<String> {
        self.undo.lock().unwrap().last().map(|u| u.label.clone())
    }

    fn check_person(db: &Connection, id: i64) -> Result<PersonState, String> {
        match Self::snapshot_person(db, id)? {
            Some(p) if p.state == "active" => Ok(p),
            Some(_) => Err("That person is not active".into()),
            None => Err("No such person".into()),
        }
    }
    fn name_taken(db: &Connection, name: &str, except: Option<i64>) -> Result<bool, String> {
        db.query_row("SELECT 1 FROM people WHERE state='active' AND name=?1 COLLATE NOCASE AND id<>?2", params![name, except.unwrap_or(-1)], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
            .map_err(|e| e.to_string())
    }

    /// Creates a person, optionally naming faces after them at once.
    pub fn create_person(&self, name: &str, faces: &[i64]) -> Result<i64, String> {
        let name = clean_name(name)?;
        let id = {
            let db = self.db()?;
            if Self::name_taken(&db, &name, None)? {
                return Err(format!("There is already a person called {name}"));
            }
            // faces that are gone (their photo was scanned again) make no person
            Self::some_exist(&db, faces)?;
            db.execute("INSERT INTO people(name,created_at,uid) VALUES(?1,?2,lower(hex(randomblob(16))))", params![name, now()]).map_err(|e| e.to_string())?;
            db.last_insert_rowid()
        };
        let mut undo = Undo { label: format!("Create {name}"), created_person: Some(id), ..Undo::default() };
        if !faces.is_empty() {
            let inner = self.assign_inner(id, faces)?;
            undo.faces = inner.faces;
            undo.rejections_removed = inner.rejections_removed;
        }
        self.push_undo(undo);
        Ok(id)
    }

    pub fn rename_person(&self, id: i64, name: &str) -> Result<(), String> {
        let name = clean_name(name)?;
        let db = self.db()?;
        let before = Self::check_person(&db, id)?;
        if Self::name_taken(&db, &name, Some(id))? {
            return Err(format!("There is already a person called {name}"));
        }
        db.execute("UPDATE people SET name=?2 WHERE id=?1", params![id, name]).map_err(|e| e.to_string())?;
        drop(db);
        self.push_undo(Undo { label: format!("Rename {}", before.name), people: vec![before], ..Undo::default() });
        Ok(())
    }

    fn assign_inner(&self, person: i64, faces: &[i64]) -> Result<Undo, String> {
        let db = self.db()?;
        let target = Self::check_person(&db, person)?;
        let ids = Self::with_twins(&db, faces)?;
        let mut undo = Undo { label: format!("Name as {}", target.name), faces: Self::snapshot_faces(&db, &ids)?, people: vec![target], ..Undo::default() };
        for id in &ids {
            let had: bool = db.query_row("SELECT COUNT(*) FROM person_rejections WHERE face_id=?1 AND person_id=?2", params![id, person], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())? > 0;
            if had {
                undo.rejections_removed.push((*id, person));
            }
            db.execute("DELETE FROM person_rejections WHERE face_id=?1 AND person_id=?2", params![id, person]).map_err(|e| e.to_string())?;
            db.execute("UPDATE faces SET person_id=?2,state='confirmed',suggested_person=NULL,suggested_sim=NULL,cluster_id=NULL WHERE id=?1", params![id, person]).map_err(|e| e.to_string())?;
        }
        Self::refresh_cover(&db, person)?;
        Ok(undo)
    }
    /// Names faces after a person (confirms them), also their twins in a companion file.
    pub fn assign(&self, person: i64, faces: &[i64]) -> Result<(), String> {
        let undo = self.assign_inner(person, faces)?;
        self.push_undo(undo);
        Ok(())
    }

    /// Takes faces off the person they were named or suggested as and makes them unreviewed again.
    pub fn unassign(&self, faces: &[i64]) -> Result<(), String> {
        let db = self.db()?;
        let ids = Self::with_twins(&db, faces)?;
        let mut undo = Undo { label: "Remove from person".into(), faces: Self::snapshot_faces(&db, &ids)?, ..Undo::default() };
        let mut touched = std::collections::BTreeSet::new();
        for s in &undo.faces {
            if let Some(p) = s.person_id {
                touched.insert(p);
            }
        }
        for id in &ids {
            // it had a name, so it is a face: losing the name does not set it aside as doubtful
            db.execute("UPDATE faces SET vouched=MAX(vouched, person_id IS NOT NULL),doubt=CASE WHEN person_id IS NULL THEN doubt ELSE 0 END,person_id=NULL,state='unreviewed',suggested_person=NULL,suggested_sim=NULL,cluster_id=NULL WHERE id=?1", [id]).map_err(|e| e.to_string())?;
        }
        for p in touched {
            if let Some(ps) = Self::snapshot_person(&db, p)? {
                undo.people.push(ps);
            }
            Self::refresh_cover(&db, p)?;
        }
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// "Not this person": the faces leave that person (or its suggestion) and are never suggested for it again.
    pub fn reject_for_person(&self, person: i64, faces: &[i64]) -> Result<(), String> {
        let db = self.db()?;
        let ids = Self::with_twins(&db, faces)?;
        let mut undo = Undo { label: "Not this person".into(), faces: Self::snapshot_faces(&db, &ids)?, people: Self::snapshot_person(&db, person)?.into_iter().collect(), ..Undo::default() };
        for id in &ids {
            let had: bool = db.query_row("SELECT COUNT(*) FROM person_rejections WHERE face_id=?1 AND person_id=?2", params![id, person], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())? > 0;
            if !had {
                undo.rejections_added.push((*id, person));
            }
            db.execute("INSERT OR IGNORE INTO person_rejections(face_id,person_id) VALUES(?1,?2)", params![id, person]).map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE faces SET vouched=1,doubt=0,person_id=NULL,state='unreviewed',cluster_id=NULL WHERE id=?1 AND person_id=?2",
                params![id, person],
            )
            .map_err(|e| e.to_string())?;
            db.execute("UPDATE faces SET vouched=1,doubt=0,suggested_person=NULL,suggested_sim=NULL WHERE id=?1 AND suggested_person=?2", params![id, person]).map_err(|e| e.to_string())?;
        }
        Self::refresh_cover(&db, person)?;
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// "Not a face" (a false detection): hidden everywhere, kept so a rescan does not bring it back.
    pub fn reject_faces(&self, faces: &[i64]) -> Result<(), String> {
        let db = self.db()?;
        let ids = Self::with_twins(&db, faces)?;
        let mut undo = Undo { label: "Not a face".into(), faces: Self::snapshot_faces(&db, &ids)?, ..Undo::default() };
        let mut touched = std::collections::BTreeSet::new();
        for s in &undo.faces {
            if let Some(p) = s.person_id {
                touched.insert(p);
            }
        }
        for id in &ids {
            db.execute("UPDATE faces SET state='rejected',person_id=NULL,suggested_person=NULL,suggested_sim=NULL,cluster_id=NULL WHERE id=?1", [id]).map_err(|e| e.to_string())?;
        }
        for p in touched {
            if let Some(ps) = Self::snapshot_person(&db, p)? {
                undo.people.push(ps);
            }
            Self::refresh_cover(&db, p)?;
        }
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// Joins `from` into `into`: its faces move over and it disappears from the lists.
    pub fn merge(&self, from: i64, into: i64) -> Result<(), String> {
        if from == into {
            return Err("Choose two different people".into());
        }
        let db = self.db()?;
        let (a, b) = (Self::check_person(&db, from)?, Self::check_person(&db, into)?);
        let moved: Vec<i64> = db
            .prepare("SELECT id FROM faces WHERE person_id=?1")
            .and_then(|mut s| s.query_map([from], |r| r.get(0)).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        let undo = Undo { label: format!("Merge {} into {}", a.name, b.name), faces: Self::snapshot_faces(&db, &moved)?, people: vec![a, b], ..Undo::default() };
        db.execute("UPDATE faces SET person_id=?2 WHERE person_id=?1", params![from, into]).map_err(|e| e.to_string())?;
        db.execute("UPDATE people SET state='merged',merged_into=?2,cover_face_id=NULL WHERE id=?1", params![from, into]).map_err(|e| e.to_string())?;
        db.execute("UPDATE faces SET suggested_person=?2 WHERE suggested_person=?1", params![from, into]).map_err(|e| e.to_string())?;
        // answers about a person who no longer exists go with them
        db.execute("DELETE FROM people_not_same WHERE person_a=?1 OR person_b=?1", [from]).map_err(|e| e.to_string())?;
        Self::refresh_cover(&db, into)?;
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// "Remove person": hides them and keeps their faces out of suggestions and groups; restorable.
    pub fn set_ignored(&self, id: i64, ignored: bool) -> Result<(), String> {
        let db = self.db()?;
        let before = Self::snapshot_person(&db, id)?.ok_or("No such person")?;
        if before.state == "merged" {
            return Err("That person was merged".into());
        }
        if !ignored && Self::name_taken(&db, &before.name, Some(id))? {
            return Err(format!("There is already a person called {}", before.name));
        }
        db.execute("UPDATE people SET state=?2 WHERE id=?1", params![id, if ignored { "ignored" } else { "active" }]).map_err(|e| e.to_string())?;
        if ignored {
            db.execute("UPDATE faces SET suggested_person=NULL,suggested_sim=NULL WHERE suggested_person=?1", [id]).map_err(|e| e.to_string())?;
        }
        let label = format!("{} {}", if ignored { "Remove" } else { "Restore" }, before.name);
        drop(db);
        self.push_undo(Undo { label, people: vec![before], ..Undo::default() });
        Ok(())
    }

    pub fn set_cover(&self, person: i64, face: i64) -> Result<(), String> {
        let db = self.db()?;
        let before = Self::check_person(&db, person)?;
        let ok: bool = db
            .query_row("SELECT COUNT(*) FROM faces WHERE id=?1 AND person_id=?2 AND state='confirmed'", params![face, person], |r| r.get::<_, i64>(0))
            .map_err(|e| e.to_string())?
            > 0;
        if !ok {
            return Err("The cover must be one of the person's faces".into());
        }
        db.execute("UPDATE people SET cover_face_id=?2,cover_manual=1 WHERE id=?1", params![person, face]).map_err(|e| e.to_string())?;
        drop(db);
        self.push_undo(Undo { label: "Set cover".into(), people: vec![before], ..Undo::default() });
        Ok(())
    }

    /// An automatic cover is the person's best face (sharp, frontal, large); a manual one stays while it is theirs.
    fn refresh_cover(db: &Connection, person: i64) -> Result<(), String> {
        let (cover, manual): (Option<i64>, i64) = db.query_row("SELECT cover_face_id,cover_manual FROM people WHERE id=?1", [person], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
        if manual != 0 {
            if let Some(c) = cover {
                let still: bool = db.query_row("SELECT COUNT(*) FROM faces WHERE id=?1 AND person_id=?2 AND state='confirmed'", params![c, person], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())? > 0;
                if still {
                    return Ok(());
                }
            }
        }
        let best: Option<i64> = db
            .query_row(
                "SELECT id FROM faces WHERE person_id=?1 AND state='confirmed' ORDER BY (0.5*score + 0.3*frontal + 0.2*MIN(1.0, w*h*20)) DESC, id LIMIT 1",
                [person],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        db.execute("UPDATE people SET cover_face_id=?2,cover_manual=0 WHERE id=?1", params![person, best]).map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Reverses the latest change; returns its label.
    pub fn undo_last(&self) -> Result<Option<String>, String> {
        let Some(u) = self.undo.lock().unwrap().pop() else { return Ok(None) };
        let mut db = self.db()?;
        let tx = db.transaction().map_err(|e| e.to_string())?;
        for f in &u.faces {
            tx.execute(
                "UPDATE faces SET person_id=?2,state=?3,suggested_person=?4,suggested_sim=?5,cluster_id=?6,doubt=?7,vouched=?8 WHERE id=?1",
                params![f.id, f.person_id, f.state, f.suggested_person, f.suggested_sim, f.cluster_id, f.doubt, f.vouched],
            )
            .map_err(|e| e.to_string())?;
            // a face a later scan missed: its waiting name is undone too
            match f.person_id.filter(|_| f.state == "confirmed") {
                Some(p) => tx.execute("UPDATE kept_answers SET person_id=?2 WHERE face_id=?1", params![f.id, p]),
                None => tx.execute("DELETE FROM kept_answers WHERE face_id=?1", [f.id]),
            }
            .map_err(|e| e.to_string())?;
        }
        for (f, p) in &u.rejections_added {
            tx.execute("DELETE FROM person_rejections WHERE face_id=?1 AND person_id=?2", params![f, p]).map_err(|e| e.to_string())?;
        }
        for (f, p) in &u.rejections_removed {
            tx.execute("INSERT OR IGNORE INTO person_rejections(face_id,person_id) VALUES(?1,?2)", params![f, p]).map_err(|e| e.to_string())?;
        }
        for (id, rep, size) in &u.clusters {
            tx.execute("INSERT OR REPLACE INTO clusters(id,rep_face_id,size) VALUES(?1,?2,?3)", params![id, rep, size]).map_err(|e| e.to_string())?;
        }
        // regrouped since: the group these faces were in is gone, so they wait for the next grouping on their own
        for f in &u.faces {
            tx.execute("UPDATE faces SET cluster_id=NULL WHERE id=?1 AND cluster_id NOT IN (SELECT id FROM clusters)", [f.id]).map_err(|e| e.to_string())?;
        }
        for (a, b) in &u.links_added {
            tx.execute("DELETE FROM face_links WHERE face_a=?1 AND face_b=?2", params![a, b]).map_err(|e| e.to_string())?;
        }
        for (a, b) in &u.groups_not_same_added {
            tx.execute("DELETE FROM groups_not_same WHERE face_a=?1 AND face_b=?2", params![a, b]).map_err(|e| e.to_string())?;
        }
        for (a, b) in &u.people_not_same_added {
            tx.execute("DELETE FROM people_not_same WHERE person_a=?1 AND person_b=?2", params![a, b]).map_err(|e| e.to_string())?;
        }
        if let Some(id) = u.created_person {
            tx.execute("DELETE FROM people WHERE id=?1", [id]).map_err(|e| e.to_string())?;
        }
        for p in &u.people {
            tx.execute(
                "UPDATE people SET name=?2,state=?3,merged_into=?4,cover_face_id=?5,cover_manual=?6 WHERE id=?1",
                params![p.id, p.name, p.state, p.merged_into, p.cover_face_id, p.cover_manual],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(Some(u.label))
    }

    // ---- groups and pairs ------------------------------------------------------------

    /// The group's best faces (its representative first), to remember it by.
    fn group_keys(db: &Connection, group: i64) -> Result<Vec<i64>, String> {
        db.prepare(
            "SELECT f.id FROM faces f JOIN clusters c ON c.id=f.cluster_id WHERE f.cluster_id=?1 AND f.state='unreviewed' AND f.person_id IS NULL
             ORDER BY (f.id=c.rep_face_id) DESC, f.score DESC, f.id LIMIT 3",
        )
        .and_then(|mut s| s.query_map([group], |r| r.get(0)).and_then(|m| m.collect()))
        .map_err(|e| e.to_string())
    }
    fn cluster_row(db: &Connection, group: i64) -> Result<Option<(i64, i64, i64)>, String> {
        db.query_row("SELECT id,rep_face_id,size FROM clusters WHERE id=?1", [group], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional().map_err(|e| e.to_string())
    }

    /// Joins two unnamed groups without naming them. The decision is remembered (links between their best faces), so
    /// the next analysis keeps them together; undo splits them again.
    pub fn merge_groups(&self, from: i64, into: i64) -> Result<(), String> {
        if from == into {
            return Err("Choose two different groups".into());
        }
        let db = self.db()?;
        let (a, b) = (Self::cluster_row(&db, from)?.ok_or("No such group")?, Self::cluster_row(&db, into)?.ok_or("No such group")?);
        let (ka, kb) = (Self::group_keys(&db, from)?, Self::group_keys(&db, into)?);
        let moved: Vec<i64> = db
            .prepare("SELECT id FROM faces WHERE cluster_id=?1 OR cluster_id=?2")
            .and_then(|mut s| s.query_map(params![from, into], |r| r.get(0)).and_then(|m| m.collect()))
            .map_err(|e| e.to_string())?;
        let members = Self::with_twins(&db, &moved)?;
        let mut undo = Undo { label: "Merge groups".into(), faces: Self::snapshot_faces(&db, &members)?, clusters: vec![a, b], ..Undo::default() };
        for (x, y) in ka.iter().zip(&kb) {
            let (lo, hi) = (*x.min(y), *x.max(y));
            let had = db.execute("INSERT OR IGNORE INTO face_links(face_a,face_b) VALUES(?1,?2)", params![lo, hi]).map_err(|e| e.to_string())? > 0;
            if had {
                undo.links_added.push((lo, hi));
            }
        }
        // the user called them one person: none of them is set aside as doubtful later
        for id in &members {
            db.execute("UPDATE faces SET vouched=1,doubt=0 WHERE id=?1", [id]).map_err(|e| e.to_string())?;
        }
        db.execute("UPDATE faces SET cluster_id=?2 WHERE cluster_id=?1", params![from, into]).map_err(|e| e.to_string())?;
        db.execute("DELETE FROM clusters WHERE id=?1", [from]).map_err(|e| e.to_string())?;
        db.execute("UPDATE clusters SET size=(SELECT COUNT(*) FROM faces WHERE cluster_id=?1) WHERE id=?1", [into]).map_err(|e| e.to_string())?;
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// "Not the same" for two groups, or two people: remembered, so neither a suggestion nor the automatic merge joins them.
    pub fn not_same(&self, a: Side, b: Side) -> Result<(), String> {
        let db = self.db()?;
        let mut undo = Undo { label: "Not the same".into(), ..Undo::default() };
        match (a, b) {
            (Side::Group { id: x }, Side::Group { id: y }) => {
                if x == y {
                    return Err("Choose two different groups".into());
                }
                Self::cluster_row(&db, x)?.ok_or("No such group")?;
                Self::cluster_row(&db, y)?.ok_or("No such group")?;
                let (kx, ky) = (Self::group_keys(&db, x)?, Self::group_keys(&db, y)?);
                for f in &kx {
                    for g in &ky {
                        let (lo, hi) = (*f.min(g), *f.max(g));
                        if db.execute("INSERT OR IGNORE INTO groups_not_same(face_a,face_b) VALUES(?1,?2)", params![lo, hi]).map_err(|e| e.to_string())? > 0 {
                            undo.groups_not_same_added.push((lo, hi));
                        }
                    }
                }
            }
            (Side::Person { id: x }, Side::Person { id: y }) => {
                if x == y {
                    return Err("Choose two different people".into());
                }
                Self::check_person(&db, x)?;
                Self::check_person(&db, y)?;
                let (lo, hi) = (x.min(y), x.max(y));
                if db.execute("INSERT OR IGNORE INTO people_not_same(person_a,person_b) VALUES(?1,?2)", params![lo, hi]).map_err(|e| e.to_string())? > 0 {
                    undo.people_not_same_added.push((lo, hi));
                }
            }
            (Side::Group { id: g }, Side::Person { id: p }) | (Side::Person { id: p }, Side::Group { id: g }) => {
                // a group that is not them: every face of it is "not this person"
                Self::check_person(&db, p)?;
                let faces: Vec<i64> = db
                    .prepare("SELECT id FROM faces WHERE cluster_id=?1 AND state='unreviewed' AND person_id IS NULL")
                    .and_then(|mut s| s.query_map([g], |r| r.get(0)).and_then(|m| m.collect()))
                    .map_err(|e| e.to_string())?;
                drop(db);
                return self.reject_for_person(p, &faces);
            }
        }
        drop(db);
        self.push_undo(undo);
        Ok(())
    }

    /// The pairs of faces the user joined: the analysis keeps their groups together.
    pub fn face_links(&self) -> Result<Vec<(i64, i64)>, String> {
        let db = self.db()?;
        let mut q = db.prepare("SELECT face_a,face_b FROM face_links").map_err(|e| e.to_string())?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }
    /// The pairs of faces whose groups the user said are not the same person.
    pub fn groups_not_same(&self) -> Result<Vec<(i64, i64)>, String> {
        let db = self.db()?;
        let mut q = db.prepare("SELECT face_a,face_b FROM groups_not_same").map_err(|e| e.to_string())?;
        let rows = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }
    /// What the suggestions must not offer, in current group and person ids.
    pub fn suggestion_skips(&self) -> Result<Skips, String> {
        let db = self.db()?;
        let mut skips = Skips::default();
        let owner = |db: &Connection| -> Result<HashMap<i64, i64>, String> {
            let mut q = db.prepare("SELECT id,cluster_id FROM faces WHERE cluster_id IS NOT NULL AND state='unreviewed' AND person_id IS NULL").map_err(|e| e.to_string())?;
            let rows = q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())?;
            rows.collect::<Result<HashMap<_, _>, _>>().map_err(|e| e.to_string())
        };
        let of = owner(&db)?;
        let mut q = db.prepare("SELECT face_a,face_b FROM groups_not_same").map_err(|e| e.to_string())?;
        for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
            let (a, b) = row.map_err(|e| e.to_string())?;
            if let (Some(x), Some(y)) = (of.get(&a), of.get(&b)) {
                skips.groups.insert((*x.min(y), *x.max(y)));
            }
        }
        let mut q = db.prepare("SELECT person_a,person_b FROM people_not_same").map_err(|e| e.to_string())?;
        for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
            skips.people.insert(row.map_err(|e| e.to_string())?);
        }
        let mut q = db.prepare("SELECT face_id,person_id FROM person_rejections").map_err(|e| e.to_string())?;
        for row in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())? {
            let (f, p) = row.map_err(|e| e.to_string())?;
            if let Some(g) = of.get(&f) {
                skips.group_person.insert((*g, p));
            }
        }
        Ok(skips)
    }

    // ---- privacy ------------------------------------------------------------------

    /// Every face, person, group and scan record: gone, and the file shrunk.
    pub fn delete_all(&self) -> Result<(), String> {
        let db = self.db()?;
        // under the connection: a scan that began before this may not write after it (`put_scan_at`)
        self.epoch.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        db.execute_batch("DELETE FROM kept_answers; DELETE FROM person_rejections; DELETE FROM groups_not_same; DELETE FROM face_links; DELETE FROM people_not_same; DELETE FROM clusters; DELETE FROM faces; DELETE FROM people; DELETE FROM photos; DELETE FROM rot_done; DELETE FROM meta;")
            .map_err(|e| e.to_string())?;
        // VACUUM rewrites the file through the log, so the log is emptied after it: with secure_delete on (from_connection)
        // neither the main file nor the log keeps a deleted name
        // (a reader elsewhere can make VACUUM wait out; the rows are gone and overwritten either way)
        let _ = db.execute_batch("VACUUM;");
        let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        self.undo.lock().unwrap().clear();
        Ok(())
    }
    /// The face data in the file was replaced under this store (a restore, through another connection): work begun
    /// before may not write into it (`put_scan_at`).
    pub fn replaced(&self) -> Result<(), String> {
        let _db = self.db()?;
        self.epoch.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        self.undo.lock().unwrap().clear();
        Ok(())
    }
    /// The epoch a scan starts at (`put_scan_at`).
    pub fn epoch(&self) -> u64 {
        self.epoch.load(std::sync::atomic::Ordering::Acquire)
    }
    fn same_epoch(&self, epoch: u64) -> Result<(), String> {
        if self.epoch() == epoch { Ok(()) } else { Err("the face data was deleted while this photo was scanned".into()) }
    }
    /// This store's identity: a random id, new after `delete_all` and after a restore. Crops and the page's picture cache
    /// are kept per instance, so a face id given again after either never shows an old picture.
    pub fn instance(&self) -> Result<String, String> {
        let db = self.db()?;
        db.execute("INSERT OR IGNORE INTO meta(key,value) VALUES('instance', lower(hex(randomblob(16))))", []).map_err(|e| e.to_string())?;
        db.query_row("SELECT value FROM meta WHERE key='instance'", [], |r| r.get(0)).map_err(|e| e.to_string())
    }
    /// After a restore: the folders to scan were asked for elsewhere (another computer, or before), so none is asked for
    /// now, and the store is a new instance (its face ids may be ones this computer gave other faces).
    fn forget_after_restore(&self) -> Result<(), String> {
        self.db()?
            .execute_batch("DELETE FROM meta WHERE key IN ('folders','folders_known','instance');")
            .map_err(|e| e.to_string())?;
        self.instance().map(|_| ())
    }
    /// Scan records and faces only, keeping the people (a re-scan after a model change).
    #[cfg(test)]
    pub fn clear_index(&self) -> Result<(), String> {
        let db = self.db()?;
        db.execute_batch("DELETE FROM person_rejections; DELETE FROM groups_not_same; DELETE FROM face_links; DELETE FROM clusters; DELETE FROM faces; DELETE FROM photos; UPDATE people SET cover_face_id=NULL;")
            .map_err(|e| e.to_string())?;
        self.undo.lock().unwrap().clear();
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn store() -> FaceStore {
        FaceStore::from_connection(Connection::open_in_memory().unwrap()).unwrap()
    }
    pub(crate) fn nf(x: f32, e0: f32) -> NewFace {
        let mut emb = vec![0.0; 128];
        emb[0] = e0;
        emb[1] = (1.0 - e0 * e0).max(0.0).sqrt();
        NewFace { x, y: 0.2, w: 0.2, h: 0.25, score: 0.9, lm: [0.0; 10], frontal: 0.8, roll: 1.0, aligned: true, emb, strength: None }
    }
    pub(crate) fn scan(s: &FaceStore, path: &str, faces: &[NewFace]) -> Vec<i64> {
        s.put_scan(path, "fp", "m1", 1000, 800, faces, None).unwrap()
    }

    #[test]
    fn the_schema_is_created_once_and_a_newer_one_is_refused() {
        let s = store();
        assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
        // a database of the first version gains the pair tables and keeps its data
        let old = Connection::open_in_memory().unwrap();
        old.execute_batch(&format!("BEGIN; {} PRAGMA user_version = 1; COMMIT;", LADDER[0])).unwrap();
        old.execute("INSERT INTO people(name,created_at) VALUES('Ann',1)", []).unwrap();
        let migrated = FaceStore::from_connection(old).unwrap();
        assert_eq!(migrated.schema_version().unwrap(), SCHEMA_VERSION);
        assert_eq!(migrated.list_people(false).unwrap().len(), 1);
        assert!(migrated.face_links().unwrap().is_empty());
        let db = Connection::open_in_memory().unwrap();
        db.pragma_update(None, "user_version", 99).unwrap();
        assert!(FaceStore::from_connection(db).is_err());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("faces.sqlite");
        {
            let s = FaceStore::open(&path).unwrap();
            scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        }
        let s = FaceStore::open(&path).unwrap();
        assert_eq!(s.totals().unwrap().faces, 1, "reopening keeps the data and does not migrate again");
    }

    #[test]
    fn a_scan_replaces_the_photo_and_is_current_only_for_its_model_and_file() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.0)]);
        assert_eq!(ids.len(), 2);
        assert!(s.is_current("/a.jpg", "fp", "m1").unwrap());
        assert!(!s.is_current("/a.jpg", "other", "m1").unwrap() && !s.is_current("/a.jpg", "fp", "m2").unwrap());
        scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        assert_eq!(s.faces_of_photo("/a.jpg").unwrap().len(), 1);
        assert_eq!(s.embedding(s.faces_of_photo("/a.jpg").unwrap()[0].id).unwrap().unwrap().len(), 128);
    }

    #[test]
    fn the_bounding_box_check_rejects_nonsense() {
        let s = store();
        let mut bad = nf(0.9, 1.0);
        bad.w = 0.3; // runs off the picture
        assert!(s.put_scan("/a.jpg", "fp", "m1", 10, 10, &[bad], None).is_err());
        assert_eq!(s.totals().unwrap().photos, 0, "the failed scan left nothing behind");
    }

    #[test]
    fn people_are_created_named_uniquely_and_renamed() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let ann = s.create_person("  Ann   Lee ", &[ids[0]]).unwrap();
        assert_eq!(s.list_people(false).unwrap()[0].name, "Ann Lee");
        assert_eq!(s.list_people(false).unwrap()[0].faces, 1);
        assert!(s.create_person("ann lee", &[]).is_err(), "names are unique, ignoring case");
        assert!(s.create_person("   ", &[]).is_err());
        assert!(s.create_person(&"x".repeat(81), &[]).is_err());
        let bob = s.create_person("Bob", &[ids[1]]).unwrap();
        assert!(s.rename_person(bob, "ANN LEE").is_err());
        s.rename_person(bob, "Robert").unwrap();
        assert_eq!(s.list_people(false).unwrap().iter().map(|p| p.name.clone()).collect::<Vec<_>>(), ["Ann Lee", "Robert"]);
        assert_ne!(ann, bob);
    }

    #[test]
    fn assigning_confirms_sets_an_automatic_cover_and_undo_restores() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let p = s.create_person("Ann", &[]).unwrap();
        s.assign(p, &ids).unwrap();
        let people = s.list_people(false).unwrap();
        assert_eq!((people[0].faces, people[0].photos), (2, 1));
        assert!(people[0].cover_face_id.is_some() && !people[0].cover_manual);
        assert_eq!(s.face(ids[0]).unwrap().unwrap().state, "confirmed");
        assert_eq!(s.can_undo().as_deref(), Some("Name as Ann"));
        s.undo_last().unwrap();
        let f = s.face(ids[0]).unwrap().unwrap();
        assert_eq!((f.person_id, f.state.as_str()), (None, "unreviewed"));
        s.undo_last().unwrap(); // the creation
        assert!(s.list_people(false).unwrap().is_empty());
        assert_eq!(s.undo_last().unwrap(), None);
    }

    #[test]
    fn a_manual_cover_stays_while_the_face_is_theirs() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let p = s.create_person("Ann", &ids).unwrap();
        s.set_cover(p, ids[1]).unwrap();
        assert!(s.list_people(false).unwrap()[0].cover_manual);
        s.assign(p, &[ids[0]]).unwrap();
        assert_eq!(s.list_people(false).unwrap()[0].cover_face_id, Some(ids[1]));
        s.unassign(&[ids[1]]).unwrap();
        let after = &s.list_people(false).unwrap()[0];
        assert_eq!((after.cover_face_id, after.cover_manual), (Some(ids[0]), false), "the cover fell back to a face they still have");
        assert!(s.set_cover(p, ids[1]).is_err(), "not their face any more");
    }

    #[test]
    fn merge_moves_faces_hides_the_source_and_undo_brings_it_back() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let a = s.create_person("Ann", &[ids[0]]).unwrap();
        let b = s.create_person("Anne", &[ids[1]]).unwrap();
        assert!(s.merge(a, a).is_err());
        s.merge(b, a).unwrap();
        let people = s.list_people(false).unwrap();
        assert_eq!((people.len(), people[0].faces), (1, 2));
        assert!(s.merge(b, a).is_err(), "a merged person cannot be merged again");
        assert_eq!(s.face(ids[1]).unwrap().unwrap().person_id, Some(a));
        s.undo_last().unwrap();
        assert_eq!(s.list_people(false).unwrap().len(), 2);
        assert_eq!(s.face(ids[1]).unwrap().unwrap().person_id, Some(b));
    }

    #[test]
    fn ignored_people_leave_the_lists_and_suggestions_and_can_be_restored() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let a = s.create_person("Ann", &[ids[0]]).unwrap();
        s.set_analysis(&[(ids[1], a, 0.6)], &[]).unwrap();
        assert_eq!(s.list_people(false).unwrap()[0].suggestions, 1);
        s.set_ignored(a, true).unwrap();
        assert!(s.list_people(false).unwrap().is_empty());
        assert_eq!(s.list_people(true).unwrap().len(), 1);
        assert!(s.exemplars("m1").unwrap().is_empty(), "an ignored person is nobody's exemplar");
        assert!(s.face(ids[1]).unwrap().unwrap().suggested_person.is_none());
        let again = s.create_person("Ann", &[]).unwrap(); // the name is free while they are removed
        assert!(s.set_ignored(a, false).is_err(), "restoring would duplicate a name");
        s.rename_person(again, "Ann 2").unwrap();
        s.set_ignored(a, false).unwrap();
        assert_eq!(s.list_people(false).unwrap().len(), 2);
    }

    #[test]
    fn rejecting_for_a_person_keeps_the_face_out_of_their_suggestions() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let a = s.create_person("Ann", &[ids[0]]).unwrap();
        s.assign(a, &[ids[1]]).unwrap();
        s.reject_for_person(a, &[ids[1]]).unwrap();
        let f = s.face(ids[1]).unwrap().unwrap();
        assert_eq!((f.person_id, f.state.as_str()), (None, "unreviewed"));
        let unnamed = s.unnamed("m1").unwrap();
        assert_eq!(unnamed.iter().find(|u| u.id == ids[1]).unwrap().skip, vec![a], "the analysis is told who it must not suggest");
        s.undo_last().unwrap();
        assert!(s.unnamed("m1").unwrap().iter().all(|u| u.id != ids[1]));
        assert_eq!(s.face(ids[1]).unwrap().unwrap().person_id, Some(a));
        // naming the face after them again clears the rejection
        s.reject_for_person(a, &[ids[1]]).unwrap();
        s.assign(a, &[ids[1]]).unwrap();
        s.unassign(&[ids[1]]).unwrap();
        assert!(s.unnamed("m1").unwrap().iter().find(|u| u.id == ids[1]).unwrap().skip.is_empty());
    }

    #[test]
    fn not_a_face_hides_it_and_survives_a_rescan() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        s.reject_faces(&[ids[0]]).unwrap();
        assert_eq!(s.faces_of_photo("/a.jpg").unwrap().len(), 1);
        scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let faces = s.faces_of_photo("/a.jpg").unwrap();
        assert_eq!(faces.len(), 1, "the same box is still rejected after the photo is scanned again");
        assert!(s.unnamed("m1").unwrap().len() == 1);
    }

    #[test]
    fn a_rescan_keeps_the_review_of_faces_that_are_still_there() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let a = s.create_person("Ann", &[ids[0]]).unwrap();
        s.reject_for_person(a, &[ids[1]]).unwrap();
        // the detector moves the boxes a little and finds a third face
        let mut moved = nf(0.11, 1.0);
        moved.w = 0.19;
        let again = s.put_scan("/a.jpg", "fp2", "m2", 1000, 800, &[moved, nf(0.5, 0.2), nf(0.8, 0.5)], None).unwrap();
        assert_eq!(s.face(again[0]).unwrap().unwrap().person_id, Some(a));
        assert_eq!(s.face(again[0]).unwrap().unwrap().state, "confirmed");
        assert_eq!(s.face(again[2]).unwrap().unwrap().state, "unreviewed");
        assert_eq!(s.list_people(false).unwrap()[0].faces, 1);
    }

    #[test]
    fn faces_that_are_gone_are_refused_and_make_no_person() {
        let s = store();
        let old = scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        let ann = s.create_person("Ann", &old).unwrap();
        s.unassign(&old).unwrap();
        s.put_scan("/a.jpg", "fp2", "m2", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        assert!(s.face(old[0]).unwrap().is_none());
        for r in [s.create_person("Ben", &old).map(|_| ()), s.assign(ann, &old), s.reject_faces(&old)] {
            assert_eq!(r, Err("No such faces".to_string()));
        }
        assert_eq!(s.list_people(true).unwrap().len(), 1);
        assert!(s.create_person("Empty", &[]).is_ok());
    }

    #[test]
    fn a_group_id_means_the_same_faces_for_good() {
        let s = store();
        let f = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.2, 0.9), nf(0.3, 0.8), nf(0.4, 0.7), nf(0.5, 0.6)]);
        s.set_analysis(&[], &[(f[0], vec![f[0], f[1]]), (f[2], vec![f[2], f[3]])]).unwrap();
        let id_of = |face: i64| s.face(face).unwrap().unwrap().cluster_id;
        let (one, two) = (id_of(f[0]).unwrap(), id_of(f[2]).unwrap());
        // the second group grew, the first is as it was, in another order
        s.set_analysis(&[], &[(f[2], vec![f[2], f[3], f[4]]), (f[1], vec![f[1], f[0]])]).unwrap();
        assert_eq!(id_of(f[0]), Some(one));
        let grown = id_of(f[2]).unwrap();
        assert!(grown > two);
        assert!(s.list_faces(&FaceFilter::Cluster { id: two }, 0, 10).unwrap().is_empty());
        // named, then regrouped with no groups at all: neither id comes back
        let ann = s.create_person("Ann", &[f[0], f[1]]).unwrap();
        s.set_analysis(&[], &[]).unwrap();
        s.set_analysis(&[], &[(f[2], vec![f[2], f[4]])]).unwrap();
        assert!(id_of(f[2]).unwrap() > grown);
        // Undo after a regroup: the faces are unnamed and on their own, not in whatever took the place of their group
        s.undo_last().unwrap();
        assert_eq!((id_of(f[0]), id_of(f[1])), (None, None));
        assert!(s.list_faces(&FaceFilter::Person { id: ann }, 0, 10).unwrap().is_empty());
        assert!(s.list_faces(&FaceFilter::Unknown, 0, 10).unwrap().iter().any(|x| x.id == f[0]));
    }

    #[test]
    fn analysis_results_are_listed_by_group_suggestion_and_unknown() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.3, 0.9), nf(0.5, 0.2), nf(0.7, 0.1)]);
        let a = s.create_person("Ann", &[ids[0]]).unwrap();
        s.set_analysis(&[(ids[3], a, 0.52)], &[(ids[1], vec![ids[1], ids[2]])]).unwrap();
        let t = s.totals().unwrap();
        assert_eq!((t.faces, t.people, t.groups, t.suggestions, t.unreviewed), (4, 1, 1, 1, 3));
        let g = s.list_clusters().unwrap();
        assert_eq!((g[0].size, g[0].rep_face_id), (2, ids[1]));
        assert_eq!(s.list_faces(&FaceFilter::Cluster { id: g[0].id }, 0, 10).unwrap().len(), 2);
        assert_eq!(s.list_faces(&FaceFilter::Suggested { id: a }, 0, 10).unwrap()[0].id, ids[3]);
        assert!(s.list_faces(&FaceFilter::Unknown, 0, 10).unwrap().is_empty());
        assert_eq!(s.list_faces(&FaceFilter::Person { id: a }, 0, 10).unwrap().len(), 1);
        // confirming a grouped face takes it out of the group listing
        s.assign(a, &[ids[1]]).unwrap();
        assert_eq!(s.list_faces(&FaceFilter::Cluster { id: g[0].id }, 0, 10).unwrap().len(), 1);
        // a new analysis replaces the old one and leaves the named alone
        s.set_analysis(&[], &[]).unwrap();
        assert_eq!(s.totals().unwrap().groups, 0);
        assert_eq!(s.face(ids[1]).unwrap().unwrap().person_id, Some(a));
        assert_eq!(s.list_faces(&FaceFilter::Unknown, 0, 10).unwrap().len(), 2);
    }

    #[test]
    fn raw_and_jpg_companions_share_faces_and_review_decisions() {
        let s = store();
        assert_eq!(s.companion("/d/IMG_1.jpg", 4000, 3000, "m1").unwrap(), None);
        let a = scan(&s, "/d/IMG_1.cr3", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        assert_eq!(s.companion("/d/IMG_1.jpg", 1250, 1000, "m1").unwrap().as_deref(), Some("/d/IMG_1.cr3"));
        assert_eq!(s.companion("/d/IMG_1.jpg", 1200, 1600, "m1").unwrap(), None, "another shape is another picture");
        assert_eq!(s.companion("/d/IMG_10.jpg", 1250, 1000, "m1").unwrap(), None, "another stem");
        let b = s.put_scan("/d/IMG_1.jpg", "fp", "m1", 1250, 1000, &[nf(0.1, 1.0), nf(0.5, 0.2)], Some("/d/IMG_1.cr3")).unwrap();
        let p = s.create_person("Ann", &[b[0]]).unwrap();
        assert_eq!(s.face(a[0]).unwrap().unwrap().person_id, Some(p), "naming one names its twin");
        // a mirror scanned later starts with the primary's decisions
        let copy = s.new_faces_of("/d/IMG_1.cr3").unwrap();
        assert_eq!(copy.len(), 2);
        let c = s.put_scan("/d/IMG_1.tif", "fp", "m1", 1250, 1000, &copy, Some("/d/IMG_1.cr3")).unwrap();
        assert_eq!(s.face(c[0]).unwrap().unwrap().person_id, Some(p));
        assert_eq!(s.face(c[1]).unwrap().unwrap().state, "unreviewed");
        assert_eq!(s.face(a[1]).unwrap().unwrap().person_id, None);
        s.reject_faces(&[a[1]]).unwrap();
        assert_eq!(s.face(b[1]).unwrap().unwrap().state, "rejected");
        assert_eq!(s.face(c[1]).unwrap().unwrap().state, "rejected", "every mirror of the primary follows");
        assert_eq!(s.list_people(false).unwrap()[0].faces, 3);
    }

    /// The two files of a pair scanned at the same moment: each asked for its companion before the other was stored.
    #[test]
    fn a_pair_scanned_at_once_is_linked_and_shares_names() {
        let s = store();
        assert_eq!(s.companion("/d/IMG_1.CR3", 1000, 800, "m1").unwrap(), None);
        assert_eq!(s.companion("/d/IMG_1.jpg", 1000, 800, "m1").unwrap(), None);
        let raw = scan(&s, "/d/IMG_1.CR3", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        // found on its own, so not in quite the same place
        let jpg = scan(&s, "/d/IMG_1.jpg", &[nf(0.105, 1.0), nf(0.5, 0.2)]);
        let ann = s.create_person("Ann", &[raw[0]]).unwrap();
        assert_eq!(s.face(jpg[0]).unwrap().unwrap().person_id, Some(ann), "naming one names its twin");
        assert_eq!(s.face(jpg[1]).unwrap().unwrap().person_id, None);
        let uid: String = s.db().unwrap().query_row("SELECT uid FROM people WHERE id=?1", [ann], |r| r.get(0)).unwrap();
        let filter = crate::search_filters::PeopleFilter {
            include: vec![crate::search_filters::PersonRef { source: crate::search_filters::PersonSource::Local, id: uid }],
            ..Default::default()
        };
        assert_eq!(s.filter_paths(&filter).unwrap().allow.unwrap().len(), 2, "both files are found");
        // another shape, another folder and another name stay apart
        s.put_scan("/d/IMG_2.CR3", "fp", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        s.put_scan("/d/IMG_2.jpg", "fp", "m1", 1000, 1000, &[nf(0.1, 1.0)], None).unwrap();
        scan(&s, "/d/Processed/IMG_2.jpg", &[nf(0.1, 1.0)]);
        let linked: i64 = s.db().unwrap().query_row("SELECT COUNT(*) FROM photos WHERE companion_of IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(linked, 1);
    }

    #[test]
    fn linking_a_pair_carries_names_both_ways_and_overwrites_no_answer() {
        let s = store();
        let raw = scan(&s, "/d/IMG_1.CR3", &[nf(0.1, 1.0), nf(0.4, 0.2), nf(0.7, 0.5)]);
        let jpg = scan(&s, "/d/IMG_1.jpg", &[nf(0.1, 1.0), nf(0.4, 0.2), nf(0.7, 0.5)]);
        // as a scan of both at once stored them before
        s.db().unwrap().execute_batch("UPDATE photos SET companion_of=NULL; DELETE FROM meta WHERE key='pairs_linked'").unwrap();
        let ann = s.create_person("Ann", &[jpg[0]]).unwrap();
        let bob = s.create_person("Bob", &[raw[1]]).unwrap();
        s.assign(ann, &[jpg[1]]).unwrap();
        s.reject_for_person(bob, &[raw[2]]).unwrap();
        s.assign(bob, &[jpg[2]]).unwrap();
        assert_eq!(s.face(raw[0]).unwrap().unwrap().person_id, None);
        let db = s.db.into_inner().unwrap();
        let s = FaceStore::from_connection(db).unwrap();
        let person = |id: i64| s.face(id).unwrap().unwrap().person_id;
        assert_eq!(person(raw[0]), Some(ann), "the name reaches the other file");
        assert_eq!((person(raw[1]), person(jpg[1])), (Some(bob), Some(ann)), "two different answers both stay");
        assert_eq!(person(raw[2]), None, "a face the user said is not Bob is not named Bob");
        s.unassign(&[raw[0]]).unwrap();
        assert_eq!(person(jpg[0]), None, "linked from now on");
    }

    /// Both files are scanned again at once, each having found the other: neither may end up mirroring itself.
    #[test]
    fn a_pair_scanned_again_at_once_never_mirrors_in_a_circle() {
        let s = store();
        scan(&s, "/d/IMG_1.CR3", &[nf(0.1, 1.0)]);
        scan(&s, "/d/IMG_1.jpg", &[nf(0.1, 1.0)]);
        s.db().unwrap().execute_batch("UPDATE photos SET companion_of=NULL").unwrap();
        s.put_scan("/d/IMG_1.jpg", "fp2", "m1", 1000, 800, &[nf(0.1, 1.0)], Some("/d/IMG_1.CR3")).unwrap();
        s.put_scan("/d/IMG_1.CR3", "fp2", "m1", 1000, 800, &[nf(0.1, 1.0)], Some("/d/IMG_1.jpg")).unwrap();
        // a third file joins the same primary
        s.put_scan("/d/IMG_1.tif", "fp", "m1", 1000, 800, &[nf(0.1, 1.0)], Some("/d/IMG_1.jpg")).unwrap();
        let db = s.db().unwrap();
        let mut q = db.prepare("SELECT path,companion_of FROM photos ORDER BY path").unwrap();
        let rows: Vec<(String, Option<String>)> = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<Result<_, _>>().unwrap();
        let raw = Some("/d/IMG_1.CR3".to_string());
        assert_eq!(rows, [("/d/IMG_1.CR3".to_string(), None), ("/d/IMG_1.jpg".to_string(), raw.clone()), ("/d/IMG_1.tif".to_string(), raw)]);
    }

    #[test]
    fn naming_a_face_in_a_crowd_leaves_its_neighbour_in_the_other_file_alone() {
        let s = store();
        let small = |x: f32, e: f32| NewFace { w: 0.03, h: 0.04, ..nf(x, e) };
        let faces = [small(0.10, 1.0), small(0.14, 0.2)];
        let raw = scan(&s, "/d/IMG_1.CR3", &faces);
        let jpg = s.put_scan("/d/IMG_1.jpg", "fp", "m1", 1000, 800, &faces, Some("/d/IMG_1.CR3")).unwrap();
        let ann = s.create_person("Ann", &[raw[0]]).unwrap();
        assert_eq!(s.face(jpg[0]).unwrap().unwrap().person_id, Some(ann));
        assert_eq!(s.face(jpg[1]).unwrap().unwrap().person_id, None, "the person beside Ann is not Ann");
    }

    #[test]
    #[ignore = "a timing: 40,000 pairs stored apart"]
    fn linking_a_large_store_timing() {
        let s = store();
        {
            let db = s.db().unwrap();
            db.execute_batch("BEGIN; DELETE FROM meta WHERE key='pairs_linked'").unwrap();
            for i in 0..80_000 {
                let path = format!("/d/{}/IMG_{:05}.{}", i / 2000, i / 2, if i % 2 == 0 { "CR3" } else { "jpg" });
                db.execute("INSERT INTO photos(path,fingerprint,model,scanned_at,width,height,shot) VALUES(?1,'f','m1',1,1000,800,?2)", params![path, shot_key(&path)]).unwrap();
                db.execute("INSERT INTO faces(path,x,y,w,h,score,lm,frontal,roll,aligned,emb,model) VALUES(?1,0.1,0.1,0.2,0.2,0.9,x'',1,0,1,x'','m1')", [&path]).unwrap();
            }
            db.execute_batch("COMMIT").unwrap();
        }
        let start = std::time::Instant::now();
        FaceStore::link_stored_pairs(&mut s.db().unwrap()).unwrap();
        eprintln!("linked in {:?}", start.elapsed());
        let linked: i64 = s.db().unwrap().query_row("SELECT COUNT(*) FROM photos WHERE companion_of IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(linked, 40_000);
    }

    /// The name shown on each face of a photo, left to right.
    fn names_on(s: &FaceStore, path: &str) -> Vec<Option<String>> {
        s.photo_faces(path).unwrap().into_iter().map(|f| f.name).collect()
    }

    #[test]
    fn a_name_comes_back_when_a_later_scan_finds_the_face_again() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.6, 0.1)]);
        s.create_person("Jen", &ids[..1]).unwrap();
        // this scan misses Jen's face, the next one finds it
        scan(&s, "/a.jpg", &[nf(0.6, 0.1)]);
        assert_eq!(names_on(&s, "/a.jpg"), [None]);
        scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.6, 0.1)]);
        assert_eq!(names_on(&s, "/a.jpg"), [Some("Jen".into()), None]);
    }

    #[test]
    fn a_name_comes_back_after_a_failed_scan() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        s.create_person("Jen", &ids).unwrap();
        s.put_failure("/a.jpg", "fp", "m1", "failed", "cannot decode").unwrap();
        scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        assert_eq!(names_on(&s, "/a.jpg"), [Some("Jen".into())]);
    }

    #[test]
    fn a_name_comes_back_with_a_photo_the_accelerator_had_dropped() {
        let s = store();
        let ids = scan(&s, "/nas/a.jpg", &[nf(0.1, 1.0)]);
        s.create_person("Jen", &ids).unwrap();
        assert!(s.delete_photo_at(s.epoch(), "/nas/a.jpg").unwrap());
        scan(&s, "/nas/a.jpg", &[nf(0.1, 1.0)]);
        assert_eq!(names_on(&s, "/nas/a.jpg"), [Some("Jen".into())]);
    }

    #[test]
    fn a_name_follows_a_photo_moved_on_the_nas_in_either_order() {
        for added_first in [false, true] {
            let s = store();
            let put = |path: &str, fp: &str| s.put_scan(path, fp, "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
            let ids = put("/nas/old/a.jpg", "accel:5:100");
            s.create_person("Jen", &ids).unwrap();
            if added_first {
                put("/nas/new/a.jpg", "accel:5:100");
                s.delete_photo_at(s.epoch(), "/nas/old/a.jpg").unwrap();
            } else {
                s.delete_photo_at(s.epoch(), "/nas/old/a.jpg").unwrap();
                put("/nas/new/a.jpg", "accel:5:100");
            }
            // another photo of the same name does not get it
            put("/nas/other/a.jpg", "accel:6:100");
            assert_eq!(names_on(&s, "/nas/new/a.jpg"), [Some("Jen".into())], "added first: {added_first}");
            assert_eq!(names_on(&s, "/nas/other/a.jpg"), [None]);
        }
    }

    fn moved(from: &str, to: &str, stamp: Option<&str>) -> PhotoMove {
        PhotoMove { from: from.into(), to: to.into(), stamp: stamp.map(str::to_string) }
    }
    fn count(s: &FaceStore, sql: &str) -> i64 {
        s.db().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_moved_photo_keeps_its_faces_names_and_scan() {
        let s = store();
        let ids = scan(&s, "/a/1.jpg", &[nf(0.1, 1.0), nf(0.6, 0.1)]);
        s.create_person("Jen", &ids[..1]).unwrap();
        assert_eq!(s.move_photos(&[moved("/a/1.jpg", "/b/2.jpg", None)]).unwrap(), 1);
        assert_eq!(names_on(&s, "/b/2.jpg"), [Some("Jen".into()), None]);
        assert!(names_on(&s, "/a/1.jpg").is_empty());
        assert!(s.is_current("/b/2.jpg", "fp", "m1").unwrap(), "it is not scanned again");
        assert_eq!(count(&s, "SELECT COUNT(*) FROM pragma_foreign_key_check"), 0);
        // the naming can still be undone after the move
        s.undo_last().unwrap();
        assert_eq!(names_on(&s, "/b/2.jpg"), [None, None]);
        // a photo People does not know is nothing to do
        assert_eq!(s.move_photos(&[moved("/x.jpg", "/y.jpg", None)]).unwrap(), 0);
    }

    #[test]
    fn a_name_survives_a_move_to_the_accelerators_folder() {
        let s = store();
        let put = |path: &str, fp: &str, faces: &[NewFace]| s.put_scan(path, fp, "m1", 1000, 800, faces, None).unwrap();
        let ids = put("/local/a.jpg", "100:5", &[nf(0.1, 1.0)]);
        s.create_person("Jen", &ids).unwrap();
        s.move_photos(&[moved("/local/a.jpg", "/nas/a.jpg", Some("100:5"))]).unwrap();
        assert_eq!(names_on(&s, "/nas/a.jpg"), [Some("Jen".into())]);
        // the server's own faces arrive later, a little off, and once without the face
        put("/nas/a.jpg", "accel:5:100", &[nf(0.12, 1.0)]);
        assert_eq!(names_on(&s, "/nas/a.jpg"), [Some("Jen".into())]);
        put("/nas/a.jpg", "accel:5:100", &[]);
        put("/nas/a.jpg", "accel:5:100", &[nf(0.1, 1.0)]);
        assert_eq!(names_on(&s, "/nas/a.jpg"), [Some("Jen".into())]);
        assert_eq!(count(&s, "SELECT COUNT(*) FROM kept_answers"), 0);
    }

    #[test]
    fn a_folder_move_takes_only_its_own_photos() {
        let s = store();
        for p in ["/a/x/1.jpg", "/a/x/sub/2.jpg", "/a/xy/3.jpg"] {
            let ids = scan(&s, p, &[nf(0.1, 1.0)]);
            s.create_person(p, &ids).unwrap();
        }
        assert_eq!(s.move_folder(Path::new("/a/x"), Path::new("/b/z")).unwrap(), 2);
        assert_eq!(names_on(&s, "/b/z/1.jpg"), [Some("/a/x/1.jpg".into())]);
        assert_eq!(names_on(&s, "/b/z/sub/2.jpg"), [Some("/a/x/sub/2.jpg".into())]);
        assert_eq!(names_on(&s, "/a/xy/3.jpg"), [Some("/a/xy/3.jpg".into())]);
    }

    #[test]
    fn a_pair_moves_one_file_at_a_time_and_is_a_pair_again() {
        for order in [["/a/1.arw", "/a/1.jpg"], ["/a/1.jpg", "/a/1.arw"]] {
            let s = store();
            let ids = scan(&s, "/a/1.arw", &[nf(0.1, 1.0)]);
            scan(&s, "/a/1.jpg", &[nf(0.1, 1.0)]);
            s.create_person("Jen", &ids).unwrap();
            for from in order {
                s.move_photos(&[moved(from, &from.replace("/a/", "/b/"), None)]).unwrap();
                assert_eq!(count(&s, "SELECT COUNT(*) FROM photos c LEFT JOIN photos p ON p.path=c.companion_of AND p.shot=c.shot WHERE c.companion_of IS NOT NULL AND p.path IS NULL"), 0);
            }
            assert_eq!(count(&s, "SELECT COUNT(*) FROM photos WHERE companion_of IS NOT NULL"), 1);
            assert_eq!(names_on(&s, "/b/1.arw"), [Some("Jen".into())]);
            assert_eq!(names_on(&s, "/b/1.jpg"), [Some("Jen".into())]);
        }
    }

    #[test]
    fn a_move_onto_a_known_path_joins_the_same_picture_and_not_another() {
        // the same picture was there already, with a name of its own
        let s = store();
        let there = s.put_scan("/b/1.jpg", "9:9", "m1", 1000, 800, &[nf(0.1, 1.0), nf(0.6, 0.1)], None).unwrap();
        s.create_person("Bert", &there[1..]).unwrap();
        let ids = s.put_scan("/a/1.jpg", "9:8", "m1", 1000, 800, &[nf(0.1, 1.0), nf(0.6, 0.1)], None).unwrap();
        s.create_person("Jen", &ids[..1]).unwrap();
        s.move_photos(&[moved("/a/1.jpg", "/b/1.jpg", Some("9:9"))]).unwrap();
        assert_eq!(names_on(&s, "/b/1.jpg"), [Some("Jen".into()), Some("Bert".into())]);
        // the record left by another picture gives its name to nobody here
        let s = store();
        let there = s.put_scan("/b/1.jpg", "7:7", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        s.create_person("Bert", &there).unwrap();
        s.put_scan("/a/1.jpg", "9:8", "m1", 1000, 800, &[nf(0.1, 0.1)], None).unwrap();
        s.move_photos(&[moved("/a/1.jpg", "/b/1.jpg", Some("9:8"))]).unwrap();
        s.put_scan("/b/1.jpg", "9:8", "m2", 1000, 800, &[nf(0.1, 0.1)], None).unwrap();
        assert_eq!(names_on(&s, "/b/1.jpg"), [None]);
        // and comes back if that picture does
        s.put_scan("/c/1.jpg", "7:7", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        assert_eq!(names_on(&s, "/c/1.jpg"), [Some("Bert".into())]);
    }

    #[test]
    fn another_photo_that_takes_the_file_name_does_not_get_the_name() {
        let s = store();
        let ids = s.put_scan("/nas/IMG_1.jpg", "accel:5:100", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        s.create_person("Jen", &ids).unwrap();
        s.delete_photo_at(s.epoch(), "/nas/IMG_1.jpg").unwrap();
        // someone else, in the same place of the picture
        s.put_scan("/nas/IMG_1.jpg", "accel:9:140", "m1", 1000, 800, &[nf(0.1, 0.1)], None).unwrap();
        assert_eq!(names_on(&s, "/nas/IMG_1.jpg"), [None]);
        // the same picture saved again is still her
        s.put_scan("/nas/IMG_1.jpg", "accel:10:101", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        assert_eq!(names_on(&s, "/nas/IMG_1.jpg"), [Some("Jen".into())]);
    }

    #[test]
    fn a_replaced_file_keeps_its_names_with_its_own_fingerprint() {
        let s = store();
        let ids = s.put_scan("/a/1.jpg", "1:1", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        s.create_person("Jen", &ids).unwrap();
        s.put_scan("/a/1.jpg", "2:2", "m1", 1000, 800, &[nf(0.6, 0.1)], None).unwrap();
        s.forget_photo("/a/1.jpg").unwrap();
        s.put_scan("/b/1.jpg", "2:2", "m1", 1000, 800, &[nf(0.1, 0.1)], None).unwrap();
        assert_eq!(names_on(&s, "/b/1.jpg"), [None]);
        s.put_scan("/c/1.jpg", "1:1", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        assert_eq!(names_on(&s, "/c/1.jpg"), [Some("Jen".into())]);
    }

    #[test]
    fn a_move_onto_the_accelerators_copy_keeps_the_names_of_both() {
        // the same file as the server and this computer record it, and one marked for a new scan
        for there in ["accel:5:100", ""] {
            let s = store();
            let ids = s.put_scan("/nas/a.jpg", there, "m1", 1000, 800, &[nf(0.1, 1.0), nf(0.6, 0.1)], None).unwrap();
            s.create_person("Bert", &ids[..1]).unwrap();
            let ids = s.put_scan("/local/a.jpg", "100:5000000007", "m1", 1000, 800, &[nf(0.1, 1.0), nf(0.6, 0.1)], None).unwrap();
            s.create_person("Jen", &ids[1..]).unwrap();
            s.move_photos(&[moved("/local/a.jpg", "/nas/a.jpg", Some("100:5000000007"))]).unwrap();
            assert_eq!(names_on(&s, "/nas/a.jpg"), [Some("Bert".into()), Some("Jen".into())], "there: {there:?}");
            assert_eq!(count(&s, "SELECT COUNT(*) FROM people WHERE cover_face_id IS NULL OR cover_face_id NOT IN (SELECT id FROM faces)"), 0);
        }
    }

    #[test]
    fn a_kept_name_never_overrides_a_later_answer() {
        // the same name on two copies that become one, then taken away
        let s = store();
        let one = s.put_scan("/a/1.jpg", "9:9", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        let jen = s.create_person("Jen", &one).unwrap();
        let two = s.put_scan("/b/1.jpg", "9:9", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        s.assign(jen, &two).unwrap();
        s.move_photos(&[moved("/a/1.jpg", "/b/1.jpg", None)]).unwrap();
        s.unassign(&two).unwrap();
        s.put_scan("/b/1.jpg", "9:9", "m1", 1000, 800, &[nf(0.1, 1.0)], None).unwrap();
        assert_eq!(names_on(&s, "/b/1.jpg"), [None]);
        // a naming undone while the face was missed
        let ids = scan(&s, "/c.jpg", &[nf(0.1, 1.0)]);
        s.assign(jen, &ids).unwrap();
        scan(&s, "/c.jpg", &[]);
        s.undo_last().unwrap();
        scan(&s, "/c.jpg", &[nf(0.1, 1.0)]);
        assert_eq!(names_on(&s, "/c.jpg"), [None]);
        // a face restored from "not a face" in a RAW+JPG pair stays restored
        let raw = scan(&s, "/p/1.arw", &[nf(0.1, 1.0)]);
        scan(&s, "/p/1.jpg", &[nf(0.1, 1.0)]);
        s.reject_faces(&raw).unwrap();
        s.put_scan("/p/1.jpg", "fp", "m1", 1000, 800, &[], Some("/p/1.arw")).unwrap();
        s.unignore_faces(&raw).unwrap();
        s.put_scan("/p/1.jpg", "fp", "m1", 1000, 800, &[nf(0.1, 1.0)], Some("/p/1.arw")).unwrap();
        assert_eq!(count(&s, "SELECT COUNT(*) FROM faces WHERE state='rejected'"), 0);
    }

    #[test]
    fn a_name_waits_through_a_change_of_model() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        s.create_person("Jen", &ids).unwrap();
        s.mark_all_stale().unwrap();
        s.put_scan("/a.jpg", "fp", "m2", 1000, 800, &[], None).unwrap();
        s.put_scan("/a.jpg", "fp", "m3", 1000, 800, &[nf(0.1, 0.1)], None).unwrap();
        assert_eq!(names_on(&s, "/a.jpg"), [Some("Jen".into())]);
    }

    #[test]
    fn a_kept_name_follows_a_merge_and_goes_with_delete_all() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        let jen = s.create_person("Jen", &ids).unwrap();
        let other = scan(&s, "/b.jpg", &[nf(0.1, 1.0)]);
        let jennifer = s.create_person("Jennifer", &other).unwrap();
        scan(&s, "/a.jpg", &[]);
        s.merge(jen, jennifer).unwrap();
        scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        assert_eq!(names_on(&s, "/a.jpg"), [Some("Jennifer".into())]);
        scan(&s, "/a.jpg", &[]);
        assert_eq!(count(&s, "SELECT COUNT(*) FROM kept_answers"), 1);
        s.delete_all().unwrap();
        assert_eq!(count(&s, "SELECT COUNT(*) FROM kept_answers"), 0);
    }

    #[test]
    fn a_failed_photo_is_remembered_without_faces() {
        let s = store();
        scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        s.put_failure("/a.jpg", "fp", "m1", "failed", "cannot decode").unwrap();
        assert!(s.is_current("/a.jpg", "fp", "m1").unwrap());
        assert_eq!(s.totals().unwrap().faces, 0);
        s.forget_photo("/a.jpg").unwrap();
        assert!(!s.is_current("/a.jpg", "fp", "m1").unwrap());
    }

    #[test]
    fn counts_ignored_faces_collage_members_and_failed_photos() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.05, 1.0), nf(0.2, 0.9), nf(0.35, 0.8), nf(0.5, 0.7), nf(0.65, 0.6), nf(0.8, 0.1)]);
        s.set_analysis(&[], &[(ids[2], ids[..5].to_vec())]).unwrap();
        let g = s.list_clusters().unwrap();
        assert_eq!(g[0].members.len(), 4);
        assert_eq!(g[0].members[0], ids[2], "the representative comes first");
        assert_eq!(g[0].size, 5);
        let t = s.totals().unwrap();
        assert_eq!((t.unknown, t.ignored_faces, t.ignored_people, t.failed_photos), (1, 0, 0, 0));
        s.reject_faces(&[ids[5]]).unwrap();
        let p = s.create_person("Ann", &[ids[0]]).unwrap();
        s.set_ignored(p, true).unwrap();
        s.put_failure("/bad.jpg", "fp", "m1", "failed", "cannot decode").unwrap();
        let t = s.totals().unwrap();
        assert_eq!((t.unknown, t.ignored_faces, t.ignored_people, t.failed_photos), (0, 1, 1, 1));
        assert_eq!(s.failed_photos(10).unwrap(), ["/bad.jpg"]);
        assert_eq!(s.list_faces(&FaceFilter::Ignored, 0, 10).unwrap()[0].id, ids[5]);
        assert_eq!(s.list_faces(&FaceFilter::Person { id: p }, 0, 10).unwrap().len(), 1, "a removed person's faces stay listable");
        s.unignore_faces(&[ids[5]]).unwrap();
        assert!(s.list_faces(&FaceFilter::Ignored, 0, 10).unwrap().is_empty());
        assert_eq!(s.face(ids[5]).unwrap().unwrap().state, "unreviewed");
        s.undo_last().unwrap();
        assert_eq!(s.face(ids[5]).unwrap().unwrap().state, "rejected");
    }

    #[test]
    fn unnamed_faces_carry_quality_and_only_this_models_faces_are_compared() {
        let s = store();
        // picture 1000 x 800: a face of w 0.2, h 0.25 is max(200, 200) = 200 px
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        s.put_scan("/b.jpg", "fp", "m2", 1000, 800, &[nf(0.1, 0.5)], None).unwrap();
        let u = s.unnamed("m1").unwrap();
        assert_eq!(u.len(), 2);
        assert!((u[0].px - 200.0).abs() < 0.5 && (u[0].score - 0.9).abs() < 1e-6 && (u[0].frontal - 0.8).abs() < 1e-6);
        assert_eq!(s.unnamed("m2").unwrap().len(), 1);
        let p = s.create_person("Ann", &[ids[0]]).unwrap();
        assert_eq!(s.exemplars("m2").unwrap().len(), 0, "another model's faces are not exemplars");
        s.set_analysis(&[], &[(ids[1], vec![ids[1]])]).unwrap();
        assert_eq!(s.group_members("m1").unwrap().len(), 1);
        assert_eq!(s.people_members("m1").unwrap()[0].0, p);
    }

    fn grouped(s: &FaceStore) -> (Vec<i64>, i64, i64) {
        let ids = scan(s, "/a.jpg", &[nf(0.05, 1.0), nf(0.2, 0.9), nf(0.35, 0.8), nf(0.5, 0.7), nf(0.65, 0.6), nf(0.8, 0.1)]);
        s.set_analysis(&[], &[(ids[0], ids[..2].to_vec()), (ids[2], ids[2..5].to_vec())]).unwrap();
        let of = |f: i64| s.face(f).unwrap().unwrap().cluster_id.unwrap();
        let (a, b) = (of(ids[0]), of(ids[2]));
        (ids, a, b)
    }

    #[test]
    fn two_groups_join_without_a_name_and_undo_splits_them_again() {
        let s = store();
        let (ids, a, b) = grouped(&s);
        assert!(s.merge_groups(a, a).is_err() && s.merge_groups(a, 999).is_err());
        s.merge_groups(a, b).unwrap();
        let g = s.list_clusters().unwrap();
        assert_eq!((g.len(), g[0].size, g[0].id), (1, 5, b));
        assert_eq!(s.list_faces(&FaceFilter::Cluster { id: b }, 0, 10).unwrap().len(), 5);
        assert!(!s.face_links().unwrap().is_empty(), "the join is remembered for the next analysis");
        assert!(s.unnamed("m1").unwrap().iter().all(|u| u.vouched == ids[..5].contains(&u.id)), "no member is set aside later");
        assert_eq!(s.can_undo().as_deref(), Some("Merge groups"));
        s.undo_last().unwrap();
        let g = s.list_clusters().unwrap();
        assert_eq!(g.iter().map(|c| c.size).collect::<Vec<_>>(), [3, 2]);
        assert_eq!(s.face(ids[0]).unwrap().unwrap().cluster_id, Some(a));
        assert!(s.face_links().unwrap().is_empty());
        assert!(s.unnamed("m1").unwrap().iter().all(|u| !u.vouched));
    }

    #[test]
    fn turning_down_a_suggestion_does_not_set_the_face_aside() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.05, 1.0), nf(0.35, 0.8)]);
        let p = s.create_person("Ana", &ids[..1]).unwrap();
        s.set_analysis(&[(ids[1], p, 0.6)], &[]).unwrap();
        s.reject_for_person(p, &ids[1..]).unwrap();
        doubt(&s, &ids[1..]);
        assert!(!s.face(ids[1]).unwrap().unwrap().doubtful);
    }

    #[test]
    fn not_the_same_is_remembered_for_groups_and_people_and_cleaned_up() {
        let s = store();
        let (ids, a, b) = grouped(&s);
        assert!(s.not_same(Side::Group { id: a }, Side::Group { id: a }).is_err());
        s.not_same(Side::Group { id: a }, Side::Group { id: b }).unwrap();
        assert!(!s.groups_not_same().unwrap().is_empty());
        let skips = s.suggestion_skips().unwrap();
        assert!(skips.groups.contains(&(a.min(b), a.max(b))));
        // groups are rebuilt with new ids: the pair is still known through its faces
        s.set_analysis(&[], &[(ids[1], ids[..2].to_vec()), (ids[3], ids[2..5].to_vec())]).unwrap();
        let (a2, b2) = (s.face(ids[0]).unwrap().unwrap().cluster_id.unwrap(), s.face(ids[2]).unwrap().unwrap().cluster_id.unwrap());
        assert!(s.suggestion_skips().unwrap().groups.contains(&(a2.min(b2), a2.max(b2))));
        // undo takes it back
        s.undo_last().unwrap();
        assert!(s.groups_not_same().unwrap().is_empty() && s.suggestion_skips().unwrap().groups.is_empty());
        // people
        let p = s.create_person("Ann", &[ids[0]]).unwrap();
        let q = s.create_person("Anne", &[ids[1]]).unwrap();
        s.not_same(Side::Person { id: p }, Side::Person { id: q }).unwrap();
        assert!(s.suggestion_skips().unwrap().people.contains(&(p.min(q), p.max(q))));
        // merging a person away cleans their pairs
        s.merge(q, p).unwrap();
        assert!(s.suggestion_skips().unwrap().people.is_empty());
        // a group marked not them is never offered to that person
        s.set_analysis(&[], &[(ids[3], ids[2..5].to_vec())]).unwrap();
        let g = s.face(ids[3]).unwrap().unwrap().cluster_id.unwrap();
        s.not_same(Side::Group { id: g }, Side::Person { id: p }).unwrap();
        assert!(s.suggestion_skips().unwrap().group_person.contains(&(g, p)));
        // a rescan of the photo drops the faces and so the group answers
        s.not_same(Side::Group { id: g }, Side::Group { id: g + 100 }).unwrap_err();
        s.delete_all().unwrap();
        assert!(s.groups_not_same().unwrap().is_empty() && s.face_links().unwrap().is_empty() && s.suggestion_skips().unwrap().people.is_empty());
    }

    #[test]
    fn a_rescan_that_replaces_the_faces_removes_their_pair_answers() {
        let s = store();
        let (_, a, b) = grouped(&s);
        s.not_same(Side::Group { id: a }, Side::Group { id: b }).unwrap();
        s.merge_groups(a, b).unwrap();
        assert!(!s.groups_not_same().unwrap().is_empty() && !s.face_links().unwrap().is_empty());
        scan(&s, "/a.jpg", &[nf(0.4, 0.5)]);
        assert!(s.groups_not_same().unwrap().is_empty() && s.face_links().unwrap().is_empty());
    }

    #[test]
    fn a_persons_photos_list_confirmed_first_with_a_total_and_pages() {
        let s = store();
        let a = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let b = scan(&s, "/b.jpg", &[nf(0.1, 0.9)]);
        let c = scan(&s, "/c.jpg", &[nf(0.1, 0.8)]);
        scan(&s, "/d.jpg", &[nf(0.1, 0.1)]);
        let p = s.create_person("Ann", &[c[0]]).unwrap();
        s.set_analysis(&[(a[0], p, 0.6), (b[0], p, 0.5)], &[]).unwrap();
        let all = s.person_photos(p, 0, 10).unwrap();
        assert_eq!((all.total, all.paths.clone()), (3, vec!["/c.jpg".to_string(), "/a.jpg".into(), "/b.jpg".into()]), "confirmed first, then suggested, by path");
        let page = s.person_photos(p, 1, 1).unwrap();
        assert_eq!((page.total, page.paths), (3, vec!["/a.jpg".to_string()]));
        s.reject_for_person(p, &[a[0]]).unwrap();
        assert_eq!(s.person_photos(p, 0, 10).unwrap().total, 2);
        assert_eq!(s.person_photos(999, 0, 10).unwrap(), PersonPhotos { paths: vec![], total: 0 });
    }

    #[test]
    fn a_photos_faces_carry_name_state_and_confidence_and_read_fast() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.6, 1.0), nf(0.1, 0.9), nf(0.35, 0.5), nf(0.8, 0.3)]);
        let p = s.create_person("Ann", &[ids[1]]).unwrap();
        let q = s.create_person("Bob", &[]).unwrap();
        s.set_analysis(&[(ids[2], q, 0.5)], &[]).unwrap();
        s.reject_faces(&[ids[3]]).unwrap();
        let faces = s.photo_faces("/a.jpg").unwrap();
        let by: Vec<(String, Option<String>)> = faces.iter().map(|f| (f.state.clone(), f.name.clone())).collect();
        assert_eq!(faces.iter().map(|f| f.face).collect::<Vec<_>>(), [ids[1], ids[2], ids[0], ids[3]], "left to right");
        assert_eq!(by, [("confirmed".into(), Some("Ann".into())), ("suggested".into(), Some("Bob".into())), ("unassigned".into(), None), ("rejected".into(), None)]);
        assert_eq!((faces[0].person, faces[1].person), (Some(p), Some(q)));
        assert!((faces[0].detector_confidence - 0.9).abs() < 1e-6 && faces[0].eyes.is_none());
        assert!(s.photo_faces("/none.jpg").unwrap().is_empty());
        // a library of 2000 photos: one photo's faces come back in well under 5 ms
        for i in 0..2000 {
            scan(&s, &format!("/lib/{i}.jpg"), &[nf(0.1, 1.0), nf(0.5, 0.2), nf(0.8, 0.1)]);
        }
        let started = std::time::Instant::now();
        for i in 0..200 {
            assert_eq!(s.photo_faces(&format!("/lib/{}.jpg", i * 9)).unwrap().len(), 3);
        }
        let each = started.elapsed().as_secs_f64() * 1000.0 / 200.0;
        assert!(each < 5.0, "{each} ms per photo");
    }

    #[test]
    fn the_people_filter_includes_excludes_and_finds_photos_without_or_with_unnamed_faces() {
        use crate::search_filters::{PeopleFilter, PersonRef, PersonSource};
        let s = store();
        let a = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]); // Ann and Bob
        let b = scan(&s, "/b.jpg", &[nf(0.1, 0.9)]); // Ann
        let c = scan(&s, "/c.jpg", &[nf(0.1, 0.8), nf(0.5, 0.4)]); // Bob and an unnamed face
        scan(&s, "/d.jpg", &[]); // no faces
        scan(&s, "/e.jpg", &[nf(0.1, 0.7)]); // an unnamed face only
        let ann_id = s.create_person("Ann", &[a[0], b[0]]).unwrap();
        let bob_id = s.create_person("Bob", &[a[1], c[0]]).unwrap();
        let uid = |id: i64| s.list_people(true).unwrap().into_iter().find(|p| p.id == id).unwrap().uid;
        let local = |id: i64| PersonRef { source: PersonSource::Local, id: uid(id) };
        let (ann, bob) = (local(ann_id), local(bob_id));
        let immich = PersonRef { source: PersonSource::Immich, id: "imm-1".into() };
        let nobody = PersonRef { source: PersonSource::Local, id: "0123456789abcdef0123456789abcdef".into() };
        let ok = |f: PeopleFilter| -> Vec<&'static str> {
            let sets = s.filter_paths(&f).unwrap();
            ["/a.jpg", "/b.jpg", "/c.jpg", "/d.jpg", "/e.jpg"].into_iter().filter(|p| sets.passes(p)).collect()
        };
        let none: Vec<&str> = Vec::new();
        assert_eq!(ok(PeopleFilter::default()), ["/a.jpg", "/b.jpg", "/c.jpg", "/d.jpg", "/e.jpg"], "an empty filter allows everything");
        assert_eq!(ok(PeopleFilter { include: vec![ann.clone()], ..Default::default() }), ["/a.jpg", "/b.jpg"]);
        assert_eq!(ok(PeopleFilter { include: vec![ann.clone(), bob.clone()], ..Default::default() }), ["/a.jpg", "/b.jpg", "/c.jpg"], "any of them");
        assert_eq!(ok(PeopleFilter { include: vec![ann.clone(), bob.clone()], together: true, ..Default::default() }), ["/a.jpg"], "all together");
        assert_eq!(ok(PeopleFilter { exclude: vec![ann.clone()], ..Default::default() }), ["/c.jpg", "/d.jpg", "/e.jpg"]);
        assert_eq!(ok(PeopleFilter { include: vec![bob.clone()], exclude: vec![ann.clone()], ..Default::default() }), ["/c.jpg"]);
        assert_eq!(ok(PeopleFilter { none: true, ..Default::default() }), ["/d.jpg"]);
        assert_eq!(ok(PeopleFilter { unnamed: true, ..Default::default() }), ["/c.jpg", "/e.jpg"]);
        assert_eq!(ok(PeopleFilter { none: true, unnamed: true, ..Default::default() }), none);
        // another source's person is in none of these photos: alone, or together with one of ours, nothing passes
        assert_eq!(ok(PeopleFilter { include: vec![immich.clone()], ..Default::default() }), none, "an Immich person only");
        assert_eq!(ok(PeopleFilter { include: vec![ann.clone(), immich.clone()], ..Default::default() }), ["/a.jpg", "/b.jpg"], "any: ours answer");
        assert_eq!(ok(PeopleFilter { include: vec![ann.clone(), immich.clone()], together: true, ..Default::default() }), none);
        assert_eq!(ok(PeopleFilter { exclude: vec![immich], ..Default::default() }).len(), 5, "excluding another source's person leaves ours");
        // a merged person is who they became; an unknown or removed one is nobody, and nobody is in no photo
        s.merge(bob_id, ann_id).unwrap();
        assert_eq!(ok(PeopleFilter { include: vec![bob.clone()], ..Default::default() }), ["/a.jpg", "/b.jpg", "/c.jpg"]);
        assert_eq!(ok(PeopleFilter { include: vec![bob.clone(), ann.clone()], together: true, ..Default::default() }), ["/a.jpg", "/b.jpg", "/c.jpg"], "both are Ann now");
        assert_eq!(ok(PeopleFilter { include: vec![nobody], ..Default::default() }), none);
        s.set_ignored(ann_id, true).unwrap();
        assert_eq!(ok(PeopleFilter { include: vec![ann.clone()], ..Default::default() }), none, "a removed person is in no photo");
        let too_many = PeopleFilter { include: (0..501).map(|_| ann.clone()).collect(), ..Default::default() };
        assert!(s.filter_paths(&too_many).is_err());
    }

    #[test]
    fn two_first_opens_of_a_new_file_at_once_both_succeed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("faces.sqlite");
        let gate = std::sync::Barrier::new(4);
        let opened: Vec<Result<FaceStore, String>> = std::thread::scope(|s| {
            let all: Vec<_> = (0..4).map(|_| s.spawn(|| { gate.wait(); FaceStore::open(&path) })).collect();
            all.into_iter().map(|h| h.join().unwrap()).collect()
        });
        for o in opened {
            assert_eq!(o.unwrap().schema_version().unwrap(), SCHEMA_VERSION);
        }
    }

    #[test]
    fn a_person_keeps_their_uid_and_a_face_id_is_never_given_twice() {
        let s = store();
        let a = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let ann = s.create_person("Ann", &[a[0]]).unwrap();
        let uid = s.list_people(false).unwrap()[0].uid.clone();
        assert_eq!(uid.len(), 32);
        s.rename_person(ann, "Anne").unwrap();
        assert_eq!(s.list_people(false).unwrap()[0].uid, uid, "renaming keeps the uid");
        // the highest ids are deleted by a re-scan that finds nothing: the next faces get new ids all the same
        let top = *a.iter().max().unwrap();
        scan(&s, "/a.jpg", &[]);
        let again = scan(&s, "/b.jpg", &[nf(0.1, 0.9)]);
        assert!(again[0] > top, "{} reused an id up to {top}", again[0]);
        let bob = s.create_person("Bob", &[again[0]]).unwrap();
        assert_ne!(s.list_people(false).unwrap().iter().find(|p| p.id == bob).unwrap().uid, uid);
    }

    #[test]
    fn work_begun_before_a_delete_or_a_restore_writes_nothing_after_it() {
        let s = store();
        let a = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        let before = s.epoch();
        s.delete_all().unwrap();
        assert!(s.set_analysis_at(before, &[], &[(a[0], vec![a[0], a[1]])], &[]).is_err(), "an analysis read before");
        assert!(s.mark_rotated_at(before, "/a.jpg").is_err());
        assert!(s.rotate_photo_at(before, "/a.jpg", 6).is_err());
        assert!(s.meta_set_at(before, "folders", "[]").is_err(), "a folder scan's bookkeeping");
        assert_eq!(s.meta_get("folders").unwrap(), None);
        // a restore through another connection: the store is told, and work begun before it is refused alike
        let again = s.epoch();
        s.replaced().unwrap();
        assert!(s.meta_set_at(again, "folders", "[]").is_err());
        s.meta_set_at(s.epoch(), "folders", "[]").unwrap();
    }

    #[test]
    fn delete_all_starts_a_new_instance_and_refuses_a_scan_from_before() {
        let s = store();
        let first = s.instance().unwrap();
        assert_eq!(s.instance().unwrap(), first, "the same until something replaces the data");
        let before = s.epoch();
        scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        s.delete_all().unwrap();
        assert_ne!(s.instance().unwrap(), first);
        let err = s.put_scan_at(before, "/b.jpg", "fp", "m", 100, 100, &[nf(0.1, 1.0)], None).unwrap_err();
        assert!(err.contains("deleted"), "{err}");
        assert!(s.put_failure_at(before, "/b.jpg", "fp", "m", "failed", "x").is_err());
        assert_eq!(s.totals().unwrap().faces, 0, "nothing came back");
        s.put_scan_at(s.epoch(), "/b.jpg", "fp", "m", 100, 100, &[nf(0.1, 1.0)], None).unwrap();
        assert_eq!(s.totals().unwrap().faces, 1, "a scan after the delete writes");
    }

    #[test]
    fn a_shot_is_one_photo_whatever_files_it_has() {
        assert_eq!(shot_key("/d/IMG_1.CR3"), shot_key("/d/img_1.jpg"));
        assert_eq!(shot_key("/d/IMG_1.jpg"), shot_key("/d/Processed/IMG_1.jpg"));
        assert_eq!(shot_key("/d/IMG_1.jpg"), shot_key("/d/processed/IMG_1.tif"));
        assert_ne!(shot_key("/d/IMG_1.jpg"), shot_key("/d/IMG_10.jpg"));
        assert_ne!(shot_key("/d/IMG_1.jpg"), shot_key("/e/IMG_1.jpg"), "another folder is another shot");
        assert_ne!(shot_key("/d/IMG_1.jpg"), shot_key("/d/IMG_1-edit.jpg"), "a differently named derivative is not matched");
        assert_ne!(shot_key("/d/IMG_1.jpg"), shot_key("/d/sub/Processed/IMG_1.jpg"));
    }

    #[test]
    fn counts_are_of_shots_not_files() {
        let s = store();
        // two shots: a RAW + JPG + Processed triple, and a single JPG
        let raw = scan(&s, "/d/A.arw", &[nf(0.1, 1.0)]);
        let jpg = scan(&s, "/d/A.jpg", &[nf(0.1, 1.0)]);
        let pro = scan(&s, "/d/Processed/A.jpg", &[nf(0.1, 1.0)]);
        let other = scan(&s, "/d/B.jpg", &[nf(0.1, 0.9)]);
        let p = s.create_person("Ann", &[raw[0], jpg[0], pro[0], other[0]]).unwrap();
        let row = s.list_people(false).unwrap().into_iter().find(|r| r.id == p).unwrap();
        assert_eq!((row.faces, row.photos), (4, 2), "four faces in two photos");
        assert_eq!(s.totals().unwrap().photos, 2);
        let pp = s.person_photos(p, 0, 10).unwrap();
        assert_eq!(pp.total, 2);
        assert_eq!(pp.paths.len(), 4, "every file is still returned");
        // the files of a shot sit together
        let at = |name: &str| pp.paths.iter().position(|x| x == name).unwrap();
        let triple = [at("/d/A.arw"), at("/d/A.jpg"), at("/d/Processed/A.jpg")];
        assert_eq!(triple.iter().max().unwrap() - triple.iter().min().unwrap(), 2, "{:?}", pp.paths);
        // a group's photos too
        let (x, y) = (scan(&s, "/e/C.arw", &[nf(0.1, 0.3)]), scan(&s, "/e/C.jpg", &[nf(0.1, 0.3)]));
        s.set_analysis(&[], &[(x[0], vec![x[0], y[0]])]).unwrap();
        let g = &s.list_clusters().unwrap()[0];
        assert_eq!((g.size, g.photos), (2, 1));
        let st = s.stats().unwrap();
        assert_eq!((st.files, st.photos, st.faces, st.people, st.groups, st.unassigned, st.rejected, st.failed), (6, 3, 6, 1, 1, 2, 0, 0));
        assert_eq!(st.models.len(), 1);
    }

    #[test]
    fn a_version_two_store_gets_its_shots_filled_in() {
        let old = Connection::open_in_memory().unwrap();
        old.execute_batch(&format!("BEGIN; {} {} PRAGMA user_version = 2; COMMIT;", LADDER[0], LADDER[1])).unwrap();
        old.execute("INSERT INTO photos(path,fingerprint,model,scanned_at,width,height) VALUES('/d/Processed/X.jpg','f','m',1,10,10)", []).unwrap();
        let s = FaceStore::from_connection(old).unwrap();
        assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
        assert_eq!(s.totals().unwrap().photos, 1);
        assert!(s.stats().unwrap().db_bytes == 0, "an in-memory store has no file");
    }

    #[test]
    fn reprocessing_with_another_model_keeps_who_each_face_was_named_as() {
        let s = store();
        // a photo with three faces: Ann (cover), Bob, and one that is not Ann
        let a = scan(&s, "/a.jpg", &[nf(0.05, 1.0), nf(0.35, 0.8), nf(0.65, 0.5)]);
        let other = scan(&s, "/b.jpg", &[nf(0.05, 0.9), nf(0.4, 0.2)]);
        let ann = s.create_person("Ann", &[a[0]]).unwrap();
        let bob = s.create_person("Bob", &[a[1]]).unwrap();
        s.set_cover(ann, a[0]).unwrap();
        s.reject_for_person(ann, &[a[2]]).unwrap();
        s.set_analysis(&[], &[(a[2], vec![a[2], other[1]])]).unwrap();
        s.reject_faces(&[other[0]]).unwrap();
        assert_eq!(s.mark_all_stale().unwrap(), 2);
        assert!(!s.is_current("/a.jpg", "fp", "m1").unwrap(), "stale photos are scanned again");
        // the new model finds the same faces a little differently, in another order, plus a new one, and loses face 2
        let mut moved = nf(0.07, 0.3);
        moved.w = 0.19;
        let again = s.put_scan("/a.jpg", "fp", "m2", 1000, 800, &[nf(0.8, 0.1), moved, nf(0.36, 0.7)], None).unwrap();
        let f = |i: usize| s.face(again[i]).unwrap().unwrap();
        assert_eq!((f(1).person_id, f(1).state.as_str()), (Some(ann), "confirmed"), "Ann's face is found at the same place");
        assert_eq!((f(2).person_id, f(2).state.as_str()), (Some(bob), "confirmed"));
        assert_eq!((f(0).person_id, f(0).state.as_str()), (None, "unreviewed"), "a face new to the model is unreviewed");
        // the cover follows the face, the answer about the lost face (not Ann) went with it
        assert_eq!(s.list_people(false).unwrap().iter().find(|p| p.id == ann).unwrap().cover_face_id, Some(again[1]));
        assert_eq!(s.exemplars("m2").unwrap().len(), 2);
        assert!(s.unnamed("m2").unwrap().iter().all(|u| u.skip.is_empty()));
        // a rejected "not a face" photo is untouched and still hidden
        assert_eq!(s.face(other[0]).unwrap().unwrap().state, "rejected");
    }

    #[test]
    fn a_reprocess_keeps_joined_groups_and_not_this_person_answers_by_where_the_faces_are() {
        let s = store();
        let (ids, a, b) = grouped(&s);
        let p = s.create_person("Ann", &[ids[5]]).unwrap();
        s.merge_groups(a, b).unwrap();
        s.reject_for_person(p, &[ids[0]]).unwrap();
        let (links, rej) = (s.face_links().unwrap().len(), 1);
        assert!(links > 0);
        s.mark_all_stale().unwrap();
        // the same six faces, re-embedded
        let faces: Vec<NewFace> = [(0.05, 1.0), (0.2, 0.9), (0.35, 0.8), (0.5, 0.7), (0.65, 0.6), (0.8, 0.1)].iter().map(|(x, e)| nf(*x, *e)).collect();
        let again = s.put_scan("/a.jpg", "fp", "m2", 1000, 800, &faces, None).unwrap();
        assert_eq!(s.face_links().unwrap().len(), links, "joined groups stay joined");
        let u = s.unnamed("m2").unwrap();
        assert_eq!(u.iter().find(|x| x.id == again[0]).unwrap().skip, vec![p; rej]);
        assert_eq!(s.face(again[5]).unwrap().unwrap().person_id, Some(p));
    }

    #[test]
    fn sideways_boxes_of_a_raw_preview_are_turned_and_the_rescan_keeps_the_names() {
        let s = store();
        // a 1000 x 600 preview analysed as the sensor wrote it; the displayed picture is turned by EXIF 6 (600 x 1000).
        // A face that is upright in the displayed picture at x .2, y .5, w .3, h .2 sits at x .5, y .5, w .2, h .3 here.
        let sideways = |x: f32, y: f32, w: f32, h: f32, e: f32| {
            let mut f = nf(x, e);
            (f.x, f.y, f.w, f.h) = (x, y, w, h);
            // a sideways face: its eyes are one above the other here (the person's right eye lower)
            f.lm = [x + 0.4 * w, y + 0.9 * h, x + 0.4 * w, y + 0.1 * h, x + 0.7 * w, y + 0.5 * h, x + 0.9 * w, y + 0.8 * h, x + 0.9 * w, y + 0.2 * h];
            f
        };
        let ids = s.put_scan("/d/A.arw", "fp", "m1", 1000, 600, &[sideways(0.5, 0.5, 0.2, 0.3, 1.0), sideways(0.1, 0.1, 0.2, 0.2, 0.4)], None).unwrap();
        // a scan made before the fix has no mark; this one was made by the fixed code
        assert!(s.rotation_pending("", 10).unwrap().is_empty());
        s.db().unwrap().execute("DELETE FROM rot_done", []).unwrap();
        assert_eq!(s.rotation_pending("", 10).unwrap(), ["/d/A.arw"]);
        let ann = s.create_person("Ann", &[ids[0], ids[1]]).unwrap();
        s.set_cover(ann, ids[0]).unwrap();
        let turned = s.rotate_photo("/d/A.arw", 6).unwrap();
        assert_eq!(turned.len(), 2);
        let f = s.face(ids[0]).unwrap().unwrap();
        assert!((f.x - 0.2).abs() < 1e-5 && (f.y - 0.5).abs() < 1e-5 && (f.w - 0.3).abs() < 1e-5 && (f.h - 0.2).abs() < 1e-5, "{f:?}");
        assert!(s.rotation_pending("", 10).unwrap().is_empty(), "the photo is done");
        assert!(!s.is_current("/d/A.arw", "fp", "m1").unwrap(), "and stale, so it is scanned again");
        // the eye line is horizontal in the displayed frame now: roll and frontal were worked out again
        let db = s.db().unwrap();
        let (roll, w, h): (f64, i64, i64) = db.query_row("SELECT f.roll,p.width,p.height FROM faces f JOIN photos p ON p.path=f.path WHERE f.id=?1", [ids[0]], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        drop(db);
        assert_eq!((w, h), (600, 1000), "a quarter turn swaps the picture's size");
        assert!(roll < 1.0 || roll > 179.0, "roll {roll}");
        // the re-scan finds the first face where it now is (a little off) and not the second
        let mut found = nf(0.21, 0.7);
        (found.y, found.w, found.h) = (0.49, 0.3, 0.2);
        let again = s.put_scan("/d/A.arw", "fp", "m1", 600, 1000, &[found], None).unwrap();
        let f = s.face(again[0]).unwrap().unwrap();
        assert_eq!((f.person_id, f.state.as_str()), (Some(ann), "confirmed"), "the name stays with the face");
        let p = s.list_people(false).unwrap().into_iter().find(|p| p.id == ann).unwrap();
        assert_eq!((p.faces, p.cover_face_id), (1, Some(again[0])), "the cover follows the face; the face not found again is the only loss");
        assert_eq!(s.rescan_counts(), (1, 1), "one named face found again, one lost");
        // turning with orientation 1 is a no-op on geometry
        s.db().unwrap().execute("DELETE FROM rot_done", []).unwrap();
        let before = s.face(again[0]).unwrap().unwrap();
        s.rotate_photo("/d/A.arw", 1).unwrap();
        let after = s.face(again[0]).unwrap().unwrap();
        assert!([(before.x, after.x), (before.y, after.y), (before.w, after.w), (before.h, after.h)].iter().all(|(a, b)| (a - b).abs() < 1e-5));
    }

    #[test]
    fn every_orientation_turns_a_box_like_the_picture() {
        let s = store();
        for turn in 2..=8u8 {
            let path = format!("/d/{turn}.arw");
            let ids = s.put_scan(&path, "fp", "m1", 1000, 600, &[nf(0.5, 1.0)], None).unwrap();
            let before = s.face(ids[0]).unwrap().unwrap();
            s.rotate_photo(&path, turn).unwrap();
            let after = s.face(ids[0]).unwrap().unwrap();
            let (a, b) = (crate::analysis_image::orient_point(turn, (before.x, before.y)), crate::analysis_image::orient_point(turn, (before.x + before.w, before.y + before.h)));
            assert!((after.x - a.0.min(b.0)).abs() < 1e-5 && (after.y - a.1.min(b.1)).abs() < 1e-5, "orientation {turn}");
            let area = |f: &FaceRow| f.w * f.h;
            assert!((area(&before) - area(&after)).abs() < 1e-5, "a turn keeps the area");
            assert_eq!(crate::analysis_image::swaps_axes(turn), (after.w - before.h).abs() < 1e-5 && (after.h - before.w).abs() < 1e-5 && before.w != before.h, "orientation {turn}");
        }
    }

    #[test]
    fn meta_values_are_kept() {
        let s = store();
        assert_eq!(s.meta_get("k").unwrap(), None);
        s.meta_set("k", "1").unwrap();
        s.meta_set("k", "2").unwrap();
        assert_eq!(s.meta_get("k").unwrap().as_deref(), Some("2"));
    }

    #[test]
    fn delete_all_leaves_nothing_and_clear_index_keeps_people() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        s.create_person("Ann", &ids).unwrap();
        s.clear_index().unwrap();
        let t = s.totals().unwrap();
        assert_eq!((t.photos, t.faces, t.people), (0, 0, 1));
        scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        s.delete_all().unwrap();
        let t = s.totals().unwrap();
        assert_eq!((t.photos, t.faces, t.people, t.groups), (0, 0, 0, 0));
        assert!(s.list_people(true).unwrap().is_empty() && s.can_undo().is_none());
    }

    fn doubt(s: &FaceStore, faces: &[i64]) {
        s.set_analysis_at(s.epoch(), &[], &[], faces).unwrap();
    }

    #[test]
    fn a_version_five_store_keeps_its_faces_with_no_doubt() {
        let old = Connection::open_in_memory().unwrap();
        old.execute_batch(&format!("BEGIN; {} PRAGMA user_version = 5; COMMIT;", LADDER[..5].concat())).unwrap();
        old.execute_batch(
            "INSERT INTO photos(path,fingerprint,model,scanned_at,width,height,shot) VALUES('/a.jpg','fp','m1',1,1000,800,'/a');
             INSERT INTO faces(id,path,x,y,w,h,score,lm,frontal,roll,aligned,emb,model) VALUES(1,'/a.jpg',0.1,0.1,0.2,0.2,0.5,x'',1,0,1,x'0000803f','m1');",
        )
        .unwrap();
        let s = FaceStore::from_connection(old).unwrap();
        assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
        assert!(!s.face(1).unwrap().unwrap().doubtful);
        let u = s.unnamed("m1").unwrap();
        assert_eq!((u.len(), u[0].strength, u[0].vouched), (1, None, false));
    }

    #[test]
    fn a_face_that_loses_its_name_is_not_set_aside() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.05, 1.0), nf(0.35, 0.8), nf(0.65, 0.5)]);
        doubt(&s, &ids);
        let p = s.create_person("Ana", &ids[..2]).unwrap();
        s.unassign(&[ids[0]]).unwrap();
        s.reject_for_person(p, &[ids[1]]).unwrap();
        // one that never had a name stays aside
        s.unassign(&[ids[2]]).unwrap();
        for grouped_again in [false, true] {
            if grouped_again {
                doubt(&s, &ids);
            }
            let hidden: Vec<bool> = ids.iter().map(|i| s.face(*i).unwrap().unwrap().doubtful).collect();
            assert_eq!(hidden, [false, false, true]);
        }
    }

    #[test]
    fn doubtful_faces_leave_the_lists_and_counts_and_appear_in_ignored() {
        use crate::search_filters::PeopleFilter;
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.05, 1.0), nf(0.35, 0.8), nf(0.65, 0.5)]);
        let only = scan(&s, "/b.jpg", &[nf(0.1, 0.9)]);
        s.reject_faces(&[ids[2]]).unwrap();
        doubt(&s, &[ids[0], only[0]]);
        let t = s.totals().unwrap();
        assert_eq!((t.faces, t.unreviewed, t.unknown, t.ignored_faces, t.groups), (1, 1, 1, 3, 0));
        let listed = |f: FaceFilter, from: u32, n: u32| s.list_faces(&f, from, n).unwrap().into_iter().map(|f| f.id).collect::<Vec<_>>();
        assert_eq!(listed(FaceFilter::Unknown, 0, 10), [ids[1]]);
        assert_eq!(listed(FaceFilter::Ignored, 0, 10), [ids[2], ids[0], only[0]], "rejected first");
        assert_eq!(listed(FaceFilter::Ignored, 1, 1), [ids[0]]);
        // the open photo still shows it
        assert_eq!(s.photo_faces("/b.jpg").unwrap()[0].state, "unassigned");
        assert!(s.faces_of_photo("/b.jpg").unwrap()[0].doubtful);
        let passes = |f: PeopleFilter, path: &str| s.filter_paths(&f).unwrap().passes(path);
        assert!(passes(PeopleFilter { none: true, ..Default::default() }, "/b.jpg"));
        assert!(!passes(PeopleFilter { unnamed: true, ..Default::default() }, "/b.jpg"));
        assert!(passes(PeopleFilter { unnamed: true, ..Default::default() }, "/a.jpg"));
        // the next grouping decides again
        doubt(&s, &[]);
        assert_eq!(s.totals().unwrap().ignored_faces, 1);
    }

    #[test]
    fn a_restore_vouches_and_undo_takes_it_back() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0), nf(0.5, 0.2)]);
        s.reject_faces(&[ids[1]]).unwrap();
        doubt(&s, &[ids[0]]);
        s.unignore_faces(&ids).unwrap();
        assert!(s.unnamed("m1").unwrap().iter().all(|u| u.vouched));
        assert_eq!(s.totals().unwrap().ignored_faces, 0);
        assert!(s.doubtable("m1", 1.0).unwrap().is_empty());
        doubt(&s, &ids);
        assert_eq!(s.totals().unwrap().ignored_faces, 0, "a vouched face is never set aside");
        s.undo_last().unwrap();
        assert!(s.face(ids[0]).unwrap().unwrap().doubtful);
        assert_eq!(s.face(ids[1]).unwrap().unwrap().state, "rejected");
        assert!(s.unnamed("m1").unwrap().iter().all(|u| !u.vouched));
    }

    #[test]
    fn a_rescan_and_a_twin_keep_a_face_vouched() {
        let s = store();
        let raw = scan(&s, "/d/IMG_1.cr3", &[nf(0.1, 1.0)]);
        doubt(&s, &raw);
        s.unignore_faces(&raw).unwrap();
        let again = scan(&s, "/d/IMG_1.cr3", &[NewFace { strength: Some(6.0), ..nf(0.1, 1.0) }]);
        assert!(s.unnamed("m1").unwrap()[0].vouched);
        let copy = s.new_faces_of("/d/IMG_1.cr3").unwrap();
        assert_eq!(copy[0].strength, Some(6.0));
        let jpg = s.put_scan("/d/IMG_1.jpg", "fp", "m1", 1000, 800, &copy, Some("/d/IMG_1.cr3")).unwrap();
        let u = s.unnamed("m1").unwrap();
        assert!(u.iter().filter(|u| u.id == again[0] || u.id == jpg[0]).all(|u| u.vouched && u.strength == Some(6.0)), "{u:?}");
    }

    #[test]
    fn naming_a_doubtful_face_shows_it_again() {
        let s = store();
        let ids = scan(&s, "/a.jpg", &[nf(0.1, 1.0)]);
        doubt(&s, &ids);
        s.create_person("Ann", &ids).unwrap();
        let f = s.face(ids[0]).unwrap().unwrap();
        assert!(!f.doubtful && f.state == "confirmed");
        assert_eq!((s.totals().unwrap().faces, s.totals().unwrap().ignored_faces), (1, 0));
    }

    #[test]
    fn a_doubtable_face_brings_the_files_of_its_pair() {
        let s = store();
        let raw = scan(&s, "/d/IMG_1.cr3", &[nf(0.1, 1.0)]);
        let jpg = s.put_scan("/d/IMG_1.jpg", "fp2", "m1", 1000, 800, &[nf(0.1, 1.0)], Some("/d/IMG_1.cr3")).unwrap();
        assert!(s.doubtable("m1", 0.8).unwrap().is_empty(), "the detector is sure");
        let d = s.doubtable("m1", 1.0).unwrap();
        let (a, b) = (("/d/IMG_1.cr3".to_string(), "fp".to_string()), ("/d/IMG_1.jpg".to_string(), "fp2".to_string()));
        assert_eq!(d, [Doubtable { id: raw[0], files: vec![a.clone(), b.clone()], person_share: None }, Doubtable { id: jpg[0], files: vec![a, b], person_share: None }]);
    }

    #[test]
    #[ignore]
    fn bench_faces_store_queries() {
        let s = store();
        {
            let mut db = s.db().unwrap();
            let tx = db.transaction().unwrap();
            for i in 1..=200i64 {
                let state = if i % 10 == 0 { "ignored" } else { "active" };
                tx.execute(
                    "INSERT INTO people(id,name,state,created_at,uid) VALUES(?1,?2,?3,1,?4)",
                    params![i, format!("Person {i:03}"), state, format!("uid-{i:03}")],
                )
                .unwrap();
            }
            let zero_lm = vec![0u8; 40];
            let zero_emb = vec![0u8; 512];
            for i in 0..10_000i64 {
                let path = format!("/lib/dir_{}/IMG_{i:05}.jpg", i / 500);
                let shot = format!("/lib/dir_{}/img_{:05}", i / 500, i / 2);
                let comp: Option<String> = if i % 2 == 1 {
                    Some(format!("/lib/dir_{}/IMG_{:05}.jpg", i / 500, i - 1))
                } else {
                    None
                };
                let status = if i % 200 == 0 { "failed" } else { "done" };
                tx.execute(
                    "INSERT INTO photos(path,fingerprint,model,scanned_at,width,height,status,companion_of,shot)
                     VALUES(?1,'fp','m1',1,4000,3000,?2,?3,?4)",
                    params![path, status, comp, shot],
                )
                .unwrap();
                if status == "done" {
                    for f in 0..2i64 {
                        let fid = i * 2 + f + 1;
                        let (person_id, state, suggested_person, doubt): (Option<i64>, &str, Option<i64>, i64) = match fid % 10 {
                            0..=3 => (Some((fid % 180) + 1), "confirmed", None, 0),
                            4..=5 => (None, "unreviewed", Some((fid % 180) + 1), 0),
                            6 => (None, "rejected", None, 0),
                            7 => (None, "unreviewed", None, 1),
                            _ => (None, "unreviewed", None, 0),
                        };
                        tx.execute(
                            "INSERT INTO faces(id,path,x,y,w,h,score,lm,frontal,roll,aligned,emb,model,person_id,state,suggested_person,doubt)
                             VALUES(?1,?2,0.1,0.1,0.2,0.2,0.9,?3,0.9,0,1,?4,'m1',?5,?6,?7,?8)",
                            params![fid, path, zero_lm, zero_emb, person_id, state, suggested_person, doubt],
                        )
                        .unwrap();
                    }
                }
            }
            tx.commit().unwrap();
        }

        // Measure AFTER (with new indexes and rewritten queries)
        let t0 = std::time::Instant::now();
        let after_people = s.list_people(true).unwrap();
        let after_people_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        let after_totals = s.totals().unwrap();
        let after_totals_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        {
            let db = s.db().unwrap();
            let mut q = db.prepare("SELECT path FROM photos WHERE companion_of=?1").unwrap();
            for i in (0..1000i64).step_by(2) {
                let p = format!("/lib/dir_{}/IMG_{i:05}.jpg", i / 500);
                let _: Vec<String> = q.query_map([&p], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
            }
        }
        let after_comp_ms = t0.elapsed().as_secs_f64() * 1000.0;

        // Drop the new indexes and measure BEFORE (old queries without new indexes)
        {
            let db = s.db().unwrap();
            db.execute_batch("DROP INDEX faces_suggested; DROP INDEX photos_companion;").unwrap();
        }
        let t0 = std::time::Instant::now();
        let before_people: Vec<PersonRow> = {
            let db = s.db().unwrap();
            let mut q = db
                .prepare(
                    "SELECT p.id,p.name,p.state,
                       (SELECT COUNT(*) FROM faces f WHERE f.person_id=p.id AND f.state='confirmed'),
                       (SELECT COUNT(DISTINCT ph.shot) FROM faces f JOIN photos ph ON ph.path=f.path WHERE f.person_id=p.id AND f.state='confirmed'),
                       p.cover_face_id,p.cover_manual,
                       (SELECT COUNT(*) FROM faces f WHERE f.suggested_person=p.id AND f.state='unreviewed' AND f.person_id IS NULL),
                       p.uid
                     FROM people p WHERE p.state='active' OR (?1 AND p.state='ignored')
                     ORDER BY p.name COLLATE NOCASE",
                )
                .unwrap();
            q.query_map([true], |r| {
                Ok(PersonRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    state: r.get(2)?,
                    faces: r.get(3)?,
                    photos: r.get(4)?,
                    cover_face_id: r.get(5)?,
                    cover_manual: r.get::<_, i64>(6)? != 0,
                    suggestions: r.get(7)?,
                    uid: r.get(8)?,
                })
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
        };
        let before_people_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        let before_totals = {
            let db = s.db().unwrap();
            let one = |sql: &str| -> u32 { db.query_row(sql, [], |r| r.get(0)).unwrap() };
            let shown = format!("NOT {HIDDEN_DOUBTFUL}");
            FaceTotals {
                photos: one("SELECT COUNT(DISTINCT shot) FROM photos WHERE status='done'"),
                faces: one(&format!("SELECT COUNT(*) FROM faces WHERE state<>'rejected' AND {shown}")),
                people: one("SELECT COUNT(*) FROM people WHERE state='active'"),
                unreviewed: one(&format!("SELECT COUNT(*) FROM faces WHERE state='unreviewed' AND person_id IS NULL AND {shown}")),
                groups: one("SELECT COUNT(*) FROM clusters"),
                suggestions: one("SELECT COUNT(*) FROM faces WHERE state='unreviewed' AND person_id IS NULL AND suggested_person IS NOT NULL"),
                unknown: one(&format!("SELECT COUNT(*) FROM faces WHERE state='unreviewed' AND person_id IS NULL AND suggested_person IS NULL AND cluster_id IS NULL AND {shown}")),
                ignored_faces: one(&format!("SELECT COUNT(*) FROM faces WHERE state='rejected' OR {HIDDEN_DOUBTFUL}")),
                ignored_people: one("SELECT COUNT(*) FROM people WHERE state='ignored'"),
                failed_photos: one("SELECT COUNT(*) FROM photos WHERE status='failed'"),
            }
        };
        let before_totals_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = std::time::Instant::now();
        {
            let db = s.db().unwrap();
            let mut q = db.prepare("SELECT path FROM photos WHERE companion_of=?1").unwrap();
            for i in (0..1000i64).step_by(2) {
                let p = format!("/lib/dir_{}/IMG_{i:05}.jpg", i / 500);
                let _: Vec<String> = q.query_map([&p], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
            }
        }
        let before_comp_ms = t0.elapsed().as_secs_f64() * 1000.0;

        assert_eq!(before_people, after_people, "list_people results must match identically");
        assert_eq!(before_totals, after_totals, "totals results must match identically");
        eprintln!(
            "FaceStore bench (10k photos, 20k faces, 200 people):\n  list_people: {before_people_ms:.2} ms -> {after_people_ms:.2} ms ({:.1}x)\n  totals:      {before_totals_ms:.2} ms -> {after_totals_ms:.2} ms ({:.1}x)\n  companion x500: {before_comp_ms:.2} ms -> {after_comp_ms:.2} ms ({:.1}x)",
            before_people_ms / after_people_ms.max(0.001),
            before_totals_ms / after_totals_ms.max(0.001),
            before_comp_ms / after_comp_ms.max(0.001),
        );
    }
}
