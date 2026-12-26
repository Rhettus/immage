#![allow(dead_code)] // Helpers are wired across Stages 1-6 of the search-cache migration.

// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! User-configured Library Index preferences in `settings.json`.
//!
//! `catalog.sqlite` is 100% derived and rebuildable; user intent (whether
//! automatic indexing is enabled, which directories are excluded, and per-root
//! scan overrides) lives here in `settings.json` so it survives catalog
//! rebuilds and is included automatically in Backup & Restore (`"settings"`).

use crate::clip_providers::path_within;
use crate::settings::Settings;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

pub const CATALOG_KEY: &str = "immage.catalog";
pub const LIBRARY_KEY: &str = "immage.library";

fn default_true() -> bool {
    true
}

/// Optional per-folder overrides for an indexed root.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SourcePrefs {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scan_policy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub treat_as_network: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_subfolders: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dir_skip: Option<bool>,
}

/// User-authored Library Index configuration stored under `immage.catalog`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CatalogSettings {
    /// Automatically index local folders from the Folders sidebar (on by default).
    /// Network/NAS mounts still start with `scan_policy = "manual"` until opted in.
    #[serde(default = "default_true")]
    pub auto_index: bool,
    /// Directories excluded from the Library Index (strict: never scanned,
    /// never persisted to `catalog.sqlite` even when browsed).
    #[serde(default)]
    pub excluded: Vec<String>,
    /// Folders of the Folders list the user took out of the Library Index:
    /// automatic indexing leaves them alone until they are added again.
    #[serde(default)]
    pub removed: Vec<String>,
    /// Per-root overrides keyed by normalized root path.
    #[serde(default)]
    pub source_prefs: BTreeMap<String, SourcePrefs>,
}

impl Default for CatalogSettings {
    fn default() -> Self {
        Self {
            auto_index: true,
            excluded: Vec::new(),
            removed: Vec::new(),
            source_prefs: BTreeMap::new(),
        }
    }
}

/// Normalizes a path lexically (strips redundant `.` and trailing separators).
pub fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        if c != Component::CurDir {
            out.push(c.as_os_str());
        }
    }
    out
}

pub fn load(settings: &Settings) -> CatalogSettings {
    settings
        .get(CATALOG_KEY)
        .and_then(|raw| serde_json::from_str::<CatalogSettings>(&raw).ok())
        .unwrap_or_default()
}

pub fn load_from_runtime(runtime: &Path) -> CatalogSettings {
    crate::settings::read_key(runtime, CATALOG_KEY)
        .and_then(|raw| serde_json::from_str::<CatalogSettings>(&raw).ok())
        .unwrap_or_default()
}

pub fn save(settings: &Settings, cfg: &CatalogSettings) -> Result<(), String> {
    let text = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
    settings.set(CATALOG_KEY, &text)
}

/// One change at a time: two commands that each load, edit and save would lose
/// one of the edits. Only writers take it, on blocking threads; taken after
/// `SYNC_LOCK` (catalog_cmds.rs) and before the settings store's own lock.
static WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Applies `edit` and saves when it changed something.
fn update(settings: &Settings, edit: impl FnOnce(&mut CatalogSettings)) -> Result<CatalogSettings, String> {
    let _one = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let before = load(settings);
    let mut cfg = before.clone();
    edit(&mut cfg);
    if cfg != before {
        save(settings, &cfg)?;
    }
    Ok(cfg)
}

/// Keeps `folders`, of the Folders list, out of automatic indexing.
pub fn keep_out(settings: &Settings, folders: &[String]) -> Result<CatalogSettings, String> {
    update(settings, |cfg| {
        for f in folders {
            if !cfg.removed.contains(f) {
                cfg.removed.push(f.clone());
            }
        }
        cfg.removed.sort();
    })
}

/// `path` was added again: it and the folders inside it may be indexed.
pub fn let_in(settings: &Settings, path: &Path) -> Result<CatalogSettings, String> {
    let root = normalize_path(path);
    update(settings, |cfg| cfg.removed.retain(|f| !path_within(&normalize_path(Path::new(f)), &root)))
}

/// Forgets removed folders that left the Folders list: one listed again later
/// is a new folder.
pub fn prune_removed(settings: &Settings) -> Result<CatalogSettings, String> {
    let listed = library_folders(settings);
    update(settings, |cfg| cfg.removed.retain(|f| listed.contains(f)))
}

