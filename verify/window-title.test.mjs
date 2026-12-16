// The title strip and window title name the open photo in Edit, and the folder or search in the grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const W = await import('../app/src/windowTitle.ts');
const words = { photos: (n) => `${n} photos`, immich: 'Immich search' };
const at = (over) => W.titleParts({ grid: true, folder: null, photo: null, immich: false, count: 0, ...over }, words);

test('the grid names its folder by its full path, and how many photos it lists', () => {
  assert.deepEqual(at({ folder: '/mnt/nas/Photos/2026/Jan-NY/', count: 486 }), { main: '/mnt/nas/Photos/2026/Jan-NY', sub: '486 photos', path: '/mnt/nas/Photos/2026/Jan-NY/', isPath: true });
  assert.equal(at({ folder: 'C:\\Users\\me\\Pictures', count: 3 }).main, 'C:\\Users\\me\\Pictures');
  assert.equal(at({ folder: '/', count: 0 }).main, '/');
});

test('Edit names the open photo and its folder; the grid keeps naming the folder while a photo is open', () => {
  const photo = '/mnt/nas/Photos/2026/Jan-NY/_DSC1894.ARW';
  assert.deepEqual(at({ grid: false, folder: '/elsewhere', photo }), { main: '_DSC1894.ARW', sub: '/mnt/nas/Photos/2026/Jan-NY', path: photo, isPath: false });
  assert.equal(at({ grid: true, folder: '/mnt/nas/Photos/2026/Jan-NY', photo }).main, '/mnt/nas/Photos/2026/Jan-NY');
});

test('an Immich search is named as one, and with nothing open the strip says Immage alone', () => {
  assert.deepEqual(at({ immich: true, folder: '/x', count: 12 }), { main: 'Immich search', sub: '12 photos', path: null, isPath: false });
  assert.equal(at({}), null);
  assert.equal(W.windowTitle(null), 'Immage');
  assert.equal(W.windowTitle(at({ folder: '/a/Trip', count: 1 })), 'Trip — Immage');
});
