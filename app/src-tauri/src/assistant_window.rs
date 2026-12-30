// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The open Immage window serves the local link (assistant_link.rs) to one
//! `immage mcp` at a time and passes its tool calls to the page. Nothing in
//! the page calls this yet: the switch is the typed command
//! `assistant_window_set`, and the page's side (running a call as a History
//! step) comes later.
//!
//! Threads. One **supervisor** owns the link: it alone takes and drops
//! `window.lock` (the [`Owner`]), binds the endpoint, writes and removes
//! `window.json`, and starts, stops and joins the other threads. It takes
//! commands (`Start`, `Stop(Off|Quit)`, `Retry`, and the listener's
//! `Accepted`) on one channel, so quick toggles, Turn off and the ownership
//! retry (a 60 s timeout on that channel while the switch is on and another
//! window owns the link) cannot interleave. The **listener** only accepts and
//! hands each connection to the supervisor. A **connection** thread (one at a
//! time; a second client is answered `busy` by a short-lived refuse thread, at
//! most four at once, further ones closed unanswered) is the only writer of
//! its stream: replies, `bye` and the error written for a call that is
//! stopped all come from it. Its **reader** thread reads the hello and then
//! lines into the connection's channel, and ends when the connection thread
//! closes the stream. The page is reached by events (`assistant-call`,
//! `assistant-cancel`, `assistant-state`) and answers with the commands
//! `assistant_reply` and `assistant_ready`.
//!
//! Locks, in the only order they may nest (every other lock is held alone):
//!
//!   supervisor command (a channel; no lock)
//!   -> `assistant/window.lock` (file lock, try only, the supervisor only)
//!   -> `Settings.map` (the supervisor writes `native.assistant-window` itself,
//!      after a `Start` or `Stop(Off)` from `set` and before it acks, so one
//!      thread orders the live state and the file; `window.lock` is not held
//!      then unless the link is serving, and it is only tried, never waited for)
//!   -> `Shared.emit` (held by `publish` across the emit of an `assistant-state`
//!      event, so events keep their order; nothing else takes it)
//!   -> `Shared.state` (a leaf: brief, never held across I/O, an emit, a
//!      channel wait, the engine lock, the settings lock or a file lock)
//!
//! The engine's `TracedMutex` is taken by the connection thread only through
//! `AppState::request_in_epoch`, with `Shared.state` released; the settings
//! file is written by the supervisor, as above.
//! No thread holds a lock while waiting for another thread, so none can
//! deadlock. `window.lock` is never waited for.
//!
//! What yields to what: the link does no work while idle. A render asks the
//! engine for one preview like the user's own Auto does, so it can delay one
//! slider frame by one preview. Nothing here runs on the event loop: the
//! non-async commands read or set in-memory state, and the async one waits
//! for the supervisor on a blocking thread.

use crate::assistant_link::{self as link, Conn, Hello, HelloError, HelloReply, Listener, Owner, OwnerError, Reason, Stopper, WRITE_BYE, WRITE_REPLY};
use serde::Serialize;
use serde_json::{json, Value};
use specta::Type;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// A render's longest edge in the window; above it is refused, never shrunk.
pub const MAX_RENDER: i64 = 2048;
const RENDER_SIZE: i64 = 1024;
const STATS_SIZE: i64 = 512;
const MAX_REFUSING: usize = 4;
const RELOADED: &str = "Immage's window reloaded during this call; what it applied before that is saved as usual. Call get_adjustments.";

/// How long things take; tests shorten them.
#[derive(Clone, Copy)]
pub struct Timing {
    /// The page's answer to a call.
    pub call: Duration,
    /// Between tries for the ownership lock while another window has it.
    pub retry: Duration,
    /// The supervisor's ack to `set`.
    pub ack: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Timing { call: Duration::from_secs(120), retry: Duration::from_secs(60), ack: Duration::from_secs(5) }
    }
}

// under a quit every write waits this long at most, and the main thread waits
// QUIT_ACK for the whole stop: whatever is left is closed by process exit
const QUIT_WRITE: Duration = Duration::from_millis(200);
const QUIT_ACK: Duration = Duration::from_millis(500);
const QUIT_JOIN: Duration = Duration::from_millis(250);
const OFF_JOIN: Duration = Duration::from_secs(3);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StopReason {
    Off,
    Quit,
}

impl StopReason {
    fn word(self) -> &'static str {
        match self {
            StopReason::Off => "off",
            StopReason::Quit => "quit",
        }
    }

    // what the call that was running is told
    fn sentence(self) -> &'static str {
        match self {
            StopReason::Off => "the user turned assistant control off; what it applied before that is saved as usual",
            StopReason::Quit => "Immage is closing; what it applied before that is saved as usual",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LinkStatus {
    Off,
    Serving,
    /// Another Immage window owns the link; this one retries once a minute.
    OtherWindow,
    Error,
}

/// What the page shows of the link, and the payload of `assistant-state`.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AssistantInfo {
    pub on: bool,
    pub status: LinkStatus,
    pub error: Option<String>,
    /// The connected assistant's own name for itself: show it as plain text.
    pub client: Option<String>,
    pub running: bool,
    /// Why the last switch could not be written: `on` holds until Immage
    /// closes, and the next start reads the old one.
    pub unsaved: Option<String>,
}

// ------------------------------------------------------------------ the outside

