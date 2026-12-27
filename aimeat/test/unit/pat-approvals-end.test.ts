/**
 * @file test/unit/pat-approvals-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session on a personal access token approved ends when the token is revoked
 *   (services/owner/pat-approvals.ts). On each provider: revoking a token and its child ends the agent, the
 *   app grant and the ecosystem app marked with either token, keeps their records, and leaves the
 *   approvals the person gave in another way alone; an MCP client's refresh token the token's session
 *   consented to is deleted and the person's own stays. And the race: a revoke whose pass over the
 *   approvals ran before an ecosystem app approval was marked is caught by the approval route's
 *   re-read of its token, which answers 401 and stops what it gave.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pat-approvals-end.test.ts
 * @version-history
 *   2026-12-13 — Initial (security review M3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { revokePatAndChildren } from '../../src/services/owner/access-token.js';
import { hashToken } from '../../src/services/owner/session.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import type { Scheduler } from '../../src/services/scheduler.js';

requirePostgresWhenAsked('pat-approvals-end');

const SQLITE_PATH = `./test/.pat-approvals-end-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'pat-approvals-node';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

async function owner(s: Storage): Promise<string> {
  const name = `alice${randomUUID().slice(0, 8)}`;
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  return name;
}

async function pat(s: Storage, o: string, parentId: string | null): Promise<string> {
  const id = randomUUID();
  await s.createPat({
    id, tokenHash: hashToken('aimeat_pat_' + randomUUID()), label: 'probe', owner: o, scopes: [], grantOwner: true,
    grantOperator: false, readOwnerData: false, gaii: `${o}@${NODE}`, createdAt: new Date().toISOString(),
    expiresAt: null, lastUsedAt: null, revoked: false, parentId,
  });
  return id;
}

async function agent(s: Storage, o: string, name: string, approvedByPat: string | null): Promise<string> {
  const gaii = `${name}#${o}@${NODE}`;
  const now = new Date().toISOString();
  await s.createAgent({
    name, owner: o, gaii, displayName: name, capabilities: [], defaultScopes: ['*'], publicKey: 'agent-key',
    trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now, mode: 'interactive', approvedByPat,
  } as never);
  const sessionId = randomUUID();
  await s.createSession({ sessionId, gaii, owner: o, issuedAt: now, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  sessionOf.set(gaii, sessionId);
  return gaii;
}
const sessionOf = new Map<string, string>();

async function grant(s: Storage, o: string, app: string, approvedByPat: string | null): Promise<string> {
  const grantId = `appgrant-${randomUUID()}`;
  const now = new Date().toISOString();
  await s.createAppGrant({
    grantId, app: `${o}/${app}`, appName: app, appOrigin: 'http://localhost', owner: o, gaii: `${o}@${NODE}`,
    scopes: ['memory:read'], refreshTokenHash: randomUUID(), createdAt: now, lastUsedAt: now, revoked: false, approvedByPat,
  });
  return grantId;
}

async function eco(s: Storage, o: string, app: string, approvedByPat: string | null): Promise<string> {
  const geai = `eco:${app}#${o}@${NODE}`;
  const now = new Date().toISOString();
  await s.createEcosystemApp({
    app, owner: o, geai, publicKey: 'eco-key', scopes: ['memory:read'], status: 'active', morselBalance: 0,
    createdAt: now, lastSeen: now, approvedByPat,
  });
  return geai;
}

describe.each(['sqlite', 'postgres-kysely'])('%s', (backend) => {
  it('revoking a token ends what its session and its child\'s session approved, and keeps the records', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const o = await owner(s);
    const a = await pat(s, o, null);
    const b = await pat(s, o, a);
    const agentA = await agent(s, o, 'byroot', a);
    const agentB = await agent(s, o, 'bychild', b);
    const agentOwn = await agent(s, o, 'inperson', null);
    const grantB = await grant(s, o, 'tokenapp.html', b);
    const grantOwn = await grant(s, o, 'ownapp.html', null);
    const ecoA = await eco(s, o, 'tokeneco', a);
    const ecoOwn = await eco(s, o, 'owneco', null);
    const refresh = (approvedByPat: string | null) => ({
      tokenHash: randomUUID(), clientId: 'client', gaii: agentOwn, owner: o, roles: ['agent'],
      createdAt: new Date().toISOString(), approvedByPat,
    });
    const mcpByToken = refresh(b);
    const mcpOwn = refresh(null);
    await s.createOAuthRefreshToken(mcpByToken);
    await s.createOAuthRefreshToken(mcpOwn);

    expect(await revokePatAndChildren(s, a, o)).toBe(true);

    expect(await s.getOAuthRefreshToken(mcpByToken.tokenHash)).toBeNull();
    expect((await s.getOAuthRefreshToken(mcpOwn.tokenHash))?.gaii).toBe(agentOwn);

    for (const g of [agentA, agentB]) {
      const rec = await s.getAgent(g);
      expect(rec?.publicKey).not.toBe('agent-key');
      expect(rec?.credentialsValidAfter).toBeTruthy();
      expect(rec?.approvedByPat).toBeTruthy();
      expect(await s.isSessionRevoked(sessionOf.get(g)!)).toBe(true);
    }
    expect(await s.isSessionRevoked(sessionOf.get(agentOwn)!)).toBe(false);
    const own = await s.getAgent(agentOwn);
    expect({ key: own?.publicKey, after: own?.credentialsValidAfter ?? null }).toEqual({ key: 'agent-key', after: null });
    expect((await s.getAppGrant(grantB))?.revoked).toBe(true);
    expect((await s.getAppGrant(grantB))?.refreshTokenHash).toBeNull();
    expect((await s.getAppGrant(grantOwn))?.revoked).toBe(false);
    expect((await s.getEcosystemApp(ecoA))?.status).toBe('revoked');
    expect((await s.getEcosystemApp(ecoOwn))?.status).toBe('active');
  });
});

describe('an ecosystem app approval written after the revoke read the approvals', () => {
  it('answers 401 and stops what it gave', async () => {
    const s = provs.find(p => p.name === 'sqlite')!.storage;
    const o = await owner(s);
    const a = await pat(s, o, null);
    const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;

    // The revoke lands while the approval writes its last row: as if its pass over the approvals ran
    // before this app was marked, so only the route's own re-read of its token can catch it.
    const racing = new Proxy(s, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'updateEcoAuth') {
          return async (deviceCode: string, updates: Record<string, unknown>) => {
            if (updates.status === 'approved') await target.revokePat(a, o);
            return (v as Storage['updateEcoAuth']).call(target, deviceCode, updates as never);
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.headers.authorization) {
        (req as unknown as { auth: unknown }).auth = { sub: o, owner: o, roles: ['owner'], scopes: [], via: 'pat', pat: a };
      }
      next();
    });
    app.use(ecosystemAppsRouter(config, racing, null as unknown as Scheduler));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const keys = await generateKeyPair();
      const hello = await fetch(`${base}/v1/ecosystem-apps/hello`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ owner: o, app: 'racer', public_key: keys.publicKey, scopes: ['memory:read'] }),
      });
      expect(hello.status).toBe(200);
      const code = ((await hello.json()) as { data: { user_code: string } }).data.user_code;
      const approve = await fetch(`${base}/v1/ecosystem-apps/${code}/approve`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer stub' },
        body: JSON.stringify({ action: 'approve' }),
      });
      expect(approve.status).toBe(401);
      const rec = await s.getEcosystemApp(`eco:racer#${o}@${NODE}`);
      expect({ status: rec?.status, approvedByPat: rec?.approvedByPat }).toEqual({ status: 'revoked', approvedByPat: a });
    } finally {
      server.close();
    }
  });
});
