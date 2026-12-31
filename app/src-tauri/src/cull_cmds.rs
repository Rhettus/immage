// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The auto-cull commands: plan a cull over some photos (analysis, grouping,
//! keepers, rejects, highlights), review and override it, apply it to the
//! library and undo it. The analysis reads the engine's small analysis
//! preview of each photo (never a full RAW decode), as jobs on the shared
//! analysis queue (cull_queue.rs, analysis_queue.rs: it gives way to the user
//! and to the pause Find offers), and keeps what it measured in the cull folder
//! (cull_store.rs) so a second run over the same files is quick. CLIP embeddings
//! Smart search already holds are reused (`search_embedding`). The numbers are cull_measure.rs and cull_features.rs and the planner
//! is cull_plan.rs and cull_group.rs; writing to the library is cull_apply.rs.
//!
//! Progress reaches the page as the `cull-run-progress` event:
//! `{ job, stage: "analyzing" | "waiting" | "grouping", done, total, file, path }`
//! (`file` is the photo's file name, `path` its full path: two photos in
//! different folders can share a name, so the page matches by `path`;
//! "waiting": the queue is paused and no photo is being analyzed);
//! an apply or undo reports as `cull-apply-progress` (see `apply_reporter`).
use crate::cache::{self, ANALYSIS_PREVIEW_EDGE as ANALYSIS_SIDE};
use crate::cull_queue;
use crate::cull_features::{features_of, Features, SimilarityMode};
use crate::cull_apply::{self, CullApplyOptions, CullApplyResult, CullChange, Library};
use crate::cull_plan::{self, CullGrouping, CullSettings, CullStatus, SubjectFocus};
use crate::cull_review::{CarryReport, CullEdit, CullEditResult, CullHistory, CullSet};
use crate::cull_store::{Cached, CullDecision, CullFailure, CullLibraryState, CullSession, CullUnfinished, CullTarget, Item, Store};
use crate::frame_output::FrameOutput;
use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map};
use specta::Type;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};

/// A user's own photo work (opening, rendering, browsing) this recent holds an analysis job
/// back, for at most `YIELD_MAX` (the engine's own background work waits on the same terms,
/// engine/main.c `engine_background_yield`).
const YIELD_GRACE: std::time::Duration = std::time::Duration::from_millis(300);
const YIELD_MAX: std::time::Duration = std::time::Duration::from_secs(2);

/// Running plans' cancel flags, by the page's job number.
fn jobs() -> &'static Mutex<HashMap<u64, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<u64, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

struct JobEntry(u64);

impl Drop for JobEntry {
    fn drop(&mut self) {
        jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

/// A photo to cull and the companions that share its decision. Only the head is analyzed.
#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullScopeItem {
    pub path: String,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub backing: Vec<CullTarget>,
    #[serde(default)]
    pub starred: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullScope {
    /// shown in the History list: a folder's name, "Selection"
    pub label: String,
    /// which scope this is (the session's `scope_key`); empty from a caller that sends none
    #[serde(default)]
    pub key: String,
    pub items: Vec<CullScopeItem>,
}

/// A session with its decisions.
#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullPlan {
    pub session: CullSession,
    /// effective: the planner's proposal with the user's review over it
    pub decisions: Vec<CullDecision>,
    pub sets: Vec<CullSet>,
    pub history: CullHistory,
}

#[derive(Serialize, Deserialize, Debug, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct CullOverrideResult {
    pub decision: CullDecision,
    /// library entries rewritten, when the session was already applied
    pub changes: Vec<CullChange>,
}

/// A session with its effective decisions, sets and history.
fn plan_of(store: &Store, session_id: i64) -> Result<Option<CullPlan>, String> {
    let Some(session) = store.session(session_id)? else { return Ok(None) };
    Ok(Some(CullPlan { decisions: store.decisions(session_id)?, sets: store.sets(session_id)?, history: store.history(session_id)?, session }))
}

fn store_path(state: &AppState) -> PathBuf {
    state.runtime.join("cull")
}

/// the `cull-run-progress` payload; `path` is the photo's full path ("" when the event names none)
pub(crate) fn progress_payload(job: u64, stage: &str, done: usize, total: usize, path: &str) -> serde_json::Value {
    let file = if path.is_empty() { String::new() } else { file_name(path) };
    json!({ "job": job, "stage": stage, "done": done, "total": total, "file": file, "path": path })
}

fn progress(app: &AppHandle, job: u64, stage: &str, done: usize, total: usize, path: &str) {
    let _ = app.emit("cull-run-progress", progress_payload(job, stage, done, total, path));
}

fn file_name(path: &str) -> String {
    Path::new(path).file_name().and_then(|n| n.to_str()).unwrap_or(path).to_string()
}

fn is_raw(path: &str) -> bool {
    Path::new(path).extension().and_then(|e| e.to_str()).is_some_and(|e| crate::immich_search::RAW_EXTENSIONS.iter().any(|r| r.eq_ignore_ascii_case(e)))
}

/// A RAW's own embedded preview, as pixels at `ANALYSIS_SIDE`: the camera's JPEG, sharpened as its other
/// JPEGs are, which is what the blur steps were set on. The engine's analysis preview of a RAW is a
/// fast render of the unsharpened sensor data and reads two to four times softer, so a sharp RAW fell
/// below every blur step. None when the file is not a RAW, holds no preview of at least that size, or
/// the engine could not give it: the caller then measures the render as before.
fn camera_preview(app: &AppHandle, target: &CullTarget, background: bool) -> Option<(u32, u32, Vec<u8>)> {
    let state = app.state::<AppState>();
    let imgid = state.tagged.cached_photo(&target.path, target.version);
    let tag = state.tagged.tag();
    let output = state._frame_output.clone();
    let out = output.path(&format!("cull-camera-{tag}.rgba"));
    let reply = state.tagged.request(
        tag,
        json!({ "cmd": "thumb", "imgid": imgid, "size": ANALYSIS_SIDE, "proof": false, "foreground": false, "prefer_source": false, "camera_preview": true,
                "out": out, "path": target.path, "background": background }),
    );
    let pixels = reply.is_ok().then(|| FrameOutput::read(&out).ok()).flatten();
    output.remove(&out);
    let reply = reply.ok()?;
    let pixels = pixels?;
    let (width, height) = camera_reply_dimensions(&reply, &pixels)?;
    Some((width, height, pixels))
}

/// The RGBA frame of an embedded preview as an RGB image; None for a render, a preview shorter than
/// `ANALYSIS_SIDE` or a frame whose size does not match its reply.
fn camera_reply_dimensions(reply: &serde_json::Value, rgba: &[u8]) -> Option<(u32, u32)> {
    if reply.get("source").and_then(|v| v.as_str()) != Some("embedded")
        || reply["stale"].as_bool() == Some(true)
    {
        return None;
    }
    let dim = |key: &str| reply.get(key).and_then(|v| v.as_u64()).and_then(|v| u32::try_from(v).ok());
    let (width, height) = (dim("width")?, dim("height")?);
    cache::is_analysis_camera_frame(width, height, rgba).then_some((width, height))
}

fn rgb_from_camera_frame(width: u32, height: u32, rgba: &[u8]) -> Option<image::RgbImage> {
    if !cache::is_analysis_camera_frame(width, height, rgba) {
        return None;
    }
    let rgb = rgba.as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[1], p[2]]).collect();
    image::RgbImage::from_raw(width, height, rgb)
}

fn cached_camera(bytes: &[u8]) -> Option<image::RgbImage> {
    let width = u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?);
    let height = u32::from_le_bytes(bytes.get(4..8)?.try_into().ok()?);
    rgb_from_camera_frame(width, height, bytes.get(8..)?)
}

/// the analysis preview of one photo as pixels
pub(crate) fn load_preview(app: &AppHandle, target: &CullTarget) -> Result<image::RgbImage, String> {
    let state = app.state::<AppState>();
    // not mark_active: this is not the user at work, and marking it would make the run hold
    // back its own jobs (and Smart search on a share) for the quiet spell it just ended. The
    // engine ranks `background` work after the user's and yields it to renders; a photo on
    // a network drive is read as before, as the engine refuses background work on a drive it
    // found slow and the user asked for this photo
    let background = !crate::volumes::on_network(Path::new(&target.path));
    let path = Path::new(&target.path);
    let caches = app.state::<cache::Caches>();
    let thumbs = &caches.thumbs;
    let stamp = crate::volumes::answering(path)
        .then(|| cache::analysis_preview_stamp(path, target.version)).flatten();
    let raw = is_raw(&target.path);
    let camera_name = stamp.as_deref().filter(|_| raw).map(cache::analysis_camera_name);
    let render_name = stamp.as_deref().map(cache::analysis_render_name);
    if let Some(image) = camera_name.as_ref().and_then(|name| thumbs.read(name))
        .as_deref().and_then(cached_camera)
    {
        return Ok(image);
    }
    if let Some(image) = render_name.as_ref().and_then(|name| thumbs.read(name))
        .and_then(|bytes| decode_jpeg(&bytes).ok())
        .filter(|image| image.width().max(image.height()) <= ANALYSIS_SIDE)
    {
        return Ok(image);
    }
    if let Some((width, height, rgba)) = raw.then(|| camera_preview(app, target, background)).flatten() {
        if let Some(image) = rgb_from_camera_frame(width, height, &rgba) {
            if let Some((name, frame)) = camera_name.zip(cache::analysis_camera_frame(width, height, &rgba)) {
                let _ = thumbs.store_analysis_preview(&name, &frame);
            }
            return Ok(image);
        }
    }
    let imgid = state.tagged.cached_photo(&target.path, target.version);
    let tag = state.tagged.tag();
    let output = state._frame_output.clone();
    let out = output.path(&format!("cull-{tag}.jpg"));
    let got = state
        .tagged
        .request(tag, json!({ "cmd": "analysis_preview", "imgid": imgid, "subject": "original", "out": out, "path": target.path, "background": background }))
        .and_then(|reply| {
            let jpeg = FrameOutput::read(&out).map_err(|e| e.to_string())?;
            Ok((jpeg, reply["stale"].as_bool() == Some(true)))
        });
    output.remove(&out);
    let (jpeg, stale) = got?;
    let image = decode_jpeg(&jpeg)?;
    if let Some(name) = render_name.filter(|_| !stale) {
        let _ = thumbs.store_analysis_preview(&name, &jpeg);
    }
    Ok(image)
}

