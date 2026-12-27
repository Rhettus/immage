// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The Faces model pack (YuNet 2023mar detector and SFace 2021dec recognizer, from the OpenCV
//! model zoo) and the optional eye-state model, plus the call that runs one of their graphs in
//! the engine (engine/faces.c). The pack is installed by the generic pipeline in packs.rs.
//!
//! Eye state (OCEC, `ocec_s.onnx`) is deliberately not a registry pack: its weights carry no
//! licence statement of their own (the repository is MIT). It is used only when that exact file (by
//! SHA-256) is in the eyes folder, either put there by the user or fetched by the card's Download
//! button from the original repository (`EYES_URL`); nothing downloads it unasked and no release list names it.
use crate::analysis_settings::AnalysisId;
use crate::engine::Tagged;
use crate::packs::{PackFile, PackHooks, PackId, PackSpec, PackStore};
use serde_json::json;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};

/// opencv_zoo at this commit; the files are Git LFS objects, served by the media host.
pub const REVISION: &str = "47534e27c9851bb1128ccc0102f1145e27f23f98";
/// Recorded with every stored face: a new model makes stored faces stale.
pub const MODEL_VERSION: &str = "yunet-2023mar+sface-2021dec";
/// Which network makes the embeddings. SFace is the default and the only one that ships; ArcFace
/// (InsightFace w600k_r50, non-commercial weights) is for local testing, used only when `faces.recognizer`
/// is "arcface" AND the user put the exact file in `<data>/models/faces-arcface/models/`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Recognizer {
    Sface,
    Arcface,
}
pub const ARCFACE_FILE: &str = "w600k_r50.onnx";
/// SHA-256 of the InsightFace buffalo_l w600k_r50.onnx (174383860 bytes), as the old app's installed manifest recorded it.
pub const ARCFACE_SHA256: &str = "4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43";
pub const ARCFACE_DIMS: usize = 512;
const ARCFACE_ID: &str = "immage-arcface";

/// The stored model version of faces made by this recognizer: a change makes stored faces stale.
pub fn model_version(r: Recognizer) -> &'static str {
    match r {
        Recognizer::Sface => MODEL_VERSION,
        Recognizer::Arcface => "yunet-2023mar+arcface-w600k_r50",
    }
}
/// The long edge the photo is decoded at for detection (`faces.detect_size`): 1024 (default) or, finer and about four times
/// slower per photo, 1600 or 2048, which also looks at the picture in 640 px tiles to find small faces (the detector takes
/// 640 px, so a face under about 50 px in a 1024 picture is lost). On 40 of the owner's family photos: 54 faces at 1024,
/// 55 at 1600 whole, 72 at 1600 tiled, 76 at 2048 tiled.
pub const DETECT_SIZES: [u32; 3] = [1024, 1600, 2048];
/// The command line can run one scan at another size or with another network without changing the settings (0: none).
pub static DETECT_OVERRIDE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
pub static RECOGNIZER_OVERRIDE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
pub fn wanted_detect_size(runtime: &Path) -> u32 {
    let o = DETECT_OVERRIDE.load(Ordering::Acquire);
    if DETECT_SIZES.contains(&o) {
        return o;
    }
    crate::settings::read_key(runtime, "faces.detect_size").and_then(|s| s.parse::<u32>().ok()).filter(|n| DETECT_SIZES.contains(n)).unwrap_or(1024)
}
/// The model version new scans store: a change of recognizer or of detection size makes stored faces stale.
pub fn version_for(runtime: &Path, r: Recognizer) -> String {
    match wanted_detect_size(runtime) {
        1024 => model_version(r).to_string(),
        n => format!("{}+d{n}", model_version(r)),
    }
}
/// The hidden setting `faces.recognizer`: "sface" (default) or "arcface".
pub fn wanted_recognizer(runtime: &Path) -> Recognizer {
    match RECOGNIZER_OVERRIDE.load(Ordering::Acquire) {
        1 => return Recognizer::Sface,
        2 => return Recognizer::Arcface,
        _ => {}
    }
    match crate::settings::read_key(runtime, "faces.recognizer").as_deref() {
        Some("arcface") => Recognizer::Arcface,
        _ => Recognizer::Sface,
    }
}
/// The thresholds that go with a recognizer. SFace's are the old app's (suggest 0.45, edge 0.48) plus the
/// attach and merge values derived from the owner's data; ArcFace's cosines sit lower (other people
/// 95th percentile 0.13 in a 60 photo sample, the same person's median 0.72), so its values are lower.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Thresholds {
    pub suggest: f32,
    pub cluster: f32,
    pub attach: f32,
    pub merge: f32,
}
pub fn thresholds(r: Recognizer) -> Thresholds {
    match r {
        Recognizer::Sface => Thresholds { suggest: 0.45, cluster: 0.48, attach: 0.42, merge: 0.60 },
        Recognizer::Arcface => Thresholds { suggest: 0.40, cluster: 0.35, attach: 0.30, merge: 0.55 },
    }
}

