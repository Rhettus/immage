// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Faces commands: people and their faces, the review decisions (name, merge, remove,
//! "not this person", "not a face"), covers, face crops, eye state and deleting everything. The
//! switch itself is `analysis_set` for `AnalysisId::Faces` (pack_cmds.rs), off until the user
//! turns it on. Every change asks the service to recompute names and groups and tells the page
//! with the `faces-changed` event; scan progress arrives as `faces-progress`.
use crate::faces_detect as det;
use crate::faces_models::{self as fm};
use crate::faces_store::{ClusterRow, FaceFilter, FaceRow, FaceTotals, PersonRow};
use crate::pack_cmds::AiState;
use crate::settings::Settings;
use crate::AppState;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(serde::Serialize, specta::Type)]
pub struct FacesStatus {
    /// The Faces switch (Preferences > AI models).
    pub enabled: bool,
    /// The embedding network in use: "sface" (default) or "arcface" (hidden setting `faces.recognizer`, local file only).
    pub recognizer: String,
    /// The YuNet and SFace pack is installed.
    pub installed: bool,
    /// The user has supplied the eye-state model (optional, never downloaded).
    pub eyes_available: bool,
    pub totals: FaceTotals,
    /// Photos scanned in this session and the faces found in them.
    pub scanned: u32,
    pub faces_found: u32,
    /// Photos still to scan, once counted.
    pub pending: Option<u32>,
    pub folders_waiting: u32,
    /// Library folders that do not answer now (an unplugged drive, a share that is down).
    pub offline_folders: u32,
    /// Library folders on a network share that Faces does not scan (not allowed for Faces).
    pub skipped_network_sources: u32,
    /// Milliseconds of the last photo's detection and embedding, once measured.
    pub infer_ms: Option<u32>,
    /// "ok", "retrying" or "blocked", with the reason once not ok.
    pub health: String,
    pub failure: Option<String>,
    pub undo: Option<String>,
    /// People's own Stop (`faces_pause`): scanning waits; Smart search and the rest carry on.
    pub paused: bool,
    /// The face data's identity, new after Delete all or a restore: the page drops the face pictures it holds when it
    /// changes. None while there is no face data.
    pub instance: Option<String>,
    /// Immage Accelerator face sync state, when the Accelerator is configured and serving faces.
    pub accelerator: Option<crate::morf_faces::AcceleratorFacesStatus>,
}

/// Runs a command's work on a blocking thread, off the window's event loop (AGENTS.md, Threads and blocking):
/// every People command reads or writes faces.sqlite, files or the mount table.
async fn blocking<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app)).await.map_err(|e| e.to_string())?
}

/// A setting that changes what a scan finds: a running service looks again now. Nothing starts a scan while People
/// is off (faces_service.rs `may_scan`), so a service that is not running is left alone.
fn nudge(ai: &AiState) {
    if let Some(service) = ai.people.started().filter(|_| crate::faces_service::may_scan(&ai.faces, &ai.faces_runtime)) {
        service.retry();
        service.wake();
    }
}

fn changed(app: &AppHandle, ai: &AiState) {
    // a service that is not running recomputes names and groups when it starts
    if let Some(service) = ai.people.started() { service.request_analysis(); }
    let _ = app.emit("faces-changed", ());
}

#[tauri::command]
#[specta::specta]
pub async fn faces_status(app: AppHandle) -> Result<FacesStatus, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let enabled = ai.faces.enabled();
        // nothing is opened or started for someone who has not turned People on (people.rs): the scan service runs
        // only while People is on, and the store is read while off only when there is face data to show
        let service = if enabled { Some(ai.people.service()?) } else { ai.people.started() };
        let store = if enabled || ai.people.exists() { Some(ai.people.store()?) } else { None };
        let progress = service.map(|s| s.progress()).unwrap_or_default();
        let (infer_ms, _) = service.map(|s| s.speed()).unwrap_or_default();
        let health = service.map(|s| s.health());
        let offline_folders = if enabled { offline_count(&ai.faces_runtime) } else { 0 };
        Ok(FacesStatus {
            enabled,
            recognizer: if ai.faces.recognizer(&ai.faces_runtime) == fm::Recognizer::Arcface { "arcface" } else { "sface" }.to_string(),
            installed: ai.faces.installed(),
            eyes_available: ai.faces.eyes().is_some(),
            totals: store.map(|s| s.totals()).transpose()?.unwrap_or_default(),
            scanned: progress.scanned as u32,
            faces_found: progress.faces_found as u32,
            pending: progress.pending,
            folders_waiting: progress.folder_pending,
            offline_folders,
            skipped_network_sources: if enabled { crate::faces_service::skipped_network_sources(&ai.faces_runtime, crate::volumes::MountSnapshot::take()) } else { 0 },
            infer_ms,
            health: health.as_ref().map_or("ok", |h| h.state).to_string(),
            failure: health.and_then(|h| h.reason.map(str::to_string)),
            undo: store.and_then(|s| s.can_undo()),
            instance: store.map(|s| s.instance()).transpose()?,
            paused: ai.faces.paused(),
            accelerator: service.and_then(|s| s.accelerator()),
        })
    })
    .await
}

/// Library folders that do not answer. Folders on a network share are not asked at all (the rule is
/// to keep off shares unless told otherwise), and the answer is kept for 30 s so the status poll never
/// waits on a slow drive more than once in that time.
fn offline_count(runtime: &Path) -> u32 {
    static LAST: std::sync::Mutex<Option<(std::time::Instant, u32)>> = std::sync::Mutex::new(None);
    if let Some((at, n)) = *LAST.lock().unwrap() {
        if at.elapsed() < std::time::Duration::from_secs(30) {
            return n;
        }
    }
    let n = offline_with(runtime, &crate::volumes::MountSnapshot::take(), &|p| crate::volumes::answering(p));
    *LAST.lock().unwrap() = Some((std::time::Instant::now(), n));
    n
}