fn library_list(settings: &Settings, field: &str) -> Vec<String> {
    let Some(raw) = settings.get(LIBRARY_KEY) else {
        return Vec::new();
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return Vec::new();
    };
    val[field]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect()
}

/// Folders configured in the Folders sidebar (`immage.library.folders`).
pub fn library_folders(settings: &Settings) -> Vec<String> {
    library_list(settings, "folders")
}

/// Hidden folders in `immage.library.hidden` (always treated as excluded).
pub fn library_hidden(settings: &Settings) -> Vec<String> {
    library_list(settings, "hidden")
}

/// Effective excluded directories: user exclusions unioned with hidden folders.
/// Lexical only (no filesystem I/O), safe on the main thread and for UI display.
pub fn effective_excluded(settings: &Settings) -> Vec<PathBuf> {
    let cfg = load(settings);
    let mut out: Vec<PathBuf> = Vec::new();
    for raw in cfg.excluded.into_iter().chain(library_hidden(settings)) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let norm = normalize_path(Path::new(trimmed));
        if norm.is_absolute() && !out.contains(&norm) {
            out.push(norm);
        }
    }
    out
}

fn canonical_path(path: &Path) -> Option<PathBuf> {
    if !crate::volumes::answering(path) {
        return None;
    }
    if let Ok(real) = std::fs::canonicalize(path) {
        return Some(normalize_path(&crate::cli_process::plain_path(real)));
    }
    // If the excluded directory itself does not exist yet, still resolve a symlinked ancestor.
    let mut cur = path;
    let mut tail = Vec::new();
    while let (Some(parent), Some(name)) = (cur.parent(), cur.file_name()) {
        tail.push(name);
        if let Ok(mut real) = std::fs::canonicalize(parent) {
            for part in tail.into_iter().rev() {
                real.push(part);
            }
            return Some(normalize_path(&crate::cli_process::plain_path(real)));
        }
        cur = parent;
    }
    None
}

/// Effective excluded directories plus their canonicalized targets (for symlinked
/// roots, which `catalog_sources::add_source` canonicalizes). Blocking: call only
/// on worker/blocking threads.
pub fn effective_excluded_resolved(settings: &Settings) -> Vec<PathBuf> {
    resolve_excluded(effective_excluded(settings))
}

/// `effective_excluded_resolved` of a list already read. Blocking, as that is.
pub fn resolve_excluded(mut out: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut extra = Vec::new();
    for p in &out {
        if let Some(real) = canonical_path(p) {
            if !out.contains(&real) && !extra.contains(&real) {
                extra.push(real);
            }
        }
    }
    out.extend(extra);
    out
}

/// True if `path` equals or lies inside any excluded directory.
pub fn is_excluded(path: &Path, excluded: &[PathBuf]) -> bool {
    let norm = normalize_path(path);
    excluded.iter().any(|ex| path_within(&norm, ex))
}

/// Excluded paths expressed relative to `source_root` (`'/'`-separated).
/// Returns `[""]` when `source_root` itself (or an ancestor) is excluded.
pub fn excluded_rel_paths(source_root: &Path, excluded: &[PathBuf]) -> Vec<String> {
    let root = normalize_path(source_root);
    if !root.is_absolute() {
        return Vec::new();
    }
    let mut rels = Vec::new();
    for ex in excluded {
        if path_within(&root, ex) {
            return vec![String::new()];
        }
        if path_within(ex, &root) {
            if let Ok(rel) = ex.strip_prefix(&root) {
                let s = rel.to_string_lossy().replace('\\', "/");
                let s = s.trim_matches('/').to_string();
                if s.is_empty() {
                    return vec![String::new()];
                }
                if !rels.contains(&s) {
                    rels.push(s);
                }
            }
        }
    }
    rels.sort();
    rels
}

/// Adds or removes a directory from `immage.catalog.excluded` and persists it.
pub fn set_excluded(settings: &Settings, path: &Path, exclude: bool) -> Result<CatalogSettings, String> {
    let norm = normalize_path(path);
    if !norm.is_absolute() {
        return Err("excluded directory must be an absolute path".into());
    }
    let key = norm.to_string_lossy().into_owned();
    update(settings, |cfg| {
        if exclude {
            if !cfg.excluded.iter().any(|p| normalize_path(Path::new(p)) == norm) {
                cfg.excluded.push(key);
                cfg.excluded.sort();
            }
        } else {
            cfg.excluded.retain(|p| normalize_path(Path::new(p)) != norm);
            // Include asks for the folder, even one taken out of the index before
            cfg.removed.retain(|p| normalize_path(Path::new(p)) != norm);
        }
    })
}

