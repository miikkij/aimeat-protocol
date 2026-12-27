/**
 * @file test/unit/connect-tunnel-recheck-one-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node with one process (the default), a credential that ends without telling the
 *   connect tunnel still closes the agent's tunnel socket within HELD_IDENTITY_RECHECK_MS
 *   (services/connect-tunnel/recheck.ts; decision 2026-12-17, F-16a2f031d7). The ends that call no
 *   tunnel hook: a session ended by its id (DELETE /v1/auth/sessions/:id calls storage.revokeSession),
 *   an MCP OAuth grant ended (its token family revoked), and an ecosystem app deleted or connected
 *   again with a new key. Real credential checks over in-memory SQLite; the round runs every 50 ms
 *   here instead of 30 s, nothing else is changed.
 *
 *   - Each end: the socket is told `auth_revoked` and detached, and a later delivery is not pushed.
 *   - Kept: a credential that holds keeps its socket and its deliveries over many rounds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connect-tunnel-recheck-one-process.test.ts
 * @version-history
 *   2026-12-17 — Initial (decision-the-connector-tunnel-rechecks-held-credentials-on-every-node).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});
// The round every 50 ms, so a test waits a fraction of a second instead of 30 s.
vi.mock('../../src/services/connect-tunnel/recheck.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/connect-tunnel/recheck.js')>();
  return { ...real, HELD_IDENTITY_RECHECK_MS: 50 };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT, revokeTokenFamily, verifyJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { ConnectTunnelManager } from '../../src/services/connect-tunnel/manager.js';
import { emitRemote } from '../../src/services/event-bus.js';

const NODE_ID = 'aimeat-tunnel-recheck-test';
const OWNER = 'alice';
const GAII = `helper#${OWNER}@${NODE_ID}`;
const GEAI = `eco:radio#${OWNER}@${NODE_ID}`;
let storage: Storage;
let config: AimeatConfig;
let sessions = 0;

class FakeWs extends EventEmitter {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

const earlier = () => new Date(Date.now() - 60_000).toISOString();

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  // One process per node: nodeProcesses is left at its default.
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', port: 0,
    connectTunnelHeartbeatIntervalMs: 10_000, connectTunnelOfflineThresholdMs: 1_000_000_000,
  };
  delete (config as Partial<AimeatConfig>).nodeProcesses;
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  const past = earlier();
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: keys.publicKey, roles: ['owner'], createdAt: past } as never);
  await storage.createGHII({ username: OWNER, nodeId: NODE_ID, ghii: `${OWNER}@${NODE_ID}`, displayName: OWNER, ownerName: OWNER, totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
  await storage.createAgent({ name: 'helper', owner: OWNER, gaii: GAII, publicKey: keys.publicKey, trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: past, lastSeen: past } as never);
}, 60_000);

const managers: ConnectTunnelManager[] = [];
afterEach(async () => { while (managers.length) await managers.pop()!.shutdown(); });

/** An agent token on its own session row; answers the token and the session id. */
async function agentToken(extra: Record<string, unknown> = {}): Promise<{ token: string; sessionId: string }> {
  const sessionId = `trc-${++sessions}`;
  const now = new Date();
  await storage.createSession({ sessionId, gaii: GAII, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  const token = await issueJWT({ sub: GAII, owner: OWNER, node: NODE_ID, roles: ['agent'], scopes: ['*'], ...extra }, 3600, sessionId);
  return { token, sessionId };
}

async function makeEcoApp(): Promise<void> {
  await storage.createEcosystemApp({
    app: 'radio', owner: OWNER, geai: GEAI, publicKey: 'pk-1', scopes: ['memory:read'], status: 'active', morselBalance: 0,
    createdAt: earlier(), updatedAt: earlier(), lastSeen: earlier(),
  } as never);
}

/** A one-process manager holding one socket for `token`. */
async function hold(token: string) {
  const identity = await verifyJWT(token);
  if (!identity) throw new Error('the test token did not verify');
  const mgr = new ConnectTunnelManager(config, storage);
  managers.push(mgr);
  mgr.startHeartbeatMonitor();
  const ws = new FakeWs();
  mgr.handleConnection(ws as never, identity, token);
  const frames = (t: string) => ws.sent.filter(f => f.type === t);
  return { mgr, ws, frames, principal: identity.sub };
}

let n = 0;
const deliver = (target: string) => {
  const id = `t-${++n}`;
  emitRemote('delivery', { target, kind: 'task_assigned', id, payload: { id, title: 'secret task' }, timestamp: Date.now() });
  return id;
};

/** Wait until the socket is told auth_revoked, or `ms` passes; answers whether it was told. */
async function revokedWithin(h: Awaited<ReturnType<typeof hold>>, ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (h.frames('auth_revoked').length > 0) return true;
    await new Promise(r => setTimeout(r, 20));
  }
  return h.frames('auth_revoked').length > 0;
}

/** What the socket saw after its credential ended: told, detached, and no later delivery pushed. */
const CLOSED = { told: true, connected: false, pushedAfter: 0 };
async function afterEnd(h: Awaited<ReturnType<typeof hold>>): Promise<typeof CLOSED> {
  const told = await revokedWithin(h, 2000);
  const connected = h.mgr.isConnected(h.principal);
  const before = h.frames('deliver').length;
  deliver(h.principal);
  return { told, connected, pushedAfter: h.frames('deliver').length - before };
}

describe('one process per node: a credential ended without a tunnel event closes the socket', () => {
  it('a session ended by its id (DELETE /v1/auth/sessions/:id)', async () => {
    const { token, sessionId } = await agentToken();
    const h = await hold(token);
    const id = deliver(GAII);
    expect(h.frames('deliver').map(f => f.id)).toContain(id);
    await storage.revokeSession(sessionId);
    expect(await afterEnd(h)).toEqual(CLOSED);
  }, 30_000);

  it('an MCP OAuth grant ended', async () => {
    const { token } = await agentToken({ mcp_grant: 'mcpg-tunnel-recheck' });
    const h = await hold(token);
    await revokeTokenFamily('mcpg-tunnel-recheck', Math.ceil(Date.now() / 1000) + 3600);
    expect(await afterEnd(h)).toEqual(CLOSED);
  }, 30_000);

  it('an ecosystem app deleted', async () => {
    await makeEcoApp();
    const token = await issueJWT({ sub: GEAI, owner: OWNER, node: NODE_ID, roles: ['ecosystem'], scopes: ['memory:read'] }, 3600);
    const h = await hold(token);
    await storage.deleteEcosystemApp(GEAI);
    expect(await afterEnd(h)).toEqual(CLOSED);
  }, 30_000);

  it('an ecosystem app connected again with a new key: the older token is not its credential', async () => {
    await makeEcoApp();
    const token = await issueJWT({ sub: GEAI, owner: OWNER, node: NODE_ID, roles: ['ecosystem'], scopes: ['memory:read'] }, 3600);
    const h = await hold(token);
    await storage.deleteEcosystemApp(GEAI);
    const later = new Date(Date.now() + 5_000).toISOString();
    await storage.createEcosystemApp({
      app: 'radio', owner: OWNER, geai: GEAI, publicKey: 'pk-2', scopes: ['memory:read'], status: 'active', morselBalance: 0,
      createdAt: later, updatedAt: later, lastSeen: later,
    } as never);
    expect(await afterEnd(h)).toEqual(CLOSED);
    await storage.deleteEcosystemApp(GEAI);
  }, 30_000);
});

describe('the use that stays as it was', () => {
  it('a credential that holds keeps its socket and its deliveries over many rounds', async () => {
    const { token } = await agentToken();
    const h = await hold(token);
    expect(await revokedWithin(h, 600)).toBe(false);
    expect(h.mgr.isConnected(GAII)).toBe(true);
    const id = deliver(GAII);
    expect(h.frames('deliver').map(f => f.id)).toContain(id);
  }, 30_000);
});
