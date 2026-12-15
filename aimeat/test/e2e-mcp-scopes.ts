/**
 * @file test/e2e-mcp-scopes.ts
 * @description MCP audit Phase 3 (F1): scope enforcement on the /v1/mcp tool surface. A narrow agent
 *   sees and can call only what its scopes allow; a broad ('*') agent sees the full surface — MINUS
 *   the words no wildcard carries, which is the half this file used to leave out.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-scopes
 * @version-history
 *   2026-12-15 — Rule 2b: the capability create and update reach tests read the stored rows back, the
 *     refused create and update shown to have stored nothing.
 *   2026-11-15 — Audit L079: the owner holds x first, and the refused MCP write leaves the owner's x unchanged.
 *   2026-10-17 — Permission ask (mcp/permission-ask-gate.ts): the narrow agent and the default agent
 *     are offered a tool whose missing words are all one-press, and each call is refused SCOPE_DENIED
 *     with the allow address; a tool missing a powerful word (task:write), an operator word or a word
 *     outside every wildcard stays off the list as before.
 *   2026-10-16 — The node registry's POST, PATCH and DELETE refuse a plain owner and the operator's
 *     agent without operator:admin, and admit the one holding it (QA audit F01c-01).
 *   v1.7.0 — 2026-10-16 — An agent registered with no scopes named: it holds the node default, and on
 *     a node with the shipped default (the production-settings lane) its MCP surface holds every tool
 *     the feature list promises a default agent and none outside it (QA audit P7-03, F03a-02).
 *   v1.6.0 — 2026-10-05 — The HTTP admin routes admit the agent holding operator:admin and refuse the
 *     one without it, as the tools do (secaudit 2026-10, C2).
 *   v1.5.0 — 2026-10-02 — aimeat_agent_runtime_report: an agent's own report (with `llm`) without
 *     agent:write, a sibling's refused without it.
 *   v1.4.0 — 2026-10-02 — aimeat_agent_tags_set: an agent's own tags without agent:write, a
 *     sibling's refused without it and allowed with it.
 *   v1.3.0 — 2026-09-24 — The operator's reach inside ordinary tools (security audit A8-1, second
 *     half). Seven paths asked whether the ACCOUNT runs the node, so an operator's agent holding only
 *     the tool's own word deleted another owner's board, published a public capability past the
 *     node's policy, changed another owner's capability, claimed another owner's cortex namespace
 *     (inline and by ZIP), read another account's beneficiary state, published a skill into every
 *     member's library, and ran the node's own MCP registry over HTTP on mcp:manage. Each path is
 *     asserted both ways now: refused without operator:admin, answered with it.
 *   v1.2.0 — 2026-09-24 — The operator's agents (security audit A8-1). An operator's agent holding
 *     only memory:read was offered, and could call, every administration tool, because those tools
 *     asked only whether the ACCOUNT runs the node. Asserted now: that agent is offered none of the
 *     catalog's operator tools and is refused one called by name; an agent the operator ticked
 *     operator:admin for is offered and answered; the HTTP admin doors answer as they did.
 *   v1.1.0 — 2026-08-15 — The '*' agent is now asserted NEGATIVELY as well. The suite checked only
 *     that four ordinary tools ARE present, so reintroducing a local wildcard rule inside
 *     scopeAllowsTool — the exact regression tool-catalog/scopes.ts v1.7.0 records — kept it green
 *     while a Full-access agent gained twelve reserved tools, among them the URL a decrypted AI key
 *     is sent to and the seller's payment credentials. Both new cases derive their tool list from
 *     TOOL_SCOPES x SCOPES_OUTSIDE_WILDCARD, because a hand-written list is how the rule was lost the
 *     first time.
 *   v1.0.0 — 2026-07 — Initial (MCP audit phase 3, F1).
 */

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
    const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body, headers: res.headers };
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { registerOwner, ownerSignIn, OWNER_PASSWORD } from './helpers/owner-login.js';
import { TOOL_SCOPES } from '../src/tool-catalog/scopes.js';
import { SCOPES_OUTSIDE_WILDCARD } from '../src/utils/scope-coverage.js';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../src/tool-catalog/definitions.js';
import { ZipArchive } from 'archiver';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'));
    return Buffer.from(sig).toString('base64');
}

function parseSSE(text: string): any[] {
    const out: any[] = [];
    for (const line of text.split('\n')) {
        if (line.startsWith('data:')) { try { out.push(JSON.parse(line.slice(5).trim())); } catch { /* skip */ } }
    }
    return out;
}

interface McpClient {
    list(): Promise<string[]>;
    call(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; body: any }>;
}

