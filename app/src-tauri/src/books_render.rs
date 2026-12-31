// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! A book's pages as pixels: the one renderer behind the editor's Proof, the
//! files sent to printers and the pictures assistants see, so all three show
//! the same page. It draws books_layout.rs's boxes: each photo (pixels the
//! engine rendered with its edits, passed in, as this file reads no photo) is
//! sampled into its box through its crop, and the words are set in the fonts
//! bundled in src/books/fonts, the ones the editor's CSS loads, with
//! cosmic-text for shaping, wrapping and scripts the bundled fonts lack (taken
//! from the system's fonts). Pure apart from that one font table.

use crate::books::TextStyle;
use crate::books_layout::{Geometry, Item, PageGeom, Rect};
use cosmic_text::{Align, Attrs, Buffer, Color, Family, FontSystem, Metrics, Shaping, Style, SwashCache, Weight, Wrap};
use image::{imageops, Rgb, RgbImage};
use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock};

const PAPER: [f32; 3] = [255.0, 255.0, 255.0];
const MISSING: Rgb<u8> = Rgb([243, 227, 227]);
/// A photo's pixels are never asked for beyond this on their long edge.
pub const MAX_PHOTO_PX: u32 = 12000;

const FONT_FILES: [&[u8]; 5] = [
    include_bytes!("../../src/books/fonts/SourceSerif4-Regular.ttf"),
    include_bytes!("../../src/books/fonts/SourceSerif4-It.ttf"),
    include_bytes!("../../src/books/fonts/SourceSerif4-Semibold.ttf"),
    include_bytes!("../../src/books/fonts/Inter-Regular.ttf"),
    include_bytes!("../../src/books/fonts/Inter-SemiBold.ttf"),
];
const SERIF: &str = "Source Serif 4";
const SANS: &str = "Inter";

struct Fonts {
    system: FontSystem,
    cache: SwashCache,
}

/// The bundled fonts, then the system's for the scripts they lack. Loaded
/// once, on the first page with words (reading the system's fonts takes a
/// moment).
fn fonts() -> &'static Mutex<Fonts> {
    static F: OnceLock<Mutex<Fonts>> = OnceLock::new();
    F.get_or_init(|| {
        let mut db = cosmic_text::fontdb::Database::new();
        for f in FONT_FILES {
            db.load_font_data(f.to_vec());
        }
        db.load_system_fonts();
        Mutex::new(Fonts { system: FontSystem::new_with_locale_and_db("en-US".into(), db), cache: SwashCache::new() })
    })
}

/// The size a photo is needed at, in pixels on its long edge, to fill `rect`
/// (mm) through `crop` on a page drawn at `px_per_mm`.
pub fn needed_px(rect: &Rect, crop: &Rect, px_per_mm: f32) -> u32 {
    let w = rect.w * px_per_mm / crop.w.max(0.01);
    let h = rect.h * px_per_mm / crop.h.max(0.01);
    (w.max(h).ceil() as u32).clamp(16, MAX_PHOTO_PX)
}

/// Each photo on these pages (by its index in the book's photo table) and the
/// largest size it is needed at: what to ask the engine for before drawing.
pub fn needs(geo: &Geometry, pages: &[u32], px_per_mm: f32) -> BTreeMap<u32, u32> {
    let mut need = BTreeMap::new();
    for page in geo.pages.iter().filter(|p| pages.contains(&p.number)) {
        for item in &page.items {
            if let Item::Photo { photo, rect, crop, .. } = item {
                let e = need.entry(*photo).or_insert(0);
                *e = (*e).max(needed_px(rect, crop, px_per_mm));
            }
        }
    }
    need
}

