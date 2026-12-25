/**
 * @file e2e-usage-telemetry.ts
 * @description E2E for usage telemetry end to end: an AI-shaped spend and an app open become raw
 *   rows, the fold turns them into precomputed rollups, the owner reads their OWN numbers and only
 *   their own, and the operator reads across owners with the raw drill leaving its audit row.
 *
 *   The failure modes it exists to catch, in order of what they would cost:
 *     1. one owner reading another's usage through /v1/usage/summary (cross-owner)
 *     2. a non-operator reaching any /v1/admin/usage route
 *     3. the operator's raw drill leaving no trace of who looked at whom
 *     4. an archive prune running without an explicit date and confirmation
 *
 *   Design: docs/internal/telemetria/02-design.md
 * @version-history
 *   2026-12-25 -- Rule 2b: the summary still holds its rows after the refused rebuild.
 *   v1.2.1 -- 2026-11-15 -- Audit L124: the setup's agent create must answer 201, not 200 or 409.
 *   v1.2.0 -- 2026-11-14 -- apps-used rows carry last_bucket, the day the reader last used the app,
 *     and another owner's report never shows that open.
 *   v1.1.0 -- 2026-10-02 -- chat_agent.metered_here is true on a node without the shared chat key.
 *   v1.0.0 -- 2026-08-14 -- Initial: the ingest → fold → serve chain plus its authorization gates.
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-usage-telemetry

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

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

console.log('\n=== AIMEAT Usage Telemetry E2E ===\n');

const opName = `usageop${Date.now()}`;
const otherName = `usageother${Date.now()}`;
let opToken = '';
let otherToken = '';
const authOp = () => ({ Authorization: `Bearer ${opToken}` });
const authOther = () => ({ Authorization: `Bearer ${otherToken}` });

async function registerAndToken(name: string): Promise<string> {
    return (await registerOwner(BASE, name)).token;
}

await test('Setup: first owner is auto-operator; a second is not', async () => {
    opToken = await registerAndToken(opName);
    otherToken = await registerAndToken(otherName);
});

// ── Ingest ──────────────────────────────────────────────────────────────────────────────────────
// Telemetry is the door every agent already uses, and it is the one that reaches the LLM ledger.
// One llm_call with a model produces a priced ledger row, which is what the fold reads.

await test('Setup: an agent llm_call lands in the ledger for each owner', async () => {
    for (const [name, auth] of [[opName, authOp()], [otherName, authOther()]] as const) {
        // A telemetry report needs an agent to exist. Owner sessions may report for their own agent.
        const created = await json('/v1/agents', {
            method: 'POST', headers: auth,
            body: JSON.stringify({ name: 'reporter', owner: name, capabilities: ['test'] }),
        });
        // Both owners were registered a moment ago, so the first create is the only valid answer.
        assert(created.status === 201,
            `agent create for ${name}: ${created.status} ${JSON.stringify(created.body.error)}`);

        const rep = await json('/v1/agents/reporter/telemetry', {
            method: 'POST', headers: auth,
            body: JSON.stringify({
                type: 'llm_call',
                data: {
                    model: name === opName ? 'anthropic/claude-opus-5' : 'openai/gpt-5',
                    provider: 'openrouter', prompt_tokens: 100, completion_tokens: 40, cost_usd: 0.02,
                },
            }),
        });
        assert(rep.status === 201, `telemetry for ${name}: ${rep.status} ${JSON.stringify(rep.body.error)}`);
    }
});

// ── Fold ────────────────────────────────────────────────────────────────────────────────────────
// The scheduled job runs every 5 minutes; a test cannot wait for it, so it is triggered the same way
// an operator would after declaring a new cut.

await test('Fold: a rebuild computes the serving layer from raw', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { status, body } = await json('/v1/admin/usage/rollup/rebuild', {
        method: 'POST', headers: authOp(), body: JSON.stringify({ from: today }),
    });
    assert(status === 200, `rebuild: ${status} ${JSON.stringify(body.error)}`);
    assert(Array.isArray(body.data.folded), 'reports what it folded');
});

await test('GET /v1/admin/usage/status reports how fresh the layer is', async () => {
    const { status, body } = await json('/v1/admin/usage/status', { headers: authOp() });
    assert(status === 200, `status: ${status}`);
    assert(typeof body.data.hot_window_days === 'number', 'names the hot window');
    assert(body.data.computed_through !== undefined, 'states computed_through, even when null');
});

await test('GET /v1/admin/usage/house answers the money question, chat agent included', async () => {
    const { status, body } = await json('/v1/admin/usage/house', { headers: authOp() });
    assert(status === 200, `house: ${status} ${JSON.stringify(body.error)}`);
    const d = body.data;
    assert(typeof d.house_key_configured === 'boolean', 'says whether the house key is set');
    assert(typeof d.free_allowance_usd === 'number', 'states the per-person grant');
    assert(typeof d.by_key_scope?.node?.cost_usd === 'number', 'splits spend by whose key paid');
    assert(typeof d.by_key_scope?.own?.cost_usd === 'number', 'and reports the own-key side too');
    // The chat agent is reported, and whether it is in the totals follows the route: the runner's
    // node has no shared chat key, so the chat goes through /v1/llm and IS metered here.
    assert(d.chat_agent && d.chat_agent.metered_here === true,
        `the chat agent on the node route must be reported as metered here, got ${JSON.stringify(d.chat_agent)}`);
});

await test('CROSS-ROLE: a non-operator owner is refused the house figures', async () => {
    const { status } = await json('/v1/admin/usage/house', { headers: authOther() });
    assert(status === 403, `a plain owner must be refused, got ${status}`);
});

// ── The owner's own view ────────────────────────────────────────────────────────────────────────

await test('An owner sees their own model usage, grouped', async () => {
    const { status, body } = await json('/v1/usage/summary?report=model', { headers: authOp() });
    assert(status === 200, `summary: ${status} ${JSON.stringify(body.error)}`);
    assert(body.data.cut === 'llm.owner.model', `owner scope resolves to an owner cut, got ${body.data.cut}`);
    const models = body.data.groups.map((g: any) => g.key);
    assert(models.includes('anthropic/claude-opus-5'), `own model present, got ${JSON.stringify(models)}`);
});

await test('CROSS-OWNER: an owner never sees another owner model usage', async () => {
    const { body } = await json('/v1/usage/summary?report=model', { headers: authOp() });
    const models = body.data.groups.map((g: any) => g.key);
    // The other owner's spend exists and was folded; the only reason it is absent here is scoping.
    assert(!models.includes('openai/gpt-5'),
        `the other owner model leaked into this report: ${JSON.stringify(models)}`);
});

await test('CROSS-OWNER: an owner cannot ask for another owner rows via a query param', async () => {
    // There is no `owner` parameter on this router by design. Passing one must change nothing
    // rather than being honoured, so the assertion is that the answer is still only their own.
    const { body } = await json(`/v1/usage/summary?report=model&owner=${otherName}&ownerGhii=${otherName}@${NODE_ID}`, { headers: authOp() });
    const models = body.data.groups.map((g: any) => g.key);
    assert(!models.includes('openai/gpt-5'), 'a query parameter must not widen an owner-scoped read');
    assert(body.data.owner === `${opName}@${NODE_ID}`, `report stays on the caller identity, got ${body.data.owner}`);
});

// ── The day an app was last used ────────────────────────────────────────────────────────────────
// My Apps reads apps-used for Recently opened and for the apps not used in six months: each row's
// last_bucket is the day the reader last used that app. The open is read live, before any fold.

const appFile = `lastused${Date.now()}.html`;

/** Open an app as `auth`, following a redirect to the app's own origin with the same session. */
async function openApp(owner: string, filename: string, auth: Record<string, string>): Promise<number> {
    let url = `${BASE}/v1/apps/${owner}/${filename}?mode=inline`;
    for (let hop = 0; hop < 3; hop++) {
        const res = await fetch(url, { headers: auth, redirect: 'manual' });
        const to = res.headers.get('location');
        if (res.status < 300 || res.status >= 400 || !to) return res.status;
        url = new URL(to, url).toString();
    }
    return 0;
}

