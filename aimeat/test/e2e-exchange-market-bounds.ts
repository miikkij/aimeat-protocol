/**
 * @file test/e2e-exchange-market-bounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account may put on the EXCHANGE market, and what the other side reads and signs
 *   (security review portion 36). bob sells an extension action and his agent's work, alice is another
 *   seller, carol buys. An acceptance that names the price it read is refused when the price is another one.
 *   A listing is changed in place, holds valid plans and a currency the node settles in, and stays within the
 *   limits of its fields. A tool that delivers data obeys the server's setting also when it is listed by hand.
 *   A need names an app of the requester's own, and a bid is accepted at the price it was placed at. A grant
 *   is withdrawn by the one who gave it. A notice carries no text of a stranger. What an agent lists is sold
 *   by its owner.
 * @structure t01 setup · t02-t03 the price the buyer read (F-1a61486a1b) · t04-t06 a listing by hand (C11,
 *   F-48e59af98a, F-53a5663534) · t07 the data setting (C7) · t08 what an agent lists (F-be69762e83) ·
 *   t09 pages (F-53a5663534) · t10-t11 needs (F-beb62bfa4e) · t12-t14 bids (F-473031f060, C8) ·
 *   t15-t16 grants (F-3777b56b49, F-201d565fa5) · t17-t18 notices and proposals (F-0a86fbf23e)
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=exchange-market-bounds
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36).slice(-6);
const EXT = `gale${stamp}`;
const terms = { derivatives: true, resale: false, attribution: true };
const IN = { type: 'object', properties: { q: { type: 'string' } } }, OUT = { type: 'object', properties: { gale: { type: 'number' } } };

const call = (path: string, token: string | null, body?: unknown, method?: string): Promise<Answer> => json<Body>(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;

console.log('\n=== EXCHANGE market bounds E2E ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let bobAgent!: McpAgent, writer!: McpAgent, carolAgent!: McpAgent;
let carolMcp!: McpSession;
let offering = '';

let release = 0;
/** bob's extension, with the money price of its first action. A changed price is a new version. */
const source = (amount: number) => ({
    manifest: JSON.stringify({
        metadata: { name: EXT, version: `1.0.${release++}`, description: 'gale', author: 'bob' },
        actions: [
            { id: 'each', method: 'POST', path: '/each', script: 'gale', input: IN, output: OUT, commercial: { payMoney: { amount, currency: 'EUR' } } },
            { id: 'extra', method: 'POST', path: '/extra', script: 'gale', input: IN, output: OUT, commercial: { payMoney: { amount: 100_000, currency: 'EUR' } } },
            { id: 'free', method: 'POST', path: '/free', script: 'gale', input: IN, output: OUT, tollMorsels: 1 },
        ],
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    }),
    scripts: { gale: 'export default async function(){ return { gale: 1 }; }' },
});
const reprice = async (amount: number): Promise<void> => {
    const r = await call(`/v1/extensions/${EXT}`, bob.token, source(amount), 'PUT');
    assert(r.status === 200, `new price: ${show(r)}`);
};
const contracts = async (token: string): Promise<Body[]> => (await call('/v1/exchange/entitlements', token)).body.data.entitlements as Body[];
const contractOf = async (token: string, action: string): Promise<Body | undefined> => (await contracts(token)).find(e => e.ext === EXT && e.action === action);
const mine = async (token: string): Promise<Body[]> => (await call('/v1/exchange/offerings?mine=1', token)).body.data.offerings as Body[];
const messages = async (token: string): Promise<string> => JSON.stringify((await call('/v1/messages/inbox', token)).body.data);
/** Agent work of bob's agent, listed by hand. */
const listWork = (task: string, over: Body = {}, token = bob.token) => call('/v1/exchange/offerings', token, {
    kind: 'agent-work', agent_name: writer.name, task_type: task, price_money: { amount: 500_000, currency: 'EUR' }, input_schema: IN, output_schema: OUT, usage_terms: terms, ...over,
});

