/**
 * @file test/unit/workflow-team-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pure parts of a workspace workflow: what its definition may hold
 *   (team-rules.ts), what a member's consent to a step says at a given moment (team-consent.ts),
 *   the installed id (team-registry.ts), the event lines and the row of a run (team-run.ts), and a
 *   question that moves on to more people before its timeout (engine-human.ts sweepHumanStep).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-team-rules.test.ts
 * @version-history
 *   2026-12-23 — The storage stub answers listAllMemory: who a question goes to reads the workspace's own read rule.
 *   2026-12-05 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { WorkflowDefInput, WorkflowRun, WorkflowStep, WorkflowScope } from '../../src/models/workflow-schemas.js';
import { WORKFLOW_ID_RE } from '../../src/models/workflow-schemas.js';
import { teamStepErrors, teamKeyErrors, personalStepErrors, stepFingerprint, wsKeyRoot } from '../../src/services/workflow/team-rules.js';
import { consentStateOf, type StepConsent } from '../../src/services/workflow/team-consent.js';
import { installedIdOf, TEAM_ID_MAX } from '../../src/services/workflow/team-registry.js';
import { journalRun, runRowOf } from '../../src/services/workflow/internal/team-run.js';
import { sweepHumanStep } from '../../src/services/workflow/engine-human.js';

const where = { organism: 'org-1', ws: 'ws-1' };
const root = wsKeyRoot(where);
const question = { prompt: 'Approve?', options: [{ id: 'yes', label: 'Yes' }] };

const def = (steps: WorkflowDefInput['steps'], more: Partial<WorkflowDefInput> = {}): WorkflowDefInput => ({
  title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], steps, on_step_fail: 'inspect', ...more,
});
const agentStep = (more: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id: 'lue', agent: 'laskubotti', by: { owner: 'alice' }, description: 'Read the invoice',
  success_signal: { kind: 'deterministic', key: `${root}laskut.l-1`, op: 'nonempty' }, ...more,
} as WorkflowStep);
const humanStep = (more: Partial<WorkflowStep> = {}, action: Record<string, unknown> = {}): WorkflowStep => ({
  id: 'hyvaksy', by: { owner: 'bob' }, description: 'Approve', timeout_min: 120,
  action: { kind: 'human-input', question, ...action }, ...more,
} as WorkflowStep);

describe('what a workspace workflow may hold', () => {
  it('accepts an agent step, an ai step and a question that each name their doer', () => {
    const ai = { id: 'tili', by: { owner: 'alice' }, description: 'Propose', action: { kind: 'ai', prompt: 'p', result_to_key: `${root}laskut.t-1` } } as WorkflowStep;
    expect(teamStepErrors(def([agentStep(), ai, humanStep()]), where)).toEqual([]);
  });

  it('asks for a doer on every step', () => {
    const errors = teamStepErrors(def([agentStep({ by: undefined }), humanStep({ by: undefined })]), where);
    expect(errors.join('\n')).toMatch(/names the member whose agent does it/);
    expect(errors.join('\n')).toMatch(/names who answers it/);
  });

  it('refuses a step kind that runs on one account\'s own installs, and an ai op that is not text', () => {
    const ext = { id: 'e', description: 'x', action: { kind: 'extension', extension: 'x', action: 'run' } } as WorkflowStep;
    const image = { id: 'i', by: { owner: 'alice' }, description: 'x', action: { kind: 'ai', op: 'image', prompt: 'p' } } as WorkflowStep;
    const errors = teamStepErrors(def([ext, image]), where).join('\n');
    expect(errors).toMatch(/extension step runs on one account's own installs/);
    expect(errors).toMatch(/is a text call/);
  });

  it('starts by hand, on a schedule or on rows of its own workspace, and never fresh', () => {
    const ok = [{ kind: 'manual' }, { kind: 'schedule', cron: '0 8 * * 1-5' }, { kind: 'event', on: 'workspace.rows', match: { organism: 'org-1', workspace: 'ws-1' } }] as WorkflowDefInput['trigger'][];
    for (const trigger of ok) expect(teamStepErrors(def([humanStep()], { trigger }), where)).toEqual([]);
    const other = teamStepErrors(def([humanStep()], { trigger: { kind: 'event', on: 'workspace.rows', match: { organism: 'org-1', workspace: 'ws-2' } } }), where);
    expect(other.join('\n')).toMatch(/rows of its own workspace/);
    const memory = teamStepErrors(def([humanStep()], { trigger: { kind: 'event', on: 'memory.write', match: { key: 'a.*' } } }), where);
    expect(memory.join('\n')).toMatch(/starts by hand/);
    expect(teamStepErrors(def([humanStep()], { fresh: true }), where).join('\n')).toMatch(/does not delete the records/);
  });

  it('moves a question on before its timeout, and to someone else', () => {
    const late = humanStep({}, { escalate: { after_min: 120, to: { owner: 'carol' } } });
    const same = humanStep({}, { escalate: { after_min: 30, to: { owner: 'bob' } } });
    expect(teamStepErrors(def([late]), where).join('\n')).toMatch(/not before the step's timeout/);
    expect(teamStepErrors(def([same]), where).join('\n')).toMatch(/already goes to/);
    expect(teamStepErrors(def([humanStep({}, { escalate: { after_min: 30, to: { owner: 'carol' } } })]), where)).toEqual([]);
  });

  it('keeps every key inside the workspace', () => {
    const errors = teamKeyErrors([
      { step: 'a', key: `${root}laskut.x` }, { step: 'b', key: 'notes.private' }, { step: 'c', key: 'organism.org-1.w.ws-2.laskut.x' },
    ], where);
    expect(errors).toHaveLength(2);
    expect(errors.join('\n')).toMatch(/step "b"[\s\S]*step "c"/);
  });

  it('a personal workflow names no doer and moves no question on', () => {
    const errors = personalStepErrors(def([humanStep({}, { escalate: { after_min: 5, to: { owner: 'carol' } } })])).join('\n');
    expect(errors).toMatch(/your own/);
    expect(errors).toMatch(/escalate moves a question/);
    expect(personalStepErrors(def([humanStep({ by: undefined })]))).toEqual([]);
  });
});

describe('what a consent is bound to', () => {
  it('changes with what is done in the member\'s name, and not with a retry or a timeout', () => {
    const base = stepFingerprint(agentStep());
    expect(stepFingerprint(agentStep({ retry: { max: 2, backoff_min: 1 }, timeout_min: 5 }))).toBe(base);
    expect(stepFingerprint(agentStep({ description: 'Read the invoice and send it out' }))).not.toBe(base);
    expect(stepFingerprint(agentStep({ agent: 'toinen' }))).not.toBe(base);
    expect(stepFingerprint(agentStep({ by: { owner: 'carol' } }))).not.toBe(base);
    expect(stepFingerprint(agentStep({ success_signal: { kind: 'deterministic', key: `${root}laskut.muu`, op: 'nonempty' } }))).not.toBe(base);
  });

  it('says where a consent stands now', () => {
    const fp = 'f1';
    const c = (more: Partial<StepConsent>): StepConsent => ({ fingerprint: fp, kind: 'agent', ...more });
    const now = Date.parse('2026-12-05T12:00:00Z');
    expect(consentStateOf(undefined, fp, now)).toBe('none');
    expect(consentStateOf(c({ waiting: { requestId: 'r', at: 'x' } }), fp, now)).toBe('waiting');
    expect(consentStateOf(c({ allowedAt: 'x' }), fp, now)).toBe('allowed');
    expect(consentStateOf(c({ allowedAt: 'x', expires: '2026-12-06T00:00:00Z' }), fp, now)).toBe('allowed');
    expect(consentStateOf(c({ allowedAt: 'x', expires: '2026-12-05T11:59:59Z' }), fp, now)).toBe('expired');
    expect(consentStateOf(c({ declinedAt: 'x' }), fp, now)).toBe('declined');
    expect(consentStateOf(c({ allowedAt: 'x', withdrawnAt: 'y' }), fp, now)).toBe('withdrawn');
    // The step changed since: an earlier consent does not cover it, and a new request says waiting.
    expect(consentStateOf(c({ allowedAt: 'x' }), 'f2', now)).toBe('changed');
    expect(consentStateOf(c({ fingerprint: 'f2', waiting: { requestId: 'r', at: 'x' } }), 'f2', now)).toBe('waiting');
  });
});

describe('the installed id', () => {
  it('is a valid workflow id, the same for every publisher, and differs by workspace', () => {
    const a = installedIdOf('org-1', 'ws-1', 'lasku');
    expect(a).toBe(installedIdOf('org-1', 'ws-1', 'lasku'));
    expect(a).not.toBe(installedIdOf('org-1', 'ws-2', 'lasku'));
    expect(a).toMatch(/^ws-[0-9a-f]{8}-lasku$/);
    expect(WORKFLOW_ID_RE.test(installedIdOf('org-1', 'ws-1', 'a'.repeat(TEAM_ID_MAX)))).toBe(true);
  });
});

const scope: WorkflowScope = { organism: 'org-1', ws: 'ws-1', id: 'lasku', version: 3, publishedBy: 'carol@node' };
const runOf = (steps: WorkflowRun['steps'], more: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: 'run-1', workflowId: 'ws-x-lasku', resolved: [], vars: {}, mode: 'full-live', status: 'waiting-step', startedAt: '2026-12-05T09:00:00.000Z',
  defSnapshot: { id: 'ws-x-lasku', title: 'Invoice', description: '', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', createdBy: 'carol@node', createdAt: '', updatedAt: '', scope,
    steps: [agentStep(), humanStep({ after: ['lue'] })] },
  steps, ...more,
} as WorkflowRun);

describe('what the members read of a run', () => {
  it('turns state changes into event lines, once each', () => {
    const first = runOf({ lue: { state: 'pending', attempt: 0, reads: [], writes: [] }, hyvaksy: { state: 'pending', attempt: 0, reads: [], writes: [] } }, { startedBy: 'carol' });
    journalRun(undefined, first);
    expect(first.events?.map(e => e.what)).toEqual(['run-started']);
    const next = structuredClone(first);
    next.steps.lue = { ...next.steps.lue, state: 'dispatched', doer: { owner: 'alice', agent: 'laskubotti' } };
    journalRun(first, next);
    expect(next.events?.at(-1)).toMatchObject({ what: 'step-started', step: 'lue', who: 'laskubotti#alice' });
    const again = structuredClone(next);
    journalRun(next, again);
    expect(again.events).toHaveLength(next.events!.length);
    const done = structuredClone(again);
    done.steps.lue.state = 'green';
    done.steps.hyvaksy = { ...done.steps.hyvaksy, state: 'green', human: { question, askedAt: 'x', answer: { picks: ['yes'], pick: 'yes', by: 'bob@node' } } };
    done.status = 'done';
    journalRun(again, done);
    expect(done.events?.slice(-3).map(e => `${e.what}:${e.who ?? ''}`)).toEqual(['produced:laskubotti#alice', 'answered:bob', 'run-ended:']);
  });

  it('writes a waiting step, its doer coming, a question put and a question moved on, in the order of the steps', () => {
    const pending = { state: 'pending' as const, attempt: 0, reads: [], writes: [] };
    const a = runOf({ lue: { ...pending }, hyvaksy: { ...pending } });
    journalRun(undefined, a);
    const b = structuredClone(a);
    b.steps.lue = { ...b.steps.lue, state: 'waiting-doer', waitingDoer: { reason: 'not-allowed', owner: 'alice', since: 'x' } };
    journalRun(a, b);
    expect(b.events?.at(-1)).toMatchObject({ what: 'waiting-doer', step: 'lue', who: 'alice', note: 'not-allowed' });
    const same = structuredClone(b);
    journalRun(b, same);
    expect(same.events).toHaveLength(b.events!.length);
    const declined = structuredClone(same);
    declined.steps.lue.waitingDoer = { reason: 'declined', owner: 'alice', since: 'x' };
    journalRun(same, declined);
    expect(declined.events?.at(-1)).toMatchObject({ what: 'waiting-doer', note: 'declined' });
    // In one save the first step produces and the next step's question is put: the lines keep that order.
    const c = structuredClone(declined);
    c.steps.lue = { ...pending, state: 'green', doer: { owner: 'alice', agent: 'laskubotti' } };
    c.steps.hyvaksy = { ...pending, state: 'waiting-human', human: { question, askedAt: 'x', to: ['bob'] } };
    journalRun(declined, c);
    expect(c.events?.slice(-3).map(e => `${e.what}:${e.step}:${e.who}`)).toEqual(['doer-ready:lue:alice', 'produced:lue:laskubotti#alice', 'asked:hyvaksy:bob']);
    const d = structuredClone(c);
    d.steps.hyvaksy.human = { ...d.steps.hyvaksy.human!, to: ['bob', 'carol'], escalatedAt: 'y', escalatedFrom: ['bob'] };
    journalRun(c, d);
    expect(d.events?.at(-1)).toMatchObject({ what: 'escalated', step: 'hyvaksy', who: 'bob, carol' });
  });

  it('keeps no lines for a personal run or a check', () => {
    const personal = runOf({}, {});
    personal.defSnapshot = { ...personal.defSnapshot, scope: undefined };
    journalRun(undefined, personal);
    expect(personal.events).toBeUndefined();
    const check = runOf({}, { mode: 'signals-only' });
    journalRun(undefined, check);
    expect(check.events).toBeUndefined();
  });

  it('says in the row who each step waits for', () => {
    const run = runOf({
      lue: { state: 'green', attempt: 0, reads: [], writes: [], doer: { owner: 'alice', agent: 'laskubotti' } },
      hyvaksy: { state: 'waiting-human', attempt: 0, reads: [], writes: [], human: { question, askedAt: 'x', to: ['bob'] } },
    });
    const row = runRowOf(run) as { produced: number; total: number; version: number; workflow: string; steps: Array<Record<string, unknown>> };
    expect(row).toMatchObject({ workflow: 'lasku', version: 3, produced: 1, total: 2 });
    expect(row.steps[1]).toMatchObject({ id: 'hyvaksy', state: 'waiting-human', waiting_for: ['bob'] });
  });
});

describe('a question that moves on', () => {
  const storage = {
    getMembership: async (_org: string, name: string) => ({ ghii: name, role: name === 'carol' ? 'admin' : 'member', status: 'active' }),
    listMembers: async () => [{ ghii: 'carol', role: 'admin', status: 'active' }],
    listAllMemory: async () => ({ items: [], total: 0 }), // no manifest, so no read rule of its own: the membership decides
  } as unknown as Storage;
  const config = { nodeId: 'node' } as unknown as AimeatConfig;
  const asked = Date.parse('2026-12-05T09:00:00Z');
  const step = humanStep({}, { escalate: { after_min: 30, to: { owner: 'carol' } } });
  const waiting = (): WorkflowRun => runOf({
    lue: { state: 'green', attempt: 0, reads: [], writes: [] },
    hyvaksy: { state: 'waiting-human', attempt: 0, reads: [], writes: [], human: { question, askedAt: new Date(asked).toISOString(), to: ['bob'] } },
  });
  const at = (run: WorkflowRun, minutes: number) => {
    const now = asked + minutes * 60_000;
    return sweepHumanStep(storage, config, 'carol@node', run, step, now, new Date(now).toISOString(), async () => undefined);
  };

  it('stays with the first person until the time set, then goes to the other as well, once', async () => {
    const run = waiting();
    expect(await at(run, 29)).toBe(false);
    expect(run.steps.hyvaksy.human?.to).toEqual(['bob']);
    expect(await at(run, 31)).toBe(true);
    expect(run.steps.hyvaksy.human).toMatchObject({ to: ['bob', 'carol'], escalatedFrom: ['bob'] });
    expect(run.steps.hyvaksy.state).toBe('waiting-human');
    expect(await at(run, 60)).toBe(false);
    expect(run.steps.hyvaksy.human?.to).toEqual(['bob', 'carol']);
  });

  it('still ends at its timeout', async () => {
    const run = waiting();
    await at(run, 31);
    expect(await at(run, 121)).toBe(true);
    expect(run.steps.hyvaksy.state).toBe('timed-out');
  });
});
