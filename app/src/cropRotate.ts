// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// turning the photo by dragging outside the crop frame: the angle math, pure
// so it can be tested. screen y runs down, so a growing pointer angle is
// clockwise, the way a growing Rotate turns the photo (straightenTarget in
// App.tsx takes a line that falls to the right back with a smaller Rotate)

export type Point = { x: number; y: number };
export type Turning = { angle: number; turned: number };  // the pointer's last angle, and the turn so far

export const FINE = 0.2;   // Shift's share of the pointer's turn
const NEAR = 8;            // px: this close to the center an angle means nothing

export const pointerAngle = (c: Point, p: Point) => (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;

export const startTurning = (c: Point, p: Point): Turning => ({ angle: pointerAngle(c, p), turned: 0 });

// the turn is added up move by move, so pressing or letting go of Shift
// changes only what follows, and the photo does not jump
export function turnTo(t: Turning, c: Point, p: Point, fine: boolean): Turning {
  if (Math.hypot(p.x - c.x, p.y - c.y) < NEAR) return t;
  const angle = pointerAngle(c, p);
  let by = angle - t.angle;
  by -= 360 * Math.round(by / 360);
  return { angle, turned: t.turned + by * (fine ? FINE : 1) };
}

// Rotate's value: the one at the press plus the turn, as the control steps
// and limits it
export function rotateValue(start: number, turned: number, c: { min: number; max: number; step: number }): number {
  const v = Math.round((start + turned) / c.step) * c.step;
  return +Math.min(c.max, Math.max(c.min, v)).toFixed(4);
}
