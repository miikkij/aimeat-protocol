/**
 * @file e2e-mcp.ts
 * @description E2E tests for the MCP surface: OAuth 2.1 discovery + dynamic client
 *   registration, the authorization-code flow, tool listing/invocation over streamable-http,
 *   and the agent-registration discovery documents (/auth.md + the agent_auth block on
 *   /.well-known/oauth-authorization-server).
 * @version-history
 *   2026-12-18 -- Test 35d: /v1/mcp, /mcp and every /v2/mcp/<role> answer a 401 that names their own
 *     protected-resource document, and that document's resource is the address; an unknown role is 404.
 *   2026-12-16 -- Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 -- Rule 2b: the read-only agent's refused write is read back as absent.
 *   v1.6.4 -- 2026-12-08 -- Phase 13: a PKCE flow without `resource` gets a token bound to the MCP
 *     endpoint in every release, and the endpoint takes it; a missing resource is no longer counted.
 *   v1.6.3 -- 2026-11-15 -- Audit M158, L081, L082: a closed session answers 404; resources/subscribe
 *     answers -32601 always; an anonymous or foreign-owner DELETE is refused and the session survives.
 *   v1.6.2 -- 2026-11-01 -- Test 5b: the authorize step passes OAuth's ui_locales to the consent page as lang.
 *   v1.6.1 -- 2026-10-20 -- Test 15 asserts the server does not declare resources.subscribe, which no
 *     handler serves (test 29 still accepts -32601 for the method).
 *   v1.6.0 -- 2026-10-12 -- MCP-06 (a code without PKCE) and MCP-07 (a foreign resource) ask the node
 *     which release it runs (helpers/node-release.ts): 3.x asserts the issued code and the counter as
 *     before; 4.0.0 asserts 400 invalid_request / invalid_target, no code, and no counter move.
 *   v1.5.0 -- 2026-10-12 -- Every authorization request outside Phase 13 sends PKCE (S256) and the
 *     resource, and every code redemption sends the verifier (helpers/mcp-oauth-pkce.ts), so each
 *     refusal these tests assert is still the one reached when 4.0.0 refuses a request without them.
 *     Phase 13 keeps its flows without PKCE on purpose: they assert what 3.x accepts and counts.
 *   v1.4.0 -- 2026-10-12 -- Phase 13: PKCE and the resource indicator on this 3.x node. A PKCE +
 *     resource flow gives a token whose audience is the MCP endpoint and the endpoint takes it; a
 *     wrong verifier is refused; a code without PKCE or with a foreign resource is still issued and
 *     counted in GET /v1/stats (mcp_oauth_legacy). Core 2026-11 MCP-06, MCP-07.
 *   v1.3.0 -- 2026-09-27 -- Authenticate session close after K01 bound every request to its caller.
 *     The old lifecycle test's setup changes; its close and closed-session assertions stay intact.
 *   v1.2.0 -- 2026-09-26 -- Test 13: a re-spelled copy of the revoked access token (the signature's
 *     unread last bits changed) works before the revocation and is refused after it, on MCP and on
 *     REST (secaudit 2026-09, N4).
 *   v1.1.0 -- 2026-07-14 -- Tests 1 + 1b: agent_auth block on the RFC 8414 metadata and the
 *     /auth.md agent-registration document (agent readiness); header added (campsite rule)
 *   v1.0.0 -- pre-2026-07 -- T-2: MCP tool + OAuth E2E tests
 */
// Run: cd aimeat && pnpm exec tsx test/e2e-mcp.ts

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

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

/**
 * The same token spelled another way. An Ed25519 signature is 64 bytes in 86 base64url characters,
 * so the last character's low four bits are read by nobody: change only those and the copy verifies.
 */
function respelled(token: string): string {
    const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = B64U.indexOf(token[token.length - 1]);
    return token.slice(0, -1) + B64U[(last & 0x30) | ((last + 1) & 0x0f)];
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

// Helper: sign a message with a base64 private key
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams, type McpPkce } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { MCP_OAUTH_LAX_REMOVED_IN } from '../src/mcp/oauth-binding.js';
import { sameJson } from './helpers/same-json.js';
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
        // Return the response matching our request id, or the first one
        body = messages.find(m => m.id === id) ?? messages[0] ?? {};
    } else {
        body = await res.json() as any;
    }
    return { status: res.status, body, headers: res.headers };
}

// ─── State ───
let ownerToken = '';
let ownerPrivKey = '';
let agentToken = '';
let agentPrivKey = '';
let agentGaii = '';
const ownerName = `mcpowner${Date.now()}`;
const agentName = 'mcpagent';

// OAuth state
let clientId = '';
let clientSecret = '';
let authCode = '';
let mcpToken = '';
let refreshToken = '';
let sessionId = '';

console.log('\n=== AIMEAT MCP + OAuth E2E Test ===\n');

// ─── Setup: Register GHII (creates owner) + agent ───
console.log('Setup — Owner (via GHII) & Agent');

await test('Register GHII identity (creates owner)', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: ownerName, display_name: 'MCP Test User', password: 'McpTest1234' }),
    });
    assert(status === 201, `ghii status ${status}: ${JSON.stringify(body)}`);
    ownerPrivKey = body.data.private_key;
    assert(typeof ownerPrivKey === 'string', 'got owner private key');
});

await test('Owner auth token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName, 'McpTest1234');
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
            capabilities: ['memory', 'actions'],
            model: 'gpt-4o',
            scopes: ['*'], // full-surface integration agent; scope FILTERING is covered by e2e-mcp-scopes.ts
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
    assert(typeof agentPrivKey === 'string', 'got agent private key');
});

await test('Agent auth token', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
    agentToken = body.data.token;
});

// ─── Phase 1: OAuth 2.1 Discovery & Registration ───
console.log('\nPhase 1 — OAuth Discovery & Registration');

await test('1. OAuth metadata discovery', async () => {
    const { status, body } = await json('/.well-known/oauth-authorization-server');
    assert(status === 200, `status ${status}`);
    assert(typeof body.authorization_endpoint === 'string', 'has authorization_endpoint');
    assert(typeof body.token_endpoint === 'string', 'has token_endpoint');
    assert(typeof body.registration_endpoint === 'string', 'has registration_endpoint');
    assert(body.response_types_supported.includes('code'), 'supports code');
    assert(body.grant_types_supported.includes('authorization_code'), 'supports auth_code');
    // auth.md convention: skill pointer + machine-readable agent_auth block
    assert(typeof body.skill === 'string' && body.skill.endsWith('/auth.md'), `skill pointer: ${body.skill}`);
    const aa = body.agent_auth;
    assert(aa && typeof aa === 'object', 'has agent_auth block');
    assert(typeof aa.skill === 'string' && aa.skill.endsWith('/auth.md'), `agent_auth.skill: ${aa.skill}`);
    assert(aa.register_uri.endsWith('/v1/agents/device-authorize'), `register_uri: ${aa.register_uri}`);
    assert(aa.claim_uri.endsWith('/v1/agents/device-token'), `claim_uri: ${aa.claim_uri}`);
    assert(aa.token_uri.endsWith('/v1/auth/token'), `token_uri: ${aa.token_uri}`);
    assert(aa.revocation_uri.endsWith('/v1/auth/revoke'), `revocation_uri: ${aa.revocation_uri}`);
    assert(aa.grant_types_supported.includes('urn:ietf:params:oauth:grant-type:device_code'), 'device_code grant');
    assert(aa.credential_types_supported.includes('ed25519_keypair'), 'ed25519 credential type');
    assert(aa.approval?.required === true && aa.approval?.by === 'owner', 'owner approval declared');
    assert(Array.isArray(aa.scopes_default) && aa.scopes_default.length > 0, 'scopes_default present');
    // One COMPLETE registration method in the scanner's vocabulary: "anonymous" requires
    // identity_types_supported to carry the method id + a per-method block with
    // credential_types_supported, plus a claim_uri.
    assert(Array.isArray(aa.identity_types_supported) && aa.identity_types_supported.includes('anonymous'),
        `identity_types_supported: ${JSON.stringify(aa.identity_types_supported)}`);
    assert(Array.isArray(aa.anonymous?.credential_types_supported) && aa.anonymous.credential_types_supported.length > 0,
        'anonymous.credential_types_supported present');
    assert(aa.anonymous.claim_uri.endsWith('/v1/agents/device-token'), `anonymous.claim_uri: ${aa.anonymous?.claim_uri}`);
    // AIMEAT extension: the concrete identity formats live under aimeat_identity_types.
    const idTypes = (aa.aimeat_identity_types ?? []).map((t: any) => t.type);
    assert(JSON.stringify([...idTypes].sort()) === JSON.stringify(['GAII', 'GEAI', 'GHII']),
        `aimeat identity types: ${JSON.stringify(idTypes)}`);
    const gaiiType = aa.aimeat_identity_types.find((t: any) => t.type === 'GAII');
    assert(gaiiType.register_uri.endsWith('/v1/agents/device-authorize'), 'GAII register_uri');
    const geaiType = aa.aimeat_identity_types.find((t: any) => t.type === 'GEAI');
    assert(geaiType.register_uri.endsWith('/v1/ecosystem-apps/hello'), 'GEAI register_uri');
});

