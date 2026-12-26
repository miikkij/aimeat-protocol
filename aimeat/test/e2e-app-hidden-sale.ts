/**
 * @file test/e2e-app-hidden-sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app the operator hid opens no new sale (security review portion 22: C2,
 *   F-8caf6a103a, remark 2). The suite runs a node in this process on the run's backend, so it can
 *   read the owner's shopping feed and drive the renewal with a clock; money moves on the test money
 *   rail.
 *
 *   Attack: after the hide, the app's product list and membership page answer 404, a product purchase,
 *   a membership bought without an account, a checkout membership line and a checkout app-tool line
 *   are refused before anything is kept, the owner's shopping feed leaves the app's products out, and
 *   the seller, who is not the operator, cannot lift the hide.
 *   Usage kept: a membership bought before the hide renews; a product purchase and a membership
 *   purchase opened before the hide are completed; the owner's other app, not hidden, sells its
 *   products, its membership and its tool as before, and the feed lists its product.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-hidden-sale
 * @version-history
 *   2026-12-26 — 1d: a tool of the hidden app answers APP_TOOLS_NOT_FOUND, as an app that is not there does.
 *   2026-12-16 — 1f: the seller's own attempt to lift the hide is refused, then read back.
 *   2026-12-16 — Initial (security review portion 22).
 */
import { runSubscriptionRenewals } from '../src/commerce/subscriptions.js';
import { listOwnerProducts } from '../src/services/visibility/merchant-feed.js';
import { getFeedSettings } from '../src/services/visibility/merchant-feed-settings.js';
import { runAsNode } from '../src/utils/gaii.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, assert, expectRefusal, finish, json as runnerJson, test } from './helpers/harness.js';

const PORT = suitePort(31500, RUNNER_BASE);
const BASE = `http://127.0.0.1:${PORT}`;
const NODE_ID = `hiddensale-${PORT}`;
const DAY = 86_400_000;

const json = (path: string, opts: RequestInit = {}) => runnerJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown) => String(JSON.stringify(v)).slice(0, 300);

console.log('\n=== A hidden app sells nothing new ===\n');
const node = await bootNode({ port: PORT, nodeId: NODE_ID, configure: (c) => { c.testMoneyHandler = true; } });

const stamp = Date.now().toString(36);
const CLUB = 'club.html';   // the app the operator hides
const SHOP = 'shop.html';   // the owner's other app, not hidden
const ROLE = 'member';
const PRICE = 4_900_000;
const TOOL = 'brief';
const RETURN = 'https://club.apps.example.test/?back=1';
type Person = { name: string; ghii: string; token: string };
let operator!: Person, seller!: Person, buyer!: Person, buyer2!: Person;
let openProduct = '', openGuest = '';

const reg = async (n: string): Promise<Person> => { const o = await registerOwner(BASE, `${n}${stamp}`); return { name: o.name, ghii: o.ghii, token: o.token }; };
const appBase = (file: string) => `/v1/apps/${seller.name}/${file}`;
const buyProduct = (file: string) => json(`${appBase(file)}/purchases`, { method: 'POST', body: JSON.stringify({ product: 'card', return_url: RETURN }) });
const payProduct = (file: string, id: string) => json(`${appBase(file)}/purchases/${id}/complete`, { method: 'POST', body: JSON.stringify({ handler: 'test.money', instrument: 'testpm' }) });
const openGuestBuy = (file: string, email: string) => json(`${appBase(file)}/membership/guest`, { method: 'POST', body: JSON.stringify({ role: ROLE, email, return_url: RETURN }) });
const payGuest = (file: string, id: string) => json(`${appBase(file)}/membership/guest/complete`, { method: 'POST', body: JSON.stringify({ purchase: id, handler: 'test.money', instrument: 'testpm' }) });
const openCheckout = (p: Person, item: Record<string, unknown>) => json('/v1/commerce/checkout-sessions', {
  method: 'POST', headers: auth(p.token), body: JSON.stringify({ currency: 'EUR', items: [item] }) });
const membershipLine = (file: string) => ({ kind: 'membership', app: `${seller.name}/${file}`, tool: ROLE, input: { auto_renew: true } });
const toolLine = (file: string) => ({ kind: 'app-tool', app: `${seller.name}/${file}`, tool: TOOL, input: { q: 'x' } });
async function buyMembership(p: Person, file: string) {
  const open = await openCheckout(p, membershipLine(file));
  if (open.status !== 201) return open;
  return json(`/v1/commerce/checkout-sessions/${open.body.data.session.id}/complete`, {
    method: 'POST', headers: auth(p.token), body: JSON.stringify({ payment: { handler: 'test.money', instrument: 'testpm' } }) });
}
const sessionsOf = async (p: Person): Promise<any[]> => (await json('/v1/commerce/checkout-sessions', { headers: auth(p.token) })).body.data.sessions as any[];
const openSales = async (file: string): Promise<any[]> =>
  (await json(`${appBase(file)}/purchases?status=open`, { headers: auth(seller.token) })).body.data.purchases as any[];
