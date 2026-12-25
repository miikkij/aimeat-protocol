/**
 * @file test/unit/ci-state-and-hooks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a session is told about main's CI and about its own git hooks, and that a push
 *   on top of a red CI goes on. Runs the real scripts against fixture answers of the GitHub API
 *   (AIMEAT_CI_API_FIXTURE), so nothing here reads the network.
 *
 *   1. The session-start hook prints a red CI run, the failed job and the nightly state, and says
 *      "unknown" when GitHub cannot be read and nothing is cached (QA audit P2-01, P4-01, P8-01).
 *   2. The session-start hook says whether core.hooksPath is .githooks (QA audit P2-07).
 *   3. A push on a red CI goes on and names the red run (Jouni, 2026-12-25).
 *   4. A worktree made by the WorktreeCreate hook runs the pre-commit hook on its first commit
 *      (QA audit P2-07).
 *   5. An agent that is not Claude Code is a session when AIMEAT_SESSION is set: its commit is
 *      stamped, and a missing private-terms list refuses it
 *      (instruction review 2026-11-14, X2).
 * @version-history
 *   v1.0.0 -- 2026-10-16 -- Initial (QA audit W07, W09).
 *   v1.1.0 -- 2026-11-15 -- AIMEAT_SESSION marks an agent session; the session-start ritual names the
 *     project and the port range.
 *   v1.2.0 -- 2026-11-15 -- The hooks run in findBash()'s bash (Git Bash on Windows), not the first
 *     `bash` on PATH, which from PowerShell is WSL's; the tests skip with a reason when none is
 *     found. The ritual must name `pnpm test:env:init --force`.
 *   v1.3.0 -- 2026-11-21 -- The WorktreeCreate hook prints the drive letter in the caller's case.
 *   v1.4.0 -- 2026-12-20 -- A green pnpm ready run (AIMEAT_READY_GREEN) goes on over a red only other
 *     sessions made; the same push outside ready, a red of its own and a nameless commit are refused.
 *   v2.0.0 -- 2026-12-25 -- A red CI refuses no push: the cases of the named reason are gone.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBash } from '../../scripts/agent-session.mjs';

// The hooks run in the bash that `pnpm agent:start` uses: on Windows that is Git Bash, found from
// git itself. The first `bash` on PATH from PowerShell is C:\Windows\System32\bash.exe, the WSL
// launcher, which runs the hook in a Linux distribution with another git and mangled paths, so 8
// of these tests failed there for a reason that was never in the hooks.
const BASH = findBash();
const NO_BASH = !BASH;
if (NO_BASH) console.warn('[ci-state-and-hooks] skipping the hook tests: no Git Bash found. Install Git for Windows or set AIMEAT_BASH to a bash.exe; the WSL bash on PATH is not used.');

const AIMEAT = fileURLToPath(new URL('../..', import.meta.url));
const REPO = join(AIMEAT, '..');
const SESSION_START = join(REPO, '.claude', 'hooks', 'session-start.sh');
const WORKTREE_CREATE = process.env.AIMEAT_TEST_WORKTREE_HOOK ?? join(REPO, '.claude', 'hooks', 'worktree-create.sh');
const CI_STATE = join(AIMEAT, 'scripts', 'ci-state.mjs');
const SLUG = 'test-owner/test-repo';

const scratch = mkdtempSync(join(tmpdir(), 'aimeat-ci-state-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const run = (id: number, conclusion: string | null, sha: string, at: string, status = 'completed') =>
    ({ id, status, conclusion, head_sha: sha, html_url: `https://github.com/${SLUG}/actions/runs/${id}`, created_at: at, display_title: `run ${id}` });

/** A fixture file: CI red for two runs (unit failed), the nightly green. */
function fixture(name: string, table: Record<string, unknown>): string {
    const file = join(scratch, `${name}.json`);
    writeFileSync(file, JSON.stringify(table));
    return file;
}
const RED = fixture('red', {
    [`/repos/${SLUG}/actions/workflows/ci.yml/runs`]: { workflow_runs: [
        run(3, 'failure', 'c'.repeat(40), '2026-10-16T10:00:00Z'),
        run(2, 'failure', 'b'.repeat(40), '2026-10-16T09:00:00Z'),
        run(1, 'success', 'a'.repeat(40), '2026-10-16T08:00:00Z'),
    ] },
    [`/repos/${SLUG}/actions/runs/3/jobs`]: { jobs: [{ name: 'checks', conclusion: 'success' }, { name: 'unit', conclusion: 'failure' }] },
    [`/repos/${SLUG}/actions/workflows/e2e-full.yml/runs`]: { workflow_runs: [run(9, 'success', 'b'.repeat(40), '2026-10-16T00:10:00Z')] },
});
const GREEN = fixture('green', {
    [`/repos/${SLUG}/actions/workflows/ci.yml/runs`]: { workflow_runs: [run(5, null, 'e'.repeat(40), '2026-10-16T11:00:00Z', 'in_progress'), run(4, 'success', 'd'.repeat(40), '2026-10-16T10:30:00Z')] },
    [`/repos/${SLUG}/actions/workflows/e2e-full.yml/runs`]: { workflow_runs: [run(9, 'failure', 'b'.repeat(40), '2026-10-16T00:10:00Z')] },
    [`/repos/${SLUG}/actions/runs/9/jobs`]: { jobs: [{ name: 'sweep (sqlite)', conclusion: 'failure' }] },
    // A run that found its commit tested cancels itself, and the red one before it stays the answer.
    [`/repos/${SLUG}/actions/workflows/e2e-main.yml/runs`]: { workflow_runs: [run(8, 'cancelled', 'd'.repeat(40), '2026-10-16T12:20:00Z'), run(7, 'failure', 'd'.repeat(40), '2026-10-16T09:20:00Z')] },
    [`/repos/${SLUG}/actions/runs/7/jobs`]: { jobs: [{ name: 'sweep (postgres-kysely)', conclusion: 'failure' }] },
});
const OFFLINE = fixture('offline', { __offline: true });

