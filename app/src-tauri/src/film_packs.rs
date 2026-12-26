// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Film packs for Film Simulation that the user adds: a zip as the
//! Spektrafilm Pack Creator site makes it, or the folder it unpacks to, put
//! beside the packs darktable downloads. The engine names that folder
//! (`spektra_packs`), and darktable's loader reads the pack.
//!
//! The pack is checked and written under a name darktable passes over, then
//! renamed into place, so a refused or interrupted one leaves nothing in use.
//! A pack added here carries MARK, and only such a pack is ever removed.
//! Errors the user can act on are the codes of `filmPacksModel.ts`.

use crate::{typed_edit::FilmPacks, AppState};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::State;

// engine/film.c, _SF_ADDED_MARK
const MARK: &str = "immage-pack.json";
// spektra_sim.h, SF_PACK_FORMAT_MIN and _MAX
const FORMATS: std::ops::RangeInclusive<i64> = 2..=3;
// darktable's own limits for a download (spektra_fetch.c)
const MAX_FILES: usize = 512;
const MAX_FILE: u64 = 64 << 20;
const MAX_TOTAL: u64 = 256 << 20;

const NOT_PACK: &str = "notPack";
const TOO_NEW: &str = "tooNew";
const TOO_OLD: &str = "tooOld";
const NO_FILMS: &str = "noFilms";
const TOO_LARGE: &str = "tooLarge";
const NOT_ADDED: &str = "notAdded";

fn not_pack<E>(_: E) -> String { NOT_PACK.into() }

fn io(path: &Path, e: std::io::Error) -> String { format!("{}: {e}", path.display()) }

pub fn is_id(s: &str) -> bool {
    s.len() == 8 && s != "00000000" && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn plain(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && name.len() <= 200
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'+'))
}

// what a pack is made of; anything else in the archive is left behind.
// `name` is relative to the pack's own folder
fn wanted(name: &str) -> bool {
    match name.split_once('/') {
        None => name == "pack.json" || (name.ends_with(".f32") && plain(name)),
        Some(("profiles", file)) => file.ends_with(".json") && plain(file),
        Some(("licenses", file)) => (file.ends_with(".txt") || file.ends_with(".md")) && plain(file),
        _ => false,
    }
}

type Files = BTreeMap<String, Vec<u8>>;

fn take(files: &mut Files, total: &mut u64, name: String, from: impl Read) -> Result<(), String> {
    if files.len() >= MAX_FILES { return Err(TOO_LARGE.into()) }
    let mut data = Vec::new();
    // counted as it unpacks: the size an archive declares can be false
    from.take(MAX_FILE.min(MAX_TOTAL - *total) + 1).read_to_end(&mut data).map_err(not_pack)?;
    *total += data.len() as u64;
    if data.len() as u64 > MAX_FILE || *total > MAX_TOTAL { return Err(TOO_LARGE.into()) }
    if files.insert(name, data).is_some() { return Err(NOT_PACK.into()) }
    Ok(())
}

fn read_zip(path: &Path) -> Result<Files, String> {
    let file = std::fs::File::open(path).map_err(|e| io(path, e))?;
    let mut zip = zip::ZipArchive::new(file).map_err(not_pack)?;
    if zip.len() > 4 * MAX_FILES { return Err(TOO_LARGE.into()) }
    let mut names = Vec::new();
    for i in 0..zip.len() {
        let f = zip.by_index_raw(i).map_err(not_pack)?;
        names.push(f.name().map_err(not_pack)?.to_string());
    }
    // the pack is the one folder holding a pack.json, or the archive's top
    let mut tops = names.iter().filter_map(|n| match n.strip_suffix("pack.json")? {
        "" => Some(""),
        top => top.strip_suffix('/').filter(|t| plain(t)).map(|_| top),
    });
    let top = tops.next().ok_or(NOT_PACK)?.to_string();
    if tops.next().is_some() { return Err(NOT_PACK.into()) }
    let (mut files, mut total) = (Files::new(), 0);
    for (i, name) in names.iter().enumerate() {
        let Some(name) = name.strip_prefix(&top).filter(|n| wanted(n)) else { continue };
        take(&mut files, &mut total, name.to_string(), zip.by_index(i).map_err(not_pack)?)?;
    }
    Ok(files)
}

