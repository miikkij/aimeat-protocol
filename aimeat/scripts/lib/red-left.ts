/**
 * @file scripts/lib/red-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session's last `pnpm check:fast` or `pnpm test:changed` found red, so that its next
 *   run does only that (Jouni, 2026-12-25), and the trees on which each was green, which pnpm ready reads.
 *
 *   A FIX IS NOT NEW WORK. The record keeps the files of the session's change and the files the red output
 *   named. When every file the change holds now is one of those, what came since is the fix: only the red
 *   runs again. When the change holds another file, that file is new work, which no run has seen, and the
 *   caller runs what the new files need too. The change is read against the merge base with origin/main,
 *   so an amend changes nothing in it and a rebase does not bring main's own commits into it. A record
 *   without its files (written before v1.1.0, or in a repository without origin/main) is new work.
 *
 *   One record per worktree and branch, under git's common directory. It goes when the red is green, and
 *   after KEEP_MS, so an old red never narrows the run of new work.
 *
 *   GREEN IS THE TREE THE RUN STARTED ON. A commit made while the checks ran was not checked, so
 *   recordGreen() writes nothing when the tree is another one at the end.
 * @structure KEEP_MS · WorkNow · workNow() · RedLeft · redLeft() · writeRedLeft() · filesNamedIn() · recordGreen()
 * @usage
 *   const start = workNow(process.cwd());
 *   const left = redLeft(process.cwd(), 'checks', start);           // null: a first run
 *   if (left?.newFiles?.length === 0) runOnly(left.red);            // the fix
 *   writeRedLeft(process.cwd(), 'checks', { red, output, start });  // no red removes the record
 *   recordGreen(process.cwd(), 'checks', start);
 * @version-history
 *   v1.1.0 — 2026-12-25 — The record holds the files of the change, so new work after a red is not marked
 *     green by a run of the red alone; recordGreen marks the tree the run started on.
 *   v1.0.0 — 2026-12-25 — Initial; recordGreen moved here from scripts/check-fast.ts.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { changedInRepository } from './unit-use.js';

/** How long a red is remembered: a working day and the night after it. */
export const KEEP_MS = 24 * 60 * 60_000;

/** `checks`: pnpm check:fast. `units`: pnpm test:changed. */
export type RedKind = 'checks' | 'units';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const stateDir = (cwd: string): string => join(resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')), 'aimeat-ready');
const fileOf = (cwd: string, kind: RedKind): string => {
    const place = `${git(cwd, 'rev-parse', '--show-toplevel')} ${git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD')}`;
    return join(stateDir(cwd), 'red', `${kind}-${createHash('sha1').update(place).digest('hex').slice(0, 16)}.json`);
};

/** The session's work when a run starts. */
export interface WorkNow {
    /** The committed tree, null when a tracked file has an uncommitted change. */
    tree: string | null;
    /** The files of the change, from the repository root; null when origin/main cannot be read. */
    files: string[] | null;
}

export function workNow(cwd: string): WorkNow {
    const tree = git(cwd, 'status', '--porcelain', '--untracked-files=no') ? null : git(cwd, 'rev-parse', 'HEAD^{tree}');
    let files: string[] | null;
    try { files = changedInRepository(cwd, 'origin/main'); } catch { files = null; } // no origin/main: the caller runs all
    return { tree, files };
}

export interface RedLeft {
    red: string[];
    /** The files of the change that came after the red and are no part of its fix; null when that is not known. */
    newFiles: string[] | null;
}

interface Stored { at: number; red: string[]; tree?: string | null; files?: string[] | null; named?: string[] }

/** What was red the last time here and what is new since, or null for a first run. */
export function redLeft(cwd: string, kind: RedKind, work: WorkNow, now = Date.now()): RedLeft | null {
    let r: Stored;
    try { r = JSON.parse(readFileSync(fileOf(cwd, kind), 'utf8')) as Stored; } catch { return null; } // no red on record
    if (now - r.at >= KEEP_MS || r.red.length === 0) return null;
    if (!r.files || !work.files) return { red: r.red, newFiles: null };
    const known = new Set([...r.files, ...(r.named ?? [])]);
    return { red: r.red, newFiles: work.files.filter(f => !known.has(f)) };
}

/** A file path in a line of output: a name with an extension, with or without folders, either slash. */
const PATH_LIKE = /[\w@.[\]-]+(?:[\\/][\w@.[\]-]+)+/g;

/** The files of the repository that a red run's output names, from the repository root. */
export function filesNamedIn(cwd: string, output: string): string[] {
    const root = git(cwd, 'rev-parse', '--show-toplevel');
    const here = git(cwd, 'rev-parse', '--show-prefix'); // 'aimeat/', or empty at the root
    const found = new Set<string>();
    const looked = new Set<string>();
    for (const m of output.replace(/\\/g, '/').replaceAll(`${root}/`, '').matchAll(PATH_LIKE)) {
        const name = m[0].replace(/^(?:\.{1,2}\/)+/, '').replace(/\.+$/, '');
        if (looked.has(name) || !/\.\w+$/.test(name)) continue;
        looked.add(name);
        for (const p of new Set([`${here}${name}`, name])) if (existsSync(join(root, p))) found.add(p);
    }
    return [...found].sort();
}

/** Keep what is red after a run that began on `start`; an empty `red` removes the record. */
export function writeRedLeft(cwd: string, kind: RedKind, o: { red: string[]; output?: string; start: WorkNow }, now = Date.now()): void {
    const file = fileOf(cwd, kind);
    if (o.red.length === 0) { rmSync(file, { force: true }); return; }
    mkdirSync(join(file, '..'), { recursive: true });
    const stored: Stored = { at: now, red: o.red, tree: o.start.tree, files: o.start.files, named: filesNamedIn(cwd, o.output ?? '') };
    writeFileSync(file, `${JSON.stringify(stored)}\n`, 'utf-8');
}

/**
 * Note the committed tree as green for `kind`, when the run began and ends on it with nothing uncommitted.
 * False when it does not: what was tested is then no tree git can name.
 */
export function recordGreen(cwd: string, kind: RedKind, start: WorkNow): boolean {
    if (!start.tree || workNow(cwd).tree !== start.tree) return false;
    const dir = join(stateDir(cwd), kind);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${start.tree}.json`), `${JSON.stringify({ at: new Date().toISOString(), session: process.env.AIMEAT_SESSION ?? null })}\n`, 'utf-8');
    return true;
}
