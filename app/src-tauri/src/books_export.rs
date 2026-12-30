// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Print files for a book, made the way each printer's own pages ask
//! (notes/photobooks-printer-specs.md has the sources). Every page is drawn
//! once by books_render.rs at 300 ppi in sRGB and wrapped as the target asks:
//! a PDF of single pages with the bleed and a cover spread (Lulu), one PDF at
//! the trim with the covers first and last (Prodigi, Peecho), or a JPEG a
//! page for any other printer. A printer, size or binding whose rule could
//! not be confirmed on the printer's own page has no target here.

use crate::books::{Binding, Book, PhotoRef, Store};
use crate::books_blurb;
use crate::books_layout::{self, Geometry, Item, PageGeom, Rect};
use crate::books_media;
use crate::books_pdf::{self, Flavor, Meta, OutputIntent, PdfPage, PT_PER_MM};
use crate::books_render;
use crate::AppState;
use image::{imageops, RgbImage};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

/// The photos a page needs, by photo, drawn for `geo` at print size.
type Photos<'a> = dyn Fn(&Geometry, &[u32]) -> BTreeMap<u32, RgbImage> + 'a;

const PPI: f32 = 300.0;
const PX_PER_MM: f32 = PPI / 25.4;
const INCH: f32 = 25.4;
/// JPEG quality for print pages: no visible loss at 300 ppi, a quarter the size of 100
const QUALITY: u8 = 93;

/// How the files are laid out.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Shape {
    /// one PDF of single pages with the bleed all round, and a cover spread PDF (or none)
    InteriorAndCover { cover: CoverFile },
    /// one PDF at the trim: the front cover, the pages, the back cover; an even count
    Inline,
    /// a JPEG a page with the bleed, the covers as their own pictures
    Jpegs,
    /// one PDF/X-4 of single pages with the bleed, and the covers as a two-page PDF
    AnyPdf,
    /// Dirty Little Zine's eight panels as JPEGs in its import order: the front cover, the
    /// three spreads (pages 2 to 7) and the back cover; pages 1 and 8 have no panel
    MiniZine,
    /// a Canon SELPHY postcard print (148 x 100 mm, borderless) for each spread of a
    /// half-postcard book, page 1 and the last page each beside a white half, and one
    /// for the cover: back and front side by side, to fold round the glued prints
    SelphySpreads,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum CoverFile {
    /// back, spine and front as one page, the bleed all round; the spine from Lulu's paperback rule
    LuluPaperback,
    /// made in the printer's own tool: its size is not published
    None,
    /// Blurb.com's PDF to Book (`books_blurb`): a softcover, ImageWrap or, with `jacket`, dust
    /// jacket cover as its calculator gives it; the pages have no bleed on the binding edge;
    /// PDF/X-3:2002
    BlurbWeb { jacket: bool },
}

/// The board of a wraparound cover, in mm: each of the two panels, the spine between
/// them, a dust jacket's flap beyond each panel (0: none), and the bleed beyond all that on
/// every side.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Wrap {
    panel_w: f32,
    panel_h: f32,
    spine: f32,
    wrap: f32,
    flap: f32,
}

impl Wrap {
    /// The whole sheet with its bleed, width by height in mm.
    fn size(&self) -> (f32, f32) {
        (2.0 * (self.flap + self.panel_w + self.wrap) + self.spine, self.panel_h + 2.0 * self.wrap)
    }
}

/// The cover board for `cover` around `book`, of `geo`'s trim and `pages` pages, if the
/// printer publishes it for them.
fn wrap_for(cover: CoverFile, book: &Book, geo: &Geometry, pages: u32) -> Option<Wrap> {
    match cover {
        CoverFile::BlurbWeb { jacket } => {
            let size = books_blurb::size_of(geo.width_mm, geo.height_mm)?;
            let kind = books_blurb::cover_for(book.binding, jacket)?;
            let paper = books_blurb::paper_of(book, size);
            if !books_blurb::papers_for(size, kind, book.binding).contains(&paper.as_str()) {
                return None;
            }
            let spine = books_blurb::spine(kind, &paper, pages)? * INCH;
            let (b, wb) = (books_blurb::BLEED * INCH, books_blurb::WRAP_BLEED * INCH);
            match kind {
                books_blurb::Cover::Softcover if size.softcover => Some(Wrap { panel_w: geo.width_mm, panel_h: geo.height_mm, spine, wrap: b, flap: 0.0 }),
                books_blurb::Cover::ImageWrap => size.image_wrap.map(|(w, h)| Wrap { panel_w: w * INCH, panel_h: h * INCH, spine, wrap: wb, flap: 0.0 }),
                books_blurb::Cover::DustJacket => size.dust_jacket.map(|(w, h, f)| Wrap { panel_w: w * INCH, panel_h: h * INCH, spine, wrap: b, flap: books_blurb::flap(f, spine / INCH) * INCH }),
                _ => None,
            }
        }
        _ => None,
    }
}

struct Target {
    id: &'static str,
    printer: &'static str,
    shape: Shape,
    /// binding, then the printer's interior page range for it
    bindings: &'static [(Binding, u32, u32)],
    /// trims, width by height in mm
    trims: &'static [(f32, f32)],
    /// what the printer asks of the edge of the trim: the bleed in mm (0: none)
    bleed_mm: f32,
    /// the safe margin it asks for, in mm
    safe_mm: f32,
    source: &'static str,
    checked: &'static str,
}

const LULU_TRIMS: &[(f32, f32)] = &[(11.0 * INCH, 8.5 * INCH), (8.5 * INCH, 8.5 * INCH), (9.0 * INCH, 7.0 * INCH)];

const TARGETS: &[Target] = &[
    Target {
        id: "lulu.paperback",
        printer: "Lulu",
        shape: Shape::InteriorAndCover { cover: CoverFile::LuluPaperback },
        bindings: &[(Binding::Softcover, 32, 800)],
        trims: LULU_TRIMS,
        bleed_mm: 0.125 * INCH,
        safe_mm: 0.5 * INCH,
        source: "https://assets.lulu.com/media/guides/en/lulu-book-creation-guide.pdf",
        checked: "2026-12-28",
    },
    Target {
        id: "lulu.hardcover",
        printer: "Lulu",
        shape: Shape::InteriorAndCover { cover: CoverFile::None },
        bindings: &[(Binding::Hardcover, 24, 800)],
        trims: LULU_TRIMS,
        bleed_mm: 0.125 * INCH,
        safe_mm: 0.5 * INCH,
        source: "https://assets.lulu.com/media/guides/en/lulu-book-creation-guide.pdf",
        checked: "2026-12-28",
    },
    Target {
        id: "prodigi",
        printer: "Prodigi",
        shape: Shape::Inline,
        bindings: &[(Binding::Hardcover, 24, 500), (Binding::Softcover, 24, 300), (Binding::Layflat, 18, 122)],
        trims: &[(210.0, 210.0), (294.0, 294.0), (297.0, 297.0), (210.0, 297.0), (297.0, 210.0)],
        bleed_mm: 0.0,
        safe_mm: 10.0,
        source: "https://support.prodigi.com/hc/en-us/articles/31976963895708-Print-on-demand-photo-books-Overall-setup-guide",
        checked: "2026-12-28",
    },
    Target {
        id: "peecho",
        printer: "Peecho",
        shape: Shape::Inline,
        bindings: &[(Binding::Hardcover, 24, 500), (Binding::Softcover, 20, 300), (Binding::Layflat, 18, 122)],
        trims: &[(210.0, 210.0), (294.0, 294.0)],
        bleed_mm: 0.0,
        safe_mm: 10.0,
        source: "https://support.peecho.com/hc/en-us/articles/19730953142428-Hardcover-books-File-set-up-guideline",
        checked: "2026-12-28",
    },
    Target {
        id: "blurb.web",
        printer: "Blurb.com",
        shape: Shape::InteriorAndCover { cover: CoverFile::BlurbWeb { jacket: false } },
        // sizes, bindings and page counts: `books_blurb`, checked in `blurb_problems`
        bindings: &[],
        trims: &[],
        bleed_mm: 0.125 * INCH,
        safe_mm: books_blurb::SAFE * INCH,
        source: "https://www.blurb.com/make/pdf_to_book/booksize_calculator",
        checked: "2026-12-28",
    },
    Target {
        id: "blurb.web.jacket",
        printer: "Blurb.com",
        shape: Shape::InteriorAndCover { cover: CoverFile::BlurbWeb { jacket: true } },
        // sizes, bindings and page counts: `books_blurb`, checked in `blurb_problems`
        bindings: &[],
        trims: &[],
        bleed_mm: 0.125 * INCH,
        safe_mm: books_blurb::SAFE * INCH,
        source: "https://www.blurb.com/make/pdf_to_book/booksize_calculator",
        checked: "2026-12-28",
    },
    Target {
        id: "dirtylittlezine",
        printer: "Dirty Little Zine",
        shape: Shape::MiniZine,
        // one sheet folded into eight panels: "Eight-page folded zine layout on a single sheet
        // of paper", in US Letter, A4 or A3; a panel is a quarter of the sheet's long side by
        // half its short one. The site asks for no bleed or margin.
        bindings: &[(Binding::Zine, 8, 8)],
        trims: &[(2.75 * INCH, 4.25 * INCH), (74.25, 105.0), (105.0, 148.5)],
        bleed_mm: 0.0,
        safe_mm: 0.0,
        source: "https://dirtylittlezine.com/",
        checked: "2026-12-29",
    },
    Target {
        id: "selphy.postcard",
        printer: "Canon SELPHY",
        shape: Shape::SelphySpreads,
        // a borderless postcard print is 100 x 148 mm (CP1300 and CP1500 specifications);
        // two pages of 74 x 100 mm fill it. Prints are one-sided, so the book is glued
        // back to back like a layflat. Canon does not state how much of the edge a
        // borderless print loses, so no bleed or safe margin is claimed.
        bindings: &[(Binding::Layflat, 2, 400)],
        trims: &[(74.0, 100.0)],
        bleed_mm: 0.0,
        safe_mm: 0.0,
        source: "https://asia.canon/en/support/6200468100",
        checked: "2026-12-29",
    },
    Target { id: "any.pdf", printer: "", shape: Shape::AnyPdf, bindings: &[], trims: &[], bleed_mm: -1.0, safe_mm: 0.0, source: "", checked: "" },
    Target { id: "any.jpeg", printer: "", shape: Shape::Jpegs, bindings: &[], trims: &[], bleed_mm: -1.0, safe_mm: 0.0, source: "", checked: "" },
];

