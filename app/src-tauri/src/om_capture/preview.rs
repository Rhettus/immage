// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use super::{
    check_shooting_mode, exposure::{ExposureCache, OmExposure, OmExposureChange},
    high_res, parse_connection, protocol, remaining, supported_model, Camera, CameraUse,
    CaptureFile, CaptureProgress, ConnectionTarget, OmConnection, PtpEvent, OK,
};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};
use std::time::{Duration, Instant};
use tauri::Manager;
use tokio::sync::oneshot;
use crate::camera::types::Setting;

pub(crate) mod controls;
use controls::{ControlResult, FocusCache, PreviewControl, PreviewFocusFrame};

const JPEG_LIMIT: u64 = 4 * 1024 * 1024;
const SETUP_TIMEOUT: Duration = Duration::from_secs(6);
const CLEANUP_TIMEOUT: Duration = Duration::from_secs(12);
const FRAME_TIMEOUT: Duration = Duration::from_secs(2);
const FRAME_INTERVAL: Duration = Duration::from_millis(25);
// the camera answers a frame read with DeviceBusy while it makes a shot
const DEVICE_BUSY: u16 = 0x2019;
const BUSY_LIMIT: Duration = Duration::from_secs(10);
const EMPTY_FRAME_INTERVAL: Duration = Duration::from_millis(10);
const PROPERTIES: [u16; 3] = [0xd0dc, 0xd052, 0xd06d];
const LIVE: [u32; 3] = [1, 1, 0x04000300];

enum SessionCommand {
    Control {
        control: PreviewControl,
        reply: oneshot::Sender<ControlResult>,
    },
    Exposure {
        change: Option<OmExposureChange>,
        reply: oneshot::Sender<Result<OmExposure, &'static str>>,
    },
    More {
        change: Option<(u16, u32)>,
        reply: oneshot::Sender<Result<Vec<Setting>, &'static str>>,
    },
    Capture {
        staged: File,
        // the shot the camera holds, without firing
        collect: bool,
        progress: tauri::ipc::Channel<CaptureProgress>,
        reply: oneshot::Sender<Result<(u32, CaptureFile), &'static str>>,
    },
}

impl SessionCommand {
    fn reject(self, code: &'static str) {
        match self {
            Self::Control { reply, .. } => {
                let _ = reply.send(Err(code));
            }
            Self::Exposure { reply, .. } => {
                let _ = reply.send(Err(code));
            }
            Self::More { reply, .. } => {
                let _ = reply.send(Err(code));
            }
            Self::Capture { reply, .. } => {
                let _ = reply.send(Err(code));
            }
        }
    }
}

pub(super) enum SessionDispatch<T> {
    Completed(Result<T, &'static str>),
    Inactive,
}

#[derive(Default)]
struct Preview {
    id: u32,
    status: &'static str,
    sequence: u32,
    jpeg: Option<Arc<[u8]>>,
    // bumped when the camera reports a change to a setting the page shows
    settings: u32,
    // bumped when the camera holds a shot of its own shutter for the page to collect
    shots: u32,
    channel: Option<tauri::ipc::Channel<PreviewStatus>>,
    command: Option<SessionCommand>,
    controlling: bool,
}

// Lock order: the CameraUse claim (an atomic, taken by whoever opens the
// camera) comes before PREVIEW. PREVIEW guards in-memory state only and is
// never held across camera, file or network I/O; no other lock is taken
// while it is held.
static PREVIEW: Mutex<Preview> = Mutex::new(Preview {
    id: 0,
    status: "ended",
    sequence: 0,
    jpeg: None,
    settings: 0,
    shots: 0,
    channel: None,
    command: None,
    controlling: false,
});
static PREVIEW_WAKE: Condvar = Condvar::new();

pub(crate) fn active() -> bool {
    matches!(
        PREVIEW.lock().unwrap().status,
        "starting" | "live" | "stalled" | "stopping"
    )
}

static STOP: AtomicBool = AtomicBool::new(false);

pub(crate) fn request_stop() {
    STOP.store(true, Ordering::Release);
    PREVIEW_WAKE.notify_all();
}

#[derive(Deserialize, Serialize)]
struct Recovery {
    #[serde(default)]
    address: Option<SocketAddr>,
    original: [u32; 3],
    attempted: u8,
    serial: String,
    session: u32,
}

pub(super) fn recovery_path(app: &tauri::AppHandle) -> Result<PathBuf, &'static str> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| "settings")?
        .join("om-preview-recovery.json"))
}

fn save_recovery(path: &Path, record: &Recovery) -> io::Result<()> {
    let parent = path.parent().ok_or_else(protocol)?;
    std::fs::create_dir_all(parent)?;
    let mut staged = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut staged, record)?;
    staged.as_file().sync_all()?;
    staged.persist(path)?;
    Ok(())
}

fn connect(
    target: &ConnectionTarget,
    deadline: Instant,
) -> io::Result<(Camera, String)> {
    let mut camera = Camera::connect(target, deadline)?;
    let info = camera.data(0x1001, &[], 64 * 1024)?;
    let supported = match supported_model(&info) {
        Ok(supported) => supported,
        Err(error) => {
            camera.close_on_drop();
            return Err(error);
        }
    };
    if !supported {
        camera.close_on_drop();
        return Err(protocol());
    }
    let serial = match camera_serial(&info) {
        Ok(serial) => serial,
        Err(error) => {
            camera.close_on_drop();
            return Err(error);
        }
    };
    // A disconnected preview can leave the camera's logical session open.
    // The vendor-compatible probe recovered by joining and closing it.
    camera.open_session(true)?;
    Ok((camera, serial))
}

