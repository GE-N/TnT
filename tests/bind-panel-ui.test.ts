import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {act, createElement, type ReactNode} from 'react';
import type {FlowElementStep} from '../src/bind-targets.js';
import {flowElementSteps} from '../src/bind-targets.js';
import type {CanvasGraph} from '../server/canvas.js';

const steps: FlowElementStep[] = [
  {id: 'orders', visitId: 'visit-1', number: 1, command: 'Tap', pendingTarget: 'Orders', value: 'Orders', unresolved: false},
  {id: 'checkout', visitId: 'visit-1', number: 2, command: 'Tap', pendingTarget: 'Continue to checkout', value: '', unresolved: true},
  {id: 'summary', visitId: 'visit-1', number: 3, command: 'Check visible', pendingTarget: 'Order summary title', value: '', unresolved: true},
  {id: 'promo', visitId: 'visit-2', number: 5, command: 'Tap', pendingTarget: 'Promo code', value: '', unresolved: true},
];

const capture = {id: '11111111-1111-1111-1111-111111111111', deviceId: 'device', deviceName: 'iPhone 15', capturedAt: '2026-12-05T05:41:00.000Z', expiresAt: '2026-12-05T05:43:00.000Z', width: 200, height: 400, hierarchyAt: '', screenshotAt: '', toolVersion: '2.11.0', candidates: []};

function report() {
  return {captureId: capture.id, deviceName: 'iPhone 15', capturedAt: capture.capturedAt, expiresAt: capture.expiresAt, width: 200, height: 400, results: [
    {key: 'checkout', label: 'Continue to checkout', status: 'bound', match: 'exact', selector: {target: 'text', match: 'exact', value: 'Continue to checkout'}, candidateId: 'checkout-el', candidates: [{id: 'checkout-el', text: 'Continue to checkout', quality: 'exact', unique: true, selector: {target: 'text', match: 'exact', value: 'Continue to checkout'}}], suggestions: []},
    {key: 'summary', label: 'Order summary title', status: 'none', candidates: [], suggestions: []},
    {key: 'promo', label: 'Promo code', status: 'ambiguous', candidates: [
      {id: 'promo-a', text: 'Promo code', quality: 'exact', unique: false, selector: {target: 'text', match: 'exact', value: 'Promo code'}},
      {id: 'promo-b', text: 'Promo code', quality: 'exact', unique: false, selector: {target: 'text', match: 'exact', value: 'Promo code'}},
    ], suggestions: []},
  ]};
}

async function mount(node: ReactNode, fetchImpl: typeof fetch) {
  const dom = new JSDOM('<div id="root"></div>', {url: 'http://127.0.0.1/'});
  const keys = ['window', 'document', 'HTMLElement', 'Event', 'Node', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'fetch'];
  const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of keys) Object.defineProperty(globalThis, key, {value: key === 'fetch' ? fetchImpl : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key), configurable: true});
  const {createRoot} = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root.render(node); });
  return {dom, root, async cleanup() { await act(async () => root.unmount()); dom.window.close(); for (const [key, descriptor] of descriptors) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } }};
}

test('auto-bind writes only the unique match and leaves ambiguous or missing labels for the user', async () => {
  const calls: {path: string; body?: unknown}[] = [];
  const updates: {testId: string; value: string}[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({path, body});
    if (path === '/api/picker/captures') return Response.json(capture);
    if (path === '/api/picker/resolve') return Response.json(report());
    return Response.json({error: 'unexpected ' + path}, {status: 500});
  };
  const {BindPanel} = await import('../src/bind-panel.js');
  const view = await mount(createElement(BindPanel, {
    flowName: 'Checkout flow', steps, token: 'token', deviceId: 'device', yaml: 'appId: com.example.App\n---\n', runLocked: false,
    onBind: next => updates.push(...next.map(item => ({testId: item.testId, value: item.selector.value}))),
    onBusy: () => {}, onClose: () => {},
  }), fetchImpl as typeof fetch);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.deepEqual(updates, [{testId: 'checkout', value: 'Continue to checkout'}]);
    assert.equal(calls.some(call => call.path === '/api/ai/generations'), false);
    const text = view.dom.window.document.body.textContent ?? '';
    assert.match(text, /Checkout flow/);
    assert.match(text, /Auto-bind results/);
    assert.match(text, /Undo bind/);
    assert.match(text, /Not on this screen/);
    assert.match(text, /Several elements match/);
    const choose = [...view.dom.window.document.querySelectorAll('button')].find(button => button.textContent?.includes('Choose yourself') && button.closest('li')?.textContent?.includes('Promo code'));
    assert.ok(choose);
    await act(async () => { choose.click(); });
    assert.match(view.dom.window.document.body.textContent ?? '', /AI described it as “Promo code”/);
    const useThis = [...view.dom.window.document.querySelectorAll('button')].filter(button => button.textContent === 'Use this');
    assert.equal(useThis.length, 2);
    assert.equal(useThis.every(button => (button as HTMLButtonElement).disabled), true);
  } finally { await view.cleanup(); }
});

test('a locked run does not read the simulator or bind an element', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; return Response.json({error: 'should not be called'}, {status: 500}); };
  const {BindPanel} = await import('../src/bind-panel.js');
  const view = await mount(createElement(BindPanel, {
    flowName: 'Checkout flow', steps, token: 'token', deviceId: 'device', yaml: '', runLocked: true,
    onBind: () => { throw new Error('locked runs must not bind'); },
    onBusy: () => {}, onClose: () => {},
  }), fetchImpl as typeof fetch);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    assert.equal(called, false);
    assert.match(view.dom.window.document.body.textContent ?? '', /While a run is active, elements cannot be bound/);
    assert.match(view.dom.window.document.body.textContent ?? '', /editing is locked/);
  } finally { await view.cleanup(); }
});

test('flow steps keep unresolved descriptions and skip input rows', () => {
  const reference = {kind: 'step' as const, file: 'flow.yaml', index: 0, fingerprint: 'draft'};
  const graph: CanvasGraph = {screens: [{id: 'home', title: 'Home', x: 0, y: 0, tests: [
    Object.assign({id: 'tap', label: 'Tap', role: 'action' as const, reference, tap: {target: 'text' as const, match: 'exact' as const, value: ''}}, {pendingTarget: 'Orders'}),
    {id: 'input', label: 'Input', role: 'action', reference, input: ''},
    {id: 'check', label: 'Check', role: 'assertion', reference, check: {visibility: 'visible', target: 'text', match: 'exact', value: 'Home'}},
  ]}], edges: [], paths: [{id: 'path', name: 'Checkout flow', screenId: 'home', edgeIds: [], visits: [{id: 'visit', operationIds: ['tap', 'input', 'check']}]}]};
  const found = flowElementSteps(graph, 'path');
  assert.deepEqual(found.map(step => step.command), ['Tap', 'Check visible']);
  assert.equal(found[0].unresolved, true);
  assert.equal(found[0].pendingTarget, 'Orders');
  assert.equal(found[1].unresolved, false);
});
