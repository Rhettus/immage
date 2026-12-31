// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

use serde_json::{json, Number, Value};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use crate::typed_edit::{AccelProvider, AiAccelReply, DepthMap};
use crate::typed_export::GeneratedReply;
use tauri::{ipc::Response, AppHandle, Emitter, Manager, State};
use crate::AppState;
use crate::plugins;
use crate::bindings;
use crate::frame_output;

// a request the engine's main loop answers once it has what it needs of
// the open photo, and a thread of the engine's then answers with the tag:
// AI Denoise and the AI selections, whose models take seconds to a
// minute, while the engine is free for editing
async fn on_engine_thread(state: &AppState, req: Value) -> Result<Value, String> {
    on_engine_thread_with(state, req, None).await
}

// what a job's progress lines are handed to
pub(crate) type ProgressFn = Box<dyn Fn(&Value) + Send + Sync + 'static>;

// on_engine_thread with the job's progress lines handed to `progress`
async fn on_engine_thread_with(state: &AppState, req: Value, progress: Option<ProgressFn>)
    -> Result<Value, String> {
    on_engine_thread_tagged(state, state.tagged.tag(), req, progress).await
}

// the same under a tag the caller took, to cancel the job by
async fn on_engine_thread_tagged(state: &AppState, tag: u64, mut req: Value, progress: Option<ProgressFn>)
    -> Result<Value, String> {
    let tagged = state.tagged.clone();
    req["tag"] = json!(tag);
    let answer = tagged.expect(tag)?;
    let watched = progress.is_some();
    if let Some(f) = progress { tagged.watch(tag, f); }
    if let Err(e) = state.request("on_engine_thread", req) {
        tagged.forget(tag);
        if watched { tagged.unwatch(tag); }
        return Err(e);
    }
    let reply = tauri::async_runtime::spawn_blocking(move || answer.wait()).await.map_err(|e| e.to_string())?;
    if watched { state.tagged.unwatch(tag); }
    reply
}

// select an object with the AI model: clicks [[x, y, include]] and/or a
// box [x0, y0, x1, y1] in shown-image units; replies with its outline.
// `inset` false traces it on its edge, for a selection the mask takes away
// (main.c, _trace_json). with `backdrop`, replies { paths, backdrop }: the
// hue range of a plain background to take out, or null (main.c, _backdrop)
// with `pixels`, the mask is stored in the photo's sidecar as a darktable pixel
// form and the reply also carries `pixels` (the sidecar reference; the paths
// are then only a coarse outline for the overlay). the reply is free-form
// because its shape follows `backdrop` and `pixels`
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_object(state: State<'_, AppState>, points: Vec<Vec<Number>>, r#box: Option<Vec<Number>>, inset: Option<bool>,
                   backdrop: Option<bool>, pixels: Option<bool>) -> Result<Value, String> {
    let mut req = json!({ "cmd": "ai_object", "points": points });
    if let Some(b) = r#box {
        req["box"] = json!(b);
    }
    if let Some(i) = inset {
        req["inset"] = json!(i);
    }
    ai_outline(&state, req, backdrop, pixels).await
}

// an object and the model's other candidates for the same clicks, for Mood's
// Smaller and Bigger: { paths, pixels?, candidates: [{ paths, iou, area }],
// chosen }, the candidates from the smallest to the largest and `chosen` the
// best one's place among them (ai.c, _ai_candidates). `pixels` stores the best
// one as ai_object does
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_object_candidates(state: State<'_, AppState>, points: Vec<Vec<Number>>, r#box: Option<Vec<Number>>,
                                         pixels: Option<bool>) -> Result<Value, String> {
    let mut req = json!({ "cmd": "ai_object", "points": points, "candidates": true });
    if let Some(b) = r#box {
        req["box"] = json!(b);
    }
    if pixels.unwrap_or(false) {
        req["pixels"] = json!(true);
    }
    let reply = on_engine_thread(&state, req).await?;
    Ok(json!({ "paths": reply["paths"], "pixels": reply["pixels"], "candidates": reply["candidates"],
               "chosen": reply["chosen"] }))
}

// an AI selection's reply as its command gives it: the paths, or with
// `backdrop`, the paths and the backdrop (its hue range and edge outline),
// and with `pixels` and a stored mask, `pixels` too. the engine stores
// pixels only for a selection without a backdrop of its own
async fn ai_outline(state: &AppState, mut req: Value, backdrop: Option<bool>, pixels: Option<bool>) -> Result<Value, String> {
    let backdrop = backdrop.unwrap_or(false);
    if backdrop {
        req["backdrop"] = json!(true);
    }
    if pixels.unwrap_or(false) {
        req["pixels"] = json!(true);
    }
    let reply = on_engine_thread(state, req).await?;
    Ok(if backdrop || reply.get("pixels").is_some() {
        json!({ "paths": reply["paths"], "backdrop": reply["backdrop"], "pixels": reply["pixels"] })
    } else {
        reply["paths"].clone()
    })
}

// darktable's AI models come from its model repository, in the release made
// for this darktable version, as darktable's own download does
// (src/common/ai_models.c). they are downloaded here and the engine unpacks
// them with darktable's libarchive, so no curl or unzip of the system's is
// needed: a fresh Linux install can lack either (Arch has no unzip).
// the pinned checksums and the repository are below, at MODEL_RELEASES

pub(crate) fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

// on Windows a console program gets a console window of its own unless
// told not to (CREATE_NO_WINDOW)
pub(crate) fn no_console(_cmd: &mut std::process::Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        _cmd.creation_flags(0x0800_0000);
    }
}

// the error, and whether trying again may help: a dropped connection or a
// server's 5xx or 429 may, a 404 will not
fn fetch_once(http: &reqwest::blocking::Client, url: &str, dest: &Path, limit: Option<u64>)
              -> Result<(), (String, bool)> {
    let r = http.get(url).send().map_err(|e| (e.to_string(), true))?;
    let status = r.status();
    if !status.is_success() {
        return Err((status.to_string(), status.is_server_error() || status.as_u16() == 429));
    }
    let larger = || (format!("{url} was larger than expected"), false);
    if let (Some(limit), Some(len)) = (limit, r.content_length()) {
        if len > limit {
            return Err(larger());
        }
    }
    let mut file = std::fs::File::create(dest).map_err(|e| (format!("{}: {e}", dest.display()), false))?;
    // one byte past the limit is enough to know the body is too big
    let mut body = std::io::Read::take(r, limit.map_or(u64::MAX, |l| l.saturating_add(1)));
    let copied = std::io::copy(&mut body, &mut file).map_err(|e| (e.to_string(), true))?;
    if limit.is_some_and(|l| copied > l) {
        return Err(larger());
    }
    Ok(())
}

// tried three times. the timeout bounds each read
// of the body (reqwest's blocking Response::read), not the whole download,
// so only a stalled one gives up. a body past `limit` bytes is cut off
// and not tried again
pub(crate) fn fetch(url: &str, dest: &Path, limit: Option<u64>) -> Result<(), String> {
    let http = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(60))
        // models come over https only, redirects included; the tests' local mock server speaks plain http
        .https_only(!cfg!(test))
        .build()
        .map_err(|e| e.to_string())?;
    let mut last = String::new();
    for attempt in 0..3u64 {
        if attempt > 0 {
            std::thread::sleep(Duration::from_secs(attempt));
        }
        match fetch_once(&http, url, dest, limit) {
            Ok(()) => return Ok(()),
            Err((e, again)) => {
                last = e;
                if !again {
                    break;
                }
            }
        }
    }
    let _ = std::fs::remove_file(dest);
    Err(format!("could not download {url}: {last}"))
}