/// A render of the open photo, as the engine's preview reply and file say.
pub struct Preview {
    pub width: usize,
    pub height: usize,
    pub imgid: i64,
    pub rgba: Vec<u8>,
    /// The mask's map over the frame, when one was asked for.
    pub map: Option<Vec<u8>>,
}

/// The things the link reaches outside itself: the page, the engine and the
/// Looks. The real one is [`TauriHost`]; the tests' is a double.
pub trait Host: Send + Sync + 'static {
    fn emit_call(&self, id: u64, tool: &str, args: &Value);
    fn emit_cancel(&self, id: u64);
    fn emit_state(&self, info: &AssistantInfo);
    /// The engine's preview of the open photo, asked in the page's engine
    /// epoch: "engine restarted" when the engine is not that one.
    /// With `mask` (its name, and whether it is inverted), its map over the
    /// same frame too, asked under the same hold of the engine.
    fn preview(&self, size: i64, epoch: u64, mask: Option<(&str, bool)>) -> Result<Preview, String>;
    /// The Looks as (name, group, path).
    fn looks(&self) -> Result<Vec<(String, String, String)>, String>;
    /// Writes the switch (`native.assistant-window`); an fsync, so only the
    /// supervisor calls it, never the event loop.
    fn store(&self, on: bool) -> Result<(), String>;
}

pub struct TauriHost {
    app: AppHandle,
}

impl Host for TauriHost {
    fn emit_call(&self, id: u64, tool: &str, args: &Value) {
        let _ = self.app.emit_to("main", "assistant-call", json!({ "id": id, "tool": tool, "args": args }));
    }

    fn emit_cancel(&self, id: u64) {
        let _ = self.app.emit_to("main", "assistant-cancel", json!({ "id": id }));
    }

    fn emit_state(&self, info: &AssistantInfo) {
        let _ = self.app.emit_to("main", "assistant-state", info);
    }

    fn preview(&self, size: i64, epoch: u64, mask: Option<(&str, bool)>) -> Result<Preview, String> {
        let state = self.app.try_state::<crate::AppState>().ok_or("Immage is starting; try again in a moment")?;
        let req = json!({ "cmd": "preview", "size": size, "rgba": state.preview_path });
        let read = |reply: Value| {
            let r: crate::typed_session::PreviewReply = serde_json::from_value(reply).map_err(|e| format!("preview: unexpected reply: {e}"))?;
            let rgba = crate::frame_output::FrameOutput::read(&state.preview_path).map_err(|e| format!("preview: {e}"))?;
            Ok(Preview { width: r.width as usize, height: r.height as usize, imgid: r.imgid, rgba, map: None })
        };
        // the frame is read under the engine lock, before the next request can overwrite it
        let Some((name, invert)) = mask else { return state.request_in_epoch("assistant_preview", req, Some(epoch), read) };
        // and the mask's map under the same hold, so it is of the same edit
        let mut engine = state.engine("assistant_preview");
        if engine.epoch() != epoch { return Err("engine restarted".into()); }
        let mut frame = read(engine.request(req)?)?;
        engine.request(crate::mcp::mask_map_request(name, invert, frame.width, frame.height, &state.range_path))?;
        frame.map = Some(crate::frame_output::FrameOutput::read(&state.range_path).map_err(|e| format!("mask map: {e}"))?);
        Ok(frame)
    }

    fn store(&self, on: bool) -> Result<(), String> {
        self.app.state::<crate::settings::Settings>().set(crate::settings::ASSISTANT_WINDOW, if on { "on" } else { "off" })
    }

    fn looks(&self) -> Result<Vec<(String, String, String)>, String> {
        let state = self.app.try_state::<crate::AppState>().ok_or("Immage is starting; try again in a moment")?;
        crate::mcp::looks_list(&state.looks_dir, &state.user_looks_dir)
    }
}

// ------------------------------------------------------------------ shared state

enum ConnMsg {
    /// From the reader: the hello, then each line.
    Hello(Result<Hello, HelloError>),
    Line(String),
    ReaderEnd,
    /// From `assistant_reply`: the page's answer to the page call with this id.
    Reply(u64, Value),
    /// From `assistant_ready`: the page reloaded, so this call is lost.
    Reloaded(u64),
    /// From the supervisor.
    Stop(StopReason),
}

struct Live {
    on: bool,
    status: LinkStatus,
    error: Option<String>,
    client: Option<String>,
    // the connection thread that set `client`; only it clears it
    conn: Option<u64>,
    running: Option<u64>,
    page_ready: bool,
    pending: HashMap<u64, Sender<ConnMsg>>,
    unsaved: Option<String>,
}

type Ack = Sender<AssistantInfo>;

enum Cmd {
    // `store`: the switch was asked for (not read at startup): write it
    Start(Option<Ack>, bool),
    Stop(StopReason, Option<Ack>, bool),
    Retry,
    // from the listener of the link with this generation
    Accepted(u64, Conn),
}

struct Shared {
    host: Arc<dyn Host>,
    runtime: PathBuf,
    version: String,
    timing: Timing,
    tx: Sender<Cmd>,
    next_id: AtomicU64,
    next_conn: AtomicU64,
    emit: Mutex<()>,
    state: Mutex<Live>,
}

impl Shared {
    fn info(&self) -> AssistantInfo {
        let st = self.state.lock().unwrap();
        AssistantInfo { on: st.on, status: st.status, error: st.error.clone(), client: st.client.clone(), running: st.running.is_some(), unsaved: st.unsaved.clone() }
    }

