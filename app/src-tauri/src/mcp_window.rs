// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! `immage mcp`'s choice between the open Immage window and a private copy,
//! made for each tool call, and the tools in window mode.
//!
//! - Mode: connected to the window ⇒ window. Not connected and no headless
//!   photo open ⇒ ask the window (`window.json`, a connect, a hello); `ok` ⇒
//!   window. Else headless, whose engine starts on its first call. A mode
//!   change is told once, as the first text of the tool's reply.
//! - Window mode forwards the tool to the window, which runs it in the page;
//!   only `open_photo`, `close_photo`, `reset_edits`, `export` and the size of
//!   a render are decided here.
//!
//! Threads and channels. The main thread is the only one that writes (stdout
//! and the socket) and the only one that decides. Two readers feed one
//! channel of [`Event`]s that it waits on: the stdin thread (mcp.rs) and, for
//! as long as a link stands, a socket reader that ends when the main thread
//! closes the link or the window does. Both only read and send; they yield to
//! nothing and hold no lock. The main thread takes no lock either: it waits
//! on that channel, so a cancel or the end of stdin is seen during a call, a
//! `starting` retry and the idle time between calls alike. The file work here
//! (`window.json`, the data folder's lock, a path's folder) is the command's
//! own and runs on this process's main thread, never in the app.

use crate::assistant_link::{self as link, ConnectError, DiscoverError, HelloReply, Reason, Reader, Writer};
use crate::mcp::{self, tool_text, write_message, Headless, Tools};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

/// A render's longest edge in the window.
pub(crate) const WINDOW_MAX_SIZE: i64 = 2048;

const OPEN_REFUSED: &str = "In the window the user chooses the photo; ask them to open it in Immage.";
const EDIT_REFUSED: &str = "Ask the user, or use set_adjustments to put values back; every change is in the window's History.";
const EXPORT_REFUSED: &str = "Ask the user to export from the window.";
const STARTING: &str = "Immage is starting; try again in a moment";
const PRIVATE_COPY: &str = "Working on a private copy: call open_photo.";
const NOW_WINDOW: &str = "Now editing the photo open in the Immage window.";
const OFFER_WINDOW: &str = "Immage's window is open and accepts an assistant. Call close_photo to edit there instead.";
const NOT_ACCEPTING: &str = "Immage is open but not accepting an assistant (Preferences > General > AI assistant); working on a private copy.";

/// What the main thread waits for.
pub(crate) enum Event {
    /// A message from the agent, and whether it came with a Content-Length.
    Stdin(String, bool),
    StdinEnd,
    /// A line from the window's link number `.0`, or its end.
    Sock(u64, Sock),
}

pub(crate) enum Sock {
    Line(String),
    End,
}

#[derive(Clone, Copy)]
pub(crate) struct Timing {
    /// How long a window that says `starting` is waited for, and how often it is asked.
    pub starting: Duration,
    pub retry: Duration,
    /// How long "no window" is believed.
    pub missing: Duration,
    /// How long the window gets to answer a call it was told to cancel.
    pub cancel: Duration,
    /// The longest a call to the window is waited for (the window's own limit is 120 s).
    pub call: Duration,
    /// How long a call line may take to write.
    pub write: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Timing {
            starting: Duration::from_secs(10),
            retry: Duration::from_millis(500),
            missing: Duration::from_secs(2),
            cancel: Duration::from_secs(10),
            call: Duration::from_secs(180),
            write: Duration::from_secs(10),
        }
    }
}

/// A live link to the window. Dropping it closes the connection.
struct Link {
    gen: u64,
    writer: Writer,
    closer: link::Closer,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.closer.close();
    }
}

// why a call to the window did not come back with its answer
enum Fail {
    /// An error reply, or a reason the window could not be used: for the agent.
    Tool(String),
    /// The agent cancelled the call: it is not answered.
    Cancelled,
    /// The input ended: nothing is answered any more.
    Gone,
}

