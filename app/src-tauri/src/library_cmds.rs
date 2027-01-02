// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use crate::cache::Caches;
use crate::engine::{RequestError, RequestPhase};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use crate::typed_library::{CaptureTimeEntry, CaptureTimesReply, CopyReply, EngineGeolocationValue, FilesReply, FolderReply, KeptFile, KeywordsReply, LibraryImage, LocationGetReply, LocationSetOutcome, LocationSetReply, SubFolder, ThumbReply, TrashReply};
use tauri::{ipc::Response, AppHandle, Emitter, Manager, State};
use crate::AppState;
use crate::typed_library::{video_candidate, MediaKind};
use crate::volumes;
use crate::cache;
use crate::plugins;
use crate::listing;
use crate::bindings;
use crate::frame_output;
use crate::repo_root;

// import a folder's images into the engine's in-memory library, and with
// `recursive` its subfolders' too; darktable decides what is an image. the
// files go in batches, each reported as a "folder-progress" event with its
// images, so a big folder shows its progress and its first photos early.
// the batches go to the engine's import thread (main.c, _import_run), so
// the photo is edited and rendered while they are read.
// a first event, before the folder is even listed, has its images as the
// last read found them (`known`, without imgids): from the app's own disk,
// so a folder on a network share shows at once. the next lists photo candidates,
// so the client can lay out a cell for each. a newer call (another `token`)
// stops this one. returns every image: ratings, labels and EXIF summary.
// `skip` names subfolders taken off the folder tree, which `recursive`
// leaves out with their own subfolders.
// a folder under the morfPhoto mapping is read in this order: the local copy
// of the catalog (morf_mirror.rs) goes out as `known` first; then the server's
// /index/status is asked for at most PROBE_TIMEOUT. its catalog and high-water
// mark equal the copy's: the copy is the final list, with no catalog request.
// not equal: the server's streaming listing, the copy standing in if that
// fails. no answer: the copy stands, and a "folder-source" event says it is
// the local copy. no copy at all: the server's listing, then the files.
// "folder-source" follows every published mapped listing with whether the
// mapped drive is offline, from the cached drive state only
#[tauri::command]
#[specta::specta]
pub(crate) async fn open_folder(app: AppHandle, state: State<'_, AppState>, path: String, recursive: Option<bool>,
                     skip: Option<Vec<String>>, token: u64) -> Result<FolderReply, String> {
    state.folder_token.store(token, Ordering::SeqCst);
    state.tagged.mark_active();
    let recursive = recursive.unwrap_or(false);
    let snapshot = snapshot_path(&state.runtime, &path, recursive, skip.as_deref().unwrap_or_default());
    let dir = PathBuf::from(&path);
    let skip: HashSet<PathBuf> = skip.unwrap_or_default().into_iter().map(PathBuf::from).collect();
    // what Immage changed itself and the server has not indexed yet (memory only),
    // taken before any request so no lock is held while the server answers
    let overrides = state.mirror.snapshot();
    let early = {
        let snapshot = snapshot.clone();
        let overrides = overrides.clone();
        let runtime = state.runtime.clone();
        let dir = dir.clone();
        let skip = skip.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let config = crate::morf_photo::load(&runtime);
            let scope = mirror_scope(&config, &dir, recursive, &skip);
            let listing = scope.as_deref()
                .and_then(|scope| crate::morf_mirror::folder(&runtime, &config, scope, recursive, &overrides));
            if let Some(found) = &listing {
                let known = known_value(found.images.iter()
                    .filter(|image| visible_morf_path(Path::new(&image.path), &dir, &skip)));
                return Early { known, listing, scope, config };
            }
            let overlay_scope = mapped_folder_scope(&config, &dir, recursive, &skip);
            let overlay = |known| match &overlay_scope {
                Some(mapped) => Overlay { config: &config, overrides: &overrides, mapped, recursive, dir: &dir,
                                          skip: &skip }.known(known),
                None => known,
            };
            if let Some(known) = read_snapshot(&snapshot) {
                return Early { known: Some(overlay(known)), listing: None, scope, config };
            }
            let mut known = None;
            if config.covers(&dir) {
                if let Some(mut images) = config.read_cached_listing(&runtime, &dir, recursive) {
                    images.retain(|image| visible_morf_path(Path::new(&image.path), &dir, &skip));
                    known = known_value(images.iter()).map(overlay);
                }
            }
            Early { known, listing: None, scope, config }
        }).await.map_err(|e| e.to_string())?
    };
    let Early { known, listing, scope, config } = early;
    if let Some(known) = known {
        emit_progress(&app, &json!({ "token": token, "done": 0, "total": 0, "images": [],
                                                    "known": known, "syncedThumbnails": config.sync_thumbnails }));
    }
    // the copy served this read, or will stand in for it: have the sync catch up
    let mut mirror = listing.zip(scope);
    if mirror.is_some() {
        state.mirror.kick();
    }
    let plan = match &mirror {
        Some((listing, _)) => {
            let (stamp, probe_config) = (listing.stamp(), config.clone());
            let probe = tauri::async_runtime::spawn_blocking(move || crate::morf_mirror::probe_status(&probe_config))
                .await.map_err(|e| e.to_string())?;
            if state.folder_token.load(Ordering::SeqCst) != token {
                return Err("superseded".into());
            }
            crate::morf_mirror::plan(Some(&stamp), &probe)
        }
        None => crate::morf_mirror::Plan::Server,
    };
    let supplied = match (plan, mirror.take()) {
        (crate::morf_mirror::Plan::Mirror { local_copy }, Some((listing, scope))) => {
            let (handle, dir, skip) = (app.clone(), dir.clone(), skip.clone());
            Some(tauri::async_runtime::spawn_blocking(move ||
                mirror_supplied(&handle, listing, scope, &dir, &skip, token, local_copy))
                .await.map_err(|e| e.to_string())?)
        }
        (_, fallback) => {
        let (handle, dir, skip) = (app.clone(), dir.clone(), skip.clone());
        let config = config.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let state = handle.state::<AppState>();
            let cancelled = || state.folder_token.load(Ordering::SeqCst) != token;
            // the server cannot list the folder: the local copy stands in
            let local = |fallback: Option<(crate::morf_mirror::MirrorListing, PathBuf)>| fallback.map(|(listing, scope)|
                mirror_supplied(&handle, listing, scope, &dir, &skip, token, true));
            let Some(mapped) = mapped_folder_scope(&config, &dir, recursive, &skip) else {
                return Ok(local(fallback));
            };
            let stream_emit = mapped == dir;
            let overlay = Overlay { config: &config, overrides: &overrides, mapped: &mapped, recursive, dir: &dir,
                                    skip: &skip };
            let mut seen = HashSet::new();
            let mut emitted_pages = 0usize;
            let mut streamed_images = Vec::new();
            let mut streamed_files = Vec::new();
            match config.list_streaming(
                Some(&state.runtime),
                &mapped,
                recursive,
                cancelled,
                |mut page_images, seen_files, total_files| {
                    if !stream_emit || cancelled() {
                        return;
                    }
                    emitted_pages += 1;
                    page_images.retain(|image| visible_morf_path(Path::new(&image.path), &dir, &skip));
                    overlay.apply(&mut page_images, &mut seen);
                    let mut batch = Vec::with_capacity(page_images.len());
                    for mut image in page_images {
                        identify_library_image(&state.tagged, &mut image);
                        apply_video_metadata(&state.runtime, &mut image);
                        streamed_files.push(image.path.clone());
                        if let Ok(value) = serde_json::to_value(&image) {
                            batch.push(value);
                        }
                        streamed_images.push(image);
                    }
                    if !batch.is_empty() && !cancelled() {
                        emit_progress(&handle, &json!({
                                "token": token,
                                "done": seen_files,
                                "total": total_files.unwrap_or(seen_files),
                                "images": batch,
                            }),
                        );
                    }
                },
            ) {
                Ok((mut images, cache_write)) => {
                    let note = Some(SourceNote { local_copy: false, synced_at: None });
                    if stream_emit && emitted_pages > 0 {
                        // photos moved or copied in that no page named
                        let extra = overlay.finish(&seen);
                        let mut batch = Vec::with_capacity(extra.len());
                        for mut image in extra {
                            identify_library_image(&state.tagged, &mut image);
                            apply_video_metadata(&state.runtime, &mut image);
                            streamed_files.push(image.path.clone());
                            if let Ok(value) = serde_json::to_value(&image) {
                                batch.push(value);
                            }
                            streamed_images.push(image);
                        }
                        if !batch.is_empty() && !cancelled() {
                            let count = streamed_files.len();
                            emit_progress(&handle, &json!({
                                "token": token, "done": count, "total": count, "images": batch }));
                        }
                        Ok(Some(Supplied { mapped, images: streamed_images, files: Some(streamed_files), cache_write, streamed: true, note }))
                    } else {
                        images.retain(|image| visible_morf_path(Path::new(&image.path), &dir, &skip));
                        overlay.apply(&mut images, &mut seen);
                        images.extend(overlay.finish(&seen));
                        for image in &mut images {
                            apply_video_metadata(&state.runtime, image);
                        }
                        Ok(Some(Supplied { mapped, images, files: None, cache_write, streamed: false, note }))
                    }
                }
                Err(reason) => {
                    eprintln!("morfPhoto catalog request failed: {reason}");
                    match failed_listing(cancelled(), fallback.is_some(), mapped == dir) {
                        FailedListing::Cancelled => Ok(None),
                        FailedListing::LocalCopy => Ok(local(fallback)),
                        FailedListing::Unavailable => Err(format!("morfphoto-unavailable:{}", mapped.display())),
                        // the rest of the folder is read here; the mapped subtree is left out, never scanned
                        FailedListing::SkipMapped => Ok(Some(Supplied { mapped, images: Vec::new(), files: None,
                                                                         cache_write: None, streamed: false, note: None })),
                    }
                }
            }
        }).await.map_err(|e| e.to_string())??
        }
    };
    if state.folder_token.load(Ordering::SeqCst) != token {
        return Err("superseded".into());
    }
    let mut supplied_images = Vec::new();
    let mut supplied_files = Vec::new();
    let mut skip = skip;
    let local_listing = supplied.is_none();
    if let Some(Supplied { mapped, images, files: streamed_files, cache_write, streamed, note }) = supplied {
        let complete = mapped == dir;
        skip.insert(mapped);
        if streamed {
            let mut files = streamed_files.unwrap_or_default();
            files.sort();
            files.dedup();
            publish_listing(&app.state::<Caches>().listed, cache::Listed::default(),
                || state.folder_token.load(Ordering::SeqCst) == token);
            let count = files.len();
            emit_progress(&app, &json!({ "token": token, "done": count, "total": count,
                "images": [], "files": files }));
            if let Some(write) = cache_write {
                tauri::async_runtime::spawn_blocking(move || write.persist());
            }
            announce_source(&app, token, &config, note).await;
            return Ok(FolderReply { images, unanswered: Vec::new(), skipped: Vec::new() });
        }
        for mut image in images {
            identify_library_image(&state.tagged, &mut image);
            supplied_files.push(image.path.clone());
            supplied_images.push(serde_json::to_value(image).map_err(|e| e.to_string())?);
        }
        supplied_files.sort();
        supplied_files.dedup();
        if complete {
            publish_listing(&app.state::<Caches>().listed, cache::Listed::default(),
                || state.folder_token.load(Ordering::SeqCst) == token);
            let count = supplied_files.len();
            emit_progress(&app, &json!({ "token": token, "done": count, "total": count,
                "images": supplied_images, "files": supplied_files }));
            if let Some(write) = cache_write {
                tauri::async_runtime::spawn_blocking(move || write.persist());
            }
            announce_source(&app, token, &config, note).await;
            return serde_json::from_value(json!({ "images": supplied_images }))
                .map_err(|e| format!("open_folder: unexpected reply: {e}"));
        }
        emit_progress(&app, &json!({ "token": token, "done": 0, "total": 0,
            "images": supplied_images }));
        if let Some(write) = cache_write {
            tauri::async_runtime::spawn_blocking(move || write.persist());
        }
        announce_source(&app, token, &config, note).await;
    }
    let there = {
        let dir = dir.clone();
        tauri::async_runtime::spawn_blocking(move || volumes::answering(&dir).then(|| dir.is_dir()))
            .await
            .map_err(|e| e.to_string())?
    };
    match there {
        None => return Err(format!("{path} is not answering: its drive or network share may be disconnected")),
        Some(false) => return Err(format!("folder not found: {path}")),
        Some(true) => {}
    }
    if let Some(index) = state.catalog_index.clone() {
        let observed = path.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let volume = volumes::volume_online(&observed);
            let _ = index.root_state(&observed, Some(&volume.mount), "online", None);
        }).await.map_err(|e| e.to_string())?;
    }
    let (top, handle) = (dir.clone(), app.clone());
    let (files, listed, returns) = tauri::async_runtime::spawn_blocking(move || {
        let (mut out, mut listed) = (Vec::new(), cache::Listed::default());
        folder_files(&dir, recursive, &skip, &mut out, &mut listed);
        let returns = if !listed.stalled.contains(&dir) && handle.state::<AppState>().folder_token.load(Ordering::SeqCst) == token {
            let plugins = handle.state::<plugins::Plugins>();
            plugins.drain_jobs();
            plugins.beside_originals(&mut out)
        } else {
            Vec::new()
        };
        (out, listed, returns)
    })
    .await
    .map_err(|e| e.to_string())?;
    if state.folder_token.load(Ordering::SeqCst) != token {
        return Err("superseded".into());
    }
    // the folder itself did not list in time: its share has stopped answering
    if listed.stalled.contains(&top) {
        return Err(format!("{path} is not answering: its drive or network share may be disconnected"));
    }
    let listed_cache = std::sync::Arc::new(Mutex::new(listed));
    let originals: std::collections::HashMap<_, _> = returns.into_iter()
        .filter(|r| matches!(Path::new(&r.result).extension().and_then(|ext| ext.to_str()),
                              Some(ext) if ["tif", "tiff"].iter().chain(crate::immich_search::RAW_EXTENSIONS)
                                  .any(|kind| ext.eq_ignore_ascii_case(kind))))
        .map(|r| (r.result, r.original)).collect();
    let total = files.len();
    let supplied_count = supplied_files.len();
    supplied_files.extend(files.iter().map(|p| p.to_string_lossy().into_owned()));
    emit_progress(&app, &json!({ "token": token, "done": supplied_count, "total": total + supplied_count, "images": [],
                                                "files": supplied_files }));
    // stamps the listing could not give (Linux) are read side by side, for
    // a few seconds at most, before the cached rows are checked against
    // them: a file that has not answered by then keeps its cached row
    {
        let (cache_listed, shared) = (listed_cache.clone(), app.state::<Caches>().listed.clone());
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            // publish at once: stamps not yet read are Unknown there, which
            // thumb_cached stats itself, so answers stay correct while
            // prestat runs and cached_thumb no longer sees the previous
            // folder's listing for up to STAT_WAIT. no lock is held across it
            let early = cache_listed.lock().unwrap().clone();
            publish_listing(&shared, early, || handle.state::<AppState>().folder_token.load(Ordering::SeqCst) == token);
            cache::prestat(&cache_listed, STAT_WAIT);
            let now = cache_listed.lock().unwrap().clone();
            // prestat can take seconds: a newer folder read may have
            // published its own listing meanwhile
            publish_listing(&shared, now, || handle.state::<AppState>().folder_token.load(Ordering::SeqCst) == token);
        }).await.map_err(|e| e.to_string())?;
    }
    let mut images = supplied_images;
    let mut unanswered: Vec<Value> = Vec::new();
    let mut skipped = Vec::new();
    let mut done = 0;
    let mut size = IMPORT_BATCH.0;
    let mut progress = Progress::default();
    while done < total {
        if state.folder_token.load(Ordering::SeqCst) != token {
            return Err("superseded".into());
        }
        let batch = &files[done..total.min(done + size)];
        let cached_index = state.catalog_index.clone();
        let runtime = state.runtime.clone();
        let cached_listing = listed_cache.clone();
        let candidates = batch.to_vec();
        let (mut cached, list, batch_len) = tauri::async_runtime::spawn_blocking(move || {
            let mut cached = Vec::new(); let mut missing = Vec::new();
            let mut cached_mode = None;
            let mut count = 0;
            let prefetched = cached_folder_metadata_batch(cached_index.as_deref(), &cached_listing, &candidates);
            for (path, prefetched_meta) in candidates.into_iter().zip(prefetched) {
                let found = if video_candidate(&path) {
                    Some(video_row(&runtime, &path).into_iter().collect())
                } else {
                    prefetched_meta
                };
                let hit = found.is_some();
                if cached_mode.is_some_and(|mode| mode != hit) { break; }
                cached_mode = Some(hit); count += 1;
                if let Some(mut metadata) = found { cached.append(&mut metadata); }
                else { missing.push(path.to_string_lossy().into_owned()); }
            }
            (cached, missing, count)
        }).await.map_err(|e| e.to_string())?;
        if state.folder_token.load(Ordering::SeqCst) != token { return Err("superseded".into()); }
        for image in &mut cached {
            if let (Some(path), Some(version)) = (image["path"].as_str(), image["version"].as_i64()) {
                image["imgid"] = json!(if video_candidate(Path::new(path)) {
                    crate::video::mounted_id(path)
                } else {
                    state.tagged.cached_photo(path, version)
                });
            }
        }
        // Each group is a contiguous hit/miss prefix. The engine's budgeted
        // processed count therefore cannot skip an unprocessed cache miss.
        let cached_files = if list.is_empty() { batch_len } else { 0 };
        let t = state.tagged.clone();
        let tag = t.tag();
        let start = Instant::now();
        let handle = app.clone();
        // `job` stops the batch once another folder's is queued, and
        // `budget` once it has run that long, so a network share's slow
        // files hold neither the next folder nor an open photo for long
        // (main.c, _import_files)
        let budget = (IMPORT_TARGET * 2).as_millis() as u64;
        let requested = list.len();
        let reply = if requested == 0 { json!({"images":[],"done":0}) } else { tauri::async_runtime::spawn_blocking(move || t.request_until(
            tag, json!({ "cmd": "import", "files": list, "job": token, "budget": budget }), Duration::from_secs(30),
            || handle.state::<AppState>().folder_token.load(Ordering::SeqCst) != token))
            .await
            .map_err(|e| e.to_string())?? };
        let took = start.elapsed();
        let mut got = reply["images"].as_array().cloned().unwrap_or_default();
        // The grid gets the batch first; the cache write follows on the
        // blocking pool. It yields to the folder read (no lock is held while
        // the engine works) and is skipped once another folder supersedes this
        // read. Not awaited: a slow cache write never delays folder-progress.
        if let Some(index) = state.catalog_index.clone() {
            let listed = listed_cache.clone();
            let mut metadata = got.clone();
            metadata.extend(cached.iter().filter(|row| row["media_kind"] == "video").cloned());
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if handle.state::<AppState>().folder_token.load(Ordering::SeqCst) == token {
                    index_imported_metadata(Some(&index), &listed, &metadata);
                }
            });
        }
        // the files the batch went through; the rest go in the next. none
        // when another read's batch came in first, which the token check
        // above then finds, or which is resent
        let through = cached_files + reply["done"].as_u64().map_or(requested, |n| (n as usize).min(requested));
        got.append(&mut cached);
        for image in &mut got {
            if let Some(original) = image["path"].as_str().and_then(|path| originals.get(path)) {
                image["derived_from"] = json!(original);
            }
        }
        // a batch of about IMPORT_TARGET, however long a file takes to read
        if through > 0 && through < batch_len {
            size = through.max(IMPORT_BATCH.1);
        } else if took < IMPORT_TARGET / 2 {
            size = (size * 2).min(IMPORT_BATCH.2);
        } else if took > IMPORT_TARGET * 2 {
            size = (size / 2).max(IMPORT_BATCH.1);
        }
        done += through;
        // files the share did not answer for are skipped, not retried, so one
        // stalled read cannot hold the folder; a batch of one from then on
        // shows each further stall by itself
        // a held drive's files are skipped at once (engine/drives.c), so the
        // batch keeps its size: the rest of that drive is answered as fast
        if let Some(silent) = reply["unanswered"].as_array().filter(|a| !a.is_empty()) {
            unanswered.extend(silent.iter().cloned());
            if reply["held"].as_array().is_none_or(|h| h.is_empty()) { size = IMPORT_BATCH.1; }
        }
        if let Some(names) = reply["skipped"].as_array() { skipped.extend(names.iter().cloned()); }
        images.extend(got.iter().cloned());
        if let Some(got) = progress.add(got, Instant::now(), done == total) {
            emit_progress(&app, &json!({ "token": token, "done": done + supplied_count, "total": total + supplied_count, "images": got }));
        }
    }
    // Keep the last fully answering filesystem snapshot for fallback. A mixed
    // listing can omit local files from a whole mapped subtree. Incomplete rows
    // keep their warning flag, and skipped files do not block a new snapshot.
    if answered_listing(local_listing, &unanswered) {
        let kept = images.clone();
        tauri::async_runtime::spawn_blocking(move || write_snapshot(&snapshot, &kept));
    }
    serde_json::from_value(json!({ "images": images, "unanswered": unanswered, "skipped": skipped }))
        .map_err(|e| format!("open_folder: unexpected reply: {e}"))
}

