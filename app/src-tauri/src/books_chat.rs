// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Chat in Books: a chat panel in the Books view for people who want their
//! photos to stay on their computer. A local model served by Ollama, llama.cpp
//! or LM Studio answers; a server anywhere but this computer is refused here,
//! whatever the page asks. Cloud assistants (Claude, ChatGPT, Antigravity)
//! connect through Preferences > General > AI assistant instead.
//!
//! The tools are `immage mcp`'s own: a chat starts Immage's program as `immage
//! mcp` (the command an AI app's config names, assistant_window.rs
//! `own_program`) and speaks MCP to it over its stdin and stdout, so the book
//! tools, their checks and the library switch are the server's, not copies.
//! Only the book tools (books_mcp.rs `TOOLS`) are offered to the model. The
//! child lives as long as the chat; it is ended when the chat is reset or
//! Immage exits, and it ends itself when its stdin closes.
//!
//! A turn runs on a thread of its own: the model is asked (OpenAI-compatible
//! /chat/completions with function calling), each tool it calls runs in the
//! child, and the results go back, up to `MAX_CALLS` calls a message. Each
//! step reaches the page as a `books-chat-event`. Stop sets a flag the HTTP
//! wait, the tool wait and the loop check; a request or tool call left running
//! is not waited for. Pictures from the tools go to the model only when the
//! user said it can see them.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

pub const EVENT: &str = "books-chat-event";
/// Tool calls the model may make for one message of the user's.
pub const MAX_CALLS: usize = 25;
/// Pictures sent back to the model from one step's tool calls.
pub const MAX_PICTURES: usize = 4;
/// A model's answer: a local model on a CPU can take minutes.
const MODEL_WAIT: Duration = Duration::from_secs(600);
/// A tool's answer: draft_book measures for up to 100 s, export_book writes every page.
const TOOL_WAIT: Duration = Duration::from_secs(1200);
const START_WAIT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(100);

const NOTE: &str = "\n\nYou are talking with the user in the chat panel of Immage's Books view, so the user sees the book in Immage as you change it. Only the book tools are offered here. Answer in the user's language, in a few plain sentences. Say what you did and what you found; do not paste tool output or photo ids unless asked. Book ids (like b-1a9d500435) and photo ids come only from tool results: copy them exactly and never make one up; list_books gives the books' ids. Call each tool once for each thing the user asked: a tool that answered has done its work.";
const NOT_LOCAL: &str = "the chat only talks to a model server on this computer: use localhost, 127.0.0.1 or [::1]";

// ------------------------------------------------------------------ settings

/// The chat's settings, as the page keeps them (`immage.booksChat`).
#[derive(Debug, Clone, Deserialize, Serialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatSetup {
    /// ollama, llamacpp, lmstudio or custom: the server's kind, for the page
    pub preset: String,
    /// the OpenAI-compatible server's address, ending in /v1; on this computer
    pub base_url: String,
    pub model: String,
    /// the model is sent the tools' pictures
    pub sees_pictures: bool,
}

/// The server's address, refused unless it is on this computer. A name is
/// taken only as `localhost`: any other could resolve elsewhere.
pub fn local_base(base: &str) -> Result<String, String> {
    let base = base.trim().trim_end_matches('/');
    let url = reqwest::Url::parse(base).map_err(|_| "the server address is not a web address".to_string())?;
    if !matches!(url.scheme(), "http" | "https") { return Err("the server address must start with http:// or https://".into()); }
    if !url.username().is_empty() || url.password().is_some() { return Err(NOT_LOCAL.into()); }
    let host = url.host_str().unwrap_or_default();
    let ok = host.eq_ignore_ascii_case("localhost")
        || host.trim_start_matches('[').trim_end_matches(']').parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if !ok { return Err(NOT_LOCAL.into()); }
    Ok(base.to_string())
}

// ---------------------------------------------------------------- the tools

#[derive(Debug, Clone, PartialEq)]
pub struct Tool {
    pub name: String,
    pub description: String,
    pub schema: Value,
}

/// The tools from an MCP `tools/list` result that are in `only`.
pub fn tools_from_mcp(result: &Value, only: &[&str]) -> Vec<Tool> {
    result["tools"].as_array().into_iter().flatten().filter_map(|t| {
        let name = t["name"].as_str()?;
        only.contains(&name).then(|| Tool {
            name: name.to_string(),
            description: t["description"].as_str().unwrap_or_default().to_string(),
            schema: t["inputSchema"].clone(),
        })
    }).collect()
}

/// A schema a function definition takes: always an object with properties.
fn object_schema(s: &Value) -> Value {
    let mut s = if s.is_object() { s.clone() } else { json!({}) };
    s["type"] = json!("object");
    if !s["properties"].is_object() { s["properties"] = json!({}); }
    s
}

/// The tools as OpenAI function definitions.
pub fn openai_tools(tools: &[Tool]) -> Vec<Value> {
    tools.iter().map(|t| json!({ "type": "function", "function": {
        "name": t.name, "description": t.description, "parameters": object_schema(&t.schema) } })).collect()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub mime: String,
    /// base64
    pub data: String,
}

