// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Edit In: a photo handed to another application (DxO PureRAW, and later
// panorama, HDR and stacking tools) and the file it writes taken back, as
// Lightroom's plug-ins do. the application is started with the files, and
// the folders it writes to are watched by polling until each photo has its
// result. a result is remembered with its original, so the filmstrip shows
// it beside that photo wherever the application put it
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::library_ids::Photo;
use crate::typed_export::{ExportItem, ExportOptions};
use crate::AppState;

mod editor_document;
mod photo_craft;
pub(crate) use photo_craft::folder_writable;
use photo_craft::{
    copy_to_edit, is_tiff, preflight_many, PhotoCraftEdit, PhotoCraftError, PhotoCraftPreflight, TiffSource,
};

// Lock order: no mutex guards nest. File turns can nest only from the job ledger
// to returns. A turn finishes when its sender drops, including on error.
#[derive(Default)]
struct FileTurn(Mutex<Option<mpsc::Receiver<()>>>);

impl FileTurn {
    fn enter(&self) -> mpsc::Sender<()> {
        let (release, next) = mpsc::channel();
        let previous = self.0.lock().unwrap().replace(next);
        if let Some(previous) = previous {
            let _ = previous.recv();
        }
        release
    }
}

pub struct Plugins {
    returns_path: PathBuf,
    config_path: PathBuf,
    selectable_apps: Mutex<HashMap<String, String>>,
    // one reader or writer of the configuration at a time
    config_io: FileTurn,
    // Macro Studio's jobs, each in a folder of its own, and the ledger of
    // those whose results may still come (pending.json)
    jobs_dir: PathBuf,
    // The watcher releases its token. Cancel marks it inactive until then.
    live: Mutex<HashMap<u64, LiveWatch>>,
    // set while a PhotoCraft or Helicon Focus hand-off runs, so a second
    // one is refused. flags, not locks: nothing waits on them, and a
    // hand-off holds one through its renders and the editor's whole session
    photo_craft_busy: AtomicBool,
    helicon_busy: AtomicBool,
    // one reader or writer of the returns file at a time
    io: FileTurn,
    // and of the ledger
    jobs_io: FileTurn,
}

impl Plugins {
    pub fn new(returns_path: PathBuf) -> Self {
        let jobs_dir = returns_path.with_file_name("plugin-jobs");
        let config_path = returns_path.with_file_name("plugins.json");
        Plugins { returns_path, config_path, selectable_apps: Mutex::new(HashMap::new()), config_io: FileTurn::default(),
                  jobs_dir, live: Mutex::new(HashMap::new()), photo_craft_busy: AtomicBool::new(false),
                  helicon_busy: AtomicBool::new(false),
                  io: FileTurn::default(), jobs_io: FileTurn::default() }
    }

    // None when there is no file yet; a file that does not parse is as good
    // as an empty one, but still there, so nothing is migrated over it
    fn config_read(&self) -> Result<Option<Vec<PluginConfig>>, String> {
        match std::fs::read_to_string(&self.config_path) {
            Ok(text) => Ok(Some(serde_json::from_str(&text).unwrap_or_default())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("plugin settings: {error}")),
        }
    }

    fn config_write(&self, list: &[PluginConfig]) -> Result<(), String> {
        let tmp = self.config_path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, text).map_err(|e| format!("plugin settings: {e}"))?;
        std::fs::rename(&tmp, &self.config_path).map_err(|e| format!("plugin settings: {e}"))
    }

    // the plugins. the page's old localStorage list (`legacy`) is taken once,
    // when there is no plugins.json yet, and the file is made even when the
    // page has none, so the program paths in a later call are never believed.
    pub fn config(&self, legacy: Option<Vec<PluginConfig>>) -> Result<Vec<PluginConfig>, String> {
        let _io = self.config_io.enter();
        if let Some(mut list) = self.config_read()? {
            let mut changed = migrate_macro_settings(&mut list);
            for plugin in &mut list {
                changed |= normalize_pureraw_default(plugin);
            }
            if changed {
                self.config_write(&list)?;
            }
            return Ok(list);
        }
        let mut list: Vec<PluginConfig> = Vec::new();
        for mut p in legacy.unwrap_or_default() {
            if matches!(p.kind.as_str(), "photocraft" | "macro-studio" | "helicon-focus" | "dxo-pureraw")
                && !p.id.is_empty() && !list.iter().any(|o| o.id == p.id)
            {
                normalize_pureraw_default(&mut p);
                list.push(p);
            }
        }
        migrate_macro_settings(&mut list);
        self.config_write(&list)?;
        Ok(list)
    }

    // the page's edits to the list (names, choices, additions, removals). a
    // program path is kept from what is stored, by id, and is empty for a
    // new plugin: the page cannot set one here
    pub fn config_save(&self, list: Vec<PluginConfig>) -> Result<Vec<PluginConfig>, String> {
        let _io = self.config_io.enter();
        let stored = self.config_read()?.unwrap_or_default();
        let mut out: Vec<PluginConfig> = Vec::new();
        for mut p in list {
            if p.id.is_empty() || out.iter().any(|o| o.id == p.id) {
                continue;
            }
            if let Some(previous) = stored.iter().find(|o| o.id == p.id) {
                p.app.clone_from(&previous.app);
                p.kind.clone_from(&previous.kind);
            } else {
                p.app.clear();
            }
            normalize_pureraw_default(&mut p);
            out.push(p);
        }
        self.config_write(&out)?;
        Ok(out)
    }

    fn put_app(&self, id: &str, path: &str) -> Result<Vec<PluginConfig>, String> {
        let _io = self.config_io.enter();
        let mut list = self.config_read()?.unwrap_or_default();
        let index = list.iter().position(|p| p.id == id).ok_or_else(|| format!("unknown plugin {id}"))?;
        if list[index].kind == CUSTOM_KIND && list.iter().any(|p| p.id != id && p.app == path) {
            return Err("Program already added".into());
        }
        list[index].app = path.into();
        self.config_write(&list)?;
        Ok(list)
    }

    fn add_app(&self, mut plugin: PluginConfig) -> Result<Vec<PluginConfig>, String> {
        if self.selectable_apps.lock().unwrap().get(&plugin.app) != Some(&plugin.kind) {
            return Err("Application was not discovered or selected".into());
        }
        let _io = self.config_io.enter();
        let mut list = self.config_read()?.unwrap_or_default();
        if plugin.id.is_empty() || list.iter().any(|p| p.id == plugin.id || p.app == plugin.app
            || (p.kind == plugin.kind && plugin.kind != CUSTOM_KIND)) {
            return Err("Program already added or missing an ID".into());
        }
        normalize_pureraw_default(&mut plugin);
        list.push(plugin);
        self.config_write(&list)?;
        Ok(list)
    }

    fn ready_id(&self, id: &str) -> Result<(), String> {
        let _io = self.config_io.enter();
        self.config_read()?.unwrap_or_default().iter().any(|p| p.id == id).then_some(())
            .ok_or_else(|| format!("unknown plugin {id}"))
    }

    // the plugin an id names, with its application chosen
    pub(crate) fn ready(&self, id: &str) -> Result<PluginConfig, String> {
        let _io = self.config_io.enter();
        let p = self.config_read()?.unwrap_or_default().into_iter().find(|p| p.id == id)
            .ok_or_else(|| format!("unknown plugin {id}"))?;
        if p.app.is_empty() {
            return Err("choose its application in Preferences".into());
        }
        Ok(p)
    }

    fn load(&self) -> Vec<Return> {
        std::fs::read_to_string(&self.returns_path).ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    // written beside and renamed over, so a crash never leaves half a file
    fn store(&self, returns: &[Return]) -> Result<(), String> {
        let tmp = self.returns_path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(returns).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, text).map_err(|e| format!("plugin returns: {e}"))?;
        std::fs::rename(&tmp, &self.returns_path).map_err(|e| format!("plugin returns: {e}"))
    }

    // a result remembered with its original, in place of an earlier record
    // of the same file
    pub fn record(&self, r: Return) -> Result<(), String> {
        let _io = self.io.enter();
        let mut returns = self.load();
        returns.retain(|o| o.result != r.result);
        returns.push(r);
        self.store(&returns)
    }

    // a result remembered unless it is already, so a stack saved again to
    // the same file keeps what its first open did
    fn record_new(&self, r: Return) -> Result<(), String> {
        let _io = self.io.enter();
        let mut returns = self.load();
        if returns.iter().any(|o| o.result == r.result) {
            return Ok(());
        }
        returns.push(r);
        self.store(&returns)
    }

    // each result whose original is among a folder's files moves to just
    // after it, or joins it there when it lives in a folder not being read
    // (PureRAW's DxO subfolder). results deleted since are forgotten, of
    // this folder's originals only: a result on a share that has gone away
    // blocks its stat in the kernel for good, and every folder after it
    pub fn beside_originals(&self, files: &mut Vec<PathBuf>) -> Vec<Return> {
        let _io = self.io.enter();
        let mut returns = self.load();
        let before = returns.len();
        returns.retain(|r| {
            let result = Path::new(&r.result);
            !files.iter().any(|f| f == Path::new(&r.original)) || !crate::volumes::answering(result)
                || std::fs::metadata(result).map_or_else(
                    |error| error.kind() != std::io::ErrorKind::NotFound, |meta| meta.is_file(),
                )
        });
        if returns.len() != before {
            let _ = self.store(&returns);
        }
        for r in &returns {
            let (original, result) = (Path::new(&r.original), Path::new(&r.result));
            if !files.iter().any(|f| f == original) || crate::volumes::cached_offline(result) {
                continue;
            }
            files.retain(|f| f != result);
            let at = files.iter().position(|f| f == original).unwrap();
            // after the original and any result already put there
            let mut at = at + 1;
            while at < files.len() && returns.iter().any(|o| o.original == r.original && Path::new(&o.result) == files[at]) {
                at += 1;
            }
            files.insert(at, result.to_path_buf());
        }
        returns
    }
}

// a plugin as Preferences shows it (plugins.ts, PluginConfig)
#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct PluginConfig {
    pub id: String,
    pub kind: String,
    pub name: String,
    // the application's path; "" until chosen
    pub app: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub send: String,
    pub output_dir: String,
    pub on_return: HashMap<String, bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub look: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strategy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_dng: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tiff_where: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_copy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit_format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub edit_multi: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub save_back: Option<bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub hidden_modes: Vec<String>,
}

fn normalize_pureraw_default(plugin: &mut PluginConfig) -> bool {
    if is_raw_preprocessor(plugin) && !offers_raw_copy(plugin)
        && plugin.default_action.as_deref() == Some("rawcopy")
    {
        plugin.default_action = Some("ask".into());
        return true;
    }
    false
}

fn migrate_macro_settings(list: &mut [PluginConfig]) -> bool {
    let mut changed = false;
    for plugin in list.iter_mut().filter(|p| p.kind == "macro-studio") {
        if plugin.default_action.is_none() {
            plugin.default_action = Some(if plugin.send == "tiff" { "tiff" } else { "raw" }.into());
            changed = true;
        }
        changed |= !plugin.send.is_empty();
        plugin.send.clear();
    }
    changed
}

#[derive(Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename = "PluginReturn")]
pub struct Return {
    pub original: String,
    pub result: String,
    pub plugin: String,
    // whether its first open has had the plugin's settings (Lens off...)
    #[serde(default)]
    pub applied: bool,
}

// a file or folder name against a pattern whose * stands for anything,
// ignoring case
fn glob(pattern: &str, name: &str) -> bool {
    let (p, n) = (pattern.to_lowercase(), name.to_lowercase());
    let parts: Vec<&str> = p.split('*').collect();
    if parts.len() == 1 {
        return p == n;
    }
    let (first, last) = (parts[0], parts[parts.len() - 1]);
    if !n.starts_with(first) || n.len() < first.len() + last.len() || !n.ends_with(last) {
        return false;
    }
    let mut rest = &n[first.len()..n.len() - last.len()];
    for part in &parts[1..parts.len() - 1] {
        match rest.find(part) {
            Some(i) => rest = &rest[i + part.len()..],
            None => return false,
        }
    }
    true
}

// every path under `base` matching a pattern of /- or \-separated parts
fn find(base: &Path, parts: &[&str], out: &mut Vec<PathBuf>) {
    let Some((part, rest)) = parts.split_first() else { return };
    let Ok(rd) = std::fs::read_dir(base) else { return };
    for e in rd.flatten() {
        if !glob(part, &e.file_name().to_string_lossy()) {
            continue;
        }
        if rest.is_empty() {
            out.push(e.path());
        } else {
            find(&e.path(), rest, out);
        }
    }
}

fn app_folders() -> Vec<PathBuf> {
    let mut v = Vec::new();
    if cfg!(target_os = "macos") {
        v.push(PathBuf::from("/Applications"));
        if let Some(home) = std::env::var_os("HOME") {
            v.push(PathBuf::from(home).join("Applications"));
        }
    } else if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(p) = std::env::var_os(var) {
                v.push(PathBuf::from(p));
            }
        }
        // where a per-user installer puts it (Macro Studio's)
        if let Some(p) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(p).join("Programs"));
        }
    } else if cfg!(target_os = "linux") {
        v.extend([PathBuf::from("/usr/local/bin"), PathBuf::from("/usr/bin")]);
        if let Some(home) = std::env::var_os("HOME") {
            v.push(PathBuf::from(home).join(".local/bin"));
        }
    }
    v
}

const PRESET_APPS: &[(&str, &[&str])] = if cfg!(target_os = "macos") {
    &[
        ("photocraft", &["PhotoCraft.app"]),
        ("helicon-focus", &["HeliconFocus.app", "Helicon Focus*.app"]),
        ("dxo-pureraw", &["DxO PureRAW*.app"]),
        ("macro-studio", &["Macro Studio.app"]),
    ]
} else if cfg!(windows) {
    &[
        ("photocraft", &["PhotoCraft/photocraft.exe"]),
        ("helicon-focus", &["Helicon Software/Helicon Focus*/HeliconFocus.exe", "Helicon Focus/HeliconFocus.exe"]),
        ("dxo-pureraw", &["DxO/DxO PureRAW*/*PureRaw*.exe"]),
        ("macro-studio", &["Macro Studio/MacroStudio.exe"]),
    ]
} else {
    &[("photocraft", &["photocraft"])]
};

const CUSTOM_KIND: &str = "custom";

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginApp {
    path: String,
    kind: Option<String>,
}

fn selectable_app(state: &Plugins, path: PathBuf, kind: Option<&str>) -> Option<PluginApp> {
    let path = path.into_os_string().into_string().ok()?;
    state.selectable_apps.lock().unwrap().insert(path.clone(), kind.unwrap_or(CUSTOM_KIND).into());
    Some(PluginApp { path, kind: kind.map(str::to_owned) })
}

fn preset_app_kind(path: &Path) -> Option<&'static str> {
    let file = path.file_name()?.to_str()?;
    let named = PRESET_APPS.iter().find(|(kind, patterns)| {
        if cfg!(windows) && *kind == "dxo-pureraw" {
            return ["DxO.PureRaw.exe", "DxO PureRAW.exe", "DxOPureRAW.exe"].iter()
                .any(|name| file.eq_ignore_ascii_case(name));
        }
        patterns.iter().any(|pattern| glob(pattern.rsplit('/').next().unwrap_or(pattern), file))
    }).map(|(kind, _)| *kind);
    if named.is_some() {
        return named;
    }
    if is_appimage(path) && glob("PhotoCraft*.AppImage", file) {
        return Some("photocraft");
    }
    if cfg!(target_os = "macos") && app_extension(path, "app") {
        let name = bundle_executable(path)?;
        return PRESET_APPS.iter().find(|(_, patterns)| patterns.iter().any(|pattern| {
            pattern.strip_suffix(".app").is_some_and(|exec| glob(exec, &name))
        })).map(|(kind, _)| *kind).or_else(|| {
            name.eq_ignore_ascii_case("MacroStudio").then_some("macro-studio")
        });
    }
    None
}

fn bundle_executable(path: &Path) -> Option<String> {
    let output = std::process::Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleExecutable", "raw", "-expect", "string", "-o", "-"])
        .arg(path.join("Contents/Info.plist")).output().ok()?;
    let name = std::str::from_utf8(&output.stdout).ok()?.trim();
    (output.status.success() && !name.is_empty() && !name.contains(['/', '\\']) && name != "." && name != "..")
        .then(|| name.to_owned())
}

fn app_extension(path: &Path, extension: &str) -> bool {
    path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
}

fn is_selectable_application(path: &Path) -> bool {
    if cfg!(target_os = "macos") {
        return app_extension(path, "app") && path.join("Contents/Info.plist").is_file();
    }
    if cfg!(windows) {
        return app_extension(path, "exe") && path.is_file();
    }
    is_unix_executable(path)
}

#[cfg(unix)]
fn is_unix_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata().is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_unix_executable(_: &Path) -> bool { false }

fn windows_app_paths(registry: &str, env: impl Fn(&str) -> Option<String>) -> Vec<PathBuf> {
    registry.lines().filter_map(|line| {
        if !line.starts_with(char::is_whitespace) { return None; }
        let path = if let Some((_, value)) = line.split_once("REG_EXPAND_SZ") {
            let mut parts = value.trim().trim_matches('"').split('%');
            let mut path = parts.next()?.to_owned();
            while let Some(key) = parts.next() {
                path.push_str(&env(key)?);
                path.push_str(parts.next()?);
            }
            path
        } else {
            line.split_once("REG_SZ")?.1.trim().trim_matches('"').to_owned()
        };
        let drive = path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
            && path.as_bytes().get(1..3) == Some(b":\\");
        let unc = path.strip_prefix(r"\\").and_then(|tail| tail.split_once('\\'))
            .is_some_and(|(server, rest)| !server.is_empty() && server != "." && !rest.starts_with('\\') && rest.contains('\\'));
        ((drive || unc) && app_extension(Path::new(&path), "exe"))
            .then(|| PathBuf::from(path))
    }).collect()
}