fn decode_jpeg(bytes: &[u8]) -> Result<image::RgbImage, String> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes));
    reader.set_format(image::ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    Ok(reader.decode().map_err(|e| e.to_string())?.to_rgb8())
}

/// The capture time as whole seconds on a local clock (only differences matter), from the
/// library's `datetime`, which Adjust Capture Time corrects, or else the engine's
/// `capture_time_raw` (the file's DateTimeOriginal). A file's modified time is deliberately not used: copying or exporting
/// rewrites it, so it would group photos by when they were copied. darktable fills `datetime` with
/// the file's modified time when a file has no EXIF date (`dt_exif_read`), so a `datetime` equal
/// to the modified time (`modified_ms`) is that fallback and is no capture time: every export or
/// copy made in one go would otherwise share one "time". The engine writes that fallback in UTC
/// (a file modified at 21:41:39 local, UTC-8, comes back as `2026:12:01 05:41:39.000`), so both the
/// UTC and the local reading of the modified time are compared.
/// None when the file has no capture time, which the grouping then handles by look alone.
pub(crate) fn parse_capture(raw: &str, datetime: &str, modified_ms: i64) -> Option<i64> {
    let modified = chrono::DateTime::from_timestamp_millis(modified_ms);
    let file_times: [Option<i64>; 2] = [
        modified.map(|t| t.naive_utc().and_utc().timestamp()),
        modified.map(|t| t.with_timezone(&chrono::Local).naive_local().and_utc().timestamp()),
    ];
    let read = |text: &str, fallback_prone: bool| {
        let head = text.get(..19)?;
        let parsed = chrono::NaiveDateTime::parse_from_str(head, "%Y:%m:%d %H:%M:%S")
            .or_else(|_| chrono::NaiveDateTime::parse_from_str(head, "%Y-%m-%dT%H:%M:%S"))
            .or_else(|_| chrono::NaiveDateTime::parse_from_str(head, "%Y-%m-%d %H:%M:%S"))
            .ok()?;
        let seconds = parsed.and_utc().timestamp();
        // a camera whose clock was never set writes zeros: that is no time
        (seconds > 86_400 && !(fallback_prone && file_times.contains(&Some(seconds)))).then_some(seconds)
    };
    read(datetime, true).or_else(|| read(raw, false))
}

/// when a photo's sidecar was last written, None without one: a capture time corrected in Immage is
/// written there, while the photo's own file stays as it was
fn sidecar_ms(target: &CullTarget) -> Option<i64> {
    let modified = std::fs::metadata(crate::cache::sidecar(Path::new(&target.path), target.version)).ok()?.modified().ok()?;
    modified.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

/// the photo's capture time from the engine's `meta`; the photo is already imported for its preview.
/// Err when the engine could not say, which is not the same as a photo without a time (Ok(None))
pub(crate) fn capture_time(app: &AppHandle, target: &CullTarget, modified_ms: i64) -> Result<Option<i64>, String> {
    let state = app.state::<AppState>();
    let imgid = state.tagged.cached_photo(&target.path, target.version);
    let tag = state.tagged.tag();
    let reply = state.tagged.request(tag, json!({ "cmd": "meta", "imgid": imgid, "path": target.path }))?;
    let exif = &reply["image"]["exif"];
    if !exif.is_object() {
        return Err("no metadata in the reply".into());
    }
    Ok(parse_capture(exif["capture_time_raw"].as_str().unwrap_or(""), exif["datetime"].as_str().unwrap_or(""), modified_ms))
}

const ASK_AGAIN: i64 = -1;
/// The capture time to use and the sidecar stamp to cache with it. A failed request keeps the time known
/// before, and a stamp no sidecar has: `gather` then asks again on the next run.
fn time_and_stamp(got: Result<Option<i64>, String>, before: Option<i64>, sidecar: Option<i64>) -> (Option<i64>, Option<i64>) {
    match got {
        Ok(captured) => (captured.or(before), sidecar),
        Err(_) => (before, Some(ASK_AGAIN)),
    }
}

/// One photo's CLIP embedding from its analysis preview, on the engine's serial CPU worker.
fn clip_embedding(app: &AppHandle, preview: &image::RgbImage) -> Result<Vec<f32>, String> {
    let state = app.state::<AppState>();
    crate::clip_infer::image(&state.clip_models, &state.tagged, &state.runtime, preview.as_raw(), preview.width() as usize, preview.height() as usize)
}

/// The engine's subject mask of a decoded preview: one byte per pixel, 255 where the subject is. It runs
/// BiRefNet on the engine's own serial worker (engine/subject.c), seconds a photo on the CPU.
pub(crate) fn mask_from_engine(tagged: &crate::engine::Tagged, runtime: &Path, image: &image::RgbImage) -> Result<Vec<u8>, String> {
    let dir = runtime.join("cull-subject");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let id = uuid::Uuid::new_v4();
    let (input, out) = (dir.join(format!("{id}.rgb")), dir.join(format!("{id}.mask")));
    let work = || -> Result<Vec<u8>, String> {
        std::fs::write(&input, image.as_raw()).map_err(|e| e.to_string())?;
        let reply = tagged.request(tagged.tag(), json!({ "cmd": "subject_mask", "input": input, "width": image.width(), "height": image.height(), "out": out }))?;
        if reply["ok"].as_bool() != Some(true) {
            return Err(reply["error"].as_str().unwrap_or("the subject mask failed").to_string());
        }
        let mask = std::fs::read(&out).map_err(|e| e.to_string())?;
        if mask.len() as u64 != u64::from(image.width()) * u64::from(image.height()) {
            return Err("the subject mask does not fit the photo".to_string());
        }
        Ok(mask)
    };
    let result = work();
    let _ = std::fs::remove_file(&input);
    let _ = std::fs::remove_file(&out);
    result
}

/// What a photo's subject shows: its faces when it has any, the subject mask otherwise. Checks
/// already-stored faces in `faces.sqlite` (including Accelerator-synced NAS faces) and on-demand
/// Accelerator lookup before running local YuNet; a photo whose faces are too small to judge, or a
/// face model that cannot be had (offline), goes on to the mask.
fn subject_reading(app: &AppHandle, path: &Path, image: &image::RgbImage) -> Result<crate::cull_subject::SubjectReading, String> {
    let state = app.state::<AppState>();
    let ai = app.state::<crate::pack_cmds::AiState>();
    match cached_face_reading(&ai, &state.runtime, path, image) {
        Some(Some(seen)) => Ok(seen),
        // already scanned with no usable faces: straight to the mask, without YuNet
        Some(None) => engine_mask(app, image).map(|(_, seen, _)| seen),
        None => subject_mask(app, image).map(|(_, seen, _)| seen),
    }
}

/// The mask `subject_reading` measures and what it showed, with true when it is the photo's faces. Books
/// read the mask itself, to tell how well the subject stands out (books_insight.rs `visibility`).
pub(crate) fn subject_mask(app: &AppHandle, image: &image::RgbImage) -> Result<(Vec<u8>, crate::cull_subject::SubjectReading, bool), String> {
    let state = app.state::<AppState>();
    let ai = app.state::<crate::pack_cmds::AiState>();
    if let Some((mask, seen)) = face_mask(&state.tagged, &state.runtime, &ai.faces, image) {
        return Ok((mask, seen, true));
    }
    engine_mask(app, image)
}

/// The engine's subject mask and what it shows.
fn engine_mask(app: &AppHandle, image: &image::RgbImage) -> Result<(Vec<u8>, crate::cull_subject::SubjectReading, bool), String> {
    let state = app.state::<AppState>();
    let mask = mask_from_engine(&state.tagged, &state.runtime, image)?;
    let seen = crate::cull_subject::measure_subject(image, &mask).ok_or_else(|| "the mask does not fit the photo".to_string())?;
    Ok((mask, seen, false))
}

/// Reuses faces already in `faces.sqlite` or on Immage Accelerator so Auto Cull does not re-run YuNet.
/// Returns `Some(Some(reading))` if faces were measured, `Some(None)` if the photo was already scanned
/// with no usable subject faces (skip local YuNet), or `None` if no cached face result is available.
fn cached_face_reading(
    ai: &crate::pack_cmds::AiState,
    runtime: &Path,
    path: &Path,
    image: &image::RgbImage,
) -> Option<Option<crate::cull_subject::SubjectReading>> {
    let measure = |faces: &[crate::cull_faces::Face]| -> Option<crate::cull_subject::SubjectReading> {
        let mask = crate::cull_faces::face_mask(faces, image.width(), image.height())?;
        crate::cull_subject::measure_subject(image, &mask).filter(|r| r.crispness.is_some())
    };
    if ai.people.exists() {
        if let (Ok(store), Some(path_str)) = (ai.people.store(), path.to_str()) {
            if store.photo_done(path_str).unwrap_or(false) {
                let stored = store.photo_faces(path_str).unwrap_or_default();
                let faces: Vec<crate::cull_faces::Face> = stored
                    .into_iter()
                    .filter(|f| f.state != "rejected")
                    .map(|f| crate::cull_faces::Face {
                        x: f.x,
                        y: f.y,
                        w: f.w,
                        h: f.h,
                        score: f.detector_confidence,
                        lm: [(0.0, 0.0); 5],
                    })
                    .collect();
                return Some(measure(&faces));
            }
        }
    }
    let morf = crate::morf_photo::load(runtime);
    if (morf.covers(path) || morf.covers_local_copy(path))
        && ai.people.started().and_then(|s| s.accelerator()).is_some_and(|a| !a.mismatch)
    {
        if let Ok(server_path) = morf.server_folder(path) {
            if let Ok(Some(photo)) = morf.faces_photo(&server_path) {
                if !photo.deleted {
                    let faces: Vec<crate::cull_faces::Face> = photo
                        .faces
                        .into_iter()
                        .map(|f| crate::cull_faces::Face {
                            x: f.x,
                            y: f.y,
                            w: f.w,
                            h: f.h,
                            score: f.score,
                            lm: [(0.0, 0.0); 5],
                        })
                        .collect();
                    return Some(measure(&faces));
                }
            }
        }
    }
    None
}

/// The faces of a photo measured as its subject; None when it has none that can be judged
/// from the Faces model pack when it is installed, and never downloading it: without the pack there is no
/// face check, and the photo goes on to the subject mask
fn face_mask(tagged: &crate::engine::Tagged, runtime: &Path, faces: &crate::faces_models::Models, image: &image::RgbImage) -> Option<(Vec<u8>, crate::cull_subject::SubjectReading)> {
    let root = faces.package().ok()?;
    face_mask_at(tagged, runtime, &root, image)
}

fn face_mask_at(tagged: &crate::engine::Tagged, runtime: &Path, root: &Path, image: &image::RgbImage) -> Option<(Vec<u8>, crate::cull_subject::SubjectReading)> {
    let faces = crate::cull_faces::detect(tagged, runtime, root, image).ok()?;
    let mask = crate::cull_faces::face_mask(&faces, image.width(), image.height())?;
    let seen = crate::cull_subject::measure_subject(image, &mask).filter(|r| r.crispness.is_some())?;
    Some((mask, seen))
}

#[cfg(test)]
fn face_reading_at(tagged: &crate::engine::Tagged, runtime: &Path, root: &Path, image: &image::RgbImage) -> Option<crate::cull_subject::SubjectReading> {
    face_mask_at(tagged, runtime, root, image).map(|(_, seen)| seen)
}

/// How a run looks at the subject: how far, and the crispness below which a photo is soft
#[derive(Clone, Copy)]
struct SubjectPlan {
    focus: SubjectFocus,
    limit: f64,
}

impl SubjectPlan {
    /// whether this photo's subject is still to be looked at: the run asks, and the reading does not
    /// have it yet (a stored reading keeps it, whichever run made it)
    fn wants(self, reading: &crate::cull_measure::FrameReading) -> bool {
        reading.subject_share.is_none()
            && match self.focus {
                SubjectFocus::Off => false,
                SubjectFocus::Rescue => reading.crispness < self.limit,
                SubjectFocus::All => true,
            }
    }
}

/// What one photo gave: its measurements, capture time and, when the run asked for CLIP, its embedding.
struct Gathered {
    features: Features,
    captured: Option<i64>,
    embedding: Option<Vec<f32>>,
}

/// Whether darktable's own test calls this copy unedited: its sidecar is missing, or the hash of
/// its history is the one of the basic history (`dt_image_altered`, history.c
/// `dt_history_hash_get_status`), and no `.dtdata` sits beside it. Only a plain JPEG or PNG
/// qualifies: a RAW's edited preview also has the scene-referred defaults darktable applies on
/// import, which the cull's `original` preview (history end 0) does not, so its vector is a
/// different picture's. Anything unreadable is edited.
fn copy_is_unedited(path: &Path, version: i64) -> bool {
    let plain = path.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "jpe" | "png"));
    if !plain {
        return false;
    }
    let sidecar = crate::cache::sidecar(path, version);
    if sidecar.with_extension("dtdata").exists() {
        return false;
    }
    match std::fs::File::open(&sidecar) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(file) => {
            // the hashes are attributes of the first element, near the top
            use std::io::Read;
            let mut head = Vec::new();
            file.take(16 * 1024).read_to_end(&mut head).is_ok() && xmp_history_is_basic(&String::from_utf8_lossy(&head))
        }
    }
}

