/**
 * @file test/e2e-money-audit.ts
 * @description The money-correctness grid for everything priced on the node: can an unpaying principal
 *   reach a priced capability, and when it IS paid for does the charge match what the source declares —
 *   exactly, once, in the right unit, to the right party?
 *
 *   The subject is the SHAPE that every priced app on this node is built in: an app-tool manifest puts a
 *   price on a tool whose `action_id` binds an extension action, and that action declares no `commercial`
 *   block of its own. Every door onto that capability is walked here by every principal that can reach it —
 *   the raw extension route, the WebMCP app-tool route, the MCP twin of that route, the commerce checkout,
 *   the capability-invoke route, and the scheduler — because a price that holds on one door and not the next
 *   is not a price.
 * @structure setup (provider ext + priced manifest + consumer contract) · one test per (surface × principal)
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=money-audit
 * @version-history
 *   2026-12-16 — LOCKED INPUT: a contract on one money product of an action runs the raw route with
 *     that product's fixed input; a holder of two gets the one their input asks for, at its price.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-11-15 — Audit M085: an anonymous POST /v1/capabilities/:id/invoke is 401 and moves no balance.
 *   2026-10-31 — BROKEN BINDING: a contracted call to a tool bound to a missing capability, or to another
 *     owner's, costs nothing on the REST door and its MCP twin (secaudit 2026-10-31 inv-05).
 *   2026-10-24 — CHAIN: the supplier's action reports the reseller as its caller, not the end user
 *     (secaudit2026oct22, ext-purchase:buy-forwards-outer-caller-bearer).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   v1.4.0 — 2026-10-17 — A tool with only pacing (solo, brief, cheap) is a free product on the raw and
 *     capability routes too, as the app-tool route already served it: an uncontracted caller is served
 *     and pays the pacing, a grant carries it, a revoked grant stops carrying it. Only a money price
 *     (usdonly) answers 402. The five tests asserted the raw route's old 402 for a pacing-only tool.
 *   v1.3.2 — 2026-10-13 — "on a GRANT the burn comes out of the PROVIDER": the provider burns the paced
 *     tool's whole pacing amount, 6. With the 4.0.0 form the amount is one number, and the node had
 *     burned only a separate toll, which that form does not have, so a granted call was not paced
 *     (services/metered-access.ts v1.2.1). "the member is billed NOTHING": the member still pays
 *     nothing and the provider is credited nothing; the provider burns the solo tool's pacing, 8.
 *   v1.3.1 — 2026-10-12 — The tool manifests carry their morsel amounts as tollMorsels instead of
 *     price.morsels, which node 4.0.0 refuses with MORSEL_PRICE_REMOVED on POST /v1/memory; 57 tests
 *     had failed in a cascade from that one setup. The `paced` tool's 3.x `price.morsels: 4` plus
 *     `tollMorsels: 2` is written as the sum, tollMorsels: 6, which is what 3.x stored. The app grants
 *     that call POST /v1/ext/:name/:action also hold ext:invoke, the word that route asks from 4.0.0,
 *     so each APP GRANT and APP CAP test is refused or served for the reason its name gives.
 *   v1.3.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). The economics cases read the pacing ledger (pacing_charge, pacing_burn,
 *     pacing_earn), the paced contract states 6 morsels, and an uncontracted call of a tool with only
 *     `price.morsels` runs at its own pacing rather than answering 402. Every refusal stays.
 *   v1.2.0 — 2026-08-30 — The owner-free rule on BOTH app-tool doors, side by side. RAW had it and
 *     the two app-tool doors did not, so the MCP twin refused a provider their own tool with
 *     NO_CONTRACT while the REST twin served it — the same defect the REST door had already been
 *     fixed for. Walked together so neither can be corrected alone again.
 *   v1.1.0 — 2026-07-27 — GRANTS: the third class of principal in the product rule — a member the provider
 *     approved, carried rather than billed. Proved on every door, plus the ceiling, the revocation, the
 *     "a gift never overwrites a purchase" case, and which wallet the pacing toll comes out of.
 *   v1.0.0 — 2026-07-27 — Initial: the surface × principal grid behind one declared price.
 */
import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import type { McpServer } from '@modelcontextprotocol/server';
import { registerExchangeRunTools } from '../src/mcp/exchange-run.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../src/config/pacing.js';
import { sameJson } from './helpers/same-json.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

const PORT = parseInt(process.env.E2E_MONEY_PORT ?? '28411', 10);
const BASE = `http://127.0.0.1:${PORT}`;
process.env.AIMEAT_PORT = String(PORT);
process.env.AIMEAT_DEV_MODE = 'true';
process.env.AIMEAT_TEST_MODE = 'true';
process.env.AIMEAT_EXTENSIONS_ENABLED = 'true';
// The grid needs a principal per cell (provider, consumer, their agents, a stranger per hole). The
// registration limiter would otherwise refuse the later owners and report a node defect as a test one.
process.env.AIMEAT_REGISTRATION_RATE_LIMIT_MAX = '200';
// A fake EUR/USD handler, so the money RAIL is exercised rather than skipped. Half the questions in
// this file ("right unit?", "does a ceiling hold?") are only answerable if money can actually settle.
process.env.AIMEAT_TEST_MONEY_HANDLER = 'true';
if (!process.env.AIMEAT_ADMIN_PASSWORD) process.env.AIMEAT_ADMIN_PASSWORD = randomBytes(16).toString('base64url');
// THIS SUITE BRINGS ITS OWN NODE, SO IT HAS TO SAY WHERE THAT NODE'S DATA GOES.
//
// It did not, and the default in config.ts is `./data/aimeat.db` — the DEVELOPER'S OWN local node.
// So on the sqlite backend this suite never touched the test database at all: it registered its
// accounts, installed its extensions and moved its morsels inside the working node, and left them
// there. Measured 2026-08-15 on this machine: 242 owners in data/aimeat.db, 241 of them `ma*`
// accounts from past runs of this file.
//
// That is also the whole of the "flakiness". `setupOwner('seed')` is promoted to operator only while
// NO operator exists yet (routes/ghii/register-login.ts), so the first run against that file made its
// seed the operator permanently — maseed1786820376379, still there — and every run afterwards found
// an operator already present, was not promoted, and failed the same 18 of 60 assertions. First run
// green, everything after red, which reads as a flake and is not one.
//
// The runner now pins AIMEAT_SQLITE_PATH for every suite (test/run-e2e-server.ts), so no
// self-spawning node can reach the developer's database by default. This suite goes one further and
// takes a file of its own, because it runs a SECOND node beside the runner's and two nodes must not
// share one SQLite file. On postgres-kysely it still shares the runner's database — that one cannot
// be fixed here (the role deliberately may not create a database) and has been stable, because
// TRUNCATE between suites does not disturb an idle pool.
//
// Deleted on the way IN rather than on the way out, which is the runner's own pattern: on Windows the
// node still holds the handle for a moment after close(), so a delete at exit fails, is caught, and
// leaves a file behind that the next run would then inherit — the very thing this block exists to
// prevent. Nothing holds it before boot.
process.env.AIMEAT_SQLITE_PATH = 'test/.test-money-audit.db';
if ((process.env.AIMEAT_STORAGE ?? '') === 'sqlite') {
    const { rmSync } = await import('node:fs');
    for (const suffix of ['', '-shm', '-wal']) {
        rmSync(process.env.AIMEAT_SQLITE_PATH + suffix, { force: true });
    }
}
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
    const name = `ma${label}${Date.now()}`;
    let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'MoneyAudit', password: 'Exchange1234' }) });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'MoneyAudit', password: 'Exchange1234' }) }); }
    assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(BASE, name, 'Exchange1234');
    return { name, token: tok.body.data.token as string, gaii: `${name}@${NODE_ID}` };
}
/** Register an agent under an owner and return a signed agent session token (a GAII principal). */
async function setupAgent(owner: { name: string; token: string }, agentName: string) {
    const reg = await json('/v1/agents', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: agentName, owner: owner.name, capabilities: ['actions'] }) });
    assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = (reg.body.data.agent?.gaii ?? reg.body.data.gaii) as string;
    const priv = reg.body.data.private_key as string;
    const ts = new Date().toISOString();
    const t = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(priv, gaii + ts) }) });
    assert(t.body.ok === true, `agent token: ${JSON.stringify(t.body?.error)}`);
    return { gaii, token: t.body.data.token as string };
}
async function balance(token: string): Promise<number> {
    const r = await json('/v1/wallet', { headers: auth(token) });
    return Number(r.body.data.balance ?? r.body.data.total ?? 0);
}
/** The consumer's live contract for a coordinate — spend meter and call count, as the node sees them. */
async function contract(token: string, ext: string, action: string) {
    const r = await json('/v1/exchange/entitlements', { headers: auth(token) });
    return (r.body.data.entitlements as any[]).find(e => e.ext === ext && e.action === action) ?? null;
}
/** Wallet transactions of a principal, newest first — the only proof a burn or a credit actually happened. */
async function txns(token: string): Promise<any[]> {
    const r = await json('/v1/wallet/transactions?limit=50', { headers: auth(token) });
    return (r.body.data.transactions ?? r.body.data.items ?? []) as any[];
}
function captureTools(gaii: string, token: string): Record<string, (a: any) => Promise<any>> {
    const handlers: Record<string, (a: any) => Promise<any>> = {};
    const mock = { registerTool: (name: string, _config: unknown, h: (a: any) => Promise<any>) => { handlers[name] = h; } } as unknown as McpServer;
    registerExchangeRunTools(mock, storage, config, () => gaii, () => token);
    return handlers;
}
function parse(res: { content: { text: string }[]; isError?: boolean }) {
    const text = res.content[0].text;
    if (res.isError) return { error: text } as any;
    try { return { data: JSON.parse(text) } as any; } catch { return { data: text } as any; }
}

console.log('\n=== AIMEAT MONEY AUDIT — every door onto one declared price ===\n');

const EXT = `mext${Date.now()}`;
const APP = `moneyaudit-${Date.now()}.html`;
const CAP = `ext:${EXT}:work`;                 // sold under THREE tools — the ambiguous binding
const SOLO = `ext:${EXT}:solo`;                // sold under exactly one tool — the unambiguous binding
const PACED = `ext:${EXT}:paced`;              // the same, but its product declares a pacing toll
const BOOM = `ext:${EXT}:boom`;                // one tool, and the script throws after payment
const SCRIPTS = {
    work: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }',
    paced: 'export default async function(ctx, input){ return { echo: input, paced: true }; }',
    boom: 'export default async function(ctx, input){ throw new Error("boom after payment"); }',
};
const IN_SCHEMA = { type: 'object', properties: { q: { type: 'string' } } };
const OUT_SCHEMA = { type: 'object', properties: { echo: {}, caller: { type: 'string' } } };
const TERMS = { derivatives: true, resale: false, attribution: true, note: 'money audit' };

let operator: Awaited<ReturnType<typeof setupOwner>>;
let provider: Awaited<ReturnType<typeof setupOwner>>;
let consumer: Awaited<ReturnType<typeof setupOwner>>;
let providerAgent: Awaited<ReturnType<typeof setupAgent>>;
let consumerAgent: Awaited<ReturnType<typeof setupAgent>>;
let offeringBrief = '';
let offeringSolo = '';
let offeringPaced = '';

/** Whether the node under test runs 4.0.0 or later, where a morsel-rail listing or contract carries
 *  toll_morsels only and no `unit` / `basePrice` / `price_per_call` mirror. */
const mirrorsGone = () => removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN);

const rawInvoke = (token: string | null, action = 'work') =>
    json(`/v1/ext/${EXT}/${action}`, { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify({ q: 'hi' }) });
const toolInvoke = (token: string | null, tool = 'brief') =>
    json(`/v1/apps/${encodeURIComponent(provider.name)}/${encodeURIComponent(APP)}/webmcp/tools/${tool}`,
        { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify({ input: { q: 'hi' } }) });

await test('Setup: provider installs an extension whose actions declare NO commercial block', async () => {
    operator = await setupOwner('seed');            // the first owner on a fresh DB self-heals to operator
    provider = await setupOwner('prov');
    consumer = await setupOwner('cons');
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'money audit', author: 'e2e' },
        actions: [
            { id: 'work', method: 'POST', path: '/work', script: 'work' },
            { id: 'paced', method: 'POST', path: '/paced', script: 'paced' },
            { id: 'solo', method: 'POST', path: '/solo', script: 'work' },
            { id: 'dual', method: 'POST', path: '/dual', script: 'work' },
            { id: 'boom', method: 'POST', path: '/boom', script: 'boom' },
            // Sold by nobody, priced by nothing — the free half of the surface. A hosted app must be
            // able to call this WITHOUT a money permission (see the APP GRANT free-call test).
            { id: 'freebie', method: 'POST', path: '/freebie', script: 'work' },
        ],
        config: { public_access: { default: true } },
        limits: { timeout_ms: 5000, max_api_calls: 1 },
    }, null, 2);
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ manifest, scripts: SCRIPTS }) });
    assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(provider.token) });
    assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
    // Capability aggregation (an operator action) registers ext:{name}:{action} in the capability registry —
    // that record is what an app-tool's `action_id` resolves to on every invoke door.
    const agg = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(operator.token) });
    assert(agg.status === 200, `aggregate ${agg.status}: ${JSON.stringify(agg.body?.error)}`);
    providerAgent = await setupAgent(provider, 'pbot');
    consumerAgent = await setupAgent(consumer, 'cbot');
});