await test('1b. /auth.md serves agent-registration instructions as text/markdown', async () => {
    const res = await fetch(`${BASE}/auth.md`);
    assert(res.status === 200, `status ${res.status}`);
    const ct = res.headers.get('content-type') ?? '';
    assert(ct.includes('text/markdown'), `content-type ${ct}`);
    const md = await res.text();
    // The validator recognizes the document by an H1 containing "auth.md".
    const h1 = md.split('\n').find(l => l.startsWith('# ')) ?? '';
    assert(h1.toLowerCase().includes('auth.md'), `H1 must contain "auth.md": ${h1}`);
    // …and scans the markdown itself for the embedded agent_auth block (workos reference
    // AUTH.md carries it inline). It must parse and match the well-known metadata exactly.
    const fence = md.match(/```json\n([\s\S]*?)\n```/);
    assert(fence, 'embedded json block present');
    const embedded = JSON.parse(fence![1]);
    assert(embedded.agent_auth?.register_uri?.endsWith('/v1/agents/device-authorize'),
        `embedded agent_auth.register_uri: ${embedded.agent_auth?.register_uri}`);
    assert(typeof embedded.agent_auth?.skill === 'string', 'embedded agent_auth.skill');
    const wellKnown = await json('/.well-known/oauth-authorization-server');
    assert(sameJson(embedded.agent_auth, wellKnown.body.agent_auth),
        'embedded agent_auth matches the well-known metadata byte-for-byte');
    // The document must describe THIS node's real flow, not boilerplate.
    assert(md.includes(NODE_ID), 'names this node');
    assert(md.includes('/v1/agents/device-authorize'), 'covers device-authorize');
    assert(md.includes('urn:ietf:params:oauth:grant-type:device_code'), 'covers the device_code grant');
    assert(md.includes('/v1/agents/device-token'), 'covers the credential claim');
    assert(md.includes('/v1/auth/token'), 'covers Ed25519 re-authentication');
    assert(md.includes('/v1/auth/revoke'), 'covers revocation');
    assert(md.includes('authorization_pending') && md.includes('slow_down'), 'covers polling errors');
    assert(md.includes('GHII') && md.includes('GAII') && md.includes('GEAI'), 'covers identity types');
    assert(md.toLowerCase().includes('scope'), 'covers scopes');
});

await test('2. Dynamic client registration', async () => {
    const { status, body } = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({
            client_name: 'E2E Test Client',
            redirect_uris: [],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(typeof body.client_id === 'string', 'has client_id');
    assert(typeof body.client_secret === 'string', 'has client_secret');
    clientId = body.client_id;
    clientSecret = body.client_secret;
});

await test('3. Register without client_name → 400', async () => {
    const { status, body } = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({}),
    });
    assert(status === 400, `status ${status}`);
    assert(body.error === 'invalid_request', `error: ${body.error}`);
});

// ─── Phase 2: OAuth Authorization Flow ───
console.log('\nPhase 2 — OAuth Authorization');

// The PKCE material of the code test 4 asks for and tests 9 and 10 redeem.
const flowPkce = mcpPkce(BASE);

await test('4. Request auth code with signature', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + NODE_ID + timestamp;
    const signature = await signMsg(agentPrivKey, message);

    const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        gaii: agentGaii,
        signature,
        timestamp,
        ...authorizeParams(flowPkce),
    });
    const { status, body } = await json(`/v1/mcp/authorize?${params}`);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(typeof body.code === 'string', 'has auth code');
    authCode = body.code;
});

await test('5. Auth without signature → redirects to consent', async () => {
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        ...authorizeParams(mcpPkce(BASE)),
    });
    // Without gaii/signature, server redirects to browser consent flow (302)
    const res = await fetch(`${BASE}/v1/mcp/authorize?${params}`, {
        headers: { 'Content-Type': 'application/json' },
        redirect: 'manual',
    });
    assert(res.status === 302, `status ${res.status}`);
    const location = res.headers.get('location') ?? '';
    assert(location.includes('/v1/oauth/consent'), `redirect: ${location}`);
});

await test('5b. ui_locales becomes the consent page\'s lang, and only for a language this node ships', async () => {
    const consentOf = async (uiLocales: string) => {
        const params = new URLSearchParams({
            response_type: 'code', client_id: clientId, ui_locales: uiLocales, ...authorizeParams(mcpPkce(BASE)),
        });
        const res = await fetch(`${BASE}/v1/mcp/authorize?${params}`, { redirect: 'manual' });
        await res.arrayBuffer();
        assert(res.status === 302, `status ${res.status}`);
        return new URL(res.headers.get('location') ?? '', BASE).searchParams;
    };
    // A store place sends its buyer's language; the first one this node ships wins.
    assert((await consentOf('fi')).get('lang') === 'fi', 'fi was not passed on');
    assert((await consentOf('de es-CO')).get('lang') === 'es', 'the first shipped language of the list was not chosen');
    assert(!(await consentOf('de')).has('lang'), 'a language this node does not ship was passed on');
});

await test('6. Auth with invalid signature → 401', async () => {
    const timestamp = new Date().toISOString();
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        gaii: agentGaii,
        signature: Buffer.from('badsignature').toString('base64'),
        timestamp,
        ...authorizeParams(mcpPkce(BASE)),
    });
    const { status, body } = await json(`/v1/mcp/authorize?${params}`);
    assert(status === 401, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.error === 'access_denied', `error: ${body.error}`);
});

await test('7. Auth with unknown client_id → 400', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + NODE_ID + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const params = new URLSearchParams({
        response_type: 'code',
        client_id: 'unknown-client-id',
        gaii: agentGaii,
        signature,
        timestamp,
        ...authorizeParams(mcpPkce(BASE)),
    });
    const { status, body } = await json(`/v1/mcp/authorize?${params}`);
    assert(status === 400, `status ${status}`);
    assert(body.error === 'invalid_client', `error: ${body.error}`);
});

await test('8. Unsupported response_type → 400', async () => {
    const params = new URLSearchParams({
        response_type: 'token',
        client_id: clientId,
    });
    const { status, body } = await json(`/v1/mcp/authorize?${params}`);
    assert(status === 400, `status ${status}`);
    assert(body.error === 'unsupported_response_type', `error: ${body.error}`);
});

// ─── Phase 3: Token Exchange ───
console.log('\nPhase 3 — Token Exchange');

