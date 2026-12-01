/**
 * @file test/e2e-app-product-sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app sells one product once, to a buyer with no account (services/app/products.ts,
 *   commerce/product-sale.ts, routes/apps/products.ts). The suite runs a node in this process on the
 *   run's backend, so it can run the sweep with a clock; money moves on the test money rail, and a
 *   refund arrives as a webhook delivery signed with the seller's own secret.
 *
 *     1. The owner declares products; a price is public; nothing sells until the sale is opened.
 *     2. A visitor buys one thing: the purchase is paid for that thing and no other.
 *     3. A pack covers several things: the same thing again keeps its place, one too many is refused.
 *     4. The app's extension reads the paid purchases a call presents (ctx.caller.purchases).
 *     5. The owner reads the sales and the sale check; nobody else does.
 *     6. A refund on the seller's webhook ends the purchase it paid for; another seller's does not.
 *     7. A live key closes every test purchase; the test money rail does not complete a card seller's.
 *     8. The sweep removes what was never paid and what ended; a paid purchase with no end stays.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-product-sale
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import { createHmac, randomBytes } from 'node:crypto';
import { sweepProductPurchases } from '../src/commerce/product-sale.js';
import { bootNode } from './helpers/boot-node.js';
import { registerOwner } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, assert, expectRefusal, finish, json as runnerJson, test } from './helpers/harness.js';

const PORT = Number(new URL(RUNNER_BASE).port || '40251') + 273;
const BASE = `http://127.0.0.1:${PORT}`;
const NODE_ID = `prodsale-${PORT}`;
const DAY = 86_400_000;

const json = (path: string, opts: RequestInit = {}) => runnerJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== Selling one product of an app, once ===\n');
const node = await bootNode({ port: PORT, nodeId: NODE_ID, configure: (c) => { c.testMoneyHandler = true; } });

const stamp = Date.now().toString(36);
const APP = 'cards.html';
const WEBHOOK_SECRET = `whsec_${randomBytes(12).toString('hex')}`;
const RETURN = 'https://cards.apps.example.test/?card=1';
type Person = { name: string; ghii: string; token: string };
let operator!: Person, seller!: Person, sellerB!: Person, stranger!: Person;
let ext = '';
let card = '', pack = '', neverPaid = '', lateTestMoney = '', atB = '';

const reg = async (n: string): Promise<Person> => { const o = await registerOwner(BASE, `${n}${stamp}`); return { name: o.name, ghii: o.ghii, token: o.token }; };
const base = (s: Person = seller) => `/v1/apps/${s.name}/${APP}`;
const PRODUCTS = [
  { id: 'card', title: 'Christmas card', amount: 5_000_000, currency: 'EUR' },
  { id: 'pack', title: 'Five cards', description: 'Five cards for the price of three', amount: 15_000_000, currency: 'EUR', uses: 5, valid_days: 30 },
];
const declare = (body: Record<string, unknown>, token: string | null = seller.token, s: Person = seller) =>
  json(`/v1/apps/${s.name}/${APP}/products`, { method: 'PUT', headers: token ? auth(token) : {}, body: JSON.stringify(body) });
/** The owner's reads, as whoever holds `token` (nobody when null). */
const sales = (token: string | null, q = '') => json(`/v1/apps/${seller.name}/${APP}/purchases` + q, { headers: token ? auth(token) : {} });
const saleCheck = (token: string | null) => json(`/v1/apps/${seller.name}/${APP}/sale-check`, { headers: token ? auth(token) : {} });
/** A purchase opened as a visitor does it: no session. */
const buy = (body: Record<string, unknown>, s: Person = seller) =>
  json(`${base(s)}/purchases`, { method: 'POST', body: JSON.stringify({ return_url: RETURN, ...body }) });
const pay = (id: string, s: Person = seller) =>
  json(`${base(s)}/purchases/${id}/complete`, { method: 'POST', body: JSON.stringify({ handler: 'test.money', instrument: 'testpm' }) });
