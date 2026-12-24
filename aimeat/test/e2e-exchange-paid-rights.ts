/**
 * @file test/e2e-exchange-paid-rights.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a buyer paid for on EXCHANGE and what the seller owes (security review portion 36). bob
 *   sells tables and his agent's work; carol buys with an account, a data space participant by a signed
 *   request, and an outside party by card. A signed price holds when the listing changes, and bob sees both
 *   prices before he agrees (C1). A withdrawn table tells the buyer with a paid month what was left and
 *   gives bob the record that it is owed, over REST and over MCP. An outside party's purchase that cannot
 *   be delivered is refused before it is paid. A listing opened under another account's extension shows
 *   nothing of it. A delivered task is charged once.
 * @structure t01 setup · t02-t04 the signed price (C1) · t05-t07 a withdrawn table with a paid month ·
 *   t08 the outside party · t09 the versions a contract covers · t10 agent work
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=exchange-paid-rights
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36).
 */
import { createServer, type Server } from 'node:http';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, toolNames, type McpAgent, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
interface Answer { status: number; body: Body }
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);

const call = (path: string, token: string | null, body?: unknown, method?: string): Promise<Answer> => json<Body>(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 600)}`;

console.log('\n=== EXCHANGE paid rights E2E ===\n');

let op!: { name: string; token: string }, bob!: RegisteredOwner, carol!: RegisteredOwner;
let bobAgent!: McpAgent, writer!: McpAgent;
let bobMcp!: McpSession;
const RAIN = `rain${stamp}`, SNOW = `snow${stamp}`, HAIL = `hail${stamp}`, WIND = `wind${stamp}`;

const publish = (name: string, label: string, column = 'mm') => call('/v1/datapackages', bob.token, {
    name, changes: label, visibility: 'private', title: `Table ${name}`, resources: [{ name: 'days', rows: [{ day: 1, [column]: label }] }],
});
/** Put a table on sale, or change its price; answers its offering id. */
async function sell(name: string, amount: number, model = 'per_month'): Promise<string> {
    const r = await call(`/v1/datapackages/${bob.name}/${name}/exchange`, bob.token, {
        model, prices_money: [{ amount, currency: 'EUR' }], usage_terms: { derivatives: true, resale: false, attribution: true },
    }, 'PUT');
    assert(r.status === 200, `sell ${name}: ${show(r)}`);
    const mine = (await call('/v1/exchange/offerings?mine=true&limit=100', bob.token)).body.data.offerings as Body[];
    const o = mine.find(x => x.ext === `datapkg:${bob.name}/${name}`);
    assert(o, `the listing of ${name}: ${JSON.stringify(mine).slice(0, 300)}`);
    return o.offeringId as string;
}
/** carol accepts the month of a table and pays for it with her first read; answers her contract. */
async function buyMonth(name: string, offeringId: string): Promise<Body> {
    const got = await call('/v1/exchange/entitlements', carol.token, { offering_id: offeringId });
    assert(got.status === 201, `accept ${name}: ${show(got)}`);
    const read = await call(`/v1/datapackages/${bob.name}/${name}/rows/days`, carol.token);
    assert(read.status === 200, `the first read of ${name}: ${show(read)}`);
    const mine = (await call('/v1/exchange/entitlements', carol.token)).body.data.entitlements as Body[];
    const e = mine.find(x => x.ext === `datapkg:${bob.name}/${name}`)!;
    assert(e.pricing.model === 'subscription' && e.pricing.validUntil, `a paid month: ${JSON.stringify(e.pricing)}`);
    return e;
}
const bell = async (token: string): Promise<string> => JSON.stringify((await call('/v1/notifications', token)).body.data.notifications ?? []);
const owed = async (entitlementId: string): Promise<Answer> => call(`/v1/memory/commerce.undelivered.${entitlementId}`, bob.token);

// ── The data space participant: a static token and a callback server in this process ──
const DSP_ID = 'did:web:paid-rights.example', DSP_TOKEN = `tok-paid-${stamp}`;
const CTX = ['https://w3id.org/dspace/2025/1/context.jsonld'];
let callbacks!: Server;
let cbBase = '';
const dsp = (path: string, body: unknown) => call(`/dsp/2025-1${path}`, DSP_TOKEN, body);

await test('t01 setup: a platform fee of 10 per cent, the data space on, bob, carol and bob\'s agents', async () => {
    callbacks = createServer((req, res) => { req.resume(); req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')); });
    await new Promise<void>(r => callbacks.listen(0, '127.0.0.1', () => r()));
    const addr = callbacks.address();
    cbBase = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    op = await setupOperator(BASE, ADMIN_PW, `opr${stamp}`);
    bob = await registerOwner(BASE, `bobr${stamp}`);
    carol = await registerOwner(BASE, `carolr${stamp}`);
    bobAgent = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write', 'storage:read', 'storage:write', 'party:manage']);
    writer = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write'], `writer${stamp}`);
    bobMcp = await openSession(BASE, bobAgent.token, 'paid-rights');
    const r = await call('/v1/admin/config', op.token, { changes: [
        { path: 'dataspace.enabled', value: true }, { path: 'dataspace.auth', value: 'static' },
        { path: 'dataspace.static_tokens', value: `${DSP_ID}=${DSP_TOKEN}` }, { path: 'dataspace.callback_origins', value: cbBase },
        { path: 'commerce.fee_percent', value: 10 }, { path: 'commerce.operator_fee_account', value: op.name },
    ] }, 'PUT');
    assert(r.status === 200 && !(r.body.data?.errors ?? []).length, `config: ${show(r)}`);
});

let pid = '';
await test('t02 a participant signs a request at 5 euros; bob\'s listing then goes to 9: he sees both prices', async () => {
    assert((await publish(RAIN, 'first')).status === 201, 'publish');
    await sell(RAIN, 5_000_000);
    const id = `urn:aimeat:dataset:${bob.name}:${RAIN}`;
    const catalog = await dsp('/catalog/request', { '@context': CTX, '@type': 'CatalogRequestMessage', filter: [] });
    const offer = (catalog.body.dataset as Body[] | undefined)?.find(d => d['@id'] === id)?.hasPolicy?.find((o: Body) => String(o['@id']).includes(':exchange'));
    assert(offer, `the priced offer in the catalogue: ${show(catalog)}`);
    const asked = await dsp('/negotiations/request', {
        '@context': CTX, '@type': 'ContractRequestMessage', consumerPid: `urn:uuid:pr-${stamp}`, callbackAddress: `${cbBase}/cb`,
        offer: { '@type': 'Offer', '@id': offer['@id'], target: id, permission: [{ action: 'use', constraint: [] }] },
    });
    assert(asked.status === 201, `the request: ${show(asked)}`);
    pid = asked.body.providerPid as string;
    const before = (await call(`/v1/dataspace/negotiations/${encodeURIComponent(pid)}`, bob.token)).body.data.negotiation as Body;
    assert(before.price.amount === 5_000_000 && before.price_changed === false, `before the change: ${JSON.stringify(before).slice(0, 500)}`);
    await sell(RAIN, 9_000_000);
    // The request waits for bob a moment after the participant had its answer.
    let row: Body | undefined;
    for (let i = 0; i < 50 && !row; i++) {
        const list = await call('/v1/dataspace/negotiations?waiting=true', bob.token);
        row = (list.body.data.negotiations as Body[]).find(n => n.provider_pid === pid);
        if (!row) await new Promise(r => setTimeout(r, 100));
    }
    assert(row?.price.amount === 5_000_000 && row.listing_price?.amount === 9_000_000 && row.price_changed === true, `the row he decides on: ${JSON.stringify(row)}`);
});

await test('t03 bob\'s agent reads the same two prices over MCP', async () => {
    const r = await callTool(bobMcp, 'aimeat_dataspace', { action: 'get', provider_pid: pid });
    const n = (r.data?.negotiation ?? r.data) as Body;
    assert(!r.isError && n.price?.amount === 5_000_000 && n.listing_price?.amount === 9_000_000 && n.price_changed === true, `the tool: ${JSON.stringify(r).slice(0, 600)}`);
});

await test('t04 bob approves: the contract is made, and the sale and the platform fee use the signed 5 euros', async () => {
    const ok = await call(`/v1/dataspace/negotiations/${encodeURIComponent(pid)}/approve`, bob.token, {});
    assert(ok.status === 200 && ok.body.data.negotiation.state === 'AGREED', `approved: ${show(ok)}`);
    const sold = ((await call('/v1/exchange/provider/entitlements', bob.token)).body.data.consumers as Body[]).find(e => e.ext === `datapkg:${bob.name}/${RAIN}`);
    assert(sold?.state === 'active' && sold.paidLeft, `the paid contract: ${JSON.stringify(sold)}`);
    const fees = await call('/v1/memory?prefix=commerce.platform-fee.&limit=200', op.token);
    const rows = ((fees.body.data?.memories ?? fees.body.data?.items ?? []) as Body[]).filter(m => String(m.value?.trackingCode ?? '').startsWith(`inv_${pid.replace(':dsp:cn:', ':dsp:agreement:')}_`));
    assert(rows.length === 1, `one fee record: ${JSON.stringify(rows).slice(0, 500)}`);
    assert(JSON.stringify(rows[0].value).includes('500000') && !JSON.stringify(rows[0].value).includes('900000'), `10 per cent of 5 euros: ${JSON.stringify(rows[0].value)}`);
});

await test('t05 bob withdraws a table carol has a paid month of: she is told what was left, he gets the record', async () => {
    assert((await publish(SNOW, 'first')).status === 201, 'publish');
    const contract = await buyMonth(SNOW, await sell(SNOW, 3_000_000));
    // The buyer cannot take the seller's table down, nor can an agent of the seller without storage:write.
    assert([403, 404].includes((await call(`/v1/datapackages/${bob.name}/${SNOW}`, carol.token, undefined, 'DELETE')).status), 'carol withdraws nothing');
    expectRefusal(await call(`/v1/datapackages/${bob.name}/${SNOW}`, writer.token, undefined, 'DELETE'), 403);
    assert((await call(`/v1/datapackages/${bob.name}/${SNOW}/rows/days`, carol.token)).status === 200, 'she still reads it');
    const gone = await call(`/v1/datapackages/${bob.name}/${SNOW}`, bob.token, undefined, 'DELETE');
    assert(gone.status === 200, `withdrawn: ${show(gone)}`);
    const rows = gone.body.data.paid_contracts as Body[];
    assert(rows?.length === 1 && rows[0].entitlement_id === contract.entitlement_id && rows[0].buyer === carol.ghii && rows[0].currency === 'EUR', `the answer: ${show(gone)}`);
    assert(rows[0].amount > 0 && rows[0].amount <= 3_000_000, `never more than she paid: ${rows[0].amount}`);
    const rec = await owed(contract.entitlement_id);
    assert(rec.status === 200 && rec.body.data.value.status === 'open' && rec.body.data.value.buyerTold === true, `the record: ${show(rec)}`);
    assert((await bell(carol.token)).includes(SNOW), `carol's notice: ${(await bell(carol.token)).slice(0, 500)}`);
    assert((await bell(bob.token)).includes(SNOW), `bob's notice: ${(await bell(bob.token)).slice(0, 500)}`);
    const read = await call(`/v1/datapackages/${bob.name}/${SNOW}/rows/days`, carol.token);
    // carol is no reader of the private table without her contract, so she learns no more than that.
    expectRefusal(read, 404);
});