await test('t01 setup: bob sells an extension action and his agent\'s work, alice and carol are other accounts', async () => {
    op = await registerOwner(BASE, `opm${stamp}`);
    alice = await registerOwner(BASE, `alicem${stamp}`);
    bob = await registerOwner(BASE, `bobm${stamp}`);
    carol = await registerOwner(BASE, `carolm${stamp}`);
    const inst = await call('/v1/extensions', bob.token, source(100_000));
    assert(inst.status === 201, `install ${show(inst)}`);
    assert((await call(`/v1/extensions/${EXT}/activate`, bob.token, {})).status === 200, 'activate');
    bobAgent = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write', 'wallet:read']);
    writer = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write'], `writer${stamp}`);
    carolAgent = await makeAgent(BASE, carol, ['exchange:read', 'exchange:write', 'exchange:invoke', 'ext:invoke']);
    assert((await call(`/v1/agents/${carolAgent.name}/purchase-limit`, carol.token, { currency: 'EUR', per_day: 5 }, 'PUT')).status === 200, 'limit');
    carolMcp = await openSession(BASE, carolAgent.token, 'market-bounds');
    const l = await call('/v1/exchange/offerings', bob.token, { ext: EXT, action: 'each', title: 'Gale', usage_terms: terms });
    assert(l.status === 201, `listed: ${show(l)}`);
    offering = l.body.data.offering.offeringId as string;
});

await test('t02 bob raises the price after carol read it: her acceptance is refused with both prices, and nothing is written', async () => {
    const read = (await call(`/v1/exchange/offerings/${offering}`, null)).body.data.offering as Body;
    assert(read.basePrice === 100_000, `carol reads: ${read.basePrice}`);
    await reprice(700_000);
    const no = await call('/v1/exchange/entitlements', carol.token, { offering_id: offering, expected_price: read.basePrice, expected_currency: read.currency });
    expectRefusal(no, 409, 'TERMS_CHANGED');
    assert(no.body.error.details?.expected?.price === 100_000 && no.body.error.details?.current?.price === 700_000, `both prices: ${show(no)}`);
    assert(/0\.10 EUR/.test(no.body.error.message) && /0\.70 EUR/.test(no.body.error.message), `in words: ${no.body.error.message}`);
    const raw = await call('/v1/exchange/entitlements', carol.token, { ext: EXT, action: 'each', contract_ref: 'c', expected_price: 100_000 });
    expectRefusal(raw, 409, 'TERMS_CHANGED');
    const mcp = await callTool(carolMcp, 'aimeat_exchange_accept', { offering_id: offering, expected_price: 100_000, expected_currency: 'EUR' });
    assert(mcp.isError && mcp.text.startsWith('TERMS_CHANGED') && mcp.text.includes('0.70 EUR'), `MCP: ${mcp.text.slice(0, 300)}`);
    assert(await contractOf(carol.token, 'each') === undefined, 'carol holds no contract');
});

await test('t03 the present price is accepted, a request that names no price is accepted as before, and an unreadable price is refused', async () => {
    const unreadable = await call('/v1/exchange/entitlements', carol.token, { offering_id: offering, expected_price: '700000' });
    // The contract's body check answers first; the route has the same rule where that check only reports.
    expectRefusal(unreadable, 400, 'VALIDATION_ERROR');
    assert(await contractOf(carol.token, 'each') === undefined, 'nothing is written');
    const ok = await call('/v1/exchange/entitlements', carol.token, { offering_id: offering, expected_price: 700_000, expected_currency: 'eur' });
    assert(ok.status === 201 && ok.body.data.entitlement.price_per_call === 700_000, `at the present price: ${show(ok)}`);
    await reprice(100_000);
    const none = await callTool(carolMcp, 'aimeat_exchange_accept', { offering_id: offering });
    assert(!none.isError && (await contractOf(carol.token, 'each'))?.price_per_call === 100_000, `no price named: ${none.text.slice(0, 300)}`);
});

