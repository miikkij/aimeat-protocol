/**
 * @file e2e-mcp-consent.ts
 * @description E2E tests for MCP consent module — 3 tools + 1 resource.
 *   Tests consent grant, list, revoke, and the consent resource template.
 * @version-history
 *   2026-12-29 — 11b: POST /v1/consent and aimeat_consent_grant refuse the reaches private and dmz (node 5.0.0).
 *   2026-12-15 — Rule 2b: the revoked consent and the refused admin-role grant are read back.
 *   v1.2.1 — 2026-11-15 — Audit L072: a second owner's consent exists before 2 and 4, which assert
 *     the list holds the caller's consents only (0, then exactly 1).
 *   v1.2.0 — 2026-11-08 — 10-12: aimeat_consent_grant takes role read; role write from an agent is
 *     refused with WRITE_NOT_SUPPORTED naming aimeat_workspace_member_grant and stores nothing; a role
 *     that is neither is refused.
 *   v1.1.0 — 2026-10-20 — 6b probes the AGENT's own record, and 6c/6d assert the reach of an agent's
 *     consent on both doors: a wildcard grant does not open the owner's private record, and an agent
 *     cannot revoke what the owner granted in person (secaudit 2026-10, consent-identity).
 *   v1.0.0 — 2026-03-21 — Initial creation
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-mcp-consent.ts

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

// Helper: sign a message with a base64 private key
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

// Parse SSE text into JSON-RPC messages
function parseSSE(text: string): any[] {
    const messages: any[] = [];
    const events = text.split('\n\n');
    for (const evt of events) {
        const lines = evt.trim().split('\n');
        let data = '';
        for (const line of lines) {
            if (line.startsWith('data: ')) {
                data += line.slice(6);
            }
        }
        if (data) {
            try { messages.push(JSON.parse(data)); } catch { /* skip */ }
        }
    }
    return messages;
}

// JSON-RPC helper for MCP calls
let mcpToken = '';
let sessionId = '';

async function mcpRpc(method: string, params: Record<string, any> = {}, id: number = 1) {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
            ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;

    const ct = res.headers.get('content-type') ?? '';
    let body: any;
    if (ct.includes('text/event-stream')) {
        const text = await res.text();
        const messages = parseSSE(text);
        body = messages.find(m => m.id === id) ?? messages[0] ?? {};
    } else {
        body = await res.json() as any;
    }
    return { status: res.status, body, headers: res.headers };
}

// ─── State ───
let ownerToken = '';
let agentPrivKey = '';
let agentGaii = '';
let agentRestToken = '';
const ownerName = `mcpcnt${Date.now()}`;
const agentName = 'mcpcntagent';

// OAuth state
let clientId = '';
let clientSecret = '';

// Consent state
let consentId = '';

console.log('\n=== AIMEAT MCP Consent E2E Test ===\n');

// ─── Setup: Register GHII + agent + MCP OAuth token ───
console.log('Setup — Owner, Agent, MCP OAuth');

await test('Register GHII identity', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: ownerName, display_name: 'MCP Consent Test', password: 'McpCnt1234' }),
    });
    assert(status === 201, `ghii status ${status}: ${JSON.stringify(body)}`);
});

await test('Owner auth token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName, 'McpCnt1234');
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    ownerToken = body.data.token;
});

await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: agentName,
            owner: ownerName,
            capabilities: ['consent'],
            model: 'gpt-4o',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('Agent REST token (the same agent, on the HTTP door)', async () => {
    const ts = new Date().toISOString();
    const { status, body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp: ts, signature: await signMsg(agentPrivKey, agentGaii + ts) }),
    });
    assert(status === 200 && typeof body.data?.token === 'string', `agent token ${status}: ${JSON.stringify(body)}`);
    agentRestToken = body.data.token;
});

await test('OAuth client registration', async () => {
    const { status, body } = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'MCP Consent Test Client', redirect_uris: [] }),
    });
    assert(status === 201, `status ${status}`);
    clientId = body.client_id;
    clientSecret = body.client_secret;
});

await test('OAuth authorize + token exchange', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + NODE_ID + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const pkce = mcpPkce(BASE);
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        gaii: agentGaii,
        signature,
        timestamp,
        ...authorizeParams(pkce),
    });
    const { body: authBody } = await json(`/v1/mcp/authorize?${params}`);
    assert(typeof authBody.code === 'string', 'has auth code');

    const { status, body: tokenBody } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code',
            code: authBody.code,
            client_id: clientId,
            client_secret: clientSecret,
            ...tokenParams(pkce),
        }),
    });
    assert(status === 200, `token status ${status}`);
    mcpToken = tokenBody.access_token;
});

