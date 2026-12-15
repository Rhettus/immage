// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! How crisp the subject of a photo is, as against the whole frame. The subject is the salient object a
//! mask model finds (BiRefNet, run by the engine's `subject_mask`); the measure is `cull_measure`'s
//! Laplacian energy, taken only inside that mask and on the same scale, so one limit serves both. A
//! sharp bird on a smooth background has a low whole-frame score and a high subject score; a soft bird
//! on a busy background the other way round. Pure: pixels and a mask in, a reading out.
use crate::cull_measure::{block_stats, merit_of, noise_floor, shrink, work_size, FrameReading, Patch};
use image::RgbImage;

/// the mask value, 0-255, from which a pixel counts as the subject
const MASK_ON: f32 = 127.5;
/// pixels the mask is eroded by at the working size, so that the contrast along the subject's outline
/// (a sharp edge against a sharp background says nothing about the subject's own focus) is left out
const ERODE: usize = 4;
/// a subject smaller than this share of the frame is too little to judge: the frame is measured whole
pub const MIN_SHARE: f64 = 0.01;
/// a subject this much of the frame is the frame
pub const MAX_SHARE: f64 = 0.90;
/// the side of the tiles the subject's texture is read in, at the working size
const TILE: usize = 16;
/// a tile counts when this share of it is inside the eroded mask
const TILE_INSIDE: f64 = 0.7;
/// the fewest tiles that make a full reading
const MIN_TILES: usize = 6;

/// what the mask showed
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SubjectReading {
    /// the share of the frame the mask covers, 0..1
    pub share: f64,
    /// the subject's crispness on the whole frame's scale; None when the subject is too small or too
    /// large to judge, and the frame is then judged as a whole
    pub crispness: Option<f64>,
    /// the box round the mask, normalized; None when the mask is empty
    pub bounds: Option<Patch>,
    /// the mean energy over the subject, and over its sharpest third of tiles, before `crispness` picks one
    pub mean: f64,
    pub top: f64,
}

/// A square erosion by `r`: a pixel stays when every pixel within `r` is set. Two passes, one per axis.
fn erode(on: &[bool], w: usize, h: usize, r: usize) -> Vec<bool> {
    let pass = |src: &[bool], horizontal: bool| -> Vec<bool> {
        let (len, lines) = if horizontal { (w, h) } else { (h, w) };
        let at = |line: usize, i: usize| if horizontal { line * w + i } else { i * w + line };
        let mut out = vec![false; w * h];
        for line in 0..lines {
            // distance to the last unset pixel, so a pixel stays when it is more than `r` from one
            let mut since = usize::MAX;
            let mut last_unset = vec![0usize; len];
            for i in 0..len {
                if !src[at(line, i)] {
                    since = 0;
                } else if since != usize::MAX {
                    since += 1;
                }
                last_unset[i] = since;
            }
            let mut next = usize::MAX;
            for i in (0..len).rev() {
                if !src[at(line, i)] {
                    next = 0;
                } else if next != usize::MAX {
                    next += 1;
                }
                // the frame's own edge is not an outline
                out[at(line, i)] = src[at(line, i)] && last_unset[i] > r && next > r;
            }
        }
        out
    };
    pass(&pass(on, true), false)
}

