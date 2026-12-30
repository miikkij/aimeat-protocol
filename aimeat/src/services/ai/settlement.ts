/**
 * @file src/services/ai/settlement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What is recorded after an AI call: the attempts that failed (recordFailedAttempts), and
 *   the answered call's usage, allowance draw-down and provenance (settleAiCall).
 *
 *   PURE EXTRACTION from ai/completion.ts (max-file-lines), which re-exports every name, so no
 *   importer changed. The one addition is a failed attempt's `estimated`: the provider did not say
 *   what it charged, so the amount is this node's estimate and the usage row's source says so.
 * @structure FailedAttempt · recordFailedAttempts · countForGoneAccount · settleAiCall · AiCallOutcome · AiCallSettlement
 * @usage import { settleAiCall, recordFailedAttempts } from './completion.js';
 * @version-history
 *   2026-12-27 — What is left after a call counts the month's amount too (consumer accounts phase 6).
 *   v1.1.0 — 2026-12-22 — The allowance is debited before the usage record is written, so nothing in the
 *     account's own memory can come between the node's key and its debit; countForGoneAccount, from
 *     call-run.ts, for the decision model's calls too (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Moved from ai/completion.ts; FailedAttempt.estimated (security review
 *     portion 31, F-67763425b8).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AiProvenanceRecordRow } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { aiAskerOf } from './agent-keys.js';
import { countOnNodeDay, debitAllowance, remainingOf } from './allowance.js';
import type { AiCallOutcome, AiCallSettlement } from './internal/call-outcome.js';
import { callRegionOf, type AiCallPlan } from './internal/call-plan.js';
import { mintProvenance } from '../ai-provenance/provenance.js';
import type { AiCandidate } from './internal/route-plan.js';
import { recordAiUsage } from './usage-record.js';

/** One attempt that failed before an answer, or before the final failure. */
export interface FailedAttempt {
  candidate: AiCandidate;
  error: string;
  costUsd: number;
  /** The provider did not say what it charged: `costUsd`, or a part of it, is this node's estimate. */
  estimated?: boolean;
}

/**
 * The attempts that failed before an answer, or before the final failure, as usage rows of their
 * own (plan 11, section 7): a provider may bill a timed-out picture, and a fallback the owner cannot
 * see in their records is a fallback they cannot judge. call-run.ts writes them when the route moved
 * on (`route.fellBack`) or an attempt cost something, so a single failed call that cost nothing
 * records what it always did: nothing. The row's source ends with `failed-<why>`, and with
 * `-estimated` when the amount is the node's estimate.
 */
export async function recordFailedAttempts(
  storage: Storage, config: AimeatConfig, gaii: string, plan: AiCallPlan,
  failed: FailedAttempt[],
  call: { appId?: string; source: string },
): Promise<void> {
  for (const f of failed) {
    // The debit first: the usage record is in the account's own memory, and nothing the account wrote
    // there comes before what the node's key paid (security review portion 31).
    if (f.candidate.keyScope === 'node' && f.costUsd > 0) await debitAllowance(storage, config, gaii, f.costUsd, f.candidate.provider.id);
    await recordAiUsage(storage, gaii, plan.usage, {
      costUsd: f.costUsd, tokens: 0, appId: plan.appId ?? call.appId, model: f.candidate.model, provider: f.candidate.provider.id,
      source: `${call.source}:failed-${f.error}${f.estimated ? '-estimated' : ''}`, apiKeyScope: f.candidate.keyScope, ...(plan.agent ? { agent: plan.agent } : {}), ...(plan.appId ? { verifiedApp: plan.appId } : {}),
      region: callRegionOf(f.candidate),
    }, config);
  }
}

/**
 * What is recorded of a call whose account was removed while it ran (account-watch.ts): only the
 * node's own total of the day, for what the node's key paid. Nothing is stored under the freed name.
 * Never throws: the caller answers ACCOUNT_GONE either way.
 */
export async function countForGoneAccount(storage: Storage, config: AimeatConfig, source: string, nodeKeyUsd: number): Promise<void> {
  logger.warn('[ai] the account of a call was removed while it ran; nothing is stored for it', { source, nodeKeyUsd });
  await countOnNodeDay(storage, config, nodeKeyUsd)
    .catch((err: unknown) => logger.warn('[ai] the node\'s total of the day does not count that call', { error: String(err) }));
}

// What a settlement takes and gives back: ai/internal/call-outcome.ts (types only, re-exported).
export type { AiCallOutcome, AiCallSettlement };

/**
 * Everything recorded AFTER a model answered: usage, the allowance draw-down, and provenance.
 *
 * Bookkeeping never fails a call the owner has already paid for, so the provenance mint is caught
 * and logged rather than thrown — an operator seeing that line knows generated content is going out
 * unrecorded, which is exactly the thing they would want to fix.
 */
