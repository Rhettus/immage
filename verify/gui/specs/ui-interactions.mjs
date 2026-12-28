// SPDX-License-Identifier: GPL-3.0-or-later
// Focused visible-app coverage for the 0.52.0 UI interaction commits:
//   a8156d6f  SegmentedControl ARIA semantics (radiogroup/radio, tablist/tab,
//             roving tabindex, arrow-key navigation)
//   8c812b9c  Unified :focus-visible focus rings and 24px minimum hit targets
//   c7ff144b  Keyboard readout entry/reset on sliders (Enter/Space to edit,
//             Backspace/Delete to reset) and point-curve arrow/Shift/Delete
//             navigation
//   65a89a14  Clarified preset error copy ("Could not save or load presets: …")
//   609e8740  Shared modal focus trap (Tab/Shift+Tab) and focus restoration
//   59eaee72  Tooltip-first Escape: inner tooltips dismiss before the modal
//   b64120e5  Auto-fading job notices without an OK button (role="status")
//   4e27afe5  Distinct computed backgrounds for unselected/selected/active
//             thumbnails
//
// Note: Tab in the main window hides the side panels (App.tsx "hide-panels"),
// so main-window cases focus controls by clicking them; tabTo is used only
// inside modal dialogs (Preferences) where Tab is trapped by useDialogFocus.
//
// Cases that cannot be triggered deterministically on the current Linux
// WebKit fixture are marked with a clear Blocked reason and the exact central
// runner support needed is described in the case comment.
import assert from 'node:assert/strict';
import { chmod, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { click, reveal, inspect, openTool, tabTo } from '../support/controls.mjs';
import { Blocked, panel, textButton, expandSections } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto, settledReset } from './smoke.mjs';
import { assertLabelFormatting } from '../support/formatting.mjs';
import { inAdvanced, openCard } from '../support/cards.mjs';

// WebDriver key codes (W3C WebDriver spec, Table 2)
const ESC = '\uE00C', TAB = '\uE004', SHIFT = '\uE008', ENTER = '\uE007';
const ARROW_UP = '\uE013', ARROW_DOWN = '\uE015', ARROW_LEFT = '\uE012', ARROW_RIGHT = '\uE014';
const DELETE = '\uE017', BACKSPACE = '\uE003';

const has = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);

// Click a control to focus it without activating twice. Returns the click point.
async function focusByClick(t, selector) {
  const c = await reveal(t, selector);
  await t.driver.point(c.x, c.y);
  return c;
}

