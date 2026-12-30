// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! Print files made of one picture per page: each page is a JPEG drawn by
//! books_render.rs with its words already set, so a PDF needs no fonts and
//! no transparency, and plain PDF and PDF/X-4 differ only in the
//! header, the boxes, the metadata and the output intent. The pictures are
//! sRGB and say so with an embedded sRGB profile, made here so that no
//! profile file with its own licence ships with Immage.

use std::fmt::Write as _;
use std::io::Write as _;

/// One page: its size with the bleed, where the trim lies inside it, and its picture.
pub struct PdfPage {
    /// the whole page with its bleed, in points
    pub media_pt: (f32, f32),
    /// the trimmed page inside it: left, bottom, right, top in points from the bottom left, as PDF counts
    pub trim_pt: [f32; 4],
    /// a baseline sRGB JPEG covering the whole media box
    pub jpeg: Vec<u8>,
    pub px: (u32, u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flavor {
    /// PDF 1.4, nothing more claimed
    Plain,
    /// PDF/X-4 (PDF 1.6)
    X4,
    /// PDF/X-3:2002 (PDF 1.3): what Blurb.com's PDF to Book page asks for
    X3,
}

/// The printing condition a PDF/X file is made for, named as the ICC registry
/// names it, so the file need not carry the printer's own profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OutputIntent {
    pub identifier: &'static str,
    pub condition: &'static str,
    pub info: &'static str,
}

pub struct Meta {
    pub title: String,
    pub flavor: Flavor,
    pub intent: Option<OutputIntent>,
    /// when the file was made, UTC
    pub made: chrono::DateTime<chrono::Utc>,
    /// the file's identity; the same book and target give the same one
    pub id: [u8; 16],
}

pub const PT_PER_MM: f32 = 72.0 / 25.4;

/// The PDF for `pages`, in memory. A PDF/X flavour needs an output intent.
pub fn write(pages: &[PdfPage], meta: &Meta) -> Result<Vec<u8>, String> {
    let mut w = Writer::start(Vec::new(), meta, pages.len())?;
    for p in pages {
        w.page(p)?;
    }
    w.finish()
}

/// A PDF written as its pages are drawn, so a long book is never held in memory at once:
/// `start` with the number of pages, `page` each in order, then `finish`.
pub struct Writer<W: std::io::Write> {
    out: W,
    at: usize,
    offsets: Vec<usize>,
    pages: usize,
    meta_id: [u8; 16],
}

// 1 catalog, 2 pages, 3 info, 4 sRGB profile, 5 metadata, then three objects a page
const FIRST_PAGE: usize = 6;

impl<W: std::io::Write> Writer<W> {
    pub fn start(out: W, meta: &Meta, pages: usize) -> Result<Self, String> {
        if meta.flavor != Flavor::Plain && meta.intent.is_none() {
            return Err("a PDF/X file names the printing condition it is made for".into());
        }
        if pages == 0 {
            return Err("no pages".into());
        }
        let mut w = Writer { out, at: 0, offsets: Vec::new(), pages: 0, meta_id: meta.id };
        let version = match meta.flavor { Flavor::Plain => "1.4", Flavor::X4 => "1.6", Flavor::X3 => "1.3" };
        // the second line's bytes over 127 mark the file as binary for tools that guess
        w.put(format!("%PDF-{version}\n%").as_bytes())?;
        w.put(&[0xe2, 0xe3, 0xcf, 0xd3, b'\n'])?;
        let intent = match (meta.flavor, meta.intent) {
            (Flavor::Plain, _) | (_, None) => String::new(),
            (_, Some(i)) => format!(
                " /OutputIntents [<< /Type /OutputIntent /S /GTS_PDFX /OutputConditionIdentifier {} /OutputCondition {} /RegistryName (http://www.color.org) /Info {} >>]",
                text(i.identifier), text(i.condition), text(i.info)
            ),
        };
        let metadata = if meta.flavor == Flavor::X4 { " /Metadata 5 0 R" } else { "" };
        w.obj(1, format!("<< /Type /Catalog /Pages 2 0 R{intent}{metadata} >>").as_bytes())?;
        let kids: String = (0..pages).map(|i| format!("{} 0 R ", FIRST_PAGE + 3 * i)).collect();
        w.obj(2, format!("<< /Type /Pages /Kids [{kids}] /Count {pages} >>").as_bytes())?;
        let date = meta.made.format("D:%Y%m%d%H%M%SZ").to_string();
        let pdfx = match meta.flavor {
            Flavor::X4 => " /GTS_PDFXVersion (PDF/X-4)",
            Flavor::X3 => " /GTS_PDFXVersion (PDF/X-3:2002) /GTS_PDFXConformance (PDF/X-3:2002)",
            Flavor::Plain => "",
        };
        w.obj(3, format!(
            "<< /Title {} /Creator (Immage) /Producer (Immage) /CreationDate ({date}) /ModDate ({date}) /Trapped /False{pdfx} >>",
            text(&meta.title)
        ).as_bytes())?;
        w.obj(4, &stream("/N 3 /Alternate /DeviceRGB", &srgb_icc()))?;
        w.obj(5, &stream("/Type /Metadata /Subtype /XML", xmp(meta, &date).as_bytes()))?;
        w.pages = pages;
        Ok(w)
    }

