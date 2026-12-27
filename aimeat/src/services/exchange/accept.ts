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
 *   A raw extension action is found by the namespace rule (services/component-address/address.ts): a bare name
 *   finds the bare record, then the caller's own `<caller>/<name>`, then the one account holding the
 *   name, and the contract is keyed by the stored name, the name a settled call carries. The route
 *   read the exact key only, so since the owner namespaces (2026-10-25) a short name answered 404 on
 *   REST and worked on MCP (security review portion 17, coherence C4).
 * @structure givenUpView · givenUpWords · contractView · expectedTermsOf · moneyPriceOf · signContract (every rule, then the contract) · acceptContract · AcceptInput · AcceptOutcome
 * @usage
 *   const out = await acceptContract({ storage, config }, { consumerGaii, owner, offeringId, capUnits, ... });
 *   if (!out.ok) → answer out.status with out.code and out.message; else contractView(config, out.entitlement)
 * @version-history
 *   2026-12-27 — A new contract on a listing that is not shown (./shown.ts), or on an extension of a closed
 *     account, is refused as on one that does not exist (consumer accounts phase 5).
 *   2026-12-25 — The price comparison is commerce/expected-price.ts, which a checkout line uses too; the
 *     answers are the same (security review portion 56).
 *   2026-12-22 — givenUpWords, taken out of proposals.ts: what a paid term leaves unused, in words, for a
 *     proposal, a purchase by an outside party and a product that ended.
 *   v1.2.0 — 2026-12-22 — signContract: the offering, the raw action and an accepted bid pass the same rules
 *     (coherence remarks 6 and 7). A buyer states the price they read, and another price is refused with both
 *     (F-1a61486a1b). No new contract that costs money while the seller's account is closed (coherence C10).
 *     A team lead approves the price too.
 *   v1.1.0 — 2026-12-22 — A contract view states `replaced_plan`: what the buyer had paid for under the plan
 *     the new one replaced (security review portion 36, F-56c366dc65). An agent with no daily purchase
 *     limit is refused a contract that costs money when it accepts (F-987ece5bd2).
 *   v1.0.0 — 2026-12-16 — Moved out of routes/exchange.ts (the acceptance and `view`) and mcp/exchange.ts
 *     (its copy of both), so the two surfaces mint by one rule and answer one view, `callers` included
 *     (security review portion 17, coherence C4, C6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { commerceFeePercent } from '../morsel/marketplace-fee.js';
import { formatMoneyMajor, percentFee } from '../../commerce/money.js';
import { expectedPriceOf, expectedPriceText, samePrice, type ExpectedPrice } from '../../commerce/expected-price.js';
import { sellerMaySell } from '../../commerce/seller-open.js';
import {
  createEntitlement, readContractForCall, type EntitlementUnit, type MeteredEntitlement, type PricingSpec, type SellableSurface,
} from '../metered/entitlements.js';
import { agentAcceptRefusal } from '../metered/agent-contract-limit.js';
import { paidLeft, type GivenUp } from '../metered/meter.js';
import {
  resolveExtActionPricing, resolveOfferingPricing, getOffering, budgetFloorText, presentContractTerms,
} from './market.js';
import { teamAgentGate } from '../team-record/action-gate.js';
import { findExtension } from '../component-address/address.js';
import { offeringShown } from './shown.js';
import { contentWithheld } from '../../storage/withheld.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A paid period or block that ended before it was used, on the wire: `replaced_plan` and a proposal's `gives_up`. */
export function givenUpView(g: GivenUp | null): Record<string, unknown> | null {
  if (!g) return null;
  return g.model === 'bundle' ? { model: 'bundle', calls_remaining: g.callsRemaining } : { model: 'subscription', valid_until: g.validUntil };
}

/** The end of a paid period as a person reads it in a message: `2027-01-22 11:49 UTC`. The exact time is in the data. */
export const periodEndWords = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/** The same in words, for a sentence: `the period that is paid until …`, `the 12 calls left in the block that is paid`. */
export function givenUpWords(g: GivenUp): string {
  return g.model === 'subscription' ? `the period that is paid until ${periodEndWords(g.validUntil)}`
    : `the ${g.callsRemaining} ${g.callsRemaining === 1 ? 'call' : 'calls'} left in the block that is paid`;
}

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
    // The seller ends the contract when this is used: no call pays for a new period or block. Absent otherwise.
    ...(e.endsWithTerm && e.state !== 'revoked' ? { ends_with_term: givenUpView(paidLeft(e, Date.now())) } : {}),
    // Accepting ANOTHER plan ends what was paid for under the one before it: what that was, so the buyer
    // reads it in the answer. Accepting the same plan again keeps it, and then this is absent.
    ...(e.droppedPaid ? { replaced_plan: givenUpView(e.droppedPaid) } : {}),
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
  /** The price the buyer read. Absent on a caller that sends none, which accepts the price as it is now. */
  expected?: ExpectedTerms | null;
}