fn offline_with(runtime: &Path, snapshot: &crate::volumes::MountSnapshot, answers: &dyn Fn(&Path) -> bool) -> u32 {
    let selection = crate::search_analysis::library_selection(runtime);
    selection["folders"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str())
        .filter(|f| !snapshot.is_network(Path::new(f)) && !answers(Path::new(f)))
        .count() as u32
}

/// Scans a folder and its subfolders once, whether or not it is in the library. Needs the pack.
#[tauri::command]
#[specta::specta]
pub async fn faces_scan_folder(app: AppHandle, path: String) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        scan_folder(&ai, path, true, false)
    })
    .await
}

/// `faces_scan_folder` with the choice of subfolders (only that folder when `subfolders` is false) and of
/// network shares: a folder on one is refused unless `allow_network` is true.
#[tauri::command]
#[specta::specta]
pub async fn faces_scan_folder_with(app: AppHandle, path: String, subfolders: bool, allow_network: bool) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        scan_folder(&ai, path, subfolders, allow_network)
    })
    .await
}

fn refuse_network(folder: &Path, allow_network: bool, snapshot: &crate::volumes::MountSnapshot) -> Result<(), String> {
    if !allow_network && snapshot.is_network(folder) {
        return Err("That folder is on a network share. Faces does not read network shares unless you allow it for that folder.".into());
    }
    Ok(())
}

/// Allows (or stops allowing) Faces to scan a library source on a network share. Off for every source until then.
#[tauri::command]
#[specta::specta]
pub async fn faces_network_source(app: AppHandle, path: String, allowed: bool) -> Result<Vec<String>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let settings = app.state::<Settings>();
        let p = PathBuf::from(&path);
        if !p.is_absolute() {
            return Err("Choose a folder".into());
        }
        let mut list: Vec<String> = crate::faces_service::allowed_sources(&ai.faces_runtime).iter().filter_map(|p| p.to_str().map(str::to_string)).collect();
        list.retain(|x| *x != path);
        if allowed {
            list.push(path);
        }
        settings.set(crate::faces_service::NETWORK_SOURCES_KEY, &serde_json::to_string(&list).map_err(|e| e.to_string())?)?;
        changed(app, &ai);
        Ok(list)
    })
    .await
}

fn scan_folder(ai: &AiState, path: String, subfolders: bool, allow_network: bool) -> Result<(), String> {
    if !ai.faces.installed() {
        return Err("Install the Faces model first".into());
    }
    // a scan is asked for only while People is on, with its consent recorded here (faces_service.rs `may_ask`);
    // stopped, the folder waits for Resume
    if !crate::faces_service::may_ask(&ai.faces, &ai.faces_runtime) {
        return Err("Turn People on first".into());
    }
    let folder = PathBuf::from(path);
    if !folder.is_absolute() {
        return Err("Choose a folder".into());
    }
    // judged from the mount table before the folder is looked at: nothing on a share is touched
    refuse_network(&folder, allow_network, &crate::volumes::MountSnapshot::take())?;
    if !folder.is_dir() {
        return Err("Choose a folder".into());
    }
    let allowed = || crate::faces_service::may_ask(&ai.faces, &ai.faces_runtime);
    if !ai.people.service()?.scan_folder(folder, subfolders, allow_network, allowed) {
        return Err("Turn People on first".into());
    }
    Ok(())
}

/// The settings Preferences > Faces shows.
#[derive(serde::Serialize, specta::Type)]
pub struct FacesSettings {
    pub enabled: bool,
    /// "catalog" or "folder"
    pub scope: String,
    /// "loose", "balanced" or "strict"
    pub strictness: String,
    /// "sface" or "arcface"
    pub recognizer: String,
    /// The long edge photos are decoded at for detection: 1024, 1600 or 2048 (larger also looks at tiles for small faces).
    pub detect_size: u32,
    /// The local ArcFace file is in place with the right hash (the only thing that lets it be chosen).
    pub arcface_available: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn faces_settings(app: AppHandle) -> Result<FacesSettings, String> {
    blocking(app, move |app| Ok(settings_of(&app.state::<AiState>()))).await
}

fn settings_of(ai: &AiState) -> FacesSettings {
    FacesSettings {
        enabled: ai.faces.enabled(),
        scope: if crate::faces_service::scope_is_folder(&ai.faces_runtime) { "folder" } else { "catalog" }.to_string(),
        strictness: fm::wanted_strictness(&ai.faces_runtime).name().to_string(),
        recognizer: if ai.faces.recognizer(&ai.faces_runtime) == fm::Recognizer::Arcface { "arcface" } else { "sface" }.to_string(),
        detect_size: fm::wanted_detect_size(&ai.faces_runtime),
        arcface_available: ai.faces.arcface().is_some(),
    }
}

/// Chooses the embedding network: "sface" (default) or "arcface" (needs the local file, refused with the reason otherwise).
/// Photos made by the other network are re-embedded by the running scan (names kept, as with `faces_reprocess`).
#[tauri::command]
#[specta::specta]
pub async fn faces_set_recognizer(app: AppHandle, kind: String) -> Result<FacesSettings, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let settings = app.state::<Settings>();
        ai.faces.choose_recognizer(&ai.faces_runtime, &settings, &kind)?;
        nudge(&ai);
        changed(app, &ai);
        Ok(settings_of(&ai))
    })
    .await
}

