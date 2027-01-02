// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use serde_json::{json, Number, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};
use crate::typed_session::RemoveInplaceReply;
use crate::typed_export::{EnhanceApplyReply, EnhanceChange, EnhanceRecipe, ExportFormatsReply, ExportFailure, ExportItem, ExportOptions, ExportReply, ExistingFile, GeneratedReply, HdrReply, LamaApplyReply, LamaRemoveMask, LamaRemoveReply, RemovalMasksReply, PanoPreview, PanoReply, PresetsDoc, PresetsFile, SharedImport};
use tauri::{ipc::Response, AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use crate::AppState;
use crate::plugins;
use crate::engine;
use crate::immich_upload;
use crate::edit_cmds::import_look;
use crate::bindings;
use crate::frame_output;

// the formats and bit depths the engine can write (it probes once and keeps
// the answer). async, so the probe's file work stays off the window's loop;
// request() waits on the engine on a blocking thread
#[tauri::command]
#[specta::specta]
pub(crate) async fn export_formats(state: State<'_, AppState>) -> Result<ExportFormatsReply, String> {
    let reply = state.request("export_formats", json!({ "cmd": "export_formats" }))?;
    serde_json::from_value(reply).map_err(|e| format!("export_formats: unexpected reply: {e}"))
}

// Bake a converted negative (`kind` "negative") or a film simulation
// ("film") into a new positive beside its source, <name>-positive or
// <name>-film. Reserve the name before exporting so repeated requests never
// overwrite.
#[tauri::command]
#[specta::specta]
pub(crate) async fn positive_export(app: AppHandle, state: State<'_, AppState>, plugins: State<'_, plugins::Plugins>,
                         imgid: i64, original: String, format: String, kind: String) -> Result<GeneratedReply, String> {
    if format != "dng" && format != "tiff" {
        return Err("choose DNG or TIFF for generated positives".into());
    }
    // AI Denoise on but not prepared: prepared first, as for an export;
    // positive-denoise shows it on the job's line (App.tsx, exportPositive)
    let emitter = app.clone();
    let progress: crate::ai_cmds::ProgressFn = Box::new(move |p: &Value| {
        let _ = emitter.emit("positive-denoise", json!({ "imgid": imgid, "done": p["done"] }));
    });
    let prepared = crate::ai_cmds::aidenoise_for_export(&app, &state, imgid, Some(&original), Default::default(), progress).await;
    let _ = app.emit("positive-denoise", json!({ "imgid": imgid, "done": 1 }));
    prepared.map_err(|e| format!("AI Denoise could not be prepared: {e}"))?;
    let (name, plugin) = match kind.as_str() {
        "negative" => ("positive", "negative-positive"),
        "film" => ("film", "film-positive"),
        _ => return Err(format!("no positive kind '{kind}'")),
    };
    let source = Path::new(&original);
    let dir = source.parent().ok_or("the source has no folder")?;
    let stem = source.file_stem().ok_or("the source has no filename")?.to_string_lossy();
    let ext = extension(&format);
    let mut n = 0;
    let target = loop {
        let suffix = if n == 0 { String::new() } else { format!("_{n:02}") };
        let path = dir.join(format!("{stem}-{name}{suffix}.{ext}"));
        // An orphaned sidecar must not supply an old edit to a new export.
        if path.with_file_name(format!("{}.xmp", path.file_name().unwrap().to_string_lossy())).exists() {
            n += 1;
            continue;
        }
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => break path,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => n += 1,
            Err(e) => return Err(format!("cannot create the positive: {e}")),
        }
    };
    let t = state.tagged.clone();
    let held = t.tag();
    if let Err(e) = state.request("positive_export", json!({
        "cmd": "export_hold", "job": held, "imgids": [imgid],
    })) {
        let _ = std::fs::remove_file(&target);
        return Err(e);
    }
    let out = target.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let tag = t.tag();
        let result = t.request(tag, json!({
            "cmd": "export", "job": held, "imgid": imgid, "out": out,
            "format": format, "bpp": 32, "positive_copy": true, "history": false,
        }));
        let tag = t.tag();
        let _ = t.request(tag, json!({ "cmd": "export_release", "job": held }));
        result
    }).await.map_err(|e| e.to_string()).and_then(|r| r);
    // Keep a completed file on an import/sidecar failure for recovery.
    let mut reply = match result {
        Ok(reply) => reply,
        Err(e) => {
            if std::fs::metadata(&target).map(|m| m.len() == 0).unwrap_or(false) {
                let _ = std::fs::remove_file(&target);
            }
            return Err(e);
        }
    };
    let path = target.to_string_lossy().into_owned();
    plugins.record(plugins::Return {
        original: original.clone(), result: path, plugin: plugin.into(), applied: true,
    })?;
    reply["original"] = json!(original);
    serde_json::from_value(reply).map_err(|e| format!("positive_export: unexpected reply: {e}"))
}

// a merge on the engine's export thread as the page's job `job`, its
// progress emitted as "merge-progress" { job, done, total, stage, last }:
// the photos read, then the merge's own stages, `last` the one past
// stopping (main.c, _merge_report); merge_cancel stops it at its next step.
// a created derivative's line also carries an optional path, imgid and
// request generation, forwarded so the page can refresh the folder early
// and drop a superseded run
pub(crate) fn merge(app: AppHandle, t: engine::Tagged, job: u64, mut req: Value) -> Result<Value, String> {
    let tag = t.tag();
    req["job"] = json!(job);
    t.request_with_progress(tag, req, move |p| {
        let _ = app.emit("merge-progress", merge_event(job, p));
    })
}

// the window event one progress line of job `job` becomes: its count and
// stage, and the optional path, imgid and request generation a published
// derivative carries (engine export.c)
fn merge_event(job: u64, p: &Value) -> Value {
    let mut event = json!({
        "job": job, "done": p["done"], "total": p["total"], "stage": p["stage"], "last": p["last"],
    });
    for key in ["path", "imgid", "request"] {
        if let Some(v) = p.get(key) {
            event[key] = v.clone();
        }
    }
    event
}

// stops the page's merge `job` at its next step. the line gets no reply;
// the merge answers "stopped"
#[tauri::command]
#[specta::specta]
pub(crate) fn merge_cancel(state: State<'_, AppState>, job: u64) -> Result<(), String> {
    state.tagged.send(json!({ "cmd": "merge_cancel", "job": job }))
}

// Merge to HDR: the raw brackets `imgids` into a float DNG beside the
// first (<name>-hdr.dng), registered onto each other first when `align`.
// replies { path, image }. the engine merges on its export thread, so the
// photo is edited meanwhile
#[tauri::command]
#[specta::specta]
pub(crate) async fn hdr_merge(app: AppHandle, state: State<'_, AppState>, job: u64, imgids: Vec<i64>, align: bool)
                   -> Result<HdrReply, String> {
    let t = state.tagged.clone();
    let reply = tauri::async_runtime::spawn_blocking(move || {
        merge(app, t, job, json!({ "cmd": "hdr_merge", "imgids": imgids, "align": align }))
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(reply).map_err(|e| format!("hdr_merge: unexpected reply: {e}"))
}

// whether Merge to HDR can align brackets: the engine built with OpenCV
#[tauri::command]
#[specta::specta]
pub(crate) async fn hdr_can_align(state: State<'_, AppState>) -> Result<bool, String> {
    let reply = state.request("hdr_can_align", json!({ "cmd": "version" }))?;
    Ok(reply["hdr_align"].as_bool().unwrap_or(false))
}

// Panorama Merge: the photos `imgids` stitched into a DNG beside the first
// (<name>-pano.dng), which the folder view then shows after it, as an
// Edit In result. `projection` is "auto", "spherical", "cylindrical" or
// "perspective"; `crop` cuts the empty edges. replies { path, original,
// image, used, frames }, `used` being how many frames overlapped the rest.
// the engine stitches on its export thread, so the photo is edited
// meanwhile
#[tauri::command]
#[specta::specta]
pub(crate) async fn pano_merge(app: AppHandle, state: State<'_, AppState>, plugins: State<'_, plugins::Plugins>, job: u64,
                    imgids: Vec<i64>, projection: String, crop: bool) -> Result<PanoReply, String> {
    let t = state.tagged.clone();
    let reply = tauri::async_runtime::spawn_blocking(move || {
        merge(app, t, job, json!({ "cmd": "pano_merge", "imgids": imgids, "projection": projection, "crop": crop }))
    })
    .await
    .map_err(|e| e.to_string())??;
    let (Some(original), Some(result)) = (reply["original"].as_str(), reply["path"].as_str()) else {
        return Err("the engine gave no DNG".into());
    };
    plugins.record(plugins::Return {
        original: original.into(), result: result.into(), plugin: "panorama".into(), applied: false,
    })?;
    serde_json::from_value(reply).map_err(|e| format!("pano_merge: unexpected reply: {e}"))
}

// Reduced-size panorama on the export thread. No file is written or imported;
// the page crops the returned RGBA coverage locally, and merge_cancel stops it.
#[tauri::command]
#[specta::specta]
pub(crate) async fn pano_preview(app: AppHandle, state: State<'_, AppState>, job: u64,
                      imgids: Vec<i64>, projection: String) -> Result<PanoPreview, String> {
    let t = state.tagged.clone();
    let reply = tauri::async_runtime::spawn_blocking(move || {
        merge(app, t, job, json!({ "cmd": "pano_preview", "imgids": imgids, "projection": projection }))
    })
    .await
    .map_err(|e| e.to_string())??;
    serde_json::from_value(reply).map_err(|e| format!("pano_preview: unexpected reply: {e}"))
}

// Generative removal (spike prototype): the engine renders the open photo's
// export-job snapshot, runs the "lama" model over normalized `rects` and/or a
// shown-image gray `mask` on its export thread and replies with the filled
// render as base64 RGB (the pano_preview pattern). `path` is used only for
// the share guard; the engine receives `imgid`, never an unguarded path.
// Model delivery is the Preferences framework's job in production; the spike
// registers "lama" via --models.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn lama_remove(app: AppHandle, state: State<'_, AppState>, job: u64,
                                 imgid: i64, path: String, rects: Vec<[f64; 4]>, max_edge: Option<u32>,
                                 mask: Option<LamaRemoveMask>)
                                 -> Result<LamaRemoveReply, String> {
    let dir = Path::new(&path).parent().map(Path::to_path_buf)
        .ok_or_else(|| "the photo has no folder".to_string())?;
    // A path on a share is touched only behind the volume deadline. This
    // check is deliberately before export_hold, which flushes and snapshots.
    tauri::async_runtime::spawn_blocking(move || {
        if crate::volumes::answering(&dir) { Ok(()) }
        else { Err(format!("not-answering:{}", dir.display())) }
    }).await.map_err(|e| e.to_string())??;

    // Flush the live edit on the main loop and take its snapshot before the
    // export thread starts. The same job key is used by merge and release.
    state.request("lama_remove", json!({
        "cmd": "export_hold", "job": job, "imgids": [imgid],
    }))?;
    let t = state.tagged.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        merge(app, t, job, json!({ "cmd": "lama_remove", "imgid": imgid, "rects": rects,
                                    "max_edge": max_edge.unwrap_or(768), "mask": mask }))
    }).await.map_err(|e| e.to_string()).and_then(|r| r);
    let t = state.tagged.clone();
    let tag = t.tag();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        t.request(tag, json!({ "cmd": "export_release", "job": job }))
    }).await;
    let reply = result?;
    serde_json::from_value(reply).map_err(|e| format!("lama_remove: unexpected reply: {e}"))
}

