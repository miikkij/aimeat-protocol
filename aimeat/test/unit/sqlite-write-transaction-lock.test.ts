/**
 * @file test/unit/sqlite-write-transaction-lock.test.ts
 * @description A SQLite write transaction takes the write lock when it begins, so another connection's
 *   commit makes it wait instead of failing. Two connections on one file stand for the node and a
 *   process that writes the same file (a test seeding behind the server, a tool). A transaction begun
 *   with a plain BEGIN is DEFERRED: its first read fixes a WAL snapshot, and when the other connection
 *   commits before the first write, SQLite refuses the write at once with "database is locked"
 *   (SQLITE_BUSY_SNAPSHOT). busy_timeout does not apply to that refusal. The nightly SQLite sweep hit
 *   it in e2e-production-size on 2026-12-10, seeding 10 050 records with bulkSetMemory while the
 *   node committed its own write.
 *   Each test makes the other connection commit inside that window: bulkSetMemory serialises a value
 *   after its probe read and before its INSERT, and the value's toJSON is the hook. With BEGIN
 *   IMMEDIATE the other connection is the one that waits (busy_timeout 0 here, so it fails at once),
 *   and the transaction lands.
 * @version-history
 *   v1.0.0 — 2026-12-10 — Initial.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

const dir = mkdtempSync(join(tmpdir(), 'aimeat-write-lock-'));
const file = join(dir, 'node.db');
const a = new SqliteStorage(file);
const b = new SqliteStorage(file);
b.db.pragma('busy_timeout = 0');

afterAll(() => {
  a.close();
  b.close();
  rmSync(dir, { recursive: true, force: true });
});

const at = '2026-12-10T03:00:00.000Z';
function rec(key: string, value: unknown): MemoryRecord {
  return { key, ownerGaii: 'alice@node-a', value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at };
}

/** Commits one row on connection b. Returns the error b got, or null when b's commit landed. */
function otherConnectionCommits(key: string): Error | null {
  try {
    b.db.prepare('INSERT INTO memory (ownerGaii, key, value, visibility, tags, version, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('bob@node-a', key, '{}', 'private', '[]', 1, at, at);
    return null;
  } catch (err) {
    return err as Error;
  }
}

/** A value whose serialisation, inside setMemory between its probe read and its write, runs `hook` once. */
function valueThatRuns(hook: () => void): Record<string, unknown> {
  let ran = false;
  return { n: 1, toJSON() { if (!ran) { ran = true; hook(); } return { n: 1 }; } };
}

describe('a SQLite write transaction waits for the write lock instead of failing on a stale snapshot', () => {
  it('bulkSetMemory lands when another connection commits between its first read and first write', async () => {
    let other: Error | null | undefined;
    const rows = [
      rec('seed.a000001', valueThatRuns(() => { other = otherConnectionCommits('other.bulk'); })),
      rec('seed.a000002', { n: 2 }),
    ];
    await expect(a.bulkSetMemory!(rows)).resolves.toHaveLength(2);
    expect((await a.getMemory('alice@node-a', 'seed.a000002'))?.value).toEqual({ n: 2 });
    // The other connection could not write while the transaction held the lock.
    expect(other?.message).toMatch(/locked|busy/i);
  });

  it('storage.transaction lands when another connection commits between its read and its write', async () => {
    let other: Error | null | undefined;
    await expect(a.transaction(async () => {
      await a.getMemory('alice@node-a', 'seed.a000001');
      other = otherConnectionCommits('other.tx');
      await a.setMemory(rec('seed.tx', { n: 3 }));
    })).resolves.toBeUndefined();
    expect((await a.getMemory('alice@node-a', 'seed.tx'))?.value).toEqual({ n: 3 });
    expect(other?.message).toMatch(/locked|busy/i);
  });
});