/// `darktable:history_current_hash` equal to `darktable:history_basic_hash`, both present.
fn xmp_history_is_basic(xmp: &str) -> bool {
    let attribute = |name: &str| {
        let at = xmp.find(&format!("{name}=\""))? + name.len() + 2;
        let end = xmp[at..].find('"')?;
        Some(&xmp[at..at + end])
    };
    match (attribute("darktable:history_current_hash"), attribute("darktable:history_basic_hash")) {
        (Some(current), Some(basic)) => !current.is_empty() && current == basic,
        _ => false,
    }
}

/// The photo's CLIP embedding when Smart search already computed it and it still describes the
/// file (catalog_index.rs `reusable_embedding` has the rules: the file's stamp, the pinned model,
/// the original analysis for any copy, an edited one only for a copy with no sidecar). The
/// fingerprints are read the way Smart search reads them (`cache::listed_metadata_fingerprints`).
fn search_embedding(cache: &crate::catalog_index::CatalogIndex, target: &CullTarget) -> Option<Vec<f32>> {
    let path = Path::new(&target.path);
    let (original, edited) = crate::cache::listed_metadata_fingerprints(&Mutex::new(crate::cache::Listed::default()), path, target.version)?;
    let copy_key = if target.version == 0 { String::new() } else { format!("version:{}", target.version) };
    let unedited = copy_is_unedited(path, target.version);
    cache.reusable_embedding(&target.path, &copy_key, &original, &edited, unedited).ok().flatten()
}

/// Hands a vector the cull computed to Smart search, so the photo is not embedded twice. Only an
/// unedited plain JPEG or PNG qualifies: Smart search stores the picture with its edits (the
/// `edited` subject, nothing reads `original` ones), and for such a copy that is the same picture
/// the cull embedded. A RAW, an edited copy or a photo Smart search does not know yet is left to
/// Smart search's own pass. Called only when no reusable vector was found, so nothing current is
/// replaced; a failure only costs Smart search the work it would have done anyway.
fn share_embedding(cache: &crate::catalog_index::CatalogIndex, target: &CullTarget, values: &[f32]) {
    let path = Path::new(&target.path);
    if !copy_is_unedited(path, target.version) {
        return;
    }
    let Some((_, edited)) = crate::cache::listed_metadata_fingerprints(&Mutex::new(crate::cache::Listed::default()), path, target.version) else { return };
    let copy_key = if target.version == 0 { String::new() } else { format!("version:{}", target.version) };
    let Ok(Some(variant)) = cache.variant(&target.path, &copy_key) else { return };
    if variant.edited_fingerprint != edited {
        return;
    }
    let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    let _ = cache.put_analysis(variant.id, "edited", &edited, crate::local_search::ANALYSIS_VERSION, crate::local_search::MODEL_VERSION, &bytes);
}

/// Measures a photo, or reads its cached measurements; the preview is decoded once and only
/// when something is missing (the measurements, or an embedding a CLIP run needs and neither
/// Smart search's cache nor the cull's own has). `stop` is checked before each long step.
#[allow(clippy::too_many_arguments)]
fn gather(app: &AppHandle, store: Option<&Store>, target: &CullTarget, size: i64, modified_ms: i64, want_clip: bool, subject: SubjectPlan, embed_failed: &AtomicUsize, subject_failed: &AtomicUsize, stop: &dyn Fn() -> bool) -> Result<Gathered, String> {
    let mut sidecar = sidecar_ms(target);
    let hit = store.and_then(|s| s.cached(target, size, modified_ms)).and_then(|cached| {
        let same_sidecar = cached.sidecar_ms == sidecar;
        cached.into_features().map(|(features, captured)| (features, captured, same_sidecar))
    });
    let mut embedding = if want_clip {
        let state = app.state::<AppState>();
        state.catalog_index.as_deref().and_then(|cache| search_embedding(cache, target)).or_else(|| store.and_then(|s| s.embedding(target, size, modified_ms)))
    } else {
        None
    };
    let mut preview = None;
    let (mut features, captured) = match hit {
        Some((features, captured, true)) => (features, captured),
        // the photo is the one measured, but its capture time may have been corrected since
        Some((features, captured, false)) => {
            let (captured, stamp) = time_and_stamp(capture_time(app, target, modified_ms), captured, sidecar);
            sidecar = stamp;
            if let Some(store) = store {
                let _ = store.cache_put(target, size, modified_ms, &Cached::of(&features, captured, sidecar));
            }
            (features, captured)
        }
        None => {
            if stop() {
                return Err("cancelled".into());
            }
            let image = load_preview(app, target)?;
            let features = features_of(&image);
            let (captured, stamp) = time_and_stamp(capture_time(app, target, modified_ms), None, sidecar);
            sidecar = stamp;
            // a cache that cannot be written only costs the next run its speed
            if let Some(store) = store {
                let _ = store.cache_put(target, size, modified_ms, &Cached::of(&features, captured, sidecar));
            }
            preview = Some(image);
            (features, captured)
        }
    };
    if subject.wants(&features.reading) {
        if stop() {
            return Err("cancelled".into());
        }
        let image = match preview.take() {
            Some(image) => Ok(image),
            None => load_preview(app, target),
        };
        match image {
            Ok(image) => {
                match subject_reading(app, Path::new(&target.path), &image) {
                    Ok(seen) => {
                        crate::cull_subject::apply(&mut features.reading, &seen);
                        if let Some(store) = store {
                            let _ = store.cache_put(target, size, modified_ms, &Cached::of(&features, captured, sidecar));
                        }
                    }
                    // the photo is then judged on its whole frame, as with the check off
                    Err(_) => {
                        subject_failed.fetch_add(1, Ordering::SeqCst);
                    }
                }
                preview = Some(image);
            }
            Err(_) => {
                subject_failed.fetch_add(1, Ordering::SeqCst);
            }
        }
    }
    if want_clip && embedding.is_none() {
        if stop() {
            return Err("cancelled".into());
        }
        let image = match preview {
            Some(image) => Ok(image),
            None => load_preview(app, target),
        };
        match image.and_then(|image| clip_embedding(app, &image)) {
            Ok(values) => {
                if let Some(store) = store {
                    let _ = store.embedding_put(target, size, modified_ms, &values);
                }
                if let Some(cache) = app.state::<AppState>().catalog_index.as_deref() {
                    share_embedding(cache, target, &values);
                }
                embedding = Some(values);
            }
            // the photo is then grouped by its layout like the second tier's
            Err(_) => {
                embed_failed.fetch_add(1, Ordering::SeqCst);
            }
        }
    }
    Ok(Gathered { features, captured, embedding })
}