/// How readily faces are called the same person (`faces.strictness`): loose joins more (and mistakes more), strict
/// keeps more groups apart. The steps are 0.04 on each threshold: on the owner's SFace data the other people's
/// nearest faces reach 0.47 at most (95th percentile) while one person's faces have a 5th percentile of 0.63 to each
/// other, so a shift of 0.04 either way stays inside that gap.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Strictness {
    Loose,
    Balanced,
    Strict,
}
impl Strictness {
    pub fn name(self) -> &'static str {
        match self {
            Strictness::Loose => "loose",
            Strictness::Balanced => "balanced",
            Strictness::Strict => "strict",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "loose" => Some(Strictness::Loose),
            "balanced" => Some(Strictness::Balanced),
            "strict" => Some(Strictness::Strict),
            _ => None,
        }
    }
}
pub fn wanted_strictness(runtime: &Path) -> Strictness {
    crate::settings::read_key(runtime, "faces.strictness").and_then(|s| Strictness::parse(&s)).unwrap_or(Strictness::Balanced)
}
pub fn thresholds_for(r: Recognizer, s: Strictness) -> Thresholds {
    let t = thresholds(r);
    let d = match s {
        Strictness::Loose => -0.04,
        Strictness::Balanced => 0.0,
        Strictness::Strict => 0.04,
    };
    Thresholds { suggest: t.suggest + d, cluster: t.cluster + d, attach: t.attach + d, merge: t.merge + d }
}

pub const DETECTOR_FILE: &str = "face_detection_yunet/face_detection_yunet_2023mar.onnx";
pub const RECOGNIZER_FILE: &str = "face_recognition_sface/face_recognition_sface_2021dec.onnx";
const ASSETS: &[PackFile] = &[
    PackFile {
        path: "models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        size: 232589,
        digest: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        git_blob: false,
    },
    PackFile {
        path: "models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
        size: 38696353,
        digest: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
        git_blob: false,
    },
];
const BASE: &str = "https://media.githubusercontent.com/media/opencv/opencv_zoo/47534e27c9851bb1128ccc0102f1145e27f23f98";

const LICENSES: &str = "YuNet (face_detection_yunet_2023mar.onnx): MIT License, Copyright (c) 2020 Shiqi Yu, from the OpenCV model zoo\nhttps://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet\n\nSFace (face_recognition_sface_2021dec.onnx): Apache License, Version 2.0, from the OpenCV model zoo\nhttps://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface\nYou may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0. The software is distributed on an \"AS IS\" BASIS, without warranties or conditions of any kind.\n\nThe models run on this computer only. Face embeddings are biometric data: they are stored in faces.sqlite in the app's data folder and nowhere else.\n";

pub static SPEC: PackSpec = PackSpec {
    id: PackId::Faces,
    name: "Faces (YuNet + SFace)",
    license: "MIT, Apache-2.0",
    license_url: "https://github.com/opencv/opencv_zoo",
    license_text: LICENSES,
    source_host: "media.githubusercontent.com",
    base_url: BASE,
    fallback_base_url: None,
    revision: REVISION,
    files: ASSETS,
    analyses: &[AnalysisId::Faces],
    hooks: PackHooks { prepare: write_engine_manifest, validate: validate_package },
};