// Generative removal in place: the engine fills the open photo on its export
// thread from a held snapshot, as lama_remove does, and writes the pixels to
// the photo's .dtdata. `mask` adds a removal, `undo` takes out that number.
// The reply's `state` is restored by the page with module_state: the engine
// never writes the history
#[tauri::command]
#[specta::specta]
pub(crate) async fn remove_inplace(app: AppHandle, state: State<'_, AppState>, job: u64, imgid: i64,
                                   path: String, mask: Option<LamaRemoveMask>, undo: Option<u32>)
                                   -> Result<RemoveInplaceReply, String> {
    let mut req = json!({ "cmd": "remove_inplace", "imgid": imgid });
    match (mask, undo) {
        (Some(mask), None) => req["mask"] = json!(mask),
        (None, Some(undo)) => req["undo"] = json!(undo),
        _ => return Err("remove_inplace takes a mask or a removal to undo".into()),
    }
    let dir = Path::new(&path).parent().map(Path::to_path_buf)
        .ok_or_else(|| "the photo has no folder".to_string())?;
    // the .dtdata is beside the photo: behind the volume deadline, before
    // export_hold flushes and snapshots
    tauri::async_runtime::spawn_blocking(move || {
        if crate::volumes::answering(&dir) { Ok(()) }
        else { Err(format!("not-answering:{}", dir.display())) }
    }).await.map_err(|e| e.to_string())??;

    // not tagged: the engine's main loop answers it, without the tag
    state.request("remove_inplace", json!({
        "cmd": "export_hold", "job": job, "imgids": [imgid],
    }))?;
    let t = state.tagged.clone();
    let result = tauri::async_runtime::spawn_blocking(move || merge(app, t, job, req))
        .await.map_err(|e| e.to_string()).and_then(|r| r);
    let t = state.tagged.clone();
    let tag = t.tag();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        t.request(tag, json!({ "cmd": "export_release", "job": job }))
    }).await;
    serde_json::from_value(result?).map_err(|e| format!("remove_inplace: unexpected reply: {e}"))
}

// the boxes and masks of the removals `params` (an airemove instance's, base64)
// holds, read on a thumbnail thread
#[tauri::command]
#[specta::specta]
pub(crate) async fn removal_masks(state: State<'_, AppState>, imgid: i64, path: String, params: String)
                                  -> Result<RemovalMasksReply, String> {
    let t = state.tagged.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::volumes::answering(Path::new(&path)) {
            return Err(engine::not_answering(&path));
        }
        let tag = t.tag();
        let reply = t.request(tag, json!({ "cmd": "removal_masks", "imgid": imgid, "params": params,
                                           "foreground": true }))?;
        serde_json::from_value(reply).map_err(|e| format!("removal_masks: unexpected reply: {e}"))
    }).await.map_err(|e| e.to_string())?
}

// the most a file name may hold on the filesystems Immage writes to; a
// longer target or sidecar name is refused clearly before any file work, so
// it cannot fail later as an opaque OS error
const MAX_FILE_NAME: usize = 255;

// the first 16 hexadecimal characters of the SHA-256 of the absolute target
// path, shared with the engine (engine files.c) so both sides name the same
// reservation and temp for a target
fn remove_hash(target: &Path) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(target.to_string_lossy().as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect::<String>()[..16].to_string()
}

// The exact hidden names a crash may leave beside a removal target. This
// mirrors engine/files.c::_remove_sweep_name: 16 hexadecimal characters,
// then either .reserve or -<job>.part with a nonempty job containing no dot
// or slash. Regular export temps and visible targets never match.
fn lama_remove_sweep_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(".immage-remove-") else { return false; };
    if rest.len() < 16 || !rest.as_bytes()[..16].iter().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let suffix = &rest[16..];
    if suffix == ".reserve" {
        return true;
    }
    let Some(job) = suffix.strip_prefix('-').and_then(|s| s.strip_suffix(".part")) else {
        return false;
    };
    !job.is_empty() && !job.contains(['.', '/'])
}

// Sweep only old hidden removal files from a listing already obtained under
// the folder scan's deadline. Only matching entries need a metadata call;
// directories, links, recent files and near-miss names are left alone.
pub(crate) fn lama_remove_sweep_listing(dir: &Path, entries: &[crate::listing::Entry]) {
    let now = std::time::SystemTime::now();
    for entry in entries {
        if entry.kind != crate::listing::Kind::File {
            continue;
        }
        let name = entry.name.to_string_lossy();
        if !lama_remove_sweep_name(&name) {
            continue;
        }
        let path = dir.join(&entry.name);
        let Ok(metadata) = std::fs::metadata(&path) else { continue; };
        if !metadata.is_file() {
            continue;
        }
        let old = metadata.modified().ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age.as_secs() > 3600);
        if old {
            let _ = std::fs::remove_file(path);
        }
    }
}

// The same sweep before a new Apply reservation. The source folder has
// already passed volumes::answering; the listing itself also has a deadline.
fn lama_remove_sweep(dir: &Path) {
    if let Some(entries) = crate::listing::list_within(dir, Duration::from_secs(10)) {
        lama_remove_sweep_listing(dir, &entries);
    }
}

// Whether a removal candidate name is already occupied. symlink_metadata
// also sees a dangling symlink, which must reserve the name just like a
// visible file. Unlike Path::exists(), it does not turn a permission or
// share error into "the name is free".
fn lama_remove_name_taken(path: &Path) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("cannot check the removal target {}: {e}", path.display())),
    }
}

// the derivative's target beside the source, its hidden reservation and this
// job's temp: <stem>-removed.jpg for a JPEG source, <stem>-removed.dng
// otherwise, then _1, _2, … A candidate is taken only when the visible
// target, its exact <target>.xmp sidecar and the fixed-length hidden
// reservation are all free; the reservation is created with create_new (one
// per target, no job name), which itself excludes a concurrent Apply of the
// same target. The visible target stays absent during the job, so a crash
// cannot leave a zero-length image for a folder scan to import
fn lama_remove_target(dir: &Path, stem: &str, ext: &str, job: u64) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    for n in 0u32.. {
        let suffix = if n == 0 { String::new() } else { format!("_{n}") };
        let name = format!("{stem}-removed{suffix}.{ext}");
        let sidecar = format!("{name}.xmp");
        if name.len() > MAX_FILE_NAME || sidecar.len() > MAX_FILE_NAME {
            return Err(format!("the removal target's name is too long: {sidecar}"));
        }
        let target = dir.join(&name);
        if lama_remove_name_taken(&target)? || lama_remove_name_taken(&dir.join(&sidecar))? {
            continue;
        }
        let hash = remove_hash(&target);
        let reservation = dir.join(format!(".immage-remove-{hash}.reserve"));
        let temp = dir.join(format!(".immage-remove-{hash}-{job}.part"));
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&reservation) {
            Ok(_) => return Ok((target, reservation, temp)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("cannot reserve the removal target {}: {e}", target.display())),
        }
    }
    unreachable!("the candidate loop only leaves by returning or failing")
}

fn lama_remove_discard(candidate: &(PathBuf, PathBuf, PathBuf)) {
    let _ = std::fs::remove_file(&candidate.1);
    let _ = std::fs::remove_file(&candidate.2);
}

// Choose a target whose name is free both on disk and in the engine's
// in-memory library. The tagged query runs on the export thread because the
// stale-row check reads SQLite. Refused candidates keep their hidden
// reservations until the next choice, which advances the suffix; every exit
// removes all refused reservations and this job's unused temp names.
async fn lama_remove_target_available(tagged: &crate::engine::Tagged, dir: &Path,
                                      stem: &str, ext: &str, job: u64)
                                      -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let sweep_dir = dir.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || lama_remove_sweep(&sweep_dir))
        .await.map_err(|e| e.to_string())?;
    let mut refused: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new();
    loop {
        let candidate = {
            let dir = dir.to_path_buf();
            let stem = stem.to_string();
            let ext = ext.to_string();
            match tauri::async_runtime::spawn_blocking(move ||
                lama_remove_target(&dir, &stem, &ext, job)).await {
                Ok(Ok(candidate)) => candidate,
                Ok(Err(e)) => {
                    for old in &refused { lama_remove_discard(old); }
                    return Err(e);
                }
                Err(e) => {
                    for old in &refused { lama_remove_discard(old); }
                    return Err(e.to_string());
                }
            }
        };
        let tagged = tagged.clone();
        let target = candidate.0.clone();
        let checked = tauri::async_runtime::spawn_blocking(move || {
            let tag = tagged.tag();
            tagged.request(tag, json!({ "cmd": "lama_apply_check", "target": target }))
        }).await;
        match checked {
            Ok(Ok(reply)) => match reply["available"].as_bool() {
                Some(true) => {
                    for old in &refused { lama_remove_discard(old); }
                    return Ok(candidate);
                }
                Some(false) => refused.push(candidate),
                None => {
                    lama_remove_discard(&candidate);
                    for old in &refused { lama_remove_discard(old); }
                    return Err("lama_apply_check: unexpected reply without available".into());
                }
            },
            Ok(Err(e)) => {
                lama_remove_discard(&candidate);
                for old in &refused { lama_remove_discard(old); }
                return Err(e);
            }
            Err(e) => {
                lama_remove_discard(&candidate);
                for old in &refused { lama_remove_discard(old); }
                return Err(e.to_string());
            }
        }
        if refused.len() >= 1024 {
            for old in &refused { lama_remove_discard(old); }
            return Err("cannot find a removal target after 1024 occupied names".into());
        }
    }
}

// JPEG sources keep their stored pixel grid in a new JPEG; every other
// supported source becomes a DNG beside it.
fn lama_remove_extension(source: &Path) -> &'static str {
    match source.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()) {
        Some(e) if matches!(e.as_str(), "jpg" | "jpeg" | "jpe" | "jfif") => "jpg",
        _ => "dng",
    }
}

// Generative removal Apply: the preview's exact mask, rendered at full
// resolution into a new derivative beside the source (<stem>-removed.jpg for
// a JPEG, <stem>-removed.dng otherwise), which the engine writes to this
// job's temp, publishes without replacing, imports and gives the source's
// complete unchanged history. replies { path, original, image, stale,
// snapshot_hash, current_hash }; `stale` and the two history hashes say
// whether the photo was edited while the job ran. `request` is the page's
// mask/edit generation, echoed in the progress lines so a superseded Apply
// is dropped. The engine works on its export thread, so the photo is edited
// meanwhile; merge_cancel stops it before publication. `path` is the
// source's, used for the share guard and the target's folder; the engine
// receives `imgid`, never an unguarded path
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn lama_apply(app: AppHandle, state: State<'_, AppState>, plugins: State<'_, plugins::Plugins>,
                               job: u64, imgid: i64, path: String, mask: LamaRemoveMask, request: u64)
                               -> Result<LamaApplyReply, String> {
    let source = Path::new(&path);
    let dir = source.parent().map(Path::to_path_buf)
        .ok_or_else(|| "the photo has no folder".to_string())?;
    let stem = source.file_stem().ok_or_else(|| "the photo has no filename".to_string())?
        .to_string_lossy().into_owned();
    let ext = lama_remove_extension(source);
    // A path on a share is touched only behind the volume deadline. This
    // check is deliberately before export_hold, which flushes and snapshots.
    let guard = dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if crate::volumes::answering(&guard) { Ok(()) }
        else { Err(format!("not-answering:{}", guard.display())) }
    }).await.map_err(|e| e.to_string())??;

    // the target, its hidden reservation and this job's temp, chosen and
    // reserved before the hold. The tagged availability query also skips
    // names reserved by stale in-memory library rows.
    let (target, reservation, temp) = {
        let tagged = state.tagged.clone();
        lama_remove_target_available(&tagged, &dir, &stem, ext, job).await?
    };

    // Flush the live edit on the main loop and take its snapshot before the
    // export thread starts. The same job key is used by merge and release.
    if let Err(e) = state.request("lama_apply", json!({
        "cmd": "export_hold", "job": job, "imgids": [imgid],
    })) {
        let _ = std::fs::remove_file(&reservation);
        return Err(e);
    }
    // set by the engine's `created` progress line: the target was published,
    // so a later failure keeps the file for recovery instead of cleaning it
    let published = Arc::new(AtomicBool::new(false));
    let t = state.tagged.clone();
    let result = {
        let app = app.clone();
        let published = published.clone();
        let (target, reservation, temp) = (target.clone(), reservation.clone(), temp.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let tag = t.tag();
            t.request_with_progress(tag, json!({
                "cmd": "lama_apply", "job": job, "imgid": imgid, "mask": mask,
                "out": temp, "target": target, "reservation": reservation, "request": request,
            }), move |p| {
                let _ = app.emit("merge-progress", merge_event(job, p));
                if p["stage"].as_str() == Some("created") {
                    published.store(true, Ordering::SeqCst);
                }
            })
        }).await.map_err(|e| e.to_string()).and_then(|r| r)
    };
    // the snapshot is released on every exit, as lama_remove does
    let t = state.tagged.clone();
    let tag = t.tag();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        t.request(tag, json!({ "cmd": "export_release", "job": job }))
    }).await;
    let mut reply = match result {
        Ok(reply) => reply,
        Err(e) => {
            // Before publication the engine removed its temp; the reservation
            // is this command's to remove. After it the derivative stays for
            // recovery and the engine's error names the created path and the
            // failed step, so it is passed on unchanged rather than claimed
            // as a success or cleaned away
            if !published.load(Ordering::SeqCst) {
                let _ = std::fs::remove_file(&reservation);
                let _ = std::fs::remove_file(&temp);
            }
            return Err(e);
        }
    };
    let result_path = target.to_string_lossy().into_owned();
    // Publication and inheritance have already succeeded at this point. A
    // later bookkeeping/decoding failure must not be reported as though no
    // file was created, or as a successful Apply with an Open action.
    if let Err(e) = plugins.record(plugins::Return {
        original: path.clone(), result: result_path.clone(), plugin: "generative-remove".into(), applied: true,
    }) {
        return Err(format!("created {result_path}, but its Edit In record could not be saved: {e}"));
    }
    reply["original"] = json!(path);
    reply["path"] = json!(result_path);
    serde_json::from_value(reply).map_err(|e| {
        format!("created {result_path}, but the engine's completion reply was invalid: {e}")
    })
}

