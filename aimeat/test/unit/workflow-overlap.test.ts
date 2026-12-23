/**
 * @file test/unit/workflow-overlap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow that allows one live run at a time has one, also when two starts, two reruns, or a start and
 *   a rerun come at the same moment (F-6642d506d3), and whoever continues a workspace workflow's run is its starter
 *   from there on, asked for the rights of what is left to do: a rerun deletes nothing, and a loop's condition reads
 *   (F-cca9ed39f3, F-540bfd58ab, F-7ceb6034d2; security review portion 39).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-overlap.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const model = vi.hoisted(() => ({ calls: 0, waiting: [] as Array<() => void> }));
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  completeForOwner: () => { model.calls++; return new Promise(resolve => { model.waiting.push(() => resolve({ content: 'text', model: 'm', usage: { costUsd: 0.01 } })); }); },
}));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { workflowUnit, aiStep, until } from '../helpers/workflow-engine-unit.js';
import { readActiveRuns } from '../../src/services/workflow/lifecycle.js';

const caller = { roles: ['owner'], scopes: [] };
const start = { mode: 'full-live' as const, caller };
/** A run whose step `a` failed, as the engine leaves one. */
const failedA = { status: 'partial' as const, endedAt: '2026-12-23T10:00:00.000Z' };
const RED = { a: { state: 'output-red' as const, endedAt: '2026-12-23T10:00:00.000Z' } };

beforeEach(() => { model.calls = 0; model.waiting = []; });
type Unit = ReturnType<typeof workflowUnit>;
const liveRuns = async (w: Unit) => (await readActiveRuns(w.storage, w.config.nodeId)).map(a => a.runId);

describe('F-6642d506d3: one live run of a workflow', () => {
  it('DENIAL: two starts at the same moment make one run, and the other start answers that it was skipped for it', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')]);
    const both = await Promise.all([w.engine.startRun(w.owner, 'alice', 'wf', start), w.engine.startRun(w.owner, 'alice', 'wf', start)]);
    const live = await liveRuns(w);
    expect(live).toHaveLength(1);
    expect(both.map(r => 'skipped' in r && r.skipped).sort()).toEqual([false, true]);
    expect(await until(() => model.calls === 1)).toBe(true);
    for (const go of model.waiting) go();
    expect(await until(async () => (await w.read(live[0]!)).status === 'done')).toBe(true);
    expect(model.calls).toBe(1);
  });

  it('DENIAL: two reruns at the same moment continue one run, and the other is refused and stays as it was', async () => {
    const w = workflowUnit();
    for (const runId of ['r1', 'r2']) await w.seed({ runId, steps: [aiStep('a')], states: RED, run: failedA });
    const [one, two] = await Promise.all(['r1', 'r2'].map(id => w.engine.rerunStep(w.owner, 'wf', id, 'a', caller, w.owner)));
    expect([one!.ok, two!.ok].sort()).toEqual([false, true]);
    const refused = (one!.ok ? two : one) as { code?: string };
    expect(refused.code).toBe('RUN_IN_FLIGHT');
    expect(await liveRuns(w)).toHaveLength(1);
    expect((await w.read(one!.ok ? 'r2' : 'r1')).status).toBe('partial');
    expect(await until(() => model.calls === 1)).toBe(true);
  });

  it('DENIAL: a start and a rerun at the same moment make one live run', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')]);
    await w.seed({ runId: 'r1', steps: [aiStep('a')], states: RED, run: failedA });
    await Promise.all([w.engine.rerunStep(w.owner, 'wf', 'r1', 'a', caller, w.owner), w.engine.startRun(w.owner, 'alice', 'wf', start)]);
    expect(await liveRuns(w)).toHaveLength(1);
  });

  it('usage: a workflow with `parallel` runs side by side, two workflows do not hold each other, and the next start after a run is over runs', async () => {
    const w = workflowUnit();
    await w.save('many', [aiStep('a')], { parallel: true });
    await w.save('wf', [aiStep('a')]);
    const started = await Promise.all([
      w.engine.startRun(w.owner, 'alice', 'many', start), w.engine.startRun(w.owner, 'alice', 'many', start), w.engine.startRun(w.owner, 'alice', 'wf', start),
    ]);
    expect(started.map(r => 'skipped' in r && r.skipped)).toEqual([false, false, false]);
    expect(await liveRuns(w)).toHaveLength(3);
    expect(await until(() => model.calls === 3)).toBe(true);
    for (const go of model.waiting) go();
    expect(await until(async () => (await liveRuns(w)).length === 0)).toBe(true);
    expect(await w.engine.startRun(w.owner, 'alice', 'wf', start)).toMatchObject({ skipped: false });
  });
});

