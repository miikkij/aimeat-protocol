// v2 MCP purpose-scoped surfaces E2E. Verifies /v2/mcp/:role exposes exactly its surface allowlist
// (role filter), that scope-filtering still applies on top, and unknown roles 400.
//
// 2026-08-16 (August 2026 test-quality audit, e2e-mcp-v2:92): the header claimed the scope half was
// covered, but the only agent in the file held '*' plus every word outside the wildcard, so
// scopeAllowsTool was never allowed to remove anything on a /v2 surface. A second agent holding only
// memory:read now lists the same surface and must get a STRICT SUBSET of it — no memory_write, its
// reading tools intact, nothing off-surface — while the broad agent still has the write tools.
// Measured with the gate returning the surface membership directly instead of falling through to the
// scope check: the narrow agent is handed all 148 tools of the agent surface, and e2e-mcp-scopes
// stays green — that suite only drives /v1/mcp, where role is 'all' and there is no surface list to
// short-circuit on.
// 2026-10-02: the chat surface. It lists its small set, the finder adds tools to the session, a
// switched-off tool runs by name, aimeat_invoke runs the session's own tools (one the dispatch table
// does not carry among them), and a memory:read agent can neither find nor run memory_write.
// 2026-10-17: permission ask (mcp/permission-ask-gate.ts). A tool whose missing words are all one-press
// stays on an agent's list, so the narrow agent is listed memory_write on the agent and chat surfaces
// and a call is refused SCOPE_DENIED with the allow address; a tool missing a powerful word
// (task_create, task:write) stays absent, and the finder does not offer it.
// 2026-10-31: the chat lists its start tools in short words (mcp/chat-tool-text.ts, v31 K63):
// memory_write under 800 characters, the start set under 26 000 (45 769 before), a call without the
// required key still refused, and the full surface keeps the full text.
// 2026-11-14: the size failure names the eight largest start tools. Red in the nightly sweep at
// 28 276 because the source grew (aimeat_task_create gained five fields on 2026-11-13); green again
// once chat-tool-text.ts lists them off the chat surface.
// 2026-11-25: the chat list carries no declared answer size (mcp/declared-answer-size.ts) and the
// full surface carries it. Red at 26 997 when every surface declared it: 52 characters a tool.
// 2026-11-25: the start set is held under 26 300 (26 000 before): aimeat_home_waiting joined it as
// its 24th tool, listed in about 330 characters, when the 23 before it took 25 903.
// 2026-12-13: held under 26 400 (Jouni, 2026-12-13). Red in the nightly sweep at 26 307 when
// aimeat_memory_read's output schema gained pending_publish_request (dc0606bd1).
// 2026-12-20: held under 26 800 (Jouni, 2026-12-20). Red in the nightly sweep at 26 505, then 26 602:
// aimeat_agents_list names crew_runtime and the app tools state the display name rule.
// 2026-12-24: the limit is CHAT_LIST_MAX_CHARS (src/mcp/chat-tool-text.ts), which
// test/unit/chat-start-list-size.test.ts holds before a change reaches main. Red in the nightly sweep
// at 26 834 when aimeat_discover's text grew.
// Run: cd aimeat && pnpm exec tsx test/e2e-mcp-v2.ts

import { MCP_SURFACES } from '../src/tool-catalog/surfaces.js';
import { CHAT_LIST_MAX_CHARS } from '../src/mcp/chat-tool-text.js';
import { NOT_IN_WILDCARD } from '../public/views/profile/agents/scope-model.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers };
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function signMsg(privB64: string, message: string): Promise<string> {
    return Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'))).toString('base64');
}
function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const line of text.split('\n')) if (line.startsWith('data:')) { try { out.push(JSON.parse(line.slice(5).trim())); } catch { /* */ } }
    return out;
}

