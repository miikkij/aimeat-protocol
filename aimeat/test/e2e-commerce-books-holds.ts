/**
 * @file test/e2e-commerce-books-holds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The commerce routes security review portion 34 changed, over HTTP.
 *   1. The seller's books: a sale and Stripe's report of the same payment are one income, two partial
 *      refunds are booked by their own parts, and an invoice is paid by its own amount only.
 *   2. Holds: an agent of the buyer places and releases one with commerce:buy, one with commerce:sell
 *      alone or with neither may not, and the seller's side asks commerce:sell. The same hold asked again is the open one. Test money never stands in for a live
 *      card key, and a test hold is not in the books.
 *   3. The product feed: every seller comes in turns, and a cut answer says so and names the next page.
 *   4. The ACP and UCP checkouts take the words /v1/commerce takes: an app with contract:spend buys.
 *   5. Removing the Stripe credentials removes the webhook's signing secret, and the seller can read that.
 * @structure setup · books · holds · feed · app checkouts · credentials
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-commerce-books-holds
 * @version-history
 *   2026-12-28 — 5: commerce:sell alone is refused for the buyer since node 5.0.0, on the placing and on the
 *     release; until then it passed with the Deprecation header, and the test asserted that. 6 has a hold of its own.
 *   2026-12-24 — 2b: a full refund ends an order's undelivered task. 11: the Stripe address answers a seller
 *     without Stripe as a wrong signature, 401; it asserted 404 (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (F-6169e0f1d7, F-656d7eb6b7, F-1d38fe6068, F-a44ea9e59e, F-3ff974ab6d, C9;
 *     portion 43: F-11da83ce7d).
 */
import { createHmac } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { appGrantToken } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';

type Body = Record<string, any>;
const TAG = Date.now().toString(36).slice(-6);
const SECRET = `whsec_books_${TAG}`;
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = (method: string, path: string, token: string, body: unknown = {}) => json(path, { method, headers: auth(token), body: JSON.stringify(body) });

console.log('\n=== The seller\'s books, holds, the product feed and the shopping protocols E2E ===\n');

// A neutral first owner, so nobody below is the operator on a fresh database.
await registerOwner(BASE, `bhop${TAG}`);
const alice = await registerOwner(BASE, `bhalice${TAG}`);
const bob = await registerOwner(BASE, `bhbob${TAG}`);
const carol = await registerOwner(BASE, `bhcarol${TAG}`);
const vendor = await makeAgent(BASE, alice, ['task:read', 'task:write'], `bhvendor${TAG}`);
const other = await makeAgent(BASE, carol, ['task:read', 'task:write'], `bhother${TAG}`);

const offer = (id: string, amount: number): Body => ({
    id, title: `Service ${id}`, ask: 'Send a document.', deliverable: { format: 'document', sample: 'untested' }, visibility: 'public', priceMoney: { amount, currency: 'EUR' },
});
const sku = (id: string) => `offer:${vendor.gaii}:${id}`;

await test('setup: two sellers offer paid work, and alice keeps her own Stripe webhook secret here', async () => {
    const a = await send('PUT', `/v1/agents/${vendor.name}/offers`, alice.token, { offers: [offer('small', 5_000_000), offer('large', 30_000_000), offer('extra', 1_000_000)] });
    assert(a.status === 200, `alice's offers ${a.status}: ${JSON.stringify(a.body.error)}`);
    const c = await send('PUT', `/v1/agents/${other.name}/offers`, carol.token, { offers: [offer('one', 2_000_000)] });
    assert(c.status === 200, `carol's offers ${c.status}: ${JSON.stringify(c.body.error)}`);
    const key = await send('PUT', '/v1/commerce/payout/stripe', alice.token, { secret_key: 'sk_test_books_holds_1234', webhook_secret: SECRET });
    assert(key.status === 200 && key.body.data.webhook_configured === true, `webhook secret ${key.status}: ${JSON.stringify(key.body.error)}`);
});

