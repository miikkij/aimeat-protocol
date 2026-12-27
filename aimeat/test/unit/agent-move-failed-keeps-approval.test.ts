/**
 * @file test/unit/agent-move-failed-keeps-approval.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A move or a migration pressed by a session on a personal access token that FAILS (the
 *   connector does not answer) gives no key, so the agent still runs on the key the person approved
 *   in person. Revoking the token leaves that key alone ("An approval the person gave in another way
 *   is not touched", openapi.yaml DELETE /v1/access/tokens/{id}).
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-move-failed-keeps-approval.test.ts
 * @version-history
 *   2026-12-13 — Initial: written by the change-prover run, red before move and migrate took the
 *     token's mark back on a failed press.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import express, { Router } from 'express';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/services/connector/registry.js', async (orig) => ({
  ...(await orig() as object),
  findConnector: async () => ({ id: 'laptop-2', name: 'laptop 2', online: true, agents: [], run_modes: ['resident', 'spawn'] }),
  setWanted: async () => undefined,
}));
vi.mock('../../src/services/agent/enrolment-offer.js', async (orig) => ({
  ...(await orig() as object),
  offerEnrolment: async () => ({
    ok: false, status: 502, code: 'ENROL_TIMEOUT',
    message: 'Your connector did not answer in time. The agents are here and unconnected; try again once it is responding.',
  }),
  enrolTarget: async () => 'connector#probe',
}));
vi.mock('../../src/services/node/connected-daemons.js', async (orig) => ({
  ...(await orig() as object),
  connectedDaemons: () => [{ installId: 'laptop-2', principals: ['connector#probe'] }],
}));
vi.mock('../../src/services/node/context.js', async (orig) => ({
  ...(await orig() as object),
  nodeContext: () => ({ tunnel: { isConnected: () => true, invokeOnPrincipal: async () => { throw Object.assign(new Error('timeout'), { code: 'ECOSYSTEM_TIMEOUT' }); } } }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { revokePatAndChildren } from '../../src/services/owner/access-token.js';
import { hashToken } from '../../src/services/owner/session.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { registerAgentMoveRoute } from '../../src/routes/agents-v2/move.js';
import { registerAgentV2MigrateRoutes } from '../../src/routes/agents-v2/migrate.js';

const SQLITE_PATH = `./test/.prover-move-${process.pid}.db`;
const NODE = 'prover-move-node';
let s: Storage;

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);

afterAll(async () => {
  await (s as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

/** An owner, a Full token of theirs, and a working agent keyed by the person's own approval. */
async function setup(prefix: string, agentName: string, v2: boolean) {
  const o = `${prefix}${randomUUID().slice(0, 8)}`;
  await s.createOwner({ name: o, displayName: o, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  const patId = randomUUID();
  await s.createPat({
    id: patId, tokenHash: hashToken('aimeat_pat_' + randomUUID()), label: 'probe', owner: o, scopes: [], grantOwner: true,
    grantOperator: false, readOwnerData: false, gaii: `${o}@${NODE}`, createdAt: new Date().toISOString(),
    expiresAt: null, lastUsedAt: null, revoked: false, parentId: null,
  });
  const gaii = `${agentName}#${o}@${NODE}`;
  const now = new Date().toISOString();
  const personKey = (await generateKeyPair()).publicKey;
  await s.createAgent({
    name: agentName, owner: o, gaii, displayName: agentName, capabilities: [], defaultScopes: ['*'], publicKey: personKey,
    trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now, mode: 'interactive', approvedByPat: null,
    ...(v2 ? { identityVersion: 2, enrolledAt: now, runMode: 'spawn' } : {}),
  } as never);
  return { o, patId, gaii, personKey };
}

async function serve(register: (r: Router, c: AimeatConfig, st: Storage) => void, o: string, patId: string) {
  const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = { sub: o, owner: o, roles: ['owner'], scopes: [], via: 'pat', pat: patId };
    next();
  });
  const router = Router();
  register(router, config, s);
  app.use(router);
  const server = app.listen(0);
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('a failed move pressed by a token session', () => {
  it('leaves the key the person approved in person working after the token is revoked', async () => {
    const { o, patId, gaii, personKey } = await setup('alice', 'worker', true);
    const { server, base } = await serve(registerAgentMoveRoute, o, patId);
    try {
      const moved = await fetch(`${base}/v1/agents/v2/agents/worker/move`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer stub' },
        body: JSON.stringify({ install_id: 'laptop-2' }),
      });
      const body = await moved.json();
      expect(moved.status, JSON.stringify(body)).toBe(502);
      expect((await s.getAgent(gaii))?.publicKey).toBe(personKey); // the move gave no key

      await revokePatAndChildren(s, patId, o);
      const revoked = await s.getAgent(gaii);
      expect({ publicKey: revoked?.publicKey, approvedByPat: revoked?.approvedByPat ?? null })
        .toEqual({ publicKey: personKey, approvedByPat: null });
    } finally {
      server.close();
    }
  });
});

describe('a failed migration pressed by a token session', () => {
  it('leaves the key the person approved in person working after the token is revoked', async () => {
    const { o, patId, gaii, personKey } = await setup('bob', 'helper', false);
    const { server, base } = await serve(registerAgentV2MigrateRoutes, o, patId);
    try {
      const res = await fetch(`${base}/v1/agents/v2/migrate`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer stub' },
        body: JSON.stringify({ agents: ['helper'] }),
      });
      const text = await res.text(); const body = text.slice(0, 1500);
      expect(res.status, JSON.stringify(body)).toBe(502);
      expect((await s.getAgent(gaii))?.publicKey).toBe(personKey); // "Nothing changed"

      await revokePatAndChildren(s, patId, o);
      const revoked = await s.getAgent(gaii);
      expect({ publicKey: revoked?.publicKey, approvedByPat: revoked?.approvedByPat ?? null })
        .toEqual({ publicKey: personKey, approvedByPat: null });
    } finally {
      server.close();
    }
  });
});