await test('Initialize MCP session', async () => {
    const { status, body } = await mcpRpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'MCP Consent E2E', version: '1.0.0' },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.result !== undefined, 'has result');

    await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${mcpToken}`,
            'mcp-session-id': sessionId,
            'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
});

// ─── Phase 1: Tool Registration ───
console.log('\nPhase 1 — Tool Registration');

await test('1. Consent tools appear in tools/list', async () => {
    const { body } = await mcpRpc('tools/list', {}, 100);
    const toolNames = body.result.tools.map((t: any) => t.name);
    assert(toolNames.includes('aimeat_consent_grant'), 'has aimeat_consent_grant');
    assert(toolNames.includes('aimeat_consent_list'), 'has aimeat_consent_list');
    assert(toolNames.includes('aimeat_consent_revoke'), 'has aimeat_consent_revoke');
});

// ─── Phase 2: Consent CRUD ───
console.log('\nPhase 2 — Consent CRUD');

// A second owner's consent exists on the node before the list is read, so an empty list proves the
// MCP tool lists the caller's consents only, not every consent on the node.
let otherConsentId = '';
await test('2a. a second owner grants a consent of their own', async () => {
    const other = `mcpcnt2${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: other, display_name: 'Other', password: 'McpCnt1234' }) });
    assert(reg.status === 201, `second owner ${reg.status}`);
    const { body } = await ownerSignIn(BASE, other, 'McpCnt1234');
    const granted = await json('/v1/consent', {
        method: 'POST', headers: { Authorization: `Bearer ${body.data.token}` },
        body: JSON.stringify({ data_pattern: 'otherowner.*', recipient: `someone@${NODE_ID}`, purpose: 'another owner' }),
    });
    assert(granted.status === 201, `second owner grant ${granted.status}: ${JSON.stringify(granted.body?.error)}`);
    otherConsentId = granted.body.data.id;
});

await test('2. aimeat_consent_list returns empty array initially', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_list',
        arguments: {},
    }, 101);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const consents = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(consents), 'result is array');
    assert(consents.length === 0, `expected no consents, got ${JSON.stringify(consents.map((c: any) => c.id))} (another owner's is ${otherConsentId})`);
});

await test('3. aimeat_consent_grant creates a consent record', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: {
            target_gaii: '*',
            scope: 'federation',
            data_pattern: 'profile.*',
            purpose: 'MCP E2E test consent',
            ttl_hours: 24,
        },
    }, 102);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const result = JSON.parse(body.result.content[0].text);
    assert(typeof result.consent_id === 'string', `has consent_id: ${result.consent_id}`);
    assert(result.target_gaii === '*', `target_gaii: ${result.target_gaii}`);
    assert(result.scope === 'federation', `scope: ${result.scope}`);
    assert(result.expires_at !== null, 'has expires_at');
    consentId = result.consent_id;
});

await test('4. aimeat_consent_list includes the newly created consent', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_list',
        arguments: {},
    }, 103);
    const consents = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(consents), 'result is array');
    assert(consents.length === 1, `expected exactly the caller's consent, got ${JSON.stringify(consents.map((c: any) => c.id))}`);
    assert(!consents.some((c: any) => c.id === otherConsentId), 'the list shows another owner\'s consent');
    const found = consents.find((c: any) => c.id === consentId);
    assert(found !== undefined, `consent ${consentId} not found in list`);
    assert(found.status === 'active', `expected active status, got ${found.status}`);
    assert(found.data_pattern === 'profile.*', `data_pattern: ${found.data_pattern}`);
});

await test('5. aimeat_consent_revoke revokes the consent', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_revoke',
        arguments: { consent_id: consentId },
    }, 104);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const result = JSON.parse(body.result.content[0].text);
    assert(result.revoked === true, `revoked: ${result.revoked}`);
    assert(result.consent_id === consentId, `consent_id: ${result.consent_id}`);
});

await test('6. Revoked consent shows status revoked in list', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_list',
        arguments: {},
    }, 105);
    const consents = JSON.parse(body.result.content[0].text);
    const found = consents.find((c: any) => c.id === consentId);
    assert(found !== undefined, 'consent still in list after revoke');
    assert(found.status === 'revoked', `expected revoked status, got ${found.status}`);
    assert(found.revoked_at !== null, 'has revoked_at timestamp');
});

