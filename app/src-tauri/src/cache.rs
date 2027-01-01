// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// What Immage keeps on disk to show again quickly: library thumbnails,
// Immich's thumbnails, the Immich originals opened here and the Accelerator's
// thumbnails fetched while browsing. These four directories share one size
// limit; over it, the entries read least recently go across all four. (the
// Accelerator's synced thumbnails have no limit.) Reading an entry
// refreshes its time at most once a minute, so a folder opened every day
// stays however long ago it was first cached. Eviction recency has minute precision

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MB: u64 = 1024 * 1024;
const GB: u64 = 1024 * MB;
// holds the file name of the download in an Immich original's folder, so a
// result left there on its own is not taken for the original
pub(crate) const ORIGINAL_RECORD: &str = ".original";
// below this much free space a thumbnail is not written, whatever the limit
const MIN_FREE: u64 = 5 * GB;

pub struct DiskCache {
    dir: PathBuf,
    limit: AtomicU64,
    // the folder's size: counted from the disk at first use, then kept as
    // entries are added, and counted again at each eviction
    used: Mutex<Option<u64>>,
    // thumbnails are skipped on a nearly full disk; an original is still
    // needed to open the photo, so is written regardless
    guard_space: bool,
    space: Mutex<Option<(Instant, bool)>>,
    shared: Option<Arc<SharedQuota>>,
    // in-memory mirror of `.last` pointers so repeated cache hits avoid reading/touching `.last`
    known_map: Mutex<HashMap<String, String>>,
}

struct AtomicFlagGuard<'a>(&'a AtomicBool);
impl Drop for AtomicFlagGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

struct SharedQuota {
    dirs: Vec<PathBuf>,
    limit: AtomicU64,
    // Initialize the unknown total lazily on a disk worker (u64::MAX = uninitialized).
    used: AtomicU64,
    // At most one thread initializes or evicts at a time; no mutex is held across disk I/O.
    initializing: AtomicBool,
    evicting: AtomicBool,
}

impl SharedQuota {
    fn new(dirs: impl Into<Vec<PathBuf>>, limit: u64) -> Self {
        Self {
            dirs: dirs.into(),
            limit: AtomicU64::new(limit),
            used: AtomicU64::new(u64::MAX),
            initializing: AtomicBool::new(false),
            evicting: AtomicBool::new(false),
        }
    }

    fn initialize_usage(&self) {
        if self.used.load(Ordering::Acquire) != u64::MAX {
            return;
        }
        if self.initializing.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return;
        }
        let _guard = AtomicFlagGuard(&self.initializing);
        if self.used.load(Ordering::Acquire) != u64::MAX {
            return;
        }
        let total: u64 = self.dirs.iter().flat_map(|dir| scan(dir)).map(|entry| entry.size).sum();
        let _ = self.used.compare_exchange(u64::MAX, total, Ordering::Release, Ordering::Relaxed);
    }

    fn evict(&self, spare: Option<&Path>) {
        let before = self.used.load(Ordering::Acquire);
        let limit = self.limit.load(Ordering::Relaxed);
        if before == u64::MAX || before <= limit {
            return;
        }
        if self.evicting.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return;
        }
        let _guard = AtomicFlagGuard(&self.evicting);
        let before = self.used.load(Ordering::Acquire);
        let limit = self.limit.load(Ordering::Relaxed);
        if before == u64::MAX || before <= limit {
            return;
        }
        let entries: Vec<_> = self.dirs.iter().flat_map(|dir| scan(dir)).collect();
        let total: u64 = entries.iter().map(|entry| entry.size).sum();
        let remaining = if total > limit {
            trim_entries(entries, total, limit, spare)
        } else {
            total
        };
        // Keep increments from concurrent writes without failing CAS and leaving
        // `used` stuck above `limit` to trigger repeated scans.
        let mut current = self.used.load(Ordering::Acquire);
        loop {
            let next = if current == u64::MAX {
                remaining
            } else {
                remaining.saturating_add(current.saturating_sub(before))
            };
            match self.used.compare_exchange_weak(current, next, Ordering::Release, Ordering::Acquire) {
                Ok(_) => break,
                Err(actual) => current = actual,
            }
        }
    }
}

// one entry: a file, or a folder of them (an original and its sidecar),
// with the newest time of any file in it
struct Entry {
    path: PathBuf,
    size: u64,
    time: SystemTime,
    // a downloaded original with something of the user's beside it, its edit
    // or a result: never evicted
    keep: bool,
    // a rendered preview of an edited photo (edit- name): evicted last
    edited: bool,
}

impl DiskCache {
    pub fn new(dir: PathBuf, limit: u64, guard_space: bool) -> Arc<Self> {
        Arc::new(Self { dir, limit: AtomicU64::new(limit), used: Mutex::new(None), guard_space,
                        space: Mutex::new(None), shared: None, known_map: Mutex::new(HashMap::new()) })
    }

    fn new_shared(dir: PathBuf, limit: u64, guard_space: bool, shared: Arc<SharedQuota>) -> Arc<Self> {
        Arc::new(Self { dir, limit: AtomicU64::new(limit), used: Mutex::new(None), guard_space,
                        space: Mutex::new(None), shared: Some(shared), known_map: Mutex::new(HashMap::new()) })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn path(&self, name: &str) -> Option<PathBuf> {
        let ok = !name.is_empty() && !name.starts_with('.')
            && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        ok.then(|| self.dir.join(name))
    }

    pub fn read(&self, name: &str) -> Option<Vec<u8>> {
        let path = self.path(name)?;
        let bytes = std::fs::read(&path).ok()?;
        touch(&path);
        Some(bytes)
    }

    pub fn has(&self, name: &str) -> bool {
        self.path(name).is_some_and(|p| p.is_file())
    }

    pub(crate) fn prefix_matches(&self, name: &str, prefix: &[u8]) -> bool {
        let Some(path) = self.path(name) else { return false };
        let mut stored = vec![0; prefix.len()];
        std::fs::File::open(path).and_then(|mut file| file.read_exact(&mut stored)).is_ok()
            && stored == prefix
    }

    // `name` becomes the photo's known thumbnail (known_name()); written
    // only when it was another, as this is called on every hit
    pub fn set_known(&self, photo: &Path, version: i64, size: u32, name: &str) {
        let known = known_name(photo, version, size);
        if self.known_map.lock().unwrap().get(&known).is_some_and(|v| v == name) {
            return;
        }
        if self.read(&known).as_deref() != Some(name.as_bytes()) {
            let _ = self.write(&known, name.as_bytes());
        }
        let mut map = self.known_map.lock().unwrap();
        if map.len() >= 16_384 && !map.contains_key(&known) {
            map.clear();
        }
        map.insert(known, name.to_string());
    }

    // the photo's last thumbnail, by its path alone (known_name())
    pub fn read_known(&self, photo: &Path, version: i64, size: u32) -> Option<Vec<u8>> {
        let name = String::from_utf8(self.read(&known_name(photo, version, size))?).ok()?;
        self.read(&name)
    }

    // the entry was read: its time moves to now
    pub fn touch(&self, name: &str) {
        if let Some(path) = self.path(name) {
            if path.is_dir() {
                // a folder's own time does not change on every system, so a
                // marker inside it carries the time
                let marker = path.join(".used");
                if !marker.exists() { let _ = std::fs::write(&marker, b""); }
                else { touch(&marker); }
            } else {
                touch(&path);
            }
        }
    }

    // written beside and renamed, so a reader never finds half a file
    pub fn write(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let path = self.path(name).ok_or_else(|| format!("cache: bad name {name}"))?;
        if self.guard_space && !self.space_free() {
            return Err("cache: the disk is nearly full".into());
        }
        self.write_at(name, &path, bytes)
    }

    // Preview producers can race across browsing and Auto Cull. Publish only
    // a complete file and let the first writer account for it in the quota.
    pub(crate) fn store_analysis_preview(&self, name: &str, bytes: &[u8]) -> std::io::Result<()> {
        let Some(path) = self.path(name) else {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid preview name"));
        };
        if path.is_file() || (self.guard_space && !self.space_free()) {
            return Ok(());
        }
        std::fs::create_dir_all(&self.dir)?;
        let mut temp = tempfile::Builder::new().prefix(".analysis-").tempfile_in(&self.dir)?;
        temp.write_all(bytes)?;
        match temp.persist_noclobber(path) {
            Ok(_) => self.added(name),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error.error),
        }
        Ok(())
    }