/// The type size in mm of a text box: a share of its box, or a reading size
/// for a page of text. The editor's `textMm` (BookPage.tsx) is the same.
pub fn text_mm(role: &str, box_h: f32, page_h: f32) -> f32 {
    match role {
        "title" => box_h * 0.42,
        "subtitle" => box_h * 0.5,
        "back" | "back-paper" => box_h * 0.5,
        "spine" | "spine-paper" => box_h * 0.42,
        _ if box_h > page_h * 0.2 => (page_h * 0.024).min(6.0),
        _ => box_h * 0.32,
    }
}

/// Page `number` of `geo` at `px_per_mm`: the trim size, or with `bleed` the
/// bleed all round (photos that bleed fill it; the paper is white). `photo`
/// gives a photo's pixels by its index in the book's photo table, or None for
/// one that is missing, drawn as a pale red box. None for a page `geo` lacks.
pub fn page(geo: &Geometry, number: u32, px_per_mm: f32, bleed: bool, photo: &dyn Fn(u32) -> Option<RgbImage>) -> Option<RgbImage> {
    let pg = geo.pages.iter().find(|p| p.number == number)?;
    Some(sheet(geo, pg, PAPER.map(|c| c as u8), px_per_mm, bleed, photo))
}

/// `pg`, which need not be one of `geo`'s pages (the back cover, the spine), on `ground`,
/// at the trim or with the bleed all round.
pub fn sheet(geo: &Geometry, pg: &PageGeom, ground: [u8; 3], px_per_mm: f32, bleed: bool, photo: &dyn Fn(u32) -> Option<RgbImage>) -> RgbImage {
    let b = if bleed { geo.bleed_mm } else { 0.0 };
    let (w, h) = (((geo.width_mm + 2.0 * b) * px_per_mm).round() as u32, ((geo.height_mm + 2.0 * b) * px_per_mm).round() as u32);
    let mut out = RgbImage::from_pixel(w.max(1), h.max(1), Rgb(ground));
    let canvas = Canvas { origin: (-b, -b), px_per_mm };
    draw_page(&mut out, &canvas, geo, pg, photo);
    out
}

/// One line of words, `size_mm` high, centred on a strip `w_mm` by `h_mm` of `ground`: the
/// spine's title before it is turned to run down the spine.
pub fn strip(w_mm: f32, h_mm: f32, ground: [u8; 3], px_per_mm: f32, text: &str, style: TextStyle, role: &str) -> RgbImage {
    let (w, h) = ((w_mm * px_per_mm).round().max(1.0) as u32, (h_mm * px_per_mm).round().max(1.0) as u32);
    let mut out = RgbImage::from_pixel(w, h, Rgb(ground));
    let c = Canvas { origin: (0.0, 0.0), px_per_mm };
    draw_text(&mut out, &c, &Rect { x: 0.0, y: 0.0, w: w_mm, h: h_mm }, text, style, role, f32::MAX, false);
    out
}

/// A spread (or one page alone when `left` or `right` is None) `width` pixels
/// wide, at the trim, with a thin line at the fold: what an assistant sees.
pub fn spread(geo: &Geometry, left: Option<u32>, right: Option<u32>, width: u32, photo: &dyn Fn(u32) -> Option<RgbImage>) -> RgbImage {
    let both = left.is_some() && right.is_some();
    let px_per_mm = width as f32 / (geo.width_mm * if both { 2.0 } else { 1.0 });
    let pw = (geo.width_mm * px_per_mm).round() as u32;
    let h = (geo.height_mm * px_per_mm).round() as u32;
    let mut out = RgbImage::from_pixel(width.max(1), h.max(1), Rgb([60, 60, 60]));
    for (k, n) in [left, right].into_iter().enumerate() {
        let Some(img) = n.and_then(|n| page(geo, n, px_per_mm, false, photo)) else { continue };
        imageops::replace(&mut out, &img, if both { (k as u32 * pw) as i64 } else { 0 }, 0);
    }
    if both {
        for y in 0..out.height() {
            out.put_pixel(pw.min(out.width() - 1), y, Rgb([200, 200, 200]));
        }
    }
    out
}

