// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Preferences > General > AI assistant > Connect AI apps: adds Immage's MCP
//! server (`<immage> mcp`) to the config file of each AI app found on this
//! computer, or takes it out again.
//!
//! The files belong to the apps, so an edit changes only the `immage` entry:
//! JSON files are edited as text at the spans a small scanner finds (the
//! crate's serde_json sorts keys, which would reorder the user's file), and
//! Codex's TOML file by replacing the `[mcp_servers.immage]` table. A file
//! that does not parse is left alone. The first write keeps the original as
//! `<file>.immage-backup`; every write goes through a temporary file and a
//! rename.

use serde::Serialize;
use specta::Type;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The entry's name in every app's list of servers.
const NAME: &str = "immage";

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Os {
    Linux,
    Mac,
    Windows,
}

/// Where the apps keep their files: the real ones from `Env::current`, a
/// temporary folder's in tests.
#[derive(Clone, Debug)]
pub(crate) struct Env {
    pub os: Os,
    pub home: PathBuf,
    /// `%APPDATA%` on Windows.
    pub appdata: Option<PathBuf>,
    /// `$XDG_CONFIG_HOME` on Linux.
    pub xdg_config: Option<PathBuf>,
    /// `$PATH`, to find command-line apps.
    pub path: Option<OsString>,
    /// `/Applications` on macOS.
    pub applications: Option<PathBuf>,
}

impl Env {
    pub(crate) fn current() -> Option<Env> {
        let os = if cfg!(windows) { Os::Windows } else if cfg!(target_os = "macos") { Os::Mac } else { Os::Linux };
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        let home = if os == Os::Windows { var("USERPROFILE").or_else(|| var("HOME")) } else { var("HOME") }?;
        Some(Env {
            os,
            home,
            appdata: var("APPDATA"),
            xdg_config: var("XDG_CONFIG_HOME").filter(|p| p.is_absolute()),
            path: std::env::var_os("PATH"),
            applications: (os == Os::Mac).then(|| PathBuf::from("/Applications")),
        })
    }

    // the per-user folder of desktop apps' settings
    fn config_dir(&self) -> PathBuf {
        match self.os {
            Os::Mac => self.home.join("Library/Application Support"),
            Os::Windows => self.appdata.clone().unwrap_or_else(|| self.home.join("AppData").join("Roaming")),
            Os::Linux => self.xdg_config.clone().unwrap_or_else(|| self.home.join(".config")),
        }
    }

    fn on_path(&self, name: &str) -> bool {
        let Some(path) = &self.path else { return false };
        let names: Vec<String> = if self.os == Os::Windows {
            [".exe", ".cmd", ".bat", ""].iter().map(|ext| format!("{name}{ext}")).collect()
        } else {
            vec![name.to_string()]
        };
        std::env::split_paths(path).any(|dir| names.iter().any(|n| dir.join(n).is_file()))
    }

