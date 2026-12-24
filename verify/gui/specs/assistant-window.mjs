// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The assistant edits the open window (MCP phase C; assistantLive.ts, App.tsx's assistant bridge,
// assistant_window.rs, mcp_window.rs, AssistantPrefs.tsx and AssistantIndicator.tsx).
//
// suites.mjs says which cases passed a live run, and at which commit.
//
// How it works. The runner starts the test app as for every case: a copied fixture, an isolated profile
// (XDG_DATA_HOME and the other XDG folders below out/profile). The spec turns the Preferences switch on
// through the real controls, then starts `immage mcp` of the same binary with t.spawnMcp. That child gets the
// runner's own environment, so its runtime folder is the test profile's and the only window.json it can find
// is the test app's (the first connection asserts the photo_info path is the run's copied fixture). The spec
// talks MCP over its stdio (support/mcp-client.mjs) and asserts on what the user sees in the webview: the
// Exposure slider, History rows labelled "Assistant: ..." and "(stopped)", the toolbar indicator and the
// switch. User input (slider drags, undo, the grid key, Preferences) goes through WebDriver in the webview.
//
// Boundary. Only the test app's webview is driven; the MCP child is the assistant's side of the link, not UI
// input. Page JavaScript reads the DOM and canvas pixels, and decodes the render's JPEG in an off-screen
// canvas (assistant-render). The one window action is WebDriver's Minimize Window on the test window
// (assistant-hidden); a compositor that does not hide it blocks that case rather than widening the boundary.
//
// C6 selectors (AssistantPrefs.tsx, AssistantIndicator.tsx) are collected in UI below, so a change to that
// UI is a change in one place. The labels come from en.json, which the test app shows.
//
// Timing. Some cases act while a call is running (Auto tone). They wait until the assistant's own History row
// is on screen, then act, and retry up to three times if the call finished first; they are Blocked, not
// passed, when it always does.
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import en from '../../../app/src/locales/en.json' with { type: 'json' };
import { until, pause } from '../support/webdriver.mjs';
import * as read from '../support/observations.mjs';
import { Blocked, panel, textButton } from '../support/scenario.mjs';
import { openCard } from '../support/cards.mjs';
import { click, openTool, undoRedo } from '../support/controls.mjs';
import { readSetting, waitSetting } from '../support/settings.mjs';
import { McpClient } from '../support/mcp-client.mjs';
import { settledPhoto } from './smoke.mjs';
import { setMode } from './editing-mode.mjs';

const SWITCH_KEY = 'native.assistant-window';
const CLIENT = 'immage-gui-test';
const SECOND = 'assistant-second';
const ESC = '\uE00C';

// C6's UI, in one place
const UI = {
  switchRow: `[data-pref-label="${en['prefs.row.assistant']}"]`,
  switch: `[data-pref-label="${en['prefs.row.assistant']}"] .switch`,
  command: `.prefs input[aria-label="${en['prefs.row.assistant.command']}"]`,
  status: '.prefs .assistant-status',
  indicator: '.assistant-indicator > button.tool',
  spinner: '.assistant-indicator .assistant-spinner',
  menu: '.assistant-menu',
  turnOff: en['app.assistant.turnOff'],
  connectedLine: en['app.assistant.connected'].replace('{client}', CLIENT),
};

// History's labels, from the catalog
const ASSISTANT = en['fields.history.assistant'].replace('{step}', '');
const STOPPED = en['fields.history.assistantStopped'].replace(/^.*\{step\}/, '');
const AUTO_TONE = en['fields.history.assistantAutoTone'];
const assistantRow = r => r.text.startsWith(ASSISTANT);
const stoppedRow = r => assistantRow(r) && r.text.endsWith(STOPPED);

const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);

// ---------------------------------------------------------------- what the user sees

// History's rows, oldest first (the card lists the newest first); opens the card when it is folded
export async function historyRows(t) {
  if (!await has(t, '.panel.history .history-list')) {
    await click(t, '.panel.history > .panel-title');
    await until(() => has(t, '.panel.history .history-list'), 'the History list');
  }
  return t.driver.observe(() => [...document.querySelectorAll('.panel.history .history-list > li')].map(li => {
    const b = li.querySelector('button');
    return { text: (li.querySelector('.name')?.textContent ?? li.textContent).trim(),
      current: !!b?.classList.contains('current'), undone: !!b?.classList.contains('undone') };
  }).reverse());
}
const exposure = async t => (await t.driver.observe(read.exposure))?.value;
const indicatorShown = t => has(t, UI.indicator);