// what the first, quick read of a folder found
struct Early {
    known: Option<Value>,
    // the local copy of the catalog for this folder, with the mapped scope it covers
    listing: Option<crate::morf_mirror::MirrorListing>,
    scope: Option<PathBuf>,
    config: crate::morf_photo::Config,
}

// a mapped folder's listing, ready to publish
struct Supplied {
    mapped: PathBuf,
    images: Vec<LibraryImage>,
    files: Option<Vec<String>>,
    cache_write: Option<crate::morf_photo::CatalogCacheWrite>,
    streamed: bool,
    note: Option<SourceNote>,
}

// What a mapped folder read does when the server could not list it. The share
// is never scanned in its place: a folder with neither server nor local copy
// is unavailable, and a mapped subtree of a wider read is left out.
#[derive(Debug, PartialEq)]
enum FailedListing { Cancelled, LocalCopy, Unavailable, SkipMapped }

fn failed_listing(cancelled: bool, has_copy: bool, mapped_is_dir: bool) -> FailedListing {
    if cancelled { FailedListing::Cancelled }
    else if has_copy { FailedListing::LocalCopy }
    else if mapped_is_dir { FailedListing::Unavailable }
    else { FailedListing::SkipMapped }
}

// where a published mapped listing came from
struct SourceNote {
    // the server did not confirm it: the local copy of the catalog
    local_copy: bool,
    synced_at: Option<i64>,
}

// images as the page's `known` list: without the engine's ids
fn known_value<'a>(images: impl Iterator<Item = &'a LibraryImage>) -> Option<Value> {
    let mut list = Vec::new();
    for image in images {
        let mut value = serde_json::to_value(image).ok()?;
        value.as_object_mut()?.remove("imgid");
        list.push(value);
    }
    Some(Value::Array(list))
}

// Immage's own changes laid over a listing the server gave (a page, the whole
// list, or the `known` values shown first), for one mapped scope: the same
// overlay the local copy's rows get in `morf_mirror::merge_rows`. The
// overrides are a snapshot, so nothing is locked while it is applied.
struct Overlay<'a> {
    config: &'a crate::morf_photo::Config,
    overrides: &'a crate::mirror_overrides::Overrides,
    mapped: &'a Path,
    recursive: bool,
    dir: &'a Path,
    skip: &'a HashSet<PathBuf>,
}

impl Overlay<'_> {
    // whether a local path belongs to the listing being read
    fn in_scope(&self, path: &Path) -> bool {
        path.starts_with(self.mapped)
            && (self.recursive || path.parent() == Some(self.mapped))
            && visible_morf_path(path, self.dir, self.skip)
    }

    fn apply(&self, images: &mut Vec<LibraryImage>, seen: &mut HashSet<String>) {
        crate::morf_mirror::apply_to_images(images, self.config, self.overrides, seen, &|p| self.in_scope(p));
    }

    // photos moved or copied in that the listing did not name
    fn finish(&self, seen: &HashSet<String>) -> Vec<LibraryImage> {
        crate::morf_mirror::added_outside(self.config, self.overrides, seen, &|p| self.in_scope(p))
    }

    // the page's first values, as the images' JSON without their imgids
    fn known(&self, known: Value) -> Value {
        if self.overrides.is_empty() {
            return known;
        }
        let Some(list) = known.as_array() else { return known };
        let mut images = Vec::with_capacity(list.len());
        for item in list {
            let mut item = item.clone();
            if let Some(o) = item.as_object_mut() {
                o.entry("imgid").or_insert(json!(0));
            }
            match serde_json::from_value::<LibraryImage>(item) {
                Ok(image) => images.push(image),
                Err(_) => return known,
            }
        }
        let mut seen = HashSet::new();
        self.apply(&mut images, &mut seen);
        images.extend(self.finish(&seen));
        known_value(images.iter()).unwrap_or(known)
    }
}

// The folders the local copy of the catalog serves: those under the mapped
// root, mounted or not, or the root itself when a recursive read of a parent
// includes it.
fn mirror_scope(config: &crate::morf_photo::Config, dir: &Path, recursive: bool,
                skip: &HashSet<PathBuf>) -> Option<PathBuf> {
    if config.covers_local_copy(dir) { return Some(dir.to_path_buf()); }
    let root = config.local_copy_root()?;
    (recursive && root.starts_with(dir) && visible_morf_path(&root, dir, skip)).then_some(root)
}

// the local copy's photos as a folder listing, with the metadata the page
// shows from Immage's own cache
fn mirror_supplied(handle: &AppHandle, listing: crate::morf_mirror::MirrorListing, scope: PathBuf,
                   dir: &Path, skip: &HashSet<PathBuf>, token: u64, local_copy: bool) -> Supplied {
    let state = handle.state::<AppState>();
    let cancelled = || state.folder_token.load(Ordering::SeqCst) != token;
    let synced_at = listing.synced_at;
    let mut images = listing.images;
    images.retain(|image| visible_morf_path(Path::new(&image.path), dir, skip));
    for image in &mut images {
        if cancelled() { break; }
        apply_video_metadata(&state.runtime, image);
    }
    Supplied { mapped: scope, images, files: None, cache_write: None, streamed: false,
               note: Some(SourceNote { local_copy, synced_at }) }
}

// After a mapped folder's rows are out: whether its drive is offline (from the
// cached drive state, never a fresh answer check) and whether the rows are the
// local copy. A later event than the rows, so the grid never waits for it.
async fn announce_source(app: &AppHandle, token: u64, config: &crate::morf_photo::Config, note: Option<SourceNote>) {
    let Some(note) = note else { return };
    let config = config.clone();
    let Ok(payload) = tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(config.local_path.trim());
        json!({ "token": token, "root": root.to_string_lossy(), "offline": volumes::cached_offline(&root),
                "localCopy": note.local_copy, "syncedAt": note.synced_at })
    }).await else { return };
    if app.state::<AppState>().folder_token.load(Ordering::SeqCst) == token {
        let _ = app.emit("folder-source", payload);
    }
}

// the most a folder's opening waits for its files' sizes and times
const STAT_WAIT: Duration = Duration::from_secs(4);
// the most a folder's listing is waited for
const LIST_WAIT: Duration = Duration::from_secs(10);

// Publish a folder's listing unless a newer read has superseded it. The token
// is checked while holding the `Caches.listed` mutex: every publisher bumps
// `folder_token` at the start of open_folder, long before any publish, so a
// stale read either sees the bump or has already written before the newer one
// publishes. Lock order: the mutex, then only an atomic load; nothing else is
// taken inside `current`.
fn publish_listing(shared: &Mutex<cache::Listed>, listing: cache::Listed, current: impl FnOnce() -> bool) -> bool {
    let mut slot = shared.lock().unwrap();
    if !current() { return false; }
    *slot = listing;
    true
}

// The NAS library response omits these fields. Leave metadata it does
// expose intact, including empty EXIF/XMP values and zero ratings.
pub(crate) fn supplement_morf_metadata(image: &mut LibraryImage, cached: &LibraryImage) {
    if image.path != cached.path || image.version != cached.version || image.filename != cached.filename {
        return;
    }
    if cached.width > 0 && cached.height > 0 {
        (image.width, image.height) = (cached.width, cached.height);
    }
    let (target, source) = (&mut image.exif, &cached.exif);
    target.focus_distance = source.focus_distance.clone();
    // one worked out from the camera's own 35 mm length stays, as the search
    // that found the photo compared it
    if target.crop_factor.as_f64().unwrap_or(0.0) <= 0.0 && source.crop_factor.as_f64().unwrap_or(0.0) > 0.0 {
        target.crop_factor = source.crop_factor.clone();
    }
    target.white_balance.clone_from(&source.white_balance);
    target.flash.clone_from(&source.flash);
    target.exposure_program.clone_from(&source.exposure_program);
    target.metering_mode.clone_from(&source.metering_mode);
    if target.file_width == 0 || target.file_height == 0 {
        (target.file_width, target.file_height) = (source.file_width, source.file_height);
    }
    (target.sensor_width, target.sensor_height) = (source.sensor_width, source.sensor_height);
}

fn validate_cached_folder_metadata(
    listed: &Mutex<cache::Listed>, path: &Path, rows: &[(String, String, String, String)],
) -> Option<Vec<Value>> {
    let versions = listed.lock().ok()?.versions(path)?;
    if rows.len() != versions.len() { return None; }
    let mut result = Vec::new();
    for version in versions {
        let key = if version == 0 { String::new() } else { format!("version:{version}") };
        let (_, original, edited, metadata) = rows.iter().find(|(k,_,_,_)| *k == key)?;
        match cache::listed_metadata_fingerprints(listed, path, version) {
            Some(stamps) if stamps.0 != *original || stamps.1 != *edited => return None,
            Some(_) => {}
            // a stat that did not answer in time: shown as cached, and
            // found changed (if it is) when the folder is next opened
            None if cache::metadata_unreached(listed, path, version) => {}
            None => return None,
        }
        // Reject malformed disposable rows rather than breaking folder replies.
        let parsed = LibraryImage::from_cached_json(metadata).ok()?;
        if parsed.path != path.to_str()? || i64::from(parsed.version) != version { return None; }
        let image: Value = serde_json::from_str(metadata).ok()?;
        result.push(image);
    }
    Some(result)
}

fn cached_folder_metadata_batch(
    index: Option<&crate::catalog_index::CatalogIndex>, listed: &Mutex<cache::Listed>, paths: &[PathBuf],
) -> Vec<Option<Vec<Value>>> {
    let Some(index) = index else { return vec![None; paths.len()]; };
    let mut lookup_indices = Vec::new();
    let mut lookup_strs = Vec::new();
    for (i, path) in paths.iter().enumerate() {
        if !video_candidate(path) {
            if let Some(s) = path.to_str() {
                lookup_indices.push(i);
                lookup_strs.push(s);
            }
        }
    }
    let Ok(rows_batch) = index.path_metadata_batch(&lookup_strs) else {
        return vec![None; paths.len()];
    };
    let mut out = vec![None; paths.len()];
    for (idx, rows) in lookup_indices.into_iter().zip(rows_batch) {
        out[idx] = validate_cached_folder_metadata(listed, &paths[idx], &rows);
    }
    out
}

// A complete, validated group only: one unknown/new/deleted sidecar forces
// ordinary engine import, including all current virtual copies. No engine IDs
// or negative (unsupported-file) results are persisted here.
#[cfg(test)]
fn cached_folder_metadata(
    index: Option<&crate::catalog_index::CatalogIndex>, listed: &Mutex<cache::Listed>, path: &Path,
) -> Option<Vec<Value>> {
    let index = index?;
    let rows = index.path_metadata(path.to_str()?).ok()?;
    validate_cached_folder_metadata(listed, path, &rows)
}

// A partial UI reply must never replace metadata on disk. The field list also
// quarantines a reply if a newer engine omits the boolean; an older boolean
// without the list remains incomplete rather than becoming authoritative.
pub(crate) fn complete_metadata(image: &Value) -> bool {
    if image.get("metadata_incomplete").and_then(Value::as_bool) == Some(true) {
        return false;
    }
    match image.get("metadata_incomplete_fields") {
        None | Some(Value::Null) => true,
        Some(Value::Array(fields)) => fields.is_empty(),
        Some(_) => false,
    }
}

// Register folder photos and keep complete EXIF/library metadata in the
// disposable local index. Incomplete replies contribute only their real
// fingerprints. The engine's imgid is deliberately omitted: it exists only for
// this process and must never become the persistent search identity.
pub(crate) fn index_imported_metadata(
    index: Option<&crate::catalog_index::CatalogIndex>,
    listed: &std::sync::Mutex<cache::Listed>,
    images: &[Value],
) {
    let Some(index) = index else { return };
    // Gather every input first (fingerprints, serialization), then write the
    // whole batch in one transaction so the cache lock and one WAL sync cover
    // the batch, not each photo.
    struct Row { path: String, key: String, original: String, edited: String,
        ns: Option<i64>, raw: Option<String>, offset: Option<i32>, json: Option<String> }
    let mut rows = Vec::new();
    for image in images {
        let complete = complete_metadata(image);
        let Some(path) = image.get("path").and_then(Value::as_str) else { continue };
        let version = image.get("version").and_then(Value::as_i64).unwrap_or(0);
        let Some((original, edited)) =
            cache::listed_metadata_fingerprints(listed, Path::new(path), version)
        else { continue };
        // Register incomplete photos for CLIP, but never publish their partial
        // JSON or capture values. A later complete reply can fill the row.
        let (ns, raw, offset) = if complete { precise_capture(image) } else { (None, None, None) };
        let key = if version == 0 { String::new() } else { format!("version:{version}") };
        let json = if complete {
            let mut metadata = image.clone();
            if let Some(fields) = metadata.as_object_mut() { fields.remove("imgid"); }
            match serde_json::to_string(&metadata) {
                Ok(json) => Some(json),
                Err(e) => { eprintln!("search metadata serialization: {e}"); None }
            }
        } else {
            None
        };
        rows.push(Row { path: path.into(), key, original, edited, ns, raw, offset, json });
    }
    let items: Vec<_> = rows.iter().map(|r| crate::catalog_index::BatchItem {
        path: &r.path, copy_key: &r.key, original: &r.original, edited: &r.edited,
        capture_time_ns: r.ns, capture_time_raw: r.raw.as_deref(),
        timezone_offset_seconds: r.offset, metadata: r.json.as_deref(),
    }).collect();
    if let Err(e) = index.upsert_metadata_batch(&items) {
        eprintln!("search metadata cache: {e}");
    }
}

fn mutation_metadata_snapshot(
    index: &crate::catalog_index::CatalogIndex,
    path: &str,
    copy_key: &str,
) -> Result<Option<crate::catalog_index::PendingAnalysis>, String> {
    let Some(variant) = index.variant(path, copy_key)? else { return Ok(None) };
    let Some(asset) = index.asset(variant.asset_id)? else { return Ok(None) };
    if asset.path != path { return Ok(None) }
    Ok(Some(crate::catalog_index::PendingAnalysis {
        variant_id: variant.id,
        asset_id: asset.id,
        path: asset.path,
        copy_key: variant.copy_key,
        original: asset.original_fingerprint,
        edited: variant.edited_fingerprint,
        needs_metadata: true,
        needs_edited: false,
    }))
}

fn metadata_refresh_key(row: &crate::catalog_index::PendingAnalysis) -> String {
    // after_success assigns a fresh random edited fingerprint on each
    // invalidation; save/open refreshes for the same photo therefore don't
    // deduplicate one another across invalidation generations.
    format!("search-metadata:{}:{}", row.variant_id, row.edited)
}

struct PreparedMetadata {
    edited: String,
    metadata: Option<String>,
    capture: (Option<i64>, Option<String>, Option<i32>),
}

// File stats and serialization can block on a NAS; prepare them before taking
// Job::commit's queue lock. The publication step below is only the CAS query.
fn prepare_mutation_metadata(
    row: &crate::catalog_index::PendingAnalysis,
    image: &Value,
) -> Result<Option<PreparedMetadata>, String> {
    let Some(path) = image.get("path").and_then(Value::as_str) else { return Ok(None) };
    let Some(version) = image.get("version").and_then(Value::as_i64) else { return Ok(None) };
    if version < 0 { return Ok(None) }
    let copy_key = if version == 0 { String::new() } else { format!("version:{version}") };
    if path != row.path || copy_key != row.copy_key { return Ok(None) }
    let Some((original, edited)) = cache::listed_metadata_fingerprints(
        &Mutex::new(cache::Listed::default()), Path::new(path), version,
    ) else { return Ok(None) };
    if original != row.original { return Ok(None) }
    if !complete_metadata(image) {
        // Restore the real fingerprint so CLIP can run, but publish none of
        // the incomplete reply's JSON or capture values.
        return Ok(Some(PreparedMetadata { edited, metadata: None, capture: (None, None, None) }));
    }
    let capture = precise_capture(image);
    let mut stored = image.clone();
    if let Some(fields) = stored.as_object_mut() { fields.remove("imgid"); }
    let metadata = serde_json::to_string(&stored).map_err(|e| e.to_string())?;
    Ok(Some(PreparedMetadata { edited, metadata: Some(metadata), capture }))
}

fn publish_mutation_metadata(
    index: &crate::catalog_index::CatalogIndex,
    row: &crate::catalog_index::PendingAnalysis,
    prepared: PreparedMetadata,
) -> Result<bool, String> {
    if let Some(metadata) = prepared.metadata {
        index.finish_analysis_metadata(
            row,
            &prepared.edited,
            &metadata,
            (prepared.capture.0, prepared.capture.1.as_deref(), prepared.capture.2),
        )
    } else {
        index.finish_incomplete_metadata(row, &prepared.edited)
    }
}

