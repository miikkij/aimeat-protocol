/**
 * @file test/unit/schedule-write-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a schedule is asked when it is made and when it is edited
 *   (services/schedule/write.ts), with the real SQLite store:
 *   - the cron and the time zone that result from an edit are checked together, also when the edit
 *     names only one of them (F-4f0ef45c8c);
 *   - an expression over 120 characters, or with no run in the next 50 years, is refused with the
 *     reason, and the search for its next run is bounded; the year field, 29 February and a date some
 *     years ahead stay (F-bfb4acaaf2);
 *   - what a schedule stores is at most schedules.max_input_kb, and a row stored over it can still be
 *     paused, renamed, made smaller and deleted (F-5ec6a6c37e);
 *   - creates sent together do not pass schedules.max_per_owner (F-ce1de5bf43);
 *   - an app's `deliver: "owner"` does not change an agent's published definition (F-6626561621).
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-write-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => quiet) });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createScheduleRecord, deleteScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { publishCrewDef, readCrewState } from '../../src/services/crews/def-store.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';

const SQLITE_PATH = `./test/.schedlimits-${process.pid}.db`;
const NODE = 'aimeat-sched-limits';
const ghii = (name: string) => `${name}@${NODE}`;
let storage: Storage;
let config: AimeatConfig;

const person = (name: string): ScheduleWriteCaller => ({ owner: name, identity: ghii(name), isOwnerSession: true, scopes: [], roles: ['owner'] });
const deps = (over: Partial<AimeatConfig> = {}) => ({ storage, config: { ...config, ...over }, scheduler: null });
const task = (extra: Record<string, unknown> = {}) => ({ kind: 'agent_task', agent_name: 'bot', task_title: 'Tidy', cron: '0 7 * * *', ...extra });

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost' };
    for (const name of ['alice', 'bob']) {
        await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
        await storage.createAgent({
            name: 'bot', owner: name, gaii: `bot#${ghii(name)}`, capabilities: [], publicKey: `pk-bot-${name}`, trustScore: 0, morselBalance: 0,
            createdAt: '2026-10-01T00:00:00.000Z', lastSeen: '2026-10-01T00:00:00.000Z', defaultScopes: ['task:write', 'memory:write'],
        } as never);
    }
}, 60_000);

afterAll(async () => {
    setThisNodeId(null);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

async function made(extra: Record<string, unknown> = {}): Promise<ScheduledJobRecord> {
    const out = await createScheduleRecord(deps(), person('alice'), task(extra));
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out.schedule;
}
const row = async (id: string) => (await storage.getScheduledJob(id))!;

describe('an edit checks the cron and the time zone it results in', () => {
    it('a time zone the clock does not know is refused when the edit names no cron, and nothing is stored', async () => {
        const job = await made({ timezone: 'Europe/Helsinki' });
        const out = await updateScheduleRecord(deps(), person('alice'), job.id, { timezone: 'Nowhere/Bad' });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_CRON' });
        expect((out as { message: string }).message).toContain('Nowhere/Bad');
        expect((await row(job.id)).timezone).toBe('Europe/Helsinki');
    });

    it('USE KEPT: a real time zone alone, a cron alone, and the zone taken away are stored', async () => {
        const job = await made();
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { timezone: 'Asia/Tokyo' })).toMatchObject({ ok: true, schedule: { timezone: 'Asia/Tokyo', cron: '0 7 * * *' } });
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { cron: '0 8 * * *' })).toMatchObject({ ok: true, schedule: { cron: '0 8 * * *', timezone: 'Asia/Tokyo' } });
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { timezone: '' })).toMatchObject({ ok: true });
    });

    it('USE KEPT: a row stored with a time zone the clock does not know is renamed, corrected and deleted', async () => {
        const job = await made();
        await storage.updateScheduledJob(job.id, { timezone: 'Nowhere/Bad' });
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { display_name: 'Renamed' })).toMatchObject({ ok: true });
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { timezone: 'UTC' })).toMatchObject({ ok: true, schedule: { timezone: 'UTC' } });
        expect(await deleteScheduleRecord(deps(), person('alice'), job.id)).toMatchObject({ ok: true });
    });
});

describe('a cron expression is bounded', () => {
    const year = new Date().getUTCFullYear();
    const refused = async (cron: string) => {
        // Processor time of this thread: other runs on the machine do not add to it.
        const before = process.threadCpuUsage();
        const out = await createScheduleRecord(deps(), person('alice'), task({ cron }));
        const used = process.threadCpuUsage(before);
        return { out, ms: (used.user + used.system) / 1000 };
    };

    it('one with no run in the next 50 years is refused with the reason, after a short search', async () => {
        const weekdays = Array.from({ length: 24 }, (_, i) => `${31 - i}W`).join(',');
        for (const cron of [`0 0 0 ${weekdays} * +0 ${year}-9999`, '0 0 30 2 *', '0 0 0 1 1 * 9998']) {
            const { out, ms } = await refused(cron);
            expect(out, cron).toMatchObject({ ok: false, status: 400, code: 'INVALID_CRON' });
            expect((out as { message: string }).message).toContain('50 years');
            // 13 seconds for one next run before the bound; the search is now 51 years long.
            expect(ms, cron).toBeLessThan(2_000);
        }
    }, 60_000);

    it('one over 120 characters is refused with the reason', async () => {
        const { out } = await refused(`${Array.from({ length: 60 }, (_, i) => i).join(',')} 7 * * *`);
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_CRON' });
        expect((out as { message: string }).message).toContain('120');
    });

    it('USE KEPT: 29 February, a date some years ahead, the year field, a short name and @activate are taken', async () => {
        for (const cron of ['0 0 29 2 *', '0 0 29 2 +1', `0 0 9 24 12 * ${year + 8}`, `0 0 7 * * * ${year}-9999`, `0 30 7 1 1 * ${year + 1},${year + 3}`, '@daily', '@activate', '0 7 L * *']) {
            expect((await refused(cron)).out, cron).toMatchObject({ ok: true });
        }
    });

    it('USE KEPT: a stored expression that is refused now keeps its row through an edit that sends the same time', async () => {
        const job = await made();
        await storage.updateScheduledJob(job.id, { cron: '0 0 0 1 1 * 9998' });
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { cron: '0 0 0 1 1 * 9998', display_name: 'Far away' })).toMatchObject({ ok: true, schedule: { displayName: 'Far away' } });
        expect(await updateScheduleRecord(deps(), person('alice'), job.id, { enabled: false })).toMatchObject({ ok: true, schedule: { enabled: false } });
    });
});

describe('what a schedule stores has a size limit', () => {
    const limit = { scheduleMaxInputKb: 256 } as Partial<AimeatConfig>;
    const kb = (n: number) => 'x'.repeat(n * 1024);

    it('a task over the limit is refused on create and on edit, and so are oversized limits of its own', async () => {
        expect(await createScheduleRecord(deps(limit), person('alice'), task({ task_description: kb(300) }))).toMatchObject({ ok: false, status: 413, code: 'INPUT_TOO_LARGE' });
        expect(await createScheduleRecord(deps(limit), person('alice'), task({ constraints: [{ type: 'max_runs', enabled: false, params: { note: kb(300) } }] })))
            .toMatchObject({ ok: false, status: 413, code: 'INPUT_TOO_LARGE' });
        const job = await made();
        for (const patch of [{ prompt: kb(300) }, { input: { taskTemplate: { title: 'T', description: kb(300) } } }, { constraints: [{ type: 'max_runs', enabled: false, params: { note: kb(300) } }] }]) {
            expect(await updateScheduleRecord(deps(limit), person('alice'), job.id, patch)).toMatchObject({ ok: false, status: 413, code: 'INPUT_TOO_LARGE' });
        }
        expect(JSON.stringify(await row(job.id)).length).toBeLessThan(4_000);
    });

    it('USE KEPT: a prompt of 100 000 two-byte characters is taken, and 0 is no limit', async () => {
        expect(await createScheduleRecord(deps(limit), person('alice'), task({ task_description: 'ä'.repeat(100_000) }))).toMatchObject({ ok: true });
        expect(await createScheduleRecord(deps({ scheduleMaxInputKb: 0 } as Partial<AimeatConfig>), person('alice'), task({ task_description: kb(300) }))).toMatchObject({ ok: true });
    });

    it('USE KEPT: a row stored over the limit is paused, renamed, made smaller and deleted; it is not made larger', async () => {
        const job = await made();
        await storage.updateScheduledJob(job.id, { input: { taskTemplate: { title: 'T', description: kb(400) } } });
        expect(await updateScheduleRecord(deps(limit), person('alice'), job.id, { enabled: false, display_name: 'Big' })).toMatchObject({ ok: true });
        expect(await updateScheduleRecord(deps(limit), person('alice'), job.id, { prompt: kb(300) })).toMatchObject({ ok: true });
        expect(await updateScheduleRecord(deps(limit), person('alice'), job.id, { prompt: kb(350) })).toMatchObject({ ok: false, code: 'INPUT_TOO_LARGE' });
        expect(await deleteScheduleRecord(deps(limit), person('alice'), job.id)).toMatchObject({ ok: true });
    });
});

describe('schedules.max_per_owner', () => {
    it('creates sent together do not pass it, and another owner is not counted', async () => {
        const over = { scheduleMaxPerOwner: 3 };
        const results = await Promise.all(Array.from({ length: 8 }, (_, i) => createScheduleRecord(deps(over), person('bob'), task({ display_name: `S${i}` }))));
        expect(results.filter(r => r.ok)).toHaveLength(3);
        for (const r of results.filter(x => !x.ok)) expect(r).toMatchObject({ status: 409, code: 'SCHEDULE_LIMIT' });
        expect(await storage.listScheduledJobs({ ownerScope: ghii('bob') })).toHaveLength(3);
    });
});

describe('deliver: "owner" and the agent\'s published definition', () => {
    const DOC = { schema: 'aimeat.crew/v1', agents: [{ name: 'worker', role: 'Worker', goal: 'Work', backstory: 'Works', tools: ['notify'] }], tasks: [{ name: 'do', description: 'Do it', expected_output: 'Done', agent: 'worker' }] };
    const scopes = ['task:write', 'memory:write', 'workflow:write'];
    const agentRecord = async () => (await storage.getAgent(`bot#${ghii('alice')}`))!;
    const toolsNow = async () => ((await readCrewState(storage, await agentRecord())).published!.doc as unknown as typeof DOC).agents[0]!.tools;
    const publish = async () => {
        const out = await publishCrewDef(deps(), { principal: ghii('alice'), scopes: ['*'], roles: ['owner'], pipeline: 'test' }, await agentRecord(), DOC);
        expect(out.ok, JSON.stringify(out)).toBe(true);
    };
    const app = async (): Promise<ScheduleWriteCaller> => {
        const at = new Date().toISOString();
        await storage.createAppGrant({
            grantId: 'grant-1', app: 'alice/board.html', appName: 'Board', appOrigin: 'https://app.example.test', owner: 'alice', gaii: ghii('alice'), scopes, createdAt: at, lastUsedAt: at, revoked: false,
        } as never).catch(() => null);
        return { owner: 'alice', identity: ghii('alice'), isOwnerSession: false, scopes, roles: ['app'], appGrant: 'grant-1', isApp: true };
    };

    it('an app\'s schedule keeps it and the answer says so, on create and on edit', async () => {
        await publish();
        const caller = await app();
        const out = await createScheduleRecord(deps(), caller, task({ deliver: 'owner' }));
        expect(out).toMatchObject({ ok: true, schedule: { input: { taskTemplate: { deliver: 'owner' } } } });
        expect(await toolsNow()).toEqual(['notify']);
        expect((out as { warnings?: Array<{ code: string }> }).warnings).toMatchObject([{ code: 'NOTIFY_KEPT' }]);

        const plain = await createScheduleRecord(deps(), caller, task());
        if (!plain.ok) throw new Error(plain.message);
        const edited = await updateScheduleRecord(deps(), caller, plain.schedule.id, { deliver: 'owner' });
        expect(edited).toMatchObject({ ok: true, schedule: { input: { taskTemplate: { deliver: 'owner' } } }, warnings: [{ code: 'NOTIFY_KEPT' }] });
        expect(await toolsNow()).toEqual(['notify']);
    });

    it('USE KEPT: the owner and an agent of the owner take notify out of it, with no warning', async () => {
        const agent: ScheduleWriteCaller = { owner: 'alice', identity: `bot#${ghii('alice')}`, isOwnerSession: false, scopes, roles: ['agent'] };
        for (const caller of [person('alice'), agent]) {
            await publish();
            const out = await createScheduleRecord(deps(), caller, task({ deliver: 'owner' }));
            expect(out.ok).toBe(true);
            expect((out as { warnings?: unknown }).warnings).toBeUndefined();
            expect(await toolsNow()).toEqual([]);
        }
    });
});
