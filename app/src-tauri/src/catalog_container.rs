// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Catalog is one container over two indexes: the Immage Accelerator's mirror (morf_mirror.rs) for the
//! Accelerator's folder, and Immage's own catalog.sqlite for the folders added as sources here. A folder belongs to
//! one of them only, so no photo is indexed or counted twice: the Accelerator's folder stays its own even while its
//! server is down (the mirror is a local file), and a source may neither lie inside it nor hold it. Immich is not
//! part of the container: its assets are found through Find, not read as files here.

use crate::catalog_db::CatalogDb;
use crate::clip_providers::path_within;
use rusqlite::params;
use serde::Serialize;
use specta::Type;
use std::path::{Path, PathBuf};

/// The `sources.kind` of the Accelerator's folder. catalog.sqlite keeps one such row while the Accelerator is on:
/// it is the Catalog's link to the Accelerator's index. Its folders and counts are read from the mirror, never
/// scanned, and it holds no photo rows of its own.
pub const KIND: &str = "accelerator";
const VOLUME_KEY: &str = "accelerator";

/// The Accelerator's folder when it is switched on with a valid mapping, whether or not its server answers.
pub fn accelerator_root(runtime: &Path) -> Option<PathBuf> {
    crate::morf_photo::load(runtime).configured_root()
}

/// The Accelerator's folder when `path` is inside it or holds it: such a folder cannot be a Catalog source.
pub fn accelerator_overlap<'a>(root: Option<&'a Path>, path: &Path) -> Option<&'a Path> {
    root.filter(|r| path_within(path, r) || path_within(r, path))
}

pub fn overlap_message(root: &Path) -> String {
    format!(
        "The Immage Accelerator already indexes {}. Its photos are in the Library Index through it, so this folder cannot be \
         added as well.",
        root.display()
    )
}

/// Makes catalog.sqlite's Accelerator source match the Accelerator's setting: added when it is switched on with a
/// folder, moved when its folder changes, removed when it is switched off. Touches no other source and no file.
pub fn sync(db: &CatalogDb, root: Option<&Path>) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let have: Vec<(i64, Option<String>)> = {
        let c = db.read().map_err(|e| e.to_string())?;
        let mut st = c.prepare("SELECT id, mount_path FROM sources WHERE kind=?1 ORDER BY id").map_err(e)?;
        let rows = st.query_map([KIND], |r| Ok((r.get(0)?, r.get(1)?))).map_err(e)?;
        rows.collect::<Result<_, _>>().map_err(e)?
    };
    let want = root.map(|r| r.to_string_lossy().into_owned());
    let keep = match (&want, have.first()) {
        (Some(w), Some((_, at))) if at.as_deref() == Some(w.as_str()) && have.len() == 1 => return Ok(()),
        (Some(_), Some((id, _))) => Some(*id),
        _ => None,
    };
    let name = root
        .and_then(|r| r.file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .or_else(|| want.clone())
        .unwrap_or_default();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    db.exec_priority(move |c| {
        let e = |e: rusqlite::Error| e.to_string();
        let tx = c.transaction().map_err(e)?;
        tx.execute("DELETE FROM sources WHERE kind=?1 AND id IS NOT ?2", params![KIND, keep]).map_err(e)?;
        match (&want, keep) {
            (Some(at), Some(id)) => {
                tx.execute("UPDATE sources SET mount_path=?2, name=?3 WHERE id=?1", params![id, at, name]).map_err(e)?;
            }
            (Some(at), None) => {
                tx.execute(
                    "INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,state,created_at) VALUES(?1,?2,?3,?4,'','complete',?5)",
                    params![name, KIND, VOLUME_KEY, at, now],
                )
                .map_err(e)?;
            }
            (None, _) => {}
        }
        tx.commit().map_err(e)
    })
}

