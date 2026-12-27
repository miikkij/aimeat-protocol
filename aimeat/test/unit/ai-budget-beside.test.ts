/**
 * @file test/unit/ai-budget-beside.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls that cannot wait for the owner's ordinary calls (src/services/ai/budget-hold.ts
 *   inBesideTurn: a workflow's check, "Run now", the answer test) count what each other hold, and wait for
 *   each other a short time. Proven before the fix: 12 "Run now" runs, or the checks of 12 runs, at the same
 *   moment spent 0.18 USD on a budget of 0.02 USD (security review portion 31, round 6). When the wait runs
 *   out, "Run now" is refused before its first question, and every other call goes ahead, up to a limit.
 *
 *   The wait is inside the call, so nothing around it is done twice: a step's reported cost is counted once,
 *   a rerun ends by its own answer, a paid answer is not lost or paid again (round 7).
 *
 *   In these tests one held estimate stands for another check in flight.
 * @structure the holds · the wait and the go-ahead rule · run now · the checks of many runs · a check that
 *   waits · the second question of a function · the answer test
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-budget-beside.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { gate, jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { answered, busyNode, pause, sentWith, until, type BusyNode } from '../helpers/budget-busy.js';
import { goneNode } from '../helpers/account-gone.js';
import { AiJobService } from '../../src/services/ai-jobs/service.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { BudgetHeldError, holdBudget, type BudgetHold } from '../../src/services/ai/budget-hold.js';
import { checkDefinition, functionRef } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { runFunctionScheduleJob } from '../../src/services/schedule/function-job.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { buildFactsValue, publicFactsKey } from '../../src/services/company-public/facts.js';
import { VISIBILITY_SETTINGS_KEY } from '../../src/models/visibility-schemas.js';
import { runAnswerTest } from '../../src/services/visibility/answer-test.js';
import { buildQuestions, estimateAnswerTest } from '../../src/services/visibility/internal/answer-test-questions.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { triggerScheduleRecord } from '../../src/services/schedule/write.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { settleChildren } from '../../src/services/workflow/internal/engine-child.js';
import { buildEvalCtx } from '../../src/services/workflow/internal/eval-context.js';
import { preflightWorkflow } from '../../src/services/workflow/preflight.js';
import { readRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';

let up: BusyNode;
let node: AiUnitNode;
let n = 0;
/** A budget of 0.02 USD. A call holds about 0.04 USD, so one fits beside another only when neither counts the other. */
async function start(provider?: (body: string) => Response | Promise<Response>, settings: Record<string, unknown> = {}): Promise<void> {
    up = await busyNode(`aimeat-beside-${n++}`, { idle: true, settings, ...(provider ? { provider } : {}) });
    node = up.node;
}
afterEach(async () => { vi.useRealTimers(); await pause(50); await node.close(); });

const CAP = 0.02;
const PRICE = 0.015;
const MANY = 12;
const now = () => new Date().toISOString();
const spent = async (): Promise<number> => Number((await node.usage())?.total_cost_usd ?? 0);
/** Another check of alice's in flight: it holds as much as any call. */
const otherCheck = (): BudgetHold => holdBudget({ account: node.owner, spentUsd: 0, capUsd: CAP, holdUsd: 0.04, beside: true });
/** The same, over in a moment. */
const otherCheckFor = (ms: number): void => { const h = otherCheck(); setTimeout(() => h.release(), ms); };
/** From here on the clock goes on by itself, and the test can move it. */
const ownClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
/** The whole wait of a call that waits for another check. */
async function waitRunsOut(): Promise<void> { await pause(200); await vi.advanceTimersByTimeAsync(15_000); await pause(50); }
const checkCall = (prompt: string, over: Record<string, unknown> = {}): Promise<string> =>
    completeForOwner(node.storage, node.config, node.owner, { prompt, caller: 'owner', besideRunning: true, ...over } as never).then(() => 'ran', (e: { code?: string }) => e.code ?? String(e));

