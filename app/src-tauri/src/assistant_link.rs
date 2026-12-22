// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The local link between the open Immage window and `immage mcp`: how the
//! window says it accepts an assistant, how the command finds it, and the
//! lines they exchange. Nothing here knows the tools; the threads that serve
//! (assistant_window.rs) and call (mcp_window.rs) use it.
//!
//! - Ownership: `<runtime>/assistant/window.lock`, an OS file lock tried and
//!   never waited for, held by the [`Owner`] for as long as the instance
//!   serves. With the lock, whatever is left in the folder is stale and is
//!   replaced without a probe. The lock file stays, as `instance.lock` does.
//! - Endpoint: a Unix socket (unix.rs) or a named pipe (windows.rs), reachable
//!   by this user only. `window.json` names it and carries a random token, and
//!   is written after the endpoint is bound.
//! - Lines: newline-delimited JSON, one object per line. Into the window at
//!   most 1 MiB, out of it at most 32 MiB. Every read and write can carry a
//!   deadline, so a peer that stops talking or reading holds nothing.
//! - Hello: the first line from a client carries the token, within 2 s of
//!   connecting.
//!
//! Locks and threads: this module starts no thread. `window.lock` is held by
//! its [`Owner`] and by nothing else, never together with another lock, and
//! is never waited for, so it cannot deadlock with `instance.lock` or
//! `save-edits.lock`. The owner thread (the supervisor) is the only one that
//! takes the lock, binds, writes `window.json` and removes it. A [`Listener`]
//! is used by one thread, and only its [`Stopper`] is shared. A [`Conn`] gives
//! a reader, a writer and a closer: one thread reads, one thread writes, and
//! the closer wakes a pending read from another thread. No function here holds
//! a lock across file or socket work; the only lock is the file lock above.
//!
//! The window's side is used by assistant_window.rs; the client's (`discover`,
//! `connect`, `client_hello`, `Role::Client`) by `immage mcp` (mcp_window.rs).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{File, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[cfg(unix)]
#[path = "assistant_link/unix.rs"]
mod sys;
#[cfg(windows)]
#[path = "assistant_link/windows.rs"]
mod sys;

pub use sys::{Closer, Stopper};

/// The link's protocol number, in `window.json` and the hello.
pub const PROTOCOL: u32 = 1;
/// The longest line into the window.
pub const MAX_IN: usize = 1 << 20;
/// The longest line out of the window: a 2048 px render is 1-2 MiB of base64.
pub const MAX_OUT: usize = 32 << 20;
/// A client must say hello this soon after connecting.
pub const HELLO_DEADLINE: Duration = Duration::from_secs(2);
/// How long a client waits for the answer to its hello.
pub const HELLO_REPLY_WAIT: Duration = Duration::from_secs(5);
/// Deadline for a reply line, and for the closing `bye`.
pub const WRITE_REPLY: Duration = Duration::from_secs(30);
pub const WRITE_BYE: Duration = Duration::from_secs(1);

const DIR: &str = "assistant";
const LOCK: &str = "window.lock";
const INFO: &str = "window.json";
const CHUNK: usize = 64 << 10;

// ------------------------------------------------------------------ ownership

#[derive(Debug, PartialEq)]
pub enum OwnerError {
    /// Another process serves: this one does not.
    Held,
    /// The lock cannot be made or taken (some network file systems), or the
    /// folder is not ours.
    Unavailable(String),
}

/// The right to serve the link. Hold it until the stop is done: the endpoint
/// and `window.json` are only touched while it is held.
#[derive(Debug)]
pub struct Owner {
    dir: PathBuf,
    // held for its lock; closing the file releases it, with the process too
    _lock: File,
}

impl Owner {
    /// Takes `<runtime>/assistant/window.lock` without waiting. A free lock
    /// means whatever `window.json` is left is stale, so it goes now.
    pub fn take(runtime: &Path) -> Result<Arc<Owner>, OwnerError> {
        let dir = assistant_dir(runtime);
        let unavailable = |what: &Path, e: io::Error| OwnerError::Unavailable(format!("{}: {e}", what.display()));
        std::fs::create_dir_all(runtime).map_err(|e| unavailable(runtime, e))?;
        sys::private_dir(&dir).map_err(|e| unavailable(&dir, e))?;
        let path = dir.join(LOCK);
        let file = File::options().create(true).truncate(false).read(true).write(true).open(&path).map_err(|e| unavailable(&path, e))?;
        match file.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(OwnerError::Held),
            Err(TryLockError::Error(e)) => return Err(unavailable(&path, e)),
        }
        let owner = Owner { dir, _lock: file };
        owner.remove_discovery();
        let _ = std::fs::remove_file(owner.dir.join(format!("{INFO}.tmp")));
        Ok(Arc::new(owner))
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Takes `window.json` away: the first step of a stop.
    pub fn remove_discovery(&self) {
        let _ = std::fs::remove_file(self.dir.join(INFO));
    }
}

