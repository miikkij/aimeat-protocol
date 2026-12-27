/**
 * @file test/unit/workflow-consent-around.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's consent to a step of a workspace workflow holds for what the definition around the step makes
 *   of it (services/workflow/team-rules.ts consentFingerprint, team-consent.ts): a loop put around the step, more rounds,
 *   a feedback record or, for an agent step, another workflow description asks the member again, and the request says the
 *   rounds. A consent given before that was kept stays valid until a publish changes what is around the step.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-consent-around.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-a273fb73b7).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { consentWords, readStepConsents } from '../../src/services/workflow/team-consent.js';
import { stepDoersOf } from '../../src/services/workflow/team-store.js';
import { consentDetails, SHOWN_CHARS } from '../../src/services/workflow/internal/team-consent-details.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { notify } from '../../src/services/notify.js';
import { notifWords } from '../../src/services/notifications/recipient-words.js';
import { createT } from '../../src/i18n.js';
import { decideStepConsent } from '../../src/services/workflow-team/team-ops.js';
import { getWorkflow } from '../../src/services/workflow/store.js';
import type { WorkflowDef, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { ORG, TEAM_NODE, WS, spaceKey, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const write = (over: Record<string, unknown> = {}): WorkflowStep => ({
  id: 'write', description: 'Write the digest', required_to_function: 'none', by: { owner: 'carol' },
  action: { kind: 'ai', prompt: 'Write.', result_to_key: spaceKey('digest-{run}') }, ...over,
} as unknown as WorkflowStep);
const round = (count: number, extra: Record<string, unknown> = {}) => ({ loops: [{ id: 'again', kind: 'for', first: 'write', last: 'write', count, max: count, ...extra }], maxCostUsd: 1 });

describe('a consent and what is around the step', () => {
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const deps = () => ({ storage: t.storage, config: t.config });
  /** Where carol's consent stands, as the workspace's members read it. */
  const state = async () => (await stepDoersOf(deps(), (await getWorkflow(t.storage, t.ghii('alice'), t.installedId('digest')))!)).find(d => d.step === 'write')?.consent;
  const publish = async (over: Record<string, unknown> = {}, step = write()) => {
    const d = await t.draft('alice', 'digest', { steps: [step], maxCostUsd: 1, ...over });
    expect(d.ok ? '' : JSON.stringify(d)).toBe('');
    const p = await t.publish('alice', 'digest');
    expect(p.ok ? '' : JSON.stringify(p)).toBe('');
    return p.ok ? p.data.consents : [];
  };
  const decide = async (decision: 'allow' | 'decline') => {
    const out = await decideStepConsent(deps(), t.person('carol'), t.where(), 'digest', 'write', { decision });
    expect(out.ok ? '' : JSON.stringify(out)).toBe('');
  };

  beforeEach(async () => {
    t = await workflowTeamUnit({ alice: 'creator', carol: 'member' });
    await publish();
    expect(await state()).toBe('waiting');
    await decide('allow');
    expect(await state()).toBe('allowed');
  });

  it('a loop put around the step asks the member again, and more rounds ask once more', async () => {
    expect((await publish(round(3)))[0]).toMatchObject({ step: 'write', state: 'waiting' });
    expect(await state()).not.toBe('allowed');
    await decide('allow');
    expect(await state()).toBe('allowed');
    // USE KEPT: the same loop published again asks nothing.
    expect((await publish({ ...round(3), title: 'Another title' }))[0]).toMatchObject({ state: 'allowed' });
    expect((await publish(round(15)))[0]).toMatchObject({ state: 'waiting' });
    expect(await state()).not.toBe('allowed');
  });

  it('a feedback record put to the step asks again', async () => {
    expect((await publish({}, write({ feedback_key: spaceKey('notes') })))[0]).toMatchObject({ state: 'waiting' });
    expect(await state()).not.toBe('allowed');
  });

  it('USE KEPT: a new version that leaves the step and what is around it alone asks nothing', async () => {
    const other = { id: 'check', description: 'Check', required_to_function: 'none', by: { owner: 'alice' }, after: ['write'], action: { kind: 'human-input', question: { prompt: 'Fine?', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: spaceKey('check-{run}') } };
    const d = await t.draft('alice', 'digest', { steps: [write(), other], maxCostUsd: 2, title: 'New title', description: 'Another description' });
    expect(d.ok ? '' : JSON.stringify(d)).toBe('');
    const p = await t.publish('alice', 'digest');
    expect(p.ok && p.data.consents[0]).toMatchObject({ step: 'write', state: 'allowed' });
    expect(await state()).toBe('allowed');
  });

  describe('a consent stored before the rounds were kept', () => {
    beforeEach(async () => {
      // The stored form of before: the step's own part, without what is around it.
      const key = `workflows.consent.${ORG}.${WS}.digest`;
      const rec = (await t.storage.getMemory(t.ghii('carol'), key))!;
      const value = rec.value as { steps: Record<string, { fingerprint: string }> };
      const old = value.steps.write!;
      await t.storage.setMemory({ ...rec, version: rec.version + 1, value: { ...value, steps: { write: { ...old, fingerprint: old.fingerprint.split('.')[0]! } } } });
      expect((await readStepConsents(t.storage, TEAM_NODE, t.where(), 'digest', 'carol')).write!.fingerprint).not.toContain('.');
    });

    it('USE KEPT: stays valid for the version it was given for, and after a publish that changes nothing around the step', async () => {
      expect(await state()).toBe('allowed');
      expect((await publish({ title: 'Another title' }))[0]).toMatchObject({ state: 'allowed' });
      expect(await state()).toBe('allowed');
    });

    it('does not cover a loop that the next publish puts around the step', async () => {
      expect((await publish(round(10)))[0]).toMatchObject({ state: 'waiting' });
      expect(await state()).not.toBe('allowed');
    });
  });
});

