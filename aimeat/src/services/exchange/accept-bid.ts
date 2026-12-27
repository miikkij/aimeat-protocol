/**
 * @file src/services/exchange/accept-bid.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A requester accepts one bid on their need: the bid becomes a metered contract, and the bid
 *   and the need are settled. Written once for POST /v1/exchange/needs/:id/bids/:bidId/accept and
 *   aimeat_exchange_bid_accept, the ownership of the need included.
 *
 *   THE BID IS ONE SELLER'S PROMISE AT ONE PRICE. The contract is made only when the bidder still owns the
 *   extension, the need is open and the price is the one the bid was placed at. Each of these was asked when
 *   the bid was placed and not when it was accepted, so a requester could sign with whoever held the
 *   extension's name by then, and at whatever the action cost by then (security review portion 36,
 *   F-473031f060, F-1a61486a1b). Every other rule is signContract's (./accept.ts), the one an offering's
 *   acceptance answers to.
 *
 *   ONE NEED, ONE ACCEPTED BID. The need goes from open to matched on its stored version, as the last step
 *   before the contract is written, so two acceptances at once make one contract. A contract that could not
 *   be written opens the need again.
 * @structure acceptBid(deps, input) → AcceptBidResult
 * @usage
 *   const out = await acceptBid({ storage, config }, { needId, bidId, consumerGaii, owner, capUnits });
 *   if (!out.ok) → answer out.status with out.code and out.message
 * @version-history
 *   2026-12-27 — The bid of a closed account is not accepted: it reads as no bid (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-22 — acceptBid moved here from ./market.ts and onto signContract; the owner of the
 *     extension, the state of the need, the unit of its budget and the price of the bid are asked (F-473031f060).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { ownerWithheld } from '../../storage/withheld.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { resolveExtActionPricing } from './internal/action-pricing.js';
import { signContract, type AcceptRefusal } from './accept.js';
import { getBid, getNeed, bidRow, needRow, type Bid, type Need } from './market.js';

type Deps = { storage: Storage; config: AimeatConfig };

export type AcceptBidResult =
  | { ok: true; entitlementId: string; ext: string; action: string; unit: string; pricing: unknown }
  | AcceptRefusal;

const refuse = (status: number, code: string, message: string): AcceptRefusal => ({ ok: false, status, code, message });

/** Change the stored need on its version; `change` answers null to leave it. True when it was written. */
async function changeNeed(storage: Storage, need: Need, change: (cur: Need) => Need | null): Promise<boolean> {
  const row = needRow(need);
  let wrote = false;
  await updateRecord<Need | null>(storage, row.owner, row.key, v => (v ?? null) as Need | null, (cur) => {
    const next = cur ? change(cur) : null;
    wrote = !!next;
    return next ?? UNCHANGED;
  }, { tag: row.tag, visibility: 'public' });
  return wrote;
}

export async function acceptBid({ storage, config }: Deps, input: {
  needId: string; bidId: string;
  /** The caller's resolved identity (the consumer) and its account name: the need's requester. */
  consumerGaii: string; owner: string; capUnits?: number | null;
}): Promise<AcceptBidResult> {
  const n = await getNeed(storage, input.needId);
  if (!n || n.requesterOwner !== input.owner) return refuse(404, 'NOT_FOUND', 'No such need of yours');
  const bid = await getBid(storage, n.needId, input.bidId);
  if (!bid || bid.state !== 'open' || ownerWithheld(bid.bidderGhii)) return refuse(404, 'NOT_FOUND', 'No such open bid');
  const closed = (state: string) => refuse(409, 'NEED_CLOSED', `This need is ${state}, so no bid on it can be accepted. Post a new need, or accept the seller's offering.`);
  if (n.state !== 'open') return closed(n.state);

  const extRec = await storage.getExtension(bid.ext);
  const act = extRec?.actions.find(a => a.id === bid.action);
  if (!extRec || !act) return refuse(404, 'NOT_FOUND', 'Bid capability no longer exists');
  if (extRec.installedBy !== bid.bidderOwner) {
    return refuse(409, 'BIDDER_CHANGED', `"${bid.ext}" is not ${bid.bidderOwner}'s any more, so this bid cannot be accepted. `
      + 'Nothing was accepted. Choose another bid, or ask for a new one.');
  }
  const priced = resolveExtActionPricing(act, bid.planId);
  if (!priced.ok) return refuse(400, priced.code, priced.message);

  // The need's own budget is the cap when the caller states none, and only in the unit it was stated in.
  if (typeof input.capUnits !== 'number' && n.budgetCap !== null && n.budgetUnit && n.budgetUnit !== priced.unit) {
    return refuse(400, 'BUDGET_UNIT_MISMATCH', `The need states its budget ${n.budgetUnit === 'money' ? 'in money' : 'in morsels of pacing'}, and this bid is `
      + `${priced.unit === 'money' ? `priced in ${priced.currency ?? 'EUR'}` : 'free, with an amount of pacing for each call'}. Accept it with cap_units, the budget in the unit of the bid.`);
  }

  let claimed = false;
  try {
    const out = await signContract({ storage, config }, {
      consumerGaii: input.consumerGaii, owner: input.owner, appId: n.appId,
      capUnits: input.capUnits ?? n.budgetCap, contractRef: `bid:${bid.bidId}`,
      terms: { ...priced, providerGhii: `${extRec.installedBy}@${config.nodeId}`, ext: bid.ext, action: bid.action, capabilityLabel: `${bid.ext}/${bid.action}` },
      // The price the bid was placed at. A bid from before it was kept has none, and is accepted at the present price.
      expected: bid.price === undefined ? null
        : bid.price ? { price: bid.price.amount, currency: bid.price.currency, plan: bid.price.plan } : { price: 0 },
      team: {
        parts: { need: input.needId, bid: input.bidId, cap: input.capUnits ?? n.budgetCap },
        summary: `accept the bid ${input.bidId} for ${bid.ext}/${bid.action}`,
      },
      claim: async () => {
        claimed = await changeNeed(storage, n, cur => (cur.state === 'open'
          ? { ...cur, state: 'matched', matchedBid: bid.bidId, updatedAt: new Date().toISOString() } : null));
        return claimed ? null : closed('matched or closed already');
      },
    });
    if (!out.ok) return out;
    await settleBid(storage, bid);
    const ent = out.entitlement;
    return { ok: true, entitlementId: ent.entitlementId, ext: ent.ext, action: ent.action, unit: ent.unit, pricing: ent.pricing };
  } catch (err) {
    // No contract was written: the need is open again for this bid or another one.
    if (claimed) {
      await changeNeed(storage, n, cur => (cur.state === 'matched' && cur.matchedBid === bid.bidId
        ? { ...cur, state: 'open', matchedBid: undefined, updatedAt: new Date().toISOString() } : null));
    }
    throw err;
  }
}

/** Mark the bid accepted. The other bids stay for the record. The contract stands already, so a failure is logged. */
async function settleBid(storage: Storage, bid: Bid): Promise<void> {
  const row = bidRow(bid);
  try {
    await updateRecord<Bid | null>(storage, row.owner, row.key, v => (v ?? null) as Bid | null,
      cur => (cur ? { ...cur, state: 'accepted' } : UNCHANGED), { tag: row.tag, visibility: 'public' });
  } catch (err) {
    logger.warn('accept-bid: the contract is made, and its bid still reads open', { bidId: bid.bidId, error: String(err) });
  }
}
