/**
 * @file src/services/extension-access/ext-pay-token.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One-time invoke token for the priced-raw-call MONEY channel (design notes
 *   doc-r6tyr3o, decisions D1/D3). After a buyer settles `commercial.payMoney` through a checkout
 *   (kind 'ext-call'), the node mints a token bound to (buyerOwner, ext, action, currency, amount);
 *   the buyer then RETRIES the raw call with `x-aimeat-pay-token: <token>` and the paywall verifies
 *   + consumes it. Single-use (deleted on consume — the delete is the atomicity gate, so a replay
 *   loses the race) with a 5-minute TTL (storage auto-expiry). Money settlement itself is the EE
 *   payment rail; this generic token is the seam the paywall honours regardless of the rail.
 * @structure ExtPayGrant · mintExtPayToken · checkExtPayToken · consumeExtPayToken · EXT_PAY_TOKEN_TTL_MS
 * @usage
 *   const { token } = await mintExtPayToken(storage, { buyerOwner, ext, action, currency, amount });
 *   const r = await consumeExtPayToken(storage, token, { buyerOwner, ext, action });
 * @version-history
 *   2026-12-23 — The share a token carries names its checkout, its payment and a test payment, and is taken
 *     back when the sale was refunded before the call (security review portion 43, F-52cac75f0b, C1).
 *   2026-11-04 — accrueTokenShare books through settlePurchase, in one transaction (commerce/settle-purchase.ts;
 *     codebase analysis 2026-11-03, item B2).
 *   v1.3.0 — 2026-10-31 — checkExtPayToken: consume's checks without the spend, so the paywall refuses an
 *     unusable token before it charges the pacing (secaudit 2026-10-31 inv-08). consume is check + delete.
 *   v1.2.0 — 2026-10-18 — A token may carry the seller's net of its sale (`share`), and a spent token
 *     returns its grant, so the paywall splits that net by the payees the call names (Comicland v3 A-6).
 *   v1.1.0 — 2026-10-09 — consumeExtPayToken compares buyer, extension and action before it deletes,
 *     so a refused presentation leaves the buyer's token spendable (secrets audit 2026-10-09, S-3).
 *   v1.0.0 — 2026-07-17 — Initial (Phase 3 — money-channel one-time token, D1/D3)
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { DynamicDesignation, SplitResult } from '../../commerce/beneficiary-split.js';
import { settlePurchase } from '../../commerce/settle-purchase.js';
import { takeBackFromLateShare } from '../../commerce/sale-refund-books.js';
import { logger } from '../../utils/logger.js';

/** Token namespace (system-owned memory; server-side only, never client-readable). */
const NS = 'ext-pay-token';
export const EXT_PAY_TOKEN_TTL_MS = 5 * 60 * 1000;

/** What a token authorises: one call of `action` on `ext` by `buyerOwner`, paid `amount` `currency`. */
export interface ExtPayGrant {
  buyerOwner: string;
  ext: string;
  action: string;
  currency: string;
  amount: number;
  /**
   * The seller's net of this sale, when the action's split names its payees per call: it is split
   * when the token is spent, by the payees the action's result names (Comicland v3 A-6).
   */
  share?: {
    net: number; sellerGhii: string; buyerGhii: string; reference: string;
    /** The checkout, the payment provider's id of its payment, and whether the payment moved no money. */
    order?: string; payment?: string; test?: boolean;
  };
}

/**
 * Split the seller's net a spent token carries, by the payees the paid call named (a dynamic split:
 * one series' creators and translators out of one extension's sales). Out of the seller's net, never
 * added to what the buyer paid, and booked once per token (the token is the tracking code). Never
 * throws: the money moved at the checkout and the call delivered; a booking failure is logged.
 */
