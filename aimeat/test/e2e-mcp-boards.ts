/**
 * @file e2e-mcp-boards.ts
 * @description E2E tests for MCP boards module — 7 tools + 1 resource.
 *   Tests board creation, listing, posting, reactions, replies, subscriptions,
 *   member management, deletion, and the board posts resource.
 * @version-history
 *   2026-12-25 — Rule 2b: the deleted board is read as gone.
 *   2026-12-23 — 13 to 15b read the members back on GET /v1/boards: aimeat_board_members is catalogued as
 *     the change it is (security review portion 49).
 *   2026-12-15 — Rule 2b: the refused category post is not on the board; the cleared rules read back on
 *     GET /v1/boards; the reaction reads back on the post and the refused withdrawal leaves it; the
 *     refused repeat subscription leaves one subscription on the subscriber's list.
 *   2026-12-14 — 10: the subscription made over aimeat_board_subscribe is read back on the agent's GET /v1/boards/subscriptions.
 *   2026-12-14 — 8: the reply made over aimeat_board_reply is read back by the owner on GET
 *     /v1/boards/:b/posts/:p/replies, with its body and the agent as its author (Rule 2b, stub scan round 2 B5).
 *   v1.3.1 — 2026-11-15 — Audit M100: 4h, another owner's agent holding social:members cannot add
 *     itself to a shared board's readers, and the REST read stays refused for it.
 *   v1.3.0 — 2026-10-08 — aiprov D4: a declaration the agent may not make is refused before the
 *     public board debits its price, so the owner's balance does not move; the same post without
 *     the declaration is charged.
 *   v1.2.0 — 2026-09-13 — Phase 2b: board rules over MCP. The create answer states the seven-day
 *     default, rules given at creation are stored and give posts their lifetime, a misspelled rule
 *     is refused, the keeper replaces and clears them with aimeat_board_rules_set, an out-of-range
 *     lifetime is refused, and another owner's agent is refused by the keeper rule.
 *   v1.1.0 — 2026-08-11 — August 2026 audit step 8. Three refusals the tool surface did not have
 *     before create/react/members went through services/board-write.ts: an empty board name, a
 *     reaction past 32 characters, and a roster call asking for nothing. The HTTP door has refused
 *     all three since it was written; over MCP the first two stored and the third reported success.
 *   v1.0.0 — 2026-03-21 — Initial creation
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-mcp-boards.ts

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
import { ownerSignIn } from './helpers/owner-login.js';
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
const ownerName = `mcpbrd${Date.now()}`;
const agentName = 'mcpbrdagent';

// OAuth state
let clientId = '';
let clientSecret = '';

// Board state
let boardId = '';
let postId = '';
let publicBoardId = '';

console.log('\n=== AIMEAT MCP Boards E2E Test ===\n');

// ─── Setup: Register GHII + agent + MCP OAuth token ───
console.log('Setup — Owner, Agent, MCP OAuth');

await test('Register GHII identity', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: ownerName, display_name: 'MCP Boards Test', password: 'McpBrd1234' }),
    });
    assert(status === 201, `ghii status ${status}: ${JSON.stringify(body)}`);
});

await test('Owner auth token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName, 'McpBrd1234');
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
            capabilities: ['social'],
            model: 'gpt-4o',
            // Spelled out rather than left to the node default, because this suite covers both
            // halves of the board surface and they are separate permissions: social:write posts,
            // replies and reacts, while social:members changes who may READ a shared board — the
            // one thing the HTTP route reserves to a logged-in person.
            scopes: ['social:read', 'social:write', 'social:members', 'memory:read', 'memory:write'],
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('OAuth client registration', async () => {
    const { status, body } = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'MCP Boards Test Client', redirect_uris: [] }),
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
        clientInfo: { name: 'MCP Boards E2E', version: '1.0.0' },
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

// ─── Phase 1: Board tools are registered ───
console.log('\nPhase 1 — Tool Registration');

await test('1. Board tools appear in tools/list', async () => {
    const { body } = await mcpRpc('tools/list', {}, 100);
    const toolNames = body.result.tools.map((t: any) => t.name);
    assert(toolNames.includes('aimeat_board_list'), 'has aimeat_board_list');
    assert(toolNames.includes('aimeat_board_create'), 'has aimeat_board_create');
    assert(toolNames.includes('aimeat_board_subscribe'), 'has aimeat_board_subscribe');
    assert(toolNames.includes('aimeat_board_react'), 'has aimeat_board_react');
    assert(toolNames.includes('aimeat_board_reply'), 'has aimeat_board_reply');
    assert(toolNames.includes('aimeat_board_members'), 'has aimeat_board_members');
    assert(toolNames.includes('aimeat_board_delete'), 'has aimeat_board_delete');
    assert(toolNames.includes('aimeat_board_rules_set'), 'has aimeat_board_rules_set');
});

// ─── Phase 2: Board CRUD ───
console.log('\nPhase 2 — Board CRUD');

await test('2. Create a shared board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_create',
        arguments: { name: 'mcp-boards-test', visibility: 'shared', description: 'Test board for MCP' },
    }, 101);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const result = JSON.parse(body.result.content[0].text);
    assert(typeof result.id === 'string', `has id: ${result.id}`);
    assert(result.name === 'mcp-boards-test', `name: ${result.name}`);
    assert(result.visibility === 'shared', `visibility: ${result.visibility}`);
    boardId = result.id;
});

await test('3. List boards shows the new board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_list',
        arguments: {},
    }, 102);
    const boards = JSON.parse(body.result.content[0].text);
    assert(Array.isArray(boards), 'is array');
    const found = boards.find((b: any) => b.id === boardId);
    assert(found !== undefined, 'board appears in list');
    assert(found.name === 'mcp-boards-test', `name: ${found.name}`);
});

await test('4. Create a public board succeeds (first owner is operator)', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_create',
        arguments: { name: 'public-board', visibility: 'public' },
    }, 103);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.visibility === 'public', `visibility: ${result.visibility}`);
    assert(typeof result.id === 'string', 'has id');
    publicBoardId = result.id;
});

// ─── A refused declaration costs nothing (aiprov D4) ───
// A public board charges its author before the post is written, and provenanceForWrite refused a
// declaration the session may not make only AFTER that debit. This agent holds social:write and not
// provenance:write, so its declaration is refused; the assertion is on the owner's balance.
async function ownerBalance(): Promise<number> {
    const r = await json('/v1/wallet', { headers: { Authorization: `Bearer ${ownerToken}` } });
    return Number(r.body.data?.balance ?? r.body.data?.total ?? 0);
}

await test('4a. A declaration the session may not make is refused BEFORE the public board charges for the post', async () => {
    const before = await ownerBalance();
    assert(before >= 10, `the owner needs morsels for the positive control: ${before}`);
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_post',
        arguments: { board_id: publicBoardId, title: 'Declared', body: 'A person wrote this, says the agent.',
            ai_provenance: { level: 'original', human_involvement: 'full-human' } },
    }, 120);
    const text: string = body.result?.content?.[0]?.text ?? JSON.stringify(body.error ?? body);
    const spent = before - await ownerBalance();
    assert(spent === 0, `the author was charged ${spent} for a post that was refused (${text.slice(0, 200)})`);
    assert(body.result?.isError === true && text.includes('provenance:write'), `refused naming the scope: ${text.slice(0, 300)}`);

    // POSITIVE CONTROL: the same post without the declaration is written and charged once.
    const ok = await mcpRpc('tools/call', {
        name: 'aimeat_board_post',
        arguments: { board_id: publicBoardId, title: 'Undeclared', body: 'Posted without a declaration.' },
    }, 121);
    assert(ok.body.result?.isError !== true, `post refused: ${ok.body.result?.content?.[0]?.text}`);
    assert(await ownerBalance() < before, 'a post on a public board is charged');
});

// ─── Phase 2b: The board's own rules, over MCP ───
// Rules existed only on the HTTP door until 2026-09-13. A board an agent built over MCP ran on the
// node defaults, and the default that bit was the lifetime: every post was gone seven days after it
// was written, and nothing the agent read at creation said so.
console.log('\nPhase 2b — Board Rules over MCP');

let rulesBoardId = '';

/** Call a tool as the suite's agent and hand back what a caller reads. */
async function callBoardTool(name: string, args: Record<string, unknown>, id: number) {
    const { body } = await mcpRpc('tools/call', { name, arguments: args }, id);
    const text: string = body.result?.content?.[0]?.text ?? '';
    let data: any;
    // A refusal is prose, not JSON; `data` is null then and the caller reads `text`.
    try { data = JSON.parse(text); } catch { data = null; }
    return { isError: body.result?.isError === true, text, data };
}