const read = (id: string, s: Person = seller) => json(`${base(s)}/purchases/${id}`);
const use = (id: string, ref: string) => json(`${base()}/purchases/${id}/use`, { method: 'POST', body: JSON.stringify({ ref }) });
/** The app's extension, called by a visitor who presents purchase ids. */
const gate = (ids: string[], token?: string) => json(`/v1/ext/${ext}/open`, {
  method: 'POST', headers: { ...(token ? auth(token) : {}), ...(ids.length ? { 'X-AIMEAT-Purchases': ids.join(',') } : {}) }, body: '{}' });
/** What the extension's run saw for the ids a visitor presented. */
const gated = async (ids: string[]): Promise<any[]> => { const r = await gate(ids); return ((r.body.data?.result ?? r.body.data)?.purchases ?? null) as any[]; };
/** A Stripe event, signed with a webhook secret the way Stripe signs it. */
function stripeDelivery(owner: string, event: Record<string, unknown>, secret = WEBHOOK_SECRET) {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return json(`/v1/commerce/webhooks/stripe/${owner}`, { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body });
}
const storeKey = (p: Person, key: string, secret = WEBHOOK_SECRET) => json('/v1/commerce/payout/stripe', {
  method: 'PUT', headers: auth(p.token), body: JSON.stringify({ secret_key: key, webhook_secret: secret }) });

