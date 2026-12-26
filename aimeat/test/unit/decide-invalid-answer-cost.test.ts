/**
 * @file test/unit/decide-invalid-answer-cost.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an answer the node cannot use costs. The provider worked and says how much, so the cost
 *   is in the usage and in the daily budget, and the caller gets the error it always got. An answer that
 *   reports no usage costs nothing here: no number is invented.
 * @structure the harness · a decision · a decision run · the test of a key
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-invalid-answer-cost.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial, with the change.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, jsonAnswer, onNodeKey, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { decideForOwner, type DecideCaller, type DecideInput } from '../../src/services/decide/service.js';
import { testDecideKey } from '../../src/services/decide/key-test.js';
import { getDecideRun, startDecideRun } from '../../src/services/decide/runs.js';
import { resetPacer } from '../../src/services/decide/internal/pacer.js';

const QUESTIONS = { sky: { type: 'noul', instructions: 'Clear?' } } as NonNullable<DecideInput['questions']>;
/** A thousand tokens at 1000 USD a million: one dollar. */
const USAGE = { input_tokens: 1000, output_tokens: 3 };

let node: AiUnitNode;
let n = 0;
async function start(settings: Record<string, unknown> = {}): Promise<void> {
    node = await aiUnitNode({ nodeId: `aimeat-decide-bad-${n++}`, settings: null, config: onNodeKey(1000, {
        decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
        decidePricePerMtok: 1000, decideCacheHours: 0, decideRequestsPerMinute: 1000, decideConcurrency: 1,
    } as never) });
    await node.record('openrouter.settings', { daily_budget_usd: 1000, ...settings });
}
beforeEach(() => { providerNet.reset(); resetPacer(); });
afterEach(() => node?.close());

/** An answer without the question that was asked. */
const unusable = (usage?: unknown): Response => jsonAnswer({ model: 'jev', answers: {}, ...(usage === undefined ? {} : { usage }), request_id: 'r1' });
const usable = (): Response => jsonAnswer({ model: 'jev', answers: { sky: { type: 'noul', noul: 0.9 } }, usage: USAGE, request_id: 'r2' });
const alice = (): DecideCaller => ({ gaii: node.owner, principal: node.owner, isOwner: true });
const agent = (): DecideCaller => ({ gaii: node.owner, principal: `sorter#${node.owner}`, isOwner: false });
const ask = (caller: DecideCaller, i = 0) => decideForOwner(node.storage, node.config, caller, { state: { i }, questions: QUESTIONS })
    .then(() => ({ code: 'ran', status: 200, message: '' }), (e: { code: string; status: number; message: string }) => e);
const spent = async (): Promise<number> => Number((await node.usage())?.total_cost_usd ?? 0);

describe('a decision whose answer cannot be used', () => {
    for (const [who, caller] of [['the owner', alice], ['an agent with the permission', agent]] as const) {
        it(`${who}: the reported cost is in the usage, the ledger and the allowance, and the error is the same as before`, async () => {
            await start();
            providerNet.answer = () => unusable(USAGE);
            const e = await ask(caller());
            expect(e).toMatchObject({ code: 'PROVIDER_ERROR', status: 502 });
            expect(e.message).toContain("question 'sky' has no answer");
            expect(await spent()).toBe(1);
            expect(node.ledger).toHaveLength(1);
            expect(node.ledger[0]).toMatchObject({ source: 'ai-decide', costUsd: 1, model: 'jev', promptTokens: 1000, completionTokens: 3, apiKeyScope: 'node' });
            expect((await node.storage.listAiDecisions({ ownerGhii: node.owner, limit: 10 })).total).toBe(0);
        });
    }

    it('it counts against the daily budget: the next decision is refused, and a budget with room goes on', async () => {
        await start({ daily_budget_usd: 2 });
        providerNet.answer = () => unusable(USAGE);
        expect((await ask(alice(), 1)).code).toBe('PROVIDER_ERROR');
        providerNet.answer = usable;
        expect((await ask(agent(), 2)).code).toBe('ran');
        expect((await ask(alice(), 3)).code).toBe('QUOTA_EXHAUSTED');
        expect(await spent()).toBe(2);
    });

    it('an answer that reports no usage, or a number that is none, costs nothing', async () => {
        await start();
        for (const usage of [undefined, {}, { input_tokens: 'many' }, { input_tokens: -5 }, { input_tokens: 1e12 }]) {
            providerNet.answer = () => unusable(usage);
            expect((await ask(alice())).code).toBe('PROVIDER_ERROR');
        }
        providerNet.answer = () => new Response('not JSON', { status: 200 });
        expect((await ask(alice())).code).toBe('PROVIDER_ERROR');
        providerNet.answer = () => jsonAnswer({ error: 'no', usage: USAGE }, 400);
        expect((await ask(alice())).code).toBe('PROVIDER_REJECTED');
        expect(await spent()).toBe(0);
        expect(node.ledger).toHaveLength(0);
    });

    it('an answer whose model name is missing is counted under the model that was asked', async () => {
        await start();
        providerNet.answer = () => jsonAnswer({ answers: {}, usage: USAGE });
        expect((await ask(alice())).code).toBe('PROVIDER_ERROR');
        expect(node.ledger[0]).toMatchObject({ costUsd: 1, model: node.config.decideModel });
    });
});

describe('beside a single decision', () => {
    it('a run whose items get such answers stops at the budget, as it does for answers it can use', async () => {
        await start({ daily_budget_usd: 2 });
        providerNet.answer = () => unusable(USAGE);
        const run = await startDecideRun(node.storage, node.config, alice(), {
            questions: QUESTIONS, items: Array.from({ length: 5 }, (_, i) => ({ subject: `s${i}`, state: `text ${i}` })),
        });
        let now = await getDecideRun(node.storage, node.owner, run.id);
        for (let i = 0; i < 500 && now?.state === 'running'; i++) { await new Promise(r => setTimeout(r, 10)); now = await getDecideRun(node.storage, node.owner, run.id); }
        expect(now?.state).toBe('stopped');
        expect(providerNet.sent).toHaveLength(2);
        expect(await spent()).toBe(2);
    });

    it('the test of a key counts it too, and answers as before', async () => {
        await start();
        providerNet.answer = () => unusable(USAGE);
        expect(await testDecideKey(node.storage, node.config, { gaii: node.owner, which: 'mine' })).toMatchObject({ ok: false, key_source: 'node', code: 'JEV_BAD_RESPONSE' });
        expect(await spent()).toBe(1);
        expect(node.ledger[0]).toMatchObject({ source: 'ai-decide-test', costUsd: 1 });
    });
});
