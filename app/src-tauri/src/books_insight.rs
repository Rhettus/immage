// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! What a book knows about one photo: how sharp it is, how it is exposed,
//! where its subject is and whether that subject can be seen against what is
//! round it. Pure: a decoded analysis preview (and the subject mask, when the
//! subject finder ran) in, an `Insight` out. The numbers are cull_measure.rs's
//! and cull_subject.rs's, so a book judges a photo as Auto Cull does; what is
//! new here is brightness and the subject's visibility, which a cull does not
//! need and a page does: a dark bird on a dark blue sky is sharp and well
//! exposed by a cull's measures, and still prints as a dark rectangle.
//!
//! Also the cache of insights (`Cache`), kept under the runtime folder so a
//! second book from the same folder is quick and Eligible photos can list a
//! folder without measuring it again.

use crate::cull_measure::FrameReading;
use crate::cull_subject::SubjectReading;
use image::RgbImage;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The version of the measures. An insight of another version is measured again.
pub const VERSION: u32 = 3;

/// A photo as a book judges it. Every number is from the photo's analysis
/// preview (about 1024 pixels on the long side), as the photo was shot (its
/// edits are not applied), which is why `aspect` is kept: a subject box is
/// used only while the photo's edited shape is the same.
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq, Default)]
#[serde(rename = "BookInsight")]
pub struct Insight {
    #[serde(default)]
    pub v: u32,
    /// cull_measure.rs's merit, 0..1
    #[specta(type = serde_json::Number)]
    pub merit: f32,
    /// whole-frame crispness, and that of the frame's sharpest tenth
    #[specta(type = serde_json::Number)]
    pub crispness: f32,
    #[specta(type = serde_json::Number)]
    pub peak: f32,
    /// tonal health, 0..1, 1 meaning nothing clipped
    #[specta(type = serde_json::Number)]
    pub tone: f32,
    /// mean lightness, 0 (black) .. 1 (white), CIE L* / 100
    #[specta(type = serde_json::Number)]
    pub brightness: f32,
    /// the share of the frame that is near black, and near white
    #[specta(type = serde_json::Number)]
    pub dark: f32,
    #[specta(type = serde_json::Number)]
    pub light: f32,
    /// the subject finder ran (faces, then the subject mask), whatever it found
    #[serde(default)]
    pub looked: bool,
    /// the subject's box in the photo's own frame, 0..1: x, y, width, height
    #[serde(default)]
    #[specta(type = Option<[serde_json::Number; 4]>)]
    pub subject: Option<[f32; 4]>,
    /// the subject is faces
    #[serde(default)]
    pub face: bool,
    #[serde(default)]
    #[specta(type = Option<serde_json::Number>)]
    pub subject_share: Option<f32>,
    /// the subject's crispness on the scale of `crispness`
    #[serde(default)]
    #[specta(type = Option<serde_json::Number>)]
    pub subject_crispness: Option<f32>,
    /// how well the subject stands out from what is round it, 0..1 (`visibility`)
    #[serde(default)]
    #[specta(type = Option<serde_json::Number>)]
    pub visibility: Option<f32>,
    /// the subject's own mean lightness, 0..1
    #[serde(default)]
    #[specta(type = Option<serde_json::Number>)]
    pub subject_light: Option<f32>,
    /// capture time as wall-clock seconds read as UTC (cull_cmds.rs `parse_capture`)
    #[serde(default)]
    pub captured: Option<i64>,
    /// cull_measure.rs's fingerprint, as text
    #[serde(default)]
    pub look: String,
    /// width / height of the preview measured
    #[serde(default)]
    #[specta(type = serde_json::Number)]
    pub aspect: f32,
    /// cull_features.rs's color layout (8x8 cells of mean R, G and B), as hex: tells
    /// two frames of one scene apart from two scenes better than `look` does where
    /// the frame is busy, as bare branches are (`scene_distance`)
    #[serde(default)]
    pub layout: String,
}

