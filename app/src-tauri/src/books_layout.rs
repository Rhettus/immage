// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Where everything goes on a book's pages, in millimetres, and what to know
//! before printing it. The one place that decides layout: the editor draws
//! these boxes, and the engine renders the same boxes for previews and the PDF,
//! so what is seen is what prints. Also the first draft of a book made by hand,
//! and the edits (`Op`) the app and assistants make.

use crate::books::{Binding, Book, Cover, Fit, Layout, Page, PhotoRef, Slot, Spread, TextStyle, MAX_FREE};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;
use std::sync::OnceLock;

/// A full page keeps at least this share of its photo; below it the page
/// shows the photo whole with a white border instead (B6: "more than about 40%
/// lost").
pub const KEEP_MIN: f32 = 0.6;
pub const DEFAULT_SIZE: &str = "any.8x10";

#[derive(Deserialize, Clone, Debug)]
pub struct PageRule {
    pub min: u32,
    /// 0 = no limit known
    pub max: u32,
    pub multiple: u32,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Printer {
    pub pages: BTreeMap<String, PageRule>,
    /// the cover is the book's first page and the back its last, as in a mini zine folded
    /// from one sheet: pages 1 and the last have no place in print
    #[serde(default)]
    pub self_cover: bool,
}

/// Whether `book`'s printer prints its cover as the first page (`Printer::self_cover`).
pub fn self_cover(book: &Book) -> bool {
    formats().printers.get(&size_of(book).printer).is_some_and(|p| p.self_cover)
}

#[derive(Deserialize, Serialize, Type, Clone, Debug)]
pub struct BookSize {
    pub id: String,
    pub printer: String,
    #[specta(type = serde_json::Number)]
    pub width_mm: f32,
    #[specta(type = serde_json::Number)]
    pub height_mm: f32,
    #[specta(type = serde_json::Number)]
    pub bleed_mm: f32,
    pub bindings: Vec<Binding>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub checked: Option<String>,
}

#[derive(Deserialize)]
pub struct Formats {
    pub printers: BTreeMap<String, Printer>,
    pub sizes: Vec<BookSize>,
    pub guides: Guides,
}

/// The print guides: the safe area every edge keeps and what each binding's fold hides
/// (formats.json `guides`; the editor draws them, bookGuides.ts)
#[derive(Deserialize)]
pub struct Guides {
    pub safe_mm: f32,
    pub gutter_mm: BTreeMap<String, f32>,
}

/// What page `number` keeps clear of its trim, in mm, [left, top, right, bottom]: the
/// safe area, and on the bound side (a right-hand page's left) the binding's fold.
pub fn insets(binding: Binding, number: u32) -> [f32; 4] {
    let g = &formats().guides;
    let s = g.safe_mm;
    let fold = g.gutter_mm.get(binding.name()).copied().unwrap_or(0.0).max(s);
    match number {
        0 => [s; 4],
        n if n % 2 == 1 => [fold, s, s, s],
        _ => [s, s, fold, s],
    }
}

/// The insets of a page whose side is not known yet: the fold on both sides.
pub fn insets_any(binding: Binding) -> [f32; 4] {
    let [l, t, _, b] = insets(binding, 1);
    [l, t, l, b]
}

pub fn formats() -> &'static Formats {
    static F: OnceLock<Formats> = OnceLock::new();
    F.get_or_init(|| serde_json::from_str(include_str!("../../src/books/formats.json")).expect("books/formats.json"))
}

/// Sizes taken out, and the same trim and bleed that stand in for them, so a book made in
/// one keeps its layout: Blurb's print API was removed (no way to check files against it).
const RETIRED: &[(&str, &str)] = &[("blurb.10x8", "any.10x8"), ("blurb.11x8.5", "lulu.11x8.5")];

/// The book's trim size and bleed; a custom size wins, a retired id is its stand-in, an
/// unknown id is the default.
pub fn size_of(book: &Book) -> BookSize {
    if let Some(c) = &book.custom_size {
        return BookSize {
            id: "custom".into(),
            printer: "any".into(),
            width_mm: c.width_mm.clamp(50.0, 600.0),
            height_mm: c.height_mm.clamp(50.0, 600.0),
            bleed_mm: c.bleed_mm.clamp(0.0, 10.0),
            bindings: vec![Binding::Hardcover, Binding::Layflat, Binding::Softcover, Binding::Zine],
            source: None,
            checked: None,
        };
    }
    let f = formats();
    f.sizes
        .iter()
        .find(|s| s.id == book.size)
        .or_else(|| RETIRED.iter().find(|r| r.0 == book.size).and_then(|r| f.sizes.iter().find(|s| s.id == r.1)))
        .or_else(|| f.sizes.iter().find(|s| s.id == DEFAULT_SIZE))
        .cloned()
        .expect("default size")
}

pub fn page_rule(book: &Book) -> PageRule {
    let size = size_of(book);
    formats()
        .printers
        .get(&size.printer)
        .and_then(|p| p.pages.get(book.binding.name()))
        .cloned()
        .unwrap_or(PageRule { min: 0, max: 0, multiple: 2 })
}

/// x, y, width, height in millimetres from the page's top left at the trim
/// line; a full-bleed box starts at minus the bleed.
#[derive(Serialize, Type, Clone, Copy, Debug, PartialEq)]
#[serde(rename = "BookRect")]
pub struct Rect {
    #[specta(type = serde_json::Number)]
    pub x: f32,
    #[specta(type = serde_json::Number)]
    pub y: f32,
    #[specta(type = serde_json::Number)]
    pub w: f32,
    #[specta(type = serde_json::Number)]
    pub h: f32,
}

#[derive(Serialize, Type, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
#[serde(rename = "BookItem")]
pub enum Item {
    Photo {
        /// the slot's index on its page, or 0 for a photo across the spread
        slot: u32,
        photo: u32,
        #[serde(rename = "box")]
        rect: Rect,
        /// the part of the photo shown, as fractions of its width and height
        crop: Rect,
        /// the share of the photo's area that shows
        #[specta(type = serde_json::Number)]
        keep: f32,
        across: bool,
        /// the white edge round a photo lying over another, in mm; 0 for none
        #[specta(type = serde_json::Number)]
        border: f32,
    },
    Text {
        #[serde(rename = "box")]
        rect: Rect,
        text: String,
        style: TextStyle,
        /// "title", "subtitle" or "caption"
        role: String,
    },
}

#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookPageGeom")]
pub struct PageGeom {
    /// 0 is the front cover, then 1.. as a printer counts them
    pub number: u32,
    /// the layout drawn, which may differ from the one chosen (a full page
    /// that would lose too much of its photo is drawn with a border)
    pub layout: Option<Layout>,
    pub chosen: Option<Layout>,
    pub items: Vec<Item>,
}

#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookGeometry")]
pub struct Geometry {
    #[specta(type = serde_json::Number)]
    pub width_mm: f32,
    #[specta(type = serde_json::Number)]
    pub height_mm: f32,
    #[specta(type = serde_json::Number)]
    pub bleed_mm: f32,
    pub pages: Vec<PageGeom>,
    /// pages whose drawn layout differs from the one chosen
    pub adapted: Vec<u32>,
}

fn fit(area: Rect, aspect: f32, valign: f32) -> Rect {
    let (mut w, mut h) = (area.w, area.w / aspect);
    if h > area.h {
        h = area.h;
        w = h * aspect;
    }
    Rect { x: area.x + (area.w - w) / 2.0, y: area.y + (area.h - h) * valign, w, h }
}

/// The part of a photo of `aspect` that covers a box of `bx` x `by`, keeping
/// `focus` in view as near the middle as the photo allows.
pub fn cover_crop(aspect: f32, bx: f32, by: f32, focus: [f32; 2]) -> (Rect, f32) {
    let ba = bx / by;
    let (cw, ch) = if aspect > ba { (ba / aspect, 1.0) } else { (1.0, aspect / ba) };
    let x = (focus[0].clamp(0.0, 1.0) - cw / 2.0).clamp(0.0, 1.0 - cw);
    let y = (focus[1].clamp(0.0, 1.0) - ch / 2.0).clamp(0.0, 1.0 - ch);
    (Rect { x, y, w: cw, h: ch }, cw * ch)
}

