import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertCloudBaseUrl} from '../server/ai/config.js';
import {AiHttpError} from '../server/ai/errors.js';
import {isPrivateHost} from '../server/ai/private-host.js';
import {cloudBaseUrlProblem} from '../src/ai-settings.js';

const blocked = [
  'https://127.0.0.1/v1',
  'https://127.0.0.1./v1',
  'https://0177.0.0.1/v1',
  'https://0x7f.0.0.1/v1',
  'https://2130706433/v1',
  'https://127.1/v1',
  'https://localhost./v1',
  'https://localhost.localdomain/v1',
  'https://foo.localhost./v1',
  'https://0.0.0.0/v1',
  'https://10.1.2.3/v1',
  'https://192.168.1.1/v1',
  'https://172.16.0.1/v1',
  'https://100.64.1.1/v1',
  'https://169.254.169.254/v1',
  'https://[::1]/v1',
  'https://[::]/v1',
  'https://[::ffff:127.0.0.1]/v1',
  'https://[::ffff:7f00:1]/v1',
  'https://[::ffff:169.254.169.254]/v1',
  'https://[::ffff:10.8.0.4]/v1',
  'https://[fe80::1]/v1',
  'https://[fe90::1]/v1',
  'https://[febf::1]/v1',
  'https://[fc00::1]/v1',
  'https://[fd12::1]/v1',
  'https://[fec0::1]/v1',
  'https://[ff02::1]/v1',
  'https://[2002:7f00:1::]/v1',
  'https://[2002:a9fe:a9fe::]/v1',
  'https://[64:ff9b::a9fe:a9fe]/v1',
  'https://[64:ff9b:1::]/v1',
  'https://[2001:0:1234::]/v1',
];

const allowed = [
  'https://api.openai.com/v1',
  'https://api.openai.com./v1',
  'https://8.8.8.8/v1',
  'https://1.1.1.1/v1',
  'https://11.0.0.1/v1',
  'https://172.15.0.1/v1',
  'https://172.32.0.1/v1',
  'https://100.63.0.1/v1',
  'https://100.128.0.1/v1',
  'https://[2001:4860:4860::8888]/v1',
  'https://[2002:808:808::]/v1',
  'https://[::ffff:101:101]/v1',
  'https://[64:ff9b::808:808]/v1',
];

function rejected(url: string) {
  assert.throws(() => assertCloudBaseUrl(url), (error: unknown) => error instanceof AiHttpError && error.status === 400);
  assert.equal(cloudBaseUrlProblem(url), 'Use https://. Local endpoints are not available.');
}

test('cloud base URLs reject loopback and private encodings', () => {
  for (const url of blocked) rejected(url);
  for (const url of allowed) {
    assert.equal(cloudBaseUrlProblem(url), '', url);
    assert.equal(assertCloudBaseUrl(url).startsWith('https://'), true, url);
  }
  assert.equal(assertCloudBaseUrl('https://10.8.0.4/v1', ['10.8.0.4']), 'https://10.8.0.4/v1');
  rejected('https://[::ffff:10.8.0.4]/v1');
  assert.equal(isPrivateHost('not-an-address'), false);
  assert.equal(isPrivateHost('[gggg::1]'), true);
});

test('the dev server keeps Vite file denials and adds the workspace root', async () => {
  const config = (await import('../vite.config.js')).default as {server?: {fs?: {deny?: string[]}}};
  const deny = config.server?.fs?.deny ?? [];
  for (const pattern of ['.env', '.env.*', '**/.git/**', '.tnt', '**/.tnt/**']) assert.ok(deny.includes(pattern), pattern);
});
