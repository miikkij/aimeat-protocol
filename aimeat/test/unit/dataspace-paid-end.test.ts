/**
 * @file test/unit/dataspace-paid-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A priced data space agreement that ends before the buyer has used it, on SQLite and PostgreSQL
 *   (Jouni, 2026-12-24): the buyer ends it before it is final and has read nothing, so the sale and the
 *   operator's fee leave the books; the provider ends it, so the unused part is recorded and told to the buyer;
 *   its payment goes back in full, so it ends and nothing is owed. Beside each: what stays as it was.
 * @usage
 *   cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/dataspace-paid-end.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/dataspace-paid-end.test.ts
 * @version-history
 *   2026-12-25 — The seller has an account, as on a node. No assertion changed.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sent: Array<Record<string, unknown>> = [];
vi.mock('../../src/services/dataspace/internal/callbacks.js', async (orig) => ({
    ...(await orig<typeof import('../../src/services/dataspace/internal/callbacks.js')>()),
    sendCallback: vi.fn(async (_c: unknown, _to: unknown, _url: string, body: Record<string, unknown>) => { sent.push(body); return { ok: true }; }),
    // A callback that would start a timer is run at once; the finalise step is called by the test itself.
    later: (job: () => unknown) => { if (/sendTermination|sendEnd/.test(String(job))) void job(); },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { invoicePaymentHandler } from '../../src/commerce/invoice-handler.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { sumPlatformFees } from '../../src/commerce/platform-fee.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { PER_MONTH_SECONDS } from '../../src/services/exchange/datapackage.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { standingAccount } from '../helpers/standing-account.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { logPartyRead } from '../../src/services/parties/activity.js';
import { datasetIdOf, newProcessHex, offerIdOf, type NegotiationRecord } from '../../src/services/dataspace-record/contract.js';
import { changeNegotiation, readNegotiation } from '../../src/services/dataspace/internal/store.js';
import { requestNegotiation, terminateNegotiation, verifyAgreement } from '../../src/services/dataspace/negotiation.js';
import { providerFinalize } from '../../src/services/dataspace/internal/steps.js';
import { approveNegotiation, declineNegotiation, getOwnerNegotiation } from '../../src/services/dataspace/owner.js';
import { dataspacePartyName } from '../../src/services/dataspace/internal/participant.js';
import { PER_READ_BLOCK } from '../../src/services/dataspace/internal/policy.js';
import { stripeWebhook } from '../helpers/stripe-webhook.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('dataspace-paid-end');
const PG_URL = process.env.DATABASE_URL ?? '';
const PAID = 'paid';
const BOB = { id: 'did:web:bob.example', method: 'dcp' as const };
/** 5 EUR a month; 0.001 EUR a read. */
const MONTH_PRICE = 5_000_000;
const READ_PRICE = 1_000;
const backends = new Map<string, Storage>();
beforeAll(async () => {
    registerPaymentHandler(invoicePaymentHandler());
    backends.set('sqlite', new SqliteStorage(':memory:') as unknown as Storage);
    if (PG_URL) backends.set('postgres-kysely', await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }));
}, 60_000);
afterAll(async () => { for (const s of backends.values()) await (s as unknown as { close?: () => unknown }).close?.(); });

