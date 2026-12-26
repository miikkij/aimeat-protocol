/**
 * @file src/services/metered/meter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The meter of one contract, as pure functions of its stored value: what a call costs, whether
 *   the contract's own limits allow it, the value with the call counted, and the value with a failed call
 *   taken back. No storage and no clock (`nowMs` is passed in). ./entitlements.ts runs them inside a write
 *   on the record's version, so a check is always made on the value that is written.
 *
 *   THE MONEY AND THE RIGHT END TOGETHER. The call that opens a period or a block pays for all of it. When
 *   that call fails and no other call counts in the period or block, its price goes back and the period or
 *   block ends; when others count in it, it stays open and so does its price. A failed call inside a term
 *   somebody paid for earlier moves no money, and the term gets the one call back.
 *
 *   A PAID TERM IS USABLE TO ITS END. A cap that the price of the term reaches stops the next charge, not
 *   the calls already paid for.
 * @structure computeCharge · budgetAllows · samePlan · hasPaidTerm · givenUp · paidLeft · asItStands · withPrepaid · givenUpBySale · withoutPrepaid ·
 *   endPaidTerm · checkCall · countCall · uncountCall · tasksFit · openingPending · settleStaleOpening · recordCaller
 * @usage const c = checkCall(ent, Date.now()); if (c.ok) { const { next, reservation } = countCall(ent, now, caller); ... }
 * @version-history
 *   2026-12-23 — asItStands: a contract the seller ended while a period or block was paid (Jouni, 2026-12-22).
 *   v1.2.0 — 2026-12-22 — withPrepaid: what a prepaid sale makes of a contract, asked by an outside party's purchase
 *     and by a priced Dataspace agreement, which had a copy each (security review portion 36, coherence remark 2).
 *   v1.1.0 — 2026-12-22 — givenUp: what ends with a paid block or period, asked by the acceptance and by a
 *     change of the terms (coherence C4). tasksFit: would the budget pay for the tasks that are open and one
 *     more (F-f3ab27aead). A period too long for a date is cut, not thrown on (F-48e59af98a).
 *   v1.0.0 — 2026-12-22 — computeCharge, budgetAllows and recordCaller moved verbatim from
 *     ./entitlements.ts; the counting, the taking back and the paid term are new (security review portion
 *     36, F-559e9a9ae7, F-8158e52bc6, F-56c366dc65).
 */
import { randomUUID } from 'node:crypto';
import type { ChargeDecision, MeteredEntitlement, PaidTerm, PricingSpec, SpendReservation } from './internal/entitlement-types.js';

/**
 * How many distinct callers are tracked before the rest are folded into one bucket. A fleet owner can
 * run more agents than anyone wants inside a single memory record; the total is never wrong, only the
 * attribution of the long tail.
 */
export const CALLER_ROWS_MAX = 100;
/** Where callers past {@link CALLER_ROWS_MAX} are counted, so the rows still sum to the total. */
export const CALLER_OVERFLOW = 'other';

/** How long an opening whose charge was never confirmed holds its term: far longer than booking a charge takes. */
export const OPENING_HOLD_MS = 120_000;

/** The last moment written with a four-digit year, so that dates still compare as text. */
const LAST_DATE_MS = Date.UTC(9999, 11, 31);

/**
 * Compute what THIS call costs + the advanced pricing state, per the entitlement's pricing model. Pure —
 * no mutation, no I/O (`nowMs` is passed in so it stays testable). `allowed:false` means the call is
 * refused without charge (a subscription rate-limit window is full).
 */
export function computeCharge(ent: MeteredEntitlement, nowMs: number): ChargeDecision {
  const p = ent.pricing ?? { model: 'per_call' };
  if (p.model === 'bundle') {
    if (p.callsRemaining > 0) {
      return { allowed: true, chargeUnits: 0, pricing: { ...p, callsRemaining: p.callsRemaining - 1 } };
    }
    // Quota drained → refill: charge one more block and consume a call from it.
    return { allowed: true, chargeUnits: Math.max(0, p.blockPrice), pricing: { ...p, callsRemaining: Math.max(0, p.blockSize - 1) } };
  }
  if (p.model === 'subscription') {
    const nowIso = new Date(nowMs).toISOString();
    let validUntil = p.validUntil, windowStart = p.windowStart, windowCount = p.windowCount, charge = 0;
    if (nowMs >= new Date(validUntil).getTime()) {           // period expired → renew (charge the period fee)
      charge = Math.max(0, p.periodPrice);
      // A listing made before its plans were checked can state a period no date can hold; the call must not throw.
      validUntil = new Date(Math.min(nowMs + p.periodSeconds * 1000, LAST_DATE_MS)).toISOString();
      windowStart = nowIso; windowCount = 0;
    }
    if (nowMs >= new Date(windowStart).getTime() + p.windowSeconds * 1000) { // rate window rolled over
      windowStart = nowIso; windowCount = 0;
    }
    if (windowCount >= p.callsPerWindow) {                   // rate limit hit — refuse without charge
      return { allowed: false, reason: 'rate_limited', chargeUnits: 0, pricing: { ...p, validUntil, windowStart, windowCount } };
    }
    return { allowed: true, chargeUnits: charge, pricing: { ...p, validUntil, windowStart, windowCount: windowCount + 1 } };
  }
  return { allowed: true, chargeUnits: Math.max(0, ent.pricePerCall), pricing: { model: 'per_call' } };
}

