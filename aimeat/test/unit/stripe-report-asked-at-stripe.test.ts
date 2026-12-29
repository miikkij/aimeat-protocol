/**
 * @file test/unit/stripe-report-asked-at-stripe.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A webhook report of a refund or of a lost chargeback changes the operator's fee, the shares
 *   of others and the buyer's right by what Stripe itself says of the payment. `sign` sends a report the
 *   stand-in of Stripe knows nothing of, `deliver` one that is in its books. Real SQLite, the node's own
 *   checkout and webhook route; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/stripe-report-asked-at-stripe.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, C-4).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
/** What Stripe answers to a read of a payment, in place of its books. */
let answers: { status: number; type: string } | null = null;
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => (answers && url.includes('/payment_intents/')
    ? new Response(JSON.stringify({ error: { type: answers.type, message: 'no' } }), { status: answers.status })
    : stripe.fetch(url, init)),
}));

const { membershipShop, CLUB } = await import('../helpers/membership-shop.js');
const { stripeWebhook } = await import('../helpers/stripe-webhook.js');
const { ALICE, BOB, CAROL, DAVE } = await import('../helpers/checkout-fixture.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
const { bookVoucher } = await import('../../src/services/finance/vouchers.js');
const { putSplit } = await import('../../src/commerce/beneficiary-split.js');
const { listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { recordAuthorRefund } = await import('../../src/commerce/sale-refund-books.js');
const { getPaymentHandler } = await import('../../src/commerce/payment-handlers.js');

const EUR = 1_000_000;
let shop: Awaited<ReturnType<typeof membershipShop>>;
let hook: Awaited<ReturnType<typeof stripeWebhook>>;

beforeEach(async () => {
  resetVatSeedCache();
  stripe.reset();
  answers = null;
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
  hook = await stripeWebhook(shop.storage, shop.config, 'alice');
});
afterEach(() => hook.close());

/** Bob pays 10 EUR: the fee is 1 EUR and dave's share 1.80 EUR. */
async function buy(): Promise<string> {
  const s = await createSession(shop.storage, shop.config, { buyerOwner: 'bob', buyerIdentity: BOB, currency: 'EUR', items: [{ kind: 'app-tool', app: 'news' }] as never });
  await completeSession(shop.storage, shop.config, s, 'com.stripe.spt', 'pm_card');
  return [...stripe.intents.keys()].at(-1)!;
}
/** Bob buys the role `member` for 5 EUR. */
const join = () => shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: false } });

type Report = [type: string, object: Record<string, unknown>];
const refund = (payment: string, cents: number, of = 1000): Report =>
  ['charge.refunded', { id: 'ch_1', payment_intent: payment, amount: of, amount_captured: of, amount_refunded: cents, refunded: cents >= of, currency: 'eur', description: 'AIMEAT checkout cs_1' }];
const chargeback = (payment: string, cents: number): Report =>
  ['charge.dispute.closed', { object: 'dispute', id: 'dp_1', charge: 'ch_1', payment_intent: payment, amount: cents, currency: 'eur', status: 'lost' }];

const state = async (payment: string) => {
  const fee = await shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
  const [share] = await listBeneficiaryEntries(shop.storage, DAVE);
  return { fee: fee?.reversedAt ? null : fee?.fee, share: share?.status === 'reversed' ? null : share?.amount };
};
const WHOLE = { fee: 1 * EUR, share: 1_800_000 };
const expenses = async () => (await shop.storage.listVouchers({ ownerGhii: ALICE })).filter(v => v.direction === 'expense').map(v => v.amountMinor).sort((a, b) => a - b);
const member = async () => (await shop.row('bob'))?.role ?? null;