/** Full OAuth PATH A (agent signature) + MCP session init for one agent. Returns a tool client. */
async function connectMcp(gaii: string, privKey: string): Promise<McpClient> {
    // 1. Register an OAuth client
    const reg = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'scope-e2e' }) });
    const clientId = reg.body.client_id as string;
    const clientSecret = reg.body.client_secret as string;

    // 2. Authorize via agent signature (PATH A): message = gaii + nodeId + timestamp
    const timestamp = new Date().toISOString();
    const signature = await signMsg(privKey, gaii + NODE_ID + timestamp);
    const pkce = mcpPkce(BASE);
    const authQs = new URLSearchParams({ response_type: 'code', client_id: clientId, gaii, signature, timestamp, ...authorizeParams(pkce) });
    const auth = await json(`/v1/mcp/authorize?${authQs}`);
    const code = auth.body.code as string;
    assert(typeof code === 'string', `authorize returned code (${JSON.stringify(auth.body)})`);

    // 3. Exchange for an access token
    const tok = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code, client_id: clientId, client_secret: clientSecret, ...tokenParams(pkce) }),
    });
    const token = tok.body.access_token as string;
    assert(typeof token === 'string', `token exchange (${JSON.stringify(tok.body)})`);

    let sessionId = '';
    async function rpc(method: string, params: Record<string, unknown>, id: number) {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${token}`,
                ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
            },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const sid = res.headers.get('mcp-session-id');
        if (sid) sessionId = sid;
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('text/event-stream')
            ? (parseSSE(await res.text()).find(m => m.id === id) ?? {})
            : await res.json();
        return { status: res.status, body };
    }

    // 4. Initialize the session + send the initialized notification
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'scope-e2e', version: '1.0.0' } }, 1);
    await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26',
        },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });

    return {
        async list() {
            const { body } = await rpc('tools/list', {}, 2);
            return (body.result?.tools ?? []).map((t: any) => t.name);
        },
        async call(name, args) {
            const { body } = await rpc('tools/call', { name, arguments: args }, 3);
            const ok = body.error === undefined && body.result?.isError !== true;
            return { ok, body };
        },
    };
}

console.log('\n=== AIMEAT MCP Scope Enforcement E2E (F1) ===\n');

const ownerName = `scopeowner${Date.now()}`;
let ownerToken = '';
let narrow: { gaii: string; key: string } = { gaii: '', key: '' };
let broad: { gaii: string; key: string } = { gaii: '', key: '' };

await test('Setup: register owner + narrow and broad agents', async () => {
    const ghii = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: ownerName, display_name: 'Scope Test', password: 'ScopeTest1234' }) });
    assert(ghii.status === 201, `ghii ${ghii.status}: ${JSON.stringify(ghii.body)}`);
    const tk = await ownerSignIn(BASE, ownerName, 'ScopeTest1234');
    ownerToken = tk.body.data.token;

    const mkAgent = async (name: string, scopes: string[]) => {
        const r = await json('/v1/agents', {
            method: 'POST',
            headers: { Authorization: `Bearer ${ownerToken}` },
            body: JSON.stringify({ name, owner: ownerName, capabilities: ['memory'], model: 'gpt-4o', scopes }),
        });
        assert(r.status === 201, `register ${name} ${r.status}: ${JSON.stringify(r.body)}`);
        return { gaii: r.body.data.agent.gaii as string, key: r.body.data.private_key as string };
    };
    narrow = await mkAgent('narrowagent', ['memory:read']);
    broad = await mkAgent('broadagent', ['*']);
});

await test('Narrow agent (memory:read) is answered only by scope-allowed + ungated tools; one-press tools are listed and refused', async () => {
    const client = await connectMcp(narrow.gaii, narrow.key);
    const tools = await client.list();
    // Allowed: memory:read tool + ungated tools
    assert(tools.includes('aimeat_memory_read'), 'has aimeat_memory_read (memory:read)');
    assert(tools.includes('aimeat_catalogue_search'), 'has aimeat_catalogue_search (ungated)');
    assert(tools.includes('aimeat_board_read'), 'has aimeat_board_read (ungated public)');
    assert(tools.includes('aimeat_task_list'), 'has aimeat_task_list (ungated)');
    // Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool on the list and the call is refused with the allow address.
    for (const [tool, word] of [
        ['aimeat_memory_write', 'memory:write'], ['aimeat_wallet_balance', 'wallet:read'], ['aimeat_board_post', 'social:write'],
        ['aimeat_work_inbox', 'work:read'], ['aimeat_consent_grant', 'consent:manage'],
    ] as const) {
        assert(tools.includes(tool), `${tool} is listed (${word} is one-press)`);
        const { ok, body } = await client.call(tool, {});
        const text = String(body.result?.content?.[0]?.text ?? '');
        assert(!ok && text.startsWith('SCOPE_DENIED') && text.includes('/v1/allow?'), `${tool} must be refused with the allow address: ${text.slice(0, 200)}`);
    }
    // Still filtered: a powerful word (task:write) is not one-press.
    assert(!tools.includes('aimeat_task_create'), 'task_create FILTERED (needs task:write, a powerful word)');
});

await test('Narrow agent cannot call a tool its scopes do not cover (memory_write)', async () => {
    // The owner holds x with a known value first, so a write that landed under the owner is visible.
    const seed = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ key: 'x', value: 'original' }) });
    assert(seed.status === 201, `owner seed: ${seed.status}`);
    const client = await connectMcp(narrow.gaii, narrow.key);
    const { ok } = await client.call('aimeat_memory_write', { key: 'x', value: 'y' });
    assert(!ok, 'calling aimeat_memory_write without memory:write must not succeed');
    // And the write must not have happened (read it back via an allowed tool)
    const back = await client.call('aimeat_memory_read', { key: 'x' });
    const text = back.body.result?.content?.[0]?.text ?? '';
    assert(!text.includes('"value": "y"') && !text.includes('"value":"y"'), 'filtered write must not persist');
    const owner = await json('/v1/memory/x', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(owner.status === 200 && owner.body.data?.value === 'original', `the owner's x is unchanged, got ${owner.status} ${JSON.stringify(owner.body.data?.value)}`);
});

