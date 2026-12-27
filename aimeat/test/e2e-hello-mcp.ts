/**
 * @file e2e-hello-mcp.ts
 * @description E2E for Hello MCP, the onboarding proof. The pass condition is one memory key,
 *   `onboarding.hello_mcp`, and the load-bearing fact is WHO writes it versus WHO reads it: the
 *   user's AI writes it over its own MCP session, so it lands in the AGENT's namespace, while the
 *   check runs from the owner's browser. If the owner-scope broadening on GET /v1/memory/:key ever
 *   regressed, the feature would fail exactly the way it exists to prevent — silently, and only
 *   for users whose connection was genuinely working. The browser cannot cover that case (a
 *   browser session is always the owner), so it is covered here.
 *
 *   Also pins the response contract the checker depends on: `exists` is present on BOTH branches.
 *   A hit used to omit it, which made `if (!data.exists)` read every success as a failure.
 *
 *   Failure modes: unproven owner sees exists:false (not a 404), a foreign owner's key does not
 *   satisfy another owner's check (cross-owner isolation), and the prompt names the same key the
 *   checker looks for.
 * @usage
 *   cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *     test/run-e2e-ci.ts --test=e2e-hello-mcp
 * @version-history
 *   v1.0.0 — 2026-07-31 — Initial.
 *   v1.1.0 — 2026-11-15 — Audit L059: anonymous prompt fetches leave the operator's funnel count and
 *     a fresh owner unmarked.
 *   2026-12-26 — `?start=1`: the new home's message names the same key in three languages.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 */

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';
import { assert, BASE, finish, json, test } from './helpers/harness.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const HELLO_KEY = 'onboarding.hello_mcp';
const ownerA = `hmo${Date.now() % 100000}`;
const ownerB = `hmb${Date.now() % 100000}`;
const agentName = 'hmagent';

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

const auth = (token: string, opts: RequestInit = {}): RequestInit =>
    ({ ...opts, headers: { ...((opts.headers ?? {}) as Record<string, string>), Authorization: `Bearer ${token}` } });

/** The check exactly as the browser performs it: one lookup, soft, owner session. */
async function checkHelloMcp(ownerToken: string) {
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(HELLO_KEY)}?soft=1`, auth(ownerToken));
    assert(status === 200, `soft read must be 200, got ${status}`);
    return body.data;
}

// ── State ──
let tokenA = '';
let tokenB = '';
let agentGaii = '';
let agentToken = '';

console.log('\n=== Hello MCP E2E Tests ===\n');
console.log('Phase 0: Setup');

await test('Register two owners + an agent under owner A', async () => {
    tokenA = (await registerOwner(BASE, ownerA)).token;
    tokenB = (await registerOwner(BASE, ownerB)).token;
    const { status, body } = await json('/v1/agents', auth(tokenA, {
        method: 'POST',
        body: JSON.stringify({ name: agentName, owner: ownerA, capabilities: ['actions'], scopes: ['*'], model: 'test-model' }),
    }));
    assert(status === 201, `agent register ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp: ts, signature: await signMsg(body.data.private_key, agentGaii + ts) }),
    });
    assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body.error)}`);
    agentToken = tok.body.data.token;
});

// ── Phase 1: the failure state is a clean answer, not an error ──
console.log('\nPhase 1: unproven');

await test('Before anything is written, the check answers exists:false with 200 (not 404)', async () => {
    const d = await checkHelloMcp(tokenA);
    assert(d.exists === false, `expected exists:false, got ${JSON.stringify(d)}`);
    assert(d.value === null, `expected null value, got ${JSON.stringify(d.value)}`);
});

// ── Phase 2: the real path — the AGENT writes, the OWNER reads ──
console.log('\nPhase 2: proof written by the agent, read by the owner');

await test('Agent writes the key into its own namespace', async () => {
    const { status, body } = await json('/v1/memory', auth(agentToken, {
        method: 'POST',
        body: JSON.stringify({
            key: HELLO_KEY,
            value: { ok: true, at: new Date().toISOString(), tool: 'e2e agent' },
            visibility: 'private',
        }),
    }));
    assert(status === 201, `agent write ${status}: ${JSON.stringify(body)}`);
});

await test('The key really is under the AGENT GAII, not the owner GHII', async () => {
    // Read the agent's own keyspace explicitly. If this ever returns nothing, the premise of the
    // owner-scope test below has changed and the test above is proving nothing.
    const { status, body } = await json(`/v1/memory/${encodeURIComponent(HELLO_KEY)}?agent=${encodeURIComponent(agentGaii)}`, auth(tokenA));
    assert(status === 200, `agent-scoped read ${status}: ${JSON.stringify(body)}`);
    assert(body.data?.value?.tool === 'e2e agent', `expected the agent's value, got ${JSON.stringify(body.data?.value)}`);
});