// a browser may unpack the download by itself: the folder's pack.json is
// then what the user picks
fn read_folder(folder: &Path) -> Result<Files, String> {
    let (mut files, mut total) = (Files::new(), 0);
    for sub in ["", "profiles/", "licenses/"] {
        let dir = if sub.is_empty() { folder.to_path_buf() } else { folder.join(&sub[..sub.len() - 1]) };
        let entries = match std::fs::read_dir(&dir) {
            Ok(d) => d,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && !sub.is_empty() => continue,
            Err(e) => return Err(io(&dir, e)),
        };
        for entry in entries {
            let entry = entry.map_err(|e| io(&dir, e))?;
            let name = format!("{sub}{}", entry.file_name().to_string_lossy());
            if !wanted(&name) || !entry.file_type().is_ok_and(|t| t.is_file()) { continue }
            let path = entry.path();
            take(&mut files, &mut total, name, std::fs::File::open(&path).map_err(|e| io(&path, e))?)?;
        }
    }
    Ok(files)
}

// the pack's identity, once everything darktable needs to load it is there
fn check(files: &Files) -> Result<String, String> {
    let meta: Value = serde_json::from_slice(files.get("pack.json").ok_or(NOT_PACK)?).map_err(not_pack)?;
    let format = meta["pack_format"].as_i64().ok_or(NOT_PACK)?;
    if format > *FORMATS.end() { return Err(TOO_NEW.into()) }
    if format < *FORMATS.start() { return Err(TOO_OLD.into()) }
    // without one it could only be named for its table, as darktable's own is
    let id = meta["pack_hash"].as_str().map(str::to_ascii_lowercase).filter(|h| is_id(h)).ok_or(NOT_PACK)?;
    let tables: Vec<&str> = if format < 3 { vec!["spectra_lut.f32"] } else {
        let list = meta["spectral_upsampling"].as_array().ok_or(NOT_PACK)?;
        if !list.iter().any(|t| t["default"] == true) { return Err(NOT_PACK.into()) }
        list.iter().map(|t| t["file"].as_str().ok_or(NOT_PACK)).collect::<Result<_, _>>()?
    };
    if tables.is_empty() || !tables.iter().all(|t| files.get(*t).is_some_and(|d| d.starts_with(b"SFS2"))) {
        return Err(NOT_PACK.into());
    }
    let mut films = 0;
    for (_, data) in files.iter().filter(|(n, _)| n.starts_with("profiles/")) {
        let profile: Value = serde_json::from_slice(data).map_err(not_pack)?;
        if profile["info"]["stock"].as_str().is_none_or(str::is_empty) || !profile["data"].is_object() {
            return Err(NOT_PACK.into());
        }
        films += usize::from(profile["info"]["stage"] != "printing");
    }
    if films == 0 { return Err(NO_FILMS.into()) }
    Ok(id)
}

// darktable takes the newest pack when nothing says which to use, and it
// shares this folder: dated as the oldest, an added pack never takes over
// from one of darktable's. only a preference, so a failure is no error
fn date_as_oldest(dir: &Path) {
    let mut open = std::fs::OpenOptions::new();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_WRITE_ATTRIBUTES, and FILE_FLAG_BACKUP_SEMANTICS to open a folder
        open.access_mode(0x100).custom_flags(0x0200_0000);
    }
    #[cfg(not(windows))]
    open.read(true);
    let old = SystemTime::UNIX_EPOCH + Duration::from_secs(24 * 60 * 60);
    if let Ok(f) = open.open(dir) { let _ = f.set_modified(old); }
}

