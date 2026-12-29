// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

// one client for every tile, so its connections to the tile server are reused
static CLIENT: LazyLock<Result<reqwest::blocking::Client, String>> = LazyLock::new(|| {
    reqwest::blocking::Client::builder()
        .user_agent(concat!("Immage/", env!("CARGO_PKG_VERSION"), " (https://github.com/Rhettus/immage)"))
        .timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())
});

// a tile asked for twice at once is fetched once: the second waits on the
// first's lock and then finds it cached. entries go once nobody holds them
type Locks = Mutex<HashMap<(u32, u32, u32), Arc<Mutex<()>>>>;
static TILES: LazyLock<Locks> = LazyLock::new(Default::default);

// two downloads at once instead of one, still light on OSM's volunteer
// servers (their tile usage policy asks clients to keep the load low)
const DOWNLOADS: usize = 2;
static ACTIVE: Mutex<usize> = Mutex::new(0);
static FREED: Condvar = Condvar::new();

struct Download;

impl Download {
    fn start() -> Self {
        let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        while *active >= DOWNLOADS {
            active = FREED.wait(active).unwrap_or_else(|e| e.into_inner());
        }
        *active += 1;
        Download
    }
}

impl Drop for Download {
    fn drop(&mut self) {
        *ACTIVE.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        FREED.notify_one();
    }
}

// OSM requires an identifying user agent and at least seven days of caching
// when the client does not interpret the server's cache headers.
#[tauri::command]
#[specta::specta]
pub async fn map_tile(app: tauri::AppHandle, z: u32, x: u32, y: u32) -> Result<crate::bindings::Frame, String> {
    if !valid_tile(z, x, y) {
        return Err("invalid map tile".into());
    }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("map-tiles");
    tauri::async_runtime::spawn_blocking(move || {
        tile(&cache, z, x, y, &|z, x, y| {
            let client = CLIENT.as_ref().map_err(|e| e.clone())?;
            let response = client.get(format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png"))
                .send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
            response.bytes().map_err(|e| e.to_string()).map(|b| b.to_vec())
        }).map(|b| crate::bindings::Frame(tauri::ipc::Response::new(b)))
    }).await.map_err(|e| e.to_string())?
}

/// The map view's tiles (tripScene.ts). The page names a source and never an address: the addresses are only here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum MapSource {
    /// OpenFreeMap's vector tiles: free without a key, by OpenStreetMap contributors and OpenMapTiles
    Vector,
    /// EOX Sentinel-2 cloudless of 2016, CC BY 4.0. The layers of 2018 and later are for non-commercial use only
    Satellite,
}

impl MapSource {
    fn folder(self) -> &'static str {
        match self { MapSource::Vector => "vector", MapSource::Satellite => "satellite" }
    }
}

// past this the map enlarges the last tiles there are
const MAX_ZOOM: u32 = 14;
const PLANET: &str = "https://tiles.openfreemap.org/planet";
const SATELLITE: &str = "https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g";
const WEEK: Duration = Duration::from_secs(7 * 86400);
const DAY: Duration = Duration::from_secs(86400);
const TILE_LIMIT: u64 = 8 << 20;
const CACHE_LIMIT: u64 = 512 << 20;

// a map being moved asks for dozens of tiles at once. the waiting is done here, before a blocking thread is
// taken, so tiles never use up the threads that folder reads and previews need. files wait apart from
// downloads: a slow server does not hold up what is on disk
static READS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
static FETCHES: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);

