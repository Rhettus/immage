// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A book's look at its photos: measuring them (books_insight.rs), the smart
//! draft that follows (books_smart.rs), and Eligible photos (every photo in
//! the book's folders, and why each one left out is out).
//!
//! The analysis runs as Auto Cull's does, on the shared analysis queue with
//! background priority (cull_queue.rs), from the engine's small analysis
//! preview of each photo: first every photo is measured (a fraction of a
//! second each), then the subject finder (faces, then the subject mask, a few
//! seconds each on a CPU) runs only on the photos still in the running. What
//! was measured is kept in the insight cache, so a second look is quick. A
//! smart draft also reads what the owner told Immage of each photo (stars,
//! rejects, picks, labels, keywords) and what Faces stored, and checks the
//! eyes of the faces in its strongest photos (`owners`, `check_eyes`).
//!
//! Progress reaches the page as the `book-analysis-progress` event:
//! `{ job, stage: "measuring" | "subjects" | "eyes" | "waiting", done, total, path }`.
//! Photos are only read: no sidecar, no rating, nothing beside a photo is
//! written.

use crate::books::{Binding, PhotoRef, Store};
use crate::books_cmds::{view_of, BookView};
use crate::books_insight::{self, Cache, Insight};
use crate::books_smart::{self, Fix, Focus, LeftOut, Owner, Why};
use crate::cull_store::CullTarget;
use crate::AppState;
use serde::Serialize;
use serde_json::json;
use specta::Type;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State};

/// The user's own work this recent holds a photo back, at most `YIELD_MAX` (as cull_cmds.rs).
const YIELD_GRACE: std::time::Duration = std::time::Duration::from_millis(300);
const YIELD_MAX: std::time::Duration = std::time::Duration::from_secs(2);

fn jobs() -> &'static Mutex<HashMap<u64, Arc<AtomicBool>>> {
    static JOBS: OnceLock<Mutex<HashMap<u64, Arc<AtomicBool>>>> = OnceLock::new();
    JOBS.get_or_init(Default::default)
}

struct JobEntry(u64);

impl JobEntry {
    fn start(job: u64) -> (JobEntry, Arc<AtomicBool>) {
        let cancel = Arc::new(AtomicBool::new(false));
        jobs().lock().unwrap_or_else(|e| e.into_inner()).insert(job, cancel.clone());
        (JobEntry(job), cancel)
    }
}

impl Drop for JobEntry {
    fn drop(&mut self) {
        jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
    }
}

fn progress(app: &AppHandle, job: u64, stage: &str, done: usize, total: usize, path: &str) {
    let _ = app.emit("book-analysis-progress", json!({ "job": job, "stage": stage, "done": done, "total": total, "path": path }));
}

/// The capture time and the photo's size as edited, from the engine's `meta`
/// (the photo is imported for its preview already).
fn meta(app: &AppHandle, target: &CullTarget, modified_ms: i64) -> (Option<i64>, u32, u32) {
    let state = app.state::<AppState>();
    let imgid = state.tagged.cached_photo(&target.path, target.version);
    let Ok(reply) = state.tagged.request(state.tagged.tag(), json!({ "cmd": "meta", "imgid": imgid, "path": target.path })) else {
        return (None, 0, 0);
    };
    let image = &reply["image"];
    let exif = &image["exif"];
    let captured = crate::cull_cmds::parse_capture(exif["capture_time_raw"].as_str().unwrap_or(""), exif["datetime"].as_str().unwrap_or(""), modified_ms);
    let size = |k: &str| image[k].as_u64().unwrap_or(0) as u32;
    (captured, size("width"), size("height"))
}

fn ended(e: crate::cull_queue::Ended) -> String {
    match e {
        crate::cull_queue::Ended::Cancelled => "cancelled".to_string(),
        crate::cull_queue::Ended::Reset => "cull.error.analysisReset".to_string(),
        crate::cull_queue::Ended::Unavailable => "cull.error.queueUnavailable".to_string(),
    }
}