/// Sets the detection size. Photos scanned at another size are scanned again (naming is kept), so the page confirms first.
#[tauri::command]
#[specta::specta]
pub async fn faces_set_detect_size(app: AppHandle, size: u32) -> Result<FacesSettings, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let settings = app.state::<Settings>();
        if !fm::DETECT_SIZES.contains(&size) {
            return Err("Detection size is 1024, 1600 or 2048".into());
        }
        settings.set("faces.detect_size", &size.to_string())?;
        nudge(&ai);
        let _ = app.emit("faces-changed", ());
        Ok(settings_of(&ai))
    })
    .await
}

/// Sets how readily faces are called the same person and regroups at once; nothing is scanned again.
#[tauri::command]
#[specta::specta]
pub async fn faces_set_strictness(app: AppHandle, level: String) -> Result<FacesSettings, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let settings = app.state::<Settings>();
        let s = fm::Strictness::parse(&level).ok_or("Strictness is loose, balanced or strict")?;
        settings.set("faces.strictness", s.name())?;
        changed(app, &ai);
        Ok(settings_of(&ai))
    })
    .await
}

/// Scans every photo again (Catalog, or the folders asked for), keeping people and review decisions: a new face is
/// matched to an old one by where it is in its photo, so a face named Ann stays Ann when another model re-embeds it.
/// Faces the model no longer finds lose their naming; progress comes through `faces-progress` as in any scan.
#[tauri::command]
#[specta::specta]
pub async fn faces_reprocess(app: AppHandle) -> Result<u32, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        if !ai.faces.installed() {
            return Err("Install the Faces model first".into());
        }
        let marked = ai.people.store()?.mark_all_stale()?;
        nudge(&ai);
        let _ = app.emit("faces-changed", ());
        Ok(marked)
    })
    .await
}

/// Stops or resumes People's scanning only (until a restart): Smart search and other background analysis carry on.
#[tauri::command]
#[specta::specta]
pub async fn faces_pause(app: AppHandle, paused: bool) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        // Resume carries on where Stop left the scan: nothing asked for before is put back in the queue (`wake` would)
        ai.faces.set_paused(paused);
        let _ = app.emit("faces-changed", ());
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_retry(app: AppHandle) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        if let Ok(service) = ai.people.service() { service.retry(); }
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_people(app: AppHandle, include_removed: bool) -> Result<Vec<PersonRow>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.list_people(include_removed)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_groups(app: AppHandle) -> Result<Vec<ClusterRow>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.list_clusters()
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_list(app: AppHandle, filter: FaceFilter, offset: u32, limit: u32) -> Result<Vec<FaceRow>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.list_faces(&filter, offset, limit.clamp(1, 2000))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_person_create(app: AppHandle, name: String, faces: Vec<i64>) -> Result<i64, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let id = ai.people.store()?.create_person(&name, &faces)?;
        changed(app, &ai);
        Ok(id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_person_rename(app: AppHandle, id: i64, name: String) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.rename_person(id, &name)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_person_merge(app: AppHandle, from: i64, into: i64) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.merge(from, into)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// "Remove person" (hide and exclude from suggestions) or restore.
#[tauri::command]
#[specta::specta]
pub async fn faces_person_remove(app: AppHandle, id: i64, removed: bool) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.set_ignored(id, removed)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_person_cover(app: AppHandle, id: i64, face: i64) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.set_cover(id, face)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// Names faces after a person: the bulk assign and the confirm of a suggestion.
#[tauri::command]
#[specta::specta]
pub async fn faces_assign(app: AppHandle, person: i64, faces: Vec<i64>) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.assign(person, &faces)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn faces_unassign(app: AppHandle, faces: Vec<i64>) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.unassign(&faces)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// "Not this person": rejects a suggestion or a naming, for good.
#[tauri::command]
#[specta::specta]
pub async fn faces_not_person(app: AppHandle, person: i64, faces: Vec<i64>) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.reject_for_person(person, &faces)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// "Not a face": a false detection.
#[tauri::command]
#[specta::specta]
pub async fn faces_not_face(app: AppHandle, faces: Vec<i64>) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.reject_faces(&faces)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// Takes faces back from "not a face".
#[tauri::command]
#[specta::specta]
pub async fn faces_unignore(app: AppHandle, faces: Vec<i64>) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.unignore_faces(&faces)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// The photos the scan could not read, for the strip's "Show".
#[tauri::command]
#[specta::specta]
pub async fn faces_failed_photos(app: AppHandle, limit: u32) -> Result<Vec<String>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.failed_photos(limit.clamp(1, 1000))
    })
    .await
}

/// The merge suggestions for the groups, people and skips in a store (also used by the command line).
pub fn compute_suggestions(store: &crate::faces_store::FaceStore, runtime: &Path, r: fm::Recognizer, th: &fm::Thresholds) -> Result<Vec<crate::faces_cluster::MergeSuggestion>, String> {
    let model = fm::version_for(runtime, r);
    let mut groups = store.group_members(&model)?;
    // the matrix is over the groups: the biggest 1500 are compared
    groups.sort_by_key(|g| std::cmp::Reverse(g.1.len()));
    groups.truncate(1500);
    let people = store.people_members(&model)?;
    let skips = store.suggestion_skips()?;
    let g: Vec<(i64, Vec<&[f32]>)> = groups.iter().map(|(i, m)| (*i, m.iter().map(Vec::as_slice).collect())).collect();
    let p: Vec<(i64, Vec<&[f32]>)> = people.iter().map(|(i, m)| (*i, m.iter().map(Vec::as_slice).collect())).collect();
    Ok(crate::faces_cluster::merge_suggestions(&g, &p, th, &skips, 200))
}

