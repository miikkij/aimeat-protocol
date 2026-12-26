/**
 * @file test/unit/mcp-grant-cap-per-server.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A grant's call cap counts the calls made on its own server, by the server's id, on a
 *   real SQLite storage and through the real call path (callRemoteTool) to a local MCP server. alice
 *   holds a server `wiki` of her own with a cap of two calls, and the node offers one under the same
 *   slug with no cap. The usage rows named only the slug, so the calls on the node's server counted
 *   against her own server's cap (security review portion 21, coherence C3, the call cap's half).
 *     - Calls on the other server of the slug do not count, in the unflushed buffer or stored.
 *     - Kept: the calls on her own server count, and stop at two.
 *     - Kept: a stored call row written before rows named their server (slug only) still counts.
 *   Runs on PostgreSQL too when DATABASE_URL is set, for the stored count.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-grant-cap-per-server.test.ts
 * @version-history
 *   2026-12-16 — Initial (coherence C3).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpServer } from '@modelcontextprotocol/server';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { McpServerRecord } from '../../src/models/mcp-server-schemas.js';
import { callRemoteTool } from '../../src/services/mcp-client/invoke.js';
import { mcpClientPool } from '../../src/services/mcp-client/internal/pool.js';
import { putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { flushUsageBuffer, initUsageBuffer, resetUsageBuffer, shutdownUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('mcp-grant-cap-per-server');
process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';

const KEY = 'a'.repeat(64);
const config = { encryptionKey: KEY, totpSecretEncryptionKey: null } as never;
const TAG = randomUUID().slice(0, 6);
const OWNER = `alice${TAG}@node-a`;
const AGENT = `claude#alice${TAG}@node-a`;

let PORT = 0;
let httpServer: http.Server;
const openTransports = new Map<string, NodeStreamableHTTPServerTransport>();
const providers = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const stores = new Map<string, Storage & { close?: () => void | Promise<void> }>();

beforeAll(async () => {
  httpServer = http.createServer(async (req, res) => {
    const sid = req.headers['mcp-session-id'] as string | undefined;
    let transport = sid ? openTransports.get(sid) : undefined;
    if (!transport) {
      const srv = new McpServer({ name: 'wiki', version: '1.0.0' });
      srv.registerTool('post', { description: 'Posts.', inputSchema: z.object({ text: z.string() }) }, async ({ text }) =>
        ({ content: [{ type: 'text', text: `posted:${text}` }] }));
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
  for (const p of providers) {
    stores.set(p, await createStorage({ provider: p === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL }) as never);
  }
}, 60_000);

afterAll(async () => {
  await shutdownUsageBuffer().catch(() => undefined);
  await mcpClientPool.closeAll();
  for (const t of openTransports.values()) await t.close();
  await new Promise<void>((r) => httpServer.close(() => r()));
  for (const s of stores.values()) await s.close?.();
});

beforeEach(() => { resetUsageBuffer(); });

function row(over: Partial<McpServerRecord>, slug: string): McpServerRecord {
  const now = new Date().toISOString();
  return {
    id: randomUUID(), slug, title: 'Wiki', description: '',
    ownership: 'owner', ownerGhii: OWNER, organismId: null, ws: null, createdBy: OWNER,
    transport: { kind: 'http', url: `http://127.0.0.1:${PORT}/mcp` },
    auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null,
    callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: '', lastListedAt: null,
    availability: null, allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] },
    enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: now, updatedAt: now, ...over,
  } as McpServerRecord;
}

/** Her own `wiki` with a cap of two, and the node's `wiki` with no cap. */
async function setup(storage: Storage): Promise<{ own: McpServerRecord; node: McpServerRecord }> {
  const slug = `wiki${randomUUID().slice(0, 6)}`;
  const own = row({}, slug);
  const node = row({ ownership: 'node', ownerGhii: null, createdBy: 'operator' }, slug);
  await storage.createMcpServer(own);
  await storage.createMcpServer(node);
  const base = { type: 'aimeat:McpGrant' as const, ownerGhii: OWNER, server: slug, grantee: AGENT, tools: '*' as const, expires: null, grantedBy: OWNER, grantedAt: new Date().toISOString() };
  await putMcpGrant(storage, { ...base, serverId: own.id, callCap: { count: 2, windowHours: 1 } });
  await putMcpGrant(storage, { ...base, serverId: node.id });
  return { own, node };
}

const call = (storage: Storage, server: McpServerRecord, text: string) =>
  callRemoteTool({ storage, config, server, tool: 'post', args: { text }, caller: AGENT, callerKind: 'agent', scopes: ['mcp:use'] });

describe.each(providers)('%s: a call cap counts its own server\'s calls (coherence C3)', (provider) => {
  it('calls on the node\'s server of the same slug do not count against her own server\'s cap, unflushed or stored', async () => {
    const storage = stores.get(provider)!;
    initUsageBuffer(storage, 3_600_000);
    const { own, node } = await setup(storage);
    expect((await call(storage, node, 'n1')).ok).toBe(true);
    expect((await call(storage, node, 'n2')).ok).toBe(true);
    expect((await call(storage, own, 'o1')).ok).toBe(true);           // the buffer: two other-server calls
    await flushUsageBuffer();
    expect((await call(storage, own, 'o2')).ok).toBe(true);           // stored: two other-server calls and one own
    const third = await call(storage, own, 'o3');                     // kept: the cap of two holds on its own server
    expect(third.ok).toBe(false);
    expect(third.ok ? '' : third.message).toMatch(/which is its limit/);
    expect((await call(storage, node, 'n3')).ok).toBe(true);          // the node's server has no cap
  });

  it('kept: a stored call row written before rows named their server still counts for the slug', async () => {
    const storage = stores.get(provider)!;
    initUsageBuffer(storage, 3_600_000);
    const { own } = await setup(storage);
    const now = new Date().toISOString();
    const legacy = (n: number) => ({
      id: randomUUID(), ts: now, ownerGhii: OWNER, actorGaii: AGENT, actorKind: 'agent' as const, surface: 'mcp-remote' as const,
      coordinate: `${own.slug}/post`, appId: '', counterpartyGhii: '', outcome: 'ok' as const, reason: '', durationMs: n,
      answerChars: 0, chargedUnits: 0, unit: '' as const, currency: '', entitlementId: '', runId: '', meta: {},
    });
    await storage.appendUsageCall([legacy(1), legacy(2)]);
    const r = await call(storage, own, 'after-two-legacy');
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.message).toMatch(/which is its limit/);
  });
});