async function openPrefs(t) {
  if (!await has(t, '.prefs')) {
    await click(t, 'button[data-tour="prefs"]');
    await until(() => has(t, '.prefs'), 'Preferences');
  }
  await textButton(t, '.prefs-tabs', 'General');
  await until(() => has(t, UI.switch), 'the assistant switch in Preferences > General');
}
async function closePrefs(t) {
  if (!await has(t, '.prefs')) return;
  await click(t, '.prefs-foot button');
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');
}
const switchOn = t => t.driver.observe(s => document.querySelector(s)?.checked === true, UI.switch);

// the Preferences switch on, through the real control (the native setting is the proof it took)
export async function ensureOn(t) {
  if (await readSetting(t, SWITCH_KEY) === 'on') return;
  await openPrefs(t);
  await click(t, UI.switch);
  await waitSetting(t, SWITCH_KEY, v => v === 'on', 'the assistant switch stored as on');
  await until(async () => await switchOn(t) && await has(t, `${UI.status}:not(.warn)`), 'the switch on and the link serving');
  await t.evidence('assistant-switch-on');
  assert(await has(t, UI.command), 'the setup command field is shown');
  const command = await until(() => t.driver.observe(s => { const v = document.querySelector(s)?.value; return v && !v.includes('/path/to/') && v; }, UI.command),
    'the setup command names this Immage');
  assert(/^claude mcp add immage -- \S.*immage'? mcp$/.test(command), `the setup command runs this program (${command})`);
  await closePrefs(t);
}

// the editor on the first fixture, Adjust > Basic open, History open, a settled frame
export async function prepare(t) {
  await until(async () => { try { return await t.driver.guard(); } catch { return false; } }, 'the app window');
  if (await has(t, '.filmstrip.grid')) {
    await t.driver.keys('g');
    await until(async () => !await has(t, '.filmstrip.grid'), 'the editor again');
  }
  const active = () => t.driver.observe(() => document.querySelector('.filmstrip:not(.grid) .thumb.active')?.title ?? null);
  const name = await until(async () => await active(), 'an open photo', 30000);
  if (!name.startsWith(t.fixture.file.replace(/\.[^.]+$/, ''))) await openByName(t, t.fixture.file.replace(/\.[^.]+$/, ''));
  const photo = await settledPhoto(t);
  await panel(t, 'basic');
  await historyRows(t);
  return photo;
}

async function openByName(t, prefix) {
  const cell = await until(() => t.driver.observe(p => {
    const e = [...document.querySelectorAll('.filmstrip .thumb[data-imgid]')].find(c => c.title.startsWith(p));
    const r = e?.getBoundingClientRect();
    return r && r.width && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
      ? { x: r.x + r.width / 2, y: r.y + r.height / 2, title: e.title } : null;
  }, prefix), `filmstrip thumbnail ${prefix}`);
  await t.driver.point(cell.x, cell.y, 2);
  await until(() => t.driver.observe(a => document.querySelector('.filmstrip .thumb.active')?.title === a, cell.title), `${prefix} active`);
  return cell.title;
}

// a user drag on the Exposure slider, from where it is to `by` further along its track
async function userDragExposure(t, by) {
  const s = await until(async () => { const v = await t.driver.observe(read.exposure); return v?.visible && !v.disabled && v; }, 'the Exposure slider');
  const { x, y, width, height } = s.bounds, span = s.max - s.min;
  const at = value => ({ x: x + 8 + (width - 16) * (value - s.min) / span, y: y + height / 2 });
  const to = Math.min(s.max, Math.max(s.min, s.value + by));
  await t.driver.drag(at(s.value), at(to));
  return to;
}

// ---------------------------------------------------------------- the assistant

// an MCP client on `immage mcp` of this run's binary and profile; ended with the case
export async function withClient(t, run) {
  const client = new McpClient(t.spawnMcp(), { name: CLIENT, version: '1' });
  try {
    await client.initialize();
    return await run(client);
  } finally {
    const ended = await client.close();
    t.measure({ name: 'mcp-client-ended', ended, stderr: client.stderr.slice(-400) });
  }
}

// the first call: window mode, on this run's photo and nowhere else
export async function windowPhoto(t, c) {
  const info = await c.call('photo_info');
  t.measure({ name: 'first-call', notes: info.notes, json: info.json });
  assert(!info.isError && info.json, `photo_info answered (${info.text})`);
  assert.equal(info.json.mode, 'window', `photo_info says window mode (${JSON.stringify(info.notes)})`);
  assert.equal(info.json.open, true, 'a photo is open in the window');
  const fixtures = await realpath(t.fixtureDir);
  assert.equal(dirname(await realpath(info.json.path)), fixtures, `the photo is this run's copy (${info.json.path})`);
  return info;
}

// the steps that count: History's rows not undone. A new step drops the undone rows after them
const liveCount = async t => (await historyRows(t)).filter(r => !r.undone).length;

// a call is running when its own History row is on screen and it has not answered. 'finished' when it
// answered first (nothing to interrupt)
async function midCall(t, call, base) {
  let answered = false;
  call.done.then(() => { answered = true; }, () => { answered = true; });
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const fresh = (await historyRows(t)).slice(base);
    if (fresh.some(r => assistantRow(r) && !r.undone)) return answered ? 'finished' : 'running';
    if (answered) return 'finished';
    await pause(40);
  }
  return 'timeout';
}

