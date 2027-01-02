// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// a windowed program on Windows: without it Windows starts the app with a
// console window of its own. debug builds keep theirs, for the log
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cache;
mod handoff;
mod stall_watch;
mod catalog_index;
mod search_analysis;
mod search_discovery;
mod library_ids;
mod analysis_queue;
mod analysis_image;
mod catalog_meta;
mod catalog_meta_iso;
mod catalog_meta_tiff;
mod catalog_meta_xmp;
mod faces_cluster;
mod faces_cmds;
#[allow(dead_code)] // closed eyes for Find and the cull ranking: not wired up yet
mod faces_culling;
mod faces_detect;
mod faces_doubt;
#[allow(dead_code)] // closed eyes for Find and the cull ranking: not wired up yet
mod faces_eyes;
mod faces_feed;
mod faces_models;
mod faces_service;
mod edited_thumbs;
mod morf_faces;
mod people;
mod faces_store;
mod tags_health;
mod clip_models;
mod packs;
mod analysis_settings;
mod pack_cmds;
mod clip_providers;
mod clip_text;
mod clip_image;
mod clip_infer;
mod search_cmds;
mod camera_names;
mod search_filters;
mod local_search;
mod local_search_cmds;
mod find_facets;
mod index_query;
mod mirror_notes;
mod mirror_overrides;
mod mirror_query;
mod map_tiles;
mod place_names;
mod trip_export;
mod trip_mp4;
mod map_search;
mod engine;
mod immich_search;
mod immich_upload;
mod listing;
mod plugins;
mod perf_trace;
mod frame_output;
mod resources;
mod memory_budget;
mod settings;
#[cfg(target_os = "linux")]
mod scale;
mod quit;
#[cfg(target_os = "linux")]
mod renderer;
#[cfg(target_os = "linux")]
mod pinch;
mod pinch_math;
mod volumes;
mod catalog_db;
mod catalog_migrate_cache;
mod catalog_settings;
mod catalog_sources;
mod catalog_scan;
mod catalog_cmds;
mod catalog_container;
mod catalog_tree;
mod catalog_meta_job;
mod catalog_stats;
mod stats;
mod stats_cmds;
mod stats_sources;
mod typed_stats;
mod catalog_relink;
mod typed_catalog;
mod scrub;
mod support_bundle;
mod backup;
mod books;
mod books_layout;
mod books_cmds;
mod books_mcp;
mod books_pictures;
mod books_media;
mod books_insight;
mod books_smart;
mod books_analysis;
mod books_render;
mod books_proof;
mod books_pdf;
mod books_export;
mod books_blurb;
mod books_chat;
mod film_packs;
mod model_dirs;
mod cli;
mod cli_js;
mod cli_process;
mod mcp;
mod mcp_window;
mod instance_lock;
mod keyword_suggest;
mod assistant_clients;
mod assistant_link;
mod assistant_window;
mod bindings;
mod typed_app;
mod typed_edit;
mod typed_export;
mod typed_library;
mod typed_session;
mod session_cmds;
mod library_cmds;
mod camera;
mod capture_file;
mod om_capture;
mod export_cmds;
mod move_cmds;
mod immich_cmds;
mod morf_mirror;
mod morf_photo;
mod morf_photo_cmds;
mod print_cmds;
mod edit_cmds;
mod ai_cmds;
mod cull_measure;
mod cull_faces;
mod cull_eyes;
mod cull_subject;
mod cull_features;
mod cull_group;
mod cull_plan;
mod cull_learn;
mod cull_learn_log;
mod cull_review;
mod cull_store;
mod cull_apply;
mod cull_prepare;
mod cull_queue;
mod cull_cmds;
mod app_cmds;
mod video;
mod video_metadata;
mod video_transport;

use cache::Caches;
use engine::{BaseCancel, Engine, RenderCancel, RequestError, RequestPhase, Tagged, Timing};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use serde_json::Value;
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
#[cfg(target_os = "linux")]
use crate::session_cmds::shm_frame;
use crate::library_cmds::launch_path;
use crate::library_cmds::Launch;
use crate::app_cmds::supervise;

