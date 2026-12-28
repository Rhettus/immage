// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import { writeFile } from 'node:fs/promises';
import { getUntilAbortSignal } from './run-lifecycle.mjs';

// Case/setup waits use the run's shared signal by default. Explicit null is
// reserved for cleanup that must finish even after an abort.
export const pause = (ms, signal = getUntilAbortSignal()) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const aborted = () => { clearTimeout(timer); signal.removeEventListener('abort', aborted); reject(signal.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', aborted); resolve(); }, ms);
  signal?.addEventListener('abort', aborted, { once: true });
});
export async function until(fn, label, timeout = 30000) {
  const end = Date.now() + timeout;
  const signal = getUntilAbortSignal();
  let last;
  do {
    if (signal?.aborted) throw signal.reason;
    try {
      const value = await fn();
      if (signal?.aborted) throw signal.reason;
      if (value) return value;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      last = error;
    }
    await pause(200, signal);
  } while (Date.now() < end);
  if (signal?.aborted) throw signal.reason;
  throw Error(`Timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

// Only checked-in observation functions are executed. There is deliberately no
// evaluate/script option in configuration or command-line arguments.
export class AppDriver {
  constructor(url, log) { this.url = url; this.log = log; }
  async request(method, path, body) {
    const response = await fetch(this.url + path, {
      method, headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(path === '/session' ? 90000 : 15000),
    });
    const result = await response.json();
    if (!response.ok || result.value?.error) throw Error(`${method} ${path}: ${JSON.stringify(result.value)}`);
    return result.value;
  }
  command(method, path, body) { return this.request(method, `/session/${this.session}${path}`, body); }
  async open(binary, fixture) {
    const result = await this.request('POST', '/session', { capabilities: {
      alwaysMatch: { 'tauri:options': { application: binary, args: fixture ? [fixture] : [] } },
    } });
    this.session = result.sessionId;
    this.capabilities = result.capabilities;
  }
  // No navigation, window switching, clipboard or OS-input endpoints are exposed.
  async observe(fn, ...args) {
    return this.command('POST', '/execute/sync', { script: `return (${fn.toString()})(...arguments);`, args });
  }
  async guard() {
    const handle = await this.command('GET', '/window');
    if (this.mainHandle && handle !== this.mainHandle) throw Error('App-only boundary: main window changed');
    const identity = await this.observe(() => ({ url: location.href, viewer: !!document.querySelector('main.viewer') }));
    const u = new URL(identity.url);
    if (!['tauri:', 'http:', 'https:'].includes(u.protocol)
        || !['localhost', 'tauri.localhost'].includes(u.hostname) || !identity.viewer)
      throw Error(`App-only boundary: unexpected main webview ${identity.url}`);
    if (this.mainUrl && identity.url !== this.mainUrl) throw Error('App-only boundary: main URL changed');
    this.mainHandle = handle; this.mainUrl = identity.url;
    return identity;
  }
  async point(x, y, clicks = 1) {
    await this.guard();
    this.log({ action: clicks === 2 ? 'double-click' : 'click', x, y });
    const actions = [{ type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(x), y: Math.round(y) }];
    for (let i = 0; i < clicks; i++) {
      actions.push({ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 });
      if (i + 1 < clicks) actions.push({ type: 'pause', duration: 80 });
    }
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  }
  async pointWithModifier(x, y, modifier) {
    await this.guard();
    this.log({ action: 'modified-click', x, y, modifier });
    await this.command('POST', '/actions', { actions: [
      { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(x), y: Math.round(y) },
        { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
      ] },
      { type: 'key', id: 'keyboard', actions: [
        { type: 'keyDown', value: modifier }, { type: 'pause', duration: 120 },
        { type: 'pause', duration: 120 }, { type: 'keyUp', value: modifier },
      ] },
    ] });
  }
  // a right-button click, for controls that act on a context press. WebKitWebDriver
  // leaves later left-button drags without their press after one (observed with the
  // color look up table patch grid; a drag then moves the pointer only), so a case
  // that right-clicks runs after the cases that drag, or in a launch of its own
  async rightClick(x, y) {
    await this.guard();
    this.log({ action: 'right-click', x, y });
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(x), y: Math.round(y) },
      { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }] }] });
    await this.command('DELETE', '/actions');
  }
  // a right-button drag (the sliders' slow drag); the same caveat as rightClick
  async rightDrag(from, to) {
    await this.guard();
    this.log({ action: 'right-drag', from, to });
    const moves = Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', duration: 80, origin: 'viewport',
      x: Math.round(from.x + (to.x - from.x) * (i + 1) / 8), y: Math.round(from.y + (to.y - from.y) * (i + 1) / 8) }));
    try {
      await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
        { type: 'pointerDown', button: 2 }, ...moves, { type: 'pointerUp', button: 2 }] }] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  async move(x, y) {
    await this.guard();
    this.log({ action: 'move', x, y });
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(x), y: Math.round(y) }] }] });
  }
  async modifiedPoint(modifier, x, y) {
    if (!['\uE008', '\uE009', '\uE00A', '\uE03D'].includes(modifier)) throw Error('Unsupported pointer modifier');
    await this.guard();
    this.log({ action: 'modified-click', modifier, x, y });
    try {
      await this.command('POST', '/actions', { actions: [
        { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: modifier },
          { type: 'pause', duration: 200 }, { type: 'pause', duration: 0 }, { type: 'keyUp', value: modifier }] },
        { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(x), y: Math.round(y) },
          { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] },
      ] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  async drag(from, to, moveDuration = 80) {
    await this.guard();
    this.log({ action: 'drag', from, to, moveDuration });
    const actions = [
      { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
      { type: 'pointerDown', button: 0 },
      ...Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', duration: moveDuration, origin: 'viewport',
        x: Math.round(from.x + (to.x - from.x) * (i + 1) / 8), y: Math.round(from.y + (to.y - from.y) * (i + 1) / 8) })),
      { type: 'pointerUp', button: 0 },
    ];
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  }
  // a drag with a key held from before the press until after the release, as Space + drag pans a zoomed photo
  async keyDrag(key, from, to) {
    await this.guard();
    this.log({ action: 'key-drag', key, from, to });
    const steps = 6;
    try {
      await this.command('POST', '/actions', { actions: [
        { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: key }, { type: 'pause', duration: 120 },
          ...Array.from({ length: steps + 2 }, () => ({ type: 'pause', duration: 0 })), { type: 'keyUp', value: key }] },
        { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pause', duration: 0 },
          { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
          { type: 'pointerDown', button: 0 },
          ...Array.from({ length: steps }, (_, i) => ({ type: 'pointerMove', duration: 60, origin: 'viewport',
            x: Math.round(from.x + (to.x - from.x) * (i + 1) / steps), y: Math.round(from.y + (to.y - from.y) * (i + 1) / steps) })),
          { type: 'pointerUp', button: 0 }] },
      ] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // a drag left held at `to`, for reading the frames shown mid-drag;
  // release() lets go. both act only through this session's pointer source
  async hold(from, to) {
    await this.guard();
    this.log({ action: 'hold', from, to });
    const actions = [
      { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
      { type: 'pointerDown', button: 0 },
      ...Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', duration: 80, origin: 'viewport',
        x: Math.round(from.x + (to.x - from.x) * (i + 1) / 8), y: Math.round(from.y + (to.y - from.y) * (i + 1) / 8) })),
    ];
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  }
  // a drag with Space held, for panning a zoomed photo in any tool. the
  // pointer is on the viewer before the key goes down (the app pans only
  // with the pointer over the photo), and Space is let go after the pointer
  async spaceDrag(from, to) {
    await this.guard();
    this.log({ action: 'space-drag', from, to });
    const at = (p, duration) => ({ type: 'pointerMove', duration, origin: 'viewport', x: Math.round(p.x), y: Math.round(p.y) });
    const pointer = actions => ({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions });
    try {
      await this.command('POST', '/actions', { actions: [pointer([at(from, 120)])] });
      const moves = Array.from({ length: 8 }, (_, i) => at({ x: from.x + (to.x - from.x) * (i + 1) / 8, y: from.y + (to.y - from.y) * (i + 1) / 8 }, 80));
      await this.command('POST', '/actions', { actions: [
        { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: '\uE00D' },
          ...Array.from({ length: 10 }, () => ({ type: 'pause', duration: 0 })), { type: 'keyUp', value: '\uE00D' }] },
        pointer([at(from, 0), { type: 'pointerDown', button: 0 }, ...moves, { type: 'pointerUp', button: 0 }]),
      ] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // after hold(): goes on to `to` with the button still down, and lets go there
  async dropAt(to, from) {
    await this.guard();
    this.log({ action: 'drop-at', to });
    const start = from ?? to;
    try {
      await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        ...Array.from({ length: 6 }, (_, i) => ({ type: 'pointerMove', duration: 80, origin: 'viewport',
          x: Math.round(start.x + (to.x - start.x) * (i + 1) / 6), y: Math.round(start.y + (to.y - start.y) * (i + 1) / 6) })),
        { type: 'pointerUp', button: 0 }] }] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // a drag with a modifier held from before the press until after the release
  // (Alt: drop photos as a copy)
  async modifiedDrag(modifier, from, to) {
    if (!['', '', '', ''].includes(modifier)) throw Error('Unsupported drag modifier');
    await this.guard();
    this.log({ action: 'modified-drag', modifier, from, to });
    const moves = Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', duration: 80, origin: 'viewport',
      x: Math.round(from.x + (to.x - from.x) * (i + 1) / 8), y: Math.round(from.y + (to.y - from.y) * (i + 1) / 8) }));
    const pointer = [{ type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
      { type: 'pointerDown', button: 0 }, ...moves, { type: 'pointerUp', button: 0 }];
    try {
      await this.command('POST', '/actions', { actions: [
        // one key tick per pointer tick, the key let go a tick after the release
        { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: modifier },
          ...pointer.slice(1).map(() => ({ type: 'pause', duration: 0 })), { type: 'keyUp', value: modifier }] },
        { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: pointer },
      ] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // a middle-button drag (pans the zoomed photo), with Shift held across it when asked
  // (Shift + middle-drag pans one Compare pane). The same single-source pattern as keyDrag
  async middleDrag(from, to, { shift = false } = {}) {
    await this.guard();
    this.log({ action: 'middle-drag', from, to, shift });
    const steps = 8;
    const moves = Array.from({ length: steps }, (_, i) => ({ type: 'pointerMove', duration: 60, origin: 'viewport',
      x: Math.round(from.x + (to.x - from.x) * (i + 1) / steps), y: Math.round(from.y + (to.y - from.y) * (i + 1) / steps) }));
    const pointer = { type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
      { type: 'pointerDown', button: 1 }, ...moves, { type: 'pointerUp', button: 1 }] };
    try {
      await this.command('POST', '/actions', { actions: shift ? [
        { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: '\uE008' }, { type: 'pause', duration: 120 },
          ...Array.from({ length: steps + 2 }, () => ({ type: 'pause', duration: 0 })), { type: 'keyUp', value: '\uE008' }] },
        { ...pointer, actions: [{ type: 'pause', duration: 0 }, ...pointer.actions] },
      ] : [pointer] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // a middle-button press held at `to` (read the page, then middleRelease); Shift is the caller's keyDown
  async middleHold(from, to) {
    await this.guard();
    this.log({ action: 'middle-hold', from, to });
    const moves = Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', duration: 80, origin: 'viewport',
      x: Math.round(from.x + (to.x - from.x) * (i + 1) / 8), y: Math.round(from.y + (to.y - from.y) * (i + 1) / 8) }));
    await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
      { type: 'pointerDown', button: 1 }, ...moves] }] });
  }
  async middleRelease() {
    this.log({ action: 'middle-release' });
    try {
      await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerUp', button: 1 }] }] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // a right-button drag whose release comes `holdMs` after the last move, all in one actions request (WebKitWebDriver
  // never delivers a right or middle release sent on its own). Returns the promise of the whole gesture: read the
  // page meanwhile (the line is drawn during the hold), then await it
  rightDragHold(from, to, holdMs = 1500) {
    this.log({ action: 'right-drag-hold', from, to, holdMs });
    const moves = Array.from({ length: 8 }, (_, i) => ({ type: 'pointerMove', duration: 80, origin: 'viewport',
      x: Math.round(from.x + (to.x - from.x) * (i + 1) / 8), y: Math.round(from.y + (to.y - from.y) * (i + 1) / 8) }));
    return this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', duration: 120, origin: 'viewport', x: Math.round(from.x), y: Math.round(from.y) },
      { type: 'pointerDown', button: 2 }, ...moves, { type: 'pause', duration: holdMs }, { type: 'pointerUp', button: 2 }] }] })
      .finally(() => this.command('DELETE', '/actions'));
  }
  async release() {
    this.log({ action: 'release' });
    try {
      await this.command('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerUp', button: 0 }] }] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  async screenshot(path) {
    await this.guard();
    const png = await this.command('GET', '/screenshot');
    await writeFile(path, Buffer.from(png, 'base64'));
  }
  // the page as a PNG buffer, for a case to read its pixels
  async capture() {
    await this.guard();
    return Buffer.from(await this.command('GET', '/screenshot'), 'base64');
  }
  async screenshotElement(path, selector) {
    await this.guard();
    const element = await this.command('POST', '/element', { using: 'css selector', value: selector });
    const id = element['element-6066-11e4-a52e-4f735466cecf'];
    const png = await this.command('GET', `/element/${id}/screenshot`);
    await writeFile(path, Buffer.from(png, 'base64'));
  }
  async enterPrivateText(selector, text) {
    await this.guard();
    const element = await this.command('POST', '/element', { using: 'css selector', value: selector });
    const id = element['element-6066-11e4-a52e-4f735466cecf'];
    try {
      await this.command('POST', `/element/${id}/value`, { text });
    } catch {
      throw Error(`Could not enter private text into ${selector}`);
    }
  }
  // a key held across separate requests, so a case can look at the app while
  // it is down; pair every keyDown with a keyUp
  async keyDown(value) {
    await this.guard();
    this.log({ action: 'keyDown', value });
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value }] }] });
  }
  async keyUp(value) {
    await this.guard();
    this.log({ action: 'keyUp', value });
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyUp', value }] }] });
  }
  async keys(...keys) {
    await this.guard();
    this.log({ action: 'keys', keys });
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard',
      // WebKitWebDriver types an uppercase letter or shifted symbol unshifted
      // unless Shift is held for it ("Menu renamed" arrived as "menu renamed",
      // ">" arrived as ".")
      actions: keys.flatMap(value => /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/.test(value)
        ? [{ type: 'keyDown', value: '\uE008' }, { type: 'keyDown', value }, { type: 'keyUp', value }, { type: 'keyUp', value: '\uE008' }]
        : [{ type: 'keyDown', value }, { type: 'keyUp', value }]) }] });
  }
  // press-and-hold primitives for keys the app treats as held (e.g. Backslash
  // shows the Before photo only while held: keydown sets, keyup restores)
  async keyDown(key) {
    await this.guard();
    this.log({ action: 'key-down', key });
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard',
      actions: [{ type: 'keyDown', value: key }] }] });
  }
  async keyUp(key) {
    await this.guard();
    this.log({ action: 'key-up', key });
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard',
      actions: [{ type: 'keyUp', value: key }] }] });
  }
  async chord(modifier, key) {
    await this.guard(); this.log({ action: 'chord', modifier, key });
    await this.command('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard', actions: [
      { type: 'keyDown', value: modifier }, { type: 'keyDown', value: key },
      { type: 'keyUp', value: key }, { type: 'keyUp', value: modifier },
    ] }] });
  }
  // keys, then a click at `at`, then a chord, each left out when not given, in one request: a slow computer
  // puts nothing between them. It does not throw, as the chord may end the app before the answer
  async burst({ keys = [], at, chord }) {
    await this.guard();
    this.log({ action: 'burst', keys, at, chord });
    const key = keys.flatMap(value => [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
    const wait = n => Array.from({ length: n }, () => ({ type: 'pause', duration: 0 }));
    const mouse = at ? [{ type: 'pointerMove', duration: 0, x: Math.round(at.x), y: Math.round(at.y) }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] : [];
    const last = chord ? [{ type: 'keyDown', value: chord[0] }, { type: 'keyDown', value: chord[1] }, { type: 'keyUp', value: chord[1] }, { type: 'keyUp', value: chord[0] }] : [];
    const actions = [{ type: 'key', id: 'keyboard', actions: [...key, ...wait(mouse.length), ...last] }];
    if (at) actions.push({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [...wait(key.length), ...mouse, ...wait(last.length)] });
    await this.command('POST', '/actions', { actions }).catch(() => {});
  }
  async wheel(x, y, deltaY, deltaX = 0) {
    await this.guard();
    this.log({ action: 'wheel', x, y, deltaY, deltaX });
    // WebKitWebDriver keeps a wheel source's scrolled amount between action
    // sequences, so a second equal scroll moved nothing (lists stuck at 180).
    // A new source per gesture, released afterwards, starts from zero.
    const id = `wheel-${this.wheels = (this.wheels ?? 0) + 1}`;
    try {
      await this.command('POST', '/actions', { actions: [{ type: 'wheel', id, actions: [
        { type: 'scroll', origin: 'viewport', x: Math.round(x), y: Math.round(y), deltaX, deltaY, duration: 180 },
      ] }] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  // a wheel turned with a modifier held (Ctrl: a pinch reaches the page as a
  // ctrl wheel), the key down across the whole scroll
  async modifiedWheel(modifier, x, y, deltaY) {
    if (!['\uE009', '\uE03D'].includes(modifier)) throw Error('Unsupported wheel modifier');
    await this.guard();
    this.log({ action: 'modified-wheel', modifier, x, y, deltaY });
    const id = `wheel-${this.wheels = (this.wheels ?? 0) + 1}`;
    try {
      await this.command('POST', '/actions', { actions: [
        { type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: modifier },
          { type: 'pause', duration: 0 }, { type: 'keyUp', value: modifier }] },
        { type: 'wheel', id, actions: [{ type: 'pause', duration: 0 },
          { type: 'scroll', origin: 'viewport', x: Math.round(x), y: Math.round(y), deltaX: 0, deltaY, duration: 180 },
          { type: 'pause', duration: 0 }] },
      ] });
    } finally { await this.command('DELETE', '/actions'); }
  }
  async close() { if (this.session) await this.command('DELETE', ''); }
}
