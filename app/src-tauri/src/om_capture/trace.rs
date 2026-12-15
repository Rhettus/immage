// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! tethering.log: what Immage asked the camera and what it answered, so a
//! support bundle can show why a setting or a shot failed. Design:
//! notes/tethering-trace-design.md.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

pub(crate) const FILE: &str = "tethering.log";
const ROTATE_AT: u64 = 2 * 1024 * 1024;

struct Trace {
    path: PathBuf,
    file: Option<File>,
}

// LOCK ORDER: a leaf. Never taken while PREVIEW is held; its write is a
// local append in the runtime folder. Called from camera threads only.
static TRACE: Mutex<Option<Trace>> = Mutex::new(None);

pub(crate) fn init(runtime: &Path) {
    *TRACE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Trace { path: runtime.join(FILE), file: None });
}

pub(crate) fn note(line: &str) {
    let mut guard = TRACE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(trace) = guard.as_mut() else { return };
    if trace.file.is_none() {
        trace.file = OpenOptions::new().create(true).append(true).open(&trace.path).ok();
    }
    let Some(file) = trace.file.as_mut() else { return };
    let _ = writeln!(file, "{} {line}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"));
    if file.metadata().is_ok_and(|m| m.len() > ROTATE_AT) {
        trace.file = None;
        let _ = std::fs::rename(&trace.path, trace.path.with_extension("log.1"));
    }
}

/// For async code: the write goes to a blocking worker.
pub(crate) fn note_later(line: String) {
    tauri::async_runtime::spawn_blocking(move || note(&line));
}

/// The log, the rotated copy first, for the support bundle.
pub(crate) fn read(runtime: &Path) -> String {
    let path = runtime.join(FILE);
    let text: String = [path.with_extension("log.1"), path]
        .iter()
        .filter_map(|p| std::fs::read(p).ok())
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .collect();
    if text.is_empty() { "There is no tethering.log yet.".into() } else { text }
}

fn hex(bytes: &[u8]) -> String {
    let mut out: String = bytes.iter().take(16).map(|b| format!("{b:02x}")).collect();
    if bytes.len() > 16 {
        out.push('…');
    }
    out
}

// live-view frame reads succeed many times a second: only the unusual ones
const FRAME_READ: u16 = 0x9484;
const SLOW: Duration = Duration::from_millis(500);

pub(super) fn exchange(
    transport: &str,
    code: u16,
    params: &[u32],
    outgoing: Option<&[u8]>,
    received: u64,
    elapsed: Duration,
    result: &std::io::Result<u16>,
) {
    if code == FRAME_READ && matches!(result, Ok(0x2001)) && elapsed < SLOW {
        return;
    }
    let params: Vec<String> = params.iter().map(|p| format!("{p:x}")).collect();
    let out = outgoing.map(|b| format!(" out={}", hex(b))).unwrap_or_default();
    let answer = match result {
        Ok(status) => format!("{status:04x}"),
        Err(e) => format!("error {:?}", e.kind()),
    };
    note(&format!(
        "[ptp {transport}] {code:04x}({}){out} -> {answer} in={received} {} ms",
        params.join(","),
        elapsed.as_millis()
    ));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_is_short() {
        assert_eq!(hex(&[1, 0xab]), "01ab");
        assert!(hex(&[0; 20]).ends_with('…'));
    }
}
