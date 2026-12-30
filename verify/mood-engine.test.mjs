// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Mood (Color Grading) through the page's own code on the real engine: the
// pad's center renders as Mood off, the wheels and HSL are left alone, the
// subject never moves while the pad, a color and the light do, and the look
// survives a reopen, an export and a paste. On the sample JPEG by default;
// MOOD_PHOTOS=<folder> runs every photo in it (a paste goes to the next one),
// and MOOD_OUT=<folder> keeps the renders and a metrics.json for a report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, readdirSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, basename } from 'node:path';
import { Session, runPaste, startEngine, stopEngine, request, root, commands } from './paste-fixture.mjs';

const { measureMood, measuredValues, forgetMood } = await import('../app/src/moodMeasure.ts');
const M = await import('../app/src/moodModel.ts');

const SIZE = 480;
const view = () => ({ width: SIZE, height: SIZE });
const OUT = process.env.MOOD_OUT || null;
const SOURCE = process.env.MOOD_PHOTOS || null;
const KINDS = new Set(['.arw', '.raf', '.orf', '.nef', '.cr2', '.cr3', '.dng', '.jpg']);

// the most any channel of any pixel moved, and the mean move
const apart = (a, b) => {
  let most = 0, sum = 0;
  for (let k = 0; k < a.length; k++) { if ((k & 3) === 3) continue; const d = Math.abs(a[k] - b[k]); most = Math.max(most, d); sum += d; }
  return { most, mean: sum / (a.length * 0.75) };
};
// mean luma inside and outside an ellipse given in 0..1 of the frame
const luma = (f, e) => {
  let si = 0, ni = 0, so = 0, no = 0;
  for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) {
    const o = (y * f.width + x) * 4, l = 0.2126 * f.pixels[o] + 0.7152 * f.pixels[o + 1] + 0.0722 * f.pixels[o + 2];
    const dx = (x / f.width - e.x) / e.rx, dy = (y / f.height - e.y) / e.ry;
    if (dx * dx + dy * dy < 0.6) { si += l; ni++; } else if (dx * dx + dy * dy > 1.6) { so += l; no++; }
  }
  return { inside: si / ni, outside: so / no };
};
const png = (f, path) => {
  if (!OUT) return;
  const raw = path + '.rgba';
  writeFileSync(raw, f.pixels);
  execFileSync('python3', ['-I', '-c', `import sys
from PIL import Image
Image.frombytes('RGBA', (${f.width}, ${f.height}), open(sys.argv[1], 'rb').read()).convert('RGB').save(sys.argv[2], quality=90)`, raw, path]);
  rmSync(raw);
};
// an exported PNG's pixels, scaled to the preview's size, as RGBA
const exported = (path, w, h) => {
  const raw = execFileSync('python3', ['-I', '-c', `import sys
from PIL import Image
sys.stdout.buffer.write(Image.open(sys.argv[1]).convert('RGBA').resize((${w}, ${h}), Image.BILINEAR).tobytes())`, path], { maxBuffer: 1 << 26 });
  return new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.length);
};

function photos(dir) {
  if (!SOURCE) {
    return ['one', 'two'].map((n) => { const p = join(dir, `${n}.jpg`); copyFileSync(join(root, 'app/sample/stairs-to-mountain.jpg'), p); return p; });
  }
  // copies: the photos given are never written to
  return readdirSync(SOURCE).filter((f) => KINDS.has(extname(f).toLowerCase())).sort().map((f) => {
    const p = join(dir, f); copyFileSync(join(SOURCE, f), p); return p;
  });
}