    /// The next page; more pages than `start` was told is an error.
    pub fn page(&mut self, p: &PdfPage) -> Result<(), String> {
        let i = (self.offsets.len() - (FIRST_PAGE - 1)) / 3;
        if i >= self.pages {
            return Err("more pages than the file was started with".into());
        }
        let n = FIRST_PAGE + 3 * i;
        let (w, h) = p.media_pt;
        let [l, b, r, t] = p.trim_pt;
        self.obj(n, format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w:.3} {h:.3}] /BleedBox [0 0 {w:.3} {h:.3}] /TrimBox [{l:.3} {b:.3} {r:.3} {t:.3}] /Resources << /XObject << /Im0 {} 0 R >> >> /Contents {} 0 R >>",
            n + 2, n + 1
        ).as_bytes())?;
        self.obj(n + 1, &stream("", format!("q {w:.3} 0 0 {h:.3} 0 0 cm /Im0 Do Q").as_bytes()))?;
        let dict = format!("/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace [/ICCBased 4 0 R] /BitsPerComponent 8 /Filter /DCTDecode", p.px.0, p.px.1);
        // the picture is written straight from its buffer, not copied into another
        self.offsets.push(self.at);
        self.put(format!("{} 0 obj\n<< {dict} /Length {} >>\nstream\n", n + 2, p.jpeg.len()).as_bytes())?;
        self.put(&p.jpeg)?;
        self.put(b"\nendstream\nendobj\n")
    }

    /// The cross-reference table and trailer, once every page is in; the writer back.
    pub fn finish(mut self) -> Result<W, String> {
        let written = (self.offsets.len() - (FIRST_PAGE - 1)) / 3;
        if written != self.pages {
            return Err(format!("{written} of {} pages were written", self.pages));
        }
        let xref = self.at;
        let mut tail = format!("xref\n0 {}\n0000000000 65535 f \n", self.offsets.len() + 1);
        for o in &self.offsets {
            let _ = writeln!(tail, "{o:010} 00000 n ");
        }
        let id: String = self.meta_id.iter().map(|b| format!("{b:02X}")).collect();
        let _ = write!(tail, "trailer\n<< /Size {} /Root 1 0 R /Info 3 0 R /ID [<{id}> <{id}>] >>\nstartxref\n{xref}\n%%EOF\n", self.offsets.len() + 1);
        self.put(tail.as_bytes())?;
        self.out.flush().map_err(|e| e.to_string())?;
        Ok(self.out)
    }

    fn put(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.out.write_all(bytes).map_err(|e| e.to_string())?;
        self.at += bytes.len();
        Ok(())
    }

    fn obj(&mut self, n: usize, body: &[u8]) -> Result<(), String> {
        debug_assert_eq!(self.offsets.len() + 1, n);
        self.offsets.push(self.at);
        self.put(format!("{n} 0 obj\n").as_bytes())?;
        self.put(body)?;
        self.put(b"\nendobj\n")
    }
}

