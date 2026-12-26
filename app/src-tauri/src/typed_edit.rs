// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// request and reply types of the editing commands beside the sliders: masks,
// spots, Upright, AI selections, film simulation data, lenses, fonts and AgX
// presets, typed in bindings.rs. a reply type here is what the engine's JSON
// is read into; tests/engine-replies holds real replies that bindings.rs's
// tests read into them
use crate::typed_session::{ModuleState, Refine};
use serde::{Deserialize, Serialize};
use serde_json::{Number, Value};
use specta::Type;
use std::collections::BTreeMap;

// a mask as the engine keeps it. its shapes are the page's own tagged
// union (ellipse, gradient, brush, object, ranges: masks.ts, Shape), grown
// by the page and read by the engine, so each stays a free-form object
#[derive(Serialize, Deserialize, Type)]
pub struct MaskInfo {
    pub name: String,
    pub shapes: Vec<Value>,
    pub invert: bool,
    // 0-100
    pub opacity: Number,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine: Option<Refine>,
    // the module instances this mask drives, by op (or op#tag), with the
    // fields the page asked for
    pub instances: BTreeMap<String, MaskInstance>,
    // the combined masks this one is a member of
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merged_in: Option<Vec<String>>,
    // custom picked HSL color adjustments attached to this mask
    #[serde(rename = "customHsl", default)]
    pub custom_hsl: Vec<CustomHslColor>,
}

// one custom-picked HSL color adjustment (global or attached to a mask)
#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CustomHslColor {
    pub id: i64,
    pub ucs_hue: Number,
    pub fulcrum: Number,
    pub hue: Number,
    pub saturation: Number,
    pub lightness: Number,
    pub uniformity: Number,
    pub hidden: bool,
    pub range: Value,
}

// `hsl_custom`'s reply
#[derive(Serialize, Deserialize, Type)]
pub struct HslCustomReply {
    pub colors: Vec<CustomHslColor>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct MaskInstance {
    pub enabled: bool,
    #[serde(default)]
    pub extra: bool,
    pub state: ModuleState,
    pub params: BTreeMap<String, Number>,
}

// `masks`' reply
#[derive(Deserialize)]
pub struct MasksReply {
    pub masks: Vec<MaskInfo>,
}

// a member of a combined mask: a mask at an opacity 0-1, inverted or not
#[derive(Serialize, Deserialize, Type)]
pub struct CombineMember {
    pub mask: String,
    pub opacity: Number,
    pub invert: bool,
}

// the window of the image a mask map covers, as a render's x, y and scale
#[derive(Serialize, Deserialize, Type)]
pub struct MapView {
    pub x: Number,
    pub y: Number,
    pub scale: Number,
}

#[derive(Serialize, Deserialize, Type, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum SpotMode {
    Heal,
    Clone,
    Fill,
    Blur,
}

// what a fill or blur spot adds to a spot, retouch's own settings: fill_mode
// 0 erase (a flat neutral tone of fill_brightness) or 1 color (fill_color,
// the pipe's RGB as darktable's picker takes it, plus fill_brightness);
// blur_type 0 gaussian or 1 bilateral, blur_radius 0.1-200 full-size pixels
#[derive(Serialize, Deserialize, Type, Default)]
pub struct SpotFill {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_mode: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_color: Option<(Number, Number, Number)>,
    // -1 to 1
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_brightness: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blur_type: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blur_radius: Option<Number>,
    // the fill and blur layer it belongs to, from 0
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
}

// a heal, clone, fill or blur spot, in shown-image units: 0-1 across the
// width and height, sizes as fractions of the width. (sx, sy) is where the
// center, or a stroke's first point, copies from; a fill or blur spot has
// none
#[derive(Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Spot {
    Circle {
        x: Number,
        y: Number,
        r: Number,
        mode: SpotMode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sx: Option<Number>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sy: Option<Number>,
        feather: Number,
        opacity: Number,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        form_id: Option<i32>,
        #[serde(flatten)]
        fill: SpotFill,
    },
    Brush {
        points: Vec<(Number, Number)>,
        size: Number,
        mode: SpotMode,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sx: Option<Number>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sy: Option<Number>,
        feather: Number,
        opacity: Number,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        form_id: Option<i32>,
        #[serde(flatten)]
        fill: SpotFill,
    },
}

