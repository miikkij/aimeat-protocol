/**
 * @file src/services/workflow/internal/cost-estimate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The price a workflow with a paid loop or fan-out shows before it runs: on the save's answer and
 *   on the preflight (workflow pipelines plan, landing L4b; decision 2026-12-08 "Maksullisten silmukoiden ja
 *   haarojen kulusuojat"). It never invents a number: where nothing gives one, the field is null and `note`
 *   says why.
 *
 *   ONE CALL'S ESTIMATE, strongest first:
 *   1. past runs: the most one attempt of the ai step cost in the workflow's last ten finished runs that ran
 *      it with the same action, as a run's own estimate is read (run-cost.ts pastCallUsd);
 *   2. the model's price: the model the step names, else its role's or provider's, else the owner's chat model, priced by
 *      the node's model catalogue or its price table (services/ai-catalog/price.ts), for a token count read from the prompt:
 *      about four characters a token, and ANSWER_TOKENS for the answer. The records an ai step reads
 *      (prompt_key, input_keys) are not counted, and `note` says so. A judge call of an `llm` leaf counts
 *      its question and the most content the judge is sent (JUDGE_CONTENT_CHARS);
 *   3. none: the field is null.
 *   An image or a transcription step has no token price, so only its past runs give one.
 *
 *   WHAT IS SHOWN. `per_round_usd`: one round of every paid repetition, one attempt each, its branches
 *   included. `worst_case_usd`: every paid step of the run, every round, branch and attempt at its maximum.
 *   `rounds_covered_by_cap`: how many such rounds maxCostUsd pays for. `basis`: past-runs when every call
 *   has a past run, model-price when one rests on a price, none when one has neither (then the sums are null).
 * @structure ANSWER_TOKENS · JUDGE_CONTENT_CHARS · CostView · TasksView · costViewOf(deps, holderGhii, def,
 *   resolved, past, planned) · tasksViewOf(def) · priceOfCall(model, provider, promptChars, answerTokens) ·
 *   PlannedModels · plannedAsk(step) · firstCallUnbounded(def, paid, planned, chatModel)
 * @usage const cost = await workflowCostView({ storage, config }, ownerGhii, def, resolved, past);   // call-model.ts
 * @version-history
 *   v1.4.0 -- 2026-12-23 -- A step that names a role or a provider and no model is priced, and noted, by the model its call
 *     goes to; it was the holder's chat model. A function step always gets the note of a first call with no upper bound
 *     (firstCallUnbounded, which subflow-validation.ts asks too). The confirmed structure is unchanged (security review
 *     portion 39, lead of unit u002).
 *   v1.3.0 -- 2026-12-23 -- priceOfTokens and mostTokensIn: an upper bound counts a token a UTF-8 byte, while the figure
 *     shown stays the average of four characters a token (F-5a01849b73). repeatedStepModels moved to call-model.ts,
 *     which asks the call's own planner for the model (F-bccf7dcdc2; security review portion 39).
 *   v1.2.0 -- 2026-12-08 -- Security review of L4b: in a paid repetition a past run counts only on the model the
 *     step would ask for (F1; repeatedStepModels for a run's start), and the structure names the model as it
 *     resolves and the judge model (F3); ownerChatModel is exported for the judge's hold (F2).
 *   v1.1.0 -- 2026-12-08 -- The confirmation to send names the structure it holds for (cost-paid.ts structureOf).
 *   v1.0.0 -- 2026-12-08 -- Initial (workflow pipelines plan, landing L4b).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { ResolvedStepSignals, WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import type { WorkflowLoop } from '../../../models/workflow-loop.js';
import { catalogModels } from '../../ai-catalog/store.js';
import { priceUsd } from '../../ai-catalog/llm-pricing.js';
import { resolveModelFor } from '../../ai/model-defaults.js';
import { modelsLocked } from '../../ai/node-model-rules.js';
import { capUsd, pastCallUsd } from '../run-cost.js';
import { logger } from '../../../utils/logger.js';
import { paidSteps, paidRepetitions, maxPaidCalls, needsConfirmation, maxAgentTasks, callsPerExecution, structureOf, type PaidStep, type PaidRepetition } from './cost-paid.js';

/** The answer tokens a model-price estimate assumes for one ai step call. */
export const ANSWER_TOKENS = 1000;
/** The most content characters the llm judge sends with its question (eval-context.ts makeLlmJudge). */
export const JUDGE_CONTENT_CHARS = 20_000;
/** The answer tokens a judge call is assumed to take: a short JSON verdict. */
export const JUDGE_ANSWER_TOKENS = 200;

