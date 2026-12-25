/**
 * @file test/unit/ready-train-suites.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the reached suites pnpm ready's batch runs and on which backend
 *   (scripts/lib/ready-train.ts fewestSuites, suitesByBackend), and how it hands them to the E2E runner
 *   (suiteArgs): a short list as `--test=` arguments, a long one as a `--tests-file=` the runner reads,
 *   because 758 `--test=` arguments made a command line Windows refused.
 * @version-history
 *   v1.4.0 — 2026-12-25 — One suite for each thing the change touches, not a list filled up to fifty: the
 *     tests of capSuites are the tests of fewestSuites (Jouni, 2026-12-25).
 *   v1.3.0 — 2026-12-23 — Fifty suites, ranked by their use of the changed code and not by the alphabet;
 *     PostgreSQL runs them, SQLite too only for a storage change.
 *   v1.0.0 — 2026-11-25 — Initial.
 *   v1.2.0 — 2026-12-22 — trackUnrun: a stage that never ran is not green in the next run.
 *   v1.1.0 — 2026-11-29 — capSuites: at most MAX_SUITES reached suites, those named like the change first.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { trackUnrun, type RedRecord } from '../../scripts/lib/ready-left.js';
import { fewestSuites, MAX_SUITES, suiteArgs, suitesByBackend } from '../../scripts/lib/ready-train.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aimeat-ready-suites-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('how many reached suites a batch runs', () => {
  const many = (stem: string) => Array.from({ length: 200 }, (_, i) => `e2e-${stem}-${String(i).padStart(3, '0')}`);
  const src = ['aimeat/src/x.ts'];

  it('runs one suite for one changed function, however many reach it', () => {
    const r = fewestSuites(many('other'), src, { needs: [many('other')] });
    expect(r.run).toHaveLength(1);
    expect(r.left).toBe(199);
  });

  it('runs no second suite for what one of them proves already', () => {
    const r = fewestSuites(['e2e-a', 'e2e-b', 'e2e-c'], src, { needs: [['e2e-a', 'e2e-b'], ['e2e-b', 'e2e-c'], ['e2e-b']] });
    expect(r).toEqual({ run: ['e2e-b'], left: 2 });
  });

  it('proves every changed thing while the limit has room, and stops at the limit', () => {
    const alone = many('other').map(s => [s]);
    expect(fewestSuites(many('other'), src, { needs: alone.slice(0, 7) }).run).toEqual(many('other').slice(0, 7));
    expect(fewestSuites(many('other'), src, { needs: alone }).run).toHaveLength(MAX_SUITES);
  });

  it('takes the suite that uses the changed code most, before one that only shares its name', () => {
    const reached = many('wallet').concat(['e2e-zebra']);
    const weight = { ...Object.fromEntries(reached.map(s => [s, 0.01])), 'e2e-zebra': 0.5 };
    expect(fewestSuites(reached, ['aimeat/src/services/wallet/refunds.ts'], { needs: [reached], weight }).run).toEqual(['e2e-zebra']);
  });

  it('takes the suite named like the change when their use of it is equal', () => {
    const reached = many('other').concat(['e2e-wallet-page']);
    expect(fewestSuites(reached, ['aimeat/public/views/profile/wallet-tab.js'], { needs: [reached] }).run).toEqual(['e2e-wallet-page']);
  });

  it('does not let the alphabet decide between equal suites: the same tree draws the same one, other trees others', () => {
    const draw = (seed: string) => fewestSuites(many('other'), src, { needs: [many('other')], seed }).run[0]!;
    expect(draw('tree-1')).toBe(draw('tree-1'));
    expect(new Set(Array.from({ length: 10 }, (_, i) => draw(`tree-${i}`))).size).toBeGreaterThan(3);
  });

  it('always runs a suite whose own file changed, beside the limit, and it proves what it reaches', () => {
    const reached = many('admin').concat(['e2e-app-join']);
    const own = [...src, 'aimeat/test/e2e-app-join.ts'];
    expect(fewestSuites(reached, own, { needs: [reached] }).run).toEqual(['e2e-app-join']);
    const r = fewestSuites(reached, own, { needs: many('admin').map(s => [s]) });
    expect(r.run).toContain('e2e-app-join');
    expect(r.run).toHaveLength(MAX_SUITES + 1);
  });
});

describe('which backend runs the picked suites', () => {
  const none: string[] = [];

  it('PostgreSQL, and SQLite not at all, for a change outside the storage layer', () => {
    expect(suitesByBackend(['e2e-b', 'e2e-a'], { storage: false, postgres: true, red: none })).toEqual({ postgres: ['e2e-a', 'e2e-b'], sqlite: [] });
  });

  it('both for a storage change, where the two backends have code of their own', () => {
    expect(suitesByBackend(['e2e-a'], { storage: true, postgres: true, red: none })).toEqual({ postgres: ['e2e-a'], sqlite: ['e2e-a'] });
  });

  it('SQLite on a machine without a PostgreSQL test environment', () => {
    expect(suitesByBackend(['e2e-a'], { storage: false, postgres: false, red: none })).toEqual({ postgres: [], sqlite: ['e2e-a'] });
  });

  it('runs what was red again on the backend it was red on', () => {
    expect(suitesByBackend(['e2e-a'], { storage: false, postgres: true, red: ['sqlite:e2e-s', 'postgres:e2e-p'] })).toEqual({ postgres: ['e2e-a', 'e2e-p'], sqlite: ['e2e-s'] });
  });
});

describe('what a refused batch leaves for the next run', () => {
  // A red stage names what was red, as the real ones do; one that names nothing is still owed (ready-left.test.ts).
  const stage = (name: string, ok: boolean, ran: string[], red: RedRecord) => ({
    name,
    run: async () => { ran.push(name); if (!ok) red.checks.push(name); return ok ? { ok: true as const } : { ok: false as const, detail: name, probe: async () => true }; },
  });
  const until = async (oks: boolean[]) => {
    const red: RedRecord = { checks: [], unit: [], suites: [] };
    const ran: string[] = [];
    for (const s of trackUnrun(oks.map((ok, i) => stage(`stage ${i}`, ok, ran, red)), red)) if (!(await s.run()).ok) break;
    return { red, ran };
  };

  it('a batch that stopped at its first stage left the others not run', async () => {
    const { red, ran } = await until([false, true, true]);
    expect(ran).toEqual(['stage 0']);
    expect(red.unrun).toEqual(['stage 1', 'stage 2']);
  });

  it('a batch whose last stage was red ran them all', async () => {
    const { red } = await until([true, true, false]);
    expect(red.unrun).toEqual([]);
  });
});

describe('the suites a batch hands to the runner', () => {
  it('names a short list on the command line', () => {
    expect(suiteArgs(dir, 'test-results/ready-batch/x', ['e2e-a', 'e2e-b'])).toEqual(['--test=e2e-a', '--test=e2e-b']);
  });

  it('writes a long list to a file the runner reads, one name a line', () => {
    const names = Array.from({ length: 758 }, (_, i) => `e2e-suite-${i}`);
    const args = suiteArgs(dir, 'test-results/ready-batch/sqlite', names);
    expect(args).toEqual(['--tests-file=test-results/ready-batch/sqlite.suites.txt']);
    expect(readFileSync(path.join(dir, 'test-results/ready-batch/sqlite.suites.txt'), 'utf-8').trim().split('\n')).toEqual(names);
  });
});
