// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, reveal, assertSegmented } from './controls.mjs';
import { until } from './webdriver.mjs';

const clean = s => (s ?? '').replace(/\s+/g, ' ').trim();

// Read-only geometry. Range/TreeWalker are used only to observe rendered text;
// no application state, DOM property, event or Tauri API is changed.
export function observeSegmentedFit(selector, containerSelector) {
  // Everything used here must be inside this function: WebDriver serializes
  // the function source, not its Node module's closure.
  const rect = r => ({ x: r.x, y: r.y, width: r.width, height: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  const cleanText = s => (s ?? '').replace(/\s+/g, ' ').trim();
  const tray = document.querySelector(selector);
  if (!tray) return null;
  const box = e => rect(e.getBoundingClientRect());
  const trayRect = box(tray);
  const container = (containerSelector && document.querySelector(containerSelector)) || tray.parentElement;
  const containerRect = container ? box(container) : null;
  const style = e => {
    const s = getComputedStyle(e);
    return { display: s.display, visibility: s.visibility, overflowX: s.overflowX, overflowY: s.overflowY,
      whiteSpace: s.whiteSpace, overflowWrap: s.overflowWrap, textOverflow: s.textOverflow,
      flexWrap: s.flexWrap, direction: s.direction };
  };
  const outside = (r, b, tolerance = 1) => r.left < b.left - tolerance || r.right > b.right + tolerance
    || r.top < b.top - tolerance || r.bottom > b.bottom + tolerance;
  const buttons = [...tray.querySelectorAll(':scope > button')].map((b, index) => {
    const br = box(b), textRects = [];
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      const start = text.search(/\S/), end = text.replace(/\s+$/, '').length;
      if (start < 0 || end <= start) continue;
      const range = document.createRange();
      range.setStart(node, start); range.setEnd(node, end);
      for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0)
        textRects.push({ ...rect(r), text: cleanText(node.textContent).slice(0, 160),
          outsideButton: outside(r, br), outsideTray: outside(r, trayRect),
          outsideContainer: containerRect ? outside(r, containerRect) : false });
      range.detach();
    }
    return { index, value: b.dataset.value ?? null, id: b.id || null, label: cleanText(b.textContent),
      role: b.getAttribute('role'), active: b.classList.contains('active'),
      checked: b.getAttribute('aria-checked'), selected: b.getAttribute('aria-selected'), pressed: b.getAttribute('aria-pressed'),
      controls: b.getAttribute('aria-controls'), disabled: b.disabled, ariaDisabled: b.getAttribute('aria-disabled'),
      rect: br, clientWidth: b.clientWidth, scrollWidth: b.scrollWidth, clientHeight: b.clientHeight, scrollHeight: b.scrollHeight,
      css: style(b), textRects };
  });
  const overlaps = [];
  for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
    const a = buttons[i].rect, b = buttons[j].rect;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 1 && h > 1) overlaps.push({ a: i, b: j, width: w, height: h });
  }
  const textOverlaps = [];
  for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++)
    for (const a of buttons[i].textRects) for (const b of buttons[j].textRects) {
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 1 && h > 1) textOverlaps.push({ a: i, b: j, width: w, height: h, aText: a.text, bText: b.text });
    }
  const ids = buttons.map(b => b.id).filter(Boolean);
  const active = buttons.find(b => b.active);
  const activePanel = active?.controls ? document.getElementById(active.controls) : null;
  return {
    selector, containerSelector: containerSelector || null,
    tray: { rect: trayRect, clientWidth: tray.clientWidth, scrollWidth: tray.scrollWidth,
      clientHeight: tray.clientHeight, scrollHeight: tray.scrollHeight, css: style(tray),
      role: tray.getAttribute('role'), label: tray.getAttribute('aria-label'), labelledby: tray.getAttribute('aria-labelledby'),
      outsideContainer: containerRect ? outside(trayRect, containerRect) : false },
    container: containerRect ? { rect: containerRect, tag: container.tagName, className: String(container.className).slice(0, 120) } : null,
    buttons, overlaps, textOverlaps,
    duplicateIds: ids.filter((id, i) => ids.indexOf(id) !== i),
    activePanel: activePanel ? { id: activePanel.id, labelledby: activePanel.getAttribute('aria-labelledby'), role: activePanel.getAttribute('role') } : null,
  };
}

