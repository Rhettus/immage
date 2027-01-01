// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// request and reply types of the open-photo commands (open, edits, history,
// render, preview, sampling), typed in bindings.rs. a reply type here is what
// the engine's JSON is read into; tests/engine-replies holds real replies
// that bindings.rs's tests read into them
use serde::{Deserialize, Serialize};
use serde_json::{json, Number, Value};
use specta::Type;
use std::collections::BTreeMap;

// `open`'s reply
#[derive(Serialize, Deserialize, Type)]
pub struct OpenReply {
    pub imgid: i64,
    pub sensor_width: u32,
    pub sensor_height: u32,
    pub orientation: i64,
    // the look applied on opening, as a path
    pub look: Option<String>,
    pub look_amount: Number,
    pub edited: bool,
    pub raw: bool,
    // small pictures of it come from a reduced copy of the raw
    #[serde(default)]
    pub reduced: bool,
    // display-referred, already tone-mapped file (JPEG, SDR PNG/TIFF/WebP/HEIC)
    #[serde(default)]
    pub ldr: bool,
    // "bayer", "xtrans", "bayer4" or "mono" for a raw, else none: which
    // demosaic methods apply
    pub sensor: Option<String>,
    // a photo with no history yet, whose defaults are its baseline
    pub fresh: bool,
    // opened for its edit alone, with no raw decoded and no pipe: only
    // params, looks and saves are served (`open_image`'s `edit_only`)
    #[serde(default)]
    pub pipeless: bool,
}

// an item of the image's darktable history, as darktable's history module
// names it. `priority` picks the instance; `fixed` ones have no switch in
// darktable, and `masked` ones are the Masks panel's. the new-photo rows
// the page adds have none of these
#[derive(Serialize, Deserialize, Type, Clone)]
pub struct HistoryItem {
    pub op: String,
    pub name: String,
    pub label: Option<String>,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fixed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub masked: Option<bool>,
}

// `history`'s reply: the page gets the items
#[derive(Deserialize)]
pub struct HistoryReply {
    pub items: Vec<HistoryItem>,
}

// an instance's whole state as the engine's `module_state` gives it, for
// undoing the History panel's switches
#[derive(Serialize, Deserialize, Type)]
pub struct ModuleState {
    pub enabled: bool,
    // darktable's parameter blobs, base64
    pub params: String,
    pub blend: Option<String>,
}

// a removal made or undone in place: the module's raw state after it, and the
// parameters the job started from (`was`, "" when the photo had none), so the
// page restores `state` only on a photo that still has them
#[derive(Serialize, Deserialize, Type)]
pub struct RemoveInplaceReply {
    pub was: String,
    pub state: ModuleState,
    pub count: u32,
}

// a state to put an instance back to: one an earlier reply gave, or the
// string "opened" for the state it had when the photo opened
#[derive(Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum Restore {
    Named(String),
    State(ModuleState),
}

// the state before and after
#[derive(Serialize, Deserialize, Type)]
pub struct ModuleStateReply {
    pub was: ModuleState,
    pub now: ModuleState,
}