describe('F-cca9ed39f3: who a continued run acts for', () => {
  const scope = { organism: 'org-1', ws: 'ws-1', id: 'wf', version: 1, publishedBy: 'alice@n1' };

  it('DENIAL: a member who continues another member\'s workspace run is its starter from there on', async () => {
    const w = workflowUnit();
    await w.seed({ steps: [aiStep('a')], def: { scope } as never, states: RED, run: { ...failedA, startedBy: 'bob' } });
    expect((await w.engine.rerunStep(w.owner, 'wf', 'r1', 'a', caller, 'carol@n1')).ok).toBe(true);
    const run = await w.read();
    expect(run.startedBy).toBe('carol');
    expect(run.reruns?.at(-1)).toMatchObject({ by: 'carol@n1' });
  });

  const BOT = 'bot#alice@n1';
  const FULL = ['memory:read', 'memory:read-as-owner', 'memory:write', 'memory:write-as-owner', 'ai:use'];
  const withBot = async (w: Unit, scopes: string[]) => {
    await w.storage.createOwner({ name: 'alice', publicKey: 'pk', createdAt: '2026-01-01T00:00:00.000Z', roles: ['owner'] } as never);
    await w.storage.createAgent({
      name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'pk-bot', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes,
      createdAt: '2026-01-02T00:00:00.000Z', lastSeen: '2026-01-02T00:00:00.000Z', registeredBy: 'alice',
    } as never);
  };

  it('usage: an agent that may not delete continues a run of a workflow with `fresh`, because only a start deletes', async () => {
    const w = workflowUnit();
    await withBot(w, FULL);
    // An output check of a record no step writes: `fresh` deletes it at a start, so a start asks for the delete.
    const checked = aiStep('a', { success_signal: { kind: 'deterministic', key: 'notes.alice', op: 'nonempty' } } as never);
    await w.put('notes.alice', 'the text');
    await w.seed({ steps: [checked], def: { fresh: true } as never, states: RED, run: failedA });
    const r = await w.engine.rerunStep(w.owner, 'wf', 'r1', 'a', { roles: ['agent'], scopes: FULL, sub: BOT } as never, BOT);
    expect(r).toMatchObject({ ok: true });
    expect((await w.storage.getMemory(w.owner, 'notes.alice'))?.value).toBe('the text');
  });

  it('DENIAL: a run in flight whose agent may no longer read is refused before a loop\'s `while` reads the record', async () => {
    const seeded = async (scopes: string[]) => {
      const w = workflowUnit();
      await withBot(w, scopes);
      const loop = { id: 'l', kind: 'while', first: 'a', last: 'a', max: 2, while: { kind: 'deterministic', key: 'notes.alice', op: 'nonempty' } };
      // A step that itself reads no record of the owner's: only the loop's condition does.
      const step = aiStep('a', { action: { kind: 'trigger-geai', geai: 'eco:app#alice@n1', capability: 'c' } });
      await w.seed({ steps: [step], def: { loops: [loop] } as never, run: { principal: { kind: 'agent', id: BOT } } as never });
      await w.engine.sweep();
      return w.read();
    };
    const run = await seeded(['work:request']);
    expect(run.status).toBe('refused');
    expect(run.reason).toContain('memory:read');
    expect((await seeded(['work:request', ...FULL])).status).not.toBe('refused');
  });

  it('usage: a personal run keeps no starter of its own', async () => {
    const w = workflowUnit();
    await w.seed({ steps: [aiStep('a')], states: RED, run: failedA });
    expect((await w.engine.rerunStep(w.owner, 'wf', 'r1', 'a', caller, w.owner)).ok).toBe(true);
    expect((await w.read()).startedBy).toBeUndefined();
  });
});