struct AppState {
    // disposable local search metadata; darktable's catalog remains in-memory
    catalog_index: Option<Arc<catalog_index::CatalogIndex>>,
    // the local copy of the morfPhoto catalog; its sync thread owns the file
    mirror: Arc<morf_mirror::Mirror>,
    // edited photos' thumbnails, to and from the Accelerator; its thread uploads
    edited_thumbs: Arc<edited_thumbs::EditedThumbs>,
    analysis_queue: Arc<analysis_queue::AnalysisQueue>,
    search_analysis: search_analysis::Control,
    search_clear_lock: Mutex<()>,
    local_search_requests: Arc<local_search_cmds::Requests>,
    clip_models: Arc<clip_models::Models>,
    clip_providers: Arc<clip_providers::ProbeCache>,
    // engine(), not this directly
    engine: perf_trace::TracedMutex<Engine>,
    // reaches the engine while a request holds it
    base_cancel: BaseCancel,
    render_cancel: RenderCancel,
    frame_path: PathBuf,
    // thumbnails, folder imports and background exports, which go to the
    // engine without engine()
    tagged: Tagged,
    // export_images' running jobs, which export_cancel stops
    export_cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    // the file names export_images' running jobs have given out
    export_claims: export_cmds::ExportClaims,
    // move_files' running jobs, which move_cancel stops
    move_cancels: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    presets_path: PathBuf,
    preview_path: PathBuf,
    range_path: PathBuf,
    denoise_path: PathBuf,
    looks_dir: PathBuf,
    // looks the user imported, beside the shipped ones (look_import)
    user_looks_dir: PathBuf,
    models_dir: PathBuf,
    // the folder being read; an older open_folder stops when it changes
    folder_token: AtomicU64,
    // Preferences' performance overlay: renders collect darktable's per-module
    // timings while it is on, and its reports are written to perf_dir
    perf_on: AtomicBool,
    perf_last: Mutex<Vec<Timing>>,
    perf_by_request: Mutex<HashMap<u64, Vec<Timing>>>,
    perf_modules_dropped: AtomicU64,
    perf_dir: PathBuf,
    // the page's AI Denoise prepares, by photo, for aidenoise_cancel; held
    // only to read or change the map
    plane_cancels: Mutex<HashMap<i64, Arc<AtomicBool>>>,
    runtime: PathBuf,
    // darktable's resource level the engine started with (a respawn reads it again)
    resource_level: Mutex<String>,
    // whether the engine started with its edits on the GPU
    gpu_edits: AtomicBool,
    // the engine's connection, for restart and its state events
    engine_link: Arc<engine::Link>,
    // Drop after Engine so it cannot still be writing into this directory.
    _frame_output: Arc<frame_output::FrameOutput>,
}

impl AppState {
    // the engine for requests its main loop serves, one at a time. request()
    // is the one to use for a single request; this is for a few in a row on
    // the open photo, which import nothing. LOCK ORDER: the Engine mutex is
    // never taken with a photo's import gate held, nor the gate under it
    // (Tagged::resolve)
    fn engine(&self, operation: &'static str) -> perf_trace::Guard<'_, Engine> {
        let mut guard = blocking(|| self.engine.lock(operation, None));
        guard.set_operation(operation);
        guard
    }

    // one request its main loop serves. its cached photos are imported first,
    // without the engine lock (Tagged::resolve), so nothing waits for the
    // lock behind a slow share's import. waiting for the lock, and the
    // request, give up their async worker (blocking), so a queue of them
    // cannot stall every other command. the ids' bookkeeping follows the
    // engine's order, under the lock; the search cache's SQLite update runs
    // once it is let go. a respawn between the import and the lock imports
    // again, twice at most; nothing has been sent by then
    fn request(&self, operation: &'static str, req: Value) -> Result<Value, String> {
        self.request_then(operation, req, Ok)
    }

    // request(), with `then` run on the reply while the lock is still held:
    // for a reply whose output file the next request would overwrite. an
    // import that met a respawn waits for it (the respawn holds the lock)
    // and imports again
    fn request_then<T>(&self, operation: &'static str, req: Value,
                       then: impl FnOnce(Value) -> Result<T, String>) -> Result<T, String> {
        self.request_in_epoch(operation, req, None, then)
    }

    fn request_in_epoch<T>(&self, operation: &'static str, req: Value, epoch: Option<u64>,
                           then: impl FnOnce(Value) -> Result<T, String>) -> Result<T, String> {
        self.request_in_epoch_phased(operation, req, epoch, None, then)
            .map_err(String::from)
    }

    // `identity` is the exact path+version for geotag requests. Resolve may
    // import under the photo gate before taking the engine mutex; the phased
    // request then resolves the stable handle again after the epoch check,
    // while the engine mutex is held. No import gate is taken under that
    // mutex, and index/mirror work still happens after it is released.
    pub(crate) fn request_in_epoch_phased<T>(
        &self,
        operation: &'static str,
        req: Value,
        epoch: Option<u64>,
        identity: Option<crate::library_ids::Photo>,
        then: impl FnOnce(Value) -> Result<T, String>,
    ) -> Result<T, RequestError> {
        if identity.is_some() && epoch.is_none() {
            return Err(RequestError::new(
                RequestPhase::Identity,
                "exact photo identity requires an engine epoch",
            ));
        }
        blocking(|| {
            let mut then = Some(then);
            for attempt in 0..3 {
                match self.tagged.resolve_phased(&req, identity.as_ref()) {
                    Err(e) if attempt < 2 && identity.is_none() && matches!(
                        e.phase(),
                        RequestPhase::ResolveRestart | RequestPhase::Epoch
                    ) => {
                        drop(self.engine.lock(operation, None));
                        continue;
                    }
                    Err(e) => return Err(e),
                    Ok(()) => {}
                }
                let asked = Instant::now();
                let mut engine = self.engine.lock(operation, None);
                if epoch.is_some_and(|expected| expected != engine.epoch()) {
                    return Err(RequestError::new(RequestPhase::Epoch, "engine restarted"));
                }
                engine.set_operation(operation);
                let waited = asked.elapsed();
                let result = engine.request_unsettled_phased(req.clone(), identity.as_ref());
                let link = engine.link();
                let result = result.and_then(|(sent, reply)| {
                    let affected = link.note_ids(&sent, &reply);
                    let out = then.take().expect("run once")(reply)
                        .map_err(|error| RequestError::new(RequestPhase::Callback, error))?;
                    Ok((affected, out))
                });
                let log = engine.log_sink();
                drop(engine);
                let held = asked.elapsed() - waited;
                if waited > SLOW_LOCK || held > SLOW_LOCK {
                    log.note(&format!("[immage] {operation}: waited {} ms for the engine, then {} ms",
                                      waited.as_millis(), held.as_millis()));
                }
                match result {
                    Ok((affected, out)) => {
                        link.update_catalog_index(affected);
                        return Ok(out);
                    }
                    Err(e) if e.phase() == RequestPhase::NeedsImport => continue,
                    Err(e) => return Err(e),
                }
            }
            Err(RequestError::new(
                RequestPhase::Resolve,
                "the photo is no longer available to the engine; open its folder again",
            ))
        })
    }
}

// an engine lock wait or request this long is noted in engine.log
const SLOW_LOCK: Duration = Duration::from_secs(1);

// runs `f`, which blocks, without holding up the async runtime: on one of
// its workers, tokio first hands the worker's other tasks to another
// thread (block_in_place). elsewhere `f` just runs
pub(crate) fn blocking<T>(f: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(h) if h.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => tokio::task::block_in_place(f),
        _ => f(),
    }
}