describe('what the consent request shows of the step', () => {
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const publish = async (step: WorkflowStep) => {
    const d = await t.draft('alice', 'digest', { steps: [step], maxCostUsd: 1 });
    expect(d.ok ? '' : JSON.stringify(d)).toBe('');
    const p = await t.publish('alice', 'digest');
    return p.ok ? p.data.consents[0]! : p;
  };
  const asked = async () => (await listPublishRequests(t.storage, t.ghii('carol'))).find(r => r.state === 'awaiting_owner')?.approval;
  const action = (prompt: string) => ({ action: { kind: 'ai', prompt, result_to_key: spaceKey('digest-{run}') } });

  beforeEach(async () => { t = await workflowTeamUnit({ alice: 'creator', carol: 'member' }); });

  it('the instruction the first time, and the new one beside the earlier one after a change', async () => {
    await publish(write(action('Sum up the week.')));
    expect((await asked())?.why).toContain('The instruction is: "Sum up the week."');
    await publish(write(action('Send the week to the client.')));
    const why = (await asked())?.why ?? '';
    expect(why).toContain('"Send the week to the client."');
    expect(why).toContain('Before it was: "Sum up the week."');
  });

  it('the notice says it in the member\'s own language', async () => {
    const carol = (await t.storage.getGHIIByOwner('carol'))!;
    await t.storage.updateGHII(carol.ghii, { locale: 'fi' });
    await publish(write(action('Tiivistä viikko.')));
    // What notify() was handed, filled as notify() fills it.
    const [, to, notice] = vi.mocked(notify).mock.calls.filter(c => c[1] === t.ghii('carol')).at(-1)!;
    expect((await notifWords(t.storage, to, notice.i18n, { title: '', body: '' })).body).toContain('Ohje on: ”Tiivistä viikko.”');
  });

  it('the number of retries, and a change of the number alone asks nothing', async () => {
    await publish(write({ ...action('Sum up the week.'), retry: { max: 2, backoff_min: 1 } }));
    expect((await asked())?.why).toContain('at most 2 times');
    expect((await decideStepConsent({ storage: t.storage, config: t.config }, t.person('carol'), t.where(), 'digest', 'write', { decision: 'allow' })).ok).toBe(true);
    expect(await publish(write({ ...action('Sum up the week.'), retry: { max: 5, backoff_min: 1 } }))).toMatchObject({ state: 'allowed' });
  });

  it('a long instruction is cut, and a step with no retry says nothing of one', () => {
    const step = write(action('x'.repeat(SHOWN_CHARS * 3)));
    const text = consentDetails(createT('en'), { steps: [step] } as unknown as WorkflowDef, step);
    expect(text.length).toBeLessThan(SHOWN_CHARS + 100);
    expect(text).not.toContain('tried again');
  });
});

describe('the words of the consent request', () => {
  const def = (step: WorkflowStep, over: Record<string, unknown> = {}): WorkflowDef => ({ id: 'digest', title: 'Digest', steps: [step], ...over } as unknown as WorkflowDef);

  it('say the most rounds of one run, in the sentence and in the locale key', () => {
    const words = consentWords(def(write(), round(12)), write(), 'ai', 'alice');
    expect(words.asks).toContain('at most 12 times per run');
    expect(words.why).toContain('covers every round');
    expect(words.i18n).toMatchObject({ key: 'approval_workflow_step_ai_rounds', vars: { max: '12' } });
  });

  it('a step repeated for each item inside a loop counts the rounds into its number', () => {
    const step = write({ for_each: { from_var: 'items', as: 'item', max: 5 } });
    const words = consentWords(def(step, round(4)), step, 'ai', 'alice');
    expect(words.asks).toContain('at most 20 times per run');
    expect(words.i18n).toMatchObject({ key: 'approval_workflow_step_ai_each', vars: { max: '20' } });
  });

  it('USE KEPT: a step outside every loop has the words it had', () => {
    const words = consentWords(def(write()), write(), 'ai', 'alice');
    expect(words.asks).toBe('let the step "Write the digest" of the workspace workflow "Digest" run on your AI account, at your cost');
    expect(words.i18n.key).toBe('approval_workflow_step_ai');
  });
});
