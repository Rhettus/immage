// SPDX-License-Identifier: GPL-3.0-or-later

use image::{codecs::tiff::TiffDecoder, DynamicImage, ImageBuffer, ImageDecoder, Rgb};
use std::fs::File;
use std::io::{BufReader, BufWriter, Write};
use std::path::Path;
use tiff::decoder::ifd::Entry;
use tiff::encoder::{colortype, TiffEncoder};
use tiff::tags::{Tag, Type};
use tiff::Directory;

fn number(out: &mut Vec<u8>, n: u32, little: bool) {
    out.extend(if little {
        n.to_le_bytes()
    } else {
        n.to_be_bytes()
    });
}

fn short(out: &mut Vec<u8>, n: u16, little: bool) {
    out.extend(if little {
        n.to_le_bytes()
    } else {
        n.to_be_bytes()
    });
}

fn channels(out: &mut impl Write, image: &[u16], wide: bool, layer: bool) -> std::io::Result<()> {
    for channel in 0..3 {
        if layer {
            out.write_all(&[0; 2])?;
        }
        for sample in image.iter().skip(channel).step_by(3) {
            if wide {
                out.write_all(&sample.to_be_bytes())?;
            } else {
                out.write_all(&[(sample >> 8) as u8])?;
            }
        }
    }
    Ok(())
}

const MAX_BYTES: u128 = 768 << 20;

pub(super) fn too_large(dimensions: &[(u32, u32)], layered: bool, psd: bool) -> bool {
    let pixels = |&(w, h): &(u32, u32)| u128::from(w) * u128::from(h);
    let width = dimensions.iter().map(|&(w, _)| w).max().unwrap_or(0);
    let height = dimensions.iter().map(|&(_, h)| h).max().unwrap_or(0);
    let canvas = pixels(&(width, height));
    (psd && (width > 30_000 || height > 30_000 || canvas * 6 > MAX_BYTES))
        || (layered && ((canvas + dimensions.iter().map(pixels).sum::<u128>()) * 6 > MAX_BYTES
            || dimensions.len() > i16::MAX as usize))
}

