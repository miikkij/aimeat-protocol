/**
 * @file test/unit/sale-income-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A seller's account erased while a sale without a checkout completion is booked: a captured
 *   hold (commerce/hold-book.ts), an order Stripe reports (commerce/agent-order-intake.ts), a payment Stripe
 *   reports (routes/commerce-webhooks.ts), and a checkout the hourly sweep finishes (commerce/session-close.ts).
 *   The income, the fee and the order are one write under the hold of the seller's account. An erasure that
 *   comes first leaves nothing written under the freed name, and one that comes after takes the name out of
 *   what was written. The paths that collect a payment are in payment-beside-erasure.test.ts.
 *   SQLite in memory and, with DATABASE_URL set, PostgreSQL; Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sale-income-beside-erasure.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/sale-income-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U3).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac, randomUUID } from 'node:crypto';
import express from 'express';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
/** What the test does while Stripe answers a request that `on` matches: once, after Stripe did it. */
let during: { on: RegExp; work: () => Promise<void> } | null = null;
/** The checkout session Stripe reads back for an agent's order. */
let order: Record<string, unknown> | null = null;
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    const answer = order && url.includes(`/checkout/sessions/${String(order.id)}`)
      ? new Response(JSON.stringify(order), { status: 200, headers: { 'content-type': 'application/json' } })
      : await stripe.fetch(url, init);
    if (during?.on.test(url)) { const { work } = during; during = null; await work(); }
    return answer;
  },
}));