export function validateFit(observation, expectedLabels, role, label) {
  assert(observation, `${label}: tray is mounted`);
  const { tray, buttons } = observation;
  assert(buttons.length > 0, `${label}: at least one button is rendered`);
  if (expectedLabels) {
    assert.equal(buttons.length, expectedLabels.length, `${label}: option count`);
    assert.deepEqual(buttons.map(b => b.label), expectedLabels.map(clean), `${label}: catalog labels`);
  }
  assert(!tray.outsideContainer, `${label}: tray spills outside its container ${JSON.stringify(observation.container)}`);
  assert(tray.scrollWidth <= tray.clientWidth + 1, `${label}: tray horizontal overflow ${tray.scrollWidth}/${tray.clientWidth}`);
  assert(tray.scrollHeight <= tray.clientHeight + 1, `${label}: tray vertical overflow ${tray.scrollHeight}/${tray.clientHeight}`);
  assert.equal(observation.overlaps.length, 0, `${label}: buttons overlap ${JSON.stringify(observation.overlaps)}`);
  assert.equal(observation.textOverlaps.length, 0, `${label}: button text overlaps ${JSON.stringify(observation.textOverlaps)}`);
  for (const b of buttons) {
    assert(b.rect.width > 0 && b.rect.height > 0, `${label}: button ${b.index} has visible geometry`);
    assert(!b.disabled && b.ariaDisabled !== 'true', `${label}: button ${b.index} (${b.label}) is enabled`);
    assert(b.scrollWidth <= b.clientWidth + 1, `${label}: ${b.label} horizontal text overflow ${b.scrollWidth}/${b.clientWidth}`);
    assert(b.scrollHeight <= b.clientHeight + 1, `${label}: ${b.label} vertical text overflow ${b.scrollHeight}/${b.clientHeight}`);
    assert(!observation.tray.outsideContainer && !outsideButton(b.rect, tray.rect), `${label}: ${b.label} spills outside the tray`);
    for (const r of b.textRects) {
      assert(!r.outsideButton, `${label}: text ${r.text} spills outside button ${b.label}: ${JSON.stringify(r)}`);
      assert(!r.outsideTray, `${label}: text ${r.text} spills outside tray: ${JSON.stringify(r)}`);
      assert(!r.outsideContainer, `${label}: text ${r.text} spills outside container: ${JSON.stringify(r)}`);
    }
    const textLines = new Set(b.textRects.map(r => Math.round(r.top))).size;
    if (textLines > 1) assert(b.rect.width >= tray.rect.width - 2,
      `${label}: ${b.label} wraps inside a shared option instead of wrapping the whole row first`);
  }
  if (role === 'tablist') {
    assert(tray.label || tray.labelledby, `${label}: tablist has an accessible name`);
    assert.equal(observation.duplicateIds.length, 0, `${label}: tab IDs are unique`);
    for (const b of buttons) {
      assert(b.id, `${label}: tab ${b.label} has an ID`);
      assert(b.controls, `${label}: tab ${b.label} has aria-controls`);
    }
    const selected = buttons.find(b => b.active);
    assert(selected, `${label}: an active tab exists`);
    assert(observation.activePanel, `${label}: active tabpanel ${selected.controls} exists`);
    assert.equal(observation.activePanel.labelledby, selected.id, `${label}: tabpanel aria-labelledby matches the active tab`);
    assert.equal(observation.activePanel.role, 'tabpanel', `${label}: active panel has tabpanel semantics`);
  }
}

// Avoid a second implementation of rectangle containment in the assertion.
function outsideButton(a, b) {
  return a.left < b.left - 1 || a.right > b.right + 1 || a.top < b.top - 1 || a.bottom > b.bottom + 1;
}

export async function exerciseSegmentedFit(t, {
  id, selector, role = 'radiogroup', labels = null, container = null, evidence = true,
}) {
  const label = `${id} ${selector}`;
  try {
    await reveal(t, selector);
    await assertSegmented(t, selector, role);
    const initial = await t.driver.observe(s => document.querySelector(s)?.querySelector('button.active')?.dataset.value ?? null, selector);
    const count = await t.driver.observe(s => document.querySelectorAll(`${s} > button`).length, selector);
    assert(count > 0, `${label}: buttons exist`);
    if (labels) assert.equal(count, labels.length, `${label}: expected option count`);
    const states = [];
    for (let i = 0; i < count; i++) {
      await click(t, `${selector} > button:nth-child(${i + 1})`);
      await until(() => t.driver.observe((s, n) => document.querySelectorAll(`${s} > button`)[n]?.classList.contains('active'), selector, i),
        `${label}: option ${i} active`);
      await until(() => t.driver.observe(s => {
        const tray = document.querySelector(s);
        return !!tray && !document.getAnimations().some(a => a.playState === 'running' && a.effect?.target?.closest?.(s));
      }, selector), `${label}: option ${i} layout settled`);
      const observation = await t.driver.observe(observeSegmentedFit, selector, container);
      validateFit(observation, labels, role, `${label} option ${i}`);
      states.push(observation);
    }
    if (initial !== null) {
      const restored = await t.driver.observe((s, value) => {
        const b = [...document.querySelectorAll(`${s} > button`)].find(b => b.dataset.value === value);
        return b ? [...b.parentElement.children].indexOf(b) + 1 : 0;
      }, selector, initial);
      assert(restored > 0, `${label}: initial value ${initial} remains available`);
      await click(t, `${selector} > button:nth-child(${restored})`);
      await until(() => t.driver.observe((s, value) => document.querySelector(s)?.querySelector('button.active')?.dataset.value === value, selector, initial),
        `${label}: initial value restored`);
    }
    const result = { id, selector, role, status: 'pass', initial, states };
    t.measure({ name: `segmented-fit-${id}`, ...result });
    if (evidence) await t.evidence(`segmented-fit-${id}`);
    return result;
  } catch (error) {
    const observation = await t.driver.observe(observeSegmentedFit, selector, container).catch(() => null);
    t.measure({ name: `segmented-fit-${id}`, id, selector, role, status: 'fail', error: error.message, observation });
    await t.evidence(`segmented-fit-${id}-failure`).catch(() => {});
    throw error;
  }
}
