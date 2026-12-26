/**
 * @file test/unit/workspace-rows-trim-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which rows leave a row space that has a maximum number of rows (retention.maxRows), on
 *   SQLite and, when DATABASE_URL is set, on PostgreSQL. A row counts by the earlier of when it happened
 *   (occurredAt) and when it was last written (updatedAt), so a row dated in the future leaves in its
 *   turn and never pushes the new rows out. Beside it, what stays: the stored date, the reading order,
 *   the removal order of rows dated in the past, and a row that is written again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-rows-trim-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59, decision D2).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { appendRows, type RowCaller } from '../../src/services/workspace-rows/row-service.js';
import type { WorkspaceRowRecord } from '../../src/storage/types/workspace-rows.js';

requirePostgresWhenAsked('workspace-rows-trim-order');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const WS = 'ws1';
const NS = 'books.log';
const FAR = '2099-01-01T00:00:00.000Z';
/** What new Date(...).toISOString() gives for a year past 9999: a text that sorts before every other. */
const PAST_9999 = new Date(Date.UTC(12026, 0, 1)).toISOString();
const at = (n: number): string => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A row that happened at `occurredAt`, was last written at `updatedAt` and first arrived at `createdAt`. */
interface Seeded { rowId: string; occurredAt: string; updatedAt: string; createdAt?: string; id?: string }

/** One row space of its own, filled with these rows, and the row ids it still holds in the reading order. */
async function spaceOf(s: TestStorage, rows: Seeded[]) {
  const org = randomUUID();
  const records = rows.map((r): WorkspaceRowRecord => ({
    id: r.id ?? randomUUID(), organismId: org, wsId: WS, namespace: NS, rowId: r.rowId, k1: '', k2: '', k3: '',
    occurredAt: r.occurredAt, createdAt: r.createdAt ?? r.updatedAt, updatedAt: r.updatedAt,
    createdBy: `alice@${NODE}`, body: {}, bytes: 2,
  }));
  for (let i = 0; i < records.length; i += 500) await s.appendWorkspaceRows(records.slice(i, i + 500));
  return {
    records,
    trim: (keep: number) => s.trimWorkspaceRows(org, WS, NS, keep),
    count: async () => (await s.workspaceRowUsage({ organismId: org, wsId: WS })).rows,
    listed: async () => (await s.listWorkspaceRows({ organismId: org, wsId: WS, namespace: NS, limit: 500 })).rows,
    left: async () => (await s.listWorkspaceRows({ organismId: org, wsId: WS, namespace: NS, limit: 500 })).rows.map(r => r.rowId),
  };
}

