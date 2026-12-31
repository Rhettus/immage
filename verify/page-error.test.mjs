// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// A component that throws while drawing: ErrorBoundary.tsx shows Something
// went wrong instead of a blank window, and pageErrors.ts logs it through
// page_error (app_cmds.rs). Engine-free; Tauri's invoke is recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';

globalThis.__calls = [];
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return {
      url: 'data:text/javascript,export const invoke=async(cmd,args)=>{globalThis.__calls.push([cmd,args]);if(cmd==="build")return{app:"0.55.0",commit:"abcdef0123"};return null};export class Channel{};export const transformCallback=()=>0;',
      shortCircuit: true,
    };
    if (spec.startsWith('@tauri-apps/')) return { url: 'data:text/javascript,export const listen=async()=>()=>{};export const emit=async()=>{};', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');
const require = createRequire(new URL('../app/package.json', import.meta.url));
const React = await import(require.resolve('react'));
const { renderToStaticMarkup } = await import(require.resolve('react-dom/server'));
const { default: ErrorBoundary } = await import('../app/src/ErrorBoundary.tsx');
const P = await import('../app/src/pageErrors.ts');
const { t } = await import('../app/src/i18n.ts');

const flush = () => new Promise((r) => setTimeout(r, 0));
const logged = () => globalThis.__calls.filter(([cmd]) => cmd === 'page_error').map(([, a]) => a);

test('a failing component shows Something went wrong, with the message, Copy details and Reload', async () => {
  const error = new TypeError("undefined is not an object (evaluating 't.hue')");
  const state = ErrorBoundary.getDerivedStateFromError(error);
  assert.equal(state.failed.error, error);
  const boundary = new ErrorBoundary({ children: React.createElement('main', null, 'the app') });
  assert.match(renderToStaticMarkup(boundary.render()), /the app/, 'the app draws while nothing failed');
  boundary.state = state;
  const html = renderToStaticMarkup(boundary.render());
  for (const text of [t('app.pageError.title'), t('app.pageError.reload'), t('app.pageError.copy')]) assert.ok(html.includes(text), text);
  assert.ok(html.includes('evaluating &#x27;t.hue&#x27;'), html);
  assert.match(html, /role="alertdialog"/);
  assert.doesNotMatch(html, /the app/);

  globalThis.__calls.length = 0;
  boundary.setState = (s) => { boundary.state = { ...boundary.state, ...s }; };
  boundary.componentDidCatch(error, { componentStack: '\n    at MoodPanel\n    at ColorGrading' });
  await flush();
  const [call] = logged();
  assert.equal(call.kind, 'react');
  assert.equal(call.message, error.message);
  assert.match(call.stack, /TypeError|page-error\.test/);
  assert.match(call.component, /MoodPanel/);
  assert.match(boundary.state.failed.component, /ColorGrading/, 'kept for Copy details');
});

test('page errors are logged once each and at most 20', async () => {
  globalThis.__calls.length = 0;
  for (let i = 0; i < 3; i++) P.reportPageError('error', new Error('same'));
  P.reportPageError('rejection', 'a string reason');
  await flush();
  assert.deepEqual(logged().map((a) => [a.kind, a.message]), [['error', 'same'], ['rejection', 'a string reason']]);
  for (let i = 0; i < 40; i++) P.reportPageError('error', new Error(`loop ${i}`));
  await flush();
  assert.ok(logged().length <= 20, String(logged().length));
});

test('Copy details holds the build, the message, the stack and where it failed', () => {
  const error = new Error('boom');
  const text = P.pageErrorDetails(error, '\n    at MoodPanel\n', '0.55.0 (abcdef01)');
  const parts = text.split('\n\n');
  assert.equal(parts[0], 'Immage 0.55.0 (abcdef01)');
  assert.equal(parts[1], 'boom');
  assert.match(parts[2], /Error: boom/);
  assert.equal(parts.at(-1), 'at MoodPanel');
  assert.equal(P.pageErrorDetails('plain', '', 'x'), 'Immage x\n\nplain');
});