// the enhanced DNG's hidden names beside `target`: its reservation and this
// job's temp, the same ones removal uses, so the same sweep clears them
fn enhance_hidden(target: &Path, job: u64) -> Result<(PathBuf, PathBuf), String> {
    let dir = target.parent().ok_or_else(|| "the photo has no folder".to_string())?;
    let hash = remove_hash(target);
    Ok((dir.join(format!(".immage-remove-{hash}.reserve")), dir.join(format!(".immage-remove-{hash}-{job}.part"))))
}

// take the one reservation a target has. unlike a removal's, a taken one is
// not passed over for the next name: a raw has one enhanced DNG, and two jobs
// must not write it
fn enhance_reserve(target: &Path, job: u64) -> Result<(PathBuf, PathBuf), String> {
    let (reservation, temp) = enhance_hidden(target, job)?;
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&reservation) {
        Ok(_) => Ok((reservation, temp)),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists =>
            Err(format!("another job is writing {}", target.display())),
        Err(e) => Err(format!("cannot reserve {}: {e}", target.display())),
    }
}

// the first name from <stem>-enhanced.dng on that neither a file nor a
// sidecar has, from number `from`
fn enhance_free_name(dir: &Path, stem: &str, from: u32) -> Result<(PathBuf, u32), String> {
    for n in from.. {
        let suffix = if n == 0 { String::new() } else { format!("_{n}") };
        let name = format!("{stem}-enhanced{suffix}.dng");
        let sidecar = format!("{name}.xmp");
        if sidecar.len() > MAX_FILE_NAME {
            return Err(format!("the enhanced DNG's name is too long: {sidecar}"));
        }
        let target = dir.join(&name);
        if !lama_remove_name_taken(&target)? && !lama_remove_name_taken(&dir.join(&sidecar))? {
            return Ok((target, n));
        }
    }
    unreachable!("the candidate loop only leaves by returning or failing")
}

// a new enhanced DNG's target, reserved: a free name the engine's library
// holds no stale row for (lama_apply_check)
async fn enhance_new_target(tagged: &crate::engine::Tagged, dir: &Path, stem: &str, job: u64)
    -> Result<(PathBuf, PathBuf, PathBuf), String> {
    let mut from = 0;
    loop {
        let (dir_, stem_) = (dir.to_path_buf(), stem.to_string());
        let (target, n, reservation, temp) = tauri::async_runtime::spawn_blocking(move || {
            let (target, n) = enhance_free_name(&dir_, &stem_, from)?;
            let (reservation, temp) = enhance_reserve(&target, job)?;
            Ok::<_, String>((target, n, reservation, temp))
        }).await.map_err(|e| e.to_string())??;
        let (tagged_, target_) = (tagged.clone(), target.clone());
        let checked = tauri::async_runtime::spawn_blocking(move || {
            let tag = tagged_.tag();
            tagged_.request(tag, json!({ "cmd": "lama_apply_check", "target": target_ }))
        }).await.map_err(|e| e.to_string()).and_then(|r| r);
        match checked.as_ref().map(|reply| reply["available"].as_bool()) {
            Ok(Some(true)) => return Ok((target, reservation, temp)),
            Ok(Some(false)) if n < 1024 => {
                let _ = std::fs::remove_file(&reservation);
                from = n + 1;
            }
            _ => {
                let _ = std::fs::remove_file(&reservation);
                return Err(checked.err().unwrap_or_else(|| "cannot find a name for the enhanced DNG".into()));
            }
        }
    }
}

// what the engine is told of an EnhanceChange: (denoise, detail, denoise_off, undo, mask)
type EnhanceParts = (Option<Number>, Option<Number>, bool, Option<String>, Option<LamaRemoveMask>);

fn enhance_parts(change: EnhanceChange) -> Result<EnhanceParts, String> {
    match change {
        EnhanceChange::Add { denoise: None, mask: None, .. } =>
            Err("nothing to do: no denoise and no removal asked for".into()),
        EnhanceChange::Add { denoise, detail, mask } => Ok((denoise, detail, false, None, mask)),
        EnhanceChange::UndoRemoval { id } => Ok((None, None, false, Some(id), None)),
        EnhanceChange::DenoiseOff => Ok((None, None, true, None, None)),
    }
}

// AI Denoise and/or one generative removal into the photo's enhanced DNG
// (<name>-enhanced.dng), which is created with the photo's edit the first time
// and changed after that, keeping its own. a removal can be undone and the
// denoise amount changed or turned off, which rebuilds it from the file it was
// made from. replies { path, original, image, updated, stale, snapshot_hash,
// current_hash }. errors starting enhance_last_step, enhance_base_missing,
// enhance_base_changed or enhance_recipe_changed are for the page to act on
// (engine/enhance.c). the engine works on its export thread, reports on
// merge-progress under `job`, and merge_cancel stops it until the DNG is in
// place
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn enhance_apply(app: AppHandle, state: State<'_, AppState>, plugins: State<'_, plugins::Plugins>,
                                  caches: State<'_, crate::cache::Caches>, job: u64, imgid: i64, path: String,
                                  change: EnhanceChange, request: u64)
                                  -> Result<EnhanceApplyReply, String> {
    let (denoise, detail, denoise_off, undo, mask) = enhance_parts(change)?;
    let source = Path::new(&path);
    let dir = source.parent().map(Path::to_path_buf)
        .ok_or_else(|| "the photo has no folder".to_string())?;
    let stem = source.file_stem().ok_or_else(|| "the photo has no filename".to_string())?
        .to_string_lossy().into_owned();
    // a path on a share is touched only behind the volume deadline, and the
    // DNG must not go into the Immich download cache (denoise_destination)
    let (guard, cache) = (path.clone(), caches.immich_originals.dir().to_path_buf());
    let sweep = dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::ai_cmds::denoise_destination(&guard, &cache)?;
        lama_remove_sweep(&sweep);
        Ok::<_, String>(())
    }).await.map_err(|e| e.to_string())??;

    // whether the photo has its DNG already, and whether this can be added
    let denoising = denoise.is_some();
    let removing = mask.is_some();
    let check = {
        let t = state.tagged.clone();
        let undo = undo.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let tag = t.tag();
            t.request(tag, json!({ "cmd": "enhance_check", "imgid": imgid, "job": job, "denoise": denoising,
                                   "denoise_off": denoise_off, "undo": undo, "removal": removing }))
        }).await.map_err(|e| e.to_string())??
    };
    // whether the job runs the denoise model: an undo does on a denoised DNG
    let claim = check["claim"].as_bool().ok_or_else(|| "the engine's enhance_check reply was invalid".to_string())?;
    let (target, reservation, temp) = match check["target"].as_str() {
        Some(target) => {
            let target = PathBuf::from(target);
            let t = target.clone();
            let (reservation, temp) = tauri::async_runtime::spawn_blocking(move || enhance_reserve(&t, job))
                .await.map_err(|e| e.to_string())??;
            (target, reservation, temp)
        }
        None => enhance_new_target(&state.tagged, &dir, &stem, job).await?,
    };

    let release = || {
        let t = state.tagged.clone();
        async move {
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let tag = t.tag();
                t.request(tag, json!({ "cmd": "export_release", "job": job }))
            }).await;
        }
    };
    // the live edit's snapshot, and the denoise model's claim, both taken on
    // the engine's main loop
    if let Err(e) = state.request("enhance_apply", json!({
        "cmd": "export_hold", "job": job, "imgids": [imgid], "denoise": claim,
    })) {
        release().await;
        let _ = std::fs::remove_file(&reservation);
        return Err(e);
    }
    // set by the engine's `created` progress line: from then on the DNG is in
    // place and is never cleaned away
    let published = Arc::new(AtomicBool::new(false));
    let t = state.tagged.clone();
    let result = {
        let app = app.clone();
        let published = published.clone();
        let (target, reservation, temp) = (target.clone(), reservation.clone(), temp.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let tag = t.tag();
            t.request_with_progress(tag, json!({
                "cmd": "enhance_apply", "job": job, "imgid": imgid, "denoise": denoise,
                "detail": detail.and_then(|d| d.as_f64()).unwrap_or(0.0), "denoise_off": denoise_off,
                "undo": undo, "mask": mask,
                "out": temp, "target": target, "reservation": reservation, "request": request,
            }), move |p| {
                let _ = app.emit("merge-progress", merge_event(job, p));
                if p["stage"].as_str() == Some("created") {
                    published.store(true, Ordering::SeqCst);
                }
            })
        }).await.map_err(|e| e.to_string()).and_then(|r| r)
    };
    // on every exit: drops the snapshot and, for a job that never ran, the claim
    release().await;
    let mut reply = match result {
        Ok(reply) => reply,
        Err(e) => {
            if !published.load(Ordering::SeqCst) {
                let _ = std::fs::remove_file(&reservation);
                let _ = std::fs::remove_file(&temp);
            }
            return Err(e);
        }
    };
    let result_path = target.to_string_lossy().into_owned();
    // a new DNG is filed as the result of its source, as AI Denoise and
    // removal file theirs; one added to was filed when it was made
    if reply["updated"].as_bool() == Some(false) {
        let (plugin, applied) = if denoising { ("ai-denoise", false) } else { ("generative-remove", removing) };
        if let Err(e) = plugins.record(plugins::Return {
            original: path.clone(), result: result_path.clone(), plugin: plugin.into(), applied,
        }) {
            return Err(format!("created {result_path}, but its Edit In record could not be saved: {e}"));
        }
    }
    reply["original"] = json!(path);
    reply["path"] = json!(result_path);
    serde_json::from_value(reply).map_err(|e| {
        format!("wrote {result_path}, but the engine's completion reply was invalid: {e}")
    })
}

// the engine's enhance_recipe reply: None for a file that is not an enhanced DNG
fn enhance_recipe_reply(reply: Value) -> Result<Option<EnhanceRecipe>, String> {
    if reply["shared"].as_bool() != Some(true) {
        return Ok(None);
    }
    serde_json::from_value(reply).map(Some).map_err(|e| format!("the engine's recipe reply was invalid: {e}"))
}

