import {readFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildContext} from '../authoring/context.js';
import type {Workspace} from '../scenarios.js';
import {MAX_OUTPUT_TOKENS} from './job.js';
import {packPrompt, type PromptContext} from './prompt.js';
import {projectKnowledge} from './project-knowledge.js';
import {OPENROUTER_BASE_URL} from './probe.js';
import {createOpenAiCompatibleProvider} from './providers/openai-compatible.js';
import type {FlowModelProvider, UpstreamBudget} from './providers/types.js';
import {loadSkill} from './skills.js';

export const NO_KEY_MESSAGE = 'No OpenRouter key. Save one in TnT AI settings (keychain) or set TNT_FLOW_EVAL_KEY or TNT_AI_API_KEY.';
export const NO_MODEL_MESSAGE = 'No OpenRouter model. Pass --model or save one in TnT AI settings.';
export const DEFAULT_BUDGET_USD = 1;

const LIVE_EVAL_PROMPTS = [
  'Open details from home and check both screens are visible.',
  'On the home screen, tap the field, type a name, and check the result is visible.',
  'From details, use the app Back control and check home is visible again.',
];

export type CallReport = {inputTokens?: number; outputTokens?: number; costUsd?: number};
export type LiveEvalArgs = {budget: number; model?: string; root: string};

type SampleProject = {name: string; yaml: string; flows: Record<string, string>; canvas: Workspace['canvas']; scenarios: Workspace['scenarios']};

function cleanKey(value: string | undefined) {
  if (typeof value !== 'string') return;
  const key = value.trim();
  if (!key || /[\u0000-\u001F\u007F]/.test(key)) return;
  return key;
}

function singlePost(): UpstreamBudget {
  let used = false;
  return {remaining: () => used ? 0 : 1, tryConsume() { if (used) return false; used = true; return true; }};
}

function addUsd(spent: number, cost: number) {
  return Math.round((spent + cost) * 1e6) / 1e6;
}

export function formatCallLine(call: number, report: CallReport, cumulative: number) {
  const cost = typeof report.costUsd === 'number' ? String(report.costUsd) : 'unknown';
  return `call ${call} inputTokens=${report.inputTokens ?? 'unknown'} outputTokens=${report.outputTokens ?? 'unknown'} costUsd=${cost} cumulativeUsd=${cumulative}`;
}

export function parseLiveEvalArgs(argv: string[]): LiveEvalArgs {
  let budget = DEFAULT_BUDGET_USD;
  let model: string | undefined;
  let root = '.tnt';
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? '';
    const take = (name: string) => {
      if (arg === name) return argv[++index];
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    };
    const budgetValue = take('--budget');
    if (budgetValue !== undefined || arg === '--budget') {
      if (budgetValue === undefined || !/^\d+(\.\d+)?$/.test(budgetValue)) throw new Error('Pass --budget as a positive USD amount. The default is 1.');
      const parsed = Number(budgetValue);
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000) throw new Error('Pass --budget as a positive USD amount up to 1000. The default is 1.');
      budget = parsed;
      continue;
    }
    const modelValue = take('--model');
    if (modelValue !== undefined || arg === '--model') {
      const trimmed = modelValue?.trim() ?? '';
      if (!trimmed || trimmed.length > 200 || /[\u0000-\u001F\u007F]/.test(trimmed)) throw new Error('Pass a model id with --model.');
      model = trimmed;
      continue;
    }
    const rootValue = take('--root');
    if (rootValue !== undefined || arg === '--root') {
      if (!rootValue) throw new Error('Pass a settings directory with --root.');
      root = rootValue;
      continue;
    }
    throw new Error('Unknown argument. This eval only runs the bundled sample project.');
  }
  return {budget, model, root};
}

/** Env wins over the keychain. TNT_FLOW_EVAL_KEY wins over TNT_AI_API_KEY. */
export async function resolveLiveEvalKey(env: NodeJS.ProcessEnv, readStored: () => Promise<string | undefined>) {
  const fromEval = cleanKey(env.TNT_FLOW_EVAL_KEY);
  if (fromEval) return {key: fromEval, source: 'env' as const};
  const fromDev = cleanKey(env.TNT_AI_API_KEY);
  if (fromDev) return {key: fromDev, source: 'env' as const};
  const stored = cleanKey(await readStored());
  if (stored) return {key: stored, source: 'settings' as const};
}

export function openRouterModelFromSettings(text: string | undefined) {
  if (!text) return;
  try {
    const parsed = JSON.parse(text) as {providers?: {openrouter?: {model?: unknown}}};
    const model = parsed.providers?.openrouter?.model;
    if (typeof model !== 'string') return;
    const trimmed = model.trim();
    if (!trimmed || trimmed.length > 200 || /[\u0000-\u001F\u007F]/.test(trimmed)) return;
    return trimmed;
  } catch { return; }
}

