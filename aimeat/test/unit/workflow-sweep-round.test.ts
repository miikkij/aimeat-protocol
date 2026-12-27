/**
 * @file test/unit/workflow-sweep-round.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The watchdog's round over every account's runs (security review portion 39): a run whose check
 *   cannot be read stops nobody else's run and ends with its reason, a start whose check keys cannot be built is
 *   refused with the reason (F-19cbc959ce), and one account's slow check holds no other account (F-f9eb198438).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-sweep-round.test.ts
 * @version-history
 *   2026-12-27 -- The account's state is read from account/paused.ts.
 *   v1.1.0 -- 2026-12-23 -- An entry of the active-run index whose run is over or gone is removed.
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';

const model = vi.hoisted(() => ({ calls: [] as Array<{ account: string; answer: (ok: boolean) => void }>, slow: '' }));
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  completeForOwner: (_s: unknown, _c: unknown, account: string) => new Promise(resolve => {
    const answer = (ok: boolean) => resolve({ content: JSON.stringify({ ok, reason: 'r' }), usage: { costUsd: 0.01 } });
    model.calls.push({ account, answer });
    if (account !== model.slow) answer(true);
  }),
}));
const away = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/services/account/paused.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/account/paused.js')>(),
  pausedAccountSkip: async () => (away.on ? 'the account is deactivated' : null),
}));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { notify } from '../../src/services/notify.js';
import { workflowUnit, agentStep, aiStep, has, llm, until, pause, NODE } from '../helpers/workflow-engine-unit.js';
import { preflightWorkflow } from '../../src/services/workflow/preflight.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';
import { workflowEvent } from '../../src/services/workflow/internal/workflow-event.js';
import { holdEvent, readWaitingEvents } from '../../src/services/workflow/internal/engine-coalesce.js';

beforeEach(() => { away.on = false; model.calls.length = 0; model.slow = ''; vi.mocked(notify).mockClear(); });
afterEach(() => { vi.useRealTimers(); });

const BOB = `bob@${NODE}`;
/** A step dispatched `minutes` ago. */
const sent = (minutes = 1) => ({ state: 'dispatched' as const, startedAt: new Date(Date.now() - minutes * 60_000).toISOString() });