// EVERY ASSERTION ABOVE READS THE CONSENT RECORD'S OWN STATUS BACK. Nothing in this suite — or in
// the corpus — ever reads DATA through a consent and then tries again after revoking it. So dropping
// `AND status = 'active'` from findMatchingConsents (both storage providers), or dropping the
// in-loop expiry check, leaves revoked and expired consents granting private reads forever while
// every test here still reports `status: 'revoked'` off the row it just wrote.
//
// THE RECORD IS THE AGENT'S OWN. Until 2026-10-20 this probe wrote the record as the OWNER and the
// MCP consent opened it, because aimeat_consent_grant filed the consent under the owner's account
// GHII. That is the defect, not the contract: POST /v1/consent files an agent's consent under the
// agent's GAII, so it covers the agent's own records (decision 2026-10-02). The probe therefore
// writes as the agent, and test 6c asserts that the owner's own record stays shut.
await test('6b. A consent OPENS a private read of the agent\'s own record, and revoking it CLOSES the read', async () => {
    const probeKey = `profile.consentprobe${Date.now()}`;
    const w = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${agentRestToken}` },
        body: JSON.stringify({ key: probeKey, value: { secret: 'only via consent' }, visibility: 'private' }),
    });
    assert(w.status === 201, `write ${w.status}: ${JSON.stringify(w.body?.error)}`);

    // A second account, which has no reason to see it.
    const readerName = `mcpcntr${Date.now()}`;
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: readerName, display_name: 'Consent Reader', password: 'McpCnt1234' }),
    });
    assert(reg.status === 201, `reader ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, readerName, 'McpCnt1234');
    const readerToken = tok.body.data.token as string;
    const readerGhii = `${readerName}@${NODE_ID}`;
    const readIt = () => json(`/v1/memory/${encodeURIComponent(agentGaii)}/${encodeURIComponent(probeKey)}`,
        { headers: { Authorization: `Bearer ${readerToken}` } });

    // Before: no consent, no read. Without this the "after" could be a key that was never readable.
    const before = await readIt();
    // 2026-12-11: before and after were 403, the existence leak; now the 404 of a missing key
    // (f-2026-11-26-public-memory-read-private-record-existence).
    assert(before.status === 404, `a stranger read a private key with no consent: ${before.status}`);

    const granted = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: { target_gaii: readerGhii, scope: 'local', data_pattern: 'profile.*', purpose: 'read-through probe' },
    }, 1041);
    const grant = JSON.parse(granted.body.result.content[0].text);
    assert(typeof grant.consent_id === 'string', `grant: ${JSON.stringify(grant)}`);

    const during = await readIt();
    assert(during.status === 200, `the consent did not open the read: ${during.status} ${JSON.stringify(during.body?.error)}`);
    assert(during.body.data?.value?.secret === 'only via consent',
        `and did not return the value: ${JSON.stringify(during.body.data?.value)}`);

    const revoked = await mcpRpc('tools/call', {
        name: 'aimeat_consent_revoke', arguments: { consent_id: grant.consent_id },
    }, 1042);
    assert(JSON.parse(revoked.body.result.content[0].text).revoked === true, 'revoke reported');

    const after = await readIt();
    assert(after.status === 404,
        `a REVOKED consent still opens the read: ${after.status} ${JSON.stringify(after.body?.data?.value)}`);
});