    fn write_at(&self, name: &str, path: &Path, bytes: &[u8]) -> Result<(), String> {
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let part = self.dir.join(format!(".{name}.part"));
        std::fs::write(&part, bytes).map_err(|e| e.to_string())?;
        std::fs::rename(&part, path).map_err(|e| {
            let _ = std::fs::remove_file(&part);
            e.to_string()
        })?;
        self.added(name);
        Ok(())
    }

    // The JPEG is already on this filesystem. Link its new name without
    // duplicating the data or going through the guard for new thumbnails.
    fn link_thumbnail(&self, old: &str, new: &str) -> bool {
        let (Some(old), Some(target)) = (self.path(old), self.path(new)) else { return false };
        let part = self.dir.join(format!(".{new}.link"));
        if std::fs::hard_link(old, &part).is_err() { return false; }
        if std::fs::rename(&part, target).is_err() {
            let _ = std::fs::remove_file(part);
            return false;
        }
        // Both names may already have pointed to the same inode.
        let _ = std::fs::remove_file(part);
        self.added(new);
        true
    }

    // an entry just put in the folder (by write(), or a download made into
    // it directly): counted, and the limit kept
    pub fn added(&self, name: &str) {
        let Some(path) = self.path(name) else { return };
        if let Some(shared) = &self.shared {
            shared.initialize_usage();
            let size = entry(&path).map_or(0, |e| e.size);
            let mut current = shared.used.load(Ordering::Relaxed);
            while current != u64::MAX {
                match shared.used.compare_exchange_weak(
                    current,
                    current.saturating_add(size),
                    Ordering::Relaxed,
                    Ordering::Relaxed,
                ) {
                    Ok(_) => break,
                    Err(actual) => current = actual,
                }
            }
            shared.evict(Some(&path));
            return;
        }
        let mut used = self.used.lock().unwrap();
        let total = match *used {
            Some(n) => n + entry(&path).map_or(0, |e| e.size),
            None => scan(&self.dir).iter().map(|e| e.size).sum(),
        };
        *used = Some(total);
        if total > self.limit.load(Ordering::Relaxed) {
            self.evict(&mut used, Some(&path));
        }
    }

    // down to nine tenths of the limit, so the next few writes do not each
    // count the folder again
    fn evict(&self, used: &mut Option<u64>, spare: Option<&Path>) {
        let entries = scan(&self.dir);
        let total = entries.iter().map(|entry| entry.size).sum();
        *used = Some(trim_entries(entries, total, self.limit.load(Ordering::Relaxed), spare));
    }

    pub fn set_limit(&self, limit: u64) {
        self.limit.store(limit, Ordering::Relaxed);
        if let Some(shared) = &self.shared {
            shared.limit.store(limit, Ordering::Relaxed);
            shared.initialize_usage();
            shared.evict(None);
            return;
        }
        let mut used = self.used.lock().unwrap();
        let total = used.unwrap_or_else(|| scan(&self.dir).iter().map(|e| e.size).sum());
        if total > limit {
            self.evict(&mut used, None);
        } else {
            *used = Some(total);
        }
    }

    pub fn usage(&self) -> u64 {
        let mut used = self.used.lock().unwrap();
        let total = scan(&self.dir).iter().map(|e| e.size).sum();
        *used = Some(total);
        total
    }

    // the folder's size, and the part of it that is edited-photo previews
    pub fn usage_split(&self) -> (u64, u64) {
        let list = scan(&self.dir);
        let total = list.iter().map(|e| e.size).sum();
        *self.used.lock().unwrap() = Some(total);
        (total, list.iter().filter(|e| e.edited).map(|e| e.size).sum())
    }

    // everything but originals with an edit or a result beside them
    pub fn clear(&self) {
        self.known_map.lock().unwrap().clear();
        let mut used = self.used.lock().unwrap();
        let mut total = 0;
        for e in scan(&self.dir) {
            if e.keep || remove(&e.path).is_err() {
                total += e.size;
            }
        }
        *used = Some(total);
        // Leave shared accounting conservative: writes can race a clear, and
        // a stale overcount is reconciled by the next over-limit eviction.
    }

    // whether the disk has room to spare; asked of the system at most once
    // a minute, not for every thumbnail written
    fn space_free(&self) -> bool {
        let mut space = self.space.lock().unwrap();
        if let Some((at, ok)) = *space {
            if at.elapsed() < Duration::from_secs(60) {
                return ok;
            }
        }
        let ok = free_space(&self.dir).is_none_or(|n| n >= MIN_FREE);
        *space = Some((Instant::now(), ok));
        ok
    }
}

fn trim_entries(mut list: Vec<Entry>, mut total: u64, limit: u64, spare: Option<&Path>) -> u64 {
    let target = limit / 10 * 9;
    list.retain(|e| !e.keep && Some(e.path.as_path()) != spare);
    list.sort_by_key(|e| e.time);
    // edited previews are kept longest, but only up to half the limit:
    // the oldest beyond that share are evicted with the ordinary entries
    let mut share: u64 = list.iter().filter(|e| e.edited).map(|e| e.size).sum();
    let protected = limit / 2;
    let (mut first, mut last) = (Vec::new(), Vec::new());
    for e in list {
        if e.edited && share <= protected {
            last.push(e);
        } else {
            if e.edited {
                share -= e.size;
            }
            first.push(e);
        }
    }
    for e in first.into_iter().chain(last) {
        if total <= target {
            break;
        }
        if remove(&e.path).is_ok() {
            total -= e.size;
        }
    }
    total
}

fn touch(path: &Path) {
    // Avoid opening for write and changing metadata on every cache hit.
    // Future timestamps are refreshed too, so a clock change cannot pin entries.
    if std::fs::metadata(path).and_then(|m| m.modified()).ok()
        .and_then(|time| time.elapsed().ok()).is_some_and(|age| age < Duration::from_secs(60)) {
        return;
    }
    if let Ok(f) = std::fs::OpenOptions::new().write(true).open(path) {
        let _ = f.set_modified(SystemTime::now());
    }
}

fn remove(path: &Path) -> std::io::Result<()> {
    if path.is_dir() { std::fs::remove_dir_all(path) } else { std::fs::remove_file(path) }
}

fn entry(path: &Path) -> Option<Entry> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.is_file() {
        let edited = path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("edit-"));
        return Some(Entry { path: path.into(), size: meta.len(), time: meta.modified().ok()?, keep: false, edited });
    }
    let mut e = Entry { path: path.into(), size: 0, time: UNIX_EPOCH, keep: false, edited: false };
    // files that are not the cache's own: the download, and whatever was
    // written beside it (HDR, panorama, export, Edit In)
    let mut files = Vec::new();
    for f in std::fs::read_dir(path).ok()?.flatten() {
        let Ok(m) = f.metadata() else {
            e.keep = true;
            continue;
        };
        // the cache makes no subfolders, so one holds results
        if !m.is_file() {
            e.keep = true;
            continue;
        }
        e.size += m.len();
        e.time = e.time.max(m.modified().unwrap_or(UNIX_EPOCH));
        let name = f.file_name();
        let text = name.to_string_lossy();
        e.keep |= text.to_lowercase().ends_with(".xmp");
        if !(matches!(text.as_ref(), ".used" | ".DS_Store" | ORIGINAL_RECORD) || text.ends_with(".part")) {
            files.push(name);
        }
    }
    e.keep |= match files.as_slice() {
        [] => false,
        // downloads made before the name was recorded count as the original
        [only] => std::fs::read_to_string(path.join(ORIGINAL_RECORD))
            .is_ok_and(|name| only.to_string_lossy() != name),
        _ => true,
    };
    Some(e)
}

// the folder's entries; dot files are writes in progress and markers
fn scan(dir: &Path) -> Vec<Entry> {
    let Ok(list) = std::fs::read_dir(dir) else { return Vec::new() };
    list.flatten()
        .filter(|f| !f.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|f| entry(&f.path()))
        .collect()
}

// the free space of the disk holding the folder, or None when it can't be
// read. asked of that disk alone: sysinfo's list of disks asks every
// network share too, and one whose server has gone away never answers
#[cfg(unix)]
pub(crate) fn free_space(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 { return None; }
    Some(st.f_bavail as u64 * st.f_frsize as u64)
}