// what an enhanced DNG was made with, or null for any other file. read on one
// of the engine's thumbnail threads, so it does not wait behind exports
#[tauri::command]
#[specta::specta]
pub(crate) async fn enhance_recipe(state: State<'_, AppState>, path: String) -> Result<Option<EnhanceRecipe>, String> {
    let t = state.tagged.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if !crate::volumes::answering(Path::new(&path)) {
            return Err(engine::not_answering(&path));
        }
        let tag = t.tag();
        enhance_recipe_reply(t.request(tag, json!({ "cmd": "enhance_recipe", "path": path, "foreground": true }))?)
    }).await.map_err(|e| e.to_string())?
}

// whether Panorama Merge can stitch: the engine built with OpenCV's
// stitching module
#[tauri::command]
#[specta::specta]
pub(crate) async fn pano_can_merge(state: State<'_, AppState>) -> Result<bool, String> {
    let reply = state.request("pano_can_merge", json!({ "cmd": "version" }))?;
    Ok(reply["pano"].as_bool().unwrap_or(false))
}

pub(crate) fn extension(format: &str) -> &str {
    match format {
        "jpeg" => "jpg",
        "tiff" => "tif",
        "heif" => "heic",
        other => other,
    }
}

// where a folder export writes, and each image's file name
fn export_dir(dir: &str, subfolder: Option<&str>) -> PathBuf {
    let mut d = PathBuf::from(dir);
    if let Some(sub) = subfolder.filter(|s| !s.trim().is_empty()) {
        d.push(sub.trim());
    }
    d
}

// the folder one image goes into: the export's, or a subfolder of it from
// the subfolder pattern
fn item_root<'a>(dir: &'a Path, item: &'a ExportItem) -> Result<&'a Path, String> {
    match item.source_path.as_deref() {
        Some(source) => Path::new(source).parent().filter(|p| p.is_absolute())
            .ok_or_else(|| format!("the original has no local folder: {source}")),
        None => Ok(dir),
    }
}

fn item_dir(dir: &Path, item: &ExportItem) -> Result<PathBuf, String> {
    Ok(item_root(dir, item)?.join(crate::move_cmds::subfolder(item.subdir.as_deref())?))
}

fn export_stem(item: &ExportItem) -> String {
    match item.stem.trim() {
        "" => format!("image-{}", item.imgid),
        s => s.to_string(),
    }
}

// the page sends names without separators; one that has them would write
// outside the folder the user chose
fn one_name(stem: &str) -> Result<(), String> {
    if Path::new(stem).file_name() == Some(std::ffi::OsStr::new(stem)) { Ok(()) } else { Err(format!("not a file name: {stem}")) }
}

// each image's file in a folder export, and whether it is already there,
// so that the dialog can ask what to do before exporting
#[tauri::command]
#[specta::specta]
pub(crate) async fn export_existing(items: Vec<ExportItem>, dir: String, subfolder: Option<String>, format: String) -> Vec<ExistingFile> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = export_dir(&dir, subfolder.as_deref());
        // a folder that does not answer is not waited on; the empty list tells the page,
        // which treats a short list as "not answering" and stops the export
        let ext = extension(&format);
        let mut files = Vec::with_capacity(items.len());
        let mut checked = std::collections::HashSet::new();
        for item in &items {
            let Ok(root) = item_root(&dir, item) else { return Vec::new() };
            if checked.insert(root) && !crate::volumes::answering(root) {
                return Vec::new();
            }
            // a subfolder refused here is refused again by the export, which reports it
            let dir = item_dir(&dir, item).unwrap_or_else(|_| root.to_path_buf());
            let path = dir.join(format!("{}.{ext}", export_stem(item)));
            // a name refused here is refused by the export too
            let exists = one_name(&export_stem(item)).is_ok() && path.exists();
            files.push(ExistingFile { exists, path: path.to_string_lossy().into_owned() });
        }
        files
    }).await.unwrap_or_default()
}

// a target's key among the exports', without case: macOS and Windows names ignore it.
// by its parts, so that Windows' two separators give one key
pub(crate) fn target_key(p: &Path) -> String {
    p.components().collect::<PathBuf>().to_string_lossy().to_lowercase()
}

// the targets each running export has given out, by its `held` tag. a photo
// is written under its name only once it is complete, so until then the disk
// does not show that the name is in use.
// lock order: none. the lock is a leaf, held for one lookup and insert, and
// never together with another lock (export_cancels included), a look at the
// disk or an engine request
pub(crate) type ExportClaims = Arc<Mutex<HashMap<u64, HashSet<String>>>>;

// one export's targets among them, let go when the export ends, however it ends
struct ClaimEntry {
    map: ExportClaims,
    held: u64,
}

impl ClaimEntry {
    // whether `p` is now this export's: false when this export or another one
    // has it. `replace` takes it all the same
    fn claim(&self, p: &Path, replace: bool) -> bool {
        let key = target_key(p);
        let mut map = self.map.lock().unwrap_or_else(|e| e.into_inner());
        if !replace && map.values().any(|keys| keys.contains(&key)) {
            return false;
        }
        map.entry(self.held).or_default().insert(key);
        true
    }

    // whether a running export has `p`, this one included
    fn held(&self, p: &Path) -> bool {
        let key = target_key(p);
        self.map.lock().unwrap_or_else(|e| e.into_inner()).values().any(|keys| keys.contains(&key))
    }

    fn release(&self, p: &Path) {
        if let Some(keys) = self.map.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&self.held) {
            keys.remove(&target_key(p));
        }
    }
}

impl Drop for ClaimEntry {
    fn drop(&mut self) {
        self.map.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.held);
    }
}

// the target for one image, or None when an existing file is to be left alone.
// `claim` takes a name, and is false for one a running export has already given
// out: overwrite and skip are for files that were there before, so a second
// photo with the same name (a raw and its JPEG, a virtual copy, the same photo
// in another export) gets a number instead of replacing the first or being
// dropped. `asked` is a choice the dialog asked the user for that photo: its
// overwrite takes the name from whoever has it, and its skip stands for any
// file that is there. a file seen there is not claimed, only asked for with
// `held`: a claim would make another export number a file nobody is writing. a
// name that looks free is claimed and looked at again, and let go with
// `release` when a file has it by then: without the second look, an export
// that finishes in between would lose its new file.
// looks at the disk, so it is not for an async thread
#[allow(clippy::too_many_arguments)]
pub(crate) fn export_target(dir: &Path, stem: &str, ext: &str, conflict: &str, asked: bool,
                 claim: &dyn Fn(&Path, bool) -> bool, held: &dyn Fn(&Path) -> bool,
                 release: &dyn Fn(&Path)) -> Option<PathBuf> {
    let first = dir.join(format!("{stem}.{ext}"));
    let (replace, skip) = (conflict == "overwrite", conflict == "skip");
    if !replace && first.exists() {
        if skip && (asked || !held(&first)) {
            return None;
        }
    } else if claim(&first, asked && replace) {
        if replace || !first.exists() {
            return Some(first);
        }
        release(&first);
        if skip {
            return None;
        }
    } else if skip && asked && first.exists() {
        return None;
    }
    (1..).map(|n| dir.join(format!("{stem}-{n}.{ext}"))).find(|p| {
        if p.exists() || !claim(p, false) {
            return false;
        }
        let free = !p.exists();
        if !free {
            release(p);
        }
        free
    })
}

// whether writing `target` would replace one of the exported photos' own files,
// however the folder was reached (a link, another case).
// looks at the disk, so it is not for an async thread
fn is_original(target: &Path, originals: &[PathBuf]) -> bool {
    let key = target_key(target);
    if originals.iter().any(|path| target_key(path) == key) {
        return true;
    }
    let name = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_lowercase());
    let Ok(real) = target.canonicalize() else { return false };
    originals.iter()
        .filter(|path| name(path) == name(target) || name(path) == name(&real))
        // a photo on a drive that does not answer is not waited on: its file
        // cannot be the target, which was just read
        .any(|path| crate::volumes::answering(path)
            && path.canonicalize().is_ok_and(|p| target_key(&p) == target_key(&real)))
}

// when this run of the app first exported to Immich
fn first_immich_export() -> SystemTime {
    static FIRST: OnceLock<SystemTime> = OnceLock::new();
    *FIRST.get_or_init(SystemTime::now)
}

// a new folder for one export to Immich in `root`, the cache's immich-export.
// each export has its own, so that one ending never deletes a file or the
// folder of another. first deletes what an app that was killed left there
// over a day before `first`, this run's first such export: later things may
// belong to an export that is still running, however long the computer slept
fn immich_folder(root: &Path, first: SystemTime, now: SystemTime) -> std::io::Result<tempfile::TempDir> {
    std::fs::create_dir_all(root)?;
    // a clock set back since then must not make a running export's folder look old
    if let Some(before) = first.min(now).checked_sub(Duration::from_secs(24 * 60 * 60)) {
        sweep_older(root, before);
    }
    tempfile::Builder::new().prefix("export-").tempdir_in(root)
}

// deletes the direct children of `root` last changed before `before`. links
// are left alone, `root` itself being one included. what cannot be deleted
// stays for the next time
fn sweep_older(root: &Path, before: SystemTime) {
    if !std::fs::symlink_metadata(root).is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if !meta.modified().is_ok_and(|t| t < before) {
            continue;
        }
        // neither is true of a link; remove_dir_all does not follow those inside
        let _ = if meta.is_dir() {
            std::fs::remove_dir_all(&path)
        } else if meta.is_file() {
            std::fs::remove_file(&path)
        } else {
            continue;
        };
    }
}

