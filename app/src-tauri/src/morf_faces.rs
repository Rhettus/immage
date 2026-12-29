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
use crate::faces_store::{self, FaceStore, NewFace, PhotoMove, ACCEL_SEQ as META_SEQ};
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
/// The local model version the synced rows were written as: a change makes them all stale.
const META_MODEL: &str = "accel_faces_model";
/// The folder mapping the changes were read with, as JSON `[server, local]`.
const META_MAPPING: &str = "accel_faces_mapping";
/// Mappings used before, newest first, whose photos may still be stored at their old paths; cleared when a sync with the
/// new mapping has read every change.
const META_MOVED_FROM: &str = "accel_faces_moved_from";
/// When the changes were last begun from 0 (as `photos.scanned_at`).
const META_STARTED: &str = "accel_faces_started";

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
    /// the last pass read every change there was, and nothing has asked for another since
    caught_up: bool,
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

    /// The root, once every change under it has been read: what is still stale there is not waiting for anything.
    pub fn settled_root(&self) -> Option<PathBuf> {
        let g = self.inner.lock().unwrap();
        g.active_root.clone().filter(|_| g.caught_up)
    }

    pub fn due(&self) -> bool {
        let g = self.inner.lock().unwrap();
        g.next_try.is_none_or(|t| Instant::now() >= t)
    }

    pub fn reset_schedule(&self) {
        let mut g = self.inner.lock().unwrap();
        g.next_try = None;
        g.backoff = Duration::ZERO;
        g.caught_up = false;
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
        g.caught_up = !has_more;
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
    let stored_model = store.meta_get(META_MODEL).ok().flatten().unwrap_or_default();
    let stored_mapping = store.meta_get(META_MAPPING).ok().flatten().unwrap_or_default();
    // missing when a reprocess asked for every photo again
    let stored_seq = store.meta_get(META_SEQ).ok().flatten().and_then(|s| s.parse::<i64>().ok());

    let mapping = Mapping::of(cfg);
    let mapping_json = serde_json::to_string(&mapping).unwrap_or_default();
    let mut moved_from: Vec<Mapping> =
        store.meta_get(META_MOVED_FROM).ok().flatten().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    if stored_mapping != mapping_json && stored_origin == origin {
        if let Ok(old) = serde_json::from_str::<Mapping>(&stored_mapping) {
            moved_from.retain(|m| *m != old);
            moved_from.insert(0, old);
        }
    }
    moved_from.retain(|m| *m != mapping);

    let mut active_catalog = cap.catalog_id.clone();
    let cursor = |catalog: &str| -> Result<(), String> {
        // the place first and the mapping last: a write cut short is seen as a change again
        store.meta_set_at(epoch, META_SEQ, "0")?;
        store.meta_set_at(epoch, META_MOVED_FROM, &serde_json::to_string(&moved_from).map_err(|e| e.to_string())?)?;
        store.meta_set_at(epoch, META_STARTED, &faces_store::now().to_string())?;
        store.meta_set_at(epoch, META_ORIGIN, &origin)?;
        store.meta_set_at(epoch, META_CATALOG, catalog)?;
        store.meta_set_at(epoch, META_RECOGNIZER, &accel_rec)?;
        store.meta_set_at(epoch, META_MODEL, local_model)?;
        store.meta_set_at(epoch, META_MAPPING, &mapping_json)
    };
    let same = stored_origin == origin
        && stored_catalog == active_catalog
        && stored_rec == accel_rec
        && stored_model == local_model
        && stored_mapping == mapping_json;
    let mut since = stored_seq.filter(|_| same).unwrap_or(0);
    if !same || stored_seq.is_none() {
        if let Err(e) = cursor(&active_catalog) {
            state.set_error();
            return SyncOutcome::Error(e);
        }
    }
    // the same photos where the mappings before this one put them
    let earlier: Vec<Config> = moved_from
        .iter()
        .map(|m| Config { server_path: m.0.clone(), local_path: m.1.clone(), ..cfg.clone() })
        .collect();
    let started = store.meta_get(META_STARTED).ok().flatten().and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let settle = || {
        if !earlier.is_empty() {
            let _ = store.meta_set_at(epoch, META_MOVED_FROM, "[]");
        }
    };

    if cap.high_water > 0 && since >= cap.high_water {
        settle();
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
            if let Err(e) = cursor(&active_catalog) {
                state.set_error();
                return SyncOutcome::Error(e);
            }
            has_more = true;
            break;
        }

        if page.items.is_empty() {
            has_more = !matches!(store.advance_accel_seq_at(epoch, since, since.max(page.high_water)), Ok(true));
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
            for old in &earlier {
                let from = match old_place(store, old, &item.path, local_str, &mapping, started) {
                    Ok(Some(from)) => from,
                    Ok(None) => continue,
                    Err(e) => {
                        state.set_error();
                        return SyncOutcome::Error(e);
                    }
                };
                // names and answers go along to where the photo is now
                if let Err(e) = store.move_photos(&[PhotoMove { from, to: local_str.to_string(), stamp: None }]) {
                    state.set_error();
                    return SyncOutcome::Error(e);
                }
            }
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

        let next = if page.has_more {
            max_seq
        } else {
            max_seq.max(page.high_water)
        };
        match store.advance_accel_seq_at(epoch, since, next) {
            Ok(true) => since = next,
            // a reprocess asked for every photo again meanwhile: the next pass starts from the beginning
            Ok(false) => {
                has_more = true;
                break;
            }
            Err(e) => {
                state.set_error();
                return SyncOutcome::Error(e);
            }
        }

        has_more = page.has_more;
        if !has_more {
            break;
        }
    }

    if !has_more {
        settle();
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

/// A server folder and the local folder it is mapped to, as the sync keeps them.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Mapping(String, String);

impl Mapping {
    fn of(cfg: &Config) -> Mapping {
        // without a trailing slash or a doubled one
        let local: PathBuf = Path::new(cfg.local_path.trim()).components().collect();
        Mapping(cfg.server_root(), local.to_string_lossy().into_owned())
    }
}

/// Where an earlier mapping put this photo, when the Accelerator's record is still there. An old place inside the folder
/// mapped now may hold another photo's new record, so there it must be from before `started`, when this sync began.
fn old_place(store: &FaceStore, old: &Config, server_path: &str, now_at: &str, mapping: &Mapping, started: i64) -> Result<Option<String>, String> {
    let Some(from) = old.mapped_file(server_path).ok().flatten().and_then(|p| p.to_str().map(str::to_owned)) else { return Ok(None) };
    if from == now_at {
        return Ok(None);
    }
    let Some(written) = store.accel_written_at(&from)? else { return Ok(None) };
    Ok((!Path::new(&from).starts_with(&mapping.1) || written < started).then_some(from))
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
    for chunk in bytes.as_chunks::<4>().0 {
        let v = f32::from_le_bytes(*chunk);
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

    const MODEL: &str = "yunet-2023mar+sface-2021dec";

    fn status(high_water: i64) -> (String, String) {
        let faces = serde_json::json!({ "state": "idle", "enabled": true, "recognizer": "sface", "indexed": 1, "high_water": high_water, "catalog_id": "cat-1" });
        ("/api/v1/index/status".into(), serde_json::json!({ "state": "idle", "faces": faces }).to_string())
    }
    /// One page of changes from `since`: (server path, seq, deleted), each photo with one face.
    fn changes(since: i64, items: &[(&str, i64, bool)]) -> (String, String) {
        changes_of(since, items, false)
    }
    /// `changes`, with `copies` saying that every photo is the same file.
    fn changes_of(since: i64, items: &[(&str, i64, bool)], copies: bool) -> (String, String) {
        let high = items.iter().map(|i| i.1).max().unwrap_or(since);
        let items: Vec<_> = items
            .iter()
            .map(|(path, seq, deleted)| {
                let face = serde_json::json!({ "x": 0.2, "y": 0.2, "w": 0.3, "h": 0.3, "score": 0.9, "lm": [0.3, 0.3, 0.4, 0.3, 0.35, 0.38, 0.31, 0.44, 0.39, 0.44],
                    "frontal": 0.9, "roll": 2.0, "aligned": true, "strength": 6.2, "emb_b64": emb_b64(128, 0.25) });
                serde_json::json!({ "path": path, "mtime": 1700000000, "size": if copies { 9 } else { path.len() }, "width": 1600, "height": 1200, "model": MODEL, "companion_of": null,
                    "seq": seq, "deleted": deleted, "faces": if *deleted { vec![] } else { vec![face] } })
            })
            .collect();
        (format!("/api/v1/faces/changes?since={since}"), serde_json::json!({ "catalog_id": "cat-1", "high_water": high, "has_more": false, "items": items }).to_string())
    }
    /// One pass with this mapping and local model, against the replies in order.
    fn pass(store: &FaceStore, state: &State, server: &str, local: &str, model: &str, routes: Vec<(String, String)>) -> SyncOutcome {
        let (url, handle) = spawn_mock(routes);
        // the mock's port changes with every pass; the server is the same one
        let cfg = Config { enabled: true, sync_thumbnails: false, url, server_path: server.into(), local_path: local.into() };
        if store.meta_get(META_ORIGIN).unwrap().is_some() {
            store.meta_set(META_ORIGIN, &cfg.origin().unwrap()).unwrap();
        }
        let mut api = cfg.client(Some("test-key")).unwrap();
        let r = sync_with_api(state, &cfg, &mut api, store, fm::Recognizer::Sface, model, &|| false);
        handle.join().unwrap();
        r
    }
    fn new_store() -> FaceStore {
        FaceStore::from_connection(rusqlite::Connection::open_in_memory().unwrap()).unwrap()
    }
    fn name_of(store: &FaceStore, path: &str) -> Option<i64> {
        let id = store.photo_faces(path).unwrap().first()?.face;
        store.face(id).unwrap().unwrap().person_id
    }

    #[test]
    fn a_reprocess_reads_every_accelerator_photo_again_and_ends() {
        let (store, state) = (new_store(), State::default());
        let all = [("/photos/a.jpg", 1, false), ("/photos/b.jpg", 2, false)];
        pass(&store, &state, "/photos", "/mnt/nas", MODEL, vec![status(2), changes(0, &all)]);
        assert_eq!(store.stale_total(MODEL).unwrap(), 0);
        assert_eq!(pass(&store, &state, "/photos", "/mnt/nas", MODEL, vec![status(2)]), SyncOutcome::UpToDate);
        let ann = store.create_person("Ann", &[store.photo_faces("/mnt/nas/a.jpg").unwrap()[0].face]).unwrap();
        // a photo of that folder the Accelerator does not list
        store.put_scan("/mnt/nas/only-here.jpg", "fp", MODEL, 100, 100, &[], None).unwrap();

        assert_eq!(store.mark_all_stale().unwrap(), 3);
        state.reset_schedule();
        assert_eq!(state.settled_root(), None, "what is stale there is on its way");
        let r = pass(&store, &state, "/photos", "/mnt/nas", MODEL, vec![status(2), changes(0, &all)]);
        assert_eq!(r, SyncOutcome::Synced { applied: 2, faces_synced: 2, has_more: false });
        assert_eq!(name_of(&store, "/mnt/nas/a.jpg"), Some(ann));
        // the one left is nobody's to scan, so nothing is pending
        assert_eq!(store.stale_total(MODEL).unwrap(), 1);
        assert_eq!(store.stale_total_outside(MODEL, &state.settled_root().unwrap()).unwrap(), 0);
        assert_eq!(store.stale_total_outside(MODEL, Path::new("/mnt/na")).unwrap(), 1, "a folder name is not a prefix match");
    }

    #[test]
    fn a_reprocess_asked_for_during_a_pass_is_not_lost() {
        let store = new_store();
        store.meta_set(META_SEQ, "0").unwrap();
        // the pass read its page from 0, then the reprocess came, also before the first page was done
        store.mark_all_stale().unwrap();
        assert!(!store.advance_accel_seq_at(store.epoch(), 0, 500).unwrap());
        assert_eq!(store.meta_get(META_SEQ).unwrap(), None, "the next pass starts from the beginning");
    }

    #[test]
    fn another_local_model_version_reads_every_photo_again() {
        let (store, state) = (new_store(), State::default());
        let all = [("/photos/a.jpg", 1, false)];
        pass(&store, &state, "/photos", "/mnt/nas", MODEL, vec![status(1), changes(0, &all)]);
        pass(&store, &state, "/photos", "/mnt/nas", "other", vec![status(1), changes(0, &all)]);
        assert_eq!(store.stale_total("other").unwrap(), 0);
    }

    #[test]
    fn a_changed_mapping_is_synced_again_and_takes_the_names_along() {
        let (store, state) = (new_store(), State::default());
        let all = [("/photos/2024/a.jpg", 1, false), ("/photos/2024/b.jpg", 2, false)];
        pass(&store, &state, "/photos", "/mnt/old", MODEL, vec![status(2), changes(0, &all)]);
        let ann = store.create_person("Ann", &[store.photo_faces("/mnt/old/2024/a.jpg").unwrap()[0].face]).unwrap();
        // the share is mounted elsewhere now; b was deleted on the server meanwhile
        let now = [("/photos/2024/a.jpg", 1, false), ("/photos/2024/b.jpg", 3, true)];
        pass(&store, &state, "/photos", "/mnt/new/", MODEL, vec![status(3), changes(0, &now)]);
        assert_eq!(name_of(&store, "/mnt/new/2024/a.jpg"), Some(ann));
        for gone in ["/mnt/old/2024/a.jpg", "/mnt/old/2024/b.jpg", "/mnt/new/2024/b.jpg"] {
            assert!(!store.knows(gone).unwrap(), "{gone}");
        }
        assert_eq!(state.active_root(), Some(PathBuf::from("/mnt/new/")));
        // read once: the next pass has nothing to do, and a slash at the end is no change
        assert_eq!(pass(&store, &state, "/photos", "/mnt/new", MODEL, vec![status(3)]), SyncOutcome::UpToDate);
    }

    #[test]
    fn a_mapping_to_a_folder_deeper_on_the_server_does_not_mix_photos_up() {
        // with /photos/a mapped instead of /photos, /m/a/x.jpg is where another photo was; also when both are the same file
        let all = [("/photos/a/a/x.jpg", 1, false), ("/photos/a/x.jpg", 2, false), ("/photos/other.jpg", 3, false)];
        for copies in [false, true] {
            let (store, state) = (new_store(), State::default());
            pass(&store, &state, "/photos", "/m", MODEL, vec![status(3), changes_of(0, &all, copies)]);
            let ann = store.create_person("Ann", &[store.photo_faces("/m/a/x.jpg").unwrap()[0].face]).unwrap();
            store.age_scans(10);
            pass(&store, &state, "/photos/a", "/m", MODEL, vec![status(3), changes_of(0, &all, copies)]);
            assert!(store.knows("/m/x.jpg").unwrap() && store.knows("/m/other.jpg").unwrap());
            assert!(store.knows("/m/a/x.jpg").unwrap(), "the first photo's record stays at its new place");
            assert!(!store.knows("/m/a/a/x.jpg").unwrap());
            if !copies {
                assert_eq!((name_of(&store, "/m/x.jpg"), name_of(&store, "/m/a/x.jpg")), (Some(ann), None), "the name went with its photo");
            }
        }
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
