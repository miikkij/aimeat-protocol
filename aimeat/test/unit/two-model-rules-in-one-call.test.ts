/**
 * @file test/unit/two-model-rules-in-one-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two records of one AI call whose permissions name different programs, read one after the other
 *   with the same models (ai-record/models-of-call.ts). No model is allowed to have both, so nothing is sent.
 * @usage cd aimeat && pnpm exec vitest run test/unit/two-model-rules-in-one-call.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { chatAnswer, providerNet } from '../helpers/ai-unit-node.js';
import { ORG, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { dispatchAiStep } from '../../src/services/workflow/internal/engine-ai-step.js';
import { AiJobService } from '../../src/services/ai-jobs/service.js';
import { setPermission } from '../../src/services/ai-permission/service.js';
import { modelsOfCall, type ModelsOfCall } from '../../src/services/ai-record/models-of-call.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { clearHealth } from '../../src/services/ai/internal/health.js';

const FIRST = 'The first customer pays 1000 euros.';
const SECOND = 'The second customer pays 2000 euros.';
const provider = (id: string, model: string) => ({
  id, type: 'openai-compatible', title: id, baseUrl: `https://${id}.test/v1`, auth: { type: 'env', env: 'AIMEAT_AI_KEY_OUTSIDE' }, capabilities: { text: { enabled: true, model } },
});
let w: RiskWorld;
let first = '';
const second = `organism.${ORG}.w.ws-other.shared.notes.n2.latest`;

beforeEach(async () => {
  process.env.AIMEAT_AI_KEY_OUTSIDE = 'sk-out';
  providerNet.reset();
  providerNet.answer = (call) => chatAnswer('Hei', { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 }, String(call.body.model));
  for (const id of ['one', 'two']) clearHealth('node', id);
  w = await makeRiskWorld({
    aiProviders: JSON.stringify([provider('one', 'openai/gpt'), provider('two', 'anthropic/claude')]), aiProviderAllowlist: [], openrouterInstanceKey: '',
  } as never);
  await loadCatalog(w.storage, w.config);
  await w.put(ghii('dave'), `organism.${ORG}.meta.workspaces`, { workspaces: [
    { id: WS, name: 'Notes', createdAt: '2026-12-28T00:00:00.000Z', createdBy: 'alice' }, { id: 'ws-other', name: 'Other', createdAt: '2026-12-28T00:00:00.000Z', createdBy: 'carol' }] });
  first = await w.publish('carol', 'n1', FIRST);
  await w.put(ghii('carol'), second, SECOND);
  // Provider "one" (openai) is asked first, "two" (anthropic) next.
  await w.put(ghii('carol'), 'ai.routing.owner', { version: 1, defaults: { text: ['one', 'two'] }, rules: { fallbackMayLeaveMachine: true } });
  await setPermission(w.deps, w.decider('dave'), ORG, { given_by: 'Second customer', allow: 'named', programs: ['openai'] });
  await setPermission(w.deps, w.decider('dave'), ORG, { ws: WS, given_by: 'First customer', allow: 'named', programs: ['anthropic'] });
});
afterEach(() => { delete process.env.AIMEAT_AI_KEY_OUTSIDE; for (const id of ['one', 'two']) clearHealth('node', id); w.close(); });

/** Which provider got which text. */
const sent = () => providerNet.sent.map(c => ({ to: new URL(c.url).host, first: JSON.stringify(c.body).includes(FIRST), second: JSON.stringify(c.body).includes(SECOND) }));

async function step(action: Record<string, unknown>): Promise<{ ok: boolean; why: string }> {
  const run = {
    runId: 'r1', workflowId: 'wf', vars: {}, keyPrefix: '', mode: 'full-live', status: 'running', steps: {}, startedAt: new Date().toISOString(), aiCaller: { caller: 'owner' },
  } as unknown as WorkflowRun;
  await w.put(ghii('carol'), 'workflows.run.wf.r1', run);
  return new Promise(resolve => {
    dispatchAiStep(w.deps as never, ghii('carol'), run, { id: 's1', description: { en_US: 'S' } } as unknown as WorkflowStep,
      { kind: 'ai', ...action } as never,
      async (_o, _w, _r, _s, ok, _cost, _call, _write, info) => { resolve({ ok, why: info?.failure?.message ?? '' }); });
  });
}

describe('modelsOfCall.narrow, when no model is left', () => {
  const planOf = (...refs: string[]) => async (m: ModelsOfCall) => { for (const r of refs) if (m.allows(r)) return; };

  it('names a model the new rule refuses, and the call keeps the models of the rules before it', async () => {
    const models = modelsOfCall(planOf('a:1', 'b:2'));
    expect((await models.narrow(r => r === 'b:2')).left).toEqual(['b:2']);
    expect(await models.narrow(r => r === 'a:1')).toEqual({ left: [], first: 'b:2' });
    expect([models.allows('a:1'), models.allows('b:2')]).toEqual([false, true]);
  });

  it('holds the call to a rule that lets every model an earlier rule keeps out', async () => {
    const models = modelsOfCall(planOf('a:1'));
    models.hold(r => r === 'b:2');
    expect(await models.narrow(r => r === 'a:1')).toEqual({ left: [], first: 'a:1' });
    // The content was let in for a:1, so no model that only the earlier rule allows gets it.
    expect([models.allows('a:1'), models.allows('b:2')]).toEqual([false, false]);
  });
});

describe('two records whose permissions name different AI programs, in one call', () => {
  it('KEPT: each alone goes to the program its customer named', async () => {
    expect((await step({ prompt: 'Sum up.', input_keys: [first] })).ok).toBe(true);
    expect((await step({ prompt: 'Sum up.', input_keys: [second] })).ok).toBe(true);
    expect(sent()).toEqual([{ to: 'two.test', first: true, second: false }, { to: 'one.test', first: false, second: true }]);
  });

  it('KEPT: read together, no model may have both and nothing is sent', async () => {
    expect((await step({ prompt: 'Sum up.', input_keys: [first, second] })).ok).toBe(false);
    expect(sent()).toEqual([]);
  });

  it('a workflow step that reads its prompt and then its input is refused, and nothing is sent', async () => {
    const got = await step({ prompt_key: first, input_keys: [second] });
    expect(sent()).toEqual([]);
    expect(got.ok).toBe(false);
  });

  it('an AI job that reads its inputs one by one is refused, and nothing is sent', async () => {
    const jobs = new AiJobService(w.config, w.storage);
    const started = await jobs.startJob({ prompt: 'Sum up.', input_keys: [first, second], result_key: 'out.sum' } as never, { ownerGhii: ghii('carol'), createdBy: ghii('carol') } as never)
      .then(() => 'started', (e: Error) => e.message);
    if (started === 'started') await vi.waitFor(() => { if (!providerNet.sent.length) throw new Error('not yet'); }, { timeout: 5000 }).catch(() => undefined);
    expect(sent()).toEqual([]);
    expect(started).not.toBe('started');
  });
});
