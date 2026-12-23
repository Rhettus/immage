// SPDX-License-Identifier: GPL-3.0-or-later
// JPEG copies that differ in exposure settings and focal length, for cases that
// narrow by them: an EXIF block written over a copy of a sample picture.
import { readFile, writeFile } from 'node:fs/promises';

// a little-endian TIFF with an Exif IFD holding the settings
function exifSegment({ iso, fNumber, shutter, focal, focal35 }) {
  const fields = [
    [0x829a, 5, [1, shutter]],               // ExposureTime, 1/n s
    [0x829d, 5, [Math.round(fNumber * 10), 10]],
    [0x8827, 3, iso],
    [0x920a, 5, [focal, 1]],
    [0xa405, 3, focal35],                    // FocalLengthIn35mmFilm
  ];
  const exifAt = 8 + 2 + 12 + 4;             // header, IFD0 with one entry
  const dataAt = exifAt + 2 + fields.length * 12 + 4;
  const b = Buffer.alloc(dataAt + fields.filter(f => f[1] === 5).length * 8);
  b.write('II'); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
  const entry = (at, tag, type, value) => {
    b.writeUInt16LE(tag, at); b.writeUInt16LE(type, at + 2); b.writeUInt32LE(1, at + 4);
    if (type === 3) b.writeUInt16LE(value, at + 8); else b.writeUInt32LE(value, at + 8);
  };
  b.writeUInt16LE(1, 8); entry(10, 0x8769, 4, exifAt);
  b.writeUInt16LE(fields.length, exifAt);
  let data = dataAt;
  fields.forEach(([tag, type, value], i) => {
    entry(exifAt + 2 + i * 12, tag, type, type === 5 ? data : value);
    if (type === 5) { b.writeUInt32LE(value[0], data); b.writeUInt32LE(value[1], data + 4); data += 8; }
  });
  const body = Buffer.concat([Buffer.from('Exif\0\0'), b]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

export async function writeWithExif(source, target, settings) {
  const jpeg = await readFile(source);
  const kept = [];
  let at = 2;
  // the source's own EXIF block is left out
  while (jpeg[at] === 0xff && jpeg[at + 1] !== 0xda) {
    const end = at + 2 + jpeg.readUInt16BE(at + 2);
    if (!(jpeg[at + 1] === 0xe1 && jpeg.toString('latin1', at + 4, at + 8) === 'Exif')) kept.push(jpeg.subarray(at, end));
    at = end;
  }
  await writeFile(target, Buffer.concat([jpeg.subarray(0, 2), exifSegment(settings), ...kept, jpeg.subarray(at)]));
}

export const rangeFixtures = [
  { name: 'range-01.jpg', iso: 100, fNumber: 2.8, shutter: 1000, focal: 24, focal35: 36 },
  { name: 'range-02.jpg', iso: 400, fNumber: 4, shutter: 250, focal: 35, focal35: 52 },
  { name: 'range-03.jpg', iso: 1600, fNumber: 8, shutter: 60, focal: 50, focal35: 75 },
];

// find-ranges-exposure: three settings that each order the photos differently,
// so a range that reads the wrong one keeps the wrong photos. `size` is what
// ImageMagick resizes the sample to: 3, 6 and 0.8 megapixels
export const exposureFixtures = [
  { name: 'exposure-01.jpg', size: '2000x1500', iso: 100, fNumber: 2.8, shutter: 60, focal: 35, focal35: 52 },
  { name: 'exposure-02.jpg', size: '3000x2000', iso: 100, fNumber: 4, shutter: 1000, focal: 35, focal35: 52 },
  { name: 'exposure-03.jpg', size: '1000x800', iso: 100, fNumber: 8, shutter: 250, focal: 35, focal35: 52 },
];
