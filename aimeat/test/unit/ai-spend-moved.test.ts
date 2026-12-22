/**
 * @file test/unit/ai-spend-moved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A call that ends while another is planned counts for that other (src/services/ai/spend-mark.ts):
 *   the daily budget, an agent's daily cap and the room on the node's key are held on what is spent when the
 *   call starts. And "Run now" that waited sends nothing for a schedule that is gone (schedule/fire-work.ts).
 * @structure the limits · "Run now"
 * @usage pnpm exec vitest run test/unit/ai-spend-moved.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — A recorded call that still holds its price counts once, the free model when the key's
 *     room is gone, and an account erased while the figures are read again (round 13).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 12).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { aiUnitNode, chatAnswer, gate, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { answered, busyNode, pause, until } from '../helpers/budget-busy.js';
import { holdBudget } from '../../src/services/ai/budget-hold.js';
import { llmProxyRouter } from '../../src/routes/llm-proxy.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { completeForOwner } from '../../src/services/ai/completion.js';
import { resetNodeKeyBalanceForTests } from '../../src/services/ai/node-key-balance.js';
import { resetRegionModelsForTests } from '../../src/services/ai/openrouter-region.js';
import { hasSpendMoved, markSpend, noteCallEnded } from '../../src/services/ai/spend-mark.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { triggerScheduleRecord } from '../../src/services/schedule/write.js';
import { Scheduler } from '../../src/services/scheduler.js';

let node: AiUnitNode | undefined;
let n = 0;
afterEach(async () => { await node?.close(); node = undefined; resetRegionModelsForTests(); resetNodeKeyBalanceForTests(); });

/** The next plan stops when it has read the record `key` begins for the `nth` time, until `open()`. By
 *  default the routing record, which a plan reads after it read the day's spend. */
function stopNextPlan(key = 'ai.routing', nth = 1): { reached: Promise<void>; open: () => void } {
    const stop = gate();
    let reach!: () => void;
    const reached = new Promise<void>(r => { reach = r; });
    let left = nth;
    const s = node!.storage as unknown as { getMemory: (...a: unknown[]) => Promise<unknown> };
    const real = s.getMemory.bind(node!.storage);
    s.getMemory = async (...a: unknown[]) => {
        const r = await real(...a);
        if (left > 0 && String(a[1]).startsWith(key) && --left === 0) { reach(); await stop.wait; }
        return r;
    };
    return { reached, open: stop.open };
}

const call = (prompt: string, over: Record<string, unknown> = {}) =>
    completeForOwner(node!.storage, node!.config, node!.owner, { prompt, caller: 'owner', ...over } as never)
        .then(() => 'ran', (e: { code?: string }) => e.code ?? String(e));