/// Pages, the trim and the bleed the book is laid out with.
struct Fit<'a> {
    geo: &'a Geometry,
    binding: Binding,
    pages: u32,
}

/// Why a target cannot take the book as it is; the page lists name what to look at.
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case", rename = "BookExportProblem")]
pub enum Problem {
    /// the book's size is not one this printer makes
    Size {
        #[specta(type = Vec<[serde_json::Number; 2]>)]
        trims: Vec<[f32; 2]>,
    },
    Binding { bindings: Vec<Binding> },
    /// too few or too many pages for this binding
    Pages { min: u32, max: u32, have: u32 },
    /// the book's paper is not one this printer offers for its size and binding
    Paper { papers: Vec<String> },
}

/// Something the printer may not like, which does not stop the files being made.
#[derive(Serialize, Deserialize, Type, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case", rename = "BookExportWarning")]
pub enum Warning {
    /// words closer to the trim than the printer's safe margin, on these pages
    Safe {
        #[specta(type = serde_json::Number)]
        safe_mm: f32,
        pages: Vec<u32>,
    },
    /// photos printed below 200 ppi, on these pages
    Sharpness { pages: Vec<u32> },
    /// the book is laid out with less bleed than the printer asks for; photos are stretched to cover it
    Bleed {
        #[specta(type = serde_json::Number)]
        want_mm: f32,
        #[specta(type = serde_json::Number)]
        have_mm: f32,
    },
    /// Lulu prints no words on a paperback spine of 80 pages or fewer
    NoSpineText,
    /// the printer's own tool makes the cover; upload the pages file and design it there
    CoverInPrinterTool,
    /// Prodigi and Peecho print an identification mark in these corners of the last page and the back cover
    IdMarks { pages: Vec<u32> },
    /// a page of white is added so the count is even
    BlankAdded,
    /// these pages have no panel in the printer's layout, and what is on them is left out
    LeftOut { pages: Vec<u32> },
}

#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookExportTarget")]
pub struct ExportTarget {
    pub id: String,
    pub printer: String,
    pub problems: Vec<Problem>,
    pub warnings: Vec<Warning>,
    pub source: String,
    pub checked: String,
    /// the papers this printer offers for the book's size and binding (empty: no choice)
    pub papers: Vec<String>,
    /// the paper the files are made for
    pub paper: String,
}

#[derive(Serialize, Type, Clone, Debug)]
#[serde(rename = "BookExportResult")]
pub struct ExportResult {
    pub files: Vec<String>,
    pub warnings: Vec<Warning>,
}

fn target(id: &str) -> Option<&'static Target> {
    TARGETS.iter().find(|t| t.id == id)
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() < 0.6
}

/// What stops `t` taking the book, and what it should know.
fn check(t: &Target, book: &Book, f: &Fit) -> (Vec<Problem>, Vec<Warning>) {
    let (mut problems, mut warnings) = (Vec::new(), Vec::new());
    if !t.trims.is_empty() && !t.trims.iter().any(|&(w, h)| close(w, f.geo.width_mm) && close(h, f.geo.height_mm)) {
        problems.push(Problem::Size { trims: t.trims.iter().map(|&(w, h)| [w, h]).collect() });
    }
    if !t.bindings.is_empty() {
        match t.bindings.iter().find(|(b, _, _)| *b == f.binding) {
            None => problems.push(Problem::Binding { bindings: t.bindings.iter().map(|(b, _, _)| *b).collect() }),
            Some(&(_, min, max)) if f.pages < min || f.pages > max => problems.push(Problem::Pages { min, max, have: f.pages }),
            _ => {}
        }
    }
    if let Shape::InteriorAndCover { cover: CoverFile::BlurbWeb { jacket } } = t.shape {
        problems.extend(blurb_problems(book, f, jacket));
    }
    if t.bleed_mm > f.geo.bleed_mm + 0.05 {
        warnings.push(Warning::Bleed { want_mm: t.bleed_mm, have_mm: f.geo.bleed_mm });
    }
    let safe = t.safe_mm;
    if safe > 0.0 {
        let near: Vec<u32> = f.geo.pages.iter().filter(|p| p.number > 0 && words_within(p, f.geo, safe)).map(|p| p.number).collect();
        if !near.is_empty() {
            warnings.push(Warning::Safe { safe_mm: safe, pages: near });
        }
    }
    let soft = sharpness(book, f.geo);
    if !soft.is_empty() {
        warnings.push(Warning::Sharpness { pages: soft });
    }
    match t.shape {
        Shape::InteriorAndCover { cover: CoverFile::LuluPaperback } if f.pages <= 80 => warnings.push(Warning::NoSpineText),
        Shape::InteriorAndCover { cover: CoverFile::None } => warnings.push(Warning::CoverInPrinterTool),
        Shape::MiniZine => {
            // the title page a draft starts with repeats the cover's title, so nothing is lost
            let used = |pg: &crate::books::Page| !pg.photos.is_empty() || (!pg.text.trim().is_empty() && pg.text.trim() != book.title.trim());
            let pages: Vec<u32> = [(1, &book.first), (f.pages, &book.last)].into_iter().filter(|(_, pg)| used(pg)).map(|(n, _)| n).collect();
            if !pages.is_empty() {
                warnings.push(Warning::LeftOut { pages });
            }
        }
        Shape::Inline => {
            let last = f.pages;
            let marked: Vec<u32> = f.geo.pages.iter().filter(|p| p.number == last && in_marks(p, f.geo)).map(|p| p.number).collect();
            let back = book.cover.back == "photo" && book.cover.back_photo.is_some();
            let pages: Vec<u32> = marked.into_iter().chain(back.then_some(0)).collect();
            if !pages.is_empty() {
                warnings.push(Warning::IdMarks { pages });
            }
        }
        _ => {}
    }
    (problems, warnings)
}

/// What stops Blurb.com taking the book: its size, the cover its binding asks for in that size,
/// the paper, and the page count that paper takes (an even count).
fn blurb_problems(book: &Book, f: &Fit, jacket: bool) -> Vec<Problem> {
    use books_blurb::{Cover, SIZES};
    let Some(size) = books_blurb::size_of(f.geo.width_mm, f.geo.height_mm) else {
        return vec![Problem::Size { trims: SIZES.iter().map(|s| [s.trim.0 * INCH, s.trim.1 * INCH]).collect() }];
    };
    let offered = |c: Cover| match c {
        Cover::Softcover => size.softcover,
        Cover::ImageWrap => size.image_wrap.is_some(),
        Cover::DustJacket => size.dust_jacket.is_some(),
    };
    let bindings: Vec<Binding> = [Binding::Hardcover, Binding::Layflat, Binding::Softcover]
        .into_iter()
        .filter(|&b| books_blurb::cover_for(b, jacket).is_some_and(|c| offered(c) && !books_blurb::papers_for(size, c, b).is_empty()))
        .collect();
    let Some(cover) = books_blurb::cover_for(f.binding, jacket).filter(|_| bindings.contains(&f.binding)) else {
        return vec![Problem::Binding { bindings }];
    };
    let papers = books_blurb::papers_for(size, cover, f.binding);
    let paper = books_blurb::paper_of(book, size);
    if !papers.contains(&paper.as_str()) {
        return vec![Problem::Paper { papers: papers.into_iter().map(String::from).collect() }];
    }
    match books_blurb::page_range(cover, &paper) {
        Some((min, max)) if f.pages < min || f.pages > max || f.pages % 2 == 1 => vec![Problem::Pages { min, max, have: f.pages }],
        Some(_) => vec![],
        None => vec![Problem::Paper { papers: vec![] }],
    }
}