    fn set(&self, on: bool) -> Result<AssistantInfo, String> {
        let (ack, answered) = channel();
        let cmd = if on { Cmd::Start(Some(ack), true) } else { Cmd::Stop(StopReason::Off, Some(ack), true) };
        self.tx.send(cmd).map_err(|_| "the assistant link has stopped".to_string())?;
        answered.recv_timeout(self.timing.ack).map_err(|_| "the assistant link did not answer".to_string())
    }

    // the state to the page, in the order it changed
    fn publish(&self) {
        let _order = self.emit.lock().unwrap();
        let info = self.info();
        self.host.emit_state(&info);
    }
}

/// The window's end of the assistant link. Managed by Tauri; its threads hold
/// the rest.
pub struct Assistant {
    shared: Arc<Shared>,
}

impl Assistant {
    /// Starts the supervisor, and the link when `on` (the setting read at
    /// startup). Nothing here waits: binding happens on the supervisor.
    pub fn start(app: &AppHandle, runtime: PathBuf, on: bool) -> Assistant {
        Assistant::with_host(Arc::new(TauriHost { app: app.clone() }), runtime, env!("CARGO_PKG_VERSION").to_string(), Timing::default(), on)
    }

    pub fn with_host(host: Arc<dyn Host>, runtime: PathBuf, version: String, timing: Timing, on: bool) -> Assistant {
        let (tx, rx) = channel();
        let shared = Arc::new(Shared {
            host,
            runtime,
            version,
            timing,
            tx,
            next_id: AtomicU64::new(1),
            next_conn: AtomicU64::new(1),
            emit: Mutex::new(()),
            state: Mutex::new(Live { on: false, status: LinkStatus::Off, error: None, client: None, conn: None, running: None, page_ready: false, pending: HashMap::new(), unsaved: None }),
        });
        let sup = Supervisor { sh: shared.clone(), link: None, want: false, refusing: Arc::new(AtomicUsize::new(0)), links: 0, waited: None };
        thread::Builder::new().name("assistant-link".into()).spawn(move || sup.run(rx)).expect("the assistant thread starts");
        if on {
            let _ = shared.tx.send(Cmd::Start(None, false));
        }
        Assistant { shared }
    }

    /// The state, as the page reads it at mount.
    pub fn info(&self) -> AssistantInfo {
        self.shared.info()
    }

    /// Turns the link on or off, and stores the switch, and waits for the
    /// supervisor's answer. Blocks
    /// (the ack, at most 5 s): not for the event loop.
    pub fn set(&self, on: bool) -> Result<AssistantInfo, String> {
        self.shared.set(on)
    }

    /// The window is closing: the stop sequence with its bounds, whole within
    /// 500 ms. Blocks that long at most.
    pub fn quit(&self) {
        let (ack, answered) = channel();
        if self.shared.tx.send(Cmd::Stop(StopReason::Quit, Some(ack), false)).is_ok() {
            let _ = answered.recv_timeout(QUIT_ACK);
        }
    }

    /// The page's answer to a call (`assistant_reply`). A late one, for a call
    /// that timed out or was cancelled, finds no entry and is dropped.
    pub fn reply(&self, id: u64, reply: Value) {
        let waiting = self.shared.state.lock().unwrap().pending.remove(&id);
        if let Some(tx) = waiting {
            let _ = tx.send(ConnMsg::Reply(id, reply));
        }
    }

    /// The page has its listeners (`ready`) or is gone. Every `true` is a
    /// load or reload: the calls waiting on the previous page fail at once.
    pub fn ready(&self, ready: bool) {
        let lost = {
            let mut st = self.shared.state.lock().unwrap();
            st.page_ready = ready;
            if ready { std::mem::take(&mut st.pending) } else { HashMap::new() }
        };
        for (id, tx) in lost {
            let _ = tx.send(ConnMsg::Reloaded(id));
        }
    }

    #[cfg(test)]
    fn retry(&self) {
        let _ = self.shared.tx.send(Cmd::Retry);
    }
}

impl Drop for Assistant {
    // the process-lifetime state is never dropped; a test's is
    fn drop(&mut self) {
        let _ = self.shared.tx.send(Cmd::Stop(StopReason::Quit, None, false));
    }
}

// ------------------------------------------------------------------ commands

/// The state of the link. Reads memory only.
#[tauri::command]
#[specta::specta]
pub(crate) fn assistant_window(assistant: State<'_, Assistant>) -> AssistantInfo {
    assistant.info()
}

/// Turns assistant control on or off: the supervisor acts, writes the
/// setting (an fsync) and acks, all off the event loop. The switch stays on
/// when another window owns the link; the link retries once a minute.
#[tauri::command]
#[specta::specta]
pub(crate) async fn assistant_window_set(app: AppHandle, on: bool) -> Result<AssistantInfo, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Assistant>().set(on))
        .await
        .map_err(|_| "assistant control: the operation failed".to_string())?
}

/// Immage's program as the setup command names it, quoted for a terminal: the
/// AppImage's own file rather than its mount, `immage-cli.exe` on Windows.
/// None when it has no lasting path (macOS runs a quarantined app from a
/// random one) or is not there.
#[tauri::command]
#[specta::specta]
pub(crate) async fn assistant_program() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
        let path = program_path(std::env::current_exe().ok()?, var("APPIMAGE"), var("APPDIR"), cfg!(windows))?;
        path.is_file().then(|| quoted(path.to_str()?, cfg!(windows)))?
    })
    .await
    .ok()
    .flatten()
}

