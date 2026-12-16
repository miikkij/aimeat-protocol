/**
 * @file test/e2e-mcp-proxy-flatten-chain.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A flattened tool of an attached MCP server answers through the node's own tool chain
 *   (mcp/mcp-proxy.ts flattening, mcp/tool-usage-wrap.ts; security review M15, coherence C3).
 *
 *   WHAT THIS PROVES. With the server flattened, the agent's session lists `<server>__echo` as a tool
 *   of its own and it answers with the far side's result (the designed use). Switched off, the
 *   flattened tool is refused, and its refusal carries the same next step (support@operators) as the
 *   same call through aimeat_mcp_call. Before the fix a flattened tool was registered outside the
 *   chain, so its refusal held one text part and no next step.
 *
 *   THE REFUSAL is read back: the owner's list shows the server still attached and switched off.
 *
 *   THE UPSTREAM is a real MCP server on 127.0.0.1, a fixed distance above the node's port.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=mcp-proxy-flatten-chain
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-15 — Initial, moved out of e2e-mcp-proxy.ts (written the same day), which stays under its
 *     line baseline; the agent connects by device authorization.
 */
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { registerOwner } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { openSession, mcpRpc, callTool } from './helpers/mcp-session.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';

const UPSTREAM_PORT = Number(new URL(BASE).port || '40251') + 283;
const UPSTREAM_URL = `http://127.0.0.1:${UPSTREAM_PORT}/mcp`;
const SERVER = 'chained';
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
        const srv = new McpServer({ name: 'e2e-mcp-proxy-flatten-chain', version: '1.0.0' });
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

console.log('\n=== A flattened MCP tool answers through the node\'s tool chain ===\n');
await new Promise<void>((r) => upstream.listen(UPSTREAM_PORT, '127.0.0.1', () => r()));

const stamp = Date.now().toString(36);
let owner!: { name: string; token: string };
let agentToken = '';
const rowOf = async () => ((await json('/v1/mcp-servers', { headers: auth(owner.token) })).body?.data?.servers as any[] ?? []).find((x) => x.slug === SERVER);
/** The text parts of a tools/call answer. */
const parts = (body: any): string[] => (body?.result?.content ?? []).map((c: any) => String(c?.text ?? ''));

try {
    await test('setup: an owner with an attached server, flattened, and an agent holding mcp:read and mcp:use', async () => {
        await registerOwner(BASE, `alicefcop${stamp}`);   // the node's operator, so alice below is a plain owner
        const a = await registerOwner(BASE, `alicefc${stamp}`);
        owner = { name: a.name, token: a.token };
        const attached = await json('/v1/mcp-servers', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ name: SERVER, url: UPSTREAM_URL }) });
        assert(attached.status === 201, `attach: ${attached.status} ${JSON.stringify(attached.body?.error)}`);
        const flat = await json(`/v1/mcp-servers/${SERVER}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ exposure: 'flatten' }) });
        assert(flat.status === 200, `flatten: ${flat.status} ${JSON.stringify(flat.body?.error)}`);
        const agent = await connectAgentByDevice(BASE, { owner: owner.name, ownerToken: owner.token, name: `alicefcbot${stamp}`, scopes: ['mcp:read', 'mcp:use'] });
        agentToken = agent.token;
        const row = await rowOf();
        assert(row?.enabled === true && row?.exposure === 'flatten', `the owner reads the server flattened and on: ${JSON.stringify(row).slice(0, 200)}`);
    });

    await test('a flattened tool answers through the same tool chain as aimeat_mcp_call: its refusal carries the next step', async () => {
        // Opened after the server was flattened: the session lists chained__echo as a tool of its own.
        const session = await openSession(BASE, agentToken, 'e2e-mcp-proxy-flatten-chain');
        const before = await callTool(session, `${SERVER}__echo`, { text: 'chain' });
        assert(!before.isError && before.text.includes('echo:chain'), `the flattened tool: ${before.text.slice(0, 200)}`);

        const off = await json(`/v1/mcp-servers/${SERVER}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ enabled: false }) });
        assert(off.status === 200, `switch off: ${off.status}`);
        const flatBody = await mcpRpc(session, 'tools/call', { name: `${SERVER}__echo`, arguments: { text: 'chain' } });
        const gateBody = await mcpRpc(session, 'tools/call', { name: 'aimeat_mcp_call', arguments: { server: SERVER, tool: 'echo', arguments: { text: 'chain' } } });
        assert(flatBody?.result?.isError === true && (parts(flatBody)[0] ?? '').includes('switched off'), `the flattened refusal: ${JSON.stringify(flatBody).slice(0, 300)}`);
        assert(parts(flatBody).some(t => t.includes('support@operators')), `the flattened refusal carries no next step: ${JSON.stringify(parts(flatBody))}`);
        assert(parts(gateBody).some(t => t.includes('support@operators')), `the gateway refusal carries the next step: ${JSON.stringify(parts(gateBody))}`);
        // Read back: the server is still attached and switched off, nothing else changed.
        const row = await rowOf();
        assert(row && row.enabled === false && row.exposure === 'flatten', `the server row: ${JSON.stringify(row).slice(0, 200)}`);
    });
} finally {
    upstream.closeAllConnections();
    await new Promise<void>((r) => upstream.close(() => r()));
}

finish();
