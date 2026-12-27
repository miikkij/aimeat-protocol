/**
 * @file src/services/schedule-record/cron-check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of a cron expression with its time zone, and the bounded computing of its
 *   runs, for every code path that takes an expression from a caller or computes with a stored one.
 *
 *   WHY A BOUND. croner looks for the next match from year to year, and with a year field it looks to
 *   the year 9999. The search runs in the node's one thread: an expression of 135 characters that never
 *   matches held the whole node for 13 seconds per search, and an armed job searches again every 30
 *   seconds (security review portion 40, F-bfb4acaaf2). So an expression has at most CRON_MAX_LENGTH
 *   characters, and a run is looked for in the next CRON_HORIZON_YEARS years only.
 *
 *   WHAT STAYS ALLOWED. The year field, 29 February (at most eight years apart), 29 February on a given
 *   weekday (at most forty), a date some years ahead, the nicknames (@daily), an ISO date and `@activate`.
 *
 *   A STORED ROW is never refused here. An expression stored before this check is computed inside the
 *   same bounds, so it costs little, and one with no run inside them is not armed.
 * @structure
 *   - CRON_MAX_LENGTH, CRON_HORIZON_YEARS
 *   - cronProblem(cron, timezone) — why an expression is refused, in one sentence, or null
 *   - cronRuns(cron, opts) — its runs after a time, at most `max`, none past `until` or the horizon
 *   - boundedCron(cron, from) — the expression with its search limited to the horizon
 *   - armableCron(cron, now) — the expression the live clock is armed with, or null when it has no year left
 * @usage
 *   const why = cronProblem(cron, timezone);
 *   if (why) return refuse(`cron is invalid: ${why}`);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40, F-bfb4acaaf2, F-4f0ef45c8c).
 */
import { Cron, CronPattern } from 'croner';
import { logger } from '../../utils/logger.js';
import { isValidTimeZone } from '../display-prefs.js';

/** The longest expression taken. The longest one in use is under 40 characters; a workflow's trigger has the same limit. */
export const CRON_MAX_LENGTH = 120;

/** How many years ahead a run is looked for. 29 February on one weekday comes at most 40 years apart. */
export const CRON_HORIZON_YEARS = 50;

/** The years as a cron year field: "2027-2031,2040". Empty when there are none. */
function yearField(years: number[]): string {
    const parts: string[] = [];
    for (let i = 0; i < years.length; i++) {
        const first = years[i]!;
        while (years[i + 1] === years[i]! + 1) i++;
        parts.push(first === years[i] ? String(first) : `${first}-${years[i]}`);
    }
    return parts.join(',');
}

/**
 * `cron` with a year field that names only the years from the one before `from` to the horizon, or null
 * when the expression names years and none of them is there. The year before is kept because the time
 * zone can place `from` in it. An expression croner reads another way (a nickname, an ISO date, another
 * number of fields) is returned as it is: its search is short, or croner refuses it.
 * Throws when the expression cannot be read.
 */
export function boundedCron(cron: string, from: Date): string | null {
    const fields = cron.trim().split(/\s+/);
    if (cron.includes(':') || cron.trim().startsWith('@') || fields.length < 5 || fields.length > 7) return cron;
    const first = from.getUTCFullYear() - 1;
    const last = from.getUTCFullYear() + CRON_HORIZON_YEARS;
    const six = fields.length === 5 ? ['0', ...fields] : fields.slice(0, 6);
    if (fields.length < 7 || fields[6] === '*') return [...six, `${first}-${last}`].join(' ');
    const named = new CronPattern(cron).year;
    const years: number[] = [];
    for (let y = first; y <= last; y++) if (named[y]) years.push(y);
    return years.length ? [...six, yearField(years)].join(' ') : null;
}

export interface CronRunsOptions {
    timezone?: string;
    /** Runs after this time. */
    from: Date;
    /** At most this many. */
    max: number;
    /** Stop at the first run past this time; that run is the last one returned. */
    until?: Date;
}

/**
 * The runs of `cron` after `opts.from`, the same times croner gives, looked for inside the horizon.
 * Empty when there is none. Throws when the expression or the time zone cannot be read.
 */
export function cronRuns(cron: string, opts: CronRunsOptions): Date[] {
    const bounded = boundedCron(cron, opts.from);
    if (bounded === null) return [];
    const c = new Cron(bounded, { paused: true, ...(opts.timezone ? { timezone: opts.timezone } : {}) });
    try {
        const runs: Date[] = [];
        let after = opts.from;
        while (runs.length < opts.max) {
            const next = c.nextRun(after);
            if (!next) break;
            runs.push(next);
            if (opts.until && next.getTime() > opts.until.getTime()) break;
            after = next;
        }
        return runs;
    } finally {
        c.stop();
    }
}

/**
 * Why this expression is not taken, as the rest of a sentence, or null when it is. `@activate` runs once
 * per activation and has no time to check.
 */
export function cronProblem(cron: string, timezone?: string): string | null {
    if (cron === '@activate') return null;
    if (!cron.trim()) return 'it is empty';
    if (cron.length > CRON_MAX_LENGTH) return `it has ${cron.length} characters, and an expression has at most ${CRON_MAX_LENGTH}`;
    const zoneShown = timezone?.slice(0, 60);
    if (timezone && !isValidTimeZone(timezone)) {
        return `the time zone "${zoneShown}" is not known; use an IANA name such as "Europe/Helsinki"`;
    }
    try {
        if (cronRuns(cron, { timezone, from: new Date(), max: 1 }).length) return null;
        return `it has no run in the next ${CRON_HORIZON_YEARS} years`;
    } catch (err) {
        logger.warn('schedule cron check: unparseable cron, refusing', { error: String(err) });
        return 'the expression cannot be read; use five fields such as "0 7 * * *", every day at 07:00';
    }
}

/**
 * The expression to arm the live clock with. An armed job looks for its next run again every 30 seconds,
 * so one that names years is armed with those inside the horizon, and null says there is none: the job
 * cannot run in this process's life. Every other expression is armed as it is written.
 */
export function armableCron(cron: string, now: Date = new Date()): string | null {
    const fields = cron.trim().split(/\s+/);
    return fields.length === 7 && fields[6] !== '*' ? boundedCron(cron, now) : cron;
}