struct Measured {
    item: CullScopeItem,
    size: i64,
    modified_ms: i64,
    got: Gathered,
}

/// Analyses every item as a job on the shared analysis queue, results in the scope's order
/// (cull_queue.rs). Ends with "cancelled" when `cancel` is set.
#[allow(clippy::too_many_arguments)]
fn analyse_all(app: &AppHandle, job: u64, items: &[CullScopeItem], want_clip: bool, subject: SubjectPlan, embed_failed: &Arc<AtomicUsize>, subject_failed: &Arc<AtomicUsize>, cancel: &Arc<AtomicBool>) -> Result<(Vec<Measured>, Vec<CullFailure>), String> {
    let state = app.state::<AppState>();
    let queue = state.analysis_queue.clone();
    let path = store_path(&state);
    let list: Arc<Vec<CullScopeItem>> = Arc::new(items.to_vec());
    let work = {
        let (app, list, embed_failed, subject_failed, cancel) = (app.clone(), list.clone(), embed_failed.clone(), subject_failed.clone(), cancel.clone());
        Arc::new(move |index: usize, queued: &crate::analysis_queue::Job| -> Result<Measured, String> {
            let stop = || cancel.load(Ordering::SeqCst) || queued.cancelled();
            if stop() {
                return Err("cancelled".into());
            }
            let tagged = app.state::<AppState>().tagged.clone();
            cull_queue::give_way(|| tagged.quiet_for(), stop, YIELD_GRACE, YIELD_MAX, std::time::Duration::from_millis(25), std::thread::sleep);
            let item = &list[index];
            let target = CullTarget { path: item.path.clone(), version: item.version };
            let (size, modified_ms) = cull_apply::file_identity(Path::new(&item.path)).ok_or("the file is missing or unreadable")?;
            let store = Store::open(&path).ok();
            let got = gather(&app, store.as_ref(), &target, size, modified_ms, want_clip, subject, &embed_failed, &subject_failed, &stop)?;
            Ok(Measured { item: item.clone(), size, modified_ms, got })
        })
    };
    let outcomes = cull_queue::run(&queue, items.len(), cancel, cull_queue::Timing::default(), work, &mut |event| match event {
        cull_queue::Event::Done { index, done, total, .. } => progress(app, job, "analyzing", done, total, &items[index].path),
        cull_queue::Event::Waiting { done, total } => progress(app, job, "waiting", done, total, ""),
    })
    .map_err(|ended| match ended {
        cull_queue::Ended::Cancelled => "cancelled".to_string(),
        cull_queue::Ended::Reset => "cull.error.analysisReset".to_string(),
        cull_queue::Ended::Unavailable => "cull.error.queueUnavailable".to_string(),
    })?;
    let (mut measured, mut failed) = (Vec::new(), Vec::new());
    for (item, outcome) in items.iter().zip(outcomes) {
        match outcome {
            Ok(m) => measured.push(m),
            Err(error) => failed.push(CullFailure { path: item.path.clone(), error }),
        }
    }
    Ok((measured, failed))
}

/// Plans a cull over `scope`: measures each photo, groups look-alikes,
/// decides keepers, rejects and highlights, and records it as a session
/// without changing any photo. `job` is the page's number for it, for
/// `cull_cancel` and the `cull-run-progress` events. A cancelled plan stores
/// nothing and fails with "cancelled".
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_plan(app: AppHandle, job: u64, scope: CullScope, settings: CullSettings, learn_from_reviews: bool) -> Result<CullPlan, String> {
    if scope.items.is_empty() {
        return Err("no photos to cull".into());
    }
    // a new run's own analysis needs the engine; the earlier session's pre-import steps aside
    crate::cull_prepare::cancel();
    let cancel = Arc::new(AtomicBool::new(false));
    jobs().lock().unwrap().insert(job, cancel.clone());
    let _entry = JobEntry(job);
    tauri::async_runtime::spawn_blocking(move || {
        let total = scope.items.len();
        progress(&app, job, "analyzing", 0, total, "");
        // the CLIP tier needs the pack; without it the run goes on as the second tier and says so
        let wants_clip = settings.group_look_alikes && settings.similarity_mode == SimilarityMode::Clip;
        let clip_ready = wants_clip && app.state::<AppState>().clip_models.installed();
        let embed_failed = Arc::new(AtomicUsize::new(0));
        // blur detection is the only thing the subject changes
        let subject = SubjectPlan { focus: settings.focus(), limit: settings.blur_limit() };
        let subject_failed = Arc::new(AtomicUsize::new(0));
        let (measured, failed) = analyse_all(&app, job, &scope.items, clip_ready, subject, &embed_failed, &subject_failed, &cancel)?;
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let missed = subject_failed.load(Ordering::SeqCst);
        if missed > 0 {
            eprintln!("[cull] the subject check failed for {missed} photos; they were judged on the whole frame");
        }
        progress(&app, job, "grouping", total, total, "");
        let inputs: Vec<cull_plan::Input> = measured
            .iter()
            .map(|m| cull_plan::Input {
                path: m.item.path.clone(),
                starred: m.item.starred,
                reading: m.got.features.reading.clone(),
                layout: m.got.features.layout.clone(),
                histogram: m.got.features.histogram.clone(),
                captured: m.got.captured,
                embedding: m.got.embedding.clone(),
            })
            .collect();
        let (used, effective) = grouping_used(&settings, clip_ready, inputs.iter().filter(|i| i.embedding.is_some()).count(), embed_failed.load(Ordering::SeqCst));
        let grouping = settings.group_look_alikes.then(|| CullGrouping {
            requested: settings.similarity_mode,
            used,
            untimed: if used == SimilarityMode::Hash { 0 } else { inputs.iter().filter(|i| i.captured.is_none()).count() as u32 },
        });
        // what the user's reviews taught: the frames are ranked with it when it beat the planner on sets it had not seen
        let path = store_path(&app.state::<AppState>());
        let (standing, model) = if learn_from_reviews && learn_on(&state_runtime(&app)) {
            match Store::open(&path).and_then(|store| store.learning_examples()) {
                Ok(examples) => crate::cull_learn::fit(&examples),
                Err(error) => {
                    eprintln!("[cull] could not load review examples: {error}");
                    Default::default()
                }
            }
        } else {
            Default::default()
        };
        let ranks: Vec<f64> = model.as_ref().map(|m| inputs.iter().map(|i| m.rank(i.reading.ranked(effective.focus()), &crate::cull_learn::features(&i.reading))).collect()).unwrap_or_default();
        let mut planned = cull_plan::plan_ranked(&inputs, &effective, &[], &ranks);
        // closed eyes are their own check, made only on the photos the plan keeps
        if effective.reject_closed_eyes {
            let eyes = closed_eyes(&app, job, &measured, &planned, &cancel, if effective.eyes_down { crate::cull_eyes::Sensitivity::LookingDown } else { crate::cull_eyes::Sensitivity::Obvious });
            if eyes.iter().any(|e| e.is_some()) {
                planned = cull_plan::plan_ranked(&inputs, &effective, &eyes, &ranks);
            }
        }
        if standing.active {
            note_learned(&mut planned, standing.sets);
        }
        let items: Vec<Item> = planned
            .into_iter()
            .zip(measured)
            .map(|(planned, m)| Item {
                target: CullTarget { path: m.item.path.clone(), version: m.item.version },
                backing: m.item.backing,
                size: m.size,
                modified_ms: m.modified_ms,
                captured: planned.captured,
                planned,
            })
            .collect();
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let state = app.state::<AppState>();
        let mut store = Store::open(&store_path(&state))?;
        let (session, _) = store.create_session_with(&scope.label, &scope.key, &settings, items, failed, grouping)?;
        // the review comes next: bring in the photos Apply will write while the user looks
        if let Ok(targets) = cull_apply::prepare_targets(&store, session.id, applies_to_sets(&state.runtime)) {
            crate::cull_prepare::start(&app, session.id, targets);
        }
        plan_of(&store, session.id)?.ok_or_else(|| "no such cull session".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What the eye check found for each measured photo (`EyeFinding`: open, closed, or why it found nothing; None when it was
/// not asked). It is asked first for the photos `planned` keeps, one at a time. Then, for each set whose every keeper has
/// closed eyes, for that set's rejected duplicates, best first, until one has open eyes (at most `SET_LOOKS` of them):
/// that one takes the set over in the plan. When either model is missing the kept photos say so (`Unchecked`) and the run
/// goes on without the check.
fn closed_eyes(app: &AppHandle, job: u64, measured: &[Measured], planned: &[cull_plan::Planned], cancel: &AtomicBool, how: crate::cull_eyes::Sensitivity) -> Vec<Option<cull_plan::EyeFinding>> {
    use cull_plan::EyeFinding;
    const SET_LOOKS: usize = 12;
    let state = app.state::<AppState>();
    let ai = app.state::<crate::pack_cmds::AiState>();
    let keep: Vec<usize> = (0..planned.len()).filter(|&i| planned[i].proposed == cull_plan::CullStatus::Keep && !measured[i].item.starred).collect();
    let mut eyes: Vec<Option<EyeFinding>> = vec![None; planned.len()];
    let (Ok(faces_root), Some(eyes_root)) = (ai.faces.package(), ai.faces.eyes()) else {
        eprintln!("[cull] closed eyes were not checked: the Faces model or the eye model is not installed");
        for &i in &keep {
            eyes[i] = Some(EyeFinding::Unchecked);
        }
        return eyes;
    };
    let ask = |i: usize| -> Option<EyeFinding> {
        use crate::cull_eyes::Outcome;
        let path = &measured[i].item.path;
        let outcome = crate::faces_cmds::load_picture(&state.tagged, &state._frame_output, path, 2048, true)
            .and_then(|img| crate::cull_eyes::main_face_outcome(&state.tagged, &state.runtime, &faces_root, &eyes_root, &img, how));
        let outcome = match outcome {
            Ok(outcome) => outcome,
            Err(error) => {
                eprintln!("[cull] could not check eyes: {error}");
                return Some(EyeFinding::Unchecked);
            }
        };
        Some(match outcome {
            Outcome::NoFace => EyeFinding::NoFace,
            Outcome::Small(px) => EyeFinding::Small(px),
            Outcome::Turned(fr) => EyeFinding::Turned(fr),
            Outcome::Tilted => EyeFinding::Tilted,
            Outcome::Unreadable => EyeFinding::Unreadable,
            Outcome::Read(r) if r.closed => EyeFinding::Closed(r.worse),
            Outcome::Read(r) => EyeFinding::Open(r.worse),
        })
    };
    for (n, &i) in keep.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return eyes;
        }
        progress(app, job, "eyes", n, keep.len(), &measured[i].item.path);
        eyes[i] = ask(i);
    }
    let groups: std::collections::BTreeSet<u32> = planned.iter().filter_map(|p| p.group).collect();
    for g in groups {
        let members: Vec<usize> = (0..planned.len()).filter(|&i| planned[i].group == Some(g)).collect();
        let kept: Vec<usize> = members.iter().copied().filter(|&i| planned[i].proposed == cull_plan::CullStatus::Keep).collect();
        if kept.is_empty() || !kept.iter().all(|&i| matches!(eyes[i], Some(EyeFinding::Closed(_)))) {
            continue;
        }
        let mut dups: Vec<usize> = members.into_iter().filter(|&i| planned[i].proposed == cull_plan::CullStatus::Reject && planned[i].reason == cull_plan::CullReason::DuplicateOf).collect();
        dups.sort_by(|&a, &b| {
            let score = |i: usize| planned[i].set_score.unwrap_or(planned[i].merit);
            score(b).partial_cmp(&score(a)).unwrap_or(std::cmp::Ordering::Equal)
        });
        for &i in dups.iter().take(SET_LOOKS) {
            if cancel.load(Ordering::SeqCst) {
                return eyes;
            }
            progress(app, job, "eyes", keep.len(), keep.len(), &measured[i].item.path);
            eyes[i] = ask(i);
            if matches!(eyes[i], Some(EyeFinding::Open(_))) {
                break;
            }
        }
    }
    eyes
}

/// The tier a run really used, and the settings to plan with: Clip needs the pack and at least
/// one embedding, else the run is the second tier (Layout). The session keeps what was asked for
/// beside what ran, so the review can say so.
fn grouping_used(settings: &CullSettings, clip_ready: bool, embedded: usize, failed: usize) -> (SimilarityMode, CullSettings) {
    let used = match settings.similarity_mode {
        SimilarityMode::Clip if !clip_ready || (embedded == 0 && failed > 0) => SimilarityMode::Layout,
        mode => mode,
    };
    (used, CullSettings { similarity_mode: used, ..settings.clone() })
}

/// Stops a running `cull_plan`: the photo being measured finishes, nothing
/// is recorded.
#[tauri::command]
#[specta::specta]
pub(crate) fn cull_cancel(job: u64) {
    if let Some(flag) = jobs().lock().unwrap().get(&job) {
        flag.store(true, Ordering::SeqCst);
    }
}

/// How many of `items` a Very accurate run would still have to embed itself: the ones neither
/// Smart search's cache nor the cull's own holds a current vector for. The setup dialog turns it
/// into the time it quotes.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_clip_missing(app: AppHandle, items: Vec<CullScopeItem>) -> Result<u32, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let store = Store::open(&store_path(&state)).ok();
        Ok(items
            .iter()
            .filter(|item| {
                let target = CullTarget { path: item.path.clone(), version: item.version };
                // file_identity asks the drive first; the lookups below read the file and its sidecar
                let Some((size, modified)) = cull_apply::file_identity(Path::new(&item.path)) else { return true };
                let from_search = state.catalog_index.as_deref().is_some_and(|cache| search_embedding(cache, &target).is_some());
                !from_search && !store.as_ref().is_some_and(|s| s.embedding(&target, size, modified).is_some())
            })
            .count() as u32)
    })
    .await
}