fn assistant_dir(runtime: &Path) -> PathBuf {
    runtime.join(DIR)
}

// ------------------------------------------------------------------ discovery

/// `window.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Discovery {
    pub protocol: u32,
    pub immage: String,
    pub pid: u32,
    /// The socket's path or the pipe's name.
    pub endpoint: String,
    pub token: String,
}

#[derive(Debug, PartialEq)]
pub enum DiscoverError {
    /// No `window.json`: no window serves.
    Missing,
    /// The file is there and not a discovery file, or cannot be read.
    Invalid(String),
}

/// Reads `window.json`. The client never removes it.
pub fn discover(runtime: &Path) -> Result<Discovery, DiscoverError> {
    let path = assistant_dir(runtime).join(INFO);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(DiscoverError::Missing),
        Err(e) => return Err(DiscoverError::Invalid(e.to_string())),
    };
    serde_json::from_str(&text).map_err(|e| DiscoverError::Invalid(e.to_string()))
}

// atomic: a crash between the write and the rename leaves the old file whole
// or none, never half. unix: the file is born 0600, inside a 0700 folder
fn write_discovery(dir: &Path, info: &Discovery) -> io::Result<()> {
    let tmp = dir.join(format!("{INFO}.tmp"));
    let text = serde_json::to_string_pretty(info).map_err(io::Error::other)?;
    // whatever a crashed run (or someone else) left at the temporary's name
    // goes first: create_private makes a new file or fails, so the published
    // file is never one that existed with other permissions
    let _ = std::fs::remove_file(&tmp);
    let result = (|| -> io::Result<()> {
        let mut f = sys::create_private(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, dir.join(INFO))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// 64 hex characters from two random v4 UUIDs.
pub fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// Equal strings, in time that does not depend on where they differ. A length
/// that differs says no at once: the length of a token is not a secret.
pub fn tokens_match(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ------------------------------------------------------------------ framing

/// Where bytes come from. `within` is how long this one read may wait; none
/// waits for as long as it takes. The end of the stream is `Ok(0)`, and a wait
/// that ran out is `ErrorKind::TimedOut`.
pub trait Source {
    fn read_some(&mut self, buf: &mut [u8], within: Option<Duration>) -> io::Result<usize>;
}

/// Where bytes go: how many were taken within the time, or `TimedOut`.
pub trait Sink {
    fn write_some(&mut self, buf: &[u8], within: Duration) -> io::Result<usize>;
}

fn timed_out() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "timed out")
}

fn invalid(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what.to_string())
}

/// Lines, one at a time, none longer than the cap.
pub struct LineReader<S: Source> {
    src: S,
    cap: usize,
    buf: Vec<u8>,
    // where the unread bytes begin, and how far into them is known to hold no
    // newline, so a long line is not searched twice. Lines already returned
    // are cut off once per read, not once per line
    start: usize,
    scanned: usize,
    chunk: Vec<u8>,
    failed: bool,
    opened: Instant,
}

impl<S: Source> LineReader<S> {
    pub fn new(src: S, cap: usize) -> Self {
        LineReader { src, cap, buf: Vec::new(), start: 0, scanned: 0, chunk: vec![0; CHUNK], failed: false, opened: Instant::now() }
    }

    /// When the connection was made: the hello's clock starts here.
    pub fn opened(&self) -> Instant {
        self.opened
    }

    /// The next line without its newline; none at the end of the stream.
    /// Blank lines are skipped. `within` bounds the whole call; on `TimedOut`
    /// the bytes read so far are kept for the next call. A line over the cap
    /// is an `InvalidData` error and the reader is spent: close the
    /// connection. So is a stream that ends inside a line (`UnexpectedEof`).
    pub fn read_line(&mut self, within: Option<Duration>) -> io::Result<Option<String>> {
        if self.failed {
            return Err(invalid("the stream is spent"));
        }
        let deadline = within.map(|w| Instant::now() + w);
        loop {
            if let Some(i) = self.buf[self.scanned..].iter().position(|&b| b == b'\n') {
                let end = self.scanned + i;
                if end - self.start > self.cap {
                    return Err(self.fail("line too long"));
                }
                let mut line = self.buf[self.start..end].to_vec();
                self.start = end + 1;
                self.scanned = self.start;
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                if line.is_empty() {
                    continue;
                }
                return match String::from_utf8(line) {
                    Ok(s) => Ok(Some(s)),
                    Err(_) => Err(self.fail("not UTF-8")),
                };
            }
            self.scanned = self.buf.len();
            if self.buf.len() - self.start > self.cap {
                return Err(self.fail("line too long"));
            }
            let wait = match deadline {
                None => None,
                Some(d) => match d.checked_duration_since(Instant::now()) {
                    Some(left) if !left.is_zero() => Some(left),
                    _ => return Err(timed_out()),
                },
            };
            let n = self.src.read_some(&mut self.chunk, wait)?;
            if n == 0 {
                if self.buf[self.start..].iter().all(|b| b.is_ascii_whitespace()) {
                    return Ok(None);
                }
                self.failed = true;
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the stream ended inside a line"));
            }
            if self.start > 0 {
                self.buf.drain(..self.start);
                self.scanned -= self.start;
                self.start = 0;
            }
            self.buf.extend_from_slice(&self.chunk[..n]);
        }
    }

    fn fail(&mut self, what: &str) -> io::Error {
        self.failed = true;
        self.buf = Vec::new();
        self.start = 0;
        self.scanned = 0;
        invalid(what)
    }
}

/// Lines out, none longer than the cap.
pub struct LineWriter<S: Sink> {
    sink: S,
    cap: usize,
    broken: bool,
}

impl<S: Sink> LineWriter<S> {
    pub fn new(sink: S, cap: usize) -> Self {
        LineWriter { sink, cap, broken: false }
    }

    /// One line and its newline, all within `within`. A line over the cap or
    /// with a newline inside is refused before anything is written
    /// (`InvalidInput`), and the writer goes on. Any other failure (a
    /// `TimedOut` one too) may leave half a line on the wire: the writer is
    /// spent and the connection must be closed.
    pub fn write_line(&mut self, line: &str, within: Duration) -> io::Result<()> {
        if self.broken {
            return Err(io::Error::new(io::ErrorKind::BrokenPipe, "an earlier write failed"));
        }
        if line.len() > self.cap {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "line too long"));
        }
        if line.contains('\n') {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "a line holds no newline"));
        }
        let deadline = Instant::now() + within;
        let result = self.put(line.as_bytes(), deadline).and_then(|()| self.put(b"\n", deadline));
        if result.is_err() {
            self.broken = true;
        }
        result
    }

    fn put(&mut self, mut bytes: &[u8], deadline: Instant) -> io::Result<()> {
        while !bytes.is_empty() {
            let left = match deadline.checked_duration_since(Instant::now()) {
                Some(l) if !l.is_zero() => l,
                _ => return Err(timed_out()),
            };
            match self.sink.write_some(bytes, left)? {
                0 => return Err(io::Error::new(io::ErrorKind::WriteZero, "the peer closed")),
                n => bytes = &bytes[n..],
            }
        }
        Ok(())
    }
}