describe('what the calls that cannot wait hold', () => {
    const at = (over: Record<string, unknown> = {}) => ({ account: `alice@aimeat-holds-${n}`, spentUsd: 0, capUsd: 1, holdUsd: 1, ...over }) as never;
    const app = (id: string) => ({ app: { id, name: id, spentUsd: 0, capUsd: 0.5 } });

    it('DENIAL: the next one of the kind is refused for it, in the account and in the app', async () => {
        await start();
        const first = holdBudget(at({ beside: true }));
        expect(() => holdBudget(at({ beside: true }))).toThrow(BudgetHeldError);
        first.release();
        const second = holdBudget(at({ beside: true, holdUsd: 0.5, ...app('a') }));
        expect(() => holdBudget(at({ beside: true, holdUsd: 0.1, ...app('a') }))).toThrow(/Daily AI quota for "a" hit/);
        const other = holdBudget(at({ beside: true, holdUsd: 0.1, ...app('b') }));
        for (const h of [second, other]) h.release();
        holdBudget(at({ beside: true })).release();
    });

    it('DENIAL: an ordinary call counts it too', async () => {
        await start();
        const first = holdBudget(at({ beside: true }));
        expect(() => holdBudget(at())).toThrow(BudgetHeldError);
        first.release();
        holdBudget(at()).release();
    });

    it('KEPT: it is not refused for the ordinary calls in flight, nor for another account\'s', async () => {
        await start();
        const long = holdBudget(at());
        const beside = holdBudget(at({ beside: true }));
        const bobs = holdBudget(at({ beside: true, account: 'bob@aimeat-x-1' }));
        // Raised while it runs, it holds more; given back, nothing is left.
        beside.raise(2);
        for (const h of [long, beside, bobs]) h.release();
        expect(() => holdBudget(at({ beside: true })).release()).not.toThrow();
        expect(() => holdBudget(at()).release()).not.toThrow();
    });

    it('DENIAL: a call that goes ahead leaves three calls out, whatever each of them costs, and never the money spent', async () => {
        await start();
        const ahead = (over: Record<string, unknown> = {}) => holdBudget(at({ beside: true, ahead: true, holdUsd: 0.4, ...over }));
        const held = [holdBudget(at({ beside: true, holdUsd: 5 })), ahead(), ahead(), ahead()];
        // Four in flight now: 5, 0.4, 0.4 and 0.4. The next one counts 0.4, and the one after it 0.8.
        held.push(ahead(), ahead());
        expect(() => ahead()).toThrow(BudgetHeldError);
        expect(() => ahead({ spentUsd: 1 })).toThrow(/Daily AI budget hit/);
        for (const h of held) h.release();
        expect(() => ahead({ spentUsd: 1 })).toThrow(/Daily AI budget hit/);
        ahead().release();
    });
});

describe('the wait for the others, inside the call', () => {
    it('KEPT: quick calls run one after another, in the order they came', async () => {
        await start(async () => { await pause(40); return answered(0.0001); });
        const other = otherCheck();
        const all = [];
        for (let i = 0; i < 5; i++) { all.push(checkCall(`Number ${i}`)); await pause(20); }
        other.release();
        expect(await Promise.all(all)).toEqual(Array(5).fill('ran'));
        expect(providerNet.sent.map(c => /Number \d/.exec(JSON.stringify(c.body))?.[0])).toEqual([0, 1, 2, 3, 4].map(i => `Number ${i}`));
    });

    it('DENIAL: slow calls that go ahead stop at four in flight, and no more start when one ends', async () => {
        const slow = gate();
        await start(async () => { await slow.wait; return answered(0.005); });
        ownClock();
        const all = Promise.all(Array.from({ length: MANY }, (_, i) => checkCall(`Number ${i}`)));
        await waitRunsOut();
        // One had room, three went ahead of it, and the rest is refused.
        expect(providerNet.sent).toHaveLength(4);
        expect(await checkCall('Late', { besideRunning: { refuse: true }, signal: AbortSignal.abort() })).toBe('QUOTA_EXHAUSTED');
        slow.open();
        const out = await all;
        expect(out.filter(o => o === 'ran')).toHaveLength(4);
        expect(out.filter(o => o === 'QUOTA_EXHAUSTED')).toHaveLength(MANY - 4);
        expect(await spent()).toBeCloseTo(0.02, 6);
    });

    it('KEPT: a call far from the limit does not wait, whatever else runs', async () => {
        const slow = gate();
        await start(async (b) => { if (b.includes('Slow')) await slow.wait; return answered(); }, { daily_budget_usd: 50 });
        const first = [checkCall('Slow 1'), checkCall('Slow 2')];
        expect(await checkCall('Quick')).toBe('ran');
        slow.open();
        await Promise.all(first);
    });

    it('DENIAL: a call whose work ended, or whose account was erased meanwhile, is not sent', async () => {
        await start();
        ownClock();
        const other = otherCheck();
        let ended = false;
        const work = checkCall('Ended work', { besideRunning: { ended: async () => ended } });
        const account = checkCall('Erased account');
        await pause(100);
        ended = true;
        await vi.advanceTimersByTimeAsync(3000);
        expect(await work).toBe('WORK_ENDED');
        await node.storage.deleteOwner('alice');
        await vi.advanceTimersByTimeAsync(3000);
        expect(await account).toBe('ACCOUNT_GONE');
        other.release();
        expect(providerNet.sent).toHaveLength(0);
    });
});