/// One photo measured: its insight and, when the caller did not know it, its size.
struct Measured {
    insight: Insight,
    w: u32,
    h: u32,
}

/// Measures every photo (from the cache when it can), then looks for the subject of
/// those still in the running. Each photo comes back with its insight, or none
/// when it could not be read. Ends with "cancelled" when `cancel` is set.
/// `binding`, `size` and `want` describe the book the photos are for, so the subject
/// is looked for in the photos its draft would use.
/// `owners` and `focus` are the draft's (`book_create_smart`), so a photo it would never
/// use is not looked at; none for a plain analysis.
pub(crate) fn analyse(app: &AppHandle, job: u64, photos: &[PhotoRef], (binding, size, want): (Binding, &str, usize), (owners, focus): (&[Owner], &Focus), cancel: &Arc<AtomicBool>) -> Result<Vec<PhotoRef>, String> {
    let state = app.state::<AppState>();
    let queue = state.analysis_queue.clone();
    let cache = Arc::new(Mutex::new(Cache::open(&state.runtime)));
    let list: Arc<Vec<PhotoRef>> = Arc::new(photos.to_vec());
    let total = list.len();
    progress(app, job, "measuring", 0, total, "");
    let measure: crate::cull_queue::Work<Measured> = {
        let (app, list, cache, cancel) = (app.clone(), list.clone(), cache.clone(), cancel.clone());
        Arc::new(move |index, queued| {
            let stop = || cancel.load(Ordering::SeqCst) || queued.cancelled();
            let p = &list[index];
            let id = books_insight::identity(Path::new(&p.path)).ok_or("the file is missing or unreadable")?;
            let older = {
                let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ins) = cache.get(&p.path, p.version, Some(id)).cloned() {
                    let (w, h) = cache.size(&p.path, p.version);
                    return Ok(Measured { insight: ins, w, h });
                }
                cache.older(&p.path, p.version, Some(id)).cloned()
            };
            if stop() {
                return Err("cancelled".into());
            }
            let tagged = app.state::<AppState>().tagged.clone();
            crate::cull_queue::give_way(|| tagged.quiet_for(), stop, YIELD_GRACE, YIELD_MAX, std::time::Duration::from_millis(25), std::thread::sleep);
            let target = CullTarget { path: p.path.clone(), version: i64::from(p.version) };
            let image = crate::cull_cmds::load_preview(&app, &target)?;
            let reading = crate::cull_measure::measure(&image);
            let (captured, mut w, mut h) = meta(&app, &target, id.1);
            // meta's size is the sensor's, before the camera's rotation; the preview is upright
            if (image.width() > image.height()) != (w > h) && w != h && w > 0 && h > 0 {
                std::mem::swap(&mut w, &mut h);
            }
            let mut insight = books_insight::of_preview(&image, &reading, captured);
            if let Some(old) = &older {
                insight.carry_subject(old);
            }
            cache.lock().unwrap_or_else(|e| e.into_inner()).put(&p.path, p.version, id, insight.clone(), (w, h));
            Ok(Measured { insight, w, h })
        })
    };
    let outcomes = crate::cull_queue::run(&queue, total, cancel, Default::default(), measure, &mut |event| match event {
        crate::cull_queue::Event::Done { index, done, total, .. } => progress(app, job, "measuring", done, total, &list[index].path),
        crate::cull_queue::Event::Waiting { done, total } => progress(app, job, "waiting", done, total, ""),
    })
    .map_err(ended)?;
    let mut out: Vec<PhotoRef> = list.iter().cloned().collect();
    for (p, got) in out.iter_mut().zip(outcomes) {
        if let Ok(m) = got {
            if p.w == 0 || p.h == 0 {
                (p.w, p.h) = (m.w, m.h);
            }
            p.insight = Some(m.insight);
        }
    }
    cache.lock().unwrap_or_else(|e| e.into_inner()).save();

    // the subject, only of the photos the draft would lay out; when one falls out on
    // what its subject shows, the next frame of its moment is looked at in another round
    let mut tried = std::collections::BTreeSet::new();
    let mut failed = 0;
    loop {
        let wanted = books_smart::subject_wanted_for(&out, owners, focus, binding, size, want, &tried, books_smart::SUBJECT_BUDGET.saturating_sub(tried.len()));
        if wanted.is_empty() {
            break;
        }
        let before = tried.len();
        tried.extend(wanted.iter().copied());
        failed += look_for_subjects(app, job, &queue, cancel, &cache, &mut out, wanted, before)?;
    }
    if failed > 0 {
        eprintln!("[books] the subject finder failed for {failed} photos; they are judged on the whole frame");
    }
    Ok(out)
}