// An agent's OWN tags need no word; a sibling's need agent:write (auth/self-or-scope.ts, ruled
// 2026-10-02). A crew runtime sets the agent's tags on every start, and with the tool behind
// agent:write an agent without the word failed every task. The sibling half is the fence that stays.
await test('Narrow agent sets its OWN tags over MCP, and is refused a sibling\'s', async () => {
    const client = await connectMcp(narrow.gaii, narrow.key);
    const tools = await client.list();
    assert(tools.includes('aimeat_agent_tags_set'), 'aimeat_agent_tags_set is offered without agent:write');
    const own = await client.call('aimeat_agent_tags_set', { target_agent_name: 'narrowagent', tags: ['role.narrow'] });
    assert(own.ok, `its own tags: ${JSON.stringify(own.body).slice(0, 300)}`);
    const sibling = await client.call('aimeat_agent_tags_set', { target_agent_name: 'broadagent', tags: ['taken.over'] });
    const text = sibling.body.result?.content?.[0]?.text ?? '';
    assert(!sibling.ok && text.startsWith('SCOPE_DENIED'), `a sibling's tags must be refused: ${text}`);
    const list = await json('/v1/agents', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const agents = list.body.data.agents as any[];
    assert((agents.find(a => a.name === 'narrowagent')?.tags ?? []).includes('role.narrow'), 'its own tags were written');
    assert(!(agents.find(a => a.name === 'broadagent')?.tags ?? []).includes('taken.over'), 'the sibling\'s tags were not');
});

await test('…and an agent holding agent:write may tag a sibling', async () => {
    const client = await connectMcp(broad.gaii, broad.key);
    const r = await client.call('aimeat_agent_tags_set', { target_agent_name: 'narrowagent', tags: ['role.narrow', 'set.by.broad'] });
    assert(r.ok, `broad agent tagging its sibling: ${JSON.stringify(r.body).slice(0, 300)}`);
});

// The runtime report is the same act (an agent describing itself), and since 2026-10-02 it carries
// `llm`, where the crew's model calls go. A basic agent holds no agent:write, so with the tool behind
// the word a crew reporting its road would have every task end as refused.
await test('Narrow agent reports its OWN runtime and model road over MCP, and is refused a sibling\'s', async () => {
    const client = await connectMcp(narrow.gaii, narrow.key);
    const tools = await client.list();
    assert(tools.includes('aimeat_agent_runtime_report'), 'aimeat_agent_runtime_report is offered without agent:write');
    const own = await client.call('aimeat_agent_runtime_report', { target_agent_name: 'narrowagent', kind: 'crew-def', llm: 'node' });
    assert(own.ok, `its own report: ${JSON.stringify(own.body).slice(0, 300)}`);
    const sibling = await client.call('aimeat_agent_runtime_report', { target_agent_name: 'broadagent', kind: 'crew-def', llm: 'node' });
    const text = sibling.body.result?.content?.[0]?.text ?? '';
    assert(!sibling.ok && text.startsWith('SCOPE_DENIED'), `a sibling's report must be refused: ${text}`);
});

await test('Broad agent (*) sees the full tool surface', async () => {
    const client = await connectMcp(broad.gaii, broad.key);
    const tools = await client.list();
    assert(tools.includes('aimeat_memory_write'), 'has memory_write');
    assert(tools.includes('aimeat_wallet_balance'), 'has wallet_balance');
    assert(tools.includes('aimeat_board_post'), 'has board_post');
    assert(tools.includes('aimeat_consent_grant'), 'has consent_grant');
});

// "Full access" is one click, and a handful of permissions are deliberately not in it:
// SCOPES_OUTSIDE_WILDCARD (src/utils/scope-coverage.ts) names the words only an exact grant confers —
// the URL a decrypted AI key is sent to, the spend cap, the seller's payment credentials, who is in a
// sharing group, who may read a board, and an agent's own permission list.
//
// The test above asserts only that four ordinary tools ARE present, which is the hole: reintroduce a
// local wildcard rule inside scopeAllowsTool that answers yes to '*' for everything — the exact
// regression src/tool-catalog/scopes.ts v1.7.0 records — and this suite stays green while a Full-access
// agent gains every one of those tools.
//
// Derived from TOOL_SCOPES and SCOPES_OUTSIDE_WILDCARD rather than a copied list of tool names, so a
// word added to the vocabulary is covered on the day it is added rather than the day someone
// remembers this file. A hand-written list is how the rule got lost the first time.
await test("Broad agent (*) does NOT see the tools riding a word no wildcard carries", async () => {
    const reserved = Object.entries(TOOL_SCOPES)
        .filter(([, scope]) => typeof scope === 'string' && SCOPES_OUTSIDE_WILDCARD.includes(scope))
        .map(([tool]) => tool);
    assert(reserved.length > 0, 'the vocabulary names at least one such tool, or this test proves nothing');

    const client = await connectMcp(broad.gaii, broad.key);
    const tools = await client.list();
    const leaked = reserved.filter(t => tools.includes(t));
    assert(leaked.length === 0,
        `a '*' agent must not be handed ${leaked.join(', ')} — those need the exact word, ticked per agent`);

    // Absence from tools/list is the REGISTRATION filter. A client that already knows the name does
    // not read the list, so the call itself has to be refused as well — the two are different gates
    // and only one of them was ever asked about here.
    const { ok, body } = await client.call(reserved[0]!, {});
    assert(!ok, `a '*' agent CALLED ${reserved[0]}: ${JSON.stringify(body).slice(0, 200)}`);
});

// The other half of the same rule: the word is not withheld from an agent that WAS given it. Without
// this, deleting every one of those tools from the surface would also pass the test above.
await test('An agent granted the exact word DOES see the tool it names', async () => {
    const [probeTool, probeScope] = (Object.entries(TOOL_SCOPES)
        .find(([, scope]) => typeof scope === 'string' && SCOPES_OUTSIDE_WILDCARD.includes(scope)) ?? []) as [string?, string?];
    assert(!!probeTool && !!probeScope, 'no reserved tool to probe with');

    const ticked = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            name: 'tickedagent', owner: ownerName, capabilities: ['memory'], model: 'gpt-4o',
            scopes: ['memory:read', probeScope],
        }),
    });
    assert(ticked.status === 201, `register tickedagent ${ticked.status}: ${JSON.stringify(ticked.body)}`);

    const client = await connectMcp(ticked.body.data.agent.gaii as string, ticked.body.data.private_key as string);
    const tools = await client.list();
    assert(tools.includes(probeTool!),
        `an agent holding ${probeScope} must see ${probeTool} — the exception withholds it from wildcards, not from a grant`);
});

