/**
 * @file test/unit/storage-conformance-app-moves.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppMoveRepository (storage/types/app-moves.ts) on both providers: an app's stable id
 *   moves to another owner, the custody mark is set, listed and cleared, a former name is kept and read
 *   back, and the people registered to an app and its own domains are re-keyed (zero rows when there are
 *   none). Each case runs on every configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-app-moves.test.ts
 * @version-history
 *   2026-12-08 — Initial (app space phase 3: the new repository needs a two-provider case).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-app-moves-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage, p: string) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage, `${RUN}${name.slice(0, 2)}`);
  return out;
}

function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

describe('AppMoveRepository on both providers', () => {
  it('moves the stable id, marks and clears custody, keeps a former name, and re-keys parties and domains', async () => {
    const r = await onEach(async (s, p) => {
      const appId = `app_01a0${p.padEnd(4, '0').slice(0, 4)}-0000-7000-8000-${p.padEnd(12, '0').slice(0, 12)}`;
      const from = { ownerGhii: `alice${p}@n`, ownerName: `alice${p}` };
      const to = { ownerGhii: `bob${p}@n`, ownerName: `bob${p}` };
      await s.ensureAppIdentity({ appId, ownerGhii: from.ownerGhii, ownerName: from.ownerName, filename: 'game.html', createdAt: '2026-12-08T10:00:00.000Z' });
      const moved = await s.moveAppOwnership({ ownerGhii: from.ownerGhii, filename: 'game.html' }, to);
      const after = await s.getAppIdentity(appId);
      const marked = await s.setAppCustody(appId, 'operator');
      const listed = (await s.listAppsInCustody({ limit: 200 })).some(a => a.appId === appId);
      const custody = (await s.getAppIdentity(appId))?.custody ?? null;
      await s.setAppCustody(appId, null);
      const cleared = (await s.getAppIdentity(appId))?.custody ?? null;
      await s.addAppFormerName({ appId, ownerGhii: from.ownerGhii, ownerName: from.ownerName, filename: 'game.html', movedAt: '2026-12-08T11:00:00.000Z' });
      await s.addAppFormerName({ appId, ownerGhii: from.ownerGhii, ownerName: from.ownerName, filename: 'game.html', movedAt: '2026-12-08T11:00:00.000Z' });
      const former = await s.listAppFormerNames(appId);
      const parties = await s.moveAppParties(`${from.ownerName}/game.html`, `${to.ownerName}/game.html`, to.ownerGhii);
      const domains = await s.moveAppDomains(`${from.ownerName}/game.html`, `${to.ownerName}/game.html`, to.ownerGhii);
      const erased = await s.deleteAppFormerNamesOf(from.ownerGhii);
      const left = (await s.listAppFormerNames(appId)).length;
      return {
        identity: moved.identity, versions: moved.versions, owner: after?.ownerName === to.ownerName && after?.ownerGhii === to.ownerGhii,
        marked, listed, custody, cleared, former: former.map(f => [f.ownerName === from.ownerName, f.filename, f.movedAt]), parties, domains, erased, left,
      };
    });
    expect(same(r)).toEqual({
      identity: true, versions: 0, owner: true, marked: true, listed: true, custody: 'operator', cleared: null,
      former: [[true, 'game.html', '2026-12-08T11:00:00.000Z']], parties: { parties: 0, data: 0 }, domains: 0, erased: 1, left: 0,
    });
  });
});