fn desktop_exec(entry: &str) -> Option<&str> {
    let fields = entry.split_once("[Desktop Entry]")?.1.lines().map(str::trim)
        .skip_while(|line| line.is_empty()).take_while(|line| !line.starts_with('['));
    let value = |key: &str| fields.clone().find_map(|line| line.strip_prefix(key));
    if value("Type=") != Some("Application") || ["Hidden=", "NoDisplay=", "Terminal=", "DBusActivatable="].iter().any(|key| value(key) == Some("true")) {
        return None;
    }
    let exec = value("Exec=")?;
    let (program, args) = if let Some(quoted) = exec.strip_prefix('"') {
        quoted.split_once('"')?
    } else {
        exec.split_once(char::is_whitespace).unwrap_or((exec, ""))
    };
    if !args.split_whitespace().all(|arg| matches!(arg, "%f" | "%F" | "%u" | "%U")) { return None; }
    let name = Path::new(program).file_name()?.to_str()?;
    (Path::new(program).is_absolute() && !program.contains(['%', '\\']) && !matches!(name, "env" | "sh" | "bash" | "flatpak" | "snap" | "xdg-open"))
        .then_some(program)
}

fn desktop_apps() -> Vec<PathBuf> {
    if cfg!(windows) {
        return ["HKCU", "HKLM"].into_iter().flat_map(|hive| {
            let Some(root) = std::env::var_os("SystemRoot") else { return Vec::new(); };
            let output = editor_command(&PathBuf::from(root).join("System32/reg.exe"), true)
                .args(["query", &format!(r"{hive}\Software\Microsoft\Windows\CurrentVersion\App Paths"), "/s", "/ve"]).output();
            output.ok().filter(|out| out.status.success()).map_or_else(Vec::new, |out| {
                windows_app_paths(&String::from_utf8_lossy(&out.stdout), |key| std::env::var(key).ok())
            })
        }).collect();
    }
    let mut roots = vec![PathBuf::from("/usr/share/applications"), PathBuf::from("/usr/local/share/applications")];
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(PathBuf::from(home).join(".local/share/applications"));
    }
    roots.into_iter().filter(|root| crate::volumes::answering(root))
        .filter_map(|root| std::fs::read_dir(root).ok()).flatten().flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !app_extension(&path, "desktop") || !entry.file_type().ok()?.is_file() || !crate::volumes::answering(&path) {
                return None;
            }
            let contents = std::fs::read_to_string(path).ok()?;
            desktop_exec(&contents).map(PathBuf::from)
        }).collect()
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_find_apps(app: AppHandle) -> Result<Vec<PluginApp>, String> {
    plugin_io(app, |state| {
        let bases: Vec<_> = app_folders().into_iter().filter(|base| crate::volumes::answering(base)).collect();
        let mut apps = Vec::new();
        for &(kind, patterns) in PRESET_APPS {
            let mut paths = Vec::new();
            for base in &bases {
                for pattern in patterns {
                    find(base, &pattern.split('/').collect::<Vec<_>>(), &mut paths);
                }
            }
            paths.sort_by_cached_key(|path| std::cmp::Reverse(path.to_string_lossy().to_lowercase()));
            paths.dedup();
            apps.extend(paths.into_iter().filter(|path| crate::volumes::answering(path)
                && is_selectable_application(path)).filter_map(|path| selectable_app(state, path, Some(kind))));
        }
        let mut paths = if cfg!(target_os = "macos") {
            let mut paths = Vec::new();
            for base in &bases {
                if base.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
                    find(base, &["*.app"], &mut paths);
                }
            }
            paths
        } else {
            desktop_apps()
        };
        paths.sort_by_cached_key(|path| (path.file_name().unwrap_or_default().to_string_lossy().to_lowercase(), path.clone()));
        let mut seen: HashSet<_> = apps.iter().map(|app| PathBuf::from(&app.path)).collect();
        apps.extend(paths.into_iter().filter(|path| seen.insert(path.clone()) && crate::volumes::answering(path)
            && (!cfg!(target_os = "macos") || path.symlink_metadata().is_ok_and(|meta| meta.is_dir()))
            && is_selectable_application(path)).filter_map(|path| {
            let kind = preset_app_kind(&path);
            selectable_app(state, path, kind)
        }));
        Ok(apps)
    }).await
}

async fn plugin_io<T: Send + 'static>(app: AppHandle, work: impl FnOnce(&Plugins) -> Result<T, String> + Send + 'static)
    -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(app.state::<Plugins>().inner()))
        .await.map_err(|error| error.to_string())?
}

// the page's plugins, from plugins.json. `legacy` is what it kept in
// localStorage before Rust owned them: used only for the first run
#[tauri::command]
#[specta::specta]
pub async fn plugin_config(app: AppHandle, legacy: Option<Vec<PluginConfig>>) -> Result<Vec<PluginConfig>, String> {
    plugin_io(app, move |state| state.config(legacy)).await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_config_save(app: AppHandle, list: Vec<PluginConfig>) -> Result<Vec<PluginConfig>, String> {
    plugin_io(app, move |state| state.config_save(list)).await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_add_app(app: AppHandle, plugin: PluginConfig) -> Result<Vec<PluginConfig>, String> {
    plugin_io(app, move |state| state.add_app(plugin)).await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_pick_app(app: AppHandle) -> Result<Option<PluginApp>, String> {
    let Some(path) = pick_app(app.clone()).await? else { return Ok(None); };
    plugin_io(app, move |state| {
        let kind = preset_app_kind(&path);
        selectable_app(state, path, kind).map(Some).ok_or_else(|| "Application path is not UTF-8".into())
    }).await
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_choose_app(app: AppHandle, id: String) -> Result<Option<Vec<PluginConfig>>, String> {
    let check = id.clone();
    plugin_io(app.clone(), move |state| state.ready_id(&check)).await?;
    match pick_app(app.clone()).await? {
        Some(path) => plugin_io(app, move |state| state.put_app(&id, &path.to_string_lossy())).await.map(Some),
        None => Ok(None),
    }
}

async fn pick_app(handle: AppHandle) -> Result<Option<PathBuf>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = handle.dialog().file();
        dialog = if cfg!(windows) {
            dialog.add_filter("Applications", &["exe"])
        } else if cfg!(target_os = "macos") {
            dialog.set_directory("/Applications").add_filter("Applications", &["app"])
        } else {
            dialog
        };
        let path = dialog.blocking_pick_file().and_then(|file| file.into_path().ok());
        if let Some(path) = &path {
            if !crate::volumes::answering(path) { return Err("Application is on an unavailable volume".into()); }
            if !is_selectable_application(path) { return Err("Choose an application".into()); }
        }
        Ok(path)
    }).await.map_err(|e| e.to_string())?
}

const PHOTO_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "jpe", "tif", "tiff", "heic", "heif", "hif", "png", "avif", "webp", "jxl", "exr", "pfm",
    "ppm", "pgm", "pnm", "gif", "j2k", "jp2", "qoi", "bmp",
];

// a file a plugin may be given: an existing regular file with a photo
// extension. symlinks are resolved first, so a link named like a photo
// that points at a folder or another kind of file is refused
fn photo_file(path: &str) -> Result<(), String> {
    let real = std::fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
    if !real.is_file() {
        return Err(format!("{path} is not a file"));
    }
    let ext = real.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !PHOTO_EXTENSIONS.contains(&ext.as_str()) && !crate::immich_search::RAW_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("{path} is not a photo"));
    }
    Ok(())
}

fn launch_files(app: &str, files: &[PathBuf]) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        let out = std::process::Command::new("open").arg("-a").arg(app).args(files)
            .output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
    } else {
        let mut child = editor_command(Path::new(app), false).args(files).spawn().map_err(|e| e.to_string())?;
        std::thread::spawn(move || { let _ = child.wait(); });
    }
    Ok(())
}

fn is_raw_preprocessor(cfg: &PluginConfig) -> bool {
    cfg.kind == "dxo-pureraw" || cfg.kind == CUSTOM_KIND && cfg.strategy.as_deref() == Some("raw")
}

fn offers_raw_copy(cfg: &PluginConfig) -> bool {
    cfg.raw_copy.unwrap_or(cfg.kind != CUSTOM_KIND)
}

fn pureraw_config(plugins: &Plugins, id: &str, copy: bool) -> Result<PluginConfig, String> {
    let cfg = plugins.ready(id)?;
    if !is_raw_preprocessor(&cfg) { return Err("Choose a RAW preprocessor in Preferences".into()); }
    if copy && !offers_raw_copy(&cfg) { return Err("pureraw-copy-off".into()); }
    Ok(cfg)
}

const RAW_RESULTS_SUBFOLDER: &str = "DxO";
const RAW_RESULTS_SUBFOLDERS: &[&str] = &[RAW_RESULTS_SUBFOLDER, ""];

fn pureraw_folders(parent: &Path, output: Option<&Path>, custom: bool) -> (bool, bool, bool) {
    if !crate::volumes::answering(parent) { return (false, false, false); }
    let source_writable = folder_writable(parent);
    if custom && output.is_none() && source_writable { return (true, true, false); }
    let dxo = parent.join(RAW_RESULTS_SUBFOLDER);
    let destination = match output {
        Some(dir) => dir,
        None if !crate::volumes::answering(&dxo) => return (source_writable, false, false),
        None => match std::fs::symlink_metadata(&dxo) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => parent,
            _ => dxo.as_path(),
        },
    };
    let answering = crate::volumes::answering(destination);
    let writable = if destination == parent { source_writable } else { answering && folder_writable(destination) };
    (source_writable, writable, answering && !writable && photo_craft::volume_read_only(destination))
}

type PureRawPreflight = (bool, bool, bool, Option<String>);

#[tauri::command]
#[specta::specta]
pub async fn plugin_pure_raw_preflight(
    app: AppHandle, state: State<'_, AppState>, id: String, imgids: Vec<i64>,
) -> Result<Vec<PureRawPreflight>, String> {
    let photos = plugin_photos(&state, imgids)?;
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = pureraw_config(&app.state::<Plugins>(), &id, false)?;
        let output = (!cfg.output_dir.is_empty()).then(|| Path::new(&cfg.output_dir));
        let mut checked = HashMap::new();
        Ok(photos.iter().map(|(_, photo)| {
            let path = Path::new(&photo.path);
            let (source, results, read_only) = path.parent().map_or((false, false, false), |parent| {
                *checked.entry(parent).or_insert_with(|| pureraw_folders(parent, output, cfg.kind == CUSTOM_KIND))
            });
            let copy = (source && photos.len() == 1).then(|| photo_craft::next_copy_name(path)).flatten();
            (source, results, read_only, copy)
        }).collect())
    }).await.map_err(|e| e.to_string())?
}

