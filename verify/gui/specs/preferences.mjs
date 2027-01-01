// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { inspect, click, reveal } from '../support/controls.mjs';
import { choose } from '../support/scenario.mjs';
import { waitSettings } from '../support/settings.mjs';
import { startup } from './smoke.mjs';

async function modules(t) {
  await click(t, 'button[data-tour="prefs"]');
  const tab = await until(() => t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs-tabs button')].find(e => e.textContent.trim() === 'Modules');
    if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }), 'Modules tab');
  await t.driver.point(tab.x, tab.y);
  const defaultMode = await t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs button')].find(e => e.textContent.trim() === 'Default');
    const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await t.driver.point(defaultMode.x, defaultMode.y);
  await until(() => t.driver.observe(() => !document.querySelector('#module-prefs-global select, #module-prefs-masks select')), 'Default uses plain module names');
  assert(await t.driver.observe(() => !!document.querySelector('#module-prefs-global .pref-value, #module-prefs-masks .pref-value')), 'Default module names remain visible');
  const custom = await until(() => t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs button')].find(e => e.textContent.trim() === 'Custom');
    if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }), 'Custom mode');
  await t.driver.point(custom.x, custom.y);
}
async function scope(t, name) {
  const selector = `button[aria-controls="module-prefs-${name}"]`;
  const expanded = await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', selector);
  if (!expanded) await click(t, selector);
  await until(() => t.driver.observe(s => !!document.querySelector(s)?.closest('.collapse.open'), `#module-prefs-${name}`), `${name} module section open`);
}
async function selectIndex(t, selector, index) {
  const c = await reveal(t, selector);
  assert(!c.disabled, `${selector} enabled in Custom mode`);
  await t.driver.point(c.x, c.y);
  await t.driver.keys('\uE011', ...Array(index).fill('\uE015'), '\uE007'); // Home, Down, Enter
  await until(async () => (await t.driver.observe(inspect, selector))?.value === c.options[index].value, `${selector} option ${index}`);
}
export async function moduleOptions(t) {
  await modules(t);
  const results = [];
  for (const group of ['global', 'masks']) {
    await scope(t, group);
    const menus = await t.driver.observe(s => [...document.querySelectorAll(`${s} select`)].map(e => e.getAttribute('aria-label')), `#module-prefs-${group}`);
    assert(menus.length, `${group} module menus present`);
    for (const label of menus) {
      const selector = `select[aria-label=${JSON.stringify(label)}]`;
      const original = await t.driver.observe(inspect, selector);
      for (let i = 0; i < original.options.length; i++) {
        if (original.options[i].disabled) continue;
        await selectIndex(t, selector, i);
        const chosen = await t.driver.observe(inspect, selector);
        assert(chosen.visible && chosen.hit, `${label} option remains readable and clickable`);
        results.push({ label, value: chosen.value, option: chosen.options[i].label, css: chosen.css });
        await t.evidence(`module-${group}-${menus.indexOf(label)}-${i}`);
      }
      await selectIndex(t, selector, original.options.findIndex(o => o.value === original.value));
    }
  }
  // faa19d7 / 9d956c7: deliberately choose different Contrast modules.
  await scope(t, 'global');
  const global = 'select[aria-label="Global Contrast"]', mask = 'select[aria-label="Masks Contrast"]';
  const g = await t.driver.observe(inspect, global);
  assert(g?.options.length > 1, 'Global Contrast has alternatives');
  await selectIndex(t, global, 0);
  await scope(t, 'masks');
  const m = await t.driver.observe(inspect, mask);
  const different = m.options.findIndex(o => o.value !== g.options[0].value);
  assert(different >= 0, 'Masks Contrast has an independent alternative');
  await selectIndex(t, mask, different);
  await t.evidence('independent-mask-contrast');
  // Reopen the sections to verify React/storage-backed choices survive folding.
  await scope(t, 'global');
  assert.equal((await t.driver.observe(inspect, global)).value, g.options[0].value);
  await scope(t, 'masks');
  assert.equal((await t.driver.observe(inspect, mask)).value, m.options[different].value);
  t.measure({ name: 'module-options', options: results, regression: ['faa19d7', '9d956c7'],
    limitation: 'Preference selection and independent scopes only; engine output for every module needs dedicated photo cases.' });
  await selectIndex(t, mask, m.options.findIndex(o => o.value === m.value));
  await scope(t, 'global');
  await selectIndex(t, global, g.options.findIndex(o => o.value === g.value));
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
}

