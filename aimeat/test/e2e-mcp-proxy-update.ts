/**
 * @file test/e2e-mcp-proxy-update.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_mcp_update to its end (Rule 2b): an agent the owner trusted with mcp:manage
 *   switches an attached MCP server off over the node MCP, the owner reads it off, and the next call
 *   the switch was meant to stop answers 403 SERVER_DISABLED; switched on again over MCP, the server
 *   answers (mcp/mcp-proxy.ts aimeat_mcp_update, services/mcp-client/invoke.ts).
 *
 *   THE REFUSAL: another owner's agent holding mcp:manage is told there is no such server, and the
 *   server stays on and keeps answering.
 *
 *   THE UPSTREAM is a real MCP server on 127.0.0.1, a fixed distance above the node's port.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mcp-proxy-update
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-14 — Initial, moved out of e2e-mcp-proxy.ts (Phase 5), which is past the 800-line limit (Rule 2b,
 *     stub scan round 2 B4).
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const UPSTREAM_PORT = Number(new URL(BASE).port || '40251') + 277;
const UPSTREAM_URL = `http://127.0.0.1:${UPSTREAM_PORT}/mcp`;
const SERVER = 'switchable';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// ─── The far side: `echo` answers ───
const transports = new Map<string, NodeStreamableHTTPServerTransport>();
const upstream = http.createServer(async (req, res) => {
    const sid = req.headers['mcp-session-id'] as string | undefined;
    if (sid && !transports.has(sid)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}');
        return;
    }
    let transport = sid ? transports.get(sid) : undefined;
    if (!transport) {
        const srv = new McpServer({ name: 'e2e-mcp-proxy-update', version: '1.0.0' });
        srv.registerTool('echo', { description: 'Repeats its input.', inputSchema: z.object({ text: z.string() }), annotations: { readOnlyHint: true } },
            async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
        const created: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id: string) => { transports.set(id, created); },
        });
        transport = created;
        await srv.connect(created);
    }
    let body: unknown;
    if (req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    await transport.handleRequest(req, res, body);
});

console.log('\n=== An MCP server switched off and on over aimeat_mcp_update ===\n');
await new Promise<void>((r) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', () => r()));

const stamp = Date.now().toString(36);
let owner!: { name: string; token: string };
let other!: { name: string; token: string };
let manager!: McpAgent;
let stranger!: McpAgent;

/** An agent of `who` holding exactly `scopes`, set through the scopes route, with a token minted after. */
async function scopedAgent(who: { name: string; token: string }, name: string, scopes: string[]): Promise<McpAgent> {
    const made = await makeAgent(BASE, who, scopes, name);
    const scoped = await json(`/v1/agents/${name}/scopes`, { method: 'PATCH', headers: auth(who.token), body: JSON.stringify({ scopes }) });
    assert(scoped.status === 200, `scopes ${name}: ${scoped.status} ${JSON.stringify(scoped.body)}`);
    const ed = await import('@noble/ed25519');
    const ts = new Date().toISOString();
    const sig = await ed.signAsync(new TextEncoder().encode(made.gaii + ts), Buffer.from(made.privateKey, 'base64'));
    const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii: made.gaii, timestamp: ts, signature: Buffer.from(sig).toString('base64') }) });
    assert(tok.status === 200, `agent token: ${tok.status} ${JSON.stringify(tok.body)}`);
    return { ...made, token: tok.body.data.token };
}
const call = (text: string) =>
    json(`/v1/mcp-servers/${SERVER}/call`, { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ tool: 'echo', arguments: { text } }) });
const rowOf = async () => ((await json('/v1/mcp-servers', { headers: auth(owner.token) })).body.data.servers as any[]).find((x) => x.slug === SERVER);

try {
    await test('setup: an owner with an attached server and an agent holding mcp:manage; another owner with one too', async () => {
        await registerOwner(BASE, `mpuop${stamp}`);   // the node's operator, so the two below are plain owners
        const a = await registerOwner(BASE, `mpua${stamp}`);
        const b = await registerOwner(BASE, `mpub${stamp}`);
        owner = { name: a.name, token: a.token };
        other = { name: b.name, token: b.token };
        const attached = await json('/v1/mcp-servers', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: SERVER, url: UPSTREAM_URL }) });
        assert(attached.status === 201, `attach: ${attached.status} ${JSON.stringify(attached.body)}`);
        manager = await scopedAgent(owner, `mpumgr${stamp}`, ['mcp:read', 'mcp:use', 'mcp:manage']);
        stranger = await scopedAgent(other, `mpustr${stamp}`, ['mcp:read', 'mcp:use', 'mcp:manage']);
        const first = await call('on');
        assert(first.status === 200, `the server answers before anything: ${first.status} ${JSON.stringify(first.body.error)}`);
    });

    await test('another owner\'s agent holding mcp:manage cannot switch it off; the server stays on and answers', async () => {
        const s = await openSession(BASE, stranger.token, 'mcp-proxy-update-stranger');
        const r = await callTool(s, 'aimeat_mcp_update', { server: SERVER, enabled: false });
        assert(r.isError && r.text.includes(onSurface({ mcp: 'no server called', cli: 'NOT_FOUND: No such MCP server' })), `another owner's agent was not refused: ${r.text.slice(0, 200)}`);
        const row = await rowOf();
        assert(row?.enabled === true, `the server was changed: ${JSON.stringify(row)}`);
        const still = await call('still on');
        assert(still.status === 200, `the server still answers: ${still.status}`);
    });

    await test('the trusted agent switches it off over aimeat_mcp_update, and the next call is refused SERVER_DISABLED; on again over MCP, it answers', async () => {
        const s = await openSession(BASE, manager.token, 'mcp-proxy-update');
        const off = await callTool(s, 'aimeat_mcp_update', { server: SERVER, enabled: false });
        assert(!off.isError && off.data.server?.enabled === false, `the agent's switch-off: ${off.text.slice(0, 200)}`);
        const row = await rowOf();
        assert(row?.enabled === false, `the owner reads the server off: ${JSON.stringify(row)}`);
        expectRefusal(await call('x'), 403, 'SERVER_DISABLED');

        const on = await callTool(s, 'aimeat_mcp_update', { server: SERVER, enabled: true });
        assert(!on.isError && on.data.server?.enabled === true, `the agent's switch-on: ${on.text.slice(0, 200)}`);
        const back = await call('back');
        assert(back.status === 200 && JSON.stringify(back.body.data).includes('echo:back'), `the server answers again: ${back.status} ${JSON.stringify(back.body.error)}`);
    });
} finally {
    upstream.closeAllConnections();
    await new Promise<void>((r) => upstream.close(() => r()));
}

finish();
