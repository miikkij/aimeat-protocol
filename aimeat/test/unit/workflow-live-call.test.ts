/**
 * @file test/unit/workflow-live-call.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A model call of a workflow step is dropped only when the stored run says that its work has
 *   ended (src/services/workflow/internal/step-work.ts). The engine saves a run once at the end of a pass, so a
 *   call it dispatched early in a slow pass asks a run that does not show it yet. Proven before the fix:
 *   a branch of a fan-out was failed with WORK_ENDED while the engine still judged another step, and the
 *   run ended `partial`, with no budget pressure at all (security review portion 31, round 6).
 * @structure what the stored run says · every kind of dispatch beside a slow check
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-live-call.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import type { AiUnitNode } from '../helpers/ai-unit-node.js';
import { answered, busyNode, pause, sentWith, until, type BusyNode } from '../helpers/budget-busy.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { readRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { stepCallEnded } from '../../src/services/workflow/internal/step-work.js';
import type { WorkflowRun, WorkflowRunStep } from '../../src/models/workflow-schemas.js';

let up: BusyNode;
let node: AiUnitNode;
let n = 0;
async function start(over: Parameters<typeof busyNode>[1] = {}): Promise<void> {
    up = await busyNode(`aimeat-live-call-${n++}`, over);
    node = up.node;
}
const idle = (provider: (body: string) => Response | Promise<Response>) => start({ idle: true, settings: { daily_budget_usd: 50 }, provider });
afterEach(async () => { up.open(); await up.first; await pause(50); await node.close(); });

type Step = Record<string, unknown> & { id: string };
const step = (id: string, over: Record<string, unknown> = {}): Step => ({
    id, description: { en_US: id }, required_to_function: 'none',
    action: { kind: 'ai', prompt: `Item ${id}`, json: true, result_to_key: `out.${id}` }, success_signal: { kind: 'deterministic', op: 'nonempty', key: `out.${id}` }, ...over,
});
/** A step over the list ["one","two"]. */
const fan = (over: Record<string, unknown> = {}): Step => step('fan', {
    for_each: { from_var: 'list', as: 'v', max: 5 },
    action: { kind: 'ai', prompt: 'Branch {v}', json: true, result_to_key: 'out.fan.{v}' }, success_signal: { kind: 'deterministic', op: 'nonempty', key: 'out.fan.{v}' }, ...over,
});
/** A step whose input the model checks: the engine asks it inside its pass, and the provider is slow to say. */
const checked = (over: Record<string, unknown> = {}): Step => step('checked', {
    required_to_function: { kind: 'llm', key: 'in.text', ask: 'Good?' }, action: { kind: 'ai', prompt: 'Other', result_to_key: 'out.checked' }, ...over,
});
const wf = (steps: Step[], over: Record<string, unknown> = {}) => ({
    id: 'wf', name: { en_US: 'wf' }, description: { en_US: 'wf' }, version: 1, trigger: { kind: 'manual' }, steps, llm: { approved: true }, maxCostUsd: 5,
    vars: [{ name: 'list', type: 'text', description: { en_US: 'list' }, default: '["one","two"]' }], ...over,
});

async function startRun(engine: WorkflowEngine, def: unknown): Promise<string> {
    await node.record('in.text', 'text');
    const r = await engine.startRun(node.owner, 'alice', 'wf', { mode: 'full-live', vars: {}, caller: { roles: ['owner'], scopes: [], principal: node.owner }, pinned: { def, version: 1 } } as never);
    expect(r, JSON.stringify(r)).toHaveProperty('runId');
    return (r as { runId: string }).runId;
}
const runNow = async (id: string): Promise<WorkflowRun> => (await readRun(node.storage, node.owner, 'wf', id))!;
const over = (r: WorkflowRun): boolean => r.status !== 'running' && r.status !== 'waiting-step';
/** The run when it has ended, the watchdog passing when `engine` is given. */
async function ended(id: string, engine?: WorkflowEngine): Promise<{ status: string; steps: Record<string, string>; failures: string[] }> {
    for (let i = 0; i < 80 && !over(await runNow(id)); i++) { await pause(50); if (engine && i > 30) await engine.sweep(); }
    const r = await runNow(id);
    return {
        status: r.status, steps: Object.fromEntries(Object.entries(r.steps).map(([k, s]) => [k, s.state])),
        failures: Object.values(r.steps).flatMap(s => [s.failure?.code, ...(s.branches ?? []).map(b => b.failure?.code)]).filter((c): c is string => !!c),
    };
}

/** A provider that answers each prompt's calls from its own list, the last one again after that, and says
 *  yes to every check after `checkMs`. An answer that is no JSON makes the engine ask once more, and it
 *  asks whether the step's work goes on before it does. */
