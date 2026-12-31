// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// request and reply types of the library commands (folders, import,
// thumbnails, keywords, capture times, copies, geocoding), typed in
// bindings.rs. a reply type here is what the engine's JSON is read into;
// tests/engine-replies holds real replies that bindings.rs's tests read into
// them
use crate::bindings::{Location, MetaExif};
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};
use specta::Type;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Photo,
    Video,
}

pub const VIDEO_EXTENSIONS: &[&str] = &["mov", "mp4", "m4v", "mts", "m2ts", "avi", "webm", "mkv"];

pub fn video_candidate(path: &std::path::Path) -> bool {
    path.extension().and_then(|e| e.to_str())
        .is_some_and(|e| VIDEO_EXTENSIONS.iter().any(|v| e.eq_ignore_ascii_case(v)))
}

// an image as the engine's library lists it (`import`, `copy`)
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct LibraryImage {
    pub imgid: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_kind: Option<MediaKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video_fingerprint: Option<String>,
    pub path: String,
    pub filename: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derived_from: Option<String>,
    // 0-5; 0 when rejected
    pub rating: u8,
    pub rejected: bool,
    // bits: red 1, yellow 2, green 4, blue 8, purple 16
    pub labels: u32,
    pub edited: bool,
    pub width: u32,
    pub height: u32,
    pub location: Option<Location>,
    pub exif: MetaExif,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<crate::bindings::MetaText>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version_name: Option<String>,
    // darktable's tags, "|" between levels
    pub keywords: Vec<String>,
    // the file's version: every one but the lowest is a virtual copy
    pub version: u32,
    pub copy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "morfphotoPreview")]
    pub morfphoto_preview: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_incomplete: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_incomplete_fields: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct CachedLibraryImage {
    #[serde(default)]
    imgid: i64,
    #[serde(default)]
    media_kind: Option<MediaKind>,
    #[serde(default)]
    video_fingerprint: Option<String>,
    path: String,
    filename: String,
    #[serde(default)]
    derived_from: Option<String>,
    rating: u8,
    rejected: bool,
    labels: u32,
    edited: bool,
    width: u32,
    height: u32,
    location: Option<Location>,
    exif: MetaExif,
    #[serde(default)]
    metadata: Option<crate::bindings::MetaText>,
    #[serde(default)]
    version_name: Option<String>,
    keywords: Vec<String>,
    version: u32,
    copy: bool,
    #[serde(default, rename = "morfphotoPreview")]
    morfphoto_preview: Option<bool>,
    metadata_incomplete: Option<bool>,
    metadata_incomplete_fields: Option<Vec<String>>,
}

impl LibraryImage {
    /// Parses a cached `LibraryImage` JSON row directly without an intermediate
    /// `serde_json::Value` DOM, defaulting `imgid` to 0 when omitted.
    pub(crate) fn from_cached_json(raw: &str) -> Result<Self, serde_json::Error> {
        let c: CachedLibraryImage = serde_json::from_str(raw)?;
        Ok(Self {
            imgid: c.imgid,
            media_kind: c.media_kind,
            video_fingerprint: c.video_fingerprint,
            path: c.path,
            filename: c.filename,
            derived_from: c.derived_from,
            rating: c.rating,
            rejected: c.rejected,
            labels: c.labels,
            edited: c.edited,
            width: c.width,
            height: c.height,
            location: c.location,
            exif: c.exif,
            metadata: c.metadata,
            version_name: c.version_name,
            keywords: c.keywords,
            version: c.version,
            copy: c.copy,
            morfphoto_preview: c.morfphoto_preview,
            metadata_incomplete: c.metadata_incomplete,
            metadata_incomplete_fields: c.metadata_incomplete_fields,
        })
    }
}

// what `open_folder` returns, and what each engine `import` batch carries:
// every image, and the files the share did not answer for
#[derive(Serialize, Deserialize, Type)]
pub struct FolderReply {
    pub images: Vec<LibraryImage>,
    // paths; a batch's reply from an older engine has none
    #[serde(default)]
    pub unanswered: Vec<Value>,
    #[serde(default)]
    pub skipped: Vec<String>,
}

// `copy`'s reply: the new version
#[derive(Deserialize)]
pub struct CopyReply {
    pub image: LibraryImage,
}

// the files `sidecars` and `remove_copy` name
#[derive(Deserialize)]
pub struct FilesReply {
    pub files: Vec<String>,
}

// what trash_files did: the files it deleted, and those it left because a
// virtual copy is not rejected
#[derive(Serialize, specta::Type)]
pub struct TrashReply {
    pub gone: Vec<String>,
    pub kept: Vec<KeptFile>,
}

#[derive(Serialize, specta::Type, Debug, PartialEq)]
pub struct KeptFile {
    pub filename: String,
    // the virtual copies that are not rejected
    pub versions: Vec<i64>,
}

// `keywords` and `keywords_set`: every keyword used, or the image's own
#[derive(Deserialize)]
pub struct KeywordsReply {
    pub keywords: Vec<String>,
}