await test('t04 a listing by hand is changed in place: one listing, the new price, the same id, the texts it had', async () => {
    const first = await listWork('letter', { title: 'A letter', description: 'One page', tags: ['text'] });
    assert(first.status === 201 && first.body.data.changed === false, `listed: ${show(first)}`);
    const id = first.body.data.offering.offeringId as string;
    const second = await listWork('letter', { price_money: { amount: 800_000, currency: 'EUR' } });
    assert(second.status === 201 && second.body.data.changed === true && second.body.data.offering.offeringId === id, `changed: ${show(second)}`);
    const rows = (await mine(bob.token)).filter(o => o.action === 'letter');
    assert(rows.length === 1 && rows[0].basePrice === 800_000, `one listing at the new price: ${JSON.stringify(rows.map(r => [r.offeringId, r.basePrice]))}`);
    assert(rows[0].title === 'A letter' && rows[0].description === 'One page' && rows[0].tags[0] === 'text', `its texts stay: ${JSON.stringify(rows[0]).slice(0, 300)}`);
    assert((await call(`/v1/exchange/offerings/${id}`, bob.token, undefined, 'DELETE')).status === 200, 'taken down');
    const gone = await callTool(carolMcp, 'aimeat_exchange_offering_get', { offering_id: id });
    assert(!gone.isError && gone.text.includes('delisted') && !gone.text.includes('One page') && !gone.text.includes('call_recipe'),
        `carol's agent reads that it is taken down and nothing more: ${gone.text.slice(0, 300)}`);
    const back = await listWork('letter', { title: 'Again' });
    assert(back.status === 201 && back.body.data.changed === false && back.body.data.offering.offeringId === id, `listed again under the same id: ${show(back)}`);
});

await test('t05 a plan that cannot be charged and a currency no sale settles in are refused; a valid plan is listed and accepted', async () => {
    const plan = { id: 'p', model: 'subscription', periodSeconds: 2_592_000, periodPrice: 900_000, callsPerWindow: 5, windowSeconds: 3600 };
    const bad: Array<[string, Body]> = [
        ['a period with no end', { plans: [{ ...plan, periodSeconds: 1e15 }] }],
        ['a block with no price', { plans: [{ id: 'b', model: 'bundle', blockSize: 10 }] }],
        ['plans that are no list', { plans: { id: 'p' } }],
        ['a currency of nowhere', { price_money: { amount: 500_000, currency: 'XQZ' } }],
        ['a price that is no whole number', { price_money: { amount: 0.5, currency: 'EUR' } }],
    ];
    for (const [what, over] of bad) {
        const r = await listWork('poem', over);
        assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `${what}: ${show(r)}`);
    }
    assert(!(await mine(bob.token)).some(o => o.action === 'poem'), 'none of them is on the market');
    const ok = await listWork('poem', { plans: [plan] });
    assert(ok.status === 201, `a valid plan: ${show(ok)}`);
    const a = await call('/v1/exchange/entitlements', carol.token, { offering_id: ok.body.data.offering.offeringId, plan_id: 'p', expected_price: 900_000, expected_plan: plan });
    assert(a.status === 201 && a.body.data.entitlement.pricing.periodPrice === 900_000, `accepted at the price of the period: ${show(a)}`);
});

await test('t06 a text, a list or a schema over its limit is refused with the limit, on a listing, a need and a bid', async () => {
    const many = Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`field_number_${i}`, { type: 'string' }]));
    const over: Array<[string, Body]> = [
        ['title', { title: 'x'.repeat(201) }], ['description', { description: 'x'.repeat(10_001) }],
        ['tags', { tags: Array.from({ length: 41 }, (_, i) => `t${i}`) }],
        ['input_schema', { input_schema: { type: 'object', properties: many } }],
        ['usage_terms.note', { usage_terms: { ...terms, note: 'x'.repeat(2_001) } }],
    ];
    for (const [field, body] of over) {
        const r = await listWork('essay', body);
        assert(r.status === 400 && r.body.error?.code === 'TOO_LARGE' && r.body.error.message.includes(field), `${field}: ${show(r)}`);
    }
    assert(!(await mine(bob.token)).some(o => o.action === 'essay'), 'none of them is on the market');
    const need = await call('/v1/exchange/needs', carol.token, { app_id: 'planner.html', description: 'x'.repeat(10_001) });
    expectRefusal(need, 400, 'TOO_LARGE');
    const mcp = await callTool(carolMcp, 'aimeat_exchange_need_post', { app_id: 'planner.html', description: 'x'.repeat(10_001) });
    assert(mcp.isError, `MCP: ${mcp.text.slice(0, 200)}`);
    assert(((await call('/v1/exchange/needs?mine=1', carol.token)).body.data.needs as Body[]).length === 0, 'no need was stored');
    const long = await listWork('essay', { title: 'x'.repeat(200), description: 'y'.repeat(10_000) });
    assert(long.status === 201, `at the limit it is listed: ${show(long)}`);
});