function provider(answers: Record<string, string[]>, checkMs: number | number[] = 600, answerMs = 0) {
    const asked = new Map<string, number>();
    let checks = 0;
    return async (body: string): Promise<Response> => {
        if (body.includes('Question:')) {
            await pause(Array.isArray(checkMs) ? checkMs[Math.min(checks++, checkMs.length - 1)]! : checkMs);
            return answered(0.0005, '{"ok":true,"reason":"y"}');
        }
        const who = /(?:Branch|Item) \w+/.exec(body)?.[0] ?? 'other';
        const k = asked.get(who) ?? 0;
        asked.set(who, k + 1);
        if (answerMs && who.startsWith('Item')) await pause(answerMs);
        const list = answers[who] ?? answers[who.split(' ')[0]!] ?? ['{"a":1}'];
        return answered(0.0005, list[Math.min(k, list.length - 1)]!);
    };
}
const NO = 'no object';
const YES = '{"a":1}';
/** The answers that fail one attempt: the engine asks twice more for JSON. */
const FAILS = [NO, NO, NO];

describe('whether the work of a call has ended, as the stored run says it', () => {
    const at = '2026-12-22T10:00:00.000Z';
    const stored = async (rs: Partial<WorkflowRunStep> | null, run: Partial<WorkflowRun> = {}): Promise<void> => {
        await saveRun(node.storage, node.owner, {
            runId: 'r1', workflowId: 'wf', defVersion: 1, defSnapshot: wf([step('s')]), resolved: [], vars: {}, mode: 'full-live', keyPrefix: '', status: 'waiting-step', startedAt: at,
            steps: rs ? { s: { state: 'dispatched', attempt: 0, reads: [], writes: [], ...rs } } : {}, ...run,
        } as never);
    };
    const asks = (call: number, branch?: number) => stepCallEnded(node.storage, node.owner, { workflowId: 'wf', runId: 'r1' }, 's', call, branch);
    const branch = (state: string) => ({ branches: [{ index: 0, value: 'one', state }] }) as unknown as Partial<WorkflowRunStep>;

    it('KEPT: whatever the pass has not saved yet counts as going on', async () => {
        await idle(() => answered());
        await stored({ state: 'pending' });
        expect(await asks(0), 'a first dispatch').toBe(false);
        expect(await asks(0, 0), 'a branch not stored').toBe(false);
        await stored({ state: 'dispatched' });
        expect(await asks(1), 'a retry').toBe(false);
        expect(await asks(1, 0), 'a branch of a retry').toBe(false);
        for (const state of ['green', 'skipped', 'not-taken', 'output-red', 'timed-out'] as const) {
            await stored({ state });
            expect(await asks(1), `a loop's next round after ${state}`).toBe(false);
            expect(await asks(1, 0), `a branch of it after ${state}`).toBe(false);
        }
        await stored({ state: 'pending', attempt: 1, ...branch('pending') });
        expect(await asks(1, 0)).toBe(false);
        await stored({ state: 'waiting-human' });
        expect(await asks(0), 'the run asks its owner about the cost').toBe(false);
        await stored({ state: 'green', ...branch('dispatched') }, { status: 'done' });
        expect(await asks(0, 0), 'a branch that goes on after its join was met').toBe(false);
    });

    it('DENIAL: what the stored run shows as ended has ended', async () => {
        await idle(() => answered());
        expect(await asks(0), 'no run').toBe(true);
        for (const status of ['cancelled', 'stopped', 'refused', 'red', 'done', 'partial'] as const) {
            await stored({ state: 'pending' }, { status });
            expect(await asks(0), status).toBe(true);
        }
        for (const status of ['cancelled', 'stopped', 'refused'] as const) {
            await stored({ state: 'green', ...branch('dispatched') }, { status });
            expect(await asks(0, 0), `a branch, ${status}`).toBe(true);
        }
        for (const state of ['green', 'output-red', 'input-red', 'timed-out', 'agent-offline', 'skipped', 'not-taken'] as const) {
            await stored({ state });
            expect(await asks(0), state).toBe(true);
        }
        for (const state of ['green', 'failed', 'timed-out', 'skipped']) {
            await stored(branch(state));
            expect(await asks(0, 0), `branch ${state}`).toBe(true);
        }
        await stored({ state: 'timed-out', ...branch('dispatched') });
        expect(await asks(0, 0), 'the step of the branch timed out').toBe(true);
        await stored({ state: 'dispatched', attempt: 1 });
        expect(await asks(0), 'a later attempt').toBe(true);
        await stored({ state: 'pending', attempt: 0, callBase: 3 });
        expect(await asks(2), 'a later round').toBe(true);
    });
});

