import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {JSDOM} from 'jsdom';
import {simulatorPill} from '../src/simulator-pill.js';

const iphone = {id: 'sim', name: 'iPhone 16'};
const ipad = {id: 'pad', name: 'iPad Pro'};

test('the pill matches the health check before an app is chosen', () => {
  assert.deepEqual(simulatorPill({reported: false, devices: [], deviceId: '', appLabel: ''}), {
    state: 'checking', label: 'Checking simulator…', dot: '',
  });
  assert.deepEqual(simulatorPill({reported: true, devices: [], deviceId: '', appLabel: ''}), {
    state: 'none', label: 'No booted simulator', dot: '',
  });
  assert.deepEqual(simulatorPill({reported: true, devices: [iphone], deviceId: 'sim', appLabel: ''}), {
    state: 'booted', label: 'iPhone 16 booted · No app selected', dot: 'booted',
  });
  assert.deepEqual(simulatorPill({reported: true, devices: [iphone], deviceId: 'sim', appLabel: 'Settings'}), {
    state: 'ready', label: 'iPhone 16 connected for Settings', dot: 'connected',
  });
});

test('an already loaded health row can name a booted simulator the device list has not caught', () => {
  const booted = {status: 'ok', detail: 'iPhone 16 · Booted'};
  const several = {status: 'ok', detail: 'iPhone 16 and 1 more · Booted'};
  assert.deepEqual(simulatorPill({reported: true, devices: [], deviceId: '', appLabel: '', healthSimulator: booted}), {
    state: 'booted', label: 'iPhone 16 booted · No app selected', dot: 'booted',
  });
  assert.equal(simulatorPill({reported: true, devices: [], deviceId: '', appLabel: '', healthSimulator: several}).label, 'iPhone 16 and 1 more booted · No app selected');
  assert.equal(simulatorPill({reported: true, devices: [], deviceId: '', appLabel: '', healthSimulator: {status: 'ok', detail: 'Booted'}}).label, 'Simulator booted · No app selected');
  assert.equal(simulatorPill({reported: true, devices: [iphone], deviceId: 'sim', appLabel: 'Settings', healthSimulator: {status: 'missing', detail: 'No booted simulator'}}).state, 'ready');
  assert.equal(simulatorPill({reported: true, devices: [], deviceId: '', appLabel: '', healthSimulator: {status: 'missing', detail: 'No booted simulator'}}).state, 'none');
  assert.equal(simulatorPill({reported: true, devices: [], deviceId: '', appLabel: '', healthSimulator: {status: 'error', detail: 'The simulator check timed out.'}}).state, 'none');
});

test('a booted simulator stays booted when no device or app is selected', () => {
  assert.equal(simulatorPill({reported: true, devices: [iphone], deviceId: '', appLabel: ''}).label, 'iPhone 16 booted · No app selected');
  assert.equal(
    simulatorPill({reported: true, devices: [iphone, ipad], deviceId: '', appLabel: 'Settings'}).label,
    'iPhone 16 and 1 more booted · No app selected',
  );
  assert.equal(
    simulatorPill({reported: true, devices: [iphone, ipad], deviceId: 'pad', appLabel: '  '}).label,
    'iPad Pro booted · No app selected',
  );
  assert.equal(
    simulatorPill({reported: true, devices: [{id: 'sim', name: '  '}], deviceId: 'sim', appLabel: ''}).label,
    'Simulator booted · No app selected',
  );
});

