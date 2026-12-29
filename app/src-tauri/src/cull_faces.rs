// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Faces for Auto Cull's focus check. A photo of people is in focus when its faces are, so the faces are the
//! subject: YuNet (the one in the Faces model pack, see `faces_models`) finds them,
//! and their region goes through the same crispness measure as a subject mask (`cull_subject`). A photo with no
//! face goes on to the subject mask. YuNet is 233 KB and takes a fraction of a second on the CPU, where the
//! subject model takes seconds, so the faces are asked first.
//!
//! The graph runs in the engine (engine/faces.c, through `faces_models::run`); everything
//! around it, the letterbox, the decoding and the mask, is here, where it is unit tested.
use crate::engine::Tagged;
use image::{imageops::FilterType, RgbImage};
use std::path::Path;

const DET_EDGE: u32 = 640;
const DET_SCORE: f32 = 0.65;
const NMS_IOU: f32 = 0.30;
const MIN_BOX_PX: f32 = 16.0;
const MIN_ASPECT: f32 = 0.30;
const MAX_ASPECT: f32 = 1.90;
const MIN_EYE_FRACTION: f32 = 0.07;
const STRIDES: [u32; 3] = [8, 16, 32];

/// A face counts as a subject when it is at least this share of the largest face's area: a group of people
/// is judged on all of them, a passer-by in the background is not.
pub const FELLOW_FACE: f32 = 0.5;
/// The face box includes forehead, hair and neck margin; the ellipse inside it keeps to skin and features.
const INNER: f32 = 0.85;

/// A detected face; every coordinate is normalized to the picture (0..1, top-left origin).
#[derive(Clone, Debug, PartialEq)]
pub struct Face {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub score: f32,
    /// right eye, left eye (of the person, so the image-left one first), nose, right mouth corner, left mouth corner
    pub lm: [(f32, f32); 5],
}

/// How the picture sits in the 640 px square.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Letterbox {
    scale: f32,
    off_x: u32,
    off_y: u32,
    w: u32,
    h: u32,
}

fn letterbox_for(w: u32, h: u32) -> Letterbox {
    let scale = (DET_EDGE as f32 / w as f32).min(DET_EDGE as f32 / h as f32);
    let nw = ((w as f32 * scale).round() as u32).clamp(1, DET_EDGE);
    let nh = ((h as f32 * scale).round() as u32).clamp(1, DET_EDGE);
    Letterbox { scale, off_x: (DET_EDGE - nw) / 2, off_y: (DET_EDGE - nh) / 2, w: nw, h: nh }
}

/// The YuNet input: 1x3x640x640, BGR, raw 0..255, the picture scaled to fit and centred on zeros.
fn detector_input(img: &RgbImage) -> (Vec<f32>, Letterbox) {
    let lb = letterbox_for(img.width(), img.height());
    let small = image::imageops::resize(img, lb.w, lb.h, FilterType::Triangle);
    let plane = (DET_EDGE * DET_EDGE) as usize;
    let mut out = vec![0f32; 3 * plane];
    for (x, y, p) in small.enumerate_pixels() {
        let i = ((y + lb.off_y) * DET_EDGE + x + lb.off_x) as usize;
        out[i] = f32::from(p[2]);
        out[plane + i] = f32::from(p[1]);
        out[2 * plane + i] = f32::from(p[0]);
    }
    (out, lb)
}