/// The crop of a photo of `aspect` filling the trim `w` x `h` plus bleed `b`, with its
/// `subject` inside the page's `ins` (`insets`): the crop slides from `focus` only as far
/// as that needs. None when the photo can't keep the subject inside.
pub fn subject_crop(aspect: f32, subject: [f32; 4], focus: [f32; 2], w: f32, h: f32, b: f32, ins: [f32; 4]) -> Option<Rect> {
    let (bw, bh) = (w + 2.0 * b, h + 2.0 * b);
    let (c, _) = cover_crop(aspect, bw, bh, focus);
    // the crop's start on one axis: the subject [s0, s0 + sl] lands between lo and hi mm from the trim
    let axis = |start: f32, len: f32, s0: f32, sl: f32, lo: f32, hi: f32, box_mm: f32| -> Option<f32> {
        let min = (s0 + sl - len * (hi + b) / box_mm).max(0.0);
        let max = (s0 - len * (lo + b) / box_mm).min(1.0 - len);
        (min <= max + 1e-4).then(|| start.clamp(min, max.max(min)))
    };
    let x = axis(c.x, c.w, subject[0], subject[2], ins[0], w - ins[2], bw)?;
    let y = axis(c.y, c.h, subject[1], subject[3], ins[1], h - ins[3], bh)?;
    Some(Rect { x, y, ..c })
}

/// The share of a photo a box of `ba` keeps when it covers the box.
pub fn keep(aspect: f32, ba: f32) -> f32 {
    (aspect / ba).min(ba / aspect)
}

const WHOLE: Rect = Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };

fn margin(w: f32, h: f32) -> f32 {
    w.min(h) * 0.12
}

/// the white round a bordered photo or a page of two: thin, so the photo is large
fn photo_margin(w: f32, h: f32) -> f32 {
    w.min(h) * 0.07
}

/// the white round a bordered photo or a page of two, clear of the safe area and, on the
/// bound side, of the fold by `GUIDE_ROOM`
fn photo_area(w: f32, h: f32, ins: [f32; 4]) -> Rect {
    let pm = photo_margin(w, h);
    let [l, t, r, b] = ins.map(|i| pm.max(i + GUIDE_ROOM));
    Rect { x: l, y: t, w: w - l - r, h: h - t - b }
}

/// Whether `p` prints soft (under 200 pixels per inch, the `soft` check) even in the
/// smallest place this book has for a photo: half a right-hand page of two.
pub fn prints_soft_everywhere(book: &Book, p: &PhotoRef) -> bool {
    if p.w == 0 || p.h == 0 {
        return false;
    }
    let size = size_of(book);
    let (w, h) = (size.width_mm, size.height_mm);
    let a = photo_area(w, h, insets(book.binding, 1));
    let gap = photo_margin(w, h) * 0.6;
    let (sw, sh) = if h >= w { (a.w, (a.h - gap) / 2.0) } else { ((a.w - gap) / 2.0, a.h) };
    let printed_w = sw.min(sh * p.aspect());
    p.w as f32 / (printed_w / 25.4) < 200.0
}

/// how far inside a guide a framed photo or its words stay, in mm
const GUIDE_ROOM: f32 = 2.0;

/// a bordered photo (with its caption) sits a little above the middle, where the eye
/// puts the middle of a page
const OPTICAL: f32 = 0.42;

/// the least share of a photo a full page keeps when the photo's subject still fits
/// (`full_fits`); below `KEEP_MIN`, only then
pub const KEEP_SUBJECT: f32 = 0.45;

/// Whether `p` fills a trim of `w` x `h` with bleed `b`: with a subject found, the
/// subject stays inside the page's `ins` (the safe area and the fold) and the page keeps
/// at least `KEEP_SUBJECT` of the frame; with none, it keeps `KEEP_MIN`.
pub fn full_fits(p: &PhotoRef, focus: [f32; 2], w: f32, h: f32, b: f32, ins: [f32; 4]) -> bool {
    let aspect = p.aspect();
    let k = keep(aspect, (w + 2.0 * b) / (h + 2.0 * b));
    match p.insight.as_ref().and_then(|i| i.subject_for(aspect)) {
        Some(s) => k >= KEEP_SUBJECT && subject_crop(aspect, s, focus, w, h, b, ins).is_some(),
        None => k >= KEEP_MIN,
    }
}

/// The crop a full page shows: round the subject when one is known, else round `focus`.
fn full_crop(p: Option<&PhotoRef>, focus: [f32; 2], w: f32, h: f32, b: f32, ins: [f32; 4]) -> (Rect, f32) {
    let aspect = p.map(PhotoRef::aspect).unwrap_or(1.5);
    let cover = cover_crop(aspect, w + 2.0 * b, h + 2.0 * b, focus);
    match p.and_then(|p| p.insight.as_ref()).and_then(|i| i.subject_for(aspect)) {
        Some(s) => subject_crop(aspect, s, focus, w, h, b, ins).map(|c| (c, c.w * c.h)).unwrap_or(cover),
        None => cover,
    }
}

pub(crate) fn photo_item(book: &Book, slot: u32, s: &Slot, rect: Rect, cover: bool, across: bool) -> Item {
    let aspect = book.photos.get(s.photo as usize).map(PhotoRef::aspect).unwrap_or(1.5);
    let (crop, keep) = if cover { cover_crop(aspect, rect.w, rect.h, s.focus) } else { (WHOLE, 1.0) };
    Item::Photo { slot, photo: s.photo, rect, crop, keep, across, border: 0.0 }
}

/// The white edge round a photo lying over another, like a print's: thin.
fn print_edge(w: f32, h: f32) -> f32 {
    w.min(h) * 0.012
}

/// A photo in its frame `rect` as its slot asks: filling the frame round its focus, or
/// whole inside it (centred); `fill` is the layout's own way when the slot names none.
fn framed(book: &Book, slot: u32, s: &Slot, rect: Rect, fill: bool, valign: f32, border: f32) -> Item {
    let fill = match s.fit {
        Some(Fit::Fill) => true,
        Some(Fit::Whole) => false,
        None => fill,
    };
    let aspect = book.photos.get(s.photo as usize).map(PhotoRef::aspect).unwrap_or(1.5);
    let rect = if fill { rect } else { fit(rect, aspect, valign) };
    match photo_item(book, slot, s, rect, fill, false) {
        Item::Photo { slot, photo, rect, crop, keep, across, .. } => Item::Photo { slot, photo, rect, crop, keep, across, border },
        other => other,
    }
}

/// `n` cells of `area` in `cols` columns, row by row, `gap` apart.
fn grid(area: Rect, cols: usize, rows: usize, gap: f32) -> Vec<Rect> {
    let cw = (area.w - gap * (cols - 1) as f32) / cols as f32;
    let ch = (area.h - gap * (rows - 1) as f32) / rows as f32;
    (0..rows * cols)
        .map(|i| Rect { x: area.x + (i % cols) as f32 * (cw + gap), y: area.y + (i / cols) as f32 * (ch + gap), w: cw, h: ch })
        .collect()
}

/// A wide area's cells as fractions (x, y, w, h); a tall one's are the same turned.
fn cells(area: Rect, wide: &[[f32; 4]]) -> Vec<Rect> {
    wide.iter()
        .map(|&[x, y, w, h]| {
            let [x, y, w, h] = if area.w >= area.h { [x, y, w, h] } else { [y, x, h, w] };
            Rect { x: area.x + x * area.w, y: area.y + y * area.h, w: w * area.w, h: h * area.h }
        })
        .collect()
}

/// Three overlapping like loose prints on a wide area: the first lowest, the last on top.
const COLLAGE: [[f32; 4]; 3] = [[0.0, 0.04, 0.56, 0.62], [0.40, 0.30, 0.58, 0.66], [0.08, 0.58, 0.40, 0.40]];

fn overlaps(a: &Rect, b: &Rect) -> bool {
    a.x < b.x + b.w - 0.01 && b.x < a.x + a.w - 0.01 && a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01
}

/// The frames of a page placed by hand: each slot's own, else a grid of them all.
fn free_frames(page: &Page, area: Rect, gap: f32) -> Vec<Rect> {
    let n = page.photos.len().max(1);
    let cols = (n as f32).sqrt().ceil() as usize;
    let rows = n.div_ceil(cols);
    let auto = grid(area, cols, rows, gap);
    page.photos
        .iter()
        .enumerate()
        .map(|(i, s)| match s.frame {
            Some([x, y, w, h]) => Rect { x, y, w, h },
            None => auto[i],
        })
        .collect()
}

