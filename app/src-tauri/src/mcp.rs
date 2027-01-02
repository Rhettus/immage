// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! `immage mcp`: a Model Context Protocol server on stdin and stdout, so an
//! agent can open a photo, look at it, measure it, develop it and export it.
//! With --allow-save it can also write the edit to the photo's sidecar.
//!
//! Each tool call goes to the open Immage window when the app accepts an
//! assistant (Preferences) and no private photo is open, and otherwise to a
//! private copy; mcp_window.rs chooses. The private copy runs as `immage
//! process` does (cli_process.rs): an engine of its own, on a copy of
//! darktable's data that nothing outlives, and the page's code in QuickJS
//! (cli/mcp.ts) holding one photo's Session. It starts on the first call that
//! needs it, not before. One thread works; stdin is read on another and handed
//! over a channel. Each request runs to completion before the next is read.
//! No lock is held between requests: the copy is made under the same locks as
//! `process`'s (instance.lock, then command-line/lock), and released when it
//! is done. A save takes save-edits.lock, then instance.lock exclusive, for
//! that one call.
//!
//! The protocol goes out through a duplicate of fd 1, and fd 1 itself points
//! at stderr, so nothing else in the process can write into it. Pixels never
//! enter QuickJS: the engine writes a frame to a file, which is read here.

use crate::cli::{failed, usage, Failure, FindPlaces, Output, VERSION};
use crate::mcp_window::{Event, Router, Timing};
use crate::cli_js::Script;
use crate::cli_process::{plain_path, tool_path, Private};
use crate::engine::Engine;
use crate::instance_lock::{self, LockError};
use crate::library_cmds::photo_candidate;
use crate::Places;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::HashSet;
use std::ffi::OsString;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

const PROTOCOL: &str = "2025-06-18";
// a frame's long edge: render's default and ceiling, image_stats' default
pub(crate) const RENDER_SIZE: i64 = 1024;
pub(crate) const STATS_SIZE: i64 = 512;
const MAX_SIZE: i64 = 4096;
const MIN_SIZE: i64 = 16;
pub(crate) const JPEG_QUALITY: u8 = 90;
// a message longer than this is not read
const MAX_MESSAGE: usize = 64 << 20;

// ------------------------------------------------------------------ framing

/// One message and whether it came with a Content-Length header, which the
/// reply then uses too. None at the end of the input.
fn read_message(r: &mut impl BufRead) -> std::io::Result<Option<(String, bool)>> {
    let bad = |what: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, what.to_string());
    loop {
        let mut line = String::new();
        if r.read_line(&mut line)? == 0 { return Ok(None); }
        let t = line.trim();
        if t.is_empty() { continue; }
        let head = t.as_bytes().get(..15).filter(|h| h.eq_ignore_ascii_case(b"content-length:"));
        if head.is_none() { return Ok(Some((t.to_string(), false))); }
        let n: usize = t[15..].trim().parse().map_err(|_| bad("bad Content-Length"))?;
        if n > MAX_MESSAGE { return Err(bad("message too long")); }
        // any other header, up to the blank line
        loop {
            line.clear();
            if r.read_line(&mut line)? == 0 { return Ok(None); }
            if line.trim().is_empty() { break; }
        }
        let mut body = vec![0; n];
        r.read_exact(&mut body)?;
        return Ok(Some((String::from_utf8_lossy(&body).into_owned(), true)));
    }
}

pub(crate) fn write_message(w: &mut impl Write, body: &Value, framed: bool) -> std::io::Result<()> {
    let text = body.to_string();
    if framed { write!(w, "Content-Length: {}\r\n\r\n{text}", text.len())?; } else { writeln!(w, "{text}")?; }
    w.flush()
}

// ----------------------------------------------------------------- protocol

/// What the tools are served from.
pub(crate) trait Tools {
    /// None: there is no such tool.
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>>;
    /// The agent's name and version, from `initialize`.
    fn client(&mut self, _name: &str, _version: &str) {}
    /// The id of the `tools/call` that is about to run.
    fn request(&mut self, _id: &Value) {}
    /// Whether the call that ran was cancelled by the agent: it is not answered.
    fn cancelled(&mut self) -> bool {
        false
    }
}

/// The private copy of Immage's engine and edit code, for the calls the
/// window does not take.
pub(crate) trait Headless {
    /// None: there is no such tool. Starts the copy on the first call.
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>>;
    /// A photo is open in it.
    fn has_photo(&self) -> bool;
    /// The engine stopped and could not be started again: the server ends.
    fn gone(&self) -> bool;
    /// Whether the app runs, for when the copy starts (it is asked once).
    fn app_open(&mut self, open: bool);
    /// A book tool (books_mcp.rs), answered here and never by the window; None
    /// when `name` is not one.
    fn books(&mut self, _name: &str, _args: &Value) -> Option<Result<Vec<Value>, String>> {
        None
    }
}

const INSTRUCTIONS: &str = "Immage edits photos in one of two modes, chosen for each call. Window mode: when the Immage app is open and the user allowed an assistant (Preferences > General > AI assistant) and no private photo is open, tools act on the photo open in the Immage window. The user chooses the photo; open_photo of another photo, close_photo, reset_edits and export are refused. Every change is one step in the window's History and is saved like the user's own edits; save_edits says so. render and image_stats are at most 2048 px. Headless mode: otherwise tools act on a private copy that nothing outlives; call open_photo with a path, and export or save_edits (with --allow-save) to keep the result. photo_info says which mode is in use (mode: window or headless). A reply that begins with a note about the mode says it changed; read it. A photo opened in headless mode stays in headless mode until close_photo.";

/// The server's instructions: the photo tools', then the book tools' (books_mcp.rs).
pub(crate) fn instructions() -> String {
    format!("{INSTRUCTIONS}{}", crate::books_mcp::INSTRUCTIONS)
}

pub(crate) struct Reply {
    pub(crate) body: Option<Value>,
    pub(crate) stop: bool,
}

fn rpc_error(id: Value, code: i64, message: &str) -> Reply {
    Reply { body: Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })), stop: false }
}

pub(crate) fn tool_text(text: impl Into<String>) -> Value {
    json!({ "type": "text", "text": text.into() })
}

pub(crate) fn handle(text: &str, tools: &mut dyn Tools) -> Reply {
    let Ok(msg) = serde_json::from_str::<Value>(text) else { return rpc_error(Value::Null, -32700, "parse error") };
    if !msg.is_object() { return rpc_error(Value::Null, -32600, "a request is one JSON object"); }
    // a message with no id is a notification, which is not answered; so is a
    // response from the client, which this server never asks for
    let Some(id) = msg.get("id").filter(|i| !i.is_null()).cloned() else { return Reply { body: None, stop: false } };
    let Some(method) = msg["method"].as_str() else {
        return if msg.get("result").is_some() || msg.get("error").is_some() { Reply { body: None, stop: false } }
        else { rpc_error(id, -32600, "no method") };
    };
    let mut stop = false;
    let result = match method {
        "initialize" => {
            let info = &msg["params"]["clientInfo"];
            let plain = |v: &Value, or: &str| v.as_str().filter(|s| !s.is_empty()).unwrap_or(or).chars().take(100).collect::<String>();
            tools.client(&plain(&info["name"], "unknown"), &plain(&info["version"], "0"));
            json!({
                "protocolVersion": PROTOCOL,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": { "name": "immage", "version": VERSION },
                "instructions": instructions(),
            })
        }
        "ping" => json!({}),
        "shutdown" => { stop = true; json!({}) }
        "tools/list" => {
            let mut tools = tool_list().as_array().cloned().unwrap_or_default();
            tools.extend(crate::books_mcp::tool_list());
            json!({ "tools": tools })
        }
        "tools/call" => {
            let Some(name) = msg["params"]["name"].as_str() else { return rpc_error(id, -32602, "tools/call needs a tool name") };
            let args = msg["params"].get("arguments").filter(|a| !a.is_null()).cloned().unwrap_or_else(|| json!({}));
            if !args.is_object() { return rpc_error(id, -32602, "arguments must be an object"); }
            tools.request(&id);
            let called = tools.call(name, &args);
            // a call the agent cancelled is not answered
            if tools.cancelled() { return Reply { body: None, stop: false }; }
            match called {
                None => return rpc_error(id, -32602, &format!("unknown tool {name}")),
                Some(Ok(content)) => json!({ "content": content, "isError": false }),
                Some(Err(message)) => json!({ "content": [tool_text(message)], "isError": true }),
            }
        }
        other => return rpc_error(id, -32601, &format!("unknown method {other}")),
    };
    Reply { body: Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })), stop }
}

