// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::library_ids::Photo;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Type)]
#[serde(rename_all = "kebab-case")]
pub enum PhotoCraftEdit {
    CopyWithAdjustments,
    Copy,
    Original,
}

#[derive(Debug, Serialize, Type)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum PhotoCraftError {
    Missing { file: String },
    Changed { file: String },
    Recent { file: String },
    ReadOnly { file: String },
    FolderReadOnly { file: String },
    Shared { file: String },
    PsbRequired { estimate: Option<f64> },
    Partial { sent: Vec<String> },
    EditorSize,
    Space { file: String, volume: String },
    Copy { file: String, reason: String },
    Message { message: String },
}

impl PhotoCraftError {
    pub(super) fn destination(error: &io::Error, folder: &Path, file: &str) -> Option<Self> {
        (error.kind() == io::ErrorKind::ReadOnlyFilesystem
            || (error.kind() == io::ErrorKind::PermissionDenied && !folder_writable(folder)))
            .then(|| Self::FolderReadOnly { file: file.to_owned() })
    }
}

impl From<String> for PhotoCraftError {
    fn from(message: String) -> Self {
        Self::Message { message }
    }
}

impl From<&str> for PhotoCraftError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PhotoCraftPreflight {
    file: String,
    adjusted_name: String,
    psb_name: String,
    copy_name: String,
    writable: bool,
    folder_writable: bool,
    volume_read_only: bool,
    other_versions: Option<usize>,
    can_edit_original: bool,
}

pub(super) struct TiffSource<'a> {
    path: &'a Path,
    pub real: PathBuf,
    pub file: String,
    folder: &'a Path,
    edit_stem: String,
    extension: String,
}

pub(super) fn is_tiff(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("tif") || ext.eq_ignore_ascii_case("tiff"))
}

impl<'a> TiffSource<'a> {
    pub(super) fn resolve(path: &'a Path) -> Result<Self, PhotoCraftError> {
        let source = Self::for_photo(path)?;
        if !is_tiff(path) || !is_tiff(&source.real) {
            return Err(PhotoCraftError::Missing { file: source.file });
        }
        Ok(source)
    }

    pub(super) fn for_photo(path: &'a Path) -> Result<Self, PhotoCraftError> {
        let file = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let missing = || PhotoCraftError::Missing { file: file.clone() };
        if !crate::volumes::answering(path) {
            return Err(missing());
        }
        let real = fs::canonicalize(path).map_err(|_| missing())?;
        if !crate::volumes::answering(&real) || !real.is_file() {
            return Err(missing());
        }
        let folder = path.parent().ok_or_else(missing)?;
        let edit_stem = format!(
            "{}-Edit",
            path.file_stem().unwrap_or_default().to_string_lossy()
        );
        let extension = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok(Self {
            path,
            real,
            file,
            folder,
            edit_stem,
            extension,
        })
    }

    pub(super) fn is_supported_raster(&self) -> bool {
        crate::library_cmds::raster_candidate(&self.real) || self.real.extension().and_then(|ext| ext.to_str())
            .is_some_and(|ext| super::PHOTO_EXTENSIONS.iter().any(|known| ext.eq_ignore_ascii_case(known)))
    }

    pub(super) fn can_edit_original(&self) -> bool {
        self.is_supported_raster() && same_editor_path(self.path, &self.real) && single_link(&self.real)
    }

    pub(super) fn check_original(
        &self,
        photo: &Photo,
        live: impl FnOnce() -> Option<Vec<i64>>,
    ) -> Result<(), PhotoCraftError> {
        if volume_read_only(self.folder) {
            return Err(PhotoCraftError::FolderReadOnly { file: self.file.clone() });
        }
        let writable = writable(&self.real);
        let names = folder_names(self.folder).ok();
        if other_versions(names.as_ref(), photo, live()) != Some(0) {
            return Err(PhotoCraftError::Shared { file: self.file.clone() });
        }
        if !self.can_edit_original() {
            return Err("editor-mode-unavailable".into());
        }
        if !writable {
            return Err(PhotoCraftError::ReadOnly { file: self.file.clone() });
        }
        Ok(())
    }