await test('t07 a server that takes no data offerings: a tool that returns records is not listed by hand, one that returns a text is', async () => {
    const setMode = (value: string) => call('/v1/admin/config', op.token, { changes: [{ path: 'consent.data_intermediation', value }] }, 'PUT');
    const records = { type: 'object', properties: { records: { type: 'array', items: { type: 'object' } } } };
    const manifest = await call('/v1/memory', bob.token, {
        key: `apps.wind${stamp}.tools`, visibility: 'public', value: { version: 1, tools: [
            { name: 'rows', description: 'rows', action_id: `ext:${EXT}:free`, inputSchema: IN, outputSchema: records, tollMorsels: 1 },
            { name: 'text', description: 'a text', action_id: `ext:${EXT}:extra`, inputSchema: IN, outputSchema: { type: 'object', properties: { text: { type: 'string' } } }, tollMorsels: 1 },
        ] },
    });
    assert(manifest.status === 201, `manifest: ${show(manifest)}`);
    const list = (tool: string) => call('/v1/exchange/offerings', bob.token, { kind: 'app-tool', app_id: `wind${stamp}`, tool, usage_terms: terms });
    assert((await setMode('none')).status === 200, 'the server takes none');
    try {
        const text = await list('text');
        assert(text.status === 201, `a tool that returns a text: ${show(text)}`);
        const no = await list('rows');
        expectRefusal(no, 403, 'DATA_INTERMEDIATION_NOT_OFFERED');
        const work = await listWork('dataset', { delivers_data: true });
        expectRefusal(work, 403, 'DATA_INTERMEDIATION_NOT_OFFERED');
        assert(!(await mine(bob.token)).some(o => o.action === 'rows' || o.action === 'dataset'), 'neither is on the market');
    } finally {
        assert((await setMode('report')).status === 200, 'the setting is back');
    }
    const later = await list('rows');
    assert(later.status === 201 && later.body.data.offering.deliversData === true, `where it is allowed it is listed and marked as data: ${show(later)}`);
});

await test('t08 what bob\'s agent lists is sold by bob: his name on the contract, and the money in his earnings', async () => {
    const before = ((await call('/v1/exchange/earnings', bob.token)).body.data.currencies as Body).EUR?.total ?? 0;
    // The tool of t07 sells the same call, and one call has one listing: it is taken down first.
    const over = (await mine(bob.token)).find(o => o.action === 'text')!;
    assert((await call(`/v1/exchange/offerings/${over.offeringId}`, bob.token, undefined, 'DELETE')).status === 200, 'the tool over it is taken down');
    const listed = await call('/v1/exchange/offerings', bobAgent.token, { ext: EXT, action: 'extra', title: 'Extra', usage_terms: terms });
    assert(listed.status === 201 && listed.body.data.offering.providerGhii === `${bob.name}@${NODE_ID}`, `the seller is bob: ${show(listed)}`);
    const a = await call('/v1/exchange/entitlements', carol.token, { offering_id: listed.body.data.offering.offeringId });
    assert(a.status === 201 && a.body.data.entitlement.provider === `${bob.name}@${NODE_ID}`, `the contract names bob: ${show(a)}`);
    assert((await call(`/v1/ext/${EXT}/extra`, carol.token, {})).status === 200, 'one paid call');
    for (const token of [bob.token, bobAgent.token]) {
        const e = (await call('/v1/exchange/earnings', token)).body.data as Body;
        assert(e.seller === `${bob.name}@${NODE_ID}` && e.currencies.EUR.total > before, `the earnings: ${before} → ${JSON.stringify(e.currencies)}`);
    }
});