// `get`'s reply: the fields asked of each module. the page asks by field
// name, and darktable's parameters are numbers
#[derive(Serialize, Deserialize, Type)]
pub struct GetReply {
    pub modules: BTreeMap<String, ModuleInfo>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct NoiseProfile {
    pub name: String,
    pub automatic: bool,
    pub iso: i32,
    pub exif_iso: i32,
    pub shift: i32,
    pub coefficients: BTreeMap<String, Number>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ModuleInfo {
    pub enabled: bool,
    pub default_enabled: bool,
    pub params: BTreeMap<String, Number>,
    pub defaults: BTreeMap<String, Number>,
    pub noise_profiles: Option<Vec<NoiseProfile>>,
    pub filmic_curve: Option<Vec<Number>>,
    pub filmic_mapping: Option<Vec<Number>>,
    pub filmic_saturation: Option<Vec<Number>>,
    pub filmic_ranges: Option<Vec<Number>>,
    pub filmic_curve_info: Option<Vec<Number>>,
    pub agx_curve: Option<Vec<Number>>,
    pub agx_curve_info: Option<BTreeMap<String, Number>>,
    pub agx_read_exposure: Option<BTreeMap<String, Number>>,
}

// a mask's refinement, as darktable's blend parameters hold it: feather and
// blur radii in pixels, detail and contrast -1 to 1
#[derive(Serialize, Deserialize, Type)]
pub struct Refine {
    pub feather: Number,
    pub blur: Number,
    pub detail: Number,
    pub contrast: Number,
}

// a module's edit: its parameters by field name, sent to `set`. `instance`
// names a mask's own instance of the module, and `mask` gives it that mask
// (with `invert`, `opacity` 0-100 and `refine`); `after` and `before` place a
// new instance; `priority`, as `instances` lists it, names an existing one
// (not with `instance`)
#[derive(Serialize, Deserialize, Type)]
pub struct ModuleEdit {
    pub op: String,
    pub params: BTreeMap<String, Number>,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchored: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub priority: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invert: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refine: Option<Refine>,
}

impl ModuleEdit {
    // the engine's `set` request. a mask's adjustments (`invert`, `opacity`,
    // `refine`) go only with a mask. a render's edits carry it too: Mood's
    // light names its subject's mask in the edit (manifest.ts, moodMaps), and
    // without it the light would run on the whole photo in the editor
    pub fn request(&self) -> Value {
        let mut req = json!({ "cmd": "set", "op": self.op, "params": self.params, "enabled": self.enabled });
        for (key, value) in [("after", &self.after), ("before", &self.before), ("instance", &self.instance)] {
            if let Some(v) = value {
                req[key] = json!(v);
            }
        }
        if let Some(anchored) = self.anchored {
            req["anchored"] = json!(anchored);
        }
        if let Some(p) = self.priority {
            req["priority"] = json!(p);
        }
        if let Some(mask) = &self.mask {
            req["mask"] = json!(mask);
            req["invert"] = json!(self.invert.unwrap_or(false));
            if let Some(o) = &self.opacity {
                req["opacity"] = json!(o);
            }
            if let Some(r) = &self.refine {
                req["refine"] = json!(r);
            }
        }
        req
    }
}

// the profiles darktable offers, as [name, id]
#[derive(Serialize, Deserialize, Type)]
pub struct ColorProfiles {
    pub input: Vec<(String, i64)>,
    pub working: Vec<(String, i64)>,
    // the menu id "Default for Photo" resolves to
    pub input_default: i64,
    pub working_default: i64,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ChannelStats {
    pub min: Number,
    pub mean: Number,
    pub max: Number,
}

// negadoctor's picker over the box, as red, green and blue
#[derive(Serialize, Deserialize, Type)]
pub struct PickerStats {
    pub min: [Number; 3],
    pub mean: [Number; 3],
    pub max: [Number; 3],
    // white balance's picker: the mean of a 4-color sensor's fourth channel
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fourth: Option<Number>,
}

// `sample`'s reply: the working-space values at a point or over a box, by
// channel name (the range masks' channels)
#[derive(Serialize, Deserialize, Type)]
pub struct SampleReply {
    pub luminance: Number,
    pub ev: Number,
    pub jz: Number,
    pub chroma: Number,
    pub hue: Number,
    #[serde(rename = "ucsHue", default)]
    pub ucs_hue: f64,
    pub channels: BTreeMap<String, ChannelStats>,
    // only at negadoctor's input
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picker: Option<PickerStats>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ExposurePickReply {
    pub input_lightness: Number,
    pub output_lightness: Number,
    pub exposure: Option<Number>,
    pub black: Option<Number>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ExposureInfoReply {
    pub highlight_bias: Number,
    pub computed_ec: Option<Number>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct MatchCameraReply {
    pub params: BTreeMap<String, Number>,
    // "jpeg", the file beside the raw, or "preview", the one inside it
    pub source: String,
    pub gray: bool,
    // the mean difference from the JPEG in Lab, under AgX's defaults and as fitted
    pub before: Number,
    pub after: Number,
}

#[derive(Serialize, Deserialize, Type)]
pub struct AgxAutoReply {
    pub black_ev: Number,
    pub white_ev: Number,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pivot_x: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pivot_y: Option<Number>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct MonochromePickReply {
    pub a: Number,
    pub b: Number,
    pub size: Number,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ProfilegammaAutoReply {
    pub grey_point: Number,
    pub shadows_range: Number,
    pub dynamic_range: Number,
}

// `save`'s reply: whether the photo now reads as edited (darktable's history
// hash)
#[derive(Serialize, Deserialize, Type)]
pub struct SaveReply {
    pub edited: bool,
}

// what Preferences adds to edited photos, as it reads on this one
#[derive(Serialize, Deserialize, Type)]
pub struct AutomaticMetadata {
    pub rights: String,
    pub creator: String,
    pub keywords: Vec<String>,
}

// what a reset does beyond the edit: `automatic` metadata does not keep a
// sidecar, `drop_metadata` deletes the sidecar with all it holds
#[derive(Serialize, Deserialize, Type)]
pub struct ResetOptions {
    pub automatic: AutomaticMetadata,
    pub drop_metadata: bool,
}

// `history_discard`'s reply: the metadata that went with the edit, the photo's
// keywords, and whether a sidecar asked to go had to stay (virtual copies)
#[derive(Serialize, Deserialize, Type)]
pub struct DiscardReply {
    pub edited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_changed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Map<String, serde_json::Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar_kept: Option<bool>,
}

// one photo's result of a paste batch's undo or redo
#[derive(Serialize, Deserialize, Type)]
pub struct PasteUpdate {
    pub imgid: i64,
    pub edited: bool,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lens_override: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata_changed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<serde_json::Map<String, serde_json::Value>>,
    // after a reset's undo or redo, which can change them
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub keywords: Option<Vec<String>>,
}

// `paste_batch`'s reply: a token after `begin`, the photos changed after
// `undo` and `redo`, nothing after the rest
#[derive(Serialize, Deserialize, Type)]
pub struct PasteBatchReply {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updates: Option<Vec<PasteUpdate>>,
}

// `snapshot`'s reply: `id` and `snap` after `take`, the photo restored after
// `restore`, the photo's snapshots after `list`, nothing after `delete`
#[derive(Serialize, Deserialize, Type)]
pub struct SnapshotReply {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    // the hidden photo that holds the snapshot's edit, to render it from
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snap: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imgid: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshots: Option<Vec<SnapshotEntry>>,
}

#[derive(Serialize, Deserialize, Type)]
pub struct SnapshotEntry {
    pub id: u64,
    pub snap: i64,
}

// the engine's reply to `render`, which goes into the frame's header. every
// field has a default: a missing one has always read as zero there
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct RenderReply {
    pub width: u64,
    pub height: u64,
    pub full_width: u64,
    pub full_height: u64,
    pub x: i64,
    pub y: i64,
    pub hash: String,
    pub kept: bool,
    pub process_ms: f64,
    pub write_ms: f64,
    pub output_ms: Option<OutputMs>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct OutputMs {
    pub allocate_ms: f64,
    pub convert_ms: f64,
    pub file_ms: f64,
    pub free_ms: f64,
}

// `preview`'s reply
#[derive(Deserialize, Default)]
#[serde(default)]
pub struct PreviewReply {
    pub width: u64,
    pub height: u64,
    // the open photo's id, which the assistant link checks (assistant_window.rs)
    pub imgid: i64,
}

#[derive(Serialize, Deserialize, Type)]
pub struct WaveletPreview {
    pub priority: u32,
    pub scale: u32,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ToneMaskPreview {
    pub imgid: i64,
    pub priority: i32,
    pub name: String,
}

#[derive(Serialize, Deserialize, Type)]
pub struct ColorMaskPreview {
    pub imgid: i64,
    pub priority: i32,
    pub name: String,
    pub mode: u32,
}

#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ColorBalanceMaskPreview {
    pub imgid: i64,
    pub priority: i32,
    pub name: String,
    pub mode: u32,
    pub checker1: [Number; 3],
    pub checker2: [Number; 3],
    pub checker_size: u32,
}

// the frame the page asks `render` for: the whole image fitted into
// width x height, or, with a scale (1.0 is 100%), the width x height window at
// (x, y) of the scaled image
#[derive(Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RenderRequest {
    pub width: u32,
    pub height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wavelet: Option<WaveletPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone_mask: Option<ToneMaskPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filmic_mask: Option<ToneMaskPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_mask: Option<ColorMaskPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_balance_mask: Option<ColorBalanceMaskPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colorzones_mask: Option<ColorMaskPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub satcurvergb_mask: Option<ToneMaskPreview>,
    // mode: 0 coarse, 1 medium, 2 fine, 3 the base detail level's low pass
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contrastntexture_mask: Option<ColorMaskPreview>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<Number>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<i64>,
    // ops left out of this frame
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skip: Option<Vec<String>>,
    // a drag's frame, on the engine's drag pipe
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<bool>,
    // Populate the drag pipe without exporting a display frame.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warmup: Option<bool>,
    // the idle whole-image base, on the engine's base pipe and the GPU
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<bool>,
    // a drag of a module before demosaic or one that moves pixels: the
    // engine may draw it from its reduced raw (session_drag_ready)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reduced: Option<bool>,
    // a RAW edit's quick frame, ahead of its sharp one: the engine declines
    // it ("no reduced raw") when the drag pipe would demosaic the full raw
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quick: Option<bool>,
    // a sharp frame on the full pipe that a newer edit may stop
    // (cancel_render): the one after a RAW edit's quick frame
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelable: Option<bool>,
    // the frame goes by shared memory under this id, with `token` naming the
    // file on Linux (sharedFrames.ts)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    // the hashes of frames the page holds: one that is the view's comes back
    // as a header alone
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub have: Option<Vec<String>>,
    // a move's module edits, sent ahead of the render under the same lock
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edits: Option<Vec<ModuleEdit>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diagnostic_request: Option<u64>,
}

// `rawoverexposed`'s reply
#[derive(Serialize, Deserialize, Type)]
pub struct RawOverexposedReply {
    pub enabled: bool,
    pub mode: i64,
    pub colorscheme: i64,
    pub threshold: f64,
    pub changed: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_edit() -> ModuleEdit {
        let mut params = BTreeMap::new();
        params.insert("exposure".into(), Number::from_f64(1.25).unwrap());
        ModuleEdit {
            op: "exposure".into(),
            params,
            enabled: true,
            after: Some("colorin".into()),
            before: Some("filmicrgb".into()),
            anchored: Some(true),
            instance: Some("sky".into()),
            priority: Some(3),
            mask: Some("mask-1".into()),
            invert: Some(true),
            opacity: Some(Number::from(80)),
            refine: Some(Refine {
                feather: Number::from(10),
                blur: Number::from(4),
                detail: Number::from_f64(0.5).unwrap(),
                contrast: Number::from_f64(-0.25).unwrap(),
            }),
        }
    }

    #[test]
    fn module_edit_request_includes_mask_and_placement_keys() {
        let req = sample_edit().request();
        assert_eq!(req["cmd"], "set");
        assert_eq!(req["op"], "exposure");
        assert_eq!(req["enabled"], true);
        assert_eq!(req["params"]["exposure"], 1.25);
        assert_eq!(req["after"], "colorin");
        assert_eq!(req["before"], "filmicrgb");
        assert_eq!(req["anchored"], true);
        assert_eq!(req["instance"], "sky");
        assert_eq!(req["priority"], 3);
        assert_eq!(req["mask"], "mask-1");
        assert_eq!(req["invert"], true);
        assert_eq!(req["opacity"], 80);
        assert_eq!(req["refine"]["feather"], 10);
        assert_eq!(req["refine"]["blur"], 4);
        assert_eq!(req["refine"]["detail"], 0.5);
        assert_eq!(req["refine"]["contrast"], -0.25);
    }

    #[test]
    fn module_edit_request_drops_mask_adjustments_without_mask_and_defaults_invert() {
        let mut without_mask = sample_edit();
        without_mask.mask = None;
        let req = without_mask.request();
        assert!(req.get("mask").is_none());
        assert!(req.get("invert").is_none());
        assert!(req.get("opacity").is_none());
        assert!(req.get("refine").is_none());

        let mut default_invert = sample_edit();
        default_invert.after = None;
        default_invert.before = None;
        default_invert.anchored = None;
        default_invert.instance = None;
        default_invert.priority = None;
        default_invert.invert = None;
        default_invert.opacity = None;
        default_invert.refine = None;
        let req = default_invert.request();
        assert!(req.get("after").is_none());
        assert!(req.get("before").is_none());
        assert!(req.get("anchored").is_none());
        assert!(req.get("instance").is_none());
        assert!(req.get("priority").is_none());
        assert_eq!(req["mask"], "mask-1");
        assert_eq!(req["invert"], false);
        assert!(req.get("opacity").is_none());
        assert!(req.get("refine").is_none());
    }
}
