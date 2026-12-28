/**
 * @file test/unit/model-behind-an-ai-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A rule of the content can depend on the model that will read it: `local` and `named` of the
 *   permission to use AI, a label that refuses an outside model, a regulated data domain. The node resolves
 *   the model of its own call before it reads the content, with the planner the call uses, and holds the
 *   call to what the rule lets in, its fallback included (ai-record/models-of-call.ts).
 *
 *   The provider is a function of the test; the planner, the routing and the readers are the real ones, on
 *   a real SQLite storage. Two providers: `here` on this machine and `outside` beyond it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/model-behind-an-ai-call.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { chatAnswer, jsonAnswer, providerNet } from '../helpers/ai-unit-node.js';
import { ORG, SYSTEM, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { dispatchAiStep } from '../../src/services/workflow/internal/engine-ai-step.js';
import { buildEvalCtx } from '../../src/services/workflow/internal/eval-context.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { createScheduleRecord } from '../../src/services/schedule/write.js';
import { setPermission, type PermissionInput } from '../../src/services/ai-permission/service.js';
import { setRegulatedSource } from '../../src/services/classification/regulated-gate.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';
import { modelsOfAiCall } from '../../src/services/ai/call-models.js';
import { modelsOfDecision } from '../../src/services/decide/call-models.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { readerForAgent, systemReader } from '../../src/services/classification/reader.js';
import { memoryTarget } from '../../src/services/classification/labels.js';

const TEXT = 'The harbour price is 1000 euros.';
const HERE = 'http://127.0.0.1:11434';
const OUT = 'https://out.test';
const PROVIDERS = JSON.stringify([
  { id: 'here', type: 'local', title: 'On this machine', baseUrl: `${HERE}/v1`, auth: { type: 'none' }, capabilities: { text: { enabled: true, model: 'llama3' } } },
  { id: 'outside', type: 'openai-compatible', title: 'Outside', baseUrl: `${OUT}/v1`, auth: { type: 'env', env: 'AIMEAT_AI_KEY_OUTSIDE' }, capabilities: { text: { enabled: true, model: 'anthropic/claude' } } },
]);
let w: RiskWorld;
let key = '';

async function world(over: Record<string, unknown> = {}): Promise<void> {
  w = await makeRiskWorld({ aiProviders: PROVIDERS, aiProviderAllowlist: [], openrouterInstanceKey: '', ...over } as never);
  await loadCatalog(w.storage, w.config);
  key = await w.publish('carol', 'n1', { title: 'Price', body: TEXT });
}
/** The providers carol's text calls try, in order; the second may be outside this machine. */
const routing = (...text: string[]) => w.put(ghii('carol'), 'ai.routing.owner', { version: 1, defaults: { text }, rules: { fallbackMayLeaveMachine: true } });
const rule = (input: PermissionInput) => setPermission(w.deps, w.decider('dave'), ORG, { given_by: 'Erin Buyer', ...input });

beforeEach(() => {
  process.env.AIMEAT_AI_KEY_OUTSIDE = 'sk-out';
  providerNet.reset();
  providerNet.answer = (call) => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }, String(call.body.model));
  for (const id of ['here', 'outside']) clearHealth('node', id);
});
afterEach(() => { delete process.env.AIMEAT_AI_KEY_OUTSIDE; setRegulatedSource(null); for (const id of ['here', 'outside']) clearHealth('node', id); w.close(); });

const sentTo = (base: string) => providerNet.sent.filter(c => c.url.startsWith(base)).map(c => JSON.stringify(c.body));

/** One workflow `ai` step of carol's that reads the record: whether it is green, and why not. */
async function step(action: Record<string, unknown> = {}): Promise<{ ok: boolean; why: string }> {
  const run = {
    runId: 'r1', workflowId: 'wf', vars: {}, keyPrefix: '', mode: 'full-live', status: 'running', steps: {}, startedAt: new Date().toISOString(), aiCaller: { caller: 'owner' },
  } as unknown as WorkflowRun;
  await w.put(ghii('carol'), 'workflows.run.wf.r1', run);
  return new Promise(resolve => {
    dispatchAiStep(w.deps as never, ghii('carol'), run, { id: 's1', description: { en_US: 'S' } } as unknown as WorkflowStep,
      { kind: 'ai', prompt: 'Summarise.', input_keys: [key], ...action } as never,
      async (_o, _w, _r, _s, ok, _cost, _call, _write, info) => { resolve({ ok, why: info?.failure?.message ?? '' }); });
  });
}