fn cache_mutation_metadata(
    index: &crate::catalog_index::CatalogIndex,
    row: &crate::catalog_index::PendingAnalysis,
    image: &Value,
) -> Result<bool, String> {
    let Some(prepared) = prepare_mutation_metadata(row, image)? else { return Ok(false) };
    publish_mutation_metadata(index, row, prepared)
}

// A successful metadata edit invalidates the cached JSON in the engine link.
// Re-read the engine's authoritative metadata and repopulate the disposable
// search index without making a successful edit depend on cache availability.
pub(crate) async fn refresh_search_metadata(state: &AppState, imgid: i64) {
    let Some(index) = state.catalog_index.clone() else { return };
    let Some(photo) = state.tagged.known_photo(imgid) else { return };
    let copy_key = if photo.version == 0 { String::new() } else { format!("version:{}", photo.version) };
    let row = match mutation_metadata_snapshot(&index, &photo.path, &copy_key) {
        Ok(Some(row)) => row,
        Ok(None) => return,
        Err(error) => {
            eprintln!("search metadata refresh for {imgid}: {error}");
            return;
        }
    };
    let reply = match state.request("search_metadata_refresh", json!({ "cmd": "meta", "imgid": imgid }),
    ) {
        Ok(reply) => reply,
        Err(error) => {
            eprintln!("search metadata refresh for {imgid}: {error}");
            return;
        }
    };
    let Some(image) = reply.get("image").cloned() else { return };
    match tauri::async_runtime::spawn_blocking(move || cache_mutation_metadata(&index, &row, &image)).await {
        Ok(Ok(_)) => {}
        Ok(Err(error)) => eprintln!("search metadata refresh for {imgid}: {error}"),
        Err(error) => eprintln!("search metadata refresh for {imgid}: {error}"),
    }
}

// Lifecycle refreshes run on the bounded shared queue so opening the next
// photo never waits on metadata I/O for the one just left.
pub(crate) fn queue_search_metadata_refresh(state: &AppState, photo: crate::library_ids::Photo) {
    let Some(index) = state.catalog_index.clone() else { return };
    let copy_key = if photo.version == 0 { String::new() } else { format!("version:{}", photo.version) };
    let row = match mutation_metadata_snapshot(&index, &photo.path, &copy_key) {
        Ok(Some(row)) => row,
        Ok(None) => return,
        Err(error) => {
            eprintln!("search metadata refresh for {}: {error}", photo.path);
            return;
        }
    };
    let key = metadata_refresh_key(&row);
    let tagged = state.tagged.clone();
    let path = photo.path.clone();
    let version = photo.version;
    if !state.analysis_queue.submit(key, move |job| {
        if job.cancelled() { return }
        let handle = tagged.cached_photo(&path, version);
        let reply = match tagged.request(tagged.tag(), json!({ "cmd": "meta", "imgid": handle, "background": true })) {
            Ok(reply) => reply,
            Err(error) => {
                eprintln!("search metadata refresh for {}: {error}", path);
                return;
            }
        };
        let Some(image) = reply.get("image").cloned() else { return };
        let prepared = match prepare_mutation_metadata(&row, &image) {
            Ok(Some(prepared)) => prepared,
            Ok(None) => return,
            Err(error) => {
                eprintln!("search metadata refresh for {}: {error}", path);
                return;
            }
        };
        if let Some(result) = job.commit(|| publish_mutation_metadata(&index, &row, prepared)) {
            match result {
                Ok(_) => {}
                Err(error) => eprintln!("search metadata refresh for {}: {error}", path),
            }
        }
    }) {
        eprintln!("search metadata refresh for {}: analysis queue is full or stopping", photo.path);
    }
}

// Preserve camera fractional digits and only assign an instant when its UTC
// offset is known. A changed sidecar capture date takes precedence over EXIF.
pub(crate) fn precise_capture(image: &Value) -> (Option<i64>, Option<String>, Option<i32>) {
    let exif = &image["exif"];
    let datetime = exif["datetime"].as_str().unwrap_or("");
    let source = exif["capture_time_raw"].as_str().unwrap_or("");
    let source_matches = datetime.len() >= 19 && source.get(..19) == datetime.get(..19);
    let raw = if source_matches { source } else { datetime };
    if raw.is_empty() { return (None,None,None); }
    let zone = if source_matches { exif["capture_offset"].as_str().unwrap_or("") } else { "" };
    let offset = (|| {
        let b = zone.as_bytes();
        if b.len()!=6 || !matches!(b[0], b'+'|b'-') || b[3]!=b':'
            || ![b[1],b[2],b[4],b[5]].iter().all(u8::is_ascii_digit) { return None; }
        let hours=i32::from(b[1]-b'0')*10+i32::from(b[2]-b'0');
        let minutes=i32::from(b[4]-b'0')*10+i32::from(b[5]-b'0');
        if hours>23 || minutes>59 { return None; }
        Some((hours*3600+minutes*60)*if b[0]==b'-' {-1} else {1})
    })();
    let instant = chrono::NaiveDateTime::parse_from_str(raw,"%Y:%m:%d %H:%M:%S%.f").ok()
        .zip(offset.and_then(chrono::FixedOffset::east_opt))
        .and_then(|(dt,zone)|dt.and_local_timezone(zone).single())
        .and_then(|dt|dt.timestamp_nanos_opt());
    (instant,Some(raw.to_owned()),offset)
}

// the folder's images as its last whole read found them, for open_folder()
// to show before it reads again: one file per folder (and recursive and
// skip, which change what it holds) in the runtime folder
fn snapshot_path(runtime: &Path, dir: &str, recursive: bool, skip: &[String]) -> PathBuf {
    use sha2::{Digest, Sha256};
    let mut skip = skip.to_vec();
    skip.sort();
    let mut h = Sha256::new();
    h.update(format!("{dir}\0{recursive}\0{}", skip.join("\0")));
    let name: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    runtime.join("folders").join(format!("{name}.json"))
}

fn read_snapshot(path: &Path) -> Option<Value> {
    let list: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    list.is_array().then_some(list)
}

fn answered_listing(local_listing: bool, unanswered: &[Value]) -> bool {
    local_listing && unanswered.is_empty()
}

// without imgids, which are the engine's for this session only. Incomplete
// flags stay, so the fallback never makes partial metadata authoritative.
// Written beside and renamed, so a read never finds half a file
fn write_snapshot(path: &Path, images: &[Value]) {
    let list: Vec<Value> = images.iter().map(|i| {
        let mut i = i.clone();
        if let Some(o) = i.as_object_mut() {
            o.remove("imgid");
        }
        i
    }).collect();
    let Ok(bytes) = serde_json::to_vec(&list) else { return };
    let Some(dir) = path.parent() else { return };
    let part = path.with_extension("part");
    if std::fs::create_dir_all(dir).is_ok() && std::fs::write(&part, bytes).is_ok()
        && std::fs::rename(&part, path).is_err() {
        let _ = std::fs::remove_file(&part);
    }
}

// a batch's files to begin with, and the fewest and most: sized to take
// about IMPORT_TARGET, so the folder fills in steady steps
const IMPORT_BATCH: (usize, usize, usize) = (8, 1, 64);

const IMPORT_TARGET: Duration = Duration::from_millis(150);

// one folder-progress event. its rows go as JSON in a string: an event reaches
// the page as script, and a large folder's rows written out in it held the
// page for seconds, where JSON.parse reads them in a fraction of one
// (library.ts, openFolder)
fn emit_progress(app: &AppHandle, progress: &Value) {
    let _ = app.emit("folder-progress", progress.to_string());
}

// a folder's batches, reported as a folder-progress event at most every
// PROGRESS_EVERY: each event redraws the filmstrip, a cell for every file
// in the folder, and a network share's batch is a file or two, so an
// event per batch kept the window too busy to edit in. the first batch
// goes at once, for the folder's first photos, and the last for the rest
const PROGRESS_EVERY: Duration = Duration::from_secs(1);

#[derive(Default)]
struct Progress {
    sent: Option<Instant>,
    held: Vec<Value>,
}

impl Progress {
    // a batch's images; those held since the last event, with these, when
    // it is time for the next
    fn add(&mut self, got: Vec<Value>, now: Instant, last: bool) -> Option<Vec<Value>> {
        self.held.extend(got);
        if !last && self.sent.is_some_and(|t| now.duration_since(t) < PROGRESS_EVERY) {
            return None;
        }
        self.sent = Some(now);
        Some(std::mem::take(&mut self.held))
    }
}

pub(crate) fn library_candidate(path: &Path) -> bool {
    video_candidate(path) || photo_candidate(path)
}

// Include unfinished files in the initial listing so enabling intake does not
// adopt captures that were already in the folder.
#[tauri::command]
#[specta::specta]
pub(crate) async fn capture_candidates(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = Path::new(&path);
        if !dir.is_absolute() || !volumes::answering(dir) {
            return Err("capture_candidates: capture folder is not answering".into());
        }
        let mut paths = Vec::new();
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("orf"))
                && !entry.file_name().to_string_lossy().starts_with('.')
                && entry.file_type().map_err(|e| e.to_string())?.is_file()
            {
                if let Ok(path) = path.into_os_string().into_string() {
                    paths.push(path);
                }
            }
        }
        paths.sort_unstable();
        Ok(paths)
    })
    .await
    .map_err(|e| e.to_string())?
}

// Register a completed capture at its final path. The caller owns completion
// detection. A jobless import leaves concurrent folder reads in place.
#[tauri::command]
#[specta::specta]
pub(crate) async fn register_capture(
    state: State<'_, AppState>,
    path: String,
    check_orf: Option<bool>,
) -> Result<FolderReply, String> {
    let engine = state.tagged.clone();
    let index = state.catalog_index.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let file = Path::new(&path);
        if !file.is_absolute() || !photo_candidate(file)
            || file.file_name().is_some_and(|name| name.to_string_lossy().starts_with('.'))
        {
            return Err("register_capture: expected an absolute photo path".into());
        }
        if !volumes::answering(file) {
            return Err("register_capture: capture volume is not answering".into());
        }
        if check_orf.unwrap_or(false) {
            let ready = match crate::capture_file::ready(file) {
                Ok(ready) => ready,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
                Err(e) => return Err(e.to_string()),
            };
            if !ready {
                return Ok(FolderReply { images: Vec::new(), unanswered: Vec::new(), skipped: Vec::new() });
            }
        }
        let reply = engine.request_until(
            engine.tag(),
            json!({ "cmd": "import", "files": [path] }),
            Duration::from_secs(30),
            || false,
        )?;
        let metadata = reply.get("images").and_then(Value::as_array).cloned();
        let reply: FolderReply = serde_json::from_value(reply)
            .map_err(|e| format!("register_capture: unexpected import reply: {e}"))?;
        if reply.images.is_empty() || !reply.unanswered.is_empty() {
            return Err("register_capture: no capture was imported".into());
        }
        if let (Some(index), Some(metadata)) = (index, metadata) {
            tauri::async_runtime::spawn_blocking(move || {
                index_imported_metadata(Some(&index), &Mutex::new(cache::Listed::default()), &metadata);
            });
        }
        Ok(reply)
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn identify_library_image(engine: &crate::engine::Tagged, image: &mut LibraryImage) {
    if image.media_kind == Some(MediaKind::Video) || video_candidate(Path::new(&image.path)) {
        image.media_kind = Some(MediaKind::Video);
        image.imgid = crate::video::mounted_id(&image.path);
    } else {
        image.imgid = engine.cached_photo(&image.path, i64::from(image.version));
    }
}

pub(crate) fn apply_video_metadata(runtime: &Path, image: &mut LibraryImage) {
    if image.media_kind != Some(MediaKind::Video) {
        return;
    }
    crate::video::mounted_id(&image.path);
    let marks = crate::video::mounted_metadata(runtime, Path::new(&image.path),
        crate::video::VideoMetadata {
            rating: image.rating, rejected: image.rejected, labels: image.labels,
            keywords: image.keywords.clone(),
        });
    image.rating = marks.rating;
    image.rejected = marks.rejected;
    image.labels = marks.labels;
    image.keywords = marks.keywords;
}

fn video_override(marks: &crate::video::VideoMetadata) -> crate::mirror_overrides::FieldOverride {
    crate::mirror_overrides::FieldOverride {
        rating: Some(marks.rating), rejected: Some(marks.rejected), labels: Some(marks.labels),
        keywords: Some(marks.keywords.clone()), ..Default::default()
    }
}

pub(crate) fn with_video_mirror_overrides(
    runtime: &Path,
    config: &crate::morf_photo::Config,
    mut overrides: crate::mirror_overrides::Overrides,
) -> crate::mirror_overrides::Overrides {
    for (path, marks) in crate::video::mounted_fallbacks(runtime) {
        if let Ok(server) = config.server_folder(&path) {
            overrides.note_fields(&server, 0, video_override(&marks), Instant::now());
        }
    }
    overrides
}

pub(crate) fn refresh_video_search_metadata(app: &AppHandle, path: &Path, marks: &crate::video::VideoMetadata) {
    let state = app.state::<AppState>();
    let config = crate::morf_photo::load(&state.runtime);
    state.mirror.fields_changed(&config, path, 0, video_override(marks));
    if !volumes::answering(path) { return; }
    let Some(mut row) = video_row(&state.runtime, path) else { return };
    row["rating"] = json!(marks.rating);
    row["rejected"] = json!(marks.rejected);
    row["labels"] = json!(marks.labels);
    row["keywords"] = json!(marks.keywords);
    index_imported_metadata(state.catalog_index.as_deref(), &Mutex::new(cache::Listed::default()), &[row]);
}

// Collect only library metadata. The decoder opens the original on demand.
pub(crate) fn video_row(runtime: &Path, path: &Path) -> Option<Value> {
    let filename = path.file_name()?.to_str()?;
    let path_text = path.to_str()?;
    let stat = volumes::answering(path).then(|| std::fs::metadata(path).ok()).flatten();
    let file_datetime = stat.as_ref().and_then(|m| m.modified().ok()).map(|modified| chrono::DateTime::<chrono::Local>::from(modified).format("%Y:%m:%d %H:%M:%S").to_string())
        .unwrap_or_default();
    let marks = crate::video::mounted_metadata(runtime, path, crate::video::VideoMetadata::default());
    Some(json!({
        "imgid": 0, "media_kind": "video", "path": path_text, "filename": filename,
        "video_fingerprint": stat.as_ref().map(cache::stamp),
        "rating": marks.rating, "rejected": marks.rejected, "labels": marks.labels, "keywords": marks.keywords,
        "edited": false, "width": 0, "height": 0, "location": null, "version": 0, "copy": false,
        "exif": { "maker": "", "model": "", "lens": "", "exposure": 0, "aperture": 0, "iso": 0,
            "focal_length": 0, "exposure_bias": 0, "focus_distance": 0, "datetime": "",
            "file_datetime": file_datetime }
    }))
}

// Candidate formats from darktable/data/supported_extensions.cmake and the
// optional readers in darktable/src/CMakeLists.txt. Keep the optional formats
// here too: the engine still decides whether this build can decode a photo.
// Checking the name needs no file reads or extra network round trips.
pub(crate) fn photo_candidate(path: &Path) -> bool {
    const RAW: &[&str] = &[
        "3fr", "ari", "arw", "bay", "bmq", "cap", "cine", "cr2", "cr3", "crw", "cs1", "dc2",
        "dcr", "dng", "erf", "fff", "gpr", "ia", "iiq", "k25", "kc2", "kdc", "mdc", "mef",
        "mos", "mrw", "nef", "nrw", "orf", "ori", "pef", "pxn", "qtk", "raf", "raw", "rdc",
        "rw2", "rwl", "sr2", "srf", "srw", "sti", "x3f",
    ];
    raster_candidate(path) || path.extension().and_then(|e| e.to_str())
        .is_some_and(|e| RAW.iter().any(|known| e.eq_ignore_ascii_case(known)))
}

pub(crate) fn raster_candidate(path: &Path) -> bool {
    const RASTER: &[&str] = &[
        "hdr", "jfif", "jpeg", "jpg", "pbm", "pfm", "pgm", "png", "pnm", "ppm", "qoi",
        "tif", "tiff", "exr", "jxl", "webp", "avif", "heif", "heic", "hif", "hej2", "avci",
        "j2c", "j2k", "jp2", "jpc", "jpf", "jpx", "bmp", "cin", "dcm", "dpx", "fit", "fits",
        "fts", "gif", "jng", "miff", "mng", "pam",
    ];
    path.extension().and_then(|e| e.to_str())
        .is_some_and(|e| RASTER.iter().any(|known| e.eq_ignore_ascii_case(known)))
}

// the files of `dir` by name, then with `recursive` each subfolder's in
// turn, as darktable's own folder import orders them. dot files, non-photos
// and packages are left out, and so are the subfolders in `skip`
// each file's stamp, sidecars' too, goes in `listed`, so its thumbnail is
// checked without asking the disk again (cache::listed_thumb_name)
// a link to a folder is followed, but no folder is listed twice, so a link
// to a folder above it ends there
fn folder_files(dir: &Path, recursive: bool, skip: &HashSet<PathBuf>, out: &mut Vec<PathBuf>,
                listed: &mut cache::Listed) {
    let real = if recursive { std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf()) } else { dir.to_path_buf() };
    let mut seen = Seen { trees: vec![real.clone()], folders: HashSet::new() };
    walk_folder(dir, real, recursive, skip, out, listed, &mut seen);
}

// the folders a read has gone through, by their real paths
struct Seen {
    // the folder read, and each folder a link led to
    trees: Vec<PathBuf>,
    folders: HashSet<PathBuf>,
}

impl Seen {
    // where a link leads, when its photos are not listed under their own
    // folder: a hidden folder in a tree is not
    fn follow(&mut self, link: &Path) -> Option<PathBuf> {
        let real = std::fs::canonicalize(link).ok()?;
        let listed = self.trees.iter().any(|tree| real.strip_prefix(tree).is_ok_and(|rel| {
            !rel.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
        }));
        if listed || self.folders.contains(&real) {
            return None;
        }
        self.trees.push(real.clone());
        Some(real)
    }
}