/// Where the picture's top left pixel is in page millimetres, and its scale.
struct Canvas {
    origin: (f32, f32),
    px_per_mm: f32,
}

impl Canvas {
    /// `r` in pixels, as fractional edges: left, top, right, bottom.
    fn px(&self, r: &Rect) -> (f32, f32, f32, f32) {
        let s = self.px_per_mm;
        ((r.x - self.origin.0) * s, (r.y - self.origin.1) * s, (r.x + r.w - self.origin.0) * s, (r.y + r.h - self.origin.1) * s)
    }
}

fn draw_page(out: &mut RgbImage, c: &Canvas, geo: &Geometry, pg: &PageGeom, photo: &dyn Fn(u32) -> Option<RgbImage>) {
    // the cover's words sit on its photo, in white
    let on_photo = pg.number == 0 && pg.items.iter().any(|i| matches!(i, Item::Photo { .. }));
    for item in &pg.items {
        match item {
            Item::Photo { photo: p, rect, crop, border, .. } => {
                // a print's white edge, under the photo, for one lying over another
                if *border > 0.0 {
                    let e = Rect { x: rect.x - border, y: rect.y - border, w: rect.w + 2.0 * border, h: rect.h + 2.0 * border };
                    fill(out, c.px(&e), Rgb([255, 255, 255]));
                }
                match photo(*p) {
                    Some(src) => draw_photo(out, c, rect, crop, &src),
                    None => fill(out, c.px(rect), MISSING),
                }
            }
            Item::Text { rect, text, style, role } => draw_text(out, c, rect, text, *style, role, geo.height_mm, on_photo),
        }
    }
}

/// Pixel edges to whole pixels inside the picture: x0, y0, x1, y1.
fn clip(out: &RgbImage, (l, t, r, b): (f32, f32, f32, f32)) -> (u32, u32, u32, u32) {
    let cl = |v: f32, m: u32| (v.round().max(0.0) as u32).min(m);
    (cl(l, out.width()), cl(t, out.height()), cl(r, out.width()), cl(b, out.height()))
}

fn fill(out: &mut RgbImage, edges: (f32, f32, f32, f32), color: Rgb<u8>) {
    let (x0, y0, x1, y1) = clip(out, edges);
    for y in y0..y1 {
        for x in x0..x1 {
            out.put_pixel(x, y, color);
        }
    }
}

/// The part of `src` that `crop` names, stretched over `rect`. Each pixel is
/// sampled from the photo directly, so a photo across the spread meets itself
/// at the fold whichever page is drawn. A photo much larger than needed is
/// first scaled down (the engine is asked for the size needed, so that is
/// rare); otherwise bilinear sampling.
fn draw_photo(out: &mut RgbImage, c: &Canvas, rect: &Rect, crop: &Rect, src: &RgbImage) {
    let (l, t, r, b) = c.px(rect);
    let (bw, bh) = ((r - l).max(1e-3), (b - t).max(1e-3));
    let need_w = bw / crop.w.max(1e-3);
    let need_h = bh / crop.h.max(1e-3);
    let scale = (need_w / src.width() as f32).max(need_h / src.height() as f32);
    let small;
    let src = if scale < 0.66 {
        let (w, h) = (((src.width() as f32 * scale).ceil() as u32).max(1), ((src.height() as f32 * scale).ceil() as u32).max(1));
        small = imageops::resize(src, w, h, imageops::FilterType::CatmullRom);
        &small
    } else {
        src
    };
    let (sw, sh) = (src.width() as f32, src.height() as f32);
    let (x0, y0, x1, y1) = clip(out, (l, t, r, b));
    let raw = src.as_raw();
    let stride = src.width() as usize * 3;
    let (mx, my) = (src.width() as usize - 1, src.height() as usize - 1);
    for y in y0..y1 {
        let v = ((y as f32 + 0.5 - t) / bh).clamp(0.0, 1.0);
        let sy = ((crop.y + v * crop.h) * sh - 0.5).clamp(0.0, my as f32);
        let (ya, fy) = (sy.floor() as usize, sy.fract());
        let yb = (ya + 1).min(my);
        for x in x0..x1 {
            let u = ((x as f32 + 0.5 - l) / bw).clamp(0.0, 1.0);
            let sx = ((crop.x + u * crop.w) * sw - 0.5).clamp(0.0, mx as f32);
            let (xa, fx) = (sx.floor() as usize, sx.fract());
            let xb = (xa + 1).min(mx);
            let mut px = [0u8; 3];
            for (ch, o) in px.iter_mut().enumerate() {
                let p = |xx: usize, yy: usize| raw[yy * stride + xx * 3 + ch] as f32;
                let top = p(xa, ya) * (1.0 - fx) + p(xb, ya) * fx;
                let bot = p(xa, yb) * (1.0 - fx) + p(xb, yb) * fx;
                *o = (top * (1.0 - fy) + bot * fy).round() as u8;
            }
            out.put_pixel(x, y, Rgb(px));
        }
    }
}

