// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Statistics commands. They read the Catalog's container and the search
//! cache (stats_sources.rs; never the engine, never a photo) into an in-memory
//! `stats::Index`, rebuilt when one of them changed and the last build is a few
//! seconds old, and answer every request from that index. The cache's mutex is
//! held for one page of rows at a time, so the indexer is not starved; parsing
//! and aggregation run outside it, off the UI thread.
use crate::{
    catalog_index::CatalogIndex,
    stats_sources::{self, Inputs},
    stats::{self, Index, Library, Parsed, Photos, Query, RawRow},
    typed_library::LibraryImage,
    typed_stats::*,
    AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};

const PAGE: u32 = 2048;
// a changed cache rebuilds the index at most this often, so indexing a folder
// does not turn every poll into a full read
const MIN_AGE: Duration = Duration::from_secs(5);
const GRID_CAP: usize = 20_000;

pub struct Built {
    pub index: Index,
    /// the Catalog's folders, which join the Folders list as Statistics' library
    roots: Vec<String>,
    revision: String,
    at: Instant,
    gen: u64,
}

// Lock order: `BUILD` -> `SLOT`. `SLOT` is only held to clone or replace the
// `Arc<Built>` and NEVER across file or SQLite work. `BUILD` serializes index
// rebuilds off the UI thread (inside `spawn_blocking`).
static SLOT: Mutex<Option<Arc<Built>>> = Mutex::new(None);
static BUILD: Mutex<()> = Mutex::new(());
static GEN: AtomicU64 = AtomicU64::new(0);
static WATCHING: AtomicBool = AtomicBool::new(false);
// Unix seconds of the last Statistics query; the watcher idles once Statistics
// has not been queried for WATCH_IDLE_SECS so it does not poll forever after leaving.
static LAST_ACTIVITY: AtomicU64 = AtomicU64::new(0);
const WATCH_IDLE_SECS: u64 = 60;

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}
fn mark_stats_active() {
    LAST_ACTIVITY.store(now_secs(), Ordering::Relaxed);
}

/// Every original photo of the cache that `taken` leaves (the Catalog gave the
/// rest): pages under a short lock each, parsed by a few worker threads, in id order.
fn cache_rows(cache: &CatalogIndex, taken: &(dyn Fn(&str) -> bool + Sync)) -> Result<(Vec<Parsed>, Vec<String>), String> {
    let workers = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, 8);
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<RawRow>>(workers * 2);
    let rx = Mutex::new(rx);
    let result = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                scope.spawn(|| {
                    let mut parsed: Vec<(i64, Parsed)> = Vec::new();
                    let mut pending: Vec<String> = Vec::new();
                    loop {
                        let page = match rx.lock().unwrap().recv() {
                            Ok(p) => p,
                            Err(_) => break,
                        };
                        for row in page.into_iter().filter(|r| !taken(&r.path)) {
                            match stats::parse_row(&row) {
                                Some(p) => parsed.push((row.variant_id, p)),
                                None => pending.push(row.path),
                            }
                        }
                    }
                    (parsed, pending)
                })
            })
            .collect();
        let mut after = 0;
        let mut read = Ok(());
        loop {
            match cache.stats_page(after, PAGE) {
                Ok(page) if page.is_empty() => break,
                Ok(page) => {
                    after = page[page.len() - 1].variant_id;
                    if tx.send(page).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    read = Err(e);
                    break;
                }
            }
        }
        drop(tx);
        let mut parsed = Vec::new();
        let mut pending = Vec::new();
        for h in handles {
            let (p, u) = h.join().map_err(|_| "Statistics worker failed".to_string())?;
            parsed.extend(p);
            pending.extend(u);
        }
        read.map(|_| (parsed, pending))
    })?;
    let (mut parsed, pending) = result;
    // id order: the same photo order whatever thread parsed it
    parsed.sort_unstable_by_key(|(id, _)| *id);
    Ok((parsed.into_iter().map(|(_, p)| p).collect(), pending))
}

/// Read every place into an index (stats_sources.rs).
pub fn load(inputs: &Inputs) -> Result<(Index, Vec<String>), String> {
    let loaded = stats_sources::load(inputs, &|taken| match inputs.cache {
        Some(cache) => cache_rows(cache, taken),
        None => Ok((Vec::new(), Vec::new())),
    })?;
    Ok((Index::build(loaded.parsed, &loaded.pending), loaded.roots))
}