describe('F-19cbc959ce: a check whose key cannot be built', () => {
  it('DENIAL: a run in flight whose key holds "::" ends with its reason, and the next account\'s run is still swept', async () => {
    const w = workflowUnit();
    await w.seed({ runId: 'bad', vars: { x: 'a::b' }, steps: [agentStep('s', { success_signal: has('out.{x}') })], states: { s: sent() } });
    await w.put('done.out', 'text', BOB);
    await w.seed({ owner: BOB, runId: 'good', steps: [agentStep('s', { success_signal: has('done.out') })], states: { s: sent() } });
    await w.engine.sweep();
    expect((await w.read('good', 'wf', BOB)).status).toBe('done');
    const bad = await w.read('bad');
    expect(bad.status).toBe('partial');
    expect(bad.steps.s.state).toBe('output-red');
    expect(bad.steps.s.failure?.code).toBe('KEY_NOT_BUILT');
    expect(bad.steps.s.failure?.message).toContain('::');
  });

  it('DENIAL: an input check and a condition whose key cannot be built end the step, and the owner is told', async () => {
    const w = workflowUnit();
    const alerts: string[] = [];
    w.engine.setPushService({ enabled: true, sendNotification: async (who: string) => { alerts.push(who); } } as never);
    await w.seed({ runId: 'bad', vars: { x: 'a::b' }, steps: [
      agentStep('gate', { required_to_function: has('in.{x}') }), agentStep('cond', { when: has('in.{x}') }), agentStep('next', { after: ['gate'] }),
    ] });
    await w.engine.sweep();
    const run = await w.read('bad');
    expect(run.status).toBe('partial');
    expect([run.steps.gate.state, run.steps.cond.state, run.steps.next.state]).toEqual(['input-red', 'input-red', 'skipped']);
    expect([run.steps.gate.failure?.code, run.steps.cond.failure?.code]).toEqual(['KEY_NOT_BUILT', 'KEY_NOT_BUILT']);
    expect(alerts.length).toBeGreaterThan(0);
  });

  it('DENIAL: a run that cannot be read or saved is logged, and the rest of the round goes on', async () => {
    const w = workflowUnit();
    await w.seed({ runId: 'bad', steps: [agentStep('s', { success_signal: has('out.s') })], states: { s: sent() } });
    await w.put('done.out', 'text', BOB);
    await w.seed({ owner: BOB, runId: 'good', steps: [agentStep('s', { success_signal: has('done.out') })], states: { s: sent() } });
    const real = w.storage.getWorkflowRun!.bind(w.storage);
    (w.storage as Storage & { getWorkflowRun: unknown }).getWorkflowRun = async (o: string, id: string, wf?: string) => { if (id === 'bad') throw new Error('unreadable'); return real(o, id, wf as string); };
    await w.engine.sweep();
    expect((await w.read('good', 'wf', BOB)).status).toBe('done');
  });

  it('DENIAL: a start by hand whose check key cannot be built is refused with the reason, and nothing starts', async () => {
    const w = workflowUnit();
    expect((await w.save('wf', [aiStep('a', { action: { kind: 'ai', prompt: 'Write.', result_to_key: 'out.{x}' } })], { vars: [{ name: 'x', type: 'string', description: 'x' }] })).ok).toBe(true);
    const r = await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live', vars: { x: 'a::b' }, caller: { roles: ['owner'], scopes: [] } });
    expect('error' in r && r.error.join(' ')).toMatch(/step "a".*"\{x\}".*"::"/);
    expect(await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'signals-only', vars: { x: 'a::b' }, caller: { roles: ['owner'], scopes: [] } })).toHaveProperty('error');
    expect(await w.storage.getMemory(`system@${NODE}`, 'workflows.active')).toBeNull();
    expect(model.calls).toHaveLength(0);
    const p = await preflightWorkflow({ storage: w.storage, config: w.config, engine: w.engine }, w.owner, 'alice', 'wf', { x: 'a::b' }, { roles: ['owner'], scopes: [] });
    expect(p.ok).toBe(false);
  });

  it('DENIAL: a trigger\'s start whose check key cannot be built leaves one refused run with the reason, and the owner is told once', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a', { action: { kind: 'ai', prompt: 'Write.', result_to_key: 'out.{x}' } })], { vars: [{ name: 'x', type: 'string', description: 'x', default: 'a::b' }] });
    const first = await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live' });
    expect(first).toMatchObject({ skipped: true });
    const run = await w.read((first as { runId: string }).runId);
    expect(run.status).toBe('refused');
    expect(run.reason).toContain('"::"');
    await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live' });
    expect(vi.mocked(notify).mock.calls.filter(c => (c[2] as { type: string }).type === 'workflow_run_refused')).toHaveLength(1);
    expect(model.calls).toHaveLength(0);
  });

  it('usage: an ordinary value with ":" in it starts and runs, as does a "::" in a value no key uses', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a', { action: { kind: 'ai', prompt: 'Write {note}.', result_to_key: 'out.{x}' } })], { vars: [{ name: 'x', type: 'string', description: 'x' }, { name: 'note', type: 'string', description: 'n' }] });
    const r = await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live', vars: { x: 'ref:7', note: 'std::vector' }, caller: { roles: ['owner'], scopes: [] } });
    expect(r).toMatchObject({ skipped: false });
    const id = (r as { runId: string }).runId;
    expect(await until(async () => (await w.read(id)).status === 'done')).toBe(true);
    expect((await w.storage.getMemory(w.owner, 'out.ref:7'))?.value).toContain('ok');
  });
});