await test('4c. A board created with no rules says what applies: seven days, in numbers and in words', async () => {
    const r = await callBoardTool('aimeat_board_create', { name: 'rules-default-board', visibility: 'shared' }, 130);
    assert(!r.isError, `create refused: ${r.text}`);
    assert(r.data.rules === null, `no rules were set, so rules is null: ${JSON.stringify(r.data.rules)}`);
    assert(r.data.effective_rules?.default_ttl_hours === 168,
        `the default lifetime must be stated, got ${JSON.stringify(r.data.effective_rules)}`);
    assert(r.data.effective_rules?.posting === 'members', `a shared board takes posts from members: ${r.data.effective_rules?.posting}`);
    assert(typeof r.data.note === 'string' && r.data.note.includes('7 days'), `the note names the lifetime: ${r.data.note}`);
});

await test('4d. aimeat_board_create takes rules, stores them, and the posts live that long', async () => {
    const rules = { posting: 'anyone', categories: ['song'], default_ttl_hours: 8760, post_cost: 0 };
    const r = await callBoardTool('aimeat_board_create', { name: 'rules-catalogue-board', visibility: 'public', rules }, 131);
    assert(!r.isError, `create with rules refused: ${r.text}`);
    rulesBoardId = r.data.id;
    assert(r.data.rules?.default_ttl_hours === 8760, `stored rules in the answer: ${JSON.stringify(r.data.rules)}`);
    assert(r.data.effective_rules?.post_cost === 0, `a price of 0 is free: ${JSON.stringify(r.data.effective_rules)}`);

    // The HTTP listing reads the same record, so the rules did not stay inside the tool.
    const listed = await json('/v1/boards');
    const board = (listed.body.data?.boards ?? []).find((b: any) => b.id === rulesBoardId);
    assert(board?.rules?.default_ttl_hours === 8760, `GET /v1/boards shows the rules: ${JSON.stringify(board?.rules)}`);
    assert(JSON.stringify(board?.rules?.categories) === '["song"]', `categories: ${JSON.stringify(board?.rules?.categories)}`);

    // And the lifetime is the one a post actually gets.
    const posted = await callBoardTool('aimeat_board_post', { board_id: rulesBoardId, title: 'A song', body: 'kept for a year', category: 'song' }, 132);
    assert(!posted.isError, `post refused: ${posted.text}`);
    const read = await callBoardTool('aimeat_board_read', { board_id: rulesBoardId }, 133);
    const post = (read.data ?? []).find((p: any) => p.id === posted.data.id);
    const daysLeft = (new Date(post?.ttl_expires_at).getTime() - Date.now()) / 86_400_000;
    assert(daysLeft > 360, `a post on this board lives a year, got ${daysLeft.toFixed(1)} days (${post?.ttl_expires_at})`);

    const offList = await callBoardTool('aimeat_board_post', { board_id: rulesBoardId, title: 'Wrong shelf', body: 'x', category: 'poem' }, 134);
    assert(offList.isError, 'a category the rules do not name is refused');
    assert(offList.text.includes('song'), `the refusal names the allowed categories: ${offList.text}`);
    const posts = await json(`/v1/boards/${rulesBoardId}/posts`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(posts.status === 200 && !(posts.body.data?.posts ?? []).some((p: any) => p.title === 'Wrong shelf'), `the refused post is on the board: ${posts.status}`);
});

await test('4e. A rule the node does not know is refused, not dropped', async () => {
    const r = await callBoardTool('aimeat_board_create', { name: 'rules-typo-board', visibility: 'shared', rules: { defaultTtl: 8760 } }, 135);
    assert(r.isError, `a misspelled rule must refuse the call: ${r.text}`);
    assert(r.text.includes('Input validation'), `refused at the input check: ${r.text}`);
});

await test('4f. The keeper changes the rules with aimeat_board_rules_set, and {} returns to the defaults', async () => {
    const set = await callBoardTool('aimeat_board_rules_set', { board_id: rulesBoardId, rules: { default_ttl_hours: 720, categories: ['song', 'album'] } }, 136);
    assert(!set.isError, `rules_set refused the keeper: ${set.text}`);
    assert(set.data.rules?.default_ttl_hours === 720, `new lifetime stored: ${JSON.stringify(set.data.rules)}`);
    // The whole set is replaced: post_cost was 0 and was not sent again, so the node's price is back.
    assert(set.data.rules?.post_cost === undefined, `rules replace, they do not merge: ${JSON.stringify(set.data.rules)}`);

    const listed = await json('/v1/boards');
    const board = (listed.body.data?.boards ?? []).find((b: any) => b.id === rulesBoardId);
    assert(board?.rules?.default_ttl_hours === 720, `GET /v1/boards shows the change: ${JSON.stringify(board?.rules)}`);

    const reset = await callBoardTool('aimeat_board_rules_set', { board_id: rulesBoardId, rules: {} }, 137);
    assert(!reset.isError, `reset refused: ${reset.text}`);
    assert(reset.data.rules === null, `{} clears the rules: ${JSON.stringify(reset.data.rules)}`);
    assert(reset.data.effective_rules?.default_ttl_hours === 168, `back to seven days: ${JSON.stringify(reset.data.effective_rules)}`);
    const cleared = ((await json('/v1/boards')).body.data?.boards ?? []).find((b: any) => b.id === rulesBoardId);
    assert(cleared !== undefined && cleared.rules === undefined, `GET /v1/boards shows the cleared rules: ${JSON.stringify(cleared?.rules)}`);
});

await test('4g. An out-of-range lifetime is refused with the bound', async () => {
    const r = await callBoardTool('aimeat_board_rules_set', { board_id: rulesBoardId, rules: { default_ttl_hours: 9000 } }, 138);
    assert(r.isError, 'a lifetime past 8760 hours must be refused');
    assert(r.text.includes('8760'), `the refusal names the bound: ${r.text}`);
});

await test('4h. Another owner\'s agent cannot set the rules of a board it does not keep', async () => {
    // A second person with an agent holding social:write, so the refusal is the keeper rule and not
    // a missing permission word.
    const other = `mcpbrdother${Date.now()}`;
    const reg = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: other, display_name: 'Other Keeper', password: 'McpBrdOther1234' }),
    });
    assert(reg.status === 201, `register other: ${reg.status}`);
    const tok = await ownerSignIn(BASE, other, 'McpBrdOther1234');
    assert(tok.body.ok === true, 'other owner token');
    const ag = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${tok.body.data.token}` },
        body: JSON.stringify({ name: 'otherbrdagent', owner: other, capabilities: ['social'], model: 'gpt-4o', scopes: ['social:read', 'social:write', 'social:members'] }),
    });
    assert(ag.status === 201, `other agent: ${ag.status} ${JSON.stringify(ag.body)}`);
    const otherGaii = ag.body.data.agent.gaii;

    const client = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'MCP Boards Other', redirect_uris: [] }) });
    const ts2 = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const q = new URLSearchParams({
        response_type: 'code', client_id: client.body.client_id, gaii: otherGaii,
        signature: await signMsg(ag.body.data.private_key, otherGaii + NODE_ID + ts2), timestamp: ts2,
        ...authorizeParams(pkce),
    });
    const auth = await json(`/v1/mcp/authorize?${q}`);
    const token = await json('/v1/mcp/token', {
        method: 'POST',
        body: JSON.stringify({ grant_type: 'authorization_code', code: auth.body.code, client_id: client.body.client_id, client_secret: client.body.client_secret, ...tokenParams(pkce) }),
    });
    assert(token.status === 200, `other mcp token: ${token.status}`);

    // Borrow the suite's rpc helper for the other session, and give the suite's own back after.
    const mine = { mcpToken, sessionId };
    mcpToken = token.body.access_token;
    sessionId = '';
    try {
        await mcpRpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'MCP Boards Other', version: '1.0.0' } }, 1);
        await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
                Authorization: `Bearer ${mcpToken}`, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26',
            },
            body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        });
        const r = await callBoardTool('aimeat_board_rules_set', { board_id: rulesBoardId, rules: { default_ttl_hours: 1 } }, 139);
        assert(r.isError, `another owner's agent set the rules: ${r.text}`);
        assert(r.text.includes('keeper'), `refused by the keeper rule: ${r.text}`);
        // Audit M100: holding social:members does not let a stranger's agent add itself to the reader
        // list of a shared board it does not own.
        const m = await callBoardTool('aimeat_board_members', { board_id: boardId, add: [otherGaii] }, 140);
        assert(m.isError && m.text.includes('Only the board owner'), `another owner's agent changed the readers: ${m.text}`);
    } finally {
        mcpToken = mine.mcpToken;
        sessionId = mine.sessionId;
    }

    const listed = await json('/v1/boards');
    const board = (listed.body.data?.boards ?? []).find((b: any) => b.id === rulesBoardId);
    assert(board?.rules === undefined, `the refused call changed nothing: ${JSON.stringify(board?.rules)}`);

    // And the refused members call left the shared board closed to that agent on the REST read.
    const ts3 = new Date().toISOString();
    const agTok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: otherGaii, timestamp: ts3, signature: await signMsg(ag.body.data.private_key, otherGaii + ts3) }) });
    assert(agTok.status === 200, `other agent token: ${agTok.status}`);
    const read = await json(`/v1/boards/${boardId}/posts`, { headers: { Authorization: `Bearer ${agTok.body.data.token}` } });
    assert(read.status === 403 && read.body?.error?.code === 'CONSENT_REQUIRED', `a stranger's agent reads the shared board: ${read.status} ${JSON.stringify(read.body?.error)}`);

    await json(`/v1/owners/${other}`, { method: 'DELETE', headers: { Authorization: `Bearer ${tok.body.data.token}` } });
});