/// Updates `immage.catalog.autoIndex` and persists it.
pub fn set_auto_index(settings: &Settings, enabled: bool) -> Result<CatalogSettings, String> {
    update(settings, |cfg| cfg.auto_index = enabled)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_settings(name: &str) -> (tempfile::TempDir, Settings) {
        let dir = tempfile::tempdir().unwrap();
        let s = Settings::load(&dir.path().join(name));
        (dir, s)
    }

    #[test]
    fn default_auto_index_is_on() {
        let (_d, s) = temp_settings("default");
        let cfg = load(&s);
        assert!(cfg.auto_index);
        assert!(cfg.excluded.is_empty());
        assert!(cfg.source_prefs.is_empty());
    }

    #[test]
    fn round_trip_settings_and_exclusions() {
        let (_d, s) = temp_settings("rt");
        set_auto_index(&s, false).unwrap();
        set_excluded(&s, Path::new("/photos/Exports/"), true).unwrap();
        set_excluded(&s, Path::new("/photos/Temp"), true).unwrap();
        // duplicate with trailing slash does not add a second entry
        set_excluded(&s, Path::new("/photos/Exports"), true).unwrap();

        let cfg = load(&s);
        assert!(!cfg.auto_index);
        assert_eq!(cfg.excluded, vec!["/photos/Exports", "/photos/Temp"]);

        set_excluded(&s, Path::new("/photos/Exports"), false).unwrap();
        assert_eq!(load(&s).excluded, vec!["/photos/Temp"]);
    }

    #[test]
    fn effective_excluded_merges_hidden_and_respects_boundaries() {
        let (_d, s) = temp_settings("merge");
        s.set(LIBRARY_KEY, r#"{"folders":["/photos"],"hidden":["/photos/Private"]}"#).unwrap();
        set_excluded(&s, Path::new("/photos/Exports"), true).unwrap();

        let ex = effective_excluded(&s);
        assert!(is_excluded(Path::new("/photos/Exports"), &ex));
        assert!(is_excluded(Path::new("/photos/Exports/2026/img.jpg"), &ex));
        assert!(is_excluded(Path::new("/photos/Private/a.raw"), &ex));
        // sibling prefix must not match
        assert!(!is_excluded(Path::new("/photos/Exports2/img.jpg"), &ex));
        assert!(!is_excluded(Path::new("/photos/Keep/img.jpg"), &ex));
    }

    #[test]
    fn excluded_rel_paths_for_root_and_subfolders() {
        let ex = vec![PathBuf::from("/photos/Exports"), PathBuf::from("/photos/2026/Scratch"), PathBuf::from("/other/Temp")];
        assert_eq!(excluded_rel_paths(Path::new("/photos"), &ex), vec!["2026/Scratch", "Exports"]);
        // root itself excluded -> [""]
        assert_eq!(excluded_rel_paths(Path::new("/photos/Exports"), &ex), vec![""]);
        // descendant of excluded dir -> [""]
        assert_eq!(excluded_rel_paths(Path::new("/photos/Exports/Web"), &ex), vec![""]);
        // unrelated root -> empty
        assert!(excluded_rel_paths(Path::new("/archive"), &ex).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn effective_excluded_resolved_matches_symlinked_roots() {
        let (dir, s) = temp_settings("symlink");
        let real_root = dir.path().join("real");
        let exports = real_root.join("Exports");
        std::fs::create_dir_all(&exports).unwrap();
        let link_root = dir.path().join("link");
        std::os::unix::fs::symlink(&real_root, &link_root).unwrap();

        set_excluded(&s, &link_root.join("Exports"), true).unwrap();
        set_excluded(&s, &link_root.join("Future"), true).unwrap();

        let resolved = effective_excluded_resolved(&s);
        let canon_root = std::fs::canonicalize(&real_root).unwrap();
        assert!(is_excluded(&canon_root.join("Exports/a.jpg"), &resolved));
        assert!(is_excluded(&canon_root.join("Future/b.jpg"), &resolved));
        assert_eq!(excluded_rel_paths(&canon_root, &resolved), vec!["Exports", "Future"]);
    }
}
