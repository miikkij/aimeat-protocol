/**
 * @file test/unit/local-model-for-every-ai-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Each call the node makes over stored content, under a rule that lets only a model of this
 *   machine read it: with a local model the work is done, with an outside one nothing is sent and the
 *   answer says why. One row per caller, so a caller that does not name its models to the read of its
 *   content (ai/call-models.ts, decide/call-models.ts) is red here.
 *
 *   The rule is a regulated data domain set to local models; the permission to use AI and the labels ask
 *   the same models (test/unit/model-behind-an-ai-call.test.ts has those). The provider is a function of
 *   the test; the planners, the readers and the storage are the real ones.
 * @usage cd aimeat && pnpm exec vitest run test/unit/local-model-for-every-ai-call.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 89).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, chatAnswer, jsonAnswer, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { aiRouter } from '../../src/routes/ai.js';
import { registerAiCapabilityTools } from '../../src/mcp/ai-capabilities.js';
import { registerAiImageTool } from '../../src/mcp/ai-image.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { checkDefinition, functionRef, type AiFunctionRecord } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { AiJobService } from '../../src/services/ai-jobs/service.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { setRegulatedSource } from '../../src/services/classification/regulated-gate.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { proposeSignatories } from '../../src/services/company-verification/signatories.js';
import { inspectSource } from '../../src/services/content/internal/pipeline.js';
import { getDecideRun, startDecideRun } from '../../src/services/decide/runs.js';
import { pulseInstanceServer } from '../../src/services/living/pulse.js';
import { dispatchFunctionStep } from '../../src/services/workflow/internal/engine-function-step.js';

const SECRET = 'the harbour price';
const HERE = 'http://127.0.0.1:11434';
const OUT = 'https://out.test';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const capabilities = Object.fromEntries(['text', 'vision', 'image', 'transcription'].map(c => [c, { enabled: true, model: 'house/model' }]));
const provider = (id: string, type: string, url: string) => ({ id, type, title: id, baseUrl: `${url}/v1`, auth: { type: 'none' }, capabilities });
const decider = (id: string, kind: string, url: string) => ({ id, title: id, kind, url: `${url}/decide`, model: 'jev', auth: { type: 'none' }, price_per_mtok: 0 });

let node: AiUnitNode;
let n = 0;
/** The node with one place for every kind of call: this machine, or outside it. */
async function start(place: 'here' | 'outside'): Promise<void> {
  const here = place === 'here';
  node = await aiUnitNode({
    nodeId: `aimeat-local-calls-${n++}`, settings: null,
    config: {
      aiProviders: JSON.stringify([here ? provider('here', 'local', HERE) : provider('outside', 'openai-compatible', OUT)]),
      decideEnabled: true, decideProviders: JSON.stringify([here ? decider('dhere', 'local', HERE) : decider('dout', 'hosted', OUT)]),
      decideDefaultProvider: here ? 'dhere' : 'dout', decideConcurrency: 1, decideCacheHours: 0,
      contentClassMode: 'on', contentClassProfileLabels: 'model', contentRiskMode: 'off', aiProvenance: false,
    } as never,
    routers: (config, storage) => [aiRouter(config, storage)],
  });
  await loadCatalog(node.storage, node.config);
}
beforeEach(() => {
  providerNet.reset();
  providerNet.answer = (call: SentCall) => {
    if (call.body.questions) {
      return jsonAnswer({ model: 'jev', answers: Object.fromEntries(Object.keys(call.body.questions as object).map(id => [id, { type: 'noul', noul: 0.9 }])), usage: { input_tokens: 9, output_tokens: 1 }, request_id: 'r' });
    }
    if (/transcri/.test(call.url)) return jsonAnswer({ text: 'Hei', usage: { seconds: 1 } });
    if (/image/.test(call.url)) return jsonAnswer({ data: [{ b64_json: PNG.toString('base64') }] });
    return chatAnswer('{"upper":"HEI","summary":"Hei","signatories":[]}', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
  };
  for (const id of ['here', 'outside']) clearHealth('node', id);
  setRegulatedSource(async (_d, targets) => targets.map(t => (t ? { domains: ['health'], mode: 'local', registers: ['r1'], container: 'c1' } : null)));
});
afterEach(async () => { setRegulatedSource(null); await node.close(); });

const now = () => new Date().toISOString();
const session = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, node.config.nodeId, node.storage);
const agent = () => `scout#${node.owner}`;
const file = (key: string, mimeType: string, owner = node.owner) => node.storage.createStorageFile({
  key, ownerGaii: owner, data: Buffer.concat([PNG, Buffer.alloc(64)]), mimeType, size: PNG.length + 64, visibility: 'private', tags: [], createdAt: now(), updatedAt: now(),
} as never);
async function until<T>(read: () => Promise<T | null | undefined>, done: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 400; i++) { const v = await read(); if (v && done(v)) return v; await new Promise(r => setTimeout(r, 10)); }
  throw new Error('the work never ended');
}
async function post(path: string, body: unknown): Promise<string> {
  const r = await fetch(`${node.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return JSON.stringify(await r.json());
}
/** A tool as an agent calls it whose own model runs on this machine too, so the rule keeps nothing from the agent itself. */
async function tool(name: string, args: Record<string, unknown>): Promise<string> {
  await node.storage.createAgent({ name: 'scout', owner: 'alice', gaii: agent(), capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, runtimeSource: { llm: 'local' }, createdAt: now(), lastSeen: now() } as never);
  await node.storage.updateAgent(agent(), { runtimeSource: { llm: 'local' } } as never);
  const tools = new Map<string, (a: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
  const mcp = { registerTool: (t: string, ...rest: unknown[]) => { tools.set(t, rest[rest.length - 1] as never); } };
  registerAiImageTool(mcp as never, node.storage, node.config, agent);
  registerAiCapabilityTools(mcp as never, node.storage, node.config, agent);
  return (await tools.get(name)!(args)).content[0]!.text;
}

const KEY = 'notes.price';
const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');

/** Every caller: the work over stored content, and what it answers as text. */
const CALLS: Array<[string, () => Promise<unknown>]> = [
  ['a background job', async () => {
    await node.record(KEY, SECRET);
    const jobs = new AiJobService(node.config, node.storage);
    const { job_id } = await jobs.startJob({ prompt: 'Summarise.', input_keys: [KEY], result_key: 'out.r' }, { ownerGhii: node.owner, createdBy: node.owner });
    return until(() => jobs.getJob(node.owner, job_id), j => ['done', 'failed'].includes(j.state));
  }],
  ['a function step of a workflow', async () => {
    await node.record(KEY, { text: SECRET });
    const def = checkDefinition({
      title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.',
      input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } }, required: ['upper'] },
    });
    if (!def.ok) throw new Error(def.message);
    await functionRecords(node.storage).put(node.owner, 'shout', {
      spec: 'aimeat.ai-function/v1', name: 'shout', ownerGhii: node.owner, current: '1.0.0', createdAt: now(), updatedAt: now(),
      versions: [{ version: '1.0.0', def: def.value, publishedAt: now(), publishedBy: node.owner }],
    } as AiFunctionRecord);
    await upsertRow(node.storage, rowFor('alice', node.owner, def.value, { visibility: 'private', status: 'active', now: now() }));
    const run = {
      runId: 'r1', workflowId: 'wf', vars: {}, keyPrefix: '', mode: 'full-live', status: 'running', steps: {}, startedAt: now(), aiCaller: { caller: 'owner' }, defSnapshot: { id: 'wf', steps: [] },
    } as unknown as WorkflowRun;
    await node.record('workflows.run.wf.r1', run);
    return new Promise(resolve => {
      dispatchFunctionStep(node as never, node.owner, run, { id: 's1', description: { en_US: 'S' } } as unknown as WorkflowStep,
        { kind: 'function', function: functionRef('alice', 'shout'), input_key: KEY } as never, (async (...a: unknown[]) => { resolve(a[8]); }) as never);
    });
  }],
  ['a decision run over records', async () => {
    await node.record(KEY, { text: SECRET });
    const run = await startDecideRun(node.storage, node.config, { gaii: node.owner, principal: node.owner, isOwner: true },
      { questions: { urgent: { type: 'noul', instructions: 'Is this urgent?' } }, keys: [KEY] } as never);
    return until(() => getDecideRun(node.storage, node.owner, run.id), r => r.state !== 'running');
  }],
  ['an inspection of a record', async () => {
    await node.record(KEY, `# Report\n\n${words}`);
    return inspectSource(node, session(), { kind: 'memory', owner: node.owner, key: KEY }, { stages: ['describe'] as never });
  }],
  ['a pulse of a living document', async () => {
    const root = 'organism.org1.w.ws1';
    const cfg = { type: 'living-config', title: 'Plans', charter: { scope: 'x' }, template: [{ slot: 's1', section: 'One' }], status: {} };
    await node.record(`${root}.living.doc1.latest`, cfg);
    await node.record(`${root}.living-src.doc1__a.latest`, { id: 'a', slot: 's1', text: SECRET, active: true });
    return pulseInstanceServer(node.storage, node.config, node.owner, { orgId: 'org1', wsId: 'ws1', docId: 'doc1' }, cfg);
  }],
  ['the reading of a register extract', async () => {
    const co = await createCompany(node.storage, node.owner, { name: 'Alice Salon' } as never);
    await file('extract.png', 'image/png');
    return proposeSignatories(node, session(), co.id, { storage_key: 'extract.png' });
  }],
  ['POST /v1/ai/transcribe', async () => { await file('a.webm', 'audio/webm'); return post('/v1/ai/transcribe', { storage_key: 'a.webm' }); }],
  ['POST /v1/ai/image with a picture', async () => { await file('a.png', 'image/png'); return post('/v1/ai/image', { prompt: 'A cat', reference_images: [{ storage_key: 'a.png' }] }); }],
  ['aimeat_ai_transcribe', async () => { await file('a.webm', 'audio/webm', agent()); return tool('aimeat_ai_transcribe', { storage_key: 'a.webm' }); }],
  ['aimeat_image_generate with a picture', async () => { await file('a.png', 'image/png', agent()); return tool('aimeat_image_generate', { prompt: 'A cat', reference_images: [{ storage_key: 'a.png' }] }); }],
];

describe('content that only a model of this machine may read', () => {
  it.each(CALLS)('%s runs on the local model', async (_name, work) => {
    await start('here');
    const out = await work();
    expect(providerNet.sent.map(c => c.url.startsWith(HERE)), JSON.stringify(out)).toContain(true);
  });

  it.each(CALLS)('KEPT: %s sends nothing to an outside model', async (_name, work) => {
    await start('outside');
    await work().catch((e: unknown) => e);
    expect(providerNet.sent).toEqual([]);
  });

  it.each([
    ['/v1/ai/transcribe', { storage_key: 'a.png' }], ['/v1/ai/image', { prompt: 'A cat', reference_images: [{ storage_key: 'a.png' }] }],
  ])('POST %s answers the refusal with its reason, not as a failure of the node', async (path, body) => {
    await start('outside');
    await file('a.png', path.endsWith('image') ? 'image/png' : 'audio/webm');
    expect(JSON.parse(await post(path, body))).toMatchObject({ ok: false, error: { code: 'CLASSIFIED', message: expect.stringContaining('a model on this server') } });
  });
});
