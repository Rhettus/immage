// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! `instance.lock` in the runtime folder: who is using the app's data. The app
//! holds it shared from start to exit, as it keeps the settings in memory and
//! writes them back whole; a backup from the command line holds it shared
//! while it reads; a restore from the command line holds it alone. It is an
//! OS file lock, so it goes with the process, however that ends. The file
//! stays: removing it would let two processes lock two different files.
//!
//! `app.lock` beside it is the window app's alone, so a second one started on the
//! same data stops with a message instead of an engine that cannot open it.
//!
//! Lock order: `app.lock`, tried by the app only, before the others.
//! `command-line/save-edits.lock` (a `process --save-edits` run or
//! the MCP server's save, tried and never waited for) before this one; this
//! one before the engine's, then a store's.

use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const FILE: &str = "instance.lock";
const APP_FILE: &str = "app.lock";
// a restore is seconds at most
pub const APP_WAIT: Duration = Duration::from_secs(5);
// the engine outlives the app by a moment (engine.rs, QUIT_WAIT)
const ENGINE_WAIT: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(100);

/// Held until dropped.
#[derive(Debug)]
pub struct InstanceLock(#[allow(dead_code)] Option<File>);

#[derive(Debug, PartialEq)]
pub enum LockError {
    /// Another process holds it in a way that excludes this one.
    Busy,
    /// The file cannot be made or locked, as on some network file systems.
    Unavailable(String),
}

fn take(runtime: &Path, alone: bool) -> Result<InstanceLock, LockError> {
    take_file(runtime, FILE, alone)
}

fn take_file(runtime: &Path, name: &str, alone: bool) -> Result<InstanceLock, LockError> {
    let path = runtime.join(name);
    let unavailable = |e: std::io::Error| LockError::Unavailable(format!("{}: {e}", path.display()));
    std::fs::create_dir_all(runtime).map_err(unavailable)?;
    let file = File::options().create(true).truncate(false).read(true).write(true).open(&path).map_err(unavailable)?;
    match if alone { file.try_lock() } else { file.try_lock_shared() } {
        Ok(()) => Ok(InstanceLock(Some(file))),
        Err(TryLockError::WouldBlock) => Err(LockError::Busy),
        Err(TryLockError::Error(e)) => Err(unavailable(e)),
    }
}

pub fn shared(runtime: &Path) -> Result<InstanceLock, LockError> {
    take(runtime, false)
}

/// The data folder to this process alone, engine included: an Immage from
/// before this lock, or an engine still exiting, shows in the pid darktable
/// keeps in `data.db.lock`. Waits out another command's hold, then gives up.
pub fn exclusive(runtime: &Path) -> Result<InstanceLock, LockError> {
    exclusive_within(runtime, ENGINE_WAIT)
}

/// Whether something else holds the data folder now: the app, or for a moment
/// another command. Nothing stays locked.
pub fn in_use(runtime: &Path) -> bool {
    matches!(take(runtime, true), Err(LockError::Busy)) || engine_pid(runtime).is_some()
}

fn exclusive_within(runtime: &Path, wait: Duration) -> Result<InstanceLock, LockError> {
    let deadline = Instant::now() + wait;
    // a command holds it shared for a moment, as in_use does alone
    let lock = loop {
        match take(runtime, true) {
            Err(LockError::Busy) if Instant::now() < deadline => std::thread::sleep(POLL),
            taken => break taken?,
        }
    };
    while engine_pid(runtime).is_some() {
        if Instant::now() >= deadline {
            return Err(LockError::Busy);
        }
        std::thread::sleep(POLL);
    }
    Ok(lock)
}

// the live engine named in data.db.lock. a killed one leaves the file behind,
// and its pid may since have gone to another program, so the name must fit
// too, as in darktable's own check (database.c, pid_is_alive)
fn engine_pid(runtime: &Path) -> Option<u32> {
    let (pid, name) = lock_owner(runtime)?;
    is_engine(&name).then_some(pid)
}

// Linux cuts a process name to 15 characters
fn is_engine(name: &str) -> bool {
    name.to_ascii_lowercase().starts_with("darktable")
}

fn lock_owner(runtime: &Path) -> Option<(u32, String)> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let text = std::fs::read(runtime.join("config").join("data.db.lock")).ok()?;
    let pid: u32 = String::from_utf8_lossy(&text).trim_matches(|c: char| c == '\0' || c.is_whitespace()).parse().ok()?;
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&[Pid::from_u32(pid)]), true, ProcessRefreshKind::nothing());
    system.process(Pid::from_u32(pid)).map(|p| (pid, p.name().to_string_lossy().into_owned()))
}

