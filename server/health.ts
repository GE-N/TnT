import {execFile} from 'node:child_process';
import {access} from 'node:fs/promises';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import type {AiService} from './ai/index.js';
import {maestroBinary, maestroEnvironment, resolveJavaHome} from './maestro.js';

export type HealthStatus = 'ok' | 'missing' | 'error';

export type HealthCheck = {
  id: 'xcode' | 'maestro' | 'simulator' | 'ai';
  label: string;
  status: HealthStatus;
  detail: string;
  fix?: string;
  recommended?: boolean;
  /** Short phrase for the sheet subtitle. Present on the AI row. */
  summary?: string;
};

export type HealthReport = {
  ready: boolean;
  checks: HealthCheck[];
};

/** What GET /api/health returns. Dismissal and workspace count are store facts, not tool probes. */
export type WorkbenchHealth = HealthReport & {
  dismissed: boolean;
  workspaceCount: number;
};

export type HealthDevice = {id: string; name: string; runtime: string};

export type HealthCommand = (file: string, args: string[], options?: {env?: NodeJS.ProcessEnv; timeout?: number}) => Promise<{stdout: string; stderr: string}>;

export type AiHealth = {
  selected: 'openrouter' | 'openai-compatible' | 'copilot';
  configured: boolean;
  keySource?: 'keychain' | 'session';
  installed: boolean;
  signedIn: boolean;
};

export type HealthDependencies = {
  env?: NodeJS.ProcessEnv;
  command?: HealthCommand;
  access?: (path: string) => Promise<void>;
  devices?: () => Promise<HealthDevice[]>;
  ai?: () => Promise<unknown>;
  maestroFile?: string;
};

const exec = promisify(execFile);

export function defaultHealthCommand(run = execFile): HealthCommand {
  const command = promisify(run);
  return async (file, args, options) => {
    const result = await command(file, args, {env: options?.env, timeout: options?.timeout ?? 20_000, maxBuffer: 1_000_000, encoding: 'utf8'});
    return {stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '')};
  };
}

const PROVIDER_LABEL = {
  openrouter: 'OpenRouter',
  'openai-compatible': 'OpenAI-compatible',
  copilot: 'GitHub Copilot',
} as const;

/** Copy only status fields. Key material, even if a caller attached it, is dropped. */
export function readAiHealth(value: unknown): AiHealth {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const selected = record.selected === 'openai-compatible' || record.selected === 'copilot' ? record.selected : 'openrouter';
  const keySource = record.keySource === 'keychain' || record.keySource === 'session' ? record.keySource : undefined;
  return {
    selected,
    configured: record.configured === true,
    ...(keySource ? {keySource} : {}),
    installed: record.installed === true,
    signedIn: record.signedIn === true,
  };
}

export async function aiHealthFromService(ai: Pick<AiService, 'getConfig' | 'copilotStatus'>): Promise<AiHealth> {
  const config = await ai.getConfig();
  if (config.selected === 'copilot') {
    const status = await ai.copilotStatus(null);
    return readAiHealth({selected: 'copilot', installed: status.installed, signedIn: status.signedIn});
  }
  const entry = config.providers[config.selected];
  const keySource = entry.configured && (entry.keySource === 'keychain' || entry.keySource === 'session') ? entry.keySource : undefined;
  return readAiHealth({selected: config.selected, configured: entry.configured, keySource});
}

function failureCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? String((error as {code?: unknown}).code ?? '') : '';
}

function javaMajor(stderr: string, stdout: string) {
  const match = /version "(?:1\.)?(\d+)/.exec(stderr + '\n' + stdout);
  return match?.[1];
}

function maestroPlace(file: string, env: NodeJS.ProcessEnv) {
  const normalized = file.replaceAll('\\', '/');
  if (normalized.includes('/.tnt/tools/maestro/') || normalized.endsWith('.tnt/tools/maestro/bin/maestro')) return 'in .tnt/tools/maestro';
  if (env.MAESTRO_BIN) return 'via MAESTRO_BIN';
  return 'from the configured Maestro path';
}