fn walk_folder(dir: &Path, real: PathBuf, recursive: bool, skip: &HashSet<PathBuf>, out: &mut Vec<PathBuf>,
               listed: &mut cache::Listed, seen: &mut Seen) {
    if !seen.folders.insert(real.clone()) {
        return;
    }
    let (mut files, mut dirs, mut stamps) = (Vec::new(), Vec::new(), Vec::new());
    let Some(entries) = listing::list_within(dir, LIST_WAIT) else {
        listed.stalled.push(dir.to_path_buf());
        return;
    };
    // A crash may have left only the exact hidden Apply reservation/temp
    // names. Sweep those older than one hour from this already-bounded
    // listing before the visible folder is assembled; never guess at visible
    // derivative names or touch regular export temps.
    crate::export_cmds::lama_remove_sweep_listing(dir, &entries);
    for e in entries {
        // The engine protocol needs a UTF-8 identity. A lossy conversion
        // could target a different file containing a literal replacement character.
        let Some(name) = e.name.to_str() else {
            eprintln!("unrepresentable photo path: {:?}", dir.join(&e.name));
            continue;
        };
        let name = name.to_lowercase();
        if name.starts_with('.') {
            continue;
        }
        let p = dir.join(&e.name);
        // from the listing itself, where p.is_dir() would ask the disk of
        // every file, a round trip each on a network share; a link is
        // followed, as is_dir() did
        let is_dir = match e.kind {
            listing::Kind::Dir => true,
            listing::Kind::File => false,
            listing::Kind::Other => p.is_dir(),
        };
        if is_dir {
            if recursive && !skip.contains(&p) && !is_package(&p) {
                dirs.push((name, p, real.join(&e.name), matches!(e.kind, listing::Kind::Other)));
            }
            continue;
        }
        stamps.push((p.clone(), e.stamp));
        if library_candidate(&p) {
            files.push((name, p));
        }
    }
    listed.add(dir, stamps);
    files.sort();
    dirs.sort();
    out.extend(files.into_iter().map(|(_, p)| p));
    for (_, d, real, link) in dirs {
        let Some(real) = (if link { seen.follow(&d) } else { Some(real) }) else { continue };
        walk_folder(&d, real, true, skip, out, listed, seen);
    }
}

// a folder macOS shows as a file (Photos Library, a Lightroom catalog's
// .lrlibrary, an app): not one to browse or import from
#[cfg(target_os = "macos")]
pub(crate) fn is_package(path: &Path) -> bool {
    let p = objc2_foundation::NSString::from_str(&path.to_string_lossy());
    objc2_app_kit::NSWorkspace::sharedWorkspace().isFilePackageAtPath(&p)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn is_package(_path: &Path) -> bool {
    false
}

// whether a file or folder is still there, as one moved or deleted outside
// the app is not
// a folder on a drive that is not answering counts as there, so it is not
// taken for one moved or deleted
#[tauri::command]
#[specta::specta]
pub(crate) async fn path_exists(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || !volumes::answering(Path::new(&path)) || Path::new(&path).exists())
        .await
        .unwrap_or(true)
}

// a path dropped on the window: "dir", "file", or none when it is gone
#[tauri::command]
#[specta::specta]
pub(crate) async fn path_kind(path: String) -> Option<&'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::volumes::answering(std::path::Path::new(&path)) {
            return None;
        }
        let p = std::fs::canonicalize(&path).ok()?;
        if p.is_dir() { Some("dir") } else if p.is_file() { Some("file") } else { None }
    }).await.ok().flatten()
}

// starts a system drag of the original files out of the window, to drop into
// another application. a sync command on purpose: GTK (Linux) and AppKit
// (macOS) must start a drag on the main thread, which is the event loop that
// runs it. it only hands the paths over (no file or database work, no lock),
// so it returns at once; the drag itself runs on after it returns. Windows'
// shell looks at the files as it takes them, so the page first asks whether
// their folders answer (photoDrag.ts, startDragOut). "drag-out-done"
// is emitted when the drop happens or the drag is cancelled
#[tauri::command]
#[specta::specta]
pub(crate) fn drag_out(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    let files: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).filter(|p| p.is_absolute())
        .map(crate::cli_process::plain_path).collect();
    if files.is_empty() {
        return Err("no files to drag".into());
    }
    let app = window.app_handle().clone();
    // the drag's picture: a small icon, as the originals can be raw files the
    // toolkit cannot draw
    let image = drag::Image::Raw(include_bytes!("../icons/64x64.png").to_vec());
    let done = move |_: drag::DragResult, _: drag::CursorPosition| {
        let _ = app.emit("drag-out-done", ());
    };
    #[cfg(target_os = "linux")]
    let target = window.gtk_window().map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "linux"))]
    let target = &window;
    drag::start_drag(
        #[cfg(target_os = "linux")]
        &target,
        #[cfg(not(target_os = "linux"))]
        target,
        drag::DragItem::Files(files),
        image,
        done,
        drag::Options::default(),
    ).map_err(|e| e.to_string())
}

// a photo trash_files was asked for and has checked
struct Checked {
    id: i64,
    path: String,
    copy: bool,
    version: i64,
    filename: String,
}

// what trash_files removes: files to trash, originals gone and to forget,
// virtual copies removed, and files left alone
#[derive(Default)]
struct TrashPlan {
    items: Vec<PathBuf>,
    gone: Vec<String>,
    forget: Vec<i64>,
    copies: Vec<crate::library_ids::Photo>,
    kept: Vec<KeptFile>,
}

// the versions of the file, but `id`, that are not rejected. `import` lists
// them all, those whose sidecar it has not read yet included
fn versions_kept(engine: &dyn Fn(Value) -> Result<Value, String>, id: i64, path: &str) -> Result<Vec<i64>, String> {
    let reply = engine(json!({ "cmd": "import", "files": [path] }))?;
    let versions = reply["images"].as_array().map(Vec::as_slice).unwrap_or_default();
    if !versions.iter().any(|v| v["imgid"].as_i64() == Some(id)) {
        return Err(format!("the virtual copies of {path} could not be checked; nothing was deleted"));
    }
    Ok(versions.iter()
        .filter(|v| v["imgid"].as_i64() != Some(id) && v["rejected"].as_bool() != Some(true))
        .map(|v| v["version"].as_i64().unwrap_or(0))
        .collect())
}

// a virtual copy takes only its own sidecars, leaving the file to the other
// versions. an original takes the file and every version's sidecars, and so
// stays, with all of them, while any other version is not rejected. this
// removes the copies from the engine's library
fn plan_trash(engine: &dyn Fn(Value) -> Result<Value, String>, checked: Vec<Checked>) -> Result<TrashPlan, String> {
    let mut plan = TrashPlan::default();
    // every original is checked before any copy is removed
    let mut deleting = Vec::new();
    for photo in checked {
        if !photo.copy {
            let versions = versions_kept(engine, photo.id, &photo.path)?;
            if !versions.is_empty() {
                plan.kept.push(KeptFile { filename: photo.filename, versions });
                continue;
            }
        }
        deleting.push(photo);
    }
    for Checked { id, path, copy, version, .. } in deleting {
        let cmd = if copy { "remove_copy" } else { "sidecars" };
        let reply = engine(json!({ "cmd": cmd, "imgid": id }))?;
        if copy {
            plan.copies.push(crate::library_ids::Photo { path, version });
        } else {
            plan.items.push(PathBuf::from(&path));
            plan.gone.push(path);
            plan.forget.push(id);
        }
        plan.items.extend(reply["files"].as_array().into_iter().flatten().filter_map(|f| f.as_str()).map(PathBuf::from));
    }
    Ok(plan)
}

// rejected photos to the system's Trash. the engine, not the client, says
// whether each is rejected and where it is: if any is not rejected, nothing
// moves. the last enhancement confirmation allows one enhanced DNG into the
// local Trash. returns the trashed files' paths and the files kept for a
// virtual copy that is not rejected (plan_trash)
#[tauri::command]
#[specta::specta]
pub(crate) async fn trash_files(state: State<'_, AppState>, imgids: Vec<i64>, enhanced: Option<bool>) -> Result<TrashReply, String> {
    let enhanced = enhanced.unwrap_or(false);
    if enhanced && imgids.len() != 1 {
        return Err("enhance_recipe_changed".into());
    }
    let mut checked = Vec::new();
    for id in imgids {
        let reply = state.request("trash_files", json!({ "cmd": "meta", "imgid": id }))?;
        let image = &reply["image"];
        let path = image["path"].as_str().unwrap_or_default().to_string();
        let copy = image["copy"].as_bool() == Some(true);
        if enhanced {
            if path.is_empty() || copy {
                return Err("enhance_recipe_changed".into());
            }
            let recipe = crate::export_cmds::enhance_recipe(state.clone(), path.clone()).await?;
            if !recipe.is_some_and(|r| usize::from(r.denoise.is_some()) + r.removals.len() == 1) {
                return Err("enhance_recipe_changed".into());
            }
        } else if image["rejected"].as_bool() != Some(true) || path.is_empty() {
            let name = image["filename"].as_str().unwrap_or("a photo");
            return Err(format!("{name} is not rejected; nothing was deleted"));
        }
        let version = image["version"].as_i64().unwrap_or(0);
        let filename = image["filename"].as_str().unwrap_or_default().to_string();
        checked.push(Checked { id, path, copy, version, filename });
    }
    let TrashPlan { items, gone, forget, copies, kept } = plan_trash(&|req| state.request("trash_files", req), checked)?;
    trash_existing_with_mode(items, enhanced).await?;
    // the local copy of the catalog shows them gone at once, not when the server re-indexes
    crate::mirror_notes::gone(&state, gone.clone());
    for photo in copies { crate::mirror_notes::copy_removed(&state, Some(photo)); }
    if let Some(index)=&state.catalog_index {
        for path in &gone { if let Err(e)=index.remove_path(path) { eprintln!("search cache trash: {e}"); } }
    }
    // only once the files are gone: a new file at the same path then
    // imports fresh, not as the deleted one, rejected
    for id in forget {
        state.request("trash_files", json!({ "cmd": "forget", "imgid": id }))?;
    }
    Ok(TrashReply { gone, kept })
}

// files on network shares, which have no Trash, and the rest
fn split_network(items: Vec<PathBuf>, on_network: impl Fn(&Path) -> bool) -> (Vec<PathBuf>, Vec<PathBuf>) {
    items.into_iter().partition(|p| on_network(p))
}

// the files that are still there, each once: an original and its own
// copy in one batch name the copy's sidecar twice. files on a network
// share have no Trash to go to, so they are deleted outright, and only
// once every share involved answers: a stuck share fails the batch
// before anything is removed
async fn trash_existing(items: Vec<PathBuf>) -> Result<(), String> {
    trash_existing_with_mode(items, false).await
}

async fn trash_existing_with_mode(mut items: Vec<PathBuf>, local_only: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        items.sort();
        items.dedup();
        let (mut network, mut local) = split_network(items, volumes::on_network);
        if local_only && !network.is_empty() {
            return Err("enhance_trash_unavailable".into());
        }
        let mut folders: Vec<&Path> = network.iter().filter_map(|p| p.parent()).collect();
        folders.dedup();
        for folder in folders {
            if !volumes::answering(folder) {
                return Err(format!("{} is on a network drive that is not answering; nothing was deleted", folder.display()));
            }
        }
        network.retain(|p| p.is_file());
        local.retain(|p| p.is_file());
        let mut failed = Vec::new();
        for file in &network {
            match std::fs::remove_file(file) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => failed.push(format!("{}: {e}", file.display())),
            }
        }
        if !local.is_empty() {
            #[allow(unused_mut)]
            let mut trash = trash::TrashContext::default();
            // the crate's default asks Finder over AppleScript, which needs the
            // Automation permission and fails without it; NSFileManager does not
            #[cfg(target_os = "macos")]
            {
                use trash::macos::{DeleteMethod, TrashContextExtMacos};
                trash.set_delete_method(DeleteMethod::NsFileManager);
            }
            if let Err(e) = trash.delete_all(&local) {
                failed.push(e.to_string());
            }
        }
        if failed.is_empty() { Ok(()) } else { Err(failed.join("; ")) }
    })
    .await
    .map_err(|e| e.to_string())?
}

// whether each path is on a network share, from the mount table alone: the
// share is never asked, so this does not wait on a stuck one
#[tauri::command]
#[specta::specta]
pub(crate) async fn on_network_share(paths: Vec<String>) -> Vec<bool> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| volumes::on_network(Path::new(p))).collect())
        .await
        .unwrap_or_default()
}

// a virtual copy of a photo: a new darktable version carrying its edit,
// rating, labels, metadata and keywords, with a sidecar of its own
#[tauri::command]
#[specta::specta]
pub(crate) async fn create_virtual_copy(state: State<'_, AppState>, imgid: i64) -> Result<LibraryImage, String> {
    let reply = state.request("create_virtual_copy", json!({ "cmd": "copy", "imgid": imgid }))?;
    if let Some(image)=reply.get("image") {
        index_imported_metadata(state.catalog_index.as_deref(), &Mutex::new(cache::Listed::default()), std::slice::from_ref(image));
    }
    let copy = serde_json::from_value::<CopyReply>(reply).map(|r| r.image).map_err(|e| format!("copy: unexpected reply: {e}"))?;
    let made = copy.clone();
    crate::mirror_notes::defer(&state, move |mirror, config| mirror.copy_created(config, &made));
    Ok(copy)
}

// out of the library, its sidecars to the Trash. the photo's file stays.
// once the engine has removed it, it is gone from the library whatever the
// Trash says, so that comes back as a warning rather than an error
#[tauri::command]
#[specta::specta]
pub(crate) async fn remove_virtual_copy(state: State<'_, AppState>, imgid: i64) -> Result<Option<String>, String> {
    let photo = state.tagged.known_photo(imgid);
    let reply = state.request("remove_virtual_copy", json!({ "cmd": "remove_copy", "imgid": imgid }))?;
    crate::mirror_notes::copy_removed(&state, photo);
    let reply: FilesReply = serde_json::from_value(reply).map_err(|e| format!("remove_copy: unexpected reply: {e}"))?;
    Ok(trash_existing(reply.files.into_iter().map(PathBuf::from).collect()).await.err())
}

// dot folders and packages are left out of the library panel's tree
fn subdirs(path: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(path) else { return Vec::new() };
    rd.flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| !is_package(p))
        .collect()
}

fn mapped_folder_scope(config: &crate::morf_photo::Config, dir: &Path, recursive: bool,
                       skip: &HashSet<PathBuf>) -> Option<PathBuf> {
    if config.covers(dir) { return Some(dir.to_path_buf()); }
    let root = config.mapped_root()?;
    (recursive && root.starts_with(dir) && visible_morf_path(&root, dir, skip)).then_some(root)
}

fn visible_morf_path(path: &Path, root: &Path, skip: &HashSet<PathBuf>) -> bool {
    path.strip_prefix(root).is_ok_and(|relative| {
        !skip.iter().any(|p| path.starts_with(p))
            && relative.components().all(|c| !c.as_os_str().to_string_lossy().starts_with('.'))
    })
}

fn subfolder(path: &Path, has_children: bool) -> SubFolder {
    SubFolder {
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        path: path.to_string_lossy().into_owned(),
        has_children,
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn list_subfolders(app: AppHandle, path: String) -> Vec<SubFolder> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = crate::morf_photo::load(&app.state::<AppState>().runtime);
        let path = Path::new(&path);
        let runtime = app.state::<AppState>().runtime.clone();
        let overrides = app.state::<AppState>().mirror.snapshot();
        // the server first; when it does not answer, the local copy of the
        // catalog; the file system only when neither knows the folder
        let indexed = |dir: &Path| -> Option<Vec<SubFolder>> {
            if !config.covers_local_copy(dir) { return None; }
            if config.covers(dir) {
                let started = std::time::Instant::now();
                match config.subfolders(dir) {
                    Ok(children) => return Some(children.into_iter()
                        .map(|(path, has_children)| subfolder(&path, has_children))
                        .collect()),
                    Err(reason) => eprintln!("morfPhoto folder tree request failed after {} ms: {reason}",
                        started.elapsed().as_millis()),
                }
            }
            crate::morf_mirror::subfolders(&runtime, &config, dir, &overrides).map(|children| children.into_iter()
                .map(|(path, has_children)| subfolder(&path, has_children))
                .collect())
        };
        let mut list = if let Some(list) = indexed(path) {
            list
        } else if volumes::answering(path) {
            subdirs(path).into_iter().map(|p| {
                let has_children = indexed(&p).map_or_else(|| !subdirs(&p).is_empty(),
                    |children| !children.is_empty());
                subfolder(&p, has_children)
            }).collect()
        } else {
            Vec::new()
        };
        list.sort_by_key(|f| f.name.to_lowercase());
        list
    })
    .await
    .unwrap_or_default()
}

