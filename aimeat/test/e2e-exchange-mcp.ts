/**
 * @file test/e2e-exchange-mcp.ts
 * @description E2E for the GENERIC "act on EXCHANGE" MCP tools (src/mcp/exchange-run.ts) — the surface that
 *   lets ANY MCP client (Claude chat, an agent), not just a bespoke runtime, run agent-work + renegotiate +
 *   call an app-tool through a contract. Boots an in-process node (for storage access), seeds a provider
 *   agent-work offering + a consumer contract over REST (the same tested routes), then drives the new MCP
 *   tool HANDLERS directly against the server's storage:
 *     - aimeat_exchange_work           start a task (happy) + unknown offering (NOT_FOUND)
 *     - aimeat_exchange_work_deliver   provider delivers → SETTLE ON DELIVERY via the capture-mock Response
 *                                      (consumer debited, charged == price) + not-your-work (NOT_FOUND)
 *     - aimeat_exchange_work_list      consumer + provider views
 *     - aimeat_exchange_proposals      list a renegotiation proposal (seeded over REST)
 *     - aimeat_exchange_proposal_decide accept → supersede (price changes on the live contract)
 *     - aimeat_app_tool_invoke         NO_CONTRACT failure · the metered HAPPY path (result rides back,
 *                                      consumer debited) · and a STALE session token (named error, no charge)
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/e2e-exchange-mcp.ts
 * @version-history
 *   2026-12-15 — Rule 2b: the consumer's work list is counted before and after a start refused for no contract and
 *     a queue refused to a narrow agent.
 *   2026-12-14 — aimeat_exchange_proposal_decide read back: both parties read the proposal accepted and the
 *     consumer's live contract carries the new price.
 *   2026-11-15 — Audit M066: aimeat_exchange_work, aimeat_exchange_proposals and aimeat_app_tool_invoke
 *     run over a real /v1/mcp session for the consumer's agent, and an agent without the exchange
 *     words is refused aimeat_exchange_work there.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   v1.4.2 — 2026-10-12 — Node 4.0.0 refuses the 3.x morsel price fields (MORSEL_PRICE_REMOVED): the
 *     agent-work listing states `toll_morsels: 5` and the app tool `tollMorsels: 3`, which 3.x accepts too.
 *   v1.4.1 — 2026-10-11 — The no-contract case prices its tool in money: a morsel figure is pacing
 *     (decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa), and a tool with only that is free.
 *   v1.4.0 — 2026-10-08 — aiprov D1: a delivery whose declaration the provider's agent may not make
 *     is refused before the buyer is charged, the work stays open, and the same agent then delivers
 *     once without a declaration. captureTools takes the session's scopes.
 *   v1.0.0 — 2026-07-21 — Initial: MCP parity for the act-on-exchange tools (work / proposals / app-tool invoke).
 *   v1.1.1 — 2026-10-08 — The no-contract case prices its tool: an unpriced tool is free to anyone
 *     since 2026-10-06, so it reached the missing capability instead of NO_CONTRACT.
 *   v1.1.0 — 2026-07-25 — Cover aimeat_app_tool_invoke's happy path and its stale-token failure. The suite
 *     previously treated the happy path as "identical to the WebMCP invoke" and skipped it — but WebMCP reads
 *     the token off the live request while the MCP tool replays its session's token, and that one difference
 *     is what broke every metered app-tool call an hour into any MCP session.
 *   v1.2.0 — 2026-08-01 — TARGET-058 Phase 8b: a declared `ai_provenance` on a delivery reaches the
 *     work item and the CONSUMER's listing. The delivered output is the thing the buyer paid for.
 *   v1.3.0 — 2026-09-26 — aimeat_exchange_work obeys the work rule: the provider, holding a contract on
 *     their own agent-work offering, is refused SAME_OWNER_WORK and no work is stored.
 */
