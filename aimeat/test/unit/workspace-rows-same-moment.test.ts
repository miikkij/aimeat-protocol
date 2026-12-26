/**
 * @file test/unit/workspace-rows-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workspace rows, security review portion 59, on SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL:
 *     - two people write one row at the same moment (append, and restore of a revision): both writes
 *       succeed, the last one wins, the replaced content is kept as a revision, and the row, the answer
 *       and the rows event say what really happened (F-63d646ffbc, F-9b6bed5acf);
 *     - one value of very many digits, and body numbers near the end of the number range, make no sum,
 *       average or median fail (F-dacb94f481).
 *   Beside each: the use that keeps working as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-rows-same-moment.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — SQLite reads a number in an index column as PostgreSQL does, so both databases
 *     give one answer here. The old lines expected no number on SQLite (portion 59, decision 7).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import {
  appendRows, listRowRevisions, readRow, restoreRowRevision, WorkspaceRowError, type RowCaller,
} from '../../src/services/workspace-rows/row-service.js';
import { systemReader } from '../../src/services/classification/reader.js';
import { onRowsAppendedEvent, offRowsAppendedEvent, type RowsAppendedEvent } from '../../src/services/event-bus.js';
import type { WorkspaceRowAggregateQuery, WorkspaceRowRecord } from '../../src/storage/types/workspace-rows.js';

requirePostgresWhenAsked('workspace-rows-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const WS = 'ws1';
const NS = 'books.notes';
const configOf = (more: Partial<AimeatConfig> = {}): AimeatConfig =>
  ({ ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', classificationMode: 'off', ...more });

/** Alice's organism with one workspace and one row space; Bob is a member with the workspace open to him. */
async function seed(s: TestStorage, more: Partial<AimeatConfig> = {}) {
  const p = await people(s);
  const org = randomUUID();
  const at = now();
  await s.createBoard({ id: `org-${org}`, name: 'Talk', visibility: `organism:${org}`, ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: at });
  await s.createOrganism({
    id: org, name: 'Books', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii, owners: [p.aliceGhii],
    admins: [p.aliceGhii], members: [p.aliceGhii, p.bobGhii], agentGaiis: [], boardId: `org-${org}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
  } as never);
  for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'admin']]) {
    await s.createMembership({ id: randomUUID(), organismId: org, ghii: name, role, status: 'active', joinedAt: at } as never);
  }
  const put = (key: string, value: unknown) => s.setMemory({
    key, ownerGaii: p.aliceGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
  await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Books', createdAt: at, createdBy: p.alice }] });
  await put(`organism.${org}.w.${WS}.meta.manifest`, {
    manifestVersion: '1', id: org, name: 'Books', kind: 'project', status: 'active',
    objectTypes: [{ name: 'notes', namespace: NS, backing: 'rows', writeRole: 'member' }],
  });
  const deps = { storage: s, config: configOf(more) };
  const inPerson = (name: string): RowCaller => ({ principal: name, identity: `${name}@${NODE}`, owner: name, roles: ['owner'], scopes: [] });
  const alice = inPerson(p.alice), bob = inPerson(p.bob);
  const reader = systemReader(deps, p.aliceGhii);
  return {
    ...p, org, deps, alice: alice, bob: bob, reader,
    append: (who: RowCaller, rows: Array<{ rowId: string; body: Record<string, unknown> }>) =>
      appendRows(deps, who, { organismId: org, wsId: WS, space: 'notes', rows }),
    row: (rowId: string) => readRow(deps, alice, org, WS, 'notes', rowId, reader),
    kept: async (rowId: string) => (await listRowRevisions(deps, alice, org, WS, 'notes', rowId, reader)).revisions,
    restore: (who: RowCaller, rowId: string, revisionId: string) =>
      restoreRowRevision(deps, who, org, WS, 'notes', rowId, revisionId, reader),
  };
}

/** The rows events of one organism while `run` runs. */
async function eventsOf(org: string, run: () => Promise<unknown>): Promise<RowsAppendedEvent[]> {
  const seen: RowsAppendedEvent[] = [];
  const on = (e: RowsAppendedEvent) => { if (e.organismId === org) seen.push(e); };
  onRowsAppendedEvent(on);
  try { await run(); } finally { offRowsAppendedEvent(on); }
  return seen;
}

describe.each(names)('two writers of one row at the same moment: %s', which => {
  it('the content that landed just before is kept, its writer stays the first author, and the answer and the event name it', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const events = await eventsOf(t.org, async () => {
      const second = t.append(t.bob, [{ rowId: 'r1', body: { text: 'from bob' } }, { rowId: 'other', body: { text: 'new' } }]);
      await held.began;
      // Alice's write of the same new row lands between the checks of Bob's call and its write.
      expect((await t.append(t.alice, [{ rowId: 'r1', body: { text: 'from alice' } }])).revisionsKept).toEqual([]);
      held.release();
      expect(await second).toMatchObject({ written: 2, rowIds: ['r1', 'other'], revisionsKept: ['r1'] });
    });
    held.restore();
    expect(await t.row('r1')).toMatchObject({ body: { text: 'from bob' }, createdBy: t.aliceGhii, updatedBy: t.bobGhii });
    const kept = await t.kept('r1');
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ body: { text: 'from alice' }, createdBy: t.aliceGhii, updatedBy: t.aliceGhii, replacedBy: t.bobGhii });
    expect(events.map(e => [e.createdBy, e.replacedRowIds])).toEqual([[t.aliceGhii, []], [t.bobGhii, ['r1']]]);
  });

  it('a row replaced meanwhile keeps the newest content, not the one read before', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    await t.append(t.alice, [{ rowId: 'r1', body: { text: 'one' } }]);
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const second = t.append(t.bob, [{ rowId: 'r1', body: { text: 'from bob' } }]);
    await held.began;
    await t.append(t.alice, [{ rowId: 'r1', body: { text: 'two' } }]);
    held.release();
    expect((await second).revisionsKept).toEqual(['r1']);
    held.restore();
    expect((await t.row('r1')).body).toEqual({ text: 'from bob' });
    expect((await t.kept('r1')).map(v => v.body)).toEqual([{ text: 'two' }]);
  });

  it('a restore beside a write keeps the content that landed just before it', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    await t.append(t.alice, [{ rowId: 'r1', body: { text: 'from alice' } }]);
    await t.append(t.bob, [{ rowId: 'r1', body: { text: 'bob one' } }]);
    const [first] = await t.kept('r1');
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const restoring = t.restore(t.alice, 'r1', first.revisionId);
    await held.began;
    await t.append(t.bob, [{ rowId: 'r1', body: { text: 'bob two' } }]);
    held.release();
    expect(await restoring).toEqual({ rowId: 'r1', restored: first.revisionId, revisionKept: true });
    held.restore();
    expect(await t.row('r1')).toMatchObject({ body: { text: 'from alice' }, createdBy: t.aliceGhii, updatedBy: t.aliceGhii });
    expect((await t.kept('r1')).map(v => v.body.text).sort()).toEqual(['bob two', 'from alice']);
  });

  it('twenty rows written by two people with nothing held: every row has one winner and one kept content', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    const ids = Array.from({ length: 20 }, (_, i) => `r${i}`);
    const [a, b] = await Promise.all([t.alice, t.bob].map(who => t.append(who, ids.map(rowId => ({ rowId, body: { by: who.identity } })))));
    // The one that wrote first replaced nothing; the other kept all of it.
    expect([a.revisionsKept.length, b.revisionsKept.length].sort((x, y) => x - y)).toEqual([0, 20]);
    const [winner, loser] = b.revisionsKept.length ? [t.bobGhii, t.aliceGhii] : [t.aliceGhii, t.bobGhii];
    for (const id of ids) {
      expect(await t.row(id)).toMatchObject({ body: { by: winner }, createdBy: loser, updatedBy: winner });
      expect((await t.kept(id)).map(v => v.body)).toEqual([{ by: loser }]);
    }
  }, 60_000);
});

describe.each(names)('what one writer alone does stays as it was: %s', which => {
  it('a writer that writes its own row again keeps no revision, and the same person is still the author', async () => {
    const t = await seed(storageOf(which));
    const first = await t.append(t.alice, [{ rowId: 'r1', body: { n: 1 } }]);
    const before = await t.row('r1');
    const events = await eventsOf(t.org, async () => {
      expect(await t.append(t.alice, [{ rowId: 'r1', body: { n: 2 } }])).toMatchObject({ written: 1, revisionsKept: [] });
    });
    expect(first.revisionsKept).toEqual([]);
    expect(events.map(e => e.replacedRowIds)).toEqual([['r1']]);
    expect(await t.row('r1')).toMatchObject({ body: { n: 2 }, createdAt: before.createdAt, createdBy: t.aliceGhii, updatedBy: t.aliceGhii });
    expect(await t.kept('r1')).toEqual([]);
  });

  it('an append of 500 rows over another person\'s 500 keeps each of them', async () => {
    const t = await seed(storageOf(which));
    const ids = Array.from({ length: 500 }, (_, i) => `r${i}`);
    expect((await t.append(t.alice, ids.map((rowId, n) => ({ rowId, body: { n } })))).revisionsKept).toEqual([]);
    const over = await t.append(t.bob, ids.map((rowId, n) => ({ rowId, body: { n: -n } })));
    expect(over).toMatchObject({ written: 500 });
    expect(over.revisionsKept).toEqual(ids);
    for (const n of [0, 250, 499]) {
      expect(await t.row(`r${n}`)).toMatchObject({ createdBy: t.aliceGhii, updatedBy: t.bobGhii });
      expect((await t.kept(`r${n}`)).map(v => v.body)).toEqual([{ n }]);
    }
  }, 60_000);

  it('a revision is put back, and what it replaced can be put back in turn', async () => {
    const t = await seed(storageOf(which));
    await t.append(t.alice, [{ rowId: 'r1', body: { text: 'from alice' } }]);
    const { createdAt } = await t.row('r1');
    await t.append(t.bob, [{ rowId: 'r1', body: { text: 'from bob' } }]);
    const [first] = await t.kept('r1');
    expect(await t.restore(t.alice, 'r1', first.revisionId)).toMatchObject({ revisionKept: true });
    expect(await t.row('r1')).toMatchObject({ body: { text: 'from alice' }, createdAt, createdBy: t.aliceGhii });
    const undo = (await t.kept('r1')).find(v => v.body.text === 'from bob')!;
    await t.restore(t.alice, 'r1', undo.revisionId);
    expect(await t.row('r1')).toMatchObject({ body: { text: 'from bob' }, createdAt, createdBy: t.aliceGhii, updatedBy: t.aliceGhii });
  });

  it('a write past the quota is refused with nothing written and nothing kept', async () => {
    const s = storageOf(which);
    const t = await seed(s, { wsRowsMaxPerWorkspace: 2 });
    await t.append(t.alice, [{ rowId: 'r1', body: { text: 'from alice' } }]);
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const late = t.append(t.bob, [{ rowId: 'r1', body: { text: 'from bob' } }]).catch((e: unknown) => e);
    await held.began;
    await t.append(t.alice, [{ rowId: 'r2', body: { text: 'fills it' } }]);
    held.release();
    const refused = await late;
    held.restore();
    expect(refused).toBeInstanceOf(WorkspaceRowError);
    expect(refused).toMatchObject({ code: 'QUOTA_EXCEEDED', statusCode: 413 });
    expect((await t.row('r1')).body).toEqual({ text: 'from alice' });
    expect(await t.kept('r1')).toEqual([]);
  });
});

describe.each(names)('a measure over the rows never fails on one number: %s', which => {
  const at = '2026-11-02T09:00:00.000Z';
  async function measured(rows: Array<{ k1?: string; amount?: unknown }>) {
    const s = storageOf(which);
    const scope = { organismId: randomUUID(), wsId: WS, namespace: NS };
    await s.appendWorkspaceRows(rows.map(({ k1, amount }, i): WorkspaceRowRecord => {
      const body = amount === undefined ? {} : { amount };
      return {
        id: randomUUID(), ...scope, rowId: `r${i}`, k1: k1 ?? '', k2: '', k3: '',
        occurredAt: at, createdAt: at, updatedAt: at, createdBy: `alice@${NODE}`, body, bytes: JSON.stringify(body).length,
      };
    }));
    return async (op: WorkspaceRowAggregateQuery['op'], field: string, period?: 'day') =>
      s.aggregateWorkspaceRows({ ...scope, op, field, ...(period ? { period } : {}) });
  }

  it('an index column of 400 digits, before or after the point, is no number', async () => {
    const of = await measured([{ k1: '10' }, { k1: '20.5' }, { k1: '9'.repeat(400) }, { k1: `0.${'0'.repeat(400)}1` }, { k1: 'text' }]);
    const want = (value: number) => [{ period: null, value, rows: 5 }];
    expect(await of('sum', 'k1')).toEqual(want(30.5));
    expect(await of('avg', 'k1')).toEqual(want(15.25));
    expect(await of('median', 'k1')).toEqual(want(15.25));
    expect(await of('min', 'k1')).toEqual(want(10));
    expect(await of('max', 'k1')).toEqual(want(20.5));
    expect(await of('sum', 'k1', 'day')).toEqual([{ ...want(30.5)[0], period: '2026-11-02' }]);
  });

  it('an index column at the largest accepted length is still a number', async () => {
    const of = await measured([{ k1: '9'.repeat(308) }, { k1: `-${'9'.repeat(307)}` }, { k1: `0.${'0'.repeat(305)}1` }]);
    expect((await of('max', 'k1'))[0].value).toBe(Number('9'.repeat(308)));
    expect((await of('sum', 'k1'))[0].value).toBe(Number('9'.repeat(308)) - Number('9'.repeat(307)));
  });

  it('body numbers near the end of the range add up without an error', async () => {
    const past = await measured([{ amount: 1e308 }, { amount: 1e308 }, { amount: 5 }]);
    expect(await past('sum', 'amount')).toEqual([{ period: null, value: Infinity, rows: 3 }]);
    expect(await past('median', 'amount')).toEqual([{ period: null, value: 1e308, rows: 3 }]);
    expect(await past('max', 'amount', 'day')).toEqual([{ period: '2026-11-02', value: 1e308, rows: 3 }]);
    // An average raised already from the squares of 1e200, far inside the range.
    const inside = await measured([{ amount: 1e200 }, { amount: 1 }]);
    expect(await inside('avg', 'amount')).toEqual([{ period: null, value: 5e199, rows: 2 }]);
    const one = await measured([{ amount: 1.5e308 }]);
    expect(await one('sum', 'amount')).toEqual([{ period: null, value: 1.5e308, rows: 1 }]);
    expect(await one('avg', 'amount', 'day')).toEqual([{ period: '2026-11-02', value: 1.5e308, rows: 1 }]);
  });

  it('normal numbers, no numbers and no rows answer as before', async () => {
    const of = await measured([{ amount: 0.1 }, { amount: 0.2 }, { amount: -7 }, { amount: 'n/a' }, {}]);
    const floats = 0.1 + 0.2 - 7;
    expect((await of('sum', 'amount'))[0].value).toBeCloseTo(floats, 12);
    expect((await of('avg', 'amount'))[0].value).toBeCloseTo(floats / 3, 12);
    expect(await of('sum', 'missing')).toEqual([{ period: null, value: null, rows: 5 }]);
    expect(await of('avg', 'missing', 'day')).toEqual([{ period: '2026-11-02', value: null, rows: 5 }]);
    const empty = await measured([]);
    expect(await empty('sum', 'amount')).toEqual([{ period: null, value: null, rows: 0 }]);
    expect(await empty('avg', 'amount')).toEqual([{ period: null, value: null, rows: 0 }]);
    expect(await empty('sum', 'amount', 'day')).toEqual([]);
  });
});
