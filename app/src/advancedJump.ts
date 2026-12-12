// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// Resolves Command/Ctrl+click targets from Simple sliders (global Adjustments
// and Masks) to already-present Advanced module cards.
import type { Instance } from "./commands";
import { LAYOUTS, shows } from "./advancedLayout";
import { TONE_MAPPER_OPS } from "./manifest";
import { isPinned } from "./hiddenModules";

export type GlobalJumpTarget = { group: string; op: string; priority: number };
export type MaskJumpTarget = { mask: string; op: string; priority: number };

// Modules that do one job and share a card: the photo shows the one that is
// on (or, with none on, the ones it has used), and the card's switch moves
// to another.
export const FAMILIES: { label: string; ops: string[] }[] = [
  { label: "tone mapper", ops: ["agx", "sigmoid", "filmicrgb", "basecurve"] },
];
export const familyOf = (op: string) => FAMILIES.find((f) => f.ops.includes(op));

export const maskOpKey = (i: Pick<Instance, "op" | "name" | "mask">) =>
  i.op + (i.mask && i.name.startsWith(`${i.mask}#`) ? i.name.slice(i.mask.length) : "");

export function resolveGlobalJump({
  moduleOp,
  preferredGroup,
  instances,
  cardsShown,
  pinned,
  toneMappable,
}: {
  moduleOp?: string;
  preferredGroup: string;
  instances: readonly Instance[];
  cardsShown: ReadonlySet<string>;
  pinned: ReadonlySet<string>;
  toneMappable: boolean;
}): GlobalJumpTarget | null {
  if (!moduleOp) return null;
  const [op, named] = moduleOp.split("#");
  const layout = (named ? LAYOUTS.find((l) => l.op === op && l.instance?.name === named) : undefined)
    ?? LAYOUTS.find((l) => l.op === op && l.group === preferredGroup && !l.instance)
    ?? LAYOUTS.find((l) => l.op === op && !l.instance);
  if (!layout) return null;

  const candidates = instances.filter((i) => i.owner === null && i.op === op && shows(layout, i));
  const instance = named
    ? candidates.find((i) => i.hand_edited && i.name === named)
    : candidates.find((i) => i.priority === 0) ?? candidates.find((i) => !i.hand_edited) ?? candidates[0];
  if (!instance) return null;

  const tmAllowed = (x: string) => !TONE_MAPPER_OPS.has(x) || toneMappable;
  const isShown = instance.enabled || instance.in_history || cardsShown.has(`${instance.op}#${instance.priority}`)
    || (instance.priority === 0 && !layout.instance && isPinned(pinned, layout.group, instance.op)
      && instance.switchable !== false && tmAllowed(instance.op));
  if (!isShown) return null;

  const family = familyOf(instance.op);
  if (family && !instance.enabled
    && instances.some((other) => other.owner === null && family.ops.includes(other.op) && other.enabled)) {
    return null;
  }

  return { group: layout.group, op: instance.op, priority: instance.priority };
}

export function resolveMaskJump({
  moduleOp,
  maskName,
  instances,
}: {
  moduleOp?: string;
  maskName?: string | null;
  instances: readonly Instance[];
}): MaskJumpTarget | null {
  if (!moduleOp || !maskName) return null;
  const instance = instances.find(
    (i) => i.owner === "mask" && i.mask === maskName && maskOpKey(i) === moduleOp,
  );
  if (!instance) return null;
  const layout = LAYOUTS.find((l) => l.op === instance.op && !l.instance)
    ?? LAYOUTS.find((l) => l.op === instance.op);
  if (!layout) return null;
  return { mask: maskName, op: instance.op, priority: instance.priority };
}