const guestPurchases = async (): Promise<number> => (await node.storage.listAllMemory({ prefix: 'appmempur.', limit: 1000 })).items.length;
/** The skus of the seller's shopping feed, listed or left out for a price reason. */
async function feedSkus(): Promise<string[]> {
  const settings = await getFeedSettings(node.storage, seller.ghii);
  const listing = await runAsNode(NODE_ID, () => listOwnerProducts(node.storage, node.config, seller.ghii, settings, 'any'));
  return [...listing.products.map(p => p.sku), ...listing.skipped.map(s => s.sku)];
}
const productSku = (file: string) => `app-product:${seller.name}/${file}:card`;

try {
  console.log('Setup');
  await test('A seller with two apps that each sell a product, a membership and a tool; two buyers; the operator', async () => {
    operator = await reg('hidop');   // the first account of a fresh node is its operator
    seller = await reg('hidseller');
    buyer = await reg('hidbuyer');
    buyer2 = await reg('hidbuyertwo');
    const schema = { type: 'object', properties: { q: { type: 'string' } } };
    for (const file of [CLUB, SHOP]) {
      const pub = await json('/v1/apps', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({
        filename: file, name: file, description: 'hidden sale e2e',
        content: Buffer.from(`<!doctype html><title>${file}</title><p>${file}`, 'utf8').toString('base64') }) });
      assert(pub.status === 201, `publish ${file}: ${pub.status} ${short(pub.body?.error)}`);
      const products = await json(`${appBase(file)}/products`, { method: 'PUT', headers: auth(seller.token),
        body: JSON.stringify({ products: [{ id: 'card', title: 'Card', amount: 5_000_000, currency: 'EUR' }], open: true }) });
      assert(products.status === 200 && products.body.data.open === true, `products ${file}: ${products.status} ${short(products.body?.error)}`);
      const plan = await json(`${appBase(file)}/members/plan`, { method: 'PUT', headers: auth(seller.token), body: JSON.stringify({
        roles: {}, terms: { [ROLE]: { days: 30 } }, sale: { [ROLE]: { amount: PRICE, currency: 'EUR', renews: true } } }) });
      assert(plan.status === 200, `plan ${file}: ${plan.status} ${short(plan.body?.error)}`);
      const tools = await json('/v1/memory', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({
        key: `apps.${file}.tools`, visibility: 'public',
        value: { version: 1, tools: [{ name: TOOL, description: 'a brief', inputSchema: schema, outputSchema: schema, priceMoney: { amount: 2_000_000, currency: 'EUR' } }] } }) });
      assert(tools.status === 201, `tools ${file}: ${tools.status} ${short(tools.body?.error)}`);
    }
    assert(operator.token.length > 0, 'the operator exists');
  });

  let paidUntil = '';
  await test('Before the hide: the buyer is a paying member of the club, and a product purchase and a membership purchase are open', async () => {
    const done = await buyMembership(buyer, CLUB);
    assert(done.status === 200, `membership ${done.status}: ${short(done.body?.error)}`);
    paidUntil = done.body.data.session.fulfillment.results[0].result.membership.until;
    const p = await buyProduct(CLUB);
    assert(p.status === 201 && p.body.data.test_money === true, `product purchase opened: ${p.status} ${short(p.body?.error)}`);
    openProduct = p.body.data.purchase;
    const g = await openGuestBuy(CLUB, `pending.${stamp}@example.com`);
    assert(g.status === 201, `guest purchase opened: ${g.status} ${short(g.body?.error)}`);
    openGuest = g.body.data.purchase;
    const skus = await feedSkus();
    assert(skus.includes(productSku(CLUB)) && skus.includes(productSku(SHOP)), `the feed names both products: ${short(skus)}`);
  });

  await test('The operator hides the club', async () => {
    const hide = await json(`/v1/admin/apps/${seller.name}/${CLUB}/moderate`, { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ hidden: true, reason: 'hidden sale suite' }) });
    assert(hide.status === 200 && hide.body.data?.operator_hidden === true, `hide: ${hide.status} ${short(hide.body)}`);
  });

  console.log('\n1. The hidden app opens no new sale');
  await test('1a. ATTACK: its product list and its membership page answer as a missing app', async () => {
    expectRefusal(await json(`${appBase(CLUB)}/products`), 404, 'NOT_FOUND');
    expectRefusal(await json(`${appBase(CLUB)}/membership`, { headers: auth(buyer2.token) }), 404, 'NOT_FOUND');
    // The refusal is the hidden app's alone: the owner's other app answers both.
    const other = await json(`${appBase(SHOP)}/membership`, { headers: auth(buyer2.token) });
    assert(other.status === 200 && (other.body.data.for_sale as any[]).some(r => r.role === ROLE), `the other app's page: ${short(other.body)}`);
  });

  await test('1b. ATTACK: a product purchase is refused, and no purchase is kept', async () => {
    const before = (await openSales(CLUB)).length;
    expectRefusal(await buyProduct(CLUB), 404, 'NOT_FOUND');
    const after = await openSales(CLUB);
    assert(after.length === before, `no new open purchase: ${before} -> ${after.length}`);
  });

  await test('1c. ATTACK: a membership bought without an account is refused, and no purchase is kept', async () => {
    const before = await guestPurchases();
    expectRefusal(await openGuestBuy(CLUB, `late.${stamp}@example.com`), 404, 'NOT_FOUND');
    assert(await guestPurchases() === before, 'no new guest purchase record');
  });

  await test('1d. ATTACK: a checkout membership line and a checkout app-tool line are refused, and no session is kept', async () => {
    const before = (await sessionsOf(buyer2)).length;
    expectRefusal(await openCheckout(buyer2, membershipLine(CLUB)), 404, 'APP_NOT_FOUND');
    expectRefusal(await openCheckout(buyer2, toolLine(CLUB)), 404, 'APP_TOOLS_NOT_FOUND');
    assert((await sessionsOf(buyer2)).length === before, 'no checkout session was kept');
  });

  await test('1e. ATTACK: the owner\'s shopping feed leaves the hidden app\'s product out', async () => {
    const skus = await feedSkus();
    assert(!skus.includes(productSku(CLUB)), `the hidden app's product is not in the feed: ${short(skus)}`);
  });

  await test('1f. ATTACK: the seller, who is not the operator, cannot lift the hide, and the club still sells nothing', async () => {
    const lift = await json(`/v1/admin/apps/${seller.name}/${CLUB}/moderate`, { method: 'POST', headers: auth(seller.token),
      body: JSON.stringify({ hidden: false }) });
    expectRefusal(lift, 403, 'ACCESS_DENIED');
    // Read-back: the club is still hidden.
    expectRefusal(await json(`${appBase(CLUB)}/products`), 404, 'NOT_FOUND');
    assert(!(await feedSkus()).includes(productSku(CLUB)), 'the hidden app\'s product is still out of the feed');
  });

  console.log('\n2. What was bought before the hide, and the owner\'s other app');
  await test('2a. USE: the membership bought before the hide renews', async () => {
    const outs = await runAsNode(NODE_ID, () => runSubscriptionRenewals(node.storage, node.config, Date.parse(paidUntil) - 2 * DAY));
    const o = outs.find(x => x.buyer === buyer.ghii);
    assert(o?.result === 'renewed', `renewed: ${short(o)}`);
    const subs = await json('/v1/commerce/subscriptions', { headers: auth(buyer.token) });
    const sub = (subs.body.data.subscriptions as any[]).find(s => s.kind === 'membership');
    assert(Math.abs(Date.parse(sub?.active_until) - (Date.parse(paidUntil) + 30 * DAY)) < 1000, `the period moved on: ${short(sub)}`);
  });

  await test('2b. USE: the product purchase and the membership purchase opened before the hide are completed', async () => {
    const p = await payProduct(CLUB, openProduct);
    assert(p.status === 200 && p.body.data.paid === true, `product paid: ${p.status} ${short(p.body?.error ?? p.body?.data)}`);
    const read = await json(`${appBase(CLUB)}/purchases/${openProduct}`);
    assert(read.body.data?.paid === true, `the holder reads it paid: ${short(read.body)}`);
    const g = await payGuest(CLUB, openGuest);
    assert(g.status === 200, `guest membership delivered: ${g.status} ${short(g.body?.error ?? g.body?.data)}`);
    const roster = await json(`${appBase(CLUB)}/members`, { headers: auth(seller.token) });
    assert(((roster.body.data?.invites ?? []) as any[]).some(i => i.emailShown === `pending.${stamp}@example.com`), `the paid invitation: ${short(roster.body.data)}`);
  });

  await test('2c. USE: the owner\'s other app sells its product, its membership and its tool, and the feed lists its product', async () => {
    const list = await json(`${appBase(SHOP)}/products`);
    assert(list.status === 200 && list.body.data.products.length === 1, `products: ${short(list.body)}`);
    const p = await buyProduct(SHOP);
    assert(p.status === 201, `product purchase: ${p.status} ${short(p.body?.error)}`);
    const paid = await payProduct(SHOP, p.body.data.purchase);
    assert(paid.body.data?.paid === true, `paid: ${short(paid.body)}`);
    const m = await buyMembership(buyer2, SHOP);
    assert(m.status === 200 && m.body.data.session.fulfillment.results[0].result.membership.role === ROLE, `membership: ${m.status} ${short(m.body?.error)}`);
    const t = await openCheckout(buyer2, toolLine(SHOP));
    assert(t.status === 201, `tool line: ${t.status} ${short(t.body?.error)}`);
    assert((await feedSkus()).includes(productSku(SHOP)), 'the feed lists the other app\'s product');
  });
} finally {
  await new Promise<void>((r) => node.server.close(() => r()));
}
finish();
