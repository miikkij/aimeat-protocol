/**
 * @file src/services/schedule-record/load-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two operator limits on what one owner may load the shared scheduler with: how many
 *   schedules the owner keeps (schedules.max_per_owner) and the shortest gap between two runs of a
 *   schedule (schedules.min_interval_seconds). Every fire, a skipped one included, writes a log row and
 *   sends a change event, so many per-second schedules from one account loaded the database and the
 *   event bus every other account uses (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-2).
 *
 *   Both are asked when a schedule is made, and the gap again when an edit gives it a new time. A
 *   schedule that exists keeps firing as it is, and an edit that keeps its time asks nothing, so
 *   nothing stored before the limits needs marking. Each limit is off at 0; the defaults (1000
 *   schedules, 60 seconds) keep every once-a-minute schedule and every documented use working.
 *
 *   A third limit is on what one schedule stores (schedules.max_input_kb, 256 kB): the row is read whole
 *   at every fire and every list. A row over it goes on working.
 * @structure scheduleIntervalRefusal(cron, timezone, config) · scheduleCountRefusal(storage, ownerScope, config, without) ·
 *   inScheduleCountOrder(storage, config, ownerScope, fn) · scheduleSizeRefusal(content, config, before)
 * @usage
 *   const bad = scheduleIntervalRefusal(cron, tz, config) ?? await scheduleCountRefusal(storage, owner, config);
 * @version-history
 *   2026-12-27 — scheduleCountRefusal asks the account's own limit (consumer accounts phase 6).
 *   2026-12-23 — scheduleCountRefusal leaves out the schedules a new one replaces (security review portion 40, C4).
 *   2026-12-23 — scheduleSizeRefusal: what one schedule stores has a limit (security review portion 40,
 *     F-5ec6a6c37e). inScheduleCountOrder: the count and the insert of one owner run one at a time
 *     (F-ce1de5bf43). The runs of the gap come from cronRuns, whose search is bounded (F-bfb4acaaf2).
 *   2026-10-31 — Initial (secaudit2026oct31w2 round 10, f-2026aug-dos-ratelimit-2).
 */