/// A tile for the map view: from disk while a week old at most, else downloaded, else the old one.
#[tauri::command]
#[specta::specta]
pub async fn map_source_tile(app: tauri::AppHandle, source: MapSource, z: u32, x: u32, y: u32) -> Result<crate::bindings::Frame, String> {
    if z > MAX_ZOOM || !valid_tile(z, x, y) {
        return Err("invalid map tile".into());
    }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("map-tiles");
    let path = cache.join(source.folder()).join(format!("{z}-{x}-{y}"));
    let kept = {
        let _turn = READS.acquire().await.map_err(|e| e.to_string())?;
        let path = path.clone();
        tauri::async_runtime::spawn_blocking(move || kept(&path, WEEK)).await.map_err(|e| e.to_string())?
    };
    let bytes = match kept {
        Some(bytes) => bytes,
        None => {
            let _turn = FETCHES.acquire().await.map_err(|e| e.to_string())?;
            tauri::async_runtime::spawn_blocking(move || {
                let bytes = kept_or(&path, WEEK, &|| SLOW[source as usize].unless(|| download(&address(source, &cache, z, x, y)?)));
                static PRUNED: std::sync::Once = std::sync::Once::new();
                PRUNED.call_once(|| { std::thread::spawn(move || {
                    for source in [MapSource::Vector, MapSource::Satellite] { prune(&cache.join(source.folder()), CACHE_LIMIT / 2); }
                }); });
                bytes
            }).await.map_err(|e| e.to_string())??
        }
    };
    Ok(crate::bindings::Frame(tauri::ipc::Response::new(bytes)))
}

// a server that lets a request wait until it times out is left alone for a while: every tile would wait as
// long before its old copy is used, and hold a turn that the other source needs. one that refuses at once costs nothing
struct Slow(Mutex<Option<Instant>>);
static SLOW: [Slow; 2] = [Slow(Mutex::new(None)), Slow(Mutex::new(None))];
const TOO_LONG: Duration = Duration::from_secs(5);
const LEFT_ALONE: Duration = Duration::from_secs(30);
impl Slow {
    fn unless(&self, get: impl Fn() -> Result<Vec<u8>, String>) -> Result<Vec<u8>, String> {
        let since = || self.0.lock().unwrap_or_else(|e| e.into_inner());
        if since().is_some_and(|at| at.elapsed() < LEFT_ALONE) { return Err("the map server does not answer".into()); }
        let start = Instant::now();
        let result = get();
        if result.is_err() && start.elapsed() >= TOO_LONG { *since() = Some(Instant::now()); }
        result
    }
}

fn address(source: MapSource, cache: &Path, z: u32, x: u32, y: u32) -> Result<String, String> {
    match source {
        MapSource::Satellite => Ok(format!("{SATELLITE}/{z}/{y}/{x}.jpg")),
        MapSource::Vector => {
            // the tiles' address changes with each weekly build of the map; this file names the current one
            let index = kept_or(&cache.join("vector-index.json"), DAY, &|| download(PLANET))?;
            Ok(planet_template(&index)?.replace("{z}", &z.to_string()).replace("{x}", &x.to_string()).replace("{y}", &y.to_string()))
        }
    }
}

fn planet_template(index: &[u8]) -> Result<String, String> {
    let index: serde_json::Value = serde_json::from_slice(index).map_err(|e| e.to_string())?;
    index["tiles"][0].as_str()
        .filter(|u| u.starts_with("https://tiles.openfreemap.org/") && ["{z}", "{x}", "{y}"].iter().all(|p| u.contains(p)))
        .map(str::to_owned).ok_or_else(|| "the map server's index has no tile address".into())
}

