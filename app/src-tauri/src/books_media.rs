// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A book's own copies of its photos, as edited, in `<book>/photos/`, so a
//! book stands alone: it opens, turns and prints after an original is
//! deleted or its drive is away. Each photo has a screen copy (`<key>-s.jpg`,
//! `SCREEN_PX` on its long edge, what the editor shows) and a print copy
//! (`<key>.jpg`, big enough for its largest place in the book at 300 ppi),
//! with `<key>.json` saying which state of the original they were made from.
//! While the original can be read, a copy follows its edits; when it can't,
//! the copy is kept as it is. The engine draws the copies on one background
//! thread, screen copies of the whole book first; `book-media` events tell
//! the editor as each one lands.

use crate::books::{Book, PhotoRef, Store};
use crate::books_layout::{self, Geometry};
use crate::books_render;
use crate::engine::Tagged;
use crate::frame_output::FrameOutput;
use image::RgbImage;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use specta::Type;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

pub const PHOTOS: &str = "photos";
/// The screen copy's long edge: a photo across a spread on a large display.
pub const SCREEN_PX: u32 = 2048;
const MIN_PRINT: u32 = 2400;
const MAX_PRINT: u32 = 7200;
const PRINT_STEP: u32 = 600;
const PRINT_PX_PER_MM: f32 = 300.0 / 25.4;

/// Which state of the original a photo's copies were made from.
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
struct Meta {
    /// `cache::edit_stamp` of the original (file and sidecar) when copied
    source: String,
    /// the long edge the print copy was asked for; 0 when there is none
    print: u32,
}

#[derive(Serialize, Type, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
#[serde(rename = "BookMediaState")]
pub enum MediaState {
    /// the copy is the original as it is now
    Saved,
    /// the original can be read and its copy is being made or brought up to date
    Saving,
    /// the original can't be read now; the book uses its copy
    Offline,
    /// no copy, and the original can't be read
    Missing,
}

/// A photo's copy, as the editor needs it.
#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookMedia")]
pub struct Media {
    pub state: MediaState,
    /// the copy's name in the book; empty when there is no screen copy yet
    pub key: String,
    /// changes whenever the screen copy does
    pub stamp: String,
}

/// A photo's name in its book: the same photo and version, the same name.
pub fn key(p: &PhotoRef) -> String {
    let h = Sha256::digest(format!("{}\0{}", p.path, p.version).as_bytes());
    h.iter().take(10).map(|b| format!("{b:02x}")).collect()
}

fn screen_file(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{key}-s.jpg"))
}

fn print_file(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{key}.jpg"))
}

fn read_meta(dir: &Path, key: &str) -> Option<Meta> {
    serde_json::from_slice(&std::fs::read(dir.join(format!("{key}.json"))).ok()?).ok()
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("part");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

/// The long edge each photo's print copy should have: its largest place in
/// the book at 300 ppi, in steps, so small layout changes ask for nothing new.
pub fn print_need(geo: &Geometry) -> HashMap<u32, u32> {
    let pages: Vec<u32> = geo.pages.iter().map(|p| p.number).collect();
    books_render::needs(geo, &pages, PRINT_PX_PER_MM)
        .into_iter()
        .map(|(p, px)| (p, (px.div_ceil(PRINT_STEP) * PRINT_STEP).clamp(MIN_PRINT, MAX_PRINT)))
        .collect()
}

/// Each of the book's photos: its copy and whether the original can be read
/// (`present`, from `books_cmds::presence`).
pub fn states(folder: &Path, book: &Book, present: &[bool]) -> Vec<Media> {
    let dir = folder.join(PHOTOS);
    book.photos
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let k = key(p);
            let meta = read_meta(&dir, &k);
            let have = meta.is_some() && screen_file(&dir, &k).is_file();
            let stamp = meta.as_ref().filter(|_| have).map(|m| m.source.clone()).unwrap_or_default();
            let state = match (present.get(i).copied().unwrap_or(false), have) {
                (true, true) if crate::cache::edit_stamp(Path::new(&p.path), i64::from(p.version)).as_deref() == Some(stamp.as_str()) => MediaState::Saved,
                (true, _) => MediaState::Saving,
                (false, true) => MediaState::Offline,
                (false, false) => MediaState::Missing,
            };
            Media { state, key: if have { k } else { String::new() }, stamp }
        })
        .collect()
}