describe('a live step in the pass that dispatched it, beside a step whose check is slow', () => {
    it('a fan-out: each branch is asked again for JSON, and the run is done', async () => {
        await idle(provider({ Branch: [NO, YES] }));
        const id = await startRun(new WorkflowEngine(node.config, node.storage), wf([fan(), checked()]));
        expect(await ended(id)).toEqual({ status: 'done', steps: { fan: 'green', checked: 'green' }, failures: [] });
        expect(sentWith('Branch')).toBe(4);
    });

    it('a fan-out that waited for the budget runs when the call in flight ends during the pass', async () => {
        await start({ provider: provider({}) });
        const going = startRun(new WorkflowEngine(node.config, node.storage), wf([fan(), checked()]));
        await pause(250);
        expect(sentWith('Branch')).toBe(0);
        up.open();
        expect(await ended(await going)).toMatchObject({ status: 'done', failures: [] });
        expect(sentWith('Branch')).toBe(2);
    });

    it('KEPT: a single step', async () => {
        await idle(provider({ 'Item a': [NO, YES] }));
        const id = await startRun(new WorkflowEngine(node.config, node.storage), wf([step('a'), checked()]));
        expect(await ended(id)).toMatchObject({ status: 'done', failures: [] });
        expect(sentWith('Item a')).toBe(2);
    });

    /** A step whose first attempt fails at once and which is due again 200 ms later, so its slow check
     *  falls in the pass that takes the other step's second answer in, at 300 ms. */
    const dueAgain = () => checked({
        retry: { max: 3, backoff_min: 200 / 60_000 }, action: { kind: 'ai', prompt: 'Branch due', json: true, result_to_key: 'out.checked' },
    });

    it('a retry: the second attempt is asked again for JSON', async () => {
        await idle(provider({ 'Item a': [...FAILS, NO, YES], 'Branch due': [...FAILS, YES] }, [0, 700, 0], 150));
        const engine = new WorkflowEngine(node.config, node.storage);
        const a = step('a', { retry: { max: 1, backoff_min: 0 } });
        const id = await startRun(engine, wf([a, dueAgain()]));
        const r = await ended(id, engine);
        expect(r.steps.a).toBe('green');
        expect(sentWith('Item a')).toBe(5);
    });

    it('a loop: the second round of its first step is asked again for JSON', async () => {
        await idle(provider({ 'Item go': [YES, NO, YES], 'Item last': [YES], 'Branch due': [...FAILS, YES] }, [0, 700, 0], 150));
        const engine = new WorkflowEngine(node.config, node.storage);
        const def = wf([step('go'), step('last', { after: ['go'] }), dueAgain()], { loops: [{ id: 'l', kind: 'for', count: 2, max: 2, first: 'go', last: 'last' }] });
        const id = await startRun(engine, def);
        const r = await ended(id, engine);
        expect(r).toMatchObject({ status: 'done', steps: { go: 'green', last: 'green' } });
        expect(sentWith('Item go')).toBe(3);
    });

    it('KEPT: a rerun of the step that failed', async () => {
        await idle(provider({ 'Item a': [...FAILS, NO, YES], 'Branch one': [...FAILS, NO, YES], Branch: [NO, YES] })); // the first branch goes alone and fails
        const engine = new WorkflowEngine(node.config, node.storage);
        const id = await startRun(engine, wf([step('a'), fan({ after: ['a'] }), checked({ after: ['a'] })]));
        expect(await ended(id)).toMatchObject({ status: 'partial', steps: { a: 'output-red' } });
        const again = await engine.rerunStep(node.owner, 'wf', id, 'a', { roles: ['owner'], scopes: [], principal: node.owner } as never, node.owner);
        expect(again).toMatchObject({ ok: true });
        await until(async () => (await runNow(id)).steps.a!.state === 'green');
        expect((await runNow(id)).steps.a!.state).toBe('green');
        // Its fan-out gives no JSON, fails, and is continued in its turn beside the slow check.
        expect(await ended(id)).toMatchObject({ status: 'partial', steps: { fan: 'output-red', checked: 'green' } });
        expect(await engine.rerunStep(node.owner, 'wf', id, 'fan', { roles: ['owner'], scopes: [], principal: node.owner } as never, node.owner)).toMatchObject({ ok: true });
        expect(await ended(id)).toMatchObject({ status: 'done', steps: { a: 'green', fan: 'green', checked: 'green' } });
    });

    it('a join: the fan-out after the first of two steps', async () => {
        await idle(provider({ Branch: [NO, YES], 'Item slow': [YES] }));
        const engine = new WorkflowEngine(node.config, node.storage);
        const def = wf([step('a'), step('b'), fan({ after: ['a', 'b'], join: { mode: 'any', rest: 'continue' } }), checked({ after: ['a'] })]);
        const id = await startRun(engine, def);
        expect(await ended(id)).toMatchObject({ status: 'done', failures: [], steps: { fan: 'green', checked: 'green' } });
    });

    it('DENIAL: a run that was cancelled during the pass sends nothing more', async () => {
        await start({ provider: provider({}) });
        const engine = new WorkflowEngine(node.config, node.storage);
        const id = await startRun(engine, wf([fan(), checked()]));
        expect(await engine.cancelRun(node.owner, 'wf', id)).toBe(true);
        up.open();
        await up.first;
        await pause(300);
        expect(sentWith('Branch')).toBe(0);
    });
});