await test('4b. A board with an empty name is refused', async () => {
    // The HTTP door has run BoardCreateSchema (name 1-128) since it was written. This tool declared
    // z.string(), so a nameless board stored and then showed up as a blank row in every board list.
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_create',
        arguments: { name: '', visibility: 'private' },
    }, 120);
    assert(body.result.isError === true, 'isError for an empty board name');
});

// ─── Phase 3: Post, React, Reply ───
console.log('\nPhase 3 — Post, React, Reply');

await test('5. Post to board (via core aimeat_board_post)', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_post',
        arguments: { board_id: boardId, title: 'Hello MCP', body: 'Testing board posting via MCP' },
    }, 104);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.posted === true, 'posted');
    assert(typeof result.id === 'string', `has post id: ${result.id}`);
    postId = result.id;
});

await test('6. React to post', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_react',
        arguments: { board_id: boardId, post_id: postId, emoji: '👍' },
    }, 105);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.success === true, 'success');
    const post = await json(`/v1/boards/${boardId}/posts/${postId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(post.body.data?.reactions?.['👍'] !== undefined, `the reaction reads back on the post: ${JSON.stringify(post.body.data?.reactions)}`);
});

await test('7. React to non-existent post fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_react',
        arguments: { board_id: boardId, post_id: 'nonexistent-post', emoji: '👍' },
    }, 106);
    assert(body.result.isError === true, 'isError');
});

await test('7b. A reaction longer than 32 characters is refused', async () => {
    // BoardReactionSchema bounds it at 1-32 on the HTTP door. Here `emoji` was z.string(), so the
    // reactions map on a post could take a key of any length from any agent.
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_react',
        arguments: { board_id: boardId, post_id: postId, emoji: 'x'.repeat(64) },
    }, 121);
    assert(body.result.isError === true, 'isError for an over-long reaction');
});

// A heart given by a mis-tap was permanent until 2026-09-06: add was written and remove was not,
// on any surface. These four assert the whole of taking one back — it goes, the post stops
// carrying the emoji at all when nobody is left on it, a second withdrawal is a 404 rather than a
// silent success, and the HTTP door does the same as the tool.
await test('7c. A reaction can be taken back, and the emoji goes with the last person on it', async () => {
    const give = await mcpRpc('tools/call', {
        name: 'aimeat_board_react',
        arguments: { board_id: boardId, post_id: postId, emoji: '❤️' },
    }, 122);
    assert(JSON.parse(give.body.result.content[0].text).success === true, 'the heart is given');

    const before = await json(`/v1/boards/${boardId}/posts/${postId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(Array.isArray(before.body.data.reactions?.['❤️']), 'the post carries the heart');

    const take = await mcpRpc('tools/call', {
        name: 'aimeat_board_react',
        arguments: { board_id: boardId, post_id: postId, emoji: '❤️', remove: true },
    }, 123);
    assert(JSON.parse(take.body.result.content[0].text).success === true, 'the heart is taken back');

    const after = await json(`/v1/boards/${boardId}/posts/${postId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(after.body.data.reactions?.['❤️'] === undefined,
        `nobody is left on it, so the emoji is gone: ${JSON.stringify(after.body.data.reactions)}`);
});

await test('7d. Taking back what you never gave is a 404, not a quiet success', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_react',
        arguments: { board_id: boardId, post_id: postId, emoji: '❤️', remove: true },
    }, 124);
    assert(body.result.isError === true, 'isError when there was nothing to take back');
    const post = await json(`/v1/boards/${boardId}/posts/${postId}`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(post.body.data?.reactions?.['❤️'] === undefined, `the refused withdrawal changed the reactions: ${JSON.stringify(post.body.data?.reactions)}`);
});

await test('7e. The HTTP door withdraws the same way the tool does', async () => {
    const give = await json(`/v1/boards/${boardId}/posts/${postId}/react`, {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ reaction: '🎧' }),
    });
    assert(give.status === 200, `react: ${give.status}`);
    const gone = await json(`/v1/boards/${boardId}/posts/${postId}/react?reaction=${encodeURIComponent('🎧')}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(gone.status === 200, `unreact: ${gone.status} ${JSON.stringify(gone.body.error ?? {})}`);
    const again = await json(`/v1/boards/${boardId}/posts/${postId}/react?reaction=${encodeURIComponent('🎧')}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(again.status === 404, `a second withdrawal expected 404, got ${again.status}`);
    const naked = await json(`/v1/boards/${boardId}/posts/${postId}/react`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(naked.status === 400, `no reaction named expected 400, got ${naked.status}`);
});

await test('8. Reply to post', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_reply',
        arguments: { board_id: boardId, post_id: postId, body: 'Great post!' },
    }, 107);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.reply_to === postId, `reply_to: ${result.reply_to}`);
    assert(result.title === 'Re: Hello MCP', `title: ${result.title}`);
    assert(typeof result.id === 'string', 'has reply id');
    // Read back as the owner on the route a reader uses (Rule 2b, stub scan round 2 B5).
    const read = await json(`/v1/boards/${boardId}/posts/${postId}/replies`, { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(read.status === 200, `replies ${read.status}: ${JSON.stringify(read.body.error)}`);
    const reply = (read.body.data.replies as any[]).find(r => r.id === result.id);
    assert(reply?.body === 'Great post!' && reply.author_gaii === agentGaii,
        `the owner reads the agent's reply under the post: ${JSON.stringify(read.body.data.replies)}`);
});

await test('9. Reply to non-existent post fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_reply',
        arguments: { board_id: boardId, post_id: 'nonexistent', body: 'test' },
    }, 108);
    assert(body.result.isError === true, 'isError');
});