/** Would a charge of `chargeUnits` fit under the cap of an active contract? */
export function budgetAllows(ent: MeteredEntitlement, chargeUnits: number): boolean {
  if (ent.state !== 'active') return false;
  return ent.budget.capUnits === null || ent.budget.spentUnits + Math.max(0, chargeUnits) <= ent.budget.capUnits;
}

/** The same plan at the same numbers, whatever its state (how much of it is used) is. */
export function samePlan(a: PricingSpec | null | undefined, b: PricingSpec | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.model === 'bundle' && b.model === 'bundle') return a.blockSize === b.blockSize && a.blockPrice === b.blockPrice;
  if (a.model === 'subscription' && b.model === 'subscription') {
    return a.periodSeconds === b.periodSeconds && a.periodPrice === b.periodPrice
      && a.callsPerWindow === b.callsPerWindow && a.windowSeconds === b.windowSeconds;
  }
  return a.model === 'per_call' && b.model === 'per_call';
}

/** Is something paid for left in this pricing state: calls in a block, or time in a period? */
export function hasPaidTerm(p: PricingSpec | null | undefined, nowMs: number): boolean {
  if (p?.model === 'bundle') return p.callsRemaining > 0;
  return p?.model === 'subscription' && new Date(p.validUntil).getTime() > nowMs;
}

/** What a buyer had paid for and gives up when other terms take the place of a paid block or period. */
export type GivenUp = NonNullable<MeteredEntitlement['droppedPaid']>;

/**
 * What is lost when this pricing ends now: the calls left in a paid block, or the rest of a paid period. Null
 * when nothing paid for is left. The one answer for every sale and change that ends a paid term, so the
 * proposal, its notice, the accepted contract and its view name the same thing.
 */
export function givenUp(p: PricingSpec | null | undefined, nowMs: number): GivenUp | null {
  if (!hasPaidTerm(p, nowMs)) return null;
  if (p?.model === 'bundle') return { model: 'bundle', callsRemaining: p.callsRemaining };
  return p?.model === 'subscription' ? { model: 'subscription', validUntil: p.validUntil } : null;
}

/**
 * What the buyer has paid money for and not used on this contract. A period or block another call is paying for
 * right now counts as paid; one whose payment was never confirmed does not (settleStaleOpening), and neither
 * does a free one or one on the morsel rail, where no money moves.
 */
export function paidLeft(ent: MeteredEntitlement, nowMs: number): GivenUp | null {
  const p = settleStaleOpening(ent, nowMs).pricing;
  const price = p?.model === 'bundle' ? p.blockPrice : p?.model === 'subscription' ? p.periodPrice : 0;
  return ent.unit === 'money' && price > 0 ? givenUp(p, nowMs) : null;
}

/**
 * The contract as it stands now. One the seller ended while a period or block was paid reads as revoked from the
 * moment nothing paid is left; the stored state does not change by itself, so every reader asks this. A last
 * call that fails and gives its place in the block back finds the contract still running.
 */
export function asItStands(ent: MeteredEntitlement, nowMs: number): MeteredEntitlement {
  return ent.endsWithTerm && ent.state !== 'revoked' && !paidLeft(ent, nowMs) ? { ...ent, state: 'revoked' } : ent;
}

/** What one prepaid sale gives, at the price that was agreed for it: a block of calls, or whole periods. */
export type PrepaidSale =
  | { model: 'bundle'; calls: number; blockPrice: number }
  | { model: 'subscription'; periods: number; periodSeconds: number; periodPrice: number; callsPerWindow: number; windowSeconds: number };

/**
 * The pricing one prepaid sale makes on top of what an earlier one of the same buyer left: calls are added to
 * the calls left, periods to the end of the paid time. A sale on the other plan starts anew, and givenUp says
 * what that gives up. Its reverse is withoutPrepaid.
 */
