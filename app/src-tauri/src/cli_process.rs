// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! `immage process`: renders photos to files with no window. It runs an engine
//! of its own on a copy of darktable's data, so it works while Immage is open
//! and keywords or presets darktable adds go with the copy. That engine writes
//! nothing beside a photo (--no-sidecars) unless --save-edits is given.
//!
//! The copy is `<runtime>/command-line/run-<pid>-<time>`, with a lock file
//! beside it held while it is in use; the next run removes what a killed one
//! left. Lock order: command-line/save-edits.lock (tried, never waited for),
//! then instance.lock, then command-line/lock. The first two are held for the
//! whole of a --save-edits run, instance.lock shared; otherwise each only
//! while the copy is made.

use crate::cli::{failed, locked, usage, Failure, FindPlaces, Output, FAILED};
use crate::cli_js::Script;
use crate::engine::Engine;
use crate::export_cmds::{export_target, extension, target_key};
use crate::instance_lock::{self, LockError};
use crate::library_cmds::{is_package, photo_candidate};
use crate::{backup, edit_cmds, settings, Places};
use serde_json::{json, Map, Value};
use std::cell::RefCell;
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;

const FORMATS: [&str; 9] = ["jpeg", "tiff", "png", "webp", "jxl", "avif", "heif", "exr", "dng"];
const SPACES: [&str; 8] = ["srgb", "adobergb", "displayp3", "prophoto", "pq_rec2020", "hlg_rec2020", "pq_p3", "hlg_p3"];
// the formats an HDR color space is written in (exportSettings.ts, canHdr)
const HDR_FORMATS: [&str; 4] = ["avif", "heif", "jxl", "png"];

fn is_hdr(space: &str) -> bool {
    space.starts_with("pq_") || space.starts_with("hlg_")
}

// an HDR space's SDR one with the same primaries, where there is one
// (exportSettings.ts, withHdrMode)
fn sdr_of(space: &str) -> &str {
    if !is_hdr(space) { space } else if space.ends_with("_p3") { "displayp3" } else { "srgb" }
}

#[derive(Debug, Default, PartialEq)]
struct Options {
    inputs: Vec<PathBuf>,
    out: PathBuf,
    look: Option<String>,
    preset: Option<String>,
    export_preset: Option<String>,
    xmp: Option<PathBuf>,
    // the new-photo defaults on a photo never edited
    defaults: bool,
    format: Option<String>,
    quality: Option<i64>,
    bpp: Option<i64>,
    color_space: Option<String>,
    pq_peak: Option<i64>,
    long_edge: Option<i64>,
    conflict: Option<String>,
    recursive: bool,
    save_edits: bool,
    json: bool,
}

// the format a file name asks for
fn format_of(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "jpg" | "jpeg" => "jpeg",
        "tif" | "tiff" => "tiff",
        "heic" | "heif" => "heif",
        other => FORMATS.into_iter().find(|f| *f == other)?,
    })
}

// the export dialog's rules (exportSettings.ts, bitDepths and hasQuality)
fn depths(format: &str) -> &'static [i64] {
    match format {
        "tiff" | "png" => &[8, 16],
        "jxl" => &[8, 10, 12, 16],
        "avif" | "heif" => &[8, 10, 12],
        "exr" => &[16, 32],
        _ => &[],
    }
}

fn has_quality(format: &str) -> bool {
    matches!(format, "jpeg" | "webp" | "jxl" | "avif" | "heif")
}

fn options(args: &[OsString]) -> Result<Options, Failure> {
    let mut o = Options { defaults: true, ..Options::default() };
    let (mut out, mut plain) = (None, false);
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        let text = arg.to_string_lossy();
        if plain || !text.starts_with('-') {
            o.inputs.push(PathBuf::from(arg));
            continue;
        }
        match text.as_ref() {
            "--" => { plain = true; continue }
            "--json" => { o.json = true; continue }
            "--recursive" => { o.recursive = true; continue }
            "--save-edits" => { o.save_edits = true; continue }
            "--no-defaults" => { o.defaults = false; continue }
            _ => {}
        }
        // --name VALUE or --name=VALUE
        let (name, inline) = match text.split_once('=') {
            Some((n, v)) => (n.to_string(), Some(v.to_string())),
            None => (text.into_owned(), None),
        };
        if !["--out", "--look", "--preset", "--export-preset", "--xmp", "--format", "--quality", "--bpp", "--color-space", "--pq-peak", "--long-edge", "--conflict"]
            .contains(&name.as_str()) {
            return Err(usage(format!("process has no option {name}")));
        }
        let value: OsString = match inline {
            // cut from the argument itself where it can be, as a path may not be UTF-8
            Some(v) => arg.to_str().map_or_else(|| Err(usage(format!("write {name} and its value as two words"))), |_| Ok(v.into()))?,
            None => rest.next().cloned().unwrap_or_default(),
        };
        if value.is_empty() {
            return Err(usage(format!("{name} needs a value")));
        }
        let word = value.to_string_lossy().into_owned();
        let number = |low: i64, high: i64| word.parse::<i64>().ok().filter(|n| (low..=high).contains(n))
            .ok_or_else(|| usage(format!("{name} takes a whole number from {low} to {high}")));
        let one_of = |of: &[&str]| of.contains(&word.as_str()).then(|| word.clone())
            .ok_or_else(|| usage(format!("{name} takes {}", of.join(", "))));
        match name.as_str() {
            "--out" => out = Some(PathBuf::from(&value)),
            "--look" => o.look = Some(word),
            "--preset" => o.preset = Some(word),
            "--export-preset" => o.export_preset = Some(word),
            "--xmp" => o.xmp = Some(PathBuf::from(&value)),
            "--format" => o.format = Some(one_of(&FORMATS)?),
            "--quality" => o.quality = Some(number(1, 100)?),
            "--bpp" => o.bpp = Some(number(8, 32)?),
            "--color-space" => o.color_space = Some(one_of(&SPACES)?),
            "--pq-peak" => o.pq_peak = Some(number(203, 10_000)?),
            "--long-edge" => o.long_edge = Some(number(16, 100_000)?),
            _ => o.conflict = Some(one_of(&["unique", "overwrite", "skip"])?),
        }
    }
    if o.inputs.is_empty() {
        return Err(usage("process needs a photo or folder"));
    }
    o.out = out.ok_or_else(|| usage("process needs --out and a folder or file name"))?;
    if o.save_edits && !o.defaults && o.look.is_none() && o.preset.is_none() && o.xmp.is_none() {
        return Err(usage("--save-edits needs an edit to save: --preset, --look, --xmp, or the new-photo defaults"));
    }
    Ok(o)
}