/// Looks for the subject of `wanted` (indexes into `out`) and keeps what it found,
/// in `out` and the cache. Progress counts on from `before`, the photos looked at in
/// earlier rounds. Returns how many the subject finder failed for.
#[allow(clippy::too_many_arguments)]
fn look_for_subjects(
    app: &AppHandle,
    job: u64,
    queue: &crate::analysis_queue::AnalysisQueue,
    cancel: &Arc<AtomicBool>,
    cache: &Mutex<Cache>,
    out: &mut [PhotoRef],
    wanted: Vec<usize>,
    before: usize,
) -> Result<usize, String> {
    let subjects: Arc<Vec<usize>> = Arc::new(wanted);
    let n = subjects.len();
    let total = before + n;
    progress(app, job, "subjects", before, total, "");
    let look: crate::cull_queue::Work<Insight> = {
        let (app, out, subjects, cancel) = (app.clone(), Arc::new(out.to_vec()), subjects.clone(), cancel.clone());
        Arc::new(move |k, queued| {
            let stop = || cancel.load(Ordering::SeqCst) || queued.cancelled();
            let p = &out[subjects[k]];
            let mut ins = p.insight.clone().ok_or("not measured")?;
            if stop() {
                return Err("cancelled".into());
            }
            let tagged = app.state::<AppState>().tagged.clone();
            crate::cull_queue::give_way(|| tagged.quiet_for(), stop, YIELD_GRACE, YIELD_MAX, std::time::Duration::from_millis(25), std::thread::sleep);
            let target = CullTarget { path: p.path.clone(), version: i64::from(p.version) };
            let image = crate::cull_cmds::load_preview(&app, &target)?;
            // a model that cannot run (none installed) is no finding: the photo is judged on its whole frame
            let (mask, seen, face) = crate::cull_cmds::subject_mask(&app, &image)?;
            books_insight::add_subject(&mut ins, &image, &mask, &seen, face);
            Ok(ins)
        })
    };
    let outcomes = crate::cull_queue::run(queue, n, cancel, Default::default(), look, &mut |event| match event {
        crate::cull_queue::Event::Done { index, done, .. } => progress(app, job, "subjects", before + done, total, &out[subjects[index]].path),
        crate::cull_queue::Event::Waiting { done, .. } => progress(app, job, "waiting", before + done, total, ""),
    })
    .map_err(ended)?;
    let mut failed = 0;
    let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
    for (&i, got) in subjects.iter().zip(outcomes) {
        match got {
            Ok(ins) => {
                if let Some(id) = books_insight::identity(Path::new(&out[i].path)) {
                    cache.put(&out[i].path, out[i].version, id, ins.clone(), (0, 0));
                }
                out[i].insight = Some(ins);
            }
            Err(_) => failed += 1,
        }
    }
    cache.save();
    Ok(failed)
}

/// Stops a running `book_analyse` or `book_create_smart`; it ends with "cancelled".
#[tauri::command]
#[specta::specta]
pub(crate) fn book_analysis_cancel(job: u64) {
    if let Some(flag) = jobs().lock().unwrap_or_else(|e| e.into_inner()).get(&job) {
        flag.store(true, Ordering::SeqCst);
    }
}

