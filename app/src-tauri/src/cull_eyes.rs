// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Auto Cull's closed-eye check: its own criterion, made after the plan, only on photos nothing else rejected.
//! The photo's faces are found with the Faces pack's detector and the main face's eyes are judged by the eye
//! model (OCEC). Only the main face decides: the largest, most frontal one. A face under `MIN_FACE_PX` wide, turned
//! (frontal under `MIN_FRONTAL`) or tilted has no verdict, and a photo without one is never rejected for its eyes.
//! The rule: either eye's open probability (the mean of its crops) under `CLOSED_BELOW`. Chosen on real faces
//! (notes: CEW and WFLW runs, `opt_in_eye_dataset`): the old rule that wanted both eyes confidently closed let through a
//! person looking down at a phone or with one eye shut; a looser cut-off (0.4) also rejects a fifth of open eyes, and
//! small faces are far less reliable, hence the size floor.
use crate::faces_detect as det;
use crate::faces_eyes::{eye_crops, MAX_SPREAD, MAX_TILT};
use std::path::Path;

/// The narrowest main face, in pixels of the picture the check reads, whose eyes are judged.
pub const MIN_FACE_PX: f32 = 150.0;
/// The least frontal score (1 looks into the camera) a face may have.
pub const MIN_FRONTAL: f32 = 0.7;
/// An eye whose open probability (the mean of its crops) is under this is closed.
pub const CLOSED_BELOW: f32 = 0.15;
/// How sure the check must be. `Obvious` wants the mean of an eye's crops under `CLOSED_BELOW` on a face turned at most a little.
/// `LookingDown` also takes an eye that looks shut in only one of its crops (the lid of someone looking down, mid-blink): any
/// crop under `ANY_CROP_BELOW` on a face of `MIN_FRONTAL_DOWN` or more. It rejects more open eyes too (on WFLW about
/// 12 to 15 % against 9 to 11 %), which a review can undo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sensitivity {
    Obvious,
    LookingDown,
}
pub const ANY_CROP_BELOW: f32 = 0.05;
pub const MIN_FRONTAL_DOWN: f32 = 0.5;

/// The largest, most frontal face wide enough for a reliable eye check.
/// Only faces at least half as large as the largest are asked: a bystander must not outrank the
/// portrait the user would consider primary by looking more directly at the camera.
pub fn main_face(faces: &[det::Face], img_w: u32) -> Option<&det::Face> {
    let biggest = faces.iter().map(|f| f.w * f.h).fold(0.0f32, f32::max);
    faces
        .iter()
        .filter(|f| f.w * f.h >= crate::cull_faces::FELLOW_FACE * biggest)
        .filter(|f| f.w * img_w as f32 >= MIN_FACE_PX)
        .max_by(|a, b| score(a).partial_cmp(&score(b)).unwrap_or(std::cmp::Ordering::Equal))
}
fn score(f: &det::Face) -> f32 {
    0.8 * det::frontal_score(f) + 0.2 * f.w * f.h
}

/// Whether a face is big enough, faces the camera and is upright enough for its eyes to be judged.
pub fn judgeable(f: &det::Face, img_w: u32, img_h: u32, how: Sensitivity) -> bool {
    let roll = det::roll_degrees(f, img_w, img_h);
    let frontal = if how == Sensitivity::LookingDown { MIN_FRONTAL_DOWN } else { MIN_FRONTAL };
    f.w * img_w as f32 >= MIN_FACE_PX && det::frontal_score(f) >= frontal && (roll <= MAX_TILT || roll >= 180.0 - MAX_TILT)
}

/// What the eye model said about the main face: the worse eye's open probability, whether the rule calls it closed, and how frontal the face is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EyeReading {
    pub worse: f32,
    pub closed: bool,
    pub frontal: f32,
}

/// An eye's open probability from its crops: the mean, or None when the crops disagree too much to trust (`MAX_SPREAD`).
fn eye_open(crops: Option<&[f32]>) -> Option<f32> {
    let crops = crops.filter(|c| !c.is_empty())?;
    let (lo, hi) = crops.iter().fold((f32::MAX, f32::MIN), |(l, h), p| (l.min(*p), h.max(*p)));
    (hi - lo <= MAX_SPREAD).then(|| crops.iter().sum::<f32>() / crops.len() as f32)
}