describe('a report that Stripe\'s own answer does not hold up', () => {
  it.each([['a full refund', refund, 1000], ['a part refund', refund, 400], ['a lost chargeback', chargeback, 1000]] as const)('ATTACK: %s of a payment that is still held takes no fee and no share, and the seller\'s voucher follows the report', async (_what, report, cents) => {
    const payment = await buy();
    expect((await hook.sign(...report(payment, cents))).status).toBe(200);
    expect(await state(payment)).toEqual(WHOLE);
    expect(await expenses()).toEqual([cents]);
  });

  it.each([['a full refund', (p: string) => refund(p, 500, 500)], ['a lost chargeback', (p: string) => chargeback(p, 500)]] as const)('ATTACK: %s of a payment that is still held leaves the buyer the membership', async (_what, report) => {
    const payment = await join();
    expect(await member()).toBe('member');
    expect((await hook.sign(...report(payment))).status).toBe(200);
    expect(await member()).toBe('member');
  });

  it('ATTACK: a report of more than went back takes the part Stripe names, also when the small refund comes later', async () => {
    const payment = await buy();
    await hook.sign(...refund(payment, 1000));
    await hook.deliver(...refund(payment, 100));
    expect(await state(payment)).toEqual({ fee: 900_000, share: 1_620_000 });
    await hook.sign(...refund(payment, 1000));
    await hook.sign(...chargeback(payment, 900));
    expect(await state(payment)).toEqual({ fee: 900_000, share: 1_620_000 });
  });

  it('ATTACK: two reports of one lost chargeback under two event ids count once', async () => {
    const payment = await buy();
    await hook.deliver(...chargeback(payment, 250));
    await hook.sign(...chargeback(payment, 250), 'evt_second_name');
    expect(await state(payment)).toEqual({ fee: 750_000, share: 1_350_000 });
  });

  it('ATTACK: a refund the seller makes here takes its own part, whatever the seller\'s vouchers say', async () => {
    const payment = await buy();
    await bookVoucher(shop.storage, ALICE, {
      date: new Date().toISOString().slice(0, 10), description: 'Refund', direction: 'expense', source: 'manual', amountMinor: 800, currency: 'EUR', trackingCode: payment,
    } as never);
    stripe.refundByHand(payment, 100);
    await recordAuthorRefund(shop.storage, shop.config, {
      handler: getPaymentHandler('com.stripe.spt')!, seller: { ghii: ALICE, owner: 'alice', psp: (await shop.value(ALICE, 'commerce.psp')) ?? undefined },
      payment, amount: 1 * EUR, currency: 'EUR', what: 'Refund', test: false,
    });
    expect(await state(payment)).toEqual({ fee: 900_000, share: 1_620_000 });
  });
});

describe('Stripe does not answer', () => {
  it.each([['no answer', { match: /GET payment_intents/, how: 'lost', times: 9 }], ['503', { match: /GET payment_intents/, how: 'down', times: 9 }]] as const)('%s: 500 and nothing is written, and the report again does it all', async (_what, failure) => {
    for (const [report, back] of [[refund, 1000], [chargeback, 500]] as const) {
      const payment = await buy();
      const before = JSON.stringify([await state(payment), await expenses()]);
      stripe.failures.push({ ...failure });
      const event = `evt_${payment}`;
      expect((await hook.deliver(...report(payment, back), event)).status).toBe(500);
      expect(JSON.stringify([await state(payment), await expenses()])).toBe(before);
      expect(await shop.storage.listAllMemoryByKeyShape('commerce.went-back.', '', { infix: payment })).toEqual([]);
      stripe.failures.length = 0;
      expect((await hook.deliver(...report(payment, back), event)).status).toBe(200);
      const fee = await shop.value<{ fee: number; reversedAt?: string }>(CAROL, `commerce.platform-fee.${payment}`);
      expect(back === 1000 ? !!fee?.reversedAt : fee?.fee === 500_000).toBe(true);
      expect(await expenses()).toContain(back);
    }
  });

  it.each([409, 429])('%s: Stripe asks to come again, so the report comes again', async (status) => {
    const payment = await buy();
    answers = { status, type: 'invalid_request_error' };
    expect((await hook.deliver(...refund(payment, 1000))).status).toBe(500);
    expect(await state(payment)).toEqual(WHOLE);
  });
});

describe('USE KEPT', () => {
  it('a full refund takes the whole fee and share, and the membership it paid for ends', async () => {
    const payment = await buy();
    for (let i = 0; i < 2; i++) {
      expect((await hook.deliver(...refund(payment, 1000), 'evt_full')).data.action).toBe('refund_booked');
      expect(await state(payment)).toEqual({ fee: null, share: null });
      expect(await expenses()).toEqual([1000]);
    }
    const role = await join();
    await hook.deliver(...refund(role, 500, 500));
    expect(await member()).not.toBe('member');
  });

  it('a lost chargeback of a part takes its part and ends the membership it paid for', async () => {
    const payment = await buy();
    await hook.deliver(...chargeback(payment, 250));
    expect(await state(payment)).toEqual({ fee: 750_000, share: 1_350_000 });
    const role = await join();
    await hook.deliver(...chargeback(role, 100));
    expect(await member()).not.toBe('member');
  });

  it('a part refund leaves the membership', async () => {
    const role = await join();
    await hook.deliver(...refund(role, 100, 500));
    expect(await member()).toBe('member');
  });

  it.each([
    ['no key on the node', async () => shop.put(ALICE, 'commerce.psp', { ...(await shop.value(ALICE, 'commerce.psp')), secretKey: undefined })],
    ['a key Stripe refuses', async () => { answers = { status: 401, type: 'invalid_request_error' }; }],
    ['a payment the seller\'s present account does not have', async () => { answers = { status: 404, type: 'invalid_request_error' }; }],
  ] as const)('%s: the report is used as it is', async (_what, change) => {
    const payment = await buy();
    await change();
    expect((await hook.sign(...refund(payment, 1000))).status).toBe(200);
    expect(await state(payment)).toEqual({ fee: null, share: null });
    expect(await expenses()).toEqual([1000]);
  });
});
