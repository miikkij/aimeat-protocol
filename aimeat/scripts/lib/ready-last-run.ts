/**
 * @file scripts/lib/ready-last-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session's refused `pnpm ready` found red, and whether its next run may start from
 *   that: only the E2E suites the fix reaches and what was red, not everything the change reaches.
 *
 *   The refused run is continued when every stage of it ran. The fix is what differs between the
 *   session's own change then and now: an added commit, an amended one, a conflict resolved in a
 *   rebase, or nothing at all when only main moved. Each change is read against the commit of main it
 *   stands on, so what main brought in between is not counted as the session's: main's commits were
 *   tested on their own way there, and CI runs on main after the push (Jouni, 2026-12-25: a rebase
 *   onto a repaired main ran fifty suites again that were green minutes before).
 * @structure LastRun · writeLastRun() · ownChange() · againAfterRed()
 * @usage const again = againAfterRed({ stateDir, session, head, git });
 * @version-history
 *   v1.1.0 — 2026-12-25 — A rebase, and a run on the same commit, continue the refused run too.
 *   v1.0.0 — 2026-12-23 — Moved out of scripts/ready.ts, and an amended commit continues a refused run.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { everyStageRan, type RedRecord } from './ready-train.js';

/** What a refused run of a session found red, kept under the queue's folder for its next run. */
export interface LastRun { head: string; red: RedRecord }

type Git = (...args: string[]) => string;

const lastRunFile = (stateDir: string, session: string): string => path.join(stateDir, 'last', `${session}.json`);

export function writeLastRun(stateDir: string, session: string, run: LastRun | null): void {
    const file = lastRunFile(stateDir, session);
    if (!run) { rmSync(file, { force: true }); return; }
    mkdirSync(path.dirname(file), { recursive: true });
    const red = { checks: [...new Set(run.red.checks)], unit: [...new Set(run.red.unit)], suites: [...new Set(run.red.suites)], unrun: run.red.unrun };
    writeFileSync(file, `${JSON.stringify({ head: run.head, red }, null, 2)}\n`, 'utf-8');
}

/**
 * The change `head` brings to main, by file: the lines it adds and removes, without the lines that say
 * where they are (a hunk's position and the blob ids move when main changes the same file).
 */
export function ownChange(git: Git, head: string): Map<string, string> {
    const base = git('merge-base', head, 'origin/main');
    const diff = git('-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '--no-renames', '--unified=0', base, head);
    const out = new Map<string, string>();
    for (const part of diff.split(/^diff --git /m).slice(1)) {
        const lines = part.split('\n');
        // Without renames both names are the same, "a/<file> b/<file>": the second half is the file.
        const file = lines[0]!.slice((lines[0]!.length + 5) / 2);
        // A binary file has no lines to compare, so its blob ids are the change.
        const binary = lines.some(l => l.startsWith('Binary files '));
        out.set(file, lines.slice(1).filter(l => l && (binary || !/^(?:index|@@) /.test(l))).join('\n'));
    }
    return out;
}

/** The files the fix changed (none when only main moved) and what was red, or null when the next run is a new start (header). */
export function againAfterRed(o: { stateDir: string; session: string; head: string; git: Git }): { onlyFiles: string[]; red: RedRecord } | null {
    let last: LastRun;
    try { last = JSON.parse(readFileSync(lastRunFile(o.stateDir, o.session), 'utf-8')) as LastRun; } catch { return null; } // no refused run on record
    // A record from before 2026-12-22 does not say whether every stage ran: a new start.
    if (!last.head || !everyStageRan(last.red)) return null;
    // A refusal that names nothing red (a check whose output could not be read) leaves nothing to start from.
    if (last.red.checks.length + last.red.unit.length + last.red.suites.length === 0) return null;
    try {
        const before = ownChange(o.git, last.head);
        const now = ownChange(o.git, o.head);
        const onlyFiles = [...new Set([...before.keys(), ...now.keys()])].filter(f => before.get(f) !== now.get(f)).sort();
        return { onlyFiles, red: last.red };
    } catch { return null; } // the refused commit is gone from git: a new start
}
