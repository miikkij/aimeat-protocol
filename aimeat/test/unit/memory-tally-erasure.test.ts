/**
 * @file test/unit/memory-tally-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account is erased for real (eraseOwner) after the person and their agents wrote into
 *   the same key and the same key family of somebody else. The other owner's write tally keeps every
 *   count, in one row under the erasure's marker, and the account is gone. On SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL. Neither provider has a reader of the family table, so the test
 *   reads its rows through the provider's own database handle.
 * @structure familyRows · erase · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-tally-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-aa0c3a631b).
 */
import { describe, it, expect } from 'vitest';
import { sql } from 'kysely';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('memory-tally-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const T1 = '2026-12-01T10:00:00.000Z', T2 = '2026-12-02T10:00:00.000Z', T3 = '2026-12-03T10:00:00.000Z', T4 = '2026-12-04T10:00:00.000Z';
const FAMILY = 'plans.*';
const MARKER = /^erased:[0-9a-f]{12}$/;

type Row = { writer: string; tier: string; writes: number; deletes: number; firstAt: string; lastAt: string };
const byWriter = (a: Row, b: Row) => (a.writer < b.writer ? -1 : 1);

async function familyRows(which: string, s: TestStorage, owner: string): Promise<Row[]> {
  const read = async (): Promise<Record<string, unknown>[]> => {
    if (which === 'sqlite') {
      const db = (s as unknown as { db: { prepare: (q: string) => { all: (...a: unknown[]) => unknown } } }).db;
      return db.prepare('SELECT * FROM memory_family_tally WHERE ownerGaii = ? AND keyFamily = ?').all(owner, FAMILY) as Record<string, unknown>[];
    }
    const db = (s as unknown as { db: Parameters<ReturnType<typeof sql>['execute']>[0] }).db;
    return (await sql<Record<string, unknown>>`SELECT * FROM "MemoryFamilyTally" WHERE "ownerGaii" = ${owner} AND "keyFamily" = ${FAMILY}`.execute(db)).rows;
  };
  return (await read()).map(r => ({
    writer: String(r.writerPrincipal), tier: String(r.tier), writes: Number(r.writeCount), deletes: Number(r.deleteCount),
    firstAt: String(r.firstAt), lastAt: String(r.lastAt),
  })).sort(byWriter);
}

const keyRows = async (s: TestStorage, owner: string, key: string): Promise<Omit<Row, 'tier'>[]> =>
  (await s.listMemoryWriteTally({ ownerGaii: owner, key })).map(r => ({
    writer: r.writerPrincipal, writes: r.writeCount, deletes: r.deleteCount, firstAt: r.firstAt, lastAt: r.lastAt,
  })).sort((a, b) => (a.writer < b.writer ? -1 : 1));

const erase = (s: TestStorage, name: string) => eraseOwner(s, NODE, name, { nodeId: NODE } as AimeatConfig);

/** One write of `writer` on a key of `owner`, in both tables as the write tally buffer stores it. */
async function touch(s: TestStorage, owner: string, key: string, writer: string, writes: number, deletes: number, at: string, tier = 'none'): Promise<void> {
  await s.upsertMemoryWriteTally([{ ownerGaii: owner, key, writerPrincipal: writer, writeCount: writes, deleteCount: deletes, at }]);
  await s.upsertMemoryFamilyTally([{ ownerGaii: owner, keyFamily: FAMILY, writerPrincipal: writer, tier, writeCount: writes, deleteCount: deletes, at }]);
}

describe.each(names)('the write tally of another owner after an account erasure: %s', which => {
  it('a person and two of their agents wrote into one key: the account is erased and every count stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const bobAgent = `helper#${p.bobGhii}`;
    await touch(s, p.bobGhii, 'plans.trip', p.aliceGhii, 2, 1, T3);
    await touch(s, p.bobGhii, 'plans.trip', p.star, 5, 0, T4, 'declared-space');
    await touch(s, p.bobGhii, 'plans.trip', p.scout, 1, 0, T1);
    await touch(s, p.bobGhii, 'plans.trip', p.bobGhii, 7, 0, T2);
    await touch(s, p.bobGhii, 'plans.trip', bobAgent, 3, 0, T2);

    await erase(s, p.alice);

    expect(await s.getOwner(p.alice), 'the account is gone').toBeNull();
    const erased = { writer: expect.stringMatching(MARKER), writes: 8, deletes: 1, firstAt: T1, lastAt: T4 };
    const others = [
      { writer: p.bobGhii, writes: 7, deletes: 0, firstAt: T2, lastAt: T2 },
      { writer: bobAgent, writes: 3, deletes: 0, firstAt: T2, lastAt: T2 },
    ];
    expect(await keyRows(s, p.bobGhii, 'plans.trip')).toEqual([others[0], erased, others[1]]);
    // The tier of the latest write stays, as an ordinary write keeps it.
    expect(await familyRows(which, s, p.bobGhii)).toEqual([
      { ...others[0], tier: 'none' }, { ...erased, tier: 'declared-space' }, { ...others[1], tier: 'none' }]);
  }, 60_000);

  it('a person and their agent wrote into two keys of one family: the account is erased', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await touch(s, p.bobGhii, 'plans.trip', p.aliceGhii, 2, 0, T1);
    await touch(s, p.bobGhii, 'plans.house', p.star, 5, 0, T2);

    await erase(s, p.alice);

    expect(await s.getOwner(p.alice)).toBeNull();
    expect((await keyRows(s, p.bobGhii, 'plans.trip')).map(r => r.writes)).toEqual([2]);
    expect((await keyRows(s, p.bobGhii, 'plans.house')).map(r => r.writes)).toEqual([5]);
    expect((await familyRows(which, s, p.bobGhii)).map(r => [r.writes, r.firstAt, r.lastAt])).toEqual([[7, T1, T2]]);
  }, 60_000);

  it('a next holder of the name is erased too: the counts join the row the first erasure left', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await touch(s, p.bobGhii, 'plans.trip', p.aliceGhii, 2, 0, T4, 'declared-space');
    await erase(s, p.alice);
    const at = now();
    await s.createOwner({ name: p.alice, displayName: p.alice, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: p.alice,
      verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await touch(s, p.bobGhii, 'plans.trip', p.aliceGhii, 4, 0, T1);

    await erase(s, p.alice);

    expect(await s.getOwner(p.alice)).toBeNull();
    const erased = { writer: expect.stringMatching(MARKER), writes: 6, deletes: 0, firstAt: T1, lastAt: T4 };
    expect(await keyRows(s, p.bobGhii, 'plans.trip')).toEqual([erased]);
    expect(await familyRows(which, s, p.bobGhii)).toEqual([{ ...erased, tier: 'declared-space' }]);
  }, 60_000);

  // The use that must stay: one hand per person, as before.
  it('two people who each wrote alone stay two hands with their own counts after both are erased', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const q = await people(s);
    await touch(s, p.bobGhii, 'plans.trip', p.aliceGhii, 2, 0, T1);
    await touch(s, p.bobGhii, 'plans.trip', q.star, 5, 1, T2);

    await erase(s, p.alice);
    await erase(s, q.alice);

    const rows = await keyRows(s, p.bobGhii, 'plans.trip');
    expect(rows.every(r => MARKER.test(r.writer))).toBe(true);
    expect(rows.sort((a, b) => a.writes - b.writes).map(r => [r.writes, r.deletes, r.firstAt, r.lastAt])).toEqual([[2, 0, T1, T1], [5, 1, T2, T2]]);
    expect((await familyRows(which, s, p.bobGhii)).map(r => r.writes).sort()).toEqual([2, 5]);
  }, 60_000);
});