describe('an entry of workflows.active whose run is over or gone', () => {
  const SYSTEM = `system@${NODE}`;
  const listed = async (w: ReturnType<typeof workflowUnit>) => ((await w.storage.getMemory(SYSTEM, 'workflows.active'))!.value as Array<{ runId: string }>).map(e => e.runId).sort();

  it('DENIAL: the watchdog removes both, and only those: a run in flight keeps its entry and is swept as before', async () => {
    const w = workflowUnit();
    await w.seed({ runId: 'over', steps: [agentStep('s')], states: { s: { state: 'green' } }, run: { status: 'done' } });
    await w.seed({ runId: 'waits', steps: [agentStep('s', { success_signal: has('not.there') })], states: { s: sent() } });
    await w.seed({ owner: BOB, runId: 'bobs', steps: [agentStep('s', { success_signal: has('not.there') })], states: { s: sent() } });
    await w.put('workflows.active', [
      { ownerGhii: w.owner, workflowId: 'wf', runId: 'over' }, { ownerGhii: w.owner, workflowId: 'wf', runId: 'gone' },
      { ownerGhii: w.owner, workflowId: 'wf', runId: 'waits' }, { ownerGhii: BOB, workflowId: 'wf', runId: 'bobs' },
    ], SYSTEM);
    await w.engine.sweep();
    expect(await listed(w)).toEqual(['bobs', 'waits']);
    expect((await w.read('waits')).status).toBe('waiting-step');
    expect((await w.read('over')).status).toBe('done');
  });

  it('DENIAL: a run that goes on between the read and the removal is listed again', async () => {
    const w = workflowUnit();
    await w.seed({ runId: 'back', steps: [agentStep('s', { success_signal: has('not.there') })], states: { s: sent() }, run: { status: 'partial' } });
    await w.put('workflows.active', [{ ownerGhii: w.owner, workflowId: 'wf', runId: 'back' }], SYSTEM);
    const real = w.storage.setMemoryIfVersion.bind(w.storage);
    w.storage.setMemoryIfVersion = async (...a: Parameters<typeof real>) => {
      if (a[0].key === 'workflows.active' && !(a[0].value as unknown[]).length) {
        // Another process takes the run up again: it finds the entry in place, so it adds none.
        const run = await w.read('back');
        run.status = 'waiting-step';
        await saveRun(w.storage, w.owner, run);
      }
      return real(...a);
    };
    await w.engine.sweep();
    expect(await listed(w)).toEqual(['back']);
  });

  it('DENIAL: an event that waited for the ended run is started once its entry is gone', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')], { trigger: { kind: 'event', on: 'memory.write', match: { key: 'in.x' }, coalesce: true } });
    await w.seed({ runId: 'over', steps: [aiStep('a')], states: { a: { state: 'green' } }, run: { status: 'done' } });
    await w.put('workflows.active', [{ ownerGhii: w.owner, workflowId: 'wf', runId: 'over' }], SYSTEM);
    await holdEvent(w.storage, NODE, w.owner, 'wf', workflowEvent('memory.write', { key: 'in.x' }));
    await w.engine.sweep();
    expect(await until(async () => (await readWaitingEvents(w.storage, NODE)).length === 0)).toBe(true);
    expect(await until(() => model.calls.length === 1)).toBe(true);
  });

  it('usage: a run that cannot be read keeps its entry', async () => {
    const w = workflowUnit();
    await w.seed({ runId: 'r1', steps: [agentStep('s', { success_signal: has('not.there') })], states: { s: sent() } });
    w.storage.getWorkflowRun = async () => { throw new Error('unreadable'); };
    await w.engine.sweep();
    expect(await listed(w)).toEqual(['r1']);
  });
});

describe('an event that waits for a run', () => {
  const waiting = async (w: ReturnType<typeof workflowUnit>) => (await readWaitingEvents(w.storage, NODE)).length;
  const event = () => workflowEvent('memory.write', { key: 'in.x' });

  it('DENIAL: is started when the run it waited for was a trial run', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')], { trigger: { kind: 'event', on: 'memory.write', match: { key: 'in.x' }, coalesce: true } });
    await w.put('done.out', 'text');
    await w.seed({ runId: 'trial', steps: [agentStep('s', { success_signal: has('done.out') })], states: { s: sent() }, run: { mode: 'full-sandbox' } });
    await holdEvent(w.storage, NODE, w.owner, 'wf', event());
    await w.engine.sweep();
    expect((await w.read('trial')).status).toBe('done');
    expect(await until(() => model.calls.length === 1)).toBe(true);
    expect(await waiting(w)).toBe(0);
  });

  it('DENIAL: stays while the account is deactivated, and is started after that', async () => {
    const w = workflowUnit();
    await w.save('wf', [aiStep('a')], { trigger: { kind: 'event', on: 'memory.write', match: { key: 'in.x' }, coalesce: true } });
    await holdEvent(w.storage, NODE, w.owner, 'wf', event());
    away.on = true;
    await w.engine.start();
    await pause(100);
    expect(await waiting(w)).toBe(1);
    away.on = false;
    await w.engine.start();
    expect(await until(() => model.calls.length === 1)).toBe(true);
    expect(await waiting(w)).toBe(0);
    w.engine.stop();
  });
});