// why the window was not used for a call that had no photo yet
enum Why {
    /// No window.json, or nothing answering behind it.
    Missing,
    Busy,
    Version,
    Cannot,
    Admin,
}

enum Route {
    Window,
    Headless,
}

pub(crate) struct Router<H: Headless> {
    pub(crate) headless: H,
    runtime: PathBuf,
    tx: Sender<Event>,
    rx: Receiver<Event>,
    out: Box<dyn Write>,
    timing: Timing,
    // messages that came while a call or a wait ran, in order
    backlog: VecDeque<(String, bool)>,
    stdin_ended: bool,
    link: Option<Link>,
    gen: u64,
    next_id: u64,
    client: (String, String),
    // the agent's id of the tools/call that runs, and whether it was cancelled
    current: Option<Value>,
    cancelled: bool,
    // told to the agent in the next reply, as one text
    notes: Vec<String>,
    // the last reason for working headless that was told, so it is told once
    said: Option<&'static str>,
    // the window was lost since the last call: what to say, with the private-copy tail
    lost: Option<String>,
    offered: bool,
    no_window_until: Option<Instant>,
    // whether the app runs, asked once per mode change
    app_open: Option<bool>,
}

impl<H: Headless> Router<H> {
    pub(crate) fn new(headless: H, runtime: PathBuf, out: Box<dyn Write>, tx: Sender<Event>, rx: Receiver<Event>, timing: Timing) -> Self {
        Router {
            headless, runtime, tx, rx, out, timing, backlog: VecDeque::new(), stdin_ended: false, link: None, gen: 0, next_id: 0,
            client: ("unknown".into(), "0".into()), current: None, cancelled: false, notes: Vec::new(), said: None, lost: None,
            offered: false, no_window_until: None, app_open: None,
        }
    }

    pub(crate) fn write(&mut self, body: &Value, framed: bool) -> std::io::Result<()> {
        write_message(&mut self.out, body, framed)
    }

    /// The next message of the agent; none when its input has ended. Socket
    /// lines that come while nothing runs are handled here.
    pub(crate) fn next_message(&mut self) -> Option<(String, bool)> {
        if let Some(m) = self.backlog.pop_front() {
            return Some(m);
        }
        if self.stdin_ended {
            return None;
        }
        loop {
            match self.rx.recv() {
                Ok(Event::Stdin(t, f)) => return Some((t, f)),
                Ok(Event::StdinEnd) | Err(_) => {
                    self.stdin_ended = true;
                    self.link = None;
                    return None;
                }
                Ok(Event::Sock(g, s)) => self.idle_sock(g, &s),
            }
        }
    }

    // what the window says when no call runs: it is leaving, or it is gone
    fn idle_sock(&mut self, gen: u64, s: &Sock) {
        if self.link.as_ref().is_none_or(|l| l.gen != gen) {
            return;
        }
        match s {
            Sock::Line(l) => {
                if let Some(why) = bye_sentence(l) {
                    self.drop_link(why.to_string());
                }
            }
            Sock::End => self.drop_link(CLOSED.to_string()),
        }
    }

    // the link is over: the next call chooses again, and says so
    fn drop_link(&mut self, said: String) {
        self.link = None;
        self.lost = Some(said);
        self.app_open = None;
        self.no_window_until = None;
    }

    // what came in meanwhile: stdin to the backlog, socket lines to their handler
    fn pump_ready(&mut self) {
        while let Ok(e) = self.rx.try_recv() {
            match e {
                Event::Stdin(t, f) => self.backlog.push_back((t, f)),
                Event::StdinEnd => {
                    self.stdin_ended = true;
                }
                Event::Sock(g, s) => self.idle_sock(g, &s),
            }
        }
    }

