// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Quitting. Closing the main window, Quit in the menu and an exit request
//! are held while a shot is saved and the page saves the open photo, never for
//! ever: every wait has a limit, or is the user's to end.
//!
//! Running -> Asked -> Leaving, or back to Running when the user keeps Immage
//! open. A relaunch cannot be held; its callers save first. Nor can Dock >
//! Quit or a logout on macOS, which reach only RunEvent::Exit:
//! `Link::quit_within` saves there.
//!
//! LOCK ORDER: `Quit::state` is a leaf, held only to read or set it. The event
//! loop and the commands take it; the waits run on a blocking thread.

use crate::{camera, om_capture};
use serde::Deserialize;
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// What the page says of its part. Any of them tells that it heard.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum QuitStep {
    /// a batch changes photos, or the user is asked something: no limit
    Busy,
    /// a photo is opening ahead of the save
    Opening,
    /// the last save is on its way
    Saving,
    /// it failed, and the user is asked
    Failed,
    Done,
    /// the user's Quit anyway while a shot is saved: the edit still is
    SkipShot,
    /// the user's Quit anyway
    Anyway,
    /// the user's Keep Immage open
    Keep,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Phase {
    #[default]
    Running,
    Asked,
    Leaving,
}

#[derive(Default)]
struct Inner {
    phase: Phase,
    /// the page listens (`quit_ready`)
    page: bool,
    /// the user asked to quit again
    again: bool,
    step: Option<(QuitStep, Instant)>,
}

#[derive(Default)]
pub(crate) struct Quit {
    state: Mutex<Inner>,
    changed: Condvar,
}

struct Limits {
    shot: Duration,
    heard: Duration,
    opening: Duration,
    saving: Duration,
}

const LIMITS: Limits = Limits {
    // an OM camera's longest transfer gives up at 120 s by itself
    shot: Duration::from_secs(180),
    heard: Duration::from_secs(2),
    opening: Duration::from_secs(15),
    saving: Duration::from_secs(15),
};
/// The preview's shutdown, after the shot.
const PREVIEW_WAIT: Duration = Duration::from_secs(20);
/// The same with a shot the user gave up on.
const ABANDONED_WAIT: Duration = Duration::from_secs(3);
/// The engine's own save, at the very end.
pub(crate) const ENGINE_WAIT: Duration = Duration::from_secs(3);
const POLL: Duration = Duration::from_millis(50);

/// What the page is asked for, or told: the payload of "quit-asked".
#[derive(Clone, Copy, Debug, PartialEq)]
enum Ask {
    /// a shot is being saved: nothing to do but say so
    Camera,
    Save,
    /// whether it still is at what it said last: it says so again
    Still,
}

/// The app around the decision, replaced in the tests.
trait World {
    fn refuse_shots(&self);
    fn allow_shots(&self);
    fn shot_running(&self) -> bool;
    fn tell(&self, ask: Ask);
}

impl Quit {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn step(&self, step: QuitStep) {
        self.lock().step = Some((step, Instant::now()));
        self.changed.notify_all();
    }

    fn set_page(&self, on: bool) {
        self.lock().page = on;
        self.changed.notify_all();
    }

    pub(crate) fn leaving(&self) -> bool {
        self.lock().phase == Phase::Leaving
    }

    /// The next exit passes. Only now: until the camera is shut down, closing the
    /// window again must not end the app under it.
    fn leave(&self) {
        self.lock().phase = Phase::Leaving;
    }

    /// Whether this is the first to ask: it does the waiting.
    fn begin(&self) -> bool {
        let mut state = self.lock();
        let first = state.phase == Phase::Running;
        if first {
            state.phase = Phase::Asked;
            state.step = None;
        } else {
            state.again = true;
            self.changed.notify_all();
        }
        first
    }

    /// Waits for the shot and the page. True: quit. False: the user keeps
    /// Immage open, and it runs on as before. The second value: the user gave
    /// up on a shot.
    fn decide(&self, world: &dyn World, limits: &Limits) -> (bool, bool) {
        world.refuse_shots();
        let gave_up = self.wait_for_shot(world, limits.shot);
        let quit = self.wait_for_page(world, limits);
        if !quit {
            self.lock().phase = Phase::Running;
            world.allow_shots();
        }
        (quit, gave_up)
    }

