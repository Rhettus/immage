// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Photobooks: a book is a plan in `<runtime>/books/<id>/book.json` (which photo
//! goes on which page, never a copy of a photo), with its earlier versions in
//! `versions/`. The app and `immage mcp` both change books through this module
//! only. Design and the review of its lock: notes/photobooks-design.md §3.
//!
//! A change names the revision it was made on. `write` takes the book's lock
//! (a file lock, tried for a short while, never held across anything else),
//! refuses a change made on an older revision, keeps the old file as a version,
//! and renames the new one in. Readers take no lock: they see the old file or
//! the new one. Lock order: one book lock at a time, never with the engine's
//! mutex, the settings lock or `instance.lock` held.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use specta::Type;
use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

pub const FORMAT: u32 = 1;
const LOCK_WAIT: Duration = Duration::from_secs(2);
const LOCK_POLL: Duration = Duration::from_millis(25);
/// versions kept besides those taken before an assistant's change
const KEEP_VERSIONS: usize = 40;
const DELETED: &str = ".deleted";
/// versions taken before an assistant's change are kept this long
const KEEP_ASSISTANT: Duration = Duration::from_secs(90 * 24 * 3600);

#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[serde(rename = "BookBinding")]
pub enum Binding {
    Hardcover,
    Layflat,
    Softcover,
    Zine,
}

impl Binding {
    pub fn name(self) -> &'static str {
        match self {
            Binding::Hardcover => "hardcover",
            Binding::Layflat => "layflat",
            Binding::Softcover => "softcover",
            Binding::Zine => "zine",
        }
    }
}

#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[serde(rename = "BookLayout")]
pub enum Layout {
    /// one photo to all edges
    Full,
    /// one photo filling the safe area: nothing near the trim or in the fold
    Safe,
    /// one photo, whole, with white space round it
    Border,
    /// two photos sharing the page
    Two,
    /// one large photo and two small
    Three,
    /// four photos in a grid of two by two
    Four,
    /// six photos in a grid, three across on a wide page
    Six,
    /// three photos overlapping like loose prints
    Collage,
    /// frames placed by hand (each slot's `frame`)
    Free,
    /// a short text
    Text,
    /// deliberate rest
    Blank,
}

impl Layout {
    /// The photos a page in this layout holds; a page placed by hand holds what it has.
    pub fn need(self) -> usize {
        match self {
            Layout::Full | Layout::Safe | Layout::Border => 1,
            Layout::Two => 2,
            Layout::Three | Layout::Collage => 3,
            Layout::Four => 4,
            Layout::Six => 6,
            Layout::Free | Layout::Text | Layout::Blank => 0,
        }
    }
}

/// How a photo meets its frame: filling it (cropped round its focus) or whole inside it.
#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[serde(rename = "BookFit")]
pub enum Fit {
    Fill,
    Whole,
}

/// The most photos a page placed by hand holds.
pub const MAX_FREE: usize = 12;

#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
#[serde(rename = "BookTextStyle")]
pub enum TextStyle {
    Classic,
    Modern,
    Quiet,
}

/// A photo on a page: an index into the book's photo table, and the centre of
/// interest in the photo's own frame (0..1), which a crop keeps in view.
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookSlot")]
pub struct Slot {
    #[serde(rename = "ref")]
    pub photo: u32,
    #[serde(default = "centre")]
    #[specta(type = [serde_json::Number; 2])]
    pub focus: [f32; 2],
    /// fill the frame or show the photo whole; none is the layout's own way
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<Fit>,
    /// where a page placed by hand has it: x, y, width, height in mm from the
    /// page's top left; the slots' order is the order they lie in, last on top
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<[serde_json::Number; 4]>)]
    pub frame: Option<[f32; 4]>,
}

impl Slot {
    pub fn new(photo: u32) -> Slot {
        Slot { photo, focus: centre(), fit: None, frame: None }
    }
}

fn centre() -> [f32; 2] {
    [0.5, 0.5]
}

#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookPage")]
pub struct Page {
    pub layout: Layout,
    #[serde(default)]
    pub photos: Vec<Slot>,
    #[serde(default)]
    pub text: String,
}

impl Page {
    pub fn blank() -> Page {
        Page { layout: Layout::Blank, photos: Vec::new(), text: String::new() }
    }
    pub fn photo(layout: Layout, photo: u32) -> Page {
        Page { layout, photos: vec![Slot::new(photo)], text: String::new() }
    }
}