/**
 * Said with the price of a definition one of whose models has no price, or no output limit in the catalogue, on this
 * node: a call with no known price holds its upper bound (call-bound.ts), and only such a model goes alone, so its first
 * call may pass the cap. outputLimitOf answers the catalogue's limit; undefined when it names none.
 */
export function outputLimitOf(model: string | undefined): number | undefined {
  const id = (model ?? '').toLowerCase();
  const out = catalogModels().find(m => m.id.toLowerCase() === id)?.limits?.output;
  return typeof out === 'number' && out > 0 ? out : undefined;
}
export const NO_PRICE_NOTE = 'This model has no price or no output limit on this node, so the first call may pass the cap by its own cost.';

export type CostBasis = 'past-runs' | 'model-price' | 'none';

/** One paid step's estimate per execution (its model call and its judge calls), and where it came from. */
export interface PaidStepCost {
  step: string; per_call_usd: number | null; basis: CostBasis; calls_per_run: number; in_repetition: boolean;
}

/** The price of a workflow with a paid repetition, as the save and the preflight answer it. */
export interface CostView {
  per_round_usd: number | null;
  worst_case_usd: number | null;
  rounds_covered_by_cap: number | null;
  basis: CostBasis;
  note: string;
  cap_usd: number | null;
  /** The most paid calls one run may make (model calls and judge calls). */
  max_paid_calls: number;
  repetitions: PaidRepetition[];
  paid_steps: PaidStepCost[];
  /** What a definition sends as cost_confirmation, when one of its paid steps may run more than 20 times. */
  confirmation_needed: boolean;
  confirmation?: { worst_case_usd: number | null; max_paid_calls?: number; structure: string };
}

/** The agent work a repeated agent step may give in one run. */
export interface TasksView { max_per_run: number }

type DefLite = { id?: string; steps: WorkflowStep[]; loops?: WorkflowLoop[]; maxCostUsd?: number | null };

/** An amount kept to a millionth of a dollar. */
const micro = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * What one call of a model costs for this many prompt characters and answer tokens: the catalogue's price
 * for the model (of the provider type named, else of any type that lists it), else the node's price table.
 * Null when neither prices it.
 */
export function priceOfCall(model: string, provider: string | undefined, promptChars: number, answerTokens: number): number | null {
  return priceOfTokens(model, provider, Math.ceil(promptChars / 4), answerTokens);
}

/**
 * The most tokens a model can count in this text: one a UTF-8 byte. Four characters a token is an average of English
 * text; Chinese, Japanese, emoji or dense symbols come near a token a character or more, so a bound counts bytes.
 */
export const mostTokensIn = (text: string): number => Buffer.byteLength(text, 'utf8');

/** What one call of a model costs for these prompt and answer tokens, or null when nothing prices it. */
export function priceOfTokens(model: string, provider: string | undefined, promptTokens: number, answerTokens: number): number | null {
  const id = model.toLowerCase();
  const all = catalogModels();
  const hit = all.find(m => m.id.toLowerCase() === id && (!provider || m.type === provider)) ?? all.find(m => m.id.toLowerCase() === id);
  const p = hit?.price;
  if (p && (typeof p.inPerMtok === 'number' || typeof p.outPerMtok === 'number')) {
    return micro((promptTokens * (p.inPerMtok ?? 0) + answerTokens * (p.outPerMtok ?? 0)) / 1e6);
  }
  const table = priceUsd({ model, provider: provider ?? '', promptTokens, completionTokens: answerTokens });
  return typeof table.costUsd === 'number' ? table.costUsd : null;
}