/// The rule. `Obvious`: the worse of the eyes that could be read is under `CLOSED_BELOW`. `LookingDown`: the lowest crop of
/// either eye is under `ANY_CROP_BELOW`. None when no eye could be read.
pub fn closed_by_rule(right: Option<&[f32]>, left: Option<&[f32]>, how: Sensitivity) -> Option<(f32, bool)> {
    if how == Sensitivity::LookingDown {
        let lowest = [right, left].into_iter().flatten().flat_map(|c| c.iter().copied()).fold(None, |m: Option<f32>, p| Some(m.map_or(p, |m| m.min(p))))?;
        return Some((lowest, lowest < ANY_CROP_BELOW));
    }
    let worse = [eye_open(right), eye_open(left)].into_iter().flatten().fold(None, |m: Option<f32>, p| Some(m.map_or(p, |m| m.min(p))))?;
    Some((worse, worse < CLOSED_BELOW))
}

/// What the check found for one photo, and why when it found no verdict.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Outcome {
    /// no face was found
    NoFace,
    /// the main face is this many pixels wide, under `MIN_FACE_PX`
    Small(f32),
    /// the main face is too turned (this frontal score) to read its eyes
    Turned(f32),
    /// the main face is tilted too far to read its eyes
    Tilted,
    /// the eye model's crops disagreed too much to read an eye
    Unreadable,
    Read(EyeReading),
}

/// The main face's eye outcome for a picture.
pub fn main_face_outcome(engine: &crate::engine::Tagged, runtime: &Path, faces_root: &Path, eyes_root: &Path, img: &image::RgbImage, how: Sensitivity) -> Result<Outcome, String> {
    let (faces, _) = crate::faces_service::detect_faces(engine, runtime, faces_root, img, false)?;
    let (w, h) = (img.width(), img.height());
    let Some(face) = main_face(&faces, w) else {
        return Ok(if faces.is_empty() {
            Outcome::NoFace
        } else {
            let px = faces.iter().map(|f| f.w * w as f32).fold(0.0_f32, f32::max);
            Outcome::Small(px)
        });
    };
    if !judgeable(face, w, h, how) {
        let frontal = if how == Sensitivity::LookingDown { MIN_FRONTAL_DOWN } else { MIN_FRONTAL };
        if det::frontal_score(face) < frontal {
            return Ok(Outcome::Turned(det::frontal_score(face)));
        }
        return Ok(Outcome::Tilted);
    }
    let right = eye_crops(engine, runtime, eyes_root, img, face, true)?;
    let left = eye_crops(engine, runtime, eyes_root, img, face, false)?;
    Ok(match closed_by_rule(right.as_deref(), left.as_deref(), how) {
        Some((worse, closed)) => Outcome::Read(EyeReading { worse, closed, frontal: det::frontal_score(face) }),
        None => Outcome::Unreadable,
    })
}