fn read_json(path: &Path) -> Result<Value, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))
}

// the model release for darktable `short` ("5.7.0") in releases-index's
// compatible_releases; for a version that is not one (no release tags in
// the checkout), the newest listed
fn model_release(compatible: &Value, short: &str) -> Result<String, String> {
    let numeric = |v: &str| v.split('.').map(|p| p.parse::<u32>().ok()).collect::<Option<Vec<_>>>();
    if let Some(t) = compatible[short].as_str() {
        return Ok(t.to_string());
    }
    if numeric(short).is_some() {
        return Err(format!("no AI model release for darktable {short}"));
    }
    compatible.as_object().into_iter().flatten()
        .filter_map(|(v, t)| Some((numeric(v)?, t.as_str()?)))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, t)| t.to_string())
        .ok_or_else(|| "no AI model release listed".to_string())
}

// the model archives this Immage trusts, per darktable version: the model
// repository's release tag and each archive's sha256 and size, copied from
// that release's versions.json when the darktable pin moved. a pinned
// version reads neither releases-index.json nor versions.json, so an
// archive changed upstream under the same tag is refused rather than
// installed. scripts/pin_models.py writes the block; moving the pin runs
// it (app/docs/dev/darktable-pin.md)
struct ModelPin {
    id: &'static str,
    sha256: &'static str,
    size: u64,
}

struct ModelRelease {
    darktable: &'static str,
    tag: &'static str,
    models: &'static [ModelPin],
}

// BEGIN scripts/pin_models.py
const MODEL_RELEASES: &[ModelRelease] = &[ModelRelease {
    darktable: "5.8.0",
    tag: "release-5.8.0",
    models: &[
        ModelPin { id: "denoise-nafnet", sha256: "a418e4971d79a6be09b0423a664b4f6b4ceb601538ed75c8164a65d58b20eac6", size: 108413592 },
        ModelPin { id: "denoise-nind", sha256: "c03fdab9297bcf5e50053f9a3e2460bb6b1de0cc2d776c1159ede49a3fe91426", size: 55008210 },
        ModelPin { id: "mask-object-sam21-base-plus", sha256: "7c605466a596ce708e7eab07c2f2696796bc79837e524094c95a366e8bb5f63b", size: 308511140 },
        ModelPin { id: "mask-object-sam21-small", sha256: "b2de3a3902b1690eedcfa4e73303bfc471ce127ca3512b5df87307a7ab3fab5b", size: 169639526 },
        ModelPin { id: "mask-object-sam21-tiny", sha256: "c0a4652d8c122710320adee2e5b0610316c1c87130fe06b623f3d379226bfba2", size: 143293697 },
        ModelPin { id: "mask-object-segnext-b2hq", sha256: "b61ecd756cde0535dc2bc4675badb8297254ea2f372860aad5f7b93006ccfbf6", size: 422711159 },
        ModelPin { id: "rawdenoise-nind", sha256: "53161dc2ecde1e89228b9a3d58b89141862d0654843cadb46690127fadd357e7", size: 57700134 },
        ModelPin { id: "rawdenoise-okeinla", sha256: "57ff0cd566b0e4e9bd820c0772727388a9af85dcb4cc10c7597cf4600d3d23c8", size: 108762386 },
        ModelPin { id: "upscale-bsrgan", sha256: "c109302b5e6a445f9fb36039db33e6d5a8d792c24f9cae5249ba7982642d3dbf", size: 124072128 },
        ModelPin { id: "upscale-realplksr", sha256: "430debce60de90d5328af4f294145a0fe91cb8fd4da66b88fafe34e4cf0fd8c8", size: 54935127 },
    ],
}];
// END scripts/pin_models.py

// where darktable's models are fetched from, and the pins they are held
// to; tests swap in a local server and their own pins
struct ModelSite<'a> {
    index: &'a str,
    releases: &'a str,
    pins: &'a [ModelRelease],
}

const DARKTABLE_AI: ModelSite<'static> = ModelSite {
    index: "https://raw.githubusercontent.com/darktable-org/darktable-ai/HEAD",
    releases: "https://github.com/darktable-org/darktable-ai/releases/download",
    pins: MODEL_RELEASES,
};

// a model archive to download: its release, sha256 and size, and whether
// they came from the pins or from the release's own versions.json
struct ModelSource {
    tag: String,
    sha256: String,
    size: u64,
    pinned: bool,
}

// None for a darktable version with no pins: a dev build on a checkout
// without release tags, or a pin moved without running pin_models.py
fn pinned_model(pins: &[ModelRelease], short: &str, id: &str) -> Option<Result<ModelSource, String>> {
    let release = pins.iter().find(|r| r.darktable == short)?;
    Some(release.models.iter().find(|m| m.id == id)
        .map(|m| ModelSource { tag: release.tag.into(), sha256: m.sha256.into(), size: m.size, pinned: true })
        .ok_or_else(|| format!("model '{id}' is not in release {}", release.tag)))
}

// the release and checksum as the model repository publishes them now,
// as darktable's own download reads them
fn published_model(site: &ModelSite, dl: &Path, short: &str, id: &str) -> Result<ModelSource, String> {
    let index = dl.join("releases-index.json");
    fetch(&format!("{}/releases-index.json", site.index), &index, Some(1_000_000))?;
    let releases = read_json(&index)?;
    let tag = model_release(&releases["compatible_releases"], short)?;
    let versions = dl.join("versions.json");
    fetch(&format!("{}/{tag}/versions.json", site.releases), &versions, Some(1_000_000))?;
    let entry = read_json(&versions)?["models"][id].clone();
    let sha256 = entry["sha256"].as_str().and_then(|s| s.strip_prefix("sha256:"))
        .ok_or_else(|| format!("model '{id}' is not in release {tag}"))?
        .to_string();
    Ok(ModelSource { tag, sha256, size: entry["size"].as_u64().unwrap_or(0), pinned: false })
}

// `progress` hears each stage ({ id, stage, mb? }); the app passes them on
// to the window as "ai-model" events. `unpack` unpacks an archive into a
// folder: the engine's unpack
type Unpack<'a> = &'a dyn Fn(&Path, &Path) -> Result<(), String>;

fn install_model(progress: &dyn Fn(Value), unpack: Unpack, site: &ModelSite, dir: &Path, id: &str,
                 version: &str) -> Result<(), String> {
    let dl = dir.join("_dl");
    std::fs::create_dir_all(&dl).map_err(|e| format!("{}: {e}", dl.display()))?;
    // "5.7.0+1252~g0967d3653e" is release 5.7.0's. a checkout without
    // darktable's release-* tags (a clone of a fork that does not carry
    // them) reports no darktable version, as on the Windows build; then
    // the newest release darktable lists is the one
    let short = version.split(['+', '~', '-']).next().unwrap_or("");
    let source = match pinned_model(site.pins, short, id) {
        Some(pinned) => pinned?,
        None => {
            let s = published_model(site, &dl, short, id)?;
            eprintln!("AI model '{id}': no pinned checksum for darktable '{version}'; \
                       using {}'s published one", s.tag);
            s
        }
    };
    progress(json!({ "id": id, "stage": "downloading", "mb": source.size / 1_000_000 }));
    let archive = dl.join(format!("{id}.dtmodel"));
    let part = dl.join(format!("{id}.dtmodel.part"));
    let limit = if source.size > 0 { Some(source.size) } else { None };
    fetch(&format!("{}/{}/{id}.dtmodel", site.releases, source.tag), &part, limit)?;
    if sha256_file(&part)? != source.sha256 {
        let _ = std::fs::remove_file(&part);
        return Err(if source.pinned {
            format!("the AI model '{id}' offered for download is not the one this version of Immage \
                     was made with, so it was not installed: an update of Immage is needed")
        } else {
            format!("the downloaded model '{id}' failed its checksum")
        });
    }
    std::fs::rename(&part, &archive).map_err(|e| format!("{}: {e}", part.display()))?;
    progress(json!({ "id": id, "stage": "installing" }));
    let unpacked = unpack(&archive, dir);
    let _ = std::fs::remove_file(&archive);
    unpacked?;
    if !dir.join(id).join("config.json").exists() {
        return Err(format!("could not unpack the model '{id}'"));
    }
    progress(json!({ "id": id, "stage": "ready" }));
    Ok(())
}

