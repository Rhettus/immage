import { calculateJustifiedLayout, visibleRowRange } from "../src/justifiedLayout.ts";
import { filmGeometry, filmWindow } from "../src/filmWindow.ts";

for (const count of [1_000, 10_000, 50_000, 150_000]) {
  const photos = Array.from({ length: count }, (_, id) => ({
    id,
    aspectRatio: id % 17 === 0 ? 17 / 6 : id % 4 === 0 ? 0.72 : 1.25 + (id % 7) * 0.13,
  }));
  const before = process.memoryUsage();
  const started = performance.now();
  const layout = calculateJustifiedLayout(photos, {
    width: 1_400, targetHeight: 220, gapX: 8, gapY: 8, rowDecorationHeight: 20,
  });
  const elapsedMs = performance.now() - started;
  const after = process.memoryUsage();
  const heapDeltaMiB = (after.heapUsed - before.heapUsed) / (1024 * 1024);
  const arrayBufferDeltaMiB = (after.arrayBuffers - before.arrayBuffers) / (1024 * 1024);
  const range = visibleRowRange(layout, 12_000, 900, 2);
  let visibleItems = 0;
  if (range) for (let row = range[0]; row <= range[1]; row++) visibleItems += layout.rowCounts[row];
  const gridGeometry = filmGeometry(true, 220, 220, 8, 0, 0, 1_400);
  const gridHeapBefore = process.memoryUsage().heapUsed;
  const gridStarted = performance.now();
  const gridRange = filmWindow(gridGeometry, count, 12_000, 900, 2);
  const gridElapsedMs = performance.now() - gridStarted;
  const gridHeapDeltaMiB = (process.memoryUsage().heapUsed - gridHeapBefore) / (1024 * 1024);
  console.log(JSON.stringify({ photos: count, justified: { rows: layout.rowStarts.length,
    elapsedMs: Number(elapsedMs.toFixed(2)), heapDeltaMiB: Number(heapDeltaMiB.toFixed(2)),
    arrayBufferDeltaMiB: Number(arrayBufferDeltaMiB.toFixed(2)), visibleItems },
    grid: { cols: gridGeometry.cols, elapsedMs: Number(gridElapsedMs.toFixed(3)),
      heapDeltaMiB: Number(gridHeapDeltaMiB.toFixed(3)), visibleItems: gridRange.last - gridRange.first } }));
}