/// The ink and face of a text box, as books.css draws it.
fn text_look(style: TextStyle, role: &str) -> ([u8; 3], &'static str, Weight, Style, f32, f32) {
    let family = if style == TextStyle::Modern { SANS } else { SERIF };
    let italic = if style == TextStyle::Quiet { Style::Italic } else { Style::Normal };
    let weight = if role == "title" { Weight::SEMIBOLD } else { Weight::NORMAL };
    let ink = match (style, role) {
        // books.css .bk-backcover-title: rgb(226 207 160 / 0.55) on the cloth #1f2a35, rgb(60 50 40 / 0.45) on card #ece7dc
        (_, "back" | "spine") => [138, 133, 112],
        (_, "back-paper" | "spine-paper") => [157, 150, 139],
        (TextStyle::Quiet, _) | (_, "subtitle") => [0x55; 3],
        (_, "caption") => [0x33; 3],
        _ => [0x1c; 3],
    };
    let line = if role == "title" { 1.1 } else { 1.35 };
    let tracking = if role.starts_with("back") || role.starts_with("spine") { 0.14 } else if style == TextStyle::Modern { 0.01 } else { 0.0 };
    (ink, family, weight, italic, line, tracking)
}

/// A page given to words (the title page, a section's opener, the closing
/// page) sets its first line as a heading `LEAD` times the reading size, as
/// BookPage.tsx's PageText does.
const LEAD: f32 = 2.2;

/// A page of words' heading and the rest: the first line, else a one-line
/// opener split at its " · " ("Saturday, 7 February · afternoon").
fn page_text_parts(text: &str) -> (String, String) {
    let mut lines = text.splitn(2, '\n');
    let mut first = lines.next().unwrap_or("").to_string();
    let mut more = lines.next().unwrap_or("").trim().to_string();
    if more.is_empty() {
        if let Some(i) = first.find(" · ").filter(|&i| i > 0) {
            more = first[i + " · ".len()..].to_string();
            first.truncate(i);
        }
    }
    (first, more)
}

/// One run of words set in a text box: its size in pixels, line height and
/// letter spacing as shares of it, and its ink.
struct Block {
    text: String,
    size: f32,
    line: f32,
    tracking: f32,
    ink: [u8; 3],
}

