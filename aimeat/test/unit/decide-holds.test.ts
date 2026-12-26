/**
 * @file test/unit/decide-holds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What decisions sent side by side hold of the money that is left (services/decide/internal/call-hold.ts), and
 *   how one key's minute is divided between the accounts that share it (pacer.ts). A decision here costs one
 *   dollar, and the provider answers when the test lets it, so the decisions are in flight together (security
 *   review portion 42).
 * @structure the harness · the daily budget, an app's cap, the allowance, a run that waits (F-6e2205ec53) · the
 *   minute of a shared key (F-6eda94ce96)
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-holds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fixes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, gate, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { holdBudget } from '../../src/services/ai/budget-hold.js';
import { decideForOwner, type DecideCaller, type DecideInput } from '../../src/services/decide/service.js';
import { getDecideRun, startDecideRun, type DecideRun } from '../../src/services/decide/runs.js';
import { resetPacer, takeSlot } from '../../src/services/decide/internal/pacer.js';
import type { AimeatConfig } from '../../src/config.js';

/** A thousand tokens: at 1000 USD a million, one dollar. */
const TOKENS = 1000;
const TEXT = 'x'.repeat(TOKENS * 4);
const QUESTIONS = { sky: { type: 'noul', instructions: 'Clear?' } } as NonNullable<DecideInput['questions']>;