// ---------------------------------------------------------------------------
// a8156d6f: SegmentedControl ARIA semantics
//
// The Tone Curve panel in the Adjust tool exposes both semantic modes of the
// shared SegmentedControl: a tablist (Point/Parametric) and, in point mode, a
// radiogroup (RGB/R/G/B channel selector). Preferences > New Photos also has
// radiogroup segmented controls (e.g. Lens correction method).
// ---------------------------------------------------------------------------
export async function segmentedAria(t) {
  await openTool(t, 'adjust');
  const p = await panel(t, 'tonecurve');

  // --- tablist: Point / Parametric ---
  const tablist = `${p} .segmented.tabs[role="tablist"]`;
  await reveal(t, tablist);
  const tabs = await t.driver.observe(s => {
    const list = document.querySelector(s);
    return {
      role: list.getAttribute('role'),
      buttons: [...list.querySelectorAll('button')].map(b => ({
        role: b.getAttribute('role'),
        selected: b.getAttribute('aria-selected'),
        tabIndex: b.tabIndex,
        controls: b.getAttribute('aria-controls'),
        text: b.textContent.trim(),
        active: b.classList.contains('active'),
      })),
    };
  }, tablist);
  assert.equal(tabs.role, 'tablist', 'segmented tablist container has role="tablist"');
  assert(tabs.buttons.length >= 2, 'tablist has at least two tabs');
  for (const b of tabs.buttons) {
    assert.equal(b.role, 'tab', `tab "${b.text}" has role="tab"`);
    assert(b.controls, `tab "${b.text}" names the panel it controls via aria-controls`);
    assert(b.selected === 'true' || b.selected === 'false', `tab "${b.text}" exposes aria-selected`);
  }
  // roving tabindex: exactly one tab is in the tab order
  const tabbable = tabs.buttons.filter(b => b.tabIndex === 0);
  assert.equal(tabbable.length, 1, 'exactly one tab has tabIndex=0 (roving tabindex)');
  assert.equal(tabbable[0].selected, 'true', 'the tabbable tab is the selected one');
  await t.evidence('segmented-tablist-aria');

  // Arrow-key navigation on the tablist: click the selected tab to focus it,
  // press ArrowRight, and the next tab receives focus and becomes selected.
  const selectedTab = tabs.buttons.findIndex(b => b.selected === 'true');
  const nextTab = (selectedTab + 1) % tabs.buttons.length;
  await focusByClick(t, `${tablist} button:nth-of-type(${selectedTab + 1})`);
  await t.driver.keys(ARROW_RIGHT);
  await until(async () => {
    const state = await t.driver.observe(s => {
      const list = document.querySelector(s);
      const btns = [...list.querySelectorAll('button')];
      const focused = btns.indexOf(document.activeElement);
      return { focused, selected: btns.findIndex(b => b.getAttribute('aria-selected') === 'true') };
    }, tablist);
    return state.focused === nextTab && state.selected === nextTab && state;
  }, 'ArrowRight moves focus and selection to the next tab');
  await t.evidence('segmented-tablist-arrow');

  // --- radiogroup: channel selector (appears in point mode) ---
  // Ensure point mode is active so the channel radiogroup mounts.
  const pointTabIdx = await t.driver.observe(s => {
    const btns = [...document.querySelectorAll(`${s} button`)];
    return btns.findIndex(b => /point/i.test(b.textContent.trim()));
  }, tablist);
  const pointSelected = await t.driver.observe((s, idx) => {
    const btns = [...document.querySelectorAll(`${s} button`)];
    return btns[idx]?.getAttribute('aria-selected') === 'true';
  }, tablist, pointTabIdx);
  if (!pointSelected && pointTabIdx >= 0) {
    await click(t, `${tablist} button:nth-of-type(${pointTabIdx + 1})`);
    await until(() => has(t, `${p} .segmented.channels[role="radiogroup"]`), 'channel radiogroup appears in point mode');
  }

  const radiogroup = `${p} .segmented.channels[role="radiogroup"]`;
  if (await has(t, radiogroup)) {
    const radios = await t.driver.observe(s => {
      const group = document.querySelector(s);
      return {
        role: group.getAttribute('role'),
        label: group.getAttribute('aria-label'),
        buttons: [...group.querySelectorAll('button')].map(b => ({
          role: b.getAttribute('role'),
          checked: b.getAttribute('aria-checked'),
          tabIndex: b.tabIndex,
          text: b.textContent.trim(),
        })),
      };
    }, radiogroup);
    assert.equal(radios.role, 'radiogroup', 'channel selector container has role="radiogroup"');
    assert(radios.buttons.length >= 2, 'radiogroup has at least two radios');
    for (const b of radios.buttons) {
      assert.equal(b.role, 'radio', `radio "${b.text}" has role="radio"`);
      assert(b.checked === 'true' || b.checked === 'false', `radio "${b.text}" exposes aria-checked`);
    }
    const checked = radios.buttons.filter(b => b.checked === 'true');
    assert.equal(checked.length, 1, 'exactly one radio is checked');
    const tabbableRadios = radios.buttons.filter(b => b.tabIndex === 0);
    assert.equal(tabbableRadios.length, 1, 'exactly one radio has tabIndex=0 (roving tabindex)');
    assert.equal(tabbableRadios[0].checked, 'true', 'the tabbable radio is the checked one');
    await t.evidence('segmented-radiogroup-aria');

    // Arrow-key navigation on the radiogroup: click the checked radio to focus
    // it, then ArrowRight moves focus and checked state to the next radio.
    const checkedIdx = radios.buttons.findIndex(b => b.checked === 'true');
    const nextRadio = (checkedIdx + 1) % radios.buttons.length;
    await focusByClick(t, `${radiogroup} button:nth-of-type(${checkedIdx + 1})`);
    await t.driver.keys(ARROW_RIGHT);
    await until(async () => {
      const state = await t.driver.observe(s => {
        const group = document.querySelector(s);
        const btns = [...group.querySelectorAll('button')];
        return {
          focused: btns.indexOf(document.activeElement),
          checked: btns.findIndex(b => b.getAttribute('aria-checked') === 'true'),
        };
      }, radiogroup);
      return state.focused === nextRadio && state.checked === nextRadio && state;
    }, 'ArrowRight moves focus and checked state to the next radio');
    await t.evidence('segmented-radiogroup-arrow');

    // Restore the original channel selection
    await click(t, `${radiogroup} button:nth-of-type(${checkedIdx + 1})`);
  } else {
    t.measure({ name: 'segmented-radiogroup', status: 'skipped', reason: 'channel radiogroup not mounted (point mode unavailable for this fixture/module)' });
  }

  // --- Preferences radiogroup: Lens correction method (New Photos tab) ---
  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, '.prefs'), 'Preferences open');
  await textButton(t, '.prefs-tabs', 'New Photos');
  const lensMethod = '.prefs [data-pref-label="Lens correction method"] .segmented[role="radiogroup"]';
  if (await has(t, lensMethod)) {
    const state = await t.driver.observe(s => {
      const group = document.querySelector(s);
      return {
        role: group.getAttribute('role'),
        label: group.getAttribute('aria-label'),
        buttons: [...group.querySelectorAll('button')].map(b => ({
          role: b.getAttribute('role'),
          checked: b.getAttribute('aria-checked'),
          tabIndex: b.tabIndex,
        })),
      };
    }, lensMethod);
    assert.equal(state.role, 'radiogroup', 'Preferences lens method has role="radiogroup"');
    assert(state.label, 'Preferences radiogroup has an accessible name');
    for (const b of state.buttons) assert.equal(b.role, 'radio', 'each option has role="radio"');
    assert.equal(state.buttons.filter(b => b.checked === 'true').length, 1, 'exactly one option checked');
    assert.equal(state.buttons.filter(b => b.tabIndex === 0).length, 1, 'roving tabindex: one tabbable option');
    await t.evidence('segmented-prefs-radiogroup');
  } else {
    t.measure({ name: 'segmented-prefs-radiogroup', status: 'skipped', reason: 'Lens correction method segmented control not found in New Photos' });
  }
  // Close Preferences with Escape (also exercises the shared modal Escape path)
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');

  t.measure({ name: 'segmented-aria', coverage: ['tablist role', 'tab role', 'aria-selected', 'aria-controls', 'roving tabindex', 'arrow-key navigation', 'radiogroup role', 'radio role', 'aria-checked'] });
}

// ---------------------------------------------------------------------------
// 8c812b9c: Unified :focus-visible focus rings
//
// Tab inside the Preferences modal (where Tab is trapped by useDialogFocus)
// and verify the computed outline is a visible 2px solid ring in the theme's
// --focus color.
// ---------------------------------------------------------------------------
export async function focusRings(t) {
  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, '.prefs'), 'Preferences open');
  await textButton(t, '.prefs-tabs', 'General');

  // Tab into the dialog and find a :focus-visible element with an outline.
  let ring = null;
  for (let i = 0; i < 40 && !ring; i++) {
    await t.driver.keys(TAB);
    const info = await t.driver.observe(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      if (!el.matches(':focus-visible')) return null;
      return {
        tag: el.tagName,
        text: el.textContent?.trim().slice(0, 30),
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        outlineColor: s.outlineColor,
        outlineOffset: s.outlineOffset,
      };
    });
    if (info && info.outlineStyle === 'solid' && parseFloat(info.outlineWidth) >= 2) ring = info;
  }
  assert(ring, 'a :focus-visible control shows a solid outline of at least 2px after Tab navigation in the modal');
  assert.equal(ring.outlineStyle, 'solid', 'focus ring outline style is solid');
  assert(parseFloat(ring.outlineWidth) >= 2, `focus ring outline width >= 2px (got ${ring.outlineWidth})`);
  t.measure({ name: 'focus-ring', ...ring });
  await t.evidence('focus-ring-visible');

  // Verify the --focus custom property is defined.
  const focusVar = await t.driver.observe(() => {
    const root = getComputedStyle(document.documentElement);
    return root.getPropertyValue('--focus').trim();
  });
  assert(focusVar, 'the --focus theme token is defined');
  t.measure({ name: 'focus-token', value: focusVar });

  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');
  t.measure({ name: 'focus-rings', coverage: [':focus-visible outline', '2px solid ring', '--focus token'] });
}