function cleanVersion(value: string) {
  return value.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 40);
}

async function xcodeCheck(deps: Required<Pick<HealthDependencies, 'command' | 'env'>>): Promise<HealthCheck> {
  const label = 'Xcode / xcrun';
  const fix = 'Install Xcode and select it. If it is installed but not selected, set DEVELOPER_DIR to its Developer directory.';
  try {
    await deps.command('/usr/bin/xcrun', ['--find', 'simctl'], {env: deps.env, timeout: 10_000});
  } catch (error) {
    if (failureCode(error) === 'ETIMEDOUT' || (error as {killed?: boolean})?.killed) {
      return {id: 'xcode', label, status: 'error', detail: 'The Xcode check timed out.', fix: 'Refresh to try again.'};
    }
    let detail = 'Xcode / simctl not found';
    try {
      const selected = await deps.command('/usr/bin/xcode-select', ['-p'], {env: deps.env, timeout: 5_000});
      if (selected.stdout.includes('CommandLineTools')) detail = 'Only Command Line Tools are selected';
    } catch { /* The missing-tool message already says what to install. */ }
    return {id: 'xcode', label, status: 'missing', detail, fix};
  }
  let version = '';
  try {
    const reported = await deps.command('/usr/bin/xcrun', ['xcodebuild', '-version'], {env: deps.env, timeout: 15_000});
    version = /^Xcode\s+\S+/.exec(reported.stdout)?.[0] ?? '';
  } catch { /* simctl is enough to call Xcode ready. */ }
  return {id: 'xcode', label, status: 'ok', detail: version ? `${version} · simctl available` : 'simctl available'};
}

async function maestroCheck(deps: Required<Pick<HealthDependencies, 'command' | 'access' | 'env' | 'maestroFile'>>): Promise<HealthCheck> {
  const label = 'Maestro 2.11.0';
  const setup = 'Run bash scripts/setup.sh. It downloads Maestro 2.11.0 into the project. Java 17+ is required.';
  const projectCopy = !deps.env.MAESTRO_BIN;
  try { await deps.access(deps.maestroFile); }
  catch {
    return {
      id: 'maestro', label, status: 'missing',
      detail: projectCopy ? 'Not installed in .tnt/tools/maestro' : 'MAESTRO_BIN does not point at Maestro',
      fix: projectCopy ? setup : 'Point MAESTRO_BIN at Maestro 2.11.0, or unset it and run bash scripts/setup.sh.',
    };
  }
  let java = '';
  try { java = await resolveJavaHome(deps.env, (file, args) => deps.command(file, args, {env: deps.env, timeout: 10_000}), deps.access); }
  catch {
    return {id: 'maestro', label, status: 'missing', detail: 'Maestro is present, but Java 17+ was not found', fix: 'Install a JDK 17. TnT uses JAVA_HOME when it contains bin/java, otherwise java_home -v 17.'};
  }
  let major = '';
  try {
    const reported = await deps.command(resolve(java, 'bin/java'), ['-version'], {env: deps.env, timeout: 10_000});
    major = javaMajor(reported.stderr, reported.stdout) ?? '';
  } catch { /* A resolved JDK 17 home is enough when -version cannot be parsed. */ }
  const javaLabel = major ? `Java ${major}` : 'Java 17+';
  try {
    const reported = await deps.command(deps.maestroFile, ['--version'], {env: maestroEnvironment(deps.env, java), timeout: 20_000});
    const version = cleanVersion(reported.stdout);
    if (version !== '2.11.0') {
      return {id: 'maestro', label, status: 'missing', detail: version ? `Found ${version}` : 'Maestro did not report version 2.11.0', fix: setup};
    }
    return {id: 'maestro', label, status: 'ok', detail: `2.11.0 ${maestroPlace(deps.maestroFile, deps.env)} · ${javaLabel}`};
  } catch (error) {
    if (failureCode(error) === 'ETIMEDOUT' || (error as {killed?: boolean})?.killed) {
      return {id: 'maestro', label, status: 'error', detail: 'The Maestro check timed out.', fix: 'Refresh to try again.'};
    }
    return {id: 'maestro', label, status: 'missing', detail: 'Maestro 2.11.0 did not run', fix: setup};
  }
}