await test('t09 the public lists come a page at a time and say how many rows there are', async () => {
    const all = (await call('/v1/exchange/offerings', null)).body.data as Body;
    assert(all.total >= 4 && all.count === all.offerings.length && all.next_offset === null, `all: ${all.count} of ${all.total}`);
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
        const page: Body = (await call(`/v1/exchange/offerings?limit=2&offset=${offset}&stats=1`, null)).body.data;
        assert(page.offerings.length <= 2 && page.total === all.total, `a page: ${page.offerings.length} of ${page.total}`);
        assert(page.offerings.every((o: Body) => typeof o.stats?.totalCalls === 'number'), 'each row has its use');
        seen.push(...page.offerings.map((o: Body) => o.offeringId as string));
        offset = page.next_offset as number | null;
    }
    assert(new Set(seen).size === all.total, `the pages hold every row once: ${seen.length} of ${all.total}`);
    const used = ((await call(`/v1/exchange/offerings?ext=${EXT}&action=extra&stats=1`, null)).body.data.offerings as Body[])[0];
    assert(used.stats.totalCalls === 1 && used.stats.activeContracts === 1, `the use of one listing: ${JSON.stringify(used.stats)}`);
});

await test('t10 a need for an app of another account is refused; one for carol\'s own app is posted, on REST and MCP', async () => {
    const pub = await call('/v1/memory', bob.token, { key: `note.${stamp}`, visibility: 'private', value: 'x' });
    assert(pub.status === 201, 'bob has an account');
    const no = await call('/v1/exchange/needs', carol.token, { app_id: `${bob.name}/planner.html`, description: 'wind for the planner' });
    expectRefusal(no, 403, 'NOT_YOUR_APP');
    const mcp = await callTool(carolMcp, 'aimeat_exchange_need_post', { app_id: `${bob.name}/planner.html`, description: 'wind for the planner' });
    assert(mcp.isError && mcp.text.startsWith('NOT_YOUR_APP'), `MCP: ${mcp.text.slice(0, 200)}`);
    assert(!((await call('/v1/exchange/needs', null)).body.data.needs as Body[]).some(n => String(n.appId).startsWith(`${bob.name}/`)), 'no such need is on the list');
    for (const app of ['planner.html', `${carol.name}/planner.html`]) {
        const ok = await call('/v1/exchange/needs', carol.token, { app_id: app, description: 'wind for my planner' });
        assert(ok.status === 201, `${app}: ${show(ok)}`);
    }
});

await test('t11 needs come a page at a time, and a closed need stays closed', async () => {
    const page = (await call('/v1/exchange/needs?mine=1&limit=1', carol.token)).body.data as Body;
    assert(page.needs.length === 1 && page.total === 2 && page.next_offset === 1, `one of two: ${JSON.stringify(page).slice(0, 200)}`);
    const id = page.needs[0].needId as string;
    expectRefusal(await call(`/v1/exchange/needs/${id}/close`, bob.token, {}), 404, 'NOT_FOUND');
    assert((await call(`/v1/exchange/needs/${id}/close`, carol.token, {})).status === 200, 'carol closes it');
    const open = (await call('/v1/exchange/needs?open=1&mine=1', carol.token)).body.data as Body;
    assert(open.total === 1 && open.needs[0].needId !== id, `the other is open: ${JSON.stringify(open).slice(0, 200)}`);
});

const needOf = async (over: Body): Promise<string> => {
    const r = await call('/v1/exchange/needs', carol.token, { app_id: 'planner.html', description: 'gales', ...over });
    assert(r.status === 201, `need: ${show(r)}`);
    return r.body.data.need.needId as string;
};
const bidOn = async (need: string, action = 'each'): Promise<string> => {
    const r = await call(`/v1/exchange/needs/${need}/bids`, bob.token, { ext: EXT, action });
    assert(r.status === 201, `bid: ${show(r)}`);
    return r.body.data.bid.bidId as string;
};
const takeBid = (need: string, bid: string, body: Body = {}) => call(`/v1/exchange/needs/${need}/bids/${bid}/accept`, carol.token, body);
const needState = async (id: string): Promise<string> => ((await call('/v1/exchange/needs?mine=1', carol.token)).body.data.needs as Body[]).find(n => n.needId === id)!.state;

