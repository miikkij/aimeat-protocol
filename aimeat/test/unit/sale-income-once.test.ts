/**
 * @file test/unit/sale-income-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller's books and the Stripe webhook, on the real route and a real storage: one
 *   income per payment whichever of the sale and the webhook comes first, a refund booked by its own
 *   part, a locked fiscal year that stops the voucher and not the end of the purchase, and an invoice
 *   paid by its own amount only (security review portion 34, F-6169e0f1d7, F-656d7eb6b7, F-0554a40a5a).
 * @usage cd aimeat && pnpm exec vitest run test/unit/sale-income-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { bookCheckoutIncome } from '../../src/commerce/session-close.js';
import { bookSessionlessSale } from '../../src/commerce/session-service.js';
import { NS_PRODUCT_PURCHASE } from '../../src/commerce/product-sale.js';
import type { CheckoutSessionRecord } from '../../src/commerce/types.js';
import { fiscalYearForDate } from '../../src/services/finance/fiscal-years.js';
import { createDraft, send } from '../../src/services/finance/invoice-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { appKeySegment } from '../../src/services/app-record/record-keys.js';
import { noticesOf } from '../helpers/checkout-fixture.js';
import { stripeWebhook } from '../helpers/stripe-webhook.js';

const NODE = 'unit-income-001';
const ALICE = `alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let hook: Awaited<ReturnType<typeof stripeWebhook>>;

beforeEach(async () => {
  resetVatSeedCache();
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  hook = await stripeWebhook(storage, config, 'alice');
});
afterEach(() => hook.close());

async function deliver(type: string, object: Record<string, unknown>, id?: string): Promise<Record<string, any>> {
  const r = await hook.deliver(type, object, id);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data;
}
const paid = (pi: string, minor: number, more: Record<string, unknown> = {}) =>
  deliver('payment_intent.succeeded', { id: pi, amount_received: minor, currency: 'eur', ...more });
const refunded = (pi: string, returned: number, charged: number, more: Record<string, unknown> = {}) =>
  deliver('charge.refunded', { id: `ch_${pi}`, payment_intent: pi, amount: charged, amount_captured: charged, amount_refunded: returned, refunded: returned === charged, currency: 'eur', ...more });

const books = async () => (await storage.listVouchers({ ownerGhii: ALICE })).map(v => ({ direction: v.direction, amount: v.amountMinor, payment: v.trackingCode }));
const sum = async (direction: string) => (await books()).filter(v => v.direction === direction).reduce((t, v) => t + v.amount, 0);


const checkout = (pi: string, micros = 10_000_000) => bookCheckoutIncome(storage, config, {
  id: `cs_${pi}`, sellerGhii: ALICE, buyerOwner: 'bob', items: [{ title: 'Report' }], currency: 'EUR', total: micros,
  receipt: { handler: 'com.stripe.card', charged: micros, earned: micros, fee: 0, trackingCode: pi },
} as unknown as CheckoutSessionRecord);

describe('one payment is one income', () => {
  it('ATTACK: the checkout booked it, then the webhook reports the same payment', async () => {
    await checkout('pi_1');
    expect(await paid('pi_1', 1000)).toMatchObject({ action: 'charge_booked_before' });
    expect(await books()).toEqual([{ direction: 'income', amount: 1000, payment: 'pi_1' }]);
  });

  it('ATTACK: the webhook comes first, then the checkout', async () => {
    expect(await paid('pi_2', 1000)).toMatchObject({ action: 'charge_booked' });
    await checkout('pi_2');
    expect(await books()).toEqual([{ direction: 'income', amount: 1000, payment: 'pi_2' }]);
  });

  it('both at the same moment', async () => {
    await Promise.all([paid('pi_3', 1000), checkout('pi_3'), paid('pi_3', 1000)]);
    expect(await books()).toEqual([{ direction: 'income', amount: 1000, payment: 'pi_3' }]);
  });

  it('ATTACK: a sale without a checkout session at a seller with no webhook is in the books, once', async () => {
    const sale = {
      gross: 5_000_000, currency: 'EUR', sellerGhii: ALICE, buyerRef: 'ucp:shop.example', ext: 'ucp', action: 'checkout',
      trackingCode: 'pi_4', handler: 'com.stripe.card', reference: 'ord_1',
    };
    await bookSessionlessSale(storage, config, sale);
    await bookSessionlessSale(storage, config, sale);
    expect(await books()).toEqual([{ direction: 'income', amount: 500, payment: 'pi_4' }]);
    await paid('pi_4', 500);
    expect(await books()).toHaveLength(1);
  });

  it('USE KEPT: two payments are two incomes, and a charge this node knows nothing of is booked', async () => {
    await checkout('pi_5');
    await paid('pi_6', 700, { description: 'Sold at the market' });
    expect(await sum('income')).toBe(1700);
  });
});

describe('a refund is booked by its own part', () => {
  it('ATTACK: two partial refunds of 10 are 20, where the second report names the running total', async () => {
    await paid('pi_7', 5000);
    expect(await refunded('pi_7', 1000, 5000)).toMatchObject({ action: 'refund_booked' });
    expect(await refunded('pi_7', 2000, 5000)).toMatchObject({ action: 'refund_booked' });
    expect(await sum('expense')).toBe(2000);
    expect(await refunded('pi_7', 5000, 5000)).toMatchObject({ action: 'refund_booked' });
    expect(await sum('expense')).toBe(5000);
  });

  it('ATTACK: the part a checkout did not deliver and returned at once is no expense, since it was no income', async () => {
    await checkout('pi_8', 8_000_000);
    await refunded('pi_8', 200, 1000, { description: 'AIMEAT checkout cs_pi_8' });
    expect(await books()).toEqual([{ direction: 'income', amount: 800, payment: 'pi_8' }]);
  });

  it('ATTACK: a sale that failed and was returned leaves the books at zero, also when the payment is reported last', async () => {
    await refunded('pi_9', 1000, 1000, { description: 'AIMEAT checkout cs_9' });
    expect(await sum('income') - await sum('expense')).toBe(0);
    await paid('pi_9', 1000);
    expect(await sum('income') - await sum('expense')).toBe(0);
  });

  it('a refund the seller had reversed by hand is not booked twice, and the same report twice is one voucher', async () => {
    await paid('pi_10', 1000);
    await deliver('charge.refunded', { id: 'ch_10', payment_intent: 'pi_10', amount: 1000, amount_refunded: 1000, refunded: true, currency: 'eur' }, 'evt_same');
    await deliver('charge.refunded', { id: 'ch_10', payment_intent: 'pi_10', amount: 1000, amount_refunded: 1000, refunded: true, currency: 'eur' }, 'evt_same');
    expect(await sum('expense')).toBe(1000);
  });

  it('USE KEPT: the refund of a charge this node knows nothing of is an expense', async () => {
    expect(await refunded('pi_11', 300, 1000)).toMatchObject({ action: 'refund_booked' });
    expect(await books()).toEqual([{ direction: 'expense', amount: 300, payment: 'pi_11' }]);
  });
});

describe('a locked fiscal year', () => {
  it('ATTACK: a full refund ends the purchase, and the seller hears that it is not in the books', async () => {
    const at = new Date().toISOString();
    const key = `appprodpur.${appKeySegment('alice/shop.html')}.prp_1`;
    await storage.setMemory({
      key, ownerGaii: NS_PRODUCT_PURCHASE, visibility: 'private', tags: ['app-product'], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: {
        id: 'prp_1', appId: 'alice/shop.html', product: 'full', title: 'Full version', amount: 1_000_000, currency: 'EUR', uses: 1, refs: [], status: 'paid',
        cardPages: [], trackingCode: 'pi_12', createdAt: at, expiresAt: at, paidAt: at,
      },
    });
    const year = await fiscalYearForDate(storage, ALICE, at.slice(0, 10), { companyId: null, organismId: null });
    await storage.setFiscalYearLocked(year.id, true, at);
    expect(await refunded('pi_12', 100, 100)).toMatchObject({ action: 'rejected_locked_fiscal_year' });
    expect(((await storage.getMemory(NS_PRODUCT_PURCHASE, key))?.value as { status: string }).status).toBe('refunded');
    expect(await books()).toEqual([]);
    expect(await noticesOf(storage, ALICE)).toContain('stripe_event_not_booked');
  });
});

describe('an invoice is paid by its own amount and currency', () => {
  async function sentInvoice(): Promise<{ id: string; reference: string; total: number }> {
    const draft = await createDraft(storage, ALICE, {
      seller: { name: 'Alice Oy', businessId: '1234567-1', streetAddress: 'Katu 1', postCode: '00100', city: 'Helsinki', country: 'FI', iban: 'FI2112345600000785' },
      buyer: { name: 'Bob Oy', streetAddress: 'Tie 2', postCode: '00100', city: 'Helsinki', country: 'FI', email: 'bob@example.com' },
      lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
    } as never);
    const inv = await send(storage, ALICE, draft.id, 'manual');
    return { id: inv.id, reference: inv.referenceNumber!, total: inv.totalGrossMinor };
  }

  it('ATTACK: a cent, or the same number in another currency, leaves it open; the money is booked and the seller told', async () => {
    const inv = await sentInvoice();
    expect(await paid('pi_13', 1, { metadata: { aimeat_reference: inv.reference } })).toMatchObject({ action: 'charge_booked' });
    expect(await paid('pi_14', inv.total, { currency: 'usd', metadata: { aimeat_reference: inv.reference } })).toMatchObject({ action: 'charge_booked' });
    expect((await storage.getInvoice(inv.id))?.status).toBe('sent');
    expect((await books()).map(v => v.payment).sort()).toEqual(['pi_13', 'pi_14']);
    expect(await noticesOf(storage, ALICE)).toContain('invoice_paid_other_amount');
  });

  it('USE KEPT: its own amount in its own currency pays it, once', async () => {
    const inv = await sentInvoice();
    expect(await paid('pi_15', inv.total, { metadata: { aimeat_reference: inv.reference } })).toMatchObject({ action: 'invoice_paid' });
    expect(await paid('pi_15', inv.total, { metadata: { aimeat_reference: inv.reference } })).toMatchObject({ action: 'charge_booked_before' });
    expect((await storage.getInvoice(inv.id))?.status).toBe('paid');
    expect(await books()).toEqual([{ direction: 'income', amount: inv.total, payment: 'pi_15' }]);
  });
});