/// Which end of the link: it decides the caps.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Role {
    /// The window: reads at most 1 MiB, writes at most 32 MiB.
    Window,
    /// `immage mcp`: the other way round.
    Client,
}

pub type Reader = LineReader<sys::Rd>;
pub type Writer = LineWriter<sys::Wr>;

/// One connection, in the parts its threads use.
pub struct Conn {
    pub reader: Reader,
    pub writer: Writer,
    /// Wakes a pending `read_line` from another thread, which then ends with
    /// `Ok(None)`, or `UnexpectedEof` when part of a line was already read.
    /// Writes already made are still delivered to the peer.
    pub closer: Closer,
}

impl Conn {
    // the raw connection is dropped, and so closed, when this fails
    fn from_raw(raw: sys::RawConn, role: Role) -> io::Result<Conn> {
        let (rd, wr, closer) = raw.split()?;
        let (read_cap, write_cap) = match role {
            Role::Window => (MAX_IN, MAX_OUT),
            Role::Client => (MAX_OUT, MAX_IN),
        };
        Ok(Conn { reader: LineReader::new(rd, read_cap), writer: LineWriter::new(wr, write_cap), closer })
    }

    /// Answers a client that cannot be served now (`busy`, `starting`): it
    /// reads the client's hello first, so the answer is not lost to a reset,
    /// then writes the reason and closes. It waits up to the hello deadline:
    /// call it off the accepting thread.
    pub fn refuse(mut self, reason: Reason) {
        let left = HELLO_DEADLINE.saturating_sub(self.reader.opened().elapsed());
        let _ = self.reader.read_line(Some(left));
        let _ = self.writer.write_line(&HelloReply::Refused(reason).line(), WRITE_BYE);
        self.closer.close();
    }
}

