// SPDX-License-Identifier: GPL-3.0-or-later
import { statfs } from 'node:fs/promises';

// Read-only space evidence. Admission policy is deliberately separate: the
// directed run's authorization may override a guideline without hiding the
// actual counter or weakening the RAM/swap guards.
export async function diskSnapshot(path = '/') {
  const s = await statfs(path);
  const blockSize = Number(s.bsize);
  return {
    at: new Date().toISOString(), path,
    blockSize,
    blocks: Number(s.blocks),
    freeBlocks: Number(s.bfree),
    availableBlocks: Number(s.bavail),
    freeBytes: Number(s.bfree) * blockSize,
    availableBytes: Number(s.bavail) * blockSize,
  };
}