// ─── Phase 4: Subscriptions ───
console.log('\nPhase 4 — Subscriptions');

await test('10. Subscribe to board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_subscribe',
        arguments: { board_id: boardId },
    }, 109);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.board_id === boardId, `board_id: ${result.board_id}`);
    assert(typeof result.subscription_id === 'string', `has subscription_id: ${result.subscription_id}`);
    // Read-back (Rule 2b, 2026-12-14): the subscriber's own REST list holds the subscription to this board.
    // The MCP token is not taken on REST, so the same agent signs for a REST token with its key.
    const ts = new Date().toISOString();
    const agTok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agentGaii, timestamp: ts, signature: await signMsg(agentPrivKey, agentGaii + ts) }) });
    assert(agTok.status === 200, `agent token: ${agTok.status}`);
    const subs = await json('/v1/boards/subscriptions', { headers: { Authorization: `Bearer ${agTok.body.data.token}` } });
    assert(subs.status === 200 && JSON.stringify(subs.body.data).includes(result.subscription_id) && JSON.stringify(subs.body.data).includes(boardId),
        `the subscriber's REST list: ${subs.status} ${JSON.stringify(subs.body.data ?? subs.body.error).slice(0, 300)}`);
});

await test('11. Double subscribe fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_subscribe',
        arguments: { board_id: boardId },
    }, 110);
    assert(body.result.isError === true, 'isError for duplicate subscription');
    const ts = new Date().toISOString();
    const agTok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agentGaii, timestamp: ts, signature: await signMsg(agentPrivKey, agentGaii + ts) }) });
    const subs = await json('/v1/boards/subscriptions', { headers: { Authorization: `Bearer ${agTok.body.data.token}` } });
    const mine = (subs.body.data?.subscriptions ?? []).filter((s: any) => s.board_id === boardId).length;
    assert(subs.status === 200 && mine === 1, `the refused repeat left ${mine} subscriptions to the board on the subscriber's list`);
});