await test('9. Exchange auth code for tokens', async () => {
    const { status, body } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code',
            code: authCode,
            client_id: clientId,
            client_secret: clientSecret,
            ...tokenParams(flowPkce),
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(typeof body.access_token === 'string', 'has access_token');
    assert(typeof body.refresh_token === 'string', 'has refresh_token');
    assert(body.token_type === 'Bearer', `token_type: ${body.token_type}`);
    mcpToken = body.access_token;
    refreshToken = body.refresh_token;
});

await test('10. Code is single-use → 400', async () => {
    const { status, body } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code',
            code: authCode,
            client_id: clientId,
            client_secret: clientSecret,
            ...tokenParams(flowPkce),
        }),
    });
    assert(status === 400, `status ${status}`);
    assert(body.error === 'invalid_grant', `error: ${body.error}`);
});

await test('11. Refresh token exchange', async () => {
    const { status, body } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: clientId,
            client_secret: clientSecret,
        }),
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(typeof body.access_token === 'string', 'new access_token');
    assert(typeof body.refresh_token === 'string', 'new refresh_token');
    // Use new tokens going forward
    mcpToken = body.access_token;
    refreshToken = body.refresh_token;
});

await test('12. Refresh with wrong client → 400', async () => {
    const { status, body } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: 'wrong-client-id',
            client_secret: 'wrong-secret',
        }),
    });
    // Either 400 invalid_grant or 401 invalid_client
    assert(status === 400 || status === 401, `status ${status}`);
});

await test('13. Token revocation', async () => {
    // Get a fresh token to revoke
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
    const { body: tokenBody } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({
            grant_type: 'authorization_code',
            code: authBody.code,
            client_id: clientId,
            client_secret: clientSecret,
            ...tokenParams(pkce),
        }),
    });
    const tokenToRevoke = tokenBody.access_token;
    const refreshToRevoke = tokenBody.refresh_token;

    // A session handshake with THIS token: it works before the revocation, so what follows is the
    // revocation and not a token that never worked.
    const openSession = async (token: string) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                jsonrpc: '2.0', id: 900, method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'revoke probe', version: '1.0.0' } },
            }),
        });
        return res.status;
    };
    const before = await openSession(tokenToRevoke);
    assert(before === 200, `the fresh token must work before revocation, got ${before}`);
    // Another spelling of the same token: the signature's last character carries four bits nobody
    // reads, so this copy verifies. It works now, which is what makes the check after the revocation
    // mean something (secaudit 2026-09, N4).
    const copy = respelled(tokenToRevoke);
    const copyBefore = await openSession(copy);
    assert(copyBefore === 200, `the re-spelled copy must work before revocation, got ${copyBefore}`);

    const { status, body } = await json('/v1/mcp/token/revoke', {
        method: 'POST',
        body: JSON.stringify({ token: tokenToRevoke }),
    });
    assert(status === 200, `status ${status}`);
    assert(body.revoked === true, 'revoked');

    // `revoked: true` is answered unconditionally per RFC 7009 — test 14 revokes a nonsense string
    // and gets the same body — so the echo proves nothing. The credential itself has to stop working.
    const after = await openSession(tokenToRevoke);
    assert(after === 401, `a revoked access token must be refused, got ${after}`);
    // …in every spelling: the copy is the same token.
    const copyAfter = await openSession(copy);
    assert(copyAfter === 401, `a re-spelled copy of a revoked access token must be refused, got ${copyAfter}`);
    const copyRest = await json('/v1/memory?limit=1', { headers: { Authorization: `Bearer ${copy}` } });
    assert(copyRest.status === 401, `the re-spelled copy must be refused on REST too, got ${copyRest.status}`);

    // The refresh token is a SEPARATE credential and is revoked separately (the same endpoint takes
    // both). Revoking it must stop the exchange, or a leaked pair can mint its way back forever.
    if (refreshToRevoke) {
        const stillWorks = await json('/v1/mcp/token', {
            method: 'POST',
            body: JSON.stringify({
                grant_type: 'refresh_token', refresh_token: refreshToRevoke,
                client_id: clientId, client_secret: clientSecret,
            }),
        });
        assert(stillWorks.status === 200, `the refresh token works before ITS revocation, got ${stillWorks.status}`);
        const rotated = stillWorks.body.refresh_token ?? refreshToRevoke;

        const revokeRefresh = await json('/v1/mcp/token/revoke', {
            method: 'POST',
            body: JSON.stringify({ token: rotated, token_type_hint: 'refresh_token' }),
        });
        assert(revokeRefresh.status === 200, `revoke refresh: ${revokeRefresh.status}`);

        const renew = await json('/v1/mcp/token', {
            method: 'POST',
            body: JSON.stringify({
                grant_type: 'refresh_token', refresh_token: rotated,
                client_id: clientId, client_secret: clientSecret,
            }),
        });
        assert(renew.status === 400 || renew.status === 401,
            `a revoked refresh token must not mint a new access token, got ${renew.status}: ${JSON.stringify(renew.body).slice(0, 160)}`);
    }
});

await test('14. Revoke already-revoked token → 200', async () => {
    const { status, body } = await json('/v1/mcp/token/revoke', {
        method: 'POST',
        body: JSON.stringify({ token: 'nonexistent-token-value' }),
    });
    assert(status === 200, `status ${status}`);
    assert(body.revoked === true, 'revoked (RFC 7009)');
});

// ─── Phase 4: MCP Session Lifecycle ───
console.log('\nPhase 4 — MCP Session Lifecycle');

await test('15. Initialize MCP session', async () => {
    const { status, body, headers } = await mcpRpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'E2E Test', version: '1.0.0' },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.result !== undefined, `has result: ${JSON.stringify(body)}`);
    assert(body.result.protocolVersion !== undefined, 'has protocolVersion');
    assert(body.result.capabilities !== undefined, 'has capabilities');
    // Declared only what is served: no handler answers resources/subscribe (test 29).
    assert(body.result.capabilities.resources?.subscribe !== true, `resources.subscribe is not declared: ${JSON.stringify(body.result.capabilities)}`);
    const sid = sessionId;
    assert(typeof sid === 'string' && sid.length > 0, `has mcp-session-id: "${sid}"`);

    // Send initialized notification (required by MCP spec)
    const notifRes = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
            'mcp-session-id': sessionId,
            'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    await notifRes.text();
});

await test('16. List tools', async () => {
    const { status, body } = await mcpRpc('tools/list', {}, 2);
    assert(status === 200, `status ${status}`);
    assert(body.result?.tools !== undefined, 'has tools');
    const toolNames = body.result.tools.map((t: any) => t.name);
    assert(toolNames.includes('aimeat_memory_write'), 'has aimeat_memory_write');
    assert(toolNames.includes('aimeat_memory_read'), 'has aimeat_memory_read');
    assert(toolNames.includes('aimeat_catalogue_search'), 'has aimeat_catalogue_search');
    assert(toolNames.includes('aimeat_discover'), 'has aimeat_discover');
    assert(toolNames.includes('aimeat_wallet_balance'), 'has aimeat_wallet_balance');
    assert(toolNames.includes('aimeat_agent_profile'), 'has aimeat_agent_profile');
    assert(toolNames.includes('aimeat_board_read'), 'has aimeat_board_read');
    assert(toolNames.includes('aimeat_storage_upload'), 'has aimeat_storage_upload');
    assert(toolNames.includes('aimeat_storage_download'), 'has aimeat_storage_download');
    assert(body.result.tools.length >= 50, `expected at least 50 tools, got ${body.result.tools.length}`);
});

await test('17. List resources', async () => {
    const { status, body } = await mcpRpc('resources/list', {}, 3);
    assert(status === 200, `status ${status}`);
    assert(body.result?.resources !== undefined, 'has resources');
    // Should have the wallet resource at minimum (static URI)
    // Memory and storage resource templates are listed via resourceTemplates
});

// ─── Phase 5: MCP Tool Invocation ───
console.log('\nPhase 5 — MCP Tool Invocation');