/// The twelve YuNet outputs by name (cls_8 ... kps_32), each flat.
struct DetOutputs<'a> {
    cls: [&'a [f32]; 3],
    obj: [&'a [f32]; 3],
    bbox: [&'a [f32]; 3],
    kps: [&'a [f32]; 3],
}

/// Decodes the three feature maps into boxes of the original picture (before NMS and filters).
fn decode(out: &DetOutputs, lb: &Letterbox, img_w: u32, img_h: u32, min_score: f32) -> Vec<Face> {
    let mut faces = Vec::new();
    for (level, &stride) in STRIDES.iter().enumerate() {
        let cols = DET_EDGE / stride;
        let n = (cols * cols) as usize;
        if out.cls[level].len() < n || out.obj[level].len() < n || out.bbox[level].len() < 4 * n || out.kps[level].len() < 10 * n {
            return Vec::new();
        }
        for idx in 0..n {
            let cls = out.cls[level][idx].clamp(0.0, 1.0);
            let obj = out.obj[level][idx].clamp(0.0, 1.0);
            let score = (cls * obj).sqrt();
            if score < min_score {
                continue;
            }
            let (r, c) = ((idx as u32 / cols) as f32, (idx as u32 % cols) as f32);
            let s = stride as f32;
            let b = &out.bbox[level][idx * 4..idx * 4 + 4];
            let (cx, cy) = ((c + b[0]) * s, (r + b[1]) * s);
            let (bw, bh) = (b[2].exp() * s, b[3].exp() * s);
            let un = |x: f32, y: f32| ((x - lb.off_x as f32) / lb.scale / img_w as f32, (y - lb.off_y as f32) / lb.scale / img_h as f32);
            let (x0, y0) = un(cx - bw / 2.0, cy - bh / 2.0);
            let (x1, y1) = un(cx + bw / 2.0, cy + bh / 2.0);
            let k = &out.kps[level][idx * 10..idx * 10 + 10];
            let mut lm = [(0f32, 0f32); 5];
            for (i, p) in lm.iter_mut().enumerate() {
                *p = un((k[2 * i] + c) * s, (k[2 * i + 1] + r) * s);
            }
            faces.push(Face { x: x0, y: y0, w: x1 - x0, h: y1 - y0, score, lm });
        }
    }
    faces
}

fn iou(a: &Face, b: &Face) -> f32 {
    let (ax1, ay1, bx1, by1) = (a.x + a.w, a.y + a.h, b.x + b.w, b.y + b.h);
    let iw = (ax1.min(bx1) - a.x.max(b.x)).max(0.0);
    let ih = (ay1.min(by1) - a.y.max(b.y)).max(0.0);
    let inter = iw * ih;
    let union = a.w * a.h + b.w * b.h - inter;
    if union <= 0.0 {
        0.0
    } else {
        inter / union
    }
}

/// Greedy non-maximum suppression: highest score first, a box survives when its IoU with every kept one is below `NMS_IOU`.
fn nms(mut faces: Vec<Face>) -> Vec<Face> {
    faces.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept: Vec<Face> = Vec::new();
    for f in faces {
        if kept.iter().all(|k| iou(k, &f) < NMS_IOU) {
            kept.push(f);
        }
    }
    kept
}

fn eye_distance_px(f: &Face, img_w: u32, img_h: u32) -> f32 {
    let (dx, dy) = ((f.lm[1].0 - f.lm[0].0) * img_w as f32, (f.lm[1].1 - f.lm[0].1) * img_h as f32);
    dx.hypot(dy)
}

/// Drops boxes that are too small, too thin or too wide, or whose eyes are too close together for the box.
fn valid(f: &Face, img_w: u32, img_h: u32) -> bool {
    let (w, h) = (f.w * img_w as f32, f.h * img_h as f32);
    if !(w.is_finite() && h.is_finite()) || w < MIN_BOX_PX || h < MIN_BOX_PX {
        return false;
    }
    let aspect = w / h;
    if !(MIN_ASPECT..=MAX_ASPECT).contains(&aspect) {
        return false;
    }
    eye_distance_px(f, img_w, img_h) >= MIN_EYE_FRACTION * w
}

/// Decode, suppress, filter, clamp to the picture: the faces of one YuNet run.
fn faces_from_outputs(out: &DetOutputs, lb: &Letterbox, img_w: u32, img_h: u32) -> Vec<Face> {
    nms(decode(out, lb, img_w, img_h, DET_SCORE))
        .into_iter()
        .filter(|f| valid(f, img_w, img_h))
        .map(|mut f| {
            let (x1, y1) = ((f.x + f.w).min(1.0), (f.y + f.h).min(1.0));
            f.x = f.x.max(0.0);
            f.y = f.y.max(0.0);
            f.w = x1 - f.x;
            f.h = y1 - f.y;
            f
        })
        .filter(|f| f.w > 0.0 && f.h > 0.0)
        .collect()
}

/// The faces that stand for the picture's subject: the largest, and those at least `FELLOW_FACE` of its area.
fn subject_faces(faces: &[Face], img_w: u32, img_h: u32) -> Vec<&Face> {
    let area = |f: &Face| f.w * img_w as f32 * f.h * img_h as f32;
    let biggest = faces.iter().map(area).fold(0.0f32, f32::max);
    faces.iter().filter(|f| biggest > 0.0 && area(f) >= FELLOW_FACE * biggest).collect()
}

/// A subject mask in the shape `cull_subject::measure_subject` takes: 255 inside an ellipse in each subject
/// face's box, one byte per pixel of a `w` x `h` picture. None when no face is a subject.
pub fn face_mask(faces: &[Face], w: u32, h: u32) -> Option<Vec<u8>> {
    let chosen = subject_faces(faces, w, h);
    if chosen.is_empty() || w == 0 || h == 0 {
        return None;
    }
    let (wf, hf) = (w as f32, h as f32);
    let mut mask = vec![0u8; w as usize * h as usize];
    for f in chosen {
        let (cx, cy) = ((f.x + f.w / 2.0) * wf, (f.y + f.h / 2.0) * hf);
        let (rx, ry) = (f.w * wf / 2.0 * INNER, f.h * hf / 2.0 * INNER);
        if rx < 1.0 || ry < 1.0 {
            continue;
        }
        let (x0, x1) = (((cx - rx).floor().max(0.0)) as u32, ((cx + rx).ceil().min(wf - 1.0)) as u32);
        let (y0, y1) = (((cy - ry).floor().max(0.0)) as u32, ((cy + ry).ceil().min(hf - 1.0)) as u32);
        for y in y0..=y1 {
            let dy = (y as f32 + 0.5 - cy) / ry;
            for x in x0..=x1 {
                let dx = (x as f32 + 0.5 - cx) / rx;
                if dx * dx + dy * dy <= 1.0 {
                    mask[(y * w + x) as usize] = 255;
                }
            }
        }
    }
    mask.iter().any(|&v| v != 0).then_some(mask)
}

// ---- the engine call ------------------------------------------------------------

/// The faces of a decoded preview, through the engine's face worker and the Faces pack's own YuNet: `root` is
/// the pack's folder (`faces_models::Models::package`, which never downloads), and the graph is run by the same
/// `faces_models::run` as Faces uses.
pub fn detect(tagged: &Tagged, runtime: &Path, root: &Path, image: &RgbImage) -> Result<Vec<Face>, String> {
    let (input, lb) = detector_input(image);
    let (outputs, _ms) = crate::faces_models::run(tagged, runtime, root, crate::faces_models::Model::Detector, &[1, 3, DET_EDGE as usize, DET_EDGE as usize], &input)?;
    let get = |prefix: &str| -> Result<[&[f32]; 3], String> {
        let mut a = [&[][..]; 3];
        for (i, s) in STRIDES.iter().enumerate() {
            let name = format!("{prefix}_{s}");
            a[i] = outputs.iter().find(|t| t.name == name).map(|t| t.data.as_slice()).ok_or_else(|| format!("YuNet output {name} is missing"))?;
        }
        Ok(a)
    };
    let det = DetOutputs { cls: get("cls")?, obj: get("obj")?, bbox: get("bbox")?, kps: get("kps")? };
    Ok(faces_from_outputs(&det, &lb, image.width(), image.height()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face(x: f32, y: f32, w: f32, h: f32) -> Face {
        let eye = |dx: f32| (x + w * dx, y + h * 0.38);
        Face { x, y, w, h, score: 0.9, lm: [eye(0.3), eye(0.7), (x + w * 0.5, y + h * 0.58), (x + w * 0.35, y + h * 0.78), (x + w * 0.65, y + h * 0.78)] }
    }

    #[test]
    fn the_letterbox_centres_a_wide_picture_and_undoes_itself() {
        let lb = letterbox_for(1600, 800);
        assert_eq!((lb.w, lb.h, lb.off_x, lb.off_y), (640, 320, 0, 160));
        let lb = letterbox_for(800, 1600);
        assert_eq!((lb.w, lb.h, lb.off_x, lb.off_y), (320, 640, 160, 0));
    }

    #[test]
    fn the_input_is_bgr_in_a_640_square() {
        let img = RgbImage::from_pixel(64, 64, image::Rgb([10, 20, 30]));
        let (t, lb) = detector_input(&img);
        let plane = (DET_EDGE * DET_EDGE) as usize;
        assert_eq!(t.len(), 3 * plane);
        let i = ((lb.off_y + 5) * DET_EDGE + lb.off_x + 5) as usize;
        assert_eq!((t[i], t[plane + i], t[2 * plane + i]), (30.0, 20.0, 10.0));
        // a wide picture leaves bars of zeros above and below
        let (t, lb) = detector_input(&RgbImage::from_pixel(128, 64, image::Rgb([10, 20, 30])));
        assert_eq!((t[0], lb.off_y), (0.0, 160));
    }

    /// one strong cell on the stride-8 map, everything else empty
    fn outputs_with_one_face(cell: usize) -> [Vec<Vec<f32>>; 4] {
        let sizes = [(80 * 80, 1), (40 * 40, 1), (20 * 20, 1)];
        let mut cls: Vec<Vec<f32>> = sizes.iter().map(|&(n, _)| vec![0.0; n]).collect();
        let obj = cls.clone();
        let mut obj = obj;
        let mut bbox: Vec<Vec<f32>> = sizes.iter().map(|&(n, _)| vec![0.0; 4 * n]).collect();
        let mut kps: Vec<Vec<f32>> = sizes.iter().map(|&(n, _)| vec![0.0; 10 * n]).collect();
        cls[0][cell] = 0.95;
        obj[0][cell] = 0.95;
        // a box 8 * e^2 px (about 59 px) wide and tall, centred at the cell's centre
        bbox[0][cell * 4 + 2] = 2.0;
        bbox[0][cell * 4 + 3] = 2.0;
        // landmarks: eyes either side of the centre, nose below, mouth lower
        let k = &mut kps[0][cell * 10..cell * 10 + 10];
        k.copy_from_slice(&[-2.0, -1.0, 2.0, -1.0, 0.0, 1.0, -1.5, 2.5, 1.5, 2.5]);
        [cls, obj, bbox, kps]
    }

    #[test]
    fn a_strong_cell_decodes_to_one_valid_face_in_picture_coordinates() {
        // cell (row 40, column 40) of the 80 x 80 map: the middle of the square
        let [cls, obj, bbox, kps] = outputs_with_one_face(40 * 80 + 40);
        let det = DetOutputs {
            cls: [&cls[0], &cls[1], &cls[2]],
            obj: [&obj[0], &obj[1], &obj[2]],
            bbox: [&bbox[0], &bbox[1], &bbox[2]],
            kps: [&kps[0], &kps[1], &kps[2]],
        };
        let lb = letterbox_for(1000, 1000);
        let faces = faces_from_outputs(&det, &lb, 1000, 1000);
        assert_eq!(faces.len(), 1);
        let f = &faces[0];
        assert!((f.x + f.w / 2.0 - 0.5).abs() < 0.02 && (f.y + f.h / 2.0 - 0.5).abs() < 0.02, "{f:?}");
        assert!((f.w - 0.092).abs() < 0.01, "{f:?}");
        assert!(f.lm[0].0 < f.lm[1].0, "the image-left eye comes first");
    }

    #[test]
    fn a_weak_cell_is_not_a_face() {
        let [mut cls, obj, bbox, kps] = outputs_with_one_face(100);
        cls[0][100] = 0.3;
        let det = DetOutputs {
            cls: [&cls[0], &cls[1], &cls[2]],
            obj: [&obj[0], &obj[1], &obj[2]],
            bbox: [&bbox[0], &bbox[1], &bbox[2]],
            kps: [&kps[0], &kps[1], &kps[2]],
        };
        assert!(faces_from_outputs(&det, &letterbox_for(800, 600), 800, 600).is_empty());
    }

    #[test]
    fn decode_rejects_short_outputs_without_panicking() {
        let [cls, obj, bbox, kps] = outputs_with_one_face(40 * 80 + 40);
        let lb = letterbox_for(1000, 1000);
        let short_cases = [
            DetOutputs { cls: [&cls[0][..10], &cls[1], &cls[2]], obj: [&obj[0], &obj[1], &obj[2]], bbox: [&bbox[0], &bbox[1], &bbox[2]], kps: [&kps[0], &kps[1], &kps[2]] },
            DetOutputs { cls: [&cls[0], &cls[1], &cls[2]], obj: [&obj[0], &obj[1][..5], &obj[2]], bbox: [&bbox[0], &bbox[1], &bbox[2]], kps: [&kps[0], &kps[1], &kps[2]] },
            DetOutputs { cls: [&cls[0], &cls[1], &cls[2]], obj: [&obj[0], &obj[1], &obj[2]], bbox: [&bbox[0], &bbox[1], &bbox[2][..10]], kps: [&kps[0], &kps[1], &kps[2]] },
            DetOutputs { cls: [&cls[0], &cls[1], &cls[2]], obj: [&obj[0], &obj[1], &obj[2]], bbox: [&bbox[0], &bbox[1], &bbox[2]], kps: [&kps[0][..20], &kps[1], &kps[2]] },
        ];
        for det in &short_cases {
            assert!(faces_from_outputs(det, &lb, 1000, 1000).is_empty());
        }
    }

    #[test]
    fn overlapping_boxes_keep_the_best() {
        let mut a = face(0.30, 0.30, 0.20, 0.20);
        let mut b = face(0.31, 0.31, 0.20, 0.20);
        a.score = 0.7;
        b.score = 0.9;
        let far = face(0.70, 0.30, 0.20, 0.20);
        let kept = nms(vec![a, b.clone(), far]);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0], b);
    }

    #[test]
    fn tiny_and_squashed_boxes_are_dropped() {
        assert!(valid(&face(0.4, 0.4, 0.2, 0.2), 1000, 1000));
        assert!(!valid(&face(0.4, 0.4, 0.01, 0.01), 1000, 1000), "10 px");
        assert!(!valid(&face(0.4, 0.4, 0.4, 0.05), 1000, 1000), "far too wide");
    }

    #[test]
    fn the_mask_is_an_ellipse_inside_the_box() {
        let f = face(0.25, 0.25, 0.5, 0.5);
        let mask = face_mask(&[f], 200, 200).unwrap();
        let at = |x: usize, y: usize| mask[y * 200 + x];
        assert_eq!(at(100, 100), 255, "the middle");
        assert_eq!(at(52, 52), 0, "the corner of the box is outside the ellipse");
        assert_eq!(at(10, 10), 0, "outside the box");
        let share = mask.iter().filter(|&&v| v == 255).count() as f64 / 40_000.0;
        // pi/4 of the box (0.25 of the frame), shrunk by INNER on both axes
        assert!((share - 0.25 * std::f64::consts::FRAC_PI_4 * f64::from(INNER * INNER)).abs() < 0.01, "{share}");
    }

    #[test]
    fn a_group_counts_the_faces_near_the_largest_and_not_a_distant_one() {
        let big = face(0.10, 0.20, 0.30, 0.30);
        let fellow = face(0.55, 0.22, 0.26, 0.26);
        let far = face(0.90, 0.05, 0.05, 0.05);
        let all = [big.clone(), fellow.clone(), far];
        let chosen = subject_faces(&all, 1000, 1000);
        assert_eq!(chosen.len(), 2);
        assert!(chosen.contains(&&big) && chosen.contains(&&fellow));
    }

    #[test]
    fn no_faces_no_mask() {
        assert!(face_mask(&[], 100, 100).is_none());
    }
}