/// Words centred in their box, wrapped at its width, cut at its edges, as
/// the editor shows them. On the cover's photo they are white with a soft
/// shadow.
#[allow(clippy::too_many_arguments)]
fn draw_text(out: &mut RgbImage, c: &Canvas, rect: &Rect, text: &str, style: TextStyle, role: &str, page_h: f32, on_photo: bool) {
    if text.trim().is_empty() {
        return;
    }
    let (l, t, r, b) = c.px(rect);
    let (bw, bh) = (r - l, b - t);
    let size = text_mm(role, rect.h, page_h) * c.px_per_mm;
    if bw < 1.0 || bh < 1.0 || size < 0.5 {
        return;
    }
    let (ink, family, weight, italic, line, tracking) = text_look(style, role);
    // books.css .page-text: a heading and the rest below it, 0.9 em apart, 4% in from each side
    let page_text = role == "caption" && rect.h > page_h * 0.2;
    let (pad, gap, blocks) = if page_text {
        let (first, more) = page_text_parts(text);
        let mut v = vec![Block { text: first, size: size * LEAD, line: 1.12, tracking: -0.005, ink: [0x1d; 3] }];
        if !more.is_empty() {
            v.push(Block { text: more, size, line: 1.35, tracking: 0.02, ink: [0x66; 3] });
        }
        (bw * 0.04, size * 0.9, v)
    } else {
        (0.0, 0.0, vec![Block { text: text.to_string(), size, line, tracking, ink }])
    };
    let (mw, mh) = (bw.ceil() as usize, bh.ceil() as usize);
    let mut masks = Vec::new();
    {
        let mut f = fonts().lock().unwrap_or_else(|e| e.into_inner());
        let Fonts { system, cache } = &mut *f;
        let mut set = Vec::new();
        for bl in &blocks {
            let mut buffer = Buffer::new(system, Metrics::new(bl.size, bl.size * bl.line));
            {
                let mut buffer = buffer.borrow_with(system);
                buffer.set_wrap(Wrap::WordOrGlyph);
                buffer.set_size(Some((bw - 2.0 * pad).max(1.0)), None);
                let attrs = Attrs::new().family(Family::Name(family)).weight(weight).style(italic).letter_spacing(bl.tracking);
                buffer.set_text(&bl.text, &attrs, Shaping::Advanced, Some(Align::Center));
            }
            // measured shaped: cosmic-text 0.19 shapes on the borrowed buffer's layout_runs, not in set_text
            let height = buffer.borrow_with(system).layout_runs().map(|run| run.line_top + run.line_height).fold(0.0f32, f32::max);
            set.push((buffer, height));
        }
        // centred as a block; a block taller than its box is cut at both ends, as CSS does
        let total = set.iter().map(|(_, h)| h).sum::<f32>() + gap * (set.len().saturating_sub(1)) as f32;
        let mut top = (bh - total) / 2.0;
        for ((mut buffer, height), bl) in set.into_iter().zip(&blocks) {
            let mut mask = vec![0f32; mw * mh];
            let (dx, dy) = (pad.round() as i32, top.round() as i32);
            buffer.borrow_with(system).draw(cache, Color::rgb(0, 0, 0), |x, y, w, h, color| {
                let a = color.a() as f32 / 255.0;
                for yy in y + dy..y + dy + h as i32 {
                    for xx in x + dx..x + dx + w as i32 {
                        if xx >= 0 && yy >= 0 && (xx as usize) < mw && (yy as usize) < mh {
                            let m = &mut mask[yy as usize * mw + xx as usize];
                            *m = m.max(a);
                        }
                    }
                }
            });
            masks.push((mask, if on_photo { [255; 3] } else { bl.ink }, bl.size));
            top += height + gap;
        }
    }
    let (ox, oy) = (l.round() as i64, t.round() as i64);
    for (mask, ink, size) in &masks {
        if on_photo {
            // books.css: 0 1px 2px at 0.55 and 0 0 12px at 0.35, at the editor's ~16px type
            let near = shifted(&blurred(mask, mw, mh, size * 0.06), mw, mh, (size * 0.06).round() as usize);
            let far = blurred(mask, mw, mh, size * 0.4);
            composite(out, (ox, oy), (&far, mw), [0; 3], 0.35);
            composite(out, (ox, oy), (&near, mw), [0; 3], 0.55);
        }
        composite(out, (ox, oy), (mask, mw), *ink, 1.0);
    }
}

