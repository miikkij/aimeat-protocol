/**
 * @file test/unit/e2e-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which E2E suites a change reaches (scripts/lib/e2e-reach.ts, `pnpm test:e2e:reach`): the
 *   most telling ones within two minutes, the lookup by name for what the coverage map does not know, and the files no
 *   suite is found for, on a real git repository in a temporary folder. The command itself starts no suite
 *   without --run and refuses a flag it does not know.
 * @version-history
 *   v2.0.0 — 2026-12-25 — bestSuites in place of fewestSuites: worth per second and a time limit.
 *   v1.0.0 — 2026-12-25 — Initial; the cases of the choice, backendsFor and suiteArgs are from the tests of
 *     pnpm ready's batch, which is gone.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendsFor, bestSuites, LANES, LIMIT_SECONDS, namesIn, planReach, registeredSuites, suiteArgs, type ReachPlan } from '../../scripts/lib/e2e-reach.js';

const many = (stem: string): string[] => Array.from({ length: 200 }, (_, i) => `e2e-${stem}-${String(i).padStart(3, '0')}`);

describe('the suites that most probably find an error in time', () => {
    const src = ['aimeat/src/x.ts'];
    /** Every suite takes `fits` of the limit in its lane, unless it is named. */
    const each = (s: number, named: Record<string, number> = {}) => (suite: string): number => named[suite] ?? s;

    it('as many as fit in the limit, and the rest is left', () => {
        const r = bestSuites([], src, { needs: [many('other')], seconds: each(40) });
        expect(r.run).toHaveLength(LIMIT_SECONDS / (40 / LANES));
        expect(r).toMatchObject({ left: 188, seconds: LIMIT_SECONDS });
    });
    it('the suite that alone reaches a changed thing before one that shares it with many', () => {
        const r = bestSuites([], src, { needs: [many('other'), ['e2e-zebra']], seconds: each(100), limit: 100 / LANES });
        expect(bestSuites([], src, { needs: [many('other'), ['e2e-zebra']], seconds: each(20), limit: 20 }).run).toContain('e2e-zebra');
        expect(r.run).toEqual([]);
    });
    it('a quick suite before a slow one that reaches the same', () => {
        expect(bestSuites([], src, { needs: [['e2e-long', 'e2e-short']], seconds: each(0, { 'e2e-long': 100, 'e2e-short': 90 }), limit: 100 / LANES + 80 }).run).toContain('e2e-short');
        expect(bestSuites([], src, { needs: [['e2e-long', 'e2e-short']], seconds: each(0, { 'e2e-long': 40, 'e2e-short': 10 }), limit: 40 / LANES + 2 }).run).toEqual(['e2e-short']);
    });
    it('another changed thing before a second proof of the same one', () => {
        const needs = [['e2e-a', 'e2e-b'], ['e2e-c', 'e2e-d', 'e2e-e']];
        const { run } = bestSuites([], src, { needs, seconds: each(10), limit: 10 });
        expect(run.length).toBeGreaterThan(2);
        const two = bestSuites([], src, { needs, seconds: each(2), limit: 2 * (2 / LANES) + 1 }).run;
        expect(two.some(s => ['e2e-a', 'e2e-b'].includes(s)) && two.some(s => ['e2e-c', 'e2e-d', 'e2e-e'].includes(s))).toBe(true);
    });
    it('a hundred functions that the same suites reach count as one', () => {
        const needs = [...Array.from({ length: 100 }, () => many('other')), ['e2e-one', 'e2e-two']];
        expect(bestSuites([], src, { needs, seconds: each(8), limit: 8 }).run).toEqual(expect.arrayContaining(['e2e-one', 'e2e-two']));
    });
    it('no suite that alone takes longer than the limit', () => {
        expect(bestSuites([], src, { needs: [['e2e-slow']], seconds: each(LIMIT_SECONDS + 1) })).toEqual({ run: [], left: 1, seconds: 0 });
    });
    it('the suite named like the change when all else is equal', () => {
        const { run } = bestSuites([], ['aimeat/public/views/profile/wallet-tab.js'], { needs: [[...many('other'), 'e2e-wallet-page']], seconds: each(4), limit: 4 });
        expect(run).toContain('e2e-wallet-page');
    });
    it('a draw between equal suites that the tree decides and the alphabet does not', () => {
        const draw = (seed: string): string => bestSuites([], src, { needs: [many('other')], seconds: each(4), seed, limit: 4 }).run.join();
        expect(draw('tree-1')).toBe(draw('tree-1'));
        expect(new Set(Array.from({ length: 10 }, (_, i) => draw(`tree-${i}`))).size).toBeGreaterThan(3);
    });
    it('a suite whose own file changed always runs, and its time counts', () => {
        const r = bestSuites(['e2e-app-join'], src, { needs: [many('admin')], seconds: each(40, { 'e2e-app-join': LIMIT_SECONDS * LANES }) });
        expect(r).toMatchObject({ run: ['e2e-app-join'], left: 200 });
        const half = bestSuites(['e2e-app-join'], src, { needs: [many('admin')], seconds: each(40, { 'e2e-app-join': LIMIT_SECONDS * LANES / 2 }) });
        expect(half.run).toHaveLength(1 + LIMIT_SECONDS / 2 / (40 / LANES));
    });
});

