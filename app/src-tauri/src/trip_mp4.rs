// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// an MP4 file of one H.264 track with a constant frame rate, written front to
// back: the frames as they come, then the index of them (`moov`). a trip's
// video needs nothing else of the format, so there is no crate for it
use std::io::{self, Seek, SeekFrom, Write};

pub struct Mp4<W: Write + Seek> {
    out: W,
    width: u16,
    height: u16,
    fps: u32,
    sizes: Vec<u32>,
    keys: Vec<u32>,
    sps: Vec<u8>,
    pps: Vec<u8>,
    data: u64,
}

// where the frames start: after `ftyp` and the long form of the `mdat` header
const FTYP: &[u8] = b"\0\0\0\x20ftypisom\0\0\x02\0isomiso2avc1mp41";
const FIRST: u64 = FTYP.len() as u64 + 16;

fn boxed(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
    let size = 8 + parts.iter().map(|p| p.len()).sum::<usize>();
    let mut out = Vec::with_capacity(size);
    out.extend((size as u32).to_be_bytes());
    out.extend(kind);
    for p in parts { out.extend(*p); }
    out
}
fn words(values: &[u32]) -> Vec<u8> { values.iter().flat_map(|v| v.to_be_bytes()).collect() }

// the NAL units of an Annex B stream, without their start codes
fn units(stream: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= stream.len() {
        if stream[i..i + 3] == [0, 0, 1] { starts.push(i); i += 3; } else { i += 1; }
    }
    starts.iter().enumerate().map(|(n, &s)| {
        let end = starts.get(n + 1).copied().unwrap_or(stream.len());
        let unit = &stream[s + 3..end];
        // zeros before the next start code are part of that code
        let len = unit.iter().rposition(|&b| b != 0).map_or(0, |p| p + 1);
        &unit[..len]
    }).filter(|u| !u.is_empty()).collect()
}

impl<W: Write + Seek> Mp4<W> {
    pub fn new(mut out: W, width: u16, height: u16, fps: u32) -> io::Result<Self> {
        out.write_all(FTYP)?;
        out.write_all(b"\0\0\0\x01mdat\0\0\0\0\0\0\0\0")?; // its size is filled in at the end
        Ok(Self { out, width, height, fps, sizes: vec![], keys: vec![], sps: vec![], pps: vec![], data: 0 })
    }

    /// Adds a frame as the encoder gives it: Annex B, a key frame with its parameter sets before it.
    pub fn frame(&mut self, stream: &[u8]) -> io::Result<()> {
        let mut size = 0u32;
        let mut key = false;
        for unit in units(stream) {
            match unit[0] & 31 {
                7 => { self.sps = unit.to_vec(); continue; }
                8 => { self.pps = unit.to_vec(); continue; }
                5 => key = true,
                _ => {}
            }
            self.out.write_all(&(unit.len() as u32).to_be_bytes())?;
            self.out.write_all(unit)?;
            size += 4 + unit.len() as u32;
        }
        if size == 0 { return Err(io::Error::other("the encoder left out a frame")); }
        self.sizes.push(size);
        self.data += u64::from(size);
        if key { self.keys.push(self.sizes.len() as u32); }
        Ok(())
    }

    /// Writes the index and gives the file back.
    pub fn finish(mut self) -> io::Result<W> {
        if self.sizes.is_empty() || self.sps.len() < 4 || self.pps.is_empty() {
            return Err(io::Error::other("no frames"));
        }
        let moov = self.moov();
        self.out.write_all(&moov)?;
        self.out.seek(SeekFrom::Start(FTYP.len() as u64 + 8))?;
        self.out.write_all(&(self.data + 16).to_be_bytes())?;
        self.out.flush()?;
        Ok(self.out)
    }