await test('Setup: the manifest prices those actions — one action sold three ways, one sold once', async () => {
    const base = { action_id: CAP, inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, usageTerms: TERMS };
    const tools = [
        // `ext:X:work` — the SHARED capability: three products at three prices in two units.
        { ...base, name: 'brief', description: 'The product', tollMorsels: 8, exchange: true },
        { ...base, name: 'cheap', description: 'Same capability, second listing', tollMorsels: 3, exchange: true },
        { ...base, name: 'open', description: 'Declares no price at all' },
        // Two products, one capability, told apart by a field. `pinned` fixes it; `loose` leaves it to
        // the caller — which is the shape production sells `search` and `budget-leads` in.
        { ...base, name: 'pinned', description: 'Same capability, discriminator FIXED', tollMorsels: 5, lockedInput: { q: 'locked-by-the-tool' }, exchange: true },
        { ...base, name: 'usdonly', description: 'Priced ONLY through pricesMoney', pricesMoney: [{ amount: 250000, currency: 'USD' }] },
        // `ext:X:solo` — one capability, one product, so every door can name the price without asking.
        { ...base, name: 'solo', description: 'The only tool selling its action', action_id: SOLO, tollMorsels: 8, exchange: true },
        // ONE tool sold in TWO currencies. Two listings, but one metered coordinate — which is exactly
        // where a spend ceiling could be walked around by re-taking the other one.
        { ...base, name: 'dual', description: 'One tool, EUR and USD', action_id: `ext:${EXT}:dual`,
          priceMoney: { amount: 100000, currency: 'EUR' }, pricesMoney: [{ amount: 100000, currency: 'EUR' }, { amount: 120000, currency: 'USD' }], exchange: true },
        { ...base, name: 'throws', description: 'Priced; the script throws', action_id: BOOM, tollMorsels: 8, exchange: true },
        // 6 morsels of pacing: on 3.x this tool was written as `price.morsels: 4` plus `tollMorsels: 2`,
        // which the node sums into one pacing amount; 4.0.0 refuses the old field, so it is written summed.
        { ...base, name: 'paced', description: 'Priced and paced', action_id: PACED, tollMorsels: 6, exchange: true },
    ];
    const put = await json('/v1/memory', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ key: `apps.${APP}.tools`, visibility: 'public', value: { version: 1, tools } }),
    });
    assert(put.status === 201 || put.status === 200, `manifest ${put.status}: ${JSON.stringify(put.body?.error)}`);
    const offs = await json('/v1/exchange/offerings', { headers: auth(consumer.token) });
    const listed = (offs.body.data.offerings as any[]).filter(o => o.providerOwner === provider.name);
    const mine = listed.filter(o => o.action === 'brief');
    assert(mine.length === 1, `one listing per declared price, got ${mine.length}: ${JSON.stringify(mine.map(o => [o.unit, o.pricePerCall]))}`);
    offeringBrief = mine[0].offeringId;
    offeringSolo = listed.find(o => o.action === 'solo')?.offeringId ?? '';
    assert(!!offeringSolo, `the unambiguous tool is listed: ${JSON.stringify(listed.map(o => o.action))}`);
    offeringPaced = listed.find(o => o.action === 'paced')?.offeringId ?? '';
    assert(!!offeringPaced, `the paced tool is listed: ${JSON.stringify(listed.map(o => o.action))}`);
});

// ── The raw door (POST /v1/ext/:name/:action) ────────────────────────────────────────────────────

await test('RAW · anonymous → 401, never a result', async () => {
    const r = await rawInvoke(null);
    assert(r.status === 401, `expected 401, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
});

await test('RAW · the provider calls their own capability free', async () => {
    const before = await balance(provider.token);
    const r = await rawInvoke(provider.token);
    assert(r.status === 200, `provider ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(await balance(provider.token) === before, 'provider must not be charged for their own capability');
});

await test("RAW · an AGENT of the provider is the provider, and calls free", async () => {
    const before = await balance(provider.token);
    const r = await rawInvoke(providerAgent.token);
    assert(r.status === 200, `provider agent ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(await balance(provider.token) === before, 'the provider’s own agent pays nothing');
});

await test('RAW · another owner with NO contract → 402 naming the listing to contract (no free door)', async () => {
    const before = await balance(consumer.token);
    const r = await rawInvoke(consumer.token);
    assert(r.status === 402, `expected 402, got ${r.status}: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(!r.body.data, 'a 402 must carry no result');
    assert(JSON.stringify(r.body).includes(APP), `the 402 names the app-tool to contract: ${JSON.stringify(r.body?.error)}`);
    assert(await balance(consumer.token) === before, 'a refused call charges nothing');
});

await test("RAW · an AGENT of another owner is not the provider either → 402", async () => {
    const r = await rawInvoke(consumerAgent.token);
    assert(r.status === 402, `expected 402, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
});

await test('CONTRACT · the consumer takes both contracts at exactly the declared prices', async () => {
    for (const id of [offeringBrief, offeringSolo]) {
        const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ offering_id: id, cap_units: 400 }) });
        assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
        const e = acc.body.data.entitlement;
        assert(e.toll_morsels === 8, `contract pacing: ${e.toll_morsels} (source says 8 morsels)`);
        // A morsel-rail contract's `unit` and `price_per_call` are deprecated mirrors of toll_morsels on
        // 3.x; 4.0.0 leaves them out (services/exchange/market.ts presentContractTerms).
        if (await mirrorsGone()) {
            assert(e.unit === undefined && e.price_per_call === undefined, `4.0.0 answers no unit/price_per_call mirror: ${e.unit}/${e.price_per_call}`);
        } else {
            assert(e.unit === 'morsels' && e.price_per_call === 8, `contract unit/price: ${e.unit}/${e.price_per_call} (source says 8 morsels)`);
        }
        assert(e.provider === provider.gaii, `provider is the seller: ${e.provider}`);
    }
});

await test('RAW · with ONE product behind the action, a contract holder pays the declared price once', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const cb = await balance(consumer.token), pb = await balance(provider.token);
    const before = await contract(consumer.token, cExt, 'solo');
    const r = await rawInvoke(consumer.token, 'solo');
    assert(r.status === 200, `contracted raw call ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const after = await contract(consumer.token, cExt, 'solo');
    assert(after.budget.calls === before.budget.calls + 1, `exactly one settlement, got ${after.budget.calls - before.budget.calls}`);
    assert(after.budget.spent_units === before.budget.spent_units + 8, `spent +8, got +${after.budget.spent_units - before.budget.spent_units}`);
    assert(await balance(consumer.token) === cb - 8, `consumer debited 8 (was ${cb}, now ${await balance(consumer.token)})`);
    assert(await balance(provider.token) > pb, 'the provider is credited their cut, not just metered');
});

await test('RAW · with SEVERAL products behind one action, an uncontracted caller is told all of them', async () => {
    const stranger = await setupOwner('amb0');
    const sb = await balance(stranger.token);
    const r = await rawInvoke(stranger.token);
    assert(r.status === 402, `expected 402, got ${r.status}: ${JSON.stringify(r.body).slice(0, 250)}`);
    // 2026-10-17: only a MONEY price asks for a contract, so the 402 names the money-priced products.
    // `brief` and `cheap` carry only pacing (a morsel is pacing, never a price) and are free products.
    const names = (r.body.app_tools ?? []).map((t: any) => t.tool).sort();
    assert(names.includes('usdonly') && !names.includes('brief') && !names.includes('cheap'),
        `the 402 names every money-priced product sharing the capability, and no free one: ${JSON.stringify(names)}`);
    assert((r.body.app_tools ?? []).every((t: any) => typeof t.invoke === 'string'), 'and where to call each one by name');
    assert(await balance(stranger.token) === sb, 'a refusal costs the caller nothing');
});

await test('RAW · ambiguity settles the CHEAPEST right the caller holds, not the first one alphabetically', async () => {
    // `brief` (8) sorts before `cheap` (3). A buyer holding both means neither in particular, so the
    // resolution must be the least it could have meant rather than the one spelling happens to pick.
    const both = await setupOwner('amb3');
    const off = await json('/v1/exchange/offerings', { headers: auth(both.token) });
    const find = (a: string) => (off.body.data.offerings as any[]).find(o => o.providerOwner === provider.name && o.action === a);
    for (const a of ['brief', 'cheap']) {
        const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(both.token), body: JSON.stringify({ offering_id: find(a).offeringId, cap_units: 200 }) });
        assert(acc.status === 201, `accept ${a}: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    }
    const bb = await balance(both.token);
    const r = await rawInvoke(both.token);
    assert(r.status === 200, `a holder of two gets through, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(bb - await balance(both.token) === 3, `charged the cheaper 3, moved ${bb - await balance(both.token)}`);
    // And naming the dearer one is honoured — the caller may still say what they meant.
    const nb = await balance(both.token);
    const named = await json(`/v1/ext/${EXT}/work`, {
        method: 'POST', headers: { ...auth(both.token), 'x-aimeat-app-tool': `${APP}/brief` }, body: JSON.stringify({ q: 'hi' }),
    });
    assert(named.status === 200, `naming a held product works, got ${named.status}: ${JSON.stringify(named.body?.error)}`);
    assert(nb - await balance(both.token) === 8, `named product charged its own 8, moved ${nb - await balance(both.token)}`);
});

await test('RAW · a name is a request, not an instruction — no talking onto a product you never bought', async () => {
    const one = await setupOwner('amb4');
    const off = await json('/v1/exchange/offerings', { headers: auth(one.token) });
    const cheapOff = (off.body.data.offerings as any[]).find(o => o.providerOwner === provider.name && o.action === 'cheap');
    assert((await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(one.token), body: JSON.stringify({ offering_id: cheapOff.offeringId, cap_units: 60 }) })).status === 201, 'holds only `cheap`');
    const bb = await balance(one.token);
    // Naming `brief`, which they never contracted: they are neither served it nor billed for it.
    const r = await json(`/v1/ext/${EXT}/work`, { method: 'POST', headers: { ...auth(one.token), 'x-aimeat-app-tool': `${APP}/brief` }, body: JSON.stringify({ q: 'hi' }) });
    assert(r.status === 402, `an uncontracted name owes 402, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert(await balance(one.token) === bb, `and takes nothing — moved ${bb - await balance(one.token)}`);
});

// ── The app-tool door (POST /v1/apps/:owner/:app/webmcp/tools/:tool) ─────────────────────────────

await test('APP-TOOL · the same contract settles ONCE through the app-tool door (the loopback is not charged twice)', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const cb = await balance(consumer.token);
    const before = await contract(consumer.token, cExt, 'brief');
    const r = await toolInvoke(consumer.token);
    assert(r.status === 200, `app-tool invoke ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const after = await contract(consumer.token, cExt, 'brief');
    assert(after.budget.calls === before.budget.calls + 1, `ONE settlement per call, got ${after.budget.calls - before.budget.calls}`);
    assert(after.budget.spent_units === before.budget.spent_units + 8, `spent +8, got +${after.budget.spent_units - before.budget.spent_units}`);
    assert(await balance(consumer.token) === cb - 8, `consumer debited 8 once, moved ${cb - await balance(consumer.token)}`);
});

await test('APP-TOOL · MCP `aimeat_app_tool_invoke` settles the SAME contract, also exactly once', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const cb = await balance(consumer.token);
    const before = await contract(consumer.token, cExt, 'brief');
    const res = parse(await captureTools(consumer.gaii, consumer.token)['aimeat_app_tool_invoke']({ owner: provider.name, app: APP, tool: 'brief', input: { q: 'hi' } }));
    assert(!res.error, `mcp invoke failed: ${res.error}`);
    const after = await contract(consumer.token, cExt, 'brief');
    assert(after.budget.calls === before.budget.calls + 1, `ONE settlement per call, got ${after.budget.calls - before.budget.calls}`);
    assert(after.budget.spent_units === before.budget.spent_units + 8, `spent +8, got +${after.budget.spent_units - before.budget.spent_units}`);
    assert(await balance(consumer.token) === cb - 8, `consumer debited 8 once, moved ${cb - await balance(consumer.token)}`);
});

// The owner-free rule, on both app-tool doors. RAW already proves it above; these two prove the
// pair AGREES, which is the property that keeps going missing. A provider holds no contract with
// themselves, so a door that looks up the entitlement before asking the chokepoint refuses its own
// author — the REST twin carried exactly that defect until v1.3.0, and the MCP twin kept it after
// the REST one was fixed. Both are walked here, together, so neither can be corrected alone again.
await test('APP-TOOL · the provider calls their own tool free, holding no contract with themselves', async () => {
    const before = await balance(provider.token);
    const r = await toolInvoke(provider.token);
    assert(r.status === 200, `provider on their own app-tool: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(await balance(provider.token) === before, 'the provider must not be charged for their own tool');
});

await test('APP-TOOL · MCP · the provider calls their own tool free too, and is not told NO_CONTRACT', async () => {
    const before = await balance(provider.token);
    const res = parse(await captureTools(provider.gaii, provider.token)['aimeat_app_tool_invoke']({ owner: provider.name, app: APP, tool: 'brief', input: { q: 'hi' } }));
    // Named rather than folded into a generic failure: NO_CONTRACT is the specific wrong answer this
    // door gave, and a future regression should read as itself in the log rather than as "mcp failed".
    assert(!String(res.error ?? '').includes('NO_CONTRACT'),
        `an owner has no contract with themselves; this door must not ask for one: ${res.error}`);
    assert(!res.error, `mcp invoke failed: ${res.error}`);
    assert(await balance(provider.token) === before, 'the provider must not be charged through the MCP door either');
});

await test('APP-TOOL · a tool that declares NO price stays free — it must not bill a sibling tool’s contract', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const cb = await balance(consumer.token);
    const before = await contract(consumer.token, cExt, 'brief');
    const r = await toolInvoke(consumer.token, 'open');
    assert(r.status === 200, `an unpriced tool must invoke: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const moved = cb - await balance(consumer.token);
    const after = await contract(consumer.token, cExt, 'brief');
    assert(moved === 0, `an unpriced tool charges nothing — it moved ${moved} morsels`);
    assert(after.budget.calls === before.budget.calls,
        `and it must not consume the 'brief' contract — that meter advanced ${after.budget.calls - before.budget.calls} call(s), +${after.budget.spent_units - before.budget.spent_units} units`);
});

await test('APP-TOOL · a tool priced only through `pricesMoney` is a priced tool, and never billed in morsels', async () => {
    // A stranger holding no contract at all: a priced tool owes them a 402, not a result.
    const stranger = await setupOwner('usd');
    const sb = await balance(stranger.token);
    const s = await toolInvoke(stranger.token, 'usdonly');
    assert(s.status === 402, `a money-priced tool owes an uncontracted caller 402, got ${s.status}: ${JSON.stringify(s.body?.data ?? s.body?.error).slice(0, 200)}`);
    assert(await balance(stranger.token) === sb, 'no morsels move on a money 402');
    // And a caller holding the MORSEL contract for a DIFFERENT tool must not be billed on it either.
    const cb = await balance(consumer.token);
    await toolInvoke(consumer.token, 'usdonly');
    const moved = cb - await balance(consumer.token);
    assert(moved === 0, `a USD-priced tool must never settle in morsels against another tool's contract — moved ${moved}`);
});

// ── The commerce door (payment IS the invocation) ────────────────────────────────────────────────

const buyOnce = async (buyer: { token: string }) => {
    const create = await json('/v1/commerce/checkout-sessions', {
        method: 'POST', headers: auth(buyer.token),
        body: JSON.stringify({ items: [{ kind: 'app-tool', app: `${provider.name}/${APP}`, tool: 'brief', input: { q: 'paid' } }] }),
    });
    assert(create.status === 201, `create ${create.status}: ${JSON.stringify(create.body?.error)}`);
    return json(`/v1/commerce/checkout-sessions/${create.body.data.session.id}/complete`, { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({}) });
};

await test('CHECKOUT · a buyer with no contract can still buy the tool — payment IS the invocation', async () => {
    const buyer = await setupOwner('buy');
    const done = await buyOnce(buyer);
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body?.error)}`);
    const results = done.body.data.session?.fulfillment?.results ?? [];
    assert(results.length === 1 && !!results[0].result, `the paid call returns its result: ${JSON.stringify(done.body.data.session?.fulfillment)}`);
});

await test('CHECKOUT · a buyer who ALSO holds a contract pays the declared price once, not on both rails', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const cb = await balance(consumer.token);
    const before = await contract(consumer.token, cExt, 'brief');
    const done = await buyOnce(consumer);
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body?.error)}`);
    const moved = cb - await balance(consumer.token);
    const after = await contract(consumer.token, cExt, 'brief');
    assert(moved === 8, `one purchase of an 8-morsel tool costs 8 — it moved ${moved}`);
    assert(after.budget.calls === before.budget.calls,
        `and the checkout must not ALSO burn the contract — the meter advanced ${after.budget.calls - before.budget.calls} call(s)`);
});