// a spot before its source is found
#[derive(Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum NewSpot {
    Circle {
        x: Number,
        y: Number,
        r: Number,
        mode: SpotMode,
        feather: Number,
        opacity: Number,
    },
    Brush {
        points: Vec<(Number, Number)>,
        size: Number,
        mode: SpotMode,
        feather: Number,
        opacity: Number,
    },
}

// the settings the fill and blur spots of one layer share, as its retouch
// instance holds them: how it blends ("chromaticity": color only, "normal":
// color and tone, "other": something set in darktable), its strength 0-100,
// and the color range it is limited to (a mask's ranges)
#[derive(Serialize, Deserialize, Type)]
pub struct FillSettings {
    pub blend: String,
    pub opacity: Number,
    pub ranges: Vec<Value>,
}

// `spots`' reply: heal and clone spots first, then fill and blur ones by
// layer, and each layer's settings, up to the last layer the photo has
#[derive(Serialize, Deserialize, Type)]
pub struct SpotsReply {
    pub spots: Vec<Spot>,
    #[serde(default)]
    pub layers: Vec<FillSettings>,
}

// `spots_fill`'s reply
#[derive(Serialize, Deserialize, Type)]
pub struct SpotsFillReply {
    pub fill: FillSettings,
}

// where a new spot copies from
#[derive(Serialize, Deserialize, Type)]
pub struct SpotSource {
    pub sx: Number,
    pub sy: Number,
}

fn zero_number() -> Number { Number::from(0) }

