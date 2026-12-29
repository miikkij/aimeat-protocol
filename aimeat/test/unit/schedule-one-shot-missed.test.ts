/**
 * @file test/unit/schedule-one-shot-missed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schedule set to run once whose time passes without a run is turned off and its owner
 *   gets one bell entry, in the cases the scheduler handles outside a run: the database does not answer
 *   the fire's claim or the read of its row, the node was down at that time, and the node shut down in
 *   the middle of the run. It stayed on with its next fire a year away, and its log line promised a next run.
 *   A repeating schedule in each case stays on, with its log line and no bell entry.
 *
 *   The real SQLite store; the claim is replaced where the case is a database that does not answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-one-shot-missed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, I-2).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});
const bell: Array<{ to: string; type: string; body: string }> = [];
vi.mock('../../src/services/notify.js', () => ({
    notify: vi.fn(async (_s: unknown, to: string, input: { type: string; body: string }) => { bell.push({ to, type: input.type, body: input.body }); return { stored: true }; }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import { Scheduler } from '../../src/services/scheduler.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.schedonce-${process.pid}.db`;
const NODE = 'aimeat-sched-once';
const ALICE = `alice@${NODE}`;
const ONCE = [{ type: 'max_runs' as const, enabled: true, params: { limit: 1 } }];
const YEARLY = '0 9 1 1 *';
const DAILY = '0 9 * * *';
let real: Storage;
const created: string[] = [];

beforeAll(async () => { real = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }); }, 60_000);
afterEach(async () => {
    bell.length = 0;
    while (created.length) await real.deleteScheduledJob(created.pop()!).catch(() => false);
});
afterAll(async () => {
    await (real as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

async function stored(extra: Partial<ScheduledJobRecord>): Promise<ScheduledJobRecord> {
    const now = new Date().toISOString();
    const r: ScheduledJobRecord = {
        id: `test:once-${randomUUID()}`, name: 'job', type: 'refinery', displayName: 'Send the greeting', ownerScope: ALICE, cron: YEARLY,
        input: { prefix: 'p' }, enabled: true, createdBy: ALICE, createdAt: now, updatedAt: now, ...extra,
    };
    await real.createScheduledJob(r);
    created.push(r.id);
    return r;
}

/** The store with a claim that never gets an answer. */
const noClaim = (): Storage => new Proxy(real, {
    get(target, prop) {
        if (prop === 'claimScheduledFire') return async () => { throw new Error('connection terminated unexpectedly'); };
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
});

let runs = 0;
function scheduler(storage: Storage): Scheduler {
    runs = 0;
    const s = new Scheduler({ nodeId: NODE } as never, storage);
    s.setRunOptions({ catchUpDelayMs: 0, claimRetryMs: 5 });
    s.registerKindExecutor('refinery', async () => { runs++; return { reads: [], writes: [] }; });
    return s;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const past = () => new Date(Date.now() - 2 * 3_600_000).toISOString();
const logOf = async (id: string) => (await real.listExecutionLogs({ jobId: id })).map(l => ({ result: l.result, text: l.errorMessage ?? '' }));

/** Starts a scheduler on `storage`, lets it handle the missed fires, and stops it. */
async function startAndStop(storage: Storage): Promise<void> {
    const s = scheduler(storage);
    try { await s.start(); await wait(500); } finally { s.stop(); }
}

/** The schedule is off with no next run, its owner has one bell entry, and its log promises no run. */
async function expectOff(id: string, why: RegExp): Promise<void> {
    const row = await real.getScheduledJob(id);
    expect(row?.enabled).toBe(false);
    expect(row?.nextRunAt).toBeUndefined();
    expect(bell.map(b => [b.to, b.type])).toEqual([[ALICE, 'schedule_paused']]);
    expect(bell[0].body).toMatch(/set to run once.*could not run at its time/);
    expect(bell[0].body).toMatch(why);
    const log = await logOf(id);
    expect(log.map(l => l.result)).toEqual(['skipped']);
    expect(log[0].text).not.toContain('The next run happens at its time');
}

describe('a schedule set to run once', () => {
    it('whose claim the database does not answer is turned off, with one bell entry', async () => {
        const job = await stored({ cron: '* * * * * *', constraints: ONCE });
        const s = scheduler(noClaim());
        s.addJob({ ...job });
        try { await wait(1_600); } finally { s.stop(); }
        expect(runs).toBe(0);
        await expectOff(job.id, /could not reserve the run/);
    }, 10_000);

    it('whose time passed while the node was down is turned off, with one bell entry', async () => {
        const job = await stored({ constraints: ONCE, nextRunAt: past() });
        await startAndStop(real);
        expect(runs).toBe(0);
        await expectOff(job.id, /The server was not running at/);
    }, 10_000);

    it('whose missed fire cannot be claimed at start is turned off, with one bell entry', async () => {
        const job = await stored({ constraints: ONCE, nextRunAt: past() });
        await startAndStop(noClaim());
        expect(runs).toBe(0);
        await expectOff(job.id, /could not reserve the run/);
    }, 10_000);

    it('whose run the node\'s shutdown cut is turned off as a failed run, with one bell entry', async () => {
        const job = await stored({ constraints: ONCE });
        const s = scheduler(real);
        s.registerKindExecutor('refinery', () => new Promise(() => { /* never */ }));
        void s.triggerNow(job.id);
        await wait(100);
        expect(await s.shutdown(100)).toEqual([job.id]);
        const row = await real.getScheduledJob(job.id);
        expect(row?.enabled).toBe(false);
        expect(bell.map(b => [b.to, b.type])).toEqual([[ALICE, 'schedule_failed']]);
        expect(bell[0].body).toContain('The node shut down while this run was in progress');
    }, 10_000);

    it('whose row the database does not give at its time is turned off, with one bell entry', async () => {
        const job = await stored({ cron: '* * * * * *', constraints: ONCE });
        let reads = 0;
        const s = scheduler(new Proxy(real, {
            get(target, prop) {
                const value = Reflect.get(target, prop, target) as unknown;
                if (typeof value !== 'function') return value;
                const call = (value as (...a: unknown[]) => unknown).bind(target);
                return prop === 'getScheduledJob' && reads++ === 0 ? async () => { throw new Error('connection terminated unexpectedly'); } : call;
            },
        }));
        s.addJob({ ...job });
        try { await wait(1_600); } finally { s.stop(); }
        expect(runs).toBe(0);
        await expectOff(job.id, /could not read the schedule/);
    }, 10_000);

    it('that its owner turned off while the claim was tried gets no bell entry', async () => {
        const job = await stored({ cron: '* * * * * *', constraints: ONCE });
        const s = scheduler(noClaim());
        s.addJob({ ...job });
        await real.updateScheduledJob(job.id, { enabled: false });
        try { await wait(1_300); } finally { s.stop(); }
        expect(bell).toEqual([]);
    }, 10_000);
});

describe('the uses that stay', () => {
    it('a repeating schedule stays on after a failed claim, a missed fire and a shutdown, and says when it runs next', async () => {
        const second = await stored({ cron: '* * * * * *' });
        const s = scheduler(noClaim());
        s.addJob({ ...second });
        try { await wait(1_300); } finally { s.stop(); }
        expect((await logOf(second.id))[0].text).toMatch(/could not reserve the run.*The next run happens at its time\.$/);
        await real.updateScheduledJob(second.id, { cron: DAILY });

        const daily = await stored({ cron: DAILY, nextRunAt: past() });
        const few = await stored({ cron: DAILY, nextRunAt: past(), constraints: [{ type: 'max_runs', enabled: true, params: { limit: 3 } }] });
        await startAndStop(real);
        for (const id of [daily.id, few.id]) {
            expect(await logOf(id)).toEqual([{ result: 'skipped', text: expect.stringMatching(/^Missed: .*The next run happens at its time\.$/) as unknown as string }]);
        }

        const cut = await stored({ cron: DAILY });
        const s2 = scheduler(real);
        s2.registerKindExecutor('refinery', () => new Promise(() => { /* never */ }));
        void s2.triggerNow(cut.id);
        await wait(100);
        await s2.shutdown(100);

        for (const id of [second.id, daily.id, few.id, cut.id]) expect((await real.getScheduledJob(id))?.enabled).toBe(true);
        expect(bell).toEqual([]);
    }, 15_000);

    it('a schedule set to run once runs at its time, once, and is off after it', async () => {
        const job = await stored({ cron: '* * * * * *', constraints: ONCE });
        const s = scheduler(real);
        s.addJob({ ...job });
        try { await wait(2_300); } finally { s.stop(); }
        expect(runs).toBe(1);
        expect((await real.getScheduledJob(job.id))?.enabled).toBe(false);
        expect((await logOf(job.id)).map(l => l.result)).toEqual(['success']);
    }, 10_000);

    it('a schedule set to run once whose time is still ahead stays on over a restart', async () => {
        const job = await stored({ constraints: ONCE, nextRunAt: new Date(Date.now() + 86_400_000).toISOString() });
        await startAndStop(real);
        expect((await real.getScheduledJob(job.id))?.enabled).toBe(true);
        expect(bell).toEqual([]);
        expect(await logOf(job.id)).toEqual([]);
    }, 10_000);
});