// ------------------------------------------------------------------ hello

/// Why a hello is not answered `ok`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Reason {
    Token,
    Busy,
    Starting,
    Protocol,
}

impl Reason {
    pub fn as_str(self) -> &'static str {
        match self {
            Reason::Token => "token",
            Reason::Busy => "busy",
            Reason::Starting => "starting",
            Reason::Protocol => "protocol",
        }
    }

    fn parse(s: &str) -> Option<Reason> {
        [Reason::Token, Reason::Busy, Reason::Starting, Reason::Protocol].into_iter().find(|r| r.as_str() == s)
    }
}

/// The window's answer to a hello.
#[derive(Debug, Clone, PartialEq)]
pub enum HelloReply {
    Ok { immage: String },
    Refused(Reason),
}

impl HelloReply {
    pub fn line(&self) -> String {
        match self {
            HelloReply::Ok { immage } => json!({"ok": true, "immage": immage}).to_string(),
            HelloReply::Refused(r) => json!({"ok": false, "reason": r.as_str()}).to_string(),
        }
    }

    pub fn parse(line: &str) -> Option<HelloReply> {
        let v: Value = serde_json::from_str(line).ok()?;
        match v.get("ok")?.as_bool()? {
            true => Some(HelloReply::Ok { immage: v.get("immage")?.as_str()?.to_string() }),
            false => Some(HelloReply::Refused(Reason::parse(v.get("reason")?.as_str()?)?)),
        }
    }
}

/// What a client says about itself. It comes from the other side of the link:
/// show it as plain text only.
#[derive(Debug, Clone, PartialEq)]
pub struct Hello {
    pub client_name: String,
    pub client_version: String,
}

#[derive(Debug)]
pub enum HelloError {
    /// Nothing within the deadline.
    Late,
    /// The client left before saying hello.
    Closed,
    /// Wrong token.
    Token,
    /// Not a hello, or another protocol number.
    Protocol,
    #[allow(dead_code)] // the cause, for a Debug of the error
    Io(io::Error),
}

impl HelloError {
    /// The answer to send, when there is one to send.
    pub fn reason(&self) -> Option<Reason> {
        match self {
            HelloError::Token => Some(Reason::Token),
            HelloError::Protocol => Some(Reason::Protocol),
            _ => None,
        }
    }
}

// names are shown in the window: no control characters, a sane length
fn plain(v: Option<&Value>) -> String {
    let s = v.and_then(Value::as_str).unwrap_or_default();
    s.chars().filter(|c| !c.is_control() && !is_format(*c)).take(100).collect()
}

// Unicode category Cf: bidi controls (U+202E can make a name read backwards),
// zero-width characters, the soft hyphen, tags and the like
fn is_format(c: char) -> bool {
    matches!(c as u32,
        0xAD | 0x600..=0x605 | 0x61C | 0x6DD | 0x70F | 0x180E | 0x200B..=0x200F | 0x202A..=0x202E
        | 0x2060..=0x2064 | 0x2066..=0x206F | 0xFEFF | 0xFFF9..=0xFFFB | 0xE0001 | 0xE0020..=0xE007F)
}

/// The first line of a connection, which must come within `HELLO_DEADLINE` of
/// the connection being made and carry `token`. On success the caller answers
/// (`HelloReply`); on `Token` or `Protocol` it answers with the reason and
/// closes.
pub fn read_hello(reader: &mut Reader, token: &str) -> Result<Hello, HelloError> {
    let left = HELLO_DEADLINE.saturating_sub(reader.opened().elapsed());
    read_hello_within(reader, token, left)
}

