/**
 * @file test/unit/ready-last-run.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a refused `pnpm ready` is continued from its reds (scripts/lib/ready-last-run.ts):
 *   always, also after a rebase, with no new commit and when a stage never ran.
 * @version-history
 *   v2.0.0 — 2026-12-25 — An early stop no longer starts over (the rule changed that day).
 *   v1.1.0 — 2026-12-25 — A rebase, and a run on the same commit, continue it too.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { againAfterRed, writeLastRun } from '../../scripts/lib/ready-last-run.js';

let root: string;
let head: string;
const RED = { checks: [], unit: ['test/unit/a.test.ts'], suites: [], unrun: [] as string[] };
const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
const change = (file: string, text: string): void => { writeFileSync(join(root, file), text); git('add', file); };
/** Main gains a commit, and the session's work is put on top of it. */
const rebased = (theirs: () => void): void => {
    git('checkout', '-q', '--detach', 'origin/main');
    theirs(); git('commit', '-qm', 'theirs');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('cherry-pick', head);
};
const again = () => againAfterRed({ stateDir: join(root, '.git'), session: 's', head: git('rev-parse', 'HEAD'), git });

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aimeat-last-run-'));
    git('init', '-q');
    change('main.txt', 'one\ntwo\nthree\nfour\nfive\n'); git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    change('work.txt', 'work'); change('other.txt', 'other'); git('commit', '-qm', 'work');
    head = git('rev-parse', 'HEAD');
    writeLastRun(join(root, '.git'), 's', { head, red: RED });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('a refused run', () => {
    it('is continued after an added commit, with the files that commit changed', () => {
        change('work.txt', 'work, fixed'); git('commit', '-qm', 'fix');
        expect(again()).toEqual({ fix: ['work.txt'], red: RED });
    });
    it('is continued after the commit was amended, with the files that differ', () => {
        change('work.txt', 'work, fixed'); git('commit', '-q', '--amend', '--no-edit');
        expect(again()).toEqual({ fix: ['work.txt'], red: RED });
    });
    it('is continued with nothing but its reds after a rebase onto another main, and on the same commit', () => {
        expect(again()).toEqual({ fix: [], red: RED });
        rebased(() => change('theirs.txt', 'theirs'));
        expect(again()).toEqual({ fix: [], red: RED });
    });
    it('names only the fix after a rebase with a fix on top', () => {
        rebased(() => change('theirs.txt', 'theirs'));
        change('work.txt', 'work, fixed'); git('commit', '-qm', 'fix');
        expect(again()).toEqual({ fix: ['work.txt'], red: RED });
    });
    it('does not count main moving the lines of a file the session changed too', () => {
        change('main.txt', 'one\ntwo\nthree\nfour\nFIVE\n'); git('commit', '-q', '--amend', '--no-edit');
        head = git('rev-parse', 'HEAD');
        writeLastRun(join(root, '.git'), 's', { head, red: RED });
        rebased(() => change('main.txt', 'zero\none\ntwo\nthree\nfour\nfive\n'));
        expect(git('show', 'HEAD:main.txt')).toBe('zero\none\ntwo\nthree\nfour\nFIVE');
        expect(again()).toEqual({ fix: [], red: RED });
    });
    it('names a binary file whose bytes changed', () => {
        writeFileSync(join(root, 'a.bin'), Buffer.from([0, 1, 2])); git('add', 'a.bin'); git('commit', '-q', '--amend', '--no-edit');
        writeLastRun(join(root, '.git'), 's', { head: git('rev-parse', 'HEAD'), red: RED });
        writeFileSync(join(root, 'a.bin'), Buffer.from([0, 1, 3])); git('add', 'a.bin'); git('commit', '-q', '--amend', '--no-edit');
        expect(again()).toEqual({ fix: ['a.bin'], red: RED });
    });
    it('is a new start when an older record names nothing: its red could not be read', () => {
        const file = join(root, '.git', 'last', 's.json');
        writeFileSync(file, JSON.stringify({ head, red: { ...RED, unit: [] } }));
        expect(again()).toBeNull();
        writeLastRun(join(root, '.git'), 's', { head, red: { ...RED, unit: [] } });
        expect(again()).toEqual({ fix: [], red: { ...RED, unit: [] } });
    });
    it('is continued with no new commit, and when a stage never ran', () => {
        expect(again()).toEqual({ fix: [], red: RED });
        writeLastRun(join(root, '.git'), 's', { head, red: { ...RED, unrun: ['postgres'] } });
        expect(again()).toEqual({ fix: [], red: { ...RED, unrun: ['postgres'] } });
    });
    it('is a new start when there was none', () => {
        writeLastRun(join(root, '.git'), 's', null);
        expect(again()).toBeNull();
    });
});