/// Whether words on `p` come nearer the trim than `safe` mm.
fn words_within(p: &PageGeom, geo: &Geometry, safe: f32) -> bool {
    p.items.iter().any(|i| match i {
        Item::Text { rect, text, .. } if !text.trim().is_empty() => {
            rect.x < safe - 0.01 || rect.y < safe - 0.01 || rect.x + rect.w > geo.width_mm - safe + 0.01 || rect.y + rect.h > geo.height_mm - safe + 0.01
        }
        _ => false,
    })
}

/// Whether anything on the last page lies in the corners Prodigi marks: the top left
/// 15 mm square and the bottom left 20 by 25 mm.
fn in_marks(p: &PageGeom, geo: &Geometry) -> bool {
    let marks = [Rect { x: 0.0, y: 0.0, w: 15.0, h: 15.0 }, Rect { x: 0.0, y: geo.height_mm - 25.0, w: 20.0, h: 25.0 }];
    p.items.iter().any(|i| {
        let r = match i {
            Item::Photo { rect, .. } => rect,
            Item::Text { rect, text, .. } if !text.trim().is_empty() => rect,
            _ => return false,
        };
        marks.iter().any(|m| r.x < m.x + m.w && m.x < r.x + r.w && r.y < m.y + m.h && m.y < r.y + r.h)
    })
}

/// Pages where a photo is printed below 200 ppi (its pixels over its printed size).
fn sharpness(book: &Book, geo: &Geometry) -> Vec<u32> {
    let mut out = Vec::new();
    for p in &geo.pages {
        let low = p.items.iter().any(|i| match i {
            Item::Photo { photo, rect, crop, .. } => book.photos.get(*photo as usize).is_some_and(|r| {
                let (pw, ph) = (r.w as f32 * crop.w, r.h as f32 * crop.h);
                r.w > 0 && r.h > 0 && (pw / (rect.w / INCH)).min(ph / (rect.h / INCH)) < 200.0
            }),
            _ => false,
        });
        if low {
            out.push(p.number);
        }
    }
    out
}

/// The back cover as BookClosed.tsx's BackCover draws it: the cover's cloth (a soft cover's
/// card), the title small and spaced at its foot; or the chosen photo across it.
fn back_cover(book: &Book, geo: &Geometry) -> (PageGeom, [u8; 3]) {
    let (w, h, b) = (geo.width_mm, geo.height_mm, geo.bleed_mm);
    let paper = matches!(book.binding, Binding::Softcover | Binding::Zine);
    let ground = if paper { [0xec, 0xe7, 0xdc] } else { [0x1f, 0x2a, 0x35] };
    let mut items = Vec::new();
    match (&book.cover.back_photo, book.cover.back.as_str()) {
        (Some(s), "photo") => items.push(books_layout::photo_item(book, 0, s, Rect { x: -b, y: -b, w: w + 2.0 * b, h: h + 2.0 * b }, true, false)),
        _ if !book.title.trim().is_empty() => {
            // books.css .bk-backcover: the title 2% of the width high, 7% up from the foot
            let bh = w * 0.04;
            items.push(Item::Text {
                rect: Rect { x: w * 0.1, y: h * 0.93 - bh, w: w * 0.8, h: bh },
                text: book.title.to_uppercase(),
                style: book.text_style,
                role: if paper { "back-paper" } else { "back" }.into(),
            });
        }
        _ => {}
    }
    (PageGeom { number: u32::MAX, layout: None, chosen: None, items }, ground)
}

/// Lulu's paperback spine: pages / 444 + 0.06 inches (Book Creation Guide, p. 13).
fn lulu_spine_mm(pages: u32) -> f32 {
    (pages as f32 / 444.0 + 0.06) * INCH
}

/// The cover spread: back, spine and front, with `geo`'s bleed all round, at 300 ppi.
fn cover_spread(book: &Book, geo: &Geometry, ppm: f32, spine_mm: f32, words_on_spine: bool, photo: &dyn Fn(u32) -> Option<RgbImage>) -> RgbImage {
    let (w, h, b) = (geo.width_mm, geo.height_mm, geo.bleed_mm);
    let px = |mm: f32| (mm * ppm).round() as i64;
    let (total_w, total_h) = (2.0 * w + spine_mm + 2.0 * b, h + 2.0 * b);
    let (back, ground) = back_cover(book, geo);
    let mut out = RgbImage::from_pixel(px(total_w) as u32, px(total_h) as u32, image::Rgb(ground));
    let back_img = books_render::sheet(geo, &back, ground, ppm, true, photo);
    // the back's own bleed on the left, cut at its fold with the spine
    let back_part = imageops::crop_imm(&back_img, 0, 0, px(b + w) as u32, back_img.height()).to_image();
    imageops::replace(&mut out, &back_part, 0, 0);
    if let Some(front) = books_render::page(geo, 0, ppm, true, photo) {
        let cut = px(b);
        let part = imageops::crop_imm(&front, cut as u32, 0, front.width() - cut as u32, front.height()).to_image();
        imageops::replace(&mut out, &part, px(b + w + spine_mm), 0);
    }
    // Lulu: keep words 0.125 in clear of the spine's folds
    let clear = 0.125 * INCH;
    if words_on_spine && spine_mm - 2.0 * clear >= 3.0 && !book.title.trim().is_empty() {
        let role = if matches!(book.binding, Binding::Softcover | Binding::Zine) { "spine-paper" } else { "spine" };
        // drawn across, then turned to read from the head down, as English spines do
        let strip = books_render::strip(h * 0.8, spine_mm - 2.0 * clear, ground, ppm, &book.title.to_uppercase(), book.text_style, role);
        let down = imageops::rotate90(&strip);
        imageops::replace(&mut out, &down, px(b + w + clear), px(b + h * 0.1));
    }
    out
}

/// A wraparound cover on the board `w`: back, spine and front, the front cover's photo and
/// the back's run on into the wrap. The cover is laid out again with a bleed as wide as the
/// board's overhang plus its wrap, so a full-bleed cover photo covers the whole board.
fn wrap_cover(book: &Book, geo: &Geometry, ppm: f32, w: Wrap, photos: &Photos) -> RgbImage {
    let (tw, th) = (geo.width_mm, geo.height_mm);
    let e = ((w.panel_w + 2.0 * w.wrap - tw) / 2.0).max((w.panel_h + 2.0 * w.wrap - th) / 2.0).max(0.0);
    let g = books_layout::geometry_bled(book, Some(e));
    let px = |mm: f32| (mm * ppm).round() as i64;
    let (total_w, total_h) = (2.0 * (w.panel_w + w.wrap) + w.spine, w.panel_h + 2.0 * w.wrap);
    let (back, ground) = back_cover(book, &g);
    let mut pix = photos(&g, &[0]);
    pix.extend(photos_of(&back, &g, photos));
    let photo = |p: u32| pix.get(&p).cloned();
    let mut out = RgbImage::from_pixel(px(total_w) as u32, px(total_h) as u32, image::Rgb(ground));
    // each side's picture is (trim + 2e) square to the trim's centre; the board's panel and
    // wrap sit centred in it
    let (ox, oy) = (px((tw + 2.0 * e - w.panel_w - 2.0 * w.wrap) / 2.0), px((th + 2.0 * e - w.panel_h - 2.0 * w.wrap) / 2.0));
    let (side_w, side_h) = (px(w.panel_w + w.wrap) as u32, px(total_h) as u32);
    let back_img = books_render::sheet(&g, &back, ground, ppm, true, &photo);
    let part = imageops::crop_imm(&back_img, ox as u32, oy as u32, side_w, side_h).to_image();
    imageops::replace(&mut out, &part, 0, 0);
    if let Some(front) = books_render::page(&g, 0, ppm, true, &photo) {
        // the front without its wrap on the spine side
        let part = imageops::crop_imm(&front, (ox + px(w.wrap)) as u32, oy as u32, side_w, side_h).to_image();
        imageops::replace(&mut out, &part, px(w.wrap + w.panel_w + w.spine), 0);
    }
    // a title on the spine once it is wide enough to read: 0.4 in, less 4.5 pt of safety each side
    let clear = 4.5 / PT_PER_MM;
    if w.spine >= 0.4 * INCH && !book.title.trim().is_empty() {
        let strip = books_render::strip(w.panel_h * 0.7, w.spine - 2.0 * clear, ground, ppm, &book.title.to_uppercase(), book.text_style, "spine");
        let down = imageops::rotate90(&strip);
        imageops::replace(&mut out, &down, px(w.wrap + w.panel_w + clear), px(w.wrap + w.panel_h * 0.15));
    }
    if w.flap <= 0.0 {
        return out;
    }
    // a dust jacket: the flaps fold in beyond each panel, plain; the bleed is beyond them
    let (sw, sh) = w.size();
    let mut sheet = RgbImage::from_pixel(px(sw) as u32, px(sh) as u32, image::Rgb(ground));
    let inner = imageops::crop_imm(&out, px(w.wrap) as u32, 0, out.width() - 2 * px(w.wrap) as u32, out.height()).to_image();
    imageops::replace(&mut sheet, &inner, px(w.wrap + w.flap), 0);
    sheet
}