/** What the buyer read before they accepted; each part that is absent is not compared. */
export interface ExpectedTerms extends ExpectedPrice {
  /** The chosen plan as the offering showed it. */
  plan?: Record<string, unknown> | null;
}

export interface AcceptRefusal { ok: false; status: number; code: string; message: string; details?: unknown }
export type AcceptOutcome = { ok: true; entitlement: MeteredEntitlement } | AcceptRefusal;

/** The three fields a request states what the buyer read in, the same on REST, MCP and the CLI. */
export function expectedTermsOf(b: { expected_price?: unknown; expected_currency?: unknown; expected_plan?: unknown }): ExpectedTerms | null {
  const read = expectedPriceOf(b);
  const plan = b.expected_plan && typeof b.expected_plan === 'object' && !Array.isArray(b.expected_plan) ? b.expected_plan as Record<string, unknown> : null;
  return !read && !plan ? null : { price: read?.price ?? null, currency: read?.currency ?? null, plan };
}

/** The terms a contract is made at, read from the provider's source. */
export interface SignedTerms {
  providerGhii: string; ext: string; action: string; capabilityLabel: string;
  unit: EntitlementUnit; pricePerCall: number; currency: string | null; pricing: PricingSpec | null;
  tollMorsels?: number | null; surface?: SellableSurface | null;
}

/** The smallest single charge a budget must cover: the per-call price, a bundle block or a period. */
function minChargeOf(pricing: { model?: string; blockPrice?: number; periodPrice?: number } | null | undefined, pricePerCall: number): number {
  if (pricing?.model === 'bundle') return pricing.blockPrice ?? pricePerCall;
  if (pricing?.model === 'subscription') return pricing.periodPrice ?? pricePerCall;
  return pricePerCall;
}

/** `1.50 EUR per call`, `9.00 EUR per block of 100 calls`: what a charge on these terms is, for a refusal. */
function priceText(t: Pick<SignedTerms, 'currency' | 'pricing' | 'pricePerCall'>): string {
  const money = `${formatMoneyMajor(minChargeOf(t.pricing, t.pricePerCall))} ${t.currency ?? 'EUR'}`;
  if (t.pricing?.model === 'bundle') return `${money} per block of ${t.pricing.blockSize} calls`;
  if (t.pricing?.model === 'subscription') return `${money} per period of ${t.pricing.periodSeconds} seconds`;
  return `${money} per call`;
}

/** The plan fields a buyer reads on an offering. */
const PLAN_FIELDS = ['model', 'blockSize', 'blockPrice', 'periodSeconds', 'periodPrice', 'callsPerWindow', 'windowSeconds'] as const;

/** The money price of one charge on these terms, and the plan; null on the morsel rail, where there is no price. */
export function moneyPriceOf(t: Pick<SignedTerms, 'unit' | 'currency' | 'pricing' | 'pricePerCall'>): { amount: number; currency: string; plan: Record<string, unknown> } | null {
  if (t.unit !== 'money') return null;
  const plan = (t.pricing ?? { model: 'per_call' }) as unknown as Record<string, unknown>;
  return {
    amount: minChargeOf(t.pricing, t.pricePerCall), currency: t.currency ?? 'EUR',
    plan: Object.fromEntries(PLAN_FIELDS.filter(f => plan[f] !== undefined).map(f => [f, plan[f]])),
  };
}