// where the results go: a folder, or one named file
#[derive(Debug, PartialEq)]
struct Target {
    dir: PathBuf,
    stem: Option<String>,
    ext: String,
    format: String,
}

// `preset`: the export preset's format, under --format and the file name
fn target(o: &Options, preset: Option<&str>) -> Result<Target, Failure> {
    let trailing = o.out.to_string_lossy().ends_with(std::path::is_separator);
    let named = format_of(&o.out).filter(|_| !trailing && !o.out.is_dir());
    let format = match (named, &o.format) {
        (Some(n), Some(f)) if n != f => return Err(usage(format!("{} does not fit --format {f}", o.out.display()))),
        (Some(n), _) => n.to_string(),
        (None, f) => f.clone().or_else(|| preset.filter(|p| FORMATS.contains(p)).map(str::to_string))
            .unwrap_or_else(|| "jpeg".into()),
    };
    if o.quality.is_some() && !has_quality(&format) {
        return Err(usage(format!("{format} has no quality")));
    }
    if let Some(b) = o.bpp.filter(|b| !depths(&format).contains(b)) {
        let offered = depths(&format).iter().map(i64::to_string).collect::<Vec<_>>().join(", ");
        return Err(usage(if offered.is_empty() { format!("{format} has no --bpp") } else { format!("{format} takes --bpp {offered}, not {b}") }));
    }
    let Some(_) = named else {
        return Ok(Target { dir: o.out.clone(), stem: None, ext: extension(&format).into(), format });
    };
    if o.inputs.len() != 1 || o.inputs[0].is_dir() {
        return Err(usage("--out must be a folder for more than one photo"));
    }
    let part = |s: Option<&std::ffi::OsStr>| s.map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Target {
        dir: o.out.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new(".")).to_path_buf(),
        stem: Some(part(o.out.file_stem())), ext: part(o.out.extension()), format,
    })
}

// the photos in `dir`, by name, then each subfolder's; dot files, packages
// and the export's own folder are left out, as are links to folders, which
// can lead back up
fn photos_in(dir: &Path, recursive: bool, out: &Path, photos: &mut Vec<PathBuf>) -> std::io::Result<()> {
    let (mut files, mut dirs) = (Vec::new(), Vec::new());
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with('.') { continue }
        let (path, kind) = (entry.path(), entry.file_type()?);
        if kind.is_dir() {
            if recursive && !is_package(&path) && path != out { dirs.push(path); }
        } else if photo_candidate(&path) && path.is_file() {
            files.push(path);
        }
    }
    files.sort();
    dirs.sort();
    photos.append(&mut files);
    for d in dirs {
        photos_in(&d, recursive, out, photos)?;
    }
    Ok(())
}

// every photo once, by its full path. `out` is absolute
fn photos(o: &Options, out: &Path) -> Result<Vec<PathBuf>, Failure> {
    let mut found = Vec::new();
    for input in &o.inputs {
        let cannot = |e: std::io::Error| failed(format!("cannot read {}: {e}", input.display()));
        // the engine reads a path as the app gives it, without Windows' \\?\ form
        let full = plain_path(input.canonicalize().map_err(cannot)?);
        if full.is_dir() {
            if full == out {
                return Err(usage("--out must be another folder than the photos', or the next run would process the results"));
            }
            photos_in(&full, o.recursive, out, &mut found).map_err(cannot)?;
        } else if photo_candidate(&full) {
            found.push(full);
        } else {
            return Err(failed(format!("{} is not a photo", input.display())));
        }
    }
    let mut seen = HashSet::new();
    found.retain(|p| seen.insert(p.clone()));
    if found.is_empty() {
        return Err(failed("there are no photos there"));
    }
    Ok(found)
}