// ── The capability door (POST /v1/capabilities/:id/invoke) ───────────────────────────────────────

await test('CAPABILITY · invoking the backing capability directly is charged like every other door', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const cb = await balance(consumer.token);
    const before = await contract(consumer.token, cExt, 'solo');
    const r = await json(`/v1/capabilities/${encodeURIComponent(SOLO)}/invoke`, { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ input: { q: 'hi' } }) });
    assert(r.status === 200, `capability invoke ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const after = await contract(consumer.token, cExt, 'solo');
    assert(after.budget.spent_units === before.budget.spent_units + 8, `spent +8, got +${after.budget.spent_units - before.budget.spent_units}`);
    assert(await balance(consumer.token) === cb - 8, `consumer debited 8, moved ${cb - await balance(consumer.token)}`);
});

// 2026-10-17: `solo` carries only pacing (8 morsels, no money price), so it is a free product, as the
// app-tool route already served it: an uncontracted caller is served and pays the pacing. It asserted a
// refusal, the raw route's old rule, which kept a person from using a free app's tools (Kehitysputki).
await test('CAPABILITY · an uncontracted caller of a free paced product is served and pays its pacing', async () => {
    const stranger = await setupOwner('capx');
    const sb = await balance(stranger.token);
    const r = await json(`/v1/capabilities/${encodeURIComponent(SOLO)}/invoke`, { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ input: { q: 'hi' } }) });
    assert(r.status === 200, `expected the free product to run, got ${r.status}: ${JSON.stringify(r.body).slice(0, 250)}`);
    assert(await balance(stranger.token) === sb - 8, `the caller pays the 8 morsels of pacing, moved ${sb - await balance(stranger.token)}`);
    // No principal at all is refused before the provider's extension runs, and the provider's balance holds.
    const pb = await balance(provider.token);
    const anon = await json(`/v1/capabilities/${encodeURIComponent(SOLO)}/invoke`, { method: 'POST', body: JSON.stringify({ input: { q: 'hi' } }) });
    assert(anon.status === 401 && anon.body?.error?.code === 'AUTH_REQUIRED' && await balance(provider.token) === pb, `an anonymous invoke: ${anon.status} ${anon.body?.error?.code}`);
});

// ── The scheduler door (who pays for a cron call?) ───────────────────────────────────────────────

await test("SCHEDULER · a stranger cannot put another owner's priced action on a recurring schedule", async () => {
    const r = await json('/v1/schedules', { method: 'POST', headers: auth(consumer.token),
        body: JSON.stringify({ kind: 'extension', name: 'free-forever', extension_name: EXT, action_id: 'work', cron: '*/5 * * * *', input: { q: 'cron' } }) });
    assert(r.status === 403 || r.status === 404, `expected refusal, got ${r.status}: ${JSON.stringify(r.body?.data ?? r.body?.error).slice(0, 250)}`);
});

// ── Charge correctness: ceiling, refund, ambiguity, pacing ───────────────────────────────────────

await test('APP GRANT · an app the consumer connected cannot spend a contract it was never given', async () => {
    // `metered-entitlements.ts:6` states the model: "app-grants deliberately do NOT provide [a priced
    // call-right] — a grant confers scopes (capability *classes*), never a priced call-right to a
    // specific provider." An app grant resolves to the OWNER's GHII, and the consumer holds a `solo`
    // contract under that GHII, so this asks whether the stated model is what the node does.
    const cExt = `apptool:${provider.name}/${APP}`;
    const APP_FILE = `grant-probe-${Date.now()}.html`;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(consumer.token),
        body: JSON.stringify({
            filename: APP_FILE, content: Buffer.from('<!DOCTYPE html><html><body>probe</body></html>').toString('base64'),
            name: 'Grant Probe', description: 'money audit probe', category: 'utility',
        }),
    });
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);

    // A grant with nothing about money. It holds ext:invoke, the word POST /v1/ext/:name/:action asks
    // from 4.0.0 (REST_SCOPE_GATES_ENFORCED_IN), so the refusal below is the missing spend permission
    // and not the missing extension word.
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const REDIRECT = 'http://localhost:9/cb';
    const q = new URLSearchParams({
        app: `${consumer.name}/${APP_FILE}`, response_type: 'code', scope: 'memory:read ext:invoke',
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    assert(!!rid, `authorize returned a request id: ${authz.headers.get('location')}`);
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ request_id: rid }),
    });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
    });
    const appToken = tok.body.data.access_token as string;
    assert(!!appToken, `grant token issued: ${JSON.stringify(tok.body?.error)}`);

    const before = await contract(consumer.token, cExt, 'solo');
    const cb = await balance(consumer.token);
    const r = await json(`/v1/ext/${EXT}/solo`, { method: 'POST', headers: auth(appToken), body: JSON.stringify({ q: 'hi' }) });
    const after = await contract(consumer.token, cExt, 'solo');
    const moved = cb - await balance(consumer.token);
    assert(r.status !== 200 || moved === 0,
        `an app holding only memory:read reached a priced capability and spent ${moved} morsels of its owner's `
        + `contract (meter ${before.budget.calls} → ${after.budget.calls}). A grant confers scopes, not a call-right.`);
    assert(after.budget.calls === before.budget.calls,
        `and the owner's meter must not move for it: ${before.budget.calls} → ${after.budget.calls}`);
});

await test('APP GRANT · without the money permission, a FREE action still answers', async () => {
    // The permission is about SPENDING. It used to be demanded before the node knew whether the call
    // cost anything, so an app holding only memory:read was refused with SCOPE_DENIED on a capability
    // that charges nobody — which locked published apps out of their own free extensions.
    const APP_FILE = `free-probe-${Date.now()}.html`;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(consumer.token),
        body: JSON.stringify({
            filename: APP_FILE, content: Buffer.from('<!DOCTYPE html><html><body>probe</body></html>').toString('base64'),
            name: 'Free Probe', description: 'money audit probe', category: 'utility',
        }),
    });
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);

    // No spend permission. ext:invoke is the word the extension route asks from 4.0.0.
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const REDIRECT = 'http://localhost:9/cb';
    const q = new URLSearchParams({
        app: `${consumer.name}/${APP_FILE}`, response_type: 'code', scope: 'memory:read ext:invoke',
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ request_id: rid }),
    });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
    });
    const appToken = tok.body.data.access_token as string;
    assert(!!appToken, `grant token issued: ${JSON.stringify(tok.body?.error)}`);

    const cb = await balance(consumer.token);
    const free = await json(`/v1/ext/${EXT}/freebie`, { method: 'POST', headers: auth(appToken), body: JSON.stringify({ q: 'hi' }) });
    assert(free.status === 200,
        `a free action must serve an app that holds no spend permission: ${free.status} ${JSON.stringify(free.body?.error)}`);
    assert(cb - await balance(consumer.token) === 0, 'and nothing may be charged for it');

    // The other half stays true: the PRICED action is still refused for exactly this app.
    const priced = await json(`/v1/ext/${EXT}/solo`, { method: 'POST', headers: auth(appToken), body: JSON.stringify({ q: 'hi' }) });
    assert(priced.status !== 200,
        `the same app must still be refused the priced capability: ${priced.status} ${JSON.stringify(priced.body?.data ?? priced.body?.error)}`);
});

await test('APP GRANT · with the permission, it spends — and the app is NAMED for it', async () => {
    // The gate above proves an app cannot spend uninvited. This proves the other half: when the owner
    // DOES invite it, the money still comes from the human, but the record says which app caused it.
    // Until an app could be named, its spending was indistinguishable from its owner's own, so nobody
    // could be told after the fact — and no ceiling could ever be per-app.
    const cExt = `apptool:${provider.name}/${APP}`;
    const APP_FILE = `spend-probe-${Date.now()}.html`;
    const pub = await json('/v1/apps', {
        method: 'POST', headers: auth(consumer.token),
        body: JSON.stringify({
            filename: APP_FILE, content: Buffer.from('<!DOCTYPE html><html><body>probe</body></html>').toString('base64'),
            name: 'Spend Probe', description: 'money audit probe', category: 'utility',
        }),
    });
    assert(pub.status === 201 || pub.status === 200, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const REDIRECT = 'http://localhost:9/cb';
    const q = new URLSearchParams({
        app: `${consumer.name}/${APP_FILE}`, response_type: 'code', scope: 'memory:read contract:spend ext:invoke',
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const con = await json('/v1/app-grants/authorize-consent', {
        method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ request_id: rid }),
    });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', {
        method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
    });
    const appToken = tok.body.data.access_token as string;
    assert(!!appToken, `grant token issued: ${JSON.stringify(tok.body?.error)}`);

    const cb = await balance(consumer.token);
    const r = await json(`/v1/ext/${EXT}/solo`, { method: 'POST', headers: auth(appToken), body: JSON.stringify({ q: 'hi' }) });
    assert(r.status === 200, `with contract:spend the app is served: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(cb - await balance(consumer.token) === 8, `and the HUMAN pays, moved ${cb - await balance(consumer.token)}`);

    const rows = await callersOf(consumer.token, cExt, 'solo');
    const appRow = rows.find(x => String(x.gaii).startsWith('eco:'));
    assert(!!appRow, `the app is named in the breakdown, not merged into its owner: ${JSON.stringify(rows.map(r => r.gaii))}`);
    assert(appRow.gaii.includes(`#${consumer.name}@`), `and the identity still carries the human who pays: ${appRow.gaii}`);

    const tx = (await txns(consumer.token)).find(t => String(t.initiator_gaii ?? '').startsWith('eco:'));
    assert(!!tx, "and the charge is in the human's own ledger, naming the app that caused it");
    assert(tx.amount < 0, `filed as a debit against them: ${tx.amount}`);
});

await test('CEILING · switching currency on the same tool does not hand back a spent budget', async () => {
    // `dual` is ONE tool listed in EUR and USD. Two listings, but one metered coordinate — so taking the
    // second re-mints the first. A spend meter is denominated in its own rail and cannot carry across
    // one, which is correct; the question is whether that reset is a way to buy a fresh budget for free.
    const flipper = await setupOwner('flip');
    const cExt = `apptool:${provider.name}/${APP}`;
    const off = await json('/v1/exchange/offerings', { headers: auth(flipper.token) });
    const duals = (off.body.data.offerings as any[]).filter(o => o.providerOwner === provider.name && o.action === 'dual');
    assert(duals.length === 2, `one tool in two currencies is two listings: ${JSON.stringify(duals.map(d => [d.currency, d.basePrice]))}`);
    const eur = duals.find(d => d.currency === 'EUR'), usd = duals.find(d => d.currency === 'USD');
    assert(!!eur && !!usd, 'both currencies are listed');

    // Take the EUR contract with room for exactly two calls, and use them up.
    assert((await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(flipper.token), body: JSON.stringify({ offering_id: eur.offeringId, cap_units: 200000 }) })).status === 201, 'EUR contract taken');
    for (let i = 0; i < 2; i++) {
        const r = await rawInvoke(flipper.token, 'dual');
        assert(r.status === 200, `paid EUR call ${i + 1} settles: ${r.status} ${JSON.stringify(r.body?.error)}`);
    }
    const spent = await contract(flipper.token, cExt, 'dual');
    assert(spent.budget.spent_units === 200000 && spent.state !== 'active',
        `the EUR budget is used up: spent ${spent.budget.spent_units}/${spent.budget.cap_units}, state ${spent.state}`);
    assert((await rawInvoke(flipper.token, 'dual')).status === 402, 'and the next call is refused');

    // Now take the USD listing of the SAME tool. The meter legitimately resets (a EUR figure is not a
    // USD one), so the guard cannot be "spend carries" — it has to be that the provider still gets paid
    // per call on the new rail, and that the caller has not obtained anything they did not buy.
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(flipper.token), body: JSON.stringify({ offering_id: usd.offeringId, cap_units: 120000 }) });
    assert(acc.status === 201, `USD contract taken: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    const fresh = await contract(flipper.token, cExt, 'dual');
    assert(fresh.currency === 'USD' && fresh.price_per_call === 120000,
        `the contract is now the USD one at its own price: ${fresh.currency} ${fresh.price_per_call}`);
    // One call fits the new cap and is CHARGED — a rail switch buys a new budget, it does not grant free calls.
    const r = await rawInvoke(flipper.token, 'dual');
    assert(r.status === 200, `the USD call settles: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const after = await contract(flipper.token, cExt, 'dual');
    assert(after.budget.spent_units === 120000, `charged its full USD price, spent ${after.budget.spent_units}`);
    assert((await rawInvoke(flipper.token, 'dual')).status === 402, 'and the USD cap holds in its turn');
});