// run an attempt up to three times: the photo is put back when the call finished before the user acted.
// rowsBefore counts the steps that stay, so `rows.slice(rowsBefore)` is what the call and the user added
async function interrupt(t, c, tool, args, act) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const rowsBefore = await liveCount(t);
    const valueBefore = await exposure(t);
    const call = c.start(tool, args);
    const state = await midCall(t, call, rowsBefore);
    t.measure({ name: 'mid-call', attempt, state });
    if (state === 'running') {
      await act();
      return { call, reply: await call.done, rowsBefore, valueBefore };
    }
    const reply = await call.done.catch(e => ({ isError: true, text: String(e), texts: [] }));
    t.measure({ name: 'finished-first', attempt, isError: reply.isError, text: reply.text.slice(0, 200) });
    for (let i = rowsBefore; i < await liveCount(t); i++) { await undoRedo(t, 'undo'); await pause(400); }
  }
  throw new Blocked('the assistant call finished before the user could act, three times: the case cannot interrupt it on this photo and machine');
}

// ---------------------------------------------------------------- cases

// 1. switch off: immage mcp stays headless and says so
export async function assistantOff(t) {
  await prepare(t);
  assert.notEqual(await readSetting(t, SWITCH_KEY), 'on', 'the assistant switch starts off in the test profile');
  assert(!await indicatorShown(t), 'no indicator while no assistant is connected');
  const env = t.mcpEnvironment();
  t.measure({ name: 'assistant-environment', env });
  assert(/\/profile\/data$/.test(env.XDG_DATA_HOME), 'the assistant runs with the test profile\'s data folder');
  const rows = await historyRows(t), value = await exposure(t);
  await withClient(t, async c => {
    const info = await c.call('photo_info');
    t.measure({ name: 'photo-info-off', notes: info.notes, text: info.text });
    assert(!info.isError && info.json, `photo_info answered (${info.text})`);
    assert.equal(info.json.mode, 'headless', 'headless while the switch is off');
    assert.equal(info.json.open, false, 'no private photo is open');
    assert(/not accepting an assistant/.test(info.notes.join(' ')), `a note says Immage is open but not accepting (${info.notes})`);
  });
  assert.equal(await exposure(t), value, 'the window\'s Exposure did not move');
  assert.equal((await historyRows(t)).length, rows.length, 'History did not change');
  assert(!await indicatorShown(t), 'no indicator appeared');
  await t.evidence('assistant-off');
}

// 2. switch on: set_adjustments moves the slider, adds one History step; Undo restores it
export async function assistantLive(t) {
  await prepare(t);
  await ensureOn(t);
  await panel(t, 'basic');
  const baseline = await settledPhoto(t);
  const start = await exposure(t), rows = await historyRows(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    await until(() => indicatorShown(t), 'the toolbar indicator while connected');
    await click(t, UI.indicator);
    await until(() => t.driver.observe((m, line) => document.querySelector(m)?.textContent.includes(line), UI.menu, UI.connectedLine), 'the indicator names the client');
    await t.evidence('assistant-indicator');
    await t.driver.keys(ESC);
    await until(async () => !await has(t, UI.menu), 'the indicator popover closed');

    const target = start + 1 > 4 ? start - 1 : start + 1;
    const set = await c.call('set_adjustments', { values: { exposure: target } });
    assert(!set.isError, `set_adjustments answered (${set.text})`);
    assert(set.json?.applied?.includes('exposure'), `exposure applied (${set.text})`);
    const moved = await until(async () => { const v = await exposure(t); return Math.abs(v - target) < .05 && v; }, `the Exposure slider at ${target}`);
    const edited = await settledPhoto(t, p => p.hash !== baseline.hash);
    const after = await historyRows(t);
    t.measure({ name: 'live-edit', start, moved, rows: after.slice(rows.length).map(r => r.text) });
    assert.equal(after.length, rows.length + 1, 'one new History step');
    assert(assistantRow(after.at(-1)) && !stoppedRow(after.at(-1)), `the step is labelled "${ASSISTANT}..." (${after.at(-1).text})`);
    await t.evidence('assistant-live');

    // Undo restores the slider and the picture; the step stays for redo
    await undoRedo(t, 'undo');
    await until(async () => Math.abs(await exposure(t) - start) < .05, 'Undo puts Exposure back');
    await settledPhoto(t, p => Math.abs(p.luma - baseline.luma) < Math.abs(p.luma - edited.luma));
    const undone = await historyRows(t);
    assert(undone.at(-1).undone && assistantRow(undone.at(-1)), 'the assistant step is undone, still listed for redo');
    // the assistant sees the user's undo
    const seen = await c.call('get_adjustments', { ids: ['exposure'] });
    assert(!seen.isError && Math.abs(seen.json.adjustments[0].value - start) < .05, `get_adjustments reads the undone value (${seen.text})`);
  });
}

