/**
 * @file src/services/reuse/internal/buy.ts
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
 *   v1.1.0 — 2026-12-24 — Free is decided on the seller's terms of this moment, never on the listing: a price set
 *     after the listing was made let an agent sign a contract with no cap and no permission. Two purchases of one
 *     thing at the same moment count once. A contract that had ended is bought again with a budget it can use.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { randomUUID } from 'node:crypto';
import { formatMoneyMajor } from '../../../commerce/money.js';
import type { CallerContext } from '../../caller-context.js';
import type { ReuseTerms } from '../../datapackage/reuse-terms.js';
import { acceptContract, moneyPriceOf } from '../../exchange/accept.js';
import { resolveOfferingPricing, type Offering } from '../../exchange/market.js';
import { readEntitlementForCall, type MeteredEntitlement } from '../../metered/entitlements.js';
import { hasPaidTerm } from '../../metered/meter.js';
import { teamAgentGate } from '../../team-record/action-gate.js';
import { refuse, type ReuseDeps, type ReusePrice, type ReuseResult } from '../contract.js';
import { offerPrice } from './offers.js';
import { reserveSpending, settleSpending } from './rule.js';

/** What the person says they read before they pay, in micro-units. */
export interface StatedPrice { price?: number; currency?: string }

const REF = 'reuse:';

/** Does this contract cover one more charge as it stands? */
function covers(e: MeteredEntitlement, charge: number): boolean {
    if (e.state !== 'active') return false;
    if (e.grant || hasPaidTerm(e.pricing, Date.now())) return true;
    return e.budget.capUnits === null || e.budget.capUnits - e.budget.spentUnits >= charge;
}

/** The contract that counts for this caller, and the person's own at this coordinate, whatever its state. */
async function contractsNow(deps: ReuseDeps, caller: CallerContext, offer: Offering): Promise<{ held: MeteredEntitlement | null; own: MeteredEntitlement | null }> {
    const own = await readEntitlementForCall(deps.storage, caller.ownerGhii, offer.ext, offer.action);
    const agents = caller.principal === caller.ownerGhii ? null : await readEntitlementForCall(deps.storage, caller.principal, offer.ext, offer.action);
    // An ended contract of the agent hides no contract of the person.
    return { held: [agents, own].find(e => e && e.state !== 'revoked') ?? null, own };
}

/**
 * The cap that pays for one charge more: what the new contract starts with as spent, and the charge. A meter goes
 * on only with the same seller in the same currency (services/metered/entitlements.ts), so any other starts at 0.
 */
function capFor(own: MeteredEntitlement | null, offer: Offering, charge: number, currency: string): number {
    const goesOn = !!own && !own.grant && own.unit === 'money' && (own.currency ?? 'EUR') === currency && own.providerGhii === offer.providerGhii;
    return (goesOn ? own.budget.spentUnits : 0) + charge;
}

type Deal = ReuseResult<{ contract: string; bought?: ReusePrice }>;
const TRIES = 5;

/** The contract this account reads the offering under. `bought` is present when this call made or extended it. */
export async function contractForOffer(
    deps: ReuseDeps, caller: CallerContext, offer: Offering, terms: ReuseTerms, stated: StatedPrice,
): Promise<Deal> {
    for (let i = 0; i < TRIES; i++) {
        const deal = await oneTry(deps, caller, offer, terms, stated);
        if (deal !== 'changed') return deal;
    }
    return refuse(409, 'CONTRACT_CHANGED', 'The contract for this material kept changing while it was bought. Nothing was bought. Take it again.');
}