import type { AimeatConfig } from '../../config.js';
import type { ScheduledJobRecord, Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { RunLock } from '../process/run-lock.js';
import { cronRuns } from './cron-check.js';

export interface ScheduleLoadRefusal {
    status: number;
    code: 'SCHEDULE_TOO_FREQUENT' | 'SCHEDULE_LIMIT' | 'INPUT_TOO_LARGE';
    message: string;
}

/** How many coming runs are compared. A cron whose short gap only shows later than this is rare. */
const RUNS_COMPARED = 20;

/** The shortest gap in seconds between the next RUNS_COMPARED runs, or null when there are fewer than two. */
function shortestGapSeconds(cron: string, timezone?: string): number | null {
    let runs: Date[];
    try {
        runs = cronRuns(cron, { timezone, from: new Date(), max: RUNS_COMPARED });
    } catch (err) {
        // checkScheduleGate has already refused an expression croner cannot read.
        logger.warn('schedule load limits: unreadable cron, the gate answers for it', { error: String(err) });
        return null;
    }
    let shortest: number | null = null;
    for (let i = 1; i < runs.length; i++) {
        const gap = (runs[i].getTime() - runs[i - 1].getTime()) / 1000;
        if (shortest === null || gap < shortest) shortest = gap;
    }
    return shortest;
}

/**
 * The refusal for a cron that runs more often than schedules.min_interval_seconds allows, or null.
 * `@activate` runs once per activation and is never refused.
 */
export function scheduleIntervalRefusal(
    cron: string, timezone: string | undefined, config: Pick<AimeatConfig, 'scheduleMinIntervalSeconds'>,
): ScheduleLoadRefusal | null {
    const min = config.scheduleMinIntervalSeconds;
    if (!min || cron === '@activate') return null;
    const gap = shortestGapSeconds(cron, timezone);
    if (gap === null || gap >= min) return null;
    return {
        status: 400, code: 'SCHEDULE_TOO_FREQUENT',
        message: `This schedule would run every ${gap} seconds, and on this node a schedule runs at most once every ${min} seconds. `
            + `Give it a time that runs less often (with ${min} seconds, "* * * * *" runs once a minute). `
            + 'The operator sets this limit (schedules.min_interval_seconds).',
    };
}

/**
 * The refusal for a new schedule past schedules.max_per_owner, or null. Counts every schedule under the
 * owner's scope: the owner's own, their agents' and their apps'. `without` names the schedules the new
 * one takes the place of (a data product's new time), which are not counted.
 */
export async function scheduleCountRefusal(
    storage: Storage, ownerScope: string, config: AimeatConfig, without: readonly string[] = [],
): Promise<ScheduleLoadRefusal | null> {
    const max = (await limitsFor({ storage, config }, ownerScope)).scheduleMaxPerOwner;
    if (!max) return null;
    const held = (await storage.listScheduledJobs({ ownerScope })).filter(j => !without.includes(j.id)).length;
    if (held < max) return null;
    return {
        status: 409, code: 'SCHEDULE_LIMIT',
        message: `This account has ${held} schedules, and one owner may keep ${max} on this node. `
            + 'Delete one you no longer need (DELETE /v1/schedules/<id>, or aimeat_schedule_delete) and make this one again. '
            + 'The operator sets this limit (schedules.max_per_owner).',
    };
}

const locks = new WeakMap<Storage, RunLock>();

/**
 * Count and store one owner's new schedules one request at a time. Twelve creates sent together each
 * counted before any was stored, so all twelve passed a limit of three (security review portion 40,
 * F-ce1de5bf43). `fn` asks scheduleCountRefusal itself, inside. Nothing waits when the limit is off.
 * Across node processes the holder also has the lease `lease.wf-run.schedules.<ownerScope>`. Not
 * re-entrant: code inside must not take it again.
 */
export async function inScheduleCountOrder<T>(storage: Storage, config: AimeatConfig, ownerScope: string, fn: () => Promise<T>): Promise<T> {
    if (!(await limitsFor({ storage, config }, ownerScope)).scheduleMaxPerOwner) return fn();
    let lock = locks.get(storage);
    if (!lock) {
        lock = new RunLock(storage, config);
        locks.set(storage, lock);
    }
    return lock.run(`schedules.${ownerScope}`, fn);
}

/** Bytes of a value as the database keeps it. */
const storedBytes = (v: unknown): number => (v === undefined ? 0 : Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8'));

/** What a schedule stores that its maker writes freely: the kind's input, the run limits and the instance. */
type ScheduleContent = Pick<ScheduledJobRecord, 'input' | 'constraints' | 'instanceId'>;

/**
 * The refusal for a schedule whose stored content passes schedules.max_input_kb, or null. The scheduler
 * keeps and reads the whole row at every fire and every list, and nothing limited it, so one row could
 * hold as much as a request carries (security review portion 40, F-5ec6a6c37e).
 *
 * `before` is the row an edit changes. An edit that does not make an oversized row larger is taken, so a
 * row stored before the limit can be paused, renamed and made smaller.
 */
export function scheduleSizeRefusal(
    content: ScheduleContent, config: Pick<AimeatConfig, 'scheduleMaxInputKb'>, before?: ScheduleContent,
): ScheduleLoadRefusal | null {
    const maxKb = config.scheduleMaxInputKb;
    if (!maxKb) return null;
    const sizeOf = (c: ScheduleContent): number => storedBytes(c.input) + storedBytes(c.constraints) + storedBytes(c.instanceId);
    const size = sizeOf(content);
    if (size <= maxKb * 1024 || (before && size <= sizeOf(before))) return null;
    return {
        status: 413, code: 'INPUT_TOO_LARGE',
        message: `This schedule would store ${Math.ceil(size / 1024)} kB of input, and one schedule stores at most ${maxKb} kB on this node. `
            + 'Keep the long text in a memory record or a file, and let the schedule name it. '
            + 'The operator sets this limit (schedules.max_input_kb).',
    };
}