export function withPrepaid(before: PricingSpec | null, sale: PrepaidSale, nowMs: number): PricingSpec {
  if (sale.model === 'bundle') {
    const left = before?.model === 'bundle' ? before.callsRemaining : 0;
    return { model: 'bundle', blockSize: sale.calls, blockPrice: sale.blockPrice, callsRemaining: left + sale.calls };
  }
  const from = before?.model === 'subscription' ? Math.max(nowMs, Date.parse(before.validUntil)) : nowMs;
  return {
    model: 'subscription', periodSeconds: sale.periodSeconds, periodPrice: sale.periodPrice,
    callsPerWindow: sale.callsPerWindow, windowSeconds: sale.windowSeconds,
    validUntil: new Date(Math.min(from + sale.periods * sale.periodSeconds * 1000, LAST_DATE_MS)).toISOString(),
    windowStart: new Date(nowMs).toISOString(), windowCount: 0,
  };
}

/**
 * What a buyer gives up of the contract they hold when a prepaid sale of `model` in `currency` takes its place:
 * a sale on the same plan and in the same currency adds to it and gives up nothing.
 */
export function givenUpBySale(
  held: MeteredEntitlement | null | undefined, sale: { model: PrepaidSale['model']; currency: string }, nowMs: number,
): GivenUp | null {
  if (!held || held.state === 'revoked') return null;
  const left = paidLeft(held, nowMs);
  return left && (left.model !== sale.model || (held.currency ?? 'EUR') !== sale.currency) ? left : null;
}

/** Prepaid pricing without what one sale added to it (its calls, or its time); what other sales added stays. Another plan is left as it is. */
export function withoutPrepaid(p: PricingSpec, added: { calls: number } | { ms: number }, nowMs: number): PricingSpec {
  if (p.model === 'bundle' && 'calls' in added) return { ...p, callsRemaining: Math.max(0, p.callsRemaining - added.calls) };
  if (p.model === 'subscription' && 'ms' in added) {
    return { ...p, validUntil: new Date(Math.max(nowMs, Date.parse(p.validUntil) - added.ms)).toISOString() };
  }
  return p;
}

/** The contract with nothing paid for left in it. A call still running in the term finds it as the one before (uncountCall). */
export function endPaidTerm(ent: MeteredEntitlement, nowMs: number): MeteredEntitlement {
  const p = ent.pricing;
  const ended: MeteredEntitlement = { ...ent, term: null, priorTerm: ent.term ? { id: ent.term.id, calls: ent.term.calls } : (ent.priorTerm ?? null) };
  if (p?.model === 'bundle') ended.pricing = { ...p, callsRemaining: 0 };
  if (p?.model === 'subscription' && hasPaidTerm(p, nowMs)) ended.pricing = { ...p, validUntil: new Date(nowMs).toISOString() };
  return ended;
}

/** Is another call paying for the current term right now? */
export function openingPending(ent: MeteredEntitlement, nowMs: number): boolean {
  const at = ent.term?.opening?.at;
  return !!at && nowMs - new Date(at).getTime() < OPENING_HOLD_MS;
}

/** The contract without an opening whose process stopped before its charge was booked: that term was never paid. */
export function settleStaleOpening(ent: MeteredEntitlement, nowMs: number): MeteredEntitlement {
  const opening = ent.term?.opening;
  if (!opening || openingPending(ent, nowMs)) return ent;
  return {
    ...ent, term: null, pricing: opening.before,
    budget: { ...ent.budget, spentUnits: Math.max(0, ent.budget.spentUnits - opening.charge) },
  };
}

export type CallRefusal = 'opening' | 'inactive' | 'rate' | 'grant_cap' | 'budget';
export type CallCheck = { ok: true; decision: ChargeDecision } | { ok: false; reason: CallRefusal };

/**
 * The contract's own limits, in the order every surface answers them: its state, its rate window, a
 * grant's carried ceiling, the budget. Reads the value it is given and writes nothing.
 */
export function checkCall(stored: MeteredEntitlement, nowMs: number): CallCheck {
  if (openingPending(stored, nowMs)) return { ok: false, reason: 'opening' };
  const ent = asItStands(settleStaleOpening(stored, nowMs), nowMs);
  const decision = computeCharge(ent, nowMs);
  // `exhausted` says the budget is spent. What it bought is still the buyer's, so a call inside a paid term goes on.
  const paid = hasPaidTerm(ent.pricing, nowMs);
  if (ent.state !== 'active' && !(ent.state === 'exhausted' && paid)) return { ok: false, reason: 'inactive' };
  if (!decision.allowed) return { ok: false, reason: 'rate' };
  // A grant's ceiling is on what the PROVIDER carries. The consumer spends nothing, so the ordinary
  // budget check below can never fire on one, and "carry them up to 500 morsels" would mean nothing.
  if (ent.grant && ent.grant.capCarriedUnits !== null
      && ent.grant.carriedUnits + Math.max(0, ent.grant.listPricePerCall) > ent.grant.capCarriedUnits) {
    return { ok: false, reason: 'grant_cap' };
  }
  if (!paid && !budgetAllows(ent, decision.chargeUnits)) return { ok: false, reason: 'budget' };
  return { ok: true, decision };
}