/// The names `tools/list` gives: what the window's assistant link accepts.
pub(crate) fn tool_names() -> Vec<String> {
    tool_list().as_array().map(|l| l.iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn tool_list() -> Value {
    let size = |what: &str, default: i64| json!({ "type": "integer", "description": what, "minimum": MIN_SIZE, "maximum": MAX_SIZE, "default": default });
    let none = json!({ "type": "object", "properties": {}, "additionalProperties": false });
    let object = |props: Value, required: &[&str]| json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false });
    let text = |what: &str| json!({ "type": "string", "description": what });
    // a mask's component; the page checks it (mcp/masks.ts)
    let part = json!({ "type": "object", "required": ["type"], "properties": {
        "type": { "type": "string", "enum": ["ellipse", "gradient", "brush", "path", "luminance", "color", "subject", "background",
            "people", "sky", "water", "vegetation", "mountains", "ground", "architecture", "artificial_ground", "object", "face", "depth"] },
        "mode": { "type": "string", "enum": ["add", "subtract"] },
        "x": { "type": "number" }, "y": { "type": "number" }, "rx": { "type": "number" }, "ry": { "type": "number" },
        "angle": { "type": "number" }, "feather": { "type": "number" }, "width": { "type": "number" },
        "curvature": { "type": "number" },
        "points": { "type": "array", "items": { "type": "array", "items": { "type": "number" } } },
        "smooth": { "type": "array", "items": { "type": "boolean" } },
        "size": { "type": "number" }, "hardness": { "type": "number" }, "density": { "type": "number" },
        "lo": { "type": ["number", "null"] }, "hi": { "type": ["number", "null"] },
        "at": { "type": "array", "items": { "type": "number" } }, "half_width": { "type": "number" },
        "hue": { "type": "number" }, "chroma": { "type": "number" },
        "box": { "type": "array", "items": { "type": "number" } },
        "parts": { "type": "array", "items": { "type": "string" } },
        "near": { "type": "number" }, "far": { "type": "number" },
    } });
    let parts = |what: &str| json!({ "type": "array", "items": part, "description": what });
    let refine = json!({ "type": "object", "description": "Mask refinements in the panel's units: edge_aware and blur 0 to 100, detail (RAW only) and contrast -100 to 100.", "properties": {
        "edge_aware": { "type": "number" }, "blur": { "type": "number" }, "detail": { "type": "number" }, "contrast": { "type": "number" },
    } });
    let values = json!({ "type": "object", "additionalProperties": { "type": "number" }, "description": "The mask's own sliders by id (list_masks with controls true), and tool choices such as mod_contrast." });
    json!([
        {
            "name": "open_photo",
            "description": "Open a photo (RAW or image file) for viewing. Closes the photo opened before it. Nothing is written beside the photo. A photo never edited in Immage starts from the user's new-photo settings unless defaults is false.",
            "inputSchema": object(json!({
                "path": text("Full path of the photo file; a leading ~ is the home folder. A relative path is refused."),
                "defaults": { "type": "boolean", "default": true, "description": "Start a never-edited photo from the new-photo settings." },
            }), &["path"]),
        },
        {
            "name": "photo_info",
            "description": "Describe the open photo: path, size in pixels, whether it is RAW, camera, lens and exposure settings, and mode (window: the photo open in the Immage window; headless: a private copy). Says so when no photo is open.",
            "inputSchema": none,
        },
        {
            "name": "close_photo",
            "description": "Close the open photo and drop its unsaved edits.",
            "inputSchema": none,
        },
        {
            "name": "render",
            "description": "Render the open photo as it looks now, as a JPEG (sRGB). In the Immage window, at most 2048 px. With mask, the picture has that mask drawn over it in red, stronger where the mask is stronger, so you can check what it covers; a hidden mask is shown too.",
            "inputSchema": object(json!({ "size": size("Long edge in pixels.", RENDER_SIZE), "mask": text("A mask's name (list_masks) to draw over the picture.") }), &[]),
        },
        {
            "name": "image_stats",
            "description": "Measure the open photo as it looks now, on an 8-bit sRGB render: for red, green, blue and luminance (Rec. 709 weights on the 8-bit values), the minimum, maximum, mean, 1st, 50th and 99th percentiles, and how many pixels are 0 (clip_lo) or 255 (clip_hi). In the Immage window, size is at most 2048.",
            "inputSchema": object(json!({ "size": size("Long edge in pixels of the render measured.", STATS_SIZE) }), &[]),
        },
        {
            "name": "list_controls",
            "description": "List the Simple adjustment controls (sliders, switches, choices) that apply to the open photo, as Immage's editing panels show them: id, label, panel and section, kind, hard min and max, step, neutral value, current value, options for a choice, and units_example (how the neutral value reads in the panel). Without panel it returns the panel index (ids, titles, control counts) and the controls of the Basic panel; give a panel id for another panel. Panels marked edited_by_tool are normally set with a tool in the app (crop, tone mapper choice, negatives); their controls can be set here too. Control ids are what set_adjustments takes.",
            "inputSchema": object(json!({ "panel": text("Panel id from the index, e.g. basic, hsl, detail.") }), &[]),
        },
        {
            "name": "get_adjustments",
            "description": "Current values of Simple controls. Without ids: only the controls that differ from their neutral value (what has been edited), each with label, value and neutral. With ids: those controls.",
            "inputSchema": object(json!({ "ids": { "type": "array", "items": { "type": "string" }, "description": "Control ids." } }), &[]),
        },
        {
            "name": "set_adjustments",
            "description": "Set several Simple controls at once. values maps control ids (from list_controls) to numbers; for a choice or switch the number is one of its option values. Every entry is checked first: an unknown id, a value outside min and max, or a choice value that is not an option rejects the whole call and changes nothing (values are never clamped). A value off the step is snapped to it and the snapped value reported. Returns the applied ids, values_after for them and for any other control that changed because of the edit (a choice, a linked slider), and the new values can be measured with image_stats or render.",
            "inputSchema": object(json!({ "values": { "type": "object", "additionalProperties": { "type": "number" }, "description": "Control id to number, e.g. {\"exposure\": 0.5, \"highlights\": -30}." } }), &["values"]),
        },
        {
            "name": "auto",
            "description": "Run one of the editor's one-click auto tools on the open photo and return the Simple controls it changed. tone: Basic's Auto (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, and AgX's range when AgX is the tone mapper). agx_levels: AgX's auto tune levels. toneequal_exposure and toneequal_contrast: tone equalizer's auto boosts (the tone equalizer must be on). Auto white balance is not available here; set temp and tint with set_adjustments.",
            "inputSchema": object(json!({ "tool": { "type": "string", "enum": ["tone", "agx_levels", "toneequal_exposure", "toneequal_contrast"] } }), &["tool"]),
        },
        {
            "name": "list_modules",
            "description": "List the darktable modules Advanced mode can edit, with their title, group, whether they can be edited on this photo and their instances (priority, name, enabled, changed). Use the op names with module_schema, get_module and set_module.",
            "inputSchema": object(json!({ "active_only": { "type": "boolean", "default": false, "description": "Only modules switched on." } }), &[]),
        },
        {
            "name": "module_schema",
            "description": "A darktable module's editable fields: path, type, min, max, default, description and, for an enum, its named values. Arrays too large to edit field by field are listed under not_editable.",
            "inputSchema": object(json!({ "op": text("Module op from list_modules, e.g. exposure.") }), &["op"]),
        },
        {
            "name": "get_module",
            "description": "Read a module instance as darktable holds it: whether it is on and the fields that differ from darktable's defaults (all fields with all: true).",
            "inputSchema": object(json!({
                "op": text("Module op."),
                "instance": { "type": ["string", "integer"], "description": "Instance name or priority; the first instance by default." },
                "all": { "type": "boolean", "default": false },
            }), &["op"]),
        },
        {
            "name": "set_module",
            "description": "Edit a darktable module through the Advanced path. params maps field paths from module_schema to numbers (an enum also by its name, a switch by true or false); changing a field switches the module on. enabled switches it on or off. All fields are checked first: an unknown path, a value outside its limits or an unknown enum name rejects the whole call and changes nothing. Simple controls that read the same module are updated and reported in simple_controls_changed. Turning on a tone mapper while another is on is refused. A module is edited in place; instances cannot be added or moved here.",
            "inputSchema": object(json!({
                "op": text("Module op."),
                "instance": { "type": ["string", "integer"], "description": "Instance name or priority; the first instance by default." },
                "params": { "type": "object", "description": "Field path to value, e.g. {\"exposure\": 0.7}." },
                "enabled": { "type": "boolean" },
            }), &["op"]),
        },
        {
            "name": "list_presets",
            "description": "List the Editing Presets (built-in and the user's): id, name, group.",
            "inputSchema": none,
        },
        {
            "name": "apply_preset",
            "description": "Apply an Editing Preset to the open photo as the app does to a photo in the grid (its adjustments and module presets, not its metadata). Returns the Simple controls it changed.",
            "inputSchema": object(json!({ "name": text("Preset name, Group/Name, or id.") }), &["name"]),
        },
        {
            "name": "list_looks",
            "description": "List the Looks (film-style color looks): name and group.",
            "inputSchema": none,
        },
        {
            "name": "apply_look",
            "description": "Put a Look on the open photo, replacing the one it has. amount (0 to 100, default 100) is its strength; amount 0 shows none of it.",
            "inputSchema": object(json!({
                "name": text("Look name or Group/Name."),
                "amount": { "type": "number", "minimum": 0, "maximum": 100, "default": 100 },
            }), &["name"]),
        },
        {
            "name": "list_film_simulations",
            "description": "List the film simulations for the open photo: a spectral model of real film stocks (spektrafilm), exposed, developed and printed or scanned. Returns the films and print papers (id, name, type), the ready-made film and look presets, and what the photo has now (current). available is false when the film data is not installed on this computer; the user downloads it in Immage's Film Simulation panel. These are not the Looks of list_looks.",
            "inputSchema": none,
        },
        {
            "name": "apply_film_simulation",
            "description": "Turn the open photo into a film simulation, or change or turn off the one it has. With no arguments it turns on with the photo's last film settings. preset replaces every film setting; film and paper then change the stock on top of it. Choosing a film also sets its development time, and a slide film is scanned without a print. It replaces the tone mapper; exposure and white balance still apply and are best set first. While it is on, list_controls with panel film lists its other controls (film exposure, push and pull, print, grain, halation) for set_adjustments. Refused on a converted negative. Rendering is slower with it on.",
            "inputSchema": object(json!({
                "film": text("Film name or id from list_film_simulations, e.g. kodak_portra_400."),
                "paper": text("Print paper name or id, auto (the film's own paper), or scan (no print)."),
                "preset": text("Film preset name or id from list_film_simulations."),
                "enabled": { "type": "boolean", "default": true, "description": "false turns the film simulation off; give nothing else with it." },
            }), &[]),
        },
        {
            "name": "list_masks",
            "description": "List the photo's masks: name, invert, opacity, hidden, refine, parts (index, type, mode, geometry) and the adjustments that differ from neutral (module_off: the user switched its module off on this mask, so it has no effect). What these tools cannot change (Advanced mode modules, custom HSL colors, parametric, existing AI and darktable parts) is listed and kept as it is. controls true also lists the mask sliders and tool choices, for the one mask when mask is given.",
            "inputSchema": object(json!({ "mask": text("Only this mask."), "controls": { "type": "boolean", "default": false } }), &[]),
        },
        {
            "name": "add_mask",
            "description": "Add a mask with its own adjustments. Coordinates are 0 to 1 across the width and height of the picture render shows; rx, ry and a brush's size are fractions of its width. Parts: ellipse (x, y center, rx, ry, angle in degrees, feather 0 to 0.95 inward), gradient (x, y, angle, width as a fraction of the diagonal; full effect on the side opposite angle, fading toward it: angle 90 is full at the top, 0 full at the left; curvature -2 to 2 bends it into an arc, 0 straight: above 0 the full side bulges toward the fade at x, y, below 0 it hollows there), brush (points [[x,y],...], size, hardness, density), path (closed outline: 3 or more points as plain [[x,y],...] where Immage computes smooth curves, or 6-number Bézier points [x,y,c1x,c1y,c2x,c2y], optional smooth booleans, feather 0 to 1 outward), luminance (lo, hi in EV, null for an open end, feather; or at [x,y] to pick the range there, half_width EV either side), color (hue 0 to 1, width, feather, chroma; or at [x,y]). Luminance and color ranges narrow the other parts, or the whole photo alone, one of each. AI parts, made by Immage's own models: subject, background (everything but the subject), people, sky, water, vegetation, mountains, ground, architecture, artificial_ground; object (points [[x,y,include 1 or 0],...], box [x0,y0,x1,y1], or both); face (parts from face, skin, eyebrows, eyes, nose, lips, mouth, ears, hair, neck; points [[x,y],...] to pick faces, none for all; only with the Immage window); depth (near and far from 0, the nearest, to 1, or at [x,y]; feather 0 to 20). A model the user has not downloaded is refused and never downloaded here. A selection can take a minute; headless edges are traced outlines, harder around hair and fur. Each drawn or AI part after the first is added or subtracted by mode. invert inverts the finished mask: modes here are as drawn before it. Check the result with render and mask.",
            "inputSchema": object(json!({
                "parts": parts("The mask's components, in order."),
                "name": text("A name of its own; refused if taken. Default: after the first part, as in the app."),
                "invert": { "type": "boolean" }, "opacity": { "type": "number", "minimum": 0, "maximum": 100 },
                "refine": refine, "values": values,
            }), &["parts"]),
        },
        {
            "name": "edit_mask",
            "description": "Change a mask. Parts are as for add_mask (a gradient replaced without curvature keeps its bend); indexes are those list_masks gives before the call. In this order: duplicate_as (the other changes then apply to the copy, and the mask stays as it was), replace_part and remove_parts, add_parts, invert, opacity, hidden, refine, reset_adjustments, values, rename. Here mode is as shown: on an inverted mask, add adds to the area the mask affects. A mask keeps at least one part. Parametric, existing AI and darktable parts can be removed or kept, not changed; add_parts and replace_part can make new AI parts. One faulty entry refuses the whole call.",
            "inputSchema": object(json!({
                "mask": text("The mask's name."),
                "rename": text("Its new name."),
                "invert": { "type": "boolean" }, "opacity": { "type": "number", "minimum": 0, "maximum": 100 },
                "hidden": { "type": "boolean", "description": "true switches its adjustments off and keeps them." },
                "refine": refine, "values": values,
                "add_parts": parts("Components to append."),
                "replace_part": { "type": "object", "properties": { "index": { "type": "integer" }, "part": part }, "required": ["index", "part"] },
                "remove_parts": { "type": "array", "items": { "type": "integer" } },
                "reset_adjustments": { "type": "boolean", "description": "Set every adjustment of the mask back to neutral." },
                "duplicate_as": text("Copy the mask under this name first."),
            }), &["mask"]),
        },
        {
            "name": "delete_mask",
            "description": "Delete a mask and its adjustments.",
            "inputSchema": object(json!({ "mask": text("The mask's name.") }), &["mask"]),
        },
        {
            "name": "export",
            "description": "Export the open photo as it looks now to a file or folder; the photo itself and its sidecar are not changed. Never replaces a photo it did not export: with conflict overwrite, an existing photo file is refused unless this session exported it. A folder is made when missing. The format comes from out's extension when it has one, else format, else jpeg. Returns the path written, or status skipped when conflict is skip and the file exists.",
            "inputSchema": object(json!({
                "out": text("Full path of a file (its extension names the format) or of a folder; a leading ~ is the home folder. A relative path is refused."),
                "format": { "type": "string", "enum": ["jpeg", "tiff", "png", "webp", "jxl", "avif", "heif", "exr", "dng"] },
                "quality": { "type": "integer", "minimum": 1, "maximum": 100, "description": "For JPEG, WebP, JPEG XL, AVIF and HEIF; default 90." },
                "bpp": { "type": "integer", "description": "Bits per channel for TIFF and PNG (8, 16), JPEG XL (8 to 16), AVIF and HEIF (8, 10, 12), OpenEXR (16, 32)." },
                "color_space": { "type": "string", "enum": ["srgb", "adobergb", "displayp3", "prophoto"], "default": "srgb" },
                "long_edge": { "type": "integer", "minimum": 16, "description": "Longest side in pixels; the photo is not enlarged." },
                "export_preset": text("An export preset's name or id: its settings apply where the other arguments leave them open."),
                "conflict": { "type": "string", "enum": ["unique", "overwrite", "skip"], "default": "unique", "description": "When the file exists: number the new one, replace it, or leave it." },
            }), &["out"]),
        },
        {
            "name": "save_edits",
            "description": "Write the open photo's edits into its XMP sidecar, the edit Immage and darktable read back. Works only when the server was started with --allow-save and Immage is closed. Refused when nothing was edited since the photo was opened, or when the photo's sidecar changed since then. This is the only tool that writes beside the photo.",
            "inputSchema": none,
        },
        {
            "name": "reset_edits",
            "description": "Start the open photo over: reopen it as it was when open_photo opened it, dropping every edit made since. There is no undo or redo.",
            "inputSchema": none,
        },
    ])
}

