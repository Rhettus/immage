// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const reactPath=require.resolve('react');
const {transformSync}=await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec,ctx,next){
    if(spec==='@tauri-apps/api/core')return {url:'data:text/javascript,export async function invoke(){return {};}',shortCircuit:true};
    if(spec==='react')return next(reactPath,ctx);
    if(spec.startsWith('./')||spec.startsWith('../'))for(const ext of ['.ts','.tsx']){
      const url=new URL(spec+ext,ctx.parentURL);if(existsSync(url))return next(url.href,ctx);
    }
    return next(spec,ctx);
  },
  load(url,ctx,next){
    if(!url.startsWith('file:')||!/\.tsx?$/.test(url))return next(url,ctx);
    const path=fileURLToPath(url), source=withNodeLocales(url,readFileSync(path,'utf8'));
    const out=transformSync(path,source,{jsx:{runtime:'automatic'}});
    if(out.errors?.length)throw Error(JSON.stringify(out.errors));
    return {format:'module',source:out.code,shortCircuit:true};
  },
});

const { settings } = await import('../app/src/settings.ts');
const { expand, expandText, folderPath, EMPTY_META } = await import('../app/src/exportTokens.ts');
const { availableFormats, withSupport, depthOf, bitDepths, exportOptionsFor, hasQuality, loadSettings, DEFAULTS, EXPORT_FORMATS } = await import('../app/src/exportSettings.ts');

test('JPEG XL sends quality and its own bit depth', () => {
  assert.deepEqual(bitDepths('jxl'), [8, 10, 12, 16]);
  assert.deepEqual(exportOptionsFor({ format: 'jxl', quality: 100, bpp: 12 }), { quality: 100, bpp: 12 });
  assert.deepEqual(exportOptionsFor({ format: 'jxl', quality: 80, bpp: 10 }), { quality: 80, bpp: 10 });
});

test('TIFF and PNG take only 8 or 16 bit, so a JPEG XL depth is sent as 16', () => {
  assert.deepEqual(bitDepths('tiff'), [8, 16]);
  assert.deepEqual(bitDepths('png'), [8, 16]);
  for (const format of ['tiff', 'png']) {
    assert.deepEqual(exportOptionsFor({ format, quality: 90, bpp: 12 }), { quality: null, bpp: 16 }, format);
    assert.deepEqual(exportOptionsFor({ format, quality: 90, bpp: 10 }), { quality: null, bpp: 16 }, format);
    assert.deepEqual(exportOptionsFor({ format, quality: 90, bpp: 8 }), { quality: null, bpp: 8 }, format);
  }
});

test('JPEG and WebP send quality only, and no bit depth', () => {
  assert.deepEqual(exportOptionsFor({ format: 'jpeg', quality: 85, bpp: 16 }), { quality: 85, bpp: null });
  assert.deepEqual(exportOptionsFor({ format: 'webp', quality: 70, bpp: 8 }), { quality: 70, bpp: null });
});

test('DNG sends neither quality nor bit depth, and is accepted in saved settings', () => {
  assert.ok(EXPORT_FORMATS.includes('dng'));
  assert.equal(hasQuality('dng'), false);
  assert.deepEqual(bitDepths('dng'), []);
  assert.deepEqual(exportOptionsFor({ format: 'dng', quality: 90, bpp: 16 }), { quality: null, bpp: null });
});

test('saved export settings accept jxl and its bit depths, and fall back on invalid values', () => {
  const saved = (o) => {
    for (const k of settings.keys()) settings.remove(k);
    settings.set('immage.export', JSON.stringify(o));
    return loadSettings();
  };
  assert.equal(saved({ format: 'jxl', bpp: 12, askMigrated: true }).format, 'jxl');
  assert.equal(saved({ format: 'jxl', bpp: 12, askMigrated: true }).bpp, 12);
  assert.equal(saved({ format: 'dng', bpp: 16, askMigrated: true }).format, 'dng');
  assert.equal(saved({ format: 'bogus', bpp: 9, askMigrated: true }).format, DEFAULTS.format);
  assert.equal(saved({ format: 'bogus', bpp: 9, askMigrated: true }).bpp, DEFAULTS.bpp);
  for (const k of settings.keys()) settings.remove(k);
});

test('shared filename tokens use metadata, capture date formats and padded sequence', () => {
  const photo = {
    filename: 'IMG.0082.CR3', rating: 3,
    exif: { datetime: '2026:11:18 15:40:02', model: 'Camera', lens: 'n/a', iso: 100 },
  };
  const meta = { ...EMPTY_META, description: 'Rock / River' };
  assert.equal(expand('{filename}-{seq}', photo, meta, 2, 5, 'YYYYMMDD'), 'IMG.0082-002');
  assert.equal(expand('{datecaptured}-{timecaptured:HH-mm}-{seq}', photo, meta, 4, 1000, 'YYYY-MM-DD'),
    '2026-11-18-15-40-0004');
  assert.equal(expand('{caption}', photo, meta, 1, 1, 'YYYYMMDD'), 'Rock River');
});

