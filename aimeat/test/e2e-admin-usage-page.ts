/**
 * @file test/e2e-admin-usage-page.ts
 * @description E2E for the Usage page's read: that it says whose money each figure is, that it
 *   refuses a half-stated period, and that it never claims to have counted the key it cannot count.
 *
 *   THE ASSERTION THAT MATTERS MOST is the one about the chat agent. On the shared chat key every
 *   chat turn is spent from a key handed to a child process, so no total the node computes contains
 *   any of it (on the node route, which this runner's node takes, the chat is metered and the flag is
 *   true). A payload that omitted `keys.chat.metered_here: false` there would read as a complete bill, and
 *   an operator acting on a complete-looking bill that is missing its largest item is the failure
 *   this whole page was rebuilt around.
 *
 *   THE HALF-PERIOD CASE is the other one worth writing down. `from` without `to` used to be
 *   completed with a default on the neighbouring stats route, which answers a caller who named one
 *   boundary with a range they did not ask for. Here it is a 400, and the CLI surface forwards a
 *   lone date precisely so that refusal reaches the caller instead of being hidden.
 *
 *   What it does NOT do: ask the provider. GET /v1/admin/usage/keys reaches openrouter.ai, and a
 *   suite that depends on a third party answering is a suite that goes red for reasons that have
 *   nothing to do with this code. Its shape is asserted through the un-asked path, where every
 *   `spend` is null by construction.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-admin-usage-page
 * @version-history
 *   v1.2.1 — 2026-12-24 — The month's summary counts a reported call as the owner's own use.
 *   v1.2.0 — 2026-12-22 — A call an agent reports does not move the node's key figure, and its owner
 *     still reads it as reported (security review portion 31).
 *   v1.1.0 — 2026-10-02 — keys.chat.metered_here is true on a node without the shared chat key (the
 *     node route meters the chat); it is false only on the shared key.
 *   v1.0.0 — 2026-09-12 — Initial, with the Usage page's rebuild.
 */

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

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

import { registerOwner } from './helpers/owner-login.js';

const today = new Date().toISOString().split('T')[0];

console.log('\n=== AIMEAT Admin Usage page E2E ===\n');

const opName = `usageop${Date.now()}`;
const otherName = `usageother${Date.now()}`;
let opToken = '';
let otherToken = '';

await test('Setup: the first owner is the operator; a second is not', async () => {
    const mk = async (name: string) => (await registerOwner(BASE, name)).token;
    opToken = await mk(opName);
    otherToken = await mk(otherName);
});

const page = async (qs = '') =>
    json(`/v1/admin/usage/page${qs}`, { headers: { Authorization: `Bearer ${opToken}` } });

await test('The read answers, and names the period it answered for', async () => {
    const r = await page();
    assert(r.body.ok === true, `ok: ${JSON.stringify(r.body.error ?? r.status)}`);
    const d = r.body.data;
    assert(typeof d.from === 'string' && typeof d.to === 'string', 'from and to are there');
    assert(d.to === today, `to defaults to today, got ${d.to}`);
});

await test('Every figure says whose money it is', async () => {
    const m = (await page()).body.data.whose_money;
    for (const scope of ['house', 'own'] as const) {
        assert(typeof m[scope].cost_usd === 'number', `${scope}.cost_usd is a number`);
        assert(typeof m[scope].calls === 'number', `${scope}.calls is a number`);
        assert(typeof m[scope].people === 'number', `${scope}.people is a number`);
    }
    // The third count is NAMED as a third count rather than presented as a fourth fact.
    assert(typeof m.ledger?.cost_usd === 'number', 'the ledger total is there');
    assert(typeof m.ledger?.counted_from === 'string', 'the ledger says which table it read');
});

await test('The ceiling is the grant times the accounts, done rather than implied', async () => {
    const m = (await page()).body.data.whose_money;
    assert(typeof m.grant_usd === 'number', 'the grant is there');
    assert(typeof m.accounts === 'number' && m.accounts >= 2, `at least the two owners above, got ${m.accounts}`);
    assert(m.ceiling_usd === m.grant_usd * m.accounts,
        `ceiling ${m.ceiling_usd} === ${m.grant_usd} × ${m.accounts}`);
    assert(m.drawn_usd === m.house.cost_usd, 'what is drawn is what the house key was spent on');
});

await test('Without the shared chat key the chat is reported as metered here', async () => {
    // The runner's node sets no AIMEAT_GOOSE_PROVIDER_API_KEY, so the chat takes the node route:
    // its calls go through /v1/llm and are in the house and own figures. Only the shared key is
    // spent outside the metering (e2e-own-key-roads runs a node with it).
    const keys = (await page()).body.data.keys;
    assert(keys.chat.metered_here === true,
        `keys.chat.metered_here is true on the node route, got ${JSON.stringify(keys.chat.metered_here)}`);
    assert(keys.chat.node_counted_usd === null,
        'and the node offers no number of its own for it, rather than a zero that reads as "nothing"');
    assert(keys.house.metered_here === true, 'the house key IS metered per call');
});

await test('No provider is asked unless asked: every spend is null', async () => {
    const keys = (await page()).body.data.keys;
    assert(keys.chat.spend === null, 'chat spend is null on the page read');
    assert(keys.house.spend === null, 'house spend is null on the page read');
});

