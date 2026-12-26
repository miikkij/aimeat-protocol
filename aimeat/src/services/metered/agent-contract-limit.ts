/**
 * @file src/services/metered/agent-contract-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The daily purchase limit of an agent, asked of the contracts it uses (decision of
 *   2026-12-22; the limit itself is commerce/agent-purchase-limit.ts, which counts every purchase).
 *
 *   1. The owner set a limit for the agent: every call of the agent that costs money counts against it,
 *      under any contract of the owner, and a call past it is refused.
 *   2. No limit, and the agent accepted the contract itself: it spends no money, as at a checkout. It is
 *      refused already when it accepts, so it holds no contract it cannot use; a contract accepted before
 *      this rule is refused at its next call, with the same words.
 *   3. No limit, and the owner accepted the contract in person: accepting it was the permission, and the
 *      agent uses it within the cap the owner set.
 *
 *   The owner's own calls, a hosted app's (it has a ceiling of its own), a contract paced in morsels and a
 *   call inside a period or block paid for earlier are not asked. A forwarded call of a member account is
 *   held to the room its person's own server sends with it (federation/member-act/money.ts).
 * @structure agentAcceptRefusal · reserveAgentCall → { refusal } | { release }
 * @usage
 *   const no = await agentAcceptRefusal(deps, { consumerGaii, unit, currency, charge }); if (no) return no;
 *   const held = await reserveAgentCall(deps, { caller, roles, ent, charge }); if (held.refusal) ...
 * @version-history
 *   2026-12-23 — Ordered work that arrives is held to the limit it was ordered under (F-8d8224d48c).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, F-987ece5bd2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { agentPurchaseRefusal, releaseAgentPurchase, reserveAgentPurchase, type Spend } from '../../commerce/agent-purchase-limit.js';
import { ownerGhiiOf, parseGAII } from '../../utils/gaii.js';
import { agentSessionCaller } from '../caller-context.js';
import { isForwardedCall } from '../federation/member-act/money.js';
import type { EntitlementUnit, MeteredEntitlement } from './internal/entitlement-types.js';

type Deps = { storage: Storage; config: AimeatConfig };
export interface LimitRefusal { status: number; code: string; message: string }

/** The agent as a caller where only its identity is held: no scopes, because the limit asks only who it is. */
const asAgent = (gaii: string, { storage, config }: Deps) => agentSessionCaller(gaii, '', [], config.nodeId, storage).auth;

/** The refusal of an agent with no limit under a contract of its own: both ways its owner has, with the address. */
const ownContract = (e: { statusCode: number; code: string; message: string }, act = 'accept this contract'): LimitRefusal => ({
  status: e.statusCode, code: e.code,
  message: `${e.message} The owner can also ${act} themselves, signed in: then the agent uses it within the cap they set.`,
});

/**
 * May this principal accept a contract that costs money, or a change that lets one cost more (`act` names it in
 * the refusal)? Null when it may, or when it is no agent.
 */
export async function agentAcceptRefusal(
  { storage, config }: Deps, a: { consumerGaii: string; unit: EntitlementUnit; currency: string | null; charge: number; act?: string },
): Promise<LimitRefusal | null> {
  if (a.unit !== 'money' || a.charge <= 0 || !parseGAII(a.consumerGaii) || isForwardedCall(a.consumerGaii)) return null;
  const refusal = await agentPurchaseRefusal(storage, config,
    { buyerGhii: ownerGhiiOf(a.consumerGaii), currency: a.currency ?? 'EUR', total: a.charge }, asAgent(a.consumerGaii, { storage, config }));
  // Only whether there is a limit. How much of today's is left is asked when a call spends it.
  return refusal?.code === 'PURCHASE_LIMIT_NOT_SET' ? ownContract(refusal, a.act) : null;
}

/**
 * Count one call's charge against the agent's day, in the one step that checks it, or refuse it. `release`
 * gives the amount back when the money does.
 */
export async function reserveAgentCall(
  { storage, config }: Deps, a: { caller: string; roles?: string[] | null; ent: MeteredEntitlement; charge: number; orderedAt?: string },
): Promise<{ refusal: LimitRefusal } | { refusal: null; release: () => Promise<void> }> {
  const none = { refusal: null, release: async () => {} };
  if (a.ent.unit !== 'money' || a.charge <= 0 || isForwardedCall(a.caller)) return none;
  // Work the provider delivers settles the agent's contract with no session of the agent, so its identity says it.
  const agent = a.roles ? { sub: a.caller, roles: a.roles } : parseGAII(a.caller) ? asAgent(a.caller, { storage, config }) : null;
  // Ordered work was bought when it was ordered, by the agent that had the name then.
  const spend: Spend = { buyerGhii: ownerGhiiOf(a.caller), currency: a.ent.currency ?? 'EUR', total: a.charge, ...(a.orderedAt ? { boughtAt: a.orderedAt } : {}) };
  const refusal = await reserveAgentPurchase(storage, config, spend, agent);
  if (!refusal) return { refusal: null, release: () => releaseAgentPurchase(storage, spend, agent) };
  if (refusal.code !== 'PURCHASE_LIMIT_NOT_SET') return { refusal: { status: refusal.statusCode, code: refusal.code, message: refusal.message } };
  // Nothing was counted where no limit is set, so nothing is given back there.
  return parseGAII(a.ent.consumerGaii) ? { refusal: ownContract(refusal) } : none;
}