impl Insight {
    /// The parts of a cull reading a cull verdict reads, for cull_plan.rs `soft_verdict`.
    pub fn reading(&self) -> FrameReading {
        FrameReading {
            crispness: self.crispness as f64,
            peak_crispness: self.peak as f64,
            tone: self.tone as f64,
            merit: self.merit as f64,
            subject_crispness: self.subject_crispness.map(f64::from),
            subject_share: self.looked.then_some(self.subject_share.unwrap_or(0.0) as f64),
            look: self.look.clone(),
            ..FrameReading::default()
        }
    }

    /// The subject box, when it can be trusted for a photo of `aspect` as edited: a
    /// photo cropped since (another shape) has its subject somewhere else.
    pub fn subject_for(&self, aspect: f32) -> Option<[f32; 4]> {
        let same = self.aspect > 0.0 && aspect > 0.0 && ((self.aspect / aspect) - 1.0).abs() < 0.03;
        self.subject.filter(|_| same)
    }

    /// Keeps what the subject finder found in `old` (an earlier measure of the same
    /// file), so measuring again does not mean looking for the subject again.
    pub fn carry_subject(&mut self, old: &Insight) {
        if !old.looked || (old.aspect - self.aspect).abs() > 0.01 {
            return;
        }
        self.looked = true;
        self.subject = old.subject;
        self.face = old.face;
        self.subject_share = old.subject_share;
        self.subject_crispness = old.subject_crispness;
        self.visibility = old.visibility;
        self.subject_light = old.subject_light;
    }

    /// The subject's centre, or the middle of the frame.
    pub fn centre(&self, aspect: f32) -> [f32; 2] {
        self.subject_for(aspect).map(|s| [s[0] + s[2] / 2.0, s[1] + s[3] / 2.0]).unwrap_or([0.5, 0.5])
    }
}

/// sRGB 8-bit to linear light
fn linear_table() -> [f32; 256] {
    let mut t = [0f32; 256];
    for (i, v) in t.iter_mut().enumerate() {
        let c = i as f32 / 255.0;
        *v = if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) };
    }
    t
}

fn lab_f(t: f32) -> f32 {
    if t > 0.008856 { t.cbrt() } else { 7.787 * t + 16.0 / 116.0 }
}

/// CIE L*a*b* (D65) of an sRGB pixel.
fn lab(lin: &[f32; 256], p: &[u8]) -> [f32; 3] {
    let (r, g, b) = (lin[p[0] as usize], lin[p[1] as usize], lin[p[2] as usize]);
    let x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
    let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    let (fx, fy, fz) = (lab_f(x), lab_f(y), lab_f(z));
    [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
}

/// pixels sampled on a grid this many apart: plenty for means, a quarter of the work
const STRIDE: usize = 2;
/// L* at or below this is near black, at or above the other near white
const DARK_L: f32 = 12.0;
const LIGHT_L: f32 = 95.0;

/// The measures of a preview with no subject yet, from the cull's reading of it.
/// Where the frame is sharpest, as a stand-in subject box (x, y, width, height, 0..1)
/// until the subject finder looks (`looked`): the blocks round the crispest one that are
/// at least half as crisp. None when nothing stands out from the rest (a frame sharp all
/// over, or soft all over), or the region is most of the frame. A sharp bird on a soft
/// sky or a blurred background is the case it is for: the assistant's draft has no
/// subject finder, and an across spread needs to know where the bird is.
pub fn sharp_box(img: &RgbImage) -> Option<[f32; 4]> {
    const BLOCK: usize = 32;
    let (w, h) = (img.width() as usize, img.height() as usize);
    let (bw, bh) = (w / BLOCK, h / BLOCK);
    if bw < 4 || bh < 4 {
        return None;
    }
    let raw = img.as_raw();
    let luma = |x: usize, y: usize| {
        let i = (y * w + x) * 3;
        0.299 * raw[i] as f32 + 0.587 * raw[i + 1] as f32 + 0.114 * raw[i + 2] as f32
    };
    // mean absolute Laplacian of each block, every second pixel
    let mut energy = vec![0f32; bw * bh];
    for by in 0..bh {
        for bx in 0..bw {
            let (mut sum, mut n) = (0f32, 0u32);
            for y in (by * BLOCK + 1..((by + 1) * BLOCK).min(h - 1)).step_by(2) {
                for x in (bx * BLOCK + 1..((bx + 1) * BLOCK).min(w - 1)).step_by(2) {
                    let c = luma(x, y);
                    sum += (4.0 * c - luma(x - 1, y) - luma(x + 1, y) - luma(x, y - 1) - luma(x, y + 1)).abs();
                    n += 1;
                }
            }
            energy[by * bw + bx] = sum / n.max(1) as f32;
        }
    }
    let mut sorted = energy.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let median = sorted[sorted.len() / 2];
    let (top, &peak) = energy.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1))?;
    if peak < 2.5 * median.max(0.5) {
        return None;
    }
    // grow from the crispest block over its neighbours at least half as crisp
    let keep = peak * 0.5;
    let mut seen = vec![false; energy.len()];
    let mut todo = vec![top];
    seen[top] = true;
    let (mut x0, mut y0, mut x1, mut y1) = (bw, bh, 0, 0);
    while let Some(k) = todo.pop() {
        let (x, y) = (k % bw, k / bw);
        (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
        for (dx, dy) in [(-1i64, -1i64), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)] {
            let (nx, ny) = (x as i64 + dx, y as i64 + dy);
            if nx < 0 || ny < 0 || nx >= bw as i64 || ny >= bh as i64 {
                continue;
            }
            let j = ny as usize * bw + nx as usize;
            if !seen[j] && energy[j] >= keep {
                seen[j] = true;
                todo.push(j);
            }
        }
    }
    // a block's worth of room round it
    let (x0, y0) = (x0.saturating_sub(1), y0.saturating_sub(1));
    let (x1, y1) = ((x1 + 2).min(bw), (y1 + 2).min(bh));
    let b = [x0 as f32 / bw as f32, y0 as f32 / bh as f32, (x1 - x0) as f32 / bw as f32, (y1 - y0) as f32 / bh as f32];
    (b[2] * b[3] <= 0.45).then_some(b)
}

