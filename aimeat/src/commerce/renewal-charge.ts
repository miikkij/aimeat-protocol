/**
 * @file src/commerce/renewal-charge.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the two renewal jobs do the same way before and at the charge: a subscription's
 *   (commerce/subscriptions.ts: an extension's plan and an app's membership) and a package's update
 *   service (services/packages/sale/package-renewals.ts). The rest is each job's own.
 *
 *   WHEN. A kept card is charged three days before the paid period ends. Three states keep a renewal due
 *   after that date: it waited for a closed account, the provider has not said what came of its charge, or
 *   the process that charged stopped before it wrote what came of it.
 *
 *   A CLOSED ACCOUNT. Nothing is sold for a seller whose account is deactivated, and a deactivated
 *   buyer's card is not charged (Jouni, 2026-12-22). Such a renewal WAITS: nothing is charged, the paid
 *   period runs to its own date, and the wait is kept on the record. When the account is active again
 *   within RENEWAL_WAIT_DAYS after that date, the next daily run renews and the new period starts that
 *   day. After it the subscription has ended, and it can be bought again. A subscription waits the same way
 *   while only its owner opens the app it is for (commerce/subscriptions.ts; Jouni, 2026-12-28).
 *
 *   AN UNKNOWN ANSWER. When the provider does not say whether it charged (PossiblePaymentError), the
 *   payment is recorded for the seller and the operator, the subscription keeps what it has, and the
 *   next daily run asks about the SAME charge before it makes one (`again`), for the amount and the
 *   period of the first try, up to PENDING_DAYS after the paid period ended. The answer closes the record.
 *
 *   AN AGENT'S LIMIT. A renewal of what an agent bought is reserved against that agent's daily limit
 *   right before the charge and given back when the charge is refused. A charge with an unknown outcome
 *   stays counted.
 *
 *   A STOPPED PROCESS. The note (renewal-notes.ts) is written after the limit and right before the provider is
 *   asked, so a renewal with no note was never charged and is held to the limit again. The caller deletes the
 *   note with what the charge led to; one that is left when no renewal comes is settled by
 *   renewal-left-charges.ts.
 * @structure RENEW_DAYS_BEFORE · RENEWAL_WAIT_DAYS · PENDING_DAYS · RenewalWait · PendingRenewal · renewalDue ·
 *   RenewalClaim · unnotedClaim · buyerAccountOf · closedAccountOf · chargeRenewal · tellSellerOfRenewal
 * @usage
 *   if (!renewalDue({ until, now, period, reference, wait, pending, claim })) continue;
 *   const paid = await chargeRenewal(ctx, { handler, reference, amount, currency, periodDays, saved, seller, buyerGhii, agent, pending, noted, again, about });
 *   if (paid.outcome !== 'charged') …   // charged: the caller deletes the note (dropRenewalNote)
 * @version-history
 *   v1.2.2 — 2026-12-28 — RenewalWait.who `app`: a subscription's renewal waits for an app only its owner opens
 *     (security review portion 87).
 *   v1.2.1 — 2026-12-25 — chargeRenewal takes the payment's accounts (payment-accounts.ts), so an unanswered
 *     charge is recorded under no erased seller.
 *   v1.2.0 — 2026-12-23 — The charge is noted before it is asked for: a run that stopped before the agent's limit
 *     was asked is held to it, and a charge whose renewal does not come is not lost (security review portion 36).
 *   v1.1.0 — 2026-12-23 — A renewal whose process stopped during the charge stays due for PENDING_DAYS after the
 *     period's end, so the charge it may have made is asked about; what is written after the buyer's account
 *     was erased does not name them (buyerAccountOf; security review portion 36).
 *   v1.0.0 — 2026-12-22 — Initial: the agent limit and the charge moved here from the two renewal jobs, and
 *     the waits and the unknown answer are new (security review portion 34, F-902f326320, F-c64d9ed2c1,
 *     coherence C10).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PaymentContext, PaymentHandler, SavedPayment } from './types.js';
import { reserveAgentPurchase, releaseAgentPurchase } from './agent-purchase-limit.js';
import { PossiblePaymentError, recordPossiblePayment, resolvePossiblePayment } from './possible-payment.js';
import { PaymentError, ReturnedPaymentError } from './payment-handlers.js';
import { CommerceError } from './errors.js';
import { keepRenewalNote, dropRenewalNote, type RenewalNote } from './renewal-notes.js';
import { logger } from '../utils/logger.js';
import { deactivatedSince } from '../services/account/deactivated.js';
import { recordAccountEvent } from '../services/account/events.js';
import { erasedPartyPseudonym } from '../storage/erased-party.js';
import { localAccountName } from '../utils/gaii.js';

const DAY_MS = 86_400_000;
/** How many days before the end of a paid period its renewal is charged. */
export const RENEW_DAYS_BEFORE = 3;
/** How long after the end of the paid period a renewal that waited (RenewalWait) may still be made. */
export const RENEWAL_WAIT_DAYS = 30;
/** How long after the end of the paid period a charge with an unknown outcome is still asked about. */
export const PENDING_DAYS = 3;

