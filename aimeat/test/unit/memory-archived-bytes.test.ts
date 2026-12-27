/**
 * @file test/unit/memory-archived-bytes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Archived memory takes no space of the memory quota, on both providers, and has a limit
 *   of its own that an operator can set (memoryArchivedQuotaMb, quota.memory_archived_mb; Jouni,
 *   2026-12-26):
 *   - every sum the quota reads leaves an archived record out, live or in the bin, and an archive makes
 *     room for a new write;
 *   - an SQLite database whose totals counted archived records is counted again at its next start;
 *   - with no limit set an archive is never refused for its size; with one, an archive or a restore of
 *     an archived record past it is refused with 413 QUOTA_EXCEEDED and changes nothing, on the
 *     single, the batch and the MCP code path (organismArchiveOp, archiveRecordsBatchOp);
 *   - an unarchive counts in the memory quota again and is refused past it.
 *
 *   The real services over a real storage: SQLite, and PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-archived-bytes.test.ts
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx node_modules/vitest/vitest.mjs run test/unit/memory-archived-bytes.test.ts
 * @version-history
 *   2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { error } from '../../src/middleware/envelope.js';
import { organismArchiveOp } from '../../src/services/organism/operations/archive-op.js';
import { archiveRecordsBatchOp, archiveTarget } from '../../src/services/archive/archive.js';
import { memoryCeilings } from '../../src/services/memory/ceilings.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';

requirePostgresWhenAsked('memory-archived-bytes');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const RUN = randomUUID().slice(0, 8);
const NODE = `arcb-${RUN}`;
const KB = 1024;
const BIG = { big: 'x'.repeat(400 * KB) };
const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

const row = (ownerGaii: string, key: string, value: unknown) => ({
  key, ownerGaii, value, visibility: 'private' as const, tags: [], ttlHours: null, version: 1,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
});

describe.each(names)('%s: archived memory and the memory quota', (provider) => {
  let storage: TestStorage;
  const tag = provider === 'sqlite' ? 's' : 'p';
  let n = 0;
  type Who = { name: string; ghii: string };
  const fresh = (role: string): Who => { const name = `${role}${RUN}${tag}${++n}`; return { name, ghii: `${name}@${NODE}` }; };
  const cfg = (over: Partial<AimeatConfig> = {}) => ({
    nodeId: NODE, memoryDeleteGraceDays: 30, memoryMaxKeysPerAgent: 100, memoryMaxArchivedKeysPerAgent: 100,
    memoryMaxValueSizeKb: 1024, memoryQuotaMb: 1, memoryArchivedQuotaMb: 0, ...over,
  }) as AimeatConfig;
  const put = (owner: string, key: string, value: unknown) => storage.setMemory(row(owner, key, value));
  /** An organism `creator` created, as the archive rule reads it. */
  const organism = (creator: Who) => {
    const orgId = `org${RUN}${tag}${n}`;
    const s = storage as unknown as Record<string, unknown>;
    const prevOrg = s.getOrganism as (id: string) => Promise<unknown>;
    const prevMember = s.getMembership as (id: string, o: string) => Promise<unknown>;
    s.getOrganism = async (id: string) => (id === orgId ? { id: orgId, agentGaiis: [] } : prevOrg.call(storage, id));
    s.getMembership = async (id: string, o: string) => (id === orgId && o === creator.name ? { status: 'active', role: 'creator' } : prevMember.call(storage, id, o));
    return orgId;
  };
  const account = (who: Who) => storage.createGHII({
    username: who.name, nodeId: NODE, ghii: who.ghii, displayName: who.name, verificationLevel: 0, ownerName: who.name,
    morselBalance: 100, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as never);
  const caller = (who: Who) => ({ principal: who.ghii, ownerName: who.name, roles: ['owner'], scopes: ['*'] });
  const binReq = (who: Who, key: string) => ({ caller: who.ghii, ownerName: who.name, key, ownerScope: true, roles: ['owner'] });
  const record = (orgId: string, id: string) => ({ level: 'record', ws: 'w1', key: `organism.${orgId}.w.w1.notes.${id}` });
  const key = (orgId: string, id: string) => `organism.${orgId}.w.w1.notes.${id}`;
  const isArchived = async (owner: string, k: string) => (await storage.getMemory(owner, k))?.archived === true;

  beforeAll(async () => {
    storage = await createStorage({
      provider: provider === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
    }) as TestStorage;
  }, 60_000);
  afterAll(async () => { await storage.close(); });

  it('every sum the quota reads leaves an archived record out, also when it is in the bin', async () => {
    const alice = fresh('al');
    const config = cfg();
    const orgId = organism(alice);
    await put(alice.ghii, 'live', { v: 1 });
    await put(alice.ghii, key(orgId, 'a'), BIG);
    const live = bytesOf({ v: 1 });
    const sums = async () => ({
      kept: (await storage.getMemoryTotals(alice.ghii)).bytes, one: await storage.sumMemoryBytes(alice.ghii),
      many: await storage.sumMemoryBytesForOwners([alice.ghii]), bin: await storage.binnedMemoryBytes(alice.ghii),
      over: (await storage.memoryTotalsOver(300 * KB, 10_000)).some(r => r.ownerGaii === alice.ghii),
    });
    const all = live + bytesOf(BIG);
    expect(await sums()).toEqual({ kept: all, one: all, many: all, bin: 0, over: true });
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, 'a'))).ok).toBe(true);
    const without = { kept: live, one: live, many: live, bin: 0, over: false };
    expect(await sums()).toEqual(without);
    await storage.deleteMemory(alice.ghii, key(orgId, 'a'));
    expect(await sums()).toEqual(without);
    expect((await storage.listBinnedMemory(alice.ghii, { limit: 10 })).map(r => r.byteSize)).toEqual([0]);
    expect(await storage.restoreMemory(alice.ghii, key(orgId, 'a'))).toBe(true);
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'unarchive', record(orgId, 'a'))).ok).toBe(true);
    expect(await sums()).toEqual({ kept: all, one: all, many: all, bin: 0, over: true });
  });

  it('archivedMemoryBytes counts the archived records outside the bin, of that holder only', async () => {
    const alice = fresh('al');
    const bob = fresh('bo');
    const orgId = organism(alice);
    for (const id of ['a', 'b']) await put(alice.ghii, key(orgId, id), { id });
    await put(alice.ghii, 'live', BIG);
    await put(bob.ghii, key(orgId, 'c'), { id: 'c' });
    expect(await storage.archivedMemoryBytes(alice.ghii)).toBe(0);
    await archiveTarget(storage, { level: 'space', orgId, ws: 'w1', namespace: 'notes' }, alice.ghii);
    expect(await storage.archivedMemoryBytes(alice.ghii)).toBe(2 * bytesOf({ id: 'a' }));
    expect(await storage.archivedMemoryBytes(bob.ghii)).toBe(bytesOf({ id: 'c' }));
    await storage.deleteMemory(alice.ghii, key(orgId, 'a'));
    expect(await storage.archivedMemoryBytes(alice.ghii)).toBe(bytesOf({ id: 'b' }));
  });

  it('an archive makes room for a new write, and with no limit set its size is never refused', async () => {
    const alice = fresh('al');
    const config = cfg();
    const orgId = organism(alice);
    const write = async (id: string) => {
      const r = await memoryCeilings({ storage, config }, alice.ghii, [{ key: key(orgId, id), value: BIG }]);
      if (r.ok) await put(alice.ghii, key(orgId, id), BIG);
      return r.ok;
    };
    expect([await write('a'), await write('b'), await write('c')]).toEqual([true, true, false]);
    for (const round of ['1', '2', '3']) {
      expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', { level: 'space', ws: 'w1', namespace: 'notes' })).ok, round).toBe(true);
      expect([await write(`a${round}`), await write(`b${round}`), await write(`c${round}`)], round).toEqual([true, true, false]);
    }
  });

  it('an archive past the limit is refused with the figures and what to do, and archives nothing', async () => {
    const alice = fresh('al');
    const config = cfg({ memoryQuotaMb: 10, memoryArchivedQuotaMb: 1 });
    const orgId = organism(alice);
    for (const id of ['a', 'b', 'c']) await put(alice.ghii, key(orgId, id), BIG);
    for (const id of ['a', 'b']) expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, id))).ok).toBe(true);
    const out = await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, 'c'));
    expect(out).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    if (out.ok) return;
    expect(out.message).toMatch(/Nothing was archived\. Delete archived content .* ask the operator of this server for more room \(the setting quota\.memory_archived_mb\)/);
    expect(error('node', out.code, out.message).error?.details).toMatchObject({ quota: { setting: 'quota.memory_archived_mb', quota_bytes: KB * KB } });
    expect(await isArchived(alice.ghii, key(orgId, 'c'))).toBe(false);
    // Deleting archived content makes room at once.
    await account(alice);
    expect((await deleteMemoryRecord({ storage, config }, binReq(alice, key(orgId, 'a')))).ok).toBe(true);
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, 'c'))).ok).toBe(true);
    // The deleted record was archived, so putting it back would pass the limit again.
    const back = await restoreMemoryRecord({ storage, config }, binReq(alice, key(orgId, 'a')));
    expect(back).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    if (!back.ok) expect(back.message).toContain('quota.memory_archived_mb');
    expect(await storage.getMemory(alice.ghii, key(orgId, 'a'))).toBeNull();
  });

  it('a batch past the limit archives none of its records, and one under it archives all', async () => {
    const alice = fresh('al');
    const config = cfg({ memoryQuotaMb: 10, memoryArchivedQuotaMb: 1 });
    const orgId = organism(alice);
    for (const id of ['a', 'b', 'c']) await put(alice.ghii, key(orgId, id), BIG);
    const batch = (ids: string[]) => archiveRecordsBatchOp({ storage, config }, { principal: alice.ghii, ownerName: alice.name }, { organismId: orgId, ws: 'w1', namespace: 'notes', ids });
    const out = await batch(['a', 'b', 'c']);
    expect(out).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    for (const id of ['a', 'b', 'c']) expect(await isArchived(alice.ghii, key(orgId, id))).toBe(false);
    expect(await batch(['a', 'b'])).toMatchObject({ ok: true, data: { archived: ['a', 'b'], rows: 2 } });
  });

  it('two archives at the same moment do not both take the last room', async () => {
    const alice = fresh('al');
    const config = cfg({ memoryQuotaMb: 10, memoryArchivedQuotaMb: 1 });
    const orgId = organism(alice);
    for (const id of ['a', 'b', 'c', 'd']) await put(alice.ghii, key(orgId, id), BIG);
    const outs = await Promise.all(['a', 'b', 'c', 'd'].map(id => organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, id))));
    expect(outs.filter(o => o.ok)).toHaveLength(2);
    expect(await storage.archivedMemoryBytes(alice.ghii)).toBe(2 * bytesOf(BIG));
  });

  it('an account over a limit set later still unarchives and deletes, and another member is not asked', async () => {
    const alice = fresh('al');
    const bob = fresh('bo');
    const orgId = organism(alice);
    for (const id of ['a', 'b', 'c']) await put(alice.ghii, key(orgId, id), BIG);
    expect((await organismArchiveOp({ storage, config: cfg({ memoryQuotaMb: 10 }) }, caller(alice), orgId, 'archive', { level: 'space', ws: 'w1', namespace: 'notes' })).ok).toBe(true);
    const config = cfg({ memoryQuotaMb: 10, memoryArchivedQuotaMb: 1 });
    await put(alice.ghii, key(orgId, 'd'), { small: true });
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, 'd'))).ok).toBe(false);
    for (const id of ['b1', 'b2', 'b3']) await put(bob.ghii, key(orgId, id), BIG);
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, 'b1'))).ok).toBe(true);
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'unarchive', record(orgId, 'a'))).ok).toBe(true);
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', record(orgId, 'd'))).ok).toBe(true);
  });

  it('an unarchive counts in the memory quota again and is refused past it', async () => {
    const alice = fresh('al');
    const config = cfg();
    const orgId = organism(alice);
    for (const id of ['a', 'b']) await put(alice.ghii, key(orgId, id), BIG);
    const space = { level: 'space', ws: 'w1', namespace: 'notes' };
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'archive', space)).ok).toBe(true);
    await put(alice.ghii, 'live', BIG);
    const out = await organismArchiveOp({ storage, config }, caller(alice), orgId, 'unarchive', space);
    expect(out).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    if (!out.ok) expect(out.message).toContain('quota.memory_mb');
    expect(await isArchived(alice.ghii, key(orgId, 'a'))).toBe(true);
    expect((await organismArchiveOp({ storage, config }, caller(alice), orgId, 'unarchive', record(orgId, 'a'))).ok).toBe(true);
  });
});

