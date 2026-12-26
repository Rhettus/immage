// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Auto Cull's per-photo analysis on the shared analysis queue (analysis_queue.rs), the one
//! Smart search's background analysis uses, so a cull and Smart search share its workers and
//! its pause, and both give way to the user. The design is in docs/dev/auto-cull-analysis.md.
//!
//! `run` is the whole of it and knows nothing of photos: it submits one job per index with
//! `submit` (background priority), never more than `WINDOW` at once, and hands back each
//! job's outcome in index order. The caller's `work` does the photo.
use crate::analysis_queue::{AnalysisQueue, Job};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// The most jobs a run has queued or running at once. Only a running job holds a decoded
/// preview, so the memory bound is the queue's worker count, not this. The window keeps the
/// run from filling the queue's capacity (256, shared with Smart search) and keeps a run's
/// jobs close to the front when Smart search has a backlog: each finished job puts the
/// next one at the back of the line, behind at most one scan's rows.
pub const WINDOW: usize = 16;

/// How the driver waits; tests shorten it.
#[derive(Clone, Copy)]
pub struct Timing {
    /// how often it looks at the cancel flag and the queue's pause while no job finishes
    pub poll: Duration,
    /// how long a run with nothing in flight may be refused by a full or stopped queue
    pub refused: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self { poll: Duration::from_millis(200), refused: Duration::from_secs(30) }
    }
}

/// What `run` tells its caller while it works.
#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    /// photo `index` finished (`ok` false: it failed, and is listed); `done` of `total` are finished
    Done { index: usize, done: usize, total: usize, ok: bool },
    /// no job finished for a poll and the queue is paused (Smart search's pause), so the run waits for it
    Waiting { done: usize, total: usize },
}

#[derive(Debug, PartialEq, Eq)]
pub enum Ended {
    /// the caller's cancel flag was set
    Cancelled,
    /// the queue was cancelled under the run (the search cache was cleared)
    Reset,
    /// the queue refused every submission for `Timing::refused` (it is stopping, or full of other work)
    Unavailable,
}

enum Message<T> {
    Done(usize, Result<T, String>),
    /// the queue's epoch changed before the job could publish
    Interrupted,
    /// the job panicked or was dropped without a result
    Lost(usize),
}

/// A job that ends without reporting still tells the driver, which would otherwise wait for it
/// for good: one the queue dropped before it ran (its `cancel`) as interrupted, one that
/// panicked as lost.
struct Report<T> {
    tx: mpsc::Sender<Message<T>>,
    index: usize,
    started: bool,
    sent: bool,
    /// the queue did not take the job, so nobody waits for it
    refused: Arc<AtomicBool>,
}

impl<T> Drop for Report<T> {
    fn drop(&mut self) {
        if !self.sent && !self.refused.load(Ordering::SeqCst) {
            let _ = self.tx.send(if self.started { Message::Lost(self.index) } else { Message::Interrupted });
        }
    }
}

static RUNS: AtomicU64 = AtomicU64::new(0);

/// what a run does for each job
pub type Work<T> = Arc<dyn Fn(usize, &Job) -> Result<T, String> + Send + Sync>;

