// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Thumbnails of edited photos and virtual copies, shared through the Immage
//! Accelerator. The server cannot render a darktable edit: Immage renders it,
//! uploads the thumbnail (`offer`) and asks for one before rendering (`ask`).
//! The server compares the photo and its sidecar on its own disk with those a
//! thumbnail was made from at every request, so what it returns is current.
//!
//! Beside a thumbnail's known name (`cache::known_name`) a `.share` file says
//! what is known of that very thumbnail: the server's ETag for it, or that the
//! engine vouched for it and it may be uploaded (`OURS`). It names the thumbnail, so it says nothing of a later
//! one.
//!
//! LOCKS: `queue` and `health` are leaves, held only over memory: never
//! together, never across file or network work, and no other lock is taken
//! under them. Nothing the user waits on waits for the worker: `offer` adds to
//! the queue and returns. The worker takes one upload at a time, `SETTLE` after
//! its thumbnail was made, and only once photo work has been quiet for `QUIET`.
//! With no upload due it makes those the server lacks (fill.rs), if told to.
//! The mirror's thread keeps copies for offline browsing (`sync_offline`); it
//! holds neither of its own locks then.

mod fill;

use crate::{
    cache::{self, DiskCache},
    morf_photo::{self, EditedList, EditedReply, EditedStored, EditedUpload},
    volumes,
};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
    time::{Duration, Instant, UNIX_EPOCH},
};

/// Raised when Immage's thumbnails of the same edit change (a pin move, an
/// engine change): the server then wants new ones, and older versions of
/// Immage do not replace them.
pub(crate) const RENDERER: u32 = 1;
pub(crate) const SETTING: &str = "native.morfphoto.shareEdited";
pub(crate) const FILL_SETTING: &str = "native.morfphoto.fillEdited";

// a save follows an edit by moments, and makes the thumbnail's name another
const SETTLE: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_secs(2);
const MAX_JOBS: usize = 500;
const MAX_TRIES: u32 = 3;
const RETRY: Duration = Duration::from_secs(10);
const UNREACHABLE_REST: Duration = Duration::from_secs(30);
const UNSUPPORTED_REST: Duration = Duration::from_secs(600);
const OURS: &str = "ok";
// the engine said another computer may lack a file it uses
const KEPT: &str = "no";
// the longest edge of the copies for offline browsing
const OFFLINE_EDGE: u32 = 400;
const OFFLINE_PAGE: usize = 200;
const MAX_EDGE: u32 = 2400;
const MAX_JPEG: usize = 1024 * 1024;
const MAX_SIDECAR: u64 = 64 * 1024 * 1024;
// the grid's first size: anything the server has will do for it
const STANDARD: u32 = 240;

#[derive(Clone, Debug, PartialEq)]
struct Job {
    photo: PathBuf,
    version: i64,
    size: u32,
    /// The thumbnail's name in the cache, which holds the stamps of the photo
    /// and sidecar it was made from.
    name: String,
    tries: u32,
    due: Instant,
}