fn pureraw_copy(source: &Path, folder: &Path) -> std::io::Result<PathBuf> {
    let staging = tempfile::tempdir_in(folder)?;
    let staged = staging.path().join(source.file_name().ok_or(std::io::ErrorKind::InvalidInput)?);
    std::fs::copy(source, &staged)?;
    let name = source.file_stem().unwrap_or_default().to_string_lossy();
    photo_craft::publish_named(&staged, folder, &name, |staged, target| {
        if target == source { return Err(std::io::ErrorKind::AlreadyExists.into()); }
        crate::move_cmds::rename_no_replace(staged, target)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_pure_raw(
    app: AppHandle, state: State<'_, AppState>, id: String, token: u64, imgids: Vec<i64>, copy: bool,
) -> Result<usize, String> {
    let photos = plugin_photos(&state, imgids)?;
    tauri::async_runtime::spawn_blocking(move || {
        let plugins = app.state::<Plugins>();
        let cfg = pureraw_config(&plugins, &id, copy)?;
        let output = (!cfg.output_dir.is_empty()).then(|| Path::new(&cfg.output_dir));
        let custom = cfg.kind == CUSTOM_KIND;
        let subfolders = if output.is_some() { &[] } else { RAW_RESULTS_SUBFOLDERS };
        let mut unique = HashSet::new();
        let mut originals = Vec::new();
        let mut checked = HashMap::new();
        let mut claims = Vec::new();
        for (_, photo) in photos {
            let source = PathBuf::from(photo.path);
            let parent = source.parent().ok_or("pureraw-folder")?;
            let (source_writable, results_writable, _) =
                *checked.entry(parent.to_path_buf()).or_insert_with(|| pureraw_folders(parent, output, custom));
            if !results_writable || copy && !source_writable || !crate::volumes::answering(&source) {
                return Err("pureraw-folder".into());
            }
            let real = std::fs::canonicalize(&source).map_err(|e| e.to_string())?;
            if !helicon_raw(&source) || !helicon_raw(&real) || !real.is_file() {
                return Err("Select RAW files only".into());
            }
            if !unique.insert(real.clone()) { continue; }
            let folder = std::fs::canonicalize(output.unwrap_or(parent)).map_err(|_| "pureraw-folder")?;
            let dirs = subfolders.iter().map(|sub| folder.join(sub)).chain(output.map(|_| folder.clone()));
            let mut dirs: HashSet<_> = dirs.map(|dir| {
                if crate::volumes::answering(&dir) { std::fs::canonicalize(&dir).unwrap_or(dir) }
                else { dir }
            }).collect();
            if copy && app_extension(&source, "dng") {
                dirs.insert(std::fs::canonicalize(parent).map_err(|_| "pureraw-folder")?);
            }
            for folder in dirs {
                let claim = PureRawClaim { original: real.clone(), folder, stem: stem(&source), custom };
                if claims.iter().any(|other: &PureRawClaim| other.folder == claim.folder
                    && (other.stem == claim.stem || custom && stems_overlap(&claim.stem, &other.stem))
                ) {
                    return Err("pureraw-ambiguous".into());
                }
                claims.push(claim);
            }
            originals.push(source);
        }
        if originals.is_empty() { return Err("Select at least one RAW".into()); }
        if token & DOCUMENT_WATCH != 0 || !plugins.start_watch(token, claims)? {
            return Err("A handoff already uses this watch token".into());
        }
        let mut sent = Vec::new();
        let start = (|| {
            for source in &originals {
                if !plugins.watching(token) { return Err("Handoff cancelled".into()); }
                let path = if copy {
                    let parent = source.parent().ok_or("pureraw-folder")?;
                    pureraw_copy(source, parent).map_err(|e| {
                        if !helicon_folder_writable(parent) { "pureraw-folder".into() } else { e.to_string() }
                    })?
                } else { source.clone() };
                sent.push(path);
            }
            let paths = |list: &[PathBuf]| list.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
            let watch = Watch {
                token, plugin: id.clone(), sources: paths(&sent), exts: vec!["dng".into()],
                match_: "prefix".into(), subfolders: subfolders.iter().map(|sub| (*sub).into()).collect(),
                output_dir: output.map(|_| cfg.output_dir.clone()), ignore: paths(&originals),
            };
            watch_files(app.clone(), &plugins, watch, false, None, Some(originals.clone()), || {
                if checked.keys().any(|parent| {
                    let (source, results, _) = pureraw_folders(parent, output, custom);
                    !results || copy && !source
                }) {
                    return Err("pureraw-folder".into());
                }
                if !plugins.watching(token) { return Err("Handoff cancelled".into()); }
                launch_files(&cfg.app, &sent)
            })
        })();
        if let Err(error) = start {
            plugins.live.lock().unwrap().remove(&token);
            return Err(if copy && !sent.is_empty() { "pureraw-copy-kept".into() } else { error });
        }
        Ok(sent.len())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_photo_craft_preflight(
    state: State<'_, AppState>, imgids: Vec<i64>, dimensions: Vec<(u32, u32)>, editor: Option<PluginConfig>,
) -> Result<(Vec<PhotoCraftPreflight>, Option<f64>, bool), PhotoCraftError> {
    let photos = plugin_photos(&state, imgids)?;
    folders_answering(&photos).await?;
    let tagged = state.tagged.clone();
    let editor_too_large = editor.is_some_and(|plugin| {
        let (raster, format) = editor_format(&plugin);
        let layers = raster && dimensions.len() > 1 && plugin.edit_multi.as_deref() == Some("layers");
        if layers {
            editor_document::too_large(&dimensions, true, format == "psd")
        } else {
            format == "psd" && dimensions.iter().any(|size| editor_document::too_large(std::slice::from_ref(size), false, true))
        }
    });
    let estimate = photocraft_psb_estimate(dimensions);
    let facts = tauri::async_runtime::spawn_blocking(move || {
        preflight_many(photos.iter().map(|(_, photo)| photo), |photo| {
            tagged.known_versions(&photo.path)
        })
    }).await.map_err(|e| e.to_string())??;
    Ok((facts, estimate, editor_too_large))
}

fn route(edit: Option<PhotoCraftEdit>, count: usize) -> Result<PhotoCraftEdit, PhotoCraftError> {
    let edit = edit.unwrap_or(PhotoCraftEdit::CopyWithAdjustments);
    match (edit, count) {
        (_, 0) => Err("Select at least one photo".into()),
        (PhotoCraftEdit::CopyWithAdjustments, _) | (_, 1) => Ok(edit),
        _ => Err("Select one local TIFF".into()),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_photo_craft(
    app: AppHandle,
    id: String, job: u64, imgids: Vec<i64>, edit: Option<PhotoCraftEdit>, allow_psb: bool, expected: Option<PluginConfig>,
) -> Result<Vec<String>, PhotoCraftError> {
    let plugin = plugin_io(app.clone(), {
        let id = id.clone();
        move |plugins| plugins.ready(&id)
    }).await.map_err(|error| if expected.is_some() { "editor-settings-changed".into() } else { error })?;
    let handle = app.clone();
    let plugins = handle.state::<Plugins>();
    let state = handle.state::<AppState>();
    let _handoff = Busy::claim(&plugins.photo_craft_busy).ok_or(if expected.is_some() {
        "editor-handoff-failed"
    } else { "A PhotoCraft handoff is already running" })?;
    if expected.is_some() {
        if expected.as_ref() != Some(&plugin) {
            return Err("editor-settings-changed".into());
        }
        return plugin_external_editor(app, state, job, imgids, edit, plugin).await;
    }
    if plugin.kind != "photocraft" {
        return Err("Choose PhotoCraft in Preferences".into());
    }
    let editor = PathBuf::from(plugin.app);
    let edit = route(edit, imgids.len())?;
    let photos = plugin_photos(&state, imgids)?;
    folders_answering(&photos).await?;
    let (_, first) = photos.first().ok_or("Select at least one photo")?;
    let source = PathBuf::from(&first.path);

    if edit != PhotoCraftEdit::CopyWithAdjustments {
        let first = first.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            let tiff = TiffSource::resolve(&source)?;
            if edit == PhotoCraftEdit::Original {
                tiff.check_original(&first, || app.state::<AppState>().tagged.known_versions(&first.path))?;
                watch_document(&app, &id, &source, &tiff.real, || open_photocraft(&editor, &tiff.real))?;
                return Ok(vec![source.to_string_lossy().into_owned()]);
            }
            let document = copy_to_edit(&tiff)?;
            open_photo_craft_copy(&app, &id, &source, &editor, &document).map(|path| vec![path])
        }).await.map_err(|e| e.to_string())?;
    }

    let folder = source.parent().ok_or("The first photo has no folder")?.to_path_buf();
    let name = source.file_stem().ok_or("The first photo has no filename")?.to_string_lossy().into_owned();
    let file = source.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let (cli, staging) = tauri::async_runtime::spawn_blocking({
        let folder = folder.clone();
        let editor = editor.clone();
        let file = file.clone();
        move || -> Result<_, PhotoCraftError> {
            if !folder_writable(&folder) {
                return Err(PhotoCraftError::FolderReadOnly { file });
            }
            let cli = photocraft_cli(&editor)?;
            let staging = tempfile::Builder::new().prefix(".immage-photocraft-")
                .tempdir_in(&folder).map_err(|e| {
                    PhotoCraftError::destination(&e, &folder, &file)
                        .unwrap_or_else(|| format!("Cannot write beside the first photo: {e}").into())
                })?;
            Ok((cli, staging))
        }
    }).await.map_err(|e| e.to_string())??;
    let rendered = render_plugin_tiffs(app.clone(), state, job, &photos, staging.path(), &[], 16).await?;

    tauri::async_runtime::spawn_blocking(move || {
        let dimensions = rendered.iter().map(|path| -> Result<_, image::ImageError> {
            image::ImageReader::open(path)?.into_dimensions()
        }).collect::<Result<Vec<_>, _>>().map_err(|e| PhotoCraftError::Copy { file: file.clone(), reason: e.to_string() })?;
        let estimate = photocraft_psb_estimate(dimensions);
        let build = |psb| build_photocraft_stack(&cli, staging.path(), &rendered, psb);
        let stack = match (estimate, allow_psb) {
            (Some(_), true) => build(true)?,
            (Some(_), false) => return Err(PhotoCraftError::PsbRequired { estimate }),
            (None, true) => build(false).or_else(|tiff| build(true).map_err(|psb| format!("{tiff}\n{psb}")))?,
            (None, false) => build(false).map_err(|_| PhotoCraftError::PsbRequired { estimate })?,
        };
        let document = publish_stack(&stack, &folder, &format!("{name}-Edit"))
            .map_err(|e| PhotoCraftError::destination(&e, &folder, &file)
                .unwrap_or_else(|| format!("Could not save the PhotoCraft document: {e}").into()))?;
        open_photo_craft_copy(&app, &id, &source, &editor, &document).map(|path| vec![path])
    }).await.map_err(|e| e.to_string())?
}

fn external_editor_mode(plugin: &PluginConfig, edit: PhotoCraftEdit, format: &str) -> bool {
    use PhotoCraftEdit::{Copy, CopyWithAdjustments, Original};
    let capable = [
        (CopyWithAdjustments, "copy-with-adjustments", matches!(format, "8tiff" | "16tiff" | "psd")),
        (Copy, "copy", true),
        (Original, "original", plugin.save_back == Some(true)),
    ];
    let offered = |(_, key, can): &(PhotoCraftEdit, &str, bool)| *can && !plugin.hidden_modes.iter().any(|mode| mode == key);
    let row = capable.iter().find(|(mode, _, _)| *mode == edit).unwrap();
    offered(row) || (!capable.iter().any(offered) && capable.iter().find(|(_, _, can)| *can) == Some(row))
}

fn editor_format(plugin: &PluginConfig) -> (bool, &str) {
    let raster = plugin.strategy.as_deref() == Some("raster");
    let format = match plugin.edit_format.as_deref() {
        Some(format @ ("16tiff" | "8tiff" | "psd")) => format,
        _ if raster => "16tiff",
        _ => "original",
    };
    (raster, format)
}

async fn plugin_external_editor(
    app: AppHandle, state: State<'_, AppState>, job: u64, imgids: Vec<i64>, edit: Option<PhotoCraftEdit>,
    plugin: PluginConfig,
) -> Result<Vec<String>, PhotoCraftError> {
    let (raster, format) = editor_format(&plugin);
    let layers = raster && imgids.len() > 1 && plugin.edit_multi.as_deref() == Some("layers");
    let Some(edit) = edit.filter(|edit| plugin.kind == CUSTOM_KIND && (raster || plugin.strategy.as_deref() == Some("generic"))
        && !imgids.is_empty() && external_editor_mode(&plugin, *edit, format) && (!layers || *edit == PhotoCraftEdit::CopyWithAdjustments))
    else { return Err("editor-mode-unavailable".into()); };
    let photos = plugin_photos(&state, imgids).map_err(|_| "editor-handoff-failed")?;
    folders_answering(&photos).await.map_err(|_| "editor-handoff-failed")?;
    let psd = format == "psd";
    let bpp = if format == "8tiff" { 8 } else { 16 };
    let editor = PathBuf::from(&plugin.app);
    let staging = tauri::async_runtime::spawn_blocking({
        let editor = editor.clone();
        let paths: Vec<_> = photos.iter().map(|(_, photo)| PathBuf::from(&photo.path)).collect();
        move || -> Result<_, PhotoCraftError> {
            validate_external_editor(&editor)?;
            if edit == PhotoCraftEdit::Original { return Ok(None); }
            for path in paths.iter().take(if layers { 1 } else { paths.len() }) {
                if !path.parent().is_some_and(folder_writable) {
                    return Err(PhotoCraftError::FolderReadOnly { file: path.file_name().unwrap_or_default().to_string_lossy().into_owned() });
                }
            }
            if edit == PhotoCraftEdit::CopyWithAdjustments {
                return tempfile::tempdir().map(Some).map_err(|_| "editor-handoff-failed".into());
            }
            Ok(None)
        }
    }).await.map_err(|_| "editor-handoff-failed")??;
    let rendered = if let Some(staging) = &staging {
        render_plugin_tiffs(app.clone(), state, job, &photos, staging.path(), &[], bpp).await
            .map_err(|_| "editor-handoff-failed")?
    } else { vec![] };
    tauri::async_runtime::spawn_blocking(move || {
        let plugins = app.state::<Plugins>();
        run_external_editor_handoff(
            &plugin,
            edit,
            raster,
            layers,
            psd,
            bpp,
            &editor,
            &photos,
            staging,
            &rendered,
            || plugins.ready(&plugin.id).ok().as_ref() == Some(&plugin),
            |path| app.state::<AppState>().tagged.known_versions(path),
            |monitored, run| watch_documents(&app, &plugin.id, monitored, None, run),
            |files| launch_files(&plugin.app, files),
        )
    }).await.map_err(|_| "editor-handoff-failed")?
}

#[allow(clippy::too_many_arguments)]
fn run_external_editor_handoff(
    plugin: &PluginConfig,
    edit: PhotoCraftEdit,
    raster: bool,
    layers: bool,
    psd: bool,
    bpp: i64,
    editor: &Path,
    photos: &[(i64, Photo)],
    staging: Option<tempfile::TempDir>,
    rendered: &[String],
    mut settings_unchanged: impl FnMut() -> bool,
    mut known_versions: impl FnMut(&str) -> Option<Vec<i64>>,
    watch: impl FnOnce(&[PathBuf], &mut dyn FnMut() -> Result<(), String>) -> Result<(), String>,
    mut launch: impl FnMut(&[PathBuf]) -> Result<(), String>,
) -> Result<Vec<String>, PhotoCraftError> {
    if !settings_unchanged() {
        return Err("editor-settings-changed".into());
    }
    validate_external_editor(editor)?;
    let paths: Vec<_> = photos.iter().map(|(_, photo)| PathBuf::from(&photo.path)).collect();
    let mut sent = Vec::new();
    let mut published = Vec::new();
    let mut attempted = 0;
    let mut partial = None;
    let result = (|| -> Result<(), PhotoCraftError> {
        if let Some(staging) = staging {
            let inputs: Vec<_> = rendered.iter().map(Path::new).collect();
            for (input, source) in inputs.iter().zip(&paths).take(if layers { 1 } else { paths.len() }) {
                let folder = source.parent().ok_or("editor-handoff-failed")?;
                if !crate::volumes::answering(folder) { return Err("editor-handoff-failed".into()); }
                let staged = if psd || layers {
                    let group = if layers { inputs.as_slice() } else { std::slice::from_ref(input) };
                    let output = staging.path().join(if psd { "document.psd" } else { "document.tif" });
                    editor_document::write(group, &output, psd, bpp == 16).map_err(|e| {
                        if e.downcast_ref::<std::io::Error>().is_some_and(|error| error.kind() == std::io::ErrorKind::FileTooLarge) {
                            PhotoCraftError::EditorSize
                        } else {
                            eprintln!("Could not encode external editor document: {e}");
                            PhotoCraftError::from("editor-handoff-failed")
                        }
                    })?;
                    output
                } else { input.to_path_buf() };
                let name = format!("{}-Edit", source.file_stem().unwrap_or_default().to_string_lossy());
                let target = publish_stack(&staged, folder, &name).map_err(|e| {
                    PhotoCraftError::destination(&e, folder, &source.file_name().unwrap_or_default().to_string_lossy())
                        .unwrap_or_else(|| "editor-handoff-failed".into())
                })?;
                published.push(editor_output_stamp(&target));
                sent.push(target);
            }
        } else {
            let mut sources = Vec::new();
            for (path, (_, photo)) in paths.iter().zip(photos) {
                if !crate::volumes::answering(path) { return Err("editor-handoff-failed".into()); }
                let source = TiffSource::for_photo(path)?;
                if !crate::library_cmds::photo_candidate(&source.real)
                    && !source.is_supported_raster() && !helicon_raw(&source.real) {
                    return Err(PhotoCraftError::Missing { file: source.file });
                }
                if raster && (!is_tiff(path) || !is_tiff(&source.real)) {
                    return Err("editor-mode-unavailable".into());
                }
                if edit == PhotoCraftEdit::Original {
                    source.check_original(photo, || known_versions(&photo.path))?;
                }
                sources.push(source);
            }
            for source in &sources {
                if edit == PhotoCraftEdit::Copy {
                    let target = copy_to_edit(source)?;
                    published.push(editor_output_stamp(&target));
                    sent.push(target);
                } else {
                    sent.push(source.real.clone());
                }
            }
        }
        if !settings_unchanged() {
            return Err("editor-settings-changed".into());
        }
        validate_external_editor(editor)?;
        let together = !raster && plugin.edit_multi.as_deref() == Some("together");
        let monitored = if edit == PhotoCraftEdit::Original { &paths } else { &sent };
        let mut refusal = None;
        let launched = watch(monitored, &mut || {
            let mut delivered = 0;
            for files in sent.chunks(if together { sent.len() } else { 1 }) {
                if edit == PhotoCraftEdit::Original {
                    let ready = photos.iter().skip(delivered).take(files.len()).try_for_each(|(_, photo)| {
                        let source = TiffSource::for_photo(Path::new(&photo.path))?;
                        source.check_original(photo, || known_versions(&photo.path))
                    });
                    if let Err(error) = ready {
                        if delivered == 0 {
                            refusal = Some(error);
                            return Err("editor-original-refused".into());
                        }
                        partial = Some(delivered);
                        break;
                    }
                }
                attempted += files.len();
                if let Err(error) = launch(files) {
                    if delivered == 0 { return Err(error); }
                    partial = Some(delivered);
                    break;
                }
                delivered += files.len();
            }
            Ok(())
        });
        if let Some(error) = refusal {
            return Err(error);
        }
        launched.map_err(|_| "editor-handoff-failed".into())
    })();
    if result.is_err() || partial.is_some() {
        for (path, stamp) in sent.iter().zip(published).skip(attempted) {
            if stamp.is_some_and(|stamp| editor_output_stamp(path) == Some(stamp)) {
                let _ = std::fs::remove_file(path);
            }
        }
    }
    result?;
    let mut delivered = if edit == PhotoCraftEdit::Original { paths } else { sent };
    if let Some(count) = partial { delivered.truncate(count); }
    let sent = delivered.into_iter().map(|path| path.to_string_lossy().into_owned()).collect();
    if partial.is_some() { Err(PhotoCraftError::Partial { sent }) } else { Ok(sent) }
}

fn editor_output_stamp(path: &Path) -> Option<FileStamp> {
    if !crate::volumes::answering(path) { return None; }
    let meta = std::fs::symlink_metadata(path).ok()?;
    meta.is_file().then(|| FileStamp::from(meta))
}

fn validate_external_editor(editor: &Path) -> Result<(), PhotoCraftError> {
    if !crate::volumes::answering(editor) { return Err("editor-app-unavailable".into()); }
    let executable = if cfg!(target_os = "macos") {
        let name = bundle_executable(editor).ok_or("editor-app-unavailable")?;
        editor.join("Contents/MacOS").join(name)
    } else { editor.to_path_buf() };
    if !crate::volumes::answering(&executable) ||
        !(if cfg!(unix) { is_unix_executable(&executable) } else { is_selectable_application(&executable) }) {
        return Err("editor-app-unavailable".into());
    }
    Ok(())
}

fn record_photo_craft_copy(plugins: &Plugins, id: &str, source: &Path, document: &Path) {
    // A return can introduce a file the library would not list. PSBs stay out.
    if is_tiff(document) {
        if let Err(e) = plugins.record(Return {
            original: source.to_string_lossy().into_owned(),
            result: document.to_string_lossy().into_owned(),
            plugin: id.to_owned(),
            applied: true,
        }) {
            eprintln!("{e}");
        }
    }
}

fn open_photo_craft_copy(
    app: &AppHandle, id: &str, source: &Path, editor: &Path, document: &Path,
) -> Result<String, PhotoCraftError> {
    record_photo_craft_copy(&app.state::<Plugins>(), id, source, document);
    watch_document(app, id, document, document, || open_photocraft(editor, document))
        .map_err(|e| format!("Saved {}, but PhotoCraft did not open it: {e}", document.display()))?;
    Ok(document.to_string_lossy().into_owned())
}

fn watch_document(
    app: &AppHandle, id: &str, path: &Path, document: &Path,
    launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let alias = std::fs::symlink_metadata(path).ok().filter(|m| m.is_symlink())
        .map(|_| (path.to_path_buf(), document.to_path_buf()));
    watch_documents(app, id, &[path.to_path_buf()], alias, launch)
}

fn watch_documents(
    app: &AppHandle, id: &str, paths: &[PathBuf], alias: Option<(PathBuf, PathBuf)>,
    launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let dirs: std::collections::BTreeSet<_> = paths.iter().map(|path| path.parent()).collect();
    let mut hasher = DefaultHasher::new();
    (&dirs, &alias).hash(&mut hasher);
    let token = hasher.finish() | DOCUMENT_WATCH;
    let watch = Watch {
        token, plugin: id.to_owned(), sources: paths.iter().map(|path| path.to_string_lossy().into_owned()).collect(),
        exts: vec![], match_: String::new(), subfolders: vec![String::new()],
        output_dir: None, ignore: vec![],
    };
    watch_files(app.clone(), &app.state::<Plugins>(), watch, true, alias, None, launch)
}

// a hand-off's busy flag, cleared when the hand-off ends however it ends
struct Busy<'a>(&'a AtomicBool);

impl<'a> Busy<'a> {
    fn claim(flag: &'a AtomicBool) -> Option<Self> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).ok().map(|_| Busy(flag))
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn editor_command(executable: &Path, headless: bool) -> std::process::Command {
    let mut command = std::process::Command::new(executable);
    #[cfg(windows)]
    if headless {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = headless;
    if cfg!(target_os = "linux") && std::env::var_os("APPDIR").is_some() {
        // Immage's AppImage loads its own GTK and WebKit libraries.
        for key in ["APPDIR", "APPIMAGE", "LD_LIBRARY_PATH", "LD_PRELOAD", "LD_AUDIT",
                    "WEBKIT_EXEC_PATH", "WEBKIT_INJECTED_BUNDLE_PATH", "GTK_PATH", "GTK_EXE_PREFIX",
                    "GTK_DATA_PREFIX", "GTK_IM_MODULE_FILE", "GIO_MODULE_DIR", "GI_TYPELIB_PATH",
                    "GSETTINGS_SCHEMA_DIR", "GDK_PIXBUF_MODULE_FILE"] {
            command.env_remove(key);
        }
    }
    command
}

fn photocraft_cli(editor: &Path) -> Result<PathBuf, String> {
    let cli = if cfg!(target_os = "macos") {
        editor.join("Contents/MacOS/photocraft-cli")
    } else if cfg!(windows) {
        editor.with_file_name("photocraft-cli.exe")
    } else if is_appimage(editor) {
        editor.to_path_buf()
    } else {
        editor.with_file_name("photocraft-cli")
    };
    if !cli.is_file() {
        return Err("Choose a PhotoCraft application with photocraft-cli in Preferences".into());
    }
    Ok(cli)
}

fn is_appimage(path: &Path) -> bool {
    cfg!(target_os = "linux")
        && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("appimage"))
}

fn open_photocraft(editor: &Path, document: &Path) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        let output = std::process::Command::new("open").arg("-a").arg(editor).arg(document)
            .output().map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
        }
    } else {
        let mut child = editor_command(editor, false).arg(document).spawn().map_err(|e| e.to_string())?;
        std::thread::spawn(move || { let _ = child.wait(); });
    }
    Ok(())
}

fn plugin_photos(state: &AppState, imgids: Vec<i64>) -> Result<Vec<(i64, Photo)>, String> {
    imgids.into_iter().map(|id| {
        state.tagged.known_photo(id).map(|photo| (id, photo))
            .ok_or_else(|| format!("Unknown photo {id}"))
    }).collect()
}

// the photos' folders, touched (canonicalized, staged in) only once each
// one's drive answers, so a share whose server has gone does not hang
// the hand-off
async fn folders_answering(photos: &[(i64, Photo)]) -> Result<(), String> {
    let folders: HashSet<PathBuf> = photos.iter()
        .filter_map(|(_, photo)| Path::new(&photo.path).parent().map(Path::to_path_buf)).collect();
    let silent = tauri::async_runtime::spawn_blocking(move || {
        folders.into_iter().find(|folder| !crate::volumes::answering(folder))
    }).await.map_err(|e| e.to_string())?;
    match silent {
        Some(folder) => Err(format!("{} is not answering", folder.display())),
        None => Ok(()),
    }
}

fn helicon_folder_writable(folder: &Path) -> bool {
    crate::volumes::answering(folder) && folder_writable(folder)
}

fn helicon_staging(folders: &[PathBuf]) -> Result<Vec<tempfile::TempDir>, String> {
    if let Some(folder) = folders.iter().find(|folder| !helicon_folder_writable(folder)) {
        return Err(format!("helicon-folder:{}", folder.display()));
    }
    folders.iter().map(|folder| tempfile::Builder::new().prefix(".immage-helicon-").tempdir_in(folder)
        .map_err(|e| e.to_string())).collect()
}

const STACK_INPUT_PREFIX: &str = "handoff-";
const STACK_INPUT_RETENTION: Duration = Duration::from_secs(7 * 24 * 3600);

fn stack_input_cache(app: &AppHandle) -> tauri::Result<PathBuf> {
    app.path().app_cache_dir().map(|cache| cache.join("focus-stacker-inputs"))
}

pub(crate) fn cleanup_stack_inputs(app: &AppHandle) {
    if let Ok(cache) = stack_input_cache(app) {
        if crate::volumes::answering(&cache) {
            prune_stack_inputs(&cache, SystemTime::now());
        }
    }
}

fn prune_stack_inputs(cache: &Path, now: SystemTime) {
    if !std::fs::symlink_metadata(cache).is_ok_and(|metadata| metadata.is_dir()) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(cache) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let is_handoff = name.to_str().and_then(|name| name.strip_prefix(STACK_INPUT_PREFIX))
            .is_some_and(|suffix| suffix.len() == 6 && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric()));
        if !is_handoff {
            continue;
        }
        let path = entry.path();
        if let Ok(metadata) = std::fs::symlink_metadata(&path) {
            if metadata.is_dir() && metadata.modified().ok()
                .and_then(|modified| now.duration_since(modified).ok())
                .is_some_and(|age| age >= STACK_INPUT_RETENTION)
            {
                let _ = std::fs::remove_dir_all(path);
            }
        }
    }
}

fn temporary_stack_inputs(cache: &Path) -> std::io::Result<tempfile::TempDir> {
    if !crate::volumes::answering(cache) {
        return Err(std::io::ErrorKind::TimedOut.into());
    }
    std::fs::create_dir_all(cache)?;
    if !std::fs::symlink_metadata(cache)?.is_dir() {
        return Err(std::io::ErrorKind::NotADirectory.into());
    }
    prune_stack_inputs(cache, SystemTime::now());
    tempfile::Builder::new().prefix(STACK_INPUT_PREFIX).rand_bytes(6).tempdir_in(cache)
}

async fn render_plugin_tiffs(
    app: AppHandle, state: State<'_, AppState>, job: u64, photos: &[(i64, Photo)], staging: &Path, beside: &[tempfile::TempDir], bpp: i64,
) -> Result<Vec<String>, String> {
    let items = photos.iter().map(|(imgid, photo)| {
        let file = Path::new(&photo.path).file_name().ok_or("A selected photo has no filename")?;
        let mut stem = file.to_string_lossy().into_owned();
        if photo.version > 0 {
            stem = format!("{stem} ({})", photo.version);
        }
        let subdir = beside.iter().find(|dir| dir.path().parent() == Path::new(&photo.path).parent())
            .and_then(|dir| dir.path().file_name()).map(|name| name.to_string_lossy().into_owned());
        let source_path = subdir.as_ref().map(|_| photo.path.clone());
        Ok(ExportItem { imgid: *imgid, stem, subdir, source_path, ..Default::default() })
    }).collect::<Result<Vec<_>, String>>()?;
    let count = items.len();
    let rendered = crate::export_cmds::export_images(app, state, job, items, ExportOptions {
        dir: staging.to_string_lossy().into_owned(),
        format: "tiff".into(),
        bpp: Some(bpp),
        color_space: "prophoto".into(),
        conflict: "unique".into(),
        ..Default::default()
    }).await?;
    if let Some(failure) = rendered.failed.first() {
        return Err(failure.error.clone());
    }
    if rendered.written.len() != count {
        return Err("Could not render every selected photo".into());
    }

    Ok(rendered.written)
}

#[derive(Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum HeliconMode {
    Raw,
    Tiff,
    AutoDng,
}

fn helicon_raw(path: &Path) -> bool {
    let ext = path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    crate::immich_search::RAW_EXTENSIONS.contains(&ext.as_str())
}

type StackPreflight = (Vec<bool>, Vec<bool>, Vec<bool>);

#[tauri::command]
#[specta::specta]
pub async fn plugin_helicon_preflight(
    state: State<'_, AppState>, imgids: Vec<i64>, beside: bool,
) -> Result<StackPreflight, String> {
    let photos = plugin_photos(&state, imgids)?;
    let raw = photos.iter().map(|(_, photo)| helicon_raw(Path::new(&photo.path))).collect();
    let (writable, read_only) = tauri::async_runtime::spawn_blocking(move || {
        let mut checked = HashMap::new();
        photos.iter().enumerate().map(|(index, (_, photo))| {
            if index > 0 && !beside {
                return (true, false);
            }
            Path::new(&photo.path).parent().map_or((false, false), |folder| {
                *checked.entry(folder).or_insert_with(|| {
                    if !crate::volumes::answering(folder) {
                        return (false, false);
                    }
                    let writable = folder_writable(folder);
                    (writable, !writable && photo_craft::volume_read_only(folder))
                })
            })
        }).unzip()
    }).await.map_err(|e| e.to_string())?;
    Ok((writable, raw, read_only))
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_helicon_focus(
    app: AppHandle, state: State<'_, AppState>,
    id: String, job: u64, imgids: Vec<i64>, mode: HeliconMode, expected: Option<PluginConfig>,
) -> Result<Option<Return>, String> {
    let plugin = plugin_io(app.clone(), {
        let id = id.clone();
        move |plugins| plugins.ready(&id)
    }).await.map_err(|error| if expected.is_some() { "helicon-settings-changed".into() } else { error })?;
    let custom = plugin.kind == CUSTOM_KIND && plugin.strategy.as_deref() == Some("stacker");
    if (custom || expected.is_some()) && expected.as_ref() != Some(&plugin) {
        return Err("helicon-settings-changed".into());
    }
    if !custom && (!cfg!(any(target_os = "macos", windows)) || plugin.kind != "helicon-focus") {
        return Err("Choose Helicon Focus in Preferences".into());
    }
    let automatic = matches!(mode, HeliconMode::AutoDng);
    let zerene = Path::new(&plugin.app).file_stem().and_then(|name| name.to_str())
        .is_some_and(|name| ["zerenestacker", "zerene stacker", "zerene-stacker", "zerenstk"].iter().any(|label| name.eq_ignore_ascii_case(label)));
    if custom && zerene && !matches!(mode, HeliconMode::Tiff) {
        return Err("helicon-raw-off".into());
    }
    if automatic && !plugin.auto_dng.unwrap_or(!custom) {
        return Err("helicon-auto-dng-off".into());
    }
    let editor = PathBuf::from(&plugin.app);
    let cli = tauri::async_runtime::spawn_blocking(move || {
        if !crate::volumes::answering(&editor) { return Err("helicon-app-unavailable"); }
        let cli = if cfg!(target_os = "macos") {
            let name = if custom { bundle_executable(&editor).ok_or("helicon-app-unavailable")? }
                else { "HeliconFocus".into() };
            editor.join("Contents/MacOS").join(name)
        } else {
            editor
        };
        if !crate::volumes::answering(&cli) || !(if cfg!(unix) { is_unix_executable(&cli) } else { cli.is_file() }) {
            return Err("helicon-app-unavailable");
        }
        Ok(cli)
    }).await.map_err(|e| e.to_string())??;
    let handle = app.clone();
    let plugins = handle.state::<Plugins>();
    let _handoff = Busy::claim(&plugins.helicon_busy).ok_or("A stack handoff is already running")?;

    let photos = plugin_photos(&state, imgids)?;
    folders_answering(&photos).await?;
    if photos.len() < 2 {
        return Err("Select at least two photos".into());
    }
    let original = photos[0].1.path.clone();
    let source = Path::new(&original);
    let folder = source.parent().ok_or("The first photo has no folder")?.to_path_buf();
    let name = source.file_stem().ok_or("The first photo has no filename")?.to_string_lossy().into_owned();
    let mut destinations = vec![folder.clone()];
    if matches!(mode, HeliconMode::Tiff) && plugin.tiff_where.as_deref() == Some("beside") {
        let mut seen = HashSet::from([folder.as_path()]);
        destinations.extend(photos.iter().filter_map(|(_, photo)| Path::new(&photo.path).parent())
            .filter(|path| seen.insert(path)).map(Path::to_path_buf));
    }
    let temporary = custom && matches!(mode, HeliconMode::Tiff) && plugin.tiff_where.as_deref() == Some("temp");
    let stack_cache = temporary.then(|| stack_input_cache(&app)
        .map_err(|_| "helicon-temp-unavailable".to_owned())).transpose()?;
    let stages = tauri::async_runtime::spawn_blocking(move || {
        if let Some(cache) = stack_cache {
            if !helicon_folder_writable(&destinations[0]) {
                return Err(format!("helicon-folder:{}", destinations[0].display()));
            }
            return temporary_stack_inputs(&cache).map(|stage| vec![stage])
                .map_err(|_| "helicon-temp-unavailable".to_owned());
        }
        helicon_staging(&destinations)
    })
        .await.map_err(|e| e.to_string())??;
    let tagged = state.tagged.clone();
    let rendered_inputs = if matches!(mode, HeliconMode::Tiff) {
        Some(render_plugin_tiffs(app.clone(), state, job, &photos, stages[0].path(), &stages[1..], 16).await?)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let inputs = if let Some(inputs) = rendered_inputs {
            inputs
        } else {
            let mut distinct = HashSet::new();
            let mut inputs = Vec::with_capacity(photos.len());
            for (imgid, photo) in &photos {
                photo_file(&photo.path)?;
                if !helicon_raw(Path::new(&photo.path)) {
                    return Err("Select RAW files or choose the TIFF handoff".into());
                }
                if photo.version != 0 {
                    let reply = tagged.request(tagged.tag(), json!({"cmd": "meta", "imgid": imgid}))?;
                    if reply["image"]["copy"].as_bool() != Some(false) {
                        return Err("Select distinct RAW files".into());
                    }
                }
                if !distinct.insert(photo.path.clone()) {
                    return Err("Select distinct RAW files".into());
                }
                inputs.push(photo.path.clone());
            }
            inputs
        };
        let staging = &stages[0];
        if custom && !automatic {
            let mut copies = Vec::new();
            let handoff = (|| {
                if matches!(mode, HeliconMode::Tiff) && !temporary {
                    for (input, (_, photo)) in inputs.iter().zip(&photos) {
                        let source = Path::new(&photo.path);
                        let target = source.parent().ok_or("The photo has no folder")?;
                        if !helicon_folder_writable(target) { return Err(format!("helicon-folder:{}", target.display())); }
                        let name = source.file_stem().unwrap_or_default().to_string_lossy();
                        copies.push(publish_stack(Path::new(input), target, &format!("{name}-Edit"))
                            .map_err(|error| error.to_string())?);
                    }
                }
                let files = if copies.is_empty() { inputs.iter().map(PathBuf::from).collect::<Vec<_>>() } else { copies.clone() };
                launch_files(&plugin.app, &files)
            })();
            if let Err(error) = handoff {
                for path in copies {
                    if crate::volumes::answering(&path) { let _ = std::fs::remove_file(path); }
                }
                return Err(error);
            }
            if temporary {
                for stage in stages { let _ = stage.keep(); }
            }
            return Ok(None);
        }
        let list = staging.path().join("inputs.txt");
        if inputs.iter().any(|path| path.contains(['\r', '\n'])) {
            return Err("Helicon Focus cannot read a filename containing a line break".to_string());
        }
        std::fs::write(&list, inputs.join("\n") + "\n").map_err(|e| format!("Could not list the source photos: {e}"))?;
        let plugins = app.state::<Plugins>();
        if !matches!(mode, HeliconMode::AutoDng) {
            let report = staging.path().join("outputs.txt");
            let mut command = if cfg!(target_os = "macos") {
                let mut open = std::process::Command::new("open");
                open.args(["-n", "-W", "-a"]).arg(&plugin.app).arg("--args");
                open
            } else {
                editor_command(&cli, false)
            };
            let mut child = command.arg("-i").arg(&list)
                .arg("-o").arg(&report)
                .arg("--preferred-output-path").arg(&folder)
                .spawn().map_err(|e| format!("Could not open Helicon Focus: {e}"))?;
            let mut reported = HashSet::new();
            // a stack of rendered TIFFs is no raw, whatever it is saved as:
            // marked applied, as a positive is, it opens without a stacked
            // raw's new-photo defaults
            let rendered = matches!(mode, HeliconMode::Tiff);
            let send_back = |result: String| {
                let r = Return { original: original.clone(), result, plugin: id.clone(), applied: rendered };
                if let Err(e) = plugins.record_new(r.clone()) {
                    eprintln!("{e}");
                }
                let _ = app.emit("plugin-returned", json!({
                    "token": job, "plugin": r.plugin, "original": r.original, "result": r.result,
                    "applied": r.applied,
                }));
            };
            loop {
                let status = child.try_wait().map_err(|e| format!("Could not wait for Helicon Focus: {e}"))?;
                if let Ok(saved) = std::fs::read_to_string(&report) {
                    // Helicon reports completed saves as newline-terminated absolute paths.
                    for result in saved.split_inclusive('\n').filter_map(|line| {
                        line.strip_suffix('\n').map(|path| path.strip_suffix('\r').unwrap_or(path))
                    }) {
                        // a save into the staging folder, beside the rendered
                        // TIFFs, is moved out once Helicon has quit
                        let path = Path::new(result);
                        if !path.is_absolute() || stages.iter().any(|dir| path.starts_with(dir.path()))
                            || inputs.iter().any(|input| input == result)
                            || photo_file(result).is_err() || !reported.insert(result.to_owned()) {
                            continue;
                        }
                        send_back(result.to_owned());
                    }
                }
                if let Some(status) = status {
                    let mut failure = None;
                    for stage in stages {
                        let (moved, kept) = rescue_staged(stage.path(), &inputs, &folder);
                        for path in moved {
                            reported.insert(path.clone());
                            send_back(path);
                        }
                        if let Some(e) = kept {
                            let left = stage.keep();
                            failure.get_or_insert_with(|| format!("Helicon Focus saved into {}, and Immage could not move it beside the photos: {e}",
                                left.display()));
                        }
                    }
                    if let Some(e) = failure {
                        return Err(e);
                    }
                    // Helicon, and `open -W` with it, can quit nonzero after
                    // saving; a session that sent a result back succeeded
                    return if status.success() || !reported.is_empty() {
                        Ok(None)
                    } else {
                        Err(format!("Could not open Helicon Focus ({status})"))
                    };
                }
                std::thread::sleep(POLL);
            }
        }

        let stack = staging.path().join("stack.dng");
        let mut save = std::ffi::OsString::from("-save:");
        save.push(&stack);
        let output = editor_command(&cli, true).args(["-silent", "-i"]).arg(list).arg(save)
            .output().map_err(|error| if custom { "helicon-no-dng".to_owned() }
                else { format!("Could not run Helicon Focus: {error}") })?;
        if !output.status.success() || !std::fs::metadata(&stack).is_ok_and(|m| m.is_file() && m.len() > 0) {
            let error = String::from_utf8_lossy(&output.stderr);
            let log = String::from_utf8_lossy(&output.stdout);
            let detail = error.lines().rev().find(|l| !l.trim().is_empty())
                .or_else(|| log.lines().rev().find(|l| !l.trim().is_empty())).unwrap_or_default();
            if custom { return Err("helicon-no-dng".into()); }
            return Err(format!("Helicon Focus did not save the DNG ({}). Check Helicon Focus Pro, Adobe DNG Converter and the Raw-in-DNG-out loader. {}", output.status, detail).trim_end().to_string());
        }
        let suffix = if custom { "stacked" } else { "Helicon" };
        let path = if custom && !helicon_folder_writable(&folder) {
            Err(std::io::Error::from(std::io::ErrorKind::NotConnected))
        } else {
            publish_stack(&stack, &folder, &format!("{name}-{suffix}"))
        };
        let path = match path {
            Ok(path) => path,
            Err(_) if custom => {
                let staged = stages.into_iter().next().unwrap().keep().join("stack.dng");
                return Err(format!("helicon-stack-kept:{}", staged.display()));
            }
            Err(error) => return Err(format!("Could not save the Helicon Focus stack: {error}")),
        };
        let result = Return { original, result: path.to_string_lossy().into_owned(), plugin: id, applied: false };
        plugins.record(result.clone())?;
        Ok(Some(result))
    }).await.map_err(|e| e.to_string())?
}

// the photos Helicon saved into a hand-off's staging folder, moved beside
// the source photos under their own names. what could not be moved stays,
// with the first error
fn rescue_staged(staging: &Path, inputs: &[String], folder: &Path) -> (Vec<String>, Option<String>) {
    let (mut moved, mut kept) = (Vec::new(), None);
    let Ok(entries) = std::fs::read_dir(staging) else { return (moved, kept) };
    let mut saved: Vec<PathBuf> = entries.flatten().map(|e| e.path())
        .filter(|p| !inputs.iter().any(|input| Path::new(input) == p))
        .filter(|p| photo_file(&p.to_string_lossy()).is_ok())
        .collect();
    saved.sort();
    for path in saved {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        match publish_stack(&path, folder, &stem) {
            Ok(target) => moved.push(target.to_string_lossy().into_owned()),
            Err(e) => { kept.get_or_insert_with(|| e.to_string()); }
        }
    }
    (moved, kept)
}

fn photocraft_psb_estimate(dimensions: impl IntoIterator<Item = (u32, u32)>) -> Option<f64> {
    let (mut width, mut height, mut layer_pixels) = (0, 0, 0u128);
    for (w, h) in dimensions {
        width = width.max(w);
        height = height.max(h);
        layer_pixels += u128::from(w) * u128::from(h);
    }
    // Budget four 16-bit channels per layer and for the merged canvas.
    // Keep space below classic TIFF's 4 GiB limit for layer data and metadata.
    let canvas_pixels = u128::from(width) * u128::from(height);
    let bytes = (layer_pixels + canvas_pixels) * 8;
    (bytes > 2 * (1 << 30)).then(|| bytes as f64 / (1u64 << 30) as f64)
}

fn build_photocraft_stack(cli: &Path, staging: &Path, photos: &[String], psb: bool) -> Result<PathBuf, String> {
    let params = json!({ "paths": photos }).to_string();
    let build = |extension, flags: &[&str]| {
        let stack = staging.join(format!("stack.{extension}"));
        let mut command = editor_command(cli, true);
        if is_appimage(cli) {
            command.arg("--cli");
        }
        let result = command.args(["run", "--new", r#"{"width":1,"height":1}"#,
                   "--cmd", "file.scripts.loadFilesIntoStack", "--params"])
            .arg(&params)
            .arg("--out").arg(&stack)
            .args(flags)
            .output().map_err(|e| format!("Could not run PhotoCraft: {e}"))?;
        if result.status.success() && stack.is_file() {
            Ok(stack)
        } else {
            Err(format!("PhotoCraft could not build the {extension} stack ({}): {}",
                        result.status, String::from_utf8_lossy(&result.stderr).trim()))
        }
    };

    if psb { build("psb", &[]) } else { build("tif", &["--tiff-layers", "--tiff-compression", "zip"]) }
}

fn publish_stack(stack: &Path, folder: &Path, name: &str) -> std::io::Result<PathBuf> {
    let local = if stack.parent().and_then(Path::parent) == Some(folder) {
        None
    } else {
        let local = tempfile::NamedTempFile::new_in(folder)?.into_temp_path();
        std::fs::copy(stack, &local)?;
        Some(local)
    };
    photo_craft::publish_named(stack, folder, name, |staged, target| {
        crate::move_cmds::rename_no_replace(local.as_deref().unwrap_or(staged), target)
    })
}

#[derive(Deserialize, specta::Type)]
#[serde(rename = "PluginWatch")]
pub struct Watch {
    token: u64,
    plugin: String,
    sources: Vec<String>,
    // the result's extensions, without the dot
    exts: Vec<String>,
    // "prefix": one result per source, named from it; "any": one result for
    // the lot (a panorama of several photos), given to the first
    #[serde(rename = "match")]
    match_: String,
    // looked in beside each source ("" is the source's own folder)
    subfolders: Vec<String>,
    // Preferences' Results folder, as editIn names it
    #[serde(rename = "outputDir")]
    output_dir: Option<String>,
    // files the hand-off wrote itself (TIFFs sent), never a result
    #[serde(default)]
    ignore: Vec<String>,
}

const POLL: Duration = Duration::from_secs(2);
const GIVE_UP: Duration = Duration::from_secs(3 * 3600);
// watches running at once; each holds a polling thread for up to GIVE_UP
const MAX_WATCHES: usize = 16;
const DOCUMENT_WATCH: u64 = 1 << 63;

struct PureRawClaim {
    original: PathBuf,
    folder: PathBuf,
    stem: String,
    custom: bool,
}

struct LiveWatch {
    cancelled_at: Option<Instant>,
    claims: Vec<PureRawClaim>,
}

impl Plugins {
    fn watching(&self, token: u64) -> bool {
        self.live.lock().unwrap().get(&token).is_some_and(|watch| watch.cancelled_at.is_none())
    }

    fn start_watch(&self, token: u64, claims: Vec<PureRawClaim>) -> Result<bool, String> {
        let mut live = self.live.lock().unwrap();
        live.retain(|_, watch| watch.claims.is_empty() || watch.cancelled_at.is_none_or(|at| at.elapsed() < GIVE_UP));
        if live.contains_key(&token) {
            return Ok(false);
        }
        let group = token & DOCUMENT_WATCH;
        if !claims.is_empty() && live.values().filter(|watch| !watch.claims.is_empty()).count() >= 4 * MAX_WATCHES {
            return Err("pureraw-reservations-full".into());
        }
        if live.iter().filter(|(id, watch)| (**id & DOCUMENT_WATCH) == group
            && (watch.cancelled_at.is_none() || watch.claims.is_empty())).count() >= MAX_WATCHES
        {
            return Err(format!("too many plugin watches are running ({MAX_WATCHES}); wait for one to finish or close an application"));
        }
        if claims.iter().any(|claim| live.values().flat_map(|watch| &watch.claims).any(|other|
            (!claim.custom && !other.custom && claim.original == other.original) || claim.folder == other.folder
                && stems_overlap(&claim.stem, &other.stem)
        )) {
            return Err("pureraw-overlap".into());
        }
        live.insert(token, LiveWatch { cancelled_at: None, claims });
        Ok(true)
    }
}

fn stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default()
}

