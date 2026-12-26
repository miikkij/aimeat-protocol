/**
 * @file test/unit/node-overlap-prerequisites.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two of the node's prerequisites for a deploy that starts the new version beside the old
 *   one and stops the old one after (wish-node-prerequisites-for-a-deploy-of-aimeat-io-without-a-gap):
 *   - The start-up @activate run (services/scheduler.ts claimActivate): a process that starts while
 *     another live process holds the lease `scheduler.activate` does not run the jobs then, and runs
 *     them once that process stops (its process lease runs out). Before 2026-12-20 it never ran them,
 *     so the new version of a deploy ran no @activate job. One process, the default, runs them at its
 *     start as before. A read of the lease that fails while it waits counts the holder as alive, so one
 *     database error does not run the jobs beside a live holder (change-prover run of 2026-12-20).
 *   - The stop's drain (config/runtime.ts shutdownTimes, AIMEAT_SHUTDOWN_DRAIN_SECONDS): the operator
 *     sets it, the default is the 5 s it was, and the last resort follows it at 20 s.
 *   "Another process" is a lease record written under another process name, as in process-lease.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-overlap-prerequisites.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, MemoryRecord, ScheduledJobRecord } from '../../src/storage/interface.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { releaseProcessLease } from '../../src/services/process-lease.js';
import { runtimeConfigFromEnv, shutdownTimes } from '../../src/config/runtime.js';
import { RUNTIME_CONFIG_FIELDS } from '../../src/services/config/internal/schema-runtime.js';

const NODE = 'aimeat-overlap-unit';
const SYSTEM = `system@${NODE}`;
const OTHER = { name: 'old-version-host:40050', boot: 'old-boot' };
const ACTIVATE_JOB = { id: 'ext-greeter-activate', cron: '@activate', enabled: true, extensionName: 'greeter' } as unknown as ScheduledJobRecord;

function memoryStorage(): { storage: Storage; rows: Map<string, MemoryRecord> } {
    const rows = new Map<string, MemoryRecord>();
    const id = (owner: string, key: string) => `${owner}::${key}`;
    const storage = {
        getMemory: async (owner: string, key: string) => rows.get(id(owner, key)) ?? null,
        setMemory: async (r: MemoryRecord) => { rows.set(id(r.ownerGaii, r.key), r); return r; },
        listMemory: async (owner: string, opts: { prefix?: string } = {}) => [...rows.values()]
            .filter(r => r.ownerGaii === owner && r.key.startsWith(opts.prefix ?? '')),
        createMemoryIfAbsent: async (r: MemoryRecord) => {
            if (rows.has(id(r.ownerGaii, r.key))) return null;
            rows.set(id(r.ownerGaii, r.key), r); return r;
        },
        setMemoryIfVersion: async (r: MemoryRecord, expected: number) => {
            if (rows.get(id(r.ownerGaii, r.key))?.version !== expected) return null;
            rows.set(id(r.ownerGaii, r.key), r); return r;
        },
        listScheduledJobs: async () => [ACTIVATE_JOB],
    } as unknown as Storage;
    return { storage, rows };
}

function put(rows: Map<string, MemoryRecord>, key: string, value: unknown): void {
    const now = new Date().toISOString();
    rows.set(`${SYSTEM}::${key}`, { key, ownerGaii: SYSTEM, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
}

/** The old version: alive while its process lease stands, and holding the start-up run. */
function oldProcessHoldsActivate(rows: Map<string, MemoryRecord>): void {
    put(rows, `lease.process.${OTHER.name}`, { ...OTHER, until: new Date(Date.now() + 60_000).toISOString(), startedAt: new Date().toISOString() });
    put(rows, 'lease.scheduler.activate', { ...OTHER, at: new Date().toISOString() });
}

/** What the old process's stop does to its lease: runs it out now (process-lease.ts releaseProcessLease). */
function oldProcessStops(rows: Map<string, MemoryRecord>): void {
    put(rows, `lease.process.${OTHER.name}`, { ...OTHER, until: new Date(Date.now() - 1).toISOString(), startedAt: new Date().toISOString() });
}

const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
    const end = Date.now() + ms;
    while (!cond() && Date.now() < end) await new Promise(r => setTimeout(r, 10));
};

function newScheduler(storage: Storage, nodeProcesses: 'single' | 'multiple') {
    const scheduler = new Scheduler({ nodeId: NODE, port: 40051, nodeProcesses } as unknown as AimeatConfig, storage);
    scheduler.setRunOptions({ activateRetryMs: 20 });
    const ran: string[] = [];
    vi.spyOn(scheduler as unknown as { runActivateJobsList(j: ScheduledJobRecord[]): Promise<void> }, 'runActivateJobsList')
        .mockImplementation(async (jobs) => { ran.push(...jobs.map(j => j.id)); });
    return { scheduler, ran };
}