pub fn install(source: &Path, packs: &Path) -> Result<String, String> {
    let folder = source.file_name().is_some_and(|n| n == "pack.json").then(|| source.parent()).flatten();
    let files = match folder { Some(f) => read_folder(f)?, None => read_zip(source)? };
    let id = check(&files)?;
    let place = packs.join(&id);
    // the name is the contents' identity. one that is not ours is left as it is
    if place.join("pack.json").is_file() && !place.join(MARK).is_file() { return Ok(id) }
    std::fs::create_dir_all(packs).map_err(|e| io(packs, e))?;
    let part = tempfile::Builder::new().prefix(".immage-incoming-").tempdir_in(packs).map_err(|e| io(packs, e))?;
    let dir = part.path().join(&id);
    std::fs::create_dir_all(dir.join("profiles")).map_err(|e| io(&dir, e))?;
    for (name, data) in &files {
        let to = dir.join(name);
        if let Some(parent) = to.parent() { std::fs::create_dir_all(parent).map_err(|e| io(parent, e))?; }
        std::fs::write(&to, data).map_err(|e| io(&to, e))?;
    }
    std::fs::write(dir.join(MARK), json!({ "added_by": "Immage" }).to_string()).map_err(|e| io(&dir, e))?;
    // an earlier copy of it goes out with the temporary folder
    let old = part.path().join("old");
    let had = std::fs::rename(&place, &old).is_ok();
    if let Err(e) = std::fs::rename(&dir, &place) {
        if had { let _ = std::fs::rename(&old, &place); }
        return Err(io(&place, e));
    }
    date_as_oldest(&place);
    Ok(id)
}

pub fn remove(id: &str, packs: &Path) -> Result<(), String> {
    let place = packs.join(id);
    if !is_id(id) || !place.join(MARK).is_file() { return Err(NOT_ADDED.into()) }
    // out of darktable's sight at once, whatever deleting it then meets
    let part = tempfile::Builder::new().prefix(".immage-removed-").tempdir_in(packs).map_err(|e| io(packs, e))?;
    std::fs::rename(&place, part.path().join(id)).map_err(|e| io(&place, e))
}

fn packs(state: &State<'_, AppState>, pick: Option<&str>) -> Result<FilmPacks, String> {
    let mut req = json!({ "cmd": "spektra_packs" });
    if let Some(id) = pick { req["use"] = json!(id); }
    let reply = state.request("spektra_packs", req)?;
    serde_json::from_value(reply).map_err(|e| format!("spektra_packs: unexpected reply: {e}"))
}

// the installed packs, once new edits use `pick` when given ("" is
// darktable's own choice). the page keeps it as immage.filmPack
#[tauri::command]
#[specta::specta]
pub(crate) async fn film_packs(state: State<'_, AppState>, pick: Option<String>) -> Result<FilmPacks, String> {
    packs(&state, pick.as_deref())
}

// installs the zip (or the unpacked pack.json) at `path` and gives its id
#[tauri::command]
#[specta::specta]
pub(crate) async fn film_pack_install(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let folder = PathBuf::from(packs(&state, None)?.folder);
    tauri::async_runtime::spawn_blocking(move || install(Path::new(&path), &folder)).await.map_err(|e| e.to_string())?
}