const OUTPUT = { type: 'object', properties: { upper: { type: 'string' } }, required: ['upper'] };
/** alice's private function `shout`. */
async function plantShout(): Promise<string> {
    const r = checkDefinition({
        title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.',
        input: { type: 'object', properties: { text: { type: 'string' } } }, output: OUTPUT,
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

const BOT = () => `bot#${node.owner}`;
const BOT_SCOPES = ['ai:use', 'memory:read', 'memory:write', 'memory:write-as-owner', 'schedule:write'];
const maxRuns = (limit: number) => ({ constraints: [{ type: 'max_runs', enabled: true, params: { limit } }] });
/** `count` schedules of alice, and "Run now" on every one of them at once. */
async function pressed(count: number, over: Record<string, unknown> = {}, by: 'alice' | 'bot' = 'alice') {
    if (by === 'bot') {
        await node.storage.createAgent({
            name: 'bot', owner: 'alice', gaii: BOT(), publicKey: 'pk-bot', trustScore: 50, morselBalance: 0,
            capabilities: [], defaultScopes: BOT_SCOPES, createdAt: now(), lastSeen: now(), registeredBy: 'alice',
        } as never);
    }
    for (let i = 0; i < count; i++) {
        await node.storage.createScheduledJob({
            id: `sched:${i}`, name: `d${i}`, displayName: `d${i}`, type: 'ai', cron: '0 0 1 1 *', enabled: true, ownerScope: node.owner,
            createdBy: by === 'bot' ? BOT() : node.owner, ...(by === 'bot' ? { createdByAgent: true } : {}),
            createdAt: now(), updatedAt: now(), input: { prompt: `Item ${i}`, outputKey: `notes.${i}` }, ...over,
        } as never);
    }
    const scheduler = new Scheduler(node.config, node.storage);
    scheduler.registerKindExecutor('ai', (j, run) => runAiJob(node.storage, node.config, j, run));
    scheduler.registerKindExecutor('function', (j, run) => runFunctionScheduleJob(node.storage, node.config, j, run));
    const caller = by === 'bot' ? { owner: 'alice', identity: BOT(), isOwnerSession: false, scopes: BOT_SCOPES } : { owner: 'alice', identity: node.owner, isOwnerSession: true, scopes: [] };
    const out = await Promise.all(Array.from({ length: count }, (_, i) =>
        triggerScheduleRecord({ storage: node.storage, config: node.config, scheduler } as never, caller as never, `sched:${i}`)));
    return out.map(o => (o.ok ? o.outcome : { code: o.code, detail: o.message }) as { code: string; detail?: string });
}
const shoutRun = (function_: string, over: Record<string, unknown> = {}) => ({ type: 'function', input: { function: function_, input: { text: 'x' }, outputKey: 'notes.f' }, ...over });

describe('"Run now" of many schedules at the same moment', () => {
    const quickly = async () => { await pause(50); return answered(PRICE); };
    const stored = async () => Promise.all(Array.from({ length: MANY }, (_, i) => node.storage.getScheduledJob(`sched:${i}`)));

    for (const by of ['alice', 'bot'] as const) {
        it(`DENIAL: ${by === 'bot' ? 'an agent\'s' : 'alice\'s'} quick runs go one after another and stop at the budget`, async () => {
            await start(quickly);
            const out = await pressed(MANY, {}, by);
            // The second starts below the limit and passes it; from there the budget is spent, and says so.
            expect(await spent()).toBeLessThan(CAP + PRICE);
            expect(out.filter(o => o.code === 'ran')).toHaveLength(2);
            expect(out.filter(o => o.code !== 'ran')).toEqual(Array(MANY - 2).fill(expect.objectContaining({ code: 'error', detail: expect.stringMatching(/Daily AI budget hit/) })));
        });
    }

    it('DENIAL: beside a slow run the others say after a short wait that they did not run: no failed run, and the schedule stays on', async () => {
        const slow = gate();
        await start(async () => { await slow.wait; return answered(PRICE); });
        ownClock();
        const all = pressed(MANY, maxRuns(3));
        await waitRunsOut();
        expect(providerNet.sent).toHaveLength(1);
        slow.open();
        const out = await all;
        expect(out.filter(o => o.code === 'ran')).toHaveLength(1);
        const others = out.filter(o => o.code !== 'ran');
        expect(others.map(o => o.code)).toEqual(Array(MANY - 1).fill('limited'));
        for (const o of others) expect(o.detail).toMatch(/other AI calls that run now hold the rest of today's AI budget.*nothing was sent.*Run it again/i);
        for (const s of await stored()) expect(s).toMatchObject({ enabled: true });
        expect((await stored()).filter(s => s?.lastRunError)).toEqual([]);
    });

    it('DENIAL: a one-time schedule, of a prompt or of an AI function, that did not run stays on', async () => {
        await start();
        ownClock();
        const other = otherCheck();
        for (const over of [{}, shoutRun(await plantShout())]) {
            const run = pressed(1, { ...over, ...maxRuns(1) });
            await waitRunsOut();
            expect(await run).toMatchObject([{ code: 'limited' }]);
            const s = await node.storage.getScheduledJob('sched:0');
            expect(s).toMatchObject({ enabled: true });
            expect(s?.lastRunError).toBeUndefined();
            await node.storage.deleteScheduledJob('sched:0');
        }
        other.release();
        expect(providerNet.sent).toHaveLength(0);
    });

    it('DENIAL: AI functions on schedules follow the same rule', async () => {
        await start(async () => { await pause(50); return answered(PRICE, '{"upper":"HEI"}'); });
        const out = await pressed(MANY, shoutRun(await plantShout()));
        expect(await spent()).toBeLessThan(CAP + PRICE);
        expect(out.filter(o => o.code === 'ran')).toHaveLength(2);
    });

    it('KEPT: with room in the budget they all run', async () => {
        await start(quickly, { daily_budget_usd: 50 });
        expect((await pressed(MANY)).map(o => o.code)).toEqual(Array(MANY).fill('ran'));
        expect((await node.storage.getMemory(node.owner, 'notes.11'))?.value).toBe('Hei');
    });

    it('KEPT: cheap runs near the limit all run, one after another', async () => {
        await start(async () => { await pause(20); return answered(0.0001); });
        expect((await pressed(MANY)).map(o => o.code)).toEqual(Array(MANY).fill('ran'));
    });

    it('KEPT: a budget that is really spent ends the run as an error that says so', async () => {
        await start(() => answered(0.03));
        await completeForOwner(node.storage, node.config, node.owner, { prompt: 'First', caller: 'owner' } as never);
        expect(await pressed(1)).toMatchObject([{ code: 'error', detail: expect.stringMatching(/Daily AI budget hit/) }]);
    });
});

type Step = Record<string, unknown> & { id: string };
const has = (key: string) => ({ kind: 'deterministic', op: 'nonempty', key });
const step = (id: string, over: Record<string, unknown> = {}): Step => ({
    id, description: { en_US: id }, required_to_function: 'none',
    action: { kind: 'ai', prompt: `Item ${id}`, result_to_key: `out.${id}` }, success_signal: has(`out.${id}`), ...over,
});
const wf = (steps: Step[], over: Record<string, unknown> = {}) => ({
    id: 'wf', name: { en_US: 'wf' }, description: { en_US: 'wf' }, version: 1, trigger: { kind: 'manual' }, steps, llm: { approved: true }, maxCostUsd: 5,
    vars: [{ name: 'list', type: 'text', description: { en_US: 'list' }, default: '["one"]' }], ...over,
});
const listOf = (...v: string[]) => ({ vars: [{ name: 'list', type: 'text', description: { en_US: 'list' }, default: JSON.stringify(v) }] });
const asks = (key: string, ask = 'Good?') => ({ kind: 'llm', key, ask });
const fan = (signal: unknown, over: Record<string, unknown> = {}): Step => step('s0', {
    for_each: { from_var: 'list', as: 'v', max: 3 }, action: { kind: 'ai', prompt: 'Branch {v}', result_to_key: 'out.s0.{v}' }, success_signal: signal, ...over,
});
const runCaller = () => ({ roles: ['owner'], scopes: [], principal: node.owner }) as never;
const startRun = async (engine: WorkflowEngine, def: unknown, mode = 'full-live'): Promise<string> => {
    const r = await engine.startRun(node.owner, 'alice', 'wf', { mode, vars: {}, caller: runCaller(), pinned: { def, version: 1 } } as never);
    expect(r, JSON.stringify(r)).toHaveProperty('runId');
    return (r as { runId: string }).runId;
};
const newEngine = () => new WorkflowEngine(node.config, node.storage);
const runNow = async (id: string): Promise<WorkflowRun> => (await readRun(node.storage, node.owner, 'wf', id))!;
const ended = (id: string, status: string) => until(async () => (await runNow(id)).status === status);

describe('the checks of many runs at the same moment', () => {
    const run = (i: number) => ({ runId: `r${i}`, workflowId: `wf${i}`, vars: {}, keyPrefix: '', status: 'running', steps: {}, aiCaller: { caller: 'owner' }, defSnapshot: { id: `wf${i}`, steps: [], llm: { approved: true } } });
    const checkAll = () => Promise.all(Array.from({ length: MANY }, (_, i) => buildEvalCtx(node.storage, node.config, node.owner, run(i) as never).llm!({ key: 'k', content: 'x', ask: 'Good?' })));

    it('DENIAL: quick checks go one after another and stop at the budget', async () => {
        await start(async () => { await pause(50); return answered(PRICE, '{"ok":false,"reason":"no"}'); });
        const said = await checkAll();
        expect(await spent()).toBeLessThan(CAP + PRICE);
        expect(sentWith('Question:')).toBe(2);
        expect(said.filter(v => !v.ok)).toHaveLength(2);
        // As with any spent budget: the check says it was not made, and the run goes on.
        expect(said.filter(v => v.ok).map(v => v.reason)).toEqual(Array(MANY - 2).fill(expect.stringMatching(/llm unavailable .*Daily AI budget hit/)));
    });

    it('KEPT: cheap checks near the limit are all made', async () => {
        await start(async () => { await pause(20); return answered(0.0001, '{"ok":false,"reason":"no"}'); });
        expect((await checkAll()).filter(v => !v.ok)).toHaveLength(MANY);
    });
});

/** Each answer of the checks costs 0.0005 USD and says `verdict`; an ai step answers at once. */
const judging = (verdict: string) => start(body => (body.includes('Question:') ? answered(0.0005, verdict) : answered()));
const GOOD = '{"ok":true,"reason":"y"}';
const BAD = '{"ok":false,"reason":"no"}';
/** Run `then` when the first record of `key` is written. */
function atWrite(key: string, then: () => void): { writes: number } {
    const seen = { writes: 0 };
    for (const name of ['createMemoryIfAbsent', 'setMemory'] as const) {
        const write = node.storage[name].bind(node.storage) as (r: never) => Promise<never>;
        node.storage[name] = (async (rec: { key: string }) => { if (rec.key === key && ++seen.writes === 1) then(); return write(rec as never); }) as never;
    }
    return seen;
}

describe('a check that waits for another check of the account', () => {
    it('DENIAL: a step is not started past an input check that still waits, and starts by its answer', async () => {
        await judging(GOOD);
        await node.record('in.text', 'text');
        const other = otherCheck();
        const engine = newEngine();
        const going = startRun(engine, wf([step('s0', { required_to_function: asks('in.text') })]));
        await pause(300);
        expect([sentWith('Item s0'), sentWith('Question:')]).toEqual([0, 0]);
        other.release();
        const id = await going;
        expect(await ended(id, 'done')).toBe(true);
        expect([sentWith('Item s0'), sentWith('Question:')]).toEqual([1, 1]);
    });

    it.each([['step', () => step('s0', { success_signal: asks('out.s0') }), 'out.s0'], ['branch', () => fan(asks('out.s0.{v}')), 'out.s0.one']] as const)(
        'DENIAL: the answer of a %s is not passed: a "no" that came after the wait fails it, and it is written and paid once', async (_what, def, key) => {
            await judging(BAD);
            const seen = atWrite(key, () => otherCheckFor(300));
            const id = await startRun(newEngine(), wf([def()]));
            expect(await until(async () => (await runNow(id)).steps.s0!.state === 'output-red')).toBe(true);
            expect([seen.writes, sentWith('Question:')]).toEqual([1, 1]);
            expect(await spent()).toBeCloseTo(0.001, 6);
        });

    it('KEPT: when the wait runs out the check is made all the same, and decides', async () => {
        await judging(BAD);
        ownClock();
        let other: BudgetHold | null = null;
        atWrite('out.s0', () => { other = otherCheck(); });
        const id = await startRun(newEngine(), wf([step('s0', { success_signal: asks('out.s0') })]));
        await waitRunsOut();
        expect(await until(async () => (await runNow(id)).steps.s0!.state === 'output-red')).toBe(true);
        expect(sentWith('Question:')).toBe(1);
        other!.release();
    });

    it('KEPT: a cancel during the wait is done when the check has answered', async () => {
        await judging(GOOD);
        const slow = gate();
        const answer = providerNet.answer;
        providerNet.answer = async (c) => { if (JSON.stringify(c.body).includes('Item s1')) await slow.wait; return answer(c); };
        const engine = newEngine();
        let cancelled: Promise<boolean> | null = null;
        let id = '';
        atWrite('out.s0', () => { otherCheckFor(400); setTimeout(() => { cancelled = engine.cancelRun(node.owner, 'wf', id); }, 100); });
        id = await startRun(engine, wf([step('s0', { success_signal: asks('out.s0') }), step('s1', { depends_on: ['s0'] })]));
        expect(await ended(id, 'cancelled')).toBe(true);
        expect(await cancelled!).toBe(true);
        slow.open();
        await pause(100);
        expect((await runNow(id)).status).toBe('cancelled');
    });

    it.each(['step', 'branch'])('DENIAL: what an agent said its work cost is counted once: %s', async (what) => {
        await start(() => answered(0.0005, GOOD));
        await node.record('out.one', 'text');
        const at = now();
        const branch = what === 'branch';
        const sig = asks(branch ? 'out.{v}' : 'out.one');
        const work = { state: 'dispatched', startedAt: at, taskIds: ['t1'] };
        await saveRun(node.storage, node.owner, {
            runId: 'r1', workflowId: 'wf', defVersion: 1, vars: { list: '["one"]' }, mode: 'full-live', keyPrefix: '', status: 'waiting-step', startedAt: at, aiCaller: { caller: 'owner' },
            defSnapshot: { id: 'wf', version: 1, trigger: { kind: 'manual' }, vars: [], llm: { approved: true }, steps: [{ id: 's', agent: 'bot', required_to_function: 'none', success_signal: sig, ...(branch ? { for_each: { from_var: 'list', as: 'v', max: 3 } } : {}) }] },
            resolved: [{ stepId: 's', success_signal: sig, required_to_function: 'none' }], principal: { kind: 'owner', id: node.owner },
            steps: { s: { attempt: 0, reads: [], writes: [], ...work, ...(branch ? { branches: [{ index: 0, value: 'one', ...work }] } : {}) } },
        } as unknown as WorkflowRun);
        const task = {
            id: 't1', agentGaii: BOT(), ownerGaii: node.owner, title: 't', prompt: 'p', status: 'done', createdAt: at, updatedAt: at, completedAt: at,
            scope: [{ name: 'workflow-run', value: 'wf/r1', description: 's' }], telemetry: { model: 'm', costUsd: 0.25 },
        };
        node.storage.getAgentTask = (async () => task) as never;
        // Long enough for a second pass, if one asked again.
        otherCheckFor(6000);
        await newEngine().onTaskTerminal(task as never, 'done');
        await pause(5500);
        expect(await runNow('r1')).toMatchObject({ status: 'done', reportedCostUsd: 0.25 });
    }, 30_000);

    it.each(['answered', 'failed'])('DENIAL: a rerun ends by its own answer, not by the one of the run before, which %s', async (before) => {
        const again = gate();
        const two = gate();
        const failure = () => jsonAnswer({ error: { message: 'bad request' } }, 400);
        const otherFor = (ms: number) => { const h = holdBudget({ account: node.owner, spentUsd: 0, capUsd: 1000, holdUsd: 100, beside: true }); setTimeout(() => h.release(), ms); };
        let ones = 0;
        let twos = 0;
        await start(async b => {
            if (b.includes('Question:')) return answered(0.0005, GOOD);
            if (b.includes('Branch zero')) return answered(0.0005, 'zero');
            if (b.includes('Branch two')) { if (++twos > 1) return answered(0.0005, 'two'); await two.wait; return failure(); }
            if (++ones > 1) { await again.wait; return answered(0.0005, 'NEW'); }
            if (before === 'failed') { otherFor(500); return failure(); }
            await until(() => twos === 1);
            return answered(0.0005, 'OLD');
        }, { daily_budget_usd: 50 });
        // The other check runs when the first answer comes in, and ends after the other branch has failed.
        if (before === 'answered') atWrite('out.s0.one', () => { otherFor(500); setTimeout(two.open, 100); });
        const engine = newEngine();
        const id = await startRun(engine, wf([fan({ all: [has('out.s0.{v}'), asks('out.s0.{v}')] })], before === 'failed' ? {} : listOf('zero', 'one', 'two')));
        expect(await ended(id, 'partial')).toBe(true);
        await pause(500);
        expect(await engine.rerunStep(node.owner, 'wf', id, 's0', runCaller(), node.owner)).toMatchObject({ ok: true });
        expect(await until(() => ones === 2)).toBe(true);
        // Longer than five seconds: a repeat of the answer of the run before came after that time.
        await pause(6000);
        expect((await runNow(id)).steps.s0!.branches!.at(before === 'failed' ? 0 : 1)!.state).toBe('dispatched');
        again.open();
        expect(await ended(id, 'done')).toBe(true);
        expect((await node.storage.getMemory(node.owner, 'out.s0.one'))?.value).toBe('NEW');
    }, 25_000);

    it.each(['step', 'branch'])('DENIAL: a %s whose answer is there does not time out for its check', async (what) => {
        await start(() => answered(0.0005, GOOD));
        await node.record('out.s0.one', 'text');
        const old = new Date(Date.now() - 61 * 60_000).toISOString();
        const branch = what === 'branch';
        const sig = asks(branch ? 'out.s0.{v}' : 'out.s0.one');
        const s = branch ? fan(sig, { timeout_min: 60 }) : step('s0', { timeout_min: 60, success_signal: sig });
        await saveRun(node.storage, node.owner, {
            runId: 'r1', workflowId: 'wf', defVersion: 1, defSnapshot: wf([s]), resolved: [{ stepId: 's0', success_signal: sig, required_to_function: 'none' }], vars: { list: '["one"]' }, mode: 'full-live',
            keyPrefix: '', status: 'waiting-step', startedAt: old, aiCaller: { caller: 'owner' }, principal: { kind: 'owner', id: node.owner },
            steps: { s0: { attempt: 0, reads: [], writes: [], state: 'dispatched', startedAt: old, ...(branch ? { branches: [{ index: 0, value: 'one', state: 'dispatched', startedAt: old }] } : {}) } },
        } as unknown as WorkflowRun);
        otherCheckFor(300);
        await (newEngine() as unknown as { sweepRun(o: string, r: WorkflowRun): Promise<void> }).sweepRun(node.owner, await runNow('r1'));
        expect((await runNow('r1')).status).toBe('done');
        expect(sentWith('Question:')).toBe(1);
    });

    it('DENIAL: a sub-workflow step ends by its check in the same pass', async () => {
        await judging(GOOD);
        await node.record('out.kid', 'text');
        const kid = { id: 's0', description: 's0', required_to_function: 'none', action: { kind: 'workflow', workflow: 'kid' }, success_signal: asks('out.kid') };
        const run = {
            runId: 'p1', workflowId: 'wf', defSnapshot: wf([kid as never]), resolved: [], vars: {}, mode: 'full-live', keyPrefix: '', status: 'waiting-step', startedAt: now(), aiCaller: { caller: 'owner' },
            steps: { s0: { state: 'dispatched', attempt: 0, reads: [], writes: [], child: { runId: 'k1', holderGhii: node.owner, workflowId: 'kid', workflow: 'kid', version: 1, call: 0, startedAt: now() } } },
        } as unknown as WorkflowRun;
        await saveRun(node.storage, node.owner, { runId: 'k1', workflowId: 'kid', defSnapshot: { id: 'kid', steps: [], vars: [] }, resolved: [], vars: {}, mode: 'full-live', startedAt: now(), steps: {}, status: 'done' } as unknown as WorkflowRun);
        otherCheckFor(300);
        await settleChildren({
            storage: node.storage, config: node.config, ownerGhii: node.owner, run, resolved: new Map([['s0', { stepId: 's0', success_signal: asks('out.kid') }]]) as never,
            ctx: buildEvalCtx(node.storage, node.config, node.owner, run),
        } as never);
        expect(run.steps.s0!.state).toBe('green');
        expect(sentWith('Question:')).toBe(1);
    });

    it('DENIAL: the questions of one check wait for each other, under the lock of one run, and each is paid once', async () => {
        await judging(GOOD);
        await node.record('in.text', 'text');
        otherCheckFor(200);
        const three = { kind: 'composite', all: ['First?', 'Second?', 'Third?'].map(q => asks('in.text', q)) };
        const id = await startRun(newEngine(), wf([step('s0', { required_to_function: three })]));
        expect(await ended(id, 'done')).toBe(true);
        expect(['First?', 'Second?', 'Third?'].map(sentWith)).toEqual([1, 1, 1]);
    });

    it('DENIAL: a check without running, and the preflight, answer by the model beside another check', async () => {
        await judging(BAD);
        await node.record('in.text', 'text');
        const def = wf([step('s0', { required_to_function: asks('in.text') })]);
        otherCheckFor(300);
        expect((await runNow(await startRun(newEngine(), def, 'signals-only'))).steps.s0).toMatchObject({ state: 'input-red' });
        providerNet.answer = () => answered(0.0005, GOOD);
        await node.record('workflows.def.wf', def);
        const say = async () => {
            const p = await preflightWorkflow({ storage: node.storage, config: node.config, engine: newEngine() }, node.owner, 'alice', 'wf', undefined, runCaller());
            return p.ok ? (p.preflight as unknown as { steps: Array<{ now: string }> }).steps.map(s => s.now) : p.errors;
        };
        const free = await say();
        otherCheckFor(300);
        expect(await say()).toEqual(free);
    }, 20_000);
});

describe('the second question of an AI function whose first answer had the wrong shape', () => {
    let asked = 0;
    /** The first answer has no object, and then another check starts. */
    async function secondHeld(): Promise<{ id: string; other: () => BudgetHold }> {
        let other: BudgetHold | null = null;
        asked = 0;
        await start(() => {
            // Measured against a limit of its own, because the first question still holds its price here.
            if (++asked === 1) { other = holdBudget({ account: node.owner, spentUsd: 0, capUsd: 1000, holdUsd: 0.04, beside: true }); return answered(0.0005, 'no object'); }
            return answered(0.0005, '{"upper":"HEI"}');
        });
        return { id: await plantShout(), other: () => other! };
    }
    const jobOf = async (id: string) => {
        const jobs = new AiJobService({ ...node.config, aiJobSlots: 2 }, node.storage);
        const job = (await jobs.startJob({ result_key: 'out.1', function: { id, input: { text: 'hei' } } } as never, { ownerGhii: node.owner, createdBy: node.owner })).job_id;
        return { jobs, job, state: async () => ((await jobs.getJob(node.owner, job)) as { state?: string } | null)?.state };
    };

    it('DENIAL: a job waits for the check in flight, and its first answer is not paid twice', async () => {
        const { id, other } = await secondHeld();
        const { state } = await jobOf(id);
        expect(await until(() => asked === 1)).toBe(true);
        await pause(300);
        expect(asked).toBe(1);
        other().release();
        expect(await until(async () => await state() === 'done')).toBe(true);
        expect(asked).toBe(2);
        expect((await node.storage.getMemory(node.owner, 'out.1'))?.value).toMatchObject({ upper: 'HEI' });
    });

    it('KEPT: a job goes ahead when the wait runs out', async () => {
        const { id, other } = await secondHeld();
        ownClock();
        const { state } = await jobOf(id);
        await waitRunsOut();
        expect(await until(async () => await state() === 'done')).toBe(true);
        expect(asked).toBe(2);
        other().release();
    });

    it('DENIAL: a job that was cancelled during the wait sends nothing more', async () => {
        const { id, other } = await secondHeld();
        const { jobs, job, state } = await jobOf(id);
        expect(await until(() => asked === 1)).toBe(true);
        await pause(100);
        await jobs.cancelJob(node.owner, job);
        other().release();
        await pause(300);
        expect(asked).toBe(1);
        expect(await state()).toBe('cancelled');
    });

    it('DENIAL: "Run now" goes ahead too: it is no failed run, and the paid answer is not lost', async () => {
        const { id, other } = await secondHeld();
        ownClock();
        const run = pressed(1, shoutRun(id, maxRuns(3)));
        await waitRunsOut();
        expect(await run).toMatchObject([{ code: 'ran' }]);
        const s = await node.storage.getScheduledJob('sched:0');
        expect(s).toMatchObject({ enabled: true });
        expect(s?.lastRunError ?? null).toBeNull();
        expect((await node.storage.getMemory(node.owner, 'notes.f'))?.value).toMatchObject({ upper: 'HEI' });
        other().release();
    });

    it('DENIAL: many at once near the limit do not fail each other', async () => {
        const seen = new Map<string, number>();
        await start(async b => {
            const who = /who-\d+/.exec(b)![0];
            const k = (seen.get(who) ?? 0) + 1;
            seen.set(who, k);
            await pause(30);
            return answered(0.0005, k === 1 ? 'no object' : '{"upper":"HEI"}');
        });
        const id = await plantShout();
        const out = await Promise.all(Array.from({ length: 6 }, async (_, i) => {
            const job = {
                id: `sched:${i}`, name: `d${i}`, displayName: 'd', type: 'function', cron: '0 0 1 1 *', enabled: true, ownerScope: node.owner, createdBy: node.owner, createdAt: now(), updatedAt: now(),
                input: { function: id, input: { text: `who-${i}` }, outputKey: `notes.${i}` },
            };
            // "Run now" runs a stored schedule, and asks after a wait whether it still is one.
            await node.storage.createScheduledJob(job as never);
            await pause(i * 9);
            return runFunctionScheduleJob(node.storage, node.config, job as never, { trigger: 'manual', signal: new AbortController().signal } as never).then(r => r.skipCode ?? 'ran', (e: Error) => e.message);
        }));
        expect(out).toEqual(Array(6).fill('ran'));
        expect([...seen.values()]).toEqual(Array(6).fill(2));
    });
});

describe('the answer test, which asks its services side by side', () => {
    async function withFacts(price: number, budget: (estimate: number) => number) {
        node = await goneNode(`aimeat-beside-${n++}`, { aiVisibilityEnabled: true, answerTestEnabled: true, companyPublicEnabled: true });
        const co = await createCompany(node.storage, node.owner, { name: 'Alice Salon' } as never);
        const at = now();
        const facts = buildFactsValue(co, { time_zone: 'Europe/Helsinki', opening_hours: { mon: [{ from: '09:00', to: '17:00' }] }, contact: { phone: '+358 1 234', address: 'Street 1, Town' } } as never,
            { offered: false, approval: 'auto', min_notice_minutes: 0, max_days_ahead: 1 } as never, at);
        await node.storage.setMemory({ key: publicFactsKey(co.slug), ownerGaii: node.owner, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, value: facts } as never);
        await node.record(VISIBILITY_SETTINGS_KEY, { answerTest: true });
        const questions = buildQuestions(facts as never).length;
        const cap = budget(estimateAnswerTest(questions).usd);
        await node.record('openrouter.settings', { daily_budget_usd: cap });
        providerNet.answer = async () => { await pause(100); return answered(price, 'No information.'); };
        return { questions, cap };
    }

    it('DENIAL: together they pass the budget by the price of one question, not one each', async () => {
        await withFacts(0, e => e + 0.0001);
        // The first question of each service costs 0.005 USD, and meanwhile the budget comes down to 0.001 above
        // those three. Every later question costs 0.009 USD, less than the least that one of them holds.
        const left = 0.016;
        let asked = 0;
        providerNet.answer = async () => {
            const k = ++asked;
            if (k === 3) await node.record('openrouter.settings', { daily_budget_usd: left });
            await pause(100);
            return answered(k <= 3 ? 0.005 : 0.009, 'No information.');
        };
        await runAnswerTest(node.storage, node.config, node.owner, 'owner');
        expect(await spent()).toBeGreaterThan(left);
        expect(await spent()).toBeLessThan(left + 0.009);
        expect(asked).toBe(4);
    });

    it('KEPT: every service answers every question when only their own calls hold the budget', async () => {
        const { questions } = await withFacts(0.0001, e => e + 0.0001);
        const kept = await runAnswerTest(node.storage, node.config, node.owner, 'owner');
        expect(providerNet.sent).toHaveLength(questions * 3);
        expect(JSON.stringify(kept)).not.toMatch(/held by calls still running/);
    });
});