/// The index for the current state of every place: the last one while it is fresh enough.
pub fn current(inputs: &Inputs) -> Result<Arc<Built>, String> {
    let fresh = |b: &Arc<Built>| b.at.elapsed() < MIN_AGE || stats_sources::revision(inputs).is_ok_and(|r| r == b.revision);
    let cached = SLOT.lock().map_err(|_| "Statistics lock poisoned")?.clone();
    if let Some(b) = cached.filter(fresh) {
        return Ok(b);
    }
    let _build = BUILD.lock().map_err(|_| "Statistics lock poisoned")?;
    let cached = SLOT.lock().map_err(|_| "Statistics lock poisoned")?.clone();
    if let Some(b) = cached.filter(fresh) {
        return Ok(b);
    }
    // read the revision first: a write during the build makes the next call rebuild
    let revision = stats_sources::revision(inputs)?;
    let (index, roots) = load(inputs)?;
    let built = Arc::new(Built { index, roots, revision, at: Instant::now(), gen: GEN.fetch_add(1, Ordering::AcqRel) + 1 });
    *SLOT.lock().map_err(|_| "Statistics lock poisoned")? = Some(built.clone());
    Ok(built)
}

/// The Folders list, and the Catalog's folders once an index knows them.
fn library(runtime: &Path, built: Option<&Built>) -> Library {
    let config = crate::settings::read_key(runtime, "immage.library")
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or_default();
    let paths = |key: &str| {
        config[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(String::from))
            .collect::<Vec<_>>()
    };
    let mut roots = paths("folders");
    for root in built.map_or(&[][..], |b| b.roots.as_slice()) {
        if !roots.contains(root) {
            roots.push(root.clone());
        }
    }
    Library { roots, hidden: paths("hidden") }
}

/// The revision of every place now (stats_sources::revision).
fn revision_now(app: &AppHandle) -> Result<String, String> {
    let state = app.state::<AppState>();
    let cache = state.catalog_index.clone();
    let inputs = Inputs { runtime: &state.runtime, cache: cache.as_deref(), overrides: state.mirror.snapshot() };
    stats_sources::revision(&inputs)
}

fn watch(app: &AppHandle) {
    mark_stats_active();
    if WATCHING.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut last = revision_now(&app).unwrap_or_default();
        loop {
            std::thread::sleep(Duration::from_secs(2));
            // Pause polling when Statistics has been idle, and yield to foreground
            // photo/folder work while the user is actively interacting.
            if now_secs().saturating_sub(LAST_ACTIVITY.load(Ordering::Relaxed)) > WATCH_IDLE_SECS {
                continue;
            }
            if app.state::<AppState>().tagged.quiet_for() < Duration::from_secs(2) {
                continue;
            }
            if let Ok(now) = revision_now(&app) {
                if now != last {
                    last = now;
                    let _ = app.emit("stats_dirty", ());
                }
            }
        }
    });
}

/// `library`: the photos known in the whole library; `indexed` and `unindexed`: those of the chosen folder and dates.
fn coverage_state(no_roots: bool, library: u32, indexed: u32, unindexed: u32, pending: u32, paused: bool) -> CoverageState {
    if no_roots {
        CoverageState::NoRoots
    } else if library == 0 && indexed == 0 && unindexed == 0 {
        CoverageState::Empty
    } else if paused && (pending > 0 || unindexed > 0) {
        CoverageState::Paused
    } else if pending > 0 || unindexed > 0 {
        CoverageState::Indexing
    } else {
        CoverageState::Ready
    }
}

