/**
 * @file scripts/lib/ready-last-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session's refused `pnpm ready` found red and what it never ran, kept for the
 *   session's next run, which runs that and nothing that was green (scripts/lib/ready-left.ts).
 *
 *   Every refusal is continued: after an added commit, an amended one, a rebase onto a newer main, a run
 *   that stopped early, and with no new commit at all. The record goes when the session's commits land,
 *   and `--fresh` and `--full` do not read it.
 *
 *   THE FIX is what differs between the session's own change then and now: an added commit, an amended
 *   one, a conflict resolved in a rebase, or nothing at all when only main moved. Each change is read
 *   against the commit of main it stands on, so what main brought in between is not counted as the
 *   session's: main's commits were tested on their own way there, and CI runs on main after the push
 *   (Jouni, 2026-12-25: a rebase onto a repaired main ran fifty suites again that were green minutes
 *   before).
 * @structure LastRun · writeLastRun() · ownChange() · againAfterRed()
 * @usage const again = againAfterRed({ stateDir, session, head, git });
 * @version-history
 *   v2.1.0 — 2026-12-25 — ownChange also reads the change on disk, before a commit (suite-green.ts).
 *   v2.0.0 — 2026-12-25 — An early stop continues a refused run too, and a refused commit that git has
 *     removed; each was a new start, which ran everything again.
 *   v1.1.0 — 2026-12-25 — A rebase, and a run on the same commit, continue the refused run too.
 *   v1.0.0 — 2026-12-23 — Moved out of scripts/ready.ts, and an amended commit continues a refused run.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { RedRecord } from './ready-left.js';

/** What a refused run of a session found red, kept under the queue's folder for its next run. */
export interface LastRun { head: string; red: RedRecord }

/** `complete`: a stage that was red with nothing named is in `unrun`, so an empty record means all green. */
interface StoredRun extends LastRun { complete?: boolean }

export type Git = (...args: string[]) => string;

const lastRunFile = (stateDir: string, session: string): string => path.join(stateDir, 'last', `${session}.json`);

export function writeLastRun(stateDir: string, session: string, run: LastRun | null): void {
    const file = lastRunFile(stateDir, session);
    if (!run) { rmSync(file, { force: true }); return; }
    mkdirSync(path.dirname(file), { recursive: true });
    const red = { checks: [...new Set(run.red.checks)], unit: [...new Set(run.red.unit)], suites: [...new Set(run.red.suites)], unrun: run.red.unrun };
    writeFileSync(file, `${JSON.stringify({ head: run.head, complete: true, red }, null, 2)}\n`, 'utf-8');
}

/**
 * The change `head` brings to main, by file: the lines it adds and removes, without the lines that say
 * where they are (a hunk's position and the blob ids move when main changes the same file). `head` null
 * is the change on disk, uncommitted edits of tracked files included.
 */
export function ownChange(git: Git, head: string | null): Map<string, string> {
    const base = git('merge-base', head ?? 'HEAD', 'origin/main').trim();
    const diff = git('-c', 'core.quotepath=false', 'diff', '--no-color', '--no-ext-diff', '--no-renames', '--unified=0', base, ...(head ? [head] : []));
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

/** The files the fix changed (none when only main moved) and what the refused run left, or null when there is no refused run. */
export function againAfterRed(o: { stateDir: string; session: string; head: string; git: Git }): { fix: string[]; red: RedRecord } | null {
    let last: StoredRun;
    try { last = JSON.parse(readFileSync(lastRunFile(o.stateDir, o.session), 'utf-8')) as StoredRun; } catch { return null; } // no refused run on record
    // A record from before 2026-12-22 does not say which stages ran: a new start.
    if (!last.head || !Array.isArray(last.red?.unrun)) return null;
    // An older record that names nothing can be of a red whose output could not be read: a new start.
    const { checks, unit, suites, unrun } = last.red;
    if (!last.complete && checks.length + unit.length + suites.length + unrun!.length === 0) return null;
    const now = ownChange(o.git, o.head);
    let before: Map<string, string>;
    // Git has removed the refused commit: every file of the change counts as the fix.
    try { before = ownChange(o.git, last.head); } catch { before = new Map(); }
    const fix = [...new Set([...before.keys(), ...now.keys()])].filter(f => before.get(f) !== now.get(f)).sort();
    return { fix, red: last.red };
}
