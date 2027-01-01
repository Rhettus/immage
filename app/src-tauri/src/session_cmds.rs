// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::Instant;
use crate::typed_session::{ExposurePickReply, ExposureInfoReply, AgxAutoReply, MatchCameraReply, MonochromePickReply, ProfilegammaAutoReply, ColorProfiles, GetReply, PasteBatchReply, DiscardReply, SnapshotReply, PreviewReply, RawOverexposedReply, RenderReply, RenderRequest, ResetOptions, SampleReply, SaveReply, HistoryItem, HistoryReply, ModuleEdit, ModuleStateReply, OpenReply, Restore};
use tauri::{ipc::Response, AppHandle, Manager, State};
use crate::AppState;
use crate::bindings;
use crate::frame_output;

// commands are async so a render runs off the main thread

// The refresh reads the search cache (its connection mutex) and takes the
// queue's mutex, which a reconcile or analysis publication can hold, so the
// reply never waits for it: it runs unawaited on the blocking pool, after the
// engine has answered, holding no lock of the caller. The snapshot is taken
// when this task runs, so its state is equal to or newer than the engine's
// call. If the task runs late, after a save, it sees post-save state and the
// same key as the save's own refresh, so the queue's dedupe stays right either
// way; finish_analysis_metadata's compare-and-set still guards publication.
fn queue_refresh_off_thread(app: AppHandle, photo: crate::library_ids::Photo) {
    tauri::async_runtime::spawn_blocking(move || {
        crate::library_cmds::queue_search_metadata_refresh(&app.state::<AppState>(), photo);
    });
}

// `edit_only`, for a batch paste onto a photo already edited: its history
// and params with no raw decoded and no pipe (session.c, _open_edit_only).
// "decoded" when the engine still holds the record an earlier decode made,
// "any" also from the library's record alone; a new photo opens as usual
#[tauri::command]
#[specta::specta]
pub(crate) async fn open_image(state: State<'_, AppState>, path: String, imgid: Option<i64>,
                               edit_only: Option<String>) -> Result<OpenReply, String> {
    if crate::typed_library::video_candidate(std::path::Path::new(&path)) {
        return Err("This command requires a photo".into());
    }
    let mut req = json!({ "cmd": "open", "path": path, "imgid": imgid.unwrap_or(-1) });
    match edit_only.as_deref() {
        None => {}
        Some(mode @ ("decoded" | "any")) => {
            req["pipe"] = json!("none");
            req["needs_decoded"] = json!(mode == "decoded");
        }
        Some(other) => return Err(format!("open_image: unknown edit_only '{other}'")),
    }
    let reply = state.request("open_image", req)?;
    serde_json::from_value(reply).map_err(|e| format!("open: unexpected reply: {e}"))
}

// close the open photo in the engine so commands that refuse an open photo
// (history_discard) or paths that leave no photo open (closePhoto) do not see
// a stale session. idempotent when nothing is open
#[tauri::command]
#[specta::specta]
pub(crate) async fn close_image(state: State<'_, AppState>) -> Result<(), String> {
    match state.request("close_image", json!({ "cmd": "close" })) {
        Ok(_) => Ok(()),
        Err(e) if e == "no image open" => Ok(()),
        Err(e) => Err(e),
    }
}

// the open image's darktable history, oldest first; `saved`, as the last
// save stored it, compressed
#[tauri::command]
#[specta::specta]
pub(crate) async fn history(state: State<'_, AppState>, saved: Option<bool>) -> Result<Vec<HistoryItem>, String> {
    let reply = state.request("history", json!({ "cmd": "history", "saved": saved.unwrap_or(false) }))?;
    let reply: HistoryReply = serde_json::from_value(reply).map_err(|e| format!("history: unexpected reply: {e}"))?;
    Ok(reply.items)
}

// the History panel's switch and delete for one instance in the history:
// `enabled` switches it, `reset` puts it back to darktable's defaults,
// `restore` to a state an earlier reply gave. replies the state before and
// after, `was` and `now`
#[tauri::command]
#[specta::specta]
pub(crate) async fn module_state(
    state: State<'_, AppState>,
    op: String,
    priority: i64,
    enabled: Option<bool>,
    reset: Option<bool>,
    restore: Option<Restore>,
    preset: Option<String>,
) -> Result<ModuleStateReply, String> {
    let mut req = json!({ "cmd": "module_state", "op": op, "priority": priority, "reset": reset.unwrap_or(false) });
    if let Some(e) = enabled {
        req["enabled"] = json!(e);
    }
    if let Some(r) = restore {
        req["restore"] = json!(r);
    }
    if let Some(p) = preset {
        req["preset"] = json!(p);
    }
    let reply = state.request("module_state", req)?;
    serde_json::from_value(reply).map_err(|e| format!("module_state: unexpected reply: {e}"))
}