/// The Accelerator's part of the Catalog, for the Library card and Preferences.
#[derive(Debug, Clone, Serialize, Type)]
pub struct AcceleratorPart {
    pub folder: String,
    /// Photos in the local copy of the Accelerator's catalog.
    pub photos: u64,
    /// The local copy is complete for the server the Accelerator is set to now.
    pub complete: bool,
    pub syncing: bool,
    pub error: Option<String>,
    /// Sources that overlap the folder (added before the Accelerator was set up): they are not scanned.
    pub covered_sources: Vec<i64>,
    /// The Accelerator's own source row (`KIND`), when catalog.sqlite has it.
    pub source_id: Option<i64>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_inside_or_holding_the_accelerator_folder_overlaps_it() {
        let root = PathBuf::from("/mnt/nas/Photos");
        let r = Some(root.as_path());
        assert!(accelerator_overlap(r, Path::new("/mnt/nas/Photos")).is_some());
        assert!(accelerator_overlap(r, Path::new("/mnt/nas/Photos/2026")).is_some());
        assert!(accelerator_overlap(r, Path::new("/mnt/nas")).is_some());
        assert!(accelerator_overlap(r, Path::new("/mnt/nas/Photos2")).is_none());
        assert!(accelerator_overlap(r, Path::new("/mnt/nas/Other")).is_none());
        assert!(accelerator_overlap(None, Path::new("/mnt/nas/Photos")).is_none());
    }

    #[test]
    fn the_accelerator_source_follows_the_setting_and_leaves_other_sources_alone() {
        let dir = tempfile::tempdir().unwrap();
        let db = CatalogDb::open(&dir.path().join("catalog.sqlite")).unwrap();
        db.exec(|c| {
            c.execute("INSERT INTO sources(name,kind,volume_key,mount_path,rel_root,created_at) VALUES('Mine','local','uuid:x','/home/me','Pictures',1)", [])
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
        .unwrap();
        let rows = || {
            let c = db.read().unwrap();
            let mut st = c.prepare("SELECT id, kind, mount_path, name FROM sources ORDER BY id").unwrap();
            st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?)))
                .unwrap()
                .map(Result::unwrap)
                .collect::<Vec<_>>()
        };
        sync(&db, Some(Path::new("/mnt/nas/Photos"))).unwrap();
        let r = rows();
        assert_eq!(r.len(), 2);
        assert_eq!((r[1].1.as_str(), r[1].2.as_deref(), r[1].3.as_str()), (KIND, Some("/mnt/nas/Photos"), "Photos"));
        let id = r[1].0;
        // the same setting changes nothing; a new folder moves the same row
        sync(&db, Some(Path::new("/mnt/nas/Photos"))).unwrap();
        assert_eq!(rows(), r);
        sync(&db, Some(Path::new("/mnt/other/Archive"))).unwrap();
        let r = rows();
        assert_eq!((r[1].0, r[1].2.as_deref(), r[1].3.as_str()), (id, Some("/mnt/other/Archive"), "Archive"));
        // switched off: only its row goes
        sync(&db, None).unwrap();
        let r = rows();
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].1, "local");
    }

    #[test]
    fn the_accelerator_source_is_available_with_its_share_away() {
        let src = crate::catalog_sources::Source {
            id: 1, name: "Photos".into(), kind: KIND.into(), volume_key: VOLUME_KEY.into(), fs_type: String::new(),
            host: None, host_hash: None, share: None, mount_path: Some("/mnt/away/Photos".into()), rel_root: String::new(),
            enabled: true, treat_as_network: None, scan_policy: "manual".into(), include_subfolders: true, dir_skip: false,
            state: "complete".into(), error: None, last_scan_start: None, last_scan_end: None, last_ok: None, created_at: 1,
            photos: 0, missing: 0,
        };
        let empty = crate::catalog_sources::MountTable::parse("");
        assert!(matches!(
            crate::catalog_sources::availability(&empty, &src, &|_| None),
            crate::catalog_sources::Availability::Online { ref abs_root, .. } if abs_root == "/mnt/away/Photos"
        ));
    }
}
