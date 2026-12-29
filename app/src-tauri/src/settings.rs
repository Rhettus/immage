// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// the app's settings, in one settings.json in the runtime directory. values
// are strings, as in the web view's localStorage, so the page can keep its
// own keys here. Rust owns the file because a few settings are needed before
// the page exists (the webview renderer is read before GTK starts, the engine
// flags before it spawns), and a file the page cannot see could not be read
// by it. the keys under native. are those Rust reads itself
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

pub const FILE: &str = "settings.json";
const NATIVE: &str = "native.";
pub const RESOURCES: &str = "native.darktable-resources";
pub const GPU_EDITS: &str = "native.gpu-edits";
pub const RENDERER: &str = "native.webview-renderer";
// Preferences > General > AI assistant: "on" lets an assistant edit the open
// photo through assistant_window.rs; only assistant_window_set writes it, and
// setup reads it from memory
pub const ASSISTANT_WINDOW: &str = "native.assistant-window";
// Preferences > Modules > 3D LUT folder, written by the page; the engine takes
// it as darktable's plugins/darkroom/lut3d/def_path
pub const LUT_FOLDER: &str = "immage.lutFolder";
// Film Simulation > Films for new edits, written by the page: a film pack's
// id, or empty for darktable's own; the engine starts with it
pub const FILM_PACK: &str = "immage.filmPack";
// Preferences > Performance > Library workers, written by the page; the
// engine starts with it (engine.rs, thumb_threads), and transfers snapshot it
pub const THUMB_THREADS: &str = "immage.thumbThreads";

// each native key began as a one-value file of this name in the runtime
// directory
const LOOSE: [(&str, &str); 3] = [
    (RESOURCES, "darktable-resources"),
    (GPU_EDITS, "gpu-edits"),
    (RENDERER, "webview-renderer"),
];

pub type Map = BTreeMap<String, String>;

