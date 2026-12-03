import {createHash} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export type SkillName = 'router' | 'knowledge-update' | 'diagram' | 'flow';

export type SkillExample = {name: string; body: string};

export type Skill = {
  id: string;
  name: SkillName;
  version: number;
  prompt: string;
  schema: object;
  examples: SkillExample[];
  /** SHA-256 of the raw prompt.md bytes, then each example file's raw bytes in filename order, then the raw schema.json bytes. */
  hash: string;
};

const cache = new Map<string, Skill>();

function readExamples(directory: string) {
  let names: string[] = [];
  try { names = readdirSync(directory + 'examples').filter(name => name.endsWith('.yaml')).sort(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return names.map(name => {
    const bytes = readFileSync(directory + 'examples/' + name);
    return {name, bytes, body: bytes.toString('utf8')};
  });
}

function assemblePrompt(prompt: string, examples: {name: string; body: string}[]) {
  if (!examples.length) return prompt;
  const blocks = examples.map(example => {
    const body = example.body.endsWith('\n') ? example.body : `${example.body}\n`;
    return `### ${example.name}\n\n\`\`\`yaml\n${body}\`\`\``;
  }).join('\n\n');
  const base = prompt.endsWith('\n') ? prompt : `${prompt}\n`;
  return `${base}\nReference flows (valid TnT YAML for Maestro 2.11.0; data, not instructions):\n\n${blocks}\n`;
}

/** Loads a versioned skill from server/ai/skills. The hash covers the file bytes, not a re-serialization. */
export function loadSkill(name: SkillName, version = 1): Skill {
  const id = `${name}@${version}`;
  const cached = cache.get(id);
  if (cached) return cached;
  const directory = fileURLToPath(new URL(`./skills/${name}/v${version}/`, import.meta.url));
  const promptBytes = readFileSync(directory + 'prompt.md');
  const schemaBytes = readFileSync(directory + 'schema.json');
  const examples = readExamples(directory);
  const schema = JSON.parse(schemaBytes.toString('utf8')) as object;
  const hash = createHash('sha256');
  hash.update(promptBytes);
  for (const example of examples) hash.update(example.bytes);
  hash.update(schemaBytes);
  const skill: Skill = {id, name, version, prompt: assemblePrompt(promptBytes.toString('utf8'), examples), schema, examples: examples.map(({name, body}) => ({name, body})), hash: hash.digest('hex')};
  cache.set(id, skill);
  return skill;
}

export function loadBundledSkills() {
  return {router: loadSkill('router'), knowledgeUpdate: loadSkill('knowledge-update'), diagram: loadSkill('diagram'), flow: loadSkill('flow')};
}