/**
 * A renewal that waits: which period, for whose deactivated account, or for the app (`app`) that only its
 * owner opens (commerce/subscriptions.ts), and since when. For the app that is when a renewal first met it.
 */
export interface RenewalWait { period: string; who: 'buyer' | 'seller' | 'app'; since: string; at: string }
/** A renewal charge the provider did not answer about: what was asked, so that the same is asked again. */
export interface PendingRenewal { reference: string; amount: number; currency: string; period_days: number; charge_key: string; at: string }
/**
 * The renewal that charges a period now: its reference and when it began. `noted`: its charge is noted before
 * it is asked for (renewal-notes.ts). A claim without it is from before 2026-12-23, and one of those that a
 * stopped process left behind may have charged the card with no note of it.
 */
export interface RenewalClaim { reference: string; at: string; noted?: true }

/**
 * Whether a kept card's period that ends at `until` is to be renewed at `now`: from three days before
 * its end, and after its end only while a wait, an unanswered charge or a claim a stopped run left
 * behind, of this very period, keeps it due.
 */
export function renewalDue(a: {
  until: number; now: number; period: string; reference: string; wait?: RenewalWait; pending?: PendingRenewal; claim?: RenewalClaim;
}): boolean {
  if (!Number.isFinite(a.until) || a.until - a.now > RENEW_DAYS_BEFORE * DAY_MS) return false;
  if (a.until > a.now) return true;
  if (a.wait?.period === a.period && a.now - a.until <= RENEWAL_WAIT_DAYS * DAY_MS) return true;
  return (a.pending?.reference === a.reference || a.claim?.reference === a.reference) && a.now - a.until <= PENDING_DAYS * DAY_MS;
}

/**
 * The buyer's account as a renewal found it, asked again after the charge: the provider answers in its own
 * time, and the account may be erased meanwhile. `gone` is true only for an account that was there before.
 */
export async function buyerAccountOf(storage: Pick<Storage, 'getOwner'>, buyerGhii: string): Promise<{ gone(): Promise<boolean>; forBooks(): Promise<string> }> {
  const here = async () => !!(await storage.getOwner(localAccountName(buyerGhii)));
  const was = await here();
  const gone = async () => was && !(await here());
  // An erased person is named in nobody's books: a record written after the erasure takes a pseudonym.
  return { gone, forBooks: async () => (await gone() ? erasedPartyPseudonym() : buyerGhii) };
}

/** The deactivated account that keeps a renewal waiting, or null. A buyer with no account here is left out. */
export async function closedAccountOf(
  storage: Pick<Storage, 'getOwner'>, a: { buyer?: string; sellerGhii: string },
): Promise<{ who: RenewalWait['who']; since: string } | null> {
  const seller = await deactivatedSince(storage, a.sellerGhii);
  if (seller) return { who: 'seller', since: seller };
  const buyer = a.buyer ? await deactivatedSince(storage, a.buyer) : null;
  return buyer ? { who: 'buyer', since: buyer } : null;
}

type AgentCaller = Parameters<typeof releaseAgentPurchase>[2];

export interface RenewalCharge {
  handler: PaymentHandler;
  /** Names the subscription and the period, so the charge is made once. */
  reference: string;
  amount: number;
  currency: string;
  periodDays: number;
  saved: SavedPayment;
  seller: { ghii: string; owner: string; psp: unknown };
  buyerGhii: string;
  /** The agent whose purchase this renews, held to its daily limit; null for a person. */
  agent: AgentCaller;
  /** When that agent bought it or turned its renewal on: another agent may have the name since. */
  boughtAt: string;
  /** The charge of this reference an earlier run got no answer about. */
  pending: PendingRenewal | null;
  /** The note of this charge that an earlier run left (its process stopped): the charge may have been made. */
  noted: RenewalNote | null;
  /** The claim of an earlier run from before charges were noted, which may have made this charge too. */
  again: RenewalClaim | null;
  /** What the note says of the subscription, for a renewal that does not come back to this charge. */
  about: Pick<RenewalNote, 'by' | 'buyer_in_reference' | 'title' | 'of' | 'place'>;
}

/** The claim of an earlier run that may have charged with no note of it, or null (RenewalClaim). */
export const unnotedClaim = (claim: RenewalClaim | undefined, reference: string): RenewalClaim | null =>
  (claim?.reference === reference && !claim.noted ? claim : null);

export type RenewalChargeOutcome =
  /** `countedFor`: the agent whose daily limit counts the amount today, to be given back when the charge is refunded. */
  | { outcome: 'charged'; trackingCode: string; countedFor: AgentCaller }
  | { outcome: 'unknown'; pending: PendingRenewal; reason: string }
  | { outcome: 'refused'; reason: string; overLimit: boolean };

const today = (): string => new Date().toISOString().slice(0, 10);
const wordsOf = (err: unknown): string => (err instanceof CommerceError ? `${err.code}: ${err.message}` : err instanceof Error ? err.message : String(err));
/**
 * Whether the provider's error is an answer about this charge: the card was refused, or the charge was
 * made and returned. Any other one (no answer, the seller's key refused, a request it could not read)
 * leaves an earlier charge as unknown as it was.
 */
