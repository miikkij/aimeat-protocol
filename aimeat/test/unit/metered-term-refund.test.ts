/**
 * @file test/unit/metered-term-refund.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refund of a failed call and the right its charge paid for end together (security review
 *   portion 36, F-559e9a9ae7), and accepting the same plan again keeps what is paid for (F-56c366dc65).
 *   The call that opens a month or a block pays for all of it; when that call failed the whole price went
 *   back and the month or block stayed open. bob buys, sally sells. Real in-memory SQLite, the test money
 *   rail, which keeps the provider's books of what was charged and refunded.
 * @structure the money rail and the morsel rail · a block · calls inside a paid term · other calls in the
 *   same term · accepting again · a budget the term's price reaches
 * @usage cd aimeat && pnpm exec vitest run test/unit/metered-term-refund.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { authoriseMeteredCall, type MeteredOutcome } from '../../src/services/metered/access.js';
import { createEntitlement, readContractForCall, type PricingSpec } from '../../src/services/metered/entitlements.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { readLedger } from '../../src/commerce/test-money-ledger.js';

const NODE = 'meter-node';
const BUYER = `bob@${NODE}`;
const SELLER = `sally@${NODE}`;
const config = {
    nodeId: NODE, burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 1000, commerceFeePercent: 0,
} as unknown as AimeatConfig;

const MONTH: PricingSpec = {
    model: 'subscription', periodSeconds: 2_592_000, periodPrice: 30, callsPerWindow: 100, windowSeconds: 3600,
    validUntil: '1970-01-01T00:00:00.000Z', windowStart: '1970-01-01T00:00:00.000Z', windowCount: 0,
};
const BLOCK: PricingSpec = { model: 'bundle', blockSize: 5, blockPrice: 30, callsRemaining: 0 };

let storage: Storage;
beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    registerPaymentHandler(testMoneyPaymentHandler());
    const at = '2026-12-01T00:00:00Z';
    for (const name of ['bob', 'sally']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
        await storage.creditBalance(`${name}@${NODE}`, 1000);
    }
});
afterEach(() => { resetPaymentHandlers(); });

const accept = async (pricing: PricingSpec, unit: 'money' | 'morsels', capUnits: number | null = null, provider = SELLER) => createEntitlement(storage, {
    consumerGaii: BUYER, providerGhii: provider, ext: 'paidext', action: 'run', unit, currency: unit === 'money' ? 'EUR' : null,
    pricePerCall: 30, pricing, capUnits, tollMorsels: 0, rakePercent: 0, contractRef: 'offering:off-1', createdBy: 'bob',
    carrySpend: await readContractForCall(storage, BUYER, 'paidext', 'run'),
});
const stored = async () => (await readContractForCall(storage, BUYER, 'paidext', 'run'))!;
const call = () => authoriseMeteredCall({ config, storage, caller: BUYER, product: { ext: 'paidext', action: 'run', label: 'paidext/run', providerOwner: 'sally' } });
type Settled = Extract<MeteredOutcome, { kind: 'settled' }>;
const settled = async (): Promise<Settled> => {
    const out = await call();
    expect(out.kind, JSON.stringify(out)).toBe('settled');
    return out as Settled;
};
/** What the buyer is out of, on the rail the contract is on: charged less refunded. */
const paidBy = async (unit: 'money' | 'morsels'): Promise<number> => {
    if (unit === 'morsels') return 1000 - Number((await storage.getGHII(BUYER))?.morselBalance);
    return (await readLedger(storage, config, { instrument: BUYER })).instruments.reduce((n, r) => n + r.charged - r.refunded, 0);
};

