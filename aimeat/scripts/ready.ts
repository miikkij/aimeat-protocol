/**
 * @file scripts/ready.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finished work goes to main at once (Jouni, 2026-12-25): `pnpm ready` rebases the session's
 *   commits onto main in the session's own worktree, runs only what the session has not run on them, and
 *   pushes (scripts/lib/ready-direct.ts). It runs no E2E suite and waits for no other session. CI tests
 *   main after the push and the nightly runs the full sweep. Red, or a conflict: it says what, and main
 *   is not touched. Main is the only ref this pushes.
 *
 *   WHAT IT REFUSES AT ONCE. A dirty tree (what is tested must be what is committed), no AIMEAT_SESSION,
 *   nothing to bring, and a flag it does not know. A flag of the batch, which tested every waiting
 *   session's commits together on this machine until 2026-12-25, is refused with what to run instead.
 * @usage
 *   cd aimeat && AIMEAT_SESSION=cc-alice-x pnpm ready         # rebase, run what the session has not run, push main
 *   cd aimeat && pnpm ready --main-red=check:locales           # main fails this check without these commits: do not stop on it
 *   cd aimeat && pnpm ready --fresh                            # run check:fast and test:changed also when they were green
 *   cd aimeat && pnpm ready --help                             # these lines, and nothing runs
 * @version-history
 *   2026-12-27 — The type check after a rebase runs with an 8 GB heap limit, as `pnpm typecheck` does.
 *   v6.0.0 — 2026-12-25 — The batch is removed with --full, --no-merge, --no-checks and --workers: one way
 *     to main. Its history is in git, in this file before this version.
 *   v5.0.0 — 2026-12-25 — A plain run takes the commits to main at once: no queue, no batch, no E2E run
 *     (scripts/lib/ready-direct.ts).
 *   v3.0.0 — 2026-11-23 — One run for every waiting session: a queue and a batch.
 *   v2.0.0 — 2026-11-22 — The whole run on this machine, and main the only ref pushed.
 *   v1.0.0 — 2026-11-15 — Initial.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { rebaseKeepingDerived, scriptRunners } from './lib/ready-derived.js';
import { bringDirect, readyArgs, READY_USAGE } from './lib/ready-direct.js';

const git = (...args: string[]): string =>
    execFileSync('git', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const say = (line: string): void => console.log(`[ready] ${line}`);

function refuse(msg: string): never {
    console.error(`[ready] ${msg}`);
    process.exit(1);
}

const asked = readyArgs(process.argv.slice(2));
if ('refusal' in asked) refuse(asked.refusal);
if (asked.help) {
    console.log(READY_USAGE);
    process.exit(0);
}
if (!process.env.AIMEAT_SESSION?.trim()) refuse('AIMEAT_SESSION is not set.');
if (git('status', '--porcelain', '--untracked-files=no')) refuse('the tree has uncommitted changes; commit them first, so the run tests what is committed.');
git('fetch', '-q', 'origin', 'main');
if (Number(git('rev-list', '--count', 'origin/main..HEAD')) === 0) refuse('nothing to bring: HEAD is origin/main.');

const { fresh, mainRed } = asked;
/** Where check:fast and test:changed record a green tree (scripts/lib/red-left.ts). */
const stateDir = path.join(path.resolve(git('rev-parse', '--git-common-dir')), 'aimeat-ready');
const run = (args: string[], env: Record<string, string> = {}, stdio: 'inherit' | 'ignore' = 'inherit'): number | null =>
    spawnSync(process.execPath, args, { cwd: process.cwd(), stdio, env: { ...process.env, ...env } }).status;
const node = (script: string, args: string[] = [], env: Record<string, string> = {}): number | null => run(['--import', 'tsx', script, ...args], env);
const quiet = scriptRunners((script, args) => run(['--import', 'tsx', script, ...args], {}, 'ignore'));

const started = Date.now();
const result = bringDirect({
    git, say, mainRed,
    // A rebase that wants an editor gets one that says yes.
    rebase: () => rebaseKeepingDerived({ git: (...a) => git('-c', 'core.editor=true', ...a), ...quiet }, ['rebase', '-q', 'origin/main']),
    // The few checks after a rebase take no turn on the machine: they are seconds each.
    checks: (only, red) => (only ? node('scripts/check-fast.ts', [`--only=${only.join(',')}`], { AIMEAT_CHECK_FAST_NO_LOCK: '1' })
        : node('scripts/check-fast.ts', [...(fresh ? ['--fresh'] : []), ...(red?.length ? [`--main-red=${red.join(',')}`] : [])])),
    units: () => node('scripts/test-changed.ts', fresh ? ['--fresh'] : []),
    typecheck: () => {
        say('the type check');
        // The same heap limit as `pnpm typecheck`: the compile needs more than Node's default 4 GB.
        return run(['--max-old-space-size=8192', path.join('node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '--incremental', '--tsBuildInfoFile', 'node_modules/.cache/tsc/backend.tsbuildinfo']);
    },
    push: sha => spawnSync('git', ['push', 'origin', `${sha}:refs/heads/main`], { cwd: process.cwd(), stdio: 'inherit' }).status,
    wasGreen: (kind, tree) => !fresh && existsSync(path.join(stateDir, kind, `${tree}.json`)),
});
if (!result.ok) refuse(result.reason);
say(`on main: ${result.main.slice(0, 9)}, in ${Math.max(1, Math.round((Date.now() - started) / 60_000))} min. CI runs there now: go on with the next work, and fix what CI finds red in your commits.`);
