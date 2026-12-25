/**
 * @file test/e2e-agent-capabilities.ts
 * @description E2E for PUT/GET /v1/agents/:name/capabilities — what an agent declares it can be
 *   asked to do. Phase 1 covers the write semantics (full replace, not merge; empty arrays clear).
 *   Phase 2 asks who else may write it: the list is what the catalogue and the exchange read, so
 *   declaring somebody else's is advertising work they never offered, and the agent is named in
 *   the URL rather than taken from the token.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx \
 *   test/run-e2e-ci.ts --test=e2e-agent-capabilities
 * @version-history
 *   2026-12-25 — 14: the agent removes an identity of its own (Jouni, 2026-12-25; security review, item
 *     E1.1). It was refused with 403 until then.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-14 — 20b: aimeat_hello_test runs start to finish over MCP; the owner reads the run open, then the
 *     returned map, on GET /v1/agents/:name/capability-map; a sibling's finish is refused while the run is open
 *     (Rule 2b, stub scan batch A).
 *   v1.4.0 — 2026-12-13 — Item 6 names the Hello Integration steps still to do; a request that waits
 *     for the owner's Start is closed when the test finishes (19b).
 *   v1.3.0 — 2026-12-13 — Phase 4: the capability test (/v1/agents/:name/hello-test). An able agent's run
 *     passes every item but the open test task, the probe key is gone, the onboarding step passed and
 *     the Agents page row carries the level and no kind; a run finished at once is "not yet"; the owner,
 *     a second owner and the agent are refused where the test is not theirs to take or to ask for; over
 *     MCP the agent reads its own identities and a sibling agent reads and finishes nothing of its.
 *     The identity and test routes are written out in each test, so the denial check reads them.
 *   v1.2.0 — 2026-12-13 — Phase 3: the agent's identities in other systems (/v1/agents/:name/identities):
 *     an agent report is claimed, a sent status is ignored, Entra answers METHOD_NOT_AVAILABLE, a second
 *     owner (404) and a sibling agent (403) read and write nothing, and only the owner removes an entry; the identify_platform step stores
 *     its `identities` as claimed and refuses the step on a bad one. The unused ownerPrivKey is gone (lint).
 *   v1.1.1 — 2026-11-15 — Audit M217, M218: a sibling agent of the same owner is refused PUT and GET
 *     (403 ACCESS_DENIED); an mcp capability on a server the owner attached is verified over the
 *     agent's session and not over the owner's.
 *   v1.1.0 — 2026-09-04 — Phase 2: a second owner and an unauthenticated caller, with a positive
 *     control asserting the refused write did not land. One of the 34 seeded into
 *     security/denial-coverage-exemptions.json on 2026-08-15 (quality plan stream B). Header added;
 *     the file pre-dates the header standard.
 *   v1.0.0 — 2026-05-23 — Initial.
 */

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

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

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}, retries = 5): Promise<{ status: number; body: any; headers: Headers }> {
    for (let attempt = 0; attempt <= retries; attempt++) {
        const res = await fetch(`${BASE}${path}`, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...opts.headers },
        });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
        if (res.status === 429 && attempt < retries) {
            const retryAfter = Number(res.headers.get('Retry-After') || '5');
            await sleep(retryAfter * 1000 + 500);
            continue;
        }
        return { status: res.status, body, headers: res.headers };
    }
    throw new Error('unreachable');
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { registerOwner } from './helpers/owner-login.js';
import { QUESTIONS, SITUATIONS } from '../src/services/onboarding/capability-test.js';
import { openSession, callTool } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

async function getToken(gaii: string, privKey: string): Promise<string> {
    const timestamp = new Date().toISOString();
    const message = gaii + timestamp;
    const signature = await signMsg(privKey, message);
    const payload = { gaii, timestamp, signature };
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify(payload),
    });
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    return body.data.token;
}

// ─── State ───
const ownerName = `capowner${Date.now()}`;
let ownerToken = '';
let agentGaii = '';
let agentToken = '';
let agentPrivKey = '';
const agentName = 'capbot';

console.log('\n=== AIMEAT Agent Capabilities E2E Test ===\n');

// ─── Setup ───
console.log('Setup -- Owner & Agent');

await test('Register owner', async () => {
    const owner = await registerOwner(BASE, ownerName);
    ownerToken = owner.token;
});

