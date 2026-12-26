/**
 * @file test/unit/e2e-run-plan.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The E2E runner's plan (test/run-e2e-plan.ts): `--shard=i/N` splits the suites so that
 *   the shards together run every suite exactly once, every machine computes the same split, suites
 *   that write down a common port stay in one lane, and the lanes are balanced by measured time
 *   rather than by count. Also the list of suites that need no runner node refuses an entry whose
 *   source reads the runner's node.
 * @usage pnpm exec vitest run test/unit/e2e-run-plan.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-21 -- The coverage table of the suite times, and e2e-merge-shards.ts --times-only.
 *   v1.0.0 -- 2026-11-15 -- Initial (report of 2026-11-15, 4.2.1, 4.2.2 and 4.2.4).
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRunnerNodeFree, planLanesBalanced, portGroups, shardOf } from '../run-e2e-plan.js';
import { coverageRun, RUNNER_NODE_FREE, suiteSeconds } from '../../scripts/lib/e2e-suite-times.js';

const suites = Array.from({ length: 40 }, (_, i) => `test/e2e-s${String(i).padStart(2, '0')}.ts`);
const weight = (name: string): number => 1 + (Number(name.slice(-2)) % 7) * 3;

describe('--shard=i/N', () => {
    it('runs every suite exactly once across the shards', () => {
        const parts = [0, 1, 2, 3].map(index => shardOf(suites, { index, count: 4 }, new Map(), weight));
        const all = parts.flat();
        expect(all.length).toBe(suites.length);
        expect(new Set(all)).toEqual(new Set(suites));
    });

    it('is the same split on every machine and keeps the order the run asked for', () => {
        const a = shardOf(suites, { index: 2, count: 4 }, new Map(), weight);
        const b = shardOf([...suites], { index: 2, count: 4 }, new Map(), weight);
        expect(a).toEqual(b);
        expect(a).toEqual(suites.filter(s => a.includes(s)));
    });

    it('balances the shards by time, not by count', () => {
        const loads = [0, 1, 2, 3].map(index => shardOf(suites, { index, count: 4 }, new Map(), weight)
            .reduce((n, s) => n + weight(s.replace(/^test\/|\.ts$/g, '')), 0));
        expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(19); // at most one heaviest suite apart
    });
});

describe('lanes', () => {
    it('keeps suites that write down one port in one lane', () => {
        const pinned = new Map<string, number[]>([[suites[0], [28100]], [suites[9], [28100, 28200]], [suites[20], [28200]]]);
        expect(portGroups(suites, pinned).find(g => g.includes(suites[0]))).toEqual(expect.arrayContaining([suites[0], suites[9], suites[20]]));
        const lanes = planLanesBalanced(suites, 4, pinned, s => weight(s.replace(/^.*\/|\.ts$/g, '')));
        const lane = lanes.find(l => l.includes(suites[0]))!;
        expect(lane).toEqual(expect.arrayContaining([suites[9], suites[20]]));
        expect(lanes.flat().length).toBe(suites.length);
    });

    it('no longer puts every suite with a port of its own into lane 0', () => {
        const pinned = new Map<string, number[]>(suites.slice(0, 20).map((s, i) => [s, [28000 + i]]));
        const lanes = planLanesBalanced(suites, 4, pinned, () => 1);
        expect(lanes.every(l => l.length === 10)).toBe(true);
    });
});

describe('suite times', () => {
    it('counts a suite the table does not know as the median', () => {
        const median = suiteSeconds('e2e-a-suite-nobody-has-measured', 'sqlite');
        expect(median).toBeGreaterThan(0);
        expect(median).toBeLessThan(30);
    });

    // e2e-connect-cli took 1013 s under coverage against 364-452 s in the sweep (2026-12-21), and a
    // coverage plan from the sweep's time gave its shard 27 minutes while the others took 14-23.
    it('reads the coverage table in a coverage run, and only there', () => {
        const table = JSON.parse(readFileSync(fileURLToPath(new URL('../e2e-suite-times.json', import.meta.url)), 'utf-8')) as Record<string, Record<string, number>>;
        const name = 'e2e-connect-cli';
        expect(table.coverage[name]).toBeGreaterThan(table.sqlite[name] * 1.5);
        const before = process.env.AIMEAT_COVERAGE_PER_SUITE;
        try {
            delete process.env.AIMEAT_COVERAGE_PER_SUITE;
            expect(coverageRun()).toBe(false);
            expect(suiteSeconds(name, 'sqlite')).toBe(table.sqlite[name]);
            process.env.AIMEAT_COVERAGE_PER_SUITE = join(tmpdir(), 'cov');
            expect(coverageRun()).toBe(true);
            expect(suiteSeconds(name, 'sqlite')).toBe(table.coverage[name]);
            // A suite the coverage table does not know keeps its sweep time.
            const sweepOnly = Object.keys(table.sqlite).find(s => !(s in table.coverage))!;
            expect(suiteSeconds(sweepOnly, 'sqlite')).toBe(table.sqlite[sweepOnly]);
        } finally {
            if (before === undefined) delete process.env.AIMEAT_COVERAGE_PER_SUITE;
            else process.env.AIMEAT_COVERAGE_PER_SUITE = before;
        }
    });
});

describe('the coverage shards\' times (scripts/e2e-merge-shards.ts --times-only)', () => {
    it('keeps a red suite\'s time, reports nothing and exits 0', () => {
        const dir = mkdtempSync(join(tmpdir(), 'e2e-cov-times-'));
        const suite = (name: string, time: string, red: boolean) => ({ name, passed: red ? 69 : 70, failed: red ? 1 : 0, skipped: 0, total: 70, time, exitCode: red ? 1 : 0, lane: 0, cycleMs: 0, anonymous: 'on', red, note: '' });
        writeFileSync(join(dir, 'results-coverage-1.json'), JSON.stringify({ dbType: 'sqlite', shard: '1/2', suites: [suite('e2e-slow', '1013.21s', true), suite('e2e-quick', '2.04s', false)] }));
        const out = join(dir, 'times.json');
        const script = fileURLToPath(new URL('../../scripts/e2e-merge-shards.ts', import.meta.url));
        const run = spawnSync(process.execPath, ['--import', 'tsx', script, `--dir=${dir}`, '--db=sqlite', '--shards=2', `--times-out=${out}`, '--times-only'], { encoding: 'utf-8', env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: join(dir, 'summary.md') } });
        expect(run.status).toBe(0);
        expect(run.stdout).not.toContain('::error');
        expect(existsSync(join(dir, 'summary.md'))).toBe(false);
        expect(JSON.parse(readFileSync(out, 'utf-8'))).toEqual({ dbType: 'sqlite', times: { 'e2e-quick': 2, 'e2e-slow': 1013.2 } });
    });
});

describe('RUNNER_NODE_FREE', () => {
    it('refuses a listed suite whose source reads E2E_BASE', () => {
        const name = RUNNER_NODE_FREE[0];
        if (!name) return;
        const dir = mkdtempSync(join(tmpdir(), 'aimeat-plan-'));
        const file = join(dir, `${name}.ts`);
        writeFileSync(file, "const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';\n");
        expect(checkRunnerNodeFree([file])).toEqual([name]);
        writeFileSync(file, "import { finish, json, test } from './helpers/harness.js';\n");
        expect(checkRunnerNodeFree([file])).toEqual([name]);
        writeFileSync(file, "import { finish, jsonAt, test } from './helpers/harness.js';\nconst BASE = 'http://127.0.0.1:28123';\n");
        expect(checkRunnerNodeFree([file])).toEqual([]);
    });

    it('holds no suite twice', () => {
        expect(new Set(RUNNER_NODE_FREE).size).toBe(RUNNER_NODE_FREE.length);
    });
});