// Help uses real pointer/keyboard input; inspection only reads DOM and geometry.
export async function preferencesHelp(t) {
  const { tabTo } = await import('../support/controls.mjs');
  await click(t, 'button[data-tour="prefs"]');
  const tab = await t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs-tabs button')].find(e => e.textContent.trim() === 'General');
    const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await t.driver.point(tab.x, tab.y);
  const selector = '[data-pref-label="Canvas"] .pref-help';
  const help = await reveal(t, selector);
  await t.driver.move(help.x, help.y);
  await until(() => t.driver.observe(() => !!document.querySelector('.pref-help-tip[role="tooltip"]')), 'hover help');
  const hover = await t.driver.observe(() => {
    const tip = document.querySelector('.pref-help-tip[role="tooltip"]');
    const r = tip.getBoundingClientRect();
    return { text: tip.textContent, contained: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
      hint: document.querySelector('[data-pref-label="Canvas"] .pref-hint').textContent };
  });
  assert(hover.contained, 'help fits within the webview');
  assert(hover.text.length > hover.hint.length, 'short visible copy retains full help');
  await t.evidence('preferences-hover-help');
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(() => !document.querySelector('.pref-help-tip[role="tooltip"]')), 'Escape dismisses help');
  assert(await t.driver.observe(() => !!document.querySelector('.prefs')), 'Escape leaves Preferences open');
  await t.driver.move(tab.x, tab.y);
  await tabTo(t, selector);
  await until(() => t.driver.observe(() => {
    const e = document.activeElement;
    return e?.getAttribute('aria-describedby') === document.querySelector('.pref-help-tip[role="tooltip"]')?.id;
  }), 'focused help is described by tooltip');
  await t.evidence('preferences-keyboard-help');
  await t.driver.keys('\uE004');
  await until(() => t.driver.observe(() => !document.querySelector('.pref-help-tip[role="tooltip"]')), 'blur dismisses help');
  // Smart search (CLIP) now lives first among the model cards inside AI models under General.
  const clipInAiModels = await t.driver.observe(() => {
    const cards = [...document.querySelectorAll('.prefs .ai-models section.pack[data-pack]')];
    const clip = document.querySelector('.prefs .ai-models section.pack[data-pref-card="local-search"][data-pack="clip"]');
    return {
      present: !!clip,
      first: cards[0] === clip,
      hasDownload: !!clip?.querySelector('.pack-acts button'),
    };
  });
  assert(clipInAiModels.present, 'Smart search (CLIP) pack card is inside AI models');
  assert(clipInAiModels.first, 'Smart search (CLIP) is listed first under AI models');
  assert(clipInAiModels.hasDownload, 'Smart search (CLIP) card has action button');

  // Converted rows on General use ? help instead of inline description paragraphs.
  const generalHelpRows = await t.driver.observe(() => ['Theme', 'Language', 'Confirm merging dragged sets', 'Let an assistant edit the open photo'].map(label => {
    const row = document.querySelector(`.prefs .pref-row[data-pref-label=${JSON.stringify(label)}]`);
    return { label, found: !!row, hasHelp: !!row?.querySelector('.pref-help'), inlineHint: row?.querySelector('.pref-hint')?.textContent?.trim() ?? null };
  }));
  for (const r of generalHelpRows) {
    assert(r.found && r.hasHelp && !r.inlineHint, `General row ${r.label} uses ? help without inline hint: ${JSON.stringify(r)}`);
  }

  // Immage Accelerator tab: toggle/field descriptions moved to ? help icons.
  const openTab = async (name) => {
    const btn = await reveal(t, '.prefs-tabs button', name);
    await t.driver.point(btn.x, btn.y);
  };
  await openTab('Immage Accelerator');
  await until(() => t.driver.observe(() => !!document.querySelector('.prefs .pref-row[data-pref-label="Sync thumbnails for offline browsing"]')), 'Accelerator tab loaded');
  const accelRows = await t.driver.observe(() => [
    'Sync thumbnails for offline browsing',
    'Share thumbnails of edited photos',
    'Render missing thumbnails while idle',
    'Connection code',
    'Folder on the server',
    'Folder on this computer',
  ].map(label => {
    const row = document.querySelector(`.prefs .pref-row[data-pref-label=${JSON.stringify(label)}]`);
    return { label, found: !!row, hasHelp: !!row?.querySelector('.pref-help'), inlineHint: row?.querySelector('.pref-hint')?.textContent?.trim() ?? null };
  }));
  for (const r of accelRows) {
    assert(r.found && r.hasHelp && !r.inlineHint, `Accelerator row ${r.label} uses ? help without inline hint: ${JSON.stringify(r)}`);
  }
  const accelHelpSel = '.prefs .pref-row[data-pref-label="Sync thumbnails for offline browsing"] .pref-help';
  const accelHelp = await reveal(t, accelHelpSel);
  await t.driver.move(accelHelp.x, accelHelp.y);
  await until(() => t.driver.observe(() => !!document.querySelector('.pref-help-tip[role="tooltip"]')), 'Accelerator hover help');
  const accelTip = await t.driver.observe(() => {
    const tip = document.querySelector('.pref-help-tip[role="tooltip"]');
    const r = tip.getBoundingClientRect();
    return { text: tip.textContent, contained: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
  });
  assert(accelTip.contained && accelTip.text.includes('Download available thumbnails'), `Accelerator help tip: ${JSON.stringify(accelTip)}`);
  await t.evidence('preferences-accelerator-help');
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(() => !document.querySelector('.pref-help-tip[role="tooltip"]')), 'Accelerator help dismissed');

  // Spot-check Immich, Faces, and Tethering tabs for ? help without inline paragraphs.
  for (const [tabName, labels] of [
    ['Immich', ['Use Immich', 'API key', 'Self-signed certificate']],
    ['Faces', ['People', 'Same person strictness', 'Scan thoroughness']],
    ['Tethering', ['Experimental tethering', 'OM connection']],
  ]) {
    await openTab(tabName);
    await until(() => t.driver.observe(l => !!document.querySelector(`.prefs .pref-row[data-pref-label=${JSON.stringify(l)}]`), labels[0]), `${tabName} tab loaded`);
    const rows = await t.driver.observe(ls => ls.map(label => {
      const row = document.querySelector(`.prefs .pref-row[data-pref-label=${JSON.stringify(label)}]`);
      return { label, found: !!row, hasHelp: !!row?.querySelector('.pref-help'), inlineHint: row?.querySelector('.pref-hint')?.textContent?.trim() ?? null };
    }), labels);
    for (const r of rows) {
      assert(r.found && r.hasHelp && !r.inlineHint, `${tabName} row ${r.label} uses ? help without inline hint: ${JSON.stringify(r)}`);
    }
  }

  const performance = await t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs-tabs button')].find(e => e.textContent.trim() === 'Performance');
    const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await t.driver.point(performance.x, performance.y);
  await until(() => t.driver.observe(() => document.querySelector('.prefs .pref-card h4')?.textContent === 'GPU'), 'GPU section first in Performance');
  await click(t, '.prefs-foot button');
  t.measure({ name: 'preferences-help', coverage: ['short copy', 'hover help', 'focus help', 'tooltip bounds', 'Escape', 'blur', 'ARIA description', 'CLIP under AI models', 'Accelerator/Immich/Faces/Tethering ? help', 'GPU section first in Performance'] });
}

