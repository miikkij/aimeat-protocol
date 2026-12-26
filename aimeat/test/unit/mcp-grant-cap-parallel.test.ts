/**
 * @file test/unit/mcp-grant-cap-parallel.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A grant's call cap holds for calls sent at the same moment (callRemoteTool and
 *   resolveMcpAccess, services/mcp-client/). Security review portion 21, F-9a36855def: the cap was
 *   counted from usage rows written only when a call ended, so every call in flight saw the same count
 *   and an agent made as many calls as it could send at once. A call admitted under a cap is now held
 *   until its row is written, and counted in the meantime.
 *
 *   A REAL MCP server on a real socket, as in mcp-client-invoke.test.ts; its tool takes 300 ms.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-grant-cap-parallel.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 21).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { callRemoteTool } from '../../src/services/mcp-client/invoke.js';
import { mcpClientPool } from '../../src/services/mcp-client/internal/pool.js';
import { putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { pendingUsageCalls, resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';

const KEY = 'a'.repeat(64);
const config = { encryptionKey: KEY, totpSecretEncryptionKey: null } as never;
const OWNER = 'alice@node-a';
const AGENT = 'claude#alice@node-a';

let PORT = 0;
let httpServer: http.Server;
const openTransports = new Map<string, NodeStreamableHTTPServerTransport>();
let sent = 0;

beforeAll(async () => {
  httpServer = http.createServer(async (req, res) => {
    const sid = req.headers['mcp-session-id'] as string | undefined;
    let transport = sid ? openTransports.get(sid) : undefined;
    if (!transport) {
      const srv = new McpServer({ name: 'slow-upstream', version: '1.0.0' });
      srv.registerTool('post', { description: 'Posts after a short wait.', inputSchema: z.object({ text: z.string() }) }, async ({ text }) => {
        sent += 1;
        await new Promise((r) => setTimeout(r, 300));
        return { content: [{ type: 'text', text: `posted:${text}` }] };
      });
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
  PORT = (httpServer.address() as AddressInfo).port;
});

afterAll(async () => {
  await mcpClientPool.closeAll();
  for (const t of openTransports.values()) await t.close();
  await new Promise<void>((r) => httpServer.close(() => r()));
});

beforeEach(() => { resetUsageBuffer(); sent = 0; });

function row(): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug: `wiki${randomUUID().slice(0, 4)}`, title: 'Wiki', description: '',
    ownership: 'owner', ownerGhii: OWNER, organismId: null, ws: null, createdBy: OWNER,
    transport: { kind: 'http', url: `http://127.0.0.1:${PORT}/mcp` },
    auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: now, updatedAt: now,
  } as McpServerRecord;
}

async function setup(cap: number): Promise<{ storage: SqliteStorage; server: McpServerRecord }> {
  const storage = new SqliteStorage(':memory:');
  const server = row();
  await storage.createMcpServer(server);
  await putMcpGrant(storage as never, {
    type: 'aimeat:McpGrant', ownerGhii: OWNER, server: server.slug, grantee: AGENT, tools: '*',
    callCap: { count: cap, windowHours: 1 }, expires: null, grantedBy: OWNER, grantedAt: new Date().toISOString(),
  });
  return { storage, server };
}

const call = (storage: SqliteStorage, server: McpServerRecord, text: string) =>
  callRemoteTool({ storage, config, server, tool: 'post', args: { text }, caller: AGENT, callerKind: 'agent', scopes: ['mcp:use'] });

describe('a call cap and calls in flight', () => {
  // callRemoteTool answers every grant refusal NOT_GRANTED with the grant's own sentence.
  const capped = (r: Awaited<ReturnType<typeof call>>) => (r.ok ? 'ok' : `${r.code}${/which is its limit/.test(r.message) ? ':cap' : ''}`);

  it('five calls sent at once under a cap of two: two reach the server, three are refused at the cap', async () => {
    const { storage, server } = await setup(2);
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => call(storage, server, `p${n}`)));
    const codes = results.map(capped).sort();
    expect(codes).toEqual(['NOT_GRANTED:cap', 'NOT_GRANTED:cap', 'NOT_GRANTED:cap', 'ok', 'ok']);
    // Read back: the far side received two, and the usage stream holds two ok rows.
    expect(sent).toBe(2);
    expect(pendingUsageCalls({ actorGaii: AGENT, surface: 'mcp-remote', outcome: 'ok' }).length).toBe(2);
  });

  it('calls one after another reach the cap and no further, and a refused call holds nothing (use kept)', async () => {
    const { storage, server } = await setup(2);
    expect((await call(storage, server, 'a')).ok).toBe(true);
    expect((await call(storage, server, 'b')).ok).toBe(true);
    const third = await call(storage, server, 'c');
    expect(capped(third)).toBe('NOT_GRANTED:cap');
    expect(sent).toBe(2);
  });
});
