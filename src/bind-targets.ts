import type {CanvasGraph, CanvasTest} from '../server/canvas.js';
import {backControl, routeVisits, visitOperations, visitScreenId} from '../shared/canvas-authoring.js';

export type ElementSelector = {target: 'text' | 'id'; match: 'exact'; value: string};

export type FlowElementStep = {
  id: string;
  visitId: string;
  number: number;
  command: 'Tap' | 'Check visible' | 'Check absent' | 'Back';
  pendingTarget?: string;
  value: string;
  unresolved: boolean;
};

export function pendingTargetOf(test: CanvasTest): string | undefined {
  const value = (test as {pendingTarget?: unknown}).pendingTarget;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Element steps on the selected flow, in visit order. Input steps are not targets. */
export function flowElementSteps(graph: CanvasGraph, pathId: string): FlowElementStep[] {
  const path = graph.paths.find(item => item.id === pathId);
  if (!path) return [];
  const steps: FlowElementStep[] = [];
  routeVisits(graph, path).forEach((visit, index) => {
    const screen = graph.screens.find(item => item.id === visitScreenId(graph, path, index));
    for (const id of visitOperations(graph, path, index)) {
      const test = screen?.tests.find(item => item.id === id);
      if (!test) continue;
      const selector = test.check ?? test.tap ?? backControl(test);
      if (!selector) continue;
      const command = test.check ? (test.check.visibility === 'visible' ? 'Check visible' : 'Check absent') : test.back ? 'Back' : 'Tap';
      steps.push({
        id: test.id,
        visitId: visit.id,
        number: steps.length + 1,
        command,
        pendingTarget: pendingTargetOf(test),
        value: selector.value,
        unresolved: selector.value.trim() === '',
      });
    }
  });
  return steps;
}
