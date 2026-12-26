// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! One small decoded picture of a photo for the background analyses, made without darktable's
//! pipeline: the JPEG itself, or the preview a RAW file carries inside it. A photo is decoded
//! once here and the result is shared (a few recent pictures are kept), so the face scan and
//! the eye check read the same pixels instead of each asking the engine for a render.
//!
//! Smart search (CLIP) still uses the engine's render of the edited photo: its stored
//! embeddings were made from that and an unedited preview is not the same picture.
use image::RgbImage;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex};

/// The long edge of the picture handed to analyses.
pub const EDGE: u32 = 1024;
/// A preview shorter than this on its long edge is too small to tag from; the engine renders instead.
pub const MIN_EDGE: u32 = 640;
/// How much of a RAW file is searched for its preview (every preview sits in the first part).
const HEAD: u64 = 24 << 20;
/// A plain JPEG larger than this is left to the engine.
const MAX_JPEG: u64 = 96 << 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The photo is a JPEG and was decoded itself.
    Jpeg,
    /// A RAW file's embedded preview JPEG.
    Preview,
}

pub struct Picture {
    pub rgb: RgbImage,
    pub source: Source,
}

fn rd16(b: &[u8], at: usize) -> Option<usize> {
    Some(((*b.get(at)? as usize) << 8) | *b.get(at + 1)? as usize)
}

/// Where the JPEG starting at `start` ends and its pixel size, by walking its marker segments
/// and then its entropy-coded data; None when it is cut short or not a JPEG.
fn jpeg_span(b: &[u8], start: usize) -> Option<(usize, u32, u32)> {
    if b.get(start..start + 3)? != [0xFF, 0xD8, 0xFF] {
        return None;
    }
    let mut at = start + 2;
    let mut size: Option<(u32, u32)> = None;
    loop {
        if *b.get(at)? != 0xFF {
            return None;
        }
        let m = *b.get(at + 1)?;
        match m {
            0xFF => {
                at += 1;
                continue;
            }
            0x01 | 0xD0..=0xD8 => {
                at += 2;
                continue;
            }
            0xD9 => return Some((at + 2, size?.0, size?.1)),
            _ => {}
        }
        let len = rd16(b, at + 2)?;
        if len < 2 {
            return None;
        }
        if matches!(m, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) {
            size = Some((rd16(b, at + 7)? as u32, rd16(b, at + 5)? as u32));
        }
        if m == 0xDA {
            // entropy-coded data: runs to the next marker that is not a stuffed zero or a restart
            let mut i = at + 2 + len;
            loop {
                let p = b.get(i..)?.iter().position(|&x| x == 0xFF)? + i;
                match *b.get(p + 1)? {
                    0x00 | 0xD0..=0xD7 => i = p + 2,
                    0xD9 => return Some((p + 2, size?.0, size?.1)),
                    _ => {
                        at = p;
                        break;
                    }
                }
            }
            continue;
        }
        at += 2 + len;
    }
}

/// The biggest complete JPEG inside `b` (a RAW file's head), as a byte range. Thumbnails and the
/// full-size preview both qualify; the one with the most pixels wins.
pub fn largest_embedded_jpeg(b: &[u8]) -> Option<(usize, usize)> {
    let mut best: Option<(u64, usize, usize)> = None;
    let mut i = 0;
    while i + 3 <= b.len() {
        match b[i..].windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) {
            None => break,
            Some(p) => i += p,
        }
        if let Some((end, w, h)) = jpeg_span(b, i) {
            let px = u64::from(w) * u64::from(h);
            if best.is_none_or(|(n, _, _)| px > n) {
                best = Some((px, i, end));
            }
            // a nested thumbnail lies inside this one's bytes only for malformed files: step past it
            i = end;
        } else {
            i += 3;
        }
    }
    best.map(|(_, s, e)| (s, e))
}