export function loadBundledSample(): SampleProject {
  const file = fileURLToPath(new URL('./skills/flow/v1/sample/project.json', import.meta.url));
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as SampleProject;
  if (parsed.name !== 'Sample' || typeof parsed.yaml !== 'string' || !parsed.flows || typeof parsed.flows !== 'object' || Array.isArray(parsed.flows)) throw new Error('The bundled sample project is invalid.');
  return parsed;
}

function sampleWorkspace(sample: SampleProject): Workspace {
  return {id: 'sample', name: sample.name, yaml: sample.yaml, flows: sample.flows, canvas: sample.canvas, scenarios: sample.scenarios};
}

function sampleContext(workspace: Workspace): PromptContext {
  const snapshot = buildContext(workspace, undefined, new Date());
  return {
    screens: snapshot.screens,
    targets: Object.entries(snapshot.targets).map(([ref, target]) => ({ref, screenId: target.screenId, role: target.role, selector: target.selector})),
    setups: Object.entries(snapshot.setups).map(([ref, item]) => ({ref, file: item.file, parameterNames: item.parameterNames})),
    handlers: snapshot.handlers,
    mocks: Object.keys(snapshot.mocks).map(ref => ({ref})),
    omissions: [],
  };
}

/** The prompts the live eval sends. Always the bundled sample, never a caller-chosen workspace. */
export function sampleRequests() {
  const workspace = sampleWorkspace(loadBundledSample());
  const snapshot = buildContext(workspace, undefined, new Date());
  const context = sampleContext(workspace);
  const knowledge = projectKnowledge(workspace);
  const schema = loadSkill('flow').schema;
  return LIVE_EVAL_PROMPTS.map(prompt => packPrompt({prompt, appId: snapshot.appId, context, knowledge, schema}));
}

export async function completeOnce(provider: FlowModelProvider, input: {system: string; user: string; schema: object; signal: AbortSignal}): Promise<CallReport> {
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let costUsd: number | undefined;
  for await (const event of provider.generate({system: input.system, messages: [{role: 'user', content: input.user}], schema: input.schema, maxOutputTokens: MAX_OUTPUT_TOKENS, signal: input.signal, budget: singlePost()})) {
    const usage = event.done?.usage;
    if (!usage) continue;
    if (usage.inputTokens !== undefined) inputTokens = usage.inputTokens;
    if (usage.outputTokens !== undefined) outputTokens = usage.outputTokens;
    if (usage.cost !== undefined) costUsd = usage.cost;
  }
  return {inputTokens, outputTokens, costUsd};
}

export async function runBudgetedCalls(options: {budget: number; calls: (() => Promise<CallReport>)[]; log: (line: string) => void}) {
  let spent = 0;
  let completed = 0;
  for (let index = 0; index < options.calls.length; index++) {
    if (spent >= options.budget) {
      options.log(`stopped: cumulative cost ${spent} reached budget ${options.budget}`);
      return {spent, completed, stopped: 'budget' as const};
    }
    let report: CallReport;
    try { report = await options.calls[index](); }
    catch (error) {
      options.log(`stopped: ${error instanceof Error ? error.message : 'The call failed.'}`);
      return {spent, completed, stopped: 'error' as const};
    }
    completed += 1;
    const cost = report.costUsd;
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) {
      options.log(formatCallLine(index + 1, report, spent));
      options.log('stopped: OpenRouter response did not include usage.cost');
      return {spent, completed, stopped: 'missing-cost' as const};
    }
    spent = addUsd(spent, cost);
    options.log(formatCallLine(index + 1, {...report, costUsd: cost}, spent));
    if (spent >= options.budget) {
      options.log(`stopped: cumulative cost ${spent} reached budget ${options.budget}`);
      return {spent, completed, stopped: 'budget' as const};
    }
  }
  return {spent, completed, stopped: undefined};
}

export async function runLiveEval(options: {argv: string[]; env: NodeJS.ProcessEnv; cwd: string; log: (line: string) => void; readStoredKey: () => Promise<string | undefined>; fetch?: typeof fetch}) {
  const args = parseLiveEvalArgs(options.argv);
  const resolved = await resolveLiveEvalKey(options.env, options.readStoredKey);
  if (!resolved) {
    options.log(NO_KEY_MESSAGE);
    return {exitCode: 1};
  }
  let model = args.model;
  if (!model) {
    try { model = openRouterModelFromSettings(await readFile(join(options.cwd, args.root, 'ai-config.json'), 'utf8')); }
    catch { model = undefined; }
  }
  if (!model) {
    options.log(NO_MODEL_MESSAGE);
    return {exitCode: 1};
  }
  const requests = sampleRequests();
  const schema = loadSkill('flow').schema;
  const provider = createOpenAiCompatibleProvider({baseUrl: OPENROUTER_BASE_URL, model, apiKey: resolved.key, preset: 'openrouter', fetch: options.fetch});
  const result = await runBudgetedCalls({
    budget: args.budget,
    log: options.log,
    calls: requests.map(request => () => completeOnce(provider, {system: request.system, user: request.user, schema, signal: AbortSignal.timeout(120_000)})),
  });
  return {exitCode: result.stopped === 'error' || result.stopped === 'missing-cost' ? 1 : 0};
}