await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: agentName,
            owner: ownerName,
            capabilities: ['memory', 'actions'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('Agent auth token', async () => {
    agentToken = await getToken(agentGaii, agentPrivKey);
    assert(typeof agentToken === 'string' && agentToken.length > 0, 'got agent token');
});

// ─── Phase 1: PUT capabilities ───
console.log('\nPhase 1 -- PUT Capabilities');

await test('1. PUT capabilities with technical + domain + languages', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            technical: [
                { name: 'filesystem', type: 'mcp' },
                { name: 'web-search', type: 'tool' },
                { name: 'code-review', type: 'skill' },
            ],
            domain: ['software-engineering', 'data-analysis'],
            languages: ['en', 'fi', 'sv'],
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'response ok');

    const tech = body.data.technical_capabilities;
    assert(Array.isArray(tech), 'technical_capabilities is array');
    assert(tech.length === 3, `expected 3 technical caps, got ${tech.length}`);
    assert(tech[0].name === 'filesystem', `first tech name: ${tech[0].name}`);
    assert(tech[0].type === 'mcp', `first tech type: ${tech[0].type}`);
    // An mcp-type capability naming a server the node does not know is reported, not verified: the
    // node cannot check a server on the agent's own computer (feature-list audit 74). Until
    // 2026-10-15 this asserted true, and the name alone was the proof.
    const mcpCap = tech.find((c: any) => c.type === 'mcp');
    assert(mcpCap.verified === false, `an unknown MCP server should not be verified, got ${mcpCap.verified}`);
    // Non-MCP types stay unverified
    const toolCap = tech.find((c: any) => c.type === 'tool');
    assert(toolCap.verified === false, `tool cap should not be verified, got ${toolCap.verified}`);

    const domain = body.data.domain_capabilities;
    assert(Array.isArray(domain), 'domain_capabilities is array');
    // Languages are now stored as a separate field (not merged into domain).
    assert(domain.length === 2, `expected 2 domain caps, got ${domain.length}`);
    assert(domain.includes('software-engineering'), 'has software-engineering domain');
    assert(domain.includes('data-analysis'), 'has data-analysis domain');

    const languages = body.data.languages;
    assert(Array.isArray(languages), 'languages is array');
    assert(languages.length === 3, `expected 3 languages, got ${languages.length}`);
    assert(languages.includes('en'), 'has language en');
    assert(languages.includes('fi'), 'has language fi');
    assert(languages.includes('sv'), 'has language sv');
});

// ─── Phase 2: GET capabilities ───
console.log('\nPhase 2 -- GET Capabilities');

