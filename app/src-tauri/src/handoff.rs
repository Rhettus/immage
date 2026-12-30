// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A photo or folder opened from the desktop while Immage is running. On
//! Linux a double click starts a second Immage, which finds `app.lock` taken
//! (instance_lock.rs). It hands its path to the running one over `app.sock`
//! beside that lock and exits; the running one opens it as a dropped file and
//! comes to the front. macOS needs none of this: Finder sends the file to the
//! running app (`RunEvent::Opened` in main.rs).
//!
//! The running app answers `ok` only while it is not exiting, so a relaunch,
//! which starts the new Immage while the old one is still closing, is never
//! handed to an app on its way out: the new one waits for the lock instead.

pub const FILE: &str = "app.sock";

#[cfg(target_os = "linux")]
mod imp {
    use super::FILE;
    use std::io::{Read, Write};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    const WAIT: Duration = Duration::from_secs(3);
    // a path, not a file's contents
    const MAX: u64 = 64 * 1024;

    static LEAVING: AtomicBool = AtomicBool::new(false);

    /// Hands `path` (none: only show the window) to the Immage running on this
    /// data. True when it took it.
    pub fn send(runtime: &Path, path: Option<&str>) -> bool {
        let Ok(mut stream) = UnixStream::connect(runtime.join(FILE)) else { return false };
        let _ = stream.set_read_timeout(Some(WAIT));
        let _ = stream.set_write_timeout(Some(WAIT));
        let sent = stream.write_all(path.unwrap_or_default().as_bytes())
            .and_then(|()| stream.shutdown(std::net::Shutdown::Write));
        let mut reply = Vec::new();
        sent.is_ok() && stream.take(8).read_to_end(&mut reply).is_ok() && reply == b"ok"
    }

    /// Takes paths from later Immages until the app exits. Call while holding
    /// `app.lock`: any `app.sock` left is then a dead app's.
    pub fn listen(runtime: &Path, take: impl Fn(Option<PathBuf>) + Send + 'static) -> std::io::Result<()> {
        let socket = runtime.join(FILE);
        let _ = std::fs::remove_file(&socket);
        let listener = UnixListener::bind(&socket)?;
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
        std::thread::Builder::new().name("handoff".into()).spawn(move || {
            for stream in listener.incoming().flatten() {
                if LEAVING.load(Ordering::SeqCst) {
                    break;
                }
                let _ = stream.set_read_timeout(Some(WAIT));
                let _ = stream.set_write_timeout(Some(WAIT));
                let mut bytes = Vec::new();
                if (&stream).take(MAX).read_to_end(&mut bytes).is_err() {
                    continue;
                }
                // answered before the window is touched, so the sender exits promptly
                if LEAVING.load(Ordering::SeqCst) || (&stream).write_all(b"ok").is_err() {
                    continue;
                }
                take((!bytes.is_empty()).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&bytes))));
            }
        })?;
        Ok(())
    }

    /// The app is exiting: later Immages start on their own.
    pub fn stop(runtime: &Path) {
        if !LEAVING.swap(true, Ordering::SeqCst) {
            let _ = std::fs::remove_file(runtime.join(FILE));
        }
    }

    #[cfg(test)]
    pub fn reset() {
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
    use std::path::PathBuf;
    use std::sync::mpsc;
    use std::time::Duration;

    // one test: LEAVING is the process's, as it is the app's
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
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(d.join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        let odd = "/photos/a b/ü\u{1F426}.arw";
        assert!(send(&d, Some(odd)));
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), Some(PathBuf::from(odd)));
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
}
