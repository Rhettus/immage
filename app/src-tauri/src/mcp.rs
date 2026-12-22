// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! `immage mcp`: a Model Context Protocol server on stdin and stdout, so an
//! agent can open a photo, look at it and measure it. Not offered yet: it is
//! left out of --help and the guide until the tools are complete.
//!
//! It runs as `immage process` does (cli_process.rs): an engine of its own, on
//! a copy of darktable's data that nothing outlives, and the page's code in
//! QuickJS (cli/mcp.ts) holding one photo's Session. One thread works; stdin is
//! read on another and handed over a channel. Each request runs to completion
//! before the next is read. No lock is held between requests: the copy is made
//! under the same locks as `process`'s (instance.lock, then command-line/lock),
//! and released when it is done.
//!
//! The protocol goes out through a duplicate of fd 1, and fd 1 itself points
//! at stderr, so nothing else in the process can write into it. Pixels never
//! enter QuickJS: the engine writes a frame to a file, which is read here.

use crate::cli::{failed, usage, Failure, FindPlaces, Output, VERSION};
use crate::cli_js::Script;
use crate::cli_process::{plain_path, Private};
use crate::engine::Engine;
use crate::instance_lock::{self, LockError};
use crate::library_cmds::photo_candidate;
use crate::Places;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::ffi::OsString;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

const PROTOCOL: &str = "2025-06-18";
// a frame's long edge: render's default and ceiling, image_stats' default
const RENDER_SIZE: i64 = 1024;
const STATS_SIZE: i64 = 512;
const MAX_SIZE: i64 = 4096;
const MIN_SIZE: i64 = 16;
const JPEG_QUALITY: u8 = 90;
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

fn write_message(w: &mut impl Write, body: &Value, framed: bool) -> std::io::Result<()> {
    let text = body.to_string();
    if framed { write!(w, "Content-Length: {}\r\n\r\n{text}", text.len())?; } else { writeln!(w, "{text}")?; }
    w.flush()
}

// ----------------------------------------------------------------- protocol

/// What the tools are served from.
trait Tools {
    /// None: there is no such tool.
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>>;
}

struct Reply {
    body: Option<Value>,
    stop: bool,
}

fn rpc_error(id: Value, code: i64, message: &str) -> Reply {
    Reply { body: Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })), stop: false }
}

fn tool_text(text: impl Into<String>) -> Value {
    json!({ "type": "text", "text": text.into() })
}

fn handle(text: &str, tools: &mut dyn Tools) -> Reply {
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
        "initialize" => json!({
            "protocolVersion": PROTOCOL,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "immage", "version": VERSION },
        }),
        "ping" => json!({}),
        "shutdown" => { stop = true; json!({}) }
        "tools/list" => json!({ "tools": tool_list() }),
        "tools/call" => {
            let Some(name) = msg["params"]["name"].as_str() else { return rpc_error(id, -32602, "tools/call needs a tool name") };
            let args = msg["params"].get("arguments").filter(|a| !a.is_null()).cloned().unwrap_or_else(|| json!({}));
            if !args.is_object() { return rpc_error(id, -32602, "arguments must be an object"); }
            match tools.call(name, &args) {
                None => return rpc_error(id, -32602, &format!("unknown tool {name}")),
                Some(Ok(content)) => json!({ "content": content, "isError": false }),
                Some(Err(message)) => json!({ "content": [tool_text(message)], "isError": true }),
            }
        }
        other => return rpc_error(id, -32601, &format!("unknown method {other}")),
    };
    Reply { body: Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })), stop }
}