fn coverage(app: &AppHandle, built: Option<&Built>, scoped: Option<&stats::Scoped>, lib: &Library) -> Coverage {
    let state = app.state::<AppState>();
    let paused = state.analysis_queue.status().paused;
    let pending = state.search_analysis.status(paused).pending.unwrap_or(0);
    let (indexed, total, per_folder) = match (built, scoped) {
        (Some(b), Some(s)) => stats::scope_counts(&b.index, s),
        _ => state
            .catalog_index
            .as_ref()
            .and_then(|c| c.counts().ok())
            .map_or((0, 0, vec![]), |c| (c.metadata as u32, c.variants as u32, vec![])),
    };
    let mut pending_roots: Vec<PendingRoot> = match built {
        Some(b) => lib
            .roots
            .iter()
            .map(|root| PendingRoot {
                folder: root.clone(),
                pending: per_folder
                    .iter()
                    .filter(|(f, _)| stats::folder_under(&b.index, *f, root))
                    .map(|(_, n)| n)
                    .sum(),
            })
            .filter(|r| r.pending > 0)
            .collect(),
        None => vec![],
    };
    pending_roots.sort_by(|a, b| b.pending.cmp(&a.pending).then(a.folder.cmp(&b.folder)));
    pending_roots.truncate(5);
    let unindexed = total.saturating_sub(indexed);
    let library = built.map_or(total, |b| (b.index.rows.len() as u32) + b.index.unindexed.iter().map(|(_, n)| n).sum::<u32>());
    let state = coverage_state(lib.roots.is_empty(), library, indexed, unindexed, pending, paused);
    Coverage {
        indexed,
        total: (!lib.roots.is_empty()).then_some(total),
        pending,
        roots: lib.roots.len() as u32,
        pending_roots,
        paused,
        max_age_sec: built.map_or(0, |b| b.at.elapsed().as_secs() as u32),
        state,
    }
}

struct Ctx {
    built: Arc<Built>,
    lib: Library,
    tagged: crate::engine::Tagged,
}
fn context(app: &AppHandle) -> Result<Ctx, String> {
    let state = app.state::<AppState>();
    let cache = state.catalog_index.clone();
    let inputs = Inputs { runtime: &state.runtime, cache: cache.as_deref(), overrides: state.mirror.snapshot() };
    watch(app);
    let built = current(&inputs)?;
    let lib = library(&state.runtime, Some(&built));
    Ok(Ctx { built, lib, tagged: state.tagged.clone() })
}

fn hash_request(req: &StatsRequest, lib: &Library) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut r = req.clone();
    r.etag = None;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_string(&r).unwrap_or_default().hash(&mut h);
    lib.roots.hash(&mut h);
    lib.hidden.hash(&mut h);
    h.finish()
}

#[derive(Serialize, Deserialize)]
struct Cursor {
    scope: StatsScope,
    filter: StatsFilter,
    offset: usize,
    gen: u64,
}

fn answer(app: &AppHandle, req: StatsRequest) -> Result<StatsReply, String> {
    let cx = context(app)?;
    let etag = format!("{}-{:x}", cx.built.gen, hash_request(&req, &cx.lib));
    if req.etag.as_deref() == Some(etag.as_str()) {
        return Ok(StatsReply::NotModified(NotModified { not_modified: true }));
    }
    let scoped = stats::resolve_scope(&cx.built.index, &req.scope, &cx.lib)?;
    let q = Query::new(&cx.built.index, &scoped, &req.filter);
    let id = |path: &str| cx.tagged.cached_photo(path, 0).to_string();
    let photos = Photos { index: &cx.built.index, id: &id };
    let s = stats::snapshot(&q, &photos, &stats::Wanted { sections: &req.sections, places: req.places.clone() });
    let mut top = s.top;
    if let Some(t) = top.as_mut() {
        if t.items.len() < t.total as usize {
            t.page.next = encode(&Cursor { scope: req.scope.clone(), filter: req.filter.clone(), offset: t.items.len(), gen: cx.built.gen })?.into();
        }
    }
    Ok(StatsReply::Full(Box::new(StatsResponse {
        etag,
        generated_at: chrono::Utc::now().to_rfc3339(),
        coverage: coverage(app, Some(&cx.built), Some(&scoped), &cx.lib),
        defs: stats::defs(),
        overview: s.overview,
        cameras: s.cameras,
        lenses: s.lenses,
        exposure: s.exposure,
        time: s.time,
        places: s.places,
        top,
    })))
}
fn encode(c: &Cursor) -> Result<String, String> {
    serde_json::to_string(c).map_err(|e| e.to_string())
}

/// The statistics of a scope under a filter. `sections` picks the blocks; an
/// etag still current answers `{ notModified: true }`.
#[tauri::command]
#[specta::specta]
pub async fn stats_query(app: AppHandle, req: StatsRequest) -> Result<StatsReply, String> {
    tauri::async_runtime::spawn_blocking(move || answer(&app, req))
        .await
        .map_err(|e| e.to_string())?
}

/// One map cell's side panel.
#[tauri::command]
#[specta::specta]
pub async fn stats_place(app: AppHandle, key: String, filter: StatsFilter, scope: StatsScope) -> Result<PlaceDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cx = context(&app)?;
        let scoped = stats::resolve_scope(&cx.built.index, &scope, &cx.lib)?;
        let q = Query::new(&cx.built.index, &scoped, &filter);
        let id = |path: &str| cx.tagged.cached_photo(path, 0).to_string();
        stats::place_detail(&q, &Photos { index: &cx.built.index, id: &id }, &key)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The next page of top images from a cursor `stats_query` or this command gave.
