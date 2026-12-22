// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The link's endpoint on Linux and macOS: a Unix socket in the owner's
//! `0700` folder, `0600`, whose peers must be this user.

use super::{ConnectError, Sink, Source};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

const SOCK: &str = "window.sock";
// sun_path holds 108 bytes on Linux and 104 on macOS, with the terminator
const MAX_SOCKET_PATH: usize = 100;

fn euid() -> u32 {
    // SAFETY: geteuid has no failure and touches no memory
    unsafe { libc::geteuid() }
}

/// The folder, `0700` and ours. A folder that is already there but belongs to
/// someone else is not ours to serve from.
pub(super) fn private_dir(dir: &Path) -> io::Result<()> {
    match std::fs::DirBuilder::new().mode(0o700).create(dir) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let meta = std::fs::metadata(dir)?;
    if !meta.is_dir() || meta.uid() != euid() {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not a folder of this user"));
    }
    if meta.mode() & 0o077 != 0 {
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// A new file only this user can read, from its first byte. `create_new` is
/// O_EXCL: it fails on anything already there, a symlink included, instead of
/// following it or keeping that file's permissions.
pub(super) fn create_private(path: &Path) -> io::Result<File> {
    File::options().write(true).create_new(true).mode(0o600).open(path)
}

// the fallback folder for a long path: ours, and closed to group and others
// altogether (0700, which $XDG_RUNTIME_DIR and macOS's $TMPDIR are). The socket
// is born with the umask's mode and made 0600 a moment later; in a folder that
// others cannot enter that moment reaches no one, and there is no need to change
// the process-wide umask around bind
pub(super) fn check_dir(dir: &Path) -> Result<(), String> {
    let meta = std::fs::metadata(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if !meta.is_dir() {
        return Err(format!("{} is not a folder", dir.display()));
    }
    if meta.uid() != euid() {
        return Err(format!("{} belongs to another user", dir.display()));
    }
    if meta.mode() & 0o077 != 0 {
        return Err(format!("{} is open to others", dir.display()));
    }
    Ok(())
}

/// Where the socket goes. In the owner's folder, unless that path is too long
/// for a socket address: then in `fallback` (the user's runtime folder on
/// Linux, `$TMPDIR` on macOS) under a name made from the runtime folder's, so
/// a development build and a release do not meet. The fallback is checked.
pub(super) fn socket_path(assistant: &Path, runtime: &Path, fallback: Option<&Path>) -> Result<PathBuf, String> {
    let plain = assistant.join(SOCK);
    if plain.as_os_str().len() <= MAX_SOCKET_PATH {
        return Ok(plain);
    }
    let dir = fallback.ok_or("the socket's path is too long, and there is no runtime folder for it")?;
    check_dir(dir)?;
    let hash = Sha256::digest(runtime.as_os_str().as_encoded_bytes());
    let name: String = hash[..4].iter().map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!("immage-assistant-{name}.sock"));
    if path.as_os_str().len() > MAX_SOCKET_PATH {
        return Err(format!("{} is too long for a socket", path.display()));
    }
    Ok(path)
}

fn fallback_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let var = "TMPDIR";
    #[cfg(not(target_os = "macos"))]
    let var = "XDG_RUNTIME_DIR";
    std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Whether a peer is the user the window runs as.
pub(super) fn same_user(peer: u32, ours: u32) -> bool {
    peer == ours
}

#[cfg(target_os = "linux")]
fn peer_uid(s: &UnixStream) -> io::Result<u32> {
    let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    // SAFETY: cred and len are valid for the call, len is its size
    let r = unsafe { libc::getsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_PEERCRED, (&mut cred as *mut libc::ucred).cast(), &mut len) };
    if r != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(cred.uid)
}

#[cfg(target_os = "macos")]
fn peer_uid(s: &UnixStream) -> io::Result<u32> {
    let (mut uid, mut gid) = (0 as libc::uid_t, 0 as libc::gid_t);
    // SAFETY: both out-pointers are valid for the call
    if unsafe { libc::getpeereid(s.as_raw_fd(), &mut uid, &mut gid) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(uid)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn peer_uid(_: &UnixStream) -> io::Result<u32> {
    Err(io::Error::new(io::ErrorKind::Unsupported, "no peer credentials here"))
}

pub(super) fn peer_is_us(s: &UnixStream) -> bool {
    peer_uid(s).map(|p| same_user(p, euid())).unwrap_or(false)
}

// ------------------------------------------------------------------ stopping

// a self-pipe: a byte on it wakes the poll in accept, with no connect that
// could itself wait on a full backlog. Both ends live here, so a Stopper that
// outlives the listener still writes into an open pipe, never a closed (or
// reused) descriptor
struct Wake {
    stopped: AtomicBool,
    read: OwnedFd,
    write: OwnedFd,
}

#[derive(Clone)]
pub struct Stopper(Arc<Wake>);

impl Stopper {
    pub fn stop(&self) {
        self.0.stopped.store(true, Ordering::SeqCst);
        let byte = 1u8;
        // SAFETY: one byte from a valid buffer to our own pipe; a full pipe
        // (EAGAIN) means the reader is already awake
        unsafe { libc::write(self.0.write.as_raw_fd(), (&byte as *const u8).cast(), 1) };
    }
}

#[cfg(not(target_os = "linux"))]
fn cloexec_nonblock(fd: std::os::fd::RawFd) -> io::Result<()> {
    // SAFETY: fcntl on a descriptor we own
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags < 0 || libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC) < 0 {
            return Err(io::Error::last_os_error());
        }
        let status = libc::fcntl(fd, libc::F_GETFL);
        if status < 0 || libc::fcntl(fd, libc::F_SETFL, status | libc::O_NONBLOCK) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn wake_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as libc::c_int; 2];
    // SAFETY: fds holds the two descriptors pipe2 fills in
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC | libc::O_NONBLOCK) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: pipe2 returned two new descriptors that nothing else owns
    Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}