import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerExchangeRunTools } from '../src/mcp/exchange-run.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const PORT = parseInt(process.env.E2E_XMCP_PORT ?? '28408', 10);
const BASE = `http://127.0.0.1:${PORT}`;
process.env.AIMEAT_PORT = String(PORT);
process.env.AIMEAT_DEV_MODE = 'true';
process.env.AIMEAT_TEST_MODE = 'true';
if (!process.env.AIMEAT_ADMIN_PASSWORD) process.env.AIMEAT_ADMIN_PASSWORD = randomBytes(16).toString('base64url');
const { config } = loadConfig({});
config.port = PORT;
const NODE_ID = config.nodeId;
const { app, storage } = await createServer(config);
const server = await new Promise<Server>((resolve) => { const s = app.listen(PORT, '127.0.0.1', () => resolve(s)); });

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function sign(privB64: string, msg: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}
async function setupOwner(label: string) {
    const name = `xm${label}${Date.now()}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'XMcp', password: 'Exchange1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'XMcp', password: 'Exchange1234' }) }); }
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'Exchange1234');
    return { name, token: tok.body.data.token as string, gaii: `${name}@${NODE_ID}` };
}
async function balance(token: string): Promise<number> {
    const r = await json('/v1/wallet', { headers: auth(token) });
    return Number(r.body.data.balance ?? r.body.data.total ?? 0);
}

/** A capture-only mock McpServer: records each registered handler by tool name so the test can invoke it. */
function captureTools(gaii: string, token: string, scopes: string[] = []): Record<string, (a: any) => Promise<any>> {
    const handlers: Record<string, (a: any) => Promise<any>> = {};
    const mock = { registerTool: (name: string, _config: unknown, handler: (a: any) => Promise<any>) => { handlers[name] = handler; } } as unknown as McpServer;
    registerExchangeRunTools(mock, storage, config, () => gaii, () => token, scopes);
    return handlers;
}
/** Parse a tool result: { data } from a success text blob, or { error } from an isError blob. */
function parse(res: { content: { text: string }[]; isError?: boolean }) {
    const text = res.content[0].text;
    if (res.isError) return { error: text };
    try { return { data: JSON.parse(text) }; } catch { return { data: text }; }
}

console.log('\n=== AIMEAT EXCHANGE — act-on-exchange MCP tools E2E ===\n');

const provider = await setupOwner('prov');
const consumer = await setupOwner('cons');
const validTerms = { derivatives: true, resale: false, attribution: true };
let awOfferingId = '';
const P = () => captureTools(provider.gaii, provider.token);
const C = () => captureTools(consumer.gaii, consumer.token);

await test('Setup: provider registers an agent + lists an agent-work offering (5 morsels/task)', async () => {
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ name: 'worker', owner: provider.name, capabilities: ['actions'] }) });
    assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        kind: 'agent-work', agent_name: 'worker', task_type: 'summarize', title: 'Doc summarization', toll_morsels: 5, usage_terms: validTerms,
        input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
        output_schema: { type: 'object', properties: { summary: { type: 'string' } } },
    }) });
    assert(r.status === 201, `offering ${r.status}: ${JSON.stringify(r.body?.error)}`);
    awOfferingId = r.body.data.offering.offeringId;
});

await test('aimeat_exchange_work — start without a contract → NO_CONTRACT (failure mode)', async () => {
    const count = async () => (parse(await C()['aimeat_exchange_work_list']({})).data?.work ?? []).length as number;
    const before = await count();
    const res = parse(await C()['aimeat_exchange_work']({ offering_id: awOfferingId, input: { text: 'hi' } }));
    assert(!!res.error && res.error.includes('NO_CONTRACT'), `expected NO_CONTRACT, got ${JSON.stringify(res)}`);
    assert(await count() === before, 'the refused start queued work');
});

let workId = '';
await test('aimeat_exchange_work — consumer contracts (REST) then starts a task via MCP (happy)', async () => {
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ offering_id: awOfferingId, cap_units: 50 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    const res = parse(await C()['aimeat_exchange_work']({ offering_id: awOfferingId, input: { text: 'a long document' }, note: 'via mcp' }));
    assert(!!res.data?.work?.work_id && res.data.work.state === 'open', `work started: ${JSON.stringify(res)}`);
    workId = res.data.work.work_id;
});

await test('aimeat_exchange_work — unknown offering → NOT_FOUND (failure mode)', async () => {
    const res = parse(await C()['aimeat_exchange_work']({ offering_id: 'off-nope', input: {} }));
    assert(!!res.error && res.error.includes('NOT_FOUND'), `expected NOT_FOUND, got ${JSON.stringify(res)}`);
});

await test('aimeat_exchange_work — the provider cannot start work for their own agent, even holding a contract → SAME_OWNER_WORK', async () => {
    // The same rule as the REST endpoint and the work queue. The contract is there first, so what
    // refuses is the work rule and not a missing contract.
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ offering_id: awOfferingId, cap_units: 50 }) });
    assert(acc.status === 201, `the provider's contract on their own offering: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    const res = parse(await P()['aimeat_exchange_work']({ offering_id: awOfferingId, input: { text: 'a task for my own agent' } }));
    assert(!!res.error && res.error.startsWith('SAME_OWNER_WORK'), `expected SAME_OWNER_WORK, got ${JSON.stringify(res)}`);
    const mine = parse(await P()['aimeat_exchange_work_list']({}));
    assert(Array.isArray(mine.data?.work) && mine.data.work.length === 0, `no work was stored for the provider as its consumer: ${JSON.stringify(mine.data?.work)}`);
});

