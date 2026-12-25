/**
 * @file test/unit/schedule-run-clears-old-error.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schedule that failed and then succeeds shows no error (security review portion 61a,
 *   coherence C3). The write after every run sent `lastRunError: undefined` after a success, and
 *   `nextRunAt: undefined` when the job has no next fire in this process: SQLite cleared both columns,
 *   PostgreSQL skips an undefined field and kept the old error beside the new success. The use kept: a
 *   failed run stores its error, and a run of a scheduled job stores its next fire. On SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-run-clears-old-error.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, coherence C3).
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

requirePostgresWhenAsked('schedule-run-clears-old-error');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-sched-clear';

describe.each(names)('%s', (which) => {
    async function job(failFirst: number) {
        const s = storageOf(which);
        const at = new Date().toISOString();
        const handler = `flaky-${randomUUID()}`;
        const record: ScheduledJobRecord = {
            id: `test:clear-${randomUUID()}`, name: 'nightly report', type: 'core', coreHandler: handler, cron: '0 0 1 1 *',
            enabled: true, createdBy: 'system', createdAt: at, updatedAt: at,
            // A next fire stored earlier, which a run with no next fire in this process must not leave behind.
            nextRunAt: '2026-01-01T00:00:00.000Z',
        };
        await s.createScheduledJob(record);
        const scheduler = new Scheduler({ nodeId: NODE } as never, s);
        let calls = 0;
        scheduler.registerCoreHandler(handler, async () => { calls++; if (calls <= failFirst) throw new Error('provider timeout'); });
        return { s, scheduler, id: record.id };
    }

    it('a success after a failure leaves no error and no stale next fire on the row', async () => {
        const { s, scheduler, id } = await job(1);
        expect((await scheduler.triggerNow(id)).code).toBe('error');
        expect((await s.getScheduledJob(id))?.lastRunError).toContain('provider timeout');
        await scheduler.triggerNow(id);
        const row = await s.getScheduledJob(id);
        expect(row?.lastRunResult).toBe('success');
        expect(row?.lastRunError ?? null, 'the old error').toBeNull();
        expect(row?.nextRunAt ?? null, 'no next fire in this process').toBeNull();
    });

    it('use kept: a failed run stores its error, and a scheduled job stores its next fire', async () => {
        const { s, scheduler, id } = await job(5);
        await scheduler.triggerNow(id);
        const row = await s.getScheduledJob(id);
        expect(row?.lastRunResult).toBe('error');
        expect(row?.lastRunError).toContain('provider timeout');
        expect(row?.runCount ?? 0).toBe(0);

        const ok = await job(0);
        await ok.scheduler.start();
        await ok.scheduler.triggerNow(ok.id);
        ok.scheduler.stop();
        const scheduled = await ok.s.getScheduledJob(ok.id);
        expect(scheduled?.lastRunResult).toBe('success');
        expect(scheduled?.nextRunAt && scheduled.nextRunAt > new Date().toISOString(), 'the next 1 January').toBe(true);
        expect(scheduled?.runCount).toBe(1);
    });
});
