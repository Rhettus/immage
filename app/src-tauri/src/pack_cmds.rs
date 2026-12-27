// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The model pack commands (Preferences > General > AI models). Every download
//! starts from `pack_download`, which the page calls only from the consent
//! dialog, Resume or Repair; nothing here runs at start-up except reading
//! state.
use crate::analysis_settings::{self as ai, AnalysisId, AnalysisSettings};
use crate::packs::{PackCheck, PackId, PackInfo, PackManager, PackState};
use crate::settings::Settings;
use crate::AppState;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

pub struct AiState {
    pub packs: Arc<PackManager>,
    /// The Faces pack (YuNet, SFace), its switch, store, background service and the places it writes to
    /// (faces_cmds.rs, faces_service.rs).
    pub faces: Arc<crate::faces_models::Models>,
    /// The People side (faces.sqlite and the scan service), opened on first use, never at start-up: a user who
    /// never turns People on has no database and no thread (people.rs).
    pub people: crate::people::Lazy,
    pub faces_crops: std::path::PathBuf,
    pub faces_runtime: std::path::PathBuf,
    pub faces_output: Arc<crate::frame_output::FrameOutput>,
}

fn with_consents(mut info: PackInfo, settings: &Settings) -> PackInfo {
    info.download_consent = settings.get(ai::download_consent_key(info.id)).is_some();
    info.analysis_consent = info.analyses.iter().all(|a| settings.get(ai::analysis_consent_key(*a)).is_some());
    info
}
fn store(ai: &AiState, id: PackId) -> Result<&Arc<crate::packs::PackStore>, String> {
    ai.packs.get(id).ok_or_else(|| "Unknown model pack".to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn pack_list(ai: State<'_, AiState>, settings: State<'_, Settings>) -> Result<Vec<PackInfo>, String> {
    let packs = ai.packs.clone();
    let list = tauri::async_runtime::spawn_blocking(move || {
        for p in packs.stores() {
            p.ensure_checked();
        }
        packs.list()
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(list.into_iter().map(|i| with_consents(i, &settings)).collect())
}

/// Starts (or resumes, or repairs) a download. `consent` is true only from the
/// consent dialog, which records it; Resume and Repair pass false and are
/// accepted only for a pack the user already consented to.
#[tauri::command]
#[specta::specta]
pub async fn pack_download(
    ai: State<'_, AiState>,
    app: AppHandle,
    id: PackId,
    consent: bool,
) -> Result<PackInfo, String> {
    let s = store(&ai, id)?.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let settings = app.state::<Settings>();
        let key = ai::download_consent_key(id);
        if consent {
            ai::record_download_consent(&settings, id)?;
        } else if settings.get(key).is_none() {
            return Err("Downloading a model requires your consent in the Download dialog".into());
        }
        s.start()?;
        Ok(with_consents(s.info(), &settings))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn pack_cancel(ai: State<'_, AiState>, id: PackId) -> Result<(), String> {
    store(&ai, id)?.cancel();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn pack_verify(ai: State<'_, AiState>, id: PackId) -> Result<PackCheck, String> {
    let s = store(&ai, id)?.clone();
    tauri::async_runtime::spawn_blocking(move || s.check_files())
        .await
        .map_err(|e| e.to_string())?
}

/// Removes the installed model and its kept partial files (or only the partial
/// files). Removing an installed model turns its analyses off and keeps
/// existing results.
#[tauri::command]
#[specta::specta]
pub async fn pack_remove(
    ai: State<'_, AiState>,
    app: AppHandle,
    id: PackId,
    partial_only: bool,
) -> Result<PackInfo, String> {
    let s = store(&ai, id)?.clone();
    let faces = ai.faces.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let settings = app.state::<Settings>();
        s.remove_with(partial_only, || {
            if !partial_only {
                for id in s.spec().analyses {
                    settings.set(ai::enabled_key(*id), "0")?;
                    match id {
                        AnalysisId::Faces => faces.enabled_flag().store(false, Ordering::Release),
                    }
                }
            }
            Ok(())
        })?;
        Ok(with_consents(s.info(), &settings))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn pack_license(ai: State<'_, AiState>, id: PackId) -> Result<String, String> {
    Ok(store(&ai, id)?.spec().license_text.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn analysis_get(app: AppHandle) -> Result<Vec<AnalysisSettings>, String> {
    tauri::async_runtime::spawn_blocking(move || analysis_settings(&app.state::<Settings>()))
        .await.map_err(|e| e.to_string())
}

fn analysis_settings(settings: &Settings) -> Vec<AnalysisSettings> {
    [AnalysisId::Faces]
        .into_iter()
        .map(|id| AnalysisSettings { id, enabled: settings.get(ai::enabled_key(id)).as_deref() == Some("1") })
        .collect()
}

/// Turns an analysis on or off. Turning one on is refused in Rust unless its
/// pack is installed and its files are whole (the page also disables the switch).
#[tauri::command]
#[specta::specta]
pub async fn analysis_set(
    app: AppHandle,
    setting: AnalysisSettings,
) -> Result<Vec<AnalysisSettings>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ai = app.state::<AiState>();
        let settings = app.state::<Settings>();
        let AnalysisSettings { id, enabled } = setting;
        let pack = ai
            .packs
            .stores()
            .iter()
            .find(|p| p.spec().analyses.contains(&id))
            .ok_or_else(|| "Unknown analysis".to_string())?;
        pack.with_preparation(|| {
            if enabled {
                if pack.info().state != PackState::Installed {
                    return Err("Install the model before turning this on".into());
                }
                ai::record_analysis_consent(&settings, id)?;
            }
            settings.set(ai::enabled_key(id), if enabled { "1" } else { "0" })?;
            ai.faces.enabled_flag().store(enabled, Ordering::Release);
            if enabled {
                // a Stop from before it was turned off does not outlast it
                ai.faces.set_paused(false);
            } else {
                // off means off: no folder stays queued to start when People is on again, or after a restart
                match ai.people.started() {
                    Some(service) => service.forget_folders(),
                    None if ai.people.exists() => crate::faces_service::forget_saved_folders(ai.people.store()?),
                    None => {}
                }
            }
            Ok(analysis_settings(&settings))
        })
    }).await.map_err(|e| e.to_string())?
}

#[derive(serde::Serialize, specta::Type)]
pub struct AnalysisRow {
    pub id: AnalysisId,
    pub enabled: bool,
    pub installed: bool,
    pub pending: Option<u32>,
    pub running: u32,
    pub active: bool,
}
#[derive(serde::Serialize, specta::Type)]
pub struct AnalysisStatusAll {
    pub paused: bool,
    pub rows: Vec<AnalysisRow>,
}

/// A poll feeds the summary strip. The dormant People fallback checks the installed directory on a worker.
#[tauri::command]
#[specta::specta]
pub async fn analysis_status(app: AppHandle) -> Result<AnalysisStatusAll, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ai = app.state::<AiState>();
        let paused = app.state::<AppState>().analysis_queue.status().paused;
        let row = match ai.people.started() {
            Some(service) => {
                let p = service.status(paused);
                AnalysisRow { id: AnalysisId::Faces, enabled: p.enabled, installed: p.installed, pending: p.pending, running: p.running, active: p.active }
            }
            None => AnalysisRow { id: AnalysisId::Faces, enabled: ai.faces.enabled(), installed: ai.faces.installed(), pending: Some(0), running: 0, active: false },
        };
        AnalysisStatusAll { paused, rows: vec![row] }
    }).await.map_err(|e| e.to_string())
}

/// The same pause as `search_pause` and the Find icon.
#[tauri::command]
#[specta::specta]
pub async fn analysis_pause(app: AppHandle, paused: bool) -> Result<(), String> {
    crate::search_cmds::search_pause(app, paused).await
}

/// The optional eye model (OCEC) on Preferences > General > AI models: whether the pinned file is there.
#[derive(serde::Serialize, specta::Type)]
pub struct EyesModelStatus {
    pub installed: bool,
    pub bytes: u64,
    /// the Faces model (its face detector) is installed: closed-eye checks need both
    pub detector: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn eyes_model_status(ai: State<'_, AiState>) -> Result<EyesModelStatus, String> {
    let ai = ai.faces.clone();
    tauri::async_runtime::spawn_blocking(move || EyesModelStatus { installed: ai.eyes().is_some(), bytes: ai.eyes_bytes(), detector: ai.installed() })
        .await.map_err(|e| e.to_string())
}

/// Downloads the eye model from its original repository. The page asks the user first.
#[tauri::command]
#[specta::specta]
pub async fn eyes_model_download(ai: State<'_, AiState>) -> Result<(), String> {
    let ai = ai.faces.clone();
    tauri::async_runtime::spawn_blocking(move || ai.eyes_download()).await.map_err(|e| e.to_string())?
}

/// The OCEC license (MIT, with its copyright holder), shown on the card as the packs show theirs.
#[tauri::command]
#[specta::specta]
pub fn eyes_model_license() -> String {
    include_str!("../../licenses/OCEC-LICENSE.txt").to_string()
}

#[tauri::command]
#[specta::specta]
pub async fn eyes_model_remove(ai: State<'_, AiState>) -> Result<(), String> {
    let ai = ai.faces.clone();
    tauri::async_runtime::spawn_blocking(move || ai.eyes_remove()).await.map_err(|e| e.to_string())?
}