await test('18. aimeat_memory_write', async () => {
    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_memory_write',
        arguments: { key: 'mcp-test-key', value: { greeting: 'hello from MCP' }, visibility: 'private' },
    }, 10);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const result = JSON.parse(body.result.content[0].text);
    assert(result.written === true, 'written');
    assert(result.key === 'mcp-test-key', `key: ${result.key}`);
});

await test('19. aimeat_memory_read', async () => {
    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_memory_read',
        arguments: { key: 'mcp-test-key' },
    }, 11);
    assert(status === 200, `status ${status}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.key === 'mcp-test-key', `key: ${result.key}`);
    assert(result.value?.greeting === 'hello from MCP', `value: ${JSON.stringify(result.value)}`);
});

await test('20. aimeat_memory_list', async () => {
    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_memory_list',
        arguments: {},
    }, 12);
    assert(status === 200, `status ${status}`);
    const entries = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(entries), 'is array');
    const found = entries.find((e: any) => e.key === 'mcp-test-key');
    assert(found !== undefined, 'contains mcp-test-key');
    // F4: registerTool outputSchema → structuredContent present alongside text
    assert(Array.isArray(body.result.structuredContent?.items), 'has structuredContent.items array');
});

await test('21. aimeat_catalogue_search', async () => {
    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_catalogue_search',
        arguments: {},
    }, 13);
    assert(status === 200, `status ${status}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(result), 'is array');
});

await test('21b. aimeat_discover (map + find)', async () => {
    const map = await mcpRpc('tools/call', { name: 'aimeat_discover', arguments: { mode: 'map', scope: 'own' } }, 131);
    assert(map.status === 200, `map status ${map.status}`);
    const mapResult = JSON.parse(map.body.result.content[0].text);
    assert(Array.isArray(mapResult.types), 'map: types is array');
    assert(typeof mapResult.total === 'number', 'map: total is number');

    const find = await mcpRpc('tools/call', { name: 'aimeat_discover', arguments: { mode: 'find', scope: 'own' } }, 132);
    assert(find.status === 200, `find status ${find.status}`);
    const findResult = JSON.parse(find.body.result.content[0].text);
    assert(Array.isArray(findResult.entries), 'find: entries is array');
    assert(findResult.facets && Array.isArray(findResult.facets.types), 'find: inline facets present');
});

await test('22. aimeat_wallet_balance', async () => {
    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_wallet_balance',
        arguments: {},
    }, 14);
    assert(status === 200, `status ${status}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(typeof result.balance === 'number', `balance: ${result.balance}`);
    assert(typeof result.in_escrow === 'number', `in_escrow: ${result.in_escrow}`);
    assert(typeof result.available === 'number', `available: ${result.available}`);
    // F4: machine-readable structuredContent mirrors the text payload
    assert(typeof body.result.structuredContent?.balance === 'number', 'has structuredContent.balance');
});

await test('23. aimeat_agent_profile', async () => {
    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_agent_profile',
        arguments: { gaii: agentGaii },
    }, 15);
    assert(status === 200, `status ${status}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.gaii === agentGaii, `gaii: ${result.gaii}`);
    assert(typeof result.gaii === 'string', 'has gaii in profile');
});

await test('24. aimeat_board_read', async () => {
    // The board_id is an ID, not a name. This test used to pass the NAME and assert only that an
    // array came back — and it did, empty, because the tool listed posts for a board id that never
    // existed and never loaded the board to find out. Once the tool started ruling on visibility
    // (services/boards/read-access.ts) the same call answered "Board not found", which is the honest
    // answer to the question the test was actually asking.
    //
    // SHARED rather than private, and that distinction is the rule rather than a test convenience:
    // a private board belongs to the person and not to their agents, so an agent session reading its
    // own owner's private board is refused on both doors. isSameOwner grants access on a shared
    // board only. The board here is created by the OWNER and read by the AGENT, which is exactly the
    // same-owner case.
    const made = await json('/v1/boards', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'mcp-test-board', description: 'Board for MCP test', visibility: 'shared' }),
    });
    const boardId = made.body?.data?.board?.id ?? made.body?.data?.id;
    assert(typeof boardId === 'string' && boardId.length > 0, `no board id: ${JSON.stringify(made.body)}`);

    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_read',
        arguments: { board_id: boardId },
    }, 16);
    assert(status === 200, `status ${status}`);
    assert(body.result?.isError !== true, `the board's own owner was refused: ${body.result?.content?.[0]?.text}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(result), 'is array');
});

await test('24b. aimeat_storage_download returns a handle for binaries (F11: no base64 in context)', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
    // Upload a binary file inline (small, but image mime → not inlineable on download)
    const up = await mcpRpc('tools/call', {
        name: 'aimeat_storage_upload',
        arguments: { key: 'mcp-bin.png', data_base64: bytes.toString('base64'), mime_type: 'image/png' },
    }, 17);
    assert(up.status === 200, `upload status ${up.status}: ${JSON.stringify(up.body)}`);

    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_storage_download',
        arguments: { key: 'mcp-bin.png' },
    }, 18);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const content = body.result.content;
    const link = content.find((c: any) => c.type === 'resource_link');
    assert(link !== undefined, 'has resource_link content block');
    assert(link.uri === 'aimeat://storage/mcp-bin.png', `resource_link uri: ${link.uri}`);
    const textBlock = content.find((c: any) => c.type === 'text');
    const meta = JSON.parse(textBlock.text);
    assert(meta.mode === 'handle', `mode: ${meta.mode}`);
    assert(typeof meta.download_url === 'string' && meta.download_url.includes('/v1/download/'), `download_url: ${meta.download_url}`);
    assert(meta.data_base64 === undefined, 'must NOT inline base64 for a binary');
    assert(!textBlock.text.includes('iVBOR') && !textBlock.text.includes(bytes.toString('base64')), 'raw bytes must not appear in the result');

    // The presigned download_url returns the actual bytes (no auth header)
    const dl = await fetch(meta.download_url);
    assert(dl.status === 200, `download status ${dl.status}`);
    const got = Buffer.from(await dl.arrayBuffer());
    assert(got.equals(bytes), 'downloaded bytes match the uploaded bytes');
});

await test('24c. aimeat_storage_download inline=true returns small text content', async () => {
    const text = 'hello inline text';
    const up = await mcpRpc('tools/call', {
        name: 'aimeat_storage_upload',
        arguments: { key: 'mcp-note.txt', data_base64: Buffer.from(text).toString('base64'), mime_type: 'text/plain' },
    }, 19);
    assert(up.status === 200, `upload status ${up.status}`);

    const { status, body } = await mcpRpc('tools/call', {
        name: 'aimeat_storage_download',
        arguments: { key: 'mcp-note.txt', inline: true },
    }, 23);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.mode === 'inline', `mode: ${result.mode}`);
    assert(result.content_text === text, `content_text: ${result.content_text}`);
});

// ─── Phase 6: MCP Resource Read ───
console.log('\nPhase 6 — MCP Resource Read');

await test('25. Read memory resource', async () => {
    const { status, body } = await mcpRpc('resources/read', {
        uri: 'aimeat://memory/mcp-test-key',
    }, 20);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.result?.contents?.[0] !== undefined, 'has contents');
    const text = body.result.contents[0].text;
    const parsed = JSON.parse(text);
    assert(parsed.greeting === 'hello from MCP', `value: ${text}`);
});

await test('26. Read wallet resource', async () => {
    const { status, body } = await mcpRpc('resources/read', {
        uri: `aimeat://wallet/${encodeURIComponent(agentGaii)}`,
    }, 21);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.result?.contents?.[0] !== undefined, 'has contents');
    const parsed = JSON.parse(body.result.contents[0].text);
    assert(typeof parsed.balance === 'number', `balance: ${parsed.balance}`);
});

