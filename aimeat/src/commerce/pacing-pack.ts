/**
 * @file src/commerce/pacing-pack.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Buying pacing capacity with money (Jouni 2026-10-11, decision-buying-pacing-capacity-
 *   with-money-is-built-now-a-money-price). A morsel is never a price, but morsels may be bought: when a
 *   user has spent their daily allowance, the operator can sell them more pacing capacity. The operator
 *   sets a pack (AIMEAT_PACING_PACK_MORSELS morsels for AIMEAT_PACING_PACK_PRICE micro-units of
 *   AIMEAT_PACING_PACK_CURRENCY); it is off while either number is 0.
 *
 *   The pack is an ordinary checkout line `{ kind: 'pacing-pack', quantity }`, paid through a money
 *   handler on the operator's own payment account like any other sale. Fulfilment adds the morsels to
 *   the buyer's owner balance, inside the node's daily mint ceiling (AIMEAT_MAX_OPERATOR_MINT_PER_DAY,
 *   counted together with operator mints), so a sale cannot print more than the operator could. A full
 *   refund of the payment takes the pack's morsels back, as far as they are still on the balance
 *   (membership-end.ts reads the seller's note of the payment and calls reversePacingPack).
 * @structure pacingPackOffer · insufficientMorselsMessage · pacingPackSellableResolver · reversePacingPack
 * @version-history
 *   2026-12-25 — Two reports of one refund at the same moment: the second answers false, as a later one
 *     does, and takes nothing (security review portion 60; the ledger's id is unique on PostgreSQL too).
 *   2026-12-22 — The ceiling's sum and the credit are one act, and a refund of the payment takes the
 *     morsels back (security review portion 34, F-1cfb949def).
 *   2026-10-15 — The daily ceiling is addedToday (services/morsel/mint-ceiling.ts), the one the operator mint
 *     reads too, summed by the database (feature-list audit 176).
 *   v1.0.0 — 2026-10-11 — Initial (wish-tarjouksella-rahahinta-ja-tahdistus-morselhinnat-tahdistukse).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Sellable } from './types.js';
import { CommerceError } from './errors.js';
import { listPaymentHandlers } from './payment-handlers.js';
import { formatMoneyMajor, isSupportedMoneyCurrency } from './money.js';
import { resolveOperatorFeeGhii } from '../services/morsel/marketplace-fee.js';
import { localAccountName } from '../utils/gaii.js';
import { addWithinCeiling } from '../services/morsel/mint-ceiling.js';
import { noteSubscriptionCharge } from './charge-index.js';
import { isUniqueViolation } from '../services/agent-tasks/commission-dedupe.js';

export const PACING_PACK_KIND = 'pacing-pack';

/** The pack this node sells, or null when it sells none. */
export function pacingPackOffer(config: AimeatConfig): {
  morsels: number; price: { amount: number; currency: string }; checkout_item: { kind: string; quantity: number };
} | null {
  const morsels = config.pacingPackMorsels ?? 0;
  const amount = config.pacingPackPrice ?? 0;
  const currency = config.pacingPackCurrency ?? 'EUR';
  if (!(morsels > 0) || !(amount > 0) || !isSupportedMoneyCurrency(currency)) return null;
  return { morsels, price: { amount, currency }, checkout_item: { kind: PACING_PACK_KIND, quantity: 1 } };
}

/** What a 402 says when a use needs more morsels than the payer has: how to get more. */
export function insufficientMorselsMessage(config: AimeatConfig, needed: number): string {
  const pack = pacingPackOffer(config);
  const buy = pack
    ? ` or buy pacing capacity from the operator: ${pack.morsels} morsels for ${formatMoneyMajor(pack.price.amount)} ${pack.price.currency} (checkout item { kind: "${PACING_PACK_KIND}" })`
    : ' or ask the operator of this node';
  return `This use needs ${needed} morsels of pacing and your balance does not cover it. Get more with the daily allowance (POST /v1/wallet/request),${buy}. Morsels pace how fast anything is used; they are not a price.`;
}

/**
 * The checkout resolver for `{ kind: 'pacing-pack', quantity }`. The seller is the operator. Its shape is
 * the SellableResolver interface, written out here because sellable-resolvers.ts re-exports this
 * function for the route loader and an import back would be a cycle.
 */
