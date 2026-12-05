import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {collectHealth, readAiHealth, type HealthCommand, type HealthDependencies} from '../server/health.js';
import {createRunner} from '../server/runner.js';
import {createScenarios} from '../server/scenarios.js';
import {createApiHandler} from '../server/http.js';

const maestroFile = '/repo/.tnt/tools/maestro/bin/maestro';
const javaHome = '/jdk-17';

function command(replies: Record<string, {stdout?: string; stderr?: string; code?: string}>): HealthCommand {
  return async (file, args) => {
    const key = `${file} ${args.join(' ')}`;
    const reply = replies[key];
    if (!reply) throw Object.assign(new Error('not found: ' + key), {code: 'ENOENT'});
    if (reply.code) throw Object.assign(new Error(reply.stderr || reply.code), {code: reply.code, stderr: reply.stderr ?? '', stdout: reply.stdout ?? ''});
    return {stdout: reply.stdout ?? '', stderr: reply.stderr ?? ''};
  };
}

function probe(overrides: HealthDependencies = {}) {
  return collectHealth({
    env: {HOME: '/home/tester', PATH: '/usr/bin', TMPDIR: '/tmp'},
    command: command({}),
    access: async () => { throw Object.assign(new Error('missing'), {code: 'ENOENT'}); },
    devices: async () => { throw Object.assign(new Error('xcrun missing'), {code: 'ENOENT'}); },
    maestroFile,
    ...overrides,
  });
}

const xcodeOk = {
  '/usr/bin/xcrun --find simctl': {stdout: '/usr/bin/simctl\n'},
  '/usr/bin/xcrun xcodebuild -version': {stdout: 'Xcode 16.2\nBuild version 16C5032a\n'},
};
const javaOk = {
  [`${javaHome}/bin/java -version`]: {stderr: 'openjdk version "17.0.13" 2024-10-15\n'},
};
const maestroOk = {[`${maestroFile} --version`]: {stdout: '2.11.0\n'}};

function readyDeps(extra: HealthDependencies = {}): HealthDependencies {
  return {
    env: {HOME: '/home/tester', PATH: '/usr/bin', TMPDIR: '/tmp', JAVA_HOME: javaHome},
    command: command({...xcodeOk, ...javaOk, ...maestroOk}),
    access: async () => {},
    devices: async () => [{id: 'sim', name: 'iPhone 16', runtime: 'iOS-18'}],
    maestroFile,
    ai: async () => ({selected: 'openrouter', configured: true, keySource: 'keychain', apiKey: 'sk-live-secret-value'}),
    ...extra,
  };
}

function assertNoSecrets(value: unknown) {
  const text = JSON.stringify(value);
  assert.equal(text.includes('sk-'), false);
  assert.equal(text.includes('gho_'), false);
  assert.equal(text.includes('apiKey'), false);
  assert.equal(/"(secret|token|authorization|password|key)"/.test(text), false);
  assert.equal(text.includes('/home/tester'), false);
  assert.equal(text.includes('JAVA_HOME'), false);
}

test('xcrun missing is reported without a booted simulator', async () => {
  const report = await probe();
  assert.equal(report.ready, false);
  assert.equal(report.checks.find(check => check.id === 'xcode')?.status, 'missing');
  assert.match(report.checks.find(check => check.id === 'xcode')?.detail ?? '', /simctl not found|Command Line Tools/);
  assert.match(report.checks.find(check => check.id === 'xcode')?.fix ?? '', /DEVELOPER_DIR/);
  assert.equal(report.checks.find(check => check.id === 'simulator')?.detail, 'No booted simulator');
  assertNoSecrets(report);
});

test('Xcode can be ready while no simulator is booted', async () => {
  const report = await probe({
    command: command(xcodeOk),
    devices: async () => [],
  });
  const xcode = report.checks.find(check => check.id === 'xcode');
  const simulator = report.checks.find(check => check.id === 'simulator');
  assert.equal(xcode?.status, 'ok');
  assert.equal(xcode?.detail, 'Xcode 16.2 · simctl available');
  assert.equal(simulator?.status, 'missing');
  assert.equal(simulator?.detail, 'No booted simulator');
  assert.match(simulator?.fix ?? '', /Open Simulator/);
  assert.equal(report.ready, false);
});

test('a Maestro binary with the wrong version is missing', async () => {
  const report = await probe({
    ...readyDeps(),
    command: command({...xcodeOk, ...javaOk, [`${maestroFile} --version`]: {stdout: '2.10.0\n'}}),
  });
  const maestro = report.checks.find(check => check.id === 'maestro');
  assert.equal(maestro?.status, 'missing');
  assert.equal(maestro?.detail, 'Found 2.10.0');
  assert.match(maestro?.fix ?? '', /bash scripts\/setup.sh/);
  assert.equal(report.ready, false);
});