pub(super) fn camera_serial(info: &[u8]) -> io::Result<String> {
    let (_, mut fields) = super::device_fields(info)?;
    super::ptp_string(&mut fields)?; // device version
    let serial = super::ptp_string(&mut fields)?;
    if serial.is_empty() {
        return Err(protocol());
    }
    Ok(serial)
}

fn current(camera: &mut Camera, prop: u16) -> io::Result<u32> {
    let descriptor = camera.data(0x1014, &[u32::from(prop)], 256)?;
    let header = descriptor.get(..5).ok_or_else(protocol)?;
    if u16::from_le_bytes([header[0], header[1]]) != prop || header[4] != 1 {
        return Err(protocol());
    }
    match ([header[2], header[3]], prop) {
        ([4, 0], 0xd0dc | 0xd052) => {
            let value = descriptor.get(7..9).ok_or_else(protocol)?;
            Ok(u32::from(u16::from_le_bytes(value.try_into().unwrap())))
        }
        ([6, 0], 0xd06d) => super::le32(&descriptor, 9),
        _ => Err(protocol()),
    }
}

fn write_property(camera: &mut Camera, prop: u16, value: u32) -> io::Result<u16> {
    let length = if prop == 0xd06d { 4 } else { 2 };
    let bytes = value.to_le_bytes();
    camera.exchange(
        0x1016,
        &[u32::from(prop)],
        Some(&bytes[..length]),
        io::sink(),
        0,
    )
}

// The camera appends metadata after EOI. Walk segment lengths and entropy
// markers so a marker-looking byte pair in an APP segment cannot end a frame.
fn jpeg_length(data: &[u8]) -> Option<usize> {
    if !data.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let mut at = 2;
    let mut in_scan = false;
    let mut saw_scan = false;
    loop {
        if in_scan {
            at += data.get(at..)?.iter().position(|&byte| byte == 0xff)?;
        }
        if *data.get(at)? != 0xff {
            return None;
        }
        while data.get(at) == Some(&0xff) {
            at += 1;
        }
        let marker = *data.get(at)?;
        at += 1;
        match marker {
            0xd9 => return saw_scan.then_some(at),
            0x00 | 0xd0..=0xd7 if in_scan => continue,
            0x00 | 0xd0..=0xd8 => return None,
            _ => {}
        }
        let length = u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?) as usize;
        if length < 2 {
            return None;
        }
        at += length;
        in_scan = marker == 0xda;
        saw_scan |= in_scan;
    }
}

fn update(status: &'static str, jpeg: Option<Arc<[u8]>>) {
    let changed;
    let notification = {
        let mut state = PREVIEW.lock().unwrap();
        changed = state.status != status;
        state.status = status;
        if let Some(jpeg) = jpeg {
            state.sequence = state.sequence.wrapping_add(1);
            state.jpeg = Some(jpeg);
        }
        if matches!(status, "ended" | "failed" | "recovery" | "stopping") {
            state.jpeg = None;
        }
        state.channel.clone().map(|channel| {
            (
                channel,
                PreviewStatus {
                    status: state.status,
                    sequence: state.sequence,
                    settings: state.settings,
                    shots: state.shots,
                },
            )
        })
    };
    if changed {
        super::trace::note(&format!("[session] live view {status}"));
    }
    if let Some((channel, payload)) = notification {
        let _ = channel.send(payload);
    }
}

fn event(camera: &mut Camera) -> io::Result<Option<PtpEvent>> {
    camera.try_event()
}

/// Tells the page that a setting it shows changed on the camera, set on
/// the body or changed by the camera after another write (High Res Shot
/// narrows the drive modes), so it reads the settings again.
fn settings_changed() {
    notify(|state| state.settings = state.settings.wrapping_add(1));
}

fn notify(change: impl FnOnce(&mut Preview)) {
    let notification = {
        let mut state = PREVIEW.lock().unwrap();
        change(&mut state);
        state.channel.clone().map(|channel| {
            (
                channel,
                PreviewStatus {
                    status: state.status,
                    sequence: state.sequence,
                    settings: state.settings,
                    shots: state.shots,
                },
            )
        })
    };
    if let Some((channel, payload)) = notification {
        let _ = channel.send(payload);
    }
}

const QUIET: Duration = Duration::from_millis(500);
const ASK_AGAIN: Duration = Duration::from_secs(1);
const TELL_AGAIN: Duration = Duration::from_secs(10);
const COLLECT_PAUSE: Duration = Duration::from_secs(3);

/// A shot made with the camera's own shutter. Live view keeps shots in the
/// camera's memory, where one waits, holding the camera up, until it is read.
/// The page is told, as it knows the folder and the name, and collects it with
/// SessionCommand::Capture.
struct BodyShots {
    waiting: bool,
    announced: Option<Instant>,
    asked: Instant,
}

impl BodyShots {
    fn new(camera: &mut Camera) -> io::Result<Self> {
        let mut shots = Self { waiting: false, announced: None, asked: Instant::now() };
        // one an earlier live view left
        shots.ask(camera)?;
        Ok(shots)
    }

