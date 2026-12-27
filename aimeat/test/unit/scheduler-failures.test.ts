/**
 * @file test/unit/scheduler-failures.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A failed scheduled run tells somebody, and a schedule that keeps failing stops.
 *
 *   WHY. A core job that failed left a log line and an error on its row and told nobody: the only
 *   message was a web push to the job's owner, and a core job has none. A user schedule sent that
 *   push only when push was configured, never a bell entry, and kept failing at its cadence with no
 *   limit. A core job whose handler is not registered (consent turned off after seeding) failed every
 *   ten minutes and buried real failures in the same list.
 *
 *   Fault injection with the real SQLite store: a core handler that throws, a refinery executor that
 *   throws, and a core job whose handler was never registered. The operator's message channel
 *   (message-send) and the bell (notify) are replaced by recorders.
 * @usage cd aimeat && pnpm exec vitest run test/unit/scheduler-failures.test.ts
 * @version-history
 *   2026-12-27 — A one-shot whose time comes while extensions are off or its account is deactivated is turned
 *     off with one bell entry; a repeating schedule and "Run now" are as before (security review portion U8).
 *   2026-10-19 — A one-shot schedule that fails is turned off at once, with no next run and one bell
 *     entry; a larger max_runs keeps the ordinary handling (wish a-failed-one-shot-schedule-does-not-wait-a-year).
 *   v1.0.0 — 2026-10-16 — Initial (QA audit E4-03).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

const sent: Array<{ subject: string; kind?: string; body: string }> = [];
vi.mock('../../src/services/message/send.js', () => ({
    sendDirectMessage: vi.fn(async (_deps: unknown, msg: { subject: string; kind?: string; body: string }) => { sent.push(msg); return {}; }),
}));
vi.mock('../../src/services/operators.js', () => ({
    findOperatorGhii: vi.fn(async () => 'op@aimeat-sched-fail'),
    listOperatorGhiis: vi.fn(async () => ['op@aimeat-sched-fail']),
}));
const bell: Array<{ to: string; type: string; title: string }> = [];
const bellBodies: string[] = [];
vi.mock('../../src/services/notify.js', () => ({
    notify: vi.fn(async (_s: unknown, to: string, input: { type: string; title: string; body: string }) => { bell.push({ to, type: input.type, title: input.title }); bellBodies.push(input.body); return { stored: true }; }),
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { MAX_CONSECUTIVE_FAILURES } from '../../src/services/schedule/failures.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.schedfail-${process.pid}.db`;
const NODE = 'aimeat-sched-fail';
let storage: Storage;

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

beforeEach(() => { sent.length = 0; bell.length = 0; bellBodies.length = 0; });

async function stored(extra: Partial<ScheduledJobRecord>): Promise<ScheduledJobRecord> {
    const now = new Date().toISOString();
    const record: ScheduledJobRecord = {
        id: `test:fail-${randomUUID()}`, name: 'failing job', type: 'core', cron: '0 0 1 1 *',
        enabled: true, createdBy: 'system', createdAt: now, updatedAt: now, ...extra,
    };
    await storage.createScheduledJob(record);
    return record;
}

describe('a core job that fails', () => {
    it('records the error and tells the operator once per window, however often it fails', async () => {
        const job = await stored({ type: 'core', coreHandler: 'boom' });
        const s = new Scheduler({ nodeId: NODE } as never, storage);
        s.registerCoreHandler('boom', async () => { throw new Error('the table is gone'); });

        const first = await s.triggerNow(job.id);
        const second = await s.triggerNow(job.id);

        expect(first.code).toBe('error');
        expect(second.code).toBe('error');
        const row = await storage.getScheduledJob(job.id);
        expect(row?.lastRunResult).toBe('error');
        expect(row?.lastRunError).toContain('the table is gone');
        const logs = await storage.listExecutionLogs({ jobId: job.id });
        expect(logs.map(l => l.result)).toEqual(['error', 'error']);
        expect(sent, 'one operator message for two failures in the window').toHaveLength(1);
        expect(sent[0].kind).toBe('system-fault');
        expect(sent[0].subject).toContain(job.id);
        expect(sent[0].body).toContain('the table is gone');
        expect(row?.enabled, 'a core job is never paused here').toBe(true);
    });
});

describe('a user schedule that fails', () => {
    it('tells its owner in the bell on the first failure, then pauses after the limit and says so', async () => {
        const owner = `alice@${NODE}`;
        const job = await stored({ type: 'refinery', ownerScope: owner, displayName: 'Mail sort', input: { prefix: 'x' } });
        const s = new Scheduler({ nodeId: NODE } as never, storage);
        s.registerKindExecutor('refinery', async () => { throw new Error('the mailbox refused'); });

        await s.triggerNow(job.id);
        expect(bell).toEqual([{ to: owner, type: 'schedule_failed', title: 'Schedule "Mail sort" failed' }]);

        for (let i = 2; i < MAX_CONSECUTIVE_FAILURES; i++) await s.triggerNow(job.id);
        expect(bell, 'no bell entry for every repeat of the same failure').toHaveLength(1);
        expect((await storage.getScheduledJob(job.id))?.enabled).toBe(true);

        await s.triggerNow(job.id);
        const row = await storage.getScheduledJob(job.id);
        expect(row?.enabled, `paused after ${MAX_CONSECUTIVE_FAILURES} failures in a row`).toBe(false);
        expect(bell.map(b => b.type)).toEqual(['schedule_failed', 'schedule_paused']);
        expect(sent, 'a user schedule is not an operator fault').toHaveLength(0);
    });

    it('starts the count again after a success', async () => {
        const owner = `bob@${NODE}`;
        const job = await stored({ type: 'refinery', ownerScope: owner, input: { prefix: 'y' } });
        const s = new Scheduler({ nodeId: NODE } as never, storage);
        let fail = true;
        s.registerKindExecutor('refinery', async () => { if (fail) throw new Error('flaky'); return { reads: [], writes: [] }; });

        for (let i = 1; i < MAX_CONSECUTIVE_FAILURES; i++) await s.triggerNow(job.id);
        fail = false;
        await s.triggerNow(job.id);
        fail = true;
        for (let i = 1; i < MAX_CONSECUTIVE_FAILURES; i++) await s.triggerNow(job.id);
        expect((await storage.getScheduledJob(job.id))?.enabled).toBe(true);
        expect(bell.map(b => b.type), 'a new run of failures is told once more').toEqual(['schedule_failed', 'schedule_failed']);
    });
});

describe('a one-shot schedule that fails', () => {
    // A failed run does not count toward max_runs. Before the fix the schedule stayed on, its
    // nextRunAt became croner's next fire (a year later for this day-and-month cron), and the pause
    // came only after MAX_CONSECUTIVE_FAILURES failures, five years for a yearly cron.
    const oneShot = [{ type: 'max_runs' as const, enabled: true, params: { limit: 1 } }];

    it('is turned off at once, keeps the error, shows no next run and tells its owner once', async () => {
        const owner = `carol@${NODE}`;
        const job = await stored({
            type: 'refinery', ownerScope: owner, displayName: 'Publish on 4 August', cron: '0 21 4 8 *',
            constraints: oneShot, input: { prefix: 'z' },
        });
        const s = new Scheduler({ nodeId: NODE } as never, storage);
        s.registerKindExecutor('refinery', async () => { throw new Error('the provider refused the post'); });
        s.addJob(job);
        await vi.waitFor(async () => { expect((await storage.getScheduledJob(job.id))?.nextRunAt).toBeTruthy(); });

        const out = await s.triggerNow(job.id);

        expect(out.code).toBe('error');
        const row = await storage.getScheduledJob(job.id);
        expect(row?.enabled, 'a failed one-shot does not stay on').toBe(false);
        expect(row?.nextRunAt, 'a schedule that is off has no next run').toBeUndefined();
        expect(row?.lastRunResult).toBe('error');
        expect(row?.lastRunError).toContain('the provider refused the post');
        expect(row?.runCount ?? 0, 'a failed run is not counted').toBe(0);
        expect(bell, 'one bell entry, not a failure and a pause').toEqual([{ to: owner, type: 'schedule_failed', title: 'Schedule "Publish on 4 August" failed' }]);
        s.removeJob(job.id);
    });

    it('a schedule with a larger max_runs keeps its ordinary failure handling', async () => {
        const owner = `dave@${NODE}`;
        const job = await stored({
            type: 'refinery', ownerScope: owner, cron: '0 21 * * *',
            constraints: [{ type: 'max_runs', enabled: true, params: { limit: 3 } }], input: { prefix: 'w' },
        });
        const s = new Scheduler({ nodeId: NODE } as never, storage);
        s.registerKindExecutor('refinery', async () => { throw new Error('flaky'); });

        await s.triggerNow(job.id);
        expect((await storage.getScheduledJob(job.id))?.enabled).toBe(true);
        expect(bell.map(b => b.type)).toEqual(['schedule_failed']);
    });
});

describe('a one-shot schedule whose time comes while it cannot run', () => {
    // Its next fire is a year away, so a skip with no notice lost the run (security review portion U8).
    const oneShot = [{ type: 'max_runs' as const, enabled: true, params: { limit: 1 } }];
    const fire = (s: Scheduler, job: ScheduledJobRecord) =>
        (s as unknown as { executeJob(j: ScheduledJobRecord, t: string): Promise<{ code: string }> }).executeJob(job, 'cron');
    const now = () => new Date().toISOString();
    const account = (name: string, disabledAt: string | null) => storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now(), disabledAt } as never);
    const extensionJob = async (owner: string, extra: Partial<ScheduledJobRecord>) => {
        await account(owner, null);
        await storage.createExtension({
            name: `${owner}-probe`, version: '1.0.0', description: 'p', author: owner, status: 'active', requiredApis: [], actions: [], config: {},
            limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] }, installedBy: owner, installedAt: now(),
        } as never);
        return stored({ type: 'extension', extensionName: `${owner}-probe`, actionId: 'go', input: {}, displayName: 'Send the greeting', ownerScope: `${owner}@${NODE}`, ...extra });
    };
    const off = () => new Scheduler({ nodeId: NODE, extensionsEnabled: false } as never, storage);

    it('is turned off with one bell entry when the operator has turned extensions off', async () => {
        const job = await extensionJob('erin', { constraints: oneShot });
        expect((await fire(off(), job)).code).toBe('stopped');
        const row = await storage.getScheduledJob(job.id);
        expect(row?.enabled).toBe(false);
        expect(row?.nextRunAt).toBeUndefined();
        expect(bell).toEqual([{ to: `erin@${NODE}`, type: 'schedule_paused', title: 'Schedule "Send the greeting" was paused' }]);
        expect(bellBodies.at(-1)).toMatch(/set to run once.*could not run at its time.*AIMEAT_EXTENSIONS_ENABLED/);
        expect((await storage.listExecutionLogs({ jobId: job.id })).map(l => l.result)).toEqual(['skipped']);
    });

    it('is turned off with one bell entry when its account is deactivated', async () => {
        await account('frank', now());
        const job = await stored({ type: 'refinery', ownerScope: `frank@${NODE}`, displayName: 'Post once', constraints: oneShot, input: { prefix: 'q' } });
        expect((await fire(new Scheduler({ nodeId: NODE } as never, storage), job)).code).toBe('stopped');
        expect((await storage.getScheduledJob(job.id))?.enabled).toBe(false);
        expect(bell.map(b => b.type)).toEqual(['schedule_paused']);
        expect(bellBodies.at(-1)).toContain('The account was deactivated at that time.');
        expect(bellBodies.at(-1)).not.toContain('They run again');
    });

    it('KEPT: "Run now" at such a time answers why and leaves it on, and a repeating schedule stays on, both with no bell entry', async () => {
        const once = await extensionJob('grace', { constraints: oneShot });
        expect((await off().triggerNow(once.id)).code).toBe('stopped');
        const daily = await extensionJob('heidi', { cron: '0 9 * * *' });
        await fire(off(), daily);
        for (const id of [once.id, daily.id]) expect((await storage.getScheduledJob(id))?.enabled).toBe(true);
        expect(bell).toEqual([]);
    });
});

describe('a core job whose handler is not registered', () => {
    it('is skipped without an error row, a fault message or a change to its row', async () => {
        const job = await stored({ type: 'core', coreHandler: 'consent-expiry-off' });
        const s = new Scheduler({ nodeId: NODE } as never, storage);

        const a = await s.triggerNow(job.id);
        await s.triggerNow(job.id);

        expect(a.code).toBe('error');
        expect(a.detail).toContain('turned off');
        expect(await storage.listExecutionLogs({ jobId: job.id })).toHaveLength(0);
        expect(sent).toHaveLength(0);
        const row = await storage.getScheduledJob(job.id);
        expect(row?.lastRunResult).toBeUndefined();
    });
});
