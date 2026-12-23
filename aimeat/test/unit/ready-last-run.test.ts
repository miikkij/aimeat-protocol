/**
 * @file test/unit/ready-last-run.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When a refused `pnpm ready` is continued from its reds (scripts/lib/ready-last-run.ts):
 *   after an added or an amended commit, never after a rebase or a run that left a stage out.
 * @version-history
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
const again = () => againAfterRed({ stateDir: join(root, '.git'), session: 's', head: git('rev-parse', 'HEAD'), git });

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aimeat-last-run-'));
    git('init', '-q');
    change('main.txt', 'main'); git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    change('work.txt', 'work'); change('other.txt', 'other'); git('commit', '-qm', 'work');
    head = git('rev-parse', 'HEAD');
    writeLastRun(join(root, '.git'), 's', { head, red: RED });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('a refused run', () => {
    it('is continued after an added commit, with the files that commit changed', () => {
        change('work.txt', 'work, fixed'); git('commit', '-qm', 'fix');
        expect(again()).toEqual({ onlyFiles: ['work.txt'], red: RED });
    });
    it('is continued after the commit was amended, with the files that differ', () => {
        change('work.txt', 'work, fixed'); git('commit', '-q', '--amend', '--no-edit');
        expect(again()).toEqual({ onlyFiles: ['work.txt'], red: RED });
    });
    it('is a new start after a rebase onto another main', () => {
        git('checkout', '-q', '--detach', 'origin/main');
        change('theirs.txt', 'theirs'); git('commit', '-qm', 'theirs');
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        git('cherry-pick', head);
        expect(again()).toBeNull();
    });
    it('is a new start when a stage never ran, when nothing changed, and when there was none', () => {
        expect(again()).toBeNull();
        change('work.txt', 'work, fixed'); git('commit', '-qm', 'fix');
        writeLastRun(join(root, '.git'), 's', { head, red: { ...RED, unrun: ['the suites'] } });
        expect(again()).toBeNull();
        writeLastRun(join(root, '.git'), 's', null);
        expect(again()).toBeNull();
    });
});
