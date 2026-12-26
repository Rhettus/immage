// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Immage's command line: `immage backup create|inspect|restore`. main() comes
//! here before Tauri starts, so there is no window, webview or engine. Results
//! go to stdout, as text or with --json as one JSON object; everything else
//! goes to stderr. The text is English: scripts read it.

use crate::instance_lock::{self, LockError};
use crate::settings::Settings;
use crate::{backup, cli_process, cull_learn_log, mcp};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::io::Write;
use std::path::{Path, PathBuf};

pub(crate) const FAILED: i32 = 1;
pub(crate) const USAGE: i32 = 2;
pub(crate) const BUSY: i32 = 3;

pub(crate) const VERSION: &str = env!("CARGO_PKG_VERSION");

const HELP: &str = "\
Usage:
  immage [FILE | FOLDER]                 open Immage
  immage process PHOTO|FOLDER... --out FOLDER|FILE [options]
                                         export photos, with a preset or look
  immage presets list [--export]         show the editing (or export) presets
  immage backup create FILE.zip          save settings, presets and data
  immage backup inspect FILE.zip         show what a backup holds
  immage backup restore FILE.zip --yes   replace them with a backup's
  immage mcp [--allow-save]              serve an AI assistant that edits photos
                                         (the Model Context Protocol, on stdin
                                         and stdout)

process options:
  --preset NAME     an editing preset: its name, Group/Name or id
  --export-preset NAME
                    an export preset: its name or id. The options below
                    replace its settings; --out replaces its folder
  --look NAME       a look: its name, Group/Name or a .dtstyle file
  --xmp FILE        this sidecar's edit in place of each photo's own
  --no-defaults     leave out the new-photo settings for unedited photos
  --save-edits      save the edit beside the photos (quit Immage first)
  --format F        jpeg (default), tiff, png, webp, jxl, avif, heif, exr, dng
  --quality N       1 to 100, default 90
  --bpp N           bits per channel, as the export dialog offers
  --color-space S   srgb (default), adobergb, displayp3, prophoto; HDR in AVIF,
                    HEIF, JPEG XL or PNG: pq_rec2020, hlg_rec2020, pq_p3, hlg_p3
  --pq-peak NITS    brightest highlight of a PQ color space, 203 to 10000 (1000)
  --long-edge N     the long edge in pixels
  --conflict M      unique (default), overwrite or skip an existing file
  --recursive       include subfolders
  Photos and their edits are left as they are unless --save-edits is given.

mcp options:
  --allow-save      let the assistant save its edit to the open photo's XMP
                    file (quit Immage first). Without it nothing is written
                    beside a photo.

backup options:
  --only PART,...   only these parts
  --overwrite       create: replace FILE.zip if it exists
                    restore: as --yes, but keep no copy of the replaced data
  --yes             restore: replace the current data; without it, only show
                    what would be replaced

  --json            print the result as JSON (process: a line a photo)
  -h, --help        show this help
  --version         show the version

Parts:
  settings, presets, export_presets, looks, plugins, darktable, cull_learning

Quit Immage before a restore. A backup never holds API keys.

Exit codes: 0 done, 1 failed (process: a photo failed), 2 wrong arguments
or --yes missing, 3 Immage is open or its data is in use.
";

#[derive(Debug)]
pub(crate) struct Failure {
    pub code: i32,
    pub text: String,
}

pub(crate) fn failed(text: impl Into<String>) -> Failure {
    Failure { code: FAILED, text: text.into() }
}

pub(crate) fn usage(text: impl Into<String>) -> Failure {
    Failure { code: USAGE, text: format!("{}\nRun immage --help for the commands.", text.into()) }
}

// what a command prints: `text` for a person, `json` for a script
#[derive(Debug)]
pub(crate) struct Output {
    pub code: i32,
    pub text: String,
    pub json: Value,
}

