/**
 * @file test/e2e-capabilities.ts
 * @description E2E for the capability layer over the HTTP door: manual CRUD, visibility, invoke,
 *   stats, the cortex and extension aggregators, vouch, cross-owner list isolation, the webhook
 *   policy gate, and the Capabilities page's publishing with the page's own bodies (publish.js).
 * @usage
 *   pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-capabilities
 * @version-history
 *   2026-12-12 -- GET /v1/capabilities?view=list leaves out the schemas, usage, exports and examples; the full list and /:id keep them.
 *   2026-11-15 -- Audit M126, M127: a non-operator is refused the admin list and override; a stranger's unvouch keeps another person's vouch.
 *   v1.3.0 -- 2026-11-08 -- Phase 10b and two tests on the second node: the page's hand-added form
 *     with "Visible to agents" ticked publishes the entry, and another account lists, opens and calls
 *     it (the MCP search lists it too); unticked stays a private draft; "Show to agents" publishes a
 *     public draft; a plain owner's ticked entry is refused on self_only and waits for review on a
 *     moderated node. The second node runs capability_publishing 'moderated' instead of 'self_only'.
 *     Red before the fix: the page's body carried no status, so the ticked entry was a draft.
 *   v1.2.2 — 2026-10-25 — A non-operator owner is refused POST /v1/admin/capabilities/aggregate with
 *     403, so check:denial-coverage holds the route's operator check.
 *   v1.2.1 — 2026-10-23 — The operators from POST /v1/admin/setup/register get a password and sign in
 *     with it; POST /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-18 —An agent that lost capability:write is refused DELETE of its own capability with 403
 *     SCOPE_DENIED and the record stays; given the word back, it deletes. Red with
 *     requireScope('capability:write') removed from the route (wish-kolme-puuttuvaa-kieltotesti-maksuosoite-ty-nkulun-ajo-ja-kyv).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 — 2026-10-13 — The pacing amount is cost.toll_morsels: the new name is taken as it is, the
 *     old cost.morsels is taken on POST and PUT with the Deprecation headers, counted and stored under
 *     the new name, and two names that disagree are 400 TOLL_MORSELS_MISMATCH. The app tool's discovery
 *     entry carries cost.toll_morsels (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.1.3 — 2026-10-13 — The app tool manifest carries tollMorsels: from 4.0.0 POST /v1/memory refuses
 *     price.morsels on a tool manifest (MORSEL_PRICE_REMOVED). The discovery entry's cost stays 2.
 *   v1.1.2 — 2026-10-08 — The allowlist node listens on 31000 + lane % 100 (suitePort): the port the
 *     system picked was taken by another suite's stub server while the node booted.
 *   v1.1.1 — 2026-10-02 — The allowlist node listens on a port the operating system picks
 *     (helpers/free-port.ts) instead of 41000 + lane % 100.
 *   v1.1.0 — 2026-08-14 —Phase 11: the webhook policy gate. A body carrying a webhookUrl and no
 *     `source` at all used to skip both WEBHOOKS_DISABLED and the domain allowlist, and was then
 *     stored as the manual webhook capability the gate would have refused (August 2026 audit,
 *     NEW-1). The allowlist half runs against a node this suite spawns itself, because
 *     capabilityWebhooks is read at boot and the shared test server boots with it 'disabled'.
 *   v1.0.0 — 2026-08-14 — Header added; file pre-dates the header standard.
 */

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try {
        await fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err: any) {
        failed++;
        console.error(`  ❌ ${name}: ${err.message}`);
    }
}

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

// `base` is the node being driven. Everything runs against the shared test server except Phase 11,
// which spawns a second node because the webhook policy is read at boot and cannot be changed after.
async function json(path: string, opts: RequestInit = {}, base = BASE) {
    const res = await fetch(`${base}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitForServer } from './helpers/wait-for-server.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, ownerSignIn, tokenRoles, setupOperator, OWNER_PASSWORD } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
// The exact bodies the Capabilities page sends (Phase 10b and the moderated node in Phase 11).
import { manualCreateBody, visibilityPatch, shownToAgents } from '../public/views/profile/capabilities/publish.js';
import * as ed from '@noble/ed25519';

// ─── State ───
const ownerName = 'captest-' + Math.random().toString(36).slice(2, 8);
let ownerToken = '';
let ownerPrivKey = '';
let isOperator = false;
let capId = '';

console.log('\n=== AIMEAT Capability Layer E2E ===\n');

// ─── Phase 0: Setup ───
console.log('Phase 0 — Setup');

await test('Register owner', async () => {
    if (ADMIN_PW) {
        const { status, body } = await json('/v1/admin/setup/register', {
            method: 'POST',
            headers: { 'X-Admin-Password': ADMIN_PW },
            body: JSON.stringify({ name: ownerName, password: OWNER_PASSWORD }),
        });
        assert(status === 200, `admin register status ${status}: ${JSON.stringify(body)}`);
        assert(body.ok === true, 'ok');
        ownerPrivKey = body.private_key;
        isOperator = true;
    } else {
        const reg = await registerOwner(BASE, ownerName);
        ownerPrivKey = reg.privateKey;
    }
});

await test('Owner auth', async () => {
    // The admin-registered operator signs in with its password too (setup/token answers 410 from 4.0.0).
    const { body } = await ownerSignIn(BASE, ownerName);
    assert(body.ok === true, `auth ok: ${JSON.stringify(body.error)}`);
    ownerToken = body.data.token;
});

// ─── Phase 1: Manual Capability CRUD ───
console.log('\nPhase 1 — Manual Capability CRUD');

await test('POST /v1/capabilities — create manual capability', async () => {
    capId = 'test-cap-' + Math.random().toString(36).slice(2, 8);
    const { status, body } = await json('/v1/capabilities', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({
            id: capId,
            name: 'Test Capability',
            summary: 'A capability for E2E testing',
            source: { type: 'manual', ref: 'manual', version: '1.0.0' },
            callable: true,
            authRequired: 'registered',
            inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
            outputSchema: { type: 'object', properties: { r: { type: 'string' } } },
            usage: `await AIMEAT.capabilities.invoke('${capId}', { q: 'hello' })`,
            whenToUse: 'For testing',
            whenNotToUse: 'In production',
            examples: [{ description: 'Basic', input: { q: 'hello' }, output: { r: 'world' } }],
            visibility: 'public',
            status: 'active',
            tags: ['test', 'e2e'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data.id === capId, 'id matches');
});

await test('POST /v1/capabilities — a PARTIAL source is normalised, not crashed into a 500', async () => {
    // {type:'manual'} with no ref used to build a record with ref undefined and hit the
    // sourceRef NOT NULL constraint on both backends → 500 INTERNAL_ERROR.
    const id = 'partial-src-' + Math.random().toString(36).slice(2, 8);
    const { status, body } = await json('/v1/capabilities', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ id, name: 'Partial source', summary: 'no ref supplied', visibility: 'private', source: { type: 'manual' } }),
    });
    assert(status === 201, `partial manual source should be accepted, got ${status}: ${JSON.stringify(body.error ?? body)}`);
    assert(body.data.source.ref === 'manual', `ref should default to 'manual', got ${JSON.stringify(body.data.source)}`);
    assert(body.data.source.version === '1.0.0', `version should default, got ${JSON.stringify(body.data.source)}`);
    // ...and it is really stored, not just echoed.
    const back = await json(`/v1/capabilities/${id}`, { headers: { 'Authorization': `Bearer ${ownerToken}` } });
    assert(back.status === 200 && back.body.data.source.ref === 'manual', `stored source: ${back.status} ${JSON.stringify(back.body.data?.source)}`);
});

await test('POST /v1/capabilities — a bad source is a 400, not a 500', async () => {
    const cases: [Record<string, unknown>, string][] = [
        [{ type: 'nonsense' }, 'source.type must be one of'],
        [{ type: 'cortex' }, "source.ref is required for source.type 'cortex'"],
    ];
    for (const [source, fragment] of cases) {
        const { status, body } = await json('/v1/capabilities', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${ownerToken}` },
            body: JSON.stringify({ name: 'Bad source', summary: 'x', visibility: 'private', source }),
        });
        assert(status === 400, `source ${JSON.stringify(source)} should be 400, got ${status}: ${JSON.stringify(body.error ?? body)}`);
        assert(body.error?.code === 'INVALID_INPUT', `expected INVALID_INPUT, got ${body.error?.code}`);
        assert((body.error?.message ?? '').includes(fragment), `expected message to mention "${fragment}", got ${body.error?.message}`);
    }
});