/// A tool's answer: its text, its pictures, and whether it failed.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ToolOutput {
    pub text: String,
    pub pictures: Vec<Picture>,
    pub error: bool,
}

impl ToolOutput {
    pub fn failed(text: impl Into<String>) -> ToolOutput {
        ToolOutput { text: text.into(), pictures: Vec::new(), error: true }
    }
}

/// An MCP `tools/call` result as a ToolOutput.
pub fn output_of(result: &Value) -> ToolOutput {
    let mut out = ToolOutput { error: result["isError"] == json!(true), ..Default::default() };
    let mut texts = Vec::new();
    for c in result["content"].as_array().into_iter().flatten() {
        match c["type"].as_str() {
            Some("text") => texts.push(c["text"].as_str().unwrap_or_default().to_string()),
            Some("image") => if let Some(data) = c["data"].as_str() {
                out.pictures.push(Picture { mime: c["mimeType"].as_str().unwrap_or("image/jpeg").to_string(), data: data.to_string() });
            },
            _ => {}
        }
    }
    out.text = texts.join("\n");
    out
}

/// What runs the tools: the `immage mcp` child, or a test's fake.
pub trait ToolHost {
    fn call(&mut self, name: &str, args: &Value, cancel: &AtomicBool) -> Result<ToolOutput, String>;
}

// ------------------------------------------------------------ the MCP child

/// `immage mcp` as a child process, spoken to in newline-delimited JSON-RPC.
pub struct McpChild {
    child: Child,
    stdin: ChildStdin,
    replies: Receiver<Value>,
    next: u64,
    pub instructions: String,
    pub tools: Vec<Tool>,
}

impl McpChild {
    pub fn start(program: &Path) -> Result<McpChild, String> {
        let mut cmd = Command::new(program);
        cmd.arg("mcp").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // no console window for immage-cli.exe
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| format!("cannot start Immage's assistant tools: {e}"))?;
        let stdin = child.stdin.take().ok_or("cannot talk to Immage's assistant tools")?;
        let stdout = child.stdout.take().ok_or("cannot talk to Immage's assistant tools")?;
        let (tx, replies) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { return };
                if let Ok(v) = serde_json::from_str::<Value>(line.trim()) {
                    if tx.send(v).is_err() { return; }
                }
            }
        });
        let mut me = McpChild { child, stdin, replies, next: 0, instructions: String::new(), tools: Vec::new() };
        let never = AtomicBool::new(false);
        let init = me.request("initialize", json!({
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": { "name": "Immage Books chat", "version": env!("CARGO_PKG_VERSION") } }), &never, START_WAIT)?;
        me.instructions = init["instructions"].as_str().unwrap_or_default().to_string();
        me.notify("notifications/initialized", json!({}))?;
        let list = me.request("tools/list", json!({}), &never, START_WAIT)?;
        me.tools = tools_from_mcp(&list, &crate::books_mcp::TOOLS);
        if me.tools.is_empty() { return Err("Immage's assistant tools offered no book tools".into()); }
        Ok(me)
    }

    fn send(&mut self, body: &Value) -> Result<(), String> {
        writeln!(self.stdin, "{body}").and_then(|_| self.stdin.flush()).map_err(|_| "Immage's assistant tools stopped".to_string())
    }

    fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.send(&json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    /// A request's result; a reply to an earlier, abandoned request is skipped.
    fn request(&mut self, method: &str, params: Value, cancel: &AtomicBool, wait: Duration) -> Result<Value, String> {
        self.next += 1;
        let id = self.next;
        self.send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        let until = Instant::now() + wait;
        loop {
            if cancel.load(Ordering::Relaxed) {
                let _ = self.notify("notifications/cancelled", json!({ "requestId": id, "reason": "stopped by the user" }));
                return Err(CANCELLED.into());
            }
            if Instant::now() > until { return Err(format!("{method} took too long")); }
            match self.replies.recv_timeout(POLL) {
                Ok(v) if v["id"] == json!(id) => {
                    if let Some(e) = v.get("error") { return Err(e["message"].as_str().unwrap_or("the tool failed").to_string()); }
                    return Ok(v["result"].clone());
                }
                Ok(_) => {}
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Err("Immage's assistant tools stopped".into()),
            }
        }
    }
}

impl ToolHost for McpChild {
    fn call(&mut self, name: &str, args: &Value, cancel: &AtomicBool) -> Result<ToolOutput, String> {
        let result = self.request("tools/call", json!({ "name": name, "arguments": args }), cancel, TOOL_WAIT)?;
        Ok(output_of(&result))
    }
}

impl Drop for McpChild {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// --------------------------------------------------------------------- HTTP

pub const CANCELLED: &str = "cancelled";

/// A JSON request to the local server on a thread of its own, so Stop does
/// not wait for it. No redirect is followed: one could lead off this computer.
fn http(post: Option<Value>, url: String, cancel: &AtomicBool, wait: Duration) -> Result<Value, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let run = || -> Result<Value, String> {
            let client = reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10)).timeout(wait).redirect(reqwest::redirect::Policy::none())
                .build().map_err(|e| e.to_string())?;
            let req = match post { Some(b) => client.post(&url).json(&b), None => client.get(&url) };
            let resp = req.send().map_err(|e| if e.is_connect() { format!("could not reach {url}: is the server running?") }
                else if e.is_timeout() { "the model took too long to answer".to_string() } else { format!("the request failed: {}", e.without_url()) })?;
            let status = resp.status();
            let text = resp.text().map_err(|e| e.without_url().to_string())?;
            let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            if !status.is_success() {
                let said = v["error"]["message"].as_str().or(v["error"].as_str()).or(v["message"].as_str()).map(str::to_string)
                    .unwrap_or_else(|| text.chars().take(200).collect());
                return Err(format!("the server answered {status}: {said}"));
            }
            if v.is_null() { return Err("the server's answer is not JSON".into()); }
            Ok(v)
        };
        let _ = tx.send(run());
    });
    loop {
        if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()); }
        match rx.recv_timeout(POLL) {
            Ok(r) => return r,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err("the request to the model server failed".into()),
        }
    }
}