// canonicalize() gives \\?\C:\... on Windows, which darktable cannot use
pub(crate) fn plain_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    if let Some(text) = path.to_str() {
        if let Some(share) = text.strip_prefix(r"\\?\UNC\") { return PathBuf::from(format!(r"\\{share}")); }
        if let Some(plain) = text.strip_prefix(r"\\?\") { return PathBuf::from(plain); }
    }
    path
}

// the engine's requests are JSON, which holds Unicode only: a path in another
// encoding (an old Linux or NAS folder) cannot be sent
pub(crate) fn sendable(path: &Path) -> Result<&Path, String> {
    path.to_str().map(|_| path).ok_or_else(|| format!("the name {} is not UTF-8; rename it first", path.display()))
}

// a look by its file, its name, or "group/name" where two share one
fn look_file(look: &str, shipped: &Path, user: &Path) -> Result<PathBuf, Failure> {
    let file = Path::new(look);
    if look.to_ascii_lowercase().ends_with(".dtstyle") {
        return file.canonicalize().map(plain_path).map_err(|e| failed(format!("cannot read {look}: {e}")));
    }
    let looks = edit_cmds::looks_in(shipped, user).map_err(failed)?;
    let full = |l: &crate::typed_export::LookInfo| format!("{}/{}", l.group, l.name);
    let fits: Vec<_> = looks.iter().filter(|l| l.name == look || full(l) == look).collect();
    match fits.as_slice() {
        [] => Err(failed(format!("there is no look \"{look}\""))),
        [one] => Ok(PathBuf::from(&one.path)),
        many => Err(failed(format!("more than one look is called \"{look}\"; use one of: {}",
                                   many.iter().map(|l| full(l)).collect::<Vec<_>>().join(", ")))),
    }
}

// the copy of darktable's data an engine runs on, gone when dropped
#[derive(Debug)]
pub(crate) struct Private {
    pub(crate) dir: PathBuf,
    lock_file: PathBuf,
    lock: Option<File>,
    // the engine's log is kept, beside the copy, when a photo failed
    keep_log: bool,
}

impl Private {
    pub(crate) fn new(runtime: &Path, small: bool) -> Result<Private, Failure> {
        let root = runtime.join("command-line");
        let cannot = |e: std::io::Error| failed(format!("cannot copy Immage's data to {}: {e}", root.display()));
        make_private(&root).map_err(cannot)?;
        let gate = File::options().create(true).truncate(false).write(true).open(root.join("lock")).map_err(cannot)?;
        // without locks here, nothing can tell a running copy from a leftover
        let locks = gate.lock().is_ok();
        if locks { sweep(&root); }
        let name = format!("run-{}-{}", std::process::id(), chrono::Local::now().format("%Y%m%d%H%M%S%f"));
        let (dir, lock_file) = (root.join(&name), root.join(format!("{name}.lock")));
        let lock = File::create(&lock_file).map_err(cannot)?;
        if locks { lock.try_lock().map_err(|e| cannot(e.into()))?; }
        // from here a failure removes what was made
        let made = Private { dir, lock_file, lock: Some(lock), keep_log: false };
        drop(gate);
        made.fill(runtime, small)?;
        Ok(made)
    }

    fn fill(&self, runtime: &Path, small: bool) -> Result<(), Failure> {
        let cannot = |e: std::io::Error| failed(format!("cannot copy Immage's data to {}: {e}", self.dir.display()));
        make_private(&self.dir).map_err(cannot)?;
        for d in ["config", "cache"] { make_private(&self.dir.join(d)).map_err(cannot)?; }
        // none before the app's first start
        let config = runtime.join("config");
        if config.join("data.db").exists() {
            backup::copy_data_db(runtime, &self.dir.join("config/data.db")).map_err(failed)?;
        }
        if let Ok(entries) = std::fs::read_dir(&config) {
            for e in entries.flatten().filter(|e| !e.file_name().to_string_lossy().starts_with("data.db")) {
                copy_all(&e.path(), &self.dir.join("config").join(e.file_name())).map_err(cannot)?;
            }
        }
        // OpenCL programs already built for this GPU, which can take a minute.
        // one the app is writing now may be cut short; darktable builds it again
        if let Ok(entries) = std::fs::read_dir(runtime.join("cache")) {
            for e in entries.flatten().filter(|e| e.file_name().to_string_lossy().starts_with("cached_v")) {
                let _ = copy_all(&e.path(), &self.dir.join("cache").join(e.file_name()));
            }
        }
        // only what Engine reads at its start
        let mut kept = Map::new();
        for key in [settings::RESOURCES, settings::GPU_EDITS, settings::LUT_FOLDER, settings::FILM_PACK, settings::THUMB_THREADS] {
            if let Some(v) = settings::read_key(runtime, key) { kept.insert(key.into(), json!(v)); }
        }
        if small { kept.insert(settings::RESOURCES.into(), json!("small")); }
        std::fs::write(self.dir.join("settings.json"), Value::Object(kept).to_string()).map_err(cannot)
    }
}

impl Private {
    fn log(&self) -> PathBuf { self.dir.with_extension("engine.log") }
}

impl Drop for Private {
    fn drop(&mut self) {
        if self.keep_log { let _ = std::fs::rename(self.dir.join("engine.log"), self.log()); }
        let _ = std::fs::remove_dir_all(&self.dir);
        // Windows does not remove an open file
        self.lock = None;
        let _ = std::fs::remove_file(&self.lock_file);
    }
}

fn make_private(dir: &Path) -> std::io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

fn copy_all(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() { return std::fs::copy(from, to).map(|_| ()); }
    make_private(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        copy_all(&e.path(), &to.join(e.file_name()))?;
    }
    Ok(())
}

// the copies of runs that were killed: their lock went with them. under the
// gate, so none is seen between being made and being locked
fn sweep(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for path in entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "lock")) {
        let Ok(file) = File::options().write(true).open(&path) else { continue };
        if file.try_lock().is_err() { continue }
        let copy = path.with_extension("");
        if std::fs::remove_dir_all(&copy).is_err() && copy.exists() { continue }
        drop(file);
        let _ = std::fs::remove_file(&path);
    }
    // failed runs' logs, after a week
    let week = std::time::Duration::from_secs(7 * 24 * 3600);
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for e in entries.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".engine.log")) {
        if e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > week) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

// one --save-edits run at a time: two would write the same photos' sidecars.
// taken before instance.lock, never waited for, held to the end
pub(crate) fn save_edits_lock(runtime: &Path) -> Result<Option<File>, Failure> {
    let root = runtime.join("command-line");
    let cannot = |e: std::io::Error| failed(format!("cannot use {}: {e}", root.display()));
    make_private(&root).map_err(cannot)?;
    let file = File::options().create(true).truncate(false).write(true).open(root.join("save-edits.lock")).map_err(cannot)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Err(locked(LockError::Busy, "another --save-edits run is going; try again when it has finished")),
        // where locks do not work there is none, as with instance.lock
        Err(std::fs::TryLockError::Error(_)) => Ok(None),
    }
}

enum Done {
    Saved(PathBuf),
    Skipped(PathBuf),
}

// how each photo is written: the options typed, then the export preset's
// settings (cli/main.ts, exportFind), then the export dialog's defaults
// (exportSettings.ts, DEFAULTS)
#[derive(Debug, PartialEq)]
struct Chosen {
    quality: Option<i64>,
    bpp: Option<i64>,
    color_space: String,
    // nits, with a PQ color space only
    pq_peak: Option<i64>,
    long_edge: Option<i64>,
    conflict: String,
    // the dialog's Metadata section and keywords, sent as they are
    extra: serde_json::Map<String, Value>,
    // the preset's id, for each photo's frame and name (exportPlan)
    preset: Option<String>,
}

fn chosen(o: &Options, to: &Target, preset: Option<&Value>) -> Chosen {
    let p = |k: &str| preset.map(|p| &p[k]).filter(|v| !v.is_null());
    let format = to.format.as_str();
    let quality = has_quality(format).then(|| o.quality.or_else(|| p("quality").and_then(Value::as_i64)).unwrap_or(90));
    let text = |given: &Option<String>, key: &str, of: &[&str], usual: &str| given.clone()
        .or_else(|| p(key).and_then(Value::as_str).filter(|v| of.contains(v)).map(str::to_string))
        .unwrap_or_else(|| usual.into());
    // a preset's HDR space on a format that cannot be HDR: the SDR one
    // (a typed one is refused before, in run)
    let mut color_space = text(&o.color_space, "colorSpace", &SPACES, "srgb");
    if !HDR_FORMATS.contains(&format) { color_space = sdr_of(&color_space).to_string(); }
    let hdr = is_hdr(&color_space);
    let bpp = depths(format).first().map(|least| {
        // OpenEXR's is 32 in the dialog, the others' 8
        let usual = if format == "exr" { 32 } else { *least };
        let b = o.bpp.or_else(|| p("bpp").and_then(Value::as_i64).filter(|b| depths(format).contains(b))).unwrap_or(usual);
        // HDR at 8 bits bands: 10, or PNG's 16 (exportSettings.ts, depthOf)
        if hdr && b == 8 { if format == "png" { 16 } else { 10 } } else { b }
    });
    let pq_peak = color_space.starts_with("pq_").then(|| o.pq_peak
        .or_else(|| p("pqPeak").and_then(Value::as_i64).filter(|n| (203..=10_000).contains(n))).unwrap_or(1000));
    let mut extra = serde_json::Map::new();
    extra.insert("serials".into(), json!(false));
    for key in ["location", "camera", "serials", "description", "tags", "history"] {
        if let Some(v) = p(key).filter(|v| v.is_boolean()) { extra.insert(key.into(), v.clone()); }
    }
    if let Some(k) = p("keywords").filter(|k| k.as_array().is_some_and(|a| !a.is_empty())) {
        extra.insert("keywords".into(), k.clone());
    }
    Chosen {
        quality, bpp, color_space, pq_peak,
        long_edge: o.long_edge.or_else(|| p("longEdge").and_then(Value::as_i64)),
        conflict: text(&o.conflict, "conflict", &["unique", "overwrite", "skip"], "unique"),
        extra,
        preset: p("id").and_then(Value::as_str).map(str::to_string),
    }
}

