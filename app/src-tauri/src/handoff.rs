// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A photo or folder opened from the desktop while Immage is running. On
//! Linux a double click starts a second Immage, which finds `app.lock` taken
//! (instance_lock.rs). It hands its path to the running one over `app.sock`
//! beside that lock (or a checked `$XDG_RUNTIME_DIR` fallback when that path
//! is too long for a Unix socket) and exits; the running one opens it as a
//! dropped file and comes to the front. macOS needs none of this: Finder sends
//! the file to the running app (`RunEvent::Opened` in main.rs).
//!
//! Both ends verify `SO_PEERCRED` matches this user, and reads enforce a total
//! deadline and size cap so a stalled or oversized peer cannot wedge handoffs.
//! The running app answers `ok` only while it is not exiting, so a relaunch,
//! which starts the new Immage while the old one is still closing, is never
//! handed to an app on its way out: the new one waits for the lock instead.
//!
//! LOCK ORDER: `WAKE` is a leaf, held only to store or take the wake pipe's
//! write descriptor, never across I/O.

pub const FILE: &str = "app.sock";

#[cfg(target_os = "linux")]
mod imp {
    use super::FILE;
    use sha2::{Digest, Sha256};
    use std::io::{self, Read, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    const WAIT: Duration = Duration::from_secs(3);
    // a path, not a file's contents
    const MAX: usize = 64 * 1024;
    // sun_path holds 108 bytes on Linux, with the terminator
    const MAX_SOCKET_PATH: usize = 100;

    static LEAVING: AtomicBool = AtomicBool::new(false);
    static WAKE: Mutex<Option<OwnedFd>> = Mutex::new(None);

    fn euid() -> u32 {
        // SAFETY: geteuid has no failure and touches no memory
        unsafe { libc::geteuid() }
    }

    fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
        let mut cred = libc::ucred { pid: 0, uid: 0, gid: 0 };
        let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
        // SAFETY: cred and len are valid for the call, len is its size
        let r = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_SOCKET,
                libc::SO_PEERCRED,
                (&mut cred as *mut libc::ucred).cast(),
                &mut len,
            )
        };
        if r != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(cred.uid)
    }

    fn peer_is_us(stream: &UnixStream) -> bool {
        peer_uid(stream).map(|uid| uid == euid()).unwrap_or(false)
    }

    fn check_private_dir(dir: &Path) -> io::Result<()> {
        let meta = std::fs::metadata(dir)?;
        if !meta.is_dir() || meta.uid() != euid() || meta.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "fallback socket folder is not a private folder of this user",
            ));
        }
        Ok(())
    }

    fn fallback_dir() -> Option<PathBuf> {
        std::env::var_os("XDG_RUNTIME_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)
    }

    pub(super) fn socket_path_with(runtime: &Path, fallback: Option<&Path>) -> io::Result<PathBuf> {
        let plain = runtime.join(FILE);
        if plain.as_os_str().len() <= MAX_SOCKET_PATH {
            return Ok(plain);
        }
        let dir = fallback.ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "socket path is too long and XDG_RUNTIME_DIR is unset")
        })?;
        check_private_dir(dir)?;
        let hash = Sha256::digest(runtime.as_os_str().as_encoded_bytes());
        let name: String = hash[..4].iter().map(|b| format!("{b:02x}")).collect();
        let path = dir.join(format!("immage-handoff-{name}.sock"));
        if path.as_os_str().len() > MAX_SOCKET_PATH {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "fallback socket path is too long"));
        }
        Ok(path)
    }

    fn socket_path(runtime: &Path) -> io::Result<PathBuf> {
        socket_path_with(runtime, fallback_dir().as_deref())
    }

    fn wake_pipe() -> io::Result<(OwnedFd, OwnedFd)> {
        let mut fds = [0 as libc::c_int; 2];
        // SAFETY: fds holds the two descriptors pipe2 fills in
        if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC | libc::O_NONBLOCK) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: pipe2 returned two new descriptors that nothing else owns
        Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
    }

    /// Reads until EOF within `deadline`, rejecting inputs larger than `max`.
    fn read_bounded_within(stream: &UnixStream, max: usize, deadline: Instant) -> Option<Vec<u8>> {
        let mut bytes = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            stream.set_read_timeout(Some(left.max(Duration::from_millis(1)))).ok()?;
            match (&*stream).read(&mut buf) {
                Ok(0) => return Some(bytes),
                Ok(n) => {
                    if bytes.len() + n > max {
                        return None;
                    }
                    bytes.extend_from_slice(&buf[..n]);
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => return None,
            }
        }
    }

    /// Hands `path` (none: only show the window) to the Immage running on this
    /// data. True when it took it.
    pub fn send(runtime: &Path, path: Option<&str>) -> bool {
        let Ok(socket) = socket_path(runtime) else { return false };
        let Ok(mut stream) = UnixStream::connect(&socket) else { return false };
        if !peer_is_us(&stream) {
            return false;
        }
        let deadline = Instant::now() + WAIT;
        let _ = stream.set_write_timeout(Some(WAIT));
        let sent = stream
            .write_all(path.unwrap_or_default().as_bytes())
            .and_then(|()| stream.shutdown(std::net::Shutdown::Write));
        sent.is_ok() && read_bounded_within(&stream, 8, deadline).is_some_and(|reply| reply == b"ok")
    }

    /// Takes paths from later Immages until the app exits. Call while holding
    /// `app.lock`: any `app.sock` left is then a dead app's.
    pub fn listen(runtime: &Path, take: impl Fn(Option<PathBuf>) + Send + 'static) -> io::Result<()> {
        let socket = socket_path(runtime)?;
        let _ = std::fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket)?;
        let setup = std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))
            .and_then(|()| listener.set_nonblocking(true))
            .and_then(|()| wake_pipe());
        let (wake_read, wake_write) = match setup {
            Ok(pair) => pair,
            Err(e) => {
                let _ = std::fs::remove_file(&socket);
                return Err(e);
            }
        };
        *WAKE.lock().unwrap_or_else(|e| e.into_inner()) = Some(wake_write);
        if let Err(e) = std::thread::Builder::new().name("handoff".into()).spawn(move || {
            loop {
                if LEAVING.load(Ordering::SeqCst) {
                    break;
                }
                let mut fds = [
                    libc::pollfd { fd: listener.as_raw_fd(), events: libc::POLLIN, revents: 0 },
                    libc::pollfd { fd: wake_read.as_raw_fd(), events: libc::POLLIN, revents: 0 },
                ];
                // SAFETY: fds is valid for two entries
                let r = unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) };
                if r < 0 {
                    if io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                        continue;
                    }
                    break;
                }
                if fds[1].revents != 0 || LEAVING.load(Ordering::SeqCst) {
                    break;
                }
                let stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(e)
                        if matches!(
                            e.kind(),
                            io::ErrorKind::WouldBlock
                                | io::ErrorKind::Interrupted
                                | io::ErrorKind::ConnectionAborted
                        ) =>
                    {
                        continue;
                    }
                    Err(_) => break,
                };
                if stream.set_nonblocking(false).is_err() || !peer_is_us(&stream) {
                    continue;
                }
                let deadline = Instant::now() + WAIT;
                let Some(bytes) = read_bounded_within(&stream, MAX, deadline) else {
                    continue;
                };
                let _ = stream.set_write_timeout(Some(WAIT));
                // answered before the window is touched, so the sender exits promptly
                if LEAVING.load(Ordering::SeqCst) || (&stream).write_all(b"ok").is_err() {
                    continue;
                }
                take((!bytes.is_empty()).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&bytes))));
            }
        }) {
            let _ = WAKE.lock().unwrap_or_else(|e| e.into_inner()).take();
            let _ = std::fs::remove_file(&socket);
            return Err(e);
        }
        Ok(())
    }

    /// The app is exiting: later Immages start on their own.
    pub fn stop(runtime: &Path) {
        if !LEAVING.swap(true, Ordering::SeqCst) {
            if let Some(wake) = WAKE.lock().unwrap_or_else(|e| e.into_inner()).take() {
                let byte = 1u8;
                // SAFETY: one byte from a valid buffer to our own wake pipe
                unsafe { libc::write(wake.as_raw_fd(), (&byte as *const u8).cast(), 1) };
            }
            if let Ok(socket) = socket_path(runtime) {
                let _ = std::fs::remove_file(socket);
            }
        }
    }

    #[cfg(test)]
    pub fn reset() {
        let _ = WAKE.lock().unwrap_or_else(|e| e.into_inner()).take();
        LEAVING.store(false, Ordering::SeqCst);
    }
}