fn stems_overlap(first: &str, second: &str) -> bool {
    stem_prefix(first, second) || stem_prefix(second, first)
}

fn stem_prefix(name: &str, base: &str) -> bool {
    name.strip_prefix(base).is_some_and(|suffix| suffix.chars().next().is_none_or(|c| !c.is_alphanumeric()))
}

// the source a result is named from: the longest stem it starts with, where
// the stem ends at a break in the name, so IMG_10's result is not IMG_1's
fn named_from<'a>(result: &Path, sources: &'a [PathBuf]) -> Option<&'a PathBuf> {
    let name = stem(result);
    sources.iter()
        .filter(|s| stem_prefix(&name, &stem(s)))
        .max_by_key(|s| stem(s).len())
}

fn pureraw_result(result: &Path, sources: &[PathBuf], output: Option<&Path>, subfolders: &[String]) -> Option<usize> {
    let name = stem(result);
    let mut matches: Vec<_> = sources.iter().enumerate().filter_map(|(index, source)| {
        let parent = source.parent()?;
        let folder = result.parent()?;
        if !output.map_or_else(|| subfolders.iter().any(|sub| folder == parent.join(sub)), |dir| dir == folder) {
            return None;
        }
        let base = stem(source);
        stem_prefix(&name, &base).then_some((base.len(), index))
    }).collect();
    matches.sort_unstable();
    let (length, index) = matches.pop()?;
    matches.last().is_none_or(|(next, _)| *next < length).then_some(index)
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileStamp {
    modified: SystemTime,
    size: u64,
    #[cfg(unix)]
    inode: u64,
}

impl From<std::fs::Metadata> for FileStamp {
    fn from(meta: std::fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self {
            modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
            size: meta.len(),
            #[cfg(unix)]
            inode: meta.ino(),
        }
    }
}

fn scan(
    dirs: &[PathBuf], exts: &[String], ignore: &HashSet<PathBuf>, documents: bool,
    alias: Option<&(PathBuf, PathBuf)>,
) -> HashMap<PathBuf, FileStamp> {
    let mut out = HashMap::new();
    for d in dirs {
        if !crate::volumes::answering(d) { continue; }
        let Ok(rd) = std::fs::read_dir(d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            let ext = p.extension().and_then(|x| x.to_str()).unwrap_or_default();
            if e.file_name().to_string_lossy().starts_with('.') || ignore.contains(&p) ||
                !(exts.iter().any(|x| x.eq_ignore_ascii_case(ext)) ||
                    documents && crate::library_cmds::photo_candidate(&p)) {
                continue;
            }
            if let Ok(m) = e.metadata() {
                if m.is_file() {
                    out.insert(p, FileStamp::from(m));
                }
            }
        }
    }
    if let Some((path, target)) = alias {
        if crate::volumes::answering(target) {
            if let Ok(m) = std::fs::metadata(target) {
                if m.is_file() {
                    out.insert(path.clone(), FileStamp::from(m));
                }
            }
        }
    }
    out
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_watch(app: AppHandle, watch: Watch) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let plugins = app.state::<Plugins>();
        plugins.ready(&watch.plugin)?;
        watch_files(app.clone(), &plugins, watch, false, None, None, || Ok(()))
    }).await.map_err(|e| e.to_string())?
}