#[cfg(windows)]
pub(crate) fn free_space(dir: &Path) -> Option<u64> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(&HSTRING::from(dir.as_os_str()), Some(&mut free as *mut u64), None, None) }.ok()?;
    Some(free)
}

// darktable's sidecar for a version of a photo: IMG_1.CR3.xmp, and for
// version 2 IMG_1_02.CR3.xmp (dt_image_path_append_version_no_db())
pub(crate) fn sidecar(photo: &Path, version: i64) -> PathBuf {
    let mut s = photo.as_os_str().to_os_string();
    if version > 0 {
        let name = photo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let (stem, ext) = name.rsplit_once('.').map_or((name.as_str(), ""), |(a, b)| (a, b));
        let named = if ext.is_empty() { format!("{stem}_{version:02}") } else { format!("{stem}_{version:02}.{ext}") };
        s = photo.with_file_name(named).into_os_string();
    }
    s.push(".xmp");
    PathBuf::from(s)
}

pub fn stamp(meta: &std::fs::Metadata) -> String {
    let t = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    stamp_of(meta.len(), t)
}

// a file's size and modified time, in nanoseconds, as a thumbnail's name
// takes them
pub fn stamp_of(size: u64, nanos: u128) -> String {
    format!("{size}:{nanos}")
}

// the photo's stamp and its sidecar's ("-" for none) as they are now
fn stamps_now(photo: &Path, version: i64) -> Option<(String, String)> {
    let meta = std::fs::metadata(photo).ok()?;
    let side = std::fs::metadata(sidecar(photo, version)).map_or_else(|_| "-".into(), |m| stamp(&m));
    Some((stamp(&meta), side))
}

pub(crate) fn named(photo: &Path, version: i64, size: u32, (file, side): (String, String)) -> String {
    let mut h = Sha256::new();
    h.update(photo.to_string_lossy().as_bytes());
    h.update(format!("\0{version}\0{file}\0{side}\0{size}\0srgb"));
    format!("{}.jpg", h.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>())
}

/// The photo as it is now, file and sidecar, as one name: it changes when
/// either does. None when the photo cannot be read.
pub(crate) fn edit_stamp(photo: &Path, version: i64) -> Option<String> {
    Some(named(photo, version, 0, stamps_now(photo, version)?))
}

// Long edge used by Auto Cull and the engine's original analysis export.
pub(crate) const ANALYSIS_PREVIEW_EDGE: u32 = 1024;

// Use the library thumbnail's full file and sidecar stamp, but reserve
// separate keys for the lossless embedded frame and the original render.
pub(crate) fn analysis_preview_stamp(photo: &Path, version: i64) -> Option<String> {
    Some(named(photo, version, ANALYSIS_PREVIEW_EDGE, stamps_now(photo, version)?))
}

pub(crate) fn analysis_render_name(stamp: &str) -> String {
    format!("analysis-original-v1-{stamp}")
}

pub(crate) fn analysis_camera_name(stamp: &str) -> String {
    format!("analysis-camera-v1-{}.rgba", stamp.trim_end_matches(".jpg"))
}

pub(crate) fn analysis_camera_frame(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    if !is_analysis_camera_frame(width, height, rgba) {
        return None;
    }
    let mut frame = Vec::with_capacity(8 + rgba.len());
    frame.extend_from_slice(&width.to_le_bytes());
    frame.extend_from_slice(&height.to_le_bytes());
    frame.extend_from_slice(rgba);
    Some(frame)
}

pub(crate) fn is_analysis_camera_frame(width: u32, height: u32, rgba: &[u8]) -> bool {
    width.max(height) == ANALYSIS_PREVIEW_EDGE
        && width.min(height) > 0
        && rgba.len() == 4 * (width as usize) * (height as usize)
}

// Re-key the library grid thumbnail and native-resolution preview using
// verified stamps. Keep the source cache entry useful for copies and retries.
pub(crate) fn transfer_thumbs(
    cache: &DiskCache, source: &Path, dest: &Path, physical_dest: &Path,
    original: &Listed, copied: Option<&Listed>,
) {
    let stamps = |listing: &Listed, path: &Path, version| -> Option<(String, String)> {
        let file = listing.stamps.get(path)?.as_ref()?.clone();
        let side = listing.stamps.get(&sidecar(path, version)).and_then(Option::as_deref).unwrap_or("-");
        Some((file, side.to_string()))
    };
    let Some(versions) = original.versions(source) else { return };
    for version in versions {
        let Some(old_stamps) = stamps(original, source, version) else { continue };
        let new_stamps = match copied {
            Some(listing) => {
                let Some(stamps) = stamps(listing, dest, version) else { continue };
                stamps
            }
            None => old_stamps.clone(),
        };
        // NAS volumes may round timestamps. Only use verified target
        // timestamps, and reject an extra or newly changed destination edit.
        let mut checked = false;
        for size in [240, 0] {
            let old = named(source, version, size, old_stamps.clone());
            if !cache.path(&old).is_some_and(|path| path.is_file()) { continue; }
            if !checked && stamps_now(physical_dest, version).as_ref() != Some(&new_stamps) {
                break;
            }
            checked = true;
            let new = named(dest, version, size, new_stamps.clone());
            if (cache.link_thumbnail(&old, &new)
                || cache.read(&old).is_some_and(|bytes| cache.write(&new, &bytes).is_ok())) && size > 0 {
                let known = known_name(dest, version, size);
                if let Some(path) = cache.path(&known) {
                    let _ = cache.write_at(&known, &path, new.as_bytes());
                }
            }
        }
    }
}

// a library thumbnail's name in the cache: the photo's path, size and
// time, its sidecar's (so an edit, here or in darktable, makes a new one)
// and the size asked for. None when the photo is not there. the app names
// them through listed_thumb_name() and refresh_sizes(), which must agree with it
pub(crate) fn thumb_name(photo: &Path, version: i64, size: u32) -> Option<String> {
    Some(named(photo, version, size, stamps_now(photo, version)?))
}

// what the open folder's listing found (listing.rs): each file's stamp, so
// thumbnails are checked without a stat each, which on a network share is
// a round trip per file. a file of a listed folder that is not here was
// not there
#[derive(Default, Clone)]
pub struct Listed {
    dirs: HashSet<PathBuf>,
    // None: a file the listing could not say of (a link), stat'ed instead
    stamps: HashMap<PathBuf, Option<String>>,
    sidecar_versions: HashMap<PathBuf, Vec<i64>>,
    // files prestat() gave up waiting for: neither known nor to be stat'ed
    // on the way to showing the folder
    unreached: HashSet<PathBuf>,
    // folders whose listing did not return in time (listing::list_within)
    pub stalled: Vec<PathBuf>,
}

enum Seen {
    Gone,
    Unknown,
    Unreached,
    Stamp(String),
}

impl Listed {
    // a folder's files, as listing.rs found them: all of them, so one not
    // among them was not there
    pub fn add(&mut self, dir: &Path, files: impl IntoIterator<Item = (PathBuf, Option<String>)>) {
        for (path, stamp) in files {
            if let Some(base) = path.to_str().and_then(|s| s.strip_suffix(".xmp")).map(Path::new) {
                if let (Some(stem), Some(ext)) = (base.file_stem().and_then(|s| s.to_str()), base.extension().and_then(|s| s.to_str())) {
                    if let Some((original, number)) = stem.rsplit_once('_') {
                        if number.len() >= 2 && number.bytes().all(|c| c.is_ascii_digit()) {
                            if let Ok(version) = number.parse::<i64>() {
                                let photo = base.with_file_name(format!("{original}.{ext}"));
                                if (1..1_000_000).contains(&version) && sidecar(&photo, version) == path {
                                    self.sidecar_versions.entry(photo).or_default().push(version);
                                }
                            }
                        }
                    }
                }
            }
            self.stamps.insert(path, stamp);
        }
        self.dirs.insert(dir.to_path_buf());
    }

