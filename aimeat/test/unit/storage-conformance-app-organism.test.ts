/**
 * @file test/unit/storage-conformance-app-organism.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppOrganismRepository (storage/types/app-organism.ts) and the custody and grant methods
 *   an organism's app uses, on both providers: an app is bound to an organism, listed under it, read
 *   by its owner's bare name and unbound; an organism's app counts in the organism's sum and not in its
 *   owner's; custody 'organism' is listed apart from 'operator'; a live grant is re-keyed to the app's
 *   new name and a revoked one is not. Each case runs on every configured provider and, where both run,
 *   requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-app-organism.test.ts
 * @version-history
 *   2026-12-24 — The conditional write of a grant's words, with the fields that change beside them.
 *   2026-12-09 — The organism's sum counts the key under `appspace.` and not one outside it (app space phase 5).
 *   2026-12-08 — Initial (app space phase 3b: the new repository needs a two-provider case).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-app-organism-${process.pid}.db`;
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

const idOf = (p: string, n: string) => `app_01a0${p.padEnd(4, '0').slice(0, 4)}-0000-7000-8000-${(p + n).padEnd(12, '0').slice(-12)}`;

describe('AppOrganismRepository on both providers', () => {
  it('binds, lists, reads by name, sums apart from the owner, lists custody by kind and unbinds', async () => {
    const r = await onEach(async (s, p) => {
      const appId = idOf(p, 'a');
      const other = idOf(p, 'b');
      const org = `org-${p}`;
      const owner = { ownerGhii: `alice${p}@n`, ownerName: `alice${p}` };
      await s.ensureAppIdentity({ appId, ...owner, filename: 'team.html', createdAt: '2026-12-08T10:00:00.000Z' });
      await s.ensureAppIdentity({ appId: other, ...owner, filename: 'own.html', createdAt: '2026-12-08T10:00:00.000Z' });
      const bound = await s.setAppOrganism(appId, org);
      const missing = await s.setAppOrganism(idOf(p, 'z'), org);
      const listed = (await s.listAppsOfOrganism(org, { limit: 200 })).map(a => [a.appId === appId, a.organismId === org]);
      const byName = (await s.getAppIdentityByName(owner.ownerName, 'team.html'))?.organismId ?? null;
      const now = new Date().toISOString();
      await s.setMemory({ key: 'appspace.level.one', ownerGaii: `app:${appId}`, value: { x: 'y'.repeat(100) }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
      // A key outside the space's prefix is not the space's own and counts in no sum (app space phase 5).
      await s.setMemory({ key: 'level.outside', ownerGaii: `app:${appId}`, value: { x: 'y'.repeat(100) }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
      const orgSum = await s.sumAppSpaceUsageOfOrganism(org);
      const ownerSum = await s.sumAppSpaceUsageOfOwner(owner.ownerGhii);
      await s.setAppCustody(appId, 'organism');
      await s.setAppCustody(other, 'operator');
      const organismCustody = (await s.listAppsInCustody({ limit: 200, custody: 'organism' })).filter(a => a.appId === appId || a.appId === other).map(a => a.appId === appId);
      const operatorCustody = (await s.listAppsInCustody({ limit: 200, custody: 'operator' })).filter(a => a.appId === appId || a.appId === other).map(a => a.appId === other);
      const anyCustody = (await s.listAppsInCustody({ limit: 200 })).filter(a => a.appId === appId || a.appId === other).length;
      await s.setAppCustody(appId, null);
      await s.setAppCustody(other, null);
      const unbound = await s.setAppOrganism(appId, null);
      const after = (await s.getAppIdentity(appId))?.organismId ?? null;
      const empty = (await s.listAppsOfOrganism(org, { limit: 200 })).length;
      return {
        bound, missing, listed, byName: byName === org, orgHolds: orgSum.bytes > 0 && orgSum.keys === 1, ownerHolds: ownerSum.keys,
        organismCustody, operatorCustody, anyCustody, unbound, after, empty,
      };
    });
    expect(same(r)).toEqual({
      bound: true, missing: false, listed: [[true, true]], byName: true, orgHolds: true, ownerHolds: 0,
      organismCustody: [true], operatorCustody: [true], anyCustody: 2, unbound: true, after: null, empty: 0,
    });
  });

  it('re-keys the live grants of an app to its new name and leaves a revoked one', async () => {
    const r = await onEach(async (s, p) => {
      const now = new Date().toISOString();
      const grant = (id: string, owner: string) => ({
        grantId: `appgrant-org-${p}-${id}`, app: `Alice${p}/team.html`, appName: 'Team', appOrigin: 'https://x.example', owner,
        gaii: `${owner}@n`, scopes: ['memory:read'], refreshTokenHash: `h-${p}-${id}`, createdAt: now, lastUsedAt: null, revoked: false,
      });
      await s.createAppGrant(grant('live', `carol${p}`));
      await s.createAppGrant(grant('gone', `dave${p}`));
      await s.updateAppGrant(`appgrant-org-${p}-gone`, { revoked: true });
      const moved = await s.moveAppGrantsForApp(`alice${p}/team.html`, `bob${p}/team.html`);
      const live = (await s.getAppGrant(`appgrant-org-${p}-live`))?.app;
      const gone = (await s.getAppGrant(`appgrant-org-${p}-gone`))?.app;
      return { moved, live: live === `bob${p}/team.html`, gone: gone === `Alice${p}/team.html` };
    });
    expect(same(r)).toEqual({ moved: 1, live: true, gone: true });
  });

  it('writes a grant\'s words and what changes with them over the words that were read, and never on a revoked grant', async () => {
    const r = await onEach(async (s, p) => {
      const now = '2026-12-24T10:00:00.000Z';
      const later = '2026-12-24T11:00:00.000Z';
      const id = `appgrant-org-${p}-words`;
      await s.createAppGrant({
        grantId: id, app: `alice${p}/words.html`, appName: 'Words', appOrigin: 'https://x.example', owner: `erin${p}`,
        gaii: `erin${p}@n`, scopes: ['memory:read', 'memory:write'], refreshTokenHash: `w-${p}`, createdAt: now, lastUsedAt: null, revoked: false,
      });
      const stale = await s.setAppGrantScopesIf(id, ['memory:read'], ['storage:read'], { refreshTokenHash: `stale-${p}` });
      const untouched = await s.getAppGrant(id);
      const wrote = await s.setAppGrantScopesIf(id, ['memory:read', 'memory:write'], ['memory:read'], {
        refreshTokenHash: `new-${p}`, lastUsedAt: later, scopesFixedAt: later, ownerAddedScopes: ['memory:read'], approvedByPat: 'pat-1',
      });
      const g = await s.getAppGrant(id);
      await s.updateAppGrant(id, { revoked: true, refreshTokenHash: null });
      const ended = await s.setAppGrantScopesIf(id, ['memory:read'], ['memory:read', 'memory:write'], { refreshTokenHash: `after-${p}` });
      const last = await s.getAppGrant(id);
      return {
        stale, untouched: [untouched?.scopes, untouched?.refreshTokenHash === `w-${p}`], wrote,
        now: [g?.scopes, g?.refreshTokenHash === `new-${p}`, g?.lastUsedAt, g?.scopesFixedAt, g?.ownerAddedScopes, g?.approvedByPat],
        ended, last: [last?.scopes, last?.refreshTokenHash ?? null, last?.revoked],
      };
    });
    expect(same(r)).toEqual({
      stale: false, untouched: [['memory:read', 'memory:write'], true], wrote: true,
      now: [['memory:read'], true, '2026-12-24T11:00:00.000Z', '2026-12-24T11:00:00.000Z', ['memory:read'], 'pat-1'],
      ended: false, last: [['memory:read'], null, true],
    });
  });
});
