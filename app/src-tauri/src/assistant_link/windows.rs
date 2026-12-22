// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The link's endpoint on Windows: a named pipe with a random name, for the
//! current user only, no remote clients, opened overlapped on both ends.
//!
//! A synchronous pipe handle serializes reads and writes on one file object:
//! a read that waits for a cancel would block the reply's write. So every read
//! and write here has its own `OVERLAPPED` and its own event, and waits on
//! them; a read can be pending while a write completes.
//!
//! The handle is shared by the connection's reader, writer and closer in an
//! `Arc`, and closed only when the last of them is gone (`Owned`'s `Drop`),
//! never by a thread that another may still be using it from.

use super::{ConnectError, Sink, Source};
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use windows::core::{Error, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_ACCESS_DENIED, ERROR_BROKEN_PIPE, ERROR_FILE_NOT_FOUND, ERROR_IO_PENDING, ERROR_NO_DATA, ERROR_OPERATION_ABORTED,
    ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL, INVALID_HANDLE_VALUE, WAIT_EVENT, WAIT_OBJECT_0,
    WIN32_ERROR,
};
use windows::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{GetTokenInformation, TokenElevation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_ELEVATION, TOKEN_QUERY, TOKEN_USER};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAGS_AND_ATTRIBUTES, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, FILE_SHARE_MODE, OPEN_EXISTING,
    PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
};
use windows::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, GetNamedPipeServerProcessId, NAMED_PIPE_MODE, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT};
use windows::Win32::System::Threading::{CreateEventW, GetCurrentProcess, OpenProcessToken, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE};
use windows::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

// the name's fixed part, then a UUID's 32 hex digits (Bound::bind)
const NAME_PREFIX: &str = r"\\.\pipe\immage-assistant-";
// the pipe's own buffers; a write that does not fit waits for the reader
const BUFFER: u32 = 64 << 10;
// the longest piece one WriteFile gets, so a deadline is met within one piece
const WRITE_PIECE: usize = 1 << 20;
// instances at once: the connected client, and one listening to answer another
const MAX_INSTANCES: u32 = 2;
// how long accept waits before trying again to make a listening instance
const RETRY: u32 = 50;

/// The folder. Its ACL comes from `%APPDATA%`, which is the user's alone, so
/// there is no mode to set.
pub(super) fn private_dir(dir: &std::path::Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)
}

pub(super) fn create_private(path: &std::path::Path) -> io::Result<std::fs::File> {
    std::fs::File::create(path)
}

// ------------------------------------------------------------------ handles and errors

/// A handle closed when dropped. Handles are plain integers to the kernel and
/// safe to use from any thread.
struct Owned(HANDLE);

// SAFETY: a kernel handle is not tied to a thread
unsafe impl Send for Owned {}
unsafe impl Sync for Owned {}

impl Owned {
    fn is_valid(&self) -> bool {
        !self.0.is_invalid() && !self.0 .0.is_null()
    }
}

impl Drop for Owned {
    fn drop(&mut self) {
        if self.is_valid() {
            // SAFETY: this handle is ours and closed once, here
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}

/// The Win32 code in an error, 0 if it holds none.
fn code(e: &Error) -> u32 {
    let c = e.code().0 as u32;
    if c >> 16 == 0x8007 {
        c & 0xFFFF
    } else {
        0
    }
}

fn is(e: &Error, want: WIN32_ERROR) -> bool {
    code(e) == want.0
}

fn io_err(e: Error) -> io::Error {
    match code(&e) {
        0 => io::Error::other(e.to_string()),
        c => io::Error::from_raw_os_error(c as i32),
    }
}

fn event(manual_reset: bool) -> io::Result<Owned> {
    // SAFETY: no attributes, no name
    unsafe { CreateEventW(None, manual_reset, false, PCWSTR::null()) }.map(Owned).map_err(io_err)
}

fn zeroed_overlapped(event: &Owned) -> OVERLAPPED {
    // SAFETY: an all-zero OVERLAPPED is the documented initial state
    let mut ov: OVERLAPPED = unsafe { std::mem::zeroed() };
    ov.hEvent = event.0;
    ov
}

// ------------------------------------------------------------------ access

/// A security descriptor that lets the current user, and no one else, use the
/// pipe. `attrs` points into `descriptor`, which is freed with it.
struct Access {
    descriptor: PSECURITY_DESCRIPTOR,
    attrs: SECURITY_ATTRIBUTES,
}

// SAFETY: read-only after construction, and freed once
unsafe impl Send for Access {}

impl Access {
    fn current_user() -> io::Result<Access> {
        let (sid, elevated) = current_user()?;
        // an elevated process also labels the pipe High, no-write-up: a client
        // of medium integrity (the usual `immage mcp`) is then refused, and
        // reports "runs as administrator". Without the label it would be let
        // in by the DACL, as the same user
        let label = if elevated { "S:(ML;;NW;;;HI)" } else { "" };
        let sddl = HSTRING::from(format!("D:P(A;;GA;;;{sid}){label}"));
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        // SAFETY: the string is valid for the call; the descriptor it makes is
        // freed in Drop
        unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(&sddl, SDDL_REVISION_1, &mut descriptor, None) }.map_err(io_err)?;
        let attrs = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: descriptor.0, bInheritHandle: false.into() };
        Ok(Access { descriptor, attrs })
    }
}