/// Immage's program as an AI app's config file names it, unquoted; None as
/// for `assistant_program`. Blocks on a stat.
pub(crate) fn own_program() -> Option<PathBuf> {
    let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let path = program_path(undeleted(std::env::current_exe().ok()?), var("APPIMAGE"), var("APPDIR"), cfg!(windows))?;
    path.is_file().then_some(path)
}

/// Linux names a program replaced while it runs (an update, a rebuild) "<path> (deleted)";
/// the new program at the path is the one to start.
fn undeleted(exe: PathBuf) -> PathBuf {
    match exe.to_str().and_then(|s| s.strip_suffix(" (deleted)")) {
        Some(p) if !exe.exists() => PathBuf::from(p),
        _ => exe,
    }
}

fn program_path(exe: PathBuf, appimage: Option<PathBuf>, appdir: Option<PathBuf>, windows: bool) -> Option<PathBuf> {
    if windows {
        return Some(exe.with_file_name("immage-cli.exe"));
    }
    // the variables are inherited: they are another program's when Immage was
    // started from a terminal that is itself an AppImage
    if let (Some(file), Some(dir)) = (appimage, appdir) {
        if exe.starts_with(dir) {
            return Some(file);
        }
    }
    (!exe.components().any(|c| c.as_os_str() == "AppTranslocation")).then_some(exe)
}

// None for a path that cannot be one word of a command line
fn quoted(path: &str, windows: bool) -> Option<String> {
    if path.contains(['\n', '\r', '\0']) {
        return None;
    }
    if windows {
        // a Windows path holds no double quote. PowerShell and cmd still
        // expand these inside one, and share no way to escape them
        if path.contains(['$', '`', '%']) {
            return None;
        }
        return Some(format!("\"{path}\""));
    }
    if path.chars().all(|c| c.is_ascii_alphanumeric() || "/._-+@%:,=".contains(c)) {
        return Some(path.to_string());
    }
    Some(format!("'{}'", path.replace('\'', r"'\''")))
}

/// The page's listeners are in place (`true`), or it is leaving.
#[tauri::command]
#[specta::specta]
pub(crate) fn assistant_ready(assistant: State<'_, Assistant>, ready: bool) {
    assistant.ready(ready);
}

/// The page's answer to an `assistant-call`: `{ content: [...], isError }`,
/// or for `settle` `{ imgid, epoch }`.
#[tauri::command]
#[specta::specta]
pub(crate) fn assistant_reply(assistant: State<'_, Assistant>, id: u64, reply: Value) {
    assistant.reply(id, reply);
}

// ------------------------------------------------------------------ supervisor

struct ConnHandle {
    tx: Sender<ConnMsg>,
    join: JoinHandle<()>,
    // set by the connection thread when it leaves its hello or its calls: the
    // slot is as good as free, and a new client waits for the thread to end
    ending: Arc<AtomicBool>,
    gen: u64,
}

struct Link {
    gen: u64,
    owner: Arc<Owner>,
    stopper: Stopper,
    listener: JoinHandle<()>,
    token: String,
    conn: Option<ConnHandle>,
}

struct Supervisor {
    sh: Arc<Shared>,
    link: Option<Link>,
    // the switch is on: this decides the retry, whatever the link's state
    want: bool,
    refusing: Arc<AtomicUsize>,
    links: u64,
    // when a new client last found the old connection still live after a wait
    waited: Option<Instant>,
}