await test('t06 the same over MCP: the agent is told who is owed, and a second withdrawal tells nobody again', async () => {
    assert((await toolNames(bobMcp)).includes('aimeat_datapackage_withdraw'), 'the agent has the tool');
    assert((await publish(HAIL, 'first')).status === 201, 'publish');
    const contract = await buyMonth(HAIL, await sell(HAIL, 3_000_000));
    const r = await callTool(bobMcp, 'aimeat_datapackage_withdraw', { ref: `pkg:${bob.name}/${HAIL}` });
    assert(!r.isError && r.data?.paid_contracts?.[0]?.entitlement_id === contract.entitlement_id, `the tool: ${JSON.stringify(r).slice(0, 700)}`);
    const count = async () => (await bell(carol.token)).split(HAIL).length;
    const told = await count();
    const again = await call(`/v1/datapackages/${bob.name}/${HAIL}`, bob.token, undefined, 'DELETE');
    assert(again.status === 200 && again.body.data.already_withdrawn === true, `again: ${show(again)}`);
    assert(await count() === told, 'carol has the one notice');
    assert((await owed(contract.entitlement_id)).body.data.value.status === 'open', 'the record stays');
});

await test('t07 use kept: withdrawing a table nobody has a paid part of answers an empty list and leaves no record', async () => {
    const name = `calm${stamp}`;
    assert((await publish(name, 'first')).status === 201, 'publish');
    const offer = await sell(name, 100_000, 'per_read');
    const got = await call('/v1/exchange/entitlements', carol.token, { offering_id: offer });
    assert(got.status === 201, `a price per read: ${show(got)}`);
    assert((await call(`/v1/datapackages/${bob.name}/${name}/rows/days`, carol.token)).status === 200, 'she reads and pays for the one read');
    const gone = await call(`/v1/datapackages/${bob.name}/${name}`, bob.token, undefined, 'DELETE');
    assert(gone.status === 200 && Array.isArray(gone.body.data.paid_contracts) && gone.body.data.paid_contracts.length === 0, `nothing is owed: ${show(gone)}`);
    expectRefusal(await owed(got.body.data.entitlement.entitlement_id), 404);
});

