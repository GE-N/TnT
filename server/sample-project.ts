import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

/** The bundled authoring sample. It is a workbench project, not an iOS app and not office data. */
export type BundledSample = {
  name: string;
  yaml: string;
  flows: Record<string, string>;
  canvas: unknown;
  scenarios: unknown;
};

export function bundledSamplePath() {
  return fileURLToPath(new URL('./ai/skills/flow/v1/sample/project.json', import.meta.url));
}

export function loadBundledSample(read: (path: string) => string = path => readFileSync(path, 'utf8')): BundledSample {
  const parsed = JSON.parse(read(bundledSamplePath())) as Partial<BundledSample>;
  if (parsed.name !== 'Sample' || typeof parsed.yaml !== 'string' || !parsed.yaml.includes('com.example.Sample') || !parsed.flows || typeof parsed.flows !== 'object' || Array.isArray(parsed.flows)) {
    throw new Error('The bundled sample project is invalid.');
  }
  return {name: parsed.name, yaml: parsed.yaml, flows: parsed.flows, canvas: parsed.canvas, scenarios: parsed.scenarios};
}
