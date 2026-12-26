/**
 * @file test/unit/checkout-idempotency-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The buyer's own name for a purchase (`idempotency_key`), on the real REST routes, the MCP
 *   tools and the served library, over the real session service and SQLite; Stripe is a fake. A request
 *   whose answer was lost and is sent again gives the same checkout and the same receipt, and the card is
 *   charged once. Another content under the key is refused and does nothing. Kept: a call without a key
 *   works as it did, a key belongs to one account, and a completion that was refused can be tried again
 *   with its key.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-idempotency-key.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion U4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServer } from '@modelcontextprotocol/server';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { checkoutShop, orderOf, ALICE, BOB, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { listSessions } = await import('../../src/commerce/session-service.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { initNodeKeys } = await import('../../src/auth/jwt.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { commerceRouter } = await import('../../src/routes/commerce.js');
const { registerCommerceTools } = await import('../../src/mcp/commerce.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;
type Session = import('../../src/commerce/types.js').CheckoutSessionRecord;
type Body = Record<string, any>;

const SESSIONS = '/v1/commerce/checkout-sessions';
const CARD = { payment: { handler: 'com.stripe.spt', instrument: 'pm_card' } };
const BOOK = { items: [{ agent: `claude#${ALICE}`, offer_id: 'book' }], currency: 'EUR' };
const PEN = { items: [{ agent: `claude#${ALICE}`, offer_id: 'pen' }], currency: 'EUR' };

let shop: Shop;
let server: http.Server;
let base = '';
/** Who the next request signs in as. */
let who: string;
/** What a delivery does before it answers. */
let delivering: () => Promise<void>;

beforeEach(async () => {
  stripe.reset();
  setThisNodeId(SHOP_NODE);
  shop = await checkoutShop();
  shop.config.commerceEnabled = true;
  who = 'bob';
  delivering = async () => undefined;
  registerSellableResolver({
    kind: 'offer',
    async resolve(_s, _c, ref) {
      const thing = ref.offer_id ?? '';
      return {
        kind: 'offer', agentGaii: `claude#${ALICE}`, agentName: 'claude', offerId: thing, title: `The ${thing}`, sellerOwner: 'alice', sellerGhii: ALICE,
        unitPrice: shop.prices.get(thing) ?? 5_000_000, tollMorsels: 0, psp: { secretKey: 'sk_test_stand_in' },
        async fulfill() {
          await delivering();
          const why = shop.broken.get(thing);
          if (why) throw new Error(why);
          shop.delivered.push(thing);
          return { result: { got: thing } };
        },
      };
    },
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { sub: who, owner: who, roles: ['owner'], scopes: [] }; next(); });
  app.use(commerceRouter(shop.config, shop.storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); vi.unstubAllGlobals(); });

const post = async (path: string, body: Body): Promise<{ status: number; session: Session; code?: string; message?: string }> => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json() as Body;
  return { status: res.status, session: out.data?.session, ...(out.error ? { code: out.error.code, message: out.error.message } : {}) };
};
const open = (body: Body = BOOK) => post(SESSIONS, body);
const pay = (id: string, body: Body = CARD) => post(`${SESSIONS}/${id}/complete`, body);
const stored = async () => (await listSessions(shop.storage, BOB)).length;
const charges = () => stripe.calls.filter(c => c.method === 'POST' && c.path === 'payment_intents').length;