/**
 * The refusal when the price is another one than the buyer read (security review portion 36, F-1a61486a1b):
 * both prices are named and nothing is written. Null when it is the same, when the caller stated none, and on
 * the morsel rail, where there is no price.
 */
function termsChanged(t: SignedTerms, expected: ExpectedTerms | null | undefined): AcceptRefusal | null {
  const now = expected ? moneyPriceOf(t) : null;
  if (!expected || !now) return null;
  const { amount: price, currency, plan } = now;
  const same = samePrice({ price, currency }, expected)
    && (!expected.plan || PLAN_FIELDS.every(f => expected.plan![f] === undefined || expected.plan![f] === plan[f]));
  if (same) return null;
  const read = expectedPriceText(expected, currency) ?? 'other terms';
  return {
    ok: false, status: 409, code: 'TERMS_CHANGED',
    message: `The price has changed: you accepted ${read}, and ${t.capabilityLabel} is now ${priceText(t)}. Nothing was accepted and `
      + 'nothing was charged. Read the offering again and accept it at the present price if you still want it.',
    details: {
      expected: { price: expected.price ?? null, currency: expected.currency ?? null, ...(expected.plan ? { plan: expected.plan } : {}) },
      current: { price, currency, plan },
    },
  };
}

/** One acceptance of terms read from the provider's source, whichever way the buyer found them. */
export interface Signing {
  consumerGaii: string; owner: string; terms: SignedTerms;
  capUnits: number | null; contractRef: string; appId: string | null;
  escrowParty?: 'consumer' | 'provider' | null; expected?: ExpectedTerms | null;
  /** What a team lead is asked to approve: the parts that must stay the same, and the sentence. */
  team: { parts: Record<string, unknown>; summary: string };
  /** The last step before the contract is written, for a caller whose own record allows one acceptance. */
  claim?: () => Promise<AcceptRefusal | null>;
}

/**
 * Every rule an acceptance answers to, and then the contract. The offering, the raw extension action and the
 * accepted bid all pass here: the bid asked neither the seller's account nor the budget, and a team lead's
 * answer to it lost its details. In this order, and nothing is written before the last one passed:
 * the price is the one the buyer read; the seller may take money (Jouni, 2026-12-22: no new contract that
 * costs money with a closed account, a free one as before); the budget covers one charge; the buyer's agent has a
 * limit; the team's lead approved.
 */
export async function signContract({ storage, config }: Deps, s: Signing): Promise<AcceptOutcome> {
  const { consumerGaii, terms, capUnits } = s;
  const changed = termsChanged(terms, s.expected);
  if (changed) return changed;
  const charge = minChargeOf(terms.pricing, terms.pricePerCall);
  const costsMoney = terms.unit === 'money' && charge > 0;
  const closed = costsMoney ? await sellerMaySell(storage, terms.providerGhii, { what: terms.capabilityLabel }) : null;
  if (closed) return { ok: false, status: closed.statusCode, code: closed.code, message: closed.message };
  // Budget floor: the cap must cover a single charge (per-call price, or a bundle block / subscription period).
  if (capUnits !== null && capUnits < charge) {
    return { ok: false, status: 400, code: 'BUDGET_TOO_LOW', message: budgetFloorText(capUnits, charge, terms.unit, terms.currency) };
  }
  // An agent with no daily purchase limit holds no contract that costs money (services/metered/agent-contract-limit.ts).
  const noLimit = await agentAcceptRefusal({ storage, config }, { consumerGaii, unit: terms.unit, currency: terms.currency, charge });
  if (noLimit) return { ok: false, ...noLimit };
  // A paying contract made by an agent that works for a team waits for a lead (services/team-record/action-gate.ts, T7).
  // The price is part of what the lead approves: an approval at one price is not one at another.
  const teamHeld = await teamAgentGate({ storage, config }, consumerGaii, 'pay',
    costsMoney ? { ...s.team.parts, price: charge, currency: terms.currency ?? 'EUR' } : s.team.parts,
    costsMoney ? `${s.team.summary}, ${priceText(terms)}` : s.team.summary);
  if (teamHeld) return { ok: false, status: teamHeld.status, code: teamHeld.code, message: teamHeld.message, details: teamHeld.details };
  const refused = await s.claim?.();
  if (refused) return refused;
  // Carry spend forward on re-acceptance (renegotiation) so a new contract does not reset the meter.
  const existing = await readContractForCall(storage, consumerGaii, terms.ext, terms.action);
  const entitlement = await createEntitlement(storage, {
    consumerGaii, appId: s.appId, providerGhii: terms.providerGhii, ext: terms.ext, action: terms.action,
    capabilityLabel: terms.capabilityLabel, unit: terms.unit, pricePerCall: terms.pricePerCall,
    currency: terms.currency, pricing: terms.pricing, capUnits, contractRef: s.contractRef, surface: terms.surface,
    // The pacing toll the source declares beside its per-call amount (0 when that toll IS the per-call amount).
    tollMorsels: terms.tollMorsels, escrowParty: s.escrowParty ?? null, createdBy: s.owner, carrySpend: existing,
  });
  return { ok: true, entitlement };
}