// --------------------------------------------------------------- the model

#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    pub id: String,
    pub name: String,
    /// the arguments, or why they could not be read
    pub args: Result<Value, String>,
}

#[derive(Debug, Default, PartialEq)]
pub struct Step {
    pub text: String,
    pub calls: Vec<Call>,
    pub stop: Option<String>,
}

/// One chat: its settings, the tools, and the messages in OpenAI's form.
pub struct Conversation {
    pub base: String,
    pub model: String,
    pub sees_pictures: bool,
    pub system: String,
    pub tools: Vec<Tool>,
    pub history: Vec<Value>,
}

impl Conversation {
    pub fn new(base: &str, model: &str, sees_pictures: bool, instructions: &str, tools: Vec<Tool>) -> Conversation {
        Conversation { base: base.trim_end_matches('/').to_string(), model: model.trim().to_string(), sees_pictures,
                       system: format!("{instructions}{NOTE}"), tools, history: Vec::new() }
    }

    fn request(&self) -> (String, Value) {
        let mut messages = vec![json!({ "role": "system", "content": self.system })];
        messages.extend(self.history.iter().cloned());
        (format!("{}/chat/completions", self.base),
         json!({ "model": self.model, "messages": messages, "tools": openai_tools(&self.tools), "stream": false }))
    }

    fn push_user(&mut self, text: &str) {
        strip_old_pictures(&mut self.history);
        self.history.push(json!({ "role": "user", "content": text }));
    }

