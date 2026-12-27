/**
 * @file src/services/workflow/internal/call-bound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The most one model call can cost, for a call whose real price is not known yet, in a run whose cap is
 *   never to be passed: a run of a paid loop or fan-out (cost-guards decision 2026-12-08), and a run in a tree of
 *   sub-workflows with a cap at its root (tree-ledger.ts). Security review of landing L5, the last open limit.
 *
 *   THE BOUND. An ai step's first call, before any call of it has answered in this run or a past one, holds an upper
 *   bound instead of a share of the room: its prompt (the text, or the record prompt_key names) and the records its
 *   input_keys name, each counted at one token a UTF-8 byte, which holds for text in any script, plus the most output
 *   tokens the call may produce, at the catalogue price of the model the call goes to (call-model.ts stepModels: the
 *   step's own, its role's, or the paying member's), or of a dearer one it may fall back to. The output limit is real: the
 *   call is sent with it (callMaxTokens: the model's own catalogue output limit, which cuts nothing it could write),
 *   and a step that asks for JSON may ask again JSON_RETRIES times, so its bound counts every ask. A bound that does
 *   not fit the room keeps the call from starting, and the run follows on_cost_limit. A model with no price, or with
 *   no output limit in the catalogue, gets no bound and no output cap (the project's rule: output uncapped): its first
 *   call goes alone as before, and the save's price and the preflight say so (cost-estimate.ts NO_PRICE_NOTE).
 *
 *   admitPaid is the one admission of a paid step: the bound pinned, the run's own admission (run-cost.ts
 *   admitAiStep), then the tree's record (tree-ledger.ts treeAdmit).
 * @structure boundedRun · callMaxTokens · pinCallBound · admitPaid
 * @usage if (spendsAi(step) && await admitPaid(deps, ownerGhii, run, step)) waiting.add(step.id);
 * @version-history
 *   v1.1.1 -- 2026-12-23 -- In a sandbox run the prompt record is counted at the key the call reads it from (security
 *     review portion 39, coherence C5).
 *   v1.1.0 -- 2026-12-23 -- The bound is of the model the call uses (F-bccf7dcdc2), counts bytes, the records as they are
 *     sent and the longest branch (F-5a01849b73; security review portion 39).
 *   v1.0.0 -- 2026-12-09 -- Initial (security review of landing L5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import { admitAiStep, runCapUsd } from '../run-cost.js';
import { paidSteps, paidRepetitions } from './cost-paid.js';
import { mostTokensIn, outputLimitOf } from './cost-estimate.js';
import { stepModels, boundUsd } from './call-model.js';
import { branchVars } from '../../../models/workflow-fanout.js';
import { treeAdmit, rootOf } from './tree-ledger.js';
import { buildEvalCtx } from './eval-context.js';
import { template } from '../../workflow-authority/engine-util.js';
import { JSON_RETRIES } from './engine-ai-step.js';

/** Above the tokens of the fixed text a call adds to the step's own (the note before its records, plain English) and of the message around it. */
const WRAPPER_TOKENS = 144;
/** Above the tokens of the heading of one record, or of the line that says there is none, beside its key. */
const RECORD_HEADING_TOKENS = 30;

type Deps = { storage: Storage; config: AimeatConfig };
const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** A run whose cap is never passed: a paid loop or fan-out under a cap, or a run in a tree with a cap. */
export function boundedRun(ownerGhii: string, run: WorkflowRun): boolean {
  if (runCapUsd(run) === null) return false;
  return paidRepetitions(run.defSnapshot, paidSteps(run.defSnapshot, run.resolved ?? [])).length > 0 || !!rootOf(ownerGhii, run);
}

/**
 * The output tokens a bounded call of this model is sent with: the model's own catalogue output limit, which cuts
 * nothing the model could write (the project's rule against output caps, scripts/check-no-max-tokens.ts, stays true).
 * Undefined when the catalogue names none: such a call gets no cap and no bound, and goes alone as an unpriced one does.
 */
export function callMaxTokens(model: string | undefined): number | undefined {
  return outputLimitOf(model);
}