// The pacing amount is cost.toll_morsels; cost.morsels is its deprecated name (ruling
// decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll). The same on 3.x and 4.0.0.
const costMorselsUses = async (): Promise<number> => {
    const { body } = await json('/v1/stats', { headers: { 'Authorization': `Bearer ${ownerToken}` } });
    return Number(body?.data?.deprecated_use_by_type?.capability_cost_morsels ?? 0);
};
const createWithCost = (cost: Record<string, unknown>) => json('/v1/capabilities', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${ownerToken}` },
    body: JSON.stringify({ id: 'toll-' + Math.random().toString(36).slice(2, 8), name: 'Toll name', summary: 'pacing name', visibility: 'private', cost }),
});

await test('POST /v1/capabilities — cost.toll_morsels is taken as it is, with no Deprecation header', async () => {
    const before = await costMorselsUses();
    const { status, body, headers } = await createWithCost({ toll_morsels: 3 });
    assert(status === 201, `status ${status}: ${JSON.stringify(body.error ?? body)}`);
    assert(JSON.stringify(body.data.cost) === '{"toll_morsels":3}', `cost: ${JSON.stringify(body.data.cost)}`);
    assert(headers.get('deprecation') === null, `no Deprecation header expected, got ${headers.get('deprecation')}`);
    assert(await costMorselsUses() === before, 'the new name must not be counted');
});

await test('POST and PUT /v1/capabilities — cost.morsels is taken with the Deprecation headers, counted, and stored as cost.toll_morsels', async () => {
    const before = await costMorselsUses();
    const created = await createWithCost({ morsels: 4 });
    assert(created.status === 201, `status ${created.status}: ${JSON.stringify(created.body.error ?? created.body)}`);
    assert(created.headers.get('deprecation') === 'true', `Deprecation: ${created.headers.get('deprecation')}`);
    assert(created.headers.get('x-aimeat-removed-in') === '5.0.0', `X-AIMEAT-Removed-In: ${created.headers.get('x-aimeat-removed-in')}`);
    const id = created.body.data.id;
    const back = await json(`/v1/capabilities/${id}`, { headers: { 'Authorization': `Bearer ${ownerToken}` } });
    assert(JSON.stringify(back.body.data.cost) === '{"toll_morsels":4}', `stored cost: ${JSON.stringify(back.body.data.cost)}`);
    const put = await json(`/v1/capabilities/${id}`, {
        method: 'PUT', headers: { 'Authorization': `Bearer ${ownerToken}` }, body: JSON.stringify({ cost: { morsels: 6 } }),
    });
    assert(put.status === 200 && JSON.stringify(put.body.data.cost) === '{"toll_morsels":6}', `PUT ${put.status}: ${JSON.stringify(put.body.data?.cost ?? put.body)}`);
    assert(put.headers.get('deprecation') === 'true', `PUT Deprecation: ${put.headers.get('deprecation')}`);
    assert(await costMorselsUses() === before + 2, 'capability_cost_morsels should count two uses');
});

await test('POST /v1/capabilities — cost.toll_morsels and cost.morsels that disagree are 400 TOLL_MORSELS_MISMATCH', async () => {
    const { status, body } = await createWithCost({ toll_morsels: 1, morsels: 2 });
    assert(status === 400 && body.error?.code === 'TOLL_MORSELS_MISMATCH', `${status}: ${JSON.stringify(body.error ?? body)}`);
});

await test('GET /v1/capabilities/:id — retrieve', async () => {
    const { status, body } = await json(`/v1/capabilities/${capId}`);
    assert(status === 200, `status ${status}`);
    assert(body.data.name === 'Test Capability', 'name matches');
    assert(body.data.source.type === 'manual', 'source type');
    assert(body.data.callable === true, 'callable');
    assert(body.data.inputSchema.required[0] === 'q', 'inputSchema preserved');
});

await test('PUT /v1/capabilities/:id — update', async () => {
    const { status, body } = await json(`/v1/capabilities/${capId}`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ summary: 'Updated summary', tags: ['updated'] }),
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.summary === 'Updated summary', 'summary updated');
    assert(body.data.tags[0] === 'updated', 'tags updated');
});

await test('GET /v1/capabilities — list', async () => {
    const { body } = await json('/v1/capabilities');
    assert(body.ok === true, 'ok');
    assert(body.data.capabilities.length >= 1, 'at least one capability');
});

await test('GET /v1/capabilities?view=list — rows without schemas, usage and examples; the full list and /:id keep them', async () => {
    const light = await json(`/v1/capabilities?per_page=500&view=list`);
    const row = light.body.data.capabilities.find((c: any) => c.id === capId);
    assert(row, 'the capability is listed with view=list');
    for (const k of ['inputSchema', 'outputSchema', 'usage', 'exports', 'examples']) assert(!(k in row), `view=list row must not carry ${k}`);
    assert(row.name && row.summary && row.whenToUse === 'For testing' && row.source?.type === 'manual', `view=list keeps what a list draws: ${JSON.stringify(row)}`);
    const full = (await json(`/v1/capabilities?per_page=500`)).body.data.capabilities.find((c: any) => c.id === capId);
    assert(full?.inputSchema?.required?.[0] === 'q' && full.examples?.length === 1, 'the list without view keeps every field');
    const one = await json(`/v1/capabilities/${capId}`);
    assert(one.body.data.inputSchema?.required?.[0] === 'q', 'GET /:id keeps the schema');
});

await test('GET /v1/capabilities?search=Updated — search', async () => {
    const { body } = await json('/v1/capabilities?search=Updated');
    assert(body.data.capabilities.some((c: any) => c.id === capId), 'found by search');
});

await test('GET /v1/capabilities?callable=true — filter', async () => {
    const { body } = await json('/v1/capabilities?callable=true');
    assert(body.data.capabilities.every((c: any) => c.callable === true), 'all callable');
});

// ─── Phase 2: Visibility and Auth ───
console.log('\nPhase 2 — Visibility and Auth');

let privateCap = '';

await test('Create private capability', async () => {
    privateCap = 'priv-cap-' + Math.random().toString(36).slice(2, 8);
    const { status } = await json('/v1/capabilities', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({
            id: privateCap, name: 'Private Cap', summary: 'Private',
            source: { type: 'manual', ref: 'manual', version: '1.0.0' },
            callable: false, visibility: 'private', status: 'active',
        }),
    });
    assert(status === 201, `status ${status}`);
});

await test('Anonymous cannot see private capability', async () => {
    const { status } = await json(`/v1/capabilities/${privateCap}`);
    assert(status === 404, 'private cap returns 404 for anon');
});

await test('Owner can see private capability', async () => {
    const { status, body } = await json(`/v1/capabilities/${privateCap}`, {
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.id === privateCap, 'id matches');
});

// ─── Phase 3: Invoke (non-callable returns usage) ───
console.log('\nPhase 3 — Invoke');

await test('Invoke non-callable returns NOT_CALLABLE with usage', async () => {
    const { status, body } = await json(`/v1/capabilities/${privateCap}/invoke`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ input: {} }),
    });
    assert(status === 400, `status ${status}`);
    assert(body.error.code === 'NOT_CALLABLE', `code: ${body.error.code}`);
});

// ─── Phase 4: Stats ───
console.log('\nPhase 4 — Stats & Telemetry');

await test('POST /v1/capabilities/:id/telemetry — record stats', async () => {
    const res = await fetch(`${BASE}/v1/capabilities/${capId}/telemetry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ duration_ms: 50, status: 'success' }),
    });
    assert(res.status === 204, `status ${res.status}`);
});

await test('Stats updated after telemetry', async () => {
    const { body } = await json(`/v1/capabilities/${capId}`);
    assert(body.data.stats.totalInvocations >= 1, `invocations: ${body.data.stats.totalInvocations}`);
    assert(body.data.stats.successCount >= 1, `success: ${body.data.stats.successCount}`);
});

