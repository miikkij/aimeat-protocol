/**
 * @file test/e2e-mcp-elicitation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP URL-mode elicitation of the allow address (mcp/scope-denied-answer.ts,
 *   services/permission-ask.ts allowElicitation): a call refused for a permission the person can add
 *   is answered with the address as an elicitation the client opens itself, on both eras.
 *
 *   HAPPY PATH: on 2026-07-28 a client that names `elicitation.url` gets `input_required` with one
 *   URL-mode request to /v1/allow for this agent and the missing permission, and a line naming the
 *   agent; after the owner adds the permission, the retried call with the answer works. On a
 *   2025-11-25 session that named it, the same call answers -32042 with the address.
 *   FAILURE MODES: a retry that answered and still lacks the permission gets the SCOPE_DENIED sentence
 *   (never a second question); a client that did not name URL elicitation gets the sentence, on both
 *   eras; an operator's permission is never sent to a person's page as an elicitation.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-elicitation
 * @version-history
 *   v1.0.0 — 2026-11-29 — Initial (wish-mcp-elicitation-vahvistus-poistoille-ja-maksuille-lupaosoite).
 */
import * as ed from '@noble/ed25519';
import { BASE, test, assert, json, finish } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, mcpRpc, type McpAgent, type McpSession } from './helpers/mcp-session.js';

const MODERN = '2026-07-28';

interface Answer { status: number; body: any; isError: boolean }