/** OAuth PATH A (shared /v1/mcp/* endpoints) + session init at /v2/mcp/:role. Returns tools/list. */
async function listToolsForRole(gaii: string, privKey: string, role: string): Promise<string[]> {
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: `v2-${role}` }) });
    const clientId = reg.body.client_id, clientSecret = reg.body.client_secret;
    const ts = new Date().toISOString();
    const signature = await signMsg(privKey, gaii + NODE_ID + ts);
    const pkce = mcpPkce(BASE);
    const auth = await json(`/v1/mcp/authorize?${new URLSearchParams({ response_type: 'code', client_id: clientId, gaii, signature, timestamp: ts, ...authorizeParams(pkce) })}`);
    const tok = await json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code: auth.body.code, client_id: clientId, client_secret: clientSecret, ...tokenParams(pkce) }) });
    const token = tok.body.access_token as string;

    let sessionId = '';
    const path = `/v2/mcp/${role}`;
    async function rpc(method: string, params: Record<string, unknown>, id: number) {
        const res = await fetch(`${BASE}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}) },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const sid = res.headers.get('mcp-session-id'); if (sid) sessionId = sid;
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('text/event-stream') ? (parseSSE(await res.text()).find(m => m.id === id) ?? {}) : await res.json();
        return { status: res.status, body };
    }
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'v2-e2e', version: '1.0.0' } }, 1);
    await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    const { body } = await rpc('tools/list', {}, 2);
    return (body.result?.tools ?? []).map((t: any) => t.name);
}

console.log('\n=== AIMEAT v2 MCP Surfaces E2E ===\n');

const ownerName = `v2owner${Date.now()}`;
let agent = { gaii: '', key: '' };

await test('Setup: owner + broad-scoped agent', async () => {
    const ghii = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: ownerName, display_name: 'V2 Test', password: 'V2Test1234' }) });
    assert(ghii.status === 201, `ghii ${ghii.status}`);
    const tk = await ownerSignIn(BASE, ownerName, 'V2Test1234');
    const ownerToken = tk.body.data.token;
    const r = await json('/v1/agents', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ name: 'v2agent', owner: ownerName, capabilities: ['memory'], model: 'gpt-4o', scopes: ['*', ...NOT_IN_WILDCARD] }) });
    assert(r.status === 201, `agent ${r.status}: ${JSON.stringify(r.body)}`);
    agent = { gaii: r.body.data.agent.gaii, key: r.body.data.private_key };
});

// Each role's tools/list must equal exactly its surface allowlist (broad scopes → no scope trimming).
// The scope list is '*' PLUS every word no wildcard carries (utils/scope-coverage.ts, mirrored in
// scope-model.js): '*' is the one-click Full access template, and these are the calls the web door
// reserves to a logged-in person — the AI budget, the payout account, the sharing groups. Without
// the explicit grants those tools are correctly absent, and this test would be measuring the
// exception rather than the surface. Read from the list rather than named, so a new word does not
// quietly shrink what this asserts.
for (const role of ['appdev', 'agent', 'service', 'admin'] as const) {
    await test(`/v2/mcp/${role} exposes exactly its surface (${MCP_SURFACES[role].length} tools)`, async () => {
        const got = new Set(await listToolsForRole(agent.gaii, agent.key, role));
        const want = new Set(MCP_SURFACES[role]);
        const missing = [...want].filter(t => !got.has(t));
        const extra = [...got].filter(t => !want.has(t));
        assert(missing.length === 0, `missing from ${role}: ${missing.join(', ')}`);
        assert(extra.length === 0, `unexpected in ${role}: ${extra.join(', ')}`);
    });
}

// The surface allowlist is one half of the gate; the agent's own scopes are the other. Every session
// above belongs to an agent holding '*' plus every word outside it, so scopeAllowsTool has never been
// allowed to remove anything on a /v2 surface. A narrow agent is the only way to see that half.
let narrow = { gaii: '', key: '' };

await test('Setup: a second agent holding only memory:read', async () => {
    const tk = await ownerSignIn(BASE, ownerName, 'V2Test1234');
    const r = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${tk.body.data.token}` },
        body: JSON.stringify({ name: 'v2narrow', owner: ownerName, capabilities: ['memory'], model: 'gpt-4o', scopes: ['memory:read'] }),
    });
    assert(r.status === 201, `narrow agent ${r.status}: ${JSON.stringify(r.body)}`);
    narrow = { gaii: r.body.data.agent.gaii, key: r.body.data.private_key };
});

