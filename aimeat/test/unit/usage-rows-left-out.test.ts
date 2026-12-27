/**
 * @file test/unit/usage-rows-left-out.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A usage read that meets its row limit answers the newest rows and says that older ones
 *   were left out, on both storage providers (security review, item E7). Before, it answered the oldest
 *   rows and said nothing, so the newest days were missing from a figure that looked whole.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-rows-left-out.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, type TestStorage } from './erasure-test-kit.js';
import type { UsageRollupDelta } from '../../src/storage/interface.js';
import { readUsageReport, readUsageRollup, USAGE_REPORT_ROWS_MAX } from '../../src/services/usage/usage-read.js';
import { getAdminAiUsage } from '../../src/services/usage/ai-usage-admin.js';

requirePostgresWhenAsked('usage-rows-left-out');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const row = (owner: string, bucket: string, app: string): UsageRollupDelta => ({
  cut: 'llm.owner.app', grain: 'day', bucket, ownerGhii: owner, actorGaii: '', appId: app, model: '', provider: '',
  surface: '', outcome: '', coordinate: '', counterpartyGhii: '',
  calls: 1, errors: 0, refusals: 0, tokensIn: 0, tokensOut: 0, costUsd: 1, unpricedCalls: 0, chargedUnits: 0,
  durationMsSum: 0, durationMsMax: 0, answerCharsSum: 0, answerCharsMax: 0, answersOverBudget: 0, actorsSeen: 0,
});
const store = (s: TestStorage, deltas: UsageRollupDelta[]) =>
  s.advanceUsageRollup({ stream: 'llm', deltas, lastTs: '2026-01-01T00:00:00.000Z', lastId: 'i' });
const DAYS = ['2026-08-01', '2026-08-02', '2026-08-03'];
const window = { from: '2026-08-01', to: '2026-08-31' };

describe.each(names)('%s', (which) => {
  const seeded = async () => {
    const s = storageOf(which); const p = await people(s);
    await store(s, DAYS.flatMap(d => ['a', 'b'].map(app => row(p.aliceGhii, d, app))));
    const read = (limit?: number) =>
      readUsageRollup(s, { cut: 'llm.owner.app', grain: 'day', ownerGhii: p.aliceGhii, ...window, limit }, 'llm');
    return { read };
  };

  it('use kept: a window that fits is read whole, oldest day first', async () => {
    const { read } = await seeded();
    for (const limit of [undefined, 6]) {
      const r = await read(limit);
      expect(r.rows.map(x => x.bucket)).toEqual([DAYS[0], DAYS[0], DAYS[1], DAYS[1], DAYS[2], DAYS[2]]);
      expect(r).toMatchObject({ rowsLeftOut: false, completeFrom: window.from });
    }
  });

  it('a window over the limit gives the newest rows, and the first day that is whole', async () => {
    const { read } = await seeded();
    // Four of six: the first day is left out, and the second is whole.
    const four = await read(4);
    expect(four.rows.map(x => x.bucket)).toEqual([DAYS[1], DAYS[1], DAYS[2], DAYS[2]]);
    expect(four).toMatchObject({ rowsLeftOut: true, completeFrom: DAYS[1] });
    // Three of six: the second day is read in part, so only the third is whole.
    const three = await read(3);
    expect(three.rows.map(x => x.bucket)).toEqual([DAYS[1], DAYS[2], DAYS[2]]);
    expect(three).toMatchObject({ rowsLeftOut: true, completeFrom: DAYS[2] });
    // One of six: no day is whole.
    expect(await read(1)).toMatchObject({ rowsLeftOut: true, completeFrom: null });
  });
});

describe('at the size of one report', () => {
  it('a report and the operator page have the newest day, and say that older use is left out', async () => {
    const s = storageOf('sqlite'); const p = await people(s);
    await store(s, [
      ...Array.from({ length: USAGE_REPORT_ROWS_MAX }, (_, i) => row(p.aliceGhii, DAYS[0], `app-${i}`)),
      row(p.aliceGhii, DAYS[1], 'newest'),
    ]);
    const report = await readUsageReport(s, { report: 'app', scope: 'owner', ownerGhii: p.aliceGhii, ...window, limit: 10, series: true });
    expect(report).toMatchObject({ rows_left_out: true, complete_from: DAYS[1], totals: { calls: USAGE_REPORT_ROWS_MAX } });
    expect(report.series.at(-1)?.bucket).toBe(DAYS[1]);
    const page = await getAdminAiUsage(s, window);
    expect(page).toMatchObject({ rows_left_out: true, complete_from: DAYS[1] });
    expect(page.days.map(d => d.date)).toContain(DAYS[1]);
    const short = await readUsageReport(s, { report: 'app', scope: 'owner', ownerGhii: p.aliceGhii, from: DAYS[1], to: window.to });
    expect(short).toMatchObject({ rows_left_out: false, complete_from: DAYS[1], totals: { calls: 1 } });
  });
});
