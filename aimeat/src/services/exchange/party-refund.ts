/**
 * @file src/services/exchange/party-refund.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A full refund of the payment for a data package a buyer without an account bought
 *   (party-buy.ts) ends what that payment bought, and nothing else.
 *
 *   WHAT GOES. The months or the reads the purchase added leave the party's contract. What other
 *   purchases of the same party added stays, and so do its share and its key while something is left.
 *   With nothing left the contract is revoked and its share ends, so the next read is refused.
 *
 *   ONCE. The purchase record (`party-purchases.<month>`) is marked before the contract is changed and
 *   marked done after it. The contract names the purchases it holds (`prepaidSales`), so a refund that
 *   stopped in between is finished by Stripe's next delivery of it and takes nothing twice.
 *
 *   A refund of one part leaves the purchase as it is, as every other kind of sale does.
 * @structure endPartyPurchasesByCharge
 * @usage const ended = await endPartyPurchasesByCharge(storage, config, sellerGhii, ['pi_…']);
 * @version-history
 *   2026-12-23 — The end of the contract is part of the change that takes the reads back, and its shares end in
 *     the same transaction: a purchase delivered in between lost what it paid for (security review portion 48).
 *   v1.0.0 — 2026-12-22 — Initial: a refunded purchase kept its reads (security review portion 34, coherence C3).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PartyPurchase } from './party-buy.js';
import { PER_MONTH_SECONDS } from './datapackage.js';
import { changeEntitlement, listEntitlementsByConsumer, noteContractEnded, withoutPrepaid, type PricingSpec } from '../metered/entitlements.js';
import { findPartyByUid } from '../parties/store.js';
import { partyRefOf } from '../parties/contract.js';
import { noteSharesEnded, revokeShares, shareMetaOf } from '../parties/shares.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';

const PREFIX = 'party-purchases.';

/** A purchase with its refund: `refunding` while its end is made, `refundedAt` when it is done. */
type RefundedPurchase = PartyPurchase & { refunding?: string; refundedAt?: string };
type Month = { purchases: RefundedPurchase[] };
const parse = (v: unknown): Month => ({ purchases: Array.isArray((v as Month | null | undefined)?.purchases) ? (v as Month).purchases : [] });

/** Whether prepaid pricing holds nothing any more. */
function spent(p: PricingSpec): boolean {
  if (p.model === 'bundle') return p.callsRemaining <= 0;
  return p.model === 'subscription' && Date.parse(p.validUntil) <= Date.now();
}

/** Take one purchase out of its party's contract. `again`: an earlier try of the same refund may have done it. */
async function takeBack(storage: Storage, config: AimeatConfig, sellerGhii: string, p: RefundedPurchase, again: boolean): Promise<void> {
  const party = p.partyUid ? await findPartyByUid(storage, sellerGhii, p.partyUid) : undefined;
  // A removed party's contract and shares ended with it.
  if (!party) return;
  const ref = partyRefOf(p.providerOwner, party.name, config.nodeId);
  const held = (await listEntitlementsByConsumer(storage, ref)).find(e => e.entitlementId === p.entitlementId && e.state !== 'revoked');
  if (!held) return;
  const added = p.model === 'per_month' ? { ms: p.quantity * PER_MONTH_SECONDS * 1000 } : { calls: p.quantity };
  const model = p.model === 'per_month' ? 'subscription' : 'bundle';
  const slot = { consumerGaii: ref, ext: held.ext, action: held.action };
  // The reads leave, and with nothing left the contract ends, in one change; its shares end in the same
  // transaction. A purchase of the party that is delivered at this moment comes before that change, and what
  // it paid for stays, or after it, and it makes a contract and a share of its own.
  const ended = await storage.transaction(async () => {
    const now = await changeEntitlement(storage, slot, live => {
      // Another plan took this one's place, so nothing of this purchase is in the contract.
      if (!live || live.state === 'revoked' || live.entitlementId !== held.entitlementId || live.pricing.model !== model) return null;
      const taken = again && !live.prepaidSales?.includes(p.id);
      const pricing = taken ? live.pricing : withoutPrepaid(live.pricing, added, Date.now());
      if (taken && !spent(pricing)) return null;
      return {
        ...live, pricing, prepaidSales: live.prepaidSales?.filter(s => s !== p.id), updatedAt: new Date().toISOString(),
        ...(spent(pricing) ? { state: 'revoked' as const } : {}),
      };
    });
    if (now?.state !== 'revoked') return null;
    const shares = await revokeShares(storage, sellerGhii, c => shareMetaOf(c).contract?.entitlementId === held.entitlementId, 'The payment for this data package was refunded.');
    return { contract: now, shares };
  });
  if (!ended) return;
  await noteContractEnded(storage, ended.contract);
  await noteSharesEnded(storage, sellerGhii, ended.shares);
}

/** Change one purchase of the month record. */
function change(storage: Storage, sellerGhii: string, key: string, id: string, next: (p: RefundedPurchase) => RefundedPurchase): Promise<Month> {
  return updateRecord<Month>(storage, sellerGhii, key, parse, cur => (cur.purchases.some(p => p.id === id)
    ? { purchases: cur.purchases.map(p => (p.id === id ? next(p) : p)) } : UNCHANGED), { tag: 'party-purchases' });
}

/**
 * End every purchase of a buyer without an account that one of `refs` paid for, among the sales of
 * `sellerGhii`. Answers how many ended. Throws when one could not be ended now, so that the provider
 * reports the refund again.
 */
export async function endPartyPurchasesByCharge(storage: Storage, config: AimeatConfig, sellerGhii: string, refs: string[]): Promise<number> {
  const wanted = new Set(refs.filter(Boolean));
  if (!wanted.size) return 0;
  let ended = 0;
  for (const row of await storage.listMemory(sellerGhii, { prefix: PREFIX })) {
    for (const p of parse(row.value).purchases) {
      if (p.status !== 'completed' || p.refundedAt || !p.trackingCode || !wanted.has(p.trackingCode)) continue;
      const again = !!p.refunding;
      if (!again) await change(storage, sellerGhii, row.key, p.id, cur => ({ ...cur, refunding: new Date().toISOString() }));
      await takeBack(storage, config, sellerGhii, p, again);
      await change(storage, sellerGhii, row.key, p.id, cur => ({ ...cur, refundedAt: new Date().toISOString(), refunding: undefined }));
      ended++;
    }
  }
  if (ended) emitChange('consent', sellerGhii);
  return ended;
}
