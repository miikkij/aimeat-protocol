/**
 * @file test/unit/eval-run-authority.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An eval run asks again, before each trial, what a call would be asked (security review
 *   portion 40):
 *   - a function the operator switched off is not run by an eval, neither at the start nor when it is
 *     switched off between two trials (F-6f5083b1be);
 *   - the trials an agent started end when the agent is removed, loses its access token or loses a
 *     permission the start asked for, and when the run was closed (F-a0ebf7a27e);
 *   - a target name with a percent sign is read once from the URL (routes/evals/evals.ts).
 *   The use that stays: the owner in person, an agent that keeps its permissions, a token that is valid.
 *   The model is a mock that counts its calls, so a trial that was asked shows as a call.
 * @usage cd aimeat && pnpm exec vitest run test/unit/eval-run-authority.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const model = vi.hoisted(() => ({ calls: 0, after: null as null | ((call: number) => Promise<unknown>) }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
  ...await original<Record<string, unknown>>(),
  completeForOwner: vi.fn(async () => {
    model.calls++;
    await model.after?.(model.calls);
    return { content: '{"upper":"HI"}', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
  }),
}));

import { functionNode, defOf, NODE, type FunctionNode } from './ai-functions/function-node.js';
import { aiUnitNode } from '../helpers/ai-unit-node.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readEvalSet, writeEvalSet } from '../../src/services/evals-record/eval-sets.js';
import { runEvalFor, setEvalFor } from '../../src/services/evals/eval-ops.js';
import { evalsRouter } from '../../src/routes/evals/evals.js';

const ALICE = `alice@${NODE}`;
const TARGET = { kind: 'function' as const, name: 'shout' };
const CASES = ['a', 'b', 'c'].map(id => ({ id, prompt: '{"text":"hi"}', expect: [{ kind: 'contains' as const, value: 'HI' }] }));
const WORDS = ['memory:read', 'memory:write', 'ai:use'];
let n: FunctionNode;

beforeEach(async () => {
  model.calls = 0;
  model.after = null;
  n = functionNode();
  await n.account('alice');
  await n.plant('alice', defOf({ name: 'shout', prompt: 'Say it louder.' }));
  await writeEvalSet(n.storage, ALICE, TARGET, CASES, 1, ALICE);
});
afterEach(() => { n.close(); });

const owner = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never, NODE, n.storage);
const as = (gaii: string, scopes = WORDS) => callerFromAuth({ sub: gaii, owner: 'alice', roles: ['agent'], scopes } as never, NODE, n.storage);
const start = (caller: ReturnType<typeof owner>) => runEvalFor(n, caller, 'function', 'shout', {});

/** The newest run once no trial of it goes on. */
async function ended() {
  for (let i = 0; i < 400; i++) {
    const run = (await readEvalSet(n.storage, ALICE, TARGET))?.runs[0];
    if (run && run.status !== 'running') { await new Promise(r => setTimeout(r, 50)); return run; }
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('the eval run did not end');
}
const switchOff = () => n.storage.updateCapability(n.ref('alice', 'shout'), {
  operatorOverride: { disabled: true, reason: 'Not allowed here', by: 'erin', at: new Date().toISOString() } as never,
});

describe('a function the operator switched off', () => {
  it('DENIAL: an eval does not start on it, and no trial runs', async () => {
    await switchOff();
    expect(await start(owner())).toMatchObject({ ok: false, status: 410, code: 'CAPABILITY_GONE' });
    expect(model.calls).toBe(0);
    expect((await readEvalSet(n.storage, ALICE, TARGET))?.runs).toEqual([]);
  });

  it('DENIAL: switched off between two trials, the next one does not run and the run says why', async () => {
    model.after = async call => { if (call === 1) await switchOff(); };
    expect(await start(owner())).toMatchObject({ ok: true, status: 202 });
    const run = await ended();
    expect(model.calls).toBe(1);
    expect(run).toMatchObject({ status: 'failed' });
    expect(run.error).toContain('no longer available');
  });

  it('KEPT: its author still writes the cases of the function', async () => {
    await switchOff();
    expect(await setEvalFor(n, owner(), 'function', 'shout', { cases: CASES, repeats: 2 })).toMatchObject({ ok: true, data: { repeats: 2 } });
  });
});

describe('the rights of the agent that started the trials', () => {
  it.each([
    ['is removed', (gaii: string) => n.storage.deleteAgent(gaii), 'no longer connected'],
    ['loses ai:use', (gaii: string) => n.storage.updateAgent(gaii, { defaultScopes: ['memory:read', 'memory:write'] }), 'ai:use'],
    ['loses memory:write', (gaii: string) => n.storage.updateAgent(gaii, { defaultScopes: ['memory:read', 'ai:use'] }), 'memory:write'],
  ])('DENIAL: the agent %s after the first trial, and no further trial runs', async (_what, change, says) => {
    const gaii = await n.agent('claude', 'alice', WORDS);
    model.after = async call => { if (call === 1) await change(gaii); };
    expect(await start(as(gaii))).toMatchObject({ ok: true, status: 202 });
    const run = await ended();
    expect(model.calls).toBe(1);
    expect(run).toMatchObject({ status: 'failed', by: gaii });
    expect(run.error).toContain(says);
  });

  it('DENIAL: a run that was closed while a trial ran asks for no further trial', async () => {
    model.after = async call => {
      if (call !== 1) return;
      const set = (await readEvalSet(n.storage, ALICE, TARGET))!;
      const rec = (await n.storage.listAllMemory({ archived: 'include' })).items.find(r => (r.value as { spec?: string })?.spec === 'aimeat.evalset/1')!;
      await n.storage.setMemory({ ...rec, value: { ...set, runs: set.runs.map(r => ({ ...r, status: 'failed', error: 'Superseded by another run.' })) }, version: rec.version + 1 });
    };
    expect(await start(owner())).toMatchObject({ ok: true, status: 202 });
    const run = await ended();
    await new Promise(r => setTimeout(r, 200));
    expect(model.calls).toBe(1);
    expect(run.error).toBe('Superseded by another run.');
  });

  it('KEPT: the owner in person and an agent that keeps its permissions run every case', async () => {
    const gaii = await n.agent('claude', 'alice', WORDS);
    for (const caller of [owner(), as(gaii)]) {
      model.calls = 0;
      expect(await start(caller)).toMatchObject({ ok: true, status: 202 });
      expect(await ended()).toMatchObject({ status: 'done', with: { score: 1 } });
      expect(model.calls).toBe(3);
    }
  });

  it('KEPT: an access token that is valid runs every case; DENIAL: revoked after the first trial, it runs no more', async () => {
    const gaii = `laptop#${ALICE}`;
    await n.storage.createPat({
      id: 'pat-1', owner: 'alice', gaii, label: 'Laptop', tokenHash: 'hash-1', scopes: WORDS, createdAt: new Date().toISOString(), revoked: false,
    } as never);
    expect(await start(as(gaii))).toMatchObject({ ok: true });
    expect(await ended()).toMatchObject({ status: 'done', with: { score: 1 } });
    expect(model.calls).toBe(3);

    model.calls = 0;
    model.after = async call => { if (call === 1) await n.storage.revokePat('pat-1', 'alice'); };
    expect(await start(as(gaii))).toMatchObject({ ok: true });
    expect((await ended()).error).toContain('no longer connected');
    expect(model.calls).toBe(1);
  });
});

describe('the target name in the URL', () => {
  it('a name with a percent sign answers that there is no such set, and a plain one is found', async () => {
    const node = await aiUnitNode({ settings: null, routers: (config, storage) => [evalsRouter(config, storage)] });
    try {
      const get = async (name: string) => {
        const res = await fetch(`${node.base}/v1/evals/skill/${encodeURIComponent(name)}`);
        const body = res.headers.get('content-type')?.includes('json') ? await res.json() as { error?: { code: string }; data?: { target: { name: string } } } : {};
        return { status: res.status, code: body.error?.code, name: body.data?.target.name };
      };
      await writeEvalSet(node.storage, node.owner, { kind: 'skill', name: 'user:alice/sorting' }, CASES, 1, node.owner);
      expect(await get('user:alice/sorting')).toEqual({ status: 200, code: undefined, name: 'user:alice/sorting' });
      expect(await get('100%')).toEqual({ status: 404, code: 'NO_EVAL_SET', name: undefined });
      // Read twice, "sort%69ng" became "sorting": another set than the one the caller named.
      expect(await get('user:alice/sort%69ng')).toEqual({ status: 404, code: 'NO_EVAL_SET', name: undefined });
    } finally {
      await node.close();
    }
  });
});