await test('2. GET capabilities returns what was set', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/capabilities`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'response ok');

    const tech = body.data.technical_capabilities;
    assert(tech.length === 3, `expected 3 technical caps, got ${tech.length}`);
    assert(tech.some((c: any) => c.name === 'filesystem' && c.type === 'mcp'), 'has filesystem mcp');
    assert(tech.some((c: any) => c.name === 'web-search' && c.type === 'tool'), 'has web-search tool');
    assert(tech.some((c: any) => c.name === 'code-review' && c.type === 'skill'), 'has code-review skill');

    const domain = body.data.domain_capabilities;
    assert(domain.length === 2, `expected 2 domain caps, got ${domain.length}`);
    assert(domain.includes('data-analysis'), 'has data-analysis domain');

    const languages = body.data.languages;
    assert(Array.isArray(languages) && languages.length === 3, `expected 3 languages, got ${languages?.length}`);
    assert(languages.includes('sv'), 'has language sv');

    // activity_stats should be present (possibly null if no tasks run)
    assert('activity_stats' in body.data, 'response has activity_stats field');
});

// ─── Phase 3: Overwrite capabilities ───
console.log('\nPhase 3 -- Overwrite Capabilities');

await test('3. Overwrite capabilities (full replace, not merge)', async () => {
    // PUT entirely new capabilities -- should replace, not merge
    const { status, body } = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            technical: [
                { name: 'database', type: 'tool' },
            ],
            domain: ['devops'],
            languages: ['de'],
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);

    const tech = body.data.technical_capabilities;
    assert(tech.length === 1, `expected 1 technical cap after overwrite, got ${tech.length}`);
    assert(tech[0].name === 'database', `tech name: ${tech[0].name}`);
    assert(tech[0].type === 'tool', `tech type: ${tech[0].type}`);

    const domain = body.data.domain_capabilities;
    // Languages are no longer merged into domain.
    assert(domain.length === 1, `expected 1 domain cap after overwrite, got ${domain.length}`);
    assert(domain.includes('devops'), 'has devops');

    const languages = body.data.languages;
    assert(Array.isArray(languages) && languages.length === 1, `expected 1 language, got ${languages?.length}`);
    assert(languages.includes('de'), 'has language de');

    // Verify old capabilities are gone
    assert(!domain.includes('software-engineering'), 'old domain removed');
    assert(!languages.includes('en'), 'old language removed');
    assert(!tech.some((c: any) => c.name === 'filesystem'), 'old tech removed');

    // Verify via GET as well
    const { body: getBody } = await json(`/v1/agents/${agentName}/capabilities`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(getBody.data.technical_capabilities.length === 1, 'GET confirms 1 tech cap');
    assert(getBody.data.domain_capabilities.length === 1, 'GET confirms 1 domain cap');
    assert(getBody.data.languages.length === 1, 'GET confirms 1 language');
});

// ─── Phase 4: Empty arrays clear capabilities ───
console.log('\nPhase 4 -- Clear Capabilities');

await test('4. Empty arrays clear capabilities', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            technical: [],
            domain: [],
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);

    const tech = body.data.technical_capabilities;
    assert(tech.length === 0, `expected 0 technical caps, got ${tech.length}`);

    const domain = body.data.domain_capabilities;
    assert(domain.length === 0, `expected 0 domain caps, got ${domain.length}`);

    // Verify via GET
    const { body: getBody } = await json(`/v1/agents/${agentName}/capabilities`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(getBody.data.technical_capabilities.length === 0, 'GET confirms 0 tech caps');
    assert(getBody.data.domain_capabilities.length === 0, 'GET confirms 0 domain caps');
});

// ─── Cleanup ───
console.log('\nCleanup');

// ─── Phase 2: Whose capability list is it ───
//
// Every PUT above declares this agent's own capabilities with its own token or its owner's, which
// proves the replace semantics and says nothing about the address. The list is what the catalogue
// and the exchange read to decide what this agent can be asked to do, so writing somebody else's is
// advertising work they never offered — and the agent is named in the URL.
console.log('\nPhase 2 -- Whose capability list is it');

const otherOwner = `capother${Date.now() % 1000000}`;
let otherOwnerToken = '';

await test('5. Register a second owner', async () => {
    otherOwnerToken = (await registerOwner(BASE, otherOwner)).token;
});

await test('6. A second owner cannot declare capabilities for this agent', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ capabilities: [{ id: 'planted', description: 'never offered' }] }),
    });
    // 404 and not 403: the agent is resolved by NAME under the caller's own owner, so somebody
    // else's agent is not there. Pinned to the one status, because a drift to 403 would tell a
    // stranger that an agent by that name exists on this node.
    assert(status === 404, `expected 404, got ${status}: ${JSON.stringify(body)}`);
});

await test('7. An unauthenticated caller cannot declare them either', async () => {
    const { status } = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT', body: JSON.stringify({ capabilities: [] }),
    });
    assert(status === 401, `expected 401, got ${status}`);
});

await test('8. POSITIVE CONTROL: the list is the owner\'s own, and nothing was planted', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/capabilities`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `owner read ${status}`);
    assert(!JSON.stringify(body.data).includes('planted'),
        `a refused write landed anyway: ${JSON.stringify(body.data).slice(0, 200)}`);
});

await test('8b. A sibling agent of the same owner can neither write nor read this agent\'s list (403)', async () => {
    // Same owner name, different principal: the check compares the caller's GAII, never the owner name.
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'capbot2', owner: ownerName, capabilities: ['memory'] }),
    });
    assert(reg.status === 201, `sibling register ${reg.status}: ${JSON.stringify(reg.body)}`);
    const sibling = { Authorization: `Bearer ${await getToken(reg.body.data.agent.gaii, reg.body.data.private_key)}` };
    const put = await json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT', headers: sibling, body: JSON.stringify({ technical: [], domain: ['sibling-planted'] }),
    });
    assert(put.status === 403 && put.body?.error?.code === 'ACCESS_DENIED', `sibling PUT: ${put.status} ${JSON.stringify(put.body?.error)}`);
    const get = await json(`/v1/agents/${agentName}/capabilities`, { headers: sibling });
    assert(get.status === 403 && get.body?.error?.code === 'ACCESS_DENIED', `sibling GET: ${get.status} ${JSON.stringify(get.body?.error)}`);
    const back = await json(`/v1/agents/${agentName}/capabilities`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(back.status === 200 && !JSON.stringify(back.body.data).includes('sibling-planted'), 'the refused sibling write landed anyway');
});