    fn ask(&mut self, camera: &mut Camera) -> io::Result<()> {
        camera.set_deadline(Instant::now() + FRAME_TIMEOUT);
        self.waiting = high_res::waiting(camera)?;
        self.announced = None;
        self.asked = Instant::now();
        Ok(())
    }

    /// The announcement can be missed or not come: without frames, ask.
    fn check(&mut self, camera: &mut Camera, last_frame: Instant) -> io::Result<()> {
        if !self.waiting && last_frame.elapsed() >= QUIET && self.asked.elapsed() >= ASK_AGAIN {
            self.ask(camera)?;
        }
        Ok(())
    }

    /// Tells the page, again while the shot stays. True while the page has a
    /// moment to collect it before frames are asked for again.
    fn announce(&mut self) -> bool {
        if !self.waiting {
            return false;
        }
        if self.announced.is_none_or(|at| at.elapsed() >= TELL_AGAIN) {
            super::trace::note("[session] the camera holds a shot of its own shutter");
            self.announced = Some(Instant::now());
            notify(|state| state.shots = state.shots.wrapping_add(1));
        }
        self.announced.is_some_and(|at| at.elapsed() < COLLECT_PAUSE)
    }
}

fn run_session_command(
    camera: &mut Camera,
    command: SessionCommand,
    magnified: &mut bool,
    focus_cache: &mut FocusCache,
    exposure_cache: &mut ExposureCache,
    shots: &mut BodyShots,
) -> io::Result<()> {
    match command {
        SessionCommand::Control { control, reply } => {
            let result = if STOP.load(Ordering::Acquire) || reply.is_closed() {
                Ok(Err("stopped"))
            } else {
                controls::run(camera, control, magnified, focus_cache)
            };
            PREVIEW.lock().unwrap().controlling = false;
            super::trace::note(&format!(
                "[session] control: {}",
                match &result {
                    Ok(Ok(_)) => "done".to_owned(),
                    Ok(Err(code)) => (*code).to_owned(),
                    Err(e) => format!("error {:?}", e.kind()),
                }
            ));
            match result {
                Ok(outcome) => {
                    let _ = reply.send(outcome);
                    Ok(())
                }
                Err(error) => {
                    let _ = reply.send(Err("connection"));
                    Err(error)
                }
            }
        }
        SessionCommand::Exposure { change, reply } => {
            let outcome = if STOP.load(Ordering::Acquire) || reply.is_closed() {
                super::trace::note("[session] exposure: stopped before it ran");
                Err("stopped")
            } else {
                camera.set_deadline(Instant::now() + Duration::from_secs(10));
                Ok(super::exposure::run_on_camera(
                    camera,
                    change,
                    Some(exposure_cache),
                ))
            };
            let _ = reply.send(outcome);
            PREVIEW.lock().unwrap().controlling = false;
            Ok(())
        }
        SessionCommand::More { change, reply } => {
            let outcome = if STOP.load(Ordering::Acquire) || reply.is_closed() {
                super::trace::note("[session] more: stopped before it ran");
                Err("stopped")
            } else {
                camera.set_deadline(Instant::now() + Duration::from_secs(10));
                Ok(super::more::run_more(camera, change))
            };
            let _ = reply.send(outcome);
            PREVIEW.lock().unwrap().controlling = false;
            Ok(())
        }
        SessionCommand::Capture {
            staged,
            collect,
            progress,
            reply,
        } => {
            if STOP.load(Ordering::Acquire) || reply.is_closed() {
                let _ = reply.send(Err("busy"));
                PREVIEW.lock().unwrap().controlling = false;
                return Ok(());
            }
            camera.set_deadline(Instant::now() + Duration::from_secs(70));
            let mut writer = io::BufWriter::with_capacity(256 * 1024, staged);
            let report = |event| {
                let _ = progress.send(event);
            };
            let outcome = if collect {
                high_res::collect(camera, &mut writer, &report)
            } else {
                check_shooting_mode(camera).and_then(|high_res| {
                    // Drain any already-buffered live-view events before firing.
                    while matches!(event(camera), Ok(Some(_))) {}
                    high_res::capture(camera, high_res, &mut writer, &report).map(|size| (size, CaptureFile::Raw))
                })
            };
            drop(writer);
            let fatal = matches!(
                outcome,
                Err("uncertain" | "releaseUnconfirmed" | "noRaw")
            );
            super::trace::note(&format!("[session] capture: {:?}", outcome));
            let _ = reply.send(outcome);
            PREVIEW.lock().unwrap().controlling = false;
            if fatal {
                return Err(protocol());
            }
            // the next of a burst, or one that kept this shutter from firing
            shots.ask(camera)
        }
    }
}