/// Joins two unnamed groups without naming them (undoable). The analysis keeps them together afterwards.
#[tauri::command]
#[specta::specta]
pub async fn faces_merge_groups(app: AppHandle, from_group: i64, into_group: i64) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.merge_groups(from_group, into_group)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// "Not the same" for two groups, two people, or a group and a person; remembered, so the suggestions and the
/// automatic merge leave the pair alone (undoable).
#[tauri::command]
#[specta::specta]
pub async fn faces_not_same(app: AppHandle, a: crate::faces_store::Side, b: crate::faces_store::Side) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.not_same(a, b)?;
        changed(app, &ai);
        Ok(())
    })
    .await
}

/// Pairs the page may offer to join: groups that look like one person, a group that looks like a named
/// person (using all their confirmed faces), two people that look alike. Strongest first; only a suggestion.
#[tauri::command]
#[specta::specta]
pub async fn faces_merge_suggestions(app: AppHandle) -> Result<Vec<crate::faces_cluster::MergeSuggestion>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let r = ai.faces.recognizer(&ai.faces_runtime);
        compute_suggestions(ai.people.store()?, &ai.faces_runtime, r, &fm::thresholds_for(r, fm::wanted_strictness(&ai.faces_runtime)))
    })
    .await
}

/// A photo on a person's page: what its thumbnail needs.
#[derive(serde::Serialize, specta::Type)]
pub struct PersonPhoto {
    pub path: String,
    /// The session's handle; the engine reads the file only if it has to make a thumbnail.
    pub imgid: i64,
    /// Immage Accelerator has the photo, unedited: its thumbnail is the one to show.
    pub served: bool,
}
#[derive(serde::Serialize, specta::Type)]
pub struct PersonPhotoPage {
    pub photos: Vec<PersonPhoto>,
    /// Shots, not files (see `person_photos`).
    pub total: u32,
}

/// The photos of a person, one page: confirmed first, then those with a suggested face of theirs.
#[tauri::command]
#[specta::specta]
pub async fn faces_person_photos(app: AppHandle, person: i64, offset: u32, limit: u32) -> Result<PersonPhotoPage, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let page = ai.people.store()?.person_photos(person, offset, limit.clamp(1, 5000))?;
        let state = app.state::<AppState>();
        let served = crate::mirror_query::served(
            &state.runtime,
            &crate::morf_photo::load(&state.runtime),
            &state.mirror.snapshot(),
            &page.paths.iter().map(Path::new).collect::<Vec<_>>(),
        );
        let photos = page.paths.into_iter().zip(served)
            .map(|(path, served)| PersonPhoto { imgid: state.tagged.cached_photo(&path, 0), path, served })
            .collect();
        Ok(PersonPhotoPage { photos, total: page.total })
    })
    .await
}

/// The faces of one photo for the editor's overlay (read only, one indexed query).
#[tauri::command]
#[specta::specta]
pub async fn faces_photo_faces(app: AppHandle, path: String) -> Result<Vec<crate::faces_store::PhotoFace>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        ai.people.store()?.photo_faces(&path)
    })
    .await
}

/// The faces of the photo open in the editor, placed on its picture as shown: a face is kept in the photo as its file
/// shows it, and the edit's crop, straighten, rotation and lens corrections move it (the engine's `points` with
/// `from: "oriented"`, engine/masks.c). A box is the rectangle around its four corners there; a face the crop leaves out
/// is not listed.
#[tauri::command]
#[specta::specta]
pub async fn faces_photo_faces_shown(app: AppHandle, path: String) -> Result<Vec<crate::faces_store::PhotoFace>, String> {
    blocking(app, move |app| {
        let faces = app.state::<AiState>().people.store()?.photo_faces(&path)?;
        if faces.is_empty() {
            return Ok(faces);
        }
        let corners: Vec<f32> = faces.iter().flat_map(|f| [f.x, f.y, f.x + f.w, f.y, f.x, f.y + f.h, f.x + f.w, f.y + f.h]).collect();
        // the engine maps through the photo it has open, and refuses when that is not `path`
        let req = serde_json::json!({ "cmd": "points", "points": corners, "from": "oriented", "path": path });
        let reply = app.state::<AppState>().request("faces_photo_faces_shown", req)?;
        let shown: Vec<f32> = reply["points"].as_array().ok_or("no points")?.iter().map(|v| v.as_f64().unwrap_or(f64::NAN) as f32).collect();
        Ok(placed(faces, &shown))
    })
    .await
}

/// Faces moved to the rectangles around their shown corners (four x, y pairs each); one wholly outside the picture is left out.
fn placed(faces: Vec<crate::faces_store::PhotoFace>, shown: &[f32]) -> Vec<crate::faces_store::PhotoFace> {
    faces
        .into_iter()
        .zip(shown.as_chunks::<8>().0)
        .filter_map(|(mut f, c)| {
            let xs = [c[0], c[2], c[4], c[6]];
            let ys = [c[1], c[3], c[5], c[7]];
            if xs.iter().chain(&ys).any(|v| !v.is_finite()) {
                return None;
            }
            let (x0, x1) = (xs.iter().copied().fold(f32::INFINITY, f32::min), xs.iter().copied().fold(f32::NEG_INFINITY, f32::max));
            let (y0, y1) = (ys.iter().copied().fold(f32::INFINITY, f32::min), ys.iter().copied().fold(f32::NEG_INFINITY, f32::max));
            let (x0, y0, x1, y1) = (x0.max(0.0), y0.max(0.0), x1.min(1.0), y1.min(1.0));
            if x1 <= x0 || y1 <= y0 {
                return None;
            }
            (f.x, f.y, f.w, f.h) = (x0, y0, x1 - x0, y1 - y0);
            Some(f)
        })
        .collect()
}