describe.each(['sqlite', ...(PG_URL ? ['postgres-kysely'] : [])])('on %s', (backend) => {
    let storage: Storage, config: AimeatConfig, node: string, name: string, ghii: string, ext: string;
    let hook: Awaited<ReturnType<typeof stripeWebhook>>;
    const deps = () => ({ storage, config });
    const owner = () => ({ deps: deps(), caller: callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, node, storage) });
    const hexOf = (pid: string) => pid.slice(pid.lastIndexOf(':') + 1);
    const rec = async (pid: string) => (await readNegotiation(storage, ghii, hexOf(pid)))!;
    const contract = () => readContractForCall(storage, partyRefOf(name, dataspacePartyName(BOB.id), node), ext, 'read');
    /** Cents of income less cents of expense in the seller's books. */
    const net = async () => (await storage.listVouchers({ ownerGhii: ghii })).reduce((sum, v) => sum + (v.direction === 'income' ? 1 : v.direction === 'expense' ? -1 : 0) * v.amountMinor, 0);
    const fees = async () => sumPlatformFees((await storage.listAllMemoryByKeyShape('commerce.platform-fee.', ''))
        .filter(r => (r.value as { sellerGhii?: string }).sellerGhii === ghii)).EUR ?? 0;
    const owed = async () => (await storage.listAllMemoryByKeyShape('commerce.undelivered.', '')).filter(r => r.ownerGaii === ghii).map(r => r.value as Record<string, any>);
    const msg = (type: string, n: NegotiationRecord, more: Record<string, unknown> = {}) => ({ '@context': [], '@type': type, providerPid: n.providerPid, consumerPid: n.consumerPid, ...more });

    async function agreed(): Promise<NegotiationRecord> {
        const out = await requestNegotiation(deps(), BOB, {
            '@context': [], '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:${randomUUID()}`, callbackAddress: 'https://bob.example/cb',
            offer: { '@id': offerIdOf(name, PAID, 'exchange', `off-${name}`), target: datasetIdOf(name, PAID) },
        });
        expect(out.status, JSON.stringify(out.body)).toBe(201);
        const pid = String(out.body.providerPid);
        const yes = await approveNegotiation(owner(), pid);
        expect(yes.ok, JSON.stringify(yes)).toBe(true);
        return rec(pid);
    }
    async function final(): Promise<NegotiationRecord> {
        const n = await agreed();
        expect((await verifyAgreement(deps(), BOB, n.providerPid, msg('ContractAgreementVerificationMessage', n))).status).toBe(200);
        await providerFinalize(deps(), n);
        const done = await rec(n.providerPid);
        expect(done.state).toBe('FINALIZED');
        return done;
    }
    const terminate = (n: NegotiationRecord) => terminateNegotiation(deps(), BOB, n.providerPid, msg('ContractNegotiationTerminationMessage', n, { reason: ['Changed our mind.'] }));
    const readRow = (n: NegotiationRecord, more: Record<string, unknown> = {}) => logPartyRead(storage, ghii, {
        at: new Date().toISOString(), share: n.materialised!.shareId, party: n.materialised!.partyName, uid: n.materialised!.partyUid, what: `${PAID}/items`, rows: 1, verdict: 'served', ...more,
    });
    const view = async (pid: string) => { const out = await getOwnerNegotiation(owner(), pid); if (!out.ok) throw new Error(out.message); return out.data.negotiation as Record<string, any>; };
    async function list(model: 'per_month' | 'per_read'): Promise<void> {
        const price = model === 'per_month' ? MONTH_PRICE : READ_PRICE;
        await putOffering(storage, {
            offeringId: `off-${name}`, providerGhii: ghii, providerOwner: name, kind: 'datapackage', ext, action: 'read',
            surface: { kind: 'datapackage', ownerName: name, packageName: PAID, ifaceVersion: 1, model },
            title: 'Paid', description: 'A paid table', unit: 'money', basePrice: price, currency: 'EUR', state: 'listed',
            plans: model === 'per_month' ? [{ id: 'per_month', model: 'subscription', periodSeconds: PER_MONTH_SECONDS, periodPrice: price, callsPerWindow: 30, windowSeconds: 60 }] : [],
        } as unknown as Offering);
    }

    beforeEach(async () => {
        storage = backends.get(backend)!;
        sent.length = 0;
        node = `unit-${newProcessHex().slice(0, 8)}`;
        name = `alice${newProcessHex().slice(0, 6)}`;
        ghii = `${name}@${node}`;
        ext = `datapkg:${name}/${PAID}`;
        config = { ...loadConfig().config, nodeId: node, baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '', commerceFeePercent: 10 };
        await standingAccount(storage, name);
        const published = await publishPackage(deps(), ghii, {
            name: PAID, changes: 'First.', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1 }], schema: 'infer' }],
        } as Parameters<typeof publishPackage>[2], { gaii: ghii, kind: 'manual' });
        expect(published.ok, JSON.stringify(published)).toBe(true);
        await list('per_month');
        hook = await stripeWebhook(storage, config, name);
    });
    afterEach(() => hook.close());

    describe('the buyer ends it before it is final', () => {
        it('and has read nothing: the sale and the fee are cancelled, and the owner reads it', async () => {
            const n = await agreed();
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 500, fees: 500_000 });
            expect((await terminate(n)).status).toBe(200);
            expect({ net: await net(), fees: await fees(), owed: await owed() }).toEqual({ net: 0, fees: 0, owed: [] });
            expect((await view(n.providerPid)).sale).toMatchObject({ status: 'cancelled', amount: MONTH_PRICE, currency: 'EUR' });
        });

        it('and only its description was read: the sale is cancelled too', async () => {
            const n = await agreed();
            readRow(n, { what: `${PAID}/descriptor`, rows: undefined });
            await terminate(n);
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 0, fees: 0 });
        });

        it('and had read a row: the sale and the fee stay', async () => {
            const n = await agreed();
            readRow(n);
            await terminate(n);
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 500, fees: 500_000 });
            expect((await view(n.providerPid)).sale).toMatchObject({ status: 'booked' });
        });

        it('while the booking stopped half-way: the owner\'s next read finishes it', async () => {
            const n = await agreed();
            await changeNegotiation(storage, ghii, hexOf(n.providerPid), cur => ({ ...cur, saleBookedAt: undefined, saleBooking: { claim: 'stopped', at: new Date().toISOString() } }));
            await terminate(n);
            expect(await fees(), 'the booker takes it back').toBe(500_000);
            await changeNegotiation(storage, ghii, hexOf(n.providerPid), cur => ({ ...cur, saleBooking: { claim: 'stopped', at: new Date(Date.now() - 180_000).toISOString() } }));
            expect((await view(n.providerPid)).sale).toMatchObject({ status: 'cancelled' });
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 0, fees: 0 });
        });
    });

    describe('the provider ends it in the paid time', () => {
        it('the unused part is recorded for the seller, and the answer says it', async () => {
            const n = await final();
            const out = await declineNegotiation(owner(), n.providerPid, 'We stop this feed.');
            expect(out.ok, JSON.stringify(out)).toBe(true);
            const rows = out.ok ? out.data.paid_contracts as Array<Record<string, any>> : [];
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ currency: 'EUR', left: { model: 'subscription' } });
            // Moments of a month were used.
            expect(Math.round(rows[0]!.amount / 10_000)).toBe(500);
            const records = await owed();
            expect(records).toHaveLength(1);
            expect(records[0]).toMatchObject({ status: 'open', endedBy: 'agreement_ended', agreementId: n.agreementId, seller: ghii, currency: 'EUR' });
            // The sale happened: the seller returns the unused part, and the books stay.
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 500, fees: 500_000 });
        });

        it('of a block of reads, what was not read is owed, and what was read is not', async () => {
            await list('per_read');
            const n = await final();
            const held = (await contract())!;
            await storage.transaction(async () => {
                const { changeEntitlement } = await import('../../src/services/metered/entitlements.js');
                await changeEntitlement(storage, { consumerGaii: held.consumerGaii, ext, action: 'read' }, cur => (cur?.pricing?.model === 'bundle'
                    ? { ...cur, pricing: { ...cur.pricing, callsRemaining: cur.pricing.callsRemaining - 400 } } : null));
            });
            const out = await declineNegotiation(owner(), n.providerPid);
            expect(out.ok && out.data.paid_contracts).toMatchObject([{ left: { model: 'bundle', callsRemaining: PER_READ_BLOCK - 400 }, amount: READ_PRICE * (PER_READ_BLOCK - 400), currency: 'EUR' }]);
        });

        it('with two agreements, each end records its own part once', async () => {
            const [one, two] = [await final(), await final()];
            for (const n of [one, two]) {
                const out = await declineNegotiation(owner(), n.providerPid);
                expect(out.ok && Math.round((out.data.paid_contracts as Array<{ amount: number }>)[0]!.amount / 10_000)).toBe(500);
            }
            expect((await owed()).map(r => r.agreementId).sort()).toEqual([one.agreementId, two.agreementId].sort());
        });

        it('before it was final: the message to the buyer says what is owed', async () => {
            const n = await agreed();
            await declineNegotiation(owner(), n.providerPid, 'We stop this feed.');
            const said = sent.filter(m => m['@type'] === 'ContractNegotiationTerminationMessage').map(m => String(m.reason));
            expect(said.join()).toContain('We stop this feed. The buyer had not used all of what was paid: the period that is paid until');
            expect(await owed()).toHaveLength(1);
        });

        it('a request that was never agreed owes nothing', async () => {
            const n = await agreed();
            await changeNegotiation(storage, ghii, hexOf(n.providerPid), cur => ({ ...cur, sale: undefined, saleBookedAt: undefined, priced: undefined }));
            const out = await declineNegotiation(owner(), n.providerPid);
            expect(out.ok && out.data.paid_contracts).toEqual([]);
            expect(await owed()).toEqual([]);
        });
    });

    describe('its payment goes back', () => {
        const pay = (n: NegotiationRecord, amount = 500, id = 'pi_dsp') => hook.deliver('payment_intent.succeeded', {
            id, amount_received: amount, currency: 'eur', metadata: { aimeat_reference: n.agreementId },
        });
        const refund = (whole = true, metadata: Record<string, unknown> = {}) => hook.deliver('charge.refunded', {
            id: 'ch_dsp', payment_intent: 'pi_dsp', amount: 500, amount_captured: 500, amount_refunded: whole ? 500 : 200, refunded: whole, currency: 'eur', metadata,
        });

        it('in full: the agreement ends, the fee is taken back, and nothing is owed', async () => {
            const n = await final();
            expect((await pay(n)).data).toMatchObject({ action: 'agreement_payment_linked' });
            expect(await net(), 'the sale is income once').toBe(500);
            const back = await refund();
            expect(back.status, JSON.stringify(back.data)).toBe(200);
            expect(String(back.data.detail)).toContain('data space agreements ended: 1');
            const after = await rec(n.providerPid);
            expect(after.agreementEndedAt).toBeTruthy();
            expect((await contract())?.state).toBe('revoked');
            expect({ net: await net(), fees: await fees(), owed: await owed() }).toEqual({ net: 0, fees: 0, owed: [] });
            expect((await view(n.providerPid)).sale).toMatchObject({ status: 'returned', payment: 'pi_dsp' });
            // Stripe reports the same refund again.
            await refund();
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 0, fees: 0 });
        });

        it('in full after the provider had ended it: the record of the unused part is settled', async () => {
            const n = await final();
            await pay(n);
            await declineNegotiation(owner(), n.providerPid);
            expect((await owed())[0]).toMatchObject({ status: 'open' });
            await refund();
            expect((await owed())[0]).toMatchObject({ status: 'returned' });
            expect(await fees()).toBe(0);
        });

        it('in full, and the payment itself was never reported: the refund names the agreement', async () => {
            const n = await final();
            expect((await refund(true, { aimeat_reference: n.agreementId })).status).toBe(200);
            expect((await rec(n.providerPid)).agreementEndedAt).toBeTruthy();
            expect({ net: await net(), fees: await fees() }).toEqual({ net: 0, fees: 0 });
        });

        it('in part: the agreement stands', async () => {
            const n = await final();
            await pay(n);
            await refund(false);
            expect((await rec(n.providerPid)).agreementEndedAt).toBeUndefined();
            expect((await contract())?.state).toBe('active');
        });

        it('a payment of another sum is not its payment: it is income of its own, and its refund ends nothing', async () => {
            const n = await final();
            expect((await pay(n, 400)).data).toMatchObject({ action: 'charge_booked' });
            await refund();
            expect((await rec(n.providerPid)).agreementEndedAt).toBeUndefined();
        });
    });
});
