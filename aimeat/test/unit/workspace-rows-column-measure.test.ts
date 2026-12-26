/**
 * @file test/unit/workspace-rows-column-measure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A measure over an index column (k1, k2, k3) of a row space, on SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL. The columns hold text. One table of texts says which of them are
 *   numbers and which number each one is, and both databases answer it: until 2026-12-26 SQLite answered
 *   no number for any of them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-rows-column-measure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59, decision D7).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, NODE, type TestStorage } from './erasure-test-kit.js';
import type { WorkspaceRowAggregateQuery, WorkspaceRowRecord } from '../../src/storage/types/workspace-rows.js';

requirePostgresWhenAsked('workspace-rows-column-measure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const nines = (n: number) => '9'.repeat(n);

/** The texts that are numbers: digits, with one minus before them and one point between them. */
const NUMBERS = [
  '0', '7', '-7', '10', '20.5', '-0.25', '007', '00.50', '0.1', '0.3', '1234567890',
  // Past what a double holds exactly: the nearest double, the same one on both databases.
  '9007199254740993', '123456789012345678901234567890.5', '0.1000000000000000055511151231257827',
  '2.50000000000000022204460492503130808472633361816406251', '179769313486231570000000000000000000000.123456789',
  // The longest text that is a number has 308 characters.
  nines(308), `-${nines(307)}`, `0.${'0'.repeat(305)}1`,
];

/** The texts that are no number, on PostgreSQL's rule. */
const NOT_NUMBERS = [
  '', ' ', 'text', 'NaN', 'Infinity', '-Infinity', 'inf', 'null', 'true',
  '+7', '--7', '-', '.', '5.', '.5', '-.5', '1.2.3', '1,5', '1 000', '1_000', '0x10', '12a', 'a12', '12-',
  '1e5', '1E5', '1.5e-7', '1e+21', ' 7', '7 ', '\t7', '7\n', '\n7', '7\n8', '٣', '７', '½',
  nines(309), nines(400), `-${nines(308)}`, `0.${'0'.repeat(306)}1`, `0.${'0'.repeat(400)}1`,
];

interface Cells { k1?: string; k2?: string; k3?: string; day?: string }

/** A row space of its own that holds these rows, and a measure over it. */
async function space(s: TestStorage, cells: Cells[]) {
  const scope = { organismId: randomUUID(), wsId: 'ws1', namespace: 'books.sales' };
  await s.appendWorkspaceRows(cells.map((c, i): WorkspaceRowRecord => {
    const time = `${c.day ?? '2026-11-02'}T09:00:00.000Z`;
    return {
      id: randomUUID(), ...scope, rowId: `r${i}`, k1: c.k1 ?? '', k2: c.k2 ?? '', k3: c.k3 ?? '',
      occurredAt: time, createdAt: time, updatedAt: time, createdBy: `alice@${NODE}`, body: {}, bytes: 2,
    };
  }));
  return (op: WorkspaceRowAggregateQuery['op'], more: Partial<WorkspaceRowAggregateQuery> = {}) =>
    s.aggregateWorkspaceRows({ ...scope, op, field: 'k1', ...more });
}

const OPS = ['sum', 'avg', 'min', 'max', 'median'] as const;

describe.each(names)('a measure over an index column: %s', which => {
  it.each(NUMBERS.map(t => [t.length > 40 ? `${t.slice(0, 12)}… (${t.length})` : t, t]))('%s is the number it says', async (_name, text) => {
    const of = await space(storageOf(which), [{ k1: text }]);
    for (const op of OPS) expect([op, await of(op)]).toEqual([op, [{ period: null, value: Number(text), rows: 1 }]]);
  });

  it('every other text is no number, and it is counted as a row', async () => {
    for (const text of NOT_NUMBERS) {
      const of = await space(storageOf(which), [{ k1: text }]);
      for (const op of OPS) expect([text, op, await of(op)]).toEqual([text, op, [{ period: null, value: null, rows: 1 }]]);
    }
  });

  it('the three columns are read alike, and a text that is no number is left out of the measure', async () => {
    const of = await space(storageOf(which), ['10', '20.5', 'n/a', '-4', '', '1e3', nines(400)].map(t => ({ k1: t, k2: t, k3: t })));
    for (const field of ['k1', 'k2', 'k3']) {
      const answer = async (op: typeof OPS[number]) => (await of(op, { field }))[0];
      expect(await answer('sum')).toEqual({ period: null, value: 26.5, rows: 7 });
      expect(await answer('avg')).toEqual({ period: null, value: 26.5 / 3, rows: 7 });
      expect(await answer('min')).toEqual({ period: null, value: -4, rows: 7 });
      expect(await answer('max')).toEqual({ period: null, value: 20.5, rows: 7 });
      expect(await answer('median')).toEqual({ period: null, value: 10, rows: 7 });
    }
  });

  it('numbers are compared as numbers, not as texts', async () => {
    const of = await space(storageOf(which), ['9', '10', '-2', '-10'].map(k1 => ({ k1 })));
    expect((await of('max'))[0].value).toBe(10);
    expect((await of('min'))[0].value).toBe(-10);
    expect((await of('median'))[0].value).toBe(3.5);
  });

  it('a period, a condition on another column and a time span work with it', async () => {
    const of = await space(storageOf(which), [
      { k1: '1', k2: 'fi', day: '2026-11-02' }, { k1: '2', k2: 'fi', day: '2026-11-02' }, { k1: 'x', k2: 'fi', day: '2026-11-03' },
      { k1: '8', k2: 'se', day: '2026-11-02' }, { k1: '16', k2: 'fi', day: '2026-12-01' },
    ]);
    const where = [{ field: 'k2', value: 'fi' }];
    expect(await of('sum', { where, period: 'day' })).toEqual([
      { period: '2026-11-02', value: 3, rows: 2 }, { period: '2026-11-03', value: null, rows: 1 }, { period: '2026-12-01', value: 16, rows: 1 },
    ]);
    expect(await of('median', { where, period: 'month' })).toEqual([
      { period: '2026-11', value: 1.5, rows: 3 }, { period: '2026-12', value: 16, rows: 1 },
    ]);
    expect(await of('max', { to: '2026-11-30T00:00:00.000Z' })).toEqual([{ period: null, value: 8, rows: 4 }]);
    // A condition still compares the column as the text it is.
    expect(await of('count', { where: [{ field: 'k1', value: '16' }] })).toEqual([{ period: null, value: 1, rows: 1 }]);
  });

  it('two of the largest numbers make no measure fail', async () => {
    const of = await space(storageOf(which), [{ k1: nines(308) }, { k1: nines(308) }]);
    expect((await of('sum'))[0].value).toBe(Infinity);
    expect((await of('max'))[0].value).toBe(Number(nines(308)));
  });
});
