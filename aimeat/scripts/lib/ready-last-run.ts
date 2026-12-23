/**
 * @file scripts/lib/ready-last-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session's refused `pnpm ready` found red, and whether its next run may start from
 *   that: only the E2E suites the fix reaches and what was red, not everything the change reaches.
 *
 *   The refused run is continued when every stage of it ran, and HEAD is what it tested plus a fix: a new
 *   commit on top, or the same commit amended. Both stand on the same commit of main as the refused one,
 *   and the difference between the two is the fix. After a rebase that difference holds main's own
 *   changes too, so the next run is a new start.
 * @structure LastRun · writeLastRun() · againAfterRed()
 * @usage const again = againAfterRed({ stateDir, session, head, git });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved out of scripts/ready.ts, and an amended commit continues a refused run.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { everyStageRan, type RedRecord } from './ready-train.js';

/** What a refused run of a session found red, kept under the queue's folder for its next run. */
export interface LastRun { head: string; red: RedRecord }

const lastRunFile = (stateDir: string, session: string): string => path.join(stateDir, 'last', `${session}.json`);

export function writeLastRun(stateDir: string, session: string, run: LastRun | null): void {
    const file = lastRunFile(stateDir, session);
    if (!run) { rmSync(file, { force: true }); return; }
    mkdirSync(path.dirname(file), { recursive: true });
    const red = { checks: [...new Set(run.red.checks)], unit: [...new Set(run.red.unit)], suites: [...new Set(run.red.suites)], unrun: run.red.unrun };
    writeFileSync(file, `${JSON.stringify({ head: run.head, red }, null, 2)}\n`, 'utf-8');
}

/** The files the fix changed and what was red, or null when the next run is a new start (header). */
export function againAfterRed(o: { stateDir: string; session: string; head: string; git: (...args: string[]) => string }): { onlyFiles: string[]; red: RedRecord } | null {
    let last: LastRun;
    try { last = JSON.parse(readFileSync(lastRunFile(o.stateDir, o.session), 'utf-8')) as LastRun; } catch { return null; } // no refused run on record
    // A record from before 2026-12-22 does not say whether every stage ran: a new start.
    if (!last.head || last.head === o.head || !everyStageRan(last.red)) return null;
    try {
        if (o.git('merge-base', last.head, 'origin/main') !== o.git('merge-base', o.head, 'origin/main')) return null;
    } catch { return null; } // the refused commit is gone from git: a new start
    const onlyFiles = o.git('diff', '--name-only', last.head, o.head).split('\n').filter(Boolean);
    return onlyFiles.length ? { onlyFiles, red: last.red } : null;
}
