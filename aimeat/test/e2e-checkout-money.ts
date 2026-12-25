/**
 * @file test/e2e-checkout-money.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A checkout charges for what the buyer gets (security review portion 34).
 *
 *   A seller sells an extension's paid calls and an app's tools. The buyer pays on the test money rail,
 *   whose books the operator reads, so each test compares what the buyer received with what the seller
 *   holds:
 *     - one call is one line: a quantity above 1 is refused, and a bought call runs (F-f13c246be9);
 *     - a line that fails after another was delivered gives its own price back and no more (F-4e17898991);
 *     - a seller whose account is deactivated sells nothing, over REST and MCP, and an open checkout is
 *       not charged; after the account opens again the same checkout completes (F-c8c06bc260, F-22861b3a43).
 *     - a buyer and a seller whose memory is full buy and sell as before, and an ordinary write of theirs
 *       is refused (services/quota/purchase-records.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=checkout-money
 * @version-history
 *   v1.2.1 — 2026-12-25 — The refusal's details are read as the CLI gives them too (the CLI lane was red).
 *   v1.2.0 — 2026-12-25 — A line item that states the price the buyer read (security review portion 56).
 *   v1.1.0 — 2026-12-22 — A purchase of an account whose memory is full.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { ownerToken, registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const call = (path: string, opts: { token?: string; body?: unknown; method?: string; headers?: Record<string, string> } = {}): Promise<Answer> => json<Body>(path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), ...(opts.headers ?? {}) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;
const stamp = Date.now() % 10_000_000;

const EXT = `moneyext${stamp}`, APP = `money${stamp}.html`;
const CALL_PRICE = 500_000, TOOL_PRICE = 2_000_000;
let op = { name: '', token: '' }, seller = { name: '', token: '' }, buyer = { name: '', token: '' };
let mcp!: McpSession;

const paidCall = (quantity?: number) => ({ kind: 'ext-call', app: EXT, tool: 'answer', ...(quantity ? { quantity } : {}) });
const tool = (name: string) => ({ kind: 'app-tool', app: `${seller.name}/${APP}`, tool: name, input: { q: 'hi' } });
const open = (items: unknown[]) => call('/v1/commerce/checkout-sessions', { token: buyer.token, body: { currency: 'EUR', items } });
const pay = (id: string, card: string) => call(`/v1/commerce/checkout-sessions/${id}/complete`, { token: buyer.token, body: { payment: { handler: 'test.money', instrument: card } } });
const sessions = async () => ((await call('/v1/commerce/checkout-sessions?limit=200', { token: buyer.token })).body.data?.sessions ?? []) as Body[];
const readBack = async (id: string) => (await call(`/v1/commerce/checkout-sessions/${id}`, { token: buyer.token })).body.data.session as Body;
/** What the provider's books say about one card: charged, and returned. */
const books = async (card: string): Promise<{ charged: number; refunded: number }> => {
    const r = await call(`/v1/admin/test-money/ledger?instrument=${encodeURIComponent(card)}`, { token: op.token });
    assert(r.status === 200, `the books: ${show(r)}`);
    const row = (r.body.data.instruments as Body[]).find(i => i.currency === 'EUR');
    return { charged: Number(row?.charged ?? 0), refunded: Number(row?.refunded ?? 0) };
};
const useToken = (payToken: string) => call(`/v1/ext/${EXT}/answer`, { token: buyer.token, body: { q: 'hi' }, headers: { 'x-aimeat-pay-token': payToken } });

console.log('\n=== A checkout charges for what the buyer gets ===\n');

await test('setup: a seller with a paid extension call, a tool that works and a tool that fails; a buyer and the buyer\'s agent', async () => {
    const o = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw', `cmop${stamp}`); op = { name: o.name, token: o.token };
    const s = await registerOwner(BASE, `cmsell${stamp}`); seller = { name: s.name, token: s.token };
    const b = await registerOwner(BASE, `cmbuy${stamp}`); buyer = { name: b.name, token: b.token };
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'checkout money e2e', author: 'e2e' },
        actions: [
            { id: 'answer', method: 'POST', path: '/answer', script: 'answer', commercial: { payMoney: { amount: CALL_PRICE, currency: 'EUR' } } },
            { id: 'good', method: 'POST', path: '/good', script: 'answer' }, { id: 'bad', method: 'POST', path: '/bad', script: 'boom' },
        ],
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const inst = await call('/v1/extensions', { token: seller.token, body: { manifest, scripts: {
        answer: 'export default async function(ctx, input){ return { answer: 42 }; }', boom: 'export default async function(){ throw new Error("the machine stopped"); }',
    } } });
    assert([200, 201].includes(inst.status), `install: ${show(inst)}`);
    assert((await call(`/v1/extensions/${EXT}/activate`, { token: seller.token, method: 'POST' })).status === 200, 'activate');
    assert((await call('/v1/admin/capabilities/aggregate', { token: op.token, method: 'POST' })).status === 200, 'aggregate');
    const one = (name: string) => ({
        name, description: 'A paid tool', action_id: `ext:${EXT}:${name}`, priceMoney: { amount: TOOL_PRICE, currency: 'EUR' },
        inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    });
    const put = await call('/v1/memory', { token: seller.token, body: { key: `apps.${APP}.tools`, visibility: 'public', value: { version: 1, tools: [one('good'), one('bad')] } } });
    assert([200, 201].includes(put.status), `the tools: ${show(put)}`);
    mcp = await openSession(BASE, (await makeAgent(BASE, buyer, ['commerce:buy'])).token, 'checkout-money');
});