    fn copy_error(&self, error: io::Error) -> PhotoCraftError {
        if error.kind() == io::ErrorKind::StorageFull {
            return PhotoCraftError::Space {
                file: self.file.clone(),
                volume: crate::volumes::volume_online(&self.folder.to_string_lossy()).name,
            };
        }
        PhotoCraftError::Copy {
            file: self.file.clone(),
            reason: error.to_string(),
        }
    }
}

#[cfg(not(windows))]
fn same_editor_path(selected: &Path, resolved: &Path) -> bool {
    selected == resolved
}

#[cfg(windows)]
fn same_editor_path(selected: &Path, resolved: &Path) -> bool {
    fn without_verbatim_prefix(path: &Path) -> std::borrow::Cow<'_, Path> {
        let Some(text) = path.to_str() else { return path.into(); };
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}")).into();
        }
        Path::new(text.strip_prefix(r"\\?\").unwrap_or(text)).into()
    }
    without_verbatim_prefix(selected) == without_verbatim_prefix(resolved)
}

#[cfg(unix)]
fn single_link(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).is_ok_and(|meta| meta.nlink() == 1)
}

#[cfg(windows)]
fn single_link(path: &Path) -> bool {
    open_regular(path, false).and_then(|file| windows_file_information(&file))
        .is_ok_and(|info| info.nNumberOfLinks == 1)
}

fn open_regular(path: &Path, write: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(!write).write(write);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Not a regular file",
        ));
    }
    Ok(file)
}

#[cfg(unix)]
fn writable(path: &Path) -> bool {
    path.is_file() && writable_with(path, libc::W_OK, filesystem_stats)
}

#[cfg(unix)]
pub(crate) fn folder_writable(path: &Path) -> bool {
    path.is_dir() && writable_with(path, libc::W_OK | libc::X_OK, filesystem_stats)
}

#[cfg(windows)]
pub(crate) fn folder_writable(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{FILE_ADD_FILE, FILE_FLAG_BACKUP_SEMANTICS};

    path.is_dir() && !volume_read_only(path) && OpenOptions::new()
        .access_mode(FILE_ADD_FILE.0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
        .open(path)
        .is_ok()
}

#[cfg(unix)]
pub(crate) fn volume_read_only(path: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(path.as_os_str().as_bytes()).ok()
        .and_then(|path| filesystem_stats(&path))
        .is_some_and(|filesystem| filesystem.f_flag & libc::ST_RDONLY != 0)
}

#[cfg(windows)]
pub(crate) fn volume_read_only(path: &Path) -> bool {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{
        GetVolumeInformationW, GetVolumePathNameW,
    };
    const FILE_READ_ONLY_VOLUME: u32 = 0x0008_0000;
    let mut root = [0u16; 261];
    let mut flags = 0;
    // Both calls borrow buffers that remain live through the call.
    unsafe {
        GetVolumePathNameW(&HSTRING::from(path.as_os_str()), &mut root).is_ok()
            && GetVolumeInformationW(windows::core::PCWSTR(root.as_ptr()), None, None, None,
                Some(&mut flags), None).is_ok()
            && flags & FILE_READ_ONLY_VOLUME != 0
    }
}

#[cfg(unix)]
fn filesystem_stats(path: &std::ffi::CStr) -> Option<libc::statvfs> {
    let mut filesystem = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: statvfs fills the struct on success and borrows the C string.
    unsafe {
        (libc::statvfs(path.as_ptr(), filesystem.as_mut_ptr()) == 0)
            .then(|| filesystem.assume_init())
    }
}

#[cfg(unix)]
fn writable_with(
    path: &Path,
    mode: libc::c_int,
    stats: impl FnOnce(&std::ffi::CStr) -> Option<libc::statvfs>,
) -> bool {
    use std::os::unix::ffi::OsStrExt;

    if !path
        .metadata()
        .is_ok_and(|metadata| !metadata.permissions().readonly())
    {
        return false;
    }
    let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
        return false;
    };
    // SAFETY: faccessat only borrows the NUL-terminated path.
    let access = unsafe {
        libc::faccessat(libc::AT_FDCWD, path.as_ptr(), mode, libc::AT_EACCESS)
    };
    access == 0 && stats(&path).is_some_and(|filesystem| filesystem.f_flag & libc::ST_RDONLY == 0)
}