export async function preferencesSearch(t) {
  const searchInput = '.prefs-search input.field';
  await click(t, 'button[data-tour="prefs"]');
  await until(() => t.driver.observe(() => !!document.querySelector('.modal.prefs[role="dialog"]')), 'Preferences dialog opens');

  const inputInfo = await reveal(t, searchInput);
  assert.equal(
    await t.driver.observe(s => document.querySelector(s)?.getAttribute('placeholder'), searchInput),
    'Search preferences…',
  );

  // 1. Type "loupe" and verify matching result under Performance.
  await t.driver.point(inputInfo.x, inputInfo.y);
  await t.driver.keys(...'loupe');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'loupe', searchInput), 'search input holds loupe');

  const loupeResults = await until(() => t.driver.observe(() => {
    const box = document.querySelector('.prefs-search-results');
    if (!box) return null;
    const groups = [...box.querySelectorAll('.prefs-search-group')].map(g => ({
      title: g.querySelector('h3')?.textContent?.trim(),
      items: [...g.querySelectorAll('.prefs-search-item')].map(btn => ({
        label: btn.querySelector('.prefs-search-item-label')?.textContent?.trim(),
        card: btn.querySelector('.prefs-search-item-card')?.textContent?.trim(),
      })),
    }));
    return groups.length ? groups : null;
  }), 'search results for loupe');

  const perfGroup = loupeResults.find(g => g.title === 'Performance');
  assert(perfGroup, `expected Performance group in search results: ${JSON.stringify(loupeResults)}`);
  const loupeItem = perfGroup.items.find(i => i.label === 'Detail loupe');
  assert(loupeItem, `expected Detail loupe item under Performance: ${JSON.stringify(perfGroup)}`);
  await t.evidence('preferences-search-loupe');

  // 2. Click the Detail loupe result and verify tab switch, search clear, Advanced expansion, and visible target row.
  const itemPos = await until(() => t.driver.observe(() => {
    const group = [...document.querySelectorAll('.prefs-search-results .prefs-search-group')]
      .find(g => g.querySelector('h3')?.textContent?.trim() === 'Performance');
    const target = group && [...group.querySelectorAll('.prefs-search-item')]
      .find(b => b.querySelector('.prefs-search-item-label')?.textContent?.trim() === 'Detail loupe');
    if (!target) return null;
    const r = target.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return (hit === target || target.contains(hit)) ? { x, y } : null;
  }), 'Detail loupe search result button');
  await t.driver.point(itemPos.x, itemPos.y);

  await until(() => t.driver.observe(s => {
    const input = document.querySelector(s);
    const results = document.querySelector('.prefs-search-results');
    const tab = document.querySelector('#prefs-tab-performance');
    const fold = document.querySelector('button[data-pref-fold="performance-advanced"]');
    return input?.value === ''
      && !results
      && tab?.getAttribute('aria-selected') === 'true'
      && fold?.getAttribute('aria-expanded') === 'true';
  }, searchInput), 'search cleared, Performance tab active, and Advanced expanded');

  const detailRow = await until(async () => {
    const c = await t.driver.observe(inspect, '[data-pref-label="Detail loupe"]');
    return c?.visible ? c : null;
  }, 'Detail loupe row visible after smooth scroll');
  await t.evidence('preferences-search-detail-loupe');

  // 3. Type an unmatched query and verify empty state.
  const boxAgain = await reveal(t, searchInput);
  await t.driver.point(boxAgain.x, boxAgain.y);
  await t.driver.keys(...'zzzznonexistent');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'zzzznonexistent', searchInput), 'search input holds zzzznonexistent');
  const emptyText = await until(() => t.driver.observe(() => {
    const el = document.querySelector('.prefs-search-empty');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.display !== 'none'
      ? el.textContent?.trim()
      : null;
  }), 'no matching preferences empty state');
  assert.equal(emptyText, 'No matching preferences.');
  await t.evidence('preferences-search-empty');

  // 4. First Escape clears the search while keeping Preferences open; second Escape closes Preferences.
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(s => {
    const input = document.querySelector(s);
    const empty = document.querySelector('.prefs-search-empty');
    const modal = document.querySelector('.modal.prefs[role="dialog"]');
    return !!modal && input?.value === '' && !empty;
  }, searchInput), 'first Escape clears search and keeps Preferences open');
  await t.evidence('preferences-search-escape-clear');

  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(() => !document.querySelector('.modal.prefs[role="dialog"]')), 'second Escape closes Preferences');

  t.measure({
    name: 'preferences-search',
    detailRowBounds: detailRow.bounds,
    coverage: [
      'open Preferences',
      'search matching result',
      'jump to Performance > Previews > Advanced > Detail loupe',
      'unmatched empty state',
      'first Escape clears search',
      'second Escape closes Preferences',
    ],
  });
}

