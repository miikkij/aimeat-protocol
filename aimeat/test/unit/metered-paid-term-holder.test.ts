/**
 * @file test/unit/metered-paid-term-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A paid period or block belongs to the two accounts that made the contract and to the money
 *   that paid for it: a new account of an erased one's name holds none of it, a change of a contract's terms
 *   does not take it, and an app's ceiling counts its price for as long as the price stays paid.
 * @structure a name used again · a change of terms beside a paid call · an app's ceiling
 * @usage cd aimeat && pnpm exec vitest run test/unit/metered-paid-term-holder.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover run on security review portion 36).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { authoriseMeteredCall, type MeteredCallArgs, type MeteredOutcome } from '../../src/services/metered/access.js';
import { createEntitlement, entitlementKey, readContractForCall, type PricingSpec } from '../../src/services/metered/entitlements.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { newProposalId, supersedeWithProposal } from '../../src/services/exchange/proposals.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { testMoneyPaymentHandler } from '../../src/commerce/test-money-handler.js';
import { readLedger } from '../../src/commerce/test-money-ledger.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('metered-paid-term-holder');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const config = {
    nodeId: NODE, baseUrl: 'https://node.test', burnRate: 0, marketplaceFeeMode: 'burn', pacingTollDefault: 0, extensionMaxDebitPerCall: 1000, commerceFeePercent: 0,
} as unknown as AimeatConfig;
const MONTH: PricingSpec = {
    model: 'subscription', periodSeconds: 2_592_000, periodPrice: 30, callsPerWindow: 100, windowSeconds: 3600,
    validUntil: '1970-01-01T00:00:00.000Z', windowStart: '1970-01-01T00:00:00.000Z', windowCount: 0,
};

let storage: Storage;
let bob = '', sally = '', BUYER = '', SELLER = '';
afterEach(() => { resetPaymentHandlers(); });

const account = async (name: string): Promise<void> => {
    const at = '2026-12-01T00:00:00Z';
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    await storage.creditBalance(`${name}@${NODE}`, 1000);
};
const accept = async (unit: 'money' | 'morsels' = 'money') => createEntitlement(storage, {
    consumerGaii: BUYER, providerGhii: SELLER, ext: 'paidext', action: 'run', unit, currency: unit === 'money' ? 'EUR' : null, pricePerCall: 30,
    pricing: MONTH, capUnits: null, tollMorsels: 0, rakePercent: 0, contractRef: 'offering:off-1', createdBy: bob,
    carrySpend: await readContractForCall(storage, BUYER, 'paidext', 'run'),
});
const call = async (session: MeteredCallArgs['session'] = null) => {
    const out: MeteredOutcome = await authoriseMeteredCall({ config, storage, caller: BUYER, session, product: { ext: 'paidext', action: 'run', label: 'paidext/run', providerOwner: sally } });
    expect(out.kind, JSON.stringify(out)).toBe('settled');
    return out as Extract<MeteredOutcome, { kind: 'settled' }>;
};
const booked = async () => (await readLedger(storage, config, { instrument: BUYER })).instruments.reduce((n, r) => n + r.charged - r.refunded, 0);

describe.each(names)('on %s', (backend) => {
    beforeEach(async () => {
        storage = storageOf(backend);
        const tag = randomUUID().slice(0, 8);
        [bob, sally] = [`bob${tag}`, `sally${tag}`];
        [BUYER, SELLER] = [`${bob}@${NODE}`, `${sally}@${NODE}`];
        registerPaymentHandler(testMoneyPaymentHandler());
        for (const name of [bob, sally]) await account(name);
    });

    for (const who of ['seller', 'buyer'] as const) {
        it(`a new account of an erased ${who}'s name starts with nothing paid: its first call pays for the month`, async () => {
            await accept();
            expect((await call()).charged).toBe(30);
            // The account is erased, and another person takes the name that is free again.
            const name = who === 'seller' ? sally : bob;
            await eraseOwner(storage, NODE, name, config);
            expect(await storage.getOwner(name)).toBeNull();
            await account(name);
            await accept();
            expect((await call()).charged).toBe(30);
        });
    }

    it('a change of the budget beside a call that pays for the month keeps the month', async () => {
        await accept();
        // The call is served between the read and the write of the change.
        let served = false;
        const beside = new Proxy(storage, {
            get(target, prop, receiver) {
                const v = Reflect.get(target, prop, receiver) as unknown;
                if (typeof v !== 'function') return v;
                return async (...a: unknown[]) => {
                    const out = await (v as (...x: unknown[]) => Promise<unknown>).apply(target, a);
                    if (prop === 'getMemory' && !served && a[1] === entitlementKey(BUYER, 'paidext', 'run')) { served = true; expect((await call()).charged).toBe(30); }
                    return out;
                };
            },
        });
        const ent = (await readContractForCall(storage, BUYER, 'paidext', 'run'))!;
        await supersedeWithProposal(beside, {
            proposalId: newProposalId(), consumerGaii: BUYER, providerGhii: SELLER, ext: 'paidext', action: 'run', capabilityLabel: 'x',
            proposedByRole: 'consumer', proposerGhii: BUYER, proposerOwner: bob, counterpartyGhii: SELLER, counterpartyOwner: sally,
            newPricePerCall: null, newCapUnits: 900, note: '', currentTerms: { unit: 'money', pricePerCall: ent.pricePerCall, pricingModel: 'subscription', capUnits: null },
            status: 'pending', createdAt: new Date().toISOString(), resolvedAt: null,
        });
        await call();
        expect(await booked(), 'one month, one payment').toBe(30);
    });

    it('an app\'s ceiling counts the price of a month that stays paid after the call that paid for it failed', async () => {
        const appGrantId = randomUUID();
        await storage.createAppGrant({
            grantId: appGrantId, app: `${bob}/shop.html`, appName: 'Shop', appOrigin: 'https://shop.test', owner: bob, gaii: BUYER, scopes: ['contract:spend'],
            spendCapMorsels: 100, spentMorsels: 0, refreshTokenHash: null, revoked: false, createdAt: '2026-12-01T00:00:00Z', lastUsedAt: null,
        } as never);
        const asApp = { roles: ['app'], scopes: ['contract:spend'], appGrantId };
        await accept('morsels');
        const opener = await call(asApp);
        await call(asApp);
        await opener.refund();
        const paid = 1000 - Number((await storage.getGHII(BUYER))?.morselBalance);
        expect(paid, 'the month stays open and paid for').toBe(30);
        expect((await storage.getAppGrant(appGrantId))!.spentMorsels).toBe(paid);
    });
});