/** Bob's organism with one row space that keeps `maxRows` rows, written through the service. */
async function boundedSpace(s: TestStorage, maxRows: number) {
  const p = await people(s);
  const org = randomUUID();
  const time = now();
  await s.createBoard({ id: `org-${org}`, name: 'Talk', visibility: `organism:${org}`, ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: time });
  await s.createOrganism({
    id: org, name: 'Books', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii, owners: [p.aliceGhii],
    admins: [p.aliceGhii], members: [p.aliceGhii], agentGaiis: [], boardId: `org-${org}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: time, updatedAt: time,
  } as never);
  await s.createMembership({ id: randomUUID(), organismId: org, ghii: p.alice, role: 'creator', status: 'active', joinedAt: time } as never);
  const put = (key: string, value: unknown) => s.setMemory({
    key, ownerGaii: p.aliceGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: time, updatedAt: time,
  });
  await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Books', createdAt: time, createdBy: p.alice }] });
  await put(`organism.${org}.w.${WS}.meta.manifest`, {
    manifestVersion: '1', id: org, name: 'Books', kind: 'project', status: 'active',
    objectTypes: [{ name: 'log', namespace: NS, backing: 'rows', writeRole: 'member', retention: { maxRows } }],
  });
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', classificationMode: 'off' };
  const alice: RowCaller = { principal: p.alice, identity: p.aliceGhii, owner: p.alice, roles: ['owner'], scopes: [] };
  return {
    /** One append, in a millisecond of its own, so the order of two appends is never a tie. */
    append: async (...rows: Array<{ rowId: string; occurredAt?: string }>) => {
      await wait(5);
      return appendRows({ storage: s, config }, alice, { organismId: org, wsId: WS, space: 'log', rows: rows.map(r => ({ ...r, body: { t: 1 } })) });
    },
    left: async () => (await s.listWorkspaceRows({ organismId: org, wsId: WS, namespace: NS, limit: 500 })).rows.map(r => r.rowId),
  };
}

describe.each(names)('a row dated in the future leaves in its turn: %s', which => {
  it('it goes before the rows that were written after it', async () => {
    const space = await spaceOf(storageOf(which), [
      { rowId: 'future', occurredAt: FAR, updatedAt: at(0) },
      ...[1, 2, 3, 4].map(n => ({ rowId: `r${n}`, occurredAt: at(n), updatedAt: at(n) })),
    ]);
    expect(await space.trim(4)).toBe(1);
    expect(await space.left()).toEqual(['r4', 'r3', 'r2', 'r1']);
  });

  it('it stays while older rows are there, and it is stored and read with its own date, newest first', async () => {
    const space = await spaceOf(storageOf(which), [
      { rowId: 'future', occurredAt: FAR, updatedAt: at(3) },
      ...[1, 2, 4].map(n => ({ rowId: `r${n}`, occurredAt: at(n), updatedAt: at(n) })),
    ]);
    expect(await space.trim(2)).toBe(2);
    expect((await space.listed()).map(r => [r.rowId, r.occurredAt])).toEqual([['future', FAR], ['r4', at(4)]]);
  });

  it('a space full of future rows takes a new row and gives up its oldest arrival', async () => {
    const space = await boundedSpace(storageOf(which), 2);
    await space.append({ rowId: 'f1', occurredAt: FAR });
    await space.append({ rowId: 'f2', occurredAt: '2098-01-01T00:00:00.000Z' });
    expect((await space.append({ rowId: 'new' })).pruned).toBe(1);
    expect(await space.left()).toEqual(['f2', 'new']);
  });

  it('a year past 9999, whose text sorts before every other date, counts by its last write too', async () => {
    const space = await spaceOf(storageOf(which), [
      { rowId: 'r1', occurredAt: at(1), updatedAt: at(1) },
      { rowId: 'far', occurredAt: PAST_9999, updatedAt: at(2) },
      { rowId: 'r3', occurredAt: at(3), updatedAt: at(3) },
    ]);
    expect(await space.trim(2)).toBe(1);
    expect((await space.left()).sort()).toEqual(['far', 'r3']);
    expect(await space.trim(1)).toBe(1);
    expect(await space.left()).toEqual(['r3']);
  });
});

describe.each(names)('what stays of the removal order: %s', which => {
  it('rows dated in the past leave by when they happened, not by when they arrived', async () => {
    const space = await spaceOf(storageOf(which), [
      { rowId: 'old-mail', occurredAt: at(1), updatedAt: at(900) },
      { rowId: 'newer-mail', occurredAt: at(2), updatedAt: at(100) },
      { rowId: 'newest-mail', occurredAt: at(3), updatedAt: at(50) },
    ]);
    expect(await space.trim(2)).toBe(1);
    expect(await space.left()).toEqual(['newest-mail', 'newer-mail']);
  });

  it('a row that is written again without a date counts as new, however long ago it first arrived', async () => {
    const stored = await spaceOf(storageOf(which), [
      { rowId: 'status', occurredAt: at(9), updatedAt: at(9), createdAt: at(0) },
      ...[1, 2, 3].map(n => ({ rowId: `r${n}`, occurredAt: at(n), updatedAt: at(n) })),
    ]);
    expect(await stored.trim(2)).toBe(2);
    expect(await stored.left()).toEqual(['status', 'r3']);

    const space = await boundedSpace(storageOf(which), 3);
    await space.append({ rowId: 'status' });
    await space.append({ rowId: 'r1' });
    await space.append({ rowId: 'r2' });
    // The space is full: the append that writes the status row again and adds a row gives up r1.
    expect(await space.append({ rowId: 'status' }, { rowId: 'r3' })).toMatchObject({ written: 2, pruned: 1 });
    expect((await space.left()).sort()).toEqual(['r2', 'r3', 'status']);
  });

  it('rows of one moment leave by id, lowest first', async () => {
    const ids = ['a', 'b', 'c', 'd'].map(c => `${c}${randomUUID().slice(1)}`);
    const space = await spaceOf(storageOf(which), ids.map((id, i) => ({ id, rowId: `r${i}`, occurredAt: at(1), updatedAt: at(1) })));
    expect(await space.trim(2)).toBe(2);
    expect(await space.left()).toEqual(['r3', 'r2']);
  });

  it('the rows left are those a sort by the two times gives, for any mix of dates and any number kept', async () => {
    // A generator with a fixed seed, so a failure repeats.
    let seed = 7;
    const pick = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const rows = Array.from({ length: 300 }, (_, i): Seeded => {
      const updatedAt = at(pick(60));
      const occurredAt = [updatedAt, at(pick(60)), at(pick(60)), FAR, PAST_9999][pick(5)];
      return { rowId: `r${i}`, occurredAt, updatedAt };
    });
    const space = await spaceOf(storageOf(which), rows);
    const counted = (r: WorkspaceRowRecord) => Math.min(Date.parse(r.occurredAt), Date.parse(r.updatedAt));
    const newestFirst = [...space.records].sort((a, b) => counted(b) - counted(a) || (a.id < b.id ? 1 : -1)).map(r => r.rowId);
    for (const keep of [299, 250, 100, 7, 1]) {
      await space.trim(keep);
      expect((await space.left()).sort()).toEqual(newestFirst.slice(0, keep).sort());
    }
  });

  it('a space at or under its number loses nothing, and two trims at the same moment remove no row too many', async () => {
    const space = await spaceOf(storageOf(which), Array.from({ length: 40 }, (_, n) => ({ rowId: `r${n}`, occurredAt: at(n), updatedAt: at(n) })));
    expect(await space.trim(41)).toBe(0);
    expect(await space.trim(40)).toBe(0);
    await Promise.all([space.trim(30), space.trim(30), space.trim(30)]);
    expect(await space.count()).toBe(30);
    expect(await space.trim(0)).toBe(30);
    expect(await space.trim(0)).toBe(0);
  });

  it('one trim removes at most 5000 rows, and the next one goes on to the same end', async () => {
    const space = await spaceOf(storageOf(which), Array.from({ length: 5010 }, (_, n) => ({ rowId: `r${n}`, occurredAt: at(n), updatedAt: at(n) })));
    expect(await space.trim(3)).toBe(5000);
    expect(await space.trim(3)).toBe(7);
    expect(await space.left()).toEqual(['r5009', 'r5008', 'r5007']);
  }, 60_000);
});
