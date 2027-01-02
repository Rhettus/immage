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

// pure rotation preview: when ashift has no perspective, shear or aspect
// stretch, changing Rotate is a 2D turn + uniform scale around the image
// center, so a drag can preview on the existing canvas in the compositor
export const canFastRotate = (v: Record<string, number | undefined>): boolean =>
  (v.tf_vertical ?? 0) === 0 && (v.tf_horizontal ?? 0) === 0
  && (v.tf_shear ?? 0) === 0 && (v.tf_aspect ?? 0) === 0
  && (v.tf_base_v ?? 0) === 0 && (v.tf_base_h ?? 0) === 0 && (v.tf_base_s ?? 0) === 0;

// linear fraction of a w x h rectangle that fits inside the same rectangle
// turned by angleDeg while keeping its aspect ratio (matches autoCrop for
// pure rotation)
export function inscribedScale(angleDeg: number, w: number, h: number): number {
  if (!(w > 0) || !(h > 0)) return 1;
  const a = (Math.abs(angleDeg) * Math.PI) / 180;
  const aspect = Math.max(w / h, h / w);
  return 1 / (Math.cos(a) + aspect * Math.sin(a));
}

// relative scale of the shown canvas when turning from startTotalDeg to
// currentTotalDeg. constrained rotation zooms in to fill the fixed frame;
// unconstrained rotation shrinks to keep the rotated corners inside the fit room
export function rotatePreviewScale(
  startTotalDeg: number, currentTotalDeg: number,
  w: number, h: number, constrain: boolean,
  fitW = 0, fitH = 0,
): number {
  if (!(w > 0) || !(h > 0)) return 1;
  if (constrain) return inscribedScale(startTotalDeg, w, h) / inscribedScale(currentTotalDeg, w, h);
  if (!(fitW > 0) || !(fitH > 0)) return 1;
  const fitAt = (deg: number) => {
    const a = (Math.abs(deg) * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    return Math.min(1, fitW / (w * c + h * s), fitH / (w * s + h * c));
  };
  const z0 = fitAt(startTotalDeg);
  return z0 > 0 ? fitAt(currentTotalDeg) / z0 : 1;
}

// compositor transform that turns and scales a placed canvas around (cx, cy)
export function rotateCanvasTransform(
  tx: number, ty: number, sk: number,
  cx: number, cy: number, deltaDeg: number, scale: number,
): string {
  return `translate(${cx}px, ${cy}px) rotate(${deltaDeg}deg) scale(${scale}) translate(${tx - cx}px, ${ty - cy}px) scale(${sk})`;
}