// ---------------------------------------------------------------------------
// 8c812b9c: 24px minimum hit targets
//
// Small icon buttons (panel chevrons, close buttons, help buttons) must have
// a hit area of at least 24x24 CSS pixels.
// ---------------------------------------------------------------------------
async function measureHitTargets(t, scope, selector, label) {
  const targets = await t.driver.observe((rootSelector, targetSelector) => {
    const root = document.querySelector(rootSelector);
    if (!root) return [];
    return [...root.querySelectorAll(targetSelector)].filter(el => {
      const r = el.getBoundingClientRect(), style = getComputedStyle(el);
      if (r.width <= 0 || r.height <= 0 || style.visibility === 'hidden' || style.display === 'none') return false;
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return hit === el || el.contains(hit);
    }).map(el => {
      const r = el.getBoundingClientRect(), box = getComputedStyle(el);
      const radiusOf = style => {
        const radii = [style.borderTopLeftRadius, style.borderTopRightRadius,
          style.borderBottomRightRadius, style.borderBottomLeftRadius];
        return radii.every(v => /^[\d.]+px$/.test(v)) && radii.every(v => v === radii[0])
          ? parseFloat(radii[0]) : 0;
      };
      const rectOf = pseudo => {
        const s = getComputedStyle(el, pseudo);
        if (s.content === 'none' || s.position !== 'absolute') return null;
        const n = v => Number.isFinite(parseFloat(v)) ? parseFloat(v) : 0;
        const left = n(s.left), right = n(s.right), top = n(s.top), bottom = n(s.bottom);
        const borderLeft = n(box.borderLeftWidth), borderRight = n(box.borderRightWidth);
        const borderTop = n(box.borderTopWidth), borderBottom = n(box.borderBottomWidth);
        // An absolute pseudo-element uses the ancestor's padding box, inside
        // its borders, as the containing block. Negative insets move outwards
        // from that origin; do not mirror them across the border-box corner.
        const w = r.width - borderLeft - borderRight, h = r.height - borderTop - borderBottom;
        return { x: r.x + borderLeft + left, y: r.y + borderTop + top,
          w: w - left - right, h: h - top - bottom, radius: radiusOf(s),
          raw: { left: s.left, right: s.right, top: s.top, bottom: s.bottom, inset: s.inset,
            border: [box.borderTopWidth, box.borderRightWidth, box.borderBottomWidth, box.borderLeftWidth],
            containingBlock: 'padding-box' } };
      };
      const choices = [{ x: r.x, y: r.y, w: r.width, h: r.height, raw: null, radius: radiusOf(box) },
        rectOf('::before'), rectOf('::after')].filter(Boolean);
      const hit = choices.sort((a, b) => b.w * b.h - a.w * a.h)[0];
      // A rounded rectangle excludes points beyond its corner quarter-circles.
      // Record those samples as outsideShape; every sample inside still must hit.
      const radius = Math.min(hit.radius, hit.w / 2, hit.h / 2), points = [];
      for (const fx of [0, 0.5, 1]) for (const fy of [0, 0.5, 1]) {
        const x = hit.x + 1 + (hit.w - 2) * fx, y = hit.y + 1 + (hit.h - 2) * fy;
        const cx = fx === 0 ? hit.x + radius : hit.x + hit.w - radius;
        const cy = fy === 0 ? hit.y + radius : hit.y + hit.h - radius;
        const outsideShape = radius > 0 && fx !== 0.5 && fy !== 0.5
          && (x - cx) ** 2 + (y - cy) ** 2 > radius ** 2;
        const at = document.elementFromPoint(x, y);
        points.push({ x, y, hit: outsideShape ? null : at === el || el.contains(at),
          ...(outsideShape ? { outsideShape: true } : {}),
          tag: at?.tagName, cls: typeof at?.className === 'string' ? at.className : '' });
      }
      return { tag: el.tagName, cls: typeof el.className === 'string' ? el.className : '',
        text: el.textContent.trim().slice(0, 40), aria: el.getAttribute('aria-label'),
        visual: { x: r.x, y: r.y, w: r.width, h: r.height }, hit, points };
    });
  }, scope, selector);
  assert(targets.length > 0, `${label}: targeted controls are visible for ${selector}`);
  const failures = [];
  for (const target of targets) {
    if (target.hit.w < 23.5 || target.hit.h < 23.5 || target.points.some(p => p.hit === false)) failures.push(target);
  }
  t.measure({ name: label, selector, count: targets.length, targets, failures });
  assert.equal(failures.length, 0,
    `${label}: targeted hit areas are at least 24px and hit-test throughout their computed shapes: ${JSON.stringify(failures.slice(0, 4))}`);
  return targets;
}

export async function hitTargets(t) {
  await openTool(t, 'adjust');
  const p = await panel(t, 'basic');
  await assertLabelFormatting(t, p, 'hit-targets-basic');

  // 8c812b9c expands these specific small icons, not every visual control box.
  await measureHitTargets(t, 'body', '.histogram button.clip', 'hit-targets-histogram-clip');
  // A target at the scrollport's edge can have its expanded pseudo-area under
  // the footer. Bring the whole Basic panel into a settled position with real
  // wheel input so every module switch is measured fully visible, not skipped.
  const moduleSwitch = await reveal(t, `${p} .module-switch-btn`);
  const panelScroll = () => t.driver.observe(s => {
    const scroller = document.querySelector(s)?.closest('.panels');
    return scroller && { top: scroller.scrollTop, max: scroller.scrollHeight - scroller.clientHeight };
  }, p);
  const beforeScroll = await panelScroll();
  await t.driver.wheel(moduleSwitch.x, moduleSwitch.y, 240);
  let previousTop = null;
  const afterScroll = await until(async () => {
    const current = await panelScroll();
    if (!current || !beforeScroll || current.top <= beforeScroll.top) return null;
    const settled = previousTop !== null && current.top === previousTop;
    previousTop = current.top;
    return settled ? current : null;
  }, 'Basic panel scrolls the module switch targets into view and settles');
  t.measure({ name: 'hit-targets-module-switch-scroll', before: beforeScroll, after: afterScroll });
  await measureHitTargets(t, p, '.module-switch-btn', 'hit-targets-module-switch');

  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, '.prefs'), 'Preferences open');
  await textButton(t, '.prefs-tabs', 'General');
  await assertLabelFormatting(t, '.prefs', 'hit-targets-preferences');
  await measureHitTargets(t, '.prefs', '.pref-help', 'hit-targets-preferences-help');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');

  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'exposure');
    await measureHitTargets(t, card.sel, '.module-card-reset, .module-card-menu', 'hit-targets-advanced-card-actions');
    await assertLabelFormatting(t, card.sel, 'hit-targets-advanced-card');
  });
  await t.evidence('hit-targets-24px');
  t.measure({ name: 'hit-targets', coverage: ['histogram clip 24px', 'module switch 24px', 'Preferences help 24px',
    'Advanced card reset/menu 24px', 'computed pseudo-element geometry', 'hit-testing throughout each computed target shape',
    'visible text overlap checks', 'clipped text recorded separately'] });
}