try {
  console.log('Setup');
  await test('Two sellers with an app each, a stranger, and the extension that gates the first app', async () => {
    operator = await reg('prodop');   // the first account of a fresh node is its operator; the seller is somebody else
    seller = await reg('prodseller');
    sellerB = await reg('prodsellerb');
    stranger = await reg('prodstranger');
    for (const s of [seller, sellerB]) {
      const pub = await json('/v1/apps', { method: 'POST', headers: auth(s.token), body: JSON.stringify({
        filename: APP, name: 'Cards', description: 'product sale e2e',
        content: Buffer.from('<!doctype html><title>cards</title><p>cards', 'utf8').toString('base64') }) });
      assert(pub.status === 200 || pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    }
    ext = `prodext${stamp}`;
    const manifest = [
      'metadata:', `  name: ${ext}`, '  version: 1.0.0', '  description: product sale fixture', '  author: t',
      'config:', '  app:', '    type: string', `    default: ${seller.name}/${APP}`,
      'actions:', '  - id: open', '    method: POST', '    path: /open', '    public: true',
      '    input: { type: object }', '    output: { type: object }', '    script: open.js',
    ].join('\n');
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({
      manifest, scripts: { 'open.js': 'export default async function (ctx) { return { purchases: ctx.caller.purchases || [], anonymous: !!ctx.caller.anonymous }; }' } }) });
    assert(inst.status === 200 || inst.status === 201, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    assert((await json(`/v1/extensions/${ext}/activate`, { method: 'POST', headers: auth(seller.token), body: '{}' })).status === 200, 'activate');
    assert(operator.token.length > 0, 'the operator exists');
  });

  console.log('\n1. The owner declares what the app sells');
  await test('1a. FAILURE: another owner cannot declare products for the app, and nobody can without signing in', async () => {
    const theirs = await declare({ products: PRODUCTS }, stranger.token);
    assert(theirs.status === 403 && theirs.body.error.code === 'FORBIDDEN', `a stranger: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
    const nobody = await declare({ products: PRODUCTS }, null);
    assert(nobody.status === 401, `nobody: ${nobody.status}`);
  });

  await test('1b. FAILURE: a malformed product is refused with the field it is about, and nothing is stored', async () => {
    const bad = await declare({ products: [{ id: 'Card!', title: 'x', amount: 5.5, currency: 'SEK', uses: 0 }] });
    // The route's contract refuses a field of the wrong shape before the service reads it.
    expectRefusal(bad, 400, 'VALIDATION_ERROR');
    assert(JSON.stringify(bad.body.error).includes('products.0.id'), `names the field: ${JSON.stringify(bad.body.error)}`);
    // What only the service can know (the same id twice) is its own refusal, in one sentence.
    const twice = await declare({ products: [PRODUCTS[0], PRODUCTS[0]] });
    expectRefusal(twice, 400, 'INVALID_INPUT');
    assert(/given twice/.test(twice.body.error.message), `says why: ${twice.body.error.message}`);
    const extra = await declare({ products: [{ ...PRODUCTS[0], price: 5 }] });
    assert(extra.status === 400 && JSON.stringify(extra.body.error).includes('price'), `a field a product does not take: ${extra.status} ${JSON.stringify(extra.body?.error)}`);
    const seen = await json(`${base()}/products`);
    assert(seen.status === 200 && seen.body.data.products.length === 0, `nothing stored: ${JSON.stringify(seen.body.data)}`);
  });

  await test('1c. The owner declares two products; anyone reads them, the seller and that the sale is not open', async () => {
    const put = await declare({ products: PRODUCTS });
    assert(put.status === 200, `declare ${put.status}: ${JSON.stringify(put.body?.error)}`);
    assert(put.body.data.open === false, 'a new record sells nothing yet');
    const seen = await json(`${base()}/products`);
    const d = seen.body.data;
    assert(d.open === false && d.mode === 'test' && d.seller.name === seller.name, `the public read: ${JSON.stringify(d)}`);
    const p = (d.products as any[]).find(x => x.id === 'pack');
    assert(p.amount === 15_000_000 && p.currency === 'EUR' && p.uses === 5 && p.valid_days === 30, `the pack: ${JSON.stringify(p)}`);
    assert((d.products as any[]).find(x => x.id === 'card').uses === 1, 'uses defaults to 1');
  });

  await test('1d. FAILURE: a purchase before the sale is open is refused, and no purchase is kept', async () => {
    expectRefusal(await buy({ product: 'card', ref: 'greeting-1' }), 409, 'SALE_NOT_OPEN');
    const open = await sales(seller.token, '?status=open');
    assert(open.status === 200 && open.body.data.purchases.length === 0, `no purchase: ${JSON.stringify(open.body.data)}`);
  });

  await test('1e. Opening the sale answers with the sale check; a later write that leaves `open` out keeps it open', async () => {
    const open = await declare({ products: PRODUCTS, open: true });
    assert(open.status === 200 && open.body.data.open === true, `open ${open.status}`);
    assert(open.body.data.sale_check.mode === 'test-money' && open.body.data.sale_check.ready === true, `the check: ${JSON.stringify(open.body.data.sale_check)}`);
    const again = await declare({ products: PRODUCTS });
    assert(again.body.data.open === true, 'still open');
    const b = await declare({ products: PRODUCTS, open: true }, sellerB.token, sellerB);
    assert(b.status === 200, `seller B declares the same products: ${b.status}`);
  });

  console.log('\n2. A visitor buys one thing');
  await test('2a. No account: the purchase opens, is not paid, and the payment makes it paid for that one thing', async () => {
    const open = await buy({ product: 'card', ref: 'greeting-1', email: 'buyer@example.test' });
    assert(open.status === 201 && open.body.data.test_money === true && open.body.data.url === null, `open ${open.status}: ${JSON.stringify(open.body)}`);
    card = open.body.data.purchase;
    assert(/^ap_[a-f0-9]{24}$/.test(card), `the id: ${card}`);
    const before = await read(card);
    assert(before.body.data.paid === false && before.body.data.reason === 'OPEN', `before: ${JSON.stringify(before.body.data)}`);
    const done = await pay(card);
    assert(done.status === 200, `pay ${done.status}: ${JSON.stringify(done.body?.error)}`);
    const v = done.body.data;
    assert(v.paid === true && v.product === 'card' && v.test === true, `paid: ${JSON.stringify(v)}`);
    assert(JSON.stringify(v.refs) === '["greeting-1"]' && v.uses === 1 && v.uses_left === 0 && v.valid_until === null, `covers one thing: ${JSON.stringify(v)}`);
    // The address only filled in the card page: no read of the purchase carries it.
    assert(!JSON.stringify((await read(card)).body).includes('buyer@example.test'), 'the address is not kept');
  });

  await test('2b. Completing it again answers the same purchase and charges nothing more', async () => {
    const again = await pay(card);
    assert(again.status === 200 && again.body.data.paid === true, `again ${again.status}`);
    const paid = await sales(seller.token, '?status=paid');
    assert(paid.body.data.purchases.filter((p: any) => p.purchase === card).length === 1, 'one paid purchase');
  });

  await test('2c. FAILURE: the payment opens no other thing; the same thing again is answered as before', async () => {
    expectRefusal(await use(card, 'greeting-2'), 409, 'USES_SPENT');
    const same = await use(card, 'greeting-1');
    assert(same.status === 200 && JSON.stringify(same.body.data.refs) === '["greeting-1"]', `same: ${JSON.stringify(same.body.data)}`);
    expectRefusal(await use(card, 'has a space'), 400, 'INVALID_INPUT');
  });

  await test('2d. FAILURE: an unknown product, an unknown purchase, and a purchase asked under another app', async () => {
    expectRefusal(await buy({ product: 'nothing' }), 404, 'PRODUCT_NOT_FOUND');
    expectRefusal(await read('ap_000000000000000000000000'), 404, 'NOT_FOUND');
    expectRefusal(await read('not-an-id'), 404, 'NOT_FOUND');
    // The same id under seller B's app: the id belongs to the app that sold it.
    expectRefusal(await read(card, sellerB), 404, 'NOT_FOUND');
    expectRefusal(await pay(card, sellerB), 404, 'NOT_FOUND');
    expectRefusal(await json(`/v1/apps/${seller.name}/missing.html/purchases/${card}`), 404, 'NOT_FOUND');
  });

  await test('2e. FAILURE: a purchase body with a field the route does not take, or no return address, is refused', async () => {
    expectRefusal(await buy({ product: 'card', amount: 1 }), 400, 'INVALID_INPUT');
    expectRefusal(await json(`${base()}/purchases`, { method: 'POST', body: JSON.stringify({ product: 'card' }) }), 400, 'INVALID_INPUT');
    expectRefusal(await use(card, ''), 400, 'INVALID_INPUT');
  });

  console.log('\n3. A pack');
  await test('3a. One payment covers five things: each takes a place, the same one again takes none, a sixth is refused', async () => {
    const open = await buy({ product: 'pack' });
    pack = open.body.data.purchase;
    expectRefusal(await use(pack, 'card-a'), 402, 'NOT_PAID');
    const done = await pay(pack);
    assert(done.body.data.paid === true && done.body.data.uses_left === 5 && done.body.data.refs.length === 0, `pack: ${JSON.stringify(done.body.data)}`);
    for (const ref of ['card-a', 'card-b', 'card-c', 'card-d']) assert((await use(pack, ref)).status === 200, `use ${ref}`);
    const again = await use(pack, 'card-b');
    assert(again.body.data.uses_left === 1, `the same card keeps its place: ${JSON.stringify(again.body.data)}`);
    assert((await use(pack, 'card-e')).body.data.uses_left === 0, 'the fifth');
    expectRefusal(await use(pack, 'card-f'), 409, 'USES_SPENT');
    assert((await use(pack, 'card-a')).status === 200, 'a card already in the pack still answers');
  });

  await test('3b. The product\'s days give the purchase its end', async () => {
    const v = (await read(pack)).body.data;
    assert(Math.abs(Date.parse(v.valid_until) - (Date.now() + 30 * DAY)) < 120_000, `valid_until ${v.valid_until}`);
  });

  console.log('\n4. The app\'s extension');
  await test('4a. A visitor\'s call that presents a paid purchase gets it in ctx.caller.purchases, with what it covers', async () => {
    const r = await gate([card]);
    assert(r.status === 200, `call ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const out = r.body.data.result ?? r.body.data;
    assert(out.anonymous === true, `a visitor: ${JSON.stringify(out)}`);
    assert(out.purchases.length === 1 && out.purchases[0].purchase === card && out.purchases[0].product === 'card', `purchases: ${JSON.stringify(out.purchases)}`);
    assert(JSON.stringify(out.purchases[0].refs) === '["greeting-1"]' && out.purchases[0].test === true, `refs: ${JSON.stringify(out.purchases[0])}`);
    const signedIn = await gate([card, pack], stranger.token);
    const both = (signedIn.body.data.result ?? signedIn.body.data).purchases as any[];
    assert(both.length === 2, `a signed-in caller presents two: ${JSON.stringify(both)}`);
  });

  await test('4b. FAILURE: no header, an unpaid purchase, an invented id and another app\'s purchase give nothing', async () => {
    const none = await gate([]);
    assert((none.body.data.result ?? none.body.data).purchases.length === 0, 'no header, no purchase');
    neverPaid = (await buy({ product: 'card', ref: 'greeting-x' })).body.data.purchase;
    lateTestMoney = (await buy({ product: 'card', ref: 'greeting-y' })).body.data.purchase;
    atB = (await buy({ product: 'card', ref: 'greeting-1' }, sellerB)).body.data.purchase;
    assert((await pay(atB, sellerB)).body.data.paid === true, 'seller B sold one');
    const r = await gate([neverPaid, 'ap_ffffffffffffffffffffffff', atB, 'x']);
    assert((r.body.data.result ?? r.body.data).purchases.length === 0, `nothing: ${JSON.stringify(r.body.data)}`);
  });

  console.log('\n5. The owner\'s view');
  await test('5a. The owner reads the sales with their payments, in pages; a stranger and a visitor do not', async () => {
    const paid = await sales(seller.token, '?status=paid');
    assert(paid.status === 200, `sales ${paid.status}`);
    const rows = paid.body.data.purchases as any[];
    assert(rows.length === 2 && rows.every(r => r.paid === true && typeof r.payment === 'string' && r.payment), `two paid: ${JSON.stringify(rows)}`);
    assert(rows.find(r => r.purchase === pack).amount === 15_000_000, 'the pack\'s price');
    const page = await sales(seller.token, '?limit=1');
    assert(page.body.data.purchases.length <= 1 && page.body.data.has_more === true && page.body.data.total >= 4, `a page: ${JSON.stringify({ n: page.body.data.purchases.length, total: page.body.data.total })}`);
    const theirs = await sales(stranger.token);
    assert(theirs.status === 403 && theirs.body.error.code === 'FORBIDDEN', `a stranger reads the sales: ${theirs.status}`);
    const nobody = await sales(null);
    assert(nobody.status === 401, `nobody reads the sales: ${nobody.status}`);
  });

  await test('5b. The sale check names the mode, what is for sale and what is missing; a stranger does not read it', async () => {
    const check = await saleCheck(seller.token);
    assert(check.status === 200, `check ${check.status}: ${JSON.stringify(check.body?.error)}`);
    const c = check.body.data;
    assert(c.mode === 'test-money' && c.ready === true && c.sells.products_open === true, `the check: ${JSON.stringify(c)}`);
    const line = (id: string) => (c.lines as any[]).find(l => l.id === id);
    assert(line('payment').state === 'warn' && /Wallet/.test(line('payment').fix), `payment: ${JSON.stringify(line('payment'))}`);
    assert(line('for_sale').state === 'ok' && /card, pack/.test(line('for_sale').says), `for sale: ${JSON.stringify(line('for_sale'))}`);
    assert(line('legal').state === 'warn' && /terms/.test(line('legal').says), `legal: ${JSON.stringify(line('legal'))}`);
    const theirs = await saleCheck(stranger.token);
    assert(theirs.status === 403 && theirs.body.error.code === 'FORBIDDEN', `a stranger reads the check: ${theirs.status}`);
    const nobody = await saleCheck(null);
    assert(nobody.status === 401, `nobody reads the check: ${nobody.status}`);
    // An app that sells for money is asked for a seller's pages (services/app/legal.ts appSellsForMoney).
    const legal = await json(`${base()}/legal`, { headers: auth(seller.token) });
    assert(legal.body.data.readiness.recommended.includes('refunds'), `the legal readiness: ${JSON.stringify(legal.body.data.readiness)}`);
  });

  console.log('\n6. A refund');
  await test('6a. A full refund on the seller\'s webhook ends the purchase it paid for', async () => {
    const paid = await sales(seller.token, '?status=paid');
    const payment = (paid.body.data.purchases as any[]).find(r => r.purchase === card).payment as string;
    assert((await storeKey(seller, 'sk_test_e2e_not_used_here')).status === 200, 'the seller stores a test key and a webhook secret');
    assert((await storeKey(sellerB, 'sk_test_e2e_b_not_used', `whsec_b${stamp}`)).status === 200, 'seller B stores their own');
    // Seller B's webhook names seller A's payment: nothing of A's ends.
    const wrong = await stripeDelivery(sellerB.name, { id: `evt_b_${stamp}`, type: 'charge.refunded', data: { object: {
      id: `ch_b${stamp}`, object: 'charge', amount_refunded: 500, currency: 'eur', refunded: true, payment_intent: payment } } }, `whsec_b${stamp}`);
    assert(wrong.status === 200, `B's webhook ${wrong.status}`);
    assert((await read(card)).body.data.paid === true, 'another seller\'s refund ended this purchase');
    const r = await stripeDelivery(seller.name, { id: `evt_ref_${stamp}`, type: 'charge.refunded', data: { object: {
      id: `ch_${stamp}`, object: 'charge', amount_refunded: 500, currency: 'eur', refunded: true, payment_intent: payment } } });
    assert(r.status === 200, `webhook ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const v = (await read(card)).body.data;
    assert(v.paid === false && v.reason === 'REFUNDED', `refunded: ${JSON.stringify(v)}`);
    assert((await gated([card])).length === 0, 'the extension no longer gets it');
    expectRefusal(await use(card, 'greeting-1'), 409, 'PURCHASE_REFUNDED');
    assert((await read(pack)).body.data.paid === true, 'the pack is untouched, and a test key keeps test purchases paid');
  });

  console.log('\n7. Test and live');
  await test('7a. FAILURE: the test money rail does not complete a purchase of a seller who takes cards', async () => {
    expectRefusal(await pay(lateTestMoney), 409, 'PAYMENT_MISMATCH');
    assert((await read(lateTestMoney)).body.data.paid === false, 'still not paid');
  });

  await test('7b. The day the seller stores a live key, every test purchase stops opening anything', async () => {
    assert((await storeKey(seller, 'sk_live_e2e_not_used_here')).status === 200, 'a live key');
    const v = (await read(pack)).body.data;
    assert(v.paid === false && v.reason === 'TEST_PURCHASE' && v.test === true, `a test purchase on a live seller: ${JSON.stringify(v)}`);
    assert((await gated([pack])).length === 0, 'the extension does not get a test purchase');
    expectRefusal(await use(pack, 'card-a'), 409, 'PURCHASE_TEST_PURCHASE');
    const seen = (await json(`${base()}/products`)).body.data;
    assert(seen.mode === 'live', `the public read says live: ${seen.mode}`);
    const c = (await saleCheck(seller.token)).body.data;
    assert(c.mode === 'live' && (c.lines as any[]).find(l => l.id === 'payment').state === 'ok', `the check: ${JSON.stringify(c.lines)}`);
    assert((c.lines as any[]).find(l => l.id === 'webhook').state === 'ok', 'the webhook secret is stored');
    assert(/TEST_PURCHASE/.test((c.lines as any[]).find(l => l.id === 'test_purchases').says), 'the check says what happens to test purchases');
    // Seller B still has a test key: B's test purchase stays paid.
    assert((await read(atB, sellerB)).body.data.paid === true, 'another seller\'s mode is their own');
  });

  console.log('\n8. What goes stale');
  await test('8a. The sweep removes a purchase never paid after its day, and keeps a paid one with no end', async () => {
    const removed = await sweepProductPurchases(node.storage, Date.now() + 2 * DAY);
    assert(removed >= 2, `the two unpaid ones went: ${removed}`);
    expectRefusal(await read(neverPaid), 404, 'NOT_FOUND');
    assert((await read(atB, sellerB)).status === 200, 'a paid purchase with no end stays');
    assert((await read(card)).status === 200, 'a refunded one stays for 30 days');
  });

  await test('8b. A refunded purchase and one past its end go 30 days later', async () => {
    await sweepProductPurchases(node.storage, Date.now() + 62 * DAY);
    expectRefusal(await read(card), 404, 'NOT_FOUND');
    expectRefusal(await read(pack), 404, 'NOT_FOUND');
    assert((await read(atB, sellerB)).status === 200, 'the one with no end is still there');
  });
} finally {
  node.server.close();
}
finish();
