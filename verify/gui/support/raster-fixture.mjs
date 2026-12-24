// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';

// The External raster masks card's Import button opens a native file dialog,
// which is outside the GUI suite's boundary. This has a separate headless
// engine, in its own folders, import a generated PNG into a copy of a photo and
// save it, which writes the XMP and .dtdata the app then opens the photo with.

const WIDTH = 64, HEIGHT = 48;
function gradientPng() {
  const chunk = (tag, data) => {
    const body = Buffer.concat([Buffer.from(tag, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(WIDTH, 0); head.writeUInt32BE(HEIGHT, 4); head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.from([0, ...Array.from({ length: WIDTH }, (_, x) => Array(3).fill(Math.round(x * 255 / (WIDTH - 1)))).flat()]);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(Array(HEIGHT).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

export async function prepareRasterFixture({ engine, work, photo }) {
  await mkdir(work, { recursive: true });
  const mask = join(work, 'gradient-mask.png');
  await writeFile(mask, gradientPng());
  const child = spawn(engine, ['--core', '--configdir', join(work, 'config'), '--cachedir', join(work, 'cache'),
    '--conf', 'opencl=false', '--conf', 'resourcelevel=0'],
  { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, XDG_DATA_HOME: join(work, 'data') } });
  let buf = ''; const waiting = [];
  child.stdout.on('data', d => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if ('tag' in r) continue;
      waiting.shift()?.(r);
    }
  });
  child.on('exit', () => { for (const w of waiting.splice(0)) w({ ok: false, error: 'engine exited' }); });
  const call = (req, ms = 120000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`${req.cmd}: no reply`)), ms);
    waiting.push(r => { clearTimeout(timer); r.ok ? resolve(r) : reject(Error(`${req.cmd}: ${r.error}`)); });
    child.stdin.write(JSON.stringify(req) + '\n');
  });
  try {
    await call({ cmd: 'open', path: photo });
    const imported = await call({ cmd: 'rasterfile_import', priority: 0, path: mask });
    await call({ cmd: 'save' });
    return { entry: imported.entry, width: imported.width, height: imported.height, bpc: imported.bpc };
  } finally {
    try { child.stdin.end(); } catch { /* already gone */ }
    setTimeout(() => child.kill(), 3000).unref();
  }
}
