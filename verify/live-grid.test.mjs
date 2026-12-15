// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// LiveGrid.tsx: grid line positions per type.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { rolldown } = await import(require.resolve('rolldown'));
const bundle = await rolldown({ input: fileURLToPath(new URL('../app/src/LiveGrid.tsx', import.meta.url)),
  plugins: [{ name: 'stub', resolveId(id) { if (id === './settings' || id === 'react/jsx-runtime') return '\0' + id; },
    load(id) {
      if (id === '\0./settings') return 'export default { get() { return null; }, set() {} };';
      if (id === '\0react/jsx-runtime') return 'export const jsx = () => null, jsxs = jsx, Fragment = null;';
    } }] });
const { output } = await bundle.generate({ format: 'esm' });
await bundle.close();
const { gridLines, GRID_KINDS } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'));

test('line positions per grid type', () => {
  assert.deepEqual(gridLines('golden').vertical, [0.382, 0.618]);
  assert.deepEqual(gridLines('quarters').horizontal, [0.25, 0.5, 0.75]);
  assert.deepEqual(gridLines('center').vertical, [0.5]);
  assert.equal(gridLines('diagonals').diagonals, true);
  assert.equal(gridLines('thirds').diagonals, false);
  for (const kind of GRID_KINDS) assert.ok(gridLines(kind).vertical.every(f => f > 0 && f < 1));
});