/// A copy's bytes: the screen copy, or the print copy (the screen copy when
/// there is no print copy yet).
pub fn read(folder: &Path, key: &str, print: bool) -> Option<Vec<u8>> {
    if key.is_empty() || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let dir = folder.join(PHOTOS);
    if print {
        if let Ok(b) = std::fs::read(print_file(&dir, key)) {
            return Some(b);
        }
    }
    std::fs::read(screen_file(&dir, key)).ok()
}

/// The copy to draw a photo from at `need` px on its long edge, and a name
/// for what it holds: the screen copy when that is enough, else a print copy
/// big enough. None means the engine should draw it from the original, which
/// can be read (`present`); with the original away, the best copy there is.
pub fn pick(folder: &Path, p: &PhotoRef, need: u32, present: bool) -> Option<(String, PathBuf)> {
    let dir = folder.join(PHOTOS);
    let k = key(p);
    let meta = read_meta(&dir, &k)?;
    let (screen, print) = (screen_file(&dir, &k), print_file(&dir, &k));
    let tag = |f: &str| format!("{}:{}:{}", meta.source, f, meta.print);
    if need <= SCREEN_PX && screen.is_file() {
        return Some((tag("s"), screen));
    }
    if print.is_file() && (meta.print * 10 >= need * 9 || !present) {
        return Some((tag("p"), print));
    }
    (!present && screen.is_file()).then(|| (tag("s"), screen))
}

/// A copy chosen by `pick`, decoded.
pub fn load(file: &Path) -> Option<RgbImage> {
    image::load_from_memory(&std::fs::read(file).ok()?).ok().map(|i| i.to_rgb8())
}

/// The photo as edited, `size` px on its long edge, drawn by the engine; and
/// whether the photo changed while it was drawn.
pub fn engine_render(tagged: &Tagged, frames: &FrameOutput, path: &str, version: i64, size: u32, foreground: bool) -> Option<(RgbImage, bool)> {
    let tag = tagged.tag();
    let out = frames.path(&format!("book-photo-{tag}.rgba"));
    let imgid = tagged.cached_photo(path, version);
    let reply = tagged.request(tag, json!({ "cmd": "thumb", "imgid": imgid, "size": size, "foreground": foreground, "path": path, "out": out }));
    let bytes = FrameOutput::read(&out);
    frames.remove(&out);
    let (reply, bytes) = (reply.ok()?, bytes.ok()?);
    let img = if reply["encoding"].as_str() == Some("jpeg") {
        image::load_from_memory(&bytes).ok()?.to_rgb8()
    } else {
        let (w, h) = (reply["width"].as_u64()? as u32, reply["height"].as_u64()? as u32);
        let rgb: Vec<u8> = bytes.as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[1], p[2]]).collect();
        RgbImage::from_raw(w, h, rgb)?
    };
    Some((img, reply["stale"].as_bool().unwrap_or(false)))
}

fn jpeg(img: &RgbImage, quality: u8) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality).encode_image(img).ok()?;
    Some(out)
}

/// The photos the book or any of its kept versions names: their copies stay,
/// so Undo and earlier versions keep their photos.
fn referenced(folder: &Path, book: &Book) -> BTreeSet<String> {
    let mut keys: BTreeSet<String> = book.photos.iter().map(key).collect();
    for e in std::fs::read_dir(folder.join("versions")).into_iter().flatten().flatten() {
        if let Ok(v) = std::fs::read(e.path()).map_err(|_| ()).and_then(|b| serde_json::from_slice::<Book>(&b).map_err(|_| ())) {
            keys.extend(v.photos.iter().map(key));
        }
    }
    keys
}

/// The photos that get a copy: those on a page and those kept with the book to
/// bring in. A smart draft's table also holds every photo it left out (so the
/// book can say why), and copying those would mean hundreds of photos nobody placed.
pub fn wanted(book: &Book) -> BTreeSet<u32> {
    let mut w = book.used();
    w.extend(book.pool.iter().copied());
    w
}