/** The owner's chat model, as a call with no model of its own would ask for it, or undefined. */
export async function ownerChatModel(storage: Storage, config: AimeatConfig, holderGhii: string): Promise<string | undefined> {
  // A settings read that fails leaves the price to past runs or none; it is logged, never taken for "no settings" in silence.
  const rec = await storage.getMemory(holderGhii, 'openrouter.settings').catch((err: unknown) => {
    logger.warn('workflow cost: the owner\'s AI settings could not be read for the price estimate', { error: String(err) });
    return null;
  });
  const prefs = modelsLocked(config) ? {} : (rec?.value as Record<string, unknown> | undefined) ?? {};
  return resolveModelFor(config, prefs, 'chat');
}

/**
 * The model each step that names a role or a provider and no model goes to, by step id: the call's own planner says it
 * (call-model.ts plannedStepModels). A step missing here has no known model, so no price rests on it.
 */
export type PlannedModels = Record<string, string | undefined>;

/** A text ai step whose model neither the step nor the holder's chat setting names: its role's or its provider's. */
export function plannedAsk(step: Pick<WorkflowStep, 'action'>): { role?: string; provider?: string } | null {
  const a = step.action;
  if (a?.kind !== 'ai' || a.model || (a.op ?? 'text') !== 'text' || !(a.role || a.provider)) return null;
  return { ...(a.role ? { role: a.role } : {}), ...(a.provider ? { provider: a.provider } : {}) };
}

/** The model a paid step's call is priced for: the one it names, its role's or provider's, else the holder's chat model. */
function pricedModel(step: WorkflowStep, planned: PlannedModels, chatModel: string | undefined): string | undefined {
  if (plannedAsk(step)) return planned[step.id];
  return (step.action?.kind === 'ai' ? step.action.model : undefined) ?? chatModel;
}

/** No price, or no output limit in the catalogue: a call on this model has no upper bound (call-bound.ts). */
const unbounded = (model: string | undefined, provider?: string): boolean =>
  !model || priceOfCall(model, provider, 1, 1) === null || outputLimitOf(model) === undefined;

/**
 * Whether the first call of one of these paid steps has no upper bound, so it may pass the cap by its own cost
 * (NO_PRICE_NOTE): a function step's never has one, and any other is judged by the model its call goes to.
 */
export function firstCallUnbounded(def: Pick<DefLite, 'steps'>, paid: Array<Pick<PaidStep, 'id' | 'llmLeaves'>>, planned: PlannedModels, chatModel: string | undefined): boolean {
  return paid.some(p => {
    if (p.llmLeaves > 0 && unbounded(chatModel)) return true;
    const step = def.steps.find(s => s.id === p.id);
    const a = step?.action;
    if (a?.kind === 'function') return true;
    return !!step && a?.kind === 'ai' && (a.op ?? 'text') === 'text' && unbounded(pricedModel(step, planned, chatModel), a.provider);
  });
}

/** One execution's estimate of a paid step: its model call and its judge calls, with the weakest basis among them. */
function executionCost(step: WorkflowStep, p: PaidStep, past: WorkflowRun[], planned: PlannedModels, chatModel: string | undefined, notes: Set<string>): { usd: number | null; basis: CostBasis } {
  let usd = 0;
  let basis: CostBasis = 'past-runs';
  if (p.ai) {
    const a = step.action?.kind === 'ai' ? step.action : undefined;
    // In a paid repetition a past run counts only on the model this run would ask for (security review of L4b, F1).
    const model = pricedModel(step, planned, chatModel);
    const seen = pastCallUsd(step, past, p.repeated ? model ?? '' : undefined);
    let call: number | null = seen > 0 ? seen : null;
    if (call === null && a && (a.op ?? 'text') === 'text') {
      call = model ? priceOfCall(model, a.provider, (a.prompt ?? '').length, a.reasoning?.max_tokens ?? ANSWER_TOKENS) : null;
      if (call !== null) {
        basis = 'model-price';
        if (a.prompt_key || a.input_keys?.length) notes.add(`step "${step.id}": the price counts the prompt text only, not the records it reads`);
      }
    }
    if (call === null) return { usd: null, basis: 'none' };
    usd += call;
  }
  if (p.llmLeaves > 0) {
    // A judge call: past runs keep no per-leaf cost, so the owner's chat model's price is the estimate.
    const judge = chatModel ? priceOfCall(chatModel, undefined, JUDGE_CONTENT_CHARS + 2000, JUDGE_ANSWER_TOKENS) : null;
    if (judge === null) return { usd: null, basis: 'none' };
    usd += judge * p.llmLeaves;
    basis = 'model-price';
  }
  return { usd: micro(usd), basis };
}

