import {parseAllDocuments} from 'yaml';
import {routeVisits, visitOperations, visitScreenId} from '../../shared/canvas-authoring.js';
import type {CanvasGraph, CanvasTest} from '../canvas.js';

export type ProjectKnowledgeInput = {
  flows: {name: string; commands: string[]}[];
  scenarios: {name: string; sequence: string}[];
  flowsOmitted?: number;
  scenariosOmitted?: number;
};

const MAX_FLOWS = 8;
const MAX_SCENARIOS = 8;
const MAX_COMMANDS = 12;
const MAX_VISITS = 12;
const MAPPED = new Set(['launchApp', 'tapOn', 'assertVisible', 'assertNotVisible', 'inputText', 'back', 'runFlow']);

function clip(value: string, max: number) {
  return value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}

function commandToken(value: unknown) {
  const key = typeof value === 'string' ? value : value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value)[0] : undefined;
  if (!key) return;
  if (key === 'evalScript' || key === 'runScript') return 'script';
  return MAPPED.has(key) ? key : undefined;
}

function commandsOf(yaml: string) {
  try {
    const docs = parseAllDocuments(yaml);
    if (docs.length !== 2 || docs.some(doc => doc.errors.length)) return [];
    const commands = docs[1].toJS({maxAliasCount: 100});
    return Array.isArray(commands) ? commands : [];
  } catch {
    return [];
  }
}

function operationKind(test: CanvasTest | undefined) {
  if (!test) return;
  if (test.check) return test.check.visibility === 'visible' ? 'visible' : 'absent';
  if (test.back) return 'back';
  if (test.tap) return 'tap';
  if (test.input !== undefined) return 'input';
}

function visitSequence(canvas: CanvasGraph, path: CanvasGraph['paths'][number]) {
  const tests = new Map(canvas.screens.flatMap(screen => screen.tests.map(test => [test.id, test] as const)));
  const parts = routeVisits(canvas, path).slice(0, MAX_VISITS).map((_, index) => {
    const screenId = visitScreenId(canvas, path, index);
    const title = clip(canvas.screens.find(screen => screen.id === screenId)?.title || 'Unavailable screen', 80);
    const kinds = visitOperations(canvas, path, index).flatMap(id => {
      const kind = operationKind(tests.get(id));
      return kind ? [kind] : [];
    });
    return kinds.length ? `${title} (${kinds.join(', ')})` : title;
  });
  return clip(parts.join(' → '), 240);
}

type ScenarioRow = {name?: string; pathId?: string; authoring?: string; steps?: {index?: number}[]};

/** Screens and targets stay in the authoring context. This adds flow command names and scenario order only. */
export function projectKnowledge(workspace: {yaml: string; flows?: Record<string, string>; canvas?: CanvasGraph; scenarios?: ScenarioRow[]}): ProjectKnowledgeInput {
  const flows = Object.entries(workspace.flows ?? {}).flatMap(([name, yaml]) => {
    if (typeof yaml !== 'string') return [];
    const commands = commandsOf(yaml).flatMap(command => {
      const token = commandToken(command);
      return token ? [token] : [];
    }).slice(0, MAX_COMMANDS);
    return [{name: clip(name, 80), commands}];
  });
  const root = commandsOf(workspace.yaml);
  const scenarios = (workspace.scenarios ?? []).flatMap(scenario => {
    const name = typeof scenario.name === 'string' ? clip(scenario.name, 80) : '';
    if (!name) return [];
    if (scenario.authoring === 'canvas' && scenario.pathId && workspace.canvas) {
      const path = workspace.canvas.paths.find(item => item.id === scenario.pathId);
      return [{name, sequence: path ? visitSequence(workspace.canvas, path) : 'sequence unavailable'}];
    }
    const commands = (scenario.steps ?? []).flatMap(step => {
      const token = step.index === undefined ? undefined : commandToken(root[step.index]);
      return token ? [token] : [];
    }).slice(0, MAX_COMMANDS);
    return [{name, sequence: commands.join(', ') || 'sequence unavailable'}];
  });
  return {
    flows: flows.slice(0, MAX_FLOWS),
    scenarios: scenarios.slice(0, MAX_SCENARIOS),
    ...(flows.length > MAX_FLOWS ? {flowsOmitted: flows.length - MAX_FLOWS} : {}),
    ...(scenarios.length > MAX_SCENARIOS ? {scenariosOmitted: scenarios.length - MAX_SCENARIOS} : {}),
  };
}