#[cfg(not(unix))]
fn writable(path: &Path) -> bool {
    path.metadata().is_ok_and(|m| !m.permissions().readonly()) && open_regular(path, true).is_ok()
}

type FolderNames = HashSet<String>;

fn folder_names(folder: &Path) -> io::Result<FolderNames> {
    fs::read_dir(folder)?
        .map(|entry| Ok(entry?.file_name().to_string_lossy().to_lowercase()))
        .collect()
}

fn named_versions(names: &FolderNames, photo: &Path) -> HashSet<i64> {
    let stem = photo
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let extension = photo
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let suffix = format!(".{extension}.xmp");
    let version_prefix = format!("{stem}_");
    let base = format!("{stem}{suffix}");
    names
        .iter()
        .filter_map(|name| {
            if name == &base {
                return Some(0);
            }
            let number = name.strip_prefix(&version_prefix)?.strip_suffix(&suffix)?;
            if number.len() < 2 || !number.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            number
                .parse::<i64>()
                .ok()
                .filter(|n| (1..1_000_000).contains(n))
        })
        .collect()
}

fn other_versions(
    names: Option<&FolderNames>,
    photo: &Photo,
    live: Option<Vec<i64>>,
) -> Option<usize> {
    let mut versions = named_versions(names?, Path::new(&photo.path));
    versions.extend(live?);
    versions.remove(&photo.version);
    Some(versions.len())
}

fn name_taken(names: &FolderNames, stem: &str, extension: &str) -> bool {
    let stem = stem.to_lowercase();
    let extension = extension.to_lowercase();
    let xmp = format!(".{extension}.xmp");
    let masks = format!(".{extension}.dtdata");
    if names.contains(&format!("{stem}.{extension}")) {
        return true;
    }
    names.iter().any(|name| {
        let Some(suffix) = name.strip_prefix(&stem) else {
            return false;
        };
        let Some((version, minimum)) = suffix
            .strip_suffix(&xmp)
            .map(|v| (v, 2))
            .or_else(|| suffix.strip_suffix(&masks).map(|v| (v, 1)))
        else {
            return false;
        };
        version.is_empty()
            || version.strip_prefix('_').is_some_and(|digits| {
                digits.len() >= minimum && digits.bytes().all(|b| b.is_ascii_digit())
            })
    })
}

fn candidates<'a>(
    names: &'a FolderNames,
    stem: &'a str,
    extension: &'a str,
) -> impl Iterator<Item = String> + 'a {
    (0u64..).filter_map(move |n| {
        let stem = if n == 0 {
            stem.to_owned()
        } else {
            format!("{stem}-{n}")
        };
        (!name_taken(names, &stem, extension)).then(|| format!("{stem}.{extension}"))
    })
}

#[cfg(test)]
fn preflight(
    photo: &Photo,
    live: impl Fn() -> Option<Vec<i64>>,
) -> Result<PhotoCraftPreflight, PhotoCraftError> {
    preflight_many(std::iter::once(photo), |_| live()).map(|mut facts| facts.remove(0))
}

pub(super) fn preflight_many<'a>(
    photos: impl IntoIterator<Item = &'a Photo>,
    live: impl Fn(&Photo) -> Option<Vec<i64>>,
) -> Result<Vec<PhotoCraftPreflight>, PhotoCraftError> {
    let mut folders = std::collections::HashMap::<PathBuf, Option<FolderNames>>::new();
    photos.into_iter().map(|photo| {
        let path = Path::new(&photo.path);
        let source = if is_tiff(path) { TiffSource::resolve(path)? } else { TiffSource::for_photo(path)? };
        let names = folders.entry(source.folder.to_path_buf())
            .or_insert_with(|| folder_names(source.folder).ok());
        preflight_with_names(photo, source, names.as_ref(), live(photo))
    }).collect()
}