#[cfg(target_os = "linux")]
pub use imp::{listen, send, stop};

#[cfg(not(target_os = "linux"))]
pub fn send(_runtime: &std::path::Path, _path: Option<&str>) -> bool {
    false
}

#[cfg(not(target_os = "linux"))]
pub fn listen(_runtime: &std::path::Path, _take: impl Fn(Option<std::path::PathBuf>) + Send + 'static) -> std::io::Result<()> {
    Ok(())
}

#[cfg(not(target_os = "linux"))]
pub fn stop(_runtime: &std::path::Path) {}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;
    use std::sync::mpsc;
    use std::time::Duration;

    // one test for listen/stop: LEAVING and WAKE are process-wide, as they are in the app
    #[test]
    fn a_later_immage_hands_over_its_path_until_the_app_exits() {
        imp::reset();
        let d = std::env::temp_dir().join(format!("immage-handoff-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // nothing running: the later one starts itself
        assert!(!send(&d, Some("/x")));
        // a dead app's socket is replaced
        std::fs::write(d.join(FILE), b"").unwrap();
        let (tx, rx) = mpsc::channel();
        listen(&d, move |p| tx.send(p).unwrap()).unwrap();
        assert_eq!(std::fs::metadata(d.join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        let odd = "/photos/a b/ü\u{1F426}.arw";
        assert!(send(&d, Some(odd)));
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), Some(PathBuf::from(odd)));
        // oversized payloads are rejected rather than truncated
        let too_big = "a".repeat(64 * 1024 + 1);
        assert!(!send(&d, Some(&too_big)));
        assert!(rx.recv_timeout(Duration::from_millis(150)).is_err());
        // a plain second start only brings the window forward
        assert!(send(&d, None));
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), None);
        // a relaunch while the app exits is not taken
        stop(&d);
        assert!(!d.join(FILE).exists());
        assert!(!send(&d, Some("/x")));
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn long_runtime_path_uses_private_fallback_dir() {
        let base = std::env::temp_dir().join(format!("immage-handoff-fb-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let priv_dir = base.join("priv");
        let open_dir = base.join("open");
        std::fs::create_dir_all(&priv_dir).unwrap();
        std::fs::create_dir_all(&open_dir).unwrap();
        std::fs::set_permissions(&priv_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::set_permissions(&open_dir, std::fs::Permissions::from_mode(0o755)).unwrap();

        let long_runtime = PathBuf::from(format!("/{}/runtime", "x".repeat(110)));
        assert!(imp::socket_path_with(&long_runtime, None).is_err());
        assert!(imp::socket_path_with(&long_runtime, Some(&open_dir)).is_err());
        let resolved = imp::socket_path_with(&long_runtime, Some(&priv_dir)).unwrap();
        assert_eq!(resolved.parent(), Some(priv_dir.as_path()));
        assert!(resolved.as_os_str().len() <= 100);

        std::fs::remove_dir_all(base).unwrap();
    }
}
