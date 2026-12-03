// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A separate library identity and command path for read-only video.
use crate::video_metadata::{self, Target, VideoMetadataPatch};
use crate::video_transport::{self, Source};
use crate::AppState;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

pub(crate) use crate::video_metadata::{mounted_fallbacks, VideoMetadata};

const FIRST_VIDEO_ID: i64 = -(1 << 41);

#[derive(Default)]
struct Advertised {
    paths: HashMap<String, i64>,
    mounted: HashMap<i64, (PathBuf, VideoMetadata)>,
    immich: HashMap<(String, String), Target>,
    next: i64,
}

// The registry lock covers only copies of advertised identity and base metadata.
static ADVERTISED: LazyLock<Mutex<Advertised>> = LazyLock::new(Default::default);

pub(crate) fn is_mounted_id(id: i64) -> bool {
    id < FIRST_VIDEO_ID
}

pub(crate) fn mounted_id(path: &str) -> i64 {
    let mut rows = ADVERTISED.lock().unwrap();
    if let Some(&id) = rows.paths.get(path) {
        return id;
    }
    let id = rows.next.min(FIRST_VIDEO_ID) - 1;
    rows.next = id;
    rows.paths.insert(path.into(), id);
    rows.mounted
        .insert(id, (path.into(), VideoMetadata::default()));
    id
}

pub(crate) fn mounted_metadata(runtime: &Path, path: &Path, base: VideoMetadata) -> VideoMetadata {
    if let Some(path) = path.to_str() {
        let mut rows = ADVERTISED.lock().unwrap();
        if let Some(id) = rows.paths.get(path).copied() {
            if let Some((_, saved)) = rows.mounted.get_mut(&id) {
                saved.clone_from(&base);
            }
        }
    }
    video_metadata::read(runtime, &Target::mounted(path.to_owned(), base))
}

pub(crate) fn advertise_immich(origin: &str, id: &str, mounted: Option<&str>, base: VideoMetadata) {
    if crate::immich_search::safe_id(id).is_ok() {
        let key = (origin.trim_end_matches('/').to_owned(), id.to_owned());
        let target = Target::immich(&key.0, &key.1, mounted.map(PathBuf::from), base);
        ADVERTISED.lock().unwrap().immich.insert(key, target);
    }
}

pub(crate) fn immich_metadata(
    runtime: &Path,
    origin: &str,
    id: &str,
    mounted: Option<&Path>,
    base: VideoMetadata,
) -> VideoMetadata {
    video_metadata::read(
        runtime,
        &Target::immich(
            origin.trim_end_matches('/'),
            id,
            mounted.map(Path::to_owned),
            base,
        ),
    )
}

struct Selection {
    target: Target,
    connection: Option<tauri_plugin_immporter::ImmichConnection>,
    asset_id: Option<String>,
}

fn selected(
    app: &AppHandle,
    imgid: Option<i64>,
    asset_id: Option<String>,
) -> Result<Selection, String> {
    if let Some(id) = asset_id {
        crate::immich_search::safe_id(&id)?;
        let connection = tauri_plugin_immporter::immich_connection(app)
            .ok_or("Immich connection is unavailable")?;
        let key = (connection.url.trim_end_matches('/').to_owned(), id.clone());
        let target = ADVERTISED
            .lock()
            .unwrap()
            .immich
            .get(&key)
            .cloned()
            .ok_or("Unknown Immich video")?;
        return Ok(Selection {
            target,
            connection: Some(connection),
            asset_id: Some(id),
        });
    }

    let (path, base) = imgid
        .and_then(|id| ADVERTISED.lock().unwrap().mounted.get(&id).cloned())
        .ok_or("Unknown library video")?;
    Ok(Selection {
        target: Target::mounted(path, base),
        connection: None,
        asset_id: None,
    })
}

// WebKitGTK plays video through GStreamer: the host's, or in the AppImage's
// bundled runtime the plugins packaged with it, which the launcher names in
// GST_PLUGIN_SYSTEM_PATH_1_0 (app/scripts/bundle_gstreamer.py). Without
// gst-plugins-good's autodetect plugin it finds no autoaudiosink, even for a
// muted clip, and its web process aborts, taking the window's page with it.
// Plugin folders are read once; a layout where GStreamer's own core plugins
// cannot be found is left to play, as the check cannot tell.
static PLAYBACK_READY: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