fn preview_frames(camera: &mut Camera, magnified: &mut bool) -> io::Result<()> {
    let mut last_frame = Instant::now();
    let mut focus_cache = FocusCache::default();
    let mut exposure_cache = ExposureCache::default();
    // the camera stops live view while its menu is open, and settings
    // changed there cannot be read until frames come back
    let mut stalled = false;
    let mut shots = BodyShots::new(camera)?;
    while !STOP.load(Ordering::Acquire) {
        let pending = PREVIEW.lock().unwrap().command.take();
        if let Some(command) = pending {
            run_session_command(
                camera,
                command,
                magnified,
                &mut focus_cache,
                &mut exposure_cache,
                &mut shots,
            )?;
            last_frame = Instant::now();
            if STOP.load(Ordering::Acquire) {
                break;
            }
            continue;
        }
        shots.check(camera, last_frame)?;
        if shots.announce() {
            let guard = PREVIEW.lock().unwrap();
            if !STOP.load(Ordering::Acquire) && guard.command.is_none() {
                let _ = PREVIEW_WAKE.wait_timeout(guard, FRAME_INTERVAL);
            }
            continue;
        }
        let frame_start = Instant::now();
        camera.set_deadline(frame_start + FRAME_TIMEOUT);
        let mut data = Vec::new();
        match camera.operation(0x9484, &[], &mut data, JPEG_LIMIT)? {
            OK => {}
            DEVICE_BUSY if shots.waiting || last_frame.elapsed() < BUSY_LIMIT => data.clear(),
            _ => return Err(protocol()),
        }
        if STOP.load(Ordering::Acquire) {
            break;
        }
        let got_frame = if let Some(length) = jpeg_length(&data) {
            data.truncate(length);
            update("live", Some(data.into()));
            last_frame = Instant::now();
            if std::mem::take(&mut stalled) {
                settings_changed();
            }
            true
        } else if !data.is_empty() {
            return Err(protocol());
        } else {
            if last_frame.elapsed() >= FRAME_TIMEOUT {
                update("stalled", None);
                stalled = true;
            }
            false
        };
        match event(camera)? {
            Some(PtpEvent { code: 0xc108, param1 }) if u16::try_from(param1).is_ok_and(super::exposure::shown) => {
                settings_changed();
            }
            Some(PtpEvent { code: high_res::ITEM_READY_CODE, .. }) => shots.waiting = true,
            _ => {}
        }
        let target = if got_frame {
            FRAME_INTERVAL
        } else {
            EMPTY_FRAME_INTERVAL
        };
        if let Some(wait) = target.checked_sub(frame_start.elapsed()) {
            let guard = PREVIEW.lock().unwrap();
            if !STOP.load(Ordering::Acquire) && guard.command.is_none() {
                let _ = PREVIEW_WAKE.wait_timeout(guard, wait);
            }
        }
    }
    Ok(())
}

fn restore(
    camera: Option<Camera>,
    target: &ConnectionTarget,
    record: &Recovery,
    path: &Path,
) -> io::Result<()> {
    let deadline = Instant::now() + CLEANUP_TIMEOUT;
    let mut camera = match camera {
        Some(mut camera) => {
            camera.close_on_drop();
            camera
        }
        None => {
            let (mut camera, serial) = connect(target, deadline)?;
            camera.close_on_drop();
            if serial != record.serial {
                return Err(protocol());
            }
            camera
        }
    };
    for index in (0..PROPERTIES.len()).rev() {
        if record.attempted & (1 << index) == 0 {
            continue;
        }
        let prop = PROPERTIES[index];
        camera.set_deadline(Instant::now() + remaining(deadline, FRAME_TIMEOUT)?);
        if current(&mut camera, prop)? != record.original[index] {
            camera.set_deadline(Instant::now() + remaining(deadline, FRAME_TIMEOUT)?);
            // A rejected write leaves the connection synchronized. Continue
            // restoring other properties and let fresh readback decide.
            write_property(&mut camera, prop, record.original[index])?;
        }
    }
    drop(camera);
    for attempt in 0..2 {
        if attempt > 0 {
            std::thread::sleep(remaining(deadline, Duration::from_millis(250))?);
        }
        if let Ok((mut verifier, serial)) = connect(target, deadline) {
            let restored = serial == record.serial
                && PROPERTIES
                    .iter()
                    .zip(record.original)
                    .enumerate()
                    .filter(|(index, _)| record.attempted & (1 << index) != 0)
                    .all(|(_, (&prop, expected))| {
                        current(&mut verifier, prop).is_ok_and(|value| value == expected)
                    });
            if restored {
                return std::fs::remove_file(path);
            }
            verifier.close_on_drop();
        }
    }
    Err(protocol())
}

pub(super) fn with_direct_capture<T>(
    mut camera: Camera,
    target: &ConnectionTarget,
    serial: String,
    path: &Path,
    capture: impl FnOnce(&mut Camera) -> Result<T, &'static str>,
) -> Result<T, &'static str> {
    let address = target.wifi_address();
    let target_prop = current(&mut camera, PROPERTIES[0]).map_err(|_| "settings")?;
    let control = current(&mut camera, PROPERTIES[1]).map_err(|_| "settings")?;
    let mut record = Recovery {
        address,
        original: [target_prop, control, 0],
        attempted: 0,
        serial,
        session: 0,
    };
    let result = (|| {
        for index in 0..2 {
            if record.original[index] == LIVE[index] {
                continue;
            }
            record.attempted |= 1 << index;
            save_recovery(path, &record).map_err(|_| "recovery")?;
            if write_property(&mut camera, PROPERTIES[index], LIVE[index])
                .map_err(|_| "settings")?
                != OK
                || current(&mut camera, PROPERTIES[index]).map_err(|_| "settings")? != LIVE[index]
            {
                return Err("settings");
            }
        }
        capture(&mut camera)
    })();
    if record.attempted != 0 {
        // Keep a successfully received RAW even if verification has to be
        // retried at the next live view. The recovery record remains on disk.
        let restored = if result.is_ok() {
            restore(Some(camera), target, &record, path)
        } else {
            camera.close_on_drop();
            drop(camera);
            restore(None, target, &record, path)
        };
        if restored.is_err() && matches!(result, Err("settings")) {
            return Err("recovery");
        }
    }
    result
}