impl Supervisor {
    fn run(mut self, rx: Receiver<Cmd>) {
        loop {
            let cmd = if self.want && self.link.is_none() {
                match rx.recv_timeout(self.sh.timing.retry) {
                    Ok(c) => c,
                    Err(RecvTimeoutError::Timeout) => Cmd::Retry,
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            } else {
                match rx.recv() {
                    Ok(c) => c,
                    Err(_) => break,
                }
            };
            match cmd {
                Cmd::Start(ack, store) => {
                    self.want = true;
                    if self.link.is_none() {
                        self.serve();
                    }
                    self.publish_state();
                    self.answer(ack, store);
                }
                Cmd::Retry => {
                    if self.want && self.link.is_none() {
                        let before = self.sh.info();
                        self.serve();
                        if self.sh.info() != before {
                            self.publish_state();
                        }
                    }
                }
                Cmd::Accepted(gen, conn) => self.accepted(gen, conn),
                Cmd::Stop(reason, ack, store) => {
                    self.want = false;
                    self.stop(reason);
                    self.publish_state();
                    self.answer(ack, store);
                    if reason == StopReason::Quit {
                        return;
                    }
                }
            }
        }
        self.stop(StopReason::Quit);
    }

    // the switch is written here, by the one thread that orders the live state,
    // so the file cannot end up the opposite of it; then the ack. A failed
    // write is part of the state, not the ack's error: the switch did act, and
    // the page must keep showing that the next start undoes it
    fn answer(&self, ack: Option<Ack>, store: bool) {
        if store {
            let unsaved = self.sh.host.store(self.want).err();
            let changed = {
                let mut st = self.sh.state.lock().unwrap();
                let changed = st.unsaved != unsaved;
                st.unsaved = unsaved;
                changed
            };
            if changed {
                self.publish_state();
            }
        }
        if let Some(ack) = ack {
            let _ = ack.send(self.sh.info());
        }
    }

    fn set_status(&self, status: LinkStatus, error: Option<String>) {
        let mut st = self.sh.state.lock().unwrap();
        st.on = self.want;
        st.status = status;
        st.error = error;
    }

    fn publish_state(&self) {
        {
            let mut st = self.sh.state.lock().unwrap();
            st.on = self.want;
        }
        self.sh.publish();
    }

    // takes the ownership, binds, writes window.json and starts the listener
    fn serve(&mut self) {
        let sh = &self.sh;
        let owner = match Owner::take(&sh.runtime) {
            Ok(o) => o,
            Err(OwnerError::Held) => return self.set_status(LinkStatus::OtherWindow, None),
            Err(OwnerError::Unavailable(e)) => return self.set_status(LinkStatus::Error, Some(e)),
        };
        let listener = match Listener::bind(&owner, &sh.runtime, &sh.version) {
            Ok(l) => l,
            // the owner goes with this scope: the lock is released
            Err(e) => return self.set_status(LinkStatus::Error, Some(e)),
        };
        let stopper = listener.stopper();
        let token = listener.token().to_string();
        let tx = sh.tx.clone();
        self.links += 1;
        let gen = self.links;
        let spawned = thread::Builder::new().name("assistant-listen".into()).spawn(move || listen(listener, tx, gen));
        match spawned {
            Ok(join) => {
                self.link = Some(Link { gen, owner, stopper, listener: join, token, conn: None });
                self.set_status(LinkStatus::Serving, None);
            }
            Err(e) => self.set_status(LinkStatus::Error, Some(e.to_string())),
        }
    }

    fn accepted(&mut self, gen: u64, conn: Conn) {
        // one from a link that has been stopped is closed unanswered
        let Some(link) = self.link.as_mut().filter(|l| l.gen == gen) else { return };
        // a client that has just left may not have been noticed yet: the old
        // connection is given a moment to end (150 ms, and not again for a
        // second once it did not), so the next client is not told busy for it
        if let Some(old) = link.conn.as_ref() {
            let recently = self.waited.is_some_and(|t| t.elapsed() < Duration::from_secs(1));
            if !recently {
                let end = Instant::now() + Duration::from_millis(150);
                while !old.ending.load(Ordering::Acquire) && !old.join.is_finished() && Instant::now() < end {
                    thread::sleep(Duration::from_millis(2));
                }
                if !old.ending.load(Ordering::Acquire) && !old.join.is_finished() {
                    self.waited = Some(Instant::now());
                }
            }
        }
        if link.conn.as_ref().is_some_and(|c| c.ending.load(Ordering::Acquire)) {
            if let Some(old) = link.conn.take() {
                if old.join.is_finished() || join_within_ref(&old.join, Some(Duration::from_millis(200))) {
                    let _ = old.join.join();
                } else {
                    link.conn = Some(old);
                }
            }
        }
        if link.conn.as_ref().is_some_and(|c| c.join.is_finished()) {
            if let Some(done) = link.conn.take() {
                let _ = done.join.join();
            }
        }
        if link.conn.is_some() {
            // one assistant at a time. The answer waits for the client's hello,
            // so it goes on its own thread; past four, the extras are closed
            if self.refusing.fetch_add(1, Ordering::AcqRel) >= MAX_REFUSING {
                self.refusing.fetch_sub(1, Ordering::AcqRel);
                return;
            }
            let counter = self.refusing.clone();
            let spawned = thread::Builder::new().name("assistant-refuse".into()).spawn(move || {
                conn.refuse(Reason::Busy);
                counter.fetch_sub(1, Ordering::AcqRel);
            });
            if spawned.is_err() {
                self.refusing.fetch_sub(1, Ordering::AcqRel);
            }
            return;
        }
        link.conn = spawn_conn(self.sh.clone(), conn, link.token.clone());
    }

    // the stop sequence: window.json first, then the listener (joined before
    // the lock is released, so a Start straight after finds no one holding
    // it), then the connection, then the lock
    fn stop(&mut self, reason: StopReason) {
        let Some(mut link) = self.link.take() else {
            return self.set_status(LinkStatus::Off, None);
        };
        link.owner.remove_discovery();
        link.stopper.stop();
        join_within(link.listener, if reason == StopReason::Quit { Some(QUIT_JOIN) } else { None });
        if let Some(conn) = link.conn.take() {
            let _ = conn.tx.send(ConnMsg::Stop(reason));
            let gen = conn.gen;
            if !join_within(conn.join, Some(if reason == StopReason::Quit { QUIT_JOIN } else { OFF_JOIN })) {
                // it did not end in time: what it set is cleared for it
                let mut st = self.sh.state.lock().unwrap();
                if st.conn == Some(gen) {
                    st.conn = None;
                    st.client = None;
                    st.running = None;
                }
            }
        }
        drop(link.owner);
        self.set_status(LinkStatus::Off, None);
    }
}

// a thread that does not end in time is left to the process's end
fn join_within(handle: JoinHandle<()>, within: Option<Duration>) -> bool {
    let Some(within) = within else {
        let _ = handle.join();
        return true;
    };
    if join_within_ref(&handle, Some(within)) {
        let _ = handle.join();
        return true;
    }
    false
}

// waits until the thread has finished, at most `within`
fn join_within_ref(handle: &JoinHandle<()>, within: Option<Duration>) -> bool {
    let end = Instant::now() + within.unwrap_or(Duration::from_secs(3600));
    while !handle.is_finished() && Instant::now() < end {
        thread::sleep(Duration::from_millis(5));
    }
    handle.is_finished()
}

// accepts until stopped; dropping the listener takes the endpoint away
fn listen(mut listener: Listener, tx: Sender<Cmd>, gen: u64) {
    loop {
        match listener.accept() {
            Ok(Some(conn)) => {
                if tx.send(Cmd::Accepted(gen, conn)).is_err() {
                    break;
                }
            }
            Ok(None) => break,
            // the listener failing: pause, as accept's contract says
            Err(_) => thread::sleep(Duration::from_millis(200)),
        }
    }
}

// ------------------------------------------------------------------ connection

fn spawn_conn(sh: Arc<Shared>, conn: Conn, token: String) -> Option<ConnHandle> {
    let (tx, rx) = channel();
    let mine = tx.clone();
    let gen = sh.next_conn.fetch_add(1, Ordering::AcqRel);
    let ending = Arc::new(AtomicBool::new(false));
    let flag = ending.clone();
    let join = thread::Builder::new()
        .name("assistant-conn".into())
        .spawn(move || Connection { sh, tx: mine, rx, queue: VecDeque::new(), client_id: 0, gen, ending: flag }.run(conn, token))
        .ok()?;
    Some(ConnHandle { tx, join, ending, gen })
}

// why a call ended without its own result
enum Abort {
    // answered with this text, as an error
    Error(String),
    // answered with this result as it is (the page's refusal)
    Reply(Value),
    Stopped(StopReason),
    // the client left: nothing to answer
    Gone,
}

enum Flow {
    Continue,
    Close(Option<StopReason>),
}

fn ok(content: Vec<Value>) -> Value {
    json!({ "content": content, "isError": false })
}

fn text(s: impl Into<String>) -> Value {
    json!({ "type": "text", "text": s.into() })
}

fn err(msg: impl Into<String>) -> Value {
    json!({ "content": [text(msg)], "isError": true })
}

struct Connection {
    sh: Arc<Shared>,
    tx: Sender<ConnMsg>,
    rx: Receiver<ConnMsg>,
    // lines that came during a call, answered after it, in order
    queue: VecDeque<ConnMsg>,
    client_id: u64,
    // this connection's generation, which marks what it set in `Live`
    gen: u64,
    ending: Arc<AtomicBool>,
}

struct Parts {
    writer: link::Writer,
    closer: link::Closer,
    reader: JoinHandle<()>,
}

impl Parts {
    fn write(&mut self, line: &str, within: Duration) -> bool {
        self.writer.write_line(line, within).is_ok()
    }