/// Two facing pages, or one photo across both (`across`, then `pages` is null).
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookSpread")]
pub struct Spread {
    pub id: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub across: Option<Slot>,
    #[serde(default)]
    pub pages: Option<[Page; 2]>,
}

#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookCover")]
pub struct Cover {
    #[serde(default)]
    pub photo: Option<Slot>,
    /// "plain" or "photo"
    #[serde(default = "plain")]
    pub back: String,
    #[serde(default)]
    pub back_photo: Option<Slot>,
    #[serde(default = "yes")]
    pub spine_text: bool,
}

fn plain() -> String {
    "plain".into()
}
fn yes() -> bool {
    true
}

/// Where a book's photo is. Found by `asset` (the Library Index's id, kept
/// across renames and moves), then by path and version.
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookPhotoRef")]
pub struct PhotoRef {
    pub path: String,
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub asset: Option<i64>,
    /// the photo's size as edited, in pixels, when it was added; 0 when unknown
    #[serde(default)]
    pub w: u32,
    #[serde(default)]
    pub h: u32,
    /// what Immage measured of it (books_insight.rs); none until it was analysed
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub insight: Option<crate::books_insight::Insight>,
}

impl PhotoRef {
    /// Width over height as the photo shows. `w` and `h` come from the engine's
    /// `meta`, which gives the sensor's size before the camera's rotation, so a
    /// portrait frame can read as landscape there; the insight measured the
    /// rotated preview, so it decides which way up the photo is.
    pub fn aspect(&self) -> f32 {
        let a = if self.w > 0 && self.h > 0 { self.w as f32 / self.h as f32 } else { 1.5 };
        match self.insight.as_ref().map(|i| i.aspect) {
            Some(seen) if seen > 0.0 && (seen < 1.0) != (a < 1.0) && (a - 1.0).abs() > 0.02 => 1.0 / a,
            _ => a,
        }
    }
}

#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(rename = "BookCustomSize")]
pub struct CustomSize {
    #[specta(type = serde_json::Number)]
    pub width_mm: f32,
    #[specta(type = serde_json::Number)]
    pub height_mm: f32,
    #[serde(default)]
    #[specta(type = serde_json::Number)]
    pub bleed_mm: f32,
    #[serde(default)]
    pub separate_cover: bool,
}

#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
pub struct Book {
    pub format: u32,
    pub id: String,
    pub revision: u32,
    pub created: String,
    pub updated: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    pub binding: Binding,
    pub size: String,
    #[serde(default)]
    pub custom_size: Option<CustomSize>,
    #[serde(default = "classic")]
    pub text_style: TextStyle,
    /// Lift for print, 0..1; export only
    #[serde(default)]
    #[specta(type = serde_json::Number)]
    pub lift: f32,
    /// the paper the printer is asked for, by Blurb.com's name for it ("standard",
    /// "premium-matte", ...); empty: the binding's usual paper. A Blurb.com spine depends on it.
    #[serde(default)]
    pub paper: String,
    pub cover: Cover,
    /// page 1, alone on the right
    pub first: Page,
    pub spreads: Vec<Spread>,
    /// the last page, alone on the left
    pub last: Page,
    pub photos: Vec<PhotoRef>,
    #[serde(default)]
    pub pool: Vec<u32>,
    /// fields a newer Immage wrote, kept as they are
    #[serde(flatten)]
    #[specta(skip)]
    pub extra: Map<String, Value>,
}

fn classic() -> TextStyle {
    TextStyle::Classic
}

impl Book {
    /// Pages as a printer counts them; the cover is not one.
    pub fn page_count(&self) -> u32 {
        2 + 2 * self.spreads.len() as u32
    }

    /// The photo table index of `p`, added when it is not there yet.
    pub fn photo_index(&mut self, p: &PhotoRef) -> u32 {
        if let Some(i) = self.photos.iter().position(|q| q.path == p.path && q.version == p.version) {
            let q = &mut self.photos[i];
            if q.asset.is_none() {
                q.asset = p.asset;
            }
            if p.w > 0 && p.h > 0 {
                q.w = p.w;
                q.h = p.h;
            }
            if p.insight.is_some() {
                q.insight = p.insight.clone();
            }
            return i as u32;
        }
        self.photos.push(p.clone());
        (self.photos.len() - 1) as u32
    }

