/**
 * @file test/unit/app-identity-storage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppIdentityRepository and the boot step behave the same on both storage providers:
 *   ensureAppIdentity gives one id per app and answers the first one to every later call, whatever id
 *   it proposes; createApp gives a new app its id and a new version keeps it; a draft's first save
 *   gives one and discarding a never-published draft takes it away; the lookups and the two deletes;
 *   and the boot step (services/app-space/id-migration.ts) gives an app made before the table its id
 *   stamped with its first version, revokes a live grant to an app that is gone, leaves a grant to a
 *   draft and a portfolio target alone, and names a grant without a file instead of touching it.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure). Every name carries a run tag.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-identity-storage.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AppRecord } from '../../src/storage/interface.js';
import { newAppId, isAppId } from '../../src/utils/app-id.js';
import { assignAppIds, orphanGrants } from '../../src/services/app-space/id-migration.js';

const SQLITE_PATH = `./test/.app-identity-storage-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const RUN = randomUUID().slice(0, 8);
const NODE = 'ai-node';
const ALICE = `alice${RUN}`;
const ALICE_GHII = `${ALICE}@${NODE}`;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[app-identity-storage] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    await storage.deleteAppIdentitiesByOwner(ALICE_GHII).catch(() => 0);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

function app(filename: string, versionNumber = 1, createdAt = '2026-03-01T00:00:00.000Z'): AppRecord {
  return {
    ownerGaii: ALICE_GHII, ownerName: ALICE, filename, versionNumber, manifest: { name: filename } as AppRecord['manifest'],
    mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt,
  } as AppRecord;
}

describe.each([['sqlite'], ['postgres-kysely']])('AppIdentityRepository on %s', (name) => {
  const s = () => provs.find(p => p.name === name)?.storage;

  it('gives one id per app and answers the first to every later call', async () => {
    const st = s(); if (!st) return;
    const first = await st.ensureAppIdentity({ ownerGhii: ALICE_GHII, ownerName: ALICE, filename: `one-${name}.html`, appId: newAppId(), createdAt: '2026-12-08T00:00:00.000Z' });
    const again = await st.ensureAppIdentity({ ownerGhii: ALICE_GHII, ownerName: ALICE, filename: `one-${name}.html`, appId: newAppId(), createdAt: '2026-12-09T00:00:00.000Z' });
    expect(isAppId(first.appId)).toBe(true);
    expect(again.appId).toBe(first.appId);
    expect((await st.getAppIdentity(first.appId))?.filename).toBe(`one-${name}.html`);
    expect(await st.deleteAppIdentity(first.appId)).toBe(true);
    expect(await st.getAppIdentity(first.appId)).toBeNull();
  });

  it('createApp gives a new app its id, and a new version keeps it', async () => {
    const st = s(); if (!st) return;
    await st.createApp(app(`made-${name}.html`, 1));
    const id = (await st.getAppIdentityByApp(ALICE_GHII, `made-${name}.html`))?.appId;
    expect(isAppId(id)).toBe(true);
    await st.createApp(app(`made-${name}.html`, 2));
    expect((await st.getAppIdentityByApp(ALICE_GHII, `made-${name}.html`))?.appId).toBe(id);
  });

  it('account erasure removes every id the owner holds, and no other owner\'s', async () => {
    const st = s(); if (!st) return;
    const carol = `carol@${NODE}`;
    const mine = await st.ensureAppIdentity({ ownerGhii: carol, ownerName: 'carol', filename: `gone-${name}.html`, appId: newAppId(), createdAt: '2026-12-08T00:00:00.000Z' });
    const other = await st.ensureAppIdentity({ ownerGhii: ALICE_GHII, ownerName: ALICE, filename: `stays-${name}.html`, appId: newAppId(), createdAt: '2026-12-08T00:00:00.000Z' });
    expect(await st.deleteAppIdentitiesByOwner(carol)).toBe(1);
    expect(await st.getAppIdentity(mine.appId)).toBeNull();
    expect(await st.getAppIdentity(other.appId)).not.toBeNull();
  });

  it('a first draft gets an id, and discarding a never-published draft takes it away', async () => {
    const st = s(); if (!st) return;
    const draft = { ownerGaii: ALICE_GHII, ownerName: ALICE, filename: `draft-${name}.html`, manifest: {}, mimeType: 'text/html', size: 1, data: 'x', updatedAt: new Date().toISOString() };
    await st.saveAppDraft(draft as never);
    expect(await st.getAppIdentityByApp(ALICE_GHII, `draft-${name}.html`)).not.toBeNull();
    await st.deleteAppDraft(ALICE_GHII, `draft-${name}.html`);
    expect(await st.getAppIdentityByApp(ALICE_GHII, `draft-${name}.html`)).toBeNull();
  });

  it('the boot step stamps an older app with its first version and revokes grants to apps that are gone', async () => {
    const st = s(); if (!st) return;
    const old = `old-${name}.html`;
    await st.createApp(app(old, 1, '2026-02-01T10:00:00.000Z'));
    await st.createApp(app(old, 2, '2026-05-01T10:00:00.000Z'));
    // An app made before the table: its id removed, as the boot step meets it.
    await st.deleteAppIdentity((await st.getAppIdentityByApp(ALICE_GHII, old))!.appId);
    const { given } = await assignAppIds(st);
    expect(given).toBeGreaterThanOrEqual(1);
    const id = (await st.getAppIdentityByApp(ALICE_GHII, old))!.appId;
    expect(parseInt(id.slice(4, 12) + id.slice(13, 17), 16)).toBe(Date.parse('2026-02-01T10:00:00.000Z'));
    expect((await assignAppIds(st)).given).toBe(0);

    const grant = (appRef: string) => ({
      grantId: `appgrant-${randomUUID()}`, app: appRef, appName: appRef, appOrigin: 'https://x.test', owner: ALICE, gaii: ALICE_GHII,
      scopes: ['memory:read'], refreshTokenHash: randomUUID(), createdAt: new Date().toISOString(), lastUsedAt: null, revoked: false,
    });
    const gone = await st.createAppGrant(grant(`${ALICE}/gone-${name}.html`) as never);
    const kept = await st.createAppGrant(grant(`${ALICE}/${old}`) as never);
    const portfolio = await st.createAppGrant(grant(`portfolio:${ALICE}`) as never);
    const noFile = await st.createAppGrant(grant(`${ALICE}/`) as never);
    const found = await orphanGrants(st, NODE);
    const goneIds = found.gone.map(g => g.grantId);
    expect(goneIds).toContain(gone.grantId);
    expect(goneIds).not.toContain(kept.grantId);
    expect(goneIds).not.toContain(portfolio.grantId);
    expect(found.noFile.map(g => g.grantId)).toContain(noFile.grantId);
  });
});