/** The state a contract has by its budget: `exhausted` once the cap is reached and nothing paid for is left. */
function byBudget(ent: MeteredEntitlement, nowMs: number): MeteredEntitlement['state'] {
  if (ent.state !== 'active' && ent.state !== 'exhausted') return ent.state;
  const spent = ent.budget.capUnits !== null && ent.budget.spentUnits >= ent.budget.capUnits;
  return spent && !hasPaidTerm(ent.pricing, nowMs) ? 'exhausted' : 'active';
}

/** The contract with one allowed call counted in it, and what was counted. Call it only after checkCall allowed it. */
export function countCall(
  stored: MeteredEntitlement, decision: ChargeDecision, nowMs: number, caller: string | null,
): { next: MeteredEntitlement; reservation: Omit<SpendReservation, 'entitlement'> } {
  const ent = settleStaleOpening(stored, nowMs);
  const before = ent.pricing ?? { model: 'per_call' };
  const charge = Math.max(0, decision.chargeUnits);
  const carried = ent.grant ? Math.max(0, ent.grant.listPricePerCall) : 0;
  const next: MeteredEntitlement = {
    ...ent, pricing: decision.pricing, updatedAt: new Date(nowMs).toISOString(),
    budget: { ...ent.budget, spentUnits: ent.budget.spentUnits + charge, calls: ent.budget.calls + 1 },
  };
  // A grant settles nothing, so its spend meter never moves; the provider's cost is the list price
  // they chose not to charge, accumulated here. Without it "what is this costing me?" has no answer.
  if (ent.grant) next.grant = { ...ent.grant, carriedUnits: ent.grant.carriedUnits + carried };
  if (caller) next.callers = withCaller(ent.callers, caller, 1, charge, carried);

  const opened = before.model !== 'per_call' && !hasPaidTerm(before, nowMs);
  if (opened) {
    const term: PaidTerm = { id: randomUUID(), calls: 1 };
    if (charge > 0) term.opening = { at: next.updatedAt, charge, before };
    next.term = term;
    next.priorTerm = ent.term ? { id: ent.term.id, calls: ent.term.calls } : (ent.priorTerm ?? null);
  } else if (ent.term) {
    next.term = { ...ent.term, calls: ent.term.calls + 1 };
  }
  next.state = byBudget(next, nowMs);
  return {
    next,
    reservation: {
      entitlementId: ent.entitlementId, grant: !!ent.grant, consumerGaii: ent.consumerGaii, ext: ent.ext, action: ent.action,
      caller, charge, carried, termId: before.model === 'per_call' ? null : next.term?.id ?? null, opened,
      windowStart: decision.pricing.model === 'subscription' ? decision.pricing.windowStart : null, before,
    },
  };
}

/**
 * Would the contract pay for `tasks` tasks that are charged one after the other, each at its delivery? Answers
 * the reason the first one it would refuse gets, and what the LAST of them would be charged. A full rate window
 * refuses no task here, because it is another window by the time the work is delivered; inside a paid period no
 * further task is charged at all.
 */
export function tasksFit(ent: MeteredEntitlement, tasks: number, nowMs: number): { refusal: CallRefusal | null; charge: number } {
  // Another call may be paying for a period right now. A task is charged later, so it finds that period open.
  let cur: MeteredEntitlement = openingPending(ent, nowMs) ? { ...ent, term: { ...ent.term!, opening: undefined } } : ent;
  let charge = 0;
  for (let i = 0; i < tasks; i++) {
    const c = checkCall(cur, nowMs);
    // A contract whose budget is spent says `inactive` to a call; here the reason is the budget.
    if (!c.ok) return { refusal: c.reason === 'rate' ? null : asItStands(cur, nowMs).state === 'exhausted' ? 'budget' : c.reason, charge: 0 };
    charge = c.decision.chargeUnits;
    const { next } = countCall(cur, c.decision, nowMs, null);
    cur = next.term?.opening ? { ...next, term: { id: next.term.id, calls: next.term.calls } } : next;
    // The period is paid from here on, so the tasks after this one are charged nothing.
    if (cur.pricing.model === 'subscription' && i + 1 < tasks) return { refusal: null, charge: 0 };
  }
  return { refusal: null, charge };
}

