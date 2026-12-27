/**
 * @file test/unit/ai-budget-turn.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work the node does on its own (a workflow's paid steps, a background job) starts many
 *   AI calls side by side, and each holds its estimate against the daily budget while it runs
 *   (src/services/ai/budget-hold.ts). A call the held estimates alone leave no room for waits for a
 *   running one to end; money really spent refuses it as before. Found as a red
 *   test/e2e-workflow-fanout.ts: a fan-out of 100 branches that cost 0.05 USD in all lost a branch to
 *   a budget of 5 USD, because more than 80 were in flight at once.
 * @structure side by side: ai steps, function steps, jobs · the budget reached by spend · an app's cap ·
 *   an account erased and a job cancelled while they wait · a workflow's check
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-budget-turn.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-22 — Round 5, set-up only, every assertion as before: the runs are stored, because a
 *     waiting call asks the stored run; a job's call is made in its turn, as the job service now makes it;
 *     and the check's answer is set before it is asked, because a check does not wait.
 *   v1.0.0 — 2026-12-22 — Initial, with the fix (security review portion 31).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { aiUnitNode, chatAnswer, gate, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import type { WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { watchAccount } from '../../src/services/ai/account-watch.js';
import { inBudgetTurn } from '../../src/services/ai/budget-hold.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { checkDefinition, functionRef, type AiFunctionRecord } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { runJobOp } from '../../src/services/ai-jobs/internal/run-op.js';
import type { AiJobRecord } from '../../src/services/ai-jobs/types.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { dispatchAiStep } from '../../src/services/workflow/internal/engine-ai-step.js';
import { dispatchFunctionStep } from '../../src/services/workflow/internal/engine-function-step.js';
import { buildEvalCtx } from '../../src/services/workflow/internal/eval-context.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';

let node: AiUnitNode;
let n = 0;
/** A call that names no length holds about 0.04 USD here, so a budget of 0.05 has room for one or two at a time. */
async function start(settings: Record<string, unknown>): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-budget-turn-${n++}`, settings });
    await loadCatalog(node.storage, node.config);
    // The first call of an account turns its older settings record into a provider record.
    providerNet.answer = () => answers(0);
    await completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner' } as never);
    providerNet.reset();
}
beforeEach(() => providerNet.reset());
afterEach(() => node.close());

const LOUD = '{"upper":"HEI"}';
const answers = (usd: number) => chatAnswer(LOUD, { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: usd });
const now = () => new Date().toISOString();
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

type Ended = 'ran' | string;
const outcome = (p: Promise<unknown>): Promise<Ended> => p.then(() => 'ran', (e: { code?: string }) => e.code ?? String(e));

const runOf = () => ({
    runId: 'run-1', workflowId: 'wf', vars: {}, keyPrefix: '', mode: 'full-live', status: 'running', steps: {}, startedAt: now(),
    aiCaller: { caller: 'owner' }, defSnapshot: { id: 'wf', steps: [] },
}) as unknown as WorkflowRun;
const stepOf = (id: string) => ({ id, description: { en_US: id } }) as unknown as WorkflowStep;
const ended = (resolve: (v: Ended) => void) => async (...a: unknown[]) => { resolve(a[4] ? 'ran' : (a[8] as { failure?: { message?: string } })?.failure?.message ?? 'red'); };
/** The run of one step, stored as the engine stores it: a waiting call asks the stored run. */
async function stored(i: number): Promise<WorkflowRun> {
    const run = { ...runOf(), runId: `run-${i}`, steps: { [`s${i}`]: { state: 'dispatched', attempt: 0 } } } as unknown as WorkflowRun;
    await saveRun(node.storage, node.owner, run);
    return run;
}
const aiStep = async (i: number) => {
    const run = await stored(i);
    return new Promise<Ended>(resolve => {
        dispatchAiStep(node as never, node.owner, run, stepOf(`s${i}`), { kind: 'ai', prompt: `Item ${i}` } as never, ended(resolve) as never);
    });
};
const functionStep = async (i: number) => {
    const run = await stored(i);
    return new Promise<Ended>(resolve => {
        dispatchFunctionStep(node as never, node.owner, run, stepOf(`s${i}`),
            { kind: 'function', function: functionRef('alice', 'shout'), input: { text: `item ${i}` } } as never, ended(resolve) as never);
    });
};
/** One job's call in a budget turn, as the job service makes it (ai-jobs/service.ts run). */
const inTurn = (job: Record<string, unknown>, prompt: string, signal = new AbortController().signal) => outcome(inBudgetTurn(
    { account: watchAccount(node.storage, node.owner), ended: async () => false, signal },
    () => runJobOp(node, { owner: node.owner, state: 'running', op: 'text', created_at: now(), ...job } as unknown as AiJobRecord, prompt, signal)));
const jobRun = (i: number, signal?: AbortSignal) => inTurn({ id: `job-${i}` }, `Item ${i}`, signal);

/** alice's private function `shout`, written as the store writes one. */
async function plantShout(): Promise<void> {
    const r = checkDefinition({
        title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.',
        input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } }, required: ['upper'] },
    });
    if (!r.ok) throw new Error(r.message);
    const at = now();
    const rec: AiFunctionRecord = {
        spec: 'aimeat.ai-function/v1', name: 'shout', ownerGhii: node.owner, current: '1.0.0', createdAt: at, updatedAt: at,
        versions: [{ version: '1.0.0', def: r.value, publishedAt: at, publishedBy: node.owner }],
    };
    await functionRecords(node.storage).put(node.owner, 'shout', rec);
    await upsertRow(node.storage, rowFor('alice', node.owner, r.value, { visibility: 'private', status: 'active', now: at }));
}

const WORK = [['ai steps of a workflow', aiStep], ['function steps of a workflow', functionStep], ['background jobs', jobRun]] as const;

describe('work side by side that the budget has room for one at a time', () => {
    it.each(WORK)('KEPT: twelve %s all run, a few at a time', async (_what, work) => {
        await start({ daily_budget_usd: 0.05 });
        await plantShout();
        let running = 0;
        let most = 0;
        providerNet.answer = async () => { most = Math.max(most, ++running); await pause(15); running--; return answers(0.0005); };
        expect(await Promise.all(Array.from({ length: 12 }, (_, i) => work(i)))).toEqual(Array(12).fill('ran'));
        expect(providerNet.sent).toHaveLength(12);
        // The held estimates still count: the twelve are never all in flight.
        expect(most).toBeLessThan(4);
    });

    it.each(WORK)('DENIAL: %s are refused once the budget is really spent', async (_what, work) => {
        await start({ daily_budget_usd: 0.05 });
        await plantShout();
        providerNet.answer = async () => { await pause(15); return answers(0.03); };
        const out = await Promise.all(Array.from({ length: 6 }, (_, i) => work(i)));
        const ran = out.filter(o => o === 'ran').length;
        expect(ran).toBeGreaterThan(0);
        expect(ran).toBeLessThan(4);
        expect(providerNet.sent).toHaveLength(ran);
        expect((await node.usage())?.total_cost_usd).toBeCloseTo(0.03 * ran, 6);
    });
});

describe('while a call waits', () => {
    /** A call of the owner in flight that holds the whole budget until `open()`. */
    async function busy(settings: Record<string, unknown>, over: Record<string, unknown> = {}) {
        await start(settings);
        const g = gate();
        providerNet.answer = async () => { await g.wait; return answers(0.0005); };
        const first = outcome(completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner', ...over } as never));
        for (let i = 0; i < 200 && !providerNet.sent.length; i++) await pause(10);
        return { first, open: g.open };
    }

    it('DENIAL: an account erased meanwhile sends nothing more', async () => {
        const { first, open } = await busy({ daily_budget_usd: 0.02 });
        const waits = aiStep(1);
        await pause(100);
        await eraseOwner(node.storage, node.config.nodeId, 'alice', node.config);
        open();
        await first;
        expect(await waits).toMatch(/was removed/);
        expect(providerNet.sent).toHaveLength(1);
    });

    it('KEPT: a job that is cancelled ends at once', async () => {
        const { first, open } = await busy({ daily_budget_usd: 0.02 });
        const stop = new AbortController();
        const waits = jobRun(1, stop.signal);
        await pause(100);
        stop.abort();
        expect(await Promise.race([waits, pause(1000).then(() => 'still waiting')])).toBe('QUOTA_EXHAUSTED');
        open();
        await first;
        expect(providerNet.sent).toHaveLength(1);
    });

    it('DENIAL: a workflow\'s check is made, not passed unasked', async () => {
        const { first, open } = await busy({ daily_budget_usd: 0.02 });
        const { llm } = buildEvalCtx(node.storage, node.config, node.owner, { ...runOf(), defSnapshot: { id: 'wf', steps: [], llm: { approved: true } } } as never);
        providerNet.answer = () => chatAnswer('{"ok":false,"reason":"no"}', { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: 0.0005 });
        const verdict = llm!({ key: 'k', content: 'x', ask: 'Good?' });
        await pause(100);
        open();
        await first;
        expect(await verdict).toEqual({ ok: false, reason: 'no' });
        expect(providerNet.sent).toHaveLength(2);
    });

    it('KEPT: a person\'s own call is answered at once, with the reason, and does not wait', async () => {
        const { first, open } = await busy({ daily_budget_usd: 0.02 });
        const direct = completeForOwner(node.storage, node.config, node.owner, { prompt: 'Hei', caller: 'owner' } as never);
        await expect(direct).rejects.toMatchObject({ code: 'QUOTA_EXHAUSTED', status: 402, message: expect.stringContaining('Wait for the running calls to finish') });
        open();
        await first;
    });

    it('KEPT: a job of an app whose cap is held waits, and one of another app runs meanwhile', async () => {
        const { first, open } = await busy({ app_quotas: { 'notes.html': { daily_usd: 0.02 } } }, { appId: 'notes.html' });
        const job = (app: string) => inTurn({ id: `job-${app}`, app_id: app }, 'Hei');
        const same = job('notes.html');
        await pause(100);
        const other = job('maps.html');
        for (let i = 0; i < 200 && providerNet.sent.length < 2; i++) await pause(10);
        expect(providerNet.sent).toHaveLength(2);
        open();
        expect([await first, await same, await other]).toEqual(['ran', 'ran', 'ran']);
        expect(providerNet.sent).toHaveLength(3);
    });
});