// a name from a preset's pattern, as one file name
fn plain_stem(stem: &str) -> String {
    stem.chars().map(|c| if std::path::is_separator(c) || c == ':' { '_' } else { c }).collect::<String>().trim().to_string()
}

struct Job<'a> {
    o: &'a Options,
    c: &'a Chosen,
    // the photo's place in the run, for a preset's numbered names
    seq: usize,
    total: usize,
    target: &'a Target,
    dir: &'a Path,
    look: Option<PathBuf>,
    xmp: Option<PathBuf>,
    originals: HashSet<String>,
    // MCP export: overwrite never replaces a photo it did not write itself (the
    // agent cannot see what the folder holds), so it holds what this run exported
    own_exports: Option<&'a HashSet<String>>,
    taken: HashSet<String>,
}

impl Job<'_> {
    fn photo(&mut self, engine: &RefCell<Engine>, script: Option<&Script>, photo: &Path) -> Result<Done, String> {
        sendable(photo)?;
        // one request at a time: the script sends its own in between
        let send = |req: Value| engine.borrow_mut().request(req);
        let reply = send(json!({ "cmd": "import", "files": [photo] }))?;
        let images = reply["images"].as_array().map(Vec::as_slice).unwrap_or_default();
        // the photo itself, not its virtual copies
        let imgid = images.iter().find(|i| i["copy"] != json!(true)).or(images.first())
            .and_then(|i| i["imgid"].as_i64()).ok_or("this photo could not be read")?;
        if let Some(xmp) = &self.xmp {
            send(json!({ "cmd": "xmp_read", "imgid": imgid, "path": xmp }))?;
        }
        // as the app would start it, then the preset, as Editing Presets applies one
        if let Some(script) = script.filter(|_| self.o.defaults || self.o.preset.is_some()) {
            let r = script.call("edit", &json!({ "path": photo, "imgid": imgid, "preset": self.o.preset, "defaults": self.o.defaults }))?;
            if r["skipped"] == json!("raw-only") {
                eprintln!("immage: {}: the preset is for RAW photos only; saved without it", photo.display());
            }
        }
        if self.look.is_some() || self.o.save_edits {
            send(json!({ "cmd": "open", "path": photo, "imgid": imgid }))?;
            if let Some(look) = &self.look {
                send(json!({ "cmd": "look", "path": look }))?;
            }
            if self.o.save_edits {
                send(json!({ "cmd": "save" }))?;
            }
        }
        self.write(engine, script, photo, imgid)
    }

    // the photo's file, from what the engine holds of it now: the open
    // session's edit, which an export without a job tag writes to the library
    // itself (engine/main.c, _cmd_export), or the stored one
    fn write(&mut self, engine: &RefCell<Engine>, script: Option<&Script>, photo: &Path, imgid: i64) -> Result<Done, String> {
        let send = |req: Value| engine.borrow_mut().request(req);
        // the export preset's frame and file name for this photo
        let plan = match (script, &self.c.preset) {
            (Some(script), Some(id)) => script.call("exportPlan",
                &json!({ "preset": id, "imgid": imgid, "seq": self.seq, "total": self.total }))?,
            _ => Value::Null,
        };
        let stem = self.target.stem.clone()
            .or_else(|| plan["stem"].as_str().map(plain_stem).filter(|s| !s.is_empty()))
            .unwrap_or_else(|| photo.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());
        let first = self.dir.join(format!("{stem}.{}", self.target.ext));
        // never over a photo that is being processed
        let conflict = if self.originals.contains(&target_key(&first)) { "unique" } else { &self.c.conflict };
        if self.own_exports.is_some_and(|own| !own.contains(&target_key(&first)))
            && self.c.conflict == "overwrite" && first.is_file() && photo_candidate(&first) {
            return Err(format!("export will not replace {}, which is a photo; give another name or folder", first.display()));
        }
        let Some(out) = export_target(self.dir, &stem, &self.target.ext, conflict, false,
            &|p, _| !self.taken.contains(&target_key(p)), &|p| self.taken.contains(&target_key(p)), &|_| ()) else {
            return Ok(Done::Skipped(first));
        };
        prepare_denoise(engine, imgid)?;
        let mut req = json!({ "cmd": "export", "imgid": imgid, "out": out, "format": self.target.format,
                              "color_space": self.c.color_space });
        for (k, v) in &self.c.extra { req[k] = v.clone(); }
        if let Some(q) = self.c.quality { req["quality"] = json!(q); }
        if let Some(b) = self.c.bpp { req["bpp"] = json!(b); }
        if let Some(n) = self.c.pq_peak { req["pq_peak"] = json!(n); }
        if let Some(l) = self.c.long_edge { req["long_edge"] = json!(l); }
        if !plan["frame"].is_null() { req["frame"] = plan["frame"].clone(); }
        send(req)?;
        self.taken.insert(target_key(&out));
        Ok(Done::Saved(out))
    }
}

// the engine on a copy of darktable's data uses the app's AI Denoise planes,
// so a photo prepared there, or in an earlier run, is not prepared again
// (engine/ai.c, _plane_dir); the app's own engine has them in its cache
pub(crate) fn share_aidenoise_cache(runtime: &Path) {
    let _ = crate::engine::AIDENOISE_CACHE.set(runtime.join("cache").join("aidenoise"));
    let _ = PLANE_LIMIT_MB.set(crate::ai_cmds::plane_limit_mb(
        crate::settings::read_key(runtime, crate::ai_cmds::PLANE_LIMIT_KEY).as_deref()));
}

static PLANE_LIMIT_MB: std::sync::OnceLock<u64> = std::sync::OnceLock::new();

// a photo whose edit has AI Denoise on is prepared before it exports, as the
// app does (ai_cmds.rs, aidenoise_for_export), or it would export without it.
// an engine without AI has nothing to prepare
fn prepare_denoise(engine: &RefCell<Engine>, imgid: i64) -> Result<(), String> {
    let Ok(reply) = engine.borrow_mut().request(json!({ "cmd": "aidenoise_status", "imgids": [imgid], "refresh": false }))
        else { return Ok(()) };
    let photo = &reply["photos"][0];
    if photo["enabled"] != json!(true) || photo["state"] != json!("missing") {
        return Ok(());
    }
    let tagged = engine.borrow().tagged();
    let tag = tagged.tag();
    let answer = tagged.expect(tag)?;
    engine.borrow_mut().request(json!({ "cmd": "aidenoise_prepare", "imgid": imgid, "tag": tag }))?;
    let prepared = answer.wait();
    // the app's limit for the folder they share, as after its own prepare
    let _ = engine.borrow_mut().request(json!({ "cmd": "aidenoise_cache", "clear": false,
        "limit_mb": PLANE_LIMIT_MB.get().copied().unwrap_or_else(|| crate::ai_cmds::plane_limit_mb(None)) }));
    prepared.map(|_| ()).map_err(|e| format!("AI Denoise could not be prepared: {e}"))
}

