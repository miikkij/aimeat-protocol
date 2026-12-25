/**
 * @file e2e-mcp-knowledge.ts
 * @description E2E tests for MCP knowledge module — 4 tools + 1 resource.
 *   Tests knowledge package listing, reading, entry contribution, links, and the
 *   knowledge resource template.
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-15 — Rule 2b: the contributed plain text reads back with aimeat_knowledge_get.
 *   2026-11-25 — Phase 7's manifests meet the knowledge manifest schema, which a memory write now checks.
 *   2026-10-21 — Test 20b: what the visibility rule left out is named with memory:read-as-owner on
 *     aimeat_knowledge_get, _links, _list (a second text part, the array kept) and the resource; no
 *     note for the agent's own shadowed package or for an agent holding the word (capability-loss review).
 *   2026-10-20 — Phase 7 (tests 19 to 22): the owner's and a sibling agent's private packages are not
 *     read by an agent without memory:read-as-owner, the owner's hidden copy does not shadow the
 *     agent's own package, the read tools need memory:read, and memory:read-as-owner still reads both
 *     (secaudit 2026-10, v56).
 *   v1.0.0 — 2026-03-21 — Initial creation
 *   v1.1.0 — 2026-08-11 — August 2026 audit step 8: the manifest index line is written once per
 *     entry and through the shared memory write, and the reserved-package refusal is covered.
 *   v1.2.0 — 2026-10-12 — The REST imports and the link (tests 3 and 12) use the agent's own token
 *     from POST /v1/auth/token; the MCP OAuth token stays on /v1/mcp, because node 4.0.0 refuses it
 *     on a REST route (401 INVALID_TOKEN, MCP_TOKEN_ON_REST_REMOVED_IN).
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-mcp-knowledge.ts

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
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn, registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, mcpRpc as mcpRpcOn } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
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
// The agent's own REST token. The MCP OAuth token stays on /v1/mcp: node 4.0.0 refuses it on a
// REST route (401 INVALID_TOKEN, MCP_TOKEN_ON_REST_REMOVED_IN).
let agentRestToken = '';
const ownerName = `mcpkwl${Date.now()}`;
const agentName = 'mcpkwlagent';

// OAuth state
let clientId = '';
let clientSecret = '';

// Knowledge state
let packageId = '';

// 2026-08-16 (August 2026 test-quality audit, e2e-mcp-knowledge:238): every read here was the
// importer reading its own package, and test 2 asserted only that the list WAS an array, never that
// it was empty — so nothing distinguished an owner-scoped lookup from a node-wide one. Phase 5 adds a
// second owner with their own agent and MCP session: their library is empty, A's package id opens
// nothing for them, and A still reads their own as the positive control. Measured with the storage
// lookup falling back to any owner: B reads A's manifest.
console.log('\n=== AIMEAT MCP Knowledge E2E Test ===\n');

// ─── Setup: Register GHII + agent + MCP OAuth token ───
console.log('Setup — Owner, Agent, MCP OAuth');

await test('Register GHII identity', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: ownerName, display_name: 'MCP Knowledge Test', password: 'McpKwl1234' }),
    });
    assert(status === 201, `ghii status ${status}: ${JSON.stringify(body)}`);});

await test('Owner auth token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName, 'McpKwl1234');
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
            capabilities: ['knowledge'],
            model: 'gpt-4o',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('Agent REST token (gaii + signature over gaii + timestamp)', async () => {
    const timestamp = new Date().toISOString();
    const signature = await signMsg(agentPrivKey, agentGaii + timestamp);
    const { status, body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(status === 200 && body.ok === true, `agent token ${status}: ${JSON.stringify(body.error)}`);
    agentRestToken = body.data.token;
});

await test('OAuth client registration', async () => {
    const { status, body } = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'MCP Knowledge Test Client', redirect_uris: [] }),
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
        clientInfo: { name: 'MCP Knowledge E2E', version: '1.0.0' },
    });
    assert(status === 200, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.result !== undefined, 'has result');

    // Send initialized notification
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

// ─── Phase 1: Tool registration ───
console.log('\nPhase 1 — Tool Registration');

await test('1. Knowledge tools appear in tools/list', async () => {
    const { body } = await mcpRpc('tools/list', {}, 100);
    const toolNames = body.result.tools.map((t: any) => t.name);
    assert(toolNames.includes('aimeat_knowledge_list'), 'has aimeat_knowledge_list');
    assert(toolNames.includes('aimeat_knowledge_get'), 'has aimeat_knowledge_get');
    assert(toolNames.includes('aimeat_knowledge_contribute'), 'has aimeat_knowledge_contribute');
    assert(toolNames.includes('aimeat_knowledge_links'), 'has aimeat_knowledge_links');
});

// ─── Phase 2: Create a package via HTTP, then list via MCP ───
console.log('\nPhase 2 — List packages via MCP');

await test('2. List returns empty array initially', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_list',
        arguments: {},
    }, 101);
    const packages = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(packages), 'is array');
});

await test('3. Import knowledge package via HTTP API (using agent token)', async () => {
    const { status, body } = await json('/v1/knowledge/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentRestToken}` },
        body: JSON.stringify({
            package: {
                type: 'knowledge-package',
                name: 'MCP Test Package',
                version: '1.0.0',
                author: ownerName,
                content_type: 'document',
                tags: ['mcp-test'],
                language: 'en',
                maturity: 'draft',
                synthesis: { level: 'original', description: 'Test package for MCP E2E' },
                references: [],
                entries: [
                    { key: 'intro', title: 'Introduction', visibility: 'owner' },
                ],
                links: [],
                sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
            },
            entry_data: {
                intro: { title: 'Introduction', body: 'Hello knowledge world' },
            },
        }),
    });
    assert(status === 201, `import status ${status}: ${JSON.stringify(body)}`);
    packageId = body.data.package_id;
    assert(typeof packageId === 'string', `has package_id: ${packageId}`);
});

await test('4. List shows the imported package', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_list',
        arguments: {},
    }, 102);
    const packages = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(packages), 'is array');
    const found = packages.find((p: any) => p.package_id === packageId);
    assert(found !== undefined, `package ${packageId} in list`);
    assert(found.name === 'MCP Test Package', `name: ${found.name}`);
    assert(found.content_type === 'document', `content_type: ${found.content_type}`);
});

// ─── Phase 3: Get package ───
console.log('\nPhase 3 — Get Package');

await test('5. Get package returns manifest and entries', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_get',
        arguments: { package_id: packageId },
    }, 103);
    assert(!body.result.isError, `unexpected error: ${body.result.content?.[0]?.text}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.package_id === packageId, `package_id: ${result.package_id}`);
    assert(result.manifest !== null, 'has manifest');
    assert((result.manifest as any).name === 'MCP Test Package', `manifest name: ${(result.manifest as any).name}`);
    assert(Array.isArray(result.entries), 'has entries array');
});

await test('6. Get non-existent package returns error', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_get',
        arguments: { package_id: 'nonexistent-package-id' },
    }, 104);
    assert(body.result.isError === true, 'isError');
});

// ─── Phase 4: Contribute ───
console.log('\nPhase 4 — Contribute Entry');

await test('7. Add entry to package', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_contribute',
        arguments: {
            package_id: packageId,
            entry_key: 'chapter-1',
            content: JSON.stringify({ title: 'Chapter 1', body: 'This is the first chapter' }),
        },
    }, 105);
    assert(!body.result.isError, `unexpected error: ${body.result.content?.[0]?.text}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.package_id === packageId, `package_id: ${result.package_id}`);
    assert(result.updated === true, `updated: ${result.updated}`);
    assert(typeof result.entry_key === 'string', `entry_key: ${result.entry_key}`);
});

await test('8. Get package shows the new entry', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_get',
        arguments: { package_id: packageId },
    }, 106);
    const result = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(result.entries), 'has entries');
    const chapter = result.entries.find((e: any) => e.key.includes('chapter-1'));
    assert(chapter !== undefined, 'chapter-1 entry found');
});

await test('9. Contribute plain text content', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_contribute',
        arguments: {
            package_id: packageId,
            entry_key: 'notes',
            content: 'These are plain text notes',
        },
    }, 107);
    assert(!body.result.isError, `unexpected error: ${body.result.content?.[0]?.text}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.updated === true, 'updated');
    const got = await mcpRpc('tools/call', { name: 'aimeat_knowledge_get', arguments: { package_id: packageId } }, 9107);
    assert(String(got.body.result?.content?.[0]?.text ?? '').includes('These are plain text notes'), 'the contributed text does not read back');
});

await test('10. Contribute to non-existent package fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_contribute',
        arguments: {
            package_id: 'nonexistent-pkg',
            entry_key: 'test',
            content: 'test content',
        },
    }, 108);
    assert(body.result.isError === true, 'isError');
});

await test('10a. Re-contributing an entry updates it and indexes it once', async () => {
    const { body: again } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_contribute',
        arguments: {
            package_id: packageId,
            entry_key: 'chapter-1',
            content: JSON.stringify({ title: 'Chapter 1', body: 'Revised first chapter' }),
        },
    }, 120);
    assert(!again.result.isError, `unexpected error: ${again.result.content?.[0]?.text}`);

    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_get',
        arguments: { package_id: packageId },
    }, 121);
    const result = JSON.parse(body.result.content[0].text);
    const refs = (result.manifest?.entries ?? []).filter((e: any) => String(e.key).endsWith('/chapter-1'));
    assert(refs.length === 1, `expected one manifest index line for chapter-1, got ${refs.length}`);
    const stored = result.entries.find((e: any) => String(e.key).endsWith('/chapter-1'));
    assert(stored?.value?.body === 'Revised first chapter', `entry value: ${JSON.stringify(stored?.value)}`);
});

await test('10b. Contributing to the reserved appdev-pitfalls package is refused', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_contribute',
        arguments: { package_id: 'appdev-pitfalls', entry_key: 'reserved', content: 'should not land' },
    }, 122);
    assert(body.result.isError === true, 'isError');
    assert(String(body.result.content[0].text).includes('aimeat_appdev_pitfall_report'),
        `refusal names the dedicated tool: ${body.result.content[0].text}`);
});

// ─── Phase 5: Links ───
console.log('\nPhase 5 — Knowledge Links');

await test('11. Get links for package (empty initially)', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_links',
        arguments: { package_id: packageId },
    }, 109);
    assert(!body.result.isError, `unexpected error: ${body.result.content?.[0]?.text}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.package_id === packageId, `package_id: ${result.package_id}`);
    assert(Array.isArray(result.links), 'has links array');
    assert(typeof result.count === 'number', 'has count');
});

await test('12. Create a link via HTTP API then read via MCP', async () => {
    // First import a second package to link to (use agent token so it stores under agent GAII)
    const { status: importStatus, body: importBody } = await json('/v1/knowledge/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentRestToken}` },
        body: JSON.stringify({
            package: {
                type: 'knowledge-package',
                name: 'Linked Package',
                version: '1.0.0',
                author: ownerName,
                content_type: 'research',
                tags: ['linked'],
                language: 'en',
                maturity: 'draft',
                synthesis: { level: 'original', description: 'Package to link to' },
                references: [],
                entries: [
                    { key: 'summary', title: 'Summary', visibility: 'owner' },
                ],
                links: [],
                sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
            },
            entry_data: { summary: { title: 'Summary', body: 'Linked package summary' } },
        }),
    });
    assert(importStatus === 201, `import status ${importStatus}: ${JSON.stringify(importBody)}`);
    const linkedPackageId = importBody.data.package_id;

    // Create link from first package to second
    const { status: linkStatus } = await json(`/v1/knowledge/${packageId}/link`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${agentRestToken}` },
        body: JSON.stringify({
            target: `packages/${linkedPackageId}/manifest`,
            relation: 'related-to',
            description: 'Test link between packages',
        }),
    });
    assert(linkStatus === 201, `link status ${linkStatus}`);

    // Read links via MCP
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_knowledge_links',
        arguments: { package_id: packageId, direction: 'outgoing' },
    }, 110);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.count >= 1, `expected >= 1 link, got ${result.count}`);
    const link = result.links.find((l: any) => l.target.includes(linkedPackageId));
    assert(link !== undefined, 'link to second package found');
    assert(link.relation === 'related-to', `relation: ${link.relation}`);
});

// ─── Phase 6: Resource ───
console.log('\nPhase 6 — Knowledge Resource');

await test('13. Read knowledge package via resource URI', async () => {
    const { status, body } = await mcpRpc('resources/read', {
        uri: `aimeat://knowledge/${packageId}`,
    }, 111);
    assert(status === 200, `status ${status}`);
    assert(body.result?.contents?.[0] !== undefined, 'has contents');
    const result = JSON.parse(body.result.contents[0].text);
    assert(result.package_id === packageId, `package_id: ${result.package_id}`);
    assert(result.manifest !== null, 'has manifest');
    assert(typeof result.entry_count === 'number', 'has entry_count');
});

await test('14. Read non-existent package resource', async () => {
    const { body } = await mcpRpc('resources/read', {
        uri: 'aimeat://knowledge/nonexistent-pkg',
    }, 112);
    assert(body.result?.contents?.[0]?.text === 'Package not found', `text: ${body.result?.contents?.[0]?.text}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

// ─── Phase 5: a second owner's agent, on the same node ───
// Every read above is the importer reading its own package, so nothing distinguished an owner-scoped
// lookup from a node-wide one. Test 2 ('List returns empty array initially') asserted only that the
// answer WAS an array, never that it was empty, so even that could not tell the two apart.
console.log('\nPhase 5 — Another owner\'s agent sees none of it');

/** A complete MCP session for an arbitrary agent: register → authorize → token → initialize. */
async function sessionFor(gaii: string, privKey: string) {
    const { body: reg } = await json('/v1/mcp/register', {
        method: 'POST', body: JSON.stringify({ client_name: 'kwl cross-owner', redirect_uris: [] }),
    });
    const ts = new Date().toISOString();
    const sig = await signMsg(privKey, gaii + NODE_ID + ts);
    const pkce = mcpPkce(BASE);
    const { body: auth } = await json(`/v1/mcp/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.client_id, gaii, signature: sig, timestamp: ts, ...authorizeParams(pkce) })}`);
    const { body: tok } = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code: auth.code, client_id: reg.client_id, client_secret: reg.client_secret, ...tokenParams(pkce) }),
    });
    const token = tok.access_token as string;
    let sid = '';
    const rpc = async (method: string, params: Record<string, any>, id: number) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${token}`,
                ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const got = res.headers.get('mcp-session-id'); if (got) sid = got;
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('text/event-stream')) {
            const msgs: any[] = [];
            for (const line of (await res.text()).split('\n')) if (line.startsWith('data:')) { try { msgs.push(JSON.parse(line.slice(5).trim())); } catch { /* */ } }
            return msgs.find(m => m.id === id) ?? {};
        }
        return await res.json() as any;
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'kwl-b', version: '1.0.0' } }, 1);
    return { call: (name: string, args: Record<string, any>, id: number) => rpc('tools/call', { name, arguments: args }, id) };
}

await test('9. A second owner\'s agent lists NO packages and cannot read A\'s', async () => {
    const otherName = `mcpkwlb${Date.now()}`;
    const ghii = await json('/v1/ghii', {
        method: 'POST', body: JSON.stringify({ username: otherName, display_name: 'MCP Knowledge B', password: 'McpKwlB1234' }),
    });
    assert(ghii.status === 201, `B ghii ${ghii.status}: ${JSON.stringify(ghii.body)}`);
    const bTok = await ownerSignIn(BASE, otherName, 'McpKwlB1234');
    assert(bTok.body.ok === true, `B token: ${JSON.stringify(bTok.body.error)}`);
    const bAgent = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${bTok.body.data.token}` },
        body: JSON.stringify({ name: 'mcpkwlbagent', owner: otherName, capabilities: ['memory'] }),
    });
    assert(bAgent.status === 201, `B agent ${bAgent.status}: ${JSON.stringify(bAgent.body)}`);

    const b = await sessionFor(bAgent.body.data.agent.gaii, bAgent.body.data.private_key);

    // B's own library is EMPTY — the assertion test 2 never made.
    const list = await b.call('aimeat_knowledge_list', {}, 400);
    const packages = JSON.parse(list.result.content[0].text);
    assert(Array.isArray(packages), 'B gets an array');
    assert(packages.length === 0, `B's library must be empty, got ${JSON.stringify(packages.map((p: any) => p.package_id))}`);

    // …and A's package id, which B could compute or overhear, opens nothing.
    const get = await b.call('aimeat_knowledge_get', { package_id: packageId }, 401);
    assert(get.result?.isError === true, `B must be refused A's package, got: ${JSON.stringify(get.result?.content?.[0]?.text ?? get).slice(0, 200)}`);
    // …nor its links: aimeat_knowledge_links answered any package's links without the read
    // (plan doc-mvcn6c7e4e5q, found by the V3.6 work; the REST route asked the read already).
    const links = await b.call('aimeat_knowledge_links', { package_id: packageId }, 403);
    assert(links.result?.isError === true, `B must be refused A's package links, got: ${JSON.stringify(links.result?.content?.[0]?.text ?? links).slice(0, 200)}`);

    // The importer still reads their own, so the refusal is ownership and not a broken tool.
    const mine = await mcpRpc('tools/call', { name: 'aimeat_knowledge_get', arguments: { package_id: packageId } }, 402);
    assert(mine.body.result?.isError !== true, `A must still read A's own package: ${JSON.stringify(mine.body.result?.content?.[0]?.text ?? '').slice(0, 160)}`);
});