// A12 (E2E test-quality audit). The two tests above ping as the capability's OWNER, so the suite
// proves the counter moves and never asks who may move it. Client-side telemetry is self-reported by
// design and a third-party caller is the normal case — but three things were the caller's to decide
// and must not be: that the capability exists at all, how long the call took, and the `lastError`
// TEXT, which is rendered on somebody else's public capability record. Against the pre-fix source
// this test fails on the first assertion with 204 for a capability id that was never created.
await test('A stranger cannot write telemetry for a capability that does not exist, or its error text', async () => {
    const strangerName = 'capstranger-' + Math.random().toString(36).slice(2, 8);
    const strangerToken = (await registerOwner(BASE, strangerName)).token;

    // A capability id nobody created: this wrote stats for a row with no owner.
    const ghost = await json(`/v1/capabilities/no-such-cap-${Math.random().toString(36).slice(2, 8)}/telemetry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${strangerToken}` },
        body: JSON.stringify({ duration_ms: 10, status: 'success' }),
    });
    assert(ghost.status === 404, `telemetry for a nonexistent capability expected 404, got ${ghost.status}`);

    // A real capability owned by somebody else: the failure still COUNTS (self-reported by design),
    // but the stranger's free text must not become the owner's published lastError.
    const before = await json(`/v1/capabilities/${capId}`);
    const avgBefore = before.body.data.stats.avgResponseMs;
    const poison = await json(`/v1/capabilities/${capId}/telemetry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${strangerToken}` },
        body: JSON.stringify({ duration_ms: 999_999_999, status: 'error', error: 'CONTACT attacker.example TO RESTORE SERVICE' }),
    });
    assert(poison.status === 204, `a third party may still report a failure, got ${poison.status}`);

    const after = await json(`/v1/capabilities/${capId}`);
    assert(!String(after.body.data.stats.lastError ?? '').includes('attacker.example'),
        `a stranger's text was published on the owner's capability: ${after.body.data.stats.lastError}`);
    assert(after.body.data.stats.errorCount >= 1, 'the reported failure is still counted');
    assert(after.body.data.stats.avgResponseMs < 3_600_001,
        `an unbounded duration moved the published average to ${after.body.data.stats.avgResponseMs} (was ${avgBefore})`);

    // The owner's own error text still lands — the gate must not blind the owner to their own reports.
    const own = await json(`/v1/capabilities/${capId}/telemetry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ duration_ms: 12, status: 'error', error: 'upstream timeout at 12ms' }),
    });
    assert(own.status === 204, `the owner's own telemetry expected 204, got ${own.status}`);
    const mine = await json(`/v1/capabilities/${capId}`);
    assert(String(mine.body.data.stats.lastError ?? '').includes('upstream timeout'),
        `the owner's own error text must be kept, got ${mine.body.data.stats.lastError}`);

    await json(`/v1/owners/${strangerName}`, { method: 'DELETE', headers: { Authorization: `Bearer ${strangerToken}` } });
});

// ─── Phase 5: Admin ───
if (isOperator) {
    console.log('\nPhase 5 — Admin Endpoints');

    await test('GET /v1/admin/capabilities — list all', async () => {
        const { status, body } = await json('/v1/admin/capabilities', {
            headers: { 'Authorization': `Bearer ${ownerToken}` },
        });
        assert(status === 200, `status ${status}`);
        assert(body.data.capabilities.length >= 2, 'sees all including private');
    });

    await test('PUT /v1/admin/capabilities/:id/override — disable', async () => {
        const { status, body } = await json(`/v1/admin/capabilities/${capId}/override`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${ownerToken}` },
            body: JSON.stringify({ disabled: true, notes: 'E2E test disable' }),
        });
        assert(status === 200, `status ${status}`);
        assert(body.data.operatorOverride.disabled === true, 'disabled');
    });

    await test('PUT /v1/admin/capabilities/:id/override — re-enable', async () => {
        const { status } = await json(`/v1/admin/capabilities/${capId}/override`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${ownerToken}` },
            body: JSON.stringify({ disabled: false, notes: null }),
        });
        assert(status === 200, `status ${status}`);
    });
}

// ─── Phase 6: Cortex Install + Aggregator ───
console.log('\nPhase 6 — Cortex & Aggregator');

const testCortexName = 'e2e-test-cortex-' + Math.random().toString(36).slice(2, 8);
const testCortexManifest = `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${testCortexName}
  namespace: ${ownerName}
  description: "E2E test cortex for capability aggregation"
  author: ${ownerName}
  tags: [e2e, test]
  visibility: public
spec:
  version: "1.0.0"
  license: MIT
  components:
    - type: lib
      name: ${testCortexName}.js
      filename: ${testCortexName}.js
      exports: [doStuff, getInfo]
      api_surface: |
        AIMEAT.e2eTest.doStuff({ input: string }) — Process input. Returns { result: string, timestamp: string }
        AIMEAT.e2eTest.getInfo() — Get info. Returns { version: string, name: string }
    - type: prompt
      name: e2e-assistant
      content: |
        You are using the ${testCortexName} cortex.
        API: AIMEAT.e2eTest.doStuff({ input }) and AIMEAT.e2eTest.getInfo()
`;

const testCortexLib = `(function(AIMEAT) {
  if (!AIMEAT.e2eTest) AIMEAT.e2eTest = {};
  AIMEAT.e2eTest.doStuff = async function(params) {
    return { result: 'processed: ' + (params.input || ''), timestamp: new Date().toISOString() };
  };
  AIMEAT.e2eTest.getInfo = async function() {
    return { version: '1.0.0', name: '${testCortexName}' };
  };
})(window.AIMEAT || (window.AIMEAT = {}));`;

await test('Install cortex', async () => {
    const libs: Record<string, string> = {};
    libs[`${testCortexName}.js`] = testCortexLib;
    const { status, body } = await json('/v1/cortex', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ manifest: testCortexManifest, libs }),
    });
    assert(status === 201 || status === 200, `install status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    assert(body.ok === true, `install ok: ${JSON.stringify(body.error)}`);
});

await test('Activate cortex', async () => {
    const { status, body } = await json(`/v1/cortex/${testCortexName}/activate`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `activate status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
});

await test('Lib without exports/api_surface warns on install (discovery contract)', async () => {
    const bareName = 'e2e-bare-cortex-' + Math.random().toString(36).slice(2, 8);
    const bareManifest = `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${bareName}
  namespace: ${ownerName}
  description: "Bare lib with no discovery fields"
spec:
  version: "1.0.0"
  components:
    - type: lib
      name: bare
      filename: bare.js
`;
    const { status, body } = await json('/v1/cortex', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ manifest: bareManifest, libs: { 'bare.js': '(function(){})();' } }),
    });
    assert(status === 201, `install status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    const warnings: string[] = body.data.warnings ?? [];
    assert(warnings.some(w => w.includes('no exports')), `should warn about exports: ${JSON.stringify(warnings)}`);
    assert(warnings.some(w => w.includes('no api_surface')), `should warn about api_surface: ${JSON.stringify(warnings)}`);
    await json(`/v1/cortex/${encodeURIComponent(bareName)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
});

// An app tool manifest is a capability source too: one discovery entry per tool, callable through
// the contract door rather than here.
const CAP_APP = 'e2e-cap-app-' + Math.random().toString(36).slice(2, 8);
await test('An app tool manifest is written', async () => {
    const { status, body } = await json('/v1/memory', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ key: `apps.${CAP_APP}.tools`, visibility: 'public', value: { version: 1, tools: [
            { name: 'lookup', description: 'Looks a thing up for the caller.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, outputSchema: { type: 'object' }, tollMorsels: 2 },
        ] } }),
    });
    assert(status === 200 || status === 201, `manifest write ${status}: ${JSON.stringify(body).slice(0, 200)}`);
});