await test('CEILING · a contract stops at its spend cap and refuses the call that would exceed it', async () => {
    // A dedicated buyer on a 16-morsel cap: two calls fit, the third must not.
    const capped = await setupOwner('cap');
    const cExt = `apptool:${provider.name}/${APP}`;
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(capped.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 16 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    assert((await rawInvoke(capped.token, 'solo')).status === 200, 'first call fits the cap');
    assert((await rawInvoke(capped.token, 'solo')).status === 200, 'second call fits the cap');
    const cb = await balance(capped.token);
    const r = await rawInvoke(capped.token, 'solo');
    assert(r.status === 402, `past the cap the call is refused, got ${r.status}`);
    const e = await contract(capped.token, cExt, 'solo');
    assert(e.budget.spent_units <= e.budget.cap_units, `spend ${e.budget.spent_units} must not exceed cap ${e.budget.cap_units}`);
    assert(await balance(capped.token) === cb, 'a refused call moves no money');
});

await test('REFUND · a script that throws after payment restores both the wallet and the meter', async () => {
    const cExt = `apptool:${provider.name}/${APP}`;
    const off = await json('/v1/exchange/offerings', { headers: auth(consumer.token) });
    const o = (off.body.data.offerings as any[]).find(x => x.providerOwner === provider.name && x.action === 'throws');
    assert(!!o, 'the throwing tool is listed');
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ offering_id: o.offeringId, cap_units: 40 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    const cb = await balance(consumer.token), pb = await balance(provider.token);
    const before = await contract(consumer.token, cExt, 'throws');
    const r = await rawInvoke(consumer.token, 'boom');
    assert(r.status >= 400, `a throwing script must not report success, got ${r.status}`);
    const after = await contract(consumer.token, cExt, 'throws');
    assert(await balance(consumer.token) === cb, `consumer refunded in full (moved ${cb - await balance(consumer.token)})`);
    assert(await balance(provider.token) === pb, 'the provider keeps nothing for undelivered work');
    assert(after.budget.spent_units === before.budget.spent_units, `the meter is rolled back too (moved ${after.budget.spent_units - before.budget.spent_units})`);
});

await test('AMBIGUITY · the buyer of the 3-morsel product is charged 3, and never the 8 next to it', async () => {
    const buyer = await setupOwner('amb');
    const off = await json('/v1/exchange/offerings', { headers: auth(buyer.token) });
    const cheapOff = (off.body.data.offerings as any[]).find(x => x.providerOwner === provider.name && x.action === 'cheap');
    // toll_morsels is the listing's per-call figure on both releases; basePrice is its 3.x mirror.
    assert(!!cheapOff && cheapOff.toll_morsels === 3, `the second listing is the source's 3: ${JSON.stringify(cheapOff?.toll_morsels)}`);
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: cheapOff.offeringId, cap_units: 30 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    const bb = await balance(buyer.token);
    const r = await toolInvoke(buyer.token, 'cheap');            // named the product they bought
    assert(r.status === 200, `the contracted app-tool serves them: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(bb - await balance(buyer.token) === 3, `charged the 3-morsel product they bought, moved ${bb - await balance(buyer.token)}`);
});

await test('AMBIGUITY · and holding one product is never read as consent to be billed for another', async () => {
    const buyer = await setupOwner('amb2');
    const off = await json('/v1/exchange/offerings', { headers: auth(buyer.token) });
    const cheapOff = (off.body.data.offerings as any[]).find(x => x.providerOwner === provider.name && x.action === 'cheap');
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: cheapOff.offeringId, cap_units: 30 }) });
    assert(acc.status === 201, `accept ${acc.status}`);
    const bb = await balance(buyer.token);
    // `brief` is a DIFFERENT product on the same capability. They never bought it. Its 3.x
    // `price.morsels: 8` is pacing now (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
    // arvoa), so `brief` is free with 8 morsels of pacing: the call runs and is charged ITS pacing, 8,
    // and never settles on the `cheap` contract they hold. This asserted a 402, the old price model.
    const cExt = `apptool:${provider.name}/${APP}`;
    const held = await contract(buyer.token, cExt, 'cheap');
    const r = await toolInvoke(buyer.token, 'brief');
    assert(r.status === 200 && r.body.data?.pacing?.morsels === 8, `the free product runs at its own pacing, got ${r.status} ${JSON.stringify(r.body?.data?.pacing ?? r.body?.error)}`);
    assert(bb - await balance(buyer.token) === 8, `and takes its 8 morsels of pacing — moved ${bb - await balance(buyer.token)}`);
    const after = await contract(buyer.token, cExt, 'cheap');
    assert(after.budget.calls === held.budget.calls, `the held 'cheap' contract is not touched: ${held.budget.calls} → ${after.budget.calls}`);
});

// A morsel is pacing, never a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
// arvoa, 2026-10-11). This asserted the old model, "a toll is a burn and never credits the provider"
// on `extension_toll` rows. Pacing is charged through chargePacing now: the payer's rows are debits
// (`pacing_charge`, `pacing_burn`), the provider's `pacing_earn` rows are credits, and the provider is
// never credited more than the payer was charged.
await test('PACING · the payer is debited the pacing, and the provider is credited at most what it was charged', async () => {
    const mine = (await txns(consumer.token)).filter(t => t.type === 'pacing_charge' || t.type === 'pacing_burn');
    assert(mine.length > 0, `the consumer's contracted calls are on the ledger as pacing: ${JSON.stringify((await txns(consumer.token)).map(t => t.type))}`);
    assert(mine.every(t => Number(t.amount) < 0), 'every pacing row of the payer is a debit');
    const page = await json('/v1/wallet/transactions?limit=200', { headers: auth(provider.token) });
    const earned = ((page.body.data.transactions ?? page.body.data.items ?? []) as any[]).filter(t => t.type === 'pacing_earn');
    assert(earned.every(t => Number(t.amount) > 0), 'every pacing_earn row of the provider is a credit');
    // Paired by tracking code: one charge, and the provider's share of exactly that charge.
    const code = (t: any) => String(t.tracking_code ?? t.trackingCode ?? '');
    const charges = new Map(mine.filter(t => t.type === 'pacing_charge').map(t => [code(t), -Number(t.amount)]));
    const paired = earned.filter(t => charges.has(code(t)));
    assert(paired.length > 0, 'the provider was credited for the consumer\'s calls');
    assert(paired.every(t => Number(t.amount) <= charges.get(code(t))!),
        `the provider is never credited more than that call charged: ${JSON.stringify(paired.map(t => [code(t), t.amount, charges.get(code(t))]))}`);
});

await test('PROJECTION · every listing carries the price its source declares, and only that', async () => {
    const r = await json('/v1/exchange/offerings', { headers: auth(consumer.token) });
    const mine = (r.body.data.offerings as any[]).filter(o => o.providerOwner === provider.name);
    const byTool = new Map(mine.map(o => [o.action, o]));
    // Straight from the manifest written in setup — the listing may not invent a figure of its own.
    // toll_morsels is the figure on both releases; on 3.x `unit` and `basePrice` mirror it, and 4.0.0
    // leaves them out (services/exchange/market.ts presentOffering).
    const gone = await mirrorsGone();
    for (const [tool, unit, price, currency] of [
        ['brief', 'morsels', 8, null], ['cheap', 'morsels', 3, null],
        ['solo', 'morsels', 8, null], ['throws', 'morsels', 8, null],
    ] as const) {
        const o = byTool.get(tool);
        assert(!!o, `${tool} is listed`);
        assert(o.toll_morsels === price && (o.currency ?? null) === currency,
            `${tool}: listing says ${o.toll_morsels} ${o.currency ?? 'morsels'}, the manifest says ${price} ${currency ?? unit}`);
        if (gone) {
            assert(o.unit === undefined && o.basePrice === undefined, `${tool}: 4.0.0 answers no unit/basePrice mirror: ${o.unit}/${o.basePrice}`);
        } else {
            assert(o.unit === unit && o.basePrice === price,
                `${tool}: listing mirror says ${o.basePrice} ${o.unit}, the manifest says ${price} ${unit}`);
        }
    }
    // A tool the manifest never flagged for EXCHANGE has no listing to reprice.
    assert(!byTool.has('open') && !byTool.has('usdonly'), `unflagged tools stay off the market: ${JSON.stringify([...byTool.keys()])}`);
});

await test('PROJECTION · reconciling twice changes nothing — the source is the only writer', async () => {
    const snap = async () => {
        const r = await json('/v1/exchange/offerings', { headers: auth(consumer.token) });
        return (r.body.data.offerings as any[]).filter(o => o.providerOwner === provider.name)
            .map(o => `${o.ext}|${o.action}|${o.unit}|${o.currency ?? ''}|${o.basePrice}|${o.toll_morsels}|${o.tollMorsels ?? ''}|${o.state}`).sort();
    };
    const first = await snap();
    assert(first.length > 0, 'there is something to reconcile');
    // Re-writing the identical manifest re-runs the projection.
    const rec = await json(`/v1/memory/${encodeURIComponent(`apps.${APP}.tools`)}`, { headers: auth(provider.token) });
    const put = await json('/v1/memory', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ key: `apps.${APP}.tools`, visibility: 'public', value: rec.body.data.value ?? rec.body.data.record?.value }) });
    assert(put.status === 201 || put.status === 200, `re-put ${put.status}`);
    const second = await snap();
    assert(sameJson(first, second), `idempotent:\n  before ${JSON.stringify(first)}\n  after  ${JSON.stringify(second)}`);
});

// ── GRANTS: the provider carries a member instead of billing them ────────────────────────────────
//
// The third class of principal in the product rule, and the one that had no implementation at all:
// the owner, anyone who bought a contract, and "the members I approved". Approving someone and then
// charging them is not an approval, and neither is approving someone whose next call gets a 402.

let member: Awaited<ReturnType<typeof setupOwner>>;
let memberAgent: Awaited<ReturnType<typeof setupAgent>>;

/** The grant the provider is carrying for a consumer, as the provider's own view reports it. */
async function grantRow(consumerGaii: string, action = 'solo') {
    const r = await json('/v1/exchange/grants', { headers: auth(provider.token) });
    return (r.body.data.grants as any[]).find(g => g.consumer_gaii === consumerGaii && g.action === action) ?? null;
}

// `solo` is a free paced product since 2026-10-17 (pacing only, no money price): before approval the
// member is served and pays the pacing; the grant is what makes the provider carry it.
await test('GRANT · before any approval, an uncontracted member pays the pacing — this is the state being fixed', async () => {
    member = await setupOwner('mem');
    memberAgent = await setupAgent(member, 'mbot');
    const mb = await balance(member.token);
    const r = await rawInvoke(member.token, 'solo');
    assert(r.status === 200, `a free paced product serves an approved-nowhere caller, got ${r.status}`);
    assert(await balance(member.token) === mb - 8, `and the caller pays its 8 morsels of pacing, moved ${mb - await balance(member.token)}`);
});

await test('GRANT · only the provider may issue one, and only over their OWN listing', async () => {
    // Someone else's listing is not theirs to give away — and they are not told it exists.
    const theft = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(consumer.token),
        body: JSON.stringify({ consumer: member.name, offering_id: offeringSolo }),
    });
    assert(theft.status === 404, `a stranger cannot hand out someone else's capability, got ${theft.status}: ${JSON.stringify(theft.body?.error)}`);
    // And a grant nobody can ever read is a refusal, not a 201: the consumer must be a real shape.
    const nonsense = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: 'alice@some-other-node', offering_id: offeringSolo }),
    });
    assert(nonsense.status === 400, `an unreadable grant is refused rather than stored, got ${nonsense.status}`);
});