fn stream(dict: &str, data: &[u8]) -> Vec<u8> {
    let mut v = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
    v.extend_from_slice(data);
    v.extend_from_slice(b"\nendstream");
    v
}

/// A PDF text string: plain ASCII as a literal, anything else as UTF-16BE with its mark.
fn text(s: &str) -> String {
    if s.chars().all(|c| (' '..='~').contains(&c)) {
        let mut o = String::from("(");
        for c in s.chars() {
            if matches!(c, '(' | ')' | '\\') {
                o.push('\\');
            }
            o.push(c);
        }
        o.push(')');
        o
    } else {
        let mut o = String::from("<FEFF");
        for u in s.encode_utf16() {
            let _ = write!(o, "{u:04X}");
        }
        o.push('>');
        o
    }
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The XMP packet PDF/X-4 requires: the version claimed, dates, title and identity.
fn xmp(meta: &Meta, _date: &str) -> String {
    let when = meta.made.format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let id: String = meta.id.iter().map(|b| format!("{b:02x}")).collect();
    let uuid = format!("uuid:{}-{}-{}-{}-{}", &id[0..8], &id[8..12], &id[12..16], &id[16..20], &id[20..32]);
    let pdfx = match meta.flavor { Flavor::X4 => "<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>", _ => "" };
    format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\
<rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmlns:pdf=\"http://ns.adobe.com/pdf/1.3/\" \
xmlns:xmpMM=\"http://ns.adobe.com/xap/1.0/mm/\" xmlns:pdfxid=\"http://www.npes.org/pdfx/ns/id/\">\
<dc:format>application/pdf</dc:format><dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></dc:title>\
<xmp:CreatorTool>Immage</xmp:CreatorTool><xmp:CreateDate>{when}</xmp:CreateDate><xmp:ModifyDate>{when}</xmp:ModifyDate><xmp:MetadataDate>{when}</xmp:MetadataDate>\
<pdf:Producer>Immage</pdf:Producer><pdf:Trapped>False</pdf:Trapped>\
<xmpMM:DocumentID>{uuid}</xmpMM:DocumentID><xmpMM:InstanceID>{uuid}</xmpMM:InstanceID><xmpMM:VersionID>1</xmpMM:VersionID><xmpMM:RenditionClass>default</xmpMM:RenditionClass>\
{pdfx}</rdf:Description></rdf:RDF></x:xmpmeta>\n<?xpacket end=\"w\"?>",
        xml(&meta.title)
    )
}

