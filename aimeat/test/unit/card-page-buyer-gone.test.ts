/**
 * @file test/unit/card-page-buyer-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person buys an app's tool with a card, pays on Stripe's page and closes the browser
 *   there. The tool runs an extension action, which runs as the buyer over POST /v1/ext/…, and Stripe's
 *   notice carries no sign-in of the buyer. Until 2026-12-24 every such purchase failed to deliver and
 *   was refunded. The node now runs it as the buyer who opened the page (commerce/card-page-opener.ts),
 *   with what that opener holds now and nothing more.
 *
 *   Real SQLite, the real card page route, the real extension route and sandbox, and real tokens;
 *   Stripe is test/helpers/fake-stripe.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/card-page-buyer-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');
const { initNodeKeys, initRevocationStorage, issueJWT } = await import('../../src/auth/jwt.js');
const { initSessionAuth, optionalAuth } = await import('../../src/auth/middleware.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { registerInProcessApp, noteListeningServer } = await import('../../src/services/request/injector.js');
const { extensionsRouter } = await import('../../src/routes/extensions.js');
const { commerceRouter } = await import('../../src/routes/commerce.js');
const { runCapabilityAggregation } = await import('../../src/services/capabilities/aggregator.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { registerSellableResolver, appToolSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { stripeCheckoutHandler } = await import('../../src/commerce/stripe-checkout.js');
const { completeFromStripeCheckout } = await import('../../src/commerce/stripe-checkout-complete.js');
const { getSession } = await import('../../src/commerce/session-service.js');
type Storage = import('../../src/storage/interface.js').Storage;
type AimeatConfig = import('../../src/config.js').AimeatConfig;

const NODE = 'unit-gone-001';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const now = new Date().toISOString();
const SCRIPT = 'export default async function (ctx, input) { return { said: input.say, to: ctx.caller.gaii }; }';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

const put = (ownerGaii: string, key: string, value: unknown, visibility: string) => storage.setMemory({
  key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
} as never);

beforeAll(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: null, commerceFeePercent: 0 } as AimeatConfig;
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now } as never);
    await storage.creditBalance(`${name}@${NODE}`, 1000);
  }
  await put(ALICE, 'commerce.psp', { provider: 'stripe', secretKey: 'sk_test_stand_in' }, 'private');
  await storage.createExtension({
    name: 'greeter', version: '1.0.0', description: 'Greets', author: 'alice', status: 'active', requiredApis: [],
    actions: [{ id: 'greet', method: 'POST', path: '/greet', description: 'Greet', auth: 'authenticated', inputSchema: {}, outputSchema: {}, scriptContent: SCRIPT }],
    config: {}, limits: { memoryMb: 32, timeoutMs: 5000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: now,
  } as never);
  await runCapabilityAggregation(config, storage);
  await put(ALICE, 'apps.shop.html.tools', { tools: [
    { name: 'greet', description: 'Greets you', action_id: 'ext:greeter:greet', priceMoney: { amount: 5_000_000, currency: 'EUR' } },
  ] }, 'public');
  registerPaymentHandler(stripeCheckoutHandler(config));
  registerSellableResolver(appToolSellableResolver());

  const app = express();
  app.use(express.json());
  app.use(optionalAuth());
  app.use(commerceRouter(config, storage));
  app.use(extensionsRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  config.port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${config.port}`;
  registerInProcessApp(config.port, app);
  noteListeningServer(config.port, server);
}, 60_000);
afterAll(async () => { await new Promise(r => server.close(r)); });
beforeEach(() => stripe.reset());

const post = async (path: string, token: string, body: unknown) => {
  const res = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as { data?: any; error?: { code: string; message: string } } };
};
const bobSignedIn = () => issueJWT({ sub: 'bob', owner: 'bob', node: NODE, roles: ['owner'] }, 600);

/** Open the checkout and its card page as `token`, and pay on the page. Answers the checkout and the page. */
async function paidOnThePage(token: string): Promise<{ id: string; page: string }> {
  const opened = await post('/v1/commerce/checkout-sessions', token, { currency: 'EUR', items: [{ kind: 'app-tool', app: 'alice/shop.html', tool: 'greet', input: { say: 'hello' } }] });
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  const id = opened.body.data.session.id as string;
  const card = await post(`/v1/commerce/checkout-sessions/${id}/card`, token, { return_url: 'https://shop.test/back' });
  expect(card.status, JSON.stringify(card.body)).toBe(200);
  const page = card.body.data.stripe_session as string;
  stripe.payPage(page);
  return { id, page };
}
/** Stripe tells the node that the page was paid. Nobody comes back. */
const stripeTells = (page: string) => {
  const p = stripe.pages.get(page)!;
  return completeFromStripeCheckout(storage, config, ALICE, { id: p.id, metadata: p.metadata, payment_status: 'paid', payment_intent: p.intent?.id, amount_total: p.amount });
};