/**
 * Before the run's own admission of ai step `step`: in a bounded run, a step with no known price (no estimate from
 * past runs and no call answered in this run) gets the upper bound of its next attempt (upperBoundUsd) and the output
 * tokens its calls are sent with (boundTokens). A model with no price leaves no bound: the call goes alone as before.
 */
export async function pinCallBound(deps: Deps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep): Promise<void> {
  const rs = run.steps[step.id];
  const a = step.action?.kind === 'ai' ? step.action : undefined;
  if (!rs || !a || (a.op ?? 'text') !== 'text' || !boundedRun(ownerGhii, run)) return;
  // The model the call goes to, and the ones it may fall back to (call-model.ts): the bound is the dearest one's.
  const models = await stepModels(deps, ownerGhii, run, step);
  const limit = callMaxTokens(models[0]);
  // No catalogue output limit: no cap is sent and no bound is held, as for a model with no price.
  if (limit === undefined) { delete rs.boundTokens; delete rs.upperBoundUsd; return; }
  rs.boundTokens = limit;
  if (amount(rs.estimateUsd) > 0 || amount(rs.attemptMaxUsd) > 0) return;
  const one = boundUsd(models, a.provider, await mostPromptTokens(deps, ownerGhii, run, step, a), limit);
  if (one === null) { delete rs.upperBoundUsd; return; }
  rs.upperBoundUsd = Math.round(one * (a.json ? 1 + JSON_RETRIES : 1) * 1e9) / 1e9;
}

/**
 * The most prompt tokens one call of this step sends: a token a byte (cost-estimate.ts mostTokensIn) of its prompt and
 * records, each in the form engine-ai-step.ts sends it. In a fan-out step, of the longest branch still to start.
 */
async function mostPromptTokens(deps: Deps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep, a: Extract<NonNullable<WorkflowStep['action']>, { kind: 'ai' }>): Promise<number> {
  const reader = (of: WorkflowRun): ((key: string) => Promise<unknown>) => {
    const ctx = buildEvalCtx(deps.storage, deps.config, ownerGhii, of);
    const reads = new Map<string, unknown>();
    return async key => {
      if (!reads.has(key)) reads.set(key, (await ctx.read(key))?.value);
      return reads.get(key);
    };
  };
  const valueOf = reader(run);
  // The call reads its prompt record without a sandbox run's prefix (engine-ai-step.ts): no step of the run writes it.
  const promptOf = reader({ ...run, keyPrefix: '' });
  const sizeWith = async (vars: Record<string, string>): Promise<number> => {
    let tokens = a.prompt && !a.prompt_key ? mostTokensIn(template(a.prompt, vars)) : 0;
    if (a.prompt_key) {
      const v = await promptOf(template(a.prompt_key, vars));
      const text = typeof v === 'string' ? v : (v as { prompt?: unknown } | undefined)?.prompt;
      tokens += typeof text === 'string' ? mostTokensIn(template(text, vars)) : 0;
    }
    for (const k of a.input_keys ?? []) {
      const key = template(k, vars);
      const v = await valueOf(key);
      tokens += mostTokensIn(key) + RECORD_HEADING_TOKENS + (v === undefined ? 0 : mostTokensIn(typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? ''));
    }
    return tokens;
  };
  const vars = run.vars ?? {};
  const waiting = step.for_each ? (run.steps[step.id]?.branches ?? []).filter(b => b.state === 'pending') : [];
  let most = waiting.length ? 0 : await sizeWith(vars);
  for (const b of waiting) most = Math.max(most, await sizeWith({ ...vars, ...branchVars(step.for_each!, b) }));
  return WRAPPER_TOKENS + most;
}

/**
 * The admission of a paid step, written once for the engine's pass and a fan-out's later branches: its bound pinned
 * (pinCallBound), the run's own admission (admitAiStep), then its tree's record (treeAdmit). True when it waits.
 */
export async function admitPaid(deps: Deps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep): Promise<boolean> {
  await pinCallBound(deps, ownerGhii, run, step);
  const local = admitAiStep(run, step.id) === 'wait';
  return (await treeAdmit(deps.storage, ownerGhii, run, local ? step.id : undefined)).has(step.id);
}
