// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Per-photo measurement for thinning out a shoot: how crisp a frame is, how
//! healthy its tones are, where it is soft and where it is crisp, and a
//! compact fingerprint of what it looks like. Everything here is pure: one
//! decoded preview in, one record out, no files and no threads.
//!
//! Techniques (all published, all implemented here from scratch):
//!
//! - crispness: the energy of the discrete Laplacian of the luminance, the
//!   focus measure of Pech-Pacheco et al., "Diatom autofocusing in
//!   brightfield microscopy" (ICPR 2000), made robust to sensor noise by
//!   subtracting a noise floor read off the flattest blocks of the frame
//!   (the idea behind Immerkaer's "Fast noise variance estimation", 1996,
//!   with a low quantile of block energies in place of his global mask);
//! - spots: block statistics summed over a coarse grid with summed-area
//!   tables, a sliding window over the grid, and a texture test so that a
//!   smooth sky is never reported as out of focus;
//! - fingerprint: a difference hash (Krawetz, "Kind of like that", 2013) on
//!   a coarse brightness grid, compared in both directions; chosen over
//!   DCT hashes (Zauner 2010) because it separated burst frames from other
//!   scenes better on the calibration folder.

use image::RgbImage;
use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// constants

/// the long side, in pixels, that every frame is measured at; larger frames
/// are shrunk to it by area averaging, smaller ones are never enlarged.
/// Chosen so that a 1024 preview and a 1600 render of one photo agree (their
/// ranks correlate above 0.98), while keeping a full measurement well under
/// the 60 ms budget
pub const WORK_LONG_SIDE: u32 = 768;

/// blocks per side of the grid the statistics are gathered on
const GRID: usize = 24;
/// a spot is a window of this many blocks per side (1/16 of the frame)
const SPOT_BLOCKS: usize = 6;
/// a spot window covers this share of the frame, the documented area limit
#[cfg(test)]
pub const SPOT_AREA: f64 = (SPOT_BLOCKS * SPOT_BLOCKS) as f64 / (GRID * GRID) as f64;
/// the smallest block side, in pixels, for which spots are judged at all
const MIN_BLOCK_SIDE: usize = 6;
/// frames with a side shorter than this (working pixels) have nothing to
/// measure: crispness is 0
const MIN_MEASURE_SIDE: usize = 8;
/// the center window is blocks [CORE_FROM, CORE_TO) on both axes: the middle
/// 58 percent of each side, a third of the frame
const CORE_FROM: usize = 5;
const CORE_TO: usize = 19;

/// the share of blocks, from the flattest up, whose energy is taken as the
/// noise floor. A tenth survives bokeh and sky yet is still a flat block in
/// almost every photo
const NOISE_QUANTILE: f64 = 0.10;

/// a block counts as textured when its luminance deviates this much (levels)
const BLOCK_MIN_DEVIATION: f64 = 3.0;
/// a spot window needs this much luminance deviation over all of it
const WINDOW_MIN_DEVIATION: f64 = 5.0;

/// luminance at or below this is a blocked-up shadow, at or above (the
/// mirror of the dark level, 255 minus it)
/// `HIGH_CLIP` a blown highlight (8-bit levels)
const LOW_CLIP: u8 = 10;
const HIGH_CLIP: u8 = 245;
/// the clipped share at which tonal health reaches 0
const CLIP_SHARE_DEAD: f64 = 0.7;

/// the crispness at which a sharpness score is one half: s(x) = x / (x + 250).
/// The saturating form keeps already-crisp frames from outranking each other
/// on crispness alone, while still separating soft from sharp
const MERIT_HALF_CRISPNESS: f64 = 250.0;
/// the weight of the whole-frame crispness against the central window's
const MERIT_WHOLE_WEIGHT: f64 = 0.35;
/// the least share of the sharpness score a frame with dead tones keeps
const MERIT_TONE_FLOOR: f64 = 0.05;

/// the seven blur-detection steps, loosest first (the fourth is the
/// default): a frame in no look-alike set whose `crispness` is below the
/// step's value is proposed for rejection. Shares failing on the calibration
/// folder are in the hand-off note and printed by the calibration test.
/// The rule that produced the values: the calibration folder's quantiles of
/// `crispness` at the target reject shares 5, 9.5, 14, 18.5, 23, 27.5 and 32
/// percent, rounded to two significant figures
pub const BLUR_STEPS: [f64; 7] = [26.0, 34.0, 40.0, 55.0, 72.0, 130.0, 210.0];

/// cells per side of the gray grid the fingerprint is read from. Other sizes
/// were measured on the calibration folder (same-set pair closer than
/// cross-set pair): 9 gave 0.8712, 10 gave 0.8628, 12 gave 0.8450, and 8 gave
/// 0.8676; 8 is chosen for its shorter length at equal quality
const PRINT_SIDE: usize = 8;
/// bits in a fingerprint: for an 8 x 8 grid of average brightness, 7 x 8
/// left-right comparisons and 8 x 7 up-down ones (a difference hash, in both
/// directions)
pub const FINGERPRINT_BITS: u32 = (2 * (PRINT_SIDE - 1) * PRINT_SIDE) as u32;
/// bytes in a fingerprint
pub const FINGERPRINT_BYTES: usize = (FINGERPRINT_BITS as usize).div_ceil(8);

// ---------------------------------------------------------------------------
// result types

/// a rectangle in normalized coordinates of the analyzed image
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

/// everything measured on one photo
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, specta::Type)]
#[serde(rename_all = "camelCase", default)]
pub struct FrameReading {
    /// whole-frame crispness, 0 and up, higher is crisper
    pub crispness: f64,
    /// the same measure over the middle window of the frame
    pub crispness_centre: f64,
    /// the same measure over the sharpest tenth of the frame's blocks: a sharp subject on a smooth
    /// background has little whole-frame energy but a high peak, a blurred frame has neither; absent
    /// (0) in data stored before it existed
    pub peak_crispness: f64,
    /// tonal health, 0..1, 1 meaning nothing is clipped
    pub tone: f64,
    /// one ranking number, 0..1, from `crispness`, `crispness_centre`, `tone`
    pub merit: f64,
    /// the least crisp textured area, if any
    pub soft_patch: Option<Patch>,
    /// the crispest textured area, if any; absent in data stored before it
    /// existed
    pub crisp_patch: Option<Patch>,
    /// width of the image the numbers were taken on, after any shrinking
    pub analysed_width: u32,
    /// height of the image the numbers were taken on
    pub analysed_height: u32,
    /// crispness of the subject the mask model found (`cull_subject`), on the scale of `crispness`; absent
    /// until the subject was looked at, and when it was too small or too large to judge
    pub subject_crispness: Option<f64>,
    /// the share of the frame the subject covers, 0..1; present once the subject was looked at, whether
    /// or not it could be judged, so a later run does not run the model again
    pub subject_share: Option<f64>,
    /// the box round the subject, in the analysed image's normalized coordinates
    pub subject_box: Option<Patch>,
    /// the merit with the subject's crispness in place of the middle of the frame's; kept apart from `merit` so
    /// a stored reading serves every run, and used only by a run that looked at every photo (`ranked`)
    pub subject_merit: Option<f64>,
    /// the perceptual fingerprint as text (see `Fingerprint::to_text`)
    pub look: String,
}

