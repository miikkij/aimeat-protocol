/**
 * @file test/e2e-mcp-exchange-twins.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The EXCHANGE and wallet tools of the node MCP answer what their REST twins answer, because
 *   both call one service (security review portion 17, coherence C1 to C6):
 *     C1 aimeat_exchange_offerings with `ext` alone or `action` alone narrows, as GET /v1/exchange/offerings does;
 *     C2 aimeat_exchange_offering_get answers the agent-work and data-package call recipes and `money_mode`;
 *     C3 agent work delivered over REST books the provider's beneficiary split and strips `_revenue`, as MCP does;
 *     C4 POST /v1/exchange/entitlements contracts a raw extension action by its short name, as MCP does;
 *     C5 aimeat_app_tool_invoke records an agent's metered call as the agent's and writes `app_tool_paid`;
 *     C6 aimeat_wallet_transactions names `initiator_gaii`, aimeat_exchange_contracts names `callers`.
 *
 *   Designed use: an owner's agent browses, reads, contracts, calls and delivers on EXCHANGE over MCP with
 *   the answers the EXCHANGE app gets over REST; a provider's agent delivers work and its beneficiaries
 *   are paid their share whichever surface delivered.
 *   Seen red on the old code (sources of the six candidates checked out): tests 2 (`ext` alone listed the
 *   whole market), 3 (the agent-work recipe was /v1/ext/), 4 (carol's share was not booked on the REST
 *   delivery), 6 (the short name answered 404), 8 (no app_tool_paid event) and 9 (no initiator_gaii).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-exchange-twins
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 17, coherence C1 to C6).
 */
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const SHORT = `twx${stamp}`;
const APP_ID = `twapp${stamp}`;
const PKG = `twpkg${stamp}`;
const TERMS = { derivatives: true, resale: false, attribution: true };
const IN_SCHEMA = { type: 'object', properties: { q: { type: 'string' } } };
const OUT_SCHEMA = { type: 'object', properties: { echo: {}, caller: { type: 'string' } } };
const PRICE = 500_000;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 400);
const post = (path: string, token: string, body: unknown, method = 'POST') =>
    json(path, { method, headers: auth(token), body: JSON.stringify(body) });
const get = (path: string, token?: string) => json(path, token ? { headers: auth(token) } : {});

console.log('\n=== EXCHANGE and wallet tools answer what their REST twins answer ===\n');

let op: RegisteredOwner, bob: RegisteredOwner, alice: RegisteredOwner, carol: RegisteredOwner, dave: RegisteredOwner;
let bobAgent: McpAgent, aliceAgent: McpAgent;
let bobS: McpSession, aliceS: McpSession;
let STORED = '';
let workOfferingId = '', pkgOfferingId = '', extOfferingId = '', toolOfferingId = '';