let event = 0;
/** One signed delivery from alice's Stripe account. */
async function stripe(type: string, object: Body): Promise<{ status: number; body: any }> {
    const at = Math.floor(Date.now() / 1000);
    const raw = JSON.stringify({ id: `evt_bh_${TAG}_${++event}`, type, created: at, data: { object } });
    const v1 = createHmac('sha256', SECRET).update(`${at}.${raw}`).digest('hex');
    const res = await fetch(`${BASE}/v1/commerce/webhooks/stripe/${alice.name}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'stripe-signature': `t=${at},v1=${v1}` }, body: raw,
    });
    return { status: res.status, body: await res.json() };
}
/** What alice's books hold of one payment. */
async function booked(payment: string): Promise<{ income: number[]; expense: number[] }> {
    const r = await json('/v1/finance/vouchers?limit=200', { headers: auth(alice.token) });
    assert(r.status === 200, `vouchers ${r.status}: ${JSON.stringify(r.body.error)}`);
    const of = (direction: string) => (r.body.data.vouchers as Body[]).filter(v => v.trackingCode === payment && v.direction === direction).map(v => v.amountMinor as number).sort((x, y) => x - y);
    return { income: of('income'), expense: of('expense') };
}

console.log('The seller\'s books');

let paid = '';
/** Bob buys alice's large offer and pays it with `payment`. Answers the payment's id. */
async function buyLarge(payment: Body): Promise<string> {
    const s = await send('POST', '/v1/commerce/checkout-sessions', bob.token, { currency: 'EUR', items: [{ kind: 'offer', agent: vendor.gaii, offer_id: 'large', quantity: 1 }] });
    assert(s.status === 201, `open ${s.status}: ${JSON.stringify(s.body.error)}`);
    const done = await send('POST', `/v1/commerce/checkout-sessions/${s.body.data.session.id}/complete`, bob.token, { payment });
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body.error)}`);
    return done.body.data.session.receipt.trackingCode as string;
}

await test('1. a sale and Stripe\'s report of the same payment are one income; a sale paid with test money is none', async () => {
    const trial = await buyLarge({ handler: 'test.money', instrument: `pm_bh_${TAG}` });
    assert(sameJson(await booked(trial), { income: [], expense: [] }), `a test payment is not in the books: ${JSON.stringify(await booked(trial))}`);
    // The invoice rail is the one real way to pay here without a payment provider.
    paid = await buyLarge({ handler: 'io.aimeat.invoice' });
    const before = await booked(paid);
    assert(JSON.stringify(before.income) === '[3000]', `the sale is in the books: ${JSON.stringify(before)}`);
    const report = await stripe('payment_intent.succeeded', { id: paid, amount_received: 3000, currency: 'eur' });
    assert(report.status === 200 && report.body.data.action === 'charge_booked_before', `report: ${report.status} ${JSON.stringify(report.body)}`);
    assert(JSON.stringify((await booked(paid)).income) === '[3000]', `still one income: ${JSON.stringify(await booked(paid))}`);
});