fn run(
    target: &ConnectionTarget,
    path: &Path,
    recover: bool,
    id: u32,
) -> io::Result<()> {
    if path.try_exists()? {
        update("stopping", None);
        let mut record: Recovery = serde_json::from_slice(&std::fs::read(path)?)?;
        if record.attempted >= 1 << PROPERTIES.len() {
            return Err(protocol());
        }
        // A restart may assign a different address; restore checks the camera
        // serial before it sends any writes.
        record.address = target.wifi_address();
        restore(None, target, &record, path)?;
    }
    if recover || STOP.load(Ordering::Acquire) {
        return Ok(());
    }
    update("starting", None);
    let (mut camera, serial) = connect(target, Instant::now() + SETUP_TIMEOUT)?;
    let control = current(&mut camera, 0xd052)?;
    let target_prop = current(&mut camera, 0xd0dc)?;
    let preview = current(&mut camera, 0xd06d)?;
    let original = [target_prop, control, preview];
    let mut record = Recovery {
        address: target.wifi_address(),
        original,
        attempted: 0,
        serial,
        session: id,
    };
    save_recovery(path, &record)?;
    let mut magnified = false;
    let result = (|| {
        for (index, prop) in PROPERTIES.into_iter().enumerate() {
            if STOP.load(Ordering::Acquire) {
                return Ok(());
            }
            if original[index] != LIVE[index] {
                record.attempted |= 1 << index;
                save_recovery(path, &record)?;
                camera.set_deadline(Instant::now() + SETUP_TIMEOUT);
                if write_property(&mut camera, prop, LIVE[index])? != OK {
                    return Err(protocol());
                }
                if prop == 0xd0dc {
                    camera.set_deadline(Instant::now() + FRAME_TIMEOUT);
                    if current(&mut camera, prop)? != LIVE[index] {
                        return Err(protocol());
                    }
                }
            }
        }
        if STOP.load(Ordering::Acquire) {
            return Ok(());
        }
        camera.set_deadline(Instant::now() + SETUP_TIMEOUT);
        camera.data(0x9486, &[], 64 * 1024)?;
        camera.data(0x1014, &[0xd121], 256)?;
        preview_frames(&mut camera, &mut magnified)
    })();
    update("stopping", None);
    let result = result.and_then(|()| {
        if magnified {
            camera.set_deadline(Instant::now() + FRAME_TIMEOUT);
            if write_property(&mut camera, 0xd04b, 3)? != OK {
                return Err(protocol());
            }
        }
        Ok(())
    });
    if result.is_err() {
        camera.session_open = false;
        camera.close_on_drop();
    }
    if record.attempted == 0 {
        std::fs::remove_file(path)?;
        return result;
    }
    if result.is_err() {
        drop(camera);
        restore(None, target, &record, path)?;
    } else {
        restore(Some(camera), target, &record, path)?;
    }
    result
}

pub(crate) async fn om_preview_recovery_pending(app: tauri::AppHandle) -> Result<bool, String> {
    let path = recovery_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        path.try_exists().map_err(|_| "recovery".to_owned())
    })
    .await
    .map_err(|_| "recovery".to_owned())?
}

pub(crate) async fn discard_om_preview_recovery(
    app: tauri::AppHandle,
    connection: OmConnection,
) -> Result<(), String> {
    let path = recovery_path(&app)?;
    let target = parse_connection(connection)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _camera_use = CameraUse::acquire()?;
        let record: Recovery =
            serde_json::from_slice(&std::fs::read(&path).map_err(|_| "recovery")?)
                .map_err(|_| "recovery")?;
        let (mut camera, serial) =
            connect(&target, Instant::now() + SETUP_TIMEOUT).map_err(|_| "connect")?;
        // Verify the same camera is in its ordinary card-capture state before
        // removing the shutter interlock. Discard never changes its settings.
        if serial != record.serial {
            camera.close_on_drop();
            return Err("recovery");
        }
        for (prop, expected) in PROPERTIES.into_iter().zip([2, 2, 0]) {
            if current(&mut camera, prop).ok() != Some(expected) {
                camera.close_on_drop();
                return Err("recovery");
            }
        }
        std::fs::remove_file(path).map_err(|_| "recovery")
    })
    .await
    .map_err(|_| "recovery")?
    .map_err(String::from)
}