/** carol's or dave's accrued beneficiary share in EUR, as they read it. */
async function accrued(who: RegisteredOwner): Promise<number> {
    const r = await get('/v1/commerce/beneficiary/earnings', who.token);
    assert(r.status === 200, `earnings of ${who.name}: ${r.status} ${short(r.body)}`);
    return Number(r.body.data.totals?.EUR?.accrued ?? 0);
}
/** A work item as its consumer alice reads it. */
async function aliceWork(workId: string): Promise<Body | undefined> {
    const r = await get('/v1/exchange/work', alice.token);
    assert(r.status === 200, `alice's work list: ${r.status}`);
    return (r.body.data.work as Body[]).find(w => w.work_id === workId);
}
async function startWork(): Promise<string> {
    const r = await post('/v1/exchange/work', alice.token, { offering_id: workOfferingId, input: { text: 'a document' } });
    assert(r.status === 201, `alice starts work: ${r.status} ${short(r.body)}`);
    return r.body.data.work.work_id;
}
/** Poll a read a few times: an account event is written after the answer. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
    let v = await read();
    for (let i = 0; i < 20 && !ok(v); i++) { await new Promise(r => setTimeout(r, 150)); v = await read(); }
    return v;
}

await test('1. Setup: bob sells an extension action, an app tool, agent work and a data package; alice and agents', async () => {
    op = await setupOperator(BASE, ADMIN_PW, `twop${stamp}`);
    bob = await registerOwner(BASE, `twbob${stamp}`);
    alice = await registerOwner(BASE, `twalice${stamp}`);
    carol = await registerOwner(BASE, `twcarol${stamp}`);
    dave = await registerOwner(BASE, `twdave${stamp}`);
    // A listed data package and an extension action delivering data need the intermediation mode.
    const mode = await post('/v1/admin/config', op.token, { changes: [{ path: 'consent.data_intermediation', value: 'report' }] }, 'PUT');
    assert(mode.status === 200, `mode: ${mode.status} ${short(mode.body)}`);
    // Stored in bob's namespace, `<bob>/<short>`: the form every install takes once a name is held.
    STORED = `${bob.name}/${SHORT}`;
    const manifest = JSON.stringify({
        metadata: { name: SHORT, version: '1.0.0', description: 'exchange twins e2e', author: 'e2e' },
        actions: [
            { id: 'echo', method: 'POST', path: '/echo', script: 'echo', input: IN_SCHEMA, output: OUT_SCHEMA, tollMorsels: 6 },
            // The app tool's own capability: one capability is one listing.
            { id: 'brief', method: 'POST', path: '/brief', script: 'echo', input: IN_SCHEMA, output: OUT_SCHEMA },
        ],
        config: { public_access: { default: true } },
        limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const scripts = { echo: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }' };
    const put = await post(`/v1/extensions/${encodeURIComponent(STORED)}`, bob.token, { manifest, scripts }, 'PUT');
    assert(put.status === 201 && put.body.data.extension.full_name === STORED, `install: ${put.status} ${short(put.body)}`);
    const on = await post(`/v1/extensions/${encodeURIComponent(STORED)}/activate`, bob.token, {});
    assert(on.status === 200, `activate: ${on.status} ${short(on.body)}`);
    const ext = await post('/v1/exchange/offerings', bob.token, { ext: STORED, action: 'echo', title: 'Echo', usage_terms: TERMS });
    assert(ext.status === 201 && ext.body.data.offering.ext === STORED, `ext offering: ${ext.status} ${short(ext.body)}`);
    extOfferingId = ext.body.data.offering.offeringId;
    // An app tool bound to that action, paced 8 morsels a call.
    const w = await post('/v1/memory', bob.token, { key: `apps.${APP_ID}.tools`, visibility: 'public', value: { version: 1, tools: [
        { name: 'getbrief', description: 'Brief', action_id: `ext:${STORED}:brief`, inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, tollMorsels: 8 },
    ] } });
    assert(w.status === 201, `manifest: ${w.status} ${short(w.body)}`);
    const tool = await post('/v1/exchange/offerings', bob.token, { kind: 'app-tool', app_id: APP_ID, tool: 'getbrief', title: 'Brief', usage_terms: TERMS });
    assert(tool.status === 201, `app-tool offering: ${tool.status} ${short(tool.body)}`);
    toolOfferingId = tool.body.data.offering.offeringId;
    // Agent work priced in money, so a delivery shares revenue.
    const worker = await post('/v1/agents', bob.token, { name: 'worker', owner: bob.name, capabilities: ['actions'] });
    assert(worker.status === 201, `worker: ${worker.status} ${short(worker.body)}`);
    const aw = await post('/v1/exchange/offerings', bob.token, {
        kind: 'agent-work', agent_name: 'worker', task_type: 'summarize', title: 'Summaries', usage_terms: TERMS,
        price_money: { amount: PRICE, currency: 'EUR' },
        input_schema: { type: 'object', properties: { text: { type: 'string' } } },
        output_schema: { type: 'object', properties: { summary: { type: 'string' } } },
    });
    assert(aw.status === 201 && aw.body.data.offering.kind === 'agent-work', `agent-work offering: ${aw.status} ${short(aw.body)}`);
    workOfferingId = aw.body.data.offering.offeringId;
    const pub = await post('/v1/datapackages', bob.token, { name: PKG, changes: 'v', visibility: 'private', resources: [{ name: 'items', rows: [{ id: 1, label: 'one' }] }] });
    assert(pub.status === 201, `package: ${pub.status} ${short(pub.body)}`);
    const sell = await post(`/v1/datapackages/${bob.name}/${PKG}/exchange`, bob.token, { model: 'per_read', prices_money: [{ amount: 10_000, currency: 'EUR' }], usage_terms: TERMS }, 'PUT');
    assert(sell.status === 200, `sell: ${sell.status} ${short(sell.body)}`);
    pkgOfferingId = sell.body.data.listing.listed[0].offeringId;
    bobAgent = await makeAgent(BASE, bob, ['exchange:read', 'exchange:write']);
    aliceAgent = await makeAgent(BASE, alice, ['exchange:read', 'exchange:write', 'ext:invoke', 'wallet:read']);
    bobS = await openSession(BASE, bobAgent.token, 'twins-bob');
    aliceS = await openSession(BASE, aliceAgent.token, 'twins-alice');
});

await test('2. C1: aimeat_exchange_offerings with `ext` alone or `action` alone lists what the route lists', async () => {
    for (const q of [{ ext: STORED }, { action: 'summarize' }] as Array<Record<string, string>>) {
        const tool = await callTool(aliceS, 'aimeat_exchange_offerings', q);
        const rest = await get(`/v1/exchange/offerings?${new URLSearchParams(q)}`, aliceAgent.token);
        assert(!tool.isError && rest.status === 200, `${short(q)}: ${tool.text.slice(0, 200)} / ${rest.status}`);
        const ids = (list: Body[]) => list.map(o => o.offeringId).sort().join(',');
        assert(ids(tool.data.offerings) === ids(rest.body.data.offerings), `${short(q)}: the tool listed ${tool.data.count}, the route ${rest.body.data.count}`);
        const key = 'ext' in q ? 'ext' : 'action';
        assert(tool.data.count === 1 && tool.data.offerings[0][key] === (q as Body)[key], `${short(q)} narrows to one: ${tool.data.count}`);
    }
    // Kept: no filter lists the market, ext with action the one offering, on both.
    const all = await callTool(aliceS, 'aimeat_exchange_offerings', {});
    assert(!all.isError && all.data.count >= 4, `no filter: ${all.text.slice(0, 200)}`);
    const both = await callTool(aliceS, 'aimeat_exchange_offerings', { ext: STORED, action: 'echo' });
    assert(both.data.count === 1 && both.data.offerings[0].offeringId === extOfferingId, `ext and action: ${both.text.slice(0, 200)}`);
});

await test('3. C2: aimeat_exchange_offering_get answers the recipe of every kind and money_mode, as the detail route does', async () => {
    const expected: Record<string, RegExp> = {
        [workOfferingId]: /^\/v1\/exchange\/work$/,
        [pkgOfferingId]: new RegExp(`^/v1/odata/${bob.name}/${PKG}$`),
        [extOfferingId]: /^\/v1\/ext\//,
    };
    for (const [id, url] of Object.entries(expected)) {
        const tool = await callTool(aliceS, 'aimeat_exchange_offering_get', { offering_id: id });
        const rest = await get(`/v1/exchange/offerings/${id}`);
        assert(!tool.isError && rest.status === 200, `${id}: ${tool.text.slice(0, 200)} / ${rest.status}`);
        assert(url.test(tool.data.call_recipe?.url ?? ''), `${id}: the tool's recipe ${tool.data.call_recipe?.url}`);
        assert(tool.data.call_recipe.url === rest.body.data.call_recipe.url, `${id}: tool ${tool.data.call_recipe.url}, route ${rest.body.data.call_recipe.url}`);
        assert(typeof tool.data.money_mode === 'string' && tool.data.money_mode === rest.body.data.money_mode,
            `${id}: money_mode tool ${tool.data.money_mode}, route ${rest.body.data.money_mode}`);
        assert(tool.data.pacing?.toll_morsels === rest.body.data.pacing?.toll_morsels, `${id}: pacing ${short(tool.data.pacing)}`);
    }
});

await test('4. C3: agent work delivered over REST books carol\'s split and dave\'s named share, and alice reads no `_revenue`', async () => {
    const split = await post('/v1/commerce/beneficiary-splits', bob.token, {
        ext: `agentwork:${bob.name}/worker`, action: 'summarize', pool_percent: 50, beneficiaries: [{ ghii: carol.ghii }], dynamic: true,
    });
    assert(split.status === 200, `split: ${split.status} ${short(split.body)}`);
    const acc = await post('/v1/exchange/entitlements', alice.token, { offering_id: workOfferingId, cap_units: 10 * PRICE });
    assert(acc.status === 201, `alice's contract: ${acc.status} ${short(acc.body)}`);
    const workId = await startWork();
    const [carol0, dave0] = [await accrued(carol), await accrued(dave)];
    const out = await post(`/v1/exchange/work/${workId}/deliver`, bob.token, {
        output: { summary: 'Short.', _revenue: { beneficiaries: [{ ghii: dave.ghii, weight: 1 }] } },
    });
    assert(out.status === 200 && out.body.data.work.state === 'delivered', `deliver: ${out.status} ${short(out.body)}`);
    const w = await aliceWork(workId);
    assert(w?.state === 'delivered' && w.output?.summary === 'Short.' && !('_revenue' in (w.output ?? {})), `alice reads: ${short(w?.output)}`);
    assert(await accrued(carol) > carol0, 'carol\'s declared share of the REST delivery is booked');
    assert(await accrued(dave) > dave0, 'dave, whom the delivery named, is booked');
});

await test('5. C3 kept: agent work delivered over MCP books both shares and strips the block, as before', async () => {
    const workId = await startWork();
    const [carol0, dave0] = [await accrued(carol), await accrued(dave)];
    const out = await callTool(bobS, 'aimeat_exchange_work_deliver', {
        work_id: workId, output: { summary: 'Over MCP.', _revenue: { beneficiaries: [{ ghii: dave.ghii, weight: 1 }] } },
    });
    assert(!out.isError && out.data.work?.state === 'delivered', `deliver: ${out.text.slice(0, 300)}`);
    const w = await aliceWork(workId);
    assert(w?.output?.summary === 'Over MCP.' && !('_revenue' in (w.output ?? {})), `alice reads: ${short(w?.output)}`);
    assert(await accrued(carol) > carol0 && await accrued(dave) > dave0, 'both shares of the MCP delivery are booked');
    // A delivery of delivered work is refused, and the work stays as delivered.
    const again = await callTool(bobS, 'aimeat_exchange_work_deliver', { work_id: workId, output: { summary: 'again' } });
    assert(again.isError && again.text.startsWith('WORK_NOT_OPEN'), `again: ${again.text.slice(0, 200)}`);
    assert((await aliceWork(workId))?.output?.summary === 'Over MCP.', 'the delivered output is unchanged');
});

await test('6. C4: POST /v1/exchange/entitlements contracts an extension action by its short name, keyed by the stored name', async () => {
    const r = await post('/v1/exchange/entitlements', alice.token, { ext: SHORT, action: 'echo', contract_ref: `c-${stamp}`, cap_units: 60 });
    assert(r.status === 201, `alice by the short name: ${r.status} ${short(r.body)}`);
    assert(r.body.data.entitlement.ext === STORED, `keyed by the stored name: ${r.body.data.entitlement.ext}`);
    // The owner's own use of the short name, on REST.
    const own = await post('/v1/exchange/entitlements', bob.token, { ext: SHORT, action: 'echo', contract_ref: `c-own-${stamp}` });
    assert(own.status === 201 && own.body.data.entitlement.ext === STORED, `bob by the short name: ${own.status} ${short(own.body)}`);
    const list = await get('/v1/exchange/entitlements', alice.token);
    assert((list.body.data.entitlements as Body[]).some(e => e.ext === STORED && e.action === 'echo' && e.contract_ref === `c-${stamp}`),
        `alice reads the contract back: ${short(list.body.data.entitlements)}`);
});

await test('7. C4 kept: the short name over MCP and the full name over REST contract the same coordinate; an unknown name is refused on both', async () => {
    const tool = await callTool(aliceS, 'aimeat_exchange_accept', { ext: SHORT, action: 'echo', cap_units: 60 });
    assert(!tool.isError && tool.data.entitlement.ext === STORED, `MCP short name: ${tool.text.slice(0, 300)}`);
    const full = await post('/v1/exchange/entitlements', alice.token, { ext: STORED, action: 'echo', contract_ref: `c-full-${stamp}`, cap_units: 60 });
    assert(full.status === 201 && full.body.data.entitlement.ext === STORED, `REST full name: ${full.status} ${short(full.body)}`);
    const nope = await post('/v1/exchange/entitlements', alice.token, { ext: `nosuch${stamp}`, action: 'echo', contract_ref: 'x' });
    assert(nope.status === 404 && nope.body.error.code === 'NOT_FOUND', `REST unknown: ${nope.status} ${short(nope.body)}`);
    const nopeTool = await callTool(aliceS, 'aimeat_exchange_accept', { ext: `nosuch${stamp}`, action: 'echo' });
    assert(nopeTool.isError && nopeTool.text.startsWith('NOT_FOUND'), `MCP unknown: ${nopeTool.text.slice(0, 200)}`);
    const list = await get('/v1/exchange/entitlements', alice.token);
    assert(!(list.body.data.entitlements as Body[]).some(e => String(e.ext).includes(`nosuch${stamp}`)), 'no contract for the unknown name');
});

await test('8. C5: an agent\'s metered aimeat_app_tool_invoke is recorded as the agent\'s and writes app_tool_paid', async () => {
    const acc = await callTool(aliceS, 'aimeat_exchange_accept', { offering_id: toolOfferingId, cap_units: 80 });
    assert(!acc.isError, `contract: ${acc.text.slice(0, 300)}`);
    const run = await callTool(aliceS, 'aimeat_app_tool_invoke', { owner: bob.name, app: APP_ID, tool: 'getbrief', input: { q: 'x' } });
    assert(!run.isError && run.data.metered === true && run.data.result?.echo?.q === 'x', `invoke: ${run.text.slice(0, 300)}`);
    const paid = (rows: Body[]) => rows.filter(e => e.kind === 'app_tool_paid' && e.actorGaii === aliceAgent.gaii);
    const events = await eventually(async () => (await get('/v1/account/events', alice.token)).body.data.events as Body[], rows => paid(rows).length > 0);
    assert(paid(events).length === 1, `alice's app_tool_paid events of her agent: ${short(events.map(e => e.kind))}`);
    const calls = await get(`/v1/admin/usage/calls?actor=${encodeURIComponent(aliceAgent.gaii)}&surface=apptool`, op.token);
    assert(calls.status === 200, `usage calls: ${calls.status} ${short(calls.body)}`);
    const rows = (calls.body.data.calls as Body[]).filter(c => c.coordinate === `apptool:${bob.name}/${APP_ID}/getbrief` || String(c.coordinate).endsWith('/getbrief'));
    assert(rows.length >= 1 && rows.every(c => c.actorKind === 'agent'), `the usage rows: ${short(rows.map(c => [c.actorKind, c.outcome]))}`);
    // Kept: the same call over REST writes its event too.
    const rest = await post(`/v1/apps/${bob.name}/${APP_ID}/webmcp/tools/getbrief`, aliceAgent.token, { input: { q: 'y' } });
    assert(rest.status === 200 && rest.body.data.metered === true, `REST invoke: ${rest.status} ${short(rest.body)}`);
    const after = await eventually(async () => (await get('/v1/account/events', alice.token)).body.data.events as Body[], r => paid(r).length > 1);
    assert(paid(after).length === 2, `two app_tool_paid events: ${paid(after).length}`);
});

await test('9. C6: aimeat_wallet_transactions names the agent that spent, aimeat_exchange_contracts its calls', async () => {
    const tx = await callTool(aliceS, 'aimeat_wallet_transactions', { limit: 50 });
    // The node MCP answers the rows; the CLI handler answers the route's data, `{ transactions }`.
    const txRows: Body[] = Array.isArray(tx.data) ? tx.data : tx.data?.transactions;
    assert(!tx.isError && Array.isArray(txRows), `transactions: ${tx.text.slice(0, 200)}`);
    assert(txRows.some(t => t.initiator_gaii === aliceAgent.gaii), `a row names the agent: ${short(txRows.slice(0, 4))}`);
    const rest = await get('/v1/wallet/transactions?limit=50', aliceAgent.token);
    assert((rest.body.data.transactions as Body[]).some(t => t.initiator_gaii === aliceAgent.gaii), 'and REST says the same');
    const contracts = await callTool(aliceS, 'aimeat_exchange_contracts', {});
    const tool = (contracts.data.entitlements as Body[]).find(e => e.ext === `apptool:${bob.name}/${APP_ID}` || String(e.ext).endsWith(`/${APP_ID}.html`) || String(e.ext).endsWith(`/${APP_ID}`));
    const caller = tool?.callers?.find((c: Body) => c.gaii === aliceAgent.gaii);
    assert(caller && caller.calls >= 2, `the contract's callers: ${short(tool?.callers)}`);
    const restList = await get('/v1/exchange/entitlements', aliceAgent.token);
    const restTool = (restList.body.data.entitlements as Body[]).find(e => e.ext === tool!.ext);
    assert(short(restTool?.callers) === short(tool!.callers), `REST and MCP name the same callers: ${short(restTool?.callers)}`);
});

finish();