    fn app(&self, bundle: &str) -> bool {
        self.applications.as_ref().is_some_and(|a| a.join(bundle).is_dir())
            || (self.os == Os::Mac && self.home.join("Applications").join(bundle).is_dir())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Format {
    /// A JSON object under this top-level key, `{ "command", "args" }` per server.
    Json(&'static str),
    /// VS Code's `mcp.json`: under `servers`, with `"type": "stdio"`.
    VsCode,
    /// Codex's `config.toml`: a `[mcp_servers.immage]` table.
    Toml,
}

struct Client {
    id: &'static str,
    name: &'static str,
    format: Format,
    /// The app reads its servers only when it starts.
    restart: bool,
}

const CLIENTS: &[Client] = &[
    Client { id: "claude-desktop", name: "Claude Desktop", format: Format::Json("mcpServers"), restart: true },
    Client { id: "claude-code", name: "Claude Code", format: Format::Json("mcpServers"), restart: true },
    Client { id: "codex", name: "ChatGPT Codex", format: Format::Toml, restart: true },
    Client { id: "antigravity", name: "Google Antigravity", format: Format::Json("mcpServers"), restart: true },
    Client { id: "gemini-cli", name: "Gemini CLI", format: Format::Json("mcpServers"), restart: true },
    Client { id: "cursor", name: "Cursor", format: Format::Json("mcpServers"), restart: true },
    Client { id: "windsurf", name: "Windsurf", format: Format::Json("mcpServers"), restart: true },
    Client { id: "lm-studio", name: "LM Studio", format: Format::Json("mcpServers"), restart: true },
    Client { id: "vscode", name: "VS Code", format: Format::VsCode, restart: false },
];

/// The app's config file, and whether the app is on this computer.
fn locate(id: &str, env: &Env) -> (PathBuf, bool) {
    let home = &env.home;
    match id {
        "claude-desktop" => {
            let dir = env.config_dir().join("Claude");
            let installed = dir.is_dir() || env.app("Claude.app");
            (dir.join("claude_desktop_config.json"), installed)
        }
        "claude-code" => {
            let file = home.join(".claude.json");
            let installed = file.is_file() || home.join(".claude").is_dir() || env.on_path("claude");
            (file, installed)
        }
        "codex" => {
            let dir = home.join(".codex");
            let installed = dir.is_dir() || env.on_path("codex") || env.app("Codex.app");
            (dir.join("config.toml"), installed)
        }
        "antigravity" => {
            // the guides name both files: the one that is there, else Antigravity's own
            let own = home.join(".gemini/antigravity/mcp_config.json");
            let other = home.join(".gemini/config/mcp_config.json");
            let installed = home.join(".gemini/antigravity").is_dir() || other.is_file() || env.app("Antigravity.app");
            (if !own.is_file() && other.is_file() { other } else { own }, installed)
        }
        "gemini-cli" => {
            let file = home.join(".gemini/settings.json");
            let installed = file.is_file() || env.on_path("gemini");
            (file, installed)
        }
        "cursor" => {
            let dir = home.join(".cursor");
            (dir.join("mcp.json"), dir.is_dir() || env.app("Cursor.app"))
        }
        "windsurf" => {
            let dir = home.join(".codeium/windsurf");
            (dir.join("mcp_config.json"), dir.is_dir() || env.app("Windsurf.app"))
        }
        "lm-studio" => {
            let dir = home.join(".lmstudio");
            (dir.join("mcp.json"), dir.is_dir())
        }
        "vscode" => {
            let dir = env.config_dir().join("Code").join("User");
            (dir.join("mcp.json"), dir.is_dir())
        }
        _ => (PathBuf::new(), false),
    }
}

/// What a config file holds for Immage.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ClientState {
    NotInstalled,
    NotConnected,
    /// The entry runs this Immage.
    Connected,
    /// The entry runs another program: an older copy, or one moved since.
    OtherPath,
    /// The file is there but does not parse; Immage does not change it.
    Unreadable,
}

#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AssistantClient {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub state: ClientState,
    /// The config file, for display.
    pub config: String,
    /// The app reads the change only after a restart.
    pub restart: bool,
    pub error: Option<String>,
}

/// The server entry Immage writes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Entry {
    pub command: String,
    pub env: Vec<(String, String)>,
}

impl Entry {
    /// This Immage, or why it has no path an app can keep.
    pub(crate) fn current() -> Result<Entry, String> {
        let program = crate::assistant_window::own_program().ok_or_else(|| {
            "Immage has no lasting place on this computer: move it to Applications or another folder, open it from there, and try again".to_string()
        })?;
        let command = program.to_str().ok_or("Immage's path is not valid text")?.to_string();
        // a development build finds its libraries only through the variable
        let mut env = Vec::new();
        if cfg!(debug_assertions) {
            if let Some(v) = std::env::var("LD_LIBRARY_PATH").ok().filter(|v| !v.is_empty()) {
                env.push(("LD_LIBRARY_PATH".to_string(), v));
            }
        }
        Ok(Entry { command, env })
    }
}

fn client(id: &str) -> Result<&'static Client, String> {
    CLIENTS.iter().find(|c| c.id == id).ok_or_else(|| format!("unknown app: {id}"))
}

fn json_key(format: Format) -> &'static str {
    match format {
        Format::Json(k) => k,
        Format::VsCode => "servers",
        Format::Toml => "",
    }
}

