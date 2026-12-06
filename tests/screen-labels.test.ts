import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {SCREEN_LABEL_BYTE_LIMIT, SCREEN_LABEL_CHARS, SCREEN_LABEL_LIMIT, screenLabelsFromHierarchy, capLabels} from '../server/authoring/screen-labels.js';
import {createAi} from '../server/ai/index.js';
import {REQUEST_BYTE_LIMIT, packPrompt} from '../server/ai/prompt.js';
import {createFakeProvider} from '../server/ai/providers/fake.js';
import type {FlowDraft} from '../server/authoring/types.js';
import {InspectionCleanupError} from '../server/picker.js';
import {createRunner} from '../server/runner.js';
import {authoringFixture} from './authoring-helpers.js';

const deviceId = 'E5C92F6E-40DC-493C-93B4-469E67193736';
const secret = 'ada@example.com';
const password = 'secret-password';
const emptyContext = {screens: [], targets: [], setups: [], handlers: [], mocks: [], omissions: []};
const labelBlock = readFileSync(new URL('./fixtures/screen-label-prompt.txt', import.meta.url), 'utf8');

const element = (attributes: Record<string, string>, children: unknown[] = []) => ({attributes, children});

/** Orders and Home are unique. Cancel is repeated. Field values must not become labels. */
const hierarchy = {
  attributes: {bounds: '[0,0][0,0]'},
  children: [
    element({accessibilityText: 'Orders', bounds: '[0,0][40,20]'}),
    element({accessibilityText: 'Cancel', bounds: '[0,20][40,20]'}),
    element({accessibilityText: 'Cancel', bounds: '[0,40][40,20]'}),
    element({accessibilityText: 'Email', value: secret, class: 'XCUIElementTypeTextField', bounds: '[0,60][80,20]'}),
    element({value: password, class: 'XCUIElementTypeSecureTextField', bounds: '[0,80][80,20]'}),
    element({accessibilityText: secret, value: secret, class: 'XCUIElementTypeTextField', bounds: '[0,100][80,20]'}),
    element({accessibilityText: 'Home', bounds: '[0,120][40,20]'}, [
      element({accessibilityText: 'Details', bounds: '[0,140][40,20]'}),
    ]),
  ],
};

function memorySecrets() {
  const values = new Map<string, string>();
  return {values, async get(service: string) { return values.get(service); }, async set(service: string, value: string) { values.set(service, value); }, async delete(service: string) { values.delete(service); }};
}

function target(name: string, listed: boolean) {
  return listed
    ? {kind: 'selector' as const, selector: {target: 'text' as const, match: 'exact' as const, value: name}}
    : {kind: 'unresolved' as const, description: name};
}

function draftFor(user: string): FlowDraft {
  const listed = new Set<string>();
  const lines = user.split('\n');
  const start = lines.findIndex(line => line.startsWith('current screen labels '));
  if (start >= 0) {
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith('- ')) break;
      listed.add(line.slice(2));
    }
  }
  return {
    schemaVersion: 1, mode: 'createScenario', name: 'Orders', appId: 'com.example.TnTProof', parameters: [],
    execution: {setup: {kind: 'launchApp'}, handlerRefs: [], mock: {kind: 'none'}},
    screens: [{key: 'home', kind: 'create', title: 'Home'}],
    visits: [{key: 'homeVisit', screenKey: 'home', operations: [
      {key: 'seeHome', kind: 'checkVisible', target: target('Home', listed.has('Home'))},
      {key: 'openOrders', kind: 'tap', target: target('Orders', listed.has('Orders')), destination: {kind: 'stay'}},
      {key: 'seePromo', kind: 'checkVisible', target: {kind: 'unresolved', description: 'Promo code'}},
    ]}],
    scripts: [], assumptions: [],
  };
}

function boundCount(tests: {check?: {value?: string}; tap?: {value?: string}}[]) {
  return tests.filter(item => (item.check?.value || item.tap?.value || '').length > 0).length;
}