// removes a pack Immage added. one new edits use gives way to darktable's first
#[tauri::command]
#[specta::specta]
pub(crate) async fn film_pack_remove(state: State<'_, AppState>, id: String) -> Result<FilmPacks, String> {
    let now = packs(&state, None)?;
    if !now.packs.iter().any(|p| p.id == id && p.added) { return Err(NOT_ADDED.into()) }
    if now.chosen == id { packs(&state, Some(""))?; }
    let folder = PathBuf::from(now.folder);
    tauri::async_runtime::spawn_blocking(move || remove(&id, &folder)).await.map_err(|e| e.to_string())??;
    packs(&state, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const ID: &str = "89d780cd";

    fn pack(format: i64) -> Files {
        let table = json!([{ "identifier": "hanatos2025", "file": "spectra_lut.f32", "default": true }]);
        let film = |stage: &str| json!({ "info": { "stock": "x", "stage": stage }, "data": {} }).to_string().into_bytes();
        Files::from([
            ("pack.json".into(), json!({ "pack_format": format, "pack_hash": ID, "spectral_upsampling": table }).to_string().into_bytes()),
            ("spectra_lut.f32".into(), b"SFS2....".to_vec()),
            ("profiles/ilford_hp5_plus.json".into(), film("filming")),
            ("profiles/kodak_2383.json".into(), film("printing")),
        ])
    }

    fn zip(at: &Path, top: &str, files: &[(String, Vec<u8>)]) -> PathBuf {
        let path = at.join("pack.zip");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (n, d) in files {
            z.start_file(format!("{top}{n}"), zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(d).unwrap();
        }
        z.finish().unwrap();
        path
    }

    fn list(f: Files) -> Vec<(String, Vec<u8>)> { f.into_iter().collect() }

    fn left(dir: &Path) -> Vec<String> {
        std::fs::read_dir(dir).map(|d| d.map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
    }

    #[test]
    fn installs_a_zip_and_removes_it() {
        let t = tempfile::tempdir().unwrap();
        let packs = t.path().join("packs");
        for top in ["89d780cd/", ""] {
            let z = zip(t.path(), top, &list(pack(3)));
            // twice: the second replaces the first
            assert_eq!(install(&z, &packs).unwrap(), ID);
            assert_eq!(install(&z, &packs).unwrap(), ID);
            assert_eq!(left(&packs), [ID]);
            let dir = packs.join(ID);
            assert!(dir.join("profiles/ilford_hp5_plus.json").is_file() && dir.join(MARK).is_file());
            let age = std::fs::metadata(&dir).unwrap().modified().unwrap().elapsed().unwrap();
            assert!(age > Duration::from_secs(365 * 24 * 60 * 60), "dated as the oldest");
            remove(ID, &packs).unwrap();
            assert!(left(&packs).is_empty());
        }
    }

    #[test]
    fn installs_the_folder_a_browser_unpacked() {
        let t = tempfile::tempdir().unwrap();
        let from = t.path().join("Downloads").join(ID);
        std::fs::create_dir_all(from.join("profiles")).unwrap();
        for (n, d) in pack(3) { std::fs::write(from.join(n), d).unwrap(); }
        std::fs::write(from.join("notes.txt"), "mine").unwrap();
        let packs = t.path().join("packs");
        assert_eq!(install(&from.join("pack.json"), &packs).unwrap(), ID);
        assert!(!packs.join(ID).join("notes.txt").exists());
    }

    #[test]
    fn leaves_darktables_packs_alone() {
        let t = tempfile::tempdir().unwrap();
        let packs = t.path().join("packs");
        std::fs::create_dir_all(packs.join(ID)).unwrap();
        std::fs::write(packs.join(ID).join("pack.json"), "darktable's").unwrap();
        assert_eq!(install(&zip(t.path(), "", &list(pack(3))), &packs).unwrap(), ID);
        assert_eq!(std::fs::read(packs.join(ID).join("pack.json")).unwrap(), b"darktable's");
        assert_eq!(remove(ID, &packs).unwrap_err(), NOT_ADDED);
        for bad in ["..", "", "../89d780cd", "89D780CD"] { assert_eq!(remove(bad, &packs).unwrap_err(), NOT_ADDED); }
        assert_eq!(left(&packs), [ID]);
    }

    #[test]
    fn refuses_what_is_not_a_pack() {
        let t = tempfile::tempdir().unwrap();
        let packs = t.path().join("packs");
        let without = |name: &str| { let mut f = pack(3); f.remove(name).unwrap(); list(f) };
        let with = |name: &str, data: &str| { let mut f = pack(3); f.insert(name.into(), data.into()); list(f) };
        let meta = |v: Value| with("pack.json", &v.to_string());
        for (files, code) in [
            (without("pack.json"), NOT_PACK),
            (without("spectra_lut.f32"), NOT_PACK),
            (without("profiles/ilford_hp5_plus.json"), NO_FILMS),
            (with("spectra_lut.f32", "nothing"), NOT_PACK),
            (with("profiles/bad.json", "{"), NOT_PACK),
            (meta(json!({ "pack_format": 4, "pack_hash": ID })), TOO_NEW),
            (meta(json!({ "pack_format": 1, "pack_hash": ID })), TOO_OLD),
            (meta(json!({ "pack_format": 2 })), NOT_PACK),
            (meta(json!({ "pack_format": 2, "pack_hash": "../../x" })), NOT_PACK),
            (meta(json!({ "pack_format": 3, "pack_hash": ID,
                          "spectral_upsampling": [{ "file": "../secret", "default": true }] })), NOT_PACK),
        ] {
            assert_eq!(install(&zip(t.path(), "89d780cd/", &files), &packs).unwrap_err(), code);
        }
        let text = t.path().join("a.zip");
        std::fs::write(&text, "not a zip").unwrap();
        assert_eq!(install(&text, &packs).unwrap_err(), NOT_PACK);
        assert!(left(&packs).is_empty());
    }

    #[test]
    fn writes_nothing_outside_the_pack() {
        let t = tempfile::tempdir().unwrap();
        let packs = t.path().join("deep").join("packs");
        let mut files = list(pack(3));
        for n in ["../../escape.json", "profiles/../../escape.json", "profiles/.hidden.json", "run.sh", "sub/dir/x.json"] {
            files.push((n.into(), b"{}".to_vec()));
        }
        install(&zip(t.path(), "89d780cd/", &files), &packs).unwrap();
        assert_eq!(left(&packs), [ID]);
        assert!(!t.path().join("escape.json").exists() && !t.path().join("deep/escape.json").exists());
        let mut held = left(&packs.join(ID));
        held.sort();
        assert_eq!(held, [MARK, "pack.json", "profiles", "spectra_lut.f32"]);
        assert_eq!(left(&packs.join(ID)).len(), 4);
        assert_eq!(left(&packs.join(ID).join("profiles")).len(), 2);
    }

    #[test]
    fn enforces_file_count_total_size_and_duplicate_entry_limits() {
        // take() rejects when MAX_FILES is reached
        let mut files = Files::new();
        for i in 0..MAX_FILES {
            files.insert(format!("profiles/f{i}.json"), vec![]);
        }
        let mut total = 0u64;
        assert_eq!(take(&mut files, &mut total, "profiles/extra.json".into(), &b"{}"[..]).unwrap_err(), TOO_LARGE);

        // take() rejects when unpacking would exceed MAX_TOTAL
        let mut files = Files::new();
        let mut total = MAX_TOTAL - 4;
        assert_eq!(take(&mut files, &mut total, "pack.json".into(), &b"12345"[..]).unwrap_err(), TOO_LARGE);

        // take() rejects duplicate names
        let mut files = Files::new();
        let mut total = 0u64;
        take(&mut files, &mut total, "pack.json".into(), &b"{}"[..]).unwrap();
        assert_eq!(take(&mut files, &mut total, "pack.json".into(), &b"{}"[..]).unwrap_err(), NOT_PACK);

        // read_zip() rejects multiple pack.json roots
        let t = tempfile::tempdir().unwrap();
        let mut two_tops = list(pack(3));
        two_tops.push(("other/pack.json".into(), b"{}".to_vec()));
        let two_path = t.path().join("two.zip");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&two_path).unwrap());
            for (n, d) in &two_tops {
                let full = if n.starts_with("other/") { n.clone() } else { format!("89d780cd/{n}") };
                z.start_file(full, zip::write::SimpleFileOptions::default()).unwrap();
                z.write_all(d).unwrap();
            }
            z.finish().unwrap();
        }
        assert_eq!(read_zip(&two_path).unwrap_err(), NOT_PACK);

        // read_zip() rejects archives with more than 4 * MAX_FILES entries
        let many_path = t.path().join("many.zip");
        {
            let mut z = zip::ZipWriter::new(std::fs::File::create(&many_path).unwrap());
            let opt = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            for i in 0..=(4 * MAX_FILES) {
                z.start_file(format!("junk/{i}"), opt).unwrap();
            }
            z.finish().unwrap();
        }
        assert_eq!(read_zip(&many_path).unwrap_err(), TOO_LARGE);
    }

    #[test]
    fn installs_format_2_pack_and_keeps_licenses() {
        let t = tempfile::tempdir().unwrap();
        let packs = t.path().join("packs");
        let mut files = pack(2);
        files.insert("licenses/MIT.txt".into(), b"MIT".to_vec());
        files.insert("licenses/NOTICE.md".into(), b"notice".to_vec());
        let z = zip(t.path(), "", &list(files));
        assert_eq!(install(&z, &packs).unwrap(), ID);
        assert_eq!(std::fs::read(packs.join(ID).join("licenses/MIT.txt")).unwrap(), b"MIT");
        assert_eq!(std::fs::read(packs.join(ID).join("licenses/NOTICE.md")).unwrap(), b"notice");
    }
}
