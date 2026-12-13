/**
 * @file src/services/ai-functions/pay.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose AI a run of an AI function uses, which model, and whether the data owner's own
 *   limits allow it (spec sections 9 to 12).
 *
 *   WHO PAYS. The author declares the payers and the default; the caller does not change it, except
 *   to pay itself at level Open or Adjustable (`pay: 'me'` on the call). The owner as payer runs on the
 *   owner's AI and settings, counted per app under the function's id (`aifn:<owner>/<name>`); the node as payer is an operator-owned
 *   function (the node's own pack) paid by that operator account, as the node's own help report is.
 *
 *   WHICH MODEL. A pinned provider and model (ai.provider, ai.model) is tried alone, so a closed
 *   function falls back only to its own choice. The caller picks a model only at Open (any) or
 *   Adjustable (from openness.models); at Closed a pick is refused.
 *
 *   THE DATA OWNER'S LIMITS ALWAYS HOLD (section 11). The input is the caller's data: when someone else
 *   pays, the caller's own model policy is asked of the model before anything is sent. A caller whose
 *   policy names a list gets a pinned model on that list, or a refusal: a model the payer's settings
 *   would choose cannot be checked before the call.
 * @structure PayContext · PayChoice · payContextFor · assertDataOwnerPolicy
 * @version-history
 *   v1.1.0 — 2026-12-13 — A sold function (payers buyer) runs on its author's AI, as owner and node do,
 *     and refuses pay "me" from outside the owner's side with FUNCTION_SOLD (phase 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AiCallerContext } from '../ai/caller-context.js';
import { loadPolicyDecision } from '../ai/policy-gate.js';
import { isAllowed, refOf } from '../ai/policy.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { FunctionRunError } from './run-error.js';
import type { AiFunctionDefinition } from './definition.js';
import type { Payer } from './contract.js';

/** Whose AI a prompt runs on, and what the trace may keep of it. */
export interface PayContext {
  payer: string;
  agent?: string;
  ai: AiCallerContext;
  appId?: string;
  provider?: string;
  model?: string;
  /** A dry run keeps the messages in the trace: never for a caller of a closed function outside its owner's side. */
  reveal: boolean;
}

/** What the caller asks of the payment and the model on this call. */
export interface PayChoice { payMyself?: boolean; model?: string }

export interface PayDecision { pay: PayContext; payerKind: Payer }

/**
 * The payment context of one run. `callerPay` is the caller's own (its session's payer and agent, who
 * asks, its per-app counter); `ownersSide` says whether the caller is the function's own account side.
 */
export function payContextFor(
  def: AiFunctionDefinition, ref: string, rec: { ownerGhii: string },
  callerPay: { payer: string; agent?: string; ai: AiCallerContext; appId?: string },
  choice: PayChoice, ownersSide: boolean,
): PayDecision {
  const level = def.openness.level;
  if (choice.payMyself && level === 'closed') throw new FunctionRunError('OPENNESS_CLOSED', 403, `${ref} is closed: it runs on the payer its author set, and a caller cannot pay for it itself.`);
  if (choice.model) {
    if (level === 'closed' && !ownersSide) throw new FunctionRunError('OPENNESS_CLOSED', 403, `${ref} is closed: it runs on the model its author set.`);
    if (level === 'adjustable' && !ownersSide && !(def.openness.models ?? []).includes(choice.model)) {
      throw new FunctionRunError('MODEL_NOT_OFFERED', 400, `${ref} lets a caller pick from ${(def.openness.models ?? []).join(', ') || 'no model'}; ${choice.model} is not one of them.`);
    }
  }
  // A sold function's price is for the work its author made, not for the model call: paying on one's
  // own AI does not take the place of the purchase.
  if (choice.payMyself && def.payers.default === 'buyer' && !ownersSide) {
    throw new FunctionRunError('FUNCTION_SOLD', 403, `${ref} is sold per run: it runs on its author's AI under your contract, and pay "me" is not offered for it.`);
  }
  const payerKind: Payer = choice.payMyself ? 'caller' : def.payers.default;
  // On someone else's AI a caller picks only a model its author offered (adjustable, above); at Open
  // the free pick is on the caller's own AI, so it takes pay "me" (secreview phase 3, finding 3).
  if (choice.model && payerKind !== 'caller' && !ownersSide && level === 'open') {
    throw new FunctionRunError('MODEL_NOT_OFFERED', 400, `${ref} runs on its owner's AI, where a caller does not pick the model. Send pay: "me" with the model to run it on your own AI.`);
  }
  const pinned = def.ai.provider && def.ai.model ? { provider: def.ai.provider, model: def.ai.model } : {};
  const picked = choice.model ? { model: choice.model } : {};
  const reveal = ownersSide || level !== 'closed';
  if (payerKind === 'caller') {
    return { payerKind, pay: { ...callerPay, ...pinned, ...picked, reveal } };
  }
  // The owner or the node pays: the function owner's account, asking as its owner, counted per function.
  return {
    payerKind,
    // `ref` is the function's id, `aifn:<owner>/<name>`, so the owner's per-app counter names the function.
    pay: { payer: rec.ownerGhii, ai: { caller: 'owner' }, appId: ref, ...pinned, ...picked, reveal },
  };
}

/**
 * When someone other than the caller pays, the caller's own model policy decides whether its input
 * may go to the model: a policy with a list allows only a pinned model on that list.
 */
export async function assertDataOwnerPolicy(
  deps: { storage: Storage; config: AimeatConfig }, ref: string, def: AiFunctionDefinition,
  principal: string, ai: AiCallerContext, pay: PayContext,
): Promise<void> {
  const loaded = await loadPolicyDecision(deps.storage, deps.config, ownerGhiiOf(principal), {
    capability: 'text', caller: ai.caller, ...(ai.agent ? { agent: ai.agent } : {}), ...(ai.verifiedApp ? { verifiedApp: ai.verifiedApp } : {}),
  });
  if (loaded.decision.allowed === 'any') return;
  const model = pay.model;
  const provider = pay.provider ?? 'openrouter';
  if (!model) {
    throw new FunctionRunError('DATA_OWNER_POLICY', 409,
      `${ref} runs on its payer's AI, and your AI settings allow only the models on your list. The function does not name its model, so the node cannot tell before the call whether your data would go to a model you allow.`);
  }
  if (!isAllowed(loaded.decision, refOf(provider, model)) && !isAllowed(loaded.decision, refOf('openrouter', model))) {
    throw new FunctionRunError('DATA_OWNER_POLICY', 409, `${ref} runs on ${model}, which your AI settings do not allow for your data.`);
  }
}