/// Runs `work(index, job)` for every index below `count` on `queue` and returns the outcomes
/// in index order. Photos finish in any order; the order of the result does not depend on it.
/// `work` should look at `job.cancelled()` and `cancel` before each long step and return an
/// error when set; a job that has not started when the run ends does nothing when it does.
pub fn run<T: Send + 'static>(
    queue: &AnalysisQueue,
    count: usize,
    cancel: &AtomicBool,
    timing: Timing,
    work: Work<T>,
    report: &mut dyn FnMut(Event),
) -> Result<Vec<Result<T, String>>, Ended> {
    let run_id = RUNS.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<Message<T>>();
    let mut outcomes: Vec<Option<Result<T, String>>> = (0..count).map(|_| None).collect();
    let (mut next, mut in_flight, mut done) = (0usize, 0usize, 0usize);
    let mut refused_since: Option<Instant> = None;
    let mut reset = false;
    while done < count {
        if cancel.load(Ordering::SeqCst) {
            return Err(Ended::Cancelled);
        }
        while next < count && in_flight < WINDOW {
            let (work, index) = (work.clone(), next);
            let refused = Arc::new(AtomicBool::new(false));
            let report = Report { tx: tx.clone(), index, started: false, sent: false, refused: refused.clone() };
            let accepted = queue.submit_or_return(format!("cull:{run_id}:{index}"), move |job| {
                let mut report = report;
                report.started = true;
                let outcome = work(index, &job);
                // the result is published only into the epoch it was made in
                let sent = job.commit(|| report.tx.send(Message::Done(index, outcome)));
                match sent {
                    Some(_) => {}
                    None => {
                        let _ = report.tx.send(Message::Interrupted);
                    }
                }
                report.sent = true;
            });
            if let Err(job) = accepted {
                refused.store(true, Ordering::SeqCst);
                drop(job);
                break;
            }
            next += 1;
            in_flight += 1;
            refused_since = None;
        }
        match rx.recv_timeout(timing.poll) {
            Ok(Message::Done(index, outcome)) => {
                in_flight -= 1;
                done += 1;
                report(Event::Done { index, done, total: count, ok: outcome.is_ok() });
                outcomes[index] = Some(outcome);
            }
            Ok(Message::Lost(index)) => {
                in_flight -= 1;
                done += 1;
                let outcome = Err("the analysis stopped unexpectedly".to_string());
                report(Event::Done { index, done, total: count, ok: false });
                outcomes[index] = Some(outcome);
            }
            Ok(Message::Interrupted) => {
                in_flight -= 1;
                done += 1;
                reset = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) | Err(mpsc::RecvTimeoutError::Disconnected) => {
                if next < count && in_flight == 0 {
                    let since = *refused_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= timing.refused {
                        return Err(Ended::Unavailable);
                    }
                } else if queue.status().paused {
                    report(Event::Waiting { done, total: count });
                }
            }
        }
        if reset {
            return Err(if cancel.load(Ordering::SeqCst) { Ended::Cancelled } else { Ended::Reset });
        }
    }
    Ok(outcomes.into_iter().map(|o| o.expect("every photo finished")).collect())
}