test('hierarchy labels keep unique visible names and drop field values', () => {
  const labels = screenLabelsFromHierarchy(hierarchy);
  assert.deepEqual(labels, {labels: ['Orders', 'Email', 'Home', 'Details'], omitted: 4});
  assert.equal(JSON.stringify(labels).includes(secret), false);
  assert.equal(JSON.stringify(labels).includes(password), false);
  const passwordField = screenLabelsFromHierarchy(element({accessibilityText: 'Password', value: password, class: 'XCUIElementTypeSecureTextField'}));
  assert.deepEqual(passwordField.labels, ['Password']);
  const leaked = screenLabelsFromHierarchy(element({accessibilityText: secret, value: secret}));
  assert.deepEqual(leaked, {labels: [], omitted: 1});
  const button = screenLabelsFromHierarchy(element({accessibilityText: 'Orders', value: 'Orders'}));
  assert.deepEqual(button.labels, ['Orders']);
  const huge = screenLabelsFromHierarchy(element({accessibilityText: 'Z'.repeat(SCREEN_LABEL_CHARS + 1)}));
  assert.deepEqual(huge, {labels: [], omitted: 1});
  assert.deepEqual(screenLabelsFromHierarchy(null), {labels: [], omitted: 0});
});

test('screen labels are capped by count and by bytes', () => {
  const many = Array.from({length: SCREEN_LABEL_LIMIT + 10}, (_, index) => `Row ${index}`);
  const counted = capLabels(many, 0);
  assert.equal(counted.labels.length, SCREEN_LABEL_LIMIT);
  assert.equal(counted.omitted, 10);
  const long = Array.from({length: 30}, (_, index) => `L${String(index).padStart(2, '0')}${'y'.repeat(SCREEN_LABEL_CHARS - 3)}`);
  assert.equal(long[0].length, SCREEN_LABEL_CHARS);
  const capped = capLabels(long, 0);
  const line = Buffer.byteLength(`- ${long[0]}\n`);
  assert.equal(capped.labels.length, Math.floor(SCREEN_LABEL_BYTE_LIMIT / line));
  assert.equal(capped.omitted, long.length - capped.labels.length);
  assert.ok(capped.labels.reduce((total, label) => total + Buffer.byteLength(`- ${label}\n`), 0) <= SCREEN_LABEL_BYTE_LIMIT);
});

test('the prompt snapshot includes capped labels and omits them when no screen was read', () => {
  const labels = screenLabelsFromHierarchy(hierarchy);
  const packed = packPrompt({prompt: 'Open orders', appId: 'com.example.TnTProof', context: emptyContext, screenLabels: labels});
  const block = packed.user.slice(packed.user.indexOf('current screen labels'));
  assert.equal(block + '\n', labelBlock);
  assert.equal(packed.user.includes(secret), false);
  assert.equal(packed.user.includes(password), false);
  assert.equal(packed.contextTrimmed, false);
  const absent = packPrompt({prompt: 'Open orders', appId: 'com.example.TnTProof', context: emptyContext});
  assert.equal(absent.user.includes('current screen labels'), false);
  assert.equal(absent.user, packed.user.replace(`\n${block}`, ''));
  const emptyScreen = packPrompt({prompt: 'Open orders', appId: 'com.example.TnTProof', context: emptyContext, screenLabels: {labels: [], omitted: 0}});
  assert.match(emptyScreen.user, /current screen labels 0:/);
  assert.equal(emptyScreen.user.includes('screen labels omitted'), false);
});

test('screen labels shrink to stay inside the request budget', () => {
  const labels = Array.from({length: 40}, (_, index) => `Item ${String(index).padStart(2, '0')} ${'x'.repeat(60)}`);
  const bare = packPrompt({prompt: 'Open orders', appId: 'com.example.TnTProof', context: emptyContext});
  const overhead = Buffer.byteLength(bare.system) + Buffer.byteLength(bare.user);
  const extraBytes = REQUEST_BYTE_LIMIT - overhead - 800;
  const packed = packPrompt({prompt: 'Open orders', appId: 'com.example.TnTProof', context: emptyContext, screenLabels: {labels, omitted: 2}, extraBytes});
  const shown = packed.user.split('\n').filter(line => line.startsWith('- Item ')).length;
  assert.equal(packed.contextTrimmed, true);
  assert.ok(shown > 0 && shown < labels.length);
  assert.match(packed.user, /screen labels omitted: \d+/);
  assert.ok(Buffer.byteLength(packed.system) + Buffer.byteLength(packed.user) + extraBytes <= REQUEST_BYTE_LIMIT);
});