// `thumb`'s reply: the size of the pixels it wrote (and `stale`, read by
// library_cmds.rs thumb before a JPEG reply is decoded)
#[derive(Deserialize)]
pub struct ThumbReply {
    pub width: u32,
    pub height: u32,
}

// a subfolder for the library panel's tree: name, path and whether it has
// subfolders of its own (for the twisty)
#[derive(Serialize, Type)]
pub struct SubFolder {
    pub name: String,
    pub path: String,
    pub has_children: bool,
}

// one photo's capture time, as the dialog read it and wants it
#[derive(Serialize, Deserialize, Type)]
pub struct CaptureTimeEntry {
    pub imgid: i64,
    pub before: String,
    pub after: String,
}

// what the engine did with an entry; `error` when the sidecar could not be
// written and the time was left as it was
#[derive(Serialize, Deserialize, Type)]
pub struct CaptureTimeUpdate {
    pub imgid: i64,
    pub before: String,
    pub after: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct CaptureTimesReply {
    pub updates: Vec<CaptureTimeUpdate>,
}

// Full engine geolocation for location_set. Unlike the older meta Location,
// this carries elevation so a failed write or Undo never reconstructs it from
// the page's coordinates-only ImageEntry. None serializes as JSON null.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
pub struct EngineGeolocationValue {
    pub latitude: Number,
    pub longitude: Number,
    #[serde(default)]
    pub elevation: Option<Number>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LocationSetOutcome {
    Applied,
    Unchanged,
    Conflict,
    Failed,
    NotAttempted,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
pub struct LocationGetReply {
    // The exact engine identity resolved by the meta reply, not a cached handle
    // or an imgid guessed by the page after an engine restart.
    pub path: String,
    pub version: i64,
    pub imgid: i64,
    pub epoch: u64,
    pub current: Option<EngineGeolocationValue>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Type)]
pub struct LocationSetReply {
    pub outcome: LocationSetOutcome,
    #[serde(default)]
    pub before: Option<EngineGeolocationValue>,
    #[serde(default)]
    pub after: Option<EngineGeolocationValue>,
    #[serde(default)]
    pub current: Option<EngineGeolocationValue>,
    #[serde(default)]
    pub reason: Option<String>,
}

// `Option<T>` alone cannot tell a missing field from an explicit null. The
// wire representation uses an outer Option for presence and an inner Option
// for the nullable value; the public reply keeps the simpler generated API.
fn present_field<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

#[derive(Deserialize)]
struct LocationSetReplyWire {
    outcome: LocationSetOutcome,
    #[serde(default, deserialize_with = "present_field")]
    before: Option<Option<EngineGeolocationValue>>,
    #[serde(default, deserialize_with = "present_field")]
    after: Option<Option<EngineGeolocationValue>>,
    #[serde(default, deserialize_with = "present_field")]
    current: Option<Option<EngineGeolocationValue>>,
    #[serde(default, deserialize_with = "present_field")]
    reason: Option<Option<String>>,
}

fn required_field<T, E: serde::de::Error>(
    field: Option<Option<T>>,
    name: &str,
) -> Result<Option<T>, E> {
    field.ok_or_else(|| E::custom(format!("missing field `{name}`")))
}

fn required_reason<E: serde::de::Error>(field: Option<Option<String>>) -> Result<String, E> {
    required_field::<_, E>(field, "reason")?
        .ok_or_else(|| E::custom("field `reason` must be a string"))
}

impl<'de> Deserialize<'de> for LocationSetReply {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let LocationSetReplyWire {
            outcome,
            before,
            after,
            current,
            reason,
        } = LocationSetReplyWire::deserialize(deserializer)?;
        let (before, after, current, reason) = match outcome {
            LocationSetOutcome::Applied | LocationSetOutcome::Unchanged => (
                required_field::<_, D::Error>(before, "before")?,
                required_field::<_, D::Error>(after, "after")?,
                current.flatten(),
                reason.flatten(),
            ),
            LocationSetOutcome::Conflict => (
                before.flatten(),
                after.flatten(),
                required_field::<_, D::Error>(current, "current")?,
                reason.flatten(),
            ),
            LocationSetOutcome::Failed => (
                required_field::<_, D::Error>(before, "before")?,
                required_field::<_, D::Error>(after, "after")?,
                current.flatten(),
                Some(required_reason::<D::Error>(reason)?),
            ),
            LocationSetOutcome::NotAttempted | LocationSetOutcome::Unknown => (
                before.flatten(),
                after.flatten(),
                current.flatten(),
                Some(required_reason::<D::Error>(reason)?),
            ),
        };
        Ok(Self {
            outcome,
            before,
            after,
            current,
            reason,
        })
    }
}

// a geocoding result: south, west, north, east for `bounds`
#[derive(Serialize, Type)]
pub struct Place {
    pub label: String,
    pub latitude: Number,
    pub longitude: Number,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bounds: Option<(Number, Number, Number, Number)>,
}
