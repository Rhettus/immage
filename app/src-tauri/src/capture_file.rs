// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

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

// The watcher only sees the final name, with the camera's extension `ext`. An existing capture always wins
// a name collision, including one created between transfer and publication.
pub(crate) fn publish<T>(
    mut staged: tempfile::NamedTempFile,
    ext: &str,
    expected_size: u64,
    destinations: impl IntoIterator<Item = (PathBuf, T)>,
) -> io::Result<T> {
    use std::io::Write;

    staged.flush()?;
    let metadata = staged.as_file().metadata()?;
    if metadata.len() != expected_size || !ready_as(staged.path(), &ext.to_ascii_lowercase())? {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "incomplete capture"));
    }
    staged.as_file().sync_all()?;
    for (path, result) in destinations {
        match staged.persist_noclobber(path) {
            Ok(_) => return Ok(result),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                staged = error.file;
            }
            Err(error) => return Err(error.error),
        }
    }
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

    #[test]
    fn publishes_only_complete_transfers() {
        use std::io::Write;

        let directory = tempfile::tempdir().unwrap();
        let bytes = example_orf();
        let mut staged = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
        staged.write_all(&bytes[..47]).unwrap();
        let path = directory.path().join("Capture-0001.ORF");
        assert!(publish(staged, "ORF", 48, [(path.clone(), ())]).is_err());
        assert_eq!(directory.path().read_dir().unwrap().count(), 0);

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