#[cfg(target_os = "linux")]
fn gstreamer_plugin_dirs() -> Vec<PathBuf> {
    let list = |names: &[&str]| {
        names
            .iter()
            .find_map(std::env::var_os)
            .map(|v| std::env::split_paths(&v).collect::<Vec<_>>())
    };
    let mut dirs = list(&["GST_PLUGIN_PATH_1_0", "GST_PLUGIN_PATH"]).unwrap_or_default();
    match list(&["GST_PLUGIN_SYSTEM_PATH_1_0", "GST_PLUGIN_SYSTEM_PATH"]) {
        Some(system) => dirs.extend(system),
        None => {
            for lib in ["/usr/lib", "/usr/lib64", "/usr/local/lib", "/lib"] {
                dirs.push(Path::new(lib).join("gstreamer-1.0"));
                // Debian and Ubuntu: /usr/lib/<triplet>/gstreamer-1.0
                if let Ok(entries) = std::fs::read_dir(lib) {
                    for entry in entries.flatten() {
                        if entry.file_name().to_string_lossy().contains("-linux-") {
                            dirs.push(entry.path().join("gstreamer-1.0"));
                        }
                    }
                }
            }
            if let Some(home) = std::env::var_os("HOME") {
                dirs.push(Path::new(&home).join(".local/share/gstreamer-1.0/plugins"));
            }
        }
    }
    dirs
}

#[cfg(target_os = "linux")]
pub(crate) fn playback_ready_in(dirs: &[PathBuf]) -> bool {
    let has = |file: &str| dirs.iter().any(|dir| dir.join(file).is_file());
    has("libgstautodetect.so") || !has("libgstcoreelements.so")
}

/// Whether the page can create video elements without WebKit aborting.
#[tauri::command]
#[specta::specta]
pub(crate) async fn video_playback_ready() -> bool {
    if let Some(&ready) = PLAYBACK_READY.get() {
        return ready;
    }
    #[cfg(target_os = "linux")]
    let ready = tauri::async_runtime::spawn_blocking(|| playback_ready_in(&gstreamer_plugin_dirs()))
        .await
        .unwrap_or(true);
    #[cfg(not(target_os = "linux"))]
    let ready = true;
    *PLAYBACK_READY.get_or_init(|| ready)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn video_open(
    app: AppHandle,
    imgid: Option<i64>,
    asset_id: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let selection = selected(&app, imgid, asset_id)?;
        let local = || {
            let path = selection
                .target
                .path
                .as_ref()
                .ok_or("Video file is unavailable")?;
            if !video_transport::local_available(path) {
                return Err("Video file is unavailable".to_owned());
            }
            video_transport::open(Source::Mounted(path.clone()))
        };
        let (Some(connection), Some(id)) = (&selection.connection, &selection.asset_id) else {
            return local();
        };
        let client =
            crate::immich_upload::Immich::new_with_timeout(connection, Duration::from_secs(30))?;
        let url = client.url(&format!("/assets/{id}/video/playback"));
        // The media element cannot report HTTP status. Probe one byte so
        // a missing clip or a rejected key can get the appropriate message.
        let response = client
            .http
            .get(&url)
            .header(reqwest::header::RANGE, "bytes=0-0")
            .timeout(Duration::from_secs(4))
            .send();
        match response {
            Ok(reply) if reply.status().is_success() => video_transport::open(Source::Immich {
                http: client.http,
                url,
            }),
            Ok(reply) if matches!(reply.status().as_u16(), 401 | 403) => Err(format!(
                "Immich video playback permission denied ({})",
                reply.status().as_u16()
            )),
            _ => local(),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn video_close(url: String) -> Result<(), String> {
    video_transport::close(&url);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn video_metadata(
    app: AppHandle,
    imgid: Option<i64>,
    asset_id: Option<String>,
) -> Result<VideoMetadata, String> {
    let runtime = app.state::<AppState>().runtime.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let selection = selected(&app, imgid, asset_id)?;
        Ok(video_metadata::read(&runtime, &selection.target))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn video_metadata_set(
    app: AppHandle,
    imgid: Option<i64>,
    asset_id: Option<String>,
    fields: VideoMetadataPatch,
) -> Result<VideoMetadata, String> {
    fields.validate()?;
    let runtime = app.state::<AppState>().runtime.clone();
    let handle = app.clone();
    let selection =
        tauri::async_runtime::spawn_blocking(move || selected(&handle, imgid, asset_id))
            .await
            .map_err(|e| e.to_string())??;
    video_metadata::write(runtime, selection.target, fields, move |path, marks| {
        crate::library_cmds::refresh_video_search_metadata(&app, path, marks);
    })
    .await
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::playback_ready_in;

    #[test]
    fn playback_needs_autodetect_where_core_plugins_are_found() {
        let dir = std::env::temp_dir().join(format!("immage-gst-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let dirs = [dir.clone()];
        assert!(playback_ready_in(&dirs), "no GStreamer found: left to play");
        std::fs::write(dir.join("libgstcoreelements.so"), b"").unwrap();
        assert!(!playback_ready_in(&dirs), "core plugins without autodetect");
        std::fs::write(dir.join("libgstautodetect.so"), b"").unwrap();
        assert!(playback_ready_in(&dirs), "autodetect present");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