await test('apps-used says the day the reader last used each app (last_bucket)', async () => {
    const html = '<!doctype html><html><head><meta charset="utf-8"><title>Last used</title></head><body>x</body></html>';
    const pub = await json('/v1/apps', {
        method: 'POST', headers: authOp(),
        body: JSON.stringify({ filename: appFile, content: Buffer.from(html).toString('base64'), mime_type: 'text/html', name: 'Last used', description: 'e2e', category: 'tools', version: '1.0.0' }),
    });
    assert(pub.status === 201, `publish: ${pub.status} ${JSON.stringify(pub.body.error)}`);
    const opened = await openApp(opName, appFile, authOp());
    assert(opened === 200, `open: ${opened}`);
    const today = new Date().toISOString().slice(0, 10);
    const { status, body } = await json(`/v1/usage/summary?report=apps-used&from=${today}&series=false`, { headers: authOp() });
    assert(status === 200, `summary: ${status}`);
    const row = body.data.groups.find((g: any) => g.dims?.appId === `${opName}/${appFile}`);
    assert(!!row, `the opened app is a row: ${JSON.stringify(body.data.groups.map((g: any) => g.key))}`);
    assert(row.last_bucket === today, `last_bucket is today: ${row.last_bucket}`);
    assert(!('last_bucket' in body.data.totals), 'the totals carry no day');
});