// the folder tree's New Folder: one folder named `name` inside `parent`,
// never an existing one or one elsewhere, its path returned
#[tauri::command]
#[specta::specta]
pub(crate) async fn create_folder(parent: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let name = name.trim();
        if let Some(why) = folder_name_problem(name) {
            return Err(why);
        }
        let parent = Path::new(&parent);
        if !volumes::answering(parent) {
            return Err(format!("{} is not connected", parent.display()));
        }
        let dir = parent.join(name);
        match std::fs::create_dir(&dir) {
            Ok(()) => Ok(dir.to_string_lossy().into_owned()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(format!("\"{name}\" already exists there")),
            Err(e) => Err(format!("could not create \"{name}\": {e}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// a name that is one folder: not a path, not hidden from the tree, and
// within what every system takes
fn folder_name_problem(name: &str) -> Option<String> {
    if name.is_empty() {
        return Some("a folder needs a name".into());
    }
    if name == "." || name == ".." || name.contains(['/', '\\', '\0']) {
        return Some(format!("\"{name}\" is not a folder name"));
    }
    if name.starts_with('.') {
        return Some("a name starting with \".\" makes a hidden folder".into());
    }
    if cfg!(windows) && (name.contains(['<', '>', ':', '"', '|', '?', '*']) || name.ends_with(['.', ' '])) {
        return Some(format!("\"{name}\" is not a folder name on Windows"));
    }
    None
}

// the drive each library folder is on, for the folder tree's headings. off
// the main thread: a share whose server is gone can hold statfs a while
#[tauri::command]
#[specta::specta]
pub(crate) async fn folder_volumes(paths: Vec<String>) -> Vec<volumes::Volume> {
    tauri::async_runtime::spawn_blocking(move || paths.iter().map(|p| volumes::volume(p)).collect())
        .await
        .unwrap_or_default()
}

// Preferences' thumbnail threads: kept for the engine's next start and
// handed to the running engine at once
#[tauri::command]
#[specta::specta]
pub(crate) async fn thumb_threads(state: State<'_, AppState>, settings: State<'_, crate::settings::Settings>,
                                  threads: u32) -> Result<(), String> {
    if !(1..=crate::engine::THUMB_THREADS_MAX).contains(&threads) {
        return Err(format!("thumbnail threads must be 1 to {}", crate::engine::THUMB_THREADS_MAX));
    }
    settings.set(crate::settings::THUMB_THREADS, &threads.to_string())?;
    state.request("thumb_threads", json!({ "cmd": "thumb_threads", "threads": threads })).map(|_| ())
}

// which kind of culling preview a thumb asks for (see preview_cache_name); one
// argument, as a command takes at most ten
#[derive(Default, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct PreviewKinds {
    prefer_source: Option<bool>,
    camera_preview: Option<bool>,
    edited_preview: Option<bool>,
    // only into the disk cache: the reply is the size alone, no pixels (culling's read-ahead)
    cache_only: Option<bool>,
    // an edited photo the Accelerator serves: its thumbnail is uploaded there
    shared: Option<bool>,
}

// the lighttable thumbnail of an image: little-endian u32 width and height,
// then RGBA. given the photo's file, it is also kept in the thumbnail cache.
// the engine builds it on a thread of its own, beside any edit or render,
// so it does not take engine()
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn thumb(state: State<'_, AppState>, caches: State<'_, Caches>, imgid: i64, size: u32,
               path: Option<String>, version: Option<i64>, proof: Option<bool>,
               foreground: Option<bool>, preview: Option<PreviewKinds>, background: Option<bool>) -> Result<bindings::Frame, String> {
    // browsing: Smart search leaves network drives until it stops
    state.tagged.mark_active();
    make_thumb(&state, &caches, imgid, size, path, version, proof, foreground, preview, background).await
}

// the same for one nobody looks at, which is no browsing (edited_thumbs/fill.rs)
pub(crate) async fn idle_thumb(app: &tauri::AppHandle, path: &Path, version: i64) -> Result<(), String> {
    let (Some(state), Some(caches)) = (app.try_state::<AppState>(), app.try_state::<Caches>()) else { return Err("starting".into()) };
    let path = path.to_string_lossy().into_owned();
    let imgid = state.tagged.cached_photo(&path, version);
    let kinds = PreviewKinds { cache_only: Some(true), shared: Some(true), ..PreviewKinds::default() };
    make_thumb(&state, &caches, imgid, STANDARD_THUMB, Some(path), Some(version), None, None, Some(kinds), Some(true)).await.map(drop)
}

#[allow(clippy::too_many_arguments)]
async fn make_thumb(state: &AppState, caches: &Caches, imgid: i64, size: u32,
               path: Option<String>, version: Option<i64>, proof: Option<bool>,
               foreground: Option<bool>, preview: Option<PreviewKinds>, background: Option<bool>) -> Result<bindings::Frame, String> {
    let PreviewKinds { prefer_source, camera_preview, edited_preview, cache_only, shared } = preview.unwrap_or_default();
    let cache_only = cache_only.unwrap_or(false);
    // named before the render: a sidecar written during it makes the next
    // look a miss, never a stale hit. a proofed one is not the photo's
    // thumbnail, and is not kept
    let proof = proof.unwrap_or(false);
    let prefer_source = size > 0 && !proof && prefer_source.unwrap_or(false);
    let camera_preview = size > 0 && !proof && camera_preview.unwrap_or(false);
    let edited_preview = size > 0 && !proof && edited_preview.unwrap_or(false);
    let edited_thumbs = state.edited_thumbs.clone();
    let shared = shared.unwrap_or(false) && size > 0 && !proof && !prefer_source && !camera_preview && !edited_preview;
    let sharing = edited_thumbs.clone();
    // the photo's file, so the engine can refuse a stuck drive's at once
    let file = path.clone().or_else(|| state.tagged.known_photo(imgid).map(|p| p.path));
    // a drive the engine said is stuck is not asked, nor its file looked at
    if let Some(mount) = file.as_deref().and_then(|f| state.tagged.held(f)) {
        return Err(crate::engine::not_answering(&mount));
    }
    // nor, for one no one waits on, a slow drive's (engine.rs, Slow)
    if background == Some(true) && file.as_deref().is_some_and(|f| state.tagged.slow(f)) {
        return Err(crate::engine::busy(file.as_deref().unwrap_or_default()));
    }
    let thumbs = state.tagged.clone();
    let tag = thumbs.tag();
    // a file of its own, as several are built at once
    let storage = state._frame_output.clone();
    let out = storage.path(&format!("thumb-{tag}.rgba"));
    let listed = caches.listed.clone();
    let known = caches.thumbs.clone();
    let (name, standard, stale, embedded, shareable, width, height, pixels, source_jpeg) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        // the cache name stats the photo and its sidecar: here, off the async
        // runtime, as a stuck drive's stat would hold its worker
        let name = path.filter(|_| !proof).and_then(|p| cache::refresh_sizes(&listed, Path::new(&p), version.unwrap_or(0), [size, STANDARD_THUMB]).map(|n| (p, n)));
        let (name, standard) = name.map_or((None, None), |(p, [name, standard])| (Some((p, name)), Some(standard)));
        // a thumbnail was kept for the photo under another name: its file
        // (or sidecar) changed since, so the engine checks the file before
        // answering from the pixels it holds, which may be the old ones
        let recheck = name.as_ref().is_some_and(|(photo, n)| {
            known.read(&cache::known_name(Path::new(photo), version.unwrap_or(0), size)).is_some_and(|k| k != n.as_bytes())
        });
        drop(known);
        let name = name.map(|(photo, name)| {
            let analysis = ((camera_preview || prefer_source) && size == cache::ANALYSIS_PREVIEW_EDGE)
                .then(|| cache::analysis_camera_name(&name));
            (photo, preview_cache_name(name, prefer_source, camera_preview, edited_preview), analysis)
        });
        let mut req = json!({ "cmd": "thumb", "imgid": imgid, "size": size, "proof": proof, "foreground": foreground.unwrap_or(false), "prefer_source": prefer_source, "camera_preview": camera_preview, "out": out });
        if let Some(file) = file { req["path"] = json!(file); }
        if recheck { req["recheck"] = json!(true); }
        let shared = shared && name.as_ref().is_some_and(|(photo, ..)| sharing.shares(Path::new(photo)));
        if shared { req["shareable"] = json!(true); }
        // off screen or rendered ahead: its import waits behind the user's
        if background == Some(true) { req["background"] = json!(true); }
        let got = thumbs.request(tag, req)
            .and_then(|reply| Ok((name, reply, frame_output::FrameOutput::read(&out).map_err(|e| format!("thumb: {e}"))?)));
        storage.remove(&out);
        drop(storage);
        let (name, reply, mut pixels) = got?;
        // the photo's file changed but its old pixels were in use (open,
        // exporting), or were served unchecked: shown, not kept
        let stale = reply.get("stale").and_then(|v| v.as_bool()).unwrap_or(false);
        let embedded = reply.get("source").and_then(|v| v.as_str()) == Some("embedded");
        // None: not a thumbnail to share
        let shareable = shared.then(|| reply.get("shareable").and_then(|v| v.as_bool()).unwrap_or(false));
        // Native-resolution previews may come from the independent export pipe.
        // Decode off the async runtime and keep the original JPEG bytes for disk caching.
        let (width, height, source_jpeg) = if reply.get("encoding").and_then(|v| v.as_str()) == Some("jpeg") {
            let jpeg = std::mem::take(&mut pixels);
            let need_rgba = !cache_only || name.as_ref().is_some_and(|(_, _, a)| a.is_some() && embedded && !stale);
            if need_rgba {
                let image = image::load_from_memory(&jpeg).map_err(|e| format!("preview: {e}"))?.to_rgba8();
                let (w, h) = (image.width(), image.height());
                pixels = image.into_raw();
                (w, h, Some(jpeg))
            } else {
                let (w, h) = image::ImageReader::new(std::io::Cursor::new(&jpeg))
                    .with_guessed_format()
                    .map_err(|e| format!("preview: {e}"))?
                    .into_dimensions()
                    .map_err(|e| format!("preview: {e}"))?;
                (w, h, Some(jpeg))
            }
        } else {
            // the thumbnail cache leaves the fourth byte at 0, which a canvas takes
            // for fully transparent
            for a in pixels.iter_mut().skip(3).step_by(4) {
                *a = 255;
            }
            let ThumbReply { width, height } = serde_json::from_value(reply).map_err(|e| format!("thumb: unexpected reply: {e}"))?;
            (width, height, None)
        };
        Ok((name, standard, stale, embedded, shareable, width, height, pixels, source_jpeg))
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut out = Vec::with_capacity(8 + if cache_only { 0 } else { pixels.len() });
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    if !cache_only { out.extend_from_slice(&pixels); }
    // encoded and written after the reply, which need not wait for it
    if let Some((photo, name, analysis)) = name.filter(|_| !stale) {
        let thumbs = caches.thumbs.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let jpeg = match source_jpeg {
                Some(bytes) => Ok(bytes),
                None => cache::encode_jpeg(&pixels, width, height),
            };
            if let Ok(jpeg) = jpeg {
                if thumbs.write(&name, &jpeg).is_ok() && size > 0 && !prefer_source && !camera_preview && !edited_preview {
                    let photo = Path::new(&photo);
                    thumbs.set_known(photo, version.unwrap_or(0), size, &name);
                    if let Some(shareable) = shareable { edited_thumbs.rendered(photo, version.unwrap_or(0), size, &name, shareable); }
                    // a larger one makes the standard one too, for the rows and
                    // the next time the folder is opened
                    if let Some(standard) = standard.filter(|_| size > STANDARD_THUMB) {
                        let kept = thumbs.has(&standard) || cache::standard_thumb(&pixels, width, height)
                            .is_some_and(|jpeg| thumbs.write(&standard, &jpeg).is_ok());
                        if kept { thumbs.set_known(photo, version.unwrap_or(0), STANDARD_THUMB, &standard); }
                    }
                }
            }
            if let Some(name) = analysis.filter(|_| embedded) {
                if let Some(frame) = cache::analysis_camera_frame(width, height, &pixels) {
                    let _ = thumbs.store_analysis_preview(&name, &frame);
                }
            }
        });
    }
    Ok(bindings::Frame(Response::new(out)))
}

// the size the page asks for first (library.ts, THUMB_SIZE)
const STANDARD_THUMB: u32 = 240;

// Keep source-based Fit previews distinct from ordinary rendered thumbnails,
// and rendered previews of edited photos (edit-) apart for the cache's
// eviction order. Only a plain rendered preview can be an edit- one.
fn preview_cache_name(name: String, prefer_source: bool, camera_preview: bool, edited_preview: bool) -> String {
    if camera_preview {
        format!("camera-{name}")
    } else if prefer_source {
        format!("fit-{name}")
    } else if edited_preview {
        format!("edit-{name}")
    } else {
        name
    }
}

// a library thumbnail from the cache, as JPEG, or nothing when it has none
// for the photo as it is now: as the open folder's listing found it, else
// as a stat finds it. the engine is not asked
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn thumb_cached(state: State<'_, AppState>, caches: State<'_, Caches>, path: String, version: i64,
                                 size: u32, prefer_source: Option<bool>, camera_preview: Option<bool>,
                                 edited_preview: Option<bool>) -> Result<bindings::Frame, String> {
    // browsing: Smart search leaves network drives until it stops
    state.tagged.mark_active();
    let (thumbs, listed) = (caches.thumbs.clone(), caches.listed.clone());
    let prefer_source = size > 0 && prefer_source.unwrap_or(false);
    let camera_preview = size > 0 && camera_preview.unwrap_or(false);
    let edited_preview = size > 0 && edited_preview.unwrap_or(false);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let photo = Path::new(&path);
        let name = cache::listed_thumb_name(&listed, photo, version, size)?;
        let name = preview_cache_name(name, prefer_source, camera_preview, edited_preview);
        let bytes = thumbs.read(&name)?;
        // a cache from before known thumbnails learns them as it is read
        if size > 0 && !prefer_source && !camera_preview && !edited_preview { thumbs.set_known(photo, version, size, &name); }
        Some(bytes)
    }).await.map_err(|e| e.to_string())?;
    Ok(bindings::Frame(Response::new(bytes.unwrap_or_default())))
}

// the long side of the picture shown while a photo opens: about a fitted
// view's, so it looks sharp before the engine has rendered the photo
const OPENING_EDGE: u32 = 2048;

// by the photo and its sidecar as they are on disk now, not as the folder
// listing found them: a save after the listing changed the sidecar, and the
// next start, which has no listing yet, looks at the files
fn opening_name(photo: &Path, version: i64) -> Option<String> {
    let file = cache::stamp(&std::fs::metadata(photo).ok()?);
    let side = std::fs::metadata(cache::sidecar(photo, version)).map_or_else(|_| "-".into(), |m| cache::stamp(&m));
    Some(format!("open-{}", cache::named(photo, version, OPENING_EDGE, (file, side))))
}

// the picture to show while a photo opens, as JPEG, or nothing; the engine
// is not asked, so it shows while darktable is still starting. an edited
// photo has the one kept when its edits were last saved
// (opening_preview_put), named by its sidecar so a later edit misses it; an
// unedited one the camera's preview embedded in the RAW, or the file itself
// for a JPEG. the page falls back to the filmstrip's thumbnail
#[tauri::command]
#[specta::specta]
pub(crate) async fn opening_preview(caches: State<'_, Caches>, path: String, version: i64, edited: bool)
    -> Result<bindings::Frame, String> {
    let thumbs = caches.thumbs.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let photo = Path::new(&path);
        // a share that does not answer is the filmstrip thumbnail's to stand in for
        if !volumes::answering(photo) { return None; }
        if edited {
            return thumbs.read(&opening_name(photo, version)?);
        }
        let picture = crate::analysis_image::picture_at(photo, OPENING_EDGE)?;
        let (w, h) = picture.rgb.dimensions();
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88)
            .encode(picture.rgb.as_raw(), w, h, image::ExtendedColorType::Rgb8).ok()?;
        Some(out)
    }).await.map_err(|e| e.to_string())?;
    Ok(bindings::Frame(Response::new(bytes.unwrap_or_default())))
}

// the id the folder listing gives a photo, before the folder is read: the
// Library Index's handle for a cached row (library_ids.rs), else
// darktable's id once known. a photo opened by it before its listing
// arrives is the same cell in the filmstrip (App's startup restore). in
// memory only, without the engine
#[tauri::command]
#[specta::specta]
pub(crate) fn photo_id(state: State<'_, AppState>, path: String, version: i64) -> i64 {
    state.tagged.cached_photo(&path, version)
}

// keeps the edited photo's picture for its next open (opening_preview), as
// the page last showed it once its edits were saved. Sent as base64 rather
// than a JSON byte array to avoid multi-megabyte JSON number serialization.
#[tauri::command]
#[specta::specta]
pub(crate) async fn opening_preview_put(caches: State<'_, Caches>, path: String, version: i64, jpeg: String)
    -> Result<(), String> {
    let thumbs = caches.thumbs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let photo = Path::new(&path);
        if !volumes::answering(photo) { return Err("the photo's drive does not answer".into()); }
        let name = opening_name(photo, version).ok_or("the photo cannot be read")?;
        let bytes = crate::morf_faces::decode_base64(&jpeg).ok_or("invalid opening preview encoding")?;
        thumbs.write(&name, &bytes)
    }).await.map_err(|e| e.to_string())?
}

// whether the thumbnail kept under the photo's path (cache::known_name) is
// the one its current listing names: one shown by its path
// alone is then the same file, and needs no second read (library.ts, adopt and
// checkOwn). an error when the photo cannot be looked at now
#[tauri::command]
#[specta::specta]
pub(crate) async fn thumb_known_current(state: State<'_, AppState>, caches: State<'_, Caches>, path: String, version: i64, size: u32,
                                        shared: Option<bool>) -> Result<bool, String> {
    let (thumbs, listed) = (caches.thumbs.clone(), caches.listed.clone());
    let edited = shared.unwrap_or(false).then(|| state.edited_thumbs.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let photo = Path::new(&path);
        // the listing may not stamp it, and then the photo is looked at: not
        // on a share that does not answer (the page reads it again instead)
        if !volumes::answering(photo) { return Err("the photo's drive does not answer".to_string()); }
        let name = cache::listed_thumb_name(&listed, photo, version, size).ok_or("the photo cannot be read")?;
        let current = thumbs.read(&cache::known_name(photo, version, size)).as_deref() == Some(name.as_bytes());
        // the Accelerator was asked first and had none (library.ts)
        if let Some(edited) = edited.filter(|_| current) { edited.found_current(photo, version, size); }
        Ok(current)
    }).await.map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize, specta::Type)]
pub(crate) struct SavedThumbAsk {
    path: String,
    version: i64,
    // the Accelerator's thumbnail is the one shown for it
    server: bool,
}

// which of these photos have a thumbnail saved here, as its width and height,
// found by path alone as in thumb_known: the page leaves those on disk until
// they are scrolled to (library.ts, skipSaved)
#[tauri::command]
#[specta::specta]
pub(crate) async fn thumbs_saved(state: State<'_, AppState>, caches: State<'_, Caches>,
    photos: Vec<SavedThumbAsk>, size: u32) -> Result<Vec<Option<(u32, u32)>>, String> {
    let (thumbs, offline, browsed) = (caches.thumbs.clone(), caches.morfphoto_offline.clone(), caches.morfphoto_thumbs.clone());
    let (runtime, edited) = (state.runtime.clone(), state.edited_thumbs.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let config = crate::morf_photo::load(&runtime);
        photos.iter().map(|p| {
            let path = Path::new(&p.path);
            let jpeg = p.server.then_some(&config)
                .and_then(|c| c.offline_thumbnail(path, &offline).or_else(|| c.thumbnail_saved(path, &browsed, None)))
                .or_else(|| thumbs.read_known(path, p.version, size))
                .or_else(|| (!p.server).then_some(&config).and_then(|c| edited.offline(c, path, p.version, size)))?;
            cache::jpeg_size(&jpeg)
        }).collect()
    }).await.map_err(|e| e.to_string())
}

// the photo's last thumbnail as JPEG, or nothing, found by its path alone:
// the photo is not looked at, so this is quick on a network share, but it
// may be of the photo as it was. thumb_cached() is the one to trust
#[tauri::command]
#[specta::specta]
pub(crate) async fn thumb_known(state: State<'_, AppState>, caches: State<'_, Caches>,
    path: String, version: i64, size: u32, morfphoto: Option<bool>) -> Result<bindings::Frame, String> {
    let thumbs = caches.thumbs.clone();
    let offline = caches.morfphoto_offline.clone();
    let (runtime, edited) = (state.runtime.clone(), state.edited_thumbs.clone());
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        let unedited = version == 0 && morfphoto.unwrap_or(false);
        if unedited {
            if let Some(jpeg) = crate::morf_photo::load(&runtime).offline_thumbnail(path, &offline) {
                return Some(jpeg);
            }
        }
        thumbs.read_known(path, version, size).or_else(|| (!unedited)
            .then(|| edited.offline(&crate::morf_photo::load(&runtime), path, version, size)).flatten())
    }).await.map_err(|e| e.to_string())?;
    Ok(bindings::Frame(Response::new(bytes.unwrap_or_default())))
}

// Preferences' shared disk cache limit, in bytes
#[tauri::command]
#[specta::specta]
pub(crate) async fn cache_limits(caches: State<'_, Caches>, limits: cache::Limits) -> Result<(), String> {
    let thumbs = caches.thumbs.clone();
    tauri::async_runtime::spawn_blocking(move || thumbs.set_limit(limits.total))
        .await.map_err(|e| e.to_string())
}

// how much each cache holds, in bytes
#[tauri::command]
#[specta::specta]
pub(crate) async fn cache_usage(caches: State<'_, Caches>) -> Result<cache::Usage, String> {
    let (a, b, c) = (caches.thumbs.clone(), caches.immich_thumbs.clone(), caches.immich_originals.clone());
    let (offline, browsed) = (caches.morfphoto_offline.clone(), caches.morfphoto_thumbs.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let (thumbs, thumbs_edited) = a.usage_split();
        let morfphoto_thumbs = offline.usage();
        cache::Usage {
            thumbs: thumbs + morfphoto_thumbs,
            thumbs_edited,
            morfphoto_thumbs,
            morfphoto_browsed: browsed.usage(),
            immich_thumbs: b.usage(),
            immich_originals: c.usage(),
        }
    }).await.map_err(|e| e.to_string())
}