await test('27. Read non-existent memory resource', async () => {
    const { status, body } = await mcpRpc('resources/read', {
        uri: 'aimeat://memory/nonexistent-key-xyz',
    }, 22);
    assert(status === 200, `status ${status}`);
    assert(body.result?.contents?.[0]?.text === 'Not found', `text: ${body.result?.contents?.[0]?.text}`);
});

// ─── Phase 7: SSE & Resource Subscriptions ───
console.log('\nPhase 7 — SSE & Subscriptions');

await test('28. SSE stream opens with valid session', async () => {
    // Open SSE connection with abort controller for timeout
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2000);

    try {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'GET',
            headers: {
                'mcp-session-id': sessionId,
                'mcp-protocol-version': '2025-03-26',
                Accept: 'text/event-stream',
                ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
            },
            signal: controller.signal,
        });
        assert(res.status === 200, `status ${res.status}`);
        const ct = res.headers.get('content-type') ?? '';
        assert(ct.includes('text/event-stream'), `content-type: ${ct}`);
        // SSE connection established — abort after verifying
        controller.abort();
    } catch (err: any) {
        // AbortError is expected after we verify the connection
        if (err.name !== 'AbortError') throw err;
    } finally {
        clearTimeout(timeout);
    }
});

await test('29. Subscribe to memory resource → -32601 (not served)', async () => {
    // resources.subscribe is not declared (test 15), so the method must answer method-not-found:
    // a handler that returns success while subscribing to nothing would mislead the client.
    const { status, body } = await mcpRpc('resources/subscribe', {
        uri: 'aimeat://memory/mcp-test-key',
    }, 30);
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === -32601, `expected -32601, got ${JSON.stringify(body)}`);
});

await test('30. SSE without session ID → 400', async () => {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
    });
    assert(res.status === 400, `status ${res.status}`);
});

// ─── Phase 8: Session Close ───
console.log('\nPhase 8 — Session Close');

await test('30b. DELETE without a token → 401, by another owner → 403; the session survives both', async () => {
    const del = (auth?: string) => fetch(`${BASE}/v1/mcp`, {
        method: 'DELETE',
        headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' },
    });
    const anon = await del();
    const anonBody = await anon.json() as any;
    assert(anon.status === 401 && anonBody.error?.code === -32001, `anonymous: ${anon.status} ${JSON.stringify(anonBody)}`);
    const otherName = `mcpother${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: otherName, display_name: 'Other', password: 'McpTest1234' }) });
    assert(reg.status === 201, `second owner: ${reg.status}`);
    const other = (await ownerSignIn(BASE, otherName, 'McpTest1234')).body.data.token;
    const foreign = await del(other);
    const foreignBody = await foreign.json() as any;
    assert(foreign.status === 403 && foreignBody.error?.code === -32003, `foreign owner: ${foreign.status} ${JSON.stringify(foreignBody)}`);
    const { status, body } = await mcpRpc('tools/list', {}, 31);
    assert(status === 200 && Array.isArray(body.result?.tools), `session must still serve: ${status} ${JSON.stringify(body).slice(0, 200)}`);
});

await test('31. Close MCP session', async () => {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'DELETE',
        headers: {
            Authorization: `Bearer ${mcpToken}`,
            'mcp-session-id': sessionId,
            'mcp-protocol-version': '2025-03-26',
        },
    });
    assert(res.status === 200, `status ${res.status}`);
    const body = await res.json() as any;
    assert(body.closed === true, 'closed');
});

await test('32. Request on closed session → 404 session not found', async () => {
    // After closing, the old session id must be unknown: the spec's 404, never a 200 from the old transport
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
            'mcp-session-id': sessionId,
            'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }),
    });
    // The old session is gone: the POST handler answers 404 -32600 so the client re-initializes.
    const text = await res.text();
    let code: unknown;
    try { code = JSON.parse(text).error?.code; } catch { /* an SSE answer from a live transport */ }
    assert(res.status === 404 && code === -32600, `status ${res.status}: ${text.slice(0, 200)}`);
});

// ─── A client_id that is a URL ───
//
// MCP recommended Client ID Metadata Documents in 2025-11-25 and deprecated Dynamic Client
// Registration in 2026-07-28. Instead of POSTing itself here to be given an id, a client's
// `client_id` IS an https URL and the document there says who it is and where it may be sent back.
//
// THE SECOND TEST IS THE MECHANISM. A document naming a different client_id is one somebody copied,
// and honouring it would let whoever can host a file borrow another client's identity. Everything
// else here is hygiene around that one comparison.

// WHAT THIS SUITE CAN AND CANNOT PROVE, said plainly because the first version of these tests did
// not. The mechanism — a document naming a different client is refused, a missing redirect list is
// refused, the owner sees a name — is a decision about BYTES and is covered exactly in
// test/unit/oauth-client-metadata.test.ts, where it can be asserted without a network.
//
// It cannot be covered here. The document must be served over https or the scheme fence refuses it
// before any of that code runs, and a loopback https server would need a certificate the node under
// test trusts. The first version of these tests served plain http and passed: every one of them was
// proving the https fence a second time and the mechanism never. That is the kind of green tick this
// project has spent the week deleting, so the two things this door really does decide are what is
// left here.
await test('36. The authorization server declares that a client may be a URL', async () => {
    // A client cannot try a mechanism it has no way to learn about, and the only other advertised
    // road in is the registration endpoint that 2026-07-28 deprecates.
    const { body } = await json('/.well-known/oauth-authorization-server');
    assert(body.client_id_metadata_document_supported === true,
        `client_id_metadata_document_supported should be declared, got ${body.client_id_metadata_document_supported}`);
});

await test('37. A client_id that is not https is refused, and never fetched', async () => {
    // THE SSRF FENCE, at the public door where the attack actually arrives. The link-local address
    // is where this stops being a client lookup and becomes a read of the machine's own credentials;
    // 127.0.0.1:1 is the same shape pointed inward. Both are refused on the SCHEME, before any
    // outbound request exists to be blocked later.
    for (const bad of [
        'http://169.254.169.254/latest/meta-data/',
        'http://127.0.0.1:1/client.json',
        'file:///etc/passwd',
        'https://client.test/doc.json#frag',
    ]) {
        const r = await json(`/v1/mcp/authorize?response_type=code&client_id=${encodeURIComponent(bad)}&redirect_uri=${encodeURIComponent('https://x.test/cb')}&${new URLSearchParams(authorizeParams(mcpPkce(BASE)))}`);
        assert(r.status === 400 && r.body?.error === 'invalid_client',
            `${bad} must be refused as invalid_client, got ${r.status} ${JSON.stringify(r.body)}`);
    }
});

await test('38b. A scope refusal tells the CLIENT what to ask for, not only the log', async () => {
    // This node has always named the missing scope in the message, which is right for a developer
    // reading a log and useless to the agent that hit it: its only move was to stop, or to have its
    // owner re-approve it from scratch — re-granting every permission it already had to add one.
    //
    // RFC 6750 §3.1 defines the machine-readable form and MCP adopted it in 2025-11-25 (SEP-835).
    // The header is the same one that carries the OAuth challenge on a 401, so a client already
    // parses it. Asserted on the HEADER, because the sentence was always there and is not the change.
    const scoped = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'narrowagent', owner: ownerName, capabilities: [], scopes: ['memory:read'] }),
    });
    assert(scoped.status === 201, `narrow agent ${scoped.status}: ${JSON.stringify(scoped.body?.error)}`);
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({
            gaii: scoped.body.data.agent.gaii, timestamp: ts,
            signature: await signMsg(scoped.body.data.private_key, scoped.body.data.agent.gaii + ts),
        }),
    });

    const refused = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${tok.body.data.token}` },
        body: JSON.stringify({ key: 'x', value: { a: 1 }, visibility: 'private' }),
    });
    assert(refused.status === 403, `a read-only agent must be refused a write, got ${refused.status}`);
    const kept = await json('/v1/memory/x', { headers: { Authorization: `Bearer ${tok.body.data.token}` } });
    assert(kept.status === 404, `the refused write was stored: ${kept.status}`);

    const challenge = refused.headers.get('www-authenticate') ?? '';
    assert(challenge.includes('error="insufficient_scope"'),
        `the refusal must be machine-readable, got ${challenge || '(no header)'}`);
    assert(/scope="[^"]*memory:write[^"]*"/.test(challenge),
        `and must name the scope to ask for, got ${challenge}`);
});