fn preflight_with_names(
    photo: &Photo,
    source: TiffSource<'_>,
    names: Option<&FolderNames>,
    live: Option<Vec<i64>>,
) -> Result<PhotoCraftPreflight, PhotoCraftError> {
    let other_versions = other_versions(names, photo, live);
    let empty = HashSet::new();
    let names = names.unwrap_or(&empty);
    let adjusted_name = candidates(names, &source.edit_stem, "tif")
        .next()
        .expect("copy name");
    let psb_name = candidates(names, &source.edit_stem, "psb").next().expect("copy name");
    let copy_name = candidates(names, &source.edit_stem, &source.extension)
        .next()
        .expect("copy name");
    Ok(PhotoCraftPreflight {
        can_edit_original: source.can_edit_original(),
        adjusted_name,
        psb_name,
        copy_name,
        writable: writable(&source.real),
        folder_writable: folder_writable(source.folder),
        volume_read_only: volume_read_only(source.folder),
        file: source.file,
        other_versions,
    })
}

pub(super) fn next_copy_name(source: &Path) -> Option<String> {
    let names = folder_names(source.parent()?).ok()?;
    let stem = source.file_stem()?.to_string_lossy();
    let ext = source.extension()?.to_string_lossy();
    let mut choices = candidates(&names, &stem, &ext);
    choices.nth(usize::from(!name_taken(&names, &stem, &ext)))
}

pub(super) fn publish_named(
    staged: &Path,
    folder: &Path,
    stem: &str,
    claim: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<PathBuf> {
    let names = folder_names(folder)?;
    let extension = staged.extension().unwrap_or_default().to_string_lossy();
    for name in candidates(&names, stem, &extension) {
        let target = folder.join(name);
        match claim(staged, &target) {
            Ok(()) => return Ok(target),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

#[derive(PartialEq, Eq)]
struct FileStamp {
    size: u64,
    modified: SystemTime,
    #[cfg(unix)]
    identity: (u64, u64),
    #[cfg(unix)]
    change: (i64, i64),
    #[cfg(windows)]
    identity: (u32, u64),
}

impl FileStamp {
    fn of(file: &File) -> io::Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let meta = file.metadata()?;
        Ok(Self {
            size: meta.len(),
            modified: meta.modified()?,
            #[cfg(unix)]
            identity: (meta.dev(), meta.ino()),
            #[cfg(unix)]
            change: (meta.ctime(), meta.ctime_nsec()),
            #[cfg(windows)]
            identity: {
                let info = windows_file_information(file)?;
                (info.dwVolumeSerialNumber, (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow))
            },
        })
    }
}

#[cfg(windows)]
fn windows_file_information(file: &File) -> io::Result<windows::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The borrowed File keeps its handle valid for the call.
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
        .map_err(io::Error::other)?;
    Ok(info)
}

fn recent_write(now: SystemTime, modified: SystemTime) -> bool {
    now.duration_since(modified)
        .unwrap_or_else(|error| error.duration())
        <= Duration::from_secs(2)
}

#[cfg(target_os = "macos")]
fn clone_file(source: &File, staged: &Path) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    use std::os::unix::ffi::OsStrExt;
    let staging = File::open(staged.parent().expect("staged file has a parent"))?;
    let name = std::ffi::CString::new(staged.file_name().expect("staged filename").as_bytes())?;
    const CLONE_NOOWNERCOPY: u32 = 0x0002;
    // The destination belongs to the user copying it, even if the source does not.
    let result = unsafe {
        libc::fclonefileat(
            source.as_raw_fd(),
            staging.as_raw_fd(),
            name.as_ptr(),
            CLONE_NOOWNERCOPY,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn stage_bytes(
    mut source: &File,
    staged: &Path,
    try_clone: impl FnOnce(&File, &Path) -> io::Result<()>,
) -> io::Result<u64> {
    let (copy, len) = match try_clone(source, staged) {
        Ok(()) => {
            let copy = open_regular(staged, false)?;
            let len = copy.metadata()?.len();
            (copy, len)
        }
        Err(error) if clone_unavailable(&error) => {
            let mut copy = File::create_new(staged)?;
            let len = io::copy(&mut source, &mut copy)?;
            (copy, len)
        }
        Err(error) => return Err(error),
    };
    let mut permissions = copy.metadata()?.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode((permissions.mode() | 0o200) & !0o6000);
    }
    #[cfg(not(unix))]
    permissions.set_readonly(false);
    copy.set_permissions(permissions)?;
    // Some platforms require a writable descriptor to sync the staged file.
    open_regular(staged, true)?.sync_all()?;
    Ok(len)
}

fn clone_unavailable(error: &io::Error) -> bool {
    #[cfg(target_os = "macos")]
    return matches!(
        error.raw_os_error(),
        Some(libc::ENOTSUP | libc::EXDEV | libc::EINVAL | libc::ENOSYS)
    );
    #[cfg(not(target_os = "macos"))]
    return error.kind() == io::ErrorKind::Unsupported;
}

pub(super) fn copy_to_edit(source: &TiffSource<'_>) -> Result<PathBuf, PhotoCraftError> {
    if !folder_writable(source.folder) {
        return Err(PhotoCraftError::FolderReadOnly { file: source.file.clone() });
    }
    #[cfg(target_os = "macos")]
    let try_clone = clone_file;
    #[cfg(not(target_os = "macos"))]
    let try_clone = |_: &File, _: &Path| Err(io::ErrorKind::Unsupported.into());
    copy_to_edit_with(source, SystemTime::now(), try_clone)
}

fn copy_to_edit_with(
    source: &TiffSource<'_>,
    now: SystemTime,
    try_clone: impl FnOnce(&File, &Path) -> io::Result<()>,
) -> Result<PathBuf, PhotoCraftError> {
    let handle = open_regular(&source.real, false).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            PhotoCraftError::Missing {
                file: source.file.clone(),
            }
        } else {
            source.copy_error(e)
        }
    })?;
    let before = FileStamp::of(&handle).map_err(|e| source.copy_error(e))?;
    if recent_write(now, before.modified) {
        return Err(PhotoCraftError::Recent {
            file: source.file.clone(),
        });
    }
    let destination_error = |error| {
        PhotoCraftError::destination(&error, source.folder, &source.file)
            .unwrap_or_else(|| source.copy_error(error))
    };
    let staging = tempfile::Builder::new()
        .prefix(".immage-photocraft-")
        .tempdir_in(source.folder)
        .map_err(destination_error)?;
    let staged = staging.path().join(format!("copy.{}", source.extension));
    let bytes = stage_bytes(&handle, &staged, try_clone).map_err(destination_error)?;
    let current = fs::canonicalize(source.path).and_then(|path| open_regular(&path, false));
    if bytes != before.size
        || !FileStamp::of(&handle).is_ok_and(|stamp| stamp == before)
        || !current
            .and_then(|file| FileStamp::of(&file))
            .is_ok_and(|stamp| stamp == before)
    {
        return Err(PhotoCraftError::Changed {
            file: source.file.clone(),
        });
    }
    publish_copy(&staged, source.folder, &source.edit_stem, |_| Ok(()))
        .map_err(destination_error)
}

