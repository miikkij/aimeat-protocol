/**
 * @file test/unit/workflow-jobs-test-something.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A green job of ci.yml or e2e-full.yml has tested what its name says. The nightly
 *   stripe-testmode job was green while the repository had no test key and every case skipped itself,
 *   and the purpose tier ran in no automatic run. This holds the parts of the two workflows that
 *   prevent both, runs the shell steps that decide it as GitHub would, and runs the scripts they call.
 * @version-history
 *   2026-12-25 — Initial.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { findBash } from '../../scripts/agent-session.mjs';
import { problemWith, readCounts } from '../../scripts/assert-tests-ran.js';

const AIMEAT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

interface Step { id?: string; name?: string; if?: string; uses?: string; run?: string; env?: Record<string, string> }
interface Job { needs?: string[]; 'timeout-minutes'?: number; strategy?: { matrix: { shard?: number[]; include?: { job: string }[] } }; services?: { postgres?: { image: string } }; steps: Step[] }
const workflow = (name: string): Record<string, Job> =>
    (parse(readFileSync(join(AIMEAT, '..', '.github', 'workflows', name), 'utf8')) as { jobs: Record<string, Job> }).jobs;

const ci = workflow('ci.yml');
const nightly = workflow('e2e-full.yml');
const work = mkdtempSync(join(tmpdir(), 'aimeat-workflow-jobs-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** Run a step's script the way GitHub does (bash -e), with the files it writes its answers to. */
function runStep(step: Step, env: Record<string, string>): { status: number | null; out: string; output: string; summary: string } {
    const dir = mkdtempSync(join(work, 'step-'));
    const files = { GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary') };
    for (const f of Object.values(files)) writeFileSync(f, '');
    const script = join(dir, 'step.sh');
    writeFileSync(script, step.run!);
    const r = spawnSync(findBash()!, ['-e', script], { encoding: 'utf8', env: { ...process.env, ...files, ...env } });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, output: readFileSync(files.GITHUB_OUTPUT, 'utf8'), summary: readFileSync(files.GITHUB_STEP_SUMMARY, 'utf8') };
}

describe('both workflows', () => {
    it.each([...Object.entries(ci).map(([id, j]) => ['ci.yml', id, j] as const), ...Object.entries(nightly).map(([id, j]) => ['e2e-full.yml', id, j] as const)])(
        '%s: %s has a time limit', (_file, _id, job) => {
            expect(job['timeout-minutes']).toBeGreaterThan(0);
        });

    it.each([['unit', 'pnpm test --shard='], ['guards-sqlite', 'pnpm test:e2e:guards:sqlite --shard='], ['guards-postgres', 'pnpm test:e2e:guards:postgres-kysely --shard=']])(
        'ci.yml: the shards of %s add up to the whole', (id, command) => {
            const shards = ci[id]!.strategy!.matrix.shard!;
            const run = ci[id]!.steps.find(s => s.run?.startsWith(command))?.run;
            expect(run).toBe(`${command}\${{ matrix.shard }}/${shards.length}`);
            expect(shards).toEqual(shards.map((_, i) => i + 1));
        });
});