/// Whether the arguments are for the command line, not a photo or folder to
/// open. A folder of the same name opens as `./backup`. immage-cli.exe sets
/// IMMAGE_CLI, as everything typed there is.
pub fn wanted(args: &[OsString]) -> bool {
    std::env::var_os("IMMAGE_CLI").is_some()
        || args.first().and_then(|a| a.to_str()).is_some_and(|a| {
            matches!(a, "backup" | "process" | "presets" | "mcp" | "--help" | "-h" | "--version"
                // an option ahead of the command is an error to report, not a window to open
                | "--json" | "--yes" | "--overwrite" | "--only") || a.starts_with("--only=")
        })
}

/// Finds the engine and looks, given the data folder; only `process` needs them.
pub type FindPlaces<'a> = &'a dyn Fn(&Path) -> Result<crate::Places, String>;

pub fn run(args: &[OsString], runtime: Option<PathBuf>, places: FindPlaces) -> i32 {
    let json = args.iter().any(|a| a == "--json");
    // the AppImage's AppRun moves to its own folder; relative paths are the caller's
    if let Some(cwd) = std::env::var_os("IMMAGE_CWD") {
        if let Err(e) = std::env::set_current_dir(&cwd) {
            eprintln!("immage: cannot use {}: {e}", Path::new(&cwd).display());
            return FAILED;
        }
    }
    let result = runtime.ok_or_else(|| failed("cannot find the app data folder")).and_then(|r| command(args, &r, places));
    // a closed pipe (`| head`) is not worth a panic
    let mut out = std::io::stdout();
    match result {
        Ok(o) => {
            let _ = if json { writeln!(out, "{}", o.json) } else { write!(out, "{}", o.text) };
            let _ = out.flush();
            o.code
        }
        Err(f) => {
            let _ = writeln!(std::io::stderr(), "immage: {}", f.text);
            if json {
                let _ = writeln!(out, "{}", json!({ "ok": false, "error": f.text }));
            }
            f.code
        }
    }
}

#[derive(Debug, Default, PartialEq)]
struct Options {
    file: PathBuf,
    only: Option<Vec<String>>,
    yes: bool,
    overwrite: bool,
}

fn command(args: &[OsString], runtime: &Path, places: FindPlaces) -> Result<Output, Failure> {
    let said = |name: &str| args.iter().any(|a| a == name);
    if args.is_empty() || said("--help") || said("-h") {
        return Ok(Output { code: 0, text: HELP.into(), json: json!({ "ok": true, "help": HELP }) });
    }
    let text = |i: usize| args.get(i).map(|a| a.to_string_lossy().into_owned()).unwrap_or_default();
    if text(0) == "--version" {
        return Ok(Output { code: 0, text: format!("Immage {VERSION}\n"), json: json!({ "ok": true, "version": VERSION }) });
    }
    if text(0) == "process" {
        return cli_process::run(&args[1..], runtime, places);
    }
    // not in --help or the docs until the server is complete
    if text(0) == "mcp" {
        return mcp::run(&args[1..], runtime, places);
    }
    if text(0) == "presets" {
        return presets(&args[1..], runtime);
    }
    if text(0) != "backup" {
        return Err(usage(format!("unknown command \"{}\"", text(0))));
    }
    let run = match text(1).as_str() {
        "create" => create,
        "inspect" => inspect,
        "restore" => restore,
        "" => return Err(usage("backup needs create, inspect or restore")),
        other => return Err(usage(format!("unknown backup command \"{other}\""))),
    };
    run(runtime, &options(&text(1), &args[2..])?)
}