/// `mask` (`mw` pixels wide) laid on `out` at `at` in `ink`.
fn composite(out: &mut RgbImage, at: (i64, i64), (mask, mw): (&[f32], usize), ink: [u8; 3], opacity: f32) {
    let (ox, oy) = at;
    let mh = mask.len() / mw.max(1);
    for my in 0..mh {
        let y = oy + my as i64;
        if y < 0 || y >= out.height() as i64 {
            continue;
        }
        for mx in 0..mw {
            let x = ox + mx as i64;
            let a = mask[my * mw + mx] * opacity;
            if a <= 0.0 || x < 0 || x >= out.width() as i64 {
                continue;
            }
            let p = out.get_pixel_mut(x as u32, y as u32);
            for (c, k) in p.0.iter_mut().zip(ink) {
                *c = (*c as f32 * (1.0 - a) + k as f32 * a).round() as u8;
            }
        }
    }
}

/// The mask moved down by `dy` pixels.
fn shifted(mask: &[f32], mw: usize, mh: usize, dy: usize) -> Vec<f32> {
    let mut out = vec![0f32; mw * mh];
    for y in dy..mh {
        out[y * mw..(y + 1) * mw].copy_from_slice(&mask[(y - dy) * mw..(y - dy + 1) * mw]);
    }
    out
}

/// A Gaussian blur of about `sigma` pixels, as three box blurs each way.
fn blurred(mask: &[f32], mw: usize, mh: usize, sigma: f32) -> Vec<f32> {
    let r = ((sigma * 0.85).round() as usize).max(1);
    let mut a = mask.to_vec();
    let mut tmp = vec![0f32; a.len()];
    for _ in 0..3 {
        box_pass(&a, &mut tmp, mw, mh, r, true);
        box_pass(&tmp, &mut a, mw, mh, r, false);
    }
    a
}