    fn push_results(&mut self, results: Vec<(Call, ToolOutput)>) {
        let mut room = MAX_PICTURES;
        let mut pictures = Vec::new();
        for (call, out) in results {
            let mut text = if out.text.is_empty() { "(no text)".to_string() } else { out.text };
            if !out.pictures.is_empty() {
                if self.sees_pictures {
                    let n = out.pictures.len().min(room);
                    room -= n;
                    pictures.extend(out.pictures.into_iter().take(n));
                    text.push_str(&format!("\n({n} picture(s) follow in the next message.)"));
                } else {
                    text.push_str(&format!("\n({} picture(s) were made, which this model is not sent; rely on the text.)", out.pictures.len()));
                }
            }
            self.history.push(json!({ "role": "tool", "tool_call_id": call.id, "content": text }));
        }
        if !pictures.is_empty() {
            let mut content = vec![json!({ "type": "text", "text": "The pictures from the tool calls above, in order." })];
            content.extend(pictures.iter().map(|p| json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", p.mime, p.data) } })));
            self.history.push(json!({ "role": "user", "content": content }));
        }
    }

    /// Asks the model once; the assistant message is added to the history.
    fn step(&mut self, cancel: &AtomicBool) -> Result<Step, String> {
        let (url, body) = self.request();
        let reply = http(Some(body), url, cancel, MODEL_WAIT)?;
        let (message, step) = openai_step(&reply)?;
        self.history.push(message);
        Ok(step)
    }
}

/// Pictures already answered are not sent again: a local model's context is small.
fn strip_old_pictures(history: &mut [Value]) {
    for m in history.iter_mut().filter(|m| m["role"] == "user") {
        let Some(parts) = m["content"].as_array_mut() else { continue };
        if parts.iter().any(|p| p["type"] == "image_url") {
            parts.retain(|p| p["type"] != "image_url");
            parts.push(json!({ "type": "text", "text": "(the pictures were shown earlier)" }));
        }
    }
}

/// An OpenAI chat completion: the message to keep and what it asks for.
pub fn openai_step(reply: &Value) -> Result<(Value, Step), String> {
    let choice = &reply["choices"][0];
    let m = &choice["message"];
    if !m.is_object() { return Err("the model's answer has no message".into()); }
    let text = m["content"].as_str().unwrap_or_default().to_string();
    let mut calls = Vec::new();
    let mut kept = Vec::new();
    for (k, c) in m["tool_calls"].as_array().into_iter().flatten().enumerate() {
        let f = &c["function"];
        let Some(name) = f["name"].as_str() else { continue };
        let id = c["id"].as_str().filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(|| format!("call_{k}"));
        let (args, raw) = match &f["arguments"] {
            Value::String(s) if s.trim().is_empty() => (Ok(json!({})), "{}".to_string()),
            // unreadable arguments are not sent back: a server may refuse its own history
            Value::String(s) => match serde_json::from_str::<Value>(s) {
                Ok(v) => (Ok(v), s.clone()),
                Err(_) => (Err("the arguments were not valid JSON".to_string()), "{}".to_string()),
            },
            Value::Null => (Ok(json!({})), "{}".to_string()),
            v => (Ok(v.clone()), v.to_string()),
        };
        let args = args.and_then(|a| if a.is_object() { Ok(a) } else { Err("the arguments must be a JSON object".into()) });
        kept.push(json!({ "id": id, "type": "function", "function": { "name": name, "arguments": raw } }));
        calls.push(Call { id, name: name.to_string(), args });
    }
    let mut message = json!({ "role": "assistant", "content": text });
    if !kept.is_empty() { message["tool_calls"] = json!(kept); }
    Ok((message, Step { text, calls, stop: choice["finish_reason"].as_str().map(str::to_string) }))
}

// ------------------------------------------------------------------ a turn

/// What a tool call came to, for the step's line in the chat.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ToolSummary {
    /// how many of `noun` the reply lists: books, folders, photos, printers, people or versions
    pub count: Option<u32>,
    pub noun: Option<String>,
    /// a book's title and page count
    pub title: Option<String>,
    pub pages: Option<u32>,
    pub pictures: u32,
    /// the error, or the reply's start when nothing else describes it
    pub detail: Option<String>,
    /// the book a create, draft or duplicate made
    pub book: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ChatEvent {
    /// the model's words
    Text { text: String },
    /// a tool call started, with its main arguments in short
    Tool { name: String, args: String },
    ToolDone { name: String, error: bool, summary: ToolSummary },
    /// the turn ended; note: stopped, limit or cut
    Done { note: Option<String> },
    Error { message: String },
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct ChatPayload {
    pub turn: u32,
    #[serde(flatten)]
    pub event: ChatEvent,
}

fn clip(s: &str, n: usize) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= n { one } else { format!("{}…", one.chars().take(n).collect::<String>()) }
}

/// The arguments that say what a call is about, in short.
pub fn short_args(args: &Value) -> String {
    let mut parts = Vec::new();
    for k in ["title", "folder", "book", "printer", "keyword", "person", "version"] {
        if let Some(s) = args[k].as_str() { parts.push(format!("{k} {}", clip(s, 40))); }
    }
    for k in ["photos", "spreads", "pages", "ops"] {
        if let Some(a) = args[k].as_array() { parts.push(format!("{} {k}", a.len())); }
    }
    if let Some(n) = args["min_stars"].as_u64() { parts.push(format!("{n}+ stars")); }
    if let Some(n) = args["target"].as_u64() { parts.push(format!("about {n} photos")); }
    parts.join(", ")
}

pub fn summary(name: &str, out: &ToolOutput) -> ToolSummary {
    let mut s = ToolSummary { pictures: out.pictures.len() as u32, ..Default::default() };
    if out.error {
        s.detail = Some(clip(&out.text, 160));
        return s;
    }
    let v: Value = serde_json::from_str(&out.text).unwrap_or(Value::Null);
    let makes = matches!(name, "create_book" | "draft_book" | "duplicate_book");
    if v["id"].is_string() && v["title"].is_string() {
        s.title = v["title"].as_str().map(str::to_string);
        s.pages = v["pages"].as_u64().map(|p| p as u32);
        if makes { s.book = v["id"].as_str().map(str::to_string); }
    } else if let Some(noun) = ["books", "folders", "photos", "printers", "people", "versions"].into_iter().find(|k| v[*k].is_array()) {
        s.count = v[noun].as_array().map(|a| a.len() as u32);
        s.noun = Some(noun.to_string());
    } else if s.pictures == 0 {
        s.detail = Some(clip(&out.text, 100));
    }
    if makes && s.book.is_none() { s.book = v["book"].as_str().map(str::to_string); }
    s
}

/// One message of the user's: asks the model, runs the tools it calls and
/// gives their results back until it answers without a tool, up to
/// `MAX_CALLS` calls. Err(CANCELLED) when stopped; every call is answered in
/// the history, so the conversation can go on.
pub fn run_turn(c: &mut Conversation, host: &mut dyn ToolHost, text: &str, cancel: &AtomicBool, emit: &mut dyn FnMut(ChatEvent)) -> Result<Option<String>, String> {
    c.push_user(text);
    let mut made = 0;
    loop {
        if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()); }
        let step = c.step(cancel)?;
        if !step.text.trim().is_empty() { emit(ChatEvent::Text { text: step.text.trim().to_string() }); }
        if step.calls.is_empty() {
            return Ok(matches!(step.stop.as_deref(), Some("length")).then(|| "cut".into()));
        }
        let mut results = Vec::new();
        let mut ran = 0;
        for call in step.calls {
            if cancel.load(Ordering::Relaxed) {
                results.push((call, ToolOutput::failed("stopped by the user")));
                continue;
            }
            if made >= MAX_CALLS {
                results.push((call, ToolOutput::failed(format!("not run: {MAX_CALLS} tool calls is the limit for one message. Tell the user what is done and ask whether to go on."))));
                continue;
            }
            made += 1;
            ran += 1;
            emit(ChatEvent::Tool { name: call.name.clone(), args: call.args.as_ref().map(short_args).unwrap_or_default() });
            let offered = c.tools.iter().any(|t| t.name == call.name);
            let out = match &call.args {
                _ if !offered => ToolOutput::failed(format!("there is no tool {} here", call.name)),
                Err(e) => ToolOutput::failed(format!("{e}; call {} again with a JSON object of arguments", call.name)),
                Ok(a) => host.call(&call.name, a, cancel).unwrap_or_else(|e| ToolOutput::failed(if e == CANCELLED { "stopped by the user".to_string() } else { e })),
            };
            emit(ChatEvent::ToolDone { name: call.name.clone(), error: out.error, summary: summary(&call.name, &out) });
            results.push((call, out));
        }
        c.push_results(results);
        if cancel.load(Ordering::Relaxed) { return Err(CANCELLED.into()); }
        // the model only asked for calls past the limit: it has been told, and the turn ends
        if ran == 0 { return Ok(Some("limit".into())); }
    }
}

