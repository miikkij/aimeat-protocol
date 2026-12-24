/**
 * @file src/services/reuse/buy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The contract behind material that is on sale here: use the one the person already has, or
 *   make one for exactly one charge. Every rule of a purchase stays where it is written
 *   (services/exchange/accept.ts); this file decides only whether this caller may spend.
 *
 *   A PERSON IN PERSON states the price they read, and a changed price is refused. AN AGENT buys inside
 *   the permission the person gave in advance (./rule.ts), and the contract is the person's: the cap is
 *   the one charge the permission was asked for, so the contract cannot spend more than was counted. An
 *   app and an ecosystem app do not buy here.
 *
 *   A contract made here carries a reference that starts with `reuse:`. When its budget is used, the next
 *   take adds one more charge to that cap. A cap the person set themselves is theirs, and is not raised.
 * @structure SaleTerms · contractForOffer(deps, caller, offer, terms, stated)
 * @usage const c = await contractForOffer(deps, caller, offer, terms, { price: 1500000, currency: 'EUR' }); if (!c.ok) return c;
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { formatMoneyMajor } from '../../commerce/money.js';
import type { CallerContext } from '../caller-context.js';
import type { ReuseTerms } from '../datapackage/reuse-terms.js';
import { acceptContract, moneyPriceOf } from '../exchange/accept.js';
import { resolveOfferingPricing, type Offering } from '../exchange/market.js';
import { readEntitlementForCall, type MeteredEntitlement } from '../metered/entitlements.js';
import { hasPaidTerm } from '../metered/meter.js';
import { teamAgentGate } from '../team/action-gate.js';
import { refuse, type ReuseDeps, type ReusePrice, type ReuseResult } from './contract.js';
import { offerPrice } from './offers.js';
import { releaseSpending, reserveSpending } from './rule.js';

/** What the person says they read before they pay, in micro-units. */
export interface StatedPrice { price?: number; currency?: string }

const REF = 'reuse:';

/** Does this contract cover one more charge as it stands? */
function covers(e: MeteredEntitlement, charge: number): boolean {
    if (e.state !== 'active') return false;
    if (e.grant || hasPaidTerm(e.pricing, Date.now())) return true;
    return e.budget.capUnits === null || e.budget.capUnits - e.budget.spentUnits >= charge;
}

/** The contract this account reads the offering under. `bought` is present when this call made or extended it. */
export async function contractForOffer(
    deps: ReuseDeps, caller: CallerContext, offer: Offering, terms: ReuseTerms, stated: StatedPrice,
): Promise<ReuseResult<{ contract: string; bought?: ReusePrice }>> {
    const { storage } = deps;
    const price = offerPrice(offer);
    const planId = price?.plan_id ?? null;
    const priced = await resolveOfferingPricing(storage, offer, planId);
    if (!priced.ok) return refuse(priced.status, priced.code, priced.message);
    const now = moneyPriceOf(priced);
    const charge = now?.amount ?? 0;

    const held = await readEntitlementForCall(storage, caller.principal, offer.ext, offer.action)
        ?? await readEntitlementForCall(storage, caller.ownerGhii, offer.ext, offer.action);
    if (held && covers(held, charge)) return { ok: true, data: { contract: held.entitlementId } };
    if (held?.state === 'paused') {
        return refuse(409, 'CONTRACT_PAUSED', 'You paused your contract for this material. Accept it again on the EXCHANGE page, or with aimeat_exchange_accept, and take it after that.');
    }
    const mine = !!held && held.state !== 'revoked' && held.contractRef.startsWith(REF) && held.consumerGaii === caller.ownerGhii;
    if (held && held.state !== 'revoked' && !mine) {
        return refuse(409, 'CONTRACT_BUDGET_USED', 'The budget of your contract for this material is used. Accept it again with a larger budget (aimeat_exchange_accept, cap_units), and take it after that.');
    }

    if (!caller.has('exchange:write')) return refuse(403, 'SCOPE_DENIED', 'Taking something that is on sale needs "exchange:write".');
    const accept = (cap: number | null) => acceptContract(deps, {
        consumerGaii: caller.ownerGhii, owner: caller.owner, offeringId: offer.offeringId, planId, appId: null,
        capUnits: cap, contractRef: `${REF}${offer.offeringId}`,
        ...(now ? { expected: { price: caller.inPerson ? stated.price ?? null : now.amount, currency: caller.inPerson ? stated.currency ?? null : now.currency } } : {}),
    });
    if (!charge || !price) {
        const free = await accept(null);
        return free.ok ? { ok: true, data: { contract: free.entitlement.entitlementId } } : refuse(free.status, free.code, free.message, free.details as Record<string, unknown> | undefined);
    }

    const currency = now!.currency;
    const cap = (mine ? held!.budget.spentUnits : 0) + charge;
    const bought: ReusePrice = { ...price, amount: charge, currency };
    if (caller.inPerson) {
        if (stated.price === undefined) {
            return refuse(409, 'PRICE_NOT_STATED', `This costs ${formatMoneyMajor(charge)} ${currency} per ${price.per}. Send the price you read as accept_price and accept_currency to buy it.`, { price: bought });
        }
    } else if (caller.kind !== 'agent') {
        return refuse(403, 'PERSON_BUYS', 'An app does not buy material for a person. The person takes it themselves, or their agent does within the permission they gave.');
    } else {
        const lead = await teamAgentGate(deps, caller.principal, 'pay', { offering: offer.offeringId, price: charge, currency }, `buy "${offer.title}" for ${formatMoneyMajor(charge)} ${currency}`);
        if (lead) return refuse(lead.status, lead.code, lead.message, lead.details as Record<string, unknown> | undefined);
    }
    const reserved = caller.inPerson ? null : await reserveSpending(storage, caller.ownerGhii, { amount: charge, currency, terms });
    if (reserved && !reserved.ok) return reserved;
    let made: Awaited<ReturnType<typeof accept>> | null = null;
    try {
        made = await accept(cap);
    } finally {
        // Nothing was bought, by a refusal or by an error: the month gets its money back.
        if (reserved?.ok && !made?.ok) await releaseSpending(storage, caller.ownerGhii, charge, reserved.data.month);
    }
    if (!made.ok) return refuse(made.status, made.code, made.message, made.details as Record<string, unknown> | undefined);
    return { ok: true, data: { contract: made.entitlement.entitlementId, bought } };
}