function env(fixtureFile: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    const e: NodeJS.ProcessEnv = { ...process.env, AIMEAT_CI_API_FIXTURE: fixtureFile, AIMEAT_CI_REPO: SLUG,
        AIMEAT_CI_STATE_CACHE: join(scratch, `cache-${Math.random().toString(36).slice(2)}.json`), ...extra };
    delete e.CLAUDECODE; delete e.AIMEAT_SESSION; delete e.AIMEAT_PROJECT; delete e.AIMEAT_WISH; delete e.AIMEAT_CI_STATE;
    return { ...e, ...extra };
}

const sessionStart = (cwd: string, e: NodeJS.ProcessEnv) =>
    execFileSync(BASH as string, [SESSION_START],{ cwd, env: e, encoding: 'utf8', input: '', timeout: 30_000 });

function gitRepo(dir: string): (...a: string[]) => string {
    mkdirSync(dir, { recursive: true });
    const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Hook Test');
    git('config', 'user.email', 'hook@example.invalid');
    git('config', 'commit.gpgsign', 'false');
    return git;
}

describe.skipIf(NO_BASH)('the session-start hook says what CI on main says', { timeout: 90_000 }, () => {
    it('prints a red CI run with its streak and failed job, and the nightly state', () => {
        const out = sessionStart(REPO, env(RED));
        expect(out).toMatch(/CI on main: RED \(ccccccccc, 2026-10-16 10:00 UTC\), 2 run\(s\) in a row since 2026-10-16 09:00 UTC; failed: unit/);
        expect(out).toContain(`https://github.com/${SLUG}/actions/runs/3`);
        expect(out).toMatch(/Nightly E2E sweep: GREEN \(bbbbbbbbb/);
        // This fixture has no run of e2e-main.yml, as a repository without that workflow.
        expect(out).not.toContain('E2E on main');
    });

    it('prints a green CI with the run in progress, and a red nightly with its failed leg', () => {
        const out = sessionStart(REPO, env(GREEN));
        expect(out).toMatch(/CI on main: GREEN \(ddddddddd, 2026-10-16 10:30 UTC\); a run for eeeeeeeee is in progress/);
        expect(out).toMatch(/Nightly E2E sweep: RED .*failed: sweep \(sqlite\)/);
        expect(out).toMatch(/E2E on main, every three hours: RED \(ddddddddd, 2026-10-16 09:20 UTC\), .*failed: sweep \(postgres-kysely\)/);
        expect(out).toContain('is one of them yours?');
    });

    it('says unknown when GitHub cannot be read and nothing is cached, and does not fail', () => {
        const out = sessionStart(REPO, env(OFFLINE));
        expect(out).toContain('CI on main: UNKNOWN');
        expect(out).toContain('the state is unknown');
        expect(out).toContain('=== AIMEAT session start ===');
    });

    it('shows the last answer with its age when GitHub cannot be read now', () => {
        const cache = join(scratch, 'stale-cache.json');
        execFileSync(process.execPath, [CI_STATE, '--max-age=0'], { env: env(RED, { AIMEAT_CI_STATE_CACHE: cache }), encoding: 'utf8' });
        const out = execFileSync(process.execPath, [CI_STATE, '--max-age=0'], { env: env(OFFLINE, { AIMEAT_CI_STATE_CACHE: cache }), encoding: 'utf8' });
        expect(out).toContain('CI on main: RED');
        expect(out).toMatch(/GitHub could not be read: offline \(fixture\); this is what it said .* ago/);
    });
});

describe.skipIf(NO_BASH)('the session-start hook says whether the git hooks are on', { timeout: 90_000 }, () => {
    it('OFF on a clone without core.hooksPath, ON once it names .githooks', () => {
        const dir = join(scratch, 'hooks-state');
        const git = gitRepo(dir);
        expect(sessionStart(dir, env(OFFLINE))).toMatch(/Git hooks: OFF \(core\.hooksPath is unset\)/);
        git('config', 'core.hooksPath', '.githooks');
        expect(sessionStart(dir, env(OFFLINE))).toContain('Git hooks: ON (core.hooksPath .githooks)');
    });
});

describe.skipIf(NO_BASH)('the session-start ritual is the Lifecycle Central flow', { timeout: 90_000 }, () => {
    it('names the session and the project, reads the board with the project, and gives the port range', () => {
        const unnamed = sessionStart(REPO, env(OFFLINE));
        expect(unnamed).toContain('Project: NOT SET');
        const named = sessionStart(REPO, env(OFFLINE, { AIMEAT_SESSION: 'cc-alice-x', AIMEAT_PROJECT: 'aimeat-protocol' }));
        expect(named).toContain('Session name: cc-alice-x');
        expect(named).toContain('Project: aimeat-protocol');
        expect(named).toContain('board_read');
        expect(named).toContain('40251-40499');
        // The worktree hook already wrote the env files; without --force the claimed port is never applied.
        expect(named).toContain('pnpm test:env:init --force');
        // The workspace ids belong to the skill, which can move them; the hook names none.
        expect(named).not.toMatch(/ws-[a-z0-9]{11}/);
    });
});

describe('an agent other than Claude Code is a session when AIMEAT_SESSION is set', { timeout: 90_000 }, () => {
    const PREPARE = join(REPO, '.githooks', 'prepare-commit-msg');
    const PRIVATE_TERMS = join(AIMEAT, 'scripts', 'check-private-terms.mjs');
    const dir = join(scratch, 'agent-session');
    gitRepo(dir);
    const prepare = (extra: Record<string, string>) => {
        const msg = join(dir, `msg-${Math.random().toString(36).slice(2)}.txt`);
        writeFileSync(msg, 'fix(x): a subject\n');
        const r = spawnSync(BASH as string, [PREPARE, msg, 'message'], { cwd: dir, env: env(OFFLINE, extra), encoding: 'utf8' });
        return { status: r.status, stderr: r.stderr, text: readFileSync(msg, 'utf8') };
    };

    it.skipIf(NO_BASH)('the commit hook stamps its Session: and Project: trailers', () => {
        const r = prepare({ AIMEAT_SESSION: 'cx-alice-fix', AIMEAT_PROJECT: 'aimeat-protocol' });
        expect(r.status).toBe(0);
        expect(r.text).toContain('Session: cx-alice-fix');
        expect(r.text).toContain('Project: aimeat-protocol');
        expect(r.text).not.toContain('Wish:');
    });

    it.skipIf(NO_BASH)('the commit hook stamps the Wish: trailer from AIMEAT_WISH, once', () => {
        const r = prepare({ AIMEAT_SESSION: 'cx-alice-fix', AIMEAT_PROJECT: 'aimeat-protocol', AIMEAT_WISH: 'wish-alice-calendar' });
        expect(r.status).toBe(0);
        expect(r.text).toContain('Wish: wish-alice-calendar');
        expect(r.text.match(/^Wish:/gm)).toHaveLength(1);
    });

    it.skipIf(NO_BASH)('the developer\'s own commit is neither stamped nor refused', () => {
        const r = prepare({});
        expect(r.status).toBe(0);
        expect(r.text).not.toContain('Session:');
    });

    it('a missing private-terms list refuses the agent and warns the developer', () => {
        const msg = join(dir, 'terms-msg.txt');
        writeFileSync(msg, 'fix(x): a subject\n');
        const check = (extra: Record<string, string>) => spawnSync(process.execPath, [PRIVATE_TERMS, '--commit', msg],
            { cwd: dir, env: env(OFFLINE, { AIMEAT_PRIVATE_TERMS: join(dir, 'no-such-list.txt'), ...extra }), encoding: 'utf8' });
        const agent = check({ AIMEAT_SESSION: 'cx-alice-fix' });
        expect(agent.status).toBe(1);
        expect(agent.stderr).toContain('no list at');
        const person = check({});
        expect(person.status).toBe(0);
        expect(person.stderr).toContain('Going on without the check');
    });
});

describe('a push on top of a red CI goes on', { timeout: 90_000 }, () => {
    const push = (fixtureFile: string, extra: Record<string, string> = {}) =>
        spawnSync(process.execPath, [CI_STATE, '--push-check'], { cwd: scratch, env: env(fixtureFile, extra), encoding: 'utf8' });

    it('names the red run and refuses neither a session nor a person', () => {
        for (const who of [{ CLAUDECODE: '1' }, { AIMEAT_SESSION: 'cx-alice-fix' }, {}]) {
            const r = push(RED, who as Record<string, string>);
            expect(r.status, r.stderr).toBe(0);
            expect(r.stderr).toContain('the push goes on: CI on main is red');
            expect(r.stderr).toContain(`https://github.com/${SLUG}/actions/runs/3`);
        }
    });

    it('says nothing when CI is green or its state is unknown', () => {
        for (const f of [GREEN, OFFLINE]) {
            const r = push(f, { CLAUDECODE: '1' });
            expect(r.status).toBe(0);
            expect(r.stderr).toBe('');
        }
    });
});

describe.skipIf(NO_BASH)('a worktree made by the WorktreeCreate hook runs the git hooks', { timeout: 90_000 }, () => {
    it('the first commit in the new worktree runs pre-commit', () => {
        const origin = join(scratch, 'origin');
        const og = gitRepo(origin);
        mkdirSync(join(origin, '.githooks'), { recursive: true });
        mkdirSync(join(origin, 'aimeat'), { recursive: true });
        writeFileSync(join(origin, 'aimeat', 'README'), 'placeholder\n');
        const hook = join(origin, '.githooks', 'pre-commit');
        writeFileSync(hook, '#!/bin/sh\necho "pre-commit ran" > "$HOOK_MARKER"\n');
        chmodSync(hook, 0o755);
        og('add', '.');
        og('update-index', '--chmod=+x', '.githooks/pre-commit');
        og('-c', 'core.hooksPath=', 'commit', '-qm', 'origin');

        const clone = join(scratch, 'clone');
        execFileSync('git', ['clone', '-q', origin, clone]);
        const made = execFileSync(BASH as string, [WORKTREE_CREATE], {
            cwd: clone, encoding: 'utf8', timeout: 60_000,
            input: JSON.stringify({ name: 'cc-test-hooks', cwd: clone }),
            env: { ...process.env, AIMEAT_WORKTREE_HOOK_SKIP_INSTALL: '1' },
        }).trim();
        const worktree = join(clone, '.worktrees', 'cc-test-hooks');
        expect(existsSync(worktree), `the hook answered ${made}`).toBe(true);

        const marker = join(scratch, 'hook-ran.txt');
        writeFileSync(join(worktree, 'change.txt'), 'a change\n');
        const wg = (...a: string[]) => execFileSync('git', a, { cwd: worktree, encoding: 'utf8', env: { ...process.env, HOOK_MARKER: marker } });
        wg('add', 'change.txt');
        wg('-c', 'user.name=Hook Test', '-c', 'user.email=hook@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'first commit in the worktree');
        expect(existsSync(marker), 'the pre-commit hook did not run in the new worktree').toBe(true);
    });

    // Claude Code compares the path the hook prints with the session's working directory letter for
    // letter. VS Code starts a session at `c:\dev\...`, git answers `C:/dev/...`, and a session that
    // entered a worktree printed with the other drive-letter case had every shell command refused.
    it.skipIf(process.platform !== 'win32')('prints the worktree path with the drive letter spelled as the caller spelled it', () => {
        const origin = join(scratch, 'origin-case');
        const og = gitRepo(origin);
        mkdirSync(join(origin, 'aimeat'), { recursive: true });
        writeFileSync(join(origin, 'aimeat', 'README'), 'placeholder\n');
        og('add', '.');
        og('-c', 'core.hooksPath=', 'commit', '-qm', 'origin');
        const clone = join(scratch, 'clone-case');
        execFileSync('git', ['clone', '-q', origin, clone]);
        const first = clone.charAt(0);
        const flipped = (first === first.toUpperCase() ? first.toLowerCase() : first.toUpperCase()) + clone.slice(1);
        const made = execFileSync(BASH as string, [WORKTREE_CREATE], {
            cwd: clone, encoding: 'utf8', timeout: 60_000,
            input: JSON.stringify({ name: 'cc-test-case', cwd: flipped }),
            env: { ...process.env, AIMEAT_WORKTREE_HOOK_SKIP_INSTALL: '1' },
        }).trim();
        expect(made).toBe(join(flipped, '.worktrees', 'cc-test-case'));
    });
});