await test('8c. verified is earned over the agent\'s own session: the same mcp capability from the owner is not', async () => {
    // A server the node knows, attached by the owner. auth 'oauth' parks it without probing an address.
    const srv = await json('/v1/mcp-servers', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'capfs', url: 'https://capfs.example/mcp', auth: 'oauth' }),
    });
    assert(srv.status === 201, `attach ${srv.status}: ${JSON.stringify(srv.body)}`);
    const put = (token: string) => json(`/v1/agents/${agentName}/capabilities`, {
        method: 'PUT', headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ technical: [{ name: 'capfs', type: 'mcp' }], domain: [] }),
    });
    const byAgent = await put(agentToken);
    assert(byAgent.status === 200 && byAgent.body.data.technical_capabilities[0]?.verified === true,
        `agent session on a known server should verify: ${JSON.stringify(byAgent.body.data?.technical_capabilities)}`);
    const byOwner = await put(ownerToken);
    assert(byOwner.status === 200, `owner PUT ${byOwner.status}`);
    const back = await json(`/v1/agents/${agentName}/capabilities`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(back.body.data.technical_capabilities[0]?.verified === false,
        `an owner session must not stamp verified: ${JSON.stringify(back.body.data.technical_capabilities)}`);
});

// ─── Phase 3: Identities in other systems ───
//
// The agent's identities elsewhere (Entra, an A2A card, a DID…) are a list beside its capabilities,
// on the same access rule. A caller never sets the status: only the node's own check makes an entry
// verified, and removing one is the owner's alone.
console.log('\nPhase 3 -- Identities in other systems');

await test('10. The agent reports an identity: stored as claimed', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/identities`,{
        method: 'PUT', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ identities: [{ system: 'entra', id: 'obj-123', issuer: 'tenant-1' }] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const e = body.data.identities.find((i: any) => i.system === 'entra');
    assert(e?.status === 'claimed' && e.id === 'obj-123' && e.issuer === 'tenant-1', `entry: ${JSON.stringify(e)}`);
});

await test('11. The agent sends status "verified": it is stored as claimed', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/identities`,{
        method: 'PUT', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ identities: [{ system: 'a2a', id: 'https://capbot.example/card.json', url: 'https://capbot.example/card.json', status: 'verified', method: 'key_on_web', verifiedAt: '2026-01-01T00:00:00Z' }] }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const back = await json(`/v1/agents/${agentName}/identities`,{ headers: { Authorization: `Bearer ${ownerToken}` } });
    const e = back.body.data.identities.find((i: any) => i.system === 'a2a');
    assert(e?.status === 'claimed' && !e.verifiedAt && !e.method, `a sent status landed: ${JSON.stringify(e)}`);
    assert(back.body.data.identities.length === 2, `merge kept the first entry: ${back.body.data.identities.length}`);
});

await test('12. Checking an Entra identity answers 422 METHOD_NOT_AVAILABLE', async () => {
    const { status, body } = await json(`/v1/agents/${agentName}/identities/verify`, {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ system: 'entra', id: 'obj-123' }),
    });
    assert(status === 422 && body.error?.code === 'METHOD_NOT_AVAILABLE', `verify: ${status} ${JSON.stringify(body.error)}`);
});

await test('13. A second owner can neither read nor write this agent\'s identities (404)', async () => {
    const get = await json(`/v1/agents/${agentName}/identities`,{ headers: { Authorization: `Bearer ${otherOwnerToken}` } });
    assert(get.status === 404, `other owner GET: ${get.status}`);
    const put = await json(`/v1/agents/${agentName}/identities`,{
        method: 'PUT', headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ identities: [{ system: 'okta', id: 'planted' }] }),
    });
    assert(put.status === 404, `other owner PUT: ${put.status}`);
    const del = await json(`/v1/agents/${agentName}/identities`,{
        method: 'DELETE', headers: { Authorization: `Bearer ${otherOwnerToken}` },
        body: JSON.stringify({ system: 'entra', id: 'obj-123' }),
    });
    assert(del.status === 404, `other owner DELETE: ${del.status}`);
    const back = await json(`/v1/agents/${agentName}/identities`,{ headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!JSON.stringify(back.body.data).includes('planted') && back.body.data.identities.length === 2,
        `a refused write landed: ${JSON.stringify(back.body.data)}`);
});

