/**
 * @file test/unit/schedule-occurrences.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/schedules/occurrences computes what its window needs and lets the node answer
 *   others meanwhile (security review portion 40, F-86266a8ca0; services/schedule/occurrences.ts):
 *   - a window of one day does not compute a year of runs for each schedule;
 *   - the event loop turns between two schedules, so one account's calendar does not hold the node;
 *   - the answer is the same, byte for byte, as the one the route gave before: `answerBefore` below is
 *     that computation, copied unchanged from routes/schedules.ts, and the ordinary accounts are
 *     compared with it in a day, a week, a month and the widest window.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-occurrences.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Cron } from 'croner';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { canonicalJson } from '../helpers/same-json.js';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';
import type { Scheduler } from '../../src/services/scheduler.js';
import { schedulesRouter } from '../../src/routes/schedules.js';

const DAY = 86_400_000;
const FROM = new Date('2027-03-20T10:15:00.000Z');
let node: AiUnitNode;
let base: ScheduledJobRecord;

beforeAll(async () => {
    node = await aiUnitNode({ settings: null, routers: (config, storage) => [schedulesRouter(config, storage, {} as Scheduler)] });
    base = {
        id: 'base', name: 'base', type: 'agent_task', cron: '0 7 * * *', enabled: true, ownerScope: node.owner, createdBy: node.owner, createdByAgent: false,
        input: {}, runCount: 0, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    } as unknown as ScheduledJobRecord;
});
afterAll(() => node.close());

/** Replace the account's schedules. */
async function schedules(rows: Array<Partial<ScheduledJobRecord>>): Promise<ScheduledJobRecord[]> {
    for (const job of await node.storage.listScheduledJobs({ ownerScope: node.owner })) await node.storage.deleteScheduledJob(job.id);
    for (const [i, row] of rows.entries()) await node.storage.createScheduledJob({ ...base, id: `job-${String(i).padStart(3, '0')}`, ...row });
    return node.storage.listScheduledJobs({ ownerScope: node.owner });
}
async function ask(days: number): Promise<{ status: number; text: string }> {
    const to = new Date(FROM.getTime() + days * DAY);
    const res = await fetch(`${node.base}/v1/schedules/occurrences?from=${FROM.toISOString()}&to=${to.toISOString()}`);
    return { status: res.status, text: await res.text() };
}

/** The computation of routes/schedules.ts before 2026-12-23. */
function answerBefore(jobs: ScheduledJobRecord[], from: Date, end: Date) {
    const PER_SCHEDULE = 366;
    const TOTAL_CAP = 2000;
    const FREQUENT_MIN_PER_DAY = 6;
    const occurrences: { scheduleId: string; at: string }[] = [];
    const frequent: { scheduleId: string; cron: string; intervalMinutes: number; approxPerDay: number }[] = [];
    let truncated = false;
    for (const job of jobs) {
        if (job.enabled === false) continue;
        if (!job.cron || job.cron === '@activate') continue;
        let runs: Date[];
        try {
            const opts: { timezone?: string; paused: boolean } = { paused: true };
            if (job.timezone) opts.timezone = job.timezone;
            const c = new Cron(job.cron, opts);
            runs = c.nextRuns(PER_SCHEDULE, from);
            c.stop();
        } catch { continue; }
        if (runs.length === 0) continue;
        let intervalMinutes = Infinity;
        if (runs.length >= 2) {
            const n = Math.min(runs.length, 7);
            const gaps: number[] = [];
            for (let i = 1; i < n; i++) gaps.push((runs[i]!.getTime() - runs[i - 1]!.getTime()) / 60000);
            gaps.sort((a, b) => a - b);
            intervalMinutes = gaps[Math.floor(gaps.length / 2)]!;
        }
        const approxPerDay = intervalMinutes === Infinity ? 0 : Math.round(1440 / intervalMinutes);
        if (approxPerDay >= FREQUENT_MIN_PER_DAY) {
            frequent.push({ scheduleId: job.id, cron: job.cron, intervalMinutes: Math.round(intervalMinutes), approxPerDay });
            continue;
        }
        if (occurrences.length >= TOTAL_CAP) { truncated = true; continue; }
        let hitEnd = false;
        for (const r of runs) {
            if (r.getTime() > end.getTime()) { hitEnd = true; break; }
            occurrences.push({ scheduleId: job.id, at: r.toISOString() });
            if (occurrences.length >= TOTAL_CAP) { truncated = true; break; }
        }
        if (!hitEnd && runs.length >= PER_SCHEDULE) truncated = true;
    }
    return { occurrences, frequent, truncated };
}

