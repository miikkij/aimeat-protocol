/**
 * @file test/unit/drain-mcp-streams.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stop's drain (server-bootstrap/drain.ts) ends the open MCP notification streams at its
 *   start, on the real MCP router over in-memory SQLite with the drain's own request count: an MCP
 *   2026-07-28 `subscriptions/listen` stream (a POST) and a 2025-era session's GET stream. Neither was
 *   registered with services/node/lifecycle.ts endOnDrain, so in production each one held the stopping
 *   process for the whole 60 s drain limit and was cut at its end; the client then reconnected anyway.
 *
 *   - Both streams end within a moment of the drain's start, and the drain cuts nothing.
 *   - The GET stream ends without `event: revoked`: the drain ends the stream, not its credential.
 * @usage cd aimeat && pnpm exec vitest run test/unit/drain-mcp-streams.test.ts
 * @version-history
 *   2026-12-21 — Initial (wish-the-stop-ends-mcp-post-streams-at-the-start-of-the-drain).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { mcpRouter } from '../../src/mcp/index.js';
import { trackRequests, drainServer, type RequestTracker } from '../../src/server-bootstrap/drain.js';

const NODE_ID = 'aimeat-drain-mcp-test';
const OWNER = 'alice';
const GAII = `claude#${OWNER}@${NODE_ID}`;
const MODERN = '2026-07-28';
const LEGACY = '2025-06-18';
const decoder = new TextDecoder();
let storage: Storage;
let server: http.Server;
let tracker: RequestTracker;
let base = '';
let sessions = 0;
const opened: Stream[] = [];

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  const past = new Date(Date.now() - 60_000).toISOString();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: keys.publicKey, roles: ['owner'], createdAt: past } as never);
  await storage.createGHII({ username: OWNER, nodeId: NODE_ID, ghii: `${OWNER}@${NODE_ID}`, displayName: OWNER, ownerName: OWNER, totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
  await storage.createAgent({ name: 'claude', owner: OWNER, gaii: GAII, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: past, lastSeen: past } as never);
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(mcpRouter(config, storage, new Map()));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  // As server-bootstrap does it right after listen().
  tracker = trackRequests(server);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await Promise.all(opened.map(s => s.cancel()));
  server?.closeAllConnections();
  if (server?.listening) await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

async function agentToken(): Promise<string> {
  const sessionId = `drainmcp-${++sessions}`;
  const now = new Date();
  await storage.createSession({ sessionId, gaii: GAII, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3600_000).toISOString() });
  return issueJWT({ sub: GAII, owner: OWNER, node: NODE_ID, roles: ['agent'], scopes: ['memory:read'] }, 3600, sessionId);
}

interface Stream { readonly text: string; ended(ms: number): Promise<boolean>; cancel(): Promise<void> }

/** Read a stream's body: what it carried and whether the node ended it. */
function streamOf(res: Response, initial = ''): Stream {
  const reader = res.body!.getReader();
  let text = initial;
  let done = false;
  let pending: ReturnType<typeof reader.read> | null = null;
  const s: Stream = {
    get text() { return text; },
    async ended(ms: number) {
      if (done) return true;
      const until = Date.now() + ms;
      while (Date.now() < until) {
        pending ??= reader.read();
        const chunk = await Promise.race([pending, new Promise<'wait'>(r => setTimeout(() => r('wait'), Math.max(1, until - Date.now())))]);
        if (chunk === 'wait') break;
        pending = null;
        if (chunk.done) { done = true; return true; }
        text += decoder.decode(chunk.value, { stream: true });
      }
      return false;
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
  opened.push(s);
  return s;
}

/** An MCP 2026-07-28 listen stream, read until its acknowledgement. */
async function openListen(token: string): Promise<Stream> {
  const res = await fetch(`${base}/v1/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
      'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'subscriptions/listen',
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'subscriptions/listen',
      params: {
        notifications: { toolsListChanged: true },
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'drain-mcp-test', version: '1.0.0' },
        },
      },
    }),
  });
  if (res.status !== 200) throw new Error(`listen answered ${res.status}: ${await res.text()}`);
  const s = streamOf(res);
  const deadline = Date.now() + 5000;
  while (!s.text.includes('notifications/subscriptions/acknowledged')) {
    if (Date.now() > deadline) throw new Error(`no acknowledgement: ${s.text.slice(0, 300)}`);
    if (await s.ended(200)) throw new Error(`the stream ended before its acknowledgement: ${s.text.slice(0, 300)}`);
  }
  return s;
}

const legacyHeaders = (token: string, sid?: string): Record<string, string> => ({
  'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
  ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': LEGACY } : {}),
});

/** A 2025-era session and its GET notification stream. */
async function openLegacyGet(token: string): Promise<Stream> {
  const init = await fetch(`${base}/v1/mcp`, {
    method: 'POST', headers: legacyHeaders(token),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'drain-mcp-test', version: '1.0.0' } } }),
  });
  const sid = init.headers.get('mcp-session-id');
  await init.text();
  if (init.status !== 200 || !sid) throw new Error(`initialize answered ${init.status}`);
  const ack = await fetch(`${base}/v1/mcp`, { method: 'POST', headers: legacyHeaders(token, sid), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  await ack.text();
  const res = await fetch(`${base}/v1/mcp`, { method: 'GET', headers: { ...legacyHeaders(token, sid), Accept: 'text/event-stream' } });
  if (res.status !== 200) throw new Error(`GET answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return streamOf(res);
}

describe('a stop\'s drain and the open MCP notification streams', () => {
  it('ends the 2026-07-28 listen stream and the 2025-era GET stream at its start, and cuts nothing', async () => {
    const listen = await openListen(await agentToken());
    const get = await openLegacyGet(await agentToken());
    expect(await listen.ended(300)).toBe(false);
    expect(await get.ended(300)).toBe(false);
    expect(tracker.inFlight()).toBe(2);

    const result = await drainServer(server, tracker, { timeoutMs: 5_000, pollMs: 20 });
    expect(await listen.ended(1_000)).toBe(true);
    expect(await get.ended(1_000)).toBe(true);
    expect(result.endedStreams).toBe(2);
    expect(result.cut).toBe(0);
    expect(result.waitedMs).toBeLessThan(2_000);
    // The drain ends the stream; it says nothing about the credential.
    expect(get.text).not.toContain('event: revoked');
    expect(listen.text).not.toContain('event: revoked');
  }, 60_000);
});
