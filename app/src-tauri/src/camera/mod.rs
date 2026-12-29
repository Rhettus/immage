// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Generic camera commands. Each command matches on the `CameraRef` and calls
//! the driver. No lock, thread or channel lives
//! here: the commands only await the driver's own functions, or a timer.

pub(crate) mod types;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod gphoto_settings;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod gphoto;

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn gphoto_directory(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path().resource_dir().map(|path| path.join("gphoto")).map_err(|_| "unsupported".into())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_discover(app: tauri::AppHandle) -> Result<Vec<GphotoDevice>, String> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    return gphoto::discover(gphoto_directory(&app)?).await;
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use crate::om_capture::exposure::{
    om_exposure, OmExposure, OmExposureChange, OmExposureProperty, OmExposureValue,
};
use crate::om_capture::more::om_more;
use crate::om_capture::preview::{self, PreviewStatus};
use crate::om_capture::preview::controls::{PreviewControl, PreviewFocusFrame};
use crate::om_capture::{take_om_photo, CaptureNaming, CaptureProgress, SavedCapture};
use types::*;

const OM_CAPABILITIES: Capabilities = Capabilities {
    capture: true,
    live_view: true,
    af_point_click: true,
    half_press: true,
    af_on: false,
    mf_steps: 3,
    magnify: true,
    magnify_pan: false,
    high_res: true,
};

const GPHOTO_CAPABILITIES: Capabilities = Capabilities {
    capture: false,
    live_view: false,
    af_point_click: false,
    half_press: false,
    af_on: false,
    mf_steps: 0,
    magnify: false,
    magnify_pan: false,
    high_res: false,
};

fn om_property(key: &SettingKey) -> Option<OmExposureProperty> {
    Some(match key {
        SettingKey::Shutter => OmExposureProperty::Shutter,
        SettingKey::Aperture => OmExposureProperty::Aperture,
        SettingKey::Iso => OmExposureProperty::Iso,
        SettingKey::Wb => OmExposureProperty::WhiteBalance,
        SettingKey::HighRes => OmExposureProperty::HighRes,
        SettingKey::Ev => OmExposureProperty::ExposureComp,
        SettingKey::FocusMode => OmExposureProperty::FocusMode,
        SettingKey::Drive => OmExposureProperty::DriveMode,
        SettingKey::Metering => OmExposureProperty::Metering,
        SettingKey::Mode | SettingKey::Other(_) => return None,
    })
}

fn om_value(code: u32) -> SettingValue {
    SettingValue { code: code.to_string(), text: None }
}

fn om_setting(key: SettingKey, value: Option<OmExposureValue>) -> Option<Setting> {
    value.map(|value| Setting {
        key,
        current: om_value(value.current),
        choices: value.choices.into_iter().map(om_value).collect(),
        writable: true,
    })
}

fn om_settings(exposure: OmExposure) -> CameraSettings {
    let mode = exposure.mode.map(|mode| Setting {
        key: SettingKey::Mode,
        current: om_value(mode),
        choices: Vec::new(),
        writable: false,
    });
    let settings = [
        om_setting(SettingKey::Shutter, exposure.shutter),
        om_setting(SettingKey::Aperture, exposure.aperture),
        om_setting(SettingKey::Iso, exposure.iso),
        om_setting(SettingKey::Wb, exposure.white_balance),
        om_setting(SettingKey::FocusMode, exposure.focus_mode),
        om_setting(SettingKey::Drive, exposure.drive_mode),
        om_setting(SettingKey::HighRes, exposure.high_res),
        om_setting(SettingKey::Metering, exposure.metering),
        om_setting(SettingKey::Ev, exposure.exposure_comp),
        mode,
    ]
    .into_iter()
    .flatten()
    .collect();
    CameraSettings { settings, capabilities: OM_CAPABILITIES, confirmed: exposure.confirmed }
}

fn om_change(change: SettingChange) -> Result<OmExposureChange, String> {
    let property = om_property(&change.key).ok_or("unsupported")?;
    let value = change.code.parse::<u32>().map_err(|_| "unsupported")?;
    Ok(OmExposureChange { property, value })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_capabilities(app: tauri::AppHandle, camera: CameraRef) -> Capabilities {
    match camera {
        CameraRef::Om { .. } => OM_CAPABILITIES,
        CameraRef::Gphoto { model, port } => {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            if let Ok(directory) = gphoto_directory(&app) {
                return gphoto::capabilities(directory, model.clone(), port.clone()).await.unwrap_or(GPHOTO_CAPABILITIES);
            }
            let _ = (app, model, port);
            GPHOTO_CAPABILITIES
        }
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_settings(
    app: tauri::AppHandle,
    camera: CameraRef,
    change: Option<SettingChange>,
) -> Result<CameraSettings, String> {
    match camera {
        CameraRef::Om { connection } => {
            let change = change.map(om_change).transpose()?;
            om_exposure(app, connection, change).await.map(om_settings)
        }
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        CameraRef::Gphoto { model, port } => gphoto::settings(gphoto_directory(&app)?, model, port, change).await,
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        CameraRef::Gphoto { .. } => Err("unsupported".into()),
    }
}

/// More settings: the camera's further vendor properties, optionally after
/// one change. The key is the property code in hex, as `Other`.
#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_more_settings(
    app: tauri::AppHandle,
    camera: CameraRef,
    change: Option<SettingChange>,
) -> Result<Vec<Setting>, String> {
    match camera {
        CameraRef::Om { connection } => {
            let change = change.map(more_change).transpose()?;
            om_more(app, connection, change).await
        }
        CameraRef::Gphoto { .. } => Ok(Vec::new()),
    }
}

fn more_change(change: SettingChange) -> Result<(u16, u32), String> {
    let SettingKey::Other(hex) = change.key else {
        return Err("unsupported".to_owned());
    };
    let code = u16::from_str_radix(&hex, 16).map_err(|_| "unsupported")?;
    let value = change.code.parse::<u32>().map_err(|_| "unsupported")?;
    Ok((code, value))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_capture(
    app: tauri::AppHandle,
    folder: String,
    camera: CameraRef,
    naming: Option<CaptureNaming>,
    collect: bool,
    on_progress: tauri::ipc::Channel<CaptureProgress>,
) -> Result<SavedCapture, String> {
    CAPTURES.run(async move {
        match camera {
            CameraRef::Gphoto { .. } if collect => Err("nothing".into()),
            CameraRef::Om { connection } => take_om_photo(app, folder, connection, naming, collect, on_progress).await,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            CameraRef::Gphoto { model, port } => gphoto::capture(gphoto_directory(&app)?, model, port, folder, naming, on_progress).await,
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            CameraRef::Gphoto { .. } => Err("unsupported".into()),
        }
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_preview_recovery_pending(app: tauri::AppHandle) -> Result<bool, String> {
    preview::om_preview_recovery_pending(app).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_preview_recovery_discard(
    app: tauri::AppHandle,
    camera: CameraRef,
) -> Result<(), String> {
    match camera {
        CameraRef::Om { connection } => preview::discard_om_preview_recovery(app, connection).await,
        CameraRef::Gphoto { .. } => Ok(()),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_preview_start(
    app: tauri::AppHandle,
    camera: CameraRef,
    recover: bool,
    on_status: tauri::ipc::Channel<PreviewStatus>,
) -> Result<u32, String> {
    match camera {
        CameraRef::Om { connection } => {
            preview::start_om_preview(app, connection, recover, on_status).await
        }
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        CameraRef::Gphoto { model, port } => {
            gphoto::preview::start(gphoto_directory(&app)?, model, port, on_status)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        CameraRef::Gphoto { .. } => Err("unsupported".into()),
    }
}

// In-memory only (a brief PREVIEW lock), as stop_om_preview always was.
#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_preview_stop(id: u32) {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if gphoto::preview::owns_id(id) {
        gphoto::preview::stop(id);
        return;
    }
    preview::stop_om_preview(id);
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_preview_frame(id: u32, sequence: u32) -> crate::bindings::Frame {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if gphoto::preview::owns_id(id) {
        return gphoto::preview::frame(id, sequence);
    }
    preview::om_preview_frame(id, sequence).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_preview_control(
    id: u32,
    control: CameraControl,
) -> Result<Option<PreviewFocusFrame>, String> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if gphoto::preview::owns_id(id) {
        return gphoto::preview::focus(id, control).await.map(|()| None);
    }
    let control = match control {
        CameraControl::Focus { x, y } => PreviewControl::Focus { x, y },
        CameraControl::Magnify { x, y } => PreviewControl::Magnify { x, y },
        CameraControl::Fit => PreviewControl::Fit,
        CameraControl::AfOn => PreviewControl::AfOn,
        CameraControl::MfDrive { far, step } => PreviewControl::MfDrive { far, step },
    };
    preview::control_om_preview(id, control).await
}

pub(crate) fn live_view_active() -> bool {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if gphoto::preview::active() {
        return true;
    }
    preview::active()
}

// Shots under way, on any driver: from the request, through a wait for the
// camera, the transfer and the save, until the file is in its folder. The
// camera may hold a shot only in its memory, so quitting waits for these.
// Two atomics, no lock: a shot is counted before it looks at `refusing`, and
// quitting refuses before it counts, so one of the two always sees the other.
struct Captures {
    active: AtomicUsize,
    refusing: AtomicBool,
}

static CAPTURES: Captures = Captures::new();

impl Captures {
    const fn new() -> Self {
        Self { active: AtomicUsize::new(0), refusing: AtomicBool::new(false) }
    }

    fn hold(&'static self) -> Option<CaptureHold> {
        self.active.fetch_add(1, Ordering::SeqCst);
        let hold = CaptureHold(self);
        (!self.refusing.load(Ordering::SeqCst)).then_some(hold)
    }

    // The shot runs in a task of its own, which owns the hold: a command the
    // page dropped must not end it while the file is still being written.
    async fn run<T: Send + 'static>(
        &'static self,
        shot: impl Future<Output = Result<T, String>> + Send + 'static,
    ) -> Result<T, String> {
        let hold = self.hold().ok_or("busy")?;
        tauri::async_runtime::spawn(async move {
            let _hold = hold;
            shot.await
        })
        .await
        .map_err(|_| "uncertain")?
    }
}

struct CaptureHold(&'static Captures);

impl Drop for CaptureHold {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::SeqCst);
    }
}

pub(crate) fn still_capture_active() -> bool {
    CAPTURES.active.load(Ordering::SeqCst) > 0
}

// Immage is quitting: no new shot starts, those under way finish. `false`: it
// stays open after all.
pub(crate) fn refuse_captures(on: bool) {
    CAPTURES.refusing.store(on, Ordering::SeqCst);
}

// Before a relaunch, which cannot be held back as quitting is: no new shot,
// and those under way saved. The page goes on once this answers.
#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_finish() {
    refuse_captures(true);
    let until = tokio::time::Instant::now() + std::time::Duration::from_secs(180);
    while still_capture_active() && tokio::time::Instant::now() < until {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

// That relaunch did not happen: shots are taken again.
#[tauri::command]
#[specta::specta]
pub(crate) fn camera_resume() {
    refuse_captures(false);
}

pub(crate) fn stop_gphoto_preview() {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    gphoto::preview::stop_all();
}

// The longest wait between capture options' shots (the interval's maximum).
const MAX_WAIT_MS: u32 = 3_600_000;

// Capture options' timer and interval wait here: the page's own timers slow
// down while its window is hidden, an IPC reply does not. Touches no camera
// and holds no lock; the page stops waiting on Stop and drops the reply.
#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_wait(ms: u32) {
    tokio::time::sleep(std::time::Duration::from_millis(u64::from(ms.min(MAX_WAIT_MS)))).await;
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn camera_release(camera: CameraRef) {
    match camera {
        CameraRef::Om { connection } => crate::om_capture::release(connection).await,
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        CameraRef::Gphoto { model, port } => gphoto::preview::release(&model, &port),
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        CameraRef::Gphoto { .. } => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn captures() -> &'static Captures {
        Box::leak(Box::new(Captures::new()))
    }

    #[test]
    fn a_shot_is_counted_until_it_is_saved_or_fails() {
        let captures = captures();
        let first = captures.hold().unwrap();
        let second = captures.hold().unwrap();
        drop(first);
        assert_eq!(captures.active.load(Ordering::SeqCst), 1);
        drop(second);
        assert_eq!(captures.active.load(Ordering::SeqCst), 0);
        let failed: Result<(), _> = tauri::async_runtime::block_on(captures.run(async { Err("noRaw".to_string()) }));
        assert_eq!(failed.unwrap_err(), "noRaw");
        assert_eq!(captures.active.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_dropped_command_leaves_its_shot_running() {
        let captures = captures();
        let (go, wait) = tokio::sync::oneshot::channel::<()>();
        let (done, saved) = std::sync::mpsc::channel();
        tauri::async_runtime::block_on(async {
            let shot = captures.run(async move {
                let _ = wait.await;
                done.send(captures.active.load(Ordering::SeqCst)).unwrap();
                Ok(())
            });
            assert!(tokio::time::timeout(Duration::from_millis(50), shot).await.is_err());
        });
        assert_eq!(captures.active.load(Ordering::SeqCst), 1);
        go.send(()).unwrap();
        assert_eq!(saved.recv_timeout(Duration::from_secs(5)).unwrap(), 1);
        let end = std::time::Instant::now() + Duration::from_secs(5);
        while captures.active.load(Ordering::SeqCst) != 0 {
            assert!(std::time::Instant::now() < end, "the hold was never released");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn no_shot_starts_once_quitting_refuses_them() {
        let captures = captures();
        let running = captures.hold().unwrap();
        captures.refusing.store(true, Ordering::SeqCst);
        let refused: Result<(), _> = tauri::async_runtime::block_on(captures.run(async { panic!("the shot ran") }));
        assert_eq!(refused.unwrap_err(), "busy");
        assert_eq!(captures.active.load(Ordering::SeqCst), 1);
        drop(running);
        assert_eq!(captures.active.load(Ordering::SeqCst), 0);
    }
}