await test('a paid call with a quantity of 3 is refused on REST and MCP, and no checkout is stored', async () => {
    const before = (await sessions()).length;
    expectRefusal(await open([paidCall(3)]), 400, 'INVALID_ITEM');
    const over = await callTool(mcp, 'aimeat_checkout_open', { currency: 'EUR', items: [paidCall(3)] });
    assert(over.isError && over.text.includes('one call per line item'), `MCP: ${over.text.slice(0, 300)}`);
    assert((await sessions()).length === before, 'a refused checkout left a session');
});

await test('USE: one call per line: two lines are two calls, each runs once, and the seller holds the price of two', async () => {
    const card = `card-two-${stamp}`;
    const s = await open([paidCall(), paidCall(1)]);
    assert(s.status === 201 && s.body.data.session.total === 2 * CALL_PRICE, `open: ${show(s)}`);
    const done = await pay(s.body.data.session.id, card);
    assert(done.status === 200 && done.body.data.session.status === 'completed', `complete: ${show(done)}`);
    assert(done.body.data.session.undelivered === undefined, 'nothing is missing from a whole delivery');
    const tokens = (done.body.data.session.fulfillment.results as Body[]).map(r => r.result.pay_token as string);
    assert(tokens.length === 2 && tokens[0] !== tokens[1], `two tokens: ${tokens.length}`);
    for (const t of tokens) { const r = await useToken(t); assert(r.status === 200, `the call: ${show(r)}`); }
    expectRefusal(await useToken(tokens[0]!), 402);
    const b = await books(card);
    assert(b.charged === 2 * CALL_PRICE && b.refunded === 0, `the books: ${JSON.stringify(b)}`);
});

await test('a line that fails after another was delivered: its price goes back, the first stays, and the checkout is over', async () => {
    const card = `card-part-${stamp}`;
    const s = await open([paidCall(), tool('bad')]);
    assert(s.status === 201 && s.body.data.session.total === CALL_PRICE + TOOL_PRICE, `open: ${show(s)}`);
    const id = s.body.data.session.id as string;
    const done = await pay(id, card);
    assert(done.status === 200, `complete: ${show(done)}`);
    const b = await books(card);
    assert(b.charged === CALL_PRICE + TOOL_PRICE && b.refunded === TOOL_PRICE, `only the failed line comes back: ${JSON.stringify(b)}`);
    const mine = await readBack(id);
    assert(mine.status === 'completed' && mine.total === CALL_PRICE && mine.items.length === 1 && mine.receipt.charged === CALL_PRICE, `the purchase: ${JSON.stringify(mine).slice(0, 400)}`);
    assert(mine.undelivered?.refund === 'refunded' && mine.undelivered.amount === TOOL_PRICE && /was refunded/.test(mine.undelivered.message), `what is missing: ${JSON.stringify(mine.undelivered)}`);
    const r = await useToken(mine.fulfillment.results[0].result.pay_token as string);
    assert(r.status === 200, `the delivered call runs: ${show(r)}`);
    const order = ((await call('/v1/commerce/orders?limit=200', { token: seller.token })).body.data.orders as Body[]).find(x => x.id === id);
    assert(order?.total === CALL_PRICE && order.items.length === 1, `the seller's order: ${JSON.stringify(order).slice(0, 300)}`);
    // Tried again, it gives no second call for the same money.
    expectRefusal(await pay(id, card), 409, 'SESSION_NOT_OPEN');
    const after = await books(card);
    assert(after.charged === b.charged && after.refunded === b.refunded, `nothing moved: ${JSON.stringify(after)}`);
});

await test('USE: when the first line fails, all of the money goes back and the checkout stays open', async () => {
    const card = `card-first-${stamp}`;
    const s = await open([tool('bad'), paidCall()]);
    const id = s.body.data.session.id as string;
    expectRefusal(await pay(id, card), 502, 'FULFILLMENT_FAILED');
    const b = await books(card);
    assert(b.charged === CALL_PRICE + TOOL_PRICE && b.refunded === b.charged, `all of it: ${JSON.stringify(b)}`);
    const again = await readBack(id);
    assert(again.status === 'open' && !again.fulfillment, `still open: ${again.status}`);
});