await test('CROSS-OWNER: another owner\'s apps-used has no row for an app only the first opened', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { status, body } = await json(`/v1/usage/summary?report=apps-used&from=${today}&series=false`, { headers: authOther() });
    assert(status === 200, `summary: ${status}`);
    assert(!body.data.groups.some((g: any) => g.dims?.appId === `${opName}/${appFile}`), 'no row for the other owner\'s open');
});

await test('An unknown report name is refused, and says what exists', async () => {
    const { status, body } = await json('/v1/usage/summary?report=nonsense', { headers: authOp() });
    assert(status === 400, `status ${status}`);
    assert(String(body.error?.message ?? '').includes('model'), 'lists the available reports');
});

await test('GET /v1/usage/reports lists what may be asked for', async () => {
    const { status, body } = await json('/v1/usage/reports', { headers: authOp() });
    assert(status === 200, `status ${status}`);
    assert(body.data.reports.some((r: any) => r.name === 'tool'), 'includes the tool report');
});

// ── The scope gate ──────────────────────────────────────────────────────────────────────────────
// A usage report is the owner's whole spend and activity history. An app or agent the owner
// approved for something narrower must not be able to read it just by being authenticated, which is
// the widening the route-scope invariant exists to catch.

async function scopedToken(scopes: string[]): Promise<string> {
    const pat = await json('/v1/access/tokens', {
        method: 'POST', headers: authOp(),
        body: JSON.stringify({ label: `usage-scope-${scopes.join('-')}`, scopes }),
    });
    assert(pat.status === 201, `mint PAT ${scopes}: ${pat.status} ${JSON.stringify(pat.body.error)}`);
    const ex = await json('/v1/auth/token/exchange', {
        method: 'POST', headers: { Authorization: `Bearer ${pat.body.data.token}` },
    });
    assert(ex.status === 200, `exchange ${scopes}: ${ex.status} ${JSON.stringify(ex.body.error)}`);
    return ex.body.data.token ?? ex.body.data.access_token;
}

await test('SCOPE: a token without wallet:read is refused both usage routes (403)', async () => {
    const narrow = await scopedToken(['memory:read']);
    for (const path of ['/v1/usage/summary?report=model', '/v1/usage/reports']) {
        const r = await json(path, { headers: { Authorization: `Bearer ${narrow}` } });
        assert(r.status === 403, `${path}: expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
        assert(r.body?.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${r.body?.error?.code}`);
    }
});

await test('SCOPE: the same token WITH wallet:read is let through', async () => {
    // The other half of the gate: proving the refusal above is the scope and not something else
    // about a scoped token.
    const allowed = await scopedToken(['wallet:read']);
    const r = await json('/v1/usage/summary?report=model', { headers: { Authorization: `Bearer ${allowed}` } });
    assert(r.status === 200, `expected 200, got ${r.status} ${JSON.stringify(r.body.error)}`);
});

// ── The operator's view ─────────────────────────────────────────────────────────────────────────

