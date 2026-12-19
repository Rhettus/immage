// SPDX-License-Identifier: GPL-3.0-or-later
// Read-only text geometry checks for visible app panels. Real text-node
// rectangles catch labels drawn over one another; clipping is recorded
// separately because an intentional ellipsis is not the same defect.
import assert from 'node:assert/strict';
import { until } from './webdriver.mjs';

export async function assertLabelFormatting(t, scope, label) {
  // Opening a card or Preferences must not turn a transient animation frame
  // into a formatting failure. Measure the settled layout, not a moving one.
  await until(() => t.driver.observe(s => {
    const root = document.querySelector(s);
    return !!root && !document.getAnimations().some(a => a.playState === 'running' && a.effect?.target?.closest?.(s));
  }, scope), `${label}: formatting layout animations settle`, 10000);
  const result = await t.driver.observe(s => {
    const root = document.querySelector(s);
    if (!root) return { missing: true };
    const rootRect = root.getBoundingClientRect();
    const visible = element => {
      for (let e = element; e && e !== root.parentElement; e = e.parentElement) {
        if (e.hidden || e.getAttribute('aria-hidden') === 'true') return false;
        const style = getComputedStyle(e);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
        if (e === root) break;
      }
      return true;
    };
    const words = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const text = node.textContent.replace(/\s+/g, ' ').trim();
      if (!parent || !text || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(parent.tagName) || !visible(parent)) continue;
      const box = parent.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      // Clip to the text parent (including ellipsis) and to every scrolling
      // or overflow-clipping ancestor. Text below a scroll viewport is not
      // visible merely because its layout rectangle intersects the footer.
      const clip = { left: Math.max(box.left, rootRect.left), top: Math.max(box.top, rootRect.top),
        right: Math.min(box.right, rootRect.right), bottom: Math.min(box.bottom, rootRect.bottom) };
      for (let e = parent.parentElement; e && e !== root.parentElement; e = e.parentElement) {
        const style = getComputedStyle(e), r = e.getBoundingClientRect();
        const left = r.left + e.clientLeft, top = r.top + e.clientTop;
        const right = left + e.clientWidth, bottom = top + e.clientHeight;
        if (e === root || /^(auto|scroll|hidden|clip)$/.test(style.overflowX)) {
          clip.left = Math.max(clip.left, left); clip.right = Math.min(clip.right, right);
        }
        if (e === root || /^(auto|scroll|hidden|clip)$/.test(style.overflowY)) {
          clip.top = Math.max(clip.top, top); clip.bottom = Math.min(clip.bottom, bottom);
        }
        if (e === root) break;
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        const x = Math.max(rect.left, clip.left);
        const y = Math.max(rect.top, clip.top);
        const right = Math.min(rect.right, clip.right);
        const bottom = Math.min(rect.bottom, clip.bottom);
        if (right - x <= 0.5 || bottom - y <= 0.5) continue;
        words.push({ text: text.slice(0, 100), tag: parent.tagName, cls: typeof parent.className === 'string' ? parent.className.slice(0, 80) : '',
          x, y, w: right - x, h: bottom - y,
          clipped: rect.left < clip.left - 1 || rect.right > clip.right + 1 || rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1 });
      }
      range.detach();
    }
    const overlaps = [];
    for (let i = 0; i < words.length; i++) for (let j = i + 1; j < words.length; j++) {
      const a = words[i], b = words[j];
      const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      // A one-pixel shared edge is layout rounding, not overlapping glyphs.
      if (w > 1 && h > 1) overlaps.push({ a: { text: a.text, tag: a.tag, cls: a.cls }, b: { text: b.text, tag: b.tag, cls: b.cls },
        intersection: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y), w, h }, aRect: a, bRect: b });
    }
    const clipped = words.filter(w => w.clipped).map(w => ({ text: w.text, tag: w.tag, cls: w.cls, rect: { x: w.x, y: w.y, w: w.w, h: w.h } }));
    return { missing: false, textRects: words.length, overlaps, clipped };
  }, scope);
  assert(!result.missing, `${label}: formatting scope exists: ${scope}`);
  t.measure({ name: `${label}-formatting`, scope, textRects: result.textRects,
    overlaps: result.overlaps, clipped: result.clipped,
    note: 'Clipping is recorded separately; the assertion is for actual text-rectangle overlap.' });
  assert.equal(result.overlaps.length, 0,
    `${label}: ${result.overlaps.length} visible text-label overlap(s): ${JSON.stringify(result.overlaps.slice(0, 8))}`);
  return result;
}