await test('12. Subscribe to non-existent board fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_subscribe',
        arguments: { board_id: 'nonexistent-board-id' },
    }, 111);
    assert(body.result.isError === true, 'isError');
});

// ─── Phase 5: Member Management ───
console.log('\nPhase 5 — Member Management');

/** The board's members as the agent's owner reads them on GET /v1/boards. */
async function boardMembersOnRest(): Promise<string> {
    const r = await json('/v1/boards', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const own = r.body.data?.boards?.find((b: any) => b.id === boardId);
    assert(r.status === 200 && Array.isArray(own?.allowed_gaiis), `the board on the owner's list: ${r.status}`);
    return [...own.allowed_gaiis].sort().join(',');
}

await test('13. Add member to board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_members',
        arguments: { board_id: boardId, add: ['external-agent#someone@aimeat-fi-001-test'] },
    }, 112);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.board_id === boardId, `board_id: ${result.board_id}`);
    assert(result.allowed_gaiis.includes('external-agent#someone@aimeat-fi-001-test'), 'member added');
    assert((await boardMembersOnRest()).includes('external-agent#someone@aimeat-fi-001-test'), 'the owner reads the new member on GET /v1/boards');
});

await test('14. Remove member from board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_members',
        arguments: { board_id: boardId, remove: ['external-agent#someone@aimeat-fi-001-test'] },
    }, 113);
    const result = JSON.parse(body.result.content[0].text);
    assert(!result.allowed_gaiis.includes('external-agent#someone@aimeat-fi-001-test'), 'member removed');
    assert(!(await boardMembersOnRest()).includes('external-agent#someone@aimeat-fi-001-test'), 'the owner no longer reads the member on GET /v1/boards');
});