impl Default for FrameReading {
    fn default() -> Self {
        FrameReading {
            crispness: 0.0,
            crispness_centre: 0.0,
            peak_crispness: 0.0,
            tone: 0.0,
            merit: 0.0,
            soft_patch: None,
            crisp_patch: None,
            analysed_width: 0,
            analysed_height: 0,
            subject_crispness: None,
            subject_share: None,
            subject_box: None,
            subject_merit: None,
            look: Fingerprint([0; FINGERPRINT_BYTES]).to_text(),
        }
    }
}

impl FrameReading {
    /// the number frames are ranked by in a run with this subject focus: the subject's merit when the run looked
    /// at every photo, the whole frame's otherwise
    pub fn ranked(&self, focus: crate::cull_plan::SubjectFocus) -> f64 {
        match (focus, self.subject_merit) {
            (crate::cull_plan::SubjectFocus::All, Some(m)) => m,
            _ => self.merit,
        }
    }

    /// the fingerprint, read back from its text; none when the text is bad
    pub fn fingerprint(&self) -> Option<Fingerprint> {
        Fingerprint::from_text(&self.look)
    }
}

/// a perceptual fingerprint: a fixed number of bits, compared by how many
/// of them differ
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Fingerprint(pub [u8; FINGERPRINT_BYTES]);

impl Fingerprint {
    /// the number of differing bits, 0..=`FINGERPRINT_BITS`
    #[cfg(test)]
    pub fn distance(&self, other: &Fingerprint) -> u32 {
        self.0.iter().zip(other.0.iter()).map(|(a, b)| (a ^ b).count_ones()).sum()
    }

    /// lowercase hexadecimal, two characters a byte
    pub fn to_text(self) -> String {
        const DIGITS: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(FINGERPRINT_BYTES * 2);
        for b in self.0 {
            out.push(DIGITS[(b >> 4) as usize] as char);
            out.push(DIGITS[(b & 15) as usize] as char);
        }
        out
    }

    /// the inverse of `to_text`; none for anything that is not exactly that
    /// many hexadecimal digits
    pub fn from_text(text: &str) -> Option<Fingerprint> {
        let raw = text.as_bytes();
        if raw.len() != FINGERPRINT_BYTES * 2 {
            return None;
        }
        let digit = |c: u8| -> Option<u8> {
            match c {
                b'0'..=b'9' => Some(c - b'0'),
                b'a'..=b'f' => Some(c - b'a' + 10),
                b'A'..=b'F' => Some(c - b'A' + 10),
                _ => None,
            }
        };
        let mut bytes = [0u8; FINGERPRINT_BYTES];
        for (i, pair) in raw.as_chunks::<2>().0.iter().enumerate() {
            bytes[i] = (digit(pair[0])? << 4) | digit(pair[1])?;
        }
        Some(Fingerprint(bytes))
    }
}

// ---------------------------------------------------------------------------
// the measurement

/// measure one decoded preview. Safe for any image, including empty and
/// one-pixel ones, and for any number of simultaneous callers
pub fn measure(img: &RgbImage) -> FrameReading {
    let (w, h) = (img.width() as usize, img.height() as usize);
    if w == 0 || h == 0 {
        return FrameReading::default();
    }
    let raw = img.as_raw();

    // luminance (Rec. 601 weights, integer) and the clipped tone counts, on
    // the frame as supplied
    let mut luma = Vec::with_capacity(w * h);
    let (mut low, mut high) = (0u64, 0u64);
    for px in raw.as_chunks::<3>().0 {
        let y = ((px[0] as u32 * 77 + px[1] as u32 * 150 + px[2] as u32 * 29 + 128) >> 8) as u8;
        low += (y <= LOW_CLIP) as u64;
        high += (y >= HIGH_CLIP) as u64;
        luma.push(y);
    }
    let pixels = (w as u64) * (h as u64);
    let clipped = (low + high) as f64 / pixels as f64;
    let tone = 1.0 - (clipped / CLIP_SHARE_DEAD).min(1.0).sqrt();

    // working copy, shrunk when larger than the working size
    let (ww, wh) = work_size(w, h);
    let grey = shrink(&luma, w, h, ww, wh);
    drop(luma);

    let stats = block_stats(&grey, ww, wh);
    let floor = noise_floor(&stats);
    let measurable = ww >= MIN_MEASURE_SIDE && wh >= MIN_MEASURE_SIDE;
    let (crispness, crispness_centre, peak_crispness) = if measurable {
        (
            (stats.mean_energy(0, GRID, 0, GRID) - floor).max(0.0),
            (stats.mean_energy(CORE_FROM, CORE_TO, CORE_FROM, CORE_TO) - floor).max(0.0),
            (stats.peak_energy() - floor).max(0.0),
        )
    } else {
        (0.0, 0.0, 0.0)
    };
    let (soft_patch, crisp_patch) = find_spots(&stats, ww, wh);
    let look = fingerprint(&grey, ww, wh).to_text();

    let merit = merit_of(crispness, crispness_centre, tone);
    FrameReading {
        crispness,
        crispness_centre,
        peak_crispness,
        tone,
        merit,
        soft_patch,
        crisp_patch,
        analysed_width: ww as u32,
        analysed_height: wh as u32,
        subject_crispness: None,
        subject_share: None,
        subject_box: None,
        subject_merit: None,
        look,
    }
}

/// the merit: a weighted mean of the sharpness scores of the whole frame and
/// the center window, scaled by a factor that falls from 1 to
/// `MERIT_TONE_FLOOR` as tonal health falls from 1 to 0 (with the square of
/// tonal health, so that a frame with more than 40 percent clipped tones
/// loses to a lightly blurred well-exposed one, since the saturating sharpness
/// score barely tells a crisp frame from a very crisp one). A sharpness score is
/// the saturating x / (x + 250) of the crispness: soft frames are told apart,
/// while frames that are already crisp stop gaining. Non-decreasing in each input, always within 0..1
pub fn merit_of(crispness: f64, crispness_centre: f64, tone: f64) -> f64 {
    let score = |c: f64| {
        let c = if c.is_finite() { c.max(0.0) } else { 0.0 };
        c / (c + MERIT_HALF_CRISPNESS)
    };
    let tone = if tone.is_finite() { tone.clamp(0.0, 1.0) } else { 0.0 };
    let sharp = MERIT_WHOLE_WEIGHT * score(crispness) + (1.0 - MERIT_WHOLE_WEIGHT) * score(crispness_centre);
    (sharp * (MERIT_TONE_FLOOR + (1.0 - MERIT_TONE_FLOOR) * tone.powi(2))).clamp(0.0, 1.0)
}