// 3. a call that changes nothing adds no step and keeps redo
export async function assistantNoop(t) {
  await prepare(t);
  await ensureOn(t);
  const start = await exposure(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const target = start + 1 > 4 ? start - 1 : start + 1;
    assert(!(await c.call('set_adjustments', { values: { exposure: target } })).isError, 'the first edit');
    await until(async () => Math.abs(await exposure(t) - target) < .05, 'the edit shown');
    await undoRedo(t, 'undo');
    await until(async () => Math.abs(await exposure(t) - start) < .05, 'undone');
    const before = await historyRows(t);
    assert(before.at(-1).undone && assistantRow(before.at(-1)), 'a redo entry exists');

    const noop = await c.call('set_adjustments', { values: { exposure: start } });
    t.measure({ name: 'noop-reply', isError: noop.isError, text: noop.text.slice(0, 300) });
    assert(!noop.isError, `a value already set is not an error (${noop.text})`);
    await pause(800);
    assert.deepEqual(await historyRows(t), before, 'History is exactly as it was: no step, redo kept');
    assert.equal(await exposure(t), start, 'the slider did not move');
    await undoRedo(t, 'redo');
    await until(async () => Math.abs(await exposure(t) - target) < .05, 'Redo still brings the assistant\'s step back');
    await undoRedo(t, 'undo');
    await until(async () => Math.abs(await exposure(t) - start) < .05, 'undone again');
  });
}

// 4. the user moves a slider during a long call: it stops, the step says so, the reply says so
export async function assistantStopUser(t) {
  await prepare(t);
  await ensureOn(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    let userValue = null;
    const { reply, rowsBefore } = await interrupt(t, c, 'auto', { tool: 'tone' }, async () => { userValue = await userDragExposure(t, .4); });
    t.measure({ name: 'stopped-reply', text: reply.text });
    assert(reply.isError, 'the call did not complete');
    assert(/^Stopped: /.test(reply.text) && /user/i.test(reply.text), `the reply says it stopped because of the user (${reply.text})`);
    await pause(1500);
    const rows = await historyRows(t);
    const mine = rows.slice(rowsBefore).filter(assistantRow);
    assert.equal(mine.length, 1, `one assistant step (${rows.slice(rowsBefore).map(r => r.text)})`);
    assert(stoppedRow(mine[0]) && mine[0].text.includes(AUTO_TONE), `the step is labelled stopped (${mine[0].text})`);
    assert(rows.slice(rowsBefore).some(r => !assistantRow(r)), 'the user\'s own edit is a separate step');
    const kept = await exposure(t);
    assert(Math.abs(kept - userValue) < .3, `the user's value won: Exposure ${kept}, dragged to ${userValue}`);
    await pause(1000);
    assert.equal(await exposure(t), kept, 'the assistant did not touch Exposure again');
    await t.evidence('assistant-stopped');
    // the assistant can go on: the next call works
    const again = await c.call('get_adjustments', {});
    assert(!again.isError, 'a new call works after a stopped one');
  });
}

