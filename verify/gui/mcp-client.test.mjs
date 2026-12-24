// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The GUI cases' MCP client against a stand-in server: no Immage is started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { McpClient, shapeResult } from './support/mcp-client.mjs';

const SERVER = `
const rl = require('node:readline').createInterface({ input: process.stdin });
const out = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ id: m.id, result: { serverInfo: { name: 'fake' } } });
  else if (m.method === 'tools/call' && m.params.name === 'photo_info')
    out({ id: m.id, result: { isError: false, content: [{ type: 'text', text: 'Now editing.' }, { type: 'text', text: '{"mode":"window"}' }] } });
  else if (m.method === 'tools/call' && m.params.name === 'slow') globalThis.slow = m.id;
  else if (m.method === 'notifications/cancelled' && m.params.requestId === globalThis.slow)
    out({ id: globalThis.slow, result: { isError: true, content: [{ type: 'text', text: 'cancelled' }] } });
});
rl.on('close', () => process.exit(0));
`;
const fake = () => new McpClient(spawn(process.execPath, ['-e', SERVER], { stdio: ['pipe', 'pipe', 'pipe'] }));

test('shapeResult separates notes from the reply and parses JSON', () => {
  const r = shapeResult({ isError: false, content: [{ type: 'text', text: 'note' }, { type: 'text', text: '{"a":1}' }, { type: 'image', data: 'x' }] });
  assert.deepEqual(r.notes, ['note']);
  assert.deepEqual(r.json, { a: 1 });
  assert.equal(r.image.data, 'x');
  assert.equal(shapeResult({ isError: true, content: [{ type: 'text', text: 'plain' }] }).json, null);
  assert.equal(shapeResult(undefined).text, '');
});

test('a call, a cancelled call and the end of input', async () => {
  const c = fake();
  try {
    assert.equal((await c.initialize()).serverInfo.name, 'fake');
    const info = await c.call('photo_info');
    assert.equal(info.json.mode, 'window');
    assert.deepEqual(info.notes, ['Now editing.']);
    const slow = c.start('slow');
    slow.cancel();
    const r = await slow.done;
    assert(r.isError && r.text === 'cancelled' && r.ms >= 0);
  } finally {
    assert.equal((await c.close()).code, 0);
  }
});

test('a pending call fails when the server ends', async () => {
  const c = fake();
  await c.initialize();
  const slow = c.start('slow');
  c.child.kill('SIGKILL');
  await assert.rejects(slow.done, /ended/);
});