/// One config.json per model folder: darktable's AI layer finds a model by the id in it.
pub fn write_manifests(root: &Path, models: &[(&str, &str)]) -> Result<(), String> {
    for (folder, id) in models {
        let dir = root.join("engine").join(folder);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        std::fs::write(
            dir.join("config.json"),
            format!(r#"{{"id":"{id}","name":"Immage {id}","backend":"onnx","num_inputs":1}}"#),
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}
fn write_engine_manifest(root: &Path) -> Result<(), String> {
    write_manifests(root, &[("detector", DETECTOR_ID), ("recognizer", RECOGNIZER_ID)])
}
fn validate_package(root: &Path) -> Result<(), String> {
    for a in ASSETS {
        if !root.join(a.path).is_file() {
            return Err(format!("{} is missing", a.path));
        }
    }
    Ok(())
}
const DETECTOR_ID: &str = "immage-yunet";
const RECOGNIZER_ID: &str = "immage-sface";

/// The eye-state model: SHA-256 of the file the app accepts.
pub const EYES_SHA256: &str = "9a346a08b256ad70725044cd2aa582858e108c6f45d42a9c3415afc604ba9b64";
pub const EYES_FILE: &str = "ocec_s.onnx";
/// The original author's release asset (PINTO0309/OCEC, tag `onnx`). The download is checked against `EYES_SHA256`.
pub const EYES_URL: &str = "https://github.com/PINTO0309/OCEC/releases/download/onnx/ocec_s.onnx";
/// The most a download may be: the file is about 0.5 MB.
const EYES_LIMIT: u64 = 8 * 1024 * 1024;
const EYES_ID: &str = "immage-ocec";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Model {
    Detector,
    Recognizer,
    Eyes,
    Arcface,
}
impl Model {
    fn id_file(self) -> (&'static str, &'static str) {
        match self {
            Model::Detector => (DETECTOR_ID, DETECTOR_FILE),
            Model::Recognizer => (RECOGNIZER_ID, RECOGNIZER_FILE),
            Model::Eyes => (EYES_ID, EYES_FILE),
            Model::Arcface => (ARCFACE_ID, ARCFACE_FILE),
        }
    }
}

type Stamp = Vec<(u64, std::time::SystemTime)>;
#[derive(Clone, Copy, PartialEq, Eq)]
enum ModelOperation {
    Inspect,
    Replace,
}

#[derive(Default)]
struct ModelAccess {
    operation: Mutex<Option<ModelOperation>>,
    finished: Condvar,
}

struct ModelReservation<'a>(&'a ModelAccess);

impl ModelAccess {
    fn reserve(&self, requested: ModelOperation) -> Option<ModelReservation<'_>> {
        let mut operation = self.operation.lock().unwrap();
        if requested == ModelOperation::Inspect {
            // Only blocking workers inspect files. A second reader waits for the
            // cached verification but never waits for a download to finish.
            operation = self.finished.wait_while(operation, |current| {
                *current == Some(ModelOperation::Inspect)
            }).unwrap();
        }
        if operation.is_some() {
            return None;
        }
        *operation = Some(requested);
        Some(ModelReservation(self))
    }
}

impl Drop for ModelReservation<'_> {
    fn drop(&mut self) {
        *self.0.operation.lock().unwrap() = None;
        self.0.finished.notify_all();
    }
}

pub struct Models {
    store: Arc<PackStore>,
    enabled: Arc<AtomicBool>,
    /// People's own Stop: no photo is scanned until Resume or a restart. Other background analysis carries on.
    paused: AtomicBool,
    eyes_root: PathBuf,
    arcface_root: PathBuf,
    face_access: ModelAccess,
    prepared: Mutex<Option<Stamp>>,
    eyes_ok: Mutex<Option<(u64, std::time::SystemTime, bool)>>,
    eye_access: ModelAccess,
    arcface_ok: Mutex<Option<(u64, std::time::SystemTime, bool)>>,
    /// The hash the ArcFace file must have (a test can name another, so it need not hold the real 174 MB model).
    arcface_digest: &'static str,
}

fn stamps(root: &Path) -> Result<Stamp, String> {
    ASSETS
        .iter()
        .map(|a| {
            let m = std::fs::symlink_metadata(root.join(a.path)).map_err(|_| "The Faces model is not installed".to_string())?;
            if !m.is_file() || m.len() != a.size {
                return Err("The Faces model changed; verify the download".into());
            }
            Ok((m.len(), m.modified().map_err(|e| e.to_string())?))
        })
        .collect()
}

