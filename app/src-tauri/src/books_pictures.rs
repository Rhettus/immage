// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Pictures the assistant's book tools send (books_mcp.rs) besides pages
//! (books_render.rs draws those): a numbered contact sheet, and one photo
//! fitted to a size. Pure: the photos come in as RGB thumbnails the engine
//! rendered with their edits, so this file never reads a photo.

use image::{imageops, Rgb, RgbImage};

/// A photo's pixels as the engine rendered them.
pub struct Thumb {
    pub rgb: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

impl Thumb {
    fn image(&self) -> Option<RgbImage> {
        RgbImage::from_raw(self.width, self.height, self.rgb.clone())
    }
}

const SHEET_BG: Rgb<u8> = Rgb([30, 30, 30]);
const MISSING: Rgb<u8> = Rgb([120, 60, 60]);

/// Photos in a grid, each with its number (1, 2, ...) in the top left
/// corner. `cell` is the square each photo is fitted into.
pub fn contact_sheet(thumbs: &[Option<Thumb>], columns: u32, cell: u32) -> RgbImage {
    let columns = columns.clamp(1, 12);
    let rows = (thumbs.len() as u32).div_ceil(columns).max(1);
    let gap = (cell / 24).max(4);
    let mut sheet = RgbImage::from_pixel(columns * (cell + gap) + gap, rows * (cell + gap) + gap, SHEET_BG);
    for (i, t) in thumbs.iter().enumerate() {
        let (col, row) = (i as u32 % columns, i as u32 / columns);
        let (x0, y0) = (gap + col * (cell + gap), gap + row * (cell + gap));
        match t.as_ref().and_then(Thumb::image) {
            Some(img) => {
                let s = (cell as f32 / img.width().max(img.height()) as f32).min(1.0);
                let (w, h) = (((img.width() as f32 * s).round() as u32).max(1), ((img.height() as f32 * s).round() as u32).max(1));
                let small = imageops::resize(&img, w, h, imageops::FilterType::Triangle);
                imageops::replace(&mut sheet, &small, (x0 + (cell - w) / 2) as i64, (y0 + (cell - h) / 2) as i64);
            }
            None => fill(&mut sheet, x0 as i64, y0 as i64, cell, cell, MISSING),
        }
        label(&mut sheet, x0, y0, &(i + 1).to_string(), (cell / 60).max(2));
    }
    sheet
}

/// One photo scaled to fit `size` on its long edge (never up).
pub fn fitted(t: &Thumb, size: u32) -> Option<RgbImage> {
    let img = t.image()?;
    let s = (size as f32 / img.width().max(img.height()) as f32).min(1.0);
    if s >= 1.0 {
        return Some(img);
    }
    let (w, h) = (((img.width() as f32 * s).round() as u32).max(1), ((img.height() as f32 * s).round() as u32).max(1));
    Some(imageops::resize(&img, w, h, imageops::FilterType::Triangle))
}

fn fill(out: &mut RgbImage, x: i64, y: i64, w: u32, h: u32, c: Rgb<u8>) {
    let (x1, y1) = ((x + w as i64).min(out.width() as i64), (y + h as i64).min(out.height() as i64));
    for yy in y.max(0)..y1 {
        for xx in x.max(0)..x1 {
            out.put_pixel(xx as u32, yy as u32, c);
        }
    }
}

// digits 0-9 as 3x5 bitmaps, one row per 3 bits
const DIGITS: [[u8; 5]; 10] = [
    [0b111, 0b101, 0b101, 0b101, 0b111],
    [0b010, 0b110, 0b010, 0b010, 0b111],
    [0b111, 0b001, 0b111, 0b100, 0b111],
    [0b111, 0b001, 0b111, 0b001, 0b111],
    [0b101, 0b101, 0b111, 0b001, 0b001],
    [0b111, 0b100, 0b111, 0b001, 0b111],
    [0b111, 0b100, 0b111, 0b101, 0b111],
    [0b111, 0b001, 0b010, 0b010, 0b010],
    [0b111, 0b101, 0b111, 0b101, 0b111],
    [0b111, 0b101, 0b111, 0b001, 0b111],
];

/// A number in white on a black box at (x, y), `scale` pixels per dot.
fn label(out: &mut RgbImage, x: u32, y: u32, text: &str, scale: u32) {
    let digits: Vec<usize> = text.bytes().filter(u8::is_ascii_digit).map(|b| (b - b'0') as usize).collect();
    let pad = scale * 2;
    let w = digits.len() as u32 * 4 * scale - scale + 2 * pad;
    let h = 5 * scale + 2 * pad;
    fill(out, x as i64, y as i64, w, h, Rgb([0, 0, 0]));
    for (k, d) in digits.iter().enumerate() {
        for (row, bits) in DIGITS[*d].iter().enumerate() {
            for col in 0..3 {
                if bits & (0b100 >> col) != 0 {
                    fill(out, (x + pad + (k as u32 * 4 + col) * scale) as i64, (y + pad + row as u32 * scale) as i64, scale, scale, Rgb([255, 255, 255]));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thumb(w: u32, h: u32, c: u8) -> Thumb {
        Thumb { rgb: vec![c; (w * h * 3) as usize], width: w, height: h }
    }

    #[test]
    fn a_sheet_has_a_cell_for_each_photo_and_a_number_on_each() {
        let thumbs = vec![Some(thumb(300, 200, 200)), None, Some(thumb(200, 300, 100))];
        let s = contact_sheet(&thumbs, 2, 100);
        // two columns, two rows of 100 px cells and 4 px gaps
        assert_eq!((s.width(), s.height()), (2 * 104 + 4, 2 * 104 + 4));
        // the number's black box in the corner of the first cell, a photo pixel in its middle
        assert_eq!(*s.get_pixel(5, 5), Rgb([0, 0, 0]));
        assert_eq!(*s.get_pixel(54, 54), Rgb([200, 200, 200]));
        // the missing one is marked
        assert_eq!(*s.get_pixel(104 + 4 + 50, 54), MISSING);
    }

    #[test]
    fn fitting_never_enlarges() {
        let t = thumb(400, 200, 9);
        assert_eq!(fitted(&t, 100).map(|i| i.dimensions()), Some((100, 50)));
        assert_eq!(fitted(&t, 1000).map(|i| i.dimensions()), Some((400, 200)));
    }
}