fn tool_list() -> Value {
    let size = |what: &str, default: i64| json!({ "type": "integer", "description": what, "minimum": MIN_SIZE, "maximum": MAX_SIZE, "default": default });
    json!([
        {
            "name": "open_photo",
            "description": "Open a photo (RAW or image file) for viewing. Closes the photo opened before it. Nothing is written beside the photo. A photo never edited in Immage starts from the user's new-photo settings unless defaults is false.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Path of the photo file." },
                    "defaults": { "type": "boolean", "default": true, "description": "Start a never-edited photo from the new-photo settings." },
                },
                "required": ["path"],
                "additionalProperties": false,
            },
        },
        {
            "name": "photo_info",
            "description": "Describe the open photo: path, size in pixels, whether it is RAW, camera, lens and exposure settings. Says so when no photo is open.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        },
        {
            "name": "close_photo",
            "description": "Close the open photo and drop its unsaved edits.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
        },
        {
            "name": "render",
            "description": "Render the open photo as it looks now, as a JPEG (sRGB).",
            "inputSchema": {
                "type": "object",
                "properties": { "size": size("Long edge in pixels.", RENDER_SIZE) },
                "additionalProperties": false,
            },
        },
        {
            "name": "image_stats",
            "description": "Measure the open photo as it looks now, on an 8-bit sRGB render: for red, green, blue and luminance (Rec. 709 weights on the 8-bit values), the minimum, maximum, mean, 1st, 50th and 99th percentiles, and how many pixels are 0 (clip_lo) or 255 (clip_hi).",
            "inputSchema": {
                "type": "object",
                "properties": { "size": size("Long edge in pixels of the render measured.", STATS_SIZE) },
                "additionalProperties": false,
            },
        },
    ])
}

// ----------------------------------------------------------- pixels, stats

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..4 {
            if i <= chunk.len() { out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char); } else { out.push('='); }
        }
    }
    out
}

/// The engine's RGBA (`_write_rgba` in session.c) as RGB.
fn rgb_of(rgba: &[u8], width: usize, height: usize) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || rgba.len() != width * height * 4 {
        return Err("the engine's frame is not the size it reported".into());
    }
    let mut rgb = Vec::with_capacity(width * height * 3);
    for px in rgba.chunks_exact(4) { rgb.extend(&px[..3]); }
    Ok(rgb)
}

fn jpeg(rgb: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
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

fn stats(rgb: &[u8], width: usize, height: usize) -> Value {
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
/// check that nobody changed it since (a later stage).
#[derive(Debug, Default, PartialEq)]
#[allow(dead_code)]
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
    let (Ok(meta), Ok(bytes)) = (std::fs::metadata(&path), std::fs::read(&path)) else { return Sidecar::default() };
    Sidecar { exists: true, size: meta.len(), modified: meta.modified().ok(), sha256: Some(format!("{:x}", Sha256::digest(bytes))) }
}

#[allow(dead_code)]
struct Opened {
    path: PathBuf,
    sidecar: Sidecar,
}

fn size_arg(args: &Value, default: i64) -> Result<i64, String> {
    match args.get("size") {
        None | Some(Value::Null) => Ok(default),
        Some(v) => v.as_i64().filter(|n| (MIN_SIZE..=MAX_SIZE).contains(n))
            .ok_or_else(|| format!("size is a whole number from {MIN_SIZE} to {MAX_SIZE}")),
    }
}

struct Live<'a> {
    script: &'a Script,
    engine: &'a Rc<RefCell<Engine>>,
    private: PathBuf,
    // kept for the save tool (a later stage)
    #[allow(dead_code)]
    allow_save: bool,
    opened: Option<Opened>,
    // the engine stopped and could not be started again
    gone: bool,
}