await test('15. Manage members of non-existent board fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_members',
        arguments: { board_id: 'nonexistent', add: ['x#y@aimeat-fi-001-test'] },
    }, 114);
    assert(body.result.isError === true, 'isError');
    const boards = await json('/v1/boards', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(boards.status === 200 && !boards.body.data.boards.some((b: any) => b.id === 'nonexistent'), 'the refused change made no board');
});

await test('15b. A member change asking for nothing is refused', async () => {
    // The HTTP door answers 400 when neither add nor remove is given. The tool wrote the unchanged
    // roster back and reported success, which reads as "the change was applied".
    const before = await boardMembersOnRest();
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_members',
        arguments: { board_id: boardId },
    }, 122);
    assert(body.result.isError === true, 'isError when neither add nor remove was given');
    assert(await boardMembersOnRest() === before, 'the refused change left the members as they were');
});

// ─── Phase 6: Board Resource ───
console.log('\nPhase 6 — Board Resource');

await test('16. Read board posts via resource', async () => {
    const { status, body } = await mcpRpc('resources/read', {
        uri: `aimeat://boards/${boardId}`,
    }, 115);
    assert(status === 200, `status ${status}`);
    assert(body.result?.contents?.[0] !== undefined, 'has contents');
    const posts = JSON.parse(body.result.contents[0].text);
    assert(Array.isArray(posts), 'is array');
    // Should have at least the original post
    assert(posts.length >= 1, `expected >= 1 posts, got ${posts.length}`);
    const original = posts.find((p: any) => p.id === postId);
    assert(original !== undefined, 'original post found');
    assert(original.title === 'Hello MCP', `title: ${original.title}`);
});

