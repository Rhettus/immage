// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The assistant's module tools (app/src/mcp/modules.ts) with an Advanced card
// open on the same module: reading or setting it must leave the card the
// settings it loaded, a curve's nodes included. Real engine; skips without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixture, open } from './paste-fixture.mjs';

const engine = process.env.IMMAGE_TEST_ENGINE || fileURLToPath(new URL('../build/bin/darktable-engine', import.meta.url));
const node = (k, axis) => `tonecurve[0][${k}].${axis}`;

test('get_module and set_module leave an open curve card its curve',
  { skip: !existsSync(engine) && 'the engine is not built' }, async () => {
  const { getModule, setModule } = await import('../app/src/mcp/modules.ts');
  await fixture(async ({ images }) => {
    const s = await open(images[1]);
    s.endBaseline();
    // what the Tone Curve card loads: more array elements than the tools take
    const fields = ['tonecurve_autoscale_ab', 'preserve_colors', 'tonecurve_nodes[0]', 'tonecurve_type[0]'];
    for (let k = 0; k < 20; k++) fields.push(node(k, 'x'), node(k, 'y'));
    await s.loadAdvanced('tonecurve', 0, fields);
    s.setFields('tonecurve', 0, { 'tonecurve_nodes[0]': 3, [node(0, 'x')]: 0, [node(0, 'y')]: 0,
      [node(1, 'x')]: 0.5, [node(1, 'y')]: 0.75, [node(2, 'x')]: 1, [node(2, 'y')]: 1 });
    await s.settled();
    const card = () => s.advanced.get('tonecurve#0');
    const curve = () => fields.map((f) => card().params[f]);
    const set = curve();
    assert.equal(card().params[node(1, 'y')], 0.75);

    const ctx = { s, step: () => s.settled(), mutate: (f) => f(), touched() {} };
    const read = await getModule(ctx, { op: 'tonecurve', all: true });
    assert.equal(read.params.preserve_colors, card().params.preserve_colors);
    assert.deepEqual(curve(), set, 'after get_module');

    await setModule(ctx, { op: 'tonecurve', params: { preserve_colors: 0 } });
    assert.equal(card().params.preserve_colors, 0);
    assert.deepEqual(curve().slice(2), set.slice(2), 'after set_module');
    await s.close();
  });
});
