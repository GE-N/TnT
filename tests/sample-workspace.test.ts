import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {createApiHandler} from '../server/http.js';
import {createRunner} from '../server/runner.js';
import {createScenarios} from '../server/scenarios.js';

test('POST /api/workspaces/sample copies the bundled project and does not call a provider', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tnt-sample-'));
  let toolCalls = 0;
  const runner = createRunner({artifactDirectory: join(root, 'launches'), execute: async () => { throw new Error('sample creation does not need a simulator'); }});
  const scenarios = createScenarios({root, runner, maestro: {version: async () => { toolCalls++; return '2.11.0'; }, run: async () => { toolCalls++; throw new Error('not a run'); }}});
  const server = createServer(createApiHandler(runner, join(root, 'launches'), undefined, scenarios));
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    const {token} = await (await fetch(base + '/api/status')).json() as {token: string};
    const headers = {'X-TnT-Token': token, Origin: base, 'Content-Type': 'application/json'};
    const created = await (await fetch(base + '/api/workspaces/sample', {method: 'POST', headers, body: '{}'})).json() as {id: string; name: string; yaml: string; canvas?: {screens: {title: string}[]}; scenarios?: {name: string}[]};
    assert.equal(created.name, 'Sample');
    assert.match(created.yaml, /appId: com\.example\.Sample/);
    assert.deepEqual(created.canvas?.screens.map(screen => screen.title), ['Home', 'Detail']);
    assert.equal(created.scenarios?.[0]?.name, 'Open details');
    const opened = await (await fetch(base + '/api/workspaces/' + created.id, {headers})).json() as {name: string; yaml: string};
    assert.equal(opened.name, 'Sample');
    assert.match(opened.yaml, /com\.example\.Sample/);
    const library = await (await fetch(base + '/api/workspaces', {headers})).json() as {items: {name: string}[]};
    assert.equal(library.items.filter(item => item.name === 'Sample').length, 1);
    assert.equal(toolCalls, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(root, {recursive: true, force: true});
  }
});