pub(crate) fn work_size(w: usize, h: usize) -> (usize, usize) {
    let long = w.max(h);
    let cap = WORK_LONG_SIDE as usize;
    if long <= cap {
        return (w, h);
    }
    let scale = cap as f64 / long as f64;
    let dim = |n: usize| ((n as f64 * scale).round() as usize).clamp(1, cap);
    (dim(w), dim(h))
}

/// per-axis box-filter weights for shrinking `n` samples to `m <= n`: output
/// `i` averages the source interval [i n/m, (i+1) n/m) with fractional
/// weights at its ends
struct Axis {
    first: Vec<usize>,
    start: Vec<usize>,
    weights: Vec<f32>,
}

impl Axis {
    fn new(n: usize, m: usize) -> Axis {
        let mut first = Vec::with_capacity(m);
        let mut start = Vec::with_capacity(m + 1);
        let mut weights = Vec::new();
        let ratio = n as f64 / m as f64;
        for i in 0..m {
            let a = i as f64 * ratio;
            let b = ((i + 1) as f64 * ratio).min(n as f64);
            let j0 = (a.floor() as usize).min(n - 1);
            let j1 = (b.ceil() as usize).clamp(j0 + 1, n);
            first.push(j0);
            start.push(weights.len());
            let mut sum = 0.0;
            let begin = weights.len();
            for j in j0..j1 {
                let overlap = ((j + 1) as f64).min(b) - (j as f64).max(a);
                let wt = overlap.max(0.0);
                sum += wt;
                weights.push(wt as f32);
            }
            if sum > 0.0 {
                for wt in &mut weights[begin..] {
                    *wt = (*wt as f64 / sum) as f32;
                }
            } else {
                weights[begin] = 1.0;
            }
        }
        start.push(weights.len());
        Axis { first, start, weights }
    }

    fn taps(&self, i: usize) -> (usize, &[f32]) {
        (self.first[i], &self.weights[self.start[i]..self.start[i + 1]])
    }
}