// 5. undo during a call: the reply tells the truth
export async function assistantUndoDuring(t) {
  await prepare(t);
  await ensureOn(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const { reply, rowsBefore, valueBefore } = await interrupt(t, c, 'auto', { tool: 'tone' }, () => undoRedo(t, 'undo'));
    t.measure({ name: 'undo-during-reply', text: reply.text });
    assert(reply.isError && /^Stopped: /.test(reply.text), `the call stopped (${reply.text})`);
    await pause(1500);
    const rows = await historyRows(t);
    const mine = rows.slice(rowsBefore).filter(assistantRow);
    // what it says is what History shows
    const claimsStep = /stays as one step/.test(reply.text);
    if (claimsStep) assert(mine.length === 1, `the reply says a step stays, History has ${mine.length}`);
    else assert(mine.length === 0 || /undid|undone|Nothing was changed/i.test(reply.text), `the reply does not claim a step, History has ${mine.map(r => r.text)}`);
    assert(Math.abs(await exposure(t) - valueBefore) < .05 || mine.length === 0 || mine.every(r => r.undone), 'Undo left the photo as it was before the call');
    // redo brings the assistant's step back with its own label
    if (mine.length) {
      assert(mine[0].undone, 'the assistant step is the undone one');
      assert(mine[0].text.includes(AUTO_TONE), `the redo entry keeps the label (${mine[0].text})`);
      await undoRedo(t, 'redo');
      await until(async () => !(await historyRows(t)).slice(rowsBefore).filter(assistantRow).some(r => r.undone), 'Redo brought the step back');
    }
    await t.evidence('assistant-undo-during');
  });
}

// 6. a dialog (Preferences) is open: edits are refused, read-only tools and render still work
export async function assistantDialog(t) {
  await prepare(t);
  await ensureOn(t);
  const start = await exposure(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const rows = await historyRows(t);
    await openPrefs(t);
    try {
      const set = await c.call('set_adjustments', { values: { exposure: start + 1 } });
      assert(set.isError && /dialog is open/i.test(set.text), `the edit is refused while Preferences is open (${set.text})`);
      const read = await c.call('get_adjustments', {});
      assert(!read.isError, `get_adjustments works with a dialog open (${read.text})`);
      const controls = await c.call('list_controls', {});
      assert(!controls.isError, 'list_controls works with a dialog open');
      const shot = await c.call('render', { size: 256 });
      assert(!shot.isError && shot.image, `render works with a dialog open (${shot.text})`);
      assert.equal(await exposure(t), start, 'the slider did not move');
      await t.evidence('assistant-dialog');
    } finally {
      await closePrefs(t);
    }
    assert.equal((await historyRows(t)).length, rows.length, 'History did not change');
    const ok = await c.call('set_adjustments', { values: { exposure: start + 1 } });
    assert(!ok.isError, `the same edit works once Preferences is closed (${ok.text})`);
    await until(async () => Math.abs(await exposure(t) - (start + 1)) < .05, 'the edit shown');
    await undoRedo(t, 'undo');
  });
}

// 7. Turn off in the indicator: disconnects, the switch is off, the client goes headless
export async function assistantTurnOff(t) {
  await prepare(t);
  await ensureOn(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    await until(() => indicatorShown(t), 'the indicator');
    await click(t, UI.indicator);
    await until(() => has(t, UI.menu), 'the indicator popover');
    await until(() => t.driver.observe((m, l) => { const a = document.activeElement; return !!a?.closest(m) && a.textContent === l; }, UI.menu, UI.turnOff),
      'Turn off has the focus');
    await textButton(t, UI.menu, UI.turnOff);
    await waitSetting(t, SWITCH_KEY, v => v === 'off', 'Turn off stored the switch as off');
    await until(async () => !await indicatorShown(t), 'the indicator gone');
    await t.evidence('assistant-turned-off');
    // the client was told: its next call is headless, and says why
    const next = await c.call('photo_info');
    t.measure({ name: 'after-turn-off', notes: next.notes, json: next.json });
    assert(!next.isError && next.json?.mode === 'headless', `the client is headless (${next.text})`);
    assert(/turned assistant control off/i.test(next.notes.join(' ')), `a note says the user turned it off (${next.notes})`);
    // and the switch in Preferences is off
    await openPrefs(t);
    assert(!await switchOn(t), 'the Preferences switch is off');
    await closePrefs(t);
  });
}

