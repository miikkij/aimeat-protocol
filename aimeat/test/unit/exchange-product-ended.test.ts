/**
 * @file test/unit/exchange-product-ended.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A product that ends while a buyer has a paid month or a paid block left
 *   (services/exchange/product-ended.ts), through each code path that ends one: withdrawing a data package,
 *   giving an app to another account, removing an AI function, deleting an outside party, erasing the seller.
 *
 *   Properties: the buyer is told what was left; the seller has one open record of it with its value; nobody is
 *   told twice about one end; a free contract, one with nothing left and the seller's own owe nothing; the
 *   contracts themselves do what they did before (a withdrawn package's stays, the others end).
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-product-ended.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { withdrawPackage } from '../../src/services/datapackage/withdraw.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { endSoldContracts } from '../../src/services/ai-functions/internal/sale.js';
import { TRANSFER_STEPS, type MoveCtx } from '../../src/services/app/transfer/internal/steps.js';
import { deleteParty } from '../../src/services/party-service/service.js';
import { insertParty } from '../../src/services/parties/store.js';
import { sharePatternOf } from '../../src/services/parties/shares.js';
import { partyRefOf, type PartyRecord } from '../../src/services/parties/contract.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createEntitlement, readContractForCall } from '../../src/services/metered/entitlements.js';
import type { PricingSpec } from '../../src/services/metered/internal/entitlement-types.js';

const N = 'unit-ended-001';
const ALICE = `alice@${N}`, BOB = `bob@${N}`, CAROL = `carol@${N}`;
const DAY = 86_400_000;
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false } as AimeatConfig;
const owner = { owner: 'alice', ownerGhii: ALICE, principal: ALICE, visitor: false, anonymous: false, kind: 'owner', inPerson: true, scopes: [], has: () => true, operator: () => false } as never;
let storage: Storage;
let mails: Array<{ to: string; subject: string; body: string }> = [];

const block = (left: number): PricingSpec => ({ model: 'bundle', blockSize: 10, blockPrice: 5_000_000, callsRemaining: left });
const month = (days: number): PricingSpec => ({
    model: 'subscription', periodSeconds: 30 * 86_400, periodPrice: 6_000_000, callsPerWindow: 60, windowSeconds: 60,
    validUntil: new Date(Date.now() + days * DAY).toISOString(), windowStart: new Date().toISOString(), windowCount: 0,
});
const sell = (consumerGaii: string, ext: string, action: string, pricing: PricingSpec, over: { unit?: 'money' | 'morsels' } = {}) => createEntitlement(storage, {
    consumerGaii, providerGhii: ALICE, ext, action, capabilityLabel: 'Feed', unit: over.unit ?? 'money', pricePerCall: 500_000,
    currency: 'EUR', pricing, contractRef: 'test', createdBy: consumerGaii,
});
type Owed = Record<string, unknown> & { key: string; version: number };
const records = async (ghii = ALICE): Promise<Owed[]> => (await storage.listMemory(ghii, { prefix: 'commerce.undelivered.' })).map(r => ({ key: r.key, version: r.version, ...(r.value as Record<string, unknown>) }));
const bell = async (ghii: string, type: string) => (await storage.listMemory(ghii, { prefix: 'notif.' })).map(r => r.value as Record<string, unknown> & { i18n?: { key: string; vars: Record<string, string> } }).filter(n => n.type === type);
const party = async (over: Partial<PartyRecord> = {}): Promise<PartyRecord> => {
    const p = { uid: randomUUID(), name: 'dave', displayName: 'Dave Ltd', kind: 'program', status: 'active', createdAt: new Date().toISOString(), createdBy: ALICE, keys: [], failedAttempts: 0, lastSeenAt: null, ...over } as PartyRecord;
    expect(await insertParty(storage, ALICE, p)).toBe('ok');
    return p;
};

beforeEach(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const at = new Date(Date.now() - DAY).toISOString();
    for (const name of ['alice', 'bob', 'carol']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
        await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    }
    mails = [];
    provideNodeService('email', { enabled: true, sendNotification: async (to: string, subject: string, body: string) => { mails.push({ to, subject, body }); return true; } } as never);
});
afterAll(() => { setThisNodeId(null); provideNodeService('email', null as never); });

describe('a withdrawn data package', () => {
    const EXT = 'datapkg:alice/feed';
    const withdraw = (purge = false) => withdrawPackage({ storage, config }, owner, 'alice', 'feed', { purge });
    const publish = () => publishPackage({ storage, config }, ALICE, { name: 'feed', changes: 'v', visibility: 'public', resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] }, { gaii: ALICE, kind: 'manual' });
    beforeEach(async () => { await recordDatapackageAudiencesOnce(storage, { nodeId: N }); expect((await publish()).ok).toBe(true); });

    it('tells a buyer what was left, records it for the owner once, and leaves the contract for a new publish', async () => {
        const ent = await sell(`bot#${BOB}`, EXT, 'read', block(4));
        const out = await withdraw();
        expect(out.ok && out.paidContracts).toEqual([{ entitlement_id: ent.entitlementId, buyer: BOB, product: 'Feed', left: { model: 'bundle', callsRemaining: 4 }, amount: 2_000_000, currency: 'EUR' }]);
        expect(await records()).toMatchObject([{ type: 'aimeat:UnusedPaidContract', status: 'open', buyer: BOB, buyerTold: true, amount: 2_000_000, currency: 'EUR', left: { callsRemaining: 4 } }]);
        const [told] = await bell(BOB, 'product_ended');
        expect(told?.i18n).toEqual({ key: 'product_ended_calls', vars: { product: 'Feed', seller: 'alice', calls: '4' } });
        expect((await bell(ALICE, 'product_owed'))[0]?.i18n).toMatchObject({ key: 'product_owed_calls', vars: { buyer: 'bob', amount: '2.00 EUR' } });
        expect(await readContractForCall(storage, BOB, EXT, 'read')).toMatchObject({ state: 'active', pricing: { callsRemaining: 4 } });

        // The owner settles it, and a withdrawal repeated (now with purge) neither opens it again nor tells again.
        const [rec] = await records();
        const stored = (await storage.getMemory(ALICE, rec!.key))!;
        await storage.setMemory({ ...stored, value: { ...(stored.value as object), status: 'returned' }, version: stored.version + 1 });
        expect((await withdraw(true)).ok).toBe(true);
        expect((await records()).map(r => r.status)).toEqual(['returned']);
        expect(await bell(BOB, 'product_ended')).toHaveLength(1);
        expect(await bell(ALICE, 'product_owed')).toHaveLength(1);
    });

    it('a package published again and withdrawn again is another end, recorded beside the first', async () => {
        await sell(BOB, EXT, 'read', month(15));
        await withdraw();
        const [first] = await records();
        expect(first!.amount as number).toBeGreaterThan(2_990_000);
        expect(first!.amount as number).toBeLessThanOrEqual(3_000_000);
        expect((await publish()).ok).toBe(true);
        await new Promise(r => setTimeout(r, 5));
        await withdraw();
        expect(await records()).toHaveLength(2);
        expect(await bell(BOB, 'product_ended')).toHaveLength(2);
    });

    it('an outside party is told by mail; one with no address is not, and the record says so', async () => {
        await party({ contact: 'dave@example.com' });
        await party({ uid: randomUUID(), name: 'erin', displayName: 'Erin', kind: 'dataspace' });
        await sell(partyRefOf('alice', 'dave', N), EXT, 'read', block(2));
        await sell(partyRefOf('alice', 'erin', N), EXT, 'read', block(3));
        await withdraw();
        const byName = Object.fromEntries((await records()).map(r => [String(r.buyerName), r.buyerTold]));
        expect(byName).toEqual({ 'Dave Ltd': true, Erin: false });
        expect(mails.map(m => m.to)).toEqual(['dave@example.com']);
        expect(mails[0]!.body).toContain('Paid calls you had not used: 2');
    });

    it('a used, a free and a paced contract, the owner\'s own and another package owe nothing', async () => {
        await sell(BOB, EXT, 'read', block(0));
        await sell(CAROL, EXT, 'read', { ...block(5), blockPrice: 0 } as PricingSpec);
        await sell(ALICE, EXT, 'read', block(5));
        await sell(BOB, 'datapkg:alice/other', 'read', block(5));
        await sell(partyRefOf('alice', 'dave', N), EXT, 'read', block(5), { unit: 'morsels' });
        const out = await withdraw();
        expect(out.ok && out.paidContracts).toEqual([]);
        expect(await records()).toEqual([]);
        expect(await bell(BOB, 'product_ended')).toEqual([]);
    });
});

describe('the other ends of a paid product', () => {
    it('an app given to another account: the contract ends, the buyer is told and the former owner has the record', async () => {
        await sell(BOB, 'apptool:alice/shop.html', 'brief', month(10));
        const step = TRANSFER_STEPS.find(s => s.name === 'paid tool contracts')!;
        const ctx = { storage, config, from: { ownerGhii: ALICE, ownerName: 'alice' }, to: { ownerGhii: CAROL, ownerName: 'carol' }, filename: 'shop.html', stableId: 'app_x', choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, by: CAROL, nodeId: N, fromRef: 'alice/shop.html', toRef: 'carol/shop.html', remaining: [] } as MoveCtx;
        expect(await step.run(ctx)).toBe(1);
        expect((await readContractForCall(storage, BOB, 'apptool:alice/shop.html', 'brief'))?.state).toBe('revoked');
        expect(await records()).toMatchObject([{ endedBy: 'app_transferred', buyer: BOB, buyerTold: true, status: 'open' }]);
        expect(await records(CAROL)).toEqual([]);
        expect((await bell(BOB, 'product_ended'))[0]?.i18n?.key).toBe('product_ended_period');
    });

    it('a removed AI function', async () => {
        await sell(BOB, 'aifn:alice/tidy', 'run', block(7));
        expect(await endSoldContracts(storage, ALICE, 'alice', 'tidy')).toBe(1);
        expect(await records()).toMatchObject([{ endedBy: 'removed', left: { callsRemaining: 7 }, amount: 3_500_000 }]);
        expect(await bell(BOB, 'product_ended')).toHaveLength(1);
    });

    it('a deleted outside party', async () => {
        const dave = await party({ contact: 'dave@example.com' });
        const ref = partyRefOf('alice', 'dave', N);
        const ent = await sell(ref, 'datapkg:alice/feed', 'read', block(6));
        await storage.createConsent({
            id: randomUUID(), ownerGaii: ALICE, dataPattern: sharePatternOf('feed'), recipient: ref, purpose: 'Bought', scope: 'local', expires: null, status: 'active',
            grantedAt: new Date().toISOString(), revokedAt: null, metadata: { partyUid: dave.uid, contract: { offeringId: 'o', entitlementId: ent.entitlementId, ifaceVersion: 1 } },
        } as never);
        const out = await deleteParty({ deps: { storage, config }, caller: owner }, 'dave');
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect((await readContractForCall(storage, ref, 'datapkg:alice/feed', 'read'))?.state).toBe('revoked');
        expect(await records()).toMatchObject([{ endedBy: 'party_deleted', buyerName: 'Dave Ltd', buyerTold: true, left: { callsRemaining: 6 } }]);
        expect(mails).toHaveLength(1);
    });

    it('an erased seller: each buyer is told without the deleted name, and the operator gets one message', async () => {
        await storage.createOwner({ name: 'olga', displayName: 'olga', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date(Date.now() - 2 * DAY).toISOString() });
        await storage.createGHII({ ghii: `olga@${N}`, username: 'olga', nodeId: N, ownerName: 'olga', displayName: 'olga', verificationLevel: 0, totpEnabled: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        await sell(BOB, 'alice/tools', 'brief', block(4));
        await sell(CAROL, 'alice/tools', 'brief', month(3));
        const sent: Array<Record<string, unknown>> = [];
        const real = storage.createDirectMessage.bind(storage);
        storage.createDirectMessage = async (m) => { sent.push(m as unknown as Record<string, unknown>); return real(m); };
        await eraseOwner(storage, N, 'alice', config);
        expect((await bell(BOB, 'product_ended')).map(n => n.i18n)).toEqual([{ key: 'product_ended_calls_gone', vars: { product: 'Feed', calls: '4' } }]);
        const carols = await bell(CAROL, 'product_ended');
        expect(carols.map(n => n.i18n?.key)).toEqual(['product_ended_period_gone']);
        expect(JSON.stringify(carols.map(n => [n.title, n.body]))).not.toContain('alice');
        expect(await records()).toEqual([]);
        const toOperator = sent.map(m => JSON.stringify(m)).filter(m => m.includes('A deleted account had sold more than its buyers used'));
        expect(toOperator.length).toBeGreaterThan(0);
        expect(new Set(sent.map(m => m.id)).size, 'one message').toBe(1);
        for (const part of [BOB, CAROL, '2.00 EUR']) expect(toOperator[0]).toContain(part);
    });
});