pub(crate) fn run(args: &[OsString], runtime: &Path, places: FindPlaces) -> Result<Output, Failure> {
    let o = options(args)?;
    // the page's code for the defaults and the presets; a wrong name fails here
    let script = if o.defaults || o.preset.is_some() || o.export_preset.is_some() {
        let script = Script::new(runtime).map_err(failed)?;
        if let Some(p) = &o.preset { script.call("find", &json!(p)).map_err(failed)?; }
        Some(script)
    } else { None };
    let preset = match (&script, &o.export_preset) {
        (Some(script), Some(p)) => Some(script.call("exportFind", &json!(p)).map_err(failed)?),
        _ => None,
    };
    let to = target(&o, preset.as_ref().and_then(|p| p["format"].as_str()))?;
    if o.color_space.as_deref().is_some_and(is_hdr) && !HDR_FORMATS.contains(&to.format.as_str()) {
        return Err(usage(format!("{} is HDR: use --format avif, heif, jxl or png", o.color_space.as_deref().unwrap_or_default())));
    }
    let c = chosen(&o, &to, preset.as_ref());
    if let Some(p) = &preset {
        if p["upscale"].as_i64().unwrap_or(0) > 0 {
            eprintln!("immage: the command line does not upscale; the photos are exported at their own size");
        }
        if p["keywordsOnOriginal"] == json!(true) {
            eprintln!("immage: the export preset's keywords go into the exported files only, not the originals");
        }
    }
    let xmp = o.xmp.as_ref().map(|x| x.canonicalize().map(plain_path).map_err(|e| failed(format!("cannot read {}: {e}", x.display())))).transpose()?;
    // all that can be wrong with the request comes before anything is made
    let known = to.dir.canonicalize().map(plain_path).unwrap_or_default();
    let photos = photos(&o, &known)?;
    let Places { engine: bin, looks, models } = places(runtime).map_err(failed)?;
    let look = o.look.as_ref().map(|l| look_file(l, &looks, &runtime.join("looks"))).transpose()?;
    // two engines on one GPU share its memory. asked before this run's own hold
    let small = instance_lock::in_use(runtime);
    // with --save-edits: the app would write its own edit over this one, or
    // this one over it, and so would another such run. the app is checked at
    // the start only; one opened during the run is not stopped (design note).
    // the shared hold keeps a restore out until the run ends
    let _editing = if o.save_edits {
        // first, without waiting: a run holding it holds instance.lock shared too
        let one = save_edits_lock(runtime)?;
        drop(instance_lock::exclusive(runtime).map_err(|e| locked(e,
            "Immage is open, or another command is using its data. Quit Immage before --save-edits, or leave --save-edits out."))?);
        let held = instance_lock::for_app(runtime)
            .map_err(|()| locked(LockError::Busy, "a restore is running; try again when it has finished"))?;
        Some((one, held))
    } else { None };
    std::fs::create_dir_all(&to.dir).map_err(|e| failed(format!("cannot make {}: {e}", to.dir.display())))?;
    let dir = to.dir.canonicalize().map(plain_path).map_err(|e| failed(format!("cannot use {}: {e}", to.dir.display())))?;
    for path in [Some(&dir), look.as_ref(), xmp.as_ref()].into_iter().flatten() { sendable(path).map_err(failed)?; }

    let mut private = {
        // waits, as another run asking whether the app is open has it alone for a moment
        let _lock = instance_lock::for_app(runtime)
            .map_err(|()| locked(LockError::Busy, "a restore is running; try again when it has finished"))?;
        // as the app does when it starts, for a computer that has not run 0.53.0 yet
        if let Err(e) = crate::model_dirs::migrate(runtime, &models) {
            eprintln!("immage: cannot move a model folder: {e}");
        }
        Private::new(runtime, small)?
    };
    let start = if o.save_edits { Engine::spawn } else { Engine::spawn_without_sidecars };
    // declared after `private`, so it has stopped before its folder goes
    share_aidenoise_cache(runtime);
    let mut engine = start(&bin, &private.dir, &models)
        .map_err(|e| failed(format!("cannot start {}: {e}", bin.display())))?;
    // an HDR export's depth may be raised from the one typed (chosen)
    can_write(&mut engine, &to.format, if is_hdr(&c.color_space) { c.bpp } else { o.bpp })?;
    // shared with the script, which sends its own requests between this loop's
    let engine = Rc::new(RefCell::new(engine));
    if let Some(script) = &script { script.attach(&engine, &private.dir).map_err(failed)?; }

    let mut job = Job {
        o: &o, c: &c, seq: 0, total: photos.len(), target: &to, dir: &dir, look, xmp,
        originals: photos.iter().map(|p| target_key(p)).collect(), taken: HashSet::new(), own_exports: None,
    };
    let (mut saved, mut skipped, mut bad) = (0, 0, 0);
    let mut stdout = std::io::stdout();
    for (n, photo) in photos.iter().enumerate() {
        let shown = photo.display();
        let _ = writeln!(std::io::stderr(), "{}/{} {shown}", n + 1, photos.len());
        job.seq = n + 1;
        let done = job.photo(&engine, script.as_ref(), photo);
        let (line, record) = match &done {
            Ok(Done::Saved(p)) => { saved += 1; (Some(p.display().to_string()), json!({ "status": "saved", "output": p.to_string_lossy() })) }
            Ok(Done::Skipped(p)) => { skipped += 1; (None, json!({ "status": "skipped", "output": p.to_string_lossy() })) }
            Err(e) => {
                bad += 1;
                let _ = writeln!(std::io::stderr(), "immage: {shown}: {e}");
                (None, json!({ "status": "failed", "error": e }))
            }
        };
        // one at a time as they are done, for a script that follows along
        if o.json {
            let mut record = record;
            record["photo"] = json!(photo.to_string_lossy());
            let _ = writeln!(stdout, "{record}");
        } else if let Some(line) = line {
            let _ = writeln!(stdout, "{line}");
        }
        let _ = stdout.flush();
        // a photo that ends the engine does not end the run
        let mut engine = engine.borrow_mut();
        if done.is_err() && engine.request(json!({ "cmd": "version" })).is_err() {
            // a crash in the GPU driver would take the next engine down on
            // the same photo kind: the rest of the run goes on the CPU
            let link = engine.link();
            link.wait_stderr(std::time::Duration::from_millis(500));
            if crate::engine::last_crash_was_gpu(&private.dir) && link.set_cpu_only() {
                let _ = writeln!(std::io::stderr(), "the engine crashed in the GPU driver; the rest of the run uses the CPU");
            }
            engine.respawn().map_err(|e| failed(format!("the engine stopped and cannot start again: {e}")))?;
        }
    }
    let _ = writeln!(std::io::stderr(), "{saved} saved, {skipped} skipped, {bad} failed");
    if bad > 0 {
        private.keep_log = true;
        let _ = writeln!(std::io::stderr(), "engine log: {}", private.log().display());
    }
    Ok(Output {
        code: if bad > 0 { FAILED } else { 0 },
        text: String::new(),
        json: json!({ "ok": bad == 0, "saved": saved, "skipped": skipped, "failed": bad }),
    })
}

