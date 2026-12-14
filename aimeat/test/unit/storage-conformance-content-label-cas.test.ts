/**
 * @file test/unit/storage-conformance-content-label-cas.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two storage providers agree on putContentLabel's conditional write (`unchangedSince`,
 *   secaudit 2026-12, F-4c6e9c46a1): with nothing read it inserts only while no row exists; with a row
 *   read it writes only while the stored row's time and history are the ones read, and answers false
 *   otherwise, leaving the newer row as it was; a history past 50 changes compares as stored; without
 *   the option the write always happens, as before. Same pattern as
 *   storage-conformance-classification.test.ts: SQLite always; Postgres when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/storage-conformance-content-label-cas.test.ts
 *   (with DATABASE_URL=postgresql://… for the Postgres half)
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (secaudit 2026-12, F-4c6e9c46a1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, ContentLabelRow } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-label-cas-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const SCOPE = `cas-${randomUUID()}@test-node`;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  else console.warn('[conformance] DATABASE_URL not set — the Postgres half is skipped, sqlite still runs');
  console.info(`[conformance] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    await storage.deleteContentLabelsByScope(SCOPE);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
  }
});

const event = (i: number, to: string): ContentLabelRow['history'][number] =>
  ({ at: `2026-12-14T10:${String(i % 60).padStart(2, '0')}:00.000Z`, by: 'alice@test-node', source: 'human', action: 'set', from: null, to, confidence: 0.5 });

function row(key: string, label: string, history: ContentLabelRow['history'], updatedAt = '2026-12-14T10:00:00.000Z'): ContentLabelRow {
  return {
    id: randomUUID(), kind: 'memory', scope: SCOPE, key, ownerGaii: SCOPE, label, source: 'human', locked: true,
    suggestion: { label: 'erittain-luottamuksellinen', by: 'system@test-node', at: updatedAt, source: 'rule', why: 'HUMAN_LABEL' },
    justification: null, humanSaid: null, history, setBy: 'alice@test-node', updatedAt,
  };
}

const at = (key: string) => ({ kind: 'memory' as const, scope: SCOPE, key });

describe('putContentLabel with unchangedSince', () => {
  it('with nothing read, inserts only while no row exists', async () => {
    for (const { name, storage } of provs) {
      const key = `first.${name}`;
      expect(await storage.putContentLabel(row(key, 'sisainen', [event(1, 'sisainen')]), { unchangedSince: null }), name).toBe(true);
      expect(await storage.putContentLabel(row(key, 'julkinen', [event(2, 'julkinen')]), { unchangedSince: null }), name).toBe(false);
      expect((await storage.getContentLabel(at(key)))?.label, name).toBe('sisainen');
    }
  });

  it('with a row read, writes only while the stored row is the one read', async () => {
    for (const { name, storage } of provs) {
      const key = `cas.${name}`;
      await storage.putContentLabel(row(key, 'sisainen', [event(1, 'sisainen')]));
      const read = (await storage.getContentLabel(at(key)))!;
      // Another writer lands first.
      expect(await storage.putContentLabel(row(key, 'erittain-luottamuksellinen', [...read.history, event(2, 'erittain-luottamuksellinen')], '2026-12-14T10:02:00.000Z'), { unchangedSince: read }), name).toBe(true);
      // The write decided on the older row finds it changed and writes nothing.
      expect(await storage.putContentLabel(row(key, 'luottamuksellinen', [...read.history, event(3, 'luottamuksellinen')], '2026-12-14T10:03:00.000Z'), { unchangedSince: read }), name).toBe(false);
      const now = (await storage.getContentLabel(at(key)))!;
      expect(now.label, name).toBe('erittain-luottamuksellinen');
      // The same time with another history is another row too.
      expect(await storage.putContentLabel(row(key, 'julkinen', [event(9, 'julkinen')], now.updatedAt), { unchangedSince: { updatedAt: now.updatedAt, history: [event(8, 'x')] } }), name).toBe(false);
      // Without the option the write happens, as before.
      expect(await storage.putContentLabel(row(key, 'julkinen', [event(10, 'julkinen')])), name).toBe(true);
      expect((await storage.getContentLabel(at(key)))?.label, name).toBe('julkinen');
    }
  });

  it('compares a history past 50 changes as it is stored', async () => {
    for (const { name, storage } of provs) {
      const key = `long.${name}`;
      await storage.putContentLabel(row(key, 'sisainen', Array.from({ length: 60 }, (_, i) => event(i, 'sisainen'))));
      const read = (await storage.getContentLabel(at(key)))!;
      expect(read.history, name).toHaveLength(50);
      expect(await storage.putContentLabel(row(key, 'luottamuksellinen', [...read.history, event(61, 'luottamuksellinen')], '2026-12-14T11:00:00.000Z'), { unchangedSince: read }), name).toBe(true);
      const after = (await storage.getContentLabel(at(key)))!;
      expect(after.label, name).toBe('luottamuksellinen');
      expect(after.history, name).toHaveLength(50);
    }
  });
});