// 8. the window hidden: a call completes and a cancel is answered in time
export async function assistantHidden(t) {
  await prepare(t);
  await ensureOn(t);
  const start = await exposure(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    await t.driver.guard();
    await t.driver.command('POST', '/window/minimize', {}).catch(e => t.measure({ name: 'minimize-refused', error: e.message }));
    const hidden = await until(() => t.driver.observe(() => document.hidden || document.visibilityState === 'hidden'), 'the window hidden', 8000).catch(() => false);
    t.measure({ name: 'window-hidden', hidden });
    if (!hidden) throw new Blocked('WebDriver Minimize Window did not hide the test window (the compositor refused); the case needs a hidden window and does not widen the app-only boundary');
    try {
      const target = start + 1 > 4 ? start - 1 : start + 1;
      const began = Date.now();
      const set = await c.call('set_adjustments', { values: { exposure: target } });
      t.measure({ name: 'hidden-edit-ms', ms: Date.now() - began });
      assert(!set.isError, `the edit completed in a hidden window (${set.text})`);
      assert(Date.now() - began < 32000, `it completed within the 30 s step bound (${Date.now() - began} ms)`);

      // cancel: the cancelled call gets no reply (MCP), and the next one is answered within the client's 10 s
      const call = c.start('auto', { tool: 'tone' });
      let replied = null;
      call.done.then(r => { replied = r; }, e => { replied = e; });
      await pause(300);
      if (replied) throw new Blocked('Auto tone finished before it could be cancelled');
      const cancelledAt = Date.now();
      call.cancel();
      const next = await Promise.race([c.call('get_adjustments'), pause(15000)]);
      const answered = Date.now() - cancelledAt;
      t.measure({ name: 'hidden-cancel-ms', ms: answered, next: next?.text?.slice(0, 200) ?? null, replied: replied?.text ?? null });
      assert(next, 'the call after a cancel was answered');
      assert(!next.isError, `the call after a cancel works (${next.text})`);
      assert(answered <= 10500, `the call after a cancel was answered in ${answered} ms`);
      await pause(2000);
      assert.equal(replied, null, 'the cancelled call got no reply');
      const later = await c.call('get_adjustments');
      assert.deepEqual(later.json, next.json, 'the cancelled Auto tone changed nothing more');
    } finally {
      await t.driver.command('POST', '/window/maximize', {}).catch(() => {});
      const back = await until(() => t.driver.observe(() => !document.hidden), 'the window shown again', 15000).catch(() => false);
      if (!back) throw Error('the test window stayed hidden after Maximize Window: restore it by hand');
    }
    await pause(1000);
    await settledPhoto(t);
    await t.evidence('assistant-hidden-restored');
  });
}

// 9. Advanced open: set_module is not stopped by the panel re-rendering its own card
export async function assistantAdvanced(t) {
  await prepare(t);
  await ensureOn(t);
  const original = await readSetting(t, 'immage.editMode');
  const card = '[data-panel-id="basic"] [data-module^="exposure#"]';
  const slider = `${card} [data-control-id="adv:exposure"] input[type=range]`;
  try {
    if (original !== 'advanced') await setMode(t, 'Advanced');
    await openTool(t, 'adjust');
    await openCard(t, 'basic', 'exposure'); // a folded card has no slider in the page
    // the first call drops the steps earlier cases left undone
    const rows = (await historyRows(t)).filter(r => !r.undone);
    await withClient(t, async c => {
      await windowPhoto(t, c);
      for (const value of [1.5, 0.5]) {
        const call = await c.call('set_module', { op: 'exposure', params: { exposure: value } });
        t.measure({ name: 'set-module', value, text: call.text.slice(0, 300) });
        assert(!call.isError && !/^Stopped/.test(call.text), `set_module was not stopped (${call.text})`);
        assert.equal(call.json?.applied?.exposure, value, `the module took ${value}`);
        const shown = await until(async () => {
          const v = await t.driver.observe(s => document.querySelector(s)?.value ?? null, slider);
          return v !== null && Math.abs(+v - value) < .05 && +v;
        }, `the Advanced Exposure card shows ${value}`);
        t.measure({ name: 'card-value', shown });
      }
      const after = await historyRows(t);
      const mine = after.slice(rows.length);
      assert.equal(mine.length, 2, `one step per call (${mine.map(r => r.text)})`);
      assert(mine.every(r => assistantRow(r) && !stoppedRow(r)), `neither step is stopped (${mine.map(r => r.text)})`);
      await t.evidence('assistant-advanced');
    });
  } finally {
    if (original !== 'advanced') await setMode(t, 'Simple').catch(error => t.measure({ name: 'mode-restore-failed', error: error.message }));
  }
}