describe('a call that ends while another is planned', () => {
    /** One call is in flight; the second is planned on the spend before it, and held after it ended. */
    async function race(over: Record<string, unknown>, how: { settings?: Record<string, unknown>; config?: Record<string, unknown>; usd: number; stop?: [string, number] }) {
        const first = gate();
        node = (await busyNode(`aimeat-spend-${n++}`, {
            idle: true, ...(how.settings ? { settings: how.settings } : {}), ...(how.config ? { config: how.config as never } : {}),
            provider: async (body) => { if (body.includes('First')) await first.wait; return answered(how.usd); },
        })).node;
        const a = call('First', over);
        await until(() => providerNet.sent.length === 1);
        const plan = how.stop ? stopNextPlan(...how.stop) : stopNextPlan();
        const b = call('Second', over);
        await plan.reached;
        first.open();
        const one = await a;
        plan.open();
        return [one, await b, providerNet.sent.length];
    }

    it('counts against the daily budget', async () => {
        expect(await race({}, { settings: { daily_budget_usd: 0.02 }, usd: 0.03 })).toEqual(['ran', 'QUOTA_EXHAUSTED', 1]);
    });

    it('counts against the app\'s own daily cap', async () => {
        expect(await race({ appId: 'notes' }, { settings: { daily_budget_usd: 5, app_quotas: { notes: { daily_usd: 0.02 } } }, usd: 0.03 }))
            .toEqual(['ran', 'APP_QUOTA_EXHAUSTED', 1]);
    });

    it('counts against the agent\'s daily cap', async () => {
        expect(await race({ caller: 'agent', agent: 'scout' }, { settings: { daily_budget_usd: 5, agent_quotas: { scout: { daily_usd: 0.02 } } }, usd: 0.03, stop: ['ai-usage.', 2] }))
            .toEqual(['ran', 'AGENT_QUOTA_EXHAUSTED', 1]);
    });

    it('USE KEPT: with room left the second call runs, on the budget it has', async () => {
        expect(await race({}, { settings: { daily_budget_usd: 5 }, usd: 0.03 })).toEqual(['ran', 'ran', 2]);
        expect((await node!.usage())?.total_cost_usd).toBeCloseTo(0.06);
    });

    it('a call beside the others of its kind counts it too: four at once are the most, however many are planned', async () => {
        const first = gate();
        node = (await busyNode(`aimeat-spend-${n++}`, { idle: true, settings: { daily_budget_usd: 0.02 }, provider: async (body) => { if (body.includes('First')) await first.wait; return answered(0.03); } })).node;
        const a = call('First', { besideRunning: true });
        await until(() => providerNet.sent.length === 1);
        const plan = stopNextPlan();
        const b = call('Second', { besideRunning: true });
        await plan.reached;
        first.open();
        await a;
        plan.open();
        expect([await b, providerNet.sent.length]).toEqual(['QUOTA_EXHAUSTED', 1]);
    });
});

/** The nth `method` call whose arguments hold `match` stops after its work, until `open()`. */
function stopAt(method: string, match: (a: unknown[]) => boolean, nth = 1): { reached: Promise<void>; open: () => void } {
    const stop = gate();
    let reach!: () => void;
    const reached = new Promise<void>(r => { reach = r; });
    let left = nth;
    const s = node!.storage as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const real = s[method].bind(node!.storage);
    s[method] = async (...a: unknown[]) => {
        const r = await real(...a);
        if (left > 0 && match(a) && --left === 0) { reach(); await stop.wait; }
        return r;
    };
    return { reached, open: stop.open };
}

/** A node whose key pays, up to `free` for the account. The call whose prompt holds First answers when `gate` opens and costs `usd`. */
async function onTheNodesKey(free: number, usd: number, first: { wait: Promise<void> }, over: Record<string, unknown> = {}) {
    providerNet.reset();
    node = await aiUnitNode({ nodeId: `aimeat-spend-${n++}`, settings: null as never, config: onNodeKey(free, over as never) as never, routers: (c, s) => [llmProxyRouter(c, s)] });
    await loadCatalog(node.storage, node.config);
    providerNet.answer = async (c) => {
        const isFirst = JSON.stringify(c.body).includes('First');
        if (isFirst) await first.wait;
        return chatAnswer('Hei', { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: isFirst ? usd : 0.0001 }, String(c.body.model));
    };
}

describe('a call that is recorded and still holds its price', () => {
    /** The first call's cost is written and its ledger row is slow; the second, planned before that, starts now. */
    async function between(open: () => void, over: Record<string, unknown>, stop: [string, number]): Promise<string> {
        const a = call('First', over);
        await until(() => providerNet.sent.length === 1);
        const plan = stopAt('getMemory', x => String(x[1]).startsWith(stop[0]), stop[1]);
        const b = call('Second', over);
        await plan.reached;
        const ledger = stopAt('appendUsageEvent', () => true);
        open();
        await ledger.reached;
        plan.open();
        let done = false;
        void b.then(() => { done = true; });
        await until(() => done || providerNet.sent.length === 2);
        ledger.open();
        await a;
        return b;
    }

    it('counts once against the daily budget: the second runs, there is room for it', async () => {
        const first = gate();
        node = (await busyNode(`aimeat-spend-${n++}`, { idle: true, settings: { daily_budget_usd: 0.08 }, provider: async (b) => { if (!b.includes('First')) return answered(0.0005); await first.wait; return answered(0.03); } })).node;
        expect(await between(first.open, {}, ['ai.routing', 1])).toBe('ran');
    });

    it('counts once against the room on the node\'s key', async () => {
        const first = gate();
        await onTheNodesKey(0.1, 0.04, first, { aiNodeKeyMaxOutputTokens: 8000 });
        expect(await between(first.open, { model: 'openai/gpt-4o', maxTokens: 4500, caller: 'agent', agent: 'scout' }, ['openrouter.settings', 2])).toBe('ran');
    });
});