/// The app's hold, taken before it reads its data, and that of a command that
/// reads it. It waits out a restore, then gives up. Where locks do not work
/// there is none.
pub fn for_app(runtime: &Path) -> Result<InstanceLock, ()> {
    for_app_within(runtime, APP_WAIT)
}

fn for_app_within(runtime: &Path, wait: Duration) -> Result<InstanceLock, ()> {
    let deadline = Instant::now() + wait;
    loop {
        match shared(runtime) {
            Ok(lock) => return Ok(lock),
            Err(LockError::Unavailable(e)) => {
                eprintln!("instance lock: {e}");
                return Ok(InstanceLock(None));
            }
            Err(LockError::Busy) if Instant::now() >= deadline => return Err(()),
            Err(LockError::Busy) => std::thread::sleep(POLL),
        }
    }
}

/// The app's hold on being the only window app on this data, until it ends.
pub struct OnlyApp(#[allow(dead_code)] InstanceLock, PathBuf);

impl OnlyApp {
    /// The data folder held, none where locks do not work.
    pub fn dir(&self) -> Option<&Path> {
        self.0 .0.is_some().then_some(self.1.as_path())
    }
}

/// Err when another Immage has it. It waits for one that is just closing, as after a
/// relaunch. Where locks do not work, the app starts as it did before this one.
#[cfg(test)]
pub fn only_app(runtime: &Path) -> Result<OnlyApp, ()> {
    only_app_within(runtime, APP_WAIT)
}

/// `only_app` without the wait: Err at once when another Immage has it.
pub fn try_only_app(runtime: &Path) -> Result<OnlyApp, ()> {
    only_app_within(runtime, Duration::ZERO)
}

fn only_app_within(runtime: &Path, wait: Duration) -> Result<OnlyApp, ()> {
    let deadline = Instant::now() + wait;
    loop {
        match take_file(runtime, APP_FILE, true) {
            Ok(lock) => return Ok(OnlyApp(lock, runtime.to_path_buf())),
            Err(LockError::Unavailable(e)) => {
                eprintln!("app lock: {e}");
                return Ok(OnlyApp(InstanceLock(None), runtime.to_path_buf()));
            }
            Err(LockError::Busy) if Instant::now() >= deadline => return Err(()),
            Err(LockError::Busy) => std::thread::sleep(POLL),
        }
    }
}

/// What a second Immage says, in the language `busy_message` would use.
pub fn already_open_message(language: Option<String>) -> &'static str {
    match language_code(language).as_str() {
        "de" => "Immage ist bereits geöffnet oder wird gerade beendet. Verwenden Sie das geöffnete Fenster, oder versuchen Sie es gleich noch einmal.",
        "es" => "Immage ya está abierto o se está cerrando. Use la ventana abierta o inténtelo de nuevo en un momento.",
        "fr" => "Immage est déjà ouvert ou en cours de fermeture. Utilisez la fenêtre ouverte ou réessayez dans un instant.",
        "it" => "Immage è già aperto o si sta chiudendo. Usa la finestra aperta o riprova tra un momento.",
        "ja" => "Immage はすでに開いているか、終了処理中です。開いているウィンドウを使うか、少し待ってからもう一度お試しください。",
        "pt" => "O Immage já está aberto ou está sendo fechado. Use a janela aberta ou tente novamente em instantes.",
        _ => "Immage is already open, or is still closing. Use the open window, or try again in a moment.",
    }
}

fn language_code(language: Option<String>) -> String {
    let language = language.or_else(|| std::env::var("LANG").ok()).unwrap_or_default();
    language.get(..2).unwrap_or_default().to_string()
}