await test('The models carry their own tail and explain the unpriced calls', async () => {
    const models = (await page()).body.data.models;
    assert(Array.isArray(models.rows), 'the model rows are an array');
    assert(models.other === null || typeof models.other.models === 'number',
        'the tail is either absent or says how many models it folds');
    const u = models.unpriced;
    for (const field of ['calls', 'in_the_tail', 'on_models_that_charge', 'estimated_missing_usd']) {
        assert(typeof u[field] === 'number', `unpriced.${field} is a number`);
    }
});

await test('A period that is half stated is refused, not quietly completed', async () => {
    for (const qs of [`?from=${today}`, `?to=${today}`]) {
        const r = await page(qs);
        assert(r.status === 400, `${qs}: expected 400, got ${r.status}`);
        assert(r.body.error?.code === 'BAD_RANGE', `${qs}: expected BAD_RANGE, got ${r.body.error?.code}`);
    }
});

await test('A malformed day and a backwards period are refused too', async () => {
    const bad = await page('?from=14%2F08%2F2026&to=' + today);
    assert(bad.status === 400, `a malformed day: expected 400, got ${bad.status}`);
    const backwards = await page(`?from=${today}&to=2020-01-01`);
    assert(backwards.status === 400, `from after to: expected 400, got ${backwards.status}`);
});

await test('A period both sides given is answered for exactly that period', async () => {
    const r = await page(`?from=${today}&to=${today}`);
    assert(r.body.ok === true, `ok: ${JSON.stringify(r.body.error)}`);
    assert(r.body.data.from === today && r.body.data.to === today, 'it answered for the day asked');
});

await test('A call an agent reports is on nobody\'s bill but its owner\'s: the node\'s key figure does not move', async () => {
    const house = async () => (await json('/v1/admin/usage/house', { headers: { Authorization: `Bearer ${opToken}` } })).body.data;
    const pageBefore = (await page()).body.data.whose_money, houseBefore = await house();
    const auth = { Authorization: `Bearer ${otherToken}` };
    const agent = await json('/v1/agents', { method: 'POST', headers: auth, body: JSON.stringify({ name: 'reporter', owner: otherName, capabilities: ['memory'] }) });
    assert(agent.status === 201, `register the agent: ${agent.status} ${JSON.stringify(agent.body.error)}`);
    const sent = await json('/v1/agents/reporter/telemetry', { method: 'POST', headers: auth, body: JSON.stringify({ type: 'llm_call',
        data: { model: 'claude-sonnet-4-6', provider: 'openrouter', cost_usd: 0.5, api_key_scope: 'node', run_id: 'run-reported' } }) });
    assert(sent.status === 201, `the report is taken: ${sent.status} ${JSON.stringify(sent.body.error)}`);

    const pageAfter = (await page()).body.data.whose_money, houseAfter = await house();
    assert(pageAfter.house.cost_usd === pageBefore.house.cost_usd && pageAfter.drawn_usd === pageBefore.drawn_usd,
        `the page's node-key figure: ${pageBefore.house.cost_usd} then ${pageAfter.house.cost_usd}`);
    assert(houseAfter.by_key_scope.node.calls === houseBefore.by_key_scope.node.calls, 'the split\'s node-key calls did not move');
    assert(!houseAfter.top_house_spenders.some((s: { owner_ghii: string }) => s.owner_ghii.startsWith(`${otherName}@`)),
        'the account is not named among those who spent the node\'s key');
    assert(Math.abs(pageAfter.own.cost_usd - pageBefore.own.cost_usd - 0.5) < 1e-6, `it is on the page beside it: ${pageAfter.own.cost_usd}`);

    // The owner reads the report as it was given in the split by key and in the run; the month's summary
    // counts it as their own use, because the node bills only the calls it made (Jouni, 2026-12-24).
    const bill = (await json('/v1/ledger/billing', { headers: auth })).body.data;
    assert(bill.billable.cost_usd === 0 && Math.abs(bill.self_host.cost_usd - 0.5) < 1e-6 && bill.by_model[0]?.api_key_scope === 'own', `billing: ${JSON.stringify(bill.by_model)}`);
    const split = (await json('/v1/ledger/usage?group_by=scope', { headers: auth })).body.data.groups;
    assert(split.length === 1 && split[0].key === 'node', `the split by key: ${JSON.stringify(split)}`);
    const runs = (await json('/v1/ledger/usage/runs?run_id=run-reported', { headers: auth })).body.data.runs;
    assert(runs.length === 1 && Math.abs(runs[0].cost_usd - 0.5) < 1e-6, `the run: ${JSON.stringify(runs)}`);
});

await test('Both doors are operator-only', async () => {
    for (const path of ['/v1/admin/usage/page', '/v1/admin/usage/keys']) {
        const other = await json(path, { headers: { Authorization: `Bearer ${otherToken}` } });
        assert(other.status === 403, `${path} as a non-operator: expected 403, got ${other.status}`);
        const anon = await json(path);
        assert(anon.status === 401 || anon.status === 403, `${path} unauthenticated: got ${anon.status}`);
    }
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed out of ${passed + failed} ===`);
process.exit(failed > 0 ? 1 : 0);
