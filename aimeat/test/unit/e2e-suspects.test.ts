/**
 * @file test/unit/e2e-suspects.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The commits the E2E run on main names for a red suite (scripts/e2e-suspects.ts): since when a
 *   suite was green, the order of the candidates, the words for none, and the script itself on a real git
 *   repository in a temporary folder, over two runs.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 *   v1.0.1 — 2026-12-26 — The script may take three minutes: on a machine at full load its start alone took 18 s,
 *     and the 60 s limit killed a correct run. A killed run now says so.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { greenAt, nextState, rankSuspects, report, type Commit } from '../../scripts/e2e-suspects.js';

const commit = (sha: string, needs: string[][], own: string[] = []): Commit => ({ sha: sha.repeat(40).slice(0, 40), subject: `change ${sha}`, session: '', own, needs });

describe('the last commit a suite was green at', () => {
    const before = { commit: 'c2', red: { 'e2e-old': 'c1', 'e2e-never': null } };

    it('is the run before, or what that run knew of a suite red there', () => {
        expect(greenAt(before, 'e2e-new')).toBe('c2');
        expect(greenAt(before, 'e2e-old')).toBe('c1');
        expect(greenAt(before, 'e2e-never')).toBeNull();
        expect(greenAt(null, 'e2e-new')).toBeNull();
    });

    it('goes to the next run, and a run with a shard missing changes nothing', () => {
        expect(nextState(before, 'c3', ['e2e-old', 'e2e-new'], true)).toEqual({ commit: 'c3', red: { 'e2e-old': 'c1', 'e2e-new': 'c2' } });
        expect(nextState(before, 'c3', ['e2e-new'], false)).toBe(before);
    });
});

describe('the order of the candidates', () => {
    const wide = commit('a', [['e2e-x', 'e2e-1', 'e2e-2', 'e2e-3']]);
    const narrow = commit('b', [['e2e-x', 'e2e-1']]);
    const itself = commit('c', [], ['e2e-x']);
    const other = commit('d', [['e2e-1']]);

    it('a change of the suite first, then the one that fewest suites reach, and none that does not reach it', () => {
        expect(rankSuspects('e2e-x', [wide, other, narrow, itself])).toEqual([itself, narrow, wide]);
    });

    it('the same suites for many functions count once', () => {
        const many = commit('e', Array.from({ length: 50 }, () => ['e2e-x', 'e2e-1', 'e2e-2', 'e2e-3']));
        expect(rankSuspects('e2e-x', [many, narrow])[0]).toBe(narrow);
    });

    it('is written with three names at most, and says when there is none', () => {
        const row = (commits: Commit[], since: string | null = 'f'.repeat(40)) => report([{ suite: 'e2e-x', since, commits }]);
        const text = row([wide, narrow, itself, commit('9', [['e2e-x', '1', '2', '3', '4', '5']])]);
        expect(text).toContain('4 of the 4 commit(s) since it was green at ffffffffff');
        expect(text.match(/\n {2}- /g)).toHaveLength(3);
        expect(row([other])).toContain('none of the 1 commit(s)');
        expect(row([], null)).toContain('no earlier run');
        expect(row([{ ...narrow, subject: 'a `b` c', session: 'cc-alice-x' }])).toContain("`a 'b' c` (cc-alice-x)");
    });
});

/** The limit for one start of the script: it stops a hang, it does not measure speed. */
const SCRIPT_LIMIT_MS = 180_000;

// Three runs of the script, and the git commands between them.
describe('the script over two runs', { timeout: 4 * SCRIPT_LIMIT_MS }, () => {
    let root = '';
    let aimeat = '';
    const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
    const write = (file: string, text: string): void => { mkdirSync(dirname(join(aimeat, file)), { recursive: true }); writeFileSync(join(aimeat, file), text); };
    const save = (message: string): string => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
    /** One run whose single shard was red for `red`, and the text the script wrote. */
    const sweep = (red: string[]): string => {
        const suites = ['e2e-notes', 'e2e-other'].map(name => ({ name, passed: 1, failed: 0, skipped: 0, total: 1, time: '1', exitCode: 0, lane: 0, cycleMs: 1, anonymous: 'on', red: red.includes(name), note: '' }));
        write('out/results/results-postgres-kysely-1.json', JSON.stringify({ dbType: 'postgres-kysely', shard: '1/1', wallMs: 1, suites }));
        const script = fileURLToPath(new URL('../../scripts/e2e-suspects.ts', import.meta.url));
        const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), script, '--dir=out/results', '--shards=1', '--state=out/state.json', '--state-out=out/state.json', '--out=out/suspects.md'], { cwd: aimeat, encoding: 'utf8', timeout: SCRIPT_LIMIT_MS });
        expect(r.status, r.error?.message ?? r.stderr).toBe(0);
        return readFileSync(join(aimeat, 'out/suspects.md'), 'utf8');
    };

    beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), 'aimeat-e2e-suspects-'));
        aimeat = join(root, 'aimeat');
        write('.gitignore', 'coverage-e2e/\nout/\n');
        write('test/run-e2e-ci.ts', "const ALL_SUITES = [\n    'test/e2e-notes.ts',\n    'test/e2e-other.ts',\n];\n");
        write('test/e2e-notes.ts', "await get('/v1/notes');\n");
        write('test/e2e-other.ts', "await get('/v1/other');\n");
        write('src/routes/notes.ts', "router.get('/v1/notes', one);\n");
        write('src/routes/other.ts', "router.get('/v1/other', one);\n");
        git('init', '-q');
        save('base');
    });
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('names the commit that reaches the red suite, also when the next run is still red', () => {
        expect(sweep([])).toBe('');
        write('src/routes/other.ts', "router.get('/v1/other', two);\n");
        const other = save('other changes');
        write('src/routes/notes.ts', "router.get('/v1/notes', two);\n");
        const notes = save('notes change\n\nSession: cc-alice-notes');
        const text = sweep(['e2e-notes']);
        expect(text).toContain('1 of the 2 commit(s)');
        expect(text).toContain(`${notes.slice(0, 10)} \`notes change\` (cc-alice-notes)`);
        expect(text).not.toContain(other.slice(0, 10));

        write('src/routes/other.ts', "router.get('/v1/other', three);\n");
        save('other changes again');
        expect(sweep(['e2e-notes'])).toContain(notes.slice(0, 10));
        // Nobody's checkout moved, and the worktree of the reading is gone.
        expect(git('worktree', 'list').split('\n')).toHaveLength(1);
        expect(git('log', '-1', '--format=%s')).toBe('other changes again');
        expect(existsSync(join(aimeat, 'coverage-e2e'))).toBe(false);
    });
});