pub struct Settings {
    runtime: PathBuf,
    map: Mutex<Map>,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn parse(text: &str) -> Option<Map> {
    // a null or number would deserialize into a string map on some parsers;
    // insist on an object of strings so a damaged file is not half-trusted
    Map::deserialize(&mut serde_json::Deserializer::from_str(text)).ok()
}

// atomic: a crash between the write and the rename leaves the old file whole
fn write(runtime: &Path, map: &Map) -> Result<(), String> {
    std::fs::create_dir_all(runtime).map_err(|e| e.to_string())?;
    let tmp = runtime.join(format!("{FILE}.tmp"));
    let text = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    let result = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        std::fs::rename(&tmp, runtime.join(FILE))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

pub(crate) fn read_persisted(runtime: &Path) -> Option<Map> {
    parse(&std::fs::read_to_string(runtime.join(FILE)).ok()?)
}

// one key, without the store: renderer::init runs before Tauri exists. a
// native key still in its old loose file is read from there, so a first run
// after the move sees the user's choice before migrate has rewritten it
pub fn read_key(runtime: &Path, key: &str) -> Option<String> {
    let from_file = read_persisted(runtime).and_then(|mut map| map.remove(key));
    from_file.or_else(|| {
        let name = LOOSE.iter().find(|(k, _)| *k == key)?.1;
        std::fs::read_to_string(runtime.join(name)).ok().map(|s| s.trim().to_string())
    })
}

impl Settings {
    pub fn load(runtime: &Path) -> Settings {
        let path = runtime.join(FILE);
        let map = match std::fs::read_to_string(&path) {
            Ok(text) => parse(&text).unwrap_or_else(|| {
                let aside = runtime.join(format!("{FILE}.corrupt-{}", now()));
                eprintln!("settings: {} is not valid, moved to {}", path.display(), aside.display());
                if let Err(e) = std::fs::rename(&path, &aside) {
                    eprintln!("settings: cannot move it aside: {e}");
                }
                Map::new()
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
            Err(e) => {
                eprintln!("settings: cannot read {}: {e}", path.display());
                Map::new()
            }
        };
        Settings { runtime: runtime.to_path_buf(), map: Mutex::new(map) }
    }

    // the store as it is on disk, for a reader beside a running app
    // (cli.rs): nothing is moved or written, and a damaged file is an error
    pub fn read_only(runtime: &Path) -> Result<Settings, String> {
        let path = runtime.join(FILE);
        let mut map = match std::fs::read_to_string(&path) {
            Ok(text) => parse(&text).ok_or_else(|| format!("{} is damaged", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Map::new(),
            Err(e) => return Err(format!("{}: {e}", path.display())),
        };
        for (key, name) in LOOSE {
            if let (false, Ok(text)) = (map.contains_key(key), std::fs::read_to_string(runtime.join(name))) {
                map.insert(key.to_string(), text.trim().to_string());
            }
        }
        Ok(Settings { runtime: runtime.to_path_buf(), map: Mutex::new(map) })
    }

    // moves the loose files of the native keys into the store, once. a key
    // already in the store wins, and its loose file is only deleted
    pub fn migrate(&self) -> Result<(), String> {
        let mut map = self.map.lock().unwrap();
        let mut found = Vec::new();
        for (key, name) in LOOSE {
            let path = self.runtime.join(name);
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            if !map.contains_key(key) {
                map.insert(key.to_string(), text.trim().to_string());
            }
            found.push(path);
        }
        if found.is_empty() {
            return Ok(());
        }
        // the loose files go only after the store holds their values
        write(&self.runtime, &map)?;
        for path in found {
            let _ = std::fs::remove_file(path);
        }
        Ok(())
    }

    pub fn all(&self) -> Map {
        self.map.lock().unwrap().clone()
    }

    pub fn get(&self, key: &str) -> Option<String> {
        self.map.lock().unwrap().get(key).cloned()
    }

    // Restore's replacement of the whole map, native keys included, written
    // before the memory changes so a failed write leaves both as they were
    pub fn replace_all(&self, next: Map) -> Result<(), String> {
        let mut map = self.map.lock().unwrap();
        write(&self.runtime, &next)?;
        *map = next;
        Ok(())
    }

    // applies the batch (None removes), then writes once. the lock is held
    // across the write so two batches cannot reach the file out of order; on a
    // failed write the memory is rolled back to match the disk
    pub fn apply(&self, changes: HashMap<String, Option<String>>) -> Result<(), String> {
        let mut map = self.map.lock().unwrap();
        let mut next = map.clone();
        for (key, value) in changes {
            match value {
                Some(v) => next.insert(key, v),
                None => next.remove(&key),
            };
        }
        if next == *map {
            return Ok(());
        }
        write(&self.runtime, &next)?;
        *map = next;
        Ok(())
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.apply(HashMap::from([(key.to_string(), Some(value.to_string()))]))
    }
}

#[tauri::command]
#[specta::specta]
pub fn settings_all(settings: State<'_, Settings>) -> Map {
    settings.all()
}

// async so Tauri runs it off the main thread: the write fsyncs. native keys are
// refused here because only Rust's own setters may change them (they are
// validated there and read before the page exists)
#[tauri::command]
#[specta::specta]
pub async fn settings_set(
    app: tauri::AppHandle,
    settings: State<'_, Settings>,
    changes: HashMap<String, Option<String>>,
) -> Result<(), String> {
    if let Some(key) = changes.keys().find(|k| k.starts_with(NATIVE)) {
        return Err(format!("settings: {key} is set by the app, not the page"));
    }
    let immich_map_changed = changes.contains_key("immage.immichPathMap");
    let library_changed = changes.contains_key(crate::catalog_settings::LIBRARY_KEY);
    settings.apply(changes)?;
    if library_changed {
        if let Some(state) = tauri::Manager::try_state::<crate::AppState>(&app) {
            let runtime = state.runtime.clone();
            let cache = state.catalog_index.clone();
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let s = tauri::Manager::state::<Settings>(&app);
                let effective = crate::catalog_settings::effective_excluded_resolved(&s);
                if let Some(cache) = cache.as_ref() {
                    cache.set_excluded(effective);
                }
                let accel = crate::catalog_container::accelerator_root(&runtime);
                if let Some(db) = crate::catalog_cmds::db_if_open() {
                    match crate::catalog_cmds::sync_auto_sources(&db, &s, accel.as_deref()) {
                        Ok(added) => crate::catalog_cmds::start_auto_scans(&app, added),
                        Err(e) => eprintln!("catalog settings sync: {e}"),
                    }
                }
            });
        }
    }
    if immich_map_changed {
        if let Some(state) = tauri::Manager::try_state::<crate::AppState>(&app) {
            state.clip_providers.invalidate_immich();
            // the page saves the mapping on every keystroke, and a half-typed
            // path ("/m") would put every folder under it offline: refresh
            // once typing pauses. no lock; a later change supersedes this one
            static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let mine = GENERATION.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
            let (runtime, app) = (state.runtime.clone(), app.clone());
            // the importer's SQLite is read: a blocking thread, not this task's
            tauri::async_runtime::spawn_blocking(move || {
                std::thread::sleep(std::time::Duration::from_millis(1200));
                if GENERATION.load(std::sync::atomic::Ordering::Acquire) == mine {
                    crate::clip_providers::refresh_share_roots(&app, &runtime)
                }
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("immage-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn batch(items: &[(&str, Option<&str>)]) -> HashMap<String, Option<String>> {
        items.iter().map(|(k, v)| (k.to_string(), v.map(str::to_string))).collect()
    }

    #[test]
    fn round_trip_and_batch() {
        let d = dir("round");
        let s = Settings::load(&d);
        assert!(s.all().is_empty());
        s.apply(batch(&[("a", Some("1")), ("b", Some("2")), ("c", Some("3"))])).unwrap();
        s.apply(batch(&[("b", None), ("c", Some("x")), ("zz", None)])).unwrap();
        let again = Settings::load(&d);
        assert_eq!(again.all(), BTreeMap::from([("a".into(), "1".into()), ("c".into(), "x".into())]));
        assert_eq!(read_key(&d, "c").as_deref(), Some("x"));
        assert_eq!(read_key(&d, "b"), None);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn write_leaves_no_tmp_file() {
        let d = dir("tmp");
        let s = Settings::load(&d);
        s.set("k", "v").unwrap();
        assert!(d.join(FILE).is_file());
        assert!(!d.join(format!("{FILE}.tmp")).exists());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn corrupt_file_is_set_aside() {
        for bad in ["{not json", "[1,2]", "{\"a\": 1}"] {
            let d = dir("corrupt");
            std::fs::write(d.join(FILE), bad).unwrap();
            let s = Settings::load(&d);
            assert!(s.all().is_empty());
            assert!(!d.join(FILE).exists());
            let aside = std::fs::read_dir(&d).unwrap().filter_map(|e| e.ok())
                .any(|e| e.file_name().to_string_lossy().starts_with("settings.json.corrupt-"));
            assert!(aside, "{bad}");
            s.set("k", "v").unwrap();
            assert_eq!(Settings::load(&d).get("k").as_deref(), Some("v"));
            std::fs::remove_dir_all(d).unwrap();
        }
    }

    #[test]
    fn read_only_changes_nothing() {
        let d = dir("read-only");
        std::fs::write(d.join("gpu-edits"), "off\n").unwrap();
        assert_eq!(Settings::read_only(&d).unwrap().get(GPU_EDITS).as_deref(), Some("off"));
        assert!(d.join("gpu-edits").exists() && !d.join(FILE).exists());
        std::fs::write(d.join(FILE), "{damaged").unwrap();
        assert!(Settings::read_only(&d).is_err());
        assert_eq!(std::fs::read_to_string(d.join(FILE)).unwrap(), "{damaged");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn loose_files_migrate() {
        let d = dir("migrate");
        std::fs::write(d.join("darktable-resources"), "large\n").unwrap();
        std::fs::write(d.join("gpu-edits"), "off").unwrap();
        std::fs::write(d.join("webview-renderer"), "mesa").unwrap();
        // readable before the migration, as renderer::init does
        assert_eq!(read_key(&d, RENDERER).as_deref(), Some("mesa"));
        let s = Settings::load(&d);
        s.migrate().unwrap();
        for name in ["darktable-resources", "gpu-edits", "webview-renderer"] {
            assert!(!d.join(name).exists(), "{name}");
        }
        let again = Settings::load(&d);
        assert_eq!(again.get(RESOURCES).as_deref(), Some("large"));
        assert_eq!(again.get(GPU_EDITS).as_deref(), Some("off"));
        assert_eq!(again.get(RENDERER).as_deref(), Some("mesa"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn migration_keeps_a_stored_value() {
        let d = dir("migrate-keep");
        let s = Settings::load(&d);
        s.set(GPU_EDITS, "on").unwrap();
        std::fs::write(d.join("gpu-edits"), "off").unwrap();
        s.migrate().unwrap();
        assert!(!d.join("gpu-edits").exists());
        assert_eq!(read_key(&d, GPU_EDITS).as_deref(), Some("on"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn non_utf8_file_loads_empty_and_read_only_errors() {
        let d = dir("non-utf8");
        std::fs::write(d.join(FILE), [0xff_u8, 0xfe, 0x00]).unwrap();
        let s = Settings::load(&d);
        assert!(s.all().is_empty());
        assert!(Settings::read_only(&d).is_err());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn write_failure_rolls_back_in_memory_state() {
        let d = dir("write-fail");
        let s = Settings::load(&d);
        s.set("k", "initial").unwrap();
        // Make runtime/settings.json.tmp a directory so File::create(&tmp) fails deterministically.
        std::fs::create_dir(d.join(format!("{FILE}.tmp"))).unwrap();
        assert!(s.set("k", "updated").is_err());
        assert_eq!(s.get("k").as_deref(), Some("initial"));
        assert!(s.replace_all(BTreeMap::from([("k".into(), "replaced".into())])).is_err());
        assert_eq!(s.get("k").as_deref(), Some("initial"));
        std::fs::remove_dir_all(d).unwrap();
    }
}
