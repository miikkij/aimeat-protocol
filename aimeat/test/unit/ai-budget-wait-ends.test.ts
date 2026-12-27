/**
 * @file test/unit/ai-budget-wait-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A call that waits for the budget (src/services/ai/budget-hold.ts inBudgetTurn) is sent only
 *   while the work it is made for still waits for it, and nothing that others wait on waits for the
 *   budget (security review portion 31, round 5). Proven before the fix: the waiting calls of a run the
 *   owner had cancelled were sent and paid, a workflow's check waited while it held the run's lock, so
 *   the owner's cancel got no answer and the watchdog stopped for every account, and a woken call that
 *   was refused again left the next one asleep. The jobs are in ai-job-budget-wait.test.ts.
 * @structure a workflow step that ended · a workflow's check · a schedule · the answer test · the queue
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-budget-wait-ends.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { gate, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { addBob, answered, busyNode, longCall, pause, sentWith, until, type BusyNode } from '../helpers/budget-busy.js';
import { goneNode, says } from '../helpers/account-gone.js';
import { registerChain, releaseChain, topChain, chainRef } from '../../src/services/ai-functions/chain.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { holdBudget, inBudgetTurn } from '../../src/services/ai/budget-hold.js';
import { checkDefinition, functionRef } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { runFunctionScheduleJob } from '../../src/services/schedule/function-job.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { buildFactsValue, publicFactsKey } from '../../src/services/company-public/facts.js';
import { answerTestKey } from '../../src/models/answer-test-schemas.js';
import { VISIBILITY_SETTINGS_KEY } from '../../src/models/visibility-schemas.js';
import { runMonthlyAnswerTests } from '../../src/services/visibility/answer-test.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { buildEvalCtx } from '../../src/services/workflow/internal/eval-context.js';
import { readRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';

let up: BusyNode;
let node: AiUnitNode;
let n = 0;
async function start(over: Parameters<typeof busyNode>[1] = {}): Promise<void> {
    up = await busyNode(`aimeat-wait-ends-${n++}`, over);
    node = up.node;
}
/** Let the long call answer, and give every call that waited for it the time to be sent. */
async function letGo(): Promise<void> { up.open(); await up.first; await pause(400); }
afterEach(async () => { up.open(); await up.first; await pause(50); await node.close(); });

const now = () => new Date().toISOString();
const five = 5 * 60_000;

/** alice's private function `shout`, written as the store writes one. */
async function plantShout(): Promise<string> {
    const r = checkDefinition({
        title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.',
        input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } },
    });
    if (!r.ok) throw new Error(r.message);
    const at = now();
    await functionRecords(node.storage).put(node.owner, 'shout', {
        spec: 'aimeat.ai-function/v1', name: 'shout', ownerGhii: node.owner, current: '1.0.0', createdAt: at, updatedAt: at,
        versions: [{ version: '1.0.0', def: r.value, publishedAt: at, publishedBy: node.owner }],
    });
    await upsertRow(node.storage, rowFor('alice', node.owner, r.value, { visibility: 'private', status: 'active', now: at }));
    return functionRef('alice', 'shout');
}

type Step = Record<string, unknown> & { id: string };
const ai = (id: string, over: Record<string, unknown> = {}): Step => ({
    id, description: { en_US: id }, required_to_function: 'none',
    action: { kind: 'ai', prompt: `Item ${id}`, result_to_key: `out.${id}` }, success_signal: { kind: 'deterministic', op: 'nonempty', key: `out.${id}` }, ...over,
});
const four = () => ['s0', 's1', 's2', 's3'].map(id => ai(id));
const wf = (steps: Step[], over: Record<string, unknown> = {}) =>
    ({ id: 'wf', name: { en_US: 'wf' }, description: { en_US: 'wf' }, version: 1, vars: [], trigger: { kind: 'manual' }, steps, ...over });
/** A step over a list of five, met by two green branches; `listed` declares the list. The first branch
 *  goes alone, for the price of a call, and the other four are sent together after it. */