impl Models {
    pub fn new(root: PathBuf, eyes_root: PathBuf) -> Self {
        let arcface_root = eyes_root.with_file_name("faces-arcface");
        Self {
            store: Arc::new(PackStore::new(&SPEC, root)),
            enabled: Arc::new(AtomicBool::new(false)),
            paused: AtomicBool::new(false),
            eyes_root,
            arcface_root,
            face_access: ModelAccess::default(),
            prepared: Mutex::new(None),
            eyes_ok: Mutex::new(None),
            eye_access: ModelAccess::default(),
            arcface_ok: Mutex::new(None),
            arcface_digest: ARCFACE_SHA256,
        }
    }
    pub fn store(&self) -> Arc<PackStore> {
        Arc::clone(&self.store)
    }
    pub fn enabled_flag(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.enabled)
    }
    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }
    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::Acquire)
    }
    /// People is on and not stopped, from memory: what a scan already allowed (`may_scan`) asks before each file.
    pub fn scanning(&self) -> bool {
        self.enabled() && !self.paused()
    }
    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::Release);
    }
    pub fn installed(&self) -> bool {
        self.store.installed()
    }
    /// The package folder, once its files are whole (hashed again only when they changed). Never downloads.
    pub fn package(&self) -> Result<PathBuf, String> {
        let _inspection = self.face_access.reserve(ModelOperation::Inspect).ok_or("The Faces model is busy")?;
        self.store.with_preparation(|| {
            let root = self.store.final_dir();
            let now = stamps(&root)?;
            let verified = self.prepared.lock().unwrap().as_ref() == Some(&now);
            if !verified {
                *self.prepared.lock().unwrap() = None;
                self.store.set_verified(false);
                crate::packs::verify_package(&root, ASSETS).map_err(|e| e.to_string())?;
                write_engine_manifest(&root)?;
                if stamps(&root)? != now {
                    return Err("The Faces model changed; verify the download".into());
                }
                self.store.record_verified();
                *self.prepared.lock().unwrap() = Some(now);
            }
            Ok(root)
        })
    }
    /// The eyes folder, when it holds the exact OCEC file. This check never downloads.
    pub fn eyes(&self) -> Option<PathBuf> {
        let _inspection = self.eye_access.reserve(ModelOperation::Inspect)?;
        let file = self.eyes_root.join("models").join(EYES_FILE);
        let stamp = || {
            let m = std::fs::symlink_metadata(&file).ok().filter(|m| m.is_file())?;
            Some((m.len(), m.modified().ok()?))
        };
        let now = stamp()?;
        let cached = *self.eyes_ok.lock().unwrap();
        if let Some((len, modified, good)) = cached {
            if (len, modified) == now {
                return good.then(|| self.eyes_root.clone());
            }
        }
        let good = sha256_file(&file).ok().as_deref() == Some(EYES_SHA256);
        if good && write_manifests(&self.eyes_root, &[("eyes", EYES_ID)]).is_err() {
            return None;
        }
        if stamp()? != now {
            return None;
        }
        *self.eyes_ok.lock().unwrap() = Some((now.0, now.1, good));
        good.then(|| self.eyes_root.clone())
    }
    /// Fetches the eye model from its original repository into the eyes folder. The file is kept only if its
    /// SHA-256 is the pinned one. Called after the user's confirmation, never by itself.
    pub fn eyes_download(&self) -> Result<(), String> {
        let _download = self.eye_access.reserve(ModelOperation::Replace).ok_or("The eye model is busy")?;
        *self.eyes_ok.lock().unwrap() = None;
        self.eyes_fetch()
    }
    fn eyes_fetch(&self) -> Result<(), String> {
        let dir = self.eyes_root.join("models");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let part = dir.join(format!("{EYES_FILE}.part"));
        let done = (|| {
            crate::ai_cmds::fetch(EYES_URL, &part, Some(EYES_LIMIT))?;
            if crate::ai_cmds::sha256_file(&part)? != EYES_SHA256 {
                return Err("The downloaded file is not the expected eye model (its SHA-256 differs from the pinned one), so it was discarded".to_string());
            }
            std::fs::rename(&part, dir.join(EYES_FILE)).map_err(|e| e.to_string())
        })();
        if done.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        done
    }
    /// Deletes the eye model file (the engine manifest with it).
    pub fn eyes_remove(&self) -> Result<(), String> {
        let _removal = self.eye_access.reserve(ModelOperation::Replace).ok_or("The eye model is busy")?;
        *self.eyes_ok.lock().unwrap() = None;
        match std::fs::remove_dir_all(&self.eyes_root) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    }
    /// Bytes the eye model takes on disk, 0 when absent.
    pub fn eyes_bytes(&self) -> u64 {
        std::fs::metadata(self.eyes_root.join("models").join(EYES_FILE)).map(|m| m.len()).unwrap_or(0)
    }
    /// The ArcFace folder, when it holds the exact w600k_r50 file (never downloaded, never in a pack).
    pub fn arcface(&self) -> Option<PathBuf> {
        let file = self.arcface_root.join("models").join(ARCFACE_FILE);
        let m = std::fs::metadata(&file).ok().filter(|m| m.is_file())?;
        let stamp = (m.len(), m.modified().ok()?);
        let mut ok = self.arcface_ok.lock().unwrap();
        if ok.as_ref().is_none_or(|o| (o.0, o.1) != stamp) {
            let good = sha256_file(&file).ok().as_deref() == Some(self.arcface_digest);
            if good && write_manifests(&self.arcface_root, &[("arcface", ARCFACE_ID)]).is_err() {
                return None;
            }
            *ok = Some((stamp.0, stamp.1, good));
        }
        ok.as_ref().is_some_and(|o| o.2).then(|| self.arcface_root.clone())
    }
    /// Chooses the embedding network (`faces.recognizer`). ArcFace is refused with a clear reason unless its file is there
    /// with the pinned hash. Photos scanned by the other network are stale from then on (the stored model version names
    /// the network), so the service re-embeds them and keeps who each face was named as (put_scan matches by overlap).
    pub fn choose_recognizer(&self, runtime: &Path, settings: &crate::settings::Settings, kind: &str) -> Result<Recognizer, String> {
        let r = match kind {
            "sface" => Recognizer::Sface,
            "arcface" => Recognizer::Arcface,
            _ => return Err("The recognizer is sface or arcface".into()),
        };
        if r == Recognizer::Arcface && self.arcface().is_none() {
            let file = self.arcface_root.join("models").join(ARCFACE_FILE);
            return Err(if file.is_file() {
                format!("{} is not the expected ArcFace model (its SHA-256 differs from the pinned one)", file.display())
            } else {
                format!("ArcFace is not installed: put {ARCFACE_FILE} in {}", self.arcface_root.join("models").display())
            });
        }
        settings.set("faces.recognizer", kind)?;
        debug_assert_eq!(self.recognizer(runtime), r);
        Ok(r)
    }
    /// The recognizer to use now: the setting, but ArcFace only while its file is there.
    pub fn recognizer(&self, runtime: &Path) -> Recognizer {
        if wanted_recognizer(runtime) == Recognizer::Arcface && self.arcface().is_some() {
            Recognizer::Arcface
        } else {
            Recognizer::Sface
        }
    }
}