export async function settleAiCall(
  storage: Storage,
  config: AimeatConfig,
  gaii: string,
  plan: AiCallPlan,
  outcome: AiCallOutcome,
): Promise<AiCallSettlement> {
  // The app the plan attributed the call to (an app grant's own app) wins over the caller's word.
  if (plan.appId) outcome = { ...outcome, appId: plan.appId };
  // Only the node's key draws down an allowance. An own key is the person's own account. Before the
  // usage record, for the reason in recordFailedAttempts.
  const allowanceAfter = plan.keyScope === 'node'
    ? await debitAllowance(storage, config, gaii, outcome.costUsd, plan.provider)
    : null;
  const updated = await recordAiUsage(storage, gaii, plan.usage, {
    costUsd: outcome.costUsd, tokens: outcome.totalTokens, appId: outcome.appId,
    ...(outcome.units?.seconds !== undefined ? { audioSeconds: outcome.units.seconds } : {}),
    model: outcome.model, provider: plan.provider,
    promptTokens: outcome.promptTokens, completionTokens: outcome.completionTokens,
    source: outcome.source, apiKeyScope: plan.keyScope, ...(plan.agent ? { agent: plan.agent } : {}), ...(plan.appId ? { verifiedApp: plan.appId } : {}),
    ...(outcome.priceRef ? { priceRef: outcome.priceRef } : {}),
    region: plan.region ?? '',
  }, config);

  logger.info(`[ai] gaii=${gaii} op=${plan.op} app=${outcome.appId || '_unknown'} model=${outcome.model} tokens=${outcome.totalTokens} cost=$${outcome.costUsd.toFixed(4)} costSource=${outcome.costSource ?? 'unknown'} key=${plan.keyScope} day_total=$${updated.total_cost_usd.toFixed(4)}`);

  // ── Mint the provenance record (TARGET-058) ──
  // THE mint point for an observed generation. The node just watched a model produce these exact
  // bytes, so it stamps what it saw: stampedBy 'node', observed true, model, provider, principal,
  // node id, timestamp and the content hash. Minting is MAXIMAL — none of that is optional here,
  // because a thin record is a record that cannot answer a question later.
  //
  // Level is `ai-generated` with `humanInvolvement: 'none'`: at this instant nobody has read the
  // substance, whatever happens downstream. A publisher who later reviews it declares that at
  // publication (an attributable act) — the node never infers editorial control on anyone's behalf.
  //
  // The record is not resolvable by anyone yet, and nothing here decides that. Provenance
  // visibility FOLLOWS THE CONTENT: this record becomes publicly resolvable exactly when the owner
  // attaches it to something public, and goes back to a 404 when they unpublish. A completion is
  // the owner's own until then.
  let provenance: AiProvenanceRecordRow | undefined;
  if (config.aiProvenance && (outcome.content || outcome.contentHash)) {
    try {
      provenance = await mintProvenance(storage, {
        stampedBy: 'node',
        ownerGhii: gaii,
        // The payer is the human; WHO ASKED is still the agent, and attribution keeps the exact caller.
        principal: aiAskerOf(gaii, { ...(plan.agent ? { agent: plan.agent } : {}), ...(plan.appId ? { app: plan.appId } : {}) }),
        level: 'ai-generated',
        humanInvolvement: 'none',
        method: outcome.media?.method ?? 'fully-generated',
        mediaKind: outcome.media?.mediaKind ?? (outcome.contentHash ? undefined : 'text'),
        mediaType: outcome.media?.mediaType,
        surface: outcome.media?.surface,
        // An image call states what its rules did; any other call has no rules to state.
        genRules: outcome.media?.genRules ?? [],
        ...(outcome.contentHash ? { contentHash: outcome.contentHash } : { content: outcome.content }),
        generator: {
          model: outcome.model,
          provider: plan.provider,
          pipeline: outcome.appId,
          // What the model VENDOR does about marking is not something we can observe from here.
          // `unknown` is the honest answer, and it is never silently upgraded to 'yes'.
          upstreamMarks: 'unknown',
        },
        labelPolicy: config.aiLabelPublic,
        nodeId: config.nodeId,
        baseUrl: config.baseUrl,
      });
    } catch (err) {
      // A completion the owner has already paid for must not fail because bookkeeping did. Logged
      // rather than swallowed: an operator who sees this knows generated content is going out
      // unrecorded, which is exactly the thing they would want to fix.
      logger.warn(`[ai] provenance mint failed for gaii=${gaii} model=${outcome.model}: ${(err as Error).message}`);
    }
  }

  return {
    usage: updated,
    ...(plan.keyScope === 'node'
      ? { allowanceRemainingUsd: allowanceAfter ? remainingOf(allowanceAfter) : plan.allowanceRemainingUsd }
      : {}),
    provenance,
  };
}