    /// Every slot in page order, with the page numbers it is on (two for a
    /// photo across a spread). The cover is page 0.
    pub fn slots(&self) -> Vec<(Vec<u32>, &Slot)> {
        let mut out = Vec::new();
        if let Some(s) = &self.cover.photo {
            out.push((vec![0], s));
        }
        for s in &self.first.photos {
            out.push((vec![1], s));
        }
        for (k, sp) in self.spreads.iter().enumerate() {
            let left = 2 + 2 * k as u32;
            if let Some(s) = &sp.across {
                out.push((vec![left, left + 1], s));
            }
            if let Some(pages) = &sp.pages {
                for (side, page) in pages.iter().enumerate() {
                    for s in &page.photos {
                        out.push((vec![left + side as u32], s));
                    }
                }
            }
        }
        let last = self.page_count();
        for s in &self.last.photos {
            out.push((vec![last], s));
        }
        out
    }

    /// Photos used on a page or the cover, by table index.
    pub fn used(&self) -> std::collections::BTreeSet<u32> {
        self.slots().into_iter().map(|(_, s)| s.photo).collect()
    }
}

/// A book in the Books view's grid.
#[derive(Serialize, Type, Clone, Debug)]
pub struct BookSummary {
    pub id: String,
    pub title: String,
    pub binding: Binding,
    pub size: String,
    pub pages: u32,
    pub updated: String,
    pub revision: u32,
    pub cover: Option<PhotoRef>,
    /// how many Must fix checks it has now
    pub must_fix: u32,
    /// the trimmed page, for the cover's shape
    #[specta(type = serde_json::Number)]
    pub width_mm: f32,
    #[specta(type = serde_json::Number)]
    pub height_mm: f32,
}

/// A book file that cannot be read: kept as it is, named so the user knows.
#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookDamagedBook")]
pub struct DamagedBook {
    pub id: String,
    pub error: String,
}

#[derive(Serialize, Type, Clone, Debug)]
pub struct BookList {
    pub books: Vec<BookSummary>,
    pub damaged: Vec<DamagedBook>,
}

#[derive(Serialize, Type, Clone, Debug)]
pub struct BookVersion {
    pub name: String,
    pub revision: u32,
    pub saved: String,
    /// taken before an assistant changed the book
    pub before_assistant: bool,
    pub label: String,
}

#[derive(Debug, PartialEq)]
pub enum WriteError {
    /// the book changed since the change was made on it
    Stale { current: u32 },
    /// another writer holds the book for longer than we wait
    Busy,
    Missing,
    Io(String),
}

impl std::fmt::Display for WriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WriteError::Stale { current } => {
                write!(f, "the book changed since it was read (now revision {current}); read it again and retry")
            }
            WriteError::Busy => write!(f, "the book is being saved by someone else; try again"),
            WriteError::Missing => write!(f, "no such book"),
            WriteError::Io(e) => write!(f, "{e}"),
        }
    }
}

pub struct Store {
    root: PathBuf,
}

/// RFC 3339 in UTC, to the second.
pub fn now_stamp() -> String {
    stamp(SystemTime::now())
}