/// The EXIF orientation (1 to 8) of a JPEG, 1 when it has none.
pub fn orientation(jpeg: &[u8]) -> u8 {
    let find = || -> Option<u8> {
        let mut at = 2;
        while at + 4 <= jpeg.len() && jpeg[at] == 0xFF {
            let m = jpeg[at + 1];
            if m == 0xDA || m == 0xD9 {
                return None;
            }
            let len = rd16(jpeg, at + 2)?;
            if m == 0xE1 && jpeg.get(at + 4..at + 10) == Some(b"Exif\0\0") {
                let t = at + 10;
                let le = match jpeg.get(t..t + 2)? {
                    b"II" => true,
                    b"MM" => false,
                    _ => return None,
                };
                let r16 = |o: usize| -> Option<u16> {
                    let s = jpeg.get(t + o..t + o + 2)?;
                    Some(if le { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) })
                };
                let r32 = |o: usize| -> Option<usize> {
                    let s = jpeg.get(t + o..t + o + 4)?;
                    Some(if le { u32::from_le_bytes([s[0], s[1], s[2], s[3]]) } else { u32::from_be_bytes([s[0], s[1], s[2], s[3]]) } as usize)
                };
                let ifd = r32(4)?;
                for n in 0..usize::from(r16(ifd)?).min(64) {
                    let e = ifd + 2 + n * 12;
                    if r16(e)? == 0x0112 {
                        return u8::try_from(r16(e + 8)?).ok().filter(|o| (1..=8).contains(o));
                    }
                }
                return None;
            }
            at += 2 + len;
        }
        None
    };
    find().unwrap_or(1)
}

/// The orientation a RAW file's own container asks for and the photo's pixel size as it records it: what its embedded
/// preview, which carries neither, has to be turned by (see `combined_orientation`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Container {
    pub orientation: u8,
    pub main: Option<(u32, u32)>,
}

/// Reads the container's orientation and size from the head of a RAW file (TIFF IFD0 and Exif).
fn container_of(head: &[u8], file_size: u64, ext: &str) -> Container {
    use crate::catalog_meta::{extract, Extract};
    let meta = match extract(head, file_size, ext) {
        Extract::Done(m) => *m,
        Extract::NeedMore { partial, .. } => *partial,
        _ => return Container { orientation: 1, main: None },
    };
    Container { orientation: meta.orientation.filter(|o| (1..=8).contains(o)).unwrap_or(1), main: meta.width.zip(meta.height) }
}

/// How an embedded preview of size `w` x `h` is turned to the displayed orientation. A preview that has its own Exif
/// orientation is turned by that and by nothing else (the file says how to turn itself). One without it is turned by the
/// container's, unless it is already upright (a quarter turn is asked for but the preview has the shape of the turned
/// photo), so a preview is never turned twice.
pub fn combined_orientation(jpeg: u8, container: Container, w: u32, h: u32) -> u8 {
    if jpeg != 1 {
        return jpeg;
    }
    effective_orientation(container.orientation, container.main, w, h)
}

/// An embedded copy is already upright when the photo says it is rotated a quarter turn but the copy has the shape of the
/// rotated photo (`main`, the photo's size as its container records it). Some cameras and phones store their previews that way.
fn effective_orientation(orientation: u8, main: Option<(u32, u32)>, w: u32, h: u32) -> u8 {
    let o = orientation.clamp(1, 8);
    if o < 5 || w == h {
        return o;
    }
    let Some((mw, mh)) = main else { return o };
    if mw == mh {
        return o;
    }
    // the shape the copy should have after the orientation: the photo's, turned
    let upright_wide = mh > mw;
    if (w > h) == upright_wide { 1 } else { o }
}

