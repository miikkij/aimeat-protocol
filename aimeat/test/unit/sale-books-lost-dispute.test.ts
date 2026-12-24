/**
 * @file test/unit/sale-books-lost-dispute.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a chargeback the seller loses takes out of the books of a sale: the operator's fee and
 *   the shares not yet released go back by the disputed amount, once, and a refund and a chargeback of one
 *   payment are counted together and booked separately. Stripe leaves a lost chargeback out of what a charge
 *   has refunded. Real SQLite, the node's own checkout and webhook route; Stripe is test/helpers/fake-stripe.ts.
 *   Which purchases end is in stripe-webhook-lost-dispute.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sale-books-lost-dispute.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, coherence C1).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB, CAROL, DAVE, noticesOf } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { putApproval, releaseBeneficiaryShare } = await import('../../src/commerce/beneficiary-release.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');

const EUR = 1_000_000;
let shop: Awaited<ReturnType<typeof membershipShop>>;
let payment: string;

beforeEach(async () => {
  resetVatSeedCache();
  stripe.reset();
  shop = await membershipShop(stripe);
  registerSellableResolver({
    kind: 'app-tool',
    async resolve(_storage, _config, ref) {
      return {
        kind: 'app-tool', agentGaii: ALICE, agentName: String(ref.app), offerId: 'lookup', title: 'Lookup',
        sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 10 * EUR, tollMorsels: 0, psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined,
        async fulfill() { return { result: {} }; },
      };
    },
  });
  await putSplit(shop.storage, { providerGhii: ALICE, ext: 'apptool:alice/news', action: 'lookup', poolPercent: 20, beneficiaries: [{ ghii: DAVE, weight: 1, note: '' }], createdBy: ALICE });
  // Bob pays 10 EUR: the fee is 1 EUR and dave's share 1.80 EUR.
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'app-tool', app: 'news' }] as never });
  await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
  payment = [...stripe.intents.keys()].at(-1)!;
});

async function report(type: string, object: Record<string, unknown>, id: string, livemode?: boolean) {
  const hook = await stripeWebhook(shop.storage, shop.config, 'alice');
  try { return await hook.deliver(type, object, id, livemode); } finally { await hook.close(); }
}
const lost = (cents: number, id: string, livemode?: boolean) =>
  report('charge.dispute.closed', { object: 'dispute', id: `dp_${id}`, charge: 'ch_1', payment_intent: payment, amount: cents, currency: 'eur', status: 'lost' }, id, livemode);
const refunded = (cents: number, id: string) =>
  report('charge.refunded', { id: 'ch_1', payment_intent: payment, amount: 1000, amount_captured: 1000, amount_refunded: cents, refunded: cents >= 1000, currency: 'eur' }, id);
const fee = () => shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
const share = async () => (await listBeneficiaryEntries(shop.storage, DAVE)).map(e => [e.amount, e.status]);
const expenses = async () => (await shop.storage.listVouchers({ ownerGhii: ALICE })).filter(v => v.direction === 'expense').map(v => v.amountMinor).sort((a, b) => a - b);

describe('a chargeback the seller lost', () => {
  it('ATTACK: a part takes its part of the fee and of the share, and the same report again takes nothing', async () => {
    expect((await fee())?.fee).toBe(1 * EUR);
    for (let i = 0; i < 2; i++) {
      expect((await lost(500, 'evt_part')).data.action).toBe('dispute_lost');
      expect((await fee())?.fee).toBe(500_000);
      expect(await share()).toEqual([[900_000, 'accrued']]);
      expect(await expenses()).toEqual([500]);
    }
  });

  it('ATTACK: the whole payment gives the whole fee and share back', async () => {
    await lost(1000, 'evt_whole');
    expect((await fee())?.reversedAt).toEqual(expect.any(String));
    expect(await share()).toEqual([[1_800_000, 'reversed']]);
    expect(await expenses()).toEqual([1000]);
  });

  it('ATTACK: a refund and a chargeback of one payment are counted together, in either order', async () => {
    await refunded(250, 'evt_refund_1');
    await lost(250, 'evt_dispute');
    expect((await fee())?.fee).toBe(500_000);
    expect(await share()).toEqual([[900_000, 'accrued']]);
    // Stripe's total names the refunds only: 4 EUR of them now, 1.50 EUR more than before.
    await refunded(400, 'evt_refund_2');
    expect((await fee())?.fee).toBe(350_000);
    expect(await share()).toEqual([[630_000, 'accrued']]);
    expect(await expenses()).toEqual([150, 250, 250]);
    // Every report once more, the oldest last: the books stay as they are.
    await refunded(400, 'evt_refund_2');
    await lost(250, 'evt_dispute');
    await refunded(250, 'evt_refund_1');
    expect((await fee())?.fee).toBe(350_000);
    expect(await expenses()).toEqual([150, 250, 250]);
  });

  it('a released share stays with the beneficiary, and the seller is told of it once', async () => {
    await putApproval(shop.storage, { ghii: DAVE, state: 'verified', method: 'contract-on-file', verifiedBy: CAROL });
    expect(await releaseBeneficiaryShare(shop.storage, shop.config, { providerGhii: ALICE, beneficiaryGhii: DAVE, trackingCode: `chk_${payment}_lookup` })).toMatchObject({ ok: true });
    await lost(1000, 'evt_released');
    await lost(1000, 'evt_released');
    expect(await share()).toEqual([[1_800_000, 'released']]);
    expect((await noticesOf(shop.storage, ALICE)).filter(t => t === 'refund_shares_kept')).toHaveLength(1);
  });

  it('a chargeback of Stripe\'s test mode books no money', async () => {
    expect((await lost(1000, 'evt_test', false)).data).toMatchObject({ action: 'dispute_lost' });
    expect(await expenses()).toEqual([]);
  });

  it('USE KEPT: another seller\'s chargeback naming the payment takes nothing', async () => {
    const hook = await stripeWebhook(shop.storage, shop.config, 'dave');
    try {
      await hook.deliver('charge.dispute.closed', { id: 'dp_x', charge: 'ch_1', payment_intent: payment, amount: 1000, currency: 'eur', status: 'lost' });
    } finally { await hook.close(); }
    expect((await fee())?.fee).toBe(1 * EUR);
    expect(await share()).toEqual([[1_800_000, 'accrued']]);
  });
});