/// The layout drawn for a page: full falls back to a border when the photo
/// would lose too much (`full_fits`).
pub fn effective(book: &Book, page: &Page, number: u32, w: f32, h: f32, b: f32) -> Layout {
    if page.layout == Layout::Full {
        if let Some(s) = page.photos.first() {
            let fits = match book.photos.get(s.photo as usize) {
                Some(p) => full_fits(p, s.focus, w, h, b, insets(book.binding, number)),
                None => keep(1.5, (w + 2.0 * b) / (h + 2.0 * b)) >= KEEP_MIN,
            };
            if !fits {
                return Layout::Border;
            }
        }
    }
    page.layout
}

fn page_items(book: &Book, page: &Page, number: u32, w: f32, h: f32, b: f32, layout: Layout) -> Vec<Item> {
    let m = margin(w, h);
    let area = Rect { x: m, y: m, w: w - 2.0 * m, h: h - 2.0 * m };
    let ins = insets(book.binding, number);
    let photo_area = photo_area(w, h, ins);
    let pm = photo_margin(w, h);
    let mut items = Vec::new();
    match layout {
        Layout::Full => {
            if let Some(s) = page.photos.first() {
                let (crop, keep) = full_crop(book.photos.get(s.photo as usize), s.focus, w, h, b, ins);
                let rect = Rect { x: -b, y: -b, w: w + 2.0 * b, h: h + 2.0 * b };
                items.push(Item::Photo { slot: 0, photo: s.photo, rect, crop, keep, across: false, border: 0.0 });
            }
        }
        Layout::Safe => {
            if let Some(s) = page.photos.first() {
                let rect = Rect { x: ins[0], y: ins[1], w: w - ins[0] - ins[2], h: h - ins[1] - ins[3] };
                items.push(framed(book, 0, s, rect, true, 0.5, 0.0));
            }
        }
        Layout::Border => {
            if let Some(s) = page.photos.first() {
                let aspect = book.photos.get(s.photo as usize).map(PhotoRef::aspect).unwrap_or(1.5);
                let captioned = !page.text.trim().is_empty();
                // the caption's band below the photo; the two are placed as one block
                let band = if captioned { h * 0.075 } else { 0.0 };
                let mut photo = fit(Rect { h: photo_area.h - band, ..photo_area }, aspect, 0.5);
                photo.y = photo_area.y + (photo_area.h - photo.h - band) * OPTICAL;
                items.push(photo_item(book, 0, s, photo, false, false));
                if captioned {
                    items.push(Item::Text {
                        rect: Rect { x: photo.x, y: photo.y + photo.h + h * 0.015, w: photo.w, h: h * 0.06 },
                        text: page.text.clone(),
                        style: book.text_style,
                        role: "caption".into(),
                    });
                }
            }
        }
        Layout::Two => {
            let (area, gap) = (photo_area, pm * 0.6);
            let halves = if h >= w {
                let hh = (area.h - gap) / 2.0;
                [Rect { h: hh, ..area }, Rect { y: area.y + hh + gap, h: hh, ..area }]
            } else {
                let hw = (area.w - gap) / 2.0;
                [Rect { w: hw, ..area }, Rect { x: area.x + hw + gap, w: hw, ..area }]
            };
            for (i, s) in page.photos.iter().take(2).enumerate() {
                let valign = if h >= w { if i == 0 { 1.0 } else { 0.0 } } else { 0.5 };
                items.push(framed(book, i as u32, s, halves[i], false, valign, 0.0));
            }
        }
        Layout::Three | Layout::Four | Layout::Six | Layout::Collage | Layout::Free => {
            let gap = pm * 0.6;
            let a = photo_area;
            let frames = match layout {
                Layout::Three => {
                    let big = 0.62;
                    if a.w >= a.h {
                        let bw = (a.w - gap) * big;
                        let side = Rect { x: a.x + bw + gap, w: a.w - bw - gap, ..a };
                        let mut v = vec![Rect { w: bw, ..a }];
                        v.extend(grid(side, 1, 2, gap));
                        v
                    } else {
                        let bh = (a.h - gap) * big;
                        let low = Rect { y: a.y + bh + gap, h: a.h - bh - gap, ..a };
                        let mut v = vec![Rect { h: bh, ..a }];
                        v.extend(grid(low, 2, 1, gap));
                        v
                    }
                }
                Layout::Four => grid(a, 2, 2, gap),
                Layout::Six => if a.w >= a.h { grid(a, 3, 2, gap) } else { grid(a, 2, 3, gap) },
                Layout::Collage => cells(a, &COLLAGE),
                _ => free_frames(page, a, gap),
            };
            let n = if layout == Layout::Free { page.photos.len().min(MAX_FREE) } else { layout.need() };
            let edge = print_edge(w, h);
            for (i, s) in page.photos.iter().take(n).enumerate() {
                let Some(&rect) = frames.get(i) else { break };
                // a photo lying over another (or under one) gets a print's white edge
                let over = layout == Layout::Collage || frames.iter().take(n).enumerate().any(|(j, f)| j != i && overlaps(f, &rect));
                items.push(framed(book, i as u32, s, rect, true, 0.5, if over { edge } else { 0.0 }));
            }
            // a page placed by hand keeps its caption where a bordered page had it, under its first photo (or above
            // it when the safe area has no room below), so making a captioned page free moves nothing
            let first = items.iter().find_map(|it| match it { Item::Photo { rect, .. } => Some(*rect), _ => None });
            if let (Layout::Free, Some(p), false) = (layout, first, page.text.trim().is_empty()) {
                let (gap, ch) = (h * 0.015, h * 0.06);
                let below = p.y + p.h + gap;
                let y = if below + ch <= h - ins[3] + 0.01 { below } else { (p.y - gap - ch).max(ins[1]) };
                items.push(Item::Text { rect: Rect { x: p.x, y, w: p.w, h: ch }, text: page.text.clone(), style: book.text_style, role: "caption".into() });
            }
        }
        Layout::Text => {
            if !page.text.trim().is_empty() {
                // the margin, or the safe area where it is wider: on a page as small as a
                // half postcard the margin is the narrower
                let (x0, x1) = (area.x.max(ins[0]), (area.x + area.w).min(w - ins[2]));
                items.push(Item::Text {
                    rect: Rect { x: x0, y: h * 0.34, w: x1 - x0, h: h * 0.32 },
                    text: page.text.clone(),
                    style: book.text_style,
                    role: "caption".into(),
                });
            }
        }
        Layout::Blank => {}
    }
    items
}

pub fn geometry(book: &Book) -> Geometry {
    geometry_bled(book, None)
}

/// The geometry with a bleed of `bleed_mm` instead of the size's own, past the 10 mm a
/// custom size allows: a wraparound cover's board runs 20 mm and more past the trim.
pub fn geometry_bled(book: &Book, bleed_mm: Option<f32>) -> Geometry {
    let size = size_of(book);
    let (w, h, b) = (size.width_mm, size.height_mm, bleed_mm.unwrap_or(size.bleed_mm));
    let mut pages = Vec::new();
    let mut adapted = Vec::new();
    // the front cover
    let mut cover_items = Vec::new();
    if let Some(s) = &book.cover.photo {
        cover_items.push(photo_item(book, 0, s, Rect { x: -b, y: -b, w: w + 2.0 * b, h: h + 2.0 * b }, true, false));
    }
    if !book.title.trim().is_empty() {
        let m = margin(w, h);
        cover_items.push(Item::Text {
            rect: Rect { x: m, y: h * 0.70, w: w - 2.0 * m, h: h * 0.14 },
            text: book.title.clone(),
            style: book.text_style,
            role: "title".into(),
        });
        if !book.subtitle.trim().is_empty() {
            cover_items.push(Item::Text {
                rect: Rect { x: m, y: h * 0.84, w: w - 2.0 * m, h: h * 0.06 },
                text: book.subtitle.clone(),
                style: book.text_style,
                role: "subtitle".into(),
            });
        }
    }
    pages.push(PageGeom { number: 0, layout: None, chosen: None, items: cover_items });
    let mut push_page = |number: u32, page: &Page, pages: &mut Vec<PageGeom>| {
        let eff = effective(book, page, number, w, h, b);
        if eff != page.layout {
            adapted.push(number);
        }
        pages.push(PageGeom { number, layout: Some(eff), chosen: Some(page.layout), items: page_items(book, page, number, w, h, b, eff) });
    };
    push_page(1, &book.first, &mut pages);
    for (k, sp) in book.spreads.iter().enumerate() {
        let left = 2 + 2 * k as u32;
        if let Some(s) = &sp.across {
            // one box over both pages, drawn on each page from its own origin
            let rect = Rect { x: -b, y: -b, w: 2.0 * w + 2.0 * b, h: h + 2.0 * b };
            let item = photo_item(book, 0, s, rect, true, true);
            let shifted = match &item {
                Item::Photo { slot, photo, rect, crop, keep, across, border } => Item::Photo {
                    slot: *slot,
                    photo: *photo,
                    rect: Rect { x: rect.x - w, ..*rect },
                    crop: *crop,
                    keep: *keep,
                    across: *across,
                    border: *border,
                },
                other => other.clone(),
            };
            pages.push(PageGeom { number: left, layout: None, chosen: None, items: vec![item] });
            pages.push(PageGeom { number: left + 1, layout: None, chosen: None, items: vec![shifted] });
        } else {
            let blank = [Page::blank(), Page::blank()];
            let two = sp.pages.as_ref().unwrap_or(&blank);
            push_page(left, &two[0], &mut pages);
            push_page(left + 1, &two[1], &mut pages);
        }
    }
    push_page(book.page_count(), &book.last, &mut pages);
    Geometry { width_mm: w, height_mm: h, bleed_mm: b, pages, adapted }
}