const branches = (rest: 'cancel' | 'continue') => ({
    for_each: { from_var: 'list', as: 'v', max: 5, join: { mode: 'count', count: 2, rest } },
    action: { kind: 'ai', prompt: 'Branch {v}', result_to_key: 'out.all.{v}' }, success_signal: { kind: 'deterministic', op: 'nonempty', key: 'out.all.{v}' },
});
const listed = { maxCostUsd: 5, vars: [{ name: 'list', type: 'text', description: { en_US: 'list' }, default: '["one","two","three","four","five"]' }] };

async function startRun(engine: WorkflowEngine, def: unknown, owner = node.owner): Promise<string> {
    const r = await engine.startRun(owner, owner.split('@')[0], 'wf', { mode: 'full-live', vars: {}, caller: { roles: ['owner'], scopes: [], principal: owner }, pinned: { def, version: 1 } } as never);
    expect(r, JSON.stringify(r)).toHaveProperty('runId');
    await pause(150);
    return (r as { runId: string }).runId;
}
const runNow = async (runId: string, owner = node.owner): Promise<WorkflowRun> => (await readRun(node.storage, owner, 'wf', runId))!;
/** Make the step look as if it was dispatched five minutes ago, and let the watchdog pass. */
async function timeOut(engine: WorkflowEngine, runId: string, stepId: string, owner = node.owner): Promise<void> {
    const run = await runNow(runId, owner);
    run.steps[stepId]!.startedAt = new Date(Date.now() - five).toISOString();
    for (const b of run.steps[stepId]!.branches ?? []) b.startedAt = run.steps[stepId]!.startedAt;
    await saveRun(node.storage, owner, run);
    await engine.sweep();
}

