/**
 * @file src/commerce/beneficiary-outside.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A beneficiary share the provider paid outside this node, for example by bank transfer
 *   (Jouni, 2026-12-24). The only way a share became `paid` was the x402 payout, so on a node without
 *   stablecoin payments a share that was paid stayed an open debt in both books.
 *
 *   THE PROVIDER'S WORD, WITH A REFERENCE. The node saw no transfer, so the mark says who wrote it, when,
 *   and the reference the beneficiary can look for in their own account. The beneficiary gets a notice and
 *   sees the mark on the share.
 *
 *   THE BENEFICIARY MAY SAY THE MONEY DID NOT ARRIVE. The share is then released and owed again, in the
 *   beneficiary's payable list and in the provider's payout quote, the mark keeps the answer, and the
 *   provider gets a notice. The provider may give another reference, or pay another way. The node does not
 *   decide who is right.
 *
 *   A share that is still accrued is released first, through the same function as a release, so the
 *   verification of the beneficiary is asked here too. A share an x402 payout holds, or may have paid, is
 *   refused: that payout is closed first (beneficiary-payout-hold.ts).
 * @structure markSharePaidOutside · contestSharePaidOutside · outsideAnswer
 * @usage
 *   const r = await markSharePaidOutside(storage, config, { providerGhii, beneficiaryGhii, trackingCode, reference, by });
 *   if (!r.ok) return res.status(r.status).json(error(config.nodeId, r.code, r.message));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { notify } from '../services/notify.js';
import {
  contestEntryPaidOutside, entryView, markEntryPaidOutside, readShare, OUTSIDE_RAIL, type BeneficiaryEntry,
} from './beneficiary-book.js';
import { heldTrackingCodes, openPayoutHolds } from './beneficiary-payout-hold.js';
import { releaseBeneficiaryShare } from './beneficiary-release.js';

/** Where both notices lead: the wallet lists the shares owed to a person and the shares they owe. */
const WALLET_LINK = '/v1/profile?tab=wallet';
export const OUTSIDE_REFERENCE_MAX = 200;
export const OUTSIDE_REASON_MAX = 500;

export type OutsideRefusal = { ok: false; status: 400 | 404 | 409; code: string; message: string };
/** `already` says that the share was in this state before, and nothing was written or sent. */
export type OutsideResult = { ok: true; entry: BeneficiaryEntry; already: boolean } | OutsideRefusal;

const refuse = (status: 400 | 404 | 409, code: string, message: string): OutsideRefusal => ({ ok: false, status, code, message });

/** "12.34 EUR", with four decimals under one cent, because one call's share is often less. */
function amountWords(e: BeneficiaryEntry): string {
  const v = e.amount / 1_000_000;
  return `${v.toFixed(v > 0 && v < 0.01 ? 4 : 2)} ${e.currency}${e.test ? ' (test)' : ''}`;
}

/** The provider paid one share outside this node. The same mark sent again changes nothing. */
export async function markSharePaidOutside(
  storage: Storage, config: AimeatConfig,
  args: { providerGhii: string; beneficiaryGhii: string; trackingCode: string; reference: string; by: string },
): Promise<OutsideResult> {
  const reference = args.reference.trim();
  if (!args.trackingCode || !args.beneficiaryGhii) {
    return refuse(400, 'INVALID_INPUT', 'Name the share: `tracking_code` and `beneficiary` (both are in the list of what you owe).');
  }
  if (!reference || reference.length > OUTSIDE_REFERENCE_MAX) {
    return refuse(400, 'INVALID_INPUT', `Give the reference of the payment, 1 to ${OUTSIDE_REFERENCE_MAX} characters: a bank reference or an invoice number. The beneficiary looks for it in their own account.`);
  }
  const { providerGhii, beneficiaryGhii, trackingCode } = args;
  // The release and the mark together or neither: a refused mark leaves an accrued share accrued.
  const out = await storage.transaction(async (): Promise<OutsideResult> => {
    const share = await readShare(storage, beneficiaryGhii, trackingCode, providerGhii);
    if (!share) return refuse(404, 'NOT_FOUND', 'You owe this beneficiary no share under that tracking code.');
    if (share.status === 'reversed') return refuse(409, 'SHARE_REVERSED', 'The sale this share came from was refunded, so nothing is owed for it.');
    if (share.status === 'paid') {
      if (share.payoutRail === OUTSIDE_RAIL && share.payoutReference === reference) return { ok: true, entry: share, already: true };
      return refuse(409, 'ALREADY_PAID', `This share is paid already${share.payoutReference ? `, with the reference ${share.payoutReference}` : ''}.`);
    }
    const holds = await openPayoutHolds(storage, providerGhii, beneficiaryGhii, share.currency);
    if (share.payoutClaim || heldTrackingCodes(holds).has(trackingCode)) return payoutOpen();
    if (share.status === 'accrued') {
      const released = await releaseBeneficiaryShare(storage, config, { providerGhii, beneficiaryGhii, trackingCode });
      if (!released.ok) return refuse(409, released.reason, released.message);
    }
    const entry = await markEntryPaidOutside(storage, { beneficiaryGhii, fromGhii: providerGhii, trackingCode, reference, by: args.by });
    // Another request changed the share after it was read above: a payout claimed it, or a refund came.
    return entry ? { ok: true, entry, already: false } : payoutOpen();
  });
  if (!out.ok || out.already) return out;
  const amount = amountWords(out.entry);
  // notify() is best-effort and never throws.
  await notify(storage, beneficiaryGhii, {
    type: 'share_paid_outside',
    title: `${providerGhii} says they paid you ${amount}`,
    body: `The payment was made outside this server, so the server has not seen it. Look for the reference ${reference} in your account. If the money did not arrive, say so in your wallet, and the share is owed to you again.`,
    i18n: { key: 'share_paid_outside', vars: { amount, provider: providerGhii, reference } },
    link: WALLET_LINK,
  });
  return out;
}

