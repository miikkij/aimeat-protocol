/**
 * @file public/views/home/place-buyer.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who on a node the store sold is its buyer. The buyer's account is the place's operator
 *   account; a person the buyer invited signs in to an ordinary account on the same node. What the
 *   buyer bought (the plan, the orders and invoices, the AI credit, the build code of "Rakennamme
 *   kanssasi") is the buyer's alone, so the home shows it to the buyer and never to a member.
 *
 *   WHY. On 2026-12-02 the Solo purchase walk invited a spouse to the place, and her first home said
 *   "You bought AIMEAT Solo", showed the owner's build code, "Orders and invoices" and the AI credit
 *   (wish-j-senen-koti-n-ytt-omistajan-oston-rakennuskoodin-ja-saldon). The server refuses a member the
 *   build request too (services/builder/with-you.ts buyerOnly); this is the page's half.
 * @structure placeBuyer(session)
 * @usage if (placeBuyer(session)) { … the plan, the orders, the credit … }
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { customerNode } from '/js/site.js';

/**
 * True when this is a node the store sold and the signed-in person bought it: their session holds the
 * operator role, which only the buyer's account has on such a node.
 * @param {{ roles?: string[] } | null | undefined} session
 * @returns {boolean}
 */
export function placeBuyer(session) {
  return customerNode() && Array.isArray(session?.roles) && session.roles.includes('operator');
}