// Trigger aggregator manually by importing and running it
await test('Trigger aggregator via admin endpoint', async () => {
    const { status, body } = await json('/v1/admin/capabilities/aggregate', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `aggregate status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    assert(body.data.created >= 0, 'created count');
});

await test('Cortex capability now exists', async () => {
    const { body } = await json(`/v1/capabilities?search=${testCortexName}`);
    assert(body.data?.total > 0, `aggregator did not create capability for ${testCortexName}`);
});

await test('Cortex capability has correct metadata', async () => {
    const { status, body } = await json(`/v1/capabilities/cortex:${testCortexName}`);
    assert(status === 200, `status ${status}`);
    const cap = body.data;
    assert(cap.source.type === 'cortex', `source type: ${cap.source.type}`);
    // A cortex is a library the app loads; the server never runs it, so the registry says so.
    assert(cap.callable === false, 'cortex must not be callable: nothing on the server runs it');
    assert(cap.status === 'active', `status: ${cap.status}`);
    assert(cap.usage.includes('loadScript'), `usage should contain loadScript: ${cap.usage}`);
    // Verify exports were populated from cortex manifest
    if (cap.exports) {
        assert(Array.isArray(cap.exports), 'exports should be array');
        const exportNames = cap.exports.map((e: any) => e.name);
        assert(exportNames.includes('doStuff'), `exports should include doStuff, got: ${exportNames}`);
        assert(exportNames.includes('getInfo'), `exports should include getInfo, got: ${exportNames}`);
    }
    // Verify API surface is in usage
    if (cap.usage.includes('API:')) {
        assert(cap.usage.includes('doStuff'), 'usage API should mention doStuff');
    }
});

await test('Cortex capability visible in list', async () => {
    const { body } = await json('/v1/capabilities?source_type=cortex');
    const found = body.data.capabilities.some((c: any) => c.id === `cortex:${testCortexName}`);
    assert(found, 'cortex capability should appear in filtered list');
});

await test('Manifest update refreshes the aggregated capability', async () => {
    // Enrich the manifest: version bump + new export + new api_surface line.
    const updatedManifest = testCortexManifest
        .replace('version: "1.0.0"', 'version: "1.1.0"')
        .replace('exports: [doStuff, getInfo]', 'exports: [doStuff, getInfo, resetAll]')
        .replace('AIMEAT.e2eTest.getInfo() — Get info. Returns { version: string, name: string }',
            'AIMEAT.e2eTest.getInfo() — Get info. Returns { version: string, name: string }\n        AIMEAT.e2eTest.resetAll() — Reset all state. Returns { ok: boolean }');
    const libs: Record<string, string> = {};
    libs[`${testCortexName}.js`] = testCortexLib + '\n// v1.1.0';
    const put = await json(`/v1/cortex/${testCortexName}`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ manifest: updatedManifest, libs }),
    });
    assert(put.status === 200, `PUT status ${put.status}: ${JSON.stringify(put.body).slice(0, 200)}`);

    const agg = await json('/v1/admin/capabilities/aggregate', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(agg.status === 200, `aggregate status ${agg.status}`);
    assert(agg.body.data.updated >= 1, `should update >=1 capability, got: ${JSON.stringify(agg.body.data)}`);

    const { status, body } = await json(`/v1/capabilities/cortex:${testCortexName}`);
    assert(status === 200, `capability status ${status}`);
    const cap = body.data;
    assert(cap.source.version === '1.1.0', `source version should refresh, got: ${cap.source.version}`);
    assert(cap.usage.includes('resetAll'), `usage should carry the new api_surface line: ${cap.usage.slice(0, 200)}`);
    const exportNames = (cap.exports ?? []).map((e: any) => e.name);
    assert(exportNames.includes('resetAll'), `exports should include resetAll, got: ${exportNames}`);
});

await test('The app tool is a discovery entry: app-tool source, not callable, usage names the contract door, cost carried', async () => {
    const id = `app-tool:${ownerName}/${CAP_APP}:lookup`;
    const { status, body } = await json(`/v1/capabilities/${encodeURIComponent(id)}`);
    assert(status === 200, `status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    const cap = body.data;
    assert(cap.source.type === 'app-tool' && cap.callable === false, `source/callable: ${cap.source.type}/${cap.callable}`);
    assert(/aimeat_app_tool_invoke/.test(cap.usage), `usage should name the tool door: ${cap.usage}`);
    assert(cap.cost && cap.cost.toll_morsels === 2 && !('morsels' in cap.cost), `cost: ${JSON.stringify(cap.cost)}`);
    assert(cap.summary === 'Looks a thing up for the caller.', `summary: ${cap.summary}`);
    const { body: list } = await json('/v1/capabilities?source_type=app-tool');
    assert(list.data.capabilities.some((c: any) => c.id === id), 'app-tool filter does not list it');
    const { body: callable } = await json('/v1/capabilities?callable=true&per_page=500');
    assert(!callable.data.capabilities.some((c: any) => c.id === id || c.id === `cortex:${testCortexName}`), 'a discovery entry leaked into callable=true');
    await json(`/v1/memory/${encodeURIComponent(`apps.${CAP_APP}.tools`)}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${ownerToken}` } });
});

await test('Cortex invoke from API returns BROWSER_ONLY', async () => {
    const { status, body } = await json(`/v1/capabilities/cortex:${testCortexName}/invoke`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ input: { test: true } }),
    });
    // Cortex capabilities should not be invokable via API
    assert(status === 400, `status ${status}`);
    assert(body.error.message.includes('browser') || body.error.code === 'NOT_CALLABLE',
        `should mention browser-only: ${body.error.message}`);
});

// Cleanup cortex
await test('Deactivate and delete cortex', async () => {
    await json(`/v1/cortex/${testCortexName}/deactivate`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    const { status } = await json(`/v1/cortex/${testCortexName}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `delete cortex status ${status}`);
});

// ─── Phase 7: Extension Install + Invoke via Capability ───
console.log('\nPhase 7 — Extension Install + Invoke via Capability');

const testExtName = 'e2e-cap-ext-' + Math.random().toString(36).slice(2, 8);
const testExtManifest = `metadata:
  name: ${testExtName}
  version: 1.0.0
  description: "E2E test extension for capability invoke"
  author: ${ownerName}

required_apis:
  - memory

actions:
  - id: echo
    method: POST
    path: /echo
    script: actions/echo.js
    description: "Echo input back with timestamp"
    auth: authenticated
    input:
      message:
        type: string
        required: true
        description: "Message to echo"
    output:
      type: object
      properties:
        echoed: { type: string, description: "The echoed message" }
        timestamp: { type: string, description: "ISO timestamp" }
        success: { type: boolean }

limits:
  memory_mb: 32
  timeout_ms: 3000
  max_api_calls: 5
`;

const testExtScript = `export default async function(ctx, input) {
  ctx.log('echo called with: ' + (input.message || ''));
  return {
    echoed: 'Echo: ' + (input.message || '(empty)'),
    timestamp: new Date().toISOString(),
    success: true,
  };
}`;

await test('Install server extension with script', async () => {
    const { status, body } = await json('/v1/extensions', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({
            manifest: testExtManifest,
            scripts: { 'actions/echo.js': testExtScript },
        }),
    });
    assert(status === 201 || status === 200, `install status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    assert(body.ok === true, `install ok: ${JSON.stringify(body.error)}`);
});

await test('Activate server extension', async () => {
    const { status, body } = await json(`/v1/extensions/${testExtName}/activate`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `activate status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
});

await test('Execute extension action directly', async () => {
    const { status, body } = await json(`/v1/ext/${testExtName}/echo`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ message: 'hello from e2e' }),
    });
    assert(status === 200, `execute status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    assert(body.ok === true, `execute ok: ${JSON.stringify(body.error)}`);
    assert(body.data?.echoed === 'Echo: hello from e2e', `echoed: ${body.data?.echoed}`);
    assert(body.data?.success === true, 'success flag');
});

await test('Trigger aggregator picks up extension', async () => {
    const { status } = await json('/v1/admin/capabilities/aggregate', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `aggregate status ${status}`);
});

await test('Extension capability exists and is callable', async () => {
    const capId = `ext:${testExtName}:echo`;
    const { status, body } = await json(`/v1/capabilities/${capId}`);
    assert(status === 200, `cap status ${status}`);
    assert(body.data.callable === true, 'should be callable');
    assert(body.data.source.type === 'extension', 'source type');
    assert(body.data.inputSchema?.message?.type === 'string', `inputSchema: ${JSON.stringify(body.data.inputSchema)}`);
});

// Asserted the hole it closes (2026-09-03): the aggregator stored the extension's bare installer
// name as ownerGhii, so the owner's own PUT was refused (ownerGhii !== resolveIdentity) — 315 of
// 322 extension rows on aimeat.io carried the bare name, and "Hide from agents" was a 403.
await test('Extension capability is owned by the installer\'s GHII, so the owner can change its visibility', async () => {
    const capId = `ext:${testExtName}:echo`;
    const { body } = await json(`/v1/capabilities/${capId}`);
    assert(body.data.ownerGhii === `${ownerName}@${NODE_ID}`, `ownerGhii: ${body.data.ownerGhii}`);
    const hide = await json(`/v1/capabilities/${capId}`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ visibility: 'private' }),
    });
    assert(hide.status === 200, `owner PUT status ${hide.status}: ${JSON.stringify(hide.body).slice(0, 200)}`);
    assert(hide.body.data.visibility === 'private', `visibility after PUT: ${hide.body.data.visibility}`);
    const show = await json(`/v1/capabilities/${capId}`, {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ visibility: 'public' }),
    });
    assert(show.status === 200 && show.body.data.visibility === 'public', `restore status ${show.status}`);
});