/// An ICC v2 display profile for sRGB (IEC 61966-2-1): D50-adapted primaries
/// (Bradford) and the sRGB tone curve as a 1024-entry table.
pub fn srgb_icc() -> Vec<u8> {
    fn s15(v: f64) -> [u8; 4] {
        ((v * 65536.0).round() as i32).to_be_bytes()
    }
    fn xyz(x: f64, y: f64, z: f64) -> Vec<u8> {
        let mut v = b"XYZ \0\0\0\0".to_vec();
        for c in [x, y, z] {
            v.extend_from_slice(&s15(c));
        }
        v
    }
    let desc = {
        let s = b"sRGB IEC61966-2.1 (Immage)\0";
        let mut v = b"desc\0\0\0\0".to_vec();
        v.extend_from_slice(&(s.len() as u32).to_be_bytes());
        v.extend_from_slice(s);
        // no Unicode or ScriptCode description: counts of zero, and ScriptCode's fixed 67 bytes
        v.extend_from_slice(&[0u8; 8]);
        v.extend_from_slice(&[0u8; 3]);
        v.extend_from_slice(&[0u8; 67]);
        v
    };
    let cprt = {
        let mut v = b"text\0\0\0\0".to_vec();
        v.extend_from_slice(b"No copyright, use freely\0");
        v
    };
    let curve = {
        let mut v = b"curv\0\0\0\0".to_vec();
        let n = 1024u32;
        v.extend_from_slice(&n.to_be_bytes());
        for i in 0..n {
            let c = f64::from(i) / f64::from(n - 1);
            let lin = if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) };
            v.extend_from_slice(&((lin * 65535.0).round() as u16).to_be_bytes());
        }
        v
    };
    let tags: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"desc", desc),
        (b"cprt", cprt),
        (b"wtpt", xyz(0.9642, 1.0, 0.8249)),
        (b"rXYZ", xyz(0.436_074_7, 0.222_504_5, 0.013_932_2)),
        (b"gXYZ", xyz(0.385_064_9, 0.716_878_6, 0.097_104_5)),
        (b"bXYZ", xyz(0.143_080_4, 0.060_616_9, 0.714_173_3)),
        (b"rTRC", curve.clone()),
        (b"gTRC", curve.clone()),
        (b"bTRC", curve),
    ];
    let table_len = 4 + 12 * tags.len();
    let mut data = Vec::new();
    let mut table = (tags.len() as u32).to_be_bytes().to_vec();
    for (sig, body) in &tags {
        while data.len() % 4 != 0 {
            data.push(0);
        }
        table.extend_from_slice(*sig);
        table.extend_from_slice(&((128 + table_len + data.len()) as u32).to_be_bytes());
        table.extend_from_slice(&(body.len() as u32).to_be_bytes());
        data.extend_from_slice(body);
    }
    while data.len() % 4 != 0 {
        data.push(0);
    }
    let size = 128 + table_len + data.len();
    let mut h = Vec::with_capacity(size);
    h.extend_from_slice(&(size as u32).to_be_bytes());
    h.extend_from_slice(&[0; 4]); // preferred CMM
    h.extend_from_slice(&[2, 0x10, 0, 0]); // version 2.1
    h.extend_from_slice(b"mntr");
    h.extend_from_slice(b"RGB ");
    h.extend_from_slice(b"XYZ ");
    for v in [2026u16, 1, 1, 0, 0, 0] {
        h.extend_from_slice(&v.to_be_bytes());
    }
    h.extend_from_slice(b"acsp");
    h.extend_from_slice(&[0; 24]); // platform, flags, manufacturer, model, attributes (8)
    h.extend_from_slice(&0u32.to_be_bytes()); // perceptual
    for c in [0.9642, 1.0, 0.8249] {
        h.extend_from_slice(&s15(c));
    }
    h.extend_from_slice(&[0; 4]); // creator
    h.extend_from_slice(&[0; 16]); // profile id
    h.extend_from_slice(&[0; 28]); // reserved
    debug_assert_eq!(h.len(), 128);
    h.extend_from_slice(&table);
    h.extend_from_slice(&data);
    h
}