// ---------------------------------------------------------------------------
// c7ff144b: Keyboard readout entry/reset on sliders
//
// The slider value readout (.value span) is now a focusable role="button"
// with tabIndex=0. Enter/Space opens the typed-value editor; Backspace/Delete
// resets to the neutral value. The range input itself also handles
// Backspace/Delete to reset and Enter to open the editor.
// ---------------------------------------------------------------------------
export async function keyboardReadout(t) {
  await openTool(t, 'adjust');
  const p = await panel(t, 'basic');
  await expandSections(t, p);

  const container = `${p} [data-control-id="exposure"]`;
  const readout = `${container} .value`;
  const range = `${container} input[type="range"]`;
  await reveal(t, readout);

  // The readout is a focusable button with an accessible name.
  const readoutState = await t.driver.observe(s => {
    const el = document.querySelector(s);
    return {
      role: el.getAttribute('role'),
      tabIndex: el.tabIndex,
      ariaLabel: el.getAttribute('aria-label'),
      text: el.textContent.trim(),
    };
  }, readout);
  assert.equal(readoutState.role, 'button', 'slider readout has role="button"');
  assert.equal(readoutState.tabIndex, 0, 'slider readout is in the tab order (tabIndex=0)');
  assert(readoutState.ariaLabel, 'slider readout has an aria-label naming the control and value');
  t.measure({ name: 'readout-aria', ...readoutState });
  await t.evidence('readout-focusable');

  const baseline = await settledPhoto(t);
  const initialValue = +(await t.driver.observe(inspect, range)).value;

  // --- Enter on the readout opens the typed-value editor ---
  // Click the readout to focus it (Tab would hide the main-window panels).
  await focusByClick(t, readout);
  await t.driver.keys(ENTER);
  await until(() => has(t, `${container} .value-edit`), 'Enter on readout opens the value editor');
  await t.evidence('readout-enter-editor');

  // Type a new value and confirm with Enter.
  await t.driver.keys(...'0.5', ENTER);
  await until(async () => {
    const v = +(await t.driver.observe(inspect, range)).value;
    return Math.abs(v - 0.5) < 0.01 && v;
  }, 'typed value 0.5 applied to Exposure');
  const edited = await settledPhoto(t);
  assert(edited.hash !== baseline.hash, 'typed Exposure value changes the rendered photo');
  t.measure({ name: 'readout-typed', value: 0.5, photoChanged: true });
  await t.evidence('readout-typed-value');

  // --- Delete on the readout resets to neutral ---
  await focusByClick(t, readout);
  await t.driver.keys(DELETE);
  await until(async () => {
    const v = +(await t.driver.observe(inspect, range)).value;
    // `|| null`, not `&& v`: the reset value is 0, and until() needs a truthy
    // return — `&& v` makes a successful reset to 0 wait forever
    return Math.abs(v - initialValue) < 0.001 || null;
  }, 'Delete on readout resets Exposure to its initial value');
  await settledReset(t, baseline, edited, 'readout-delete-reset');
  await t.evidence('readout-delete-reset');

  // --- Backspace on the range input also resets ---
  // First change the value via keyboard on the range.
  await click(t, range);
  await t.driver.keys(ARROW_RIGHT, ARROW_RIGHT, ARROW_RIGHT);
  await until(async () => {
    const v = +(await t.driver.observe(inspect, range)).value;
    return Math.abs(v - initialValue) > 0.001 && v;
  }, 'arrow keys change Exposure from the range input');
  await t.driver.keys(BACKSPACE);
  await until(async () => {
    const v = +(await t.driver.observe(inspect, range)).value;
    return Math.abs(v - initialValue) < 0.001 || null;
  }, 'Backspace on range input resets Exposure');
  await settledReset(t, baseline, null, 'range-backspace-reset');
  await t.evidence('range-backspace-reset');

  // --- Enter on the range input opens the typed-value editor ---
  await click(t, range);
  await t.driver.keys(ENTER);
  await until(() => has(t, `${container} .value-edit`), 'Enter on range input opens the value editor');
  await t.driver.keys(ESC); // cancel the editor without changes
  await until(async () => !await has(t, `${container} .value-edit`), 'Escape closes the value editor');
  await settledReset(t, baseline, null, 'range-enter-escape');
  await t.evidence('range-enter-editor');

  t.measure({ name: 'keyboard-readout', coverage: ['readout role=button', 'readout tabIndex=0', 'Enter opens editor', 'typed value applied', 'Delete resets readout', 'Backspace resets range', 'Enter on range opens editor', 'Escape cancels editor'] });
}

