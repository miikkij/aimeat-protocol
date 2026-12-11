/**
 * @file test/unit/mcp-listen-stream-cap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The caps on open MCP 2026-07-28 listen streams (mcp/listen-stream-caps.ts), on the real
 *   MCP router over in-memory SQLite, with small caps on this test's own node. Each open
 *   `subscriptions/listen` stream holds a whole McpServer in memory, about 2.3 MB, and nothing counted
 *   them: one agent whose retry loop reopened its stream filled the process memory and stopped the node
 *   for every account (secaudit2026nov23, mcp/modern-endpoint.ts:serve:listen-stre).
 *
 *   - Past mcp.listen_streams_per_principal, a new stream closes that principal's oldest one; another
 *     principal's stream stays open.
 *   - Past mcp.listen_streams_per_owner, a new stream closes that owner's oldest one, whichever of
 *     their agents holds it; another owner's stream stays open.
 *   - Past mcp.listen_streams_total, the stream closed is the oldest one of the owner holding the most,
 *     so one owner's many streams do not close another owner's.
 *   - 0 is no limit, and a stream inside every cap is served as before (the acknowledgement arrives).
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-listen-stream-cap.test.ts
 * @version-history
 *   2026-12-11 — Initial (secaudit2026nov23 round 1, node load).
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

const NODE_ID = 'aimeat-listen-cap-test';
const MODERN = '2026-07-28';
/** Owner one has three agents, owner two has one. */
const AGENTS: Array<[string, string]> = [['alpha', 'ownerone'], ['beta', 'ownerone'], ['gamma', 'ownerone'], ['zeta', 'ownertwo']];
let config: AimeatConfig;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};
const opened: Stream[] = [];