/// `photos` with what Immage measured of each (`insight`; none for a photo it could
/// not read), and their sizes filled in where they were 0. `job` names the run for
/// `book_analysis_cancel` and the `book-analysis-progress` events.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_analyse(app: AppHandle, job: u64, photos: Vec<PhotoRef>) -> Result<Vec<PhotoRef>, String> {
    let (_entry, cancel) = JobEntry::start(job);
    tauri::async_runtime::spawn_blocking(move || analyse(&app, job, &photos, (Binding::Hardcover, crate::books_layout::DEFAULT_SIZE, photos.len()), (&[], &Focus::default()), &cancel)).await.map_err(|e| e.to_string())?
}

/// A new book made by the smart draft, with what it left out and what it fixed.
#[derive(Serialize, Type)]
pub struct BookDrafted {
    pub view: BookView,
    /// the photos not on a page, and why, by index into `view.book.photos`
    pub left_out: Vec<LeftOut>,
    pub fixed: Vec<Fix>,
}

/// A new book from `photos`: each is measured, then the smart draft chooses and
/// lays them out (books_smart.rs), heeding the owner's stars, rejects, picks,
/// labels and keywords and what Faces stored (`owners`). `target` is how many
/// photos it should hold (36 when null); `focus`, what it should be about (none
/// when null). Progress and cancel as `book_analyse`.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn book_create_smart(
    app: AppHandle,
    state: State<'_, AppState>,
    job: u64,
    title: String,
    binding: Binding,
    size: Option<String>,
    photos: Vec<PhotoRef>,
    target: Option<u32>,
    focus: Option<Focus>,
) -> Result<BookDrafted, String> {
    let (_entry, cancel) = JobEntry::start(job);
    let runtime = state.runtime.clone();
    let worker = app.clone();
    let out = tauri::async_runtime::spawn_blocking(move || {
        let focus = focus.unwrap_or_default();
        let want = target.map(|t| t as usize).unwrap_or(books_smart::DEFAULT_PHOTOS);
        let mut owners = owners(&worker, &photos, true);
        let faces_known = owners.iter().any(|o| o.faces.is_some());
        if !focus.is_empty() && !owners.iter().any(|o| !o.rejected && focus.admits(o, faces_known)) {
            return Err("no photo has the keywords or people the book was asked to show".to_string());
        }
        let measured = analyse(&worker, job, &photos, (binding, size.as_deref().unwrap_or(crate::books_layout::DEFAULT_SIZE), want), (&owners, &focus), &cancel)?;
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        check_eyes(&worker, job, &measured, &mut owners, &cancel);
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let size = size.unwrap_or_else(|| crate::books_layout::DEFAULT_SIZE.to_string());
        let draft = books_smart::draft_with(&title, binding, &size, &measured, target.map(|t| t as usize), &owners, &focus);
        let fixed = draft.fixed.clone();
        let store = Store::new(&runtime);
        let book = store.create(draft.book).map_err(|e| e.to_string())?;
        Ok(BookDrafted { view: view_of(&store, book), left_out: draft.left_out, fixed })
    })
    .await
    .map_err(|e| e.to_string())??;
    crate::books_media::request(&app, &state.runtime, &state.tagged, &state._frame_output, &out.view.book.id);
    Ok(out)
}

// ---------------------------------------------------------------- the owner's word

/// The owner's word on a photo from the engine's `meta` reply's `image`: stars,
/// reject, color labels and keywords (the Pick keyword is the pick flag, library.ts
/// `PICK_KEYWORD`, and no subject).
fn owner_of_meta(image: &serde_json::Value) -> Owner {
    let keywords: Vec<&str> = image["keywords"].as_array().map(|a| a.iter().filter_map(|k| k.as_str()).collect()).unwrap_or_default();
    Owner {
        rating: image["rating"].as_u64().unwrap_or(0).min(5) as u8,
        rejected: image["rejected"].as_bool().unwrap_or(false),
        picked: keywords.contains(&PICK),
        labels: image["labels"].as_u64().unwrap_or(0) as u32,
        keywords: keywords.iter().filter(|k| **k != PICK).map(|k| k.trim().to_lowercase()).filter(|k| !k.is_empty()).collect(),
        ..Owner::default()
    }
}