fn publish_copy(
    staged: &Path,
    folder: &Path,
    stem: &str,
    before_claim: impl Fn(&Path) -> io::Result<()>,
) -> io::Result<PathBuf> {
    publish_named(staged, folder, stem, |source, target| {
        before_claim(target)?;
        crate::move_cmds::rename_no_replace(source, target)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library_ids::LibraryIds;

    // PhotoCraft loadFilesIntoStack on synthetic 3x2 blue and red PNGs,
    // saved with --tiff-layers. The first IFD contains Photoshop layer data.
    const LAYERED: &[u8] = include_bytes!("../../tests/fixtures/layered.tif");

    #[cfg(unix)]
    #[test]
    fn external_original_refuses_raw_and_aliased_files() {
        let temp = tempfile::tempdir().unwrap();
        let folder = fs::canonicalize(temp.path()).unwrap();
        let photo = folder.join("photo.TIFF");
        let raw = folder.join("photo.GPR");
        fs::write(&photo, LAYERED).unwrap();
        fs::write(&raw, b"RAW fixture").unwrap();
        assert!(TiffSource::for_photo(&photo).unwrap().can_edit_original());
        let jpeg = folder.join("photo.JFIF");
        fs::write(&jpeg, b"JFIF fixture").unwrap();
        assert!(TiffSource::for_photo(&jpeg).unwrap().can_edit_original());
        assert!(!TiffSource::for_photo(&raw).unwrap().can_edit_original());

        let alias = folder.join("alias.TIFF");
        std::os::unix::fs::symlink(&photo, &alias).unwrap();
        let check_alias = || {
            let source = TiffSource::resolve(&alias).unwrap();
            assert!(!source.can_edit_original());
            let selected = Photo { path: alias.to_string_lossy().into_owned(), version: 0 };
            assert!(source.check_original(&selected, || Some(vec![0])).is_err());
        };
        check_alias();
        fs::remove_file(&alias).unwrap();
        fs::hard_link(&photo, &alias).unwrap();
        check_alias();
        assert!(!TiffSource::for_photo(&photo).unwrap().can_edit_original());
    }

    fn layered_source(folder: &Path) -> PathBuf {
        let source = folder.join("X.TIFF");
        fs::write(&source, LAYERED).unwrap();
        File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(10_000))
            .unwrap();
        source
    }

    fn unsupported(_: &File, _: &Path) -> io::Result<()> {
        #[cfg(target_os = "macos")]
        return Err(io::Error::from_raw_os_error(libc::ENOTSUP));
        #[cfg(not(target_os = "macos"))]
        return Err(io::ErrorKind::Unsupported.into());
    }

    fn assert_cleaned(folder: &Path) {
        assert!(fs::read_dir(folder).unwrap().all(|entry| {
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".immage-photocraft-")
        }));
    }

    #[test]
    fn layered_copy_is_byte_identical_without_sidecars() {
        let ifd = u32::from_le_bytes(LAYERED[4..8].try_into().unwrap()) as usize;
        let entries = u16::from_le_bytes(LAYERED[ifd..ifd + 2].try_into().unwrap()) as usize;
        assert!(LAYERED[ifd + 2..ifd + 2 + entries * 12]
            .chunks_exact(12)
            .any(|entry| {
                u16::from_le_bytes(entry[..2].try_into().unwrap()) == 37724
                    && u32::from_le_bytes(entry[4..8].try_into().unwrap()) > 4
            }));

        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let source = TiffSource::resolve(&path).unwrap();
        let sidecars = [
            "X.TIFF.xmp",
            "X_01.TIFF.xmp",
            "X.TIFF.dtdata",
            "X_1.TIFF.dtdata",
        ];
        for name in sidecars {
            fs::write(folder.path().join(name), name).unwrap();
        }
        let copy = copy_to_edit(&source).unwrap();
        assert_eq!(copy.file_name().unwrap(), "X-Edit.TIFF");
        assert_eq!(fs::read(copy).unwrap(), LAYERED);
        assert_eq!(fs::read(path).unwrap(), LAYERED);
        for name in sidecars {
            assert_eq!(fs::read(folder.path().join(name)).unwrap(), name.as_bytes());
        }
        assert_eq!(
            fs::read_dir(folder.path()).unwrap().count(),
            sidecars.len() + 2
        );
        assert_cleaned(folder.path());
    }

    #[test]
    fn both_copy_types_skip_orphan_sidecars() {
        for name in [
            "X-EDIT.tif.dtdata",
            "X-Edit.tif.xmp",
            "X-Edit_01.tif.xmp",
            "X-Edit_1.tif.dtdata",
        ] {
            let folder = tempfile::tempdir().unwrap();
            let path = folder.path().join("X.tif");
            fs::rename(layered_source(folder.path()), &path).unwrap();
            let source = TiffSource::resolve(&path).unwrap();
            let orphan = folder.path().join(name);
            fs::write(&orphan, b"existing").unwrap();
            let copied = copy_to_edit_with(&source, SystemTime::now(), unsupported).unwrap();
            assert_eq!(copied.file_name().unwrap(), "X-Edit-1.tif", "{name}");
            assert_eq!(fs::read(&copied).unwrap(), LAYERED);
            fs::remove_file(copied).unwrap();
            let rendered = folder.path().join("render.tif");
            fs::write(&rendered, b"rendered").unwrap();
            let published =
                super::super::publish_stack(&rendered, folder.path(), "X-Edit").unwrap();
            assert_eq!(published.file_name().unwrap(), "X-Edit-1.tif", "{name}");
            assert_eq!(fs::read(published).unwrap(), b"rendered");
            assert_eq!(fs::read(orphan).unwrap(), b"existing");
        }
    }

    #[test]
    fn copy_respects_competing_destination() {
        let folder = tempfile::tempdir().unwrap();
        let first = folder.path().join("X-Edit.tif");
        let staged = folder.path().join("copy.tif");
        fs::write(&staged, LAYERED).unwrap();
        let result = publish_copy(&staged, folder.path(), "X-Edit", |target| {
            if target == first {
                fs::write(target, b"other photo")?;
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read(first).unwrap(), b"other photo");
        assert_eq!(result.file_name().unwrap(), "X-Edit-1.tif");
        assert_eq!(fs::read(result).unwrap(), LAYERED);
    }

    #[test]
    fn copy_rejects_source_mutation() {
        for replace in [false, true] {
            let folder = tempfile::tempdir().unwrap();
            let path = layered_source(folder.path());
            let source = TiffSource::resolve(&path).unwrap();
            let result = copy_to_edit_with(&source, SystemTime::now(), |open, staged| {
                let mut copy = File::create_new(staged)?;
                let mut open = open;
                io::copy(&mut open, &mut copy)?;
                if replace {
                    let replacement = folder.path().join("replacement.tif");
                    fs::write(&replacement, LAYERED)?;
                    let modified = File::open(&path)?.metadata()?.modified()?;
                    File::options()
                        .write(true)
                        .open(&replacement)?
                        .set_modified(modified)?;
                    fs::remove_file(&path)?;
                    fs::rename(replacement, &path)?;
                } else {
                    fs::write(&path, b"rewritten")?;
                }
                Ok(())
            });
            assert!(
                matches!(result, Err(PhotoCraftError::Changed { .. })),
                "{replace}: {result:?}"
            );
            assert!(!folder.path().join("X-Edit.TIFF").exists());
            assert_cleaned(folder.path());
        }
    }

    #[test]
    fn recent_boundary_and_future_mtime() {
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let source = TiffSource::resolve(&path).unwrap();
        let modified = path.metadata().unwrap().modified().unwrap();
        for now in [
            modified - Duration::from_secs(2),
            modified + Duration::from_secs(2),
        ] {
            assert!(matches!(
                copy_to_edit_with(&source, now, unsupported),
                Err(PhotoCraftError::Recent { .. })
            ));
            assert!(!folder.path().join("X-Edit.TIFF").exists());
        }
        for now in [
            modified - Duration::from_millis(2001),
            modified + Duration::from_millis(2001),
        ] {
            let copy = copy_to_edit_with(&source, now, unsupported).unwrap();
            assert_eq!(fs::read(&copy).unwrap(), LAYERED);
            fs::remove_file(copy).unwrap();
        }
    }

    #[test]
    #[cfg(unix)]
    fn writable_file_on_read_only_mount_is_rejected() {
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        assert!(writable(&path));
        assert!(!writable_with(&path, libc::W_OK, |path| {
            let mut filesystem = filesystem_stats(path).unwrap();
            filesystem.f_flag |= libc::ST_RDONLY;
            Some(filesystem)
        }));
    }

    #[test]
    #[cfg(unix)]
    fn copy_rechecks_a_folder_that_became_read_only() {
        use std::os::unix::fs::PermissionsExt;

        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let source = TiffSource::resolve(&path).unwrap();
        assert!(folder_writable(folder.path()));

        fs::set_permissions(folder.path(), fs::Permissions::from_mode(0o555)).unwrap();
        let result = copy_to_edit(&source);
        fs::set_permissions(folder.path(), fs::Permissions::from_mode(0o755)).unwrap();

        assert!(matches!(result, Err(PhotoCraftError::FolderReadOnly { file }) if file == "X.TIFF"));
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    fn assert_writable_copy_from_read_only(clone: impl FnOnce(&File, &Path) -> io::Result<()>) {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
        let source = TiffSource::resolve(&path).unwrap();
        assert!(!writable(&source.real));
        let copy = copy_to_edit_with(&source, SystemTime::now(), clone).unwrap();
        assert_eq!(fs::read(&copy).unwrap(), LAYERED);
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o400);
        assert_eq!(copy.metadata().unwrap().permissions().mode() & 0o200, 0o200);
        assert!(writable(&copy));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn clone_is_byte_identical_and_owner_writable() {
        assert_writable_copy_from_read_only(|file, staged| {
            clone_file(file, staged).expect("test directory must support the macOS clone");
            Ok(())
        });
    }

    #[test]
    #[cfg(unix)]
    fn clone_falls_back_to_writable_stream_only_for_unsupported() {
        assert_writable_copy_from_read_only(unsupported);
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let source = TiffSource::resolve(&path).unwrap();
        let result = copy_to_edit_with(&source, SystemTime::now(), |_, _| {
            Err(io::ErrorKind::PermissionDenied.into())
        });
        assert!(matches!(result, Err(PhotoCraftError::Copy { .. })));
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn streamed_copy_is_owner_writable_with_restrictive_creation_mask() {
        const CHILD: &str = "IMMAGE_TEST_PHOTOCRAFT_RESTRICTIVE_UMASK";
        if std::env::var_os(CHILD).is_some() {
            assert_writable_copy_from_read_only(|file, staged| {
                // Only the isolated child changes its umask, after staging was created.
                unsafe { libc::umask(0o266) };
                unsupported(file, staged)
            });
            return;
        }

        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "plugins::photo_craft::tests::streamed_copy_is_owner_writable_with_restrictive_creation_mask",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr),
        );
    }

    #[test]
    fn preflight_counts_fresh_sidecars_and_live_versions_without_relisting() {
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let path = path.to_str().unwrap();
        let mut ids = LibraryIds::default();
        let base = ids.advertise(path, 0);
        let photo = ids.lookup(base).unwrap();
        assert_eq!(
            preflight(&photo, || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(0)
        );

        let mut duplicate = serde_json::json!({"imgid": 42, "path": path, "version": 1});
        ids.reply(&mut duplicate);
        let copy = duplicate["imgid"].as_i64().unwrap();
        assert_eq!(
            preflight(&photo, || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(1)
        );
        assert!(!folder.path().join("X.TIFF.xmp").exists());
        assert_eq!(
            preflight(&ids.lookup(copy).unwrap(), || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(1),
            "the live base version counts without an XMP"
        );

        let copy_path = folder.path().join("X_01.TIFF.xmp");
        fs::write(&copy_path, "edit").unwrap();
        fs::write(folder.path().join("X_02.TIFF.xmp"), "another edit").unwrap();
        assert_eq!(
            preflight(&photo, || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(2)
        );
        assert_eq!(
            preflight(&ids.lookup(copy).unwrap(), || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(2)
        );

        fs::remove_file(copy_path).unwrap();
        assert_eq!(
            preflight(&photo, || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(2)
        );
        ids.changed(
            &serde_json::json!({"cmd": "remove_copy", "imgid": copy}),
            &serde_json::json!({}),
        );
        assert_eq!(
            preflight(&photo, || ids.versions(path))
                .unwrap()
                .other_versions,
            Some(1)
        );
    }

    #[test]
    fn either_missing_sharing_source_is_unknown() {
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let photo = Photo { path: path.to_str().unwrap().into(), version: 0 };
        assert_eq!(preflight(&photo, || None).unwrap().other_versions, None);
        assert_eq!(other_versions(None, &photo, Some(vec![0])), None);
        assert_eq!(other_versions(None, &photo, None), None);
    }

    #[test]
    fn original_rechecks_sharing_after_preflight() {
        let folder = tempfile::tempdir().unwrap();
        let path = layered_source(folder.path());
        let photo = Photo { path: path.to_str().unwrap().into(), version: 0 };
        let source = TiffSource::resolve(&path).unwrap();
        let unshared = || Some(vec![0]);
        assert_eq!(preflight(&photo, unshared).unwrap().other_versions, Some(0));
        assert!(source.check_original(&photo, unshared).is_ok());
        for live in [Some(vec![0, 1]), None] {
            assert!(matches!(
                source.check_original(&photo, || live),
                Err(PhotoCraftError::Shared { file }) if file == "X.TIFF"
            ));
        }
        fs::write(folder.path().join("X_01.TIFF.xmp"), "edit").unwrap();
        assert!(matches!(
            source.check_original(&photo, unshared),
            Err(PhotoCraftError::Shared { file }) if file == "X.TIFF"
        ));
        folder.close().unwrap();
        assert!(matches!(
            source.check_original(&photo, unshared),
            Err(PhotoCraftError::Shared { file }) if file == "X.TIFF"
        ));
    }
}