/// Applies an EXIF orientation (1 to 8) to an image that is stored as the sensor wrote it.
fn orient(img: image::DynamicImage, o: u8) -> image::DynamicImage {
    match o {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Where a normalised point (0..1 in both axes) of the picture as the sensor wrote it lands once the picture is turned by
/// EXIF orientation `o`; the inverse of nothing, the same mapping `orient` makes of pixels.
pub fn orient_point(o: u8, p: (f32, f32)) -> (f32, f32) {
    let (u, v) = p;
    match o {
        2 => (1.0 - u, v),
        3 => (1.0 - u, 1.0 - v),
        4 => (u, 1.0 - v),
        5 => (v, u),
        6 => (1.0 - v, u),
        7 => (1.0 - v, 1.0 - u),
        8 => (v, 1.0 - u),
        _ => (u, v),
    }
}

/// Whether orientation `o` swaps the picture's width and height.
pub fn swaps_axes(o: u8) -> bool {
    (5..=8).contains(&o)
}

/// The extra turn an old scan of a RAW file's preview lacks: the preview was analysed as the sensor wrote it (only its own
/// Exif orientation applied), the displayed picture is turned by `combined_orientation`. Returns 1 when nothing differs
/// (the preview carries its own orientation, or is already upright), None when the file cannot be read.
pub fn missing_turn(path: &Path) -> Option<u8> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !is_raw_name(path) {
        return None;
    }
    let size = std::fs::metadata(path).ok()?.len();
    let mut head = Vec::new();
    let mut file = std::fs::File::open(path).ok()?;
    file.by_ref().take(HEAD).read_to_end(&mut head).ok()?;
    let (s, e) = largest_embedded_jpeg(&head)?;
    let (_, w, h) = jpeg_span(&head, s)?;
    let jpeg = &head[s..e];
    let own = orientation(jpeg);
    if own != 1 {
        return Some(1);
    }
    Some(combined_orientation(1, container_of(&head, size, &ext), w, h))
}

fn decode(jpeg: &[u8], edge: u32, container: Option<Container>) -> Result<RgbImage, String> {
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(jpeg), image::ImageFormat::Jpeg);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(1 << 30);
    reader.limits(limits);
    let img = reader.decode().map_err(|e| e.to_string())?;
    // the turn is decided on the preview's own shape, before it is shrunk
    let turn = match container {
        Some(c) => combined_orientation(orientation(jpeg), c, img.width(), img.height()),
        None => orientation(jpeg),
    };
    let img = if img.width().max(img.height()) > edge { img.thumbnail(edge, edge) } else { img };
    Ok(orient(img, turn).to_rgb8())
}

fn is_jpeg_name(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg"))
}
fn is_raw_name(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        matches!(e.to_ascii_lowercase().as_str(),
            "arw" | "sr2" | "srf" | "nef" | "nrw" | "cr2" | "cr3" | "crw" | "raf" | "orf" | "rw2" | "pef" | "dng" | "srw" | "3fr" | "iiq" | "erf" | "mef" | "mrw" | "kdc" | "dcr" | "x3f" | "rwl")
    })
}

/// The photo's own small picture, or None when the engine should render it: a file type this
/// does not read, no usable preview, a preview shorter than `MIN_EDGE`, or a failed decode.
pub fn picture(path: &Path) -> Option<Picture> {
    picture_at(path, EDGE)
}

/// `picture` with another long edge (a face crop wants more pixels than an analysis).
pub fn picture_at(path: &Path, edge: u32) -> Option<Picture> {
    let size = std::fs::metadata(path).ok()?.len();
    let mut file = std::fs::File::open(path).ok()?;
    if is_jpeg_name(path) {
        if size > MAX_JPEG {
            return None;
        }
        let mut bytes = Vec::with_capacity(size as usize);
        file.read_to_end(&mut bytes).ok()?;
        let rgb = decode(&bytes, edge, None).ok()?;
        return Some(Picture { rgb, source: Source::Jpeg });
    }
    if !is_raw_name(path) {
        return None;
    }
    let mut head = Vec::new();
    file.seek(SeekFrom::Start(0)).ok()?;
    file.take(HEAD).read_to_end(&mut head).ok()?;
    let (s, e) = largest_embedded_jpeg(&head)?;
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let rgb = decode(&head[s..e], edge, Some(container_of(&head, size, &ext))).ok()?;
    // the preview's own size, before the shrink to EDGE: a shrunk one is at least MIN_EDGE
    if rgb.width().max(rgb.height()) < MIN_EDGE {
        return None;
    }
    Some(Picture { rgb, source: Source::Preview })
}

