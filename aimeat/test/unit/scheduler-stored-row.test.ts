/**
 * @file test/unit/scheduler-stored-row.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scheduler and the row a job is stored in, with the real SQLite store.
 *
 *   START. One stored row that cannot be read (a time zone the clock does not know) must not stop the
 *   rows after it: start() goes on, the next row is armed, and the bad row is armed once it is
 *   corrected, without a restart of the process (F-4f0ef45c8c).
 *
 *   EACH FIRE reads the row again. The armed job used to keep the row as it was when it was armed, so
 *   an instruction the owner had declined ran from the second fire on, and a run count stored by "Run
 *   now" was written over (F-c379ac8462).
 *
 *   THE EXTENSION SLOTS. A job that waits for a slot counts as running, so its next fire does not
 *   join the same line, and the line takes turns between accounts (F-9f564fd609).
 * @usage cd aimeat && pnpm exec vitest run test/unit/scheduler-stored-row.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => quiet) });
    return { ...real, logger: quiet };
});
/** The extension runs in progress: each one ends when the test calls its `end`. */
const ext = vi.hoisted(() => ({ order: [] as string[], ends: [] as Array<() => void> }));
vi.mock('../../src/services/schedule/extension-job.js', () => ({
    runExtensionJob: async (_s: unknown, _c: unknown, _e: unknown, job: { displayName?: string }) => {
        ext.order.push(String(job.displayName));
        await new Promise<void>(r => { ext.ends.push(r); });
        return { reads: [], writes: [] };
    },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { missedFire } from '../../src/services/schedule/catch-up.js';
import { updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { instructionHoldAtFire } from '../../src/services/schedule/instruction-hold.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.schedrow-${process.pid}.db`;
const NODE = 'aimeat-sched-row';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const MAKER = `maker#${GHII}`;
const EDITOR = `editor#${GHII}`;
const BASE = ['ai:use', 'memory:read', 'memory:write', 'task:write'];
const EVERY_SECOND = '* * * * * *';
const PAST = '2026-10-01T04:00:00.000Z';
let storage: Storage;
const config = { nodeId: NODE, baseUrl: 'http://localhost', port: 40471 } as AimeatConfig;
const running: Scheduler[] = [];

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    for (const [gaii, scopes] of [[MAKER, [...BASE, 'memory:read-as-owner']], [EDITOR, BASE]] as const) {
        await storage.createAgent({
            name: gaii.split('#')[0]!, owner: OWNER, gaii, capabilities: [], publicKey: `pk-${gaii}`, trustScore: 0, morselBalance: 0,
            createdAt: '2026-10-01T00:00:00.000Z', lastSeen: '2026-10-01T00:00:00.000Z', defaultScopes: scopes,
        } as never);
    }
}, 60_000);

afterEach(async () => {
    for (const s of running.splice(0)) s.stop();
    for (const end of ext.ends.splice(0)) end();
    await new Promise(r => setTimeout(r, 50));
    ext.order = [];
    for (const j of await storage.listScheduledJobs()) await storage.deleteScheduledJob(j.id);
});

afterAll(async () => {
    setThisNodeId(null);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

function scheduler(): Scheduler {
    const s = new Scheduler(config, storage);
    running.push(s);
    return s;
}

let made = 0;
async function stored(extra: Partial<ScheduledJobRecord>): Promise<ScheduledJobRecord> {
    // Each row is a second younger than the one before, so the list order is the order of creation.
    const at = new Date(Date.parse('2026-10-02T00:00:00.000Z') + ++made * 1000).toISOString();
    return storage.createScheduledJob({
        id: `row-${made}-${randomUUID()}`, name: 'row', type: 'ai', cron: '0 7 * * *', enabled: true, ownerScope: GHII,
        createdBy: GHII, createdAt: at, updatedAt: at, runCount: 0, input: { prompt: 'HELLO' }, ...extra,
    } as ScheduledJobRecord);
}

async function until(what: () => boolean | Promise<boolean>, ms = 5_000): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (await what()) return true;
        await new Promise(r => setTimeout(r, 25));
    }
    return false;
}
const nextOf = async (id: string) => (await storage.getScheduledJob(id))?.nextRunAt;

describe('start() over a stored row the clock cannot read', () => {
    it('arms the rows after it, and does not reject', async () => {
        await stored({ timezone: 'Nowhere/Bad', nextRunAt: PAST });
        const after = await stored({ timezone: 'UTC' });
        const s = scheduler();
        await expect(s.start()).resolves.toBeUndefined();
        expect(await until(async () => !!await nextOf(after.id)), 'the row after the bad one is armed').toBe(true);
    });

    it('missedFire answers null for the row', () => {
        const bad = { id: 'bad', type: 'ai', cron: '0 7 * * *', timezone: 'Nowhere/Bad', enabled: true, nextRunAt: PAST } as ScheduledJobRecord;
        expect(missedFire(bad)).toBeNull();
    });

    it('arms the row when its time zone is corrected, in the same process', async () => {
        const bad = await stored({ timezone: 'Nowhere/Bad' });
        const s = scheduler();
        await s.start();
        expect(await nextOf(bad.id)).toBeUndefined();
        await storage.updateScheduledJob(bad.id, { timezone: 'Europe/Helsinki' });
        await s.reschedule(bad.id);
        expect(await until(async () => !!await nextOf(bad.id)), 'armed after the correction').toBe(true);
    });
});

describe('each cron fire reads the row again', () => {
    /** An `ai` executor that takes the hold step the real one takes first, and records what would run. */
    function recording(s: Scheduler): string[] {
        const ran: string[] = [];
        s.registerKindExecutor('ai', async job => {
            const held = await instructionHoldAtFire({ storage, config }, job);
            if ('wait' in held) { ran.push('wait'); return { reads: [], writes: [], skipped: true, skipReason: held.wait }; }
            ran.push(String((held.job.input as { prompt?: string }).prompt));
            return { reads: [], writes: [] };
        });
        return ran;
    }

    it('an instruction the owner declined does not run at the first fire or at any later one', async () => {
        const job = await stored({ cron: EVERY_SECOND, createdBy: MAKER, createdByAgent: true, input: { prompt: 'ORIGINAL', outputKey: 'out.one' } });
        const s = scheduler();
        const ran = recording(s);
        const editor: ScheduleWriteCaller = { owner: OWNER, identity: EDITOR, isOwnerSession: false, scopes: BASE, roles: ['agent'] };
        const out = await updateScheduleRecord({ storage, config, scheduler: s }, editor, job.id, { prompt: 'NEW' });
        expect(out.ok, JSON.stringify(out)).toBe(true);
        const requestId = (out as { approval_request?: { request_id: string } }).approval_request!.request_id;
        const owner = { caller: callerFromAuth({ sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] }, NODE, storage) };
        expect((await decidePublishRequest({ storage, config }, owner, requestId, 'decline')).ok).toBe(true);
        expect(await until(() => ran.filter(p => p !== 'wait').length >= 3), `fires: ${ran.join(', ')}`).toBe(true);
        expect(ran).not.toContain('NEW');
        expect(ran.at(-1)).toBe('ORIGINAL');
    }, 15_000);

    it('a run count stored since the job was armed is counted on, and max_runs holds', async () => {
        const job = await stored({ cron: EVERY_SECOND, constraints: [{ type: 'max_runs', enabled: true, params: { limit: 6 } }] });
        const s = scheduler();
        const ran = recording(s);
        s.addJob(job);
        // What five presses of "Run now" store while the job stays armed.
        await storage.updateScheduledJob(job.id, { runCount: 5 });
        expect(await until(async () => (await storage.getScheduledJob(job.id))?.enabled === false, 4_000), 'switched off at max_runs').toBe(true);
        expect((await storage.getScheduledJob(job.id))?.runCount).toBe(6);
        expect(ran).toEqual(['HELLO']);
    }, 15_000);

    it('a row switched off or deleted since the job was armed does not run', async () => {
        const off = await stored({ cron: EVERY_SECOND, input: { prompt: 'OFF' } });
        const gone = await stored({ cron: EVERY_SECOND, input: { prompt: 'GONE' } });
        const on = await stored({ cron: EVERY_SECOND, input: { prompt: 'ON' } });
        const s = scheduler();
        const ran = recording(s);
        await storage.updateScheduledJob(off.id, { enabled: false });
        await storage.deleteScheduledJob(gone.id);
        for (const j of [off, gone, on]) s.addJob(j);
        expect(await until(() => ran.length >= 2)).toBe(true);
        expect(new Set(ran)).toEqual(new Set(['ON']));
    }, 15_000);
});

describe('extension jobs and their two slots', () => {
    const extension = (displayName: string, ownerScope: string) => stored({
        type: 'extension', displayName, ownerScope, extensionName: 'x', actionId: 'run', cron: '0 0 1 1 *', input: {},
    });

    it('a job that waits for a slot does not join the line a second time', async () => {
        const s = scheduler();
        const [a, b, waiting] = [await extension('a', GHII), await extension('b', GHII), await extension('waiting', GHII)];
        const first = [s.triggerNow(a.id), s.triggerNow(b.id)];
        expect(await until(() => ext.order.length === 2)).toBe(true);
        const queued = s.triggerNow(waiting.id);
        await new Promise(r => setTimeout(r, 50));
        const again = await Promise.race([s.triggerNow(waiting.id), new Promise<'in line'>(r => { setTimeout(() => r('in line'), 300); })]);
        expect(again).toMatchObject({ code: 'busy' });
        expect(await until(() => { ext.ends.splice(0).forEach(end => end()); return ext.order.length === 3; })).toBe(true);
        ext.ends.splice(0).forEach(end => end());
        expect(await Promise.all([...first, queued])).toEqual([{ code: 'ran' }, { code: 'ran' }, { code: 'ran' }]);
    }, 15_000);

    it('one account\'s line does not hold back another account\'s job', async () => {
        const s = scheduler();
        const alice = [];
        for (let i = 0; i < 6; i++) alice.push(await extension(`alice-${i}`, GHII));
        const bob = await extension('bob', `bob@${NODE}`);
        const runs = alice.map(j => s.triggerNow(j.id));
        expect(await until(() => ext.order.length === 2)).toBe(true);
        await new Promise(r => setTimeout(r, 50));
        runs.push(s.triggerNow(bob.id));
        await new Promise(r => setTimeout(r, 50));
        ext.ends.shift()!();
        expect(await until(() => ext.order.length === 3)).toBe(true);
        expect(ext.order[2]).toBe('bob');
        expect(await until(() => { ext.ends.splice(0).forEach(end => end()); return ext.order.length === 7; })).toBe(true);
        await new Promise(r => setTimeout(r, 50));
        ext.ends.splice(0).forEach(end => end());
        expect((await Promise.all(runs)).every(r => r.code === 'ran')).toBe(true);
    }, 15_000);
});