fn read_hello_within<S: Source>(reader: &mut LineReader<S>, token: &str, within: Duration) -> Result<Hello, HelloError> {
    let line = match reader.read_line(Some(within)) {
        Ok(Some(l)) => l,
        Ok(None) => return Err(HelloError::Closed),
        Err(e) if e.kind() == io::ErrorKind::TimedOut => return Err(HelloError::Late),
        Err(e) if e.kind() == io::ErrorKind::InvalidData => return Err(HelloError::Protocol),
        Err(e) => return Err(HelloError::Io(e)),
    };
    let v: Value = serde_json::from_str(&line).map_err(|_| HelloError::Protocol)?;
    if v.get("hello").and_then(Value::as_u64) != Some(PROTOCOL as u64) {
        return Err(HelloError::Protocol);
    }
    // a missing token compares as empty, and fails like a wrong one
    if !tokens_match(v.get("token").and_then(Value::as_str).unwrap_or_default(), token) {
        return Err(HelloError::Token);
    }
    let client = v.get("client");
    Ok(Hello { client_name: plain(client.and_then(|c| c.get("name"))), client_version: plain(client.and_then(|c| c.get("version"))) })
}

// ------------------------------------------------------------------ the window's side

/// The bound endpoint and its `window.json`. Use it from one thread; share
/// its [`Stopper`]. Dropping it takes `window.json` and the socket away.
pub struct Listener {
    owner: Arc<Owner>,
    sys: sys::Bound,
    info: Discovery,
}

impl Listener {
    /// Binds the endpoint (whatever a dead instance left there is replaced),
    /// then writes `window.json`. Not called without the owner, which the
    /// listener keeps until it is dropped, so the files are never touched
    /// without the lock.
    pub fn bind(owner: &Arc<Owner>, runtime: &Path, immage: &str) -> Result<Listener, String> {
        let sys = sys::Bound::bind(owner.dir(), runtime)?;
        let info = Discovery { protocol: PROTOCOL, immage: immage.to_string(), pid: std::process::id(), endpoint: sys.endpoint().to_string(), token: new_token() };
        write_discovery(owner.dir(), &info).map_err(|e| format!("{}: {e}", owner.dir().join(INFO).display()))?;
        Ok(Listener { owner: owner.clone(), sys, info })
    }

    #[cfg(test)]
    pub fn discovery(&self) -> &Discovery {
        &self.info
    }

    pub fn token(&self) -> &str {
        &self.info.token
    }

    /// Waits for a client; none once stopped. A peer of another user is
    /// closed without a word and the wait goes on. An error is the listener
    /// failing: the caller pauses before trying again. The hello is the
    /// caller's next step (`read_hello`).
    pub fn accept(&mut self) -> io::Result<Option<Conn>> {
        match self.sys.accept()? {
            Some(raw) => Conn::from_raw(raw, Role::Window).map(Some),
            None => Ok(None),
        }
    }

    /// Ends a pending `accept` and every later one. Safe from any thread, and
    /// after the listener is gone.
    pub fn stopper(&self) -> Stopper {
        self.sys.stopper()
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.owner.remove_discovery();
        self.sys.cleanup();
    }
}

// ------------------------------------------------------------------ the client's side

#[derive(Debug, PartialEq)]
pub enum ConnectError {
    /// Nothing there: no window serves, or it is gone.
    Missing,
    /// This user may not connect (an Immage run as administrator).
    AccessDenied,
    /// Windows: both pipe instances are taken: another assistant.
    #[cfg_attr(not(windows), allow(dead_code))]
    Busy,
    Other(String),
}

/// Connects to the endpoint `window.json` named. The hello is the next step
/// (`client_hello`).
pub fn connect(info: &Discovery) -> Result<Conn, ConnectError> {
    let raw = sys::connect(&info.endpoint, info.pid)?;
    Conn::from_raw(raw, Role::Client).map_err(|e| ConnectError::Other(e.to_string()))
}

/// Says hello and reads the answer, as `immage mcp` does first. The write
/// takes at most the hello deadline, the answer `HELLO_REPLY_WAIT`.
pub fn client_hello(conn: &mut Conn, token: &str, name: &str, version: &str) -> io::Result<HelloReply> {
    let line = json!({"hello": PROTOCOL, "token": token, "client": {"name": name, "version": version}}).to_string();
    conn.writer.write_line(&line, HELLO_DEADLINE)?;
    match conn.reader.read_line(Some(HELLO_REPLY_WAIT))? {
        Some(l) => HelloReply::parse(&l).ok_or_else(|| invalid("not a hello reply")),
        None => Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the window closed")),
    }
}

#[cfg(test)]
mod tests;