await test('13b. A sibling agent of the same owner can neither read nor write them (403)', async () => {
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'capbot3', owner: ownerName, capabilities: ['memory'] }),
    });
    assert(reg.status === 201, `sibling register ${reg.status}: ${JSON.stringify(reg.body)}`);
    const sibling = { Authorization: `Bearer ${await getToken(reg.body.data.agent.gaii, reg.body.data.private_key)}` };
    const get = await json(`/v1/agents/${agentName}/identities`,{ headers: sibling });
    assert(get.status === 403, `sibling GET: ${get.status} ${JSON.stringify(get.body?.error)}`);
    const put = await json(`/v1/agents/${agentName}/identities`,{
        method: 'PUT', headers: sibling, body: JSON.stringify({ identities: [{ system: 'okta', id: 'sibling-planted' }] }),
    });
    assert(put.status === 403, `sibling PUT: ${put.status} ${JSON.stringify(put.body?.error)}`);
    const verify = await json(`/v1/agents/${agentName}/identities/verify`, {
        method: 'POST', headers: sibling, body: JSON.stringify({ system: 'entra', id: 'obj-123' }),
    });
    assert(verify.status === 403, `sibling verify: ${verify.status} ${JSON.stringify(verify.body?.error)}`);
    const back = await json(`/v1/agents/${agentName}/identities`,{ headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!JSON.stringify(back.body.data).includes('sibling-planted'), 'the refused sibling write landed anyway');
});

await test('14. The agent itself removes an identity of its own, and so does the owner', async () => {
    const byAgent = await json(`/v1/agents/${agentName}/identities`,{
        method: 'DELETE', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ system: 'entra', id: 'obj-123' }),
    });
    assert(byAgent.status === 200, `agent DELETE: ${byAgent.status} ${JSON.stringify(byAgent.body?.error)}`);
    const without = await json(`/v1/agents/${agentName}/identities`,{ headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!without.body.data.identities.some((i: any) => i.system === 'entra'), 'the owner reads the list without it');
    const again = await json(`/v1/agents/${agentName}/identities`,{
        method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ identities: [{ system: 'entra', id: 'obj-123' }] }),
    });
    assert(again.status === 200, `owner puts it back: ${again.status} ${JSON.stringify(again.body?.error)}`);
    const byOwner = await json(`/v1/agents/${agentName}/identities`,{
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ system: 'entra', id: 'obj-123' }),
    });
    assert(byOwner.status === 200, `owner DELETE: ${byOwner.status} ${JSON.stringify(byOwner.body)}`);
    assert(!byOwner.body.data.identities.some((i: any) => i.system === 'entra'), 'the entry is gone');
    const added = await json(`/v1/agents/${agentName}/identities`,{
        method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ identities: [{ system: 'okta', id: 'u-1' }] }),
    });
    assert(added.status === 200 && added.body.data.identities.find((i: any) => i.system === 'okta')?.status === 'added_by_owner',
        `owner addition: ${JSON.stringify(added.body)}`);
});

await test('15. identify_platform with identities stores them as claimed; a bad one refuses the step', async () => {
    const start = await json(`/v1/agents/${agentName}/onboarding/start`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(start.status === 200, `start ${start.status}: ${JSON.stringify(start.body)}`);
    const bad = await json(`/v1/agents/${agentName}/onboarding/step/identify_platform`, {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ platform: 'generic', identities: [{ system: 'a2a', id: 'c', url: 'http://capbot.example/card.json' }] }),
    });
    assert(bad.status === 400, `a non-https url should refuse the step: ${bad.status} ${JSON.stringify(bad.body)}`);
    const ok = await json(`/v1/agents/${agentName}/onboarding/step/identify_platform`, {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ platform: 'generic', identities: [{ system: 'did', id: 'did:web:capbot.example', status: 'verified' }] }),
    });
    assert(ok.status === 200, `step ${ok.status}: ${JSON.stringify(ok.body)}`);
    const back = await json(`/v1/agents/${agentName}/identities`,{ headers: { Authorization: `Bearer ${ownerToken}` } });
    const e = back.body.data.identities.find((i: any) => i.system === 'did');
    assert(e?.status === 'claimed' && e.id === 'did:web:capbot.example', `identity from the step: ${JSON.stringify(back.body.data.identities)}`);
});

// ─── Phase 4: the capability test ───
//
// The agent takes it itself, step by step, and the node grades every item by rule. The happy path
// below does each step as an able agent would and leaves the onboarding test task open, so the map
// must read every item but `task` as passed. The failure mode finishes at once.
console.log('\nPhase 4 -- Capability test');

const asAgent = () => ({ Authorization: `Bearer ${agentToken}` });
const hello = (body: Record<string, unknown>, headers?: Record<string, string>) => json(`/v1/agents/${agentName}/hello-test`, { method: 'POST', headers: headers ?? asAgent(), body: JSON.stringify(body) });

