import test from 'node:test';
import assert from 'node:assert/strict';
import { FINE_DRAG_SCALE, slowDragPosition } from '../app/src/sliderDrag.ts';

test('slowDragPosition moves at one tenth of track span and snaps to step', () => {
  // Full track width (200 px) across a 200-unit range moves 20 units at 0.1x.
  const bounds = { min: -100, max: 100, step: 1 };
  assert.equal(FINE_DRAG_SCALE, 0.1);
  assert.equal(slowDragPosition(0, 0, 200, bounds), 0);
  assert.equal(slowDragPosition(0, 200, 200, bounds), 20);
  assert.equal(slowDragPosition(10, -100, 200, bounds), 0);
});

test('slowDragPosition clamps to [min, max] and respects fractional steps', () => {
  const bounds = { min: -5, max: 5, step: 0.05 };
  assert.equal(slowDragPosition(4.9, 200, 100, bounds), 5);
  assert.equal(slowDragPosition(-4.9, -200, 100, bounds), -5);
  // 50 px on a 100 px track of span 10 => delta = 0.5 at 0.1x
  assert.ok(Math.abs(slowDragPosition(0, 50, 100, bounds) - 0.5) < 1e-9);
});

test('slowDragPosition mirrors horizontal direction in RTL', () => {
  const bounds = { min: 0, max: 100, step: 1 };
  assert.equal(slowDragPosition(50, -100, 100, bounds, true), 60);
  assert.equal(slowDragPosition(50, 100, 100, bounds, true), 40);
});

test('slowDragPosition returns origin on degenerate width, span, or non-finite dx', () => {
  const bounds = { min: 0, max: 100, step: 1 };
  assert.equal(slowDragPosition(25, 50, 0, bounds), 25);
  assert.equal(slowDragPosition(25, 50, 100, { min: 10, max: 10, step: 1 }), 25);
  assert.equal(slowDragPosition(25, Number.NaN, 100, bounds), 25);
});