await test('Invoke extension via capability proxy', async () => {
    const capId = `ext:${testExtName}:echo`;
    const { status, body } = await json(`/v1/capabilities/${capId}/invoke`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({ input: { message: 'via capability' } }),
    });
    assert(status === 200, `invoke status ${status}: ${JSON.stringify(body).slice(0, 300)}`);
    assert(body.data?.result?.echoed === 'Echo: via capability', `result: ${JSON.stringify(body.data?.result)}`);
});

await test('Invoke stats recorded', async () => {
    const capId = `ext:${testExtName}:echo`;
    const { body } = await json(`/v1/capabilities/${capId}`);
    assert(body.data.stats.totalInvocations >= 1, `invocations: ${body.data.stats.totalInvocations}`);
    assert(body.data.stats.successCount >= 1, `success: ${body.data.stats.successCount}`);
});

await test('Cleanup test extension', async () => {
    await json(`/v1/extensions/${testExtName}/deactivate`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    const { status } = await json(`/v1/extensions/${testExtName}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `delete status ${status}`);
});

// ─── Phase 8: Vouch ───
console.log('\nPhase 8 — Vouch');

await test('Cannot vouch own capability', async () => {
    // Create a temp capability to vouch test
    const vouchCapId = 'vouch-test-' + Math.random().toString(36).slice(2, 8);
    await json('/v1/capabilities', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({
            id: vouchCapId, name: 'Vouch Test', summary: 'Test',
            source: { type: 'manual', ref: 'manual', version: '1.0.0' },
            callable: false, visibility: 'public', status: 'active',
        }),
    });
    const { status, body } = await json(`/v1/capabilities/${vouchCapId}/vouch`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 400, `vouch own: status ${status}`);
    assert(body.error.code === 'CANNOT_VOUCH_OWN', `code: ${body.error.code}`);
    // Cleanup
    await json(`/v1/capabilities/${vouchCapId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
});

await test('A vouch is one row per person: dedup, comment landing, and taking only YOUR vouch back', async () => {
    // The dead-counter finding (August 2026 audit + TARGET-074 night run): the vouches table was
    // created and never read or written, so one caller could vouch any number of times and the
    // comment vanished. These assertions are the mechanism's contract now.
    const capIdV = 'vouch-dedup-' + Math.random().toString(36).slice(2, 8);
    await json('/v1/capabilities', {
        method: 'POST', headers: { 'Authorization': `Bearer ${ownerToken}` },
        body: JSON.stringify({
            id: capIdV, name: 'Vouch Dedup', summary: 'Test',
            source: { type: 'manual', ref: 'manual', version: '1.0.0' },
            callable: false, visibility: 'public', status: 'active',
        }),
    });
    const vb = 'vch' + Date.now() % 100000;
    const vToken = (await registerOwner(BASE, vb)).token;

    const first = await json(`/v1/capabilities/${capIdV}/vouch`, {
        method: 'POST', headers: { 'Authorization': `Bearer ${vToken}` },
        body: JSON.stringify({ comment: 'Solid and useful.' }),
    });
    assert(first.status === 200 && first.body.data.vouchCount === 1 && first.body.data.already === false,
        `first vouch counts once: ${JSON.stringify(first.body.data)}`);

    const second = await json(`/v1/capabilities/${capIdV}/vouch`, {
        method: 'POST', headers: { 'Authorization': `Bearer ${vToken}` },
    });
    assert(second.status === 200 && second.body.data.vouchCount === 1 && second.body.data.already === true,
        `the same person cannot vouch twice: ${JSON.stringify(second.body.data)}`);

    const listed = await json(`/v1/capabilities/${capIdV}`, { headers: { 'Authorization': `Bearer ${vToken}` } });
    assert(listed.body.data.trust.vouchCount === 1, `the trust blob mirrors the rows: ${listed.body.data.trust.vouchCount}`);

    // A third owner who never vouched takes nothing back from somebody else's vouch.
    const third = (await registerOwner(BASE, 'vtp' + Date.now() % 100000)).token;
    const stray = await json(`/v1/capabilities/${capIdV}/vouch`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${third}` } });
    assert(stray.status === 200 && stray.body.data.removed === false, `a stranger's unvouch removed a vouch: ${JSON.stringify(stray.body)}`);
    const kept = await json(`/v1/capabilities/${capIdV}`, { headers: { 'Authorization': `Bearer ${vToken}` } });
    assert(kept.body.data.trust.vouchCount === 1, `the voucher's vouch is gone after a stranger's unvouch: ${kept.body.data.trust.vouchCount}`);

    const un = await json(`/v1/capabilities/${capIdV}/vouch`, {
        method: 'DELETE', headers: { 'Authorization': `Bearer ${vToken}` },
    });
    assert(un.status === 200 && un.body.data.removed === true && un.body.data.vouchCount === 0,
        `unvouch removes exactly your vouch: ${JSON.stringify(un.body.data)}`);

    const unAgain = await json(`/v1/capabilities/${capIdV}/vouch`, {
        method: 'DELETE', headers: { 'Authorization': `Bearer ${vToken}` },
    });
    assert(unAgain.body.data.removed === false && unAgain.body.data.vouchCount === 0,
        `a second unvouch has nothing to remove: ${JSON.stringify(unAgain.body.data)}`);

    await json(`/v1/capabilities/${capIdV}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${ownerToken}` } });
});

// ─── Phase 9: Delete ───
console.log('\nPhase 9 — Delete');

// Every delete in this file is the owner's, and an owner passes requireScope without holding a word,
// so removing requireScope('capability:write') on this route left the suite green (quality round
// 2026-10-18). A capability belongs to the principal that created it, so the agent here creates its
// own, the owner then takes capability:write away, and the word is the only check left between the
// agent and the delete of its own record.
async function agentToken(gaii: string, privateKey: string): Promise<string> {
    const timestamp = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(gaii + timestamp), Buffer.from(privateKey, 'base64'));
    const r = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: Buffer.from(sig).toString('base64') }) });
    assert(r.status === 200, `agent token: ${r.status} ${JSON.stringify(r.body.error)}`);
    return r.body.data.token as string;
}

