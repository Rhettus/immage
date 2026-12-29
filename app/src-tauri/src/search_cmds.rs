// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
use crate::{
    analysis_queue, clip_models, clip_providers, catalog_index, settings, AppState,
};
use tauri::{AppHandle, Manager, State};
pub const PAUSED: &str = "immage.analysisPaused";
#[derive(serde::Serialize, specta::Type)]
pub struct SearchStatus {
    pub counts: Option<catalog_index::Counts>,
    pub roots: Vec<catalog_index::RootStatus>,
    pub queue: analysis_queue::Status,
    pub model: clip_models::ModelStatus,
    /// The CLIP package is on disk (checked off the event loop): photo-content
    /// search works without the Preferences check, which only sets `model.verified`.
    pub model_installed: bool,
    /// Whether morfPhoto CLIP or Immich Smart Search is actively serving CLIP
    /// for at least one mapped folder.
    pub remote_clip: bool,
    /// Effective CLIP provider (`morfPhoto`, `immich`, or `local`) per library
    /// root, using the cached probe state so this command never blocks on
    /// network timeouts.
    pub clip_providers: Vec<clip_providers::RootClipProvider>,
}
#[tauri::command]
#[specta::specta]
pub async fn search_status(app: AppHandle, state: State<'_, AppState>) -> Result<SearchStatus, String> {
    let cache = state.catalog_index.clone();
    let queue = state.analysis_queue.status();
    let model = state.clip_models.status();
    let models = state.clip_models.clone();
    let providers = state.clip_providers.clone();
    let runtime = state.runtime.clone();
    if !providers.is_primed() {
        providers.trigger_background_refresh(app.clone(), runtime.clone());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let active = providers.cached();
        let root_providers = clip_providers::root_providers(&runtime, &active);
        Ok(SearchStatus {
            model_installed: models.installed(),
            remote_clip: active.any_remote(),
            clip_providers: root_providers,
            counts: cache.as_ref().map(|c| c.counts()).transpose()?,
            roots: cache
                .as_ref()
                .map(|c| c.roots())
                .transpose()?
                .unwrap_or_default(),
            queue,
            model,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
/// Find's indicator: the real backlog of photos waiting for analysis, whether
/// analysis is running, and the pause state. Sync on purpose: atomics and the
/// queue's own mutex only (no file, SQLite or network work); the service
/// thread does the counting.
#[tauri::command]
#[specta::specta]
pub fn search_analysis_status(state: State<'_, AppState>) -> crate::search_analysis::AnalysisProgress {
    let paused = state.analysis_queue.status().paused;
    state.search_analysis.status(paused)
}
#[tauri::command]
#[specta::specta]
pub async fn search_pause(app: AppHandle, paused: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let preferences = app.state::<settings::Settings>();
        let _control = state
            .search_clear_lock
            .lock()
            .map_err(|_| "Cache control lock poisoned")?;
        preferences.set(PAUSED, if paused { "1" } else { "0" })?;
        state.analysis_queue.pause(paused);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
#[specta::specta]
pub async fn search_cache_clear(app: AppHandle, rebuild: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        {
            let _control = state
                .search_clear_lock
                .lock()
                .map_err(|_| "Cache control lock poisoned")?;
            let cache = state
                .catalog_index
                .as_ref()
                .ok_or("Metadata cache is unavailable")?;
            state.analysis_queue.cancel();
            if rebuild {
                cache.clear()?;
            } else {
                cache.clear_embeddings()?;
            }
        }
        if rebuild {
            let s = app.state::<settings::Settings>();
            let accel = crate::catalog_container::accelerator_root(&state.runtime);
            if let Some(cat) = crate::catalog_cmds::db_if_open() {
                if let Ok(added) = crate::catalog_cmds::sync_auto_sources(&cat, &s, accel.as_deref()) {
                    crate::catalog_cmds::start_auto_scans(&app, added);
                }
            }
        }
        // cancel() dropped it, and a rebuild cleared what it found
        crate::search_discovery::submit_for(&app, None);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
