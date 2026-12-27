/**
 * @file src/services/publish-decisions/internal/apply-workflow-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member allowed, or did not allow, their agent or their AI account to do a step of a
 *   workspace workflow another member published (services/workflow/team-consent.ts filed it).
 *   Allowed, the step is the member's to do from now on, as it was asked: a published version that
 *   changed the step since asks again, and this request ends `outdated`. Not allowed, the entry says
 *   declined, so the workflow's page shows the answer and the step waits for another doer.
 * @structure applyWorkflowStep · declineWorkflowStep
 * @usage registered in appliers.ts under the kind 'workflow-step'
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial.
 */
import { allowRequestedStep, declineRequestedStep, stepAllowedNotice } from '../../workflow/team-consent.js';
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';

export async function applyWorkflowStep(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const changed = await allowRequestedStep(ctx, ownerGhii, request);
  if (!changed) return { ok: false, reason: 'the step changed since you were asked, or it no longer waits for this answer' };
  stepAllowedNotice(request);
  return { ok: true };
}

export async function declineWorkflowStep(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<void> {
  await declineRequestedStep(ctx, ownerGhii, request);
}
