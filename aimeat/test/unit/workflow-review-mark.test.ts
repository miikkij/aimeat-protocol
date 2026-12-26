/**
 * @file test/unit/workflow-review-mark.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which content a person's answer marks as reviewed (services/workflow/internal/review-ask.ts; security
 *   review portion 39, F-a9a850d003). A question that names `reviews_key` is about the record as it was when
 *   the question was asked: the answer is accepted whatever happened since, the record is marked reviewed by a
 *   person only when its content is still the one asked about, and the person is told when it is not.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-review-mark.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { WITHHELD_NOT_AS_OWNER, withoutObservedValues } from '../../src/services/workflow/internal/run-redaction.js';
import { workflowUnit, NODE } from '../helpers/workflow-engine-unit.js';

const gate = (): WorkflowStep => ({
  id: 'gate', description: 'The plan', required_to_function: 'none',
  action: {
    kind: 'human-input', question: { prompt: 'Approve the plan?', options: [{ id: 'approve', label: 'Approve' }, { id: 'reject', label: 'Reject' }] },
    answer_to_key: 'gate.decision', reviews_key: 'plan.draft',
  },
} as WorkflowStep);

/** A run whose question about `plan.draft` was asked while the record held `before` (undefined: no record). */
async function asked(before: unknown, state: Partial<WorkflowRunStep> = {}) {
  const w = workflowUnit({ config: { aiProvenance: true, baseUrl: 'http://localhost' } as never });
  if (before !== undefined) await w.put('plan.draft', before);
  await w.seed({ steps: [gate()], states: { gate: state } });
  await w.engine.sweep();
  const answer = (over: object = {}) => w.engine.onHumanAnswer(w.owner, 'wf', 'r1', 'gate', { picks: ['approve'], by: w.owner, byIsHuman: true, ...over });
  const rewrite = async (value: unknown) => {
    const rec = (await w.storage.getMemory(w.owner, 'plan.draft'));
    await w.storage.setMemory({ ...(rec ?? {
      key: 'plan.draft', ownerGaii: w.owner, visibility: 'private', tags: [], ttlHours: null, version: 0, createdAt: new Date().toISOString(),
    }), value, version: (rec?.version ?? 0) + 1, updatedAt: new Date().toISOString() } as never);
  };
  const reviewedBy = async () => {
    const rec = await w.storage.getMemory(w.owner, 'plan.draft');
    const prov = rec?.aiProvenanceId ? await w.storage.getAiProvenance(rec.aiProvenanceId) : undefined;
    return prov?.record.humanInvolvement;
  };
  const told = async () => (await w.storage.listMemory(w.owner, { prefix: 'notif.' })).map(r => r.value as { type?: string; i18n?: { key?: string }; body?: string })
    .filter(n => n.type === 'workflow_review_not_marked');
  return { w, answer, rewrite, reviewedBy, told };
}

describe('F-a9a850d003: the review mark goes on the content the question was about', () => {
  it('DENIAL: a record written again before the answer is not marked as reviewed; the answer counts and the person is told', async () => {
    const t = await asked('The plan the person read');
    expect((await t.w.read()).steps.gate!.state).toBe('waiting-human');
    await t.rewrite('Another plan nobody read');
    expect(await t.answer()).toEqual({ ok: true });
    const rs = (await t.w.read()).steps.gate!;
    expect(rs.state).toBe('green');
    expect(rs.human?.answer?.pick).toBe('approve');
    expect((await t.w.storage.getMemory(t.w.owner, 'gate.decision'))?.value).toMatchObject({ pick: 'approve' });
    expect(await t.reviewedBy()).toBeUndefined();
    expect((await t.w.storage.getMemory(t.w.owner, 'plan.draft'))?.value).toBe('Another plan nobody read');
    expect(rs.human?.reviews?.notMarked).toBe('changed');
    expect(await t.told()).toHaveLength(1);
  });

  it('DENIAL: a record that did not exist when the question was asked is not marked, and one that went is not made again', async () => {
    const t = await asked(undefined);
    await t.rewrite('Written after the question');
    expect(await t.answer()).toEqual({ ok: true });
    expect(await t.reviewedBy()).toBeUndefined();
    expect(await t.told()).toHaveLength(1);
    const gone = await asked('A plan');
    await gone.w.storage.deleteMemory(gone.w.owner, 'plan.draft');
    expect(await gone.answer()).toEqual({ ok: true });
    expect(await gone.w.storage.getMemory(gone.w.owner, 'plan.draft')).toBeFalsy();
    expect((await gone.w.read()).steps.gate!.state).toBe('green');
    expect(await gone.told()).toHaveLength(1);
  });

  it('usage: an unchanged record is marked as reviewed, and nobody is told anything', async () => {
    const t = await asked({ title: 'Plan', parts: [1, 2] });
    expect(await t.answer()).toEqual({ ok: true });
    expect(await t.reviewedBy()).toBe('editorial-control');
    expect(await t.told()).toHaveLength(0);
  });

  it('usage: a record saved again with the same content, or labelled meanwhile, is still the one that was read', async () => {
    const t = await asked({ title: 'Plan', parts: [1, 2] });
    await t.rewrite({ parts: [1, 2], title: 'Plan' });
    expect(await t.answer()).toEqual({ ok: true });
    expect(await t.reviewedBy()).toBe('editorial-control');
  });

  it('usage: an agent answer over a changed record marks nothing and tells nobody, as before', async () => {
    const t = await asked('First');
    await t.rewrite('Second');
    expect(await t.answer({ by: `bot#alice@${NODE}`, byIsHuman: false })).toEqual({ ok: true });
    expect(await t.reviewedBy()).toBeUndefined();
    expect(await t.told()).toHaveLength(0);
  });

  it('a question asked before the content was kept: marked while the record is older than the question, not when it is newer', async () => {
    const question = { prompt: 'Approve the plan?', options: [{ id: 'approve', label: 'Approve' }] };
    const older = await asked('Old question, same plan', { state: 'waiting-human', human: { question, askedAt: new Date(Date.now() + 1000).toISOString() } });
    expect(await older.answer()).toEqual({ ok: true });
    expect(await older.reviewedBy()).toBe('editorial-control');
    const newer = await asked('Old question', { state: 'waiting-human', human: { question, askedAt: new Date(Date.now() - 60_000).toISOString() } });
    await newer.rewrite('Rewritten after it was asked');
    expect(await newer.answer()).toEqual({ ok: true });
    expect(await newer.reviewedBy()).toBeUndefined();
    expect(await newer.told()).toHaveLength(1);
  });

  it('a caller that does not read as the owner is not served the fingerprint of the content', async () => {
    const t = await asked('The plan the person read');
    const run = await t.w.read();
    const hash = run.steps.gate!.human!.reviews!.hash!;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const served = withoutObservedValues(run);
    expect(JSON.stringify(served)).not.toContain(hash);
    expect(served.steps.gate!.human!.reviews).toMatchObject({ key: 'plan.draft', hash: WITHHELD_NOT_AS_OWNER });
  });
});