fn sha256_file(path: &Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)?;
    Ok(format!("{:x}", hasher.finalize()))
}

/// One output tensor of a graph.
#[derive(Debug, Clone)]
pub struct Tensor {
    pub name: String,
    pub data: Vec<f32>,
}

/// Splits an output file by the shapes the engine reported.
pub fn split_outputs(bytes: &[u8], shapes: &[(String, Vec<usize>)]) -> Result<Vec<Tensor>, String> {
    let mut at = 0usize;
    let mut out = Vec::new();
    for (name, shape) in shapes {
        let n: usize = shape.iter().product();
        let end = at + n * 4;
        if n == 0 || end > bytes.len() {
            return Err("The face model's output is shorter than its shapes".into());
        }
        let data: Vec<f32> = bytes[at..end].as_chunks::<4>().0.iter().map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        if data.iter().any(|v| !v.is_finite()) {
            return Err("The face model produced an invalid value".into());
        }
        out.push(Tensor { name: name.clone(), data });
        at = end;
    }
    if at != bytes.len() {
        return Err("The face model's output is longer than its shapes".into());
    }
    Ok(out)
}

fn private_file(dir: &Path, name: &str) -> Result<(PathBuf, std::fs::File), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    let mut options = std::fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(&path).map(|f| (path, f)).map_err(|e| e.to_string())
}