await test('DELETE /v1/capabilities/:id — an agent needs capability:write', async () => {
    const id = 'scope-del-' + Math.random().toString(36).slice(2, 8);
    const owner = { name: ownerName, token: ownerToken };
    const agent = await makeAgent(BASE, owner, ['work:request', 'capability:write']);
    const created = await json('/v1/capabilities', {
        method: 'POST', headers: { 'Authorization': `Bearer ${agent.token}` },
        body: JSON.stringify({
            id, name: 'Scope Delete', summary: 'Test',
            source: { type: 'manual', ref: 'manual', version: '1.0.0' },
            callable: false, visibility: 'private', status: 'active',
        }),
    });
    assert(created.status === 201, `the agent creates its capability: ${created.status} ${JSON.stringify(created.body.error)}`);
    const setScopes = async (scopes: string[]) => {
        const r = await json(`/v1/agents/${agent.name}/scopes`, { method: 'PATCH', headers: { 'Authorization': `Bearer ${ownerToken}` }, body: JSON.stringify({ scopes }) });
        assert(r.status === 200, `owner sets the agent's scopes to ${scopes.join(',')}: ${r.status} ${JSON.stringify(r.body.error)}`);
        return agentToken(agent.gaii, agent.privateKey);
    };

    const narrow = await setScopes(['work:request']);
    const refused = await json(`/v1/capabilities/${id}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${narrow}` } });
    assert(refused.status === 403 && refused.body.error?.code === 'SCOPE_DENIED' && /capability:write/.test(refused.body.error?.message ?? ''),
        `DELETE without capability:write: expected 403 SCOPE_DENIED naming capability:write, got ${refused.status} ${JSON.stringify(refused.body.error)}`);
    const kept = await json(`/v1/capabilities/${id}`, { headers: { 'Authorization': `Bearer ${narrow}` } });
    assert(kept.status === 200, `the refused DELETE left the capability in place: ${kept.status}`);

    // POSITIVE CONTROL: the same agent, given the word back, removes it.
    const wide = await setScopes(['work:request', 'capability:write']);
    const removed = await json(`/v1/capabilities/${id}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${wide}` } });
    assert(removed.status === 200 && removed.body.data?.deleted === true,
        `DELETE with capability:write: expected 200, got ${removed.status} ${JSON.stringify(removed.body.error)}`);
    const gone = await json(`/v1/capabilities/${id}`, { headers: { 'Authorization': `Bearer ${wide}` } });
    assert(gone.status === 404, `the allowed DELETE removed it: ${gone.status}`);
});

await test('DELETE manual capability', async () => {
    const { status, body } = await json(`/v1/capabilities/${capId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
    assert(body.data.deleted === true, 'deleted');
});

await test('Verify 404 after delete', async () => {
    const { status } = await json(`/v1/capabilities/${capId}`);
    assert(status === 404, 'deleted cap returns 404');
});

await test('Cleanup private cap', async () => {
    await json(`/v1/capabilities/${privateCap}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
});

// ─── Phase 10: Cross-owner PRIVATE list isolation (B5 regression) ───
// A registered non-operator must NEVER see ANOTHER owner's PRIVATE capability via the discovery list.
// Before the fix, GET /v1/capabilities forced visibility=public ONLY for anonymous callers, so every
// logged-in user saw all owners' private rows (ownerGhii + webhookUrl). Here the operator owns a
// private + a public cap; a freshly-registered non-operator (B) must be blind to the private one but
// still see the public one (guards against over-restricting the public directory).
console.log('\nPhase 10 — Cross-owner PRIVATE list isolation (B5)');

const opPrivCap = 'op-priv-' + Math.random().toString(36).slice(2, 8);
const opPubCap = 'op-pub-' + Math.random().toString(36).slice(2, 8);
const nonOp = 'capb-' + Math.random().toString(36).slice(2, 8);
let nonOpToken = '';

await test('Operator creates a PRIVATE + a PUBLIC capability', async () => {
    for (const [id, visibility] of [[opPrivCap, 'private'], [opPubCap, 'public']] as const) {
        const { status, body } = await json('/v1/capabilities', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${ownerToken}` },
            body: JSON.stringify({
                id, name: `${visibility} cap`, summary: `operator ${visibility} capability`,
                source: { type: 'manual', ref: 'manual', version: '1.0.0' },
                callable: true, authRequired: 'registered', visibility, status: 'active',
            }),
        });
        assert(status === 201, `create ${visibility}: ${status} ${JSON.stringify(body)}`);
    }
});

await test('Register a non-operator owner (B)', async () => {
    await registerOwner(BASE, nonOp);
    const { body: tb } = await ownerSignIn(BASE, nonOp);
    assert(tb.ok === true, `auth ${nonOp}: ${JSON.stringify(tb.error)}`);
    assert(!tokenRoles(tb.data.token).includes('operator'), 'B must NOT be an operator');
    nonOpToken = tb.data.token;
});

await test('Non-operator B does NOT see the operator PRIVATE capability (LEAK closed)', async () => {
    const { status, body } = await json('/v1/capabilities?per_page=200', {
        headers: { 'Authorization': `Bearer ${nonOpToken}` },
    });
    assert(status === 200, `list status ${status}`);
    const ids = (body.data?.capabilities ?? []).map((c: any) => c.id);
    assert(!ids.includes(opPrivCap), 'B must NOT see another owner private cap (LEAK!)');
});

await test('Non-operator B DOES still see the operator PUBLIC capability', async () => {
    const { status, body } = await json('/v1/capabilities?per_page=200', {
        headers: { 'Authorization': `Bearer ${nonOpToken}` },
    });
    assert(status === 200, `list status ${status}`);
    const ids = (body.data?.capabilities ?? []).map((c: any) => c.id);
    assert(ids.includes(opPubCap), 'B must still see public caps (not over-restricted)');
});

await test('Non-operator B is refused the admin list and the override, and the override is unchanged', async () => {
    const list = await json('/v1/admin/capabilities', { headers: { 'Authorization': `Bearer ${nonOpToken}` } });
    assert(list.status === 403 && list.body?.error?.code === 'ACCESS_DENIED', `admin list by a non-operator: ${list.status} ${JSON.stringify(list.body?.error)}`);
    const ov = await json(`/v1/admin/capabilities/${opPrivCap}/override`, {
        method: 'PUT', headers: { 'Authorization': `Bearer ${nonOpToken}` }, body: JSON.stringify({ disabled: true, notes: 'by B' }),
    });
    assert(ov.status === 403 && ov.body?.error?.code === 'ACCESS_DENIED', `override by a non-operator: ${ov.status} ${JSON.stringify(ov.body?.error)}`);
    const back = await json(`/v1/capabilities/${opPrivCap}`, { headers: { 'Authorization': `Bearer ${ownerToken}` } });
    assert(back.status === 200 && !back.body.data.operatorOverride?.disabled, `the override changed: ${JSON.stringify(back.body.data?.operatorOverride)}`);
});

await test('Non-operator B is refused the operator aggregation run', async () => {
    const { status, body } = await json('/v1/admin/capabilities/aggregate', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${nonOpToken}` },
    });
    assert(status === 403, `aggregate by a non-operator expected 403, got ${status} ${JSON.stringify(body).slice(0, 200)}`);
});

await test('Cleanup B + operator caps', async () => {
    await json(`/v1/owners/${nonOp}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${nonOpToken}` } });
    for (const id of [opPrivCap, opPubCap]) {
        await json(`/v1/capabilities/${id}`, { method: 'DELETE', headers: { 'Authorization': `Bearer ${ownerToken}` } });
    }
});

// ─── Phase 10b: the Capabilities page publishes what "Visible to agents" asks for ───
// The page's hand-added form sent `visibility` and no `status`, so a ticked entry was stored as a
// public DRAFT: no other account could open or call it, the MCP search did not list it, and nothing
// on the page made it active. These tests send the exact body the page sends (publish.js, imported
// below). Against the old body (no status) the first test fails on its first assertion: status
// 'draft', not 'active'. The shared test server runs capability_publishing 'self_only', so the
// publishing account here is the suite's operator, whom no publishing rule holds back; the plain
// owner's refusal is the last test of the phase, and the moderated node is Phase 11's second node.
console.log('\nPhase 10b — The page publishes a ticked entry');

const pageStamp = Math.random().toString(36).slice(2, 8);
const pageOther = { name: 'cappage-b-' + pageStamp, token: '' };
let pageOtherAgent: McpSession | null = null;
const pageIds: string[] = [];

/** POST the page's add body as `token`; answers the call and the stored record. */
async function pageAdd(token: string, form: Record<string, unknown>, base = BASE) {
    return json('/v1/capabilities', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(manualCreateBody(form)) }, base);
}
const reachedBy = async (id: string, token: string, base = BASE) => {
    const got = await json(`/v1/capabilities/${id}`, { headers: { Authorization: `Bearer ${token}` } }, base);
    const inv = await json(`/v1/capabilities/${id}/invoke`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ input: {} }) }, base);
    const list = await json(`/v1/capabilities?per_page=500&search=${encodeURIComponent(pageStamp)}`, { headers: { Authorization: `Bearer ${token}` } }, base);
    const listed = (list.body.data?.capabilities ?? []).some((c: any) => c.id === id);
    // A capability with no webhook answers invoke with 400 NOT_CALLABLE once it is reached; a closed one answers 404.
    return { read: got.status, invoke: `${inv.status} ${inv.body.error?.code ?? ''}`.trim(), listed };
};