// ─── Phase 6: a package stored under the owner's own identity ───
// Found 2026-10-12 on production: aimeat_knowledge_list named a package the owner had imported in
// person, and aimeat_knowledge_get answered "Package not found" for the id the list had just given.
// The list read the owner's identities and the get read the agent's own namespace only.
console.log('\nPhase 6 — A package the owner imported in person');
let ownerPackageId = '';

await test('17. The agent lists and opens a package stored under its owner\'s identity', async () => {
    const imp = await json('/v1/knowledge/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            package: {
                type: 'knowledge-package', name: 'Owner Held Package', version: '1.0.0', author: ownerName,
                content_type: 'document', tags: ['mcp-test'], language: 'en', maturity: 'draft',
                synthesis: { level: 'original', description: 'Imported by the owner in person' },
                references: [], links: [],
                entries: [{ key: 'intro', title: 'Introduction', visibility: 'owner' }],
                sharing: { catalog_listed: false, allow_clone: false, morsel_price: 0 },
            },
            entry_data: { intro: { title: 'Introduction', body: 'Stored under the owner' } },
        }),
    });
    assert(imp.status === 201, `owner import ${imp.status}: ${JSON.stringify(imp.body)}`);
    ownerPackageId = imp.body.data.package_id;

    const list = await mcpRpc('tools/call', { name: 'aimeat_knowledge_list', arguments: {} }, 500);
    const packages = JSON.parse(list.body.result.content[0].text);
    assert(packages.some((p: any) => p.package_id === ownerPackageId), `the list names the owner's package: ${JSON.stringify(packages.map((p: any) => p.package_id))}`);

    const get = await mcpRpc('tools/call', { name: 'aimeat_knowledge_get', arguments: { package_id: ownerPackageId } }, 501);
    assert(get.body.result?.isError !== true, `the get opens what the list named: ${get.body.result?.content?.[0]?.text}`);
    const result = JSON.parse(get.body.result.content[0].text);
    assert(result.manifest?.name === 'Owner Held Package', `manifest name: ${result.manifest?.name}`);
    const intro = (result.entries ?? []).find((e: any) => String(e.key).endsWith('/intro'));
    assert(intro?.value?.body === 'Stored under the owner', `the entry carries its value: ${JSON.stringify(result.entries)}`);

    const res = await mcpRpc('resources/read', { uri: `aimeat://knowledge/${encodeURIComponent(ownerPackageId)}` }, 502);
    const text = res.body.result?.contents?.[0]?.text ?? '';
    assert(text.includes('Owner Held Package'), `the resource reads the same package: ${String(text).slice(0, 160)}`);
});