let node: AiUnitNode;
let n = 0;
async function start(over: Partial<AimeatConfig> = {}, settings: Record<string, unknown> = {}, allowanceUsd = 1000): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-decide-hold-${n++}`, settings: null, config: onNodeKey(allowanceUsd, {
        decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
        decidePricePerMtok: 1000, decideCacheHours: 0, decideRequestsPerMinute: 1000, decideConcurrency: 4, ...over,
    } as never) });
    await node.record('openrouter.settings', { daily_budget_usd: 1000, ...settings });
}
beforeEach(() => { providerNet.reset(); providerNet.answer = answered; resetPacer(); });
afterEach(() => node?.close());

const answered = (call: SentCall): Response => jsonAnswer({
    model: 'jev', answers: Object.fromEntries(Object.keys(call.body.questions as object).map(id => [id, { type: 'noul', noul: 0.9 }])),
    usage: { input_tokens: TOKENS, output_tokens: 1 }, request_id: 'r1',
});
const caller = (over: Partial<DecideCaller> = {}): DecideCaller => ({ gaii: node.owner, principal: node.owner, isOwner: true, ...over });
const ask = (i: number, over: Partial<DecideCaller> = {}) => decideForOwner(node.storage, node.config, caller(over), { state: { i, text: TEXT }, questions: QUESTIONS })
    .then(() => 'ran', (e: { code?: string }) => e.code ?? String(e));
const spent = async (): Promise<number> => Math.round(Number((await node.usage())?.total_cost_usd ?? 0));

/** `count` decisions sent side by side, none answered before all have been sent or refused. */
async function sideBySide(count: number, over: Partial<DecideCaller> = {}): Promise<string[]> {
    const g = gate();
    providerNet.answer = async (c) => { await g.wait; return answered(c); };
    const all = Array.from({ length: count }, (_, i) => ask(i, over));
    let settled = 0;
    for (const p of all) void p.then(() => { settled++; });
    for (let i = 0; i < 500 && settled + providerNet.sent.length < count; i++) await new Promise(r => setTimeout(r, 10));
    g.open();
    const out = await Promise.all(all);
    providerNet.answer = answered;
    return out;
}
const ranOf = (out: string[]): number => out.filter(x => x === 'ran').length;

describe('decisions sent side by side', () => {
    it('DENIAL: they hold the owner\'s daily budget, so no more go out than it pays for', async () => {
        await start({}, { daily_budget_usd: 2 });
        const out = await sideBySide(6);
        expect(ranOf(out)).toBe(2);
        expect(new Set(out)).toEqual(new Set(['ran', 'QUOTA_EXHAUSTED']));
        expect(providerNet.sent).toHaveLength(2);
        expect(await spent()).toBe(2);
    });

    it('DENIAL: they hold the app\'s own cap', async () => {
        await start({}, { app_quotas: { triage: { daily_usd: 2 } } });
        const out = await sideBySide(5, { appId: 'triage' });
        expect(ranOf(out)).toBe(2);
        expect(new Set(out)).toEqual(new Set(['ran', 'APP_QUOTA_EXHAUSTED']));
        // The owner's own decision beside it is not the app's to stop.
        expect(await ask(9)).toBe('ran');
    });

    it('DENIAL: they hold what is left of the allowance on the node\'s key, and the refusal says to wait', async () => {
        await start({}, {}, 2);
        const g = gate();
        providerNet.answer = async (c) => { await g.wait; return answered(c); };
        const first = [ask(1), ask(2)];
        for (let i = 0; i < 500 && providerNet.sent.length < 2; i++) await new Promise(r => setTimeout(r, 10));
        const third = await decideForOwner(node.storage, node.config, caller(), { state: { text: TEXT }, questions: QUESTIONS }).catch(e => e as { code: string; message: string });
        expect(third).toMatchObject({ code: 'QUOTA_EXHAUSTED' });
        expect((third as { message: string }).message).toMatch(/still running.*Wait for them to finish/s);
        g.open();
        expect(await Promise.all(first)).toEqual(['ran', 'ran']);
        expect(providerNet.sent).toHaveLength(2);
    });

    it('KEPT: one at a time they go on while anything is left, and one dear decision alone is not refused for its price', async () => {
        await start({}, { daily_budget_usd: 2.5 });
        const out: string[] = [];
        for (let i = 0; i < 5; i++) out.push(await ask(i));
        expect(out).toEqual(['ran', 'ran', 'ran', 'QUOTA_EXHAUSTED', 'QUOTA_EXHAUSTED']);
    });

    it('KEPT: a failed decision gives back what it held', async () => {
        await start({}, { daily_budget_usd: 2 });
        providerNet.answer = () => jsonAnswer({ error: 'no' }, 400);
        for (let i = 0; i < 4; i++) expect(await ask(i)).toBe('PROVIDER_REJECTED');
        providerNet.answer = answered;
        expect(ranOf(await sideBySide(2))).toBe(2);
    });
});

describe('a run beside the owner\'s other decisions', () => {
    it('KEPT: its items wait for the ones in flight, and it runs to its end', async () => {
        await start({}, { daily_budget_usd: 7 });
        const g = gate();
        providerNet.answer = async (c) => { if (JSON.stringify(c.body.state).includes('"i"')) await g.wait; return answered(c); };
        const first = Array.from({ length: 3 }, (_, i) => ask(i));
        for (let i = 0; i < 500 && providerNet.sent.length < 3; i++) await new Promise(r => setTimeout(r, 10));
        const run = await startDecideRun(node.storage, node.config, caller(), {
            questions: QUESTIONS, items: Array.from({ length: 4 }, (_, i) => ({ subject: `s${i}`, state: TEXT })),
        });
        setTimeout(g.open, 400);
        expect(await Promise.all(first)).toEqual(['ran', 'ran', 'ran']);
        let now: DecideRun | null = null;
        for (let i = 0; i < 1000; i++) {
            now = await getDecideRun(node.storage, node.owner, run.id);
            if (now?.state !== 'running') break;
            await new Promise(r => setTimeout(r, 10));
        }
        expect(now).toMatchObject({ state: 'done', counts: { total: 4, done: 4, failed: 0, pending: 0 } });
        expect(await spent()).toBe(7);
    }, 30_000);

    it('DENIAL: its items never go past the budget together', async () => {
        await start({}, { daily_budget_usd: 2 });
        const run = await startDecideRun(node.storage, node.config, caller(), {
            questions: QUESTIONS, items: Array.from({ length: 8 }, (_, i) => ({ subject: `s${i}`, state: TEXT })),
        });
        let now: DecideRun | null = null;
        for (let i = 0; i < 1000; i++) {
            now = await getDecideRun(node.storage, node.owner, run.id);
            if (now?.state !== 'running') break;
            await new Promise(r => setTimeout(r, 10));
        }
        expect(now).toMatchObject({ state: 'stopped', counts: { done: 2 } });
        expect(Object.values(now!.results).map(r => r.error?.code).filter(Boolean)).toContain('QUOTA_EXHAUSTED');
        expect(providerNet.sent).toHaveLength(2);
        expect(await spent()).toBe(2);
    }, 30_000);
});

describe('the node\'s own work, which takes items in turn', () => {
    const own = { limit: 'exempt' } as Partial<DecideCaller>;

    it('KEPT: it does not wait for the owner\'s calls that hold the whole budget', async () => {
        await start({}, { daily_budget_usd: 5 });
        const held = holdBudget({ account: node.owner, spentUsd: 0, capUsd: 5, holdUsd: 5 });
        // The hold is open until the answer is here: a call that waited for it would end refused.
        try { expect(await ask(0, own)).toBe('ran'); } finally { held.release(); }
    });

    it('DENIAL: a budget that is really spent refuses it, and nothing is sent', async () => {
        await start({}, { daily_budget_usd: 1 });
        expect(await ask(0)).toBe('ran');
        expect(await ask(1, own)).toBe('QUOTA_EXHAUSTED');
        expect(providerNet.sent).toHaveLength(1);
    });
});

describe('the minute of a key that accounts share', () => {
    const KEY = 'shared';
    const take = (account: string, count: number, at: number, background = false): number =>
        Array.from({ length: count }, () => takeSlot(KEY, 60, at, { account, background })).filter(w => w === 0).length;

    it('DENIAL: an account that takes all it can leaves the next one its part within the minute', () => {
        expect(take('alice', 200, 1000)).toBe(60);
        // bob asks and has to wait for the first slots to free, while alice goes on asking; then each has half.
        expect(take('bob', 1, 59_000)).toBe(0);
        expect(take('alice', 1, 59_000)).toBe(0);
        expect(take('alice', 200, 61_500)).toBe(30);
        expect(take('bob', 200, 61_500)).toBe(30);
    });

    it('DENIAL: the items of runs leave a part of the minute to a call somebody waits for', () => {
        expect(take('alice', 200, 1000, true)).toBe(45);
        expect(take('alice', 200, 1000)).toBe(15);
    });

    it('KEPT: an account that is alone has the whole minute, and an owner\'s own key is not divided', () => {
        expect(take('alice', 60, 1000)).toBe(60);
        const own = Array.from({ length: 80 }, () => takeSlot('own', 60, 1000)).filter(w => w === 0).length;
        expect(own).toBe(60);
    });

    it('DENIAL: a run on the node\'s key leaves the owner\'s single decision its slot', async () => {
        await start({ decideRequestsPerMinute: 8, decidePricePerMtok: 1 } as never);
        const run = await startDecideRun(node.storage, node.config, caller(), {
            questions: QUESTIONS, items: Array.from({ length: 12 }, (_, i) => ({ subject: `s${i}`, state: `item ${i}` })),
        });
        for (let i = 0; i < 200 && providerNet.sent.length < 6; i++) await new Promise(r => setTimeout(r, 10));
        await new Promise(r => setTimeout(r, 200));
        expect(await ask(1)).toBe('ran');
        const { stopDecideRun } = await import('../../src/services/decide/runs.js');
        await stopDecideRun(node.storage, node.owner, run.id);
    });
});
