/**
 * @file src/services/ai/call-models.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The models of one AI call of this node, for the read of its content (ai-record/models-of-call.ts).
 *   The plan is prepareAiCall with the options the call itself is made with, so a rule of the content is
 *   asked about the models that will really answer: the owner's routing, the role, the app's and the agent's
 *   rules and the node's defaults are all in it.
 * @structure AiCallModels · planOfAiCall() · modelsOfAiCall()
 * @usage
 *   const call = { model, provider, role, appId, ...who };
 *   const models = modelsOfAiCall(storage, config, payer, call);
 *   const [rec] = await readAiRecords(deps, reader, payer, keys, { capability: 'text', models });
 *   await completeForOwner(storage, config, payer, { ...call, prompt, models });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 89).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { modelsOfCall, type ModelPlan, type ModelsOfCall } from '../ai-record/models-of-call.js';
import { prepareAiCall, type PrepareAiCallOptions } from './completion.js';

/** What decides the models of a call: the options of the call, without its content. */
export type AiCallModels = Pick<PrepareAiCallOptions,
  'op' | 'model' | 'modelRole' | 'appId' | 'hasImages' | 'agent' | 'capability' | 'caller' | 'verifiedApp' | 'provider' | 'fallback' | 'requires' | 'role'>;

/** One call as a plan of modelsOfCall(), for content that goes to more than one call. */
export function planOfAiCall(storage: Storage, config: AimeatConfig, payer: string, call: AiCallModels): ModelPlan {
  const { op, model, modelRole, appId, hasImages, agent, capability, caller, verifiedApp, provider, fallback, requires, role } = call;
  const opts = { op, model, modelRole, appId, hasImages, agent, capability, caller, verifiedApp, provider, fallback, requires, role };
  return models => prepareAiCall(storage, config, payer, { ...opts, models });
}

/** The models of one text, picture, transcription or embedding call that `payer` pays for. */
export function modelsOfAiCall(storage: Storage, config: AimeatConfig, payer: string, call: AiCallModels): ModelsOfCall {
  return modelsOfCall(planOfAiCall(storage, config, payer, call));
}
