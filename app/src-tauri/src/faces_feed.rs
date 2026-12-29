// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! What the People scan does next: the photos a pass found (`todo`) and the few handed to the analysis queue. A pass
//! (faces_service.rs `scan`) fills the list, and every photo that finishes lets the next one start, so the scan does not
//! wait for its next pass.
//!
//! Locks: both mutexes here are leaves. Nothing else is locked, read or submitted while one is held. `Slot::drop` can run
//! inside `AnalysisQueue::cancel`, which holds the queue's own locks, so it must never submit.
use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Condvar, Mutex, MutexGuard},
    time::Duration,
};

/// Photos handed to the analysis queue and not finished.
pub const AHEAD: usize = 2;
/// Photos a pass may list. More wait for the next pass, which starts when `LOW` are left.
const TODO_MAX: usize = 1024;
const LOW: usize = 128;

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub path: String,
    pub fingerprint: String,
    /// The face data's epoch when the pass began (`FaceStore::epoch`): deleted or replaced since, the photo is dropped.
    pub epoch: u64,
}

#[derive(Debug, PartialEq)]
pub enum Enlisted {
    /// In the list now, or it was already there or being scanned.
    Yes,
    /// The list is full, or was emptied since the pass began: the pass ends here.
    Stop,
}

#[derive(Default)]
struct State {
    todo: VecDeque<Item>,
    /// The paths in `todo` and those being scanned.
    held: HashSet<String>,
    in_flight: usize,
    generation: u64,
    /// The last pass left photos behind because the list was full.
    more: bool,
    /// A photo was stored since the last pass began.
    stored: bool,
}

#[derive(Default)]
pub struct Feed {
    state: Mutex<State>,
    rung: Mutex<bool>,
    bell: Condvar,
}

impl Feed {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// A pass begins; its `enlist` calls carry the number returned, and are refused once the list was emptied.
    pub fn begin_pass(&self) -> u64 {
        let mut s = self.state();
        s.more = false;
        s.stored = false;
        s.generation
    }
    pub fn enlist(&self, generation: u64, item: Item) -> Enlisted {
        let mut s = self.state();
        if s.generation != generation {
            return Enlisted::Stop;
        }
        if s.held.contains(&item.path) {
            return Enlisted::Yes;
        }
        if s.todo.len() >= TODO_MAX {
            s.more = true;
            return Enlisted::Stop;
        }
        s.held.insert(item.path.clone());
        s.todo.push_back(item);
        Enlisted::Yes
    }
    /// The next photo, with the slot it takes up until the slot is dropped.
    pub fn next(self: &Arc<Self>) -> Option<(Item, Slot)> {
        let mut s = self.state();
        if s.in_flight >= AHEAD {
            return None;
        }
        let item = s.todo.pop_front()?;
        s.in_flight += 1;
        let slot = Slot { feed: self.clone(), path: item.path.clone() };
        Some((item, slot))
    }
    /// Puts back a photo the analysis queue did not take. Its slot is gone by now.
    pub fn put_back(&self, generation: u64, item: Item) {
        let mut s = self.state();
        if s.generation == generation && s.held.insert(item.path.clone()) {
            s.todo.push_front(item);
        }
    }
    pub fn generation(&self) -> u64 {
        self.state().generation
    }
    /// Forgets the photos not started yet, and refuses what a pass under way still finds.
    pub fn clear(&self) {
        let mut s = self.state();
        s.generation += 1;
        s.more = false;
        for item in std::mem::take(&mut s.todo) {
            s.held.remove(&item.path);
        }
    }
    pub fn stored(&self) {
        self.state().stored = true;
    }
    pub fn waiting(&self) -> bool {
        !self.state().todo.is_empty()
    }
    pub fn in_flight(&self) -> usize {
        self.state().in_flight
    }
    /// Nothing listed, being scanned or left behind by the last pass.
    pub fn idle(&self) -> bool {
        let s = self.state();
        s.todo.is_empty() && s.in_flight == 0 && !s.more
    }
    /// Whether to look for more photos now rather than at the next regular pass. Only after a photo was stored: a list
    /// of photos that never are (changed files, a share that waits) would otherwise be found again without end.
    pub fn wants_pass(&self) -> bool {
        let s = self.state();
        s.more && s.stored && s.todo.len() < LOW
    }
    /// Wakes the service's loop (`wait`).
    pub fn ring(&self) {
        *self.rung.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.bell.notify_all();
    }
    /// Waits for `ring`, at most `max`; true when it rang.
    pub fn wait(&self, max: Duration) -> bool {
        let rung = self.rung.lock().unwrap_or_else(|e| e.into_inner());
        let (mut rung, _) = self.bell.wait_timeout_while(rung, max, |r| !*r).unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *rung)
    }
}

