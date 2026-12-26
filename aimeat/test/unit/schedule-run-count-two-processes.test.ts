/**
 * @file test/unit/schedule-run-count-two-processes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two runs of one schedule at the same moment are both counted (security review portion
 *   61a, coherence C4). The write after a run read the run count, added one and wrote the number back,
 *   so two node processes on one database that ran the same schedule at once (a "Run now" beside its
 *   cron fire) stored 1, and a schedule with a run limit ran once more than its limit later. The count
 *   is now one increment in the database (storage incrementScheduledRunCount), and the run limit is decided on
 *   the count it answers. The use kept: one run counts one, a failed run counts nothing, and the limit
 *   turns the schedule off. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-run-count-two-processes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, coherence C4).
 */
import { describe, it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});
vi.mock('../../src/services/message/send.js', () => ({ sendDirectMessage: vi.fn(async () => ({})) }));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => ({ stored: true })) }));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { Scheduler } from '../../src/services/scheduler.js';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('schedule-run-count-two-processes');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-sched-count';

describe.each(names)('%s', (which) => {
  /** A job and `processes` schedulers on one database, each with the job's handler. */
  async function job(processes: number, opts: { limit?: number; fail?: boolean; together?: boolean } = {}) {
    const s = storageOf(which);
    const at = new Date().toISOString();
    const handler = `count-${randomUUID()}`;
    const record: ScheduledJobRecord = {
      id: `test:count-${randomUUID()}`, name: 'weekly digest', type: 'core', coreHandler: handler, cron: '0 0 1 1 *',
      enabled: true, createdBy: 'system', createdAt: at, updatedAt: at, runCount: 0,
      ...(opts.limit ? { constraints: [{ type: 'max_runs', enabled: true, params: { limit: opts.limit } }] } : {}),
    } as ScheduledJobRecord;
    await s.createScheduledJob(record);
    // The runs wait for each other, so both have read the count before either writes it.
    let started = 0;
    let all!: () => void;
    const together = new Promise<void>(r => { all = r; });
    const schedulers = Array.from({ length: processes }, () => {
      const scheduler = new Scheduler({ nodeId: NODE } as never, s);
      scheduler.registerCoreHandler(handler, async () => {
        if (++started === processes) all();
        if (opts.together !== false) await together;
        if (opts.fail) throw new Error('provider timeout');
      });
      return scheduler;
    });
    return { s, schedulers, id: record.id };
  }

  it('two processes run one schedule at once: the stored count is 2', async () => {
    const { s, schedulers, id } = await job(2);
    const outcomes = await Promise.all(schedulers.map(x => x.triggerNow(id)));
    expect(outcomes.map(o => o.code)).toEqual(['ran', 'ran']);
    expect((await s.getScheduledJob(id))?.runCount).toBe(2);
  });

  it('a run limit of 2 reached by two runs at once turns the schedule off', async () => {
    const { s, schedulers, id } = await job(2, { limit: 2 });
    await Promise.all(schedulers.map(x => x.triggerNow(id)));
    const row = await s.getScheduledJob(id);
    expect(row?.runCount).toBe(2);
    expect(row?.enabled, 'the limit is reached').toBe(false);
  });

  it('use kept: one run counts one, a failed run counts nothing, and a limit of 2 is reached by the second run', async () => {
    const one = await job(1, { limit: 2, together: false });
    expect((await one.schedulers[0].triggerNow(one.id)).code).toBe('ran');
    let row = await one.s.getScheduledJob(one.id);
    expect(row?.runCount).toBe(1);
    expect(row?.enabled).toBe(true);
    expect((await one.schedulers[0].triggerNow(one.id)).code).toBe('ran');
    row = await one.s.getScheduledJob(one.id);
    expect(row?.runCount).toBe(2);
    expect(row?.enabled).toBe(false);

    const failing = await job(1, { fail: true, together: false });
    expect((await failing.schedulers[0].triggerNow(failing.id)).code).toBe('error');
    expect((await failing.s.getScheduledJob(failing.id))?.runCount ?? 0).toBe(0);
  });
});
