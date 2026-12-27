/**
 * @file src/services/ai/provider-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The model rules on the tools a provider runs itself.
 *
 *   A chat call may carry tools the provider executes, `openrouter:<name>` on OpenRouter. Some of them
 *   call ANOTHER model: the one their parameters name, or the provider's default when they name none.
 *   The planner judged only the call's own model, so a list of allowed models was passed by such a
 *   tool. While a model rule is in force (the operator's allowed list or lock, the owner's or an
 *   agent's rules, an app's own list), every model a provider tool names must be allowed, and a tool
 *   that runs a model must name one. With no rule in force nothing is asked, and a tool of the
 *   caller's own (`type: function`) is never looked at.
 *
 *   The region needs no check here: OpenRouter holds a tool's own model call to the request's address
 *   (openrouter-region.ts), and its cost is in the answer's usage.
 * @structure assertProviderToolModels
 * @usage assertProviderToolModels(plan, body.tools);   // throws 403 AI_MODEL_NOT_ALLOWED
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import { AiCompletionError } from '../ai-record/errors.js';
import type { AiCallPlan } from './internal/call-plan.js';
import { parseModelRef, refOf } from './policy.js';

/** OpenRouter's tools that run a model of their own, and its default when the call names none. */
const RUNS_A_MODEL = new Set(['image_generation', 'fusion', 'advisor', 'subagent']);
/** A parameter that names a model or a list of them: `model`, `models`, `analysis_models`, `judge_model`. */
const MODEL_FIELD = /(^|_)models?$/i;
/** How deep a tool's parameters are read, far below where a schema of the provider goes. */
const MAX_DEPTH = 8;

/** Every model a tool's parameters name. */
function modelsNamed(value: unknown, depth = 0): string[] {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return [];
  const out: string[] = [];
  for (const [key, v] of Object.entries(value)) {
    if (MODEL_FIELD.test(key)) out.push(...(Array.isArray(v) ? v : [v]).filter((m): m is string => typeof m === 'string' && m.trim().length > 0));
    out.push(...modelsNamed(v, depth + 1));
  }
  return out;
}

/** Refuse a provider tool that would run a model the rules of this call do not allow. */
export function assertProviderToolModels(plan: Pick<AiCallPlan, 'modelRules' | 'candidates'>, tools: unknown): void {
  const rules = plan.modelRules;
  if (!rules || !Array.isArray(tools)) return;
  const types = [...new Set(plan.candidates.map(c => c.provider.type))];
  // Under the operator's lock with no list, the models allowed are the ones the node chose for the call.
  const allowed = rules.allowed === 'any' ? plan.candidates.map(c => refOf(c.provider.type, c.model)) : rules.allowed;
  const isAllowed = (model: string): boolean => {
    const { type, id } = parseModelRef(model);
    return (type ? [type] : types).some(t => allowed.some(r => r.trim().toLowerCase() === refOf(t, id).toLowerCase()));
  };
  for (const tool of tools as Array<{ type?: unknown } | null>) {
    const type = typeof tool?.type === 'string' ? tool.type.trim().toLowerCase() : '';
    if (!type.startsWith('openrouter:')) continue;
    const named = modelsNamed(tool);
    const wrong = named.find(m => !isAllowed(m));
    const unnamed = !named.length && RUNS_A_MODEL.has(type.slice('openrouter:'.length));
    if (!wrong && !unnamed) continue;
    throw new AiCompletionError('AI_MODEL_NOT_ALLOWED', 403,
      `The tool ${type} runs a model of its own, and ${wrong ? `${wrong} is not one your model rules allow` : 'it names none, so the provider would choose one'}. `
      + `Name an allowed model in the tool's parameters (${allowed.join(', ')}), or leave the tool out.`,
      { tool: type, ...(wrong ? { model: wrong } : {}), allowed });
  }
}