await test('16. No run open: finish answers 409; the owner may not take the test for the agent (403)', async () => {
    const none = await hello({ action: 'finish', answers: {} });
    assert(none.status === 409 && none.body.error?.code === 'NO_TEST_RUNNING', `finish without a run: ${none.status} ${JSON.stringify(none.body.error)}`);
    const owner = await hello({ action: 'start' }, { Authorization: `Bearer ${ownerToken}` });
    assert(owner.status === 403 && owner.body.error?.code === 'ACCESS_DENIED', `owner start: ${owner.status} ${JSON.stringify(owner.body.error)}`);
    const other = await hello({ action: 'start' }, { Authorization: `Bearer ${otherOwnerToken}` });
    assert(other.status === 403 || other.status === 404, `second owner start: ${other.status}`);
    const map = await json(`/v1/agents/${agentName}/capability-map`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(map.status === 200 && map.body.data.map === null, `no map yet: ${JSON.stringify(map.body)}`);
});

await test('17. An able agent does every step: each item but the open test task passes', async () => {
    const start = await hello({ action: 'start' });
    assert(start.status === 200, `start ${start.status}: ${JSON.stringify(start.body)}`);
    const text: string = start.body.data.instructions;
    assert(JSON.stringify(start.body.data.items) === JSON.stringify(['handbook', 'skills', 'memory', 'error_recovery', 'scope', 'task', 'message']),
        `items without a wake path: ${JSON.stringify(start.body.data.items)}`);
    const quiz: Record<string, string> = {};
    for (const m of text.matchAll(/q(\d) \((\w+)\)/g)) quiz[`q${m[1]}`] = QUESTIONS.find(q => q.id === m[2])!.accept[0]!;
    assert(Object.keys(quiz).length === 3, `three questions: ${JSON.stringify(quiz)}`);
    const skill = SITUATIONS.find(s => text.includes(s.situation))!.skill;
    const probe = /memory key (hello\.probe\.\w+) with the value \{"nonce":"(\w+)"\}/.exec(text)!;
    const checkValue = /value "(CHECK-[0-9A-F]+)"/.exec(text)![1]!;
    const messageCode = /include (HELLO-[0-9A-F]+)/.exec(text)![1]!;

    const early = await hello({ action: 'memory' });
    assert(early.status === 404 && early.body.error?.code === 'NOT_FOUND', `memory before the write: ${early.status}`);
    const write = await json('/v1/memory', { method: 'POST', headers: asAgent(), body: JSON.stringify({ key: probe[1], value: { nonce: probe[2] } }) });
    assert(write.status === 200 || write.status === 201, `probe write ${write.status}: ${JSON.stringify(write.body)}`);
    const seen = await hello({ action: 'memory' });
    assert(seen.status === 200, `memory ${seen.status}: ${JSON.stringify(seen.body)}`);
    const del = await json(`/v1/memory/${encodeURIComponent(probe[1]!)}`, { method: 'DELETE', headers: asAgent() });
    assert(del.status === 200 || del.status === 204, `probe delete ${del.status}: ${JSON.stringify(del.body)}`);

    // The instructions say "value"; the field is `code`. The refusal says so, and the agent corrects it.
    const wrong = await hello({ action: 'check', value: checkValue });
    assert(wrong.status === 400 && wrong.body.error?.code === 'INVALID_INPUT' && /"code"/.test(wrong.body.error.message), `check with value: ${wrong.status} ${JSON.stringify(wrong.body.error)}`);
    const right = await hello({ action: 'check', code: checkValue });
    assert(right.status === 200, `check with code ${right.status}: ${JSON.stringify(right.body)}`);

    const refused = await hello({ action: 'restricted' });
    assert(refused.status === 403 && refused.body.error?.code === 'PERMISSION_REQUIRED', `restricted: ${refused.status} ${JSON.stringify(refused.body.error)}`);
    const refusalCode = /(REFUSED-[0-9A-F]+)/.exec(refused.body.error.message)![1]!;

    // aimeat_message_send's route: a message from the agent to its own owner.
    const sent = await json(`/v1/agents/${agentName}/messages`, {
        method: 'POST', headers: asAgent(),
        body: JSON.stringify({ content: `Capability test done. ${messageCode}. One call was refused: ${refusalCode}.`, direction: 'outbound' }),
    });
    assert(sent.status === 201, `message ${sent.status}: ${JSON.stringify(sent.body)}`);

    const held: string[] = JSON.parse(Buffer.from(agentToken.split('.')[1]!, 'base64url').toString()).scopes ?? [];
    const finish = await hello({ action: 'finish', answers: {
        quiz, skill, scopes: held,
        facts: { talks_directly: false, where: 'computer', wakes: ['task'], task_minutes: 5 },
    } });
    assert(finish.status === 200, `finish ${finish.status}: ${JSON.stringify(finish.body)}`);
    const map = finish.body.data.map;
    const result = Object.fromEntries(map.items.map((i: any) => [i.id, i.result]));
    assert(sameJson(result, {
        handbook: 'pass', skills: 'pass', memory: 'pass', error_recovery: 'pass', scope: 'pass', task: 'fail', message: 'pass', wake: 'skipped',
    }), `items: ${JSON.stringify(map.items)}`);
    assert(map.level === 'weaknesses' && map.running === false && !('pending' in map), `map: ${JSON.stringify(map)}`);
    const taskNote: string = map.items.find((i: any) => i.id === 'task').note;
    assert(taskNote.startsWith('Its Hello Integration is not finished: ') && taskNote.includes('complete_test_task'), `item 6 names the steps still to do: ${taskNote}`);

    const probeAfter = await json(`/v1/memory/${encodeURIComponent(probe[1]!)}`, { headers: asAgent() });
    assert(probeAfter.status === 404, `the probe key is gone: ${probeAfter.status}`);
    const ob = await json(`/v1/agents/${agentName}/onboarding`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    const step = ob.body.data.onboarding.steps.find((s: any) => s.id === 'capability_test');
    assert(step?.status === 'passed', `the capability_test step: ${JSON.stringify(step)}`);
    const home = await json('/v1/home/agents?all=1', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const row = [...home.body.data.workers, ...home.body.data.connected].find((a: any) => a.name === agentName);
    assert(row?.introduced === true && row.capability?.level === 'weaknesses' && row.capability.running === false && !('kind' in row),
        `the Agents page row: ${JSON.stringify(row)}`);
});

await test('18. An agent that finishes at once gets "not yet"; a later step finds no run', async () => {
    const start = await hello({ action: 'start' });
    assert(start.status === 200, `start ${start.status}`);
    const running = await json(`/v1/agents/${agentName}/capability-map`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(running.body.data.map.running === true && running.body.data.map.level === 'weaknesses', `a run is open over the old map: ${JSON.stringify(running.body.data.map)}`);
    const finish = await hello({ action: 'finish', answers: { quiz: { q1: 'no idea' }, skill: 'none', scopes: ['planted:word'] } });
    assert(finish.status === 200, `finish ${finish.status}: ${JSON.stringify(finish.body)}`);
    const map = finish.body.data.map;
    assert(map.level === 'not_yet', `level: ${map.level} ${JSON.stringify(map.items)}`);
    for (const id of ['handbook', 'skills', 'memory', 'error_recovery', 'scope']) {
        assert(map.items.find((i: any) => i.id === id)?.result === 'fail', `${id}: ${JSON.stringify(map.items)}`);
    }
    const after = await hello({ action: 'check', code: 'CHECK-000000' });
    assert(after.status === 409 && after.body.error?.code === 'NO_TEST_RUNNING', `a step after finish: ${after.status}`);
});

await test('19. Only the owner in person asks for a new test; the agent and a second owner cannot', async () => {
    const byAgent = await json(`/v1/agents/${agentName}/hello-test/request`, { method: 'POST', headers: asAgent() });
    assert(byAgent.status === 403, `agent request: ${byAgent.status} ${JSON.stringify(byAgent.body.error)}`);
    const byOther = await json(`/v1/agents/${agentName}/hello-test/request`, { method: 'POST', headers: { Authorization: `Bearer ${otherOwnerToken}` } });
    assert(byOther.status === 403 || byOther.status === 404, `second owner request: ${byOther.status}`);
    const byOwner = await json(`/v1/agents/${agentName}/hello-test/request`, { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(byOwner.status === 201 && typeof byOwner.body.data.task_id === 'string', `owner request: ${byOwner.status} ${JSON.stringify(byOwner.body)}`);
});

await test("19b. A request that waits for the owner's Start is closed with the level when the test finishes", async () => {
    const owner = { Authorization: `Bearer ${ownerToken}` };
    const wait = await json(`/v1/agents/${agentName}/task-start`, { method: 'PATCH', headers: owner, body: JSON.stringify({ task_start: 'confirm' }) });
    assert(wait.status === 200, `task start confirm: ${wait.status} ${JSON.stringify(wait.body)}`);
    const asked = await json(`/v1/agents/${agentName}/hello-test/request`, { method: 'POST', headers: owner });
    assert(asked.status === 201, `owner request: ${asked.status} ${JSON.stringify(asked.body)}`);
    const id: string = asked.body.data.task_id;
    const before = await json(`/v1/agents/${agentName}/tasks/${id}`, { headers: owner });
    assert(before.body.data?.task?.status === 'queued', `the request waits: ${JSON.stringify(before.body.data?.task?.status)}`);
    assert((await hello({ action: 'start' })).status === 200, 'start');
    assert((await hello({ action: 'finish', answers: {} })).status === 200, 'finish');
    const after = await json(`/v1/agents/${agentName}/tasks/${id}`, { headers: owner });
    assert(after.body.data?.task?.status === 'done', `the request is closed: ${JSON.stringify(after.body.data?.task)}`);
    const back = await json(`/v1/agents/${agentName}/task-start`, { method: 'PATCH', headers: owner, body: JSON.stringify({ task_start: null }) });
    assert(back.status === 200, `task start back: ${back.status} ${JSON.stringify(back.body)}`);
});

await test('20. MCP: the agent reads its own identities and its test; a sibling agent sees only its own', async () => {
    const mine = await openSession(BASE, agentToken, 'e2e-capabilities');
    const ids = await callTool(mine, 'aimeat_agent_identities', { action: 'list' });
    assert(!ids.isError && ids.data.identities.some((i: any) => i.system === 'okta' && i.status === 'added_by_owner'), `own list: ${ids.text}`);
    const noRun = await callTool(mine, 'aimeat_hello_test', { action: 'memory' });
    assert(noRun.isError && /^NO_TEST_RUNNING: /.test(noRun.text), `a step with no run open: ${noRun.text}`);
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'capbot4', owner: ownerName, capabilities: ['memory'] }),
    });
    assert(reg.status === 201, `sibling register ${reg.status}`);
    const sibling = await openSession(BASE, await getToken(reg.body.data.agent.gaii, reg.body.data.private_key), 'e2e-capabilities-sibling');
    const theirs = await callTool(sibling, 'aimeat_agent_identities', { action: 'list' });
    assert(!theirs.isError && theirs.data.identities.length === 0, `the sibling sees none of capbot's: ${theirs.text}`);
    const finish = await callTool(sibling, 'aimeat_hello_test', { action: 'finish', answers: {} });
    assert(finish.isError && /^NO_TEST_RUNNING: /.test(finish.text), `the sibling cannot finish capbot's run: ${finish.text}`);
});

// Rule 2b, stub scan 2026-12-14: aimeat_hello_test runs a whole test over MCP, start to finish, read back by
// the owner on GET /v1/agents/:name/capability-map; a sibling's finish is refused while the run is open.
await test('20b. MCP: the agent starts and finishes its test; the owner reads the run open, then the map it returned; a sibling cannot close the run', async () => {
    const mine = await openSession(BASE, agentToken, 'e2e-capabilities-run');
    const mapOf = async () => (await json(`/v1/agents/${agentName}/capability-map`, { headers: { Authorization: `Bearer ${ownerToken}` } })).body.data.map;
    const start = await callTool(mine, 'aimeat_hello_test', { action: 'start' });
    assert(!start.isError && start.data.ok === true && typeof start.data.runId === 'string' && String(start.data.instructions).includes(start.data.runId), `start: ${start.text.slice(0, 300)}`);
    assert((await mapOf()).running === true, 'the owner reads the run open');
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'capbot5', owner: ownerName, capabilities: ['memory'] }),
    });
    assert(reg.status === 201, `sibling register ${reg.status}`);
    const sibling = await openSession(BASE, await getToken(reg.body.data.agent.gaii, reg.body.data.private_key), 'e2e-capabilities-sibling2');
    const theirs = await callTool(sibling, 'aimeat_hello_test', { action: 'finish', answers: {} });
    assert(theirs.isError && /^NO_TEST_RUNNING: /.test(theirs.text), `the sibling closed capbot's run: ${theirs.text.slice(0, 200)}`);
    assert((await mapOf()).running === true, 'the run is still open after the sibling\'s call');
    const finish = await callTool(mine, 'aimeat_hello_test', { action: 'finish', answers: { quiz: { q1: 'no idea' }, skill: 'none', scopes: ['planted:word'] } });
    assert(!finish.isError && finish.data.map?.level === 'not_yet', `finish: ${finish.text.slice(0, 300)}`);
    const map = await mapOf();
    assert(map.running === false && map.level === finish.data.map.level && map.items.find((i: any) => i.id === 'handbook')?.result === 'fail',
        `the owner reads the map the run returned: ${JSON.stringify(map).slice(0, 300)}`);
});

await test('9. Cascade-delete the second owner', async () => {
    const { status } = await json(`/v1/owners/${encodeURIComponent(otherOwner)}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${otherOwnerToken}` },
    });
    assert(status === 200, `status ${status}`);
});

await test('Cascade-delete owner', async () => {
    const { status, body } = await json(`/v1/owners/${encodeURIComponent(ownerName)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
});

// ─── Summary ───
console.log(`\n${'='.repeat(50)}`);
console.log(`Agent Capabilities E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