export async function accrueTokenShare(
  storage: Storage, grant: ExtPayGrant, token: string, designations: DynamicDesignation[] = [],
): Promise<SplitResult | null> {
  const share = grant.share;
  if (!share || share.net <= 0) return null;
  const trackingCode = `chk_tok_${token}`;
  // The token was spent when the call ran, so the purchase is delivered: this books it
  // (commerce/settle-purchase.ts).
  try {
    const settled = await settlePurchase(storage, null, {
      from: 'delivered',
      steps: [{
        books: [{
          kind: 'shares', sellerGhii: share.sellerGhii, ext: grant.ext, action: grant.action, net: share.net,
          currency: grant.currency, designations, trackingCode, buyerRef: share.buyerGhii, reference: share.reference,
          payment: share.payment, test: share.test,
        }],
        tolerant: { message: SPLIT_NOT_BOOKED, context: { ext: grant.ext, action: grant.action } },
      }],
    });
    const step = settled.steps[0];
    const split = step?.ok ? step.splits[0] ?? null : null;
    // The sale can have been refunded between the checkout and this call.
    if (split?.lines.length && share.order) {
      await takeBackFromLateShare(storage, { sellerGhii: share.sellerGhii, order: share.order, trackingCode, beneficiaries: split.lines.map(l => l.ghii) });
    }
    return split;
  } catch (err) {
    logger.error(SPLIT_NOT_BOOKED, { ext: grant.ext, action: grant.action, error: String(err) });
    return null;
  }
}

const SPLIT_NOT_BOOKED = '[ext-pay-token] the paid call\'s revenue split was not booked; the seller keeps the whole cut';

/** Mint a single-use token for a settled money payment. Returns the token + its expiry. */
export async function mintExtPayToken(storage: Storage, grant: ExtPayGrant): Promise<{ token: string; expiresAt: string }> {
  const token = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + EXT_PAY_TOKEN_TTL_MS).toISOString();
  await storage.setMemory({
    key: token,
    ownerGaii: NS,
    value: { ...grant, expiresAt },
    visibility: 'private',
    tags: [],
    ttlHours: EXT_PAY_TOKEN_TTL_MS / 3_600_000,
    version: 1,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  });
  return { token, expiresAt };
}

/**
 * The checks consumeExtPayToken makes, without spending the token: is it a live token of this buyer
 * for this action. An expired token is deleted on sight, as consume deletes it. The paywall asks this
 * before it charges the pacing and consumes the token after it (secaudit 2026-10-31 inv-08).
 */
export async function checkExtPayToken(
  storage: Storage,
  token: string | undefined,
  expect: { buyerOwner: string; ext: string; action: string },
): Promise<{ ok: true; grant: ExtPayGrant } | { ok: false; reason: string; grant?: undefined }> {
  if (!token) return { ok: false, reason: 'missing' };
  const rec = await storage.getMemory(NS, token);
  if (!rec) return { ok: false, reason: 'invalid_or_used' };
  const g = rec.value as ExtPayGrant & { expiresAt: string };
  if (!g || typeof g.expiresAt !== 'string' || new Date(g.expiresAt).getTime() < Date.now()) {
    await storage.deleteMemory(NS, token);
    return { ok: false, reason: 'expired' };
  }
  if (g.buyerOwner !== expect.buyerOwner || g.ext !== expect.ext || g.action !== expect.action) {
    return { ok: false, reason: 'mismatch' };
  }
  return { ok: true, grant: g };
}

/**
 * Verify + CONSUME a token. The binding is checked FIRST: a token presented by anybody but its buyer,
 * or for another extension or action, is refused and left exactly as it was, so whoever holds the
 * string cannot burn the call the buyer paid for (secrets audit 2026-10-09, S-3). Only a matching
 * token is deleted, and the delete result is the single-use gate: a concurrent replay that loses the
 * delete race is refused. An expired token is deleted on sight, since nobody can spend it any more.
 */
export async function consumeExtPayToken(
  storage: Storage,
  token: string | undefined,
  expect: { buyerOwner: string; ext: string; action: string },
): Promise<{ ok: boolean; reason?: string; grant?: ExtPayGrant }> {
  const checked = await checkExtPayToken(storage, token, expect);
  if (!checked.ok || !token) return checked;
  const g = checked.grant;
  // Single-use gate: whoever deletes it wins; a racing replay gets deleted=false.
  const deleted = await storage.deleteMemory(NS, token);
  if (!deleted) return { ok: false, reason: 'replayed' };
  return { ok: true, grant: g };
}