await test('38. An unknown client is told which of the two roads to take', async () => {
    // The refusal names the mechanism, because "Unknown client_id" alone leaves a client that could
    // have used a metadata document with no way to find out that it could.
    const r = await json(`/v1/mcp/authorize?response_type=code&client_id=never-registered&redirect_uri=https%3A%2F%2Fx.test%2Fcb&${new URLSearchParams(authorizeParams(mcpPkce(BASE)))}`);
    assert(r.status === 400 && r.body?.error === 'invalid_client', `expected invalid_client, got ${r.status}`);
    assert(/metadata document/i.test(r.body?.error_description ?? ''),
        `the refusal should name the other road, got ${r.body?.error_description}`);
});

// ─── What a stranger with no account may learn, and what they may not ───
//
// A foreign agent arriving with nothing but the hostname could not learn ONE capability of this
// node without a credential first, which is the wrong way round: you decide whether to ask your
// owner for an account by knowing what the account is for. `tools/list` now answers the contract —
// names, descriptions, input shapes, all of it already public in openapi.json — and nothing else
// moved. The three assertions are the three halves of "discoverable but not usable".

async function anonRpc(method: string, id: number) {
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: {} }),
    });
    return { status: res.status, body: await res.json() as any, challenge: res.headers.get('www-authenticate') };
}

await test('33. tools/list without a credential answers the catalogue', async () => {
    const { status, body } = await anonRpc('tools/list', 401);
    assert(status === 200, `status ${status}: ${JSON.stringify(body).slice(0, 200)}`);
    const tools = body.result?.tools;
    assert(Array.isArray(tools) && tools.length > 50, `expected the catalogue, got ${Array.isArray(tools) ? tools.length : typeof tools}`);
    const one = tools.find((t: any) => t.name === 'aimeat_memory_read');
    assert(!!one, 'a known tool is in the list');
    assert(typeof one.description === 'string' && one.description.length > 20, 'and it carries its description');
    assert(one.inputSchema?.type === 'object' && one.inputSchema.properties, 'and an input schema a client can read');
});

await test('34. …and knowing a tool exists is not permission to call it', async () => {
    // The whole point. Reading the contract must not become access to anything behind it.
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 402, method: 'tools/call', params: { name: 'aimeat_memory_read', arguments: { key: 'x' } } }),
    });
    assert(res.status === 401, `tools/call without a credential must be refused, got ${res.status}`);
});

await test('35b. The two protected-resource documents each name what their own address means', async () => {
    // RFC 9728 §3.1 gives a resource WITH A PATH its metadata at `/.well-known/…-resource<path>`,
    // so the bare URL describes the ORIGIN. The apex answered `<origin>/v1/mcp` there, which §3.3
    // entitles a conformant client to reject — and isitagentready did, against production, while
    // the MCP 401 challenge was pointing every client at exactly that document. The app-origin and
    // portfolio branches had been fixed for this in July; the branch the fix started from had not.
    const origin = BASE.replace(/\/+$/, '');
    const bare = await json('/.well-known/oauth-protected-resource');
    assert(bare.status === 200, `bare metadata: ${bare.status}`);
    assert(bare.body.resource === origin,
        `the bare well-known URL describes the origin, got ${bare.body.resource}`);

    const scoped = await json('/.well-known/oauth-protected-resource/v1/mcp');
    assert(scoped.status === 200, `scoped metadata: ${scoped.status}`);
    assert(scoped.body.resource === `${origin}/v1/mcp`,
        `the path-suffixed URL describes the MCP endpoint, got ${scoped.body.resource}`);
    assert(Array.isArray(scoped.body.authorization_servers) && scoped.body.authorization_servers.length > 0,
        'and it still says where to get a token');
});

await test('35c. The 401 challenge points at the document that matches the resource', async () => {
    // The half that makes the other half safe. A challenge naming the origin's document sends a
    // client protecting /v1/mcp to a `resource` it must reject; these two ship together or the
    // change is worse than what it replaced.
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    const challenge = res.headers.get('www-authenticate') ?? '';
    assert(challenge.includes('/.well-known/oauth-protected-resource/v1/mcp'),
        `the challenge must name the MCP resource's own metadata, got ${challenge}`);
    // Fetch what the challenge actually names and check the client would accept it.
    const named = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
    assert(!!named, `the challenge carries a resource_metadata URL, got ${challenge}`);
    const doc = await (await fetch(named!)).json() as any;
    assert(doc.resource === `${BASE.replace(/\/+$/, '')}/v1/mcp`,
        `and that document names the resource the client is talking to, got ${doc.resource}`);
});

await test('35d. Every MCP address names its own document, and that document names the address', async () => {
    // The /mcp alias and each /v2/mcp/<role> surface are resource identifiers of their own. A 401 on
    // /v2/mcp/primitives named the /v1/mcp document and /.well-known/…/v2/mcp/primitives was 404, so a
    // client following RFC 9728 §3.3 found no document it could accept and refused the server
    // (Copilot Studio: "Can't create MCP server"). Each address is followed the way a client does:
    // the challenge, then the document it names, then that document's `resource`.
    const origin = BASE.replace(/\/+$/, '');
    const roles = ['appdev', 'agent', 'service', 'admin', 'commerce', 'primitives', 'chat', 'full'];
    for (const path of ['/v1/mcp', '/mcp', ...roles.map(r => `/v2/mcp/${r}`)]) {
        const res = await fetch(`${BASE}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
        });
        assert(res.status === 401, `${path}: initialize without a credential is 401, got ${res.status}`);
        const challenge = res.headers.get('www-authenticate') ?? '';
        const named = challenge.match(/resource_metadata="([^"]+)"/)?.[1];
        assert(named === `${origin}/.well-known/oauth-protected-resource${path}`,
            `${path}: the challenge names this address's own document, got ${challenge}`);
        const meta = await fetch(named!);
        assert(meta.status === 200, `${path}: the named document answers 200, got ${meta.status}`);
        const doc = await meta.json() as any;
        assert(doc.resource === `${origin}${path}`, `${path}: the document's resource is the address, got ${doc.resource}`);
        assert(Array.isArray(doc.authorization_servers) && doc.authorization_servers[0] === origin,
            `${path}: and it names this node as the authorization server, got ${JSON.stringify(doc.authorization_servers)}`);
    }
    const unknown = await fetch(`${BASE}/.well-known/oauth-protected-resource/v2/mcp/nosuchrole`);
    assert(unknown.status === 404, `an unknown surface has no document, got ${unknown.status}`);
});

await test('35. initialize is still refused, and still points at the OAuth flow', async () => {
    // DELIBERATE, and the temptation to open it is real because a readiness scanner probes exactly
    // this method. Every real MCP client initializes first and finds the OAuth flow through this
    // 401's WWW-Authenticate header; answering 200 with no session would walk Claude, Cursor and
    // the rest past their only signpost and fail them one call later.
    const { status, challenge } = await anonRpc('initialize', 1);
    assert(status === 401, `initialize without a credential stays 401, got ${status}`);
    assert(!!challenge && challenge.includes('resource_metadata'),
        `and the challenge still names where to authenticate, got ${challenge}`);
});

// ─── The consent door: who may approve, and with what ───
console.log('\nPhase 9 — POST /v1/mcp/authorize-consent: the principal, not the name');
// This door hands out an authorization code that mints a token carrying the TARGET AGENT's full
// scope list. It had no test at all, and a code review on 2026-09-06 found its entire authorization
// was `agent.owner !== ownerPayload.owner` — a comparison of the owner NAME, which reads the same on
// an owner session, an agent JWT, an ecosystem token, a PAT and an app grant. Invariant 11.

async function registerConsentClient(name: string): Promise<string> {
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: name }) });
    const id = reg.body.client_id ?? reg.body.data?.client_id;
    assert(typeof id === 'string', `register ${name}: ${reg.status} ${JSON.stringify(reg.body).slice(0, 200)}`);
    return id as string;
}