pub(super) fn write(
    inputs: &[&Path],
    output: &Path,
    psd: bool,
    wide: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut dimensions = Vec::new();
    let mut profile = Vec::new();
    for (index, input) in inputs.iter().enumerate() {
        let mut decoder = TiffDecoder::new(BufReader::new(File::open(input)?))?;
        dimensions.push(decoder.dimensions());
        if index == 0 {
            profile = decoder.icc_profile()?.unwrap_or_default();
        }
    }
    let width = dimensions
        .iter()
        .map(|(w, _)| *w)
        .max()
        .ok_or("No images")?;
    let height = dimensions
        .iter()
        .map(|(_, h)| *h)
        .max()
        .ok_or("No images")?;
    let layered = inputs.len() > 1;
    if too_large(&dimensions, layered, psd) {
        return Err(std::io::Error::from(std::io::ErrorKind::FileTooLarge).into());
    }

    let little = !psd && cfg!(target_endian = "little");
    let mut layers = Vec::new();
    let mut ranges = Vec::new();
    if layered {
        short(&mut layers, inputs.len() as u16, little);
        let mut data_len = 0;
        for (path, &(w, h)) in inputs.iter().zip(&dimensions) {
            let (x, y) = ((width - w) / 2, (height - h) / 2);
            for edge in [y, x, y + h, x + w] {
                number(&mut layers, edge, little);
            }
            short(&mut layers, 3, little);
            let channel_bytes = 2 + w * h * (1 + u32::from(wide));
            for channel in 0..3 {
                short(&mut layers, channel, little);
                number(&mut layers, channel_bytes, little);
            }
            let start = data_len;
            data_len += 3 * channel_bytes as usize;
            ranges.push(start..data_len);

            layers.extend(if little { b"MIB8mron" } else { b"8BIMnorm" });
            layers.extend([255, 0, 8, 0]);
            let name = path.file_stem().unwrap_or_default().to_string_lossy();
            let name = &name.as_bytes()[..name.len().min(255)];
            let padded = (name.len() + 1).next_multiple_of(4);
            number(&mut layers, 8 + padded as u32, little);
            layers.extend([0; 8]);
            layers.push(name.len() as u8);
            layers.extend(name);
            layers.resize(layers.len() + padded - 1 - name.len(), 0);
        }
        let records = layers.len();
        for range in &mut ranges {
            range.start += records;
            range.end += records;
        }
        layers.resize((records + data_len).next_multiple_of(4), 0);
    }

    let mut composite = layered.then(|| ImageBuffer::<Rgb<u16>, _>::new(width, height));
    for (index, path) in inputs.iter().enumerate().rev() {
        let mut decoder = TiffDecoder::new(BufReader::new(File::open(path)?))?;
        let mut limits = image::Limits::default();
        limits.max_alloc = Some(MAX_BYTES as u64);
        decoder.set_limits(limits)?;
        let image = DynamicImage::from_decoder(decoder)?.into_rgb16();
        if let Some(canvas) = &mut composite {
            let (w, h) = dimensions[index];
            image::imageops::replace(
                canvas,
                &image,
                i64::from((width - w) / 2),
                i64::from((height - h) / 2),
            );
            channels(
                &mut &mut layers[ranges[index].clone()],
                image.as_raw(),
                wide,
                true,
            )?;
        } else {
            composite = Some(image);
        }
    }
    let composite = composite.ok_or("No images")?;

    let mut writer = BufWriter::new(File::create(output)?);
    if psd {
        let mut header = b"8BPS\0\x01\0\0\0\0\0\0\0\x03".to_vec();
        number(&mut header, height, false);
        number(&mut header, width, false);
        short(&mut header, if wide { 16 } else { 8 }, false);
        header.extend([0, 3, 0, 0, 0, 0]);
        number(
            &mut header,
            if profile.is_empty() {
                0
            } else {
                12 + profile.len().next_multiple_of(2) as u32
            },
            false,
        );
        if !profile.is_empty() {
            header.extend(b"8BIM\x04\x0f\0\0");
            number(&mut header, profile.len() as u32, false);
            header.extend(profile);
            header.resize(header.len().next_multiple_of(2), 0);
        }
        // 16-bit layers live in the Lr16 tagged block after the global mask.
        number(
            &mut header,
            if !layered {
                0
            } else {
                8 + layers.len() as u32 + if wide { 12 } else { 0 }
            },
            false,
        );
        if layered && wide {
            header.extend([0; 8]);
            header.extend(b"8BIMLr16");
        }
        if layered {
            number(&mut header, layers.len() as u32, false);
        }
        writer.write_all(&header)?;
        writer.write_all(&layers)?;
        if layered && !wide {
            writer.write_all(&[0; 4])?;
        }
        writer.write_all(&[0; 2])?;
        channels(&mut writer, composite.as_raw(), wide, false)?;
    } else {
        let mut tiff = TiffEncoder::new(&mut writer)?;
        let mut tag = b"Adobe Photoshop Document Data Block\0".to_vec();
        tag.extend(match (little, wide) {
            (true, true) => b"MIB861rL",
            (true, false) => b"MIB8ryaL",
            (false, true) => b"8BIMLr16",
            (false, false) => b"8BIMLayr",
        });
        number(&mut tag, layers.len() as u32, little);
        // Tag 37724 stores Photoshop's layer records alongside the readable composite.
        macro_rules! write_tiff {
            ($color:ty, $pixels:expr) => {{
                let mut image = tiff.new_image::<$color>(width, height)?;
                let directory = image.encoder();
                if !profile.is_empty() {
                    directory.write_tag(Tag::IccProfile, profile.as_slice())?;
                }
                let offset = u32::try_from(directory.write_data(tag.as_slice())?)?;
                directory.write_data(layers.as_slice())?;
                let mut mask = if little { b"MIB8ksML" } else { b"8BIMLMsk" }.to_vec();
                number(&mut mask, 14, little);
                mask.extend([0; 12]);
                mask.extend([128, 0, 0, 0]);
                directory.write_data(mask.as_slice())?;
                let mut tags = Directory::empty();
                tags.extend([(
                    Tag::Unknown(37724),
                    Entry::new(
                        Type::UNDEFINED,
                        u32::try_from(tag.len() + layers.len() + mask.len())?,
                        offset.to_ne_bytes(),
                    ),
                )]);
                directory.extend_from(&tags);
                image.write_data($pixels)?;
            }};
        }
        if wide {
            write_tiff!(colortype::RGB16, composite.as_raw());
        } else {
            let pixels: Vec<_> = composite
                .as_raw()
                .iter()
                .map(|value| (value >> 8) as u8)
                .collect();
            write_tiff!(colortype::RGB8, &pixels);
        }
    }
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_solid_tiff(path: &Path, w: u32, h: u32, rgb: [u16; 3], icc: Option<&[u8]>) {
        let mut f = BufWriter::new(File::create(path).unwrap());
        let mut tiff = TiffEncoder::new(&mut f).unwrap();
        let mut img = tiff.new_image::<colortype::RGB16>(w, h).unwrap();
        if let Some(profile) = icc {
            img.encoder().write_tag(Tag::IccProfile, profile).unwrap();
        }
        let pixels: Vec<u16> = (0..(w * h) as usize).flat_map(|_| rgb).collect();
        img.write_data(&pixels).unwrap();
        f.flush().unwrap();
    }

    fn be_u16(b: &[u8], at: usize) -> u16 {
        u16::from_be_bytes([b[at], b[at + 1]])
    }

    fn be_u32(b: &[u8], at: usize) -> u32 {
        u32::from_be_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
    }

    #[test]
    fn predicts_layer_limit_without_rejecting_a_single_high_resolution_psd() {
        let camera_size = (8256, 5504);
        assert!(!too_large(&[camera_size], false, true));
        assert!(too_large(&[camera_size; 3], true, true));
        assert!(too_large(&[camera_size; 3], true, false));
        assert!(!too_large(&[(960, 640); 3], true, false));
    }

    #[test]
    fn writes_single_image_psd_8bit_and_16bit_with_and_without_icc() {
        let dir = tempfile::tempdir().unwrap();
        let icc = b"TEST_ICC_PROFILE!"; // 17 bytes (odd -> checks 2-byte resource padding)
        let src_icc = dir.path().join("with_icc.tif");
        let src_plain = dir.path().join("plain.tif");
        let color = [0x1234, 0x5678, 0x9ABC];
        write_solid_tiff(&src_icc, 3, 2, color, Some(icc));
        write_solid_tiff(&src_plain, 3, 2, color, None);

        for (wide, depth) in [(false, 8u16), (true, 16u16)] {
            let out = dir.path().join(format!("single_{depth}.psd"));
            write(&[&src_icc], &out, true, wide).unwrap();
            let bytes = std::fs::read(&out).unwrap();
            assert_eq!(&bytes[0..4], b"8BPS");
            assert_eq!(be_u16(&bytes, 4), 1);
            assert_eq!(be_u16(&bytes, 12), 3); // RGB channels
            assert_eq!(be_u32(&bytes, 14), 2); // height
            assert_eq!(be_u32(&bytes, 18), 3); // width
            assert_eq!(be_u16(&bytes, 22), depth);
            assert_eq!(be_u16(&bytes, 24), 3); // RGB color mode
            assert_eq!(be_u32(&bytes, 26), 0); // color mode data len

            let res_len = be_u32(&bytes, 30) as usize;
            assert_eq!(res_len, 12 + 18); // 8BIM + 0x040f + 0x0000 + len(4) + 17 + 1 pad
            assert_eq!(&bytes[34..42], b"8BIM\x04\x0f\0\0");
            assert_eq!(be_u32(&bytes, 42) as usize, icc.len());
            assert_eq!(&bytes[46..46 + icc.len()], icc);
            assert_eq!(bytes[46 + icc.len()], 0);

            let layer_pos = 34 + res_len;
            assert_eq!(be_u32(&bytes, layer_pos), 0); // unlayered
            let img_pos = layer_pos + 4;
            assert_eq!(be_u16(&bytes, img_pos), 0); // raw compression
            let data = &bytes[img_pos + 2..];
            if wide {
                assert_eq!(data.len(), 3 * 6 * 2);
                for (ch, expected) in color.iter().enumerate() {
                    for px in 0..6 {
                        let off = (ch * 6 + px) * 2;
                        assert_eq!(be_u16(data, off), *expected);
                    }
                }
            } else {
                assert_eq!(data.len(), 3 * 6);
                for (ch, expected) in color.iter().enumerate() {
                    for px in 0..6 {
                        assert_eq!(data[ch * 6 + px], (*expected >> 8) as u8);
                    }
                }
            }
        }

        let out_plain = dir.path().join("plain.psd");
        write(&[&src_plain], &out_plain, true, false).unwrap();
        let plain_bytes = std::fs::read(&out_plain).unwrap();
        assert_eq!(be_u32(&plain_bytes, 30), 0); // no ICC resource block
    }

    #[test]
    fn writes_layered_psd_with_mixed_sizes_centered_bounds_and_names() {
        let dir = tempfile::tempdir().unwrap();
        let back = dir.path().join("back.tif");
        let front = dir.path().join("front.tif");
        write_solid_tiff(&back, 6, 4, [0x1100, 0x2200, 0x3300], None);
        write_solid_tiff(&front, 2, 2, [0xAA00, 0xBB00, 0xCC00], None);

        for wide in [false, true] {
            let out = dir.path().join(format!("layered_{wide}.psd"));
            write(&[&back, &front], &out, true, wide).unwrap();
            let b = std::fs::read(&out).unwrap();
            assert_eq!(&b[0..4], b"8BPS");
            assert_eq!(be_u32(&b, 14), 4); // canvas height = max(4, 2)
            assert_eq!(be_u32(&b, 18), 6); // canvas width = max(6, 2)
            assert_eq!(be_u16(&b, 22), if wide { 16 } else { 8 });
            assert_eq!(be_u32(&b, 30), 0); // no ICC

            let layer_sec_len = be_u32(&b, 34) as usize;
            assert!(layer_sec_len > 0);
            let mut cur = 38;
            if wide {
                assert_eq!(&b[cur..cur + 8], &[0; 8]);
                assert_eq!(&b[cur + 8..cur + 16], b"8BIMLr16");
                cur += 16;
            }
            let layers_len = be_u32(&b, cur) as usize;
            cur += 4;
            assert!(layers_len > 0);
            assert_eq!(be_u16(&b, cur), 2); // 2 layers
            cur += 2;

            let expected = [
                ([0u32, 0, 4, 6], b"back".as_slice()),
                ([1u32, 2, 3, 4], b"front".as_slice()),
            ];
            for (bounds, name) in expected {
                let rect = [
                    be_u32(&b, cur),
                    be_u32(&b, cur + 4),
                    be_u32(&b, cur + 8),
                    be_u32(&b, cur + 12),
                ];
                assert_eq!(rect, bounds);
                cur += 16;
                assert_eq!(be_u16(&b, cur), 3); // 3 channels
                cur += 2 + 3 * 6; // 3 * (channel_id u16 + len u32)
                assert_eq!(&b[cur..cur + 8], b"8BIMnorm");
                cur += 8 + 4; // blend sig + opacity/clipping/flags/filler
                let extra_len = be_u32(&b, cur) as usize;
                cur += 4;
                let name_len = b[cur + 8] as usize;
                assert_eq!(&b[cur + 9..cur + 9 + name_len], name);
                cur += extra_len;
            }
        }
    }

    #[test]
    fn writes_layered_tiff_8bit_and_16bit_with_icc_and_photoshop_block() {
        let dir = tempfile::tempdir().unwrap();
        let icc = b"FAKE_ICC_DATA";
        let base = dir.path().join("base.tif");
        let inset = dir.path().join("inset.tif");
        write_solid_tiff(&base, 6, 4, [0x0000, 0x4400, 0x8800], Some(icc));
        write_solid_tiff(&inset, 2, 2, [0xFF00, 0xEE00, 0x0000], None);

        for wide in [false, true] {
            let out = dir.path().join(format!("layered_{wide}.tif"));
            write(&[&base, &inset], &out, false, wide).unwrap();
            let mut dec = TiffDecoder::new(BufReader::new(File::open(&out).unwrap())).unwrap();
            assert_eq!(dec.dimensions(), (6, 4));
            assert_eq!(dec.icc_profile().unwrap().as_deref(), Some(icc.as_slice()));
            let img = DynamicImage::from_decoder(dec).unwrap().into_rgb16();
            // Corner pixel (0, 0) is outside the centered 2x2 inset -> shows base color.
            let corner = img.get_pixel(0, 0).0;
            if wide {
                assert_eq!(corner, [0x0000, 0x4400, 0x8800]);
            } else {
                assert_eq!([corner[0] >> 8, corner[1] >> 8, corner[2] >> 8], [0x00, 0x44, 0x88]);
            }

            let raw = std::fs::read(&out).unwrap();
            let sig = b"Adobe Photoshop Document Data Block\0";
            let pos = raw.windows(sig.len()).position(|w| w == sig).expect("Tag 37724 Photoshop block");
            let tag_sig = match (cfg!(target_endian = "little"), wide) {
                (true, true) => b"MIB861rL",
                (true, false) => b"MIB8ryaL",
                (false, true) => b"8BIMLr16",
                (false, false) => b"8BIMLayr",
            };
            assert_eq!(&raw[pos + sig.len()..pos + sig.len() + 8], tag_sig);
            let mask_sig = if cfg!(target_endian = "little") { b"MIB8ksML" } else { b"8BIMLMsk" };
            assert!(raw.windows(8).any(|w| w == mask_sig), "missing LMsk block");
        }
    }

    #[test]
    fn rejects_empty_input_list() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("empty.psd");
        assert!(write(&[], &out, true, true).is_err());
    }
}