/// What a Find People filter allows and denies, as paths, for a grid filtered on the page. Empty while Faces is off.
#[derive(serde::Serialize, specta::Type)]
pub struct FilterPaths {
    /// Only these photos pass; None when the filter has no positive condition.
    pub allow: Option<Vec<String>>,
    /// These photos never pass.
    pub deny: Vec<String>,
}
#[tauri::command]
#[specta::specta]
pub async fn faces_filter_paths(app: AppHandle, people: crate::search_filters::PeopleFilter) -> Result<FilterPaths, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        // People off: nobody is known here, so included people are in no photo (search_filters.rs `PeopleFilter`)
        if !ai.faces.enabled() {
            return Ok(FilterPaths { allow: (!people.include.is_empty()).then(Vec::new), deny: Vec::new() });
        }
        let s = ai.people.store()?.filter_paths(&people)?;
        Ok(FilterPaths { allow: s.allow.map(|a| a.into_iter().collect()), deny: s.deny.into_iter().collect() })
    })
    .await
}

/// What Preferences > Faces shows: counts, sizes on disk and the model in use. Read only.
#[derive(serde::Serialize, specta::Type)]
pub struct FacesStats {
    pub store: crate::faces_store::StoreStats,
    /// Bytes in the face picture cache.
    pub crops_bytes: u64,
    pub crops_files: u32,
    /// "sface" or "arcface", and the model version new scans store.
    pub recognizer: String,
    pub model_version: String,
    pub pack_installed: bool,
    pub eyes_available: bool,
    pub arcface_available: bool,
}

/// Bytes and files in a folder and the folders in it.
fn dir_stats(dir: &Path) -> (u64, u32) {
    let Ok(read) = std::fs::read_dir(dir) else { return (0, 0) };
    read.flatten().fold((0, 0), |(b, n), e| match e.metadata() {
        Ok(m) if m.is_dir() => {
            let (b2, n2) = dir_stats(&e.path());
            (b + b2, n + n2)
        }
        Ok(m) if m.is_file() => (b + m.len(), n + 1),
        _ => (b, n),
    })
}

#[tauri::command]
#[specta::specta]
pub async fn faces_stats(app: AppHandle) -> Result<FacesStats, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let r = ai.faces.recognizer(&ai.faces_runtime);
        let (crops_bytes, crops_files) = dir_stats(&ai.faces_crops);
        Ok(FacesStats {
            store: ai.people.store()?.stats()?,
            crops_bytes,
            crops_files,
            recognizer: if r == fm::Recognizer::Arcface { "arcface" } else { "sface" }.to_string(),
            model_version: fm::version_for(&ai.faces_runtime, r),
            pack_installed: ai.faces.installed(),
            eyes_available: ai.faces.eyes().is_some(),
            arcface_available: ai.faces.arcface().is_some(),
        })
    })
    .await
}

/// Reverses the latest change; returns what it was.
#[tauri::command]
#[specta::specta]
pub async fn faces_undo(app: AppHandle) -> Result<Option<String>, String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let label = ai.people.store()?.undo_last()?;
        if label.is_some() {
            changed(app, &ai);
        }
        Ok(label)
    })
    .await
}

/// Deletes every face, person, group and crop, and the copies of face data kept from earlier restores, and turns the
/// switch off so nothing is scanned again unasked. A scan in progress stops at its next photo, and the photo it is on
/// is refused its write (faces_store.rs `put_scan_at`). Backups the user saved elsewhere are not touched.
#[tauri::command]
#[specta::specta]
pub async fn faces_delete_all(app: AppHandle) -> Result<(), String> {
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let settings = app.state::<Settings>();
        ai.faces.enabled_flag().store(false, Ordering::Release);
        settings.set(crate::analysis_settings::enabled_key(crate::analysis_settings::AnalysisId::Faces), "0")?;
        if let Some(service) = ai.people.started() {
            service.forget_folders();
        }
        if ai.people.exists() {
            ai.people.store()?.delete_all()?;
        }
        // both are tried, and what could not be removed is said: the user was told it is gone
        let left: Vec<String> = [clear_crops(&ai.faces_crops), remove_restore_copies(&ai.faces_runtime)]
            .into_iter().filter_map(|r| r.err()).map(|e| e.to_string()).collect();
        let _ = app.emit("faces-changed", ());
        if left.is_empty() { Ok(()) } else { Err(format!("Some face data could not be removed: {}", left.join("; "))) }
    })
    .await
}

/// The face data the backup kept from before each restore (`backups/pre-restore-*/faces`).
fn remove_restore_copies(runtime: &Path) -> std::io::Result<()> {
    let read = match std::fs::read_dir(runtime.join("backups")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        r => r?,
    };
    // one that cannot be removed does not keep the others
    let mut failed = Ok(());
    for e in read {
        let e = e?;
        if e.file_name().to_str().is_some_and(|n| n.starts_with("pre-restore-")) {
            let dir = e.path().join("faces");
            match std::fs::remove_dir_all(&dir) {
                Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
                    failed = Err(std::io::Error::new(err.kind(), format!("{}: {err}", dir.display())));
                }
                _ => {}
            }
        }
    }
    failed
}