await test('t12 a bid shows its price, and is accepted at that price or not at all', async () => {
    const need = await needOf({ budget_unit: 'money', budget_cap: 5_000_000 });
    const bid = await bidOn(need);
    const shown = ((await call(`/v1/exchange/needs/${need}/bids`, null)).body.data.bids as Body[])[0];
    assert(shown.price?.amount === 100_000 && shown.price.currency === 'EUR', `the bid's price: ${JSON.stringify(shown)}`);
    await reprice(600_000);
    const no = await takeBid(need, bid);
    expectRefusal(no, 409, 'TERMS_CHANGED');
    assert(await needState(need) === 'open', 'the need is still open');
    await reprice(100_000);
    const ok = await takeBid(need, bid);
    assert(ok.status === 201 && await needState(need) === 'matched', `at its price: ${show(ok)}`);
    // The bid itself reads accepted by now, so it is no open bid any more.
    expectRefusal(await takeBid(need, bid), 404, 'NOT_FOUND');
});

await test('t13 a budget that does not cover one charge or is in another unit refuses the bid and leaves the need open; a closed need takes none', async () => {
    const low = await needOf({ budget_unit: 'money', budget_cap: 5_000 });
    const lowBid = await bidOn(low);
    expectRefusal(await takeBid(low, lowBid), 400, 'BUDGET_TOO_LOW');
    assert(await needState(low) === 'open', 'the need is still open');
    assert((await takeBid(low, lowBid, { cap_units: 2_000_000 })).status === 201, 'with a larger budget it is accepted');
    const pace = await needOf({ budget_unit: 'money', budget_cap: 7_000_000 });
    const paceBid = await bidOn(pace, 'free');
    expectRefusal(await takeBid(pace, paceBid), 400, 'BUDGET_UNIT_MISMATCH');
    assert(await needState(pace) === 'open' && await contractOf(carol.token, 'free') === undefined, 'no contract, and the need is open');
    const over = await needOf({});
    const overBid = await bidOn(over);
    assert((await call(`/v1/exchange/needs/${over}/close`, carol.token, {})).status === 200, 'carol closes the need');
    expectRefusal(await takeBid(over, overBid), 409, 'NEED_CLOSED');
    assert(await needState(over) === 'closed', 'it stays closed');
});

await test('t14 one seller has at most ten open bids on one need; the ten are listed and one is accepted', async () => {
    const need = await needOf({});
    let last = '';
    for (let i = 0; i < 10; i++) last = await bidOn(need);
    expectRefusal(await call(`/v1/exchange/needs/${need}/bids`, bob.token, { ext: EXT, action: 'each' }), 409, 'TOO_MANY_BIDS');
    assert(((await call(`/v1/exchange/needs/${need}/bids`, null)).body.data.bids as Body[]).length === 10, 'ten are listed');
    assert((await takeBid(need, last)).status === 201, 'and the tenth is accepted');
});

const grant = (token: string, consumer: string, over: Body = {}) => call('/v1/exchange/grants', token, { offering_id: offering, consumer, ...over });
const revoke = (token: string, body: Body) => call('/v1/exchange/grants/revoke', token, body);
await test('t15 a grant that names an agent says that it opens to the whole account, and is withdrawn by the account\'s name', async () => {
    const g = await grant(bob.token, `${carolAgent.name}#${carol.name}`, { app_id: 'club.html', reason: { app_id: 'club.html', role: 'member' } });
    assert(g.status === 201 && g.body.data.grant.opens_to === `${carol.name}@${NODE_ID}`, `it says who it opens to: ${show(g)}`);
    const spent = (await contractOf(carol.token, 'each'))!.budget.spent_units as number;
    assert((await call(`/v1/ext/${EXT}/each`, carolAgent.token, {})).status === 200, 'the agent calls');
    assert((await contractOf(carol.token, 'each'))!.budget.spent_units === spent, 'and carol pays nothing for it');
    const off = await revoke(bob.token, { app_id: 'club.html', consumer: carol.name });
    assert(off.status === 200 && off.body.data.revoked === 1, `withdrawn by her name: ${show(off)}`);
    const list = (await call('/v1/exchange/grants', bob.token)).body.data.grants as Body[];
    assert(list.length === 1 && list[0].state === 'revoked', `the grant is over: ${JSON.stringify(list).slice(0, 200)}`);
});