    // `bye`, then every part of the connection goes: the reader is woken and
    // joined, then the writer and the closer are dropped, which on Windows is
    // what the peer sees as the end
    fn end(mut self, bye: Option<StopReason>) {
        if let Some(r) = bye {
            let within = if r == StopReason::Quit { QUIT_WRITE } else { WRITE_BYE };
            self.write(&json!({ "bye": r.word() }).to_string(), within);
        }
        self.closer.close();
        let _ = self.reader.join();
    }
}

impl Connection {
    fn run(mut self, conn: Conn, token: String) {
        let Conn { mut reader, writer, closer } = conn;
        let tx = self.tx.clone();
        let spawned = thread::Builder::new().name("assistant-read".into()).spawn(move || {
            match link::read_hello(&mut reader, &token) {
                Ok(h) => {
                    if tx.send(ConnMsg::Hello(Ok(h))).is_err() {
                        return;
                    }
                }
                Err(e) => {
                    let _ = tx.send(ConnMsg::Hello(Err(e)));
                    return;
                }
            }
            loop {
                match reader.read_line(None) {
                    Ok(Some(line)) => {
                        if tx.send(ConnMsg::Line(line)).is_err() {
                            return;
                        }
                    }
                    // the end, a bad line (too long) or a failing stream
                    _ => {
                        let _ = tx.send(ConnMsg::ReaderEnd);
                        return;
                    }
                }
            }
        });
        let Ok(reader) = spawned else {
            self.ending.store(true, Ordering::Release);
            return;
        };
        let mut parts = Parts { writer, closer, reader };
        if let Err(bye) = self.hello(&mut parts) {
            self.ending.store(true, Ordering::Release);
            return parts.end(bye);
        }
        self.sh.publish();
        let bye = self.serve(&mut parts);
        self.ending.store(true, Ordering::Release);
        parts.end(bye);
        self.release();
    }

    // clears what this connection set, and only that: a stop that gave up
    // waiting for it has cleared it already, and a later client's is not touched
    fn release(&self) {
        let mine = {
            let mut st = self.sh.state.lock().unwrap();
            let mine = st.conn == Some(self.gen);
            if mine {
                st.conn = None;
                st.client = None;
                st.running = None;
            }
            mine
        };
        if mine {
            self.sh.publish();
        }
    }