/// One app's state; `own` is this Immage's program.
pub(crate) fn status(id: &str, env: &Env, own: Option<&str>) -> Result<AssistantClient, String> {
    let c = client(id)?;
    let (path, installed) = locate(id, env);
    let mut out = AssistantClient {
        id: c.id.into(),
        name: c.name.into(),
        installed,
        state: ClientState::NotInstalled,
        config: path.display().to_string(),
        restart: c.restart,
        error: None,
    };
    if !installed {
        return Ok(out);
    }
    let found = match read(&path) {
        Ok(None) => Ok(None),
        Ok(Some(text)) => match c.format {
            Format::Toml => Ok(toml_command(&text)),
            f => json_command(&text, json_key(f)),
        },
        Err(e) => Err(e),
    };
    out.state = match found {
        Ok(None) => ClientState::NotConnected,
        Ok(Some(cmd)) if Some(cmd.as_str()) == own => ClientState::Connected,
        Ok(Some(_)) => ClientState::OtherPath,
        Err(e) => {
            out.error = Some(e);
            ClientState::Unreadable
        }
    };
    Ok(out)
}

/// Adds or replaces Immage's entry in the app's file.
pub(crate) fn connect(id: &str, env: &Env, entry: &Entry) -> Result<AssistantClient, String> {
    let c = client(id)?;
    let (path, installed) = locate(id, env);
    if !installed {
        return Err(format!("{} is not on this computer", c.name));
    }
    let old = read(&path)?;
    let text = old.clone().unwrap_or_default();
    let new = match c.format {
        Format::Toml => toml_set(&text, entry),
        f => json_set(&text, json_key(f), &|indent| json_entry(entry, f == Format::VsCode, indent))?,
    };
    if old.as_deref() != Some(new.as_str()) {
        write(&path, &new)?;
    }
    status(id, env, Some(&entry.command))
}

/// Takes Immage's entry out of the app's file; the rest stays.
pub(crate) fn disconnect(id: &str, env: &Env, own: Option<&str>) -> Result<AssistantClient, String> {
    let c = client(id)?;
    let (path, _) = locate(id, env);
    if let Some(text) = read(&path)? {
        let new = match c.format {
            Format::Toml => toml_remove(&text),
            f => json_remove(&text, json_key(f))?,
        };
        if let Some(new) = new {
            write(&path, &new)?;
        }
    }
    status(id, env, own)
}

// ------------------------------------------------------------------ files