await test('aimeat_exchange_work_deliver — a non-provider cannot deliver → NOT_FOUND', async () => {
    const res = parse(await C()['aimeat_exchange_work_deliver']({ work_id: workId, output: { summary: 'x' } }));
    assert(!!res.error && res.error.includes('NOT_FOUND'), `expected NOT_FOUND, got ${JSON.stringify(res)}`);
});

await test('aimeat_exchange_work_deliver — provider delivers → settle on delivery (consumer −5, charged 5)', async () => {
    const before = await balance(consumer.token);
    const res = parse(await P()['aimeat_exchange_work_deliver']({ work_id: workId, output: { summary: 'A short summary.' } }));
    assert(res.data?.work?.state === 'delivered', `delivered: ${JSON.stringify(res)}`);
    assert(res.data.work.charged_units === 5, `charged 5, got ${res.data?.work?.charged_units}`);
    const after = await balance(consumer.token);
    assert(after === before - 5, `consumer debited 5 (before ${before}, after ${after})`);
});

await test('aimeat_exchange_work_deliver — a DECLARED provenance rides with the delivered answer (TARGET-058)', async () => {
    // The buyer paid for this output, so how it was made is part of what they bought. The provider
    // here is an OWNER principal, which Mint-3 leaves alone (a person is presumed human) — so this
    // asserts the DECLARATION path: the provider says a model wrote it, and the record must reach the
    // work item, not just the tool result.
    const res = parse(await C()['aimeat_exchange_work']({ offering_id: awOfferingId, input: { text: 'another document' } }));
    const id = res.data?.work?.work_id;
    assert(!!id, `start ${JSON.stringify(res)}`);
    const del = parse(await P()['aimeat_exchange_work_deliver']({
        work_id: id, output: { summary: 'A model wrote this summary.' },
        ai_provenance: { level: 'ai-generated', human_involvement: 'none', model: 'stub/test-model' },
    }));
    assert(del.data?.work?.state === 'delivered', `deliver: ${JSON.stringify(del)}`);
    const echoed = del.data.ai_provenance;
    assert(!!echoed?.id, `no record echoed on the delivery: ${JSON.stringify(del.data)}`);
    assert(echoed.record.level === 'ai-generated', `level ${echoed.record.level}`);
    assert(echoed.record.generator?.model === 'stub/test-model', `model ${echoed.record.generator?.model}`);
    assert(del.data.work.ai_provenance_id === echoed.id,
        `the work item lost the record: ${JSON.stringify(del.data.work.ai_provenance_id)}`);

    // ...and the CONSUMER — the party who paid — sees it on their own listing.
    const list = parse(await C()['aimeat_exchange_work_list']({}));
    const mine = list.data?.work?.find((x: any) => x.work_id === id);
    assert(mine?.ai_provenance_id === echoed.id,
        `the buyer cannot see how the answer was made: ${JSON.stringify(mine)}`);
    // The record is private (the delivery is), so a bare id gave the buyer nothing to read: the
    // listing embeds the record itself (aiprov D6).
    assert(mine?.ai_provenance?.id === echoed.id && mine.ai_provenance.record?.generator?.model === 'stub/test-model',
        `the buyer's listing must embed the record: ${JSON.stringify(mine?.ai_provenance)}`);
});