describe('a workflow ai step whose material only a local model may read', () => {
  beforeEach(async () => { await world(); await rule({ allow: 'local' }); });

  it('runs on the model of this machine', async () => {
    await routing('here');
    expect(await step()).toEqual({ ok: true, why: '' });
    expect(sentTo(HERE).join()).toContain(TEXT);
  });

  it('KEPT: on an outside model it is refused, and nothing leaves', async () => {
    await routing('outside');
    const { ok, why } = await step();
    expect(ok).toBe(false);
    expect(why).toContain('Only an AI model that runs on this server\'s own machine');
    expect(providerNet.sent).toEqual([]);
  });

  it('an outside provider first in the order is passed over for the local one', async () => {
    await routing('outside', 'here');
    expect((await step()).ok).toBe(true);
    expect(sentTo(HERE).join()).toContain(TEXT);
    expect(sentTo(OUT)).toEqual([]);
  });

  it('when the local model fails, the outside fallback is not given the material', async () => {
    await routing('here', 'outside');
    providerNet.answer = (call) => (call.url.startsWith(HERE) ? jsonAnswer({ error: { message: 'down' } }, 503) : chatAnswer('Hei'));
    expect((await step()).ok).toBe(false);
    expect(sentTo(HERE).length).toBeGreaterThan(0);
    expect(sentTo(OUT)).toEqual([]);
  });

  it('a step that names the outside provider is refused, and no other takes its place', async () => {
    await routing('here', 'outside');
    expect((await step({ provider: 'outside' })).ok).toBe(false);
    expect(providerNet.sent).toEqual([]);
  });
});

describe('the other rules that depend on the model', () => {
  it('named: a model of the program runs, a model of another does not', async () => {
    await world();
    await routing('outside');
    await rule({ allow: 'named', programs: ['anthropic'] });
    expect((await step()).ok).toBe(true);
    expect(sentTo(OUT).join()).toContain(TEXT);
    providerNet.sent = [];
    await rule({ allow: 'named', programs: ['mistral'] });
    expect((await step()).ok).toBe(false);
    expect(providerNet.sent).toEqual([]);
  });

  it('a label that refuses an outside model lets the person\'s own local model read', async () => {
    await world({ classificationMode: 'all' });
    await w.put(SYSTEM, NODE_POLICY_KEY, { policy: { labels: DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, externalAi: 'refused' as const })) }, history: [], proposal: null });
    await routing('here', 'outside');
    expect((await step()).ok).toBe(true);
    expect(sentTo(HERE).join()).toContain(TEXT);
    await routing('outside');
    providerNet.sent = [];
    expect((await step()).ok).toBe(false);
    expect(providerNet.sent).toEqual([]);
  });

  it('a regulated domain for local models goes to a local model, and never on to an outside one', async () => {
    await world();
    setRegulatedSource(async (_d, targets) => targets.map(t => (t ? { domains: ['health'], mode: 'local', registers: ['r1'], container: 'c1' } : null)));
    await routing('here', 'outside');
    expect((await step()).ok).toBe(true);
    providerNet.sent = [];
    providerNet.answer = (call) => (call.url.startsWith(HERE) ? jsonAnswer({ error: { message: 'down' } }, 503) : chatAnswer('Hei'));
    expect((await step()).ok).toBe(false);
    expect(sentTo(OUT)).toEqual([]);
  });

  it('KEPT: with no rule the outside fallback answers', async () => {
    await world();
    await routing('here', 'outside');
    providerNet.answer = (call) => (call.url.startsWith(HERE) ? jsonAnswer({ error: { message: 'down' } }, 503) : chatAnswer('Hei'));
    expect((await step()).ok).toBe(true);
    expect(sentTo(OUT).join()).toContain(TEXT);
  });
});