await test('A memory:read agent gets a STRICT SUBSET of the agent surface — no powerful tools, the one-press ones refused', async () => {
    const got = new Set(await listToolsForRole(narrow.gaii, narrow.key, 'agent'));
    const surface = new Set(MCP_SURFACES.agent);

    // Everything it does get must still be on the surface allowlist: scopes narrow, never widen.
    const offSurface = [...got].filter(t => !surface.has(t));
    assert(offSurface.length === 0, `scopes must not add tools outside the surface: ${offSurface.join(', ')}`);
    assert(got.size < surface.size, `a memory:read agent must see fewer than the ${surface.size} tools of the full surface, saw ${got.size}`);

    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    assert(got.has('aimeat_memory_write'), 'memory_write is listed for a memory:read agent (memory:write is one-press)');
    const write = await (await openSession(narrow.gaii, narrow.key, 'agent')).call('aimeat_memory_write', { key: 'x', value: 'y' });
    const writeText = String(write.content?.[0]?.text ?? '');
    assert(write.isError === true && writeText.startsWith('SCOPE_DENIED') && writeText.includes('/v1/allow?'),
        `memory_write is refused with the allow address: ${writeText.slice(0, 200)}`);
    // A powerful word (task:write) is not one-press, so its tool stays off the surface for this agent.
    assert(!got.has('aimeat_task_create'), 'task_create must be absent for a memory:read agent (task:write is powerful)');
    assert(got.has('aimeat_memory_read') || got.has('aimeat_memory_list'),
        `…while its reading tools remain: ${[...got].slice(0, 8).join(', ')}`);

    // And the broad agent still has them, so the difference is the scope list and not the surface.
    const broad = new Set(await listToolsForRole(agent.gaii, agent.key, 'agent'));
    assert(broad.has('aimeat_memory_write'), 'the broad agent must still hold memory_write');
});

await test('cross-surface isolation: agent has no marketplace/admin; appdev no memory; instance_* nowhere', async () => {
    const agentTools = new Set(await listToolsForRole(agent.gaii, agent.key, 'agent'));
    assert(!agentTools.has('aimeat_board_post'), 'agent must not have board_post');
    assert(!agentTools.has('aimeat_wallet_balance'), 'agent must not have wallet_balance');
    assert(!agentTools.has('aimeat_admin_mint'), 'agent must not have admin_mint');
    assert(!agentTools.has('aimeat_instance_create'), 'instance_* must be absent from v2');
    const appdevTools = new Set(await listToolsForRole(agent.gaii, agent.key, 'appdev'));
    assert(appdevTools.has('aimeat_app_publish'), 'appdev must have app_publish');
    assert(!appdevTools.has('aimeat_memory_write'), 'appdev must not have memory_write');
});

await test("handbook_get surface:'agent' returns the agent surface handbook", async () => {
    // Reuse the agent surface session path: register/authorize/token then call the tool.
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'v2-hb' }) });
    const ts = new Date().toISOString();
    const sig = await signMsg(agent.key, agent.gaii + NODE_ID + ts);
    const pkce = mcpPkce(BASE);
    const auth = await json(`/v1/mcp/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, gaii: agent.gaii, signature: sig, timestamp: ts, ...authorizeParams(pkce) })}`);
    const tok = await json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code: auth.body.code, client_id: reg.body.client_id, client_secret: reg.body.client_secret, ...tokenParams(pkce) }) });
    const token = tok.body.access_token as string;
    let sid = '';
    const call = async (method: string, params: Record<string, unknown>, id: number) => {
        const res = await fetch(`${BASE}/v2/mcp/agent`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': '2025-03-26' } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
        const s = res.headers.get('mcp-session-id'); if (s) sid = s;
        const ct = res.headers.get('content-type') ?? '';
        return ct.includes('text/event-stream') ? (parseSSE(await res.text()).find(m => m.id === id) ?? {}) : await res.json();
    };
    await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'v2-hb', version: '1.0.0' } }, 1);
    const body = await call('tools/call', { name: 'aimeat_handbook_get', arguments: { surface: 'agent' } }, 2);
    const text = body.result?.content?.[0]?.text ?? '';
    assert(text.includes('Agent Surface Handbook'), `expected agent handbook, got: ${text.slice(0, 80)}`);
});