describe('how the picked suites run', () => {
    it('on PostgreSQL, on both backends for a storage change, on SQLite without a PostgreSQL environment', () => {
        expect(backendsFor(false, true)).toEqual(['postgres']);
        expect(backendsFor(true, true)).toEqual(['postgres', 'sqlite']);
        expect(backendsFor(true, false)).toEqual(['sqlite']);
    });
    it('a short list is on the command line and a long one in a file, one name a line', () => {
        let text = '';
        const write = (t: string): void => { text = t; };
        expect(suiteArgs(['e2e-a', 'e2e-b'], 'list.txt', write)).toEqual(['--test=e2e-a', '--test=e2e-b']);
        expect(text).toBe('');
        expect(suiteArgs(many('x'), 'list.txt', write)).toEqual(['--tests-file=list.txt']);
        expect(text.trim().split('\n')).toEqual(many('x'));
    });
});

describe('the names on a changed line', () => {
    const source = "router.get('/v1/notes/:id', (req, res) => {\n  res.json({});\n});\nserver.tool('aimeat_note_add', {\n  description: 'x',\n});";
    it('are its own, or the last ones above it', () => {
        expect(namesIn(source, [1])).toEqual(['/v1/notes/:id']);
        expect(namesIn(source, [2])).toEqual(['/v1/notes/:id']);
        expect(namesIn(source, [5])).toEqual(['aimeat_note_add']);
        expect(namesIn(source, [])).toEqual(['/v1/notes/:id', 'aimeat_note_add']);
    });
});