/// Past sessions, newest first, without their decisions.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_sessions(state: State<'_, AppState>) -> Result<Vec<CullSession>, String> {
    let path = store_path(&state);
    blocking(move || Store::open(&path)?.sessions()).await
}

/// The culls not applied yet, newest first, with the folder each is opened in.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_unfinished(state: State<'_, AppState>) -> Result<Vec<CullUnfinished>, String> {
    let path = store_path(&state);
    blocking(move || Store::open(&path)?.unfinished()).await
}

/// One session with its decisions, to review it again.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_session(app: AppHandle, session_id: i64) -> Result<Option<CullPlan>, String> {
    let path = store_path(&app.state::<AppState>());
    blocking(move || {
        let store = Store::open(&path)?;
        Ok(match store.session(session_id)? {
            Some(session) => {
                // reviewing or undoing it is likely next: import its photos in the background
                if let Ok(targets) = cull_apply::prepare_targets(&store, session_id, applies_to_sets(&app.state::<AppState>().runtime)) {
                    crate::cull_prepare::start(&app, session_id, targets);
                }
                let _ = session;
                plan_of(&store, session_id)?
            }
            None => None,
        })
    })
    .await
}

/// Forgets a session. An applied one is refused (its records are the Undo): undo it first.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_delete_session(state: State<'_, AppState>, session_id: i64) -> Result<bool, String> {
    crate::cull_prepare::cancel();
    let path = store_path(&state);
    blocking(move || Store::open(&path)?.delete_session(session_id)).await
}

/// Whether the user's reviews are logged and learned from (Preferences > General > Auto Cull; experimental, so off unless turned on)
pub(crate) fn learn_on(runtime: &Path) -> bool {
    matches!(crate::settings::read_key(runtime, "immage.cullLearn").as_deref(), Some("1" | "true"))
}

/// Whether the last Apply tagged or colored the look-alike sets (the page's remembered choices), so the next one likely will
fn applies_to_sets(runtime: &Path) -> bool {
    let saved = crate::settings::read_key(runtime, "immage.autoCullSettings").and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
    saved.is_some_and(|v| v["tagSets"] == true || v["colorSets"] == true)
}

fn state_runtime(app: &AppHandle) -> PathBuf {
    app.state::<AppState>().runtime.clone()
}

/// Says on every frame of a set that the ranking used what the user's reviews taught, so the Why list is true.
fn note_learned(planned: &mut [cull_plan::Planned], sets: u32) {
    for p in planned.iter_mut().filter(|p| p.learned_ranked) {
        p.factors.push(cull_plan::CullFactor {
            id: "learned".into(),
            label: "Your reviews".into(),
            detail: format!("Ranked with what your {sets} reviewed sets taught Auto Cull, not by technical merit alone"),
            impact: "context".into(),
            variant: String::new(),
            args: [("numSets".to_string(), sets.to_string())].into(),
        });
    }
}

/// What Auto Cull has learned from the user's reviews: how many sets, and whether the model is in use.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_learning(state: State<'_, AppState>) -> Result<crate::cull_learn::Standing, String> {
    let path = store_path(&state);
    blocking(move || Ok(crate::cull_learn::fit(&Store::open(&path)?.learning_examples()?).0)).await
}

/// Forgets what was learned from the user's reviews. Returns how many reviewed sets were forgotten.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_learning_clear(state: State<'_, AppState>) -> Result<u32, String> {
    let path = store_path(&state);
    blocking(move || Store::open(&path)?.forget_learning()).await
}

/// Forgets every photo's cached measurements, so the next cull measures
/// them again.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_cache_clear(state: State<'_, AppState>) -> Result<(), String> {
    let path = store_path(&state);
    blocking(move || Store::open(&path)?.cache_clear().map(|_| ())).await
}

/// The user's call on one photo: Keep or Reject, and with `makeBest` the
/// mark of its set's best frame. It is a review edit (`cull_edit`), so it has a
/// history entry and can be undone. In a session already applied the library
/// follows at once (the photo goes back as it was, then is flagged again for
/// a reject); in a planned one only the plan changes.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_override(app: AppHandle, decision_id: i64, status: CullStatus, make_best: Option<bool>) -> Result<CullOverrideResult, String> {
    blocking(move || {
        let path = store_path(&app.state::<AppState>());
        let mut store = Store::open(&path)?;
        let before = store.decision(decision_id)?.ok_or("no such decision")?;
        let edit = if make_best.unwrap_or(false) { CullEdit::MakeBest { decision_id } } else { CullEdit::SetStatus { decision_ids: vec![decision_id], status } };
        let result = run_edit(&app, &mut store, before.session_id, |s| s.edit(before.session_id, &edit))?;
        let decision = store.decision(decision_id)?.ok_or("no such decision")?;
        Ok(CullOverrideResult { decision, changes: result.changes })
    })
    .await
}

