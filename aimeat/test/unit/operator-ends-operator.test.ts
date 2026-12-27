/**
 * @file test/unit/operator-ends-operator.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node keeps an active operator when one operator takes the role from another while
 *   that one deactivates or erases the first. On every backend the run has a database for.
 *   The usage cases: with a third operator both acts are done, and the only operator can erase their own
 *   account.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-ends-operator.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-24 — The operator who erases their own account gives their password.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, change-prover round 1b).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { adminRouter } from '../../src/routes/admin.js';
import { ownersRouter } from '../../src/routes/owners.js';
import { adminMonitoringRouter } from '../../src/routes/admin/monitoring.js';
import { activeOperators } from '../../src/services/operators.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';

requirePostgresWhenAsked('operator-ends-operator');

const N = 'prover45b-node';
const AT = '2026-01-01T00:00:00.000Z';
const FILE = `./test/.prover45b-op-${process.pid}.db`;
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40319' } as AimeatConfig;
const provs: Array<{ name: string; s: Storage; url: string; server: Server }> = [];

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const stores: Array<[string, Storage]> = [['sqlite', await createStorage({ provider: 'sqlite', sqlitePath: FILE })]];
  if (process.env.DATABASE_URL) stores.push(['postgres-kysely', await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL })]);
  for (const [name, s] of stores) {
    const app = express();
    app.use(express.json());
    app.use(ownersRouter(config, s));
    app.use(adminMonitoringRouter(config, s, new Map()));
    app.use(adminRouter(config, s));
    const server = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    provs.push({ name, s, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  }
}, 60_000);
afterAll(async () => {
  for (const p of provs) {
    p.server.closeAllConnections();
    await new Promise<void>(r => p.server.close(() => r()));
    await (p.s as unknown as { close?: () => unknown }).close?.();
  }
  for (const x of ['', '-wal', '-shm']) rmSync(FILE + x, { force: true });
});

const send = async (url: string, method: string, as: string, body?: unknown) => {
  const token = await issueJWT({ sub: as, owner: as, node: N, roles: ['owner', 'operator'] } as never, 600);
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() as { error?: { code: string } } };
};

async function twoOperators(s: Storage, tag: string): Promise<[string, string]> {
  // Nobody else on this database holds the role while the two act.
  for (const o of await s.listOwners()) if (o.roles.includes('operator')) await s.updateOwner(o.name, { roles: ['owner'] });
  const names = [`alice${tag}`, `bob${tag}`] as [string, string];
  for (const name of names) {
    await s.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner', 'operator'], createdAt: AT });
    await s.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance: 0, createdAt: AT, updatedAt: AT } as never);
  }
  return names;
}
const tag = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

describe('two operators end each other at once', () => {
  it('usage: an operator with another one left is deactivated and erased, and the only one erases themselves', async () => {
    for (const p of provs) {
      initSessionAuth(p.s, config);
      const [alice, bob] = await twoOperators(p.s, tag());
      expect((await send(`${p.url}/v1/admin/owners/${bob}/disable`, 'POST', alice, {})).status, p.name).toBe(200);
      expect((await send(`${p.url}/v1/admin/owners/${bob}`, 'DELETE', alice)).status, p.name).toBe(200);
      expect(activeOperators(await p.s.listOwners()).map(o => o.name)).toEqual([alice]);
      // One's own account asks for the password (services/owner/erasure-confirmation.ts).
      await p.s.updateGHII(`${alice}@${N}`, { passwordHash: await hashPassword('Alice-password-1') });
      expect((await send(`${p.url}/v1/owners/${alice}`, 'DELETE', alice, { password: 'Alice-password-1' })).status, p.name).toBe(200);
      expect(await p.s.getOwner(alice)).toBeNull();
    }
  }, 60_000);

  for (const [what, act] of [
    ['deactivates', (url: string, target: string, as: string) => send(`${url}/v1/admin/owners/${target}/disable`, 'POST', as, {})],
    ['erases', (url: string, target: string, as: string) => send(`${url}/v1/owners/${target}`, 'DELETE', as)],
  ] as const) {
    it(`one revokes the role while the other ${what} them: an active operator stays`, async () => {
      const seen: Record<string, unknown> = {};
      for (const p of provs) {
        initSessionAuth(p.s, config); // the role is read live, as on a running node
        for (let round = 0; round < 15; round++) {
        const [alice, bob] = await twoOperators(p.s, tag());
        const [revoked, ended] = await Promise.all([
          send(`${p.url}/v1/admin/roles/revoke`, 'POST', bob, { owner: alice, role: 'operator' }),
          act(p.url, bob, alice),
        ]);
        seen[p.name] = { revoke: revoked.status, end: ended.status, active: activeOperators(await p.s.listOwners()).length, round };
        if ((seen[p.name] as { active: number }).active === 0) break;
        }
      }
      for (const [name, r] of Object.entries(seen)) expect((r as { active: number }).active, `${name}: ${JSON.stringify(r)}`).toBeGreaterThan(0);
    }, 120_000);

    it(`control: one after the other, the second is refused (${what})`, async () => {
      for (const p of provs) {
        initSessionAuth(p.s, config); // the role is read live, as on a running node
        const [alice, bob] = await twoOperators(p.s, tag());
        expect((await send(`${p.url}/v1/admin/roles/revoke`, 'POST', bob, { owner: alice, role: 'operator' })).status).toBe(200);
        expect((await act(p.url, bob, alice)).status, p.name).toBeGreaterThanOrEqual(401);
        expect(activeOperators(await p.s.listOwners()).map(o => o.name)).toEqual([bob]);
      }
    }, 60_000);
  }
});
