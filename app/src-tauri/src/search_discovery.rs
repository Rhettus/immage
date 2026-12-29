// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Tells Smart search about the photos of indexed folders that were never opened: the scan
//! (catalog_scan.rs) records files, and the analysis service (search_analysis.rs) takes its work
//! from `variants`, which holds each version's fingerprints. Lists the folders a scan found, on the
//! analysis queue, and writes only versions that are new or changed. Never opens a photo.
use crate::analysis_queue::{AnalysisQueue, Job};
use crate::cache;
use crate::catalog_index::{BatchItem, CatalogIndex};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Rows in one write, so a folder the user opens meanwhile waits for few of them.
const BATCH: usize = 200;
/// Quiet spell required before touching disk or SQLite so startup and active
/// browsing/editing are never contended by background discovery.
const QUIET: Duration = Duration::from_secs(2);
const QUIET_POLL: Duration = Duration::from_millis(100);

pub(crate) type QuietFn = Arc<dyn Fn() -> Duration + Send + Sync>;

/// Waits with no locks held until the user has been quiet for `grace` or the job
/// is cancelled. Returns `false` if cancelled.
fn wait_for_quiet(quiet_for: &dyn Fn() -> Duration, job: &Job, grace: Duration, poll: Duration) -> bool {
    while quiet_for() < grace {
        if job.cancelled() {
            return false;
        }
        std::thread::sleep(poll);
    }
    !job.cancelled()
}

/// Queues `ids`, or every source of the Library Index. A source already queued stays so.
pub(crate) fn submit(
    cache: &Arc<CatalogIndex>,
    queue: &AnalysisQueue,
    runtime: &Path,
    ids: Option<Vec<i64>>,
    quiet_for: QuietFn,
) {
    let ids = match ids.map_or_else(|| cache.indexed_sources(), Ok) {
        Ok(ids) => ids,
        Err(e) => return eprintln!("search discovery: {e}"),
    };
    for id in ids {
        let (cache, runtime, quiet_for) = (cache.clone(), runtime.to_path_buf(), quiet_for.clone());
        queue.submit(format!("search:discover:{id}"), move |job| {
            if let Err(e) = discover(&cache, &runtime, id, &job, quiet_for.as_ref(), QUIET, QUIET_POLL) {
                eprintln!("search discovery: {e}");
            }
        });
    }
}

/// `submit` for a command or a job, once the app runs.
pub(crate) fn submit_for(app: &tauri::AppHandle, ids: Option<Vec<i64>>) {
    let Some(state) = tauri::Manager::try_state::<crate::AppState>(app) else { return };
    if let Some(cache) = state.catalog_index.as_ref() {
        let tagged = state.tagged.clone();
        submit(cache, &state.analysis_queue, &state.runtime, ids, Arc::new(move || tagged.quiet_for()));
    }
}

struct Row {
    path: String,
    key: String,
    original: String,
    edited: String,
    metadata: Option<String>,
}