test('Mood on the real engine: center, wheels and HSL, subject, reopen, export and paste', { timeout: 3_600_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'immage-mood-'));
  const errors = [];
  startEngine(process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine'), join(dir, 'runtime'));
  const report = [];
  try {
    const paths = photos(dir);
    const images = [];
    for (const path of paths) images.push({ path, imgid: (await request({ cmd: 'open', path })).imgid });
    const open = async (i) => {
      // in the foreground, as the editor opens a photo: its renders send edits
      // without their masks, which is what Mood's light must survive
      const s = await Session.open(i.path, i.imgid, view, () => {}, (e) => errors.push(String(e)), false);
      await s.settled(); await s.loadInstances(); return s;
    };
    for (let n = 0; n < images.length; n++) {
      const i = images[n], name = basename(i.path, extname(i.path));
      const out = OUT && join(OUT, name);
      if (out) mkdirSync(out, { recursive: true });
      const row = { photo: name };
      report.push(row);
      try {
        const s = await open(i);
        s.endBaseline();
        // a look pasted here by the photo before is taken off first: Mood off is the reference
        if (s.masks.some((k) => k.name === M.MOOD_MASK)) s.deleteMask(M.MOOD_MASK);
        s.setMany(M.MOOD_IDS.map((id) => [id, M.moodNeutral(id)]));
        const settle = async () => { await s.settled(); assert.deepEqual(errors, [], name); };
        const shot = () => s.preview(SIZE, {});

        // the user's own wheels and HSL, set first
        const OWN = [['cg_shadows_hue', 200], ['cg_shadows_sat', 30], ['cg_highlights_hue', 40], ['cg_highlights_sat', 20], ['hsl_sat_blue', -30]];
        s.setMany(OWN); await settle();
        const held = async () => JSON.stringify((await request({ cmd: 'get', modules: {
          colorbalancergb: ['shadows_H', 'shadows_C', 'highlights_H', 'highlights_C'], colorequal: ['sat_blue'] } })).modules);
        const ownHeld = await held();
        const off = await shot();
        png(off, out && join(out, 'off.jpg'));

        // measured with Mood neutral; the center is Mood off, to the byte
        forgetMood(s);
        const m = await measureMood(s, false);
        assert.ok(m, `${name}: measured`);
        s.setMany(measuredValues(m)); await settle();
        const center = apart(off.pixels, (await shot()).pixels);
        row.center = center.most;
        assert.equal(center.most, 0, `${name}: the center renders as Mood off`);

        // the four corners, each a visible change (mood_y above 0 is Deep)
        row.corners = {};
        for (const [tag, x, y] of [['rich-airy', -100, -100], ['muted-airy', 100, -100], ['rich-deep', -100, 100], ['muted-deep', 100, 100], ['rich', -60, 0], ['muted', 60, 0], ['deep', 0, 60], ['airy', 0, -60]]) {
          s.setMany([[M.MOOD_X, x], [M.MOOD_Y, y]]); await settle();
          const f = await shot();
          row.corners[tag] = +apart(off.pixels, f.pixels).mean.toFixed(2);
          png(f, out && join(out, `${tag}.jpg`));
          assert.ok(row.corners[tag] > 0.5, `${name}: ${tag} changes the photo`);
        }

        // the subject, then everything else moves: the mask stays as it was
        const oval = { x: 0.5, y: 0.5, rx: 0.18, ry: 0.3 };
        s.setMany([[M.MOOD_X, 50], [M.MOOD_Y, -40]]); await settle();
        const unlit = await shot();
        s.addMask(M.MOOD_MASK, [{ type: 'ellipse', ...oval, angle: 0, feather: 0.15 }]);
        s.setMany([[M.MOOD_SUBJECT, 1], [M.MOOD_LIGHT, 60]]); await settle();
        const shapes = () => JSON.stringify(s.masks.find((k) => k.name === M.MOOD_MASK)?.shapes);
        const engineShapes = async () => JSON.stringify((await request({ cmd: 'masks' })).masks.find((k) => k.name === M.MOOD_MASK)?.shapes);
        const before = [shapes(), await engineShapes()];
        // the light and the darkening of the surroundings work through the subject's mask
        const linked = (await request({ cmd: 'instances' })).instances.filter((k) => k.op === 'exposure' && /^mood/.test(k.name));
        assert.ok(linked.length === 2 && linked.every((k) => k.masked), `${name}: the light is on the subject's mask ${JSON.stringify(linked.map((k) => [k.name, k.masked]))}`);
        const lit = await shot();
        png(lit, out && join(out, 'light.jpg'));
        const a = luma(unlit, oval), b = luma(lit, oval);
        row.light = { subject: +(b.inside - a.inside).toFixed(1), surround: +(b.outside - a.outside).toFixed(1) };
        assert.ok(b.inside - a.inside > b.outside - a.outside + 2, `${name}: the light favors the subject`);
        for (const move of [[[M.MOOD_X, -70]], [[M.MOOD_Y, 60]], [[M.strId(0), 60], [M.tintId(0), -30]], [[M.MOOD_LIGHT, 90]], [[M.MOOD_OWN, 0]]]) {
          s.setMany(move); await settle();
          assert.deepEqual([shapes(), await engineShapes()], before, `${name}: ${move[0][0]} leaves the subject where it was`);
        }
        assert.equal(await held(), ownHeld, `${name}: the wheels and HSL are as the user set them`);
        for (const [id, v] of OWN) assert.equal(s.values[id], v, `${name}: ${id}`);

        // reopen: the same values and the same picture
        const look = await shot();
        const kept = Object.fromEntries(M.MOOD_IDS.map((id) => [id, s.values[id]]));
        await s.close();
        const again = await open(i);
        // read back through the module's settings: the same to a few decimals
        for (const id of M.MOOD_IDS) {
          const got = again.values[id] ?? M.moodNeutral(id), want = kept[id] ?? M.moodNeutral(id);
          assert.ok(Math.abs(got - want) < 1e-3, `${name}: ${id} after reopening (${got}, ${want})`);
        }
        assert.ok(again.masks.some((k) => k.name === M.MOOD_MASK), `${name}: the subject after reopening`);
        const back = await again.preview(SIZE, {});
        png(back, out && join(out, 'reopened.jpg'));
        const reopened = apart(look.pixels, back.pixels);
        row.reopen = { most: reopened.most, mean: +reopened.mean.toFixed(3) };
        assert.ok(reopened.most <= 1, `${name}: reopened renders the same ${JSON.stringify(reopened)}`);

        // export: the file shows the look
        const file = join(dir, `${name}-export.png`);
        await again.close();
        await request({ cmd: 'export', imgid: i.imgid, out: file, format: 'png', bpp: 8, color_space: 'srgb', long_edge: SIZE });
        png(look, out && join(out, 'edit.jpg'));
        if (out) copyFileSync(file, join(out, 'export.png'));
        const ex = apart(look.pixels, exported(file, look.width, look.height));
        const exOff = apart(off.pixels, exported(file, look.width, look.height));
        row.export = { toEdit: +ex.mean.toFixed(2), toOff: +exOff.mean.toFixed(2) };
        // the export renders at another scale, so the lit subject's soft edge and
        // the scene-referred filters land a few levels apart; Mood off is far away
        assert.ok(ex.mean < 8 && ex.mean * 4 < exOff.mean, `${name}: the export matches the edit ${JSON.stringify(row.export)}`);

        // paste the look to the next photo: its own measurements, no subject
        const next = images[(n + 1) % images.length];
        if (next !== i) {
          const clip = Object.fromEntries(M.MOOD_IDS.filter((id) => !M.MEASURED_IDS.has(id)).map((id) => [id, kept[id] ?? M.moodNeutral(id)]));
          // the target keeps the subject it had, if any: none comes with the paste
          const was = await open(next);
          const own = [M.hasSubject(was.values), was.masks.some((k) => k.name === M.MOOD_MASK)];
          await was.close();
          const r = await runPaste([next], { values: clip }, () => {}, () => {});
          assert.equal(r.error, null, `${name}: paste`);
          const t = await open(next);
          assert.equal(t.values[M.MOOD_X], kept[M.MOOD_X], `${name}: pasted pad`);
          assert.deepEqual([M.hasSubject(t.values), t.masks.some((k) => k.name === M.MOOD_MASK)], own,
                           `${name}: the subject is not pasted, and the target's own is kept`);
          assert.ok(M.measured(t.values), `${name}: the target is measured`);
          row.pasteMeasured = t.values[M.MOOD_L50] !== kept[M.MOOD_L50] || n === 0 && !SOURCE;
          png(await t.preview(SIZE, {}), out && join(out, `pasted-onto-${basename(next.path, extname(next.path))}.jpg`));
          await t.close();
        }
      } catch (e) {
        // the next photos are still checked: every failure is listed at the end
        row.failed = e.message;
        errors.length = 0;
        await commands.closeImage().catch(() => {});
      }
      if (OUT) writeFileSync(join(OUT, 'metrics.json'), JSON.stringify(report, null, 1));
    }
    const failed = report.filter((r) => r.failed);
    assert.deepEqual(failed.map((r) => `${r.photo}: ${r.failed}`), []);
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

// an edit whose Mood record names a subject the photo no longer has the
// outline of (saved without it) opens with no subject: Pick subject is offered
// again, rather than a Light on subject that has nothing to light
test('Mood: a subject without its outline opens as not picked', { timeout: 600_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'immage-mood-lost-'));
  const errors = [];
  startEngine(process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine'), join(dir, 'runtime'));
  try {
    const path = join(dir, 'lost.jpg');
    copyFileSync(join(root, 'app/sample/stairs-to-mountain.jpg'), path);
    const { imgid } = await request({ cmd: 'open', path });
    const open = async () => {
      const s = await Session.open(path, imgid, view, () => {}, (e) => errors.push(String(e)), false);
      await s.settled(); await s.loadInstances(); return s;
    };
    const s = await open();
    s.endBaseline();
    s.setMany([[M.MOOD_X, 40]]);
    s.addMask(M.MOOD_MASK, [{ type: 'ellipse', x: 0.5, y: 0.5, rx: 0.2, ry: 0.3, angle: 0, feather: 0.15 }]);
    s.setMany([[M.MOOD_SUBJECT, 1], [M.MOOD_LIGHT, 60]]);
    await s.settled();
    // the outline goes and the record stays, as in an edit saved without it
    s.deleteMask(M.MOOD_MASK);
    await s.settled();
    assert.ok(M.hasSubject(s.values), 'the record still names the subject before reopening');
    await s.close();

    const again = await open();
    assert.deepEqual(errors, []);
    assert.equal(again.masks.some((k) => k.name === M.MOOD_MASK), false, 'no outline after reopening');
    assert.equal(M.hasSubject(again.values), false, 'the subject reads as not picked');
    assert.equal(M.subjectEv(again.values), 0, 'Light on subject lights nothing');
    assert.equal(again.values[M.MOOD_X], 40, 'the rest of the look is kept');
    await again.close();
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
