// The live view's rotate and flip: a view-only transform of the frame and everything
// drawn on it. Captures are never changed. The choice is remembered in the settings store.
import settingsStore from "./settings";

export type ViewTransform = { turns: 0 | 1 | 2 | 3; flip: boolean };

export const IDENTITY: ViewTransform = { turns: 0, flip: false };
const KEY = "immage.liveViewTransform";

export const isIdentity = (v: ViewTransform) => v.turns === 0 && !v.flip;

export function loadTransform(): ViewTransform {
  try {
    const raw = JSON.parse(settingsStore.get(KEY) ?? "null");
    const turns = Number(raw?.turns);
    return { turns: (Number.isInteger(turns) && turns >= 0 && turns <= 3 ? turns : 0) as ViewTransform["turns"],
      flip: raw?.flip === true };
  } catch { return IDENTITY; }
}

export function saveTransform(v: ViewTransform) {
  settingsStore.set(KEY, JSON.stringify(v));
}

// The stage is laid out unrotated and then turned about its center, so a quarter
// turn swaps its width and height (the viewer is a size container: cqw / cqh).
// Physical left and top on purpose: the transform is physical too.
export function stageStyle(v: ViewTransform) {
  const swapped = v.turns % 2 === 1;
  return {
    inlineSize: swapped ? "100cqh" : "100cqw",
    blockSize: swapped ? "100cqw" : "100cqh",
    transform: `translate(-50%, -50%) scaleX(${v.flip ? -1 : 1}) rotate(${v.turns * 90}deg)`,
  };
}

// A screen position as an offset from the stage's center, in the stage's own
// (unrotated) axes: the inverse of the flip and turn above.
export function toStage(v: ViewTransform, cx: number, cy: number, px: number, py: number) {
  const dx = (px - cx) * (v.flip ? -1 : 1), dy = py - cy;
  const angle = v.turns * Math.PI / 2;
  const c = Math.round(Math.cos(angle)), s = Math.round(Math.sin(angle));
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}