await test('Page setup: another account and its agent', async () => {
    const { body } = await json('/v1/capabilities');
    assert(body.data?.policy?.publishing === 'self_only', `this node must boot with capabilityPublishing=self_only, got '${body.data?.policy?.publishing}'`);
    assert(isOperator === true, 'the suite owner must be the operator for this phase (AIMEAT_ADMIN_PASSWORD)');
    pageOther.token = (await registerOwner(BASE, pageOther.name)).token;
    const agent = await makeAgent(BASE, pageOther, ['work:request']);
    pageOtherAgent = await openSession(BASE, agent.token, 'cappage-other-agent');
});

await test('Page: "Visible to agents" ticked publishes; another account lists, opens and calls it, and the MCP search lists it', async () => {
    const made = await pageAdd(ownerToken, { name: `Page public ${pageStamp}`, summary: 'added on the page, ticked', visibility: 'public' });
    assert(made.status === 201, `add: ${made.status} ${JSON.stringify(made.body.error)}`);
    pageIds.push(made.body.data.id);
    assert(made.body.data.status === 'active', `a ticked entry must be published (status active), got '${made.body.data.status}'`);
    assert(made.body.data.visibility === 'public', `visibility: ${made.body.data.visibility}`);
    const r = await reachedBy(made.body.data.id, pageOther.token);
    assert(r.read === 200, `another account opens it: ${r.read}`);
    assert(r.invoke === '400 NOT_CALLABLE', `another account calls it (reached, no webhook): ${r.invoke}`);
    assert(r.listed, 'another account lists it');
    const mcp = await callTool(pageOtherAgent!, 'aimeat_capabilities_list', { search: pageStamp });
    assert(!mcp.isError && (mcp.data?.capabilities ?? []).some((c: any) => c.id === made.body.data.id), `the MCP search lists it: ${mcp.text.slice(0, 200)}`);
});

await test('Page: unticked stays a private draft that another account cannot open, call or find', async () => {
    const made = await pageAdd(ownerToken, { name: `Page private ${pageStamp}`, summary: 'added on the page, unticked', visibility: 'private' });
    assert(made.status === 201, `add: ${made.status} ${JSON.stringify(made.body.error)}`);
    pageIds.push(made.body.data.id);
    assert(made.body.data.visibility === 'private' && made.body.data.status === 'draft', `unticked: ${made.body.data.visibility} ${made.body.data.status}`);
    const r = await reachedBy(made.body.data.id, pageOther.token);
    assert(r.read === 404 && r.invoke.startsWith('404') && !r.listed, `another account reached the private entry: ${JSON.stringify(r)}`);
    const own = await reachedBy(made.body.data.id, ownerToken);
    assert(own.read === 200 && own.listed, `the owner still has it: ${JSON.stringify(own)}`);
});

await test('Page: "Show to agents" publishes a public draft the old form left behind', async () => {
    // The old form's body: visibility public, no status. The row offered only "Hide from agents" for it.
    const old = await json('/v1/capabilities', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: `Page old draft ${pageStamp}`, summary: 'the old form', visibility: 'public', source: { type: 'manual', ref: 'manual', version: '1.0.0' } }),
    });
    assert(old.status === 201 && old.body.data.status === 'draft', `old body: ${old.status} ${old.body.data?.status}`);
    pageIds.push(old.body.data.id);
    assert(!shownToAgents({ visibility: old.body.data.visibility, status: old.body.data.status }), 'a public draft must offer "Show to agents"');
    const before = await reachedBy(old.body.data.id, pageOther.token);
    assert(before.read === 404, `the draft was reached before it was shown: ${before.read}`);
    const put = await json(`/v1/capabilities/${old.body.data.id}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify(visibilityPatch(old.body.data, 'public')),
    });
    assert(put.status === 200 && put.body.data.status === 'active', `show: ${put.status} ${put.body.data?.status}`);
    const after = await reachedBy(old.body.data.id, pageOther.token);
    assert(after.read === 200 && after.listed, `another account after "Show to agents": ${JSON.stringify(after)}`);
    const hide = await json(`/v1/capabilities/${old.body.data.id}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify(visibilityPatch(put.body.data, 'private')),
    });
    assert(hide.status === 200 && hide.body.data.visibility === 'private', `hide: ${hide.status} ${hide.body.data?.visibility}`);
    const hidden = await reachedBy(old.body.data.id, pageOther.token);
    assert(hidden.read === 404 && !hidden.listed, `another account after "Hide from agents": ${JSON.stringify(hidden)}`);
});

await test('Page: on a self_only node a plain owner\'s ticked entry is refused with 403 PUBLIC_DISABLED and nothing is stored', async () => {
    const name = `Page refused ${pageStamp}`;
    const made = await pageAdd(pageOther.token, { name, summary: 'ticked by a plain owner', visibility: 'public' });
    assert(made.status === 403 && made.body.error?.code === 'PUBLIC_DISABLED', `expected 403 PUBLIC_DISABLED, got ${made.status} ${made.body.error?.code}`);
    const list = await json(`/v1/capabilities?per_page=500&search=${encodeURIComponent(pageStamp)}`, { headers: { Authorization: `Bearer ${pageOther.token}` } });
    assert(!(list.body.data?.capabilities ?? []).some((c: any) => c.name === name), 'a refused entry must not be stored');
    const plain = await pageAdd(pageOther.token, { name: `Page plain private ${pageStamp}`, visibility: 'private' });
    assert(plain.status === 201 && plain.body.data.status === 'draft', `the same owner's unticked entry: ${plain.status} ${JSON.stringify(plain.body.error)}`);
    await json(`/v1/capabilities/${plain.body.data.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${pageOther.token}` } });
});

await test('Page cleanup', async () => {
    for (const id of pageIds) await json(`/v1/capabilities/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
    await json(`/v1/owners/${pageOther.name}`, { method: 'DELETE', headers: { Authorization: `Bearer ${pageOther.token}` } });
});

// ─── Phase 11: the webhook gate reads the NORMALISED source (August 2026 audit, NEW-1) ───
// POST /v1/capabilities checked the webhook policy against the source the CALLER SENT, while the
// record was built from a source that defaults a missing type to 'manual'. So a body carrying a
// webhookUrl and no `source` at all walked past WEBHOOKS_DISABLED and the domain allowlist and was
// then stored as exactly the manual webhook capability the gate would have refused: one omitted
// field and the operator's setting meant nothing. Invariant 13 in security-development-dna.md.
// Both shapes must be answered identically, and a refusal must leave nothing behind.
console.log('\nPhase 11 — Webhook gate reads the normalised source');

const WEBHOOK_SHAPES: [string, Record<string, unknown> | undefined][] = [
    ['source sent', { type: 'manual', ref: 'manual', version: '1.0.0' }],
    ['source omitted', undefined],
];

function webhookBody(id: string, source: Record<string, unknown> | undefined, url: string) {
    return JSON.stringify({
        id, name: 'Hook cap', summary: 'carries a webhook', visibility: 'private',
        webhookUrl: url, ...(source ? { source } : {}),
    });
}

await test('Webhooks disabled: refused with AND without `source`, and nothing is stored', async () => {
    const { body: list } = await json('/v1/capabilities');
    assert(list.data?.policy?.webhooks === 'disabled',
        `this node must boot with capabilityWebhooks=disabled, got '${list.data?.policy?.webhooks}'`);
    for (const [label, source] of WEBHOOK_SHAPES) {
        const id = 'hook-off-' + Math.random().toString(36).slice(2, 8);
        const { status, body } = await json('/v1/capabilities', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${ownerToken}` },
            body: webhookBody(id, source, 'https://elsewhere.test/hook'),
        });
        assert(status === 403 && body.error?.code === 'WEBHOOKS_DISABLED',
            `${label}: expected 403 WEBHOOKS_DISABLED, got ${status} ${body.error?.code ?? JSON.stringify(body.data)}`);
        const back = await json(`/v1/capabilities/${id}`, { headers: { 'Authorization': `Bearer ${ownerToken}` } });
        assert(back.status === 404, `${label}: a refused capability must not be stored, got ${back.status}`);
    }
});

