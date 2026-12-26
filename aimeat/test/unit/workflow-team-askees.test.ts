/**
 * @file test/unit/workflow-team-askees.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a question of a workspace workflow goes to: a member who reads the workspace. One rule for the
 *   notice, the list of waiting questions and the answer, and the step names those who were not asked
 *   (services/workflow/internal/team-groups.ts, team-doer.ts, lifecycle.ts pendingHumanInputs).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-team-askees.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-c0afb3d73c).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { notify } from '../../src/services/notify.js';
import { pendingHumanInputs } from '../../src/services/workflow/lifecycle.js';
import { mayAnswer } from '../../src/services/workflow/internal/team-doer.js';
import { readAboutRecord } from '../../src/services/workflow/about-read.js';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';
import { until } from '../helpers/workflow-engine-unit.js';
import { WS, questionStep, spaceKey, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

type Unit = Awaited<ReturnType<typeof workflowTeamUnit>>;

describe('a question of a workspace workflow in a workspace that not every member reads', () => {
  let t: Unit;
  const asked = () => vi.mocked(notify).mock.calls.filter(c => (c[2] as { type: string }).type === 'workflow_input_needed').map(c => String(c[1])).sort();
  const waiting = async (name: string) => (await pendingHumanInputs(t.storage, t.config.nodeId, t.ghii(name), 60, t.config)).map(i => i.stepId);

  /** Publish one question and start it; answers the run's step once it waits. */
  async function ask(step: WorkflowStep) {
    const d = await t.draft('alice', 'digest', { steps: [step] });
    expect(d.ok ? '' : JSON.stringify(d)).toBe('');
    const p = await t.publish('alice', 'digest');
    expect(p.ok ? '' : JSON.stringify(p)).toBe('');
    const id = t.installedId('digest');
    const { runId } = await t.engine.startRun(t.ghii('alice'), 'alice', id, { mode: 'full-live', caller: { roles: ['owner'], scopes: ['*'], principal: t.ghii('alice') } } as never) as { runId: string };
    const step1 = async () => (await t.read(runId, id, t.ghii('alice'))).steps[step.id]!;
    expect(await until(async () => ['waiting-human', 'waiting-doer'].includes((await step1()).state))).toBe(true);
    const state = await step1();
    const scope = (await t.read(runId, id, t.ghii('alice'))).defSnapshot.scope!;
    return { runId, id, step: state, scope };
  }

  beforeEach(async () => {
    vi.mocked(notify).mockClear();
    // alice (creator) and bob (admin) read the closed workspace; carol is a member of the organism and does not.
    t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'member' }, { closed: [WS] });
  });

  it('put to every member: goes to those who read it, and the step names the one who does not', async () => {
    const { step, scope } = await ask(questionStep('ask', { role: 'member' }));
    expect(step.state).toBe('waiting-human');
    expect([...(step.human!.to ?? [])].sort()).toEqual(['alice', 'bob']);
    expect(step.human!.notAsked).toEqual(['carol']);
    expect(asked()).toEqual([t.ghii('alice'), t.ghii('bob')]);
    expect(await waiting('carol')).toEqual([]);
    expect(await waiting('bob')).toEqual(['ask']);
    expect(await mayAnswer({ storage: t.storage, config: t.config }, scope, step.human!, 'carol')).toBe(false);
    expect(await mayAnswer({ storage: t.storage, config: t.config }, scope, step.human!, 'bob')).toBe(true);
  });

  it('put to one member who does not read it: nobody is shown the question, and the step says why it waits', async () => {
    const { step } = await ask(questionStep('ask', { owner: 'carol' }));
    expect(step).toMatchObject({ state: 'waiting-doer', waitingDoer: { reason: 'not-reader', owner: 'carol' } });
    expect(asked()).toEqual([]);
    expect(await waiting('carol')).toEqual([]);
  });

  it('a member who was asked and lost the workspace meanwhile has no question and gives no answer', async () => {
    t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'member' });
    const { step, scope } = await ask(questionStep('ask', { owner: 'carol' }));
    expect(await waiting('carol')).toEqual(['ask']);
    // The workspace is closed: the manifest that counts names its readers.
    const key = `organism.${scope.organism}.w.${scope.ws}.meta.manifest`;
    const rec = (await t.storage.getMemory(t.ghii('alice'), key))!;
    await t.storage.setMemory({ ...rec, visibility: 'private', version: rec.version + 1 });
    expect(await waiting('carol')).toEqual([]);
    expect(await mayAnswer({ storage: t.storage, config: t.config }, scope, step.human!, 'carol')).toBe(false);
  });

  it('USE KEPT: in a workspace every member reads, every member is asked and the step names nobody', async () => {
    t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'member' });
    const { step } = await ask(questionStep('ask', { role: 'member' }));
    expect([...(step.human!.to ?? [])].sort()).toEqual(['alice', 'bob', 'carol']);
    expect(step.human!.notAsked).toBeUndefined();
    expect(asked()).toEqual([t.ghii('alice'), t.ghii('bob'), t.ghii('carol')]);
    expect(await waiting('carol')).toEqual(['ask']);
  });
});

describe('the record a question is about (about-read.ts)', () => {
  let t: Unit;
  const read = (who: Parameters<typeof readAboutRecord>[1], input: Parameters<typeof readAboutRecord>[2]) => readAboutRecord({ storage: t.storage, config: t.config }, who, input);

  beforeEach(async () => {
    t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'member' }, { closed: [WS] });
    await t.put('notes.salary', { text: 'private words of alice' }, t.ghii('alice'));
    await t.put(spaceKey('l-1') + '.latest', { text: 'an invoice' }, t.ghii('alice'));
  });

  it('a private record of the account goes to the person, and to an agent only with memory:read-as-owner', async () => {
    const input = { aboutKey: 'notes.salary' };
    expect((await read(t.person('alice'), input))?.value).toEqual({ text: 'private words of alice' });
    expect(await read(t.agentOf('alice', 'helper', ['workflow:read', 'memory:read']), input)).toBeNull();
    expect((await read(t.agentOf('alice', 'helper', ['workflow:read', 'memory:read', 'memory:read-as-owner']), input))?.value).toEqual({ text: 'private words of alice' });
  });

  it('a workspace record goes to a member who reads the workspace, and no record outside it', async () => {
    const at = t.where();
    const input = { aboutKey: spaceKey('l-1'), ...at };
    expect((await read(t.person('bob'), input))?.value).toEqual({ text: 'an invoice' });
    expect(await read(t.person('carol'), input)).toBeNull();
    expect(await read(t.person('alice'), { aboutKey: 'notes.salary', ...at })).toBeNull();
  });
});