await test('GRANT · the provider approves the member, and the member is billed NOTHING', async () => {
    const g = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: member.name, offering_id: offeringSolo, note: 'approved in the app' }),
    });
    assert(g.status === 201, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    // toll_morsels is what the member pays per call on both releases; price_per_call is its 3.x mirror.
    assert(g.body.data.grant.toll_morsels === 0, `a grant prices at nothing, got ${g.body.data.grant.toll_morsels}`);
    if (await mirrorsGone()) {
        assert(g.body.data.grant.price_per_call === undefined, `4.0.0 answers no price_per_call mirror, got ${g.body.data.grant.price_per_call}`);
    } else {
        assert(g.body.data.grant.price_per_call === 0, `the 3.x mirror prices at nothing too, got ${g.body.data.grant.price_per_call}`);
    }
    assert(g.body.data.grant.list_price_per_call === 8, `and remembers what it is worth: ${g.body.data.grant.list_price_per_call}`);

    const mb = await balance(member.token), pb = await balance(provider.token);
    const r = await rawInvoke(member.token, 'solo');
    assert(r.status === 200, `the approved member is served: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(await balance(member.token) === mb, `the member pays nothing — ${mb - await balance(member.token)} morsels moved`);
    // Nothing is credited to the provider for their own gift. The call is still paced: the provider
    // carries the tool's pacing amount, 8, and it burns (the PACING · GRANT test below says why).
    const moved = pb - await balance(provider.token);
    assert(moved === 8, `and nothing is credited to the provider for their own gift; the provider burns the 8-morsel pacing amount, moved ${moved}`);
});

await test('GRANT · it works through every door a paid contract works through', async () => {
    const mb = await balance(member.token);
    const viaTool = await toolInvoke(member.token, 'solo');
    assert(viaTool.status === 200, `app-tool door: ${viaTool.status} ${JSON.stringify(viaTool.body?.error)}`);

    const viaMcp = parse(await captureTools(member.gaii, member.token)['aimeat_app_tool_invoke']({ owner: provider.name, app: APP, tool: 'solo', input: { q: 'hi' } }));
    assert(!viaMcp.error, `MCP door: ${viaMcp.error}`);

    const viaCap = await json(`/v1/capabilities/${encodeURIComponent(SOLO)}/invoke`, { method: 'POST', headers: auth(member.token), body: JSON.stringify({ input: { q: 'hi' } }) });
    assert(viaCap.status === 200, `capability door: ${viaCap.status} ${JSON.stringify(viaCap.body?.error)}`);

    const create = await json('/v1/commerce/checkout-sessions', {
        method: 'POST', headers: auth(member.token),
        body: JSON.stringify({ items: [{ kind: 'app-tool', app: `${provider.name}/${APP}`, tool: 'solo', input: { q: 'hi' } }] }),
    });
    assert(create.status === 201, `checkout create ${create.status}: ${JSON.stringify(create.body?.error)}`);
    const done = await json(`/v1/commerce/checkout-sessions/${create.body.data.session.id}/complete`, { method: 'POST', headers: auth(member.token), body: JSON.stringify({}) });
    assert(done.status === 200, `checkout door: ${done.status} ${JSON.stringify(done.body?.error)}`);

    assert(await balance(member.token) === mb,
        `not one door bills a carried member — ${mb - await balance(member.token)} morsels moved across four of them`);
});

await test('GRANT · the provider can SEE what carrying them costs, in the same place customers appear', async () => {
    const row = await grantRow(member.gaii);
    assert(!!row, 'the grant is listed for the provider who issued it');
    assert(row.carried_units > 0, `carried cost is counted, not lost to a zero meter: ${row.carried_units}`);
    assert(row.carried_units === row.budget.calls * 8, `carried = calls x list price (${row.budget.calls} x 8), got ${row.carried_units}`);

    const cons = await json(`/v1/exchange/offerings/${offeringSolo}/consumers`, { headers: auth(provider.token) });
    const mine = (cons.body.data.consumers as any[]).find(c => c.consumerGaii === member.gaii);
    assert(!!mine, 'a guest appears on the consumer list beside the paying customers');
    assert(mine.granted === true, 'and is marked as carried rather than passed off as revenue');
    assert(mine.settledUnits === 0 && mine.carriedUnits > 0, `settled ${mine.settledUnits} / carried ${mine.carriedUnits}`);
});

await test('GRANT · a ceiling on what the provider will carry actually holds', async () => {
    const capped = await setupOwner('cgr');
    const g = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: capped.name, offering_id: offeringSolo, cap_carried_units: 16 }),
    });
    assert(g.status === 201, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    assert((await rawInvoke(capped.token, 'solo')).status === 200, 'first carried call fits');
    assert((await rawInvoke(capped.token, 'solo')).status === 200, 'second carried call fits');
    const third = await rawInvoke(capped.token, 'solo');
    assert(third.status === 402, `past the ceiling the call is refused, got ${third.status}`);
    const row = await grantRow(capped.gaii);
    assert(row.carried_units <= row.cap_carried_units, `carried ${row.carried_units} must not exceed the ${row.cap_carried_units} ceiling`);
});

await test('GRANT · revoking it takes access away immediately', async () => {
    const off = await json('/v1/exchange/grants/revoke', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: member.name, offering_id: offeringSolo }),
    });
    assert(off.status === 200 && off.body.data.revoked === 1, `revoke ${off.status}: ${JSON.stringify(off.body?.data ?? off.body?.error)}`);
    // A withdrawn approval is not carried any more: the member pays the pacing again (free paced product).
    const mb = await balance(member.token);
    const r = await rawInvoke(member.token, 'solo');
    assert(r.status === 200 && await balance(member.token) === mb - 8, `a withdrawn approval is not carried, got ${r.status}, moved ${mb - await balance(member.token)}`);
});

/**
 * Being approved is something the member should learn WITHOUT being told out of band, and an app
 * cannot deliver it: the sandbox notify writes to the caller's own owner, so at approval time the
 * provider notifies themselves. The node emits it off the grant it already authorised.
 *
 * Coalescing is half the requirement. Approving one member commonly issues a grant per offering, so
 * a notification per grant would ring twelve times for one decision and train people to ignore the
 * channel. It rings when the relationship begins and when it ends, not in between.
 */
await test('GRANT · being approved notifies the MEMBER, once per decision rather than once per listing', async () => {
    const newcomer = await setupOwner('ntf');
    const bell = async () => {
        const r = await json('/v1/notifications', { headers: auth(newcomer.token) });
        return (r.body.data.notifications as any[]) ?? [];
    };
    // Not "the bell is empty": a new account legitimately starts with the operator's welcome
    // message, which rings. What this test is about is grant approvals, so that is what must be
    // absent to begin with — and every assertion below already filters on that type.
    assert((await bell()).filter(n => n.type === 'app_member_approved').length === 0,
        'a fresh account has no grant-approval notifications yet');

    const APP_REF = `${provider.name}/${APP}`;
    const g1 = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: newcomer.name, offering_id: offeringSolo, app_id: APP_REF }),
    });
    assert(g1.status === 201, `first grant ${g1.status}: ${JSON.stringify(g1.body?.error)}`);

    let notes = await bell();
    const approved = notes.filter(n => n.type === 'app_member_approved');
    assert(approved.length === 1, `approving rings exactly once, got ${approved.length}: ${JSON.stringify(notes.map(n => n.type))}`);
    assert(approved[0].title.includes(APP.replace('.html', '')), `the message names the app: ${approved[0].title}`);
    assert(/free/i.test(approved[0].body), `and says what changed for them: ${approved[0].body}`);

    // The SAME approval carrying a second listing must not ring again.
    const g2 = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: newcomer.name, offering_id: offeringBrief, app_id: APP_REF }),
    });
    assert(g2.status === 201, `second grant ${g2.status}: ${JSON.stringify(g2.body?.error)}`);
    notes = await bell();
    assert(notes.filter(n => n.type === 'app_member_approved').length === 1,
        `a twelve-listing approval is ONE decision, not twelve bells — got ${notes.filter(n => n.type === 'app_member_approved').length}`);

    // Withdrawing one of two changes the membership; it does not end it, so saying "removed" would lie.
    const partial = await json('/v1/exchange/grants/revoke', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: newcomer.name, offering_id: offeringSolo }),
    });
    assert(partial.status === 200 && partial.body.data.revoked === 1, `partial revoke: ${JSON.stringify(partial.body?.data)}`);
    notes = await bell();
    assert(notes.filter(n => n.type === 'app_member_revoked').length === 0,
        'losing one listing of two is not being removed, and must not say so');

    // Taking the last one ends it, and that rings once.
    const rest = await json('/v1/exchange/grants/revoke', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ app_id: APP_REF, consumer: newcomer.name }),
    });
    assert(rest.status === 200 && rest.body.data.revoked === 1, `final revoke: ${JSON.stringify(rest.body?.data)}`);
    notes = await bell();
    const revoked = notes.filter(n => n.type === 'app_member_revoked');
    assert(revoked.length === 1, `ending the membership rings once, got ${revoked.length}`);
    assert(/list price/i.test(revoked[0].body), `and says what it means for them now: ${revoked[0].body}`);
});

await test('GRANT · the provider is never notified about their own approval', async () => {
    const before = await json('/v1/notifications', { headers: auth(provider.token) });
    const mine = ((before.body.data.notifications as any[]) ?? []).filter(n => n.type?.startsWith('app_member_'));
    assert(mine.length === 0,
        `the person doing the approving already knows; their bell must stay clean, got ${JSON.stringify(mine.map(n => n.title))}`);
});

await test('GRANT · a gift never overwrites a purchase, and withdrawing it returns the buyer to what they bought', async () => {
    // The consumer BOUGHT the solo product earlier in this run. Granting over it must not touch that.
    const cExt = `apptool:${provider.name}/${APP}`;
    const bought = await contract(consumer.token, cExt, 'solo');
    assert(bought && bought.toll_morsels === 8, `the paid contract is in place first: ${JSON.stringify(bought?.toll_morsels)}`);

    const g = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: consumer.name, offering_id: offeringSolo }),
    });
    assert(g.status === 201, `grant over a paying customer ${g.status}: ${JSON.stringify(g.body?.error)}`);

    // While it is live the customer stops being billed — an approval outranks their own contract.
    const cb = await balance(consumer.token);
    assert((await rawInvoke(consumer.token, 'solo')).status === 200, 'the carried call is served');
    assert(await balance(consumer.token) === cb, `a carried customer is not billed — ${cb - await balance(consumer.token)} moved`);

    // Withdraw it: they fall back to the contract they paid for, at the price they agreed, not to nothing.
    await json('/v1/exchange/grants/revoke', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: consumer.name, offering_id: offeringSolo }),
    });
    const after = await contract(consumer.token, cExt, 'solo');
    assert(after && after.toll_morsels === 8, `the purchase survived the gift: ${JSON.stringify(after?.toll_morsels)}`);
    const cb2 = await balance(consumer.token);
    assert((await rawInvoke(consumer.token, 'solo')).status === 200, 'and they are served again, as a customer');
    assert(cb2 - await balance(consumer.token) === 8, `at the price they bought — moved ${cb2 - await balance(consumer.token)}`);
});

await test('GRANT · an approval issued for an app role is withdrawn with that role, in one call', async () => {
    const a = await setupOwner('ra'), b2 = await setupOwner('rb');
    for (const who of [a, b2]) {
        const g = await json('/v1/exchange/grants', {
            method: 'POST', headers: auth(provider.token),
            body: JSON.stringify({ consumer: who.name, offering_id: offeringSolo, reason: { app_id: APP, role: 'analyst' } }),
        });
        assert(g.status === 201, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    }
    assert((await rawInvoke(a.token, 'solo')).status === 200, 'both analysts are served');
    assert((await rawInvoke(b2.token, 'solo')).status === 200, 'both analysts are served');
    const off = await json('/v1/exchange/grants/revoke', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ app_id: APP, role: 'analyst' }),
    });
    assert(off.status === 200 && off.body.data.revoked === 2, `demoting the role withdraws both: ${JSON.stringify(off.body?.data)}`);
    // Neither is carried after it: each pays the 8 morsels of pacing of the free paced product.
    for (const who of [a, b2]) {
        const wb = await balance(who.token);
        const r = await rawInvoke(who.token, 'solo');
        assert(r.status === 200 && await balance(who.token) === wb - 8, `and neither is carried after it: ${r.status}, moved ${wb - await balance(who.token)}`);
    }
});

// The tool's 6 morsels of pacing were its 3.x `price.morsels: 4` and its `tollMorsels: 2`, both pacing
// (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa); the fixture writes them summed. This asserted the old model: toll_morsels 2, and the
// provider credited "the price only, never the burn". Now the contract states 6 morsels of pacing, and
// each part is charged through chargePacing: a share burns, the rake goes to the operator, the rest to
// the provider.
await test('PACING · a paying consumer is charged the 6 morsels of pacing, part burns, the rest reaches the provider', async () => {
    const buyer = await setupOwner('pac');
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: offeringPaced, cap_units: 40 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    assert(acc.body.data.entitlement.toll_morsels === 6, `the contract states its pacing, 6: ${acc.body.data.entitlement.toll_morsels}`);
    const bb = await balance(buyer.token), pb = await balance(provider.token);
    const r = await rawInvoke(buyer.token, 'paced');
    assert(r.status === 200, `paced call ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(bb - await balance(buyer.token) === 6, `the buyer is out the 6 morsels of pacing, moved ${bb - await balance(buyer.token)}`);
    const gained = await balance(provider.token) - pb;
    assert(gained > 0 && gained < 6, `the provider is credited the pacing less its burn and rake: +${gained}`);
    const burnRate = Number((await json('/v1/exchange/info')).body.data?.pacing?.burn_rate ?? 0);
    const burned = (await txns(buyer.token)).filter(t => t.type === 'pacing_burn');
    assert((burnRate === 0 || burned.length > 0) && burned.every(t => Number(t.amount) < 0),
        `and the burn is on the buyer's ledger as a pacing_burn (burn rate ${burnRate})`);
});

await test('PACING · on a GRANT the burn comes out of the PROVIDER, because they carry the whole price', async () => {
    // The decision this records: a grant covers BOTH halves. The morsel is part of what a call costs
    // the consumer, so a "carried" member paying it would still be paying for approved access — and
    // dropping the burn entirely would hand them the one thing a money budget cannot bound, an
    // unthrottled loop against the provider's upstream. So the brake stays on and the provider feels it.
    const guest = await setupOwner('pgr');
    const g = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: guest.name, offering_id: offeringPaced }),
    });
    assert(g.status === 201, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    const gb = await balance(guest.token), pb = await balance(provider.token);
    const r = await rawInvoke(guest.token, 'paced');
    assert(r.status === 200, `the carried call is served: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(await balance(guest.token) === gb, `the guest pays neither half — ${gb - await balance(guest.token)} morsels moved`);
    // The paced tool has one pacing amount, 6 (the 4.0.0 form). The provider carries the call, so the
    // provider pays all 6; with the 3.x split (4 + a 2-morsel toll) it paid the toll part only.
    assert(pb - await balance(provider.token) === 6, `the provider burns the 6-morsel pacing amount, moved ${pb - await balance(provider.token)}`);
    // Under a grant the provider pays the pacing and, with nobody else to credit, all of it burns
    // (chargePacing with no provider). The row was `extension_toll` before the pacing ledger rows.
    const burns = (await txns(provider.token)).filter(t => t.type === 'pacing_burn'
        && String(t.tracking_code ?? t.trackingCode ?? '').includes('granted'));
    assert(burns.length > 0 && burns.every(t => t.amount < 0), 'and it is recorded as a burn on the provider, not as revenue to anyone');
});

// ── ONE RIGHT PER HUMAN, ATTRIBUTED PER CALLER ───────────────────────────────────────────────────
//
// Only the human has a balance: debitBalance resolves every agent to its owner before touching a row.
// A right keyed to the exact caller was therefore out of step with the wallet paying for it, and on
// production one person ended up holding two contracts for one product. The right is the owner's; who
// called is recorded beside it, which is what agents having identities is for.

/** The caller breakdown on a contract, as the consumer's own view reports it. */
async function callersOf(token: string, ext: string, action: string) {
    const c = await contract(token, ext, action);
    return (c?.callers ?? []) as any[];
}

await test('OWNER-KEY · an owner contracts, and their AGENT calls it without a contract of its own', async () => {
    const buyer = await setupOwner('ok1');
    const bot = await setupAgent(buyer, 'okbot');
    const cExt = `apptool:${provider.name}/${APP}`;
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);

    // The agent never accepted anything. Before the key moved to the owner this was a 402.
    const bb = await balance(buyer.token);
    const r = await rawInvoke(bot.token, 'solo');
    assert(r.status === 200, `the owner's agent inherits the owner's contract: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(bb - await balance(buyer.token) === 8, `and the HUMAN is billed, moved ${bb - await balance(buyer.token)}`);

    // One record, not two: the agent's call lands on the owner's meter.
    const c = await contract(buyer.token, cExt, 'solo');
    assert(c.budget.calls === 1, `one right, one meter — got ${c.budget.calls} call(s)`);
});

await test('OWNER-KEY · the breakdown says WHICH principal used it', async () => {
    const buyer = await setupOwner('ok2');
    const bot = await setupAgent(buyer, 'okbot2');
    const cExt = `apptool:${provider.name}/${APP}`;
    await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }) });

    await rawInvoke(bot.token, 'solo');
    await rawInvoke(bot.token, 'solo');
    await rawInvoke(buyer.token, 'solo');

    const rows = await callersOf(buyer.token, cExt, 'solo');
    const agentRow = rows.find(x => x.gaii === bot.gaii);
    const humanRow = rows.find(x => x.gaii === buyer.gaii);
    assert(!!agentRow && agentRow.calls === 2, `the agent's two calls are attributed to it: ${JSON.stringify(rows)}`);
    assert(!!humanRow && humanRow.calls === 1, `and the human's own call to them: ${JSON.stringify(rows)}`);
    const c = await contract(buyer.token, cExt, 'solo');
    assert(rows.reduce((n, x) => n + x.calls, 0) === c.budget.calls,
        `the rows sum to the total (${rows.reduce((n: number, x: any) => n + x.calls, 0)} vs ${c.budget.calls})`);
    assert(agentRow.spent_units === 16 && humanRow.spent_units === 8,
        `and so does the spend: agent ${agentRow.spent_units}, human ${humanRow.spent_units}`);
});