// ----------------------------------------------------------- pixels, stats

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub(crate) fn base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..4 {
            if i <= chunk.len() { out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char); } else { out.push('='); }
        }
    }
    out
}

/// render's `mask`: the name of the mask to draw over the picture.
pub(crate) fn mask_arg(args: &Value) -> Result<Option<String>, String> {
    match args.get("mask") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(name)) if !name.is_empty() => Ok(Some(name.clone())),
        Some(_) => Err("mask is a mask's name (list_masks)".into()),
    }
}

/// The engine request for a mask's map over a `width` x `height` frame.
pub(crate) fn mask_map_request(name: &str, invert: bool, width: usize, height: usize, out: &Path) -> Value {
    json!({ "cmd": "mask_map", "name": name, "width": width, "height": height, "invert": invert, "out": out })
}

/// Draws the engine's mask map (one byte a pixel) over an RGB frame as red,
/// at half strength where the mask is whole.
pub(crate) fn tint_mask(rgb: &mut [u8], map: &[u8]) -> Result<(), String> {
    if rgb.len() != map.len() * 3 { return Err("the engine's mask map is not the frame's size".into()); }
    for (px, &m) in rgb.as_chunks_mut::<3>().0.iter_mut().zip(map) {
        // of 510, so a whole mask is half red
        let a = u32::from(m);
        px[0] = (u32::from(px[0]) + ((255 - u32::from(px[0])) * a + 255) / 510) as u8;
        px[1] = (u32::from(px[1]) - (u32::from(px[1]) * a + 255) / 510) as u8;
        px[2] = (u32::from(px[2]) - (u32::from(px[2]) * a + 255) / 510) as u8;
    }
    Ok(())
}

