// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// request and reply types of the commands that make files: export, print,
// the merges, AI Denoise and the generated positives, and the presets
// documents, typed in bindings.rs. a reply type here is what the engine's
// JSON is read into, or what the Rust layer builds; tests/engine-replies holds
// real engine replies that bindings.rs's tests read into them
use crate::typed_library::LibraryImage;
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};
use specta::Type;
use std::collections::BTreeMap;

// the formats this engine's plugins can write, each with its bit depths
// (engine export_formats): only the formats it probes, avif, heif and exr
#[derive(Serialize, Deserialize, Type)]
pub struct ExportFormatsReply {
    pub formats: BTreeMap<String, Vec<u32>>,
}

// one image of an export: its file name without extension, already expanded
// from any template
#[derive(Default, Serialize, Deserialize, Type)]
pub struct ExportItem {
    pub imgid: i64,
    pub stem: String,
    // when it was taken (EXIF, "2026:10:08 14:03:22"), for Immich
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created: Option<String>,
    // what to do when the file is already there, when it was asked for
    // this image; otherwise the options' conflict
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict: Option<String>,
    // borders and text drawn around and over this image, its text already
    // expanded from its metadata: { borders: [...], texts: [...] }. the
    // engine reads it, and the page's frame editor shapes it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<Value>,
    // the folder under the export's own it goes into, expanded from the
    // subfolder pattern: names only, never `..` or a root
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subdir: Option<String>,
    // export beside this original, with the optional subdir below it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
}

#[derive(Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    pub dir: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subfolder: Option<String>,
    pub format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quality: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bpp: Option<i64>,
    pub color_space: String,
    // the brightest highlight of a PQ (HDR) color space, in nits
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pq_peak: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub long_edge: Option<i64>,
    // "unique" adds -1, -2...; "overwrite"; "skip"
    pub conflict: String,
    // instead of the folder: uploaded to this Immich album
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub immich_album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub macro_plugin: Option<String>,
    // AI upscaling, 2 or 4 times the width and height, on this GPU
    // provider and device (Preferences)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upscale: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_device: Option<i64>,
    // false leaves GPS out of the file, as Lightroom's Remove Location Info
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<bool>,
    // the rest of the dialog's Metadata section: false leaves each out of
    // the file (the engine's export)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serials: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history: Option<bool>,
    // added to each exported file's keywords, and with keywords_on_original
    // to the original photo's as well
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords_on_original: Option<bool>,
}

// a file `export_existing` found, or would write
#[derive(Serialize, Type)]
pub struct ExistingFile {
    pub path: String,
    pub exists: bool,
}

#[derive(Serialize, Type)]
pub struct ExportFailure {
    // empty for the album step of an Immich export
    pub file: String,
    pub error: String,
}

// `export_images`' reply. a folder export has `dir` and a list of files
// written; an Immich export has none and says what it uploaded
#[derive(Serialize, Type)]
pub struct ExportReply {
    pub written: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<ExportFailure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dir: Option<String>,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uploaded: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicates: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    // the originals the export added its keywords to, with all they now have
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub tagged: Vec<TaggedOriginal>,
}

#[derive(Serialize, Type)]
pub struct TaggedOriginal {
    pub imgid: i64,
    pub keywords: Vec<String>,
}

// a photo the engine wrote beside an original and put in the library: AI
// Denoise's DNG, a converted negative or a film simulation. `image` is the
// listing's, as the engine's `import` gives it
#[derive(Serialize, Deserialize, Type)]
pub struct GeneratedReply {
    pub path: String,
    pub original: String,
    pub image: LibraryImage,
}

// AI Denoise's plane for a photo (the engine's aidenoise_prepare): ready
// now; `generation` names it, `seconds` is what the network took
#[derive(Serialize, Deserialize, Type)]
pub struct DenoisePlaneReply {
    pub imgid: i64,
    pub generation: String,
    pub seconds: f64,
}