let rpcId = 0;
/** One modern POST; `url` names URL-mode elicitation in the per-request capabilities. */
async function modern(token: string, method: string, params: Record<string, unknown>, url: boolean): Promise<Answer> {
    const name = typeof params.name === 'string' ? params.name : undefined;
    const res = await fetch(`${BASE}/v1/mcp`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${token}`,
            'MCP-Protocol-Version': MODERN,
            'Mcp-Method': method,
            ...(name ? { 'Mcp-Name': name } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params: { ...params, _meta: {
            'io.modelcontextprotocol/protocolVersion': MODERN,
            'io.modelcontextprotocol/clientCapabilities': url ? { elicitation: { url: {} } } : {},
            'io.modelcontextprotocol/clientInfo': { name: 'e2e-mcp-elicitation', version: '1.0.0' },
        } } }),
    });
    const text = await res.text();
    const dataLine = text.split('\n').find(l => l.startsWith('data:'));
    let body: any;
    try { body = JSON.parse(dataLine ? dataLine.slice(5) : text); } catch { body = { _raw: text.slice(0, 300) }; }
    const isError = (!!body?.error && body?.result === undefined) || body?.result?.isError === true;
    return { status: res.status, body, isError };
}

/** A 2025-11-25 session whose initialize names (or not) URL elicitation. */
async function legacySession(token: string, url: boolean): Promise<McpSession> {
    const session: McpSession = { base: BASE, token, label: 'e2e-mcp-elicitation' };
    const init = await mcpRpc(session, 'initialize', {
        protocolVersion: '2025-11-25', capabilities: url ? { elicitation: { url: {} } } : {},
        clientInfo: { name: 'e2e-mcp-elicitation', version: '1.0.0' },
    });
    assert(session.sessionId, `initialize gave no session: ${JSON.stringify(init).slice(0, 300)}`);
    await mcpRpc(session, 'notifications/initialized', {});
    return session;
}

/** A fresh token for an agent, signed with its own key: it carries the agent's record as it is now. */
async function freshToken(agent: McpAgent): Promise<string> {
    const timestamp = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(agent.gaii + timestamp), Buffer.from(agent.privateKey, 'base64'));
    const r = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: agent.gaii, timestamp, signature: Buffer.from(sig).toString('base64') }) });
    assert(r.status === 200, `token: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.body.data.token;
}

console.log('\n=== MCP URL-mode elicitation of the allow address E2E ===\n');

const run = Date.now().toString(36);
const key = `elicit/probe-${run}`;
const write = { name: 'aimeat_memory_write', arguments: { key, value: { from: 'e2e-mcp-elicitation' } } };
let alice = { name: '', token: '' };
let agent: McpAgent;

await test('Setup: alice\'s agent may read memory and not write it', async () => {
    alice = await registerOwner(BASE, `elicit${run}a`);
    agent = await makeAgent(BASE, alice, ['memory:read']);
});

await test('2026-07-28: a client that opens addresses gets the allow address as a URL-mode elicitation', async () => {
    const r = await modern(agent.token, 'tools/call', write, true);
    const result = r.body?.result;
    assert(result?.resultType === 'input_required', `resultType ${result?.resultType}: ${JSON.stringify(r.body).slice(0, 300)}`);
    const ask = result.inputRequests?.allow;
    assert(ask?.method === 'elicitation/create' && ask.params?.mode === 'url', `input request ${JSON.stringify(ask).slice(0, 300)}`);
    const url = new URL(ask.params.url);
    assert(url.pathname === '/v1/allow' && url.searchParams.get('agent') === agent.name && url.searchParams.get('need') === 'memory:write', `url ${ask.params.url}`);
    assert(typeof ask.params.message === 'string' && ask.params.message.includes(agent.name), `message ${ask.params.message}`);
    assert(!JSON.stringify(ask).includes('memory:write"'), 'the line names no permission word');
});

await test('the line is in the person\'s own language', async () => {
    const lang = await json('/v1/ghii', { method: 'PUT', headers: { Authorization: `Bearer ${alice.token}` }, body: JSON.stringify({ locale: 'fi' }) });
    assert(lang.status === 200, `locale ${lang.status}`);
    const r = await modern(agent.token, 'tools/call', write, true);
    const message = String(r.body?.result?.inputRequests?.allow?.params?.message ?? '');
    assert(message.startsWith(`${agent.name} haluaa tehdä tämän puolestasi`), `message ${message}`);
    await json('/v1/ghii', { method: 'PUT', headers: { Authorization: `Bearer ${alice.token}` }, body: JSON.stringify({ locale: 'en' }) });
});

await test('FAILURE: a retry that answered and still lacks the permission gets the sentence, not a second question', async () => {
    const r = await modern(agent.token, 'tools/call', { ...write, inputResponses: { allow: { action: 'decline' } } }, true);
    assert(r.isError && String(r.body?.result?.content?.[0]?.text ?? '').startsWith('SCOPE_DENIED'), `retry: ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(r.body.result.resultType !== 'input_required', 'asked twice');
});

await test('FAILURE: a client that does not open addresses gets the sentence', async () => {
    const r = await modern(agent.token, 'tools/call', write, false);
    assert(r.isError && String(r.body?.result?.content?.[0]?.text ?? '').includes('/v1/allow?'), `plain: ${JSON.stringify(r.body).slice(0, 300)}`);
});

await test('FAILURE: an operator\'s permission is never sent to a person\'s page', async () => {
    const r = await modern(agent.token, 'tools/call', { name: 'aimeat_admin_stats', arguments: {} }, true);
    assert(r.body?.result?.resultType !== 'input_required', `operator word elicited: ${JSON.stringify(r.body).slice(0, 300)}`);
});

await test('2025-11-25: a session that opens addresses gets -32042 with the allow address', async () => {
    const s = await legacySession(agent.token, true);
    const r = await mcpRpc(s, 'tools/call', write);
    assert(r?.error?.code === -32042, `legacy: ${JSON.stringify(r).slice(0, 300)}`);
    const e = r.error.data?.elicitations?.[0];
    assert(e?.mode === 'url' && String(e.url).includes(`/v1/allow?agent=${agent.name}`) && typeof e.elicitationId === 'string', `elicitation ${JSON.stringify(e)}`);
});

await test('FAILURE: a 2025-11-25 session that does not open addresses gets the sentence', async () => {
    const s = await legacySession(agent.token, false);
    const r = await mcpRpc(s, 'tools/call', write);
    const isError = r?.result?.isError === true;
    assert(isError && String(r.result.content?.[0]?.text ?? '').startsWith('SCOPE_DENIED'), `legacy plain: ${JSON.stringify(r).slice(0, 300)}`);
});

await test('after the owner adds the permission, the retried call with the answer works', async () => {
    const patch = await json(`/v1/agents/${agent.name}/scopes`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${alice.token}` }, body: JSON.stringify({ scopes: ['memory:read', 'memory:write'] }),
    });
    assert(patch.status === 200, `patch ${patch.status} ${JSON.stringify(patch.body).slice(0, 200)}`);
    const token = await freshToken(agent);
    const r = await modern(token, 'tools/call', { ...write, inputResponses: { allow: { action: 'accept' } } }, true);
    assert(!r.isError && String(r.body?.result?.content?.[0]?.text ?? '').includes('"written":true'), `after allow: ${JSON.stringify(r.body).slice(0, 300)}`);
});

finish();