fn watch_files(
    app: AppHandle, plugins: &Plugins, watch: Watch, documents: bool, alias: Option<(PathBuf, PathBuf)>,
    origins: Option<Vec<PathBuf>>, launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let sources: Vec<_> = watch.sources.iter().map(PathBuf::from).collect();
    let mut dirs: Vec<_> = sources.iter().filter_map(|s| s.parent())
        .flat_map(|parent| watch.subfolders.iter().map(move |sub| parent.join(sub)))
        .chain(watch.output_dir.as_ref().filter(|d| !d.is_empty()).map(PathBuf::from))
        .collect();
    dirs.sort_unstable();
    dirs.dedup();
    let mut ignore: HashSet<PathBuf> = watch.ignore.iter().map(PathBuf::from).collect();
    if !documents {
        ignore.extend(sources.iter().cloned());
    }
    // Take the baseline before launch, including when an editor saves immediately.
    let mut seen = scan(&dirs, &watch.exts, &ignore, documents, alias.as_ref());
    launch()?;
    if origins.is_none() {
        let started = plugins.start_watch(watch.token, vec![]);
        if !(if documents { started.unwrap_or(false) } else { started? }) {
            return Ok(());
        }
    }
    std::thread::spawn(move || {
        let plugins = app.state::<Plugins>();
        if let Some(origins) = &origins {
            let mut copies = Vec::new();
            for ((sent, origin), result) in sources.iter().zip(origins).zip(&watch.sources) {
                if sent == origin { continue; }
                if let Err(e) = plugins.record(Return {
                    original: origin.to_string_lossy().into_owned(), result: result.clone(),
                    plugin: watch.plugin.clone(), applied: true,
                }) {
                    eprintln!("{e}");
                }
                copies.push(result);
            }
            if !copies.is_empty() { let _ = app.emit("plugin-files-changed", copies); }
        }
        let mut previous = HashMap::new();
        let mut done = HashSet::new();
        let any = watch.match_ == "any";
        let started = Instant::now();
        let reason = loop {
            std::thread::sleep(POLL);
            if !plugins.watching(watch.token) {
                break "cancelled";
            }
            if started.elapsed() > GIVE_UP {
                break "timeout";
            }
            let now = scan(&dirs, &watch.exts, &ignore, documents, alias.as_ref());
            let mut fresh: Vec<_> = now.iter().filter(|(path, stamp)|
                stamp.size > 0 && previous.get(*path) == Some(*stamp) &&
                    seen.get(*path) != Some(*stamp)).collect();
            fresh.sort_unstable_by(|a, b| a.0.cmp(b.0));
            let mut changed = Vec::new();
            for (path, stamp) in fresh {
                if documents {
                    seen.insert(path.clone(), *stamp);
                    if let Some(text) = path.to_str() {
                        changed.push(text);
                    }
                    continue;
                }
                let index = if any {
                    (!sources.is_empty()).then_some(0)
                } else if origins.is_some() {
                    pureraw_result(path, &sources, watch.output_dir.as_deref().map(Path::new), &watch.subfolders)
                } else {
                    named_from(path, &sources).and_then(|s| sources.iter().position(|source| source == s))
                };
                let Some(index) = index.filter(|index| !done.contains(index)) else { continue };
                ignore.insert(path.clone());
                done.insert(index);
                if !plugins.watching(watch.token) { continue; }
                let original = &origins.as_ref().unwrap_or(&sources)[index];
                let r = Return {
                    original: original.to_string_lossy().into_owned(),
                    result: path.to_string_lossy().into_owned(),
                    plugin: watch.plugin.clone(),
                    applied: false,
                };
                if let Err(e) = plugins.record(r.clone()) {
                    eprintln!("{e}");
                }
                let _ = app.emit("plugin-returned", json!({
                    "token": watch.token, "plugin": r.plugin, "original": r.original, "result": r.result,
                }));
            }
            if !changed.is_empty() {
                let _ = app.emit("plugin-files-changed", changed);
            }
            previous = now;
            if !documents && ((any && !done.is_empty()) || done.len() == sources.len()) {
                break "done";
            }
        };
        if reason != "cancelled" || origins.is_none() {
            plugins.live.lock().unwrap().remove(&watch.token);
        }
        if !documents {
            let _ = app.emit("plugin-watch-end", json!({ "token": watch.token, "reason": reason }));
        }
    });
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn plugin_cancel(state: State<'_, Plugins>, token: u64) {
    if let Some(watch) = state.live.lock().unwrap().get_mut(&token) {
        watch.cancelled_at.get_or_insert_with(Instant::now);
    }
}

// every result taken back, with its original and plugin
#[tauri::command]
#[specta::specta]
pub async fn plugin_returns(app: AppHandle) -> Result<Vec<Return>, String> {
    plugin_io(app, |state| {
        state.drain_jobs();
        let _io = state.io.enter();
        Ok(state.load())
    }).await
}

// a result's first open has had its plugin's settings
#[tauri::command]
#[specta::specta]
pub async fn plugin_return_applied(app: AppHandle, result: String) -> Result<(), String> {
    plugin_io(app, move |state| {
        let _io = state.io.enter();
        let mut returns = state.load();
        for r in returns.iter_mut().filter(|r| r.result == result) {
            r.applied = true;
        }
        state.store(&returns)
    }).await
}

// Macro Studio, for focus stacking, speaks a protocol of its own, the one
// its Lightroom, Bridge and Capture One plugins use: a job manifest handed
// to the app, and a receipt it appends a line to as each stack is made and
// saved. both are defined in its bundle, macrostack/host_bridge/manifest.py
// (v1) and receipt.py (v1). Immage asks for review mode: each stack opens in
// Macro Studio's editor, and is reported only when the user saves it there,
// which can be long after the job itself is complete. so a job is kept in a
// ledger until every stack is saved or closed, and drained when a folder is
// read, for the saves that come after the watch has ended

const MS_RECEIPT_VERSION: u64 = 1;
const MS_POLL: Duration = Duration::from_secs(1);
// no record at all: the app never started, or never took the job
const MS_STARTUP: Duration = Duration::from_secs(90);
// it appends a heartbeat every 30 s while it stacks, so this much silence
// before the job is complete means it is gone
const MS_STALL: Duration = Duration::from_secs(300);
// a job left in the ledger this long is given up
const MS_KEEP_SECS: u64 = 30 * 86400;

#[derive(Deserialize, Serialize, specta::Type)]
#[serde(rename = "PluginStackFile")]
pub struct StackFile {
    path: String,
    // the photo a TIFF sent was written from, which names and places the result
    #[serde(default, skip_serializing_if = "Option::is_none")]
    origin_path: Option<String>,
}

#[derive(Deserialize, specta::Type)]
#[serde(rename = "PluginJob")]
pub struct Job {
    token: u64,
    plugin: String,
    // "original-raw" or "rendered" (TIFFs)
    mode: String,
    files: Vec<StackFile>,
    // "natural" or "enhanced"; none for the app's own default
    look: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Pending {
    job_id: String,
    token: u64,
    plugin: String,
    receipt: String,
    dir: String,
    started: u64,
}

fn manifest_json(job: &Job, job_id: &str, receipt: &Path, host_version: &str) -> serde_json::Value {
    let mut m = json!({
        "version": 1,
        "job_id": job_id,
        "host": "immage",
        "host_version": host_version,
        "mode": job.mode,
        "files": job.files,
        "return_mode": "review",
        "receipt_path": receipt.to_string_lossy(),
    });
    if let Some(look) = job.look.as_deref().filter(|l| *l == "natural" || *l == "enhanced") {
        m["look"] = json!(look);
    }
    m
}

// the receipt's records; a line that does not parse is the one being
// written, and is read again next time
fn receipt_records(path: &Path) -> Vec<serde_json::Value> {
    let Ok(text) = std::fs::read_to_string(path) else { return Vec::new() };
    text.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter(|r| r.is_object())
        .collect()
}

fn kind_of(r: &serde_json::Value) -> &str {
    r["type"].as_str().unwrap_or("")
}

// the stacks open in Macro Studio and neither saved nor closed, by index:
// a stack saved twice is still one stack
fn outstanding(records: &[serde_json::Value]) -> usize {
    let (mut ready, mut settled) = (HashSet::new(), HashSet::new());
    for r in records {
        let i = r["stack_index"].as_i64().unwrap_or(0);
        match kind_of(r) {
            "stack_ready" => { ready.insert(i); }
            "stack_done" | "stack_error" => { settled.insert(i); }
            _ => {}
        }
    }
    ready.difference(&settled).count()
}

// job_complete or job_error, once the app is done with the job's stacking
fn terminal(records: &[serde_json::Value]) -> Option<&serde_json::Value> {
    records.iter().find(|r| matches!(kind_of(r), "job_complete" | "job_error"))
}

// a saved stack's file, with the first photo it was made from
fn saved(r: &serde_json::Value, plugin: &str, rendered: bool) -> Option<Return> {
    if kind_of(r) != "stack_done" {
        return None;
    }
    let result = r["output_path"].as_str()?;
    let original = r["origin_paths"].get(0).or_else(|| r["source_paths"].get(0))?.as_str()?;
    Some(Return { original: original.into(), result: result.into(), plugin: plugin.into(), applied: rendered })
}

// the app the job goes to: the one chosen in Preferences, else where Macro
// Studio says it lives (it writes host-integration.json on every launch)
fn ms_executable(chosen: &str) -> Option<PathBuf> {
    let p = PathBuf::from(chosen);
    let p = if p.extension().is_some_and(|x| x == "app") { p.join("Contents/MacOS/MacroStudio") } else { p };
    if crate::volumes::answering(&p) && p.is_file() {
        return Some(p);
    }
    let integration = if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?).join("MacroStudio")
    } else {
        PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support/MacroStudio")
    }
    .join("host-integration.json");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(integration).ok()?).ok()?;
    Some(PathBuf::from(v["app_path"].as_str()?)).filter(|p| crate::volumes::answering(p) && p.is_file())
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl Plugins {
    fn ledger_path(&self) -> PathBuf {
        self.jobs_dir.join("pending.json")
    }

    fn ledger(&self) -> Result<Vec<Pending>, String> {
        match std::fs::read_to_string(self.ledger_path()) {
            Ok(text) => serde_json::from_str(&text).map_err(|error| error.to_string()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(error.to_string()),
        }
    }

    fn store_ledger(&self, list: &[Pending]) -> Result<(), String> {
        let path = self.ledger_path();
        let tmp = path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, text).map_err(|e| format!("plugin jobs: {e}"))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("plugin jobs: {e}"))
    }

    fn remember_job(&self, p: Pending) -> Result<(), String> {
        let _io = self.jobs_io.enter();
        let mut list = self.ledger()?;
        if list.iter().any(|job| job.job_id == p.job_id) {
            return Err("macro-job-busy".into());
        }
        list.push(p);
        self.store_ledger(&list)
    }

    // every stack saved since, taken back; a job whose stacks are all saved
    // or closed, or that never started, is retired with its folder. a job
    // still being watched is left to its watcher
    pub fn drain_jobs(&self) {
        let _io = self.jobs_io.enter();
        let Ok(list) = self.ledger() else { return };
        if list.is_empty() {
            return;
        }
        let live: HashSet<_> = self.live.lock().unwrap().keys().copied().collect();
        let now = now_secs();
        let mut keep = Vec::new();
        for p in list {
            if live.contains(&p.token) {
                keep.push(p);
                continue;
            }
            let records = receipt_records(Path::new(&p.receipt));
            let rendered = std::fs::read_to_string(Path::new(&p.dir).join("job.msjob")).ok()
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .is_some_and(|job| job["mode"] == "rendered");
            for r in records.iter().filter_map(|r| saved(r, &p.plugin, rendered)) {
                if let Err(e) = self.record_new(r) {
                    eprintln!("{e}");
                }
            }
            let settled = terminal(&records).is_some() && outstanding(&records) == 0;
            let lost = records.is_empty() && now.saturating_sub(p.started) > 86400;
            if settled || lost || now.saturating_sub(p.started) > MS_KEEP_SECS {
                let _ = std::fs::remove_dir_all(&p.dir);
            } else {
                keep.push(p);
            }
        }
        if let Err(e) = self.store_ledger(&keep) {
            eprintln!("{e}");
        }
    }
}

