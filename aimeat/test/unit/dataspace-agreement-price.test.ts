/**
 * @file test/unit/dataspace-agreement-price.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The price of a priced Dataspace agreement (services/dataspace/internal/agreement.ts and owner.ts), on an
 *   in-memory SQLite store with the consumer's callback stubbed and the sale booking captured. The seller
 *   changes the listing between the participant's request and the approval.
 *
 *   Properties: the contract and the sale take the price, the currency and the model of the signed request; the
 *   owner's view shows the listing's present price beside it and says that they differ; an unchanged listing
 *   agrees as before; a participant who changes from a paid month to a block of reads gives up the month, and
 *   the owner's view and the contract say so.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataspace-agreement-price.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, coherence C1, C4 and remark 2).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async () => ({ ok: true })),
}));
interface Sale { gross: number; currency: string }
const booked: Sale[] = [];
vi.mock('../../src/services/dataspace/internal/agreement.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/agreement.js')>()),
    bookAgreementSale: vi.fn(async (_deps: unknown, _n: unknown, sale: Sale) => { booked.push(sale); }),
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { PER_MONTH_SECONDS } from '../../src/services/exchange/datapackage.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { standingAccount } from '../helpers/standing-account.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { negotiationPid, newProcessHex, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { createNegotiation } from '../../src/services/dataspace/internal/store.js';
import { approveNegotiation, getOwnerNegotiation, listOwnerNegotiations } from '../../src/services/dataspace/owner.js';
import { dataspacePartyName } from '../../src/services/dataspace/internal/participant.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';

const NODE = 'unit-dspprice-001';
const GHII = `alice@${NODE}`;
const EXT = 'datapkg:alice/feed';
const PARTICIPANT = 'did:web:bob.example';
const REF = partyRefOf('alice', dataspacePartyName(PARTICIPANT), NODE);
let storage: Storage;
let config: AimeatConfig;

type Model = 'per_month' | 'per_read';
const listing = (model: Model, price: number, currency = 'EUR'): Offering => ({
    offeringId: 'off-feed', providerGhii: GHII, providerOwner: 'alice', kind: 'datapackage', ext: EXT, action: 'read',
    surface: { kind: 'datapackage', ownerName: 'alice', packageName: 'feed', ifaceVersion: 1, model },
    title: 'Feed', description: 'A feed', unit: 'money', basePrice: price, currency, state: 'listed',
    plans: model === 'per_month' ? [{ id: 'per_month', model: 'subscription', periodSeconds: PER_MONTH_SECONDS, periodPrice: price, callsPerWindow: 30, windowSeconds: 60 }] : [],
} as unknown as Offering);

async function request(model: Model, amount: number): Promise<string> {
    const hex = newProcessHex();
    const at = new Date().toISOString();
    const n: NegotiationRecord = {
        providerPid: negotiationPid('alice', hex), consumerPid: `urn:uuid:${hex}`, state: 'REQUESTED', ownerGhii: GHII,
        participantId: PARTICIPANT, authMethod: 'static', callbackAddress: 'https://consumer.example/cb',
        datasetId: 'urn:aimeat:dataset:alice:feed', packageName: 'feed', offerId: 'urn:aimeat:offer:alice:feed:exchange',
        offerKind: 'exchange', offer: {}, offerRef: 'off-feed', priced: { amount, currency: 'EUR', model, offeringId: 'off-feed' },
        lastOfferFrom: 'consumer', waitingForOwner: true, history: [], createdAt: at, updatedAt: at,
    };
    expect(await createNegotiation(storage, n, hex)).toBe(true);
    return n.providerPid;
}

const ctx = () => ({
    deps: { storage, config },
    caller: { principal: GHII, owner: 'alice', ownerGhii: GHII, visitor: false, anonymous: false, has: () => true } as unknown as CallerContext,
});
const contract = () => readContractForCall(storage, REF, EXT, 'read');
async function viewOf(pid: string): Promise<Record<string, unknown>> {
    const out = await getOwnerNegotiation(ctx(), pid);
    if (!out.ok) throw new Error(out.message);
    return out.data.negotiation as Record<string, unknown>;
}

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    await standingAccount(storage, 'alice');
    const published = await publishPackage({ storage, config }, GHII, {
        name: 'feed', changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
    } as Parameters<typeof publishPackage>[2], { gaii: GHII, kind: 'manual' });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    booked.length = 0;
});

describe('the price of a signed Dataspace request', () => {
    it('holds when the seller raises the listing before the approval: 5 EUR is sold, not 9', async () => {
        await putOffering(storage, listing('per_month', 5_000_000));
        const pid = await request('per_month', 5_000_000);
        await putOffering(storage, listing('per_month', 9_000_000));

        const before = await viewOf(pid);
        expect(before.price).toMatchObject({ amount: 5_000_000, currency: 'EUR', model: 'per_month' });

        const out = await approveNegotiation(ctx(), pid);
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(booked).toHaveLength(1);
        expect(booked[0]).toMatchObject({ gross: 5_000_000, currency: 'EUR' });
        const ent = await contract();
        expect(ent?.pricePerCall).toBe(5_000_000);
        expect(ent?.pricing).toMatchObject({ model: 'subscription', periodPrice: 5_000_000, callsPerWindow: 30 });
    });

    it('the owner reads the present listing price beside it, in the list and in the one request', async () => {
        await putOffering(storage, listing('per_month', 9_000_000));
        const pid = await request('per_month', 5_000_000);
        const one = await viewOf(pid);
        expect(one.listing_price).toEqual({ amount: 9_000_000, currency: 'EUR', model: 'per_month' });
        expect(one.price_changed).toBe(true);
        const list = await listOwnerNegotiations(ctx(), { waiting: true });
        expect(list.ok && (list.data.negotiations as Array<Record<string, unknown>>)[0]).toMatchObject({ price_changed: true, listing_price: { amount: 9_000_000 } });
    });

    it('a block of reads keeps its signed price, also when the listing changed to a monthly plan', async () => {
        const pid = await request('per_read', 1000);
        await putOffering(storage, listing('per_month', 9_000_000));
        const out = await approveNegotiation(ctx(), pid);
        expect(out.ok, JSON.stringify(out)).toBe(true);
        expect(booked[0]).toMatchObject({ gross: 1000 * PER_READ_BLOCK, currency: 'EUR' });
        expect((await contract())?.pricing).toMatchObject({ model: 'bundle', blockSize: PER_READ_BLOCK, blockPrice: 1000 * PER_READ_BLOCK, callsRemaining: PER_READ_BLOCK });
    });

    it('an unchanged listing agrees as before, and two agreements add up', async () => {
        await putOffering(storage, listing('per_read', 1000));
        for (let i = 0; i < 2; i++) {
            const pid = await request('per_read', 1000);
            expect(await viewOf(pid)).toMatchObject({ price_changed: false });
            expect((await approveNegotiation(ctx(), pid)).ok).toBe(true);
        }
        expect((await contract())?.pricing).toMatchObject({ model: 'bundle', callsRemaining: 2 * PER_READ_BLOCK });
        expect(booked).toHaveLength(2);
    });

    it('a request on the other plan says what the participant gives up, before and after the approval', async () => {
        await putOffering(storage, listing('per_month', 5_000_000));
        expect((await approveNegotiation(ctx(), await request('per_month', 5_000_000))).ok).toBe(true);
        const month = (await contract())!.pricing as { validUntil: string };
        await putOffering(storage, listing('per_read', 1000));
        const pid = await request('per_read', 1000);
        expect((await viewOf(pid)).gives_up).toEqual({ model: 'subscription', valid_until: month.validUntil });
        expect((await approveNegotiation(ctx(), pid)).ok).toBe(true);
        expect((await contract())?.droppedPaid).toEqual({ model: 'subscription', validUntil: month.validUntil });
    });
});