test('a rejected photo exports no stars, whatever the library kept for it', () => {
  const photo = { filename: 'IMG.CR3', rating: 3, rejected: false, exif: { datetime: '', model: '', lens: 'n/a', iso: 0, aperture: 0, exposure: 0, focal_length: 0, exposure_bias: 0, focus_distance: 0 } };
  const rejected = { ...photo, rejected: true };
  assert.equal(expand('{rating}', photo, EMPTY_META, 1, 1, 'YYYYMMDD'), '3');
  assert.equal(expand('{filename}-{rating}', rejected, EMPTY_META, 1, 1, 'YYYYMMDD'), 'IMG-0', 'the file name token');
  assert.equal(expandText('{rating}', photo, EMPTY_META), '\u2605\u2605\u2605');
  assert.equal(expandText('{rating}', rejected, EMPTY_META), '', 'the frame text');
});

test('folder patterns make one folder per part and drop the empty ones', () => {
  const photo = {
    filename: 'IMG.0082.CR3', rating: 3,
    exif: { datetime: '2026:11:18 15:40:02', model: 'X-T5', lens: 'n/a', iso: 100 },
  };
  assert.equal(folderPath('{year}/{month}/{day}', photo), '2026/11/18');
  assert.equal(folderPath('{datecaptured:YYYY}\\{datecaptured:YYYY-MM-DD} {camera}', photo), '2026/2026-11-18 X-T5');
  assert.equal(folderPath('Keepers/{lens}/{year}', photo), 'Keepers/2026');
  assert.equal(folderPath('../{year}/./..', photo), '2026');
  const undated = { ...photo, exif: { ...photo.exif, datetime: '' } };
  assert.equal(folderPath('{year}/{month}/{day}', undated), '');
  // export's subfolder: the photo's metadata, number and date style too
  const meta = { ...EMPTY_META, title: 'Paris: day 1', creator: 'Ann' };
  assert.equal(folderPath('{creator}/{title}', photo, meta), 'Ann/Paris_day 1');
  assert.equal(folderPath('{datecaptured}/{seq}', photo, meta, 7, 20, 'YYYY.MM'), '2026.11/007');
  assert.equal(folderPath('Export', photo, meta), 'Export');
});

test('AVIF and HEIF send quality and 8, 10 or 12 bit; OpenEXR sends 16 or 32 bit only', () => {
  for (const format of ['avif', 'heif']) {
    assert.deepEqual(bitDepths(format), [8, 10, 12], format);
    assert.deepEqual(exportOptionsFor({ format, quality: 70, bpp: 10 }), { quality: 70, bpp: 10 }, format);
    assert.deepEqual(exportOptionsFor({ format, quality: 70, bpp: 16 }), { quality: 70, bpp: 8 }, format);
  }
  assert.deepEqual(bitDepths('exr'), [16, 32]);
  assert.deepEqual(exportOptionsFor({ format: 'exr', quality: 90, bpp: 16 }), { quality: null, bpp: 16 });
  assert.deepEqual(exportOptionsFor({ format: 'exr', quality: 90, bpp: 8 }), { quality: null, bpp: 32 });
  assert.ok(['avif', 'heif', 'exr'].every((f) => EXPORT_FORMATS.includes(f)));
});

test('only the formats and bit depths the engine can write are offered', () => {
  const all = [...EXPORT_FORMATS];
  assert.deepEqual(availableFormats(null), all, 'no answer keeps every format');
  const support = { avif: [8, 10, 12], heif: [8], exr: [] };
  assert.deepEqual(availableFormats(support), all.filter((f) => f !== 'exr'));
  assert.deepEqual(availableFormats({}), all.filter((f) => !['avif', 'heif', 'exr'].includes(f)));
  assert.deepEqual(bitDepths('heif', support), [8]);
  assert.deepEqual(bitDepths('avif', support), [8, 10, 12]);
  assert.deepEqual(bitDepths('jxl', support), [8, 10, 12, 16], 'unprobed formats are not filtered');
  assert.deepEqual(bitDepths('tiff', {}), [8, 16]);
  assert.equal(depthOf('heif', 12, support), 8);
  assert.equal(depthOf('exr', 32, { exr: [16] }), 16);
  assert.deepEqual(exportOptionsFor({ format: 'heif', quality: 80, bpp: 10 }, support), { quality: 80, bpp: 8 });
  assert.deepEqual(exportOptionsFor({ format: 'avif', quality: 80, bpp: 10 }, support), { quality: 80, bpp: 10 });
});

test('a format the engine cannot write shows as JPEG without touching the saved settings', () => {
  const saved = { format: 'heif', bpp: 10, quality: 80 };
  const support = { avif: [8], heif: [], exr: [16, 32] };
  assert.equal(withSupport(saved, support).format, 'jpeg');
  assert.equal(withSupport(saved, support).bpp, 10, 'JPEG has no depth to adjust');
  assert.equal(saved.format, 'heif');
  assert.deepEqual(exportOptionsFor(saved, support), { quality: 80, bpp: null });
  assert.equal(withSupport({ format: 'avif', bpp: 12 }, support).bpp, 8);
  assert.equal(withSupport({ format: 'exr', bpp: 32 }, support).format, 'exr');
  assert.equal(withSupport(saved, null), saved);
});