/** One attempt, or 'changed' when the contract became another one after it was read. */
async function oneTry(deps: ReuseDeps, caller: CallerContext, offer: Offering, terms: ReuseTerms, stated: StatedPrice): Promise<Deal | 'changed'> {
    const { storage } = deps;
    const listed = offerPrice(offer);
    const planId = listed?.plan_id ?? null;
    const priced = await resolveOfferingPricing(storage, offer, planId);
    if (!priced.ok) return refuse(priced.status, priced.code, priced.message);
    const now = moneyPriceOf(priced);
    const charge = now?.amount ?? 0;

    const { held, own } = await contractsNow(deps, caller, offer);
    if (held && covers(held, charge)) return { ok: true, data: { contract: held.entitlementId } };
    if (held?.state === 'paused') {
        return refuse(409, 'CONTRACT_PAUSED', 'You paused your contract for this material. Accept it again on the EXCHANGE page, or with aimeat_exchange_accept, and take it after that.');
    }
    if (held && !(held.contractRef.startsWith(REF) && held.consumerGaii === caller.ownerGhii)) {
        return refuse(409, 'CONTRACT_BUDGET_USED', 'The budget of your contract for this material is used. Accept it again with a larger budget (aimeat_exchange_accept, cap_units), and take it after that.');
    }

    if (!caller.has('exchange:write')) return refuse(403, 'SCOPE_DENIED', 'Taking something that is on sale needs "exchange:write".');
    const accept = async (cap: number | null, expected: { price: number | null; currency: string | null }): Promise<ReuseResult<{ contract: string }>> => {
        const made = await acceptContract(deps, {
            consumerGaii: caller.ownerGhii, owner: caller.owner, offeringId: offer.offeringId, planId, appId: null,
            capUnits: cap, contractRef: `${REF}${offer.offeringId}`, expected,
        });
        return made.ok ? { ok: true, data: { contract: made.entitlement.entitlementId } }
            : refuse(made.status, made.code, made.message, made.details as Record<string, unknown> | undefined);
    };
    // Free by the seller's terms as they are now, never by the listing: a listing made while it was free still says so
    // after the seller set a price. The zero is stated, so a price set after this read is refused and signs nothing.
    if (!charge) return accept(null, { price: 0, currency: null });

    const currency = now!.currency;
    const cap = capFor(own, offer, charge, currency);
    const bought: ReusePrice = { ...(listed ?? { per: 'call' }), amount: charge, currency };
    if (caller.inPerson) {
        if (stated.price === undefined) {
            return refuse(409, 'PRICE_NOT_STATED', `This costs ${formatMoneyMajor(charge)} ${currency} per ${bought.per}. Send the price you read as accept_price and accept_currency to buy it.`, { price: bought });
        }
        const made = await accept(cap, { price: stated.price, currency: stated.currency ?? null });
        return made.ok ? { ok: true, data: { ...made.data, bought } } : made;
    }
    if (caller.kind !== 'agent') {
        return refuse(403, 'PERSON_BUYS', 'An app does not buy material for a person. The person takes it themselves, or their agent does within the permission they gave.');
    }
    const lead = await teamAgentGate(deps, caller.principal, 'pay', { offering: offer.offeringId, price: charge, currency }, `buy "${offer.title}" for ${formatMoneyMajor(charge)} ${currency}`);
    if (lead) return refuse(lead.status, lead.code, lead.message, lead.details as Record<string, unknown> | undefined);

    // One charge is one reservation, whoever asks for it: two agents that buy the same thing at the same moment write
    // the same contract, so the month pays once and one of the two receipts says it was paid.
    const purchase = { key: `${offer.offeringId}|${cap}|${charge}|${currency}`, id: randomUUID() };
    const reserved = await reserveSpending(storage, caller.ownerGhii, { amount: charge, currency, terms, ...purchase });
    if (!reserved.ok) return reserved;
    let signed = false;
    let first: boolean;
    let contract: string;
    try {
        // Another purchase may have ended between the read above and the reservation.
        const again = await contractsNow(deps, caller, offer);
        if (again.held && covers(again.held, charge)) return { ok: true, data: { contract: again.held.entitlementId } };
        if (capFor(again.own, offer, charge, currency) !== cap) return 'changed';
        const made = await accept(cap, { price: charge, currency });
        if (!made.ok) return made;
        contract = made.data.contract;
        signed = true;
    } finally {
        // Nothing was bought, by a refusal or by an error: the month gets its money back.
        first = await settleSpending(storage, caller.ownerGhii, purchase.key, purchase.id, signed);
    }
    return { ok: true, data: { contract, ...(first ? { bought } : {}) } };
}