impl Live<'_> {
    fn mcp(&self, name: &str, arg: &Value) -> Result<Value, String> {
        self.script.call_in("immageMcp", name, arg)
    }

    fn open_photo(&mut self, args: &Value) -> Result<Vec<Value>, String> {
        let path = args["path"].as_str().filter(|p| !p.is_empty()).ok_or("open_photo needs a path")?;
        let defaults = args.get("defaults").and_then(Value::as_bool).unwrap_or(true);
        let full = plain_path(Path::new(path).canonicalize().map_err(|e| format!("cannot read {path}: {e}"))?);
        if !full.is_file() || !photo_candidate(&full) { return Err(format!("{path} is not a photo")); }
        // one photo at a time
        self.mcp("close", &Value::Null)?;
        self.opened = None;
        // before the import reads it
        let sidecar = sidecar_of(&full);
        let reply = self.engine.borrow_mut().request(json!({ "cmd": "import", "files": [&full] }))?;
        let images = reply["images"].as_array().map(Vec::as_slice).unwrap_or_default();
        // the photo itself, not its virtual copies
        let imgid = images.iter().find(|i| i["copy"] != json!(true)).or(images.first())
            .and_then(|i| i["imgid"].as_i64()).ok_or("this photo could not be read")?;
        let info = self.mcp("open", &json!({ "path": &full, "imgid": imgid, "defaults": defaults }))?;
        self.opened = Some(Opened { path: full, sidecar });
        Ok(vec![tool_text(serde_json::to_string_pretty(&info).unwrap_or_default())])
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

    fn run(&mut self, name: &str, args: &Value) -> Result<Vec<Value>, String> {
        match name {
            "open_photo" => self.open_photo(args),
            "photo_info" => {
                let info = self.mcp("info", &Value::Null)?;
                Ok(vec![tool_text(serde_json::to_string_pretty(&info).unwrap_or_default())])
            }
            "close_photo" => {
                self.mcp("close", &Value::Null)?;
                let had = self.opened.take().is_some();
                Ok(vec![tool_text(if had { "closed" } else { "no photo was open" })])
            }
            "render" => {
                let (rgb, w, h) = self.frame(size_arg(args, RENDER_SIZE)?)?;
                let data = base64(&jpeg(&rgb, w as u32, h as u32)?);
                Ok(vec![json!({ "type": "image", "data": data, "mimeType": "image/jpeg" }), tool_text(format!("{w}x{h}"))])
            }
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

impl Tools for Live<'_> {
    fn call(&mut self, name: &str, args: &Value) -> Option<Result<Vec<Value>, String>> {
        if !["open_photo", "photo_info", "close_photo", "render", "image_stats"].contains(&name) { return None; }
        Some(self.run(name, args).map_err(|e| self.after_failure(e)))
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
    let mut out = protocol_stream().map_err(|e| failed(format!("cannot take over standard output: {e}")))?;
    let script = Script::new(runtime).map_err(failed)?;
    let Places { engine: bin, models, .. } = places(runtime).map_err(failed)?;
    // two engines on one GPU share its memory. asked before the copy
    let small = instance_lock::in_use(runtime);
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
    // declared after `private`, so it has stopped before its folder goes
    let engine = Engine::spawn_without_sidecars(&bin, &private.dir, &models)
        .map_err(|e| failed(format!("cannot start {}: {e}", bin.display())))?;
    let engine = Rc::new(RefCell::new(engine));
    script.attach(&engine, &private.dir).map_err(failed)?;

    // stdin on a thread of its own, so a tool never waits for the next line
    let (tx, rx) = std::sync::mpsc::channel::<(String, bool)>();
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin().lock();
        while let Ok(Some(message)) = read_message(&mut stdin) {
            if tx.send(message).is_err() { break; }
        }
    });
    let mut live = Live { script: &script, engine: &engine, private: private.dir.clone(), allow_save, opened: None, gone: false };
    // the end of the input, or shutdown
    while let Ok((text, framed)) = rx.recv() {
        let reply = handle(&text, &mut live);
        if let Some(body) = reply.body {
            if write_message(&mut out, &body, framed).is_err() { break; }
        }
        if reply.stop || live.gone { break; }
    }
    let ok = !live.gone;
    // the engine quits before its folder goes
    drop(live);
    drop(script);
    drop(engine);
    drop(private);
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
        assert_eq!(names, ["open_photo", "photo_info", "close_photo", "render", "image_stats"]);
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
        std::fs::remove_dir_all(d).unwrap();
        assert!(size_arg(&json!({}), 9).unwrap() == 9 && size_arg(&json!({ "size": 4097 }), 9).is_err() && size_arg(&json!({ "size": 4096 }), 9).is_ok());
    }
}