impl Drop for Access {
    fn drop(&mut self) {
        // SAFETY: the descriptor came from LocalAlloc in the conversion call
        unsafe { LocalFree(Some(HLOCAL(self.descriptor.0))) };
    }
}

/// The user's SID as a string, and whether the process runs elevated.
fn current_user() -> io::Result<(String, bool)> {
    let mut token = HANDLE::default();
    // SAFETY: the out-pointer is valid; the handle is closed below
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.map_err(io_err)?;
    let token = Owned(token);
    let mut len = 0u32;
    // the first call only asks how much room the answer needs
    // SAFETY: no buffer, a valid length out-pointer
    let _ = unsafe { GetTokenInformation(token.0, TokenUser, None, 0, &mut len) };
    if len == 0 {
        return Err(io_err(Error::from_thread()));
    }
    let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
    let mut got = 0u32;
    // SAFETY: the buffer is a TOKEN_ELEVATION and its size is given
    let elevated = unsafe {
        GetTokenInformation(token.0, TokenElevation, Some((&mut elevation as *mut TOKEN_ELEVATION).cast()), std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut got)
    }
    .map(|()| elevation.TokenIsElevated != 0)
    // a token that cannot say is treated as elevated: the label only refuses
    .unwrap_or(true);
    // eight-byte units: TOKEN_USER holds pointers
    let mut buf = vec![0u64; (len as usize).div_ceil(8)];
    // SAFETY: buf holds at least len bytes
    unsafe { GetTokenInformation(token.0, TokenUser, Some(buf.as_mut_ptr().cast()), len, &mut len) }.map_err(io_err)?;
    // SAFETY: the call filled buf with a TOKEN_USER, aligned for it
    let user = unsafe { &*(buf.as_ptr() as *const TOKEN_USER) };
    let mut text = PWSTR::null();
    // SAFETY: the SID points into buf, which is alive; the string is freed below
    unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) }.map_err(io_err)?;
    // SAFETY: the conversion made a valid, terminated string
    let sid = unsafe { text.to_string() };
    // SAFETY: allocated by the conversion with LocalAlloc
    unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
    sid.map(|sid| (sid, elevated)).map_err(io::Error::other)
}

// ------------------------------------------------------------------ the window's side

/// Ends a pending `accept`: sets the event it waits on besides the connect.
#[derive(Clone)]
pub struct Stopper(Arc<Owned>);

impl Stopper {
    pub fn stop(&self) {
        // SAFETY: a valid event handle, kept alive by the Arc
        let _ = unsafe { SetEvent(self.0 .0) };
    }
}

pub(super) struct Bound {
    name: HSTRING,
    endpoint: String,
    access: Access,
    // the instance that listens for the next client
    next: Option<Owned>,
    stop: Arc<Owned>,
}