/// Measures the subject. `mask` is one byte per pixel of `img` (0-255, the probability of the subject).
/// None when the mask does not fit the picture.
pub fn measure_subject(img: &RgbImage, mask: &[u8]) -> Option<SubjectReading> {
    let (w, h) = (img.width() as usize, img.height() as usize);
    if w == 0 || h == 0 || mask.len() != w * h {
        return None;
    }
    let luma: Vec<u8> = img.as_raw().as_chunks::<3>().0.iter().map(|p| ((p[0] as u32 * 77 + p[1] as u32 * 150 + p[2] as u32 * 29 + 128) >> 8) as u8).collect();
    let (ww, wh) = work_size(w, h);
    let grey = shrink(&luma, w, h, ww, wh);
    let soft = shrink(mask, w, h, ww, wh);
    let on: Vec<bool> = soft.iter().map(|&v| v >= MASK_ON).collect();
    let share = on.iter().filter(|&&v| v).count() as f64 / (ww * wh) as f64;
    let bounds = bounds_of(&on, ww, wh);
    let none = |share: f64| Some(SubjectReading { share, bounds, crispness: None, mean: 0.0, top: 0.0 });
    if ww < 3 * TILE || wh < 3 * TILE || !(MIN_SHARE..=MAX_SHARE).contains(&share) {
        return none(share);
    }
    let inside = erode(&on, ww, wh, ERODE);
    let floor = noise_floor(&block_stats(&grey, ww, wh));

    // squared Laplacian per pixel, summed by tile over the pixels inside the eroded mask
    let (tiles_x, tiles_y) = (ww / TILE, wh / TILE);
    let mut sum = vec![0f64; tiles_x * tiles_y];
    let mut count = vec![0u32; tiles_x * tiles_y];
    let (mut all_sum, mut all_count) = (0f64, 0u64);
    for y in 1..wh - 1 {
        let ty = y / TILE;
        for x in 1..ww - 1 {
            if !inside[y * ww + x] {
                continue;
            }
            let l = 4.0 * grey[y * ww + x] - grey[(y - 1) * ww + x] - grey[(y + 1) * ww + x] - grey[y * ww + x - 1] - grey[y * ww + x + 1];
            let e = (l * l) as f64;
            all_sum += e;
            all_count += 1;
            let tx = x / TILE;
            if tx < tiles_x && ty < tiles_y {
                sum[ty * tiles_x + tx] += e;
                count[ty * tiles_x + tx] += 1;
            }
        }
    }
    if all_count < (MIN_SHARE * 0.25 * (ww * wh) as f64) as u64 {
        return none(share);
    }
    let mean = (all_sum / all_count as f64 - floor).max(0.0);
    let mut tiles: Vec<f64> = (0..tiles_x * tiles_y).filter(|&t| count[t] as f64 >= TILE_INSIDE * (TILE * TILE) as f64).map(|t| sum[t] / count[t] as f64).collect();
    if tiles.len() < MIN_TILES {
        // a small subject has no full tiles to read: its mean is all there is
        return Some(SubjectReading { share, bounds, crispness: Some(mean), mean, top: mean });
    }
    tiles.sort_by(|a, b| b.total_cmp(a));
    let third = tiles.len().div_ceil(3);
    let top = (tiles[..third].iter().sum::<f64>() / third as f64 - floor).max(0.0);
    Some(SubjectReading { share, bounds, crispness: Some(subject_score(mean, top)), mean, top })
}

/// The box round the set pixels, as shares of the width and height
fn bounds_of(on: &[bool], w: usize, h: usize) -> Option<Patch> {
    let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0usize, 0usize);
    for y in 0..h {
        for x in 0..w {
            if on[y * w + x] {
                (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
            }
        }
    }
    (x0 != usize::MAX).then(|| Patch { left: x0 as f64 / w as f64, top: y0 as f64 / h as f64, width: (x1 + 1 - x0) as f64 / w as f64, height: (y1 + 1 - y0) as f64 / h as f64 })
}

/// Records what the mask showed in the reading. The subject's crispness also stands for the middle of the frame
/// in `subject_merit`, which a run that looks at every photo ranks by (`FrameReading::ranked`), so frames of a
/// set are ranked by their subject's focus and not by their background's. `merit` stays the whole frame's, so
/// the stored reading is right for every later run.
pub fn apply(reading: &mut FrameReading, subject: &SubjectReading) {
    reading.subject_share = Some(subject.share);
    reading.subject_crispness = subject.crispness;
    reading.subject_box = subject.bounds;
    reading.subject_merit = subject.crispness.map(|c| merit_of(reading.crispness, c, reading.tone));
}