/// The engine's RGBA (`_write_rgba` in session.c) as RGB.
pub(crate) fn rgb_of(rgba: &[u8], width: usize, height: usize) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || rgba.len() != width * height * 4 {
        return Err("the engine's frame is not the size it reported".into());
    }
    let mut rgb = Vec::with_capacity(width * height * 3);
    for px in rgba.as_chunks::<4>().0 { rgb.extend(&px[..3]); }
    Ok(rgb)
}

pub(crate) fn jpeg(rgb: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode(rgb, width, height, image::ExtendedColorType::Rgb8)
        .map_err(|e| format!("cannot encode the frame: {e}"))?;
    Ok(out)
}

fn channel_stats(hist: &[u64; 256]) -> Value {
    let n: u64 = hist.iter().sum();
    let at = |p: u64| {
        let need = (n * p).div_ceil(100).max(1);
        let mut seen = 0;
        hist.iter().position(|c| { seen += c; seen >= need }).unwrap_or(0)
    };
    let sum: u64 = hist.iter().enumerate().map(|(v, c)| v as u64 * c).sum();
    json!({
        "min": hist.iter().position(|c| *c > 0).unwrap_or(0),
        "max": hist.iter().rposition(|c| *c > 0).unwrap_or(0),
        "mean": (sum as f64 / n.max(1) as f64 * 100.0).round() / 100.0,
        "p1": at(1), "p50": at(50), "p99": at(99),
        "clip_lo": hist[0], "clip_hi": hist[255],
    })
}

pub(crate) fn stats(rgb: &[u8], width: usize, height: usize) -> Value {
    let mut h = [[0u64; 256]; 4];
    for o in (0..rgb.len() / 3 * 3).step_by(3) {
        let p = &rgb[o..o + 3];
        for c in 0..3 { h[c][p[c] as usize] += 1; }
        let y = (2126 * u32::from(p[0]) + 7152 * u32::from(p[1]) + 722 * u32::from(p[2]) + 5000) / 10000;
        h[3][y as usize] += 1;
    }
    json!({
        "width": width, "height": height,
        "red": channel_stats(&h[0]), "green": channel_stats(&h[1]), "blue": channel_stats(&h[2]),
        "luminance": channel_stats(&h[3]),
    })
}

// ------------------------------------------------------------------- photo

/// The photo's sidecar as it was when the photo was opened, for a save to
/// check that nobody changed it since.
#[derive(Debug, Default, PartialEq)]
struct Sidecar {
    exists: bool,
    size: u64,
    modified: Option<std::time::SystemTime>,
    sha256: Option<String>,
}

fn sidecar_of(photo: &Path) -> Sidecar {
    let mut name = photo.as_os_str().to_owned();
    name.push(".xmp");
    let path = PathBuf::from(name);
    // a file that is there but cannot be read is not a missing one: it has no
    // hash, and a save refuses on that
    let Ok(meta) = std::fs::metadata(&path) else { return Sidecar::default() };
    Sidecar { exists: true, size: meta.len(), modified: meta.modified().ok(),
              sha256: std::fs::read(&path).ok().map(|bytes| format!("{:x}", Sha256::digest(bytes))) }
}

struct Opened {
    path: PathBuf,
    // the engine's id for it, which reset_edits forgets
    imgid: i64,
    // open_photo's `defaults`, which a reset opens it with again
    defaults: bool,
    sidecar: Sidecar,
    // an agent's edit since it was opened, which save_edits has to write
    changed: bool,
}

/// The tools the page's code (cli/mcp.ts) serves: the tool and its function.
const SCRIPT_TOOLS: [(&str, &str); 16] = [
    ("list_controls", "listControls"), ("get_adjustments", "getAdjustments"), ("set_adjustments", "setAdjustments"),
    ("auto", "auto"), ("list_modules", "listModules"), ("module_schema", "moduleSchema"), ("get_module", "getModule"),
    ("set_module", "setModule"), ("list_presets", "listPresets"), ("apply_preset", "applyPreset"),
    ("list_film_simulations", "listFilmSimulations"), ("apply_film_simulation", "applyFilmSimulation"),
    ("list_masks", "listMasks"), ("add_mask", "addMask"), ("edit_mask", "editMask"), ("delete_mask", "deleteMask"),
];
const OTHER_TOOLS: [&str; 10] = ["open_photo", "photo_info", "close_photo", "render", "image_stats", "list_looks", "apply_look", "reset_edits", "export", "save_edits"];
// the tools whose success is an edit of the open photo
const EDITING: [&str; 9] = ["set_adjustments", "set_module", "auto", "apply_preset", "apply_look", "apply_film_simulation",
                            "add_mask", "edit_mask", "delete_mask"];

/// The Looks as (name, group, path): the shipped ones and the user's own.
pub(crate) fn looks_list(looks: &Path, user_looks: &Path) -> Result<Vec<(String, String, String)>, String> {
    let list = crate::edit_cmds::looks_in(looks, user_looks)?;
    Ok(list.into_iter().map(|l| (l.name, l.group, l.path)).collect())
}