test('the picker reads labels from hierarchy and does not echo a bad payload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tnt-screen-labels-'));
  const runner = createRunner({
    artifactDirectory: root,
    inspector: {version: async () => '2.11.0', hierarchy: async () => JSON.stringify(hierarchy)},
    execute: async (_file, args) => ({stdout: args.includes('list') ? JSON.stringify({devices: {iOS: [{udid: deviceId, name: 'iPhone', state: 'Booted', isAvailable: true}]}}) : '', stderr: ''}),
  });
  try {
    const first = await runner.picker.screenLabels(deviceId);
    const second = await runner.picker.screenLabels(deviceId);
    assert.deepEqual(first, screenLabelsFromHierarchy(hierarchy));
    assert.deepEqual(second, first);
    assert.equal(JSON.stringify(first).includes(secret), false);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('a hierarchy that cannot be parsed does not leak into the error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tnt-screen-labels-'));
  const runner = createRunner({
    artifactDirectory: root,
    inspector: {version: async () => '2.11.0', hierarchy: async () => `not-json ${password}`},
    execute: async (_file, args) => ({stdout: args.includes('list') ? JSON.stringify({devices: {iOS: [{udid: deviceId, name: 'iPhone', state: 'Booted', isAvailable: true}]}}) : '', stderr: ''}),
  });
  try {
    await assert.rejects(runner.picker.screenLabels(deviceId), (error: unknown) => {
      assert.equal((error as Error).message, 'Hierarchy could not be read.');
      assert.equal((error as Error).message.includes(password), false);
      return true;
    });
    await assert.rejects(runner.picker.screenLabels(deviceId), /Hierarchy could not be read/);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('a failed hierarchy cleanup keeps the device lock', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tnt-screen-labels-'));
  const runner = createRunner({
    artifactDirectory: root,
    inspector: {version: async () => '2.11.0', hierarchy: async () => { throw new InspectionCleanupError('cleanup failed'); }},
    execute: async (_file, args) => ({stdout: args.includes('list') ? JSON.stringify({devices: {iOS: [{udid: deviceId, name: 'iPhone', state: 'Booted', isAvailable: true}]}}) : '', stderr: ''}),
  });
  try {
    await assert.rejects(runner.picker.screenLabels(deviceId), InspectionCleanupError);
    await assert.rejects(runner.picker.screenLabels(deviceId), /ownership|already in progress/i);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('labels in the prompt bind those steps, and a missing screen leaves them unresolved', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tnt-screen-labels-'));
  const f = await authoringFixture();
  const logs: string[] = [];
  let seen = '';
  const runner = createRunner({
    artifactDirectory: root,
    inspector: {version: async () => '2.11.0', hierarchy: async () => JSON.stringify(hierarchy)},
    execute: async (_file, args) => ({stdout: args.includes('list') ? JSON.stringify({devices: {iOS: [{udid: deviceId, name: 'iPhone', state: 'Booted', isAvailable: true}]}}) : '', stderr: ''}),
  });
  const ai = createAi({
    root: f.root, authoring: f.service.authoring, readWorkspace: id => f.service.workspace(id), env: {}, secrets: memorySecrets(), log: line => logs.push(line),
    provider: createFakeProvider(({messages}) => {
      seen = messages.map(message => message.content).join('\n');
      return {kind: 'ok', text: JSON.stringify(draftFor(seen))};
    }),
    readScreenLabels: deviceId => runner.picker.screenLabels(deviceId),
  });
  try {
    await ai.ready;
    const input = {workspaceId: f.workspace.id, expectedRevision: f.workspace.metadata!.revision, prompt: 'Check home and open orders'};
    const without = await settle(ai, (await ai.start(input)).id);
    assert.equal(without.state, 'needsInfo');
    assert.equal(seen.includes('current screen labels'), false);
    assert.equal(selectorCount(without.draft), 0);

    const withScreen = await settle(ai, (await ai.start({...input, deviceId})).id);
    assert.equal(withScreen.state, 'needsInfo', JSON.stringify(withScreen.preview?.diagnostics ?? withScreen.error));
    assert.equal(withScreen.preview?.applicable, true);
    assert.equal(seen.includes(secret), false);
    assert.equal(seen.includes(password), false);
    assert.match(seen, /current screen labels 4:\n- Orders\n- Email\n- Home\n- Details/);
    const saved = await applyDraft(f, withScreen.previewId!);
    const tests = saved.canvas?.screens.flatMap(screen => screen.tests) ?? [];
    assert.equal(selectorCount(withScreen.draft), 2);
    assert.ok(boundCount(tests) > selectorCount(without.draft));
    assert.equal(boundCount(tests), 2);
    assert.equal(tests.find(item => item.tap)?.tap?.value, 'Orders');
    assert.equal((tests.find(item => item.tap) as {pendingTarget?: string}).pendingTarget, undefined);
    assert.equal(tests.some(item => item.check?.value === 'Home'), true);
    assert.equal(tests.some(item => (item as {pendingTarget?: string}).pendingTarget === 'Promo code'), true);
    assert.equal(saved.yaml.includes('Orders'), true);
    assert.equal(saved.yaml.includes('Promo'), false);
    const stored = JSON.stringify(withScreen) + logs.join('\n');
    assert.equal(stored.includes(secret), false);
    assert.equal(stored.includes(password), false);
  } finally {
    await ai.idle();
    await f.cleanup();
    await rm(root, {recursive: true, force: true});
  }
});

test('a screen read that fails still generates, without a label section', async () => {
  const f = await authoringFixture();
  let seen = '';
  const ai = createAi({
    root: f.root, authoring: f.service.authoring, readWorkspace: id => f.service.workspace(id), env: {}, secrets: memorySecrets(), log: () => {},
    provider: createFakeProvider(({messages}) => {
      seen = messages.map(message => message.content).join('\n');
      return {kind: 'ok', text: JSON.stringify(draftFor(seen))};
    }),
    readScreenLabels: async () => { throw new Error(`hierarchy failed ${password}`); },
  });
  try {
    await ai.ready;
    await assert.rejects(ai.start({workspaceId: f.workspace.id, expectedRevision: f.workspace.metadata!.revision, prompt: 'Open orders', deviceId: 'not-a-device'}), (error: unknown) => {
      assert.equal((error as {code?: string}).code, 'INVALID_ENVELOPE');
      return true;
    });
    const job = await settle(ai, (await ai.start({workspaceId: f.workspace.id, expectedRevision: f.workspace.metadata!.revision, prompt: 'Open orders', deviceId})).id);
    assert.equal(job.state, 'needsInfo');
    assert.equal(seen.includes('current screen labels'), false);
    assert.equal(seen.includes(password), false);
    const saved = await applyDraft(f, job.previewId!);
    assert.equal(boundCount(saved.canvas?.screens.flatMap(screen => screen.tests) ?? []), 0);
  } finally {
    await ai.idle();
    await f.cleanup();
  }
});

function selectorCount(draft: unknown) {
  const visits = draft && typeof draft === 'object' && 'visits' in draft ? (draft as FlowDraft).visits : [];
  return visits.flatMap(visit => visit.operations).filter(operation => 'target' in operation && operation.target.kind === 'selector').length;
}

async function settle<T extends {state: string; error?: {message?: string}; previewId?: string; draft?: unknown; preview?: {applicable?: boolean; diagnostics?: unknown}}>(ai: {get(id: string): Promise<T>}, id: string) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const job = await ai.get(id);
    if (job.state !== 'running') return job;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('generation did not finish');
}

async function applyDraft(f: Awaited<ReturnType<typeof authoringFixture>>, previewId: string) {
  const revision = f.workspace.metadata?.revision ?? 0;
  await f.service.authoring.apply({workspaceId: f.workspace.id, expectedRevision: revision, previewId, idempotencyKey: previewId, acknowledgedAssumptionKeys: []});
  return f.service.workspace(f.workspace.id);
}
