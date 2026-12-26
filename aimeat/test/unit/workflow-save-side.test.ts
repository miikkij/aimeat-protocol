/**
 * @file test/unit/workflow-save-side.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a save of a workflow does beside the definition, and what it tells of other workspaces:
 *   - a paused timer stays paused at a save that keeps its time, and the save says so; a new time runs;
 *   - a new timer counts among the owner's schedules, and its time must be one that can be read and has a run;
 *   - what follows a save, a delete and a start is one function, which writes the account's activity row;
 *   - a sub-workflow deeper in the tree, in a workspace the saver does not read, is named by its step only, and the
 *     answer is the same whether it exists or not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-save-side.test.ts
 * @version-history
 *   v1.0.1 -- 2026-12-27 -- The owner has an account: an event is recorded only for one that is there.
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-bebf4c3985, coherence C2 and C6).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import type { Scheduler } from '../../src/services/scheduler.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';
import { readAccountEvents } from '../../src/services/account/events.js';
import { afterWorkflowDelete, afterWorkflowSave, noteRunStarted } from '../../src/services/workflow/after-save.js';
import { TIMER_PAUSED_WARNING, schedIdFor } from '../../src/services/workflow/lifecycle.js';
import { deleteTeamWorkflow, saveTeamDraft } from '../../src/services/workflow/team-store.js';
import { standingAccount } from '../helpers/standing-account.js';
import { until, aiStep, workflowUnit } from '../helpers/workflow-engine-unit.js';
import { questionStep, spaceKey, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const clock = { reschedule: async () => undefined, removeJob: () => undefined } as unknown as Scheduler;
const daily = (cron: string, timezone?: string) => ({ trigger: { kind: 'schedule', cron, ...(timezone ? { timezone } : {}) } });

describe('the timer of a workflow at a save', () => {
  const unit = (over: Record<string, unknown> = {}) => {
    const u = workflowUnit({ config: over });
    const save = async (id: string, trigger: Record<string, unknown>, title = id) => {
      const out = await u.save(id, [aiStep('a')], { ...trigger, title });
      if (!out.ok) return { out, warnings: [] as string[] };
      return { out, warnings: await afterWorkflowSave(u, { def: out.def!, version: out.version, holderGhii: u.owner, by: u.owner }, clock) };
    };
    const job = (id: string) => u.storage.getScheduledJob(schedIdFor(id, u.owner));
    const pause = async (id: string) => { const j = (await job(id))!; await u.storage.updateScheduledJob(j.id, { ...j, enabled: false }); };
    return { ...u, save, job, pause };
  };

  it('stays paused when the save keeps its time, and the save says so', async () => {
    const u = unit();
    expect((await u.save('digest', daily('0 7 * * *', 'Europe/Helsinki'))).warnings).toEqual([]);
    expect(await u.job('digest')).toMatchObject({ enabled: true, cron: '0 7 * * *' });
    await u.pause('digest');
    const again = await u.save('digest', daily('0 7 * * *', 'Europe/Helsinki'), 'A new title');
    expect(await u.job('digest')).toMatchObject({ enabled: false, displayName: 'A new title' });
    expect(again.warnings).toEqual([TIMER_PAUSED_WARNING]);
  });

  it('USE KEPT: a new time or a new time zone starts it', async () => {
    const u = unit();
    await u.save('digest', daily('0 7 * * *'));
    await u.pause('digest');
    expect((await u.save('digest', daily('0 8 * * *'))).warnings).toEqual([]);
    expect(await u.job('digest')).toMatchObject({ enabled: true, cron: '0 8 * * *' });
    await u.pause('digest');
    expect((await u.save('digest', daily('0 8 * * *', 'Europe/Helsinki'))).warnings).toEqual([]);
    expect(await u.job('digest')).toMatchObject({ enabled: true, timezone: 'Europe/Helsinki' });
  });

  it('a new timer past the owner\'s schedule count is refused, and one that is already set is saved', async () => {
    const u = unit({ scheduleMaxPerOwner: 1 });
    expect((await u.save('first', daily('0 7 * * *'))).out.ok).toBe(true);
    expect((await u.save('second', daily('0 7 * * *'))).out).toMatchObject({ ok: false, refusal: { status: 409, code: 'SCHEDULE_LIMIT' } });
    expect(await u.storage.getMemory(u.owner, 'workflows.def.second')).toBeNull();
    // USE KEPT: the timer that is set may get another time, and a workflow with no timer is saved.
    expect((await u.save('first', daily('0 9 * * *'))).out.ok).toBe(true);
    expect((await u.save('third', { trigger: { kind: 'manual' } })).out.ok).toBe(true);
  });

  it('a time that has no run or cannot be read is refused at the save', async () => {
    const u = unit();
    for (const cron of ['0 0 30 2 *', 'every morning']) expect((await u.save('digest', daily(cron))).out.ok, cron).toBe(false);
    expect(await u.storage.getMemory(u.owner, 'workflows.def.digest')).toBeNull();
  });
});

describe('the activity row of a save, a delete and a start', () => {
  it('names the principal that did it, a first save as created and the next as updated', async () => {
    const u = workflowUnit();
    await standingAccount(u.storage, u.owner);
    const by = `bot#${u.owner}`;
    const rows = async () => (await readAccountEvents(u.storage, u.owner)).filter(e => e.kind.startsWith('workflow_'));
    for (const n of [1, 2]) {
      const out = await u.save('digest', [aiStep('a')]);
      await afterWorkflowSave(u, { def: out.def!, version: out.version, holderGhii: u.owner, by }, clock);
      expect(await until(async () => (await rows()).length === n)).toBe(true);
    }
    noteRunStarted(u, { holderGhii: u.owner, workflowId: 'digest', runId: 'r1', mode: 'full-live', by });
    expect(await until(async () => (await rows()).length === 3)).toBe(true);
    await afterWorkflowDelete(u, { id: 'digest', holderGhii: u.owner, deleted: { accountGhii: u.owner, by, name: 'digest' } }, clock);
    expect(await until(async () => (await rows()).length === 4)).toBe(true);
    expect((await rows()).map(e => e.kind).sort()).toEqual(['workflow_created', 'workflow_deleted', 'workflow_run_started', 'workflow_updated']);
    expect(new Set((await rows()).map(e => e.actorGaii))).toEqual(new Set([by]));
  });
});

describe('a sub-workflow in a workspace the saver does not read', () => {
  const runs = (id: string, workflow: string, ws?: string): WorkflowStep => ({ id, description: id, required_to_function: 'none', action: { kind: 'workflow', workflow, ...(ws ? { ws } : {}) } } as unknown as WorkflowStep);
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const deps = () => ({ storage: t.storage, config: t.config });
  const ok = (r: { ok: boolean }) => expect(r.ok ? '' : JSON.stringify(r)).toBe('');
  const top = (name: string) => saveTeamDraft(deps(), t.person(name), t.where('ws-one'), 'top', t.definition({ steps: [runs('go', 'mid')] }));

  beforeEach(async () => {
    // bob made ws-one; only alice, the organism's creator, reads ws-two.
    t = await workflowTeamUnit({ alice: 'creator', bob: 'member' }, { workspaces: { 'ws-one': 'bob', 'ws-two': 'alice' }, closed: ['ws-two'] });
    const secret = { steps: [1, 2, 3].map(n => questionStep(`s${n}`, { owner: 'alice' }, { answer_to_key: spaceKey(`s${n}-{run}`, 'ws-two') })) };
    ok(await t.draft('alice', 'secret', secret, 'ws-two'));
    ok(await t.publish('alice', 'secret', {}, 'ws-two'));
    ok(await t.draft('alice', 'mid', { steps: [runs('deep', 'secret', 'ws-two')] }));
    ok(await t.publish('alice', 'mid'));
  });

  it('is named by its step only, and the answer is the same after that workflow is gone', async () => {
    const there = await top('bob');
    ok(there);
    const line = there.ok ? there.data.tree?.unread : undefined;
    expect(line).toEqual([expect.stringContaining('step "deep" of "mid"')]);
    expect(JSON.stringify(there)).not.toContain('secret');

    ok(await deleteTeamWorkflow(deps(), t.person('alice'), t.where('ws-two'), 'secret'));
    const gone = await top('bob');
    ok(gone);
    expect(gone.ok && gone.data.tree).toEqual(there.ok && there.data.tree);
    expect(gone.ok && gone.data.integrity).toEqual(there.ok && there.data.integrity);
  });

  it('USE KEPT: a saver who reads both gets the whole tree checked, and is told when a part is gone', async () => {
    const whole = await top('alice');
    ok(whole);
    expect(whole.ok && whole.data.tree?.unread).toBeUndefined();
    ok(await deleteTeamWorkflow(deps(), t.person('alice'), t.where('ws-two'), 'secret'));
    expect(await top('alice')).toMatchObject({ ok: false, message: expect.stringContaining('secret') });
  });
});