/// Runs a review change and, when the session was already applied, brings the library along: every
/// decision whose status flipped goes back as it was and, for a reject, is flagged again. A photo the
/// library cannot follow is a note on the result (the review change is already recorded, and the
/// page must see it); the others still follow.
fn run_edit(app: &AppHandle, store: &mut Store, session_id: i64, change: impl FnOnce(&mut Store) -> Result<CullEditResult, String>) -> Result<CullEditResult, String> {
    cull_apply::edit_session(store, session_id, &EngineLibrary::single(app.clone()), change)
}

/// One review edit of a cull: keep or reject, make best, move, merge, split, review, limits.
/// An edit that changes nothing returns an empty result and records no history.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_edit(app: AppHandle, session_id: i64, edit: CullEdit, learn_from_reviews: bool) -> Result<CullEditResult, String> {
    blocking(move || {
        let path = store_path(&app.state::<AppState>());
        let generation = if learn_from_reviews && matches!(edit, CullEdit::Review { reviewed: true, .. }) && learn_on(&state_runtime(&app)) {
            match crate::cull_learn_log::generation(&path) {
                Ok(generation) => Some(generation),
                Err(error) => {
                    eprintln!("[cull] could not read learning generation: {error}");
                    None
                }
            }
        } else {
            None
        };
        let mut store = Store::open(&path)?;
        run_edit(&app, &mut store, session_id, |s| s.edit_learning(session_id, &edit, generation))
    })
    .await
}