/// The one number a subject is judged by, from its mean energy and that of its sharpest third of tiles.
/// Their geometric mean: a smooth subject with one sharp part (a bird's eye) is not rejected for the
/// smooth rest, as the mean alone would, and a subject soft all over is not kept for the odd
/// sharp tile, as the sharpest third alone would. Chosen on 68 photos (see the bench_corpus test)
fn subject_score(mean: f64, top: f64) -> f64 {
    (mean * top).max(0.0).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{imageops, Rgb};

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u32 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) as u32
        }
    }

    /// 640x480 of random blocks (a texture with edges at every scale)
    fn texture(seed: u64, w: u32, h: u32) -> RgbImage {
        let mut rng = Rng(seed);
        let mut img = RgbImage::new(w, h);
        for by in 0..h.div_ceil(4) {
            for bx in 0..w.div_ceil(4) {
                let v = (rng.next() % 256) as u8;
                for y in by * 4..(by * 4 + 4).min(h) {
                    for x in bx * 4..(bx * 4 + 4).min(w) {
                        img.put_pixel(x, y, Rgb([v, v, v]));
                    }
                }
            }
        }
        img
    }

    /// a frame whose left part is `left` and whose right part is `right`, and the mask of the left part
    fn split(left: &RgbImage, right: &RgbImage, at: u32) -> (RgbImage, Vec<u8>) {
        let (w, h) = (left.width(), left.height());
        let mut img = right.clone();
        let mut mask = vec![0u8; (w * h) as usize];
        for y in 0..h {
            for x in 0..at {
                img.put_pixel(x, y, *left.get_pixel(x, y));
                mask[(y * w + x) as usize] = 255;
            }
        }
        (img, mask)
    }

    #[test]
    fn a_sharp_subject_on_a_smooth_background_reads_sharp() {
        let sharp = texture(1, 640, 480);
        let smooth = imageops::blur(&texture(2, 640, 480), 12.0);
        let (img, mask) = split(&sharp, &smooth, 320);
        let r = measure_subject(&img, &mask).unwrap();
        let whole = crate::cull_measure::measure(&img);
        assert!((r.share - 0.5).abs() < 0.02, "{}", r.share);
        assert!(r.crispness.unwrap() > 2.0 * whole.crispness, "subject {:?} whole {}", r, whole.crispness);
    }

    #[test]
    fn a_soft_subject_on_a_sharp_background_reads_soft() {
        let soft = imageops::blur(&texture(3, 640, 480), 6.0);
        let sharp = texture(4, 640, 480);
        let (img, mask) = split(&soft, &sharp, 320);
        let r = measure_subject(&img, &mask).unwrap();
        let whole = crate::cull_measure::measure(&img);
        assert!(r.crispness.unwrap() < 0.2 * whole.crispness, "subject {:?} whole {}", r, whole.crispness);
    }

    #[test]
    fn the_outline_between_sharp_and_soft_is_not_the_subject() {
        // a soft subject whose border against a sharp background is a hard edge: eroded away
        let soft = imageops::blur(&texture(5, 640, 480), 10.0);
        let sharp = texture(6, 640, 480);
        let (img, mask) = split(&soft, &sharp, 320);
        let r = measure_subject(&img, &mask).unwrap();
        assert!(r.crispness.unwrap() < 30.0, "{:?}", r);
    }

    #[test]
    fn a_subject_too_small_or_as_big_as_the_frame_is_not_judged() {
        let img = texture(7, 640, 480);
        let mut tiny = vec![0u8; 640 * 480];
        for y in 100..110 {
            for x in 100..110 {
                tiny[y * 640 + x] = 255;
            }
        }
        let r = measure_subject(&img, &tiny).unwrap();
        assert!(r.crispness.is_none() && r.share < MIN_SHARE);
        let all = vec![255u8; 640 * 480];
        let r = measure_subject(&img, &all).unwrap();
        assert!(r.crispness.is_none() && r.share > MAX_SHARE);
        assert!(measure_subject(&img, &[0u8; 5]).is_none());
        assert!(measure_subject(&RgbImage::new(0, 0), &[]).is_none());
    }

    #[test]
    fn erosion_takes_the_rim_and_keeps_the_middle() {
        let (w, h) = (40, 30);
        let mut on = vec![false; w * h];
        for y in 5..25 {
            for x in 5..35 {
                on[y * w + x] = true;
            }
        }
        let out = erode(&on, w, h, 3);
        assert!(out[15 * w + 20] && !out[5 * w + 20] && !out[7 * w + 20] && out[8 * w + 20] && !out[15 * w + 7] && out[15 * w + 8]);
        // a mask that reaches the frame's edge keeps it: the frame's border is no outline
        let full = vec![true; w * h];
        assert!(erode(&full, w, h, 3).iter().all(|&v| v));
    }

    /// The corpus benchmark: `IMMAGE_SUBJECT_CORPUS` is a folder of `name.jpg` with `name.mask` (the engine's
    /// `subject_mask` of it); prints each photo's whole-frame, peak and subject readings, tab separated, and
    /// the time the subject measure takes. `cargo test --locked bench_corpus -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_corpus() {
        let Ok(dir) = std::env::var("IMMAGE_SUBJECT_CORPUS") else { return };
        let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jpg")).collect();
        names.sort();
        println!("name\twhole\tcentre\tpeak\tshare\tmean\ttop\tscore\tms");
        for jpg in names {
            let mask = jpg.with_extension("mask");
            let Ok(bytes) = std::fs::read(&mask) else { continue };
            let img = image::open(&jpg).unwrap().to_rgb8();
            let whole = crate::cull_measure::measure(&img);
            let t = std::time::Instant::now();
            let r = measure_subject(&img, &bytes).unwrap();
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            println!(
                "{}\t{:.1}\t{:.1}\t{:.1}\t{:.3}\t{:.1}\t{:.1}\t{}\t{:.1}",
                jpg.file_stem().unwrap().to_string_lossy(),
                whole.crispness,
                whole.crispness_centre,
                whole.peak_crispness,
                r.share,
                r.mean,
                r.top,
                r.crispness.map_or("-".to_string(), |c| format!("{c:.1}")),
                ms
            );
        }
    }

    #[test]
    fn a_small_subject_without_a_full_tile_is_judged_by_its_mean() {
        let sharp = texture(8, 640, 480);
        let mut mask = vec![0u8; 640 * 480];
        // 1.2% of the frame, a band too thin for six 16 px tiles once eroded
        for y in 200..236 {
            for x in 300..400 {
                mask[y * 640 + x] = 255;
            }
        }
        let r = measure_subject(&sharp, &mask).unwrap();
        assert!(r.share >= MIN_SHARE && r.crispness.is_some_and(|c| c > 100.0), "{r:?}");
    }
}