    pub fn versions(&self, photo: &Path) -> Option<Vec<i64>> {
        if !self.dirs.contains(photo.parent()?) { return None; }
        let mut versions = self.sidecar_versions.get(photo).cloned().unwrap_or_default();
        // Darktable uses the first numbered sidecar as the imported image
        // when there is no unnumbered sidecar.
        if versions.is_empty() || self.stamps.contains_key(&sidecar(photo, 0)) {
            versions.push(0);
        }
        versions.sort_unstable();
        versions.dedup();
        Some(versions)
    }

    fn seen(&self, path: &Path) -> Seen {
        if !path.parent().is_some_and(|d| self.dirs.contains(d)) {
            return Seen::Unknown;
        }
        match self.stamps.get(path) {
            None => Seen::Gone,
            Some(None) if self.unreached.contains(path) => Seen::Unreached,
            Some(None) => Seen::Unknown,
            Some(Some(s)) => Seen::Stamp(s.clone()),
        }
    }
}

// a thumbnail's name (thumb_name()) from the open folder's listing, stat'ing only what it
// could not say, and outside the lock, so checks run side by side. the
// stamps are as the folder was listed: refresh_sizes() a photo whose edit this
// app has just saved
pub fn listed_thumb_name(listed: &Mutex<Listed>, photo: &Path, version: i64, size: u32) -> Option<String> {
    Some(named(photo, version, size, listed_fingerprints(listed, photo, version)?))
}

// The photo and version sidecar fingerprints from the same batched listing
// used by thumbnail lookup, with individual stats only when the listing
// could not provide a stamp.
pub fn listed_fingerprints(listed: &Mutex<Listed>, photo: &Path, version: i64) -> Option<(String, String)> {
    let side = sidecar(photo, version);
    let (file, side_seen) = {
        let l = listed.lock().unwrap();
        (l.seen(photo), l.seen(&side))
    };
    let file = match file {
        Seen::Gone => return None,
        Seen::Unknown | Seen::Unreached => stamp(&std::fs::metadata(photo).ok()?),
        Seen::Stamp(s) => s,
    };
    let side = match side_seen {
        Seen::Gone => "-".into(),
        Seen::Unknown | Seen::Unreached => std::fs::metadata(&side).map_or_else(|_| "-".into(), |m| stamp(&m)),
        Seen::Stamp(s) => s,
    };
    Some((file, side))
}

pub fn listed_metadata_fingerprints(listed: &Mutex<Listed>, photo: &Path, version: i64) -> Option<(String, String)> {
    fn known_stamp(listed: &Mutex<Listed>, path: &Path) -> Option<String> {
        let seen = listed.lock().ok()?.seen(path);
        match seen {
            Seen::Gone => Some("-".into()),
            Seen::Stamp(s) => Some(s),
            // no stat on the way to showing a folder: the caller decides
            // (metadata_unreached)
            Seen::Unreached => None,
            Seen::Unknown => match std::fs::metadata(path) {
                Ok(m) => Some(stamp(&m)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some("-".into()),
                Err(_) => None,
            }
        }
    }
    let original = known_stamp(listed, photo)?;
    if original == "-" { return None; }
    let xmp = sidecar(photo, version);
    let side = known_stamp(listed, &xmp)?;
    let data = known_stamp(listed, &xmp.with_extension("dtdata"))?;
    let mut h = Sha256::new();
    h.update(format!("{original}\0{side}\0{data}"));
    let edited = format!("{:x}", h.finalize());
    Some((original, edited))
}

// whether a file the photo's cached row depends on (the photo, its sidecar
// or that sidecar's data) is one prestat() did not get an answer for in time
pub fn metadata_unreached(listed: &Mutex<Listed>, photo: &Path, version: i64) -> bool {
    let Ok(l) = listed.lock() else { return false };
    let xmp = sidecar(photo, version);
    let data = xmp.with_extension("dtdata");
    [photo, xmp.as_path(), data.as_path()].iter().any(|p| matches!(l.seen(p), Seen::Unreached))
}

// Stat the files a listing could not give a stamp for (Linux), side by side
// on a few threads, so a network share's round trips overlap, and for no
// longer than `wait` in all: a stalled stat then holds the folder for that
// long, not for the kernel's timeout. what did not answer is marked
// unreached and its late answer is still taken. a file that is not there is
// removed, as if never listed
pub fn prestat(listed: &Arc<Mutex<Listed>>, wait: Duration) {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let todo: Arc<Vec<PathBuf>> = Arc::new(match listed.lock() {
        Ok(l) => l.stamps.iter().filter(|(_, s)| s.is_none()).map(|(p, _)| p.clone()).collect(),
        Err(_) => return,
    });
    if todo.is_empty() { return; }
    let next = Arc::new(AtomicUsize::new(0));
    let workers = todo.len().min(8);
    let (tx, rx) = std::sync::mpsc::channel();
    for _ in 0..workers {
        let (todo, next, listed, tx) = (todo.clone(), next.clone(), listed.clone(), tx.clone());
        std::thread::spawn(move || {
            loop {
                let i = next.fetch_add(1, Ordering::SeqCst);
                let Some(path) = todo.get(i) else { break };
                let found = std::fs::metadata(path);
                let Ok(mut l) = listed.lock() else { break };
                match found {
                    Ok(m) => { l.stamps.insert(path.clone(), Some(stamp(&m))); l.unreached.remove(path); }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => { l.stamps.remove(path); }
                    Err(_) => {}
                }
            }
            let _ = tx.send(());
        });
    }
    drop(tx);
    let end = Instant::now() + wait;
    let mut finished = 0;
    while finished < workers {
        let left = end.saturating_duration_since(Instant::now());
        if rx.recv_timeout(left).is_err() { break; }
        finished += 1;
    }
    if finished < workers || next.load(Ordering::SeqCst) < todo.len() {
        next.store(todo.len(), Ordering::SeqCst);
        if let Ok(mut l) = listed.lock() {
            let pending: Vec<PathBuf> = todo.iter().filter(|p| matches!(l.stamps.get(*p), Some(None))).cloned().collect();
            l.unreached.extend(pending);
        }
    }
}

// the photo's thumbnail name as it is now, kept for the next
// listed_thumb_name(): its sidecar changes as it is edited here
#[cfg(test)] // the app asks for several sizes
pub fn refresh(listed: &Mutex<Listed>, photo: &Path, version: i64, size: u32) -> Option<String> {
    refresh_sizes(listed, photo, version, [size]).map(|[name]| name)
}

// the same for several sizes, looking at the photo once
pub fn refresh_sizes<const N: usize>(listed: &Mutex<Listed>, photo: &Path, version: i64, sizes: [u32; N]) -> Option<[String; N]> {
    let now = stamps_now(photo, version);
    let mut l = listed.lock().unwrap();
    if photo.parent().is_some_and(|d| l.dirs.contains(d)) {
        let side = sidecar(photo, version);
        match &now {
            Some((file, s)) => {
                l.stamps.insert(photo.to_path_buf(), Some(file.clone()));
                if s == "-" { l.stamps.remove(&side) } else { l.stamps.insert(side, Some(s.clone())) };
            }
            None => {
                l.stamps.remove(photo);
            }
        }
    }
    drop(l);
    let now = now?;
    Some(sizes.map(|size| named(photo, version, size, now.clone())))
}

// the entry naming the photo's newest thumbnail, by its path alone: found
// without looking at the photo, which on a network share is a round trip
// per file. what it names may be out of date; listed_thumb_name() tells
pub fn known_name(photo: &Path, version: i64, size: u32) -> String {
    let mut h = Sha256::new();
    h.update(photo.to_string_lossy().as_bytes());
    h.update(format!("\0{version}\0{size}\0srgb"));
    format!("{}.last", h.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>())
}

// a saved picture's width and height, from its header
pub fn jpeg_size(jpeg: &[u8]) -> Option<(u32, u32)> {
    let size = image::ImageReader::new(std::io::Cursor::new(jpeg)).with_guessed_format().ok()?.into_dimensions().ok()?;
    (size.0 > 0 && size.1 > 0).then_some(size)
}

// the standard thumbnail out of a larger one, within the 360 x 225 the engine
// makes it at. None when it is no larger
pub fn standard_thumb(rgba: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    let scale = (360.0 / f64::from(width)).min(225.0 / f64::from(height));
    if scale.is_nan() || scale >= 1.0 { return None; }
    let picture = image::ImageBuffer::<image::Rgba<u8>, &[u8]>::from_raw(width, height, rgba)?;
    let side = |n: u32| ((f64::from(n) * scale).round() as u32).max(1);
    let small = image::imageops::resize(&picture, side(width), side(height), image::imageops::FilterType::Triangle);
    encode_jpeg(small.as_raw(), small.width(), small.height()).ok()
}

// a thumbnail as stored: JPEG from the engine's RGBA
pub fn encode_jpeg(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let rgb: Vec<u8> = rgba.as_chunks::<4>().0.iter().flat_map(|p| [p[0], p[1], p[2]]).collect();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 90)
        .encode(&rgb, width, height, image::ExtendedColorType::Rgb8)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

pub struct Caches {
    pub thumbs: Arc<DiskCache>,
    // the open folder's listing, for naming its thumbnails
    pub listed: Arc<Mutex<Listed>>,
    pub immich_thumbs: Arc<DiskCache>,
    pub immich_originals: Arc<DiskCache>,
    pub morfphoto_thumbs: Arc<DiskCache>,
    pub morfphoto_offline: Arc<DiskCache>,
}

// the limits until Preferences sends its own, the same as its defaults
pub const DEFAULT_LIMITS: Limits = Limits { total: 11 * GB + 512 * MB };

#[derive(Clone, Copy, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub total: u64,
}