fn download(url: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let client = CLIENT.as_ref().map_err(|e| e.clone())?;
    let response = client.get(url).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    response.take(TILE_LIMIT + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > TILE_LIMIT { return Err("the map tile is too large".into()); }
    Ok(bytes)
}

fn kept(path: &Path, fresh: Duration) -> Option<Vec<u8>> {
    let age = std::fs::metadata(path).and_then(|m| m.modified()).ok()?.elapsed().ok()?;
    if age < fresh { std::fs::read(path).ok() } else { None }
}

/// The file at `path` while it is fresh, else `get`'s bytes, kept there. Offline an old copy is better than a
/// hole in the map. Asked for twice at once it is fetched once.
///
/// Locks: a tile's, then the index's (`address`), never the other way round; both are held while downloading, and
/// only other callers for the same file wait on them. BUSY itself is held only to look a lock up.
fn kept_or(path: &Path, fresh: Duration, get: &dyn Fn() -> Result<Vec<u8>, String>) -> Result<Vec<u8>, String> {
    static BUSY: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = LazyLock::new(Default::default);
    let lock = BUSY.lock().unwrap_or_else(|e| e.into_inner()).entry(path.to_owned()).or_default().clone();
    let result = {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        match kept(path, fresh) {
            Some(bytes) => Ok(bytes),
            None => match get() {
                Ok(bytes) => {
                    // a full disk must not lose a tile that did arrive
                    if let Err(e) = keep(path, &bytes) { eprintln!("map tile not kept: {e}"); }
                    Ok(bytes)
                }
                Err(e) => std::fs::read(path).map_err(|_| e),
            },
        }
    };
    let mut busy = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    if Arc::strong_count(&lock) == 2 { busy.remove(path); }
    result
}

fn keep(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir)?; }
    let part = path.with_extension("part");
    std::fs::write(&part, bytes).and_then(|()| std::fs::rename(&part, path)).inspect_err(|_| { let _ = std::fs::remove_file(&part); })
}

/// Deletes the oldest tiles until `limit` bytes are left.
fn prune(dir: &Path, limit: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries.flatten()
        .filter_map(|e| { let m = e.metadata().ok()?; Some((m.modified().ok()?, m.len(), e.path())) }).collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort();
    for (_, size, path) in files {
        if total <= limit { break; }
        if std::fs::remove_file(path).is_ok() { total -= size; }
    }
}

/// A place's name and its country's ISO code, for each point; both missing out at sea.
#[derive(serde::Serialize, specta::Type)]
pub struct PlaceName { pub name: Option<String>, pub country: Option<String> }

#[tauri::command]
#[specta::specta]
pub async fn place_names(points: Vec<(f64, f64)>) -> Result<Vec<PlaceName>, String> {
    // the first call reads the whole table
    tauri::async_runtime::spawn_blocking(move || points.into_iter().map(|(latitude, longitude)| {
        let found = crate::place_names::nearest(latitude, longitude);
        PlaceName { name: found.name.map(str::to_owned), country: found.country.map(str::to_owned) }
    }).collect()).await.map_err(|e| e.to_string())
}

// OSM serves zoom 0 to 19, and 2^z tiles across and down
fn valid_tile(z: u32, x: u32, y: u32) -> bool {
    z <= 19 && x < (1 << z) && y < (1 << z)
}

type Downloader<'a> = &'a dyn Fn(u32, u32, u32) -> Result<Vec<u8>, String>;

fn tile(cache: &Path, z: u32, x: u32, y: u32, download: Downloader) -> Result<Vec<u8>, String> {
    let key = (z, x, y);
    let lock = TILES.lock().map_err(|e| e.to_string())?.entry(key).or_default().clone();
    let result = {
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        fetch(cache, z, x, y, download)
    };
    let mut tiles = TILES.lock().map_err(|e| e.to_string())?;
    // the map's own reference and this one: no one else waits on it
    if Arc::strong_count(&lock) == 2 {
        tiles.remove(&key);
    }
    result
}