// macOS has no pipe2: the flags are set after, and a fork between the two
// calls is the one case this leaks a descriptor into
#[cfg(not(target_os = "linux"))]
fn wake_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
    let mut fds = [0 as libc::c_int; 2];
    // SAFETY: fds holds the two descriptors pipe fills in
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: pipe returned two new descriptors that nothing else owns
    let (r, w) = unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    cloexec_nonblock(r.as_raw_fd())?;
    cloexec_nonblock(w.as_raw_fd())?;
    Ok((r, w))
}

// ------------------------------------------------------------------ the window's side

pub(super) struct Bound {
    listener: UnixListener,
    path: PathBuf,
    endpoint: String,
    wake: Arc<Wake>,
}

impl Bound {
    /// Under the ownership lock: whatever is at the path is a dead instance's
    /// and goes, with no probe.
    pub(super) fn bind(assistant: &Path, runtime: &Path) -> Result<Bound, String> {
        let path = socket_path(assistant, runtime, fallback_dir().as_deref())?;
        Bound::bind_at(path)
    }

    #[cfg(test)]
    pub(super) fn bind_at_for_test(path: PathBuf) -> Result<Bound, String> {
        Bound::bind_at(path)
    }

    fn bind_at(path: PathBuf) -> Result<Bound, String> {
        let fail = |e: io::Error| format!("{}: {e}", path.display());
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(fail(e)),
        }
        let listener = UnixListener::bind(&path).map_err(fail)?;
        // the folder is already closed to others: this is the second lock
        let sealed = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).and_then(|()| listener.set_nonblocking(true));
        let (read, write) = match sealed.and_then(|()| wake_pipe()) {
            Ok(p) => p,
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                return Err(fail(e));
            }
        };
        let endpoint = path.to_string_lossy().into_owned();
        Ok(Bound { listener, path, endpoint, wake: Arc::new(Wake { stopped: AtomicBool::new(false), read, write }) })
    }

    pub(super) fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub(super) fn stopper(&self) -> Stopper {
        Stopper(self.wake.clone())
    }

    pub(super) fn accept(&mut self) -> io::Result<Option<RawConn>> {
        loop {
            if self.wake.stopped.load(Ordering::SeqCst) {
                return Ok(None);
            }
            let mut fds = [
                libc::pollfd { fd: self.listener.as_raw_fd(), events: libc::POLLIN, revents: 0 },
                libc::pollfd { fd: self.wake.read.as_raw_fd(), events: libc::POLLIN, revents: 0 },
            ];
            // SAFETY: fds is valid for two entries
            let r = unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) };
            if r < 0 {
                let e = io::Error::last_os_error();
                if e.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                return Err(e);
            }
            if fds[1].revents != 0 {
                return Ok(None);
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    // macOS hands on the listener's non-blocking mode
                    stream.set_nonblocking(false)?;
                    if !peer_is_us(&stream) {
                        continue;
                    }
                    return Ok(Some(RawConn(stream)));
                }
                Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted | io::ErrorKind::ConnectionAborted) => continue,
                Err(e) => return Err(e),
            }
        }
    }

    pub(super) fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

// ------------------------------------------------------------------ connections

pub struct RawConn(UnixStream);

impl RawConn {
    /// Fails when descriptors run out; the stream is dropped (closed) then.
    pub(super) fn split(self) -> io::Result<(Rd, Wr, Closer)> {
        let (r, w) = (self.0.try_clone()?, self.0.try_clone()?);
        Ok((Rd(r), Wr(w), Closer(Arc::new(self.0))))
    }
}

pub struct Rd(UnixStream);
pub struct Wr(UnixStream);

// the socket's timeouts are options of the socket, one for each direction,
// shared by its clones: only this half sets its own
fn at_least_a_millisecond(d: Duration) -> Duration {
    d.max(Duration::from_millis(1))
}

