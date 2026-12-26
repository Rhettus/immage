// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use serde_json::{json, Number, Value};
use std::path::Path;
use crate::typed_edit::{AgxPresetsReply, AgxProfile, CombineMember, CustomHslColor, FilmFetch, FilmStocks, HslCustomReply, Instance, InstanceReply, InstancesReply, LensMenu, LiquifyNode, LiquifyState, OrderEntry, OrderInfoReply, OrderReply, ModuleSchema, RasterfileInfo, WbPresets, LutFiles, Watermarks, ColormappingClusters, CheckerReply, LookReply, MapView, MaskInfo, MasksReply, NewSpot, PresetsReply, Spot, SpotSource, SpotsFillReply, SpotsReply, FillSettings, UprightReply};
use crate::typed_export::LookInfo;
use crate::typed_session::Refine;
use tauri::{ipc::Response, AppHandle, State};
use crate::AppState;
use crate::bindings;
use crate::frame_output;
use crate::export_cmds::path_inside;
use crate::export_cmds::pick_save;
use crate::export_cmds::pick_files;

// replace a mask's shapes (made when missing)
#[tauri::command]
#[specta::specta]
pub(crate) async fn mask_shapes(state: State<'_, AppState>, name: String, shapes: Vec<Value>) -> Result<(), String> {
    state.request("mask_shapes", json!({ "cmd": "mask", "name": name, "shapes": shapes })).map(|_| ())
}

