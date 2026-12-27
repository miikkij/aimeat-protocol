/**
 * @file test/unit/workflow-timer-and-index-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three writes that lost something, each with the real SQLite store:
 *   - a run that read its schedule before the run ahead of it was counted ran past max_runs;
 *   - a save of a workflow whose timer has the id used before 2026-10-13 removed the timer when the owner
 *     held more schedules than the limit;
 *   - many runs started together: more than ten used up the attempts of the active-run index, and the
 *     starts after them were refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-timer-and-index-writes.test.ts
 * @version-history
 *   2026-12-27 — The account's state is read from account/paused.ts.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40, change prover round 1).
 */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { schedIdFor, syncWorkflowTriggers, reconcileActiveRun, readActiveRuns } from '../../src/services/workflow/lifecycle.js';
import type { AimeatConfig } from '../../src/config.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { workflowUnit, aiStep, until, pause } from '../helpers/workflow-engine-unit.js';

const NODE = 'unit-node';
const OWNER = `alice@${NODE}`;

async function onceNode() {
  const real = new SqliteStorage(':memory:') as unknown as Storage;
  await real.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
  const at = new Date().toISOString();
  await real.createScheduledJob({
    id: 'once', name: 'once', type: 'ai', cron: '0 7 * * *', enabled: true, ownerScope: OWNER, createdBy: OWNER, createdAt: at, updatedAt: at,
    runCount: 0, input: { prompt: 'x' }, constraints: [{ type: 'max_runs', enabled: true, params: { limit: 1 } }],
  } as unknown as ScheduledJobRecord);
  return real;
}

describe('a schedule that may run once', () => {
  it('runs once when a second start has read the row before the first run is counted', async () => {
    const real = await onceNode();
    let asked = 0;
    let letSecond = (): void => {};
    const hold = new Promise<void>(r => { letSecond = r; });
    // The account check comes between the read of the row and the running mark: the second start waits there.
    const storage = new Proxy(real, { get(t, p) {
      const v = Reflect.get(t, p) as unknown;
      if (typeof v !== 'function') return v;
      if (p !== 'getOwner') return v.bind(t);
      return async (...a: unknown[]) => {
        if (/accountPauseOf/.test(new Error().stack ?? '') && ++asked === 2) await hold;
        return (v as (...x: unknown[]) => unknown).apply(t, a);
      };
    } });
    const s = new Scheduler({ nodeId: NODE } as AimeatConfig, storage);
    let runs = 0;
    let endFirst = (): void => {};
    const first = new Promise<void>(r => { endFirst = r; });
    s.registerKindExecutor('ai', async () => { if (++runs === 1) await first; return { reads: [], writes: [] }; });
    const one = s.triggerNow('once');
    expect(await until(() => runs === 1)).toBe(true);
    const two = s.triggerNow('once');
    expect(await until(() => asked === 2)).toBe(true);
    endFirst();
    expect(await one).toMatchObject({ code: 'ran' });
    letSecond();
    expect(await two).toMatchObject({ code: 'limited' });
    s.stop();
    expect(runs).toBe(1);
    expect(await real.getScheduledJob('once')).toMatchObject({ runCount: 1 });
  });

  it('a schedule with no limit runs each time it is asked to', async () => {
    const real = await onceNode();
    await real.updateScheduledJob('once', { constraints: [] });
    const s = new Scheduler({ nodeId: NODE } as AimeatConfig, real);
    s.registerKindExecutor('ai', async () => ({ reads: [], writes: [] }));
    for (let i = 0; i < 3; i++) expect(await s.triggerNow('once')).toMatchObject({ code: 'ran' });
    s.stop();
    expect(await real.getScheduledJob('once')).toMatchObject({ runCount: 3 });
  });
});

describe('a save by an owner over the schedule limit', () => {
  const trigger = { kind: 'schedule', cron: '0 7 * * *', timezone: 'Europe/Helsinki' };
  async function saveAgain(timerId?: string) {
    const w = workflowUnit({ config: { scheduleMaxPerOwner: 0 } as never });
    const at = '2026-09-01T00:00:00.000Z';
    const row = (id: string, extra: Partial<ScheduledJobRecord> = {}) => w.storage.createScheduledJob({
      id, name: id, type: 'ai', cron: '0 8 * * *', enabled: true, ownerScope: w.owner, createdBy: w.owner, createdAt: at, updatedAt: at,
      runCount: 0, input: { prompt: 'x' }, ...extra,
    } as ScheduledJobRecord);
    for (const n of ['a', 'b', 'c']) await row(n);
    if (timerId) await row(timerId, { type: 'workflow', cron: trigger.cron, timezone: trigger.timezone, input: { workflowId: 'news' } });
    const saved = await w.save('news', [aiStep('w')], { trigger, title: 'News, renamed' });
    expect(saved.ok).toBe(true);
    (w.config as { scheduleMaxPerOwner: number }).scheduleMaxPerOwner = 2;
    const s = new Scheduler(w.config, w.storage);
    const warnings = await syncWorkflowTriggers({ storage: w.storage, config: w.config }, s, saved.def!, w.owner, w.owner);
    s.stop();
    const timers = (await w.storage.listScheduledJobs({ ownerScope: w.owner })).filter(j => j.type === 'workflow').map(j => j.id);
    return { warnings, timers, id: schedIdFor('news', w.owner) };
  }

  it('keeps the timer the workflow has under the older id, moved to today\'s id', async () => {
    const r = await saveAgain('wf-sched:news');
    expect(r).toMatchObject({ warnings: [], timers: [r.id] });
  });

  it('a workflow with no timer yet still gets none, and the save says why', async () => {
    const r = await saveAgain();
    expect(r.timers).toEqual([]);
    expect(r.warnings.join(' ')).toContain('its timer is not set');
  });
});

describe('many runs at once', () => {
  it('each gets its entry in the active-run index, and leaves it when it ends', async () => {
    const w = workflowUnit();
    const nodeId = w.config.nodeId;
    const run = (i: number, status: string) => ({
      runId: `r${i}`, workflowId: `wf${i}`, status, steps: {}, defSnapshot: { steps: [] },
    } as unknown as WorkflowRun);
    await Promise.all(Array.from({ length: 40 }, (_, i) => reconcileActiveRun(w.storage, nodeId, w.owner, run(i, 'running'))));
    expect(await readActiveRuns(w.storage, nodeId)).toHaveLength(40);
    await Promise.all(Array.from({ length: 39 }, (_, i) => reconcileActiveRun(w.storage, nodeId, w.owner, run(i, 'done'))));
    await pause(5);
    expect((await readActiveRuns(w.storage, nodeId)).map(r => r.runId)).toEqual(['r39']);
  });
});
