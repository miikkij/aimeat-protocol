/**
 * @file test/unit/ready-train-suites.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the reached suites pnpm ready's batch runs and on which backend
 *   (scripts/lib/ready-train.ts capSuites, suitesByBackend), and how it hands them to the E2E runner
 *   (suiteArgs): a short list as `--test=` arguments, a long one as a `--tests-file=` the runner reads,
 *   because 758 `--test=` arguments made a command line Windows refused.
 * @version-history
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
import { capSuites, everyStageRan, MAX_SUITES, suiteArgs, suitesByBackend, trackUnrun, type RedRecord } from '../../scripts/lib/ready-train.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aimeat-ready-suites-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('how many reached suites a batch runs', () => {
  it('runs every reached suite up to the cap', () => {
    expect(capSuites(['e2e-b', 'e2e-a'], ['aimeat/src/x.ts'])).toEqual({ run: ['e2e-a', 'e2e-b'], left: 0 });
  });

  const many = (stem: string) => Array.from({ length: 200 }, (_, i) => `e2e-${stem}-${String(i).padStart(3, '0')}`);

  it('runs fifty at most', () => {
    expect(MAX_SUITES).toBe(50);
    const r = capSuites(many('other'), ['aimeat/src/x.ts']);
    expect(r.run).toHaveLength(50);
    expect(r.left).toBe(150);
  });

  it('runs the suites that use the changed code most first, before those that only share its name', () => {
    const reached = many('wallet').concat(['e2e-zebra', 'e2e-yak']);
    const weight = Object.fromEntries(reached.map(s => [s, 0.01]));
    weight['e2e-zebra'] = 0.5;
    weight['e2e-yak'] = 0.02;
    const r = capSuites(reached, ['aimeat/src/services/wallet/refunds.ts'], { weight });
    expect(r.run).toEqual(expect.arrayContaining(['e2e-zebra', 'e2e-yak']));
  });

  it('takes the suites named like the change first when their use of it is equal', () => {
    const reached = many('other').concat(['e2e-wallet-page', 'e2e-wallet-refunds']);
    const r = capSuites(reached, ['aimeat/public/views/profile/wallet-tab.js']);
    expect(r.run).toEqual(expect.arrayContaining(['e2e-wallet-page', 'e2e-wallet-refunds']));
    expect(r.left).toBe(reached.length - MAX_SUITES);
  });

  it('does not let the alphabet decide between equal suites: the same tree draws the same ones, another tree others', () => {
    const reached = many('other');
    const draw = (seed: string) => capSuites(reached, ['aimeat/src/x.ts'], { seed }).run;
    expect(draw('tree-1')).toEqual(draw('tree-1'));
    expect(draw('tree-1')).not.toEqual(draw('tree-2'));
    // The first fifty by name would all be under 050; a draw spreads over the whole list.
    expect(draw('tree-1').filter(s => s > 'e2e-other-099').length).toBeGreaterThan(10);
  });

  it('always runs a suite whose own file changed, whatever the others weigh', () => {
    const reached = many('admin').concat(['e2e-app-join']);
    const weight = Object.fromEntries(many('admin').map(s => [s, 1]));
    const r = capSuites(reached, ['aimeat/src/services/organism/apps.ts', 'aimeat/test/e2e-app-join.ts'], { weight });
    expect(r.run).toContain('e2e-app-join');
    expect(r.run).toHaveLength(MAX_SUITES);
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
  const stage = (name: string, ok: boolean, ran: string[]) => ({
    name,
    run: async () => { ran.push(name); return ok ? { ok: true as const } : { ok: false as const, detail: name, probe: async () => true }; },
  });
  const until = async (oks: boolean[]) => {
    const red: RedRecord = { checks: [], unit: [], suites: [] };
    const ran: string[] = [];
    for (const s of trackUnrun(oks.map((ok, i) => stage(`stage ${i}`, ok, ran)), red)) if (!(await s.run()).ok) break;
    return { red, ran };
  };

  it('a batch that stopped at its first stage left the others not run, and is not continued from its reds', async () => {
    const { red, ran } = await until([false, true, true]);
    expect(ran).toEqual(['stage 0']);
    expect(red.unrun).toEqual(['stage 1', 'stage 2']);
    expect(everyStageRan(red)).toBe(false);
  });

  it('a batch whose last stage was red ran them all, and is continued from its reds', async () => {
    const { red } = await until([true, true, false]);
    expect(everyStageRan(red)).toBe(true);
  });

  it('a record that does not say what ran is not continued', () => {
    expect(everyStageRan({ checks: ['check:x'], unit: [], suites: [] })).toBe(false);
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