/// One photo being scanned. It ends when this is dropped: the photo is done, its job panicked, or the queue dropped the job.
pub struct Slot {
    feed: Arc<Feed>,
    path: String,
}
impl Drop for Slot {
    fn drop(&mut self) {
        let mut s = self.feed.state();
        s.in_flight -= 1;
        s.held.remove(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis_queue::AnalysisQueue;

    fn item(n: usize) -> Item {
        Item { path: format!("/p/{n}"), fingerprint: "fp".into(), epoch: 0 }
    }

    #[test]
    fn a_finished_photo_makes_room_and_one_being_scanned_does_not_end_a_pass() {
        let feed = Arc::new(Feed::default());
        let g = feed.begin_pass();
        for n in 0..4 {
            assert_eq!(feed.enlist(g, item(n)), Enlisted::Yes);
        }
        let (a, slot_a) = feed.next().unwrap();
        let (_b, _slot_b) = feed.next().unwrap();
        assert!(feed.next().is_none(), "never more than AHEAD at once");
        drop(slot_a);
        assert_eq!(feed.next().unwrap().0, item(2), "the next one starts without a pass");
        // a later pass meets a photo being scanned first, and goes on
        assert_eq!(feed.enlist(g, item(1)), Enlisted::Yes);
        assert_eq!(feed.enlist(g, item(9)), Enlisted::Yes);
        assert_eq!(feed.state().todo.iter().map(|i| i.path.as_str()).collect::<Vec<_>>(), ["/p/3", "/p/9"]);
        assert_eq!(feed.enlist(g, a), Enlisted::Yes, "one that is done may be listed again (its file changed)");
    }

    #[test]
    fn a_full_list_asks_for_another_pass_only_when_photos_are_being_stored() {
        let feed = Arc::new(Feed::default());
        let g = feed.begin_pass();
        for n in 0..TODO_MAX {
            assert_eq!(feed.enlist(g, item(n)), Enlisted::Yes);
        }
        assert_eq!(feed.enlist(g, item(TODO_MAX)), Enlisted::Stop);
        while feed.state().todo.len() >= LOW {
            drop(feed.next().unwrap());
        }
        assert!(!feed.wants_pass(), "nothing was stored: no hot loop");
        feed.stored();
        assert!(feed.wants_pass());
        feed.begin_pass();
        assert!(!feed.wants_pass(), "the pass that begins answers the request");
        // a pass that saw everything asks for none
        feed.stored();
        assert!(!feed.wants_pass());
    }

    #[test]
    fn an_emptied_list_refuses_the_pass_that_was_under_way() {
        let feed = Arc::new(Feed::default());
        let g = feed.begin_pass();
        feed.enlist(g, item(1));
        feed.enlist(g, item(2));
        let (first, slot) = feed.next().unwrap();
        feed.clear();
        assert!(!feed.waiting() && !feed.idle(), "the photo being scanned finishes");
        assert_eq!(feed.enlist(g, item(3)), Enlisted::Stop);
        drop(slot);
        feed.put_back(g, first);
        assert!(feed.idle(), "nothing comes back into an emptied list");
        assert_eq!(feed.enlist(feed.begin_pass(), item(2)), Enlisted::Yes);
    }

    #[test]
    fn a_job_the_queue_drops_frees_its_slot() {
        let feed = Arc::new(Feed::default());
        let g = feed.begin_pass();
        feed.enlist(g, item(1));
        feed.enlist(g, item(2));
        let queue = AnalysisQueue::new(1, 8);
        queue.pause(true);
        while let Some((i, slot)) = feed.next() {
            assert!(queue.submit(i.path, move |_| drop(slot)));
        }
        assert_eq!(feed.in_flight(), 2);
        queue.cancel();
        assert!(feed.idle(), "clearing the search cache used to stop the scan for good");
    }

    #[test]
    fn a_ring_ends_the_wait_and_is_not_lost() {
        let feed = Feed::default();
        assert!(!feed.wait(Duration::from_millis(1)));
        feed.ring();
        assert!(feed.wait(Duration::from_secs(30)));
        assert!(!feed.wait(Duration::from_millis(1)));
    }
}