/// the keyword that flags a pick (library.ts `PICK_KEYWORD`)
const PICK: &str = "Pick";

/// What Faces stored of a photo: None when it has not scanned it.
pub(crate) fn faces_of(store: &crate::faces_store::FaceStore, path: &str) -> Option<books_smart::Faces> {
    if !store.knows(path).unwrap_or(false) {
        return None;
    }
    let faces = store.cull_faces(path).unwrap_or_default();
    let quality = crate::faces_culling::assess(&faces, crate::faces_culling::EyeMode::MainSubject);
    let mut people: Vec<String> = store.photo_faces(path).unwrap_or_default().into_iter().filter_map(|f| f.name).map(|n| n.trim().to_lowercase()).filter(|n| !n.is_empty()).collect();
    people.sort();
    people.dedup();
    Some(books_smart::Faces { count: faces.len() as u32, eyes: quality.eye, people })
}

/// Faces' store when Faces is on; None otherwise, and the draft goes without faces.
fn face_store(app: &AppHandle) -> Option<crate::faces_eyes::EyeCtx> {
    crate::faces_eyes::EyeCtx::from_app(app).filter(|c| c.faces_on())
}

/// What the owner told Immage of each of `photos`, read now (a rating given a minute
/// ago counts): the engine's `meta`, the keyword suggestions' words from the picture
/// vectors already stored (with `auto`), and what Faces stored. A photo that cannot be
/// read says nothing.
pub(crate) fn owners(app: &AppHandle, photos: &[PhotoRef], auto: bool) -> Vec<Owner> {
    let state = app.state::<AppState>();
    let mut out: Vec<Owner> = photos
        .iter()
        .map(|p| {
            let imgid = state.tagged.cached_photo(&p.path, i64::from(p.version));
            match state.tagged.request(state.tagged.tag(), json!({ "cmd": "meta", "imgid": imgid, "path": p.path })) {
                Ok(reply) => owner_of_meta(&reply["image"]),
                Err(_) => Owner::default(),
            }
        })
        .collect();
    let asked: Vec<crate::keyword_suggest::KeywordPhoto> = photos.iter().map(|p| crate::keyword_suggest::KeywordPhoto { path: p.path.clone(), version: i64::from(p.version) }).collect();
    for (chunk, owners) in asked.chunks(AUTO_CHUNK).zip(out.chunks_mut(AUTO_CHUNK)).filter(|_| auto) {
        for (scores, o) in crate::keyword_suggest::lookup(app, chunk).into_iter().zip(owners) {
            o.auto = scores.words.into_iter().map(|w| w.word.trim().to_lowercase()).collect();
        }
    }
    if let Some(ctx) = face_store(app) {
        for (p, o) in photos.iter().zip(out.iter_mut()) {
            o.faces = faces_of(&ctx.store, &p.path);
        }
    }
    out
}

/// photos whose automatic words are read at once (keyword_suggest.rs `PHOTOS_MAX`)
const AUTO_CHUNK: usize = 200;
/// at most this many photos have their eyes checked for one draft, for at most `EYES_TIME`:
/// a few seconds each on a CPU, so only the strongest photos with a face are checked
const EYES_MAX: usize = 60;
const EYES_TIME: std::time::Duration = std::time::Duration::from_secs(45);