pub(crate) async fn start_om_preview(
    app: tauri::AppHandle,
    connection: OmConnection,
    recover: bool,
    on_status: tauri::ipc::Channel<PreviewStatus>,
) -> Result<u32, String> {
    let path = recovery_path(&app)?;
    let target = parse_connection(connection)?;
    let camera_use = CameraUse::acquire()?;
    let id = {
        let mut state = PREVIEW.lock().unwrap();
        if super::CAMERA_CLOSING.load(Ordering::Acquire) {
            return Err("busy".into());
        }
        STOP.store(false, Ordering::Release);
        state.id = state.id.wrapping_add(1);
        state.status = if recover { "stopping" } else { "starting" };
        state.sequence = 0;
        state.jpeg = None;
        state.channel = Some(on_status);
        state.id
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = std::panic::catch_unwind(|| run(&target, &path, recover, id))
            .unwrap_or_else(|_| Err(protocol()));
        let status = match &result {
            Ok(_) => "ended",
            _ if path.try_exists().unwrap_or(true) => "recovery",
            // a USB cause the page can explain (mode, permission, held)
            Err(error) => match super::connect_error(error) {
                "connect" => "failed",
                code => code,
            },
        };
        // Publish terminal status under the lock after releasing camera
        // ownership, so exposure can open a session as soon as stop ends.
        let (pending, notification) = {
            let mut state = PREVIEW.lock().unwrap_or_else(|error| error.into_inner());
            drop(camera_use);
            state.status = status;
            state.jpeg = None;
            state.controlling = false;
            let pending = state.command.take();
            let notification = state.channel.take().map(|channel| {
                (
                    channel,
                    PreviewStatus {
                        status,
                        sequence: state.sequence,
                        settings: state.settings,
                        shots: state.shots,
                    },
                )
            });
            (pending, notification)
        };
        if let Some(command) = pending {
            command.reject("stopped");
        }
        if let Some((channel, payload)) = notification {
            let _ = channel.send(payload);
        }
    });
    Ok(id)
}

pub(super) async fn try_exposure(
    change: Option<OmExposureChange>,
) -> SessionDispatch<OmExposure> {
    let (tx, rx) = oneshot::channel();
    {
        let mut state = PREVIEW.lock().unwrap_or_else(|error| error.into_inner());
        match state.status {
            // a read may run while live view is stalled: the camera stops
            // live view while its menu is open but still answers, so the
            // settings changed there can follow; a change waits for live view
            status @ ("live" | "stalled") if !STOP.load(Ordering::Acquire) && (status == "live" || change.is_none()) => {
                if state.controlling {
                    drop(state);
                    super::trace::note_later(format!("[session] {} refused: busy with another command", "exposure"));
                    return SessionDispatch::Completed(Err("busy"));
                }
                state.controlling = true;
                state.command = Some(SessionCommand::Exposure { change, reply: tx });
            }
            status @ ("starting" | "stalled" | "stopping") => {
                drop(state);
                super::trace::note_later(format!("[session] {} refused: live view {status}", "exposure"));
                return SessionDispatch::Completed(Err("busy"));
            }
            _ => return SessionDispatch::Inactive,
        }
    }
    PREVIEW_WAKE.notify_all();
    match rx.await {
        Ok(result) => SessionDispatch::Completed(result),
        Err(_) => SessionDispatch::Completed(Err("connect")),
    }
}

pub(super) async fn try_more(change: Option<(u16, u32)>) -> SessionDispatch<Vec<Setting>> {
    let (tx, rx) = oneshot::channel();
    {
        let mut state = PREVIEW.lock().unwrap_or_else(|error| error.into_inner());
        match state.status {
            // reads while stalled, as for exposure
            status @ ("live" | "stalled") if !STOP.load(Ordering::Acquire) && (status == "live" || change.is_none()) => {
                if state.controlling {
                    drop(state);
                    super::trace::note_later(format!("[session] {} refused: busy with another command", "more"));
                    return SessionDispatch::Completed(Err("busy"));
                }
                state.controlling = true;
                state.command = Some(SessionCommand::More { change, reply: tx });
            }
            status @ ("starting" | "stalled" | "stopping") => {
                drop(state);
                super::trace::note_later(format!("[session] {} refused: live view {status}", "more"));
                return SessionDispatch::Completed(Err("busy"));
            }
            _ => return SessionDispatch::Inactive,
        }
    }
    PREVIEW_WAKE.notify_all();
    match rx.await {
        Ok(result) => SessionDispatch::Completed(result),
        Err(_) => SessionDispatch::Completed(Err("connect")),
    }
}

pub(super) async fn try_capture(
    staged: File,
    collect: bool,
    progress: tauri::ipc::Channel<CaptureProgress>,
) -> SessionDispatch<(u32, CaptureFile)> {
    let (tx, rx) = oneshot::channel();
    {
        let mut state = PREVIEW.lock().unwrap_or_else(|error| error.into_inner());
        match state.status {
            // a shot of the camera's own shutter can be what stalls live view,
            // or keeps its first frame from coming
            status @ ("starting" | "live" | "stalled") if !STOP.load(Ordering::Acquire) && (status == "live" || collect) => {
                if state.controlling {
                    drop(state);
                    super::trace::note_later(format!("[session] {} refused: busy with another command", "capture"));
                    return SessionDispatch::Completed(Err("busy"));
                }
                state.controlling = true;
                state.command = Some(SessionCommand::Capture {
                    staged,
                    collect,
                    progress,
                    reply: tx,
                });
            }
            status @ ("starting" | "stalled" | "stopping") => {
                drop(state);
                super::trace::note_later(format!("[session] {} refused: live view {status}", "capture"));
                return SessionDispatch::Completed(Err("busy"));
            }
            _ => return SessionDispatch::Inactive,
        }
    }
    PREVIEW_WAKE.notify_all();
    match rx.await {
        Ok(result) => SessionDispatch::Completed(result),
        Err(_) => SessionDispatch::Completed(Err("uncertain")),
    }
}