await test('2. two partial refunds of 10 are 20 in the books, where Stripe names the total returned so far', async () => {
    const refund = (returned: number) => stripe('charge.refunded', { id: `ch_bh_${TAG}`, payment_intent: paid, amount: 3000, amount_captured: 3000, amount_refunded: returned, refunded: false, currency: 'eur' });
    for (const returned of [1000, 2000]) {
        const r = await refund(returned);
        assert(r.status === 200 && r.body.data.action === 'refund_booked', `refund ${returned}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert(JSON.stringify((await booked(paid)).expense) === '[1000,1000]', `expenses: ${JSON.stringify(await booked(paid))}`);
});

await test('2b. a full refund ends the order\'s task the agent has not delivered, and both sides read it; delivered work and a partial refund end nothing', async () => {
    const taskOf = async (payment: string): Promise<Body> => {
        const all = (await json(`/v1/agents/${vendor.name}/tasks?limit=200`, { headers: auth(vendor.token) })).body.data.tasks as Body[];
        const session = (await sessionOf(payment)).id;
        return all.find(t => (t.scope as Body[]).some(s => s.name === 'commerce_session' && s.value === session))!;
    };
    const sessionOf = async (payment: string): Promise<Body> => ((await json('/v1/commerce/checkout-sessions?limit=200', { headers: auth(bob.token) })).body.data.sessions as Body[]).find(s => s.receipt?.trackingCode === payment)!;
    const back = async (payment: string, whole: boolean) => {
        const r = await stripe('charge.refunded', { id: `ch_${payment}`, payment_intent: payment, amount: 3000, amount_captured: 3000, amount_refunded: whole ? 3000 : 1000, refunded: whole, currency: 'eur' });
        assert(r.status === 200, `refund: ${r.status} ${JSON.stringify(r.body)}`);
    };
    const open = await buyLarge({ handler: 'io.aimeat.invoice' });
    const delivered = await buyLarge({ handler: 'io.aimeat.invoice' });
    const part = await buyLarge({ handler: 'io.aimeat.invoice' });
    const doneTask = await taskOf(delivered);
    const start = await send('POST', `/v1/agents/${vendor.name}/tasks/${doneTask.id}/start`, alice.token);
    assert(start.status === 200, `start ${start.status}: ${JSON.stringify(start.body.error)}`);
    const complete = await send('POST', `/v1/agents/${vendor.name}/tasks/${doneTask.id}/complete`, vendor.token, { message: 'The document is ready.' });
    assert(complete.status === 200, `complete ${complete.status}: ${JSON.stringify(complete.body.error)}`);
    await back(open, true);
    await back(delivered, true);
    await back(part, false);
    const ended = await taskOf(open);
    assert(ended.status === 'declined', `the undelivered task: ${ended.status}`);
    const seen = await sessionOf(open);
    assert(seen.fulfillment?.ended?.why === 'refund' && sameJson(seen.fulfillment.ended.taskIds, [ended.id]), `the buyer reads it: ${JSON.stringify(seen.fulfillment)}`);
    assert((await taskOf(delivered)).status === 'done' && (await sessionOf(delivered)).fulfillment?.ended === undefined, 'delivered work stays');
    assert((await taskOf(part)).status === 'queued', 'a partial refund ends nothing');
});

await test('3. a payment of another sum leaves the invoice open and tells the seller; its own sum pays it', async () => {
    const draft = await send('POST', '/v1/finance/invoices', alice.token, {
        seller: { name: 'Alice Oy', businessId: '1234567-8', vatId: 'FI12345678', streetAddress: 'Testikatu 1', postalCode: '02100', city: 'Espoo', iban: 'FI2112345600000785', bic: 'NDEAFIHH' },
        buyer: { name: 'Bob Oy', businessId: '7654321-1', email: 'bob@example.com' },
        lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }],
    });
    assert(draft.status === 201, `draft ${draft.status}: ${JSON.stringify(draft.body.error)}`);
    const sent = await send('POST', `/v1/finance/invoices/${draft.body.data.invoice.id}/send`, alice.token, { delivery_method: 'manual' });
    assert(sent.status === 200, `send ${sent.status}: ${JSON.stringify(sent.body.error)}`);
    const { id, referenceNumber, totalGrossMinor } = sent.body.data.invoice as Body;
    const status = async () => (await json(`/v1/finance/invoices/${id}`, { headers: auth(alice.token) })).body.data.invoice.status;
    const pay = (pi: string, amount: number) => stripe('payment_intent.succeeded', { id: `${pi}_${TAG}`, amount_received: amount, currency: 'eur', metadata: { aimeat_reference: referenceNumber } });
    const cent = await pay('pi_bh_cent', 1);
    assert(cent.status === 200 && cent.body.data.action === 'charge_booked', `one cent: ${cent.status} ${JSON.stringify(cent.body)}`);
    assert(await status() === 'sent', `the invoice after one cent: ${await status()}`);
    const notes = await json('/v1/notifications?limit=50', { headers: auth(alice.token) });
    assert(JSON.stringify(notes.body.data).includes('invoice_paid_other_amount'), `the seller is told: ${JSON.stringify(notes.body.data).slice(0, 300)}`);
    const full = await pay('pi_bh_full', totalGrossMinor);
    assert(full.status === 200 && full.body.data.action === 'invoice_paid', `its own sum: ${full.status} ${JSON.stringify(full.body)}`);
    assert(await status() === 'paid', `the invoice after its own sum: ${await status()}`);
});

console.log('\nHolds');

const words = { buyer: await makeAgent(BASE, bob, ['commerce:buy', 'wallet:read']), sell: await makeAgent(BASE, bob, ['commerce:sell', 'wallet:read']), none: await makeAgent(BASE, bob, ['memory:read', 'wallet:read']) };
const hold = (token: string, reference: string, amount = 1_000_000) => send('POST', '/v1/commerce/holds', token,
    { seller: alice.name, amount, currency: 'EUR', purpose: 'bid', reference, payment: { handler: 'test.money', instrument: `pm_bh_hold_${TAG}` } });
const holds = async (): Promise<Body[]> => (await json('/v1/commerce/holds?limit=200', { headers: auth(bob.token) })).body.data.holds;

await test('4. an agent with commerce:buy places a hold within its limit and releases it', async () => {
    const early = await hold(words.buyer.token, 'early');
    expectRefusal(early, 403, 'PURCHASE_LIMIT_NOT_SET');
    for (const a of [words.buyer, words.sell]) {
        const set = await send('PUT', `/v1/agents/${a.name}/purchase-limit`, bob.token, { currency: 'EUR', per_day: 10 });
        assert(set.status === 200, `limit ${set.status}: ${JSON.stringify(set.body.error)}`);
    }
    const r = await hold(words.buyer.token, 'mine');
    assert(r.status === 201 && r.headers.get('deprecation') === null, `hold ${r.status}: ${JSON.stringify(r.body.error)}`);
    const again = await hold(words.buyer.token, 'mine');
    assert(again.status === 201 && again.body.data.hold.id === r.body.data.hold.id, `the same hold: ${again.status} ${JSON.stringify(again.body.data?.hold ?? again.body.error)}`);
    assert((await holds()).filter(h => h.reference === 'mine').length === 1, 'one hold is stored');
    const out = await send('POST', `/v1/commerce/holds/${r.body.data.hold.id}/release`, words.buyer.token);
    assert(out.status === 200, `release ${out.status}: ${JSON.stringify(out.body.error)}`);
    assert((await holds()).find(h => h.id === r.body.data.hold.id)?.status === 'released', 'the owner reads it released');
});

await test('5. an agent of the buyer with commerce:sell alone, or with neither word, places none and releases none', async () => {
    expectRefusal(await hold(words.sell.token, 'sell-only'), 403, 'SCOPE_DENIED');
    expectRefusal(await hold(words.none.token, 'none'), 403, 'SCOPE_DENIED');
    assert(!(await holds()).some(h => h.reference === 'none' || h.reference === 'sell-only'), 'the refused holds are not stored');
    const own = await hold(bob.token, 'toward-alice');
    assert(own.status === 201, `bob's own hold ${own.status}: ${JSON.stringify(own.body.error)}`);
    expectRefusal(await send('POST', `/v1/commerce/holds/${own.body.data.hold.id}/release`, words.sell.token), 403, 'SCOPE_DENIED');
    assert((await holds()).find(h => h.reference === 'toward-alice')?.status === 'held', 'the refused release left it held');
});

await test('6. the seller\'s agent releases a hold placed toward it with commerce:sell, not with commerce:buy', async () => {
    const id = (await holds()).find(h => h.reference === 'toward-alice')!.id as string;
    const buys = await makeAgent(BASE, alice, ['commerce:buy']);
    const sells = await makeAgent(BASE, alice, ['commerce:sell']);
    expectRefusal(await send('POST', `/v1/commerce/holds/${id}/release`, buys.token), 403, 'SCOPE_DENIED');
    assert((await holds()).find(h => h.id === id)?.status === 'held', 'the refused release left it held');
    const out = await send('POST', `/v1/commerce/holds/${id}/release`, sells.token);
    assert(out.status === 200, `release ${out.status}: ${JSON.stringify(out.body.error)}`);
    assert((await holds()).find(h => h.id === id)?.status === 'released', 'the buyer reads it released');
});

await test('6b. test money toward a seller with a live card key is refused, named or by the node\'s own choice of rail, and no hold is stored', async () => {
    const key = await send('PUT', '/v1/commerce/payout/stripe', carol.token, { secret_key: 'sk_live_books_holds_1234' });
    assert(key.status === 200, `carol's key ${key.status}: ${JSON.stringify(key.body.error)}`);
    const toward = (reference: string, payment?: Body) => send('POST', '/v1/commerce/holds', bob.token, { seller: carol.name, amount: 1_000_000, currency: 'EUR', purpose: 'bid', reference, ...(payment ? { payment } : {}) });
    expectRefusal(await toward('live-named', { handler: 'test.money', instrument: `pm_bh_hold_${TAG}` }), 409, 'PAYMENT_MISMATCH');
    // No rail named: the card rail is chosen, and it asks for a card before Stripe is called.
    expectRefusal(await toward('live-default'), 402, 'PAYMENT_INSTRUMENT_REQUIRED');
    assert(!(await holds()).some(h => h.sellerOwner === carol.name), 'no hold toward carol is stored');
});

await test('6c. a test hold says so to both sides, and its capture is not in the seller\'s books', async () => {
    const r = await hold(bob.token, 'trial', 4_000_000);
    assert(r.status === 201 && r.body.data.hold.test === true, `hold ${r.status}: ${JSON.stringify(r.body.data?.hold ?? r.body.error)}`);
    const out = await send('POST', `/v1/commerce/holds/${r.body.data.hold.id}/capture`, alice.token, { amount: 3_000_000 });
    assert(out.status === 200 && out.body.data.hold.capturedAmount === 3_000_000, `capture ${out.status}: ${JSON.stringify(out.body.data?.hold ?? out.body.error)}`);
    const seen = (await holds()).find(h => h.reference === 'trial')!;
    assert(seen.status === 'captured' && seen.test === true && seen.fee === undefined, `the buyer reads: ${JSON.stringify(seen)}`);
    assert(sameJson(await booked(seen.trackingCode as string), { income: [], expense: [] }), `the books: ${JSON.stringify(await booked(seen.trackingCode as string))}`);
});

console.log('\nThe product feed');

await test('7. a cut answer says so and names the next page, and the pages together hold every seller\'s offers', async () => {
    const first = await json('/v1/commerce/feed?limit=2');
    assert(first.status === 200 && first.body.products.length === 2 && first.body.truncated === true && typeof first.body.next === 'string', `first page: ${JSON.stringify(first.body).slice(0, 300)}`);
    const all: string[] = [];
    let path: string | null = '/v1/commerce/feed?limit=2';
    for (let n = 0; path && n < 500; n++) {
        const page: { body: Body } = await json(path);
        all.push(...(page.body.products as Body[]).map(p => String(p.id)));
        path = page.body.next ? new URL(page.body.next as string).pathname + new URL(page.body.next as string).search : null;
    }
    for (const id of ['small', 'large', 'extra'].map(sku)) assert(all.filter(x => x === id).length === 1, `${id} is listed once: ${all.join(', ')}`);
    const one = all.indexOf(`offer:${other.gaii}:one`);
    assert(one >= 0 && one < all.indexOf(sku('extra')), `carol's first product comes before alice's third: ${all.join(', ')}`);
});

console.log('\nThe shopping protocols');

const appToken = (scope: string, n: number) => appGrantToken(bob, `protocols${TAG}-${n}.html`, scope, '<html><body>buy</body></html>', BASE);

await test('8. an app with contract:spend opens, reads and completes on ACP', async () => {
    const app = await appToken('memory:read contract:spend', 1);
    const s = await send('POST', '/acp/v1/checkout_sessions', app, { items: [{ id: sku('small') }], currency: 'EUR' });
    assert(s.status === 201, `open ${s.status}: ${JSON.stringify(s.body)}`);
    const read = await json(`/acp/v1/checkout_sessions/${s.body.id}`, { headers: auth(app) });
    assert(read.status === 200 && read.body.id === s.body.id, `read ${read.status}: ${JSON.stringify(read.body)}`);
    const done = await send('POST', `/acp/v1/checkout_sessions/${s.body.id}/complete`, app, { payment_data: { handler: 'test.money', token: `pm_bh_acp_${TAG}` } });
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body)}`);
    const owner = await json(`/v1/commerce/checkout-sessions/${s.body.id}`, { headers: auth(bob.token) });
    assert(owner.body.data?.session?.status === 'completed', `the owner reads it completed: ${JSON.stringify(owner.body.data?.session?.status ?? owner.body.error)}`);
});

await test('9. an app with contract:spend opens, reads, changes and completes on UCP', async () => {
    const app = await appToken('memory:read contract:spend', 2);
    const s = await send('POST', '/ucp/v1/checkout-sessions', app, { line_items: [{ item: { id: sku('small') }, quantity: 1 }], currency: 'EUR' });
    assert(s.status === 201, `open ${s.status}: ${JSON.stringify(s.body)}`);
    const id = s.body.checkout_session.id as string;
    const read = await json(`/ucp/v1/checkout-sessions/${id}`, { headers: auth(app) });
    assert(read.status === 200 && read.body.checkout_session.id === id, `read ${read.status}: ${JSON.stringify(read.body)}`);
    const changed = await send('PATCH', `/ucp/v1/checkout-sessions/${id}`, app, { line_items: [{ item: { id: sku('extra') }, quantity: 1 }] });
    assert(changed.status === 200, `change ${changed.status}: ${JSON.stringify(changed.body)}`);
    const done = await send('POST', `/ucp/v1/checkout-sessions/${id}/complete`, app, { payment: { handler: 'test.money', instrument: `pm_bh_ucp_${TAG}` } });
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body)}`);
    const owner = await json(`/v1/commerce/checkout-sessions/${id}`, { headers: auth(bob.token) });
    assert(owner.body.data?.session?.status === 'completed' && owner.body.data.session.total === 1_000_000, `the owner reads the changed one completed: ${JSON.stringify(owner.body.data?.session?.status ?? owner.body.error)}`);
});

