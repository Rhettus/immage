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

use crate::{
    cache::{self, DiskCache},
    morf_photo::{self, EditedReply, EditedStored, EditedUpload},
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

// a save follows an edit by moments, and makes the thumbnail's name another
const SETTLE: Duration = Duration::from_secs(5);
const QUIET: Duration = Duration::from_secs(2);
const MAX_JOBS: usize = 500;
const MAX_TRIES: u32 = 3;
const RETRY: Duration = Duration::from_secs(10);
const UNREACHABLE_REST: Duration = Duration::from_secs(30);
const UNSUPPORTED_REST: Duration = Duration::from_secs(600);
const OURS: &str = "ok";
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
    on: AtomicBool,
    queue: Mutex<VecDeque<Job>>,
    added: Condvar,
    health: Mutex<Health>,
}

fn share_name(photo: &Path, version: i64, size: u32) -> String {
    format!("{}.share", cache::known_name(photo, version, size).trim_end_matches(".last"))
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
    pub(crate) fn new(runtime: &Path, thumbs: Arc<DiskCache>) -> Arc<Self> {
        let on = crate::settings::read_persisted(runtime)
            .and_then(|s| s.get(SETTING).map(|v| v != "false"))
            .unwrap_or(true);
        Arc::new(Self {
            runtime: runtime.to_path_buf(),
            thumbs,
            on: AtomicBool::new(on),
            queue: Mutex::default(),
            added: Condvar::new(),
            health: Mutex::default(),
        })
    }

    /// Starts the upload thread; it touches no file before its first upload.
    pub(crate) fn start(self: &Arc<Self>, quiet_for: impl Fn() -> Duration + Send + 'static) {
        let this = self.clone();
        let _ = std::thread::Builder::new().name("edited-thumbs".into()).spawn(move || loop {
            let job = this.next();
            while quiet_for() < QUIET {
                std::thread::sleep(Duration::from_millis(250));
            }
            if let Done::Again(wait) = this.upload(&job) {
                this.again(job, wait);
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
        let etag = here.as_ref().and_then(|(_, share)| share.as_deref()).filter(|s| s.starts_with('"'));
        match api.edited_thumbnail(&server_path, version, size, RENDERER, etag) {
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
                // named by what it is, not by stamps: nothing on the share was looked at
                let name = format!("shared-{}.jpg", morf_photo::sha256_hex(
                    &format!("{}\0{etag}", cache::known_name(photo, version, size))));
                if self.thumbs.write(&name, &jpeg).is_ok() {
                    self.thumbs.set_known(photo, version, size, &name);
                    self.note(photo, version, size, &name, &etag);
                }
                Answer::Jpeg(jpeg)
            }
        }
    }

    /// The engine rendered this thumbnail, now in the cache. `shareable`: of the
    /// edit in the sidecar, and with no file only this computer may have.
    pub(crate) fn rendered(&self, photo: &Path, version: i64, size: u32, name: &str, shareable: bool) {
        if shareable {
            self.note(photo, version, size, name, OURS);
            self.offer(photo, version, size, name);
        }
    }

    /// The thumbnail saved here was found current, and the server had none to
    /// give (the page asks it first). One the engine did not vouch for stays
    /// here: its name has the sidecar's stamps of when it was made, but the
    /// engine may have had an edit from before another computer's save.
    pub(crate) fn found_current(&self, photo: &Path, version: i64, size: u32) {
        if let Some((name, share)) = self.known(photo, version, size) {
            if share.is_some() && self.shares(photo) {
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

    fn next(&self) -> Job {
        let mut queue = self.queue.lock().unwrap();
        loop {
            let now = Instant::now();
            if let Some(at) = queue.iter().position(|j| j.due <= now) {
                return queue.remove(at).expect("a position in the queue");
            }
            queue = match queue.iter().map(|j| j.due).min() {
                Some(due) => self.added.wait_timeout(queue, due - now).unwrap().0,
                None => self.added.wait(queue).unwrap(),
            };
        }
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
        let edited = EditedThumbs::new(temp.path(), thumbs);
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
        assert_eq!(f.edited.known(&f.photo, 0, 240).unwrap().1, None, "so it is not offered when found current either");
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
        assert_eq!(f.edited.next().version, 9);
        f.edited.set_on(false);
        f.edited.offer(&f.photo, 0, 240, "a");
        assert!(f.edited.queue.lock().unwrap().is_empty(), "off: nothing waits");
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
            let edited = EditedThumbs::new(temp.path(), DiskCache::new(temp.path().join(name), u64::MAX, false));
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