describe('the purpose tier', () => {
    it.each([['purpose-sqlite', 'pnpm test:e2e:purpose:sqlite'], ['purpose-postgres', 'pnpm test:e2e:purpose:postgres-kysely']])(
        'runs on every push in %s, whole and blocking', (id, command) => {
            const job = ci[id]!;
            expect(job.steps.map(s => s.run)).toContain(command);
            expect(job.strategy).toBeUndefined();
            expect(JSON.stringify(job)).not.toContain('continue-on-error');
        });

    it('runs on production settings', () => {
        const { scripts } = JSON.parse(readFileSync(join(AIMEAT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
        for (const s of ['test:e2e:purpose:sqlite', 'test:e2e:purpose:postgres-kysely']) expect(scripts[s]).toMatch(/--purpose --production-settings/);
        expect(ci['purpose-postgres']!.services!.postgres!.image).toMatch(/^postgres:/);
    });
});

describe('the nightly Stripe test-mode job', () => {
    const job = nightly['stripe-testmode']!;
    const key = job.steps[0]!;

    it('asks for the key first, and every later step waits for the answer', () => {
        expect(key.id).toBe('key');
        for (const s of job.steps.slice(1)) expect(s.if, s.name ?? s.uses).toContain("steps.key.outputs.present == 'true'");
    });

    it('is red in this repository without the key', () => {
        const r = runStep(key, { STRIPE_TEST_SECRET_KEY: '', GITHUB_REPOSITORY: 'miikkij/aimeat-protocol' });
        expect(r.status).toBe(1);
        expect(r.out).toContain('::error title=Stripe test mode::');
        expect(r.output).toBe('');
    });

    it('is left out in a fork without the key, and the summary says so', () => {
        const r = runStep(key, { STRIPE_TEST_SECRET_KEY: '', GITHUB_REPOSITORY: 'alice/aimeat-protocol' });
        expect(r.status).toBe(0);
        expect(r.output).toBe('');
        expect(r.summary).toContain('NOT TESTED');
    });

    it('runs with the key, and does not print it', () => {
        const r = runStep(key, { STRIPE_TEST_SECRET_KEY: 'sk_test_example', GITHUB_REPOSITORY: 'miikkij/aimeat-protocol' });
        expect(r.status).toBe(0);
        expect(r.output.trim()).toBe('present=true');
        expect(r.out + r.summary).not.toContain('sk_test_example');
    });

    it('holds the results of both runs to a test that passed', () => {
        const runs = job.steps.filter(s => s.run?.includes('scripts/assert-tests-ran.ts')).map(s => s.run!);
        expect(runs).toHaveLength(2);
        expect(runs[0]).toContain('pnpm test:stripe-testmode');
        expect(runs[1]).toContain('--test=e2e-stripe-testmode');
        // Each run writes the file its own check reads.
        for (const r of runs) {
            const file = /assert-tests-ran\.ts (\S+)/.exec(r)![1]!;
            expect(r).toMatch(new RegExp(`--(outputFile|results-out)=${file.replace(/[.]/g, '\\.')}`));
        }
    });
});

describe('the nightly CLI surface lane', () => {
    const step = nightly['cli-lane']!.steps.find(s => s.name === 'The lane ran CLI handlers')!;
    const log = join(work, 'surface.log');

    it('is red when every call fell back to the node MCP, or none was logged', () => {
        writeFileSync(log, 'mcp aimeat_memory_read no-handler\n');
        expect(runStep(step, { SURFACE_LOG: log }).status).toBe(1);
        expect(runStep(step, { SURFACE_LOG: join(work, 'no-such.log') }).status).toBe(1);
    });

    it('is green when a CLI handler ran', () => {
        writeFileSync(log, 'mcp aimeat_memory_read no-handler\ncli aimeat_memory_write ok\n');
        expect(runStep(step, { SURFACE_LOG: log }).status).toBe(0);
    });

    it('opens an issue when it is red', () => {
        expect(nightly.issue!.needs).toContain('cli-lane');
        expect(nightly.issue!.strategy!.matrix.include!.map(i => i.job)).toContain('cli-lane');
    });
});

describe('assert-tests-ran', () => {
    const vitest = (passed: number, pending: number): string => JSON.stringify({ numPassedTests: passed, numPendingTests: pending, numTodoTests: 0 });
    const e2e = (passed: number, skipped: number): string => JSON.stringify({ dbType: 'sqlite', suites: [{ passed, skipped }] });

    it.each([['vitest', vitest], ['the E2E runner', e2e]])('refuses a skipped run of %s and passes a whole one', (_name, file) => {
        expect(problemWith(readCounts(file(0, 5)))).toContain('nothing was tested');
        expect(problemWith(readCounts(file(4, 1)))).toContain('1 test(s) were skipped');
        expect(problemWith(readCounts(file(4, 0)))).toBeNull();
    });

    it('refuses a file of another shape', () => {
        expect(() => readCounts('{}')).toThrow(/neither/);
    });
});

describe('the scripts a job calls', () => {
    const tsx = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', ...args], { cwd: AIMEAT, encoding: 'utf8' });

    it('the coverage map refuses a run no suite left coverage in', () => {
        const raw = join(work, 'cov');
        mkdirSync(join(raw, 'smc'), { recursive: true });
        const r = tsx(['scripts/e2e-coverage-map.ts', 'build', `--raw=${raw}`, `--out=${join(work, 'part.json')}`]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('no coverage of src/');
    });

    it('check:fast refuses --only with a name that is no check', () => {
        const r = tsx(['scripts/check-fast.ts', '--only=check:no-such-check']);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain('check:no-such-check');
    });
});