await test('OWNER-KEY · the provider sees the same breakdown under the human who pays', async () => {
    const cons = await json(`/v1/exchange/offerings/${offeringSolo}/consumers`, { headers: auth(provider.token) });
    const rows = cons.body.data.consumers as any[];
    const withFleet = rows.find(r => (r.callers ?? []).some((c: any) => c.gaii.includes('#')));
    assert(!!withFleet, `a provider can see an agent behind a paying customer: ${JSON.stringify(rows.map(r => [r.consumerGaii, (r.callers ?? []).length]))}`);
    assert(withFleet.callers.reduce((n: number, c: any) => n + c.calls, 0) === withFleet.calls,
        'the breakdown sums to the row it sits under');
});

await test('LEDGER · a transaction names who made the call, not only who paid for it', async () => {
    const buyer = await setupOwner('ok3');
    const bot = await setupAgent(buyer, 'okbot3');
    await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }) });
    await rawInvoke(bot.token, 'solo');

    const rows = await txns(buyer.token);
    // A morsel-rail contract is charged as pacing (chargePacing); the row was `extension_pay` before.
    const pay = rows.find(t => t.type === 'pacing_charge');
    assert(!!pay, `the charge is on the ledger: ${JSON.stringify(rows.map(t => t.type))}`);
    // The balance is the human's — that is the whole point of one wallet — but the ledger now says
    // which principal caused the movement, which is what nobody could answer before.
    assert(pay.initiator_gaii === bot.gaii,
        `the agent is named as the initiator, got ${JSON.stringify(pay.initiator_gaii)} (expected ${bot.gaii})`);
});

await test('OWNER-KEY · a GRANT to the human covers their agents too', async () => {
    const guest = await setupOwner('ok4');
    const gbot = await setupAgent(guest, 'okbot4');
    const g = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ consumer: guest.name, offering_id: offeringSolo }),
    });
    assert(g.status === 201, `grant ${g.status}: ${JSON.stringify(g.body?.error)}`);
    const gb = await balance(guest.token);
    const r = await rawInvoke(gbot.token, 'solo');
    assert(r.status === 200, `an approved member's agent is served too: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(await balance(guest.token) === gb, `and still billed nothing, moved ${gb - await balance(guest.token)}`);
});

await test('MERGE · operator-only, and a dry run changes nothing', async () => {
    const denied = await json('/v1/exchange/entitlements/merge', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ dry_run: true }) });
    assert(denied.status === 403, `a non-operator cannot run the migration, got ${denied.status}`);

    const before = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
    const dry = await json('/v1/exchange/entitlements/merge', { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ dry_run: true }) });
    assert(dry.status === 200, `dry run ${dry.status}: ${JSON.stringify(dry.body?.error)}`);
    assert(dry.body.data.dry_run === true, 'it reports itself as a dry run');
    assert(typeof dry.body.data.scanned === 'number' && dry.body.data.scanned > 0, `it scanned something: ${dry.body.data.scanned}`);
    const after = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
    assert(sameJson(before.body.data, after.body.data), 'and wrote nothing');
});

// ── ONE CHOKEPOINT ───────────────────────────────────────────────────────────────────────────────
//
// Owner-free used to be implemented in three doors and missing from a fourth, so the answer to "is
// this call free?" depended on which door you knocked on. It is one function now, and these are the
// two ends of it: the door that had the rule, and the door that did not.

await test('CHOKEPOINT · an owner is never charged for their OWN app-tool, contract or no contract', async () => {
    // The provider buys their own product. Nothing stops them, and on production three listings had
    // exactly this. The app-tool door then charged them, because it settled whenever a contract
    // existed and never asked whose capability it was — so the owner paid the platform rake to
    // themselves. The raw door had the rule; this one did not.
    const acc = await json('/v1/exchange/entitlements', {
        method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }),
    });
    assert(acc.status === 201, `the provider can hold a contract against themselves: ${acc.status}`);

    const pb = await balance(provider.token);
    const viaTool = await toolInvoke(provider.token, 'solo');
    assert(viaTool.status === 200, `app-tool door: ${viaTool.status} ${JSON.stringify(viaTool.body?.error)}`);
    const viaRaw = await rawInvoke(provider.token, 'solo');
    assert(viaRaw.status === 200, `raw door: ${viaRaw.status} ${JSON.stringify(viaRaw.body?.error)}`);
    const viaMcp = parse(await captureTools(provider.gaii, provider.token)['aimeat_app_tool_invoke']({ owner: provider.name, app: APP, tool: 'solo', input: { q: 'hi' } }));
    assert(!viaMcp.error, `MCP door: ${viaMcp.error}`);

    assert(await balance(provider.token) === pb,
        `no door bills an owner for their own capability — ${pb - await balance(provider.token)} morsels moved across three`);
    // And the meter does not advance either: a free call is not a metered one.
    const c = await contract(provider.token, `apptool:${provider.name}/${APP}`, 'solo');
    assert(c.budget.calls === 0, `their own calls are not metered against their own contract, got ${c.budget.calls}`);
});

await test('CHOKEPOINT · every door refuses the same way when a ceiling is hit', async () => {
    // One decision function means one answer. Previously each door rendered its own, and the MCP twin
    // had to fabricate an Express response to read what the HTTP one would have said.
    const capped = await setupOwner('cp1');
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(capped.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 8 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    assert((await rawInvoke(capped.token, 'solo')).status === 200, 'the one call the cap allows');

    const raw = await rawInvoke(capped.token, 'solo');
    const tool = await toolInvoke(capped.token, 'solo');
    const mcp = parse(await captureTools(capped.gaii, capped.token)['aimeat_app_tool_invoke']({ owner: provider.name, app: APP, tool: 'solo', input: { q: 'hi' } }));
    assert(raw.status === 402, `raw refuses: ${raw.status}`);
    assert(tool.status === 402, `app-tool refuses: ${tool.status}`);
    assert(!!mcp.error, `MCP refuses: ${JSON.stringify(mcp.data ?? null).slice(0, 160)}`);
    // The point is not WHICH code it is, it is that one decision produced all three. Assert the
    // agreement rather than the wording, or the test pins today's phrasing instead of the invariant.
    const code = raw.body?.error?.code as string;
    assert(tool.body?.error?.code === code,
        `the app-tool door gives the same code: ${tool.body?.error?.code} vs ${code}`);
    assert(mcp.error.startsWith(code),
        `and so does MCP, from the same function: ${JSON.stringify(mcp.error).slice(0, 160)} vs ${code}`);
});

await test('APP CAP · a ceiling on what an app may spend of your money holds, and clears', async () => {
    // The permission answers whether; this answers how much. A yes with no number is a blank cheque.
    const APP_FILE = `cap-probe-${Date.now()}.html`;
    await json('/v1/apps', {
        method: 'POST', headers: auth(consumer.token),
        body: JSON.stringify({
            filename: APP_FILE, content: Buffer.from('<!DOCTYPE html><html><body>probe</body></html>').toString('base64'),
            name: 'Cap Probe', description: 'money audit probe', category: 'utility',
        }),
    });
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const REDIRECT = 'http://localhost:9/cb';
    const q = new URLSearchParams({
        app: `${consumer.name}/${APP_FILE}`, response_type: 'code', scope: 'memory:read contract:spend ext:invoke',
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ request_id: rid }) });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }) });
    const appToken = tok.body.data.access_token as string;
    const grantId = tok.body.data.grant_id as string;
    assert(!!appToken && !!grantId, `grant issued: ${JSON.stringify(tok.body?.error)}`);

    // A ceiling of 8 covers exactly one call at this price.
    const cap = await json(`/v1/app-grants/${grantId}/spend-cap`, { method: 'PATCH', headers: auth(consumer.token), body: JSON.stringify({ cap_morsels: 8 }) });
    assert(cap.status === 200 && cap.body.data.cap_morsels === 8, `cap set: ${cap.status} ${JSON.stringify(cap.body?.data ?? cap.body?.error)}`);

    // The owner has to be able to SEE it, or the limit is a setting with no dial. Profile > Access
    // renders the control from exactly these three fields.
    const listed = await json('/v1/app-grants', { headers: auth(consumer.token) });
    const row = (listed.body.data.grants as any[]).find(g => g.grant_id === grantId);
    assert(row?.can_spend === true, `the list says this app may spend: ${JSON.stringify(row?.can_spend)}`);
    assert(row?.spend_cap_morsels === 8, `and what its ceiling is: ${JSON.stringify(row?.spend_cap_morsels)}`);
    assert(typeof row?.spent_morsels === 'number', `and how much of it is gone: ${JSON.stringify(row?.spent_morsels)}`);

    const call = () => json(`/v1/ext/${EXT}/solo`, { method: 'POST', headers: auth(appToken), body: JSON.stringify({ q: 'hi' }) });
    assert((await call()).status === 200, 'the call the ceiling allows');
    const cb = await balance(consumer.token);
    const blocked = await call();
    assert(blocked.status === 402 && blocked.body?.error?.code === 'APP_SPEND_CAP',
        `past the ceiling it is refused by NAME: ${blocked.status} ${JSON.stringify(blocked.body?.error)}`);
    assert(await balance(consumer.token) === cb, 'and a refused call moves no money');

    // Only this app is stopped — the human is not.
    assert((await rawInvoke(consumer.token, 'solo')).status === 200, 'the owner themselves is unaffected by an app\'s ceiling');

    // Clearing the counter lets it continue, without touching any other permission.
    const reset = await json(`/v1/app-grants/${grantId}/spend-cap`, { method: 'PATCH', headers: auth(consumer.token), body: JSON.stringify({ reset: true }) });
    assert(reset.status === 200 && reset.body.data.spent_morsels === 0, `counter cleared: ${JSON.stringify(reset.body?.data)}`);
    assert((await call()).status === 200, 'and the app may spend again');

    // WHO MAY MOVE THE DIAL. Every PATCH above is the human's own token, so the door that sets the
    // ceiling was never asked about the credential the ceiling exists to bound. Delete
    // requireRole('owner') from PATCH /v1/app-grants/:grantId/spend-cap and the app raises its own
    // cap — or POSTs {reset:true} after every APP_SPEND_CAP refusal — because it already holds
    // contract:spend and `grant.owner === req.auth.owner` is TRUE for an app grant: that field
    // carries the human's account name on every principal, which is invariant 11.
    await json(`/v1/app-grants/${grantId}/spend-cap`, { method: 'PATCH', headers: auth(consumer.token), body: JSON.stringify({ cap_morsels: 8, reset: true }) });
    await call();                                    // spend the one call the ceiling allows
    assert((await call()).body?.error?.code === 'APP_SPEND_CAP', 'the ceiling is biting again');

    const selfRaise = await json(`/v1/app-grants/${grantId}/spend-cap`, {
        method: 'PATCH', headers: auth(appToken), body: JSON.stringify({ cap_morsels: 100000 }),
    });
    assert(selfRaise.status === 403,
        `the app raised its own ceiling: ${selfRaise.status} ${JSON.stringify(selfRaise.body?.data ?? selfRaise.body?.error)}`);
    const selfReset = await json(`/v1/app-grants/${grantId}/spend-cap`, {
        method: 'PATCH', headers: auth(appToken), body: JSON.stringify({ reset: true }),
    });
    assert(selfReset.status === 403, `the app cleared its own counter: ${selfReset.status}`);

    // A second human is not the owner of this grant and must not find it at all.
    const stranger = await setupOwner('capx');
    const theirs = await json(`/v1/app-grants/${grantId}/spend-cap`, {
        method: 'PATCH', headers: auth(stranger.token), body: JSON.stringify({ cap_morsels: 100000 }),
    });
    assert(theirs.status === 404, `another owner reached this grant: ${theirs.status}`);

    // And after all of that the ceiling is still where the human left it.
    const still = await call();
    assert(still.status === 402 && still.body?.error?.code === 'APP_SPEND_CAP',
        `the ceiling survived the attempts to move it: ${still.status} ${JSON.stringify(still.body?.error)}`);
});

await test('LOCKED INPUT · a tool can fix a parameter the caller cannot talk their way past', async () => {
    // One capability serves several products, told apart by a field the caller sends. On production
    // `search` (0.01 EUR) and `budget-leads` (0.05 EUR) both bind one action and differ only by a
    // `category` the manifest asks the CALLER to set — so the cheap contract could fetch the expensive
    // product. The price gate cannot see it: it charges correctly and the extension decides what
    // comes back. Pinning the field is what makes two products two calls.
    const buyer = await setupOwner('lock');
    const off = await json('/v1/exchange/offerings', { headers: auth(buyer.token) });
    const o = (off.body.data.offerings as any[]).find(x => x.providerOwner === provider.name && x.action === 'pinned');
    assert(!!o, 'the pinned tool is listed');
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: o.offeringId, cap_units: 50 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);

    // The caller sends their own value for the pinned field. The tool's wins.
    const r = await json(`/v1/apps/${encodeURIComponent(provider.name)}/${encodeURIComponent(APP)}/webmcp/tools/pinned`,
        { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ input: { q: 'caller-tried-this' } }) });
    assert(r.status === 200, `pinned tool invokes: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.result.echo.q === 'locked-by-the-tool',
        `the tool's own value survives the caller's: ${JSON.stringify(r.body.data.result.echo)}`);

    // And a tool that pins nothing still passes the caller's input straight through.
    const free = await json(`/v1/apps/${encodeURIComponent(provider.name)}/${encodeURIComponent(APP)}/webmcp/tools/open`,
        { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ input: { q: 'callers-own' } }) });
    assert(free.status === 200 && free.body.data.result.echo.q === 'callers-own',
        `an unpinned tool is unchanged: ${JSON.stringify(free.body?.data?.result?.echo ?? free.body?.error)}`);
});

// ── THE SUPPLY CHAIN ─────────────────────────────────────────────────────────────────────────────
//
// The thing the whole market was built for: an app needs data it cannot produce, buys it from whoever
// can, and sells the result onward. Three parties, two contracts, and neither end knows about the
// other's. Until now the middle was impossible — an app's calls spend whoever is USING it, so it
// could buy nothing on its own account.