impl Source for Rd {
    fn read_some(&mut self, buf: &mut [u8], within: Option<Duration>) -> io::Result<usize> {
        self.0.set_read_timeout(within.map(at_least_a_millisecond))?;
        loop {
            return match self.0.read(buf) {
                Ok(n) => Ok(n),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => Err(io::ErrorKind::TimedOut.into()),
                // the peer's reset or our own shutdown ends it as a close does
                Err(e) if matches!(e.kind(), io::ErrorKind::ConnectionReset | io::ErrorKind::BrokenPipe | io::ErrorKind::NotConnected) => Ok(0),
                Err(e) => Err(e),
            };
        }
    }
}

impl Sink for Wr {
    fn write_some(&mut self, buf: &[u8], within: Duration) -> io::Result<usize> {
        self.0.set_write_timeout(Some(at_least_a_millisecond(within)))?;
        loop {
            return match self.0.write(buf) {
                Ok(n) => Ok(n),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => Err(io::ErrorKind::TimedOut.into()),
                Err(e) => Err(e),
            };
        }
    }
}

/// Wakes a pending read and ends the connection, from any thread. Bytes
/// already written stay deliverable to the peer.
#[derive(Clone)]
pub struct Closer(Arc<UnixStream>);

impl Closer {
    pub fn close(&self) {
        let _ = self.0.shutdown(std::net::Shutdown::Both);
    }
}

/// How long a connect may wait for the window's backlog.
const CONNECT_WITHIN: Duration = Duration::from_secs(2);

// a connect that cannot hang: a window that stopped accepting (a full backlog)
// answers EAGAIN to a non-blocking connect, which is retried until the time is up
fn connect_within(path: &Path, within: Duration) -> io::Result<UnixStream> {
    use std::os::unix::ffi::OsStrExt;
    let bytes = path.as_os_str().as_bytes();
    // SAFETY: an all-zero sockaddr_un is a valid value
    let mut addr: libc::sockaddr_un = unsafe { std::mem::zeroed() };
    if bytes.len() >= addr.sun_path.len() || bytes.contains(&0) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "the socket's path does not fit"));
    }
    addr.sun_family = libc::AF_UNIX as libc::sa_family_t;
    for (to, from) in addr.sun_path.iter_mut().zip(bytes) {
        *to = *from as libc::c_char;
    }
    // SAFETY: plain fd calls; the descriptor is owned by `fd` from here on
    // close-on-exec from the start where the system has it; else set at once below
    #[cfg(target_os = "linux")]
    let kind = libc::SOCK_STREAM | libc::SOCK_CLOEXEC;
    #[cfg(not(target_os = "linux"))]
    let kind = libc::SOCK_STREAM;
    let fd = unsafe {
        let raw = libc::socket(libc::AF_UNIX, kind, 0);
        if raw < 0 {
            return Err(io::Error::last_os_error());
        }
        OwnedFd::from_raw_fd(raw)
    };
    let raw = fd.as_raw_fd();
    // SAFETY: fcntl on a descriptor we own
    unsafe {
        #[cfg(not(target_os = "linux"))]
        if libc::fcntl(raw, libc::F_SETFD, libc::FD_CLOEXEC) < 0 {
            return Err(io::Error::last_os_error());
        }
        let flags = libc::fcntl(raw, libc::F_GETFL);
        if flags < 0 || libc::fcntl(raw, libc::F_SETFL, flags | libc::O_NONBLOCK) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    let end = std::time::Instant::now() + within;
    loop {
        // SAFETY: addr is a valid sockaddr_un for the length given
        let r = unsafe { libc::connect(raw, (&addr as *const libc::sockaddr_un).cast(), std::mem::size_of::<libc::sockaddr_un>() as libc::socklen_t) };
        if r == 0 {
            break;
        }
        let e = io::Error::last_os_error();
        match e.raw_os_error() {
            Some(libc::EINTR) => continue,
            Some(libc::EISCONN) => break,
            Some(libc::EAGAIN) | Some(libc::EINPROGRESS) | Some(libc::EALREADY) => {
                if std::time::Instant::now() >= end {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "the window did not accept the connection"));
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => return Err(e),
        }
    }
    // the stream is used blocking, with its own timeouts
    // SAFETY: fcntl on a descriptor we own
    unsafe {
        let flags = libc::fcntl(raw, libc::F_GETFL);
        if flags < 0 || libc::fcntl(raw, libc::F_SETFL, flags & !libc::O_NONBLOCK) < 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(UnixStream::from(fd))
}

// the server's pid is for the Windows pipe, whose name anyone could take; here
// the socket's peer is checked to be this user
pub(super) fn connect(endpoint: &str, _pid: u32) -> Result<RawConn, ConnectError> {
    match connect_within(Path::new(endpoint), CONNECT_WITHIN) {
        Ok(s) => {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            if !peer_is_us(&s) {
                return Err(ConnectError::Other("the socket is not this user's".into()));
            }
            Ok(RawConn(s))
        }
        Err(e) => Err(match e.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => ConnectError::Missing,
            io::ErrorKind::PermissionDenied => ConnectError::AccessDenied,
            _ => ConnectError::Other(e.to_string()),
        }),
    }
}