// a job handed to Macro Studio, then its receipt watched in the background:
// each saved stack is remembered and announced as "plugin-returned", and
// "plugin-watch-end" says why the wait ended (done, cancelled, timeout,
// startup, stalled, protocol, stopped or error, the last two with the app's
// message)
#[tauri::command]
#[specta::specta]
pub async fn plugin_job(app: AppHandle, job: Job) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || start_macro_job(app, job))
        .await.map_err(|error| error.to_string())?
}

fn publish_and_spawn(version: &str, state: &Plugins, job: &Job, exe: PathBuf)
    -> Result<(std::process::Child, PathBuf), String> {
    let job_id = format!("immage-{}", job.token);
    std::fs::create_dir_all(&state.jobs_dir).map_err(|e| e.to_string())?;
    let temp = tempfile::Builder::new().prefix(&job_id).tempdir_in(&state.jobs_dir)
        .map_err(|e| e.to_string())?;
    let dir = temp.path();
    let receipt = dir.join("job.receipt.jsonl");
    let manifest = dir.join("job.msjob");
    let text = manifest_json(job, &job_id, &receipt, version).to_string();
    std::fs::write(&manifest, text).map_err(|e| format!("plugin job: {e}"))?;
    // in the ledger before the app starts, so a stack saved while Immage is
    // closed is still taken back
    state.remember_job(Pending {
        job_id, token: job.token, plugin: job.plugin.clone(), receipt: receipt.to_string_lossy().into_owned(),
        dir: dir.to_string_lossy().into_owned(), started: now_secs(),
    })?;
    // the executable itself, as Macro Studio's Lightroom plugin starts it: a
    // second instance hands the job to one running already, and exits
    let mut cmd = std::process::Command::new(&exe);
    if !cfg!(windows) {
        cmd.arg("--job");
    }
    let child = cmd.arg(&manifest)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
        .spawn().map_err(|e| format!("could not start Macro Studio: {e}"));
    if child.is_err() {
        let _turn = state.jobs_io.enter();
        let cleanup = state.ledger().and_then(|mut jobs| {
            jobs.retain(|job| Path::new(&job.dir) != dir);
            state.store_ledger(&jobs)
        });
        if let Err(error) = cleanup {
            let _ = temp.keep();
            return Err(format!("could not clear the failed Macro Studio job: {error}"));
        }
    }
    let child = child?;
    let _ = temp.keep();
    Ok((child, receipt))
}