beforeAll(async () => {
  setThisNodeId(null);
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    mcpListenStreamsPerPrincipal: 0, mcpListenStreamsPerOwner: 0, mcpListenStreamsTotal: 0,
  };
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  const now = new Date();
  for (const owner of ['ownerone', 'ownertwo']) {
    await storage.createOwner({ name: owner, displayName: owner, publicKey: keys.publicKey, roles: ['owner'], createdAt: new Date(now.getTime() - 60_000).toISOString() } as never);
    await storage.createGHII({ username: owner, nodeId: NODE_ID, ghii: `${owner}@${NODE_ID}`, displayName: owner, ownerName: owner, totpEnabled: false, verificationLevel: 0, createdAt: now.toISOString(), updatedAt: now.toISOString() } as never);
  }
  for (const [i, [name, owner]] of AGENTS.entries()) {
    const gaii = `${name}#${owner}@${NODE_ID}`;
    await storage.createAgent({ name, owner, gaii, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: new Date(now.getTime() - 60_000).toISOString(), lastSeen: now.toISOString() } as never);
    await storage.createSession({ sessionId: `lcap-${i}`, gaii, owner, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
    tokens[name] = await issueJWT({ sub: gaii, owner, node: NODE_ID, roles: ['agent'], scopes: ['memory:read'] }, 3600, `lcap-${i}`);
  }
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(mcpRouter(config, storage, new Map()));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await Promise.all(opened.map(s => s.cancel()));
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

interface Stream { agent: string; ended(): Promise<boolean>; cancel(): Promise<void> }

let rpcId = 0;
const decoder = new TextDecoder();

/** Open one listen stream and wait for its acknowledgement. */
async function listen(agent: string): Promise<Stream> {
  const res = await fetch(`${base}/v1/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${tokens[agent]}`,
      'MCP-Protocol-Version': MODERN, 'Mcp-Method': 'subscriptions/listen',
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: ++rpcId, method: 'subscriptions/listen',
      params: {
        notifications: { toolsListChanged: true },
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN,
          'io.modelcontextprotocol/clientCapabilities': {},
          'io.modelcontextprotocol/clientInfo': { name: 'listen-cap-test', version: '1.0.0' },
        },
      },
    }),
  });
  if (res.status !== 200) throw new Error(`listen answered ${res.status}: ${await res.text()}`);
  const reader = res.body!.getReader();
  let buffer = '';
  let done = false;
  const deadline = Date.now() + 5000;
  while (!buffer.includes('notifications/subscriptions/acknowledged')) {
    if (Date.now() > deadline) throw new Error(`no acknowledgement: ${buffer.slice(0, 300)}`);
    const chunk = await reader.read();
    if (chunk.done) throw new Error(`the stream ended before its acknowledgement: ${buffer.slice(0, 300)}`);
    buffer += decoder.decode(chunk.value, { stream: true });
  }
  const stream: Stream = {
    agent,
    /** Whether the node has ended the stream, read for at most half a second. */
    async ended() {
      if (done) return true;
      const until = Date.now() + 500;
      while (Date.now() < until) {
        const chunk = await Promise.race([reader.read(), new Promise<'wait'>(r => setTimeout(() => r('wait'), Math.max(1, until - Date.now())))]);
        if (chunk === 'wait') break;
        if (chunk.done) { done = true; return true; }
      }
      return false;
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
  opened.push(stream);
  return stream;
}

const tick = () => new Promise(r => setTimeout(r, 5));

async function closeAll(streams: Stream[]): Promise<void> {
  await Promise.all(streams.map(s => s.cancel()));
  await new Promise(r => setTimeout(r, 50));
}

describe('MCP 2026-07-28 listen stream caps (secaudit2026nov23 round 1)', () => {
  it('past the per-principal cap a new stream closes that principal\'s oldest one, and another principal keeps theirs', async () => {
    config.mcpListenStreamsPerPrincipal = 2;
    const z1 = await listen('zeta'); await tick();
    const a1 = await listen('alpha'); await tick();
    const a2 = await listen('alpha'); await tick();
    const a3 = await listen('alpha');                     // past two: alpha's oldest closes
    expect(await a1.ended()).toBe(true);
    for (const s of [a2, a3, z1]) expect(await s.ended()).toBe(false);
    config.mcpListenStreamsPerPrincipal = 0;
    await closeAll([z1, a2, a3]);
  }, 60_000);

  it('past the per-owner cap a new stream closes that owner\'s oldest one, whichever agent holds it', async () => {
    config.mcpListenStreamsPerOwner = 3;
    const z1 = await listen('zeta'); await tick();
    const a1 = await listen('alpha'); await tick();
    const b1 = await listen('beta'); await tick();
    const g1 = await listen('gamma'); await tick();      // owner one at three
    const g2 = await listen('gamma');                    // past it: owner one's oldest (alpha's) closes
    expect(await a1.ended()).toBe(true);
    for (const s of [b1, g1, g2, z1]) expect(await s.ended()).toBe(false);
    config.mcpListenStreamsPerOwner = 0;
    await closeAll([z1, b1, g1, g2]);
  }, 60_000);

  it('past the node cap the owner holding the most streams loses its oldest one; another owner\'s older stream stays', async () => {
    config.mcpListenStreamsTotal = 4;
    const z1 = await listen('zeta'); await tick();       // owner two, the oldest of all
    const a1 = await listen('alpha'); await tick();
    const a2 = await listen('alpha'); await tick();
    const b1 = await listen('beta'); await tick();       // four open: the node cap
    const b2 = await listen('beta');                     // owner one now holds four of five
    expect(await a1.ended()).toBe(true);
    for (const s of [z1, a2, b1, b2]) expect(await s.ended()).toBe(false);
    config.mcpListenStreamsTotal = 0;
    await closeAll([z1, a2, b1, b2]);
  }, 60_000);

  it('0 is no limit: many streams of one agent all stay open', async () => {
    const streams: Stream[] = [];
    for (let i = 0; i < 6; i++) streams.push(await listen('alpha'));
    for (const s of streams) expect(await s.ended()).toBe(false);
    await closeAll(streams);
  }, 60_000);
});