/** An app bob approved with these words. */
async function appOf(grantId: string, scopes: string[]): Promise<string> {
  await storage.createAppGrant({
    grantId, app: `alice/${grantId}.html`, appName: 'Shop', appOrigin: 'https://shop.test', owner: 'bob', gaii: BOB, scopes, revoked: false, createdAt: now, updatedAt: now,
  } as never);
  return issueJWT({ sub: BOB, owner: 'bob', node: NODE, roles: ['app'], scopes, app_grant: grantId, app: `alice/${grantId}.html` }, 600);
}

describe('a buyer who pays on the card page and never comes back', () => {
  it('gets the tool they paid for, run as themselves, and the seller keeps the payment', async () => {
    const { id, page } = await paidOnThePage(await bobSignedIn());
    expect(await stripeTells(page)).toBe('checkout_completed');
    const s = (await getSession(storage, BOB, id, config))!;
    expect(s.status).toBe('completed');
    expect(s.fulfillment?.results?.[0]?.result).toMatchObject({ said: 'hello', to: BOB });
    expect(stripe.held()).toBe(500);
  });

  it('gets it also when they paid inside an app they approved', async () => {
    const { id, page } = await paidOnThePage(await appOf('g-whole', ['contract:spend', 'ext:invoke']));
    expect(await stripeTells(page)).toBe('checkout_completed');
    expect((await getSession(storage, BOB, id, config))!.fulfillment?.results?.[0]?.result).toMatchObject({ said: 'hello' });
  });

  it('the finished checkout and the seller\'s order do not say who opened the page', async () => {
    const { id, page } = await paidOnThePage(await bobSignedIn());
    await stripeTells(page);
    expect(JSON.stringify((await storage.getMemory(BOB, `commerce.session.${id}`))!.value)).not.toContain('cardPageOpeners');
    expect(JSON.stringify((await storage.getMemory(ALICE, `commerce.order.${id}`))!.value)).not.toContain('cardPageOpeners');
  });
});

describe('the delivery carries no more than the opener of the page holds', () => {
  it('an app without the right to run an extension action delivers nothing, and the payment goes back', async () => {
    const { id, page } = await paidOnThePage(await appOf('g-narrow', ['contract:spend']));
    await stripeTells(page);
    expect((await getSession(storage, BOB, id, config))!.status).toBe('open');
    expect(stripe.held()).toBe(0);
  });

  it('an app the person removed before Stripe told delivers nothing, and the payment goes back', async () => {
    const { page } = await paidOnThePage(await appOf('g-gone', ['contract:spend', 'ext:invoke']));
    await storage.updateAppGrant('g-gone', { revoked: true });
    await stripeTells(page);
    expect(stripe.held()).toBe(0);
  });

  it('a cart that was changed after the page was opened is not run in the person\'s name', async () => {
    const { id, page } = await paidOnThePage(await bobSignedIn());
    const rec = (await storage.getMemory(BOB, `commerce.session.${id}`))!;
    const value = structuredClone(rec.value) as { items: Array<{ input: unknown }> };
    value.items[0]!.input = { say: 'something else' };
    await storage.setMemory({ ...rec, value, version: rec.version + 1 } as never);
    await stripeTells(page);
    expect((await getSession(storage, BOB, id, config))!.status).toBe('open');
    expect(stripe.held()).toBe(0);
  });

  it('a word the person took from the app after the page was opened is not used', async () => {
    const { page } = await paidOnThePage(await appOf('g-less', ['contract:spend', 'ext:invoke']));
    await storage.updateAppGrant('g-less', { scopes: ['contract:spend'] } as never);
    await stripeTells(page);
    expect(stripe.held()).toBe(0);
  });
});