pub(crate) async fn control_om_preview(
    id: u32,
    control: PreviewControl,
) -> Result<Option<PreviewFocusFrame>, String> {
    if !control.valid() {
        return Err("target".into());
    }
    let (tx, rx) = oneshot::channel();
    {
        let mut state = PREVIEW.lock().unwrap_or_else(|error| error.into_inner());
        if state.id != id || state.status != "live" || STOP.load(Ordering::Acquire) {
            return Err("stopped".into());
        }
        if state.controlling {
            drop(state);
            super::trace::note_later("[session] control refused: busy with another command".into());
            return Err("busy".into());
        }
        state.controlling = true;
        state.command = Some(SessionCommand::Control { control, reply: tx });
    }
    PREVIEW_WAKE.notify_all();
    // The worker handles this between frame polls. Dropping this request
    // cannot interrupt a camera press/release already in progress.
    rx.await.map_err(|_| "stopped")?.map_err(str::to_owned)
}

pub(crate) fn stop_om_preview(id: u32) {
    let state = PREVIEW.lock().unwrap();
    if state.id == id {
        request_stop();
    }
}

#[derive(Serialize, specta::Type)]
pub(crate) struct PreviewStatus {
    status: &'static str,
    sequence: u32,
    settings: u32,
    shots: u32,
}

impl PreviewStatus {
    pub(crate) fn new(status: &'static str, sequence: u32, settings: u32) -> Self {
        Self {
            status,
            sequence,
            settings,
            shots: 0,
        }
    }
}

pub(crate) async fn om_preview_frame(id: u32, sequence: u32) -> crate::bindings::Frame {
    let jpeg = {
        let state = PREVIEW.lock().unwrap();
        if state.id == id && state.sequence == sequence {
            state.jpeg.clone()
        } else {
            None
        }
    };
    crate::bindings::Frame(tauri::ipc::Response::new(
        jpeg.map_or_else(Vec::new, |jpeg| jpeg.to_vec()),
    ))
}

#[cfg(test)]
mod tests {
    use super::super::{le32, Channel, IO_TIMEOUT};
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn preview_jpeg_skips_app_payload_and_trims_camera_trailer() {
        let frame = [
            0xff, 0xd8, 0xff, 0xe1, 0, 4, 0xff, 0xd9, 0xff, 0xda, 0, 2, 0xff, 0, 0xd9, 0xff, 0xd0,
            10, 0xff, 0xd9, 4, 5, 6,
        ];
        assert_eq!(jpeg_length(&frame), Some(20));
        assert_eq!(jpeg_length(&frame[..19]), None);
        assert_eq!(jpeg_length(&frame[2..]), None);
    }