// ---------------------------------------------------------------------------
// c7ff144b: Point-curve arrow/Shift/Delete navigation
//
// PointCurve circles are now focusable role="slider" elements with
// aria-valuetext. Arrow keys move the focused point (0.02 step), Shift+arrow
// moves by a finer step (0.005), and Delete/Backspace removes a removable
// point.
// ---------------------------------------------------------------------------
export async function curveKeyboard(t) {
  await openTool(t, 'adjust');
  const p = await panel(t, 'tonecurve');

  // Switch to point mode via the tablist.
  const tablist = `${p} .segmented.tabs[role="tablist"]`;
  const pointTabIdx = await t.driver.observe(s => {
    const btns = [...document.querySelectorAll(`${s} button`)];
    return btns.findIndex(b => /point/i.test(b.textContent.trim()));
  }, tablist);
  assert(pointTabIdx >= 0, 'Tone Curve has a Point tab');
  const isPoint = await t.driver.observe((s, idx) => {
    const btns = [...document.querySelectorAll(`${s} button`)];
    return btns[idx]?.getAttribute('aria-selected') === 'true';
  }, tablist, pointTabIdx);
  if (!isPoint) {
    await click(t, `${tablist} button:nth-of-type(${pointTabIdx + 1})`);
    await until(() => has(t, `${p} svg.point-curve circle.pt[role="slider"]`), 'point curve circles mount in point mode');
  }

  const points = `${p} svg.point-curve circle.pt[role="slider"]`;
  // The default point curve is the linear diagonal, so both endpoints sit
  // exactly on the svg corners, half-clipped: their centers never hit-test and
  // no click can focus them. Reveal the graph itself; a middle point is added
  // below for the keyboard exercises (ArrowRight needs a non-pinned point,
  // which only a middle point is).
  const svg = await reveal(t, `${p} svg.point-curve`);

  // Verify the points expose slider semantics.
  const pointState = await t.driver.observe(s => {
    const circles = [...document.querySelectorAll(s)];
    return circles.map(c => ({
      role: c.getAttribute('role'),
      tabIndex: c.tabIndex,
      ariaLabel: c.getAttribute('aria-label'),
      valuetext: c.getAttribute('aria-valuetext'),
    }));
  }, points);
  assert(pointState.length >= 2, 'point curve has at least two points');
  for (const pt of pointState) {
    assert.equal(pt.role, 'slider', 'curve point has role="slider"');
    assert.equal(pt.tabIndex, 0, 'curve point is focusable (tabIndex=0)');
    assert(pt.ariaLabel, 'curve point has an aria-label');
    assert(pt.valuetext, 'curve point exposes aria-valuetext with its coordinates');
  }
  t.measure({ name: 'curve-point-aria', count: pointState.length, points: pointState });
  await t.evidence('curve-point-aria');

  const baseline = await settledPhoto(t);

  // Add a middle point by clicking the graph away from the endpoints
  // (PointCurve inserts a point where clicked; a click without pointer
  // movement leaves it there). The endpoints are pinned, so only a middle
  // point can move in x — the arrow-key exercises need one.
  const countBefore = pointState.length;
  const clickX = svg.bounds.x + svg.bounds.width * 0.25;
  const clickY = svg.bounds.y + svg.bounds.height * 0.25;
  await t.driver.point(clickX, clickY);
  const countAfterAdd = await until(async () => {
    const n = await t.driver.observe(s => document.querySelectorAll(s).length, points);
    return n > countBefore ? n : null;
  }, 'clicking the graph adds a point', 5000);

  // Focus the added point (the circle nearest the click). A click without
  // pointer movement focuses the circle without dragging it (the SVG's
  // pointerdown finds the nearest point and pointerup clears the drag).
  const midIdx = await t.driver.observe((s, fx, fy) => {
    const circles = [...document.querySelectorAll(s)];
    let best = -1, bestDist = Infinity;
    circles.forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const d = Math.hypot(r.x + r.width / 2 - fx, r.y + r.height / 2 - fy);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    return best;
  }, points, clickX, clickY);
  assert(midIdx >= 0, 'the added point is found');
  const midPoint = `${points}:nth-of-type(${midIdx + 1})`;
  await focusByClick(t, midPoint);

  // Verify the click focused the intended circle.
  const focusedIdx = await t.driver.observe(s => {
    const circles = [...document.querySelectorAll(s)];
    return circles.indexOf(document.activeElement);
  }, points);
  t.measure({ name: 'curve-focused-point', expected: midIdx, actual: focusedIdx });

  const readValuetext = () => t.driver.observe(s => {
    const el = document.querySelector(s);
    return el?.getAttribute('aria-valuetext') ?? null;
  }, midPoint);

  const before = await readValuetext();
  assert(before, 'focused point exposes aria-valuetext');

  // ArrowUp increases the y coordinate by 0.02 (2%).
  await t.driver.keys(ARROW_UP);
  const afterUp = await until(async () => {
    const v = await readValuetext();
    return v && v !== before ? v : null;
  }, 'ArrowUp changes the point aria-valuetext');
  t.measure({ name: 'curve-arrow-up', before, after: afterUp });
  await settledPhoto(t);
  await t.evidence('curve-arrow-up');

  // Shift+ArrowUp moves by the finer 0.005 step. aria-valuetext rounds to
  // whole percents, so a half-percent step does not always change it (the
  // point lands mid-bucket); the circle's cy attribute carries full
  // precision in the graph's 260 units, so assert the step there: ArrowUp
  // decreases cy by 0.005 * 260 = 1.3.
  const cyOf = () => t.driver.observe(s => {
    const el = document.querySelector(s);
    return el ? +el.getAttribute('cy') : null;
  }, midPoint);
  const cyBefore = await cyOf();
  assert(cyBefore !== null, 'the focused point exposes its cy attribute');
  await t.driver.chord(SHIFT, ARROW_UP);
  const cyAfter = await until(async () => {
    const v = await cyOf();
    return v !== null && Math.abs(v - cyBefore) > 0.01 ? v : null;
  }, 'Shift+ArrowUp moves the point by the finer step');
  assert(Math.abs((cyBefore - cyAfter) - 1.3) < 0.01,
    `Shift+ArrowUp moves y by the finer 0.005 step (cy ${cyBefore} -> ${cyAfter})`);
  const afterShift = await readValuetext();
  t.measure({ name: 'curve-shift-arrow', before: afterUp, after: afterShift, cyBefore, cyAfter });
  await t.evidence('curve-shift-arrow');

  // ArrowRight moves the x coordinate.
  await t.driver.keys(ARROW_RIGHT);
  const afterRight = await until(async () => {
    const v = await readValuetext();
    return v && v !== afterShift ? v : null;
  }, 'ArrowRight changes the point x coordinate');
  t.measure({ name: 'curve-arrow-right', before: afterShift, after: afterRight });
  await t.evidence('curve-arrow-right');

  // Restore the point to its original position by reversing the moves.
  await t.driver.keys(ARROW_LEFT);
  await t.driver.chord(SHIFT, ARROW_DOWN);
  await t.driver.keys(ARROW_DOWN);
  await until(async () => (await readValuetext()) === before, 'point returns to its original position');

  // --- Delete removes a removable (non-endpoint) point ---
  // The middle point added above is removable; the endpoints stay pinned.
  // Deleting it also returns the curve (and the photo) to the baseline.
  const stillFocused = await t.driver.observe(s => {
    const circles = [...document.querySelectorAll(s)];
    return circles.indexOf(document.activeElement);
  }, points);
  if (stillFocused !== midIdx) await focusByClick(t, midPoint);
  await t.driver.keys(DELETE);
  await until(async () => {
    const n = await t.driver.observe(s => document.querySelectorAll(s).length, points);
    return n === countBefore ? n : null;
  }, 'Delete removes the focused point');
  t.measure({ name: 'curve-delete-point', before: countAfterAdd, after: countBefore });
  await t.evidence('curve-delete-point');

  await settledReset(t, baseline, null, 'curve-keyboard-reset');
  await t.evidence('curve-keyboard-reset');

  // Return to parametric mode to leave the panel as found.
  const paramTabIdx = await t.driver.observe(s => {
    const btns = [...document.querySelectorAll(`${s} button`)];
    return btns.findIndex(b => /parametric/i.test(b.textContent.trim()));
  }, tablist);
  if (paramTabIdx >= 0) {
    const isParam = await t.driver.observe((s, idx) => {
      const btns = [...document.querySelectorAll(`${s} button`)];
      return btns[idx]?.getAttribute('aria-selected') === 'true';
    }, tablist, paramTabIdx);
    if (!isParam) await click(t, `${tablist} button:nth-of-type(${paramTabIdx + 1})`);
  }

  t.measure({ name: 'curve-keyboard', coverage: ['point role=slider', 'point tabIndex=0', 'aria-valuetext', 'ArrowUp/Down/Left/Right movement', 'Shift+arrow finer step', 'Delete removes point'] });
}

