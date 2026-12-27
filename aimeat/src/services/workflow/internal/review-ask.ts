/**
 * @file src/services/workflow/internal/review-ask.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which content a review question is about. A question that names `reviews_key` keeps a
 *   fingerprint of the record's content when it is asked, and a person's answer marks the record as
 *   reviewed only while the record still holds that content (engine-human.ts). The answer itself is
 *   always accepted and the run goes on; when the content is another one, the run keeps that the record
 *   was not marked, and the person who answered is told.
 *
 *   The content decides, not the record's version: a label or a provenance statement put on the record
 *   while the question waits changes the version and not what the person read.
 * @structure reviewedRecord() · reviewsAtAsk() · stillAskedAbout() · notMarkedAsReviewed()
 * @usage const { key, record } = await reviewedRecord(storage, ownerGhii, run, action.reviews_key);
 * @version-history
 *   v1.0.1 — 2026-12-23 — teamLink is imported from team-groups.ts, where it moved.
 *   v1.0.0 — 2026-12-23 — Initial: an answer marked whatever the record held when it was given, also content
 *     written after the question was asked (security review portion 39, F-a9a850d003).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { canonicalJson } from '../../../utils/memory-content.js';
import { logger } from '../../../utils/logger.js';
import { notify } from '../../notify.js';
import { openItemLink } from '../../notifications/links.js';
import { loc, template } from '../../workflow-authority/engine-util.js';
import { sha256Hex } from './run-log-chain.js';
import { resolveTeamKey } from './team-data.js';
import { teamLink } from './team-groups.js';

type Human = NonNullable<WorkflowRunStep['human']>;

/** The record a `reviews_key` names in this run: a workspace workflow's is held by whichever member wrote it. */
export async function reviewedRecord(storage: Storage, ownerGhii: string, run: WorkflowRun, reviewsKey: string): Promise<{ key: string; record: MemoryRecord | null }> {
  const key = (run.keyPrefix ?? '') + template(reviewsKey, run.vars);
  const record = run.defSnapshot.scope ? await resolveTeamKey(storage, key) : await storage.getMemory(ownerGhii, key);
  return { key, record: record ?? null };
}

const contentHash = (record: MemoryRecord | null): string | null => (record ? sha256Hex(canonicalJson(record.value)) : null);

/** What a question about to be asked keeps of the record it is about; nothing for a question that names none. */
export async function reviewsAtAsk(storage: Storage, ownerGhii: string, run: WorkflowRun, reviewsKey: string | undefined): Promise<Pick<Human, 'reviews'>> {
  if (!reviewsKey) return {};
  const { key, record } = await reviewedRecord(storage, ownerGhii, run, reviewsKey);
  return { reviews: { key, hash: contentHash(record) } };
}

/**
 * Whether the record holds the content the question was about. A question asked before the fingerprint was
 * kept has none: its record counts as the one asked about unless it was written after the question.
 */
export function stillAskedAbout(human: Pick<Human, 'reviews' | 'askedAt'>, record: MemoryRecord | null): boolean {
  if (human.reviews) return human.reviews.hash === contentHash(record);
  return !record || !human.askedAt || record.updatedAt <= human.askedAt;
}

/** Keep on the run that the record was not marked as reviewed, and tell the person who answered. */
export async function notMarkedAsReviewed(storage: Storage, tell: { personGhii: string }, run: WorkflowRun, stepId: string, key: string): Promise<void> {
  const human = run.steps[stepId].human!;
  human.reviews = { ...(human.reviews ?? { key, hash: null }), notMarked: 'changed' };
  logger.warn('workflow: the reviewed record changed after the question was asked, so it is not marked as reviewed', { run: run.runId, step: stepId, key });
  const scope = run.defSnapshot.scope;
  const name = loc(run.defSnapshot.title) || run.workflowId;
  try {
    await notify(storage, tell.personGhii, {
      type: 'workflow_review_not_marked',
      title: `Workflow "${name}": your answer counts, the content is not marked as reviewed`,
      body: `${key} changed after the question was asked, so it is not marked as reviewed by you. Read the content as it is now.`,
      link: scope ? teamLink(scope, run.runId) : openItemLink('workflows', run.workflowId),
      i18n: { key: 'workflow_review_not_marked', vars: { name, step: stepId, key } },
    });
  } catch (err) {
    logger.warn('workflow: the person was not told that the reviewed record changed', { run: run.runId, step: stepId, error: String(err) });
  }
}
