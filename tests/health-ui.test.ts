import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
import {act, createElement} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import type {WorkbenchHealth} from '../server/health.js';
import {createRunner} from '../server/runner.js';
import {createScenarios} from '../server/scenarios.js';
import {Scenarios} from '../src/scenarios.js';
import {resetSidePanels} from '../src/side-panels.js';

const missing: WorkbenchHealth = {
  ready: false,
  dismissed: false,
  workspaceCount: 0,
  checks: [
    {id: 'xcode', label: 'Xcode / xcrun', status: 'ok', detail: 'Xcode 16.2 · simctl available'},
    {id: 'maestro', label: 'Maestro 2.11.0', status: 'missing', detail: 'Not installed in .tnt/tools/maestro', fix: 'Run bash scripts/setup.sh. It downloads Maestro 2.11.0 into the project. Java 17+ is required.'},
    {id: 'simulator', label: 'iOS simulator', status: 'missing', detail: 'No booted simulator', fix: 'Open Simulator, boot a device, then Refresh.'},
    {id: 'ai', label: 'AI provider', status: 'missing', detail: 'No key saved for OpenRouter', fix: 'Open Settings and save a key in the keychain or for this session. The key is never shown here.', summary: 'AI not configured', recommended: true},
  ],
};

const ready: WorkbenchHealth = {
  ready: true,
  dismissed: false,
  workspaceCount: 0,
  checks: [
    {id: 'xcode', label: 'Xcode / xcrun', status: 'ok', detail: 'Xcode 16.2 · simctl available'},
    {id: 'maestro', label: 'Maestro 2.11.0', status: 'ok', detail: '2.11.0 in .tnt/tools/maestro · Java 17'},
    {id: 'simulator', label: 'iOS simulator', status: 'ok', detail: 'iPhone 16 · Booted'},
    {id: 'ai', label: 'AI provider', status: 'ok', detail: 'OpenRouter key saved in keychain', summary: 'OpenRouter configured', recommended: true},
  ],
};

