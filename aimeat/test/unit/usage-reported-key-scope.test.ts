/**
 * @file test/unit/usage-reported-key-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the operator's page counts as spent on the node's key. A call the node made on
 *   its own key counts there. A call an agent reports through telemetry does not, whatever the report
 *   says of the key: the node neither made it nor paid for it (security review portion 31). The report
 *   stays as it was reported, in the ledger and in everything its owner reads.
 * @structure the operator's figure · the owner's own view
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-reported-key-scope.test.ts
 * @version-history
 *   2026-12-24 — A call the owner reports in person is not on the node's bill either: the monthly summary
 *     bills only what the node made itself (Jouni, 2026-12-24).
 *   2026-12-24 — An agent's report no longer names the node's key on the owner's bill (reported-use.ts,
 *     portion 43), so the owner reports in person where the named key is kept.
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { buildUsagePage } from '../../src/services/usage/page.js';
import { recordTelemetryUsage } from '../../src/services/usage-metering/metering.js';
import { getTodayUsage, recordAiUsage } from '../../src/services/ai/usage-record.js';
import { getOwnerMonthlyBilling, billingToCsv } from '../../src/services/ledger/billing.js';

const config = {
    nodeId: 'node-test', gooseBin: '', gooseModel: '', gooseProviderApiKey: '', openrouterInstanceKey: 'sk-place', chatFreeAllowanceUsd: 1,
} as unknown as AimeatConfig;
const alice = 'alice@node-test';
const bob = 'bob@node-test';

let storage: Storage;
beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

/** An agent of alice reports a call it says ran on the node's key. With `inPerson`, alice reports it herself. */
const reported = (scope: 'node' | 'own' = 'node', cost = 0.4, inPerson = false) => recordTelemetryUsage(storage, { agentGaii: `scout#${alice}`, ownerGhii: alice, ownerInPerson: inPerson }, 'llm_call',
    { model: 'stub/model', provider: 'openrouter', prompt_tokens: 10, completion_tokens: 5, cost_usd: cost, api_key_scope: scope });
/** The node made a call for `gaii` on its own key. */
const made = async (gaii: string, cost: number) => recordAiUsage(storage, gaii, await getTodayUsage(storage, gaii),
    { costUsd: cost, tokens: 15, model: 'stub/model', provider: 'openrouter', promptTokens: 10, completionTokens: 5, source: 'ai-complete', apiKeyScope: 'node' }, config);
const money = async () => (await buildUsagePage(config, storage)).whose_money as Record<string, { cost_usd: number; calls: number; people: number }>
    & { drawn_usd: number };

describe('what the operator sees as spent on the node\'s key', () => {
    it('DENIAL: a call an agent reports is not in it, whatever key the report names', async () => {
        await reported();
        const m = await money();
        expect(m.house).toEqual({ cost_usd: 0, calls: 0, people: 0 });
        expect(m.drawn_usd).toBe(0);
        // Still on the page, as spending that was not the operator's.
        expect(m.own).toMatchObject({ cost_usd: 0.4, calls: 1, people: 1 });
    });

    it('KEPT: a call the node made on its key is in it, beside the report of the same day and model', async () => {
        await reported();
        await made(alice, 0.2);
        await made(bob, 0.1);
        const m = await money();
        expect(m.house).toMatchObject({ calls: 2, people: 2 });
        expect(m.house.cost_usd).toBeCloseTo(0.3, 6);
        expect(m.own).toMatchObject({ cost_usd: 0.4, calls: 1 });
    });
});

describe('what the owner sees of reported calls', () => {
    it('DENIAL: an agent\'s word that the node\'s key paid puts nothing on the owner\'s bill', async () => {
        await reported();
        const bill = await getOwnerMonthlyBilling(storage, alice);
        expect(bill.billable).toMatchObject({ calls: 0, cost_usd: 0 });
        expect(bill.self_host).toMatchObject({ calls: 1, cost_usd: 0.4 });
    });

    it('KEPT: the ledger row keeps the key the owner named, and says the call was reported', async () => {
        await reported('node', 0.4, true);
        const [event] = await storage.listUsageEvents({ ownerGhii: alice, limit: 5 });
        expect(event).toMatchObject({ apiKeyScope: 'node', source: 'telemetry', costUsd: 0.4, agentGaii: `scout#${alice}` });
    });

    it('the monthly summary bills only the call the node made; what the owner or an agent reported is the owner\'s own use', async () => {
        await reported('node', 0.4, true);
        await reported('own', 0.05);
        await made(alice, 0.2);
        const bill = await getOwnerMonthlyBilling(storage, alice);
        expect(bill.billable).toMatchObject({ calls: 1 });
        expect(bill.billable.cost_usd).toBeCloseTo(0.2, 6);
        expect(bill.self_host).toMatchObject({ calls: 2 });
        expect(bill.self_host.cost_usd).toBeCloseTo(0.45, 6);
        expect(bill.totals).toMatchObject({ calls: 3 });
        const calls = Object.fromEntries(bill.by_model.map(l => [l.api_key_scope, l.calls]));
        expect(calls).toEqual({ node: 1, own: 2 });
        expect(billingToCsv(bill)).not.toContain('reported');
    });
});