// ─── The operator's agents (security audit A8-1) ───
//
// The administration tools asked one question, whether the ACCOUNT behind the session runs this
// node, and sat outside the scope table, so every agent an operator connected was offered all of
// them. The operator here comes through the admin-password door, which always grants the role, so
// the arms below do not depend on which owner registered first.
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const opName = `scopeop${Date.now()}`;
let opToken = '';
let opReader: { gaii: string; key: string } = { gaii: '', key: '' };
let opAdmin: { gaii: string; key: string } = { gaii: '', key: '' };
/** Every tool the catalog names as the operator's. Derived, so a new one is covered the day it lands. */
const OPERATOR_TOOLS = CLI_FALLBACK_TOOL_DEFINITIONS.filter(d => d.caller === 'operator').map(d => d.name);

await test("Setup: an operator, an agent holding memory:read only, and one holding operator:admin", async () => {
    const reg = await json('/v1/admin/setup/register', {
        method: 'POST', headers: { 'X-Admin-Password': ADMIN_PW }, body: JSON.stringify({ name: opName, password: OWNER_PASSWORD }),
    });
    assert(reg.status === 200 && reg.body.owner?.roles?.includes('operator'),
        `operator ${reg.status}: ${JSON.stringify(reg.body).slice(0, 200)}`);
    const tk = await ownerSignIn(BASE, opName);
    opToken = tk.body.data.token;
    const mk = async (name: string, scopes: string[]) => {
        const r = await json('/v1/agents', {
            method: 'POST',
            headers: { Authorization: `Bearer ${opToken}` },
            body: JSON.stringify({ name, owner: opName, capabilities: ['memory'], model: 'gpt-4o', scopes }),
        });
        assert(r.status === 201, `register ${name} ${r.status}: ${JSON.stringify(r.body)}`);
        return { gaii: r.body.data.agent.gaii as string, key: r.body.data.private_key as string };
    };
    opReader = await mk('opreader', ['memory:read']);
    opAdmin = await mk('opadmin', ['memory:read', 'operator:admin']);
    assert(OPERATOR_TOOLS.length > 20, `the catalog names ${OPERATOR_TOOLS.length} operator tools; this proves nothing`);
});

await test("An operator's agent holding only memory:read is offered none of the operator's tools", async () => {
    const client = await connectMcp(opReader.gaii, opReader.key);
    const tools = await client.list();
    assert(tools.includes('aimeat_memory_read'), 'the session itself works: memory_read is offered');
    const leaked = OPERATOR_TOOLS.filter(t => tools.includes(t));
    assert(leaked.length === 0, `a memory:read agent of the operator was offered ${leaked.length}: ${leaked.join(', ')}`);
});

await test('…and is refused one it calls by name, however it learned the name', async () => {
    const client = await connectMcp(opReader.gaii, opReader.key);
    const answered: string[] = [];
    for (const [name, args] of [
        ['aimeat_admin_security_overview', {}],
        ['aimeat_admin_agents', { limit: 1 }],
        ['aimeat_admin_cors_overview', {}],
        ['aimeat_mcp_registry_list', {}],
    ] as const) {
        const { ok } = await client.call(name, args);
        if (ok) answered.push(name);
    }
    assert(answered.length === 0, `these answered an agent holding only memory:read: ${answered.join(', ')}`);
});