// the checkout this app is built from: the dev build runs the engine from
// its build/ tree, and keeps runtime state there too
fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

// Linux: the folder holding the web extension for shared-memory frames
// (webext/frames.c), built by build_appimage.sh: in the bundle's
// resources, or in a dev build the checkout's. none, and frames come
// through Tauri's reply
#[cfg(target_os = "linux")]
fn webext_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let dir = if cfg!(debug_assertions) {
        repo_root().join("app/src-tauri/resources/webext")
    } else {
        app.path().resource_dir().ok()?.join("webext")
    };
    dir.join("libimmage-frames.so").is_file().then_some(dir)
}

// workers for Tauri's async runtime. most commands are async and wait for
// the engine on the std mutex inside AppState::engine, which parks the
// worker running them: with only one worker per core, as Tauri's default
// runtime has, a slow request (a save, a large open) with a few commands
// queued behind it would park every worker, and commands that never touch
// the engine (folder listings, thumbnails from the cache, Immich) would wait
// too. the margin covers the engine commands the page has in flight at once.
// the runtime lives until the process exits, as Tauri's own default does
// (a static it never drops), so shutdown is unchanged
const ENGINE_WAITERS: usize = 8;

fn async_workers(cores: usize) -> usize {
    cores.max(1) + ENGINE_WAITERS
}

fn defer_window_creation(context: &mut tauri::Context<tauri::Wry>) {
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
}

// where a release keeps its data, as Tauri's app_data_dir gives it, for the
// code that runs before Tauri or without it. a dev build keeps it in build/
pub(crate) fn runtime_dir(identifier: &str) -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        return Some(repo_root().join("build/app-runtime"));
    }
    let var = |name| std::env::var_os(name).map(PathBuf::from).filter(|p| p.is_absolute());
    let data = if cfg!(target_os = "windows") {
        var("APPDATA")
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|h| h.join("Library/Application Support"))
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local/share")))
    };
    data.map(|d| d.join(identifier))
}

// what comes with the app: the engine, the shipped looks and, in the data
// folder, the AI models. a dev build uses the checkout's
pub(crate) struct Places {
    pub engine: PathBuf,
    pub looks: PathBuf,
    pub models: PathBuf,
}

fn places(resources: &std::path::Path, data: &std::path::Path) -> Places {
    let exe = format!("darktable-engine{}", std::env::consts::EXE_SUFFIX);
    let (engine, looks, models) = if cfg!(debug_assertions) {
        let root = repo_root();
        (root.join("build/bin").join(exe), root.join("app/looks"), root.join("build/ai-models"))
    } else {
        (resources.join("darktable/bin").join(exe), resources.join("looks"), model_dirs::darktable(data))
    };
    Places { engine: std::env::var_os("DT_ENGINE_BIN").map(PathBuf::from).unwrap_or(engine), looks, models }
}

