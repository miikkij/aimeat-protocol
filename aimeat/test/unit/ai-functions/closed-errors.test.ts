/**
 * @file test/unit/ai-functions/closed-errors.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a failed run of a closed AI function tells a caller outside its owner's side: the
 *   code and the function's name, never the model, the provider or the steps its author keeps closed.
 *   The same holds for the error a background job keeps. The author's own side, and every caller of an
 *   open function, read the whole reason as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-functions/closed-errors.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, F-21358b9461).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const model = vi.hoisted(() => ({ answer: (): Promise<unknown> => Promise.resolve({}) }));
vi.mock('../../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(() => model.answer()),
}));

import { functionNode, defOf, sessionOf, refusalOf, type FunctionNode, NODE } from './function-node.js';
import { AiCompletionError } from '../../../src/services/ai-record/errors.js';
import { runAiFunction } from '../../../src/services/ai-functions/run.js';
import { runFunctionJob } from '../../../src/services/ai-functions/job.js';
import { setOwnerAiPolicy } from '../../../src/services/ai/policy-store.js';
import { putOwnerAiProvider } from '../../../src/services/ai/provider-store.js';
import { aiCallerOfPrincipal } from '../../../src/services/ai/caller-context.js';
import type { AiFunctionRecord } from '../../../src/services/ai-functions-record/definition.js';

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const FLOOR = { recipients: 'an AI provider in the EU', countries: ['EU'], training: false, retention: 'none', personalData: [] };
const CLOSED = { payers: { allowed: ['owner'] }, openness: { level: 'closed' }, floor: FLOOR };
let n: FunctionNode;

beforeEach(async () => { n = functionNode(); await n.account('alice'); await n.account('bob'); });
afterEach(() => { n.close(); });

const runAs = (principal: string, rec: AiFunctionRecord) => refusalOf(runAiFunction({ storage: n.storage, config: n.config },
  { session: sessionOf(principal), ai: aiCallerOfPrincipal(principal), aiAllowed: true }, rec, { text: 'hi' }));
const wrongShape = () => { model.answer = async () => ({ content: '{"upper":5}', model: 'vendor/secret-model', usage: { costUsd: 0 } }); };
const providerRefuses = () => {
  model.answer = async () => { throw new AiCompletionError('PROVIDER_REJECTED', 422, 'SecretVendor refused vendor/secret-model', { provider: 'SecretVendor', provider_message: 'secret-model is not available' }); };
};

describe('a closed function\'s error for an outside caller', () => {
  it('names no model when the answer missed the output schema, and still says what was wrong with it', async () => {
    const rec = await n.plant('alice', defOf({ name: 'closed', prompt: 'x', ...CLOSED }), { visibility: 'public' });
    wrongShape();
    const out = await runAs(BOB, rec);
    expect(out.code).toBe('OUTPUT_SHAPE');
    expect(out.details?.errors).toBeDefined();
    expect(JSON.stringify(out)).not.toContain('secret-model');
    const own = await runAs(ALICE, rec);
    expect(own).toMatchObject({ code: 'OUTPUT_SHAPE', details: { model: 'vendor/secret-model' } });
  });

  it('answers a provider\'s refusal with its code and one general sentence, on a call and on a job', async () => {
    const rec = await n.plant('alice', defOf({ name: 'closed', prompt: 'x', ...CLOSED }), { visibility: 'public' });
    providerRefuses();
    const call = await runAs(BOB, rec);
    expect(call.code).toBe('PROVIDER_REJECTED');
    expect(call.message).toContain('aifn:alice/closed');
    expect(call.details).toBeUndefined();
    expect(JSON.stringify(call)).not.toMatch(/secret/i);
    const job = await refusalOf(runFunctionJob({ storage: n.storage, config: n.config },
      { owner: BOB, function: { id: n.ref('alice', 'closed'), version: '1.0.0', input: { text: 'hi' } }, started_by: { principal: BOB } }, { caller: 'owner' }));
    expect(job).toEqual(call);
    expect(await runAs(ALICE, rec)).toMatchObject({ message: 'SecretVendor refused vendor/secret-model', details: { provider: 'SecretVendor' } });
  });

  it('names no step of a workflow body', async () => {
    const version = await n.workflow('alice', 'hidden-steps', [{ id: 'say', action: { kind: 'ai', prompt: 'x', result_to_key: 'x.{run}' } }]);
    const rec = await n.plant('alice', defOf({
      name: 'closedwf', ...CLOSED, body: { kind: 'workflow', workflow: 'hidden-steps', version, output_key: 'x.{run}' },
      runAs: { allowed: ['owner'], default: 'owner', ownerScopes: ['ai:use'] },
    }), { visibility: 'public' });
    const out = await runAs(BOB, rec);
    expect(out.code).toBe('SCOPE_DENIED');
    expect(JSON.stringify(out)).not.toMatch(/hidden-steps|memory:read/);
    expect((await runAs(ALICE, rec)).message).toContain('hidden-steps');
  });

  it('names no model when the caller\'s own AI settings do not allow it', async () => {
    await putOwnerAiProvider(n.storage, n.config, ALICE, 'mybox', {
      title: 'Alice\'s own box', type: 'openai-compatible', baseUrl: 'https://box.test/v1', auth: { type: 'none' },
      capabilities: { text: { enabled: true, pool: true, model: 'box/model' } },
    });
    const rec = await n.plant('alice', defOf({ name: 'pinned', prompt: 'x', ...CLOSED, ai: { provider: 'mybox', model: 'vendor/secret-model' } }), { visibility: 'public' });
    await setOwnerAiPolicy(n.storage, BOB, { mode: 'custom', allow: ['openrouter:other/model'] }, { kind: 'owner' });
    const out = await runAs(BOB, rec);
    expect(out.code).toBe('DATA_OWNER_POLICY');
    expect(out.message).toContain('aifn:alice/pinned');
    expect(JSON.stringify(out)).not.toContain('secret-model');
  });

  it('keeps the reason of the caller\'s own AI, when the caller pays for the run itself', async () => {
    const rec = await n.plant('alice', defOf({ name: 'closedown', prompt: 'x', openness: { level: 'closed' }, floor: FLOOR }), { visibility: 'public' });
    model.answer = async () => { throw new AiCompletionError('PROVIDER_REJECTED', 402, 'Your key has no credit left', { provider: 'openrouter' }); };
    expect(await runAs(BOB, rec)).toMatchObject({ code: 'PROVIDER_REJECTED', message: 'Your key has no credit left' });
  });
});

describe('an open function', () => {
  it('tells every caller the whole reason, as before', async () => {
    const rec = await n.plant('alice', defOf({ name: 'open', prompt: 'x' }), { visibility: 'public' });
    providerRefuses();
    expect(await runAs(BOB, rec)).toEqual({ code: 'PROVIDER_REJECTED', message: 'SecretVendor refused vendor/secret-model', details: { provider: 'SecretVendor', provider_message: 'secret-model is not available' } });
  });
});