// The window's size on every tab: inside the app, the sidebar and footer whole, no card wider than its pane.
export async function preferencesSize(t, language = 'en') {
  await click(t, 'button[data-tour="prefs"]');
  await until(() => t.driver.observe(() => !!document.querySelector('.modal.prefs .prefs-tab-list button')), 'Preferences open');
  const count = await t.driver.observe(() => document.querySelectorAll('.prefs-tab-list button').length);
  assert(count >= 9, `every tab listed (${count})`);
  const tabs = [];
  for (let i = 0; i < count; i++) {
    const at = await t.driver.observe(i => {
      const r = document.querySelectorAll('.prefs-tab-list button')[i].getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, i);
    await t.driver.point(at.x, at.y);
    await until(() => t.driver.observe(i => document.querySelectorAll('.prefs-tab-list button')[i].classList.contains('on')
      && !!document.querySelector('.prefs-scroll')?.childElementCount, i), `tab ${i} shown`);
    const m = await t.driver.observe(i => {
      const box = e => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
      const q = s => document.querySelector(`.modal.prefs ${s}`), scroll = q('.prefs-scroll');
      return { tab: document.querySelectorAll('.prefs-tab-list button')[i].textContent.trim(), view: { width: innerWidth, height: innerHeight },
        dialog: box(document.querySelector('.modal.prefs')), sidebar: box(q('.prefs-tabs')), list: box(q('.prefs-tab-list')), about: box(q('.prefs-about')), foot: box(q('.prefs-foot')),
        wide: !!q(':is([data-pref-card="dxo-pureraw"], [data-pref-card="custom"])'),
        clippedTabs: [...document.querySelectorAll('.prefs-tab-list button')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent.trim()),
        overflowX: scroll.scrollWidth - scroll.clientWidth };
    }, i);
    // every selector shown: each label inside its own button, each tray inside its row
    m.selectors = await t.driver.observe(() => [...document.querySelectorAll('.prefs-scroll .segmented')].filter(e => e.getBoundingClientRect().width > 0).map(e => {
      const tray = e.getBoundingClientRect(), row = (e.closest('.pref-control') ?? e.parentElement).getBoundingClientRect();
      return { name: e.getAttribute('aria-label'), labels: [...e.querySelectorAll('button')].map(b => b.textContent.trim()),
        outside: tray.left < row.left - 1 || tray.right > row.right + 1,
        cut: [...e.querySelectorAll('button')].filter(b => {
          const range = document.createRange(); range.selectNodeContents(b);
          const r = range.getBoundingClientRect(), box = b.getBoundingClientRect();
          return r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1;
        }).map(b => b.textContent.trim()) };
    }));
    await t.evidence(`preferences-size-${language}-${i}`);
    const width = Math.min(m.wide ? 950 : 860, m.view.width - 32), height = Math.min(640, m.view.height * 0.86);
    assert(Math.abs(m.dialog.width - width) <= 1 && Math.abs(m.dialog.height - height) <= 1, `${m.tab}: ${m.dialog.width}x${m.dialog.height}, expected ${width}x${height}`);
    assert(m.dialog.left >= 0 && m.dialog.top >= 0 && m.dialog.right <= m.view.width && m.dialog.bottom <= m.view.height, `${m.tab}: inside the app window`);
    assert(m.list.bottom <= m.about.top + 1 && m.about.bottom <= m.sidebar.bottom + 1, `${m.tab}: tabs and version do not overlap`);
    assert(m.foot.bottom <= m.dialog.bottom + 1, `${m.tab}: footer whole`);
    assert.deepEqual(m.clippedTabs, [], `${m.tab}: tab names fit`);
    assert(m.overflowX <= 1, `${m.tab}: no sideways scrolling (${m.overflowX}px)`);
    assert.deepEqual(m.selectors.filter(s => s.cut.length || s.outside), [], `${m.tab}: selector labels whole`);
    tabs.push(m);
  }
  assert(tabs.some(m => m.selectors.length), 'selectors were measured');
  t.measure({ name: 'preferences-size', language, tabs });
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
}

// The same checks in the other languages, whose labels are longer.
export async function preferencesLanguages(t) {
  for (const code of ['de', 'es', 'fr', 'it', 'ja', 'pt', 'en']) {
    await click(t, 'button[data-tour="prefs"]');
    await until(() => t.driver.observe(() => !!document.querySelector('[data-pref-label="Language"] select')), 'Language preference');
    await choose(t, '[data-pref-label="Language"] select', code);
    await waitSettings(t, `language ${code}`, m => m['immage.language'] === code);
    await click(t, '.prefs-foot button');
    await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
    await t.restart();
    await startup(t);
    assert.equal(await t.driver.observe(() => document.documentElement.lang), code, `interface in ${code}`);
    if (code !== 'en') await preferencesSize(t, code); // en: only put back
  }
}