#[tauri::command]
#[specta::specta]
pub async fn stats_top_page(app: AppHandle, cursor: String) -> Result<TopPageReply, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let c: Cursor = serde_json::from_str(&cursor).map_err(|_| "Invalid statistics cursor")?;
        let cx = context(&app)?;
        if cx.built.gen != c.gen {
            return Err("stats-changed: the statistics changed; reload them".into());
        }
        let scoped = stats::resolve_scope(&cx.built.index, &c.scope, &cx.lib)?;
        let q = Query::new(&cx.built.index, &scoped, &c.filter);
        let (total, rows) = stats::top_rows(&q, c.offset, stats::TOP_PAGE);
        let id = |path: &str| cx.tagged.cached_photo(path, 0).to_string();
        let photos = Photos { index: &cx.built.index, id: &id };
        let offset = c.offset.saturating_add(rows.len());
        let next = if offset < total as usize && !rows.is_empty() {
            Some(encode(&Cursor { offset, ..c })?)
        } else {
            None
        };
        Ok(TopPageReply { items: rows.iter().map(|i| photos.get(*i)).collect(), next })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Handles of every photo the scope and filter match, for "Open N in grid".
#[tauri::command]
#[specta::specta]
pub async fn stats_open_in_grid(app: AppHandle, scope: StatsScope, filter: StatsFilter) -> Result<GridIds, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cx = context(&app)?;
        let scoped = stats::resolve_scope(&cx.built.index, &scope, &cx.lib)?;
        let q = Query::new(&cx.built.index, &scoped, &filter);
        let (rows, complete) = stats::grid_rows(&q, GRID_CAP);
        let ids = rows
            .iter()
            .map(|i| cx.tagged.cached_photo(&cx.built.index.rows[*i as usize].path, 0).to_string())
            .collect();
        Ok(GridIds { ids, complete })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The grid rows for handles `stats_open_in_grid` gave: the same `LibraryImage` rows local search
/// returns, built from the cache's stored metadata, so the grid and the photo-open path treat them
/// alike (the handle stays the row's `imgid`; opening it imports the photo and reads its sidecar).
/// Handles the session does not know, and photos the cache has no metadata for, are left out.
pub fn grid_entries(
    cache: Option<&CatalogIndex>,
    ids: &[String],
    resolve: &dyn Fn(i64) -> Option<crate::library_ids::Photo>,
    index: Option<&Index>,
    accel_root: Option<&Path>,
) -> Result<Vec<LibraryImage>, String> {
    if ids.len() > GRID_CAP {
        return Err(format!("Too many photos for the grid ({} > {GRID_CAP})", ids.len()));
    }
    let known: Vec<(i64, crate::library_ids::Photo)> = ids
        .iter()
        .filter_map(|id| id.parse::<i64>().ok())
        .filter_map(|id| resolve(id).filter(|p| p.version == 0).map(|p| (id, p)))
        .collect();
    let paths: Vec<&str> = known.iter().map(|(_, p)| p.path.as_str()).collect();
    let metadata = match cache {
        Some(c) => c.original_metadata(&paths)?,
        None => vec![None; paths.len()],
    };
    // a photo of the Catalog or of the Accelerator's copy the cache has no row for: its row in the index
    let wanted: std::collections::HashSet<&str> =
        paths.iter().zip(&metadata).filter(|(_, m)| m.is_none()).map(|(p, _)| *p).collect();
    let rows: std::collections::HashMap<&str, &stats::Row> = match index {
        Some(i) if !wanted.is_empty() => i.rows.iter().filter(|r| wanted.contains(&*r.path)).map(|r| (&*r.path, r)).collect(),
        _ => Default::default(),
    };
    Ok(known
        .iter()
        .zip(metadata)
        .filter_map(|((id, photo), raw)| {
            let mut image = match raw {
                Some(raw) => crate::local_search::cached_image(&raw, &photo.path, 0)?,
                None => index_image(index?, rows.get(photo.path.as_str())?)?,
            };
            image.imgid = *id;
            if accel_root.is_some_and(|root| Path::new(&image.path).starts_with(root)) {
                image.morfphoto_preview = Some(true);
            }
            Some(image)
        })
        .collect())
}