fn stamp(t: SystemTime) -> String {
    let secs = t.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil from days (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

pub fn new_id(prefix: &str) -> String {
    let u = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &u[..10])
}

struct BookLock(#[allow(dead_code)] File);

impl Store {
    pub fn new(runtime: &Path) -> Store {
        Store { root: runtime.join("books") }
    }


    fn dir(&self, id: &str) -> Result<PathBuf, WriteError> {
        if !valid_id(id) {
            return Err(WriteError::Missing);
        }
        Ok(self.root.join(id))
    }

    fn lock(&self, dir: &Path) -> Result<BookLock, WriteError> {
        let path = dir.join(".lock");
        let file = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|e| WriteError::Io(format!("{}: {e}", path.display())))?;
        let deadline = Instant::now() + LOCK_WAIT;
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(BookLock(file)),
                Err(TryLockError::WouldBlock) if Instant::now() < deadline => std::thread::sleep(LOCK_POLL),
                Err(TryLockError::WouldBlock) => return Err(WriteError::Busy),
                // a file system without locks: go on unlocked, as instance_lock does
                Err(TryLockError::Error(_)) => return Ok(BookLock(file)),
            }
        }
    }

    pub fn read(&self, id: &str) -> Result<Book, String> {
        let dir = self.dir(id).map_err(|e| e.to_string())?;
        // no folder at all is no such book (a guessed id), not a failure to read one
        if dir.join(DELETED).exists() || !dir.exists() {
            return Err(WriteError::Missing.to_string());
        }
        read_file(&dir.join("book.json"))
    }

    /// A deleted book that `undelete` can still bring back, as it was.
    pub fn read_deleted(&self, id: &str) -> Result<Book, String> {
        let dir = self.dir(id).map_err(|e| e.to_string())?;
        if !dir.join(DELETED).exists() {
            return Err(WriteError::Missing.to_string());
        }
        read_file(&dir.join("book.json"))
    }

    /// The version named, as `restore` would put it back.
    pub fn read_version(&self, id: &str, name: &str) -> Result<Book, String> {
        let dir = self.dir(id).map_err(|e| e.to_string())?;
        if parse_version(name).is_none() {
            return Err(WriteError::Missing.to_string());
        }
        read_file(&dir.join("versions").join(name))
    }

    pub fn list(&self) -> BookList {
        let mut books = Vec::new();
        let mut damaged = Vec::new();
        let Ok(entries) = std::fs::read_dir(&self.root) else {
            return BookList { books, damaged };
        };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !valid_id(&name) || !e.path().is_dir() || e.path().join(DELETED).exists() {
                continue;
            }
            match read_file(&e.path().join("book.json")) {
                Ok(b) => {
                    let must_fix = crate::books_layout::checks(&b, &|_| true)
                        .iter()
                        .filter(|c| c.level == crate::books_layout::Level::MustFix)
                        .count() as u32;
                    let size = crate::books_layout::size_of(&b);
                    books.push(BookSummary {
                        width_mm: size.width_mm,
                        height_mm: size.height_mm,
                        id: b.id.clone(),
                        title: b.title.clone(),
                        binding: b.binding,
                        size: b.size.clone(),
                        pages: b.page_count(),
                        updated: b.updated.clone(),
                        revision: b.revision,
                        cover: b.cover.photo.as_ref().and_then(|s| b.photos.get(s.photo as usize).cloned()),
                        must_fix,
                    });
                }
                Err(error) if e.path().join("book.json").exists() => damaged.push(DamagedBook { id: name, error }),
                Err(_) => {}
            }
        }
        books.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.id.cmp(&b.id)));
        damaged.sort_by(|a, b| a.id.cmp(&b.id));
        BookList { books, damaged }
    }

    /// A new book, saved at once as revision 1.
    pub fn create(&self, mut book: Book) -> Result<Book, WriteError> {
        std::fs::create_dir_all(&self.root).map_err(|e| WriteError::Io(e.to_string()))?;
        book.id = new_id("b");
        let dir = self.root.join(&book.id);
        std::fs::create_dir(&dir).map_err(|e| WriteError::Io(e.to_string()))?;
        let _lock = self.lock(&dir)?;
        let now = now_stamp();
        book.format = FORMAT;
        book.revision = 1;
        book.created = now.clone();
        book.updated = now;
        write_atomic(&dir.join("book.json"), &to_bytes(&book)?)?;
        Ok(book)
    }

    /// `book` (made on `base`) in place of the saved one. The saved one is
    /// kept as a version, labelled `label`; `before_assistant` marks the
    /// version taken before an assistant's change, kept longer.
    pub fn write(&self, mut book: Book, base: u32, label: &str, before_assistant: bool) -> Result<Book, WriteError> {
        let dir = self.dir(&book.id)?;
        if !dir.join("book.json").exists() {
            return Err(WriteError::Missing);
        }
        let _lock = self.lock(&dir)?;
        if dir.join(DELETED).exists() {
            return Err(WriteError::Missing);
        }
        let bytes = std::fs::read(dir.join("book.json")).map_err(|e| WriteError::Io(e.to_string()))?;
        let saved: Book = serde_json::from_slice(&bytes).map_err(|e| WriteError::Io(e.to_string()))?;
        if saved.revision != base {
            return Err(WriteError::Stale { current: saved.revision });
        }
        let versions = dir.join("versions");
        std::fs::create_dir_all(&versions).map_err(|e| WriteError::Io(e.to_string()))?;
        let tag = if before_assistant { "a" } else { "u" };
        let label = label.replace(['\n', '\r'], " ");
        let mut v: Value = serde_json::from_slice(&bytes).map_err(|e| WriteError::Io(e.to_string()))?;
        if let Value::Object(m) = &mut v {
            m.insert("_version_label".into(), Value::String(label.chars().take(120).collect()));
        }
        let vbytes = serde_json::to_vec(&v).map_err(|e| WriteError::Io(e.to_string()))?;
        write_atomic(&versions.join(format!("{:08}-{tag}.json", saved.revision)), &vbytes)?;
        book.format = FORMAT;
        book.created = saved.created;
        book.revision = saved.revision + 1;
        book.updated = now_stamp();
        write_atomic(&dir.join("book.json"), &to_bytes(&book)?)?;
        prune_versions(&versions);
        Ok(book)
    }

    /// The current file of every book (not deleted), for a backup: (id, bytes).
    pub fn current_files(&self) -> Vec<(String, Vec<u8>)> {
        let mut out = Vec::new();
        for e in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let id = e.file_name().to_string_lossy().into_owned();
            if !valid_id(&id) || e.path().join(DELETED).exists() {
                continue;
            }
            if let Ok(bytes) = std::fs::read(e.path().join("book.json")) {
                out.push((id, bytes));
            }
        }
        out.sort();
        out
    }

    /// A book from a backup, under its own id: in place of the book there now
    /// (which is kept as a version, so the restore can be undone from
    /// Versions), or as a new book. A deleted book of that id comes back.
    pub fn put_restored(&self, mut book: Book) -> Result<Book, WriteError> {
        let dir = self.dir(&book.id)?;
        std::fs::create_dir_all(&dir).map_err(|e| WriteError::Io(e.to_string()))?;
        if dir.join("book.json").exists() {
            let current = {
                let _lock = self.lock(&dir)?;
                let _ = std::fs::remove_file(dir.join(DELETED));
                read_file(&dir.join("book.json")).map(|b| b.revision).ok()
            };
            if let Some(base) = current {
                return self.write(book, base, "before restoring a backup", false);
            }
        }
        let _lock = self.lock(&dir)?;
        let _ = std::fs::remove_file(dir.join(DELETED));
        book.format = FORMAT;
        book.revision = book.revision.max(1);
        write_atomic(&dir.join("book.json"), &to_bytes(&book)?)?;
        Ok(book)
    }

    /// A copy under a new id, revision 1, its own history empty.
    pub fn duplicate(&self, id: &str, title: &str) -> Result<Book, WriteError> {
        let mut book = self.read(id).map_err(WriteError::Io)?;
        book.title = title.to_string();
        let from = self.dir(id)?.join(crate::books_media::PHOTOS);
        let made = self.create(book)?;
        // the copy keeps the book's photos, so it stands alone as the first does; a copy
        // that cannot be made whole (a full disk) is not left behind half made
        let dir = self.dir(&made.id)?;
        let to = dir.join(crate::books_media::PHOTOS);
        let copied = match std::fs::read_dir(&from) {
            Ok(entries) => std::fs::create_dir_all(&to).and_then(|_| entries.flatten().try_for_each(|e| std::fs::copy(e.path(), to.join(e.file_name())).map(|_| ()))),
            Err(_) => Ok(()),
        };
        if let Err(e) = copied {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(WriteError::Io(e.to_string()));
        }
        Ok(made)
    }

    /// The folder a book's files are in, for its photos (books_media.rs).
    pub fn folder(&self, id: &str) -> Result<PathBuf, WriteError> {
        self.dir(id)
    }

    /// Marked deleted (a `.deleted` file written under the book's lock), so it
    /// can be brought back until Immage starts again (`empty_trash`). No folder
    /// is renamed: Windows refuses that while a file inside is open.
    pub fn delete(&self, id: &str) -> Result<(), WriteError> {
        let dir = self.dir(id)?;
        if !dir.join("book.json").exists() || dir.join(DELETED).exists() {
            return Err(WriteError::Missing);
        }
        let _lock = self.lock(&dir)?;
        write_atomic(&dir.join(DELETED), now_stamp().as_bytes())
    }

    /// The deleted books that can still come back with `undelete`: (id, title), newest first.
    pub fn deleted(&self) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for e in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            let id = e.file_name().to_string_lossy().into_owned();
            let Ok(when) = std::fs::read_to_string(e.path().join(DELETED)) else { continue };
            if !valid_id(&id) {
                continue;
            }
            if let Ok(b) = read_file(&e.path().join("book.json")) {
                out.push((when, id, b.title));
            }
        }
        out.sort_by(|a, b| b.0.cmp(&a.0));
        out.into_iter().map(|(_, id, title)| (id, title)).collect()
    }

    pub fn undelete(&self, id: &str) -> Result<(), WriteError> {
        let dir = self.dir(id)?;
        if !dir.join(DELETED).exists() {
            return Err(WriteError::Missing);
        }
        let _lock = self.lock(&dir)?;
        std::fs::remove_file(dir.join(DELETED)).map_err(|e| WriteError::Io(e.to_string()))
    }

    /// Books deleted in an earlier run go for good. Called once at startup,
    /// before anything else reads books.
    pub fn empty_trash(&self) {
        for e in std::fs::read_dir(&self.root).into_iter().flatten().flatten() {
            if e.path().join(DELETED).exists() {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }

    pub fn versions(&self, id: &str) -> Vec<BookVersion> {
        let Ok(dir) = self.dir(id) else { return Vec::new() };
        let mut out = Vec::new();
        for e in std::fs::read_dir(dir.join("versions")).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let Some((rev, tag)) = parse_version(&name) else { continue };
            let saved = e.metadata().and_then(|m| m.modified()).map(stamp).unwrap_or_default();
            let label = std::fs::read(e.path())
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| v.get("_version_label").and_then(|l| l.as_str()).map(str::to_string))
                .unwrap_or_default();
            out.push(BookVersion { name, revision: rev, saved, before_assistant: tag == 'a', label });
        }
        out.sort_by_key(|v| std::cmp::Reverse(v.revision));
        out
    }

    /// The version named, as a new revision on top: no version is lost.
    pub fn restore(&self, id: &str, name: &str, base: u32) -> Result<Book, WriteError> {
        let dir = self.dir(id)?;
        if parse_version(name).is_none() {
            return Err(WriteError::Missing);
        }
        let mut old = read_file(&dir.join("versions").join(name)).map_err(WriteError::Io)?;
        old.extra.remove("_version_label");
        old.id = id.to_string();
        let label = format!("Before restoring revision {}", old.revision);
        self.write(old, base, &label, false)
    }
}

