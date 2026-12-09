/**
 * @file src/services/workflow/call-bound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The most one model call can cost, for a call whose real price is not known yet, in a run whose cap is
 *   never to be passed: a run of a paid loop or fan-out (cost-guards decision 2026-12-08), and a run in a tree of
 *   sub-workflows with a cap at its root (tree-ledger.ts). Security review of landing L5, the last open limit.
 *
 *   THE BOUND. An ai step's first call, before any call of it has answered in this run or a past one, holds an upper
 *   bound instead of a share of the room: its prompt (the text, or the record prompt_key names) and the records its
 *   input_keys name, each counted at four characters a token and rounded up, plus the most output tokens the call may
 *   produce, priced at the model's catalogue price (cost-estimate.ts priceOfCall). The output limit is made real: the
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
 *   v1.0.0 -- 2026-12-09 -- Initial (security review of landing L5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowRun, WorkflowStep } from '../../models/workflow-schemas.js';
import { admitAiStep, runCapUsd } from './run-cost.js';
import { paidSteps, paidRepetitions } from './cost-paid.js';
import { priceOfCall, ownerChatModel, outputLimitOf } from './cost-estimate.js';
import { treeAdmit, rootOf } from './tree-ledger.js';
import { buildEvalCtx } from './eval-context.js';
import { template } from './engine-util.js';
import { JSON_RETRIES } from './engine-ai-step.js';

/** Characters a call adds around the step's own prompt and records (the record headings and the input note). */
const WRAPPER_CHARS = 600;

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
  const model = a.model ?? await ownerChatModel(deps.storage, deps.config, ownerGhii);
  const limit = callMaxTokens(model);
  // No catalogue output limit: no cap is sent and no bound is held, as for a model with no price.
  if (!model || limit === undefined) { delete rs.boundTokens; delete rs.upperBoundUsd; return; }
  const tokens = limit;
  rs.boundTokens = tokens;
  if (amount(rs.estimateUsd) > 0 || amount(rs.attemptMaxUsd) > 0) return;
  const ctx = buildEvalCtx(deps.storage, deps.config, ownerGhii, run);
  const textOf = (v: unknown): number => (typeof v === 'string' ? v.length : v && typeof v === 'object' && typeof (v as { prompt?: unknown }).prompt === 'string' ? ((v as { prompt: string }).prompt).length : JSON.stringify(v ?? null).length);
  let chars = WRAPPER_CHARS;
  if (a.prompt) chars += template(a.prompt, run.vars ?? {}).length;
  if (a.prompt_key) chars += textOf((await ctx.read(template(a.prompt_key, run.vars ?? {})))?.value);
  for (const k of a.input_keys ?? []) chars += JSON.stringify((await ctx.read(template(k, run.vars ?? {})))?.value ?? null).length + k.length + 8;
  const one = priceOfCall(model, a.provider, chars, tokens);
  if (one === null) { delete rs.upperBoundUsd; return; }
  rs.upperBoundUsd = Math.round(one * (a.json ? 1 + JSON_RETRIES : 1) * 1e9) / 1e9;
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