const settled = (err: unknown): boolean => err instanceof PaymentError && err.statusCode < 500
  && ('httpStatus' in err ? err.httpStatus === 402 : err.statusCode === 402 || err.statusCode === 422);

/**
 * Charge a kept card for one renewal. Never throws for what the provider or the limit answered. A charge
 * that was made, or whose outcome is unknown, keeps its note.
 */
export async function chargeRenewal(ctx: PaymentContext, a: RenewalCharge): Promise<RenewalChargeOutcome> {
  const { storage, config } = ctx;
  const spend = { buyerGhii: a.buyerGhii, currency: a.currency, total: a.amount, boughtAt: a.boughtAt };
  const buyer = await buyerAccountOf(storage, a.buyerGhii);
  // The first try counted the amount on its own day, and that count stands until the answer is known.
  const first = a.pending?.at ?? a.noted?.at ?? a.again?.at;
  const countedFor = first && first.slice(0, 10) !== today() ? null : a.agent;
  if (!first) {
    const refusal = await reserveAgentPurchase(storage, config, spend, a.agent);
    if (refusal) return { outcome: 'refused', reason: wordsOf(refusal), overLimit: true };
  }
  const note = (chargeKey?: string): Promise<void> => keepRenewalNote(storage, {
    ...a.about, reference: a.reference, buyer_ghii: a.buyerGhii, seller_ghii: a.seller.ghii, handler: a.handler.id, amount: a.amount, currency: a.currency,
    period_days: a.periodDays, at: first ?? new Date().toISOString(), ...(a.agent?.sub ? { agent: a.agent.sub } : {}), ...(chargeKey ? { charge_key: chargeKey } : {}),
  });
  try {
    await note(a.pending?.charge_key);
  } catch (err) {
    // Nothing is charged without a note of it.
    if (!first) {
      await releaseAgentPurchase(storage, spend, a.agent)
        .catch(e => logger.warn('renewals: an agent\'s purchase count was not given back', { reference: a.reference, error: String(e) }));
    }
    throw err;
  }
  const close = (status: 'charged' | 'returned' | 'not_charged', trackingCode?: string) => (a.pending
    ? resolvePossiblePayment(storage, a.seller.ghii, a.reference, a.pending.charge_key, { status, ...(trackingCode ? { trackingCode } : {}) })
    : Promise.resolve());
  try {
    const { trackingCode } = await a.handler.chargeSaved!(ctx, {
      amount: a.amount, currency: a.currency, reference: a.reference, saved: a.saved, seller: a.seller, ...(first ? { again: true } : {}),
    });
    await close('charged', trackingCode);
    return { outcome: 'charged', trackingCode, countedFor };
  } catch (err) {
    const asked = (key: string): PendingRenewal => a.pending ?? {
      reference: a.reference, amount: a.amount, currency: a.currency, period_days: a.periodDays, charge_key: key, at: first ?? new Date().toISOString(),
    };
    if (err instanceof PossiblePaymentError) {
      await recordPossiblePayment(ctx, {
        reference: a.reference, sellerGhii: a.seller.ghii, buyer: await buyer.forBooks(), amount: a.amount, currency: a.currency, rail: a.handler.id, possible: err.possible,
      });
      const key = 'chargeKey' in err.possible ? err.possible.chargeKey : err.possible.nonce;
      // The note is there already; without the key only the record above stays open after the answer.
      await note(key).catch(e => logger.warn('renewals: the key of an unanswered charge was not noted', { reference: a.reference, error: String(e) }));
      return { outcome: 'unknown', reason: wordsOf(err), pending: asked(key) };
    }
    // The provider could not be asked about the earlier charge: that one is still unknown.
    if (first && !settled(err)) return { outcome: 'unknown', pending: asked(''), reason: wordsOf(err) };
    await close(err instanceof ReturnedPaymentError ? 'returned' : 'not_charged');
    await releaseAgentPurchase(storage, spend, countedFor);
    await dropRenewalNote(storage, a.about.by, a.reference);
    return { outcome: 'refused', reason: wordsOf(err), overLimit: false };
  }
}

/** The seller hears of a renewal's payment as of every other sale (session-close.ts): one row in their events. */
export function tellSellerOfRenewal(
  storage: Storage, config: AimeatConfig,
  a: { sellerGhii: string; buyerGhii: string; who: string; reference: string; amount: number; currency: string; what: string; test?: boolean },
): void {
  void recordAccountEvent(storage, {
    ownerGhii: a.sellerGhii, kind: 'payment_received', actorGaii: a.buyerGhii, subject: a.reference, link: '/v1/profile?tab=wallet',
    data: { amount: `${(a.amount / 1_000_000).toFixed(2)} ${a.currency}${a.test ? ' (test)' : ''}`, what: a.what.slice(0, 120), who: a.who },
  }, config);
}
