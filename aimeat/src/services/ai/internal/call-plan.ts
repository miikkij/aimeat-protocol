/**
 * @file src/services/ai/internal/call-plan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The plan prepareAiCall returns (everything decided before a model is called) and the
 *   two pure readers of it.
 *
 *   PURE EXTRACTION from ai/completion.ts, which passed the 800-line cap when the plan gained the
 *   free router a spent own key is retried on. The type and the two functions are the same; the
 *   completion service imports them and re-exports every name, so no importer changed.
 * @structure AiCallPlan · targetOf · callRegionOf · planFor
 * @usage import { prepareAiCall, planFor, type AiCallPlan } from '../completion.js';
 * @version-history
 *   2026-12-23 — AiCallPlan.estimateOn (security review portion 38, round 1).
 *   2026-12-22 — AiCallPlan.spendMark (security review portion 31, round 12).
 *   2026-12-22 — AiCallPlan.budget (F-f82774d1d0) and AiCallPlan.modelRules (security review portion 31).
 *   2026-12-16 — AiCallPlan.agentCap: the asking agent's cap standing, held while the call runs
 *     (security review portion 19, F-a30c7e0db6).
 *   v1.2.0 — 2026-12-05 — AiCallPlan.region and callRegionOf: where the call is processed, for the usage event (privacy proof).
 *   v1.1.0 — 2026-10-25 — AiCallPlan.appId: the app a call is attributed to (secaudit2026oct22).
 *   v1.0.0 — 2026-10-02 — Extracted from ai/completion.ts, verbatim.
 */
import type { AiAdapterType, AiCapability, AiOp, AiTarget } from '../../ai-record/types.js';
import type { RoutingRules } from '../routing.js';
import type { AiCandidate, ChosenBy, RejectedCandidate } from './route-plan.js';
import type { AppAiRoleParams } from '../../app-record/ai-roles.js';
import type { UsageRecord } from '../usage-record.js';
import type { AgentCapStanding } from '../agent-keys.js';
import type { BudgetStanding } from '../budget-hold.js';
import type { SpendMark } from '../spend-mark.js';

/**
 * Everything decided BEFORE a model is called, for one owner and one call.
 *
 * Which pocket pays, which model answers, whether the allowance has run out and the answer has to
 * come from a free model instead of a refusal: those are one decision, and this is where it is made.
 * `completeForOwner` runs it and then calls the provider itself; the chat proxy runs the same one
 * and then streams the provider's own bytes back. Two call shapes, one set of rules — the alternative
 * was a second implementation of the key choice and the budget, which is how a paywall ends up
 * enforced on one door and not the other.
 */
export interface AiCallPlan {
  prefs: Record<string, unknown>;
  /** The id of the provider the first candidate calls (services/ai/providers.ts). */
  provider: string;
  baseUrl: string;
  /** The decrypted key that will pay. Never logged, never returned to a caller. */
  key: string | undefined;
  keyScope: 'agent' | 'own' | 'node';
  /** The owner's agent that asked, by bare name, so the settle step adds the spend to its cap. */
  agent?: string;
  /** What is left on the node's allowance, when the node is paying. */
  allowanceRemainingUsd?: number;
  /** Today's usage record, read once so the settle step does not read it again. */
  usage: UsageRecord;
  dailyBudgetUsd: number;
  model: string;
  /** True when the allowance was spent and a free model is answering instead of nothing. */
  degradedToFree: boolean;
  /** What this call does. */
  op: AiOp;
  /** Which adapter builds the model for this provider (services/ai/internal/adapters/). */
  providerType: AiAdapterType;
  /** True when the owner's model policy chose the model because the one that would have answered
   *  is not allowed, or nobody chose one (services/ai/policy-gate.ts). */
  policyChoseModel: boolean;
  /** The references this call's policy allows, or 'any'. A model list shown to the caller is
   *  filtered by it, so nobody picks a model the node would then refuse. */
  allowedModels: string[] | 'any';
  /** The first candidate's destination; the plan's own fields mirror it. */
  target: AiTarget;
  /** What the call asks for. */
  capability: AiCapability;
  /** Every provider that may answer, in order, and the ones that may not with their reason. */
  candidates: AiCandidate[];
  rejected: RejectedCandidate[];
  chosenBy: ChosenBy;
  /** Whether a failure may move to the next candidate (the owner's rules and the call's own word). */
  allowFallback: boolean;
  rules: RoutingRules;
  /** The free router a spent own or agent key is retried on once (route-run.ts), when the call may use it. */
  noCreditModel?: string;
  /** The role the call ran as: the owner's role, the app's binding, and the app's fine-tuning for it. */
  role?: { id: string; binding?: string; params?: AppAiRoleParams };
  /**
   * The app an app grant names, when the call came with one: the owner's allowlist and per-app cap
   * were checked against it, and the settle step records the spend under it, whatever app_id the
   * body named (secaudit2026oct22). Absent for every other caller.
   */
  appId?: string;
  /** Where the candidate's call is processed, as the usage event records it (callRegionOf). */
  region?: string;
  /**
   * Where the asking agent's daily cap stood when the call was planned, when the owner set one: what
   * holdCallSpend (ai/node-key-hold.ts) holds against the cap while the call runs.
   */
  agentCap?: AgentCapStanding;
  /** The owner's daily budget and the app's cap as they stood, held the same way (budget-hold.ts). */
  budget?: BudgetStanding;
  /** What one attempt on this candidate is estimated to cost: `budget.holdUsd` is the first candidate's. */
  estimateOn?: (c: AiCandidate) => number;
  /** Taken before the plan read what is spent: call-run.ts reads it again when it has moved (spend-mark.ts). */
  spendMark?: SpendMark;
  /** Plans a text call that named no model again, when its price no longer fits as it is held (call-run.ts). */
  replan?: () => Promise<AiCallPlan>;
  /** The policy or the operator limits the models this call may use: a tool of the provider that runs
   *  another model must name an allowed one (provider-tools.ts). Absent when no rule is in force. */
  modelRules?: { allowed: string[] | 'any'; locked: boolean };
}

/** Where the gateway sends a planned call: the adapter, the address and the key that pays. */
export function targetOf(plan: AiCallPlan): AiTarget {
  return plan.target;
}

/**
 * Where a candidate's call is processed, as the node knows it when it makes the call: 'local' for a
 * provider on this machine (its data does not leave it), the region of an OpenRouter address ('eu',
 * 'us' or 'any'), and '' for every other provider, whose address names no region.
 */
export function callRegionOf(c: Pick<AiCandidate, 'provider' | 'region'>): string {
  if (c.provider.leaves === false) return 'local';
  return c.region?.used ?? '';
}

/** The plan as the candidate that answered it: its provider, key, model and pocket. */
export function planFor(plan: AiCallPlan, c: AiCandidate): AiCallPlan {
  return {
    ...plan, provider: c.provider.id, providerType: c.provider.type, baseUrl: c.target.baseUrl, key: c.target.key,
    keyScope: c.keyScope, model: c.model, degradedToFree: !!c.degradedToFree, policyChoseModel: c.policyChoseModel,
    target: c.target, region: callRegionOf(c),
    ...(c.allowanceRemainingUsd !== undefined ? { allowanceRemainingUsd: c.allowanceRemainingUsd } : { allowanceRemainingUsd: undefined }),
  };
}