fn discover(
    cache: &CatalogIndex,
    runtime: &Path,
    id: i64,
    job: &Job,
    quiet_for: &dyn Fn() -> Duration,
    grace: Duration,
    poll: Duration,
) -> Result<(), String> {
    if !wait_for_quiet(quiet_for, job, grace, poll) {
        return Ok(());
    }
    for (dir_id, dir) in cache.source_dirs(id)? {
        if !wait_for_quiet(quiet_for, job, grace, poll) {
            return Ok(());
        }
        let dir = PathBuf::from(dir);
        if cache.is_blocked_path(&dir.to_string_lossy()) {
            continue;
        }
        if !crate::volumes::answering(&dir) {
            return Ok(());
        }
        // gone or unreadable since the scan: the next scan says so
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let (mut stamps, mut photos) = (Vec::new(), Vec::new());
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with('.') || !entry.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let at = entry.path();
            stamps.push((at.clone(), Some(cache::stamp(&meta))));
            if crate::library_cmds::library_candidate(&at) {
                photos.push(at);
            }
        }
        let mut listed = cache::Listed::default();
        listed.add(&dir, stamps);
        let listed = Mutex::new(listed);
        let known = cache.dir_versions(dir_id)?;
        let mut rows = Vec::new();
        for photo in photos {
            let (Some(path), Some(name)) = (photo.to_str(), photo.file_name().and_then(|n| n.to_str())) else { continue };
            let video = crate::typed_library::video_candidate(&photo);
            let versions = if video { vec![0] } else { listed.lock().unwrap().versions(&photo).unwrap_or_default() };
            let mut keys = HashSet::new();
            for version in versions {
                let key = if version == 0 { String::new() } else { format!("version:{version}") };
                let found = cache::listed_metadata_fingerprints(&listed, &photo, version);
                keys.insert(key.clone());
                let Some((original, edited)) = found else { continue };
                let same = known
                    .get(name)
                    .and_then(|v| v.get(&key))
                    .is_some_and(|(o, e)| *o == original && *e == edited);
                if !same {
                    let metadata = video.then(|| crate::library_cmds::video_row(runtime, &photo)).flatten().map(|r| r.to_string());
                    rows.push(Row { path: path.into(), key, original, edited, metadata });
                }
            }
            for key in known.get(name).into_iter().flat_map(|v| v.keys()).filter(|k| !keys.contains(*k)) {
                job.commit(|| cache.remove_variant(path, key)).transpose()?;
            }
        }
        for part in rows.chunks(BATCH) {
            let items: Vec<_> = part
                .iter()
                .map(|r| BatchItem {
                    path: &r.path,
                    copy_key: &r.key,
                    original: &r.original,
                    edited: &r.edited,
                    capture_time_ns: None,
                    capture_time_raw: None,
                    timezone_offset_seconds: None,
                    metadata: r.metadata.as_deref(),
                })
                .collect();
            if job.commit(|| cache.upsert_metadata_in_background(&items)).transpose()?.is_none() {
                return Ok(());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::catalog_db::CatalogDb;
    use crate::catalog_sources::{add_source, AddOptions};

    /// Runs the pass for every source and waits for it.
    pub(crate) fn run_all(cache: &Arc<CatalogIndex>) {
        let queue = AnalysisQueue::new(1, 16);
        submit(cache, &queue, Path::new("/none"), None, Arc::new(|| Duration::MAX));
        let (tx, rx) = std::sync::mpsc::channel();
        assert!(queue.submit("done".into(), move |_| tx.send(()).unwrap()));
        rx.recv_timeout(std::time::Duration::from_secs(20)).unwrap();
        assert_eq!(queue.status().failed, 0);
    }

    #[test]
    fn yields_while_user_active_and_runs_when_quiet() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let (_dir, _photos, _db, cache) = rig(&["a.jpg"]);
        let quiet = Arc::new(AtomicBool::new(false));
        let q = quiet.clone();
        let queue = AnalysisQueue::new(1, 16);
        let id = cache.indexed_sources().unwrap()[0];
        let c = cache.clone();
        assert!(queue.submit("yield-test".into(), move |job| {
            let _ = discover(
                &c,
                Path::new("/none"),
                id,
                &job,
                &move || if q.load(Ordering::Acquire) { Duration::from_secs(10) } else { Duration::ZERO },
                Duration::from_millis(50),
                Duration::from_millis(10),
            );
        }));
        std::thread::sleep(Duration::from_millis(40));
        // Still busy: discovery must not have written variants yet.
        assert_eq!(cache.pending_analyses(0, 10).unwrap().len(), 0);
        quiet.store(true, Ordering::Release);
        let (tx, rx) = std::sync::mpsc::channel();
        assert!(queue.submit("done".into(), move |_| tx.send(()).unwrap()));
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(cache.pending_analyses(0, 10).unwrap().len(), 1);
    }

    /// An indexed folder with `files`, as a scan leaves it.
    fn rig(files: &[&str]) -> (tempfile::TempDir, PathBuf, Arc<CatalogDb>, Arc<CatalogIndex>) {
        let dir = tempfile::tempdir().unwrap();
        let photos = std::fs::canonicalize(dir.path()).unwrap().join("Photos");
        for f in files {
            let at = photos.join(f);
            std::fs::create_dir_all(at.parent().unwrap()).unwrap();
            std::fs::write(at, b"x").unwrap();
        }
        let db = Arc::new(CatalogDb::open(&dir.path().join("catalog.sqlite")).unwrap());
        let id = add_source(&db, &photos, &AddOptions::default()).unwrap().id;
        let dirs: HashSet<String> = files.iter().map(|f| f.rsplit_once('/').map_or("", |(d, _)| d).to_string()).collect();
        db.exec(move |c| {
            for d in dirs {
                crate::catalog_index::ensure_dir_chain(c, id, &d)?;
            }
            Ok(())
        })
        .unwrap();
        let cache = Arc::new(CatalogIndex::from_catalog(db.clone(), Vec::new(), None));
        (dir, photos, db, cache)
    }
    fn keys(cache: &CatalogIndex, path: &Path) -> Vec<String> {
        let mut v: Vec<_> = cache.path_variants(path.to_str().unwrap()).unwrap().into_iter().map(|v| v.copy_key).collect();
        v.sort();
        v
    }

    #[test]
    fn every_version_in_every_folder_is_offered_once() {
        let (_d, photos, db, cache) = rig(&["a.jpg", "a.jpg.xmp", "a_01.jpg.xmp", "2026/b.orf", "notes.txt", ".hidden.jpg"]);
        run_all(&cache);
        assert_eq!(cache.pending_analyses(0, 9).unwrap().len(), 3);
        assert_eq!(keys(&cache, &photos.join("a.jpg")), ["", "version:1"]);
        assert_eq!(keys(&cache, &photos.join("2026/b.orf")), [""]);
        let before = db.revision();
        run_all(&cache);
        assert_eq!(db.revision(), before, "nothing changed, nothing is written");
    }

    #[test]
    fn a_changed_photo_loses_its_analysis_and_an_unchanged_one_keeps_it() {
        let (_d, photos, _db, cache) = rig(&["a.jpg", "b.jpg", "b_01.jpg.xmp", "b.jpg.xmp"]);
        run_all(&cache);
        let id = |f: &str| cache.variant(photos.join(f).to_str().unwrap(), "").unwrap().unwrap();
        for f in ["a.jpg", "b.jpg"] {
            let v = id(f);
            assert!(cache.put_analysis(v.id, "edited", &v.edited_fingerprint, 1, "m", &[1]).unwrap());
        }
        std::fs::write(photos.join("a.jpg"), b"another picture").unwrap();
        std::fs::remove_file(photos.join("b_01.jpg.xmp")).unwrap();
        run_all(&cache);
        assert_eq!(cache.analysis(id("a.jpg").id, "edited", 1, "m").unwrap(), None);
        assert_eq!(cache.analysis(id("b.jpg").id, "edited", 1, "m").unwrap(), Some(vec![1]));
        assert_eq!(keys(&cache, &photos.join("b.jpg")), [""], "a deleted version goes");
    }

    #[test]
    fn excluded_and_removed_folders_are_left_alone() {
        let (_d, photos, db, cache) = rig(&["a.jpg", "Private/b.jpg"]);
        cache.set_excluded(vec![photos.join("Private")]);
        run_all(&cache);
        assert_eq!(cache.pending_analyses(0, 9).unwrap().len(), 1);
        crate::catalog_sources::remove_source(&db, 1).unwrap();
        run_all(&cache);
        assert!(cache.pending_analyses(0, 9).unwrap().is_empty());
    }

    #[test]
    fn a_cancelled_pass_writes_nothing() {
        let (_d, _photos, _db, cache) = rig(&["a.jpg"]);
        let queue = AnalysisQueue::new(1, 4);
        let (go_tx, go) = std::sync::mpsc::channel::<()>();
        let (in_tx, inside) = std::sync::mpsc::channel();
        let (out_tx, out) = std::sync::mpsc::channel();
        let c = cache.clone();
        assert!(queue.submit("d".into(), move |job| {
            in_tx.send(()).unwrap();
            go.recv().unwrap();
            discover(&c, Path::new("/none"), 1, &job, &|| Duration::MAX, QUIET, QUIET_POLL).unwrap();
            out_tx.send(()).unwrap();
        }));
        inside.recv().unwrap();
        queue.cancel();
        go_tx.send(()).unwrap();
        out.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert!(cache.pending_analyses(0, 9).unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_sidecars_are_ignored_while_regular_sidecars_are_discovered() {
        let (_d, photos, _db, cache) = rig(&["a.jpg", "a.jpg.xmp", "a_02.jpg.xmp"]);
        let outside = photos.parent().unwrap().join("outside.xmp");
        std::fs::write(&outside, b"xmp").unwrap();
        std::os::unix::fs::symlink(&outside, photos.join("a_01.jpg.xmp")).unwrap();
        run_all(&cache);
        assert_eq!(keys(&cache, &photos.join("a.jpg")), ["", "version:2"]);
    }
}