// ── A refused declaration charges nobody (aiprov D1) ──
// provenanceForWrite threw its scope refusal AFTER authoriseMeteredCall had settled and accrued, so
// the buyer was debited, the work stayed open, and each retry charged again. The provider's agent
// below holds the exchange words and not provenance:write, so its declaration is refused; the
// assertion is on the money and on the work state, not on the refusal text alone.
await test('aimeat_exchange_work_deliver — a declaration the session may not make is refused BEFORE the buyer is charged', async () => {
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        name: `deliverer${Date.now() % 100000}`, owner: provider.name, capabilities: ['actions'], scopes: ['exchange:read', 'exchange:write'],
    }) });
    assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const agentGaii = reg.body.data.agent.gaii as string;
    const A = captureTools(agentGaii, '', ['exchange:read', 'exchange:write']);

    const started = parse(await C()['aimeat_exchange_work']({ offering_id: awOfferingId, input: { text: 'a third document' } }));
    const id = started.data?.work?.work_id;
    assert(!!id, `start ${JSON.stringify(started)}`);
    const before = await balance(consumer.token);
    // A throw is a refusal too (the MCP server turns it into an error result), so the money is
    // asserted whichever way the handler refuses.
    let refused: { error?: string; data?: any };
    try {
        refused = parse(await A['aimeat_exchange_work_deliver']({
            work_id: id, output: { summary: 'A model wrote this.' },
            ai_provenance: { level: 'original', human_involvement: 'full-human' },
        }));
    } catch (err) { refused = { error: `THROWN: ${(err as Error).message}` }; }
    const spent = before - await balance(consumer.token);
    assert(spent === 0, `the buyer was charged ${spent} for a delivery that was refused (${refused.error})`);
    assert(!!refused.error && refused.error.startsWith('SCOPE_DENIED') && refused.error.includes('provenance:write'),
        `expected SCOPE_DENIED naming provenance:write, got ${JSON.stringify(refused)}`);
    const list = parse(await C()['aimeat_exchange_work_list']({}));
    const item = list.data?.work?.find((x: any) => x.work_id === id);
    assert(item?.state === 'open' && item.charged_units === 0, `the refused work must stay open and uncharged: ${JSON.stringify(item)}`);

    // POSITIVE CONTROL: the same agent, saying nothing, delivers and settles once. A refusal that also
    // refused this would pass the assertions above against a door that refuses everything.
    const delivered = parse(await A['aimeat_exchange_work_deliver']({ work_id: id, output: { summary: 'Delivered.' } }));
    assert(delivered.data?.work?.state === 'delivered' && delivered.data.work.charged_units === 5, `deliver: ${JSON.stringify(delivered)}`);
    assert(await balance(consumer.token) === before - 5, 'one delivery, one charge of 5');
});

await test('aimeat_exchange_work_list — consumer sees the delivered task with its output', async () => {
    const res = parse(await C()['aimeat_exchange_work_list']({}));
    const w = res.data?.work?.find((x: any) => x.work_id === workId);
    assert(w && w.state === 'delivered' && (w.output?.summary === 'A short summary.'), `consumer list: ${JSON.stringify(res.data?.work)}`);
});

await test('aimeat_exchange_work_list — provider role lists work to/that they delivered', async () => {
    const res = parse(await P()['aimeat_exchange_work_list']({ role: 'provider' }));
    assert(res.data?.role === 'provider' && res.data.work.some((x: any) => x.work_id === workId), `provider list: ${JSON.stringify(res.data)}`);
});