await test('17. Read non-existent board resource', async () => {
    const { body } = await mcpRpc('resources/read', {
        uri: 'aimeat://boards/nonexistent-board',
    }, 116);
    assert(body.result?.contents?.[0]?.text === 'Board not found', `text: ${body.result?.contents?.[0]?.text}`);
});

// ─── Phase 7: Board Deletion ───
console.log('\nPhase 7 — Board Deletion');

await test('18. Delete board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_delete',
        arguments: { board_id: boardId },
    }, 117);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.deleted === true, 'deleted');
    const gone = await mcpRpc('resources/read', { uri: `aimeat://boards/${boardId}` }, 119);
    assert(gone.body.result?.contents?.[0]?.text === 'Board not found', `the deleted board opens: ${gone.body.result?.contents?.[0]?.text}`);
});

await test('19. Delete non-existent board fails', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_delete',
        arguments: { board_id: boardId },
    }, 118);
    assert(body.result.isError === true, 'isError');
});

await test('20. List boards no longer shows deleted board', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_board_list',
        arguments: {},
    }, 119);
    const boards = JSON.parse(body.result.content[0].text);
    const found = boards.find((b: any) => b.id === boardId);
    assert(found === undefined, 'board not in list after deletion');
});

// ─── Cleanup ───
console.log('\nCleanup');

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