// ----------------------------------------------------------------- the app

struct Session {
    conversation: Conversation,
    tools: McpChild,
}

#[derive(Default)]
pub struct BooksChat {
    session: Arc<Mutex<Option<Session>>>,
    cancel: Arc<AtomicBool>,
    busy: Arc<AtomicBool>,
    turns: AtomicU64,
}

impl BooksChat {
    /// Ends the tools' child; called as Immage exits.
    pub fn quit(&self) {
        self.cancel.store(true, Ordering::Relaxed);
        if let Ok(mut s) = self.session.try_lock() { s.take(); }
    }
}

/// The models the local server offers (GET {base}/models), for the model field.
#[tauri::command]
#[specta::specta]
pub async fn books_chat_models(base_url: String) -> Result<Vec<String>, String> {
    let base = local_base(&base_url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let v = http(None, format!("{base}/models"), &AtomicBool::new(false), Duration::from_secs(5))?;
        let mut ids: Vec<String> = v["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str().map(str::to_string)).collect();
        ids.sort();
        ids.dedup();
        Ok(ids)
    }).await.map_err(|e| e.to_string())?
}

/// Starts a turn: the reply comes as `books-chat-event`s with the turn number returned.
/// "library-off" when the user has not let assistants see the library.
#[tauri::command]
#[specta::specta]
pub fn books_chat_send(app: AppHandle, chat: State<'_, BooksChat>, settings: State<'_, crate::settings::Settings>, setup: ChatSetup, text: String) -> Result<u32, String> {
    if !crate::books_cmds::library_now(&settings).on { return Err("library-off".into()); }
    let text = text.trim().to_string();
    if text.is_empty() { return Err("the message is empty".into()); }
    let base = local_base(&setup.base_url)?;
    if setup.model.trim().is_empty() { return Err("choose a model first".into()); }
    if chat.busy.swap(true, Ordering::SeqCst) { return Err("a reply is still coming; stop it first".into()); }
    chat.cancel.store(false, Ordering::SeqCst);
    let turn = chat.turns.fetch_add(1, Ordering::SeqCst) as u32 + 1;
    let (session, cancel, busy) = (chat.session.clone(), chat.cancel.clone(), chat.busy.clone());
    std::thread::spawn(move || {
        let emit = |event: ChatEvent| { let _ = app.emit(EVENT, ChatPayload { turn, event }); };
        let result = (|| -> Result<Option<String>, String> {
            let mut slot = session.lock().map_err(|_| "the chat failed".to_string())?;
            // another server starts a new conversation; another model keeps it
            if slot.as_ref().is_some_and(|s| s.conversation.base != base) { slot.take(); }
            if slot.is_none() {
                let program = crate::assistant_window::own_program().ok_or("cannot find Immage's program to run its assistant tools")?;
                let tools = McpChild::start(&program)?;
                let conversation = Conversation::new(&base, &setup.model, setup.sees_pictures, &tools.instructions, tools.tools.clone());
                *slot = Some(Session { conversation, tools });
            }
            let s = slot.as_mut().ok_or("the chat failed")?;
            s.conversation.model = setup.model.trim().to_string();
            s.conversation.sees_pictures = setup.sees_pictures;
            run_turn(&mut s.conversation, &mut s.tools, &text, &cancel, &mut |e| emit(e))
        })();
        busy.store(false, Ordering::SeqCst);
        match result {
            Ok(note) => emit(ChatEvent::Done { note }),
            Err(e) if e == CANCELLED => emit(ChatEvent::Done { note: Some("stopped".into()) }),
            Err(message) => emit(ChatEvent::Error { message }),
        }
    });
    Ok(turn)
}