fn create_instance(name: &HSTRING, access: &Access, first: bool) -> io::Result<Owned> {
    let mut open = PIPE_ACCESS_DUPLEX.0 | FILE_FLAG_OVERLAPPED.0;
    if first {
        // a pipe of this name that already exists is not ours: fail
        open |= FILE_FLAG_FIRST_PIPE_INSTANCE.0;
    }
    let mode = NAMED_PIPE_MODE(PIPE_TYPE_BYTE.0 | PIPE_READMODE_BYTE.0 | PIPE_WAIT.0 | PIPE_REJECT_REMOTE_CLIENTS.0);
    // SAFETY: the name and the attributes are valid for the call
    let h = unsafe { CreateNamedPipeW(name, FILE_FLAGS_AND_ATTRIBUTES(open), mode, MAX_INSTANCES, BUFFER, BUFFER, 0, Some(&access.attrs)) };
    let h = Owned(h);
    if h.0 == INVALID_HANDLE_VALUE || !h.is_valid() {
        return Err(io_err(Error::from_thread()));
    }
    Ok(h)
}

impl Bound {
    pub(super) fn bind(_assistant: &std::path::Path, _runtime: &std::path::Path) -> Result<Bound, String> {
        let fail = |e: io::Error| format!("pipe: {e}");
        let access = Access::current_user().map_err(fail)?;
        let endpoint = format!("{NAME_PREFIX}{}", uuid::Uuid::new_v4().simple());
        let name = HSTRING::from(&endpoint);
        let first = create_instance(&name, &access, true).map_err(fail)?;
        let stop = Arc::new(event(true).map_err(fail)?);
        Ok(Bound { name, endpoint, access, next: Some(first), stop })
    }

    pub(super) fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub(super) fn stopper(&self) -> Stopper {
        Stopper(self.stop.clone())
    }

    fn stopped(&self, wait_ms: u32) -> bool {
        // SAFETY: a valid event handle
        let which = unsafe { WaitForSingleObject(self.stop.0, wait_ms) };
        which == WAIT_OBJECT_0
    }

    pub(super) fn accept(&mut self) -> io::Result<Option<RawConn>> {
        loop {
            if self.stopped(0) {
                return Ok(None);
            }
            // after a client took the listening instance, the one for the next
            // may not exist yet (both instances in use): try again till stop
            let pipe = match self.next.take() {
                Some(p) => p,
                None => match create_instance(&self.name, &self.access, false) {
                    Ok(p) => p,
                    Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY.0 as i32) => {
                        if self.stopped(RETRY) {
                            return Ok(None);
                        }
                        continue;
                    }
                    Err(e) => return Err(e),
                },
            };
            let ev = event(true)?;
            let mut ov = zeroed_overlapped(&ev);
            // SAFETY: ov and its event outlive the operation: every path below
            // waits for it to complete or cancels and waits
            let started = unsafe { ConnectNamedPipe(pipe.0, Some(&mut ov)) };
            let connected = match started {
                Ok(()) => true,
                Err(e) if is(&e, ERROR_PIPE_CONNECTED) => true,
                // the client came and went before we saw it
                Err(e) if is(&e, ERROR_NO_DATA) => false,
                Err(e) if is(&e, ERROR_IO_PENDING) => {
                    // SAFETY: both are valid events
                    let which = unsafe { WaitForMultipleObjects(&[ev.0, self.stop.0], false, INFINITE) };
                    let mut n = 0u32;
                    if which == WAIT_OBJECT_0 {
                        // SAFETY: the operation is complete
                        unsafe { GetOverlappedResult(pipe.0, &ov, &mut n, false) }.is_ok()
                    } else {
                        // the stop event, or a failed wait: cancel, and wait
                        // for the cancel to finish before ov goes out of scope
                        // SAFETY: cancelling our own operation on our handle
                        unsafe {
                            let _ = CancelIoEx(pipe.0, Some(&ov));
                            let _ = GetOverlappedResult(pipe.0, &ov, &mut n, true);
                        }
                        // only the stop event's index means stopped
                        if which == WAIT_EVENT(WAIT_OBJECT_0.0 + 1) {
                            return Ok(None);
                        }
                        return Err(io::Error::other("waiting for a client failed"));
                    }
                }
                Err(e) => return Err(io_err(e)),
            };
            if !connected {
                // a client that came and went before we saw it
                continue;
            }
            // the next client reaches a listening instance at once, and is
            // answered busy; with both in use this fails, and is retried above
            self.next = create_instance(&self.name, &self.access, false).ok();
            return Ok(Some(RawConn(Arc::new(Shared { pipe, closed: AtomicBool::new(false) }))));
        }
    }

    pub(super) fn cleanup(&self) {}
}

// ------------------------------------------------------------------ connections

