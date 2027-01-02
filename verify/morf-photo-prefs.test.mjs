import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const realSetTimeout = globalThis.setTimeout;

globalThis.window = globalThis;
globalThis.document = { documentElement: { lang: '', dir: '' } };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const mockCommands = {
  morfPhotoStatus: async () => ({
    settings: { enabled: false, url: '', serverPath: '', localPath: '', syncThumbnails: false },
    shareEdited: true,
    fillEdited: false,
    hasKey: false,
    hasStoredKey: false,
  }),
  morfPhotoSave: async () => {},
  morfPhotoTest: async () => {},
  morfPhotoForget: async () => {},
  morfPhotoSetSyncThumbnails: async () => {},
  morfPhotoRescan: async () => true,
};
let mockOpen = async () => null;
let catalogRefreshes = 0;

const reactState = { slots: [], i: 0, pendingEffects: [] };
function resetHooks() {
  reactState.slots = [];
  reactState.i = 0;
  reactState.pendingEffects = [];
}

function sameDeps(a, b) {
  return a && b && a.length === b.length && a.every((v, idx) => Object.is(v, b[idx]));
}

function runPendingEffects() {
  const list = reactState.pendingEffects.splice(0);
  for (const eff of list) {
    if (eff.slot.cleanup) {
      eff.slot.cleanup();
      eff.slot.cleanup = undefined;
    }
    const c = eff.fn();
    if (typeof c === 'function') eff.slot.cleanup = c;
  }
}

function cleanupAllEffects() {
  for (const slot of reactState.slots) {
    if (slot && typeof slot.cleanup === 'function') {
      slot.cleanup();
      slot.cleanup = undefined;
    }
  }
}

globalThis.__morfPrefsMock = {
  commands: mockCommands,
  open: (opts) => mockOpen(opts),
  refreshCatalog: async () => { catalogRefreshes++; },
  react: {
    useState(init) {
      const idx = reactState.i++;
      if (!(idx in reactState.slots)) {
        reactState.slots[idx] = typeof init === 'function' ? init() : init;
      }
      const set = (v) => {
        reactState.slots[idx] = typeof v === 'function' ? v(reactState.slots[idx]) : v;
      };
      return [reactState.slots[idx], set];
    },
    useRef(init) {
      const idx = reactState.i++;
      if (!(idx in reactState.slots)) reactState.slots[idx] = { current: init };
      return reactState.slots[idx];
    },
    useEffect(fn, deps) {
      const idx = reactState.i++;
      const prev = reactState.slots[idx];
      if (!prev || !deps || !sameDeps(prev.deps, deps)) {
        const slot = prev ?? { deps, cleanup: undefined };
        slot.deps = deps;
        reactState.slots[idx] = slot;
        reactState.pendingEffects.push({ fn, slot });
      }
    },
    useCallback: (f) => f,
    useMemo: (f) => f(),
  },
};

await import('./load-app-ts.mjs');

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react') return { url: 'stub:react', shortCircuit: true };
    if (specifier === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (specifier === '@tauri-apps/plugin-dialog') return { url: 'stub:dialog', shortCircuit: true };
    if (specifier === './commands' || specifier.endsWith('/commands')) return { url: 'stub:commands', shortCircuit: true };
    if (specifier === './MorfPhotoMetrics') return { url: 'stub:metrics', shortCircuit: true };
    if (specifier === './MorfPhotoMirror') return { url: 'stub:mirror', shortCircuit: true };
    if (specifier === './PrefsUI') return { url: 'stub:prefsui', shortCircuit: true };
    if (specifier === './catalogStore') return { url: 'stub:catalogStore', shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'stub:react') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `const r = globalThis.__morfPrefsMock.react;
export const useState = r.useState;
export const useRef = r.useRef;
export const useEffect = r.useEffect;
export const useCallback = r.useCallback;
export const useMemo = r.useMemo;
export default r;`,
      };
    }
    if (url === 'stub:jsx') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const Fragment = Symbol.for('react.fragment');