/// Takes the newest review edit back; with nothing to undo, an empty result.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_edit_undo(app: AppHandle, session_id: i64) -> Result<CullEditResult, String> {
    blocking(move || {
        let mut store = Store::open(&store_path(&app.state::<AppState>()))?;
        run_edit(&app, &mut store, session_id, |s| s.undo_edit(session_id))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_edit_redo(app: AppHandle, session_id: i64) -> Result<CullEditResult, String> {
    blocking(move || {
        let mut store = Store::open(&store_path(&app.state::<AppState>()))?;
        run_edit(&app, &mut store, session_id, |s| s.redo_edit(session_id))
    })
    .await
}

/// A click in the History list: undo or redo to `cursor` entries in force.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_edit_jump(app: AppHandle, session_id: i64, cursor: u32) -> Result<CullEditResult, String> {
    blocking(move || {
        let mut store = Store::open(&store_path(&app.state::<AppState>()))?;
        run_edit(&app, &mut store, session_id, |s| s.jump_edit(session_id, cursor))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_history(state: State<'_, AppState>, session_id: i64) -> Result<CullHistory, String> {
    let path = store_path(&state);
    blocking(move || Store::open(&path)?.history(session_id)).await
}

/// After a re-run: brings the user's edits of the earlier session over to the new one where the
/// same photos still belong together. One history entry, so one Undo removes all of it.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_carry_edits(app: AppHandle, from_session: i64, to_session: i64) -> Result<CarryReport, String> {
    blocking(move || Store::open(&store_path(&app.state::<AppState>()))?.carry_edits(from_session, to_session)).await
}

/// Reports an apply or undo to the page as `cull-apply-progress`:
/// `{ session, kind: "apply" | "undo", stage: "prepare" | "write", done, total }`.
/// It speaks at most every 100 ms, but always at a stage's first and last photo
/// and when the stage changes, so the page never shows a stale count at a boundary.
fn apply_reporter(app: AppHandle, session: i64, kind: &'static str) -> impl Fn(cull_apply::Stage, usize, usize) {
    let last = Mutex::new((std::time::Instant::now() - std::time::Duration::from_secs(1), None::<cull_apply::Stage>));
    move |stage, done, total| {
        let mut at = last.lock().unwrap();
        if at.1 != Some(stage) || done == 0 || done >= total || at.0.elapsed() >= std::time::Duration::from_millis(100) {
            *at = (std::time::Instant::now(), Some(stage));
            let name = if stage == cull_apply::Stage::Prepare { "prepare" } else { "write" };
            let _ = app.emit("cull-apply-progress", json!({ "session": session, "kind": kind, "stage": name, "done": done, "total": total }));
        }
    }
}

/// Writes a planned session to the library: rejects are flagged in place
/// (no file is moved or deleted) and, if asked, highlights get a rating and
/// a color label. Photos whose file changed since the analysis are skipped
/// and listed. A session applies once; `cull_undo` reverses it. The page hears
/// `cull-apply-progress` while it runs.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_apply(app: AppHandle, session_id: i64, options: Option<CullApplyOptions>) -> Result<CullApplyResult, String> {
    // Apply imports what is still missing itself, ahead of any background pass
    crate::cull_prepare::cancel();
    blocking(move || {
        let store = Store::open(&store_path(&app.state::<AppState>()))?;
        let report = apply_reporter(app.clone(), session_id, "apply");
        cull_apply::apply_session_with(&store, session_id, &options.unwrap_or_default(), &EngineLibrary::batch(app), &report)
    })
    .await
}

/// Puts every photo an applied session changed back as it was. A photo that
/// has been changed since the cull is left alone and listed. Reports as
/// `cull_apply` does.
#[tauri::command]
#[specta::specta]
pub(crate) async fn cull_undo(app: AppHandle, session_id: i64) -> Result<CullApplyResult, String> {
    crate::cull_prepare::cancel();
    blocking(move || {
        let store = Store::open(&store_path(&app.state::<AppState>()))?;
        let report = apply_reporter(app.clone(), session_id, "undo");
        cull_apply::undo_session_with(&store, session_id, &EngineLibrary::batch(app), &report)
    })
    .await
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

/// darktable's library, through the same `meta` and `meta_set` the page's own
/// rating, reject and label controls use, so changes reach the sidecars and
/// the search metadata. Called on a blocking thread.
///
/// A batch (apply, undo) reads with the engine's tagged `meta` (no search-index
/// write per read), and brings the search index up to date once at its end; a
/// single write (an override) does that at once. Measured on 40 photos the
/// engine had not seen: 470 ms each when every photo was imported, read,
/// written and refreshed in turn, 160 ms each when all were imported first.
struct EngineLibrary {
    app: AppHandle,
    /// the ids written in a batch, refreshed by `finish`; None writes refresh at once
    pending: Option<Mutex<Vec<i64>>>,
}

impl EngineLibrary {
    fn single(app: AppHandle) -> Self {
        Self { app, pending: None }
    }

    fn batch(app: AppHandle) -> Self {
        Self { app, pending: Some(Mutex::new(Vec::new())) }
    }
}

impl Library for EngineLibrary {
    fn prepare(&self, targets: &[CullTarget], progress: &dyn Fn(usize, usize)) {
        // what a pre-import (cull_prepare) already did is not counted: with
        // every photo known there is no stage to show, and the writes begin
        let engine = crate::cull_prepare::AppEngine { app: self.app.clone() };
        let mut seen = std::collections::HashSet::new();
        let list: Vec<&CullTarget> = targets.iter().filter(|t| seen.insert((t.path.as_str(), t.version))).collect();
        let owed: Vec<&CullTarget> = list.into_iter().filter(|t| !crate::cull_prepare::Engine::known(&engine, t)).collect();
        if owed.is_empty() {
            return;
        }
        progress(0, owed.len());
        for (n, target) in owed.iter().enumerate() {
            // a photo that cannot be imported fails its own read, with its name
            let _ = crate::cull_prepare::Engine::import(&engine, target, false);
            progress(n + 1, owed.len());
        }
    }

    fn finish(&self, _written: &[CullTarget]) {
        let Some(pending) = &self.pending else { return };
        let mut ids = std::mem::take(&mut *pending.lock().unwrap());
        // a photo given marks and a keyword is in the list twice
        let mut seen = std::collections::HashSet::new();
        ids.retain(|id| seen.insert(*id));
        let state = self.app.state::<AppState>();
        for imgid in ids {
            tauri::async_runtime::block_on(crate::library_cmds::refresh_search_metadata(&state, imgid));
        }
    }

    fn read(&self, target: &CullTarget) -> Result<CullLibraryState, String> {
        Ok(self.read_with_keywords(target)?.0)
    }

    fn read_with_keywords(&self, target: &CullTarget) -> Result<(CullLibraryState, Vec<String>), String> {
        let state = self.app.state::<AppState>();
        let imgid = state.tagged.cached_photo(&target.path, target.version);
        // not `tagged.request`: that goes to the engine's thumbnail pool, where the photo waits behind
        // every queued thumbnail and Smart search read (about 300 ms each on a freshly imported folder);
        // the main loop answers at once, as it does the write below
        let reply = state.request("meta", json!({ "cmd": "meta", "imgid": imgid }))?;
        let image = reply.get("image").ok_or("meta: unexpected reply")?;
        let marks = CullLibraryState {
            rating: image.get("rating").and_then(|v| v.as_u64()).unwrap_or(0).min(5) as u8,
            rejected: image.get("rejected").and_then(|v| v.as_bool()).unwrap_or(false),
            labels: image.get("labels").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        };
        let keywords = image.get("keywords").and_then(|v| v.as_array());
        Ok((marks, keywords.map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default()))
    }

    fn write(&self, target: &CullTarget, wanted: &CullLibraryState) -> Result<(), String> {
        let state = self.app.state::<AppState>();
        let imgid = state.tagged.cached_photo(&target.path, target.version);
        let mut fields = Map::new();
        if wanted.rejected {
            fields.insert("rejected".into(), json!(true));
        } else {
            // a rating also clears the reject flag
            fields.insert("rating".into(), json!(wanted.rating));
            fields.insert("rejected".into(), json!(false));
        }
        fields.insert("labels".into(), json!(wanted.labels));
        let patch = crate::mirror_notes::meta_fields(&fields);
        let mut req = json!({ "cmd": "meta_set", "imgid": imgid });
        for (k, v) in fields {
            req[k] = v;
        }
        state.request("meta_set", req)?;
        crate::mirror_notes::fields(&state, state.tagged.known_photo(imgid), patch);
        match &self.pending {
            Some(pending) => pending.lock().unwrap().push(imgid),
            None => tauri::async_runtime::block_on(crate::library_cmds::refresh_search_metadata(&state, imgid)),
        }
        Ok(())
    }

    fn set_keywords(&self, target: &CullTarget, add: &[String], remove: &[String]) -> Result<Vec<String>, String> {
        let state = self.app.state::<AppState>();
        let imgid = state.tagged.cached_photo(&target.path, target.version);
        let req = json!({ "cmd": "keywords_set", "imgid": imgid, "add": add, "remove": remove });
        let reply = state.request("keywords_set", req)?;
        let keywords: Vec<String> = reply
            .get("keywords")
            .and_then(|v| v.as_array())
            .ok_or("keywords_set: unexpected reply")?
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect();
        crate::mirror_notes::fields(&state, state.tagged.known_photo(imgid), crate::mirror_notes::keywords_fields(keywords.clone()));
        match &self.pending {
            Some(pending) => pending.lock().unwrap().push(imgid),
            None => tauri::async_runtime::block_on(crate::library_cmds::refresh_search_metadata(&state, imgid)),
        }
        Ok(keywords)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_capture_time_the_engine_could_not_give_is_asked_for_again() {
        // `gather` asks again when the cached stamp is not the sidecar's own
        for sidecar in [None, Some(1_700_000_000_000)] {
            assert_eq!(time_and_stamp(Ok(Some(5)), None, sidecar), (Some(5), sidecar));
            assert_eq!(time_and_stamp(Ok(None), None, sidecar), (None, sidecar), "a photo without a time is not asked for again");
            let (captured, stamp) = time_and_stamp(Err("the engine stopped".into()), None, sidecar);
            assert_eq!(captured, None);
            assert_ne!(stamp, sidecar);
            let (captured, stamp) = time_and_stamp(Err("the engine stopped".into()), Some(5), sidecar);
            assert_eq!(captured, Some(5), "the time known before is kept");
            assert_ne!(stamp, sidecar);
        }
    }

    #[test]
    fn progress_events_carry_the_photos_full_path_and_its_name() {
        let a = progress_payload(7, "analyzing", 3, 10, "/shoot/day1/IMG_0001.CR3");
        let b = progress_payload(7, "analyzing", 4, 10, "/shoot/day2/IMG_0001.CR3");
        assert_eq!(a["file"], "IMG_0001.CR3");
        assert_eq!(b["file"], "IMG_0001.CR3");
        assert_eq!(a["path"], "/shoot/day1/IMG_0001.CR3");
        assert_ne!(a["path"], b["path"], "same name, different photos");
        assert_eq!((a["job"].as_u64(), a["done"].as_u64(), a["total"].as_u64()), (Some(7), Some(3), Some(10)));
        let none = progress_payload(7, "grouping", 10, 10, "");
        assert_eq!((none["file"].as_str(), none["path"].as_str()), (Some(""), Some("")));
    }

    #[test]
    fn a_camera_preview_is_used_only_when_embedded_and_big_enough() {
        let frame = |w: u32, h: u32| vec![200u8; 4 * (w * h) as usize];
        let reply = |source: &str, w: u32, h: u32| json!({ "source": source, "width": w, "height": h });
        let rgb_from_camera_reply = |reply: &serde_json::Value, rgba: &[u8]| {
            let (w, h) = camera_reply_dimensions(reply, rgba)?;
            rgb_from_camera_frame(w, h, rgba)
        };
        let pixels = frame(1024, 768);
        let ok = rgb_from_camera_reply(&reply("embedded", 1024, 768), &pixels).expect("a full-size embedded preview");
        let cached = cache::analysis_camera_frame(1024, 768, &pixels).unwrap();
        assert_eq!(cached_camera(&cached), Some(ok.clone()));
        assert!(cached_camera(&cached[..cached.len() - 1]).is_none());
        assert!(cached_camera(&[0; 8]).is_none());
        assert_eq!((ok.width(), ok.height()), (1024, 768));
        assert_eq!(ok.get_pixel(3, 3).0, [200, 200, 200]);
        // a render the engine made instead, a preview smaller than the measurement size, a frame that does not fit
        assert!(rgb_from_camera_reply(&reply("render", 1024, 768), &frame(1024, 768)).is_none());
        assert!(rgb_from_camera_reply(&reply("embedded", 800, 600), &frame(800, 600)).is_none());
        assert!(rgb_from_camera_reply(&reply("embedded", 1024, 768), &frame(512, 512)).is_none());
        assert!(rgb_from_camera_reply(&json!({}), &[]).is_none());
        // a portrait preview counts by its long side
        assert!(rgb_from_camera_reply(&reply("embedded", 768, 1024), &frame(768, 1024)).is_some());
    }

    #[test]
    fn raw_files_are_told_by_extension() {
        assert!(is_raw("/p/PB170181.ORF") && is_raw("/p/a.nef") && is_raw("/p/a.CR3") && is_raw("/p/a.dng"));
        assert!(!is_raw("/p/a.jpg") && !is_raw("/p/a.png") && !is_raw("/p/ORF") && !is_raw("/p/a.xmp"));
    }

    #[test]
    fn analysis_previews_decode_as_jpeg_only() {
        let mut bytes = Vec::new();
        image::DynamicImage::ImageRgb8(crate::cull_features::tests::sharp_scene(64, 48, 0))
            .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Jpeg)
            .unwrap();
        assert_eq!(decode_jpeg(&bytes).unwrap().dimensions(), (64, 48));
        assert!(decode_jpeg(b"not an image").is_err());
    }

    #[test]
    fn capture_times_read_exif_and_ignore_unset_clocks() {
        let p = |raw: &str, datetime: &str| parse_capture(raw, datetime, 0);
        assert_eq!(p("2024:05:01 10:00:07.123", ""), p("", "2024-05-01T10:00:07"));
        assert_eq!(p("2024:05:01 10:00:08", "").unwrap() - p("2024:05:01 10:00:07.9", "").unwrap(), 1);
        // an empty or unparseable raw time falls to the datetime
        assert_eq!(p("", "2024:05:01 10:00:07"), p("2024:05:01 10:00:07", ""));
        // a time corrected in the library (Adjust Capture Time) wins over the file's
        assert_eq!(p("2024:05:01 10:00:07", "2024:05:01 11:00:07"), p("", "2024:05:01 11:00:07"));
        assert_eq!(p("garbage", "2024:05:01 10:00:07"), p("2024:05:01 10:00:07", ""));
        assert!(p("", "").is_none());
        assert!(p("0000:00:00 00:00:00", "").is_none());
        assert!(p("1970:01:01 00:00:00", "").is_none());
    }

    #[test]
    fn a_datetime_that_is_the_file_time_is_no_capture_time() {
        // darktable's fallback for a file with no EXIF date is its modified time, in local time
        let modified = chrono::NaiveDate::from_ymd_opt(2026, 11, 30).unwrap().and_hms_opt(21, 41, 39).unwrap().and_local_timezone(chrono::Local).unwrap();
        let ms = modified.timestamp_millis() + 546;
        assert!(parse_capture("", "2026:11:30 21:41:39", ms).is_none(), "the file time, whole seconds");
        assert!(parse_capture("", "2026-11-30T21:41:39", ms).is_none());
        // a real DateTimeOriginal that equals the modified time (a camera card copied with its
        // times kept) is the capture time
        assert!(parse_capture("2026:11:30 21:41:39", "2026:11:30 21:41:39", ms).is_some());
        // another datetime, say one set in the library, stays
        assert!(parse_capture("", "2026:11:30 21:41:40", ms).is_some());
    }

    #[test]
    fn the_engines_utc_fallback_datetime_is_no_capture_time() {
        // what the real engine returned for a copy with no EXIF date, modified 2026-11-30 21:41:39 in
        // UTC-8: raw empty and `datetime` the same instant in UTC, with milliseconds (read with
        // verify against build/bin/darktable-engine); the check holds in any local time zone
        let ms = chrono::NaiveDate::from_ymd_opt(2026, 12, 1).unwrap().and_hms_opt(5, 41, 39).unwrap().and_utc().timestamp_millis() + 546;
        assert!(parse_capture("", "2026:12:01 05:41:39.000", ms).is_none(), "UTC fallback, whole seconds");
        // a real capture time on the same clock reading is kept when the camera wrote it
        assert!(parse_capture("2026:12:01 05:41:39", "2026:12:01 05:41:39.000", ms).is_some());
    }

    #[test]
    fn a_clip_run_without_the_pack_or_any_embedding_is_the_second_tier() {
        let clip = CullSettings { similarity_mode: SimilarityMode::Clip, ..Default::default() };
        assert_eq!(grouping_used(&clip, true, 10, 0).0, SimilarityMode::Clip);
        assert_eq!(grouping_used(&clip, true, 10, 3).0, SimilarityMode::Clip, "a few failures are judged by layout");
        assert_eq!(grouping_used(&clip, false, 0, 0).0, SimilarityMode::Layout, "no pack");
        let (used, effective) = grouping_used(&clip, true, 0, 4);
        assert_eq!((used, effective.similarity_mode), (SimilarityMode::Layout, SimilarityMode::Layout), "every embedding failed");
        assert_eq!(grouping_used(&CullSettings { similarity_mode: SimilarityMode::Hash, ..Default::default() }, false, 0, 0).0, SimilarityMode::Hash);
    }

    #[test]
    fn a_sidecar_with_only_the_basic_history_is_unedited() {
        let basic = r#"<rdf:Description darktable:history_end="4" darktable:history_basic_hash="7ce1" darktable:history_current_hash="7ce1">"#;
        let edited = r#"<rdf:Description darktable:history_end="6" darktable:history_basic_hash="7ce1" darktable:history_current_hash="9f00">"#;
        assert!(xmp_history_is_basic(basic));
        assert!(!xmp_history_is_basic(edited));
        assert!(!xmp_history_is_basic("<rdf:Description/>"), "no hashes: assume edited");
        assert!(!xmp_history_is_basic(r#"darktable:history_basic_hash="" darktable:history_current_hash="""#));
    }

    #[test]
    fn only_plain_files_without_edits_count_as_unedited() {
        let dir = tempfile::tempdir().unwrap();
        let jpg = dir.path().join("a.JPG");
        let raw = dir.path().join("b.ARW");
        for f in [&jpg, &raw] {
            std::fs::write(f, b"x").unwrap();
        }
        assert!(copy_is_unedited(&jpg, 0), "no sidecar");
        assert!(!copy_is_unedited(&raw, 0), "a RAW is never read from an edited analysis");
        std::fs::write(crate::cache::sidecar(&jpg, 0), r#"darktable:history_basic_hash="a" darktable:history_current_hash="a""#).unwrap();
        assert!(copy_is_unedited(&jpg, 0), "a basic history");
        std::fs::write(crate::cache::sidecar(&jpg, 0), r#"darktable:history_basic_hash="a" darktable:history_current_hash="b""#).unwrap();
        assert!(!copy_is_unedited(&jpg, 0), "an edited history");
        // a virtual copy has its own sidecar, which is missing here
        assert!(copy_is_unedited(&jpg, 2));
        std::fs::write(crate::cache::sidecar(&jpg, 0).with_extension("dtdata"), b"x").unwrap();
        std::fs::write(crate::cache::sidecar(&jpg, 0), r#"darktable:history_basic_hash="a" darktable:history_current_hash="a""#).unwrap();
        assert!(!copy_is_unedited(&jpg, 0), "data beside the sidecar");
    }

    /// Dev check, not part of the suite: turns analysis previews (JPEGs the engine's
    /// `analysis_preview` wrote) into the CLIP input tensors the cull would send, with the cull's
    /// own decode and preprocessing, so a script can embed them and compare with Smart search's
    /// stored vectors. `IMMAGE_CULL_PREVIEWS=<dir>`: every `x.jpg` gets an `x.bin` beside it.
    #[test]
    #[ignore]
    fn clip_tensors_from_previews() {
        let dir = std::env::var("IMMAGE_CULL_PREVIEWS").expect("IMMAGE_CULL_PREVIEWS");
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jpg") {
                continue;
            }
            let image = decode_jpeg(&std::fs::read(&path).unwrap()).unwrap();
            let tensor = crate::clip_image::prepare_rgb(image.as_raw(), image.width() as usize, image.height() as usize).unwrap();
            let bytes: Vec<u8> = tensor.iter().flat_map(|v| v.to_le_bytes()).collect();
            std::fs::write(path.with_extension("bin"), bytes).unwrap();
        }
    }

    /// Dev check, not part of the suite: how many of `IMMAGE_CULL_PHOTOS` (a file of paths) the
    /// cull would take from a copy of a search cache (`IMMAGE_SEARCH_DB`), through the real files.
    #[test]
    #[ignore]
    fn reusable_share_of_a_real_library() {
        let db = std::env::var("IMMAGE_SEARCH_DB").expect("IMMAGE_SEARCH_DB");
        let list = std::fs::read_to_string(std::env::var("IMMAGE_CULL_PHOTOS").expect("IMMAGE_CULL_PHOTOS")).unwrap();
        let cache = crate::catalog_index::CatalogIndex::open(Path::new(&db)).unwrap();
        let (mut hits, mut total, mut unedited) = (0, 0, 0);
        for path in list.lines().filter(|l| !l.is_empty()) {
            total += 1;
            unedited += copy_is_unedited(Path::new(path), 0) as usize;
            hits += search_embedding(&cache, &CullTarget { path: path.into(), version: 0 }).is_some() as usize;
        }
        println!("photos {total}, unedited by darktable's test {unedited}, embeddings reusable {hits}");
    }

    #[test]
    fn cancel_flags_follow_their_job() {
        let flag = Arc::new(AtomicBool::new(false));
        jobs().lock().unwrap().insert(9_000_001, flag.clone());
        {
            let _entry = JobEntry(9_000_001);
            cull_cancel(9_000_001);
            assert!(flag.load(Ordering::SeqCst));
        }
        assert!(!jobs().lock().unwrap().contains_key(&9_000_001));
        cull_cancel(9_000_001); // no such job: nothing happens
    }

    #[test]
    fn scope_items_default_their_version_and_backing() {
        let scope: CullScope = serde_json::from_str(r#"{"label":"Roll","items":[{"path":"/a.arw"}]}"#).unwrap();
        assert_eq!((scope.items[0].version, scope.items[0].backing.len()), (0, 0));
    }

    /// The subject mask through the real engine and the cull's own call: `IMMAGE_SUBJECT_CORPUS` is a folder
    /// of `name.jpg`; `DT_ENGINE_BIN` the engine and `IMMAGE_MODELS` the models folder holding
    /// `mask-subject-birefnet-lite`. `cargo test --locked real_engine_subject -- --ignored --nocapture`
    #[test]
    #[ignore = "needs the engine, the Select Subject model and photos"]
    fn real_engine_subject_mask_matches_the_photo_and_is_measured() {
        let (Ok(dir), Ok(bin), Ok(models)) = (std::env::var("IMMAGE_SUBJECT_CORPUS"), std::env::var("DT_ENGINE_BIN"), std::env::var("IMMAGE_MODELS")) else { return };
        let runtime = std::env::temp_dir().join(format!("immage-subject-test-{}", std::process::id()));
        std::fs::create_dir_all(&runtime).unwrap();
        let engine = crate::engine::Engine::spawn(Path::new(&bin), &runtime, Path::new(&models)).expect("engine");
        let tagged = engine.tagged();
        for name in ["web_w03", "folder__DSC2599", "web_w10"] {
            let img = image::open(Path::new(&dir).join(format!("{name}.jpg"))).unwrap().to_rgb8();
            let t = std::time::Instant::now();
            let mask = mask_from_engine(&tagged, &runtime, &img).unwrap();
            let seen = crate::cull_subject::measure_subject(&img, &mask).unwrap();
            println!("{name}: {:.1}s share {:.3} crispness {:?}", t.elapsed().as_secs_f64(), seen.share, seen.crispness);
            assert_eq!(mask.len(), (img.width() * img.height()) as usize);
        }
        // a request the engine refuses comes back as an error, not a mask
        let tiny = image::RgbImage::new(4, 4);
        assert!(mask_from_engine(&tagged, &runtime, &tiny).is_err());
        assert_eq!(std::fs::read_dir(runtime.join("cull-subject")).unwrap().count(), 0, "the input and mask files are removed");
        drop(engine);
        let _ = std::fs::remove_dir_all(&runtime);
    }

    /// YuNet through the real engine and the cull's own call, on a folder of `.jpg` (`IMMAGE_FACE_CORPUS`), with
    /// `IMMAGE_YUNET` the model file, placed as the Faces pack has it, `DT_ENGINE_BIN` the engine
    /// and `IMMAGE_MODELS` any models folder. `cargo test --locked real_engine_faces -- --ignored --nocapture`
    #[test]
    #[ignore = "needs the engine, the YuNet file and photos"]
    fn real_engine_faces_are_found_and_measured() {
        let (Ok(dir), Ok(bin), Ok(models), Ok(yunet)) = (std::env::var("IMMAGE_FACE_CORPUS"), std::env::var("DT_ENGINE_BIN"), std::env::var("IMMAGE_MODELS"), std::env::var("IMMAGE_YUNET")) else { return };
        let runtime = std::env::temp_dir().join(format!("immage-faces-test-{}", std::process::id()));
        // a stand-in for the Faces pack's folder: the model file where the pack puts it, and its engine manifest
        let pack = crate::model_dirs::faces(&runtime);
        let placed = pack.join("models/face_detection_yunet");
        std::fs::create_dir_all(&placed).unwrap();
        std::fs::copy(&yunet, placed.join("face_detection_yunet_2023mar.onnx")).unwrap();
        crate::faces_models::write_manifests(&pack, &[("detector", "immage-yunet")]).unwrap();
        let engine = crate::engine::Engine::spawn(Path::new(&bin), &runtime, Path::new(&models)).expect("engine");
        let tagged = engine.tagged();
        let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jpg" || x == "JPG")).collect();
        names.sort();
        for path in names {
            let img = image::open(&path).unwrap().to_rgb8();
            let t = std::time::Instant::now();
            let faces = crate::cull_faces::detect(&tagged, &runtime, &pack, &img).unwrap();
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            let seen = face_reading_at(&tagged, &runtime, &pack, &img);
            println!("{}: {}x{} {} faces ({:.0} ms) share {:?} crispness {:?}", path.file_name().unwrap().to_string_lossy(), img.width(), img.height(), faces.len(),
                ms, seen.map(|r| (r.share * 1000.0).round() / 1000.0), seen.and_then(|r| r.crispness).map(|c| c.round()));
        }
        // the same photos softened: the face's crispness has to fall with the blur
        for name in ["_DSC1125", "_DSC1155", "_DSC1167"] {
            let img = image::open(Path::new(&dir).join(format!("{name}.jpg"))).unwrap().to_rgb8();
            let row: Vec<String> = [0.0f32, 1.0, 2.0, 4.0, 8.0]
                .iter()
                .map(|&sigma| {
                    let soft = if sigma == 0.0 { img.clone() } else { image::imageops::blur(&img, sigma) };
                    format!("s{sigma}: {:?}", face_reading_at(&tagged, &runtime, &pack, &soft).and_then(|r| r.crispness).map(|c| c.round()))
                })
                .collect();
            println!("blur {name}: {}", row.join("  "));
        }
        assert_eq!(std::fs::read_dir(runtime.join("faces-io")).unwrap().count(), 0, "the tensor files are removed");
        drop(engine);
        let _ = std::fs::remove_dir_all(&runtime);
    }
}