await test('?agent= is authorized: another owner cannot read this agent\'s private key', async () => {
    // This is the only suite in test/ that uses `?agent=<gaii>`, and every use of it is the agent's
    // OWN owner. The parameter is a client-supplied identifier, so the whole of what makes it safe is
    // the `targetAgent.owner !== req.auth!.owner -> 403` check in routes/memory/key.ts. Delete that
    // line and any owner reads any private memory key of any agent on the node by naming its GAII —
    // and this file already holds tokenB and agentGaii, so it was one call from catching it.
    const { status, body } = await json(
        `/v1/memory/${encodeURIComponent(HELLO_KEY)}?agent=${encodeURIComponent(agentGaii)}`, auth(tokenB));
    assert(status === 403,
        `another owner read the agent's private key: ${status} ${JSON.stringify(body?.data ?? body?.error)}`);
    assert(body?.data?.value === undefined, `and the value came back with it: ${JSON.stringify(body?.data?.value)}`);
});

await test('?agent= naming an agent that does not exist is refused, not resolved to the caller', async () => {
    // A missing target must not fall back to "read it under my own identity" — that is the shape the
    // gate above is protecting, one step earlier.
    const { status, body } = await json(
        `/v1/memory/${encodeURIComponent(HELLO_KEY)}?agent=${encodeURIComponent('nosuch#nobody@' + NODE_ID)}`, auth(tokenA));
    assert(status === 403, `an unknown agent id resolved to something: ${status}`);
    assert(body?.data?.value === undefined, `and returned a value: ${JSON.stringify(body?.data?.value)}`);
});

await test('Owner check passes on the agent-written key — ONE lookup, no agent param', async () => {
    const d = await checkHelloMcp(tokenA);
    assert(d.exists === true, `owner-scope read must find the agent's key; got ${JSON.stringify(d)}`);
    assert(d.value?.ok === true, `expected the written value, got ${JSON.stringify(d.value)}`);
});

await test('A hit carries exists:true — the contract the checker depends on', async () => {
    // Regression pin: a hit used to omit `exists` entirely, so `if (!data.exists)` read every
    // success as a failure. Silently, and only when the connection actually worked.
    const d = await checkHelloMcp(tokenA);
    assert('exists' in d, 'a successful soft read must still carry the `exists` field');
    assert(d.exists === true, `exists must be true on a hit, got ${JSON.stringify(d.exists)}`);
});

// ── Phase 3: one owner's proof is not another's ──
console.log('\nPhase 3: cross-owner isolation');

await test('Owner B is still unproven after owner A passed', async () => {
    const d = await checkHelloMcp(tokenB);
    assert(d.exists === false, `owner B must not inherit owner A's proof; got ${JSON.stringify(d)}`);
});

// ── Phase 4: the prompt and the checker name the same key ──
console.log('\nPhase 4: prompt / key agreement');

await test('GET /v1/prompts/hello-mcp names the key the checker looks for', async () => {
    const { status, body } = await json('/v1/prompts/hello-mcp');
    assert(status === 200, `prompt route ${status}`);
    assert(body.data?.key === HELLO_KEY, `route reports key ${body.data?.key}, expected ${HELLO_KEY}`);
    assert(typeof body.data?.prompt === 'string' && body.data.prompt.includes(HELLO_KEY),
        'the prompt text must name the key it writes');
});

await test('The Finnish prompt names the same key', async () => {
    const { body } = await json('/v1/prompts/hello-mcp?lang=fi');
    assert(body.data?.prompt?.includes(HELLO_KEY), 'fi prompt must name the same key');
});