fn start_macro_job(app: AppHandle, job: Job) -> Result<(), String> {
    let state = app.state::<Plugins>();
    if job.mode != "original-raw" && job.mode != "rendered" {
        return Err(format!("unknown mode {}", job.mode));
    }
    let cfg = state.ready(&job.plugin)?;
    if cfg.kind != "macro-studio" {
        return Err(format!("{} does not take jobs", cfg.name));
    }
    if job.files.len() < 2 { return Err("macro-minimum".into()); }
    let rendered = job.mode == "rendered";
    let mut sources = HashSet::new();
    for (i, file) in job.files.iter().enumerate() {
        let path = Path::new(&file.path);
        let origin = Path::new(file.origin_path.as_deref().unwrap_or(&file.path));
        if rendered != file.origin_path.is_some() || (rendered && !is_tiff(path)) || path.parent() != origin.parent() {
            return Err("macro-export-context".into());
        }
        if !crate::volumes::answering(origin) { return Err("macro-source-unavailable".into()); }
        let source = origin.canonicalize().map_err(|error| error.to_string())?;
        if !rendered && !helicon_raw(&source) { return Err("macro-raw-required".into()); }
        if !sources.insert(source) { return Err("macro-distinct".into()); }
        if (rendered || i == 0) && !origin.parent().is_some_and(folder_writable) {
            return Err("macro-folder-read-only".into());
        }
        photo_file(&file.path)?;
    }
    let exe = ms_executable(&cfg.app).ok_or("Macro Studio was not found; choose it in Preferences")?;
    if job.token & DOCUMENT_WATCH != 0 || !state.start_watch(job.token, vec![])? {
        return Err("macro-job-busy".into());
    }

    let (mut child, receipt) = publish_and_spawn(&app.package_info().version.to_string(), &state, &job, exe)
        .inspect_err(|_| { state.live.lock().unwrap().remove(&job.token); })?;
    std::thread::spawn(move || { let _ = child.wait(); });
    let (token, plugin) = (job.token, job.plugin);
    std::thread::spawn(move || {
        let plugins = app.state::<Plugins>();
        let started = Instant::now();
        let mut last = Instant::now();
        let mut consumed = 0;
        let mut message = String::new();
        let reason = 'watch: loop {
            std::thread::sleep(MS_POLL);
            if !plugins.watching(token) {
                break "cancelled";
            }
            let records = receipt_records(&receipt);
            if records.len() > consumed {
                last = Instant::now();
            }
            for r in records.iter().skip(consumed) {
                if kind_of(r) == "job_started" && r["v"].as_u64() != Some(MS_RECEIPT_VERSION) {
                    message = format!("Macro Studio speaks receipt version {}, Immage version {MS_RECEIPT_VERSION}",
                                      r["v"]);
                    break 'watch "protocol";
                }
                let Some(ret) = saved(r, &plugin, rendered) else { continue };
                if let Err(e) = plugins.record_new(ret.clone()) {
                    eprintln!("{e}");
                }
                let _ = app.emit("plugin-returned", json!({
                    "token": token, "plugin": ret.plugin, "original": ret.original, "result": ret.result, "applied": ret.applied,
                }));
            }
            consumed = consumed.max(records.len());
            match terminal(&records) {
                Some(t) if kind_of(t) == "job_error" => {
                    message = t["message"].as_str().unwrap_or("").to_string();
                    break if t["reason"].is_string() { "stopped" } else { "error" };
                }
                Some(_) if outstanding(&records) == 0 => break "done",
                Some(_) => {}
                None if records.is_empty() && started.elapsed() > MS_STARTUP => break "startup",
                None if !records.is_empty() && last.elapsed() > MS_STALL => break "stalled",
                None => {}
            }
            if last.elapsed() > GIVE_UP {
                break "timeout";
            }
        };
        plugins.live.lock().unwrap().remove(&token);
        // what the watch leaves, the ledger takes back later; a job that is
        // finished with, or never started, is retired now
        plugins.drain_jobs();
        let _ = app.emit("plugin-watch-end", json!({ "token": token, "reason": reason, "message": message }));
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_picker_recognizes_photocraft() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(preset_app_kind(&dir.path().join("PhotoCraft-1.0.AppImage")), Some("photocraft"));
        assert_eq!(preset_app_kind(&dir.path().join("Other.AppImage")), None);
        let app = dir.path().join("RenamedEditor");
        assert_eq!(preset_app_kind(&app), None);
        std::fs::write(dir.path().join("photocraft-cli"), b"test").unwrap();
        assert_eq!(preset_app_kind(&app), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_picker_recognizes_a_renamed_bundle() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Renamed.app");
        let executables = bundle.join("Contents/MacOS");
        std::fs::create_dir_all(&executables).unwrap();
        assert_eq!(preset_app_kind(&bundle), None);
        std::fs::write(executables.join("HeliconFocus"), b"test").unwrap();
        assert_eq!(preset_app_kind(&bundle), None);
        std::fs::write(bundle.join("Contents/Info.plist"), r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>HeliconFocus</string></dict></plist>"#).unwrap();
        assert_eq!(preset_app_kind(&bundle), Some("helicon-focus"));
    }

    #[test]
    fn helicon_cleans_staged_inputs_in_each_source_folder() {
        let root = tempfile::tempdir().unwrap();
        let first = root.path().join("First");
        let second = root.path().join("Second");
        std::fs::create_dir(&first).unwrap();
        assert!(helicon_staging(&[first.clone(), second.clone()]).is_err());
        assert_eq!(std::fs::read_dir(&first).unwrap().count(), 0);
        std::fs::create_dir(&second).unwrap();
        let stages = helicon_staging(&[first.clone(), second.clone()]).unwrap();
        assert_eq!(stages[0].path().parent(), Some(first.as_path()));
        assert_eq!(stages[1].path().parent(), Some(second.as_path()));
        let input = stages[1].path().join("Input.tif");
        std::fs::write(&input, b"input").unwrap();
        std::fs::write(stages[1].path().join("Composite.tif"), b"output").unwrap();
        let (moved, kept) = rescue_staged(stages[1].path(), &[input.to_string_lossy().into_owned()], &first);
        assert!(kept.is_none());
        assert_eq!(moved, [first.join("Composite.tif").to_string_lossy()]);
        drop(stages);
        assert_eq!(std::fs::read_dir(&first).unwrap().count(), 1);
        assert_eq!(std::fs::read_dir(&second).unwrap().count(), 0);
    }

    #[test]
    fn rescue_staged_moves_saved_photos_but_not_inputs() {
        let root = tempfile::tempdir().unwrap();
        let staging = root.path().join(".immage-helicon-x");
        std::fs::create_dir(&staging).unwrap();
        let input = staging.join("a.CR3.tif");
        for f in [&input, &staging.join("a(B,R8,S4).tif"), &staging.join("inputs.txt")] {
            std::fs::write(f, b"x").unwrap();
        }
        std::fs::write(root.path().join("a(B,R8,S4).tif"), b"earlier").unwrap();
        let (moved, kept) = rescue_staged(&staging, &[input.to_string_lossy().into_owned()], root.path());
        assert_eq!(kept, None);
        assert_eq!(moved, vec![root.path().join("a(B,R8,S4)-1.tif").to_string_lossy().into_owned()]);
        assert!(input.is_file());
        assert_eq!(std::fs::read(root.path().join("a(B,R8,S4).tif")).unwrap(), b"earlier");
    }

    #[test]
    fn raw_and_batch_keep_the_rendered_default() {
        #[derive(Deserialize)]
        struct Choice {
            edit: Option<PhotoCraftEdit>,
        }

        for args in [json!({}), json!({"edit": null})] {
            let choice: Choice = serde_json::from_value(args).unwrap();
            assert!(choice.edit.is_none());
            for photos in [&["sample.dng"][..], &["sample.dng", "second.tif"][..]] {
                assert!(matches!(
                    route(choice.edit, photos.len()),
                    Ok(PhotoCraftEdit::CopyWithAdjustments)
                ), "expected a rendered handoff for {photos:?}");
            }
        }
        assert!(route(Some(PhotoCraftEdit::Copy), 2).is_err());
    }

    #[test]
    fn only_tiff_results_join_the_library() {
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path();
        let plugins = Plugins::new(dir.join("returns.json"));
        let source = dir.join("X.tif");
        let tiff = dir.join("X-Edit.tif");
        let psb = dir.join("X-Edit.psb");
        for path in [&source, &tiff, &psb] {
            std::fs::write(path, []).unwrap();
        }
        record_photo_craft_copy(&plugins, "photocraft", &source, &tiff);
        record_photo_craft_copy(&plugins, "photocraft", &source, &psb);
        let mut files = vec![tiff.clone(), source.clone()];
        plugins.beside_originals(&mut files);
        assert_eq!(files, vec![source, tiff]);
    }

    #[test]
    fn temporary_stack_cleanup_keeps_recent_and_unrelated_directories() {
        let cache = tempfile::tempdir().unwrap();
        let handoff = temporary_stack_inputs(cache.path()).unwrap().keep();
        let unrelated = cache.path().join("other");
        std::fs::create_dir(&unrelated).unwrap();
        let now = SystemTime::now();
        prune_stack_inputs(cache.path(), now);
        assert!(handoff.is_dir());
        prune_stack_inputs(cache.path(), now + STACK_INPUT_RETENTION + Duration::from_secs(1));
        assert!(!handoff.exists());
        assert!(unrelated.is_dir());
    }

    #[test]
    fn publish_stack_preserves_existing_outputs_and_skips_old_sidecars() {
        let folder = tempfile::tempdir().unwrap();
        let dir = folder.path();
        for ext in ["dng", "tif"] {
            let staged = dir.join(format!("stack.{ext}"));
            let existing = dir.join(format!("first-Helicon.{ext}"));
            std::fs::write(&staged, b"new stack").unwrap();
            std::fs::write(&existing, b"existing stack").unwrap();
            std::fs::write(dir.join(format!("first-Helicon-1.{ext}.xmp")), b"old edit").unwrap();
            let result = publish_stack(&staged, dir, "first-Helicon").unwrap();
            assert_eq!(result, dir.join(format!("first-Helicon-2.{ext}")));
            assert_eq!(std::fs::read(result).unwrap(), b"new stack");
            assert_eq!(std::fs::read(existing).unwrap(), b"existing stack");
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn cfg(id: &str, app: &str) -> PluginConfig {
        PluginConfig { id: id.into(), kind: "dxo-pureraw".into(), name: "DxO PureRAW".into(), app: app.into(),
                       send: "original".into(), ..Default::default() }
    }

    #[test]
    fn unknown_ids() {
        let dir = scratch("test-plugin-ids");
        let p = Plugins::new(dir.join("returns.json"));
        p.config(Some(vec![cfg("a", "/Applications/A.app"), cfg("b", "")])).unwrap();
        assert_eq!(p.ready("a").unwrap().app, "/Applications/A.app");
        assert!(p.ready("nope").unwrap_err().contains("unknown plugin"));
        assert!(p.ready("b").unwrap_err().contains("choose its application"));
        assert!(p.ready_id("nope").is_err() && p.ready_id("b").is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn watches_are_capped() {
        let dir = scratch("test-plugin-cap");
        let p = Plugins::new(dir.join("returns.json"));
        let limit = MAX_WATCHES as u64;
        for t in 0..limit {
            assert!(p.start_watch(t, vec![]).unwrap());
            assert!(p.start_watch(DOCUMENT_WATCH | t, vec![]).unwrap());
        }
        assert!(!p.start_watch(0, vec![]).unwrap());
        p.live.lock().unwrap().get_mut(&0).unwrap().cancelled_at = Some(Instant::now());
        assert!(!p.start_watch(0, vec![]).unwrap(), "the cancelled watcher still owns its token");
        assert!(!p.start_watch(DOCUMENT_WATCH, vec![]).unwrap());
        assert!(p.start_watch(limit, vec![]).is_err());
        assert!(p.start_watch(DOCUMENT_WATCH | limit, vec![]).is_err());
        p.live.lock().unwrap().remove(&1);
        assert!(p.start_watch(limit, vec![]).unwrap());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn add_app_checks_path_and_appends_once() {
        let dir = tempfile::tempdir().unwrap();
        let returns = dir.path().join("returns.json");
        let plugins = Plugins::new(returns.clone());
        let existing = PluginConfig { kind: "photocraft".into(), ..cfg("photo", "/Applications/PhotoCraft.app") };
        plugins.config(Some(vec![existing.clone()])).unwrap();
        let before = std::fs::read(&plugins.config_path).unwrap();
        assert!(plugins.add_app(cfg("raw", "/unapproved")).is_err());
        assert_eq!(std::fs::read(&plugins.config_path).unwrap(), before);

        let app = "/Applications/DxO PureRAW 4.app";
        selectable_app(&plugins, app.into(), Some("dxo-pureraw")).unwrap();
        assert!(plugins.add_app(PluginConfig { kind: "macro-studio".into(), ..cfg("wrong", app) }).is_err());
        assert_eq!(std::fs::read(&plugins.config_path).unwrap(), before);
        let added = cfg("raw", app);
        let expected = vec![existing, added.clone()];
        assert_eq!(plugins.add_app(added).unwrap(), expected);
        let saved = std::fs::read(&plugins.config_path).unwrap();
        assert!(plugins.add_app(cfg("another-id", app)).is_err());
        assert_eq!(Plugins::new(returns).config(None).unwrap(), expected);
        assert_eq!(std::fs::read(&plugins.config_path).unwrap(), saved);
    }

    #[test]
    fn windows_discovery_uses_registered_application_paths() {
        let registry = r#"
            (Default)    REG_SZ    "C:\Program Files\Editor\Editor.EXE"
            (Default)    REG_SZ    C:\Editor\setup.bat
            (Default)    REG_SZ    helper.exe
            (Default)    REG_EXPAND_SZ    %ProgramFiles%\Stacker\Stacker.exe
            (Default)    REG_EXPAND_SZ    %AppsShare%\Stacker.exe
        "#;
        let env = |key: &str| match key {
            "ProgramFiles" => Some(r"C:\Program Files".to_owned()),
            "AppsShare" => Some(r"\\server\apps".to_owned()),
            _ => None,
        };
        assert_eq!(windows_app_paths(registry, env),
            [PathBuf::from(r"C:\Program Files\Editor\Editor.EXE"), PathBuf::from(r"C:\Program Files\Stacker\Stacker.exe"), PathBuf::from(r"\\server\apps\Stacker.exe")]);
    }

    #[test]
    fn linux_discovery_uses_visible_desktop_applications() {
        let entry = "[Desktop Entry]\nType=Application\nExec=\"/opt/Photo Editor/editor\" %F\n";
        assert_eq!(desktop_exec(entry), Some("/opt/Photo Editor/editor"));
        assert_eq!(desktop_exec(&format!("{entry}NoDisplay=true\n")), None);
        assert_eq!(desktop_exec(&format!("{entry}DBusActivatable=true\n")), None);
        assert_eq!(desktop_exec(&format!("{entry}Terminal=true\n")), None);
        assert_eq!(desktop_exec("[Desktop Entry]\nType=Application\nExec=/usr/bin/java -jar editor.jar %F"), None);
        assert_eq!(desktop_exec("[Desktop Entry]\nType=Application\nExec=editor %F"), None);
        assert_eq!(desktop_exec("[Desktop Entry]\nType=Link\nExec=helper"), None);
    }

    #[test]
    fn custom_raw_programs_require_authorized_paths_and_survive_reload() {
        let dir = tempfile::tempdir().unwrap();
        let returns = dir.path().join("returns.json");
        let plugins = Plugins::new(returns.clone());
        let custom = |id: &str, app: &str| PluginConfig {
            kind: CUSTOM_KIND.into(), strategy: Some("raw".into()), default_action: Some("ask".into()),
            raw_copy: Some(false), name: id.into(), ..cfg(id, app)
        };
        let first = "/Applications/First Preprocessor.app";
        let second = "/Applications/Second Preprocessor.app";

        assert!(plugins.config(Some(vec![custom("unapproved", first)])).unwrap().is_empty());
        assert!(plugins.add_app(custom("first", first)).is_err());
        assert!(selectable_app(&plugins, first.into(), None).unwrap().kind.is_none());
        assert!(plugins.add_app(cfg("no-preset", first)).is_err());
        plugins.add_app(custom("first", first)).unwrap();
        assert!(plugins.add_app(custom("duplicate", first)).is_err());

        selectable_app(&plugins, second.into(), None).unwrap();
        let expected = vec![custom("first", first), custom("second", second)];
        assert_eq!(plugins.add_app(custom("second", second)).unwrap(), expected);
        assert!(plugins.put_app("second", first).is_err());
        assert_eq!(plugins.config_save(vec![cfg("first", first), expected[1].clone()]).unwrap()[0].kind, CUSTOM_KIND);
        plugins.config_save(expected.clone()).unwrap();
        let before = std::fs::read(&plugins.config_path).unwrap();

        let reloaded = Plugins::new(returns);
        assert_eq!(reloaded.config(None).unwrap(), expected);
        assert_eq!(std::fs::read(&reloaded.config_path).unwrap(), before);
        assert_eq!(pureraw_config(&reloaded, "second", false).unwrap(), expected[1]);
        assert_eq!(pureraw_config(&reloaded, "second", true).unwrap_err(), "pureraw-copy-off");
    }

    #[test]
    fn page_cannot_set_the_program() {
        let dir = scratch("test-plugin-save");
        let p = Plugins::new(dir.join("returns.json"));
        p.config(Some(vec![cfg("a", "/Applications/A.app")])).unwrap();
        // an edit keeps the stored program; a new plugin or a changed path gets none
        let mut edited = cfg("a", "/bin/sh");
        edited.name = "Mine".into();
        let saved = p.config_save(vec![edited, cfg("b", "/bin/sh"), cfg("b", "x"), cfg("", "y")]).unwrap();
        assert_eq!(saved.len(), 2);
        assert_eq!((saved[0].name.as_str(), saved[0].app.as_str()), ("Mine", "/Applications/A.app"));
        assert_eq!(saved[1].app, "");
        // removed from the page's list, removed
        assert_eq!(p.config_save(vec![]).unwrap().len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migration_once() {
        let dir = scratch("test-plugin-migrate");
        let p = Plugins::new(dir.join("returns.json"));
        let old = vec![cfg("a", "/Applications/A.app"), cfg("a", "dup"), cfg("b", "")];
        let list = p.config(Some(old)).unwrap();
        assert_eq!(list.len(), 2);
        // existing plugins keep working: the program, and a later start reads the file
        assert_eq!(Plugins::new(dir.join("returns.json")).ready("a").unwrap().app, "/Applications/A.app");
        // a second offer is ignored, even from a page that has lost its own copy
        let again = p.config(Some(vec![cfg("evil", "/bin/sh")])).unwrap();
        assert_eq!(again, list);
        assert!(p.ready("evil").is_err());
        // the file is made with no legacy list too, so a later offer is refused
        let dir2 = scratch("test-plugin-migrate-none");
        let q = Plugins::new(dir2.join("returns.json"));
        assert!(q.config(None).unwrap().is_empty());
        assert!(q.config(Some(vec![cfg("evil", "/bin/sh")])).unwrap().is_empty());
        // a file that does not parse is kept, not migrated over
        std::fs::write(dir2.join("plugins.json"), "{").unwrap();
        assert!(q.config(Some(vec![cfg("evil", "/bin/sh")])).unwrap().is_empty());
        assert_eq!(std::fs::read_to_string(dir2.join("plugins.json")).unwrap(), "{");
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&dir2);
    }

    #[test]
    fn pureraw_preset_choices_survive_reopening_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("returns.json");
        let plugins = Plugins::new(path.clone());
        let mut preset = plugins.config(Some(vec![cfg("dxo", "/Applications/DxO PureRAW 4.app")])).unwrap().remove(0);
        assert!(preset.raw_copy.is_none());
        preset.name = "RAW Processing".into();
        preset.output_dir = "/Results".into();
        preset.on_return = HashMap::from([("lens".into(), false), ("noise".into(), true), ("sharpen".into(), true)]);
        preset.default_action = Some("rawcopy".into());
        preset.raw_copy = Some(false);
        preset.hidden_modes = vec!["rawcopy".into()];
        let saved = plugins.config_save(vec![preset.clone()]).unwrap();
        preset.default_action = Some("ask".into());
        assert_eq!(saved, vec![preset.clone()]);
        assert_eq!(pureraw_config(&plugins, "dxo", true).unwrap_err(), "pureraw-copy-off");
        assert_eq!(pureraw_config(&plugins, "dxo", false).unwrap(), preset);
        let bytes = std::fs::read(&plugins.config_path).unwrap();
        let relaunched = Plugins::new(path);
        assert_eq!(relaunched.config(None).unwrap(), vec![preset]);
        assert_eq!(std::fs::read(&relaunched.config_path).unwrap(), bytes);
    }

    #[test]
    fn macro_send_migration_updates_the_stored_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("returns.json");
        let plugins = Plugins::new(path.clone());
        let legacy = json!([
            {"id":"macro:1","kind":"macro-studio","send":"original"},
            {"id":"macro:2","kind":"macro-studio","send":"tiff"},
            {"id":"macro:3","kind":"macro-studio"},
            {"id":"macro:4","kind":"macro-studio","send":"tiff","defaultAction":"ask"},
            {"id":"other","kind":"dxo-pureraw","send":"original"}
        ]);
        std::fs::write(&plugins.config_path, legacy.to_string()).unwrap();
        let migrated = plugins.config(None).unwrap();
        assert_eq!(migrated.iter().map(|p| p.default_action.as_deref()).collect::<Vec<_>>(),
                   [Some("raw"), Some("tiff"), Some("raw"), Some("ask"), None]);
        let stored: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&plugins.config_path).unwrap()).unwrap();
        assert!(stored.as_array().unwrap()[..4].iter().all(|p| p.get("send").is_none()));
        assert_eq!(stored[4]["send"], "original");
        assert_eq!(Plugins::new(path).config(None).unwrap(), migrated);
    }

    #[test]
    fn config_read_failure_never_imports_application_paths() {
        let dir = tempfile::tempdir().unwrap();
        let plugins = Plugins::new(dir.path().join("returns.json"));
        std::fs::create_dir(&plugins.config_path).unwrap();
        assert!(plugins.config(Some(vec![cfg("untrusted", "/Synthetic.app")])).is_err());
        assert!(plugins.config_path.is_dir());
        assert!(!plugins.config_path.with_extension("json.tmp").exists());
    }

    #[test]
    fn macro_failed_spawn_removes_only_its_job() {
        let dir = tempfile::tempdir().unwrap();
        let plugins = Plugins::new(dir.path().join("returns.json"));
        let previous = plugins.jobs_dir.join("previous");
        std::fs::create_dir_all(&previous).unwrap();
        plugins.remember_job(Pending {
            job_id: "previous".into(), token: 1, plugin: "macro-studio:test".into(),
            receipt: String::new(), dir: previous.to_string_lossy().into_owned(), started: 1,
        }).unwrap();
        let job = Job {
            token: 2, plugin: "macro-studio:test".into(), mode: "rendered".into(),
            files: Vec::new(), look: None,
        };
        assert!(publish_and_spawn("test", &plugins, &job, dir.path().join("missing-editor")).is_err());
        let jobs = plugins.ledger().unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].job_id, "previous");
        assert!(previous.is_dir());
        assert_eq!(std::fs::read_dir(&plugins.jobs_dir).unwrap().count(), 2);
    }

    #[test]
    fn legacy_shape() {
        // localStorage's entries, which may lack the newer fields
        let l: Vec<PluginConfig> = serde_json::from_str(r#"[{"id":"x:1","kind":"dxo-pureraw","name":"N","app":"/A.app",
            "send":"original","outputDir":"/o","onReturn":{"lens":true},"futureField":true}]"#).unwrap();
        assert_eq!(l[0].output_dir, "/o");
        assert!(l[0].on_return["lens"]);
        assert!(l[0].look.is_none());
        assert_eq!(l[0].send, "original");
        let encoded = serde_json::to_value(&l[0]).unwrap();
        for key in ["look", "strategy", "defaultAction"] {
            assert!(encoded.get(key).is_none());
        }

        let preset: PluginConfig = serde_json::from_value(serde_json::json!({
            "kind": "photocraft", "send": "tiff", "strategy": "raster", "defaultAction": "copy"
        })).unwrap();
        assert_eq!(preset.strategy.as_deref(), Some("raster"));
        assert_eq!(preset.default_action.as_deref(), Some("copy"));
        let encoded = serde_json::to_value(&preset).unwrap();
        assert_eq!(encoded["strategy"], "raster");
        assert_eq!(encoded["defaultAction"], "copy");
    }

    #[test]
    fn photo_files() {
        let dir = scratch("test-plugin-files");
        let f = |n: &str| dir.join(n).to_string_lossy().into_owned();
        std::fs::write(dir.join("a.ARW"), b"x").unwrap();
        std::fs::write(dir.join("b.tif"), b"x").unwrap();
        std::fs::write(dir.join("c.txt"), b"x").unwrap();
        std::fs::write(dir.join("noext"), b"x").unwrap();
        std::fs::create_dir(dir.join("d.jpg")).unwrap();
        assert!(photo_file(&f("a.ARW")).is_ok());
        assert!(photo_file(&f("b.tif")).is_ok());
        assert!(photo_file(&f("c.txt")).is_err());
        assert!(photo_file(&f("noext")).is_err());
        // a folder named like a photo, and a file that is not there
        assert!(photo_file(&f("d.jpg")).is_err());
        assert!(photo_file(&f("missing.jpg")).is_err());
        assert!(photo_file(&dir.to_string_lossy()).is_err());
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(dir.join("a.ARW"), dir.join("link.jpg")).unwrap();
            // named like a photo but a folder, or a file of another kind
            symlink(dir.join("d.jpg"), dir.join("dirlink.png")).unwrap();
            symlink(dir.join("c.txt"), dir.join("textlink.jpg")).unwrap();
            symlink(dir.join("gone"), dir.join("dangling.jpg")).unwrap();
            assert!(photo_file(&f("link.jpg")).is_ok());
            assert!(photo_file(&f("dirlink.png")).is_err());
            assert!(photo_file(&f("textlink.jpg")).is_err());
            assert!(photo_file(&f("dangling.jpg")).is_err());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn globs() {
        assert!(glob("DxO PureRAW*.app", "DxO PureRAW 4.app"));
        assert!(glob("*PureRaw*.exe", "PureRawv4.exe"));
        assert!(!glob("DxO PureRAW*.app", "DxO PhotoLab 7.app"));
        assert!(glob("a*b*c", "aXbYc"));
        assert!(!glob("ab*ba", "aba"));
    }

    #[test]
    fn names() {
        let sources = vec![PathBuf::from("/p/IMG_1.ARW"), PathBuf::from("/p/IMG_10.ARW")];
        assert_eq!(named_from(Path::new("/p/DxO/IMG_10-DxO_DeepPRIME XD2s.dng"), &sources), Some(&sources[1]));
        assert_eq!(named_from(Path::new("/p/DxO/IMG_1_DxO.dng"), &sources), Some(&sources[0]));
        assert_eq!(named_from(Path::new("/p/DxO/IMG_12.dng"), &sources), None);
    }

    #[test]
    fn pureraw_watches_reserve_overlapping_stems_until_exit() {
        let plugin = Plugins::new(PathBuf::from("/unused/returns.json"));
        let claim = |name: &str, dir: &str| PureRawClaim {
            original: Path::new("/inputs").join(name), folder: PathBuf::from(dir), stem: name.into(), custom: false,
        };
        assert!(plugin.start_watch(1, vec![claim("a", "/results")]).unwrap());
        assert_eq!(plugin.start_watch(2, vec![claim("a-1", "/results")]).unwrap_err(), "pureraw-overlap");
        assert_eq!(plugin.start_watch(2, vec![claim("a", "/other")]).unwrap_err(), "pureraw-overlap");
        assert!(plugin.start_watch(2, vec![claim("a-1", "/other")]).unwrap());
        assert!(plugin.start_watch(3, vec![claim("ab", "/results")]).unwrap());
        plugin.live.lock().unwrap().get_mut(&1).unwrap().cancelled_at = Some(Instant::now());
        let custom = |name, dir| PureRawClaim { custom: true, ..claim(name, dir) };
        assert_eq!(plugin.start_watch(4, vec![custom("a-2", "/results")]).unwrap_err(), "pureraw-overlap");
        assert!(plugin.start_watch(5, vec![custom("a", "/different")]).unwrap());
        plugin.live.lock().unwrap().remove(&1);
        assert!(plugin.start_watch(4, vec![claim("a-2", "/results")]).unwrap());
    }

    #[test]
    fn cancelled_raw_watches_reserve_names_without_using_active_slots() {
        let plugin = Plugins::new(PathBuf::from("/unused/returns.json"));
        let claim = |token: u64| PureRawClaim {
            original: PathBuf::from(format!("/input/{token}.DNG")),
            folder: PathBuf::from(format!("/output/{token}")),
            stem: token.to_string(),
            custom: true,
        };
        let limit = MAX_WATCHES as u64;
        for token in 0..limit {
            assert!(plugin.start_watch(token, vec![claim(token)]).unwrap());
            plugin.live.lock().unwrap().get_mut(&token).unwrap().cancelled_at = Some(Instant::now());
        }
        assert_eq!(plugin.start_watch(limit, vec![claim(0)]).unwrap_err(), "pureraw-overlap");
        assert!(plugin.start_watch(limit, vec![claim(limit)]).unwrap());
    }

    #[test]
    fn pureraw_copies_start_at_one_without_overwriting() {
        let folder = tempfile::tempdir().unwrap();
        let raw = folder.path().join("frame.NEF");
        std::fs::write(&raw, b"original bytes").unwrap();
        let first = pureraw_copy(&raw, folder.path()).unwrap();
        std::fs::write(&first, b"previous copy").unwrap();
        let second = pureraw_copy(&raw, folder.path()).unwrap();
        assert_eq!(first, folder.path().join("frame-1.NEF"));
        assert_eq!(second, folder.path().join("frame-2.NEF"));
        assert_eq!(std::fs::read(first).unwrap(), b"previous copy");
        assert_eq!(std::fs::read(second).unwrap(), b"original bytes");
        assert_eq!(std::fs::read(&raw).unwrap(), b"original bytes");
        std::fs::write(folder.path().join("frame-3.NEF.xmp"), b"orphaned edit").unwrap();
        assert_eq!(photo_craft::next_copy_name(&raw).as_deref(), Some("frame-4.NEF"));
        assert_eq!(pureraw_copy(&raw, folder.path()).unwrap(), folder.path().join("frame-4.NEF"));
    }

    #[test]
    fn pureraw_results_match_the_sent_file_in_its_destination() {
        let sources = ["/first/frame.ARW", "/second/frame-1.ARW", "/first/frame-1.ARW"].map(PathBuf::from);
        let first = Path::new("/first/DxO/frame-1-DxO.dng");
        let second = Path::new("/second/frame-1-DxO.dng");
        let custom = Path::new("/results");
        let returned = custom.join("frame-1-DxO.dng");
        let subfolders: Vec<_> = RAW_RESULTS_SUBFOLDERS.iter().map(|sub| (*sub).into()).collect();
        assert_eq!(pureraw_result(first, &sources, None, &subfolders), Some(2));
        assert_eq!(pureraw_result(second, &sources, None, &subfolders), Some(1));
        assert_eq!(pureraw_result(first, &sources, Some(custom), &[]), None);
        assert_eq!(pureraw_result(&returned, &sources[..2], Some(custom), &[]), Some(1));
        assert_eq!(pureraw_result(&returned, &sources, Some(custom), &[]), None);
    }

    #[test]
    fn pureraw_matches_results_named_for_the_original_or_copy_in_the_watched_folders() {
        let folder = tempfile::tempdir().unwrap();
        let parent = folder.path();
        let raw = parent.join("frame.ARW");
        std::fs::write(&raw, b"raw").unwrap();
        let copy = pureraw_copy(&raw, parent).unwrap();
        let output = parent.join("elsewhere");
        let subfolders: Vec<_> = RAW_RESULTS_SUBFOLDERS.iter().map(|sub| (*sub).into()).collect();

        for (sent, filename) in [(raw, "frame_DxO.dng"), (copy, "frame-1_DxO.dng")] {
            let sources = [sent];
            for sub in ["", "DxO"] {
                let result = parent.join(sub).join(filename);
                assert_eq!(pureraw_result(&result, &sources, None, &subfolders), Some(0));
                assert_eq!(pureraw_result(&result, &sources, Some(&output), &[]), None);
            }
            let result = output.join(filename);
            assert_eq!(pureraw_result(&result, &sources, None, &subfolders), None);
            assert_eq!(pureraw_result(&result, &sources, Some(&output), &[]), Some(0));
        }
    }

    #[cfg(unix)]
    #[test]
    fn pureraw_checks_the_existing_dxo_folder_and_custom_results() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let custom = tempfile::tempdir().unwrap();
        let parent = folder.path();
        assert_eq!(pureraw_folders(parent, None, false), (true, true, false));
        let dxo = parent.join("DxO");
        std::fs::create_dir(&dxo).unwrap();
        std::fs::set_permissions(&dxo, std::fs::Permissions::from_mode(0o555)).unwrap();
        let denied = pureraw_folders(parent, None, false);
        assert_eq!(pureraw_folders(parent, None, true), (true, true, false));
        let explicit_dxo = pureraw_folders(parent, Some(&dxo), true);
        std::fs::set_permissions(&dxo, std::fs::Permissions::from_mode(0o755)).unwrap();
        if unsafe { libc::geteuid() } != 0 {
            assert_eq!(denied, (true, false, false));
            assert_eq!(explicit_dxo, denied);
        }
        assert_eq!(pureraw_folders(parent, Some(custom.path()), true), (true, true, false));
    }

    #[test]
    fn beside() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-plugins");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("DxO")).unwrap();
        let (a, b, ra) = (dir.join("a.orf"), dir.join("b.orf"), dir.join("DxO/a-DxO.dng"));
        std::fs::write(&ra, b"x").unwrap();
        let p = Plugins::new(dir.join("returns.json"));
        let rec = |result: &Path| Return { original: a.to_string_lossy().into(), result: result.to_string_lossy().into(),
                                           plugin: "dxo".into(), applied: false };
        // another folder's result, on a share that may have gone away
        let away = Return { original: "/Volumes/gone/c.orf".into(), result: "/Volumes/gone/c-DxO.dng".into(),
                            plugin: "dxo".into(), applied: false };
        p.store(&[rec(&ra), rec(&dir.join("DxO/gone.dng")), away]).unwrap();
        // the result joins its original, from a folder not read
        let mut files = vec![a.clone(), b.clone()];
        p.beside_originals(&mut files);
        assert_eq!(files, vec![a.clone(), ra.clone(), b.clone()]);
        // and moves there when read with the subfolders
        let mut files = vec![a.clone(), b.clone(), ra.clone()];
        p.beside_originals(&mut files);
        assert_eq!(files, vec![a.clone(), ra.clone(), b.clone()]);
        // a deleted result is forgotten, and another folder's left unchecked
        let kept: Vec<String> = p.load().into_iter().map(|r| r.result).collect();
        assert_eq!(kept, vec![ra.to_string_lossy().into_owned(), "/Volumes/gone/c-DxO.dng".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn watch_args() {
        // the fields as App.tsx's editIn sends them
        let w: Watch = serde_json::from_value(json!({
            "token": 1, "plugin": "dxo-pureraw:x", "sources": ["/p/a.orf"], "exts": ["dng"], "match": "prefix",
            "subfolders": ["DxO", ""], "outputDir": "/out", "ignore": [],
        })).unwrap();
        assert_eq!(w.output_dir.as_deref(), Some("/out"));
    }

    #[test]
    fn manifest() {
        let job = Job {
            token: 1, plugin: "macro-studio:x".into(), mode: "rendered".into(),
            files: vec![StackFile { path: "/p/a-Edit.tif".into(), origin_path: Some("/p/a.orf".into()) },
                        StackFile { path: "/p/b.orf".into(), origin_path: None }],
            look: Some("".into()),
        };
        let m = manifest_json(&job, "immage-1", Path::new("/j/job.receipt.jsonl"), "0.38.0");
        // Macro Studio rejects a key it does not know, and a look it has not
        let mut keys: Vec<&str> = m.as_object().unwrap().keys().map(|k| k.as_str()).collect();
        keys.sort();
        assert_eq!(keys, ["files", "host", "host_version", "job_id", "mode", "receipt_path", "return_mode", "version"]);
        assert_eq!(m["files"][0]["origin_path"], "/p/a.orf");
        assert!(m["files"][1].get("origin_path").is_none());
        assert_eq!(m["return_mode"], "review");
    }

    const RECEIPT: &str = concat!(
        r#"{"v":1,"type":"job_started","total_stacks":2,"leftover_paths":[]}"#, "\n",
        r#"{"v":1,"type":"stack_ready","stack_index":0}"#, "\n",
        r#"{"v":1,"type":"heartbeat"}"#, "\n",
        r#"{"v":1,"type":"stack_ready","stack_index":1}"#, "\n",
        r#"{"v":1,"type":"job_complete","done":2,"failed":0}"#, "\n",
        r#"{"v":1,"type":"stack_done","stack_index":0,"output_path":"/p/a-stacked.dng","origin_paths":["/p/a.orf","/p/b.orf"]}"#, "\n",
        r#"{"v":1,"type":"stack_done","stack_index":0,"output_path":"/p/a-stacked.tif","origin_paths":["/p/a.orf","/p/b.orf"]}"#, "\n",
        r#"{"v":1,"type":"something_new"}"#, "\n",
        r#"{"v":1,"type":"stack_do"#,
    );

    #[test]
    fn receipts() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-receipt");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("job.receipt.jsonl");
        std::fs::write(&path, RECEIPT).unwrap();
        // the line being written is left for the next read
        let records = receipt_records(&path);
        assert_eq!(records.len(), 8);
        // complete, but stack 1 is still open in Macro Studio; stack 0 saved
        // twice counts once
        assert!(terminal(&records).is_some());
        assert_eq!(outstanding(&records), 1);
        let back: Vec<Return> = records.iter().filter_map(|r| saved(r, "ms", false)).collect();
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].original, "/p/a.orf");
        assert_eq!(back[1].result, "/p/a-stacked.tif");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn drain() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-drain");
        let _ = std::fs::remove_dir_all(&dir);
        let p = Plugins::new(dir.join("returns.json"));
        let job = |id: &str, receipt: &str| {
            let d = p.jobs_dir.join(id);
            std::fs::create_dir_all(&d).unwrap();
            std::fs::write(d.join("job.receipt.jsonl"), receipt).unwrap();
            Pending { job_id: id.into(), token: 0, plugin: "ms".into(),
                      receipt: d.join("job.receipt.jsonl").to_string_lossy().into(),
                      dir: d.to_string_lossy().into(), started: now_secs() }
        };
        let open = job("open", RECEIPT);
        let finished = job("finished", &format!("{RECEIPT}\n{}\n",
            r#"{"v":1,"type":"stack_error","stack_index":1,"message":"closed without saving"}"#));
        std::fs::write(Path::new(&open.dir).join("job.msjob"), r#"{"mode":"rendered"}"#).unwrap();
        p.store_ledger(&[open, finished.clone()]).unwrap();
        p.drain_jobs();
        // the saved files are taken back once each; the finished job goes,
        // its folder with it, and the one with a stack still open stays
        let results = p.load();
        assert_eq!(results.len(), 2);
        assert!(results.iter().all(|r| r.applied));
        let left: Vec<String> = p.ledger().unwrap().into_iter().map(|j| j.job_id).collect();
        assert_eq!(left, ["open"]);
        assert!(!Path::new(&finished.dir).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn make_fake_editor(dir: &Path) -> PathBuf {
        let editor = dir.join("fake-editor");
        std::fs::write(&editor, "#!/bin/sh\nexit 0\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&editor, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        editor
    }

    fn make_editor_plugin(editor: &Path) -> PluginConfig {
        PluginConfig {
            id: "custom-1".into(),
            kind: CUSTOM_KIND.into(),
            name: "Editor".into(),
            app: editor.to_string_lossy().into(),
            strategy: Some("raster".into()),
            edit_format: Some("16tiff".into()),
            ..Default::default()
        }
    }

    fn make_tiff_photo(dir: &Path, name: &str, id: i64) -> (i64, Photo) {
        let path = dir.join(name);
        std::fs::write(&path, b"II*\0\x08\0\0\0").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
        std::fs::OpenOptions::new().write(true).open(&path).unwrap().set_modified(old).unwrap();
        (id, Photo { path: path.to_string_lossy().into(), version: 0 })
    }

    #[test]
    fn external_editor_partial_failure_cleans_unattempted_copies_only() {
        let dir = scratch("test-ext-editor-partial");
        let editor = make_fake_editor(&dir);
        let plugin = make_editor_plugin(&editor);
        let photos = vec![
            make_tiff_photo(&dir, "a.tif", 1),
            make_tiff_photo(&dir, "b.tif", 2),
            make_tiff_photo(&dir, "c.tif", 3),
            make_tiff_photo(&dir, "d.tif", 4),
        ];
        let mut calls = 0usize;
        let err = run_external_editor_handoff(
            &plugin, PhotoCraftEdit::Copy, true, false, false, 16, &editor,
            &photos, None, &[],
            || true,
            |_| Some(vec![0]),
            |_monitored, run| run(),
            |files| {
                calls += 1;
                if calls == 1 {
                    // Modify d-Edit.tif before cleanup runs to verify stamp mismatch preserves it.
                    std::fs::write(dir.join("d-Edit.tif"), b"modified-by-user-extra-bytes").unwrap();
                    Ok(())
                } else {
                    Err(format!("launch failed on {}", files[0].display()))
                }
            },
        ).unwrap_err();
        match err {
            PhotoCraftError::Partial { sent } => {
                assert_eq!(sent.len(), 1);
                assert!(sent[0].ends_with("a-Edit.tif"));
            }
            other => panic!("expected Partial, got {other:?}"),
        }
        assert!(dir.join("a-Edit.tif").exists(), "delivered copy must remain");
        assert!(dir.join("b-Edit.tif").exists(), "attempted copy must remain");
        assert!(!dir.join("c-Edit.tif").exists(), "unattempted untouched copy must be deleted");
        assert!(dir.join("d-Edit.tif").exists(), "copy whose stamp changed must not be deleted");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn external_editor_settings_changed_before_and_after_publish() {
        let dir = scratch("test-ext-editor-settings");
        let editor = make_fake_editor(&dir);
        let plugin = make_editor_plugin(&editor);
        let photos = vec![make_tiff_photo(&dir, "a.tif", 1)];

        // Changed before publish: fails immediately without creating a copy.
        let err = run_external_editor_handoff(
            &plugin, PhotoCraftEdit::Copy, true, false, false, 16, &editor,
            &photos, None, &[],
            || false,
            |_| Some(vec![0]),
            |_monitored, run| run(),
            |_| panic!("launch must not run"),
        ).unwrap_err();
        assert!(matches!(err, PhotoCraftError::Message { ref message } if message == "editor-settings-changed"), "got {err:?}");
        assert!(!dir.join("a-Edit.tif").exists());

        // Changed after publish: fails AND deletes the published copy.
        let mut checks = 0usize;
        let err = run_external_editor_handoff(
            &plugin, PhotoCraftEdit::Copy, true, false, false, 16, &editor,
            &photos, None, &[],
            || { checks += 1; checks == 1 },
            |_| Some(vec![0]),
            |_monitored, run| run(),
            |_| panic!("launch must not run after settings changed"),
        ).unwrap_err();
        assert!(matches!(err, PhotoCraftError::Message { ref message } if message == "editor-settings-changed"), "got {err:?}");
        assert_eq!(checks, 2);
        assert!(!dir.join("a-Edit.tif").exists(), "published copy must be cleaned up when settings change");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn external_editor_original_refusal_mid_batch_and_first_item() {
        let dir = scratch("test-ext-editor-original");
        let editor = make_fake_editor(&dir);
        let plugin = make_editor_plugin(&editor);
        let photos = vec![
            make_tiff_photo(&dir, "a.tif", 1),
            make_tiff_photo(&dir, "b.tif", 2),
        ];
        let b_path = photos[1].1.path.clone();

        // Mid-batch refusal: a.tif launches, then b.tif gains a virtual copy before its turn.
        let mut launched = 0usize;
        let mut b_checks = 0usize;
        let err = run_external_editor_handoff(
            &plugin, PhotoCraftEdit::Original, true, false, false, 16, &editor,
            &photos, None, &[],
            || true,
            |path| {
                if path == b_path {
                    b_checks += 1;
                    if b_checks >= 2 { return Some(vec![0, 1]); }
                }
                Some(vec![0])
            },
            |_monitored, run| run(),
            |_| { launched += 1; Ok(()) },
        ).unwrap_err();
        assert_eq!(launched, 1);
        match err {
            PhotoCraftError::Partial { sent } => assert_eq!(sent, vec![photos[0].1.path.clone()]),
            other => panic!("expected Partial on mid-batch refusal, got {other:?}"),
        }
        assert!(dir.join("a.tif").exists() && dir.join("b.tif").exists(), "originals must never be deleted");

        // First-item refusal inside watch (delivered == 0) returns the exact refusal error.
        let mut a_checks = 0usize;
        let a_path = photos[0].1.path.clone();
        let err = run_external_editor_handoff(
            &plugin, PhotoCraftEdit::Original, true, false, false, 16, &editor,
            &photos[..1], None, &[],
            || true,
            |path| {
                if path == a_path {
                    a_checks += 1;
                    if a_checks >= 2 { return Some(vec![0, 1]); }
                }
                Some(vec![0])
            },
            |_monitored, run| run(),
            |_| panic!("launch must not run when first original is refused"),
        ).unwrap_err();
        assert!(matches!(err, PhotoCraftError::Shared { ref file } if file == "a.tif"), "got {err:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn external_editor_copy_with_adjustments_cleans_unattempted_on_launch_error() {
        let dir = scratch("test-ext-editor-adj");
        let editor = make_fake_editor(&dir);
        let plugin = make_editor_plugin(&editor);
        let photos = vec![
            make_tiff_photo(&dir, "a.tif", 1),
            make_tiff_photo(&dir, "b.tif", 2),
        ];
        let staging = tempfile::tempdir().unwrap();
        let r1 = staging.path().join("r1.tif");
        let r2 = staging.path().join("r2.tif");
        std::fs::write(&r1, b"rendered-a").unwrap();
        std::fs::write(&r2, b"rendered-b").unwrap();
        let rendered = vec![r1.to_string_lossy().into_owned(), r2.to_string_lossy().into_owned()];

        let err = run_external_editor_handoff(
            &plugin, PhotoCraftEdit::CopyWithAdjustments, true, false, false, 16, &editor,
            &photos, Some(staging), &rendered,
            || true,
            |_| Some(vec![0]),
            |_monitored, run| run(),
            |_| Err("spawn failed".into()),
        ).unwrap_err();
        assert!(matches!(err, PhotoCraftError::Message { ref message } if message == "editor-handoff-failed"), "got {err:?}");
        assert!(dir.join("a-Edit.tif").exists(), "attempted copy stays");
        assert!(!dir.join("b-Edit.tif").exists(), "unattempted published copy must be removed");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
#[test]
fn estimates_photocraft_psb_from_layers_and_merged_canvas() {
    assert_eq!(photocraft_psb_estimate([(16384, 8192)]), None);
    assert!(photocraft_psb_estimate([(16385, 8192)]).unwrap() > 2.0);
    assert!(photocraft_psb_estimate([(12_000, 6_000); 4]).unwrap() > 2.6);
    assert_eq!(photocraft_psb_estimate([(12_000, 6_000)]), None);
    assert!(photocraft_psb_estimate([(20_000, 5_000), (5_000, 20_000)]).unwrap() > 2.0);
}