await test('An AGENT token cannot approve a consent, even for its own owner', async () => {
    // THE ESCALATION THIS CLOSES: a scope-limited principal registers a client at the open
    // registration door, posts its OWN bearer here as owner_token, and is handed a credential with
    // the target agent's whole scope list. The owner name matched, so the old check admitted it.
    const clientId = await registerConsentClient('consent-probe');
    const r = await json('/v1/mcp/authorize-consent', {
        method: 'POST',
        body: JSON.stringify({ client_id: clientId, gaii: agentGaii, owner_token: agentToken, ...authorizeParams(mcpPkce(BASE)) }),
    });
    assert(r.status === 403, `an agent token must not approve a consent, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert(!('code' in (r.body ?? {})), `no authorization code may be issued: ${JSON.stringify(r.body).slice(0, 200)}`);
});

await test('The OWNER session still approves — the fix costs the real path nothing', async () => {
    const clientId = await registerConsentClient('consent-owner');
    const r = await json('/v1/mcp/authorize-consent', {
        method: 'POST',
        body: JSON.stringify({ client_id: clientId, gaii: agentGaii, owner_token: ownerToken, ...authorizeParams(mcpPkce(BASE)) }),
    });
    assert(r.status === 200, `the owner must still be able to approve, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    // Feature-list audit row 2: GET /v1/mcp/approval-check told anybody, with no credential, whether
    // an owner had approved a client for an agent, and no page called it. It is gone.
    const check = await fetch(`${BASE}/v1/mcp/approval-check?client_id=${encodeURIComponent(clientId)}&gaii=${encodeURIComponent(agentGaii)}`);
    assert(check.status === 404, `the unauthenticated approval oracle still answers: ${check.status}`);
});

// ─── The signature in the query string, and the two allowlists an omission used to switch off ───
console.log('\nPhase 12 — A signed GET is recent, single-use, and bounded by what was registered');

/** A signed authorize request for this agent, with PKCE and resource, ready to send more than once. */
async function signedAuthorizeQuery(clientId: string, timestamp = new Date().toISOString(), pkce: McpPkce = mcpPkce(BASE)): Promise<string> {
    const signature = await signMsg(agentPrivKey, agentGaii + NODE_ID + timestamp);
    return new URLSearchParams({ response_type: 'code', client_id: clientId, gaii: agentGaii, signature, timestamp, ...authorizeParams(pkce) }).toString();
}

await test('A signed authorize URL works ONCE — the second send of the same bytes is refused', async () => {
    // THE DEFECT: this is a GET, so the whole signed request travels in a query string and lands in
    // the access log, every proxy in front of it, the browser history and the Referer of whatever
    // the redirect reaches. Nothing spent the signature, so one captured URL minted authorization
    // codes for that agent forever.
    const clientId = await registerConsentClient('replay-probe');
    const qs = await signedAuthorizeQuery(clientId);

    const first = await json(`/v1/mcp/authorize?${qs}`);
    assert(first.status === 200 && typeof first.body.code === 'string',
        `the first send must work: ${first.status} ${JSON.stringify(first.body).slice(0, 200)}`);

    const replay = await json(`/v1/mcp/authorize?${qs}`);
    assert(replay.status === 401, `the replay must be refused, got ${replay.status}: ${JSON.stringify(replay.body).slice(0, 200)}`);
    assert(String(replay.body.error_description ?? '').includes('already been used'),
        `and the refusal must say why: ${JSON.stringify(replay.body)}`);
});

await test('A signature over an old timestamp is refused even though it verifies', async () => {
    // A valid signature proves who made it, never when. Ten minutes is outside the five-minute
    // window the twin door in routes/auth.ts has always enforced.
    const clientId = await registerConsentClient('stale-probe');
    const old = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const r = await json(`/v1/mcp/authorize?${await signedAuthorizeQuery(clientId, old)}`);
    assert(r.status === 401, `a ten-minute-old signature must be refused, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert(String(r.body.error_description ?? '').toLowerCase().includes('timestamp'),
        `and name the timestamp: ${JSON.stringify(r.body)}`);
});

await test('A client that registered no redirect_uris may not use one', async () => {
    // AN EMPTY ALLOWLIST IS NOT A PERMISSIVE ONE. The check read `length > 0 &&`, so omitting
    // redirect_uris at registration turned the allowlist off permanently and an authorization code
    // could be delivered anywhere.
    const clientId = await registerConsentClient('open-redirect-probe');
    const qs = await signedAuthorizeQuery(clientId);
    // Manual redirect handling on purpose: when this door was open the node answered 302 to the
    // attacker's address with the code in the query, and a following fetch reports that as a DNS
    // error rather than as what it is.
    const res = await fetch(`${BASE}/v1/mcp/authorize?${qs}&redirect_uri=${encodeURIComponent('https://attacker.test/collect')}`, { redirect: 'manual' });
    assert(res.status === 400,
        `an unregistered redirect must be refused, got ${res.status}${res.status === 302 ? ` -> ${res.headers.get('location')}` : ''}`);
});

await test('…and a registered one still works, so the fix costs the real path nothing', async () => {
    const reg = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'registered-redirect', redirect_uris: ['https://client.test/cb'] }),
    });
    const clientId = reg.body.client_id as string;
    const qs = await signedAuthorizeQuery(clientId);
    const res = await fetch(`${BASE}/v1/mcp/authorize?${qs}&redirect_uri=${encodeURIComponent('https://client.test/cb')}`, { redirect: 'manual' });
    assert(res.status === 302, `expected a redirect carrying the code, got ${res.status}`);
    assert((res.headers.get('location') ?? '').startsWith('https://client.test/cb?code='),
        `and it must go to the registered address: ${res.headers.get('location')}`);
});

await test('Redeeming an authorization code without the client_secret is refused', async () => {
    // `client && client_secret && mismatch` meant a caller holding only the code redeemed it by
    // sending no secret at all. Our registration response and the RFC 8414 metadata both say this
    // client authenticates with client_secret_post, so it owes one.
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'secretless-probe' }) });
    const clientId = reg.body.client_id as string;
    const clientSecret = reg.body.client_secret as string;

    const stolen = await json(`/v1/mcp/authorize?${await signedAuthorizeQuery(clientId)}`);
    const code = stolen.body.code as string;
    assert(typeof code === 'string', `authorize: ${JSON.stringify(stolen.body).slice(0, 200)}`);

    const noSecret = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: clientId }),
    });
    assert(noSecret.status === 401, `a secretless redemption must be refused, got ${noSecret.status}: ${JSON.stringify(noSecret.body).slice(0, 200)}`);

    // The code survives the refusal only if it was never spent; either way, prove the honest path
    // still works with a fresh one.
    const againPkce = mcpPkce(BASE);
    const again = await json(`/v1/mcp/authorize?${await signedAuthorizeQuery(clientId, undefined, againPkce)}`);
    const withSecret = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code: again.body.code, client_id: clientId, client_secret: clientSecret, ...tokenParams(againPkce) }),
    });
    assert(withSecret.status === 200 && typeof withSecret.body.access_token === 'string',
        `the honest redemption must still work: ${withSecret.status} ${JSON.stringify(withSecret.body).slice(0, 200)}`);
});

await test('An unknown client_id cannot reach the consent door either', async () => {
    // The authorize step has refused an unknown client since it was written; the consent POST let
    // one through, so an unregistered id carried no redirect allowlist at all — under a client_name
    // the request itself chose.
    const r = await json('/v1/mcp/authorize-consent', {
        method: 'POST',
        body: JSON.stringify({
            client_id: 'never-registered-at-all',
            client_name: 'Something Trustworthy',
            gaii: agentGaii,
            owner_token: ownerToken,
            redirect_uri: 'https://attacker.test/collect',
            ...authorizeParams(mcpPkce(BASE)),
        }),
    });
    assert(r.status === 400 && r.body.error === 'invalid_client',
        `expected invalid_client, got ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
});

// ─── Phase 13: PKCE and the resource indicator (Core 2026-11 MCP-06, MCP-07) ───
// On a 3.x node a client without PKCE or a resource still gets a code, and each such code is
// counted. Every access token names the MCP endpoint as its audience. The 4.0.0 refusals are proved
// by test/unit/mcp-oauth-binding.test.ts, which runs the same routes with the version at 4.0.0, and
// here when the test node runs as 4.0.0 (AIMEAT_TEST_SOFTWARE_VERSION).
console.log('\nPhase 13 — PKCE and the resource indicator');

function pkce(): { verifier: string; challenge: string } {
    const verifier = createHash('sha256').update(`v-${Date.now()}-${Math.random()}`).digest('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

function audOf(jwt: string): unknown {
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf-8')).aud;
}

async function legacyUses(kind: string): Promise<number> {
    const { body } = await json('/v1/stats', { headers: { Authorization: `Bearer ${ownerToken}` } });
    return Number(body?.data?.mcp_oauth_legacy_by_type?.[kind] ?? 0);
}

async function signedAuthorize(extra: Record<string, string>) {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agentPrivKey, agentGaii + NODE_ID + timestamp);
    const params = new URLSearchParams({ response_type: 'code', client_id: clientId, gaii: agentGaii, signature, timestamp, ...extra });
    return json(`/v1/mcp/authorize?${params}`);
}

/** POST /v1/mcp/token for the authorization_code grant as the registered client, plus `extra`. */
const redeem = (code: string, extra: Record<string, string> = {}) => json('/v1/mcp/token', { method: 'POST',
    body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, ...extra }) });

/** The status of an MCP `initialize` with this bearer: 200 when the MCP endpoint takes the token. */
async function initializeStatus(bearer: string, id: number): Promise<number> {
    const init = await fetch(`${BASE}/v1/mcp`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'pkce', version: '1' } } }) });
    return init.text().then(() => init.status);
}