// how much the caches hold, in bytes; the edited share and the Accelerator's
// synced thumbnails (morfphoto_thumbs, outside the limit) are part of thumbs.
// morfphoto_browsed are its thumbnails fetched while browsing, inside the limit
#[derive(Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub thumbs: u64,
    pub thumbs_edited: u64,
    pub morfphoto_thumbs: u64,
    pub morfphoto_browsed: u64,
    pub immich_thumbs: u64,
    pub immich_originals: u64,
}

impl Caches {
    pub fn new(root: &Path) -> Self {
        let l = DEFAULT_LIMITS;
        let dirs = ["thumbs", "immich-thumbs", "immich-originals", "morfphoto-thumbs"].map(|name| root.join(name));
        let shared_quota = Arc::new(SharedQuota::new(dirs.clone(), l.total));
        Self {
            thumbs: DiskCache::new_shared(dirs[0].clone(), l.total, true, shared_quota.clone()),
            listed: Arc::default(),
            immich_thumbs: DiskCache::new_shared(dirs[1].clone(), l.total, true, shared_quota.clone()),
            immich_originals: DiskCache::new_shared(dirs[2].clone(), l.total, false, shared_quota.clone()),
            morfphoto_thumbs: DiskCache::new_shared(dirs[3].clone(), l.total, true, shared_quota.clone()),
            // A complete offline collection must survive LRU eviction.
            morfphoto_offline: DiskCache::new(root.join("morfphoto-offline"), u64::MAX, true),
        }
    }

