//! Blurb.com's PDF to Book: its photo book sizes, covers and papers, as its book size
//! calculator gives them (https://www.blurb.com/make/pdf_to_book/booksize_calculator,
//! asked 2026-12-28 for every size, cover and paper, and each paper's page counts). Every
//! measure here is the calculator's own, in inches; nothing is worked out from a rule.

use crate::books::{Binding, Book};

/// The cover Blurb makes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cover {
    Softcover,
    /// a hardcover with the picture printed on the board ("Hardcover, ImageWrap")
    ImageWrap,
    /// a plain hardcover inside a printed jacket with flaps ("Hardcover, Dust Jacket")
    DustJacket,
}

/// One of Blurb's photo book sizes.
pub struct Size {
    /// the page trim, width by height
    pub trim: (f32, f32),
    /// the ImageWrap board: each panel, width by height (None: not made in this size)
    pub image_wrap: Option<(f32, f32)>,
    /// the dust jacket: each panel, width by height, and each flap's width (None: not made)
    pub dust_jacket: Option<(f32, f32, f32)>,
    pub softcover: bool,
    /// whether the layflat papers are offered in this size
    pub layflat: bool,
}

/// The calculator at 20 pages on standard paper. The uploader also takes a 5x5 in Mini Square,
/// but its preflight wants a spine the calculator does not give (0.458 in at 30 softcover
/// pages, where the calculator says 0.125), so that size is left out. The
/// ImageWrap panels and a jacket's width do not change with the page count (checked at 100,
/// 200, 300 and 440 pages); a jacket's flaps give its spine room (`flap`).
pub const SIZES: &[Size] = &[
    // small_square
    Size { trim: (6.75, 6.625), image_wrap: Some((6.986, 7.013)), dust_jacket: Some((7.167, 6.875, 3.347)), softcover: true, layflat: true },
    // standard_portrait_true8x10
    Size { trim: (8.0, 10.0), image_wrap: Some((8.2495, 10.374)), dust_jacket: Some((8.375, 10.25, 4.139)), softcover: true, layflat: true },
    // standard_landscape
    Size { trim: (9.5, 8.0), image_wrap: Some((9.7635, 8.388)), dust_jacket: Some((9.945, 8.25, 4.194)), softcover: true, layflat: true },
    // large_format_landscape
    Size { trim: (12.5, 10.625), image_wrap: Some((12.7495, 11.013)), dust_jacket: Some((12.931, 10.875, 4.208)), softcover: false, layflat: true },
    // large_square
    Size { trim: (11.75, 11.75), image_wrap: Some((11.9165, 12.138)), dust_jacket: Some((12.209, 12.0, 3.944)), softcover: false, layflat: true },
];

/// Bleed beyond the trim: the pages' top, bottom and outside edge, and the softcover and dust
/// jacket all round; an ImageWrap board's is wider.
pub const BLEED: f32 = 0.125;
pub const WRAP_BLEED: f32 = 0.306;
/// "Keep text at least 1/4 in inside the dashed trim line"
pub const SAFE: f32 = 0.25;

/// The papers, by the calculator's names. "premium-matte" is Blurb's Premium paper, lustre or
/// matte: one spine for both.
pub const PAPERS: &[&str] = &["standard", "premium-matte", "pro-uncoated-paper", "pro-medium-gloss-paper", "pro_uncoated_layflat", "pro_photo_layflat"];

pub fn is_layflat_paper(paper: &str) -> bool {
    paper.ends_with("_layflat")
}

/// The size whose trim is `w` by `h` mm.
pub fn size_of(w_mm: f32, h_mm: f32) -> Option<&'static Size> {
    SIZES.iter().find(|s| (s.trim.0 * 25.4 - w_mm).abs() < 0.6 && (s.trim.1 * 25.4 - h_mm).abs() < 0.6)
}

/// The cover a book of `binding` gets: the dust jacket when asked for, else what the binding
/// is. A zine is not a Blurb book.
pub fn cover_for(binding: Binding, jacket: bool) -> Option<Cover> {
    match binding {
        Binding::Softcover if !jacket => Some(Cover::Softcover),
        Binding::Hardcover | Binding::Layflat if jacket => Some(Cover::DustJacket),
        Binding::Hardcover | Binding::Layflat => Some(Cover::ImageWrap),
        _ => None,
    }
}

/// The paper `book` asks for, or its binding's usual one in `size`.
pub fn paper_of(book: &Book, size: &Size) -> String {
    if !book.paper.is_empty() {
        return book.paper.clone();
    }
    match book.binding {
        Binding::Layflat if size.layflat => "pro_photo_layflat".into(),
        _ => "standard".into(),
    }
}

/// The papers offered for `cover` in `size`, given the binding (layflat papers only bind flat).
pub fn papers_for(size: &Size, cover: Cover, binding: Binding) -> Vec<&'static str> {
    PAPERS
        .iter()
        .copied()
        .filter(|p| if binding == Binding::Layflat { is_layflat_paper(p) && size.layflat && cover != Cover::Softcover } else { !is_layflat_paper(p) })
        .collect()
}