// a photo's plane: "ready", "missing" or "unsupported" (not a raw), and
// whether a render asked for it
#[derive(Serialize, Deserialize, Type)]
pub struct DenoisePlaneState {
    pub imgid: i64,
    pub state: String,
    pub wanted: bool,
    // the saved edit has AI Denoise on: an export prepares it first
    #[serde(default)]
    pub enabled: bool,
    // not a raw: darktable's RGB model rather than the raw one
    #[serde(default)]
    pub rgb: bool,
}

#[derive(Serialize, Deserialize, Type)]
pub struct DenoisePlaneStates {
    pub photos: Vec<DenoisePlaneState>,
}

// the planes kept in the cache folder after a size check or Clear
#[derive(Serialize, Deserialize, Type)]
pub struct DenoiseCache {
    pub bytes: f64,
    pub count: u32,
    pub removed: u32,
}

#[derive(Serialize, Deserialize, Type)]
pub struct HdrReply {
    pub path: String,
    pub image: LibraryImage,
}

// `used` is how many frames overlapped the rest
#[derive(Serialize, Deserialize, Type)]
pub struct PanoReply {
    pub path: String,
    pub original: String,
    pub image: LibraryImage,
    pub used: u32,
    pub frames: u32,
}

// a reduced panorama: base64 RGBA, its size, the crop (x0, y0, x1, y1) and
// the projection the engine settled on
#[derive(Serialize, Deserialize, Type)]
pub struct PanoPreview {
    pub rgba: String,
    pub width: u32,
    pub height: u32,
    pub crop: (i64, i64, i64, i64),
    pub projection: PanoProjection,
    pub used: u32,
}

// the projection a panorama was stitched in; "auto" resolves to one of these
#[derive(Serialize, Deserialize, Type, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum PanoProjection {
    Spherical,
    Cylindrical,
    Perspective,
}

// a shown-image, row-major 8-bit gray mask for the prototype removal. The
// page rasterizes AI object outlines or brush spots in normalized coordinates.
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct LamaRemoveMask {
    pub gray: String,
    pub width: u32,
    pub height: u32,
}

// the prototype removal's filled render: base64 RGB (row-major, 3 bytes a
// pixel), its size and the engine's stats — the pano_preview pattern
#[derive(Serialize, Deserialize, Type)]
pub struct LamaRemoveReply {
    pub rgb: String,
    pub w: u32,
    pub h: u32,
    pub tiles: u32,
    pub infer_ms: f64,
}

// one removal made in place: its box [x, y, width, height] on the sensor grid
// and the box's mask, a PNG in base64
#[derive(Serialize, Deserialize, Type)]
pub struct InPlaceRemoval {
    #[serde(rename = "box")]
    pub bounds: [u32; 4],
    pub mask: String,
}

#[derive(Serialize, Deserialize, Type)]
pub struct RemovalMasksReply {
    pub removals: Vec<InPlaceRemoval>,
}

// a generative removal Apply's derivative: the new file the engine wrote
// beside the source, the library row it imported it as, and whether the
// photo was edited while the job ran. `stale`, or the hold-time and current
// history hashes differing, means the derivative was made from the earlier
// edit; the page labels it so and does not open it over a newer one
#[derive(Serialize, Deserialize, Type)]
pub struct LamaApplyReply {
    pub path: String,
    pub original: String,
    pub image: LibraryImage,
    pub stale: bool,
    // the history hashes as the engine prints them (decimal strings)
    pub snapshot_hash: String,
    pub current_hash: String,
}

// an enhanced DNG's job: the shared DNG it created or added to, the library
// row for it, and whether the photo was edited while the job ran, as
// LamaApplyReply. `updated` is FALSE for a newly created DNG
#[derive(Serialize, Deserialize, Type)]
pub struct EnhanceApplyReply {
    pub path: String,
    pub original: String,
    pub image: LibraryImage,
    pub updated: bool,
    pub stale: bool,
    pub snapshot_hash: String,
    pub current_hash: String,
}

