/**
 * @file src/services/ai-functions/internal/pay.ts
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
 * @structure PayContext · PayChoice · payContextFor · assertDataOwnerPolicy · refsOfRun
 * @version-history
 *   2026-12-29 — A refusal about the payer's money says no amount to another caller.
 *   v1.3.0 — 2026-12-22 — A workflow or extension in the owner's name is paid by the owner, whatever
 *     `payers` says; a refusal of a closed function names no model (security review portion 33,
 *     F-be45e47a3d and F-21358b9461).
 *   v1.2.0 — 2026-12-22 — The data owner's policy judges the type of the payer's provider that answers.
 *     It read the provider's id as a type and also accepted the model's name as OpenRouter's, so data
 *     went to an address the policy does not allow (security review portion 31, C4).
 *   v1.1.0 — 2026-12-13 — A sold function (payers buyer) runs on its author's AI, as owner and node do,
 *     and refuses pay "me" from outside the owner's side with FUNCTION_SOLD (phase 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AiCallerContext } from '../../ai/caller-context.js';
import { loadPolicyDecision } from '../../ai/policy-gate.js';
import { isAllowed, parseModelRef, refOf } from '../../ai/policy.js';
import { providersForOwner } from '../../ai/provider-store.js';
import { prepareAiCall } from '../../ai/completion.js';
import { isPayersMoneyCode } from '../../ai/ai-fix-words.js';
import { AiCompletionError } from '../../ai-record/errors.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { closedError, FunctionRunError, payersMoneyError } from '../../ai-functions-record/run-error.js';
import type { AiFunctionDefinition } from '../../ai-functions-record/definition.js';
import { ownerRunsBody, type Payer } from '../../ai-functions-record/contract.js';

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
  const asked: Payer = choice.payMyself ? 'caller' : def.payers.default;
  // A workflow or an extension that runs in the owner's name makes its model calls on the owner's AI,
  // so the owner pays whatever `payers` or the caller says: the caller's model policy, the quota and
  // the trace follow who really pays.
  const payerKind: Payer = asked === 'caller' && ownerRunsBody(def) ? 'owner' : asked;
  // On someone else's AI a caller picks only a model its author offered (adjustable, above); at Open
  // the free pick is on the caller's own AI, so it takes pay "me" (secreview phase 3, finding 3).
  if (choice.model && asked !== 'caller' && !ownersSide && level === 'open') {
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
  if (!model) {
    throw new FunctionRunError('DATA_OWNER_POLICY', 409,
      `${ref} runs on its payer's AI, and your AI settings allow only the models on your list. The function does not name its model, so the node cannot tell before the call whether your data would go to a model you allow.`);
  }
  if (!(await refsOfRun(deps, ref, pay, model)).every(r => isAllowed(loaded.decision, r))) {
    // A closed function does not name its model to a caller outside its owner's side, in a refusal either.
    throw new FunctionRunError('DATA_OWNER_POLICY', 409, pay.reveal
      ? `${ref} runs on ${model}, which your AI settings do not allow for your data.`
      : `${ref} runs on a model that your AI settings do not allow for your data. It is a closed function, so the model is not named here.`);
  }
}

/**
 * The references this run may send the data to, `<provider type>:<model id>`, as the policy gate names
 * them (ai/policy-gate.ts). The type is the one of the payer's provider that answers, never the
 * provider's id and never assumed to be OpenRouter: a provider of the payer's own at another address may
 * use any model name (security review portion 31, C4). A pinned provider answers alone, so it is one
 * reference; a model with no provider is planned as the payer's call, and every provider that may answer
 * counts. A pinned provider the payer does not have answers nothing: the run refuses it by its own code.
 */
async function refsOfRun(deps: { storage: Storage; config: AimeatConfig }, ref: string, pay: PayContext, model: string): Promise<string[]> {
  if (pay.provider) {
    const { owner, node } = await providersForOwner(deps.storage, deps.config, pay.payer);
    // By id, then by type, the payer's own first: the order the planner reads a named provider in.
    const p = [...owner, ...node].find(x => x.id === pay.provider) ?? [...owner, ...node].find(x => x.type === pay.provider);
    return p ? [refOf(p.type, parseModelRef(model).id)] : [];
  }
  try {
    const plan = await prepareAiCall(deps.storage, deps.config, pay.payer, {
      model, ...(pay.agent ? { agent: pay.agent } : {}), ...(pay.appId ? { appId: pay.appId } : {}), ...pay.ai,
    });
    return plan.candidates.map(c => refOf(c.provider.type, parseModelRef(c.model).id));
  } catch (err) {
    if (err instanceof AiCompletionError && !pay.reveal) throw closedError(ref, err);
    if (err instanceof AiCompletionError && isPayersMoneyCode(err.code)) throw payersMoneyError(ref, err);
    if (err instanceof AiCompletionError) throw new FunctionRunError(err.code, err.status, err.message, err.details);
    throw err;
  }
}