fn options(verb: &str, args: &[OsString]) -> Result<Options, Failure> {
    let mut o = Options::default();
    let mut file = None;
    let mut rest = args.iter();
    let mut plain = false;
    while let Some(arg) = rest.next() {
        let text = arg.to_string_lossy();
        match text.as_ref() {
            _ if plain || !text.starts_with('-') => {
                if file.replace(PathBuf::from(arg)).is_some() {
                    return Err(usage(format!("backup {verb} takes one file")));
                }
            }
            "--" => plain = true,
            "--json" => {}
            "--yes" if verb == "restore" => o.yes = true,
            "--overwrite" if verb != "inspect" => o.overwrite = true,
            t if verb != "inspect" && (t == "--only" || t.starts_with("--only=")) => {
                let list = match t.strip_prefix("--only=") {
                    Some(list) => list.to_string(),
                    None => rest.next().map(|v| v.to_string_lossy().into_owned()).unwrap_or_default(),
                };
                let only = o.only.get_or_insert_default();
                for id in list.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                    backup::known(id).map_err(usage)?;
                    if !only.iter().any(|x| x == id) {
                        only.push(id.to_string());
                    }
                }
                if only.is_empty() {
                    return Err(usage("--only needs one or more parts"));
                }
            }
            t => return Err(usage(format!("backup {verb} has no option {t}"))),
        }
    }
    o.file = file.filter(|f| !f.as_os_str().is_empty()).ok_or_else(|| usage(format!("backup {verb} needs a file")))?;
    Ok(o)
}

pub(crate) fn locked(e: LockError, busy: &str) -> Failure {
    match e {
        LockError::Busy => Failure { code: BUSY, text: busy.into() },
        LockError::Unavailable(e) => failed(format!("cannot lock Immage's data: {e}")),
    }
}

fn create(runtime: &Path, o: &Options) -> Result<Output, Failure> {
    if !runtime.is_dir() {
        return Err(failed(format!("there is no Immage data in {}", runtime.display())));
    }
    if !o.overwrite && std::fs::symlink_metadata(&o.file).is_ok() {
        return Err(failed(format!("{} already exists; use --overwrite to replace it", o.file.display())));
    }
    if let Some(dir) = o.file.parent().filter(|d| !d.as_os_str().is_empty() && !d.is_dir()) {
        return Err(failed(format!("there is no folder {}; create it first", dir.display())));
    }
    // waits, as `process` has the lock alone for a moment. with no locks on this
    // file system no restore is running either: it needs one
    let _lock = instance_lock::for_app(runtime)
        .map_err(|()| locked(LockError::Busy, "a restore is running; try again when it has finished"))?;
    let settings = Settings::read_only(runtime).map_err(failed)?;
    let available: Vec<String> = backup::components(runtime, &settings).into_iter().filter(|c| c.available).map(|c| c.id).collect();
    let ids = match &o.only {
        Some(only) => {
            if let Some(id) = only.iter().find(|id| !available.contains(id)) {
                return Err(failed(format!("there is no \"{id}\" here to back up")));
            }
            only.clone()
        }
        None => available,
    };
    let created = chrono::Local::now().to_rfc3339();
    backup::create(runtime, &settings, &ids, &o.file, VERSION, &created,
                   &|to| backup::copy_data_db(runtime, to), &cull_learn_log::backup).map_err(failed)?;
    // what is in the file, not what was asked for
    let held = backup::inspect(&o.file, VERSION).map_err(failed)?;
    let names: Vec<&str> = held.components.iter().map(|c| c.id.as_str()).collect();
    Ok(Output {
        code: 0,
        text: format!("Saved {} ({})\n", o.file.display(), names.join(", ")),
        json: json!({ "ok": true, "path": o.file.to_string_lossy(), "components": names }),
    })
}

fn describe(s: &backup::Summary) -> String {
    let mut text = format!("Immage {}, {}\n", s.version, s.created);
    for c in &s.components {
        text += &format!("  {:<15} {} ({} file{}, {} bytes)\n", c.id, c.label, c.files, if c.files == 1 { "" } else { "s" }, c.bytes);
    }
    if s.newer {
        text += "This backup was made by a newer Immage. Some of it may not work here.\n";
    }
    text
}

fn inspect(_runtime: &Path, o: &Options) -> Result<Output, Failure> {
    let s = backup::inspect(&o.file, VERSION).map_err(failed)?;
    let mut json = serde_json::to_value(&s).map_err(|e| failed(e.to_string()))?;
    json["ok"] = json!(true);
    Ok(Output { code: 0, text: describe(&s), json })
}