#[derive(Default)]
struct Health {
    /// The server these are about; another one starts afresh.
    origin: String,
    rest_until: Option<Instant>,
    uploads_refused: bool,
    /// Counts the changes of settings: an answer to a request from before one
    /// says nothing of the server or key there is now.
    epoch: u64,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Answer {
    /// Nothing from the server: the photo's own thumbnail is looked for, or made.
    None,
    /// The Accelerator does not serve this folder, or sharing is off.
    NotShared,
    /// The copy here is the photo's as it is now.
    Current,
    Jpeg(Vec<u8>),
}

#[derive(Debug, PartialEq)]
enum Done {
    Finished,
    Again(Duration),
}

pub(crate) struct EditedThumbs {
    runtime: PathBuf,
    thumbs: Arc<DiskCache>,
    /// The mirror's thumbnails for offline browsing; never evicted.
    offline: Arc<DiskCache>,
    on: AtomicBool,
    fill: AtomicBool,
    queue: Mutex<VecDeque<Job>>,
    added: Condvar,
    health: Mutex<Health>,
}

fn share_name(photo: &Path, version: i64, size: u32) -> String {
    format!("{}.share", cache::known_name(photo, version, size).trim_end_matches(".last"))
}

fn offline_name(scope: &str, server_path: &str, version: i64) -> String {
    morf_photo::offline_thumbnail_name(scope, &format!("{server_path}\0edit\0{version}"))
}

fn hash_file(path: &Path, limit: u64) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    if file.metadata()?.len() > limit {
        return Err(std::io::ErrorKind::FileTooLarge.into());
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

impl EditedThumbs {
    pub(crate) fn new(runtime: &Path, thumbs: Arc<DiskCache>, offline: Arc<DiskCache>) -> Arc<Self> {
        let settings = crate::settings::read_persisted(runtime).unwrap_or_default();
        let on = settings.get(SETTING).is_none_or(|v| v != "false");
        let fill = settings.get(FILL_SETTING).is_some_and(|v| v == "true");
        Arc::new(Self {
            runtime: runtime.to_path_buf(),
            thumbs,
            offline,
            on: AtomicBool::new(on),
            fill: AtomicBool::new(fill),
            queue: Mutex::default(),
            added: Condvar::new(),
            health: Mutex::default(),
        })
    }

    /// Starts the upload thread; it touches no file before its first upload, or
    /// its first render. `render` has the engine make a photo's thumbnail behind
    /// everything else, which ends in `rendered`.
    pub(crate) fn start(
        self: &Arc<Self>,
        quiet_for: impl Fn() -> Duration + Send + 'static,
        render: impl Fn(&Path, i64) -> Result<(), String> + Send + 'static,
    ) {
        let this = self.clone();
        let _ = std::thread::Builder::new().name("edited-thumbs".into()).spawn(move || {
            let mut fill = fill::Fill::default();
            let mut wait = Duration::ZERO;
            loop {
                let Some(job) = this.next(wait) else {
                    wait = this.fill_next(&mut fill, quiet_for(), &render);
                    continue;
                };
                while quiet_for() < QUIET {
                    std::thread::sleep(Duration::from_millis(250));
                }
                if let Done::Again(wait) = this.upload(&job) {
                    this.again(job, wait);
                }
            }
        });
    }

    pub(crate) fn on(&self) -> bool {
        self.on.load(Ordering::Relaxed)
    }

    /// The setting, or the server, changed.
    pub(crate) fn set_on(&self, on: bool) {
        self.on.store(on, Ordering::Relaxed);
        self.reset();
    }

    pub(crate) fn fills(&self) -> bool {
        self.fill.load(Ordering::Relaxed)
    }

    pub(crate) fn set_fill(&self, on: bool) {
        self.fill.store(on, Ordering::Relaxed);
        self.added.notify_one();
    }

    pub(crate) fn reset(&self) {
        self.queue.lock().unwrap().clear();
        let mut health = self.health.lock().unwrap();
        *health = Health { epoch: health.epoch + 1, ..Health::default() };
    }

    fn config(&self, photo: &Path) -> Option<morf_photo::Config> {
        if !self.on() {
            return None;
        }
        let config = morf_photo::load(&self.runtime);
        (config.enabled && config.covers(photo)).then_some(config)
    }

    /// Whether a thumbnail of this photo would be shared: the engine is then
    /// asked what the edit uses.
    pub(crate) fn shares(&self, photo: &Path) -> bool {
        self.config(photo).is_some()
    }

    /// The epoch to report with, or None while the server is left alone.
    fn awake(&self, origin: &str) -> Option<u64> {
        let mut health = self.health.lock().unwrap();
        if health.origin != origin {
            *health = Health { origin: origin.to_string(), epoch: health.epoch + 1, ..Health::default() };
        }
        (!health.rest_until.is_some_and(|t| Instant::now() < t)).then_some(health.epoch)
    }

    fn rest(&self, epoch: u64, wait: Duration) {
        let mut health = self.health.lock().unwrap();
        if health.epoch == epoch {
            health.rest_until = Some(Instant::now() + wait);
        }
    }

    fn refused(&self, epoch: u64) {
        let mut health = self.health.lock().unwrap();
        if health.epoch == epoch {
            health.uploads_refused = true;
        }
    }

    /// The thumbnail's name here and what is known of it, by path alone.
    fn known(&self, photo: &Path, version: i64, size: u32) -> Option<(String, Option<String>)> {
        let name = String::from_utf8(self.thumbs.read(&cache::known_name(photo, version, size))?).ok()?;
        if !self.thumbs.has(&name) {
            return None;
        }
        let share = self.thumbs.read(&share_name(photo, version, size))
            .and_then(|b| String::from_utf8(b).ok())
            .and_then(|s| s.split_once('\n').filter(|(of, _)| *of == name).map(|(_, what)| what.to_string()));
        Some((name, share))
    }

    fn note(&self, photo: &Path, version: i64, size: u32, name: &str, what: &str) {
        let _ = self.thumbs.write(&share_name(photo, version, size), format!("{name}\n{what}").as_bytes());
    }

    /// What the server has for an edited photo. `known`: compared with the copy
    /// here, which stays when it is as good. Reads nothing on the share.
    pub(crate) fn ask(&self, photo: &Path, version: i64, size: u32, known: bool) -> Answer {
        let Some(config) = self.config(photo) else { return Answer::NotShared };
        let Ok(mut api) = config.client(None) else { return Answer::NotShared };
        self.ask_with(&config, &mut api, photo, version, size, known)
    }

    fn ask_with(&self, config: &morf_photo::Config, api: &mut morf_photo::Api, photo: &Path, version: i64,
                size: u32, known: bool) -> Answer {
        let (Ok(origin), Ok(server_path)) = (config.origin(), config.server_folder(photo)) else { return Answer::None };
        let Some(epoch) = self.awake(&origin).filter(|_| size > 0) else { return Answer::None };
        let here = known.then(|| self.known(photo, version, size)).flatten();
        let etag = match &here {
            Some((_, share)) => share.clone().filter(|s| s.starts_with('"')),
            // what the page shows is then the offline copy
            None if known && size == STANDARD => self.offline_copy(config, photo, version).map(|(etag, _)| etag),
            None => None,
        };
        match api.edited_thumbnail(&server_path, version, size, RENDERER, etag.as_deref()) {
            EditedReply::Current => Answer::Current,
            EditedReply::Missing => Answer::None,
            EditedReply::Unreachable => { self.rest(epoch, UNREACHABLE_REST); Answer::None }
            EditedReply::Unsupported => { self.rest(epoch, UNSUPPORTED_REST); Answer::None }
            EditedReply::Ok { jpeg, etag } => {
                let Some((w, h)) = cache::jpeg_size(&jpeg) else { return Answer::None };
                let edge = w.max(h);
                // too small for what is shown: the photo is rendered, and its
                // larger thumbnail replaces this one on the server
                if size > STANDARD && edge < size {
                    return Answer::None;
                }
                if let Some((name, _)) = &here {
                    let ours = self.thumbs.read(name).and_then(|b| cache::jpeg_size(&b)).map_or(0, |(w, h)| w.max(h));
                    if ours > edge {
                        return Answer::None;
                    }
                }
                self.adopt(photo, version, size, &jpeg, &etag);
                Answer::Jpeg(jpeg)
            }
        }
    }

    /// The server's picture becomes the photo's known thumbnail here. Named by
    /// what it is, not by stamps: nothing on the share was looked at.
    fn adopt(&self, photo: &Path, version: i64, size: u32, jpeg: &[u8], etag: &str) {
        let name = format!("shared-{}.jpg", morf_photo::sha256_hex(
            &format!("{}\0{etag}", cache::known_name(photo, version, size))));
        if self.thumbs.write(&name, jpeg).is_ok() {
            self.thumbs.set_known(photo, version, size, &name);
            self.note(photo, version, size, &name, etag);
        }
    }

    /// The copy kept for offline browsing, of the photo as it was at the last
    /// sync, and its ETag. By path alone, like `DiskCache::read_known`, and
    /// with the share not mounted too, which `covers` would ask for.
    fn offline_copy(&self, config: &morf_photo::Config, photo: &Path, version: i64) -> Option<(String, Vec<u8>)> {
        if !(self.on() && config.enabled && config.sync_thumbnails) {
            return None;
        }
        let name = offline_name(&config.offline_thumbnail_scope()?, &config.server_folder(photo).ok()?, version);
        let mut stored = self.offline.read(&name)?;
        let end = stored.iter().position(|b| *b == b'\n')?;
        let jpeg = stored.split_off(end + 1);
        stored.truncate(end);
        jpeg.starts_with(&[0xff, 0xd8]).then_some((String::from_utf8(stored).ok()?, jpeg))
    }

    pub(crate) fn offline(&self, config: &morf_photo::Config, photo: &Path, version: i64, size: u32) -> Option<Vec<u8>> {
        (size == STANDARD).then(|| self.offline_copy(config, photo, version))?.map(|(_, jpeg)| jpeg)
    }

    /// Fetches what the server was given since the last time, one picture at a
    /// time. `go` waits for quiet and says whether to go on. The place in the
    /// server's list is kept beside the copies, so clearing them starts it over,
    /// and moves on by whole pages: a picture had already is not fetched again.
    pub(crate) fn sync_offline(&self, config: &morf_photo::Config, api: &mut morf_photo::Api,
                               go: impl Fn() -> bool) -> Result<(), String> {
        let Some(scope) = config.offline_thumbnail_scope() else { return Ok(()) };
        if !(self.on() && config.enabled && config.sync_thumbnails) {
            return Ok(());
        }
        std::fs::create_dir_all(self.offline.dir()).map_err(|e| e.to_string())?;
        let place = format!("edited-{}.place", morf_photo::sha256_hex(&format!("{scope}\0{RENDERER}")));
        let (mut feed, mut since) = self.offline.read(&place).and_then(|b| String::from_utf8(b).ok())
            .and_then(|s| s.split_once('\n').and_then(|(f, n)| Some((f.to_string(), n.parse().ok()?))))
            .unwrap_or_default();
        while go() {
            let page = match api.edited_changes(&feed, since, OFFLINE_PAGE) {
                EditedList::Ok(page) => page,
                EditedList::Unsupported | EditedList::Unreachable => return Ok(()),
            };
            if page.items.is_empty() && page.feed == feed {
                return Ok(());
            }
            // gone again at the end of the page: the copies were cleared meanwhile
            self.offline.write(&place, format!("{feed}\n{since}").as_bytes())?;
            for item in &page.items {
                if item.renderer < RENDERER || !item.etag.starts_with('"') || item.etag.contains(['\n', '\r']) {
                    continue;
                }
                let Ok(Some(photo)) = config.mapped_file(&item.path) else { continue };
                let name = offline_name(&scope, &item.path, item.version);
                if self.offline.prefix_matches(&name, format!("{}\n", item.etag).as_bytes()) {
                    continue;
                }
                if !go() {
                    return Ok(());
                }
                match api.edited_thumbnail(&item.path, item.version, OFFLINE_EDGE, RENDERER, None) {
                    EditedReply::Ok { jpeg, etag } => {
                        // the settings may have changed, or the copies been cleared, since it was asked for
                        if !self.on() || !self.offline.has(&place) {
                            return Ok(());
                        }
                        self.offline.write(&name, &[etag.as_bytes(), b"\n", &jpeg].concat())?;
                        // one here that came from, or went to, the server and is not this one is older
                        if let Some((_, Some(share))) = self.known(&photo, item.version, STANDARD) {
                            if share.starts_with('"') && share != etag {
                                self.adopt(&photo, item.version, STANDARD, &jpeg, &etag);
                            }
                        }
                    }
                    // changed since: its next thumbnail is listed anew
                    EditedReply::Missing | EditedReply::Current => {}
                    EditedReply::Unreachable | EditedReply::Unsupported => return Ok(()),
                }
            }
            if !self.offline.has(&place) {
                return Ok(());
            }
            (feed, since) = (page.feed, page.next);
            self.offline.write(&place, format!("{feed}\n{since}").as_bytes())?;
            if !page.more {
                return Ok(());
            }
        }
        Ok(())
    }

    /// The engine rendered this thumbnail, now in the cache. `shareable`: of the
    /// edit in the sidecar, and with no file only this computer may have.
    pub(crate) fn rendered(&self, photo: &Path, version: i64, size: u32, name: &str, shareable: bool) {
        if shareable {
            self.note(photo, version, size, name, OURS);
            self.offer(photo, version, size, name);
        } else {
            self.note(photo, version, size, name, KEPT);
        }
    }

    /// The thumbnail saved here was found current, and the server had none to
    /// give (the page asks it first). One the engine did not vouch for stays
    /// here: its name has the sidecar's stamps of when it was made, but the
    /// engine may have had an edit from before another computer's save.
    pub(crate) fn found_current(&self, photo: &Path, version: i64, size: u32) {
        if let Some((name, share)) = self.known(photo, version, size) {
            if share.is_some_and(|s| s != KEPT) && self.shares(photo) {
                self.offer(photo, version, size, &name);
            }
        }
    }

    fn offer(&self, photo: &Path, version: i64, size: u32, name: &str) {
        if !self.on() {
            return;
        }
        let job = Job { photo: photo.to_path_buf(), version, size, name: name.to_string(), tries: 0, due: Instant::now() + SETTLE };
        let mut queue = self.queue.lock().unwrap();
        queue.retain(|j| (&j.photo, j.version, j.size) != (&job.photo, version, size));
        // those dropped are offered again when next shown
        while queue.len() >= MAX_JOBS {
            queue.pop_front();
        }
        queue.push_back(job);
        drop(queue);
        self.added.notify_one();
    }

    /// The next upload due, waited for no longer than `most`, and not past a
    /// word from `offer` or `set_fill`.
    fn next(&self, most: Duration) -> Option<Job> {
        let take = |queue: &mut VecDeque<Job>| {
            let now = Instant::now();
            queue.iter().position(|j| j.due <= now).and_then(|at| queue.remove(at))
        };
        let mut queue = self.queue.lock().unwrap();
        if let Some(job) = take(&mut queue) {
            return Some(job);
        }
        let due = queue.iter().map(|j| j.due.saturating_duration_since(Instant::now())).min();
        let mut queue = self.added.wait_timeout(queue, due.map_or(most, |d| d.min(most))).unwrap().0;
        take(&mut queue)
    }

    fn again(&self, mut job: Job, wait: Duration) {
        job.tries += 1;
        if job.tries >= MAX_TRIES {
            return;
        }
        job.due = Instant::now() + wait;
        let mut queue = self.queue.lock().unwrap();
        // a later thumbnail of the photo took its place
        if !queue.iter().any(|j| (&j.photo, j.version, j.size) == (&job.photo, job.version, job.size)) {
            queue.push_back(job);
        }
    }

    fn upload(&self, job: &Job) -> Done {
        let Some(config) = self.config(&job.photo) else { return Done::Finished };
        // a drive that does not answer is not waited for
        if !volumes::answering(&job.photo) {
            return Done::Finished;
        }
        let Ok(mut api) = config.client(None) else { return Done::Finished };
        self.upload_with(&config, &mut api, job)
    }

    fn upload_with(&self, config: &morf_photo::Config, api: &mut morf_photo::Api, job: &Job) -> Done {
        let (Ok(origin), Ok(server_path)) = (config.origin(), config.server_folder(&job.photo)) else { return Done::Finished };
        let Some(epoch) = self.awake(&origin) else { return Done::Again(UNREACHABLE_REST) };
        if self.health.lock().unwrap().uploads_refused {
            return Done::Finished;
        }
        let (photo, version, size) = (job.photo.as_path(), job.version, job.size);
        // the photo and sidecar as the thumbnail has them, before and after
        // reading what is sent of them: an edit in between drops it
        let same = || cache::thumb_name(photo, version, size).as_deref() == Some(job.name.as_str());
        if !same() {
            return Done::Finished;
        }
        let Some(jpeg) = self.thumbs.read(&job.name).filter(|j| j.len() <= MAX_JPEG) else { return Done::Finished };
        if cache::jpeg_size(&jpeg).is_none_or(|(w, h)| w.max(h) > MAX_EDGE) {
            return Done::Finished;
        }
        let side = cache::sidecar(photo, version);
        let Ok(meta) = std::fs::metadata(photo) else { return Done::Finished };
        if std::fs::metadata(&side).map_or(true, |m| m.len() > MAX_SIDECAR) {
            return Done::Finished;
        }
        let Ok(xmp) = std::fs::read(&side) else { return Done::Finished };
        let data = match hash_file(&side.with_extension("dtdata"), u64::MAX) {
            Ok(hash) => hash,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => "-".into(),
            Err(_) => return Done::Finished,
        };
        if !same() {
            return Done::Finished;
        }
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
        let sent = api.put_edited_thumbnail(&EditedUpload {
            path: &server_path, version, renderer: RENDERER,
            sidecar: &format!("{:x}", Sha256::digest(&xmp)), data: &data, size: meta.len(), mtime,
        }, &jpeg);
        match sent {
            EditedStored::Ok(etag) => {
                if self.known(photo, version, size).is_some_and(|(name, _)| name == job.name) {
                    self.note(photo, version, size, &job.name, &etag);
                }
                Done::Finished
            }
            // the server may see the save a moment later
            EditedStored::Changed => Done::Again(RETRY),
            EditedStored::Refused => { self.refused(epoch); Done::Finished }
            EditedStored::Unsupported => { self.rest(epoch, UNSUPPORTED_REST); Done::Finished }
            EditedStored::Busy | EditedStored::Unreachable => { self.rest(epoch, UNREACHABLE_REST); Done::Again(UNREACHABLE_REST) }
            EditedStored::Rejected => Done::Finished,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        _temp: tempfile::TempDir,
        edited: Arc<EditedThumbs>,
        photo: PathBuf,
        config: morf_photo::Config,
        server: mockito::ServerGuard,
    }

    fn jpeg(w: u32, h: u32) -> Vec<u8> {
        cache::encode_jpeg(&vec![90; (w * h * 4) as usize], w, h).unwrap()
    }

    fn xmp(items: &[String]) -> String {
        format!("<x><darktable:history><rdf:Seq>{}</rdf:Seq></darktable:history></x>", items.concat())
    }

    fn module(op: &str) -> String {
        format!("<rdf:li darktable:operation=\"{op}\" darktable:params=\"00\"/>")
    }

    fn fixture() -> Fixture {
        let temp = tempfile::tempdir().unwrap();
        let photo = temp.path().join("mount/a & b.ARW");
        std::fs::create_dir_all(photo.parent().unwrap()).unwrap();
        std::fs::write(&photo, b"raw").unwrap();
        std::fs::write(cache::sidecar(&photo, 0), xmp(&[module("exposure")])).unwrap();
        let server = mockito::Server::new();
        let config = morf_photo::Config {
            enabled: true, sync_thumbnails: false, url: server.url(), server_path: "/photos".into(),
            local_path: temp.path().join("mount").to_string_lossy().into(),
        };
        let thumbs = DiskCache::new(temp.path().join("thumbs"), u64::MAX, false);
        let offline = DiskCache::new(temp.path().join("offline"), u64::MAX, false);
        let edited = EditedThumbs::new(temp.path(), thumbs, offline);
        Fixture { edited, photo, config, server, _temp: temp }
    }

    impl Fixture {
        fn api(&self) -> morf_photo::Api { self.config.client(Some("key")).unwrap() }
        fn ask(&self, size: u32, known: bool) -> Answer {
            self.edited.ask_with(&self.config, &mut self.api(), &self.photo, 0, size, known)
        }
        // a thumbnail the engine just made, in the cache under its stamps
        fn make(&self, size: u32, picture: &[u8]) -> Job {
            let name = cache::thumb_name(&self.photo, 0, size).unwrap();
            self.edited.thumbs.write(&name, picture).unwrap();
            self.edited.thumbs.set_known(&self.photo, 0, size, &name);
            Job { photo: self.photo.clone(), version: 0, size, name, tries: 0, due: Instant::now() }
        }
        fn upload(&self, job: &Job) -> Done { self.edited.upload_with(&self.config, &mut self.api(), job) }
        fn get(&mut self, status: usize, body: impl AsRef<[u8]>) -> mockito::Mock {
            self.server.mock("GET", "/api/v1/thumbnail/edited").match_query(mockito::Matcher::Any)
                .with_status(status).with_header("ETag", "\"rev-1\"").with_body(body)
        }
        fn put(&mut self, status: usize, body: &str) -> mockito::Mock {
            self.server.mock("PUT", "/api/v1/thumbnail/edited").match_query(mockito::Matcher::Any)
                .with_status(status).with_header("ETag", "\"rev-1\"").with_body(body)
        }
    }

    const MISSING: &str = "{\"error\":\"thumbnail_not_found\"}";

    #[test]
    fn a_shared_thumbnail_is_kept_here_and_then_only_checked() {
        let mut f = fixture();
        let picture = jpeg(360, 240);
        let first = f.server.mock("GET", "/api/v1/thumbnail/edited")
            .match_query(mockito::Matcher::AllOf(vec![
                mockito::Matcher::UrlEncoded("path".into(), "/photos/a & b.ARW".into()),
                mockito::Matcher::UrlEncoded("version".into(), "0".into()),
                mockito::Matcher::UrlEncoded("edge".into(), "240".into()),
                mockito::Matcher::UrlEncoded("renderer".into(), RENDERER.to_string())]))
            .match_header("authorization", "Bearer key").match_header("if-none-match", mockito::Matcher::Missing)
            .with_status(200).with_header("ETag", "\"rev-1\"").with_body(&picture).create();
        assert_eq!(f.ask(240, true), Answer::Jpeg(picture.clone()));
        first.assert();
        assert_eq!(f.edited.thumbs.read_known(&f.photo, 0, 240), Some(picture));
        let second = f.server.mock("GET", "/api/v1/thumbnail/edited").match_query(mockito::Matcher::Any)
            .match_header("if-none-match", "\"rev-1\"").with_status(304).create();
        assert_eq!(f.ask(240, true), Answer::Current);
        second.assert();
    }

    #[test]
    fn a_smaller_one_never_takes_the_place_of_a_larger() {
        let mut f = fixture();
        f.make(900, &jpeg(1440, 900));
        let small = f.get(200, jpeg(360, 240)).expect(2).create();
        assert_eq!(f.ask(900, true), Answer::None);
        assert_eq!(f.ask(900, false), Answer::None, "nor fills a large tile");
        small.assert();
        assert_eq!(cache::jpeg_size(&f.edited.thumbs.read_known(&f.photo, 0, 900).unwrap()), Some((1440, 900)));
    }

    #[test]
    fn a_server_without_them_or_down_is_left_alone_for_a_while() {
        let mut f = fixture();
        let missing = f.get(404, MISSING).expect(2).create();
        assert_eq!((f.ask(240, true), f.ask(240, true)), (Answer::None, Answer::None));
        missing.assert(); // about the photo: the next is asked for
        missing.remove();
        let old = f.get(404, "{\"error\":\"not_found\"}").expect(1).create();
        assert_eq!((f.ask(240, true), f.ask(240, true)), (Answer::None, Answer::None));
        old.assert();
        f.edited.reset();
        let mut down = f.config.clone();
        down.url = "http://127.0.0.1:9".into();
        assert_eq!(f.edited.ask_with(&down, &mut down.client(Some("key")).unwrap(), &f.photo, 0, 240, true), Answer::None);
        assert!(f.edited.awake(&down.origin().unwrap()).is_none());
        assert!(f.edited.awake("http://another").is_some(), "another server is asked at once");
    }

    #[test]
    fn an_upload_says_what_the_thumbnail_was_made_from() {
        let mut f = fixture();
        let job = f.make(240, &jpeg(360, 240));
        let sidecar = hash_file(&cache::sidecar(&f.photo, 0), u64::MAX).unwrap();
        std::fs::write(cache::sidecar(&f.photo, 0).with_extension("dtdata"), b"mask").unwrap();
        let put = f.server.mock("PUT", "/api/v1/thumbnail/edited")
            .match_query(mockito::Matcher::AllOf(vec![
                mockito::Matcher::UrlEncoded("path".into(), "/photos/a & b.ARW".into()),
                mockito::Matcher::UrlEncoded("sidecar".into(), sidecar),
                mockito::Matcher::UrlEncoded("data".into(), format!("{:x}", Sha256::digest(b"mask"))),
                mockito::Matcher::UrlEncoded("size".into(), "3".into())]))
            .match_header("content-type", "image/jpeg").match_header("authorization", "Bearer key")
            .with_status(200).with_header("ETag", "\"rev-1\"").create();
        assert_eq!(f.upload(&job), Done::Finished);
        put.assert();
        assert_eq!(f.edited.known(&f.photo, 0, 240).unwrap().1.as_deref(), Some("\"rev-1\""), "so the next check is a 304");
        // a later thumbnail of the photo takes nothing from it
        f.edited.thumbs.write("later.jpg", b"jpeg").unwrap();
        f.edited.thumbs.set_known(&f.photo, 0, 240, "later.jpg");
        assert_eq!(f.edited.known(&f.photo, 0, 240).unwrap().1, None);
    }

    #[test]
    fn an_edit_since_or_one_not_vouched_for_is_not_sent() {
        let mut f = fixture();
        let none = f.put(200, "").expect(0).create();
        let job = f.make(240, &jpeg(360, 240));
        std::fs::write(cache::sidecar(&f.photo, 0), xmp(&[module("exposure"), module("sharpen")])).unwrap();
        assert_eq!(f.upload(&job), Done::Finished);
        f.edited.rendered(&f.photo, 0, 240, &job.name, false);
        assert!(f.edited.queue.lock().unwrap().is_empty());
        assert_eq!(f.edited.known(&f.photo, 0, 240).unwrap().1.as_deref(), Some(KEPT));
        f.edited.found_current(&f.photo, 0, 240);
        assert!(f.edited.queue.lock().unwrap().is_empty(), "nor is it offered when found current");
        f.edited.rendered(&f.photo, 0, 240, &job.name, true);
        assert_eq!(f.edited.queue.lock().unwrap().len(), 1);
        assert_eq!(f.edited.known(&f.photo, 0, 240).unwrap().1.as_deref(), Some(OURS));
        std::fs::remove_file(cache::sidecar(&f.photo, 0)).unwrap();
        let job = f.make(240, &jpeg(360, 240));
        assert_eq!(f.upload(&job), Done::Finished, "nothing is sent for an unedited photo");
        none.assert();
    }

    #[test]
    fn a_late_answer_says_nothing_of_the_settings_saved_since() {
        let f = fixture();
        let origin = f.config.origin().unwrap();
        let before = f.edited.awake(&origin).unwrap();
        f.edited.reset();
        f.edited.refused(before);
        f.edited.rest(before, UNSUPPORTED_REST);
        assert!(f.edited.awake(&origin).is_some());
        assert!(!f.edited.health.lock().unwrap().uploads_refused);
    }

    #[test]
    fn refusals_end_uploads_and_a_late_save_is_tried_again() {
        let mut f = fixture();
        let job = f.make(240, &jpeg(360, 240));
        let changed = f.put(409, "").expect(1).create();
        assert_eq!(f.upload(&job), Done::Again(RETRY));
        changed.assert();
        changed.remove();
        let refused = f.put(403, "").expect(1).create();
        assert_eq!((f.upload(&job), f.upload(&job)), (Done::Finished, Done::Finished));
        refused.assert();
        assert!(f.edited.awake(&f.config.origin().unwrap()).is_some(), "reading goes on");
        f.edited.again(job.clone(), Duration::ZERO);
        f.edited.again(Job { tries: MAX_TRIES - 1, version: 1, ..job }, Duration::ZERO);
        assert_eq!(f.edited.queue.lock().unwrap().len(), 1, "a few times only");
    }

    #[test]
    fn the_queue_holds_the_last_of_each_and_takes_the_next_due() {
        let f = fixture();
        for name in ["a", "b"] { f.edited.offer(&f.photo, 0, 240, name); }
        f.edited.offer(&f.photo, 1, 240, "c");
        assert_eq!(f.edited.queue.lock().unwrap().iter().map(|j| j.name.clone()).collect::<Vec<_>>(), ["b", "c"]);
        for i in 0..MAX_JOBS as i64 { f.edited.offer(&f.photo, 2 + i, 240, "d"); }
        assert_eq!(f.edited.queue.lock().unwrap().len(), MAX_JOBS);
        f.edited.queue.lock().unwrap()[7].due = Instant::now();
        assert_eq!(f.edited.next(Duration::ZERO).unwrap().version, 9);
        f.edited.set_on(false);
        f.edited.offer(&f.photo, 0, 240, "a");
        assert!(f.edited.queue.lock().unwrap().is_empty(), "off: nothing waits");
    }

    const LIST: &str = "/api/v1/thumbnail/edited/changes";

    fn list(f: &mut Fixture, feed: &str, next: i64, room: bool, items: &str) -> mockito::Mock {
        f.server.mock("GET", LIST).match_query(mockito::Matcher::Any).with_status(200)
            .with_body(format!(r#"{{"feed":"{feed}","next":{next},"more":false,"room":{room},"items":[{items}]}}"#))
    }

    fn item(etag: &str) -> String {
        format!(r#"{{"seq":1,"path":"/photos/a & b.ARW","version":0,"etag":"\"{etag}\"","renderer":{RENDERER}}}"#)
    }

    impl Fixture {
        fn sync(&self) { self.edited.sync_offline(&self.config, &mut self.api(), || true).unwrap(); }
        fn away(&self) -> Option<Vec<u8>> { self.edited.offline(&self.config, &self.photo, 0, 240) }
    }

    #[test]
    fn copies_for_offline_browsing_follow_the_servers_list() {
        let mut f = fixture();
        f.config.sync_thumbnails = true;
        let (old, new) = (jpeg(300, 200), jpeg(360, 240));
        f.edited.adopt(&f.photo, 0, 240, &old, "\"rev-0\"");
        let listed = list(&mut f, "run", 1, true, &item("rev-1")).expect(2).create();
        let got = f.get(200, &new).expect(1).create();
        f.sync();
        assert_eq!(f.away().as_deref(), Some(&new[..]));
        assert_eq!(f.edited.thumbs.read_known(&f.photo, 0, 240).as_deref(), Some(&new[..]), "the older one here makes way");
        f.sync();
        got.assert(); // listed again, and had already
        listed.assert();
        // shown from it, the page's question is whether that one is current
        f.edited.thumbs.clear();
        let same = f.server.mock("GET", "/api/v1/thumbnail/edited").match_query(mockito::Matcher::Any)
            .match_header("if-none-match", "\"rev-1\"").with_status(304).expect(1).create();
        assert_eq!(f.ask(240, true), Answer::Current);
        same.assert();
        // it goes on from the last place, and from the start once they are cleared
        listed.remove();
        let place = |since: &str| mockito::Matcher::UrlEncoded("since".into(), since.into());
        let on = f.server.mock("GET", LIST).match_query(place("1")).with_status(500).expect(1).create();
        f.sync();
        on.assert();
        f.edited.offline.clear();
        let over = f.server.mock("GET", LIST).match_query(place("0")).with_status(500).expect(1).create();
        f.sync();
        over.assert();
        assert_eq!(f.away(), None);
        f.edited.set_on(false);
        f.sync();
        over.assert(); // not asked when sharing is off
    }

    #[test]
    fn an_offline_sync_keeps_its_place_until_a_page_is_done() {
        let mut f = fixture();
        f.config.sync_thumbnails = true;
        // one made here and not uploaded yet is newer than any the server has
        let job = f.make(240, &jpeg(330, 220));
        f.edited.note(&f.photo, 0, 240, &job.name, OURS);
        let listed = list(&mut f, "run", 1, true, &item("rev-1")).expect(2).create();
        let calls = std::cell::Cell::new(0);
        f.edited.sync_offline(&f.config, &mut f.api(), || { calls.set(calls.get() + 1); calls.get() < 2 }).unwrap();
        assert_eq!(f.away(), None, "stopped before the picture");
        let got = f.get(200, jpeg(360, 240)).expect(1).create();
        f.sync();
        got.assert();
        listed.assert();
        assert!(f.away().is_some());
        assert_eq!(f.edited.known(&f.photo, 0, 240).unwrap(), (job.name, Some(OURS.into())));
    }

    fn fill_one(f: &Fixture, fill: &mut fill::Fill, render: &dyn Fn(&Path, i64) -> Result<(), String>) -> Duration {
        f.edited.fill_with(&f.config, &f.config.origin().unwrap(), &mut f.api(), fill, render)
    }

    fn filling(f: &Fixture) -> fill::Fill {
        let mut fill = fill::Fill::default();
        f.edited.awake(&f.config.origin().unwrap());
        fill.begin(f.edited.health.lock().unwrap().epoch, vec![fill::Wanted {
            server_path: "/photos/a & b.ARW".into(), version: 0, seq: 1, failed: false }]);
        fill
    }

    #[test]
    fn an_idle_computer_makes_only_what_the_server_lacks() {
        let mut f = fixture();
        let _listed = list(&mut f, "run", 0, true, "").create();
        let made = std::cell::Cell::new(0);
        let has = f.get(304, "").match_header("if-none-match", "*").expect(1).create();
        let count = |_: &Path, _: i64| { made.set(made.get() + 1); Ok(()) };
        assert_eq!(fill_one(&f, &mut filling(&f), &count), Duration::ZERO);
        has.assert();
        assert_eq!(made.get(), 0);
        has.remove();
        let _missing = f.get(404, MISSING).create();
        let mut fill = filling(&f);
        assert_eq!(fill_one(&f, &mut fill, &count), Duration::ZERO);
        assert_eq!(made.get(), 1);
        assert!(fill_one(&f, &mut fill, &count) > Duration::from_secs(500), "then the catalog is left alone for a while");
        // the one here serves, if the engine vouched for it
        let job = f.make(240, &jpeg(360, 240));
        f.edited.rendered(&f.photo, 0, 240, &job.name, false);
        fill_one(&f, &mut filling(&f), &count);
        assert!(f.edited.queue.lock().unwrap().is_empty());
        f.edited.note(&f.photo, 0, 240, &job.name, OURS);
        fill_one(&f, &mut filling(&f), &count);
        assert_eq!((made.get(), f.edited.queue.lock().unwrap().len()), (1, 1));
        // a catalog that is behind: the edit is gone
        std::fs::remove_file(cache::sidecar(&f.photo, 0)).unwrap();
        fill_one(&f, &mut filling(&f), &count);
        assert_eq!(made.get(), 1);
    }

    #[test]
    fn filling_stops_at_a_full_server_and_tries_a_photo_twice() {
        let mut f = fixture();
        let none = |_: &Path, _: i64| -> Result<(), String> { panic!("nothing to make") };
        let full = list(&mut f, "run", 0, false, "").create();
        assert!(fill_one(&f, &mut filling(&f), &none) > Duration::from_secs(500));
        full.remove();
        let _room = list(&mut f, "run", 0, true, "").create();
        let _missing = f.get(404, MISSING).create();
        let tries = std::cell::Cell::new(0);
        let fails = |_: &Path, _: i64| { tries.set(tries.get() + 1); Err("busy".to_string()) };
        let mut fill = filling(&f);
        assert!(fill_one(&f, &mut fill, &fails) > Duration::from_secs(30));
        fill_one(&f, &mut fill, &fails);
        assert_eq!(tries.get(), 1, "not at once");
        fill.rested();
        assert_eq!(fill_one(&f, &mut fill, &fails), Duration::ZERO);
        assert_eq!(tries.get(), 2);
        assert!(fill_one(&f, &mut fill, &fails) > Duration::from_secs(500));
        // off, in use, or with uploads waiting: nothing is asked
        let mut fill = filling(&f);
        assert!(f.edited.fill_next(&mut fill, Duration::from_secs(900), &none) > Duration::from_secs(900), "off by default");
        f.edited.set_fill(true);
        assert_eq!(f.edited.fill_next(&mut fill, Duration::from_secs(20), &none), Duration::from_secs(100));
    }

    /// Against a real Immage Accelerator (verify/edited-thumbs-server.py starts
    /// one): a thumbnail goes up, comes down on another computer, and goes when
    /// the edit does.
    #[test]
    #[ignore = "needs a server: verify/edited-thumbs-server.py"]
    fn a_real_server_takes_serves_and_drops_them() {
        let var = |name: &str| std::env::var(name).unwrap();
        let root = PathBuf::from(var("IMMAGE_TEST_ACCELERATOR_FOLDER"));
        let config = morf_photo::Config {
            enabled: true, sync_thumbnails: false, url: var("IMMAGE_TEST_ACCELERATOR_URL"), server_path: "/".into(),
            local_path: "/".into(),
        };
        let photo = root.join("a & b.jpg");
        std::fs::write(&photo, jpeg(64, 48)).unwrap();
        let side = cache::sidecar(&photo, 0);
        std::fs::write(&side, xmp(&[module("exposure")])).unwrap();
        let computer = |name: &str| {
            let temp = tempfile::tempdir().unwrap();
            let cache = |name: &str| DiskCache::new(temp.path().join(name), u64::MAX, false);
            let edited = EditedThumbs::new(temp.path(), cache(name), cache("offline"));
            (temp, edited)
        };
        let ((_a, first), (_b, second)) = (computer("a"), computer("b"));
        let mut api = config.client(Some("test-key")).unwrap();
        assert_eq!(second.ask_with(&config, &mut api, &photo, 0, 240, true), Answer::None, "none yet, and the route is known");
        assert!(second.awake(&config.origin().unwrap()).is_some());
        let name = cache::thumb_name(&photo, 0, 240).unwrap();
        first.thumbs.write(&name, &jpeg(360, 240)).unwrap();
        first.thumbs.set_known(&photo, 0, 240, &name);
        let job = Job { photo: photo.clone(), version: 0, size: 240, name, tries: 0, due: Instant::now() };
        assert_eq!(first.upload_with(&config, &mut api, &job), Done::Finished);
        assert!(first.known(&photo, 0, 240).unwrap().1.unwrap().starts_with('"'), "taken");
        assert_eq!(first.ask_with(&config, &mut api, &photo, 0, 240, true), Answer::Current);
        let Answer::Jpeg(got) = second.ask_with(&config, &mut api, &photo, 0, 240, true) else { panic!("none came down") };
        assert_eq!(cache::jpeg_size(&got), Some((360, 240)));
        assert_eq!(second.ask_with(&config, &mut api, &photo, 0, 240, true), Answer::Current);
        // and to one that only syncs for offline browsing
        let (_c, third) = computer("c");
        let syncing = morf_photo::Config { sync_thumbnails: true, ..config.clone() };
        third.sync_offline(&syncing, &mut api, || true).unwrap();
        assert!(third.offline(&syncing, &photo, 0, 240).is_some());
        assert_eq!(third.ask_with(&syncing, &mut api, &photo, 0, 240, true), Answer::Current);
        assert_eq!(api.edited_thumbnail(&config.server_folder(&photo).unwrap(), 0, 240, RENDERER, Some("*")), EditedReply::Current);
        // the edit changes: neither copy is the photo's any more, nor is a late upload taken
        std::fs::write(&side, xmp(&[module("exposure"), module("sharpen")])).unwrap();
        assert_eq!(second.ask_with(&config, &mut api, &photo, 0, 240, true), Answer::None);
        assert_eq!(first.ask_with(&config, &mut api, &photo, 0, 240, true), Answer::None);
        let sent = api.put_edited_thumbnail(&EditedUpload {
            path: &config.server_folder(&photo).unwrap(), version: 0, renderer: RENDERER, sidecar: &"0".repeat(64), data: "-",
            size: std::fs::metadata(&photo).unwrap().len(), mtime: 0,
        }, &jpeg(360, 240));
        assert_eq!(sent, EditedStored::Changed);
    }
}
