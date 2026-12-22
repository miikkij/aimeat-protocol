/**
 * @file test/unit/ready-train-suites.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How pnpm ready's batch hands its suites to the E2E runner (scripts/lib/ready-train.ts
 *   suiteArgs): a short list as `--test=` arguments, a long one as a `--tests-file=` the runner reads,
 *   because 758 `--test=` arguments made a command line Windows refused.
 * @version-history
 *   v1.0.0 — 2026-11-25 — Initial.
 *   v1.2.0 — 2026-12-22 — trackUnrun: a stage that never ran is not green in the next run.
 *   v1.1.0 — 2026-11-29 — capSuites: at most MAX_SUITES reached suites, those named like the change first.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { capSuites, everyStageRan, MAX_SUITES, suiteArgs, trackUnrun, type RedRecord } from '../../scripts/lib/ready-train.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aimeat-ready-suites-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('how many reached suites a batch runs', () => {
  it('runs every reached suite up to the cap', () => {
    expect(capSuites(['e2e-b', 'e2e-a'], ['aimeat/src/x.ts'])).toEqual({ run: ['e2e-a', 'e2e-b'], left: 0 });
  });

  it('runs the cap, the suites named like the change first, and leaves the rest to the nightly', () => {
    const reached = Array.from({ length: 30 }, (_, i) => `e2e-other-${String(i).padStart(2, '0')}`).concat(['e2e-wallet-page', 'e2e-wallet-refunds']);
    const r = capSuites(reached, ['aimeat/public/views/profile/wallet-tab.js']);
    expect(r.run).toHaveLength(MAX_SUITES);
    expect(r.run).toEqual(expect.arrayContaining(['e2e-wallet-page', 'e2e-wallet-refunds']));
    expect(r.left).toBe(reached.length - MAX_SUITES);
  });

  it('always runs a suite whose own file changed, before any picked by name', () => {
    const reached = Array.from({ length: 30 }, (_, i) => `e2e-admin-${String(i).padStart(2, '0')}`).concat(['e2e-app-join']);
    const r = capSuites(reached, ['aimeat/src/services/organism/apps.ts', 'aimeat/test/e2e-app-join.ts']);
    expect(r.run).toContain('e2e-app-join');
    expect(r.run).toHaveLength(MAX_SUITES);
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