describe('a workflow step whose call waits for the budget', () => {
    it('DENIAL: a cancelled run sends none of its waiting calls', async () => {
        await start();
        const engine = new WorkflowEngine(node.config, node.storage);
        const runId = await startRun(engine, wf(four()));
        expect(sentWith('Item')).toBe(0);
        expect(await engine.cancelRun(node.owner, 'wf', runId)).toBe(true);
        await letGo();
        expect(sentWith('Item')).toBe(0);
        expect((await runNow(runId)).status).toBe('cancelled');
    });

    it('DENIAL: nor does a function step', async () => {
        await start();
        const engine = new WorkflowEngine(node.config, node.storage);
        const runId = await startRun(engine, wf([ai('s0', { action: { kind: 'function', function: await plantShout(), input: { text: 'Item' }, result_to_key: 'out.s0' } })]));
        await engine.cancelRun(node.owner, 'wf', runId);
        await letGo();
        expect(sentWith('Item')).toBe(0);
    });

    it('DENIAL: a run another process cancelled sends nothing either', async () => {
        await start();
        const runId = await startRun(new WorkflowEngine(node.config, node.storage), wf(four()));
        // A second engine stands for the other process: the two share only the stored run.
        await new WorkflowEngine(node.config, node.storage).cancelRun(node.owner, 'wf', runId);
        await letGo();
        expect(sentWith('Item')).toBe(0);
    });

    it('DENIAL: a step that timed out for good sends nothing, and a retried one sends its present attempt alone', async () => {
        await start();
        const engine = new WorkflowEngine(node.config, node.storage);
        const late = ai('s0', { timeout_min: 1, retry: { max: 1, backoff_min: 0 } });
        const runId = await startRun(engine, wf([late]));
        await timeOut(engine, runId, 's0');
        expect((await runNow(runId)).steps.s0).toMatchObject({ state: 'dispatched', attempt: 1 });
        await letGo();
        expect(sentWith('Item')).toBe(1);
        expect((await runNow(runId)).steps.s0!.state).toBe('green');
    });

    it('DENIAL: a step out of retries sends nothing', async () => {
        await start();
        const engine = new WorkflowEngine(node.config, node.storage);
        const runId = await startRun(engine, wf([ai('s0', { timeout_min: 1 })]));
        await timeOut(engine, runId, 's0');
        expect((await runNow(runId)).steps.s0!.state).toBe('timed-out');
        await letGo();
        expect(sentWith('Item')).toBe(0);
        expect(await node.storage.getMemory(node.owner, 'out.s0')).toBeNull();
    });

    it('DENIAL: the steps and the branches a met join cancelled are not paid', async () => {
        await start({ idle: true, provider: async () => { await pause(10); return answered(); } });
        const engine = new WorkflowEngine(node.config, node.storage);
        const end = ai('end', { after: ['s0', 's1', 's2', 's3'], join: { mode: 'any', rest: 'cancel' }, action: { kind: 'ai', prompt: 'Final', result_to_key: 'out.end' } });
        const steps = await startRun(engine, wf([...four(), end]));
        await until(async () => (await runNow(steps)).status === 'done');
        await pause(300);
        const after = sentWith('Item');
        expect(after).toBeGreaterThan(0);
        expect(after).toBeLessThan(4);

        const fan = await startRun(engine, wf([ai('all', branches('cancel'))], listed));
        await until(async () => (await runNow(fan)).status === 'done');
        await pause(300);
        expect(sentWith('Branch')).toBeGreaterThan(0);
        expect(sentWith('Branch')).toBeLessThan(5);
    });

    it('KEPT: with `rest: continue` every branch runs, also after the step is green and the run is done', async () => {
        await start({ idle: true, provider: async () => { await pause(10); return answered(); } });
        const engine = new WorkflowEngine(node.config, node.storage);
        const runId = await startRun(engine, wf([ai('all', branches('continue'))], listed));
        expect(await until(() => sentWith('Branch') === 5)).toBe(true);
        await pause(300);
        const kept = (await node.storage.listMemory(node.owner)).map(r => r.key).filter(k => k.startsWith('out.all.'));
        expect(kept.sort()).toEqual(['five', 'four', 'one', 'three', 'two'].map(v => `out.all.${v}`));
        expect((await runNow(runId)).status).toBe('done');
    });

    it('DENIAL: a run cancelled while its first answer was made sends no second question', async () => {
        const slow = gate();
        await start({ idle: true, provider: async () => { await slow.wait; return answered(0.0005, 'no object'); } });
        const engine = new WorkflowEngine(node.config, node.storage);
        const runId = await startRun(engine, wf([ai('s0', { action: { kind: 'ai', prompt: 'Item', json: true, result_to_key: 'out.s0' } })]));
        expect(sentWith('Item')).toBe(1);
        await engine.cancelRun(node.owner, 'wf', runId);
        slow.open();
        await pause(300);
        expect(sentWith('Item')).toBe(1);
    });

    it('DENIAL: a function whose body is a workflow sends nothing once the step that called it was cancelled', async () => {
        await start();
        const engine = new WorkflowEngine(node.config, node.storage);
        let over = false;
        // The chain as runAiFunction hands it to the workflow body (ai-functions/run.ts).
        const chain = { ...topChain(), ended: async () => over };
        registerChain(chain);
        const inner = await engine.startRun(node.owner, 'alice', 'wf', { mode: 'full-live', vars: {}, caller: { roles: ['owner'], scopes: [], principal: node.owner },
            pinned: { def: wf([ai('s0')]), version: 1 }, fnChain: chainRef(chain) } as never);
        expect(inner).toHaveProperty('runId');
        await pause(150);
        over = true;
        await letGo();
        releaseChain(chain);
        expect(sentWith('Item')).toBe(0);
    });

    it('KEPT: the steps of a run that goes on all run once there is room, a few at a time', async () => {
        await start();
        const engine = new WorkflowEngine(node.config, node.storage);
        const runId = await startRun(engine, wf(four()));
        up.open();
        expect(await until(async () => (await runNow(runId)).status === 'done')).toBe(true);
        expect(sentWith('Item')).toBe(4);
    });
});