describe('what one calendar costs the node', () => {
    it('a window of one day computes the runs of that day, not a year of them for each schedule', async () => {
        await schedules(Array.from({ length: 20 }, (_, i) => ({ cron: `${i} 7 * * *` })));
        let computed = 0;
        const one = vi.spyOn(Cron.prototype, 'nextRun').mockImplementation(function (this: Cron, prev?: Date | string | null) {
            computed++;
            return this.nextRuns(1, prev as Date)[0] ?? null;
        });
        const enumerate = Cron.prototype.nextRuns;
        const many = vi.spyOn(Cron.prototype, 'nextRuns').mockImplementation(function (this: Cron, count: number, prev?: Date | string) {
            if (count > 1) computed += count;
            return enumerate.call(this, count, prev);
        });
        try {
            expect((await ask(1)).status).toBe(200);
        } finally { one.mockRestore(); many.mockRestore(); }
        expect(computed).toBeGreaterThan(0);
        // Seven runs say how often each one runs, and those reach past the day.
        expect(computed).toBeLessThanOrEqual(20 * 10);
    });

    it('the event loop turns between two schedules, so another request is answered meanwhile', async () => {
        await schedules(Array.from({ length: 150 }, (_, i) => ({ cron: `${i % 60} 7 * * *` })));
        let turns = 0;
        let counting = false;
        const beat = () => { if (counting) { turns++; setImmediate(beat); } };
        const list = node.storage.listScheduledJobs.bind(node.storage);
        // The last read before the computing is the one for the extensions' schedules.
        const spy = vi.spyOn(node.storage, 'listScheduledJobs').mockImplementation(async (filter) => {
            const out = await list(filter);
            if (filter?.type === 'extension') { counting = true; setImmediate(beat); }
            return out;
        });
        try {
            const res = await ask(1);
            expect((JSON.parse(res.text) as { data: { occurrences: unknown[] } }).data.occurrences).toHaveLength(150);
        } finally { counting = false; spy.mockRestore(); }
        expect(turns).toBeGreaterThanOrEqual(150);
    });
});

describe('KEPT: the answer for an ordinary account', () => {
    const ORDINARY: Array<Partial<ScheduledJobRecord>> = [
        { cron: '0 7 * * *', timezone: 'Europe/Helsinki' },
        { cron: '30 3 * * *', timezone: 'Europe/Helsinki' }, // an hour the clock change of 28 March skips
        { cron: '0 7,19 * * *', timezone: 'America/New_York' },
        { cron: '0 9 * * 1-5' },
        { cron: '15 6 * * 1', timezone: 'Asia/Tokyo' },
        { cron: '0 8 1 * *' },
        { cron: '0 8 L * *' },
        { cron: '0 12 1 1 *' },
        { cron: '0 0 29 2 *' },
        { cron: '*/15 * * * *' },
        { cron: '0 * * * *', timezone: 'Europe/Helsinki' },
        { cron: '0 */4 * * *' },
        { cron: '0 */5 * * *' },
        { cron: '0 8,12,16 * * *' },
        { cron: '30 0 7 * * *' },
        { cron: '0 0 7 1 4 * 2027' },
        { cron: '0 0 7 * * * 2027-2028' },
        { cron: '0 0 7 1 1 * 2020' },
        { cron: '2027-04-01T09:00:00' },
        { cron: '2020-04-01T09:00:00' },
        { cron: '@daily' },
        { cron: '@activate' },
        { cron: 'not a cron' },
        { cron: '0 7 * * *', enabled: false },
        { cron: '0 7 * * *', timezone: 'Nowhere/Bad' },
    ];

    it.each([1, 7, 31, 62, 400])('a window of %i days answers the same bytes as before', async (days) => {
        const jobs = await schedules(ORDINARY);
        expect(jobs).toHaveLength(ORDINARY.length);
        const end = new Date(FROM.getTime() + Math.min(days, 62) * DAY);
        const before = answerBefore(jobs, FROM, end);
        const { status, text } = await ask(days);
        expect(status).toBe(200);
        expect(canonicalJson((JSON.parse(text) as { data: unknown }).data))
            .toBe(canonicalJson({ occurrences: before.occurrences, frequent: before.frequent, from: FROM.toISOString(), to: end.toISOString(), truncated: before.truncated }));
        expect(before.occurrences.length).toBeGreaterThan(5);
        expect(before.frequent.length).toBeGreaterThan(1);
    });

    it('an account past the cap of one answer gets the same 2000 runs and the same mark', async () => {
        const jobs = await schedules(Array.from({ length: 40 }, (_, i) => ({ cron: i % 10 === 9 ? '*/5 * * * *' : `${i} 7 * * *` })));
        const end = new Date(FROM.getTime() + 62 * DAY);
        const before = answerBefore(jobs, FROM, end);
        expect(before).toMatchObject({ truncated: true });
        expect(before.occurrences).toHaveLength(2000);
        const data = (JSON.parse((await ask(62)).text) as { data: { occurrences: unknown; frequent: unknown; truncated: boolean } }).data;
        expect(canonicalJson([data.occurrences, data.frequent, data.truncated])).toBe(canonicalJson([before.occurrences, before.frequent, before.truncated]));
    });
});