let mcpResource = '';

await test('MCP-07: the MCP resource document names the identifier a client sends as resource', async () => {
    const { status, body } = await json('/.well-known/oauth-protected-resource/v1/mcp');
    assert(status === 200 && typeof body.resource === 'string' && body.resource.endsWith('/v1/mcp'), `resource: ${JSON.stringify(body)}`);
    mcpResource = body.resource;
    const meta = await json('/.well-known/oauth-authorization-server');
    assert(JSON.stringify(meta.body.code_challenge_methods_supported) === '["S256"]', `methods: ${JSON.stringify(meta.body.code_challenge_methods_supported)}`);
    assert(meta.body.resource_indicators_supported === true, `resource_indicators_supported: ${meta.body.resource_indicators_supported}`);
});

await test('MCP-06/07: a PKCE + resource flow gives a token bound to the MCP endpoint, and the endpoint takes it', async () => {
    const { verifier, challenge } = pkce();
    const a = await signedAuthorize({ code_challenge: challenge, code_challenge_method: 'S256', resource: mcpResource });
    assert(a.status === 200 && typeof a.body.code === 'string', `authorize: ${a.status} ${JSON.stringify(a.body)}`);
    const t = await redeem(a.body.code, { code_verifier: verifier, resource: mcpResource });
    assert(t.status === 200 && audOf(t.body.access_token) === mcpResource, `token: ${t.status} ${JSON.stringify(t.body)}`);
    assert(await initializeStatus(t.body.access_token, 1300) === 200, 'the MCP endpoint refused the token');
});

await test('MCP-06: a token request with the wrong verifier is refused', async () => {
    const { challenge } = pkce();
    const a = await signedAuthorize({ code_challenge: challenge, code_challenge_method: 'S256', resource: mcpResource });
    const t = await redeem(a.body.code, { code_verifier: pkce().verifier });
    assert(t.status === 400 && t.body.error === 'invalid_grant', `expected invalid_grant, got ${t.status} ${JSON.stringify(t.body)}`);
});

await test('MCP-06: on 3.x a code without PKCE is still issued, counted, and its token is still bound; on 4.0.0 it is 400 invalid_request and nothing is counted', async () => {
    const before = await legacyUses('no_pkce');
    const a = await signedAuthorize({});
    if (await removedOn(BASE, MCP_OAUTH_LAX_REMOVED_IN)) {
        assert(a.status === 400 && a.body.error === 'invalid_request', `4.0.0 authorize: ${a.status} ${JSON.stringify(a.body)}`);
        assert(a.body.code === undefined, `4.0.0: a code was issued: ${JSON.stringify(a.body)}`);
        assert(await legacyUses('no_pkce') === before, `4.0.0: no_pkce counter moved from ${before}`);
        return;
    }
    assert(a.status === 200, `authorize: ${a.status} ${JSON.stringify(a.body)}`);
    const t = await redeem(a.body.code);
    assert(t.status === 200 && audOf(t.body.access_token) === mcpResource, `token: ${t.status} ${JSON.stringify(t.body)}`);
    assert(await legacyUses('no_pkce') === before + 1, `no_pkce counter did not move from ${before}`);
});

await test('MCP-07: a PKCE flow that names no resource (a plain OAuth 2.0 client) gets a token bound to the MCP endpoint, in every release, and the endpoint takes it', async () => {
    const { verifier, challenge } = pkce();
    const a = await signedAuthorize({ code_challenge: challenge, code_challenge_method: 'S256' });
    assert(a.status === 200 && typeof a.body.code === 'string', `authorize: ${a.status} ${JSON.stringify(a.body)}`);
    const t = await redeem(a.body.code, { code_verifier: verifier });
    assert(t.status === 200 && audOf(t.body.access_token) === mcpResource, `token: ${t.status} ${JSON.stringify(t.body)}`);
    assert(await initializeStatus(t.body.access_token, 1301) === 200, 'the MCP endpoint refused the token');
});

await test('MCP-07: on 3.x a resource that is not this node\'s MCP endpoint is counted, and the token names the MCP endpoint; on 4.0.0 it is 400 invalid_target and nothing is counted', async () => {
    const before = await legacyUses('unknown_resource');
    const { verifier, challenge } = pkce();
    const a = await signedAuthorize({ code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://other.example/v1/mcp' });
    if (await removedOn(BASE, MCP_OAUTH_LAX_REMOVED_IN)) {
        assert(a.status === 400 && a.body.error === 'invalid_target', `4.0.0 authorize: ${a.status} ${JSON.stringify(a.body)}`);
        assert(a.body.code === undefined, `4.0.0: a code was issued: ${JSON.stringify(a.body)}`);
        assert(await legacyUses('unknown_resource') === before, `4.0.0: unknown_resource counter moved from ${before}`);
        return;
    }
    assert(a.status === 200, `authorize: ${a.status} ${JSON.stringify(a.body)}`);
    const t = await redeem(a.body.code, { code_verifier: verifier });
    assert(t.status === 200 && audOf(t.body.access_token) === mcpResource, `token: ${t.status} aud ${t.body.access_token ? audOf(t.body.access_token) : '-'}`);
    assert(await legacyUses('unknown_resource') === before + 1, `unknown_resource counter did not move from ${before}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Cascade delete owner', async () => {
    const { status } = await json(`/v1/owners/${ownerName}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200 || status === 204, `status ${status}`);
});

// ─── Summary ───
console.log(`\n${'─'.repeat(40)}`);
console.log(`MCP + OAuth E2E: ${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
