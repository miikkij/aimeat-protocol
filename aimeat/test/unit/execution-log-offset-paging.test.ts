/**
 * @file test/unit/execution-log-offset-paging.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The run log of the scheduled jobs read with an offset and no limit (the operator's
 *   GET /v1/admin/scheduler/execution-log?limit=0&offset=N passes limit 0): SQLite built `OFFSET ?`
 *   without `LIMIT` and refused it as a syntax error, which the route answered 500 (security review
 *   portion 61a, note of units u004/u005). Both providers now page alike: no limit reads 100, limit 0
 *   reads none, and an offset skips. The use kept: a limit and an offset page as before. On SQLite and,
 *   when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/execution-log-offset-paging.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a).
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { ExecutionLogEntry } from '../../src/storage/interface.js';

requirePostgresWhenAsked('execution-log-offset-paging');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('%s', (which) => {
  async function logOf(count: number) {
    const s = storageOf(which);
    const jobId = `job-${randomUUID()}`;
    for (let i = 0; i < count; i++) {
      await s.createExecutionLog({
        id: randomUUID(), jobId, jobName: 'nightly', type: 'core', trigger: 'cron', result: 'success', durationMs: 1,
        memoryReads: [], memoryWrites: [], createdAt: new Date(Date.UTC(2026, 11, 25, 10, 0, i)).toISOString(),
      } as ExecutionLogEntry);
    }
    return { s, jobId };
  }

  it('an offset with no limit, or with limit 0, is read and not refused', async () => {
    const { s, jobId } = await logOf(3);
    const skipped = await s.listExecutionLogs({ jobId, offset: 1 });
    expect(skipped.map(e => e.createdAt)).toEqual(['2026-12-25T10:00:01.000Z', '2026-12-25T10:00:00.000Z']);
    expect(await s.listExecutionLogs({ jobId, limit: 0, offset: 1 })).toEqual([]);
  });

  it('use kept: a limit and an offset page newest first, and no paging reads the newest', async () => {
    const { s, jobId } = await logOf(3);
    expect((await s.listExecutionLogs({ jobId, limit: 1, offset: 1 })).map(e => e.createdAt)).toEqual(['2026-12-25T10:00:01.000Z']);
    expect((await s.listExecutionLogs({ jobId, limit: 2 })).map(e => e.createdAt)).toEqual(['2026-12-25T10:00:02.000Z', '2026-12-25T10:00:01.000Z']);
    expect(await s.listExecutionLogs({ jobId })).toHaveLength(3);
    expect(await s.countExecutionLogs({ jobId })).toBe(3);
  });
});