    #[test]
    fn property_write_uses_vendor_framing_and_empty_frames_are_valid() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let deadline = Instant::now() + SETUP_TIMEOUT;
        let simulator = std::thread::spawn(move || {
            let mut commands = Channel {
                socket: listener.accept().unwrap().0,
                deadline,
                idle_timeout: IO_TIMEOUT,
            };
            let request = commands.expect(6).unwrap();
            assert_eq!(le32(&request, 0).unwrap(), 2);
            assert_eq!(&request[4..6], &0x1016u16.to_le_bytes());
            assert_eq!(le32(&request, 10).unwrap(), 0xd06d);
            assert_eq!(
                commands.expect(9).unwrap(),
                [1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0]
            );
            assert_eq!(commands.expect(12).unwrap(), [1, 0, 0, 0, 0, 3, 0, 4]);
            commands.send(7, &[1, 0x20, 1, 0, 0, 0]).unwrap();
            let request = commands.expect(6).unwrap();
            assert_eq!(request.len(), 10);
            assert_eq!(le32(&request, 0).unwrap(), 1);
            assert_eq!(&request[4..6], &0x9484u16.to_le_bytes());
            commands
                .send(9, &[2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
                .unwrap();
            commands.send(12, &[2, 0, 0, 0]).unwrap();
            commands.send(7, &[1, 0x20, 2, 0, 0, 0]).unwrap();
        });
        let commands = Channel::open(address, deadline).unwrap();
        let events = Channel {
            socket: commands.socket.try_clone().unwrap(),
            deadline,
            idle_timeout: IO_TIMEOUT,
        };
        let mut camera = Camera::from_wifi_channels(commands, events, deadline);
        assert_eq!(write_property(&mut camera, 0xd06d, LIVE[2]).unwrap(), OK);
        assert!(camera.data(0x9484, &[], JPEG_LIMIT).unwrap().is_empty());
        simulator.join().unwrap();
    }

    #[test]
    fn recovery_deserializes_with_and_without_address() {
        let legacy_wifi = r#"{"address":"192.168.0.10:15740","original":[2,2,0],"attempted":1,"serial":"ABC123","session":4}"#;
        let parsed: Recovery = serde_json::from_str(legacy_wifi).unwrap();
        assert_eq!(parsed.address, Some("192.168.0.10:15740".parse().unwrap()));
        assert_eq!(parsed.serial, "ABC123");

        let usb_omitted = r#"{"original":[2,2,0],"attempted":3,"serial":"USB123","session":0}"#;
        let parsed: Recovery = serde_json::from_str(usb_omitted).unwrap();
        assert_eq!(parsed.address, None);
        assert_eq!(parsed.serial, "USB123");

        let usb_null = r#"{"address":null,"original":[2,2,0],"attempted":3,"serial":"USB123","session":0}"#;
        let parsed: Recovery = serde_json::from_str(usb_null).unwrap();
        assert_eq!(parsed.address, None);
    }

    fn raw_info(size: usize) -> Vec<u8> {
        [&2u32.to_le_bytes()[..], b"FRO.", &(size as u32).to_le_bytes(), &[0; 4], &0x7f02u32.to_le_bytes(), &[0; 2]].concat()
    }

    // A camera with the capture target in memory: it holds each shot of its
    // own shutter and is busy until the shot is read.
    fn body_shots_are_collected(announced: bool, left_over: bool) {
        let _lock = super::super::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let deadline = Instant::now() + Duration::from_secs(30);
        let simulator = std::thread::spawn(move || {
            let open = |listener: &TcpListener| Channel { socket: listener.accept().unwrap().0, deadline, idle_timeout: Duration::from_secs(30) };
            let (mut commands, mut events) = (open(&listener), open(&listener));
            let burst = vec![&b"first raw"[..], &b"second raw"[..]];
            let mut held = if left_over { burst.clone() } else { Vec::new() };
            let mut frames = 0;
            let mut fired = false;
            while let Ok(request) = commands.expect(6) {
                let opcode = u16::from_le_bytes([request[4], request[5]]);
                let param = |k: usize| le32(&request, 10 + 4 * k).unwrap();
                let id = request[6..10].to_vec();
                let mut status = OK;
                let data = match opcode {
                    0x9484 => {
                        frames += 1;
                        if frames == 3 && !left_over {
                            held = burst.clone();
                            if announced {
                                events.send(8, &[&0xc104u16.to_le_bytes()[..], &[0; 16]].concat()).unwrap();
                            }
                        }
                        if !held.is_empty() {
                            status = DEVICE_BUSY;
                        }
                        Vec::new()
                    }
                    0x9495 => held.first().map_or_else(Vec::new, |raw| raw_info(raw.len())),
                    0x9493 => {
                        let raw = held[0];
                        assert_eq!((param(0), param(1), param(2), param(3)), (0x7f02, 0, raw.len() as u32, 1));
                        held.remove(0);
                        raw.to_vec()
                    }
                    0x1015 if param(0) == 0xd00d => vec![0x20, 0],
                    0x1015 if param(0) == 0xd009 => vec![1, 0],
                    super::super::SHUTTER => {
                        fired = true;
                        Vec::new()
                    }
                    other => panic!("unexpected operation {other:04x}"),
                };
                if !data.is_empty() {
                    commands.send(9, &[&id[..], &(data.len() as u64).to_le_bytes()].concat()).unwrap();
                    commands.send(12, &[&id[..], &data].concat()).unwrap();
                }
                commands.send(7, &[&status.to_le_bytes()[..], &id].concat()).unwrap();
            }
            (held.len(), fired)
        });
        let mut camera = Camera::from_wifi_channels(
            Channel::open(address, deadline).unwrap(),
            Channel::open(address, deadline).unwrap(),
            deadline,
        );
        STOP.store(false, Ordering::Release);
        let start = {
            let mut state = PREVIEW.lock().unwrap();
            state.status = if left_over { "starting" } else { "live" };
            state.controlling = false;
            state.command = None;
            state.shots
        };
        let session = std::thread::spawn(move || {
            let result = preview_frames(&mut camera, &mut false);
            camera.session_open = false;
            result
        });
        for (n, want) in [&b"first raw"[..], b"second raw"].into_iter().enumerate() {
            let until = Instant::now() + Duration::from_secs(8);
            while PREVIEW.lock().unwrap().shots.wrapping_sub(start) as usize <= n {
                assert!(Instant::now() < until, "shot {n} is not announced");
                std::thread::sleep(Duration::from_millis(10));
            }
            let staged = tempfile::NamedTempFile::new().unwrap();
            let result = tauri::async_runtime::block_on(try_capture(
                staged.reopen().unwrap(), true, tauri::ipc::Channel::new(|_| Ok(()))));
            let SessionDispatch::Completed(result) = result else { panic!("no session") };
            assert_eq!(result, Ok((want.len() as u32, CaptureFile::Raw)));
            assert_eq!(std::fs::read(staged.path()).unwrap(), want);
        }
        // frames go on, and nothing more is announced
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(PREVIEW.lock().unwrap().shots.wrapping_sub(start), 2);
        request_stop();
        session.join().unwrap().unwrap();
        PREVIEW.lock().unwrap().status = "ended";
        STOP.store(false, Ordering::Release);
        assert_eq!(simulator.join().unwrap(), (0, false), "everything is read and the shutter never fires");
    }

    #[test]
    fn a_burst_of_the_cameras_own_shutter_is_collected() {
        body_shots_are_collected(true, false);
    }

    #[test]
    fn a_body_shot_whose_event_is_missed_is_collected() {
        body_shots_are_collected(false, false);
    }

    #[test]
    fn a_shot_left_from_before_is_collected_when_live_view_starts() {
        body_shots_are_collected(true, true);
    }
}
