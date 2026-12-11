// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A live session owns its camera on one blocking thread. Settings and still
//! capture queued on that session take priority over the next preview frame.

use super::{Api, Handle, Object};
use crate::{
    bindings::Frame,
    camera::types::{CameraControl, CameraSettings, SettingChange},
    om_capture::{preview::PreviewStatus, trace, CaptureNaming, CaptureProgress, SavedCapture},
};
use std::{
    ffi::c_int,
    path::PathBuf,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc::{self, Receiver, RecvTimeoutError, SyncSender, TrySendError},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::ipc::{Channel, Response};
use tokio::sync::oneshot;

const ID_BIT: u32 = 1 << 31;
const FRAME_INTERVAL: Duration = Duration::from_millis(90);
const STALLED_AFTER: Duration = Duration::from_secs(2);
const GIVE_UP_AFTER: Duration = Duration::from_secs(12);

static NEXT_ID: AtomicU32 = AtomicU32::new(0);
// Registry and latest frame share this lock. No camera, channel send, or file
// operation runs while it is held, and it never nests with an OM or trace lock.
static SESSION: Mutex<Registry> = Mutex::new(Registry {
    preview: None,
    reserved: false,
});

#[derive(Default)]
struct Registry {
    preview: Option<Session>,
    reserved: bool,
}

struct Session {
    id: u32,
    model: String,
    port: String,
    stop: Arc<AtomicBool>,
    capturing: Arc<AtomicBool>,
    commands: SyncSender<Command>,
    latest: Option<(u32, Arc<[u8]>)>,
}

enum Command {
    Settings(
        Option<SettingChange>,
        oneshot::Sender<Result<CameraSettings, String>>,
    ),
    Capture(
        PathBuf,
        Option<CaptureNaming>,
        Channel<CaptureProgress>,
        oneshot::Sender<Result<SavedCapture, String>>,
    ),
    Focus(CameraControl, oneshot::Sender<Result<(), String>>),
}

fn session() -> std::sync::MutexGuard<'static, Registry> {
    SESSION.lock().unwrap_or_else(|error| error.into_inner())
}

pub(in crate::camera) fn owns_id(id: u32) -> bool {
    id & ID_BIT != 0
}

pub(in crate::camera) fn start(
    directory: PathBuf,
    model: String,
    port: String,
    channel: Channel<PreviewStatus>,
) -> Result<u32, String> {
    let id = ID_BIT | (NEXT_ID.fetch_add(1, Ordering::Relaxed) & !ID_BIT);
    let stop = Arc::new(AtomicBool::new(false));
    let capturing = Arc::new(AtomicBool::new(false));
    let (commands, receiver) = mpsc::sync_channel(1);
    {
        let mut registry = session();
        if registry.preview.is_some() || registry.reserved {
            return Err("busy".into());
        }
        registry.preview = Some(Session {
            id,
            model: model.clone(),
            port: port.clone(),
            stop: stop.clone(),
            capturing: capturing.clone(),
            commands,
            latest: None,
        });
    }
    tauri::async_runtime::spawn_blocking(move || {
        trace::note(&format!("[gphoto] live view start model={model:?}"));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            run(
                id,
                directory,
                (&model, &port),
                &stop,
                &capturing,
                &receiver,
                &channel,
            )
        }))
        .unwrap_or_else(|_| Err("preview worker panicked".into()));
        {
            let mut registry = session();
            if registry
                .preview
                .as_ref()
                .is_some_and(|active| active.id == id)
            {
                registry.preview.take();
            }
        }
        drop(receiver);
        let status = match &result {
            _ if stop.load(Ordering::Acquire) => "ended",
            Ok(()) => "ended",
            Err(error) if error == "usbHeld" => "usbHeld",
            Err(_) => "failed",
        };
        trace::note(&format!("[gphoto] live view {status} result={result:?}"));
        let _ = channel.send(PreviewStatus::new(status, 0, 0));
    });
    Ok(id)
}

pub(in crate::camera) fn stop(id: u32) {
    if let Some(active) = session().preview.as_ref().filter(|active| active.id == id) {
        active.stop.store(true, Ordering::Release);
    }
}

pub(in crate::camera) fn stop_all() {
    if let Some(active) = session().preview.as_ref() {
        active.stop.store(true, Ordering::Release);
    }
}

pub(in crate::camera) fn active() -> bool {
    session().preview.is_some()
}

pub(in crate::camera) fn capture_active() -> bool {
    session()
        .preview
        .as_ref()
        .is_some_and(|active| active.capturing.load(Ordering::Acquire))
}

/// Reserve the physical camera for a standalone operation. The reservation is
/// made under the same mutex used by preview startup, then held without a lock
/// across all camera I/O.
pub(super) struct Reservation;