/// A dust jacket's flap in inches for a spine of `spine` inches: a jacket is as wide for every
/// page count, so each flap gives up half of what the spine gains over its fewest pages
/// (`flap20` is the flap there). The calculator measures both in whole points, rounding a
/// half point up; the inches it shows are those points to three places.
pub fn flap(flap20: f32, spine: f32) -> f32 {
    let thinnest = SPINES.iter().find(|t| t.0 == Cover::ImageWrap).and_then(|t| t.2.first()).map_or(spine, |r| r.2);
    let pt = |inches: f32| (inches * 72.0).round();
    (pt(flap20) - (pt(spine) - pt(thinnest)) / 2.0).ceil() / 72.0
}

/// The spine in inches for `pages` pages of `paper` under `cover`, and the page range the paper
/// takes there; None when Blurb does not print that many pages on it.
pub fn spine(cover: Cover, paper: &str, pages: u32) -> Option<f32> {
    let table = spine_table(cover, paper)?;
    table.iter().find(|(a, b, _)| (*a..=*b).contains(&pages)).map(|r| r.2)
}

/// The fewest and most pages `paper` takes under `cover`.
pub fn page_range(cover: Cover, paper: &str) -> Option<(u32, u32)> {
    let table = spine_table(cover, paper)?;
    Some((table.first()?.0, table.last()?.1))
}

fn spine_table(cover: Cover, paper: &str) -> Option<&'static [Band]> {
    // the dust jacket's spine is the ImageWrap's (the calculator agrees at 20 to 440 pages)
    let cover = if cover == Cover::DustJacket { Cover::ImageWrap } else { cover };
    SPINES.iter().find(|(c, p, _)| *c == cover && *p == paper).map(|r| r.2)
}

/// First page, last page and the spine in inches for the page counts between.
type Band = (u32, u32, f32);

// BEGIN Blurb's book size calculator at every page count, 2026-12-28: (cover, paper, bands)
const SPINES: &[(Cover, &str, &[Band])] = &[
    (Cover::Softcover, "standard", &[(20, 28, 0.056), (30, 56, 0.125), (58, 84, 0.181), (86, 112, 0.25), (114, 140, 0.306), (142, 168, 0.375), (170, 196, 0.431), (198, 224, 0.5), (226, 252, 0.556), (254, 280, 0.625), (282, 308, 0.681), (310, 336, 0.75), (338, 364, 0.806), (366, 392, 0.875), (394, 420, 0.931), (422, 440, 1.0)]),
    (Cover::Softcover, "premium-matte", &[(20, 20, 0.056), (22, 40, 0.125), (42, 62, 0.181), (64, 82, 0.25), (84, 104, 0.306), (106, 124, 0.375), (126, 146, 0.431), (148, 166, 0.5), (168, 188, 0.556), (190, 208, 0.625), (210, 230, 0.681), (232, 240, 0.75)]),
    (Cover::ImageWrap, "standard", &[(20, 72, 0.458), (74, 146, 0.569), (148, 220, 0.75), (222, 294, 0.917), (296, 368, 1.097), (370, 440, 1.236)]),
    (Cover::ImageWrap, "premium-matte", &[(20, 50, 0.458), (52, 100, 0.569), (102, 160, 0.75), (162, 200, 0.917), (202, 240, 1.097)]),
    (Cover::ImageWrap, "pro-uncoated-paper", &[(20, 40, 0.458), (42, 80, 0.569), (82, 120, 0.75), (122, 160, 0.917), (162, 200, 1.097), (202, 240, 1.236)]),
    (Cover::ImageWrap, "pro-medium-gloss-paper", &[(20, 40, 0.458), (42, 80, 0.569), (82, 120, 0.75), (122, 160, 0.917), (162, 200, 1.097), (202, 240, 1.236)]),
    (Cover::Softcover, "pro-uncoated-paper", &[(20, 32, 0.125), (34, 50, 0.181), (52, 66, 0.25), (68, 84, 0.306), (86, 100, 0.375), (102, 118, 0.431), (120, 134, 0.5), (136, 150, 0.556), (152, 168, 0.625), (170, 184, 0.681), (186, 202, 0.75), (204, 218, 0.806), (220, 236, 0.875), (238, 240, 0.931)]),
    (Cover::Softcover, "pro-medium-gloss-paper", &[(20, 32, 0.125), (34, 50, 0.181), (52, 66, 0.25), (68, 84, 0.306), (86, 100, 0.375), (102, 118, 0.431), (120, 134, 0.5), (136, 150, 0.556), (152, 168, 0.625), (170, 184, 0.681), (186, 202, 0.75), (204, 218, 0.806), (220, 236, 0.875), (238, 240, 0.931)]),
    (Cover::ImageWrap, "pro_uncoated_layflat", &[(20, 34, 0.556), (36, 50, 0.75), (52, 62, 0.986), (64, 68, 1.125), (70, 82, 1.306), (84, 94, 1.528), (96, 110, 1.903)]),
    (Cover::ImageWrap, "pro_photo_layflat", &[(20, 34, 0.556), (36, 42, 0.736), (44, 52, 0.875), (54, 62, 1.125), (64, 80, 1.444), (82, 92, 1.528), (94, 98, 1.694), (100, 110, 2.0)]),
];
// END generated