// models that are not darktable's: one ONNX file, pinned by checksum and
// size, fetched from a fixed commit of its repository, and the config.json darktable's model registry reads, written beside it
struct ExtraModel {
    id: &'static str,
    url: &'static str,
    sha256: &'static str,
    size: u64,
    /// the whole download, `also` included
    mb: u64,
    config: &'static str,
    /// other files the model needs in its folder, fetched first
    also: &'static [ExtraFile],
}

struct ExtraFile {
    name: &'static str,
    url: &'static str,
    sha256: &'static str,
    size: u64,
}

impl ExtraModel {
    fn bytes(&self) -> u64 {
        self.size + self.also.iter().map(|f| f.size).sum::<u64>()
    }
}

const EXTRA_MODELS: &[ExtraModel] = &[ExtraModel {
    id: "mask-subject-birefnet-lite",
    // BiRefNet lite, MIT (https://github.com/ZhengPeng7/BiRefNet), as
    // exported to ONNX by onnx-community
    url: "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model.onnx",
    sha256: "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333",
    size: 224005088,
    mb: 224,
    config: r#"{ "id": "mask-subject-birefnet-lite", "name": "mask birefnet lite",
  "description": "BiRefNet lite salient object segmentation, for Select Subject and Background",
  "task": "mask", "arch": "birefnet", "backend": "onnx", "version": "1.0" }"#,
    also: &[],
}, ExtraModel {
    id: "lama",
    // Big-LaMa fp32, as exported to ONNX by Carve. The code is Apache-2.0;
    // the Places2-trained weights are for non-commercial research and
    // educational use, so the Preferences card requires explicit consent.
    url: "https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx",
    sha256: "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6",
    size: 208044816,
    mb: 208,
    config: r#"{ "id": "lama", "name": "LaMa inpainting",
  "description": "Big-LaMa fp32 ONNX for generative object removal (non-commercial research and educational weights)",
  "task": "inpaint", "backend": "onnx" }"#,
    also: &[],
}, ExtraModel {

    id: "mask-scene-segformer-b2",
    // SegFormer B2 trained on ADE20K (NVIDIA's license, non-commercial
    // use), as exported to ONNX for transformers.js by Xenova
    url: "https://huggingface.co/Xenova/segformer-b2-finetuned-ade-512-512/resolve/df795789e70f4089c8658907679c6fd2367c89a5/onnx/model.onnx",
    sha256: "819c15e6af8c4de3359c1de7ab0a17d0dde495df1d16f8908a7163f8038e0fa0",
    size: 110445327,
    mb: 110,
    config: r#"{ "id": "mask-scene-segformer-b2", "name": "mask segformer b2 ade20k",
  "description": "SegFormer B2 scene segmentation (ADE20K, 150 classes), for Select Sky and Landscape",
  "task": "mask", "arch": "segformer", "backend": "onnx", "version": "1.0" }"#,
    also: &[],
}, ExtraModel {
    id: "mask-depth-da2-small",
    // Depth Anything V2 Small, Apache 2.0
    // (https://github.com/DepthAnything/Depth-Anything-V2), as exported to
    // ONNX for transformers.js by onnx-community
    url: "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx",
    sha256: "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c",
    size: 99060839,
    mb: 99,
    config: r#"{ "id": "mask-depth-da2-small", "name": "mask depth anything v2 small",
  "description": "Depth Anything V2 Small relative depth, for Depth Range",
  "task": "mask", "arch": "depthanything", "backend": "onnx", "version": "1.0" }"#,
    also: &[],
}, ExtraModel {
    id: "rawforge-xtrans",
    // RawForge's TreeNet X-Trans denoiser by rymuelle, MIT
    // (https://github.com/rymuelle/RawForge), from its onnx_v1.0.0 release.
    // AI Denoise uses it for X-Trans raws when it is installed, else
    // RawNIND's linear model (engine/ai.c, _plane_model)
    url: "https://github.com/rymuelle/RawForge/releases/download/onnx_v1.0.0/xtrans_fixed_exposure_no_conditioning_400.onnx",
    sha256: "51c47cfcda0170ebb8d83ee76b92748016cb81a85ab811ab92af1cd0e1a20f55",
    size: 9996092,
    mb: 10,
    config: r#"{ "id": "rawforge-xtrans", "name": "rawforge x-trans denoise",
  "description": "TreeNet raw denoiser for Fujifilm X-Trans sensors, from RawForge (MIT)",
  "task": "rawforge", "arch": "treenet", "backend": "onnx", "version": "1.0" }"#,
    also: &[],
}, ExtraModel {
    id: "mask-face-parsing",
    // SegFormer-B1 face parsing by yakhyo (code MIT), from its release. The
    // weights are trained on CelebAMask-HQ (non-commercial research only)
    // from NVIDIA's MiT weights (non-commercial), so the Preferences card
    // requires explicit consent, as LaMa's does. engine/facemask.c
    url: "https://github.com/yakhyo/face-parsing/releases/download/weights/segformer_b1.onnx",
    sha256: "aa065c4d67b15159cb76c43599af392a7497b2665365d3945875950292c14a03",
    size: 55560903,
    mb: 56,
    config: r#"{ "id": "mask-face-parsing", "name": "mask face parsing segformer b1",
  "description": "SegFormer-B1 face parsing (CelebAMask-HQ, 19 classes) with YuNet face detection, for Face masks",
  "task": "mask", "arch": "segformer", "backend": "onnx", "version": "1.0" }"#,
    // YuNet 2023mar, MIT, the file and commit the Faces pack pins
    // (faces_models.rs), which finds the faces to parse
    also: &[ExtraFile {
        name: "yunet.onnx",
        url: "https://media.githubusercontent.com/media/opencv/opencv_zoo/47534e27c9851bb1128ccc0102f1145e27f23f98/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
        sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        size: 232589,
    }],
}];

