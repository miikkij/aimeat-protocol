/**
 * @file test/unit/app-error-reports-burst.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover proof: a burst of reports of one app error, arriving at the same time
 *   (a published app that breaks on load for many visitors at once), loses no count on a real backend.
 *   services/app/error-reports.ts promises "concurrent reports of many visitors go through updateRecord
 *   (record-cas.ts), so no count is lost". A plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-error-reports-burst.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-20 — An account name of its own per run, removed after: the fixed name met
 *     another file's account in CI's shared PostgreSQL database (duplicate key Owner_name_key).
 *   v1.1.0 — 2026-12-20 — Red before the fix (total 11 of 12, one report refused after ten attempts);
 *     green once one app's reports arriving together are written in one batch (writeWaiting).
 *   v1.0.0 — 2026-12-20 — Initial (change-prover run on cc-jouni-rows-pack).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('app-error-reports-burst');

vi.mock('../../src/services/notify.js', () => ({ notify: async () => ({ stored: true, pushed: false, held: false, muted: false }) }));
vi.mock('../../src/services/event-bus.js', () => ({ emitChange: () => {} }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { recordAppError, readAppErrors, cleanReport } = await import('../../src/services/app/error-reports.js');
type Storage = Awaited<ReturnType<typeof createStorage>>;

const SQLITE_PATH = `./test/.app-error-burst-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const config = { baseUrl: 'https://node.example', nodeId: 'node-1' } as never;
const provs: Array<{ name: string; storage: Storage }> = [];
// A name of its own per run: CI's PostgreSQL database is shared by every two-provider file.
const OWNER = `burst${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const GHII = `${OWNER}@node-1`;

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  for (const { storage } of provs) {
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
  }
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    await storage.deleteMemorySubtree(GHII, 'signals.errors.app');
    await storage.deleteOwner(OWNER);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch (err) { console.warn(`app-error-reports-burst: scratch file ${p} left behind`, err); } }
  }
});

describe('a burst of reports of one error', () => {
  it('counts every one of 12 reports that arrive at the same time', async () => {
    for (const { storage } of provs) {
      const report = cleanReport({ k: 'error', m: 'TypeError: x is undefined', s: 'https://shop.apps.node.example/app.js', l: 1, c: 1 })!;
      const settled = await Promise.allSettled(Array.from({ length: 12 }, () =>
        recordAppError({ storage, config }, { ownerGhii: GHII, filename: 'shop.html', version: 1, report })));
      const rejected = settled.filter(s => s.status === 'rejected').map(s => String((s as PromiseRejectedResult).reason));
      const rec = await readAppErrors(storage, GHII, 'shop.html');
      expect({ total: rec.total, rejected }).toEqual({ total: 12, rejected: [] });
    }
  });
});