/// A Look by its name, or Group/Name, in any case: (name, path).
pub(crate) fn find_look_in(looks: Vec<(String, String, String)>, query: &str) -> Result<(String, String), String> {
    let q = query.to_lowercase();
    let hits: Vec<_> = looks.into_iter()
        .filter(|(n, g, _)| n.to_lowercase() == q || format!("{g}/{n}").to_lowercase() == q).collect();
    match hits.as_slice() {
        [(name, _, path)] => Ok((name.clone(), path.clone())),
        [] => Err(format!("no look is called {query}; list_looks shows them")),
        many => Err(format!("more than one look is called {query}; give Group/Name: {}",
                            many.iter().map(|(n, g, _)| format!("{g}/{n}")).collect::<Vec<_>>().join(", "))),
    }
}

fn size_arg(args: &Value, default: i64) -> Result<i64, String> {
    size_arg_max(args, default, MAX_SIZE)
}

/// `size`, a whole number from 16 to `max`; above it is refused, never made
/// smaller (the window's assistant link allows 2048).
pub(crate) fn size_arg_max(args: &Value, default: i64, max: i64) -> Result<i64, String> {
    match args.get("size") {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v.as_i64().filter(|n| (MIN_SIZE..=max).contains(n))
            .ok_or_else(|| format!("size is a whole number from {MIN_SIZE} to {max}")),
    }
}

struct Live {
    // dropped first, in this order: the engine quits before its folder goes
    script: Script,
    engine: Rc<RefCell<Engine>>,
    private: PathBuf,
    // the shipped Looks and the user's own (edit_cmds.rs, looks_in)
    looks: PathBuf,
    user_looks: PathBuf,
    // save_edits writes the photo's sidecar only when this was asked for at launch
    allow_save: bool,
    runtime: PathBuf,
    opened: Option<Opened>,
    // the engine stopped and could not be started again
    gone: bool,
    // overwrite may replace only what this run exported, never a photo it did not write
    exported: HashSet<String>,
}

impl Live {
    fn mcp(&self, name: &str, arg: &Value) -> Result<Value, String> {
        self.script.call_in("immageMcp", name, arg)
    }

    fn open_photo(&mut self, args: &Value) -> Result<Vec<Value>, String> {
        let path = args["path"].as_str().filter(|p| !p.is_empty()).ok_or("open_photo needs a path")?;
        let defaults = args.get("defaults").and_then(Value::as_bool).unwrap_or(true);
        let given = tool_path(path, "path")?;
        // before anything touches the file or its folder: a share that stalls
        // must not hold the server
        if !given.parent().is_none_or(crate::volumes::answering) {
            return Err(format!("the folder of {path} does not answer; the photo cannot be opened"));
        }
        let full = plain_path(given.canonicalize().map_err(|e| format!("cannot read {path}: {e}"))?);
        if !full.is_file() || !photo_candidate(&full) { return Err(format!("{path} is not a photo")); }
        // a link can lead to one
        crate::cli_process::sendable(&full)?;
        self.open_path(full, defaults)
    }

    fn open_path(&mut self, full: PathBuf, defaults: bool) -> Result<Vec<Value>, String> {
        // one photo at a time
        self.mcp("close", &Value::Null)?;
        self.forget_open()?;
        // before the import reads it
        let sidecar = sidecar_of(&full);
        let reply = self.engine.borrow_mut().request(json!({ "cmd": "import", "files": [&full] }))?;
        let images = reply["images"].as_array().map(Vec::as_slice).unwrap_or_default();
        let opened = self.open_imported(&full, images, defaults);
        let (imgid, info) = match opened {
            Ok(opened) => opened,
            Err(error) => {
                // no photo is open, so nothing else would drop these records: the
                // engine keeps a known photo's edit when its sidecar is gone, so an
                // edit reset meanwhile would come back, and save_edits would write it
                let _ = self.mcp("close", &Value::Null);
                let mut engine = self.engine.borrow_mut();
                let _ = engine.request(json!({ "cmd": "close" }));
                for id in images.iter().filter_map(|i| i["imgid"].as_i64()) {
                    engine.request(json!({ "cmd": "forget", "imgid": id }))
                        .map_err(|e| format!("{error} (and the photo could not be let go: {e})"))?;
                }
                return Err(error);
            }
        };
        self.opened = Some(Opened { path: full, imgid, defaults, sidecar, changed: false });
        Ok(vec![tool_text(add_mode(&serde_json::to_string_pretty(&info).unwrap_or_default(), "headless"))])
    }

    fn open_imported(&self, full: &Path, images: &[Value], defaults: bool) -> Result<(i64, Value), String> {
        // the photo itself (version 0, whose sidecar is <photo>.xmp, the one
        // save_edits watches), not a virtual copy
        let imgid = images.iter().find(|i| i["version"].as_i64() == Some(0) && i["copy"] != json!(true))
            .and_then(|i| i["imgid"].as_i64())
            .ok_or("this photo could not be read as itself: only a virtual copy of it was found")?;
        let info = self.mcp("open", &json!({ "path": full, "imgid": imgid, "defaults": defaults }))?;
        Ok((imgid, info))
    }

    // the engine's record of the photo that was open goes with it, so opening
    // it again reads its sidecar again (the stale check relies on that) and
    // none of this run's edits come back
    fn forget_open(&mut self) -> Result<(), String> {
        if let Some(o) = self.opened.take() {
            self.engine.borrow_mut().request(json!({ "cmd": "forget", "imgid": o.imgid }))?;
        }
        Ok(())
    }

    // the open photo's frame as RGB, with its size
    fn frame(&mut self, size: i64) -> Result<(Vec<u8>, usize, usize), String> {
        if self.opened.is_none() { return Err("no photo is open; call open_photo first".into()); }
        // nothing queued in the page's session before the engine renders
        self.mcp("settle", &Value::Null)?;
        let file = self.private.join("preview.rgba");
        let reply = self.engine.borrow_mut().request(json!({ "cmd": "preview", "size": size, "rgba": file }))?;
        let (w, h) = (reply["width"].as_u64().unwrap_or(0) as usize, reply["height"].as_u64().unwrap_or(0) as usize);
        let rgba = std::fs::read(&file).map_err(|e| format!("cannot read the frame: {e}"))?;
        Ok((rgb_of(&rgba, w, h)?, w, h))
    }

    // the frame with the mask drawn over it; the page says first that there is
    // such a mask, and whether it is inverted
    fn masked_frame(&mut self, size: i64, mask: &str) -> Result<(Vec<u8>, usize, usize), String> {
        if self.opened.is_none() { return Err("no photo is open; call open_photo first".into()); }
        let info = self.mcp("maskInfo", &json!({ "mask": mask }))?;
        let (mut rgb, w, h) = self.frame(size)?;
        let out = self.private.join("range.bin");
        self.engine.borrow_mut().request(mask_map_request(mask, info["invert"] == json!(true), w, h, &out))?;
        let map = std::fs::read(&out).map_err(|e| format!("cannot read the mask: {e}"))?;
        tint_mask(&mut rgb, &map)?;
        Ok((rgb, w, h))
    }

    fn looks(&self) -> Result<Vec<(String, String, String)>, String> {
        looks_list(&self.looks, &self.user_looks)
    }

    fn find_look(&self, query: &str) -> Result<(String, String), String> {
        find_look_in(self.looks()?, query)
    }

    // the photo as open_photo opened it: what the engine kept of this run's
    // edits goes with its record of the photo, and the file is read again
    fn reset_edits(&mut self) -> Result<Vec<Value>, String> {
        let Some(o) = self.opened.as_ref() else { return Err("no photo is open; call open_photo first".into()) };
        let (path, defaults) = (o.path.clone(), o.defaults);
        self.mcp("close", &Value::Null)?;
        self.forget_open()?;
        self.open_path(path, defaults)
    }

    fn run(&mut self, name: &str, args: &Value) -> Result<Vec<Value>, String> {
        let done = self.run_tool(name, args);
        // what the page's code says it changed, even when the tool then failed
        // part way; a call that set what was already set changed nothing
        if EDITING.contains(&name) && self.mcp("changed", &Value::Null).is_ok_and(|r| r["changed"] == json!(true)) {
            if let Some(o) = self.opened.as_mut() { o.changed = true; }
        }
        done
    }

