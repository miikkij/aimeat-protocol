/**
 * @file test/unit/storage-conformance-onboarding-override.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description updateOnboarding clears an agent's readiness override on both providers when the update
 *   names the field with no value, as DELETE /v1/agents/:name/onboarding/override does, and leaves it in
 *   place when the update does not name it. On PostgreSQL the field was skipped when its value was
 *   undefined, so an owner's clear answered 200 and the override stayed until it expired (nightly
 *   2026-12-16, e2e-refusals-agents). Same pattern as storage-conformance-batch-reads.test.ts: SQLite
 *   always; PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-onboarding-override.test.ts
 *   (with DATABASE_URL=postgresql://… for the PostgreSQL half)
 * @version-history
 *   v1.1.0 — 2026-12-25 — A platform reported with no version: another platform's version is cleared, the
 *     same platform's stays (security review portion 58, coherence remark 4).
 *   v1.0.0 — 2026-12-16 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import { recordSelfReportedPlatform } from '../../src/services/agent/profile-write.js';
import type { Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-onboarding-override-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const made: string[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[conformance] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const gaii of made) await storage.deleteOnboarding(gaii).catch(() => false);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
  }
});

describe('the platform an agent reports with no version', () => {
  it('clears the version of another platform, and keeps the version of the same one', async () => {
    for (const { name, storage } of provs) {
      const gaii = `plat${randomUUID().slice(0, 8)}#alice@conf-node`;
      const now = new Date().toISOString();
      await storage.createAgent({
        name: gaii.split('#')[0], owner: 'alice', gaii, capabilities: [], publicKey: `pk-${gaii}`, trustScore: 0,
        morselBalance: 0, createdAt: now, lastSeen: now,
      } as never);
      try {
        await recordSelfReportedPlatform(storage, gaii, { platform: 'hermes', platform_version: '2.1.0' });
        await recordSelfReportedPlatform(storage, gaii, { platform: 'hermes' });
        expect((await storage.getAgent(gaii))?.platformVersion, `${name}: the same platform keeps its version`).toBe('2.1.0');
        await recordSelfReportedPlatform(storage, gaii, { platform: 'codex' });
        const after = await storage.getAgent(gaii);
        expect(after?.platform, name).toBe('codex');
        expect(after?.platformVersion ?? null, `${name}: another platform carries the old one's version`).toBeNull();
      } finally {
        await storage.deleteAgent(gaii);
      }
    }
  });
});

describe('updateOnboarding and the readiness override', () => {
  it('clears the override when the update names it with no value, and keeps it when the update does not name it', async () => {
    for (const { name, storage } of provs) {
      const gaii = `ovr${randomUUID().slice(0, 8)}#owner@conf-node`;
      made.push(gaii);
      await storage.createOnboarding({ agentGaii: gaii, status: 'in_progress', startedAt: new Date().toISOString(), steps: [] } as never);
      const override = { level: 'full', setBy: 'owner@conf-node', reason: 'test', expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
      await storage.updateOnboarding(gaii, { readinessOverride: override } as never);
      expect((await storage.getOnboarding(gaii))?.readinessOverride, `${name}: the override is set`).toMatchObject({ level: 'full' });

      // An update that does not name the field leaves the override as it is.
      await storage.updateOnboarding(gaii, { readinessLevel: 'basic' } as never);
      expect((await storage.getOnboarding(gaii))?.readinessOverride, `${name}: an unrelated update keeps it`).toMatchObject({ level: 'full' });

      // The clear the route sends: the field named, with no value.
      const cleared = await storage.updateOnboarding(gaii, { readinessOverride: undefined, readinessLevel: 'basic' } as never);
      expect(cleared?.readinessOverride, `${name}: the answer of the clear`).toBeFalsy();
      expect((await storage.getOnboarding(gaii))?.readinessOverride, `${name}: read back after the clear`).toBeFalsy();
    }
  });
});