// ---------------------------------------------------------------- drafts

pub(crate) fn new_book(title: &str, binding: Binding, size: &str) -> Book {
    Book {
        format: crate::books::FORMAT,
        id: String::new(),
        revision: 0,
        created: String::new(),
        updated: String::new(),
        title: title.to_string(),
        subtitle: String::new(),
        binding,
        size: if formats().sizes.iter().any(|s| s.id == size) { size.to_string() } else { DEFAULT_SIZE.to_string() },
        custom_size: None,
        text_style: TextStyle::Classic,
        lift: 0.0,
        paper: String::new(),
        cover: Cover { photo: None, back: "plain".into(), back_photo: None, spine_text: true },
        first: Page::blank(),
        spreads: Vec::new(),
        last: Page::blank(),
        photos: Vec::new(),
        pool: Vec::new(),
        extra: Default::default(),
    }
}

fn spread(pages: [Page; 2]) -> Spread {
    Spread { id: crate::books::new_id("s"), reason: String::new(), across: None, pages: Some(pages) }
}

/// The page for one photo: full when it keeps enough of the photo, else a
/// border.
fn page_for(book: &Book, photo: u32) -> Page {
    let size = size_of(book);
    let aspect = book.photos[photo as usize].aspect();
    let ba = (size.width_mm + 2.0 * size.bleed_mm) / (size.height_mm + 2.0 * size.bleed_mm);
    Page::photo(if keep(aspect, ba) >= KEEP_MIN { Layout::Full } else { Layout::Border }, photo)
}

/// A book made by hand from `photos` (in the order given, usually capture
/// order), with no assistant: the first photo on the cover, the title on page
/// 1, one photo a page, and white facing pages when there are fewer photos
/// than pages. All photos go in the pool.
pub fn first_draft(title: &str, binding: Binding, size: &str, photos: &[PhotoRef]) -> Book {
    let mut book = new_book(title, binding, size);
    let idx: Vec<u32> = photos.iter().map(|p| book.photo_index(p)).collect();
    book.pool = idx.clone();
    book.cover.photo = idx.first().map(|&p| Slot { photo: p, focus: [0.5, 0.5], fit: None, frame: None });
    book.first = Page { layout: Layout::Text, photos: Vec::new(), text: title.to_string() };
    // the widest photo gets a spread of its own, across both pages: any wide
    // landscape in a layflat book, a panorama in a book with a fold
    let wide = if binding == Binding::Layflat { 1.45 } else { 1.9 };
    let across = (binding != Binding::Zine)
        .then(|| {
            idx.iter().enumerate().skip(1)
                .map(|(k, &p)| (k, p, book.photos[p as usize].aspect()))
                .filter(|&(_, p, a)| a >= wide && Some(p) != idx.first().copied())
                .max_by(|a, b| a.2.total_cmp(&b.2))
        })
        .flatten();
    let laid: Vec<u32> = idx.iter().copied().filter(|&p| Some(p) != across.map(|a| a.1)).collect();
    let rule = page_rule(&book);
    // a page for each photo, and as many more as the printer's fewest; a zine has 8 pages at least
    let mut inner = rule.min.saturating_sub(2).max(2);
    if binding == Binding::Zine {
        inner = inner.max(6);
    }
    let wanted = (laid.len() as u32).max(inner);
    let mut spreads = wanted.div_ceil(2);
    if rule.multiple == 4 && spreads.is_multiple_of(2) {
        spreads += 1;
    }
    if rule.max > 0 {
        spreads = spreads.min((rule.max - 2) / 2);
    }
    let pages = (2 * spreads) as usize;
    let mut cells: Vec<Option<u32>> = vec![None; pages];
    if laid.len() >= pages {
        for (i, c) in cells.iter_mut().enumerate() {
            *c = Some(laid[i]);
        }
    } else if !laid.is_empty() {
        // spread the photos evenly over the pages, right-hand pages first
        let n = laid.len();
        let per_spread = |k: usize| k * n / spreads as usize;
        for k in 0..spreads as usize {
            let (a, z) = (per_spread(k), per_spread(k + 1));
            match z - a {
                0 => {}
                1 => cells[2 * k + 1] = Some(laid[a]),
                _ => {
                    cells[2 * k] = Some(laid[a]);
                    cells[2 * k + 1] = Some(laid[a + 1]);
                }
            }
        }
    }
    for k in 0..spreads as usize {
        let mk = |c: Option<u32>| c.map(|p| page_for(&book, p)).unwrap_or_else(Page::blank);
        let s = spread([mk(cells[2 * k]), mk(cells[2 * k + 1])]);
        book.spreads.push(s);
    }
    if let Some((k, p, _)) = across {
        if rule.max == 0 || book.page_count() + 2 <= rule.max {
            // where it came in the photos, at least one spread in
            let at = (k * book.spreads.len()).div_ceil(idx.len().max(1)).clamp(1, book.spreads.len());
            book.spreads.insert(at, Spread { id: crate::books::new_id("s"), reason: String::new(), across: Some(Slot { photo: p, focus: [0.5, 0.5], fit: None, frame: None }), pages: None });
        }
    }
    book

}

// ---------------------------------------------------------------- edits

/// A page of a book: page 1 (`first`), the last page (`last`), or one side of
/// a spread (0 left, 1 right).
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(untagged)]
#[serde(rename = "BookPageRef")]
pub enum PageRef {
    Named(String),
    Side { spread: String, side: u8 },
}