// the MCP server's export tool's arguments as the command line's own, so one
// parser checks them: --out is required, the rest are the options of the same name
fn export_args(args: &Value, photo: &Path) -> Result<Vec<OsString>, String> {
    let mut list: Vec<OsString> = vec!["--no-defaults".into()];
    for (key, option) in [("out", "--out"), ("format", "--format"), ("quality", "--quality"), ("bpp", "--bpp"),
                          ("color_space", "--color-space"), ("long_edge", "--long-edge"),
                          ("export_preset", "--export-preset"), ("conflict", "--conflict")] {
        let word = match args.get(key) {
            None | Some(Value::Null) => continue,
            Some(Value::String(t)) if !["quality", "bpp", "long_edge"].contains(&key) => t.clone(),
            Some(v) if v.is_i64() && ["quality", "bpp", "long_edge"].contains(&key) => v.to_string(),
            Some(_) => return Err(format!("{key} is {}", if ["quality", "bpp", "long_edge"].contains(&key) { "a whole number" } else { "text" })),
        };
        list.push(option.into());
        list.push(word.into());
    }
    if args.get("out").is_none_or(Value::is_null) { return Err("export needs out, a file or folder path".into()); }
    list.push("--".into());
    list.push(photo.into());
    Ok(list)
}

// the command line's wording for an option, as the tool's argument
fn argument_words(text: &str) -> String {
    let text = text.split("\nRun immage").next().unwrap_or(text);
    ["color-space", "long-edge", "export-preset"].iter().fold(text.to_string(), |t, k| t.replace(&format!("--{k}"), &k.replace('-', "_")))
        .replace("--", "")
}

/// A path an agent gave: `~` or `~/` is the home folder, and anything else
/// must already be a full path, as the server's own folder is not the
/// agent's.
pub(crate) fn tool_path(text: &str, what: &str) -> Result<PathBuf, String> {
    let rest = text.strip_prefix('~').filter(|r| r.is_empty() || r.starts_with(['/', std::path::MAIN_SEPARATOR]));
    let path = match rest {
        Some(rest) => {
            let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).filter(|h| !h.is_empty())
                .ok_or_else(|| format!("{what} starts with ~, and the home folder is not known; give a full path"))?;
            PathBuf::from(home).join(rest.trim_start_matches(['/', std::path::MAIN_SEPARATOR]))
        }
        None => PathBuf::from(text),
    };
    if !path.is_absolute() { return Err(format!("{what} needs a full path (for example ~/Exports/photo.jpg), not {text}")); }
    Ok(path)
}

/// Writes the photo the engine has open, as it looks now, for the MCP server's
/// export tool. `args` are the tool's: out, and format, quality, bpp,
/// color_space, long_edge, export_preset, conflict as `process` has them. The
/// settled session is the caller's to wait for. Where the file went, or None
/// when the conflict choice left an existing file alone.
pub(crate) fn export_open(engine: &Rc<RefCell<Engine>>, script: &Script, photo: &Path, imgid: i64, args: &Value, own: &mut HashSet<String>) -> Result<(PathBuf, bool), String> {
    // a path the agent gives is a full one, and a share that stalls is found
    // out before anything else touches it
    let mut args = args.clone();
    if let Some(text) = args.get("out").and_then(Value::as_str) {
        let out = tool_path(text, "out")?;
        if !crate::volumes::answering(&out) { return Err(format!("{} does not answer", out.display())); }
        args["out"] = json!(out.to_string_lossy());
    }
    let o = options(&export_args(&args, photo)?).map_err(|f| argument_words(&f.text))?;
    let preset = match &o.export_preset {
        Some(p) => Some(script.call("exportFind", &json!(p))?),
        None => None,
    };
    let to = target(&o, preset.as_ref().and_then(|p| p["format"].as_str())).map_err(|f| argument_words(&f.text))?;
    let c = chosen(&o, &to, preset.as_ref());
    if o.out.canonicalize().map(plain_path).is_ok_and(|p| target_key(&p) == target_key(photo)) {
        return Err("out is the photo itself; export never replaces a photo".into());
    }
    // a stalled share must not hold the engine's request, or the agent's
    if !crate::volumes::answering(&to.dir) { return Err(format!("{} does not answer", to.dir.display())); }
    std::fs::create_dir_all(&to.dir).map_err(|e| format!("cannot make {}: {e}", to.dir.display()))?;
    let dir = to.dir.canonicalize().map(plain_path).map_err(|e| format!("cannot use {}: {e}", to.dir.display()))?;
    // a name that is the photo's own is a mistake to report, not one to go round
    if let Some(stem) = &to.stem {
        if target_key(&dir.join(format!("{stem}.{}", to.ext))) == target_key(photo) {
            return Err("out is the photo itself; export never replaces a photo".into());
        }
    }
    can_write(&mut engine.borrow_mut(), &to.format, o.bpp).map_err(|f| f.text)?;
    let mut job = Job {
        o: &o, c: &c, seq: 1, total: 1, target: &to, dir: &dir, look: None, xmp: None,
        originals: HashSet::from([target_key(photo)]), taken: HashSet::new(), own_exports: Some(own),
    };
    let done = job.write(engine, Some(script), photo, imgid)?;
    match done {
        Done::Saved(p) => { own.insert(target_key(&p)); Ok((p, true)) }
        Done::Skipped(p) => Ok((p, false)),
    }
}

