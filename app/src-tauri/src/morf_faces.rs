// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Delta sync of face detections, embeddings, and CLIP `person_share` from Immage Accelerator
//! into `faces.sqlite`.
//!
//! Locking & queueing (see `notes/design-morf-faces.md`):
//! - Runs as a single-flight job (`"faces:accelerator"`) on the shared `AnalysisQueue`, driven by
//!   `faces_service::Service::run` whenever People is enabled and allowed (`may_scan`).
//! - `State::inner` is a strict leaf lock guarding only small in-memory status/schedule fields.
//!   It is never held across HTTP, SQLite, keyring, or filesystem calls, and never nested with
//!   `FaceStore`'s connection lock.
//! - Every write to `faces.sqlite` carries the `epoch` captured at the start of the pass so
//!   `faces_delete_all` or a backup restore cleanly rejects stale in-flight writes.

use crate::faces_detect as det;
use crate::faces_models as fm;
use crate::faces_store::{FaceStore, NewFace};
use crate::morf_photo::{self, AccelFaceItem, Api, Config, FacesCapability};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const SYNC_EVERY: Duration = Duration::from_secs(30);
const MORE_DELAY: Duration = Duration::from_secs(1);
const BACKOFF_FIRST: Duration = Duration::from_secs(30);
const BACKOFF_MAX: Duration = Duration::from_secs(300);
const PAGE_LIMIT: usize = 500;
const MAX_PAGES_PER_PASS: usize = 4;

const META_ORIGIN: &str = "accel_faces_origin";
const META_CATALOG: &str = "accel_faces_catalog_id";
const META_RECOGNIZER: &str = "accel_faces_recognizer";
const META_SEQ: &str = "accel_faces_seq";

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AcceleratorFacesStatus {
    /// "idle", "indexing", "warming", "paused", "starting", "retrying", "error", "disabled"
    pub state: String,
    /// Recognizer running on the Accelerator ("sface" or "arcface").
    pub recognizer: String,
    /// True when the Accelerator's recognizer differs from Immage's active recognizer;
    /// syncing is paused to avoid mixing embedding vector spaces.
    pub mismatch: bool,
    /// Photos indexed on the Accelerator (from its status report).
    pub indexed: u32,
    /// Photos synced into this computer's faces.sqlite in this session.
    pub synced: u32,
}

#[derive(Default)]
struct Inner {
    status: Option<AcceleratorFacesStatus>,
    active_root: Option<PathBuf>,
    next_try: Option<Instant>,
    backoff: Duration,
    synced_session: u64,
}

#[derive(Default)]
pub struct State {
    inner: Mutex<Inner>,
}

impl State {
    pub fn status(&self) -> Option<AcceleratorFacesStatus> {
        self.inner.lock().unwrap().status.clone()
    }

    pub fn active_root(&self) -> Option<PathBuf> {
        self.inner.lock().unwrap().active_root.clone()
    }

    pub fn due(&self) -> bool {
        let g = self.inner.lock().unwrap();
        g.next_try.is_none_or(|t| Instant::now() >= t)
    }

    pub fn reset_schedule(&self) {
        let mut g = self.inner.lock().unwrap();
        g.next_try = None;
        g.backoff = Duration::ZERO;
    }

    pub fn clear(&self) {
        let mut g = self.inner.lock().unwrap();
        g.status = None;
        g.active_root = None;
        g.next_try = None;
        g.backoff = Duration::ZERO;
    }

    fn set_inactive(&self) {
        let mut g = self.inner.lock().unwrap();
        g.status = None;
        g.active_root = None;
        g.backoff = Duration::ZERO;
        g.next_try = Some(Instant::now() + SYNC_EVERY);
    }

    fn set_mismatch(&self, cap: &FacesCapability, accel_rec: String) {
        let mut g = self.inner.lock().unwrap();
        g.active_root = None;
        g.backoff = Duration::ZERO;
        g.next_try = Some(Instant::now() + SYNC_EVERY);
        g.status = Some(AcceleratorFacesStatus {
            state: cap.state.clone(),
            recognizer: accel_rec,
            mismatch: true,
            indexed: cap.indexed.min(u32::MAX as u64) as u32,
            synced: g.synced_session.min(u32::MAX as u64) as u32,
        });
    }