describe('the room on the node\'s key', () => {
    /** The second call is planned while there is room, and held when the first has used it. */
    async function spentMeanwhile(over: Record<string, unknown>, config: Record<string, unknown> = {}, second?: () => Promise<string>): Promise<string> {
        const first = gate();
        await onTheNodesKey(0.02, 0.0195, first, { aiFreeModelLastResort: true, ...config });
        const who = { maxTokens: 500, caller: 'agent', agent: 'scout', ...over };
        const a = call('First', who);
        await until(() => providerNet.sent.length === 1);
        const plan = second ? stopNextPlan('ai-usage.allowance') : stopNextPlan('openrouter.settings', 2);
        const b = second ? second() : call('Second', who);
        await plan.reached;
        first.open();
        await a;
        plan.open();
        return b;
    }

    it('a text call that named no model gets the free model when the room is gone, as it does a moment later', async () => {
        expect(await spentMeanwhile({})).toBe('ran');
        expect(providerNet.sent.map(c => c.body.model)).toEqual(['openai/gpt-4o', 'openrouter/free']);
    });

    it('and so does one that named a model the operator\'s lock sets aside', async () => {
        expect(await spentMeanwhile({ model: 'openai/gpt-4o' }, { aiModelsLocked: true })).toBe('ran');
        expect(providerNet.sent.map(c => c.body.model)).toEqual(['openai/gpt-4o', 'openrouter/free']);
    });

    it('the chat proxy: a provider tool on a model the call may not run is refused then too, and is not sent', async () => {
        const post = async (): Promise<string> => {
            const r = await fetch(`${node!.base}/v1/llm/chat/completions`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ messages: [{ role: 'user', content: 'Second' }], max_tokens: 500, tools: [{ type: 'openrouter:advisor', parameters: { model: 'openai/gpt-4o' } }] }),
            });
            return `${r.status} ${/"code":"([A-Z_]+)"/.exec(await r.text())?.[1] ?? ''}`;
        };
        expect(await spentMeanwhile({}, { aiModelsLocked: true }, post)).toBe('402 QUOTA_EXHAUSTED');
        expect(providerNet.sent).toHaveLength(1);
    });

    it('and one that named its model is refused', async () => {
        expect(await spentMeanwhile({ model: 'openai/gpt-4o' })).toBe('QUOTA_EXHAUSTED');
        expect(providerNet.sent).toHaveLength(1);
    });

    it('an account erased while its figures are read again: nothing is sent and nothing is stored under the name', async () => {
        const first = gate();
        await onTheNodesKey(1, 0.001, first);
        const a = call('First');
        await until(() => providerNet.sent.length === 1);
        const plan = stopNextPlan();
        const b = call('Second');
        await plan.reached;
        first.open();
        await a;
        const again = stopAt('getMemory', x => String(x[1]).startsWith('ai-usage.alice'));
        plan.open();
        await again.reached;
        await eraseOwner(node!.storage, node!.config.nodeId, 'alice', node!.config);
        again.open();
        const out = await b;
        const left = (await node!.storage.listAllMemory({ archived: 'include' })).items.filter(r => r.ownerGaii.includes('alice')).map(r => `${r.ownerGaii} ${r.key}`);
        expect([out, left, providerNet.sent.length]).toEqual(['ACCOUNT_GONE', [], 1]);
    });

    it('is read again when another call used it meanwhile', async () => {
        providerNet.reset();
        const first = gate();
        const paid = () => chatAnswer('Hei', { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20, cost: 0.0095 });
        node = await aiUnitNode({ nodeId: `aimeat-spend-${n++}`, settings: null as never, config: onNodeKey(0.01) as never });
        await loadCatalog(node.storage, node.config);
        providerNet.answer = async (c) => { if (JSON.stringify(c.body).includes('First')) await first.wait; return paid(); };
        // The agent's cap is asked after the room on the key was read, so the plan stops there.
        const small = { maxTokens: 50, model: 'openai/gpt-4o-mini', caller: 'agent', agent: 'scout' };
        const a = call('First', small);
        await until(() => providerNet.sent.length === 1);
        const plan = stopNextPlan('openrouter.settings', 2);
        const b = call('Second', { ...small, maxTokens: 4000 });
        await plan.reached;
        first.open();
        expect(await a).toBe('ran');
        plan.open();
        expect([await b, providerNet.sent.length]).toEqual(['QUOTA_EXHAUSTED', 1]);
    });
});