describe('opening a checkout with a key', () => {
  it('the same request again answers the same checkout, and one is stored', async () => {
    const first = await open({ ...BOOK, idempotency_key: 'order-1' });
    const again = await open({ ...BOOK, idempotency_key: 'order-1' });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.session).toEqual(first.session);
    expect(await stored()).toBe(1);
  });

  it('two at the same moment open one checkout', async () => {
    const both = await Promise.all([1, 2, 3].map(() => open({ ...BOOK, idempotency_key: 'order-2' })));
    expect(both.map(b => b.status)).toEqual([201, 201, 201]);
    expect(new Set(both.map(b => b.session.id)).size).toBe(1);
    expect(await stored()).toBe(1);
  });

  it('another content under the key is refused, and nothing is opened', async () => {
    await open({ ...BOOK, idempotency_key: 'order-3' });
    for (const other of [PEN, { ...BOOK, note: 'By Friday' }]) {
      expect(await open({ ...other, idempotency_key: 'order-3' })).toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    }
    expect(await stored()).toBe(1);
  });

  it('after the purchase the key answers the completed checkout with its receipt', async () => {
    const { session } = await open({ ...BOOK, idempotency_key: 'order-4' });
    await pay(session.id);
    expect((await open({ ...BOOK, idempotency_key: 'order-4' })).session).toMatchObject({ id: session.id, status: 'completed', receipt: { charged: 5_000_000 } });
    expect(await stored()).toBe(1);
  });

  it('kept: another account may use the same key, and it opens a checkout of its own', async () => {
    const mine = await open({ ...BOOK, idempotency_key: 'order-5' });
    who = 'dave';
    const theirs = await open({ ...PEN, idempotency_key: 'order-5' });
    expect(theirs.status).toBe(201);
    expect(theirs.session).toMatchObject({ buyerOwner: 'dave', items: [{ offerId: 'pen' }] });
    expect(theirs.session.id).not.toBe(mine.session.id);
  });

  it('kept: without a key each request opens its own checkout, and a key is 1 to 200 characters', async () => {
    const [a, b] = [await open(), await open()];
    expect(a.session.id).not.toBe(b.session.id);
    expect((await open({ ...BOOK, idempotency_key: 'k'.repeat(200) })).status).toBe(201);
    for (const bad of ['', 'k'.repeat(201), 7]) expect((await open({ ...BOOK, idempotency_key: bad })).status).toBe(400);
  });

  it('a key whose opening was refused, or whose checkout was removed, opens a new one', async () => {
    const line = { ...BOOK.items[0], expected_price: 4_000_000, expected_currency: 'EUR' };
    expect(await open({ ...BOOK, items: [line], idempotency_key: 'order-6' })).toMatchObject({ status: 409, code: 'PRICE_CHANGED' });
    const first = await open({ ...BOOK, idempotency_key: 'order-6' });
    expect(first.status).toBe(201);
    expect((await fetch(`${base}${SESSIONS}/${first.session.id}`, { method: 'DELETE' })).status).toBe(200);
    const next = await open({ ...PEN, idempotency_key: 'order-6' });
    expect(next).toMatchObject({ status: 201, session: { status: 'open', items: [{ offerId: 'pen' }] } });
    expect(next.session.id).not.toBe(first.session.id);
  });
});

describe('completing a checkout with a key', () => {
  const opened = async (): Promise<string> => (await open()).session.id;

  it('the same request again answers the same receipt: one charge, one delivery, one order', async () => {
    const id = await opened();
    const first = await pay(id, { ...CARD, idempotency_key: 'pay-1' });
    expect(first).toMatchObject({ status: 200, session: { status: 'completed', receipt: { charged: 5_000_000 } } });
    const again = await pay(id, { ...CARD, idempotency_key: 'pay-1' });
    expect(again.status).toBe(200);
    expect(again.session).toEqual(first.session);
    expect([charges(), stripe.held(), shop.delivered]).toEqual([1, 500, ['book']]);
  });

  it('another payment under the key is refused, and nothing is charged', async () => {
    const id = await opened();
    await pay(id, { ...CARD, idempotency_key: 'pay-2' });
    const other = await pay(id, { payment: { ...CARD.payment, instrument: 'pm_other' }, idempotency_key: 'pay-2' });
    expect(other).toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    expect(charges()).toBe(1);
  });

  it('kept: a second completion without a key, or with another one, is refused as before', async () => {
    const id = await opened();
    await pay(id, { ...CARD, idempotency_key: 'pay-3' });
    expect(await pay(id)).toMatchObject({ status: 409, code: 'SESSION_NOT_OPEN' });
    expect(await pay(id, { ...CARD, idempotency_key: 'pay-4' })).toMatchObject({ status: 409, code: 'SESSION_NOT_OPEN' });
    const plain = await opened();
    await pay(plain);
    expect(await pay(plain, { ...CARD, idempotency_key: 'pay-5' })).toMatchObject({ status: 409, code: 'SESSION_NOT_OPEN' });
    expect(charges()).toBe(2);
  });

  it('a retry while the first one is at work is refused and charges nothing; after it, the retry gets the receipt', async () => {
    const id = await opened();
    const body = { ...CARD, idempotency_key: 'pay-6' };
    let during: Awaited<ReturnType<typeof pay>> | undefined;
    delivering = async () => { delivering = async () => undefined; during = await pay(id, body); };
    const first = await pay(id, body);
    expect(during).toMatchObject({ status: 409, code: 'SESSION_NOT_OPEN' });
    expect((await pay(id, body)).session).toEqual(first.session);
    expect(charges()).toBe(1);
  });

  it('a completion that was refused keeps no key: the same request runs again and buys', async () => {
    const id = await opened();
    shop.broken.set('book', 'the press stopped');
    expect(await pay(id, { ...CARD, idempotency_key: 'pay-7' })).toMatchObject({ status: 502, code: 'FULFILLMENT_FAILED' });
    expect((await shop.read(id)).completion).toBeUndefined();
    shop.broken.clear();
    // Another payment may take the place of the one that failed.
    expect(await pay(id, { payment: { ...CARD.payment, instrument: 'pm_other' }, idempotency_key: 'pay-7' })).toMatchObject({ status: 200, session: { status: 'completed' } });
    expect(stripe.held()).toBe(500);
  });

  it('the key itself is stored nowhere, and the seller\'s copy of the order holds no mark of it', async () => {
    const id = (await open({ ...BOOK, idempotency_key: 'secret-word-open' })).session.id;
    await pay(id, { ...CARD, idempotency_key: 'secret-word-pay' });
    const mine = JSON.stringify((await shop.storage.listMemory(BOB)).map(r => r.value));
    expect(mine).not.toContain('secret-word');
    const order = (await orderOf(shop.storage, ALICE, id))!;
    expect(order.status).toBe('completed');
    expect(order).not.toHaveProperty('completion');
  });
});