    fn moov(&self) -> Vec<u8> {
        // 1000 ticks a frame, for the movie, the track and its media alike
        let (scale, count) = (self.fps * 1000, self.sizes.len() as u32);
        let length = count * 1000;
        let matrix = words(&[0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x4000_0000]);
        let mvhd = boxed(b"mvhd", &[&words(&[0, 0, 0, scale, length, 0x10000, 0x0100_0000, 0, 0]), &matrix, &[0; 24], &words(&[2])]);
        let tkhd = boxed(b"tkhd", &[&words(&[3, 0, 0, 1, 0, length, 0, 0, 0, 0]), &matrix,
            &words(&[u32::from(self.width) << 16, u32::from(self.height) << 16])]);
        let mdhd = boxed(b"mdhd", &[&words(&[0, 0, 0, scale, length, 0x55C4_0000])]); // language: und
        let hdlr = boxed(b"hdlr", &[&words(&[0, 0]), b"vide", &[0; 12], b"Video\0"]);
        let mut avcc = vec![1, self.sps[1], self.sps[2], self.sps[3], 0xFF, 0xE1];
        for (set, count) in [(&self.sps, None), (&self.pps, Some(1u8))] {
            avcc.extend(count);
            avcc.extend((set.len() as u16).to_be_bytes());
            avcc.extend(set.iter());
        }
        // High profile says its chroma format and depths again: 4:2:0, 8 bit
        if self.sps[1] == 100 { avcc.extend([0xFD, 0xF8, 0xF8, 0]); }
        let mut entry = vec![0; 6];
        entry.extend([0, 1]);
        entry.extend([0; 16]);
        entry.extend(self.width.to_be_bytes());
        entry.extend(self.height.to_be_bytes());
        entry.extend(words(&[0x48_0000, 0x48_0000, 0]));
        entry.extend([0, 1]);
        entry.extend([0; 32]);
        entry.extend([0, 24, 0xFF, 0xFF]);
        let avc1 = boxed(b"avc1", &[&entry, &boxed(b"avcC", &[&avcc]), &boxed(b"colr", &[b"nclx\0\x01\0\x01\0\x01\0"])]); // BT.709, video range
        let sizes = words(&self.sizes);
        // all frames lie in one run, so one chunk holds them
        let stbl = boxed(b"stbl", &[
            &boxed(b"stsd", &[&words(&[0, 1]), &avc1]),
            &boxed(b"stts", &[&words(&[0, 1, count, 1000])]),
            &boxed(b"stss", &[&words(&[0, self.keys.len() as u32]), &words(&self.keys)]),
            &boxed(b"stsc", &[&words(&[0, 1, 1, count, 1])]),
            &boxed(b"stsz", &[&words(&[0, 0, count]), &sizes]),
            &boxed(b"stco", &[&words(&[0, 1, FIRST as u32])]),
        ]);
        let dinf = boxed(b"dinf", &[&boxed(b"dref", &[&words(&[0, 1]), &boxed(b"url ", &[&words(&[1])])])]);
        let minf = boxed(b"minf", &[&boxed(b"vmhd", &[&words(&[1, 0, 0])]), &dinf, &stbl]);
        let mdia = boxed(b"mdia", &[&mdhd, &hdlr, &minf]);
        boxed(b"moov", &[&mvhd, &boxed(b"trak", &[&tkhd, &mdia])])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn units_end_before_the_next_start_code() {
        let stream = [0, 0, 0, 1, 0x67, 9, 0, 0, 0, 1, 0x68, 8, 0, 0, 1, 0x65, 0, 3];
        assert_eq!(units(&stream), [&[0x67, 9][..], &[0x68, 8], &[0x65, 0, 3]]);
        assert!(units(&[]).is_empty() && units(&[0, 0, 1]).is_empty());
    }

    #[test]
    fn the_index_matches_the_frames() {
        let mut m = Mp4::new(Cursor::new(vec![]), 64, 48, 30).unwrap();
        m.frame(&[0, 0, 0, 1, 0x67, 66, 0, 30, 0, 0, 1, 0x68, 8, 0, 0, 1, 0x65, 7, 7]).unwrap();
        m.frame(&[0, 0, 1, 0x41, 5]).unwrap();
        assert!(m.frame(&[]).is_err());
        let file = m.finish().unwrap().into_inner();
        let first = FIRST as usize;
        assert_eq!(&file[first..first + 13], [0, 0, 0, 3, 0x65, 7, 7, 0, 0, 0, 2, 0x41, 5]);
        assert_eq!(u64::from_be_bytes(file[first - 8..first].try_into().unwrap()), 13 + 16);
        // the boxes fill the file exactly
        let moov = first + 13;
        assert_eq!(&file[moov + 4..moov + 8], b"moov");
        assert_eq!(u32::from_be_bytes(file[moov..moov + 4].try_into().unwrap()) as usize, file.len() - moov);
        assert!(Mp4::new(Cursor::new(vec![]), 64, 48, 30).unwrap().finish().is_err());
    }
}