// ---------------------------------------------------------------------------
// 609e8740: Shared modal Tab/Shift+Tab trap and focus restoration
//
// Preferences uses the shared useDialogFocus hook. Tab and Shift+Tab cycle
// inside the dialog; Escape closes it and focus returns to the trigger.
// ---------------------------------------------------------------------------
export async function modalFocusTrap(t) {
  const trigger = 'button[data-tour="prefs"]';
  const dialog = '.modal.prefs[role="dialog"]';

  // Focus the trigger by keyboard so we know where focus should return.
  // The trigger is in the main window; click it to open Preferences, then
  // verify focus restoration after Escape.
  await click(t, trigger);
  await until(() => has(t, dialog), 'Preferences dialog opens');

  // ARIA roles on the shared modal.
  const aria = await t.driver.observe(s => {
    const el = document.querySelector(s);
    return {
      role: el.getAttribute('role'),
      ariaModal: el.getAttribute('aria-modal'),
      labelledby: el.getAttribute('aria-labelledby'),
    };
  }, dialog);
  assert.equal(aria.role, 'dialog', 'modal has role="dialog"');
  assert.equal(aria.ariaModal, 'true', 'modal has aria-modal="true"');
  assert(aria.labelledby, 'modal has aria-labelledby');
  t.measure({ name: 'modal-aria', ...aria });
  await t.evidence('modal-aria-roles');

  // Focus starts inside the dialog.
  const focusInside = t => t.driver.observe(d => {
    const box = document.querySelector(d);
    const a = document.activeElement;
    return { inside: !!box && box.contains(a), tag: a?.tagName, text: a?.textContent?.trim().slice(0, 30) };
  }, dialog);
  let f = await focusInside(t);
  assert(f.inside, `focus starts inside the dialog ${JSON.stringify(f)}`);

  // Tab cycles forward and never leaves the dialog.
  for (let i = 0; i < 15; i++) {
    await t.driver.keys(TAB);
    f = await focusInside(t);
    assert(f.inside, `Tab ${i + 1} stays inside the dialog ${JSON.stringify(f)}`);
  }
  await t.evidence('modal-tab-trap');

  // Shift+Tab cycles backward and never leaves the dialog.
  for (let i = 0; i < 15; i++) {
    await t.driver.chord(SHIFT, TAB);
    f = await focusInside(t);
    assert(f.inside, `Shift+Tab ${i + 1} stays inside the dialog ${JSON.stringify(f)}`);
  }
  await t.evidence('modal-shift-tab-trap');

  // Count focusable elements for the record.
  const extremes = await t.driver.observe(d => {
    const box = document.querySelector(d);
    const FOCUSABLE = ['a[href]', 'button:not(:disabled)', 'input:not(:disabled):not([type="hidden"])',
      'select:not(:disabled)', 'textarea:not(:disabled)', 'summary', '[tabindex]:not([tabindex="-1"])'].join(',');
    const items = [...box.querySelectorAll(FOCUSABLE)].filter(el => {
      if (el.getAttribute('aria-hidden') === 'true') return false;
      if (el.closest('[hidden]')) return false;
      return el.offsetParent !== null || getComputedStyle(el).position === 'fixed';
    });
    return { count: items.length, firstText: items[0]?.textContent?.trim().slice(0, 30), lastText: items[items.length - 1]?.textContent?.trim().slice(0, 30) };
  }, dialog);
  t.measure({ name: 'modal-focusable-count', ...extremes });
  assert(extremes.count > 2, 'dialog has multiple focusable elements for trap testing');

  // Escape closes the dialog and focus returns to the trigger.
  await t.driver.keys(ESC);
  await until(async () => !await has(t, dialog), 'Escape closes the Preferences dialog');
  const restored = await t.driver.observe(s => document.activeElement === document.querySelector(s), trigger);
  assert(restored, 'focus returns to the Preferences trigger button after Escape');
  await t.evidence('modal-focus-restored');

  t.measure({ name: 'modal-focus-trap', coverage: ['role=dialog', 'aria-modal=true', 'aria-labelledby', 'focus starts inside', 'Tab trap forward', 'Shift+Tab trap backward', 'Escape closes', 'focus restoration to trigger'] });
}

// ---------------------------------------------------------------------------
// 59eaee72: Tooltip-first Escape while the modal stays open
//
// PrefHelp tooltips in Preferences register a capture-phase Escape handler.
// When a tooltip is open, Escape dismisses the tooltip first; the modal stays
// open. A second Escape (with no tooltip) closes the modal.
// ---------------------------------------------------------------------------
export async function tooltipEscape(t) {
  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, '.prefs'), 'Preferences open');
  await textButton(t, '.prefs-tabs', 'General');

  // Find a PrefHelp "?" button and hover it to show the tooltip.
  const helpBtn = '.prefs .pref-help';
  const help = await reveal(t, helpBtn);
  await t.driver.move(help.x, help.y);
  await until(() => has(t, '.pref-help-tip[role="tooltip"]'), 'hover shows the help tooltip');
  await t.evidence('tooltip-visible');

  // Escape dismisses the tooltip but leaves Preferences open.
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.pref-help-tip[role="tooltip"]'), 'Escape dismisses the tooltip');
  assert(await has(t, '.prefs'), 'Preferences stays open after Escape dismissed the tooltip');
  await t.evidence('tooltip-escape-modal-stays');

  // Also verify via keyboard focus: Tab to the help button inside the modal,
  // tooltip shows on focus, Escape dismisses tooltip first.
  await tabTo(t, helpBtn, 400);
  await until(() => has(t, '.pref-help-tip[role="tooltip"]'), 'focus shows the help tooltip');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.pref-help-tip[role="tooltip"]'), 'Escape dismisses the focus tooltip');
  assert(await has(t, '.prefs'), 'Preferences stays open after Escape dismissed the focus tooltip');
  await t.evidence('tooltip-focus-escape');

  // A second Escape (no tooltip showing) closes the modal.
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.prefs'), 'second Escape closes Preferences');
  await t.evidence('tooltip-second-escape-closes');

  t.measure({ name: 'tooltip-escape', coverage: ['hover tooltip shows', 'Escape dismisses tooltip first', 'modal stays open', 'focus tooltip shows', 'Escape dismisses focus tooltip', 'second Escape closes modal'] });
}