fn install_extra(progress: &dyn Fn(Value), dir: &Path, m: &ExtraModel) -> Result<(), String> {
    let dest = dir.join(m.id);
    std::fs::create_dir_all(&dest).map_err(|e| format!("{}: {e}", dest.display()))?;
    progress(json!({ "id": m.id, "stage": "downloading", "mb": m.mb }));
    for f in m.also {
        let part = dest.join(format!("{}.part", f.name));
        fetch(f.url, &part, Some(f.size))?;
        if sha256_file(&part)? != f.sha256 {
            let _ = std::fs::remove_file(&part);
            return Err(format!("the downloaded file '{}' of the model '{}' failed its checksum", f.name, m.id));
        }
        std::fs::rename(&part, dest.join(f.name)).map_err(|e| format!("{}: {e}", part.display()))?;
    }
    let part = dest.join("model.onnx.part");
    fetch(m.url, &part, Some(m.size))?;
    if sha256_file(&part)? != m.sha256 {
        let _ = std::fs::remove_file(&part);
        return Err(format!("the downloaded model '{}' failed its checksum", m.id));
    }
    std::fs::rename(&part, dest.join("model.onnx")).map_err(|e| format!("{}: {e}", part.display()))?;
    // written last: the registry finds the model only once it is whole
    std::fs::write(dest.join("config.json"), m.config).map_err(|e| format!("{}: {e}", dest.display()))?;
    progress(json!({ "id": m.id, "stage": "ready" }));
    Ok(())
}

// one install at a time: AI Denoise's dialog fetches its model for the
// preview while Run asks for it again, and two installs of one model share
// its .part file, so the second found it renamed away ("No such file or
// directory"). the one waiting finds the model installed by the first
static INSTALLING: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(crate) fn installed(dir: &Path, id: &str) -> bool {
    dir.join(id).join("config.json").exists()
}

// run `install` once the lock is ours, unless the install that held it
// meanwhile already put the model there
fn install_once(dir: &Path, id: &str, install: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
    if installed(dir, id) {
        return Ok(());
    }
    install()
}

// make sure an AI model is installed, downloading it on first use
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_model_ensure(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    ensure_model(app, &state, id).await
}

async fn ensure_model(app: AppHandle, state: &AppState, id: String) -> Result<(), String> {
    let dir = state.models_dir.clone();
    if installed(&dir, &id) {
        return Ok(());
    }
    if let Some(m) = EXTRA_MODELS.iter().find(|m| m.id == id) {
        return tauri::async_runtime::spawn_blocking(move || {
            install_once(&dir, m.id, || install_extra(&|v| { let _ = app.emit("ai-model", v); }, &dir, m))
        })
            .await
            .map_err(|e| e.to_string())?;
    }
    let reply = state.request("ai_model_ensure", json!({ "cmd": "version" }))?;
    let version = reply["version"].as_str().unwrap_or("").to_string();
    tauri::async_runtime::spawn_blocking(move || {
        install_once(&dir, &id, || {
            let unpack = |archive: &Path, into: &Path| {
                app.state::<AppState>().request("ai_model_unpack", json!({ "cmd": "unpack", "archive": archive, "dir": into }))
                    .map(|_| ())
            };
            install_model(&|v| { let _ = app.emit("ai-model", v); }, &unpack, &DARKTABLE_AI, &dir, &id, &version)
        })
    })
        .await
        .map_err(|e| e.to_string())?
}

// an installed model the engine cannot load, deleted and downloaded again:
// an unpack cut short leaves its config.json, which ai_model_ensure takes
// for a whole model, so nothing else ever replaces it
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_model_reinstall(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(format!("not a model id: {id}"));
    }
    match std::fs::remove_dir_all(state.models_dir.join(&id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    ai_model_ensure(app, state, id).await
}

/// Whether one of the optional AI models (the ones `ai_model_ensure` downloads on use) is on this computer,
/// and what it takes on disk. Preferences > General > AI models shows it; nothing is downloaded by asking.
#[derive(serde::Serialize, specta::Type)]
pub(crate) struct AiModelStatus {
    pub installed: bool,
    pub bytes: u64,
    /// The download size, when it is a model Immage fetches itself (0 otherwise)
    pub download_bytes: u64,
}

fn folder_bytes(dir: &Path) -> u64 {
    let Ok(read) = std::fs::read_dir(dir) else { return 0 };
    read.filter_map(|e| e.ok()).map(|e| match e.metadata() {
        Ok(m) if m.is_dir() => folder_bytes(&e.path()),
        Ok(m) => m.len(),
        Err(_) => 0,
    }).sum()
}

fn model_id_ok(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_model_status(state: State<'_, AppState>, id: String) -> Result<AiModelStatus, String> {
    if !model_id_ok(&id) {
        return Err(format!("not a model id: {id}"));
    }
    let dir = state.models_dir.clone();
    let download_bytes = EXTRA_MODELS.iter().find(|m| m.id == id).map(|m| m.bytes()).unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || AiModelStatus {
        installed: installed(&dir, &id),
        bytes: folder_bytes(&dir.join(&id)),
        download_bytes,
    })
        .await
        .map_err(|e| e.to_string())
}

/// Deletes an installed AI model. It is downloaded again, after the user's say, the next time something needs it.
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_model_remove(state: State<'_, AppState>, id: String) -> Result<(), String> {
    if !model_id_ok(&id) {
        return Err(format!("not a model id: {id}"));
    }
    let dir = state.models_dir.join(&id);
    tauri::async_runtime::spawn_blocking(move || {
        let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
        match std::fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        }
    })
        .await
        .map_err(|e| e.to_string())?
}

// a one-click AI mask ("subject"): its outline, as ai_object replies, and
// `inset` as there. "depth" takes the band of depth it covers, [near, far]
// in 0-1. `backdrop` as there too, and the reply as free-form
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_mask(state: State<'_, AppState>, kind: String, range: Option<[Number; 2]>, inset: Option<bool>,
                 backdrop: Option<bool>, pixels: Option<bool>) -> Result<Value, String> {
    let mut req = json!({ "cmd": "ai_mask", "kind": kind });
    if let Some(r) = range {
        req["range"] = json!(r);
    }
    if let Some(i) = inset {
        req["inset"] = json!(i);
    }
    ai_outline(&state, req, backdrop, pixels).await
}

// a face mask (engine/facemask.c): the `parts` of every face, or of the
// faces clicked at `points` ([x, y] in shown-image units). replies as ai_mask
// does; the engine's errors "no-face", "face-too-small" and "no-face-here"
// are codes the page translates
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_face(state: State<'_, AppState>, parts: Vec<String>, points: Option<Vec<[Number; 2]>>,
                            inset: Option<bool>, pixels: Option<bool>) -> Result<Value, String> {
    let mut req = json!({ "cmd": "ai_mask", "kind": "face", "parts": parts });
    if let Some(p) = points.filter(|p| !p.is_empty()) {
        req["points"] = json!(p.iter().map(|[x, y]| json!([x, y, 1])).collect::<Vec<_>>());
    }
    if let Some(i) = inset {
        req["inset"] = json!(i);
    }
    ai_outline(&state, req, None, pixels).await
}

// the faces a face mask can take, as [x, y, w, h] boxes in shown-image units,
// for the page to outline before a mask is made. fails with ai_face's codes
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_faces(state: State<'_, AppState>) -> Result<Vec<[Number; 4]>, String> {
    let reply = on_engine_thread(&state, json!({ "cmd": "ai_mask", "kind": "face", "find": true })).await?;
    serde_json::from_value(reply["faces"].clone()).map_err(|e| format!("ai_faces: unexpected reply: {e}"))
}

// the depth map, about `size` across: { width, height, data } with data
// 0 (nearest) to 255 by rows
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_depth(state: State<'_, AppState>, size: u32) -> Result<DepthMap, String> {
    let reply = on_engine_thread(&state, json!({ "cmd": "ai_depth", "size": size })).await?;
    serde_json::from_value(reply).map_err(|e| format!("ai_depth: unexpected reply: {e}"))
}