fn parse_version(name: &str) -> Option<(u32, char)> {
    let stem = name.strip_suffix(".json")?;
    let (rev, tag) = stem.split_once('-')?;
    let tag = tag.chars().next()?;
    (rev.len() == 8 && (tag == 'a' || tag == 'u')).then_some(())?;
    Some((rev.parse().ok()?, tag))
}

fn prune_versions(dir: &Path) {
    let mut user: Vec<(u32, PathBuf)> = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let Some((rev, tag)) = parse_version(&name) else { continue };
        if tag == 'a' {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
            if old.is_some_and(|age| age > KEEP_ASSISTANT) {
                let _ = std::fs::remove_file(e.path());
            }
        } else {
            user.push((rev, e.path()));
        }
    }
    user.sort_by_key(|v| std::cmp::Reverse(v.0));
    for (_, path) in user.into_iter().skip(KEEP_VERSIONS) {
        let _ = std::fs::remove_file(path);
    }
}

fn read_file(path: &Path) -> Result<Book, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let book: Book = serde_json::from_slice(&bytes).map_err(|e| format!("cannot read the book: {e}"))?;
    if book.format > FORMAT {
        return Err(format!("made by a newer Immage (format {})", book.format));
    }
    Ok(book)
}

fn to_bytes(book: &Book) -> Result<Vec<u8>, WriteError> {
    serde_json::to_vec_pretty(book).map_err(|e| WriteError::Io(e.to_string()))
}

