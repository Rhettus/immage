// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Getting a cull's photos known to the engine before Apply or Undo needs
//! them. The engine learns a photo it has not seen this session by importing
//! it (about 120 ms alone, 300 ms when busy, one import thread), and writing
//! its rating costs 30 ms; so a cold Apply of 240 photos spent four fifths of
//! its time importing. When a plan is made or a session is opened, a
//! background thread imports the photos the session can change, one at a
//! time and only while the user is not browsing, so Apply and Undo are
//! left with the writes.
//!
//! The thread is cancelled (a generation counter) by a new run, by Apply,
//! Undo and deleting a session, which do their own imports, and ends with
//! the app. A photo the engine already has is skipped, and a network photo
//! waits for the quiet spell search analysis waits for.
use crate::cull_store::CullTarget;
use crate::AppState;
use serde_json::json;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// How long the user must have browsed nothing before the next import starts.
const QUIET: Duration = Duration::from_millis(1500);
/// The same quiet spell search analysis asks before it reads a network share.
const SHARE_QUIET: Duration = Duration::from_secs(120);

/// What the preparer asks of the engine, so its rules can be tested.
pub trait Engine {
    /// the engine already holds this photo
    fn known(&self, target: &CullTarget) -> bool;
    /// how long since the user last browsed, opened or rendered a photo
    fn quiet_for(&self) -> Duration;
    /// the photo is on a network drive, or one found slow
    fn remote(&self, target: &CullTarget) -> bool;
    /// imports one photo behind the user's own work; Err ends the pass only
    /// when `fatal` says the engine went
    fn import(&self, target: &CullTarget, background: bool) -> Result<(), String>;
    fn fatal(&self, error: &str) -> bool;
}

/// The photos of `targets` the engine does not hold yet.
pub fn missing<'a>(engine: &dyn Engine, targets: &'a [CullTarget]) -> Vec<&'a CullTarget> {
    targets.iter().filter(|t| !engine.known(t)).collect()
}

/// One background pass: imports what is missing while `alive()`, one photo at
/// a time and only in quiet. Returns how many it imported.
pub fn pass(engine: &dyn Engine, targets: &[CullTarget], alive: &dyn Fn() -> bool, wait: &dyn Fn(Duration)) -> usize {
    let mut imported = 0;
    for target in targets {
        if !alive() {
            break;
        }
        if engine.known(target) {
            continue;
        }
        let needs = if engine.remote(target) { SHARE_QUIET } else { QUIET };
        while engine.quiet_for() < needs {
            if !alive() {
                return imported;
            }
            wait(Duration::from_millis(250));
        }
        if !alive() {
            break;
        }
        match engine.import(target, true) {
            Ok(()) => imported += 1,
            Err(e) if engine.fatal(&e) => break,
            Err(_) => {}
        }
    }
    imported
}

static GENERATION: AtomicU64 = AtomicU64::new(0);
/// the session the running pass is for
static RUNNING: Mutex<Option<i64>> = Mutex::new(None);