#[tauri::command]
#[specta::specta]
pub fn books_chat_stop(chat: State<'_, BooksChat>) {
    chat.cancel.store(true, Ordering::SeqCst);
}

/// Forgets the conversation and ends the tools' child.
#[tauri::command]
#[specta::specta]
pub async fn books_chat_reset(app: AppHandle) -> Result<(), String> {
    let chat = app.state::<BooksChat>();
    chat.cancel.store(true, Ordering::SeqCst);
    let session = chat.session.clone();
    tauri::async_runtime::spawn_blocking(move || { if let Ok(mut s) = session.lock() { s.take(); } }).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    fn tools() -> Vec<Tool> {
        vec![Tool { name: "list_books".into(), description: "The books.".into(), schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }) }]
    }

    /// A one-connection-a-reply HTTP server: answers each request with the next body, and keeps what it was sent.
    fn server(replies: Vec<Value>) -> (String, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = seen.clone();
        std::thread::spawn(move || {
            for reply in replies {
                let Ok((mut s, _)) = listener.accept() else { return };
                let mut buf = Vec::new();
                let mut chunk = [0u8; 65536];
                let body = loop {
                    let n = s.read(&mut chunk).unwrap();
                    buf.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if let Some(at) = text.find("\r\n\r\n") {
                        let len = text[..at].lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap())).unwrap_or(0);
                        if buf.len() >= at + 4 + len { break String::from_utf8_lossy(&buf[at + 4..at + 4 + len]).to_string(); }
                    }
                    if n == 0 { break String::new(); }
                };
                kept.lock().unwrap().push(serde_json::from_str(&body).unwrap_or(Value::Null));
                let out = reply.to_string();
                let _ = write!(s, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{out}", out.len());
            }
        });
        (base, seen)
    }

    struct Fake {
        calls: Vec<(String, Value)>,
        reply: ToolOutput,
    }

    impl ToolHost for Fake {
        fn call(&mut self, name: &str, args: &Value, _: &AtomicBool) -> Result<ToolOutput, String> {
            self.calls.push((name.to_string(), args.clone()));
            Ok(self.reply.clone())
        }
    }

    fn tool_call(id: &str, name: &str, args: &str) -> Value {
        json!({ "choices": [{ "finish_reason": "tool_calls", "message": { "role": "assistant", "content": null,
            "tool_calls": [{ "id": id, "type": "function", "function": { "name": name, "arguments": args } }] } }] })
    }

    fn answer(text: &str) -> Value {
        json!({ "choices": [{ "finish_reason": "stop", "message": { "role": "assistant", "content": text } }] })
    }

    #[test]
    fn mcp_schemas_become_function_definitions() {
        let list = json!({ "tools": [
            { "name": "list_books", "description": "The books.", "inputSchema": { "type": "object", "properties": {} }, "annotations": { "readOnlyHint": true } },
            { "name": "open_photo", "description": "A photo tool.", "inputSchema": { "type": "object" } },
            { "name": "read_book", "description": "A book.", "inputSchema": { "type": "object", "properties": { "book": { "type": "string" } }, "required": ["book"] } },
        ] });
        let t = tools_from_mcp(&list, &crate::books_mcp::TOOLS);
        assert_eq!(t.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), ["list_books", "read_book"], "only the book tools");
        let o = openai_tools(&t);
        assert_eq!(o[1], json!({ "type": "function", "function": { "name": "read_book", "description": "A book.",
            "parameters": { "type": "object", "properties": { "book": { "type": "string" } }, "required": ["book"] } } }));
        assert!(o[0].get("annotations").is_none() && o[0]["function"].get("annotations").is_none());
        let bare = openai_tools(&[Tool { name: "x".into(), description: String::new(), schema: Value::Null }]);
        assert_eq!(bare[0]["function"]["parameters"], json!({ "type": "object", "properties": {} }), "a missing schema is an empty object");
    }

    #[test]
    fn a_tool_call_then_an_answer() {
        let (base, seen) = server(vec![tool_call("c1", "list_books", "{}"), answer("You have one book.")]);
        let mut c = Conversation::new(&base, "qwen", false, "Server rules.", tools());
        let mut host = Fake { calls: Vec::new(), reply: ToolOutput { text: json!({ "books": [{ "book": "b-1" }] }).to_string(), ..Default::default() } };
        let mut events = Vec::new();
        let note = run_turn(&mut c, &mut host, "List my books.", &AtomicBool::new(false), &mut |e| events.push(e)).unwrap();
        assert_eq!(note, None);
        assert_eq!(host.calls, [("list_books".to_string(), json!({}))]);
        assert_eq!(events, [
            ChatEvent::Tool { name: "list_books".into(), args: String::new() },
            ChatEvent::ToolDone { name: "list_books".into(), error: false, summary: ToolSummary { count: Some(1), noun: Some("books".into()), ..Default::default() } },
            ChatEvent::Text { text: "You have one book.".into() },
        ]);
        let sent = seen.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0]["messages"][0]["role"], "system");
        assert!(sent[0]["messages"][0]["content"].as_str().unwrap().starts_with("Server rules."), "the server's instructions lead");
        assert_eq!(sent[0]["tools"][0]["function"]["name"], "list_books");
        let second = sent[1]["messages"].as_array().unwrap();
        assert_eq!(second[2]["tool_calls"][0]["id"], "c1");
        assert_eq!(second[3], json!({ "role": "tool", "tool_call_id": "c1", "content": json!({ "books": [{ "book": "b-1" }] }).to_string() }));
        assert_eq!(c.history.len(), 4, "user, call, result, answer");
    }

    #[test]
    fn bad_arguments_and_unknown_tools_go_back_to_the_model_as_errors() {
        let (base, seen) = server(vec![tool_call("c1", "list_books", "{not json"), tool_call("c2", "delete_book", "{}"), answer("Sorry.")]);
        let mut c = Conversation::new(&base, "m", false, "", tools());
        let mut host = Fake { calls: Vec::new(), reply: ToolOutput::default() };
        run_turn(&mut c, &mut host, "hi", &AtomicBool::new(false), &mut |_| {}).unwrap();
        assert!(host.calls.is_empty(), "neither ran");
        let sent = seen.lock().unwrap();
        assert!(sent[1]["messages"][3]["content"].as_str().unwrap().contains("not valid JSON"));
        assert_eq!(sent[1]["messages"][2]["tool_calls"][0]["function"]["arguments"], "{}", "unreadable arguments are not sent back");
        assert!(sent[2]["messages"][5]["content"].as_str().unwrap().contains("no tool delete_book"), "only the offered tools run");
    }

    #[test]
    fn calls_past_the_limit_are_refused_and_the_turn_ends() {
        let replies = (0..=MAX_CALLS).map(|k| tool_call(&format!("c{k}"), "list_books", "{}")).collect();
        let (base, _) = server(replies);
        let mut c = Conversation::new(&base, "m", false, "", tools());
        let mut host = Fake { calls: Vec::new(), reply: ToolOutput { text: "{}".into(), ..Default::default() } };
        let note = run_turn(&mut c, &mut host, "go", &AtomicBool::new(false), &mut |_| {}).unwrap();
        assert_eq!(note.as_deref(), Some("limit"));
        assert_eq!(host.calls.len(), MAX_CALLS);
        assert!(c.history.last().unwrap()["content"].as_str().unwrap().contains("is the limit"));
    }

    #[test]
    fn stop_ends_the_turn_and_keeps_the_history_whole() {
        struct Stopping<'a>(&'a AtomicBool);
        impl ToolHost for Stopping<'_> {
            fn call(&mut self, _: &str, _: &Value, cancel: &AtomicBool) -> Result<ToolOutput, String> {
                self.0.store(true, Ordering::SeqCst);
                assert!(cancel.load(Ordering::SeqCst));
                Err(CANCELLED.into())
            }
        }
        let (base, _) = server(vec![tool_call("c1", "list_books", "{}")]);
        let mut c = Conversation::new(&base, "m", false, "", tools());
        let cancel = AtomicBool::new(false);
        let mut host = Stopping(&cancel);
        assert_eq!(run_turn(&mut c, &mut host, "go", &cancel, &mut |_| {}), Err(CANCELLED.to_string()));
        assert_eq!(c.history.last().unwrap(), &json!({ "role": "tool", "tool_call_id": "c1", "content": "stopped by the user" }), "every call is answered");
        // a model that never answers is not waited for
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut c = Conversation::new(&format!("http://{}/v1", listener.local_addr().unwrap()), "m", false, "", tools());
        let cancel = Arc::new(AtomicBool::new(false));
        let later = cancel.clone();
        std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(300)); later.store(true, Ordering::SeqCst); });
        let t = Instant::now();
        assert_eq!(run_turn(&mut c, &mut Fake { calls: Vec::new(), reply: ToolOutput::default() }, "go", &cancel, &mut |_| {}), Err(CANCELLED.to_string()));
        assert!(t.elapsed() < Duration::from_secs(5));
        drop(listener);
    }

    #[test]
    fn pictures_go_to_a_model_that_sees_them_only() {
        let call = || Call { id: "c1".into(), name: "contact_sheet".into(), args: Ok(json!({})) };
        let picture = Picture { mime: "image/jpeg".into(), data: "AAAA".into() };
        let out = ToolOutput { text: "1: p1".into(), pictures: vec![picture; 6], error: false };
        let mut blind = Conversation::new("http://localhost:1/v1", "m", false, "", tools());
        blind.push_results(vec![(call(), out.clone())]);
        assert_eq!(blind.history.len(), 1);
        assert!(blind.history[0]["content"].as_str().unwrap().contains("6 picture(s) were made"));
        let mut seeing = Conversation::new("http://localhost:1/v1", "m", true, "", tools());
        seeing.push_results(vec![(call(), out)]);
        let parts = seeing.history[1]["content"].as_array().unwrap();
        assert_eq!(parts.iter().filter(|p| p["type"] == "image_url").count(), MAX_PICTURES, "capped");
        assert_eq!(parts[1]["image_url"]["url"], "data:image/jpeg;base64,AAAA");
        seeing.push_user("next");
        assert!(!seeing.history[1]["content"].as_array().unwrap().iter().any(|p| p["type"] == "image_url"), "not sent twice");
    }

    #[test]
    fn only_a_server_on_this_computer() {
        for ok in ["http://localhost:11434/v1", "http://127.0.0.1:8080/v1/", "http://127.4.5.6/v1", "http://[::1]:1234/v1", "https://LOCALHOST/v1"] {
            assert!(local_base(ok).is_ok(), "{ok}");
        }
        assert_eq!(local_base("http://localhost:11434/v1/").unwrap(), "http://localhost:11434/v1");
        for no in ["https://api.openai.com/v1", "http://192.168.1.5:8080/v1", "http://localhost.example.com/v1", "http://10.0.0.1/v1",
                   "http://user@evil.com@localhost/v1", "http://localhost@evil.com/v1", "file:///tmp", "localhost:11434", "http://[::ffff:8.8.8.8]/v1"] {
            assert!(local_base(no).is_err(), "{no}");
        }
    }

    #[test]
    fn summaries_say_what_came_back() {
        let ok = |text: Value| ToolOutput { text: text.to_string(), ..Default::default() };
        let s = summary("draft_book", &ok(json!({ "id": "b-1", "title": "Birds", "pages": 24, "photos": [] })));
        assert_eq!((s.title.as_deref(), s.pages, s.book.as_deref()), (Some("Birds"), Some(24), Some("b-1")));
        assert_eq!(summary("read_book", &ok(json!({ "id": "b-1", "title": "Birds", "pages": 24 }))).book, None, "only what makes a book");
        assert_eq!(summary("find_photos", &ok(json!({ "photos": [1, 2, 3] }))).count, Some(3));
        let e = summary("edit_book", &ToolOutput::failed("the book changed since revision 3"));
        assert_eq!(e.detail.as_deref(), Some("the book changed since revision 3"));
        assert_eq!(short_args(&json!({ "title": "Birds", "folder": "current", "photos": ["a", "b"] })), "title Birds, folder current, 2 photos");
    }

    /// One real turn: Immage's own `immage mcp` (build it first) and a model
    /// served by Ollama. Reads only. Run with
    /// `cargo test --locked books_chat::tests::ollama_probe -- --ignored --nocapture`;
    /// IMMAGE_CHAT_MODEL, IMMAGE_CHAT_BASE and IMMAGE_CHAT_PROMPT change it.
    #[test]
    #[ignore]
    fn ollama_probe() {
        let program = std::env::var_os("IMMAGE_BIN").map(std::path::PathBuf::from)
            .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("target/debug/immage"));
        let model = std::env::var("IMMAGE_CHAT_MODEL").unwrap_or_else(|_| "qwen2.5:7b".into());
        let base = local_base(&std::env::var("IMMAGE_CHAT_BASE").unwrap_or_else(|_| "http://localhost:11434/v1".into())).unwrap();
        let prompt = std::env::var("IMMAGE_CHAT_PROMPT").unwrap_or_else(|_| "List my book folders and my books.".into());
        let mut mcp = McpChild::start(&program).unwrap();
        println!("tools: {}", mcp.tools.iter().map(|t| t.name.as_str()).collect::<Vec<_>>().join(", "));
        // reading tools only: this probe never makes, changes or exports a book
        let reads = ["list_folders", "list_books", "find_photos", "read_book", "check_book", "check_printers", "list_versions", "list_people"];
        let tools = mcp.tools.iter().filter(|t| reads.contains(&t.name.as_str())).cloned().collect();
        let mut c = Conversation::new(&base, &model, false, &mcp.instructions, tools);
        println!("> {prompt}");
        let t = Instant::now();
        let note = run_turn(&mut c, &mut mcp, &prompt, &AtomicBool::new(false), &mut |e| match e {
            ChatEvent::Text { text } => println!("assistant: {text}"),
            ChatEvent::Tool { name, args } => println!("  ▸ {name} {args}"),
            ChatEvent::ToolDone { name, error, summary } => println!("    {name} {}: {summary:?}", if error { "failed" } else { "done" }),
            other => println!("{other:?}"),
        });
        println!("note: {note:?} in {:.1} s", t.elapsed().as_secs_f32());
        note.unwrap();
    }
}
