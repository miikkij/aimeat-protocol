/**
 * @file test/unit/work-deliver-settlement.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A delivery of marketplace work that cannot be recorded or stored costs the buyer nothing
 *   and can be delivered again (services/exchange/work-deliver.ts; security review portion 38,
 *   F-0b0ffc752b), with real contracts, real balances and a real SQLite store.
 *
 *   The record of how the answer was made was built after the buyer had paid. A statement the record's
 *   own limits refuse, or a write that failed, then left the buyer charged and the work in
 *   'delivering', where nobody could deliver it, cancel it or get the charge back.
 *   USE KEPT: a delivery with a statement settles once, pays the provider and carries its record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/work-deliver-settlement.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createEntitlement, readEntitlementForCall } from '../../src/services/metered/entitlements.js';
import { getWork, newWorkId, putWork, type AgentWork } from '../../src/services/exchange/work.js';
import { deliverWork, type DeliverInput } from '../../src/services/exchange/work-deliver.js';
import { parseDeclaredProvenanceInput } from '../../src/services/ai/provenance-input.js';

const NODE = 'deliver-node';
const BUYER = `bob@${NODE}`;
const PROVIDER = `alice@${NODE}`;
const EXT = 'agentwork:alice/writer';
const ACTION = 'summary';
const config = {
    nodeId: NODE, baseUrl: 'https://node.test', aiProvenance: true, burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0,
    extensionMaxDebitPerCall: 1000, commerceFeePercent: 0,
} as unknown as AimeatConfig;

let storage: Storage;
let work: AgentWork;
const balanceOf = async (ghii: string): Promise<number> => Number((await storage.getGHII(ghii))?.morselBalance ?? 0);
const spent = async (): Promise<number> => (await readEntitlementForCall(storage, BUYER, EXT, ACTION))!.budget.spentUnits;
const deliver = (over: Partial<DeliverInput> = {}) => deliverWork({ storage, config }, {
    workId: work.workId, owner: 'alice', principal: PROVIDER, scopes: [], output: { summary: 'Short.' }, pipeline: 'test.deliver', ...over,
});

beforeEach(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    for (const [name, balance] of [['alice', 0], ['bob', 100]] as const) {
        const ghii = `${name}@${NODE}`;
        const at = new Date().toISOString();
        await storage.createGHII({ username: name, nodeId: NODE, ghii, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
        if (balance) await storage.creditBalance(ghii, balance);
    }
    await createEntitlement(storage, {
        consumerGaii: BUYER, providerGhii: PROVIDER, ext: EXT, action: ACTION, unit: 'morsels', pricePerCall: 12, contractRef: 'test:work', createdBy: BUYER,
    });
    work = {
        workId: newWorkId(), offeringId: 'off-1', consumerGaii: BUYER, consumerOwner: 'bob', providerGhii: PROVIDER, providerOwner: 'alice',
        agentGaii: `writer#${PROVIDER}`, taskType: ACTION, ext: EXT, action: ACTION, input: { text: 'A long text.' }, output: null, note: '',
        state: 'open', unit: 'morsels', currency: null, chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null,
    };
    await putWork(storage, work);
});

describe('a delivery', () => {
    it('with a statement settles once, pays the provider and carries its record', async () => {
        const out = await deliver({ declared: { level: 'assisted', humanInvolvement: 'editorial-control', model: 'stub/model' } });
        expect(out).toMatchObject({ ok: true, settledLocally: true });
        const stored = (await getWork(storage, work.workId))!;
        expect(stored).toMatchObject({ state: 'delivered', chargedUnits: 12, output: { summary: 'Short.' } });
        expect((await storage.getAiProvenance(stored.aiProvenanceId!))!.record).toMatchObject({ level: 'assisted', humanInvolvement: 'editorial-control' });
        expect(await balanceOf(BUYER)).toBe(88);
        expect(await balanceOf(PROVIDER)).toBe(12);
        expect(await deliver()).toMatchObject({ ok: false, status: 409, code: 'WORK_NOT_OPEN' });
        expect(await balanceOf(BUYER)).toBe(88);
    });

    it('with a statement the record refuses is stopped before anything settles', async () => {
        await expect(deliver({ declared: { level: 'assisted', model: 'm'.repeat(450) } })).rejects.toThrow(/invalid record/);
        expect(await balanceOf(BUYER)).toBe(100);
        expect(await spent()).toBe(0);
        expect((await getWork(storage, work.workId))!.state).toBe('open');
        expect(await deliver()).toMatchObject({ ok: true });
    });

    it('whose store fails gives the charge back and leaves the work open, and the next one works', async () => {
        const real = storage.setMemory.bind(storage);
        const spy = vi.spyOn(storage, 'setMemory').mockImplementation(async (r: MemoryRecord) => {
            if ((r.value as AgentWork | undefined)?.state === 'delivered') throw new Error('injected write failure');
            return real(r);
        });
        const out = await deliver().catch((err: Error) => ({ threw: err.message }));
        spy.mockRestore();
        expect(await balanceOf(BUYER), 'the buyer has everything back').toBe(100);
        expect(await balanceOf(PROVIDER), 'the provider was not paid').toBe(0);
        expect(await spent()).toBe(0);
        expect((await getWork(storage, work.workId))!.state).toBe('open');
        expect(out).toMatchObject({ ok: false, status: 500, code: 'DELIVERY_FAILED' });

        expect(await deliver()).toMatchObject({ ok: true });
        expect(await balanceOf(BUYER)).toBe(88);
        expect((await getWork(storage, work.workId))!.state).toBe('delivered');
    });
});

describe('a declaration the input accepts', () => {
    it('is always one the record accepts: a name past the record\'s length is refused with its field', () => {
        const long = 'm'.repeat(401);
        for (const [path, block] of [
            ['model', { model: long }], ['provider', { provider: long }],
            ['sources.0.title', { sources: [{ url: 'https://example.com/a', title: long }] }],
            ['sources.0.role', { sources: [{ url: 'https://example.com/a', role: long }] }],
            ['sources.0.retrieved_at', { sources: [{ url: 'https://example.com/a', retrieved_at: 'last tuesday' }] }],
        ] as const) {
            const out = parseDeclaredProvenanceInput({ level: 'assisted', ...block });
            expect(out.ok, path).toBe(false);
            if (!out.ok) expect(JSON.stringify(out.violations), path).toContain(path);
        }
    });

    it('at the longest names and with blank fields is delivered', async () => {
        const at = 'm'.repeat(400);
        const out = parseDeclaredProvenanceInput({ level: 'assisted', model: at, provider: ' ', notes: ' ', sources: [{ url: 'https://example.com/a', title: at, role: at, retrieved_at: '2026-12-01T10:00:00Z' }] });
        expect(out.ok).toBe(true);
        if (!out.ok) return;
        const done = await deliver({ declared: out.declared });
        expect(done).toMatchObject({ ok: true });
        const stored = (await getWork(storage, work.workId))!;
        const { record } = (await storage.getAiProvenance(stored.aiProvenanceId!))!;
        expect(record.generator?.model).toBe(at);
        expect(record.generator?.provider).toBeUndefined();
        expect(record.sources?.[0]).toMatchObject({ title: at, role: at });
    });
});
