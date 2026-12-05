import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {classifyTargets, normalizeTargetLabel, type ResolveTarget} from '../server/authoring/resolve-targets.js';
import {createPicker, literalTextMatches, type Candidate} from '../server/picker.js';
import {createApiHandler} from '../server/http.js';
import {createRunner} from '../server/runner.js';
import {authoringFixture} from './authoring-helpers.js';
import type {FlowDraft} from '../server/authoring/types.js';

function candidate(id: string, text: string, extra: Partial<Candidate> = {}): Candidate {
  return {id, text, textLabels: extra.textLabels ?? (text ? [text] : []), identifier: '', enabled: true, bounds: {x: 0, y: 0, width: 40, height: 20}, ...extra};
}

function classify(candidates: Candidate[], targets: ResolveTarget[]) {
  return classifyTargets(candidates, targets, literalTextMatches);
}

test('normalize collapses case and whitespace without treating different words as equal', () => {
  assert.equal(normalizeTargetLabel('  Checkout\nButton '), 'checkout button');
  assert.notEqual(normalizeTargetLabel('Checkout button'), normalizeTargetLabel('Continue to checkout'));
});

test('a single exact label binds, and a case or whitespace difference binds the element text', () => {
  const candidates = [
    candidate('orders', 'Orders'),
    candidate('checkout', 'Continue to checkout'),
    candidate('summary', 'Order summary'),
  ];
  const exact = classify(candidates, [{key: 'orders-step', label: 'Orders'}]);
  assert.equal(exact[0].status, 'bound');
  assert.equal(exact[0].match, 'exact');
  assert.deepEqual(exact[0].selector, {target: 'text', match: 'exact', value: 'Orders'});
  assert.equal(exact[0].candidateId, 'orders');
  assert.equal(exact[0].suggestions.length, 0);

  const normalized = classify(candidates, [{key: 'summary-step', label: '  order   summary '}]);
  assert.equal(normalized[0].status, 'bound');
  assert.equal(normalized[0].match, 'normalized');
  assert.equal(normalized[0].selector?.value, 'Order summary');
});

test('two equal labels stay ambiguous and a shared word is only a suggestion', () => {
  const candidates = [
    candidate('promo-a', 'Promo code', {bounds: {x: 0, y: 0, width: 10, height: 10}}),
    candidate('promo-b', 'Promo code', {bounds: {x: 20, y: 0, width: 10, height: 10}}),
    candidate('checkout', 'Continue to checkout'),
    candidate('orders', 'Orders'),
  ];
  const [ambiguous, missing] = classify(candidates, [
    {key: 'promo', label: 'Promo code'},
    {key: 'title', label: 'Checkout button'},
  ]);
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.selector, undefined);
  assert.deepEqual(ambiguous.candidates.map(item => item.id).sort(), ['promo-a', 'promo-b']);
  assert.equal(ambiguous.candidates.every(item => item.unique === false), true);
  assert.equal(missing.status, 'none');
  assert.equal(missing.selector, undefined);
  assert.equal(missing.candidates.length, 0);
  assert.equal(missing.suggestions.find(item => item.text === 'Continue to checkout')?.quality, 'partial');
  assert.equal(missing.suggestions.find(item => item.text === 'Continue to checkout')?.unique, true);
  assert.equal(missing.suggestions.some(item => item.quality === 'weak'), true);
});

test('a parent and child with the same text bind the deepest element the picker would hit', () => {
  const parent = candidate('parent', 'Orders', {bounds: {x: 0, y: 0, width: 80, height: 40}});
  const child = candidate('child', 'Orders', {parentId: 'parent', bounds: {x: 4, y: 4, width: 40, height: 20}});
  const [bound] = classify([parent, child], [{key: 'orders', label: 'Orders'}]);
  assert.equal(bound.status, 'bound');
  assert.equal(bound.candidateId, 'child');
});

test('an empty label and a blank screen bind nothing', () => {
  const [empty] = classify([candidate('home', 'Home')], [{key: 'blank', label: '   '}]);
  assert.equal(empty.status, 'none');
  assert.equal(empty.suggestions.length, 0);
  const [none] = classify([candidate('blank', '')], [{key: 'home', label: 'Home'}]);
  assert.equal(none.status, 'none');
});

const deviceId = 'E5C92F6E-40DC-493C-93B4-469E67193736';
const node = (text: string, bounds: string, children: unknown[] = [], id = '') => ({attributes: {accessibilityText: text, text, 'resource-id': id, bounds}, children});
const hierarchy = JSON.stringify(node('', '[0,0][0,0]', [node('App', '[0,0][393,852]', [
  node('Orders', '[16,400][120,440]'),
  node('Continue to checkout', '[16,500][220,540]'),
  node('Promo code', '[16,600][140,640]'),
  node('Promo code', '[200,600][320,640]'),
])]));
const png = Buffer.alloc(24);
Buffer.from('89504e470d0a1a0a', 'hex').copy(png);
png.writeUInt32BE(1179, 16);
png.writeUInt32BE(2556, 20);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'tnt-resolve-'));
  const runner = createRunner({artifactDirectory: root, inspector: {version: async () => '2.11.0', hierarchy: async () => hierarchy}, execute: async (_file, args) => {
    if (args.includes('screenshot')) await writeFile(args.at(-1)!, png);
    return {stdout: args.includes('list') ? JSON.stringify({devices: {iOS: [{udid: deviceId, name: 'iPhone 15', state: 'Booted', isAvailable: true}]}}) : '', stderr: ''};
  }});
  return {runner, root};
}