/// Checks the eyes (faces_eyes.rs) of the strongest photos with a face whose eyes are
/// not known yet, and reads their faces again. Without the eye model, or with Faces
/// off, nothing happens and the draft goes on stored verdicts.
fn check_eyes(app: &AppHandle, job: u64, measured: &[PhotoRef], owners: &mut [Owner], cancel: &AtomicBool) {
    let Some(ctx) = face_store(app) else { return };
    if ctx.models.eyes().is_none() {
        return;
    }
    let mut ask: Vec<usize> = (0..measured.len().min(owners.len()))
        .filter(|&i| !owners[i].rejected && owners[i].faces.as_ref().is_some_and(|f| f.count > 0 && f.eyes.is_none()))
        .collect();
    ask.sort_by(|&a, &b| (books_smart::rank(&measured[b]) * owners[b].weight()).total_cmp(&(books_smart::rank(&measured[a]) * owners[a].weight())));
    ask.truncate(EYES_MAX);
    let started = std::time::Instant::now();
    for (n, &i) in ask.iter().enumerate() {
        if cancel.load(Ordering::SeqCst) || started.elapsed() > EYES_TIME {
            break;
        }
        progress(app, job, "eyes", n, ask.len(), &measured[i].path);
        if crate::faces_eyes::ensure_photo(&ctx, &measured[i].path).unwrap_or(false) {
            owners[i].faces = faces_of(&ctx.store, &measured[i].path);
        }
    }
}

/// A photo in one of a book's folders, for Eligible photos.
#[derive(Serialize, Type)]
#[serde(rename = "BookEligible")]
pub struct Eligible {
    /// with its insight when it was measured; add it with `add_photos`
    pub photo: PhotoRef,
    /// its index in `book.photos` when it is in the book's photo table
    pub index: Option<u32>,
    /// the first page it is on (0 the cover); none when it is on no page
    pub page: Option<u32>,
    pub in_pool: bool,
    /// why it is not on a page; none when it is
    pub why: Option<Why>,
    /// for a near-duplicate, the page of the photo it is like (0 the cover)
    pub like_page: Option<u32>,
}

/// file kinds listed in a book's folders
const KINDS: &[&str] = &["jpg", "jpeg", "jpe", "tif", "tiff", "heic", "heif", "hif", "png", "avif", "webp", "jxl"];

fn is_photo(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase) else { return false };
    KINDS.contains(&ext.as_str()) || crate::immich_search::RAW_EXTENSIONS.iter().any(|r| r.eq_ignore_ascii_case(&ext))
}

/// Every photo in the folders of a book's photos (not their subfolders), in name
/// order: those on its pages, and those left out with why. Folders that do not
/// answer (an offline drive) are skipped. Only listed and read from the insight
/// cache: a photo not measured yet says `not_analysed`, and `book_analyse` of it
/// fills the cache.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_eligible(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Vec<Eligible>, String> {
    let runtime = state.runtime.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = Store::new(&runtime);
        let book = store.read(&id)?;
        let cache = Cache::open(&runtime);
        let mut rows = eligible(&book, &cache, &list_folders(&book));
        // the owner's word on the book's own photos left out (a smart draft's choices),
        // which the engine knows already; a folder's other photos are not imported for it
        let asked: Vec<usize> = (0..rows.len()).filter(|&k| rows[k].index.is_some() && rows[k].page.is_none() && rows[k].why.is_some()).collect();
        let photos: Vec<PhotoRef> = asked.iter().map(|&k| rows[k].photo.clone()).collect();
        for (&k, o) in asked.iter().zip(owners(&app, &photos, false)) {
            rows[k].why = rows[k].why.map(|w| books_smart::owner_why(w, &o));
        }
        Ok(rows)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The photo files in the book's folders, by folder, in name order.
fn list_folders(book: &crate::books::Book) -> Vec<PathBuf> {
    let mut folders: Vec<PathBuf> = book.photos.iter().filter_map(|p| Path::new(&p.path).parent().map(Path::to_path_buf)).collect();
    folders.sort();
    folders.dedup();
    let mut files = Vec::new();
    for dir in folders {
        if !crate::volumes::answering(&dir) {
            continue;
        }
        let mut here: Vec<PathBuf> = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| !n.starts_with('.')) && is_photo(p) && p.is_file())
            .collect();
        here.sort_by(|a, b| crate::cull_group::natural_cmp(&a.to_string_lossy(), &b.to_string_lossy()));
        files.extend(here);
    }
    files
}

