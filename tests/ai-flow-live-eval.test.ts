import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createOpenAiCompatibleProvider} from '../server/ai/providers/openai-compatible.js';
import {completeOnce, DEFAULT_BUDGET_USD, formatCallLine, NO_KEY_MESSAGE, parseLiveEvalArgs, resolveLiveEvalKey, runBudgetedCalls, runLiveEval, sampleRequests} from '../server/ai/flow-live-eval.js';

const KEY = 'sk-live-eval-test';

function jsonResponse(cost?: number) {
  return new Response(JSON.stringify({
    choices: [{message: {content: '{}'}, finish_reason: 'stop'}],
    usage: {prompt_tokens: 11, completion_tokens: 4, ...(cost === undefined ? {} : {cost})},
  }), {status: 200, headers: {'content-type': 'application/json'}});
}

test('live eval args default to a one dollar budget and reject another project', () => {
  assert.equal(parseLiveEvalArgs([]).budget, DEFAULT_BUDGET_USD);
  assert.equal(parseLiveEvalArgs(['--budget', '0.25']).budget, 0.25);
  assert.equal(parseLiveEvalArgs(['--budget=2', '--model=vendor/model']).model, 'vendor/model');
  assert.throws(() => parseLiveEvalArgs(['--project', 'other.json']), /bundled sample project/);
  assert.throws(() => parseLiveEvalArgs(['--workspace', 'mine']), /bundled sample project/);
  assert.throws(() => parseLiveEvalArgs(['--budget', '0']), /positive USD/);
});

test('the key comes from the env or stored settings and is not logged', async () => {
  let storedReads = 0;
  const fromEnv = await resolveLiveEvalKey({TNT_FLOW_EVAL_KEY: `  ${KEY}  `}, async () => { storedReads += 1; return 'stored'; });
  assert.deepEqual(fromEnv, {key: KEY, source: 'env'});
  assert.equal(storedReads, 0);
  const fromDev = await resolveLiveEvalKey({TNT_AI_API_KEY: KEY}, async () => 'stored');
  assert.equal(fromDev?.source, 'env');
  const fromSettings = await resolveLiveEvalKey({}, async () => KEY);
  assert.deepEqual(fromSettings, {key: KEY, source: 'settings'});
  assert.equal(await resolveLiveEvalKey({}, async () => undefined), undefined);
  assert.equal(formatCallLine(1, {inputTokens: 11, outputTokens: 4, costUsd: 0.6}, 0.6).includes(KEY), false);
});

test('sample requests use the bundled project and stop at the budget using OpenRouter usage.cost', async () => {
  const requests = sampleRequests();
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.user.includes('appId: com.example.Sample'), true);
    assert.equal(request.user.includes('Open details: Home (visible, tap) → Detail (visible)'), true);
    assert.equal(request.system.includes('Maestro 2.11.0'), true);
  }
  const seen: {url: string; body: {usage?: {include?: boolean}}; authorization: string | null}[] = [];
  const provider = createOpenAiCompatibleProvider({
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'vendor/model',
    apiKey: KEY,
    preset: 'openrouter',
    fetch: async (url, init) => {
      seen.push({url: String(url), body: JSON.parse(String(init?.body)) as {usage?: {include?: boolean}}, authorization: new Headers(init?.headers).get('authorization')});
      return jsonResponse(0.6);
    },
  });
  const logs: string[] = [];
  const result = await runBudgetedCalls({
    budget: 1,
    log: line => logs.push(line),
    calls: requests.map(request => () => completeOnce(provider, {system: request.system, user: request.user, schema: {type: 'object'}, signal: AbortSignal.timeout(1_000)})),
  });
  assert.equal(seen.length, 2);
  assert.equal(seen[0]?.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(seen[0]?.body.usage?.include, true);
  assert.equal(result.completed, 2);
  assert.equal(result.stopped, 'budget');
  assert.equal(result.spent, 1.2);
  assert.match(logs[0] ?? '', /call 1 inputTokens=11 outputTokens=4 costUsd=0\.6 cumulativeUsd=0\.6/);
  assert.match(logs.at(-1) ?? '', /stopped: cumulative cost 1\.2 reached budget 1/);
  assert.equal(logs.join('\n').includes(KEY), false);
  assert.equal(seen.some(call => call.authorization === `Bearer ${KEY}`), true);
});

test('a missing OpenRouter cost stops the eval before another call', async () => {
  let calls = 0;
  const logs: string[] = [];
  const result = await runBudgetedCalls({
    budget: 1,
    log: line => logs.push(line),
    calls: [async () => ({inputTokens: 3, outputTokens: 1, costUsd: 0.1}), async () => { calls += 1; return {inputTokens: 3, outputTokens: 1}; }, async () => { calls += 1; return {inputTokens: 1, outputTokens: 1, costUsd: 0.1}; }],
  });
  assert.equal(result.stopped, 'missing-cost');
  assert.equal(result.completed, 2);
  assert.equal(calls, 1);
  assert.match(logs.join('\n'), /stopped: OpenRouter response did not include usage\.cost/);
});

test('runLiveEval makes no network call without a key', async () => {
  let fetched = false;
  const logs: string[] = [];
  const result = await runLiveEval({
    argv: [],
    env: {},
    cwd: process.cwd(),
    log: line => logs.push(line),
    readStoredKey: async () => undefined,
    fetch: async () => { fetched = true; return jsonResponse(0.1); },
  });
  assert.equal(fetched, false);
  assert.equal(result.exitCode, 1);
  assert.equal(logs.join('\n'), NO_KEY_MESSAGE);
});

test('the live eval script is opt-in and does not set a live provider key', () => {
  const script = readFileSync(new URL('../scripts/flow-live-eval.ts', import.meta.url), 'utf8');
  assert.match(script, /node --import tsx scripts\/flow-live-eval\.ts/);
  assert.match(script, /--budget 1/);
  assert.equal(/TNT_LIVE_COPILOT\s*=/.test(script), false);
  assert.equal(/TNT_PROVIDER_SMOKE_KEY\s*=/.test(script), false);
  assert.match(script, /secretService\('openrouter'\)/);
});