describe('the key over MCP and in the library', () => {
  type Handler = (args: Body) => Promise<{ isError?: boolean; content: { text: string }[] }>;
  const tools = async (): Promise<(name: string, args: Body) => Promise<{ refused: boolean; text: string; session?: Session }>> => {
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    const at = new Date().toISOString();
    const gaii = `shopper#${BOB}`;
    await shop.storage.createAgent({
      name: 'shopper', owner: 'bob', gaii, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['commerce:buy'], createdAt: at, lastSeen: at,
    } as never);
    const map = new Map<string, Handler>();
    const mcp = { registerTool: (tool: string, _cfg: unknown, handler: Handler) => { map.set(tool, handler); } } as unknown as McpServer;
    registerCommerceTools(mcp, shop.storage, shop.config, () => gaii, () => {}, () => {}, ['commerce:buy'],
      () => callerFromAuth({ sub: gaii, owner: 'bob', roles: ['agent'], scopes: ['commerce:buy'] }, SHOP_NODE, shop.storage));
    return async (name, args) => {
      const out = await map.get(name)!(args);
      const text = out.content[0]!.text;
      return { refused: out.isError === true, text, ...(out.isError ? {} : { session: (JSON.parse(text) as { session: Session }).session }) };
    };
  };

  it('aimeat_checkout_open and aimeat_checkout_complete: the same key is the same purchase, and another content is refused', async () => {
    shop.prices.set('book', 0);
    const call = await tools();
    const items = [{ agent: `claude#${ALICE}`, offer_id: 'book' }];
    const first = await call('aimeat_checkout_open', { items, idempotency_key: 'job-1' });
    expect((await call('aimeat_checkout_open', { items, idempotency_key: 'job-1' })).session?.id).toBe(first.session!.id);
    const other = await call('aimeat_checkout_open', { items: [{ ...items[0], offer_id: 'pen' }], idempotency_key: 'job-1' });
    expect([other.refused, other.text]).toEqual([true, expect.stringContaining('IDEMPOTENCY_CONFLICT')]);
    const done = await call('aimeat_checkout_complete', { session_id: first.session!.id, idempotency_key: 'job-1-pay' });
    expect(done.session, done.text).toMatchObject({ status: 'completed' });
    expect((await call('aimeat_checkout_complete', { session_id: first.session!.id, idempotency_key: 'job-1-pay' })).session).toEqual(done.session);
    expect((await call('aimeat_checkout_complete', { session_id: first.session!.id })).refused).toBe(true);
    expect(shop.delivered).toEqual(['book']);
  });

  it('openCheckout() and completeCheckout() send the key they are given, and none without one', async () => {
    const sent: Array<{ path: string; body: Body }> = [];
    const session = { jwt: 'test', ghii: BOB, fetch: async (path: string, opts: RequestInit = {}) => {
      sent.push({ path, body: JSON.parse(String(opts.body ?? '{}')) as Body });
      return { ok: true, data: { session: { id: 'cs_1', status: 'open' } } };
    } };
    const page: Body = {
      location: new URL('https://shop.apps.node.test/'), __AIMEAT_SDK_CFG__: { nodeId: 'node.test', baseUrl: 'https://node.test' },
      AIMEAT: { auth: { getSession: () => session, off() {}, on() {} } },
    };
    vi.stubGlobal('window', page);
    vi.stubGlobal('location', page.location);
    vi.stubGlobal('document', { querySelector: () => null, getElementById: () => null, referrer: '' });
    vi.stubGlobal('navigator', {});
    vi.resetModules();
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/commerce/index.js');
    const { commerce } = page.AIMEAT;
    await commerce.openCheckout([{ agent: 'a', offer_id: 'o' }], { idempotencyKey: 'page-1' });
    await commerce.completeCheckout('cs_1', { handler: 'h' }, { idempotencyKey: 'page-1-pay' });
    await commerce.openCheckout([{ agent: 'a', offer_id: 'o' }]);
    await commerce.completeCheckout('cs_1', { handler: 'h' });
    expect(sent.map(s => s.body.idempotency_key)).toEqual(['page-1', 'page-1-pay', undefined, undefined]);
    expect(sent[1]!.body.payment).toEqual({ handler: 'h' });
  });
});
