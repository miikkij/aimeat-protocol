/**
 * @file test/unit/metered-money-claims-back.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid call that fails gives everything back: the buyer's budget, the seller's claim on the
 *   buyer (the payable book) and the operator's fee. A settlement that fails halfway leaves no claim.
 * @usage cd aimeat && pnpm exec vitest run test/unit/metered-money-claims-back.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-6569f17282).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { authoriseMeteredCall, type MeteredOutcome } from '../../src/services/metered/access.js';
import { createEntitlement, readContractForCall } from '../../src/services/metered/entitlements.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { invoicePaymentHandler } from '../../src/commerce/invoice-handler.js';
import { listPayables } from '../../src/commerce/payable-book.js';
import { sumPlatformFees } from '../../src/commerce/platform-fee.js';

const NODE = 'claims-node';
const BOB = `bob@${NODE}`;
const ALICE = `alice@${NODE}`;
const config = {
    nodeId: NODE, burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 1000, commerceFeePercent: 10, operatorFeeAccount: 'carol',
} as unknown as AimeatConfig;

let storage: Storage;
beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    registerPaymentHandler(invoicePaymentHandler());
    const at = '2026-12-01T00:00:00Z';
    for (const [name, roles] of [['bob', ['owner']], ['alice', ['owner']], ['carol', ['owner', 'operator']]] as const) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt: at });
        await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    }
    await createEntitlement(storage, {
        consumerGaii: BOB, providerGhii: ALICE, ext: 'paidext', action: 'run', unit: 'money', currency: 'EUR', pricePerCall: 1_000_000,
        pricing: { model: 'per_call' }, capUnits: null, tollMorsels: 0, contractRef: 'offering:off-1', createdBy: 'bob', rakePercent: 10,
    });
});
afterEach(() => { vi.restoreAllMocks(); resetPaymentHandlers(); });

type Settled = Extract<MeteredOutcome, { kind: 'settled' }>;
const call = () => authoriseMeteredCall({ config, storage, caller: BOB, product: { ext: 'paidext', action: 'run', label: 'paidext/run', providerOwner: 'alice' } });
const owedToAlice = async () => (await listPayables(storage, ALICE)).reduce((n, e) => n + e.amount, 0);
const operatorFees = async () => sumPlatformFees((await storage.listAllMemory({ prefix: 'commerce.platform-fee.', limit: 100 })).items);
const budget = async () => (await readContractForCall(storage, BOB, 'paidext', 'run'))!.budget;

describe('a paid call', () => {
    it('that fails leaves nothing owed to the seller and no fee for the operator, and the next call is booked', async () => {
        const failed = await call() as Settled;
        expect(failed.kind).toBe('settled');
        expect([await owedToAlice(), await operatorFees()]).toEqual([900_000, { EUR: 100_000 }]);
        await failed.refund();
        await failed.refund();
        expect(await budget()).toMatchObject({ spentUnits: 0, calls: 0 });
        expect([await owedToAlice(), await operatorFees()]).toEqual([0, {}]);
        expect((await call()).kind).toBe('settled');
        expect([await owedToAlice(), await operatorFees()]).toEqual([900_000, { EUR: 100_000 }]);
    });

    it('whose fee cannot be booked is refused, and the seller keeps no claim', async () => {
        const write = storage.setMemory.bind(storage);
        vi.spyOn(storage, 'setMemory').mockImplementation(async (rec) => {
            if (rec.key.startsWith('commerce.platform-fee.')) throw new Error('the disk is full');
            return write(rec);
        });
        expect(await call()).toMatchObject({ kind: 'settlement_failed' });
        expect(await budget()).toMatchObject({ spentUnits: 0, calls: 0 });
        expect([await owedToAlice(), await operatorFees()]).toEqual([0, {}]);
    });
});