// the page dropped the undo steps that could name old pixel-mask entries: the
// engine queues the sidecar sweep for `imgid` on its AI thread
#[tauri::command]
#[specta::specta]
pub(crate) async fn dtdata_sweep(state: State<'_, AppState>, imgid: i64) -> Result<(), String> {
    state.request("dtdata_sweep", json!({ "cmd": "dtdata_sweep", "imgid": imgid })).map(|_| ())
}

// the DNG goes beside the raw, so a raw in the Immich download cache (evicted
// later, never sent back) is refused, and so is a folder that does not answer.
// the page shows these two codes as translated text (runDenoise in App.tsx)
pub(crate) fn denoise_destination(path: &str, cache: &Path) -> Result<(), String> {
    let path = Path::new(path);
    if path.starts_with(cache) {
        return Err("cached-original".into());
    }
    folder_answers(path)
}

fn folder_answers(path: &Path) -> Result<(), String> {
    match path.parent() {
        Some(dir) if !crate::volumes::answering(dir) => Err(format!("not-answering:{}", dir.display())),
        _ => Ok(()),
    }
}

// AI Denoise of the selected raw at `strength`, with `detail` of its texture
// given back (both 0-1): a new DNG beside it with
// its edit, which the folder view then shows after it, as an Edit In
// result. replies { path, original, image }; the engine takes the edit,
// then denoises on a thread of its own
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_denoise(state: State<'_, AppState>, plugins: State<'_, plugins::Plugins>,
                               caches: State<'_, crate::cache::Caches>, path: String, strength: Number, detail: Number,
                               imgid: i64)
    -> Result<GeneratedReply, String> {
    let cache = caches.immich_originals.dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || denoise_destination(&path, &cache))
        .await.map_err(|e| e.to_string())??;
    let reply = on_engine_thread(&state, json!({ "cmd": "ai_denoise", "strength": strength, "detail": detail, "imgid": imgid })).await?;
    let (Some(original), Some(result)) = (reply["original"].as_str(), reply["path"].as_str()) else {
        return Err("the engine gave no DNG".into());
    };
    plugins.record(plugins::Return {
        original: original.into(), result: result.into(), plugin: "ai-denoise".into(), applied: false,
    })?;
    serde_json::from_value(reply).map_err(|e| format!("ai_denoise: unexpected reply: {e}"))
}