/// A page picture without its bleed on the binding edge (Blurb.com): page 1 and every odd
/// page is a right-hand page, bound on its left.
fn cut_gutter(img: &RgbImage, number: u32, bleed_px: u32) -> RgbImage {
    let x = if number % 2 == 1 { bleed_px } else { 0 };
    imageops::crop_imm(img, x, 0, img.width() - bleed_px, img.height()).to_image()
}

/// The photos one picture needs, as edited, at print size: the book's own print copy, else
/// `render` (path, version, pixels on the long edge). Not kept in the thumbnail cache: they
/// are far larger than any thumbnail.
fn photos_for(src: &Sources, book: &Book, geo: &Geometry, pages: &[u32]) -> BTreeMap<u32, RgbImage> {
    let need = books_render::needs(geo, pages, PX_PER_MM);
    let mut out = BTreeMap::new();
    for (&p, &px) in &need {
        let Some(r) = book.photos.get(p as usize) else { continue };
        // the copy is read only for a photo the caller may print
        if !(src.allow)(r) { continue; }
        let up = src.present.get(p as usize).copied().unwrap_or(false);
        let img = books_media::pick(&src.folder, r, px, up)
            .and_then(|(_, f)| books_media::load(&f))
            .filter(|i| i.width().max(i.height()) * 10 >= px * 9 || !up)
            .or_else(|| up.then(|| (src.render)(r, px)).flatten());
        if let Some(img) = img {
            out.insert(p, img);
        }
    }
    out
}

/// Where a print's photos come from: the book's print copies in `folder`, and `render`
/// for a photo whose copy is missing or too small (`present`: its file answers). `allow`
/// says which photos may be printed at all: an assistant's, only those in its folder.
pub(crate) struct Sources<'a> {
    pub render: &'a dyn Fn(&PhotoRef, u32) -> Option<RgbImage>,
    pub allow: &'a dyn Fn(&PhotoRef) -> bool,
    pub folder: PathBuf,
    pub present: Vec<bool>,
}

/// Writes the files for printer `target` into a new folder inside `folder` (the app's
/// Send to printer and the assistant's export_book).
pub(crate) fn export_into(target: &str, book: &Book, folder: &Path, src: &Sources, progress: &dyn Fn(u32, u32)) -> Result<ExportResult, String> {
    let t = self::target(target).ok_or("no such printer")?;
    let dir = folder.join(format!("{} - {}", stem(book), if t.printer.is_empty() { "print" } else { t.printer }));
    let photos = |g: &Geometry, pages: &[u32]| photos_for(src, book, g, pages);
    export(t, book, &dir, PX_PER_MM, &photos, progress)
}

/// Each picture of the book as the target lays them out, in order, each with whether it
/// carries the bleed: pages 1.., and the covers where the shape wants them.
fn draw(geo: &Geometry, ppm: f32, number: u32, bleed: bool, photos: &BTreeMap<u32, RgbImage>) -> Option<RgbImage> {
    books_render::page(geo, number, ppm, bleed, &|p| photos.get(&p).cloned())
}

fn pdf_page(img: &RgbImage, trim_mm: (f32, f32), bleed_mm: f32) -> Result<PdfPage, String> {
    let (tw, th) = trim_mm;
    let (w, h) = ((tw + 2.0 * bleed_mm) * PT_PER_MM, (th + 2.0 * bleed_mm) * PT_PER_MM);
    let b = bleed_mm * PT_PER_MM;
    Ok(PdfPage { media_pt: (w, h), trim_pt: [b, b, w - b, h - b], jpeg: books_pdf::jpeg(img, QUALITY)?, px: (img.width(), img.height()) })
}

/// Writes a PDF of `count` pages into `f`, each drawn by `page` (0..count) and written before
/// the next is drawn, so a long book is never held in memory. A file that fails is removed.
fn pdf_into(f: &Path, meta: &Meta, count: usize, mut page: impl FnMut(usize) -> Result<PdfPage, String>) -> Result<(), String> {
    let file = std::fs::File::create(f).map_err(|e| e.to_string())?;
    let written = (|| {
        let mut w = books_pdf::Writer::start(std::io::BufWriter::new(file), meta, count)?;
        for i in 0..count {
            w.page(&page(i)?)?;
        }
        w.finish().map(drop)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(f);
    }
    written
}

fn file_id(book: &Book, target: &str) -> [u8; 16] {
    use std::hash::{Hash, Hasher};
    let mut out = [0u8; 16];
    for (k, half) in out.chunks_mut(8).enumerate() {
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (k, &book.id, target, &book.title).hash(&mut h);
        half.copy_from_slice(&h.finish().to_be_bytes());
    }
    out
}

/// A file name from the book's title: letters, digits, spaces, dashes.
fn stem(book: &Book) -> String {
    let s: String = book.title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { ' ' }).collect();
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() { "Book".into() } else { s.chars().take(60).collect() }
}