async function simulatorCheck(devices: () => Promise<HealthDevice[]>): Promise<HealthCheck> {
  const label = 'iOS simulator';
  const fix = 'Open Simulator, boot a device, then Refresh.';
  try {
    const booted = await devices();
    if (!booted.length) return {id: 'simulator', label, status: 'missing', detail: 'No booted simulator', fix};
    const names = booted.map(device => device.name.trim()).filter(Boolean);
    const first = names[0] || 'Simulator';
    const detail = names.length > 1 ? `${first} and ${names.length - 1} more · Booted` : `${first} · Booted`;
    return {id: 'simulator', label, status: 'ok', detail};
  } catch (error) {
    if (failureCode(error) === 'ETIMEDOUT' || (error as {killed?: boolean})?.killed) {
      return {id: 'simulator', label, status: 'error', detail: 'The simulator check timed out.', fix: 'Refresh to try again.'};
    }
    return {id: 'simulator', label, status: 'missing', detail: 'No booted simulator', fix};
  }
}

function aiCheck(health: AiHealth): HealthCheck {
  const label = 'AI provider';
  const name = PROVIDER_LABEL[health.selected];
  if (health.selected === 'copilot') {
    if (health.signedIn) return {id: 'ai', label, status: 'ok', detail: 'GitHub Copilot is signed in', summary: 'Copilot configured', recommended: true};
    if (!health.installed) {
      return {id: 'ai', label, status: 'missing', detail: 'GitHub Copilot is not installed', fix: 'Run bash scripts/setup.sh, then copilot login.', summary: 'AI not configured', recommended: true};
    }
    return {id: 'ai', label, status: 'missing', detail: 'GitHub Copilot is not signed in', fix: 'Run copilot login in Terminal, then Refresh.', summary: 'AI not configured', recommended: true};
  }
  if (health.configured) {
    const where = health.keySource === 'session' ? 'for this session' : 'in keychain';
    const summary = health.selected === 'openai-compatible' ? 'OpenAI-compatible configured' : 'OpenRouter configured';
    return {id: 'ai', label, status: 'ok', detail: `${name} key saved ${where}`, summary, recommended: true};
  }
  return {
    id: 'ai', label, status: 'missing', recommended: true, summary: 'AI not configured',
    detail: `No key saved for ${name}`,
    fix: 'Open Settings and save a key in the keychain or for this session. The key is never shown here.',
  };
}

export async function collectHealth(dependencies: HealthDependencies = {}): Promise<HealthReport> {
  const env = dependencies.env ?? process.env;
  const command = dependencies.command ?? defaultHealthCommand();
  const canAccess = dependencies.access ?? (path => access(path));
  const devices = dependencies.devices ?? (async () => []);
  const maestroFile = dependencies.maestroFile ?? maestroBinary(env);
  const [xcode, maestro, simulator, ai] = await Promise.all([
    xcodeCheck({command, env}),
    maestroCheck({command, access: canAccess, env, maestroFile}),
    simulatorCheck(devices),
    (async () => {
      if (!dependencies.ai) return aiCheck(readAiHealth({selected: 'openrouter'}));
      try { return aiCheck(readAiHealth(await dependencies.ai())); }
      catch { return {id: 'ai' as const, label: 'AI provider', status: 'error' as const, detail: 'AI status could not be read.', fix: 'Open Settings, then Refresh.', summary: 'AI not configured', recommended: true}; }
    })(),
  ]);
  const checks = [xcode, maestro, simulator, ai];
  return {ready: checks.filter(check => !check.recommended).every(check => check.status === 'ok'), checks};
}