// the fields ({ op: [field] }) of these modules' instances
#[tauri::command]
#[specta::specta]
pub(crate) async fn get_params(state: State<'_, AppState>, modules: std::collections::BTreeMap<String, Vec<String>>) -> Result<GetReply, String> {
    let reply = state.request("get_params", json!({ "cmd": "get", "modules": modules }))?;
    serde_json::from_value(reply).map_err(|e| format!("get: unexpected reply: {e}"))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn set_params(state: State<'_, AppState>, edit: ModuleEdit) -> Result<(), String> {
    state.request("set_params", edit.request()).map(|_| ())
}

// the working-space values at a point of the shown image, or over a box of
// it [x0, y0, x1, y1], for range masks; with `stage` "negadoctor", at
// negadoctor's input, for the Negative panel's pickers
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn sample(state: State<'_, AppState>, x: serde_json::Number, y: serde_json::Number,
                           area: Option<Vec<serde_json::Number>>, stage: Option<String>,
                           layer: Option<u32>, mask: Option<String>) -> Result<SampleReply, String> {
    let mut req = json!({ "cmd": "sample", "x": x, "y": y, "box": area, "stage": stage, "layer": layer.unwrap_or(0) });
    if let Some(m) = mask {
        req["mask"] = json!(m);
    }
    let reply = state.request("sample", req)?;
    serde_json::from_value(reply).map_err(|e| format!("sample: unexpected reply: {e}"))
}

// Input and working profiles supported by the pinned darktable engine.
#[tauri::command]
#[specta::specta]
pub(crate) async fn color_profiles(state: State<'_, AppState>) -> Result<ColorProfiles, String> {
    let reply = state.request("color_profiles", json!({ "cmd": "color_profiles" }))?;
    serde_json::from_value(reply).map_err(|e| format!("color_profiles: unexpected reply: {e}"))
}

// black and white relative exposure for AgX, as darktable's "auto tune
// levels" picker finds them over the photo
#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_auto(state: State<'_, AppState>) -> Result<AgxAutoReply, String> {
    let reply = state.request("agx_auto", json!({ "cmd": "agx_auto" }))?;
    serde_json::from_value(reply).map_err(|e| format!("agx_auto: unexpected reply: {e}"))
}

// AgX's settings `fields` fitted to the open photo's camera JPEG, the file
// beside it or its embedded preview. `exposure` is the exposure module as the
// app starts a photo. a second or two: the engine reads the raw once more
#[tauri::command]
#[specta::specta]
pub(crate) async fn match_camera(state: State<'_, AppState>, imgid: i64, path: String, exposure: BTreeMap<String, serde_json::Number>,
                                 fields: Vec<String>, epoch: Option<u64>) -> Result<MatchCameraReply, String> {
    // numbered with the bases, so cancel_base stops it when the photo is left:
    // before the wait for the drive, or one made meanwhile would miss it
    let id = state.base_cancel.next_id();
    let check = path.clone();
    let answering = tauri::async_runtime::spawn_blocking(move || crate::volumes::answering(Path::new(&check)))
        .await
        .map_err(|e| e.to_string())?;
    if !answering {
        return Err(format!("the folder for {path} is not answering"));
    }
    let req = json!({ "cmd": "match_camera", "imgid": imgid, "exposure": exposure, "fields": fields, "id": id });
    state.request_in_epoch("match_camera", req, epoch, |reply|
        serde_json::from_value(reply).map_err(|e| format!("match_camera: unexpected reply: {e}")))
}

// what a match is made from, to tell later whether it changed: the size and
// time of the raw and of each JPEG beside it (match.c, _beside). none when the
// drive is not answering or the raw is gone
#[tauri::command]
#[specta::specta]
pub(crate) async fn match_stamp(path: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = Path::new(&path);
        if !crate::volumes::answering(raw) {
            return None;
        }
        let stamp = |p: &Path| {
            let m = std::fs::metadata(p).ok()?;
            let at = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
            Some(format!("{}:{}", m.len(), at.as_nanos()))
        };
        let mut all = stamp(raw)?;
        for ext in ["JPG", "jpg", "JPEG", "jpeg", "Jpg"] {
            all.push('|');
            all.push_str(&stamp(&raw.with_extension(ext)).unwrap_or_default());
        }
        Some(all)
    })
    .await
    .ok()
    .flatten()
}