export function pacingPackSellableResolver(): {
  kind: string;
  resolve(storage: Storage, config: AimeatConfig, ref: { currency?: string }, buyerOwner: string): Promise<Sellable>;
} {
  return {
    kind: PACING_PACK_KIND,
    async resolve(storage, config, ref, buyerOwner) {
      const pack = pacingPackOffer(config);
      if (!pack) throw new CommerceError('PACING_PACK_UNAVAILABLE', 404, 'This node does not sell pacing capacity. Morsels come from the daily allowance (POST /v1/wallet/request).');
      const currency = ref.currency ?? pack.price.currency;
      if (currency !== pack.price.currency) {
        throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `The pacing pack is sold in ${pack.price.currency}; open the checkout with currency ${pack.price.currency}.`);
      }
      if (!listPaymentHandlers().some((h) => h.currencies.includes(currency))) {
        throw new CommerceError('CURRENCY_NOT_SUPPORTED', 422, `No payment handler on this node settles ${currency}`);
      }
      const sellerGhii = await resolveOperatorFeeGhii(storage, config);
      if (!sellerGhii) throw new CommerceError('PACING_PACK_UNAVAILABLE', 409, 'This node has no operator account to sell pacing capacity.');
      const sellerOwner = localAccountName(sellerGhii);
      if (sellerOwner === localAccountName(buyerOwner)) {
        throw new CommerceError('SELF_PURCHASE', 422, 'The operator adds morsels with a mint (POST /v1/admin/mint), not by buying them.');
      }
      const psp = (await storage.getMemory(sellerGhii, 'commerce.psp'))?.value ?? undefined;
      return {
        kind: PACING_PACK_KIND, agentGaii: 'node', agentName: PACING_PACK_KIND, offerId: 'pack',
        title: `Pacing capacity: ${pack.morsels} morsels`, sellerOwner, sellerGhii,
        unitPrice: pack.price.amount, tollMorsels: 0, psp,
        async fulfill(ctx, { session, item, payment }) {
          const morsels = pack.morsels * Math.max(1, item.quantity);
          // The refund of the payment names it, and this note leads to the sale (reversePacingPack).
          if (payment?.trackingCode) {
            await noteSubscriptionCharge(ctx.storage, sellerGhii, payment.trackingCode, { buyer: session.buyerGhii, ext: PACING_PACK_KIND, plan: session.id });
          }
          // The one ceiling mints and sales share: the sum and the credit are one act (services/morsel/mint-ceiling.ts).
          const adding = await addWithinCeiling(ctx.storage, ctx.config.maxOperatorMintPerDay, morsels, () => ctx.storage.transaction(async () => {
            await ctx.storage.creditBalance(session.buyerGhii, morsels);
            await ctx.storage.addTransaction({
              id: `pack-${randomUUID()}`, gaii: session.buyerGhii, type: SOLD, amount: morsels,
              counterpartyGaii: sellerGhii, trackingCode: saleCode(session.id), timestamp: new Date().toISOString(),
            });
          }));
          if (!adding.added) throw ceilingRefusal(ctx.config);
          return { result: { morsels_added: morsels } };
        },
      };
    },
  };
}

const ceilingRefusal = (config: AimeatConfig): CommerceError =>
  new CommerceError('PACING_PACK_CAP', 429, `The node adds at most ${config.maxOperatorMintPerDay} morsels a day, and today's limit is reached. Try again tomorrow.`);

/** The ledger types of a sold pack and of one whose payment went back. */
const SOLD = 'pacing_pack';
const RETURNED = 'pacing_pack_refund';
const saleCode = (sessionId: string): string => `pacing-pack:${sessionId}`;

/**
 * The payment for a pack went back to the buyer in full, so the pack's morsels leave the balance: all of
 * them, or what is left when some are used already. The ledger says the sale was made and who sold it; the
 * note that led here (charge-index.ts) is no proof. Done once for a sale. Answers whether it did.
 */
export async function reversePacingPack(storage: Storage, sellerGhii: string, sale: { buyer: string; session: string }): Promise<boolean> {
  const sold = await storage.findTransactionByTrackingCode(sale.buyer, saleCode(sale.session), SOLD);
  if (!sold || sold.counterpartyGaii !== sellerGhii || !(sold.amount > 0)) return false;
  for (;;) {
    if (await storage.findTransactionByTrackingCode(sale.buyer, saleCode(sale.session), RETURNED)) return false;
    const balance = (await storage.getGHII(sale.buyer))?.morselBalance;
    if (balance === undefined) return false;
    const taken = Math.min(sold.amount, Math.max(0, Math.floor(balance)));
    const done = await storage.transaction(async () => {
      if (!(await storage.debitBalance(sale.buyer, taken))) return false;
      // Its id names the sale, so a second report of the same refund at the same moment is refused here.
      await storage.addTransaction({
        id: `pack-refund-${sale.session}`, gaii: sale.buyer, type: RETURNED, amount: 0 - taken,
        counterpartyGaii: sellerGhii, trackingCode: saleCode(sale.session), timestamp: new Date().toISOString(),
      });
      return true;
    }).catch((err: unknown) => {
      // The other report wrote the row first: its transaction took the morsels, and this one took nothing.
      if (isUniqueViolation(err)) return null;
      throw err;
    });
    if (done === null) return false;
    // The balance went down between the read and the debit: what is left now is taken.
    if (done) return true;
  }
}
