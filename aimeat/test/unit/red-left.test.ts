/**
 * @file test/unit/red-left.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description After a red `pnpm check:fast` or `pnpm test:changed`, only what was red runs again when what
 *   came since is its fix, and new work is told apart from the fix, so no run of the red alone marks a tree
 *   green that holds work no run has seen (scripts/lib/red-left.ts).
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial; two cases moved here from ready-left.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KEEP_MS, filesNamedIn, recordGreen, redLeft, workNow, writeRedLeft } from '../../scripts/lib/red-left.js';

let root: string;
/** The package folder, where both commands run. */
let aimeat: string;
const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
const put = (path: string, text: string): void => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const commit = (files: Record<string, string>, ...how: string[]): void => {
    for (const [p, t] of Object.entries(files)) put(p, t);
    git('add', '--', ...Object.keys(files));
    git('commit', '-qm', Object.keys(files)[0]!, ...how);
};
const left = (kind: 'checks' | 'units' = 'checks', now = Date.now()): ReturnType<typeof redLeft> => redLeft(aimeat, kind, workNow(aimeat), now);
const red = (names: string[], output = '', kind: 'checks' | 'units' = 'checks'): void => writeRedLeft(aimeat, kind, { red: names, output, start: workNow(aimeat) });
const recordOf = (): string => { const dir = join(root, '.git', 'aimeat-ready', 'red'); return join(dir, readdirSync(dir)[0]!); };

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aimeat-red-left-'));
    aimeat = join(root, 'aimeat');
    git('init', '-q', '-b', 'main');
    commit({ 'aimeat/locales/fi.json': '{}', 'aimeat/src/a.ts': 'a', 'aimeat/src/b.ts': 'b', 'aimeat/src/c.ts': 'c', 'docs/page.md': 'd' });
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    commit({ 'aimeat/src/a.ts': 'a2' }); // the session's change
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('what is kept', () => {
    it('is what was red, until it is green', () => {
        expect(left()).toBeNull();
        red(['check:deps']);
        expect(left()).toEqual({ red: ['check:deps'], newFiles: [] });
        expect(left('units')).toBeNull();
        red([]);
        expect(left()).toBeNull();
    });

    it('does not narrow the run of another branch or of another day', () => {
        red(['test/unit/a.test.ts'], '', 'units');
        expect(left('units', Date.now() + KEEP_MS + 1)).toBeNull();
        git('checkout', '-qb', 'other');
        expect(left('units')).toBeNull();
    });
});

describe('the fix of a red', () => {
    it('is a new commit, an amend and an edit in the files of the change', () => {
        red(['check:locales']);
        commit({ 'aimeat/src/a.ts': 'a3' });
        expect(left()?.newFiles).toEqual([]);
        commit({ 'aimeat/src/a.ts': 'a4' }, '--amend');
        expect(left()?.newFiles).toEqual([]);
        put('aimeat/src/a.ts', 'a5');
        expect(left()?.newFiles).toEqual([]);
        git('checkout', '-q', 'origin/main', '--', 'aimeat/src/a.ts');
        expect(left()?.newFiles).toEqual([]);
    });

    it('is a file the red output named, in either slash, from the package or the repository', () => {
        red(['check:locales'], `  ✗ locales/fi.json: a key is missing\n  ${join(root, 'docs', 'page.md')}:3 a heading\n  src\\b.ts(4,2): error`);
        commit({ 'aimeat/locales/fi.json': '{"a":1}', 'docs/page.md': 'e', 'aimeat/src/b.ts': 'b2' });
        expect(left()?.newFiles).toEqual([]);
    });

    it('stays the fix after a rebase: the commits of main are not the session\'s', () => {
        red(['check:locales']);
        git('checkout', '-q', '--detach', 'origin/main');
        commit({ 'aimeat/src/b.ts': 'by another session', 'aimeat/src/new.ts': 'n' });
        git('update-ref', 'refs/remotes/origin/main', 'HEAD');
        git('checkout', '-q', 'main');
        git('rebase', '-q', 'origin/main');
        expect(left()).toEqual({ red: ['check:locales'], newFiles: [] });
    });
});

describe('new work after a red', () => {
    it('is told by its files: three commits of other files after a red check:locales', () => {
        red(['check:locales'], '  ✗ locales/fi.json: a key is missing');
        commit({ 'aimeat/src/b.ts': 'b2' });
        commit({ 'aimeat/src/c.ts': 'c2' });
        commit({ 'aimeat/src/d.ts': 'd' });
        expect(left()).toEqual({ red: ['check:locales'], newFiles: ['aimeat/src/b.ts', 'aimeat/src/c.ts', 'aimeat/src/d.ts'] });
    });

    it('is also an uncommitted file, an untracked one, and the new name of a renamed one', () => {
        red(['check:locales']);
        put('aimeat/src/b.ts', 'b2');
        put('aimeat/src/new.ts', 'n');
        git('mv', 'aimeat/src/a.ts', 'aimeat/src/moved.ts');
        expect(left()?.newFiles).toEqual(['aimeat/src/b.ts', 'aimeat/src/moved.ts', 'aimeat/src/new.ts']);
    });

    it('is assumed when the record or the repository does not say what the change was', () => {
        red(['check:locales']);
        const { at, red: names } = JSON.parse(readFileSync(recordOf(), 'utf8')) as { at: number; red: string[] };
        writeFileSync(recordOf(), JSON.stringify({ at, red: names })); // as v1.0.0 wrote it
        expect(left()).toEqual({ red: ['check:locales'], newFiles: null });
        red(['check:locales']);
        git('update-ref', '-d', 'refs/remotes/origin/main');
        expect(left()).toEqual({ red: ['check:locales'], newFiles: null });
    });
});

describe('the files a red output names', () => {
    it('are the ones that exist, once each, and no address, number or bare word', () => {
        expect(filesNamedIn(aimeat, 'src/a.ts:1 ./src/a.ts https://example.com/x.html and/or 12/25.5 src/none.ts docs/page.md.')).toEqual(['aimeat/src/a.ts', 'docs/page.md']);
    });
});

describe('the tree marked green', () => {
    const marked = (tree: string): boolean => existsSync(join(root, '.git', 'aimeat-ready', 'checks', `${tree}.json`));

    it('is the one the run started on, with nothing uncommitted', () => {
        expect(recordGreen(aimeat, 'checks', workNow(aimeat))).toBe(true);
        expect(marked(git('rev-parse', 'HEAD^{tree}'))).toBe(true);
    });

    it('is none when a commit or an edit came during the run', () => {
        const start = workNow(aimeat);
        commit({ 'aimeat/src/b.ts': 'b2' });
        expect(recordGreen(aimeat, 'checks', start)).toBe(false);
        expect(marked(git('rev-parse', 'HEAD^{tree}'))).toBe(false);
        const again = workNow(aimeat);
        put('aimeat/src/b.ts', 'b3');
        expect(recordGreen(aimeat, 'checks', again)).toBe(false);
        expect(recordGreen(aimeat, 'checks', workNow(aimeat))).toBe(false);
    });
});
