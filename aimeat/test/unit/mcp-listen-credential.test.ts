/**
 * @file test/unit/mcp-listen-credential.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An open MCP 2026-07-28 listen stream ends when the token that opened it is revoked or
 *   expires (F-8f9b67d260), on the real MCP router over in-memory SQLite. The SDK keeps a listen stream
 *   open with no bound of its own, and the stream was closed only by an agent delete, a key rotation or
 *   the caps, so after the owner signed the agent out, or its token ran out, the stream went on hearing
 *   the agent's change events. The shared recheck (auth/socket-credential-watch.ts) runs here every
 *   50 ms instead of 30 s; nothing else is changed.
 *
 *   - Its session signed out: the stream ends with `event: revoked`.
 *   - Its MCP OAuth grant ended (the refresh token revoked): the stream ends with `event: revoked`.
 *   - Its token past its expiry: the stream ends with `event: expired`.
 *   - Kept: a stream whose token holds stays open over many rounds, and hears a change event.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mcp-listen-credential.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-8f9b67d260).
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
import { initNodeKeys, initRevocationStorage, issueJWT, revokeTokenFamily } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { mcpRouter, emitToolListChanged } from '../../src/mcp/index.js';
import { openListenStream, type ListenStream } from '../helpers/mcp-listen.js';

const NODE_ID = 'aimeat-listen-credential-test';
const OWNER = 'alice';
const GAII = `claude#${OWNER}@${NODE_ID}`;
let storage: Storage;
let server: http.Server;
let base = '';
let sessions = 0;
const opened: Array<{ cancel(): Promise<void> }> = [];

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    mcpListenStreamsPerPrincipal: 0, mcpListenStreamsPerOwner: 0, mcpListenStreamsTotal: 0,
  };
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
async function sessionToken(ttl = 3600, extra: Record<string, unknown> = {}): Promise<{ token: string; sessionId: string }> {
  const sessionId = `lcred-${++sessions}`;
  const now = new Date();
  await storage.createSession({ sessionId, gaii: GAII, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + ttl * 1000).toISOString() });
  const token = await issueJWT({ sub: GAII, owner: OWNER, node: NODE_ID, roles: ['agent'], scopes: ['memory:read'], ...extra }, ttl, sessionId);
  return { token, sessionId };
}

/** Open one listen stream on this test's node (helpers/mcp-listen.ts), closed after the suite. */
async function listen(token: string): Promise<ListenStream> {
  const stream = await openListenStream(base, token);
  opened.push(stream);
  return stream;
}

describe('an open listen stream and the token that opened it (F-8f9b67d260)', () => {
  it('ends with `event: revoked` when its session is signed out', async () => {
    const { token, sessionId } = await sessionToken();
    const s = await listen(token);
    expect(await s.ended(200)).toBe(false);
    await storage.revokeSession(sessionId);
    expect(await s.ended(2000)).toBe(true);
    expect(s.text).toContain('event: revoked');
  }, 30_000);

  it('ends with `event: revoked` when its MCP OAuth grant is ended', async () => {
    const { token } = await sessionToken(3600, { mcp_grant: 'mcpg-listen-test' });
    const s = await listen(token);
    expect(await s.ended(200)).toBe(false);
    await revokeTokenFamily('mcpg-listen-test', Math.ceil(Date.now() / 1000) + 3600);
    expect(await s.ended(2000)).toBe(true);
    expect(s.text).toContain('event: revoked');
  }, 30_000);

  it('ends with `event: expired` when its token passes its expiry', async () => {
    const { token } = await sessionToken(2);
    const s = await listen(token);
    expect(await s.ended(4000)).toBe(true);
    expect(s.text).toContain('event: expired');
  }, 30_000);

  it('kept: a stream whose token holds stays open over many rounds and hears a change', async () => {
    const { token } = await sessionToken();
    const s = await listen(token);
    expect(await s.ended(600)).toBe(false);
    emitToolListChanged(GAII);
    expect(await s.ended(600)).toBe(false);
    expect(s.text).toContain('notifications/tools/list_changed');
    expect(s.text).not.toContain('event: revoked');
    await s.cancel();
  }, 30_000);
});
