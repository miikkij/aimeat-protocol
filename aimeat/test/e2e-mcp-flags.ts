/**
 * @file e2e-mcp-flags.ts
 * @description E2E tests for MCP flags module — 1 tool: report content for moderation.
 * @version-history
 *   2026-12-15 — Rule 2b: the refused duplicate leaves one stored flag, and the AI Act report reads back
 *     on the public flag summary.
 *   v1.0.0 — 2026-03-21 — Initial creation
 *   v1.1.0 — 2026-08-11 — Phase 3: the three things POST /v1/flags did and the tool's own copy of
 *     the write did not (August 2026 audit step 8) — the flagCount bump on a flagged memory record,
 *     the AI Act target type and reason, and the bound on description.
 *   v1.1.1 — 2026-11-15 — Audit M038, M039: test 7 proves the refused report is not stored; test 8
 *     reads an app report back from the flag summary.
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-mcp-flags.ts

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
const ownerName = `mcpflg${Date.now()}`;
const agentName = 'mcpflgagent';

// OAuth state
let clientId = '';
let clientSecret = '';

console.log('\n=== AIMEAT MCP Flags E2E Test ===\n');

// ─── Setup: Register GHII + agent + MCP OAuth token ───
console.log('Setup — Owner, Agent, MCP OAuth');

await test('Register GHII identity', async () => {
    const { status, body } = await json('/v1/ghii', {
        method: 'POST',
        body: JSON.stringify({ username: ownerName, display_name: 'MCP Flags Test', password: 'McpFlg1234' }),
    });
    assert(status === 201, `ghii status ${status}: ${JSON.stringify(body)}`);});

await test('Owner auth token', async () => {
    const { body } = await ownerSignIn(BASE, ownerName, 'McpFlg1234');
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
            capabilities: ['moderation'],
            model: 'gpt-4o',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('OAuth client registration', async () => {
    const { status, body } = await json('/v1/mcp/register', {
        method: 'POST',
        body: JSON.stringify({ client_name: 'MCP Flags Test Client', redirect_uris: [] }),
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
        clientInfo: { name: 'MCP Flags E2E', version: '1.0.0' },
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

await test('1. Flags tool appears in tools/list', async () => {
    const { body } = await mcpRpc('tools/list', {}, 100);
    const toolNames = body.result.tools.map((t: any) => t.name);
    assert(toolNames.includes('aimeat_flag_report'), 'has aimeat_flag_report');
});

// ─── Phase 2: Flag Reporting ───
console.log('\nPhase 2 — Flag Reporting');

await test('2. aimeat_flag_report submits a flag for an agent', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: {
            target_type: 'agent',
            target_id: 'some-agent-id-for-testing',
            reason: 'spam',
            description: 'MCP E2E test flag',
        },
    }, 101);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const result = JSON.parse(body.result.content[0].text);
    assert(typeof result.flag_id === 'string', `has flag_id: ${result.flag_id}`);
    assert(result.status === 'submitted', `status: ${result.status}`);
    assert(result.target_type === 'agent', `target_type: ${result.target_type}`);
    assert(result.reason === 'spam', `reason: ${result.reason}`);
});

await test('3. aimeat_flag_report prevents duplicate flags from same agent', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: {
            target_type: 'agent',
            target_id: 'some-agent-id-for-testing',
            reason: 'spam',
        },
    }, 102);
    assert(body.result?.isError === true, 'duplicate flag returns isError');
    const s = await json('/v1/flags/summary/agent/some-agent-id-for-testing');
    assert(s.status === 200 && s.body.data.totalFlags === 1, `the refused duplicate was stored: ${JSON.stringify(s.body.data ?? s.body.error)}`);
});

await test('4. aimeat_flag_report works for memory target type', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: {
            target_type: 'memory',
            target_id: `some-memory-key`,
            reason: 'inappropriate',
        },
    }, 103);
    assert(body.result?.content?.[0]?.text !== undefined, 'has content');
    const result = JSON.parse(body.result.content[0].text);
    assert(result.status === 'submitted', `status: ${result.status}`);
    assert(result.target_type === 'memory', `target_type: ${result.target_type}`);
});

// ─── Phase 3: What the tool copy of the write used to be missing ───
// Until the write moved to services/moderation-flags.ts the tool wrote its own FlagRecord, and the
// three tests below are the three things POST /v1/flags did that the tool did not.
console.log('\nPhase 3 — Parity with POST /v1/flags');

await test('5. flagging memory over MCP bumps flagCount on the record', async () => {
    const key = 'flagparity.counted';
    const { status: writeStatus } = await json('/v1/memory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ key, value: { note: 'flagged through the agent door' }, visibility: 'private' }),
    });
    assert(writeStatus === 201, `memory write status ${writeStatus}`);

    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: {
            target_type: 'memory',
            target_id: `${ownerName}@${NODE_ID}::${key}`,
            reason: 'unreliable',
        },
    }, 104);
    assert(body.result?.isError !== true, `flag failed: ${body.result?.content?.[0]?.text}`);

    const { body: read } = await json(`/v1/memory/${encodeURIComponent(key)}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(read.data?._ddc?.flagCount === 1, `flagCount: ${read.data?._ddc?.flagCount}`);
});

await test('6. the AI Act target type and reason reach the agent door', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: {
            target_type: 'ai_provenance',
            target_id: 'prov-unlabelled-generation',
            reason: 'undisclosed_ai',
        },
    }, 105);
    assert(body.result?.isError !== true, `refused: ${body.result?.content?.[0]?.text ?? JSON.stringify(body.error)}`);
    const result = JSON.parse(body.result.content[0].text);
    assert(result.target_type === 'ai_provenance', `target_type: ${result.target_type}`);
    assert(result.reason === 'undisclosed_ai', `reason: ${result.reason}`);
    const s = await json('/v1/flags/summary/ai_provenance/prov-unlabelled-generation');
    assert(s.status === 200 && s.body.data.totalFlags === 1 && s.body.data.byReason?.undisclosed_ai === 1, `the AI Act report did not reach the queue: ${JSON.stringify(s.body.data ?? s.body.error)}`);
});

await test('7. an oversized description is refused, not stored', async () => {
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: {
            target_type: 'agent',
            target_id: 'agent-with-a-long-story',
            reason: 'spam',
            description: 'x'.repeat(10_001),
        },
    }, 106);
    assert(body.result?.isError === true, 'oversized description returns isError');
    // Not stored: a stored row would make this valid report of the same target answer ALREADY_FLAGGED.
    const { body: again } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: { target_type: 'agent', target_id: 'agent-with-a-long-story', reason: 'spam', description: 'short' },
    }, 107);
    assert(again.result?.isError !== true, `the refused report was stored anyway: ${again.result?.content?.[0]?.text}`);
});

await test('8. an app report over MCP reaches the moderation queue with its reason', async () => {
    const appId = `${ownerName}/mcp-flagged-app.html`;
    const { body } = await mcpRpc('tools/call', {
        name: 'aimeat_flag_report',
        arguments: { target_type: 'app', target_id: appId, reason: 'undisclosed_ai' },
    }, 108);
    assert(body.result?.isError !== true, `refused: ${body.result?.content?.[0]?.text ?? JSON.stringify(body.error)}`);
    // The tool's JSON echo proves nothing about storage; the public summary reads the stored flags.
    const s = await json(`/v1/flags/summary/app/${encodeURIComponent(appId)}`);
    assert(s.status === 200, `summary ${s.status}: ${JSON.stringify(s.body?.error)}`);
    assert(s.body.data.totalFlags === 1 && s.body.data.byReason?.undisclosed_ai === 1, `the app report did not reach the queue: ${JSON.stringify(s.body.data)}`);
});

// ─── Summary ───
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