/** The pricing with one failed call given back to the block or the rate window it was counted in. */
function withCallBack(p: PricingSpec, r: SpendReservation): PricingSpec {
  if (p.model === 'bundle' && r.before.model === 'bundle') return { ...p, callsRemaining: p.callsRemaining + 1 };
  if (p.model === 'subscription' && p.windowStart === r.windowStart) return { ...p, windowCount: Math.max(0, p.windowCount - 1) };
  return p;
}

/**
 * The contract with a counted call taken back, and how much of its charge goes back to the buyer. Works on
 * the value as it is NOW: other calls, a renewal and a new acceptance written since stay as they are.
 *
 * `refund` is the whole charge or nothing. A per-call price always goes back. The price of a term goes back
 * when the failed call is the only one that counts in it, and the term ends with it; otherwise the buyer
 * keeps the term they paid for.
 */
export function uncountCall(ent: MeteredEntitlement, r: SpendReservation, nowMs: number): { next: MeteredEntitlement; refund: number } {
  const sameTerm = !!r.termId && ent.term?.id === r.termId;
  const priorTerm = !!r.termId && !sameTerm && ent.priorTerm?.id === r.termId;
  const othersInTerm = (sameTerm ? ent.term!.calls : priorTerm ? ent.priorTerm!.calls : 1) > 1;
  const refund = !r.opened ? r.charge : (sameTerm || priorTerm) && !othersInTerm ? r.charge : 0;
  const next: MeteredEntitlement = { ...ent, updatedAt: new Date(nowMs).toISOString() };

  // The meter of another contract (a renegotiated one starts its own) is not this call's to change.
  if (ent.entitlementId === r.entitlementId) {
    next.budget = {
      ...ent.budget, calls: Math.max(0, ent.budget.calls - 1), spentUnits: Math.max(0, ent.budget.spentUnits - refund),
    };
    // Undelivered work costs the provider nothing to carry either.
    if (ent.grant) next.grant = { ...ent.grant, carriedUnits: Math.max(0, ent.grant.carriedUnits - r.carried) };
    // The caller's own row rolls back in lockstep, or the breakdown stops summing to the total.
    if (r.caller) next.callers = withCaller(ent.callers, r.caller, -1, -refund, -r.carried);
  }
  if (sameTerm && r.opened && !othersInTerm) {
    next.pricing = r.before;
    next.term = null;
  } else if (sameTerm) {
    next.pricing = withCallBack(ent.pricing, r);
    next.term = { ...ent.term!, calls: Math.max(0, ent.term!.calls - 1) };
    delete next.term.opening;
  } else if (priorTerm) {
    next.priorTerm = { ...ent.priorTerm!, calls: Math.max(0, ent.priorTerm!.calls - 1) };
    // The call came out of a block that is used up since: the buyer gets it in the current one.
    if (!r.opened) next.pricing = withCallBack(ent.pricing, r);
  } else if (!r.termId && !r.opened) {
    // A block or a period paid for in advance (an outside party) or opened before terms were kept.
    next.pricing = withCallBack(ent.pricing, r);
  }
  next.state = byBudget(next, nowMs);
  return { next, refund };
}

/**
 * The per-principal breakdown with one call attributed (or rolled back, with negative deltas).
 *
 * A right belongs to the owner and the bill goes to their balance; this is the other half of the
 * question. Rows are capped so one owner's fleet cannot grow a memory record without bound — past
 * {@link CALLER_ROWS_MAX} distinct callers the rest accumulate under {@link CALLER_OVERFLOW}, so the
 * rows still sum to `budget`, only the long tail loses its name.
 */
export function withCaller(
  callers: MeteredEntitlement['callers'], callerGaii: string, calls: number, spent: number, carried: number,
): NonNullable<MeteredEntitlement['callers']> {
  const rows = { ...(callers ?? {}) };
  const key = rows[callerGaii] || Object.keys(rows).length < CALLER_ROWS_MAX ? callerGaii : CALLER_OVERFLOW;
  const row = rows[key] ?? { calls: 0, spentUnits: 0, carriedUnits: 0, lastUsedAt: '' };
  rows[key] = {
    calls: Math.max(0, row.calls + calls),
    spentUnits: Math.max(0, row.spentUnits + spent),
    carriedUnits: Math.max(0, row.carriedUnits + carried),
    lastUsedAt: new Date().toISOString(),
  };
  return rows;
}