// export images one at a time on the engine's export thread (main.c,
// _export_run), without engine(), so the photo is edited meanwhile. each
// renders its edit as it was when the export was asked for, which the
// engine holds for `job` (export_hold). progress goes to the window as
// "export-progress"; export_cancel stops before the next image
#[tauri::command]
#[specta::specta]
pub(crate) async fn export_images(
    app: AppHandle,
    state: State<'_, AppState>,
    job: u64,
    items: Vec<ExportItem>,
    options: ExportOptions,
) -> Result<ExportReply, String> {
    let macro_source = if let Some(id) = options.macro_plugin.as_ref() {
        let item = items.first().filter(|item| items.len() == 1 && item.subdir.is_none())
            .ok_or("macro-export-context")?;
        let source = state.tagged.known_photo(item.imgid).map(|photo| photo.path)
            .filter(|path| item.source_path.as_ref() == Some(path))
            .ok_or("macro-export-context")?;
        if options.format != "tiff" || options.bpp != Some(16) || options.conflict != "unique"
            || item.conflict.is_some() || options.subfolder.is_some() || options.immich_album.is_some()
            || Path::new(&item.stem).file_name().and_then(|name| name.to_str()) != Some(item.stem.as_str()) {
            return Err("macro-export-context".into());
        }
        let (handle, plugin) = (app.clone(), id.clone());
        let config = tauri::async_runtime::spawn_blocking(move || handle.state::<crate::plugins::Plugins>().ready(&plugin))
            .await.map_err(|e| e.to_string())??;
        if config.kind != "macro-studio" { return Err("macro-export-context".into()); }
        Some((source, id.clone()))
    } else { None };
    // to Immich: rendered into a folder of its own in the cache, each file
    // uploaded and deleted, then the lot added to the album
    let immich = match &options.immich_album {
        Some(_) => {
            let conn = tauri_plugin_immporter::immich_connection(&app)
                .ok_or("Immich is not set up: add its URL and API key in Preferences")?;
            let c = tauri::async_runtime::spawn_blocking(move || immich_upload::Immich::new(&conn))
                .await.map_err(|e| e.to_string())??;
            Some(std::sync::Arc::new(c))
        }
        None => None,
    };
    // deleted with what is in it when dropped, so on every way out
    let staging = match &immich {
        Some(_) => {
            let root = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("immich-export");
            Some(tauri::async_runtime::spawn_blocking(move || immich_folder(&root, first_immich_export(), SystemTime::now()))
                .await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?)
        }
        None => None,
    };
    let dir = match &staging {
        Some(folder) => folder.path().to_path_buf(),
        None => export_dir(&options.dir, options.subfolder.as_deref()),
    };
    let conflict = if immich.is_some() { "unique" } else { options.conflict.as_str() };
    let ext = extension(&options.format);
    let path_text = |p: &Path| p.to_string_lossy().into_owned();
    let (mut written, mut skipped, mut failed) = (Vec::<String>::new(), Vec::<String>::new(), Vec::<ExportFailure>::new());
    let mut keyworded = Vec::<crate::typed_export::TaggedOriginal>::new();
    let (mut uploaded, mut duplicates, mut ids) = (0u64, 0u64, Vec::<String>::new());
    let total = items.len();
    let keywords = options.keywords.clone().unwrap_or_default();
    let tag_original = options.keywords_on_original.unwrap_or(false) && !keywords.is_empty();
    let tagged = state.tagged.clone();
    let held = tagged.tag();
    let imgids: Vec<i64> = items.iter().map(|i| i.imgid).collect();
    state.request("export_images", json!({ "cmd": "export_hold", "job": held, "imgids": imgids }))?;
    let cancel = Arc::new(AtomicBool::new(false));
    state.export_cancels.lock().unwrap().insert(job, cancel.clone());
    // removed on every exit, including an early return, a panic or a dropped future
    let _registered = CancelEntry { map: &state.export_cancels, job };
    let mut cancelled = false;
    let claims = Arc::new(ClaimEntry { map: state.export_claims.clone(), held });
    // the photos' own files, which no export replaces, whatever folder it writes to
    let originals: Arc<Vec<PathBuf>> = Arc::new(items.iter()
        .flat_map(|item| [item.source_path.clone(), tagged.known_photo(item.imgid).map(|photo| photo.path)])
        .flatten().map(PathBuf::from).collect());
    for (n, item) in items.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            cancelled = true;
            break;
        }
        let stem = export_stem(item);
        let conflict = match (&immich, item.conflict.as_deref()) {
            (None, Some(c)) => c,
            _ => conflict,
        };
        // to Immich every image renders into the export's cache folder
        let item_dir = one_name(&stem).and_then(|()| match &immich {
            Some(_) => Ok(dir.clone()),
            None => item_dir(&dir, item),
        });
        let asked = immich.is_none() && item.conflict.is_some();
        // the folder may be on a share, so it is looked at on a blocking thread
        let chosen = match item_dir {
            Ok(folder) => {
                let first = folder.join(format!("{stem}.{ext}"));
                let (stem, ext, beside, claims) = (stem.clone(), ext.to_string(), item.source_path.is_some(), claims.clone());
                let (conflict, originals) = (conflict.to_string(), originals.clone());
                tauri::async_runtime::spawn_blocking(move || {
                    if beside && !crate::volumes::answering(&folder) {
                        return Err(format!("the export folder is not answering: {}", folder.display()));
                    }
                    let conflict = if conflict == "overwrite" && is_original(&first, &originals) { "unique" } else { &conflict };
                    Ok((first, export_target(&folder, &stem, &ext, conflict, asked,
                        &|p, replace| claims.claim(p, replace), &|p| claims.held(p), &|p| claims.release(p))))
                }).await.map_err(|e| e.to_string()).and_then(|r| r)
            }
            Err(e) => Err(e),
        };
        match chosen {
            Err(error) => failed.push(ExportFailure { file: path_text(&dir.join(format!("{stem}.{ext}"))), error }),
            Ok((first, None)) => skipped.push(path_text(&first)),
            Ok((_, Some(target))) => {
                // AI Denoise on but not yet prepared: prepared now, its share
                // shown as the job's stage (background.ts), so the photo does
                // not export without it
                let progress: crate::ai_cmds::ProgressFn = {
                    let app = app.clone();
                    Box::new(move |p: &Value| {
                        let _ = app.emit("export-progress", json!({ "job": job, "done": n, "total": total, "denoise": p["done"] }));
                    })
                };
                let prepared = crate::ai_cmds::aidenoise_for_export(&app, &state, item.imgid, item.source_path.as_deref(),
                                                                    cancel.clone(), progress).await;
                if prepared.as_ref().is_ok_and(|p| *p) {
                    let _ = app.emit("export-progress", json!({ "job": job, "done": n, "total": total }));
                }
                if let Err(e) = prepared {
                    if cancel.load(Ordering::SeqCst) {
                        cancelled = true;
                        break;
                    }
                    failed.push(ExportFailure { file: path_text(&target), error: format!("AI Denoise could not be prepared: {e}") });
                    let _ = app.emit("export-progress", json!({ "job": job, "done": n + 1, "total": total }));
                    continue;
                }
                let mut req = json!({
                    "cmd": "export", "job": held, "imgid": item.imgid, "out": target, "format": options.format,
                    "color_space": options.color_space,
                });
                if let Some(q) = options.quality { req["quality"] = json!(q); }
                if let Some(b) = options.bpp { req["bpp"] = json!(b); }
                if let Some(p) = options.pq_peak { req["pq_peak"] = json!(p); }
                if let Some(l) = options.long_edge { req["long_edge"] = json!(l); }
                if let Some(f) = &item.frame { req["frame"] = f.clone(); }
                for (key, v) in [("location", options.location), ("camera", options.camera), ("serials", options.serials),
                                 ("description", options.description), ("tags", options.tags),
                                 ("history", options.history)] {
                    if let Some(v) = v { req[key] = json!(v); }
                }
                if immich.is_some() { req["hierarchical_tags"] = json!(true); }
                if let Some(u) = options.upscale { req["upscale"] = json!(u); }
                if let Some(p) = &options.ai_provider { req["ai_provider"] = json!(p); }
                if let Some(d) = options.ai_device { req["ai_device"] = json!(d); }
                if !keywords.is_empty() { req["keywords"] = json!(keywords); }
                let t = tagged.clone();
                let tag = t.tag();
                let link = macro_source.as_ref().map(|(source, plugin)| (app.clone(), crate::plugins::Return {
                    original: source.clone(), result: path_text(&target), plugin: plugin.clone(), applied: true,
                }));
                let result = tauri::async_runtime::spawn_blocking(move || {
                    let reply = t.request(tag, req)?;
                    if let Some((app, link)) = link {
                        let path = link.result.clone();
                        let recorded = app.state::<crate::plugins::Plugins>().record(link);
                        let _ = app.emit("plugin-files-changed", [path]);
                        recorded?;
                    }
                    Ok(reply)
                }).await.map_err(|e| e.to_string()).and_then(|r| r);
                if result.is_ok() && tag_original {
                    let req = json!({ "cmd": "keywords_set", "imgid": item.imgid, "add": keywords, "remove": [] });
                    match state.request("export_images", req) {
                        Err(e) => failed.push(ExportFailure { file: path_text(&target),
                            error: format!("exported, but the keywords were not added to the original: {e}") }),
                        Ok(reply) => if let Ok(reply) = serde_json::from_value::<crate::typed_library::KeywordsReply>(reply) {
                            crate::mirror_notes::fields(&state, state.tagged.known_photo(item.imgid),
                                crate::mirror_notes::keywords_fields(reply.keywords.clone()));
                            keyworded.push(crate::typed_export::TaggedOriginal { imgid: item.imgid, keywords: reply.keywords });
                        },
                    }
                }
                match (result, &immich) {
                    (Ok(_), None) => written.push(path_text(&target)),
                    (Ok(_), Some(c)) => {
                        let (c, file) = (c.clone(), target.clone());
                        let created = immich_upload::iso_time(item.created.as_deref());
                        let up = tauri::async_runtime::spawn_blocking(move || {
                            let up = c.upload(&file, &created);
                            let _ = std::fs::remove_file(&file);
                            up
                        }).await.map_err(|e| e.to_string()).and_then(|r| r);
                        match up {
                            Ok((id, dup)) => {
                                if dup { duplicates += 1 } else { uploaded += 1 }
                                ids.push(id);
                            }
                            Err(e) => failed.push(ExportFailure { file: path_text(&target), error: e }),
                        }
                    }
                    (Err(e), _) => failed.push(ExportFailure { file: path_text(&target), error: e }),
                }
            }
        }
        let _ = app.emit("export-progress", json!({ "job": job, "done": n + 1, "total": total }));
    }
    // every file is written or failed, so the names are free for other exports
    drop(claims);
    // the photos not reached, and their snapshots; after the last export,
    // on the same thread
    drop(_registered);
    let t = tagged.clone();
    let tag = t.tag();
    let _ = tauri::async_runtime::spawn_blocking(move || t.request(tag, json!({ "cmd": "export_release", "job": held })))
        .await;
    if let (Some(c), Some(album)) = (immich, options.immich_album.clone()) {
        let added = tauri::async_runtime::spawn_blocking(move || {
            drop(staging);
            c.add_to_album(&album, &ids)
        }).await.map_err(|e| e.to_string()).and_then(|r| r);
        if let Err(e) = added {
            failed.push(ExportFailure { file: String::new(), error: e });
        }
        return Ok(ExportReply { written: vec![], skipped, failed, dir: None, cancelled, uploaded: Some(uploaded),
                                duplicates: Some(duplicates), album: options.immich_album, tagged: keyworded });
    }
    Ok(ExportReply { written, skipped, failed, dir: items.iter().all(|item| item.source_path.is_none()).then(|| path_text(&dir)), cancelled, uploaded: None, duplicates: None,
                     album: None, tagged: keyworded })
}

// removes an export job's cancel flag when it goes out of scope
struct CancelEntry<'a> {
    map: &'a Mutex<HashMap<u64, Arc<AtomicBool>>>,
    job: u64,
}

impl Drop for CancelEntry<'_> {
    fn drop(&mut self) {
        // a poisoned lock still holds a usable map
        self.map.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.job);
    }
}

// stops export_images' `job` before its next image
#[tauri::command]
#[specta::specta]
pub(crate) fn export_cancel(state: State<'_, AppState>, job: u64) {
    if let Some(c) = state.export_cancels.lock().unwrap().get(&job) {
        c.store(true, Ordering::SeqCst);
    }
}

// the file dialogs of the commands below are opened here, so a path the
// page names is never read or written; none when the dialog is cancelled
pub(crate) async fn pick_files(app: &AppHandle, title: &str, exts: &[&str], multiple: bool) -> Result<Vec<PathBuf>, String> {
    let handle = app.clone();
    let (title, exts) = (title.to_string(), exts.iter().map(|e| e.to_string()).collect::<Vec<_>>());
    tauri::async_runtime::spawn_blocking(move || {
        let exts: Vec<&str> = exts.iter().map(String::as_str).collect();
        let dialog = handle.dialog().file().add_filter(title, &exts);
        let picked = if multiple {
            dialog.blocking_pick_files().unwrap_or_default()
        } else {
            dialog.blocking_pick_file().into_iter().collect()
        };
        picked.into_iter().filter_map(|f| f.into_path().ok()).collect()
    })
    .await
    .map_err(|e| e.to_string())
}

// one file, the dialog opening in `dir`; none when it is cancelled
pub(crate) async fn pick_file_in(app: &AppHandle, title: &str, exts: &[&str], dir: &Path) -> Result<Option<PathBuf>, String> {
    let handle = app.clone();
    let (title, dir) = (title.to_string(), dir.to_path_buf());
    let exts = exts.iter().map(|e| e.to_string()).collect::<Vec<_>>();
    tauri::async_runtime::spawn_blocking(move || {
        let exts: Vec<&str> = exts.iter().map(String::as_str).collect();
        handle.dialog().file().add_filter(title, &exts).set_directory(dir)
            .blocking_pick_file().and_then(|f| f.into_path().ok())
    })
    .await
    .map_err(|e| e.to_string())
}

