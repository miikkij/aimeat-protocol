/**
 * @file test/unit/schedule-claim-fails-no-run.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schedule whose claim fails does not run on the failed claim: the claim is tried
 *   again a limited number of times, and when none succeeds that fire is logged as skipped and the
 *   next fire comes as usual. Both paths: a cron fire and the catch-up of a fire missed while the
 *   node was down.
 *
 *   WHY. Before 2026-12-26 a claim that threw (the database did not answer) let the fire run, in
 *   services/schedule/fire-claim.ts and in the catch-up path of services/scheduler.ts. On a node with
 *   two processes on one database, one process whose claim threw and another whose claim succeeded
 *   both ran the fire (security review portion 61a, lead u002; the owner's decision of 2026-12-26).
 *
 *   The real SQLite store, with claimScheduledFire replaced by a stand-in that throws, answers false
 *   (another process won) or passes through to the store.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-claim-fails-no-run.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 61a, follow-up FA3).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});
vi.mock('../../src/services/schedule/system-fault-report.js', () => ({ reportJobFault: vi.fn(async () => {}) }));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => ({ stored: true })) }));

import { createStorage } from '../../src/storage/storage-factory.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { missedFire } from '../../src/services/schedule/catch-up.js';
import { CLAIM_ATTEMPTS, claimFailedMessage } from '../../src/services/schedule/fire-claim.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.claimfails-${process.pid}.db`;
const NODE = 'aimeat-claim-fails';
let real: Storage;
const created: string[] = [];

beforeAll(async () => {
    real = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterEach(async () => {
    while (created.length) await real.deleteScheduledJob(created.pop()!).catch(() => false);
});

afterAll(async () => {
    await (real as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

type ClaimMode = 'throws' | 'throws-once' | 'passes' | 'another-won';

/** The real store with its claim replaced; `calls` lists the fire time of every claim attempt. */
function storeWithClaim(mode: ClaimMode): { storage: Storage; calls: string[] } {
    const calls: string[] = [];
    const claim = async (id: string, fireAt: string): Promise<boolean> => {
        calls.push(fireAt);
        if (mode === 'throws') throw new Error('connection terminated unexpectedly');
        if (mode === 'throws-once' && calls.length === 1) throw new Error('connection terminated unexpectedly');
        if (mode === 'another-won') return false;
        return real.claimScheduledFire(id, fireAt);
    };
    const storage = new Proxy(real, {
        get(target, prop) {
            if (prop === 'claimScheduledFire') return claim;
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
    });
    return { storage, calls };
}

async function stored(extra: Partial<ScheduledJobRecord>): Promise<ScheduledJobRecord> {
    const now = new Date().toISOString();
    const r: ScheduledJobRecord = {
        id: `test:claim-fails-${randomUUID()}`, name: 'job', type: 'core', cron: '0 0 * * *',
        enabled: true, createdBy: 'system', createdAt: now, updatedAt: now, ...extra,
    };
    await real.createScheduledJob(r);
    created.push(r.id);
    return r;
}

function scheduler(storage: Storage): Scheduler {
    const s = new Scheduler({ nodeId: NODE } as never, storage);
    s.setRunOptions({ catchUpDelayMs: 0, claimRetryMs: 10 });
    return s;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = (list: string[]) => list.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});

describe('a cron fire', () => {
    it('whose claim throws every time does not run, is tried a limited number of times, and is logged as skipped', async () => {
        const { storage, calls } = storeWithClaim('throws');
        const job = await stored({ coreHandler: 'count', cron: '* * * * * *' });
        const s = scheduler(storage);
        let runs = 0;
        s.registerCoreHandler('count', async () => { runs++; });
        s.addJob({ ...job });
        try { await wait(1_600); } finally { s.stop(); }
        await wait(200);
        expect(runs, 'the job did not run on a failed claim').toBe(0);
        const perFire = count(calls);
        expect(Object.keys(perFire).length, 'the job fired at all').toBeGreaterThanOrEqual(1);
        for (const [fireAt, n] of Object.entries(perFire)) expect(n, `the claim of ${fireAt} was tried a limited number of times`).toBe(CLAIM_ATTEMPTS);
        const logs = await real.listExecutionLogs({ jobId: job.id });
        expect(logs.length, 'one skipped row per fire').toBe(Object.keys(perFire).length);
        for (const row of logs) expect(row.result).toBe('skipped');
        expect(logs.map(l => l.errorMessage).sort()).toEqual(Object.keys(perFire).map(claimFailedMessage).sort());
    }, 10_000);

    it('whose claim throws once and then succeeds runs once', async () => {
        const { storage, calls } = storeWithClaim('throws-once');
        const job = await stored({ coreHandler: 'count', cron: '* * * * * *' });
        const s = scheduler(storage);
        let runs = 0;
        s.registerCoreHandler('count', async () => { runs++; s.stop(); });
        s.addJob({ ...job });
        try { await wait(2_500); } finally { s.stop(); }
        expect(runs).toBe(1);
        expect(calls.length, 'the claim was tried again after it threw').toBe(2);
        expect(calls[0]).toBe(calls[1]);
        expect((await real.listExecutionLogs({ jobId: job.id })).filter(l => l.result === 'skipped')).toHaveLength(0);
    }, 10_000);

    it('use kept: a normal claim runs the job once, and a claim another process won runs nothing and is not tried again', async () => {
        const normal = storeWithClaim('passes');
        const job = await stored({ coreHandler: 'count', cron: '* * * * * *' });
        const s = scheduler(normal.storage);
        let runs = 0;
        s.registerCoreHandler('count', async () => { runs++; s.stop(); });
        s.addJob({ ...job });
        try { await wait(2_500); } finally { s.stop(); }
        expect(runs).toBe(1);
        expect(normal.calls).toHaveLength(1);

        const lost = storeWithClaim('another-won');
        const other = await stored({ coreHandler: 'count2', cron: '* * * * * *' });
        const s2 = scheduler(lost.storage);
        let runs2 = 0;
        s2.registerCoreHandler('count2', async () => { runs2++; });
        s2.addJob({ ...other });
        try { await wait(1_600); } finally { s2.stop(); }
        await wait(200);
        expect(runs2).toBe(0);
        expect(lost.calls.length).toBeGreaterThanOrEqual(1);
        for (const n of Object.values(count(lost.calls))) expect(n, 'a claim another process won is not tried again').toBe(1);
        expect(await real.listExecutionLogs({ jobId: other.id }), 'no row: the other process ran it').toHaveLength(0);
    }, 12_000);
});