/// The main face's eye reading; None when the photo has no judgeable face or no eye could be read.
#[cfg(test)]
pub fn main_face_reading(engine: &crate::engine::Tagged, runtime: &Path, faces_root: &Path, eyes_root: &Path, img: &image::RgbImage, how: Sensitivity) -> Result<Option<EyeReading>, String> {
    Ok(match main_face_outcome(engine, runtime, faces_root, eyes_root, img, how)? {
        Outcome::Read(r) => Some(r),
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::faces_eyes::decide;

    /// a face at (x, y) of size w x h (a share of the frame), looking at the camera and upright
    fn face(x: f32, y: f32, w: f32, h: f32) -> det::Face {
        let (cx, cy) = (x + w / 2.0, y + h / 2.0);
        det::Face { x, y, w, h, score: 0.9, lm: [(cx - w * 0.2, cy - h * 0.1), (cx + w * 0.2, cy - h * 0.1), (cx, cy + h * 0.05), (cx - w * 0.15, cy + h * 0.25), (cx + w * 0.15, cy + h * 0.25)] }
    }

    #[test]
    fn the_main_face_is_the_largest_frontal_one() {
        let faces = [face(0.1, 0.1, 0.05, 0.07), face(0.4, 0.3, 0.3, 0.4), face(0.8, 0.1, 0.1, 0.12)];
        assert_eq!(main_face(&faces, 2000).map(|f| f.w), Some(0.3));
        assert!(main_face(&[], 2000).is_none());
    }

    #[test]
    fn a_tiny_frontal_background_face_cannot_outrank_the_portrait() {
        let tiny = face(0.1, 0.1, 0.04, 0.05);
        let mut portrait = face(0.4, 0.2, 0.2, 0.3);
        portrait.lm[2].0 += 0.2;
        assert!(score(&tiny) > score(&portrait), "test fixture makes the tiny face win the old ranking");
        assert!(main_face(std::slice::from_ref(&tiny), 1024).is_none());
        let width = portrait.w;
        assert_eq!(main_face(&[tiny, portrait], 1024).map(|f| f.w), Some(width));
    }

    #[test]
    fn a_bystander_wide_enough_to_judge_does_not_outrank_the_portrait() {
        let mut portrait = face(0.3, 0.2, 0.25, 0.35);
        portrait.lm[2].0 += 0.015;
        let bystander = face(0.05, 0.1, 0.1, 0.12);
        assert!(score(&bystander) > score(&portrait), "the bystander looks more directly at the camera");
        assert_eq!(main_face(&[portrait.clone(), bystander.clone()], 2048).map(|f| f.w), Some(0.25));
        // of two people about as large, the one facing the camera is judged
        let fellow = face(0.6, 0.2, 0.22, 0.3);
        assert_eq!(main_face(&[portrait, bystander, fellow], 2048).map(|f| f.w), Some(0.22));
    }

    #[test]
    fn tilted_faces_have_a_distinct_no_verdict_reason() {
        let mut tilted = face(0.3, 0.2, 0.4, 0.5);
        tilted.lm[1].1 += 0.3;
        let roll = det::roll_degrees(&tilted, 2000, 1500);
        assert!(roll > MAX_TILT && roll < 180.0 - MAX_TILT, "roll was {roll}");
        assert!(!judgeable(&tilted, 2000, 1500, Sensitivity::Obvious));
    }

    #[test]
    fn either_closed_eye_closes_and_a_disagreeing_eye_is_not_read() {
        // both open; one shut and one open; both shut; one eye whose crops disagree is left out, the other decides
        assert_eq!(closed_by_rule(Some(&[0.9, 0.95, 0.9]), Some(&[0.8, 0.85, 0.9]), Sensitivity::Obvious).map(|r| r.1), Some(false));
        assert_eq!(closed_by_rule(Some(&[0.01, 0.0, 0.02]), Some(&[0.9, 0.95, 0.9]), Sensitivity::Obvious).map(|r| r.1), Some(true), "one shut eye is enough");
        assert_eq!(closed_by_rule(Some(&[0.02, 0.01, 0.0]), Some(&[0.03, 0.0, 0.01]), Sensitivity::Obvious).map(|r| r.1), Some(true));
        assert_eq!(closed_by_rule(Some(&[0.99, 0.72, 0.20]), Some(&[0.9, 0.9, 0.9]), Sensitivity::Obvious).map(|r| r.1), Some(false), "disagreeing crops: that eye is not read");
        assert_eq!(closed_by_rule(Some(&[0.99, 0.2, 0.0]), None, Sensitivity::Obvious), None, "no eye could be read");
        // a half-open eye (0.2 to 0.4) is not closed
        assert_eq!(closed_by_rule(Some(&[0.3, 0.3, 0.3]), Some(&[0.9, 0.9, 0.9]), Sensitivity::Obvious).map(|r| r.1), Some(false));
    }

    #[test]
    fn looking_down_takes_one_shut_looking_crop_and_a_less_frontal_face() {
        // an eye mid-lid: the mean is 0.2 (kept by Obvious) but one crop is shut
        let down = closed_by_rule(Some(&[0.25, 0.016, 0.34]), Some(&[0.9, 0.9, 0.9]), Sensitivity::LookingDown);
        assert_eq!(down.map(|r| r.1), Some(true));
        assert_eq!(closed_by_rule(Some(&[0.25, 0.016, 0.34]), Some(&[0.9, 0.9, 0.9]), Sensitivity::Obvious).map(|r| r.1), Some(false));
        // open eyes stay open at either level
        assert_eq!(closed_by_rule(Some(&[0.9, 0.95, 0.9]), Some(&[0.8, 0.85, 0.9]), Sensitivity::LookingDown).map(|r| r.1), Some(false));
        // a face of 0.6 is judged only at the looking-down level
        let mut slightly_turned = face(0.3, 0.2, 0.4, 0.5);
        slightly_turned.lm[2].0 += 0.05;
        let fr = det::frontal_score(&slightly_turned);
        assert!((MIN_FRONTAL_DOWN..MIN_FRONTAL).contains(&fr), "frontal {fr}");
        assert!(!judgeable(&slightly_turned, 2000, 1500, Sensitivity::Obvious));
        assert!(judgeable(&slightly_turned, 2000, 1500, Sensitivity::LookingDown));
    }

    #[test]
    fn a_small_or_turned_face_gets_no_verdict() {
        let big = face(0.3, 0.2, 0.4, 0.5);
        assert!(judgeable(&big, 2000, 1500, Sensitivity::Obvious));
        assert!(!judgeable(&face(0.3, 0.2, 0.06, 0.08), 2000, 1500, Sensitivity::Obvious), "under 150 px wide");
        let mut turned = big.clone();
        turned.lm[2].0 += 0.2; // the nose far from the eyes' middle: a profile
        assert!(!judgeable(&turned, 2000, 1500, Sensitivity::Obvious));
        let mut tilted = big.clone();
        tilted.lm[1].1 += 0.3;
        assert!(!judgeable(&tilted, 2000, 1500, Sensitivity::Obvious), "the eye line is tilted");
    }

    /// Runs the real check over a folder of photos (read only) and prints what it found for each file name.
    ///   IMMAGE_FACES_ROOT=<pack folder> IMMAGE_EYES_ROOT=<folder with models/ocec_s.onnx> IMMAGE_TEST_ENGINE=<engine>
    ///   IMMAGE_TEST_ORT=<libonnxruntime.so> IMMAGE_TEST_PHOTOS=<folder> [IMMAGE_FACES_LIMIT=40]
    ///   cargo test opt_in_real_closed_eyes -- --ignored --nocapture
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs the Faces and eye models, the built engine, ONNX Runtime and photos"]
    fn opt_in_real_closed_eyes() {
        use crate::faces_models as fm;
        let var = |k: &str| std::path::PathBuf::from(std::env::var_os(k).unwrap_or_else(|| panic!("set {k}")));
        let (faces_root, eyes_root, engine_path, ort, photos) = (var("IMMAGE_FACES_ROOT"), var("IMMAGE_EYES_ROOT"), var("IMMAGE_TEST_ENGINE"), var("IMMAGE_TEST_ORT"), var("IMMAGE_TEST_PHOTOS"));
        let limit: usize = std::env::var("IMMAGE_FACES_LIMIT").ok().and_then(|v| v.parse().ok()).unwrap_or(40);
        let temp = tempfile::tempdir().unwrap();
        let runtime = temp.path().join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        fm::write_manifests(&faces_root, &[("detector", "immage-yunet"), ("recognizer", "immage-sface")]).unwrap();
        fm::write_manifests(&eyes_root, &[("eyes", "immage-ocec")]).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let wrapper = runtime.join("engine-with-test-ort");
        std::fs::write(&wrapper, format!("#!/bin/sh\nexec '{}' \"$@\" --conf 'plugins/ai/ort_library_path={}'\n", engine_path.display(), ort.display())).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
        let engine = crate::engine::Engine::spawn(&wrapper, &runtime, &runtime).expect("start the isolated engine");
        let tagged = engine.tagged();
        let mut files: Vec<std::path::PathBuf> = crate::faces_service::photos_under(&photos, 20000, false, &|_| false)
            .into_iter().filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg"))).collect();
        let step = (files.len() / limit.max(1)).max(1);
        files = files.into_iter().step_by(step).take(limit).collect();
        // one named photo, with the detail of why: IMMAGE_TEST_ONLY=_DSC1112,_DSC1167 (comma separated, JPG only)
        if let Ok(only) = std::env::var("IMMAGE_TEST_ONLY") {
            files = crate::faces_service::photos_under(&photos, 20000, false, &|_| false).into_iter().filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("jpg")) && p.file_stem().is_some_and(|n| only.split(',').any(|o| n.to_string_lossy() == o))).collect();
            for p in &files {
                let Some(pic) = crate::analysis_image::picture_at(p, 2048) else { println!("detail: {}: no picture", p.display()); continue };
                let (faces, _) = crate::faces_service::detect_faces(&tagged, &runtime, &faces_root, &pic.rgb, false).unwrap();
                println!("detail: {} picture {}x{} faces {}", p.file_name().unwrap().to_string_lossy(), pic.rgb.width(), pic.rgb.height(), faces.len());
                for f in &faces {
                    let (w, h) = (pic.rgb.width(), pic.rgb.height());
                    let right = eye_crops(&tagged, &runtime, &eyes_root, &pic.rgb, f, true).unwrap();
                    let left = eye_crops(&tagged, &runtime, &eyes_root, &pic.rgb, f, false).unwrap();
                    println!("detail:   face {:.0}px wide score {:.2} frontal {:.2} roll {:.0} judgeable {} main {} right {:?} left {:?} -> {:?}", f.w * w as f32, f.score, det::frontal_score(f), det::roll_degrees(f, w, h), judgeable(f, w, h, Sensitivity::Obvious),
                        main_face(&faces, w).is_some_and(|m| std::ptr::eq(m, f)), right, left, decide([right.as_deref(), left.as_deref()]));
                }
            }
            return;
        }
        let (mut none, mut open, mut closed) = (0, 0, 0);
        for p in &files {
            let Some(pic) = crate::analysis_image::picture_at(p, 2048) else { continue };
            let name = p.file_name().unwrap().to_string_lossy().to_string();
            let t0 = std::time::Instant::now();
            let verdict = main_face_reading(&tagged, &runtime, &faces_root, &eyes_root, &pic.rgb, if std::env::var_os("IMMAGE_EYES_DOWN").is_some() { Sensitivity::LookingDown } else { Sensitivity::Obvious }).expect("the check runs");
            match verdict {
                Some(r) => println!("closed eyes: {name}: {} worse {:.3} frontal {:.2} ({} ms)", if r.closed { "CLOSED" } else { "open" }, r.worse, r.frontal, t0.elapsed().as_millis()),
                None => println!("closed eyes: {name}: no verdict ({} ms)", t0.elapsed().as_millis()),
            }
            match verdict { Some(r) if r.closed => closed += 1, Some(_) => open += 1, None => none += 1 }
        }
        println!("closed eyes: photos {}, open {open}, closed {closed}, no verdict {none}", files.len());
        assert!(open + closed > 0, "at least one photo had a judgeable face");
    }

    /// Scores a labeled eye-state dataset with the real pipeline and writes one CSV line per image:
    /// `class,file,faces,main_px,frontal,roll,judgeable,worse,label,right,left` (right and left are the space-separated open probabilities of each eye's three crops) (the eye model's output for the main face even
    /// when the face is too small or turned to be judged in a cull, so a threshold can be chosen offline).
    ///   IMMAGE_DATASET_DIRS="closed=<dir>;open=<dir>" IMMAGE_DATASET_OUT=<csv> IMMAGE_DATASET_SCALE=1 [IMMAGE_DATASET_LIMIT=300]
    ///   plus the variables of opt_in_real_closed_eyes
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs the Faces and eye models, the built engine, ONNX Runtime and a labeled dataset"]
    fn opt_in_eye_dataset() {
        use crate::faces_models as fm;
        let var = |k: &str| std::path::PathBuf::from(std::env::var_os(k).unwrap_or_else(|| panic!("set {k}")));
        let (faces_root, eyes_root, engine_path, ort) = (var("IMMAGE_FACES_ROOT"), var("IMMAGE_EYES_ROOT"), var("IMMAGE_TEST_ENGINE"), var("IMMAGE_TEST_ORT"));
        let dirs = std::env::var("IMMAGE_DATASET_DIRS").expect("set IMMAGE_DATASET_DIRS");
        let out_path = var("IMMAGE_DATASET_OUT");
        let scale: u32 = std::env::var("IMMAGE_DATASET_SCALE").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
        let limit: usize = std::env::var("IMMAGE_DATASET_LIMIT").ok().and_then(|v| v.parse().ok()).unwrap_or(usize::MAX);
        let temp = tempfile::tempdir().unwrap();
        let runtime = temp.path().join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        fm::write_manifests(&faces_root, &[("detector", "immage-yunet"), ("recognizer", "immage-sface")]).unwrap();
        fm::write_manifests(&eyes_root, &[("eyes", "immage-ocec")]).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let wrapper = runtime.join("engine-with-test-ort");
        std::fs::write(&wrapper, format!("#!/bin/sh\nexec '{}' \"$@\" --conf 'plugins/ai/ort_library_path={}'\n", engine_path.display(), ort.display())).unwrap();
        std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o700)).unwrap();
        let engine = crate::engine::Engine::spawn(&wrapper, &runtime, &runtime).expect("start the isolated engine");
        let tagged = engine.tagged();
        let mut csv = String::new();
        for part in dirs.split(';') {
            let (class, dir) = part.split_once('=').expect("class=dir");
            let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(dir).unwrap().filter_map(|e| e.ok()).map(|e| e.path())
                .filter(|p| p.extension().is_some_and(|e| ["jpg", "jpeg", "png", "bmp"].iter().any(|x| e.eq_ignore_ascii_case(x)))).collect();
            files.sort();
            let step = (files.len() / limit.min(files.len()).max(1)).max(1);
            for p in files.into_iter().step_by(step).take(limit) {
                let Ok(img) = image::open(&p) else { continue };
                let mut rgb = img.to_rgb8();
                if scale > 1 {
                    rgb = image::imageops::resize(&rgb, rgb.width() * scale, rgb.height() * scale, image::imageops::FilterType::Lanczos3);
                }
                let name = p.file_name().unwrap().to_string_lossy().to_string();
                let (faces, _) = match crate::faces_service::detect_faces(&tagged, &runtime, &faces_root, &rgb, false) { Ok(f) => f, Err(e) => panic!("{name}: {e}") };
                let (w, h) = (rgb.width(), rgb.height());
                let Some(face) = main_face(&faces, w) else { csv += &format!("{class},{name},0,,,,,,,,\n"); continue };
                let right = eye_crops(&tagged, &runtime, &eyes_root, &rgb, face, true).ok().flatten();
                let left = eye_crops(&tagged, &runtime, &eyes_root, &rgb, face, false).ok().flatten();
                let crops = |c: &Option<Vec<f32>>| c.as_ref().map_or(String::new(), |v| v.iter().map(|p| format!("{p:.4}")).collect::<Vec<_>>().join(" "));
                let verdict = decide([right.as_deref(), left.as_deref()]);
                csv += &format!("{class},{name},{},{:.0},{:.2},{:.0},{},{},{},{},{}\n", faces.len(), face.w * w as f32, det::frontal_score(face), det::roll_degrees(face, w, h), judgeable(face, w, h, Sensitivity::Obvious),
                    verdict.map_or(String::new(), |v| format!("{:.4}", v.0)), verdict.map_or("none", |v| v.1.as_str()), crops(&right), crops(&left));
            }
        }
        std::fs::write(&out_path, csv).unwrap();
    }
}
