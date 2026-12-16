/**
 * @file test/unit/mcp-legacy-listen-credential.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A 2025-era MCP session's GET notification stream ends when the token that opened it is
 *   revoked or its session is ended, as the 2026-07-28 listen stream does (security review portion 21,
 *   coherence C1), on the real MCP router over in-memory SQLite. It asked nothing after it opened, so the
 *   stream heard the agent's change events until the idle sweep. The shared recheck
 *   (auth/socket-credential-watch.ts) runs here every 50 ms instead of 30 s; nothing else is changed.
 *
 *   - Its session signed out: the stream ends with `event: revoked`.
 *   - Its token revoked: the stream ends with `event: revoked`.
 *   - Kept: a stream whose token holds stays open over many rounds and hears a change event, and the
 *     session of an ended stream answers a request made with a token that holds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-legacy-listen-credential.test.ts
 * @version-history
 *   2026-12-16 — Initial (coherence C1, security review portion 21).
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
// The recheck every 50 ms, so a test waits a fraction of a second instead of 30 s.
vi.mock('../../src/auth/socket-credential-watch.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/auth/socket-credential-watch.js')>();
  return { ...real, watchSocketCredential: (opts: Parameters<typeof real.watchSocketCredential>[0]) => real.watchSocketCredential({ ...opts, intervalMs: 50 }) };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT, revokeToken } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { mcpRouter, emitToolListChanged } from '../../src/mcp/index.js';

const NODE_ID = 'aimeat-legacy-listen-test';
const OWNER = 'alice';
const GAII = `claude#${OWNER}@${NODE_ID}`;
const LEGACY = '2025-06-18';
const decoder = new TextDecoder();
let storage: Storage;
let server: http.Server;
let base = '';
let sessions = 0;
const opened: Array<{ cancel(): Promise<void> }> = [];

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
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await Promise.all(opened.map(s => s.cancel()));
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

/** An agent token on its own session row; answers the token and the session id. */
async function sessionToken(): Promise<{ token: string; sessionId: string }> {
  const sessionId = `llcred-${++sessions}`;
  const now = new Date();
  await storage.createSession({ sessionId, gaii: GAII, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3600_000).toISOString() });
  const token = await issueJWT({ sub: GAII, owner: OWNER, node: NODE_ID, roles: ['agent'], scopes: ['memory:read'] }, 3600, sessionId);
  return { token, sessionId };
}

const headers = (token: string, sid?: string): Record<string, string> => ({
  'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`,
  ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': LEGACY } : {}),
});

/** A 2025-era session: initialize, then notifications/initialized. Answers its id. */
async function openSession(token: string): Promise<string> {
  const init = await fetch(`${base}/v1/mcp`, {
    method: 'POST', headers: headers(token),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LEGACY, capabilities: {}, clientInfo: { name: 'legacy-listen', version: '1.0.0' } } }),
  });
  const sid = init.headers.get('mcp-session-id');
  await init.text();
  if (init.status !== 200 || !sid) throw new Error(`initialize answered ${init.status}`);
  const ack = await fetch(`${base}/v1/mcp`, { method: 'POST', headers: headers(token, sid), body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  await ack.text();
  return sid;
}

interface GetStream { readonly text: string; ended(ms: number): Promise<boolean>; cancel(): Promise<void> }

/** The session's GET notification stream. */
async function openGet(token: string, sid: string): Promise<GetStream> {
  const res = await fetch(`${base}/v1/mcp`, { method: 'GET', headers: { ...headers(token, sid), Accept: 'text/event-stream' } });
  if (res.status !== 200) throw new Error(`GET answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const reader = res.body!.getReader();
  let text = '';
  let done = false;
  let pending: ReturnType<typeof reader.read> | null = null;
  const s: GetStream = {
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

describe('a 2025-era session\'s GET stream and the token that opened it (coherence C1)', () => {
  it('ends with `event: revoked` when its session is signed out', async () => {
    const { token, sessionId } = await sessionToken();
    const s = await openGet(token, await openSession(token));
    expect(await s.ended(300)).toBe(false);
    await storage.revokeSession(sessionId);
    expect(await s.ended(2000)).toBe(true);
    expect(s.text).toContain('event: revoked');
  }, 30_000);

  it('ends with `event: revoked` when its token is revoked', async () => {
    const { token } = await sessionToken();
    const s = await openGet(token, await openSession(token));
    expect(await s.ended(300)).toBe(false);
    await revokeToken(token, Math.ceil(Date.now() / 1000) + 3600);
    expect(await s.ended(2000)).toBe(true);
    expect(s.text).toContain('event: revoked');
  }, 30_000);

  it('kept: a stream whose token holds stays open over many rounds and hears a change', async () => {
    const { token } = await sessionToken();
    const s = await openGet(token, await openSession(token));
    expect(await s.ended(600)).toBe(false);
    emitToolListChanged(GAII);
    expect(await s.ended(600)).toBe(false);
    expect(s.text).toContain('notifications/tools/list_changed');
    expect(s.text).not.toContain('event: revoked');
    await s.cancel();
  }, 30_000);

  it('kept: the session of an ended stream answers a request made with a token that holds', async () => {
    const first = await sessionToken();
    const sid = await openSession(first.token);
    const s = await openGet(first.token, sid);
    await storage.revokeSession(first.sessionId);
    expect(await s.ended(2000)).toBe(true);
    const fresh = await sessionToken();
    const r = await fetch(`${base}/v1/mcp`, { method: 'POST', headers: headers(fresh.token, sid), body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }) });
    const body = await r.text();
    expect(r.status).toBe(200);
    expect(body).toContain('"tools"');
  }, 30_000);
});