// WebKit's web process inherits this limit. With NVIDIA's driver, pictures
// WebKit painted on the GPU leaked sync_file descriptors (the driver's
// eglWaitSync), and at a desktop launch's soft limit of 1024 the web process
// ran out and the window stopped responding. renderer.rs paints them on the CPU
// there; the hard limit is headroom for anything that still leaks.
#[cfg(target_os = "linux")]
fn raise_fd_limit() {
    let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
    // SAFETY: getrlimit and setrlimit only read and write the struct passed
    unsafe {
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) == 0 && limit.rlim_cur < limit.rlim_max {
            limit.rlim_cur = limit.rlim_max;
            libc::setrlimit(libc::RLIMIT_NOFILE, &limit);
        }
    }
}

fn main() {
    let mut context = tauri::generate_context!();
    // the command line ends here, with no window, webview or engine
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if cli::wanted(&args) {
        std::process::exit(cli::run(&args, runtime_dir(&context.config().identifier), &|data| {
            tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default())
                .map(|res| places(&res, data)).map_err(|e| e.to_string())
        }));
    }
    // the first argument naming a file or folder; macOS adds -psn_... to apps it starts
    // the AppImage's AppRun moves to its own folder; a relative path is the caller's
    let caller = PathBuf::from(std::env::var_os("IMMAGE_CWD").unwrap_or_default());
    let arg = args.iter()
        .filter(|a| !a.to_string_lossy().starts_with('-'))
        .find_map(|a| launch_path(&caller.join(a)));
    // on Linux, hand off to an already-running Immage before starting GTK,
    // Tokio or any plugin. If none is listening yet (first start, relaunch, or
    // a simultaneous start still binding), setup retries with app.lock below.
    #[cfg(target_os = "linux")]
    if let Some(rt) = runtime_dir(&context.config().identifier) {
        if handoff::send(&rt, arg.as_deref()) {
            std::process::exit(0);
        }
    }
    // before GTK and WebKit start, and before any other thread
    #[cfg(target_os = "linux")]
    raise_fd_limit();
    #[cfg(target_os = "linux")]
    renderer::init(&context.config().identifier).expect("cannot select the webview renderer");
    // Tauri otherwise creates configured windows before setup. Wait until the
    // app state and settings store are registered before their pages can call
    // commands. Linux also needs its frame extension installed before build.
    defer_window_creation(&mut context);
    // after renderer::init, which needs to run before any other thread
    let runtime = Box::leak(Box::new(
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(async_workers(std::thread::available_parallelism().map_or(4, |n| n.get())))
            .enable_all()
            .build()
            .expect("cannot start the async runtime"),
    ));
    tauri::async_runtime::set(runtime.handle().clone());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin({
            let updater = tauri_plugin_updater::Builder::new();
            // NSIS /D must be last and unquoted, including paths with spaces.
            // Pin updates to the running installation when both scopes exist.
            #[cfg(target_os = "windows")]
            let updater = match std::env::current_exe() {
                Ok(exe) => match exe.parent() {
                    Some(dir) => updater.installer_arg(format!("/D={}", dir.display())),
                    None => updater,
                },
                Err(_) => updater,
            };
            updater.build()
        })
        .plugin(tauri_plugin_process::init())
        // the main window opens as it was last closed. not its visibility, which
        // the splash sets (Splash.tsx), nor full screen, which only Full Screen
        // Preview enters
        .plugin(tauri_plugin_window_state::Builder::new()
            .with_state_flags(tauri_plugin_window_state::StateFlags::SIZE
                | tauri_plugin_window_state::StateFlags::POSITION
                | tauri_plugin_window_state::StateFlags::MAXIMIZED)
            .with_denylist(&["splash"])
            .build())
        // its own catalog, thumbnails and Immich key, apart from the standalone importer's
        .plugin(tauri_plugin_immporter::init(tauri_plugin_immporter::Config {
            data_subdir: Some("immporter".into()),
            keychain_from: None,
            source_answering: Some(volumes::answering),
            #[cfg(target_os = "linux")]
            start_camera_monitor: Some(volumes::start_camera_monitor),
        }))
        .manage(Launch(Mutex::new(arg)))
        // custom items reach the page by id; predefined ones act natively
        .on_menu_event(|app, event| {
            // Quit does not depend on the page answering
            if event.id().as_ref() == "quit" {
                quit::ask(app);
                return;
            }
            let _ = app.emit("menu", event.id().as_ref());
        })
        .manage(quit::Quit::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                quit::page_loading(webview.app_handle());
            }
        })
        .setup(|app| {
            memory_budget::watch(app.handle().clone());
            // a dev build runs the engine from the checkout's build/ tree; a
            // bundled app carries its own (scripts/bundle_engine.py) and keeps
            // the engine's config and cache in its data folder
            let res = if cfg!(debug_assertions) { PathBuf::new() } else { app.path().resource_dir()? };
            // GUI benchmark reports go with the checkout's benchmarks in a dev build
            let (runtime, perf_dir) = if cfg!(debug_assertions) {
                (repo_root().join("build/app-runtime"), repo_root().join("benchmarking/results/gui"))
            } else {
                let data = app.path().app_data_dir()?;
                (data.clone(), data.join("benchmarks"))
            };
            let Places { engine: bin, looks: looks_dir, models: models_dir } = places(&res, &runtime);
            // one-time move of the old loose files; the engine flags below
            // then read settings.json
            om_capture::trace::init(&runtime);
            // a second Immage on the same data: its engine could not open the
            // database, and it would write the first one's settings over
            // on Linux a photo opened from the desktop starts another Immage:
            // it goes to the one running (handoff.rs). a relaunch's old one
            // refuses it, and this one waits for the lock as before; a
            // simultaneous start retries handoff until the first binds app.sock
            let only = instance_lock::try_only_app(&runtime).or_else(|()| {
                let path = app.state::<Launch>().0.lock().unwrap().clone();
                let deadline = Instant::now() + instance_lock::APP_WAIT;
                loop {
                    if handoff::send(&runtime, path.as_deref()) {
                        std::process::exit(0);
                    }
                    if let Ok(lock) = instance_lock::try_only_app(&runtime) {
                        return Ok(lock);
                    }
                    if Instant::now() >= deadline {
                        return Err(());
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
            });
            match only {
                // where locks do not work, the socket may be another app's
                Ok(lock) if lock.dir().is_none() => { app.manage(lock); }
                Ok(lock) => {
                    app.manage(lock);
                    let handle = app.handle().clone();
                    let listened = handoff::listen(&runtime, move |path| {
                        let handle = handle.clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            if let Some(p) = path.as_deref().and_then(|p| volumes::answering(p).then(|| launch_path(p)).flatten()) {
                                *handle.state::<Launch>().0.lock().unwrap() = Some(p);
                                let _ = handle.emit("launch-file", ());
                            }
                            if let Some(window) = handle.get_webview_window("main") {
                                let _ = window.unminimize();
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        });
                    });
                    if let Err(e) = listened {
                        eprintln!("handoff: {}: {e}", runtime.join(handoff::FILE).display());
                    }
                }
                Err(()) => {
                    app.dialog().message(instance_lock::already_open_message(settings::read_key(&runtime, "immage.language")))
                        .title("Immage").kind(MessageDialogKind::Info).show(|_| std::process::exit(1));
                    return Ok(());
                }
            }
            // before anything is read from the folder, and until the process
            // ends: a restore from the command line needs it to itself
            match instance_lock::for_app(&runtime) {
                Ok(lock) => { app.manage(lock); }
                // no window exists yet whose closing would end the app
                Err(()) => {
                    app.dialog().message(instance_lock::busy_message(settings::read_key(&runtime, "immage.language")))
                        .title("Immage").kind(MessageDialogKind::Warning).show(|_| std::process::exit(1));
                    return Ok(());
                }
            }
            if let Err(e) = model_dirs::migrate(&runtime, &models_dir) {
                eprintln!("models: cannot move a model folder into {}: {e}", model_dirs::root(&runtime).display());
            }
            let settings = settings::Settings::load(&runtime);
            if let Err(e) = settings.migrate() {
                eprintln!("settings: cannot move the old preference files: {e}");
            }
            let startup_excluded = catalog_settings::effective_excluded(&settings);
            let startup_accel = catalog_container::accelerator_root(&runtime);
            app.manage(settings);
            let catalog_db = match catalog_db::CatalogDb::open_or_recover(&runtime.join(catalog_db::FILE)) {
                Ok((db, recovered)) => {
                    if recovered {
                        eprintln!("catalog: recovered from corrupt database; rebuilding from settings");
                    }
                    let shared = Arc::new(db);
                    catalog_cmds::share_db(shared.clone());
                    Some(shared)
                }
                Err(e) => {
                    eprintln!("catalog / local search disabled for this session: {e}");
                    None
                }
            };
            let catalog_index = catalog_db
                .as_ref()
                .map(|db| Arc::new(catalog_index::CatalogIndex::from_catalog(db.clone(), startup_excluded.clone(), startup_accel.clone())));
            let resource_level = engine::resource_level(&runtime);
            let gpu_edits = engine::gpu_edits(&runtime);
            let engine = Engine::spawn(&bin, &runtime, &models_dir)
                .map_err(|e| format!("cannot start {}: {e}", bin.display()))?;
            // after the spawn, which may start engine.log afresh
            stall_watch::start(app.handle().clone(), runtime.join("engine.log"));
            engine.set_catalog_index(catalog_index.clone());
            // books deleted in an earlier run go now; their Undo lasted that run
            books::Store::new(&runtime).empty_trash();
            let analysis_queue = Arc::new(analysis_queue::AnalysisQueue::new(engine::thumb_threads(&runtime) as usize, 256));
            analysis_queue.pause(settings::read_key(&runtime,search_cmds::PAUSED).as_deref()==Some("1"));
            if let Some(db) = catalog_db.clone() {
                let handle = app.handle().clone();
                let rt = runtime.clone();
                let discovery = catalog_index.clone().map(|cache| (cache, analysis_queue.clone(), engine.tagged()));
                tauri::async_runtime::spawn_blocking(move || {
                    let s = handle.state::<settings::Settings>();
                    let accel = catalog_container::accelerator_root(&rt);
                    let added = match catalog_cmds::sync_auto_sources(&db, &s, accel.as_deref()) {
                        Ok(added) => added,
                        Err(e) => {
                            eprintln!("catalog startup sync: {e}");
                            Vec::new()
                        }
                    };
                    let ex = catalog_settings::effective_excluded_resolved(&s);
                    if let Some((cache, _, _)) = discovery.as_ref() {
                        cache.set_excluded(ex.clone());
                    }
                    match catalog_migrate_cache::migrate_legacy_search_cache(&rt, &db, &ex, accel.as_deref()) {
                        Ok(st) if !st.already_done && (st.assets_imported > 0 || st.legacy_deleted) => {
                            eprintln!(
                                "catalog: migrated {} assets, {} variants, {} analyses from search-cache.sqlite",
                                st.assets_imported, st.variants_imported, st.analyses_imported
                            );
                        }
                        Err(e) => eprintln!("catalog legacy cache migration: {e}"),
                        _ => {}
                    }
                    // after the import, whose rows scans and discovery would otherwise make first
                    catalog_cmds::start_auto_scans(&handle, added);
                    if let Some((cache, queue, tagged)) = discovery {
                        search_discovery::submit(&cache, &queue, &rt, None, Arc::new(move || tagged.quiet_for()));
                    }
                });
            }
            let frame_output = Arc::new(frame_output::FrameOutput::new(&runtime));
            let engine_link = engine.link();
            let events = app.handle().clone();
            engine_link.set_events(move |event| { let _ = events.emit("engine-state", event); });
            // listed now, before a download can start: what is removed is an earlier run's
            let left = clip_models::leftovers(&model_dirs::clip(&runtime));
            if !left.is_empty() {
                std::thread::spawn(move || clip_models::remove_leftovers(left));
            }
            let clip_models = Arc::new(clip_models::Models::new(model_dirs::clip(&runtime)));
            // model packs (Preferences > General > AI models): Faces, with its optional eye model
            let faces_models = Arc::new(faces_models::Models::new(model_dirs::faces(&runtime), model_dirs::faces_eyes(&runtime)));
            faces_models.enabled_flag().store(
                analysis_settings::load_faces(&app.state::<settings::Settings>()) && faces_models.installed(),
                std::sync::atomic::Ordering::Release);
            let packs = Arc::new(packs::PackManager::new(vec![faces_models.store()]));
            {
                let events = app.handle().clone();
                packs.set_events(Arc::new(move |event| match event {
                    packs::PackEvent::State(info) => { let _ = events.emit("pack-state", *info); }
                    packs::PackEvent::Progress(progress) => { let _ = events.emit("pack-progress", progress); }
                }));
            }
            let faces_emit: faces_service::Emit = {
                let events = app.handle().clone();
                Arc::new(move |event| match event {
                    faces_service::FacesEvent::Progress(p) => { let _ = events.emit("faces-progress", p); }
                    faces_service::FacesEvent::Changed => { let _ = events.emit("faces-changed", ()); }
                })
            };
            // faces.sqlite and the scan service open on first use, not here (people.rs)
            let people = people::Lazy::new(runtime.join("faces.sqlite"), {
                let (cache, models, queue, engine, output, runtime) =
                    (catalog_index.clone(), faces_models.clone(), analysis_queue.clone(), engine.tagged(), frame_output.clone(), runtime.clone());
                move |store| faces_service::start(cache.clone(), models.clone(), store, queue.clone(), engine.clone(), output.clone(), runtime.clone(), faces_emit.clone())
            });
            app.manage(pack_cmds::AiState { packs, faces: faces_models, people,
                faces_crops: runtime.join("faces-crops"), faces_runtime: runtime.clone(), faces_output: frame_output.clone() });
            let clip_providers = Arc::new(clip_providers::ProbeCache::new());
            // yields to the user's photo work (Tagged::quiet_for); the thread opens the file
            let caches = Caches::new(&app.path().app_cache_dir()?);
            let edited_thumbs = edited_thumbs::EditedThumbs::new(&runtime, caches.thumbs.clone(), caches.morfphoto_offline.clone());
            {
                let (tagged, app) = (engine.tagged(), app.handle().clone());
                edited_thumbs.start(move || tagged.quiet_for(), move |photo, version| {
                    tauri::async_runtime::block_on(library_cmds::idle_thumb(&app, photo, version))
                });
            }
            let mirror = {
                let tagged = engine.tagged();
                morf_mirror::Mirror::start(&runtime, caches.morfphoto_offline.clone(), edited_thumbs.clone(), move || tagged.quiet_for())
            };
            {
                // the sync thread calls this with no lock held
                let events = app.handle().clone();
                mirror.set_events(move |dirs, all| {
                    let _ = events.emit("mirror-changed", serde_json::json!({ "dirs": dirs, "all": all }));
                });
            }
            let search_analysis = search_analysis::start(
                app.handle().clone(),
                catalog_index.clone(),
                clip_models.clone(),
                clip_providers.clone(),
                analysis_queue.clone(),
                engine.tagged(),
                frame_output.clone(),
                runtime.clone(),
            );
            app.manage(AppState {
                mirror,
                edited_thumbs,
                search_analysis,
                catalog_index,
                analysis_queue,
                search_clear_lock: Mutex::new(()),
                local_search_requests: Arc::new(local_search_cmds::Requests::default()),
                clip_models,
                clip_providers,
                base_cancel: engine.base_cancel(),
                render_cancel: engine.render_cancel(),
                tagged: engine.tagged(),
                export_cancels: Mutex::new(HashMap::new()),
                export_claims: Default::default(),
                move_cancels: Mutex::new(HashMap::new()),
                engine: perf_trace::TracedMutex::new(engine),
                frame_path: frame_output.path("frame.rgba"),
                denoise_path: frame_output.path("denoise-preview.f32"),
                presets_path: runtime.join("presets.json"),
                preview_path: frame_output.path("preview.rgba"),
                range_path: frame_output.path("range.bin"),
                looks_dir,
                user_looks_dir: runtime.join("looks"),
                models_dir,
                folder_token: AtomicU64::new(0),
                perf_on: AtomicBool::new(false),
                perf_last: Mutex::new(Vec::new()),
                perf_by_request: Mutex::new(HashMap::new()),
                perf_modules_dropped: AtomicU64::new(0),
                plane_cancels: Mutex::default(),
                perf_dir,
                runtime: runtime.clone(),
                resource_level: Mutex::new(resource_level),
                gpu_edits: AtomicBool::new(gpu_edits),
                engine_link,
                _frame_output: frame_output,
            });
            let handle = app.handle().clone();
            std::thread::spawn(move || supervise(handle));
            // the assistant link: its supervisor thread binds and serves, so
            // nothing here waits; the setting is read from memory
            let assistant_on = app.state::<settings::Settings>().get(settings::ASSISTANT_WINDOW).as_deref() == Some("on");
            app.manage(assistant_window::Assistant::start(app.handle(), runtime.clone(), assistant_on));
            app.manage(plugins::Plugins::new(runtime.join("plugin-returns.json")));
            // the share roots, for telling an unmounted share from an empty
            // folder; reads the importer's SQLite, so off the event loop
            let (handle, root_runtime) = (app.handle().clone(), runtime.clone());
            std::thread::spawn(move || clip_providers::refresh_share_roots(&handle, &root_runtime));
            // stacks saved in Macro Studio while Immage was closed
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                handle.state::<plugins::Plugins>().drain_jobs();
                plugins::cleanup_stack_inputs(&handle);
            });
            app.manage(support_bundle::BundleState::default());
            app.manage(books_chat::BooksChat::default());
            app.manage(caches);
            // Build the configured pages only after every command dependency
            // is managed, including on platforms where Tauri normally creates
            // windows before setup.
            #[cfg(target_os = "linux")]
            let dir = webext_dir(app.handle());
            for config in app.config().app.windows.clone() {
                let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
                #[cfg(target_os = "linux")]
                let window = if let Some(dir) = &dir {
                    window.extensions_path(dir)
                } else {
                    window
                };
                #[cfg(target_os = "linux")]
                let window = window.build()?;
                #[cfg(target_os = "linux")]
                pinch::install(&window);
                #[cfg(not(target_os = "linux"))]
                let _window = window.build()?;
            }
            #[cfg(target_os = "linux")]
            shm_frame::sweep();
            Ok(())
        })
        .invoke_handler(bindings::handler())
        .build(context)
        .expect("error while running Immage");
    app.run(move |_app, _event| {
        // held until everything is saved (quit.rs), which then asks to exit
        // itself. a relaunch cannot be held: its callers save first
        if let tauri::RunEvent::ExitRequested { code, api, .. } = &_event {
            if *code == Some(tauri::RESTART_EXIT_CODE) {
                // the new Immage starts before this one has gone
                handoff_stop(_app);
            } else if !_app.state::<quit::Quit>().leaving() {
                api.prevent_exit();
                quit::ask(_app);
            }
        }
        if let tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } = &_event
        {
            if label == "main" && !_app.state::<quit::Quit>().leaving() {
                api.prevent_close();
                quit::ask(_app);
            }
        }
        if matches!(_event, tauri::RunEvent::Exit) {
            handoff_stop(_app);
            // first: window.json goes before anything slow, and an assistant
            // is told the window is closing (bounded, 500 ms)
            if let Some(assistant) = _app.try_state::<assistant_window::Assistant>() {
                assistant.quit();
            }
            // Chat in Books' `immage mcp` child
            if let Some(chat) = _app.try_state::<books_chat::BooksChat>() {
                chat.quit();
            }
            // an edit the page could not save: macOS's Quit in the Dock and
            // logout come straight here, and a stuck page is not waited for.
            // before the app goes, which on Linux ends the engine with it
            if let Some(state) = _app.try_state::<AppState>() {
                state.engine_link.quit_within(quit::ENGINE_WAIT);
            }
            trip_export::quit();
            om_capture::begin_shutdown();
            camera::stop_gphoto_preview();
            om_capture::release_parked();
            // unmanaged when setup stopped at a restore (instance_lock.rs)
            if let Some(state) = _app.try_state::<AppState>() {
                state.search_analysis.stop();
                state.mirror.stop();
                state.local_search_requests.cancel_all();
                state.analysis_queue.pause(true);
                state.analysis_queue.cancel();
                state.clip_models.cancel();
            }
            if let Some(ai) = _app.try_state::<pack_cmds::AiState>() {
                ai.packs.cancel_all();
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &_event {
            if let Some(p) = urls.iter().filter_map(|u| u.to_file_path().ok()).find_map(|p| launch_path(&p)) {
                *_app.state::<Launch>().0.lock().unwrap() = Some(p);
                let _ = _app.emit("launch-file", ());
            }
        }
    });
}

