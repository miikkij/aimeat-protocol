/**
 * @file test/unit/pat-revoke-cascade-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A token minted by a session on a CHILD token while the person revokes the grandparent
 *   ends with it. DELETE /v1/access/tokens/:id revokes a token's children at any depth; the mint
 *   re-reads only its direct parent, so at depth 2 a mint that ends between the walk's list read and
 *   the child's revoke saw the child live. The walk now reads the list again until no new child shows.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pat-revoke-cascade-race.test.ts
 * @version-history
 *   2026-12-13 — Initial: written by the change-prover run of security review M3, red on both
 *     providers before revokeChildrenOf read the list again.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { accessTokensRouter } from '../../src/routes/access-tokens.js';
import { revokePatAndChildren, resolvePat } from '../../src/services/owner/access-token.js';
import { hashToken } from '../../src/services/owner/session.js';

requirePostgresWhenAsked('prove-pat-revoke-cascade-race');

const SQLITE_PATH = `./test/.prove-pat-race-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'prove-pat-race-node';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

async function pat(s: Storage, owner: string, parentId: string | null): Promise<{ id: string; raw: string }> {
  const id = randomUUID();
  const raw = 'aimeat_pat_' + randomUUID().replace(/-/g, '');
  await s.createPat({
    id, tokenHash: hashToken(raw), label: 'probe', owner, scopes: [], grantOwner: true, grantOperator: false,
    readOwnerData: false, gaii: `${owner}@${NODE}`, createdAt: new Date().toISOString(), expiresAt: null,
    lastUsedAt: null, revoked: false, parentId,
  });
  return { id, raw };
}

describe.each(['sqlite', 'postgres-kysely'])('%s', (backend) => {
  it('a token minted under a child token while the grandparent is revoked ends with it', async () => {
    const prov = provs.find(p => p.name === backend);
    if (!prov) return;
    const s = prov.storage;
    const owner = `alice${randomUUID().slice(0, 8)}`;
    await s.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
    const a = await pat(s, owner, null);
    const b = await pat(s, owner, a.id);

    // The revoke walk pauses at its revokePat of B, after it read the owner's live tokens.
    let reached!: () => void;
    const atB = new Promise<void>(r => { reached = r; });
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const slow = new Proxy(s, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (prop === 'revokePat') {
          return async (id: string, o: string) => {
            if (id === b.id) { reached(); await gate; }
            return (v as Storage['revokePat']).call(target, id, o);
          };
        }
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Storage;

    // A session that runs on B, minting through the real route.
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { auth: unknown }).auth = {
        sub: owner, owner, roles: ['owner'], scopes: [], via: 'pat', pat: b.id,
      };
      next();
    });
    app.use(accessTokensRouter({ nodeId: NODE, maxAgentScopes: ['*'] } as unknown as AimeatConfig, slow));
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;

    try {
      const revoke = revokePatAndChildren(slow, a.id, owner);
      await atB;
      const res = await fetch(`http://127.0.0.1:${port}/v1/access/tokens`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label: 'minted-under-b', grant_owner: true }),
      });
      const body = await res.json() as { data?: { id: string; token: string } };
      release();
      expect(await revoke).toBe(true);

      // The person revoked A: A and B are gone.
      expect((await s.getPatById(a.id))?.revoked).toBe(true);
      expect((await s.getPatById(b.id))?.revoked).toBe(true);
      // The mint answered 201, so C exists; it must be revoked with A ("at any depth").
      expect(res.status).toBe(201);
      const c = await s.getPatById(body.data!.id);
      expect(c?.parentId).toBe(b.id);
      const stillWorks = (await resolvePat(s, body.data!.token)) !== null;
      expect({ revoked: c?.revoked, stillWorks }).toEqual({ revoked: true, stillWorks: false });
    } finally {
      release();
      server.close();
    }
  });
});
