/**
 * @file test/unit/e2e-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which E2E suites a change reaches (scripts/lib/e2e-reach.ts, `pnpm test:e2e:reach`): the
 *   fewest that prove it, the lookup by name for what the coverage map does not know, and the files no
 *   suite is found for, on a real git repository in a temporary folder. The command itself starts no suite
 *   without --run and refuses a flag it does not know.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial; the cases of fewestSuites, backendsFor and suiteArgs are from the tests of
 *     pnpm ready's batch, which is gone.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backendsFor, fewestSuites, MAX_SUITES, namesIn, planReach, registeredSuites, suiteArgs, type ReachPlan } from '../../scripts/lib/e2e-reach.js';

const many = (stem: string): string[] => Array.from({ length: 200 }, (_, i) => `e2e-${stem}-${String(i).padStart(3, '0')}`);

describe('the fewest suites that prove a change', () => {
    const src = ['aimeat/src/x.ts'];

    it('one suite for one changed function, however many reach it', () => {
        const r = fewestSuites([], src, { needs: [many('other')] });
        expect(r.run).toHaveLength(1);
        expect(r.left).toBe(199);
    });
    it('no second suite for what one of them proves already', () => {
        expect(fewestSuites([], src, { needs: [['e2e-a', 'e2e-b'], ['e2e-b', 'e2e-c'], ['e2e-b']] })).toEqual({ run: ['e2e-b'], left: 2 });
    });
    it('every changed thing while the limit has room, and the limit after that', () => {
        const alone = many('other').map(s => [s]);
        expect(fewestSuites([], src, { needs: alone.slice(0, 7) }).run).toEqual(many('other').slice(0, 7));
        expect(fewestSuites([], src, { needs: alone })).toMatchObject({ run: { length: MAX_SUITES }, left: 200 - MAX_SUITES });
    });
    it('the suite that uses the changed code most, before one that only shares its name', () => {
        const reached = [...many('wallet'), 'e2e-zebra'];
        const weight = new Map(reached.map(s => [s, s === 'e2e-zebra' ? 0.5 : 0.01]));
        expect(fewestSuites([], ['aimeat/src/services/wallet/refunds.ts'], { needs: [reached], weight }).run).toEqual(['e2e-zebra']);
    });
    it('the suite named like the change when their use of it is equal', () => {
        expect(fewestSuites([], ['aimeat/public/views/profile/wallet-tab.js'], { needs: [[...many('other'), 'e2e-wallet-page']] }).run).toEqual(['e2e-wallet-page']);
    });
    it('a draw between equal suites that the tree decides and the alphabet does not', () => {
        const draw = (seed: string): string => fewestSuites([], src, { needs: [many('other')], seed }).run[0]!;
        expect(draw('tree-1')).toBe(draw('tree-1'));
        expect(new Set(Array.from({ length: 10 }, (_, i) => draw(`tree-${i}`))).size).toBeGreaterThan(3);
    });
    it('a suite whose own file changed always runs, beside the limit, and proves what it reaches', () => {
        expect(fewestSuites(['e2e-app-join'], src, { needs: [[...many('admin'), 'e2e-app-join']] }).run).toEqual(['e2e-app-join']);
        const r = fewestSuites(['e2e-app-join'], src, { needs: many('admin').map(s => [s]) });
        expect(r.run).toContain('e2e-app-join');
        expect(r.run).toHaveLength(MAX_SUITES + 1);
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

    it('one suite that ran the changed function, by the map, and none the runner no longer has', () => {
        withMap();
        write('src/services/notes.ts', NOTES.replace('return 1', 'return 10'));
        const read = plan();
        expect(read.run).toHaveLength(1);
        expect(['e2e-notes-read', 'e2e-notes-list']).toContain(read.run[0]);
        expect(read.left).toBe(1);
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

    it('leaves a slow suite to the nightly and says so, and runs it when its own file changed', () => {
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
        expect(planned.stdout).toContain('1 suite(s) prove it: e2e-other');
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