// a folder, the dialog opening in `start` when it is one; none when cancelled
#[tauri::command]
#[specta::specta]
pub(crate) async fn pick_folder(app: AppHandle, start: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app.dialog().file();
        if Path::new(&start).is_dir() { dialog = dialog.set_directory(&start); }
        dialog.blocking_pick_folder().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())
}

pub(crate) async fn pick_save(app: &AppHandle, title: &str, exts: &[&str], name: &str) -> Result<Option<PathBuf>, String> {
    let handle = app.clone();
    let (title, name) = (title.to_string(), safe_file_name(name));
    let exts = exts.iter().map(|e| e.to_string()).collect::<Vec<_>>();
    tauri::async_runtime::spawn_blocking(move || {
        let exts: Vec<&str> = exts.iter().map(String::as_str).collect();
        handle.dialog().file().add_filter(title, &exts).set_file_name(name)
            .blocking_save_file().and_then(|f| f.into_path().ok())
    })
    .await
    .map_err(|e| e.to_string())
}

// a name the page suggests for a save dialog, with path separators and the
// characters Windows refuses taken out
fn safe_file_name(name: &str) -> String {
    let cleaned: String = name.chars().map(|c| if "/\\:*?\"<>|".contains(c) || c.is_control() { '_' } else { c }).collect();
    cleaned.trim_matches(['.', ' ']).to_string()
}

// the canonical form of `path` when it lies inside one of `dirs`, which are
// compared canonical too, component by component, so a sibling sharing a
// prefix, `..` and a link out of the folder do not pass
pub(crate) fn path_inside(path: &Path, dirs: &[&Path]) -> Result<PathBuf, String> {
    let real = std::fs::canonicalize(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let inside = dirs.iter().filter_map(|d| std::fs::canonicalize(d).ok()).any(|d| real.starts_with(d));
    if inside { Ok(real) } else { Err("this is not one of the looks".into()) }
}

// look files the user picked, each added to the user's looks, and presets
// files they picked beside them; the page gets the presets' documents (it
// stores them), the number of looks added and what failed
#[tauri::command]
#[specta::specta]
pub(crate) async fn shared_import(app: AppHandle, state: State<'_, AppState>) -> Result<SharedImport, String> {
    let picked = pick_files(&app, "Presets and looks", &["json", "dtstyle"], true).await?;
    let (mut presets, mut looks, mut failed) = (Vec::new(), 0, Vec::new());
    for path in picked {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let is_look = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("dtstyle"));
        let done = if is_look {
            import_look(&state, &path).map(|_| looks += 1)
        } else {
            read_preset_file(&path).map(|v| presets.push(v))
        };
        if let Err(e) = done { failed.push(format!("{name}: {e}")) }
    }
    Ok(SharedImport { presets, looks, failed })
}

// the Export dialog's preview: one image exported as the dialog would, as
// a small JPEG into the runtime folder, its bytes handed back. `long_edge`
// is the export's own, capped so the preview stays quick; the frame's pixel
// sizes follow it, so the preview is a scaled copy of the export
#[tauri::command]
#[specta::specta]
pub(crate) async fn export_preview(
    state: State<'_, AppState>,
    item: ExportItem,
    options: ExportOptions,
    cap: i64,
) -> Result<bindings::Frame, String> {
    let out = state._frame_output.path("export-preview.jpg");
    let mut req = json!({
        "cmd": "export", "imgid": item.imgid, "out": out, "format": "jpeg", "quality": 85,
        "color_space": "srgb", "long_edge": options.long_edge.map_or(cap, |l| l.min(cap)),
        "px_long_edge": options.long_edge.unwrap_or(0), "draft": true, "transient": true,
    });
    if let Some(f) = &item.frame { req["frame"] = f.clone(); }
    // read while the engine is still ours, so no other preview overwrites it
    let result = state.request_then("export_preview", req, |_| {
        frame_output::FrameOutput::read(&out).map(|b| bindings::Frame(Response::new(b))).map_err(|e| format!("preview: {e}"))
    });
    state._frame_output.remove(&out);
    result
}