fn restore(runtime: &Path, o: &Options) -> Result<Output, Failure> {
    let s = backup::inspect(&o.file, VERSION).map_err(failed)?;
    let held: Vec<String> = s.components.iter().map(|c| c.id.clone()).collect();
    let ids = o.only.clone().unwrap_or_else(|| held.clone());
    if let Some(id) = ids.iter().find(|id| !held.contains(id)) {
        return Err(failed(format!("the backup holds no \"{id}\"")));
    }
    if ids.is_empty() {
        return Err(failed("the backup is empty"));
    }
    // --overwrite says it too
    if !o.yes && !o.overwrite {
        return Ok(Output {
            code: USAGE,
            text: format!("{}Would replace: {}\nNothing was changed. Add --yes to restore, or --overwrite to restore without keeping a copy of the current data.\n", describe(&s), ids.join(", ")),
            json: json!({ "ok": false, "error": "add --yes to restore", "wouldReplace": ids }),
        });
    }
    let _lock = instance_lock::exclusive(runtime).map_err(|e| locked(e, "Immage is open or its data is in use. Quit Immage and try again."))?;
    backup::sweep(runtime);
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    // damaged settings do not stop a restore, but the pre-restore copy is made
    // from what could be read of them, so the file itself is kept too
    let mut aside = None;
    if ids.iter().any(|id| id == "settings") && Settings::read_only(runtime).is_err() {
        let (from, to) = (runtime.join("settings.json"), runtime.join(format!("settings.json.corrupt-{stamp}")));
        std::fs::rename(&from, &to).map_err(|e| failed(format!("cannot set the damaged {} aside: {e}", from.display())))?;
        aside = Some(to);
    }
    let settings = Settings::load(runtime);
    // for whoever interrupts it
    let kept = if o.overwrite { "Until this is done, what is replaced is kept" } else { "What is replaced is kept" };
    eprintln!("Restoring. {kept} in {}", runtime.join("backups").join(format!("pre-restore-{stamp}")).display());
    // the lock already means that no engine runs
    let replace = if o.overwrite { backup::restore_over } else { backup::restore };
    let done = replace(runtime, &settings, &o.file, &ids, &stamp, &|run| run()).map_err(failed)?;
    let saved_to = Some(done.saved_to).filter(|p| !p.is_empty());
    let before = saved_to.as_ref().map(|p| format!("What was there before is in {p}\n")).unwrap_or_default();
    let damaged = aside.as_ref().map(|p| format!("The settings here were damaged; that file is now {}\n", p.display())).unwrap_or_default();
    let newer = if s.newer { "This backup was made by a newer Immage. Some of it may not work here.\n" } else { "" };
    Ok(Output {
        code: 0,
        text: format!("Restored {}\n{before}{damaged}{newer}", done.components.join(", ")),
        json: json!({ "ok": true, "components": done.components, "savedTo": saved_to,
                      "damagedSettings": aside.map(|p| p.to_string_lossy().into_owned()) }),
    })
}

