// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Makes the edited thumbnails the Immage Accelerator lacks while the computer
//! is idle (off by default). Runs on the upload thread when no upload is due,
//! one photo a turn, and takes no lock over its work. The photos come from the
//! mirror's copy of the catalog, the last changed first. What was looked at is
//! remembered until the photo changes there, in memory only.

use super::{EditedThumbs, KEPT, OURS, RENDERER, STANDARD, UNREACHABLE_REST};
use crate::{
    cache, morf_mirror,
    morf_photo::{self, EditedList, EditedReply},
    volumes,
};
use std::{
    collections::{hash_map::RandomState, HashSet, VecDeque},
    hash::BuildHasher,
    path::Path,
    time::{Duration, Instant},
};

// the quiet search analysis asks before it reads a network share
const QUIET: Duration = Duration::from_secs(120);
const OFF: Duration = Duration::from_secs(3600);
// how long a list of the edited photos serves, and a full server is left alone
const RELIST: Duration = Duration::from_secs(600);
const ROOM: Duration = Duration::from_secs(60);
// uploads that may wait before the next is made
const AHEAD: usize = 8;
// photos put in an order of this computer's own, so that two seldom make the same
const GROUP: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Wanted {
    pub server_path: String,
    pub version: i64,
    /// The photo's number in the catalog's changes.
    pub seq: i64,
    pub failed: bool,
}

#[derive(Default)]
pub(super) struct Fill {
    /// Of the server and settings all this is about (`Health::epoch`).
    epoch: u64,
    rest_until: Option<Instant>,
    listed: Option<Instant>,
    room: Option<Instant>,
    todo: VecDeque<Wanted>,
    done: HashSet<u64>,
    order: RandomState,
}

impl Fill {
    fn key(&self, w: &Wanted) -> u64 {
        self.order.hash_one((&w.server_path, w.version, w.seq))
    }

    fn rest(&mut self, wait: Duration) -> Duration {
        self.rest_until = Some(Instant::now() + wait);
        wait
    }

    fn list(&mut self, mut photos: Vec<Wanted>) {
        photos.retain(|w| !self.done.contains(&self.key(w)));
        for group in photos.chunks_mut(GROUP) {
            group.sort_by_cached_key(|w| self.key(w));
        }
        self.todo = photos.into();
        self.listed = Some(Instant::now());
    }
}

#[cfg(test)]
impl Fill {
    pub(super) fn begin(&mut self, epoch: u64, photos: Vec<Wanted>) {
        self.epoch = epoch;
        self.list(photos);
    }

    pub(super) fn rested(&mut self) {
        self.rest_until = None;
    }
}

impl EditedThumbs {
    /// Looks at the next photo, and says how long to wait before another.
    pub(super) fn fill_next(&self, fill: &mut Fill, quiet: Duration,
                            render: &dyn Fn(&Path, i64) -> Result<(), String>) -> Duration {
        if !(self.on() && self.fills()) {
            return OFF;
        }
        if quiet < QUIET {
            return QUIET - quiet;
        }
        if self.queue.lock().unwrap().len() >= AHEAD {
            return Duration::from_secs(1);
        }
        let config = morf_photo::load(&self.runtime);
        let (true, Ok(origin), Ok(mut api)) = (config.enabled, config.origin(), config.client(None)) else { return RELIST };
        // the share is not mounted
        if config.mapped_root().is_none() {
            return ROOM;
        }
        self.fill_with(&config, &origin, &mut api, fill, render)
    }

    pub(super) fn fill_with(&self, config: &morf_photo::Config, origin: &str, api: &mut morf_photo::Api, fill: &mut Fill,
                 render: &dyn Fn(&Path, i64) -> Result<(), String>) -> Duration {
        let Some(epoch) = self.awake(origin) else { return UNREACHABLE_REST };
        if fill.epoch != epoch {
            *fill = Fill { epoch, ..Fill::default() };
        }
        if let Some(left) = fill.rest_until.and_then(|t| t.checked_duration_since(Instant::now())) {
            return left;
        }
        if self.health.lock().unwrap().uploads_refused {
            return fill.rest(RELIST);
        }
        if fill.todo.is_empty() {
            if let Some(left) = fill.listed.and_then(|t| RELIST.checked_sub(t.elapsed())) {
                return left;
            }
            let photos = morf_mirror::edited_versions(&self.runtime, config).unwrap_or_default();
            fill.list(photos.into_iter()
                .map(|(server_path, version, seq)| Wanted { server_path, version, seq, failed: false }).collect());
            return Duration::ZERO;
        }
        // a full server would drop one for each it is given
        if fill.room.is_none_or(|t| t.elapsed() > ROOM) {
            match api.edited_changes("", 0, 1) {
                EditedList::Ok(list) if list.room => fill.room = Some(Instant::now()),
                EditedList::Ok(_) | EditedList::Unsupported => return fill.rest(RELIST),
                EditedList::Unreachable => { self.rest(epoch, UNREACHABLE_REST); return UNREACHABLE_REST }
            }
        }
        let Some(mut wanted) = fill.todo.pop_front() else { return Duration::ZERO };
        let key = fill.key(&wanted);
        let photo = match config.mapped_file(&wanted.server_path) {
            Ok(Some(photo)) => photo,
            _ => { fill.done.insert(key); return Duration::ZERO }
        };
        match api.edited_thumbnail(&wanted.server_path, wanted.version, STANDARD, RENDERER, Some("*")) {
            EditedReply::Missing => {}
            EditedReply::Unreachable => {
                fill.todo.push_front(wanted);
                self.rest(epoch, UNREACHABLE_REST);
                return UNREACHABLE_REST;
            }
            _ => { fill.done.insert(key); return Duration::ZERO }
        }
        if !volumes::answering(&photo) {
            fill.todo.push_front(wanted);
            return fill.rest(ROOM);
        }
        let version = wanted.version;
        // the catalog may be behind: no sidecar, no edit
        let name = cache::thumb_name(&photo, version, STANDARD).filter(|_| cache::sidecar(&photo, version).is_file());
        let Some(name) = name else { fill.done.insert(key); return Duration::ZERO };
        let known = self.known(&photo, version, STANDARD).filter(|(known, _)| *known == name).and_then(|(_, share)| share);
        match known.as_deref() {
            Some(KEPT) => {}
            Some(what) if what == OURS || what.starts_with('"') => self.offer(&photo, version, STANDARD, &name),
            _ => if let Err(e) = render(&photo, version) {
                // the drive may be slow, or the engine restarting: once more, later
                if !std::mem::replace(&mut wanted.failed, true) {
                    fill.todo.push_back(wanted);
                    return fill.rest(ROOM);
                }
                eprintln!("edited thumbnail: {e}");
            },
        }
        fill.done.insert(key);
        Duration::ZERO
    }
}