// ---------------------------------------------------------------------------
// 4e27afe5: Distinct computed backgrounds for unselected/selected/active
// thumbnails
//
// CENTRAL RUNNER SUPPORT NEEDED: this case requires at least three photos in
// the fixture folder so that unselected, selected, and active thumbnail
// states can be observed simultaneously. Add to run.mjs (in the fixture
// copying section, near the photo-marks block at ~line 615):
//
//   if (selectedCases.includes('thumbnail-backgrounds')) {
//     const ext = extname(copiedFixture);
//     for (const name of ['thumb-bg-1', 'thumb-bg-2', 'thumb-bg-3'])
//       await copyFile(copiedFixture, join(fixtures, name + ext));
//   }
//
// Without additional fixtures only the active state of the single launch
// photo can be observed; the unselected and selected states require a second
// and third photo.
// ---------------------------------------------------------------------------
export async function thumbnailBackgrounds(t) {
  // Switch to grid view.
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');

  const tiles = '.filmstrip.grid .thumb[data-imgid]';
  await until(() => has(t, tiles), 'grid thumbnails are listed', 120000);

  const backgrounds = await t.driver.observe(s => {
    return [...document.querySelectorAll(s)].map(tile => {
      const style = getComputedStyle(tile);
      return {
        title: tile.title,
        classes: tile.className,
        isActive: tile.classList.contains('active'),
        isSelected: tile.classList.contains('selected'),
        background: style.backgroundColor,
        boxShadow: style.boxShadow,
      };
    });
  }, tiles);

  t.measure({ name: 'thumbnail-backgrounds', count: backgrounds.length, tiles: backgrounds });

  if (backgrounds.length < 2) {
    throw new Blocked(
      'thumbnail-backgrounds needs at least 3 fixture copies (thumb-bg-1..3) so unselected, ' +
      'selected, and active states coexist. Add the fixture-copy block described in the case ' +
      'comment to run.mjs. Currently only ' + backgrounds.length + ' thumbnail(s) visible.'
    );
  }

  const active = backgrounds.find(b => b.isActive);
  const selected = backgrounds.find(b => b.isSelected && !b.isActive);
  const unselected = backgrounds.find(b => !b.isActive && !b.isSelected);

  assert(active, 'an active (open) thumbnail is present');
  t.measure({ name: 'thumb-active-bg', background: active.background });

  if (selected && unselected) {
    // All three states present: verify distinct computed backgrounds.
    assert.notEqual(active.background, selected.background,
      `active (${active.background}) and selected (${selected.background}) backgrounds differ`);
    assert.notEqual(selected.background, unselected.background,
      `selected (${selected.background}) and unselected (${unselected.background}) backgrounds differ`);
    assert.notEqual(active.background, unselected.background,
      `active (${active.background}) and unselected (${unselected.background}) backgrounds differ`);
    // The selected thumbnail carries an inset box-shadow ring (4e27afe5).
    assert(selected.boxShadow && selected.boxShadow !== 'none',
      'selected thumbnail has an inset box-shadow ring');
    await t.evidence('thumbnail-three-backgrounds');
  } else {
    // Partial coverage: Ctrl+click a second thumbnail to create the selected state.
    const other = backgrounds.find(b => !b.isActive);
    if (other) {
      const sel = `${tiles}[title=${JSON.stringify(other.title)}] .thumb-image`;
      const img = await reveal(t, sel);
      // Ctrl+click (Cmd on Mac) adds the photo to the selection (Filmstrip.tsx
      // additive selection); batch-paste.mjs uses the same modifiedPoint path.
      const modifier = await t.driver.observe(() => /Mac/.test(navigator.userAgent) ? '\uE03D' : '\uE009');
      await t.driver.modifiedPoint(modifier, img.x, img.y);
      await pause(300);
      const after = await t.driver.observe(s => {
        return [...document.querySelectorAll(s)].map(tile => {
          const style = getComputedStyle(tile);
          return {
            title: tile.title,
            isActive: tile.classList.contains('active'),
            isSelected: tile.classList.contains('selected'),
            background: style.backgroundColor,
            boxShadow: style.boxShadow,
          };
        });
      }, tiles);
      t.measure({ name: 'thumbnail-after-ctrl-click', tiles: after });
      const nowSelected = after.find(b => b.isSelected && !b.isActive);
      const nowActive = after.find(b => b.isActive);
      if (nowSelected && nowActive) {
        assert.notEqual(nowActive.background, nowSelected.background,
          `active (${nowActive.background}) and selected (${nowSelected.background}) backgrounds differ after Ctrl+click`);
        assert(nowSelected.boxShadow && nowSelected.boxShadow !== 'none',
          'selected thumbnail has an inset box-shadow ring');
        await t.evidence('thumbnail-active-vs-selected');
      } else {
        throw new Blocked('could not create a selected (non-active) thumbnail state with Ctrl+click; needs 3+ fixture copies');
      }
    }
  }

  t.measure({ name: 'thumbnail-backgrounds-result', coverage: ['unselected background', 'selected background', 'active background', 'selected inset box-shadow', 'distinct computed colors'] });
}

// ---------------------------------------------------------------------------
// 65a89a14: Clarified preset error copy
//
// The case makes the isolated runtime directory read-only and creates a preset
// through the visible dialog, so savePresets() rejects and the clarified status
// ("Could not save or load presets: {error}") appears after startup. The
// directory is restored in finally. A startup load error is not used: its real
// 15 s notice can expire during the startup prerequisite before the case scans.
// ---------------------------------------------------------------------------
export async function presetErrorCopy(t) {
  const runtime = dirname(t.runtimeFile('presets.json'));
  await chmod(runtime, 0o555);
  try {
    // A real save through the visible New preset dialog fails while the
    // isolated runtime directory is read-only. Unlike a startup load error,
    // this notice cannot expire before the case starts looking for it.
    await click(t, '[data-panel="editing-presets"] button[aria-label="Manage presets…"]');
    await until(() => has(t, '.presets-panel .preset-tools button.tool'), 'the Presets panel with its preset tools');
    await click(t, '.presets-panel .preset-tools button.tool');
    await until(() => has(t, '.modal.new-preset'), 'the new preset dialog');
    await click(t, '.modal.new-preset input.field');
    await t.driver.keys(...'GUI preset save failure');
    await textButton(t, '.modal.new-preset .modal-foot', 'Create');
    await until(() => has(t, '.status.notice'), 'the preset save error status', 15000);
    const notice = await until(async () => {
      const n = await t.driver.observe(() => {
        const el = document.querySelector('.status.notice');
        return el && { text: el.textContent.trim(), cls: el.className };
      });
      return n?.text ? n : null;
    }, 'the preset error copy is visible');
    t.measure({ name: 'preset-error-copy', text: notice.text,
      coverage: ['real preset save failure', 'clarified error copy', 'old copy removed'] });
    assert(/could not save or load presets/i.test(notice.text),
      `preset error uses the clarified copy "Could not save or load presets: …" (got: "${notice.text}")`);
    assert(!/^presets:/i.test(notice.text), 'the old terse "presets: …" copy is gone');
    await t.evidence('preset-error-clarified-copy');
  } finally {
    await chmod(runtime, 0o755);
  }
}