    // the hello and its answer. The client's name is set before the answer is
    // written, so a client that sees `ok` finds the state already says so. Err
    // is the end of the connection, with the `bye` it is owed, if any
    fn hello(&mut self, parts: &mut Parts) -> Result<(), Option<StopReason>> {
        let answered = loop {
            match self.rx.recv() {
                Ok(ConnMsg::Hello(h)) => break h,
                Ok(ConnMsg::Stop(r)) => return Err(Some(r)),
                Ok(ConnMsg::ReaderEnd) | Err(_) => return Err(None),
                Ok(_) => {}
            }
        };
        let hello = match answered {
            Err(e) => {
                if let Some(reason) = e.reason() {
                    parts.write(&HelloReply::Refused(reason).line(), WRITE_BYE);
                }
                return Err(None);
            }
            Ok(h) => h,
        };
        {
            let mut st = self.sh.state.lock().unwrap();
            // the page's listeners are not in place yet: not a refusal for good
            if !st.page_ready {
                drop(st);
                parts.write(&HelloReply::Refused(Reason::Starting).line(), WRITE_BYE);
                return Err(None);
            }
            st.conn = Some(self.gen);
            st.client = Some(hello.client_name);
        }
        if !parts.write(&HelloReply::Ok { immage: self.sh.version.clone() }.line(), WRITE_BYE) {
            self.release();
            return Err(None);
        }
        Ok(())
    }

    // everything that has come in, kept in order behind what is queued; a
    // stop among it is returned at once, before any queued line
    fn drain(&mut self) -> Option<StopReason> {
        while let Ok(m) = self.rx.try_recv() {
            if let ConnMsg::Stop(r) = m {
                return Some(r);
            }
            self.queue.push_back(m);
        }
        None
    }

    // between steps of a call: a stop, the client's cancel of this call (also
    // one that came while it was queued) or its leaving
    fn poll(&mut self) -> Option<Abort> {
        if let Some(r) = self.drain() {
            return Some(Abort::Stopped(r));
        }
        let id = self.client_id;
        if let Some(i) = self.queue.iter().position(|m| matches!(m, ConnMsg::Line(l) if is_cancel(l, id))) {
            self.queue.remove(i);
            return Some(Abort::Error("cancelled".into()));
        }
        if self.queue.iter().any(|m| matches!(m, ConnMsg::ReaderEnd)) {
            return Some(Abort::Gone);
        }
        None
    }

    // the calls, one at a time; the reason to say `bye` with, if any
    fn serve(&mut self, parts: &mut Parts) -> Option<StopReason> {
        loop {
            if let Some(r) = self.drain() {
                return Some(r);
            }
            let msg = match self.queue.pop_front() {
                Some(m) => m,
                None => match self.rx.recv() {
                    Ok(m) => m,
                    Err(_) => return None,
                },
            };
            match msg {
                ConnMsg::Line(line) => {
                    let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                    let (Some(id), Some(tool)) = (v.get("id").and_then(Value::as_u64), v.get("tool").and_then(Value::as_str)) else { continue };
                    let args = v.get("args").cloned().unwrap_or(Value::Null);
                    match self.call(parts, id, tool, args) {
                        Flow::Continue => {}
                        Flow::Close(bye) => return bye,
                    }
                }
                ConnMsg::ReaderEnd => return None,
                ConnMsg::Stop(r) => return Some(r),
                _ => {}
            }
        }
    }

    fn call(&mut self, parts: &mut Parts, id: u64, tool: &str, args: Value) -> Flow {
        self.client_id = id;
        let ran = match self.poll() {
            Some(abort) => Err(abort),
            None => self.run_tool(tool, &args),
        };
        let done = match ran {
            Ok(result) => result,
            Err(Abort::Error(m)) => err(m),
            Err(Abort::Reply(v)) => v,
            Err(Abort::Gone) => return Flow::Close(None),
            Err(Abort::Stopped(r)) => {
                // the call's answer, then the caller says bye
                let within = if r == StopReason::Quit { QUIT_WRITE } else { WRITE_BYE };
                parts.write(&reply_line(id, &err(r.sentence())), within);
                return Flow::Close(Some(r));
            }
        };
        let mut line = reply_line(id, &done);
        if line.len() > link::MAX_OUT {
            line = reply_line(id, &err("the reply is too large to send"));
        }
        if parts.write(&line, WRITE_REPLY) { Flow::Continue } else { Flow::Close(None) }
    }

    fn run_tool(&mut self, tool: &str, args: &Value) -> Result<Value, Abort> {
        // the page sees only the tools `immage mcp` lists; `settle` is the
        // link's own call to the page, never a client's
        if tool == "settle" || !crate::mcp::tool_names().iter().any(|n| n == tool) {
            return Err(Abort::Error(format!("unknown tool {tool}")));
        }
        match tool {
            "list_looks" => {
                let looks = self.sh.host.looks().map_err(Abort::Error)?;
                let looks: Vec<Value> = looks.into_iter().map(|(name, group, _)| json!({ "name": name, "group": group })).collect();
                Ok(ok(vec![text(json!({ "looks": looks }).to_string())]))
            }
            "render" => {
                let size = crate::mcp::size_arg_max(args, RENDER_SIZE, MAX_RENDER).map_err(|e| Abort::Error(format!("in the window, {e}")))?;
                let mask = crate::mcp::mask_arg(args).map_err(Abort::Error)?;
                let (rgb, w, h) = self.frame(size, mask.as_deref())?;
                let data = crate::mcp::base64(&crate::mcp::jpeg(&rgb, w as u32, h as u32).map_err(Abort::Error)?);
                Ok(ok(vec![json!({ "type": "image", "data": data, "mimeType": "image/jpeg" }), text(format!("{w}x{h}"))]))
            }
            "image_stats" => {
                let size = crate::mcp::size_arg_max(args, STATS_SIZE, MAX_RENDER).map_err(|e| Abort::Error(format!("in the window, {e}")))?;
                let (rgb, w, h) = self.frame(size, None)?;
                Ok(ok(vec![text(serde_json::to_string_pretty(&crate::mcp::stats(&rgb, w, h)).unwrap_or_default())]))
            }
            "apply_look" => {
                let query = args.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).ok_or_else(|| Abort::Error("apply_look needs a name".into()))?;
                let looks = self.sh.host.looks().map_err(Abort::Error)?;
                let (name, path) = crate::mcp::find_look_in(looks, query).map_err(Abort::Error)?;
                let mut args = args.clone();
                args["name"] = json!(name);
                args["path"] = json!(path);
                self.page_call("apply_look", args)
            }
            _ => self.page_call(tool, args.clone()),
        }
    }