// 10. a new photo with a no-op set_adjustments is not marked edited and gets no sidecar
export async function assistantNewPhoto(t) {
  await prepare(t);
  await ensureOn(t);
  await openByName(t, SECOND);
  await settledPhoto(t);
  await panel(t, 'basic');
  const rows = await historyRows(t), value = await exposure(t);
  const edited = () => t.driver.observe(p => !!document.querySelector(`.filmstrip .thumb[data-imgid][title^="${p}"] .thumb-edited`), SECOND);
  assert(!await edited(), 'the new photo starts without the edited mark');
  const sidecars = async () => (await t.sidecarsNamed()).map(s => s.file).sort();
  const before = await sidecars();
  await withClient(t, async c => {
    const info = await windowPhoto(t, c);
    assert(basename(info.json.path).startsWith(SECOND), `the window's photo is the second one (${info.json.path})`);
    const noop = await c.call('set_adjustments', { values: { exposure: value } });
    t.measure({ name: 'new-photo-noop', isError: noop.isError, text: noop.text.slice(0, 300) });
    assert(!noop.isError, `the no-op call answered (${noop.text})`);
    // a refused Auto changes nothing either
    const off = await c.call('auto', { tool: 'toneequal_exposure' });
    assert(off.isError && /tone equalizer is off/.test(off.text), `the tone equalizer's Auto is refused while it is off (${off.text})`);
  });
  await pause(2500); // a save follows an edit by about 600 ms
  assert.deepEqual(await historyRows(t), rows, 'no History step');
  assert(!await edited(), 'the photo is not marked edited');
  assert.deepEqual(await sidecars(), before, 'no sidecar was written');
  await t.evidence('assistant-new-photo');
  await openByName(t, t.fixture.file.replace(/\.[^.]+$/, ''));
}

// 11. render is a picture of the window's photo: size, and colour direction against image_stats and the canvas
const decode = (t, data) => t.driver.command('POST', '/execute/async', { args: [data], script: `
  const [b64, done] = [arguments[0], arguments[arguments.length - 1]];
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data; let r = 0, g = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
    done({ w: img.naturalWidth, h: img.naturalHeight, r: r / 4096, g: g / 4096, b: b / 4096 });
  };
  img.onerror = () => done(null);
  img.src = 'data:image/jpeg;base64,' + b64;` });

export async function assistantRender(t) {
  await prepare(t);
  await ensureOn(t);
  const shown = await settledPhoto(t);
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < shown.rgba.length; i += 4) { r += shown.rgba[i]; g += shown.rgba[i + 1]; b += shown.rgba[i + 2]; }
  const canvas = { r: r / 4096, g: g / 4096, b: b / 4096 };
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const shot = await c.call('render', { size: 640 });
    assert(!shot.isError && shot.image, `render answered with an image (${shot.text})`);
    assert.equal(shot.image.mimeType, 'image/jpeg');
    const decoded = await decode(t, shot.image.data);
    assert(decoded, 'the render decodes as a JPEG');
    t.measure({ name: 'render', decoded, text: shot.text, canvas });
    assert.equal(`${decoded.w}x${decoded.h}`, shot.texts.at(-1), 'the size text matches the picture');
    assert.equal(Math.max(decoded.w, decoded.h), 640, 'the long edge is the size asked for');
    const stats = await c.call('image_stats', { size: 256 });
    assert(!stats.isError && stats.json, `image_stats answered (${stats.text})`);
    for (const [key, name] of [['r', 'red'], ['g', 'green'], ['b', 'blue']]) {
      assert(Math.abs(decoded[key] - stats.json[name].mean) < 10, `render and image_stats agree on ${name}: ${decoded[key].toFixed(1)} vs ${stats.json[name].mean}`);
    }
    // colour direction: a red/blue swap flips the sign of red minus blue
    const lead = decoded.r - decoded.b;
    assert.equal(Math.sign(lead), Math.sign(stats.json.red.mean - stats.json.blue.mean), 'red and blue are not swapped against image_stats');
    if (Math.abs(canvas.r - canvas.b) > 8 && Math.abs(lead) > 8)
      assert.equal(Math.sign(lead), Math.sign(canvas.r - canvas.b), 'red and blue lean the same way as the window\'s canvas');
    // the window's size limit
    const big = await c.call('render', { size: 2049 });
    assert(big.isError && /2048/.test(big.text), `a size above 2048 is refused (${big.text})`);
    await t.evidence('assistant-render');
  });
}

// 14. leaving the editor (grid) during a call stops it
export async function assistantGrid(t) {
  await prepare(t);
  await ensureOn(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const { reply } = await interrupt(t, c, 'auto', { tool: 'tone' }, () => t.driver.keys('g'));
    t.measure({ name: 'grid-reply', text: reply.text });
    assert(reply.isError && /^Stopped: /.test(reply.text), `the call stopped (${reply.text})`);
    await until(() => has(t, '.filmstrip.grid'), 'the Library grid');
    const info = await c.call('photo_info');
    assert(!info.isError && info.json?.open === false, `no photo is open in the editor now (${info.text})`);
    const refused = await c.call('set_adjustments', { values: { exposure: 1 } });
    assert(refused.isError, 'an edit is refused with no photo open');
    await t.evidence('assistant-grid');
    await t.driver.keys('g');
    await until(async () => !await has(t, '.filmstrip.grid'), 'the editor again');
    await settledPhoto(t);
  });
}