/** An open MCP session on one surface, for the tests that call tools in sequence on one session. */
async function openSession(gaii: string, privKey: string, role: string) {
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: `v2-${role}-session` }) });
    const ts = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const auth = await json(`/v1/mcp/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, gaii, signature: await signMsg(privKey, gaii + NODE_ID + ts), timestamp: ts, ...authorizeParams(pkce) })}`);
    const tok = await json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code: auth.body.code, client_id: reg.body.client_id, client_secret: reg.body.client_secret, ...tokenParams(pkce) }) });
    const token = tok.body.access_token as string;
    let sid = '';
    let id = 1;
    const rpc = async (method: string, params: Record<string, unknown>): Promise<any> => {
        const myId = id++;
        const res = await fetch(`${BASE}/v2/mcp/${role}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': '2025-03-26' } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }) });
        const s = res.headers.get('mcp-session-id'); if (s) sid = s;
        const ct = res.headers.get('content-type') ?? '';
        return ct.includes('text/event-stream') ? (parseSSE(await res.text()).find(m => m.id === myId) ?? {}) : await res.json();
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'v2-e2e', version: '1.0.0' } });
    await fetch(`${BASE}/v2/mcp/${role}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, 'mcp-session-id': sid, 'mcp-protocol-version': '2025-03-26' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    const names = async () => ((await rpc('tools/list', {})).result?.tools ?? []).map((t: any) => t.name as string);
    const call = async (name: string, args: Record<string, unknown>) => (await rpc('tools/call', { name, arguments: args })).result ?? {};
    return { names, call, rpc };
}

// ── The chat surface (2026-10-02) ──
// The node chat listed every tool on /v1/mcp: 324, about 129 000 tokens, read on every model round.
// /v2/mcp/chat lists a small core and keeps every other permitted tool registered and switched off.

await test('/v2/mcp/chat lists exactly its small starting set', async () => {
    const got = new Set(await listToolsForRole(agent.gaii, agent.key, 'chat'));
    const want = new Set(MCP_SURFACES.chat);
    const missing = [...want].filter(t => !got.has(t));
    const extra = [...got].filter(t => !want.has(t));
    assert(missing.length === 0 && extra.length === 0, `chat lists its own set: missing ${missing.join(', ')}; extra ${extra.join(', ')}`);
});

await test('chat lists its start tools in short words, and a bad call is still refused (v31 K63)', async () => {
    // The source was broken: the start tools were listed with their full text, about 46 000
    // characters on every model call. /v1/mcp keeps the full text.
    const s = await openSession(agent.gaii, agent.key, 'chat');
    const listed = (await s.rpc('tools/list', {})).result?.tools ?? [];
    const size = JSON.stringify(listed).length;
    const write = listed.find((t: any) => t.name === 'aimeat_memory_write');
    assert(write && write.description.startsWith('Save a memory entry'), `memory_write has its short text: ${String(write?.description).slice(0, 80)}`);
    // 7 141 characters before, its name, text and schema; under 800 is Jouni's figure, and the
    // listing on the wire adds the annotations.
    assert(JSON.stringify({ name: write.name, description: write.description, inputSchema: write.inputSchema }).length < 800,
        `memory_write is listed in under 800 characters: ${JSON.stringify(write).length}`);
    assert(write.inputSchema?.required?.includes('key') && write.inputSchema?.properties?.ai_provenance, 'its parameters and their types stay');
    // The failure names the largest tools, so the one that grew is in the message.
    const largest = listed.map((t: any) => `${t.name} ${JSON.stringify(t).length}`)
        .sort((a: string, b: string) => Number(b.split(' ')[1]) - Number(a.split(' ')[1])).slice(0, 8).join(', ');
    // 26 300 since 2026-11-25: the 24th start tool, aimeat_home_waiting, is listed in about 330
    // characters, and the 23 before it took 25 903 of the 26 000 (Jouni, 2026-11-25: the tool joins
    // the chat's start set). 26 400 since 2026-12-13: memory_read's output names pending_publish_request.
    // 26 800 since 2026-12-20 (Jouni, 2026-12-20): agents_list names crew_runtime, and the app tools
    // state the display name rule.
    assert(size < CHAT_LIST_MAX_CHARS, `the start set is listed in under ${CHAT_LIST_MAX_CHARS} characters (45 769 before): ${size}; largest: ${largest}`);
    // The answer size a tool declares to a client (mcp/declared-answer-size.ts) is 52 characters a
    // tool; the chat list leaves it out, and the full surface carries it (checked below).
    const declaring = listed.filter((t: any) => t._meta?.['anthropic/maxResultSizeChars'] !== undefined).map((t: any) => t.name);
    assert(declaring.length === 0, `the chat list declares no answer size: ${declaring.slice(0, 5).join(', ')}`);
    const bad = await s.call('aimeat_memory_write', { value: 'no key' });
    assert(bad.isError === true, `a call without the required key is still refused: ${JSON.stringify(bad).slice(0, 200)}`);
    const full = await openSession(agent.gaii, agent.key, 'full');
    const fullWrite = ((await full.rpc('tools/list', {})).result?.tools ?? []).find((t: any) => t.name === 'aimeat_memory_write');
    assert(fullWrite && !fullWrite.description.startsWith('Save a memory entry'), 'another surface keeps the full text');
    assert(fullWrite._meta?.['anthropic/maxResultSizeChars'] > 0, `another surface declares the answer size: ${JSON.stringify(fullWrite._meta)}`);
});

await test('on chat, aimeat_tools_find adds the tools for a purpose to this session', async () => {
    const s = await openSession(agent.gaii, agent.key, 'chat');
    assert(!(await s.names()).includes('aimeat_contact_add'), 'contact_add starts switched off');
    const found = JSON.parse((await s.call('aimeat_tools_find', { purpose: 'add a contact' })).content?.[0]?.text ?? '{}');
    assert(found.added?.includes('aimeat_contact_add'), `the finder adds contact_add, got ${JSON.stringify(found.added)}`);
    assert((await s.names()).includes('aimeat_contact_add'), 'and the session now lists it');
});

await test('on chat, a switched-off tool runs by name, and aimeat_invoke runs one the dispatch table does not carry', async () => {
    const s = await openSession(agent.gaii, agent.key, 'chat');
    const wallet = await s.call('aimeat_wallet_balance', {});
    assert(!wallet.isError, `a call by name runs, got ${JSON.stringify(wallet).slice(0, 200)}`);
    assert((await s.names()).includes('aimeat_wallet_balance'), 'and switches the tool on');
    // aimeat_contact_list is not in the shared dispatch table, so only the in-session path reaches it.
    const viaInvoke = await s.call('aimeat_invoke', { capability: 'aimeat_contact_list', input: {} });
    assert(!viaInvoke.isError, `invoke runs the session's own tool, got ${JSON.stringify(viaInvoke).slice(0, 200)}`);
    assert((viaInvoke.content?.[0]?.text ?? '').includes('contacts'), `with that tool's own answer, got ${(viaInvoke.content?.[0]?.text ?? '').slice(0, 120)}`);
});

await test('on chat, a memory:read agent is refused memory_write with the allow address, and cannot find a powerful tool', async () => {
    const s = await openSession(narrow.gaii, narrow.key, 'chat');
    const listed = await s.names();
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    assert(listed.includes('aimeat_memory_write'), 'memory_write is listed for a memory:read agent (memory:write is one-press)');
    // A powerful word (task:write) is not one-press: the finder does not offer what the scopes withhold.
    const found = JSON.parse((await s.call('aimeat_tools_find', { purpose: 'create a task for an agent' })).content?.[0]?.text ?? '{}');
    assert(!(found.added ?? []).includes('aimeat_task_create') && !(found.tools ?? []).some((t: any) => t.name === 'aimeat_task_create'),
        `the finder does not offer what the scopes withhold, got ${JSON.stringify(found.tools?.map((t: any) => t.name))}`);
    const byName = await s.call('aimeat_memory_write', { key: 'x', value: 'y' });
    const viaInvoke = await s.call('aimeat_invoke', { capability: 'aimeat_memory_write', input: { key: 'x', value: 'y' } });
    const byNameText = String(byName.content?.[0]?.text ?? '');
    assert(byName.isError === true && byNameText.startsWith('SCOPE_DENIED') && byNameText.includes('/v1/allow?'),
        `a call by name is refused with the allow address, got ${JSON.stringify(byName).slice(0, 200)}`);
    assert(viaInvoke.isError === true, `invoke is refused, got ${JSON.stringify(viaInvoke).slice(0, 200)}`);
});

await test('unknown role → 400', async () => {
    const res = await json('/v2/mcp/nonsense', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    assert(res.status === 400, `expected 400, got ${res.status}`);
});

console.log(`\n────────────────────────────────────────`);
console.log(`v2 MCP Surfaces E2E: ${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