await test('aimeat_exchange_proposals + _proposal_decide — accept a renegotiation → supersede (price → 7)', async () => {
    // Seed a provider→consumer proposal over the tested REST route, then decide it via MCP.
    const prop = await json('/v1/exchange/proposals', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        ext: `agentwork:${provider.name}/worker`, action: 'summarize', consumer_gaii: consumer.gaii, new_price_per_call: 7, note: 'volume up',
    }) });
    assert(prop.status === 201, `propose ${prop.status}: ${JSON.stringify(prop.body?.error)}`);
    const pid = prop.body.data.proposal.proposal_id;
    // Consumer is the counterparty — sees it in their proposals list.
    const list = parse(await C()['aimeat_exchange_proposals']({}));
    assert(list.data?.proposals?.some((p: any) => p.proposal_id === pid && p.status === 'pending'), `consumer sees pending proposal: ${JSON.stringify(list.data?.proposals)}`);
    // A non-counterparty decision is refused (provider cannot accept their own proposal).
    const bad = parse(await P()['aimeat_exchange_proposal_decide']({ proposal_id: pid, decision: 'accept' }));
    assert(!!bad.error && bad.error.includes('FORBIDDEN'), `provider accept refused: ${JSON.stringify(bad)}`);
    // Counterparty accepts → supersede at the new price.
    const dec = parse(await C()['aimeat_exchange_proposal_decide']({ proposal_id: pid, decision: 'accept' }));
    assert(dec.data?.status === 'accepted' && dec.data.entitlement?.price_per_call === 7, `superseded to 7: ${JSON.stringify(dec)}`);
    // Read-back (Rule 2b, 2026-12-14): both parties read the proposal accepted, and the consumer's live contract carries 7.
    const after = parse(await C()['aimeat_exchange_proposals']({}));
    assert(after.data?.proposals?.some((p: any) => p.proposal_id === pid && p.status === 'accepted'), `consumer reads it accepted: ${JSON.stringify(after.data?.proposals)}`);
    const prov = await json('/v1/exchange/proposals', { headers: auth(provider.token) });
    const theirs = (prov.body.data?.proposals ?? []).find((p: any) => p.proposal_id === pid);
    assert(prov.status === 200 && theirs?.status === 'accepted', `the provider reads it: ${JSON.stringify(theirs ?? prov.body.error)}`);
    const ent = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
    const live = (ent.body.data?.entitlements ?? []).filter((x: any) => x.action === 'summarize' && x.state === 'active');
    assert(live.length === 1 && live[0].toll_morsels === 7,`the consumer's live contract: ${JSON.stringify(live)}`);
});

await test('aimeat_app_tool_invoke — no contract for the app-tool → NO_CONTRACT (failure mode)', async () => {
    // Publish a minimal app-tool manifest so the tool resolves, but hold no contract → must refuse before any charge.
    // The tool carries a price: since 2026-10-06 an UNPRICED tool is free to anyone (mcp-free-app-tools),
    // so only a priced one needs a contract, and without a price this reached the missing capability.
    const put = await json('/v1/memory', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        key: 'apps.brief.tools', visibility: 'public',
        // A MONEY price: a morsel figure is pacing since 2026-10-11 (decision-morseli-on-tahdistus-ei-
        // hinta-tarjouksen-kaksi-arvoa), and a tool with only that is free and needs no contract.
        value: { tools: [{ name: 'getBrief', action_id: 'cap-x', description: 'brief', priceMoney: { amount: 5000, currency: 'EUR' }, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } }] },
    }) });
    assert(put.status === 200 || put.status === 201, `manifest put ${put.status}`);
    const res = parse(await C()['aimeat_app_tool_invoke']({ owner: provider.name, app: 'brief', tool: 'getBrief', input: {} }));
    assert(!!res.error && res.error.includes('NO_CONTRACT'), `expected NO_CONTRACT, got ${JSON.stringify(res)}`);
});

// ── The happy path, and the token that goes stale under it ────────────────────────────────────────
// This was the coverage hole: the MCP happy path was assumed identical to the WebMCP route, but the
// two differ in exactly one respect — WebMCP reads the bearer token off the LIVE request, while the
// MCP tool replays whatever token its session was handed. An MCP session outlives its access token
// (jwtTtlSeconds, rotated by the client), so a replayed-stale token made every metered app-tool call
// fail with the route's AUTH_REQUIRED for the rest of the session. Both cases are pinned here.
const EXT = `xmcpext${Date.now()}`;
await test('Setup: provider installs a priced extension and sells it as an app-tool', async () => {
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        manifest: JSON.stringify({
            metadata: { name: EXT, version: '1.0.0', description: 'app-tool invoke e2e provider', author: 'e2e' },
            // No `commercial` block on the action ON PURPOSE: the price lives on the app-tool
            // manifest. Pricing the raw action too would meter the SAME call twice — once by the
            // app-tool contract, once by the extension route's own paywall underneath it.
            actions: [{
                id: 'echo', method: 'POST', path: '/echo', script: 'echo',
                input: { type: 'object', properties: { q: { type: 'string' } } },
                output: { type: 'object', properties: { echo: {} } },
            }],
            config: { public_access: { default: true } },
            limits: { timeout_ms: 5000, max_api_calls: 1 },
        }),
        scripts: { echo: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }' },
    }) });
    assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(provider.token) });
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
    // The aggregator that mints `ext:{name}:{action}` capability records runs on a schedule; drive it
    // now so the app-tool has something to bind to.
    const { runCapabilityAggregation } = await import('../src/services/capabilities/aggregator.js');
    await runCapabilityAggregation(config, storage);
    assert(!!(await storage.getCapability(`ext:${EXT}:echo`)), 'capability must be registered for the action');

    const put = await json('/v1/memory', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        key: 'apps.plotter.tools', visibility: 'public',
        value: { tools: [{
            name: 'run', action_id: `ext:${EXT}:echo`, description: 'echo the input',
            tollMorsels: 3,
            inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
        }] },
    }) });
    assert(put.status === 200 || put.status === 201, `manifest put ${put.status}`);

    // List it on EXCHANGE, then contract against the offering (an app-tool coordinate is only
    // contractable through its listing — the offering carries the authoritative price).
    const off = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        kind: 'app-tool', app_id: 'plotter', tool: 'run', usage_terms: validTerms,
    }) });
    assert(off.status === 201, `offering ${off.status}: ${JSON.stringify(off.body?.error)}`);
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({
        offering_id: off.body.data.offering.offeringId, cap_units: 30, contract_ref: 'c-apptool',
    }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
});