struct Shared {
    pipe: Owned,
    // set by the closer; a read that starts later does not wait
    closed: AtomicBool,
}

pub struct RawConn(Arc<Shared>);

impl RawConn {
    /// Fails when an event cannot be made; the pipe is closed with `self`.
    pub(super) fn split(self) -> io::Result<(Rd, Wr, Closer)> {
        Ok((Rd::new(self.0.clone())?, Wr::new(self.0.clone())?, Closer(self.0)))
    }
}

enum Transfer {
    Done(u32),
    /// The peer is gone or the connection was closed here.
    Ended,
}

// one read or write: issued with the half's own OVERLAPPED and event, waited
// for, and always complete (or cancelled and reaped) when this returns, so the
// OVERLAPPED and the buffer are never used after
fn transfer(
    shared: &Shared,
    ev: &Owned,
    ov: &mut OVERLAPPED,
    within: Option<Duration>,
    issue: impl FnOnce(*mut OVERLAPPED) -> windows::core::Result<()>,
) -> io::Result<Transfer> {
    *ov = zeroed_overlapped(ev);
    let pipe = shared.pipe.0;
    let pending = match issue(ov) {
        Ok(()) => false,
        Err(e) if is(&e, ERROR_IO_PENDING) => true,
        Err(e) if is(&e, ERROR_BROKEN_PIPE) || is(&e, ERROR_NO_DATA) || is(&e, ERROR_PIPE_NOT_CONNECTED) => return Ok(Transfer::Ended),
        Err(e) => return Err(io_err(e)),
    };
    let mut timed_out = false;
    if pending {
        // the closer sets the flag and then cancels; ours is issued before the
        // check, so one of the two cancels it
        if shared.closed.load(Ordering::SeqCst) {
            // SAFETY: our operation on our handle
            let _ = unsafe { CancelIoEx(pipe, Some(ov)) };
        }
        let ms = within.map(|d| d.as_millis().min(u128::from(INFINITE - 1)) as u32).unwrap_or(INFINITE);
        // SAFETY: a valid event
        if unsafe { WaitForSingleObject(ev.0, ms) } != WAIT_OBJECT_0 {
            timed_out = true;
            // SAFETY: as above; a NOT_FOUND here means it just completed
            let _ = unsafe { CancelIoEx(pipe, Some(ov)) };
        }
    }
    let mut n = 0u32;
    // the wait is bounded: the operation is complete or cancelled
    // SAFETY: ov belongs to the operation issued above
    match unsafe { GetOverlappedResult(pipe, ov, &mut n, true) } {
        Ok(()) => Ok(Transfer::Done(n)),
        Err(e) if is(&e, ERROR_OPERATION_ABORTED) => {
            if shared.closed.load(Ordering::SeqCst) {
                Ok(Transfer::Ended)
            } else if timed_out {
                Err(io::ErrorKind::TimedOut.into())
            } else {
                Err(io_err(e))
            }
        }
        Err(e) if is(&e, ERROR_BROKEN_PIPE) || is(&e, ERROR_NO_DATA) || is(&e, ERROR_PIPE_NOT_CONNECTED) => Ok(Transfer::Ended),
        Err(e) => Err(io_err(e)),
    }
}

pub struct Rd {
    shared: Arc<Shared>,
    ev: Owned,
    // boxed: the address stays put while a read is pending
    ov: Box<OVERLAPPED>,
}

pub struct Wr {
    shared: Arc<Shared>,
    ev: Owned,
    ov: Box<OVERLAPPED>,
}

fn blank() -> Box<OVERLAPPED> {
    // SAFETY: an all-zero OVERLAPPED
    Box::new(unsafe { std::mem::zeroed() })
}

impl Rd {
    fn new(shared: Arc<Shared>) -> io::Result<Rd> {
        Ok(Rd { shared, ev: event(true)?, ov: blank() })
    }
}

impl Wr {
    fn new(shared: Arc<Shared>) -> io::Result<Wr> {
        Ok(Wr { shared, ev: event(true)?, ov: blank() })
    }
}