pub fn of_preview(img: &RgbImage, reading: &FrameReading, captured: Option<i64>) -> Insight {
    let (w, h) = (img.width() as usize, img.height() as usize);
    let lin = linear_table();
    let raw = img.as_raw();
    let (mut sum, mut dark, mut light, mut n) = (0f64, 0u64, 0u64, 0u64);
    for y in (0..h).step_by(STRIDE) {
        for x in (0..w).step_by(STRIDE) {
            let i = (y * w + x) * 3;
            let l = lab(&lin, &raw[i..i + 3])[0];
            sum += l as f64;
            dark += (l <= DARK_L) as u64;
            light += (l >= LIGHT_L) as u64;
            n += 1;
        }
    }
    let n = n.max(1) as f64;
    Insight {
        v: VERSION,
        merit: reading.merit as f32,
        crispness: reading.crispness as f32,
        peak: reading.peak_crispness as f32,
        tone: reading.tone as f32,
        brightness: (sum / n / 100.0) as f32,
        dark: (dark as f64 / n) as f32,
        light: (light as f64 / n) as f32,
        captured,
        look: reading.look.clone(),
        aspect: if h > 0 { w as f32 / h as f32 } else { 0.0 },
        layout: hex(&crate::cull_features::color_layout(img)),
        subject: sharp_box(img),
        ..Insight::default()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

/// How far apart two photos' pictures are, 0 (the same) to 1, by their color layouts;
/// None when either was measured without one.
pub fn scene_distance(a: &Insight, b: &Insight) -> Option<f64> {
    let (a, b) = (unhex(&a.layout)?, unhex(&b.layout)?);
    (a.len() == crate::cull_features::LAYOUT_LEN && b.len() == a.len()).then(|| crate::cull_features::layout_distance(&a, &b))
}

/// a mask value from which a pixel is surely the subject, and below which surely not
const SURE_IN: u8 = 160;
const SURE_OUT: u8 = 64;
/// the surroundings: what lies within this share of the subject's larger side round its box
const RING: f32 = 0.6;
/// a lightness difference (L*) that makes a subject plainly visible
const PLAIN_L: f32 = 30.0;

/// How well the subject stands out, 0..1, and its mean lightness, 0..1: the
/// color difference between the subject and what is round it, with the
/// color part weighed down in the dark (where print, and eyes, lose it). A
/// black bird on a pale sky scores high, as does a pale bird on dark leaves;
/// a black bird on a deep blue night-like sky scores low although its hue
/// differs, which is what it looks like on paper.
pub fn visibility(img: &RgbImage, mask: &[u8], bounds: [f32; 4]) -> Option<(f32, f32)> {
    let (w, h) = (img.width() as usize, img.height() as usize);
    if w == 0 || h == 0 || mask.len() != w * h {
        return None;
    }
    let lin = linear_table();
    let raw = img.as_raw();
    let side = bounds[2].max(bounds[3]) * RING;
    let x0 = (((bounds[0] - side) * w as f32).floor().max(0.0)) as usize;
    let y0 = (((bounds[1] - side) * h as f32).floor().max(0.0)) as usize;
    let x1 = (((bounds[0] + bounds[2] + side) * w as f32).ceil() as usize).min(w);
    let y1 = (((bounds[1] + bounds[3] + side) * h as f32).ceil() as usize).min(h);
    let (mut inside, mut around) = ([0f64; 3], [0f64; 3]);
    let (mut ni, mut na) = (0u64, 0u64);
    for y in (y0..y1).step_by(STRIDE) {
        for x in (x0..x1).step_by(STRIDE) {
            let m = mask[y * w + x];
            let i = (y * w + x) * 3;
            if m >= SURE_IN {
                let c = lab(&lin, &raw[i..i + 3]);
                (0..3).for_each(|k| inside[k] += c[k] as f64);
                ni += 1;
            } else if m < SURE_OUT {
                let c = lab(&lin, &raw[i..i + 3]);
                (0..3).for_each(|k| around[k] += c[k] as f64);
                na += 1;
            }
        }
    }
    if ni < 16 || na < 16 {
        return None;
    }
    let mi: Vec<f32> = inside.iter().map(|v| (v / ni as f64) as f32).collect();
    let ma: Vec<f32> = around.iter().map(|v| (v / na as f64) as f32).collect();
    let dl = (mi[0] - ma[0]).abs();
    let dc = ((mi[1] - ma[1]).powi(2) + (mi[2] - ma[2]).powi(2)).sqrt();
    // color tells things apart only where there is light to see it by
    let lit = (mi[0].max(ma[0]) / 50.0).clamp(0.0, 1.0);
    let score = (dl + 0.5 * dc * lit) / PLAIN_L;
    Some((score.clamp(0.0, 1.0), (mi[0] / 100.0).clamp(0.0, 1.0)))
}

/// Records what the subject finder showed. `mask` is the one it measured (faces
/// or the subject mask), the size of `img`.
pub fn add_subject(ins: &mut Insight, img: &RgbImage, mask: &[u8], seen: &SubjectReading, face: bool) {
    ins.looked = true;
    ins.face = face;
    ins.subject_share = Some(seen.share as f32);
    ins.subject_crispness = seen.crispness.map(|c| c as f32);
    let judged = (crate::cull_subject::MIN_SHARE..=crate::cull_subject::MAX_SHARE).contains(&seen.share);
    ins.subject = seen.bounds.filter(|_| judged).map(|b| [b.left as f32, b.top as f32, b.width as f32, b.height as f32]);
    if let Some(b) = ins.subject {
        if let Some((v, l)) = visibility(img, mask, b) {
            ins.visibility = Some(v);
            ins.subject_light = Some(l);
        }
    }
}

/// The subject finder ran and found nothing it could judge.
#[cfg(test)]
pub fn add_no_subject(ins: &mut Insight) {
    ins.looked = true;
}

// ---------------------------------------------------------------- cache

#[derive(Serialize, Deserialize, Clone)]
struct Entry {
    size: i64,
    modified_ms: i64,
    insight: Insight,
    /// the photo's size as edited, when the engine said; 0 when not
    #[serde(default)]
    w: u32,
    #[serde(default)]
    h: u32,
}

/// Insights by photo, with the file's size and time they were made on: a
/// changed file is measured again. One JSON file under the runtime folder,
/// written whole (it holds a few hundred bytes a photo).
pub struct Cache {
    path: PathBuf,
    map: BTreeMap<String, Entry>,
    dirty: bool,
}

fn key(path: &str, version: u32) -> String {
    format!("{version}:{path}")
}

/// The file's size and modified time, as the cull keys its cache.
pub fn identity(path: &Path) -> Option<(i64, i64)> {
    crate::cull_apply::file_identity(path)
}

impl Cache {
    pub fn open(runtime: &Path) -> Cache {
        let path = runtime.join("books").join(".insight.json");
        let map = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Cache { path, map, dirty: false }
    }

    /// The insight of a photo, when the file is the one measured and the measures are current.
    pub fn get(&self, path: &str, version: u32, id: Option<(i64, i64)>) -> Option<&Insight> {
        let e = self.map.get(&key(path, version))?;
        (id == Some((e.size, e.modified_ms)) && e.insight.v == VERSION).then_some(&e.insight)
    }

    /// What was measured of the same file before, at any version: its subject
    /// findings outlive a change to the other measures (`Insight::carry_subject`).
    pub fn older(&self, path: &str, version: u32, id: Option<(i64, i64)>) -> Option<&Insight> {
        let e = self.map.get(&key(path, version))?;
        (id == Some((e.size, e.modified_ms))).then_some(&e.insight)
    }

    /// The photo's size as edited, as `put` was told it; (0, 0) when unknown.
    pub fn size(&self, path: &str, version: u32) -> (u32, u32) {
        self.map.get(&key(path, version)).map(|e| (e.w, e.h)).unwrap_or((0, 0))
    }

    /// `w` and `h` of 0 keep the size known before.
    pub fn put(&mut self, path: &str, version: u32, id: (i64, i64), insight: Insight, (w, h): (u32, u32)) {
        let (w, h) = if w > 0 && h > 0 { (w, h) } else { self.size(path, version) };
        self.map.insert(key(path, version), Entry { size: id.0, modified_ms: id.1, insight, w, h });
        self.dirty = true;
    }

    pub fn save(&mut self) {
        if !self.dirty {
            return;
        }
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let part = self.path.with_extension("json.part");
        if let Ok(bytes) = serde_json::to_vec(&self.map) {
            if std::fs::write(&part, bytes).is_ok() && std::fs::rename(&part, &self.path).is_ok() {
                self.dirty = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    fn scene(bird: [u8; 3], sky: [u8; 3]) -> (RgbImage, Vec<u8>) {
        let (w, h) = (200u32, 120u32);
        let mut img = RgbImage::from_pixel(w, h, Rgb(sky));
        let mut mask = vec![0u8; (w * h) as usize];
        for y in 40..80 {
            for x in 80..120 {
                img.put_pixel(x, y, Rgb(bird));
                mask[(y * w + x) as usize] = 255;
            }
        }
        (img, mask)
    }

    const BOX: [f32; 4] = [0.4, 0.333, 0.2, 0.333];

    #[test]
    fn the_sharpest_region_stands_in_for_the_subject() {
        // a soft grey frame with a crisp checked patch right of centre
        let mut img = RgbImage::from_pixel(640, 427, image::Rgb([120, 130, 140]));
        for y in 150..250 {
            for x in 400..480 {
                let v = if (x / 2 + y / 2) % 2 == 0 { 30 } else { 230 };
                img.put_pixel(x, y, image::Rgb([v, v, v]));
            }
        }
        let b = sharp_box(&img).unwrap();
        let (cx, cy) = (b[0] + b[2] / 2.0, b[1] + b[3] / 2.0);
        assert!((cx - 440.0 / 640.0).abs() < 0.06 && (cy - 200.0 / 427.0).abs() < 0.08, "{b:?}");
        assert!(b[2] * b[3] < 0.1);
        // nothing stands out in a flat frame
        assert_eq!(sharp_box(&RgbImage::from_pixel(640, 427, image::Rgb([90, 90, 90]))), None);
    }

    #[test]
    fn a_dark_bird_on_a_dark_sky_is_hard_to_see() {
        let (img, mask) = scene([8, 8, 12], [10, 18, 60]);
        let (v, l) = visibility(&img, &mask, BOX).unwrap();
        assert!(v < 0.35, "{v}");
        assert!(l < 0.1);
        let (img, mask) = scene([8, 8, 12], [150, 190, 235]);
        let (v, _) = visibility(&img, &mask, BOX).unwrap();
        assert!(v > 0.9, "a silhouette on a pale sky: {v}");
        let (img, mask) = scene([60, 110, 200], [120, 120, 110]);
        let (v, _) = visibility(&img, &mask, BOX).unwrap();
        assert!(v > 0.5, "a blue bird on grey: {v}");
    }

    #[test]
    fn brightness_and_clipping() {
        let black = RgbImage::from_pixel(64, 64, Rgb([0, 0, 0]));
        let i = of_preview(&black, &FrameReading::default(), None);
        assert!(i.brightness < 0.01 && i.dark > 0.99);
        let grey = RgbImage::from_pixel(64, 32, Rgb([119, 119, 119]));
        let i = of_preview(&grey, &FrameReading::default(), Some(5));
        assert!((i.brightness - 0.5).abs() < 0.02, "{}", i.brightness);
        assert_eq!((i.aspect, i.captured, i.v), (2.0, Some(5), VERSION));
    }

    #[test]
    fn a_subject_box_is_dropped_for_a_photo_cropped_since() {
        let i = Insight { aspect: 1.5, subject: Some([0.1, 0.1, 0.2, 0.2]), ..Insight::default() };
        assert!(i.subject_for(1.5).is_some());
        assert!(i.subject_for(1.0).is_none());
        assert_eq!(i.centre(1.0), [0.5, 0.5]);
    }

    #[test]
    fn cache_keeps_by_file_identity() {
        let dir = tempfile::tempdir().unwrap();
        let mut c = Cache::open(dir.path());
        c.put("/a.jpg", 0, (10, 20), Insight { v: VERSION, merit: 0.5, ..Insight::default() }, (300, 200));
        c.save();
        let c = Cache::open(dir.path());
        assert!(c.get("/a.jpg", 0, Some((10, 20))).is_some());
        assert_eq!(c.size("/a.jpg", 0), (300, 200));
        assert!(c.get("/a.jpg", 0, Some((10, 21))).is_none(), "the file changed");
        assert!(c.get("/a.jpg", 1, Some((10, 20))).is_none());
    }
    /// Measures a folder of JPEGs as a book would (`IMMAGE_BOOK_CORPUS`), reading
    /// them only, and writes `[PhotoRef]` with insights to `IMMAGE_BOOK_INSIGHTS_OUT`:
    /// every photo measured, then the subject mask on those `subject_wanted` picks,
    /// as books_analysis.rs does. With `DT_ENGINE_BIN` and `IMMAGE_MODELS` (holding
    /// mask-subject-birefnet-lite; `DT_ORT_LIBRARY` when the engine has no ONNX
    /// runtime of its own) the subject mask runs, through an engine that writes no
    /// sidecars. A file already in the output is not measured again.
    /// `cargo test real_photos_measure -- --ignored --nocapture`
    #[test]
    #[ignore = "needs a folder of photos"]
    fn real_photos_measure() {
        use crate::books::PhotoRef;
        let (Ok(dir), Ok(out)) = (std::env::var("IMMAGE_BOOK_CORPUS"), std::env::var("IMMAGE_BOOK_INSIGHTS_OUT")) else { return };
        let budget: usize = std::env::var("IMMAGE_BOOK_SUBJECTS").ok().and_then(|v| v.parse().ok()).unwrap_or(crate::books_smart::SUBJECT_BUDGET);
        let before: Vec<PhotoRef> = std::fs::read(&out).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let mut names: Vec<PathBuf> = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.path())
            .filter(|p| p.is_file() && p.extension().and_then(|x| x.to_str()).is_some_and(|x| x.eq_ignore_ascii_case("jpg")))
            .collect();
        names.sort();
        // previews made beforehand (`IMMAGE_BOOK_PREVIEWS`, `<stem>.jpg` at 1024 px, upright) spare a debug
        // build decoding every whole JPEG; the photo's size is then scaled from its long side
        let previews = std::env::var("IMMAGE_BOOK_PREVIEWS").ok();
        let preview = |path: &Path| {
            if let Some(dir) = &previews {
                let stem = path.file_stem().unwrap().to_string_lossy();
                let img = image::open(Path::new(dir).join(format!("{stem}.jpg"))).unwrap().to_rgb8();
                let (pw, ph) = img.dimensions();
                let long = image::ImageReader::open(path).unwrap().into_dimensions().map(|(w, h)| w.max(h)).unwrap_or(1024);
                return (img, pw * long / pw.max(ph), ph * long / pw.max(ph));
            }
            let full = image::open(path).unwrap().to_rgb8();
            let (w, h) = full.dimensions();
            (image::imageops::thumbnail(&full, (1024 * w / w.max(h)).max(1), (1024 * h / w.max(h)).max(1)), w, h)
        };
        let mut photos: Vec<PhotoRef> = Vec::new();
        for path in names {
            let key = path.to_string_lossy().into_owned();
            let old = before.iter().find(|p| p.path == key);
            if let Some(p) = old.filter(|p| p.insight.as_ref().is_some_and(|i| i.v == VERSION)) {
                photos.push(p.clone());
                continue;
            }
            let (img, w, h) = preview(&path);
            let head = std::fs::read(&path).unwrap();
            let captured = match crate::catalog_meta::extract(&head[..head.len().min(1 << 20)], head.len() as u64, "jpg") {
                crate::catalog_meta::Extract::Done(m) => m.taken_at,
                crate::catalog_meta::Extract::NeedMore { partial, .. } => partial.taken_at,
                _ => None,
            };
            let reading = crate::cull_measure::measure(&img);
            let mut insight = of_preview(&img, &reading, captured);
            if let Some(o) = old.and_then(|p| p.insight.as_ref()) {
                insight.carry_subject(o);
            }
            photos.push(PhotoRef { path: key, version: 0, asset: None, w, h, insight: Some(insight) });
        }
        std::fs::write(&out, serde_json::to_vec_pretty(&photos).unwrap()).unwrap();
        let (Ok(bin), Ok(models)) = (std::env::var("DT_ENGINE_BIN"), std::env::var("IMMAGE_MODELS")) else { return };
        let runtime = std::env::temp_dir().join(format!("immage-book-measure-{}", std::process::id()));
        std::fs::create_dir_all(&runtime).unwrap();
        let engine = crate::engine::Engine::spawn_without_sidecars(Path::new(&bin), &runtime, Path::new(&models)).expect("engine");
        let mut tried = std::collections::BTreeSet::new();
        loop {
            let wanted = crate::books_smart::subject_wanted(&photos, crate::books::Binding::Hardcover, crate::books_layout::DEFAULT_SIZE, crate::books_smart::DEFAULT_PHOTOS, &tried, budget.saturating_sub(tried.len()));
            eprintln!("{} photos, the subject of {} more looked for", photos.len(), wanted.len());
            if wanted.is_empty() {
                break;
            }
            for i in wanted {
                tried.insert(i);
                let (img, _, _) = preview(Path::new(&photos[i].path));
                let t = std::time::Instant::now();
                let ins = photos[i].insight.as_mut().unwrap();
                match crate::cull_cmds::mask_from_engine(&engine.tagged(), &runtime, &img) {
                    Ok(mask) => match crate::cull_subject::measure_subject(&img, &mask) {
                        Some(seen) => add_subject(ins, &img, &mask, &seen, false),
                        None => add_no_subject(ins),
                    },
                    Err(e) => eprintln!("{}: {e}", photos[i].path),
                }
                eprintln!("{} {} {:.1}s", tried.len(), photos[i].path, t.elapsed().as_secs_f32());
                std::fs::write(&out, serde_json::to_vec_pretty(&photos).unwrap()).unwrap();
            }
        }
        drop(engine);
        let _ = std::fs::remove_dir_all(&runtime);
    }
}