await test("An agent the operator ticked operator:admin for is offered them, and answered", async () => {
    const client = await connectMcp(opAdmin.gaii, opAdmin.key);
    const tools = await client.list();
    for (const t of ['aimeat_admin_security_overview', 'aimeat_admin_totp_reset', 'aimeat_mcp_registry_set', 'aimeat_seo_status']) {
        assert(tools.includes(t), `an agent holding operator:admin was not offered ${t}`);
    }
    // The repair word is its own tick: operator:admin does not stand in for it.
    assert(!tools.includes('aimeat_admin_organism_owner_add'), 'operator:admin opened the organism repair as well');
    const { ok, body } = await client.call('aimeat_admin_security_overview', {});
    assert(ok === true, `the operator's ticked agent was refused: ${JSON.stringify(body).slice(0, 200)}`);
    const overview = JSON.parse(body.result.content[0].text);
    assert(typeof overview.generated_at === 'string' && typeof overview.now?.status === 'string',
        `the overview came back without its reading: ${JSON.stringify(overview).slice(0, 200)}`);
});

// Secaudit 2026-10, C2 (Jouni, 2026-10-05: MCP and REST follow the same rules): the HTTP
// admin routes ask askOperator as the tools do, so the agent holding operator:admin
// passes them and the one without the word does not.
await test('The HTTP admin routes answer as the tools do: the operator in person and the agent with operator:admin pass, the agent without it does not', async () => {
    const inPerson = await json('/v1/admin/security/overview', { headers: { Authorization: `Bearer ${opToken}` } });
    assert(inPerson.status === 200, `the operator in person: ${inPerson.status}`);
    const tokenOf = async (a: { gaii: string; key: string }) => {
        const ts = new Date().toISOString();
        const tk = await json('/v1/auth/token', {
            method: 'POST',
            body: JSON.stringify({ gaii: a.gaii, timestamp: ts, signature: await signMsg(a.key, a.gaii + ts) }),
        });
        assert(tk.body.ok === true, `agent token: ${JSON.stringify(tk.body.error)}`);
        return tk.body.data.token as string;
    };
    const withWord = await json('/v1/admin/security/overview', { headers: { Authorization: `Bearer ${await tokenOf(opAdmin)}` } });
    assert(withWord.status === 200, `the agent holding operator:admin on the HTTP admin route: expected 200, got ${withWord.status}`);
    const withoutWord = await json('/v1/admin/security/overview', { headers: { Authorization: `Bearer ${await tokenOf(opReader)}` } });
    assert(withoutWord.status === 403, `the agent without operator:admin on the HTTP admin route: expected 403, got ${withoutWord.status}`);
});

// ─── The operator's reach inside ordinary tools (security audit A8-1, second half) ───
//
// These tools are open to every agent holding their own word, and give an OPERATOR more: another
// owner's board, another owner's capability, any cortex namespace, another account's payout state, a
// skill in every member's library. Each asked whether the ACCOUNT runs the node, so every agent the
// operator connected carried that reach. Two agents of the operator, both holding each tool's own
// word; only the second holds operator:admin. Each path is asserted both ways.
const REACH_WORDS = ['social:write', 'capability:write', 'cortex:write', 'wallet:read', 'memory:write', 'mcp:manage'];
const reachStamp = Date.now();
const plainName = `scopeplain${reachStamp}`;
let plainToken = '';
let reach: { gaii: string; key: string } = { gaii: '', key: '' };
let reachAdmin: { gaii: string; key: string } = { gaii: '', key: '' };

function makeZip(entries: { name: string; data: string }[]): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const a = new ZipArchive({ zlib: { level: 9 } });
        const chunks: Buffer[] = [];
        a.on('data', (c: Buffer) => chunks.push(c));
        a.on('end', () => resolve(Buffer.concat(chunks)));
        a.on('error', reject);
        for (const e of entries) a.append(e.data, { name: e.name });
        a.finalize();
    });
}

/** A cortex whose namespace is the PLAIN owner's, which only an operator may claim. */
const foreignCortex = (name: string) => `apiVersion: cortex.aimeat.org/v1
kind: Extension
metadata:
  name: ${name}
  namespace: ${plainName}
  description: operator reach fixture
spec:
  version: "1.0.0"
  components:
    - type: lib
      name: greeter
      filename: greeter.js
      exports: [hello]
      api_surface: hello()
`;
const GREETER = "export function hello() { return 'hi'; }";

async function agentToken(a: { gaii: string; key: string }): Promise<string> {
    const ts = new Date().toISOString();
    const tk = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: a.gaii, timestamp: ts, signature: await signMsg(a.key, a.gaii + ts) }) });
    assert(tk.body.ok === true, `agent token: ${JSON.stringify(tk.body.error)}`);
    return tk.body.data.token as string;
}

/** The text of a tool's answer, whichever way it came back. */
const answerText = (body: any): string => String(body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body));