    // a message that came during a call or a wait: true when it cancels the
    // call that runs. a ping is answered now; the rest waits its turn
    fn absorb(&mut self, text: String, framed: bool) -> bool {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            match v["method"].as_str() {
                Some("notifications/cancelled") if self.current.as_ref().is_some_and(|c| v["params"]["requestId"] == *c) => return true,
                Some("ping") if v.get("id").is_some_and(|i| !i.is_null()) => {
                    let _ = self.write(&json!({ "jsonrpc": "2.0", "id": v["id"], "result": {} }), framed);
                    return false;
                }
                _ => {}
            }
        }
        self.backlog.push_back((text, framed));
        false
    }

    // the end of the input during a call: nothing after it is answered
    fn input_ended(&mut self) {
        self.stdin_ended = true;
        self.backlog.clear();
    }

    // waits, with the agent's cancel and the end of its input seen at once
    fn wait(&mut self, within: Duration) -> Result<(), Fail> {
        let end = Instant::now() + within;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            match self.rx.recv_timeout(left) {
                Ok(Event::Stdin(t, f)) => {
                    if self.absorb(t, f) {
                        return Err(Fail::Cancelled);
                    }
                }
                Ok(Event::StdinEnd) | Err(RecvTimeoutError::Disconnected) => {
                    self.input_ended();
                    return Err(Fail::Gone);
                }
                Ok(Event::Sock(g, s)) => self.idle_sock(g, &s),
                Err(RecvTimeoutError::Timeout) => return Ok(()),
            }
        }
    }

    // ------------------------------------------------------------------ mode

    fn app_open(&mut self) -> bool {
        if let Some(o) = self.app_open {
            return o;
        }
        let open = crate::instance_lock::in_use(&self.runtime);
        self.app_open = Some(open);
        self.headless.app_open(open);
        open
    }

    fn note(&mut self, text: impl Into<String>) {
        self.notes.push(text.into());
    }

    fn route(&mut self) -> Result<Route, Fail> {
        // an end of input already queued is only noted: every request before it is still answered
        self.pump_ready();
        if self.link.is_some() {
            return Ok(Route::Window);
        }
        if self.headless.has_photo() {
            // sticky per photo; the window is only offered, once
            if !self.offered && link::discover(&self.runtime).is_ok() {
                self.offered = true;
                self.note(OFFER_WINDOW);
            }
            return Ok(Route::Headless);
        }
        let was_offered = std::mem::take(&mut self.offered);
        match self.try_window()? {
            Ok(()) => {
                self.said = None;
                self.lost = None;
                self.note(NOW_WINDOW);
                Ok(Route::Window)
            }
            Err(why) => {
                // an offer that led nowhere (the window went, or window.json was stale) is answered
                self.private(why, was_offered);
                Ok(Route::Headless)
            }
        }
    }

    // working headless: what is told, once
    fn private(&mut self, why: Why, tell_private: bool) {
        let (key, text): (&'static str, Option<&str>) = match why {
            Why::Missing => {
                if self.app_open() { ("off", Some(NOT_ACCEPTING)) } else { ("none", None) }
            }
            Why::Busy => ("busy", Some("Another assistant is controlling the Immage window; working on a private copy.")),
            Why::Version => ("version", Some("The open Immage is a different version, so its window cannot be used; working on a private copy.")),
            Why::Cannot => ("cannot", Some("Cannot connect to Immage's window; working on a private copy.")),
            Why::Admin => ("admin", Some("Immage runs as administrator, so an assistant cannot connect to it; working on a private copy.")),
        };
        if matches!(why, Why::Missing) {
            self.no_window_until = Some(Instant::now() + self.timing.missing);
        }
        if let Some(said) = self.lost.take() {
            let said = if said.is_empty() { PRIVATE_COPY.to_string() } else { format!("{said} {PRIVATE_COPY}") };
            self.note(said);
            // the reason is not told again on top of it
            self.said = Some(key);
            return;
        }
        if tell_private {
            self.note(PRIVATE_COPY);
        }
        if self.said != Some(key) {
            self.said = Some(key);
            if let Some(t) = text {
                self.note(t);
            }
        }
    }

    // finds the window and says hello. Ok(Err(why)) is a reason to work headless
    fn try_window(&mut self) -> Result<Result<(), Why>, Fail> {
        if self.no_window_until.is_some_and(|t| Instant::now() < t) {
            return Ok(Err(Why::Missing));
        }
        let info = match link::discover(&self.runtime) {
            Ok(i) => i,
            Err(DiscoverError::Missing) => return Ok(Err(Why::Missing)),
            Err(DiscoverError::Invalid(_)) => return Ok(Err(Why::Cannot)),
        };
        if info.protocol != link::PROTOCOL {
            return Ok(Err(Why::Version));
        }
        let started = Instant::now();
        loop {
            let mut conn = match link::connect(&info) {
                Ok(c) => c,
                Err(ConnectError::Missing) => return Ok(Err(Why::Missing)),
                Err(ConnectError::AccessDenied) => return Ok(Err(Why::Admin)),
                Err(ConnectError::Busy) => return Ok(Err(Why::Busy)),
                Err(ConnectError::Other(_)) => return Ok(Err(Why::Cannot)),
            };
            let (name, version) = self.client.clone();
            match link::client_hello(&mut conn, &info.token, &name, &version) {
                Ok(HelloReply::Ok { .. }) => {
                    self.gen += 1;
                    let gen = self.gen;
                    let link::Conn { reader, writer, closer } = conn;
                    spawn_reader(reader, gen, self.tx.clone());
                    self.link = Some(Link { gen, writer, closer });
                    self.app_open = None;
                    return Ok(Ok(()));
                }
                Ok(HelloReply::Refused(Reason::Busy)) => return Ok(Err(Why::Busy)),
                Ok(HelloReply::Refused(Reason::Token)) => return Ok(Err(Why::Cannot)),
                Ok(HelloReply::Refused(Reason::Protocol)) => return Ok(Err(Why::Version)),
                Ok(HelloReply::Refused(Reason::Starting)) => {
                    drop(conn);
                    // not headless: a later open_photo would then make that stick only
                    // because the app was loading
                    if started.elapsed() >= self.timing.starting {
                        return Err(Fail::Tool(STARTING.into()));
                    }
                    self.wait(self.timing.retry)?;
                }
                Err(_) => return Ok(Err(Why::Cannot)),
            }
        }
    }

    // ------------------------------------------------------------ the window

    // one call to the window, waited for on the merged channel
    fn ask(&mut self, tool: &str, args: &Value) -> Result<Vec<Value>, Fail> {
        self.next_id += 1;
        let id = self.next_id;
        let line = json!({ "id": id, "tool": tool, "args": args }).to_string();
        let timing = self.timing;
        let (gen, sent) = {
            let Some(l) = self.link.as_mut() else { return Err(Fail::Tool(CLOSED.into())) };
            (l.gen, l.writer.write_line(&line, timing.write))
        };
        match sent {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::InvalidInput => return Err(Fail::Tool("the request is too large for the Immage window".into())),
            Err(_) => return Err(self.lose(CLOSED)),
        }
        let mut end = Instant::now() + timing.call;
        let mut cancelling = false;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            let event = match self.rx.recv_timeout(left) {
                Ok(e) => e,
                Err(RecvTimeoutError::Timeout) => {
                    // the window never answered: it is not used again until it is asked afresh
                    return Err(if cancelling { Fail::Cancelled } else { self.lose("the Immage window did not answer in time") });
                }
                Err(RecvTimeoutError::Disconnected) => return Err(Fail::Gone),
            };
            match event {
                Event::Stdin(t, f) => {
                    // while a cancel is out, other messages are still taken: a ping is answered, the rest queued
                    if cancelling {
                        self.absorb(t, f);
                    } else if self.absorb(t, f) {
                        cancelling = true;
                        self.cancelled = true;
                        end = Instant::now() + timing.cancel;
                        let sent = self.link.as_mut().is_some_and(|l| l.writer.write_line(&json!({ "cancel": id }).to_string(), link::WRITE_BYE).is_ok());
                        if !sent {
                            // a link that takes no cancel is not trusted with the next call
                            self.drop_link(String::new());
                            return Err(Fail::Cancelled);
                        }
                    }
                }
                Event::StdinEnd => {
                    if let Some(l) = self.link.as_mut() {
                        let _ = l.writer.write_line(&json!({ "cancel": id }).to_string(), link::WRITE_BYE);
                    }
                    self.link = None;
                    self.input_ended();
                    return Err(Fail::Gone);
                }
                Event::Sock(g, _) if g != gen => {}
                Event::Sock(_, Sock::End) => {
                    return Err(if cancelling { self.lose_quietly(CLOSED) } else { self.lose(CLOSED_REPLY) });
                }
                Event::Sock(_, Sock::Line(l)) => {
                    let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
                    if let Some(word) = v.get("bye").and_then(Value::as_str) {
                        let sentence = bye_word(word);
                        return Err(if cancelling { self.lose_quietly(sentence) } else { self.lose(bye_reply(word)) });
                    }
                    if v.get("id").and_then(Value::as_u64) != Some(id) {
                        continue;
                    }
                    if cancelling {
                        return Err(Fail::Cancelled);
                    }
                    let Some(content) = v.get("content").and_then(Value::as_array) else {
                        return Err(Fail::Tool("the Immage window's answer was not understood".into()));
                    };
                    if v.get("isError") == Some(&json!(true)) {
                        return Err(Fail::Tool(text_of(content)));
                    }
                    return Ok(content.clone());
                }
            }
        }
    }

    // the link is over during a call: `reply` is this call's error, and the
    // next call says it works on a private copy
    fn lose(&mut self, reply: &str) -> Fail {
        self.drop_link(String::new());
        Fail::Tool(reply.to_string())
    }

    // as lose, for a call that was cancelled: it is not answered
    fn lose_quietly(&mut self, said: &str) -> Fail {
        self.drop_link(said.to_string());
        Fail::Cancelled
    }

    fn window_tool(&mut self, name: &str, args: &Value) -> Result<Vec<Value>, Fail> {
        match name {
            "open_photo" => self.open_in_window(args),
            "close_photo" | "reset_edits" => Err(Fail::Tool(EDIT_REFUSED.into())),
            "export" => Err(Fail::Tool(EXPORT_REFUSED.into())),
            "render" | "image_stats" => {
                let default = if name == "render" { mcp::RENDER_SIZE } else { mcp::STATS_SIZE };
                mcp::size_arg_max(args, default, WINDOW_MAX_SIZE).map_err(|e| Fail::Tool(format!("in the window, {e}")))?;
                self.ask(name, args)
            }
            "photo_info" => {
                let reply = self.ask(name, args)?;
                Ok(with_mode(reply, "window"))
            }
            // the window settles what is queued, then the edit is already kept
            "save_edits" => {
                self.ask(name, args)?;
                Ok(vec![tool_text(json!({ "saved": "automatic" }).to_string())])
            }
            _ => self.ask(name, args),
        }
    }

    // the photo open in the window is the only one: this is photo_info when the path names it
    fn open_in_window(&mut self, args: &Value) -> Result<Vec<Value>, Fail> {
        let tool = |s: &str| Fail::Tool(s.to_string());
        let path = args["path"].as_str().filter(|p| !p.is_empty()).ok_or_else(|| tool("open_photo needs a path"))?;
        let given = crate::cli_process::tool_path(path, "path").map_err(Fail::Tool)?;
        // before anything touches the file or its folder: a share that stalls must not hold the server
        if !given.parent().is_none_or(crate::volumes::answering) {
            return Err(Fail::Tool(format!("the folder of {path} does not answer")));
        }
        let full = crate::cli_process::plain_path(given.canonicalize().map_err(|e| Fail::Tool(format!("cannot read {path}: {e}")))?);
        let reply = self.ask("photo_info", &json!({}))?;
        let shown = serde_json::from_str::<Value>(&text_of(&reply)).ok().and_then(|v| v["path"].as_str().map(PathBuf::from));
        // the window's photo may be on a share that has stopped answering: its path is not touched then
        let shown = match shown {
            Some(p) if !p.parent().is_none_or(crate::volumes::answering) => {
                return Err(tool("The folder of the photo open in the window does not answer, so open_photo cannot check it; use photo_info."));
            }
            Some(p) => Some(p.canonicalize().ok().map(crate::cli_process::plain_path).unwrap_or(p)),
            None => None,
        };
        if shown.as_deref() == Some(full.as_path()) { Ok(with_mode(reply, "window")) } else { Err(tool(OPEN_REFUSED)) }
    }
}