    // the open photo as it looks now, to a file. no save first: an export
    // without a job writes the open photo's history itself (engine/main.c)
    fn export(&mut self, args: &Value) -> Result<Vec<Value>, String> {
        let Some(o) = self.opened.as_ref() else { return Err("no photo is open; call open_photo first".into()) };
        let (path, imgid) = (o.path.clone(), o.imgid);
        self.mcp("settle", &Value::Null)?;
        let (out, written) = crate::cli_process::export_open(&self.engine, &self.script, &path, imgid, args, &mut self.exported)?;
        Ok(vec![tool_text(json!({ "status": if written { "saved" } else { "skipped" }, "output": out.to_string_lossy() }).to_string())])
    }

    // the edit into the photo's XMP sidecar, the one thing here that writes
    // beside a photo. the engine runs without sidecars, so this save asks for one
    fn save_edits(&mut self) -> Result<Vec<Value>, String> {
        if !self.allow_save {
            return Err("saving is off: restart the server with --allow-save to let it write the photo's sidecar".into());
        }
        let Some(o) = self.opened.as_ref() else { return Err("no photo is open; call open_photo first".into()) };
        if !o.changed { return Err("nothing to save: no edit has been made since the photo was opened".into()); }
        let path = o.path.clone();
        // before the locks: a stalled share must not keep instance.lock
        if !path.parent().is_some_and(crate::volumes::answering) { return Err("the photo's folder does not answer; its sidecar cannot be written".into()); }
        // the page's queue is empty (and a failure it hit shows) before either
        // lock is taken, so they are held for the check and the save alone
        self.mcp("settle", &Value::Null)?;
        // save-edits.lock, then instance.lock, as `process --save-edits` takes them; nothing
        // else is held, and both go before the reply. the app or another save would
        // write the same sidecar
        let _one = crate::cli_process::save_edits_lock(&self.runtime).map_err(|f| f.text)?;
        let _app = instance_lock::exclusive(&self.runtime).map_err(|e| match e {
            LockError::Busy => "Quit Immage to save edits: it, or another command, is using its data".to_string(),
            LockError::Unavailable(e) => format!("cannot lock Immage's data: {e}"),
        })?;
        let then = &self.opened.as_ref().ok_or("no photo is open; call open_photo first")?.sidecar;
        let now = sidecar_of(&path);
        // a sidecar that is there but unreadable cannot be compared, and is not
        // known to be unchanged
        if (then.exists && then.sha256.is_none()) || (now.exists && now.sha256.is_none()) {
            return Err("the photo's sidecar exists but cannot be read, so a save could not tell whether it changed; fix its permissions and open the photo again".into());
        }
        if now != *then {
            return Err("the photo's edits changed since it was opened; open it again".into());
        }
        let reply = self.engine.borrow_mut().request(json!({ "cmd": "save", "sidecar": true }))?;
        // a second save in this session is not stale against its own write
        let now = sidecar_of(&path);
        if let Some(o) = self.opened.as_mut() { o.sidecar = now; }
        let mut sidecar = path.as_os_str().to_owned();
        sidecar.push(".xmp");
        Ok(vec![tool_text(json!({ "saved": true, "sidecar": PathBuf::from(sidecar).to_string_lossy(), "edited": reply["edited"] }).to_string())])
    }

    fn run_tool(&mut self, name: &str, args: &Value) -> Result<Vec<Value>, String> {
        if let Some((_, function)) = SCRIPT_TOOLS.iter().find(|(tool, _)| *tool == name) {
            // the presets are the user's, not the photo's
            if self.opened.is_none() && name != "list_presets" { return Err("no photo is open; call open_photo first".into()); }
            let reply = self.mcp(function, args)?;
            return Ok(vec![tool_text(reply.to_string())]);
        }
        match name {
            "open_photo" => self.open_photo(args),
            "photo_info" => {
                let info = self.mcp("info", &Value::Null)?;
                Ok(vec![tool_text(add_mode(&serde_json::to_string_pretty(&info).unwrap_or_default(), "headless"))])
            }
            "close_photo" => {
                self.mcp("close", &Value::Null)?;
                let had = self.opened.is_some();
                self.forget_open()?;
                Ok(vec![tool_text(if had { "closed" } else { "no photo was open" })])
            }
            "render" => {
                let size = size_arg(args, RENDER_SIZE)?;
                let (rgb, w, h) = match mask_arg(args)? {
                    Some(mask) => self.masked_frame(size, &mask)?,
                    None => self.frame(size)?,
                };
                let data = base64(&jpeg(&rgb, w as u32, h as u32)?);
                Ok(vec![json!({ "type": "image", "data": data, "mimeType": "image/jpeg" }), tool_text(format!("{w}x{h}"))])
            }
            "list_looks" => {
                let looks: Vec<Value> = self.looks()?.into_iter().map(|(name, group, _)| json!({ "name": name, "group": group })).collect();
                Ok(vec![tool_text(json!({ "looks": looks }).to_string())])
            }
            "apply_look" => {
                let query = args["name"].as_str().filter(|n| !n.is_empty()).ok_or("apply_look needs a name")?;
                let amount = match args.get("amount") {
                    None | Some(Value::Null) => None,
                    Some(v) => Some(v.as_f64().filter(|a| (0.0..=100.0).contains(a)).ok_or("amount is a number from 0 to 100")?),
                };
                if self.opened.is_none() { return Err("no photo is open; call open_photo first".into()); }
                let (name, path) = self.find_look(query)?;
                let reply = self.mcp("look", &json!({ "name": name, "path": path, "amount": amount }))?;
                Ok(vec![tool_text(reply.to_string())])
            }
            "reset_edits" => self.reset_edits(),
            "export" => self.export(args),
            "save_edits" => self.save_edits(),
            _ => {
                let (rgb, w, h) = self.frame(size_arg(args, STATS_SIZE)?)?;
                Ok(vec![tool_text(serde_json::to_string_pretty(&stats(&rgb, w, h)).unwrap_or_default())])
            }
        }
    }

    // a tool that failed may have taken the engine with it
    fn after_failure(&mut self, error: String) -> String {
        if self.engine.borrow_mut().request(json!({ "cmd": "version" })).is_ok() { return error; }
        if let Err(e) = self.engine.borrow_mut().respawn() {
            self.gone = true;
            return format!("{error}; the engine stopped and cannot start again: {e}");
        }
        self.opened = None;
        let _ = self.mcp("reset", &Value::Null);
        format!("{error}; the engine stopped and was started again. The open photo and its unsaved edits were lost: open the photo again")
    }
}

impl Live {
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
        if !OTHER_TOOLS.contains(&name) && !SCRIPT_TOOLS.iter().any(|(tool, _)| *tool == name) { return None; }
        Some(self.run(name, args).map_err(|e| self.after_failure(e)))
    }
}

/// `info`'s JSON text with `mode` added; any other text as it is.
pub(crate) fn add_mode(text: &str, mode: &str) -> String {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(mut o)) => {
            o.insert("mode".into(), json!(mode));
            serde_json::to_string_pretty(&Value::Object(o)).unwrap_or_else(|_| text.to_string())
        }
        _ => text.to_string(),
    }
}

// ---------------------------------------------------------- the private copy

/// The private copy as one value: `live` drops before `_private`, so the
/// engine has quit when its folder goes.
struct Started {
    live: Live,
    _private: Private,
}

/// The private copy, started by the first call that needs it.
struct LazyHeadless<'a> {
    runtime: PathBuf,
    places: FindPlaces<'a>,
    allow_save: bool,
    // whether the app runs, if already asked
    app_open: Option<bool>,
    started: Option<Started>,
    // a failed engine stopped the server
    gone: bool,
    books: crate::books_mcp::BookTools<'a>,
}