// `presets list`: Editing Presets' presets, built-in and the user's, by the
// names and ids `process --preset` takes; with --export, the export dialog's
// presets, for --export-preset
fn presets(args: &[OsString], runtime: &Path) -> Result<Output, Failure> {
    let mut words: Vec<String> = args.iter().map(|a| a.to_string_lossy().into_owned()).filter(|a| a != "--json").collect();
    let export = words.iter().any(|w| w == "--export");
    words.retain(|w| w != "--export");
    if words != ["list"] {
        return Err(usage("presets takes one command: presets list [--export]"));
    }
    let script = crate::cli_js::Script::new(runtime).map_err(failed)?;
    let list = script.call(if export { "exportPresets" } else { "presets" }, &Value::Null).map_err(failed)?;
    let rows = list.as_array().cloned().unwrap_or_default();
    let mut text = String::new();
    for p in &rows {
        let s = |k: &str| p[k].as_str().unwrap_or_default().to_string();
        let name = if export { s("name") } else { format!("{}/{}", s("group"), s("name")) };
        text.push_str(&format!("{name}\t{}\n", s("id")));
    }
    Ok(Output { code: 0, text, json: json!({ "ok": true, "presets": rows }) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<OsString> {
        a.iter().map(OsString::from).collect()
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("immage-cli-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn runtime(root: &Path, tag: &str) -> PathBuf {
        let r = root.join(tag);
        std::fs::create_dir_all(r.join("config")).unwrap();
        std::fs::write(r.join("settings.json"), format!("{{\"immage.theme\":\"{tag}\"}}")).unwrap();
        std::fs::write(r.join("presets.json"), format!("[\"{tag}\"]")).unwrap();
        let db = rusqlite::Connection::open(r.join("config/data.db")).unwrap();
        db.execute_batch(&format!("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('{tag}');")).unwrap();
        r
    }

    fn tag_in(r: &Path) -> String {
        rusqlite::Connection::open(r.join("config/data.db")).unwrap().query_row("SELECT v FROM t", [], |x| x.get(0)).unwrap()
    }

    fn call(r: &Path, a: &[&str]) -> Result<Output, Failure> {
        command(&args(a), r, &|_| Err("no engine in this test".into()))
    }

    #[test]
    fn only_commands_are_taken_from_the_app() {
        for a in [&["backup"][..], &["process"], &["presets"], &["mcp"], &["--help"], &["-h"], &["--version"], &["--json", "backup"], &["--only=settings"]] {
            assert!(wanted(&args(a)), "{a:?}");
        }
        for a in [&[][..], &["/photos/a.orf"], &["./backup"], &["-psn_0_1"], &["a.orf", "backup"]] {
            assert!(!wanted(&args(a)), "{a:?}");
        }
    }

    #[test]
    fn presets_command_rejects_bad_arguments() {
        let d = dir("presets-usage");
        for a in [&["presets"][..], &["presets", "bogus"], &["presets", "list", "extra"], &["presets", "--export"]] {
            let err = call(&d, a).unwrap_err();
            assert_eq!(err.code, USAGE, "{a:?}");
            assert!(err.text.contains("presets list"), "{a:?}: {}", err.text);
        }
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn wrong_arguments_are_usage_errors() {
        let d = dir("usage");
        for a in [&["backup"][..], &["backup", "x"], &["backup", "create"], &["backup", "create", "a", "b"],
                  &["backup", "create", "a", "--yes"], &["backup", "inspect", "a", "--only", "looks"],
                  &["backup", "inspect", "a", "--overwrite"], &["backup", "create", "a", "--only"],
                  &["backup", "create", "a", "--only", "bogus"], &["proces"]] {
            assert_eq!(call(&d, a).unwrap_err().code, USAGE, "{a:?}");
        }
        let o = options("create", &args(&["--only=looks,settings", "--only", "looks", "--", "--odd.zip"])).unwrap();
        assert_eq!(o.only.unwrap(), ["looks", "settings"]);
        assert_eq!(o.file, PathBuf::from("--odd.zip"));
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn backs_up_beside_the_app_and_restores_without_it() {
        let d = dir("round é");
        let (one, two) = (runtime(&d, "one"), runtime(&d, "two"));
        let zip = d.join("my backup.zip");
        let zip = zip.to_str().unwrap();
        let app = instance_lock::for_app(&one).unwrap();
        let made = call(&one, &["backup", "create", zip]).unwrap();
        assert_eq!(made.json["components"], json!(["settings", "presets", "darktable"]));
        assert_eq!(call(&one, &["backup", "create", zip]).unwrap_err().code, FAILED);
        assert!(call(&one, &["backup", "create", zip, "--overwrite"]).is_ok());
        assert_eq!(call(&one, &["backup", "restore", zip, "--yes"]).unwrap_err().code, BUSY);
        drop(app);

        let dry = call(&two, &["backup", "restore", zip]).unwrap();
        assert_eq!((dry.code, tag_in(&two).as_str()), (USAGE, "two"));
        let done = call(&two, &["backup", "restore", zip, "--yes", "--only", "darktable"]).unwrap();
        assert_eq!((done.code, tag_in(&two).as_str()), (0, "one"));
        assert!(std::fs::read_to_string(two.join("settings.json")).unwrap().contains("two"));
        assert!(Path::new(done.json["savedTo"].as_str().unwrap()).join("darktable/data.db").is_file());
        call(&two, &["backup", "restore", zip, "--yes"]).unwrap();
        assert!(std::fs::read_to_string(two.join("settings.json")).unwrap().contains("one"));

        // --overwrite needs no --yes and keeps no copy
        let copies = || std::fs::read_dir(two.join("backups")).unwrap().count();
        let before = copies();
        std::fs::write(two.join("presets.json"), "[\"mine\"]").unwrap();
        let over = call(&two, &["backup", "restore", zip, "--overwrite"]).unwrap();
        assert_eq!((over.code, &over.json["savedTo"], copies()), (0, &Value::Null, before));
        assert!(!over.text.contains("before is in"));
        assert_eq!(std::fs::read_to_string(two.join("presets.json")).unwrap(), "[\"one\"]");

        // onto a computer where Immage has never run
        let fresh = d.join("fresh");
        call(&fresh, &["backup", "restore", zip, "--yes"]).unwrap();
        assert_eq!(tag_in(&fresh), "one");
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn says_what_is_missing_or_damaged() {
        let d = dir("missing");
        let r = runtime(&d, "one");
        let zip = d.join("b.zip");
        let zip = zip.to_str().unwrap();
        assert!(call(&r, &["backup", "create", zip, "--only", "looks"]).unwrap_err().text.contains("looks"));
        call(&r, &["backup", "create", zip, "--only", "presets"]).unwrap();
        assert!(call(&r, &["backup", "restore", zip, "--only", "darktable", "--yes"]).unwrap_err().text.contains("darktable"));
        std::fs::write(r.join("settings.json"), "{damaged").unwrap();
        assert!(call(&r, &["backup", "create", zip, "--overwrite"]).unwrap_err().text.contains("damaged"));
        assert_eq!(std::fs::read_to_string(r.join("settings.json")).unwrap(), "{damaged");
        assert!(call(&r, &["backup", "create", d.join("no/b.zip").to_str().unwrap()]).unwrap_err().text.contains("create it first"));

        // damaged settings are kept, and leftovers of killed runs are not
        let full = runtime(&d, "two");
        std::fs::create_dir_all(r.join("backups/staging-1/settings")).unwrap();
        std::fs::create_dir_all(r.join("backups/snapshot-1")).unwrap();
        let other = d.join("two.zip");
        call(&full, &["backup", "create", other.to_str().unwrap()]).unwrap();
        for damage in [&b"{damaged"[..], &[0xff, 0xfe]] {
            std::fs::write(r.join("settings.json"), damage).unwrap();
            let done = call(&r, &["backup", "restore", other.to_str().unwrap(), "--yes"]).unwrap();
            let kept = PathBuf::from(done.json["damagedSettings"].as_str().unwrap());
            assert_eq!(std::fs::read(&kept).unwrap(), damage);
            std::fs::remove_file(kept).unwrap();
            assert!(std::fs::read_to_string(r.join("settings.json")).unwrap().contains("two"));
        }
        assert!(!r.join("backups/staging-1").exists() && !r.join("backups/snapshot-1").exists());
        assert!(call(&d.join("none"), &["backup", "create", zip]).unwrap_err().text.contains("no Immage data"));
        assert!(!d.join("none").exists());
        std::fs::remove_dir_all(d).unwrap();
    }
}