describe('the other calls the node makes', () => {
  beforeEach(async () => { await world(); await rule({ allow: 'local' }); });
  const carol = { owner: 'carol', identity: ghii('carol'), isOwnerSession: true, scopes: ['*'], roles: ['owner'] };

  it('the owner\'s schedule runs on the local model and is refused on an outside one', async () => {
    const out = await createScheduleRecord({ storage: w.storage, config: w.config, scheduler: null } as never, carol, { kind: 'ai', cron: '0 7 * * 1', prompt: 'Summarise.', input_keys: [key] });
    if (!out.ok) throw new Error(out.message);
    const fire = async () => runAiJob(w.storage, w.config, (await w.storage.getScheduledJob(out.schedule.id))!);
    await routing('here');
    await fire();
    expect(sentTo(HERE).join()).toContain(TEXT);
    providerNet.sent = [];
    await routing('outside');
    await expect(fire()).rejects.toThrow(/Only an AI model that runs on this server/);
    expect(providerNet.sent).toEqual([]);
  });

  it('a workflow\'s model judge reads the record on the local model', async () => {
    await routing('here');
    providerNet.answer = () => chatAnswer('{"ok": true, "reason": "fine"}');
    const judged = async () => {
      const run = {
        runId: 'r2', workflowId: 'wf', vars: {}, keyPrefix: '', mode: 'full-live', status: 'running', steps: {}, startedAt: new Date().toISOString(),
        aiCaller: { caller: 'owner' }, defSnapshot: { llm: { approved: true }, steps: [] },
      } as unknown as WorkflowRun;
      const ctx = buildEvalCtx(w.storage, w.config, ghii('carol'), run);
      const rec = await ctx.read(key);
      return ctx.llm!({ key, content: rec!.value, ask: 'Is there a price?' });
    };
    expect(await judged()).toMatchObject({ ok: true, reason: 'fine' });
    expect(sentTo(HERE).join()).toContain('1000 euros');
    providerNet.sent = [];
    await routing('outside');
    expect(await judged()).toMatchObject({ ok: false, unjudged: true });
    expect(providerNet.sent).toEqual([]);
  });

  it('a decision is held to the model that decides', async () => {
    const reader = systemReader(w.deps, ghii('carol'));
    const caller = { principal: ghii('carol'), gaii: ghii('carol'), isOwner: true };
    const target = memoryTarget(ghii('carol'), key);
    await expect(reader.useForAi([target], { capability: 'decide', models: modelsOfDecision(w.storage, w.config, caller as never) })).rejects.toThrow(/Only an AI model that runs on this server/);
  });
});

describe('the models of one call (useForAi and the planner)', () => {
  beforeEach(async () => { await world(); });
  const target = () => memoryTarget(ghii('carol'), key);
  const call = (over: Record<string, unknown> = {}) => modelsOfAiCall(w.storage, w.config, ghii('carol'), { appId: 'x', caller: 'owner', ...over });

  it('KEPT: a caller that gives no model is refused under local, as before', async () => {
    await rule({ allow: 'local' });
    await expect(systemReader(w.deps, ghii('carol')).useForAi([target()], { capability: 'text' })).rejects.toThrow();
  });

  it('the refusal of the call itself: material accepted for one model cannot go to another', async () => {
    await rule({ allow: 'local' });
    await routing('here');
    const models = call();
    await systemReader(w.deps, ghii('carol')).useForAi([target()], { capability: 'text', models });
    await routing('outside');
    await expect(completeForOwner(w.storage, w.config, ghii('carol'), { prompt: TEXT, appId: 'x', caller: 'owner', models }))
      .rejects.toMatchObject({ code: 'CLASSIFIED', status: 403 });
    expect(providerNet.sent).toEqual([]);
  });

  it('content with no such rule plans nothing before the read', async () => {
    const plan = vi.spyOn(w.storage, 'getMemory');
    await routing('here');
    const models = call();
    plan.mockClear();
    await systemReader(w.deps, ghii('carol')).useForAi([target()], { capability: 'text', models });
    expect(plan.mock.calls.map(c => c[1]).filter(k => k.startsWith('ai.'))).toEqual([]);
  });

  it('KEPT: an agent of another program is still not shown the record itself', async () => {
    await rule({ allow: 'local' });
    await routing('here');
    const reader = readerForAgent(w.deps, `helper#${ghii('carol')}`, ['memory:read']);
    await reader.useForAi([target()], { capability: 'text', models: call() });
    expect(await reader.show([key], target)).toEqual([]);
  });
});
