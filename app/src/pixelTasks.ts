// SPDX-License-Identifier: GPL-3.0-or-later
import { clippingPixels, computeHistogram, type ClipMode, type Histogram, type ClipShow } from "./histogram";

export type PixelTask = { kind: "histogram" | "clipping"; pixels: Uint8ClampedArray<ArrayBuffer>;
  width: number; height: number; show?: ClipShow; clipMode?: ClipMode };
export type PixelResult = Histogram | Uint8ClampedArray<ArrayBuffer>;
export function runPixelTask(task: PixelTask): PixelResult {
  if (task.kind === "histogram") return computeHistogram(task.pixels, task.width, task.height);
  return clippingPixels(task.pixels, task.show, task.clipMode);
}
