/**
 * @file src/services/exchange/accept.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Accepting an EXCHANGE contract, and the one wire view of a contract, written once for
 *   POST /v1/exchange/entitlements and aimeat_exchange_accept (and the view for every contract list).
 *   The consumer chooses only the budget, the plan and the reference; the per-call terms are read from
 *   the provider's source (the offering, or the extension action), so a consumer can neither undercut the
 *   provider nor be charged terms they did not accept. The consumer is always the caller.
 *
 *   A raw extension action is found by the namespace rule (services/component/address.ts): a bare name
 *   finds the bare record, then the caller's own `<caller>/<name>`, then the one account holding the
 *   name, and the contract is keyed by the stored name, the name a settled call carries. The route
 *   read the exact key only, so since the owner namespaces (2026-10-25) a short name answered 404 on
 *   REST and worked on MCP (security review portion 17, coherence C4).
 * @structure contractView · acceptContract · AcceptInput · AcceptOutcome
 * @usage
 *   const out = await acceptContract({ storage, config }, { consumerGaii, owner, offeringId, capUnits, ... });
 *   if (!out.ok) → answer out.status with out.code and out.message; else contractView(config, out.entitlement)
 * @version-history
 *   v1.1.0 — 2026-12-22 — A contract view states `replaced_plan`: what the buyer had paid for under the plan
 *     the new one replaced (security review portion 36, F-56c366dc65). An agent with no daily purchase
 *     limit is refused a contract that costs money when it accepts (F-987ece5bd2).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange.ts (the acceptance and `view`) and mcp/exchange.ts
 *     (its copy of both), so the two surfaces mint by one rule and answer one view, `callers` included
 *     (security review portion 17, coherence C4, C6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { commerceFeePercent } from '../marketplace-fee.js';
import { percentFee } from '../../commerce/money.js';
import { createEntitlement, readContractForCall, type MeteredEntitlement } from '../metered/entitlements.js';
import { agentAcceptRefusal } from '../metered/agent-contract-limit.js';
import {
  resolveExtActionPricing, resolveOfferingPricing, getOffering, budgetFloorText, presentContractTerms,
} from './market.js';
import { teamAgentGate } from '../team/action-gate.js';
import { findExtension } from '../component/address.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** One contract as every surface shows it to its consumer. */
export function contractView(config: AimeatConfig, e: MeteredEntitlement) {
  const rakePct = e.rakePercent ?? commerceFeePercent(config);
  return {
    entitlement_id: e.entitlementId,
    consumer_gaii: e.consumerGaii,
    app_id: e.appId,
    provider: e.providerGhii,
    ext: e.ext,
    action: e.action,
    surface: e.surface ?? null,
    capability: e.capabilityLabel,
    // The money price and, beside it rather than inside it, the pacing every call is charged.
    ...presentContractTerms(config, e),
    pricing: e.pricing ?? { model: 'per_call' },
    rake_percent: rakePct,
    rake_per_call: percentFee(e.pricePerCall, rakePct),
    contract_ref: e.contractRef,
    escrow_party: e.escrowParty,
    state: e.state,
    // Accepting ANOTHER plan ends what was paid for under the one before it: what that was, so the buyer
    // reads it in the answer. Accepting the same plan again keeps it, and then this is absent.
    ...(e.droppedPaid ? {
      replaced_plan: e.droppedPaid.model === 'bundle' ? { model: 'bundle', calls_remaining: e.droppedPaid.callsRemaining }
        : { model: 'subscription', valid_until: e.droppedPaid.validUntil },
    } : {}),
    budget: {
      cap_units: e.budget.capUnits,
      spent_units: e.budget.spentUnits,
      remaining_units: e.budget.capUnits === null ? null : Math.max(0, e.budget.capUnits - e.budget.spentUnits),
      calls: e.budget.calls,
    },
    // One right, held by the human who pays for it — and underneath, which of their principals used
    // it. An owner looking at a bill should be able to see that an agent ran up most of it.
    callers: Object.entries(e.callers ?? {})
      .map(([gaii, u]) => ({ gaii, calls: u.calls, spent_units: u.spentUnits, carried_units: u.carriedUnits ?? 0, last_used_at: u.lastUsedAt }))
      .sort((a, b) => b.calls - a.calls),
  };
}

/** What the caller asked to accept. Either `offeringId`, or `ext` and `action` with a `contractRef`. */
export interface AcceptInput {
  /** The caller's resolved identity: the consumer of the contract. */
  consumerGaii: string;
  /** The caller's account name. */
  owner: string;
  offeringId?: string | null;
  ext?: string | null;
  action?: string | null;
  /** The reference the contract carries; for an offering, `offering:<id>` when empty. */
  contractRef?: string | null;
  capUnits: number | null;
  appId: string | null;
  escrowParty?: 'consumer' | 'provider' | null;
  planId: string | null;
}

export type AcceptOutcome =
  | { ok: true; entitlement: MeteredEntitlement }
  | { ok: false; status: number; code: string; message: string; details?: unknown };

/** The smallest single charge a budget must cover: the per-call price, a bundle block or a period. */
function minChargeOf(pricing: { model?: string; blockPrice?: number; periodPrice?: number } | null | undefined, pricePerCall: number): number {
  if (pricing?.model === 'bundle') return pricing.blockPrice ?? pricePerCall;
  if (pricing?.model === 'subscription') return pricing.periodPrice ?? pricePerCall;
  return pricePerCall;
}