/// Runs one graph in the engine's face worker. `root` is the pack folder (or the eyes folder), and
/// `runtime` is where the short-lived tensor files go (0600, removed after the call).
pub fn run(engine: &Tagged, runtime: &Path, root: &Path, model: Model, shape: &[usize], input: &[f32]) -> Result<(Vec<Tensor>, f64), String> {
    if shape.iter().product::<usize>() != input.len() || input.iter().any(|v| !v.is_finite()) {
        return Err("Invalid face tensor".into());
    }
    let dir = runtime.join("faces-io");
    let id = uuid::Uuid::new_v4();
    let (in_path, mut file) = private_file(&dir, &format!("{id}.in"))?;
    let bytes: Vec<u8> = input.iter().flat_map(|v| v.to_le_bytes()).collect();
    let written = file.write_all(&bytes).and_then(|()| file.flush());
    drop(file);
    let out_path = dir.join(format!("{id}.out"));
    let (model_id, model_file) = model.id_file();
    let reply = written.map_err(|e| e.to_string()).and_then(|()| {
        engine.request(
            engine.tag(),
            json!({"cmd":"faces_infer","model_root":root,"model_id":model_id,"model_file":model_file,"input":in_path,"shape":shape,"output":out_path}),
        )
    });
    let _ = std::fs::remove_file(&in_path);
    let result = (|| {
        let reply = reply?;
        if reply["ok"].as_bool() != Some(true) {
            return Err(reply["error"].as_str().unwrap_or("face inference failed").to_string());
        }
        let shapes: Vec<(String, Vec<usize>)> = reply["outputs"]
            .as_array()
            .ok_or("the face model reported no outputs")?
            .iter()
            .map(|o| {
                let shape = o["shape"].as_array().map(|s| s.iter().filter_map(|d| d.as_u64().map(|d| d as usize)).collect()).unwrap_or_default();
                (o["name"].as_str().unwrap_or("").to_string(), shape)
            })
            .collect();
        let bytes = std::fs::read(&out_path).map_err(|e| e.to_string())?;
        Ok((split_outputs(&bytes, &shapes)?, reply["ms"].as_f64().unwrap_or(0.0)))
    })();
    let _ = std::fs::remove_file(&out_path);
    result
}

/// Asks the engine to free the face models (the service does it after a quiet spell).
pub fn unload(engine: &Tagged) {
    let _ = engine.request(engine.tag(), json!({"cmd":"faces_infer","unload":true}));
}

pub fn find<'a>(outputs: &'a [Tensor], name: &str) -> Option<&'a [f32]> {
    outputs.iter().find(|t| t.name == name).map(|t| t.data.as_slice())
}

