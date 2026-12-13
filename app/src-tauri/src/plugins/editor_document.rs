// SPDX-License-Identifier: GPL-3.0-or-later

use image::{codecs::tiff::TiffDecoder, DynamicImage, ImageDecoder};
use std::fs::File;
use std::io::{BufReader, BufWriter, Write};
use std::path::Path;

pub(super) fn write_psd(input: &Path, output: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let mut decoder = TiffDecoder::new(BufReader::new(File::open(input)?))?;
    let (width, height) = decoder.dimensions();
    if width > 30_000 || height > 30_000 {
        return Err("Document dimensions exceed the PSD limit".into());
    }
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(768 << 20);
    decoder.set_limits(limits)?;
    let profile = decoder.icc_profile()?.unwrap_or_default();
    let image = DynamicImage::from_decoder(decoder)?.into_rgb16();
    let mut writer = BufWriter::new(File::create(output)?);
    writer.write_all(b"8BPS\0\x01\0\0\0\0\0\0\0\x03")?;
    writer.write_all(&height.to_be_bytes())?;
    writer.write_all(&width.to_be_bytes())?;
    writer.write_all(&[0, 16, 0, 3, 0, 0, 0, 0])?;
    let resources = if profile.is_empty() {
        0
    } else {
        12 + profile.len().next_multiple_of(2)
    };
    writer.write_all(&u32::try_from(resources)?.to_be_bytes())?;
    if resources != 0 {
        writer.write_all(b"8BIM\x04\x0f\0\0")?;
        writer.write_all(&u32::try_from(profile.len())?.to_be_bytes())?;
        writer.write_all(&profile)?;
        if profile.len() % 2 != 0 {
            writer.write_all(&[0])?;
        }
    }
    writer.write_all(&[0; 6])?;
    for channel in 0..3 {
        for sample in image.as_raw().iter().skip(channel).step_by(3) {
            writer.write_all(&sample.to_be_bytes())?;
        }
    }
    writer.flush()?;
    Ok(())
}
