// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

/** The longest mask name in UTF-8 bytes; the engine refuses a longer one (engine/masks.c, _MASK_NAME_BYTES). */
export const MASK_NAME_BYTES = 90;

/** The name cut to `limit` bytes, between characters. */
export function fitMaskName(name: string, limit = MASK_NAME_BYTES): string {
  let bytes = 0, out = "";
  for (const ch of name) {
    const c = ch.codePointAt(0)!;
    bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (bytes > limit) break;
    out += ch;
  }
  return out.trim();
}