/// The three feature maps' outputs of YuNet in the order `faces_detect::DetOutputs` wants.
pub fn detector_outputs(outputs: &[Tensor]) -> Result<crate::faces_detect::DetOutputs<'_>, String> {
    let get = |prefix: &str| -> Result<[&[f32]; 3], String> {
        let mut a = [&[][..]; 3];
        for (i, s) in [8, 16, 32].iter().enumerate() {
            a[i] = find(outputs, &format!("{prefix}_{s}")).ok_or_else(|| format!("YuNet output {prefix}_{s} is missing"))?;
        }
        Ok(a)
    };
    Ok(crate::faces_detect::DetOutputs { cls: get("cls")?, obj: get("obj")?, bbox: get("bbox")?, kps: get("kps")? })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_the_recognizer_needs_the_file_and_changes_the_stored_version() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = dir.path().join("rt");
        std::fs::create_dir_all(&runtime).unwrap();
        let settings = crate::settings::Settings::load(&runtime);
        let mut models = Models::new(crate::model_dirs::faces(&runtime), crate::model_dirs::faces_eyes(&runtime));
        assert!(models.choose_recognizer(&runtime, &settings, "other").is_err());
        let e = models.choose_recognizer(&runtime, &settings, "arcface").unwrap_err();
        assert!(e.contains("not installed") && e.contains(ARCFACE_FILE), "{e}");
        assert_eq!(models.recognizer(&runtime), Recognizer::Sface, "a refused switch changes nothing");
        // a file with another hash
        std::fs::create_dir_all(crate::model_dirs::root(&runtime).join("faces-arcface/models")).unwrap();
        std::fs::write(crate::model_dirs::root(&runtime).join("faces-arcface/models").join(ARCFACE_FILE), b"a stand-in model").unwrap();
        assert!(models.choose_recognizer(&runtime, &settings, "arcface").unwrap_err().contains("SHA-256"));
        // the right hash (the test names the stand-in's)
        let real = sha256_file(&crate::model_dirs::root(&runtime).join("faces-arcface/models").join(ARCFACE_FILE)).unwrap();
        models.arcface_digest = Box::leak(real.into_boxed_str());
        *models.arcface_ok.lock().unwrap() = None;
        let before = version_for(&runtime, models.recognizer(&runtime));
        assert_eq!(models.choose_recognizer(&runtime, &settings, "arcface"), Ok(Recognizer::Arcface));
        assert_eq!(models.recognizer(&runtime), Recognizer::Arcface);
        let after = version_for(&runtime, models.recognizer(&runtime));
        assert_ne!(before, after, "photos made by the other network are stale");
        assert!(crate::model_dirs::root(&runtime).join("faces-arcface/engine/arcface/config.json").is_file(), "the engine can find the model");
        assert_eq!(thresholds_for(Recognizer::Arcface, Strictness::Balanced), Thresholds { suggest: 0.40, cluster: 0.35, attach: 0.30, merge: 0.55 });
        assert_eq!(models.choose_recognizer(&runtime, &settings, "sface"), Ok(Recognizer::Sface));
        assert_eq!(version_for(&runtime, models.recognizer(&runtime)), before);
    }

    #[test]
    fn detection_size_is_part_of_the_stored_version() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(wanted_detect_size(dir.path()), 1024);
        assert_eq!(version_for(dir.path(), Recognizer::Sface), MODEL_VERSION, "the default keeps the version stored so far");
        crate::settings::Settings::load(dir.path()).set("faces.detect_size", "1600").unwrap();
        assert_eq!(wanted_detect_size(dir.path()), 1600);
        assert_eq!(version_for(dir.path(), Recognizer::Sface), format!("{MODEL_VERSION}+d1600"));
        assert_ne!(version_for(dir.path(), Recognizer::Arcface), version_for(dir.path(), Recognizer::Sface));
        crate::settings::Settings::load(dir.path()).set("faces.detect_size", "999").unwrap();
        assert_eq!(wanted_detect_size(dir.path()), 1024, "only the offered sizes");
    }

    #[test]
    fn strictness_shifts_every_threshold_by_a_step_for_both_recognizers() {
        for r in [Recognizer::Sface, Recognizer::Arcface] {
            let (b, l, s) = (thresholds_for(r, Strictness::Balanced), thresholds_for(r, Strictness::Loose), thresholds_for(r, Strictness::Strict));
            assert_eq!(b, thresholds(r));
            for (lo, mid, hi) in [(l.suggest, b.suggest, s.suggest), (l.cluster, b.cluster, s.cluster), (l.attach, b.attach, s.attach), (l.merge, b.merge, s.merge)] {
                assert!((mid - lo - 0.04).abs() < 1e-6 && (hi - mid - 0.04).abs() < 1e-6);
            }
        }
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(wanted_strictness(dir.path()), Strictness::Balanced);
        crate::settings::Settings::load(dir.path()).set("faces.strictness", "strict").unwrap();
        assert_eq!(wanted_strictness(dir.path()), Strictness::Strict);
        crate::settings::Settings::load(dir.path()).set("faces.strictness", "nonsense").unwrap();
        assert_eq!(wanted_strictness(dir.path()), Strictness::Balanced);
        assert_eq!(Strictness::parse("loose").map(Strictness::name), Some("loose"));
    }

    #[test]
    fn arcface_is_used_only_when_asked_for_and_its_exact_file_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = dir.path().join("rt");
        std::fs::create_dir_all(&runtime).unwrap();
        let models = Models::new(crate::model_dirs::faces(&runtime), crate::model_dirs::faces_eyes(&runtime));
        assert_eq!(models.recognizer(&runtime), Recognizer::Sface);
        crate::settings::Settings::load(&runtime).set("faces.recognizer", "arcface").unwrap();
        assert_eq!(wanted_recognizer(&runtime), Recognizer::Arcface);
        assert_eq!(models.recognizer(&runtime), Recognizer::Sface, "no file, no ArcFace");
        std::fs::create_dir_all(crate::model_dirs::root(&runtime).join("faces-arcface/models")).unwrap();
        std::fs::write(crate::model_dirs::root(&runtime).join("faces-arcface/models").join(ARCFACE_FILE), b"another file").unwrap();
        assert_eq!(models.recognizer(&runtime), Recognizer::Sface, "a file with another hash is refused");
        assert_ne!(model_version(Recognizer::Sface), model_version(Recognizer::Arcface));
        assert!(thresholds(Recognizer::Arcface).suggest < thresholds(Recognizer::Sface).suggest);
        assert!(!ASSETS.iter().any(|a| a.path.contains("w600k")), "ArcFace is in no pack");
    }


    #[test]
    fn the_pin_lists_two_files_with_known_sizes_and_both_licences() {
        assert_eq!(ASSETS.len(), 2);
        assert_eq!(SPEC.bytes(), 232589 + 38696353);
        assert!(ASSETS.iter().all(|a| a.digest.len() == 64 && !a.git_blob));
        assert!(BASE.ends_with(REVISION) && BASE.starts_with("https://") && !BASE.ends_with('/'));
        assert!(SPEC.license_text.contains("MIT") && SPEC.license_text.contains("Apache"));
        // every pinned path is `models/<file the engine loads>`
        assert!(ASSETS.iter().any(|a| a.path == format!("models/{DETECTOR_FILE}")));
        assert!(ASSETS.iter().any(|a| a.path == format!("models/{RECOGNIZER_FILE}")));
    }

    #[test]
    fn the_eye_model_is_in_no_release_list() {
        assert!(ASSETS.iter().all(|a| !a.path.contains("ocec")));
        assert!(!SPEC.license_text.contains("OCEC") && !SPEC.name.contains("OCEC"));
        assert_eq!(EYES_SHA256.len(), 64);
    }

    #[test]
    fn manifests_name_one_id_per_model_folder() {
        let dir = tempfile::tempdir().unwrap();
        write_engine_manifest(dir.path()).unwrap();
        let det = std::fs::read_to_string(dir.path().join("engine/detector/config.json")).unwrap();
        let rec = std::fs::read_to_string(dir.path().join("engine/recognizer/config.json")).unwrap();
        assert!(det.contains("\"id\":\"immage-yunet\"") && rec.contains("\"id\":\"immage-sface\""));
        assert!(serde_json::from_str::<serde_json::Value>(&det).is_ok());
    }

    #[test]
    fn outputs_are_split_by_shape_and_checked() {
        let mut bytes = Vec::new();
        for v in [1.0f32, 2.0, 3.0, 4.0, 5.0] {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        let shapes = vec![("a".to_string(), vec![1, 2]), ("b".to_string(), vec![1, 3])];
        let t = split_outputs(&bytes, &shapes).unwrap();
        assert_eq!((t[0].data.clone(), t[1].data.clone()), (vec![1.0, 2.0], vec![3.0, 4.0, 5.0]));
        assert!(split_outputs(&bytes[..16], &shapes).is_err(), "too short");
        assert!(split_outputs(&bytes, &shapes[..1]).is_err(), "longer than the shapes");
        let nan = f32::NAN.to_le_bytes();
        assert!(split_outputs(&nan, &[("a".into(), vec![1])]).is_err());
        assert!(find(&t, "b").is_some() && find(&t, "z").is_none());
    }

    #[test]
    fn a_missing_detector_output_is_named() {
        let tensors = vec![Tensor { name: "cls_8".into(), data: vec![0.0] }];
        assert!(detector_outputs(&tensors).err().unwrap().contains("cls_16"));
        assert!(detector_outputs(&tensors).is_err());
    }

    #[test]
    fn the_eye_file_is_used_only_when_its_hash_matches() {
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path().join("faces"), dir.path().join("eyes"));
        assert!(models.eyes().is_none());
        std::fs::create_dir_all(dir.path().join("eyes/models")).unwrap();
        std::fs::write(dir.path().join("eyes/models").join(EYES_FILE), b"not the model").unwrap();
        assert!(models.eyes().is_none(), "a file with another hash is refused");
    }

    #[test]
    fn an_eye_model_mutation_excludes_other_mutations_and_inspections() {
        let dir = tempfile::tempdir().unwrap();
        let models = Models::new(dir.path().join("faces"), dir.path().join("eyes"));
        let download = models.eye_access.reserve(ModelOperation::Replace).unwrap();
        assert!(models.eyes_download().is_err());
        assert!(models.eyes_remove().is_err());
        assert!(models.eyes().is_none());
        assert!(!dir.path().join("eyes").exists());
        drop(download);
        assert!(models.eyes_remove().is_ok());
    }
}