// AI Denoise as an edit: darktable's aidenoise module mixes in a photo's
// plane, the network's result prepared once per photo into the cache folder
// (engine ai.c). this prepares one on the engine's denoise thread; the page
// queues the photos (aidenoiseQueue.ts)
#[tauri::command]
#[specta::specta]
pub(crate) async fn aidenoise_prepare(app: AppHandle, state: State<'_, AppState>, imgid: i64)
    -> Result<crate::typed_export::DenoisePlaneReply, String> {
    // the `aidenoise-progress` event: the photo and its share done, 0 to 1;
    // `partial` once the area in view is ready, before the rest
    let emitter = app.clone();
    let progress: ProgressFn = Box::new(move |p: &Value| {
        let _ = emitter.emit("aidenoise-progress",
                             json!({ "imgid": imgid, "done": p["done"], "partial": p["partial"].as_bool().unwrap_or(false) }));
    });
    let cancel = Arc::new(AtomicBool::new(false));
    state.plane_cancels.lock().unwrap().insert(imgid, cancel.clone());
    let reply = prepare_plane(&app, &state, imgid, &cancel, progress).await;
    {
        let mut cancels = state.plane_cancels.lock().unwrap();
        if cancels.get(&imgid).is_some_and(|c| Arc::ptr_eq(c, &cancel)) { cancels.remove(&imgid); }
    }
    serde_json::from_value(reply?).map_err(|e| format!("aidenoise_prepare: unexpected reply: {e}"))
}

// the engine's answers while its one denoise thread is taken (ai.c,
// ai_denoise_busy_error)
fn denoise_busy(error: &str) -> bool {
    error.contains("still writing a DNG") || error.contains("still preparing a photo")
}

const PLANE_POLL: std::time::Duration = std::time::Duration::from_millis(250);

// what a prepare ends with once its `cancel` is set
pub(crate) const PLANE_CANCELLED: &str = "cancelled";

// prepares the plane of `imgid`, for the page and for exports. a DNG being
// written, or another photo being prepared, is waited out. a set `cancel`
// stops this photo's prepare and no other, also while it waits. the cache
// folder is then held to its limit, whoever asked
async fn prepare_plane(app: &AppHandle, state: &AppState, imgid: i64, cancel: &Arc<AtomicBool>,
                       progress: ProgressFn) -> Result<Value, String> {
    let progress: Arc<dyn Fn(&Value) + Send + Sync> = Arc::from(progress);
    loop {
        if cancel.load(Ordering::SeqCst) { return Err(PLANE_CANCELLED.into()); }
        let tag = state.tagged.tag();
        let done = Arc::new(AtomicBool::new(false));
        let watch = {
            let (done, app, cancel) = (done.clone(), app.clone(), cancel.clone());
            tauri::async_runtime::spawn(async move {
                // asked until the prepare has ended: a first cancel can reach
                // the engine before the prepare it is for
                while !done.load(Ordering::SeqCst) {
                    if cancel.load(Ordering::SeqCst) {
                        let _ = app.state::<AppState>().request("aidenoise_cancel", json!({ "cmd": "aidenoise_cancel", "tag": tag }));
                    }
                    tokio::time::sleep(PLANE_POLL).await;
                }
            })
        };
        let each = progress.clone();
        let reply = on_engine_thread_tagged(state, tag, json!({ "cmd": "aidenoise_prepare", "imgid": imgid }),
                                            Some(Box::new(move |v: &Value| each(v)))).await;
        done.store(true, Ordering::SeqCst);
        let _ = watch.await;
        match reply {
            Err(e) if denoise_busy(&e) => tokio::time::sleep(PLANE_POLL * 4).await,
            Err(_) if cancel.load(Ordering::SeqCst) => return Err(PLANE_CANCELLED.into()),
            Err(e) => return Err(e),
            Ok(reply) => {
                let limit = plane_limit_mb(app.state::<crate::settings::Settings>().get(PLANE_LIMIT_KEY).as_deref());
                let _ = state.request("aidenoise_cache", json!({ "cmd": "aidenoise_cache", "clear": false, "limit_mb": limit }));
                return Ok(reply);
            }
        }
    }
}

// the cache folder's limit as Preferences stores it, in bytes
// (aidenoiseQueue.ts, loadDenoiseLimit), 20 GB when unset
pub(crate) const PLANE_LIMIT_KEY: &str = "immage.aidenoiseCacheLimit";

pub(crate) fn plane_limit_mb(stored: Option<&str>) -> u64 {
    const MB: f64 = 1024.0 * 1024.0;
    match stored.and_then(|v| v.parse::<f64>().ok()).filter(|v| v.is_finite() && *v > 0.0) {
        // never 0, which the engine takes for no limit
        Some(bytes) => ((bytes / MB).round() as u64).clamp(1, i32::MAX as u64),
        None => 20 * 1024,
    }
}

// before a photo is exported (export_cmds.rs, export_images): a photo whose
// saved edit has AI Denoise on, with no plane prepared (a batch paste never
// opened, a plane gone past the cache limit), is prepared first, or it would
// export without the denoise. `progress` gets the share done, 0 to 1; a set
// `cancel` stops the prepare. Ok(false) when nothing needed preparing
pub(crate) async fn aidenoise_for_export(app: &AppHandle, state: &AppState, imgid: i64, source: Option<&str>,
                                         cancel: Arc<AtomicBool>, progress: ProgressFn) -> Result<bool, String> {
    // an engine built without AI has no AI Denoise to prepare
    let Ok(reply) = state.request("aidenoise_status",
                                  json!({ "cmd": "aidenoise_status", "imgids": [imgid], "refresh": false }))
        else { return Ok(false) };
    let states: crate::typed_export::DenoisePlaneStates = serde_json::from_value(reply)
        .map_err(|e| format!("aidenoise_status: unexpected reply: {e}"))?;
    let Some(photo) = states.photos.into_iter().next().filter(|p| p.enabled && p.state == "missing")
        else { return Ok(false) };
    // the models the page fetches on first use (aidenoiseQueue.ts, models)
    if photo.rgb {
        ensure_model(app.clone(), state, "denoise-nind".into()).await?;
    } else {
        ensure_model(app.clone(), state, "rawdenoise-nind".into()).await?;
        if source.is_some_and(|p| p.to_ascii_lowercase().ends_with(".raf")) {
            // without RawForge, X-Trans falls back to RawNIND's linear model
            let _ = ensure_model(app.clone(), state, "rawforge-xtrans".into()).await;
        }
    }
    // the RGB model takes a while to load before its first progress line
    progress(&json!({ "done": 0 }));
    // one the page prepared meanwhile answers at once
    prepare_plane(app, state, imgid, &cancel, progress).await.map(|_| true)
}

// stops the page's prepare of `imgid`, which then ends with
// PLANE_CANCELLED; an export's own is stopped with its job
#[tauri::command]
#[specta::specta]
pub(crate) fn aidenoise_cancel(state: State<'_, AppState>, imgid: i64) {
    if let Some(cancel) = state.plane_cancels.lock().unwrap().get(&imgid) {
        cancel.store(true, Ordering::SeqCst);
    }
}

// which of `imgids` have a plane. `refresh` synchs the open photo's pipes,
// so a plane that has just become ready shows in the next render
#[tauri::command]
#[specta::specta]
pub(crate) async fn aidenoise_status(state: State<'_, AppState>, imgids: Vec<i64>, refresh: bool)
    -> Result<crate::typed_export::DenoisePlaneStates, String> {
    let reply = state.request("aidenoise_status",
                              json!({ "cmd": "aidenoise_status", "imgids": imgids, "refresh": refresh }))?;
    serde_json::from_value(reply).map_err(|e| format!("aidenoise_status: unexpected reply: {e}"))
}

// the cache folder's planes: the oldest removed past `limit_mb` (0: no
// limit), all of them with `clear`
#[tauri::command]
#[specta::specta]
pub(crate) async fn aidenoise_cache(state: State<'_, AppState>, clear: bool, limit_mb: u32)
    -> Result<crate::typed_export::DenoiseCache, String> {
    let reply = state.request("aidenoise_cache",
                              json!({ "cmd": "aidenoise_cache", "clear": clear, "limit_mb": limit_mb }))?;
    serde_json::from_value(reply).map_err(|e| format!("aidenoise_cache: unexpected reply: {e}"))
}

// AI Denoise's preview: a crop about `size` pixels square centered on (u, v)
// of the edited photo. replies a header (width, height as u32; the crop's
// share of the photo across and down as f32), then the crop as float linear
// RGB three times, for the dialog to mix at its Amount and Detail: as it is,
// denoised, and denoised with its texture given back. `inplace` previews the
// edit in place rather than the DNG; `edits` are settings the dialog tries on
// top of the photo's own, which stay out of the photo
#[allow(clippy::too_many_arguments)]
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_denoise_preview(state: State<'_, AppState>, caches: State<'_, crate::cache::Caches>,
                                       u: Number, v: Number, size: u32, imgid: i64, path: String,
                                       inplace: bool, edits: Vec<crate::typed_session::ModuleEdit>, mask: Option<String>)
    -> Result<bindings::Frame, String> {
    // the engine may read the photo, and for a shared DNG the raw beside it, on
    // its main loop: a drive that hangs would hold up the open photo. an edit
    // in place writes nothing beside it, so a downloaded original will do
    let cache = caches.immich_originals.dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        if inplace { folder_answers(Path::new(&path)) } else { denoise_destination(&path, &cache) }
    }).await.map_err(|e| e.to_string())??;
    state.request_then("ai_denoise_preview", json!({
        "cmd": "ai_denoise_preview", "u": u, "v": v, "size": size, "imgid": imgid,
        "inplace": inplace, "edits": edits, "mask": mask, "out": state.denoise_path,
    }), |reply| {
        let mut out = Vec::new();
        for k in ["width", "height"] {
            out.extend_from_slice(&(reply[k].as_u64().unwrap_or(0) as u32).to_le_bytes());
        }
        for k in ["rect_w", "rect_h"] {
            out.extend_from_slice(&(reply[k].as_f64().unwrap_or(0.0) as f32).to_le_bytes());
        }
        frame_output::FrameOutput::append(&state.denoise_path, &mut out)
            .map_err(|e| format!("denoise preview: {e}"))?;
        Ok(bindings::Frame(Response::new(out)))
    })
}

// the GPU execution providers this computer can use for AI, with their
// devices, for Preferences and the Export dialog's AI upscale
#[tauri::command]
#[specta::specta]
pub(crate) async fn ai_accel(state: State<'_, AppState>) -> Result<Vec<AccelProvider>, String> {
    let reply = state.request("ai_accel", json!({ "cmd": "ai_accel" }))?;
    serde_json::from_value::<AiAccelReply>(reply).map(|r| r.providers).map_err(|e| format!("ai_accel: unexpected reply: {e}"))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn denoise_refuses_only_the_immich_cache() {
        let cache = Path::new("/c/immich-originals");
        assert_eq!(denoise_destination("/c/immich-originals/a.dng", cache), Err("cached-original".into()));
        assert_eq!(denoise_destination("/c/immich-originals/sub/a.dng", cache), Err("cached-original".into()));
        assert!(denoise_destination("/c/immich-originals-2/a.dng", cache).is_ok());
        assert!(denoise_destination("/c/other/a.dng", cache).is_ok());
    }
    use crate::engine::Engine;
    use crate::repo_root;
    use std::path::PathBuf;
    use std::time::Instant;

    #[test]
    fn model_release_for_a_version() {
        let index = json!({ "5.6.0": "v5.6", "5.7.0": "nightly-5.7.0", "5.10.0": "v5.10" });
        assert_eq!(model_release(&index, "5.7.0").unwrap(), "nightly-5.7.0");
        // no darktable version (a checkout without release tags): the newest,
        // numerically, so 5.10 above 5.7
        assert_eq!(model_release(&index, "immage").unwrap(), "v5.10");
        assert!(model_release(&index, "5.8.0").is_err());
    }

    #[test]
    fn a_second_install_waits_and_finds_the_model_installed() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;
        let dir = std::env::temp_dir().join(format!("immage-install-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let runs = AtomicUsize::new(0);
        let (entered_tx, entered_rx) = mpsc::channel();
        let (go_tx, go_rx) = mpsc::channel::<()>();
        std::thread::scope(|scope| {
            let (runs, dir) = (&runs, &dir);
            let first = scope.spawn(move || install_once(dir, "m", || {
                runs.fetch_add(1, Ordering::SeqCst);
                entered_tx.send(()).unwrap();
                go_rx.recv().unwrap();
                std::fs::create_dir_all(dir.join("m")).unwrap();
                std::fs::write(dir.join("m").join("config.json"), "{}").unwrap();
                Ok(())
            }));
            // the first holds the lock, mid-install, with nothing installed yet
            entered_rx.recv().unwrap();
            let second = scope.spawn(move || install_once(dir, "m", || {
                runs.fetch_add(1, Ordering::SeqCst);
                Err("a second install must not run".to_string())
            }));
            std::thread::sleep(std::time::Duration::from_millis(100));
            assert!(!second.is_finished(), "the second install did not wait for the first");
            go_tx.send(()).unwrap();
            assert_eq!(first.join().unwrap(), Ok(()));
            assert_eq!(second.join().unwrap(), Ok(()));
        });
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sha256_of_a_file() {
        let path = std::env::temp_dir().join(format!("immage-sha-{}", std::process::id()));
        std::fs::write(&path, "abc").unwrap();
        let got = sha256_file(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(got, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn pinned_model_lookup() {
        let pins = [ModelRelease { darktable: "5.7.0", tag: "t1", models: &[
            ModelPin { id: "m", sha256: "ab", size: 3 }] }];
        let got = pinned_model(&pins, "5.7.0", "m").unwrap().unwrap();
        assert_eq!((got.tag.as_str(), got.sha256.as_str(), got.size, got.pinned), ("t1", "ab", 3, true));
        assert!(pinned_model(&pins, "5.7.0", "other").unwrap().is_err());
        for v in ["5.8.0", "immage", ""] {
            assert!(pinned_model(&pins, v, "m").is_none(), "{v:?}");
        }
    }

    #[test]
    fn model_releases_hold_the_apps_models() {
        for id in ["mask-object-sam21-small", "rawdenoise-nind", "upscale-realplksr"] {
            for r in MODEL_RELEASES {
                assert!(r.models.iter().any(|m| m.id == id), "{id} missing from {}", r.tag);
            }
        }
        for r in MODEL_RELEASES {
            for m in r.models {
                assert!(m.sha256.len() == 64 && m.sha256.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')),
                        "{}: bad sha256", m.id);
            }
        }
    }

    fn model_site<'a>(url: &'a str, pins: &'a [ModelRelease]) -> ModelSite<'a> {
        ModelSite { index: url, releases: url, pins }
    }

    fn sha_of(bytes: &[u8], dir: &Path) -> String {
        let p = dir.join("x.bin");
        std::fs::write(&p, bytes).unwrap();
        sha256_file(&p).unwrap()
    }

    #[test]
    fn pinned_model_refuses_changed_archive() {
        let dir = scratch("pin-changed");
        let sha = sha_of(b"xxx", &dir);
        // the pins hold 'static data, so the test's are leaked
        let models: &'static [ModelPin] = Box::leak(Box::new([
            ModelPin { id: "m", sha256: Box::leak(sha.into_boxed_str()), size: 3 }]));
        let pins = [ModelRelease { darktable: "5.7.0", tag: "t1", models }];
        let mut server = mockito::Server::new();
        let _archive = server.mock("GET", "/t1/m.dtmodel").with_body("yyy").create();
        let index = server.mock("GET", "/releases-index.json").expect(0).create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { panic!("unpacked a refused archive") };
        let err = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.7.0+1~gtest").unwrap_err();
        let left = dir.join("_dl/m.dtmodel").exists() || dir.join("_dl/m.dtmodel.part").exists();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(err.contains("'m'") && err.contains("update of Immage"), "{err}");
        assert!(!left);
        index.assert();
    }

    // a pinned release of one model "m" whose archive is `body`, with `size` as pinned
    fn pinned_for(body: &[u8], size: u64, dir: &Path) -> [ModelRelease; 1] {
        let sha = sha_of(body, dir);
        let models: &'static [ModelPin] = Box::leak(Box::new([
            ModelPin { id: "m", sha256: Box::leak(sha.into_boxed_str()), size }]));
        [ModelRelease { darktable: "5.7.0", tag: "t1", models }]
    }

    fn left_over(dir: &Path) -> bool {
        dir.join("_dl/m.dtmodel").exists() || dir.join("_dl/m.dtmodel.part").exists() || dir.join("m").exists()
    }

    #[test]
    fn interrupted_download_installs_nothing() {
        let dir = scratch("dl-interrupted");
        let pins = pinned_for(b"xxxx", 4, &dir);
        let mut server = mockito::Server::new();
        // the connection drops mid-body, on every try
        let archive = server.mock("GET", "/t1/m.dtmodel").with_chunked_body(|w| {
            w.write_all(b"xx")?;
            w.flush()?;
            Err(std::io::Error::new(std::io::ErrorKind::ConnectionReset, "dropped"))
        }).expect(3).create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { panic!("unpacked a partial archive") };
        let done = std::cell::Cell::new(false);
        let progress = |v: Value| if v["stage"] == "ready" { done.set(true) };
        let err = install_model(&progress, &unpack, &site, &dir, "m", "5.7.0+1~gtest").unwrap_err();
        let left = left_over(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(err.contains("could not download"), "{err}");
        assert!(!left && !done.get());
        archive.assert();
    }

    #[test]
    fn short_but_cleanly_ended_body_fails_the_checksum() {
        // a server that stops early but ends cleanly: only the checksum can tell
        let dir = scratch("dl-short");
        let pins = pinned_for(b"xxxx", 4, &dir);
        let mut server = mockito::Server::new();
        let _archive = server.mock("GET", "/t1/m.dtmodel").with_body("xx").create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { panic!("unpacked a partial archive") };
        let err = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.7.0+1~gtest").unwrap_err();
        let left = left_over(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(err.contains("update of Immage"), "{err}");
        assert!(!left);
    }

    #[test]
    fn oversized_pinned_download_is_refused() {
        let dir = scratch("dl-big");
        let pins = pinned_for(b"xxxx", 4, &dir);
        let mut server = mockito::Server::new();
        let archive = server.mock("GET", "/t1/m.dtmodel").with_body("xxxxxxxx").expect(1).create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { panic!("unpacked an oversized archive") };
        let err = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.7.0+1~gtest").unwrap_err();
        let left = left_over(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(err.contains("larger than expected"), "{err}");
        assert!(!left);
        archive.assert();
    }

    #[test]
    fn published_checksum_mismatch_installs_nothing() {
        let dir = scratch("pub-mismatch");
        let sha = sha_of(b"xxx", &dir);
        let pins = [ModelRelease { darktable: "5.7.0", tag: "t1", models: &[] }];
        let mut server = mockito::Server::new();
        let _index = server.mock("GET", "/releases-index.json")
            .with_body(r#"{"compatible_releases":{"5.8.0":"t2"}}"#).create();
        let _versions = server.mock("GET", "/t2/versions.json")
            .with_body(format!(r#"{{"models":{{"m":{{"sha256":"sha256:{sha}","size":3}}}}}}"#)).create();
        let _archive = server.mock("GET", "/t2/m.dtmodel").with_body("yyy").create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { panic!("unpacked a corrupt archive") };
        let err = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.8.0+1").unwrap_err();
        let left = left_over(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(err, "the downloaded model 'm' failed its checksum");
        assert!(!left);
    }

    #[test]
    fn failed_unpack_leaves_no_archive_or_model() {
        let dir = scratch("unpack-fails");
        let pins = pinned_for(b"xxx", 3, &dir);
        let mut server = mockito::Server::new();
        let _archive = server.mock("GET", "/t1/m.dtmodel").with_body("xxx").create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { Err("bad archive".into()) };
        let err = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.7.0+1~gtest").unwrap_err();
        assert_eq!(err, "bad archive");
        assert!(!left_over(&dir));
        // an unpack that reports success but leaves no config.json is not an install
        let unpack = |_: &Path, _: &Path| -> Result<(), String> { Ok(()) };
        let err = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.7.0+1~gtest").unwrap_err();
        let left = left_over(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(err, "could not unpack the model 'm'");
        assert!(!left);
    }

    #[test]
    fn fetch_stops_past_the_limit() {
        let dir = scratch("fetch-limit");
        let mut server = mockito::Server::new();
        let big = server.mock("GET", "/big").with_body("0123456789").expect(1).create();
        let dest = dir.join("big.bin");
        let err = fetch(&format!("{}/big", server.url()), &dest, Some(3)).unwrap_err();
        let left = dest.exists();
        let _small = server.mock("GET", "/small").with_body("abc").create();
        let ok = dir.join("small.bin");
        let got = fetch(&format!("{}/small", server.url()), &ok, Some(3));
        let kept = std::fs::read(&ok).ok();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(err.contains("/big") && err.contains("larger than expected"), "{err}");
        assert!(!left);
        big.assert();
        got.unwrap();
        assert_eq!(kept.as_deref(), Some(&b"abc"[..]));
    }

    #[test]
    fn extra_models_are_pinned_to_a_commit() {
        // a commit of the repository, or a release of the model's own, whose
        // file the checksum pins
        let pinned = |url: &str| {
            let commit = url.split("/resolve/").nth(1)
                .or_else(|| url.strip_prefix("https://media.githubusercontent.com/media/").and_then(|r| r.splitn(3, '/').nth(2)))
                .map(|r| r.split('/').next().unwrap());
            commit.is_some_and(|c| c.len() == 40 && c.bytes().all(|b| b.is_ascii_hexdigit()))
                || (url.starts_with("https://github.com/") && url.contains("/releases/download/"))
        };
        let hex = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
        for m in EXTRA_MODELS {
            assert!(pinned(m.url), "{}: {}", m.id, m.url);
            assert!(m.size > 0, "{}", m.id);
            assert!(hex(m.sha256), "{}", m.id);
            for f in m.also {
                assert!(pinned(f.url) && f.size > 0 && hex(f.sha256), "{}: {}", m.id, f.name);
            }
            assert_eq!(m.mb, (m.bytes() as f64 / 1e6).round() as u64, "{}: mb is the whole download", m.id);
        }
        let face = EXTRA_MODELS.iter().find(|m| m.id == "mask-face-parsing").unwrap();
        assert_eq!((face.size, face.also[0].size), (55560903, 232589));
        let lama = EXTRA_MODELS.iter().find(|m| m.id == "lama").unwrap();
        assert_eq!(lama.size, 208044816);
        assert_eq!(lama.sha256, "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6");
    }

    #[test]
    fn unpinned_model_uses_published_checksum() {
        let dir = scratch("pin-published");
        let sha = sha_of(b"xxx", &dir);
        let pins = [ModelRelease { darktable: "5.7.0", tag: "t1", models: &[] }];
        let mut server = mockito::Server::new();
        let _index = server.mock("GET", "/releases-index.json")
            .with_body(r#"{"compatible_releases":{"5.8.0":"t2"}}"#).create();
        let _versions = server.mock("GET", "/t2/versions.json")
            .with_body(format!(r#"{{"models":{{"m":{{"sha256":"sha256:{sha}","size":3}}}}}}"#)).create();
        let _archive = server.mock("GET", "/t2/m.dtmodel").with_body("xxx").create();
        let url = server.url();
        let site = model_site(&url, &pins);
        let calls = std::cell::Cell::new(0);
        let unpack = |_: &Path, into: &Path| -> Result<(), String> {
            calls.set(calls.get() + 1);
            std::fs::create_dir_all(into.join("m")).map_err(|e| e.to_string())?;
            std::fs::write(into.join("m/config.json"), "{}").map_err(|e| e.to_string())
        };
        let got = install_model(&|_| {}, &unpack, &site, &dir, "m", "5.8.0+1");
        let _ = std::fs::remove_dir_all(&dir);
        got.unwrap();
        assert_eq!(calls.get(), 1);
    }

    // the first-use download, as the installed app does it, into a folder of
    // its own: about 500 MB from GitHub and Hugging Face, so only on request
    // (cargo test -- --ignored models_download)
    #[test]
    #[ignore]
    fn models_download() {
        let dir = std::env::temp_dir().join(format!("immage-models-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let log = |v: Value| eprintln!("{v}");
        // the dev build's engine unpacks, as the app's does
        let runtime = std::env::temp_dir().join(format!("immage-models-engine-{}", std::process::id()));
        std::fs::create_dir_all(&runtime).unwrap();
        let engine = std::sync::Mutex::new(Engine::spawn(
            &repo_root().join("build/bin/darktable-engine"), &runtime, &dir).expect("the dev build's engine"));
        let unpack = |archive: &Path, into: &Path| {
            engine.lock().unwrap().request(json!({ "cmd": "unpack", "archive": archive, "dir": into })).map(|_| ())
        };
        install_model(&log, &unpack, &DARKTABLE_AI, &dir, "mask-object-sam21-small", "5.7.0+1~gtest").expect("darktable's model");
        install_model(&log, &unpack, &DARKTABLE_AI, &dir, "rawdenoise-nind", "5.7.0+1~gtest").expect("darktable's raw denoise model");
        for m in EXTRA_MODELS {
            install_extra(&log, &dir, m).expect(m.id);
        }
        for id in ["mask-object-sam21-small", "rawdenoise-nind", "mask-subject-birefnet-lite", "lama",
                   "mask-scene-segformer-b2", "mask-depth-da2-small", "mask-face-parsing", "rawforge-xtrans"] {
            assert!(dir.join(id).join("config.json").exists(), "{id} has no config.json");
        }
        // a 404 is not tried again, and leaves no file
        let missing = dir.join("missing");
        let start = Instant::now();
        assert!(fetch(&format!("{}/none/none.dtmodel", DARKTABLE_AI.releases), &missing, None).is_err());
        assert!(start.elapsed() < Duration::from_secs(10) && !missing.exists());
        drop(engine);
        let _ = std::fs::remove_dir_all(&runtime);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("immage-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
}

#[cfg(test)]
mod plane_tests {
    use super::*;

    #[test]
    fn the_plane_limit_is_never_no_limit() {
        assert_eq!(plane_limit_mb(None), 20 * 1024);
        assert_eq!(plane_limit_mb(Some("5368709120")), 5 * 1024);
        for odd in ["", "0", "-1", "NaN", "inf", "null"] { assert_eq!(plane_limit_mb(Some(odd)), 20 * 1024, "{odd}"); }
        assert_eq!(plane_limit_mb(Some("10")), 1);
        assert_eq!(plane_limit_mb(Some("1e300")), i32::MAX as u64);
    }

    #[test]
    fn a_taken_denoise_thread_is_waited_for_and_a_failure_is_not() {
        // as engine/ai.c words them (ai_denoise_busy_error)
        let engine = include_str!("../../../engine/ai.c");
        for busy in ["AI Denoise is still preparing a photo", "AI Denoise is still writing a DNG"] {
            assert!(engine.contains(busy) && denoise_busy(busy), "{busy}");
        }
        assert!(!denoise_busy("raw photos only") && !denoise_busy(PLANE_CANCELLED));
    }
}
