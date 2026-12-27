/**
 * @file src/services/publish-decisions/internal/apply-card-adult.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The buyer confirmed "I paid with my own card" for a credit card payment that only the
 *   seller's own Stripe account attests (commerce/card-adult-ask.ts filed the question): the buyer is
 *   recorded as a verified adult by the credit card method. Refused before it writes when the one who
 *   pressed is not the buyer signed in themselves (policy.ts refuses that first; this is the second
 *   check), and ended `outdated` when the buyer has been recorded as an adult since the question.
 *   Not confirming writes nothing, so the kind has no decliner.
 * @structure applyCardAdultConfirm
 * @usage registered in appliers.ts under the kind 'card-adult-confirm'
 * @version-history
 *   v1.0.0 -- 2026-10-30 -- Initial (secaudit2026oct26 round 8c, commerce-07,
 *     commerce/stripe-checkout-complete:seller-paid-session-records-buyer-adult).
 *   2026-12-26 -- The record is written only while the buyer's account stands (security review portion 66,
 *     F-b4a1c094fe).
 */
import { accountsNow } from '../../account/late-write.js';
import { readAdult, recordAdult } from '../../account-facts/adult-assurance.js';
import type { PublishApplyResult, PublishDecidedBy, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';

export async function applyCardAdultConfirm(
  ctx: PublishStoreCtx, ownerGhii: string, _request: PublishRequest, decided?: PublishDecidedBy,
): Promise<PublishApplyResult> {
  if (!decided || decided.kind !== 'human' || decided.by !== ownerGhii) {
    return { ok: false, reason: 'only the account holder, signed in themselves, can confirm the card they paid with' };
  }
  const accounts = await accountsNow(ctx.storage, ownerGhii);
  if ((await readAdult(ctx.storage, ownerGhii)).verified) {
    return { ok: false, reason: 'you are already recorded as a verified adult on this server' };
  }
  // An account erased since then gets no record: the next person to register the name would have it.
  await accounts.write(() => recordAdult(ctx.storage, ownerGhii, 'credit-card'));
  return { ok: true };
}