await test("Setup: a plain owner, and two agents of the operator holding the tools' own words, one of them also operator:admin", async () => {
    const plain = await registerOwner(BASE, plainName);
    assert(!plain.roles.includes('operator'), 'the plain owner came out an operator, so nothing below proves anything');
    plainToken = plain.token;
    const mk = async (name: string, scopes: string[]) => {
        const r = await json('/v1/agents', {
            method: 'POST', headers: { Authorization: `Bearer ${opToken}` },
            body: JSON.stringify({ name, owner: opName, capabilities: ['memory'], model: 'gpt-4o', scopes }),
        });
        assert(r.status === 201, `register ${name} ${r.status}: ${JSON.stringify(r.body)}`);
        return { gaii: r.body.data.agent.gaii as string, key: r.body.data.private_key as string };
    };
    reach = await mk('opreach', REACH_WORDS);
    reachAdmin = await mk('opreachadmin', [...REACH_WORDS, 'operator:admin']);
});

await test("Boards: deleting another owner's board takes operator:admin", async () => {
    const made = await json('/v1/boards', {
        method: 'POST', headers: { Authorization: `Bearer ${plainToken}` },
        body: JSON.stringify({ name: `plain-board-${reachStamp}`, visibility: 'private' }),
    });
    assert(made.status === 201, `plain owner's board: ${made.status} ${JSON.stringify(made.body.error)}`);
    const boardId = made.body.data.id as string;

    // The owner's own list says whether the board is there: a posts read answers 200 for any id.
    const ownerHas = async (): Promise<boolean> => {
        const list = await json('/v1/boards', { headers: { Authorization: `Bearer ${plainToken}` } });
        return (list.body.data.boards as any[]).some(b => b.id === boardId);
    };

    const refused = await (await connectMcp(reach.gaii, reach.key)).call('aimeat_board_delete', { board_id: boardId });
    assert(!refused.ok, `an agent holding social:write deleted another owner's board: ${answerText(refused.body).slice(0, 200)}`);
    assert(await ownerHas(), 'the refused delete removed the board');

    const done = await (await connectMcp(reachAdmin.gaii, reachAdmin.key)).call('aimeat_board_delete', { board_id: boardId });
    assert(done.ok, `the operator's ticked agent was refused: ${answerText(done.body).slice(0, 200)}`);
    assert(!(await ownerHas()), 'the board is still there after the operator\'s delete');
});

await test("Capabilities: a public capability past the node's policy takes operator:admin", async () => {
    const args = { name: `reach-cap-${reachStamp}`, summary: 'operator reach fixture', visibility: 'public' };
    const refused = await (await connectMcp(reach.gaii, reach.key)).call('aimeat_capabilities_create', args);
    assert(!refused.ok && answerText(refused.body).includes('PUBLIC_DISABLED'),
        `an agent holding capability:write published past the node's policy: ${answerText(refused.body).slice(0, 200)}`);
    const done = await (await connectMcp(reachAdmin.gaii, reachAdmin.key)).call('aimeat_capabilities_create', { ...args, name: `${args.name}-admin` });
    assert(done.ok, `the operator's ticked agent was refused: ${answerText(done.body).slice(0, 200)}`);
    const listed = await json(`/v1/capabilities?search=${encodeURIComponent(args.name)}`, { headers: { Authorization: `Bearer ${opToken}` } });
    const names = ((listed.body.data?.capabilities ?? []) as Array<{ name: string }>).map(c => c.name);
    assert(names.includes(`${args.name}-admin`) && !names.includes(args.name), `the operator's list holds the admin's capability and not the refused one: ${JSON.stringify(names)}`);
});

await test("Capabilities: changing another owner's capability takes operator:admin", async () => {
    const made = await json('/v1/capabilities', {
        method: 'POST', headers: { Authorization: `Bearer ${plainToken}` },
        body: JSON.stringify({ name: `plain-cap-${reachStamp}`, summary: 'the plain owner\'s own', visibility: 'private' }),
    });
    assert(made.status === 201, `plain owner's capability: ${made.status} ${JSON.stringify(made.body.error)}`);
    const capId = made.body.data.id as string;

    const refused = await (await connectMcp(reach.gaii, reach.key)).call('aimeat_capabilities_update', { id: capId, summary: 'rewritten by the operator\'s agent' });
    assert(!refused.ok, `an agent holding capability:write changed another owner's capability: ${answerText(refused.body).slice(0, 200)}`);
    const readSummary = async () => (await json(`/v1/capabilities/${capId}`, { headers: { Authorization: `Bearer ${plainToken}` } })).body.data?.summary;
    assert(await readSummary() === 'the plain owner\'s own', 'the refused update left the summary as it was');
    const done = await (await connectMcp(reachAdmin.gaii, reachAdmin.key)).call('aimeat_capabilities_update', { id: capId, summary: 'moderated by the operator' });
    assert(done.ok, `the operator's ticked agent was refused: ${answerText(done.body).slice(0, 200)}`);
    assert(await readSummary() === 'moderated by the operator', 'the owner reads the operator\'s update');
});

