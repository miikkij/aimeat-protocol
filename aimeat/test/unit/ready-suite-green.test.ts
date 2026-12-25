/**
 * @file test/unit/ready-suite-green.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A suite the session saw green is not run again by test:e2e:reach on the same code
 *   (scripts/lib/suite-green.ts): the key of a change holds over the commit and over a rebase onto a
 *   newer main, and one changed line of code gives another.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeKey, greenSuites, recordGreenSuites, withoutGreen } from '../../scripts/lib/suite-green.js';

const repo = mkdtempSync(path.join(tmpdir(), 'aimeat-suite-green-'));
const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const put = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
};
const commit = (message: string): void => { git('add', '.'); git('commit', '-q', '-m', message); };

beforeAll(() => {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'alice');
    git('config', 'user.email', 'alice@example.test');
    git('config', 'core.autocrlf', 'false');
    put('aimeat/src/a.ts', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n');
    commit('main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', '-b', 'work');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('the key of a change', () => {
    let key: string | null;

    it('is none without a change, and one for the change on disk with its new files', () => {
        expect(changeKey(git)).toBeNull();
        put('aimeat/src/a.ts', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\nEIGHT\n');
        put('aimeat/test/e2e-a.ts', 'a new suite\n');
        key = changeKey(git);
        expect(key).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is the same after the commit, and after a rebase onto a main that changed the same file elsewhere', () => {
        commit('work');
        expect(changeKey(git)).toBe(key);
        git('checkout', '-q', 'main');
        put('aimeat/src/a.ts', 'zero\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n');
        put('aimeat/src/other.ts', 'of main\n');
        commit('main moves');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        git('checkout', '-q', 'work');
        git('rebase', '-q', 'main');
        expect(changeKey(git)).toBe(key);
    });

    it('does not move for a document or a unit test, and moves for code and for a new file\'s content', () => {
        put('docs/x.md', 'words\n');
        put('aimeat/test/unit/x.test.ts', 'a unit test\n');
        expect(changeKey(git)).toBe(key);
        put('aimeat/test/e2e-a.ts', 'a changed suite\n');
        expect(changeKey(git)).not.toBe(key);
        put('aimeat/test/e2e-a.ts', 'a new suite\n');
        put('aimeat/src/b.ts', 'new code\n');
        expect(changeKey(git)).not.toBe(key);
        rmSync(path.join(repo, 'aimeat/src/b.ts'));
        expect(changeKey(git)).toBe(key);
    });
});

describe('the record of green suites', () => {
    const state = path.join(repo, 'state');

    it('holds the suites of every run on the same change, and nothing for another', () => {
        recordGreenSuites(state, 'k1', 'sqlite', ['e2e-a']);
        recordGreenSuites(state, 'k1', 'postgres', ['e2e-b']);
        expect([...greenSuites(state, 'k1')].sort()).toEqual(['postgres:e2e-b', 'sqlite:e2e-a']);
        expect(greenSuites(state, 'k2').size).toBe(0);
        expect(greenSuites(state, null).size).toBe(0);
    });

    it('leaves a suite out that was green on either backend, but for a storage change on that backend only', () => {
        const green = greenSuites(state, 'k1');
        expect(withoutGreen(['e2e-a', 'e2e-b', 'e2e-c'], green, 'postgres', false)).toEqual(['e2e-c']);
        expect(withoutGreen(['e2e-a', 'e2e-b', 'e2e-c'], green, 'postgres', true)).toEqual(['e2e-a', 'e2e-c']);
    });
});