test('each pill state is shown, and clicking still opens the simulator control', async () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.simulator-state-dot\.booted\{[^}]*background:#e09a2b/);
  assert.match(css, /\.simulator-state-dot\.connected\{[^}]*background:#1f9d55/);

  const pending = deferred<Response>();
  const checking = await mount(async () => pending.promise);
  try {
    assert.equal(checking.summary().dataset.simulatorState, 'checking');
    assert.equal(checking.summary().textContent, 'Checking simulator…');
    assert.equal(checking.summary().querySelector('.simulator-state-dot')?.className, 'simulator-state-dot');
    await checking.open();
    assert.ok(checking.device().open);
    assert.ok(checking.document.querySelector('#device'));
  } finally {
    pending.resolve(Response.json({ready: true, devices: [], token: 'tok', tool: 'test'}));
    await checking.close();
  }

  const none = await mount(async path => {
    if (path === '/api/status') return Response.json({ready: true, devices: [], token: 'tok', tool: 'test'});
    return Response.json({});
  });
  try {
    assert.equal(none.summary().dataset.simulatorState, 'none');
    assert.equal(none.summary().textContent, 'No booted simulator');
    assert.equal(none.summary().querySelector('.simulator-state-dot.connected, .simulator-state-dot.booted'), null);
    await none.open();
    assert.ok(none.device().open, 'The pill still opens the simulator control when nothing is booted');
    assert.ok(none.document.querySelector('#device'));
  } finally { await none.close(); }

  const booted = await mount(async path => {
    if (path === '/api/status') return Response.json({ready: true, devices: [iphone, ipad], token: 'tok', tool: 'test'});
    if (String(path).endsWith('/apps')) return Response.json({deviceId: 'sim', apps: [{bundleId: 'com.apple.Preferences', name: 'Settings', type: 'system'}]});
    return Response.json({});
  });
  try {
    assert.equal(booted.summary().dataset.simulatorState, 'booted');
    assert.equal(booted.summary().textContent, 'iPhone 16 booted · No app selected');
    assert.equal(booted.summary().querySelector('.simulator-state-dot')?.classList.contains('booted'), true);
    await booted.open();
    assert.ok(booted.device().open, 'The pill still opens the simulator control when an app is not selected');
    const offline = booted.document.querySelector<HTMLSelectElement>('#device')!;
    await booted.act(async () => { offline.value = ''; offline.dispatchEvent(new booted.dom.window.Event('change', {bubbles: true})); });
    assert.equal(booted.summary().textContent, 'iPhone 16 and 1 more booted · No app selected');
    await booted.act(async () => { offline.value = 'sim'; offline.dispatchEvent(new booted.dom.window.Event('change', {bubbles: true})); });
    const app = booted.document.querySelector<HTMLSelectElement>('#installed-app')!;
    await booted.act(async () => { app.value = 'com.apple.Preferences'; app.dispatchEvent(new booted.dom.window.Event('change', {bubbles: true})); });
    assert.equal(booted.summary().dataset.simulatorState, 'ready');
    assert.equal(booted.summary().textContent, 'iPhone 16 connected for Settings');
    assert.equal(booted.summary().querySelector('.simulator-state-dot')?.classList.contains('connected'), true);
    assert.ok(booted.device().querySelector('#device'));
    assert.ok(booted.device().querySelector('#installed-app'));
  } finally { await booted.close(); }

  const fromHealth = await mount(async path => {
    if (path === '/api/status') return Response.json({ready: true, devices: [], token: 'tok', tool: 'test'});
    if (path === '/api/health') return Response.json({
      ready: true, dismissed: true, workspaceCount: 1,
      checks: [{id: 'simulator', label: 'iOS simulator', status: 'ok', detail: 'iPhone 16 · Booted'}],
    });
    return Response.json({});
  });
  try {
    assert.equal(fromHealth.summary().dataset.simulatorState, 'booted');
    assert.equal(fromHealth.summary().textContent, 'iPhone 16 booted · No app selected');
    await fromHealth.open();
    assert.ok(fromHealth.device().open);
    assert.ok(fromHealth.document.querySelector('#device'));
  } finally { await fromHealth.close(); }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(next => { resolve = next; });
  return {promise, resolve};
}

async function mount(fetch: (path: string) => Promise<Response>) {
  const dom = new JSDOM('<div id="root"></div>', {url: 'http://localhost/'});
  const keys = ['window', 'document', 'HTMLElement', 'Event', 'IS_REACT_ACT_ENVIRONMENT', 'fetch', 'localStorage'] as const;
  const previous = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys) {
    Object.defineProperty(globalThis, key, {
      value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'fetch' ? fetch : Reflect.get(dom.window, key),
      configurable: true,
    });
  }
  const {act} = await import('react');
  const {App} = await import('../src/app.js');
  const {createRoot} = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => root.render(createElement(App)));
  const document = dom.window.document;
  return {
    dom,
    document,
    act,
    summary: () => document.querySelector<HTMLElement>('.simulator-state')!,
    device: () => document.querySelector<HTMLDetailsElement>('.device-toolbar')!,
    open: () => act(async () => { document.querySelector<HTMLElement>('.simulator-state')!.click(); }),
    close: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}
