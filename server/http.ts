import {AuthoringHttpError} from './authoring/errors.js';
import {aiHealthFromService, collectHealth} from './health.js';
import {decodeAuthoringJson} from './authoring/schema.js';
import {REQUEST_LIMIT} from './authoring/types.js';
import {AiHttpError} from './ai/errors.js';
import type {AiService} from './ai/index.js';
import {createKnowledgeService,KnowledgeError,ContextRevisionConflict,type KnowledgeService} from './knowledge/index.js';
import {handleKnowledgeReader,renderKnowledgeHtml} from './knowledge/html/index.js';
import {ScriptBlocked} from './script-validation.js';
import {ScriptTrustConflict} from './script-trust-store.js';
import {DraftConflict,WorkspaceConflict,WorkspacePayloadTooLarge} from './workspace-store.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname,join } from 'node:path';
import type { createRunner } from './runner.js';
import type { createScenarios } from './scenarios.js';

export function createApiHandler(runner: ReturnType<typeof createRunner>, artifactDirectory: string,
  fallback?: (request: IncomingMessage, response: ServerResponse) => void,
  scenarios?: ReturnType<typeof createScenarios>,
  ai?: AiService,
  knowledge?: KnowledgeService) {
  let knowledgeService=knowledge;
  const token = randomBytes(32).toString('hex');
  let launching = false;
  const knowledgeRoot=dirname(artifactDirectory);
  const ensureKnowledge=()=>{knowledgeService??=scenarios?createKnowledgeService({root:knowledgeRoot,renderHtml:renderKnowledgeHtml}):undefined;return knowledgeService;};
  return async (request: IncomingMessage, response: ServerResponse) => {
    // The workbench is a local origin. These headers apply to the API, the reader, and the UI shell.
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      response.end(JSON.stringify(value));
    };
    const port = request.socket.localPort;
    const host = request.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json(403, { error: 'Only the local workbench host is allowed.' });
    if (request.headers.origin && request.headers.origin !== `http://${host}`) return json(403, { error: 'This origin cannot access the local runner.' });
    if (request.headers['sec-fetch-site'] === 'cross-site') return json(403, { error: 'Cross-site requests are not allowed.' });
    let url: URL;
    try { url = new URL(request.url ?? '/', `http://${host}`); }
    catch { return json(400, { error: 'Invalid request URL.' }); }
    if (url.pathname === '/knowledge' || url.pathname.startsWith('/knowledge/')) {
      const service = ensureKnowledge();
      if (!service) return json(503, { code: 'KNOWLEDGE_UNAVAILABLE', error: 'Knowledge service is unavailable.' });
      return handleKnowledgeReader(request, response, url, service, knowledgeRoot);
    }
    if (!url.pathname.startsWith('/api/')) {
      if (fallback) return fallback(request, response);
      return json(404, { error: 'Not found.' });
    }
    try {
      if (request.method === 'GET' && url.pathname === '/api/status') {
        try { return json(200, { ready: true, devices: await runner.devices(), token, tool: 'Xcode simctl', node: process.version }); }
        catch (error) { return json(200, { ready: false, devices: [], token, tool: 'Xcode simctl', error: message(error) }); }
      }
      if (request.headers['x-tnt-token'] !== token) return json(403, { error: 'Refresh the workbench to establish a runner session.' });
      if ((request.method === 'POST' || request.method === 'PUT') && request.headers.origin !== `http://${host}`) return json(403, { error: 'A same-origin workbench request is required.' });
      if ((request.method === 'POST' || request.method === 'PUT') && !request.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Send JSON.' });
      if (request.method === 'GET' && url.pathname === '/api/health') {
        const [report, onboarding, library] = await Promise.all([
          collectHealth({devices: () => runner.devices(), ai: ai ? () => aiHealthFromService(ai) : undefined}),
          scenarios ? scenarios.onboarding() : Promise.resolve({dismissed: false}),
          scenarios ? scenarios.listWorkspaces('') : Promise.resolve({items: [] as {id: string}[], unreadable: 0}),
        ]);
        return json(200, {...report, dismissed: onboarding.dismissed, workspaceCount: library.items.length});
      }
      if (scenarios && request.method === 'POST' && url.pathname === '/api/health/dismiss') {
        await readJson(request, 1_000);
        return json(200, await scenarios.dismissOnboarding());
      }
      if(url.pathname.startsWith('/api/knowledge/')){
        ensureKnowledge();
        if(!knowledgeService)return json(503,{code:'KNOWLEDGE_UNAVAILABLE',error:'Knowledge service is unavailable.'});
        const diagram=/^\/api\/knowledge\/workspaces\/([^/]+)\/scenarios\/([^/]+)\/diagram$/.exec(url.pathname);
        const context=/^\/api\/knowledge\/workspaces\/([^/]+)\/scenarios\/([^/]+)\/context$/.exec(url.pathname);
        const apply=/^\/api\/knowledge\/workspaces\/([^/]+)\/scenarios\/([^/]+)\/apply$/.exec(url.pathname);
        const undo=/^\/api\/knowledge\/workspaces\/([^/]+)\/scenarios\/([^/]+)\/undo$/.exec(url.pathname);
        const status=/^\/api\/knowledge\/workspaces\/([^/]+)\/status$/.exec(url.pathname);
        const decode=(value:string)=>{try{return decodeURIComponent(value);}catch{throw new KnowledgeError(400,'INVALID_KNOWLEDGE_INPUT','Invalid identifier encoding.');}};
        if(diagram){
          const workspace=decode(diagram[1]);const scenario=decode(diagram[2]);
          if(request.method==='GET'){
            const stored=await knowledgeService.readDiagram(workspace,scenario);
            if(!stored)return json(404,{code:'KNOWLEDGE_NOT_FOUND',error:'This scenario has no saved diagram.'});
            return json(200,{mermaid:stored.mermaid,paths:stored.paths,updatedAt:stored.updatedAt});
          }
          if(request.method!=='POST')return json(405,{code:'INVALID_KNOWLEDGE_INPUT',error:'Use GET or POST for a scenario diagram.'});
          let input:unknown;try{input=await readJson(request,64_000);}catch(error){throw new KnowledgeError(error instanceof WorkspacePayloadTooLarge?413:400,error instanceof WorkspacePayloadTooLarge?'KNOWLEDGE_TOO_LARGE':'INVALID_KNOWLEDGE_INPUT',message(error));}
          if(!ai)return json(503,{code:'KNOWLEDGE_UNAVAILABLE',error:'Knowledge service is unavailable.'});
          const body=input as {jobId?:unknown;expectedContextRevision?:unknown;idempotencyKey?:unknown};
          if(typeof body.jobId!=='string')throw new KnowledgeError(400,'INVALID_KNOWLEDGE_INPUT','Provide the diagram draft.');
          let view;try{view=await ai.get(body.jobId);}catch{throw new KnowledgeError(404,'KNOWLEDGE_NOT_FOUND','That diagram draft was not found.');}
          if(view.workspaceId!==workspace||view.scenarioId!==scenario||view.state!=='pending'||view.intent!=='diagram'||!view.diagramDraft)throw new KnowledgeError(400,'INVALID_KNOWLEDGE_INPUT','That draft is not waiting to be applied.');
          return json(200,await knowledgeService.applyDiagram(workspace,scenario,{jobId:view.id,expectedContextRevision:body.expectedContextRevision,idempotencyKey:body.idempotencyKey,mermaid:view.diagramDraft.mermaid,skill:'diagram@1',skillHash:view.skillHash??''}));
        }
        if(context){
          if(request.method==='GET')return json(200,await knowledgeService.readContext(decode(context[1]),decode(context[2])));
          if(request.method==='PUT'){
            let input:unknown;try{input=await readJson(request,650000);}catch(error){throw new KnowledgeError(error instanceof WorkspacePayloadTooLarge?413:400,error instanceof WorkspacePayloadTooLarge?'KNOWLEDGE_TOO_LARGE':'INVALID_KNOWLEDGE_INPUT',message(error));}
            return json(200,await knowledgeService.saveContext(decode(context[1]),decode(context[2]),input));
          }
          return json(405,{code:'INVALID_KNOWLEDGE_INPUT',error:'Use GET or PUT for scenario context.'});
        }
        if(status){if(request.method!=='GET')return json(405,{code:'INVALID_KNOWLEDGE_INPUT',error:'Use GET for knowledge status.'});return json(200,await knowledgeService.status(decode(status[1])));}
        if(apply||undo){
          if(request.method!=='POST')return json(405,{code:'INVALID_KNOWLEDGE_INPUT',error:apply?'Use POST to apply a knowledge draft.':'Use POST to undo a knowledge draft.'});
          let input:unknown;try{input=await readJson(request,64_000);}catch(error){throw new KnowledgeError(error instanceof WorkspacePayloadTooLarge?413:400,error instanceof WorkspacePayloadTooLarge?'KNOWLEDGE_TOO_LARGE':'INVALID_KNOWLEDGE_INPUT',message(error));}
          if(undo)return json(200,await knowledgeService.undo(decode(undo[1]),decode(undo[2]),input));
          if(!ai)return json(503,{code:'KNOWLEDGE_UNAVAILABLE',error:'Knowledge service is unavailable.'});
          const body=input as {jobId?:unknown;expectedContextRevision?:unknown;idempotencyKey?:unknown};
          if(typeof body.jobId!=='string')throw new KnowledgeError(400,'INVALID_KNOWLEDGE_INPUT','Provide the knowledge draft.');
          let view;try{view=await ai.get(body.jobId);}catch{throw new KnowledgeError(404,'KNOWLEDGE_NOT_FOUND','That knowledge draft was not found.');}
          const workspace=decode(apply![1]);const scenario=decode(apply![2]);
          if(view.workspaceId!==workspace||view.scenarioId!==scenario||view.state!=='pending'||view.intent!=='knowledge'||!view.knowledgeDraft)throw new KnowledgeError(400,'INVALID_KNOWLEDGE_INPUT','That draft is not waiting to be applied.');
          const draft=view.knowledgeDraft;
          return json(200,await knowledgeService.applyDraft(workspace,scenario,{jobId:view.id,expectedContextRevision:body.expectedContextRevision,idempotencyKey:body.idempotencyKey,context:{purpose:draft.purpose,expectedOutcome:draft.expectedOutcome,rationale:draft.rationale,preconditions:draft.preconditions,exceptions:draft.exceptions,scope:draft.scope},skill:view.skill??'',skillHash:view.skillHash??''}));
        }
        return json(404,{code:'KNOWLEDGE_NOT_FOUND',error:'Knowledge route not found.'});
      }
      const apps = /^\/api\/devices\/([^/]+)\/apps$/.exec(url.pathname);
      if (request.method === 'GET' && apps) return json(200, await runner.apps(apps[1]));
      if (request.method === 'POST' && url.pathname === '/api/picker/captures') return json(200, await runner.picker.capture(await readJson(request)));
      if (request.method === 'POST' && url.pathname === '/api/picker/candidates') return json(200, runner.picker.candidates(await readJson(request)));
      if (request.method === 'POST' && url.pathname === '/api/picker/preview') return json(200, runner.picker.preview(await readJson(request)));
      if (request.method === 'POST' && url.pathname === '/api/picker/resolve') return json(200, runner.picker.resolve(await readJson(request)));
      if (request.method === 'POST' && url.pathname === '/api/picker/step') {
        const input = await readJson(request);
        const step = runner.picker.buildStep(input);
        const release = await runner.acquireDevice(input.deviceId, input.captureId, step.reviewId);
        try { return json(200, step); } finally { await release(); }
      }
      const capture = /^\/api\/picker\/captures\/([0-9a-f-]{36})\/screen$/.exec(url.pathname);
      if (request.method === 'GET' && capture) {
        const image = await runner.picker.screen(capture[1]);
        response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return response.end(image);
      }
      if (scenarios) {
        if(request.method==='GET'&&url.pathname==='/api/scripts/trust')return json(200,await scenarios.scriptTrust(url.searchParams.get('workspace')??''));
        if(request.method==='POST'&&url.pathname==='/api/scripts/trust')return json(200,await scenarios.trustScript(await readJson(request)));
        if (request.method === 'POST' && url.pathname === '/api/canvas/references') return json(200, await scenarios.references(await readJson(request)));
        if (request.method === 'POST' && url.pathname === '/api/automation/preview') return json(200, await scenarios.preview(await readJson(request)));
        if (request.method === 'GET' && url.pathname === '/api/session') return json(200, await scenarios.session());
        if (request.method === 'POST' && url.pathname === '/api/session') return json(200, await scenarios.setSession((await readJson(request)).lastActiveId??null));
        if (request.method === 'POST' && url.pathname === '/api/workspaces') return json(200, await scenarios.save(await readJson(request)));
        if (request.method === 'GET' && url.pathname === '/api/workspaces') return json(200, await scenarios.listWorkspaces(url.searchParams.get('q')??''));
        if (request.method === 'POST' && url.pathname === '/api/workspaces/export') return json(200, await scenarios.exportWorkspace(await readJson(request)));
        if (request.method === 'POST' && url.pathname === '/api/workspaces/import/review') return json(200, await scenarios.reviewWorkspacePackage(await readJson(request,2_300_000)));
        if (request.method === 'POST' && url.pathname === '/api/workspaces/import') return json(200, await scenarios.importWorkspace(await readJson(request,2_300_000)));
        if (request.method === 'POST' && url.pathname === '/api/workspaces/copy') return json(200, await scenarios.copyWorkspace(await readJson(request)));
        if (request.method === 'POST' && url.pathname === '/api/workspaces/sample') return json(200, await scenarios.createSampleWorkspace());
        if (request.method === 'POST' && url.pathname === '/api/scenarios/duplicate') return json(200, await scenarios.duplicateScenario(await readJson(request)));
        if (request.method === 'POST' && url.pathname === '/api/workspaces/draft') return json(200, await scenarios.createDraftWorkspace(await readJson(request,17_000_000)));
        const draftDiscard = /^\/api\/workspaces\/([0-9a-f-]{36})\/draft\/discard$/.exec(url.pathname);
        if (request.method === 'POST' && draftDiscard) return json(200, await scenarios.discardDraft(draftDiscard[1],(await readJson(request)).expectedDraftRevision));
        const draft = /^\/api\/workspaces\/([0-9a-f-]{36})\/draft$/.exec(url.pathname);
        if (request.method === 'POST' && draft) return json(200, await scenarios.saveDraft(draft[1],await readJson(request,17_000_000)));
        const view = /^\/api\/workspaces\/([0-9a-f-]{36})\/view$/.exec(url.pathname);
        if (request.method === 'POST' && view) return json(200, await scenarios.saveView(view[1],await readJson(request,80_000)));
        if(request.method==='GET'&&url.pathname==='/api/workspaces/trash')return json(200,await scenarios.listTrash());
        const lifecycle=/^\/api\/workspaces\/([0-9a-f-]{36})\/(trash|restore)$/.exec(url.pathname);
        if(request.method==='POST'&&lifecycle)return json(200,lifecycle[2]==='trash'?await scenarios.trashWorkspace(lifecycle[1]):await scenarios.restoreWorkspace(lifecycle[1]));
        const management = /^\/api\/workspaces\/([0-9a-f-]{36})\/(open|rename)$/.exec(url.pathname);
        if(request.method==='POST' && management){const input=await readJson(request);return json(200,management[2]==='open'?await scenarios.openWorkspace(management[1]):await scenarios.renameWorkspace(management[1],input.name,input.expectedRevision));}
        if (request.method === 'POST' && url.pathname === '/api/authoring/context') { const body = await readAuthoring(request); return json(200, await scenarios.authoring.context(body.value, body.topKeys)); }
        if (request.method === 'POST' && url.pathname === '/api/authoring/preview') { const body = await readAuthoring(request); return json(200, await scenarios.authoring.preview(body.value, body.topKeys)); }
        if (request.method === 'POST' && url.pathname === '/api/authoring/apply') { const body = await readAuthoring(request); return json(200, await scenarios.authoring.apply(body.value, body.topKeys)); }
        if (request.method === 'POST' && url.pathname === '/api/authoring/undo') { const body = await readAuthoring(request); return json(200, await scenarios.authoring.undo(body.value, body.topKeys)); }
        const flow = /^\/api\/authoring\/flows\/([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(url.pathname);
        if (request.method === 'GET' && flow) return json(200, await scenarios.authoring.readBack(flow[1], url.searchParams.get('workspaceId')));
        const workspace = /^\/api\/workspaces\/([0-9a-f-]{36})$/.exec(url.pathname);
        if (request.method === 'GET' && workspace) return json(200, await scenarios.workspaceDetail(workspace[1]));
        if (request.method === 'POST' && url.pathname === '/api/batches') return json(202, await scenarios.startBatch(await readJson(request)));
        const batch = /^\/api\/batches\/([0-9a-f-]{36})(?:\/(cancel))?$/.exec(url.pathname);
        if (batch) {
          if (request.method === 'GET' && !batch[2]) return json(200, await scenarios.batch(batch[1]));
          if (request.method === 'POST' && batch[2] === 'cancel') return json(200, await scenarios.cancelBatch(batch[1]));
        }
        if (request.method === 'POST' && url.pathname === '/api/runs') return json(202, await scenarios.start(await readJson(request)));
        const run = /^\/api\/runs\/([0-9a-f-]{36})(?:\/(cancel|artifact))?$/.exec(url.pathname);
        if (run) {
          if (request.method === 'POST' && run[2] === 'cancel') return json(200, await scenarios.cancel(run[1]));
          if (request.method === 'GET' && !run[2]) return json(200, await scenarios.result(run[1]));
          if (request.method === 'GET' && run[2] === 'artifact') {
            const name = url.searchParams.get('name') ?? '';
            const content = await scenarios.artifact(run[1], name);
            response.writeHead(200, { 'Content-Type': name.endsWith('.png') ? 'image/png' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
            return response.end(content);
          }
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/launches') {
        if (launching) return json(409, { error: 'A launch is already in progress. Wait before launching again.' });
        launching = true;
        try {
          let body = '';
          for await (const chunk of request) {
            body += chunk.toString();
            if (Buffer.byteLength(body) > 2048) return json(413, { error: 'Launch request is too large.' });
          }
          const input: unknown = JSON.parse(body);
          if (!input || typeof input !== 'object' || !('deviceId' in input) || !('bundleId' in input) || typeof input.deviceId !== 'string' || typeof input.bundleId !== 'string') return json(400, { error: 'Provide a device and valid bundle identifier.' });
          return json(200, await runner.launch({ deviceId: input.deviceId, bundleId: input.bundleId }));
        } finally { launching = false; }
      }
      const match = /^\/api\/launches\/([0-9a-f-]{36})(?:\/(screen|confirm))?$/.exec(url.pathname);
      if (match) {
        const [, id, action] = match;
        if (request.method === 'POST' && action === 'confirm') return json(200, await runner.confirm(id));
        if (request.method === 'GET' && !action) return json(200, await runner.result(id));
        if (request.method === 'GET' && action === 'screen') {
          const result = await runner.result(id);
          if (!result.screenshot) return json(404, { error: 'No screenshot was captured.' });
          const screen = await readFile(join(artifactDirectory, id, 'screen.png'));
          response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return response.end(screen);
        }
      }
      if (ai) {
        if (request.method === 'GET' && url.pathname === '/api/ai/copilot/status') return json(200, await ai.copilotStatus(url.searchParams.get('refresh')));
        if (request.method === 'GET' && url.pathname === '/api/ai/config') return json(200, await ai.getConfig());
        if (request.method === 'PUT' && url.pathname === '/api/ai/config') return json(200, await ai.putConfig(await readJson(request)));
        if (request.method === 'POST' && url.pathname === '/api/ai/config/test') return json(200, await ai.testConnection(await readJson(request)));
        if (request.method === 'GET' && url.pathname === '/api/ai/models') return json(200, await ai.listModels(url.searchParams.get('provider')));
        if (request.method === 'POST' && url.pathname === '/api/ai/generations') return json(202, await ai.start(await readJson(request, 4_000_000)));
        const generation = /^\/api\/ai\/generations\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/(cancel))?$/.exec(url.pathname);
        if (generation) {
          if (request.method === 'GET' && !generation[2]) return json(200, await ai.get(generation[1]));
          if (request.method === 'POST' && generation[2] === 'cancel') return json(200, await ai.cancel(generation[1]));
        }
      }
      return json(404, { error: 'Unknown runner operation.' });
    } catch (error) {
      if(error instanceof ContextRevisionConflict)return json(409,{code:error.code,error:error.message,currentContextRevision:error.currentContextRevision,context:error.context});
      if(error instanceof KnowledgeError)return json(error.status,{code:error.code,error:error.message});
      if(url.pathname.startsWith('/api/knowledge/'))return json(503,{code:'KNOWLEDGE_UNAVAILABLE',error:message(error)});
      if (error instanceof AuthoringHttpError) return json(error.status, error.body);
      if (error instanceof AiHttpError) return json(error.status, error.body);
      if(error instanceof ScriptBlocked)return json(url.pathname==='/api/runs'?422:400,{blocked:error.blocked,error:error.message});
      if(error instanceof ScriptTrustConflict)return json(409,{error:error.message});
      const code = (error as NodeJS.ErrnoException).code;
      return json(error instanceof WorkspacePayloadTooLarge?413:error instanceof WorkspaceConflict||error instanceof DraftConflict?409:code === 'ENOENT' ? 404 : 400, { error: message(error) });
    }
  };
}

async function readAuthoring(request: IncomingMessage) {
  let body = '';
  for await (const chunk of request) {
    body += chunk.toString();
    if (Buffer.byteLength(body) > REQUEST_LIMIT) throw new AuthoringHttpError(413, 'REQUEST_TOO_LARGE', `Authoring request exceeds ${REQUEST_LIMIT} bytes.`);
  }
  return decodeAuthoringJson(body);
}

async function readJson(request: IncomingMessage, limit = 1_100_000) {
  let body = '';
  for await (const chunk of request) { body += chunk.toString(); if (Buffer.byteLength(body) > limit) throw limit === 1_100_000 ? new Error('Scenario request exceeds 1.1 MB.') : new WorkspacePayloadTooLarge(limit > 1_000_000 ? 'Draft exceeds the supported size.' : 'View preferences exceed the supported size.'); }
  const value = JSON.parse(body);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Provide a JSON object.');
  return value;
}

function message(error: unknown) { return error instanceof Error ? error.message : 'Runner operation failed.'; }