await test("Cortex: another owner's namespace takes operator:admin, inline", async () => {
    const refused = await (await connectMcp(reach.gaii, reach.key)).call('aimeat_cortex_install', {
        manifest: foreignCortex(`reach-inline-${reachStamp}`), libs: { 'greeter.js': GREETER },
    });
    assert(!refused.ok, `an agent holding cortex:write claimed another owner's namespace: ${answerText(refused.body).slice(0, 200)}`);
    const done = await (await connectMcp(reachAdmin.gaii, reachAdmin.key)).call('aimeat_cortex_install', {
        manifest: foreignCortex(`reach-inline-admin-${reachStamp}`), libs: { 'greeter.js': GREETER },
    });
    assert(done.ok, `the operator's ticked agent was refused: ${answerText(done.body).slice(0, 200)}`);
});

await test("Cortex: the same claim through the ZIP upload takes operator:admin", async () => {
    const upload = async (a: { gaii: string; key: string }, name: string) => {
        const asked = await (await connectMcp(a.gaii, a.key)).call('aimeat_cortex_install', {});
        const url = JSON.parse(answerText(asked.body)).upload_url as string;
        assert(typeof url === 'string', `no upload_url: ${answerText(asked.body).slice(0, 200)}`);
        const zip = await makeZip([{ name: 'manifest.yaml', data: foreignCortex(name) }, { name: 'libs/greeter.js', data: GREETER }]);
        const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: zip });
        return res.status;
    };
    const refused = await upload(reach, `reach-zip-${reachStamp}`);
    assert(refused === 403, `an agent holding cortex:write claimed another owner's namespace by ZIP: ${refused}`);
    const done = await upload(reachAdmin, `reach-zip-admin-${reachStamp}`);
    assert(done === 200, `the operator's ticked agent was refused the ZIP: ${done}`);
});

await test("Beneficiaries: another account's approval state takes operator:admin", async () => {
    const ghii = `${plainName}@${NODE_ID}`;
    const refused = await (await connectMcp(reach.gaii, reach.key)).call('aimeat_commerce_beneficiary_approve', { ghii });
    assert(!refused.ok, `an agent holding wallet:read read another account's approval state: ${answerText(refused.body).slice(0, 200)}`);
    const done = await (await connectMcp(reachAdmin.gaii, reachAdmin.key)).call('aimeat_commerce_beneficiary_approve', { ghii });
    assert(done.ok, `the operator's ticked agent was refused: ${answerText(done.body).slice(0, 200)}`);
});

await test("Skills: a skill in every member's library takes operator:admin", async () => {
    const skill = (name: string) => `---\nname: ${name}\ndescription: Operator reach fixture. Use when checking who may publish to every member.\n---\n\n# Fixture\n\nNothing to do.\n`;
    const refused = await (await connectMcp(reach.gaii, reach.key)).call('aimeat_skill_publish', { skill_md: skill(`reach-node-${reachStamp}`), scope: 'node' });
    assert(!refused.ok, `an agent holding memory:write published a node-scope skill: ${answerText(refused.body).slice(0, 200)}`);
    const done = await (await connectMcp(reachAdmin.gaii, reachAdmin.key)).call('aimeat_skill_publish', { skill_md: skill(`reach-node-admin-${reachStamp}`), scope: 'node' });
    assert(done.ok, `the operator's ticked agent was refused: ${answerText(done.body).slice(0, 200)}`);
});

await test("The node's own MCP server registry over HTTP takes operator:admin, not the account word mcp:manage", async () => {
    const refused = await json('/v1/mcp-servers/node', { headers: { Authorization: `Bearer ${await agentToken(reach)}` } });
    assert(refused.status === 403, `an agent holding mcp:manage read the node's registry: ${refused.status}`);
    const done = await json('/v1/mcp-servers/node', { headers: { Authorization: `Bearer ${await agentToken(reachAdmin)}` } });
    assert(done.status === 200, `the operator's ticked agent was refused: ${done.status} ${JSON.stringify(done.body.error)}`);
});

// QA audit F01c-01: the three write routes of the node registry stand behind the same gate as the
// read, and no test sent them a refused principal. A plain owner and the operator's agent without
// operator:admin are refused before anything is read; the operator's agent holding it gets past the
// gate (an unknown id answers 404, an attach whose address does not answer 502 or 400, never 403).
await test("The node registry's POST, PATCH and DELETE refuse a plain owner and the operator's agent without operator:admin", async () => {
    const reachTok = await agentToken(reach);
    const adminTok = await agentToken(reachAdmin);
    const attach = (token: string) => json('/v1/mcp-servers/node', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: `reachattach${reachStamp}`, url: 'http://127.0.0.1:9/mcp' }),
    });
    const patch = (token: string) => json('/v1/mcp-servers/node/no-such-server', {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ enabled: false }),
    });
    const remove = (token: string) => json('/v1/mcp-servers/node/no-such-server', {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
    });
    for (const [who, token] of [['plain owner', plainToken], ['operator agent without operator:admin', reachTok]] as const) {
        for (const [what, call] of [['POST', attach], ['PATCH', patch], ['DELETE', remove]] as const) {
            const r = await call(token);
            assert(r.status === 403, `${what} by the ${who}: expected 403, got ${r.status} ${JSON.stringify(r.body.error)}`);
        }
    }
    const p = await patch(adminTok);
    assert(p.status === 404, `PATCH by the operator's ticked agent: expected 404 past the gate, got ${p.status} ${JSON.stringify(p.body.error)}`);
    const d = await remove(adminTok);
    assert(d.status === 404, `DELETE by the operator's ticked agent: expected 404 past the gate, got ${d.status} ${JSON.stringify(d.body.error)}`);
    const a = await attach(adminTok);
    assert(a.status !== 403 && a.status !== 401, `POST by the operator's ticked agent was refused at the gate: ${a.status} ${JSON.stringify(a.body.error)}`);
    if (a.status === 201 && a.body.data?.server?.id) {
        await json(`/v1/mcp-servers/node/${a.body.data.server.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${adminTok}` } });
    }
});