test('the resolve endpoint classifies the current capture and does not write', async () => {
  const {runner, root} = await fixture();
  try {
    const capture = await runner.picker.capture({deviceId});
    const before = structuredClone(capture.candidates);
    const resolved = runner.picker.resolve({captureId: capture.id, targets: [
      {key: 'orders', label: 'Orders'},
      {key: 'checkout', label: 'checkout button'},
      {key: 'promo', label: 'Promo code'},
    ]});
    assert.equal(resolved.captureId, capture.id);
    assert.equal(resolved.deviceName, 'iPhone 15');
    assert.equal(resolved.results.find(item => item.key === 'orders')?.status, 'bound');
    assert.equal(resolved.results.find(item => item.key === 'checkout')?.status, 'none');
    assert.equal(resolved.results.find(item => item.key === 'promo')?.status, 'ambiguous');
    assert.deepEqual(capture.candidates, before);
    const again = runner.picker.resolve({captureId: capture.id, targets: [{key: 'orders', label: 'Orders'}]});
    assert.equal(again.results[0].status, 'bound');
    assert.throws(() => runner.picker.resolve({captureId: capture.id, targets: [{key: 'orders', label: 'Orders'}, {key: 'orders', label: 'Again'}]}), /unique/i);
  } finally { await rm(root, {recursive: true, force: true}); }
});

test('POST /api/picker/resolve reads a capture and rejects an expired one', async t => {
  const {runner, root} = await fixture();
  const server = createServer(createApiHandler(runner, root));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const base = `http://127.0.0.1:${address.port}`;
  const token = ((await (await fetch(`${base}/api/status`)).json()) as {token: string}).token;
  const post = (path: string, body: unknown) => fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json', origin: base, 'x-tnt-token': token}, body: JSON.stringify(body)});
  try {
    const captured = await post('/api/picker/captures', {deviceId});
    assert.equal(captured.status, 200);
    const capture = await captured.json() as {id: string};
    const resolved = await post('/api/picker/resolve', {captureId: capture.id, targets: [{key: 'orders', label: 'Orders'}]});
    assert.equal(resolved.status, 200);
    const body = await resolved.json() as {results: {status: string; selector?: {value: string}}[]; workspace?: unknown};
    assert.equal(body.results[0].status, 'bound');
    assert.equal(body.results[0].selector?.value, 'Orders');
    assert.equal(body.workspace, undefined);
    const realNow = Date.now();
    t.mock.method(Date, 'now', () => realNow + 130_000);
    const expired = await post('/api/picker/resolve', {captureId: capture.id, targets: [{key: 'orders', label: 'Orders'}]});
    assert.equal(expired.status, 400);
    assert.match((await expired.json() as {error: string}).error, /expired/i);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, {recursive: true, force: true});
  }
});

test('an applied unresolved target keeps its description off the executable YAML', async () => {
  const f = await authoringFixture();
  try {
    const draft: FlowDraft = {
      schemaVersion: 1, mode: 'createScenario', name: 'Checkout flow', appId: 'com.example.TnTProof', parameters: [],
      execution: {setup: {kind: 'launchApp'}, handlerRefs: [], mock: {kind: 'none'}},
      screens: [{key: 'home', kind: 'create', title: 'Home'}],
      visits: [{key: 'homeVisit', screenKey: 'home', operations: [
        {key: 'seeOrders', kind: 'tap', target: {kind: 'unresolved', description: 'Orders'}, destination: {kind: 'stay'}},
        {key: 'typeName', kind: 'input', value: {kind: 'unresolved', description: 'the name'}},
      ]}],
      scripts: [], assumptions: [],
    };
    const revision = f.workspace.metadata?.revision ?? 0;
    const context = await f.service.authoring.context({workspaceId: f.workspace.id, expectedRevision: revision});
    const preview = await f.service.authoring.preview({workspaceId: f.workspace.id, expectedRevision: revision, contextId: context.contextId, draft});
    assert.equal(preview.applicable, true, preview.diagnostics.map(item => item.message).join('\n'));
    await f.service.authoring.apply({workspaceId: f.workspace.id, expectedRevision: revision, previewId: preview.previewId, idempotencyKey: 'remember-label', acknowledgedAssumptionKeys: []});
    const saved = await f.service.workspace(f.workspace.id);
    const tap = saved.canvas?.screens.flatMap(screen => screen.tests).find(test => test.label === 'Tap');
    assert.ok(tap);
    assert.equal((tap as {pendingTarget?: string}).pendingTarget, 'Orders');
    assert.equal(tap.tap?.value, '');
    assert.equal(saved.yaml.includes('Orders'), false);
    const input = saved.canvas?.screens.flatMap(screen => screen.tests).find(test => test.input === '');
    assert.equal((input as {pendingTarget?: string} | undefined)?.pendingTarget, undefined);
  } finally { await f.cleanup(); }
});