    fn wait_for_shot(&self, world: &dyn World, limit: Duration) -> bool {
        if !world.shot_running() {
            return false;
        }
        world.tell(Ask::Camera);
        let until = Instant::now() + limit;
        let mut state = self.lock();
        while Instant::now() < until {
            if matches!(state.step, Some((QuitStep::SkipShot, _))) {
                return true;
            }
            state = self.changed.wait_timeout(state, POLL).unwrap_or_else(|e| e.into_inner()).0;
            // an atomic: no lock is taken under this one
            if !world.shot_running() {
                return false;
            }
        }
        true
    }

    fn wait_for_page(&self, world: &dyn World, limits: &Limits) -> bool {
        {
            let mut state = self.lock();
            state.step = None;
            state.again = false;
            if !state.page {
                return true;
            }
        }
        world.tell(Ask::Save);
        let mut asked = Instant::now();
        let mut state = self.lock();
        loop {
            // reloaded or gone: what it had sent is in the engine, which saves
            if !state.page {
                return true;
            }
            // a page that died says nothing more, and these two have no limit
            if std::mem::take(&mut state.again) && matches!(state.step, Some((QuitStep::Busy | QuitStep::Failed, _))) {
                state.step = None;
                asked = Instant::now();
                drop(state);
                world.tell(Ask::Still);
                state = self.lock();
                continue;
            }
            let until = match state.step {
                // a SkipShot can cross with the end of the shot
                None | Some((QuitStep::SkipShot, _)) => Some(asked + limits.heard),
                Some((QuitStep::Opening, at)) => Some(at + limits.opening),
                Some((QuitStep::Saving, at)) => Some(at + limits.saving),
                Some((QuitStep::Busy | QuitStep::Failed, _)) => None,
                Some((QuitStep::Done | QuitStep::Anyway, _)) => return true,
                Some((QuitStep::Keep, _)) => return false,
            };
            state = match until.map(|u| u.saturating_duration_since(Instant::now())) {
                Some(Duration::ZERO) => return true,
                Some(left) => self.changed.wait_timeout(state, left).unwrap_or_else(|e| e.into_inner()).0,
                None => self.changed.wait(state).unwrap_or_else(|e| e.into_inner()),
            };
        }
    }
}

impl World for AppHandle {
    fn refuse_shots(&self) {
        camera::refuse_captures(true);
    }

    fn allow_shots(&self) {
        camera::refuse_captures(false);
    }

    fn shot_running(&self) -> bool {
        camera::still_capture_active()
    }

    fn tell(&self, ask: Ask) {
        let _ = self.emit_to("main", "quit-asked", match ask {
            Ask::Camera => "camera",
            Ask::Save => "save",
            Ask::Still => "still",
        });
    }
}

fn camera_at_rest(limit: Duration) {
    // only now: `begin_shutdown` is final, and stops the preview a shot runs in
    om_capture::begin_shutdown();
    camera::stop_gphoto_preview();
    let until = Instant::now() + limit;
    while (om_capture::active() || camera::live_view_active()) && Instant::now() < until {
        std::thread::sleep(POLL);
    }
    om_capture::release_parked();
}

/// Quits once everything is saved. Returns at once, so the event loop may call it.
pub(crate) fn ask(app: &AppHandle) {
    if !app.state::<Quit>().begin() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (quit, gave_up) = app.state::<Quit>().decide(&app, &LIMITS);
        if quit {
            camera_at_rest(if gave_up { ABANDONED_WAIT } else { PREVIEW_WAIT });
            app.state::<Quit>().leave();
            app.exit(0);
        }
    });
}

/// The main window's page is being loaded, so none listens until it says so.
pub(crate) fn page_loading(app: &AppHandle) {
    app.state::<Quit>().set_page(false);
}