describe('a check of a workflow that asks the model', () => {
    const judged = wf([ai('s0', { success_signal: { kind: 'llm', key: 'out.s0', ask: 'Good?' } })], { llm: { approved: true } });

    /** alice's run at its check, with a long call of hers that took the whole budget since the step answered. */
    async function atTheCheck(verdict = '{"ok":true,"reason":"y"}') {
        const slow = gate();
        await start({ idle: true, provider: async (body) => {
            if (body.includes('bob item')) { await slow.wait; return answered(); }
            return body.includes('Question:') ? answered(0.0005, verdict) : answered();
        } });
        const engine = new WorkflowEngine(node.config, node.storage);
        let taken = false;
        for (const name of ['createMemoryIfAbsent', 'setMemory'] as const) {
            const write = node.storage[name].bind(node.storage) as (r: never) => Promise<never>;
            node.storage[name] = (async (rec: { key: string }) => {
                if (rec.key === 'out.s0' && !taken) {
                    taken = true;
                    up.first = longCall(node);
                    await until(() => sentWith('long direct') === 1);
                }
                return write(rec as never);
            }) as never;
        }
        const runId = await startRun(engine, judged);
        await pause(300);
        return { engine, runId, slow };
    }
    const within = <T>(p: Promise<T>) => Promise.race([p, pause(2000).then(() => 'still waiting' as const)]);

    it('DENIAL: the owner\'s cancel is answered while another call of the account runs', async () => {
        const { engine, runId } = await atTheCheck();
        expect(await within(engine.cancelRun(node.owner, 'wf', runId))).not.toBe('still waiting');
    });

    it('DENIAL: the watchdog still ends the late step of another account', async () => {
        const { engine, slow } = await atTheCheck();
        const bob = await addBob(node);
        const late = wf([ai('s0', { timeout_min: 1, action: { kind: 'ai', prompt: 'bob item', result_to_key: 'out.s0' } })]);
        const runId = await startRun(engine, late, bob);
        expect(await within(timeOut(engine, runId, 's0', bob))).toBeUndefined();
        expect((await runNow(runId, bob)).steps.s0!.state).toBe('timed-out');
        slow.open();
    });

    it('KEPT: the check is made at once and decides the step, not passed unasked', async () => {
        const { runId } = await atTheCheck('{"ok":false,"reason":"no"}');
        expect(sentWith('Question:')).toBe(1);
        expect((await runNow(runId)).steps.s0!.state).toBe('output-red');
    });

    it('DENIAL: a budget that is really spent still refuses it', async () => {
        await start({ idle: true, provider: () => answered(0.03) });
        await completeForOwner(node.storage, node.config, node.owner, { prompt: 'Item', caller: 'owner' } as never);
        const sent = providerNet.sent.length;
        const run = { runId: 'r', workflowId: 'wf', vars: {}, keyPrefix: '', status: 'running', steps: {}, aiCaller: { caller: 'owner' }, defSnapshot: judged };
        const verdict = await buildEvalCtx(node.storage, node.config, node.owner, run as never).llm!({ key: 'k', content: 'x', ask: 'Good?' });
        expect(verdict.reason).toMatch(/Daily AI budget hit/);
        expect(providerNet.sent).toHaveLength(sent);
    });
});

