/**
 * @file src/services/workflow/internal/call-model.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which model a workflow's model call will really use, asked before the call is held against a cost cap.
 *   The planner that sends the call decides (ai/completion.ts prepareAiCall): the model the call names, else the
 *   provider of its AI role, else the paying account's own providers, settings and agent model, under the operator's
 *   lock and the owner's policy. The upper bound of a call (call-bound.ts, cost-guards.ts admitJudgeCall) was priced
 *   for the holder's chat model whatever the call asked, so a step with a role, or one done by a member with a dearer
 *   model, was held at another model's price and could pass a cap that is never to be passed.
 *
 *   When the planner refuses (no key, no budget now), no call goes out as planned either: the model named stands, a
 *   role alone gives none, and otherwise the payer's chat setting is the best answer there is.
 * @structure callModels · stepModels · repeatedStepModels · plannedStepModels · workflowCostView · boundUsd
 * @usage const models = await stepModels(deps, ownerGhii, run, step);
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- plannedStepModels and workflowCostView: the price a save and a preflight show asks the planner
 *     too, for a step that names a role or a provider and no model (security review portion 39, lead of unit u002).
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39, F-bccf7dcdc2, F-5a01849b73).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import { prepareAiCall } from '../../ai/completion.js';
import { OWNER_CALLER, type AiCallerContext } from '../../ai/caller-context.js';
import { logger } from '../../../utils/logger.js';
import { workflowAiCaller } from './ai-caller.js';
import { doerOwnerOf } from './team-doer.js';
import { costViewOf, ownerChatModel, plannedAsk, priceOfTokens, type CostView, type PlannedModels } from './cost-estimate.js';
import { paidSteps, paidRepetitions } from './cost-paid.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** The models a call may be answered by: the one it goes to, then the ones it may fall back to. Empty when nothing says. */
export async function callModels(
  deps: Deps, payerGhii: string, who: AiCallerContext, ask: { model?: string; provider?: string; role?: string; appId?: string } = {},
): Promise<string[]> {
  try {
    const plan = await prepareAiCall(deps.storage, deps.config, payerGhii, {
      caller: who.caller, ...(who.agent ? { agent: who.agent } : {}), ...(who.verifiedApp ? { verifiedApp: who.verifiedApp } : {}),
      ...(ask.model ? { model: ask.model } : {}), ...(ask.provider ? { provider: ask.provider } : {}),
      ...(ask.role ? { role: ask.role } : {}), ...(ask.appId ? { appId: ask.appId } : {}),
    });
    return [...new Set([plan.model, ...(plan.allowFallback ? plan.candidates.map(c => c.model) : [])])];
  } catch (err) {
    logger.debug('workflow cost: the call could not be planned; its model is read from the settings', { error: String(err) });
    if (ask.model) return [ask.model];
    const own = ask.role ? undefined : await ownerChatModel(deps.storage, deps.config, payerGhii);
    return own ? [own] : [];
  }
}

/** Who pays for the model calls of ai step `step`, and as whom they go out: the same answer as engine-ai-step.ts gives the call. */
async function callPayer(deps: Deps, ownerGhii: string, run: Pick<WorkflowRun, 'aiCaller' | 'defSnapshot'>, step: WorkflowStep): Promise<{ payerGhii: string; who: AiCallerContext }> {
  if (!run.defSnapshot.scope) return { payerGhii: ownerGhii, who: await workflowAiCaller(deps.storage, run) };
  const doer = doerOwnerOf(run, step);
  return { payerGhii: doer ? `${doer}@${deps.config.nodeId}` : ownerGhii, who: { ...OWNER_CALLER } };
}

/**
 * The model each ai step of a paid repetition would use in a run starting now. A run's estimate then reads only past
 * runs on that model (run-cost.ts pinCostEstimates). Undefined for a workflow with no paid repetition, whose
 * estimates are read as before.
 */
export async function repeatedStepModels(deps: Deps, ownerGhii: string, run: Pick<WorkflowRun, 'aiCaller' | 'defSnapshot' | 'workflowId'>): Promise<Record<string, string> | undefined> {
  const def = run.defSnapshot;
  const paid = paidSteps(def).filter(p => p.repeated && p.ai);
  if (!paidRepetitions(def, paidSteps(def)).length || !paid.length) return undefined;
  const out: Record<string, string> = {};
  for (const p of paid) {
    const step = def.steps.find(s => s.id === p.id);
    out[p.id] = step ? (await stepModels(deps, ownerGhii, run, step))[0] ?? '' : '';
  }
  return out;
}

/** The models the call of ai step `step` may be answered by, asked as engine-ai-step.ts makes the call. */
export async function stepModels(deps: Deps, ownerGhii: string, run: Pick<WorkflowRun, 'aiCaller' | 'defSnapshot' | 'workflowId'>, step: WorkflowStep): Promise<string[]> {
  const a = step.action?.kind === 'ai' ? step.action : undefined;
  const { payerGhii, who } = await callPayer(deps, ownerGhii, run, step);
  return callModels(deps, payerGhii, who, { model: a?.model, provider: a?.provider, role: a?.role, appId: `workflow:${run.workflowId}` });
}

/**
 * The model of each step of a definition that names a role or a provider and no model, before there is a run: asked of
 * the planner as the holder's own call, each role and provider once.
 */
export async function plannedStepModels(deps: Deps, holderGhii: string, def: { steps: WorkflowStep[] }): Promise<PlannedModels> {
  const asked = new Map<string, string | undefined>();
  const out: PlannedModels = {};
  for (const step of def.steps) {
    const ask = plannedAsk(step);
    if (!ask) continue;
    const name = JSON.stringify([ask.role ?? null, ask.provider ?? null]);
    if (!asked.has(name)) asked.set(name, (await callModels(deps, holderGhii, { ...OWNER_CALLER }, ask))[0]);
    out[step.id] = asked.get(name);
  }
  return out;
}

/** The price a save and a preflight show (cost-estimate.ts costViewOf), each step's by the model its call goes to. */
export async function workflowCostView(
  deps: Deps, holderGhii: string, def: Parameters<typeof costViewOf>[2], resolved: Parameters<typeof costViewOf>[3], past: WorkflowRun[],
): Promise<CostView | null> {
  if (!paidRepetitions(def, paidSteps(def, resolved ?? [])).length) return null;
  return costViewOf(deps, holderGhii, def, resolved, past, await plannedStepModels(deps, holderGhii, def));
}

/**
 * The most one call can cost on the dearest of `models`, for a prompt of at most `promptTokens` tokens and an answer of
 * at most `answerTokens`. Null when one of them has no price: such a call has no bound, and goes alone.
 */
export function boundUsd(models: string[], provider: string | undefined, promptTokens: number, answerTokens: number): number | null {
  let most: number | null = null;
  for (const m of models) {
    const one = priceOfTokens(m, provider, promptTokens, answerTokens);
    if (one === null) return null;
    most = Math.max(most ?? 0, one);
  }
  return most;
}