await test('CHAIN · a reseller buys from a supplier on ITS OWN account, and its user never pays the supplier', async () => {
    // RESELLER: a second owner with an extension that, inside its action, buys the provider's tool.
    const reseller = await setupOwner('resell');
    const RESELL_EXT = `rext${Date.now()}`;
    const RESELL_APP = `reseller-${Date.now()}.html`;
    const inst = await json('/v1/extensions', {
        method: 'POST', headers: auth(reseller.token),
        body: JSON.stringify({
            manifest: JSON.stringify({
                metadata: { name: RESELL_EXT, version: '1.0.0', description: 'buys upstream', author: 'e2e' },
                actions: [{ id: 'compose', method: 'POST', path: '/compose', script: 'compose' }],
                config: { public_access: { default: true } },
                limits: { timeout_ms: 8000, max_api_calls: 2 },
            }, null, 2),
            scripts: {
                // The whole point: the extension buys, on its owner's account, and adds its own step.
                compose: `export default async function(ctx, input){
                    const bought = await ctx.buy(${JSON.stringify(`${'$'}{PROVIDER}/${'$'}{APP_ID}`)}, 'solo', { q: input.q });
                    if (!bought.ok) return { ok: false, why: bought.code };
                    return { ok: true, upstream: bought.result, refined: 'refined:' + input.q, cost: bought.charged };
                }`.replace('${PROVIDER}', provider.name).replace('${APP_ID}', APP),
            },
        }),
    });
    assert(inst.status === 201 || inst.status === 200, `reseller ext install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    assert((await json(`/v1/extensions/${RESELL_EXT}/activate`, { method: 'POST', headers: auth(reseller.token) })).status === 200, 'activate');
    assert((await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(operator.token) })).status === 200, 'aggregate');

    // The reseller sells its own tool at its own price — 20 morsels, well over what it pays upstream.
    const put = await json('/v1/memory', {
        method: 'POST', headers: auth(reseller.token),
        body: JSON.stringify({
            key: `apps.${RESELL_APP}.tools`, visibility: 'public',
            value: { version: 1, tools: [{
                name: 'refine', description: 'Refines what it buys upstream', action_id: `ext:${RESELL_EXT}:compose`,
                inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, usageTerms: TERMS,
                tollMorsels: 20, exchange: true,
            }] },
        }),
    });
    assert(put.status === 201 || put.status === 200, `reseller manifest ${put.status}`);

    // Without a contract upstream, the reseller cannot deliver — and says so rather than serving junk.
    const enduser = await setupOwner('endu');
    const offs = await json('/v1/exchange/offerings', { headers: auth(enduser.token) });
    const refineOff = (offs.body.data.offerings as any[]).find(o => o.providerOwner === reseller.name && o.action === 'refine');
    assert(!!refineOff, 'the reseller listing exists');
    const buy = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(enduser.token), body: JSON.stringify({ offering_id: refineOff.offeringId, cap_units: 200 }) });
    assert(buy.status === 201, `end user contracts the RESELLER: ${buy.status} ${JSON.stringify(buy.body?.error)}`);

    const dry = await json(`/v1/apps/${encodeURIComponent(reseller.name)}/${encodeURIComponent(RESELL_APP)}/webmcp/tools/refine`,
        { method: 'POST', headers: auth(enduser.token), body: JSON.stringify({ input: { q: 'hello' } }) });
    assert(dry.status === 200 && dry.body.data.result.ok === false && dry.body.data.result.why === 'NO_CONTRACT',
        `with no upstream contract the reseller reports it: ${JSON.stringify(dry.body?.data?.result ?? dry.body?.error)}`);

    // Now the RESELLER takes its own contract with the supplier. The end user is not party to it.
    const supplierOff = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(reseller.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 200 }) });
    assert(supplierOff.status === 201, `reseller contracts the supplier: ${supplierOff.status} ${JSON.stringify(supplierOff.body?.error)}`);

    const uBefore = await balance(enduser.token);
    const rBefore = await balance(reseller.token);
    const pBefore = await balance(provider.token);

    const r = await json(`/v1/apps/${encodeURIComponent(reseller.name)}/${encodeURIComponent(RESELL_APP)}/webmcp/tools/refine`,
        { method: 'POST', headers: auth(enduser.token), body: JSON.stringify({ input: { q: 'hello' } }) });
    assert(r.status === 200, `the chained call succeeds: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(r.body.data.result.ok === true, `and delivers: ${JSON.stringify(r.body.data.result)}`);
    assert(r.body.data.result.refined === 'refined:hello', 'the reseller added its own step');
    assert(!!r.body.data.result.upstream, 'on top of what it bought');

    // The money: the user paid 20 to the reseller, the reseller paid 8 to the supplier.
    const uPaid = uBefore - await balance(enduser.token);
    const pGained = await balance(provider.token) - pBefore;
    assert(uPaid === 20, `the end user pays the RESELLER's price and nothing else: moved ${uPaid}`);
    assert(pGained > 0, `the supplier is paid: +${pGained}`);
    assert(r.body.data.result.cost === 8, `and it cost the reseller the supplier's price: ${r.body.data.result.cost}`);
    // Net: +20 in, −8 out, minus the platform's cut on each. The margin is the reseller's.
    const rNet = await balance(reseller.token) - rBefore;
    assert(rNet > 0 && rNet < 20, `the reseller keeps a margin, not the whole price: ${rNet}`);

    // And the end user has no contract with the supplier, nor any way to know one was used.
    const theirs = await json('/v1/exchange/entitlements', { headers: auth(enduser.token) });
    const upstream = (theirs.body.data.entitlements as any[]).find(e => e.provider === provider.gaii);
    assert(!upstream, `the end user holds nothing against the supplier: ${JSON.stringify(theirs.body.data.entitlements.map((e: any) => e.provider))}`);

    // The supplier sees the RESELLER's extension as the buyer, named — not the end user.
    const cons = await json(`/v1/exchange/offerings/${offeringSolo}/consumers`, { headers: auth(provider.token) });
    const row = (cons.body.data.consumers as any[]).find(c => c.consumerGaii.includes(reseller.name));
    assert(!!row, `the supplier's customer is the reseller: ${JSON.stringify((cons.body.data.consumers as any[]).map(c => c.consumerGaii))}`);
    assert((row.callers ?? []).some((c: any) => String(c.gaii).startsWith('eco:')),
        `and the buying capability is named: ${JSON.stringify(row.callers)}`);

    // The supplier's action runs for the BUYER, which is the reseller's extension on the reseller's
    // account, the identity the purchase settled on. It ran as the end user, with the end user's
    // wallet, files and namespace, although the end user never chose the supplier (secaudit
    // 2026-10, ext-purchase:buy-forwards-outer-caller-bearer). The provider's `work` script reports
    // ctx.caller.owner.
    assert(r.body.data.result.upstream.caller === reseller.name,
        `the supplier's action runs for the reseller, not for the end user: it saw ${JSON.stringify(r.body.data.result.upstream.caller)} `
        + `(reseller ${reseller.name}, end user ${enduser.name})`);
});

await test('MERGE · a right stored under the OLD key is folded in, deleted, and never counted twice', async () => {
    // The real shape, not a no-op. Before rights keyed on the owner, an agent's contract lived at a
    // hash of its own GAII. That key cannot be recomputed from the record any more — which is exactly
    // how the first version of this migration failed on production: it recomputed the key, got the
    // survivor's own, deleted nothing, and left the source behind so its 118 calls were counted twice
    // in the provider's totals. A second run would have folded them in again and read back 236.
    const { entitlementKey } = await import('../src/services/metered/entitlements.js');
    const { createHash } = await import('node:crypto');
    const person = await setupOwner('mrg');
    const bot = await setupAgent(person, 'mrgbot');
    const cExt = `apptool:${provider.name}/${APP}`;

    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }) });
    assert(acc.status === 201, `contract ${acc.status}`);
    await rawInvoke(person.token, 'solo');
    const owned = await contract(person.token, cExt, 'solo');
    assert(owned.budget.calls === 1, `the owner-keyed right has one call: ${owned.budget.calls}`);

    // Write a second right the way the OLD scheme did: keyed on the agent's exact GAII.
    const legacyKey = 'entitlement.' + createHash('sha256').update(`${bot.gaii}|${cExt}|solo`).digest('hex').slice(0, 32);
    assert(legacyKey !== entitlementKey(bot.gaii, cExt, 'solo'),
        'the old key is one the current scheme cannot produce — that is the whole problem');
    const now = new Date().toISOString();
    await storage.setMemory({
        key: legacyKey, ownerGaii: 'metered-entitlement',
        value: { ...JSON.parse(JSON.stringify(owned)), entitlementId: 'legacy-' + Date.now(), consumerGaii: bot.gaii,
            ext: cExt, action: 'solo', capabilityLabel: `${APP}/solo`, unit: 'morsels', pricePerCall: 8,
            currency: null, pricing: { model: 'per_call' }, providerGhii: provider.gaii, contractRef: 'legacy',
            budget: { capUnits: 400, spentUnits: 24, calls: 3 }, rakePercent: null, state: 'active',
            createdAt: '2026-07-01T00:00:00.000Z', createdBy: person.name, updatedAt: now, callers: undefined },
        visibility: 'private', tags: ['metered-entitlement'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    } as never);

    const run = await json('/v1/exchange/entitlements/merge', { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ dry_run: false }) });
    assert(run.status === 200, `merge ${run.status}: ${JSON.stringify(run.body?.error)}`);

    const after = await contract(person.token, cExt, 'solo');
    assert(after.budget.calls === 4, `the legacy 3 calls joined the owner's 1: ${after.budget.calls}`);
    assert(after.budget.spent_units === owned.budget.spent_units + 24, `and its spend: ${after.budget.spent_units}`);

    // The stale row is GONE — not merely ignored. While it survived, the provider's totals counted it.
    const stale = await storage.getMemory('metered-entitlement', legacyKey);
    assert(!stale, 'the source row was deleted, at the key it was actually stored under');

    // And a second run changes nothing. This is the assertion the first version passed by testing a
    // node that had nothing to merge.
    const again = await json('/v1/exchange/entitlements/merge', { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ dry_run: false }) });
    assert(again.status === 200, `second run ${again.status}`);
    const third = await contract(person.token, cExt, 'solo');
    assert(third.budget.calls === 4, `re-running does not count the same calls again: ${third.budget.calls}`);
    assert(third.budget.spent_units === after.budget.spent_units, `nor the same spend: ${third.budget.spent_units}`);
});

await test('MERGE · a survivor that still has its source beside it is repaired, not doubled', async () => {
    // Exactly the state production was left in: the survivor already carries the absorbed history in
    // its caller breakdown, and the stale row is still there. Folding it in again would inflate a real
    // customer's meter, so the fold is skipped and only the removal happens.
    const { createHash } = await import('node:crypto');
    const person = await setupOwner('mrp');
    const bot = await setupAgent(person, 'mrpbot');
    const cExt = `apptool:${provider.name}/${APP}`;
    await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }) });
    await rawInvoke(bot.token, 'solo');

    const survivor = await contract(person.token, cExt, 'solo');
    const botRow = (survivor.callers as any[]).find(c => c.gaii === bot.gaii);
    assert(botRow && botRow.calls === 1, `the survivor credits the agent: ${JSON.stringify(survivor.callers)}`);

    // The stale source, carrying the SAME history the survivor already counted.
    const legacyKey = 'entitlement.' + createHash('sha256').update(`${bot.gaii}|${cExt}|solo|legacy`).digest('hex').slice(0, 32);
    const now = new Date().toISOString();
    await storage.setMemory({
        key: legacyKey, ownerGaii: 'metered-entitlement',
        value: { ...JSON.parse(JSON.stringify(survivor)), entitlementId: 'dup-' + Date.now(), consumerGaii: bot.gaii,
            ext: cExt, action: 'solo', unit: 'morsels', pricePerCall: 8, currency: null, pricing: { model: 'per_call' },
            providerGhii: provider.gaii, contractRef: 'dup', capabilityLabel: `${APP}/solo`,
            budget: { capUnits: 400, spentUnits: 8, calls: 1 }, rakePercent: null, state: 'active',
            // LATER than the survivor on purpose. A survivor from an earlier run inherits the OLDEST
            // creation date of everything it absorbed, so on production the stale source was the
            // "newest" record — and a repair that trusts the date reads the empty one as canonical and
            // folds the already-counted history in again. Dating this backwards would test a shape
            // that cannot occur.
            createdAt: '2026-12-31T00:00:00.000Z', createdBy: person.name, updatedAt: now, callers: undefined },
        visibility: 'private', tags: ['metered-entitlement'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    } as never);

    await json('/v1/exchange/entitlements/merge', { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ dry_run: false }) });

    const after = await contract(person.token, cExt, 'solo');
    assert(after.budget.calls === survivor.budget.calls,
        `history already in the survivor is not added a second time: ${survivor.budget.calls} → ${after.budget.calls}`);
    assert(!(await storage.getMemory('metered-entitlement', legacyKey)), 'and the duplicate row is removed');
});

await test('APP GRANT · a grant given BEFORE the permission existed keeps working', async () => {
    // Shipped without this, and it broke a live app mid-use: the owner had approved it under rules
    // that had no such question, and the first they learned of the new one was a 403 in their browser.
    // A permission invented today cannot reach backwards and cancel consent properly given yesterday.
    const { authoriseMeteredCall } = await import('../src/services/metered/access.js');
    const person = await setupOwner('gfa');
    await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ offering_id: offeringSolo, cap_units: 400 }) });

    const base = {
        app: `${person.name}/legacy.html`, appName: 'Legacy', appOrigin: 'https://x.test',
        owner: person.name, gaii: person.gaii, scopes: ['memory:read'],
        refreshTokenHash: null, lastUsedAt: null, revoked: false,
    };
    // The state every grant on the node was in when the permission shipped.
    await storage.createAppGrant({ ...base, grantId: `gf-old-${Date.now()}`, createdAt: '2026-07-01T00:00:00.000Z' } as never);
    // And one given after it, which had the chance to ask and did not.
    await storage.createAppGrant({ ...base, app: `${person.name}/fresh.html`, grantId: `gf-new-${Date.now()}`, createdAt: new Date().toISOString() } as never);
    const grants = await storage.listAppGrantsByOwner(person.name);
    const oldId = grants.find(g => g.createdAt.startsWith('2026-07-01'))!.grantId;
    const newId = grants.find(g => !g.createdAt.startsWith('2026-07-01'))!.grantId;

    const ask = (appGrantId: string) => authoriseMeteredCall({
        config, storage, caller: person.gaii,
        product: { ext: `apptool:${provider.name}/${APP}`, action: 'solo', label: 'probe', providerOwner: provider.name },
        session: { roles: ['app'], scopes: ['memory:read'], appGrantId },
    });

    assert((await ask(oldId)).kind !== 'scope_required', 'a grant from before the rule is not refused by it');
    assert((await ask(newId)).kind === 'scope_required', 'but a grant given after it still has to ask');
});