describe('a schedule whose call waits for the budget', () => {
    const BOT = () => `bot#${node.owner}`;
    async function fired(trigger: 'cron' | 'manual', over: Record<string, unknown> | (() => Record<string, unknown>) = {}, limits: Record<string, number> = {}) {
        await start();
        await plantShout();
        await node.storage.createAgent({
            name: 'bot', owner: 'alice', gaii: BOT(), publicKey: 'pk-bot', trustScore: 50, morselBalance: 0,
            capabilities: [], defaultScopes: ['ai:use', 'memory:read', 'memory:write', 'memory:write-as-owner'], createdAt: now(), lastSeen: now(), registeredBy: 'alice',
        } as never);
        await node.storage.createScheduledJob({
            id: 'sched:one', name: 'daily', displayName: 'daily', type: 'ai', cron: '0 0 1 1 *', enabled: true, ownerScope: node.owner, createdBy: node.owner,
            createdAt: now(), updatedAt: now(), input: { prompt: 'Item', outputKey: 'notes.daily' }, ...(typeof over === 'function' ? over() : over),
        } as never);
        const s = new Scheduler(node.config, node.storage);
        s.setRunOptions({ runLimits: limits } as never);
        s.registerKindExecutor('ai', (j, run) => runAiJob(node.storage, node.config, j, run));
        s.registerKindExecutor('function', (j, run) => runFunctionScheduleJob(node.storage, node.config, j, run));
        const job = (await node.storage.getScheduledJob('sched:one'))!;
        const out = (s as unknown as { executeJob: (j: unknown, t: string) => Promise<{ code: string; detail?: string }> }).executeJob(job, trigger);
        await pause(150);
        return { out, s };
    }
    const written = () => node.storage.getMemory(node.owner, 'notes.daily');

    it('KEPT: a fire waits, and runs when there is room', async () => {
        const { out } = await fired('cron');
        expect(sentWith('Item')).toBe(0);
        up.open();
        expect(await out).toMatchObject({ code: 'ran' });
        expect((await written())?.value).toBe('Hei');
    });

    it('DENIAL: a schedule that was turned off or deleted meanwhile sends nothing', async () => {
        for (const stop of [() => node.storage.updateScheduledJob('sched:one', { enabled: false }), () => node.storage.deleteScheduledJob('sched:one')]) {
            const { out } = await fired('cron');
            await stop();
            await letGo();
            expect(await out).toMatchObject({ code: 'stopped' });
            expect(sentWith('Item')).toBe(0);
            await node.close();
        }
        await start({ idle: true });
    });

    it('DENIAL: a run that passed its time limit sends nothing', async () => {
        const { out } = await fired('cron', {}, { ai: 200 });
        expect(await out).toMatchObject({ code: 'error', detail: expect.stringMatching(/did not finish/) });
        await letGo();
        expect(sentWith('Item')).toBe(0);
    });

    const byBot = () => ({ createdBy: BOT(), createdByAgent: true });

    it('DENIAL: a schedule whose agent was removed or lost ai:use meanwhile sends nothing', async () => {
        for (const stop of [() => node.storage.deleteAgent(BOT()), () => node.storage.updateAgent(BOT(), { defaultScopes: ['memory:write'] } as never)]) {
            const { out } = await fired('cron', byBot);
            expect(sentWith('Item')).toBe(0);
            await stop();
            await letGo();
            expect(await out).toMatchObject({ code: 'stopped' });
            expect(sentWith('Item')).toBe(0);
            await node.close();
        }
        await start({ idle: true });
    });

    it('KEPT: an agent\'s fire waits and runs too', async () => {
        const { out } = await fired('cron', byBot);
        up.open();
        expect(await out).toMatchObject({ code: 'ran' });
    });

    const shouting = { type: 'function', input: { function: 'aifn:alice/shout', input: { text: 'Item' }, outputKey: 'notes.daily' } };

    it('DENIAL: an AI function on a schedule that was turned off meanwhile sends nothing', async () => {
        const { out } = await fired('cron', shouting);
        await node.storage.updateScheduledJob('sched:one', { enabled: false });
        await letGo();
        expect(await out).toMatchObject({ code: 'stopped' });
        expect(sentWith('Item')).toBe(0);
    });

    it('KEPT: an AI function on a schedule waits and runs', async () => {
        const { out } = await fired('cron', shouting);
        expect(sentWith('Item')).toBe(0);
        providerNet.answer = () => answered(0.0005, '{"upper":"HEI"}');
        up.open();
        expect(await out).toMatchObject({ code: 'ran' });
        expect((await written())?.value).toEqual({ upper: 'HEI' });
    });

    it('KEPT: a run a person asked for does not wait: it is sent on what is really spent', async () => {
        const { out } = await fired('manual');
        expect(await Promise.race([out, pause(1500).then(() => 'still waiting')])).toMatchObject({ code: 'ran' });
        expect(sentWith('Item')).toBe(1);
    });
});

