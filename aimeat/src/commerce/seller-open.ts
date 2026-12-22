/**
 * @file src/commerce/seller-open.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description May this seller take money now? The one question every sale asks, where it prices a
 *   line and again right before it collects.
 *
 *   A seller whose account the operator deactivated takes no payment (Jouni, 2026-12-22): nobody
 *   answers for the sale, and the credentials of the agents that would deliver it are ended. Until
 *   this file only the outside party's purchase (services/exchange/party-buy.ts), the A2A quote
 *   (services/a2a/offering.ts) and, since the same day, a call by contract (services/metered/access.ts)
 *   asked; a checkout, an app product, a card page and a renewal did not (security review portion 34,
 *   F-c8c06bc260, F-22861b3a43). The code is the one those three answer: 403 ACCOUNT_DISABLED.
 *
 *   Nothing is deleted or withdrawn, so everything sells again when the operator reactivates the
 *   account, and what a buyer paid for before stays theirs. What costs the buyer nothing is not a sale:
 *   a caller asks only for a line with a price or a pacing amount, as the contract rule does.
 *
 *   A card page can be paid after the account closed. That payment is not refused as if it had not
 *   been made: the caller asks with `paid: true`, which leaves "Nothing was charged" out of the
 *   sentence, and passes the refusal to its own refund step (late-card-page.ts refuseAfterPaidPage,
 *   session-card-page.ts).
 * @structure SELLER_CLOSED · sellerMaySell(storage, sellerGhii, opts?) · requireSellerOpen(…)
 * @usage
 *   const closed = await sellerMaySell(storage, sellerGhii); if (closed) throw closed;
 *   await requireSellerOpen(storage, sellerGhii);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-c8c06bc260, F-22861b3a43).
 */
import type { Storage } from '../storage/interface.js';
import { CommerceError } from './errors.js';
import { deactivatedSince } from '../services/account/deactivated.js';

/** The code of a sale refused because the seller's account is deactivated, the same on every surface. */
export const SELLER_CLOSED = 'ACCOUNT_DISABLED';

export interface SellerAsk {
  /** The thing for sale, as the sentence names it (default `this`). */
  what?: string;
  /** The buyer may have paid a card page already: the sentence does not say that nothing was charged. */
  paid?: boolean;
}

/** Null when the seller may take money now; otherwise the refusal, to be thrown before anything is charged. */
export async function sellerMaySell(
  storage: Pick<Storage, 'getOwner'>, sellerGhii: string, ask: SellerAsk = {},
): Promise<CommerceError | null> {
  const since = await deactivatedSince(storage, sellerGhii);
  if (!since) return null;
  return new CommerceError(SELLER_CLOSED, 403,
    `The seller is not available now: the account that sells ${ask.what ?? 'this'} was deactivated on ${since}. `
    + `${ask.paid ? '' : 'Nothing was charged. '}You can buy it again after the operator of this server reactivates that account.`);
}

/** sellerMaySell for a caller that throws. */
export async function requireSellerOpen(storage: Pick<Storage, 'getOwner'>, sellerGhii: string, ask?: SellerAsk): Promise<void> {
  const closed = await sellerMaySell(storage, sellerGhii, ask);
  if (closed) throw closed;
}