// Sample the enabled AgX instance in the current editor's pipe.
#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_auto_instance(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, epoch: u64) -> Result<AgxAutoReply, String> {
    let req = json!({ "cmd": "agx_auto", "imgid": imgid, "priority": priority, "name": name });
    state.request_in_epoch("agx_auto_instance", req, Some(epoch), |reply|
        serde_json::from_value(reply).map_err(|e| format!("agx_auto: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn exposure_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                               name: String, target_lightness: serde_json::Number, area: [serde_json::Number; 4], epoch: u64) -> Result<ExposurePickReply, String> {
    let req = json!({ "cmd": "exposure_pick", "imgid": imgid, "priority": priority, "name": name,
                      "target_lightness": target_lightness, "box": area });
    state.request_in_epoch("exposure_pick", req, Some(epoch), |reply|
        serde_json::from_value(reply).map_err(|e| format!("exposure_pick: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn exposure_info(state: State<'_, AppState>, imgid: i64, priority: i32,
                               name: String, epoch: u64) -> Result<ExposureInfoReply, String> {
    let req = json!({ "cmd": "exposure_info", "imgid": imgid, "priority": priority, "name": name });
    state.request_in_epoch("exposure_info", req, Some(epoch), |reply|
        serde_json::from_value(reply).map_err(|e| format!("exposure_info: unexpected reply: {e}")))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn rgblevels_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
    name: String, channel: i32, mode: i32, area: Option<[serde_json::Number; 4]>, epoch: u64)
    -> Result<std::collections::BTreeMap<String, serde_json::Number>, String> {
    let mut req = json!({ "cmd": "rgblevels_pick", "imgid": imgid, "priority": priority, "name": name,
        "channel": channel, "mode": mode });
    if let Some(area) = area { req["box"] = json!(area); }
    state.request_in_epoch("rgblevels_pick", req, Some(epoch), |reply| {
        let mut values = std::collections::BTreeMap::new();
        for c in 0..3 {
            for k in 0..3 {
                let key = format!("levels[{c}][{k}]");
                if let Some(value) = reply[&key].as_number() { values.insert(key, value.clone()); }
            }
        }
        if values.len() != 3 { return Err("rgblevels_pick: invalid levels".into()); }
        Ok(values)
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn filmic_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                               name: String, mode: i32, area: Option<[serde_json::Number; 4]>, epoch: u64)
                               -> Result<std::collections::BTreeMap<String, serde_json::Number>, String> {
    let mut req = json!({ "cmd": "filmic_pick", "imgid": imgid, "priority": priority, "name": name, "mode": mode });
    if let Some(area) = area { req["box"] = json!(area); }
    state.request_in_epoch("filmic_pick", req, Some(epoch), |reply| {
        let mut values = std::collections::BTreeMap::new();
        for key in ["grey_point_source", "black_point_source", "white_point_source", "output_power"] {
            values.insert(key.to_string(), reply[key].as_number().cloned().ok_or_else(|| format!("filmic_pick: missing {key}"))?);
        }
        Ok(values)
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                            name: String, pivot: bool, area: [serde_json::Number; 4], epoch: u64) -> Result<AgxAutoReply, String> {
    let req = json!({ "cmd": "agx_pick", "imgid": imgid, "priority": priority, "name": name, "pivot": pivot, "box": area });
    state.request_in_epoch("agx_pick", req, Some(epoch), |reply|
        serde_json::from_value(reply).map_err(|e| format!("agx_pick: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn toneequal_auto(state: State<'_, AppState>, imgid: i64, priority: i32,
                                  name: String, action: String, epoch: u64) -> Result<serde_json::Number, String> {
    let req = json!({ "cmd": "toneequal_auto", "imgid": imgid, "priority": priority,
                      "name": name, "action": action });
    state.request_in_epoch("toneequal_auto", req, Some(epoch), |reply|
        reply["value"].as_number().cloned().ok_or_else(|| "toneequal_auto: unexpected reply".into()))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn toneequal_histogram(state: State<'_, AppState>, imgid: i64, priority: i32,
                                       name: String, epoch: u64) -> Result<Vec<u32>, String> {
    let req = json!({ "cmd": "toneequal_auto", "imgid": imgid, "priority": priority,
                      "name": name, "action": "histogram" });
    state.request_in_epoch("toneequal_histogram", req, Some(epoch), |mut reply|
        serde_json::from_value(reply["bins"].take()).map_err(|e| format!("toneequal_histogram: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn profilegamma_auto(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, epoch: u64) -> Result<ProfilegammaAutoReply, String> {
    let req = json!({ "cmd": "profilegamma_auto", "imgid": imgid, "priority": priority, "name": name });
    state.request_in_epoch("profilegamma_auto", req, Some(epoch), |reply|
        serde_json::from_value(reply).map_err(|e| format!("profilegamma_auto: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn profilegamma_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, field: String, area: [serde_json::Number; 4],
                                     epoch: u64) -> Result<serde_json::Number, String> {
    let req = json!({ "cmd": "profilegamma_pick", "imgid": imgid, "priority": priority,
                      "name": name, "field": field, "box": area });
    state.request_in_epoch("profilegamma_pick", req, Some(epoch), |reply|
        reply["value"].as_number().cloned().ok_or_else(|| "profilegamma_pick: unexpected reply".into()))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorequal_hue_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                       name: String, area: [serde_json::Number; 4],
                                       epoch: u64) -> Result<Option<[serde_json::Number; 3]>, String> {
    let req = json!({ "cmd": "colorequal_hue_pick", "imgid": imgid, "priority": priority,
                      "name": name, "box": area });
    state.request_in_epoch("colorequal_hue_pick", req, Some(epoch), |reply|
        serde_json::from_value(reply["hue"].clone())
            .map_err(|e| format!("colorequal_hue_pick: unexpected reply: {e}")))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn colorbalance_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, field: String, sample_hue: bool,
                                     area: [serde_json::Number; 4], epoch: u64)
                                     -> Result<std::collections::HashMap<String, serde_json::Number>, String> {
    let req = json!({ "cmd": "colorbalance_pick", "imgid": imgid, "priority": priority,
                      "name": name, "field": field, "sample_hue": sample_hue, "box": area });
    state.request_in_epoch("colorbalance_pick", req, Some(epoch), |reply|
        serde_json::from_value(reply["edit"].clone())
            .map_err(|e| format!("colorbalance_pick: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorequal_white_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                         name: String, area: [serde_json::Number; 4],
                                         epoch: u64) -> Result<serde_json::Number, String> {
    let req = json!({ "cmd": "colorequal_white_pick", "imgid": imgid, "priority": priority,
                      "name": name, "box": area });
    state.request_in_epoch("colorequal_white_pick", req, Some(epoch), |reply|
        reply["value"].as_number().cloned().ok_or_else(|| "colorequal_white_pick: unexpected reply".into()))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn monochrome_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                    name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<MonochromePickReply, String> {
    let req = json!({ "cmd": "monochrome_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("monochrome_pick", req, Some(epoch), |reply|
        serde_json::from_value(reply).map_err(|e| format!("monochrome_pick: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorharmonizer_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                         name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<serde_json::Number, String> {
    let req = json!({ "cmd": "colorharmonizer_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("colorharmonizer_pick", req, Some(epoch), |reply|
        reply["hue"].as_number().cloned().ok_or_else(|| "colorharmonizer_pick: unexpected reply".into()))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorharmonizer_auto(state: State<'_, AppState>, imgid: i64, priority: i32,
                                         name: String, epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "colorharmonizer_auto", "imgid": imgid, "priority": priority, "name": name });
    state.request_in_epoch("colorharmonizer_auto", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn graduatednd_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "graduatednd_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("graduatednd_pick", req, Some(epoch), Ok)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn graduatednd_points(state: State<'_, AppState>, imgid: i64, priority: i32,
                                       name: String, mode: String,
                                       a: f64, b: f64, c: f64, d: f64, epoch: u64) -> Result<Value, String> {
    let req = if mode == "to_grad" {
        json!({ "cmd": "graduatednd_points", "imgid": imgid, "priority": priority, "name": name,
                "mode": "to_grad", "xa": a, "ya": b, "xb": c, "yb": d })
    } else {
        json!({ "cmd": "graduatednd_points", "imgid": imgid, "priority": priority, "name": name,
                "mode": "from_grad", "rotation": a, "offset": b })
    };
    state.request_in_epoch("graduatednd_points", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn channelmixerrgb_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                         name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "channelmixerrgb_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("channelmixerrgb_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn splittoning_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "splittoning_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("splittoning_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorize_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                  name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "colorize_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("colorize_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn borders_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                 name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "borders_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("borders_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn watermark_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                   name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "watermark_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("watermark_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorzones_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                    name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "colorzones_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("colorzones_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorchecker_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "colorchecker_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("colorchecker_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn colorbalance_lgg_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "colorbalance_lgg_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("colorbalance_lgg_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn satcurvergb_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                     name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "satcurvergb_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("satcurvergb_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn satcurvergb_histogram(state: State<'_, AppState>, imgid: i64, priority: i32,
                                          name: String, epoch: u64) -> Result<Vec<u32>, String> {
    let req = json!({ "cmd": "satcurvergb_histogram", "imgid": imgid, "priority": priority, "name": name });
    state.request_in_epoch("satcurvergb_histogram", req, Some(epoch), |mut reply|
        serde_json::from_value(reply["bins"].take()).map_err(|e| format!("satcurvergb_histogram: unexpected reply: {e}")))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tonecurve_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                   name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "tonecurve_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("tonecurve_pick", req, Some(epoch), Ok)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn rgbcurve_pick(state: State<'_, AppState>, imgid: i64, priority: i32,
                                  name: String, area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "rgbcurve_pick", "imgid": imgid, "priority": priority, "name": name, "box": area });
    state.request_in_epoch("rgbcurve_pick", req, Some(epoch), Ok)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn rgbcurve_set_values(state: State<'_, AppState>, imgid: i64, priority: i32,
                                        name: String, channel: i32, mode: i32,
                                        area: [serde_json::Number; 4], epoch: u64) -> Result<Value, String> {
    let req = json!({ "cmd": "rgbcurve_set_values", "imgid": imgid, "priority": priority, "name": name,
                      "channel": channel, "mode": mode, "box": area });
    state.request_in_epoch("rgbcurve_set_values", req, Some(epoch), Ok)
}

// points (x, y pairs, 0-1) between the shown image and the input image
// before any distortion; `to` is "shown" or "input"
#[tauri::command]
#[specta::specta]
pub(crate) async fn points(state: State<'_, AppState>, points: Value, to: String) -> Result<Value, String> {
    let reply = state.request("points", json!({ "cmd": "points", "points": points, "to": to }))?;
    Ok(reply["points"].clone())
}

const FRAME_HEAD: usize = 64;

// without a scale the whole image is fitted into width x height; with one
// (1.0 is 100%) the width x height window at (x, y) of the scaled image is
// rendered. the frame goes back as raw bytes: six little-endian u32 (frame
// width, height, image width and height at 100%, window x, y), six
// little-endian f32 timings in ms (waiting for the engine, the engine's
// request, its pixelpipe, its frame write, the frame read here, collecting
// the per-module timings), darktable's u64 hash of the frame, one more f32
// timing (the edits sent ahead of the render) and four bytes of padding
// (FRAME_HEAD bytes in all), then RGBA. ops in skip are left out of this frame. a
// frame of no size, with no RGBA, is the one in `have` of that hash
#[tauri::command]
#[specta::specta]
pub(crate) async fn render(
    state: State<'_, AppState>,
    webview: tauri::Webview,
    request: RenderRequest,
) -> Result<bindings::Frame, String> {
    let RenderRequest { width, height, wavelet, tone_mask, filmic_mask, color_mask, color_balance_mask, colorzones_mask, satcurvergb_mask, contrastntexture_mask, scale, x, y, skip, draft, reduced, quick, base, cancelable, warmup, shared, token, have, edits, diagnostic_request } = request;
    let warmup = warmup == Some(true);
    if warmup && (draft != Some(true) || base == Some(true) || have.is_some()
        || edits.as_ref().is_some_and(|edits| !edits.is_empty())
        || tone_mask.is_some() || filmic_mask.is_some() || color_mask.is_some()
        || color_balance_mask.is_some() || colorzones_mask.is_some() || satcurvergb_mask.is_some()
        || contrastntexture_mask.is_some() || wavelet.is_some()) {
        return Err("warm-up requires an unedited draft render".into());
    }
    let mut req = json!({ "cmd": "render", "width": width, "height": height });
    if !warmup { req["rgba"] = json!(state.frame_path); }
    if let Some(wavelet) = wavelet { req["wavelet"] = json!(wavelet); }
    if let Some(mask) = filmic_mask { req["filmic_mask"] = json!(mask); }
    if let Some(tone_mask) = tone_mask { req["tone_mask"] = json!(tone_mask); }
    if let Some(color_mask) = color_mask { req["color_mask"] = json!(color_mask); }
    if let Some(mask) = color_balance_mask { req["color_balance_mask"] = json!(mask); }
    if let Some(mask) = colorzones_mask { req["colorzones_mask"] = json!(mask); }
    if let Some(mask) = satcurvergb_mask { req["satcurvergb_mask"] = json!(mask); }
    if let Some(mask) = contrastntexture_mask { req["contrastntexture_mask"] = json!(mask); }
    if let Some(id) = diagnostic_request { req["diagnostic_request"] = json!(id); }
    if let Some(skip) = skip {
        req["skip"] = json!(skip);
    }
    // the hashes of frames the page holds: when the view's frame is one of
    // them, the engine names it rather than rendering it
    if let Some(have) = have {
        req["have"] = json!(have);
    }
    // a drag's frame, on the engine's drag pipe
    if draft == Some(true) {
        req["draft"] = json!(true);
    }
    if draft == Some(true) && reduced == Some(true) { req["reduced"] = json!(true); }
    if draft == Some(true) && quick == Some(true) { req["quick"] = json!(true); }
    if warmup { req["warmup"] = json!(true); }
    // the idle whole-image base, on the engine's base pipe and the GPU;
    // numbered before it waits for the engine, so cancel_base reaches it
    // even then
    if base == Some(true) {
        req["base"] = json!(true);
        req["id"] = json!(state.base_cancel.next_id());
    } else if cancelable == Some(true) && draft != Some(true) {
        // a sharp frame on the full pipe, numbered the same way, so a newer
        // edit's cancel_render reaches it even while it waits for the engine
        req["id"] = json!(state.render_cancel.next_id());
    }
    if let Some(s) = scale {
        req["scale"] = json!(s);
        req["x"] = json!(x.unwrap_or(0));
        req["y"] = json!(y.unwrap_or(0));
    }
    let operation = if base == Some(true) { "base" } else { "render" };
    let (mut out, kept) = crate::blocking(|| -> Result<_, String> {
        let ms = |t: Instant| t.elapsed().as_secs_f64() * 1000.0;
        let t0 = Instant::now();
        // Keep the existing engine lock order. The output guard remains held through
        // the file read; transport happens after it is released.
        let mut engine = state.engine.lock(operation, diagnostic_request);
        engine.set_operation(operation);
        let lock_ms = ms(t0);
        let ts = Instant::now();
        // A move's module edits (Session.moduleEdit), sent as set_params would,
        // stay under the same lock: one page call instead of one per edit, so
        // the page can draw between calls rather than waiting 20 ms or more on Linux.
        for e in edits.unwrap_or_default() { engine.request(e.request())?; }
        let set_ms = ms(ts);
        let t1 = Instant::now();
        let reply = engine.request(req)?;
        let reply: RenderReply = serde_json::from_value(reply).map_err(|e| format!("render: unexpected reply: {e}"))?;
        if let Some(output) = &reply.output_ms {
            engine.set_output_ms([output.allocate_ms, output.convert_ms, output.file_ms, output.free_ms]);
        }
        let request_ms = ms(t1);
        let field = |k: &str| match k {
            "width" => reply.width,
            "height" => reply.height,
            "full_width" => reply.full_width,
            "full_height" => reply.full_height,
            "x" => reply.x.max(0) as u64,
            _ => reply.y.max(0) as u64,
        } as u32;
        let kept = reply.kept;
        let mut out = Vec::with_capacity(if warmup { FRAME_HEAD } else { FRAME_HEAD + 4 * field("width") as usize * field("height") as usize });
        for k in ["width", "height", "full_width", "full_height", "x", "y"] {
            out.extend_from_slice(&(if warmup { 0 } else { field(k) }).to_le_bytes());
        }
        let timings = 24;
        out.resize(48, 0);
        let hash = u64::from_str_radix(&reply.hash, 16).unwrap_or(0);
        out.extend_from_slice(&hash.to_le_bytes());
        out.extend_from_slice(&(set_ms as f32).to_le_bytes());
        out.resize(FRAME_HEAD, 0);
        let t2 = Instant::now();
        if !kept && !warmup {
            frame_output::FrameOutput::append(&state.frame_path, &mut out).map_err(|e| format!("frame: {e}"))?;
        }
        let read_ms = ms(t2);
        let t3 = Instant::now();
        if state.perf_on.load(Ordering::Relaxed) {
            let modules = engine.perf_mark();
            *state.perf_last.lock().unwrap() = modules.clone();
            if let Some(id) = diagnostic_request {
                let mut requests = state.perf_by_request.lock().unwrap();
                if requests.len() >= 512 {
                    if let Some(oldest) = requests.keys().copied().min() { requests.remove(&oldest); }
                    state.perf_modules_dropped.fetch_add(1, Ordering::Relaxed);
                }
                requests.insert(id, modules);
            }
        }
        let mark_ms = ms(t3);
        drop(engine);
        for (i, v) in [lock_ms, request_ms, reply.process_ms, reply.write_ms, read_ms, mark_ms].into_iter().enumerate() {
            out[timings + 4 * i..timings + 4 * i + 4].copy_from_slice(&(v as f32).to_le_bytes());
        }
        Ok((out, kept))
    })?;
    if warmup { return Ok(bindings::Frame(Response::new(out))); }
    // the header alone, of no size: the page's own frame of that hash
    if kept {
        return Ok(bindings::Frame(Response::new(out)));
    }
    // the header alone says the frame went by shared memory, tagged `shared`;
    // where that can't be done, it comes back whole as before
    #[cfg(windows)]
    if let Some(id) = shared {
        let out = std::sync::Arc::new(out);
        match crate::blocking(|| shared_frame::post(&webview, out.clone(), id)) {
            Ok(()) => return Ok(bindings::Frame(Response::new(out[..FRAME_HEAD].to_vec()))),
            Err(e) => {
                eprintln!("shared frame: {e}");
                return Ok(bindings::Frame(Response::new(std::sync::Arc::try_unwrap(out).unwrap_or_else(|a| (*a).clone()))));
            }
        }
    }
    #[cfg(target_os = "linux")]
    if let (Some(id), Some(token)) = (shared, token) {
        let shared_start = Instant::now();
        match crate::blocking(|| shm_frame::write(&out, &token, id)) {
            Ok(()) => {
                // Reserved header word: duration of the shared-file write. The
                // file already contains the earlier header; the reply owns this
                // timing and the frontend records it before reading that file.
                out[60..64].copy_from_slice(&(shared_start.elapsed().as_secs_f64() as f32 * 1000.0).to_le_bytes());
                return Ok(bindings::Frame(Response::new(out[..FRAME_HEAD].to_vec())));
            },
            Err(e) => eprintln!("shared frame: {e}"),
        }
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = (shared, token);
    #[cfg(windows)]
    let _ = token;
    #[cfg(not(windows))]
    let _ = webview;
    Ok(bindings::Frame(Response::new(out)))
}

// Linux: a frame handed to the page through /dev/shm, which the window's
// web extension (webext/frames.c) reads and deletes. returned through
// Tauri, WebKitGTK copies it across processes at about 25 ms a megapixel,
// more while a 2x page draws
#[cfg(target_os = "linux")]
pub(crate) mod shm_frame {
    use std::path::{Path, PathBuf};
    use std::time::{Duration, SystemTime};

    const DIR: &str = "/dev/shm";
    const PREFIX: &str = "immage-frame-";

    // the page's token is 16 hex digits (sharedFrames.ts), and the
    // extension reads no other name
    pub fn path(token: &str, id: u32) -> Option<PathBuf> {
        (token.len() == 16 && token.bytes().all(|b| b.is_ascii_hexdigit()))
            .then(|| Path::new(DIR).join(format!("{PREFIX}{token}-{id}")))
    }

    pub fn write(frame: &[u8], token: &str, id: u32) -> Result<(), String> {
        let path = path(token, id).ok_or("bad token")?;
        write_file(&path, frame).map_err(|e| format!("{}: {e}", path.display()))
    }

    // a new file only, owner-readable (the web extension runs as the same
    // user), and never through a symlink planted at the name in the shared
    // directory: an existing entry is removed (remove_file does not follow
    // a link) and the create retried once
    fn write_file(path: &Path, frame: &[u8]) -> std::io::Result<()> {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let open = || {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(path)
        };
        let mut file = match open() {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                std::fs::remove_file(path)?;
                open()?
            }
            other => other?,
        };
        file.write_all(frame)
    }

    // frames a page never read (it closed, or the app was killed) stay in
    // memory until deleted: those over a minute old, at startup. another
    // running copy's are newer
    pub fn sweep() {
        let Ok(dir) = std::fs::read_dir(DIR) else { return };
        let old = SystemTime::now() - Duration::from_secs(60);
        for e in dir.flatten() {
            if e.file_name().to_string_lossy().starts_with(PREFIX)
                && e.metadata().and_then(|m| m.modified()).is_ok_and(|t| t < old)
            {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::os::unix::fs::{symlink, PermissionsExt};

        #[test]
        fn shm_write_is_private_and_ignores_symlinks() {
            let dir = std::env::temp_dir().join(format!("immage-shm-test-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            let victim = dir.join("victim");
            std::fs::write(&victim, b"keep").unwrap();
            let target = dir.join("frame");
            symlink(&victim, &target).unwrap();
            write_file(&target, b"frame").unwrap();
            assert_eq!(std::fs::read(&victim).unwrap(), b"keep");
            assert_eq!(std::fs::read(&target).unwrap(), b"frame");
            assert!(!std::fs::symlink_metadata(&target).unwrap().file_type().is_symlink());
            assert_eq!(std::fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o600);
            // an existing regular file is replaced too
            write_file(&target, b"next").unwrap();
            assert_eq!(std::fs::read(&target).unwrap(), b"next");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

// a frame handed to the page through a WebView2 shared buffer. returned
// through Tauri, it would be copied into a COM stream on the UI thread and
// read across two process boundaries (wry, webview2/mod.rs,
// prepare_web_request_response): 125-240 MB/s, against the Mac's 3-4 GB/s
#[cfg(windows)]
mod shared_frame {
    use std::sync::{mpsc, Arc};
    use std::time::Duration;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment12, ICoreWebView2_17, ICoreWebView2_2, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
    };
    use windows::core::{Interface, HSTRING};

    // WebView2 is called on the UI thread only; the page copies the frame out
    // and releases the buffer (session.ts, sharedFrame)
    pub fn post(webview: &tauri::Webview, frame: Arc<Vec<u8>>, id: u32) -> Result<(), String> {
        let (tx, rx) = mpsc::channel();
        webview
            .with_webview(move |pw| {
                let posted = unsafe {
                    (|| -> windows::core::Result<()> {
                        let core = pw.controller().CoreWebView2()?;
                        let env: ICoreWebView2Environment12 = core.cast::<ICoreWebView2_2>()?.Environment()?.cast()?;
                        let buffer = env.CreateSharedBuffer(frame.len() as u64)?;
                        let mut p = std::ptr::null_mut();
                        buffer.Buffer(&mut p)?;
                        std::ptr::copy_nonoverlapping(frame.as_ptr(), p, frame.len());
                        let tag = HSTRING::from(format!("{{\"frame\":{id}}}"));
                        core.cast::<ICoreWebView2_17>()?
                            .PostSharedBufferToScript(&buffer, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, &tag)
                    })()
                };
                let _ = tx.send(posted.map_err(|e| e.to_string()));
            })
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?
    }
}

// stop the base render under way, or about to be: its render then fails
// with "canceled". no engine lock, as that render holds it
#[tauri::command]
#[specta::specta]
pub(crate) async fn cancel_base(state: State<'_, AppState>) -> Result<(), String> {
    state.base_cancel.cancel()
}

// stop the full pipe's sharp frame under way, or about to be, when a newer
// edit has made it out of date: its render then fails with "canceled". no
// engine lock, as that render holds it
#[tauri::command]
#[specta::specta]
pub(crate) async fn cancel_render(state: State<'_, AppState>) -> Result<(), String> {
    state.render_cancel.cancel()
}

// the reply says whether the photo now reads as edited (darktable's history hash)
#[tauri::command]
#[specta::specta]
pub(crate) async fn save(app: AppHandle, state: State<'_, AppState>) -> Result<SaveReply, String> {
    let active = state.tagged.active_photo();
    let reply = state.request("save", json!({ "cmd": "save" }))?;
    let reply: SaveReply = serde_json::from_value(reply).map_err(|e| format!("save: unexpected reply: {e}"))?;
    if let Some(photo) = active {
        // the local copy of the catalog shows the edit status at once
        crate::mirror_notes::fields(&state, Some(photo.clone()), crate::mirror_notes::edited_fields(reply.edited));
        queue_refresh_off_thread(app, photo);
    }
    Ok(reply)
}

// the History panel's start over: the photo's whole darktable history goes,
// so it opens as a new photo. it must not be open; the caller snapshots it
// first (paste_batch) so the step can be undone
#[tauri::command]
#[specta::specta]
pub(crate) async fn history_discard(state: State<'_, AppState>, imgid: i64, token: Option<u64>, options: Option<ResetOptions>)
    -> Result<DiscardReply, String> {
    let mut req = json!({ "cmd": "history_discard", "imgid": imgid, "token": token.unwrap_or(0) });
    if let Some(options) = options {
        req["automatic"] = json!(options.automatic);
        req["drop_metadata"] = json!(options.drop_metadata);
    }
    let reply = state.request("history_discard", req)?;
    let reply: DiscardReply = serde_json::from_value(reply).map_err(|e| format!("history_discard: unexpected reply: {e}"))?;
    let mut patch = reply.metadata.as_ref().map(crate::mirror_notes::meta_fields).unwrap_or_default();
    patch.edited = Some(reply.edited);
    patch.keywords = reply.keywords.clone();
    // the index holds the photo's metadata, which the reset can take
    crate::library_cmds::refresh_search_metadata(&state, imgid).await;
    crate::mirror_notes::fields(&state, state.tagged.known_photo(imgid), patch);
    Ok(reply)
}

// Native history snapshots owned by the frontend's batch undo entries.
#[tauri::command]
#[specta::specta]
pub(crate) async fn paste_batch(state: State<'_, AppState>, action: String, token: Option<u64>, imgids: Option<Vec<i64>>) -> Result<PasteBatchReply, String> {
    let reply = state.request("paste_batch", json!({ "cmd": "paste_batch", "action": action,
        "token": token.unwrap_or(0), "imgids": imgids.unwrap_or_default() }))?;
    let reply: PasteBatchReply = serde_json::from_value(reply).map_err(|e| format!("paste_batch: unexpected reply: {e}"))?;
    for update in reply.updates.iter().flatten().filter(|u| u.error.is_none()) {
        let mut patch = update.metadata.as_ref().map(crate::mirror_notes::meta_fields).unwrap_or_default();
        patch.edited = Some(update.edited);
        patch.keywords = update.keywords.clone();
        if update.metadata.is_some() || update.keywords.is_some() {
            crate::library_cmds::refresh_search_metadata(&state, update.imgid).await;
        }
        crate::mirror_notes::fields(&state, state.tagged.known_photo(update.imgid), patch);
    }
    Ok(reply)
}

// the History panel's snapshots, which last until the app closes: `take` and
// `list` of a photo, `restore` and `delete` of an `id`. a restore leaves the
// photo closed; the caller wraps it in a paste_batch so it can be undone
#[tauri::command]
#[specta::specta]
pub(crate) async fn snapshot(state: State<'_, AppState>, action: String, imgid: Option<i64>, id: Option<u64>) -> Result<SnapshotReply, String> {
    let reply = state.request("snapshot", json!({ "cmd": "snapshot", "action": action,
        "imgid": imgid.unwrap_or(0), "id": id.unwrap_or(0) }))?;
    let reply: SnapshotReply = serde_json::from_value(reply).map_err(|e| format!("snapshot: unexpected reply: {e}"))?;
    if let (Some(imgid), Some(edited)) = (reply.imgid, reply.edited) {
        let mut patch = crate::mirror_notes::meta_fields(&serde_json::Map::new());
        patch.edited = Some(edited);
        crate::mirror_notes::fields(&state, state.tagged.known_photo(imgid), patch);
    }
    Ok(reply)
}

// the user's first change to a new photo: the defaults applied so far become
// its unedited baseline
#[tauri::command]
#[specta::specta]
pub(crate) async fn baseline_end(state: State<'_, AppState>) -> Result<(), String> {
    state.request("baseline_end", json!({ "cmd": "baseline_end" })).map(|_| ())
}

// whether the engine holds the Before view's settings, which it must not
// save on quitting
#[tauri::command]
#[specta::specta]
pub(crate) async fn before_view(state: State<'_, AppState>, on: bool) -> Result<(), String> {
    state.request("before_view", json!({ "cmd": "before", "on": on })).map(|_| ())
}

// raw overexposure indicator: toggles display-only clipping overlay for RAWs
// without modifying XMP or history
#[tauri::command]
#[specta::specta]
pub(crate) async fn rawoverexposed(
    state: State<'_, AppState>,
    enabled: Option<bool>,
    mode: Option<i64>,
    colorscheme: Option<i64>,
    threshold: Option<f64>,
) -> Result<RawOverexposedReply, String> {
    let mut req = json!({ "cmd": "rawoverexposed" });
    if let Some(v) = enabled {
        req["enabled"] = json!(v);
    }
    if let Some(v) = mode {
        req["mode"] = json!(v);
    }
    if let Some(v) = colorscheme {
        req["colorscheme"] = json!(v);
    }
    if let Some(v) = threshold {
        req["threshold"] = json!(v);
    }
    let reply = state.request("rawoverexposed", req)?;
    serde_json::from_value(reply).map_err(|e| format!("rawoverexposed: unexpected reply: {e}"))
}

// a small render of the open image with edits and, if `with_look`, `look`
// (a path, or none) on top, leaving the edit as it is: u32 width and
// height, then RGBA
#[tauri::command]
#[specta::specta]
pub(crate) async fn preview(
    state: State<'_, AppState>,
    size: u32,
    edits: Vec<ModuleEdit>,
    with_look: bool,
    look: Option<String>,
) -> Result<bindings::Frame, String> {
    let edits: Vec<Value> = edits.iter().filter_map(|e| serde_json::to_value(e).ok()).collect();
    let mut req = json!({ "cmd": "preview", "size": size, "edits": edits, "rgba": state.preview_path });
    if with_look {
        req["look"] = json!(look);
    }
    let out = state.request_then("preview", req, |reply| {
        let reply: PreviewReply = serde_json::from_value(reply).map_err(|e| format!("preview: unexpected reply: {e}"))?;
        let mut out = Vec::with_capacity(8);
        for v in [reply.width, reply.height] { out.extend_from_slice(&(v as u32).to_le_bytes()); }
        frame_output::FrameOutput::append(&state.preview_path, &mut out).map_err(|e| format!("preview: {e}"))?;
        Ok(out)
    })?;
    Ok(bindings::Frame(Response::new(out)))
}