await test('The operator sees every owner model usage node-wide', async () => {
    const { status, body } = await json('/v1/admin/usage/summary?report=model', { headers: authOp() });
    assert(status === 200, `status ${status} ${JSON.stringify(body.error)}`);
    const models = body.data.groups.map((g: any) => g.key);
    assert(models.includes('anthropic/claude-opus-5') && models.includes('openai/gpt-5'),
        `node scope covers both owners, got ${JSON.stringify(models)}`);
});

await test('The operator can scope a node report to one named owner', async () => {
    const { status, body } = await json(`/v1/admin/usage/summary?report=model&owner=${otherName}`, { headers: authOp() });
    assert(status === 200, `status ${status}`);
    const models = body.data.groups.map((g: any) => g.key);
    assert(models.includes('openai/gpt-5'), `sees the named owner, got ${JSON.stringify(models)}`);
    assert(!models.includes('anthropic/claude-opus-5'), 'and only that owner');
});

await test('AUTH: a non-operator is refused every /v1/admin/usage route', async () => {
    for (const path of ['/v1/admin/usage/summary', '/v1/admin/usage/calls', '/v1/admin/usage/status', '/v1/admin/usage/reports']) {
        const { status } = await json(path, { headers: authOther() });
        assert(status === 403, `${path} for a non-operator: expected 403, got ${status}`);
    }
    const rebuild = await json('/v1/admin/usage/rollup/rebuild', {
        method: 'POST', headers: authOther(), body: JSON.stringify({ from: new Date().toISOString().slice(0, 10) }),
    });
    assert(rebuild.status === 403, `rebuild for a non-operator: expected 403, got ${rebuild.status}`);
});

// ── Liability and its counterweight ─────────────────────────────────────────────────────────────

await test('The operator raw drill returns calls AND records that it looked', async () => {
    const target = `${otherName}@${NODE_ID}`;
    const drill = await json(`/v1/admin/usage/calls?owner=${encodeURIComponent(target)}`, { headers: authOp() });
    assert(drill.status === 200, `drill: ${drill.status} ${JSON.stringify(drill.body.error)}`);
    assert(drill.body.data.audited === true, 'the answer states that the read was audited');

    // The audit row is the counterweight to the operator seeing identifiable per-user activity: it
    // is written into the same stream, so it shows up in an ordinary drill rather than a log file.
    const audit = await json('/v1/admin/usage/calls?surface=operator', { headers: authOp() });
    assert(audit.status === 200, `audit read: ${audit.status}`);
    const looked = audit.body.data.calls.filter((c: any) => c.coordinate === 'usage.calls');
    assert(looked.length >= 1, 'an inspection left a row');
    assert(looked.some((c: any) => c.counterpartyGhii === target),
        `the audit row names WHO was inspected, got ${JSON.stringify(looked.map((c: any) => c.counterpartyGhii))}`);
});

await test('Archive prune refuses without an explicit date and an explicit confirmation', async () => {
    const noDate = await json('/v1/admin/usage/archive/prune', {
        method: 'POST', headers: authOp(), body: JSON.stringify({ confirm: true }),
    });
    assert(noDate.status === 400, `no date: expected 400, got ${noDate.status}`);

    const noConfirm = await json('/v1/admin/usage/archive/prune', {
        method: 'POST', headers: authOp(), body: JSON.stringify({ before: '2020-01-01' }),
    });
    assert(noConfirm.status === 400, `no confirm: expected 400, got ${noConfirm.status}`);
    assert(noConfirm.body.error?.code === 'CONFIRMATION_REQUIRED', `names why, got ${noConfirm.body.error?.code}`);
});

await test('A rebuild past the hot window is refused rather than deleting what it cannot refill', async () => {
    const { status, body } = await json('/v1/admin/usage/rollup/rebuild', {
        method: 'POST', headers: authOp(), body: JSON.stringify({ from: '2020-01-01' }),
    });
    assert(status === 400, `expected 400, got ${status}`);
    assert(String(body.error?.message ?? '').includes('hot window'), 'explains the boundary');
    const kept = await json('/v1/usage/summary?report=model', { headers: authOp() });
    assert(kept.body.data?.groups?.some((g: any) => g.key === 'anthropic/claude-opus-5'), `the refused rebuild emptied the summary: ${JSON.stringify(kept.body.data?.groups)}`);
});

console.log(`\n=== ${passed} passed, ${failed} failed ===\n`);
if (failed > 0) process.exit(1);
