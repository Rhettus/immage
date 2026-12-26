// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

// Whether the capture at `path` is complete, judged by its extension. Only
// ORF has a check so far; any other type is never reported ready.
pub(crate) fn ready(path: &Path) -> io::Result<bool> {
    let ext = path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase());
    ready_as(path, ext.as_deref().unwrap_or(""))
}

fn ready_as(path: &Path, ext: &str) -> io::Result<bool> {
    if ext != "orf" {
        return Ok(false);
    }
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    match raw_strip_end(&mut file) {
        Ok(end) => Ok(end.is_some_and(|end| end <= size)),
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(e) => Err(e),
    }
}

// What a kept capture's name starts with, also while it is being written
const KEPT: &str = "Recovered-";

// The temporary file a capture is received into, beside where it will go.
pub(crate) fn staging(folder: &Path, suffix: &str) -> io::Result<NamedTempFile> {
    tempfile::Builder::new().prefix(KEPT).suffix(suffix).tempfile_in(folder)
}

// The camera may hold no other copy of what it has sent, so a capture that
// cannot be saved as asked is never deleted: it stays in the folder under a
// name of its own. Only an empty file, with nothing received, goes.
pub(crate) fn keep(staged: NamedTempFile, ext: &str) {
    if staged.as_file().metadata().is_ok_and(|m| m.len() == 0) {
        return;
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let path = staged.path().with_file_name(format!("{KEPT}{}.{ext}", &id[..8]));
    if let Err((_, mut staged)) = place(staged, &path) {
        staged.disable_cleanup(true);
    }
}

// Moves the staged file to `path`, never over another file. An error hands the
// staged file back.
pub(crate) fn place(staged: NamedTempFile, path: &Path) -> Result<(), (io::Error, NamedTempFile)> {
    match staged.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => Err((e.error, e.file)),
        // some volumes (exFAT and FAT on macOS) cannot rename that way
        Err(e) => claim_and_rename(e.file, path),
    }
}

// The name is taken with an empty file of our own, which the rename replaces.
fn claim_and_rename(mut staged: NamedTempFile, path: &Path) -> Result<(), (io::Error, NamedTempFile)> {
    if let Err(e) = File::create_new(path) {
        return Err((e, staged));
    }
    match std::fs::rename(staged.path(), path) {
        Ok(()) => {
            staged.disable_cleanup(true);
            Ok(())
        }
        Err(e) => {
            let _ = std::fs::remove_file(path);
            Err((e, staged))
        }
    }
}

// The watcher only sees the final name, with the camera's extension `ext`. An existing capture always wins
// a name collision, including one created between transfer and publication.
// Called once the camera has sent the whole file: on an error it is kept().
pub(crate) fn publish<T>(
    mut staged: NamedTempFile,
    ext: &str,
    expected_size: u64,
    destinations: impl IntoIterator<Item = (PathBuf, T)>,
) -> io::Result<T> {
    use std::io::Write;

    let checked = staged.flush().and_then(|()| {
        let size = staged.as_file().metadata()?.len();
        if size != expected_size || !ready_as(staged.path(), &ext.to_ascii_lowercase())? {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "incomplete capture"));
        }
        staged.as_file().sync_all()
    });
    if let Err(error) = checked {
        keep(staged, ext);
        return Err(error);
    }
    for (path, result) in destinations {
        match place(staged, &path) {
            Ok(()) => return Ok(result),
            Err((error, file)) if error.kind() == io::ErrorKind::AlreadyExists => {
                staged = file;
            }
            Err((error, file)) => {
                keep(file, ext);
                return Err(error);
            }
        }
    }
    keep(staged, ext);
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "no available capture filename"))
}