/// Stops the running pass: a run, Apply, Undo or a deleted session takes over.
pub fn cancel() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    *RUNNING.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// Starts preparing a session's photos, unless that session already is.
pub fn start(app: &AppHandle, session_id: i64, targets: Vec<CullTarget>) {
    let engine = AppEngine { app: app.clone() };
    if missing(&engine, &targets).is_empty() {
        return;
    }
    {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if *running == Some(session_id) {
            return;
        }
        *running = Some(session_id);
    }
    let mine = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let spawned = std::thread::Builder::new().name("cull-prepare".into()).spawn(move || {
        let alive = || GENERATION.load(Ordering::SeqCst) == mine;
        pass(&engine, &targets, &alive, &std::thread::sleep);
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if alive() && *running == Some(session_id) {
            *running = None;
        }
    });
    if spawned.is_err() {
        *RUNNING.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// The real engine.
pub struct AppEngine {
    pub app: AppHandle,
}

impl Engine for AppEngine {
    fn known(&self, target: &CullTarget) -> bool {
        let tagged = &self.app.state::<AppState>().tagged;
        !tagged.imported_only(&[tagged.cached_photo(&target.path, target.version)]).is_empty()
    }

    fn quiet_for(&self) -> Duration {
        self.app.state::<AppState>().tagged.quiet_for()
    }

    fn remote(&self, target: &CullTarget) -> bool {
        let tagged = &self.app.state::<AppState>().tagged;
        crate::volumes::on_network(std::path::Path::new(&target.path)) || tagged.slow(&target.path)
    }

    fn import(&self, target: &CullTarget, background: bool) -> Result<(), String> {
        let tagged = &self.app.state::<AppState>().tagged;
        let imgid = tagged.cached_photo(&target.path, target.version);
        // `background` ranks the import behind any the user waits on (engine.rs, prepare)
        tagged.resolve(&json!({ "cmd": "meta", "imgid": imgid, "background": background }))
    }

    fn fatal(&self, error: &str) -> bool {
        self.app.state::<AppState>().tagged.restarted(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::HashSet;

    struct Fake {
        known: RefCell<HashSet<String>>,
        quiet: Cell<Duration>,
        remote: HashSet<String>,
        imported: RefCell<Vec<String>>,
        fail: Option<String>,
    }

    impl Fake {
        fn new(known: &[&str]) -> Self {
            Fake {
                known: RefCell::new(known.iter().map(|s| s.to_string()).collect()),
                quiet: Cell::new(Duration::from_secs(10)),
                remote: HashSet::new(),
                imported: RefCell::new(vec![]),
                fail: None,
            }
        }
    }

    impl Engine for Fake {
        fn known(&self, t: &CullTarget) -> bool {
            self.known.borrow().contains(&t.path)
        }
        fn quiet_for(&self) -> Duration {
            self.quiet.get()
        }
        fn remote(&self, t: &CullTarget) -> bool {
            self.remote.contains(&t.path)
        }
        fn import(&self, t: &CullTarget, background: bool) -> Result<(), String> {
            assert!(background, "the preparer always imports behind the user's work");
            if self.fail.as_deref() == Some(t.path.as_str()) {
                return Err("boom".into());
            }
            self.imported.borrow_mut().push(t.path.clone());
            self.known.borrow_mut().insert(t.path.clone());
            Ok(())
        }
        fn fatal(&self, e: &str) -> bool {
            e == "engine restarted"
        }
    }

    fn t(p: &str) -> CullTarget {
        CullTarget { path: p.into(), version: 0 }
    }

    #[test]
    fn imports_only_what_the_engine_lacks_in_order() {
        let e = Fake::new(&["b"]);
        let n = pass(&e, &[t("a"), t("b"), t("c")], &|| true, &|_| {});
        assert_eq!((n, e.imported.borrow().clone()), (2, vec!["a".to_string(), "c".to_string()]));
        assert!(missing(&e, &[t("a"), t("c")]).is_empty());
    }

    #[test]
    fn waits_for_a_quiet_spell_and_stops_when_cancelled() {
        let e = Fake::new(&[]);
        e.quiet.set(Duration::ZERO);
        let waits = Cell::new(0);
        // the user keeps browsing: nothing is imported, and cancelling ends the wait
        let n = pass(&e, &[t("a")], &|| waits.get() < 3, &|_| waits.set(waits.get() + 1));
        assert_eq!((n, waits.get()), (0, 3));
        assert!(e.imported.borrow().is_empty());
        // quiet comes back: it imports
        let waits = Cell::new(0);
        let n = pass(&e, &[t("a")], &|| true, &|_| {
            waits.set(waits.get() + 1);
            e.quiet.set(Duration::from_secs(5));
        });
        assert_eq!((n, waits.get()), (1, 1));
    }

    #[test]
    fn a_cancelled_pass_imports_nothing_more() {
        let e = Fake::new(&[]);
        let asked = Cell::new(0);
        // alive for the first photo's two checks, then cancelled
        let n = pass(&e, &[t("a"), t("b")], &|| { asked.set(asked.get() + 1); asked.get() <= 2 }, &|_| {});
        assert_eq!(n, 1);
    }

    #[test]
    fn a_network_photo_needs_a_longer_quiet_than_a_local_one() {
        let mut e = Fake::new(&[]);
        e.remote.insert("nas".into());
        e.quiet.set(Duration::from_secs(10));
        let waited = Cell::new(0);
        let n = pass(&e, &[t("local"), t("nas")], &|| waited.get() < 2, &|_| waited.set(waited.get() + 1));
        assert_eq!(e.imported.borrow().clone(), vec!["local".to_string()]);
        assert_eq!(n, 1);
    }

    #[test]
    fn one_failed_import_is_skipped_but_a_restart_ends_the_pass() {
        let mut e = Fake::new(&[]);
        e.fail = Some("a".into());
        assert_eq!(pass(&e, &[t("a"), t("b")], &|| true, &|_| {}), 1);
        struct Gone(Fake);
        impl Engine for Gone {
            fn known(&self, t: &CullTarget) -> bool { self.0.known(t) }
            fn quiet_for(&self) -> Duration { self.0.quiet_for() }
            fn remote(&self, t: &CullTarget) -> bool { self.0.remote(t) }
            fn import(&self, _: &CullTarget, _: bool) -> Result<(), String> { Err("engine restarted".into()) }
            fn fatal(&self, e: &str) -> bool { self.0.fatal(e) }
        }
        let gone = Gone(Fake::new(&[]));
        assert_eq!(pass(&gone, &[t("a"), t("b")], &|| true, &|_| {}), 0);
    }
}
