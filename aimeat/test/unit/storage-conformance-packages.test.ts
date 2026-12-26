/**
 * @file test/unit/storage-conformance-packages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The package list on both providers: without `latestPerGroup` every version is a row;
 *   with it each group is one row, the highest version (the one getLatestPublished and an install
 *   take), the other filters apply before the choice, and `total` counts groups. Each case runs on
 *   every configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-packages.test.ts
 * @version-history
 *   2026-12-26 — archivedFrom, notArchivedFrom, a listing's proposedEdit and ifUpdatedAt (migration 0200;
 *     security review portion 63, decisions U4-2 and U4-5).
 *   2026-12-05 — Initial (listPackages latestPerGroup).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, PackageRecord, TemplateListingRecord } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.conformance-packages-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-packages] providers checked: ${provs.map(p => p.name).join(', ')}`);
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

const version = (author: string, name: string, v: string, at: string, extra: Partial<PackageRecord> = {}): PackageRecord => ({
  id: randomUUID(), packageGroupId: `${name}::${author}`, name, author, authorGhii: `${author}@node`,
  version: v, changelog: '', description: `${name} ${v}`, category: 'utility', tags: [], visibility: 'public',
  status: 'published', components: [], manifest: '', createdAt: at, updatedAt: at, ...extra,
});

describe('The package list, one row per package on both providers', () => {
  it('lists every version without latestPerGroup, and the highest version of each group with it', async () => {
    const r = await onEach(async (s, p) => {
      const a = `bob${p}`;
      await s.createPackage(version(a, 'calendar', 'v2026-12-05-1910', '2026-12-05T10:00:00.000Z'));
      await s.createPackage(version(a, 'calendar', 'v2026-12-05-1910-2', '2026-12-05T10:00:01.000Z'));
      await s.createPackage(version(a, 'shifts', 'v2026-12-04-0800', '2026-12-04T08:00:00.000Z'));
      // A newer draft: the published filter keeps the published version as the group's row.
      await s.createPackage(version(a, 'shifts', 'v2026-12-06-0800', '2026-12-06T08:00:00.000Z', { status: 'draft' }));
      const every = await s.listPackages({ author: a, status: 'published', limit: 10, offset: 0 });
      const latest = await s.listPackages({ author: a, status: 'published', latestPerGroup: true, limit: 10, offset: 0 });
      const first = await s.listPackages({ author: a, status: 'published', latestPerGroup: true, limit: 1, offset: 0 });
      return {
        every: [every.total, every.packages.length],
        latest: [latest.total, latest.packages.map(x => `${x.name} ${x.version}`)],
        first: [first.total, first.packages.map(x => x.name)],
      };
    });
    expect(same(r)).toEqual({
      every: [3, 3],
      latest: [2, ['calendar v2026-12-05-1910-2', 'shifts v2026-12-04-0800']],
      first: [2, ['calendar']],
    });
  });
});

describe('What a package version and a gallery listing keep, on both providers', () => {
  it('an archived version keeps the status it had, and a list leaves out by it', async () => {
    const r = await onEach(async (s, p) => {
      const a = `carol${p}`, group = `calendar::${a}`;
      const at = '2026-12-05T10:00:00.000Z';
      const out = await s.createPackage(version(a, 'calendar', 'v1', at));
      const draft = await s.createPackage(version(a, 'calendar', 'v2', at, { status: 'draft' }));
      await s.createPackage(version(a, 'calendar', 'v3', at, { status: 'withdrawn' }));
      await s.createPackage(version(a, 'calendar', 'v4', at, { status: 'archived' }));
      // Twice: the second archive finds an archived version and keeps what the first one stored.
      for (let i = 0; i < 2; i++) { await s.archivePackage(draft.id); await s.archivePackage(out.id); }
      await s.archivePackageGroup(group);
      const kept = Object.fromEntries((await s.listVersions(group, 10, 0, { withoutContent: true })).versions.map(v => [v.version, v.archivedFrom ?? null]));
      const listed = (await s.listPackages({ author: a, status: 'archived', notArchivedFrom: ['draft', 'withdrawn'], limit: 10, offset: 0 })).packages.map(v => v.version).sort();
      const back = await s.updatePackage(draft.id, { status: 'archived', archivedFrom: 'beta', updatedAt: at });
      return { kept, listed, back: back?.archivedFrom, read: (await s.getPackageByGroupAndVersion(group, 'v2'))?.archivedFrom };
    });
    expect(same(r)).toEqual({ kept: { v1: 'published', v2: 'draft', v3: 'withdrawn', v4: null }, listed: ['v1', 'v4'], back: 'beta', read: 'beta' });
  });

  it('a listing keeps a waiting edit, is written only as it was read, and waits in the pending list', async () => {
    const r = await onEach(async (s, p) => {
      const a = `dave${p}`, at = '2026-12-05T10:00:00.000Z', later = '2026-12-05T10:00:01.000Z';
      const make = (status: TemplateListingRecord['status']) => s.createTemplateListing({
        id: randomUUID(), packageGroupId: `${randomUUID()}::${a}`, packageName: status, packageAuthor: a, publishedBy: a, publishedByGhii: `${a}@node`,
        title: status, description: 'd', screenshots: [], category: 'c', tags: [], featured: false, installCount: 0, rating: 0, reviewCount: 0,
        status, createdAt: at, updatedAt: at,
      });
      const waits = await make('listed'), plain = await make('listed'), pending = await make('pending_review');
      const edit = { state: 'waiting' as const, changes: { title: 'New', tags: ['x'] }, proposedAt: at };
      const stored = await s.updateTemplateListing(waits.id, { proposedEdit: edit, updatedAt: later }, { ifUpdatedAt: at });
      const stale = await s.updateTemplateListing(waits.id, { title: 'Stale', updatedAt: at }, { ifUpdatedAt: at });
      const names = async () => {
        const all = await s.listPendingTemplates(1000, 0);
        return [waits, plain, pending].map(l => all.some(x => x.id === l.id));
      };
      const waiting = await names();
      const read = await s.getTemplateListing(waits.id);
      await s.updateTemplateListing(waits.id, { proposedEdit: { ...edit, state: 'rejected' } });
      const rejected = await names();
      const cleared = await s.updateTemplateListing(waits.id, { proposedEdit: null });
      for (const l of [waits, plain, pending]) await s.deleteTemplateListing(l.id);
      return { stored: stored?.proposedEdit, stale, title: read?.title, updatedAt: read?.updatedAt, read: read?.proposedEdit, waiting, rejected, cleared: 'proposedEdit' in cleared! };
    });
    const edit = { state: 'waiting', changes: { title: 'New', tags: ['x'] }, proposedAt: '2026-12-05T10:00:00.000Z' };
    expect(same(r)).toEqual({
      stored: edit, stale: null, title: 'listed', updatedAt: '2026-12-05T10:00:01.000Z', read: edit,
      waiting: [true, false, true], rejected: [false, false, true], cleared: false,
    });
  });
});