const { twoProviders, people, holdFirst, settledOrWaiting, NODE } = await import('./erasure-test-kit.js');
const { loadConfig } = await import('../../src/config.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { stripePaymentHandler } = await import('../../src/commerce/stripe-handler.js');
const { captureHold, createHold } = await import('../../src/commerce/hold-book.js');
const { intakeAgentOrder } = await import('../../src/commerce/agent-order-intake.js');
const { sweepStoppedCheckouts } = await import('../../src/commerce/session-close.js');
const { feedIdOf } = await import('../../src/services/visibility/merchant-feed.js');
const { commerceWebhooksRouter } = await import('../../src/routes/commerce-webhooks.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');

type AimeatConfig = import('../../src/config.js').AimeatConfig;
type People = import('./erasure-test-kit.js').People;
type TestStorage = import('./erasure-test-kit.js').TestStorage;

requirePostgresWhenAsked('sale-income-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const PRICE = 5_000_000;
const HOOK_SECRET = 'whsec_beside';
const at = (): string => new Date().toISOString();
const settle = () => new Promise(r => setTimeout(r, 80));

/** One sale: `book` runs what books it, and `asks` is the request to Stripe inside it, when there is one. */
interface Sale { book: () => Promise<unknown>; asks?: RegExp }

describe.each(names)('a sale is booked beside the erasure of its seller, %s', (which) => {
  let s: TestStorage;
  let p: People;
  let config: AimeatConfig;
  let operator = '';
  let server: Server | null = null;
  const erase = (name: string) => eraseOwner(s, NODE, name, config, { legalConsent: { confirmed: true } } as never);
  const put = (ownerGaii: string, key: string, value: unknown) => s.setMemory({
    key, ownerGaii, value: value as Record<string, unknown>, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at(), updatedAt: at(),
  });

  beforeEach(async () => {
    setThisNodeId(NODE);
    resetVatSeedCache();
    stripe.reset();
    during = null; order = null;
    s = storageOf(which);
    p = await people(s);
    operator = `aaop${randomUUID().slice(0, 8)}`;
    await s.createOwner({ name: operator, displayName: operator, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at() });
    await s.createGHII({ ghii: `${operator}@${NODE}`, username: operator, nodeId: NODE, ownerName: operator, displayName: operator, verificationLevel: 0, totpEnabled: false, createdAt: at(), updatedAt: at() });
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: null, commerceFeePercent: 10, burnRate: 0, operatorFeeAccount: operator } as AimeatConfig;
    await put(p.aliceGhii, 'commerce.psp', { provider: 'stripe', secretKey: 'sk_live_stand_in', webhookSecret: HOOK_SECRET });
    registerPaymentHandler(stripePaymentHandler(config));
  });
  afterEach(async () => {
    await settle();
    await new Promise<void>(r => { if (server) server.close(() => r()); else r(); });
    server = null;
    await s.updateOwner(operator, { roles: ['owner'] } as never);
    for (const name of [p.alice, p.bob, operator]) if (await s.getOwner(name)) await erase(name);
    setThisNodeId(null);
  });

  const SALES: Record<string, { fee: boolean; open: () => Promise<Sale> }> = {
    'a captured hold': { fee: true, async open() {
      const hold = await createHold(s, config, {
        buyerOwner: p.bob, buyerIdentity: p.bobGhii, sellerOwner: p.alice, amount: PRICE, currency: 'EUR', purpose: 'bid', reference: 'map-1', instrument: 'pm_card',
      });
      return { book: () => captureHold(s, config, p.alice, hold.id), asks: /\/capture$/ };
    } },
    'an order of a shopping agent': { fee: false, async open() {
      await put(p.star, 'agents.star.offers', { offers: [{ id: 'audit', title: 'Audit', ask: 'An audit.', priceMoney: { amount: PRICE, currency: 'EUR' }, visibility: 'public' }] });
      order = {
        id: `cs_live_${randomUUID().slice(0, 8)}`, payment_status: 'paid', currency: 'eur', amount_total: 500, payment_intent: { id: `pi_${randomUUID().slice(0, 8)}` },
        line_items: { data: [{ quantity: 1, price: { external_reference: feedIdOf(`offer:${p.star}:audit`), unit_amount: 500 } }] },
      };
      const id = order.id;
      return { book: () => intakeAgentOrder(s, config, p.aliceGhii, { id }, 'evt_order'), asks: /\/checkout\/sessions\// };
    } },
    'a payment Stripe reports': { fee: false, async open() {
      const app = express();
      app.use('/v1/commerce/webhooks', express.raw({ type: '*/*' }));
      app.use(commerceWebhooksRouter(config, s, new Map()));
      server = await new Promise<Server>(r => { const l = app.listen(0, '127.0.0.1', () => r(l)); });
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/commerce/webhooks/stripe/${p.alice}`;
      const body = JSON.stringify({
        id: `evt_${randomUUID().slice(0, 8)}`, type: 'payment_intent.succeeded', created: Math.floor(Date.now() / 1000), livemode: true,
        data: { object: { id: `pi_${randomUUID().slice(0, 8)}`, amount_received: 500, currency: 'eur', metadata: {} } },
      });
      const t = Math.floor(Date.now() / 1000);
      const signature = `t=${t},v1=${createHmac('sha256', HOOK_SECRET).update(`${t}.${body}`).digest('hex')}`;
      return { book: async () => (await fetch(url, { method: 'POST', body, headers: { 'stripe-signature': signature } })).status };
    } },
    'a delivered checkout the sweep finishes': { fee: true, async open() {
      const id = `cs-${randomUUID().slice(0, 8)}`, key = `commerce.session.${id}`, long = new Date(Date.now() - 30 * 60_000).toISOString();
      const completed = {
        id, status: 'completed', buyerOwner: p.bob, buyerGhii: p.bobGhii, buyerIdentity: p.bobGhii, sellerOwner: p.alice, sellerGhii: p.aliceGhii,
        items: [{ kind: 'offer', agent: p.star, offerId: 'audit', title: 'Audit', quantity: 1, unitPrice: PRICE }], currency: 'EUR', total: PRICE,
        receipt: { handler: 'com.stripe.spt', charged: PRICE, earned: 4_500_000, fee: 500_000, trackingCode: `pi_${id}` },
        createdAt: long, updatedAt: long, expiresAt: long,
      };
      const bookings = [{ books: [{ kind: 'fee', fee: 500_000, currency: 'EUR', sellerGhii: p.aliceGhii, buyerRef: p.bobGhii, trackingCode: `pi_${id}`, handler: 'com.stripe.spt', saleTotal: PRICE }] }];
      await put(p.bobGhii, key, { ...completed, status: 'completing', receipt: undefined, closing: { completed, order: completed, bookings } });
      return { book: () => sweepStoppedCheckouts(s, config) };
    } },
  };
  const paths = Object.keys(SALES);

  /** The seller's vouchers and commerce records, as the next person to register the name would find them. */
  const leftUnder = async (): Promise<string[]> => [
    ...(await s.listVouchers({ ownerGhii: p.aliceGhii } as never)).map(v => `voucher ${v.description}`),
    ...(await s.listMemory(p.aliceGhii, { prefix: 'commerce.' })).map(r => `record ${r.key}`),
  ];
  const feesNaming = async (): Promise<string[]> => (await s.listAllMemoryByKeyShape('commerce.platform-fee.', '', { valueContains: p.aliceGhii })).map(r => r.key);

  it.each(paths)('%s: with no erasure the income is booked once, and booking again adds nothing', async (name) => {
    const sale = await SALES[name]!.open();
    await sale.book();
    await sale.book().catch(() => undefined);
    await settle();
    expect((await s.listVouchers({ ownerGhii: p.aliceGhii } as never)).map(v => [v.direction, v.amountMinor])).toEqual([['income', 500]]);
    expect(await feesNaming()).toHaveLength(SALES[name]!.fee ? 1 : 0);
  }, 60_000);

  it.each(paths)('%s: the seller is erased while the income is booked, and no row keeps the name', async (name) => {
    const sale = await SALES[name]!.open();
    const booking = holdFirst(s, 'listVouchers', 'before', a => !!(a[0] as { trackingCode?: string }).trackingCode);
    const booked = vi.spyOn(s, 'createVoucher');
    let vouchers: string[];
    try {
      const running = sale.book().catch((e: unknown) => e);
      await Promise.race([booking.began, running.then(() => { throw new Error('no income was booked'); })]);
      const erased = erase(p.alice);
      await settledOrWaiting(erased);
      booking.release();
      await Promise.all([running, erased]);
      await settle();
      vouchers = booked.mock.calls.map(c => c[0].id);
    } finally {
      booking.release();
      booking.restore();
      booked.mockRestore();
    }
    expect((await leftUnder()).filter(r => r.startsWith('voucher') || /platform-fee|payable|hold-in/.test(r))).toEqual([]);
    expect(await feesNaming()).toEqual([]);
    expect(vouchers).toHaveLength(1);
    expect((await s.getVoucher(vouchers[0]!))?.ownerGhii).toMatch(/^erased/);
  }, 60_000);

  it.each(['a captured hold', 'an order of a shopping agent'])('%s: the seller is erased while Stripe answers, and nothing is written under the name', async (name) => {
    const sale = await SALES[name]!.open();
    const booked = vi.spyOn(s, 'createVoucher');
    during = { on: sale.asks!, work: async () => { await erase(p.alice); } };
    const answer = await sale.book();
    await settle();
    expect(booked).not.toHaveBeenCalled();
    booked.mockRestore();
    expect(await leftUnder()).toEqual([]);
    expect(await feesNaming()).toEqual([]);
    // The buyer's own hold says how it ended; an order has no buyer here and no seller any more.
    expect(answer).toMatchObject(name === 'a captured hold' ? { status: 'captured', capturedAmount: PRICE } : { action: 'not_an_agent_order' });
  }, 60_000);
});