#[derive(Serialize, Deserialize, Type, Clone, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
#[serde(rename = "BookOp")]
pub enum Op {
    SetTitle { title: String },
    SetSubtitle { subtitle: String },
    SetBinding { binding: Binding },
    SetSize { size: String },
    SetTextStyle { style: TextStyle },
    SetLift { lift: f32 },
    SetPaper { paper: String },
    /// a page's layout, photos (table indexes) and text
    SetPage { page: PageRef, layout: Layout, #[serde(default)] photos: Vec<u32>, #[serde(default)] text: Option<String> },
    SetFocus { page: PageRef, #[serde(default)] slot: u32, focus: [f32; 2] },
    /// a photo filling its frame or whole in it; null for the layout's own way
    SetFit { page: PageRef, #[serde(default)] slot: u32, fit: Option<Fit> },
    /// the page placed by hand: a frame (x, y, width, height in mm) for each of its photos, in order
    SetFrames { page: PageRef, frames: Vec<[f32; 4]> },
    /// a photo moved in the page's order (and so in front of or behind the others): `to` is its new place
    ArrangeSlot { page: PageRef, slot: u32, to: u32 },
    /// one photo over both pages of a spread, or null to give it two pages again
    SetAcross { spread: String, photo: Option<u32> },
    SetReason { spread: String, reason: String },
    MoveSpread { spread: String, to: u32 },
    /// a new spread of two blank pages after the one named, or first
    AddSpread { after: Option<String> },
    DuplicateSpread { spread: String },
    RemoveSpread { spread: String },
    SetCover { photo: Option<u32>, #[serde(default)] focus: Option<[f32; 2]> },
    /// photos into the pool (and the book's photo table)
    AddPhotos { photos: Vec<PhotoRef> },
    RemoveFromPool { photo: u32 },
}

fn spread_index(book: &Book, id: &str) -> Result<usize, String> {
    book.spreads.iter().position(|s| s.id == id).ok_or_else(|| format!("no spread {id}"))
}

fn page_mut<'a>(book: &'a mut Book, r: &PageRef) -> Result<&'a mut Page, String> {
    match r {
        PageRef::Named(n) if n == "first" => Ok(&mut book.first),
        PageRef::Named(n) if n == "last" => Ok(&mut book.last),
        PageRef::Named(n) => Err(format!("no page {n}")),
        PageRef::Side { spread, side } => {
            let i = spread_index(book, spread)?;
            if *side > 1 {
                return Err("side is 0 (left) or 1 (right)".into());
            }
            let sp = &mut book.spreads[i];
            if sp.across.is_some() {
                return Err("that spread has one photo across both pages; set_across null first".into());
            }
            let pages = sp.pages.get_or_insert_with(|| [Page::blank(), Page::blank()]);
            Ok(&mut pages[*side as usize])
        }
    }
}

/// Page 1's words after the title changes from `old` to `new`: a title page that
/// opens with the old title (as a draft writes it) opens with the new one; words
/// the owner wrote there themselves stay as they are.
fn retitle(first: &Page, old: &str, new: &str) -> String {
    let text = &first.text;
    let opens = first.layout == Layout::Text && !old.is_empty() && text.strip_prefix(old).is_some_and(|rest| rest.is_empty() || rest.starts_with('\n'));
    if opens { format!("{new}{}", &text[old.len()..]) } else { text.clone() }
}

fn check_photo(book: &Book, p: u32) -> Result<(), String> {
    if (p as usize) < book.photos.len() { Ok(()) } else { Err(format!("no photo {p} in the book's photo table")) }
}

pub fn apply(book: &mut Book, op: &Op) -> Result<(), String> {
    match op {
        Op::SetTitle { title } => {
            let title: String = title.chars().take(200).collect();
            book.first.text = retitle(&book.first, &book.title, &title);
            book.title = title;
        }
        Op::SetSubtitle { subtitle } => book.subtitle = subtitle.chars().take(200).collect(),
        Op::SetBinding { binding } => book.binding = *binding,
        Op::SetSize { size } => {
            if !formats().sizes.iter().any(|s| &s.id == size) {
                return Err(format!("no size {size}"));
            }
            book.size = size.clone();
            book.custom_size = None;
        }
        Op::SetTextStyle { style } => book.text_style = *style,
        Op::SetLift { lift } => book.lift = lift.clamp(0.0, 1.0),
        Op::SetPaper { paper } => book.paper = paper.trim().to_string(),
        Op::SetPage { page, layout, photos, text } => {
            for &p in photos {
                check_photo(book, p)?;
            }
            let need = if *layout == Layout::Free { photos.len().clamp(1, MAX_FREE) } else { layout.need() };
            if photos.len() < need {
                return Err(format!("{layout:?} needs {need} photo(s)").to_lowercase());
            }
            let pg = page_mut(book, page)?;
            let old: Vec<Slot> = std::mem::take(&mut pg.photos);
            pg.layout = *layout;
            // a photo kept keeps its framing and fit; its hand-placed frame only on a page placed by hand
            pg.photos = photos
                .iter()
                .take(need)
                .map(|&p| match old.iter().find(|s| s.photo == p) {
                    Some(s) => Slot { frame: if *layout == Layout::Free { s.frame } else { None }, ..s.clone() },
                    None => Slot::new(p),
                })
                .collect();
            if let Some(t) = text {
                pg.text = t.chars().take(500).collect();
            }
        }
        Op::SetFocus { page, slot, focus } => {
            let focus = [focus[0].clamp(0.0, 1.0), focus[1].clamp(0.0, 1.0)];
            if matches!(page, PageRef::Named(n) if n == "cover") {
                let s = book.cover.photo.as_mut().ok_or("the cover has no photo")?;
                s.focus = focus;
                return Ok(());
            }
            if let PageRef::Side { spread, .. } = page {
                let i = spread_index(book, spread)?;
                if let Some(s) = book.spreads[i].across.as_mut() {
                    s.focus = focus;
                    return Ok(());
                }
            }
            let pg = page_mut(book, page)?;
            let s = pg.photos.get_mut(*slot as usize).ok_or("no photo there")?;
            s.focus = focus;
        }
        Op::SetFit { page, slot, fit } => {
            let pg = page_mut(book, page)?;
            pg.photos.get_mut(*slot as usize).ok_or("no photo there")?.fit = *fit;
        }
        Op::SetFrames { page, frames } => {
            let pg = page_mut(book, page)?;
            if frames.len() != pg.photos.len() || frames.is_empty() {
                return Err(format!("the page has {} photo(s); give a frame for each", pg.photos.len()));
            }
            if frames.iter().flatten().any(|v| !v.is_finite()) {
                return Err("a frame is not a number".into());
            }
            pg.layout = Layout::Free;
            for (s, &[x, y, w, h]) in pg.photos.iter_mut().zip(frames) {
                s.frame = Some([x.clamp(-1000.0, 1000.0), y.clamp(-1000.0, 1000.0), w.clamp(4.0, 1000.0), h.clamp(4.0, 1000.0)]);
            }
        }
        Op::ArrangeSlot { page, slot, to } => {
            let pg = page_mut(book, page)?;
            let i = *slot as usize;
            if i >= pg.photos.len() {
                return Err("no photo there".into());
            }
            let s = pg.photos.remove(i);
            let to = (*to as usize).min(pg.photos.len());
            pg.photos.insert(to, s);
        }
        Op::SetAcross { spread, photo } => {
            if let Some(p) = photo {
                check_photo(book, *p)?;
            }
            let i = spread_index(book, spread)?;
            let sp = &mut book.spreads[i];
            match photo {
                Some(p) => {
                    let focus = sp.across.as_ref().filter(|s| s.photo == *p).map(|s| s.focus).unwrap_or([0.5, 0.5]);
                    sp.across = Some(Slot { photo: *p, focus, fit: None, frame: None });
                    sp.pages = None;
                }
                None => {
                    if let Some(s) = sp.across.take() {
                        sp.pages = Some([Page::blank(), Page { layout: Layout::Border, photos: vec![s], text: String::new() }]);
                    }
                }
            }
        }
        Op::SetReason { spread, reason } => {
            let i = spread_index(book, spread)?;
            book.spreads[i].reason = reason.chars().take(400).collect();
        }
        Op::MoveSpread { spread, to } => {
            let i = spread_index(book, spread)?;
            let s = book.spreads.remove(i);
            let to = (*to as usize).min(book.spreads.len());
            book.spreads.insert(to, s);
        }
        Op::AddSpread { after } => {
            let at = match after {
                Some(id) => spread_index(book, id)? + 1,
                None => 0,
            };
            book.spreads.insert(at, spread([Page::blank(), Page::blank()]));
        }
        Op::DuplicateSpread { spread: id } => {
            let i = spread_index(book, id)?;
            let mut s = book.spreads[i].clone();
            s.id = crate::books::new_id("s");
            book.spreads.insert(i + 1, s);
        }
        Op::RemoveSpread { spread } => {
            let i = spread_index(book, spread)?;
            book.spreads.remove(i);
        }
        Op::SetCover { photo, focus } => match photo {
            Some(p) => {
                check_photo(book, *p)?;
                book.cover.photo = Some(Slot { photo: *p, focus: focus.unwrap_or([0.5, 0.5]), fit: None, frame: None });
            }
            None => book.cover.photo = None,
        },
        Op::AddPhotos { photos } => {
            for p in photos {
                let i = book.photo_index(p);
                if !book.pool.contains(&i) {
                    book.pool.push(i);
                }
            }
        }
        Op::RemoveFromPool { photo } => book.pool.retain(|p| p != photo),
    }
    Ok(())
}

/// Every op in turn, all or none.
pub fn apply_all(book: &Book, ops: &[Op]) -> Result<Book, String> {
    let mut b = book.clone();
    for (i, op) in ops.iter().enumerate() {
        apply(&mut b, op).map_err(|e| if ops.len() > 1 { format!("change {}: {e}", i + 1) } else { e })?;
    }
    Ok(b)
}

/// The ops replayed on a book that changed meanwhile, as the app does for the
/// user's own change (the user goes first): ops whose target is gone are left
/// out and counted.
pub fn rebase(book: &Book, ops: &[Op]) -> (Book, usize) {
    let mut b = book.clone();
    let mut dropped = 0;
    for op in ops {
        let mut t = b.clone();
        if apply(&mut t, op).is_ok() {
            b = t;
        } else {
            dropped += 1;
        }
    }
    (b, dropped)
}

// ---------------------------------------------------------------- checks

#[derive(Serialize, Deserialize, Type, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
#[serde(rename = "BookLevel")]
pub enum Level {
    MustFix,
    Warning,
    Note,
}

/// Something to know before printing: a code with its values, so the app says
/// it in the user's language and an assistant reads the English (`text`), the
/// same words as the app's English (a test compares them with en.json).
#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookCheck")]
pub struct Check {
    pub code: String,
    pub level: Level,
    /// the page it is about (0 = cover); the one action goes there
    pub page: Option<u32>,
    pub values: BTreeMap<String, String>,
    pub text: String,
}

/// English wording: the same as en.json's `books.check.<code>`.
pub const WORDS: &[(&str, &str)] = &[
    ("too_few", "This {binding} needs at least {min} pages. You have {pages}."),
    ("too_many", "This {binding} takes at most {max} pages. You have {pages}."),
    ("multiple", "This {binding} needs a multiple of {multiple} pages. You have {pages}."),
    ("soft_cover", "The cover photo may print soft ({ppi} pixels per inch). Choose a sharper photo or a smaller size."),
    ("fine_cover", "The cover photo has {ppi} pixels per inch. Usually fine; 300 is ideal."),
    ("missing_cover", "The cover photo {name} is missing or its drive is offline. Find it or replace it."),
    ("soft", "The photo on page {page} may print soft ({ppi} pixels per inch). Use a white border to make it smaller."),
    ("fine", "The photo on page {page} has {ppi} pixels per inch. Usually fine; 300 is ideal."),
    ("fold", "The photo on pages {page}–{next} crosses the fold. Check the fold, or use layflat or a white border."),
    ("missing", "The photo {name} on page {page} is missing or its drive is offline. Find it or replace it."),
    ("twice", "The same photo is on pages {page} and {other}."),
    ("dark", "Most photos in this book are dark, and prints look darker than screens. Try Lift for print."),
    ("text_long", "The text on page {page} does not fit. Shorten it."),
    ("subject_fold", "The subject of the photo on pages {page}–{next} sits on the fold, where the binding swallows it. Move the photo or give it a page of its own."),
    ("no_across", "No photo runs across a spread. Give the strongest wide photo both pages: it is what a printed book does best."),
];

fn words(code: &str) -> &'static str {
    WORDS.iter().find(|(c, _)| *c == code).map(|(_, w)| *w).unwrap_or("")
}

fn check(code: &str, level: Level, page: Option<u32>, values: &[(&str, String)]) -> Check {
    let mut text = words(code).to_string();
    let mut map = BTreeMap::new();
    for (k, v) in values {
        text = text.replace(&format!("{{{k}}}"), v);
        map.insert(k.to_string(), v.clone());
    }
    Check { code: code.into(), level, page, values: map, text }
}

fn binding_word(b: Binding) -> &'static str {
    match b {
        Binding::Hardcover => "hardcover",
        Binding::Layflat => "layflat hardcover",
        Binding::Softcover => "softcover",
        Binding::Zine => "stapled zine",
    }
}