impl Source for Rd {
    fn read_some(&mut self, buf: &mut [u8], within: Option<Duration>) -> io::Result<usize> {
        if self.shared.closed.load(Ordering::SeqCst) {
            return Ok(0);
        }
        let pipe = self.shared.pipe.0;
        // SAFETY: buf and the OVERLAPPED stay valid until transfer returns,
        // which waits out the operation
        let done = transfer(&self.shared, &self.ev, &mut self.ov, within, |ov| unsafe { ReadFile(pipe, Some(buf), None, Some(ov)) })?;
        Ok(match done {
            Transfer::Done(n) => n as usize,
            Transfer::Ended => 0,
        })
    }
}

impl Sink for Wr {
    fn write_some(&mut self, buf: &[u8], within: Duration) -> io::Result<usize> {
        if self.shared.closed.load(Ordering::SeqCst) {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        let pipe = self.shared.pipe.0;
        let piece = &buf[..buf.len().min(WRITE_PIECE)];
        // SAFETY: as in read_some
        let done = transfer(&self.shared, &self.ev, &mut self.ov, Some(within), |ov| unsafe { WriteFile(pipe, Some(piece), None, Some(ov)) })?;
        match done {
            Transfer::Done(n) => Ok(n as usize),
            Transfer::Ended => Err(io::ErrorKind::BrokenPipe.into()),
        }
    }
}

// SAFETY: the OVERLAPPED holds raw pointers the kernel fills in; each half is
// used by one thread at a time, and moves between threads only while idle
unsafe impl Send for Rd {}
unsafe impl Send for Wr {}

/// Ends the connection from any thread: marks it closed and cancels whatever
/// is pending on the handle, which a waiting read reports as the end. The
/// handle itself stays open until every part is dropped, so the peer reads
/// what was written, then sees the pipe end.
#[derive(Clone)]
pub struct Closer(Arc<Shared>);

impl Closer {
    pub fn close(&self) {
        self.0.closed.store(true, Ordering::SeqCst);
        // SAFETY: cancels all of this process's pending I/O on our handle; an
        // error means there was none
        let _ = unsafe { CancelIoEx(self.0.pipe.0, None) };
    }
}

// both instances taken may be a moment's overlap, so it is asked once more
pub(super) fn connect(endpoint: &str, pid: u32) -> Result<RawConn, ConnectError> {
    match connect_once(endpoint, pid) {
        Err(ConnectError::Busy) => {
            std::thread::sleep(std::time::Duration::from_millis(100));
            connect_once(endpoint, pid)
        }
        other => other,
    }
}

fn connect_once(endpoint: &str, pid: u32) -> Result<RawConn, ConnectError> {
    // window.json is a file anyone of this user may rewrite: it names only
    // the pipe the window makes, and no other file or pipe
    let ours = endpoint.strip_prefix(NAME_PREFIX).is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
    if !ours {
        return Err(ConnectError::Other("the endpoint is not the window's pipe".into()));
    }
    let name = HSTRING::from(endpoint);
    let flags = FILE_FLAGS_AND_ATTRIBUTES(FILE_FLAG_OVERLAPPED.0 | SECURITY_SQOS_PRESENT.0 | SECURITY_IDENTIFICATION.0);
    // identification only: the window can see who we are, not act as us
    // SAFETY: the name is valid for the call
    let opened = unsafe { CreateFileW(&name, GENERIC_READ.0 | GENERIC_WRITE.0, FILE_SHARE_MODE(0), None, OPEN_EXISTING, flags, None) };
    match opened {
        Ok(h) => {
            let pipe = Owned(h);
            // the process that made the pipe is the one window.json names
            let mut server = 0u32;
            // SAFETY: a valid pipe handle and out-pointer
            match unsafe { GetNamedPipeServerProcessId(pipe.0, &mut server) } {
                Ok(()) if server == pid => Ok(RawConn(Arc::new(Shared { pipe, closed: AtomicBool::new(false) }))),
                Ok(()) => Err(ConnectError::Other("the pipe belongs to another process".into())),
                Err(e) => Err(ConnectError::Other(e.to_string())),
            }
        }
        Err(e) if is(&e, ERROR_FILE_NOT_FOUND) => Err(ConnectError::Missing),
        // both instances are taken: another assistant
        Err(e) if is(&e, ERROR_PIPE_BUSY) => Err(ConnectError::Busy),
        Err(e) if is(&e, ERROR_ACCESS_DENIED) => Err(ConnectError::AccessDenied),
        Err(e) => Err(ConnectError::Other(e.to_string())),
    }
}