// ---------------------------------------------------------------------------
// b64120e5: Auto-fading job notices without OK
//
// The case triggers a real one-photo export through the visible dialog.
// run.mjs seeds its destination in the isolated profile's saved export
// settings, so no native folder chooser is needed. The completed JobActivity
// summary is then followed through its real auto-fade timer.
//
// The Notice component (ActivityBar.tsx) auto-fades on its real timer:
// NOTICE_MS=15000 after the summary stamp last changed, then the "fading"
// class sets opacity:0 (CSS transition 0.4s), then FADE_MS=400 later onDone()
// removes the notice from the DOM. The pointer must not rest over the notice
// (pointerenter pauses the timer), so the case moves it to the viewer centre
// before waiting. The case waits on the real timer, bounded to ~20 s for the
// fade start and ~3 s for the removal; no test-only timer override is used.
// ---------------------------------------------------------------------------
export async function jobNotices(t) {
  const dialog = '.modal.export';
  const destination = `${dialog} [data-export-section="destination"]`;
  const folder = `${destination} select[data-export-field="folderMode"]`;
  const present = selector => t.driver.observe(s => !!document.querySelector(s), selector);

  // Trigger a real one-photo export through the visible dialog. run.mjs seeds
  // its destination in the isolated profile, so no native chooser is needed.
  await click(t, 'button[data-tour="export"]');
  await until(() => present(dialog), 'the export dialog');
  if (!await present(folder)) await click(t, `${destination} > .export-section-head`);
  await until(() => present(folder), 'the seeded custom destination');
  assert.equal(await t.driver.observe(s => document.querySelector(s)?.value, folder), 'custom',
    'the export uses the seeded custom destination');
  const exportButton = `${dialog} .modal-foot .btn.primary`;
  await until(() => t.driver.observe(s => document.querySelector(s)?.disabled === false, exportButton), 'Export enabled');
  await click(t, exportButton);

  // Keep the pointer away from the corner notice: hovering pauses its timer.
  const centre = await t.driver.observe(() => {
    const v = document.querySelector('main.viewer') ?? document.body;
    const r = v.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await t.driver.move(centre.x, centre.y);

  const readNotice = () => t.driver.observe(() => {
    const n = [...document.querySelectorAll('.notice.activity[role="status"]')]
      .find(n => /^Exported \d+ of \d+ to /.test(n.textContent.trim()));
    if (!n) return null;
    return { text: n.textContent.trim(), role: n.getAttribute('role'),
      buttons: [...n.querySelectorAll('button')].map(b => b.textContent.trim()),
      fading: n.classList.contains('fading'), opacity: getComputedStyle(n).opacity };
  });
  const tracked = await until(readNotice, 'the completed export job notice', 120000);
  const seenAt = Date.now();
  assert.equal(tracked.role, 'status', 'the completed job notice has role="status"');
  assert(!tracked.buttons.some(b => /^ok$/i.test(b)), `the job notice has no OK button: ${JSON.stringify(tracked.buttons)}`);
  assert(!tracked.fading, 'the new job notice has not started fading');
  t.measure({ name: 'job-notice-summary', text: tracked.text, buttons: tracked.buttons });
  await t.evidence('job-notice-no-ok');

  const dest = join(t.fixtureDir, 'job-notice-export');
  const files = (await readdir(dest)).filter(n => !n.endsWith('.part'));
  assert.equal(files.length, 1, `the real export wrote one finished file: ${files}`);
  assert((await stat(join(dest, files[0]))).size > 0, 'the exported file is not empty');

  const state = () => t.driver.observe(txt => {
    const n = [...document.querySelectorAll('.notice.activity[role="status"]')]
      .find(n => n.textContent.trim() === txt);
    if (!n) return { gone: true };
    return { gone: false, fading: n.classList.contains('fading'), opacity: getComputedStyle(n).opacity };
  }, tracked.text);

  // At 14 s after the first observation the real 15 s timer cannot have
  // fired, even allowing for the 200 ms observation poll. This is a lower
  // bound against an early fade, not a shortened or overridden timer.
  const earlyWait = 14000 - (Date.now() - seenAt);
  if (earlyWait > 0) await pause(earlyWait);
  const early = await state();
  assert(!early.gone && !early.fading, `the notice is still present and not fading before 15 s: ${JSON.stringify(early)}`);

  const fading = await until(async () => {
    const s = await state();
    return (s.gone || s.fading) && s;
  }, 'the real 15 s timer adds the fading class', 4000);
  const fadeObservedAt = Date.now();
  assert(!fading.gone && fading.fading, `the notice carries the fading class after 15 s: ${JSON.stringify(fading)}`);
  const fadeDelay = fadeObservedAt - seenAt;
  assert(fadeDelay >= 14000 && fadeDelay <= 17000,
    `the fading class follows the real 15 s timer (observed after ${fadeDelay} ms, allowing one 200 ms poll)`);

  // The class starts a 400 ms opacity transition and FADE_MS=400 removal
  // timer. 100 ms after detecting the class, even a one-poll-late detection
  // leaves the notice mounted; it must not disappear immediately.
  await pause(100);
  const during = await state();
  assert(!during.gone, 'the notice remains mounted during the 400 ms fade');
  const removed = await until(async () => (await state()).gone, 'the notice is removed after FADE_MS=400', 2500);
  assert(removed, 'the faded notice left the DOM');
  const totalElapsed = Date.now() - seenAt;
  assert(totalElapsed >= 14900 && totalElapsed <= 18000,
    `the real 15 s + 400 ms sequence completed in the expected window (observed ${totalElapsed} ms)`);
  await t.evidence('job-notice-removed');

  t.measure({ name: 'job-notice-fade', text: tracked.text,
    fadeStartAfterMs: fadeDelay, totalElapsedMs: totalElapsed,
    duringFade: during,
    expected: 'no fade before 15 s; fading class at NOTICE_MS=15000; opacity transition and DOM removal at +FADE_MS=400',
    coverage: ['real export job', 'role=status', 'no OK button', 'not early', 'real 15 s timer',
      '400 ms fade/removal', 'exported file on disk'] });
}