    // the page settles its edits and says which photo and engine it means;
    // the engine then renders in that epoch, and the photo must be the same
    fn frame(&mut self, size: i64, mask: Option<&str>) -> Result<(Vec<u8>, usize, usize), Abort> {
        if let Some(abort) = self.poll() {
            return Err(abort);
        }
        let settled = self.page_call("settle", mask.map_or_else(|| json!({}), |m| json!({ "mask": m })))?;
        if settled.get("isError") == Some(&json!(true)) {
            return Err(Abort::Reply(settled));
        }
        let imgid = settled.get("imgid").and_then(Value::as_i64).ok_or_else(|| Abort::Error("the Immage window did not say which photo is open".into()))?;
        let epoch = settled.get("epoch").and_then(Value::as_u64).ok_or_else(|| Abort::Error("Immage's engine is restarting; try again".into()))?;
        // a cancel that came while the page settled ends the call before the engine is asked
        if let Some(abort) = self.poll() {
            return Err(abort);
        }
        // the page knows the mask, and whether it is inverted
        let shown = match mask {
            Some(_) => {
                let found = &settled["mask"];
                let name = found["name"].as_str().ok_or_else(|| Abort::Error("the Immage window did not say which mask to show".into()))?;
                Some((name, found["invert"] == json!(true)))
            }
            None => None,
        };
        let p = self.sh.host.preview(size, epoch, shown).map_err(|e| Abort::Error(if e == "engine restarted" { "engine restarted; try again".into() } else { e }))?;
        // the preview cannot be interrupted; a cancel or stop that came during it is honoured now
        if let Some(abort) = self.poll() {
            return Err(abort);
        }
        if p.imgid != imgid {
            return Err(Abort::Error("the photo in the window changed; call photo_info".into()));
        }
        let mut rgb = crate::mcp::rgb_of(&p.rgba, p.width, p.height).map_err(Abort::Error)?;
        if let Some(map) = &p.map {
            crate::mcp::tint_mask(&mut rgb, map).map_err(Abort::Error)?;
        }
        Ok((rgb, p.width, p.height))
    }

    // one call to the page, waited for on this thread's channel, which also
    // brings a cancel, the end of the connection and a stop
    fn page_call(&mut self, tool: &str, args: Value) -> Result<Value, Abort> {
        let sh = self.sh.clone();
        let id = sh.next_id.fetch_add(1, Ordering::AcqRel);
        {
            let mut st = sh.state.lock().unwrap();
            st.pending.insert(id, self.tx.clone());
            st.running = Some(id);
        }
        sh.publish();
        sh.host.emit_call(id, tool, &args);
        let end = Instant::now() + sh.timing.call;
        let out = loop {
            let left = end.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(ConnMsg::Reply(i, v)) if i == id => break Ok(v),
                Ok(ConnMsg::Reloaded(i)) if i == id => break Err(Abort::Error(RELOADED.into())),
                Ok(ConnMsg::Line(l)) => {
                    if is_cancel(&l, self.client_id) {
                        break Err(Abort::Error("cancelled".into()));
                    }
                    self.queue.push_back(ConnMsg::Line(l));
                }
                Ok(ConnMsg::ReaderEnd) => break Err(Abort::Gone),
                Ok(ConnMsg::Stop(r)) => break Err(Abort::Stopped(r)),
                // an answer to an earlier call
                Ok(_) => {}
                Err(RecvTimeoutError::Timeout) => break Err(Abort::Error("the Immage window did not answer in time".into())),
                Err(RecvTimeoutError::Disconnected) => break Err(Abort::Gone),
            }
        };
        let still_waiting = {
            let mut st = sh.state.lock().unwrap();
            if st.running == Some(id) {
                st.running = None;
            }
            st.pending.remove(&id).is_some()
        };
        // the page is told to stop only when it has not answered or reloaded
        if out.is_err() && still_waiting {
            sh.host.emit_cancel(id);
        }
        sh.publish();
        out
    }
}

fn is_cancel(line: &str, id: u64) -> bool {
    serde_json::from_str::<Value>(line).ok().is_some_and(|v| v.get("cancel").and_then(Value::as_u64) == Some(id))
}

// the page's result as the client reads it: id, content, isError
fn reply_line(id: u64, result: &Value) -> String {
    match result.get("content") {
        Some(c) if c.is_array() => json!({ "id": id, "content": c, "isError": result.get("isError") == Some(&json!(true)) }).to_string(),
        _ => json!({ "id": id, "content": [text("the Immage window's answer was not understood")], "isError": true }).to_string(),
    }
}

#[cfg(test)]
mod tests;