// replace a combined mask's members ([{ mask, opacity 0-1, invert }]) and
// the range components its instances take, which drives masks' shared
// instances (app/src/localMerge.ts)
#[tauri::command]
#[specta::specta]
pub(crate) async fn combine(state: State<'_, AppState>, name: String, members: Vec<CombineMember>, ranges: Option<Vec<Value>>)
    -> Result<(), String> {
    state.request("combine", json!({ "cmd": "combine", "name": name, "members": members, "ranges": ranges })).map(|_| ())
}

// the open image's masks, with these fields ({ op: [field] }) of their
// instances
#[tauri::command]
#[specta::specta]
pub(crate) async fn masks(state: State<'_, AppState>, fields: std::collections::BTreeMap<String, Vec<String>>) -> Result<Vec<MaskInfo>, String> {
    let reply = state.request("masks", json!({ "cmd": "masks", "fields": fields }))?;
    serde_json::from_value::<MasksReply>(reply).map(|r| r.masks).map_err(|e| format!("masks: unexpected reply: {e}"))
}

// the camera white balance presets of the open photo for the Settings menu
// (the engine's wb_presets), empty for a photo without any
#[tauri::command]
#[specta::specta]
pub(crate) async fn wb_presets(state: State<'_, AppState>) -> Result<WbPresets, String> {
    let reply = state.request("wb_presets", json!({ "cmd": "wb_presets" }))?;
    serde_json::from_value(reply).map_err(|e| format!("wb_presets: unexpected reply: {e}"))
}

// the LUT 3D card's files: the 3D LUT folder of Preferences goes to the engine
// first, which lists the files beside the instance's own. With `pick` it opens
// a file dialog in that folder and answers for the file chosen (the engine
// refuses one outside the folder), or null when the dialog is cancelled
#[tauri::command]
#[specta::specta]
pub(crate) async fn lut_files(app: AppHandle, state: State<'_, AppState>, settings: State<'_, crate::settings::Settings>,
                              priority: i64, pick: bool) -> Result<Option<LutFiles>, String> {
    let folder = settings.get(crate::settings::LUT_FOLDER).unwrap_or_default();
    // the engine already has the folder (Preferences hands it over with lut_folder, and the
    // engine starts with it): the settings file lags a typed path by its batch delay, so
    // sending it here would put a stale folder back
    let mut req = json!({ "cmd": "lut_files", "priority": priority });
    if pick {
        // the folder the engine now has, which is the home folder when the
        // preference is empty
        let start = if folder.trim().is_empty() { std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")).unwrap_or_default() } else { folder.trim().to_string() };
        let Some(file) = crate::export_cmds::pick_file_in(&app, "select LUT file", &["png", "cube", "3dl"], Path::new(&start)).await? else {
            return Ok(None);
        };
        req["pick"] = json!(file.to_string_lossy());
    }
    let reply = state.request("lut_files", req)?;
    serde_json::from_value(reply).map(Some).map_err(|e| format!("lut_files: unexpected reply: {e}"))
}

// Preferences' 3D LUT folder, handed to the engine at once so a photo that
// uses a LUT renders from it (an empty one is darktable's default, the home
// folder). true when the open photo uses a LUT, so its view is drawn again
#[tauri::command]
#[specta::specta]
pub(crate) async fn lut_folder(state: State<'_, AppState>, folder: String) -> Result<bool, String> {
    let reply = state.request("lut_folder", json!({ "cmd": "lut_folder", "folder": folder.trim() }))?;
    Ok(reply["changed"].as_bool().unwrap_or(false))
}

// the markers the Watermark card offers (the engine's `watermarks`), which a
// refresh reads again
#[tauri::command]
#[specta::specta]
pub(crate) async fn watermarks(state: State<'_, AppState>) -> Result<Watermarks, String> {
    let reply = state.request("watermarks", json!({ "cmd": "watermarks" }))?;
    serde_json::from_value(reply).map_err(|e| format!("watermarks: unexpected reply: {e}"))
}

// External raster masks (`rasterfile`): status of the instance's imported
// sidecar mask or legacy folder file
#[tauri::command]
#[specta::specta]
pub(crate) async fn rasterfile_info(state: State<'_, AppState>, priority: i64) -> Result<RasterfileInfo, String> {
    let reply = state.request("rasterfile_info", json!({ "cmd": "rasterfile_info", "priority": priority }))?;
    serde_json::from_value(reply).map_err(|e| format!("rasterfile_info: unexpected reply: {e}"))
}

// Pick a PNG or PFM file in a blocking native dialog, verify its drive answers,
// and import it into the open photo's .dtdata sidecar for this rasterfile
// instance (returns None if cancelled)
#[tauri::command]
#[specta::specta]
pub(crate) async fn rasterfile_import(app: AppHandle, state: State<'_, AppState>, priority: i64)
    -> Result<Option<RasterfileInfo>, String> {
    let picked = pick_files(&app, "Select raster mask file", &["png", "pfm", "PNG", "PFM"], false).await?;
    let Some(path) = picked.into_iter().next() else {
        return Ok(None);
    };
    let check = path.clone();
    let answering = tauri::async_runtime::spawn_blocking(move || crate::volumes::answering(&check))
        .await
        .map_err(|e| e.to_string())?;
    if !answering {
        return Err(format!("the folder for {} is not answering", path.display()));
    }
    let reply = state.request("rasterfile_import", json!({
        "cmd": "rasterfile_import",
        "priority": priority,
        "path": path.to_string_lossy(),
    }))?;
    serde_json::from_value(reply).map(Some).map_err(|e| format!("rasterfile_import: unexpected reply: {e}"))
}

// Clear the raster mask reference from this rasterfile instance
#[tauri::command]
#[specta::specta]
pub(crate) async fn rasterfile_clear(state: State<'_, AppState>, priority: i64) -> Result<RasterfileInfo, String> {
    let reply = state.request("rasterfile_clear", json!({ "cmd": "rasterfile_clear", "priority": priority }))?;
    serde_json::from_value(reply).map_err(|e| format!("rasterfile_clear: unexpected reply: {e}"))
}

// Read the liquify module's paths and warps in shown-image [0..1] coordinates
#[tauri::command]
#[specta::specta]
pub(crate) async fn liquify_get(state: State<'_, AppState>, priority: i32) -> Result<LiquifyState, String> {
    let reply = state.request("liquify_get", json!({ "cmd": "liquify_get", "priority": priority }))?;
    serde_json::from_value(reply).map_err(|e| format!("liquify_get: unexpected reply: {e}"))
}

// Replace the liquify module's paths and warps (from shown-image [0..1] coordinates)
#[tauri::command]
#[specta::specta]
pub(crate) async fn liquify_set(state: State<'_, AppState>, priority: i32, paths: Vec<Vec<LiquifyNode>>,
                                enabled: Option<bool>) -> Result<LiquifyState, String> {
    let mut req = json!({ "cmd": "liquify_set", "priority": priority, "paths": paths });
    if let Some(e) = enabled {
        req["enabled"] = json!(e);
    }
    let reply = state.request("liquify_set", req)?;
    serde_json::from_value(reply).map_err(|e| format!("liquify_set: unexpected reply: {e}"))
}

// the Lensfun lenses Lens Corrections can use for the open photo, and the
// one matched from its EXIF (the engine's _lens_menu)
#[tauri::command]
#[specta::specta]
pub(crate) async fn lenses(state: State<'_, AppState>) -> Result<LensMenu, String> {
    let reply = state.request("lenses", json!({ "cmd": "lenses" }))?;
    serde_json::from_value(reply).map_err(|e| format!("lenses: unexpected reply: {e}"))
}

// darktable's introspection of a module in the open photo's pipe: its
// parameters' paths, types, ranges, defaults and enum values, flags and
// groups (the engine's session_module_schema)
#[tauri::command]
#[specta::specta]
pub(crate) async fn module_schema(state: State<'_, AppState>, op: String) -> Result<ModuleSchema, String> {
    let reply = state.request("module_schema", json!({ "cmd": "module_schema", "op": op }))?;
    serde_json::from_value(reply).map_err(|e| format!("module_schema: unexpected reply: {e}"))
}

// the open photo's instances of every module, in pipe order, each with the
// `priority` that addresses it and the Immage tool that owns it, if any
#[tauri::command]
#[specta::specta]
pub(crate) async fn instances(state: State<'_, AppState>) -> Result<Vec<Instance>, String> {
    let reply = state.request("instances", json!({ "cmd": "instances" }))?;
    serde_json::from_value::<InstancesReply>(reply).map(|r| r.instances).map_err(|e| format!("instances: unexpected reply: {e}"))
}

// Advanced mode's instance menu on instance `priority` of `op`: "new",
// "duplicate", "rename" (`name`), "move" (next to instance `other`, after it
// when `after`), "delete" and "restore" (undo of a delete)
// Tauri exposes these optional fields as flat command arguments.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn instance(state: State<'_, AppState>, action: String, op: String, priority: i64,
                             name: Option<String>, other: Option<i64>, after: Option<bool>, mask: Option<String>)
    -> Result<InstanceReply, String> {
    let mut req = json!({ "cmd": "instance", "action": action, "op": op, "priority": priority });
    if let Some(n) = name { req["name"] = json!(n); }
    if let Some(o) = other { req["other"] = json!(o); }
    if let Some(a) = after { req["after"] = json!(a); }
    if let Some(m) = mask { req["mask"] = json!(m); }
    let reply = state.request("instance", req)?;
    serde_json::from_value(reply).map_err(|e| format!("instance: unexpected reply: {e}"))
}

// the open photo's pipe order and what each module may move to, for Advanced
// mode's order tools
#[tauri::command]
#[specta::specta]
pub(crate) async fn order_info(state: State<'_, AppState>) -> Result<OrderInfoReply, String> {
    let reply = state.request("order_info", json!({ "cmd": "order_info" }))?;
    serde_json::from_value(reply).map_err(|e| format!("order_info: unexpected reply: {e}"))
}

// moves instances to the given priorities (`modules`), or restores the default
// order (`reset`); the reply is the pipe order after the change
#[tauri::command]
#[specta::specta]
pub(crate) async fn order_set(state: State<'_, AppState>, modules: Option<Vec<OrderEntry>>, reset: Option<bool>)
    -> Result<OrderReply, String> {
    let mut req = json!({ "cmd": "order" });
    if let Some(m) = modules { req["modules"] = json!(m); }
    if reset == Some(true) { req["reset"] = json!(true); }
    let reply = state.request("order", req)?;
    serde_json::from_value(reply).map_err(|e| format!("order: unexpected reply: {e}"))
}

// the presets darktable's own menu lists for an instance of a module in the
// open photo (the engine's session_presets); `module_state` applies one
#[tauri::command]
#[specta::specta]
pub(crate) async fn presets(state: State<'_, AppState>, op: String, priority: i64,
                            action: Option<String>, name: Option<String>, version: Option<i64>, imgid: Option<i64>)
    -> Result<PresetsReply, String> {
    let mut req = json!({ "cmd": "presets", "op": op, "priority": priority });
    if let Some(action) = action { req["action"] = json!(action); }
    if let Some(name) = name { req["name"] = json!(name); }
    if let Some(version) = version { req["version"] = json!(version); }
    if let Some(imgid) = imgid { req["imgid"] = json!(imgid); }
    let reply = state.request("presets", req)?;
    serde_json::from_value(reply).map_err(|e| format!("presets: unexpected reply: {e}"))
}

// The webview supplies the contents of a user-selected file.
#[tauri::command]
#[specta::specta]
pub(crate) async fn module_preset_import(state: State<'_, AppState>, op: String, priority: i64,
                                        imgid: i64, xml: String) -> Result<PresetsReply, String> {
    if xml.len() > 1024 * 1024 || xml.contains('\0') {
        return Err("invalid or oversized darktable preset".into());
    }
    let reply = state.request("presets", json!({
        "cmd": "presets", "op": op, "priority": priority, "imgid": imgid, "action": "import", "xml": xml,
    }))?;
    serde_json::from_value(reply).map_err(|e| format!("presets: unexpected reply: {e}"))
}

// Upright's fit of rotate and perspective: { rotation, lensshift_v,
// lensshift_h, shear, fit }. Guided passes its drawn lines (x1, y1, x2, y2 in the
// input image, 0-1)
#[tauri::command]
#[specta::specta]
pub(crate) async fn upright(state: State<'_, AppState>, mode: String, guides: Option<Vec<Number>>, aspect: Number)
    -> Result<UprightReply, String> {
    let mut req = json!({ "cmd": "upright", "mode": mode, "aspect": aspect });
    if let Some(g) = guides {
        req["guides"] = json!(g);
    }
    let reply = state.request("upright", req)?;
    serde_json::from_value(reply).map_err(|e| format!("upright: unexpected reply: {e}"))
}

// Keep the existing Tauri command payload.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn checker_analyze(
    state: State<'_, AppState>, chart: Number, priority: Number, optimization: Number,
    scale: Number, box_points: Option<Vec<Number>>, validate: bool, imgid: Option<i64>,
) -> Result<CheckerReply, String> {
    let reply = state.request("checker_analyze", json!({
        "cmd": "checker_analyze", "chart": chart, "priority": priority,
        "optimization": optimization, "scale": scale, "layout": box_points.is_none(),
        "box": box_points, "validate": validate, "imgid": imgid,
    }))?;
    serde_json::from_value(reply).map_err(|e| format!("checker_analyze: unexpected reply: {e}"))
}

// the Color mapping card's acquire as source or target (the engine's
// colormapping_acquire): the clusters of the module's input at n (1-5)
// clusters. `hash` is the number the card then writes to cm_source or
// cm_target; the means, deviations and weights are for its previews
#[tauri::command]
#[specta::specta]
pub(crate) async fn colormapping_acquire(state: State<'_, AppState>, which: String, n: Number)
    -> Result<ColormappingClusters, String> {
    let reply = state.request("colormapping_acquire", json!({ "cmd": "colormapping_acquire", "which": which, "n": n }))?;
    serde_json::from_value(reply).map_err(|e| format!("colormapping_acquire: unexpected reply: {e}"))
}

// how much range components select over a width x height grid of the shown
// image: u32 width and height, then one byte per point
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn range_map(state: State<'_, AppState>, ranges: Vec<Value>, width: u32, height: u32,
                               retouch_input: Option<bool>, layer: Option<u32>,
                               stage: Option<String>, mask: Option<String>) -> Result<bindings::Frame, String> {
    let mut req = json!({ "cmd": "range_map", "ranges": ranges, "width": width, "height": height,
                          "retouchInput": retouch_input.unwrap_or(false), "layer": layer.unwrap_or(0),
                          "out": state.range_path });
    if let Some(s) = stage {
        req["stage"] = json!(s);
    }
    if let Some(m) = mask {
        req["mask"] = json!(m);
    }
    let mut engine = state.engine("range_map");
    engine.request(req)?;
    // read while the engine is still ours, so no other request overwrites it
    let map = frame_output::FrameOutput::read(&state.range_path).map_err(|e| format!("range map: {e}"))?;
    drop(engine);
    let mut out = Vec::with_capacity(8 + map.len());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&map);
    Ok(bindings::Frame(Response::new(out)))
}

// the zone (Zone System, scene-referred) of each point of a width x height
// grid of the shown image, as (z + 1) * 20, and the zones' statistics:
// u32 width, height and JSON length, the JSON, then one byte per point
#[tauri::command]
#[specta::specta]
pub(crate) async fn zones(state: State<'_, AppState>, width: u32, height: u32, transition: Number, stage: String)
    -> Result<bindings::Frame, String> {
    let mut engine = state.engine("zones");
    let reply = engine.request(json!({ "cmd": "zones", "width": width, "height": height, "transition": transition,
                                       "stage": stage, "out": state.range_path }))?;
    let map = frame_output::FrameOutput::read(&state.range_path).map_err(|e| format!("zones: {e}"))?;
    drop(engine);
    let stats = reply.to_string().into_bytes();
    let mut out = Vec::with_capacity(12 + stats.len() + map.len());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&(stats.len() as u32).to_le_bytes());
    out.extend_from_slice(&stats);
    out.extend_from_slice(&map);
    Ok(bindings::Frame(Response::new(out)))
}

// a mask as darktable makes it, refinements and all, over a width x height
// grid of the shown image: laid out as range_map's reply. `op` instead of a
// name maps that module's own mask (a details threshold's). with a view
// ({ x, y, scale }, as a render's), the grid is that window of the image at
// that scale, width x height pixels or what of it lies on the image
#[tauri::command]
#[specta::specta]
pub(crate) async fn mask_map(state: State<'_, AppState>, name: Option<String>, op: Option<String>, width: u32, height: u32,
                  view: Option<MapView>, invert: Option<bool>) -> Result<bindings::Frame, String> {
    let mut engine = state.engine("mask_map");
    let mut req = json!({ "cmd": "mask_map", "width": width, "height": height, "out": state.range_path });
    if let Some(n) = name {
        req["name"] = json!(n);
    }
    if let Some(o) = op {
        req["op"] = json!(o);
    }
    if let Some(v) = view {
        req["x"] = json!(v.x);
        req["y"] = json!(v.y);
        req["scale"] = json!(v.scale);
    }
    if let Some(inv) = invert {
        req["invert"] = json!(inv);
    }
    let reply = engine.request(req)?;
    let width = reply["width"].as_u64().map_or(width, |w| w as u32);
    let height = reply["height"].as_u64().map_or(height, |h| h as u32);
    let map = frame_output::FrameOutput::read(&state.range_path).map_err(|e| format!("mask map: {e}"))?;
    drop(engine);
    let mut out = Vec::with_capacity(8 + map.len());
    out.extend_from_slice(&width.to_le_bytes());
    out.extend_from_slice(&height.to_le_bytes());
    out.extend_from_slice(&map);
    Ok(bindings::Frame(Response::new(out)))
}

// the spektrafilm data pack and its films and papers (engine main.c,
// _spektra_stocks)
#[tauri::command]
#[specta::specta]
pub(crate) async fn spektra_stocks(state: State<'_, AppState>) -> Result<FilmStocks, String> {
    let reply = state.request("spektra_stocks", json!({ "cmd": "spektra_stocks" }))?;
    serde_json::from_value(reply).map_err(|e| format!("spektra_stocks: unexpected reply: {e}"))
}

// the pack's download: `action` "start", "cancel" or "status"; none waits
// for the network (engine main.c, _spektra_fetch)
#[tauri::command]
#[specta::specta]
pub(crate) async fn spektra_fetch(state: State<'_, AppState>, action: String) -> Result<FilmFetch, String> {
    let reply = state.request("spektra_fetch", json!({ "cmd": "spektra_fetch", "action": action }))?;
    serde_json::from_value(reply).map_err(|e| format!("spektra_fetch: unexpected reply: {e}"))
}

// the image's spots (heal and clone, then fill and blur): replaced by
// `spots` when given, and replied as the engine keeps them, with the settings
// its fill and blur spots share
#[tauri::command]
#[specta::specta]
pub(crate) async fn spots(state: State<'_, AppState>, spots: Option<Vec<Spot>>, observed_form_ids: Option<Vec<i32>>) -> Result<SpotsReply, String> {
    let mut req = json!({ "cmd": "spots" });
    if let Some(s) = spots {
        req["spots"] = json!(s);
        if let Some(ids) = observed_form_ids {
            req["observed_form_ids"] = json!(ids);
        }
    }
    let reply = state.request("spots", req)?;
    serde_json::from_value::<SpotsReply>(reply).map_err(|e| format!("spots: unexpected reply: {e}"))
}

// the settings a fill and blur layer's spots share (`layer`, from 0), those given: `blend`
// ("chromaticity" or "normal"), `opacity` (0-100) and `ranges` (the color
// range it is limited to, as a mask's; empty for none)
#[tauri::command]
#[specta::specta]
pub(crate) async fn spots_fill(state: State<'_, AppState>, layer: Option<u32>, blend: Option<String>, opacity: Option<serde_json::Number>,
                               ranges: Option<Vec<Value>>) -> Result<FillSettings, String> {
    let mut req = json!({ "cmd": "spots_fill", "layer": layer.unwrap_or(0) });
    if let Some(b) = blend {
        req["blend"] = json!(b);
    }
    if let Some(o) = opacity {
        req["opacity"] = json!(o);
    }
    if let Some(r) = ranges {
        req["ranges"] = json!(r);
    }
    let reply = state.request("spots_fill", req)?;
    serde_json::from_value::<SpotsFillReply>(reply).map(|r| r.fill).map_err(|e| format!("spots_fill: unexpected reply: {e}"))
}

// custom-picked HSL color adjustments, globally (`mask` none) or attached to a
// mask: replaces them when `colors` is given, toggles global custom HSL with
// `bw_mode`, and returns the resulting list. `invert`, `opacity` and `refine`
// are the mask's own, for its colors to follow
#[tauri::command]
#[specta::specta]
pub(crate) async fn hsl_custom(state: State<'_, AppState>, mask: Option<String>,
                               colors: Option<Vec<CustomHslColor>>, bw_mode: Option<bool>, invert: Option<bool>,
                               opacity: Option<Number>, refine: Option<Refine>) -> Result<HslCustomReply, String> {
    let mut req = json!({ "cmd": "hsl_custom" });
    if let Some(m) = mask {
        req["mask"] = json!(m);
    }
    if let Some(c) = colors {
        req["colors"] = json!(c);
    }
    if let Some(bw) = bw_mode {
        req["bwMode"] = json!(bw);
    }
    if let Some(i) = invert {
        req["invert"] = json!(i);
    }
    if let Some(o) = opacity {
        req["opacity"] = json!(o);
    }
    if let Some(r) = refine {
        req["refine"] = json!(r);
    }
    let reply = state.request("hsl_custom", req)?;
    serde_json::from_value::<HslCustomReply>(reply).map_err(|e| format!("hsl_custom: unexpected reply: {e}"))
}

// the spots off for the Before view, and back on
#[tauri::command]
#[specta::specta]
pub(crate) async fn spots_enable(state: State<'_, AppState>, on: bool) -> Result<(), String> {
    state.request("spots_enable", json!({ "cmd": "spots_enable", "on": on })).map(|_| ())
}

// where a new spot should copy from: { sx, sy }
#[tauri::command]
#[specta::specta]
pub(crate) async fn spot_source(state: State<'_, AppState>, spot: NewSpot) -> Result<SpotSource, String> {
    let reply = state.request("spot_source", json!({ "cmd": "spot_source", "spot": spot }))?;
    serde_json::from_value(reply).map_err(|e| format!("spot_source: unexpected reply: {e}"))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn mask_delete(state: State<'_, AppState>, name: String) -> Result<(), String> {
    state.request("mask_delete", json!({ "cmd": "mask_delete", "name": name })).map(|_| ())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn mask_rename(state: State<'_, AppState>, name: String, to: String) -> Result<(), String> {
    state.request("mask_rename", json!({ "cmd": "mask_rename", "name": name, "to": to })).map(|_| ())
}

// the darktable styles shipped as looks: "<pack> - <group>_<name>.dtstyle",
// then the user's own, by the name the engine shows them under
fn list_looks(state: &AppState) -> Result<Vec<LookInfo>, String> {
    looks_in(&state.looks_dir, &state.user_looks_dir)
}

pub(crate) fn looks_in(shipped: &Path, user: &Path) -> Result<Vec<LookInfo>, String> {
    let mut looks = Vec::new();
    let packs = std::fs::read_dir(shipped).map_err(|e| format!("looks: {e}"))?;
    for pack in packs.flatten() {
        let Ok(files) = std::fs::read_dir(pack.path()) else { continue };
        for file in files.flatten() {
            let path = file.path();
            if path.extension().and_then(|e| e.to_str()) != Some("dtstyle") {
                continue;
            }
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
            let title = stem.split_once(" - ").map_or(stem, |(_, t)| t);
            let (group, name) = title.split_once('_').unwrap_or(("Looks", title));
            looks.push(LookInfo { name: name.into(), group: group.into(), path: path.to_string_lossy().into_owned(), user: None });
        }
    }
    looks.sort_by_key(|l| (l.group.clone(), l.name.clone()));
    let Ok(files) = std::fs::read_dir(user) else { return Ok(looks) };
    for file in files.flatten() {
        let path = file.path();
        if path.extension().and_then(|e| e.to_str()) != Some("dtstyle") {
            continue;
        }
        let Some(name) = std::fs::read_to_string(&path).ok().as_deref().and_then(style_name) else { continue };
        looks.push(LookInfo { name: style_label(&name).into(), group: "My Looks".into(),
                              path: path.to_string_lossy().into_owned(), user: Some(true) });
    }
    Ok(looks)
}

// a .dtstyle's style name as the engine reads it (_style_items() in
// engine/main.c): the first <name>, with &amp; its only entity
fn style_name(text: &str) -> Option<String> {
    let a = text.find("<name>")? + "<name>".len();
    let z = a + text[a..].find("</name>")?;
    Some(text[a..z].replace("&amp;", "&"))
}

// the name's last "|" segment, which is how the engine shows it
fn style_label(name: &str) -> &str {
    name.rsplit_once('|').map_or(name, |(_, l)| l)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn looks_list(state: State<'_, AppState>) -> Result<Vec<LookInfo>, String> {
    list_looks(&state)
}

// a darktable style file added to the user's looks, renamed "<name> (2)"
// where a look has its name already, as a photo knows its look by name;
// returns the name it took
pub(crate) fn import_look(state: &AppState, path: &Path) -> Result<String, String> {
    let shown = path.display();
    let size = std::fs::metadata(path).map_err(|e| format!("{shown}: {e}"))?.len();
    if size > 4 << 20 {
        return Err("this file is too large to be a look".into());
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("{shown}: {e}"))?;
    let name = style_name(&text)
        .filter(|_| text.contains("<darktable_style"))
        .ok_or("this file is not a darktable style")?;
    let taken: std::collections::HashSet<String> = list_looks(state)?
        .iter().map(|l| l.name.clone()).collect();
    let label = style_label(&name).trim();
    let label = if label.is_empty() { "Imported look" } else { label };
    let mut fresh = label.to_string();
    for n in 2.. {
        if !taken.contains(&fresh) { break }
        fresh = format!("{label} ({n})");
    }
    let renamed = match name.rsplit_once('|') {
        Some((group, _)) => format!("{group}|{fresh}"),
        None => fresh.clone(),
    };
    let text = if renamed == name { text } else {
        let a = text.find("<name>").unwrap() + "<name>".len();
        let z = a + text[a..].find("</name>").unwrap();
        format!("{}{}{}", &text[..a], renamed.replace('&', "&amp;"), &text[z..])
    };

    std::fs::create_dir_all(&state.user_looks_dir).map_err(|e| format!("looks: {e}"))?;
    let stem = fresh.replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "_");
    let mut dest = state.user_looks_dir.join(format!("{stem}.dtstyle"));
    for n in 2.. {
        if !dest.exists() { break }
        dest = state.user_looks_dir.join(format!("{stem} ({n}).dtstyle"));
    }
    state.request("look_import", json!({ "cmd": "style_forget", "name": renamed }))?;
    std::fs::write(&dest, text).map_err(|e| format!("looks: {e}"))?;
    Ok(fresh)
}

// a look's style file, copied where the save dialog asks; false when it is
// cancelled. `from` must be one of the looks
#[tauri::command]
#[specta::specta]
pub(crate) async fn look_export(app: AppHandle, state: State<'_, AppState>, from: String, name: String) -> Result<bool, String> {
    let from = path_inside(Path::new(&from), &[&state.looks_dir, &state.user_looks_dir])?;
    let Some(to) = pick_save(&app, "darktable style", &["dtstyle"], &format!("{name}.dtstyle")).await? else {
        return Ok(false);
    };
    std::fs::copy(&from, &to).map_err(|e| format!("{}: {e}", to.display()))?;
    Ok(true)
}

// one of the user's own looks; the shipped ones stay
#[tauri::command]
#[specta::specta]
pub(crate) async fn look_delete(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let path = path_inside(Path::new(&path), &[&state.user_looks_dir])
        .map_err(|_| "only an imported look can be deleted".to_string())?;
    std::fs::remove_file(&path).map_err(|e| format!("looks: {e}"))
}

// apply a look to the open image, or with no path take it off; returns the
// look in use
#[tauri::command]
#[specta::specta]
pub(crate) async fn look_apply(state: State<'_, AppState>, path: Option<String>) -> Result<Option<String>, String> {
    let path = match path {
        Some(p) => Some(path_inside(Path::new(&p), &[&state.looks_dir, &state.user_looks_dir])?),
        None => None,
    };
    let reply = state.request("look_apply", json!({ "cmd": "look", "path": path }))?;
    serde_json::from_value::<LookReply>(reply).map(|r| r.look).map_err(|e| format!("look: unexpected reply: {e}"))
}

// how strongly the look applies, 0-100
#[tauri::command]
#[specta::specta]
pub(crate) async fn look_amount(state: State<'_, AppState>, amount: Number) -> Result<(), String> {
    state.request("look_amount", json!({ "cmd": "look_amount", "amount": amount })).map(|_| ())
}

// the AgX presets in darktable's own `data.db` in the config folder,
// converted by the engine to the current version: { presets: [{ name, params }] }
#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_presets(state: State<'_, AppState>, fields: Vec<String>) -> Result<AgxPresetsReply, String> {
    let reply = state.request("agx_presets", json!({ "cmd": "agx_presets", "fields": fields }))?;
    serde_json::from_value(reply).map_err(|e| format!("agx_presets: unexpected reply: {e}"))
}

// the AgX presets saved in Immage's own presets (Advanced mode's AgX card
// menu), converted the same way; the Profile menu lists them
#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_own_presets(state: State<'_, AppState>, fields: Vec<String>) -> Result<AgxPresetsReply, String> {
    let reply = state.request("agx_presets", json!({ "cmd": "agx_presets", "own": true, "fields": fields }))?;
    serde_json::from_value(reply).map_err(|e| format!("agx_presets: unexpected reply: {e}"))
}

// the same from a `.dtpreset` or `.dtstyle` the user picks in the dialog
// opened here; null when it is cancelled
#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_presets_pick(app: AppHandle, state: State<'_, AppState>, fields: Vec<String>)
    -> Result<Option<AgxPresetsReply>, String> {
    let picked = pick_files(&app, "darktable preset or style", &["dtpreset", "dtstyle"], false).await?;
    let Some(file) = picked.first() else { return Ok(None) };
    let reply = state.request("agx_presets", json!({ "cmd": "agx_presets", "file": file, "fields": fields }))?;
    serde_json::from_value(reply).map(Some).map_err(|e| format!("agx_presets: unexpected reply: {e}"))
}

// the AgX presets the user loaded into the Profile menu, a document the
// front end shapes; none yet is an empty list
#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_profiles_load(state: State<'_, AppState>) -> Result<Vec<AgxProfile>, String> {
    let path = state.presets_path.with_file_name("agx-profiles.json");
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("AgX presets: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("AgX presets: {e}")),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn agx_profiles_save(state: State<'_, AppState>, profiles: Vec<AgxProfile>) -> Result<(), String> {
    let path = state.presets_path.with_file_name("agx-profiles.json");
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&profiles).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, text).map_err(|e| format!("AgX presets: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("AgX presets: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn style_name_and_label_handle_entities_groups_and_missing_tags() {
        assert_eq!(style_name("<darktable_style><info><name>Film|Black &amp; White</name></info></darktable_style>").as_deref(), Some("Film|Black & White"));
        assert_eq!(style_name("<darktable_style><info><name>First</name><name>Second</name></info></darktable_style>").as_deref(), Some("First"));
        assert_eq!(style_name("<darktable_style><info><name>Unclosed</info></darktable_style>"), None);
        assert_eq!(style_name("no tags here"), None);
        assert_eq!(style_label("Pack|Group|Warm"), "Warm");
        assert_eq!(style_label("Plain"), "Plain");
    }

    #[test]
    fn looks_in_lists_shipped_and_user_styles_and_skips_invalid_files() {
        let dir = tempfile::tempdir().unwrap();
        let shipped = dir.path().join("shipped");
        let pack = shipped.join("pack1");
        std::fs::create_dir_all(&pack).unwrap();
        std::fs::write(pack.join("Pack - Color_Warm.dtstyle"), "x").unwrap();
        std::fs::write(pack.join("Plain.dtstyle"), "x").unwrap();
        std::fs::write(pack.join("readme.txt"), "ignored").unwrap();

        // Missing user directory still returns sorted shipped looks
        let user = dir.path().join("user");
        let only_shipped = looks_in(&shipped, &user).unwrap();
        assert_eq!(only_shipped.len(), 2);
        assert_eq!((only_shipped[0].group.as_str(), only_shipped[0].name.as_str(), only_shipped[0].user), ("Color", "Warm", None));
        assert_eq!((only_shipped[1].group.as_str(), only_shipped[1].name.as_str(), only_shipped[1].user), ("Looks", "Plain", None));

        // User directory: valid style with &amp; and group prefix is added; corrupt or non-dtstyle files are skipped
        std::fs::create_dir_all(&user).unwrap();
        std::fs::write(user.join("custom.dtstyle"), "<darktable_style><info><name>Custom|B&amp;W Punch</name></info></darktable_style>").unwrap();
        std::fs::write(user.join("corrupt.dtstyle"), "<darktable_style>missing name</darktable_style>").unwrap();
        std::fs::write(user.join("notes.txt"), "<name>Ignored</name>").unwrap();

        let all = looks_in(&shipped, &user).unwrap();
        assert_eq!(all.len(), 3);
        let u = &all[2];
        assert_eq!((u.group.as_str(), u.name.as_str(), u.user), ("My Looks", "B&W Punch", Some(true)));
    }
}