describe('the catch-up of a missed fire', () => {
    const past = () => new Date(Date.now() - 2 * 86_400_000).toISOString();

    it('whose claim throws every time does not run, and each missed fire gets one skipped row that says the claim failed', async () => {
        const { storage, calls } = storeWithClaim('throws');
        const daily = await stored({ coreHandler: 'count-daily', nextRunAt: past() });
        const user = await stored({ type: 'refinery', ownerScope: `alice@${NODE}`, cron: '0 7 * * *', nextRunAt: past(), input: { prefix: 'p' } });
        const dailyAt = missedFire(daily)!.fireAt;
        const userAt = missedFire(user)!.fireAt;
        const s = scheduler(storage);
        let dailyRuns = 0;
        s.registerCoreHandler('count-daily', async () => { dailyRuns++; });
        s.registerKindExecutor('refinery', async () => ({ reads: [], writes: [] }));
        try { await s.start(); await wait(1_000); } finally { s.stop(); }
        expect(dailyRuns, 'the daily job was not caught up on a failed claim').toBe(0);
        expect(count(calls)).toEqual({ [dailyAt]: CLAIM_ATTEMPTS, [userAt]: CLAIM_ATTEMPTS });
        const dailyLogs = await real.listExecutionLogs({ jobId: daily.id });
        expect(dailyLogs.map(l => [l.result, l.errorMessage])).toEqual([['skipped', claimFailedMessage(dailyAt)]]);
        const userLogs = await real.listExecutionLogs({ jobId: user.id });
        expect(userLogs.map(l => [l.result, l.errorMessage])).toEqual([['skipped', claimFailedMessage(userAt)]]);
    }, 10_000);

    it('whose claim throws once and then succeeds runs once', async () => {
        const { storage, calls } = storeWithClaim('throws-once');
        const daily = await stored({ coreHandler: 'count-daily', nextRunAt: past() });
        const s = scheduler(storage);
        let dailyRuns = 0;
        s.registerCoreHandler('count-daily', async () => { dailyRuns++; });
        try { await s.start(); await wait(1_000); } finally { s.stop(); }
        expect(dailyRuns).toBe(1);
        expect(calls).toEqual([missedFire(daily)!.fireAt, missedFire(daily)!.fireAt]);
        expect((await real.getScheduledJob(daily.id))?.lastRunResult).toBe('success');
    }, 10_000);

    it('use kept: a normal claim runs it once, and a fire another process already claimed runs nothing', async () => {
        const normal = storeWithClaim('passes');
        const daily = await stored({ coreHandler: 'count-daily', nextRunAt: past() });
        const s = scheduler(normal.storage);
        let dailyRuns = 0;
        s.registerCoreHandler('count-daily', async () => { dailyRuns++; });
        try { await s.start(); await wait(1_000); } finally { s.stop(); }
        expect(dailyRuns).toBe(1);
        expect(normal.calls).toHaveLength(1);
        await real.deleteScheduledJob(daily.id);

        const other = await stored({ coreHandler: 'count-daily', nextRunAt: past() });
        const fireAt = missedFire(other)!.fireAt;
        expect(await real.claimScheduledFire(other.id, fireAt), 'another process claims the fire first').toBe(true);
        const passes = storeWithClaim('passes');
        const s2 = scheduler(passes.storage);
        s2.registerCoreHandler('count-daily', async () => { dailyRuns++; });
        try { await s2.start(); await wait(1_000); } finally { s2.stop(); }
        expect(dailyRuns, 'not run again').toBe(1);
        expect(passes.calls, 'tried once, not again').toEqual([fireAt]);
        expect(await real.listExecutionLogs({ jobId: other.id })).toHaveLength(0);
    }, 12_000);
});