/// A grid row from what the index holds of a photo: enough for the grid's badges, sort and info line;
/// opening the photo reads the rest from the file and its sidecar, as for any search hit.
fn index_image(index: &Index, row: &stats::Row) -> Option<LibraryImage> {
    let path = std::path::Path::new(&*row.path);
    let filename = path.file_name()?.to_str()?.to_string();
    let name = |list: &[String], i: usize| list.get(i).cloned().unwrap_or_default();
    let num = |v: f32| serde_json::Number::from_f64(f64::from(v)).unwrap_or_else(|| serde_json::Number::from(0));
    let datetime = if row.dated() {
        chrono::DateTime::from_timestamp(row.taken, 0).map(|t| t.format("%Y:%m:%d %H:%M:%S").to_string()).unwrap_or_default()
    } else {
        String::new()
    };
    Some(LibraryImage {
        imgid: 0,
        media_kind: None,
        video_fingerprint: None,
        path: row.path.to_string(),
        filename,
        derived_from: None,
        rating: row.rating,
        rejected: row.rejected,
        labels: u32::from(row.labels),
        edited: row.edited,
        width: row.width,
        height: row.height,
        location: None,
        exif: crate::bindings::MetaExif {
            maker: name(&index.makers, row.maker as usize),
            model: index.bodies.get(row.body as usize).map(|b| b.model.clone()).unwrap_or_default(),
            lens: name(&index.lenses, row.lens as usize),
            body_serial: String::new(),
            exposure: num(row.shutter),
            aperture: num(row.aperture),
            iso: num(row.iso),
            focal_length: num(row.focal),
            exposure_bias: serde_json::Number::from(0),
            focus_distance: serde_json::Number::from(0),
            crop_factor: serde_json::Number::from(0),
            white_balance: String::new(),
            flash: String::new(),
            exposure_program: String::new(),
            metering_mode: String::new(),
            file_width: 0,
            file_height: 0,
            sensor_width: 0,
            sensor_height: 0,
            datetime,
            capture_time_raw: String::new(),
            capture_offset: String::new(),
            file_datetime: String::new(),
        },
        metadata: None,
        version_name: None,
        keywords: Vec::new(),
        version: 0,
        copy: false,
        morfphoto_preview: None,
        metadata_incomplete: None,
        metadata_incomplete_fields: None,
    })
}

/// The grid's entries for handles from `stats_open_in_grid` (at most 20,000).
#[tauri::command]
#[specta::specta]
pub async fn stats_grid_entries(app: AppHandle, ids: Vec<String>) -> Result<Vec<LibraryImage>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let cache = state.catalog_index.clone();
        let tagged = state.tagged.clone();
        let accel_root = crate::morf_photo::load(&state.runtime).local_copy_root();
        let built = SLOT.lock().map_err(|_| "Statistics lock poisoned")?.clone();
        grid_entries(
            cache.as_deref(),
            &ids,
            &|id| tagged.known_photo(id),
            built.as_ref().map(|b| &b.index),
            accel_root.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Cheap and polled while indexing: library-wide counts without building the index.
#[tauri::command]
#[specta::specta]
pub async fn stats_coverage(app: AppHandle) -> Result<Coverage, String> {
    mark_stats_active();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let built = SLOT.lock().map_err(|_| "Statistics lock poisoned")?.clone();
        let lib = library(&state.runtime, built.as_deref());
        let scoped = built.as_ref().and_then(|b| stats::resolve_scope(&b.index, &StatsScope::Library, &lib).ok());
        Ok(coverage(&app, built.as_deref(), scoped.as_ref(), &lib))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_choice_with_no_photos_is_not_a_library_that_was_never_read() {
        assert!(matches!(coverage_state(true, 0, 0, 0, 0, false), CoverageState::NoRoots));
        assert!(matches!(coverage_state(false, 0, 0, 0, 3, false), CoverageState::Empty));
        // dates or a folder without photos, in a library that has some
        assert!(matches!(coverage_state(false, 40, 0, 0, 0, false), CoverageState::Ready));
        assert!(matches!(coverage_state(false, 40, 0, 0, 3, false), CoverageState::Indexing));
        assert!(matches!(coverage_state(false, 40, 0, 0, 3, true), CoverageState::Paused));
        assert!(matches!(coverage_state(false, 40, 40, 0, 0, false), CoverageState::Ready));
    }
}