fn read(path: &Path) -> Result<Option<String>, String> {
    match std::fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| format!("{} is not text", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

fn write(path: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    let fail = |e: std::io::Error| format!("cannot write {}: {e}", path.display());
    // a linked file (dotfiles kept elsewhere) is written where it lives
    let path = match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_type().is_symlink() => std::fs::canonicalize(path).map_err(fail)?,
        _ => path.to_path_buf(),
    };
    let dir = path.parent().ok_or_else(|| format!("{} has no folder", path.display()))?;
    std::fs::create_dir_all(dir).map_err(fail)?;
    let name = path.file_name().ok_or_else(|| format!("{} has no name", path.display()))?.to_string_lossy().to_string();
    let existing = std::fs::metadata(&path).ok();
    if existing.is_some() {
        let backup = dir.join(format!("{name}.immage-backup"));
        if !backup.exists() {
            std::fs::copy(&path, &backup).map_err(fail)?;
        }
    }
    let tmp = dir.join(format!(".{name}.immage-tmp"));
    let result = (|| {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        if let Some(m) = &existing {
            std::fs::set_permissions(&tmp, m.permissions())?;
        }
        std::fs::rename(&tmp, &path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(fail)
}

// ------------------------------------------------------------------ JSON

fn json_str(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

/// The entry as JSON text whose inner lines sit under `indent`.
fn json_entry(entry: &Entry, vscode: bool, indent: &str) -> String {
    let i = format!("{indent}  ");
    let mut lines = Vec::new();
    if vscode {
        lines.push(format!("{i}\"type\": \"stdio\""));
    }
    lines.push(format!("{i}\"command\": {}", json_str(&entry.command)));
    lines.push(format!("{i}\"args\": [\"mcp\"]"));
    if !entry.env.is_empty() {
        let vars: Vec<String> = entry.env.iter().map(|(k, v)| format!("{i}  {}: {}", json_str(k), json_str(v))).collect();
        lines.push(format!("{i}\"env\": {{\n{}\n{i}}}", vars.join(",\n")));
    }
    format!("{{\n{}\n{indent}}}", lines.join(",\n"))
}

fn parse_root(text: &str) -> Result<Option<serde_json::Value>, String> {
    if text.trim().is_empty() {
        return Ok(None);
    }
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("the file is not valid JSON ({e}), so Immage left it as it is"))?;
    if !v.is_object() {
        return Err("the file does not hold a JSON object, so Immage left it as it is".into());
    }
    Ok(Some(v))
}

fn json_command(text: &str, key: &str) -> Result<Option<String>, String> {
    let Some(root) = parse_root(text)? else { return Ok(None) };
    let Some(entry) = root.get(key).and_then(|s| s.get(NAME)) else { return Ok(None) };
    Ok(Some(entry.get("command").and_then(|c| c.as_str()).unwrap_or_default().to_string()))
}

struct Member {
    key: String,
    /// The key's opening quote.
    start: usize,
    /// The value's first byte and the byte after its last.
    value: (usize, usize),
}

struct Obj {
    open: usize,
    close: usize,
    members: Vec<Member>,
}

impl Obj {
    fn member(&self, key: &str) -> Option<(usize, &Member)> {
        self.members.iter().enumerate().find(|(_, m)| m.key == key)
    }
}

// the scanner runs only over text serde_json has accepted
fn skip_ws(b: &[u8], mut i: usize) -> usize {
    while i < b.len() && b[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

fn string_end(b: &[u8], mut i: usize) -> usize {
    i += 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return i + 1,
            _ => i += 1,
        }
    }
    i
}

fn value_end(b: &[u8], i: usize) -> usize {
    match b.get(i) {
        Some(b'"') => string_end(b, i),
        Some(b'{') | Some(b'[') => {
            let mut depth = 0usize;
            let mut j = i;
            while j < b.len() {
                match b[j] {
                    b'"' => {
                        j = string_end(b, j);
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return j + 1;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            j
        }
        _ => {
            let mut j = i;
            while j < b.len() && !matches!(b[j], b',' | b'}' | b']') && !b[j].is_ascii_whitespace() {
                j += 1;
            }
            j
        }
    }
}

fn object(s: &str, open: usize) -> Result<Obj, String> {
    let b = s.as_bytes();
    let mut members = Vec::new();
    let mut i = skip_ws(b, open + 1);
    while i < b.len() && b[i] == b'"' {
        let kend = string_end(b, i);
        let key: String = serde_json::from_str(&s[i..kend]).map_err(|e| e.to_string())?;
        let colon = skip_ws(b, kend);
        let v = skip_ws(b, colon + 1);
        let vend = value_end(b, v);
        members.push(Member { key, start: i, value: (v, vend) });
        i = skip_ws(b, vend);
        if b.get(i) == Some(&b',') {
            i = skip_ws(b, i + 1);
        }
    }
    if b.get(i) != Some(&b'}') {
        return Err("the file's JSON could not be followed".into());
    }
    Ok(Obj { open, close: i, members })
}

// the whitespace that starts the line holding `pos`
fn line_indent(s: &str, pos: usize) -> &str {
    let start = s[..pos].rfind('\n').map_or(0, |n| n + 1);
    let line = &s[start..];
    &line[..line.len() - line.trim_start_matches([' ', '\t']).len()]
}

// inserts `"key": value` as the object's last member, indented like the others
fn insert_member(s: &str, obj: &Obj, key: &str, value: &dyn Fn(&str) -> String) -> String {
    let own = line_indent(s, obj.open).to_string();
    let first_alone = obj.members.first().filter(|m| line_indent(s, m.start).len() == m.start - s[..m.start].rfind('\n').map_or(0, |n| n + 1));
    let indent = match first_alone {
        Some(m) => line_indent(s, m.start).to_string(),
        None => format!("{own}  "),
    };
    let member = format!("{}: {}", json_str(key), value(&indent));
    match obj.members.last() {
        Some(last) => format!("{},\n{indent}{member}{}", &s[..last.value.1], &s[last.value.1..]),
        None => format!("{}\n{indent}{member}\n{own}{}", &s[..obj.open + 1], &s[obj.close..]),
    }
}

fn json_set(text: &str, key: &str, entry: &dyn Fn(&str) -> String) -> Result<String, String> {
    let owned;
    let s = match parse_root(text)? {
        Some(_) => text,
        None => {
            owned = "{}\n".to_string();
            &owned
        }
    };
    let root = object(s, skip_ws(s.as_bytes(), 0))?;
    let Some((_, list)) = root.member(key) else {
        return Ok(insert_member(s, &root, key, &|indent| {
            let inner = format!("{indent}  ");
            format!("{{\n{inner}{}: {}\n{indent}}}", json_str(NAME), entry(&inner))
        }));
    };
    if s.as_bytes()[list.value.0] != b'{' {
        return Err(format!("\"{key}\" in the file is not an object, so Immage left it as it is"));
    }
    let list = object(s, list.value.0)?;
    Ok(match list.member(NAME) {
        Some((_, m)) => format!("{}{}{}", &s[..m.value.0], entry(line_indent(s, m.start)), &s[m.value.1..]),
        None => insert_member(s, &list, NAME, entry),
    })
}

/// The text without Immage's entry; None when it has none.
fn json_remove(text: &str, key: &str) -> Result<Option<String>, String> {
    if parse_root(text)?.is_none() {
        return Ok(None);
    }
    let root = object(text, skip_ws(text.as_bytes(), 0))?;
    let Some((_, list)) = root.member(key) else { return Ok(None) };
    if text.as_bytes()[list.value.0] != b'{' {
        return Ok(None);
    }
    let list = object(text, list.value.0)?;
    let Some((k, m)) = list.member(NAME) else { return Ok(None) };
    let (from, to) = if list.members.len() == 1 {
        (list.open + 1, list.close)
    } else if k > 0 {
        (list.members[k - 1].value.1, m.value.1)
    } else {
        (m.start, list.members[1].start)
    };
    Ok(Some(format!("{}{}", &text[..from], &text[to..])))
}

// ------------------------------------------------------------------ TOML

/// A TOML basic string.
fn toml_str(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || c as u32 == 0x7f => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn toml_table(entry: &Entry) -> String {
    let mut t = format!("[mcp_servers.{NAME}]\ncommand = {}\nargs = [\"mcp\"]\n", toml_str(&entry.command));
    if !entry.env.is_empty() {
        let vars: Vec<String> = entry.env.iter().map(|(k, v)| format!("{} = {}", toml_str(k), toml_str(v))).collect();
        t.push_str(&format!("env = {{ {} }}\n", vars.join(", ")));
    }
    t
}

// the table a header line opens, with quotes and spaces around its dots gone
fn toml_header(line: &str) -> Option<String> {
    let t = line.trim();
    let t = t.strip_prefix('[')?;
    let end = t.find(']')?;
    let name = t[..end].trim_start_matches('[');
    let rest = t[end..].trim_start_matches(']').trim();
    if !(rest.is_empty() || rest.starts_with('#')) {
        return None;
    }
    Some(name.split('.').map(|p| p.trim().trim_matches(['"', '\''])).collect::<Vec<_>>().join("."))
}

fn ours(table: &str) -> bool {
    let own = format!("mcp_servers.{NAME}");
    table == own || table.starts_with(&format!("{own}."))
}

/// The byte ranges of Immage's tables: each from its header to the next header.
fn toml_spans(text: &str) -> Vec<(usize, usize)> {
    let mut spans = Vec::new();
    let mut open: Option<usize> = None;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        if let Some(name) = toml_header(line) {
            if let Some(start) = open.take() {
                spans.push((start, at));
            }
            if ours(&name) {
                open = Some(at);
            }
        }
        at += line.len();
    }
    if let Some(start) = open {
        spans.push((start, text.len()));
    }
    spans
}

fn toml_command(text: &str) -> Option<String> {
    let &(start, end) = toml_spans(text).first()?;
    let table = &text[start..end];
    for line in table.lines().skip(1) {
        let Some((k, v)) = line.split_once('=') else { continue };
        if k.trim() != "command" {
            continue;
        }
        return Some(toml_unquote(v.trim()).unwrap_or_default());
    }
    Some(String::new())
}

fn toml_unquote(v: &str) -> Option<String> {
    if let Some(rest) = v.strip_prefix('\'') {
        return Some(rest[..rest.find('\'')?].to_string());
    }
    let mut chars = v.strip_prefix('"')?.chars();
    let mut out = String::new();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => match chars.next()? {
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                'u' => {
                    let hex: String = chars.by_ref().take(4).collect();
                    out.push(char::from_u32(u32::from_str_radix(&hex, 16).ok()?)?);
                }
                c => out.push(c),
            },
            c => out.push(c),
        }
    }
    None
}

fn toml_set(text: &str, entry: &Entry) -> String {
    let table = toml_table(entry);
    let spans = toml_spans(text);
    let Some(&(start, end)) = spans.first() else {
        let mut out = text.to_string();
        if !out.is_empty() {
            if !out.ends_with('\n') {
                out.push('\n');
            }
            out.push('\n');
        }
        out.push_str(&table);
        return out;
    };
    // keep the blank line the old table had before the next one
    let mut out = text.to_string();
    for &(s, e) in spans[1..].iter().rev() {
        out.replace_range(s..e, "");
    }
    let replacement = if end < text.len() { format!("{table}\n") } else { table };
    out.replace_range(start..end, &replacement);
    out
}

fn toml_remove(text: &str) -> Option<String> {
    let spans = toml_spans(text);
    if spans.is_empty() {
        return None;
    }
    let mut out = text.to_string();
    for &(s, e) in spans.iter().rev() {
        out.replace_range(s..e, "");
        // the blank line `toml_set` put before a table it added at the end
        if e == text.len() && out.ends_with("\n\n") {
            out.pop();
        }
    }
    Some(out)
}

// ------------------------------------------------------------------ commands

fn real_env() -> Result<Env, String> {
    Env::current().ok_or_else(|| "cannot find your home folder".to_string())
}

fn own_command() -> Option<String> {
    crate::assistant_window::own_program().and_then(|p| p.to_str().map(str::to_string))
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "the operation failed".to_string())?
}

/// Every AI app Immage knows, found on this computer or not.
#[tauri::command]
#[specta::specta]
pub(crate) async fn assistant_clients() -> Result<Vec<AssistantClient>, String> {
    blocking(|| {
        let env = real_env()?;
        let own = own_command();
        CLIENTS.iter().map(|c| status(c.id, &env, own.as_deref())).collect()
    })
    .await
}

/// Adds this Immage to the app's MCP servers.
#[tauri::command]
#[specta::specta]
pub(crate) async fn assistant_client_connect(id: String) -> Result<AssistantClient, String> {
    blocking(move || connect(&id, &real_env()?, &Entry::current()?)).await
}

/// Takes Immage out of the app's MCP servers.
#[tauri::command]
#[specta::specta]
pub(crate) async fn assistant_client_disconnect(id: String) -> Result<AssistantClient, String> {
    blocking(move || disconnect(&id, &real_env()?, own_command().as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(dir: &Path, os: Os) -> Env {
        Env {
            os,
            home: dir.join("home"),
            appdata: Some(dir.join("appdata")),
            xdg_config: None,
            path: None,
            applications: None,
        }
    }

    fn entry(command: &str) -> Entry {
        Entry { command: command.into(), env: vec![] }
    }

    fn put(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn get(path: &Path) -> String {
        std::fs::read_to_string(path).unwrap()
    }

    #[test]
    fn not_installed_until_its_folder_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Linux);
        std::fs::create_dir_all(&env.home).unwrap();
        for c in CLIENTS {
            assert_eq!(status(c.id, &env, Some("/x")).unwrap().state, ClientState::NotInstalled, "{}", c.id);
            assert!(connect(c.id, &env, &entry("/x")).is_err());
        }
        std::fs::create_dir_all(env.home.join(".cursor")).unwrap();
        assert_eq!(status("cursor", &env, Some("/x")).unwrap().state, ClientState::NotConnected);
    }

    #[test]
    fn json_keeps_other_servers_and_keys_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Linux);
        let file = env.home.join(".cursor/mcp.json");
        let original = "{\n  \"zeta\": 1,\n  \"mcpServers\": {\n    \"other\": {\"command\": \"o\"}\n  },\n  \"alpha\": [1, 2]\n}\n";
        put(&file, original);
        let c = connect("cursor", &env, &entry("/opt/immage")).unwrap();
        assert_eq!(c.state, ClientState::Connected);
        let text = get(&file);
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["mcpServers"]["other"]["command"], "o");
        assert_eq!(v["mcpServers"]["immage"]["command"], "/opt/immage");
        assert_eq!(v["mcpServers"]["immage"]["args"], serde_json::json!(["mcp"]));
        assert!(text.find("zeta").unwrap() < text.find("alpha").unwrap(), "order kept: {text}");
        assert_eq!(get(&env.home.join(".cursor/mcp.json.immage-backup")), original);
        // connecting again changes nothing
        connect("cursor", &env, &entry("/opt/immage")).unwrap();
        assert_eq!(get(&file), text);
        // disconnect gives back the original bytes
        let c = disconnect("cursor", &env, Some("/opt/immage")).unwrap();
        assert_eq!(c.state, ClientState::NotConnected);
        assert_eq!(get(&file), original);
    }

    #[test]
    fn json_without_a_server_list_or_file() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Linux);
        // Claude Code: settings but no servers
        let file = env.home.join(".claude.json");
        put(&file, "{\"numStartups\": 3}");
        connect("claude-code", &env, &entry("/a/immage")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&get(&file)).unwrap();
        assert_eq!(v["numStartups"], 3);
        assert_eq!(v["mcpServers"]["immage"]["command"], "/a/immage");
        // LM Studio: installed, no file yet
        std::fs::create_dir_all(env.home.join(".lmstudio")).unwrap();
        connect("lm-studio", &env, &entry("/a/immage")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&get(&env.home.join(".lmstudio/mcp.json"))).unwrap();
        assert_eq!(v["mcpServers"]["immage"]["command"], "/a/immage");
        assert!(!env.home.join(".lmstudio/mcp.json.immage-backup").exists());
        // the last server out leaves an empty list
        disconnect("lm-studio", &env, None).unwrap();
        let v: serde_json::Value = serde_json::from_str(&get(&env.home.join(".lmstudio/mcp.json"))).unwrap();
        assert_eq!(v, serde_json::json!({"mcpServers": {}}));
    }

    #[test]
    fn json_replaces_a_stale_entry_and_removes_only_ours() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Linux);
        let file = env.home.join(".codeium/windsurf/mcp_config.json");
        put(&file, r#"{"mcpServers":{"immage":{"command":"/old"},"b":{"command":"b"}}}"#);
        assert_eq!(status("windsurf", &env, Some("/new")).unwrap().state, ClientState::OtherPath);
        connect("windsurf", &env, &entry("/new")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&get(&file)).unwrap();
        assert_eq!(v["mcpServers"]["immage"]["command"], "/new");
        assert_eq!(v["mcpServers"]["b"]["command"], "b");
        disconnect("windsurf", &env, Some("/new")).unwrap();
        assert_eq!(get(&file), r#"{"mcpServers":{"b":{"command":"b"}}}"#);
        // ours in the middle
        put(&file, r#"{"mcpServers":{"a":1,"immage":{},"b":2}}"#);
        disconnect("windsurf", &env, None).unwrap();
        assert_eq!(get(&file), r#"{"mcpServers":{"a":1,"b":2}}"#);
        // the backup is the first original only
        assert_eq!(get(&env.home.join(".codeium/windsurf/mcp_config.json.immage-backup")), r#"{"mcpServers":{"immage":{"command":"/old"},"b":{"command":"b"}}}"#);
    }

    #[test]
    fn invalid_json_is_refused_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Linux);
        let file = env.home.join(".gemini/settings.json");
        let broken = "{ \"theme\": \"dark\", // a comment\n}";
        put(&file, broken);
        assert_eq!(status("gemini-cli", &env, Some("/x")).unwrap().state, ClientState::Unreadable);
        assert!(connect("gemini-cli", &env, &entry("/x")).is_err());
        assert!(disconnect("gemini-cli", &env, None).is_err());
        assert_eq!(get(&file), broken);
        assert!(!env.home.join(".gemini/settings.json.immage-backup").exists());
        put(&file, "[1]");
        assert!(connect("gemini-cli", &env, &entry("/x")).is_err());
        put(&file, r#"{"mcpServers": []}"#);
        assert!(connect("gemini-cli", &env, &entry("/x")).is_err());
    }

    #[test]
    fn vscode_uses_servers_with_a_type() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Windows);
        let user = dir.path().join("appdata/Code/User");
        std::fs::create_dir_all(&user).unwrap();
        let e = Entry { command: r"C:\Program Files\Immage\immage-cli.exe".into(), env: vec![] };
        assert_eq!(connect("vscode", &env, &e).unwrap().state, ClientState::Connected);
        let v: serde_json::Value = serde_json::from_str(&get(&user.join("mcp.json"))).unwrap();
        assert_eq!(v, serde_json::json!({"servers": {"immage": {"type": "stdio", "command": e.command, "args": ["mcp"]}}}));
    }

    #[test]
    fn claude_desktop_and_antigravity_paths() {
        let dir = tempfile::tempdir().unwrap();
        let mac = env(dir.path(), Os::Mac);
        assert_eq!(locate("claude-desktop", &mac).0, mac.home.join("Library/Application Support/Claude/claude_desktop_config.json"));
        let win = env(dir.path(), Os::Windows);
        assert_eq!(locate("claude-desktop", &win).0, dir.path().join("appdata/Claude/claude_desktop_config.json"));
        let linux = env(dir.path(), Os::Linux);
        assert_eq!(locate("claude-desktop", &linux).0, linux.home.join(".config/Claude/claude_desktop_config.json"));
        // Antigravity: its own file unless only the other one is there
        assert_eq!(locate("antigravity", &linux).0, linux.home.join(".gemini/antigravity/mcp_config.json"));
        put(&linux.home.join(".gemini/config/mcp_config.json"), "{}");
        assert_eq!(locate("antigravity", &linux), (linux.home.join(".gemini/config/mcp_config.json"), true));
        put(&linux.home.join(".gemini/antigravity/mcp_config.json"), "{}");
        assert_eq!(locate("antigravity", &linux).0, linux.home.join(".gemini/antigravity/mcp_config.json"));
    }

    #[test]
    fn json_env_for_development_builds() {
        let e = Entry { command: "/a".into(), env: vec![("LD_LIBRARY_PATH".into(), "/l".into())] };
        let text = json_set("", "mcpServers", &|i| json_entry(&e, false, i)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["mcpServers"]["immage"]["env"]["LD_LIBRARY_PATH"], "/l");
    }

    #[test]
    fn toml_add_replace_remove_keeps_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let env = env(dir.path(), Os::Linux);
        let file = env.home.join(".codex/config.toml");
        let original = "model = \"gpt-5\"\n# my servers\n[mcp_servers.docs]\ncommand = \"docs\"\nargs = []\n";
        put(&file, original);
        assert_eq!(status("codex", &env, Some("/i")).unwrap().state, ClientState::NotConnected);
        assert_eq!(connect("codex", &env, &entry("/i")).unwrap().state, ClientState::Connected);
        let text = get(&file);
        assert_eq!(text, format!("{original}\n[mcp_servers.immage]\ncommand = \"/i\"\nargs = [\"mcp\"]\n"));
        // replaced where it is, with what follows kept
        let with_after = format!("{text}\n[profiles.x]\nmodel = \"o3\"\n");
        put(&file, &with_after);
        connect("codex", &env, &entry("/j")).unwrap();
        assert_eq!(get(&file), with_after.replace("\"/i\"", "\"/j\""));
        assert_eq!(status("codex", &env, Some("/i")).unwrap().state, ClientState::OtherPath);
        disconnect("codex", &env, None).unwrap();
        assert_eq!(get(&file), format!("{original}\n[profiles.x]\nmodel = \"o3\"\n"));
        // round trip at the end of the file
        put(&file, original);
        connect("codex", &env, &entry("/i")).unwrap();
        disconnect("codex", &env, None).unwrap();
        assert_eq!(get(&file), original);
        // a subtable of ours goes with it
        let sub = "[mcp_servers.immage]\ncommand = 'x'\n\n[mcp_servers.immage.env]\nA = \"b\"\n\n[other]\nk = 1\n";
        assert_eq!(toml_command(sub).as_deref(), Some("x"));
        assert_eq!(toml_remove(sub).unwrap(), "[other]\nk = 1\n");
        assert_eq!(toml_set(sub, &entry("/z")), "[mcp_servers.immage]\ncommand = \"/z\"\nargs = [\"mcp\"]\n\n[other]\nk = 1\n");
        assert_eq!(toml_header("[ mcp_servers . \"immage\" ] # ok").as_deref(), Some("mcp_servers.immage"));
        assert_eq!(toml_header("args = [\"a\"]"), None);
    }

    #[test]
    fn toml_escapes_windows_paths() {
        let e = Entry { command: r#"C:\Users\Ann "A"\Immage\immage-cli.exe"#.into(), env: vec![("LD_LIBRARY_PATH".into(), "/l".into())] };
        let text = toml_set("", &e);
        assert!(text.contains(r#"command = "C:\\Users\\Ann \"A\"\\Immage\\immage-cli.exe""#), "{text}");
        assert!(text.contains("env = { \"LD_LIBRARY_PATH\" = \"/l\" }"), "{text}");
        assert_eq!(toml_command(&text).as_deref(), Some(e.command.as_str()));
        assert_eq!(toml_str("a\u{1}b"), "\"a\\u0001b\"");
    }
}