describe('a node nobody configured', () => {
  it('has no limit for archived memory', () => {
    expect(loadConfig().config.memoryArchivedQuotaMb).toBe(0);
  });
});

describe('an SQLite database whose totals counted archived records', () => {
  const file = `./test/.memory-archived-bytes-${process.pid}.db`;
  const remove = () => { for (const s of ['', '-wal', '-shm']) if (existsSync(file + s)) { try { rmSync(file + s); } catch { /* the test's own scratch file */ } } };
  afterAll(remove);

  it('is counted again at the next start, and only once', async () => {
    remove();
    const open = async () => await createStorage({ provider: 'sqlite', sqlitePath: file }) as TestStorage & { db: Database.Database };
    const triggers = (db: Database.Database) => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'memory_totals_%' ORDER BY name").all() as Array<{ name: string; sql: string }>;
    const [alice, bob] = [`alice@${NODE}`, `bob@${NODE}`];
    let s = await open();
    // The triggers as they were before 2026-12-26: a row's bytes counted whether it is archived or not.
    for (const t of triggers(s.db)) {
      const old = t.sql.replace(/\(CASE WHEN (new|old)\.archived = 0(?: AND NOT .*?)? THEN \1\.byteSize ELSE 0 END\)/g, '$1.byteSize');
      s.db.exec(`DROP TRIGGER ${t.name}; ${old}`);
    }
    await s.setMemory(row(alice, 'notes.a', { a: 1 }));
    await s.setMemory(row(alice, 'notes.b', BIG));
    await s.setMemory(row(bob, 'notes.c', { c: 1 }));
    await s.archiveMemoryByKey('notes.b', { archivedRoot: 'rec:notes.b', archivedBy: alice, archivedAt: new Date().toISOString(), match: 'exact' });
    s.db.exec(`UPDATE memory_totals SET bytes = (SELECT SUM(byteSize) FROM memory m WHERE m.ownerGaii = memory_totals.ownerGaii)`);
    expect((await s.getMemoryTotals(alice)).bytes).toBe(bytesOf({ a: 1 }) + bytesOf(BIG));
    await s.close();

    s = await open();
    expect(await s.getMemoryTotals(alice)).toEqual({ keys: 1, bytes: bytesOf({ a: 1 }) });
    expect(await s.getMemoryTotals(bob)).toEqual({ keys: 1, bytes: bytesOf({ c: 1 }) });
    await s.unarchiveMemoryByRoot('rec:notes.b');
    expect(await s.getMemoryTotals(alice)).toEqual({ keys: 2, bytes: bytesOf({ a: 1 }) + bytesOf(BIG) });
    // A mark in the totals that a count would remove: the next start does not count again.
    s.db.exec('UPDATE memory_totals SET bytes = bytes + 1');
    await s.close();
    s = await open();
    expect((await s.getMemoryTotals(bob)).bytes).toBe(bytesOf({ c: 1 }) + 1);
    await s.close();
  });
});