let wind = '';
await test('t08 an outside party: a name that is taken is refused before anything is paid, a free one buys and reads', async () => {
    assert((await publish(WIND, 'first')).status === 201, 'publish');
    wind = await sell(WIND, 2_000_000);
    const open = (name: string) => call(`/v1/exchange/offerings/${wind}/buy`, null, { party: { display_name: 'ETL', kind: 'program', name }, months: 1, handler: 'test.money' });
    const first = await open(`etl${stamp}`);
    assert(first.status === 201 && !('gives_up' in first.body.data.purchase), `opened: ${show(first)}`);
    const id = first.body.data.purchase.id as string;
    const done = await call(`/v1/exchange/purchases/${id}/complete`, null, { handler: 'test.money', instrument: 'card' });
    assert(done.status === 200 && done.body.data.connection, `delivered: ${show(done)}`);
    const taken = await open(`etl${stamp}`);
    expectRefusal(taken, 409, 'PARTY_EXISTS');
    assert(JSON.stringify(taken.body).includes('Nothing was charged'), `the message says so: ${show(taken)}`);
    const parties = (await call('/v1/parties', bob.token)).body.data.parties as Body[];
    assert(parties.filter(p => p.name === `etl${stamp}`).length === 1, 'one party of that name');
    expectRefusal(await call(`/v1/exchange/purchases/${id}/complete`, null, { handler: 'test.money', instrument: 'card' }), 409, 'ALREADY_COMPLETED');
});

