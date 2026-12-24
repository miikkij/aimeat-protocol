/**
 * @file test/unit/ucp-checkout-idempotency.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the guest checkout's routes keep under a seller for requests anybody can send
 *   (routes/ucp-checkout.ts): an Idempotency-Key's record is small and is answered from the checkout,
 *   one checkout has a bounded number of them, and a create refused for want of room writes nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ucp-checkout-idempotency.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (F-94f0ec435a, F-74227e8da0).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { checkoutShop, ALICE } from '../helpers/checkout-fixture.js';
import { registerSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { createGuestCheckout } from '../../src/commerce/ucp-guest-checkout.js';
import { ucpCheckoutRouter } from '../../src/routes/ucp-checkout.js';

const PROFILE = 'https://platform.example/ucp.json';
let shop: Awaited<ReturnType<typeof checkoutShop>>;
let server: Server;
let base = '';
const TITLE = `The ${'long '.repeat(40)}title`;

beforeEach(async () => {
  shop = await checkoutShop();
  // The key the caller's address is digested under.
  await shop.storage.setNodeKey('cHVibGlj', 'cHJpdmF0ZQ==');
  registerSellableResolver({
    kind: 'offer',
    resolve: async (_s, _c, ref) => ({ kind: 'offer', agentGaii: `claude#${ALICE}`, agentName: 'claude', offerId: ref.offer_id ?? '', title: TITLE, sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: 5_000_000, tollMorsels: 0 }),
  });
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf); } }));
  app.use(ucpCheckoutRouter({ ...shop.config, commerceEnabled: true }, shop.storage));
  server = await new Promise<Server>((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ucp/2026-08-25/checkout-sessions`;
});
afterEach(async () => { await new Promise((ok) => server.close(ok)); });

const lineItems = (n = 1) => Array.from({ length: n }, (_, i) => ({ item: { id: `offer:claude#${ALICE}:map${i}` }, quantity: 1 }));
async function call(method: string, path: string, key: string | null, body: unknown = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', 'ucp-agent': `profile="${PROFILE}"`, ...(key ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}
const keyOf = (n: number): string => `erin-key-${String(n).padStart(8, '0')}`;
const kept = async () => shop.storage.listMemory(ALICE, { prefix: 'commerce.ucp.idem.' });
const create = (key: string, n = 1) => call('POST', '', key, { line_items: lineItems(n), buyer: { email: 'erin@example.com' }, context: { currency: 'EUR' } });

describe('an Idempotency-Key from anybody', () => {
  it('a repeat answers the same checkout, and what is kept for it is small', async () => {
    const first = await create(keyOf(1), 20);
    expect(first.status).toBe(201);
    const again = await create(keyOf(1), 20);
    expect([again.status, again.body.id]).toEqual([201, first.body.id]);
    expect(again.body.line_items).toEqual(first.body.line_items);
    expect(await create(keyOf(1), 2)).toMatchObject({ status: 409, body: { code: 'idempotency_conflict' } });
    const rows = await kept();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.value).length).toBeLessThan(300);
  });

  it('one checkout keeps at most 50 updates, and is still completed or canceled with a key', async () => {
    const { body } = await create(keyOf(1));
    const id = String(body.id);
    for (let n = 0; n < 50; n++) expect((await call('PUT', `/${id}`, keyOf(100 + n), { line_items: lineItems(), buyer: { email: `erin${n}@example.com` } })).status).toBe(200);
    expect(await call('PUT', `/${id}`, keyOf(200), { line_items: lineItems() })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect(await kept()).toHaveLength(51);
    // Without a key it still changes, and a repeat of a kept key is still answered.
    expect(await call('PUT', `/${id}`, null, { line_items: lineItems(2), buyer: { email: 'erin@example.com' } })).toMatchObject({ status: 200 });
    expect((await call('PUT', `/${id}`, keyOf(100), { line_items: lineItems(), buyer: { email: 'erin0@example.com' } })).status).toBe(200);
    expect(await call('POST', `/${id}/cancel`, keyOf(300))).toMatchObject({ status: 200, body: { status: 'canceled' } });
  });

  it('a create that is refused for want of room leaves nothing behind', async () => {
    for (let n = 0; n < 100; n++) {
      await createGuestCheckout(shop.storage, shop.config, { profileUrl: PROFILE, lineItems: lineItems(), currency: 'EUR', caller: { signed: false, address: '127.0.0.1' } });
    }
    expect(await create(keyOf(1))).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    expect(await kept()).toHaveLength(0);
  }, 60_000);

  it('a checkout opened signed answers no unsigned request, and none of them writes anything', async () => {
    const s = await createGuestCheckout(shop.storage, shop.config, { profileUrl: PROFILE, lineItems: lineItems(), buyer: { email: 'erin@example.com' }, currency: 'EUR', caller: { signed: true, address: '192.0.2.1' } });
    const before = (await shop.storage.getMemory(ALICE, `commerce.ucp.session.${s.id}`))!.version;
    for (const [method, path] of [['PUT', ''], ['POST', '/complete'], ['POST', '/cancel']] as const) {
      expect(await call(method, `/${s.id}${path}`, keyOf(1), { line_items: lineItems() })).toMatchObject({ status: 401, body: { code: 'signature_missing' } });
    }
    expect((await shop.storage.getMemory(ALICE, `commerce.ucp.session.${s.id}`))!.version).toBe(before);
    expect(await kept()).toHaveLength(0);
  });
});
