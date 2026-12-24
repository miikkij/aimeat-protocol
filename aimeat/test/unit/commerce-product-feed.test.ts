/**
 * @file test/unit/commerce-product-feed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The public product feed and the item ids of ACP and UCP. One member's records under
 *   `agents.` remove no seller's offers from the feed, one seller's many offers do not push another
 *   seller out of the first page, and an answer that is cut says so. An item id written for a checkout
 *   line is read back to the same line.
 * @usage cd aimeat && pnpm exec vitest run test/unit/commerce-product-feed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-a44ea9e59e, coherence remark 2).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { checkoutShop, ALICE, BOB } from '../helpers/checkout-fixture.js';
import { commerceAcpRouter } from '../../src/routes/commerce-acp.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

let shop: Awaited<ReturnType<typeof checkoutShop>>;
let server: Server;
let base = '';
const put = async (owner: string, key: string, value: unknown) => {
  const now = new Date().toISOString();
  await shop.storage.setMemory({ ownerGaii: owner, key, value, visibility: 'public', tags: [], version: 1, createdAt: now, updatedAt: now, expiresAt: null } as unknown as MemoryRecord);
};
const offer = (id: string, more: object = {}) => ({ id, title: id, ask: 'Send it.', visibility: 'public', priceMoney: { amount: 2_000_000, currency: 'EUR' }, ...more });

beforeEach(async () => {
  shop = await checkoutShop();
  const app = express();
  app.use(commerceAcpRouter({ ...shop.config, commerceEnabled: true, baseUrl: 'http://node.example' }, shop.storage));
  server = await new Promise<Server>((ok) => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/commerce/feed`;
});
afterEach(async () => { await new Promise((ok) => server.close(ok)); });

type Feed = { products: Array<{ id: string; price: { currency: string } }>; total: number; truncated: boolean; next?: string };
const feed = async (query = ''): Promise<Feed> => (await fetch(`${base}${query}`)).json() as Promise<Feed>;

describe('the public product feed', () => {
  it('2 000 records of one member under agents. remove no seller', async () => {
    await put(`vendor#${ALICE}`, 'agents.vendor.offers', { offers: [offer('map')] });
    for (let n = 0; n < 2000; n++) await put(BOB, `agents.!${String(n).padStart(4, '0')}`, { note: n });
    const answer = await feed();
    expect(answer.products.map((p) => p.id)).toEqual([`offer:vendor#${ALICE}:map`]);
    expect(answer.truncated).toBe(false);
  }, 60_000);

  it('one seller with more offers than a page leaves the other seller on the first page, and the rest is on the next', async () => {
    for (let a = 0; a < 6; a++) await put(`many${a}#${BOB}`, `agents.many${a}.offers`, { offers: Array.from({ length: 100 }, (_, n) => offer(`o${n}`)) });
    await put(`vendor#${ALICE}`, 'agents.vendor.offers', { offers: [offer('map')] });
    const first = await feed();
    expect(first.total).toBe(500);
    expect(first.truncated).toBe(true);
    expect(first.products.map((p) => p.id)).toContain(`offer:vendor#${ALICE}:map`);
    expect(first.next).toBe('http://node.example/v1/commerce/feed?offset=500&limit=500');
    const second = await feed('?offset=500&limit=500');
    expect([second.total, second.truncated, second.next]).toEqual([101, false, undefined]);
    expect(new Set([...first.products, ...second.products].map((p) => p.id)).size).toBe(601);
  });

  it('only the document an agent keeps under its own name is its offers', async () => {
    await put(BOB, 'agents.vendor.offers', { offers: [offer('not-sold')] });
    await put(`other#${BOB}`, 'agents.vendor.offers', { offers: [offer('not-sold')] });
    await put(`vendor#${ALICE}`, 'agents.vendor.offers', { offers: [offer('hidden', { visibility: 'private' }), offer('paced', { priceMoney: undefined, tollMorsels: 2 }), offer('usd', { priceMoney: undefined, pricesMoney: [{ amount: 3_000_000, currency: 'USD' }] })] });
    const answer = await feed();
    expect(answer.products.map((p) => [p.id, p.price.currency])).toEqual([[`offer:vendor#${ALICE}:usd`, 'USD']]);
  });
});

describe('item ids on ACP and UCP', () => {
  it('every kind the checkout sells reads back to its own line', async () => {
    const { itemIdOf, parseItemId } = await import('../../src/commerce/item-ids.js');
    const lines = [
      { kind: 'offer', agent: `vendor#${ALICE}`, offerId: 'map' },
      { kind: 'app-tool', agent: ALICE, app: 'alice/shop.html', offerId: 'quote' },
      { kind: 'ext-call', agent: 'shop', app: 'shop', offerId: 'quote' },
      { kind: 'membership', agent: 'alice/shop.html', app: 'alice/shop.html', offerId: 'member' },
      { kind: 'subscription', agent: 'shop', app: 'shop', offerId: 'monthly' },
      { kind: 'package', agent: 'node-b', app: 'alice@node-b::kit', offerId: 'buy' },
      { kind: 'package-account', agent: 'alice@node::kit', app: 'alice@node::kit', offerId: 'buy' },
      { kind: 'pacing-pack', agent: 'node', offerId: 'pack' },
    ];
    for (const line of lines) {
      const ref = parseItemId(itemIdOf(line));
      expect(ref.kind).toBe(line.kind);
      if ('app' in line) expect(ref.app).toBe(line.app);
      if (!line.kind.startsWith('pac')) expect(ref.offer_id ?? ref.tool).toBe(line.offerId);
    }
    expect(itemIdOf(lines[0]!)).toBe(`offer:vendor#${ALICE}:map`);
    for (const id of ['nothing', 'offer:', 'offer:x', 'package:a', 'package-account:']) expect(() => parseItemId(id)).toThrow(/Unparseable item id/);
  });
});