test('first-run health card, dismissal, sample project, and unchanged Ask AI settings results', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tnt-health-ui-'));
  const service = createScenarios({root: directory, runner: createRunner({artifactDirectory: join(directory, 'launches'), execute: async () => ({stdout: '{}', stderr: ''})}), maestro: {version: async () => '2.11.0', run: async () => { throw new Error('health UI does not run Maestro'); }}});
  const dom = new JSDOM('<div id="root"></div>', {url: 'http://127.0.0.1/'});
  const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT', 'fetch', 'navigator'] as const;
  const previous = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  class ResizeObserver { observe() {} disconnect() {} unobserve() {} }
  const fetch = async (path: string, options?: {body?: string}) => {
    const body = options?.body ? JSON.parse(options.body) as Record<string, unknown> : undefined;
    if (path === '/api/workspaces/sample') return Response.json(await service.createSampleWorkspace());
    if (path === '/api/canvas/references') return Response.json(await service.references(body as {yaml: string}));
    if (typeof path === 'string' && /\/api\/workspaces\/[0-9a-f-]{36}\/view$/.test(path)) return Response.json(body ?? {});
    if (path === '/api/ai/config') return Response.json({settingsRevision: 0, selected: 'openrouter', providers: {openrouter: {model: '', configured: false, credentialRevision: 0, storageAvailable: true}, 'openai-compatible': {model: '', configured: false, credentialRevision: 0, storageAvailable: true, baseUrl: 'https://api.openai.com/v1'}, copilot: {model: 'auto'}}});
    return Response.json({references: [], diagnostics: []});
  };
  for (const key of keys) Object.defineProperty(globalThis, key, {value: key === 'fetch' ? fetch : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'ResizeObserver' ? ResizeObserver : Reflect.get(dom.window, key), configurable: true});
  let root: Root = createRoot(dom.window.document.getElementById('root')!);
  const document = dom.window.document;
  let health: WorkbenchHealth = missing;
  const render = () => act(async () => { root.render(createElement(Scenarios, {token: 'local', deviceId: '', bundleId: '', launchBusy: false, onRunning: () => {}, health, onDismissHealth: () => { health = {...health, dismissed: true}; }, onHealthRefresh: () => {}})); });
  const remount = async () => {
    await act(async () => { root.unmount(); });
    root = createRoot(document.getElementById('root')!);
    await render();
  };
  const click = async (label: string) => act(async () => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === label);
    assert.ok(button, label);
    button.click();
    await new Promise(resolve => setImmediate(resolve));
  });
  try {
    resetSidePanels();
    await render();
    const card = () => document.querySelector('[data-testid="health-card"]');
    assert.ok(card());
    assert.match(card()!.textContent ?? '', /This Mac needs a few things/);
    assert.match(card()!.textContent ?? '', /Two items are required before a run/);
    assert.match(card()!.textContent ?? '', /Run bash scripts\/setup\.sh/);
    assert.match(card()!.textContent ?? '', /Open Simulator, boot a device, then Refresh/);
    assert.match(card()!.textContent ?? '', /The key is never shown here/);
    assert.equal(document.querySelector('[data-testid="ai-flow-field"]'), null);
    assert.equal(document.querySelector('[data-testid="results-pill"]')?.getAttribute('aria-label'), 'Results');
    assert.match(document.querySelector('[aria-label="Manage workspace"]')?.textContent ?? '', /No workspace open/);

    await click('Skip for now');
    await render();
    assert.equal(card(), null, 'dismiss hides the card');
    health = {...missing, dismissed: true};
    await remount();
    assert.equal(document.querySelector('[data-testid="health-card"]'), null, 'dismissal is still hidden on the next open');

    health = ready;
    await remount();
    assert.match(document.querySelector('[data-testid="health-card"]')?.textContent ?? '', /This Mac is ready/);
    assert.match(document.body.textContent ?? '', /Try the sample project/);
    await click('Try the sample project');
    for (let attempt = 0; attempt < 100; attempt++) {
      const opened = /Sample/.test(document.querySelector('[aria-label="Manage workspace"]')?.textContent ?? '')
        && document.querySelector('[data-testid="health-card"]') === null
        && document.querySelector('[data-testid="ai-flow-field"]') !== null
        && (document.body.textContent ?? '').includes('Home')
        && (document.body.textContent ?? '').includes('Detail');
      if (opened) break;
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    }
    assert.match(document.querySelector('[aria-label="Manage workspace"]')?.textContent ?? '', /Sample/);
    assert.equal(document.querySelector('[data-testid="health-card"]'), null);
    assert.ok(document.querySelector('[data-testid="ai-flow-field"]'), 'Ask AI stays available once a workspace is open');
    assert.equal(document.querySelector('[data-testid="results-pill"]')?.textContent?.includes('Results'), true);
    assert.ok(document.body.textContent?.includes('Home'));
    assert.ok(document.body.textContent?.includes('Detail'));

    await click('Manage workspace');
    const settings = document.querySelector('[data-testid="workspace-settings"]');
    assert.equal(settings?.textContent?.includes('Settings'), true);
    assert.equal(settings?.querySelector('.ws-settings-kbd')?.textContent, '⌘,');
    assert.equal(document.querySelector('[data-testid="check-this-mac"]')?.textContent?.includes('Check this Mac'), true);
    await click('Check this Mac');
    const sheet = document.querySelector('[data-testid="health-sheet"]');
    assert.ok(sheet);
    assert.match(sheet?.textContent ?? '', /Check this Mac/);
    assert.match(sheet?.textContent ?? '', /Ready to run · OpenRouter configured/);
    assert.equal(document.querySelector('[data-testid="ai-settings"]'), null);
    assert.equal(document.querySelector('[data-testid="results-sheet"]'), null);
  } finally {
    await act(async () => { root.unmount(); });
    resetSidePanels();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await rm(directory, {recursive: true, force: true});
  }
});