impl LazyHeadless<'_> {
    fn start(&mut self) -> Result<Started, Failure> {
        let runtime = self.runtime.as_path();
        let script = Script::new(runtime).map_err(failed)?;
        let Places { engine: bin, looks, models } = (self.places)(runtime).map_err(failed)?;
        // two engines on one GPU share its memory. asked before the copy
        let small = self.app_open.unwrap_or_else(|| instance_lock::in_use(runtime));
        let private = {
            // waits, as another run asking whether the app is open has it alone for a moment
            let _lock = instance_lock::for_app(runtime)
                .map_err(|()| crate::cli::locked(LockError::Busy, "a restore is running; try again when it has finished"))?;
            // as the app does when it starts, for a computer that has not run 0.53.0 yet
            if let Err(e) = crate::model_dirs::migrate(runtime, &models) {
                eprintln!("immage: cannot move a model folder: {e}");
            }
            Private::new(runtime, small)?
        };
        crate::cli_process::share_aidenoise_cache(runtime);
        let engine = Engine::spawn_without_sidecars(&bin, &private.dir, &models)
            .map_err(|e| failed(format!("cannot start {}: {e}", bin.display())))?;
        let engine = Rc::new(RefCell::new(engine));
        script.attach(&engine, &private.dir).map_err(failed)?;
        script.models(&models);
        let live = Live { script, engine, private: private.dir.clone(), looks, user_looks: runtime.join("looks"),
                          allow_save: self.allow_save, runtime: runtime.to_path_buf(), opened: None, gone: false, exported: HashSet::new() };
        Ok(Started { live, _private: private })
    }
}

impl Headless for LazyHeadless<'_> {
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
        if !OTHER_TOOLS.contains(&name) && !SCRIPT_TOOLS.iter().any(|(tool, _)| *tool == name) { return None; }
        if self.started.is_none() {
            match self.start() {
                Ok(s) => self.started = Some(s),
                Err(f) => return Some(Err(f.text)),
            }
        }
        let started = self.started.as_mut()?;
        let reply = started.live.call(name, args);
        if started.live.gone { self.gone = true; }
        reply
    }

    fn has_photo(&self) -> bool {
        self.started.as_ref().is_some_and(|s| s.live.opened.is_some())
    }

    fn gone(&self) -> bool {
        self.gone
    }

    fn app_open(&mut self, open: bool) {
        self.app_open = Some(open);
    }

    fn books(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
        // a bug in one book tool fails that call, not the server and the photo it has open
        let books = std::panic::AssertUnwindSafe(&mut self.books);
        std::panic::catch_unwind(move || { let books = books; books.0.call(name, args) })
            .unwrap_or_else(|_| Some(Err(format!("{name} failed inside Immage; try again, or another way"))))
    }
}

// ------------------------------------------------------------------- start

// where the protocol goes. on unix a copy of fd 1, which then points at
// stderr, so a stray print cannot corrupt the stream. the copy is not
// inherited by the engine
#[cfg(unix)]
fn protocol_stream() -> std::io::Result<Box<dyn Write>> {
    use std::os::fd::FromRawFd;
    // SAFETY: plain fd calls; the new descriptor is owned by the File alone
    unsafe {
        let fd = libc::fcntl(1, libc::F_DUPFD_CLOEXEC, 3);
        if fd < 0 { return Err(std::io::Error::last_os_error()); }
        let own = std::fs::File::from_raw_fd(fd);
        if libc::dup2(2, 1) < 0 { return Err(std::io::Error::last_os_error()); }
        Ok(Box::new(own))
    }
}

// immage-cli.exe passes stdout on; this program writes nothing else there
#[cfg(not(unix))]
fn protocol_stream() -> std::io::Result<Box<dyn Write>> {
    Ok(Box::new(std::io::stdout()))
}

fn options(args: &[OsString]) -> Result<bool, Failure> {
    let mut allow_save = false;
    for a in args {
        match a.to_string_lossy().as_ref() {
            "--allow-save" => allow_save = true,
            "--json" => {}
            other => return Err(usage(format!("mcp has no option {other}"))),
        }
    }
    Ok(allow_save)
}