fn fetch(cache: &Path, z: u32, x: u32, y: u32, download: Downloader) -> Result<Vec<u8>, String> {
    let path = cache.join(format!("{z}-{x}-{y}.png"));
    let fresh = std::fs::metadata(&path).and_then(|m| m.modified()).ok()
        .and_then(|t| t.elapsed().ok()).is_some_and(|age| age < Duration::from_secs(7 * 86400));
    if fresh {
        return std::fs::read(&path).map_err(|e| e.to_string());
    }
    let bytes = {
        let _download = Download::start();
        download(z, x, y)?
    };
    std::fs::create_dir_all(cache).map_err(|e| e.to_string())?;
    // written aside and renamed, so a reader never sees half a tile
    let part = cache.join(format!("{z}-{x}-{y}.png.part"));
    std::fs::write(&part, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};

    // the download gate is global, so these tests take turns
    static SERIAL: Mutex<()> = Mutex::new(());

    fn dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("immage-map-tiles-{}-{name}", std::process::id()))
    }

    #[test]
    fn same_tile_fetched_once() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let cache = dir("same");
        let calls = AtomicUsize::new(0);
        let results: Vec<_> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..4).map(|_| s.spawn(|| {
                tile(&cache, 3, 1, 2, &|_, _, _| {
                    calls.fetch_add(1, SeqCst);
                    std::thread::sleep(Duration::from_millis(100));
                    Ok(vec![1, 2, 3])
                })
            })).collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        assert_eq!(calls.load(SeqCst), 1);
        assert!(results.iter().all(|r| r.as_deref() == Ok(&[1u8, 2, 3][..])));
        assert!(!TILES.lock().unwrap().contains_key(&(3, 1, 2)));
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn at_most_two_downloads() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let cache = dir("gate");
        let live = AtomicUsize::new(0);
        let max = AtomicUsize::new(0);
        std::thread::scope(|s| {
            for i in 0..6 {
                let (cache, live, max) = (&cache, &live, &max);
                s.spawn(move || {
                    tile(cache, 5, i, 0, &|_, _, _| {
                        let now = live.fetch_add(1, SeqCst) + 1;
                        max.fetch_max(now, SeqCst);
                        std::thread::sleep(Duration::from_millis(100));
                        live.fetch_sub(1, SeqCst);
                        Ok(vec![0])
                    }).unwrap();
                });
            }
        });
        assert!(max.load(SeqCst) <= DOWNLOADS);
        assert_eq!(max.load(SeqCst), 2);
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn cached_tile_not_downloaded() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let cache = dir("cached");
        assert_eq!(tile(&cache, 2, 1, 1, &|_, _, _| Ok(vec![9, 8])).unwrap(), vec![9, 8]);
        let again = tile(&cache, 2, 1, 1, &|_, _, _| Err("must not download".into()));
        assert_eq!(again.unwrap(), vec![9, 8]);
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn failed_download_leaves_no_file() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let cache = dir("failed");
        let result = tile(&cache, 4, 3, 3, &|_, _, _| Err("offline".into()));
        assert_eq!(result, Err("offline".to_string()));
        assert!(!cache.join("4-3-3.png").exists());
        assert!(!cache.join("4-3-3.png.part").exists());
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn tile_coordinates_are_bounded() {
        assert!(valid_tile(0, 0, 0));
        assert!(valid_tile(19, (1 << 19) - 1, (1 << 19) - 1));
        assert!(!valid_tile(20, 0, 0));
        assert!(!valid_tile(0, 1, 0) && !valid_tile(0, 0, 1));
        assert!(!valid_tile(3, 8, 0) && !valid_tile(3, 0, 8));
        assert!(valid_tile(3, 7, 7));
        // a huge zoom must not overflow the shift
        assert!(!valid_tile(u32::MAX, 0, 0));
    }

    #[test]
    fn a_kept_tile_is_used_a_week_and_longer_offline() {
        let cache = dir("kept");
        let path = cache.join("vector").join("3-1-2");
        assert_eq!(kept_or(&path, WEEK, &|| Err("offline".into())), Err("offline".to_string()));
        assert!(!path.exists());
        assert_eq!(kept_or(&path, WEEK, &|| Ok(vec![1])).unwrap(), vec![1]);
        assert_eq!(kept_or(&path, WEEK, &|| Err("must not download".into())).unwrap(), vec![1]);
        aged(&path, 8);
        assert_eq!(kept(&path, WEEK), None);
        assert_eq!(kept_or(&path, WEEK, &|| Err("offline".into())).unwrap(), vec![1]);
        assert_eq!(kept_or(&path, WEEK, &|| Ok(vec![2])).unwrap(), vec![2]);
        assert_eq!(kept(&path, WEEK), Some(vec![2]));
        assert_eq!(std::fs::read_dir(cache.join("vector")).unwrap().count(), 1); // no .part left
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn a_server_that_timed_out_is_left_alone() {
        let slow = Slow(Mutex::new(None));
        // a quick refusal is asked again
        assert!(slow.unless(|| Err("refused".into())).is_err());
        assert_eq!(slow.unless(|| Ok(vec![1])).unwrap(), [1]);
        *slow.0.lock().unwrap() = Some(Instant::now());
        assert!(slow.unless(|| panic!("asked while left alone")).is_err());
        *slow.0.lock().unwrap() = Instant::now().checked_sub(LEFT_ALONE);
        assert_eq!(slow.unless(|| Ok(vec![2])).unwrap(), [2]);
    }

    #[test]
    fn a_kept_tile_asked_for_at_once_is_fetched_once() {
        let cache = dir("once");
        let path = cache.join("1-0-0");
        let calls = AtomicUsize::new(0);
        std::thread::scope(|s| for _ in 0..4 {
            s.spawn(|| assert_eq!(kept_or(&path, WEEK, &|| {
                calls.fetch_add(1, SeqCst);
                std::thread::sleep(Duration::from_millis(50));
                Ok(vec![7])
            }).unwrap(), vec![7]));
        });
        assert_eq!(calls.load(SeqCst), 1);
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn pruning_deletes_the_oldest_tiles_first() {
        let cache = dir("prune");
        for (name, days) in [("a", 3), ("b", 2), ("c", 1)] {
            keep(&cache.join(name), &[0; 10]).unwrap();
            aged(&cache.join(name), days);
        }
        prune(&cache, 30);
        assert!(cache.join("a").exists());
        prune(&cache, 20);
        assert!(!cache.join("a").exists() && cache.join("b").exists() && cache.join("c").exists());
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn the_planet_index_names_only_its_own_server() {
        let index = |url: &str| planet_template(format!(r#"{{"tiles":["{url}"]}}"#).as_bytes());
        let good = "https://tiles.openfreemap.org/planet/1/{z}/{x}/{y}.pbf";
        assert_eq!(index(good).unwrap(), good);
        assert!(index("https://example.com/{z}/{x}/{y}.pbf").is_err());
        assert!(index("https://tiles.openfreemap.org/planet").is_err());
        assert!(planet_template(b"{}").is_err() && planet_template(b"<html>").is_err());
    }

    fn aged(path: &Path, days: u64) {
        let when = std::time::SystemTime::now() - Duration::from_secs(days * 86400);
        std::fs::File::options().write(true).open(path).unwrap().set_modified(when).unwrap();
    }

    #[test]
    fn cache_is_fresh_for_seven_days_then_refetched() {
        let _s = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let cache = dir("age");
        tile(&cache, 2, 0, 0, &|_, _, _| Ok(vec![1])).unwrap();
        let file = cache.join("2-0-0.png");
        // 6 days old: still served from disk
        aged(&file, 6);
        assert_eq!(tile(&cache, 2, 0, 0, &|_, _, _| Err("must not download".into())).unwrap(), vec![1]);
        // 8 days old: downloaded again and replaced
        aged(&file, 8);
        assert_eq!(tile(&cache, 2, 0, 0, &|_, _, _| Ok(vec![2])).unwrap(), vec![2]);
        assert_eq!(std::fs::read(&file).unwrap(), vec![2]);
        // stale and offline: the error, not an old tile past its time
        aged(&file, 8);
        assert_eq!(tile(&cache, 2, 0, 0, &|_, _, _| Err("offline".into())), Err("offline".to_string()));
        let _ = std::fs::remove_dir_all(&cache);
    }
}