await test('APP GRANT · an app can be given the right to hand out its owner\'s capability', async () => {
    // A membership gate that approves someone and cannot open the door for them is decoration. The
    // app IS the owner's admin surface, so it must be able to issue the grant its approval promises —
    // but it runs on an app grant, which gets no owner bypass, so the permission has to be askable.
    // It was not: `exchange:grant` was enforced on the route and absent from the vocabulary an app
    // may request, so every such wiring would have met a 403 with no way to fix it.
    const cat = await json('/v1/app-grants/scopes');
    const offered = (cat.body.data.scopes as any[]).map(s2 => s2.scope);
    assert(offered.includes('exchange:grant'), `an app can ask for it: ${JSON.stringify(offered.filter((x: string) => x.startsWith('exchange') || x.startsWith('contract')))}`);
    assert(offered.includes('contract:spend'), 'and for the permission to spend');
    // Neither is a default. Giving away revenue and spending money are not things an app gets by
    // saying nothing.
    const defaults = (cat.body.data.scopes as any[]).filter(s2 => s2.default).map(s2 => s2.scope);
    assert(!defaults.includes('exchange:grant') && !defaults.includes('contract:spend'),
        `neither is granted by default: ${JSON.stringify(defaults)}`);
});

/** An app grant of the provider's, carrying exactly the scopes asked for. */
async function appGrantFor(person: { name: string; token: string }, scopes: string, file: string) {
    await json('/v1/apps', {
        method: 'POST', headers: auth(person.token),
        body: JSON.stringify({
            filename: file, content: Buffer.from('<!DOCTYPE html><html><body>grantprobe</body></html>').toString('base64'),
            name: 'Grant Probe', description: 'money audit probe', category: 'utility',
        }),
    });
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const REDIRECT = 'http://localhost:9/cb';
    const q = new URLSearchParams({
        app: `${person.name}/${file}`, response_type: 'code', scope: scopes,
        redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
    const rid = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const con = await json('/v1/app-grants/authorize-consent', { method: 'POST', headers: auth(person.token), body: JSON.stringify({ request_id: rid }) });
    const code = new URL(con.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }) });
    assert(!!tok.body.data?.access_token, `app grant for [${scopes}]: ${JSON.stringify(tok.body?.error)}`);
    return tok.body.data.access_token as string;
}

await test('APP GRANT · exchange:grant is ENFORCED on the door, not only offered in the catalogue', async () => {
    // The test above proves the word is askable. Nothing proved it is required: every grant in this
    // file is issued and revoked with the provider's OWNER session, and an owner session bypasses
    // requireScope. So `requireScope('exchange:grant')` could be deleted from POST
    // /v1/exchange/grants and /grants/revoke and all sixty assertions here would still pass, while an
    // app or agent holding nothing but memory:read hands out — or withdraws — its owner's 8-morsel
    // product for free. Giving away revenue is the one act this word exists for.
    const beneficiary = await setupOwner('gben');

    const withoutTheWord = await appGrantFor(provider, 'memory:read', `grant-probe-a-${Date.now()}.html`);
    const refused = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(withoutTheWord),
        body: JSON.stringify({ consumer: beneficiary.name, offering_id: offeringSolo, cap_carried_units: 50 }),
    });
    assert(refused.status === 403 && refused.body?.error?.code === 'SCOPE_DENIED',
        `an app without the word gave away its owner's product: ${refused.status} ${JSON.stringify(refused.body?.error ?? refused.body?.data)}`);
    const revokeRefused = await json('/v1/exchange/grants/revoke', {
        method: 'POST', headers: auth(withoutTheWord),
        body: JSON.stringify({ consumer: beneficiary.name, offering_id: offeringSolo }),
    });
    assert(revokeRefused.status === 403, `and it withdrew one: ${revokeRefused.status}`);

    // The positive control: with the word ticked, the same app does the same thing. A refusal that
    // refuses everybody is not a permission, it is an outage.
    const withTheWord = await appGrantFor(provider, 'memory:read exchange:grant', `grant-probe-b-${Date.now()}.html`);
    const issued = await json('/v1/exchange/grants', {
        method: 'POST', headers: auth(withTheWord),
        body: JSON.stringify({ consumer: beneficiary.name, offering_id: offeringSolo, cap_carried_units: 50 }),
    });
    assert(issued.status === 201, `the app that WAS given the word could not use it: ${issued.status} ${JSON.stringify(issued.body?.error)}`);

    // And the grant is real: the beneficiary calls the provider's product without paying for it.
    const before = await balance(beneficiary.token);
    const call = await json(`/v1/ext/${EXT}/solo`, { method: 'POST', headers: auth(beneficiary.token), body: JSON.stringify({ q: 'hi' }) });
    assert(call.status === 200, `the granted call is served: ${call.status} ${JSON.stringify(call.body?.error)}`);
    assert(await balance(beneficiary.token) === before, 'and a granted call costs the beneficiary nothing');
});

await test('LINEAGE · the consumer list of a listing is the PROVIDER\'s, and nobody else\'s', async () => {
    // Read only with provider.token anywhere in this file, though six owners are in hand. Delete
    // `|| o.providerOwner !== req.auth!.owner` from routes/exchange-market.ts and any signed-in owner
    // reads who holds a contract against any listing: their GAIIs, their agent breakdown, settled and
    // carried units.
    const mine = await json(`/v1/exchange/offerings/${offeringSolo}/consumers`, { headers: auth(provider.token) });
    assert(mine.status === 200, `the provider reads their own lineage: ${mine.status}`);
    const theirs = await json(`/v1/exchange/offerings/${offeringSolo}/consumers`, { headers: auth(consumer.token) });
    assert(theirs.status === 404, `another owner read the provider's consumer list: ${theirs.status}`);
});

// ── A contracted call to a tool that cannot run is refused before it is charged ──────────────────
// The binding was resolved after the settle: a capability that is missing kept the charge, and one
// the app's owner does not own was charged and refunded (secaudit 2026-10-31 inv-05).
const APP_BROKEN = `moneyaudit-broken-${Date.now()}.html`;
let offeringGone = '';
let offeringBorrowed = '';

await test('Setup: a priced manifest whose tools bind a missing capability and another owner\'s', async () => {
    const borrowedId = `ma-borrowed-${Date.now()}`;
    const cap = await json('/v1/capabilities', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({
        id: borrowedId, name: 'Consumer capability', summary: 'owned by the consumer', visibility: 'private',
        source: { type: 'manual', ref: 'manual', version: '1.0.0' }, callable: true,
    }) });
    assert(cap.status === 201, `capability ${cap.status}: ${JSON.stringify(cap.body?.error)}`);
    const base = { inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, usageTerms: TERMS, tollMorsels: 4, exchange: true };
    const put = await json('/v1/memory', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
        key: `apps.${APP_BROKEN}.tools`, visibility: 'public', value: { version: 1, tools: [
            { ...base, name: 'gone', description: 'Bound to an action nobody installed', action_id: `ext:${EXT}:nosuch` },
            { ...base, name: 'borrowed', description: 'Bound to the consumer\'s capability', action_id: borrowedId },
        ] } }) });
    // A new key: POST /v1/memory answers 201 for a record it creates.
    assert(put.status === 201, `manifest ${put.status}: ${JSON.stringify(put.body?.error)}`);
    const offs = await json('/v1/exchange/offerings', { headers: auth(consumer.token) });
    const listed = (offs.body.data.offerings as any[]).filter(o => o.providerOwner === provider.name && o.ext === `apptool:${provider.name}/${APP_BROKEN}`);
    offeringGone = listed.find(o => o.action === 'gone')?.offeringId ?? '';
    offeringBorrowed = listed.find(o => o.action === 'borrowed')?.offeringId ?? '';
    assert(!!offeringGone && !!offeringBorrowed, `both tools are listed: ${JSON.stringify(listed.map(o => o.action))}`);
    for (const id of [offeringGone, offeringBorrowed]) {
        const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ offering_id: id, cap_units: 100 }) });
        assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
    }
});

await test('BROKEN BINDING · a contracted call to a missing or borrowed capability costs nothing, on both doors', async () => {
    const cExt = `apptool:${provider.name}/${APP_BROKEN}`;
    const mcp = captureTools(consumer.gaii, consumer.token)['aimeat_app_tool_invoke'];
    for (const [tool, code] of [['gone', 'CAPABILITY_NOT_FOUND'], ['borrowed', 'CAPABILITY_NOT_OWNED_BY_APP']] as const) {
        const cb = await balance(consumer.token);
        const before = await contract(consumer.token, cExt, tool);
        const r = await json(`/v1/apps/${encodeURIComponent(provider.name)}/${encodeURIComponent(APP_BROKEN)}/webmcp/tools/${tool}`,
            { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ input: { q: 'hi' } }) });
        assert(r.body?.error?.code === code, `REST ${tool}: expected ${code}, got ${r.status} ${JSON.stringify(r.body?.error)}`);
        const m = parse(await mcp({ owner: provider.name, app: APP_BROKEN, tool, input: { q: 'hi' } }));
        assert(String(m.error ?? '').startsWith(`${code}:`), `MCP ${tool}: expected ${code}, got ${JSON.stringify(m)}`);
        const after = await contract(consumer.token, cExt, tool);
        assert(await balance(consumer.token) === cb, `REST + MCP ${tool}: the consumer was charged ${cb - await balance(consumer.token)} morsels`);
        assert(after.budget.calls === before.budget.calls && after.budget.spent_units === before.budget.spent_units,
            `REST + MCP ${tool}: the contract meter moved by ${after.budget.calls - before.budget.calls} calls, ${after.budget.spent_units - before.budget.spent_units} units`);
    }
});

// ── LOCKED INPUT on the raw route (2026-12-16) ──────────────────────────────────────────────────
// Two money products on one action, told apart by a fixed field. The raw route settled the contract
// the caller held and ran the caller's own input, so the cheap contract bought the dear product's
// answer (appdev pitfall paid-action-needs-its-own-price, reproduced on a sandbox). Last in the file:
// it sells `freebie`, which the APP GRANT tests above read as sold by nobody.
const APP_TIER = `moneytier-${Date.now()}.html`;
const echoOf = (r: { body: any }): any => r.body?.data?.result?.echo ?? r.body?.data?.echo;

await test('LOCKED INPUT · a contract on the cheap product runs the raw action with that product\'s fixed input', async () => {
    const base = { action_id: `ext:${EXT}:freebie`, inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, usageTerms: TERMS, exchange: true };
    const tools = [
        { ...base, name: 'basic', description: 'Basic tier', priceMoney: { amount: 10000, currency: 'EUR' }, lockedInput: { q: 'basic' } },
        { ...base, name: 'premium', description: 'Premium tier', priceMoney: { amount: 500000, currency: 'EUR' }, lockedInput: { q: 'premium' } },
    ];
    const put = await json('/v1/memory', { method: 'POST', headers: auth(provider.token),
        body: JSON.stringify({ key: `apps.${APP_TIER}.tools`, visibility: 'public', value: { version: 1, tools } }) });
    assert(put.status === 201 || put.status === 200, `manifest ${put.status}: ${JSON.stringify(put.body?.error)}`);

    const buyer = await setupOwner('tier');
    const off = await json('/v1/exchange/offerings', { headers: auth(buyer.token) });
    const basic = (off.body.data.offerings as any[]).find(o => o.providerOwner === provider.name && o.action === 'basic');
    assert(!!basic, `the basic tier is listed: ${JSON.stringify((off.body.data.offerings as any[]).filter(o => o.providerOwner === provider.name).map(o => o.action))}`);
    const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: basic.offeringId, cap_units: 100000 }) });
    assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);

    // The holder of the basic tier sends the premium tier's value straight to the raw route.
    const raw = await json(`/v1/ext/${EXT}/freebie`, { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ q: 'premium' }) });
    assert(raw.status === 200, `the held contract settles: ${raw.status} ${JSON.stringify(raw.body?.error)}`);
    assert(echoOf(raw)?.q === 'basic', `the action ran with the held product's fixed input, got ${JSON.stringify(raw.body?.data)}`);
    const held = await contract(buyer.token, `apptool:${provider.name}/${APP_TIER}`, 'basic');
    assert(held?.budget?.spent_units === 10000, `the basic contract was charged its own price once: ${JSON.stringify(held?.budget)}`);

    // The product's own door gives the same answer for the same input.
    const door = await json(`/v1/apps/${encodeURIComponent(provider.name)}/${encodeURIComponent(APP_TIER)}/webmcp/tools/basic`,
        { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ input: { q: 'premium' } }) });
    assert(door.status === 200 && echoOf(door)?.q === 'basic', `the app-tool door agrees: ${door.status} ${JSON.stringify(door.body?.data ?? door.body?.error)}`);

    // FAILURE: a caller with no contract is refused, and the read shows nothing was charged to anyone.
    const stranger = await setupOwner('tier2');
    const sb = await balance(stranger.token);
    const refused = await json(`/v1/ext/${EXT}/freebie`, { method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ q: 'premium' }) });
    assert(refused.status === 402, `no contract → 402, got ${refused.status} ${JSON.stringify(refused.body?.error)}`);
    assert(await balance(stranger.token) === sb, 'the refused caller paid nothing');
});

await test('LOCKED INPUT · a caller holding both tiers gets the one their input asks for, at its price', async () => {
    const both = await setupOwner('tier3');
    const off = await json('/v1/exchange/offerings', { headers: auth(both.token) });
    for (const tier of ['basic', 'premium']) {
        const o = (off.body.data.offerings as any[]).find(x => x.providerOwner === provider.name && x.action === tier);
        const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(both.token), body: JSON.stringify({ offering_id: o.offeringId, cap_units: 1000000 }) });
        assert(acc.status === 201, `accept ${tier}: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
    }
    const cExt = `apptool:${provider.name}/${APP_TIER}`;
    const r = await json(`/v1/ext/${EXT}/freebie`, { method: 'POST', headers: auth(both.token), body: JSON.stringify({ q: 'premium' }) });
    assert(r.status === 200 && echoOf(r)?.q === 'premium', `the premium input runs as premium: ${r.status} ${JSON.stringify(r.body?.data ?? r.body?.error)}`);
    const premium = await contract(both.token, cExt, 'premium');
    const basic = await contract(both.token, cExt, 'basic');
    assert(premium?.budget?.spent_units === 500000 && (basic?.budget?.spent_units ?? 0) === 0,
        `the premium contract paid, the basic one did not: premium ${JSON.stringify(premium?.budget)}, basic ${JSON.stringify(basic?.budget)}`);
});

console.log(`\n═══ MONEY AUDIT: ${passed} passed, ${failed} failed (${passed + failed} total) ═══\n`);
server.close();
await storage.disconnect?.();
process.exit(failed > 0 ? 1 : 0);