/// What one round of work does for a photo.
#[derive(Debug, PartialEq)]
enum Work {
    Screen,
    Print(u32),
}

fn next_work(meta: Option<&Meta>, has_screen: bool, has_print: bool, now: &str, need: u32) -> Option<Work> {
    match meta {
        Some(m) if m.source == now && has_screen => (need > 0 && (!has_print || m.print < need)).then_some(Work::Print(need)),
        _ => Some(Work::Screen),
    }
}

/// Brings one book's copies up to date. `emit` is called after each copy
/// lands; `stop` is asked between photos.
pub fn sync(store: &Store, id: &str, tagged: &Tagged, frames: &FrameOutput, emit: &dyn Fn(), stop: &dyn Fn() -> bool) -> Result<(), String> {
    let folder = store.folder(id).map_err(|e| e.to_string())?;
    let dir = folder.join(PHOTOS);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // screen copies of every photo first, then print copies
    for pass in 0..2 {
        let book = store.read(id)?;
        let present = crate::books_cmds::presence(&book);
        let need = print_need(&books_layout::geometry(&book));
        let wanted = wanted(&book);
        for (i, p) in book.photos.iter().enumerate() {
            if stop() {
                return Ok(());
            }
            if !present[i] || !wanted.contains(&(i as u32)) {
                continue;
            }
            let path = Path::new(&p.path);
            let Some(now) = crate::cache::edit_stamp(path, i64::from(p.version)) else { continue };
            let k = key(p);
            let meta = read_meta(&dir, &k);
            let work = next_work(meta.as_ref(), screen_file(&dir, &k).is_file(), print_file(&dir, &k).is_file(), &now,
                                 need.get(&(i as u32)).copied().unwrap_or(0));
            match work {
                Some(Work::Screen) => {
                    let Some((img, stale)) = engine_render(tagged, frames, &p.path, i64::from(p.version), SCREEN_PX, false) else { continue };
                    let Some(bytes) = jpeg(&img, 90) else { continue };
                    // an old print copy is of the photo as it was
                    let _ = std::fs::remove_file(print_file(&dir, &k));
                    write_atomic(&screen_file(&dir, &k), &bytes).map_err(|e| e.to_string())?;
                    let source = if stale { String::new() } else { now };
                    let m = Meta { source, print: 0 };
                    write_atomic(&dir.join(format!("{k}.json")), &serde_json::to_vec(&m).unwrap_or_default()).map_err(|e| e.to_string())?;
                    emit();
                }
                Some(Work::Print(px)) if pass == 1 => {
                    let Some((img, stale)) = engine_render(tagged, frames, &p.path, i64::from(p.version), px, false) else { continue };
                    if stale {
                        continue;
                    }
                    let Some(bytes) = jpeg(&img, 94) else { continue };
                    write_atomic(&print_file(&dir, &k), &bytes).map_err(|e| e.to_string())?;
                    let m = Meta { source: now, print: px };
                    write_atomic(&dir.join(format!("{k}.json")), &serde_json::to_vec(&m).unwrap_or_default()).map_err(|e| e.to_string())?;
                    emit();
                }
                _ => {}
            }
        }
    }
    // copies no version of the book names any more
    let book = store.read(id)?;
    let keep = referenced(&folder, &book);
    for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let k = name.split(['-', '.']).next().unwrap_or_default();
        if !keep.contains(k) {
            let _ = std::fs::remove_file(e.path());
        }
    }
    Ok(())
}

struct Worker {
    queue: Mutex<VecDeque<String>>,
    wake: Condvar,
}

fn worker() -> &'static Worker {
    static W: OnceLock<Worker> = OnceLock::new();
    W.get_or_init(|| Worker { queue: Mutex::new(VecDeque::new()), wake: Condvar::new() })
}

#[derive(Serialize, Clone)]
struct Event {
    id: String,
}