// AVIF, HEIF and OpenEXR depend on this engine's libraries (exportSettings.ts, PROBED)
fn can_write(engine: &mut Engine, format: &str, bpp: Option<i64>) -> Result<(), Failure> {
    if !["avif", "heif", "exr"].contains(&format) { return Ok(()); }
    let reply = engine.request(json!({ "cmd": "export_formats" })).map_err(failed)?;
    let offered: Vec<i64> = reply["formats"][format].as_array().into_iter().flatten().filter_map(Value::as_i64).collect();
    if offered.is_empty() {
        return Err(failed(format!("this Immage cannot write {format}")));
    }
    match bpp {
        Some(b) if !offered.contains(&b) => Err(failed(format!("this Immage cannot write {format} with {b} bits"))),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::USAGE;

    fn parse(a: &[&str]) -> Result<Options, Failure> {
        options(&a.iter().map(OsString::from).collect::<Vec<_>>())
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("immage-process-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d.canonicalize().unwrap()
    }

    #[test]
    #[cfg(unix)]
    fn a_path_that_is_not_utf8_is_refused_by_name() {
        use std::os::unix::ffi::OsStrExt;
        let name = |b: &'static [u8]| Path::new(std::ffi::OsStr::from_bytes(b));
        assert!(sendable(name("/p/café.jpg".as_bytes())).is_ok());
        let e = sendable(name(b"/p/caf\xe9.jpg")).unwrap_err();
        assert!(e.contains("caf") && e.contains("not UTF-8"), "{e}");
    }

    #[test]
    fn export_preset_under_typed_options() {
        let preset = json!({ "id": "e1", "format": "png", "quality": 70, "bpp": 16, "colorSpace": "adobergb",
                             "longEdge": 300, "conflict": "skip", "camera": false, "keywords": ["a"] });
        // the preset's format, its depth where the format has it, its metadata choices
        let o = parse(&["a.orf", "--out", "x", "--export-preset", "e1"]).unwrap();
        let to = target(&o, Some("png")).unwrap();
        let c = chosen(&o, &to, Some(&preset));
        assert_eq!((to.format.as_str(), c.quality, c.bpp, c.color_space.as_str(), c.long_edge, c.conflict.as_str()),
                   ("png", None, Some(16), "adobergb", Some(300), "skip"));
        assert_eq!((c.extra["camera"].clone(), c.extra["keywords"].clone(), c.preset.as_deref()), (json!(false), json!(["a"]), Some("e1")));
        // typed options and a file name win
        let o = parse(&["a.orf", "--out", "x.jpg", "--export-preset", "e1", "--quality", "95",
                        "--color-space", "srgb", "--long-edge", "100", "--conflict", "overwrite"]).unwrap();
        let to = target(&o, Some("png")).unwrap();
        let c = chosen(&o, &to, Some(&preset));
        assert_eq!((to.format.as_str(), c.quality, c.bpp, c.color_space.as_str(), c.long_edge, c.conflict.as_str()),
                   ("jpeg", Some(95), None, "srgb", Some(100), "overwrite"));
        // without a preset, the dialog's defaults
        let o = parse(&["a.orf", "--out", "x"]).unwrap();
        let c = chosen(&o, &target(&o, None).unwrap(), None);
        assert_eq!((c.quality, c.bpp, c.color_space.as_str(), c.long_edge, c.conflict.as_str(), c.extra.len()),
                   (Some(90), None, "srgb", None, "unique", 1));
        assert_eq!(plain_stem(" a/b:c "), "a_b_c");
    }

    #[test]
    fn hdr_color_spaces() {
        // a typed PQ space: at least 10 bits, the peak typed or 1000 nits
        let o = parse(&["a.orf", "--out", "x.avif", "--color-space", "pq_rec2020", "--pq-peak", "2000"]).unwrap();
        let c = chosen(&o, &target(&o, None).unwrap(), None);
        assert_eq!((c.color_space.as_str(), c.bpp, c.pq_peak), ("pq_rec2020", Some(10), Some(2000)));
        let o = parse(&["a.orf", "--out", "x.png", "--color-space", "pq_p3"]).unwrap();
        let c = chosen(&o, &target(&o, None).unwrap(), None);
        assert_eq!((c.bpp, c.pq_peak), (Some(16), Some(1000)));
        // HLG has no peak to set
        let o = parse(&["a.orf", "--out", "x.jxl", "--color-space", "hlg_rec2020", "--bpp", "12"]).unwrap();
        let c = chosen(&o, &target(&o, None).unwrap(), None);
        assert_eq!((c.bpp, c.pq_peak), (Some(12), None));
        // a preset's HDR space on a JPEG: the SDR one with its primaries
        let preset = json!({ "id": "e1", "format": "avif", "colorSpace": "pq_p3", "pqPeak": 4000 });
        let o = parse(&["a.orf", "--out", "x.jpg", "--export-preset", "e1"]).unwrap();
        let c = chosen(&o, &target(&o, Some("avif")).unwrap(), Some(&preset));
        assert_eq!((c.color_space.as_str(), c.pq_peak), ("displayp3", None));
        let o = parse(&["a.orf", "--out", "x", "--export-preset", "e1"]).unwrap();
        let c = chosen(&o, &target(&o, Some("avif")).unwrap(), Some(&preset));
        assert_eq!((c.color_space.as_str(), c.bpp, c.pq_peak), ("pq_p3", Some(10), Some(4000)));
        for a in [&["a.orf", "--out", "x", "--pq-peak", "100"][..], &["a.orf", "--out", "x", "--color-space", "pq"]] {
            assert_eq!(parse(a).unwrap_err().code, USAGE, "{a:?}");
        }
    }

    #[test]
    fn tool_paths_are_full_or_start_at_home() {
        let home = PathBuf::from(std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap());
        assert_eq!(tool_path("~", "out").unwrap(), home);
        assert_eq!(tool_path("~/Exports/a.jpg", "out").unwrap(), home.join("Exports/a.jpg"));
        let full = std::env::temp_dir().join("a.jpg");
        assert_eq!(tool_path(&full.to_string_lossy(), "out").unwrap(), full);
        for bad in ["a.jpg", "exports/a.jpg", "../a.jpg", "~user/a.jpg", "~a", ""] {
            let e = tool_path(bad, "out").unwrap_err();
            assert!(e.contains("full path") && e.starts_with("out"), "{bad}: {e}");
        }
    }

    #[test]
    fn arguments() {
        for a in [&[][..], &["a.orf"], &["--out", "x"], &["a.orf", "--out"], &["a.orf", "--out", "x", "--preset"],
                  &["a.orf", "--out", "x", "--no-defaults", "--save-edits"],
                  &["a.orf", "--out", "x", "--no-defaults", "--quality", "0"],
                  &["a.orf", "--out", "x", "--no-defaults", "--format", "gif"],
                  &["a.orf", "--out", "x", "--no-defaults", "--bogus"]] {
            assert_eq!(parse(a).unwrap_err().code, USAGE, "{a:?}");
        }
        let o = parse(&["a.orf", "--out=o", "--no-defaults", "--quality=80", "--long-edge", "2048", "--", "-b.orf"]).unwrap();
        assert_eq!((o.inputs.len(), o.quality, o.long_edge, o.conflict.as_deref()), (2, Some(80), Some(2048), None));
        assert_eq!(o.inputs[1], PathBuf::from("-b.orf"));
        assert!(!o.defaults && o.preset.is_none());
        // the new-photo defaults unless told otherwise, and they are an edit to save
        let o = parse(&["a.orf", "--out", "x", "--preset=B&W Contrast", "--save-edits"]).unwrap();
        assert!(o.defaults && o.save_edits);
        assert_eq!(o.preset.as_deref(), Some("B&W Contrast"));
        assert!(parse(&["a.orf", "--out", "x", "--save-edits"]).is_ok());
    }

    #[test]
    fn the_mcp_export_tool_is_checked_by_the_same_parser() {
        let photo = Path::new("/p/a.orf");
        let parse = |a: Value| options(&export_args(&a, photo)?).map_err(|f| argument_words(&f.text));
        let o = parse(json!({ "out": "/o/x.png", "bpp": 16, "color_space": "adobergb", "long_edge": 800, "conflict": "skip" })).unwrap();
        assert_eq!((o.out, o.bpp, o.color_space.as_deref(), o.long_edge, o.conflict.as_deref(), o.inputs, o.defaults),
                   (PathBuf::from("/o/x.png"), Some(16), Some("adobergb"), Some(800), Some("skip"), vec![photo.to_path_buf()], false));
        let bad = |a: Value| parse(a).unwrap_err();
        assert!(bad(json!({})).contains("out"));
        assert!(bad(json!({ "out": "x", "quality": "9" })).contains("whole number"));
        assert!(bad(json!({ "out": "x", "format": 3 })).contains("text"));
        // the words are the tool's, with no dashes
        let text = bad(json!({ "out": "x", "color_space": "cmyk" }));
        assert!(text.contains("color_space") && !text.contains("--") && !text.contains("Run immage"), "{text}");
        assert!(bad(json!({ "out": "x", "long_edge": 5 })).contains("long_edge"));
    }

    #[test]
    fn one_save_at_a_time() {
        let d = dir("saves");
        let first = save_edits_lock(&d).unwrap();
        assert!(first.is_some());
        assert_eq!(save_edits_lock(&d).unwrap_err().code, crate::cli::BUSY);
        drop(first);
        assert!(save_edits_lock(&d).is_ok());
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn targets() {
        let at = |more: &[&str]| target(&parse(&[&["a.orf", "--no-defaults"], more].concat()).unwrap(), None);
        let t = at(&["--out", "x/b.jpeg"]).unwrap();
        assert_eq!((t.stem.as_deref(), t.ext.as_str(), t.format.as_str()), (Some("b"), "jpeg", "jpeg"));
        assert_eq!(at(&["--out", "b.tif"]).unwrap().dir, PathBuf::from("."));
        assert_eq!(at(&["--out", "x.jpg/"]).unwrap().stem, None);
        assert_eq!(at(&["--out", "x", "--format", "heif"]).unwrap().ext, "heic");
        for a in [&["--out", "b.jpg", "--format", "png"][..], &["--out", "x", "--format", "png", "--quality", "9"],
                  &["--out", "x", "--format", "png", "--bpp", "10"], &["--out", "x", "--bpp", "8"], &["b.orf", "--out", "b.jpg"]] {
            assert_eq!(at(a).unwrap_err().code, USAGE, "{a:?}");
        }
    }

    #[test]
    fn finds_photos_once_and_not_the_results() {
        let d = dir("find");
        for f in ["b.orf", "a.jpg", "notes.txt", ".hidden.jpg", "sub/c.dng", "out/a.jpg"] {
            let p = d.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, "").unwrap();
        }
        let out = d.join("out");
        let names = |o: Options| photos(&o, &out).unwrap().iter().map(|p| p.strip_prefix(&d).unwrap().to_string_lossy().replace('\\', "/")).collect::<Vec<_>>();
        let opts = |recursive, inputs: &[PathBuf]| Options { inputs: inputs.to_vec(), recursive, ..Options::default() };
        assert_eq!(names(opts(false, &[d.clone(), d.join("a.jpg")])), ["a.jpg", "b.orf"]);
        assert_eq!(names(opts(true, &[d.clone()])), ["a.jpg", "b.orf", "sub/c.dng"]);
        assert_eq!(photos(&opts(false, &[out.clone()]), &out).unwrap_err().code, USAGE);
        assert_eq!(photos(&opts(false, &[d.join("notes.txt")]), &out).unwrap_err().code, FAILED);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_copy_is_removed_and_so_are_killed_runs_but_not_live_ones() {
        let d = dir("private");
        std::fs::create_dir_all(d.join("config/sub")).unwrap();
        std::fs::write(d.join("config/sub/x"), "x").unwrap();
        std::fs::write(d.join("settings.json"), r#"{"immage.thumbThreads":"3","immage.other":"private"}"#).unwrap();
        let root = d.join("command-line");
        std::fs::create_dir_all(root.join("run-1-1/config")).unwrap();
        std::fs::write(root.join("run-1-1.lock"), "").unwrap();
        let one = Private::new(&d, true).unwrap();
        assert!(!root.join("run-1-1").exists() && !root.join("run-1-1.lock").exists());
        assert!(one.dir.join("config/sub/x").is_file());
        let text = std::fs::read_to_string(one.dir.join("settings.json")).unwrap();
        assert!(text.contains("small") && text.contains("thumbThreads") && !text.contains("other"));
        let two = Private::new(&d, false).unwrap();
        assert!(one.dir.exists() && two.dir.exists());
        let gone = (one.dir.clone(), one.lock_file.clone());
        drop(one);
        assert!(!gone.0.exists() && !gone.1.exists() && two.dir.exists());
        drop(two);
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn looks_by_name_or_file() {
        let d = dir("looks");
        std::fs::create_dir_all(d.join("pack")).unwrap();
        for f in ["P - Mono_Soft.dtstyle", "P - Color_Soft.dtstyle", "P - Color_Bold.dtstyle"] { std::fs::write(d.join("pack").join(f), "").unwrap(); }
        let find = |l: &str| look_file(l, &d, &d.join("none"));
        assert!(find("Bold").unwrap().ends_with("P - Color_Bold.dtstyle"));
        assert!(find("Mono/Soft").unwrap().ends_with("P - Mono_Soft.dtstyle"));
        assert!(find("Soft").unwrap_err().text.contains("Color/Soft"));
        assert!(find("None").is_err() && find("no.dtstyle").is_err());
        std::fs::remove_dir_all(d).unwrap();
    }
}