pub(super) fn reserve() -> Result<Reservation, String> {
    let mut registry = session();
    if registry.reserved || registry.preview.is_some() {
        return Err("busy".into());
    }
    registry.reserved = true;
    Ok(Reservation)
}

impl Drop for Reservation {
    fn drop(&mut self) {
        session().reserved = false;
    }
}

pub(super) async fn wait_for_teardown() -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        if !active() {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("busy".into());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

pub(in crate::camera) fn release(model: &str, port: &str) {
    if let Some(active) = session()
        .preview
        .as_ref()
        .filter(|active| active.model == model && active.port == port)
    {
        active.stop.store(true, Ordering::Release);
    }
}

pub(in crate::camera) fn frame(id: u32, sequence: u32) -> Frame {
    let jpeg = session()
        .preview
        .as_ref()
        .filter(|active| active.id == id)
        .and_then(|active| active.latest.as_ref())
        .filter(|(latest, _)| *latest == sequence)
        .map(|(_, jpeg)| Arc::clone(jpeg));
    Frame(Response::new(
        jpeg.map_or_else(Vec::new, |jpeg| jpeg.to_vec()),
    ))
}

fn send(sender: &SyncSender<Command>, command: Command) -> Result<(), String> {
    sender.try_send(command).map_err(|error| match error {
        TrySendError::Full(_) => "busy".into(),
        TrySendError::Disconnected(_) => "stopped".into(),
    })
}

fn camera_sender(model: &str, port: &str) -> Option<Result<SyncSender<Command>, String>> {
    let slot = session();
    let active = slot.preview.as_ref()?;
    if active.stop.load(Ordering::Acquire) {
        return Some(Err("stopped".into()));
    }
    if active.model != model || active.port != port {
        return Some(Err("busy".into()));
    }
    Some(sender(active))
}

fn sender(active: &Session) -> Result<SyncSender<Command>, String> {
    if active.stop.load(Ordering::Acquire) {
        return Err("stopped".into());
    }
    Ok(active.commands.clone())
}

pub(super) async fn try_settings(
    model: &str,
    port: &str,
    change: Option<SettingChange>,
) -> Option<Result<CameraSettings, String>> {
    let is_read = change.is_none();
    let sender = camera_sender(model, port)?;
    let result = request(sender, |reply| Command::Settings(change, reply)).await;
    if is_read
        && result
            .as_ref()
            .err()
            .is_some_and(|error| error == "stopped")
    {
        if let Err(error) = wait_for_teardown().await {
            return Some(Err(error));
        }
        return None;
    }
    Some(result)
}

// Return the arguments when there is no live worker so normal still capture
// can use the same destination after the asynchronous preflight.
pub(super) async fn try_capture(
    model: &str,
    port: &str,
    folder: PathBuf,
    naming: Option<CaptureNaming>,
    progress: Channel<CaptureProgress>,
) -> Result<Result<SavedCapture, String>, (PathBuf, Option<CaptureNaming>, Channel<CaptureProgress>)>
{
    let Some(sender) = camera_sender(model, port) else {
        return Err((folder, naming, progress));
    };
    Ok(request(sender, |reply| {
        Command::Capture(folder, naming, progress, reply)
    })
    .await)
}

pub(in crate::camera) async fn focus(id: u32, control: CameraControl) -> Result<(), String> {
    let sender = session()
        .preview
        .as_ref()
        .filter(|active| active.id == id)
        .ok_or("stopped")
        .and_then(|active| sender(active).map_err(|_| "stopped"));
    request(sender.map_err(str::to_owned), |reply| {
        Command::Focus(control, reply)
    })
    .await
}

async fn request<T>(
    sender: Result<SyncSender<Command>, String>,
    command: impl FnOnce(oneshot::Sender<Result<T, String>>) -> Command,
) -> Result<T, String> {
    let (reply, response) = oneshot::channel();
    send(&sender?, command(reply))?;
    response.await.map_err(|_| "stopped".to_owned())?
}

struct Context {
    handle: Handle,
    free: unsafe extern "C" fn(Handle),
}

impl Context {
    fn new(api: &Api, stop: &AtomicBool) -> Result<Self, String> {
        let new: unsafe extern "C" fn() -> Handle = api.function(b"gp_context_new\0")?;
        let free = api.function(b"gp_context_unref\0")?;
        let set: unsafe extern "C" fn(Handle, extern "C" fn(Handle, Handle) -> c_int, Handle) =
            api.function(b"gp_context_set_cancel_func\0")?;
        let handle = unsafe { new() };
        if handle.is_null() {
            return Err("could not allocate a libgphoto2 context".into());
        }
        // The worker's Arc outlives Context, and no other thread uses this
        // native context. The C callback only reads the shared atomic.
        unsafe { set(handle, cancelled, ptr::from_ref(stop).cast_mut().cast()) };
        Ok(Self { handle, free })
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        unsafe { (self.free)(self.handle) };
    }
}

extern "C" fn cancelled(_: Handle, data: Handle) -> c_int {
    let stop = unsafe { &*data.cast::<AtomicBool>() };
    c_int::from(stop.load(Ordering::Acquire))
}

fn run(
    id: u32,
    directory: PathBuf,
    (model, port): (&str, &str),
    stop: &AtomicBool,
    capturing: &AtomicBool,
    commands: &Receiver<Command>,
    channel: &Channel<PreviewStatus>,
) -> Result<(), String> {
    let api = Api::load(&directory)?;
    let context = Context::new(&api, stop)?;
    if stop.load(Ordering::Acquire) {
        return Ok(());
    }
    let camera = api.open(model, port, context.handle)?;
    if !camera.capabilities(context.handle)?.live_view {
        return Err("unsupported".into());
    }
    // Even if the first frame failed, the driver may already have enabled
    // the viewfinder. Cleanup uses a context that isn't cancelled.
    let result = frames(
        id,
        &camera,
        context.handle,
        stop,
        capturing,
        commands,
        channel,
    );
    camera.stop_viewfinder();
    result
}

fn frames(
    id: u32,
    camera: &Object<'_>,
    context: Handle,
    stop: &AtomicBool,
    capturing: &AtomicBool,
    commands: &Receiver<Command>,
    channel: &Channel<PreviewStatus>,
) -> Result<(), String> {
    let mut last_frame = Instant::now();
    let mut sequence = 0u32;
    let mut stalled = false;
    channel
        .send(PreviewStatus::new("starting", sequence, 0))
        .map_err(|_| "stopped")?;
    while !stop.load(Ordering::Acquire) {
        match camera.preview_frame(context) {
            Ok(jpeg) => {
                last_frame = Instant::now();
                sequence = sequence.wrapping_add(1);
                stalled = false;
                if sequence == 1 {
                    trace::note(&format!(
                        "[gphoto] first preview frame bytes={}",
                        jpeg.len()
                    ));
                }
                if let Some(active) = session().preview.as_mut().filter(|active| active.id == id) {
                    active.latest = Some((sequence, jpeg.into()));
                }
                channel
                    .send(PreviewStatus::new("live", sequence, 1))
                    .map_err(|_| "stopped")?;
            }
            Err(_) if stop.load(Ordering::Acquire) => return Ok(()),
            Err(error)
                if matches!(error.as_str(), "unsupported" | "usbHeld" | "disconnected")
                    || last_frame.elapsed() >= GIVE_UP_AFTER =>
            {
                return Err(error)
            }
            Err(error) if !stalled && last_frame.elapsed() >= STALLED_AFTER => {
                stalled = true;
                trace::note(&format!("[gphoto] preview stalled: {error}"));
                channel
                    .send(PreviewStatus::new("stalled", sequence, 1))
                    .map_err(|_| "stopped")?;
            }
            Err(_) => (),
        }
        if stop.load(Ordering::Acquire) {
            break;
        }
        match commands.recv_timeout(FRAME_INTERVAL) {
            Ok(command) if !stop.load(Ordering::Acquire) => {
                execute(id, camera, context, capturing, command);
                // Transfer time does not count as a preview outage.
                last_frame = Instant::now();
            }
            Ok(_) | Err(RecvTimeoutError::Timeout) => (),
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok(())
}

fn execute(
    id: u32,
    camera: &Object<'_>,
    context: Handle,
    capturing: &AtomicBool,
    command: Command,
) {
    match command {
        Command::Settings(change, reply) if !reply.is_closed() => {
            let _ = reply.send(camera.settings(change, context));
        }
        Command::Capture(folder, naming, progress, reply) if !reply.is_closed() => {
            // Once a shutter request starts, finish downloading that exposure.
            // Stopping preview must not abandon a shot already fired.
            let claimed = {
                let registry = session();
                registry.preview.as_ref().is_some_and(|active| {
                    if active.id == id && !active.stop.load(Ordering::Acquire) {
                        active.capturing.store(true, Ordering::Release);
                        true
                    } else {
                        false
                    }
                })
            };
            if !claimed {
                let _ = reply.send(Err("stopped".into()));
                return;
            }
            let result = camera.capture(&folder, naming.as_ref(), &progress);
            capturing.store(false, Ordering::Release);
            trace::note(&format!(
                "[gphoto] capture {}",
                result
                    .as_ref()
                    .map(|_| "saved")
                    .unwrap_or_else(|e| e.as_str())
            ));
            let _ = reply.send(result);
        }
        Command::Focus(control, reply) if !reply.is_closed() => {
            let result = camera.focus(control, context);
            trace::note(&format!("[gphoto] focus {control:?} result={result:?}"));
            let _ = reply.send(result);
        }
        _ => (),
    }
}