/// Written beside, flushed and renamed, so a crash leaves the old file or the
/// new one. On Windows a rename over a file a reader has open fails; it is
/// tried again for a moment (readers hold the file for one read).
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), WriteError> {
    use std::io::Write;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or_else(|| WriteError::Io("bad path".into()))?;
    let part = path.with_file_name(format!(".{name}.part"));
    let io = |e: std::io::Error| WriteError::Io(format!("{}: {e}", path.display()));
    {
        let mut f = File::create(&part).map_err(io)?;
        f.write_all(bytes).map_err(io)?;
        f.sync_all().map_err(io)?;
    }
    let mut tries = 0;
    loop {
        match std::fs::rename(&part, path) {
            Ok(()) => break,
            Err(e) if cfg!(windows) && tries < 20 => {
                let _ = e;
                tries += 1;
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                return Err(io(e));
            }
        }
    }
    #[cfg(unix)]
    if let Some(parent) = path.parent() {
        if let Ok(d) = File::open(parent) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn photo(i: u32, w: u32, h: u32) -> PhotoRef {
        PhotoRef { path: format!("/p/{i}.jpg"), version: 0, asset: None, w, h, insight: None }
    }

    #[test]
    fn a_portrait_frame_whose_sensor_size_reads_landscape_is_upright() {
        let mut p = photo(0, 7952, 5304);
        assert!((p.aspect() - 1.4992).abs() < 0.001);
        p.insight = Some(crate::books_insight::Insight { aspect: 0.667, ..Default::default() });
        assert!((p.aspect() - 5304.0 / 7952.0).abs() < 1e-6);
        p.insight = Some(crate::books_insight::Insight { aspect: 1.5, ..Default::default() });
        assert!((p.aspect() - 7952.0 / 5304.0).abs() < 1e-6);
    }

    pub(crate) fn sample() -> Book {
        crate::books_layout::first_draft("Test", Binding::Softcover, "any.8x10", &[photo(0, 600, 400), photo(1, 400, 600)])
    }

    #[test]
    fn stamp_is_rfc3339() {
        assert_eq!(stamp(SystemTime::UNIX_EPOCH), "1970-01-01T00:00:00Z");
        assert_eq!(stamp(SystemTime::UNIX_EPOCH + Duration::from_secs(1_798_329_600)), "2026-12-27T00:00:00Z");
    }

    #[test]
    fn create_read_write_and_stale() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let b = store.create(sample()).unwrap();
        assert_eq!(b.revision, 1);
        let mut c = store.read(&b.id).unwrap();
        c.title = "New".into();
        let c = store.write(c, 1, "rename", false).unwrap();
        assert_eq!(c.revision, 2);
        let mut d = store.read(&b.id).unwrap();
        d.title = "Late".into();
        assert_eq!(store.write(d, 1, "late", true), Err(WriteError::Stale { current: 2 }));
        assert_eq!(store.read(&b.id).unwrap().title, "New");
        assert_eq!(store.versions(&b.id).len(), 1);
    }

    #[test]
    fn restore_adds_a_revision() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let b = store.create(sample()).unwrap();
        let mut c = b.clone();
        c.title = "Two".into();
        store.write(c, 1, "t", false).unwrap();
        let v = store.versions(&b.id);
        let r = store.restore(&b.id, &v[0].name, 2).unwrap();
        assert_eq!((r.revision, r.title.as_str()), (3, "Test"));
        assert_eq!(store.versions(&b.id).len(), 2);
    }

    #[test]
    fn damaged_book_does_not_hide_others() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        store.create(sample()).unwrap();
        std::fs::create_dir_all(store.root.join("b-broken")).unwrap();
        std::fs::write(store.root.join("b-broken/book.json"), b"{ not json").unwrap();
        let list = store.list();
        assert_eq!(list.books.len(), 1);
        assert_eq!(list.damaged.len(), 1);
        assert_eq!(list.damaged[0].id, "b-broken");
        assert!(store.root.join("b-broken/book.json").exists());
    }

    #[test]
    fn unknown_fields_survive_a_rewrite() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let b = store.create(sample()).unwrap();
        let path = store.root.join(&b.id).join("book.json");
        let mut v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        v["future_field"] = Value::from(7);
        std::fs::write(&path, serde_json::to_vec(&v).unwrap()).unwrap();
        let c = store.read(&b.id).unwrap();
        store.write(c, 1, "x", false).unwrap();
        let v: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(v["future_field"], 7);
    }

    #[test]
    fn delete_and_undelete() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        let b = store.create(sample()).unwrap();
        store.delete(&b.id).unwrap();
        assert!(store.list().books.is_empty());
        store.undelete(&b.id).unwrap();
        assert_eq!(store.list().books.len(), 1);
        store.delete(&b.id).unwrap();
        store.empty_trash();
        assert!(store.undelete(&b.id).is_err());
    }

    #[test]
    fn ids_cannot_leave_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::new(dir.path());
        assert!(store.read("../x").is_err());
        assert!(store.delete("..").is_err());
        assert!(store.restore("b-1", "../../etc.json", 1).is_err());
    }
}