// Clear the shared disk cache and morfPhoto thumbnails. Originals with edits or
// results beside them stay.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cache_clear(state: State<'_, AppState>, caches: State<'_, Caches>, which: String) -> Result<(), String> {
    let mut clear = if which == "all" {
        vec![caches.thumbs.clone(), caches.immich_thumbs.clone(), caches.immich_originals.clone()]
    } else {
        vec![caches.by_name(&which).ok_or_else(|| format!("no cache {which}"))?.clone()]
    };
    let clear_morfphoto = matches!(which.as_str(), "all" | "thumbs");
    if clear_morfphoto {
        clear.extend([caches.morfphoto_thumbs.clone(), caches.morfphoto_offline.clone()]);
    }
    tauri::async_runtime::spawn_blocking(move || {
        for cache in clear {
            cache.clear();
        }
    }).await.map_err(|e| e.to_string())?;
    if clear_morfphoto {
        state.mirror.kick();
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn meta(state: State<'_, AppState>, imgid: i64) -> Result<bindings::MetaReply, String> {
    let reply = state.request("meta", json!({ "cmd": "meta", "imgid": imgid }))?;
    if let (Some(index), Some(image)) = (state.catalog_index.clone(), reply.get("image").cloned()) {
        tauri::async_runtime::spawn_blocking(move || index_imported_metadata(Some(&index), &Mutex::new(cache::Listed::default()), &[image]))
            .await.map_err(|e| e.to_string())?;
    }
    serde_json::from_value(reply).map_err(|e| format!("meta: unexpected reply: {e}"))
}

// the photos likely opened next, their raws decoded ahead in this order on
// the engine's own thread; the reply does not wait for them. a cached photo
// not imported yet is left out: a guess is not worth an import from a share
#[tauri::command]
#[specta::specta]
pub(crate) async fn prefetch(state: State<'_, AppState>, imgids: Vec<i64>) -> Result<(), String> {
    let imgids = state.tagged.imported_only(&imgids);
    if imgids.is_empty() { return Ok(()); }
    state.request("prefetch", json!({ "cmd": "prefetch", "imgids": imgids })).map(|_| ())
}

// the grid covers the open photo: the engine keeps it open, with small render
// caches
#[tauri::command]
#[specta::specta]
pub(crate) async fn rest_photo(state: State<'_, AppState>) -> Result<(), String> {
    state.request("rest", json!({ "cmd": "rest" })).map(|_| ())
}

// every keyword ever used, for the Keywording panel's suggestions
#[tauri::command]
#[specta::specta]
pub(crate) async fn keywords(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let reply = state.request("keywords", json!({ "cmd": "keywords" }))?;
    serde_json::from_value::<KeywordsReply>(reply).map(|r| r.keywords).map_err(|e| format!("keywords: unexpected reply: {e}"))
}

// keywords added to and removed from an image; its keywords afterwards
#[tauri::command]
#[specta::specta]
pub(crate) async fn keywords_set(state: State<'_, AppState>, imgid: i64, add: Vec<String>, remove: Vec<String>)
    -> Result<Vec<String>, String> {
    let req = json!({ "cmd": "keywords_set", "imgid": imgid, "add": add, "remove": remove });
    let reply = state.request("keywords_set", req)?;
    refresh_search_metadata(&state, imgid).await;
    let reply = serde_json::from_value::<KeywordsReply>(reply).map_err(|e| format!("keywords_set: unexpected reply: {e}"))?;
    crate::mirror_notes::fields(&state, state.tagged.known_photo(imgid), crate::mirror_notes::keywords_fields(reply.keywords.clone()));
    Ok(reply.keywords)
}

// rating, rejected, labels and text fields; only the ones given are set
#[tauri::command]
#[specta::specta]
pub(crate) async fn meta_set(state: State<'_, AppState>, imgid: i64, fields: Map<String, Value>) -> Result<(), String> {
    let mut req = json!({ "cmd": "meta_set", "imgid": imgid });
    let patch = crate::mirror_notes::meta_fields(&fields);
    for (k, v) in fields {
        req[k] = v;
    }
    state.request("meta_set", req)?;
    refresh_search_metadata(&state, imgid).await;
    crate::mirror_notes::fields(&state, state.tagged.known_photo(imgid), patch);
    Ok(())
}

fn location_set_refusal(reason: impl Into<String>) -> LocationSetReply {
    LocationSetReply {
        outcome: LocationSetOutcome::NotAttempted,
        before: None,
        after: None,
        current: None,
        reason: Some(reason.into()),
    }
}

fn location_set_unknown(reason: impl Into<String>) -> LocationSetReply {
    LocationSetReply {
        outcome: LocationSetOutcome::Unknown,
        before: None,
        after: None,
        current: None,
        reason: Some(reason.into()),
    }
}

fn parse_location_set_reply(reply: Value) -> Result<LocationSetReply, String> {
    serde_json::from_value(reply).map_err(|error| format!("unreadable location_set reply: {error}"))
}

fn location_set_reply_or_unknown(reply: Value) -> LocationSetReply {
    parse_location_set_reply(reply).unwrap_or_else(location_set_unknown)
}

fn location_set_request_error(error: RequestError) -> LocationSetReply {
    // Resolve, identity, and epoch failures happen before location_set is
    // sent. Write, reply, and protocol failures happen after bytes may have
    // reached the engine. An explicit ok:false reply has no structured
    // location outcome or rollback, so it is conservatively unknown too;
    // structured engine `failed` replies are parsed separately below.
    if matches!(
        error.phase(),
        RequestPhase::Resolve
            | RequestPhase::ResolveRestart
            | RequestPhase::Identity
            | RequestPhase::Epoch
            | RequestPhase::NeedsImport
    ) {
        location_set_refusal(error.message())
    } else {
        location_set_unknown(error.message())
    }
}

fn location_photo(state: &AppState, path: &str, version: i64, epoch: u64)
    -> Result<(i64, crate::library_ids::Photo), String>
{
    if path.is_empty() || version < 0 || epoch == 0 {
        return Err("invalid photo identity".into());
    }
    let requested = crate::library_ids::Photo { path: path.into(), version };
    // Do not use cached_photo here: its real-id fast path can outlive the
    // identity that the page requested. The phased request resolves this
    // stable handle again after checking the epoch.
    let handle = state.tagged.location_handle(path, version)
        .map_err(|error| crate::library_ids::location_id_message(error, &requested))?;
    let photo = state.tagged.known_photo(handle).ok_or_else(|| {
        crate::library_ids::location_id_message(crate::library_ids::LocationIdError::UnknownHandle, &requested)
    })?;
    if photo != requested {
        return Err(crate::library_ids::location_id_message(
            crate::library_ids::LocationIdError::Mismatch,
            &requested,
        ));
    }
    Ok((handle, photo))
}

fn validate_location(location: &Option<EngineGeolocationValue>, name: &str) -> Result<(), String> {
    let Some(location) = location else { return Ok(()) };
    let latitude = location.latitude.as_f64()
        .ok_or_else(|| format!("{name} needs numeric latitude"))?;
    let longitude = location.longitude.as_f64()
        .ok_or_else(|| format!("{name} needs numeric longitude"))?;
    if !latitude.is_finite() || latitude.abs() > 90.0 {
        return Err(format!("{name} latitude must be between -90 and 90"));
    }
    if !longitude.is_finite() || longitude.abs() > 180.0 {
        return Err(format!("{name} longitude must be between -180 and 180"));
    }
    if let Some(elevation) = &location.elevation {
        let elevation = elevation.as_f64()
            .ok_or_else(|| format!("{name} elevation must be numeric or null"))?;
        if !elevation.is_finite() {
            return Err(format!("{name} elevation must be finite or null"));
        }
    }
    Ok(())
}

async fn location_drive(path: String) -> Result<(), String> {
    match tauri::async_runtime::spawn_blocking(move || volumes::answering(Path::new(&path))).await {
        Ok(true) => Ok(()),
        Ok(false) => Err("drive is not answering".into()),
        Err(error) => Err(format!("drive check failed: {error}")),
    }
}

// One exact path+version per call. location_photo supplies a stable handle;
// Tagged::resolve imports it under its gate, and prepare_cached replaces it
// with the current real engine id after the epoch check. Path+version+epoch,
// never an old imgid, define the target.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn location_set(app: AppHandle, state: State<'_, AppState>, path: String, version: i64,
                                 epoch: u64, expected: Option<EngineGeolocationValue>,
                                 after: Option<EngineGeolocationValue>, restoring: bool,
                                 force: bool) -> Result<LocationSetReply, String> {
    let (handle, photo) = match location_photo(&state, &path, version, epoch) {
        Ok(photo) => photo,
        Err(error) => return Ok(location_set_refusal(error)),
    };
    if let Err(error) = location_drive(photo.path.clone()).await {
        return Ok(location_set_refusal(error));
    }
    if let Err(error) = validate_location(&expected, "expected")
        .and_then(|_| validate_location(&after, "after"))
    {
        return Ok(location_set_refusal(error));
    }
    let location = match serde_json::to_value(&after) {
        Ok(location) => location,
        Err(error) => return Ok(location_set_refusal(format!("invalid location: {error}"))),
    };
    let mut mirror_fields = Map::new();
    mirror_fields.insert("location".into(), location);
    let mirror_patch = crate::mirror_notes::meta_fields(&mirror_fields);
    let req = json!({
        "cmd": "location_set",
        "imgid": handle,
        "path": photo.path.clone(),
        "version": photo.version,
        "epoch": epoch,
        "expected": expected,
        "after": after,
        "restoring": restoring,
        "force": force,
    });
    let reply = match state.request_in_epoch_phased(
        "location_set",
        req,
        Some(epoch),
        Some(photo.clone()),
        Ok,
    ) {
        Ok(reply) => reply,
        Err(error) => return Ok(location_set_request_error(error)),
    };
    let result = location_set_reply_or_unknown(reply);
    if result.outcome == LocationSetOutcome::Applied {
        crate::mirror_notes::fields(&state, Some(photo.clone()), mirror_patch);
        // Return the write result now. This blocking task takes the index
        // snapshot before the existing bounded queue makes the second meta
        // request; it holds no lock from the write.
        tauri::async_runtime::spawn_blocking(move || {
            queue_search_metadata_refresh(&app.state::<AppState>(), photo);
        });
    }
    Ok(result)
}

fn parse_location_get_reply(
    reply: Value,
    requested: &crate::library_ids::Photo,
    epoch: u64,
    resolve_imgid: impl FnOnce(i64, &crate::library_ids::Photo)
        -> Result<i64, crate::library_ids::LocationIdError>,
) -> Result<LocationGetReply, String> {
    let meta: bindings::MetaReply = serde_json::from_value(reply)
        .map_err(|error| format!("location_get: unexpected reply: {error}"))?;
    let bindings::MetaImage { imgid, path, version, location, .. } = meta.image;
    let resolved = crate::library_ids::Photo {
        path: path.clone(),
        version: i64::from(version),
    };
    if &resolved != requested {
        return Err(crate::library_ids::location_id_message(
            crate::library_ids::LocationIdError::Mismatch,
            requested,
        ));
    }
    // read_stdout may already have translated the meta reply's real imgid to
    // its stable handle. Resolve either representation back to the real id
    // while the phased request still holds the engine lock.
    let imgid = resolve_imgid(imgid, &resolved)
        .map_err(|error| crate::library_ids::location_id_message(error, &resolved))?;
    let current = location.map(|location| EngineGeolocationValue {
        latitude: location.latitude,
        longitude: location.longitude,
        elevation: location.elevation,
    });
    Ok(LocationGetReply {
        path,
        version: resolved.version,
        imgid,
        epoch,
        current,
    })
}

// The authoritative full-location read for staging and post-restart re-reads.
// It uses the same path+version+epoch resolution as location_set, then the
// existing meta command; an old imgid is never accepted from the page.
#[tauri::command]
#[specta::specta]
pub(crate) async fn location_get(state: State<'_, AppState>, path: String, version: i64,
                                 epoch: u64) -> Result<LocationGetReply, String> {
    let (handle, photo) = location_photo(&state, &path, version, epoch)?;
    location_drive(photo.path.clone()).await?;
    let req = json!({
        "cmd": "meta",
        "imgid": handle,
        "path": photo.path.clone(),
        "version": photo.version,
        "epoch": epoch,
    });
    let tagged = state.tagged.clone();
    let requested = photo.clone();
    state.request_in_epoch_phased(
        "location_get",
        req,
        Some(epoch),
        Some(photo),
        move |reply| parse_location_get_reply(reply, &requested, epoch, |imgid, identity| {
            tagged.resolve_location_reply(imgid, identity)
        }),
    ).map_err(|error| error.message().to_string())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn capture_times(state: State<'_, AppState>, entries: Vec<CaptureTimeEntry>) -> Result<CaptureTimesReply, String> {
    let reply = state.request("capture_times", json!({ "cmd": "capture_times", "entries": entries }))?;
    let result: CaptureTimesReply = serde_json::from_value(reply).map_err(|e| format!("capture_times: unexpected reply: {e}"))?;
    for update in &result.updates {
        if update.error.is_none() {
            refresh_search_metadata(&state, update.imgid).await;
            crate::mirror_notes::fields(&state, state.tagged.known_photo(update.imgid), crate::mirror_notes::capture_fields(&update.after));
        }
    }
    Ok(result)
}

// a photo or folder handed to the app from outside, waiting for the window
// to take it: a path on the command line (`Immage /path/photo.arw`,
// `Immage /path/folder`), or on macOS one sent by `open -a Immage ...` or
// Finder, which also reaches an app that is already running
#[derive(Default)]
pub(crate) struct Launch(pub(crate) Mutex<Option<String>>);

pub(crate) fn launch_path(arg: &Path) -> Option<String> {
    let p = std::fs::canonicalize(arg).ok()?;
    (p.is_file() || p.is_dir()).then(|| p.to_string_lossy().into_owned())
}

// the sample photo (app/sample, CC0) copied into a "Sample Photos" folder in
// the app's data, where edits can be saved beside it; made once, then left
// as the user has it. its path
#[tauri::command]
#[specta::specta]
pub(crate) fn sample_folder(app: AppHandle) -> Result<String, String> {
    let src = if cfg!(debug_assertions) {
        repo_root().join("app/sample")
    } else {
        app.path().resource_dir().map_err(|e| e.to_string())?.join("sample")
    };
    let dest = app.path().app_data_dir().map_err(|e| e.to_string())?.join("Sample Photos");
    if !dest.exists() {
        std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
        for entry in std::fs::read_dir(&src).map_err(|e| format!("{}: {e}", src.display()))?.flatten() {
            if entry.path().is_file() {
                std::fs::copy(entry.path(), dest.join(entry.file_name())).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
#[specta::specta]
pub(crate) fn launch_file(launch: State<'_, Launch>) -> Option<String> {
    launch.0.lock().unwrap().take()
}


// the stored pixel size (before EXIF orientation) of the camera JPEG beside a
// raw, `IMG_1.ORF` and `IMG_1.JPG`, for a raw opened before its folder's
// listing has arrived (jpegCrop in profileDefault.ts). None when there is
// none, its folder does not answer, or the file has no readable header
#[tauri::command]
#[specta::specta]
pub(crate) async fn paired_jpeg_size(path: String) -> Result<Option<[u32; 2]>, String> {
    tauri::async_runtime::spawn_blocking(move || paired_jpeg_size_at(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())
}

fn paired_jpeg_size_at(raw: &Path) -> Option<[u32; 2]> {
    let (dir, stem) = (raw.parent()?, raw.file_stem()?.to_str()?.to_lowercase());
    if !volumes::answering(dir) {
        return None;
    }
    let jpeg = std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.file_stem().and_then(|s| s.to_str()).is_some_and(|s| s.to_lowercase() == stem)
            && p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))
    })?;
    let (w, h) = image::ImageReader::open(&jpeg).ok()?.with_guessed_format().ok()?.into_dimensions().ok()?;
    Some([w, h])
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn location_get_reply_returns_exact_real_identity_without_id_contamination() {
        let fixtures: Value = serde_json::from_str(include_str!("../tests/engine-replies/meta.json")).unwrap();
        let mut translated = fixtures[0]["reply"].clone();
        translated["image"]["location"] = json!({
            "latitude": 40.0,
            "longitude": -70.0,
            "elevation": 50.0,
        });
        let raw = translated.clone();
        let image = &translated["image"];
        let requested = crate::library_ids::Photo {
            path: image["path"].as_str().unwrap().into(),
            version: image["version"].as_i64().unwrap(),
        };
        let real = image["imgid"].as_i64().unwrap();
        let mut ids = crate::library_ids::LibraryIds::default();
        let handle = ids.location_handle(&requested.path, requested.version).unwrap();
        ids.reply(&mut translated);
        assert_eq!(translated["image"]["imgid"], json!(real));
        let mut handled = raw.clone();
        handled["image"]["imgid"] = json!(handle);

        // A location-only handle never rewrites ordinary replies. The command
        // still accepts either exact representation and returns the real id.
        for reply in [raw, translated, handled] {
            let parsed = parse_location_get_reply(reply, &requested, 23, |imgid, identity| {
                ids.resolve_location_reply(imgid, identity)
            }).unwrap();
            assert_eq!(parsed.path, requested.path);
            assert_eq!(parsed.version, requested.version);
            assert_eq!(parsed.imgid, real);
            assert_eq!(parsed.epoch, 23);
            assert_eq!(serde_json::to_value(parsed.current).unwrap(), json!({
                "latitude": 40.0,
                "longitude": -70.0,
                "elevation": 50.0,
            }));
        }

        let wrong = crate::library_ids::Photo {
            path: requested.path.clone(),
            version: requested.version + 1,
        };
        let error = parse_location_get_reply(fixtures[0]["reply"].clone(), &wrong, 23, |imgid, identity| {
            ids.resolve_location_reply(imgid, identity)
        }).unwrap_err();
        assert!(error.contains("identity mismatch"), "{error}");
    }

    #[test]
    fn location_set_errors_use_phase_instead_of_error_strings() {
        for (phase, outcome) in [
            (RequestPhase::Resolve, LocationSetOutcome::NotAttempted),
            (RequestPhase::ResolveRestart, LocationSetOutcome::NotAttempted),
            (RequestPhase::Identity, LocationSetOutcome::NotAttempted),
            (RequestPhase::Epoch, LocationSetOutcome::NotAttempted),
            (RequestPhase::NeedsImport, LocationSetOutcome::NotAttempted),
            (RequestPhase::Write, LocationSetOutcome::Unknown),
            (RequestPhase::Reply, LocationSetOutcome::Unknown),
            (RequestPhase::Protocol, LocationSetOutcome::Unknown),
            (RequestPhase::Refused, LocationSetOutcome::Unknown),
            (RequestPhase::Callback, LocationSetOutcome::Unknown),
        ] {
            // Deliberately use the same misleading text for every phase.
            let error = RequestError::new(phase, "engine restarted");
            assert_eq!(location_set_request_error(error).outcome, outcome, "{phase:?}");
        }
        let pre_send = RequestError::new(RequestPhase::Resolve, "engine write: broken pipe");
        assert_eq!(location_set_request_error(pre_send).outcome, LocationSetOutcome::NotAttempted);
        let post_send = RequestError::new(RequestPhase::Write, "validation refused");
        assert_eq!(location_set_request_error(post_send).outcome, LocationSetOutcome::Unknown);
    }

    #[test]
    fn location_set_reply_preserves_explicit_nulls_and_elevation() {
        let reply = parse_location_set_reply(json!({
            "outcome": "applied",
            "before": null,
            "after": { "latitude": 37.5, "longitude": -8.25, "elevation": null }
        })).unwrap();
        assert_eq!(reply.before, None);
        assert_eq!(reply.after.as_ref().unwrap().elevation, None);
        let encoded = serde_json::to_value(&reply).unwrap();
        assert!(encoded["before"].is_null() && encoded["current"].is_null());
        assert!(encoded["after"]["elevation"].is_null());

        for outcome in ["applied", "unchanged", "failed"] {
            let mut value = json!({
                "outcome": outcome,
                "before": null,
                "after": null,
            });
            if outcome == "failed" { value["reason"] = json!("write failed"); }
            let reply = parse_location_set_reply(value).unwrap();
            assert_eq!(reply.before, None);
            assert_eq!(reply.after, None);
        }
        let conflict = parse_location_set_reply(json!({"outcome": "conflict", "current": null})).unwrap();
        assert_eq!(conflict.current, None);

        assert_eq!(serde_json::to_value(LocationSetOutcome::NotAttempted).unwrap(), json!("not_attempted"));
        let local = serde_json::to_value(location_set_refusal("drive is not answering")).unwrap();
        assert_eq!(local["outcome"], json!("not_attempted"));
        assert!(local["before"].is_null() && local["after"].is_null() && local["current"].is_null());
        assert_eq!(local["reason"], json!("drive is not answering"));
        assert!(parse_location_set_reply(local).is_ok());
    }

    #[test]
    fn location_set_reply_rejects_missing_fields_instead_of_using_null() {
        for (reply, field) in [
            (json!({"outcome": "applied", "before": null}), "after"),
            (json!({"outcome": "applied", "after": null}), "before"),
            (json!({"outcome": "unchanged", "before": null}), "after"),
            (json!({"outcome": "conflict"}), "current"),
            (json!({"outcome": "failed", "reason": "write failed", "before": null}), "after"),
            (json!({"outcome": "failed", "reason": "write failed", "after": null}), "before"),
            (json!({"outcome": "failed", "before": null, "after": null}), "reason"),
            (json!({"outcome": "failed", "reason": null, "before": null, "after": null}), "reason"),
        ] {
            let error = parse_location_set_reply(reply.clone()).unwrap_err();
            assert!(error.contains(field), "{error}");
            assert_eq!(location_set_reply_or_unknown(reply).outcome, LocationSetOutcome::Unknown);
        }
    }

    #[test]
    fn a_failed_mapped_listing_never_reads_the_share() {
        use FailedListing::*;
        assert_eq!(failed_listing(true, false, true), Cancelled);
        assert_eq!(failed_listing(false, true, true), LocalCopy);
        assert_eq!(failed_listing(false, true, false), LocalCopy);
        assert_eq!(failed_listing(false, false, true), Unavailable);
        assert_eq!(failed_listing(false, false, false), SkipMapped);
    }

    #[test]
    fn a_disabled_morfphoto_folder_is_read_locally() {
        let temp = tempfile::tempdir().unwrap();
        let config = crate::morf_photo::Config {
            enabled: false,
            sync_thumbnails: false,
            server_path: "/srv/photos/".into(),
            local_path: temp.path().to_str().unwrap().into(),
            ..crate::morf_photo::Config::default()
        };
        assert!(!config.covers(temp.path()));
        assert!(config.mapped_root().is_none());
        let skip = HashSet::new();
        assert!(mapped_folder_scope(&config, temp.path(), false, &skip).is_none());
        assert!(mapped_folder_scope(&config, temp.path().parent().unwrap(), true, &skip).is_none());
    }

    #[test]
    fn preview_names_tell_the_kinds_apart() {
        let n = |s, c, e| preview_cache_name("t".into(), s, c, e);
        assert_eq!(n(false, false, true), "edit-t");
        assert_eq!(n(false, false, false), "t");
        // a source or camera preview is never an edit- one
        assert_eq!(n(true, false, true), "fit-t");
        assert_eq!(n(false, true, true), "camera-t");
    }

    #[test]
    fn create_folder_makes_one_new_folder() {
        let base = std::env::temp_dir().join(format!("immage-newfolder-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let parent = base.to_string_lossy().into_owned();
        let made = tauri::async_runtime::block_on(create_folder(parent.clone(), " Picks ".into())).unwrap();
        assert_eq!(Path::new(&made), base.join("Picks"));
        assert!(base.join("Picks").is_dir());
        // never over an existing folder, and never a path or a hidden folder
        for bad in ["Picks", "", "..", "a/b", ".hidden"] {
            assert!(tauri::async_runtime::block_on(create_folder(parent.clone(), bad.into())).is_err(), "{bad:?}");
        }
        assert!(!base.join("a").exists());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn folder_names_are_one_visible_folder() {
        for bad in ["", ".", "..", "a/b", "a\\b", "a\0b", ".git", ".hidden"] {
            assert!(folder_name_problem(bad).is_some(), "{bad:?}");
        }
        for good in ["Picks", "2026 trip", "Été", "a.b", "-x", "x."] {
            assert_eq!(folder_name_problem(good), None, "{good:?}");
        }
        // only spaces trim to nothing
        let base = std::env::temp_dir().join(format!("immage-newfolder-names-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let parent = base.to_string_lossy().into_owned();
        assert!(tauri::async_runtime::block_on(create_folder(parent.clone(), "   ".into())).is_err());
        // a parent that is not there is an error, not a created tree
        let gone = base.join("not").join("here").to_string_lossy().into_owned();
        assert!(tauri::async_runtime::block_on(create_folder(gone, "x".into())).is_err());
        assert!(!base.join("not").exists());
        // a file in the way reads as already there
        std::fs::write(base.join("file"), b"").unwrap();
        let e = tauri::async_runtime::block_on(create_folder(parent, "file".into())).unwrap_err();
        assert!(e.contains("already exists"), "{e}");
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn folder_progress_once_a_second() {
        let mut p = Progress::default();
        let t = Instant::now();
        let ms = |n| t + Duration::from_millis(n);
        // the first batch at once, then batches held until a second has gone
        assert_eq!(p.add(vec![json!(1)], t, false), Some(vec![json!(1)]));
        assert_eq!(p.add(vec![json!(2)], ms(150), false), None);
        assert_eq!(p.add(vec![json!(3)], ms(300), false), None);
        assert_eq!(p.add(vec![json!(4)], ms(1000), false), Some(vec![json!(2), json!(3), json!(4)]));
        // the last batch whenever it comes, with those held
        assert_eq!(p.add(vec![json!(5)], ms(1100), false), None);
        assert_eq!(p.add(vec![json!(6)], ms(1200), true), Some(vec![json!(5), json!(6)]));
    }

    #[test]
    fn cached_extras_fill_only_fields_morfphoto_omits() {
        let fixture: Value = serde_json::from_str(include_str!("../tests/engine-replies/import.json")).unwrap();
        let source = fixture.as_array().unwrap().iter().find_map(|row| row["reply"]["images"].get(0)).unwrap();
        let mut image: LibraryImage = serde_json::from_value(source.clone()).unwrap();
        let mut cached = image.clone();
        image.rating = 0;
        cached.rating = 5;
        image.keywords.clear();
        cached.keywords = vec!["old".into()];
        image.exif.lens.clear();
        cached.exif.lens = "old lens".into();
        cached.width = 123;
        cached.exif.white_balance = "daylight".into();
        supplement_morf_metadata(&mut image, &cached);
        assert_eq!(image.rating, 0);
        assert!(image.keywords.is_empty());
        assert!(image.exif.lens.is_empty());
        assert_eq!(image.width, 123);
        assert_eq!(image.exif.white_balance, "daylight");
        cached.version += 1;
        cached.width = 456;
        supplement_morf_metadata(&mut image, &cached);
        assert_eq!(image.width, 123);
    }

    #[test]
    fn morfphoto_tree_excludes_skipped_paths() {
        let root = PathBuf::from("share");
        assert!(!visible_morf_path(&root.join("nested/2026/a.raw"), &root,
            &HashSet::from([root.join("nested")])));
    }

    #[test]
    fn video_candidates_are_library_items_without_darktable_import() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Clip.Mp4");
        std::fs::write(&path, b"test fixture").unwrap();
        assert!(library_candidate(&path));
        assert!(!photo_candidate(&path));
        let first: LibraryImage = serde_json::from_value(video_row(dir.path(), &path).unwrap()).unwrap();
        assert_eq!(first.filename, "Clip.Mp4");
        assert!(first.media_kind == Some(MediaKind::Video));
        assert!(!first.exif.file_datetime.is_empty());
        assert_eq!(crate::search_filters::kind(&first.filename), "VIDEO");
    }

    #[test]
    fn photo_candidates_include_raw_and_optional_formats() {
        for name in ["photo.ORF", "photo.cr3", "photo.JpEg", "photo.gpr", "photo.HEIC",
                     "photo.avif", "photo.jxl", "photo.exr", "photo.pfm", "photo.jp2"] {
            assert!(photo_candidate(Path::new(name)), "{name}");
        }
        for name in ["photo.ACR", "photo.orf.xmp", "photo.jpg.txt", "notes", "movie.MOV", "data.json"] {
            assert!(!photo_candidate(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn superseded_read_does_not_publish_listing() {
        let shared = Mutex::new(cache::Listed::default());
        let mut stale = cache::Listed::default();
        stale.stalled.push(PathBuf::from("/stale"));
        assert!(!publish_listing(&shared, stale.clone(), || false));
        assert!(shared.lock().unwrap().stalled.is_empty());
        assert!(publish_listing(&shared, stale, || true));
        assert!(shared.lock().unwrap().stalled.contains(&PathBuf::from("/stale")));
    }

    /// Cache lookup/listing costs only; no engine extraction or GUI timing.
    #[test]
    #[ignore = "manual metadata cache benchmark"]
    fn benchmark_warm_folder_metadata() {
        let dir=tempfile::tempdir().unwrap();let photos=dir.path().join("photos");std::fs::create_dir(&photos).unwrap();
        let index=crate::catalog_index::CatalogIndex::open(&dir.path().join("cache.sqlite")).unwrap();
        let fixture:Value=serde_json::from_str(include_str!("../tests/engine-replies/import.json")).unwrap();
        let mut metadata=Vec::new();
        for n in 0..1000 { let path=photos.join(format!("photo-{n:04}.jpg"));std::fs::write(&path,b"synthetic source").unwrap();
            let mut image=fixture[2]["reply"]["images"][0].clone();image["path"]=json!(path);image["filename"]=json!(path.file_name().unwrap().to_str().unwrap());image["version"]=json!(0);image["copy"]=json!(false);metadata.push(image); }
        let listing=|| {let mut listed=cache::Listed::default();let mut paths=Vec::new();folder_files(&photos,false,&HashSet::new(),&mut paths,&mut listed);(paths,Mutex::new(listed))};
        let (paths,listed)=listing();let start=Instant::now();
        assert!(cached_folder_metadata_batch(Some(&index),&listed,&paths).iter().all(Option::is_none));
        let misses=start.elapsed().as_secs_f64()*1000.0;
        let idx_start=Instant::now();
        index_imported_metadata(Some(&index),&listed,&metadata);
        let idx_ms=idx_start.elapsed().as_secs_f64()*1000.0;
        let mut times=Vec::new();
        for _ in 0..6 {let start=Instant::now();let (paths,listed)=listing();assert!(cached_folder_metadata_batch(Some(&index),&listed,&paths).iter().all(Option::is_some));times.push(start.elapsed().as_secs_f64()*1000.0);}
        let first=times.remove(0);times.sort_by(f64::total_cmp);
        eprintln!("FOLDER_CACHE_BENCH rows=1000 missing_lookup_ms={misses:.3} index_ms={idx_ms:.3} first_warm_ms={first:.3} warm_median_ms={:.3} warm_samples_ms={times:?} debug={}",times[2],cfg!(debug_assertions));
    }

    #[test]
    fn precise_capture_retains_fraction_and_known_offset_without_inventing_timezone() {
        let mut image=json!({"exif":{"datetime":"2026:11:15 12:34:56.123","capture_time_raw":"2026:11:15 12:34:56.123456789","capture_offset":"-07:30"}});
        let (ns,raw,offset)=precise_capture(&image);
        assert_eq!(raw.as_deref(),Some("2026:11:15 12:34:56.123456789"));assert_eq!(offset,Some(-27000));
        assert_eq!(ns,chrono::DateTime::parse_from_rfc3339("2026-11-15T12:34:56.123456789-07:30").unwrap().timestamp_nanos_opt());
        image["exif"]["capture_offset"]=json!("");let (ns,raw,offset)=precise_capture(&image);assert!(ns.is_none()&&offset.is_none());assert!(raw.unwrap().ends_with("123456789"));
        image["exif"]["datetime"]=json!("2026:11:16 12:34:56");image["exif"]["capture_offset"]=json!("+01:00");
        let (ns,raw,offset)=precise_capture(&image);assert_eq!(raw.as_deref(),Some("2026:11:16 12:34:56"));assert!(ns.is_none()&&offset.is_none());
        image["exif"]["datetime"]=json!("");assert_eq!(precise_capture(&image),(None,None,None));
    }

    #[test]
    fn warm_metadata_requires_current_source_all_copies_and_raster_masks() {
        let temp = tempfile::tempdir().unwrap();
        let photo = temp.path().join("a.tif");
        std::fs::write(&photo, b"pixels").unwrap();
        std::fs::write(temp.path().join("a.tif.xmp"), b"original edit").unwrap();
        let index = crate::catalog_index::CatalogIndex::open(&temp.path().join("cache.sqlite")).unwrap();
        let fixture: Value = serde_json::from_str(include_str!("../tests/engine-replies/import.json")).unwrap();
        let mut original = fixture[2]["reply"]["images"][0].clone();
        original["path"] = json!(photo); original["filename"] = json!("a.tif");
        let listing = || {
            let mut listed = cache::Listed::default(); let mut files = Vec::new();
            folder_files(temp.path(), false, &HashSet::new(), &mut files, &mut listed);
            Mutex::new(listed)
        };
        let listed = listing();
        assert!(cached_folder_metadata(Some(&index), &listed, &photo).is_none());
        index_imported_metadata(Some(&index), &listed, std::slice::from_ref(&original));
        let warm = cached_folder_metadata(Some(&index), &listed, &photo).unwrap();
        assert_eq!(warm.len(), 1); assert!(warm[0].get("imgid").is_none());
        assert_eq!(warm[0]["exif"], original["exif"]);
        assert!(cached_folder_metadata(None, &listed, &photo).is_none());
        // The listing used by the previous folder remains owned and immutable.
        std::fs::write(temp.path().join("a_02.tif.xmp"), b"copy").unwrap();
        assert!(cached_folder_metadata(Some(&index), &listing(), &photo).is_none());
        let mut copy = original.clone(); copy["version"] = json!(2); copy["copy"] = json!(true);
        index_imported_metadata(Some(&index), &listing(), &[original.clone(), copy.clone()]);
        assert_eq!(cached_folder_metadata(Some(&index), &listing(), &photo).unwrap().len(), 2);
        std::fs::write(temp.path().join("a_02.tif.dtdata"), b"new raster mask").unwrap();
        assert!(cached_folder_metadata(Some(&index), &listing(), &photo).is_none());
        index_imported_metadata(Some(&index), &listing(), &[original.clone(), copy]);
        assert!(cached_folder_metadata(Some(&index), &listing(), &photo).is_some());
        std::fs::remove_file(temp.path().join("a_02.tif.xmp")).unwrap();
        assert!(cached_folder_metadata(Some(&index), &listing(), &photo).is_none());
        std::fs::write(&photo, b"changed source bytes").unwrap();
        assert!(cached_folder_metadata(Some(&index), &listing(), &photo).is_none());
    }

    #[test]
    fn unavailable_search_cache_does_not_block_folder_metadata_or_engine_ids() {
        let metadata = vec![json!({"imgid": 314, "path":"/unavailable/cache/photo.jpg", "version":0,
                                  "exif":{"datetime":"2026:01:02 03:04:05"}})];
        index_imported_metadata(None, &std::sync::Mutex::new(cache::Listed::default()), &metadata);
        assert_eq!(metadata[0]["imgid"], 314);
        assert_eq!(metadata[0]["path"], "/unavailable/cache/photo.jpg");
    }

    #[test]
    fn incomplete_metadata_fails_closed_with_or_without_field_ids() {
        assert!(complete_metadata(&json!({})));
        assert!(complete_metadata(&json!({"metadata_incomplete": false})));
        assert!(complete_metadata(&json!({"metadata_incomplete_fields": []})));
        assert!(!complete_metadata(&json!({"metadata_incomplete": true})));
        assert!(!complete_metadata(&json!({"metadata_incomplete": true, "metadata_incomplete_fields": []})));
        assert!(!complete_metadata(&json!({"metadata_incomplete_fields": ["metadata.rights"]})));
        assert!(!complete_metadata(&json!({"metadata_incomplete_fields": "metadata.rights"})));
    }

    #[test]
    fn imported_metadata_is_cached_without_engine_ids_and_tracks_sidecar_stamp() {
        let dir = std::env::temp_dir().join(format!("immage-index-metadata-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let photo = dir.join("a.jpg");
        std::fs::write(&photo, b"original pixels").unwrap();
        let cache_path = dir.join("search.sqlite");
        let index = crate::catalog_index::CatalogIndex::open(&cache_path).unwrap();
        let mut listed = cache::Listed::default();
        let mut files = Vec::new();
        folder_files(&dir, false, &HashSet::new(), &mut files, &mut listed);
        let listed = std::sync::Mutex::new(listed);
        let image = json!({"imgid":987654,"path":photo,"version":0,"edited":false,
                           "exif":{"datetime":"2025:02:03 04:05:06"},"rating":3});
        index_imported_metadata(Some(&index), &listed, std::slice::from_ref(&image));
        let original = index.variant(photo.to_str().unwrap(), "").unwrap().unwrap();
        let saved: Value = serde_json::from_str(&index.metadata(original.id).unwrap().unwrap()).unwrap();
        assert!(saved.get("imgid").is_none());
        assert_eq!(saved["exif"]["datetime"], "2025:02:03 04:05:06");
        assert_eq!(original.capture_time_raw.as_deref(), Some("2025:02:03 04:05:06"));

        let mut partial = image.clone();
        partial["metadata_incomplete"] = json!(true);
        partial["exif"]["datetime"] = json!("");
        index_imported_metadata(Some(&index), &listed, std::slice::from_ref(&partial));
        assert_eq!(index.metadata(original.id).unwrap().unwrap(), saved.to_string());
        let snapshot = dir.join("snapshot.json");
        write_snapshot(&snapshot, &[partial, image.clone()]);
        let got = read_snapshot(&snapshot).unwrap();
        let rows = got.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["metadata_incomplete"], json!(true));
        assert!(rows.iter().all(|row| row.get("imgid").is_none()));

        std::fs::write(photo.with_file_name("a.jpg.xmp"), b"edit sidecar").unwrap();
        let mut listed2 = cache::Listed::default();
        let mut files2 = Vec::new();
        folder_files(&dir, false, &HashSet::new(), &mut files2, &mut listed2);
        index_imported_metadata(Some(&index), &std::sync::Mutex::new(listed2), std::slice::from_ref(&image));
        let updated = index.variant(photo.to_str().unwrap(), "").unwrap().unwrap();
        assert_eq!(updated.asset_id, original.asset_id);
        assert_ne!(updated.edited_fingerprint, original.edited_fingerprint);
        drop(index);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn incomplete_metadata_registers_without_publishing_partial_values() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("incomplete.jpg");
        std::fs::write(&photo, b"photo").unwrap();
        let path = photo.to_string_lossy().into_owned();
        let listed = std::sync::Mutex::new(cache::Listed::default());
        let (_, edited) = cache::listed_metadata_fingerprints(&listed, &photo, 0).unwrap();
        let index = crate::catalog_index::CatalogIndex::open(&dir.path().join("search.sqlite")).unwrap();
        let incomplete = json!({"imgid":41,"path":&photo,"version":0,
                                "metadata_incomplete":true,
                                "metadata_incomplete_fields":["exif.capture_offset"],
                                "exif":{"datetime":""}});
        index_imported_metadata(Some(&index), &listed, std::slice::from_ref(&incomplete));
        let variant = index.variant(&path, "").unwrap().expect("incomplete photo gets a CLIP row");
        assert!(index.metadata(variant.id).unwrap().is_none());
        assert_eq!(variant.capture_time_raw, None);
        assert_eq!(variant.capture_time_ns, None);
        let pending = index.pending_analyses(0, 8).unwrap().remove(0);
        assert!(pending.needs_metadata && pending.needs_edited);

        index.store_metadata(variant.id, "{}").unwrap();
        let current = mutation_metadata_snapshot(&index, &path, "").unwrap().unwrap();
        assert!(cache_mutation_metadata(&index, &current, &incomplete).unwrap());
        assert_eq!(index.metadata(variant.id).unwrap().as_deref(), Some("{}"),
                   "an incomplete refresh preserves last-good JSON but marks it for refresh");

        // Mirror the immediate post-edit refresh after apply_updates chose a
        // random invalidation generation. Only the current CAS may restore it.
        let before = mutation_metadata_snapshot(&index, &path, "").unwrap().unwrap();
        index.invalidate_edited(&path, "").unwrap();
        assert!(!cache_mutation_metadata(&index, &before, &incomplete).unwrap());
        let invalid = mutation_metadata_snapshot(&index, &path, "").unwrap().unwrap();
        assert!(invalid.edited.starts_with("invalid:"));
        assert!(cache_mutation_metadata(&index, &invalid, &incomplete).unwrap());
        let restored = index.variant(&path, "").unwrap().unwrap();
        assert_eq!(restored.edited_fingerprint, edited);
        assert!(index.metadata(restored.id).unwrap().is_none(),
                "the incomplete reply still publishes no JSON");
    }

    #[test]
    fn folder_files_order_and_skips() {
        let dir = repo_root().join(format!("build/scratch/folder-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for f in ["b.jpg", "A.CR3", "a.cr3.xmp", "a.ACR", "notes.txt", "movie.mp4", "no-extension",
                  "sub/settings.acr", "sub/readme.pdf", ".hidden/x.jpg", "sub/c.jpg", "Photos Library.photoslibrary/d.jpg"] {
            let p = dir.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, "").unwrap();
        }
        // a link to a folder is listed as one, though the listing calls it a link
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("c.jpg"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), dir.join("link")).unwrap();
        let mut got = Vec::new();
        folder_files(&dir, true, &HashSet::new(), &mut got, &mut cache::Listed::default());
        let names: Vec<String> = got.iter().map(|p| p.strip_prefix(&dir).unwrap().to_string_lossy().into_owned()).collect();
        let _ = std::fs::remove_dir_all(&dir);
        // Files in the current folder come first. Then folders are traversed
        // in case-insensitive name order (link, Photos Library, sub).
        let mut want = vec!["A.CR3", "b.jpg", "movie.mp4"];
        if cfg!(unix) {
            want.push("link/c.jpg");
        }
        if !cfg!(target_os = "macos") {
            want.push("Photos Library.photoslibrary/d.jpg");
        }
        want.push("sub/c.jpg");
        assert_eq!(names, want);
    }

    #[cfg(unix)]
    #[test]
    fn links_to_folders_list_each_photo_once() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("photos");
        for f in ["photos/a.jpg", "photos/sub/b.jpg", "outside/c.jpg", "outside/deep/d.jpg"] {
            let p = temp.path().join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, "").unwrap();
        }
        // to itself, to its parent, to a folder that is listed anyway, and twice to one outside
        symlink(".", root.join("latest")).unwrap();
        symlink("..", root.join("sub/up")).unwrap();
        symlink(root.join("sub"), root.join("again")).unwrap();
        symlink(temp.path().join("outside"), root.join("link")).unwrap();
        symlink(temp.path().join("outside"), root.join("link2")).unwrap();
        let mut got = Vec::new();
        folder_files(&root, true, &HashSet::new(), &mut got, &mut cache::Listed::default());
        let names: Vec<_> = got.iter().map(|p| p.strip_prefix(&root).unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["a.jpg", "link/c.jpg", "link/deep/d.jpg", "sub/b.jpg"]);
        // a folder opened through a link lists its photos under that name
        let mut got = Vec::new();
        folder_files(&root.join("link"), true, &HashSet::new(), &mut got, &mut cache::Listed::default());
        assert_eq!(got, [root.join("link/c.jpg"), root.join("link/deep/d.jpg")]);
    }

    #[test]
    fn unanswered_listing_preserves_the_last_snapshot() {
        assert!(!answered_listing(true, &[json!("/photos/stalled.jpg")]));
        assert!(answered_listing(true, &[]));
        assert!(!answered_listing(false, &[]));
    }

    #[test]
    fn snapshot_without_imgids() {
        let runtime = repo_root().join(format!("build/scratch/snapshot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&runtime);
        let path = snapshot_path(&runtime, "/photos", false, &["/photos/b".into(), "/photos/a".into()]);
        // what changes the folder's photos names another snapshot; skip's order does not
        assert_eq!(path, snapshot_path(&runtime, "/photos", false, &["/photos/a".into(), "/photos/b".into()]));
        assert_ne!(path, snapshot_path(&runtime, "/photos", true, &["/photos/a".into(), "/photos/b".into()]));
        assert_eq!(read_snapshot(&path), None);
        write_snapshot(&path, &[
            json!({ "imgid": 7, "path": "/photos/x.jpg", "rating": 3 }),
            json!({ "imgid": 8, "path": "/photos/y.jpg", "metadata_incomplete": true,
                    "metadata_incomplete_fields": ["metadata.rights"] }),
        ]);
        let got = read_snapshot(&path);
        let _ = std::fs::remove_dir_all(&runtime);
        assert_eq!(got, Some(json!([
            { "path": "/photos/x.jpg", "rating": 3 },
            { "path": "/photos/y.jpg", "metadata_incomplete": true,
              "metadata_incomplete_fields": ["metadata.rights"] },
        ])));
    }

    // the files a deletion names can already be gone, or be named twice (an
    // original and its copy share a sidecar); neither is an error, and
    // nothing is left to send to the Trash. only missing paths and folders
    // are used here, so no test moves a real file to the user's Trash
    #[test]
    fn trashing_missing_files_is_not_an_error() {
        let dir = std::env::temp_dir().join(format!("immage-trash-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let gone = dir.join("a.jpg.xmp");
        let items = vec![gone.clone(), gone, dir.join("b.arw"), dir.clone()];
        let result = tauri::async_runtime::block_on(trash_existing(items));
        // a folder is never trashed by this path
        assert!(dir.is_dir());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(result, Ok(()));
        assert_eq!(tauri::async_runtime::block_on(trash_existing(vec![])), Ok(()));
    }

    // the engine of a RAW with its original rejected and two virtual copies,
    // `rejected` naming which of the copies are
    fn versions_engine(rejected: [bool; 2]) -> impl Fn(Value) -> Result<Value, String> {
        move |req: Value| Ok(match req["cmd"].as_str().unwrap() {
            "import" => json!({ "images": [
                { "imgid": 1, "version": 0, "rejected": true },
                { "imgid": 2, "version": 1, "rejected": rejected[0] },
                { "imgid": 3, "version": 2, "rejected": rejected[1] },
            ] }),
            "sidecars" => json!({ "files": ["/p/a.raw.xmp", "/p/a_01.raw.xmp", "/p/a_02.raw.xmp"] }),
            "remove_copy" => json!({ "files": [format!("/p/a_0{}.raw.xmp", req["imgid"].as_i64().unwrap() - 1)] }),
            other => return Err(format!("unexpected {other}")),
        })
    }

    fn checked(id: i64) -> Checked {
        Checked { id, path: "/p/a.raw".into(), copy: id != 1, version: id - 1, filename: "a.raw".into() }
    }

    #[test]
    fn a_rejected_original_keeps_its_file_while_a_copy_is_not_rejected() {
        let plan = plan_trash(&versions_engine([false, true]), vec![checked(1)]).unwrap();
        assert_eq!(plan.items, Vec::<PathBuf>::new());
        assert!(plan.gone.is_empty() && plan.forget.is_empty() && plan.copies.is_empty());
        assert_eq!(plan.kept, vec![KeptFile { filename: "a.raw".into(), versions: vec![1] }]);
        // a rejected copy in the same batch still goes, alone
        let plan = plan_trash(&versions_engine([false, true]), vec![checked(1), checked(3)]).unwrap();
        assert_eq!(plan.items, vec![PathBuf::from("/p/a_02.raw.xmp")]);
        assert_eq!(plan.copies.len(), 1);
        assert!(plan.gone.is_empty() && plan.forget.is_empty());
    }

    #[test]
    fn a_rejected_original_takes_its_rejected_copies_along() {
        let plan = plan_trash(&versions_engine([true, true]), vec![checked(1)]).unwrap();
        assert_eq!(plan.gone, ["/p/a.raw"]);
        assert_eq!(plan.forget, [1]);
        assert_eq!(plan.items.len(), 4);
        assert!(plan.kept.is_empty());
    }

    #[test]
    fn unknown_versions_delete_nothing() {
        let engine = |req: Value| match req["cmd"].as_str().unwrap() {
            "import" => Ok(json!({ "images": [], "unanswered": ["/p/a.raw"] })),
            other => Err(format!("{other} before the check")),
        };
        let error = plan_trash(&engine, vec![checked(3), checked(1)]).map(|_| ()).unwrap_err();
        assert!(error.contains("nothing was deleted"), "{error}");
    }

    // the split sends only the paths the predicate calls network to direct
    // deletion; nothing here touches the disk or the user's Trash
    #[test]
    fn network_files_are_split_from_trashable_ones() {
        let items = vec![PathBuf::from("/mnt/nas/a.arw"), PathBuf::from("/home/me/b.arw"), PathBuf::from("/mnt/nas/a.arw.xmp")];
        let (network, local) = split_network(items, |p| p.starts_with("/mnt/nas"));
        assert_eq!(network, vec![PathBuf::from("/mnt/nas/a.arw"), PathBuf::from("/mnt/nas/a.arw.xmp")]);
        assert_eq!(local, vec![PathBuf::from("/home/me/b.arw")]);
    }

    #[test]
    fn refreshed_mutation_metadata_is_searchable_without_folder_reimport() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("edited.jpg");
        std::fs::write(&photo, b"disposable photo bytes").unwrap();
        let index = crate::catalog_index::CatalogIndex::open(&dir.path().join("search.sqlite")).unwrap();
        let fixture: Value = serde_json::from_str(include_str!("../tests/engine-replies/import.json")).unwrap();
        let mut image = fixture[2]["reply"]["images"][0].clone();
        image["imgid"] = json!(712);
        image["path"] = json!(photo);
        image["filename"] = json!("edited.jpg");
        image["version"] = json!(0);
        image["copy"] = json!(false);
        image["rating"] = json!(2);
        image["keywords"] = json!(["Places|Old"]);
        index_imported_metadata(Some(&index), &Mutex::new(cache::Listed::default()), std::slice::from_ref(&image));

        let other = dir.path().join("other.jpg");
        std::fs::write(&other, b"another disposable photo").unwrap();
        let mut other_image = image.clone();
        other_image["path"] = json!(other);
        other_image["filename"] = json!("other.jpg");
        other_image["rating"] = json!(1);
        other_image["keywords"] = json!(["Places|Other"]);
        index_imported_metadata(Some(&index), &Mutex::new(cache::Listed::default()), std::slice::from_ref(&other_image));

        let mut args = crate::local_search::LocalSearchArgs::default();
        args.filters.min_rating = 2;
        args.filters.keywords = vec!["Places|Old".into()];
        let root = dir.path().to_path_buf();
        let page = crate::local_search::retrieve(&index, &args, std::slice::from_ref(&root), &[], None, || false).unwrap();
        assert_eq!(page.items.len(), 1);

        // This mirrors Engine::Link after a successful native sidecar mutation.
        let stale_same_photo = mutation_metadata_snapshot(&index, photo.to_str().unwrap(), "").unwrap().unwrap();
        std::fs::write(dir.path().join("edited.jpg.xmp"), b"updated rating and keywords").unwrap();
        index.invalidate_edited(photo.to_str().unwrap(), "").unwrap();
        assert!(!cache_mutation_metadata(&index, &stale_same_photo, &image).unwrap(),
            "a reply from before the mutation must not publish");
        args.filters.min_rating = 5;
        args.filters.keywords = vec!["Places|Updated".into()];
        assert!(crate::local_search::retrieve(&index, &args, std::slice::from_ref(&root), &[], None, || false)
            .unwrap().items.is_empty());

        image["rating"] = json!(5);
        image["keywords"] = json!(["Places|Updated"]);
        let current_snapshot = mutation_metadata_snapshot(&index, photo.to_str().unwrap(), "").unwrap().unwrap();
        assert_ne!(metadata_refresh_key(&stale_same_photo), metadata_refresh_key(&current_snapshot),
            "each invalidation generation must get a distinct queue key");
        // A concurrent metadata change in another photo must not drop this
        // photo's independent, fingerprint-guarded refresh.
        index.invalidate_edited(other.to_str().unwrap(), "").unwrap();
        assert!(cache_mutation_metadata(&index, &current_snapshot, &image).unwrap());
        let page = crate::local_search::retrieve(&index, &args, &[root], &[], None, || false).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].image.rating, 5);
        assert_eq!(page.items[0].image.keywords, ["Places|Updated"]);

        let stale_clear = mutation_metadata_snapshot(&index, photo.to_str().unwrap(), "").unwrap().unwrap();
        index.clear().unwrap();
        assert!(!cache_mutation_metadata(&index, &stale_clear, &image).unwrap(),
            "a late response must not recreate a cleared cache row");
        assert_eq!(index.counts().unwrap().variants, 0);
    }

    #[test]
    fn the_server_listing_branch_lays_the_overrides_over_pages_and_known_values() {
        use crate::mirror_overrides::{FieldOverride, Overrides};
        let config = crate::morf_photo::Config {
            enabled: true,
            sync_thumbnails: false,
            url: "http://nas.example:8080".into(),
            server_path: "/photos/".into(),
            local_path: "/mnt/photos".into(),
        };
        let mut overrides = Overrides::default();
        overrides.note_fields("/photos/b.ARW", 0, FieldOverride { rating: Some(5), ..Default::default() },
                              std::time::Instant::now());
        let image = |name: &str| -> LibraryImage {
            serde_json::from_value(json!({
                "imgid": 0, "path": format!("/mnt/photos/{name}"), "filename": name, "rating": 1,
                "rejected": false, "labels": 0, "edited": false, "width": 0, "height": 0, "location": null,
                "keywords": [], "version": 0, "copy": false,
                "exif": { "maker": "", "model": "", "lens": "", "body_serial": "", "exposure": 0, "aperture": 0,
                          "iso": 0, "focal_length": 0, "exposure_bias": 0, "focus_distance": 0,
                          "datetime": "", "capture_time_raw": "", "file_datetime": "" }
            })).unwrap()
        };
        let (dir, skip) = (PathBuf::from("/mnt/photos"), HashSet::new());
        let overlay = Overlay { config: &config, overrides: &overrides, mapped: &dir, recursive: false, dir: &dir,
                                skip: &skip };
        let mut page = vec![image("a.ARW"), image("b.ARW")];
        overlay.apply(&mut page, &mut HashSet::new());
        let rating = |images: &[LibraryImage], name: &str| images.iter().find(|i| i.filename == name).unwrap().rating;
        assert_eq!((rating(&page, "a.ARW"), rating(&page, "b.ARW")), (1, 5));
        let known = known_value([image("a.ARW"), image("b.ARW")].iter()).unwrap();
        let known = overlay.known(known);
        assert_eq!(known[1]["rating"], 5);
        assert_eq!(known[0]["rating"], 1);
    }
}

#[cfg(test)]
mod paired_jpeg_tests {
    use super::paired_jpeg_size_at;

    #[test]
    fn finds_the_same_name_jpeg_and_reads_its_stored_size() {
        let dir = std::env::temp_dir().join(format!("immage-pair-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        image::RgbImage::new(54, 20).save(dir.join("P1.JPG")).unwrap();
        std::fs::write(dir.join("P1.ORF"), b"raw").unwrap();
        std::fs::write(dir.join("P2.ORF"), b"raw").unwrap();
        assert_eq!(paired_jpeg_size_at(&dir.join("P1.ORF")), Some([54, 20]));
        assert_eq!(paired_jpeg_size_at(&dir.join("P2.ORF")), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_dragged_file_keeps_its_name() {
        use std::os::unix::ffi::OsStrExt;
        use std::path::Path;
        let uri = |p: &str| drag::file_uri(Path::new(p));
        assert_eq!(uri("/a/b-1.orf"), "file:///a/b-1.orf");
        assert_eq!(uri("/a/Trip #2/100%.jpg"), "file:///a/Trip%20%232/100%25.jpg");
        assert_eq!(uri("/a/a%41?.jpg"), "file:///a/a%2541%3F.jpg");
        assert_eq!(uri("/a/é.jpg"), "file:///a/%C3%A9.jpg");
        assert_eq!(drag::file_uri(Path::new(std::ffi::OsStr::from_bytes(b"/a/\xe9.jpg"))), "file:///a/%E9.jpg");
    }
}