#[tauri::command]
#[specta::specta]
pub(crate) fn quit_app(app: AppHandle) {
    ask(&app);
}

/// The page listens for "quit-asked".
#[tauri::command]
#[specta::specta]
pub(crate) fn quit_ready(quit: State<'_, Quit>) {
    quit.set_page(true);
}

#[tauri::command]
#[specta::specta]
pub(crate) fn quit_step(quit: State<'_, Quit>, step: QuitStep) {
    quit.step(step);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::Arc;

    const fn ms(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }
    // short, and far enough apart to tell one from another on a busy machine
    const SHORT: Limits = Limits { shot: ms(900), heard: ms(300), opening: ms(600), saving: ms(600) };

    type Answer = Box<dyn Fn(&Arc<Quit>) + Send + Sync>;

    /// A page that answers `Ask::Save` with `answer`, and a camera whose shot ends after `shot`.
    struct Fake {
        quit: Arc<Quit>,
        shot_ends: Option<Instant>,
        refusing: AtomicBool,
        cameras: AtomicU64,
        saves: AtomicU64,
        camera: Answer,
        save: Answer,
        still: Answer,
    }

    impl World for Fake {
        fn refuse_shots(&self) {
            self.refusing.store(true, Ordering::SeqCst);
        }
        fn allow_shots(&self) {
            self.refusing.store(false, Ordering::SeqCst);
        }
        fn shot_running(&self) -> bool {
            self.shot_ends.is_some_and(|end| Instant::now() < end)
        }
        fn tell(&self, ask: Ask) {
            assert!(self.refusing.load(Ordering::SeqCst), "no new shot once quitting began");
            let (count, answer) = match ask {
                Ask::Camera => (&self.cameras, &self.camera),
                Ask::Save => (&self.saves, &self.save),
                Ask::Still => return (self.still)(&self.quit),
            };
            count.fetch_add(1, Ordering::SeqCst);
            answer(&self.quit);
        }
    }

    fn fake(shot: Option<Duration>, camera: Answer, save: Answer) -> Fake {
        let quit = Arc::new(Quit::default());
        quit.set_page(true);
        Fake { quit, shot_ends: shot.map(|s| Instant::now() + s), refusing: AtomicBool::new(false), cameras: AtomicU64::new(0),
               saves: AtomicU64::new(0), camera, save, still: says(&[]) }
    }

    /// `steps` said one after another, each after its wait.
    fn says(steps: &'static [(u64, QuitStep)]) -> Answer {
        Box::new(move |quit| {
            let quit = quit.clone();
            std::thread::spawn(move || {
                for (wait, step) in steps {
                    std::thread::sleep(ms(*wait));
                    quit.step(*step);
                }
            });
        })
    }

    fn run(world: &Fake) -> ((bool, bool), Duration) {
        assert!(world.quit.begin());
        let started = Instant::now();
        let outcome = world.quit.decide(world, &SHORT);
        // not yet: the camera is shut down first
        assert!(!world.quit.leaving());
        (outcome, started.elapsed())
    }

    #[test]
    fn quits_as_soon_as_the_page_has_saved() {
        let world = fake(None, says(&[]), says(&[(0, QuitStep::Saving), (50, QuitStep::Done)]));
        let (outcome, took) = run(&world);
        assert_eq!(outcome, (true, false));
        assert!(took < SHORT.heard, "{took:?}");
        assert_eq!(world.cameras.load(Ordering::SeqCst), 0, "no camera is mentioned");
        assert!(!world.quit.begin(), "a second request changes nothing");
        world.quit.leave();
        assert!(world.quit.leaving() && !world.quit.begin());
    }

    #[test]
    fn every_wait_on_the_page_ends() {
        for (name, steps, at_least) in [
            ("a stuck page", &[][..], SHORT.heard),
            ("a drive that does not answer", &[(0, QuitStep::Opening)][..], SHORT.opening),
            ("a save that hangs", &[(0, QuitStep::Saving)][..], SHORT.saving),
            ("a save sent after an open", &[(0, QuitStep::Opening), (450, QuitStep::Saving)][..], ms(450) + SHORT.saving),
        ] {
            let world = fake(None, says(&[]), says(steps));
            let (outcome, took) = run(&world);
            assert_eq!(outcome, (true, false), "{name}");
            assert!(took >= at_least && took < at_least + ms(2000), "{name}: {took:?}");
        }
    }

    #[test]
    fn a_batch_and_a_question_have_no_limit() {
        for step in [&[(0, QuitStep::Busy), (1500, QuitStep::Done)][..], &[(0, QuitStep::Failed), (1500, QuitStep::Anyway)][..]] {
            let (outcome, took) = run(&fake(None, says(&[]), says(step)));
            assert_eq!(outcome, (true, false));
            assert!(took >= ms(1500), "{took:?}");
        }
    }

    #[test]
    fn asking_again_finds_out_whether_the_page_lives() {
        for (still, quits_by_itself) in [(says(&[]), true), (says(&[(0, QuitStep::Failed), (1500, QuitStep::Keep)]), false)] {
            let mut world = fake(None, says(&[]), says(&[(0, QuitStep::Failed)]));
            world.still = still;
            let quit = world.quit.clone();
            let user = std::thread::spawn(move || {
                std::thread::sleep(ms(500));
                assert!(!quit.begin());
            });
            let (outcome, took) = run(&world);
            assert_eq!(outcome, (quits_by_itself, false));
            assert!(took >= if quits_by_itself { ms(500) + SHORT.heard } else { ms(1900) }, "{took:?}");
            user.join().unwrap();
        }
    }

    #[test]
    fn giving_up_a_shot_that_just_ended_is_no_answer_to_the_save() {
        let world = fake(None, says(&[]), says(&[(0, QuitStep::SkipShot), (100, QuitStep::Saving), (100, QuitStep::Failed), (100, QuitStep::Keep)]));
        assert_eq!(run(&world).0, (false, false));
    }

    #[test]
    fn keeping_it_open_puts_everything_back() {
        let world = fake(None, says(&[]), says(&[(0, QuitStep::Failed), (50, QuitStep::Keep)]));
        assert_eq!(run(&world).0, (false, false));
        assert!(!world.refusing.load(Ordering::SeqCst), "the camera shoots again");
        // and the next one starts afresh, not with the last answer
        assert!(world.quit.begin());
        assert!(world.quit.lock().step.is_none());
    }

    #[test]
    fn the_page_saves_after_the_shot() {
        let world = fake(Some(ms(400)), says(&[]), says(&[(0, QuitStep::Done)]));
        let (outcome, took) = run(&world);
        assert_eq!(outcome, (true, false));
        assert!(took >= ms(350), "{took:?}");
        assert_eq!((world.cameras.load(Ordering::SeqCst), world.saves.load(Ordering::SeqCst)), (1, 1));
    }

    #[test]
    fn a_shot_given_up_still_leaves_the_edit_saved() {
        // by the user, and by the limit
        for (camera, least) in [(says(&[(50, QuitStep::SkipShot)]), ms(50)), (says(&[]), SHORT.shot)] {
            let world = fake(Some(Duration::from_secs(60)), camera, says(&[(20, QuitStep::Done)]));
            let (outcome, took) = run(&world);
            assert_eq!(outcome, (true, true));
            assert!(took >= least && took < least + ms(2000), "{took:?}");
            assert_eq!(world.saves.load(Ordering::SeqCst), 1);
        }
    }

    #[test]
    fn no_page_or_one_reloaded_holds_nothing_back() {
        let world = fake(None, says(&[]), says(&[]));
        world.quit.set_page(false);
        let (outcome, took) = run(&world);
        assert_eq!(outcome, (true, false));
        assert!(took < SHORT.heard, "{took:?}");
        assert_eq!(world.saves.load(Ordering::SeqCst), 0);
        // while the user is asked, where there is no limit
        let world = fake(None, says(&[]), Box::new(|quit| {
            quit.step(QuitStep::Failed);
            quit.set_page(false);
        }));
        assert_eq!(run(&world).0, (true, false));
    }
}