/**
 * The price of a definition with a paid repetition, or null when it has none (a workflow without a paid loop
 * or fan-out shows nothing new). `past` is the workflow's runs, newest first; `holderGhii` is the account
 * whose AI the run spends (its chat model prices a step that names none). `planned` holds the models of the steps
 * that name a role or a provider: call-model.ts workflowCostView asks for them and calls this, and is what a
 * save and a preflight use.
 */
export async function costViewOf(
  deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, def: DefLite,
  resolved: Array<Pick<ResolvedStepSignals, 'stepId' | 'success_signal' | 'required_to_function' | 'when'>> | undefined, past: WorkflowRun[],
  planned: PlannedModels = {},
): Promise<CostView | null> {
  const paid = paidSteps(def, resolved ?? []);
  const repetitions = paidRepetitions(def, paid);
  if (!repetitions.length) return null;
  const chatModel = paid.some(p => p.llmLeaves > 0 || (p.ai && !(def.steps.find(s => s.id === p.id)?.action as { model?: string } | undefined)?.model))
    ? await ownerChatModel(deps.storage, deps.config, holderGhii) : undefined;
  const notes = new Set<string>();
  const rows: PaidStepCost[] = [];
  let perRound = 0; let worst = 0; let missing = false; let priced = false;
  for (const p of paid) {
    const step = def.steps.find(s => s.id === p.id)!;
    const e = executionCost(step, p, past, planned, chatModel, notes);
    const calls = callsPerExecution(p) * p.rounds * p.branches * p.attempts;
    rows.push({ step: p.id, per_call_usd: e.usd, basis: e.basis, calls_per_run: calls, in_repetition: p.repeated });
    if (e.usd === null) { missing = true; continue; }
    if (e.basis === 'model-price') priced = true;
    worst += e.usd * p.rounds * p.branches * p.attempts;
    if (p.repeated) perRound += e.usd * p.branches;
  }
  const cap = capUsd(def);
  const basis: CostBasis = missing ? 'none' : priced ? 'model-price' : 'past-runs';
  const per = missing ? null : micro(perRound);
  const worstUsd = missing ? null : micro(worst);
  const N = maxPaidCalls(paid);
  const confirm = needsConfirmation(paid).length > 0;
  const lacking = rows.filter(r => r.per_call_usd === null).map(r => `"${r.step}"`);
  // Priced, and a first call still cannot be held at an upper bound (call-bound.ts).
  if (!missing && firstCallUnbounded(def, paid, planned, chatModel)) notes.add(NO_PRICE_NOTE);
  const note = [
    missing
      ? `No estimate: nothing gives a price for ${lacking.join(', ')} (no finished run of this workflow ran it, and the node has no price for its model). A run may make up to ${N} paid calls; maxCostUsd stops it at the cap. ${NO_PRICE_NOTE}`
      : basis === 'past-runs' ? 'Estimated from the most one call cost in the last ten finished runs.'
        : `Estimated from the model's price: about four characters a token and ${ANSWER_TOKENS} answer tokens per ai call; a judge call counts its question and up to ${JUDGE_CONTENT_CHARS} characters of content.`,
    ...notes,
  ].join(' ');
  return {
    per_round_usd: per, worst_case_usd: worstUsd,
    rounds_covered_by_cap: cap !== null && per !== null && per > 0 ? Math.floor(cap / per) : null,
    basis, note, cap_usd: cap, max_paid_calls: N, repetitions, paid_steps: rows,
    confirmation_needed: confirm,
    ...(confirm ? { confirmation: { worst_case_usd: worstUsd, ...(worstUsd === null ? { max_paid_calls: N } : {}), structure: structureOf(def, paid, chatModel) } } : {}),
  };
}

/** The agent tasks a run may dispatch for its repeated agent steps, or null when none repeats. */
export function tasksViewOf(def: DefLite): TasksView | null {
  const n = maxAgentTasks(def);
  return n > 0 ? { max_per_run: n } : null;
}