/// A baseline JPEG of `img` carrying the sRGB profile, at `quality`.
pub fn jpeg(img: &image::RgbImage, quality: u8) -> Result<Vec<u8>, String> {
    use image::ImageEncoder;
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality);
    enc.set_icc_profile(srgb_icc()).map_err(|e| e.to_string())?;
    enc.write_image(img.as_raw(), img.width(), img.height(), image::ExtendedColorType::Rgb8).map_err(|e| e.to_string())?;
    out.flush().map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(w: u32, h: u32) -> PdfPage {
        let img = image::RgbImage::from_pixel(w, h, image::Rgb([200, 30, 30]));
        PdfPage { media_pt: (w as f32, h as f32), trim_pt: [9.0, 9.0, w as f32 - 9.0, h as f32 - 9.0], jpeg: jpeg(&img, 90).unwrap(), px: (w, h) }
    }

    fn meta(flavor: Flavor) -> Meta {
        let intent = (flavor != Flavor::Plain).then_some(OutputIntent { identifier: "CGATS21_CRPC1", condition: "GRACoL2006_Coated1v2", info: "Coated #1 (CGATS 21-2 CRPC1)" });
        Meta { title: "Été (test)".into(), flavor, intent, made: chrono::DateTime::from_timestamp(1_800_000_000, 0).unwrap(), id: [7; 16] }
    }

    #[test]
    fn the_cross_reference_points_at_every_object() {
        for flavor in [Flavor::Plain, Flavor::X4] {
            let pdf = write(&[page(40, 30), page(30, 40)], &meta(flavor)).unwrap();
            let at = pdf.windows(10).rposition(|w| w == b"startxref\n").unwrap() + 10;
            let tail = String::from_utf8_lossy(&pdf[at..]).into_owned();
            let xref: usize = tail.lines().next().unwrap().parse().unwrap();
            let table = String::from_utf8_lossy(&pdf[xref..]).into_owned();
            assert!(table.starts_with("xref\n0 12\n"), "{flavor:?}");
            for (n, line) in table.lines().skip(3).take(11).enumerate() {
                let off: usize = line[..10].parse().unwrap();
                assert!(pdf[off..].starts_with(format!("{} 0 obj", n + 1).as_bytes()), "{flavor:?} object {}", n + 1);
            }
        }
    }

    #[test]
    fn pdfx_names_its_version_and_printing_condition() {
        let x4 = String::from_utf8_lossy(&write(&[page(40, 30)], &meta(Flavor::X4)).unwrap()).into_owned();
        assert!(x4.starts_with("%PDF-1.6"));
        assert!(x4.contains("/GTS_PDFXVersion (PDF/X-4)") && x4.contains("<pdfxid:GTS_PDFXVersion>PDF/X-4</pdfxid:GTS_PDFXVersion>"));
        assert!(x4.contains("/OutputConditionIdentifier (CGATS21_CRPC1)") && x4.contains("/TrimBox [9.000 9.000 31.000 21.000]"));
        // a title that is not ASCII goes as UTF-16 with its mark
        assert!(x4.contains("/Title <FEFF00C9"));
        let x3 = String::from_utf8_lossy(&write(&[page(40, 30)], &meta(Flavor::X3)).unwrap()).into_owned();
        assert!(x3.starts_with("%PDF-1.3") && x3.contains("/GTS_PDFXVersion (PDF/X-3:2002)") && x3.contains("/GTS_PDFXConformance (PDF/X-3:2002)"));
        assert!(x3.contains("/OutputIntents") && !x3.contains("/Metadata 5 0 R"));
        let plain = String::from_utf8_lossy(&write(&[page(40, 30)], &meta(Flavor::Plain)).unwrap()).into_owned();
        assert!(!plain.contains("OutputIntents") && !plain.contains("GTS_PDFX"));
        assert!(write(&[page(40, 30)], &Meta { intent: None, ..meta(Flavor::X4) }).is_err());
    }

    #[test]
    fn the_srgb_profile_is_well_formed() {
        let p = srgb_icc();
        assert_eq!(u32::from_be_bytes(p[0..4].try_into().unwrap()) as usize, p.len());
        assert_eq!(&p[36..40], b"acsp");
        let n = u32::from_be_bytes(p[128..132].try_into().unwrap()) as usize;
        for k in 0..n {
            let e = &p[132 + 12 * k..144 + 12 * k];
            let (off, len) = (u32::from_be_bytes(e[4..8].try_into().unwrap()) as usize, u32::from_be_bytes(e[8..12].try_into().unwrap()) as usize);
            assert_eq!(off % 4, 0);
            assert!(off + len <= p.len());
        }
        // the JPEG carries it, in an APP2 ICC_PROFILE segment
        let j = jpeg(&image::RgbImage::new(8, 8), 90).unwrap();
        assert!(j.windows(12).any(|w| w == b"ICC_PROFILE\0"));
    }
}