/// A few recent pictures, shared between analyses: the second analysis of a photo reads this
/// instead of decoding it again. Keyed by path and file fingerprint, so a changed file misses.
type Recent = (String, String, Arc<RgbImage>, Source);
pub struct Shared {
    items: Mutex<Vec<Recent>>,
}
const KEEP: usize = 4;
impl Shared {
    pub fn new() -> Self {
        Self { items: Mutex::new(Vec::new()) }
    }
    /// The picture of `path` for this file fingerprint, decoding it only the first time.
    pub fn get(&self, path: &str, fingerprint: &str) -> Option<(Arc<RgbImage>, Source)> {
        {
            let items = self.items.lock().ok()?;
            if let Some((_, _, img, src)) = items.iter().find(|(p, f, _, _)| p == path && f == fingerprint) {
                return Some((img.clone(), *src));
            }
        }
        let pic = picture(Path::new(path))?;
        let img = Arc::new(pic.rgb);
        let mut items = self.items.lock().ok()?;
        items.retain(|(p, _, _, _)| p != path);
        items.insert(0, (path.to_string(), fingerprint.to_string(), img.clone(), pic.source));
        items.truncate(KEEP);
        Some((img, pic.source))
    }
    /// Puts a picture the engine rendered in the shared set, so the next analysis of this photo reuses it.
    pub fn put(&self, path: &str, fingerprint: &str, img: Arc<RgbImage>) {
        if let Ok(mut items) = self.items.lock() {
            items.retain(|(p, _, _, _)| p != path);
            items.insert(0, (path.to_string(), fingerprint.to_string(), img, Source::Jpeg));
            items.truncate(KEEP);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn jpeg(w: u32, h: u32, shade: u8) -> Vec<u8> {
        let img = RgbImage::from_fn(w, h, |x, y| image::Rgb([(x * 255 / w) as u8, (y * 255 / h) as u8, shade]));
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85).encode(img.as_raw(), w, h, image::ExtendedColorType::Rgb8).unwrap();
        out
    }
    /// A RAW-shaped file: a TIFF header, junk without JPEG markers, a small thumbnail, more junk,
    /// the full-size preview, then sensor data.
    pub(crate) fn raw_like(preview: &[u8], thumb: &[u8]) -> Vec<u8> {
        let mut f = b"II*\0\x08\0\0\0".to_vec();
        f.extend(std::iter::repeat_n(0x11u8, 5000));
        f.extend_from_slice(thumb);
        f.extend(std::iter::repeat_n(0x22u8, 3000));
        f.extend_from_slice(preview);
        f.extend(std::iter::repeat_n(0x33u8, 20000));
        f
    }

    #[test]
    fn the_biggest_complete_jpeg_in_a_raw_like_file_is_found_exactly() {
        let thumb = jpeg(160, 120, 10);
        let preview = jpeg(1600, 1067, 200);
        let file = raw_like(&preview, &thumb);
        let (s, e) = largest_embedded_jpeg(&file).unwrap();
        assert_eq!(&file[s..e], &preview[..], "the full preview, byte for byte");
        let only_thumb = raw_like(&[], &thumb);
        let (s, e) = largest_embedded_jpeg(&only_thumb).unwrap();
        assert_eq!(&only_thumb[s..e], &thumb[..]);
        assert!(largest_embedded_jpeg(&[0x11; 4000]).is_none());
        // cut short in the middle of its data: not a complete jpeg
        assert!(largest_embedded_jpeg(&preview[..preview.len() / 2]).is_none());
    }

    #[test]
    fn a_raw_like_file_gives_its_preview_and_a_small_one_is_left_to_the_engine() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("a.arw");
        std::fs::write(&big, raw_like(&jpeg(1600, 1067, 120), &jpeg(160, 120, 10))).unwrap();
        let p = picture(&big).unwrap();
        assert_eq!(p.source, Source::Preview);
        assert_eq!(p.rgb.width().max(p.rgb.height()), EDGE);
        let small = dir.path().join("b.nef");
        std::fs::write(&small, raw_like(&jpeg(400, 300, 120), &jpeg(160, 120, 10))).unwrap();
        assert!(picture(&small).is_none(), "a 400 px preview is too small to tag from");
        let none = dir.path().join("c.cr2");
        std::fs::write(&none, vec![0x44u8; 9000]).unwrap();
        assert!(picture(&none).is_none());
        let other = dir.path().join("d.png");
        std::fs::write(&other, b"x").unwrap();
        assert!(picture(&other).is_none());
    }