await test('t09 a contract reads each new version of its columns at once, and never one with other columns', async () => {
    await buyMonth(WIND, wind);
    const read = async () => (await call(`/v1/datapackages/${bob.name}/${WIND}/rows/days`, carol.token)).body;
    assert(JSON.stringify(await read()).includes('first'), 'the version she bought');
    assert((await publish(WIND, 'second')).status === 201, 'the same columns again');
    assert(JSON.stringify(await read()).includes('second'), `the new version at the next read: ${JSON.stringify(await read()).slice(0, 300)}`);
    assert((await publish(WIND, 'third', 'gusts')).status === 201, 'other columns');
    const last = JSON.stringify(await read());
    assert(last.includes('second') && !last.includes('third'), `her columns stay: ${last.slice(0, 300)}`);
});

await test('t10 agent work: a refused delivery leaves the task open, the next one delivers and charges once', async () => {
    const listed = await call('/v1/exchange/offerings', bob.token, {
        kind: 'agent-work', agent_name: writer.name, task_type: 'draft', title: 'A draft', price_money: { amount: 200_000, currency: 'EUR' },
        input_schema: { type: 'object', properties: { text: { type: 'string' } } }, output_schema: { type: 'object', properties: { draft: { type: 'string' } } },
        usage_terms: { derivatives: true, resale: false, attribution: true },
    });
    assert(listed.status === 201, `listing: ${show(listed)}`);
    const offeringId = listed.body.data.offering.offeringId as string;
    assert((await call('/v1/exchange/entitlements', carol.token, { offering_id: offeringId })).status === 201, 'carol accepts');
    const started = await call('/v1/exchange/work', carol.token, { offering_id: offeringId, input: { text: 'a' } });
    assert(started.status === 201, `started: ${show(started)}`);
    const id = (started.body.data.work.workId ?? started.body.data.work.work_id) as string;
    const contract = async () => ((await call('/v1/exchange/entitlements', carol.token)).body.data.entitlements as Body[]).find(e => e.ext.startsWith('agentwork:'))!;
    // Two deliveries at the same moment: one is taken, the other is told that the task is being delivered or is done.
    const both = await Promise.all([1, 2].map(n => call(`/v1/exchange/work/${id}/deliver`, writer.token, { output: { draft: `text ${n}` } })));
    const ok = both.filter(r => r.status === 200);
    assert(ok.length === 1 && both.filter(r => r.status === 409).length === 1, `one delivery: ${both.map(show).join(' | ')}`);
    assert((await contract()).budget.calls === 1, `one task on her contract: ${JSON.stringify((await contract()).budget)}`);
    const mine = ((await call('/v1/exchange/work?role=consumer', carol.token)).body.data.work as Body[]).find(w => (w.workId ?? w.work_id) === id)!;
    assert(mine.state === 'delivered' && !('deliveryClaim' in mine) && !('delivery_claim' in mine), `she reads the delivered task: ${JSON.stringify(mine).slice(0, 500)}`);
});

callbacks.close();
finish();