for (const unit of ['money', 'morsels'] as const) {
    describe(`the ${unit} rail`, () => {
        for (const [what, plan] of [['a month', MONTH], ['a block', BLOCK]] as const) {
            it(`${what}: the call that paid for it fails, so the price goes back and it ends; the next call pays`, async () => {
                await accept(plan, unit);
                const first = await settled();
                expect(first.charged).toBe(30);
                await first.refund();
                expect((await stored()).budget).toMatchObject({ spentUnits: 0, calls: 0 });
                expect(await paidBy(unit)).toBe(0);
                const next = await settled();
                expect(next.charged, 'the next call pays for the term again').toBe(30);
                expect((await stored()).budget).toMatchObject({ spentUnits: 30, calls: 1 });
                expect((await settled()).charged, 'and the calls after it are inside it').toBe(0);
                expect(await paidBy(unit)).toBe(30);
            });

            it(`${what}: a call inside it fails, nothing is refunded and the call does not count`, async () => {
                await accept(plan, unit);
                await settled();
                const before = await stored();
                const inside = await settled();
                expect(inside.charged).toBe(0);
                await inside.refund();
                const after = await stored();
                expect(after.budget).toEqual(before.budget);
                expect(after.pricing).toEqual(before.pricing);
                expect((await settled()).charged).toBe(0);
                expect(await paidBy(unit)).toBe(30);
            });

            it(`${what}: other calls use it when the one that paid for it fails: it stays open and stays paid`, async () => {
                await accept(plan, unit);
                const opener = await settled();
                expect((await settled()).charged).toBe(0);
                await opener.refund();
                expect((await stored()).budget).toMatchObject({ spentUnits: 30, calls: 1 });
                expect(await paidBy(unit)).toBe(30);
                expect((await settled()).charged, 'still inside the paid term').toBe(0);
            });
        }
        it('a price per call goes back with the call, also twice asked', async () => {
            await accept({ model: 'per_call' }, unit);
            const out = await settled();
            await out.refund();
            await out.refund();
            expect((await stored()).budget).toMatchObject({ spentUnits: 0, calls: 0 });
            expect(await paidBy(unit)).toBe(0);
        });
    });
}

describe('accepting the plan again', () => {
    it('keeps the paid month, its end and the calls counted in it', async () => {
        await accept(MONTH, 'money', 100);
        await settled();
        const paid = await stored();
        const again = await accept(MONTH, 'money', 500);
        expect(again.pricing).toEqual(paid.pricing);
        expect(again.budget).toEqual({ capUnits: 500, spentUnits: 30, calls: 1 });
        expect((await settled()).charged).toBe(0);
    });
    it('keeps the calls left in a paid block, also after the buyer had ended the contract', async () => {
        await accept(BLOCK, 'money');
        await settled();
        await storage.setMemory({ ...(await storage.listAllMemory({ prefix: 'entitlement.' })).items[0], value: { ...(await stored()), state: 'revoked' } });
        expect((await accept(BLOCK, 'money')).pricing).toMatchObject({ callsRemaining: 4 });
        expect((await settled()).charged).toBe(0);
    });
    it('another plan starts anew and says what was given up', async () => {
        await accept(BLOCK, 'money');
        await settled();
        const other = await accept({ ...MONTH, periodPrice: 50 } as PricingSpec, 'money');
        expect(other.droppedPaid).toEqual({ model: 'bundle', callsRemaining: 4 });
        expect((await settled()).charged).toBe(50);
    });
    it('of another seller is a new contract: its own meter, nothing carried', async () => {
        await accept(BLOCK, 'money', null, `mallory@${NODE}`);
        await accept(BLOCK, 'money');
        expect((await stored()).budget).toEqual({ capUnits: null, spentUnits: 0, calls: 0 });
        expect((await settled()).charged).toBe(30);
    });
});

describe('a budget', () => {
    it('that the price of the month reaches stops the next month, not the calls of this one', async () => {
        await accept(MONTH, 'money', 30);
        await settled();
        expect((await settled()).charged).toBe(0);
        const c = await stored();
        await storage.setMemory({ ...(await storage.listAllMemory({ prefix: 'entitlement.' })).items[0], value: { ...c, pricing: { ...c.pricing, validUntil: '2026-12-01T00:00:00.000Z' } } });
        expect((await call()).kind).toBe('refused_budget');
    });
});