describe('the suites for a change in a repository', { timeout: 60_000 }, () => {
    let root: string;
    let aimeat: string;
    const git = (...a: string[]): string => execFileSync('git', ['-c', 'user.name=alice', '-c', 'user.email=alice@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=', ...a], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
    const write = (file: string, text: string): void => { mkdirSync(dirname(join(aimeat, file)), { recursive: true }); writeFileSync(join(aimeat, file), text); };
    const SUITES: Record<string, string> = {
        'e2e-notes-read': "await get('/v1/notes/n1');",
        'e2e-notes-list': "await get('/v1/notes');",
        'e2e-tools': "await call('aimeat_note_add');",
        'e2e-other': "await get('/v1/other');",
        'e2e-connect-cli': "await get('/v1/slow-thing');",
        'e2e-connect-serve-loopback': 'loopback();',
        'e2e-ai-provenance-connector': 'provenance();',
        'federation-messages': "import './helpers/peer.js';",
    };
    const NOTES = 'export function read() {\n  return 1;\n}\n\nexport function add() {\n  return 2;\n}\n';
    const plan = (): ReachPlan => planReach(aimeat, 'HEAD', { refresh: false });
    /** The last nightly's map: read() was run by two suites, add() by one, and one it names is gone. */
    const withMap = (): void => write('coverage-e2e/coverage-map.json', JSON.stringify({
        commit: git('rev-parse', 'HEAD'), built: '2026-12-25T02:00:00Z', suites: ['e2e-notes-read', 'e2e-notes-list', 'e2e-tools', 'e2e-removed'],
        files: { 'aimeat/src/services/notes.ts': [[1, 3, [0, 1]], [5, 7, [2, 3]]] },
    }));

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'aimeat-e2e-reach-'));
        aimeat = join(root, 'aimeat');
        write('.gitignore', 'coverage-e2e/\n');
        write('test/run-e2e-ci.ts', `const ALL_SUITES = [\n${Object.keys(SUITES).map(s => `    'test/${s}.ts',`).join('\n')}\n];\n`);
        for (const [s, text] of Object.entries(SUITES)) write(`test/${s}.ts`, `${text}\n`);
        write('src/services/notes.ts', NOTES);
        write('docs.md', 'words\n');
        git('init', '-q');
        git('add', '-A');
        git('commit', '-qm', 'base');
    });
    afterEach(() => rmSync(root, { recursive: true, force: true }));

    it('reads the suites the runner has', () => expect(registeredSuites(aimeat)).toEqual(Object.keys(SUITES)));

    it('nothing for a document', () => {
        write('docs.md', 'other words\n');
        expect(plan()).toMatchObject({ changed: 1, run: [], unproven: [] });
    });

    it('the suites that ran the changed function, by the map, and none the runner no longer has', () => {
        withMap();
        write('src/services/notes.ts', NOTES.replace('return 1', 'return 10'));
        expect(plan()).toMatchObject({ run: ['e2e-notes-list', 'e2e-notes-read'], left: 0, needs: [['e2e-notes-read', 'e2e-notes-list']] });
        write('src/services/notes.ts', NOTES.replace('return 2', 'return 20'));
        expect(plan()).toMatchObject({ run: ['e2e-tools'], left: 0, unproven: [] });
    });

    it('names a changed file that no suite is found for', () => {
        write('src/services/notes.ts', NOTES.replace('return 1', 'return 10'));
        const p = plan();
        expect(p).toMatchObject({ run: [], unproven: ['aimeat/src/services/notes.ts'] });
        expect(p.note).toContain('no coverage map');
    });

    it('finds a new route, a new tool and a helper by name', () => {
        withMap();
        write('src/routes/notes-one.ts', "router.get('/v1/notes/:id', handler);\n");
        expect(plan()).toMatchObject({ run: ['e2e-notes-read'], unproven: [] });
        rmSync(join(aimeat, 'src/routes'), { recursive: true });
        write('src/mcp/note.ts', "server.tool('aimeat_note_add', {});\n");
        expect(plan().run).toEqual(['e2e-tools']);
        rmSync(join(aimeat, 'src/mcp'), { recursive: true });
        write('test/helpers/peer.ts', 'export {};\n');
        expect(plan().run).toEqual(['federation-messages']);
    });

    it('runs a changed suite, and not a deleted one', () => {
        write('test/e2e-other.ts', 'changed\n');
        rmSync(join(aimeat, 'test/e2e-tools.ts'));
        expect(plan()).toMatchObject({ own: ['e2e-other'], run: ['e2e-other'] });
    });

    it('leaves a suite over the limit to the runs on main and says so, and runs it when its own file changed', () => {
        write('src/routes/slow.ts', "router.get('/v1/slow-thing', handler);\n");
        expect(plan()).toMatchObject({ run: [], slow: ['e2e-connect-cli'], unproven: [] });
        write('test/e2e-connect-cli.ts', 'changed\n');
        expect(plan()).toMatchObject({ run: ['e2e-connect-cli'], slow: [] });
    });

    it('runs the suites that start the connector for a change in it, which the map does not see', () => {
        write('src/cli/connect/value.ts', 'export const x = 1;\n');
        expect(plan()).toMatchObject({ run: ['e2e-ai-provenance-connector', 'e2e-connect-serve-loopback'], unproven: [] });
    });

    it('knows a storage change', () => {
        write('src/storage/x.ts', "const r = '/v1/other';\n");
        expect(plan()).toMatchObject({ run: ['e2e-other'], storage: true });
    });

    it('the command prints the choice and starts nothing, and refuses a flag it does not know', () => {
        const script = fileURLToPath(new URL('../../scripts/e2e-reach.ts', import.meta.url));
        const reach = (...a: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), script, ...a],
            { cwd: aimeat, encoding: 'utf8', timeout: 30_000, env: { ...process.env, AIMEAT_COVERAGE_MAP: 'off' } });
        write('test/e2e-other.ts', 'changed\n');
        const planned = reach('HEAD');
        expect(planned.status, planned.stderr).toBe(0);
        expect(planned.stdout).toMatch(/1 suite\(s\), about 0\.\d min: e2e-other/);
        expect(planned.stdout).toContain('nothing was run');
        const unknown = reach('HEAD', '--full');
        expect(unknown.status).toBe(1);
        expect(unknown.stderr).toContain('does not know --full');
        // With --run it goes on to the runner, and stops here because this folder has no test environment.
        const run = reach('HEAD', '--run');
        expect(run.status).toBe(1);
        expect(run.stderr).toContain('.env.test.sqlite is missing');
    });
});