/// The checks of a book. `present(photo)` says whether a photo can be read
/// now (the caller decides how to ask, so a list of books never touches the
/// disk and an offline drive never stalls it).
pub fn checks(book: &Book, present: &dyn Fn(&PhotoRef) -> bool) -> Vec<Check> {
    let mut out = Vec::new();
    let rule = page_rule(book);
    // the app says the binding in its own language from the code
    let code = |mut c: Check| {
        c.values.insert("binding".into(), book.binding.name().into());
        c
    };
    let pages = book.page_count();
    let bw = binding_word(book.binding).to_string();
    if rule.min > 0 && pages < rule.min {
        out.push(code(check("too_few", Level::MustFix, None, &[("binding", bw.clone()), ("min", rule.min.to_string()), ("pages", pages.to_string())])));
    }
    if rule.max > 0 && pages > rule.max {
        out.push(code(check("too_many", Level::MustFix, None, &[("binding", bw.clone()), ("max", rule.max.to_string()), ("pages", pages.to_string())])));
    }
    if rule.multiple > 0 && !pages.is_multiple_of(rule.multiple) {
        out.push(code(check(
            "multiple",
            Level::MustFix,
            None,
            &[("binding", bw.clone()), ("multiple", rule.multiple.to_string()), ("pages", pages.to_string())],
        )));
    }
    let geo = geometry(book);
    let mut seen: BTreeMap<u32, u32> = BTreeMap::new();
    let mut missing_named = std::collections::BTreeSet::new();
    for pg in &geo.pages {
        for it in &pg.items {
            let Item::Photo { photo, rect, crop, across, .. } = it else { continue };
            let Some(p) = book.photos.get(*photo as usize) else { continue };
            if !present(p) {
                if missing_named.insert(*photo) {
                    let name = std::path::Path::new(&p.path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    out.push(check("missing", Level::MustFix, Some(pg.number), &[("name", name), ("page", pg.number.to_string())]));
                }
                continue;
            }
            // an across photo is measured once, on its left page
            if *across && pg.number % 2 == 1 {
                continue;
            }
            if p.w > 0 && p.h > 0 {
                let px_w = p.w as f32 * crop.w;
                let inches = rect.w / 25.4;
                let ppi = (px_w / inches).round() as u32;
                if ppi < 200 {
                    out.push(check("soft", Level::Warning, Some(pg.number), &[("page", pg.number.to_string()), ("ppi", ppi.to_string())]));
                } else if ppi < 300 {
                    out.push(check("fine", Level::Note, Some(pg.number), &[("page", pg.number.to_string()), ("ppi", ppi.to_string())]));
                }
            }
            if *across {
                let pages = [("page", pg.number.to_string()), ("next", (pg.number + 1).to_string())];
                // the subject is known for a measured photo (books_insight.rs); a draft and an
                // edit move it off the fold (books_smart.rs `normalise`), so one still there was put there
                let subject = p.insight.as_ref().and_then(|i| i.subject_for(p.aspect()));
                let on_fold = subject.is_some_and(|s| !crate::books_smart::clear_of_fold(s, crop));
                if on_fold {
                    out.push(check("subject_fold", Level::Warning, Some(pg.number), &pages));
                }
                if book.binding != Binding::Layflat {
                    out.push(check("fold", if subject.is_some() && !on_fold { Level::Note } else { Level::Warning }, Some(pg.number), &pages));
                }
            }
            if pg.number > 0 {
                if let Some(&first) = seen.get(photo) {
                    if first != pg.number && !(*across && first + 1 == pg.number) {
                        out.push(check("twice", Level::Note, Some(pg.number), &[("page", first.to_string()), ("other", pg.number.to_string())]));
                    }
                } else {
                    seen.insert(*photo, pg.number);
                }
            }
        }
    }
    // a book of six spreads or more with no photo across two pages misses its best moment
    if book.binding != Binding::Zine && book.spreads.len() >= 6 && book.spreads.iter().all(|s| s.across.is_none()) {
        out.push(check("no_across", Level::Note, None, &[]));
    }
    // the cover is no page number to a reader
    for c in out.iter_mut().filter(|c| c.page == Some(0) && matches!(c.code.as_str(), "soft" | "fine" | "missing")) {
        c.code = format!("{}_cover", c.code);
        c.values.remove("page");
        c.text = words(&c.code).to_string();
        for (k, v) in &c.values {
            c.text = c.text.replace(&format!("{{{k}}}"), v);
        }
    }
    out.sort_by(|a, b| a.level.cmp(&b.level).then(a.page.cmp(&b.page)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::books::tests::photo;

    fn land(i: u32) -> PhotoRef {
        photo(i, 6000, 4000)
    }
    fn tall(i: u32) -> PhotoRef {
        photo(i, 4000, 6000)
    }

    /// A book of `n` wide photos whose first spread's right page is `page`, and that page's photo items.
    fn page_with(n: u32, page: Page) -> (Book, Vec<(Rect, Rect, f32)>) {
        let mut b = new_book("T", Binding::Hardcover, DEFAULT_SIZE);
        b.photos = (0..n).map(land).collect();
        b.spreads.push(spread([Page::blank(), page]));
        let g = geometry(&b);
        let items = g.pages.iter().find(|p| p.number == 3).unwrap().items.iter()
            .filter_map(|i| match i { Item::Photo { rect, crop, border, .. } => Some((*rect, *crop, *border)), _ => None }).collect();
        (b, items)
    }
    fn slots(n: u32) -> Vec<Slot> {
        (0..n).map(Slot::new).collect()
    }

    #[test]
    fn grids_fill_their_cells_inside_the_guides() {
        let size = size_of(&new_book("T", Binding::Hardcover, DEFAULT_SIZE));
        let (w, h) = (size.width_mm, size.height_mm);
        let ins = insets(Binding::Hardcover, 3);
        for (layout, n) in [(Layout::Three, 3), (Layout::Four, 4), (Layout::Six, 6)] {
            let (_, items) = page_with(n, Page { layout, photos: slots(n), text: String::new() });
            assert_eq!(items.len(), n as usize, "{layout:?}");
            for (i, (r, crop, border)) in items.iter().enumerate() {
                assert!(r.x >= ins[0] && r.y >= ins[1] && r.x + r.w <= w - ins[2] + 1e-3 && r.y + r.h <= h - ins[3] + 1e-3, "{layout:?} {i} {r:?}");
                // a cell is filled: cropped, not letterboxed
                assert!(crop.w < 1.0 || crop.h < 1.0 || (r.w / r.h - 1.5).abs() < 0.01, "{layout:?} {i}");
                assert_eq!(*border, 0.0);
                for (j, (q, _, _)) in items.iter().enumerate() {
                    assert!(i == j || !overlaps(r, q), "{layout:?}: cells {i} and {j} overlap");
                }
            }
        }
    }

    #[test]
    fn a_safe_page_fills_the_safe_area_and_whole_shows_it_uncropped() {
        let ins = insets(Binding::Hardcover, 3);
        let (_, items) = page_with(1, Page { layout: Layout::Safe, photos: slots(1), text: String::new() });
        let (r, crop, _) = items[0];
        assert_eq!((r.x, r.y), (ins[0], ins[1]));
        assert!(crop.w * crop.h < 1.0);
        let mut s = Slot::new(0);
        s.fit = Some(Fit::Whole);
        let (_, items) = page_with(1, Page { layout: Layout::Safe, photos: vec![s], text: String::new() });
        assert_eq!(items[0].1, WHOLE);
        assert!((items[0].0.w / items[0].0.h - 1.5).abs() < 1e-3);
    }

    #[test]
    fn overlapping_photos_get_a_white_edge() {
        let (_, items) = page_with(3, Page { layout: Layout::Collage, photos: slots(3), text: String::new() });
        assert_eq!(items.len(), 3);
        assert!(items.iter().all(|(_, _, b)| *b > 0.0));
        // placed by hand: only the two that overlap get one
        let mut ss = slots(3);
        ss[0].frame = Some([20.0, 20.0, 60.0, 40.0]);
        ss[1].frame = Some([60.0, 40.0, 60.0, 40.0]);
        ss[2].frame = Some([20.0, 150.0, 40.0, 40.0]);
        let (_, items) = page_with(3, Page { layout: Layout::Free, photos: ss, text: String::new() });
        assert_eq!(items[0].0, Rect { x: 20.0, y: 20.0, w: 60.0, h: 40.0 });
        assert!(items[0].2 > 0.0 && items[1].2 > 0.0 && items[2].2 == 0.0);
    }

    #[test]
    fn frames_fits_and_order_are_kept_and_checked() {
        let (mut b, _) = page_with(4, Page { layout: Layout::Four, photos: slots(4), text: String::new() });
        let id = b.spreads[0].id.clone();
        let page = PageRef::Side { spread: id, side: 1 };
        apply(&mut b, &Op::SetFit { page: page.clone(), slot: 1, fit: Some(Fit::Whole) }).unwrap();
        // a frame for each photo or none
        assert!(apply(&mut b, &Op::SetFrames { page: page.clone(), frames: vec![[0.0, 0.0, 10.0, 10.0]] }).is_err());
        let frames = vec![[10.0, 10.0, 50.0, 40.0], [30.0, 30.0, 50.0, 40.0], [10.0, 90.0, 2.0, 40.0], [f32::MAX, 0.0, 10.0, 10.0]];
        apply(&mut b, &Op::SetFrames { page: page.clone(), frames }).unwrap();
        let pg = &b.spreads[0].pages.as_ref().unwrap()[1];
        assert_eq!(pg.layout, Layout::Free);
        assert_eq!(pg.photos[2].frame, Some([10.0, 90.0, 4.0, 40.0]), "a frame is at least 4 mm");
        assert_eq!(pg.photos[3].frame.unwrap()[0], 1000.0);
        assert!(apply(&mut b, &Op::SetFrames { page: page.clone(), frames: vec![[f32::NAN, 0.0, 1.0, 1.0]; 4] }).is_err());
        // to the top of the pile, then a new layout: frames go, fit and focus stay
        apply(&mut b, &Op::ArrangeSlot { page: page.clone(), slot: 1, to: 9 }).unwrap();
        let pg = &b.spreads[0].pages.as_ref().unwrap()[1];
        assert_eq!(pg.photos.iter().map(|s| s.photo).collect::<Vec<_>>(), vec![0, 2, 3, 1]);
        apply(&mut b, &Op::SetPage { page: page.clone(), layout: Layout::Two, photos: vec![1, 0], text: None }).unwrap();
        let pg = &b.spreads[0].pages.as_ref().unwrap()[1];
        assert_eq!(pg.photos[0].fit, Some(Fit::Whole));
        assert!(pg.photos.iter().all(|s| s.frame.is_none()));
        // a page placed by hand holds what it is given, up to MAX_FREE
        apply(&mut b, &Op::SetPage { page: page.clone(), layout: Layout::Free, photos: vec![0, 1, 2], text: None }).unwrap();
        assert_eq!(b.spreads[0].pages.as_ref().unwrap()[1].photos.len(), 3);
        assert!(apply(&mut b, &Op::SetPage { page, layout: Layout::Four, photos: vec![0, 1], text: None }).is_err());
    }

    #[test]
    fn the_title_page_follows_the_title() {
        let mut b = new_book("Old", Binding::Hardcover, DEFAULT_SIZE);
        b.first = Page { layout: Layout::Text, photos: Vec::new(), text: "Old\n\nMarch 2026".into() };
        apply(&mut b, &Op::SetTitle { title: "New".into() }).unwrap();
        assert_eq!(b.first.text, "New\n\nMarch 2026");
        // words of the owner's own stay
        b.first.text = "For Ana".into();
        apply(&mut b, &Op::SetTitle { title: "Newer".into() }).unwrap();
        assert_eq!((b.first.text.as_str(), b.title.as_str()), ("For Ana", "Newer"));
    }

    #[test]
    fn a_full_page_may_crop_round_its_subject() {
        let ins = |subject: [f32; 4]| crate::books_insight::Insight { aspect: 1.5, subject: Some(subject), ..Default::default() };
        let p = |i: Option<crate::books_insight::Insight>| PhotoRef { path: "/a.jpg".into(), version: 0, asset: None, w: 6000, h: 4000, insight: i };
        // a 3:2 photo on an 8x10 page keeps about half its width
        let (w, h, b) = (203.2, 254.0, 3.175);
        let any = insets_any(Binding::Hardcover);
        assert!(keep(1.5, (w + 2.0 * b) / (h + 2.0 * b)) < KEEP_MIN);
        assert!(full_fits(&p(Some(ins([0.4, 0.3, 0.15, 0.3]))), [0.475, 0.45], w, h, b, any));
        assert!(!full_fits(&p(Some(ins([0.1, 0.3, 0.8, 0.3]))), [0.5, 0.45], w, h, b, any), "a subject wider than the crop");
        assert!(!full_fits(&p(None), [0.5, 0.5], w, h, b, any), "no subject known");
        assert!(full_fits(&p(None), [0.5, 0.5], h, w, b, any), "on its side the page keeps enough");
    }

    #[test]
    fn a_full_page_keeps_its_subject_out_of_the_trim_and_the_fold() {
        let ins = |subject: [f32; 4]| crate::books_insight::Insight { aspect: 1.5, subject: Some(subject), ..Default::default() };
        let p = |i: crate::books_insight::Insight| PhotoRef { path: "/a.jpg".into(), version: 0, asset: None, w: 6000, h: 4000, insight: Some(i) };
        // 10x8 landscape: a 3:2 photo keeps most of its width
        let (w, h, b) = (254.0, 203.2, 3.175);
        let right = insets(Binding::Hardcover, 3);
        // a subject at the very edge of the photo can't leave the trim
        assert!(!full_fits(&p(ins([0.0, 0.4, 0.05, 0.2])), [0.5, 0.5], w, h, b, right));
        // one near the edge slides the crop until it clears the fold on a right-hand page's left
        let s = [0.1, 0.4, 0.1, 0.2];
        assert!(full_fits(&p(ins(s)), [0.5, 0.5], w, h, b, right));
        let c = subject_crop(1.5, s, [0.5, 0.5], w, h, b, right).unwrap();
        let left_mm = -b + (s[0] - c.x) / c.w * (w + 2.0 * b);
        assert!(left_mm >= right[0] - 0.01, "{left_mm} mm from the bound edge");
        // a bordered photo stays clear of the fold
        let area = photo_area(w, h, right);
        assert!(area.x >= right[0] && area.y >= right[1]);
    }

    #[test]
    fn a_small_photo_prints_soft_everywhere() {
        let b = new_book("", Binding::Hardcover, "any.10x8");
        let p = |w, h| PhotoRef { path: "/a.jpg".into(), version: 0, asset: None, w, h, insight: None };
        assert!(prints_soft_everywhere(&b, &p(720, 480)));
        assert!(!prints_soft_everywhere(&b, &p(6000, 4000)));
        assert!(!prints_soft_everywhere(&b, &p(0, 0)), "size unknown: no verdict");
    }

    #[test]
    fn draft_has_a_page_for_each_photo() {
        let photos: Vec<_> = (0..10).map(|i| if i % 2 == 0 { land(i) } else { tall(i) }).collect();
        let b = first_draft("T", Binding::Softcover, "any.8x10", &photos);
        // the title page, ten photo pages and the last page
        assert_eq!(b.page_count(), 12);
        assert!(b.spreads.iter().all(|s| s.pages.iter().flatten().all(|p| p.layout != Layout::Blank)));
        assert_eq!(b.used().len(), 10);
        assert_eq!(b.pool.len(), 10);
        // on a portrait page a landscape photo keeps 53%, so it gets a border
        let landscape = b.spreads.iter().flat_map(|s| s.pages.iter().flatten()).find(|p| p.photos.first().map(|s| s.photo) == Some(2));
        assert_eq!(landscape.unwrap().layout, Layout::Border);
    }

    #[test]
    fn a_wide_photo_alone_opens_across_the_spread() {
        let photos = vec![land(0), tall(1), photo(2, 6000, 3200), tall(3)];
        let lay = first_draft("T", Binding::Layflat, "any.8x10", &photos);
        let across: Vec<u32> = lay.spreads.iter().filter_map(|s| s.across.as_ref().map(|a| a.photo)).collect();
        assert_eq!(across, vec![2]);
        assert_eq!(lay.used().len(), 4);
        // a fold keeps it on a page unless it is a panorama
        let hard = first_draft("T", Binding::Hardcover, "any.8x10", &photos);
        assert!(hard.spreads.iter().all(|s| s.across.is_none()));
        let pano = first_draft("T", Binding::Hardcover, "any.8x10", &[land(0), photo(1, 8000, 3000)]);
        assert_eq!(pano.spreads.iter().filter(|s| s.across.is_some()).count(), 1);
    }

    #[test]
    fn a_text_page_keeps_its_words_inside_the_safe_area_on_a_small_page() {
        let mut b = first_draft("A long title for a small book", Binding::Layflat, "selphy.half-postcard", &[tall(0), tall(1), tall(2)]);
        b.first = Page { layout: Layout::Text, photos: vec![], text: "Saturday, 19 December · evening".into() };
        let geo = geometry(&b);
        let ins = insets(b.binding, 1);
        let p1 = geo.pages.iter().find(|p| p.number == 1).unwrap();
        for it in &p1.items {
            if let Item::Text { rect, .. } = it {
                assert!(rect.x >= ins[0] - 0.01 && rect.x + rect.w <= geo.width_mm - ins[2] + 0.01, "{rect:?}");
            }
        }
    }

    #[test]
    fn zine_draft_is_a_multiple_of_four() {
        let photos: Vec<_> = (0..9).map(tall).collect();
        let b = first_draft("Z", Binding::Zine, "any.5.5x8.5", &photos);
        assert_eq!(b.page_count() % 4, 0);
        assert!(checks(&b, &|_| true).iter().all(|c| c.code != "multiple"));
    }

    #[test]
    fn crop_keeps_focus_in_view() {
        let (c, k) = cover_crop(1.5, 1.0, 1.0, [0.9, 0.5]);
        assert!((c.w - 2.0 / 3.0).abs() < 1e-5 && c.h == 1.0);
        assert!((c.x - (1.0 - c.w)).abs() < 1e-5, "pushed to the right edge");
        assert!((k - 2.0 / 3.0).abs() < 1e-5);
    }

    #[test]
    fn binding_switch_keeps_photos_and_order() {
        let photos: Vec<_> = (0..24).map(|i| if i % 3 == 0 { land(i) } else { tall(i) }).collect();
        let b = first_draft("T", Binding::Softcover, "any.8x10", &photos);
        let order = |b: &Book| b.slots().into_iter().map(|(_, s)| s.photo).collect::<Vec<_>>();
        let lay = apply_all(&b, &[Op::SetBinding { binding: Binding::Layflat }]).unwrap();
        let back = apply_all(&lay, &[Op::SetBinding { binding: Binding::Softcover }]).unwrap();
        assert_eq!(order(&b), order(&back));
        assert_eq!(b.spreads, back.spreads);
    }

    #[test]
    fn full_falls_back_to_border_when_it_loses_too_much() {
        let mut b = first_draft("T", Binding::Softcover, "any.8x10", &[land(0)]);
        let id = b.spreads[0].id.clone();
        apply(&mut b, &Op::SetPage { page: PageRef::Side { spread: id, side: 1 }, layout: Layout::Full, photos: vec![0], text: None }).unwrap();
        let g = geometry(&b);
        assert!(g.adapted.contains(&3));
        let on_square = apply_all(&b, &[Op::SetSize { size: "any.8x8".into() }]).unwrap();
        assert!(!geometry(&on_square).adapted.contains(&3), "a 3:2 photo keeps 67% of a square page");
    }

    #[test]
    fn checks_catch_soft_count_missing_twice() {
        // 1200 px wide photo over a 8x10 full page (8.25 in with bleed) is ~145 ppi
        let mut b = first_draft("T", Binding::Softcover, "any.8x10", &[photo(0, 1200, 1500), tall(1), tall(2)]);
        let id = b.spreads[0].id.clone();
        apply(&mut b, &Op::SetPage { page: PageRef::Side { spread: id, side: 1 }, layout: Layout::Full, photos: vec![0], text: None }).unwrap();
        let cs = checks(&b, &|p| p.path != "/p/1.jpg");
        assert!(cs.iter().any(|c| c.code == "soft" && c.level == Level::Warning), "{cs:?}");
        let cover = cs.iter().find(|c| c.code == "soft_cover").expect("the cover's own wording");
        assert!(!cover.text.contains("page") && cover.page == Some(0), "{cover:?}");
        assert!(cs.iter().any(|c| c.code == "missing" && c.level == Level::MustFix));
        let mut z = first_draft("Z", Binding::Zine, "any.5.5x8.5", &[tall(0)]);
        apply(&mut z, &Op::AddSpread { after: None }).unwrap();
        let cz = checks(&z, &|_| true);
        let m = cz.iter().find(|c| c.code == "multiple").expect("multiple of 4");
        assert_eq!(m.text, "This stapled zine needs a multiple of 4 pages. You have 10.");
        let mut t = first_draft("T", Binding::Softcover, "any.8x10", &[tall(0), tall(1)]);
        let s = t.spreads[0].id.clone();
        apply(&mut t, &Op::SetPage { page: PageRef::Side { spread: s, side: 0 }, layout: Layout::Full, photos: vec![1], text: None }).unwrap();
        assert!(checks(&t, &|_| true).iter().any(|c| c.code == "twice"));
    }

    #[test]
    fn stale_ops_rebase_and_drop_what_is_gone() {
        let b = first_draft("T", Binding::Softcover, "any.8x10", &[tall(0), tall(1), tall(2)]);
        let gone = b.spreads[0].id.clone();
        let keep = b.spreads[1].id.clone();
        let other = apply_all(&b, &[Op::RemoveSpread { spread: gone.clone() }]).unwrap();
        let ops = vec![
            Op::SetReason { spread: gone, reason: "x".into() },
            Op::SetReason { spread: keep.clone(), reason: "kept".into() },
        ];
        let (r, dropped) = rebase(&other, &ops);
        assert_eq!(dropped, 1);
        assert_eq!(r.spreads.iter().find(|s| s.id == keep).unwrap().reason, "kept");
    }

    #[test]
    fn words_match_the_english_catalog() {
        let en: serde_json::Value = serde_json::from_str(include_str!("../../src/locales/en.json")).unwrap();
        for (code, text) in WORDS {
            let key = format!("books.check.{code}");
            assert_eq!(en.get(&key).and_then(|v| v.as_str()), Some(*text), "{key}");
        }
    }
}
