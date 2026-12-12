// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! What Auto Cull keeps about one photo's picture besides its reading (`cull_measure`): the color
//! layout and the color histogram that `cull_group` compares, taken on one 64x64 squeeze of the
//! analysis preview. Also the tier setting, the layout distance and the embedding cosine the
//! planner uses. Pure functions over decoded pixels.
use crate::cull_group::histogram_of_rgb;
pub use crate::cull_group::LAYOUT_LEN;
use crate::cull_measure::{measure, FrameReading};
use image::{imageops, RgbImage};
use serde::{Deserialize, Serialize};
use specta::Type;

/// How look-alikes are found. `Hash` compares the picture itself and needs no
/// capture time. `Layout` and `Clip` also use the capture time, so two different scenes of the
/// same colors are not one set.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default, Type)]
#[serde(rename_all = "camelCase")]
pub enum SimilarityMode {
    /// the fingerprint only: fast, but a pose change splits a burst
    Hash,
    /// capture time plus a coarse color layout
    #[default]
    Layout,
    /// capture time plus CLIP image embeddings (needs the CLIP pack)
    Clip,
}

/// the grid the color layout is taken on, per side
const LAYOUT_GRID: u32 = 8;
/// the frame is first squeezed to this side, then each grid block averaged
const SQUEEZE_SIDE: u32 = 64;

/// Everything stored per photo: the reading and the two color summaries.
#[derive(Clone, Debug)]
pub struct Features {
    pub reading: FrameReading,
    /// `LAYOUT_LEN` bytes: 8x8 cells of mean R, G and B
    pub layout: Vec<u8>,
    /// 64 bytes: the share of pixels in each 4x4x4 color bin
    pub histogram: Vec<u8>,
}

/// Measures one preview: the reading and both color summaries.
pub fn features_of(image: &RgbImage) -> Features {
    let small = imageops::resize(image, SQUEEZE_SIDE, SQUEEZE_SIDE, imageops::FilterType::Triangle);
    Features { reading: measure(image), layout: layout_of(&small), histogram: histogram_of_rgb(small.as_raw()).to_vec() }
}

/// The squeezed frame as 8x8 cells of mean R, G and B (192 bytes): small movements of the subject
/// barely change it and a different scene does.
fn layout_of(small: &RgbImage) -> Vec<u8> {
    let block = SQUEEZE_SIDE / LAYOUT_GRID;
    let mut sums = vec![0u32; LAYOUT_LEN];
    for (x, y, p) in small.enumerate_pixels() {
        let cell = ((y / block) * LAYOUT_GRID + x / block) as usize * 3;
        for c in 0..3 {
            sums[cell + c] += u32::from(p[c]);
        }
    }
    let area = block * block;
    sums.iter().map(|&s| ((f64::from(s) / f64::from(area)).round()) as u8).collect()
}

/// The color layout of a picture (see `layout_of`), squeezing it first.
#[cfg(test)]
pub fn color_layout(image: &RgbImage) -> Vec<u8> {
    layout_of(&imageops::resize(image, SQUEEZE_SIDE, SQUEEZE_SIDE, imageops::FilterType::Triangle))
}

/// The mean absolute difference of two layouts, 0 (equal) to 1. A layout of
/// another length (never from `color_layout`) is as far as can be.
pub fn layout_distance(a: &[u8], b: &[u8]) -> f64 {
    if a.len() != LAYOUT_LEN || b.len() != LAYOUT_LEN {
        return 1.0;
    }
    a.iter().zip(b).map(|(&x, &y)| f64::from(x.abs_diff(y))).sum::<f64>() / (LAYOUT_LEN as f64 * 255.0)
}

/// The cosine of two embeddings (their dot product when both are unit length,
/// as CLIP's are). -1 for vectors that cannot be compared.
pub fn cosine(a: &[f32], b: &[f32]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return -1.0;
    }
    a.iter().zip(b).map(|(&x, &y)| f64::from(x) * f64::from(y)).sum()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use image::Rgb;

    /// a checkerboard-and-gradient scene with plenty of edges
    pub fn sharp_scene(w: u32, h: u32, seed: u32) -> RgbImage {
        RgbImage::from_fn(w, h, |x, y| {
            let cell = ((x / 4 + y / 4 + seed) % 2) as u8;
            let v: u8 = if cell == 0 { 40 } else { 215 };
            let g = ((x * 255 / w) as u8) / 4;
            Rgb([v.saturating_add(g / 2), v, v.saturating_sub(g / 2)])
        })
    }

    /// large shapes of its own (set by `seed`) under a fine checker texture: a blur removes the
    /// texture, so the crispness falls while the layout and the fingerprint, which follow the
    /// shapes, stay
    pub fn textured_scene(w: u32, h: u32, seed: u32) -> RgbImage {
        let s = seed as f32;
        RgbImage::from_fn(w, h, |x, y| {
            let (fx, fy) = (x as f32 / w as f32, y as f32 / h as f32);
            let base = 128.0 + 70.0 * ((fx * 6.0 + s * 1.7).sin() * (fy * 5.0 + s * 0.9).cos());
            let texture = if (x / 2 + y / 2) % 2 == 0 { 25.0 } else { -25.0 };
            let v = (base + texture).clamp(0.0, 255.0);
            Rgb([v as u8, (v * 0.9) as u8, (255.0 - v * 0.5) as u8])
        })
    }

    #[test]
    fn color_layout_is_192_bytes_and_tells_scenes_apart() {
        let a = color_layout(&sharp_scene(320, 240, 0));
        let b = color_layout(&sharp_scene(320, 240, 1));
        let other = color_layout(&RgbImage::from_pixel(320, 240, Rgb([200, 30, 30])));
        assert_eq!((a.len(), layout_distance(&a, &a)), (LAYOUT_LEN, 0.0));
        assert!(layout_distance(&a, &b) < 0.03, "a shifted checkerboard is the same scene");
        assert!(layout_distance(&a, &other) > 0.2);
        assert_eq!(layout_distance(&a, &a[..10]), 1.0);
    }

    #[test]
    fn features_carry_the_reading_the_layout_and_a_histogram_of_the_same_squeeze() {
        let image = sharp_scene(320, 240, 0);
        let f = features_of(&image);
        assert_eq!(f.layout, color_layout(&image));
        assert_eq!(f.histogram.len(), 64);
        // the shares add up to the whole, give or take the rounding of 64 bins
        let total: u32 = f.histogram.iter().map(|&b| u32::from(b)).sum();
        assert!((255 - 32..=255 + 32).contains(&total), "{total}");
        assert!(f.reading.crispness > 0.0);
        assert!(f.reading.fingerprint().is_some());
    }

    #[test]
    fn cosine_of_unit_vectors_and_of_unlike_lengths() {
        assert!((cosine(&[1.0, 0.0], &[1.0, 0.0]) - 1.0).abs() < 1e-9);
        assert_eq!(cosine(&[1.0], &[1.0, 0.0]), -1.0);
        assert_eq!(cosine(&[], &[]), -1.0);
    }
}