// THE REACH OF AN AGENT'S CONSENT, ON BOTH DOORS. aimeat_consent_grant built its caller with the
// owner's account GHII, so a `*` consent through the tool made every private record in the OWNER's
// namespace readable by anyone, while POST /v1/consent with the same token and the same body left
// that record at 403 (secaudit 2026-10, consent-identity). Both readers here are the ones the
// recipient `*` admits: nobody at all, and another account.
await test('6c. an agent\'s wildcard consent does not open the OWNER\'s private record', async () => {
    const ownerGhii = `${ownerName}@${NODE_ID}`;
    const key = `ownercanary${Date.now()}`;
    const w = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ key, value: { note: 'the owner\'s own private record' }, visibility: 'private' }),
    });
    assert(w.status === 201, `owner write ${w.status}: ${JSON.stringify(w.body?.error)}`);

    const strangerName = `mcpcnts${Date.now()}`;
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: strangerName, display_name: 'Cross Owner', password: 'McpCnt1234' }),
    });
    assert(reg.status === 201, `stranger ghii ${reg.status}`);
    const strangerToken = (await ownerSignIn(BASE, strangerName, 'McpCnt1234')).body.data.token as string;
    const url = `/v1/memory/${encodeURIComponent(ownerGhii)}/${encodeURIComponent(key)}`;

    const granted = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: { target_gaii: '*', scope: 'local', data_pattern: 'ownercanary*', purpose: 'reach probe' },
    }, 1043);
    const text = granted.body.result?.content?.[0]?.text ?? '';
    assert(!/PUBLISH/.test(text), `the gate is off on this node, so the grant itself should go through: ${text}`);

    const anon = await json(url);
    expectRefusal(anon, 404, 'NOT_FOUND');
    const cross = await json(url, { headers: { Authorization: `Bearer ${strangerToken}` } });
    expectRefusal(cross, 404, 'NOT_FOUND');

    // The owner still reads their own record, and still sees the agent's consent on their list.
    const mine = await json(url, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(mine.status === 200, `the owner lost the read of their own record: ${mine.status}`);
    const id = JSON.parse(text).consent_id as string;
    const list = await json('/v1/consent', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert((list.body.data?.consents ?? []).some((c: any) => c.id === id), 'the owner cannot see the consent their agent made');
    await json(`/v1/consent/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
});

// The mirror half of the same root cause: accountHoldsConsent admitted the MCP caller for every row
// of the account, so an agent revoked a consent the owner had made in person, which DELETE
// /v1/consent/:id refuses for the same agent. Both doors answer the same now.
await test('6d. an agent cannot revoke a consent the owner made in person, on either door', async () => {
    const granted = await json('/v1/consent', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ data_pattern: 'ownersown.*', recipient: `someone@${NODE_ID}`, purpose: 'the owner\'s own grant' }),
    });
    assert(granted.status === 201, `owner grant ${granted.status}: ${JSON.stringify(granted.body?.error)}`);
    const id = granted.body.data.id as string;

    const rest = await json(`/v1/consent/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${agentRestToken}` } });
    assert(rest.status === 403, `REST let an agent revoke the owner's own consent: ${rest.status}`);

    const mcp = await mcpRpc('tools/call', { name: 'aimeat_consent_revoke', arguments: { consent_id: id } }, 1044);
    const text = mcp.body.result?.content?.[0]?.text ?? '';
    assert(mcp.body.result?.isError === true, `the MCP tool let an agent revoke the owner's own consent: ${text}`);
    assert(text.startsWith('ACCESS_DENIED'), `the two doors answer different codes: ${text}`);

    const read = await json(`/v1/consent/${id}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(read.body.data?.status === 'active', `the consent was revoked anyway: ${JSON.stringify(read.body?.data)}`);
    await json(`/v1/consent/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
});

await test('7. aimeat_consent_grant without ttl_hours creates indefinite consent', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: {
            target_gaii: `${agentGaii}`,
            scope: 'local',
            data_pattern: 'notes.*',
            purpose: 'Indefinite consent test',
        },
    }, 106);
    const result = JSON.parse(body.result.content[0].text);
    assert(typeof result.consent_id === 'string', 'has consent_id');
    assert(result.expires_at === null, `expected null expires_at, got ${result.expires_at}`);
});

// ─── Phase 3: Resource ───
console.log('\nPhase 3 — Resource');

await test('8. Consent resource template listed in resources/templates', async () => {
    const { body } = await mcpRpc('resources/templates/list', {}, 200);
    const templates = body.result?.resourceTemplates ?? [];
    const found = templates.find((t: any) => t.uriTemplate?.includes('consent'));
    assert(found !== undefined, 'consent resource template present');
});