/// Writes the target's files for `book` into `dir`, telling `progress` (done, of) as pages are drawn.
fn export(t: &Target, book: &Book, dir: &Path, ppm: f32, photos: &Photos, progress: &dyn Fn(u32, u32)) -> Result<ExportResult, String> {
    let geo = books_layout::geometry(book);
    let fit = Fit { geo: &geo, binding: book.binding, pages: book.page_count() };
    let (problems, mut warnings) = check(t, book, &fit);
    if !problems.is_empty() {
        return Err("the book does not fit this printer".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let n = fit.pages;
    let trim = (geo.width_mm, geo.height_mm);
    let name = stem(book);
    let made = chrono::Utc::now();
    let meta = |flavor, intent, which: &str| Meta { title: book.title.clone(), flavor, intent, made, id: file_id(book, &format!("{}:{which}", t.id)) };
    // a printer asking for more bleed than the book has gets the book's photos stretched to it
    let geo_print = if t.bleed_mm > geo.bleed_mm { Geometry { bleed_mm: t.bleed_mm, ..geo.clone() } } else { geo.clone() };
    // the bleed each picture is drawn with: the printer's, else the book's own
    let pb = if t.bleed_mm >= 0.0 { t.bleed_mm } else { geo.bleed_mm };
    let total = n + 2;
    let mut done = 0;
    let step = |done: &mut u32| {
        *done += 1;
        progress(*done, total);
    };
    let mut files = Vec::new();
    let page_img = |number: u32| -> Result<RgbImage, String> {
        let pix = photos(&geo_print, &[number]);
        draw(&geo_print, ppm, number, pb > 0.0, &pix).ok_or_else(|| format!("no page {number}"))
    };
    match t.shape {
        Shape::InteriorAndCover { cover } => {
            // Blurb.com asks for PDF/X-3:2002 on its PDF to Book page; nothing says the uploader enforces it
            let blurb_web = matches!(cover, CoverFile::BlurbWeb { .. });
            let (flavor, intent) = if blurb_web { (Flavor::X3, Some(GRACOL)) } else { (Flavor::Plain, None) };
            let f = dir.join(format!("{name} - pages.pdf"));
            pdf_into(&f, &meta(flavor, intent, "pages"), n as usize, |i| {
                let p = i as u32 + 1;
                let img = page_img(p)?;
                let page = if blurb_web {
                    let bp = (pb * ppm).round() as u32;
                    let cut = cut_gutter(&img, p, bp);
                    let (w, h) = ((trim.0 + pb) * PT_PER_MM, (trim.1 + 2.0 * pb) * PT_PER_MM);
                    let (b, l) = (pb * PT_PER_MM, if p % 2 == 1 { 0.0 } else { pb * PT_PER_MM });
                    PdfPage { media_pt: (w, h), trim_pt: [l, b, l + trim.0 * PT_PER_MM, h - b], jpeg: books_pdf::jpeg(&cut, QUALITY)?, px: (cut.width(), cut.height()) }
                } else {
                    pdf_page(&img, trim, pb)?
                };
                step(&mut done);
                Ok(page)
            })?;
            files.push(f);
            if cover == CoverFile::LuluPaperback {
                let mut pix = photos(&geo_print, &[0]);
                let back = back_cover(book, &geo_print).0;
                pix.extend(photos_of(&back, &geo_print, photos));
                let spine = lulu_spine_mm(n);
                let img = cover_spread(book, &geo_print, ppm, spine, n > 80, &|p| pix.get(&p).cloned());
                let (w, h) = ((2.0 * geo_print.width_mm + spine + 2.0 * pb) * PT_PER_MM, (geo_print.height_mm + 2.0 * pb) * PT_PER_MM);
                let b = pb * PT_PER_MM;
                let page = PdfPage { media_pt: (w, h), trim_pt: [b, b, w - b, h - b], jpeg: books_pdf::jpeg(&img, QUALITY)?, px: (img.width(), img.height()) };
                let f = dir.join(format!("{name} - cover.pdf"));
                std::fs::write(&f, books_pdf::write(&[page], &meta(Flavor::Plain, None, "cover"))?).map_err(|e| e.to_string())?;
                files.push(f);
            }
            if let Some(w) = wrap_for(cover, book, &geo, n) {
                let img = wrap_cover(book, &geo, ppm, w, photos);
                let (tw, th) = (w.size().0 * PT_PER_MM, w.size().1 * PT_PER_MM);
                let b = w.wrap * PT_PER_MM;
                let page = PdfPage { media_pt: (tw, th), trim_pt: [b, b, tw - b, th - b], jpeg: books_pdf::jpeg(&img, QUALITY)?, px: (img.width(), img.height()) };
                let f = dir.join(format!("{name} - cover.pdf"));
                std::fs::write(&f, books_pdf::write(&[page], &meta(flavor, intent, "cover"))?).map_err(|e| e.to_string())?;
                files.push(f);
            }
            step(&mut done);
            step(&mut done);
        }
        Shape::Inline => {
            // the trim, nothing beyond it: "Do not add bleed or cut marks"
            let flat = Geometry { bleed_mm: 0.0, ..geo.clone() };
            let one = |number: u32| -> Result<RgbImage, String> {
                let pix = photos(&flat, &[number]);
                draw(&flat, ppm, number, false, &pix).ok_or_else(|| format!("no page {number}"))
            };
            // the cover, the pages, a white page when the back cover would otherwise face the wrong way, the back cover
            let blank = n % 2 == 1;
            let count = n as usize + 2 + usize::from(blank);
            let f = dir.join(format!("{name}.pdf"));
            pdf_into(&f, &meta(Flavor::Plain, None, "book"), count, |i| {
                if blank && i == count - 2 {
                    return pdf_page(&RgbImage::from_pixel((trim.0 * ppm).round() as u32, (trim.1 * ppm).round() as u32, image::Rgb([255; 3])), trim, 0.0);
                }
                let page = if i + 1 < count {
                    pdf_page(&one(i as u32)?, trim, 0.0)?
                } else {
                    let (back, ground) = back_cover(book, &flat);
                    let pix = photos_of(&back, &flat, photos);
                    pdf_page(&books_render::sheet(&flat, &back, ground, ppm, false, &|p| pix.get(&p).cloned()), trim, 0.0)?
                };
                step(&mut done);
                Ok(page)
            })?;
            if blank {
                warnings.push(Warning::BlankAdded);
            }
            files.push(f);
        }
        Shape::AnyPdf => {
            let x4 = |which| meta(Flavor::X4, Some(GRACOL), which);
            let f = dir.join(format!("{name} - pages.pdf"));
            pdf_into(&f, &x4("pages"), n as usize, |i| {
                let page = pdf_page(&page_img(i as u32 + 1)?, trim, pb)?;
                step(&mut done);
                Ok(page)
            })?;
            files.push(f);
            let front = page_img(0)?;
            step(&mut done);
            let (back, ground) = back_cover(book, &geo_print);
            let pix = photos_of(&back, &geo_print, photos);
            let back_img = books_render::sheet(&geo_print, &back, ground, ppm, true, &|p| pix.get(&p).cloned());
            step(&mut done);
            let covers = vec![pdf_page(&front, trim, pb)?, pdf_page(&back_img, trim, pb)?];
            let f = dir.join(format!("{name} - covers.pdf"));
            std::fs::write(&f, books_pdf::write(&covers, &x4("covers"))?).map_err(|e| e.to_string())?;
            files.push(f);
        }
        Shape::SelphySpreads => {
            let mut save = |img: &RgbImage, file: String| -> Result<(), String> {
                let f = dir.join(file);
                std::fs::write(&f, books_pdf::jpeg(img, QUALITY)?).map_err(|e| e.to_string())?;
                files.push(f);
                Ok(())
            };
            // two pages side by side; `None` is a white half
            let pair = |l: Option<RgbImage>, r: Option<RgbImage>| -> Result<RgbImage, String> {
                let one = l.as_ref().or(r.as_ref()).ok_or("an empty print")?;
                let (pw, ph) = (one.width(), one.height());
                let mut out = RgbImage::from_pixel(2 * pw, ph, image::Rgb([255, 255, 255]));
                if let Some(l) = &l {
                    imageops::replace(&mut out, l, 0, 0);
                }
                if let Some(r) = &r {
                    imageops::replace(&mut out, r, pw as i64, 0);
                }
                Ok(out)
            };
            let digits = (n / 2 + 1).to_string().len().max(2);
            let (back, ground) = back_cover(book, &geo_print);
            let pix = photos_of(&back, &geo_print, photos);
            let back_img = books_render::sheet(&geo_print, &back, ground, ppm, true, &|p| pix.get(&p).cloned());
            save(&pair(Some(back_img), Some(page_img(0)?))?, format!("{name} - {:0digits$} cover.jpg", 0))?;
            step(&mut done);
            // print k holds pages 2k-2 and 2k-1: page 1 on the right of the first,
            // the last page on the left of the last
            // a page with nothing on it leaves its half white, and a print of two such
            // halves is not made: it would cost a sheet for nothing
            let empty = |pg: &crate::books::Page| pg.photos.is_empty() && pg.text.trim().is_empty();
            let mut k = 1;
            let mut p = 0;
            while p <= n {
                let blank = |q: u32| q == 0 || q > n || (q == 1 && empty(&book.first)) || (q == n && empty(&book.last));
                if blank(p) && blank(p + 1) {
                    done += 1;
                    p += 2;
                    continue;
                }
                let l = if p == 0 { None } else { Some(page_img(p)?) };
                let r = if p + 1 > n { None } else { Some(page_img(p + 1)?) };
                save(&pair(l, r)?, format!("{name} - {k:0digits$}.jpg"))?;
                done += if p == 0 || p + 1 > n { 1 } else { 2 };
                progress(done.min(total), total);
                k += 1;
                p += 2;
            }
            done = total;
            progress(done, total);
        }
        Shape::MiniZine => {
            // numbered so that a file picker, sorting by name, hands them over in panel order
            let mut save = |img: &RgbImage, file: String| -> Result<(), String> {
                let f = dir.join(file);
                std::fs::write(&f, books_pdf::jpeg(img, QUALITY)?).map_err(|e| e.to_string())?;
                files.push(f);
                Ok(())
            };
            save(&page_img(0)?, format!("{name} - 1 cover.jpg"))?;
            step(&mut done);
            for p in 2..n {
                save(&page_img(p)?, format!("{name} - {p}.jpg"))?;
                step(&mut done);
            }
            let (back, ground) = back_cover(book, &geo_print);
            let pix = photos_of(&back, &geo_print, photos);
            save(&books_render::sheet(&geo_print, &back, ground, ppm, true, &|p| pix.get(&p).cloned()), format!("{name} - {n} back.jpg"))?;
            // pages 1 and 8 are not drawn
            done = total;
            progress(done, total);
        }
        Shape::Jpegs => {
            let digits = n.to_string().len().max(3);
            let mut save = |img: &RgbImage, file: String| -> Result<(), String> {
                let f = dir.join(file);
                std::fs::write(&f, books_pdf::jpeg(img, QUALITY)?).map_err(|e| e.to_string())?;
                files.push(f);
                Ok(())
            };
            save(&page_img(0)?, format!("{name} - cover front.jpg"))?;
            step(&mut done);
            for p in 1..=n {
                save(&page_img(p)?, format!("{name} - page {p:0digits$}.jpg"))?;
                step(&mut done);
            }
            let (back, ground) = back_cover(book, &geo_print);
            let pix = photos_of(&back, &geo_print, photos);
            save(&books_render::sheet(&geo_print, &back, ground, ppm, true, &|p| pix.get(&p).cloned()), format!("{name} - cover back.jpg"))?;
            step(&mut done);
        }
    }
    Ok(ExportResult { files: files.iter().map(|f| f.to_string_lossy().into_owned()).collect(), warnings })
}

/// The photos a page that is not one of the book's (the back cover) needs.
fn photos_of(pg: &PageGeom, geo: &Geometry, photos: &Photos) -> BTreeMap<u32, RgbImage> {
    if !pg.items.iter().any(|i| matches!(i, Item::Photo { .. })) {
        return BTreeMap::new();
    }
    let mut g = geo.clone();
    g.pages = vec![PageGeom { number: u32::MAX, ..pg.clone() }];
    photos(&g, &[u32::MAX])
}

/// Coated GRACoL 2006, the condition Gelato and Lulu name for CMYK; the pages stay sRGB
/// (PDF/X-4 allows device-independent colour) and the printer converts them.
const GRACOL: OutputIntent = OutputIntent { identifier: "CGATS21_CRPC1", condition: "Coated GRACoL 2006", info: "Coated GRACoL 2006 (ISO 12647-2:2004 Amd 1)" };

/// The targets and whether each takes the book as it is.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_export_targets(state: State<'_, AppState>, id: String) -> Result<Vec<ExportTarget>, String> {
    Ok(targets_for(&Store::new(&state.runtime).read(&id)?))
}

/// Every target, and whether each takes `book` as it is (the assistant's check_printers too).
pub(crate) fn targets_for(book: &Book) -> Vec<ExportTarget> {
    let geo = books_layout::geometry(book);
    let fit = Fit { geo: &geo, binding: book.binding, pages: book.page_count() };
    TARGETS
        .iter()
        .map(|t| {
            let (problems, warnings) = check(t, book, &fit);
            let (papers, paper) = papers_of(t, book, &geo);
            ExportTarget { id: t.id.into(), printer: t.printer.into(), problems, warnings, source: t.source.into(), checked: t.checked.into(), papers, paper }
        })
        .collect()
}

/// The papers `t` offers for `book`'s size and binding, and the one it would print on.
fn papers_of(t: &Target, book: &Book, geo: &Geometry) -> (Vec<String>, String) {
    let Shape::InteriorAndCover { cover: CoverFile::BlurbWeb { jacket } } = t.shape else { return (vec![], String::new()) };
    let Some(size) = books_blurb::size_of(geo.width_mm, geo.height_mm) else { return (vec![], String::new()) };
    let papers = books_blurb::cover_for(book.binding, jacket).map(|c| books_blurb::papers_for(size, c, book.binding)).unwrap_or_default();
    (papers.into_iter().map(String::from).collect(), books_blurb::paper_of(book, size))
}

/// Writes the files for target `target` into a new folder inside `folder`, emitting
/// `book-export-progress` ({ done, of }) as pages are drawn.
#[tauri::command]
#[specta::specta]
pub(crate) async fn book_export(app: AppHandle, state: State<'_, AppState>, id: String, target: String, folder: String) -> Result<ExportResult, String> {
    self::target(&target).ok_or("no such printer")?;
    // the folder the user chose in Send to printer: an absolute one that is there
    let folder = PathBuf::from(folder);
    if !folder.is_absolute() || !folder.is_dir() {
        return Err(format!("{} is not a folder; choose another", folder.display()));
    }
    let store = Store::new(&state.runtime);
    let book = store.read(&id)?;
    let book_folder = store.folder(&id).map_err(|e| e.to_string())?;
    let (tagged, frames) = (state.tagged.clone(), state._frame_output.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let render = |r: &PhotoRef, px: u32| books_media::engine_render(&tagged, &frames, &r.path, i64::from(r.version), px, false).map(|(i, _)| i);
        let src = Sources { render: &render, allow: &|_| true, folder: book_folder, present: crate::books_cmds::presence(&book) };
        export_into(&target, &book, &folder, &src, &|done, of| {
            let _ = app.emit("book-export-progress", serde_json::json!({ "done": done, "of": of }));
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::books::tests::photo;

    fn book(binding: Binding, size: &str, spreads: usize) -> Book {
        let photos: Vec<_> = (0..spreads as u32 * 2 + 3).map(|i| photo(i, 3000, 2000)).collect();
        let mut b = books_layout::first_draft("Summer by the sea", binding, size, &photos);
        while b.spreads.len() > spreads {
            b.spreads.pop();
        }
        b.custom_size = None;
        b
    }

    fn sized(mut b: Book, w: f32, h: f32, bleed: f32) -> Book {
        b.custom_size = Some(crate::books::CustomSize { width_mm: w, height_mm: h, bleed_mm: bleed, separate_cover: false });
        b
    }

    fn grey(_: &Geometry, _: &[u32]) -> BTreeMap<u32, RgbImage> {
        (0..64).map(|p| (p, RgbImage::from_pixel(300, 200, image::Rgb([120, 140, 160])))).collect()
    }

    fn tool(name: &str) -> bool {
        std::process::Command::new(name).arg("-v").output().is_ok()
    }

    fn pdfinfo(f: &Path, page: Option<u32>) -> String {
        let mut c = std::process::Command::new("pdfinfo");
        if let Some(p) = page {
            c.args(["-f", &p.to_string(), "-l", &p.to_string(), "-box"]);
        }
        String::from_utf8_lossy(&c.arg(f).output().unwrap().stdout).into_owned()
    }

    /// The numbers on pdfinfo's line that holds `key` ("size:", "TrimBox:", "Pages:").
    fn nums(info: &str, key: &str) -> Vec<f32> {
        let line = info.lines().find(|l| l.contains(key)).unwrap_or_else(|| panic!("{key} in {info}"));
        line.split(key).nth(1).unwrap().split_whitespace().filter_map(|w| w.parse().ok()).collect()
    }

    #[test]
    fn a_book_fits_a_printer_by_its_size_binding_and_pages() {
        let b = sized(book(Binding::Softcover, "any.8x8", 15), 8.5 * INCH, 8.5 * INCH, 3.175);
        let geo = books_layout::geometry(&b);
        let fit = Fit { geo: &geo, binding: b.binding, pages: b.page_count() };
        assert_eq!(b.page_count(), 32);
        let (p, _) = check(target("lulu.paperback").unwrap(), &b, &fit);
        assert!(p.is_empty(), "{p:?}");
        let (p, _) = check(target("lulu.hardcover").unwrap(), &b, &fit);
        assert!(matches!(p[..], [Problem::Binding { .. }]));
        let (p, _) = check(target("prodigi").unwrap(), &b, &fit);
        assert!(matches!(p[..], [Problem::Size { .. }]));
        let short = sized(book(Binding::Softcover, "any.8x8", 10), 8.5 * INCH, 8.5 * INCH, 3.175);
        let geo = books_layout::geometry(&short);
        let (p, w) = check(target("lulu.paperback").unwrap(), &short, &Fit { geo: &geo, binding: short.binding, pages: short.page_count() });
        assert_eq!(p, vec![Problem::Pages { min: 32, max: 800, have: 22 }]);
        assert!(w.contains(&Warning::NoSpineText));
    }

    #[test]
    fn the_paperback_spine_follows_lulus_rule() {
        // the guide's own figures: 210 pages on a 6 x 9 is 920 x 666 pt with the bleed
        let w = 2.0 * 6.0 * INCH + lulu_spine_mm(210) + 2.0 * 3.175;
        assert!((w * PT_PER_MM - 920.4).abs() < 0.5, "{}", w * PT_PER_MM);
    }

    #[test]
    fn lulu_files_have_the_bleed_all_round_and_the_cover_spread() {
        if !tool("pdfinfo") {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let b = sized(book(Binding::Softcover, "any.8x8", 15), 8.5 * INCH, 8.5 * INCH, 3.175);
        let r = export(target("lulu.paperback").unwrap(), &b, dir.path(), 1.0, &grey, &|_, _| {}).unwrap();
        assert_eq!(r.files.len(), 2);
        let pages = pdfinfo(Path::new(&r.files[0]), Some(1));
        assert_eq!(nums(&pdfinfo(Path::new(&r.files[0]), None), "Pages:"), vec![32.0]);
        // 8.75 in = 630 pt with the bleed; the trim 9 pt (0.125 in) inside it
        assert_eq!(nums(&pages, "size:"), vec![630.0, 630.0], "{pages}");
        assert_eq!(nums(&pages, "TrimBox:"), vec![9.0, 9.0, 621.0, 621.0], "{pages}");
        assert_eq!(nums(&pages, "BleedBox:"), vec![0.0, 0.0, 630.0, 630.0], "{pages}");
        let cover = pdfinfo(Path::new(&r.files[1]), Some(1));
        // 2 x 8.5 + (32 / 444 + 0.06) + 0.25 in wide, 8.75 in high
        let want = (17.0 + 32.0 / 444.0 + 0.06 + 0.25) * 72.0;
        let got = nums(&cover, "size:")[0];
        assert!((got - want).abs() < 0.5, "{got} {want}");
    }

    /// Blurb's calculator, asked 2026-12-28: the cover PDF in inches for a size, binding, paper,
    /// page count and (jacket) dust jacket.
    const BLURB_COVERS: &[(&str, Binding, &str, u32, bool, f32, f32)] = &[
        ("blurbweb.10x8", Binding::Hardcover, "standard", 20, false, 20.597, 9.0),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 100, false, 20.708, 9.0),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 240, false, 21.056, 9.0),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 440, false, 21.375, 9.0),
        ("blurbweb.10x8", Binding::Hardcover, "premium-matte", 20, false, 20.597, 9.0),
        ("blurbweb.10x8", Binding::Hardcover, "premium-matte", 240, false, 21.236, 9.0),
        ("blurbweb.10x8", Binding::Softcover, "standard", 20, false, 19.306, 8.25),
        ("blurbweb.10x8", Binding::Softcover, "standard", 100, false, 19.5, 8.25),
        ("blurbweb.10x8", Binding::Softcover, "standard", 440, false, 20.25, 8.25),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 20, true, 28.986, 8.5),
        ("blurbweb.10x8", Binding::Layflat, "pro_photo_layflat", 20, false, 20.694, 9.0),
        ("blurbweb.10x8", Binding::Layflat, "pro_photo_layflat", 110, false, 22.139, 9.0),
        ("blurbweb.small-square", Binding::Hardcover, "standard", 20, false, 15.042, 7.625),
        ("blurbweb.small-square", Binding::Softcover, "standard", 20, false, 13.806, 6.875),
        ("blurbweb.small-square", Binding::Hardcover, "standard", 20, true, 21.736, 7.125),
        ("blurbweb.small-square", Binding::Layflat, "pro_photo_layflat", 20, false, 15.139, 7.625),
        ("blurbweb.8x10", Binding::Hardcover, "standard", 20, false, 17.569, 10.986),
        ("blurbweb.8x10", Binding::Softcover, "standard", 20, false, 16.306, 10.25),
        ("blurbweb.8x10", Binding::Hardcover, "standard", 20, true, 25.736, 10.5),
        ("blurbweb.13x11", Binding::Hardcover, "standard", 20, false, 26.569, 11.625),
        ("blurbweb.13x11", Binding::Hardcover, "standard", 20, true, 34.986, 11.125),
        ("blurbweb.12x12", Binding::Hardcover, "standard", 20, false, 24.903, 12.75),
        ("blurbweb.12x12", Binding::Hardcover, "standard", 20, true, 33.014, 12.25),
        ("blurbweb.12x12", Binding::Layflat, "pro_uncoated_layflat", 20, false, 25.0, 12.75),
        // the jacket is as wide at every page count; its flaps give the spine room
        ("blurbweb.10x8", Binding::Hardcover, "standard", 100, true, 28.986, 8.5),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 200, true, 29.0, 8.5),
        ("blurbweb.10x8", Binding::Hardcover, "premium-matte", 200, true, 29.0, 8.5),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 300, true, 28.986, 8.5),
        ("blurbweb.10x8", Binding::Hardcover, "standard", 440, true, 28.986, 8.5),
        ("blurbweb.small-square", Binding::Hardcover, "standard", 300, true, 21.736, 7.125),
        ("blurbweb.12x12", Binding::Hardcover, "standard", 300, true, 33.014, 12.25),
        // the spine does not depend on the size
        ("blurbweb.small-square", Binding::Hardcover, "standard", 300, false, 15.681, 7.625),
        ("blurbweb.12x12", Binding::Hardcover, "standard", 300, false, 25.542, 12.75),
        ("blurbweb.8x10", Binding::Softcover, "standard", 300, false, 16.931, 10.25),
        ("blurbweb.small-square", Binding::Softcover, "standard", 300, false, 14.431, 6.875),
        ("blurbweb.13x11", Binding::Layflat, "pro_photo_layflat", 60, false, 27.236, 11.625),
        ("blurbweb.8x10", Binding::Layflat, "pro_uncoated_layflat", 20, false, 17.667, 10.986),
        ("blurbweb.small-square", Binding::Layflat, "pro_uncoated_layflat", 60, false, 15.569, 7.625),
    ];

    #[test]
    fn every_blurb_com_cover_is_the_calculators() {
        for &(size, binding, paper, pages, jacket, w, h) in BLURB_COVERS {
            let mut b = book(binding, size, 9);
            b.paper = paper.into();
            let geo = books_layout::geometry(&b);
            let got = wrap_for(CoverFile::BlurbWeb { jacket }, &b, &geo, pages).map(|w| w.size()).unwrap_or_else(|| panic!("no cover for {size} {binding:?} {paper} {pages} jacket {jacket}"));
            let (gw, gh) = (got.0 / INCH, got.1 / INCH);
            assert!((gw - w).abs() < 0.002 && (gh - h).abs() < 0.002, "{size} {binding:?} {paper} {pages} jacket {jacket}: {gw:.3} x {gh:.3}, the calculator says {w} x {h}");
        }
    }

    #[test]
    fn blurb_com_says_which_paper_and_how_many_pages() {
        // a large square comes in no softcover; premium paper stops at 240 pages; a layflat book
        // takes only the layflat papers; the mini square is left out (books_blurb::SIZES says why)
        assert!(books_blurb::size_of(127.0, 127.0).is_none());
        let b = book(Binding::Softcover, "blurbweb.12x12", 9);
        let f = Fit { geo: &books_layout::geometry(&b), binding: b.binding, pages: 20 };
        assert!(matches!(blurb_problems(&b, &f, false)[..], [Problem::Binding { .. }]));
        let mut b = book(Binding::Hardcover, "blurbweb.10x8", 9);
        b.paper = "premium-matte".into();
        let geo = books_layout::geometry(&b);
        assert_eq!(blurb_problems(&b, &Fit { geo: &geo, binding: b.binding, pages: 240 }, false), vec![]);
        assert!(matches!(blurb_problems(&b, &Fit { geo: &geo, binding: b.binding, pages: 242 }, false)[..], [Problem::Pages { max: 240, .. }]));
        assert!(matches!(blurb_problems(&b, &Fit { geo: &geo, binding: b.binding, pages: 31 }, false)[..], [Problem::Pages { .. }]));
        let mut b = book(Binding::Layflat, "blurbweb.10x8", 9);
        b.paper = "standard".into();
        let geo = books_layout::geometry(&b);
        assert!(matches!(&blurb_problems(&b, &Fit { geo: &geo, binding: b.binding, pages: 30 }, false)[..], [Problem::Paper { papers }] if papers.iter().all(|p| p.ends_with("_layflat"))));
    }

    #[test]
    fn a_selphy_book_is_a_postcard_print_a_spread_and_one_for_the_cover() {
        let t = target("selphy.postcard").unwrap();
        let mut b = book(Binding::Layflat, "selphy.half-postcard", 3);
        b.last = crate::books::Page { layout: crate::books::Layout::Text, photos: vec![], text: "The end".into() };
        let n = b.page_count();
        assert_eq!(n, 8);
        let geo = books_layout::geometry(&b);
        let (p, _) = check(t, &b, &Fit { geo: &geo, binding: b.binding, pages: n });
        assert!(p.is_empty(), "{p:?}");
        let soft = book(Binding::Softcover, "selphy.half-postcard", 3);
        let g = books_layout::geometry(&soft);
        assert!(matches!(check(t, &soft, &Fit { geo: &g, binding: soft.binding, pages: soft.page_count() }).0[..], [Problem::Binding { .. }]));
        let dir = tempfile::tempdir().unwrap();
        let r = export(t, &b, dir.path(), 2.0, &grey, &|_, _| {}).unwrap();
        // the cover, then page 1 alone, three spreads, the last page alone
        assert_eq!(r.files.len(), 1 + 5);
        // with nothing on the last page, its print is left out
        let mut short = b.clone();
        short.last = crate::books::Page { layout: crate::books::Layout::Blank, photos: vec![], text: String::new() };
        let d2 = tempfile::tempdir().unwrap();
        assert_eq!(export(t, &short, d2.path(), 2.0, &grey, &|_, _| {}).unwrap().files.len(), 1 + 4);
        let names: Vec<String> = r.files.iter().map(|f| Path::new(f).file_name().unwrap().to_string_lossy().into_owned()).collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted, "{names:?}");
        for f in &r.files {
            let img = image::open(f).unwrap();
            assert_eq!((img.width(), img.height()), (296, 200), "{f}");
        }
        // the white half beside page 1, and beside the last page
        let first = image::open(&r.files[1]).unwrap().to_rgb8();
        assert_eq!(first.get_pixel(20, 100).0, [255, 255, 255]);
        let last = image::open(&r.files[5]).unwrap().to_rgb8();
        assert_eq!(last.get_pixel(276, 100).0, [255, 255, 255]);
    }

    #[test]
    fn a_mini_zine_is_eight_panels_in_dirty_little_zines_import_order() {
        let t = target("dirtylittlezine").unwrap();
        let mut b = book(Binding::Zine, "dirtylittlezine.letter", 3);
        assert_eq!(b.page_count(), 8);
        let geo = books_layout::geometry(&b);
        assert!((geo.width_mm - 69.85).abs() < 0.01 && (geo.height_mm - 107.95).abs() < 0.01 && geo.bleed_mm == 0.0);
        let fit = |b: &Book, g| Fit { geo: g, binding: b.binding, pages: b.page_count() };
        let (p, w) = check(t, &b, &fit(&b, &geo));
        assert!(p.is_empty() && !w.iter().any(|w| matches!(w, Warning::LeftOut { .. })), "{p:?} {w:?}");
        // a photo on page 1 has no panel
        b.first.photos = vec![b.cover.photo.clone().unwrap()];
        let (_, w) = check(t, &b, &fit(&b, &geo));
        assert!(w.iter().any(|w| matches!(w, Warning::LeftOut { pages } if pages == &vec![1])), "{w:?}");
        // twelve pages are too many, an A5 page is not a panel
        let mut long = book(Binding::Zine, "dirtylittlezine.a4", 3);
        assert_eq!(long.page_count(), 8, "a draft keeps to the printer's eight");
        long.spreads.extend(long.spreads[..2].to_vec());
        let g = books_layout::geometry(&long);
        assert!(matches!(check(t, &long, &fit(&long, &g)).0[..], [Problem::Pages { min: 8, max: 8, have: 12 }]));
        let a5 = book(Binding::Zine, "any.a5-portrait", 3);
        let g = books_layout::geometry(&a5);
        assert!(matches!(check(t, &a5, &fit(&a5, &g)).0[..], [Problem::Size { .. }]));
        let dir = tempfile::tempdir().unwrap();
        let r = export(t, &book(Binding::Zine, "dirtylittlezine.a3", 3), dir.path(), 2.0, &grey, &|_, _| {}).unwrap();
        let names: Vec<String> = r.files.iter().map(|f| Path::new(f).file_name().unwrap().to_string_lossy().into_owned()).collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted, "a picker sorting by name keeps the panel order");
        assert_eq!(names.len(), 8);
        assert!(names[0].ends_with(" - 1 cover.jpg") && names[7].ends_with(" - 8 back.jpg"), "{names:?}");
        let img = image::open(&r.files[3]).unwrap();
        assert_eq!((img.width(), img.height()), (210, 297));
    }

    #[test]
    fn a_book_in_a_retired_print_api_size_keeps_its_trim() {
        for (id, stand_in) in [("blurb.10x8", "any.10x8"), ("blurb.11x8.5", "lulu.11x8.5")] {
            let mut b = book(Binding::Hardcover, "any.10x8", 9);
            b.size = id.into();
            let s = books_layout::size_of(&b);
            assert_eq!(s.id, stand_in);
        }
    }

    #[test]
    fn a_wraparound_cover_photo_covers_the_whole_front_and_its_wrap() {
        let b = book(Binding::Hardcover, "blurbweb.10x8", 9);
        let geo = books_layout::geometry(&b);
        let w = wrap_for(CoverFile::BlurbWeb { jacket: false }, &b, &geo, 20).unwrap();
        let red = |g: &Geometry, pages: &[u32]| -> BTreeMap<u32, RgbImage> {
            let _ = (g, pages);
            (0..64).map(|p| (p, RgbImage::from_pixel(300, 200, image::Rgb([200, 20, 20])))).collect()
        };
        let ppm = 2.0;
        let img = wrap_cover(&b, &geo, ppm, w, &red);
        let px = |mm: f32| (mm * ppm) as u32;
        let x0 = px(w.wrap + w.panel_w + w.spine) + 2;
        let (x1, y1) = (img.width() - 2, img.height() - 2);
        for (x, y) in [(x0, 1), (x1, 1), (x0, y1), (x1, y1), ((x0 + x1) / 2, y1), (x1, img.height() / 2)] {
            assert_eq!(img.get_pixel(x, y).0, [200, 20, 20], "front at {x},{y} of {}x{}", img.width(), img.height());
        }
    }

    #[test]
    fn blurb_com_pages_have_no_bleed_at_the_binding_and_the_calculators_cover() {
        let b = sized(book(Binding::Hardcover, "any.10x8", 9), 9.5 * INCH, 8.0 * INCH, 3.175);
        let geo = books_layout::geometry(&b);
        let (p, _) = check(target("blurb.web").unwrap(), &b, &Fit { geo: &geo, binding: b.binding, pages: 20 });
        assert!(p.is_empty(), "{p:?}");
        // standard paper: 20 to 440 pages
        assert_eq!(wrap_for(CoverFile::BlurbWeb { jacket: false }, &b, &geo, 442), None);
        let (p, _) = check(target("blurb.web").unwrap(), &b, &Fit { geo: &geo, binding: b.binding, pages: 442 });
        assert!(matches!(p.as_slice(), [Problem::Pages { min: 20, max: 440, .. }]), "{p:?}");
        if !tool("pdfinfo") {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let r = export(target("blurb.web").unwrap(), &b, dir.path(), 1.0, &grey, &|_, _| {}).unwrap();
        let bytes = std::fs::read(&r.files[0]).unwrap();
        assert!(bytes.starts_with(b"%PDF-1.3"));
        assert!(String::from_utf8_lossy(&bytes).contains("/GTS_PDFXVersion (PDF/X-3:2002)"));
        // 9.625 x 8.25 in; a right-hand page is cut at its left (binding) edge, a left-hand at its right
        let right = pdfinfo(Path::new(&r.files[0]), Some(1));
        assert_eq!(nums(&right, "size:"), vec![693.0, 594.0], "{right}");
        assert_eq!(nums(&right, "TrimBox:"), vec![0.0, 9.0, 684.0, 585.0], "{right}");
        let left = pdfinfo(Path::new(&r.files[0]), Some(2));
        assert_eq!(nums(&left, "TrimBox:"), vec![9.0, 9.0, 693.0, 585.0], "{left}");
        let cover = pdfinfo(Path::new(&r.files[1]), Some(1));
        let size = nums(&cover, "size:");
        // 20.597 x 9.0 in
        assert!((size[0] - 20.597 * 72.0).abs() < 0.5 && (size[1] - 648.0).abs() < 0.5, "{cover}");
    }

    #[test]
    fn prodigi_gets_one_file_at_the_trim_covers_first_and_last() {
        if !tool("pdfinfo") {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let b = sized(book(Binding::Hardcover, "any.8x8", 12), 210.0, 210.0, 3.0);
        let r = export(target("prodigi").unwrap(), &b, dir.path(), 1.0, &grey, &|_, _| {}).unwrap();
        assert_eq!(r.files.len(), 1);
        let info = pdfinfo(Path::new(&r.files[0]), None);
        // the front cover, 26 pages and the back cover: an even 28
        assert_eq!(nums(&info, "Pages:"), vec![28.0], "{info}");
        let first = pdfinfo(Path::new(&r.files[0]), Some(1));
        assert!((nums(&first, "size:")[0] - 595.276).abs() < 0.01, "{first}");
        assert_eq!(nums(&first, "TrimBox:"), nums(&first, "MediaBox:"));
        assert!(r.warnings.iter().all(|w| *w != Warning::BlankAdded));
    }

    #[test]
    fn any_printer_pdf_is_pdfx4_and_ghostscript_reads_it() {
        if !tool("gs") || !tool("pdfimages") {
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let b = sized(book(Binding::Hardcover, "any.8x8", 3), 203.2, 203.2, 3.175);
        let r = export(target("any.pdf").unwrap(), &b, dir.path(), PX_PER_MM, &grey, &|_, _| {}).unwrap();
        for f in &r.files {
            let out = std::process::Command::new("gs").args(["-q", "-dNOPAUSE", "-dBATCH", "-sDEVICE=nullpage"]).arg(f).output().unwrap();
            assert!(out.status.success() && out.stderr.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));
            let list = String::from_utf8_lossy(&std::process::Command::new("pdfimages").arg("-list").arg(f).output().unwrap().stdout).into_owned();
            // every page one 300 ppi JPEG with its ICC profile
            assert!(list.lines().skip(2).all(|l| l.contains("jpeg") && l.contains("icc") && l.split_whitespace().nth(12) == Some("300")), "{list}");
        }
    }

    #[test]
    fn the_back_cover_is_the_cloth_or_card_with_the_title() {
        let b = sized(book(Binding::Softcover, "any.8x8", 2), 200.0, 200.0, 3.0);
        let geo = books_layout::geometry(&b);
        let (pg, ground) = back_cover(&b, &geo);
        assert_eq!(ground, [0xec, 0xe7, 0xdc]);
        assert!(matches!(&pg.items[..], [Item::Text { text, .. }] if text == "SUMMER BY THE SEA"));
        let img = books_render::sheet(&geo, &pg, ground, 4.0, true, &|_| None);
        // the card everywhere but the title's line
        assert_eq!(img.get_pixel(10, 10).0, [0xec, 0xe7, 0xdc]);
        let inked = (0..img.width()).any(|x| img.get_pixel(x, (img.height() as f32 * 0.9) as u32).0 != [0xec, 0xe7, 0xdc]);
        assert!(inked);
    }

    /// `IMMAGE_EXPORT_SAMPLES=<dir> cargo test write_samples -- --ignored`: every target's
    /// files for a synthetic book, to look at.
    #[test]
    #[ignore]
    fn write_samples() {
        let dir = PathBuf::from(std::env::var("IMMAGE_EXPORT_SAMPLES").expect("IMMAGE_EXPORT_SAMPLES"));
        let shades = |_: &Geometry, _: &[u32]| -> BTreeMap<u32, RgbImage> {
            (0..64).map(|p| (p, RgbImage::from_fn(300, 200, |x, y| image::Rgb([(x * 255 / 300) as u8, (y * 255 / 200) as u8, (p * 37 % 255) as u8])))).collect()
        };
        for (id, binding, w, h, spreads) in [("lulu.paperback", Binding::Softcover, 8.5 * INCH, 8.5 * INCH, 50), ("prodigi", Binding::Hardcover, 210.0, 210.0, 12), ("any.pdf", Binding::Hardcover, 203.2, 203.2, 4)] {
            let b = sized(book(binding, "any.8x8", spreads), w, h, 3.175);
            let r = export(target(id).unwrap(), &b, &dir.join(id), 3.0, &shades, &|_, _| {}).unwrap();
            println!("{id}: {:?} {:?}", r.files, r.warnings);
        }
    }
}