describe('the monthly answer test, which takes the owners in turn', () => {
    it('DENIAL: a long call of alice does not hold bob\'s test back', async () => {
        // The test asks through OpenRouter, so the node's own key pays here.
        node = await goneNode(`aimeat-wait-ends-${n++}`, { aiVisibilityEnabled: true, answerTestEnabled: true, companyPublicEnabled: true });
        up = { node, open: () => {}, first: Promise.resolve('ran') };
        providerNet.answer = () => says('No information.');
        const bob = await addBob(node);
        for (const who of [node.owner, bob]) await node.record('openrouter.settings', { daily_budget_usd: 5 }, who);
        for (const [who, name] of [[node.owner, 'Alice Salon'], [bob, 'Bob Bakery']] as const) {
            const co = await createCompany(node.storage, who, { name } as never);
            const at = now();
            await node.storage.setMemory({
                key: publicFactsKey(co.slug), ownerGaii: who, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
                value: buildFactsValue(co, { time_zone: 'Europe/Helsinki', opening_hours: { mon: [{ from: '09:00', to: '17:00' }] }, contact: { phone: '+358 1 234', address: 'Street 1, Town' } } as never,
                    { offered: false, approval: 'auto', min_notice_minutes: 0, max_days_ahead: 1 } as never, at),
            } as never);
            await node.record(VISIBILITY_SETTINGS_KEY, { answerTest: true }, who);
        }
        // alice's calls in flight hold all of her budget.
        const held = holdBudget({ account: node.owner, spentUsd: 0, capUsd: 5, holdUsd: 5 });
        const run = runMonthlyAnswerTests(node.storage, node.config);
        const out = await Promise.race([run, pause(4000).then(() => 'still waiting')]);
        held.release();
        await run;
        expect(out).toMatchObject({ owners: 2, runs: 2 });
        // Every question of both owners was asked: none was refused for the calls that hold alice's budget.
        for (const who of [node.owner, bob]) {
            const kept = await node.storage.getMemory(who, answerTestKey(new Date().toISOString().slice(0, 7)));
            expect(kept).not.toBeNull();
            expect(JSON.stringify(kept!.value)).not.toMatch(/held by calls still running/);
        }
    });
});

describe('the queue of the calls that wait', () => {
    const there = { gone: async () => false, mustBeThere: async () => {} };
    const work = { ...there, account: there, ended: async () => false };

    it('DENIAL: a woken call that is refused again passes its turn to one that has room', async () => {
        await start({ idle: true });
        const account = 'q@aimeat-x-1';
        let spent = 0;
        let spentA = 0;
        const st = (app: string | null, holdUsd: number) => ({ account, spentUsd: spent, capUsd: 1, holdUsd,
            ...(app ? { app: { id: app, name: app, spentUsd: app === 'a' ? spentA : 0, capUsd: app === 'a' ? 0.5 : 1 } } : {}) });
        const a1 = holdBudget(st('a', 0.3));
        const a2 = holdBudget(st('a', 0.25));
        const direct = holdBudget(st(null, 0.46));
        const ran: string[] = [];
        const call = (app: string) => inBudgetTurn(work, async () => { await pause(1); const h = holdBudget(st(app, 0.01)); ran.push(app); await pause(5); h.release(); });
        const first = call('a');
        await pause(5);
        const second = call('b');
        await pause(20);
        expect(ran).toEqual([]);
        spent = 0.26;
        spentA = 0.26;
        a1.release();
        await pause(100);
        const then = [...ran];
        a2.release();
        direct.release();
        await Promise.all([first, second]);
        expect(then).toEqual(['b']);
        expect(ran).toEqual(['b', 'a']);
    });

    it('KEPT: nobody is asked again while nothing has changed, and all run in the order they came', async () => {
        await start({ idle: true });
        const s = () => ({ account: 'r@aimeat-x-1', spentUsd: 0, capUsd: 1, holdUsd: 1 });
        const held = holdBudget(s());
        let asked = 0;
        const ran: number[] = [];
        const all = Array.from({ length: 20 }, (_, i) => inBudgetTurn(work, async () => { asked++; const h = holdBudget(s()); ran.push(i); await pause(2); h.release(); }));
        await pause(150);
        expect(asked).toBe(20);
        held.release();
        await Promise.all(all);
        expect(ran).toEqual(Array.from({ length: 20 }, (_, i) => i));
        expect(asked).toBe(40);
        expect(providerNet.sent).toHaveLength(0);
    });
});