pub(crate) fn run(args: &[OsString], runtime: &Path, places: FindPlaces) -> Result<Output, Failure> {
    let allow_save = options(args)?;
    let out = protocol_stream().map_err(|e| failed(format!("cannot take over standard output: {e}")))?;
    // stdin on a thread of its own, so a tool never waits for the next line
    let (tx, rx) = std::sync::mpsc::channel::<Event>();
    let stdin_tx = tx.clone();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        while let Ok(Some((text, framed))) = read_message(&mut stdin) {
            if stdin_tx.send(Event::Stdin(text, framed)).is_err() { return; }
        }
        let _ = stdin_tx.send(Event::StdinEnd);
    });
    let books = crate::books_mcp::BookTools::new(runtime.to_path_buf(), places);
    let headless = LazyHeadless { runtime: runtime.to_path_buf(), places, allow_save, app_open: None, started: None, gone: false, books };
    let mut router = Router::new(headless, runtime.to_path_buf(), out, tx, rx, Timing::default());
    // the end of the input, or shutdown
    while let Some((text, framed)) = router.next_message() {
        let reply = handle(&text, &mut router);
        if let Some(body) = reply.body {
            if router.write(&body, framed).is_err() { break; }
        }
        if reply.stop || router.headless.gone() { break; }
    }
    let ok = !router.headless.gone();
    // the engine quits before its folder goes
    drop(router);
    Ok(Output { code: if ok { 0 } else { crate::cli::FAILED }, text: String::new(), json: json!({ "ok": ok }) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    struct Fake;

    impl Tools for Fake {
        fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
            match name {
                "echo" => Some(Ok(vec![tool_text(args.to_string())])),
                "bad" => Some(Err("it failed".into())),
                _ => None,
            }
        }
    }

    fn ask(text: &str) -> Value {
        handle(text, &mut Fake).body.unwrap()
    }

    #[test]
    fn reads_lines_and_content_length_messages() {
        let mut r = Cursor::new(b"\n{\"a\":1}\nContent-Length: 7\r\nX-Other: 1\r\n\r\n{\"b\":2}content-length:2\r\n\r\n{}".to_vec());
        assert_eq!(read_message(&mut r).unwrap(), Some(("{\"a\":1}".into(), false)));
        assert_eq!(read_message(&mut r).unwrap(), Some(("{\"b\":2}".into(), true)));
        assert_eq!(read_message(&mut r).unwrap(), Some(("{}".into(), true)));
        assert_eq!(read_message(&mut r).unwrap(), None);
        assert!(read_message(&mut Cursor::new(b"Content-Length: x\r\n\r\n".to_vec())).is_err());
        assert_eq!(read_message(&mut Cursor::new(b"Content-Length: 5\r\n\r\n{}".to_vec())).map_err(|e| e.kind()), Err(std::io::ErrorKind::UnexpectedEof));
        // a multi-byte character in a header's place does not split a boundary
        assert!(read_message(&mut Cursor::new("ééééééééé\n".as_bytes().to_vec())).unwrap().is_some());
        // Content-Length above MAX_MESSAGE is refused without allocating
        let huge = format!("Content-Length: {}\r\n\r\n", MAX_MESSAGE + 1);
        let err = read_message(&mut Cursor::new(huge.into_bytes())).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::InvalidData);
        assert!(err.to_string().contains("too long"));
        // Invalid UTF-8 on a line is an I/O error
        let bad_utf8 = read_message(&mut Cursor::new(vec![0xff, 0xfe, b'\n'])).unwrap_err();
        assert_eq!(bad_utf8.kind(), std::io::ErrorKind::InvalidData);
        // EOF while reading headers ends cleanly with None
        assert_eq!(read_message(&mut Cursor::new(b"Content-Length: 2\r\nX-Only: 1".to_vec())).unwrap(), None);
    }

    #[test]
    fn replies_in_the_framing_asked_with() {
        let (mut line, mut framed) = (Vec::new(), Vec::new());
        write_message(&mut line, &json!({ "a": 1 }), false).unwrap();
        write_message(&mut framed, &json!({ "a": 1 }), true).unwrap();
        assert_eq!(String::from_utf8(line).unwrap(), "{\"a\":1}\n");
        assert_eq!(String::from_utf8(framed).unwrap(), "Content-Length: 7\r\n\r\n{\"a\":1}");
    }

    #[test]
    fn answers_the_methods_it_has() {
        let r = ask(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#);
        assert_eq!((r["id"].clone(), r["result"]["protocolVersion"].clone(), r["result"]["serverInfo"]["name"].clone()),
                   (json!(1), json!("2025-06-18"), json!("immage")));
        assert_eq!(r["result"]["capabilities"]["tools"]["listChanged"], json!(false));
        assert_eq!(ask(r#"{"id":"a","method":"ping"}"#)["result"], json!({}));
        let names: Vec<_> = ask(r#"{"id":2,"method":"tools/list"}"#)["result"]["tools"].as_array().unwrap().iter()
            .map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["open_photo", "photo_info", "close_photo", "render", "image_stats", "list_controls", "get_adjustments",
                           "set_adjustments", "auto", "list_modules", "module_schema", "get_module", "set_module", "list_presets",
                           "apply_preset", "list_looks", "apply_look", "list_film_simulations", "apply_film_simulation", "list_masks", "add_mask", "edit_mask", "delete_mask",
                           "export", "save_edits", "reset_edits",
                           // the book tools, the server's own (books_mcp.rs)
                           "list_folders", "find_photos", "contact_sheet", "look_closer", "list_books", "read_book",
                           "create_book", "edit_book", "check_book", "show_spreads", "open_in_immage",
                           "check_printers", "list_versions", "restore_version", "duplicate_book",
                           "list_people", "draft_book", "export_book", "delete_book", "undelete_book"]);
        // every tool listed is one this server serves
        for n in &names {
            assert!(OTHER_TOOLS.contains(&n.as_str()) || SCRIPT_TOOLS.iter().any(|(t, _)| t == n)
                    || crate::books_mcp::TOOLS.contains(&n.as_str()), "{n}");
        }
        assert!(handle(r#"{"id":3,"method":"shutdown"}"#, &mut Fake).stop);
    }

    #[test]
    fn notifications_get_no_answer_and_mistakes_get_errors() {
        for n in [r#"{"method":"notifications/initialized"}"#, r#"{"method":"notifications/cancelled","params":{"requestId":1}}"#,
                  r#"{"id":4,"result":{}}"#] {
            assert!(handle(n, &mut Fake).body.is_none(), "{n}");
        }
        let code = |text: &str| ask(text)["error"]["code"].as_i64().unwrap();
        assert_eq!(code(r#"{"id":1,"method":"nope"}"#), -32601);
        assert_eq!(code("{not json"), -32700);
        assert_eq!(code("[1]"), -32600);
        assert_eq!(code(r#"{"id":1}"#), -32600);
        assert_eq!(code(r#"{"id":1,"method":"tools/call","params":{}}"#), -32602);
        assert_eq!(code(r#"{"id":1,"method":"tools/call","params":{"name":"x"}}"#), -32602);
        assert_eq!(code(r#"{"id":1,"method":"tools/call","params":{"name":"echo","arguments":[1]}}"#), -32602);
    }

    #[test]
    fn a_tool_failure_is_a_result_not_a_protocol_error() {
        let call = |name: &str| ask(&format!(r#"{{"id":1,"method":"tools/call","params":{{"name":"{name}","arguments":{{"k":1}}}}}}"#));
        let ok = call("echo");
        assert_eq!((ok["result"]["isError"].clone(), ok["result"]["content"][0]["text"].clone()), (json!(false), json!("{\"k\":1}")));
        let bad = call("bad");
        assert_eq!((bad["result"]["isError"].clone(), bad["result"]["content"][0]["text"].clone()), (json!(true), json!("it failed")));
    }

    #[test]
    fn base64_matches_the_rfc_vectors() {
        for (plain, coded) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")] {
            assert_eq!(base64(plain.as_bytes()), coded);
        }
        assert_eq!(base64(&[0xff, 0xfe, 0xfd]), "//79");
    }

    #[test]
    fn frames_are_trimmed_encoded_and_measured() {
        // 2x2 RGBA: black, white, pure red, pure green
        let rgba = [0, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 255, 0, 255, 0, 255];
        let rgb = rgb_of(&rgba, 2, 2).unwrap();
        assert_eq!(rgb, [0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 255, 0]);
        assert!(rgb_of(&rgba, 3, 2).is_err());
        let s = stats(&rgb, 2, 2);
        assert_eq!((s["width"].clone(), s["red"]["max"].clone(), s["red"]["min"].clone(), s["red"]["clip_lo"].clone(), s["red"]["clip_hi"].clone()),
                   (json!(2), json!(255), json!(0), json!(2), json!(2)));
        assert_eq!((s["red"]["mean"].clone(), s["blue"]["mean"].clone(), s["blue"]["clip_hi"].clone()), (json!(127.5), json!(63.75), json!(1)));
        // 0.2126 * 255 = 54.2 for red, 0.7152 * 255 = 182.4 for green
        assert_eq!((s["luminance"]["min"].clone(), s["luminance"]["max"].clone(), s["luminance"]["p50"].clone(), s["luminance"]["p99"].clone()),
                   (json!(0), json!(255), json!(54), json!(255)));
        let data = jpeg(&rgb, 2, 2).unwrap();
        assert_eq!(&data[..2], &[0xff, 0xd8]);
        assert_eq!(image::load_from_memory(&data).unwrap().to_rgb8().dimensions(), (2, 2));
    }

    #[test]
    fn a_mask_is_drawn_in_red_as_strong_as_it_is() {
        let mut rgb = [100, 200, 40, 100, 200, 40, 100, 200, 40];
        tint_mask(&mut rgb, &[0, 255, 51]).unwrap();
        assert_eq!(rgb, [100, 200, 40, 178, 100, 20, 116, 180, 36]);
        assert!(tint_mask(&mut rgb, &[0, 0]).is_err());
        assert_eq!(mask_arg(&json!({})).unwrap(), None);
        assert_eq!(mask_arg(&json!({ "mask": "Sky" })).unwrap(), Some("Sky".into()));
        assert!(mask_arg(&json!({ "mask": 1 })).is_err() && mask_arg(&json!({ "mask": "" })).is_err());
        let r = mask_map_request("Sky", true, 4, 3, Path::new("/x/range.bin"));
        assert_eq!(r, json!({ "cmd": "mask_map", "name": "Sky", "width": 4, "height": 3, "invert": true, "out": "/x/range.bin" }));
    }

    #[test]
    fn options_and_sidecars() {
        let args = |a: &[&str]| a.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(options(&args(&[])).unwrap(), false);
        assert!(options(&args(&["--allow-save"])).unwrap());
        assert_eq!(options(&args(&["--bogus"])).unwrap_err().code, crate::cli::USAGE);
        let d = std::env::temp_dir().join(format!("immage-mcp-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let photo = d.join("a.orf");
        assert_eq!(sidecar_of(&photo), Sidecar::default());
        std::fs::write(d.join("a.orf.xmp"), "abc").unwrap();
        let s = sidecar_of(&photo);
        assert!(s.exists && s.size == 3);
        assert_eq!(s.sha256.as_deref(), Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"));
        // any change shows, even of one byte with the size kept (a save checks this before it writes)
        std::fs::write(d.join("a.orf.xmp"), "abd").unwrap();
        assert_ne!(sidecar_of(&photo), s);
        std::fs::remove_file(d.join("a.orf.xmp")).unwrap();
        assert_eq!(sidecar_of(&photo), Sidecar::default());
        // a sidecar that cannot be read still exists, and has no hash
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(d.join("a.orf.xmp"), "abc").unwrap();
            std::fs::set_permissions(d.join("a.orf.xmp"), std::fs::Permissions::from_mode(0)).unwrap();
            // a user with the right to read anything (root) still reads it
            let s = sidecar_of(&photo);
            assert!(s.exists && (s.sha256.is_none() || std::fs::read(d.join("a.orf.xmp")).is_ok()));
            std::fs::set_permissions(d.join("a.orf.xmp"), std::fs::Permissions::from_mode(0o644)).unwrap();
            std::fs::remove_file(d.join("a.orf.xmp")).unwrap();
        }
        std::fs::remove_dir_all(d).unwrap();
        assert!(size_arg(&json!({}), 9).unwrap() == 9 && size_arg(&json!({ "size": 4097 }), 9).is_err() && size_arg(&json!({ "size": 4096 }), 9).is_ok());
    }
}
