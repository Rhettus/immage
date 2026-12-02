// SPDX-License-Identifier: GPL-3.0-or-later
// Immage Accelerator connection codes (app/src/accelConnection.ts): the
// parser behind Preferences > Paste connection. Headless, no engine.
import test from 'node:test';
import assert from 'node:assert/strict';

const { parseConnectionCode } = await import('../app/src/accelConnection.ts');

test('parses a full connection code', () => {
  assert.deepEqual(
    parseConnectionCode('immage-accelerator:?url=http%3A%2F%2F192.168.1.20%3A8793&key=abcd1234&root=%2Fphotos'),
    { url: 'http://192.168.1.20:8793', key: 'abcd1234', root: '/photos' },
  );
});

test('tolerates surrounding whitespace', () => {
  assert.deepEqual(
    parseConnectionCode('\n  immage-accelerator:?url=https%3A%2F%2Fphotos.example.net%3A8793&key=k1&root=%2Fdata%2Fpix  \n'),
    { url: 'https://photos.example.net:8793', key: 'k1', root: '/data/pix' },
  );
});

test('defaults the server folder to /photos', () => {
  assert.equal(parseConnectionCode('immage-accelerator:?url=http%3A%2F%2Fnas%3A8793&key=k').root, '/photos');
  assert.equal(parseConnectionCode('immage-accelerator:?url=http%3A%2F%2Fnas%3A8793&key=k&root=').root, '/photos');
});

test('rejects a wrong prefix', () => {
  assert.equal(parseConnectionCode('morfphoto:?url=http%3A%2F%2Fnas%3A8793&key=k'), null);
  assert.equal(parseConnectionCode('url=http%3A%2F%2Fnas%3A8793&key=k'), null);
  assert.equal(parseConnectionCode(''), null);
});

test('rejects a missing or non-http(s) url', () => {
  assert.equal(parseConnectionCode('immage-accelerator:?key=k'), null);
  assert.equal(parseConnectionCode('immage-accelerator:?url=ftp%3A%2F%2Fnas%3A8793&key=k'), null);
  assert.equal(parseConnectionCode('immage-accelerator:?url=not%20a%20url&key=k'), null);
  assert.equal(parseConnectionCode('immage-accelerator:?url=http%3A%2F%2Fu%3Ap%40nas%3A8793&key=k'), null);
});

test('rejects an empty key', () => {
  assert.equal(parseConnectionCode('immage-accelerator:?url=http%3A%2F%2Fnas%3A8793'), null);
  assert.equal(parseConnectionCode('immage-accelerator:?url=http%3A%2F%2Fnas%3A8793&key=%20'), null);
});
