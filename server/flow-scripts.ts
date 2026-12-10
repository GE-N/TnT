import {createHash} from 'node:crypto';
import {parseAllDocuments} from 'yaml';

/** Maestro commands and values that execute JavaScript when a flow runs. runScript files are rejected separately. */
export type FlowScriptCommand = 'evalScript' | 'condition' | 'expression';
export type FlowScript = {id: string; source: string; label: string; command: FlowScriptCommand; file: string};

const SIMPLE_READ = /^(?:[A-Za-z_][A-Za-z0-9_]*|output\.[A-Za-z_][A-Za-z0-9_]*|maestro\.[A-Za-z_][A-Za-z0-9_]*)$/;
const FLOW_SCRIPT_CAP = 200;
const FLOW_SCRIPT_DEPTH = 40;

/** True when a `${...}` region is JavaScript rather than a variable read (`${NAME}`, `${output.field}`, `${maestro.field}`). */
export function executableExpression(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== '$' || value[index + 1] !== '{') continue;
    let depth = 1;
    let end = index + 2;
    for (; end < value.length && depth > 0; end++) {
      if (value[end] === '{') depth++;
      else if (value[end] === '}') depth--;
    }
    if (depth !== 0) return true;
    if (!SIMPLE_READ.test(value.slice(index + 2, end - 1).trim())) return true;
    index = end - 1;
  }
  return false;
}

function benignCondition(value: string): boolean {
  const trimmed = value.trim();
  if (executableExpression(trimmed)) return false;
  const inner = trimmed.startsWith('${') && trimmed.endsWith('}') ? trimmed.slice(2, -1).trim() : trimmed;
  return SIMPLE_READ.test(inner);
}

function scriptText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && typeof (value as {script?: unknown}).script === 'string') return (value as {script: string}).script;
  return '';
}

function flowScriptId(file: string, path: string) {
  return 'flow:' + createHash('sha256').update(file + '\0' + path).digest('hex').slice(0, 16);
}

function labelFor(command: FlowScriptCommand, file: string, path: string) {
  const where = file === 'yaml' ? '' : ' · ' + file;
  const at = /^commands\/(\d+)/.exec(path);
  const place = at ? ' · command ' + (Number(at[1]) + 1) : '';
  const name = command === 'evalScript' ? 'Eval script' : command === 'condition' ? 'Condition script' : 'JavaScript expression';
  return (name + where + place).slice(0, 120);
}

/**
 * Script bodies Maestro will execute from authored YAML.
 * Covers evalScript (including hooks and nested commands), `when.true` / raw condition scripts,
 * and `${...}` expressions that are not plain variable reads. runScript stays rejected by file-reference checks.
 */
export function extractFlowScripts(workspace: {yaml?: string; flows?: Record<string, string>}): FlowScript[] {
  const found: FlowScript[] = [];
  if (typeof workspace.yaml === 'string') extractDocument(workspace.yaml, 'yaml', found);
  for (const [file, yaml] of Object.entries(workspace.flows ?? {})) if (typeof yaml === 'string') extractDocument(yaml, file, found);
  return found;
}

function extractDocument(yaml: string, file: string, found: FlowScript[]) {
  let documents;
  try { documents = parseAllDocuments(yaml); }
  catch { return; }
  if (documents.length < 2 || documents.some(document => document.errors.length)) return;
  const config = documents[0].toJS();
  const commands = documents[1].toJS();
  if (config && typeof config === 'object' && !Array.isArray(config)) {
    const header = config as Record<string, unknown>;
    for (const hook of ['onFlowStart', 'onFlowComplete'] as const) if (Array.isArray(header[hook])) walk(header[hook], file, hook, found, 0);
    const rest = {...header};
    delete rest.onFlowStart;
    delete rest.onFlowComplete;
    walk(rest, file, 'config', found, 0);
  }
  walk(Array.isArray(commands) ? commands : [], file, 'commands', found, 0);
}

function push(found: FlowScript[], file: string, path: string, command: FlowScriptCommand, source: string) {
  if (!source.trim()) return;
  if (found.length >= FLOW_SCRIPT_CAP) throw new Error('This flow has more than ' + FLOW_SCRIPT_CAP + ' scripts. Remove scripts before running.');
  found.push({id: flowScriptId(file, path), source, label: labelFor(command, file, path), command, file});
}

function walk(value: unknown, file: string, path: string, found: FlowScript[], depth: number) {
  if (depth > FLOW_SCRIPT_DEPTH) throw new Error('Flow script nesting is too deep.');
  if (typeof value === 'string') {
    if (executableExpression(value)) push(found, file, path, 'expression', value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, file, path + '/' + index, found, depth + 1));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = path + '/' + key;
    if (key === 'evalScript') {
      push(found, file, next, 'evalScript', scriptText(child));
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        const rest = {...child as Record<string, unknown>};
        delete rest.script;
        walk(rest, file, next, found, depth + 1);
      }
      continue;
    }
    if (key === 'true' && typeof child === 'string') {
      if (!benignCondition(child)) push(found, file, next, 'condition', child);
      continue;
    }
    walk(child, file, next, found, depth + 1);
  }
}