await test('aimeat_app_tool_invoke — with a live token the metered call returns the capability result', async () => {
    const before = await balance(consumer.token);
    const res = parse(await C()['aimeat_app_tool_invoke']({ owner: provider.name, app: 'plotter', tool: 'run', input: { q: 'hello' } }));
    assert(!res.error, `expected a result, got ${JSON.stringify(res)}`);
    assert(res.data?.metered === true, `call must be metered: ${JSON.stringify(res.data)}`);
    assert(res.data?.result?.echo?.q === 'hello', `capability output must ride back: ${JSON.stringify(res.data?.result)}`);
    const after = await balance(consumer.token);
    assert(after === before - 3, `consumer debited the 3-morsel price (before ${before}, after ${after})`);
});

await test('aimeat_app_tool_invoke — a session token that went stale fails by NAME, and refunds', async () => {
    // Drive the same handler with an empty token, which is what a session captured at initialize
    // degrades to once its access token has rotated. The caller must learn it is a TOKEN problem.
    const staleHandlers = captureTools(consumer.gaii, '');
    const before = await balance(consumer.token);
    const res = parse(await staleHandlers['aimeat_app_tool_invoke']({ owner: provider.name, app: 'plotter', tool: 'run', input: { q: 'hello' } }));
    assert(!!res.error, `expected a failure, got ${JSON.stringify(res)}`);
    assert(res.error!.includes('CALLER_TOKEN'), `the error must name the token, got: ${res.error}`);
    const after = await balance(consumer.token);
    assert(after === before, `a failed invoke must leave no charge (before ${before}, after ${after})`);
});

// ── The same tools over a real /v1/mcp session ──
// Everything above calls handlers captured from a mock McpServer, with the identity and token handed
// in as test closures, so the registration in src/mcp/register-all.ts, the session → caller
// resolution and the tool scope table are never on the path. These two cases drive them for real.
await test('Over /v1/mcp, the consumer\'s agent starts work, lists proposals and invokes the app tool for its owner', async () => {
    const agent = await makeAgent(BASE, consumer, ['exchange:read', 'exchange:write', 'ext:invoke']);
    const s = await openSession(BASE, agent.token, 'e2e-exchange-mcp-real');
    const w = await callTool(s, 'aimeat_exchange_work', { offering_id: awOfferingId, input: { text: 'over a real session' } });
    assert(!w.isError && w.data?.work?.state === 'open', `aimeat_exchange_work over /v1/mcp: ${w.text.slice(0, 200)}`);
    // Read back through the owner's REST list: the work runs on the consumer's contract.
    const list = await json('/v1/exchange/work', { headers: auth(consumer.token) });
    assert((list.body.data?.work ?? []).some((x: any) => x.work_id === w.data.work.work_id), `consumer's work list: ${JSON.stringify(list.body.data).slice(0, 200)}`);
    const p = await callTool(s, 'aimeat_exchange_proposals', {});
    assert(!p.isError && Array.isArray(p.data?.proposals), `aimeat_exchange_proposals over /v1/mcp: ${p.text.slice(0, 200)}`);
    const before = await balance(consumer.token);
    const inv = await callTool(s, 'aimeat_app_tool_invoke', { owner: provider.name, app: 'plotter', tool: 'run', input: { q: 'real' } });
    assert(!inv.isError && inv.data?.result?.echo?.q === 'real', `aimeat_app_tool_invoke over /v1/mcp: ${inv.text.slice(0, 200)}`);
    assert(await balance(consumer.token) === before - 3, 'the consumer is charged the 3-morsel pacing for the call');
});