/// Asks for a book's copies to be brought up to date, on the one background
/// thread (started on first need). A book already waiting is not added twice.
pub fn request(app: &AppHandle, runtime: &Path, tagged: &Tagged, frames: &std::sync::Arc<FrameOutput>, id: &str) {
    static STARTED: OnceLock<()> = OnceLock::new();
    let w = worker();
    {
        let mut q = w.queue.lock().unwrap_or_else(|e| e.into_inner());
        if !q.iter().any(|x| x == id) {
            q.push_back(id.to_string());
        }
    }
    w.wake.notify_one();
    STARTED.get_or_init(|| {
        let (app, store, tagged, frames) = (app.clone(), Store::new(runtime), tagged.clone(), frames.clone());
        let _ = std::thread::Builder::new().name("book-photos".into()).spawn(move || loop {
            let id = {
                let mut q = worker().queue.lock().unwrap_or_else(|e| e.into_inner());
                while q.is_empty() {
                    q = worker().wake.wait(q).unwrap_or_else(|e| e.into_inner());
                }
                q.pop_front().unwrap_or_default()
            };
            let emit = || {
                let _ = app.emit("book-media", Event { id: id.clone() });
            };
            // another book asked for meanwhile goes first; this one is asked for again when shown
            let stop = || worker().queue.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|x| *x != id);
            if let Err(e) = sync(&store, &id, &tagged, &frames, &emit, &stop) {
                eprintln!("book photos {id}: {e}");
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_follows_its_original() {
        let m = |source: &str, print| Meta { source: source.into(), print };
        // nothing yet, or the original changed: the screen copy first
        assert_eq!(next_work(None, false, false, "a", 3000), Some(Work::Screen));
        assert_eq!(next_work(Some(&m("a", 3000)), true, true, "b", 3000), Some(Work::Screen));
        // current: a print copy when there is none or it is too small
        assert_eq!(next_work(Some(&m("a", 0)), true, false, "a", 3000), Some(Work::Print(3000)));
        assert_eq!(next_work(Some(&m("a", 2400)), true, true, "a", 3000), Some(Work::Print(3000)));
        assert_eq!(next_work(Some(&m("a", 3600)), true, true, "a", 3000), None);
        // a photo the book does not show needs no print copy
        assert_eq!(next_work(Some(&m("a", 0)), true, false, "a", 0), None);
    }

    #[test]
    fn keys_are_stable_and_plain() {
        let p = PhotoRef { path: "/x/a.jpg".into(), version: 0, asset: None, w: 1, h: 1, insight: None };
        let q = PhotoRef { version: 1, ..p.clone() };
        assert_eq!(key(&p), key(&p.clone()));
        assert_ne!(key(&p), key(&q));
        assert!(key(&p).bytes().all(|b| b.is_ascii_hexdigit()) && key(&p).len() == 20);
    }

    #[test]
    fn a_book_reads_its_copies_when_the_original_is_gone() {
        let dir = std::env::temp_dir().join(format!("immage-book-media-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let photos = dir.join(PHOTOS);
        std::fs::create_dir_all(&photos).unwrap();
        let p = PhotoRef { path: dir.join("gone.jpg").to_string_lossy().into(), version: 0, asset: None, w: 3, h: 2, insight: None };
        let mut book = books_layout::first_draft("t", crate::books::Binding::Hardcover, books_layout::DEFAULT_SIZE, std::slice::from_ref(&p));
        book.id = "b-test".into();
        assert_eq!(states(&dir, &book, &[false])[0].state, MediaState::Missing);
        let k = key(&p);
        let img = RgbImage::from_pixel(30, 20, image::Rgb([200, 10, 10]));
        std::fs::write(screen_file(&photos, &k), jpeg(&img, 90).unwrap()).unwrap();
        std::fs::write(photos.join(format!("{k}.json")), serde_json::to_vec(&Meta { source: "s".into(), print: 0 }).unwrap()).unwrap();
        let s = &states(&dir, &book, &[false])[0];
        assert_eq!((s.state, s.key.as_str(), s.stamp.as_str()), (MediaState::Offline, k.as_str(), "s"));
        let (_, f) = pick(&dir, &p, 5000, false).unwrap();
        assert_eq!(load(&f).map(|i| i.width()), Some(30));
        // with the original there, a big page asks the engine instead of enlarging a small copy
        assert!(pick(&dir, &p, 5000, true).is_none() && pick(&dir, &p, 1000, true).is_some());
        assert!(read(&dir, &k, true).is_some() && read(&dir, "../x", false).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