    #[test]
    fn a_jpeg_is_decoded_to_the_analysis_size() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.JPG");
        std::fs::write(&p, jpeg(3000, 2000, 90)).unwrap();
        let pic = picture(&p).unwrap();
        assert_eq!(pic.source, Source::Jpeg);
        assert_eq!((pic.rgb.width(), pic.rgb.height()), (1024, 683));
    }

    #[test]
    fn orientation_is_read_from_exif_and_applied() {
        // an APP1 Exif segment with one IFD0 entry: orientation 6
        let mut exif = b"Exif\0\0II*\0\x08\0\0\0\x01\0".to_vec();
        exif.extend_from_slice(&[0x12, 0x01, 0x03, 0x00, 0x01, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
        let base = jpeg(200, 100, 50);
        let mut with = vec![0xFF, 0xD8, 0xFF, 0xE1];
        with.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        with.extend_from_slice(&exif);
        with.extend_from_slice(&base[2..]);
        assert_eq!(orientation(&with), 6);
        assert_eq!(orientation(&base), 1);
        let img = decode(&with, EDGE, None).unwrap();
        assert_eq!((img.width(), img.height()), (100, 200), "turned upright");
    }

    fn marked_preview(w: u32, h: u32) -> Vec<u8> {
        // a picture whose top-left corner is red, the rest grey, to see which way it was turned
        let mut img = RgbImage::from_pixel(w, h, image::Rgb([90, 90, 90]));
        for y in 0..h / 4 {
            for x in 0..w / 4 {
                img.put_pixel(x, y, image::Rgb([255, 0, 0]));
            }
        }
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95).encode(img.as_raw(), w, h, image::ExtendedColorType::Rgb8).unwrap();
        out
    }
    fn red_corner(img: &RgbImage) -> &'static str {
        let (w, h) = (img.width(), img.height());
        let red = |x: u32, y: u32| img.get_pixel(x, y)[0] > 200 && img.get_pixel(x, y)[1] < 60;
        match (red(2, 2), red(w - 3, 2), red(2, h - 3), red(w - 3, h - 3)) {
            (true, false, false, false) => "top-left",
            (false, true, false, false) => "top-right",
            (false, false, true, false) => "bottom-left",
            (false, false, false, true) => "bottom-right",
            _ => "unclear",
        }
    }

    #[test]
    fn the_combined_turn_never_turns_a_preview_twice() {
        use crate::analysis_image::Container as C;
        let main_landscape = Some((6000, 4000));
        for own in 1..=8u8 {
            for co in 1..=8u8 {
                for (w, h) in [(1616u32, 1080u32), (1080, 1616), (1080, 1080)] {
                    let got = combined_orientation(own, C { orientation: co, main: main_landscape }, w, h);
                    if own != 1 {
                        assert_eq!(got, own, "a preview with its own orientation is turned by that only");
                    } else if co < 5 || w == h {
                        assert_eq!(got, co);
                    } else if w > h {
                        // landscape preview of a landscape photo: the container's quarter turn is asked of it
                        assert_eq!(got, co, "co {co} {w}x{h}");
                    } else {
                        // a portrait preview of a landscape photo with a quarter turn asked: already upright
                        assert_eq!(got, 1, "co {co} {w}x{h}");
                    }
                }
            }
        }
        // no size known: the container's orientation is trusted
        assert_eq!(combined_orientation(1, C { orientation: 6, main: None }, 1616, 1080), 6);
    }

    #[test]
    fn orient_point_is_the_same_mapping_as_turning_the_pixels() {
        // turn a marked picture with the extractor's own function and follow a corner with orient_point
        let img = RgbImage::from_fn(60, 40, |x, y| if x < 10 && y < 10 { image::Rgb([255, 0, 0]) } else { image::Rgb([90, 90, 90]) });
        for o in 1..=8u8 {
            let turned = orient(image::DynamicImage::from(img.clone()), o).to_rgb8();
            assert_eq!(swaps_axes(o), turned.width() == 40, "orientation {o}");
            let p = orient_point(o, (5.0 / 60.0, 5.0 / 40.0));
            let (x, y) = ((p.0 * turned.width() as f32) as u32, (p.1 * turned.height() as f32) as u32);
            let px = turned.get_pixel(x.min(turned.width() - 1), y.min(turned.height() - 1));
            assert!(px[0] > 200 && px[1] < 60, "orientation {o}: the corner patch is at ({x}, {y})");
        }
    }

    #[test]
    fn a_raw_preview_without_its_own_orientation_is_turned_by_the_containers() {
        use crate::catalog_meta_fixtures::{arw_like, Spec};
        let dir = tempfile::tempdir().unwrap();
        for (orientation, shape, corner) in [(1u16, (1024u32, 683u32), "top-left"), (3, (1024, 683), "bottom-right"), (6, (683, 1024), "top-right"), (8, (683, 1024), "bottom-left")] {
            let spec = Spec { orientation, w: 6000, h: 4000, gps: false, ..Spec::default() };
            let mut file = arw_like(true, &spec, 0, 0, 4096);
            file.extend(marked_preview(1600, 1067));
            let p = dir.path().join(format!("o{orientation}.arw"));
            std::fs::write(&p, &file).unwrap();
            let pic = picture(&p).unwrap();
            assert_eq!((pic.rgb.width(), pic.rgb.height()), shape, "orientation {orientation}");
            assert_eq!(red_corner(&pic.rgb), corner, "orientation {orientation}");
        }
    }

    #[test]
    fn missing_turn_says_what_an_old_scan_of_a_raw_preview_lacked() {
        use crate::catalog_meta_fixtures::{arw_like, Spec};
        let dir = tempfile::tempdir().unwrap();
        let make = |name: &str, orientation: u16, preview: Vec<u8>| {
            let mut file = arw_like(true, &Spec { orientation, w: 6000, h: 4000, gps: false, ..Spec::default() }, 0, 0, 4096);
            file.extend(preview);
            let p = dir.path().join(name);
            std::fs::write(&p, &file).unwrap();
            p
        };
        assert_eq!(missing_turn(&make("a6.arw", 6, marked_preview(1600, 1067))), Some(6));
        assert_eq!(missing_turn(&make("a3.arw", 3, marked_preview(1600, 1067))), Some(3));
        assert_eq!(missing_turn(&make("a1.arw", 1, marked_preview(1600, 1067))), Some(1), "an upright photo needs nothing");
        // a preview a camera already turned (portrait shape, quarter turn asked): nothing to add
        assert_eq!(missing_turn(&make("up.arw", 6, marked_preview(1067, 1600))), Some(1));
        // a preview with its own orientation is turned by that, as it always was
        let mut exif = b"Exif\0\0II*\0\x08\0\0\0\x01\0".to_vec();
        exif.extend_from_slice(&[0x12, 0x01, 0x03, 0x00, 0x01, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
        let base = marked_preview(1600, 1067);
        let mut own = vec![0xFF, 0xD8, 0xFF, 0xE1];
        own.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        own.extend_from_slice(&exif);
        own.extend_from_slice(&base[2..]);
        assert_eq!(missing_turn(&make("own.arw", 6, own)), Some(1));
        // not a RAW file, or no file
        let j = dir.path().join("a.jpg");
        std::fs::write(&j, marked_preview(100, 100)).unwrap();
        assert_eq!(missing_turn(&j), None);
        assert_eq!(missing_turn(&dir.path().join("none.arw")), None);
    }

    #[test]
    fn the_shared_set_decodes_a_photo_once_and_a_changed_file_misses() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.jpg");
        std::fs::write(&p, jpeg(800, 600, 90)).unwrap();
        let shared = Shared::new();
        let path = p.to_str().unwrap();
        let (a, _) = shared.get(path, "f1").unwrap();
        std::fs::remove_file(&p).unwrap();
        let (b, _) = shared.get(path, "f1").unwrap();
        assert!(Arc::ptr_eq(&a, &b), "the second reader gets the same pixels, with no file to read");
        assert!(shared.get(path, "f2").is_none(), "another fingerprint is another file");
    }

    #[test]
    fn orientation_and_jpeg_span_handle_truncated_and_corrupt_markers() {
        // Big-endian (MM) EXIF orientation = 8
        let mut exif = b"Exif\0\0MM\0*\0\0\0\x08\0\x01".to_vec();
        exif.extend_from_slice(&[0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x08, 0x00, 0x00, 0, 0, 0, 0]);
        let base = jpeg(64, 48, 50);
        let mut mm = vec![0xFF, 0xD8, 0xFF, 0xE1];
        mm.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        mm.extend_from_slice(&exif);
        mm.extend_from_slice(&base[2..]);
        assert_eq!(orientation(&mm), 8);

        // Out-of-range orientation (9) falls back to 1
        let mut bad_o = mm.clone();
        bad_o[4 + 2 + 16 + 9] = 9;
        assert_eq!(orientation(&bad_o), 1);

        // Truncated EXIF / corrupt marker lengths never panic and fall back cleanly
        assert_eq!(orientation(&[]), 1);
        assert_eq!(orientation(&[0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x00]), 1);
        assert_eq!(orientation(&[0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF, b'E', b'x', b'i', b'f', 0, 0, b'I', b'I']), 1);
        assert!(largest_embedded_jpeg(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x01]).is_none());
        assert!(largest_embedded_jpeg(&[0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x0B, 8, 0, 10, 0, 10, 3, 1, 1, 0, 0xFF, 0xDA, 0x00, 0x02, 0x11, 0x22]).is_none());
        assert!(decode(&[0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x02], EDGE, None).is_err());
    }

    /// Timing of the file path on RAW-like files with a small and a full-size embedded preview
    /// (cargo test preview_timing -- --ignored --nocapture); the engine's render of a real RAW is
    /// not measurable without a real RAW.
    #[test]
    #[ignore = "timing only"]
    fn preview_timing() {
        let dir = tempfile::tempdir().unwrap();
        for (name, w, h) in [("small.arw", 1616u32, 1080u32), ("full.arw", 6000, 4000)] {
            let p = dir.path().join(name);
            std::fs::write(&p, raw_like(&jpeg(w, h, 120), &jpeg(160, 120, 10))).unwrap();
            let t = std::time::Instant::now();
            let pic = picture(&p).unwrap();
            println!("{name}: {} KB file, preview {w}x{h} -> {}x{} in {:.0} ms", std::fs::metadata(&p).unwrap().len() / 1024, pic.rgb.width(), pic.rgb.height(), t.elapsed().as_secs_f64() * 1000.0);
        }
    }
}
