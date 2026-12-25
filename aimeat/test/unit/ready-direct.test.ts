/**
 * @file test/unit/ready-direct.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description pnpm ready takes finished commits to main at once: what was green does not run again, a red
 *   or a conflict leaves main as it is, and a main that moved is met by one more round. Real git
 *   repositories in a temporary folder; the checks are stand-ins that record what was asked.
 * @version-history
 *   v1.1.0 — 2026-12-25 — A removed or unknown flag is refused, by the function and by the script itself.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { AFTER_REBASE, bringDirect, MAX_ROUNDS, READY_USAGE, readyArgs, type DirectDeps } from '../../scripts/lib/ready-direct.js';

let root: string;
const run = (cwd: string, ...a: string[]): string =>
    execFileSync('git', ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const mine = (): string => join(root, 'alice');
const other = (): string => join(root, 'bob');
const commit = (cwd: string, file: string, text: string): string => {
    mkdirSync(join(cwd, file, '..'), { recursive: true });
    writeFileSync(join(cwd, file), text);
    run(cwd, 'add', '-A');
    run(cwd, 'commit', '-q', '-m', file);
    return run(cwd, 'rev-parse', 'HEAD');
};
const mainNow = (): string => run(join(root, 'origin.git'), 'rev-parse', 'main');

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aimeat-ready-direct-'));
    run(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    run(root, 'clone', '-q', 'origin.git', 'alice');
    commit(mine(), 'a.txt', 'one\n');
    run(mine(), 'push', '-q', 'origin', 'HEAD:main');
    run(root, 'clone', '-q', 'origin.git', 'bob');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What bob lands on main while alice works. */
const bobLands = (file: string, text: string): string => {
    run(other(), 'pull', '-q', '--rebase', 'origin', 'main');
    const sha = commit(other(), file, text);
    run(other(), 'push', '-q', 'origin', 'HEAD:main');
    return sha;
};

function deps(o: Partial<DirectDeps> & { green?: boolean } = {}): { d: DirectDeps; ran: string[] } {
    const ran: string[] = [];
    const git = (...a: string[]): string => run(mine(), ...a);
    const d: DirectDeps = {
        git,
        rebase: () => { git('rebase', '-q', 'origin/main'); return []; },
        checks: (only) => { ran.push(only ? `checks ${only.join(',')}` : 'checks'); return 0; },
        units: () => { ran.push('units'); return 0; },
        typecheck: () => { ran.push('typecheck'); return 0; },
        push: (sha) => { ran.push('push'); try { git('push', '-q', 'origin', `${sha}:refs/heads/main`); return 0; } catch { return 1; } },
        wasGreen: () => o.green ?? true,
        say: () => undefined,
        ...o,
    };
    return { d, ran };
}

describe('what the command line asks for', () => {
    it('takes the flags of the direct run', () => {
        expect(readyArgs([])).toEqual({ help: false, fresh: false, mainRed: [] });
        expect(readyArgs(['--', '--fresh', '--main-red=check:locales,typecheck', '--main-red=check:changelog']))
            .toEqual({ help: false, fresh: true, mainRed: ['check:locales', 'typecheck', 'check:changelog'] });
        expect(readyArgs(['--help'])).toMatchObject({ help: true });
    });

    it.each([
        ['--full', 'pnpm nightly:preflight --dispatch'],
        ['--no-merge', 'pnpm test:e2e:reach --run'],
        ['--no-checks', '--main-red=<check>'],
        ['--workers=2', 'runs no E2E suite'],
    ])('refuses %s, which is gone, and says what to do instead', (flag, instead) => {
        const r = readyArgs(['--fresh', flag]);
        expect(r).toEqual({ refusal: expect.stringContaining(`${flag.split('=')[0]} is removed: `) });
        expect((r as { refusal: string }).refusal).toContain(instead);
        expect((r as { refusal: string }).refusal).not.toContain('\n');
    });

    it('refuses a flag and a word it does not know, and --main-red with no check', () => {
        for (const a of ['--fulll', '--dry-run', 'now', '--fresh=1']) expect(readyArgs([a]), a).toEqual({ refusal: expect.stringContaining(a) });
        for (const a of ['--main-red', '--main-red=']) expect(readyArgs([a]), a).toEqual({ refusal: expect.stringContaining('names the check') });
    });

    it('the script itself prints the usage, and exits 1 on a removed flag, before it looks at git or a session', { timeout: 60_000 }, () => {
        const aimeat = fileURLToPath(new URL('../..', import.meta.url));
        const env = { ...process.env, AIMEAT_SESSION: '' };
        const ready = (cwd: string, ...a: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(aimeat, 'scripts', 'ready.ts'), ...a], { cwd, env, encoding: 'utf8', timeout: 30_000 });
        const help = ready(root, '--help');
        expect([help.status, help.stdout.trim()]).toEqual([0, READY_USAGE]);
        const gone = ready(root, '--no-merge');
        expect(gone.status).toBe(1);
        expect(gone.stderr.trim()).toMatch(/^\[ready\] --no-merge is removed: .*$/);
    });
});

