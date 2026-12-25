/**
 * @file scripts/lib/suite-green.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which E2E suites were green already with this same change, so `pnpm test:e2e:reach --run`
 *   does not run them again (Jouni, 2026-12-25). Every run of the E2E runner on this machine records
 *   its green suites, whoever started it.
 *
 *   THE KEY is the change itself: what the branch adds to and removes from main under aimeat/, without
 *   the documents, the unit tests and the lines that only say where a hunk is (ownChange). Uncommitted and
 *   new files count, so a run before the commit is worth as much as one after it, and a rebase onto a newer
 *   main keeps the key. One changed line of code gives another key, and every suite is unproven again.
 *
 *   A GREEN ON EITHER BACKEND COUNTS, but for a change under src/storage/, where each backend has code of
 *   its own (`sameBackend`). CI runs the guard tier on both after the push, and the nightly runs them all.
 *
 *   WHERE. `<git common dir>/aimeat-ready/suite-green/<key>.txt`, one `<backend>:<suite>` a line, so every
 *   worktree on the machine shares it. A file older than KEEP_DAYS goes. CI writes none.
 * @structure changeKey() · greenRecordHere() · recordGreenSuites() · greenSuites() · withoutGreen()
 * @usage const here = greenRecordHere(process.cwd()); if (here) recordGreenSuites(here.stateDir, here.key, 'sqlite', ['e2e-secrets']);
 * @version-history
 *   v1.1.0 — 2026-12-25 — Read by pnpm test:e2e:reach; pnpm ready runs no suite.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { ownChange, type Git } from './own-change.js';

const KEEP_DAYS = 14;
/** What a suite can see: the package without its documents, its unit tests and the checks' own lists. */
const SEEN = (f: string): boolean => /^aimeat\/(?!test\/unit\/|security\/)/.test(f) && !f.endsWith('.md');

/** The change on disk against main, as one id; null when there is none to name. `git` runs at the repository root. */
export function changeKey(git: Git): string | null {
    const change = new Map([...ownChange(git, null)].filter(([f]) => SEEN(f)));
    // A file git does not know yet is the same file after its commit: both count by their content.
    for (const f of git('ls-files', '--others', '--exclude-standard', '--', 'aimeat').split('\n').filter(Boolean)) if (SEEN(f)) change.set(f, 'new');
    if (!change.size) return null;
    const lines = [...change].sort(([a], [b]) => (a < b ? -1 : 1)).map(([f, diff]) =>
        `${f}\n${diff === 'new' || /^new file mode/m.test(diff) ? `new ${git('hash-object', '--', f).trim()}` : diff}`);
    return createHash('sha256').update(lines.join('\n')).digest('hex');
}

/** The store and the key of the checkout at `aimeat`, or null in CI, outside git, and with no change against main. */
export function greenRecordHere(aimeat: string): { stateDir: string; key: string } | null {
    if (process.env.CI) return null;
    try {
        const run = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        const root = run(aimeat, ['rev-parse', '--show-toplevel']).trim();
        const key = changeKey((...args) => run(root, args));
        return key ? { stateDir: path.join(path.resolve(root, run(root, ['rev-parse', '--git-common-dir']).trim()), 'aimeat-ready'), key } : null;
    } catch { return null; } // no git here, or no origin/main: the run is not recorded
}

const fileOf = (stateDir: string, key: string): string => path.join(stateDir, 'suite-green', `${key}.txt`);

export function recordGreenSuites(stateDir: string, key: string, backend: 'postgres' | 'sqlite', suites: string[]): void {
    if (!suites.length) return;
    const dir = path.join(stateDir, 'suite-green');
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(dir)) {
        try { if (Date.now() - statSync(path.join(dir, f)).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(path.join(dir, f), { force: true }); } catch { /* another run removed it */ }
    }
    appendFileSync(fileOf(stateDir, key), suites.map(s => `${backend}:${s}\n`).join(''), 'utf-8');
}

/** `<backend>:<suite>` for each suite recorded green with this change. */
export function greenSuites(stateDir: string, key: string | null): Set<string> {
    if (!key) return new Set();
    try { return new Set(readFileSync(fileOf(stateDir, key), 'utf-8').split('\n').filter(Boolean)); } catch { return new Set(); } // no run recorded
}

/** `suites` without the ones `green` proves for `backend`. */
export function withoutGreen(suites: string[], green: Set<string>, backend: 'postgres' | 'sqlite', sameBackend: boolean): string[] {
    const other = backend === 'postgres' ? 'sqlite' : 'postgres';
    return suites.filter(s => !green.has(`${backend}:${s}`) && (sameBackend || !green.has(`${other}:${s}`)));
}