// the Export dialog's presets, a document the front end shapes; none yet is
// null
#[tauri::command]
#[specta::specta]
pub(crate) async fn export_presets_load(state: State<'_, AppState>) -> Result<Option<PresetsFile>, String> {
    let path = state.presets_path.with_file_name("export-presets.json");
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map(Some).map_err(|e| format!("export presets: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("export presets: {e}")),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn export_presets_save(state: State<'_, AppState>, presets: PresetsFile) -> Result<(), String> {
    let path = state.presets_path.with_file_name("export-presets.json");
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&presets).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| format!("export presets: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("export presets: {e}"))
}

// presets shared as a file: written where the save dialog opened here
// asks (false when it is cancelled), and read back from a file its open
// dialog picks (null when it is cancelled). a preset file is small, so
// anything larger is not one
#[tauri::command]
#[specta::specta]
pub(crate) async fn export_presets_export(app: AppHandle, contents: Value, name: String, label: String) -> Result<bool, String> {
    let Some(path) = pick_save(&app, &label, &["json"], &format!("{name}.json")).await? else { return Ok(false) };
    write_preset_file(&path, &contents).map(|_| true)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn export_presets_import(app: AppHandle, label: String) -> Result<Option<Value>, String> {
    let picked = pick_files(&app, &label, &["json"], false).await?;
    picked.first().map(|p| read_preset_file(p)).transpose()
}

fn write_preset_file(path: &Path, contents: &Value) -> Result<(), String> {
    let text = serde_json::to_string_pretty(contents).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display()))
}

fn read_preset_file(path: &Path) -> Result<Value, String> {
    let shown = path.display();
    let size = std::fs::metadata(path).map_err(|e| format!("{shown}: {e}"))?.len();
    if size > 1 << 20 {
        return Err("this file is too large to be a preset".into());
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("{shown}: {e}"))?;
    serde_json::from_str(&text).map_err(|_| "this file is not a preset".into())
}

// the user's presets, as the front end shapes them; none yet is an empty list
#[tauri::command]
#[specta::specta]
pub(crate) async fn presets_load(state: State<'_, AppState>) -> Result<PresetsDoc, String> {
    match std::fs::read_to_string(&state.presets_path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("presets: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(PresetsDoc::List(Vec::new())),
        Err(e) => Err(format!("presets: {e}")),
    }
}

// written beside and renamed over, so a crash never leaves half a file
#[tauri::command]
#[specta::specta]
pub(crate) async fn presets_save(state: State<'_, AppState>, presets: PresetsFile) -> Result<(), String> {
    let tmp = state.presets_path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&presets).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| format!("presets: {e}"))?;
    std::fs::rename(&tmp, &state.presets_path).map_err(|e| format!("presets: {e}"))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enhance_changes_and_recipes() {
        let parts = |v: serde_json::Value| enhance_parts(serde_json::from_value(v).unwrap());
        assert!(parts(json!({ "kind": "add", "denoise": null, "mask": null })).is_err());
        assert_eq!(parts(json!({ "kind": "add", "denoise": 0.5 })).unwrap().0.and_then(|n| n.as_f64()), Some(0.5));
        let detailed = parts(json!({ "kind": "add", "denoise": 0.5, "detail": 0.25 })).unwrap();
        assert_eq!(detailed.1.and_then(|n| n.as_f64()), Some(0.25));
        assert_eq!(parts(json!({ "kind": "undoRemoval", "id": "a" })).unwrap().3.as_deref(), Some("a"));
        assert!(parts(json!({ "kind": "denoiseOff" })).unwrap().2);
        assert!(enhance_recipe_reply(json!({ "ok": true, "shared": false })).unwrap().is_none());
        let recipe = enhance_recipe_reply(json!({ "ok": true, "tag": 1, "shared": true, "denoise": null,
            "removals": [{ "id": "a", "box": [1, 2, 3, 4], "mask": "m" }], "base_available": true })).unwrap().unwrap();
        assert!(recipe.denoise.is_none() && recipe.base_available);
        assert_eq!(recipe.removals[0].bounds, [1, 2, 3, 4]);
    }

    #[test]
    fn export_extensions_follow_the_format() {
        assert_eq!(extension("jxl"), "jxl");
        assert_eq!(extension("jpeg"), "jpg");
        assert_eq!(extension("tiff"), "tif");
        assert_eq!(extension("dng"), "dng");
        assert_eq!(extension("avif"), "avif");
        assert_eq!(extension("heif"), "heic");
        assert_eq!(extension("exr"), "exr");
    }

    #[test]
    fn an_image_subfolder_stays_inside_the_export_folder() {
        let dir = Path::new("/exports");
        let item = |sub: Option<&str>| ExportItem { subdir: sub.map(String::from), ..Default::default() };
        assert_eq!(item_dir(dir, &item(None)).unwrap(), dir);
        assert_eq!(item_dir(dir, &item(Some("2026/11/18"))).unwrap(), dir.join("2026").join("11").join("18"));
        assert!(item_dir(dir, &item(Some("../elsewhere"))).is_err());
        assert!(item_dir(dir, &item(Some("/etc"))).is_err());
    }

    #[test]
    fn export_existing_looks_in_each_photos_subfolder() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        std::fs::create_dir_all(dir.join("2026/11/18")).unwrap();
        std::fs::write(dir.join("2026/11/18/a.jpg"), b"x").unwrap();
        let item = |sub: &str| ExportItem { stem: "a".into(), subdir: Some(sub.into()), ..Default::default() };
        let files = tauri::async_runtime::block_on(export_existing(
            vec![item("2026/11/18"), item("2026/11/19")], dir.to_string_lossy().into_owned(), None, "jpeg".into()));
        assert_eq!(files.len(), 2);
        assert!(Path::new(&files[0].path).ends_with("2026/11/18/a.jpg") && files[0].exists);
        assert!(Path::new(&files[1].path).ends_with("2026/11/19/a.jpg") && !files[1].exists);
    }

    #[test]
    fn source_folder_preflight_checks_each_original_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let first = tmp.path().join("first");
        let second = tmp.path().join("second");
        std::fs::create_dir_all(first.join("Export")).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(first.join("Export/photo.jpg"), b"existing").unwrap();
        let item = |root: &Path, subdir: Option<&str>| ExportItem {
            stem: "photo".into(),
            subdir: subdir.map(String::from),
            source_path: Some(root.join("photo.raw").to_string_lossy().into_owned()),
            ..Default::default()
        };
        let files = tauri::async_runtime::block_on(export_existing(
            vec![item(&first, Some("Export")), item(&second, None)],
            String::new(), None, "jpeg".into()));
        assert_eq!(files.len(), 2);
        assert_eq!(Path::new(&files[0].path), first.join("Export/photo.jpg"));
        assert!(files[0].exists);
        assert_eq!(Path::new(&files[1].path), second.join("photo.jpg"));
        assert!(!files[1].exists);
    }

    // one export's choice of a name, as export_images makes it
    fn choose(claims: &ClaimEntry, dir: &Path, stem: &str, conflict: &str, asked: bool) -> Option<String> {
        export_target(dir, stem, "jpg", conflict, asked, &|p, replace| claims.claim(p, replace), &|p| claims.held(p), &|p| claims.release(p))
            .map(|t| t.file_name().unwrap().to_string_lossy().into_owned())
    }

    fn chosen(claims: &ClaimEntry, dir: &Path, stem: &str, conflict: &str, asked: bool) -> String {
        choose(claims, dir, stem, conflict, asked).unwrap()
    }

    // another export that looks at the same name while this one does
    #[test]
    fn a_name_only_looked_at_is_not_taken() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        std::fs::write(dir.join("IMG.jpg"), "last week's").unwrap();
        let map = ExportClaims::default();
        let (a, b) = (ClaimEntry { map: map.clone(), held: 1 }, ClaimEntry { map, held: 2 });
        // B chooses at every step A takes
        for conflict in ["skip", "overwrite"] {
            let seen = std::cell::RefCell::new(Vec::new());
            let look = || {
                let name = choose(&b, dir, "IMG", conflict, false);
                if let Some(n) = &name { b.release(&dir.join(n)); }
                seen.borrow_mut().push(name);
            };
            let got = export_target(dir, "IMG", "jpg", "skip", false,
                &|p, replace| { let c = a.claim(p, replace); look(); c }, &|p| { look(); a.held(p) }, &|p| { look(); a.release(p) });
            assert_eq!(got, None);
            let want = (conflict == "overwrite").then(|| "IMG.jpg".to_string());
            assert!(!seen.borrow().is_empty() && seen.borrow().iter().all(|n| *n == want), "{conflict}: {:?}", seen.borrow());
        }
        // a file a running export has written is not skipped: the photo gets a number
        assert!(a.claim(&dir.join("IMG.jpg"), false));
        assert_eq!(choose(&b, dir, "IMG", "skip", false).as_deref(), Some("IMG-1.jpg"));
    }

    #[test]
    fn a_clock_set_back_does_not_sweep_a_running_export() {
        let tmp = tempfile::tempdir().unwrap();
        let ahead = SystemTime::now() + Duration::from_secs(3 * 24 * 60 * 60);
        let a = immich_folder(tmp.path(), ahead, SystemTime::now()).unwrap();
        let _b = immich_folder(tmp.path(), ahead, SystemTime::now()).unwrap();
        assert!(a.path().is_dir());
    }

    #[test]
    fn photos_named_alike_in_one_export_all_get_a_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        std::fs::write(dir.join("old.jpg"), b"x").unwrap();
        for conflict in ["overwrite", "skip", "unique"] {
            let one = ClaimEntry { map: ExportClaims::default(), held: 1 };
            // a raw and its JPEG, and a virtual copy: three photos, one name
            let got: Vec<_> = (0..3).map(|_| chosen(&one, dir, "IMG_1", conflict, false)).collect();
            assert_eq!(got, ["IMG_1.jpg", "IMG_1-1.jpg", "IMG_1-2.jpg"], "{conflict}");
        }
        let one = ClaimEntry { map: ExportClaims::default(), held: 1 };
        // a file there before the export still follows the choice, and a skip
        // does not keep the name for the next photo
        assert_eq!(choose(&one, dir, "old", "skip", false), None);
        assert_eq!(choose(&one, dir, "old", "skip", false), None);
        assert_eq!(chosen(&one, dir, "old", "overwrite", false), "old.jpg");
        // and an answer the dialog asked for stands, even for a repeat
        assert_eq!(chosen(&one, dir, "IMG_1", "overwrite", false), "IMG_1.jpg");
        assert_eq!(chosen(&one, dir, "IMG_1", "overwrite", true), "IMG_1.jpg");
        assert_eq!(choose(&one, dir, "old", "skip", true), None);
        // names differing only in case are one name
        assert_eq!(chosen(&one, dir, "img_1", "overwrite", false), "img_1-1.jpg");
    }

    #[test]
    fn an_export_name_never_leads_to_another_folder() {
        for good in ["IMG_1", "Paris-001", "a.b", "..-001", ".hidden"] {
            assert!(one_name(good).is_ok(), "{good}");
        }
        for bad in ["", ".", "..", "../x", "Smith/Jones", "/etc/x", "x/", "a/../b"] {
            assert!(one_name(bad).is_err(), "{bad}");
        }
        #[cfg(windows)]
        for bad in [r"..\x", r"C:\x", "C:x", r"\x"] {
            assert!(one_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn an_exported_photo_is_never_the_file_replaced() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("photos");
        std::fs::create_dir(&dir).unwrap();
        let photo = dir.join("IMG.jpg");
        std::fs::write(&photo, "original").unwrap();
        std::fs::write(dir.join("other.jpg"), "an earlier export").unwrap();
        let originals = [photo];
        assert!(is_original(&dir.join("IMG.jpg"), &originals));
        assert!(is_original(&dir.join("img.JPG"), &originals));
        assert!(!is_original(&dir.join("other.jpg"), &originals));
        assert!(!is_original(&dir.join("new.jpg"), &originals));
        // the same folder under another name
        #[cfg(unix)]
        {
            let link = tmp.path().join("link");
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert!(is_original(&link.join("IMG.jpg"), &originals));
            assert!(!is_original(&link.join("other.jpg"), &originals));
        }
    }

    #[test]
    fn exports_running_at_once_never_share_a_file() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        // `asked` too: with "Ask me", the dialog sends every photo a choice
        for (conflict, asked) in [("overwrite", false), ("skip", false), ("unique", false), ("unique", true), ("skip", true)] {
            let map = ExportClaims::default();
            let (a, b) = (ClaimEntry { map: map.clone(), held: 1 }, ClaimEntry { map: map.clone(), held: 2 });
            // a is still rendering, so there is no file yet
            assert_eq!(chosen(&a, dir, "IMG_1", conflict, asked), "IMG_1.jpg");
            assert_eq!(chosen(&b, dir, "IMG_1", conflict, asked), "IMG_1-1.jpg", "{conflict} {asked}");
            assert_eq!(chosen(&a, dir, "IMG_1", conflict, asked), "IMG_1-2.jpg", "{conflict} {asked}");
        }
        // Replace it, answered for this photo, takes the name
        let map = ExportClaims::default();
        let (a, b) = (ClaimEntry { map: map.clone(), held: 1 }, ClaimEntry { map: map.clone(), held: 2 });
        assert_eq!(chosen(&a, dir, "IMG_1", "unique", false), "IMG_1.jpg");
        assert_eq!(chosen(&b, dir, "IMG_1", "overwrite", true), "IMG_1.jpg");
        // and it stays taken for the others when the first export ends
        drop(a);
        let c = ClaimEntry { map: map.clone(), held: 3 };
        assert_eq!(chosen(&c, dir, "IMG_1", "overwrite", false), "IMG_1-1.jpg");
    }

    #[test]
    fn a_name_let_go_after_its_file_is_written_is_not_given_out_again() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let map = ExportClaims::default();
        let (a, b) = (ClaimEntry { map: map.clone(), held: 1 }, ClaimEntry { map: map.clone(), held: 2 });
        assert_eq!(chosen(&a, dir, "IMG_1", "unique", false), "IMG_1.jpg");
        // a writes its file and ends just before b asks for the name. had b looked
        // at the disk before that, it would have seen no file
        let a = std::cell::RefCell::new(Some(a));
        let target = export_target(dir, "IMG_1", "jpg", "unique", false, &|p, replace| {
            if a.borrow().is_some() {
                std::fs::write(dir.join("IMG_1.jpg"), b"a").unwrap();
                a.borrow_mut().take();
            }
            b.claim(p, replace)
        }, &|p| b.held(p), &|p| b.release(p));
        assert_eq!(target.unwrap(), dir.join("IMG_1-1.jpg"));
        let c = ClaimEntry { map, held: 3 };
        assert_eq!(chosen(&c, dir, "IMG_1", "unique", false), "IMG_1-2.jpg");
        // c let go of the name it found on disk
        assert_eq!(chosen(&c, dir, "IMG_1", "overwrite", false), "IMG_1.jpg");
    }

    #[test]
    fn claims_are_let_go_on_drop_and_unwind() {
        let map = ExportClaims::default();
        let other = ClaimEntry { map: map.clone(), held: 1 };
        assert!(other.claim(Path::new("/x/other.jpg"), false));
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mine = ClaimEntry { map: map.clone(), held: 2 };
            assert!(mine.claim(Path::new("/x/mine.jpg"), false));
            panic!("boom");
        }));
        assert!(r.is_err());
        assert_eq!(map.lock().unwrap().keys().copied().collect::<Vec<_>>(), [1]);
        drop(other);
        assert!(map.lock().unwrap().is_empty());
    }

    #[test]
    fn each_immich_export_has_its_own_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("cache/immich-export");
        let now = SystemTime::now();
        let (a, b) = (immich_folder(&root, now, now).unwrap(), immich_folder(&root, now, now).unwrap());
        assert_ne!(a.path(), b.path());
        assert!(a.path().parent() == Some(&root) && b.path().parent() == Some(&root));
        std::fs::write(a.path().join("IMG_1.jpg"), b"a").unwrap();
        std::fs::write(b.path().join("IMG_1.jpg"), b"b").unwrap();
        // one ends, with a file still in its folder; the other goes on
        let gone = a.path().to_path_buf();
        drop(a);
        assert!(!gone.exists());
        assert_eq!(std::fs::read(b.path().join("IMG_1.jpg")).unwrap(), b"b");
        std::fs::write(b.path().join("IMG_2.jpg"), b"b").unwrap();
        // and an export between two photos keeps its empty folder
        std::fs::remove_file(b.path().join("IMG_1.jpg")).unwrap();
        std::fs::remove_file(b.path().join("IMG_2.jpg")).unwrap();
        drop(immich_folder(&root, now, now).unwrap());
        assert!(b.path().is_dir());
    }

    #[test]
    fn a_new_immich_export_deletes_only_day_old_leftovers() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("immich-export");
        let beside = tmp.path().join("beside");
        std::fs::create_dir_all(root.join("export-killed/deeper")).unwrap();
        std::fs::create_dir_all(&beside).unwrap();
        std::fs::write(root.join("export-killed/deeper/IMG_1.jpg"), b"x").unwrap();
        // as 0.53.0 and before left them
        std::fs::write(root.join("IMG_1.jpg"), b"x").unwrap();
        std::fs::write(beside.join("keep.jpg"), b"x").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&beside, root.join("link")).unwrap();
            std::os::unix::fs::symlink(beside.join("keep.jpg"), root.join("link.jpg")).unwrap();
            std::os::unix::fs::symlink(&beside, root.join("export-killed/link")).unwrap();
        }
        let made = SystemTime::now();
        let hours = |n: u64| made + Duration::from_secs(n * 60 * 60);
        drop(immich_folder(&root, hours(23), hours(23)).unwrap());
        assert!(root.join("IMG_1.jpg").exists() && root.join("export-killed/deeper/IMG_1.jpg").exists());
        let new = immich_folder(&root, hours(25), hours(25)).unwrap();
        assert!(!root.join("IMG_1.jpg").exists() && !root.join("export-killed").exists());
        assert!(new.path().is_dir());
        // nothing outside the folder, and nothing through a link
        assert!(beside.join("keep.jpg").exists());
        #[cfg(unix)]
        {
            assert!(std::fs::symlink_metadata(root.join("link")).is_ok());
            // the folder being a link itself: exported to, but not swept
            let linked = tmp.path().join("linked");
            std::os::unix::fs::symlink(&beside, &linked).unwrap();
            drop(immich_folder(&linked, hours(25), hours(25)).unwrap());
            assert!(beside.join("keep.jpg").exists());
        }
    }

    #[test]
    fn cancel_entry_removes_on_drop_and_unwind() {
        let map = Mutex::new(HashMap::new());
        map.lock().unwrap().insert(7, Arc::new(AtomicBool::new(false)));
        drop(CancelEntry { map: &map, job: 7 });
        assert!(map.lock().unwrap().is_empty());
        map.lock().unwrap().insert(8, Arc::new(AtomicBool::new(false)));
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = CancelEntry { map: &map, job: 8 };
            panic!("boom");
        }));
        assert!(r.is_err() && map.lock().unwrap().is_empty());
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("immage-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn path_inside_accepts_only_the_folder() {
        let root = scratch("inside");
        let looks = root.join("looks");
        std::fs::create_dir_all(looks.join("pack")).unwrap();
        std::fs::create_dir_all(root.join("looksX")).unwrap();
        std::fs::write(looks.join("pack/a.dtstyle"), "x").unwrap();
        std::fs::write(root.join("looksX/b.dtstyle"), "x").unwrap();
        std::fs::write(root.join("c.dtstyle"), "x").unwrap();
        let dirs = [looks.as_path()];
        assert!(path_inside(&looks.join("pack/a.dtstyle"), &dirs).is_ok());
        // a sibling that shares the folder name as a prefix
        assert!(path_inside(&root.join("looksX/b.dtstyle"), &dirs).is_err());
        assert!(path_inside(&root.join("c.dtstyle"), &dirs).is_err());
        // `..` out of the folder
        assert!(path_inside(&looks.join("../c.dtstyle"), &dirs).is_err());
        // nothing there
        assert!(path_inside(&looks.join("missing.dtstyle"), &dirs).is_err());
        // a folder that is missing allows nothing
        assert!(path_inside(&root.join("c.dtstyle"), &[root.join("nope").as_path()]).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn path_inside_refuses_a_link_out() {
        let root = scratch("link");
        let looks = root.join("looks");
        std::fs::create_dir_all(&looks).unwrap();
        std::fs::write(root.join("secret"), "x").unwrap();
        std::os::unix::fs::symlink(root.join("secret"), looks.join("l.dtstyle")).unwrap();
        std::os::unix::fs::symlink(&root, looks.join("up")).unwrap();
        assert!(path_inside(&looks.join("l.dtstyle"), &[looks.as_path()]).is_err());
        assert!(path_inside(&looks.join("up/secret"), &[looks.as_path()]).is_err());
        // the folder itself may be reached through a link
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&looks, &alias).unwrap();
        std::fs::write(looks.join("ok.dtstyle"), "x").unwrap();
        assert!(path_inside(&alias.join("ok.dtstyle"), &[looks.as_path()]).is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn preset_files_round_trip_and_refuse_bad_input() {
        let dir = scratch("preset");
        let file = dir.join("p.json");
        write_preset_file(&file, &json!({ "presets": [1, 2] })).unwrap();
        assert_eq!(read_preset_file(&file).unwrap(), json!({ "presets": [1, 2] }));
        std::fs::write(&file, "not json").unwrap();
        assert_eq!(read_preset_file(&file).unwrap_err(), "this file is not a preset");
        std::fs::write(&file, vec![b' '; (1 << 20) + 1]).unwrap();
        assert!(read_preset_file(&file).unwrap_err().contains("too large"));
        assert!(read_preset_file(&dir.join("missing.json")).is_err());
        assert!(write_preset_file(&dir.join("no/such/dir.json"), &json!({})).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn suggested_save_names_lose_separators() {
        assert_eq!(safe_file_name("a/b\\c:d"), "a_b_c_d");
        assert_eq!(safe_file_name(" ..x.json"), "x.json");
    }

    #[test]
    fn the_removal_hash_is_the_shared_sha256_prefix() {
        // SHA-256("abc"), the vector the engine's files.c shares
        assert_eq!(remove_hash(Path::new("abc")), "ba7816bf8f01cfea");
        assert_eq!(remove_hash(Path::new("abc")).len(), 16);
        // a different target is a different reservation
        assert_ne!(remove_hash(Path::new("/p/a-removed.dng")), remove_hash(Path::new("/p/b-removed.dng")));
    }

    #[test]
    fn every_jpeg_name_keeps_a_jpeg_derivative() {
        for name in ["a.jpg", "a.JPEG", "a.jpe", "a.jfif"] {
            assert_eq!(lama_remove_extension(Path::new(name)), "jpg", "{name}");
        }
        for name in ["a.orf", "a.dng", "a.png", "a"] {
            assert_eq!(lama_remove_extension(Path::new(name)), "dng", "{name}");
        }
    }

    #[test]
    fn the_removal_target_skips_taken_names_and_reserves_its_own() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        // a JPEG source keeps its grid in a JPEG, any other source a DNG
        let (target, reservation, temp) = lama_remove_target(dir, "IMG_1", "jpg", 7).unwrap();
        assert_eq!(target, dir.join("IMG_1-removed.jpg"));
        assert_eq!(temp.file_name().unwrap().to_string_lossy(),
                   format!(".immage-remove-{}-7.part", remove_hash(&target)));
        assert_eq!(reservation.file_name().unwrap().to_string_lossy(),
                   format!(".immage-remove-{}.reserve", remove_hash(&target)));
        assert!(reservation.exists(), "the reservation is created before the hold");
        assert!(!target.exists(), "the visible target stays absent during the job");
        assert_eq!(reservation.file_name().unwrap().to_string_lossy().len(),
                   ".immage-remove-".len() + 16 + ".reserve".len(), "the reservation name is fixed-length");
        std::fs::remove_file(&reservation).unwrap();

        // a visible target, its exact sidecar and a hidden reservation each
        // push the choice to the next number
        std::fs::write(dir.join("IMG_1-removed.dng"), b"x").unwrap();
        std::fs::write(dir.join("IMG_1-removed_1.dng.xmp"), b"x").unwrap();
        let taken = dir.join("IMG_1-removed_2.dng");
        std::fs::write(dir.join(format!(".immage-remove-{}.reserve", remove_hash(&taken))), b"x").unwrap();
        let (target, reservation, _) = lama_remove_target(dir, "IMG_1", "dng", 7).unwrap();
        assert_eq!(target, dir.join("IMG_1-removed_3.dng"));
        assert!(reservation.exists());
        // the reservation excludes a concurrent Apply of the same target:
        // with the target still absent, the same candidate is not given twice
        let again = lama_remove_target(dir, "IMG_1", "dng", 8);
        assert_eq!(again.unwrap().0, dir.join("IMG_1-removed_4.dng"));
        std::fs::remove_file(dir.join(format!(".immage-remove-{}.reserve", remove_hash(&taken)))).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn removal_availability_advances_the_suffix_and_cleans_refused_reservations() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("engine");
        // A real Tagged client and child protocol, with the base candidate
        // refused as a stale library row and the next suffix available.
        let script = r#"#!/bin/sh
exec python3 -u -c '
import json, sys
from pathlib import Path
log = Path(sys.argv[1]).with_name("requests")
for line in sys.stdin:
    req = json.loads(line)
    with log.open("a") as f: f.write(json.dumps(req) + "\n")
    cmd = req.get("cmd")
    out = {"ok": True}
    for key in ["rid", "tag"]:
        if key in req: out[key] = req[key]
    if cmd == "lama_apply_check":
        available = not req["target"].endswith("IMG-removed.jpg")
        out["available"] = available
        if not available: out["reason"] = "stale library row"
    print(json.dumps(out), flush=True)
    if cmd == "quit": break
' "$0"
"#;
        std::fs::write(&bin, script).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        let engine = crate::engine::Engine::spawn(&bin, &tmp.path().join("runtime"),
                                                  &tmp.path().join("models")).unwrap();
        let tagged = engine.tagged();
        let photos = tmp.path().join("photos");
        std::fs::create_dir_all(&photos).unwrap();

        let (target, reservation, temp) = tauri::async_runtime::block_on(
            lama_remove_target_available(&tagged, &photos, "IMG", "jpg", 7)).unwrap();
        assert_eq!(target, photos.join("IMG-removed_1.jpg"));
        assert!(reservation.exists(), "the accepted candidate stays reserved for Apply");
        assert!(!temp.exists());
        let refused = photos.join(format!(".immage-remove-{}.reserve",
                                          remove_hash(&photos.join("IMG-removed.jpg"))));
        assert!(!refused.exists(), "the refused base reservation is removed after _1 is accepted");

        let requests = std::fs::read_to_string(tmp.path().join("requests")).unwrap();
        let targets: Vec<String> = requests.lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|req| req["cmd"] == "lama_apply_check")
            .map(|req| req["target"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(targets, vec![photos.join("IMG-removed.jpg").to_string_lossy().into_owned(),
                                 photos.join("IMG-removed_1.jpg").to_string_lossy().into_owned()]);
        drop(engine);
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_symlink_still_reserves_its_removal_target_name() {
        let tmp = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink("missing", tmp.path().join("IMG-removed.dng")).unwrap();
        let (target, reservation, _) = lama_remove_target(tmp.path(), "IMG", "dng", 7).unwrap();
        assert_eq!(target, tmp.path().join("IMG-removed_1.dng"));
        std::fs::remove_file(reservation).unwrap();
    }

    #[test]
    fn removal_sweep_removes_only_old_exact_hidden_names() {
        let tmp = tempfile::tempdir().unwrap();
        let old = std::time::SystemTime::now() - Duration::from_secs(7200);
        let names = [
            ".immage-remove-ba7816bf8f01cfea.reserve",
            ".immage-remove-ba7816bf8f01cfea-7.part",
            ".immage-remove-0123456789abcdef.reserve",
            ".immage-ba7816bf8f01cfea.part",
            ".immage-remove-ba7816bf8f01cfe.reserve",
            ".immage-remove-ba7816bf8f01cfea-a.b.part",
            "photo-removed.dng",
        ];
        for name in names {
            let path = tmp.path().join(name);
            std::fs::write(&path, b"x").unwrap();
            if name != ".immage-remove-0123456789abcdef.reserve" {
                std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
            }
        }
        let entries: Vec<_> = names.iter().map(|name| crate::listing::Entry {
            name: std::ffi::OsString::from(name), kind: crate::listing::Kind::File, stamp: None,
        }).collect();
        lama_remove_sweep_listing(tmp.path(), &entries);
        assert!(!tmp.path().join(names[0]).exists());
        assert!(!tmp.path().join(names[1]).exists());
        for name in &names[2..] {
            assert!(tmp.path().join(name).exists(), "{name} must be kept");
        }
    }

    #[test]
    fn an_enhanced_dng_has_one_reservation_and_a_free_name() {
        let tmp = tempfile::tempdir().unwrap();
        let (target, n) = enhance_free_name(tmp.path(), "IMG", 0).unwrap();
        assert_eq!((target.clone(), n), (tmp.path().join("IMG-enhanced.dng"), 0));
        let (reservation, temp) = enhance_reserve(&target, 7).unwrap();
        assert!(reservation.exists() && !temp.exists());
        // a second job is told, not given the next name
        let err = enhance_reserve(&target, 8).unwrap_err();
        assert!(err.contains("another job is writing"), "{err}");
        // an unrelated file, or a sidecar left behind, has the name
        std::fs::write(&target, b"x").unwrap();
        std::fs::write(tmp.path().join("IMG-enhanced_1.dng.xmp"), b"x").unwrap();
        assert_eq!(enhance_free_name(tmp.path(), "IMG", 0).unwrap().0, tmp.path().join("IMG-enhanced_2.dng"));
        for name in [reservation, temp] {
            assert!(lama_remove_sweep_name(&name.file_name().unwrap().to_string_lossy()));
        }
    }

    #[test]
    fn an_overlong_removal_target_is_refused_clearly() {
        let tmp = tempfile::tempdir().unwrap();
        let stem = "s".repeat(300);
        let err = lama_remove_target(tmp.path(), &stem, "dng", 1).unwrap_err();
        assert!(err.contains("too long"), "{err}");
        // a stem that fits the target but not its exact .xmp sidecar
        let stem = "s".repeat(240);
        let err = lama_remove_target(tmp.path(), &stem, "dng", 1).unwrap_err();
        assert!(err.contains("too long"), "{err}");
        // 239 fits both: <stem>-removed.dng is 251 bytes, its .xmp 255
        assert!(lama_remove_target(tmp.path(), &"s".repeat(239), "dng", 1).is_ok());
    }

    #[test]
    fn merge_progress_forwards_the_created_lines_optional_fields() {
        let plain = merge_event(3, &json!({ "done": 1, "total": 2, "stage": "photos", "last": false }));
        assert_eq!(plain, json!({ "job": 3, "done": 1, "total": 2, "stage": "photos", "last": false }));
        let created = merge_event(3, &json!({ "done": 1, "total": 1, "stage": "created", "last": true,
                                             "path": "/p/a-removed.dng", "imgid": 42, "request": 9 }));
        assert_eq!(created["path"], json!("/p/a-removed.dng"));
        assert_eq!(created["imgid"], json!(42));
        assert_eq!(created["request"], json!(9));
        assert_eq!(created["stage"], json!("created"));
    }
}