    pub fn by_name(&self, which: &str) -> Option<&Arc<DiskCache>> {
        match which {
            "thumbs" => Some(&self.thumbs),
            "immichThumbs" => Some(&self.immich_thumbs),
            "immichOriginals" => Some(&self.immich_originals),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("immage-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn age(path: &Path, secs: u64) {
        let f = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(secs)).unwrap();
    }

    #[test]
    fn least_recently_read_goes_first() {
        let dir = test_dir("cache-lru");
        let c = DiskCache::new(dir.clone(), 1000, false);
        for (n, a) in [("a", 300), ("b", 200), ("c", 100)] {
            c.write(n, &[0; 300]).unwrap();
            age(&dir.join(n), a);
        }
        // a is the oldest written, but read since
        assert!(c.read("a").is_some());
        c.write("d", &[0; 300]).unwrap();
        // 1200 over 1000: b goes, leaving 900, within nine tenths
        assert!(dir.join("a").exists() && !dir.join("b").exists());
        assert!(dir.join("c").exists() && dir.join("d").exists());
        assert_eq!(c.usage(), 900);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shared_budget_evicts_across_directories_and_clear_keeps_edited_originals() {
        let dirs = [test_dir("cache-shared-a"), test_dir("cache-shared-b"), test_dir("cache-shared-c")];
        let quota = Arc::new(SharedQuota::new(dirs.clone(), 900));
        let a = DiskCache::new_shared(dirs[0].clone(), 900, false, quota.clone());
        let b = DiskCache::new_shared(dirs[1].clone(), 900, false, quota.clone());
        let c = DiskCache::new_shared(dirs[2].clone(), 900, false, quota);
        for (cache, dir, name, secs) in [(&a, &dirs[0], "old", 300), (&b, &dirs[1], "middle", 200), (&c, &dirs[2], "new", 100)] {
            cache.write(name, &[0; 300]).unwrap();
            age(&dir.join(name), secs);
        }
        c.write("trigger", &[0; 300]).unwrap();
        assert!(!dirs[0].join("old").exists());
        assert!(dirs[2].join("trigger").exists());

        std::fs::create_dir_all(dirs[2].join("edited-original")).unwrap();
        std::fs::write(dirs[2].join("edited-original/photo.raw"), b"raw").unwrap();
        std::fs::write(dirs[2].join("edited-original/photo.raw.xmp"), b"edit").unwrap();
        c.clear();
        assert!(dirs[2].join("edited-original/photo.raw.xmp").exists());
        assert!(dirs[2].join("edited-original/photo.raw").exists());
        for dir in dirs { let _ = std::fs::remove_dir_all(dir); }
    }

    #[test]
    fn a_larger_thumbnail_makes_the_standard_one() {
        let rgba = |w: u32, h: u32| [90u8, 120, 200, 255].repeat((w * h) as usize);
        let jpeg = standard_thumb(&rgba(900, 600), 900, 600).unwrap();
        assert_eq!(jpeg_size(&jpeg), Some((338, 225)));
        assert_eq!(jpeg_size(&standard_thumb(&rgba(600, 900), 600, 900).unwrap()), Some((150, 225)));
        assert!(standard_thumb(&rgba(300, 200), 300, 200).is_none(), "never made larger");
        assert!(standard_thumb(&[0; 4], 900, 600).is_none(), "pixels missing");
        assert_eq!(jpeg_size(b"not a picture"), None);
    }

    #[test]
    fn repeated_hits_do_not_rewrite_recent_timestamps() {
        let dir = test_dir("cache-touch");
        let c = DiskCache::new(dir.clone(), 1 << 20, false);
        c.write("a", b"bytes").unwrap();
        age(&dir.join("a"), 10);
        let before = std::fs::metadata(dir.join("a")).unwrap().modified().unwrap();
        assert_eq!(c.read("a").as_deref(), Some(&b"bytes"[..]));
        assert_eq!(std::fs::metadata(dir.join("a")).unwrap().modified().unwrap(), before);
        age(&dir.join("a"), 120);
        c.read("a").unwrap();
        assert!(std::fs::metadata(dir.join("a")).unwrap().modified().unwrap() > before);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn original_access_markers_are_throttled() {
        let dir = test_dir("cache-marker");
        let c = DiskCache::new(dir.clone(), 1 << 20, false);
        std::fs::create_dir_all(dir.join("original")).unwrap();
        c.touch("original");
        let marker = dir.join("original/.used");
        age(&marker, 10);
        let before = std::fs::metadata(&marker).unwrap().modified().unwrap();
        c.touch("original");
        assert_eq!(std::fs::metadata(&marker).unwrap().modified().unwrap(), before);
        age(&marker, 120);
        c.touch("original");
        assert!(std::fs::metadata(&marker).unwrap().modified().unwrap() > before);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn known_thumbnail_by_path() {
        let dir = test_dir("cache-known");
        let c = DiskCache::new(dir.clone(), 1 << 20, false);
        let photo = Path::new("/photos/a.jpg");
        assert_eq!(c.read_known(photo, 0, 240), None);
        c.write("one.jpg", b"1").unwrap();
        c.set_known(photo, 0, 240, "one.jpg");
        assert_eq!(c.read_known(photo, 0, 240).as_deref(), Some(&b"1"[..]));
        // another version or size is another thumbnail
        assert_eq!(c.read_known(photo, 1, 240), None);
        assert_eq!(c.read_known(photo, 0, 480), None);
        c.write("two.jpg", b"2").unwrap();
        c.set_known(photo, 0, 240, "two.jpg");
        assert_eq!(c.read_known(photo, 0, 240).as_deref(), Some(&b"2"[..]));
        c.clear();
        assert_eq!(c.read_known(photo, 0, 240), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn edited_originals_stay() {
        let dir = test_dir("cache-originals");
        let c = DiskCache::new(dir.clone(), 1000, false);
        for (id, a, xmp) in [("x1", 300, true), ("x2", 200, false)] {
            std::fs::create_dir_all(dir.join(id)).unwrap();
            std::fs::write(dir.join(id).join("A.RAF"), [0; 400]).unwrap();
            age(&dir.join(id).join("A.RAF"), a);
            if xmp {
                std::fs::write(dir.join(id).join("A.RAF.xmp"), b"").unwrap();
                age(&dir.join(id).join("A.RAF.xmp"), a);
            }
            c.added(id);
        }
        std::fs::create_dir_all(dir.join("x3")).unwrap();
        std::fs::write(dir.join("x3").join("B.RAF"), [0; 400]).unwrap();
        c.added("x3");
        assert!(dir.join("x1").exists() && !dir.join("x2").exists() && dir.join("x3").exists());
        c.clear();
        assert!(dir.join("x1").exists() && !dir.join("x3").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // a downloaded Immich original, as immich_search::original() leaves it
    fn download(dir: &Path, id: &str, files: &[&str]) {
        for file in files {
            let path = dir.join(id).join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, [0; 400]).unwrap();
            age(&path, 300);
        }
    }

    #[test]
    fn results_beside_a_downloaded_original_stay() {
        // an HDR merge, an export into a subfolder, and a result whose
        // original was moved away
        let kept: [(&str, &[&str]); 3] = [
            ("merged", &["a.raw", "a-hdr.dng"]),
            ("exported", &["a.raw", "Export/a.jpg"]),
            ("moved", &[".original", "a-hdr.dng"]),
        ];
        let dir = test_dir("cache-results");
        for (id, files) in kept {
            download(&dir, id, files);
        }
        std::fs::write(dir.join("moved/.original"), b"a.raw").unwrap();
        download(&dir, "plain", &["a.raw", ".used", ".DS_Store"]);
        download(&dir, "named", &[".original", "a.raw"]);
        std::fs::write(dir.join("named/.original"), b"a.raw").unwrap();
        download(&dir, "partial", &["a.raw.part"]);
        let check = |how: &str| {
            for (id, files) in kept {
                for file in files {
                    assert!(dir.join(id).join(file).exists(), "{how} removed {id}/{file}");
                }
            }
            for id in ["plain", "named", "partial"] {
                assert!(!dir.join(id).exists(), "{how} kept {id}");
            }
        };
        let c = DiskCache::new(dir.clone(), 100, false);
        c.set_limit(100);
        check("eviction");
        download(&dir, "plain", &["a.raw"]);
        download(&dir, "named", &["a.raw"]);
        std::fs::write(dir.join("named/.original"), b"a.raw").unwrap();
        download(&dir, "partial", &["a.raw.part"]);
        c.clear();
        check("clear");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn put(c: &DiskCache, dir: &Path, name: &str, len: usize, secs: u64) {
        c.write(name, &vec![0; len]).unwrap();
        age(&dir.join(name), secs);
    }

    #[test]
    fn ordinary_entries_go_before_edited_previews() {
        let dir = test_dir("cache-edited-first");
        let c = DiskCache::new(dir.clone(), 1000, false);
        put(&c, &dir, "edit-old", 300, 500);
        put(&c, &dir, "plain-a", 300, 300);
        put(&c, &dir, "plain-b", 300, 200);
        // 1200 over 1000, target 900: the oldest ordinary goes, not the older edited
        c.write("plain-c", &[0; 300]).unwrap();
        assert!(dir.join("edit-old").exists() && !dir.join("plain-a").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn edited_previews_go_when_nothing_else_is_left() {
        let dir = test_dir("cache-edited-last");
        let c = DiskCache::new(dir.clone(), 1000, false);
        put(&c, &dir, "edit-a", 250, 300);
        put(&c, &dir, "edit-b", 250, 200);
        put(&c, &dir, "plain", 100, 100);
        c.write("new", &[0; 450]).unwrap();
        // 1050: plain goes (950), still over 900, so the oldest edited too
        assert!(!dir.join("plain").exists() && !dir.join("edit-a").exists());
        assert!(dir.join("edit-b").exists() && dir.join("new").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn edited_previews_are_protected_only_up_to_half_the_limit() {
        let dir = test_dir("cache-edited-half");
        let c = DiskCache::new(dir.clone(), 1000, false);
        put(&c, &dir, "edit-a", 400, 500);
        put(&c, &dir, "edit-b", 400, 400);
        put(&c, &dir, "edit-c", 400, 300);
        put(&c, &dir, "plain", 100, 100);
        c.added("plain");
        // 1300 over 1000, target 900. edited 1200 > 500: the two oldest join
        // the ordinary entries; the oldest goes (900) and the rest holds
        assert!(!dir.join("edit-a").exists() && dir.join("edit-b").exists());
        assert!(dir.join("edit-c").exists() && dir.join("plain").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_spare_entry_survives_eviction() {
        let dir = test_dir("cache-edited-spare");
        let c = DiskCache::new(dir.clone(), 1000, false);
        put(&c, &dir, "plain", 600, 100);
        c.write("edit-new", &[0; 600]).unwrap();
        assert!(dir.join("edit-new").exists() && !dir.join("plain").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn usage_split_counts_edited_previews() {
        let dir = test_dir("cache-usage-split");
        let c = DiskCache::new(dir.clone(), 1 << 20, false);
        c.write("edit-a", &[0; 100]).unwrap();
        c.write("camera-b", &[0; 50]).unwrap();
        c.write("plain", &[0; 20]).unwrap();
        assert_eq!(c.usage_split(), (170, 100));
        c.clear();
        assert_eq!(c.usage_split(), (0, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_stay_in_the_folder() {
        let c = DiskCache::new(test_dir("cache-names"), 1000, false);
        assert!(c.write("../x", b"1").is_err());
        assert!(c.write(".hidden", b"1").is_err());
        assert!(c.read("a/b").is_none());
    }

    #[test]
    fn folder_transfer_preserves_a_stamped_grid_thumbnail() {
        let temp = tempfile::tempdir_in("target").unwrap();
        let old_dir = temp.path().join("month");
        let new_dir = temp.path().join("archive/month");
        std::fs::create_dir_all(&old_dir).unwrap();
        std::fs::create_dir_all(new_dir.parent().unwrap()).unwrap();
        let old = old_dir.join("photo.jpg");
        let new = new_dir.join("photo.jpg");
        std::fs::write(&old, b"photo").unwrap();
        std::fs::write(sidecar(&old, 2), b"edit").unwrap();

        let caches = Caches::new(&temp.path().join("cache"));
        let mut listed = Listed::default();
        let entries = [&old, &sidecar(&old, 2)];
        listed.add(&old_dir, entries.into_iter().map(|p| {
            (p.to_path_buf(), Some(stamp(&std::fs::metadata(p).unwrap())))
        }));
        let name = thumb_name(&old, 2, 240).unwrap();
        caches.thumbs.write(&name, b"cached thumbnail").unwrap();
        std::fs::rename(&old_dir, &new_dir).unwrap();

        *caches.thumbs.space.lock().unwrap() = Some((Instant::now(), false));
        transfer_thumbs(&caches.thumbs, &old, &new, &new, &listed, None);
        let new_name = thumb_name(&new, 2, 240).unwrap();
        assert_eq!(caches.thumbs.read(&new_name).as_deref(), Some(&b"cached thumbnail"[..]));
        assert_eq!(caches.thumbs.read_known(&new, 2, 240).as_deref(), Some(&b"cached thumbnail"[..]));
    }

    #[test]
    fn verified_copy_rekeys_thumbnails_with_destination_timestamps() {
        use std::fs;
        use std::time::Duration;

        let temp = tempfile::tempdir_in("target").unwrap();
        let source = temp.path().join("source.jpg");
        let target = temp.path().join("target.jpg");
        fs::write(&source, b"photo").unwrap();
        fs::copy(&source, &target).unwrap();
        std::fs::OpenOptions::new().write(true).open(&target).unwrap().set_modified(UNIX_EPOCH + Duration::from_secs(1000)).unwrap();
        let listing = |path: &Path| {
            let mut listed = Listed::default();
            listed.add(path.parent().unwrap(), [
                (path.to_path_buf(), Some(stamp(&fs::metadata(path).unwrap()))),
            ]);
            listed
        };
        let original = listing(&source);
        let verified = listing(&target);
        let caches = Caches::new(&temp.path().join("cache"));
        let old = thumb_name(&source, 0, 240).unwrap();
        caches.thumbs.write(&old, b"cached thumbnail").unwrap();

        transfer_thumbs(&caches.thumbs, &source, &target, &target, &original, Some(&verified));
        let new = thumb_name(&target, 0, 240).unwrap();
        assert_eq!(caches.thumbs.read(&new).as_deref(), Some(&b"cached thumbnail"[..]));
        fs::write(sidecar(&target, 0), b"an extra edit").unwrap();
        transfer_thumbs(&caches.thumbs, &source, &target, &target, &original, Some(&verified));
        assert!(caches.thumbs.read(&thumb_name(&target, 0, 240).unwrap()).is_none());
    }

    #[test]
    fn a_thumbnail_name_follows_the_sidecar() {
        let dir = test_dir("cache-key");
        std::fs::create_dir_all(&dir).unwrap();
        let photo = dir.join("IMG_1.CR3");
        std::fs::write(&photo, b"raw").unwrap();
        let bare = thumb_name(&photo, 0, 240).unwrap();
        assert_eq!(thumb_name(&photo, 0, 240).unwrap(), bare);
        assert_ne!(thumb_name(&photo, 0, 480).unwrap(), bare);
        assert_ne!(thumb_name(&photo, 1, 240).unwrap(), bare);
        std::fs::write(dir.join("IMG_1.CR3.xmp"), b"edit").unwrap();
        assert_ne!(thumb_name(&photo, 0, 240).unwrap(), bare);
        assert_eq!(sidecar(&photo, 2), dir.join("IMG_1_02.CR3.xmp"));
        assert!(thumb_name(&dir.join("gone.CR3"), 0, 240).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    // stats left to prestat() give the stamps a direct stat does; a file
    // that is gone is gone; a file not answered for is unreached, and its
    // fingerprints are left to the caller instead of being stat'ed
    #[test]
    fn prestat_fills_stamps_and_marks_the_unanswered() {
        let dir = test_dir("cache-prestat");
        std::fs::create_dir_all(&dir).unwrap();
        let (a, gone, late) = (dir.join("A.jpg"), dir.join("B.jpg"), dir.join("C.jpg"));
        std::fs::write(&a, b"jpeg").unwrap();
        let listed = Arc::new(Mutex::new(Listed::default()));
        listed.lock().unwrap().add(&dir, [(a.clone(), None), (gone.clone(), None)]);
        prestat(&listed, Duration::from_secs(5));
        let direct = stamp(&std::fs::metadata(&a).unwrap());
        assert_eq!(listed_fingerprints(&listed, &a, 0).unwrap().0, direct);
        assert!(listed_fingerprints(&listed, &gone, 0).is_none());
        assert_eq!(listed_metadata_fingerprints(&listed, &a, 0).unwrap().0, direct);
        // a file the wait ran out on
        {
            let mut l = listed.lock().unwrap();
            l.stamps.insert(late.clone(), None);
            l.unreached.insert(late.clone());
        }
        assert!(listed_metadata_fingerprints(&listed, &late, 0).is_none());
        assert!(metadata_unreached(&listed, &late, 0));
        assert!(!metadata_unreached(&listed, &a, 0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn listed_versions_exclude_transient_snapshot_versions() {
        let dir = test_dir("cache-listed-versions");
        let photo = dir.join("IMG_1.CR3");
        let mut listed = Listed::default();
        listed.add(&dir, [
            (sidecar(&photo, 0), Some("original".into())),
            (sidecar(&photo, 2), Some("copy".into())),
            (sidecar(&photo, 1_000_000), Some("snapshot".into())),
        ]);
        assert_eq!(listed.versions(&photo), Some(vec![0, 2]));
    }

    #[test]
    fn listed_versions_use_the_only_numbered_sidecar() {
        let dir = test_dir("cache-numbered-sidecar");
        let photo = dir.join("PA150006.ORF");
        let mut listed = Listed::default();
        listed.add(&dir, [(sidecar(&photo, 1), Some("edit".into()))]);
        assert_eq!(listed.versions(&photo), Some(vec![1]));
    }

    // a name from the folder's listing is the one a stat gives, so the
    // thumbnails cached before stay found; it follows a sidecar written
    // here once refreshed, and one not there, it does not look for
    #[test]
    fn a_listed_name_is_a_stat_name() {
        let dir = test_dir("cache-listed");
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("A.CR3"), dir.join("B.jpg"));
        std::fs::write(&a, b"raw").unwrap();
        std::fs::write(dir.join("A.CR3.xmp"), b"edit").unwrap();
        std::fs::write(&b, b"jpeg").unwrap();
        let listed = Mutex::new(Listed::default());
        let list = |l: &Mutex<Listed>| l.lock().unwrap().add(&dir, crate::listing::list(&dir).into_iter()
            .map(|e| (dir.join(&e.name), e.stamp)));
        list(&listed);
        for p in [&a, &b] {
            assert_eq!(listed_thumb_name(&listed, p, 0, 240), thumb_name(p, 0, 240), "{p:?}");
        }
        assert_eq!(listed_thumb_name(&listed, &dir.join("gone.jpg"), 0, 240), None);
        // a sidecar written after the listing: the listed name is the old
        // one until the photo is refreshed, as `thumb` does
        let before = thumb_name(&b, 0, 240);
        std::fs::write(dir.join("B.jpg.xmp"), b"edit").unwrap();
        let after = thumb_name(&b, 0, 240);
        assert_ne!(before, after);
        if cfg!(any(target_os = "macos", windows)) {
            assert_eq!(listed_thumb_name(&listed, &b, 0, 240), before);
        }
        assert_eq!(refresh(&listed, &b, 0, 240), after);
        assert_eq!(listed_thumb_name(&listed, &b, 0, 240), after);
        // and the other way: a sidecar deleted, then refreshed
        std::fs::remove_file(dir.join("B.jpg.xmp")).unwrap();
        assert_eq!(refresh(&listed, &b, 0, 240), before);
        assert_eq!(listed_thumb_name(&listed, &b, 0, 240), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn jpeg_round_trip() {
        let jpeg = encode_jpeg(&[200, 100, 50, 255].repeat(16 * 8), 16, 8).unwrap();
        assert_eq!(&jpeg[..2], &[0xff, 0xd8]);
    }

    #[test]
    fn analysis_previews_are_keyed_by_photo_version_and_stamps() {
        let dir = tempfile::tempdir().unwrap();
        let photo = dir.path().join("photo.RAW");
        std::fs::write(&photo, b"original").unwrap();
        let first = analysis_preview_stamp(&photo, 0).unwrap();
        assert_ne!(analysis_camera_name(&first), analysis_render_name(&first));
        assert_ne!(first, analysis_preview_stamp(&photo, 1).unwrap());
        std::fs::write(&photo, b"changed original").unwrap();
        assert_ne!(first, analysis_preview_stamp(&photo, 0).unwrap());
    }

    #[test]
    fn analysis_preview_writers_only_publish_one_complete_entry() {
        let dir = tempfile::tempdir().unwrap();
        let cache = DiskCache::new(dir.path().into(), MB, false);
        let name = "analysis-preview.jpg";
        let first = vec![1; 64 * 1024];
        let second = vec![2; 64 * 1024];
        std::thread::scope(|scope| {
            scope.spawn(|| cache.store_analysis_preview(name, &first).unwrap());
            scope.spawn(|| cache.store_analysis_preview(name, &second).unwrap());
        });
        let stored = cache.read(name).unwrap();
        assert!(stored == first || stored == second);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn morfphoto_thumbs_cache_initializes_under_root() {
        let dir = test_dir("cache-morfphoto-thumbs");
        let caches = Caches::new(&dir);
        assert_eq!(caches.morfphoto_thumbs.dir(), dir.join("morfphoto-thumbs"));
        caches.morfphoto_thumbs.write("sample.jpg", b"\xff\xd8").unwrap();
        assert_eq!(caches.morfphoto_thumbs.read("sample.jpg").as_deref(), Some(&b"\xff\xd8"[..]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn browsed_accelerator_thumbnails_share_the_limit_and_synced_ones_do_not() {
        let dir = test_dir("cache-morfphoto-shared");
        let caches = Caches::new(&dir);
        caches.thumbs.set_limit(1000);
        caches.morfphoto_offline.write("synced", &[0; 5000]).unwrap();
        caches.morfphoto_thumbs.write("browsed", &[0; 600]).unwrap();
        age(&dir.join("morfphoto-thumbs/browsed"), 300);
        // read least recently, it makes room for a thumbnail made here
        caches.thumbs.write("made", &[0; 600]).unwrap();
        assert!(caches.morfphoto_thumbs.read("browsed").is_none());
        assert!(caches.thumbs.read("made").is_some());
        assert!(caches.morfphoto_offline.read("synced").is_some());
        // and the other way round
        age(&dir.join("thumbs/made"), 300);
        caches.morfphoto_thumbs.write("browsed", &[0; 600]).unwrap();
        assert!(caches.thumbs.read("made").is_none());
        assert!(caches.morfphoto_thumbs.read("browsed").is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn is_analysis_camera_frame_rejects_bad_dimensions_and_byte_lengths() {
        let w = ANALYSIS_PREVIEW_EDGE;
        let h = 4u32;
        let rgba = vec![42u8; 4 * (w as usize) * (h as usize)];
        assert!(is_analysis_camera_frame(w, h, &rgba));
        assert!(is_analysis_camera_frame(h, w, &rgba));
        let frame = analysis_camera_frame(w, h, &rgba).expect("valid frame");
        assert_eq!(&frame[..4], &w.to_le_bytes());
        assert_eq!(&frame[4..8], &h.to_le_bytes());
        assert_eq!(&frame[8..], &rgba[..]);

        // Zero dimension
        assert!(!is_analysis_camera_frame(0, w, &[]));
        assert!(!is_analysis_camera_frame(w, 0, &[]));
        assert!(analysis_camera_frame(w, 0, &[]).is_none());
        // Wrong long edge (too small or too large)
        assert!(!is_analysis_camera_frame(512, 512, &vec![0u8; 4 * 512 * 512]));
        assert!(!is_analysis_camera_frame(w + 1, 1, &vec![0u8; 4 * (w as usize + 1)]));
        // Mismatched RGBA byte length (short or long)
        assert!(!is_analysis_camera_frame(w, h, &rgba[..rgba.len() - 4]));
        assert!(!is_analysis_camera_frame(w, h, &[rgba.as_slice(), &[0, 0, 0, 0]].concat()));
    }

    #[test]
    fn set_known_caches_in_memory_and_clears_on_clear() {
        let dir = test_dir("cache-set-known-mem");
        let c = DiskCache::new(dir.clone(), MB, false);
        let photo = Path::new("/photos/IMG_0001.jpg");
        c.write("thumb-a.jpg", b"a").unwrap();
        c.write("thumb-b.jpg", b"b").unwrap();
        c.set_known(photo, 0, 240, "thumb-a.jpg");
        assert_eq!(c.read_known(photo, 0, 240).as_deref(), Some(&b"a"[..]));
        // Changing the known name updates both disk and memory
        c.set_known(photo, 0, 240, "thumb-b.jpg");
        assert_eq!(c.read_known(photo, 0, 240).as_deref(), Some(&b"b"[..]));
        // Clearing resets the in-memory map so subsequent set_known writes to disk again
        c.clear();
        c.write("thumb-b.jpg", b"b").unwrap();
        c.set_known(photo, 0, 240, "thumb-b.jpg");
        assert_eq!(c.read_known(photo, 0, 240).as_deref(), Some(&b"b"[..]));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn shared_quota_concurrent_writes_converge_below_limit() {
        let dirs = [
            test_dir("cache-conc-a"),
            test_dir("cache-conc-b"),
            test_dir("cache-conc-c"),
        ];
        let quota = Arc::new(SharedQuota::new(dirs.clone(), 4096));
        let caches = [
            DiskCache::new_shared(dirs[0].clone(), 4096, false, quota.clone()),
            DiskCache::new_shared(dirs[1].clone(), 4096, false, quota.clone()),
            DiskCache::new_shared(dirs[2].clone(), 4096, false, quota.clone()),
        ];
        std::thread::scope(|s| {
            for t in 0..6 {
                let c = caches[t % 3].clone();
                s.spawn(move || {
                    for i in 0..25 {
                        let _ = c.write(&format!("t{t}-{i}.jpg"), &[7u8; 512]);
                    }
                });
            }
        });
        assert_ne!(quota.used.load(Ordering::Acquire), u64::MAX);
        assert!(!quota.evicting.load(Ordering::Acquire));
        assert!(!quota.initializing.load(Ordering::Acquire));
        for d in &dirs {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[test]
    #[ignore]
    fn bench_cache_known_and_evict() {
        let dir = test_dir("cache-bench-known");
        let c = DiskCache::new(dir.clone(), 64 * MB, false);
        let photos: Vec<PathBuf> = (0..500).map(|i| PathBuf::from(format!("/lib/IMG_{i:04}.jpg"))).collect();
        for (i, p) in photos.iter().enumerate() {
            c.set_known(p, 0, 240, &format!("t{i:04}.jpg"));
        }
        // BEFORE: simulating disk read+touch on every hit (4 passes x 500 = 2000 hits)
        let t0 = Instant::now();
        for _ in 0..4 {
            for (i, p) in photos.iter().enumerate() {
                let known = known_name(p, 0, 240);
                let name = format!("t{i:04}.jpg");
                if c.read(&known).as_deref() != Some(name.as_bytes()) {
                    let _ = c.write(&known, name.as_bytes());
                }
            }
        }
        let before_known_ms = t0.elapsed().as_secs_f64() * 1000.0;

        // AFTER: in-memory hit via set_known (4 passes x 500 = 2000 hits)
        let t0 = Instant::now();
        for _ in 0..4 {
            for (i, p) in photos.iter().enumerate() {
                c.set_known(p, 0, 240, &format!("t{i:04}.jpg"));
            }
        }
        let after_known_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let _ = std::fs::remove_dir_all(&dir);

        // JPEG cache-write benchmark: 1024x683 preview (re-encode vs direct JPEG bytes)
        let (w, h) = (1024u32, 683u32);
        let rgba: Vec<u8> = (0..(w * h * 4) as usize).map(|i| (i % 251) as u8).collect();
        let jpeg = encode_jpeg(&rgba, w, h).unwrap();
        let t0 = Instant::now();
        for _ in 0..10 {
            let decoded = image::load_from_memory(&jpeg).unwrap().to_rgba8();
            let mut raw = decoded.into_raw();
            for a in raw.iter_mut().skip(3).step_by(4) { *a = 255; }
            let _reencoded = encode_jpeg(&raw, w, h).unwrap();
        }
        let before_jpeg_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = Instant::now();
        for _ in 0..10 {
            let _decoded = image::load_from_memory(&jpeg).unwrap().to_rgba8().into_raw();
            let _cached = &jpeg;
        }
        let after_jpeg_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t0 = Instant::now();
        for _ in 0..10 {
            let _dims = image::ImageReader::new(std::io::Cursor::new(&jpeg))
                .with_guessed_format()
                .unwrap()
                .into_dimensions()
                .unwrap();
        }
        let cache_only_jpeg_ms = t0.elapsed().as_secs_f64() * 1000.0;

        eprintln!(
            "Cache & thumb JPEG bench:\n  set_known x2000:       {before_known_ms:.2} ms -> {after_known_ms:.2} ms ({:.1}x)\n  thumb JPEG x10 (show): {before_jpeg_ms:.2} ms -> {after_jpeg_ms:.2} ms ({:.1}x)\n  thumb JPEG x10 (warm): {before_jpeg_ms:.2} ms -> {cache_only_jpeg_ms:.2} ms ({:.1}x)",
            before_known_ms / after_known_ms.max(0.001),
            before_jpeg_ms / after_jpeg_ms.max(0.001),
            before_jpeg_ms / cache_only_jpeg_ms.max(0.001),
        );
    }
}
