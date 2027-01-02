// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// maskReading.ts off the page's thread: the masks maskScene.ts asks about,
// read against the source photo's scene
import { readAll, type ReadJob } from "./maskReading";
const worker = self as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage: (value: unknown) => void };
worker.onmessage = ({ data }: MessageEvent<ReadJob>) => {
  try { worker.postMessage({ results: readAll(data) }); }
  catch (e) { worker.postMessage({ error: String(e) }); }
};
