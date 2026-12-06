import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { createRunner, type Execute } from './runner.js';
import { createApiHandler } from './http.js';
import { createScenarios } from './scenarios.js';
import { createAi } from './ai/index.js';
import { createScenarioCatalog } from './ai/catalog.js';
import { createMaestro } from './maestro.js';
import {clearToolStarted,killProcess,lookupProcess,markToolStarted,recordSettledProcess} from './owned-process.js';
import { sweepUnfinishedRuns } from './run-recovery.js';
import { acquireRootOwnership } from './root-ownership.js';
import { createKnowledgeService } from './knowledge/index.js';
import { renderKnowledgeHtml } from './knowledge/html/index.js';

const exec = promisify(execFile);
const execute: Execute = async (file, args) => {
  try { return await exec(file, args, { timeout: 30_000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' }); }
  catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string; stdout?: string; killed?: boolean };
    if (failure.code === 'ENOENT') throw new Error('Xcode command-line tools are missing. Install/select Xcode and refresh.');
    if (failure.killed) throw new Error('Simulator command timed out after 30 seconds. Check the simulator and try again.');
    const hint = args.includes('get_app_container') ? 'App is not installed on the selected simulator. Check its bundle ID. ' : '';
    throw new Error(hint + (failure.stderr || failure.stdout || failure.message).slice(-12_000));
  }
};
const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT must be an integer from 1024 to 65535.');
const artifactDirectory = resolve('.tnt/launches');
const ownershipRoot = resolve('.tnt');
const prepareProcess = (role: 'maestro' | 'mockoon') => () => markToolStarted(ownershipRoot, role);
const cancelProcess = (role: 'maestro' | 'mockoon') => () => clearToolStarted(ownershipRoot, role);
const noteProcess = (role: 'maestro' | 'mockoon') => (pid: number) => recordSettledProcess(ownershipRoot, role, pid);
// Own the canonical root before recovery, the workspace store, queues, or the listener.
let rootOwnership: Awaited<ReturnType<typeof acquireRootOwnership>>;
try {
  rootOwnership = await acquireRootOwnership(ownershipRoot, { bindProcessLifecycle: true });
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not acquire the workspace root.');
  process.exit(1);
}
rootOwnership.guard.assertOwned();
await sweepUnfinishedRuns(ownershipRoot, { lookup: lookupProcess, kill: killProcess });
const maestro = createMaestro({ prepareProcess: prepareProcess('maestro'), cancelProcess: cancelProcess('maestro'), noteProcess: noteProcess('maestro') });
const runner = createRunner({ artifactDirectory, execute, ownershipDirectory: ownershipRoot, inspector: maestro });
const scenarios = createScenarios({ root: ownershipRoot, runner, maestro, prepareProcess: prepareProcess('mockoon'), cancelProcess: cancelProcess('mockoon'), noteProcess: noteProcess('mockoon') });
const knowledge = createKnowledgeService({ root: ownershipRoot, guard: rootOwnership.guard, renderHtml: renderKnowledgeHtml });
await knowledge.reconcile();
// Test-only. `npm run test:e2e` sets this so the production server answers Ask AI
// with createFakeProvider and never opens a live provider, keychain, or Copilot session.
const e2eStub = process.env.TNT_E2E_STUB === '1';
if (e2eStub && (process.env.TNT_LIVE_COPILOT || process.env.TNT_PROVIDER_SMOKE_KEY)) {
  throw new Error('TNT_E2E_STUB does not run with a live AI provider.');
}
const e2eAi = e2eStub ? await (await import('../e2e/ai-stub.js')).createE2eAiOverrides(ownershipRoot) : {};
const ai = createAi({
  root: ownershipRoot,
  authoring: scenarios.authoring,
  readWorkspace: id => scenarios.workspace(id),
  readCatalog: createScenarioCatalog({
    workspace: id => scenarios.workspace(id),
    detail: id => scenarios.workspaceDetail(id),
    readContext: (workspaceId, scenarioId) => knowledge.readContext(workspaceId, scenarioId),
  }),
  readDiagram: (workspaceId, scenarioId) => knowledge.readDiagram(workspaceId, scenarioId),
  readScreenLabels: deviceId => runner.picker.screenLabels(deviceId),
  ...e2eAi,
});
await ai.ready;
const production = process.argv.includes('--production');
const server = createServer();
let serve: (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void;

if (production) {
  const dist = resolve('dist');
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  serve = async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      const file = resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!file.startsWith(dist + sep)) { response.writeHead(403); response.end(); return; }
      response.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
      response.end(await readFile(file));
    } catch { response.writeHead(404); response.end('Not found. Run npm run build before npm start.'); }
  };
} else {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({ server: { middlewareMode: true, hmr: { server }, watch: { ignored: ['**/.tnt/**'] } }, appType: 'spa' });
  serve = (request, response) => vite.middlewares(request, response);
}
server.on('request', createApiHandler(runner, artifactDirectory, serve, scenarios, ai, knowledge));
server.on('error', error => { console.error('Unable to start workbench:', error.message); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => console.log(`TnT workbench: http://127.0.0.1:${port} (${production ? 'production' : 'development'})`));
