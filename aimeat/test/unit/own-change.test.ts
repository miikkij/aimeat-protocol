/**
 * @file test/unit/own-change.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The change a branch brings to main (scripts/lib/own-change.ts) is the same after a rebase
 *   onto a newer main, also when main moved the lines of the same file, and differs after an edit.
 * @version-history
 *   v3.0.0 — 2026-12-25 — Was ready-last-run.test.ts; the refused batch it continued is gone.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownChange } from '../../scripts/lib/own-change.js';

let root: string;
let before: Map<string, string>;
const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
const change = (file: string, data: string | Buffer): void => { writeFileSync(join(root, file), data); git('add', file); };
const amend = (): void => { git('commit', '-q', '--amend', '--no-edit'); };
/** Main gains a commit, and the session's work is put on top of it. */
const rebased = (file: string, text: string): void => {
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach', 'origin/main');
    change(file, text); git('commit', '-qm', 'theirs');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('cherry-pick', head);
};
/** The files whose change differs from the one read at the start. */
const differs = (head: string | null = 'HEAD'): string[] => {
    const now = ownChange(git, head);
    return [...new Set([...before.keys(), ...now.keys()])].filter(f => before.get(f) !== now.get(f)).sort();
};

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aimeat-own-change-'));
    git('init', '-q');
    change('main.txt', 'one\ntwo\nthree\nfour\nfive\n'); git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    change('main.txt', 'one\ntwo\nthree\nfour\nFIVE\n'); change('work.txt', 'work\n'); change('a.bin', Buffer.from([0, 1, 2]));
    git('commit', '-qm', 'work');
    before = ownChange(git, 'HEAD');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the change a branch brings to main', () => {
    it('names the files of the session', () => {
        expect([...before.keys()].sort()).toEqual(['a.bin', 'main.txt', 'work.txt']);
    });
    it('is the same after a rebase, also when main moved the lines of a file the session changed', () => {
        rebased('main.txt', 'zero\none\ntwo\nthree\nfour\nfive\n');
        expect(git('show', 'HEAD:main.txt')).toBe('zero\none\ntwo\nthree\nfour\nFIVE');
        expect(differs()).toEqual([]);
    });
    it('names the file of an added commit and of an amended one', () => {
        change('work.txt', 'work, fixed\n'); git('commit', '-qm', 'fix');
        expect(differs()).toEqual(['work.txt']);
        git('reset', '-q', '--soft', 'HEAD~1'); amend();
        expect(differs()).toEqual(['work.txt']);
    });
    it('names a binary file whose bytes changed', () => {
        change('a.bin', Buffer.from([0, 1, 3])); amend();
        expect(differs()).toEqual(['a.bin']);
    });
    it('reads an edit that is not committed only when no commit is named', () => {
        writeFileSync(join(root, 'work.txt'), 'edited\n');
        expect(differs(null)).toEqual(['work.txt']);
        expect(differs('HEAD')).toEqual([]);
    });
});