fn box_pass(src: &[f32], dst: &mut [f32], mw: usize, mh: usize, r: usize, rows: bool) {
    let (n, m) = if rows { (mh, mw) } else { (mw, mh) };
    let at = |i: usize, j: usize| if rows { i * mw + j } else { j * mw + i };
    let norm = 1.0 / (2 * r + 1) as f32;
    for i in 0..n {
        let mut sum = 0f32;
        for j in 0..=r.min(m - 1) {
            sum += src[at(i, j)];
        }
        for j in 0..m {
            dst[at(i, j)] = sum * norm;
            if j + r + 1 < m {
                sum += src[at(i, j + r + 1)];
            }
            if j >= r {
                sum -= src[at(i, j - r)];
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn geo(items: Vec<Item>, bleed: f32) -> Geometry {
        Geometry { width_mm: 100.0, height_mm: 100.0, bleed_mm: bleed, adapted: vec![],
                   pages: vec![PageGeom { number: 2, layout: None, chosen: None, items }] }
    }
    fn photo(rect: Rect, crop: Rect) -> Item {
        Item::Photo { slot: 0, photo: 0, rect, crop, keep: 1.0, across: false, border: 0.0 }
    }
    const WHOLE: Rect = Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };

    #[test]
    fn a_photo_fills_its_box_through_its_crop() {
        // left half red, right half blue; the crop shows only the right half
        let mut src = RgbImage::from_pixel(20, 10, Rgb([255, 0, 0]));
        for y in 0..10 { for x in 10..20 { src.put_pixel(x, y, Rgb([0, 0, 255])); } }
        let g = geo(vec![photo(Rect { x: 10.0, y: 10.0, w: 50.0, h: 50.0 }, Rect { x: 0.5, y: 0.0, w: 0.5, h: 1.0 })], 3.0);
        let img = page(&g, 2, 2.0, false, &|_| Some(src.clone())).unwrap();
        assert_eq!(img.dimensions(), (200, 200));
        assert_eq!(*img.get_pixel(25, 25), Rgb([0, 0, 255]));
        assert_eq!(*img.get_pixel(110, 110), Rgb([0, 0, 255]));
        // paper outside the box
        assert_eq!(*img.get_pixel(150, 150), Rgb([255, 255, 255]));
        assert!(page(&g, 3, 2.0, false, &|_| None).is_none());
    }

    #[test]
    fn a_page_of_words_heads_with_its_first_line_as_the_editor_does() {
        assert_eq!(page_text_parts("Saturday, 7 February · afternoon"), ("Saturday, 7 February".into(), "afternoon".into()));
        assert_eq!(page_text_parts("The end\nThanks for reading\n"), ("The end".into(), "Thanks for reading".into()));
        assert_eq!(page_text_parts("Just one line"), ("Just one line".into(), String::new()));
        // the heading is set far larger than the same words as a caption: count the rows with ink
        let rows = |role: &str, h: f32| -> usize {
            let rect = Rect { x: 10.0, y: 50.0 - h / 2.0, w: 80.0, h };
            let g = geo(vec![Item::Text { rect, text: "Day".into(), style: TextStyle::Classic, role: role.into() }], 0.0);
            let img = page(&g, 2, 4.0, false, &|_| None).unwrap();
            (0..img.height()).filter(|&y| (0..img.width()).any(|x| img.get_pixel(x, y)[0] < 128)).count()
        };
        // a 40 mm box is a page of words (over a fifth of the page): reading size 2.4 mm, 9.6 px here; "Day" set at
        // that size inks about 10 rows, as the heading over twice that
        let heading = rows("caption", 40.0);
        assert!(heading > 16, "heading {heading} rows");
        // the heading and the line under it are two bands of ink with paper between, never one over the other
        let rect = Rect { x: 10.0, y: 30.0, w: 80.0, h: 40.0 };
        let g = geo(vec![Item::Text { rect, text: "Saturday, 7 February\nafternoon".into(), style: TextStyle::Classic, role: "caption".into() }], 0.0);
        let img = page(&g, 2, 4.0, false, &|_| None).unwrap();
        let inked: Vec<bool> = (0..img.height()).map(|y| (0..img.width()).any(|x| img.get_pixel(x, y)[0] < 200)).collect();
        let bands = inked.windows(2).filter(|w| w[1] && !w[0]).count() + usize::from(inked[0]);
        assert_eq!(bands, 2, "heading and line under it: {bands} bands of ink");
    }

    #[test]
    fn bleed_adds_the_margin_that_a_full_bleed_photo_fills() {
        let g = geo(vec![photo(Rect { x: -3.0, y: -3.0, w: 106.0, h: 106.0 }, WHOLE)], 3.0);
        let green = RgbImage::from_pixel(50, 50, Rgb([0, 200, 0]));
        let trim = page(&g, 2, 1.0, false, &|_| Some(green.clone())).unwrap();
        let bled = page(&g, 2, 1.0, true, &|_| Some(green.clone())).unwrap();
        assert_eq!(trim.dimensions(), (100, 100));
        assert_eq!(bled.dimensions(), (106, 106));
        assert_eq!(*bled.get_pixel(0, 0), Rgb([0, 200, 0]));
        assert_eq!(*bled.get_pixel(105, 105), Rgb([0, 200, 0]));
    }

    #[test]
    fn a_missing_photo_is_a_pale_red_box() {
        let g = geo(vec![photo(Rect { x: 0.0, y: 0.0, w: 50.0, h: 50.0 }, WHOLE)], 0.0);
        let img = page(&g, 2, 1.0, false, &|_| None).unwrap();
        assert_eq!(*img.get_pixel(10, 10), MISSING);
    }

    #[test]
    fn words_are_drawn_inside_their_box_and_nowhere_else() {
        let rect = Rect { x: 10.0, y: 40.0, w: 80.0, h: 20.0 };
        let g = geo(vec![Item::Text { rect, text: "Summer by the sea".into(), style: TextStyle::Classic, role: "title".into() }], 0.0);
        let img = page(&g, 2, 4.0, false, &|_| None).unwrap();
        let (mut inside, mut outside) = (0, 0);
        for (x, y, p) in img.enumerate_pixels() {
            if p.0[0] < 128 {
                let (mx, my) = (x as f32 / 4.0, y as f32 / 4.0);
                if mx >= rect.x && mx <= rect.x + rect.w && my >= rect.y && my <= rect.y + rect.h { inside += 1 } else { outside += 1 }
            }
        }
        assert!(inside > 500, "the title was drawn ({inside} dark pixels)");
        assert_eq!(outside, 0);
    }

    #[test]
    fn the_bundled_fonts_are_the_ones_found() {
        let f = fonts().lock().unwrap();
        let db = f.system.db();
        for family in [SERIF, SANS] {
            let q = cosmic_text::fontdb::Query { families: &[cosmic_text::fontdb::Family::Name(family)], ..Default::default() };
            assert!(db.query(&q).is_some(), "{family} is loaded");
        }
    }

    #[test]
    fn needs_takes_the_largest_size_a_photo_is_used_at() {
        let g = geo(vec![photo(Rect { x: 0.0, y: 0.0, w: 50.0, h: 25.0 }, Rect { x: 0.0, y: 0.0, w: 0.5, h: 1.0 })], 0.0);
        assert_eq!(needs(&g, &[2], 2.0).get(&0), Some(&200));
        assert!(needs(&g, &[3], 2.0).is_empty());
    }

    /// A look at the renderer: `IMMAGE_BOOK_RENDER_OUT=dir cargo test render_sample -- --ignored`
    #[test]
    #[ignore]
    fn render_sample() {
        let Ok(dir) = std::env::var("IMMAGE_BOOK_RENDER_OUT") else { return };
        let mut src = RgbImage::new(300, 200);
        for (x, y, p) in src.enumerate_pixels_mut() { *p = Rgb([(x * 255 / 300) as u8, (y * 255 / 200) as u8, 140]); }
        for (k, style) in [TextStyle::Classic, TextStyle::Modern, TextStyle::Quiet].into_iter().enumerate() {
            let t = |rect, text: &str, role: &str| Item::Text { rect, text: text.into(), style, role: role.into() };
            let g = Geometry { width_mm: 203.2, height_mm: 254.0, bleed_mm: 3.175, adapted: vec![], pages: vec![
                PageGeom { number: 0, layout: None, chosen: None, items: vec![
                    photo(Rect { x: -3.175, y: -3.175, w: 209.55, h: 260.35 }, Rect { x: 0.1, y: 0.0, w: 0.6, h: 1.0 }),
                    t(Rect { x: 15.0, y: 177.8, w: 173.2, h: 35.6 }, "Once Around the Wheel", "title"),
                    t(Rect { x: 15.0, y: 213.4, w: 173.2, h: 15.2 }, "Summer 2026 · été · 夏の旅", "subtitle")] },
                PageGeom { number: 2, layout: None, chosen: None, items: vec![
                    photo(Rect { x: 15.0, y: 15.0, w: 173.2, h: 150.0 }, Rect { x: 0.0, y: 0.0, w: 1.0, h: 0.75 }),
                    t(Rect { x: 15.0, y: 175.0, w: 173.2, h: 20.0 }, "The ferry left at dawn; by noon the island was a grey line behind us. 港を出た朝。", "caption"),
                    t(Rect { x: 15.0, y: 200.0, w: 173.2, h: 60.0 }, "A long page of words, set at a reading size, wraps across the width of its box and is centred as a block.\nA second paragraph. שלום עולם — مرحبا بالعالم", "caption")] }] };
            for n in [0, 2] {
                let img = page(&g, n, 4.0, true, &|_| Some(src.clone())).unwrap();
                img.save(format!("{dir}/style{k}-page{n}.jpg")).unwrap();
            }
        }
    }
}