// The OM-1 Mark II captures tested with OM Capture store the RAW in a
// single strip in IFD0. Read that strip's extent rather than relying on a
// quiet interval, which a stalled transfer can also produce.
fn raw_strip_end(file: &mut (impl Read + Seek)) -> io::Result<Option<u64>> {
    let mut header = [0; 8];
    file.read_exact(&mut header)?;
    if &header[..4] != b"IIRO" {
        return Ok(None);
    }
    let ifd = u32::from_le_bytes(header[4..].try_into().unwrap());
    if ifd < 8 {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(u64::from(ifd)))?;
    let mut count = [0; 2];
    file.read_exact(&mut count)?;
    let count = u16::from_le_bytes(count);
    let directory_end = u64::from(ifd) + 2 + 12 * u64::from(count) + 4;
    let mut offset = None;
    let mut length = None;
    for _ in 0..count {
        let mut entry = [0; 12];
        file.read_exact(&mut entry)?;
        let tag = u16::from_le_bytes(entry[..2].try_into().unwrap());
        let field = match tag {
            273 => &mut offset,
            279 => &mut length,
            _ => continue,
        };
        // An inline TIFF LONG with one value, as used in the tested captures.
        if field.is_some() || entry[2..8] != [4, 0, 1, 0, 0, 0] {
            return Ok(None);
        }
        *field = Some(u64::from(u32::from_le_bytes(
            entry[8..].try_into().unwrap(),
        )));
    }
    Ok(offset.zip(length).and_then(|(offset, length)| {
        (offset >= directory_end && length > 0).then_some(offset + length)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example_orf() -> Vec<u8> {
        let mut bytes = b"IIRO\x08\0\0\0\x02\0".to_vec();
        bytes.extend_from_slice(&[17, 1, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0]);
        bytes.extend_from_slice(&[23, 1, 4, 0, 1, 0, 0, 0, 10, 0, 0, 0]);
        bytes.resize(48, 0);
        bytes
    }

    fn files(dir: &Path) -> Vec<Vec<u8>> {
        dir.read_dir().unwrap().map(|f| std::fs::read(f.unwrap().path()).unwrap()).collect()
    }

    // the camera may hold no other copy of a capture that was transferred
    #[test]
    fn a_capture_that_cannot_be_published_is_kept() {
        use std::io::Write;

        let mut unknown = example_orf();
        unknown[0] = b'M';
        let taken = |dir: &Path| dir.join("Capture-0001.ORF");
        type Case = (Vec<u8>, fn(&Path) -> Vec<PathBuf>);
        let cases: [(&str, Case); 3] = [
            ("unrecognized layout", (unknown, |dir| vec![dir.join("Capture-0001.ORF")])),
            ("unwritable destination", (example_orf(), |dir| vec![dir.join("gone/Capture-0001.ORF")])),
            ("no name left", (example_orf(), |dir| vec![dir.join("Capture-0001.ORF")])),
        ];
        for (case, (bytes, destinations)) in cases {
            let dir = tempfile::tempdir().unwrap();
            if case == "no name left" {
                std::fs::write(taken(dir.path()), b"other").unwrap();
            }
            let mut staged = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
            staged.write_all(&bytes).unwrap();
            let paths = destinations(dir.path()).into_iter().map(|path| (path, ()));
            assert!(publish(staged, "ORF", 48, paths).is_err(), "{case}");
            assert!(files(dir.path()).contains(&bytes), "{case}");
        }
    }

    #[test]
    fn the_rename_fallback_never_replaces_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let (taken, free) = (dir.path().join("a.ORF"), dir.path().join("b.ORF"));
        std::fs::write(&taken, b"other").unwrap();
        let staged = staging(dir.path(), ".part").unwrap();
        std::fs::write(staged.path(), b"raw").unwrap();
        let (error, staged) = claim_and_rename(staged, &taken).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&taken).unwrap(), b"other");
        claim_and_rename(staged, &free).unwrap();
        assert_eq!(std::fs::read(&free).unwrap(), b"raw");
        assert_eq!(dir.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn a_kept_capture_has_a_name_that_can_be_opened() {
        let dir = tempfile::tempdir().unwrap();
        let staged = staging(dir.path(), ".orf.part").unwrap();
        std::fs::write(staged.path(), b"raw").unwrap();
        keep(staged, "ORF");
        keep(staging(dir.path(), ".orf.part").unwrap(), "ORF");
        let names: Vec<String> = dir.path().read_dir().unwrap()
            .map(|f| f.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(names.len(), 1, "{names:?}");
        assert!(names[0].starts_with("Recovered-") && names[0].ends_with(".ORF"), "{names:?}");
    }

    #[test]
    fn publishes_only_complete_transfers() {
        use std::io::Write;

        let directory = tempfile::tempdir().unwrap();
        let bytes = example_orf();
        let mut staged = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
        staged.write_all(&bytes[..47]).unwrap();
        let path = directory.path().join("Capture-0001.ORF");
        assert!(publish(staged, "ORF", 48, [(path.clone(), ())]).is_err());
        assert!(!path.exists());
        assert_eq!(files(directory.path()), [bytes[..47].to_vec()]);
        std::fs::remove_dir_all(directory.path()).unwrap();
        std::fs::create_dir(directory.path()).unwrap();

        let mut staged = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
        staged.write_all(&bytes).unwrap();
        std::fs::write(&path, b"existing capture").unwrap();
        let next = directory.path().join("Capture-0002.ORF");
        let sequence = publish(staged, "ORF", 48, [(path.clone(), 1), (next.clone(), 2)]).unwrap();
        assert_eq!(sequence, 2);
        assert_eq!(std::fs::read(&path).unwrap(), b"existing capture");
        assert_eq!(path.extension().unwrap(), "ORF");
        assert_eq!(std::fs::read(next).unwrap(), bytes);
        assert_eq!(directory.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn waits_for_the_last_raw_byte() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("capture.ORF");
        let mut bytes = example_orf();
        std::fs::write(&path, &bytes[..20]).unwrap();
        assert!(!ready(&path).unwrap());
        bytes.resize(47, 0);
        std::fs::write(&path, &bytes).unwrap();
        assert!(!ready(&path).unwrap());
        bytes.push(0);
        std::fs::write(&path, &bytes).unwrap();
        assert!(ready(&path).unwrap());
        bytes[14] = 2;
        std::fs::write(&path, &bytes).unwrap();
        assert!(!ready(&path).unwrap());
    }
}