await test('10. an app without contract:spend opens nothing on either', async () => {
    const app = await appToken('memory:read', 3);
    const count = async () => (await json('/v1/commerce/checkout-sessions', { headers: auth(bob.token) })).body.data.sessions.length as number;
    const before = await count();
    expectRefusal(await send('POST', '/acp/v1/checkout_sessions', app, { items: [{ id: sku('small') }] }), 403, 'SCOPE_DENIED');
    expectRefusal(await send('POST', '/ucp/v1/checkout-sessions', app, { line_items: [{ item: { id: sku('small') }, quantity: 1 }] }), 403, 'SCOPE_DENIED');
    assert(await count() === before, 'the refused calls made no session');
});

console.log('\nThe Stripe credentials');

await test('11. removing the credentials removes the webhook secret: a signed report is not read any more, and the seller can see that', async () => {
    const setup = async () => (await json('/v1/commerce/payout', { headers: auth(alice.token) })).body.data.stripe as Body;
    assert((await setup()).webhook_configured === true, `before: ${JSON.stringify(await setup())}`);
    const gone = await send('DELETE', '/v1/commerce/payout/stripe', alice.token);
    assert(gone.status === 200 && gone.body.data.webhook_configured === false, `delete ${gone.status}: ${JSON.stringify(gone.body)}`);
    const after = await setup();
    assert(after.configured === false && after.webhook_configured === false, `after: ${JSON.stringify(after)}`);
    const late = await stripe('payment_intent.succeeded', { id: `pi_bh_late_${TAG}`, amount_received: 500, currency: 'eur' });
    assert(late.status === 401 && late.body.error?.code === 'INVALID_SIGNATURE', `a report after the removal: ${late.status} ${JSON.stringify(late.body)}`);
    assert((await booked(`pi_bh_late_${TAG}`)).income.length === 0, 'it booked nothing');
});

finish();
