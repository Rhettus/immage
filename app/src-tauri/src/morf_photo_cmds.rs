// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use crate::morf_photo::{self, Config, Credential, SETTINGS};
use serde::Serialize;
use std::path::Path;
use tauri::{AppHandle, Manager, State};

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MorfPhotoStatus {
    // whether thumbnails of edited photos are shared through the server
    share_edited: bool,
    // whether this computer makes those the server lacks while it is idle
    fill_edited: bool,
    settings: Config,
    has_key: bool,
    has_stored_key: bool,
}

async fn worker<T: Send + 'static>(
    run: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(run)
        .await
        .map_err(|_| "Immage Accelerator preferences operation failed".to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_metrics(
    state: State<'_, crate::AppState>,
) -> Result<Option<serde_json::Value>, String> {
    let runtime = state.runtime.clone();
    worker(move || {
        let config = morf_photo::load(&runtime);
        config.enabled.then(|| config.metrics()).transpose()
    }).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_rescan(
    state: State<'_, crate::AppState>,
) -> Result<bool, String> {
    let runtime = state.runtime.clone();
    worker(move || {
        let config = morf_photo::load(&runtime);
        if !config.enabled {
            return Err("Immage Accelerator is disabled".into());
        }
        config.rescan()
    })
    .await
}

// what the grid asks of a thumbnail: the copy on this computer, without the
// server, or the server's where it is another by now. empty when there is none
#[derive(Clone, Copy, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ThumbnailAsk {
    Saved,
    Changed,
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_thumbnail(
    state: State<'_, crate::AppState>,
    caches: State<'_, crate::cache::Caches>,
    path: String,
    edge: Option<u32>,
    ask: Option<ThumbnailAsk>,
) -> Result<crate::bindings::Frame, String> {
    // browsing: Smart search waits, as for thumb_cached
    state.tagged.mark_active();
    let runtime = state.runtime.clone();
    let cache = caches.morfphoto_thumbs.clone();
    let offline = caches.morfphoto_offline.clone();
    let jpeg = worker(move || {
        let config = morf_photo::load(&runtime);
        let path = Path::new(&path);
        let synced = || edge.is_none().then(|| config.offline_thumbnail(path, &offline)).flatten();
        let jpeg = match (ask, edge) {
            (Some(ThumbnailAsk::Saved), _) => synced().or_else(|| config.thumbnail_saved(path, &cache, edge)),
            // the sync keeps its own up to date
            (Some(ThumbnailAsk::Changed), _) => match synced() {
                Some(_) => None,
                None => config.thumbnail_changed(path, &cache, edge),
            },
            (None, Some(edge)) => config.thumbnail_variant(path, &cache, edge),
            (None, None) => synced()
                .or_else(|| config.thumbnail_cached(path, &cache)),
        };
        Ok(jpeg.unwrap_or_default())
    })
    .await?;
    Ok(crate::bindings::Frame(tauri::ipc::Response::new(jpeg)))
}

// an edited photo's thumbnail from the server, rendered by any Immage: a JPEG,
// the byte 1 when the copy here (`known`) is current, 0 where none are shared,
// else nothing. the page asks
// before it looks at the photo on the share or has the engine render it
#[tauri::command]
#[specta::specta]
pub(crate) async fn edited_thumbnail(
    state: State<'_, crate::AppState>,
    path: String,
    version: i64,
    size: u32,
    known: bool,
) -> Result<crate::bindings::Frame, String> {
    state.tagged.mark_active();
    let edited = state.edited_thumbs.clone();
    let bytes = worker(move || Ok(match edited.ask(Path::new(&path), version, size, known) {
        crate::edited_thumbs::Answer::None => Vec::new(),
        crate::edited_thumbs::Answer::NotShared => vec![0],
        crate::edited_thumbs::Answer::Current => vec![1],
        crate::edited_thumbs::Answer::Jpeg(jpeg) => jpeg,
    })).await?;
    Ok(crate::bindings::Frame(tauri::ipc::Response::new(bytes)))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_set_share_edited(app: AppHandle, enabled: bool) -> Result<(), String> {
    worker(move || {
        app.state::<crate::settings::Settings>()
            .set(crate::edited_thumbs::SETTING, if enabled { "true" } else { "false" })?;
        app.state::<crate::AppState>().edited_thumbs.set_on(enabled);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_set_fill_edited(app: AppHandle, enabled: bool) -> Result<(), String> {
    worker(move || {
        app.state::<crate::settings::Settings>()
            .set(crate::edited_thumbs::FILL_SETTING, if enabled { "true" } else { "false" })?;
        app.state::<crate::AppState>().edited_thumbs.set_fill(enabled);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_status(app: AppHandle) -> Result<MorfPhotoStatus, String> {
    let edited = app.state::<crate::AppState>().edited_thumbs.clone();
    let (share_edited, fill_edited) = (edited.on(), edited.fills());
    let runtime = app.state::<crate::AppState>().runtime.clone();
    worker(move || {
        let settings = morf_photo::load(&runtime);
        let credential = morf_photo::entry()
            .and_then(|entry| morf_photo::credential(&entry))
            .ok()
            .flatten();
        let has_stored_key = credential.is_some();
        let has_key = credential
            .zip(settings.origin().ok())
            .is_some_and(|(credential, origin)| credential.origin == origin);
        Ok(MorfPhotoStatus {
            settings,
            share_edited,
            fill_edited,
            has_key,
            has_stored_key,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_set_sync_thumbnails(
    app: AppHandle,
    enabled: bool,
) -> Result<(), String> {
    worker(move || {
        app.state::<crate::settings::Settings>()
            .set(morf_photo::SYNC_THUMBNAILS, if enabled { "true" } else { "false" })?;
        app.state::<crate::AppState>().mirror.kick();
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_save(
    app: AppHandle,
    mut settings: Config,
    key: Option<String>,
) -> Result<(), String> {
    let runtime = app.state::<crate::AppState>().runtime.clone();
    worker(move || {
        if settings.enabled {
            settings.validate_mapping()?;
        }
        let previous_settings = morf_photo::load(&runtime);
        settings.sync_thumbnails = previous_settings.sync_thumbnails;
        let mapping_changed = previous_settings.url.trim() != settings.url.trim()
            || previous_settings.server_path.trim() != settings.server_path.trim()
            || previous_settings.local_path.trim() != settings.local_path.trim();
        let previous_identity = identity(&previous_settings);
        let saved = serde_json::to_string(&settings).map_err(|_| "Invalid Immage Accelerator settings")?;
        let store = app.state::<crate::settings::Settings>();
        if let Some(key) = key {
            let origin = settings.origin()?;
            let key = key.trim().to_string();
            if key.is_empty() || reqwest::header::HeaderValue::from_str(&key).is_err() {
                return Err("Invalid Immage Accelerator API key".into());
            }
            let entry = morf_photo::entry()?;
            let previous = morf_photo::credential(&entry)?.map(|credential| {
                serde_json::to_string(&credential).expect("credential contains only strings")
            });
            let next = serde_json::to_string(&Credential { origin, key })
                .map_err(|_| "Invalid Immage Accelerator credential")?;
            entry
                .set_password(&next)
                .map_err(|_| "Could not store Immage Accelerator API key")?;
            morf_photo::invalidate_credential_cache();
            if let Err(error) = store.set(SETTINGS, &saved) {
                let restored = match previous {
                    Some(previous) => entry.set_password(&previous),
                    None => entry.delete_credential(),
                };
                morf_photo::invalidate_credential_cache();
                if restored.is_err() {
                    return Err(
                        "Could not save Immage Accelerator settings or restore the previous key".into(),
                    );
                }
                return Err(error);
            }
            if mapping_changed {
                morf_photo::clear_caches(Some(&runtime));
            }
            app.state::<crate::AppState>().clip_providers.invalidate_morfphoto();
            crate::clip_providers::refresh_share_roots(&app, &runtime);
            changed_mirror(&app, previous_identity, &settings);
            crate::catalog_cmds::sync_accelerator_now(&app);
            return Ok(());
        }
        if settings.enabled {
            let origin = settings.origin()?;
            let has_key = morf_photo::credential(&morf_photo::entry()?)?
                .is_some_and(|credential| credential.origin == origin);
            if !has_key {
                return Err("Immage Accelerator API key is required for this server".into());
            }
        }
        store.set(SETTINGS, &saved)?;
        if mapping_changed {
            morf_photo::clear_caches(Some(&runtime));
        }
        app.state::<crate::AppState>().clip_providers.invalidate_morfphoto();
        crate::clip_providers::refresh_share_roots(&app, &runtime);
        changed_mirror(&app, previous_identity, &settings);
        crate::catalog_cmds::sync_accelerator_now(&app);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_test(settings: Config, key: Option<String>) -> Result<(), String> {
    worker(move || settings.test(key.as_deref())).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn morf_photo_forget(
    app: AppHandle,
    state: State<'_, crate::AppState>,
    caches: State<'_, crate::cache::Caches>,
) -> Result<(), String> {
    let runtime = state.runtime.clone();
    let thumbs = caches.morfphoto_thumbs.clone();
    let offline = caches.morfphoto_offline.clone();
    worker(move || {
        let mut settings = morf_photo::load(&runtime);
        settings.enabled = false;
        let saved = serde_json::to_string(&settings).map_err(|_| "Invalid Immage Accelerator settings")?;
        app.state::<crate::settings::Settings>()
            .set(SETTINGS, &saved)?;
        morf_photo::clear_caches(Some(&runtime));
        // The local catalog goes with the key; the sync thread empties it.
        app.state::<crate::AppState>().mirror.request_reset();
        thumbs.clear();
        offline.clear();
        app.state::<crate::AppState>().clip_providers.invalidate_morfphoto();
        crate::clip_providers::refresh_share_roots(&app, &runtime);
        let result = match morf_photo::entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("Could not remove Immage Accelerator API key".into()),
        };
        crate::catalog_cmds::sync_accelerator_now(&app);
        result
    })
    .await
}

fn identity(config: &Config) -> Option<(String, String)> {
    Some((config.origin().ok()?, config.server_root()))
}

// a saved change of server or server folder empties the local catalog; any
// save starts a sync, as it may have turned the Accelerator on
fn changed_mirror(app: &AppHandle, previous: Option<(String, String)>, next: &Config) {
    // a key the server did not take, or a server it is no longer
    app.state::<crate::AppState>().edited_thumbs.reset();
    let mirror = &app.state::<crate::AppState>().mirror;
    if previous.is_some() && previous != identity(next) {
        mirror.request_reset();
    } else {
        mirror.kick();
    }
}

// memory only: the sync thread's last report
#[tauri::command]
#[specta::specta]
pub(crate) fn morf_mirror_status(
    state: State<'_, crate::AppState>,
) -> crate::morf_mirror::MirrorStatus {
    state.mirror.status()
}

// Preferences' Resync: the sync thread empties the local catalog and starts over
#[tauri::command]
#[specta::specta]
pub(crate) fn morf_mirror_resync(state: State<'_, crate::AppState>) {
    state.mirror.request_reset();
}