    fn set_active(&self, root: Option<PathBuf>, cap: &FacesCapability, accel_rec: String, applied: u64, has_more: bool) {
        let mut g = self.inner.lock().unwrap();
        g.active_root = root;
        g.backoff = Duration::ZERO;
        g.synced_session = g.synced_session.saturating_add(applied);
        g.next_try = Some(Instant::now() + if has_more { MORE_DELAY } else { SYNC_EVERY });
        g.status = Some(AcceleratorFacesStatus {
            state: cap.state.clone(),
            recognizer: accel_rec,
            mismatch: false,
            indexed: cap.indexed.min(u32::MAX as u64) as u32,
            synced: g.synced_session.min(u32::MAX as u64) as u32,
        });
    }

    fn set_error(&self) {
        let mut g = self.inner.lock().unwrap();
        let next = if g.backoff.is_zero() {
            BACKOFF_FIRST
        } else {
            (g.backoff * 2).min(BACKOFF_MAX)
        };
        g.backoff = next;
        g.next_try = Some(Instant::now() + next);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum SyncOutcome {
    NotConfigured,
    Inactive,
    Mismatch,
    UpToDate,
    Synced { applied: u64, faces_synced: u64, has_more: bool },
    Error(String),
}

/// Runs one bounded delta-sync pass against the configured Immage Accelerator.
pub fn sync_once(
    state: &State,
    runtime: &Path,
    store: &FaceStore,
    local_recognizer: fm::Recognizer,
    local_model: &str,
    cancelled: &dyn Fn() -> bool,
) -> SyncOutcome {
    let cfg = morf_photo::load(runtime);
    if !cfg.enabled || cfg.validate_mapping().is_err() {
        state.clear();
        return SyncOutcome::NotConfigured;
    }
    let mut api = match cfg.client(None) {
        Ok(api) => api,
        Err(e) => {
            state.set_error();
            return SyncOutcome::Error(e);
        }
    };
    sync_with_api(state, &cfg, &mut api, store, local_recognizer, local_model, cancelled)
}

pub(crate) fn sync_with_api(
    state: &State,
    cfg: &Config,
    api: &mut Api,
    store: &FaceStore,
    local_recognizer: fm::Recognizer,
    local_model: &str,
    cancelled: &dyn Fn() -> bool,
) -> SyncOutcome {
    let metrics = match cfg.metrics_with_api(api) {
        Ok(m) => m,
        Err(e) => {
            state.set_error();
            return SyncOutcome::Error(e);
        }
    };
    let Some(cap) = FacesCapability::from_metrics(&metrics).filter(|c| c.serving()) else {
        state.set_inactive();
        return SyncOutcome::Inactive;
    };

    let local_rec = match local_recognizer {
        fm::Recognizer::Arcface => "arcface",
        fm::Recognizer::Sface => "sface",
    };
    let accel_rec = cap.recognizer.to_ascii_lowercase();
    if accel_rec != local_rec {
        state.set_mismatch(&cap, accel_rec);
        return SyncOutcome::Mismatch;
    }

    let expected_dims = match local_recognizer {
        fm::Recognizer::Arcface => fm::ARCFACE_DIMS,
        fm::Recognizer::Sface => det::EMBED_DIMS,
    };

    let origin = match cfg.origin() {
        Ok(o) => o,
        Err(e) => {
            state.set_error();
            return SyncOutcome::Error(e);
        }
    };

    let epoch = store.epoch();
    let stored_origin = store.meta_get(META_ORIGIN).ok().flatten().unwrap_or_default();
    let stored_catalog = store.meta_get(META_CATALOG).ok().flatten().unwrap_or_default();
    let stored_rec = store.meta_get(META_RECOGNIZER).ok().flatten().unwrap_or_default();
    let mut since = store
        .meta_get(META_SEQ)
        .ok()
        .flatten()
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);

    let mut active_catalog = cap.catalog_id.clone();
    if stored_origin != origin || stored_catalog != active_catalog || stored_rec != accel_rec {
        since = 0;
        if let Err(e) = persist_cursor(store, epoch, &origin, &active_catalog, &accel_rec, 0) {
            state.set_error();
            return SyncOutcome::Error(e);
        }
    }

    if cap.high_water > 0 && since >= cap.high_water {
        state.set_active(cfg.configured_root(), &cap, accel_rec, 0, false);
        return SyncOutcome::UpToDate;
    }

    let mut applied: u64 = 0;
    let mut faces_synced: u64 = 0;
    let mut has_more = false;

    for _ in 0..MAX_PAGES_PER_PASS {
        if cancelled() {
            has_more = true;
            break;
        }
        let page = match cfg.faces_changes_with_api(since, PAGE_LIMIT, api) {
            Ok(p) => p,
            Err(e) => {
                state.set_error();
                return SyncOutcome::Error(e);
            }
        };
        if !page.catalog_id.is_empty() && page.catalog_id != active_catalog {
            active_catalog = page.catalog_id.clone();
            if let Err(e) = persist_cursor(store, epoch, &origin, &active_catalog, &accel_rec, 0) {
                state.set_error();
                return SyncOutcome::Error(e);
            }
            has_more = true;
            break;
        }

        if page.items.is_empty() {
            since = since.max(page.high_water);
            let _ = store.meta_set_at(epoch, META_SEQ, &since.to_string());
            has_more = false;
            break;
        }

        let mut max_seq = since;
        for item in &page.items {
            max_seq = max_seq.max(item.seq);
            let Ok(Some(local_path)) = cfg.mapped_file(&item.path) else {
                continue;
            };
            let Some(local_str) = local_path.to_str() else {
                continue;
            };
            if item.deleted {
                match store.delete_photo_at(epoch, local_str) {
                    Ok(true) => applied += 1,
                    Ok(false) => {}
                    Err(e) => {
                        state.set_error();
                        return SyncOutcome::Error(e);
                    }
                }
                continue;
            }
            let new_faces: Vec<NewFace> = item
                .faces
                .iter()
                .filter_map(|f| decode_face(f, expected_dims))
                .collect();
            let companion_local = item
                .companion_of
                .as_deref()
                .and_then(|c| cfg.mapped_file(c).ok().flatten())
                .and_then(|p| p.to_str().map(str::to_owned));
            let fingerprint = format!("accel:{}:{}", item.mtime, item.size);
            let width = item.width.max(1);
            let height = item.height.max(1);
            let share = item.person_share.filter(|v| v.is_finite() && (0.0..=1.0).contains(v));
            match store.put_scan_with_share_at(
                epoch,
                local_str,
                &fingerprint,
                local_model,
                width,
                height,
                &new_faces,
                companion_local.as_deref(),
                share,
            ) {
                Ok(_) => {
                    applied += 1;
                    faces_synced += new_faces.len() as u64;
                }
                Err(e) => {
                    state.set_error();
                    return SyncOutcome::Error(e);
                }
            }
        }

        since = if page.has_more {
            max_seq
        } else {
            max_seq.max(page.high_water)
        };
        if let Err(e) = store.meta_set_at(epoch, META_SEQ, &since.to_string()) {
            state.set_error();
            return SyncOutcome::Error(e);
        }

        has_more = page.has_more;
        if !has_more {
            break;
        }
    }

    state.set_active(cfg.configured_root(), &cap, accel_rec, applied, has_more);
    if applied == 0 && !has_more {
        SyncOutcome::UpToDate
    } else {
        SyncOutcome::Synced {
            applied,
            faces_synced,
            has_more,
        }
    }
}

fn persist_cursor(
    store: &FaceStore,
    epoch: u64,
    origin: &str,
    catalog_id: &str,
    recognizer: &str,
    seq: i64,
) -> Result<(), String> {
    store.meta_set_at(epoch, META_ORIGIN, origin)?;
    store.meta_set_at(epoch, META_CATALOG, catalog_id)?;
    store.meta_set_at(epoch, META_RECOGNIZER, recognizer)?;
    store.meta_set_at(epoch, META_SEQ, &seq.to_string())
}

fn decode_face(f: &AccelFaceItem, expected_dims: usize) -> Option<NewFace> {
    if !(f.x.is_finite() && f.y.is_finite() && f.w.is_finite() && f.h.is_finite() && f.score.is_finite()) {
        return None;
    }
    if f.x < 0.0 || f.y < 0.0 || f.w <= 0.0 || f.h <= 0.0 || f.x + f.w > 1.0001 || f.y + f.h > 1.0001 {
        return None;
    }
    if f.lm.len() != 10 || f.lm.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let bytes = decode_base64(&f.emb_b64)?;
    if bytes.len() != expected_dims * 4 {
        return None;
    }
    let mut emb = Vec::with_capacity(expected_dims);
    for chunk in bytes.chunks_exact(4) {
        let v = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        if !v.is_finite() {
            return None;
        }
        emb.push(v);
    }
    if !det::l2_normalise(&mut emb) {
        return None;
    }
    let mut lm = [0.0f32; 10];
    lm.copy_from_slice(&f.lm);
    Some(NewFace {
        x: f.x,
        y: f.y,
        w: f.w,
        h: f.h,
        score: f.score,
        lm,
        frontal: if f.frontal.is_finite() { f.frontal.clamp(0.0, 1.0) } else { 0.0 },
        roll: if f.roll.is_finite() { f.roll } else { 0.0 },
        aligned: f.aligned,
        emb,
        strength: f.strength.filter(|v| v.is_finite() && *v >= 0.0),
    })
}

/// Standard RFC 4648 base64 decoder (ignores ASCII whitespace).
pub(crate) fn decode_base64(input: &str) -> Option<Vec<u8>> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    let mut padded = false;
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            padded = true;
            continue;
        }
        if padded {
            return None;
        }
        let v = val(b)?;
        buf = (buf << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::base64 as encode_base64;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn emb_b64(dims: usize, seed: f32) -> String {
        let mut v = vec![0.0f32; dims];
        v[0] = seed.cos();
        v[1] = seed.sin();
        let mut bytes = Vec::with_capacity(dims * 4);
        for x in v {
            bytes.extend_from_slice(&x.to_le_bytes());
        }
        encode_base64(&bytes)
    }

    fn spawn_mock(routes: Vec<(String, String)>) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let max_reqs = routes.len();
        let handle = std::thread::spawn(move || {
            for _ in 0..max_reqs {
                let Ok((mut stream, _)) = listener.accept() else { break };
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let first_line = req.lines().next().unwrap_or("");
                let target = first_line.split_whitespace().nth(1).unwrap_or("");
                let idx = count.fetch_add(1, Ordering::SeqCst);
                let (expected_prefix, body) = &routes[idx];
                assert!(target.starts_with(expected_prefix), "unexpected path {target}, expected {expected_prefix}");
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn base64_round_trips() {
        let data = [0u8, 1, 2, 127, 128, 254, 255];
        let encoded = encode_base64(&data);
        assert_eq!(decode_base64(&encoded).unwrap(), data);
        assert_eq!(decode_base64("").unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn delta_sync_stores_faces_person_share_and_preserves_naming() {
        let emb = emb_b64(128, 0.25);
        let status_json = serde_json::json!({
            "state": "idle",
            "faces": {
                "state": "idle",
                "enabled": true,
                "model_version": "yunet-2023mar+sface-2021dec",
                "recognizer": "sface",
                "detect_size": 1024,
                "indexed": 1,
                "eligible": 1,
                "failed": 0,
                "faces_found": 1,
                "high_water": 1,
                "catalog_id": "cat-1",
                "has_person_share": true,
                "has_eyes": false
            }
        })
        .to_string();
        let changes_json = serde_json::json!({
            "catalog_id": "cat-1",
            "high_water": 1,
            "model_version": "yunet-2023mar+sface-2021dec",
            "has_more": false,
            "items": [{
                "path": "/photos/2026/a.jpg",
                "mtime": 1700000000,
                "size": 12345,
                "width": 1600,
                "height": 1200,
                "model": "yunet-2023mar+sface-2021dec",
                "person_share": 0.12,
                "companion_of": null,
                "seq": 1,
                "deleted": false,
                "faces": [{
                    "x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3,
                    "score": 0.72,
                    "lm": [0.3, 0.3, 0.4, 0.3, 0.35, 0.38, 0.31, 0.44, 0.39, 0.44],
                    "frontal": 0.9,
                    "roll": 2.0,
                    "aligned": true,
                    "strength": 6.2,
                    "emb_b64": emb
                }]
            }]
        })
        .to_string();

        let (url, server) = spawn_mock(vec![
            ("/api/v1/index/status".into(), status_json),
            ("/api/v1/faces/changes?since=0".into(), changes_json),
        ]);
        let cfg = Config {
            enabled: true,
            sync_thumbnails: false,
            url,
            server_path: "/photos".into(),
            local_path: "/mnt/nas".into(),
        };
        let mut api = cfg.client(Some("test-key")).unwrap();
        let store = FaceStore::from_connection(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let state = State::default();

        let outcome = sync_with_api(
            &state,
            &cfg,
            &mut api,
            &store,
            fm::Recognizer::Sface,
            "yunet-2023mar+sface-2021dec",
            &|| false,
        );
        server.join().unwrap();
        assert_eq!(outcome, SyncOutcome::Synced { applied: 1, faces_synced: 1, has_more: false });

        let faces = store.photo_faces("/mnt/nas/2026/a.jpg").unwrap();
        assert_eq!(faces.len(), 1);
        let doubtable = store.doubtable("yunet-2023mar+sface-2021dec", 0.80).unwrap();
        assert_eq!(doubtable.len(), 1);
        assert!((doubtable[0].person_share.unwrap() - 0.12).abs() < 1e-4);
        assert_eq!(store.meta_get(META_SEQ).unwrap().as_deref(), Some("1"));
        assert_eq!(state.active_root(), Some(PathBuf::from("/mnt/nas")));
        assert!(!state.status().unwrap().mismatch);
    }

    #[test]
    fn recognizer_mismatch_pauses_sync_without_mixing_vectors() {
        let status_json = serde_json::json!({
            "state": "idle",
            "faces": {
                "state": "idle",
                "enabled": true,
                "model_version": "yunet-2023mar+arcface-w600k_r50",
                "recognizer": "arcface",
                "detect_size": 1024,
                "indexed": 10,
                "eligible": 10,
                "failed": 0,
                "faces_found": 5,
                "high_water": 10,
                "catalog_id": "cat-1",
                "has_person_share": true,
                "has_eyes": false
            }
        })
        .to_string();
        let (url, server) = spawn_mock(vec![("/api/v1/index/status".into(), status_json)]);
        let cfg = Config {
            enabled: true,
            sync_thumbnails: false,
            url,
            server_path: "/photos".into(),
            local_path: "/mnt/nas".into(),
        };
        let mut api = cfg.client(Some("test-key")).unwrap();
        let store = FaceStore::from_connection(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
        let state = State::default();

        let outcome = sync_with_api(
            &state,
            &cfg,
            &mut api,
            &store,
            fm::Recognizer::Sface,
            "yunet-2023mar+sface-2021dec",
            &|| false,
        );
        server.join().unwrap();
        assert_eq!(outcome, SyncOutcome::Mismatch);
        let st = state.status().unwrap();
        assert!(st.mismatch);
        assert_eq!(st.recognizer, "arcface");
        assert!(state.active_root().is_none());
    }
}