const CLOSED: &str = "Immage was closed.";
const CLOSED_REPLY: &str = "Immage was closed; what it applied before that is saved as usual";

fn bye_word(word: &str) -> &'static str {
    match word {
        "off" => "The user turned assistant control off in Immage.",
        _ => CLOSED,
    }
}

fn bye_reply(word: &str) -> &'static str {
    match word {
        "off" => "the user turned assistant control off; what it applied before that is saved as usual",
        _ => CLOSED_REPLY,
    }
}

fn bye_sentence(line: &str) -> Option<&'static str> {
    let v: Value = serde_json::from_str(line).ok()?;
    v.get("bye").and_then(Value::as_str).map(bye_word)
}

fn text_of(content: &[Value]) -> String {
    content.iter().filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join("\n")
}

/// `photo_info`'s text with `mode` added when it is a JSON object.
pub(crate) fn with_mode(mut content: Vec<Value>, mode: &str) -> Vec<Value> {
    if let Some(first) = content.iter_mut().find(|c| c["type"] == "text") {
        if let Some(text) = first["text"].as_str() {
            *first = tool_text(mcp::add_mode(text, mode));
        }
    }
    content
}

// reads the window's lines for the main thread; ends with the link
fn spawn_reader(mut reader: Reader, gen: u64, tx: Sender<Event>) {
    std::thread::spawn(move || loop {
        match reader.read_line(None) {
            Ok(Some(l)) => {
                if tx.send(Event::Sock(gen, Sock::Line(l))).is_err() {
                    break;
                }
            }
            _ => {
                let _ = tx.send(Event::Sock(gen, Sock::End));
                break;
            }
        }
    });
}