/// Empties the face picture cache (the folder is made again by the next crop).
fn clear_crops(dir: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

// ---- crops -------------------------------------------------------------------

/// The square, in pixels, around a face: its longer side times `margin`, moved inside the picture
/// and no bigger than it. Returns (x, y, side).
pub fn crop_rect(f: &FaceRow, img_w: u32, img_h: u32, margin: f32) -> (u32, u32, u32) {
    let (w, h) = (img_w as f32, img_h as f32);
    let side = ((f.w * w).max(f.h * h) * margin).clamp(8.0, w.min(h));
    let (cx, cy) = ((f.x + f.w / 2.0) * w, (f.y + f.h / 2.0) * h);
    let x = (cx - side / 2.0).clamp(0.0, w - side);
    let y = (cy - side / 2.0).clamp(0.0, h - side);
    (x.round() as u32, y.round() as u32, (side.round() as u32).min(img_w).min(img_h).max(1))
}

const CROP_EDGE: u32 = 2048;

/// A photo's picture for Faces, at most `edge` on the long side. A photo on a network share is read only when
/// `network_ok`: Faces does not read shares unless the user allows it (`refuse_network`), while a cull, whose
/// folder the user chose for that run, passes true.
pub(crate) fn load_picture(engine: &crate::engine::Tagged, output: &crate::frame_output::FrameOutput, path: &str, edge: u32, network_ok: bool) -> Result<image::RgbImage, String> {
    if !network_ok && crate::volumes::on_network(Path::new(path)) {
        return Err("That photo is on a network share. Faces does not read network shares unless you allow it.".into());
    }
    if !crate::volumes::answering(Path::new(path)) {
        return Err("The photo's volume is not responding".into());
    }
    if let Some(p) = crate::analysis_image::picture_at(Path::new(path), edge) {
        return Ok(p.rgb);
    }
    let tag = engine.tag();
    let out = output.path(&format!("faces-crop-{tag}.jpg"));
    let imgid = engine.cached_photo(path, 0);
    let preview = (|| {
        engine.request(tag, serde_json::json!({"cmd":"analysis_preview","imgid":imgid,"subject":"original","out":out}))?;
        crate::frame_output::FrameOutput::read(&out).map_err(|e| e.to_string())
    })();
    output.remove(&out);
    let mut reader = image::ImageReader::new(std::io::Cursor::new(preview?));
    reader.set_format(image::ImageFormat::Jpeg);
    reader.decode().map(|i| i.to_rgb8()).map_err(|e| e.to_string())
}

fn write_crop(img: &image::RgbImage, f: &FaceRow, size: u32, file: &Path) -> Result<(), String> {
    let (x, y, side) = crop_rect(f, img.width(), img.height(), 1.6);
    let crop = image::imageops::crop_imm(img, x, y, side, side).to_image();
    let small = image::imageops::resize(&crop, size, size, image::imageops::FilterType::Lanczos3);
    let tmp = file.with_extension("tmp");
    let mut out = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85).encode_image(&small).map_err(|e| e.to_string())?;
    drop(out);
    std::fs::rename(&tmp, file).map_err(|e| e.to_string())
}

/// A face's picture as a JPEG file in the local cache, made from the source photo the first time it
/// is asked for (`size` 32 to 512). The cache holds no more than a few thousand and is emptied by
/// `faces_delete_all`.
#[tauri::command]
#[specta::specta]
pub async fn faces_crop(app: AppHandle, face: i64, size: u32) -> Result<String, String> {
    let file = crop_file(app, face, size).await?;
    Ok(file.to_string_lossy().into_owned())
}

/// `faces_crop` as the JPEG bytes (the page cannot read a path: the CSP has no file scheme), like `thumb_cached`.
#[tauri::command]
#[specta::specta]
pub async fn faces_crop_bytes(app: AppHandle, face: i64, size: u32) -> Result<crate::bindings::Frame, String> {
    let file = crop_file(app.clone(), face, size).await?;
    let bytes = blocking(app, move |_| std::fs::read(file).map_err(|e| e.to_string())).await?;
    Ok(crate::bindings::Frame(tauri::ipc::Response::new(bytes)))
}

async fn crop_file(app: AppHandle, face: i64, size: u32) -> Result<PathBuf, String> {
    let size = size.clamp(32, 512);
    let engine = app.state::<AppState>().engine("faces_crop").tagged();
    blocking(app, move |app| {
        let ai = app.state::<AiState>();
        let (store, output, crops) = (ai.people.store()?, &ai.faces_output, &ai.faces_crops);
        let row = store.face(face)?.ok_or("No such face")?;
        // per instance: a face id given again after Delete all or a restore never finds an older face's picture
        let instance = store.instance()?;
        let dir = crop_dir(crops, &instance);
        let file = dir.join(format!("{face}-{size}.jpg"));
        if file.is_file() {
            return Ok(file);
        }
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut wrote = false;
        let morf = crate::morf_photo::load(&ai.faces_runtime);
        let row_path = Path::new(&row.path);
        if morf.covers(row_path) || morf.covers_local_copy(row_path) {
            if let Ok(server_path) = morf.server_folder(row_path) {
                if let Ok(Some(bytes)) = morf.faces_crop(&server_path, row.x, row.y, row.w, row.h, size) {
                    let tmp = file.with_extension("tmp");
                    if std::fs::write(&tmp, &bytes).is_ok() && std::fs::rename(&tmp, &file).is_ok() {
                        wrote = true;
                    } else {
                        let _ = std::fs::remove_file(&tmp);
                    }
                }
            }
        }
        if !wrote {
            let img = load_picture(&engine, output, &row.path, CROP_EDGE, false)?;
            write_crop(&img, &row, size, &file)?;
        }
        // the face data was deleted or replaced while the picture was made: Delete all or the restore has already
        // emptied the cache, so this picture (and its instance's folder) goes too
        if store.instance()? != instance {
            let _ = std::fs::remove_dir_all(&dir);
            return Err("the face data was replaced".into());
        }
        prune(&dir, 4000);
        Ok(file)
    })
    .await
}