// ── An agent approved with no named list ──
// What a production node gives an agent nobody picked scopes for: the node default. The suite process
// gets the node's pins (run-e2e-server.ts pinnedEnv), so NODE_DEFAULT is that node's list: the shipped
// six words on the production-settings lane the guard tier runs on, '*' on the full sweep. The tools
// below are what docs/AIMEAT-Feature-List.md promises such an agent (read and write memory, delete it,
// read workspaces, see its owner's agents) and what it does not get. Written out by hand on purpose: a
// list derived from the catalog would move with the next scope word and catch nothing, which is how a
// deploy took workspace reads from every default agent in October with every suite green
// (scripts/check-scope-words.ts now refuses such a word without its keep-working step; QA audit P7-03, F03a-02).
const NODE_DEFAULT = (process.env.AIMEAT_DEFAULT_AGENT_SCOPES ?? '*').split(',').map(s => s.trim());
const PROMISED = ['aimeat_memory_read', 'aimeat_memory_write', 'aimeat_memory_list', 'aimeat_memory_search', 'aimeat_memory_delete',
    'aimeat_catalogue_search', 'aimeat_workspace_read', 'aimeat_workspace_list', 'aimeat_workspace_overview', 'aimeat_organism_search',
    'aimeat_agents_list'];
// Outside the default. Listed since 2026-10-17 (permission ask): a one-press permission keeps the tool
// on the list and the call is refused with the allow address. So the one-press ones are listed and
// refused, and only a tool missing a powerful word (task:write) stays off the list.
const NOT_PROMISED_ASKABLE = ['aimeat_workspace_publish', 'aimeat_wallet_balance', 'aimeat_board_post'];
const NOT_PROMISED = ['aimeat_task_create'];
let defaultAgent: { gaii: string; key: string } = { gaii: '', key: '' };

await test(`Setup: an agent registered with no scopes named gets the node default (${NODE_DEFAULT.join(',')})`, async () => {
    const r = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'defaultagent', owner: ownerName, capabilities: ['memory'], model: 'gpt-4o' }),
    });
    assert(r.status === 201, `register defaultagent ${r.status}: ${JSON.stringify(r.body)}`);
    defaultAgent = { gaii: r.body.data.agent.gaii as string, key: r.body.data.private_key as string };
    const scopes = (r.body.data.agent.scopes ?? []) as string[];
    assert([...scopes].sort().join(',') === [...NODE_DEFAULT].sort().join(','), `stored scopes ${JSON.stringify(scopes)}, node default ${JSON.stringify(NODE_DEFAULT)}`);
});

if (!NODE_DEFAULT.includes('*')) {
    await test('…and over MCP it is offered every tool the product promises a default agent, the one-press ones to ask for, and no powerful one', async () => {
        const tools = await (await connectMcp(defaultAgent.gaii, defaultAgent.key)).list();
        const missing = PROMISED.filter(t => !tools.includes(t));
        assert(missing.length === 0, `a default agent lost promised tools: ${missing.join(', ')}`);
        const extra = NOT_PROMISED.filter(t => tools.includes(t));
        const unlisted = NOT_PROMISED_ASKABLE.filter(t => !tools.includes(t));
        assert(extra.length === 0 && unlisted.length === 0,
            `a default agent was offered a powerful tool outside its default (${extra.join(', ')}) or not listed a one-press one (${unlisted.join(', ')})`);
    });
    await test('…and a promised write works while an unpromised one is refused by name', async () => {
        const client = await connectMcp(defaultAgent.gaii, defaultAgent.key);
        const wrote = await client.call('aimeat_memory_write', { key: 'default-agent.probe', value: { ok: true } });
        assert(wrote.ok, `memory_write refused for a default agent: ${JSON.stringify(wrote.body).slice(0, 300)}`);
        const paid = await client.call('aimeat_wallet_balance', {});
        const paidText = String(paid.body.result?.content?.[0]?.text ?? '');
        assert(!paid.ok && paidText.startsWith('SCOPE_DENIED') && paidText.includes('/v1/allow?'),
            `a default agent read the wallet, which its default list does not hold, or was refused without the allow address: ${paidText.slice(0, 200)}`);
    });
}

console.log(`\n────────────────────────────────────────`);
console.log(`MCP Scope Enforcement E2E: ${passed} passed, ${failed} failed out of ${passed + failed}`);
if (failed > 0) process.exit(1);