describe('the mark', () => {
    it('moves for the account whose call ended, and for another one only when it asks node-wide', () => {
        const alice = markSpend('alice@n'), bob = markSpend('bob@n');
        noteCallEnded('alice@n');
        expect([hasSpendMoved(alice), hasSpendMoved(bob), hasSpendMoved(bob, true)]).toEqual([true, false, true]);
        expect(hasSpendMoved(markSpend('alice@n'), true)).toBe(false);
    });
});

describe('"Run now" that waits for the others', () => {
    async function run(meanwhile: (bot: string) => Promise<unknown>, enabled = true) {
        const b = await busyNode(`aimeat-spend-${n++}`, { idle: true });
        node = b.node;
        // After the account: a schedule older than its owner is a previous holder's.
        const at = new Date().toISOString();
        const bot = `bot#${node.owner}`;
        await node.storage.createAgent({ name: 'bot', owner: 'alice', gaii: bot, publicKey: 'pk-bot', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['ai:use', 'memory:read', 'memory:write', 'memory:write-as-owner', 'schedule:write'], createdAt: at, lastSeen: at, registeredBy: 'alice' } as never);
        await node.storage.createScheduledJob({ id: 'sched:0', name: 'd', displayName: 'd', type: 'ai', cron: '0 0 1 1 *', enabled, ownerScope: node.owner, createdBy: bot, createdByAgent: true, createdAt: at, updatedAt: at, input: { prompt: 'Item', outputKey: 'notes.0' } } as never);
        const other = holdBudget({ account: node.owner, spentUsd: 0, capUsd: 0.02, holdUsd: 0.04, beside: true });
        const scheduler = new Scheduler(node.config, node.storage);
        scheduler.registerKindExecutor('ai', (j, r) => runAiJob(b.node.storage, b.node.config, j, r));
        const running = triggerScheduleRecord({ storage: node.storage, config: node.config, scheduler } as never, { owner: 'alice', identity: node.owner, isOwnerSession: true, scopes: [] } as never, 'sched:0');
        await pause(200);
        await meanwhile(bot);
        other.release();
        const out = await running;
        return { ok: out.ok, sent: providerNet.sent.length, stored: !!(await node.storage.getMemory(node.owner, 'notes.0')) };
    }

    it('sends nothing for a schedule that was deleted meanwhile', async () => {
        expect(await run(() => node!.storage.deleteScheduledJob('sched:0'))).toMatchObject({ sent: 0, stored: false });
    });
    it('sends nothing for one whose agent was removed meanwhile', async () => {
        expect(await run(bot => node!.storage.deleteAgent(bot))).toMatchObject({ sent: 0, stored: false });
    });
    it('USE KEPT: runs when there is room again, also a schedule that is turned off', async () => {
        expect(await run(async () => undefined)).toEqual({ ok: true, sent: 1, stored: true });
        await node?.close();
        expect(await run(async () => undefined, false)).toEqual({ ok: true, sent: 1, stored: true });
    });
});