// what an enhance_apply job does. `add` sets the denoise amount, adds one
// removal (its shown-image mask), or both; on an enhanced DNG a new amount
// rebuilds it from its base
#[derive(Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EnhanceChange {
    Add {
        #[serde(default)]
        denoise: Option<Number>,
        // how much of the texture is given back, 0 to 1, with `denoise`
        #[serde(default)]
        detail: Option<Number>,
        #[serde(default)]
        mask: Option<LamaRemoveMask>,
    },
    // take one removal out again, by its id in the recipe
    UndoRemoval { id: String },
    // turn denoise off and keep the removals
    DenoiseOff,
}

// one removal in a shared DNG's recipe: its box on the sensor grid
// [x, y, width, height] and the box's mask, an 8-bit gray PNG in base64
#[derive(Serialize, Deserialize, Type)]
pub struct EnhanceRemoval {
    pub id: String,
    #[serde(rename = "box")]
    pub bounds: [u32; 4],
    pub mask: String,
}

// what a shared DNG was made with. `denoise` is the strength, `detail` how
// much of the texture was given back.
// `base_available`: a file with the base's name and size is beside it, as an
// undo or a changed amount needs; the job itself checks its contents
#[derive(Serialize, Deserialize, Type)]
pub struct EnhanceRecipe {
    pub denoise: Option<Number>,
    #[serde(default)]
    pub detail: Option<Number>,
    pub removals: Vec<EnhanceRemoval>,
    pub base_available: bool,
}

// what a print wrote: the engine's size and resolution (a sheet's pages and
// photos), and the PDF's path when it went to one
#[derive(Serialize, Deserialize, Type)]
pub struct PrintReply {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dpi: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photos: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdf: Option<String>,
}

// an ICC profile the engine can print with
#[derive(Serialize, Deserialize, Type)]
pub struct PrintProfile {
    pub name: String,
    pub file: String,
}

#[derive(Serialize, Deserialize, Type)]
pub struct PrintProfilesReply {
    pub profiles: Vec<PrintProfile>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct Printer {
    pub name: String,
    pub description: String,
    pub default: bool,
}

#[derive(Serialize, Deserialize, Type)]
pub struct PrintersReply {
    pub available: bool,
    pub printers: Vec<Printer>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct PrinterMargins {
    pub top: Number,
    pub bottom: Number,
    pub left: Number,
    pub right: Number,
}

// a paper, portrait, in millimeters; `name` is what the printer calls it
#[derive(Serialize, Deserialize, Type)]
pub struct PrinterPaper {
    pub name: String,
    pub common_name: String,
    pub width: Number,
    pub height: Number,
}

#[derive(Serialize, Deserialize, Type)]
pub struct PrinterMedium {
    pub name: String,
    pub common_name: String,
}

#[derive(Serialize, Deserialize, Type)]
pub struct PrinterInfoReply {
    pub resolution: Number,
    pub margins: PrinterMargins,
    // as CUPS names it; empty when the printer has no default
    pub default_paper: String,
    pub papers: Vec<PrinterPaper>,
    pub media: Vec<PrinterMedium>,
}

// a presets document as the page writes it: a version, which says what scale
// the values are on, and the presets. the page owns and migrates the
// presets' shape, so each stays a free-form object here
#[derive(Serialize, Deserialize, Type)]
pub struct PresetsFile {
    pub version: Number,
    pub presets: Vec<Value>,
}

// presets.json as it is on disk: version 1 was the bare list
#[derive(Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum PresetsDoc {
    File(PresetsFile),
    List(Vec<Value>),
}

// a look file the page lists: shipped ones by group, the user's own under
// "My Looks" (with `user`)
#[derive(Serialize, Deserialize, Type)]
pub struct LookInfo {
    pub name: String,
    pub group: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<bool>,
}

// what importing shared files did: the presets' documents (the page stores
// them), the number of looks added and what failed
#[derive(Serialize, Type)]
pub struct SharedImport {
    pub presets: Vec<Value>,
    pub looks: u32,
    pub failed: Vec<String>,
}