await test('t16 alice cannot withdraw bob\'s grant with a listing record of her own that names his action; bob can', async () => {
    assert((await grant(bob.token, carol.name)).status === 201, 'bob carries carol');
    const id = `off-forged-${stamp}`, now = new Date().toISOString();
    const w = await call('/v1/memory', alice.token, { key: `exchange.offering.${id}`, visibility: 'public', value: {
        offeringId: id, providerGhii: `${alice.name}@${NODE_ID}`, providerOwner: alice.name, kind: 'ext-action', surface: null, ext: EXT, action: 'each',
        title: 'Gale', description: 'x', unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null, usageTerms: null, tags: [], state: 'listed', createdAt: now, updatedAt: now,
    } });
    assert(w.status === 201, `alice's record: ${show(w)}`);
    const no = await revoke(alice.token, { offering_id: id, consumer: carol.name });
    assert(no.status === 200 ? no.body.data.revoked === 0 : no.body.error?.code === 'NOT_FOUND', `nothing of hers to withdraw: ${show(no)}`);
    const row = async () => ((await call('/v1/exchange/grants', bob.token)).body.data.grants as Body[]).find(g => g.action === 'each')!;
    assert((await row()).state === 'active', 'bob\'s grant is as it was');
    const yes = await revoke(bob.token, { offering_id: offering, consumer: carol.name });
    assert(yes.status === 200 && yes.body.data.revoked === 1 && (await row()).state === 'revoked', `bob withdraws it: ${show(yes)}`);
});

const propose = (token: string, terms_: Body) => call('/v1/exchange/proposals', token, { ext: EXT, action: 'each', consumer_gaii: `${alice.name}@${NODE_ID}`, ...terms_ });
await test('t17 a stranger\'s note is not in the notice and makes no contact; the note of an accepted contact is', async () => {
    assert((await call('/v1/exchange/entitlements', alice.token, { offering_id: offering })).status === 201, 'alice accepts bob\'s listing');
    const words = `see my other offer ${stamp}`;
    const first = await propose(alice.token, { new_cap_units: 9_000_000, note: words });
    assert(first.status === 201, `proposed: ${show(first)}`);
    const told = await messages(bob.token);
    assert(told.includes('proposed a change to your contract'), `bob is told: ${told.slice(0, 300)}`);
    assert(!told.includes(words) && told.includes('They wrote a note with it'), 'the notice says that there is a note, and not what it says');
    const listed = ((await call('/v1/exchange/proposals', bob.token)).body.data.proposals as Body[]).find(p => p.proposal_id === first.body.data.proposal.proposal_id)!;
    assert(listed.note === words, 'bob reads the note on the proposal');
    const contact = ((await call('/v1/contacts', bob.token)).body.data.contacts as Body[]).find(c => String(c.contact_id).startsWith(`${alice.name}@`));
    assert(contact?.state !== 'accepted', `alice is no accepted contact of his by that: ${JSON.stringify(contact)}`);
    const add = await call('/v1/contacts', bob.token, { contact_id: `${alice.name}@${NODE_ID}` });
    assert(add.status === 201, `bob adds alice: ${show(add)}`);
    const known = `thank you ${stamp}`;
    assert((await propose(alice.token, { new_cap_units: 9_100_000, note: known })).status === 201, 'a second proposal');
    assert((await messages(bob.token)).includes(known), 'the note of a contact is in the notice');
});

await test('t18 one party has at most five open proposals on one contract; a withdrawn one makes room, and the other party is not held', async () => {
    for (let i = 0; i < 3; i++) assert((await propose(alice.token, { new_cap_units: 9_200_000 + i })).status === 201, `proposal ${i + 3}`);
    const sixth = await propose(alice.token, { new_cap_units: 9_900_000 });
    expectRefusal(sixth, 409, 'TOO_MANY_PROPOSALS');
    const open = ((await call('/v1/exchange/proposals', alice.token)).body.data.proposals as Body[]).filter(p => p.status === 'pending');
    assert(open.length === 5, `five are open: ${open.length}`);
    assert((await propose(bob.token, { new_price_per_call: 90_000 })).status === 201, 'bob proposes on the same contract');
    assert((await call(`/v1/exchange/proposals/${open[0].proposal_id}/withdraw`, alice.token, {})).status === 200, 'alice withdraws one');
    assert((await propose(alice.token, { new_cap_units: 9_900_000 })).status === 201, 'and proposes again');
});

finish();