// Upright's fit of rotate and perspective
#[derive(Serialize, Deserialize, Type)]
pub struct UprightReply {
    pub rotation: Number,
    pub lensshift_v: Number,
    pub lensshift_h: Number,
    #[serde(default = "zero_number")]
    pub shear: Number,
    // the mode the fit settled on, in the engine's words
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<String>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct CheckerReply {
    pub radius: Option<Number>,
    pub ratio: Option<Number>,
    pub centers: Option<Vec<Number>>,
    pub report: Option<Vec<Number>>,
    pub fields: Option<BTreeMap<String, Number>>,
    pub normalization_unavailable: Option<String>,
}

// `colormapping_acquire`: the clusters found. mean and var are a, b pairs
// for the five slots, weight one per slot (the first n are used)
#[derive(Serialize, Deserialize, Type)]
pub struct ColormappingClusters {
    pub hash: Number,
    pub n: i64,
    pub mean: Vec<Number>,
    pub var: Vec<Number>,
    pub weight: Vec<Number>,
}

// `depth`'s map: `data` 0 (nearest) to 255 by rows
#[derive(Serialize, Deserialize, Type)]
pub struct DepthMap {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u16>,
}

// a GPU execution provider AI can use, with its devices
#[derive(Serialize, Deserialize, Type)]
pub struct AccelProvider {
    pub id: String,
    pub name: String,
    pub devices: Vec<AccelDevice>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct AccelDevice {
    pub id: i64,
    pub name: String,
}

#[derive(Deserialize)]
pub struct AiAccelReply {
    pub providers: Vec<AccelProvider>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct FontFace {
    pub name: String,
    pub weight: u32,
    pub italic: bool,
}

#[derive(Serialize, Deserialize, Type)]
pub struct FontFamily {
    pub name: String,
    pub faces: Vec<FontFace>,
}

#[derive(Deserialize)]
pub struct FontsReply {
    pub families: Vec<FontFamily>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct Lens {
    pub name: String,
    pub maker: String,
    pub hash: i64,
    // listed only for other mounts: used with a generic camera of the same crop factor
    pub other: bool,
}

// the lenses Lens Corrections can use, the one matched from EXIF (`auto`,
// empty for none), whether the database has a profile for it on this camera
// (`profile`) and the index picked
#[derive(Serialize, Deserialize, Type)]
pub struct LensMenu {
    pub auto: String,
    pub profile: bool,
    pub pick: i64,
    pub lenses: Vec<Lens>,
    // the generic camera Other mounts lenses use, empty for none
    pub generic: String,
}

// a camera white balance preset: its menu value, and the finetune range
#[derive(Serialize, Deserialize, Type)]
pub struct WbPreset {
    pub name: String,
    pub value: i64,
    pub tune_min: i64,
    pub tune_max: i64,
    pub tune_default: i64,
}

#[derive(Serialize, Deserialize, Type)]
pub struct WbPresets {
    pub presets: Vec<WbPreset>,
}

// a file a card's chooser lists: its path or name as the module stores it,
// the label shown for it (a marker's "name (ext)"; none for a LUT) and the
// hash the engine's `lut_file` and `wm_marker` fields take
#[derive(Serialize, Deserialize, Type)]
pub struct ChosenFile {
    pub path: String,
    #[serde(default)]
    pub label: Option<String>,
    pub hash: f64,
}

// `lut_files`: the LUT folder (empty when not set), the instance's file (or
// the one just picked) with its hash and whether it exists, and the files in
// its folder
#[derive(Serialize, Deserialize, Type)]
pub struct LutFiles {
    pub folder: String,
    pub current: String,
    pub current_hash: f64,
    pub exists: bool,
    pub files: Vec<ChosenFile>,
}

// `watermarks`: the markers of the data folder and the user's, and those two
// folders
#[derive(Serialize, Deserialize, Type)]
pub struct Watermarks {
    pub markers: Vec<ChosenFile>,
    pub dirs: Vec<String>,
}

// `rasterfile_info` / `rasterfile_import` / `rasterfile_clear`: the raster
// mask source attached to an External raster masks instance
#[derive(Serialize, Deserialize, Type)]
pub struct RasterfileInfo {
    pub has_source: bool,
    pub kind: String,
    pub entry: String,
    pub width: i64,
    pub height: i64,
    pub bpc: i64,
    pub producer: String,
    pub present: bool,
    pub folder_file: String,
}

// `look`'s reply: the look in use, by name
#[derive(Deserialize)]
pub struct LookReply {
    pub look: Option<String>,
}

// an AgX preset found in darktable's data.db or a file, its parameters by
// field name
#[derive(Serialize, Deserialize, Type)]
pub struct FoundPreset {
    pub name: String,
    pub params: BTreeMap<String, Number>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct AgxPresetsReply {
    pub presets: Vec<FoundPreset>,
}

// an AgX preset the user loaded into the Profile menu (agx-profiles.json)
#[derive(Serialize, Deserialize, Type)]
pub struct AgxProfile {
    pub value: i64,
    pub label: String,
    pub params: BTreeMap<String, Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted: Option<bool>,
    // the name of the preset in Immage's own presets this entry follows;
    // none for one loaded from darktable or a file
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset: Option<String>,
}

// a film or paper of the spektrafilm data pack
#[derive(Serialize, Deserialize, Type)]
pub struct FilmStock {
    pub hash: i64,
    pub stock: String,
    pub name: String,
    pub printing: bool,
    pub positive: bool,
    pub bw: bool,
    pub target_print: String,
    pub dev_times: Vec<Number>,
}

// the pack in use. the engine names its LUT only when it found the pack in
// its own list of them
#[derive(Serialize, Deserialize, Type)]
pub struct FilmPack {
    pub dir: String,
    #[serde(default)]
    pub lut_id: String,
    #[serde(default)]
    pub lut_hash: i64,
    #[serde(default)]
    pub hand_installed: bool,
}

#[derive(Serialize, Deserialize, Type)]
pub struct FilmStocks {
    pub pack: Option<FilmPack>,
    pub stocks: Vec<FilmStock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shipped_presets: Option<bool>,
    // the pack new edits get, with its stocks when darktable did not publish it
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_pack: Option<FilmPackIdentity>,
}

// `spektra_packs`: the installed packs (engine/film.c). `folder` is where
// they are kept, `chosen` the pack picked for new edits ("" is darktable's
// own choice), `current` the one they get
#[derive(Serialize, Deserialize, Type)]
pub struct FilmPacks {
    pub folder: String,
    pub chosen: String,
    pub current: Option<FilmPackIdentity>,
    pub packs: Vec<InstalledFilmPack>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct FilmPackIdentity {
    pub dir: String,
    pub pack_hash: i64,
    pub lut_hash: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stocks: Option<Vec<String>>,
}

// `added`: Immage installed it, and can remove it; `extra`: not one of
// darktable's; `stocks`: its films and papers
#[derive(Serialize, Deserialize, Type)]
pub struct InstalledFilmPack {
    pub id: String,
    pub dir: String,
    pub added: bool,
    pub extra: bool,
    pub current: bool,
    pub stocks: Vec<String>,
}

#[derive(Serialize, Deserialize, Type, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum FetchState {
    Idle,
    Running,
    Done,
    Failed,
}

// the pack's download: idle, running, done or failed; `progress` 0-1, or -1
// when unknown; `started` answers a start
#[derive(Serialize, Deserialize, Type)]
pub struct FilmFetch {
    pub state: FetchState,
    pub message: String,
    pub progress: Number,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub available_version: Option<String>,
}

// `module_schema`'s reply: what darktable's introspection says of a module
// (see session_module_schema in engine/session.c)
#[derive(Serialize, Deserialize, Type)]
pub struct ModuleSchema {
    pub op: String,
    pub name: String,
    pub version: i64,
    pub params_size: i64,
    pub groups: Vec<String>,
    pub flags: SchemaFlags,
    pub fields: Vec<SchemaField>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct SchemaFlags {
    pub one_instance: bool,
    pub deprecated: bool,
    pub hidden: bool,
    pub supports_blending: bool,
    pub no_masks: bool,
    pub no_history: bool,
    pub no_switch: bool,
}

// a leaf of a module's params, by the path `set` and `get` take. a scalar has
// `min`, `max` (none: unbounded) and `default`, an enum its `values`; an
// array (`type` "array", or "string" for characters) gives its `dims` and
// `element` type, and for structs the `members` of one element by relative path
#[derive(Serialize, Deserialize, Type)]
pub struct SchemaField {
    pub path: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub min: Option<Number>,
    #[serde(default)]
    pub max: Option<Number>,
    #[serde(default)]
    pub default: Option<Number>,
    #[serde(default)]
    pub enum_type: Option<String>,
    #[serde(default)]
    pub values: Option<Vec<SchemaEnumValue>>,
    #[serde(default)]
    pub dims: Option<Vec<i64>>,
    #[serde(default)]
    pub element: Option<String>,
    #[serde(default)]
    pub defaults: Option<Vec<Option<Number>>>,
    // arrays of up to 64 structs: one object per element, row-major, of the
    // number members' defaults keyed by their relative paths
    #[serde(default)]
    pub member_defaults: Option<Vec<std::collections::BTreeMap<String, Option<Number>>>>,
    #[serde(default)]
    pub members: Option<Vec<SchemaField>>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct SchemaEnumValue {
    pub name: String,
    pub value: i64,
    #[serde(default)]
    pub description: Option<String>,
}

// `instances`' reply, which the page gets as the list
#[derive(Deserialize)]
pub struct InstancesReply {
    pub instances: Vec<Instance>,
}

// one instance of a module in the open photo's pipe, in pipe order.
// `priority` addresses it in `set_params` and `get_params` ("op@N"); `owner`
// is the Immage tool that manages it ("mask", "shared" or "look"), none for
// the user's own
#[derive(Serialize, Deserialize, Type)]
pub struct Instance {
    pub op: String,
    pub priority: i64,
    pub name: String,
    pub hand_edited: bool,
    // what darktable's header shows after the module's name: `name`, else
    // darktable's own label (a matching preset's, or the instance's number)
    pub label: String,
    pub enabled: bool,
    pub default_enabled: bool,
    // its settings or switch differ from darktable's defaults for this photo
    pub changed: bool,
    // darktable's copy of history takes it (not per-camera, hidden or deprecated)
    pub copyable: bool,
    // it has a drawn mask, whose shapes belong to this photo
    pub masked: bool,
    // false when darktable hides the module's switch: it cannot apply to
    // this photo, or must stay on
    pub switchable: bool,
    // the photo's history (to its end) changes this instance
    pub in_history: bool,
    pub iop_order: i64,
    pub owner: Option<String>,
    #[serde(default)]
    pub mask: Option<String>,
}

// `instance`'s reply: the instance acted on (a new one's priority), and the
// instance list after the action
#[derive(Serialize, Deserialize, Type)]
pub struct InstanceReply {
    pub priority: i64,
    pub instances: Vec<Instance>,
}

// one module of the open photo's pipe in order; `lo`..`hi` are the inclusive
// indices it may move to; `locked` is "owner" (an Immage tool keeps it in
// place) or "pipe" (darktable will not move it)
#[derive(Serialize, Deserialize, Type)]
pub struct OrderModule {
    pub op: String,
    pub priority: i64,
    pub name: String,
    pub label: String,
    pub enabled: bool,
    pub iop_order: i64,
    pub owner: Option<String>,
    pub lo: i64,
    pub hi: i64,
    pub locked: Option<String>,
}

// `order_info`'s reply: every module of the pipe in order
#[derive(Serialize, Deserialize, Type)]
pub struct OrderInfoReply {
    pub modules: Vec<OrderModule>,
}

// `order`'s reply: the instance list and the pipe order after the change
#[derive(Serialize, Deserialize, Type)]
pub struct OrderReply {
    pub instances: Vec<Instance>,
    pub modules: Vec<OrderModule>,
}

// one entry of `order`'s request: an instance (`op@priority`) and its new position
#[derive(Serialize, Deserialize, Type)]
pub struct OrderEntry {
    pub op: String,
    pub priority: i64,
}

// `presets`' reply: darktable's preset menu for one instance, in its order.
// `name` keeps the "|" levels of its submenus; `builtin` is darktable's own
// (write-protected), `applicable` false for a preset of another module
// version, `active` when the instance's settings match it
#[derive(Serialize, Deserialize, Type)]
pub struct PresetsReply {
    pub presets: Vec<DtPreset>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct DtPreset {
    pub op: Option<String>,
    pub name: String,
    pub version: i64,
    pub description: String,
    pub builtin: bool,
    pub applicable: bool,
    pub active: bool,
}

#[derive(Serialize, Deserialize, Type, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum LiquifyNodeKind {
    Move,
    Line,
    Curve,
}

#[derive(Serialize, Deserialize, Type)]
pub struct LiquifyNode {
    #[serde(rename = "type")]
    pub kind: LiquifyNodeKind,
    pub node_type: i32,
    pub point: (Number, Number),
    pub strength: (Number, Number),
    pub radius: (Number, Number),
    pub ctrl1: (Number, Number),
    pub ctrl2: (Number, Number),
    pub control1: Number,
    pub control2: Number,
    pub warp_type: i32,
}

#[derive(Serialize, Deserialize, Type)]
pub struct LiquifyState {
    pub priority: i32,
    pub enabled: bool,
    pub max_nodes: u32,
    pub node_count: u32,
    pub paths: Vec<Vec<LiquifyNode>>,
}