// the runtime folder is only known to setup; app.lock's path says it
fn handoff_stop(app: &tauri::AppHandle) {
    if let Some(lock) = app.try_state::<instance_lock::OnlyApp>() {
        if let Some(dir) = lock.dir() {
            handoff::stop(dir);
        }
    }
}

#[cfg(test)]
mod cull_e2e_tests;
#[cfg(test)]
mod catalog_meta_fixtures;
#[cfg(test)]
mod catalog_fakefs;
#[cfg(test)]
mod tests {
    use super::*;

    // run under `prlimit --nofile=1024:` to start from a desktop launch's limit
    #[cfg(target_os = "linux")]
    #[test]
    fn fd_limit_is_raised_to_the_hard_limit() {
        raise_fd_limit();
        let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        // SAFETY: getrlimit only writes the struct passed
        assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) }, 0);
        assert_eq!(limit.rlim_cur, limit.rlim_max);
    }

    #[test]
    fn async_workers_leave_room_beside_engine_waiters() {
        assert_eq!(async_workers(0), 1 + ENGINE_WAITERS);
        assert_eq!(async_workers(4), 4 + ENGINE_WAITERS);
    }

    #[test]
    fn configured_windows_are_deferred_on_every_platform() {
        let mut context = tauri::generate_context!(test = true);
        defer_window_creation(&mut context);
        assert!(context.config().app.windows.iter().all(|window| !window.create));
        assert_eq!(context.config().app.windows.len(), 2);

        let setup = include_str!("main.rs");
        let settings = setup.find("app.manage(settings)").unwrap();
        let state = setup.find("app.manage(AppState {").unwrap();
        let windows = setup.find("for config in app.config().app.windows.clone()").unwrap();
        assert!(settings < windows, "windows must wait for the settings store");
        assert!(state < windows, "windows must wait for application state");
    }

    // a command waiting for the engine lock gives up its worker: with one
    // worker and the lock held, another command still runs
    #[test]
    fn a_wait_for_the_engine_leaves_the_runtime_free() {
        use std::sync::{mpsc, Arc, Mutex};
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).build().unwrap();
        let lock = Arc::new(Mutex::new(()));
        let held = lock.lock().unwrap();
        let (waiting, waited) = mpsc::channel();
        let waiter = lock.clone();
        runtime.spawn(async move {
            super::blocking(|| drop(waiter.lock().unwrap()));
            waiting.send(()).unwrap();
        });
        std::thread::sleep(std::time::Duration::from_millis(50));
        let (ran, done) = mpsc::channel();
        runtime.spawn(async move { ran.send(()).unwrap(); });
        assert!(done.recv_timeout(std::time::Duration::from_secs(5)).is_ok(), "the runtime stalled");
        drop(held);
        assert!(waited.recv_timeout(std::time::Duration::from_secs(5)).is_ok());
    }
}
