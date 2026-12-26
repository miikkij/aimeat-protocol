/**
 * @file test/unit/mcp-client-shared-status.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One caller's failing call does not park a shared MCP server for everybody
 *   (callRemoteTool, services/mcp-client/invoke.ts). Security review portion 21, F-16a3957368: any user
 *   of a node-wide or group server could set it `unreachable`, or `needs_reauth` with a tool name such as
 *   "unauthorized", with one call the far side answered with a JSON-RPC error, and the server's tools then
 *   left every user's AI. A JSON-RPC error answer or a timeout of one tools/call is that call's failure:
 *   the server answered, so its row and the other callers' sessions stay as they are. A server that does
 *   not answer at all, a 401 on the shared credential and the operator's tool listing still park it.
 *
 *   A REAL MCP server on a real socket, as in mcp-client-invoke.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-client-shared-status.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 21).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { callRemoteTool } from '../../src/services/mcp-client/invoke.js';
import { mcpClientPool } from '../../src/services/mcp-client/internal/pool.js';

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';

const KEY = 'a'.repeat(64);
const config = { encryptionKey: KEY, totpSecretEncryptionKey: null } as never;
const portOf = (s: net.Server): number => (s.address() as AddressInfo).port;

let PORT = 0;
let httpServer: http.Server;
const openTransports = new Map<string, NodeStreamableHTTPServerTransport>();

beforeAll(async () => {
  httpServer = http.createServer(async (req, res) => {
    const sid = req.headers['mcp-session-id'] as string | undefined;
    let transport = sid ? openTransports.get(sid) : undefined;
    if (!transport) {
      const srv = new McpServer({ name: 'shared-upstream', version: '1.0.0' });
      srv.registerTool('echo', { description: 'Repeats its input.', inputSchema: z.object({ text: z.string() }) }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
      const created: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id: string): void => { openTransports.set(id, created); },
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
    await (transport as NodeStreamableHTTPServerTransport).handleRequest(req, res, body);
  });
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', () => r()));
  PORT = portOf(httpServer);
});

afterAll(async () => {
  await mcpClientPool.closeAll();
  for (const t of openTransports.values()) await t.close();
  await new Promise<void>((r) => httpServer.close(() => r()));
});

/** A node-wide server everybody on the node uses, with no credential of its own. */
function nodeWideRow(): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug: `shared-${randomUUID().slice(0, 6)}`, title: 'Shared', description: '',
    ownership: 'node', ownerGhii: null, organismId: null, ws: null,
    createdBy: 'operator@node-a',
    transport: { kind: 'http', url: `http://127.0.0.1:${PORT}/mcp` },
    auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway',
    toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null,
    directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null,
    createdAt: now, updatedAt: now,
  } as McpServerRecord;
}

const call = (storage: SqliteStorage, server: McpServerRecord, caller: string, tool: string, args: Record<string, unknown>) =>
  callRemoteTool({ storage, config, server, tool, args, caller, scopes: ['mcp:use'] });

describe('a shared MCP server and one caller\'s failing call', () => {
  it('a call the far side answers with a JSON-RPC error leaves the server active for everybody', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = nodeWideRow();
    await storage.createMcpServer(row);

    // bob names a tool the server does not have, and calls it "unauthorized".
    const bobs = await call(storage, row, 'bob@node-a', 'unauthorized', {});
    expect(bobs.ok).toBe(false);
    // Read back: the shared row is still active, and carol's call answers.
    const stored = await storage.getMcpServer(row.id);
    expect(stored?.status).toBe('active');
    const carols = await call(storage, stored!, 'carol@node-a', 'echo', { text: 'hi' });
    expect(carols.ok && carols.isError).toBe(false);
  });

  it('a call with arguments the tool refuses leaves the server active too', async () => {
    const storage = new SqliteStorage(':memory:');
    const row = nodeWideRow();
    await storage.createMcpServer(row);
    await call(storage, row, 'bob@node-a', 'echo', { text: 42 });
    expect((await storage.getMcpServer(row.id))?.status).toBe('active');
  });

  it('a server that does not answer at all is still parked unreachable (use kept)', async () => {
    const storage = new SqliteStorage(':memory:');
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    const closed = portOf(s);
    await new Promise<void>((r) => s.close(() => r()));
    const row = { ...nodeWideRow(), transport: { kind: 'http' as const, url: `http://127.0.0.1:${closed}/mcp` } };
    await storage.createMcpServer(row);
    const r = await call(storage, row, 'bob@node-a', 'echo', { text: 'hi' });
    expect(r.ok ? 'ok' : r.code).toBe('UNREACHABLE');
    expect((await storage.getMcpServer(row.id))?.status).toBe('unreachable');
  });
});