await test('Over /v1/mcp, an agent without the exchange words is refused aimeat_exchange_work and nothing is stored', async () => {
    const agent = await makeAgent(BASE, consumer, ['memory:read']);
    const s = await openSession(BASE, agent.token, 'e2e-exchange-mcp-narrow');
    const count = async () => ((await json('/v1/exchange/work', { headers: auth(consumer.token) })).body.data?.work ?? []).length;
    const before = await count();
    const r = await callTool(s, 'aimeat_exchange_work', { offering_id: awOfferingId, input: { text: 'not mine to spend' } });
    assert(r.isError && /SCOPE_DENIED/.test(r.text), `a memory:read agent ran aimeat_exchange_work: ${r.text.slice(0, 200)}`);
    assert(await count() === before, 'a refused call stored work');
});

// ── The HTTP twin asks for the same word the tool does ──
//
// Every case above drives an OWNER token, and an owner session bypasses requireScope by design, so
// none of them can see a scope gate at all. The gate matters for the principal that has to be GIVEN
// permission, and until 2026-09-04 the REST routes under /v1/exchange asked for nothing while their
// MCP twins asked for exchange:read or exchange:write. An agent scoped to one unrelated word could
// therefore skip the tool, call the route, and — per the route-scope triage of 2026-08-16 — mark
// work delivered and charge a THIRD PARTY. These are the assertions that prove the gate bites, and
// they are here rather than in a new file because this suite already owns this surface.

/** An agent of the consumer that holds ONE unrelated word: the principal the gate is for. */
async function narrowAgent(owner: { name: string; token: string }) {
    const r = await json('/v1/agents', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ name: `narrow${Date.now() % 100000}`, owner: owner.name, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(r.status === 201, `create narrow agent: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const ts = new Date().toISOString();
    const gaii = r.body.data.agent.gaii as string;
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(r.body.data.private_key, gaii + ts) }) });
    assert(tok.body.ok === true, `narrow agent token: ${JSON.stringify(tok.body?.error)}`);
    return { gaii, token: tok.body.data.token as string };
}

let narrow: { gaii: string; token: string };

await test('an agent holding only memory:read exists', async () => {
    narrow = await narrowAgent(consumer);
    assert(narrow.token.length > 0, 'narrow agent token');
});

await test('CROSS-SCOPE → refused: it cannot queue work that would charge its owner', async () => {
    const count = async () => (await json('/v1/exchange/work', { headers: auth(consumer.token) })).body.data?.count as number;
    const before = await count();
    const r = await json('/v1/exchange/work', {
        method: 'POST', headers: auth(narrow.token),
        body: JSON.stringify({ offering_id: awOfferingId, input: { note: 'not mine to spend' } }),
    });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(await count() === before, 'the refused agent queued work on its owner');
});

await test('CROSS-SCOPE → refused: it cannot declare work delivered', async () => {
    const r = await json('/v1/exchange/work/whatever/deliver', {
        method: 'POST', headers: auth(narrow.token), body: JSON.stringify({ output: { forged: true } }),
    });
    // 403 before the 404: the scope gate is middleware and runs before the handler looks the work
    // up, so a caller without the word never learns whether that id exists. Pinned, because a drift
    // to 404 would mean the gate moved into the handler and now leaks existence.
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('CROSS-SCOPE → refused: it cannot read the work list either', async () => {
    const r = await json('/v1/exchange/work', { headers: auth(narrow.token) });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('POSITIVE CONTROL: the same doors still answer the owner', async () => {
    // Four refusals in a row pass just as happily against routes that now refuse everybody, which
    // would be a worse outcome than the hole they were added to close.
    const r = await json('/v1/exchange/work', { headers: auth(consumer.token) });
    assert(r.status === 200, `owner work list ${r.status}: ${JSON.stringify(r.body?.error)}`);
});

console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
await new Promise<void>((resolve) => server.close(() => resolve()));
process.exit(failed === 0 ? 0 : 1);
