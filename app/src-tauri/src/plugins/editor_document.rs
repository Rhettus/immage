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
    use super::too_large;

    #[test]
    fn predicts_layer_limit_without_rejecting_a_single_high_resolution_psd() {
        let camera_size = (8256, 5504);
        assert!(!too_large(&[camera_size], false, true));
        assert!(too_large(&[camera_size; 3], true, true));
        assert!(too_large(&[camera_size; 3], true, false));
        assert!(!too_large(&[(960, 640); 3], true, false));
    }
}