// Feature-list audit row 40: POST /v1/consent filed an agent's grant under the agent's own GAII,
// where the owner's list did not show it and the owner got 403 reading or revoking it; the MCP tool
// filed the same grant under the owner. Both file it under the account now.
await test('9. A consent an agent grants over REST is the owner\'s: listed, readable and revocable by the owner', async () => {
    const name = `cnrest${Date.now().toString(36)}`;
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name, owner: ownerName, capabilities: ['consent'], scopes: ['consent:manage', 'memory:read'] }),
    });
    assert(reg.status === 201, `agent ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(reg.body.data.private_key, gaii + ts) }) });
    const agentToken = tok.body.data.token as string;
    const granted = await json('/v1/consent', {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ data_pattern: 'profile.restconsent.*', recipient: `someone@${NODE_ID}`, purpose: 'REST probe' }),
    });
    assert(granted.status === 201, `agent grant ${granted.status}: ${JSON.stringify(granted.body?.error)}`);
    const id = granted.body.data.id as string;
    const list = await json('/v1/consent', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert((list.body.data?.consents ?? []).some((c: any) => c.id === id), `the owner's list does not show the agent's consent`);
    const read = await json(`/v1/consent/${id}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(read.status === 200, `the owner reads the agent's consent: ${read.status}`);
    const del = await json(`/v1/consent/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(del.status === 200, `the owner revokes the agent's consent: ${del.status} ${JSON.stringify(del.body?.error)}`);
    const revoked = await json('/v1/consent?status=revoked', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert((revoked.body.data?.consents ?? []).some((c: any) => c.id === id), `the revoked consent is not on the revoked list: ${revoked.status}`);
});

// The role (read | write) reaches the AI: the tool takes it and the service decides, as on POST
// /v1/consent. Write is given with a consent only by a workspace's creator in person, so an agent
// asking for it is refused with the reason and the tool that does it.
await test('10. aimeat_consent_grant takes role read', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: { target_gaii: `ghii:someone@${NODE_ID}`, data_pattern: 'notes.role.*', purpose: 'Role read probe', role: 'read' },
    }, 107);
    assert(!body.result?.isError, `role read refused: ${JSON.stringify(body.result ?? body.error)}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(typeof result.consent_id === 'string', 'has consent_id');
});

await test('11. aimeat_consent_grant role write from an agent is refused with WRITE_NOT_SUPPORTED, naming aimeat_workspace_member_grant; nothing granted', async () => {
    const pattern = 'organism.rolecheck.w.rolews.**';
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: { target_gaii: `ghii:someone@${NODE_ID}`, data_pattern: pattern, purpose: 'Role write probe', role: 'write' },
    }, 108);
    const text = String(body.result?.content?.[0]?.text ?? JSON.stringify(body.error ?? body));
    assert(body.result?.isError === true && text.startsWith('WRITE_NOT_SUPPORTED') && text.includes('aimeat_workspace_member_grant'),
        `expected WRITE_NOT_SUPPORTED naming aimeat_workspace_member_grant, got: ${text.slice(0, 300)}`);
    const list = await mcpRpc('tools/call', { name: 'aimeat_consent_list', arguments: {} }, 109);
    const consents = JSON.parse(list.body.result.content[0].text);
    const rows = Array.isArray(consents) ? consents : (consents.consents ?? []);
    assert(!rows.some((c: any) => c.data_pattern === pattern || c.dataPattern === pattern), 'a refused write grant stored a consent');
});

await test('11b. the removed reaches private and dmz are refused on REST (400 INVALID_INPUT, naming local) and MCP, and nothing is granted', async () => {
    const pattern = 'reach.removed.*';
    for (const scope of ['private', 'dmz']) {
        const r = await json('/v1/consent', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ recipient: '*', data_pattern: pattern, purpose: 'reach', scope }) });
        expectRefusal(r, 400, 'INVALID_INPUT');
        assert(r.body.error.message.includes('local'), `the message names local: ${r.body.error.message}`);
        const mcp = await mcpRpc('tools/call', { name: 'aimeat_consent_grant', arguments: { target_gaii: `ghii:someone@${NODE_ID}`, data_pattern: pattern, purpose: 'reach', scope } }, 113);
        const text = String(mcp.body.result?.content?.[0]?.text ?? JSON.stringify(mcp.body.error));
        assert((mcp.body.result?.isError === true || !!mcp.body.error) && text.includes('local'), `MCP ${scope}: ${text.slice(0, 300)}`);
    }
    const list = await json('/v1/consent', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!JSON.stringify(list.body).includes(pattern), 'a refused consent was stored');
});

await test('12. aimeat_consent_grant refuses a role that is neither read nor write', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_consent_grant',
        arguments: { target_gaii: `ghii:someone@${NODE_ID}`, data_pattern: 'notes.role2.*', purpose: 'Bad role probe', role: 'admin' },
    }, 110);
    const refused = body.error !== undefined || body.result?.isError === true;
    assert(refused, `role admin was accepted: ${JSON.stringify(body.result ?? body)}`);
    const list = await mcpRpc('tools/call', { name: 'aimeat_consent_list', arguments: {} }, 111);
    const consents = JSON.parse(list.body.result.content[0].text);
    const rows = Array.isArray(consents) ? consents : (consents.consents ?? []);
    assert(!rows.some((c: any) => c.data_pattern === 'notes.role2.*' || c.dataPattern === 'notes.role2.*'), 'the refused grant stored a consent');
});

// ─── Summary ───
finish();