/// What the app says when it cannot start during a restore. The page, and its
/// catalogs, are not there yet; `language` is Preferences' choice, none for
/// the system's.
pub fn busy_message(language: Option<String>) -> &'static str {
    match language_code(language).as_str() {
        "de" => "Eine Sicherung wird gerade wiederhergestellt. Öffnen Sie Immage, wenn der Vorgang abgeschlossen ist.",
        "es" => "Se está restaurando una copia de seguridad. Abra Immage cuando termine.",
        "fr" => "Une sauvegarde est en cours de restauration. Ouvrez Immage une fois l’opération terminée.",
        "it" => "È in corso il ripristino di un backup. Apri Immage al termine.",
        "ja" => "バックアップを復元しています。完了してから Immage を開いてください。",
        "pt" => "Um backup está sendo restaurado. Abra o Immage quando terminar.",
        _ => "A backup is being restored. Open Immage when it has finished.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("immage-instance-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("config")).unwrap();
        d
    }

    #[test]
    fn app_and_backup_share_and_restore_is_alone() {
        let d = dir("share");
        let app = for_app(&d).unwrap();
        let backup = shared(&d).unwrap();
        assert_eq!(exclusive_within(&d, POLL).unwrap_err(), LockError::Busy);
        drop(app);
        assert_eq!(exclusive_within(&d, POLL).unwrap_err(), LockError::Busy);
        drop(backup);
        let restore = exclusive(&d).unwrap();
        assert_eq!(shared(&d).unwrap_err(), LockError::Busy);
        assert!(for_app_within(&d, Duration::from_millis(150)).is_err());
        drop(restore);
        assert!(shared(&d).is_ok());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_second_app_is_refused_until_the_first_ends() {
        let d = dir("second");
        let first = only_app(&d).unwrap();
        let data = for_app(&d).unwrap();
        assert!(only_app_within(&d, POLL).is_err());
        assert!(try_only_app(&d).is_err());
        assert_eq!(first.dir(), Some(d.as_path()));
        // a command beside the app is not a second app
        assert!(shared(&d).is_ok());
        // a relaunch: the first is still closing when the second starts
        let ends = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop((data, first));
        });
        assert!(only_app(&d).is_ok());
        ends.join().unwrap();
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn app_waits_out_a_restore() {
        let d = dir("wait");
        let restore = exclusive(&d).unwrap();
        let ends = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(restore);
        });
        assert!(for_app(&d).is_ok());
        ends.join().unwrap();
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn restore_waits_out_a_commands_hold() {
        let d = dir("brief");
        let held = shared(&d).unwrap();
        let ends = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(held);
        });
        assert!(exclusive(&d).is_ok());
        ends.join().unwrap();
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn only_a_live_engine_blocks_a_restore() {
        let d = dir("engine");
        let lock = d.join("config/data.db.lock");
        for name in ["darktable-engine", "darktable-engin", "darktable-engine.exe"] {
            assert!(is_engine(name));
        }
        // this test is alive, and not an engine: a reused pid
        std::fs::write(&lock, format!("{}\0", std::process::id())).unwrap();
        assert_eq!(lock_owner(&d).unwrap().0, std::process::id());
        for stale in [format!("{}\0", std::process::id()), "4294967294\0".into(), String::new(), "not a pid".into()] {
            std::fs::write(&lock, &stale).unwrap();
            assert!(exclusive_within(&d, Duration::ZERO).is_ok(), "{stale:?}");
        }
        std::fs::remove_dir_all(d).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_running_engine_is_waited_for() {
        let d = dir("running");
        let engine = d.join("darktable-engine");
        std::fs::copy("/bin/sleep", &engine).unwrap();
        let mut child = std::process::Command::new(&engine).arg("30").spawn().unwrap();
        std::fs::write(d.join("config/data.db.lock"), format!("{}\0", child.id())).unwrap();
        // spawn can return a moment before the kernel gives the child its own name
        let named = Instant::now() + Duration::from_secs(5);
        while engine_pid(&d).is_none() {
            assert!(Instant::now() < named, "the child is called {:?}", lock_owner(&d));
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(exclusive_within(&d, Duration::from_millis(150)).unwrap_err(), LockError::Busy);
        // the failed try let go of the lock
        assert!(shared(&d).is_ok());
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(exclusive_within(&d, Duration::ZERO).is_ok());
        std::fs::remove_dir_all(d).unwrap();
    }
}