/// Waits while the user is at work (`quiet_for` under `grace`), at most `max` in all, and not
/// once `stop` says so; returns how long it waited. A cull the user started is not
/// stopped by their browsing, only slowed to what is left of the machine: after `max` the
/// photo goes ahead, so a long browse cannot hold the run for good. The engine yields its own
/// background work to renders the same way (engine/main.c, `engine_background_yield`).
pub fn give_way(
    quiet_for: impl Fn() -> Duration,
    stop: impl Fn() -> bool,
    grace: Duration,
    max: Duration,
    nap: Duration,
    sleep: impl Fn(Duration),
) -> Duration {
    let mut waited = Duration::ZERO;
    while waited < max && quiet_for() < grace && !stop() {
        sleep(nap);
        waited += nap;
    }
    waited
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;

    fn quick() -> Timing {
        Timing { poll: Duration::from_millis(20), refused: Duration::from_millis(300) }
    }

    type Work<T> = Arc<dyn Fn(usize, &Job) -> Result<T, String> + Send + Sync>;

    fn work_of<T: Send + 'static>(f: impl Fn(usize, &Job) -> Result<T, String> + Send + Sync + 'static) -> Work<T> {
        Arc::new(f)
    }

    #[test]
    fn results_come_back_in_index_order_whatever_order_they_finish() {
        let queue = AnalysisQueue::new(4, 64);
        let cancel = AtomicBool::new(false);
        // early indices take longest, so they finish last
        let work = work_of(|i, _| {
            std::thread::sleep(Duration::from_millis(((40 - i as u64) * 2).min(60)));
            Ok(i * 10)
        });
        let mut finished = Vec::new();
        let out = run(&queue, 40, &cancel, quick(), work, &mut |e| {
            if let Event::Done { index, .. } = e {
                finished.push(index);
            }
        })
        .unwrap();
        assert_eq!(out.iter().map(|r| *r.as_ref().unwrap()).collect::<Vec<_>>(), (0..40).map(|i| i * 10).collect::<Vec<_>>());
        assert_ne!(finished, (0..40).collect::<Vec<_>>(), "they did finish out of order");
        assert_eq!(finished.len(), 40);
    }

    #[test]
    fn jobs_dropped_from_a_paused_queue_end_the_cull() {
        let queue = Arc::new(AnalysisQueue::new(1, 4));
        queue.pause(true);
        let cancel = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();
        let (q, c) = (queue.clone(), cancel.clone());
        std::thread::spawn(move || {
            let _ = tx.send(run(&q, 40, &c, quick(), work_of(|i, _| Ok(i)), &mut |_| {}));
        });
        let until = Instant::now() + Duration::from_secs(2);
        while queue.status().queued < 4 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        // what clearing the search cache in Preferences does; the queue is full, so submissions are refused too
        queue.cancel();
        let ended = rx.recv_timeout(Duration::from_secs(2));
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(ended.expect("the cull ends"), Err(Ended::Reset));
    }

    #[test]
    fn progress_counts_every_photo_once_and_failures_are_kept() {
        let queue = AnalysisQueue::new(2, 64);
        let cancel = AtomicBool::new(false);
        let work = work_of(|i, _| if i % 3 == 0 { Err(format!("bad {i}")) } else { Ok(i) });
        let mut dones = Vec::new();
        let out = run(&queue, 10, &cancel, quick(), work, &mut |e| {
            if let Event::Done { done, total, ok, .. } = e {
                assert_eq!(total, 10);
                dones.push((done, ok));
            }
        })
        .unwrap();
        assert_eq!(dones.iter().map(|d| d.0).collect::<Vec<_>>(), (1..=10).collect::<Vec<_>>(), "a count that only grows");
        assert_eq!(dones.iter().filter(|d| !d.1).count(), 4);
        assert_eq!(out[3], Err("bad 3".to_string()));
        assert_eq!(out[4], Ok(4));
    }

    #[test]
    fn never_more_than_a_window_is_submitted_and_a_small_queue_is_not_overrun() {
        // capacity 4 is below the window: submissions are refused and retried as jobs finish
        let queue = AnalysisQueue::new(2, 4);
        let cancel = AtomicBool::new(false);
        let running = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let (r, p) = (running.clone(), peak.clone());
        let work = work_of(move |i, _| {
            let now = r.fetch_add(1, Ordering::SeqCst) + 1;
            p.fetch_max(now, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(5));
            r.fetch_sub(1, Ordering::SeqCst);
            Ok(i)
        });
        let out = run(&queue, 30, &cancel, quick(), work, &mut |_| {}).unwrap();
        assert_eq!(out.len(), 30);
        assert!(peak.load(Ordering::SeqCst) <= 3, "workers plus the reserved one at most: {}", peak.load(Ordering::SeqCst));
    }

    #[test]
    fn a_cancel_stops_the_run_and_unstarted_jobs_do_nothing_when_they_run() {
        let queue = AnalysisQueue::new(1, 64);
        let cancel = Arc::new(AtomicBool::new(false));
        let started = Arc::new(AtomicUsize::new(0));
        let (s, c) = (started.clone(), cancel.clone());
        let work = work_of(move |i, _| {
            if c.load(Ordering::SeqCst) {
                return Err("cancelled".into());
            }
            s.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(30));
            Ok(i)
        });
        let flag = cancel.clone();
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(80));
            flag.store(true, Ordering::SeqCst);
        });
        let began = Instant::now();
        let out = run(&queue, 200, &cancel, quick(), work, &mut |_| {});
        stopper.join().unwrap();
        assert_eq!(out.err(), Some(Ended::Cancelled));
        assert!(began.elapsed() < Duration::from_secs(2), "the run did not wait for its queued jobs");
        std::thread::sleep(Duration::from_millis(150));
        assert!(started.load(Ordering::SeqCst) < 20, "jobs left in the queue did not run their work: {}", started.load(Ordering::SeqCst));
    }

    #[test]
    fn a_queue_reset_under_the_run_ends_it_as_reset_not_cancelled() {
        let queue = Arc::new(AnalysisQueue::new(1, 64));
        let cancel = AtomicBool::new(false);
        let q = queue.clone();
        let work = work_of(move |i, _| {
            if i == 2 {
                // the search cache was cleared while this photo was being analyzed
                std::thread::scope(|s| {
                    s.spawn(|| q.cancel());
                });
            }
            std::thread::sleep(Duration::from_millis(5));
            Ok(i)
        });
        let out = run(&queue, 20, &cancel, quick(), work, &mut |_| {});
        assert_eq!(out.err(), Some(Ended::Reset));
    }

    #[test]
    fn a_paused_queue_says_waiting_and_the_run_goes_on_when_it_resumes() {
        let queue = Arc::new(AnalysisQueue::new(2, 64));
        queue.pause(true);
        let cancel = AtomicBool::new(false);
        let q = queue.clone();
        let resumer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            q.pause(false);
        });
        let events = Mutex::new(Vec::new());
        let out = run(&queue, 6, &cancel, quick(), work_of(|i, _| Ok(i)), &mut |e| events.lock().unwrap().push(e)).unwrap();
        resumer.join().unwrap();
        assert_eq!(out.len(), 6);
        let events = events.into_inner().unwrap();
        assert!(matches!(events.first(), Some(Event::Waiting { done: 0, total: 6 })), "{events:?}");
        let first_done = events.iter().position(|e| matches!(e, Event::Done { .. })).unwrap();
        assert!(events[..first_done].iter().all(|e| matches!(e, Event::Waiting { .. })), "waiting only before any photo finished");
        assert_eq!(events.iter().filter(|e| matches!(e, Event::Done { .. })).count(), 6);
    }

    #[test]
    fn a_cancel_while_paused_ends_the_run_at_once() {
        let queue = AnalysisQueue::new(1, 64);
        queue.pause(true);
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(60));
            flag.store(true, Ordering::SeqCst);
        });
        let began = Instant::now();
        let out = run(&queue, 5, &cancel, quick(), work_of(|i, _| Ok(i)), &mut |_| {});
        assert_eq!(out.err(), Some(Ended::Cancelled));
        assert!(began.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn a_panicking_photo_is_a_failure_not_a_hang() {
        let queue = AnalysisQueue::new(1, 64);
        let cancel = AtomicBool::new(false);
        let work = work_of(|i, _| {
            if i == 1 {
                panic!("intentional");
            }
            Ok(i)
        });
        let out = run(&queue, 3, &cancel, quick(), work, &mut |_| {}).unwrap();
        assert_eq!(out[0], Ok(0));
        assert!(out[1].is_err());
        assert_eq!(out[2], Ok(2));
    }

    #[test]
    fn a_queue_that_stays_full_gives_up() {
        // another user of the queue holds its only slot
        let queue = AnalysisQueue::new(1, 1);
        let (hold_tx, hold) = mpsc::channel::<()>();
        assert!(queue.submit("other".into(), move |_| {
            let _ = hold.recv();
        }));
        let cancel = AtomicBool::new(false);
        let out = run(&queue, 2, &cancel, quick(), work_of(|i, _| Ok(i)), &mut |_| {});
        assert_eq!(out.err(), Some(Ended::Unavailable));
        let _ = hold_tx.send(());
    }

    #[test]
    fn smart_search_work_runs_between_a_cull_s_jobs() {
        // one worker, a backlog of Smart-search-like jobs submitted before and while a run goes
        let queue = Arc::new(AnalysisQueue::new(1, 256));
        let search_done = Arc::new(AtomicUsize::new(0));
        for i in 0..20 {
            let d = search_done.clone();
            assert!(queue.submit(format!("clip:edited:{i}"), move |_| {
                std::thread::sleep(Duration::from_millis(3));
                d.fetch_add(1, Ordering::SeqCst);
            }));
        }
        let cancel = AtomicBool::new(false);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (d, s) = (search_done.clone(), seen.clone());
        let work = work_of(move |i, _| {
            s.lock().unwrap().push((i, d.load(Ordering::SeqCst)));
            std::thread::sleep(Duration::from_millis(3));
            Ok(i)
        });
        run(&queue, 10, &cancel, quick(), work, &mut |_| {}).unwrap();
        let seen = seen.lock().unwrap();
        // the cull's first job waited behind the search backlog already queued (first come, first
        // served), and the search backlog finished: the cull did not starve it
        assert!(seen[0].1 >= 15, "{seen:?}");
        assert_eq!(search_done.load(Ordering::SeqCst), 20);
    }

    #[test]
    fn giving_way_waits_for_a_quiet_spell_but_never_beyond_the_cap() {
        let slept = Mutex::new(Duration::ZERO);
        let nap = Duration::from_millis(25);
        let sleep = |d: Duration| *slept.lock().unwrap() += d;
        // quiet already: no wait
        assert_eq!(give_way(|| Duration::from_secs(5), || false, Duration::from_millis(300), Duration::from_secs(2), nap, sleep), Duration::ZERO);
        // busy for a while, then quiet: waits as long as it takes to become quiet
        let clock = Mutex::new(Duration::ZERO);
        let quiet = || {
            let mut c = clock.lock().unwrap();
            *c += Duration::from_millis(25);
            *c
        };
        let waited = give_way(quiet, || false, Duration::from_millis(300), Duration::from_secs(2), nap, |_| {});
        assert!(waited >= Duration::from_millis(250) && waited <= Duration::from_millis(300), "{waited:?}");
        // a user who never stops: the photo goes ahead after the cap
        let waited = give_way(|| Duration::ZERO, || false, Duration::from_millis(300), Duration::from_secs(2), nap, |_| {});
        assert_eq!(waited, Duration::from_secs(2));
        // a stop ends the wait at once
        assert_eq!(give_way(|| Duration::ZERO, || true, Duration::from_millis(300), Duration::from_secs(2), nap, |_| {}), Duration::ZERO);
    }
}