await test('a price the buyer did not read is refused with both prices, on REST, MCP and a changed cart, and nothing is stored or charged', async () => {
    const sell = async (prices: Body) => {
        const def = { name: 'good', description: 'A paid tool', action_id: `ext:${EXT}:good`, inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, ...prices };
        const r = await call('/v1/memory', { token: seller.token, body: { key: `apps.${APP}.tools`, visibility: 'public', value: { version: 1, tools: [def] } } });
        assert([200, 201].includes(r.status), `the price: ${show(r)}`);
    };
    const read = (price: number, currency = 'EUR') => ({ ...tool('good'), expected_price: price, expected_currency: currency });
    const openAny = (items: unknown[], token = buyer.token) => call('/v1/commerce/checkout-sessions', { token, body: { items } });
    const both = (d: Body | undefined, now: number, currency = 'EUR') => d?.expected?.price === TOOL_PRICE && d.expected.currency === 'EUR' && d.current?.price === now && d.current.currency === currency;

    const kept = await openAny([read(TOOL_PRICE)]);
    assert(kept.status === 201 && kept.body.data.session.total === TOOL_PRICE, `the price they read: ${show(kept)}`);
    const id = kept.body.data.session.id as string;
    const before = (await sessions()).length;
    await sell({ priceMoney: { amount: 3 * TOOL_PRICE, currency: 'EUR' } });

    const over = await openAny([read(TOOL_PRICE)]);
    expectRefusal(over, 409, 'PRICE_CHANGED');
    assert(both(over.body.error.details, 3 * TOOL_PRICE), `both prices: ${show(over)}`);
    assert(/2\.00 EUR/.test(over.body.error.message) && /6\.00 EUR/.test(over.body.error.message), `the words: ${over.body.error.message}`);
    const agent = await callTool(mcp, 'aimeat_checkout_open', { items: [read(TOOL_PRICE)] });
    assert(agent.isError && agent.text.startsWith('PRICE_CHANGED: '), `MCP: ${agent.text.slice(0, 300)}`);
    // The details follow the sentence: on a new line on MCP, after a space on the CLI lane.
    const said = agent.text.indexOf('{');
    assert(said > 0 && both(JSON.parse(agent.text.slice(said)) as Body, 3 * TOOL_PRICE), `MCP names both: ${agent.text}`);
    expectRefusal(await call(`/v1/commerce/checkout-sessions/${id}`, { token: buyer.token, method: 'PATCH', body: { items: [read(TOOL_PRICE), paidCall()] } }), 409, 'PRICE_CHANGED');
    const mine = await readBack(id);
    assert(mine.status === 'open' && mine.items.length === 1 && mine.total === TOOL_PRICE, `the open checkout is as it was: ${JSON.stringify(mine).slice(0, 300)}`);
    assert((await sessions()).length === before, 'a refused checkout left a session');
    expectRefusal(await openAny([{ ...tool('good'), expected_price: -1 }]), 400, 'INVALID_CHECKOUT');

    // Stated as it is now, or not stated, it opens; the seller's own call costs nothing and is no other price.
    const now = await openAny([read(3 * TOOL_PRICE)]);
    assert(now.status === 201 && now.body.data.session.total === 3 * TOOL_PRICE, `the present price: ${show(now)}`);
    const silent = await openAny([tool('good')]);
    assert(silent.status === 201 && silent.body.data.session.total === 3 * TOOL_PRICE, `no price stated: ${show(silent)}`);
    const own = await openAny([read(TOOL_PRICE)], seller.token);
    assert(own.status === 201 && own.body.data.session.total === 0, `the seller's own: ${show(own)}`);

    // Sold in two currencies, the one the buyer read is the one they pay in; sold in another one, it is another price.
    await sell({ pricesMoney: [{ amount: TOOL_PRICE, currency: 'EUR' }, { amount: 2_200_000, currency: 'USD' }] });
    const usd = await openAny([read(2_200_000, 'USD')]);
    assert(usd.status === 201 && usd.body.data.session.currency === 'USD' && usd.body.data.session.total === 2_200_000, `in USD: ${show(usd)}`);
    await sell({ priceMoney: { amount: TOOL_PRICE, currency: 'USD' } });
    const moved = await openAny([read(TOOL_PRICE)]);
    expectRefusal(moved, 409, 'PRICE_CHANGED');
    assert(both(moved.body.error.details, TOOL_PRICE, 'USD'), `the new currency: ${show(moved)}`);
    await sell({ priceMoney: { amount: TOOL_PRICE, currency: 'EUR' } });
});