/** Accept a contract → mint the durable entitlement for the caller, at the provider's terms. */
export async function acceptContract({ storage, config }: Deps, input: AcceptInput): Promise<AcceptOutcome> {
  const { consumerGaii, owner, capUnits, appId, planId } = input;
  const escrowParty = input.escrowParty ?? null;

  // ── Preferred: accept an OFFERING by id (every kind). The offering pins the metered coordinate (and an
  // app tool's interface version); the pricing is authoritative. ──
  if (input.offeringId) {
    const contractRef = input.contractRef || `offering:${input.offeringId}`;
    const o = await getOffering(storage, input.offeringId);
    if (!o || o.state !== 'listed') return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such listed offering' };
    const priced = await resolveOfferingPricing(storage, o, planId);
    if (!priced.ok) return { ok: false, status: priced.status, code: priced.code, message: priced.message };
    const minCharge = minChargeOf(priced.pricing, priced.pricePerCall);
    if (capUnits !== null && capUnits < minCharge) {
      return { ok: false, status: 400, code: 'BUDGET_TOO_LOW', message: budgetFloorText(capUnits, minCharge, priced.unit, priced.currency) };
    }
    // An agent with no daily purchase limit holds no contract that costs money (services/metered/agent-contract-limit.ts).
    const noLimit = await agentAcceptRefusal({ storage, config }, { consumerGaii, unit: priced.unit, currency: priced.currency, charge: minCharge });
    if (noLimit) return { ok: false, ...noLimit };
    // A paying contract made by an agent that works for a team waits for a lead (services/team/action-gate.ts, T7).
    const teamHeld = await teamAgentGate({ storage, config }, consumerGaii, 'pay',
      { contract: priced.ext, action: priced.action, plan: planId ?? '', cap: capUnits }, `accept a paid contract for ${priced.ext}/${priced.action}`);
    if (teamHeld) return { ok: false, status: teamHeld.status, code: teamHeld.code, message: teamHeld.message, details: teamHeld.details };
    const existing = await readContractForCall(storage, consumerGaii, priced.ext, priced.action);
    const entitlement = await createEntitlement(storage, {
      consumerGaii, appId, providerGhii: priced.providerGhii, ext: priced.ext, action: priced.action,
      capabilityLabel: priced.capabilityLabel, unit: priced.unit, pricePerCall: priced.pricePerCall,
      currency: priced.currency, pricing: priced.pricing, capUnits, contractRef, surface: priced.surface,
      tollMorsels: priced.tollMorsels, escrowParty, createdBy: owner, carrySpend: existing,
    });
    return { ok: true, entitlement };
  }

  // ── Legacy: accept a raw ext-action directly by (ext, action). ──
  const ext = input.ext ?? '';
  const action = input.action ?? '';
  const contractRef = input.contractRef ?? '';
  // The extension by the namespace rule: a short name reaches `<holder>/<name>`, and the caller's own.
  const extRec = await findExtension(storage, ext, owner);
  if (!extRec) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Extension "${ext}" not found` };
  const act = extRec.actions.find(a => a.id === action);
  if (!act) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Action "${action}" not found on "${ext}"` };

  // AUTHORITATIVE price + unit + (optional plan) pricing — shared resolver, so a consumer can never
  // undercut the provider. `planId` picks a provider-declared bundle/subscription plan; none → per_call.
  const priced = resolveExtActionPricing(act, planId);
  if (!priced.ok) {
    return { ok: false, status: priced.code === 'NOT_PRICED' ? 400 : 404, code: priced.code, message: `Action "${ext}/${action}": ${priced.message}` };
  }
  const { unit, pricePerCall, currency, pricing } = priced;
  // Budget floor: the cap must cover a single charge (per-call price, or a bundle block / subscription period).
  const minCharge = minChargeOf(pricing, pricePerCall);
  if (capUnits !== null && capUnits < minCharge) {
    return { ok: false, status: 400, code: 'BUDGET_TOO_LOW', message: budgetFloorText(capUnits, minCharge, unit, currency) };
  }
  const noLimit = await agentAcceptRefusal({ storage, config }, { consumerGaii, unit, currency, charge: minCharge });
  if (noLimit) return { ok: false, ...noLimit };
  const providerGhii = `${extRec.installedBy}@${config.nodeId}`;
  // Keyed by the stored name, which is the name a settled call carries.
  const stored = extRec.name;

  // A paying contract made by an agent that works for a team waits for a lead (services/team/action-gate.ts, T7).
  const teamHeld = await teamAgentGate({ storage, config }, consumerGaii, 'pay',
    { contract: stored, action, plan: planId ?? '', cap: capUnits }, `accept a paid contract for ${stored}/${action}`);
  if (teamHeld) return { ok: false, status: teamHeld.status, code: teamHeld.code, message: teamHeld.message, details: teamHeld.details };
  // Carry spend forward on re-acceptance (renegotiation) so a new contract does not reset the meter.
  const existing = await readContractForCall(storage, consumerGaii, stored, action);
  const entitlement = await createEntitlement(storage, {
    consumerGaii, appId, providerGhii, ext: stored, action, capabilityLabel: `${stored}/${action}`,
    unit, pricePerCall, currency, pricing, capUnits, contractRef, escrowParty, createdBy: owner,
    tollMorsels: priced.tollMorsels, carrySpend: existing,
  });
  return { ok: true, entitlement };
}