/** What REST and MCP answer for both acts: the share as both sides read it, and what happens next. */
export function outsideAnswer(r: { entry: BeneficiaryEntry; already: boolean }, a: { beneficiary: string; provider: string; trackingCode: string }): Record<string, unknown> {
  const contested = r.entry.status === 'released';
  return {
    beneficiary: a.beneficiary, provider: a.provider, already: r.already,
    entry: entryView({ ...r.entry, trackingCode: a.trackingCode }),
    note: contested
      ? 'The share is released and owed again. The provider was told, and can give another reference or pay another way.'
      : 'The share reads paid in both books. The server has not seen the payment: the beneficiary was told, and can say that the money did not arrive.',
  };
}

const payoutOpen = (): OutsideRefusal => refuse(409, 'PAYOUT_IN_PROGRESS',
  'A stablecoin payout covers this share, and it is not known yet whether it arrived. Close that payout first: '
  + 'GET /v1/commerce/beneficiary/payout names it, and possible_payment_not_arrived with its nonce closes it.');

/** The beneficiary did not get the money the provider marked as paid outside: the share is owed again. */
export async function contestSharePaidOutside(
  storage: Storage,
  args: { beneficiaryGhii: string; providerGhii: string; trackingCode: string; reason?: string; by: string },
): Promise<OutsideResult> {
  const reason = args.reason?.trim() || undefined;
  if (!args.trackingCode || !args.providerGhii) {
    return refuse(400, 'INVALID_INPUT', 'Name the share: `tracking_code`, and `provider`, the one who marked it paid (`from` in your earnings).');
  }
  if (reason && reason.length > OUTSIDE_REASON_MAX) return refuse(400, 'INVALID_INPUT', `The reason may have at most ${OUTSIDE_REASON_MAX} characters.`);
  const { beneficiaryGhii, providerGhii, trackingCode } = args;
  const entry = await contestEntryPaidOutside(storage, { beneficiaryGhii, fromGhii: providerGhii, trackingCode, reason, by: args.by });
  if (!entry) {
    const share = await readShare(storage, beneficiaryGhii, trackingCode, providerGhii);
    if (!share) return refuse(404, 'NOT_FOUND', 'This provider owes you no share under that tracking code.');
    if (share.status === 'released' && share.outsideMarks?.at(-1)?.contested) return { ok: true, entry: share, already: true };
    return refuse(409, 'NOT_PAID_OUTSIDE', share.status === 'paid'
      ? 'This share was paid with a stablecoin transfer, which the chain shows. Only a payment the provider marked as made outside this server can be contested.'
      : 'The provider has not marked this share as paid, so there is nothing to contest.');
  }
  const amount = amountWords(entry);
  const reference = entry.outsideMarks?.at(-1)?.reference ?? '';
  await notify(storage, providerGhii, {
    type: 'share_payment_contested',
    title: `${beneficiaryGhii} says ${amount} did not arrive`,
    body: `You marked this share as paid outside this server with the reference ${reference}. The receiver says the money did not arrive${reason ? `: ${reason}` : '.'} The share is open again. Check the payment, then mark it as paid with a reference or pay it another way.`,
    i18n: { key: reason ? 'share_payment_contested_reason' : 'share_payment_contested', vars: { amount, beneficiary: beneficiaryGhii, reference, ...(reason ? { reason } : {}) } },
    link: WALLET_LINK,
  });
  return { ok: true, entry, already: false };
}
