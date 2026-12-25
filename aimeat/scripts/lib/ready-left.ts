/**
 * @file scripts/lib/ready-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a run of pnpm ready still has to run: after a red, only what was red and what never
 *   ran. What was green does not run again (Jouni, 2026-12-25).
 *
 *   THE FIVE PARTS of a run are the checks, the unit files, the unit files with a PostgreSQL half, and the
 *   suites on each backend. A batch stops at its first red stage, so its record says three things: what
 *   was red, which parts never ran (`unrun`), and by their absence which parts were green.
 *
 *   THE NEXT RUN OF A REFUSED SESSION runs the red items, the test files the fix itself changed, and the
 *   parts that never ran, once. A fix, an amended commit and a rebase onto a newer main all continue the
 *   refused run. Until 2026-12-25 the next run also ran every suite the fix reached, up to fifty, and
 *   started from nothing after a rebase or an early stop.
 *
 *   THE OTHER SESSIONS OF A BATCH that refused one get the same rule inside the batch: the next round runs
 *   what was red, now without the refused commits, and the parts that had not run.
 *
 *   A NEW SESSION IN A BATCH WITH A CONTINUED ONE is tested on its own files. The continued session's files
 *   are counted for the parts it still owes and for no other.
 *
 *   WHAT THIS LEAVES OUT. A fix that breaks something that was green is found by CI on main (every unit
 *   file and the guard tier) and by the nightly sweep, not here. `--fresh` and `--full` run everything.
 * @structure Part · PARTS · RedItems · RedRecord · trackUnrun() · LeftEntry · Left · whatIsLeft()
 * @usage const left = whatIsLeft(entries, round > 1 ? redOfTheLastRound : undefined);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial; RedRecord and trackUnrun moved here from ready-train.ts.
 */
import type { Stage } from './ready-batch.js';

export type Part = 'checks' | 'unit' | 'pg-unit' | 'postgres' | 'sqlite';
export const PARTS: Part[] = ['checks', 'unit', 'pg-unit', 'postgres', 'sqlite'];

/** Check scripts, unit files (`postgres:<file>` for a PostgreSQL half) and suites as `<backend>:<name>`. */
export interface RedItems { checks: string[]; unit: string[]; suites: string[] }

/** What was red, and the planned parts that never ran because an earlier one was red. */
export interface RedRecord extends RedItems {
    /** Absent until a batch has planned its stages. A part named here is not green. */
    unrun?: string[];
}

const KINDS = ['checks', 'unit', 'suites'] as const;
const unique = (list: string[]): string[] => [...new Set(list)];

/**
 * The same stages, each struck off the record when it has run. A stage that runs a part whole is in
 * `unrun` until then; one that runs named items (`owes`) has those items among the red until then.
 */
export function trackUnrun(stages: Stage[], red: RedRecord | undefined): Stage[] {
    if (!red) return stages;
    const name = (s: Stage): string => s.part ?? s.name;
    const owe = (s: Stage): void => { for (const k of KINDS) red[k] = unique([...red[k], ...(s.owes?.[k] ?? [])]); };
    red.unrun = stages.filter(s => !s.owes).map(name);
    stages.forEach(owe);
    return stages.map(s => ({
        ...s,
        run: async () => {
            for (const k of KINDS) red[k] = red[k].filter(item => !s.owes?.[k]?.includes(item));
            const count = (): number => KINDS.reduce((n, k) => n + red[k].length, 0);
            const had = count();
            try {
                const result = await s.run();
                // Red with nothing named (a build that failed, an output nobody could read) proves nothing
                // green, so all of it is still owed.
                if (!result.ok && count() === had) owe(s);
                else if (!s.owes) red.unrun = red.unrun!.filter(n => n !== name(s));
                return result;
            } catch (e) {
                owe(s); // it did not run to its end, so it is still owed
                throw e;
            }
        },
    }));
}

/** One waiting session, as far as the choice needs it. */
export interface LeftEntry {
    /** The files its commits change, from the repository root. */
    files: string[];
    flags: {
        /** After a refusal: the files the fix changed, and the refused run's record. */
        again?: { fix: string[]; red: RedRecord };
        /** The session's own `pnpm test:changed` was green on this tree. */
        unitDone?: boolean;
    };
}

export interface Left {
    /** Per part: the files of the sessions for which the part has never run. Empty: nobody owes it whole. */
    files: Record<Part, string[]>;
    /** The parts that run whole for at least one session. */
    whole: Set<Part>;
    /** What was red and runs again. */
    red: RedItems;
    /** The files the fixes changed: their own test files run with the red. */
    fix: string[];
}

/** What these sessions still owe. `carry`: the record of this batch's round before, which refused somebody. */
export function whatIsLeft(entries: LeftEntry[], carry?: RedRecord): Left {
    const files = Object.fromEntries(PARTS.map(p => [p, [] as string[]])) as Record<Part, string[]>;
    const whole = new Set<Part>();
    const never = (p: Part): boolean => !carry || (carry.unrun ?? PARTS).includes(p);
    for (const e of entries) {
        const before = e.flags.again?.red;
        for (const p of PARTS) {
            const owes = before ? (before.unrun ?? []).includes(p) : !(p === 'unit' && e.flags.unitDone);
            if (!owes || !never(p)) continue;
            whole.add(p);
            files[p] = unique([...files[p], ...e.files]);
        }
    }
    const reds: RedItems[] = carry ? [carry] : entries.flatMap(e => (e.flags.again ? [e.flags.again.red] : []));
    return {
        files,
        whole,
        red: { checks: unique(reds.flatMap(r => r.checks)), unit: unique(reds.flatMap(r => r.unit)), suites: unique(reds.flatMap(r => r.suites)) },
        fix: unique(entries.flatMap(e => e.flags.again?.fix ?? [])),
    };
}