afterEach(async () => { vi.restoreAllMocks(); await releaseProcessLease(); });

describe('the start-up @activate run when the new version starts beside the old one', () => {
    it('waits while the old process lives, and runs the jobs once it stops', async () => {
        const { storage, rows } = memoryStorage();
        oldProcessHoldsActivate(rows);
        const { scheduler, ran } = newScheduler(storage, 'multiple');
        await scheduler.start();
        await new Promise(r => setTimeout(r, 120));
        expect(ran).toEqual([]);

        oldProcessStops(rows);
        await until(() => ran.length > 0);
        expect(ran).toEqual([ACTIVATE_JOB.id]);
        expect((rows.get(`${SYSTEM}::lease.scheduler.activate`)?.value as { name: string }).name).toBe('' + (await import('../../src/services/process-lease.js')).thisProcess({ port: 40051 } as AimeatConfig).name);
        // Once, not on every later round.
        await new Promise(r => setTimeout(r, 120));
        expect(ran).toEqual([ACTIVATE_JOB.id]);
        scheduler.stop();
    });

    it('a failed read while it waits counts the old process as alive: no run beside it, and the run follows its stop', async () => {
        const { storage, rows } = memoryStorage();
        oldProcessHoldsActivate(rows);
        const { scheduler, ran } = newScheduler(storage, 'multiple');
        await scheduler.start();
        await new Promise(r => setTimeout(r, 60));
        // One read of the start-up lease fails while the old process still lives.
        const read = storage.getMemory.bind(storage);
        let failed = 0;
        vi.spyOn(storage, 'getMemory').mockImplementation(async (owner: string, key: string) => {
            if (key === 'lease.scheduler.activate' && failed === 0) { failed++; throw new Error('the database did not answer'); }
            return read(owner, key);
        });
        await until(() => failed > 0);
        await new Promise(r => setTimeout(r, 120));
        expect(ran).toEqual([]);
        oldProcessStops(rows);
        await until(() => ran.length > 0);
        expect(ran).toEqual([ACTIVATE_JOB.id]);
        scheduler.stop();
    });

    it('a process stopped while it waits runs nothing', async () => {
        const { storage, rows } = memoryStorage();
        oldProcessHoldsActivate(rows);
        const { scheduler, ran } = newScheduler(storage, 'multiple');
        await scheduler.start();
        await new Promise(r => setTimeout(r, 60));
        scheduler.stop();
        oldProcessStops(rows);
        await new Promise(r => setTimeout(r, 120));
        expect(ran).toEqual([]);
    });

    it('use kept: one process, the default, runs them at its start whatever lease an earlier name left', async () => {
        const { storage, rows } = memoryStorage();
        oldProcessHoldsActivate(rows);
        const { scheduler, ran } = newScheduler(storage, 'single');
        await scheduler.start();
        await until(() => ran.length > 0);
        expect(ran).toEqual([ACTIVATE_JOB.id]);
        scheduler.stop();
    });
});

describe('the stop\'s drain', () => {
    it('is 5 s by default, the operator sets it from 1 to 600 s, and the last resort is the drain plus 20 s', () => {
        expect(runtimeConfigFromEnv({}).shutdownDrainSeconds).toBe(5);
        expect(runtimeConfigFromEnv({ AIMEAT_SHUTDOWN_DRAIN_SECONDS: '60' }).shutdownDrainSeconds).toBe(60);
        expect(runtimeConfigFromEnv({ AIMEAT_SHUTDOWN_DRAIN_SECONDS: '9999' }).shutdownDrainSeconds).toBe(600);
        expect(runtimeConfigFromEnv({ AIMEAT_SHUTDOWN_DRAIN_SECONDS: '0' }).shutdownDrainSeconds).toBe(1);
        expect(runtimeConfigFromEnv({ AIMEAT_SHUTDOWN_DRAIN_SECONDS: 'soon' }).shutdownDrainSeconds).toBe(5);
        // The default keeps the old numbers: 5 s, and the last resort at 25 s under TimeoutStopSec=30.
        expect(shutdownTimes(5)).toEqual({ drainMs: 5000, hardExitMs: 25_000 });
        expect(shutdownTimes(60)).toEqual({ drainMs: 60_000, hardExitMs: 80_000 });
    });

    it('is a Config tab setting the operator changes without a restart', () => {
        const row = RUNTIME_CONFIG_FIELDS.find(f => f.dotPath === 'node.shutdown_drain_seconds')!;
        expect(row).toMatchObject({ envVar: 'AIMEAT_SHUTDOWN_DRAIN_SECONDS', type: 'number', immutable: false, range: '1-600' });
        expect(row.applies).toBeUndefined();
        expect(row.validate!(30)).toBe(true);
        expect(row.validate!(0)).toBe(false);
        expect(row.validate!(601)).toBe(false);
    });
});
