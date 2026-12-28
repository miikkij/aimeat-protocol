/**
 * @file src/services/decide/call-models.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The model one decision will ask, for the read of its content (ai-record/models-of-call.ts):
 *   the provider decideForOwner chooses for this caller, resolved with the same rule and the same choice
 *   (providers.ts selectProvider). A decision has one provider and no fallback.
 * @structure planOfDecision() · modelsOfDecision()
 * @usage
 *   const models = modelsOfDecision(storage, config, caller, { rule, provider });
 *   await readAiRecords(deps, reader, caller.gaii, keys, { capability: 'decide', models });
 *   await decideForOwner(storage, config, { ...caller, models }, { state, rule, provider });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 89).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { modelsOfCall, type ModelPlan, type ModelsOfCall } from '../ai-record/models-of-call.js';
import { agentNameOf } from '../ai/agent-keys.js';
import { decisionModelRef, selectProvider } from './providers.js';
import { ruleForCaller } from './rules.js';
import { ruleCallerKind, type DecideCaller, type DecideInput } from './service.js';

/** What names the provider of a decision: the owner's rule, or the call. */
type Asked = Pick<DecideInput, 'rule' | 'provider'>;

/** One decision as a plan of modelsOfCall(), for content that goes to a text call too. */
export function planOfDecision(storage: Storage, config: AimeatConfig, caller: DecideCaller, input: Asked): ModelPlan {
  return async (models) => {
    const rule = input.rule !== undefined ? await ruleForCaller(storage, caller.gaii, input.rule, ruleCallerKind(caller)) : null;
    const { provider } = await selectProvider(storage, config, {
      ownerGhii: caller.gaii, agent: agentNameOf(caller.principal, caller.gaii), named: rule?.provider ?? input.provider ?? null,
    });
    models.allows(decisionModelRef(provider));
  };
}

/** The model of one decision. */
export function modelsOfDecision(storage: Storage, config: AimeatConfig, caller: DecideCaller, input: Asked = {}): ModelsOfCall {
  return modelsOfCall(planOfDecision(storage, config, caller, input));
}
