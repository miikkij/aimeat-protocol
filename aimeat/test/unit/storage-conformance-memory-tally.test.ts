/**
 * @file test/unit/storage-conformance-memory-tally.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory write tally (repositories/memory-tally.repository.ts) on both providers, for
 *   a batch that holds two rows with the same conflict key: two keys of one family (diary.<date>)
 *   written by one hand fold into ONE family row. On PostgreSQL one multi-row INSERT ... ON CONFLICT
 *   that names the same row twice is refused ("ON CONFLICT DO UPDATE command cannot affect row a
 *   second time"), and the write tally buffer's flush lost the whole window of counts that way on
 *   production 5 to 20 times an hour. Each case runs on every configured provider and requires the same
 *   counts, the earliest firstAt and the latest lastAt; the last case runs the buffer's own flush.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite. Neither provider has a reader of the family table (its only reader is the owner
 *   cascade), so the test reads the row through the provider's own database handle.
 * @structure provs · familyRow · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-memory-tally.test.ts
 * @version-history
 *   2026-12-09 — Initial (incident-write-tally-flush-fails-on-postgresql-on-conflict-do-update--mxg36ouu).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { sql } from 'kysely';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  initWriteTallyBuffer, recordMemoryTouch, flushWriteTallyBuffer, shutdownWriteTallyBuffer, resetWriteTallyBuffer,
} from '../../src/services/data-map/write-tally-buffer.js';

const SQLITE_PATH = `./test/.conformance-memory-tally-${process.pid}.db`;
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

type FamilyRow = { writeCount: number; deleteCount: number; firstAt: string; lastAt: string } | null;

/** The one family row of (owner, family, writer), read through the provider's own handle. */
async function familyRow(p: Provider, owner: string, family: string, writer: string): Promise<FamilyRow> {
  if (p.name === 'sqlite') {
    const db = (p.storage as unknown as { db: { prepare: (q: string) => { get: (...a: unknown[]) => unknown } } }).db;
    const r = db.prepare('SELECT writeCount, deleteCount, firstAt, lastAt FROM memory_family_tally WHERE ownerGaii = ? AND keyFamily = ? AND writerPrincipal = ?')
      .get(owner, family, writer) as Record<string, unknown> | undefined;
    return r ? { writeCount: Number(r.writeCount), deleteCount: Number(r.deleteCount), firstAt: String(r.firstAt), lastAt: String(r.lastAt) } : null;
  }
  const db = (p.storage as unknown as { db: Parameters<ReturnType<typeof sql>['execute']>[0] }).db;
  const out = await sql<Record<string, unknown>>`SELECT "writeCount", "deleteCount", "firstAt", "lastAt" FROM "MemoryFamilyTally" WHERE "ownerGaii" = ${owner} AND "keyFamily" = ${family} AND "writerPrincipal" = ${writer}`
    .execute(db);
  const r = out.rows[0];
  return r ? { writeCount: Number(r.writeCount), deleteCount: Number(r.deleteCount), firstAt: String(r.firstAt), lastAt: String(r.lastAt) } : null;
}

describe('the memory write tally folds a batch that names one row twice', () => {
  it('two family rows with one conflict key add up in one row, earliest first and latest last', async () => {
    for (const p of provs) {
      const owner = `tally${RUN}${p.name.slice(0, 2)}@n`;
      const writer = `bot#${owner}`;
      await p.storage.upsertMemoryFamilyTally([
        { ownerGaii: owner, keyFamily: 'diary.<date>', writerPrincipal: writer, tier: 'none', writeCount: 2, deleteCount: 0, at: '2026-12-09T10:00:05.000Z' },
        { ownerGaii: owner, keyFamily: 'diary.<date>', writerPrincipal: writer, tier: 'none', writeCount: 3, deleteCount: 1, at: '2026-12-09T10:00:01.000Z' },
      ]);
      expect(await familyRow(p, owner, 'diary.<date>', writer), p.name).toEqual({
        writeCount: 5, deleteCount: 1, firstAt: '2026-12-09T10:00:01.000Z', lastAt: '2026-12-09T10:00:05.000Z',
      });
    }
  });

  it('two key rows with one conflict key add up in one row', async () => {
    for (const p of provs) {
      const owner = `tallk${RUN}${p.name.slice(0, 2)}@n`;
      await p.storage.upsertMemoryWriteTally([
        { ownerGaii: owner, key: 'diary.2026-12-01', writerPrincipal: owner, writeCount: 1, deleteCount: 0, at: '2026-12-09T10:00:03.000Z' },
        { ownerGaii: owner, key: 'diary.2026-12-01', writerPrincipal: owner, writeCount: 4, deleteCount: 0, at: '2026-12-09T10:00:02.000Z' },
      ]);
      const rows = await p.storage.listMemoryWriteTally({ ownerGaii: owner, key: 'diary.2026-12-01' });
      expect(rows.map(r => [r.writeCount, r.firstAt, r.lastAt]), p.name).toEqual([[5, '2026-12-09T10:00:02.000Z', '2026-12-09T10:00:03.000Z']]);
    }
  });

  it('the buffer\'s flush of two keys of one family keeps every count', async () => {
    for (const p of provs) {
      resetWriteTallyBuffer();
      initWriteTallyBuffer(p.storage, 3_600_000);
      const owner = `tallb${RUN}${p.name.slice(0, 2)}@n`;
      // The first touch of each key is written through at once; the second waits for the flush, so
      // the flush's batch holds both keys, which fold into the one family row.
      for (const key of ['diary.2026-12-01', 'diary.2026-12-02']) recordMemoryTouch({ ownerGaii: owner, key, writerPrincipal: owner, kind: 'write' });
      await new Promise(r => setTimeout(r, 200));
      for (const key of ['diary.2026-12-01', 'diary.2026-12-02']) recordMemoryTouch({ ownerGaii: owner, key, writerPrincipal: owner, kind: 'write' });
      await flushWriteTallyBuffer();
      await shutdownWriteTallyBuffer();
      expect((await familyRow(p, owner, 'diary.<date>', owner))?.writeCount, p.name).toBe(4);
      const keys = await p.storage.listMemoryWriteTally({ ownerGaii: owner, keyPrefix: 'diary.' });
      expect(keys.map(r => r.writeCount).sort(), p.name).toEqual([2, 2]);
    }
  });
});