await test('?start=1 gives the new home\'s message in three languages: the same proof key, the welcome and the interview', async () => {
    const plain = (await json('/v1/prompts/hello-mcp')).body.data.prompt as string;
    const said: string[] = [];
    for (const lang of ['en', 'fi', 'es']) {
        const { status, body } = await json(`/v1/prompts/hello-mcp?start=1&lang=${lang}`);
        assert(status === 200 && body.data?.key === HELLO_KEY, `${lang}: ${status} key ${body.data?.key}`);
        const text = body.data.prompt as string;
        for (const name of [HELLO_KEY, 'home.welcome', 'aimeat_handbook_get', 'aimeat-guided-journey']) {
            assert(text.includes(name), `${lang}: the message must name ${name}`);
        }
        assert(text !== plain, `${lang}: this is not the proof prompt`);
        said.push(text);
    }
    assert(new Set(said).size === 3, 'each language has its own text');
});

// The AI that follows the message writes the proof and acknowledges the welcome; what the home then
// answers is test/e2e-home-journey.ts test 2b and test/unit/home-welcome.test.ts.

// ── Phase 5: the funnel marker — a signed-in owner opening the page is recorded ──
console.log('\nPhase 5: hello_page_opened funnel marker');

const MARKER_KEY = 'onboarding.hello_page_opened';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

await test('An AUTHENTICATED prompt fetch writes the hello_page_opened marker', async () => {
    const r = await json('/v1/prompts/hello-mcp', auth(tokenA));
    assert(r.status === 200, `authed prompt fetch ${r.status}`);
    // The marker write is fire-and-forget — poll briefly.
    let found = false;
    for (let i = 0; i < 10 && !found; i++) {
        const m = await json(`/v1/memory/${encodeURIComponent(MARKER_KEY)}?soft=1`, auth(tokenA));
        if (m.status === 200 && m.body.data?.exists !== false && m.body.data?.value) found = true;
        else await sleep(300);
    }
    assert(found, 'marker must exist for the signed-in owner after fetching the prompt');
});

await test('The anonymous fetches earlier left owner B unmarked', async () => {
    // Phase 4 fetched the prompt without auth; that must not have marked anyone.
    const m = await json(`/v1/memory/${encodeURIComponent(MARKER_KEY)}?soft=1`, auth(tokenB));
    assert(m.status === 200 && m.body.data?.exists === false,
        `owner B must have no marker from anonymous fetches; got ${JSON.stringify(m.body.data)}`);
});

// Owner B never fetched the prompt, so the test above cannot see the anonymous path. Here the
// operator's funnel counts every account's marker before and after anonymous fetches (L059).
await test('An anonymous prompt fetch marks no account: the operator funnel count stays the same', async () => {
    const op = await setupOperator(BASE, process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!', `hmop${Date.now() % 100000}`);
    const ownerC = await registerOwner(BASE, `hmc${Date.now() % 100000}`);
    const opened = async () => {
        const f = await json('/v1/admin/onboarding-funnel?limit=1000', auth(op.token));
        assert(f.status === 200, `funnel ${f.status}: ${JSON.stringify(f.body?.error)}`);
        return (f.body.data.rows as any[]).filter(r => !!r.helloOpenedAt).map(r => r.owner).sort();
    };
    const before = await opened();
    for (const q of ['', '?lang=fi', '?format=txt']) assert((await fetch(`${BASE}/v1/prompts/hello-mcp${q}`)).status === 200, `anonymous fetch ${q}`);
    await sleep(1500);   // the marker write is fire-and-forget
    const after = await opened();
    assert(sameJson(after, before), `anonymous fetches marked accounts: before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`);
    const m = await json(`/v1/memory/${encodeURIComponent(MARKER_KEY)}?soft=1`, auth(ownerC.token));
    assert(m.status === 200 && m.body.data?.exists === false, `owner C has a marker: ${JSON.stringify(m.body.data)}`);
    await json(`/v1/owners/${ownerC.name}`, auth(ownerC.token, { method: 'DELETE' }));
});

finish();
