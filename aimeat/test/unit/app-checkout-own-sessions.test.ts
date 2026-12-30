/**
 * @file test/unit/app-checkout-own-sessions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app grant lists, reads, changes, cancels and removes only the checkouts it opened, on the
 *   real REST, ACP and UCP routes over the real session service and SQLite. Kept: the person and the
 *   person's agent reach every checkout of the account, the app handles its own from opening to payment, and
 *   an app the person let spend completes a checkout it is given.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-checkout-own-sessions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { checkoutShop, orderOf, ALICE, BOB, SHOP_NODE } = await import('../helpers/checkout-fixture.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { commerceRouter } = await import('../../src/routes/commerce.js');
const { commerceAcpRouter } = await import('../../src/routes/commerce-acp.js');
const { commerceUcpRouter } = await import('../../src/routes/commerce-ucp.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;
type Body = Record<string, any>;

const NATIVE = '/v1/commerce/checkout-sessions';
const ACP = '/acp/v1/checkout_sessions';
const UCP = '/ucp/v1/checkout-sessions';
const CARD = { payment: { handler: 'com.stripe.spt', instrument: 'pm_card' } };
const BOOK = { items: [{ agent: `claude#${ALICE}`, offer_id: 'book' }], currency: 'EUR' };
const PEN = { items: [{ agent: `claude#${ALICE}`, offer_id: 'pen' }] };

const PERSON = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };
const AGENT = { sub: `shopper#${BOB}`, owner: 'bob', roles: ['agent'], scopes: ['commerce:buy'] };
const app = (file: string, grant: string) => ({ sub: BOB, owner: 'bob', roles: ['app'], scopes: ['contract:spend'], app: `alice/${file}`, app_grant: grant });
const SHOP = app('shop.html', 'g-shop');
const OTHER = app('other.html', 'g-other');

let shop: Shop;
let server: http.Server;
let base = '';
let who: Body = PERSON;

beforeEach(async () => {
  stripe.reset();
  setThisNodeId(SHOP_NODE);
  shop = await checkoutShop();
  shop.config.commerceEnabled = true;
  registerSellableResolver({
    kind: 'offer',
    async resolve(_s, _c, ref) {
      const thing = ref.offer_id ?? '';
      return {
        kind: 'offer', agentGaii: `claude#${ALICE}`, agentName: 'claude', offerId: thing, title: `The ${thing}`, sellerOwner: 'alice', sellerGhii: ALICE,
        unitPrice: 5_000_000, tollMorsels: 0, psp: { secretKey: 'sk_test_stand_in' },
        async fulfill() { shop.delivered.push(thing); return { result: { got: thing } }; },
      };
    },
  });
  for (const a of [SHOP, OTHER]) {
    await shop.storage.createAppGrant({
      grantId: a.app_grant, app: a.app, appName: a.app, appOrigin: 'https://x.node.test', owner: 'bob', gaii: BOB,
      scopes: a.scopes, refreshTokenHash: null, createdAt: new Date().toISOString(), lastUsedAt: null, revoked: false,
    } as never);
  }
  const server0 = express();
  server0.use(express.json());
  server0.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = who; next(); });
  server0.use(commerceRouter(shop.config, shop.storage));
  server0.use(commerceAcpRouter(shop.config, shop.storage));
  server0.use(commerceUcpRouter(shop.config, shop.storage));
  server = http.createServer(server0);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); vi.unstubAllGlobals(); });

const call = async (as: Body, method: string, path: string, body?: Body): Promise<{ status: number; body: Body }> => {
  who = as;
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as Body };
};
const open = async (as: Body, body: Body = BOOK): Promise<string> => {
  const r = await call(as, 'POST', NATIVE, body);
  expect(r.status).toBe(201);
  return r.body.data.session.id as string;
};
const listed = async (as: Body, query = ''): Promise<string[]> =>
  ((await call(as, 'GET', `${NATIVE}${query}`)).body.data.sessions as Body[]).map(s => s.id as string).sort();
const NOT_FOUND = { status: 404, body: { error: { code: 'SESSION_NOT_FOUND' } } };

describe('an app and the checkouts it did not open', () => {
  it('reads, changes, cancels and removes none of them, and they stay as they were', async () => {
    const others = [await open(PERSON), await open(AGENT), await open(OTHER)];
    for (const id of others) {
      const before = await shop.read(id);
      expect(await call(SHOP, 'GET', `${NATIVE}/${id}`)).toMatchObject(NOT_FOUND);
      expect(await call(SHOP, 'PATCH', `${NATIVE}/${id}`, { items: PEN.items })).toMatchObject(NOT_FOUND);
      expect(await call(SHOP, 'PATCH', `${NATIVE}/${id}`, { cancel: true })).toMatchObject(NOT_FOUND);
      expect(await call(SHOP, 'DELETE', `${NATIVE}/${id}`)).toMatchObject(NOT_FOUND);
      expect(await shop.read(id)).toEqual(before);
    }
  });

  it('lists only its own, and the limit counts its own', async () => {
    const own = [await open(SHOP), await open(SHOP)].sort();
    for (let i = 0; i < 4; i++) { await open(PERSON); await open(OTHER); }
    expect(await listed(SHOP)).toEqual(own);
    expect(await listed(SHOP, '?limit=2')).toEqual(own);
    expect(await listed(SHOP, '?limit=1')).toHaveLength(1);
  });

  it('a checkout from before the opener was kept is not shown to an app', async () => {
    const id = await open(SHOP);
    await shop.edit(id, ({ openedBy: _gone, ...rest }) => rest);
    expect(await call(SHOP, 'GET', `${NATIVE}/${id}`)).toMatchObject(NOT_FOUND);
    expect(await listed(SHOP)).toEqual([]);
    expect(await listed(PERSON)).toEqual([id]);
  });

  it('the same key and content as the person\'s checkout open a checkout of the app\'s own', async () => {
    const theirs = await open(PERSON, { ...BOOK, idempotency_key: 'order-1' });
    const own = await open(SHOP, { ...BOOK, idempotency_key: 'order-1' });
    expect(own).not.toBe(theirs);
    expect(await open(SHOP, { ...BOOK, idempotency_key: 'order-1' })).toBe(own);
    expect(await open(PERSON, { ...BOOK, idempotency_key: 'order-1' })).toBe(theirs);
  });

  it('the ACP and UCP addresses answer the same', async () => {
    const id = await open(PERSON);
    const own = await open(SHOP);
    expect(await call(SHOP, 'GET', `${ACP}/${id}`)).toMatchObject(NOT_FOUND);
    expect(await call(SHOP, 'GET', `${UCP}/${id}`)).toMatchObject(NOT_FOUND);
    expect(await call(SHOP, 'PATCH', `${UCP}/${id}`, { cancel: true })).toMatchObject(NOT_FOUND);
    expect((await shop.read(id)).status).toBe('open');
    for (const path of [ACP, UCP]) {
      expect((await call(SHOP, 'GET', `${path}/${own}`)).status).toBe(200);
      expect((await call(PERSON, 'GET', `${path}/${own}`)).status).toBe(200);
      expect((await call(AGENT, 'GET', `${path}/${id}`)).status).toBe(200);
    }
  });
});

describe('kept', () => {
  it('an app opens, reads, changes, cancels, removes and pays its own checkouts', async () => {
    const id = await open(SHOP);
    expect((await call(SHOP, 'GET', `${NATIVE}/${id}`)).body.data.session).toMatchObject({ id, status: 'open' });
    expect((await call(SHOP, 'PATCH', `${NATIVE}/${id}`, { items: PEN.items })).body.data.session.items[0].offerId).toBe('pen');
    expect((await call(SHOP, 'POST', `${NATIVE}/${id}/complete`, CARD)).body.data.session.status).toBe('completed');
    expect((await call(SHOP, 'GET', `${NATIVE}/${id}`)).body.data.session.status).toBe('completed');
    expect(shop.delivered).toEqual(['pen']);

    const cancelled = await open(SHOP);
    expect((await call(SHOP, 'PATCH', `${NATIVE}/${cancelled}`, { cancel: true })).body.data.session.status).toBe('cancelled');
    expect((await call(SHOP, 'DELETE', `${NATIVE}/${cancelled}`)).status).toBe(200);
    expect(await listed(SHOP)).toEqual([id]);
  });

  it('an app that signed in again, or opened one over ACP or UCP, still reaches it', async () => {
    const id = await open(SHOP);
    expect((await call(app('shop.html', 'g-shop-2'), 'GET', `${NATIVE}/${id}`)).status).toBe(200);
    const acp = await call(SHOP, 'POST', ACP, { items: [{ id: `offer:claude#${ALICE}:book` }], currency: 'EUR' });
    expect(acp.status).toBe(201);
    expect((await call(SHOP, 'GET', `${ACP}/${acp.body.id}`)).status).toBe(200);
    const ucp = await call(SHOP, 'POST', UCP, { line_items: [{ item: { id: `offer:claude#${ALICE}:book` } }], currency: 'EUR' });
    expect(ucp.status).toBe(201);
    const made = ucp.body.checkout_session.id as string;
    expect((await call(SHOP, 'PATCH', `${UCP}/${made}`, { cancel: true })).body.checkout_session.status).toBe('cancelled');
  });

  it('the person and the person\'s agent list, read, change, cancel and remove every one', async () => {
    const [byPerson, byAgent, byApp] = [await open(PERSON), await open(AGENT), await open(SHOP)];
    for (const as of [PERSON, AGENT]) {
      expect(await listed(as)).toEqual([byPerson, byAgent, byApp].sort());
      for (const id of [byPerson, byAgent, byApp]) {
        expect((await call(as, 'GET', `${NATIVE}/${id}`)).status).toBe(200);
        expect((await call(as, 'PATCH', `${NATIVE}/${id}`, { items: PEN.items })).status).toBe(200);
      }
    }
    expect((await call(AGENT, 'PATCH', `${NATIVE}/${byApp}`, { cancel: true })).status).toBe(200);
    expect((await call(PERSON, 'DELETE', `${NATIVE}/${byAgent}`)).status).toBe(200);
  });

  it('an app the person let spend completes a checkout the person opened', async () => {
    const id = await open(PERSON);
    expect((await call(SHOP, 'POST', `${NATIVE}/${id}/complete`, CARD)).body.data.session.status).toBe('completed');
  });

  it('the seller\'s order does not say which app the buyer used', async () => {
    const id = await open(SHOP);
    await call(SHOP, 'POST', `${NATIVE}/${id}/complete`, CARD);
    expect((await shop.read(id)).openedBy).toEqual({ app: 'alice/shop.html', grant: 'g-shop' });
    expect(await orderOf(shop.storage, ALICE, id)).not.toHaveProperty('openedBy');
  });
});
