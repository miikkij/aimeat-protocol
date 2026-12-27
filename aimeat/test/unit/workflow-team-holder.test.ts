/**
 * @file test/unit/workflow-team-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The installed copy of a workspace workflow and the member who published it, on a real storage and
 *   with the real engine (services/workflow/team-holder.ts):
 *   - a member who left starts nothing with it, reads it on no request, and the workspace's managers are told once;
 *   - a run that was going waits at its next step, goes on when the member is back, and ends when somebody else
 *     publishes the workflow;
 *   - the copy a publish left behind, which the node's index does not name, starts nothing;
 *   - the entry keeps the earlier holders, so an answer given in their runs stays in its giver's approvals export.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-team-holder.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-37fd79ebfb and F-4696a070b8).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { notify } from '../../src/services/notify.js';
import { nodeContext, provideNodeService } from '../../src/services/node/context.js';
import { getWorkflow, listWorkflows } from '../../src/services/workflow/store.js';
import { holderReads, personalRefusal, tellHolderLeft, usableDefs } from '../../src/services/workflow/team-holder.js';
import { EARLIER_HOLDERS_MAX, claimTeamEntry, forgetTeamHolder, readTeamEntry, setTeamEntry } from '../../src/services/workflow/team-registry.js';
import { readTeamWorkflow } from '../../src/services/workflow/team-store.js';
import { collectApprovalRows } from '../../src/services/approvals-export/internal/sources.js';
import { readActiveRuns } from '../../src/services/workflow/lifecycle.js';
import { until } from '../helpers/workflow-engine-unit.js';
import { ORG, TEAM_NODE, WS, questionStep, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const CALLER = { roles: ['owner'], scopes: ['*'], principal: `alice@${TEAM_NODE}` };
const LIVE = { mode: 'full-live' as const };

describe('the member who published a workspace workflow', () => {
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const engineBefore = nodeContext().workflow;
  const deps = () => ({ storage: t.storage, config: t.config });
  const installedId = () => t.installedId('digest');
  const start = (holder: string, opts: Record<string, unknown> = { ...LIVE, caller: CALLER }) => t.engine.startRun(t.ghii(holder), holder, installedId(), opts as never);
  const told = (type: string) => vi.mocked(notify).mock.calls.filter(c => (c[2] as { type: string }).type === type).map(c => String(c[1]));
  /** `name` answers the question a step of `holder`'s run waits on. */
  const answer = (holder: string, runId: string, step: string, pick: string, name: string) => t.engine.onHumanAnswer(t.ghii(holder), installedId(), runId, step, { picks: [pick], by: t.ghii(name), byIsHuman: true, owner: name, scopes: [] });
  const stateOf = async (holder: string, runId: string, step: string) => (await t.read(runId, installedId(), t.ghii(holder)))?.steps[step];

  beforeEach(async () => {
    vi.mocked(notify).mockClear();
    t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'member' });
    provideNodeService('workflow', t.engine as never);
    // Two questions: alice's comes first, so a run can be under way when its holder leaves.
    const draft = await t.draft('bob', 'digest', { steps: [questionStep('first', { owner: 'alice' }), questionStep('second', { owner: 'carol' }, {}, { after: ['first'] })] });
    expect(draft.ok ? '' : JSON.stringify(draft)).toBe('');
    const pub = await t.publish('bob', 'digest');
    expect(pub.ok ? '' : JSON.stringify(pub)).toBe('');
  });
  afterEach(() => { provideNodeService('workflow', engineBefore as never); });

  it('USE KEPT: runs it and reads it as before while they read the workspace', async () => {
    const started = await start('bob');
    expect(started).toMatchObject({ runId: expect.stringMatching(/.+/) });
    expect(await personalRefusal(deps(), t.ghii('bob'), installedId())).toBeNull();
    expect((await usableDefs(deps(), t.ghii('bob'), await listWorkflows(t.storage, t.ghii('bob')))).map(d => d.id)).toEqual([installedId()]);
    expect(told('workflow_holder_left')).toEqual([]);
  });

  it('starts nothing after leaving, by hand and by a trigger, and the managers are told once', async () => {
    await t.leave('bob');
    const byHand = await start('bob');
    expect(byHand).toMatchObject({ code: 'HOLDER_LEFT', error: [expect.stringContaining('no longer reads its workspace')] });
    const byTrigger = await start('bob', { ...LIVE });
    expect(byTrigger).toMatchObject({ skipped: true, runId: '', refused: expect.stringContaining('no longer reads its workspace') });
    await start('bob');
    expect((await readActiveRuns(t.storage, TEAM_NODE)).length).toBe(0);
    expect(told('workflow_holder_left')).toEqual([t.ghii('alice')]);
    // The definition is kept, and the workspace's members read that it stopped.
    expect(await getWorkflow(t.storage, t.ghii('bob'), installedId())).toBeTruthy();
    expect((await readTeamWorkflow(deps(), t.where(), 'digest'))?.installed).toMatchObject({ holder: 'bob', version: 1, stopped: true });
  });

  it('starts nothing after leaving when the version names a member who stays its owner', async () => {
    const draft = await t.draft('bob', 'digest', { owner: 'alice', steps: [questionStep('first', { owner: 'alice' })] });
    expect(draft.ok ? '' : JSON.stringify(draft)).toBe('');
    expect((await t.publish('bob', 'digest')).ok).toBe(true);
    await t.leave('bob');
    const out = await start('bob', { ...LIVE });
    expect((await readActiveRuns(t.storage, TEAM_NODE)).length).toBe(0);
    expect(out).toMatchObject({ skipped: true, runId: '' });
  });

  it('reads it on no request of their own after leaving, and the copy is not listed', async () => {
    await t.leave('bob');
    expect(await personalRefusal(deps(), t.ghii('bob'), installedId())).toMatchObject({ status: 403, code: 'ACCESS_DENIED' });
    expect(await usableDefs(deps(), t.ghii('bob'), await listWorkflows(t.storage, t.ghii('bob')))).toEqual([]);
    // A personal workflow of the same person is theirs.
    await t.save('mine', [{ id: 'a', description: 'a', required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'Ready?', options: [{ id: 'y', label: 'Yes' }] } } } as never], {}, t.ghii('bob'));
    expect(await personalRefusal(deps(), t.ghii('bob'), 'mine')).toBeNull();
    expect((await usableDefs(deps(), t.ghii('bob'), await listWorkflows(t.storage, t.ghii('bob')))).map(d => d.id)).toEqual(['mine']);
  });

  it('the leave itself tells the managers, and a later start does not tell them again', async () => {
    await t.leave('bob');
    await tellHolderLeft(deps(), ORG, 'bob');
    expect(told('workflow_holder_left')).toEqual([t.ghii('alice')]);
    await start('bob');
    await tellHolderLeft(deps(), ORG, 'bob');
    expect(told('workflow_holder_left')).toEqual([t.ghii('alice')]);
    // Back, started, and gone again: that is told anew.
    await t.join('bob', 'admin');
    expect(await start('bob')).toMatchObject({ runId: expect.stringMatching(/.+/) });
    await t.leave('bob');
    await tellHolderLeft(deps(), ORG, 'bob');
    expect(told('workflow_holder_left')).toEqual([t.ghii('alice'), t.ghii('alice')]);
  });

  it('a run under way waits at its next step, and goes on when they are back', async () => {
    const { runId } = await start('bob') as { runId: string };
    expect(await until(async () => (await stateOf('bob', runId, 'first'))?.state === 'waiting-human')).toBe(true);
    await t.leave('bob');
    expect(await answer('bob', runId, 'first', 'yes', 'alice')).toEqual({ ok: true });
    expect(await until(async () => (await stateOf('bob', runId, 'second'))?.state === 'waiting-doer')).toBe(true);
    expect((await stateOf('bob', runId, 'second'))?.waitingDoer).toMatchObject({ reason: 'holder-left', owner: 'bob' });
    expect(told('workflow_holder_left')).toEqual([t.ghii('alice')]);
    expect(told('workflow_input_needed')).not.toContain(t.ghii('carol'));

    await t.join('bob', 'admin');
    await t.engine.kick(t.ghii('bob'), installedId());
    expect(await until(async () => (await stateOf('bob', runId, 'second'))?.state === 'waiting-human')).toBe(true);
  });

  it('a manager publishes it again: the new copy runs, and the open run of the holder who left ends', async () => {
    const { runId } = await start('bob') as { runId: string };
    expect(await until(async () => (await stateOf('bob', runId, 'first'))?.state === 'waiting-human')).toBe(true);
    await t.leave('bob');
    const pub = await t.publish('alice', 'digest');
    expect(pub.ok && pub.data).toMatchObject({ holderGhii: t.ghii('alice'), movedFrom: t.ghii('bob') });
    expect((await t.read(runId, installedId(), t.ghii('bob')))?.status).toBe('cancelled');
    expect(await getWorkflow(t.storage, t.ghii('bob'), installedId())).toBeNull();
    expect(await start('alice')).toMatchObject({ runId: expect.stringMatching(/.+/) });
    const entry = await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest');
    expect(entry).toMatchObject({ holderGhii: t.ghii('alice'), earlier: [t.ghii('bob')] });
    expect(entry?.stoppedAt).toBeUndefined();
  });

  it('USE KEPT: the open run of a holder who still reads the workspace goes on after another member publishes', async () => {
    const { runId } = await start('bob') as { runId: string };
    expect(await until(async () => (await stateOf('bob', runId, 'first'))?.state === 'waiting-human')).toBe(true);
    expect((await t.publish('alice', 'digest')).ok).toBe(true);
    expect((await t.read(runId, installedId(), t.ghii('bob')))?.status).not.toBe('cancelled');
    expect(await answer('bob', runId, 'first', 'yes', 'alice')).toEqual({ ok: true });
  });

  it('a copy the index does not name starts nothing', async () => {
    // What a failed removal leaves: bob's copy, while the index names alice's.
    const left = await getWorkflow(t.storage, t.ghii('bob'), installedId());
    expect((await t.publish('alice', 'digest')).ok).toBe(true);
    await t.put(`workflows.def.${installedId()}`, left, t.ghii('bob'));
    expect(await start('bob', { ...LIVE })).toMatchObject({ skipped: true, runId: '', refused: expect.stringContaining('not the one workspace') });
    expect(await start('bob')).toMatchObject({ code: 'HOLDER_LEFT' });
    expect(await holderReads(deps(), t.ghii('bob'), t.where())).toBe(true);
    expect(told('workflow_holder_left')).toEqual([]);
    expect(await start('alice')).toMatchObject({ runId: expect.stringMatching(/.+/) });
  });

  describe('the earlier holders of the entry', () => {
    const answersOf = async (name: string) => (await collectApprovalRows(deps(), { reach: 'own', ownerGhii: t.ghii(name), span: {}, maxRows: 100 }))
      .rows.filter(r => r.source === 'workflow-answers').map(r => `${r.decided_by}:${r.verdict}`);

    beforeEach(async () => {
      const { runId } = await start('bob') as { runId: string };
      expect(await until(async () => (await stateOf('bob', runId, 'first'))?.state === 'waiting-human')).toBe(true);
      expect(await answer('bob', runId, 'first', 'yes', 'alice')).toEqual({ ok: true });
      expect(await until(async () => (await stateOf('bob', runId, 'second'))?.state === 'waiting-human')).toBe(true);
      expect(await answer('bob', runId, 'second', 'no', 'carol')).toEqual({ ok: true });
      expect(await until(async () => (await readActiveRuns(t.storage, TEAM_NODE)).length === 0)).toBe(true);
      // carol reads the workspace and has no contributor role in it: her answer is recorded and its file is not written.
      expect(await stateOf('bob', runId, 'second')).toMatchObject({ human: { answer: { picks: ['no'] } } });
    });

    it('a member\'s answer in an earlier holder\'s run stays in that member\'s export after another member published', async () => {
      expect(await answersOf('carol')).toEqual([`${t.ghii('carol')}:answered:no`]);
      expect((await t.publish('alice', 'digest')).ok).toBe(true);
      expect(await answersOf('carol')).toEqual([`${t.ghii('carol')}:answered:no`]);
      // DENIAL: a member who does not read the workspace any more gets none of it.
      await t.leave('carol');
      expect(await answersOf('carol')).toEqual([]);
    });

    it('an erased member\'s name goes out of it, and an entry with none stays as it was', async () => {
      expect((await t.publish('alice', 'digest')).ok).toBe(true);
      expect(await forgetTeamHolder(t.storage, TEAM_NODE, t.ghii('bob'))).toBe(1);
      expect(await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest')).toMatchObject({ holderGhii: t.ghii('alice'), version: 1 });
      expect((await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest'))?.earlier).toBeUndefined();
      expect(await forgetTeamHolder(t.storage, TEAM_NODE, t.ghii('bob'))).toBe(0);
    });

    it('each name once, the newest first, and at most EARLIER_HOLDERS_MAX', async () => {
      const at = new Date().toISOString();
      for (let i = 0; i < EARLIER_HOLDERS_MAX + 5; i++) {
        for (const holder of [`m${i}`, 'alice']) {
          const prior = await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest');
          expect(await claimTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest', { holderGhii: t.ghii(holder), installedId: installedId(), version: 2 + i, at }, prior)).toEqual({ ok: true });
        }
      }
      const { earlier } = (await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest'))!;
      expect(earlier).toHaveLength(EARLIER_HOLDERS_MAX);
      expect(new Set(earlier).size).toBe(EARLIER_HOLDERS_MAX);
      expect(earlier![0]).toBe(t.ghii(`m${EARLIER_HOLDERS_MAX + 4}`));
      expect(earlier).not.toContain(t.ghii('alice'));
    });
  });

  it('an entry written before the earlier holders were kept is read as it is', async () => {
    await setTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest', { holderGhii: t.ghii('bob'), installedId: installedId(), version: 1, at: 'x' });
    expect(await start('bob')).toMatchObject({ runId: expect.stringMatching(/.+/) });
  });
});