fn eligible(book: &crate::books::Book, cache: &Cache, files: &[PathBuf]) -> Vec<Eligible> {
    let pages = books_smart::first_pages(book);
    let mut rows: Vec<Eligible> = Vec::new();
    let mut seen: BTreeMap<(String, u32), usize> = BTreeMap::new();
    let add = |p: PhotoRef, index: Option<u32>, rows: &mut Vec<Eligible>, seen: &mut BTreeMap<(String, u32), usize>| {
        if seen.contains_key(&(p.path.clone(), p.version)) {
            return;
        }
        seen.insert((p.path.clone(), p.version), rows.len());
        let page = index.and_then(|i| pages.get(&i).copied());
        rows.push(Eligible { in_pool: index.is_some_and(|i| book.pool.contains(&i)), photo: p, index, page, why: None, like_page: None });
    };
    // the book's own photos, with the insight it holds or the cache's
    for (i, p) in book.photos.iter().enumerate() {
        let mut p = p.clone();
        if p.insight.is_none() {
            p.insight = cache.get(&p.path, p.version, books_insight::identity(Path::new(&p.path))).cloned();
        }
        add(p, Some(i as u32), &mut rows, &mut seen);
    }
    for f in files {
        let path = f.to_string_lossy().into_owned();
        let insight = cache.get(&path, 0, books_insight::identity(f)).cloned();
        let (w, h) = cache.size(&path, 0);
        add(PhotoRef { path, version: 0, asset: None, w, h, insight }, None, &mut rows, &mut seen);
    }
    let on_pages: Vec<(PhotoRef, u32)> = rows.iter().filter_map(|r| Some((r.photo.clone(), r.page?))).collect();
    let off: Vec<usize> = (0..rows.len()).filter(|&k| rows[k].page.is_none()).collect();
    let asked: Vec<(PhotoRef, Option<Insight>)> = off.iter().map(|&k| (rows[k].photo.clone(), rows[k].photo.insight.clone())).collect();
    for (&k, (why, like)) in off.iter().zip(books_smart::why_out(book, &asked, &on_pages)) {
        rows[k].why = Some(why);
        rows[k].like_page = like;
    }
    rows.sort_by(|a, b| crate::cull_group::natural_cmp(&a.photo.path, &b.photo.path).then(a.photo.version.cmp(&b.photo.version)));
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::books::tests::photo;

    #[test]
    fn eligible_lists_the_book_and_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let file = |n: &str| {
            let p = dir.path().join(n);
            std::fs::write(&p, b"x").unwrap();
            p
        };
        let a = file("a.jpg");
        let b = file("b.JPG");
        file("notes.txt");
        file(".hidden.jpg");
        let mut pa = photo(0, 6000, 4000);
        pa.path = a.to_string_lossy().into_owned();
        let book = crate::books_layout::first_draft("T", Binding::Softcover, "any.8x10", &[pa]);
        let mut cache = Cache::open(dir.path());
        let id = books_insight::identity(&b).unwrap();
        cache.put(&b.to_string_lossy(), 0, id, Insight { v: books_insight::VERSION, brightness: 0.05, dark: 0.9, ..Insight::default() }, (0, 0));
        let files = list_folders(&book);
        assert_eq!(files, vec![a.clone(), b.clone()]);
        let rows = eligible(&book, &cache, &files);
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].index, rows[0].page.is_some(), rows[0].why), (Some(0), true, None));
        assert_eq!((rows[1].index, rows[1].why), (None, Some(Why::TooDark)));
    }

    #[test]
    fn the_owner_s_word_is_read_from_meta() {
        let o = owner_of_meta(&json!({ "rating": 4, "rejected": false, "labels": 5, "keywords": ["Pick", "Places|Beach", " Sunset "] }));
        assert_eq!((o.rating, o.rejected, o.picked, o.labels), (4, false, true, 5));
        assert_eq!(o.keywords, vec!["places|beach".to_string(), "sunset".to_string()]);
        assert_eq!(o.faces, None);
        let r = owner_of_meta(&json!({ "rating": 9, "rejected": true }));
        assert_eq!((r.rating, r.rejected, r.picked), (5, true, false));
        assert_eq!(owner_of_meta(&json!(null)), Owner::default());
    }
}