describe('F-f9eb198438: one account\'s slow check', () => {
  it('DENIAL: while one account\'s check waits for its model, every other account\'s run is swept, and the slow check still decides its own step', async () => {
    const w = workflowUnit();
    model.slow = w.owner;
    await w.put('text', 'mine');
    for (const id of ['slow1', 'slow2']) await w.seed({ runId: id, workflowId: id, def: { llm: { approved: true } }, steps: [agentStep('s', { success_signal: llm('text') })], states: { s: sent() } });
    for (const who of ['bob', 'carol', 'dave']) {
      await w.put('done.out', 'text', `${who}@${NODE}`);
      await w.seed({ owner: `${who}@${NODE}`, runId: who, steps: [agentStep('s', { success_signal: has('done.out') })], states: { s: sent() } });
    }
    const round = w.engine.sweep();
    expect(await until(async () => (await w.read('dave', 'wf', `dave@${NODE}`)).status === 'done')).toBe(true);
    expect((await w.read('slow1', 'slow1')).status).toBe('waiting-step');
    // The next round, with the first one still waiting, reaches everybody else and asks the slow check no second time.
    await w.put('done.out', 'text', `erin@${NODE}`);
    await w.seed({ owner: `erin@${NODE}`, runId: 'erin', steps: [agentStep('s', { success_signal: has('done.out') })], states: { s: sent() } });
    void w.engine.sweep();
    expect(await until(async () => (await w.read('erin', 'wf', `erin@${NODE}`)).status === 'done')).toBe(true);
    expect(model.calls.filter(c => c.account === w.owner)).toHaveLength(1);
    model.calls[0]!.answer(true);
    expect(await until(() => model.calls.length === 2)).toBe(true);
    model.calls[1]!.answer(true);
    await round;
    expect((await w.read('slow1', 'slow1')).status).toBe('done');
    expect((await w.read('slow2', 'slow2')).status).toBe('done');
  });

  it('DENIAL: a check the round waits too long for is left behind: the round ends, the account\'s other runs are swept, and the late answer still counts', async () => {
    const w = workflowUnit();
    model.slow = w.owner;
    await w.put('text', 'mine');
    await w.put('done.out', 'text');
    await w.seed({ runId: 'slow', workflowId: 'slow', def: { llm: { approved: true } }, steps: [agentStep('s', { success_signal: llm('text') })], states: { s: sent() } });
    await w.seed({ runId: 'quick', workflowId: 'quick', steps: [agentStep('s', { success_signal: has('done.out') })], states: { s: sent() } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let over = false;
    const round = w.engine.sweep().then(() => { over = true; });
    for (let i = 0; i < 200 && !model.calls.length; i++) await new Promise(r => setImmediate(r));
    expect(model.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(61_000);
    for (let i = 0; i < 400 && !over; i++) await new Promise(r => setImmediate(r));
    expect(over).toBe(true);
    await round;
    vi.useRealTimers();
    expect((await w.read('quick', 'quick')).status).toBe('done');
    model.calls[0]!.answer(true);
    expect(await until(async () => (await w.read('slow', 'slow')).status === 'done')).toBe(true);
    expect(model.calls).toHaveLength(1);
  });

  it('DENIAL: at most eight accounts are swept at once', async () => {
    const w = workflowUnit();
    let open = 0; let most = 0;
    const real = w.storage.getWorkflowRun!.bind(w.storage);
    (w.storage as Storage & { getWorkflowRun: unknown }).getWorkflowRun = async (o: string, id: string, wf?: string) => {
      open++; most = Math.max(most, open); await pause(5); open--; return real(o, id, wf as string);
    };
    for (let i = 0; i < 20; i++) await w.seed({ owner: `user${i}@${NODE}`, runId: `r${i}`, steps: [agentStep('s', { success_signal: has('x') })], states: { s: sent() } });
    most = 0;
    await w.engine.sweep();
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });
});