describe('pnpm ready brings finished commits to main at once', () => {
    it('runs nothing again when the session saw everything green and main did not move', () => {
        const head = commit(mine(), 'aimeat/src/x.ts', 'export const x = 1;\n');
        const { d, ran } = deps();
        expect(bringDirect(d)).toEqual({ ok: true, main: head });
        expect(ran).toEqual(['push']);
        expect(mainNow()).toBe(head);
    });

    it('runs what the session has not run', () => {
        commit(mine(), 'b.txt', 'b\n');
        const { d, ran } = deps({ green: false });
        expect(bringDirect(d).ok).toBe(true);
        expect(ran).toEqual(['checks', 'units', 'push']);
    });

    it('after others landed, runs only the checks two green changes can turn red together', () => {
        commit(mine(), 'aimeat/src/x.ts', 'export const x = 1;\n');
        const theirs = bobLands('c.txt', 'c\n');
        const { d, ran } = deps();
        const r = bringDirect(d);
        expect(r.ok).toBe(true);
        expect(ran).toEqual([`checks ${AFTER_REBASE.join(',')}`, 'typecheck', 'push']);
        expect(run(join(root, 'origin.git'), 'log', '--format=%H', 'main').split('\n')).toContain(theirs);
    });

    it('needs no type check when the session changed no code', () => {
        commit(mine(), 'docs.md', 'words\n');
        bobLands('c.txt', 'c\n');
        const { d, ran } = deps();
        expect(bringDirect(d).ok).toBe(true);
        expect(ran).not.toContain('typecheck');
    });
});

describe('main is left as it was', () => {
    it('when a check is red', () => {
        commit(mine(), 'b.txt', 'b\n');
        const was = mainNow();
        const { d, ran } = deps({ green: false, checks: () => 1 });
        const r = bringDirect(d);
        expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('check:fast is red') });
        expect(ran).not.toContain('push');
        expect(mainNow()).toBe(was);
    });

    it('when the commits conflict, and the worktree is back where it was', () => {
        const head = commit(mine(), 'a.txt', 'alice\n');
        const theirs = bobLands('a.txt', 'bob\n');
        const { d, ran } = deps();
        expect(bringDirect(d)).toMatchObject({ ok: false, reason: expect.stringContaining('a.txt') });
        expect(ran).toEqual([]);
        expect(mainNow()).toBe(theirs);
        expect(run(mine(), 'rev-parse', 'HEAD')).toBe(head);
        expect(run(mine(), 'status', '--porcelain')).toBe('');
    });

    it('when a hook refuses the push', () => {
        commit(mine(), 'b.txt', 'b\n');
        const was = mainNow();
        const { d } = deps({ push: () => 1 });
        expect(bringDirect(d)).toMatchObject({ ok: false, reason: expect.stringContaining('refused') });
        expect(mainNow()).toBe(was);
    });

    it('when the worktree was edited during the run', () => {
        commit(mine(), 'b.txt', 'b\n');
        const was = mainNow();
        const { d } = deps({ green: false, units: () => { writeFileSync(join(mine(), 'b.txt'), 'edited\n'); return 0; } });
        expect(bringDirect(d)).toMatchObject({ ok: false, reason: expect.stringContaining('changed during the run') });
        expect(mainNow()).toBe(was);
    });
});

describe('main moves during the run', () => {
    it('goes onto it again and lands, and runs no unit file twice', () => {
        commit(mine(), 'b.txt', 'b\n');
        let units = 0;
        const { d, ran } = deps({ green: false, units: () => { units++; bobLands('c.txt', 'c\n'); return 0; } });
        expect(bringDirect(d).ok).toBe(true);
        expect(units).toBe(1);
        expect(ran.filter(x => x === 'push')).toHaveLength(2);
        expect(run(join(root, 'origin.git'), 'ls-tree', '--name-only', 'main').split('\n').sort()).toEqual(['a.txt', 'b.txt', 'c.txt']);
    });

    it('stops after a fixed number of rounds', () => {
        commit(mine(), 'b.txt', 'b\n');
        let n = 0;
        const { d } = deps({ push: () => { bobLands(`c${n++}.txt`, 'c\n'); return 1; } });
        expect(bringDirect(d)).toMatchObject({ ok: false, reason: expect.stringContaining(`${MAX_ROUNDS} times`) });
        expect(n).toBe(MAX_ROUNDS);
    });
});

describe('a check that main fails without the session', () => {
    it('does not stop the push when it is named', () => {
        commit(mine(), 'aimeat/src/x.ts', 'export const x = 1;\n');
        bobLands('c.txt', 'c\n');
        const { d, ran } = deps({ mainRed: ['check:locales', 'typecheck'] });
        expect(bringDirect(d).ok).toBe(true);
        expect(ran[0]).not.toContain('check:locales');
        expect(ran).not.toContain('typecheck');
    });

    it('is left out of the first run of check:fast too', () => {
        commit(mine(), 'b.txt', 'b\n');
        const named: (string[] | undefined)[] = [];
        const { d } = deps({
            green: false, mainRed: ['check:feature-list'],
            checks: (_only, mainRed) => { named.push(mainRed); return mainRed?.includes('check:feature-list') ? 0 : 1; },
        });
        expect(bringDirect(d).ok).toBe(true);
        expect(named).toEqual([['check:feature-list']]);
    });
});