export const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
export const jsxs = jsx;`,
      };
    }
    if (url === 'stub:dialog') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const open = (opts) => globalThis.__morfPrefsMock.open(opts);`,
      };
    }
    if (url === 'stub:commands') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const commands = globalThis.__morfPrefsMock.commands;`,
      };
    }
    if (url === 'stub:metrics') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function MorfPhotoMetrics() { return { type: 'morf-metrics', props: {} }; }`,
      };
    }
    if (url === 'stub:mirror') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function MorfPhotoMirror() { return { type: 'morf-mirror', props: {} }; }`,
      };
    }
    if (url === 'stub:prefsui') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const PrefCard = (props) => ({ type: 'PrefCard', props });
export const PrefRow = (props) => ({ type: 'PrefRow', props });
export const PrefSwitch = (props) => ({ type: 'PrefSwitch', props });`,
      };
    }
    if (url === 'stub:catalogStore') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const refresh = () => globalThis.__morfPrefsMock.refreshCatalog();`,
      };
    }
    return next(url, context);
  },
});

const { MorfPhotoPrefs } = await import('../app/src/MorfPhotoPrefs.tsx');
const { t } = await import('../app/src/i18n.ts');

function render(localInputMock) {
  reactState.i = 0;
  const tree = MorfPhotoPrefs();
  // Attach ref to localPath input if present
  if (localInputMock) {
    const inp = find(tree, (n) => n.type === 'input' && n.props?.['aria-label'] === t('immich.row.local'));
    if (inp?.props?.ref) inp.props.ref.current = localInputMock;
  }
  runPendingEffects();
  return tree;
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => realSetTimeout(r, 0));
  }
}

function collect(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const c of node) collect(c, pred, out);
    return out;
  }
  if (typeof node.type === 'function') {
    collect(node.type(node.props ?? {}), pred, out);
    return out;
  }
  if (pred(node)) out.push(node);
  if (node.props?.children !== undefined) collect(node.props.children, pred, out);
  if (node.props?.hint !== undefined) collect(node.props.hint, pred, out);
  return out;
}

function find(node, pred) {
  return collect(node, pred)[0];
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') {
    if (typeof node.type === 'function') return textOf(node.type(node.props ?? {}));
    return textOf(node.props?.children);
  }
  return '';
}

test('MorfPhotoPrefs: load failure, commit guards, URL origin change clearing key, and unmount flush', async () => {
  // 1. Load failure shows error status
  resetHooks();
  mockCommands.morfPhotoStatus = async () => { throw new Error('offline'); };
  let tree = render();
  assert.equal(textOf(tree), t('morfphoto.loading'));
  await flush();
  tree = render();
  assert.equal(textOf(tree), t('morfphoto.loadFailed'));
  assert.equal(tree.props.className, 'warn');
  cleanupAllEffects();

  // 2. Loaded form: commit guards and URL origin change
  resetHooks();
  let stored = {
    settings: { enabled: false, url: '', serverPath: '', localPath: '', syncThumbnails: false },
    shareEdited: true,
    fillEdited: false,
    hasKey: false,
    hasStoredKey: false,
  };
  const savedCalls = [];
  mockCommands.morfPhotoStatus = async () => structuredClone(stored);
  mockCommands.morfPhotoSave = async (settings, key) => {
    savedCalls.push({ settings, key });
    stored = {
      shareEdited: true,
      fillEdited: false,
      settings: { ...settings },
      hasKey: stored.hasKey || Boolean(key),
      hasStoredKey: stored.hasStoredKey || Boolean(key),
    };
  };

  render();
  await flush();
  tree = render();

  // Blurring unchanged URL saves nothing
  const urlInput = () => find(tree, (n) => n.type === 'input' && n.props['aria-label'] === t('immich.row.url'));
  const keyInput = () => find(tree, (n) => n.type === 'input' && n.props['aria-label'] === t('immich.row.key'));
  const serverInput = () => find(tree, (n) => n.type === 'input' && n.props['aria-label'] === t('morfphoto.serverPath'));
  const localInput = () => find(tree, (n) => n.type === 'input' && n.props['aria-label'] === t('immich.row.local'));
  const enableSwitch = () => find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.enable'));

  urlInput().props.onBlur();
  await flush();
  assert.equal(savedCalls.length, 0);

  // Typing a key without a valid server origin must not save
  keyInput().props.onChange({ target: { value: 'secret-1' } });
  tree = render();
  keyInput().props.onBlur();
  await flush();
  assert.equal(savedCalls.length, 0);

  // Enabling while incomplete must not save and shows incomplete warning
  enableSwitch().props.onChange(true);
  tree = render();
  await flush();
  assert.equal(savedCalls.length, 0);
  assert.ok(find(tree, (n) => n.type === 'p' && textOf(n) === t('morfphoto.incomplete')));

  // Set URL, then change URL to a different origin -> unsaved key is cleared
  urlInput().props.onChange({ target: { value: 'https://nas-a.local:8443' } });
  tree = render();
  assert.equal(keyInput().props.value, 'secret-1');
  urlInput().props.onChange({ target: { value: 'https://nas-b.local:8443' } });
  tree = render();
  assert.equal(keyInput().props.value, '');

  // Fill complete config + key and blur -> saves trimmed values, clears key input to stored pill
  urlInput().props.onChange({ target: { value: '  https://nas-b.local:8443  ' } });
  tree = render();
  serverInput().props.onChange({ target: { value: ' /photos ' } });
  tree = render();
  localInput().props.onChange({ target: { value: ' /mnt/photos ' } });
  tree = render();
  keyInput().props.onChange({ target: { value: '  my-key  ' } });
  tree = render();
  keyInput().props.onBlur();
  await flush();
  tree = render();

  assert.equal(savedCalls.length, 1);
  assert.deepEqual(savedCalls[0], {
    settings: {
      enabled: true,
      url: 'https://nas-b.local:8443',
      serverPath: '/photos',
      localPath: '/mnt/photos',
      syncThumbnails: false,
    },
    key: 'my-key',
  });
  // Stored-key pill replaces password input
  assert.equal(keyInput(), undefined);
  assert.ok(find(tree, (n) => n.type === 'span' && n.props.className === 'pill ok' && textOf(n) === t('immich.key.stored')));

  // Unmount flushes pending un-blurred change
  serverInput().props.onChange({ target: { value: '/library' } });
  tree = render();
  assert.equal(savedCalls.length, 1);
  cleanupAllEffects();
  await flush();
  assert.equal(savedCalls.length, 2);
  assert.equal(savedCalls[1].settings.serverPath, '/library');
  assert.equal(savedCalls[1].key, null);
});

test('MorfPhotoPrefs: paste connection code, choose folder, sync thumbnails rollback, rescan, and forget', async () => {
  resetHooks();
  let stored = {
    settings: { enabled: false, url: '', serverPath: '', localPath: '', syncThumbnails: false },
    shareEdited: true,
    fillEdited: false,
    hasKey: false,
    hasStoredKey: false,
  };
  const savedCalls = [];
  const testCalls = [];
  let forgetCalls = 0;
  let syncShouldFail = false;
  let rescanResult = true;
  let localFocused = 0;
  const localEl = { focus() { localFocused++; } };

  mockCommands.morfPhotoStatus = async () => structuredClone(stored);
  mockCommands.morfPhotoSave = async (settings, key) => {
    savedCalls.push({ settings, key });
    stored = {
      shareEdited: true,
      fillEdited: false,
      settings: { ...settings },
      hasKey: stored.hasKey || Boolean(key),
      hasStoredKey: stored.hasStoredKey || Boolean(key),
    };
  };
  mockCommands.morfPhotoTest = async (settings, key) => { testCalls.push({ settings, key }); };
  mockCommands.morfPhotoForget = async () => {
    forgetCalls++;
    stored = {
      shareEdited: true,
      fillEdited: false,
      settings: { ...stored.settings, enabled: false },
      hasKey: false,
      hasStoredKey: false,
    };
  };
  mockCommands.morfPhotoSetSyncThumbnails = async (enabled) => {
    if (syncShouldFail) throw new Error('disk full');
    stored.settings.syncThumbnails = enabled;
  };
  mockCommands.morfPhotoRescan = async () => {
    if (rescanResult instanceof Error) throw rescanResult;
    return rescanResult;
  };
  mockOpen = async () => '/Volumes/NAS/Photos';

  render(localEl);
  await flush();
  let tree = render(localEl);

  // Open paste UI, try invalid code -> alert stays open
  find(tree, (n) => n.type === 'button' && textOf(n) === t('morfphoto.paste.button')).props.onClick();
  tree = render(localEl);
  const pasteInput = () => find(tree, (n) => n.type === 'input' && n.props['aria-label'] === t('morfphoto.paste.label'));
  pasteInput().props.onChange({ target: { value: 'not-a-code' } });
  tree = render(localEl);
  find(tree, (n) => n.type === 'button' && textOf(n) === t('morfphoto.paste.apply')).props.onClick();
  tree = render(localEl);
  assert.ok(find(tree, (n) => n.props?.role === 'alert' && textOf(n) === t('morfphoto.paste.invalid')));

  // Valid paste code fills url + serverPath, saves key, runs test, focuses localPath
  pasteInput().props.onChange({
    target: { value: 'immage-accelerator:?url=https%3A%2F%2Fnas.home%3A9000&key=tok123&root=%2Farchive' },
  });
  tree = render(localEl);
  pasteInput().props.onKeyDown({ key: 'Enter' });
  tree = render(localEl);
  await flush();
  tree = render(localEl);

  assert.equal(savedCalls.length, 1);
  assert.equal(savedCalls[0].settings.url, 'https://nas.home:9000');
  assert.equal(savedCalls[0].settings.serverPath, '/archive');
  assert.equal(savedCalls[0].key, 'tok123');
  assert.equal(testCalls.length, 1);
  assert.equal(testCalls[0].key, 'tok123');
  assert.equal(localFocused, 1);
  assert.ok(find(tree, (n) => n.type === 'p' && textOf(n) === t('morfphoto.paste.chooseLocal')));

  // Choose folder updates localPath and commits
  await find(tree, (n) => n.type === 'button' && textOf(n) === t('prefs.choose')).props.onClick();
  await flush();
  tree = render(localEl);
  assert.equal(savedCalls.length, 2);
  assert.equal(savedCalls[1].settings.localPath, '/Volumes/NAS/Photos');

  // Enable accelerator so Rescan card appears, and verify catalog refreshes immediately
  const refreshesBeforeEnable = catalogRefreshes;
  find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.enable')).props.onChange(true);
  await flush();
  tree = render(localEl);
  assert.equal(stored.settings.enabled, true);
  assert.equal(catalogRefreshes, refreshesBeforeEnable + 1);

  // Sync thumbnails failure rolls back switch to savedSettings.syncThumbnails (false)
  syncShouldFail = true;
  await find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.syncThumbnails')).props.onChange(true);
  tree = render(localEl);
  assert.equal(
    find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.syncThumbnails')).props.checked,
    false,
  );
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.syncThumbnailsFailed')));

  // Sharing edited thumbnails: on unless turned off; a failed save puts the switch back
  const share = () => find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.shareEdited'));
  const shared = [];
  mockCommands.morfPhotoSetShareEdited = async (on) => { shared.push(on); if (shared.length > 1) throw new Error('disk full'); };
  assert.equal(share().props.checked, true);
  await share().props.onChange(false);
  tree = render(localEl);
  assert.equal(share().props.checked, false);
  await share().props.onChange(true);
  tree = render(localEl);
  assert.deepEqual([shared, share().props.checked], [[false, true], false]);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.shareEditedFailed')));

  // Filling in while idle: off by default, and only with sharing on
  const fill = () => find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.fillEdited'));
  mockCommands.morfPhotoSetFillEdited = async () => { throw new Error('disk full'); };
  assert.deepEqual([fill().props.checked, fill().props.disabled], [false, true]);
  mockCommands.morfPhotoSetShareEdited = async () => {};
  await share().props.onChange(true);
  tree = render(localEl);
  assert.equal(fill().props.disabled, false);
  await fill().props.onChange(true);
  tree = render(localEl);
  assert.equal(fill().props.checked, false);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.fillEditedFailed')));
  mockCommands.morfPhotoSetFillEdited = async () => {};
  await fill().props.onChange(true);
  tree = render(localEl);
  assert.equal(fill().props.checked, true);

  // Rescan: accepted, alreadyRunning, and error
  const rescanBtn = () => find(tree, (n) => n.type === 'button' && textOf(n) === t('morfphoto.rescan.button'));
  rescanResult = true;
  await rescanBtn().props.onClick();
  tree = render(localEl);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.rescan.accepted')));

  rescanResult = false;
  await rescanBtn().props.onClick();
  tree = render(localEl);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.rescan.alreadyRunning') && n.props.className.includes('warn')));

  rescanResult = new Error('boom');
  await rescanBtn().props.onClick();
  tree = render(localEl);
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.rescan.failed') && n.props.className.includes('warn')));

  // Forget resets enabled, clears key, refreshes catalog, and shows forgotten status
  const refreshesBeforeForget = catalogRefreshes;
  await find(tree, (n) => n.type === 'button' && textOf(n) === t('immich.key.forget')).props.onClick();
  await flush();
  assert.equal(catalogRefreshes, refreshesBeforeForget + 1);
  tree = render(localEl);
  assert.equal(forgetCalls, 1);
  assert.equal(
    find(tree, (n) => n.type === 'PrefSwitch' && n.props['aria-label'] === t('morfphoto.enable')).props.checked,
    false,
  );
  assert.ok(find(tree, (n) => n.props?.role === 'status' && textOf(n) === t('morfphoto.forgotten')));

  cleanupAllEffects();
});