impl<H: Headless> Tools for Router<H> {
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
        // the book tools are the server's own, whether or not a window is open
        // (books_mcp.rs); the window is never asked
        if let Some(r) = self.headless.books(name, args) {
            return Some(r);
        }
        if !mcp::tool_names().iter().any(|n| n == name) {
            return None;
        }
        self.cancelled = false;
        let result = match self.route() {
            Ok(Route::Window) => self.window_tool(name, args),
            Ok(Route::Headless) => self.headless.call(name, args).unwrap_or_else(|| Err(format!("unknown tool {name}"))).map_err(Fail::Tool),
            Err(f) => Err(f),
        };
        let notes = std::mem::take(&mut self.notes);
        let result = match result {
            Ok(c) => Ok(c),
            Err(Fail::Tool(e)) => Err(e),
            // not answered: the notes wait for the next reply
            Err(Fail::Cancelled) => {
                self.cancelled = true;
                self.notes = notes;
                return Some(Err("cancelled".to_string()));
            }
            // the input ended during the call: nothing is written, the server ends
            Err(Fail::Gone) => {
                self.cancelled = true;
                self.notes = notes;
                return Some(Err("the input ended".to_string()));
            }
        };
        if notes.is_empty() {
            return Some(result);
        }
        let note = notes.join("\n");
        Some(match result {
            Ok(mut c) => {
                c.insert(0, tool_text(note));
                Ok(c)
            }
            Err(e) => Err(format!("{note}\n{e}")),
        })
    }

    fn client(&mut self, name: &str, version: &str) {
        self.client = (name.to_string(), version.to_string());
    }

    fn request(&mut self, id: &Value) {
        self.current = Some(id.clone());
    }

    fn cancelled(&mut self) -> bool {
        self.current = None;
        std::mem::take(&mut self.cancelled)
    }
}

#[cfg(test)]
mod tests;