/// The face pictures of one instance of the face data (faces_store.rs `instance`).
pub fn crop_dir(crops: &Path, instance: &str) -> PathBuf {
    crops.join(instance)
}

/// Keeps at most `keep` files, dropping the oldest.
fn prune(dir: &Path, keep: usize) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = read.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    if files.len() <= keep {
        return;
    }
    files.sort();
    for (_, p) in files.iter().take(files.len() - keep) {
        let _ = std::fs::remove_file(p);
    }
}

// ---- eye state -----------------------------------------------------------------

#[derive(serde::Serialize, specta::Type)]
pub struct EyeState {
    /// False when the user has not supplied the eye model: nothing was computed.
    pub available: bool,
    /// Probability each eye is open (0 to 1), the person's right eye first (the left one in the picture).
    pub right: Option<f32>,
    pub left: Option<f32>,
    /// The worse eye decides.
    pub verdict: Option<det::EyeVerdict>,
}

#[tauri::command]
#[specta::specta]
#[allow(dead_code)] // closed eyes for Find and the cull ranking: not wired up yet
pub async fn faces_eye_state(ai: State<'_, AiState>, state: State<'_, AppState>, face: i64) -> Result<EyeState, String> {
    let none = EyeState { available: false, right: None, left: None, verdict: None };
    let Some(eyes_root) = ai.faces.eyes() else { return Ok(none) };
    let row = ai.people.store()?.face(face)?.ok_or("No such face")?;
    let lm = ai.people.store()?.landmarks(face)?.ok_or("No landmarks")?;
    let (engine, output) = (state.engine("faces_eye").tagged(), ai.faces_output.clone());
    let runtime = ai.faces_runtime.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let img = load_picture(&engine, &output, &row.path, CROP_EDGE, false)?;
        let f = det::Face { x: row.x, y: row.y, w: row.w, h: row.h, score: row.score, lm: std::array::from_fn(|i| (lm[2 * i], lm[2 * i + 1])) };
        let crops = [true, false].map(|right| crate::faces_eyes::eye_crops(&engine, &runtime, &eyes_root, &img, &f, right));
        let (right, left) = (crops[0].clone()?, crops[1].clone()?);
        let mean = |c: &Option<Vec<f32>>| c.as_ref().map(|c| c.iter().sum::<f32>() / c.len() as f32);
        // the same conservative verdict the culling stores (faces_eyes::decide)
        let verdict = crate::faces_eyes::decide([right.as_deref(), left.as_deref()]).map(|(_, l)| match l {
            crate::faces_culling::EyeLabel::Open => det::EyeVerdict::Open,
            crate::faces_culling::EyeLabel::Semi => det::EyeVerdict::SemiClosed,
            crate::faces_culling::EyeLabel::Closed => det::EyeVerdict::Closed,
        });
        Ok(EyeState { available: true, right: mean(&right), left: mean(&left), verdict })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(x: f32, y: f32, w: f32, h: f32) -> FaceRow {
        FaceRow { id: 1, path: "/a.jpg".into(), x, y, w, h, score: 0.9, frontal: 0.9, person_id: None, state: "unreviewed".into(), suggested_person: None, suggested_sim: None, cluster_id: None, doubtful: false }
    }

    const TABLE: &str = "/dev/sda2 / ext4 rw 0 0\n//nas/photos /mnt/synology cifs rw 0 0\n";

    #[test]
    fn a_network_folder_is_refused_without_allow_network() {
        let snap = crate::volumes::MountSnapshot::from_table(TABLE);
        let nas = Path::new("/mnt/synology/photos");
        assert!(refuse_network(nas, false, &snap).unwrap_err().contains("network share"));
        assert!(refuse_network(nas, true, &snap).is_ok());
        assert!(refuse_network(Path::new("/home/me/pics"), false, &snap).is_ok());
    }

    #[test]
    fn offline_folders_never_ask_a_network_folder() {
        let dir = tempfile::tempdir().unwrap();
        Settings::load(dir.path()).set("immage.library", r#"{"folders":["/home/me/a","/home/me/gone","/mnt/synology/photos"]}"#).unwrap();
        let asked = std::sync::Mutex::new(Vec::new());
        let n = offline_with(dir.path(), &crate::volumes::MountSnapshot::from_table(TABLE), &|p| {
            asked.lock().unwrap().push(p.to_path_buf());
            !p.ends_with("gone")
        });
        assert_eq!(n, 1);
        assert!(asked.lock().unwrap().iter().all(|p| !p.starts_with("/mnt/synology")), "{:?}", asked.lock().unwrap());
    }

    #[test]
    fn the_crop_is_a_square_around_the_face_kept_inside_the_picture() {
        // a face of 100 x 120 px centred at (500, 400) in a 1000 x 800 picture: side 120 * 1.6 = 192
        let (x, y, side) = crop_rect(&row(0.45, 0.4 - 0.075, 0.1, 0.15), 1000, 800, 1.6);
        assert_eq!(side, 192);
        assert_eq!((x, y), (404, 224));
        // at a corner it slides inside instead of leaving the picture
        let (x, y, side) = crop_rect(&row(0.0, 0.0, 0.1, 0.1), 1000, 800, 1.6);
        assert_eq!((x, y), (0, 0));
        assert!(side >= 100);
        let (x, y, side) = crop_rect(&row(0.95, 0.9, 0.05, 0.1), 1000, 800, 1.6);
        assert!(x + side <= 1000 && y + side <= 800);
        // never bigger than the picture
        let (_, _, side) = crop_rect(&row(0.0, 0.0, 1.0, 1.0), 400, 300, 1.6);
        assert_eq!(side, 300);
    }

    #[test]
    fn a_crop_is_written_atomically_at_the_requested_size() {
        let dir = tempfile::tempdir().unwrap();
        let mut img = image::RgbImage::from_pixel(400, 300, image::Rgb([10, 10, 10]));
        for y in 100..200 {
            for x in 150..250 {
                img.put_pixel(x, y, image::Rgb([250, 250, 250]));
            }
        }
        let file = dir.path().join("1-64.jpg");
        write_crop(&img, &row(0.375, 0.333, 0.25, 0.333), 64, &file).unwrap();
        let out = image::open(&file).unwrap().to_rgb8();
        assert_eq!((out.width(), out.height()), (64, 64));
        assert!(out.get_pixel(32, 32)[0] > 200, "the face is in the middle");
        assert!(!file.with_extension("tmp").exists());
    }

    #[test]
    fn delete_all_empties_the_crop_cache_and_stats_count_it() {
        let dir = tempfile::tempdir().unwrap();
        let crops = dir.path().join("faces-crops");
        assert_eq!(dir_stats(&crops), (0, 0));
        let one = crop_dir(&crops, "aaaa");
        std::fs::create_dir_all(&one).unwrap();
        std::fs::write(one.join("1-64.jpg"), b"12345").unwrap();
        std::fs::write(crop_dir(&crops, "bbbb").join("2-64.jpg"), b"123").unwrap_err();
        std::fs::create_dir_all(crop_dir(&crops, "bbbb")).unwrap();
        std::fs::write(crop_dir(&crops, "bbbb").join("2-64.jpg"), b"123").unwrap();
        assert_eq!(dir_stats(&crops), (8, 2), "every instance's pictures count");
        clear_crops(&crops).unwrap();
        assert!(!crops.exists());
        clear_crops(&crops).unwrap();
    }

    #[test]
    fn a_face_is_placed_where_its_corners_show_and_left_out_when_cropped_away() {
        let face = |x: f32, y: f32| crate::faces_store::PhotoFace { face: 1, x, y, w: 0.2, h: 0.2, person: None, name: None, state: "unassigned".into(), detector_confidence: 0.9, eyes: None };
        // a quarter turn: the corners come back rotated, the box is the rectangle around them
        let turned = placed(vec![face(0.1, 0.1)], &[0.9, 0.1, 0.9, 0.3, 0.7, 0.1, 0.7, 0.3]);
        assert_eq!(turned.len(), 1);
        let f = &turned[0];
        assert!((f.x - 0.7).abs() < 1e-6 && (f.y - 0.1).abs() < 1e-6 && (f.w - 0.2).abs() < 1e-6 && (f.h - 0.2).abs() < 1e-6);
        // half cropped away: what is left; wholly outside, or not mapped: not listed
        let half = placed(vec![face(0.0, 0.0)], &[-0.1, 0.2, 0.1, 0.2, -0.1, 0.4, 0.1, 0.4]);
        assert!((half[0].x - 0.0).abs() < 1e-6 && (half[0].w - 0.1).abs() < 1e-6);
        assert!(placed(vec![face(0.0, 0.0)], &[1.1, 0.2, 1.3, 0.2, 1.1, 0.4, 1.3, 0.4]).is_empty());
        assert!(placed(vec![face(0.0, 0.0)], &[f32::NAN, 0.2, 0.1, 0.2, 0.0, 0.4, 0.1, 0.4]).is_empty());
    }

    #[test]
    fn delete_all_removes_the_face_data_kept_from_earlier_restores_only() {
        let dir = tempfile::tempdir().unwrap();
        let pre = dir.path().join("backups/pre-restore-20261111-000050");
        for part in ["faces", "settings"] {
            std::fs::create_dir_all(pre.join(part)).unwrap();
            std::fs::write(pre.join(part).join("x"), b"1").unwrap();
        }
        std::fs::create_dir_all(dir.path().join("backups/snapshot-1/faces")).unwrap();
        remove_restore_copies(dir.path()).unwrap();
        assert!(!pre.join("faces").exists());
        assert!(pre.join("settings/x").exists(), "the other parts stay");
        assert!(dir.path().join("backups/snapshot-1/faces").exists(), "only pre-restore copies");
        remove_restore_copies(&dir.path().join("none")).unwrap();
        // a copy that cannot be removed as a folder is reported, and the others still go
        let (bad, good) = (dir.path().join("backups/pre-restore-1"), dir.path().join("backups/pre-restore-2/faces"));
        std::fs::create_dir_all(&bad).unwrap();
        std::fs::write(bad.join("faces"), b"1").unwrap();
        std::fs::create_dir_all(&good).unwrap();
        assert!(remove_restore_copies(dir.path()).is_err());
        assert!(!good.exists());
    }

    #[test]
    fn the_crop_cache_keeps_the_newest_files() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..6 {
            let p = dir.path().join(format!("{i}.jpg"));
            std::fs::write(&p, b"x").unwrap();
            let t = std::time::SystemTime::now() - std::time::Duration::from_secs(100 - i);
            std::fs::File::options().write(true).open(&p).unwrap().set_modified(t).unwrap();
        }
        prune(dir.path(), 3);
        let mut left: Vec<String> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, ["3.jpg", "4.jpg", "5.jpg"]);
    }
}
