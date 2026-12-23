/**
 * @file test/unit/sqlite-file-listing-plans.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On SQLite, a read of the facts about files never walks through their bytes. The
 *   columns after `data` in a row can only be reached by reading every page of the file's bytes, so
 *   a list of 1,788 files (526 MB) took 580 ms, and every write makes that list for the quota check.
 *   The index idx_storage_files_meta holds every fact, and each case here asks the database whether
 *   the statement the storage method sends is answered from that index alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sqlite-file-listing-plans.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (a copy of an account of the real size brought into AIMEAT Desktop).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';

const OWNER = 'alice@node';
type Statement = { all: (...a: unknown[]) => Array<Record<string, unknown>> };

const SHAPES: Array<{ name: string; run: (s: SqliteStorage) => Promise<unknown> }> = [
  { name: 'one owner, as the quota check reads them', run: s => s.listStorageFiles(OWNER) },
  { name: 'many owners', run: s => s.listStorageFilesForOwners([OWNER, 'bob@node']) },
  { name: 'one page under a prefix', run: s => s.listStorageFilesPage(OWNER, { prefix: 'docs/', limit: 10, after: 'docs/2' }) },
  { name: 'owners over a size', run: s => s.fileTotalsOver(0, 10) },
];

describe('SQLite: the facts of files are read without their bytes', () => {
  let storage: SqliteStorage;
  let db: { prepare: (sql: string) => Statement };

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    for (let i = 0; i < 5; i++) {
      await storage.createStorageFile({
        ownerGaii: OWNER, key: `docs/${i}`, visibility: 'private', mimeType: 'text/plain', size: 9000,
        data: Buffer.alloc(9000, 1), tags: [], createdAt: new Date().toISOString(),
      });
    }
    db = (storage as unknown as { db: typeof db }).db;
  });
  afterAll(async () => { await storage.close?.(); });

  it.each(SHAPES)('$name', async ({ run }) => {
    const sent: string[] = [];
    const real = db.prepare.bind(db);
    db.prepare = (sql: string) => { if (sql.includes('storage_files')) sent.push(sql); return real(sql); };
    try { await run(storage); } finally { db.prepare = real; }
    expect(sent.length).toBeGreaterThan(0);
    for (const sql of sent) {
      const marks = (sql.match(/\?/g) ?? []).map(() => 1);
      const plan = real(`EXPLAIN QUERY PLAN ${sql}`).all(...marks).map(r => String(r.detail)).filter(d => d.includes('storage_files'));
      expect(plan.length, sql).toBeGreaterThan(0);
      for (const step of plan) expect(step, sql).toContain('USING COVERING INDEX idx_storage_files_meta');
    }
  });
});
