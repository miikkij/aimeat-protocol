/**
 * @file scripts/lib/red-left.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session's last `pnpm check:fast` or `pnpm test:changed` found red, so that its next
 *   run does only that (Jouni, 2026-12-25), and the trees on which each was green, which pnpm ready reads.
 *
 *   One record per worktree and branch, under git's common directory. It goes when the red is green, and
 *   after KEEP_MS, so an old red never narrows the run of new work.
 * @structure KEEP_MS · redLeft() · writeRedLeft() · recordGreen()
 * @usage
 *   const only = redLeft(process.cwd(), 'checks');       // null: a first run
 *   writeRedLeft(process.cwd(), 'checks', failed);       // [] removes the record
 *   recordGreen(process.cwd(), 'checks');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial; recordGreen moved here from scripts/check-fast.ts.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

/** What was red the last time here, or null for a first run. */
export function redLeft(cwd: string, kind: RedKind, now = Date.now()): string[] | null {
    try {
        const r = JSON.parse(readFileSync(fileOf(cwd, kind), 'utf8')) as { at: number; red: string[] };
        return now - r.at < KEEP_MS && r.red.length ? r.red : null;
    } catch { return null; } // no red on record
}

/** Keep what is red now; an empty list removes the record. */
export function writeRedLeft(cwd: string, kind: RedKind, red: string[], now = Date.now()): void {
    const file = fileOf(cwd, kind);
    if (red.length === 0) { rmSync(file, { force: true }); return; }
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ at: now, red })}\n`, 'utf-8');
}

/** Note the committed tree as green for `kind`. A tree with uncommitted changes is not what was tested. */
export function recordGreen(cwd: string, kind: RedKind): void {
    if (git(cwd, 'status', '--porcelain', '--untracked-files=no')) return;
    const dir = join(stateDir(cwd), kind);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${git(cwd, 'rev-parse', 'HEAD^{tree}')}.json`), `${JSON.stringify({ at: new Date().toISOString(), session: process.env.AIMEAT_SESSION ?? null })}\n`, 'utf-8');
}