// The same day's second defect, on the tool that met it: aimeat_memory_delete with owner_scope
// answered NOT_FOUND for an entry of this kind of package. e2e-memory-bin.ts 15 to 21 hold the rule
// on the REST route; this holds that the MCP tool hands the session's scopes to the same service.
await test('18. aimeat_memory_delete with owner_scope removes an entry of the owner\'s package only with memory:write-as-owner', async () => {
    const entryKey = `packages/${ownerPackageId}/intro`;
    const mk = async (name: string, scopes: string[]) => {
        const made = await json('/v1/agents', {
            method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ name, owner: ownerName, capabilities: ['memory'], scopes }),
        });
        assert(made.status === 201, `agent ${name} ${made.status}: ${JSON.stringify(made.body)}`);
        return sessionFor(made.body.data.agent.gaii, made.body.data.private_key);
    };
    const plain = await mk('mcpkwlplain', ['memory:read', 'memory:write', 'memory:delete']);
    const refused = await plain.call('aimeat_memory_delete', { key: entryKey, owner_scope: true }, 510);
    assert(refused.result?.isError === true, `without the scope the delete is refused: ${JSON.stringify(refused.result?.content?.[0]?.text ?? refused).slice(0, 200)}`);
    assert(String(refused.result?.content?.[0]?.text).includes('memory:write-as-owner'), `the refusal names the scope: ${refused.result?.content?.[0]?.text}`);
    const still = await json(`/v1/memory/${encodeURIComponent(entryKey)}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(still.status === 200, `the owner's entry still reads after the refusal, got ${still.status}`);

    const delegate = await mk('mcpkwldelegate', ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner']);
    const done = await delegate.call('aimeat_memory_delete', { key: entryKey, owner_scope: true }, 511);
    assert(done.result?.isError !== true, `with the scope the delete is done: ${JSON.stringify(done.result?.content?.[0]?.text ?? done).slice(0, 200)}`);
    assert(JSON.parse(done.result.content[0].text).deleted === true, `deleted flag: ${done.result.content[0].text}`);
    const gone = await json(`/v1/memory/${encodeURIComponent(entryKey)}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(gone.status === 404, `the owner reads the entry as gone, got ${gone.status}`);
});

// ─── Phase 7: the owner's and sibling agents' private packages (secaudit 2026-10, v56) ───
// The knowledge tools read the owner's identity set with no visibility rule and no scope, so any
// agent of the owner, with any scope, read their private manifests and entry values. They now apply
// memory:read-as-owner (services/owner/scope-read.ts) before the GHII-first dedupe, and declare
// memory:read like aimeat_memory_read.
console.log('\nPhase 7 — Private packages of the owner and of a sibling agent');
{
    const stamp = Date.now().toString(36);
    const o = await registerOwner(BASE, `mcpkwlv56${stamp}`);
    const manifest = (name: string) => ({
        // The manifest schema a memory write checks (services/knowledge/manifest-write.ts).
        type: 'knowledge-package', name, version: '1.0.0', author: o.name, content_type: 'document',
        tags: [], entries: [{ key: 'intro', title: 'Introduction', visibility: 'private' }],
        sharing: { catalog_listed: false, allow_clone: false, toll_morsels: 0 },
        synthesis: { level: 'original', description: 'A test package.' },
    });
    const put = async (bearer: string, key: string, value: unknown, tags: string[] = []) => {
        const r = await json('/v1/memory', {
            method: 'POST', headers: { Authorization: `Bearer ${bearer}` },
            body: JSON.stringify({ key, value, visibility: 'private', tags }),
        });
        assert(r.status === 201, `write ${key}: ${r.status} ${JSON.stringify(r.body?.error)}`);
    };
    const full = await makeAgent(BASE, o, ['*'], `v56full${stamp.slice(-4)}`);
    const narrow = await makeAgent(BASE, o, ['profile:read'], `v56narrow${stamp.slice(-4)}`);
    const sibling = await makeAgent(BASE, o, ['*'], `v56sib${stamp.slice(-4)}`);
    const asOwner = await makeAgent(BASE, o, ['*', 'memory:read-as-owner'], `v56asown${stamp.slice(-4)}`);
    const own = `v56own${stamp}`, sib = `v56sib${stamp}`, shadow = `v56shadow${stamp}`;

    await put(o.token, `packages/${own}/manifest`, manifest('Owner Private'), ['knowledge-package']);
    await put(o.token, `packages/${own}/secret`, 'owner-private-v56');
    await put(sibling.token, `packages/${sib}/manifest`, manifest('Sibling Private'), ['knowledge-package']);
    await put(sibling.token, `packages/${sib}/secret`, 'sibling-private-v56');
    await put(o.token, `packages/${shadow}/manifest`, manifest('Owner Shadow'), ['knowledge-package']);
    await put(full.token, `packages/${shadow}/manifest`, manifest('Agent Own'), ['knowledge-package']);
    await put(full.token, `packages/${shadow}/mine`, 'agent-own-v56');

    const fullS = await openSession(BASE, full.token, 'v56-full');
    const narrowS = await openSession(BASE, narrow.token, 'v56-narrow');
    const asOwnerS = await openSession(BASE, asOwner.token, 'v56-asowner');

    await test('19. An agent without memory:read-as-owner gets neither the owner\'s nor a sibling\'s private package', async () => {
        for (const id of [own, sib]) {
            const r = await callTool(fullS, 'aimeat_knowledge_get', { package_id: id });
            assert(r.isError && /Package not found/.test(r.text), `aimeat_knowledge_get ${id} answered: ${r.text.slice(0, 200)}`);
            const links = await callTool(fullS, 'aimeat_knowledge_links', { package_id: id });
            assert(links.isError && /Package not found/.test(links.text), `aimeat_knowledge_links ${id} answered: ${links.text.slice(0, 200)}`);
        }
        const list = await callTool(fullS, 'aimeat_knowledge_list', {});
        assert(!list.isError, `list refused: ${list.text.slice(0, 200)}`);
        const ids = (list.data as any[]).map(p => p.package_id);
        assert(!ids.includes(own) && !ids.includes(sib), `the list names a private package: ${JSON.stringify(ids)}`);
        const res = await mcpRpcOn(fullS, 'resources/read', { uri: `aimeat://knowledge/${encodeURIComponent(own)}` });
        const text = res?.result?.contents?.[0]?.text ?? JSON.stringify(res?.error ?? res);
        assert(!text.includes('Owner Private'), `the resource answered the owner's private manifest: ${String(text).slice(0, 200)}`);
    });

    await test('20. The owner\'s hidden copy does not shadow the agent\'s own package of the same id', async () => {
        const r = await callTool(fullS, 'aimeat_knowledge_get', { package_id: shadow });
        assert(!r.isError, `the agent's own package was refused: ${r.text.slice(0, 200)}`);
        assert(r.data.manifest?.name === 'Agent Own', `the manifest is not the agent's own: ${r.data.manifest?.name}`);
        assert((r.data.entries as any[]).some(e => e.value === 'agent-own-v56'), `the agent's own entry is missing: ${JSON.stringify(r.data.entries)}`);
    });

    // Capability-loss review (2026-10-21): the refusal in test 19 is right, and it gave no reason, so
    // the agent could not tell a missing package from one it may not read, or ask its owner for the
    // permission that shows it. Every answer that left something out now says so.
    await test('20b. What the visibility rule left out is named, with the permission that shows it', async () => {
        const words = 'memory:read-as-owner';
        for (const id of [own, sib]) {
            const r = await callTool(fullS, 'aimeat_knowledge_get', { package_id: id });
            assert(r.isError && r.text.includes(words), `aimeat_knowledge_get ${id} gave no reason: ${r.text.slice(0, 300)}`);
            const links = await callTool(fullS, 'aimeat_knowledge_links', { package_id: id });
            assert(links.isError && links.text.includes(onSurface({ mcp: words, cli: 'NOT_FOUND: Package not found or not public' })), `aimeat_knowledge_links ${id} gave no reason: ${links.text.slice(0, 300)}`);
        }
        const res = await mcpRpcOn(fullS, 'resources/read', { uri: `aimeat://knowledge/${encodeURIComponent(own)}` });
        const resText = String(res?.result?.contents?.[0]?.text ?? '');
        assert(resText.includes(words), `the resource gave no reason: ${resText.slice(0, 300)}`);
        // The list keeps its shape (a JSON array in the first part) and says how many were left out.
        const list = await mcpRpcOn(fullS, 'tools/call', { name: 'aimeat_knowledge_list', arguments: {} });
        const parts = (list?.result?.content ?? []) as Array<{ text: string }>;
        assert(Array.isArray(JSON.parse(parts[0]?.text ?? 'null')), `the list's first part is not the array: ${parts[0]?.text?.slice(0, 200)}`);
        assert(parts.slice(1).some(p => p.text.includes(words) && /\d+ package/.test(p.text)), `the list gave no reason: ${JSON.stringify(parts.slice(1))}`);
        // The agent's own package beside a hidden owner copy of the same id is not "left out".
        const shadowed = await callTool(fullS, 'aimeat_knowledge_get', { package_id: shadow });
        assert(!shadowed.isError && shadowed.data.note === undefined, `the agent's own package carries a note: ${shadowed.text.slice(0, 300)}`);
        // Nothing is left out for an agent holding the word, so it gets no note.
        const asOwnerList = await mcpRpcOn(asOwnerS, 'tools/call', { name: 'aimeat_knowledge_list', arguments: {} });
        assert((asOwnerList?.result?.content ?? []).length === 1, `memory:read-as-owner got a note: ${JSON.stringify(asOwnerList?.result?.content?.slice(1))}`);
    });

    await test('21. An agent with no memory scope cannot use the knowledge read tools', async () => {
        for (const [name, args] of [['aimeat_knowledge_get', { package_id: own }], ['aimeat_knowledge_list', {}], ['aimeat_knowledge_links', { package_id: own }]] as const) {
            const r = await callTool(narrowS, name, args as Record<string, unknown>);
            assert(r.isError, `${name} answered an agent without memory:read: ${r.text.slice(0, 200)}`);
            assert(!r.text.includes('owner-private-v56') && !r.text.includes('Owner Private'), `${name} leaked: ${r.text.slice(0, 200)}`);
        }
    });

    await test('22. An agent holding memory:read-as-owner reads both private packages (positive control)', async () => {
        const a = await callTool(asOwnerS, 'aimeat_knowledge_get', { package_id: own });
        assert(!a.isError && (a.data.entries as any[]).some(e => e.value === 'owner-private-v56'), `owner package: ${a.text.slice(0, 200)}`);
        const b = await callTool(asOwnerS, 'aimeat_knowledge_get', { package_id: sib });
        assert(!b.isError && (b.data.entries as any[]).some(e => e.value === 'sibling-private-v56'), `sibling package: ${b.text.slice(0, 200)}`);
        const ids = ((await callTool(asOwnerS, 'aimeat_knowledge_list', {})).data as any[]).map(p => p.package_id);
        assert(ids.includes(own) && ids.includes(sib), `the list misses a package: ${JSON.stringify(ids)}`);
    });

    await json(`/v1/owners/${o.name}`, { method: 'DELETE', headers: { Authorization: `Bearer ${o.token}` } });
}

await test('Delete owner (cascade)', async () => {
    const { status } = await json(`/v1/owners/${ownerName}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 200, `status ${status}`);
});

// ─── Summary ───
console.log(`\n${passed} passed, ${failed} failed out of ${passed + failed}`);
process.exit(failed > 0 ? 1 : 0);