await test('while the seller is deactivated nothing opens and nothing is charged; the same checkout completes after', async () => {
    const card = `card-away-${stamp}`;
    const s = await open([tool('good')]);
    assert(s.status === 201, `open: ${show(s)}`);
    const id = s.body.data.session.id as string;
    const off = await call(`/v1/admin/owners/${seller.name}/disable`, { token: op.token, method: 'POST', body: {} });
    assert(off.status === 200, `disable: ${show(off)}`);
    const before = (await sessions()).length;
    for (const items of [[paidCall()], [tool('good')]]) {
        const r = await open(items);
        expectRefusal(r, 403, 'ACCOUNT_DISABLED');
        assert(/seller is not available now/.test(r.body.error.message) && /Nothing was charged/.test(r.body.error.message), `the words: ${r.body.error.message}`);
    }
    const over = await callTool(mcp, 'aimeat_checkout_open', { currency: 'EUR', items: [paidCall()] });
    assert(over.isError && over.text.includes('seller is not available now'), `MCP: ${over.text.slice(0, 300)}`);
    assert((await sessions()).length === before, 'a refused checkout left a session');
    expectRefusal(await pay(id, card), 403, 'ACCOUNT_DISABLED');
    assert((await books(card)).charged === 0, 'the card was charged for a closed seller');
    assert((await readBack(id)).status === 'open', 'the checkout is not open any more');

    const on = await call(`/v1/admin/owners/${seller.name}/enable`, { token: op.token, method: 'POST', body: {} });
    assert(on.status === 200, `enable: ${show(on)}`);
    const done = await pay(id, card);
    assert(done.status === 200 && done.body.data.session.fulfillment.results[0].result.answer === 42, `after: ${show(done)}`);
    assert((await books(card)).charged === TOOL_PRICE, 'charged once');
});

await test('a buyer and a seller whose memory is full: a note is refused, and a purchase opens, changes and is paid, over REST and MCP', async () => {
    const setting = (value: number) => call('/v1/admin/config', { token: op.token, method: 'PUT', body: { changes: [{ path: 'quota.memory_mb', value }] } });
    const note = (who: { token: string }, key: string, kb: number) => call('/v1/memory', { token: who.token, body: { key, value: 'x'.repeat(kb * 1024), visibility: 'private' } });
    seller.token = await ownerToken(BASE, seller.name);   // the deactivation above ended the earlier one
    assert((await setting(3)).status === 200, 'room for three megabytes');
    try {
        for (const who of [buyer, seller]) for (const key of ['full.a', 'full.b']) { const r = await note(who, key, 700); assert([200, 201].includes(r.status), `fill ${key}: ${show(r)}`); }
        assert((await setting(1)).status === 200, 'lower the quota');
        for (const who of [buyer, seller]) expectRefusal(await note(who, 'full.c', 1), 413, 'QUOTA_EXCEEDED');

        const card = `card-full-${stamp}`;
        const s = await open([paidCall()]);
        assert(s.status === 201, `open: ${show(s)}`);
        const id = s.body.data.session.id as string;
        const changed = await call(`/v1/commerce/checkout-sessions/${id}`, { token: buyer.token, method: 'PATCH', body: { items: [paidCall(), tool('good')] } });
        assert(changed.status === 200 && changed.body.data.session.items.length === 2, `change: ${show(changed)}`);
        const over = await callTool(mcp, 'aimeat_checkout_open', { currency: 'EUR', items: [paidCall()] });
        assert(!over.isError, `MCP: ${over.text.slice(0, 300)}`);

        const done = await pay(id, card);
        assert(done.status === 200 && done.body.data.session.status === 'completed', `complete: ${show(done)}`);
        assert((await books(card)).charged === CALL_PRICE + TOOL_PRICE, 'the card paid for both');
        const r = await useToken((await readBack(id)).fulfillment.results[0].result.pay_token as string);
        assert(r.status === 200, `the bought call runs: ${show(r)}`);
        const order = ((await call('/v1/commerce/orders?limit=200', { token: seller.token })).body.data.orders as Body[]).find(x => x.id === id);
        assert(order?.total === CALL_PRICE + TOOL_PRICE, `the seller's order: ${JSON.stringify(order).slice(0, 300)}`);

        // What a person needs to get out: sign in, take the data, delete, and then there is room.
        const again = await ownerToken(BASE, buyer.name);
        const taken = await call('/v1/memory/export', { token: again });
        assert(taken.status === 200, `export: ${show(taken)}`);
        assert((await call('/v1/memory/full.a', { token: again, method: 'DELETE' })).status === 200, 'delete');
        assert([200, 201].includes((await note(buyer, 'full.c', 1)).status), 'and a note is stored again');
    } finally {
        assert((await setting(10)).status === 200, 'the quota is the default again');
    }
});

finish();
