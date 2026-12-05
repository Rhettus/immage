// SPDX-License-Identifier: GPL-3.0-or-later

export function asksHowToEdit(
  handoff: string, selectedCount: number, targets: readonly { imgid: number; path: string }[],
): boolean {
  return handoff === "photocraft" && selectedCount === 1 && targets.length === 1
    && targets[0].imgid > 0 && /\.tiff?$/i.test(targets[0].path);
}