test('Java missing is reported when Maestro itself is present', async () => {
  const report = await probe({
    env: {HOME: '/home/tester', PATH: '/usr/bin', TMPDIR: '/tmp'},
    command: command({...xcodeOk, '/usr/libexec/java_home -v 17': {code: 'ENOENT', stderr: 'Unable to locate a Java Runtime'}}),
    access: async path => { if (path !== maestroFile) throw Object.assign(new Error('missing'), {code: 'ENOENT'}); },
    devices: async () => [{id: 'sim', name: 'iPhone 16', runtime: 'iOS'}],
    maestroFile,
  });
  const maestro = report.checks.find(check => check.id === 'maestro');
  assert.equal(maestro?.status, 'missing');
  assert.match(maestro?.detail ?? '', /Java 17\+/);
  assert.match(maestro?.fix ?? '', /JAVA_HOME/);
  assert.equal(report.checks.find(check => check.id === 'xcode')?.status, 'ok');
  assert.equal(report.checks.find(check => check.id === 'simulator')?.status, 'ok');
});

test('required tools ready does not include secret fields', async () => {
  const report = await probe(readyDeps());
  assert.equal(report.ready, true);
  assert.equal(report.checks.find(check => check.id === 'maestro')?.detail, '2.11.0 in .tnt/tools/maestro · Java 17');
  assert.equal(report.checks.find(check => check.id === 'simulator')?.detail, 'iPhone 16 · Booted');
  const ai = report.checks.find(check => check.id === 'ai');
  assert.equal(ai?.status, 'ok');
  assert.equal(ai?.detail, 'OpenRouter key saved in keychain');
  assert.equal(ai?.summary, 'OpenRouter configured');
  assert.equal(ai?.recommended, true);
  assertNoSecrets(report);
});

test('AI configured false and Copilot sign-in are status only', async () => {
  const missing = await probe(readyDeps({ai: async () => ({selected: 'openrouter', configured: false, apiKey: 'sk-not-shown'})}));
  const row = missing.checks.find(check => check.id === 'ai');
  assert.equal(missing.ready, true);
  assert.equal(row?.status, 'missing');
  assert.equal(row?.detail, 'No key saved for OpenRouter');
  assert.match(row?.fix ?? '', /never shown/);
  assert.equal(row?.summary, 'AI not configured');
  assertNoSecrets(missing);

  const signedIn = await probe(readyDeps({ai: async () => ({selected: 'copilot', signedIn: true, installed: true, login: 'octocat', token: 'gho_secret'})}));
  assert.equal(signedIn.checks.find(check => check.id === 'ai')?.status, 'ok');
  assert.equal(signedIn.checks.find(check => check.id === 'ai')?.detail, 'GitHub Copilot is signed in');
  assert.equal(signedIn.checks.find(check => check.id === 'ai')?.summary, 'Copilot configured');
  assertNoSecrets(signedIn);

  const signedOut = await probe(readyDeps({ai: async () => ({selected: 'copilot', signedIn: false, installed: true})}));
  assert.equal(signedOut.checks.find(check => check.id === 'ai')?.status, 'missing');
  assert.match(signedOut.checks.find(check => check.id === 'ai')?.fix ?? '', /copilot login/);
  assertNoSecrets(signedOut);
});

test('readAiHealth drops anything except status fields', () => {
  const health = readAiHealth({selected: 'openai-compatible', configured: true, keySource: 'session', apiKey: 'sk-drop-me', secret: 'no'});
  assert.deepEqual(health, {selected: 'openai-compatible', configured: true, keySource: 'session', installed: false, signedIn: false});
});

test('GET /api/health requires a session and remembers dismissal without secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tnt-health-'));
  const runner = createRunner({artifactDirectory: join(root, 'launches'), execute: async () => { throw Object.assign(new Error('no xcrun'), {code: 'ENOENT'}); }});
  const scenarios = createScenarios({root, runner, maestro: {version: async () => '2.11.0', run: async () => { throw new Error('not used'); }}});
  const server = createServer(createApiHandler(runner, join(root, 'launches'), undefined, scenarios));
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    assert.equal((await fetch(base + '/api/health')).status, 403);
    const {token} = await (await fetch(base + '/api/status')).json() as {token: string};
    const headers = {'X-TnT-Token': token, Origin: base, 'Content-Type': 'application/json'};
    const first = await (await fetch(base + '/api/health', {headers})).json() as {ready: boolean; dismissed: boolean; workspaceCount: number; checks: {id: string}[]};
    assert.equal(first.ready, false);
    assert.equal(first.dismissed, false);
    assert.equal(first.workspaceCount, 0);
    assert.deepEqual(first.checks.map(check => check.id), ['xcode', 'maestro', 'simulator', 'ai']);
    assertNoSecrets(first);
    assert.equal((await fetch(base + '/api/health/dismiss', {method: 'POST', headers, body: '{}'})).status, 200);
    const again = await (await fetch(base + '/api/health', {headers})).json() as {dismissed: boolean};
    assert.equal(again.dismissed, true);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(root, {recursive: true, force: true});
  }
});