// 12b. the user opens another photo during a call: it stops as a photo change, not an engine restart, and
// the next call is on the new photo, whose History has none of it
export async function assistantSwitchPhoto(t) {
  await prepare(t);
  await ensureOn(t);
  const first = t.fixture.file.replace(/\.[^.]+$/, '');
  await withClient(t, async c => {
    await windowPhoto(t, c);
    for (let attempt = 1; ; attempt++) {
      const { reply } = await interrupt(t, c, 'auto', { tool: 'tone' }, () => openByName(t, SECOND));
      t.measure({ name: 'switch-reply', attempt, isError: reply.isError, text: reply.text });
      await settledPhoto(t);
      if (reply.isError) {
        assert(/^Stopped: the photo open in Immage changed or was closed\./.test(reply.text), `the reply names the photo change (${reply.text})`);
        assert(!/engine/i.test(reply.text) && !/stays as one step/.test(reply.text), `no engine restart or History step is claimed (${reply.text})`);
        break;
      }
      if (attempt === 3) throw new Blocked('Auto tone finished before the photo closed, three times');
      await openByName(t, first);
      await settledPhoto(t);
    }
    await panel(t, 'basic');
    assert(!(await historyRows(t)).some(assistantRow), 'the new photo\'s History has no assistant step');
    const info = await until(async () => { const i = await c.call('photo_info'); return i.json?.open && i; }, 'the assistant sees the new photo', 15000);
    assert(basename(info.json.path).startsWith(SECOND), `the assistant is on the new photo (${info.json.path})`);
    await t.evidence('assistant-switch-photo');
  });
  await openByName(t, first);
}

// 13. the engine restarts during a call: it stops, and the assistant works again afterwards
export async function assistantEngineRestart(t) {
  await prepare(t);
  await ensureOn(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const { reply } = await interrupt(t, c, 'auto', { tool: 'tone' }, () => t.killEngine());
    t.measure({ name: 'engine-restart-reply', text: reply.text });
    assert(reply.isError, `the call did not complete (${reply.text})`);
    assert(/^Stopped: Immage's engine restarted\./.test(reply.text) && !/stays as one step/.test(reply.text),
      `the reply names the restart and claims no History step (${reply.text})`);
    await until(() => t.driver.observe(() => /The engine restarted/.test(document.querySelector('.status')?.textContent ?? '')),
      'the engine restart message', 90000);
    await settledPhoto(t);
    const info = await until(async () => { const i = await c.call('photo_info'); return i.json?.open && i; }, 'the assistant sees the reopened photo', 30000);
    assert.equal(info.json.mode, 'window');
    const ok = await c.call('get_adjustments', {});
    assert(!ok.isError, `calls work after the restart (${ok.text})`);
    await t.evidence('assistant-engine-restart');
  });
}

// 12. quitting Immage while connected: the client is told Immage closed, and finds the window again after a relaunch
export async function assistantQuit(t) {
  await prepare(t);
  await ensureOn(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const running = c.start('auto', { tool: 'tone' });
    let inFlight = null;
    running.done.then(r => { inFlight = r; }, e => { inFlight = { isError: true, text: String(e) }; });
    await pause(150);
    await t.restart();
    const late = new Promise(resolve => setTimeout(resolve, 30000).unref());
    await Promise.race([running.done.catch(() => null), late]);
    t.measure({ name: 'quit-in-flight', answered: !!inFlight, isError: inFlight?.isError, text: inFlight?.text.slice(0, 300) ?? null });
    // a call cut short says why; one that finished first is a completed call
    if (inFlight?.isError) assert(/closed/i.test(inFlight.text), `the call in flight was answered "Immage was closed" (${inFlight.text})`);
    // the switch was kept: after the relaunch the assistant finds the new window
    const after = await until(async () => { const i = await c.call('photo_info'); return i.json?.mode === 'window' && i; }, 'the assistant connected to the relaunched window', 60000);
    t.measure({ name: 'after-relaunch', notes: after.notes });
    const joined = [inFlight?.isError ? inFlight.text : '', ...after.notes].join(' ');
    assert(/closed/i.test(joined), `the client was told Immage was closed (${joined})`);
    assert.equal(await readSetting(t, SWITCH_KEY), 'on', 'the switch stayed on');
  });
}