/// area-average a gray image from (sw, sh) down to (dw, dh); equal sizes
/// just convert. Output is in 0..255 as f32
pub(crate) fn shrink(src: &[u8], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<f32> {
    if sw == dw && sh == dh {
        return src.iter().map(|&v| v as f32).collect();
    }
    let ax = Axis::new(sw, dw);
    let ay = Axis::new(sh, dh);
    // horizontal pass over every source row
    let mut mid = vec![0f32; dw * sh];
    for y in 0..sh {
        let row = &src[y * sw..(y + 1) * sw];
        let out = &mut mid[y * dw..(y + 1) * dw];
        for (x, o) in out.iter_mut().enumerate() {
            let (j0, wts) = ax.taps(x);
            let mut acc = 0f32;
            for (k, wt) in wts.iter().enumerate() {
                acc += wt * row[j0 + k] as f32;
            }
            *o = acc;
        }
    }
    let mut out = vec![0f32; dw * dh];
    for y in 0..dh {
        let (i0, wts) = ay.taps(y);
        let dst = &mut out[y * dw..(y + 1) * dw];
        for (k, wt) in wts.iter().enumerate() {
            let row = &mid[(i0 + k) * dw..(i0 + k + 1) * dw];
            for (d, s) in dst.iter_mut().zip(row) {
                *d += wt * s;
            }
        }
    }
    out
}

/// sums per block of the GRID x GRID grid laid over the working image
pub(crate) struct BlockStats {
    /// sum of squared Laplacian responses, and how many responses
    energy: Vec<f64>,
    responses: Vec<u64>,
    /// sum and sum of squares of luminance, and how many pixels
    lum: Vec<f64>,
    lum2: Vec<f64>,
    pixels: Vec<u64>,
}

impl BlockStats {
    /// the mean energy of the sharpest tenth of the measured blocks (0 when too few were measured)
    fn peak_energy(&self) -> f64 {
        let mut means: Vec<f64> = (0..GRID * GRID).filter(|&b| self.responses[b] >= 16).map(|b| self.energy[b] / self.responses[b] as f64).collect();
        if means.len() < 16 {
            return 0.0;
        }
        means.sort_by(|a, b| b.total_cmp(a));
        let tenth = means.len().div_ceil(10);
        means[..tenth].iter().sum::<f64>() / tenth as f64
    }

    fn mean_energy(&self, bx0: usize, bx1: usize, by0: usize, by1: usize) -> f64 {
        let (mut e, mut n) = (0f64, 0u64);
        for by in by0..by1 {
            for bx in bx0..bx1 {
                e += self.energy[by * GRID + bx];
                n += self.responses[by * GRID + bx];
            }
        }
        if n == 0 { 0.0 } else { e / n as f64 }
    }
}

pub(crate) fn block_stats(g: &[f32], w: usize, h: usize) -> BlockStats {
    let mut s = BlockStats {
        energy: vec![0.0; GRID * GRID],
        responses: vec![0; GRID * GRID],
        lum: vec![0.0; GRID * GRID],
        lum2: vec![0.0; GRID * GRID],
        pixels: vec![0; GRID * GRID],
    };
    let cell_x: Vec<usize> = (0..w).map(|x| x * GRID / w).collect();
    for y in 0..h {
        let by = y * GRID / h;
        let row = &g[y * w..(y + 1) * w];
        for x in 0..w {
            let b = by * GRID + cell_x[x];
            let v = row[x] as f64;
            s.lum[b] += v;
            s.lum2[b] += v * v;
            s.pixels[b] += 1;
        }
        if y == 0 || y + 1 == h || w < 3 {
            continue;
        }
        let up = &g[(y - 1) * w..y * w];
        let dn = &g[(y + 1) * w..(y + 2) * w];
        for x in 1..w - 1 {
            let l = 4.0 * row[x] - up[x] - dn[x] - row[x - 1] - row[x + 1];
            let b = by * GRID + cell_x[x];
            s.energy[b] += (l * l) as f64;
            s.responses[b] += 1;
        }
    }
    s
}

/// the energy of the flattest blocks: what noise alone puts into the measure.
/// With fewer than 16 measured blocks the frame is too small to tell, and no
/// floor is taken
pub(crate) fn noise_floor(s: &BlockStats) -> f64 {
    let mut means: Vec<f64> = (0..GRID * GRID)
        .filter(|&b| s.responses[b] >= 16)
        .map(|b| s.energy[b] / s.responses[b] as f64)
        .collect();
    if means.len() < 16 {
        return 0.0;
    }
    means.sort_by(|a, b| a.total_cmp(b));
    means[((means.len() - 1) as f64 * NOISE_QUANTILE) as usize]
}

/// the least and most crisp textured windows, as patches
fn find_spots(s: &BlockStats, w: usize, h: usize) -> (Option<Patch>, Option<Patch>) {
    if w < GRID * MIN_BLOCK_SIDE || h < GRID * MIN_BLOCK_SIDE {
        return (None, None);
    }
    let sat = |v: &dyn Fn(usize) -> f64| -> Vec<f64> {
        let n = GRID + 1;
        let mut t = vec![0f64; n * n];
        for by in 0..GRID {
            for bx in 0..GRID {
                t[(by + 1) * n + bx + 1] =
                    v(by * GRID + bx) + t[by * n + bx + 1] + t[(by + 1) * n + bx] - t[by * n + bx];
            }
        }
        t
    };
    let e_t = sat(&|b| s.energy[b]);
    let r_t = sat(&|b| s.responses[b] as f64);
    let l_t = sat(&|b| s.lum[b]);
    let l2_t = sat(&|b| s.lum2[b]);
    let p_t = sat(&|b| s.pixels[b] as f64);
    // textured blocks, as a running count
    let textured: Vec<f64> = (0..GRID * GRID)
        .map(|b| {
            let n = s.pixels[b] as f64;
            if n < 2.0 {
                return 0.0;
            }
            let mean = s.lum[b] / n;
            let var = (s.lum2[b] / n - mean * mean).max(0.0);
            (var.sqrt() >= BLOCK_MIN_DEVIATION) as u8 as f64
        })
        .collect();
    let t_t = sat(&|b| textured[b]);

    let n = GRID + 1;
    let area = |t: &[f64], x: usize, y: usize| {
        t[(y + SPOT_BLOCKS) * n + x + SPOT_BLOCKS] - t[y * n + x + SPOT_BLOCKS] - t[(y + SPOT_BLOCKS) * n + x]
            + t[y * n + x]
    };
    let mut soft: Option<(f64, usize, usize)> = None;
    let mut crisp: Option<(f64, usize, usize)> = None;
    for y in 0..=GRID - SPOT_BLOCKS {
        for x in 0..=GRID - SPOT_BLOCKS {
            if area(&t_t, x, y) < (SPOT_BLOCKS * SPOT_BLOCKS) as f64 - 0.5 {
                continue;
            }
            let px = area(&p_t, x, y);
            let resp = area(&r_t, x, y);
            if px < 2.0 || resp < 1.0 {
                continue;
            }
            let mean = area(&l_t, x, y) / px;
            let dev = (area(&l2_t, x, y) / px - mean * mean).max(0.0).sqrt();
            if dev < WINDOW_MIN_DEVIATION {
                continue;
            }
            let e = area(&e_t, x, y) / resp;
            if soft.is_none_or(|(best, _, _)| e < best) {
                soft = Some((e, x, y));
            }
            if crisp.is_none_or(|(best, _, _)| e > best) {
                crisp = Some((e, x, y));
            }
        }
    }
    let patch = |p: Option<(f64, usize, usize)>| {
        p.map(|(_, bx, by)| {
            let (x0, x1) = (bx * w / GRID, (bx + SPOT_BLOCKS) * w / GRID);
            let (y0, y1) = (by * h / GRID, (by + SPOT_BLOCKS) * h / GRID);
            Patch {
                left: x0 as f64 / w as f64,
                top: y0 as f64 / h as f64,
                width: (x1 - x0) as f64 / w as f64,
                height: (y1 - y0) as f64 / h as f64,
            }
        })
    };
    (patch(soft), patch(crisp))
}

// ---------------------------------------------------------------------------
// fingerprint

fn fingerprint(g: &[f32], w: usize, h: usize) -> Fingerprint {
    // a PRINT_SIDE square by box averaging; frames smaller than that repeat
    // their pixels, which keeps the print defined for any size
    let ax = Axis::new(w, PRINT_SIDE.min(w).max(1));
    let ay = Axis::new(h, PRINT_SIDE.min(h).max(1));
    let (pw, ph) = (PRINT_SIDE.min(w).max(1), PRINT_SIDE.min(h).max(1));
    let mut small = vec![0f32; PRINT_SIDE * PRINT_SIDE];
    for y in 0..PRINT_SIDE {
        let sy = y * ph / PRINT_SIDE;
        let (i0, wy) = ay.taps(sy);
        for x in 0..PRINT_SIDE {
            let sx = x * pw / PRINT_SIDE;
            let (j0, wx) = ax.taps(sx);
            let mut acc = 0f32;
            for (a, wa) in wy.iter().enumerate() {
                let row = &g[(i0 + a) * w..(i0 + a + 1) * w];
                for (b, wb) in wx.iter().enumerate() {
                    acc += wa * wb * row[j0 + b];
                }
            }
            small[y * PRINT_SIDE + x] = acc;
        }
    }
    // one bit per neighboring pair of cells, left against right and upper
    // against lower: set when the first is brighter
    let mut bytes = [0u8; FINGERPRINT_BYTES];
    let mut bit = 0;
    let mut put = |on: bool| {
        if on {
            bytes[bit / 8] |= 1 << (bit % 8);
        }
        bit += 1;
    };
    for y in 0..PRINT_SIDE {
        for x in 0..PRINT_SIDE - 1 {
            put(small[y * PRINT_SIDE + x] > small[y * PRINT_SIDE + x + 1]);
        }
    }
    for y in 0..PRINT_SIDE - 1 {
        for x in 0..PRINT_SIDE {
            put(small[y * PRINT_SIDE + x] > small[(y + 1) * PRINT_SIDE + x]);
        }
    }
    Fingerprint(bytes)
}

// ---------------------------------------------------------------------------
// grouping

/// sets of look-alike items: items joined by chains of pairs whose
/// fingerprints differ in at most `max_distance` bits. Each set lists its
/// members' indices, highest merit first, ties by input position; sets are
/// ordered by their lowest member index; items that join nothing are left
/// out. Pairs are compared exhaustively, 5000 items take a few milliseconds
#[cfg(test)]
pub fn group_by_look(items: &[(Fingerprint, f64)], max_distance: u32) -> Vec<Vec<usize>> {
    let n = items.len();
        let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    for i in 0..n {
        for j in i + 1..n {
            if items[i].0.distance(&items[j].0) <= max_distance {
                let (a, b) = (find(&mut parent, i), find(&mut parent, j));
                if a != b {
                    // the lower root wins so the result never depends on order of merging
                    let (lo, hi) = if a < b { (a, b) } else { (b, a) };
                    parent[hi] = lo;
                }
            }
        }
    }
    let mut members: Vec<Vec<usize>> = vec![Vec::new(); n];
    for i in 0..n {
        let r = find(&mut parent, i);
        members[r].push(i);
    }
    let mut sets = Vec::new();
    for mut m in members {
        if m.len() < 2 {
            continue;
        }
        m.sort_by(|&a, &b| items[b].1.total_cmp(&items[a].1).then(a.cmp(&b)));
        sets.push(m);
    }
    sets.sort_by_key(|m| *m.iter().min().unwrap_or(&0));
    sets
}

// ---------------------------------------------------------------------------
// tests

#[cfg(test)]
mod tests {
    use super::*;
    use image::{imageops, Rgb};

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }
        fn below(&mut self, n: u64) -> u64 {
            self.next() % n
        }
        fn unit(&mut self) -> f64 {
            (self.next() >> 11) as f64 / (1u64 << 53) as f64
        }
        fn gauss(&mut self) -> f64 {
            let (a, b) = (self.unit().max(1e-12), self.unit());
            (-2.0 * a.ln()).sqrt() * (2.0 * std::f64::consts::PI * b).cos()
        }
    }

    fn mosaic(seed: u64, w: u32, h: u32) -> RgbImage {
        let mut rng = Rng(seed | 1);
        let mut img = RgbImage::from_pixel(w, h, Rgb([128, 128, 128]));
        for _ in 0..1500 {
            let (bw, bh) = (if rng.below(4) == 0 { 400 } else { 60 }, if rng.below(4) == 0 { 300 } else { 60 });
            let rw = 4 + rng.below(bw) as u32;
            let rh = 4 + rng.below(bh) as u32;
            let x0 = rng.below(w as u64) as u32;
            let y0 = rng.below(h as u64) as u32;
            let c = Rgb([(40 + rng.below(180)) as u8, (40 + rng.below(180)) as u8, (40 + rng.below(180)) as u8]);
            for y in y0..(y0 + rh).min(h) {
                for x in x0..(x0 + rw).min(w) {
                    img.put_pixel(x, y, c);
                }
            }
        }
        img
    }

    /// fine texture: blocks of 2-5 pixels of random gray
    fn texture(seed: u64, w: u32, h: u32) -> RgbImage {
        let mut rng = Rng(seed | 1);
        let cell = 3;
        let (cw, ch) = (w / cell + 1, h / cell + 1);
        let vals: Vec<u8> = (0..cw * ch).map(|_| (60 + rng.below(140)) as u8).collect();
        RgbImage::from_fn(w, h, |x, y| {
            let v = vals[((y / cell) * cw + x / cell) as usize];
            Rgb([v, v, v])
        })
    }

    fn noisy(img: &RgbImage, sd: f64, seed: u64) -> RgbImage {
        let mut rng = Rng(seed | 1);
        let mut out = img.clone();
        for p in out.pixels_mut() {
            for c in p.0.iter_mut() {
                *c = (*c as f64 + sd * rng.gauss()).round().clamp(0.0, 255.0) as u8;
            }
        }
        out
    }

    fn flat(w: u32, h: u32, v: u8) -> RgbImage {
        RgbImage::from_pixel(w, h, Rgb([v, v, v]))
    }

    #[test]
    fn blur_ladder_decreases() {
        let scene = mosaic(7, 1024, 683);
        let mut prev = measure(&scene);
        assert!(prev.crispness > 100.0, "{}", prev.crispness);
        let base = prev.crispness;
        for s in [0.6f32, 1.0, 2.0, 3.0, 4.5, 6.0] {
            let cur = measure(&imageops::blur(&scene, s));
            if prev.crispness > 0.0 {
                assert!(cur.crispness < prev.crispness, "sigma {s}: {} !< {}", cur.crispness, prev.crispness);
            }
            if prev.crispness_centre > 0.0 {
                assert!(cur.crispness_centre < prev.crispness_centre, "centre sigma {s}");
            }
            assert!(cur.merit <= prev.merit, "merit sigma {s}");
            prev = cur;
        }
        assert!(prev.crispness < base / 10.0, "{} vs {}", prev.crispness, base);
    }

    #[test]
    fn noise_is_not_focus() {
        let scene = mosaic(7, 1024, 683);
        let light = measure(&imageops::blur(&scene, 1.0));
        let heavy = measure(&noisy(&imageops::blur(&scene, 6.0), 10.0, 3));
        assert!(heavy.crispness < light.crispness, "{} {}", heavy.crispness, light.crispness);
        eprintln!("light {} heavy {}", light.crispness, heavy.crispness);
    }

    #[test]
    fn flat_and_tiny() {
        let u = measure(&flat(640, 480, 120));
        assert_eq!(u.crispness, 0.0);
        assert!(u.soft_patch.is_none() && u.crisp_patch.is_none());
        for (w, h) in [(0, 0), (1, 1), (2, 2), (3, 3), (1, 100000), (100000, 1)] {
            let img = if w == 0 { RgbImage::new(0, 0) } else { noisy(&flat(w, h, 100), 30.0, 5) };
            let r = measure(&img);
            assert_eq!(r.crispness, 0.0, "{w}x{h}");
            assert!(r.merit.is_finite() && (0.0..=1.0).contains(&r.merit));
            assert!(r.tone.is_finite() && r.crispness_centre.is_finite());
            let f = r.fingerprint().expect("fingerprint text");
            assert_eq!(Fingerprint::from_text(&f.to_text()), Some(f));
        }
    }

    #[test]
    fn tonal_health() {
        assert!(measure(&flat(200, 200, 128)).tone >= 0.99);
        assert_eq!(measure(&flat(200, 200, 0)).tone, 0.0);
        assert_eq!(measure(&flat(200, 200, 255)).tone, 0.0);
        let half = RgbImage::from_fn(200, 200, |x, _| if x < 100 { Rgb([0, 0, 0]) } else { Rgb([128, 128, 128]) });
        let t = measure(&half).tone;
        assert!(t > 0.02 && t < 0.8, "{t}");
        let mut rng = Rng(9);
        let night = RgbImage::from_fn(200, 200, |_, _| {
            let v = (12 + rng.below(49)) as u8;
            Rgb([v, v, v])
        });
        assert!(measure(&night).tone >= 0.8);
        for img in [flat(50, 50, 0), flat(50, 50, 255), half, night, mosaic(2, 300, 200)] {
            let m = measure(&img).merit;
            assert!((0.0..=1.0).contains(&m));
        }
    }

    fn inside(p: &Patch) -> bool {
        let tol = 1e-6;
        p.left >= 0.0
            && p.top >= 0.0
            && p.left + p.width <= 1.0 + tol
            && p.top + p.height <= 1.0 + tol
            && p.width > 0.0
            && p.height > 0.0
            && p.width * p.height <= SPOT_AREA + 1e-9
            && SPOT_AREA <= 0.4
    }

    #[test]
    fn spots_find_the_soft_half() {
        let sharp = texture(11, 1024, 683);
        let soft = imageops::blur(&sharp, 4.0);
        let img = RgbImage::from_fn(1024, 683, |x, y| if x < 512 { *sharp.get_pixel(x, y) } else { *soft.get_pixel(x, y) });
        let r = measure(&img);
        let (s, c) = (r.soft_patch.expect("soft"), r.crisp_patch.expect("crisp"));
        assert!(inside(&s) && inside(&c));
        assert!(s.left >= 0.5 - 1e-9, "{s:?}");
        assert!(c.left + c.width <= 0.5 + 1e-9, "{c:?}");
    }

    #[test]
    fn spots_avoid_flat_sky() {
        let sharp = texture(12, 1024, 683);
        let img = RgbImage::from_fn(1024, 683, |x, y| if x < 512 { *sharp.get_pixel(x, y) } else { Rgb([150, 170, 210]) });
        let r = measure(&img);
        let s = r.soft_patch.expect("soft");
        assert!(inside(&s));
        assert!(s.left + s.width <= 0.5 + 1e-9, "{s:?}");
        // a sky with a little sensor noise is still not texture
        let img = noisy(&img, 1.5, 4);
        let s = measure(&img).soft_patch.expect("soft");
        assert!(s.left + s.width <= 0.5 + 1e-9, "{s:?}");
    }

    #[test]
    fn mirroring_and_turning() {
        let scene = mosaic(21, 1024, 683);
        let base = measure(&scene).crispness;
        let mirrored = measure(&imageops::flip_horizontal(&scene)).crispness;
        assert!((mirrored - base).abs() <= 0.02 * base, "{mirrored} {base}");
        let turned = measure(&imageops::rotate90(&scene)).crispness;
        assert!((turned - base).abs() <= 0.10 * base, "{turned} {base}");
    }

    #[test]
    fn deterministic_across_threads() {
        let scene = mosaic(5, 640, 480);
        let one = measure(&scene);
        assert_eq!(one, measure(&scene));
        std::thread::scope(|s| {
            let hs: Vec<_> = (0..6).map(|_| s.spawn(|| measure(&scene))).collect();
            for h in hs {
                assert_eq!(h.join().unwrap(), one);
            }
        });
    }

    #[test]
    fn fingerprint_closeness() {
        let a = mosaic(31, 1024, 683);
        let other = mosaic(32, 1024, 683);
        let fa = measure(&a).fingerprint().unwrap();
        assert_eq!(fa.distance(&fa), 0);
        let blurred = measure(&imageops::blur(&a, 1.0)).fingerprint().unwrap();
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 40).encode_image(&a).unwrap();
        let re = image::load_from_memory(&jpeg).unwrap().to_rgb8();
        let reenc = measure(&re).fingerprint().unwrap();
        let far = measure(&other).fingerprint().unwrap();
        let (d1, d2, d3) = (fa.distance(&blurred), fa.distance(&reenc), fa.distance(&far));
        assert_eq!(d1, blurred.distance(&fa));
        assert!(d1 <= 4 && d2 <= 4, "{d1} {d2}");
        // two unrelated scenes differ in about half the bits; the ratio to
        // the close pairs is at least 4
        assert!(d3 >= 4 * d1.max(d2).max(1), "{d3} vs {d1} {d2}");
    }

    #[test]
    fn fingerprint_text() {
        let f = measure(&mosaic(3, 300, 200)).fingerprint().unwrap();
        assert_eq!(Fingerprint::from_text(&f.to_text()), Some(f));
        assert_eq!(Fingerprint::from_text(&f.to_text().to_uppercase()), Some(f));
        let good = f.to_text();
        for bad in [
            String::new(),
            "a".into(),
            good[..good.len() - 1].to_string(),
            format!("{good}0"),
            format!("{good}{good}"),
            "zz".repeat(FINGERPRINT_BYTES),
            "\u{e9}".repeat(FINGERPRINT_BYTES),
            "0".repeat(100_000),
            format!(" {}", &good[1..]),
        ] {
            assert_eq!(Fingerprint::from_text(&bad), None, "{bad:.20}");
        }
        assert_eq!(FINGERPRINT_BITS as usize, FINGERPRINT_BYTES * 8);
    }

    fn print_of(bits: u64) -> Fingerprint {
        {
        let mut b = [0u8; FINGERPRINT_BYTES];
        b[..8].copy_from_slice(&bits.to_le_bytes());
        Fingerprint(b)
    }
    }

    #[test]
    fn grouping_chains_and_orders() {
        // 0-1-2 chain (A..C differ by 4 > 2), 3 alone, 4-5 pair
        let items = [
            (print_of(0b0000_0000), 0.5),
            (print_of(0b0000_0011), 0.9),
            (print_of(0b0000_1111), 0.9),
            (print_of(u64::MAX), 0.1),
            (print_of(0xF0F0_F0F0_0000_0000), 0.2),
            (print_of(0xF0F0_F0F0_0000_0001), 0.3),
        ];
        let sets = group_by_look(&items, 2);
        assert_eq!(sets, vec![vec![1, 2, 0], vec![5, 4]]);
        // shuffling keeps who is with whom
        let order = [5usize, 2, 0, 4, 3, 1];
        let shuffled: Vec<_> = order.iter().map(|&i| items[i]).collect();
        let mut as_sets: Vec<Vec<usize>> = group_by_look(&shuffled, 2)
            .into_iter()
            .map(|s| {
                let mut v: Vec<usize> = s.iter().map(|&k| order[k]).collect();
                v.sort();
                v
            })
            .collect();
        as_sets.sort();
        assert_eq!(as_sets, vec![vec![0, 1, 2], vec![4, 5]]);
        assert!(group_by_look(&[], 3).is_empty());
    }

    #[test]
    fn grouping_is_fast() {
        let mut rng = Rng(77);
        let items: Vec<(Fingerprint, f64)> = (0..5000).map(|_| (print_of(rng.next()), rng.unit())).collect();
        let t = std::time::Instant::now();
        let sets = group_by_look(&items, 6);
        let took = t.elapsed();
        // the budget is for an optimized build (the doc of `group_by_look` says a few ms): an unoptimized
        // one on a loaded machine has taken over a second, so only `cargo test --release` holds it
        #[cfg(not(debug_assertions))]
        assert!(took.as_secs_f64() < 1.0, "{took:?}");
        let _ = took;
        // random prints almost never fall within 6 bits
        assert!(sets.len() < 10);
    }

    #[test]
    fn merit_tradeoff() {
        let scene = mosaic(7, 1024, 683);
        let mut dark = scene.clone();
        // clip more than 40 percent of the pixels to black
        let mut rng = Rng(8);
        for y in 0..683 {
            for x in 0..1024 {
                if (x / 64 + y / 64) % 5 < 2 && rng.below(100) < 100 {
                    dark.put_pixel(x, y, Rgb([0, 0, 0]));
                }
            }
        }
        let clipped = measure(&dark);
        assert!(clipped.tone < 0.4, "{}", clipped.tone);
        let good = measure(&imageops::blur(&scene, 1.0));
        assert!(good.merit > clipped.merit, "{} {} | {:?} {:?}", good.merit, clipped.merit, (good.crispness, good.crispness_centre, good.tone), (clipped.crispness, clipped.crispness_centre, clipped.tone));
    }

    #[test]
    fn merit_is_monotone() {
        let mut prev = 0.0;
        for i in 0..200 {
            let m = merit_of(i as f64 * 20.0, 0.0, 0.5);
            assert!(m >= prev && m <= 1.0);
            prev = m;
        }
        assert!(merit_of(f64::NAN, f64::INFINITY, f64::NAN).is_finite());
        assert!(merit_of(100.0, 100.0, 1.0) > merit_of(100.0, 100.0, 0.5));
        assert!(merit_of(100.0, 200.0, 1.0) > merit_of(100.0, 100.0, 1.0));
    }

    #[test]
    fn the_merit_weights_are_pinned() {
        let near = |a: f64, b: f64| assert!((a - b).abs() < 1e-9, "{a} != {b}");
        // a crispness equal to the half point scores 0.5, so the weights show as the share of it
        near(merit_of(250.0, 250.0, 1.0), 0.5);
        near(merit_of(250.0, 0.0, 1.0), 0.35 * 0.5); // the whole frame counts 35 percent
        near(merit_of(0.0, 250.0, 1.0), 0.65 * 0.5); // the center window 65 percent
        near(merit_of(750.0, 750.0, 1.0), 0.75);
        // tone scales the sharpness by 0.05 + 0.95 * tone squared
        near(merit_of(250.0, 250.0, 0.0), 0.5 * 0.05);
        near(merit_of(250.0, 250.0, 0.5), 0.5 * (0.05 + 0.95 * 0.25));
        assert!(merit_of(1e12, 1e12, 1.0) > 0.999_999, "a very crisp, well exposed frame approaches 1");
    }

    #[test]
    fn a_fixed_set_of_frames_ranks_sharp_then_soft_then_blurred_then_clipped() {
        let scene = mosaic(7, 1024, 683);
        let sharp = measure(&scene).merit;
        let soft = measure(&imageops::blur(&scene, 1.0)).merit;
        let blurred = measure(&imageops::blur(&scene, 3.0)).merit;
        let mut dark = scene.clone();
        for y in 0..683 {
            for x in 0..1024 {
                if (x / 64 + y / 64) % 5 < 2 {
                    dark.put_pixel(x, y, Rgb([0, 0, 0]));
                }
            }
        }
        let clipped = measure(&dark).merit;
        assert!(sharp > soft && soft > blurred, "{sharp} {soft} {blurred}");
        assert!(clipped < soft, "a clipped frame loses to a lightly blurred well-exposed one: {clipped} {soft}");
        // blurring a frame to a fraction of its crispness costs a visible share of its merit
        assert!(blurred < 0.8 * sharp, "{blurred} {sharp}");
    }

    #[test]
    fn record_decodes_without_new_fields() {
        let r: FrameReading = serde_json::from_str(r#"{"crispness":3.5,"tone":0.5,"merit":0.2}"#).unwrap();
        assert_eq!(r.crispness, 3.5);
        assert!(r.crisp_patch.is_none() && r.subject_crispness.is_none());
        let back: FrameReading = serde_json::from_str(&serde_json::to_string(&measure(&mosaic(1, 200, 150))).unwrap()).unwrap();
        assert_eq!(back, measure(&mosaic(1, 200, 150)));
    }

    #[test]
    #[ignore]
    fn timing() {
        let img = mosaic(7, 1024, 683);
        let mut ms: Vec<f64> = (0..60)
            .map(|_| {
                let t = std::time::Instant::now();
                std::hint::black_box(measure(&img));
                t.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        ms.sort_by(|a, b| a.total_cmp(b));
        println!("measure 1024x683: median {:.2} ms, p95 {:.2} ms", ms[ms.len() / 2], ms[(ms.len() as f64 * 0.95) as usize]);
    }

    // ----- calibration against the folder (ignored): CULL_MEASURE_DIR, CULL_MEASURE_REF,
    // optional CULL_MEASURE_CACHE (directory of resized rasters), CULL_MEASURE_DUMP (tsv out)

    fn rank(v: &[f64]) -> Vec<f64> {
        let mut idx: Vec<usize> = (0..v.len()).collect();
        idx.sort_by(|&a, &b| v[a].total_cmp(&v[b]));
        let mut r = vec![0.0; v.len()];
        let mut i = 0;
        while i < idx.len() {
            let mut j = i;
            while j + 1 < idx.len() && v[idx[j + 1]] == v[idx[i]] {
                j += 1;
            }
            for k in i..=j {
                r[idx[k]] = (i + j) as f64 / 2.0;
            }
            i = j + 1;
        }
        r
    }

    fn spearman(a: &[f64], b: &[f64]) -> f64 {
        let (ra, rb) = (rank(a), rank(b));
        let n = ra.len() as f64;
        let (ma, mb) = (ra.iter().sum::<f64>() / n, rb.iter().sum::<f64>() / n);
        let (mut c, mut va, mut vb) = (0.0, 0.0, 0.0);
        for i in 0..ra.len() {
            c += (ra[i] - ma) * (rb[i] - mb);
            va += (ra[i] - ma).powi(2);
            vb += (rb[i] - mb).powi(2);
        }
        c / (va * vb).sqrt()
    }

    fn read_raster(f: &std::path::Path) -> Option<RgbImage> {
        let b = std::fs::read(f).ok()?;
        let w = u32::from_le_bytes(b.get(0..4)?.try_into().ok()?);
        let h = u32::from_le_bytes(b.get(4..8)?.try_into().ok()?);
        RgbImage::from_raw(w, h, b[8..].to_vec())
    }

    /// the folder photo at 1024 and at 1600 on the long side (Lanczos3, never
    /// enlarged), decoded once; rasters are cached when a cache directory is given
    fn load_pair(path: &std::path::Path, cache: Option<&std::path::Path>) -> (RgbImage, RgbImage) {
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        let file = |long: u32| cache.map(|d| d.join(format!("{name}.{long}.rgb")));
        if let (Some(a), Some(b)) = (file(1024).and_then(|f| read_raster(&f)), file(1600).and_then(|f| read_raster(&f))) {
            return (a, b);
        }
        let img = image::open(path).expect("decode").to_rgb8();
        let (w, h) = (img.width(), img.height());
        let make = |long: u32| {
            let scale = (long as f64 / w.max(h) as f64).min(1.0);
            let out = if scale < 1.0 {
                let nw = ((w as f64 * scale).round() as u32).max(1);
                let nh = ((h as f64 * scale).round() as u32).max(1);
                imageops::resize(&img, nw, nh, imageops::FilterType::Lanczos3)
            } else {
                img.clone()
            };
            if let Some(f) = file(long) {
                let mut b = Vec::new();
                b.extend_from_slice(&out.width().to_le_bytes());
                b.extend_from_slice(&out.height().to_le_bytes());
                b.extend_from_slice(out.as_raw());
                let _ = std::fs::write(f, b);
            }
            out
        };
        (make(1024), make(1600))
    }

    #[test]
    #[ignore]
    fn calibration() {
        let dir = std::path::PathBuf::from(std::env::var("CULL_MEASURE_DIR").expect("CULL_MEASURE_DIR"));
        let reference = std::env::var("CULL_MEASURE_REF").expect("CULL_MEASURE_REF");
        let cache = std::env::var("CULL_MEASURE_CACHE").ok().map(std::path::PathBuf::from);
        if let Some(c) = &cache {
            std::fs::create_dir_all(c).unwrap();
        }
        struct Row {
            name: String,
            set: Option<u32>,
            merit: f64,
            whole: f64,
            centre: f64,
            tone: f64,
            soft: Option<(f64, f64)>,
        }
        let text = std::fs::read_to_string(&reference).unwrap();
        let rows: Vec<Row> = text
            .lines()
            .skip(1)
            .map(|l| {
                let c: Vec<&str> = l.split('\t').collect();
                let f = |i: usize| c[i].parse::<f64>().unwrap();
                Row {
                    name: c[0].to_string(),
                    set: c[1].parse().ok(),
                    merit: f(2),
                    whole: f(3),
                    centre: f(4),
                    tone: f(5),
                    soft: match (c.get(6).and_then(|s| s.parse::<f64>().ok()), c.get(7).and_then(|s| s.parse::<f64>().ok())) {
                        (Some(x), Some(y)) => Some((x, y)),
                        _ => None,
                    },
                }
            })
            .collect();
        let n = rows.len();
        let next = std::sync::atomic::AtomicUsize::new(0);
        let out = std::sync::Mutex::new(vec![None; n]);
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    if i >= n {
                        break;
                    }
                    let p = dir.join(&rows[i].name);
                    let (a, b) = load_pair(&p, cache.as_deref());
                    let (a, b) = (measure(&a), measure(&b));
                    out.lock().unwrap()[i] = Some((a, b));
                });
            }
        });
        let got: Vec<(FrameReading, FrameReading)> = out.into_inner().unwrap().into_iter().map(|o| o.unwrap()).collect();
        let col = |f: &dyn Fn(&FrameReading) -> f64| got.iter().map(|g| f(&g.0)).collect::<Vec<f64>>();
        let mine_w = col(&|r| r.crispness);
        let mine_c = col(&|r| r.crispness_centre);
        let mine_t = col(&|r| r.tone);
        let mine_m = col(&|r| r.merit);
        let rw: Vec<f64> = rows.iter().map(|r| r.whole).collect();
        let rc: Vec<f64> = rows.iter().map(|r| r.centre).collect();
        let rt: Vec<f64> = rows.iter().map(|r| r.tone).collect();
        let rm: Vec<f64> = rows.iter().map(|r| r.merit).collect();
        let mut fails = Vec::new();
        let mut check = |label: &str, v: f64, bar: f64| {
            println!("{label:<48} {v:.4}  (bar {bar})");
            if v < bar {
                fails.push(label.to_string());
            }
        };
        check("spearman overall crispness", spearman(&mine_w, &rw), 0.95);
        check("spearman central crispness", spearman(&mine_c, &rc), 0.93);
        check("spearman merit", spearman(&mine_m, &rm), 0.90);
        check("spearman tonal health", spearman(&mine_t, &rt), 0.75);
        let mut by_ref: Vec<usize> = (0..n).collect();
        by_ref.sort_by(|&a, &b| rt[a].total_cmp(&rt[b]));
        let mut by_me: Vec<usize> = (0..n).collect();
        by_me.sort_by(|&a, &b| mine_t[a].total_cmp(&mine_t[b]));
        let mine60: std::collections::HashSet<usize> = by_me[..60].iter().copied().collect();
        let hit = by_ref[..20].iter().filter(|i| mine60.contains(i)).count();
        check("lowest-20 tone photos inside my lowest 60", hit as f64, 15.0);
        let sets: std::collections::BTreeSet<u32> = rows.iter().filter_map(|r| r.set).collect();
        let mut agree = 0;
        for s in &sets {
            let members: Vec<usize> = (0..n).filter(|&i| rows[i].set == Some(*s)).collect();
            let best = |v: &[f64]| *members.iter().max_by(|&&a, &&b| v[a].total_cmp(&v[b]).then(b.cmp(&a))).unwrap();
            agree += (best(&mine_m) == best(&rm)) as usize;
        }
        check("best frame agreement (share of sets)", agree as f64 / sets.len() as f64, 0.65);
        let (mut near, mut have) = (0, 0);
        for (g, r) in got.iter().zip(&rows) {
            if let (Some(p), Some((rx, ry))) = (g.0.soft_patch, r.soft) {
                have += 1;
                let (cx, cy) = (p.left + p.width / 2.0, p.top + p.height / 2.0);
                near += ((cx - rx).abs() <= 0.2 && (cy - ry).abs() <= 0.2) as usize;
            }
        }
        println!("{:<48} {:.3} ({near} of {have})", "soft spot centre within 0.2 (info)", near as f64 / have.max(1) as f64);
        println!("spot absent: soft {}, crisp {}", got.iter().filter(|g| g.0.soft_patch.is_none()).count(), got.iter().filter(|g| g.0.crisp_patch.is_none()).count());
        check(
            "size independence 1024 vs 1600",
            spearman(&mine_w, &got.iter().map(|g| g.1.crispness).collect::<Vec<_>>()),
            0.98,
        );

        // fingerprint pairs: exhaustive over photos that sit in sets
        let prints: Vec<Fingerprint> = got.iter().map(|g| g.0.fingerprint().unwrap()).collect();
        let (mut same, mut diff) = (vec![0u64; FINGERPRINT_BITS as usize + 1], vec![0u64; FINGERPRINT_BITS as usize + 1]);
        for i in 0..n {
            for j in i + 1..n {
                if let (Some(a), Some(b)) = (rows[i].set, rows[j].set) {
                    let d = prints[i].distance(&prints[j]) as usize;
                    if a == b { same[d] += 1 } else { diff[d] += 1 }
                }
            }
        }
        let (ns, nd): (u64, u64) = (same.iter().sum(), diff.iter().sum());
        let mut wins = 0.0;
        let mut diff_above = nd;
        for d in 0..same.len() {
            diff_above -= diff[d];
            wins += same[d] as f64 * (diff_above as f64 + 0.5 * diff[d] as f64);
        }
        check("fingerprint: same-set pair closer than cross-set", wins / (ns as f64 * nd as f64), 0.75);
        let median = |h: &[u64]| {
            let total: u64 = h.iter().sum();
            let mut acc = 0;
            for (d, c) in h.iter().enumerate() {
                acc += c;
                if acc * 2 >= total {
                    return d;
                }
            }
            0
        };
        println!("fingerprint {} bits: median distance same-set {}, cross-set {}", FINGERPRINT_BITS, median(&same), median(&diff));

        println!("blur steps (share of the {n} photos below the threshold):");
        let mut prev = 0.0;
        for (i, t) in BLUR_STEPS.iter().enumerate() {
            let share = mine_w.iter().filter(|&&v| v < *t).count() as f64 / n as f64 * 100.0;
            println!("  step {} threshold {t}: {share:.1} %", i + 1);
            let bounds = [(1.0, 8.0), (0.0, 100.0), (0.0, 100.0), (14.0, 26.0), (0.0, 100.0), (0.0, 100.0), (23.0, 36.0)][i];
            if share < prev || share - prev > 12.0 || share < bounds.0 || share > bounds.1 {
                fails.push(format!("blur step {}", i + 1));
            }
            prev = share;
        }
        if let Ok(path) = std::env::var("CULL_MEASURE_DUMP") {
            let mut s = String::from("file\tcrispness\tcentre\ttone\tmerit\n");
            for (g, r) in got.iter().zip(&rows) {
                s += &format!("{}\t{}\t{}\t{}\t{}\n", r.name, g.0.crispness, g.0.crispness_centre, g.0.tone, g.0.merit);
            }
            std::fs::write(path, s).unwrap();
        }
        assert!(fails.is_empty(), "bars missed: {fails:?}");
    }
}