/** Accept a contract → mint the durable entitlement for the caller, at the provider's terms. */
export async function acceptContract({ storage, config }: Deps, input: AcceptInput): Promise<AcceptOutcome> {
  const { consumerGaii, owner, capUnits, appId, planId, expected } = input;
  const escrowParty = input.escrowParty ?? null;
  const sign = (terms: SignedTerms, contractRef: string) => signContract({ storage, config }, {
    consumerGaii, owner, terms, capUnits, contractRef, appId, escrowParty, expected,
    team: {
      parts: { contract: terms.ext, action: terms.action, plan: planId ?? '', cap: capUnits },
      summary: `accept a paid contract for ${terms.ext}/${terms.action}`,
    },
  });

  // ── Preferred: accept an OFFERING by id (every kind). The offering pins the metered coordinate (and an
  // app tool's interface version); the pricing is authoritative. ──
  if (input.offeringId) {
    const o = await getOffering(storage, input.offeringId);
    if (!o || o.state !== 'listed' || !await offeringShown(storage, o, consumerGaii)) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such listed offering' };
    const priced = await resolveOfferingPricing(storage, o, planId);
    if (!priced.ok) return { ok: false, status: priced.status, code: priced.code, message: priced.message };
    return sign(priced, input.contractRef || `offering:${input.offeringId}`);
  }

  // ── Legacy: accept a raw ext-action directly by (ext, action). ──
  const ext = input.ext ?? '';
  const action = input.action ?? '';
  // The extension by the namespace rule: a short name reaches `<holder>/<name>`, and the caller's own.
  const extRec = await findExtension(storage, ext, owner);
  if (!extRec || (extRec.installedBy !== owner && contentWithheld(extRec.installedBy, 'extension', extRec.name))) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Extension "${ext}" not found` };
  const act = extRec.actions.find(a => a.id === action);
  if (!act) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Action "${action}" not found on "${ext}"` };

  // AUTHORITATIVE price + unit + (optional plan) pricing — shared resolver, so a consumer can never
  // undercut the provider. `planId` picks a provider-declared bundle/subscription plan; none → per_call.
  const priced = resolveExtActionPricing(act, planId);
  if (!priced.ok) {
    return { ok: false, status: priced.code === 'NOT_PRICED' ? 400 : 404, code: priced.code, message: `Action "${ext}/${action}": ${priced.message}` };
  }
  // Keyed by the stored name, which is the name a settled call carries.
  const stored = extRec.name;
  return sign({
    ...priced, providerGhii: `${extRec.installedBy}@${config.nodeId}`, ext: stored, action, capabilityLabel: `${stored}/${action}`,
  }, input.contractRef ?? '');
}
