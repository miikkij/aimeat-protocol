/**
 * @file src/services/schedule/occurrences.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The times the given schedules run in a window, for the calendar (GET
 *   /v1/schedules/occurrences). Computed with croner, the library the scheduler runs on, so a shown
 *   time is the time the schedule runs.
 *
 *   A schedule that runs about every four hours or more often is summarized in `frequent`, not listed,
 *   so it does not fill the calendar. The others are listed up to the window's end, PER_SCHEDULE runs
 *   each and TOTAL_CAP together, and `truncated` says when that left some out.
 *
 *   ONLY WHAT THE ANSWER NEEDS IS COMPUTED. The first seven runs say how often a schedule runs; the rest
 *   are computed for a listed one only, and no further than the window. Until 2026-12-23 every schedule
 *   was computed 366 runs ahead before the answer was cut, so one read of a full account held the node's
 *   one thread for seconds (security review portion 40, F-86266a8ca0). Other requests are answered
 *   between two schedules.
 * @structure ScheduleOccurrences · occurrencesOf(jobs, from, end)
 * @usage const seen = await occurrencesOf(jobs, from, end);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: moved from routes/schedules.ts, computed up to the window.
 */
import type { ScheduledJobRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { cronRuns } from '../schedule-record/cron-check.js';

/** The most runs of one schedule: a year of daily runs. */
const PER_SCHEDULE = 366;
/** The most runs in one answer. */
const TOTAL_CAP = 2000;
/** A schedule that runs at least this often in a day is summarized: about every four hours. */
const FREQUENT_MIN_PER_DAY = 6;
/** How many runs say how often a schedule runs. */
const CLASSIFY_RUNS = 7;

export interface ScheduleOccurrences {
    occurrences: Array<{ scheduleId: string; at: string }>;
    frequent: Array<{ scheduleId: string; cron: string; intervalMinutes: number; approxPerDay: number }>;
    truncated: boolean;
}

/** The median gap in minutes of these runs (robust to "0 7,19 * * *"), Infinity for fewer than two. */
function medianGapMinutes(runs: Date[]): number {
    if (runs.length < 2) return Infinity;
    const gaps = runs.slice(1).map((r, i) => (r.getTime() - runs[i]!.getTime()) / 60_000).sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length / 2)]!;
}

/** The runs of the enabled `jobs` after `from` up to `end`. A schedule whose time cannot be read is left out. */
export async function occurrencesOf(jobs: readonly ScheduledJobRecord[], from: Date, end: Date): Promise<ScheduleOccurrences> {
    const out: ScheduleOccurrences = { occurrences: [], frequent: [], truncated: false };
    for (const job of jobs) {
        if (job.enabled === false || !job.cron || job.cron === '@activate') continue;
        await new Promise<void>(r => { setImmediate(r); });
        try {
            addOccurrences(out, job, from, end);
        } catch (err) {
            // No time to show; the schedule itself is untouched, and the scheduler reports it at each start.
            logger.debug('A schedule is left out of the calendar: its time cannot be computed', { jobId: job.id, error: (err as Error).message });
        }
    }
    return out;
}

function addOccurrences(out: ScheduleOccurrences, job: ScheduledJobRecord, from: Date, end: Date): void {
    const first = cronRuns(job.cron, { timezone: job.timezone, from, max: CLASSIFY_RUNS });
    if (first.length === 0) return;
    const intervalMinutes = medianGapMinutes(first);
    const approxPerDay = intervalMinutes === Infinity ? 0 : Math.round(1440 / intervalMinutes);
    if (approxPerDay >= FREQUENT_MIN_PER_DAY) {
        out.frequent.push({ scheduleId: job.id, cron: job.cron, intervalMinutes: Math.round(intervalMinutes), approxPerDay });
        return;
    }
    if (out.occurrences.length >= TOTAL_CAP) { out.truncated = true; return; }

    const last = first[first.length - 1]!;
    const runs = first.length < CLASSIFY_RUNS || last.getTime() > end.getTime()
        ? first
        : [...first, ...cronRuns(job.cron, { timezone: job.timezone, from: last, max: PER_SCHEDULE - CLASSIFY_RUNS, until: end })];
    let hitEnd = false;
    for (const run of runs) {
        if (run.getTime() > end.getTime()) { hitEnd = true; break; }
        out.occurrences.push({ scheduleId: job.id, at: run.toISOString() });
        if (out.occurrences.length >= TOTAL_CAP) { out.truncated = true; break; }
    }
    // Listed up to the cap before the window's end: some runs are left out.
    if (!hitEnd && runs.length >= PER_SCHEDULE) out.truncated = true;
}