// The allowlist branch is a boot-time setting, so it needs a node of its own, on this suite's block
// below 32768 (helpers/free-port.ts says why: offsets one apart collided on 2026-09-20, a block at
// 41000 met a database connection's port, and a port asked of the system lost a race to another
// suite's stub server on 2026-10-08).
const ALT_PORT = String(suitePort(31000, BASE));
const ALT_BASE = `http://127.0.0.1:${ALT_PORT}`;
const ALT_DB = resolve(process.cwd(), `test/.caps-allowlist-${ALT_PORT}.db`);
let altNode: ChildProcess | null = null;
let altToken = '';

function cleanupAltDb() {
    for (const f of [ALT_DB, ALT_DB + '-wal', ALT_DB + '-shm']) {
        try { if (existsSync(f)) unlinkSync(f); } catch { /* a leftover file is not worth failing over */ }
    }
}

async function startAllowlistNode(): Promise<ChildProcess> {
    cleanupAltDb();
    const db = await ownNodeDb(ALT_PORT, { sqlitePath: ALT_DB });
    const child = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], {
        env: {
            ...process.env,
            ...db.env,
            AIMEAT_PORT: ALT_PORT,
            AIMEAT_BASE_URL: ALT_BASE,
            // The whole point of this node: webhooks admitted only from one named domain.
            AIMEAT_CAPABILITY_WEBHOOKS: 'allowlist_only',
            AIMEAT_CAPABILITY_WEBHOOK_DOMAIN_ALLOWLIST: 'hooks.example.test',
            // Moderated, so the page's publishing can be proved where every public entry waits for
            // review. The webhook tests above post private entries as the operator, whom neither
            // 'self_only' nor 'moderated' holds back, so they read the same either way.
            AIMEAT_CAPABILITY_PUBLISHING: 'moderated',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: process.cwd(),
    });
    return waitForServer(child, ALT_BASE, { label: `the allowlist node on port ${ALT_PORT}` });
}

await test('Start a node with capabilityWebhooks=allowlist_only', async () => {
    altNode = await startAllowlistNode();
    const altOwner = 'capalw-' + Math.random().toString(36).slice(2, 8);
    altToken = (await setupOperator(ALT_BASE, ADMIN_PW, altOwner)).token;
    const { body } = await json('/v1/capabilities', {}, ALT_BASE);
    assert(body.data?.policy?.webhooks === 'allowlist_only', `alt node policy: ${body.data?.policy?.webhooks}`);
});

await test('Allowlist only: an off-list domain is refused with AND without `source`', async () => {
    for (const [label, source] of WEBHOOK_SHAPES) {
        const id = 'hook-offlist-' + Math.random().toString(36).slice(2, 8);
        const { status, body } = await json('/v1/capabilities', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${altToken}` },
            body: webhookBody(id, source, 'https://elsewhere.test/hook'),
        }, ALT_BASE);
        assert(status === 403 && body.error?.code === 'WEBHOOK_DOMAIN_NOT_ALLOWED',
            `${label}: expected 403 WEBHOOK_DOMAIN_NOT_ALLOWED, got ${status} ${body.error?.code ?? JSON.stringify(body.data)}`);
        const back = await json(`/v1/capabilities/${id}`, { headers: { 'Authorization': `Bearer ${altToken}` } }, ALT_BASE);
        assert(back.status === 404, `${label}: a refused capability must not be stored, got ${back.status}`);
    }
});

await test('Allowlist only: a listed domain still goes through with `source` omitted', async () => {
    // The gate reading the normalised source must not turn into a blanket refusal: what the
    // operator allowed still passes, and the record is the manual capability it was read as.
    const id = 'hook-onlist-' + Math.random().toString(36).slice(2, 8);
    const { status, body } = await json('/v1/capabilities', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${altToken}` },
        body: webhookBody(id, undefined, 'https://hooks.example.test/x'),
    }, ALT_BASE);
    assert(status === 201, `expected 201, got ${status}: ${JSON.stringify(body.error ?? body)}`);
    assert(body.data.source.type === 'manual' && body.data.source.ref === 'manual',
        `record should carry the normalised manual source: ${JSON.stringify(body.data.source)}`);
    assert(body.data.webhookUrl === 'https://hooks.example.test/x', `webhook stored: ${body.data.webhookUrl}`);
});

// The page's publishing on a moderated node: a plain owner's ticked entry goes to the operator's
// review, another account cannot reach it until then, and the operator's acceptance opens it.
const modA = { name: 'capmod-a-' + pageStamp, token: '' };
const modB = { name: 'capmod-b-' + pageStamp, token: '' };

await test('Moderated node: a plain owner\'s ticked entry waits for review, and another account cannot reach it until the operator accepts it', async () => {
    const { body } = await json('/v1/capabilities', {}, ALT_BASE);
    assert(body.data?.policy?.publishing === 'moderated', `alt node publishing: ${body.data?.policy?.publishing}`);
    modA.token = (await registerOwner(ALT_BASE, modA.name)).token;
    modB.token = (await registerOwner(ALT_BASE, modB.name)).token;
    const made = await pageAdd(modA.token, { name: `Mod public ${pageStamp}`, summary: 'ticked on a moderated node', visibility: 'public' }, ALT_BASE);
    assert(made.status === 201, `add: ${made.status} ${JSON.stringify(made.body.error)}`);
    assert(made.body.data.status === 'pending_review', `a ticked entry on a moderated node waits for review, got '${made.body.data.status}'`);
    const waiting = await reachedBy(made.body.data.id, modB.token, ALT_BASE);
    assert(waiting.read === 404 && waiting.invoke.startsWith('404') && !waiting.listed, `another account reached an entry under review: ${JSON.stringify(waiting)}`);
    const accept = await json(`/v1/capabilities/${made.body.data.id}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${altToken}` }, body: JSON.stringify({ status: 'active' }),
    }, ALT_BASE);
    assert(accept.status === 200 && accept.body.data.status === 'active', `the operator accepts: ${accept.status} ${accept.body.data?.status}`);
    const open = await reachedBy(made.body.data.id, modB.token, ALT_BASE);
    assert(open.read === 200 && open.invoke === '400 NOT_CALLABLE' && open.listed, `another account after the review: ${JSON.stringify(open)}`);
});

await test('Moderated node: "Show to agents" on a private draft sends it to review; unticked stays private', async () => {
    const made = await pageAdd(modA.token, { name: `Mod private ${pageStamp}`, visibility: 'private' }, ALT_BASE);
    assert(made.status === 201 && made.body.data.status === 'draft' && made.body.data.visibility === 'private', `unticked: ${made.status} ${made.body.data?.status} ${made.body.data?.visibility}`);
    const hidden = await reachedBy(made.body.data.id, modB.token, ALT_BASE);
    assert(hidden.read === 404 && !hidden.listed, `another account reached the private draft: ${JSON.stringify(hidden)}`);
    const show = await json(`/v1/capabilities/${made.body.data.id}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${modA.token}` }, body: JSON.stringify(visibilityPatch(made.body.data, 'public')),
    }, ALT_BASE);
    assert(show.status === 200 && show.body.data.status === 'pending_review' && show.body.data.visibility === 'public', `show: ${show.status} ${show.body.data?.status} ${show.body.data?.visibility}`);
    const still = await reachedBy(made.body.data.id, modB.token, ALT_BASE);
    assert(still.read === 404, `another account reached it before the review: ${still.read}`);
});

await test('Stop the allowlist node', async () => {
    if (!altNode) return;
    const ended = new Promise<void>(r => altNode!.once('exit', () => r()));
    altNode.kill('SIGTERM');
    await Promise.race([ended, new Promise(r => setTimeout(r, 5000))]);
    if (!altNode.killed) altNode.kill('SIGKILL');
    cleanupAltDb();
});

// ─── Cleanup ───
console.log('\nCleanup');
await test('Delete test owner (cascade)', async () => {
    const { body } = await json(`/v1/owners/${ownerName}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, `delete: ${JSON.stringify(body.error)}`);
});

// ─── Summary ───
console.log(`\n=== Results: ${passed} passed, ${failed} failed out of ${passed + failed} ===\n`);
process.exit(failed > 0 ? 1 : 0);

