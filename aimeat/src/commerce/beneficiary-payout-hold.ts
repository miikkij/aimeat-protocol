/**
 * @file src/commerce/beneficiary-payout-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A beneficiary payout whose x402 settlement did not answer: the facilitator's /settle
 *   call timed out, failed on the network or answered a server error, so the transfer from the
 *   provider to the beneficiary may or may not have gone out.
 *
 *   WHY. settleBeneficiaryPayout awaited the settle with no catch. The error left the route as a
 *   server error, nothing kept the nonce or the payer, and the entries stayed released, so the next
 *   quote offered the same balance for a new signature. A provider who signed again could pay the
 *   beneficiary twice, and the node had no record that a transfer may already have gone out
 *   (secaudit2026oct26, commerce/beneficiary-payout:settle-error-unrecorded-possible-payment). The
 *   checkout and A2A doors got the same treatment on 2026-10-25 (possible-payment.ts).
 *
 *   WHAT HAPPENS NOW. The node keeps a possible-payout record under the provider's GHII
 *   (`commerce.possible.payout.<nonce>`) with the nonce, the payer, the address, the amount and the
 *   entries the signature covered. It is written BEFORE the payment service is asked, with a claim on
 *   every entry it covers (beneficiary-book.ts claimForPayout), in one transaction: of two payouts at
 *   the same moment one is asked to settle, and a process that stops in the middle leaves the record
 *   behind (F-985c8a8305). A payout that settles removes it. One without an answer keeps it, logs at
 *   error level and notifies the beneficiary to look for the transfer. The provider is answered 502
 *   X402_SETTLE_UNKNOWN, in plain words: do not sign again yet. While the record is open, the quote
 *   leaves those entries out and names the record, so a new signature cannot cover them a second
 *   time; entries released later are quoted as before.
 *
 *   CLOSING IT. The provider checks their wallet. When the transfer did not arrive, they send
 *   `possible_payment_not_arrived: <nonce>` to POST /v1/commerce/beneficiary/payout (or the MCP
 *   tool), and the entries are quoted again. A transfer that did arrive keeps the record open and the
 *   entries out of the quote, so they are not paid twice.
 *
 *   ARRIVED. The operator, who reads the chain, marks a held payout as arrived with a reference (the
 *   transaction hash or the case number): GET and POST /v1/commerce/beneficiary/possible-payouts, the
 *   MCP tool aimeat_admin_possible_payouts and its CLI twin, and the Economy page. The covered entries
 *   are marked paid with that reference, the record closes as 'arrived', and the beneficiary and the
 *   provider are told (markPayoutHoldArrived). A record whose entries do not add up to its amount in
 *   the beneficiary's book is refused: the book says what was owed.
 *
 *   ONLY THIS SERVICE WRITES THE RECORD (utils/reserved-keys.ts). The provider could write another
 *   address into it through a memory route, and the operator confirmed the payout by reading that
 *   address (F-3193f2048f). The operator's list also shows the address the beneficiary has set now,
 *   beside the recorded one: a record from before 2026-12-23 may have been changed.
 * @structure PAYOUT_HOLD_PREFIX · PayoutHold · openPayoutHolds · heldTrackingCodes · openPayout ·
 *   payoutMovedNothing · payoutSettled · keepPayoutHold · closePayoutHoldNotArrived ·
 *   listOpenPayoutHoldsOnNode · possiblePayoutViews · markPayoutHoldArrived
 * @usage const holds = await openPayoutHolds(storage, provider, beneficiary, currency);
 * @version-history
 *   2026-12-23 -- The record and a claim on its entries are written before the payment service is asked;
 *     the operator's list shows the beneficiary's own address; a payout still being settled is neither
 *     listed nor closed (security review portion 43, F-985c8a8305, F-3193f2048f).
 *   2026-11-10 -- The three payout notices open the wallet; they had no link, so a press did nothing (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   v1.1.1 -- 2026-10-31 -- markPayoutHoldArrived closes a record the provider closed as not arrived
 *     between its check and its write as 'arrived', because the entries were already marked paid: the
 *     operator was answered CONFLICT, the record said not arrived, the book said paid, and nobody was
 *     told (secaudit 2026-10-31 inv-02).
 *   v1.1.0 -- 2026-10-29 -- The operator marks a held payout as arrived with a reference: the entries are
 *     paid, the record closes, the beneficiary and the provider are told (secaudit2026oct26 round 8c,
 *     commerce/beneficiary-payout:settle-error-unrecorded-possible-payment).
 *   v1.0.0 -- 2026-10-27 -- Initial (secaudit2026oct26, commerce/beneficiary-payout:settle-error-unrecorded-possible-payment).
 */
import type { Storage } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import { notify } from '../services/notify.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { claimForPayout, dropPayoutClaims, listBeneficiaryEntries, markEntriesPaid, PayoutEntriesTakenError } from './beneficiary-book.js';
import { extractPayTo } from './x402-facilitator.js';

/** Where a payout notice leads: the wallet, with the shares owed, the purchases and sales and the payout rails. */
const WALLET_LINK = '/v1/profile?tab=wallet';

/** Key prefix of the possible-payout record under the provider's GHII. */
export const PAYOUT_HOLD_PREFIX = 'commerce.possible.payout.';

export interface PayoutHold {
  type: 'aimeat:PossiblePayout';
  about: string;
  provider: string;
  beneficiary: string;
  currency: string;
  /** Micros of `currency`, as signed. */
  amount: number;
  nonce: string;
  payer: string;
  payTo: string;
  network: string;
  /** The beneficiary entries the signature covered. */
  trackingCodes: string[];
  reason: string;
  status: 'unconfirmed' | 'not-arrived' | 'arrived';
  createdAt: string;
  closedAt?: string;
  /** Set when the operator marked it arrived: the reference they gave, and who they are. */
  arrivedReference?: string;
  closedBy?: string;
  /** The payment service is being asked now: until this moment nobody can say that the transfer did or did not arrive. */
  settlingUntil?: string;
}

/** How long one settlement can take: the facilitator call times out after 20 seconds (x402-facilitator.ts). */
const SETTLING_MS = 60_000;
const settling = (h: PayoutHold): boolean => !!h.settlingUntil && Date.parse(h.settlingUntil) > Date.now();
const COMMERCE = { tag: 'commerce', visibility: 'owner' as const, tags: ['commerce'] };
const parseHold = (v: unknown): PayoutHold | null => (v ?? null) as PayoutHold | null;

/** The provider's open possible payouts to one beneficiary in one currency. */
export async function openPayoutHolds(
  storage: Storage, providerGhii: string, beneficiaryGhii: string, currency: string,
): Promise<PayoutHold[]> {
  const rows = await storage.listMemory(providerGhii, { prefix: PAYOUT_HOLD_PREFIX });
  return rows.map(r => r.value as unknown as PayoutHold)
    .filter(h => h && h.status === 'unconfirmed' && h.beneficiary === beneficiaryGhii && h.currency === currency);
}

/** The tracking codes an open possible payout covers. */
export function heldTrackingCodes(holds: PayoutHold[]): Set<string> {
  return new Set(holds.flatMap(h => h.trackingCodes));
}

/** What a payout is about to pay, before the payment service is asked. */
export type PayoutPlan = Omit<PayoutHold, 'type' | 'about' | 'status' | 'createdAt' | 'trackingCodes' | 'reason'> & {
  entries: Array<{ trackingCode: string; amount: number }>;
};

/**
 * Start a payout: claim every entry it covers and keep its record, both or neither. Throws
 * PayoutEntriesTakenError when another payout holds an entry, or when this signature paid, or may have
 * paid, already. A signature whose transfer the provider said did not arrive may be sent again.
 */
export async function openPayout(storage: Storage, plan: PayoutPlan): Promise<PayoutHold> {
  const { entries, ...about } = plan;
  const hold: PayoutHold = {
    type: 'aimeat:PossiblePayout',
    about: 'A payout whose settlement was asked for and not finished: it is not known whether the transfer went out. '
      + 'Check the wallet for a transfer with this nonce. While this record is open, these entries are left out of the payout quote. '
      + 'If the transfer did not arrive, send possible_payment_not_arrived with this nonce to POST /v1/commerce/beneficiary/payout.',
    ...about,
    trackingCodes: entries.map(e => e.trackingCode),
    reason: 'The payment service was asked and has not answered.',
    status: 'unconfirmed',
    createdAt: new Date().toISOString(),
    settlingUntil: new Date(Date.now() + SETTLING_MS).toISOString(),
  };
  await storage.transaction(async () => {
    await updateRecord<PayoutHold | null>(storage, plan.provider, `${PAYOUT_HOLD_PREFIX}${plan.nonce}`, parseHold, cur => {
      if (cur && cur.status !== 'not-arrived') throw new PayoutEntriesTakenError(`The signature ${plan.nonce} was used for a payout already.`);
      return hold;
    }, COMMERCE);
    await claimForPayout(storage, { beneficiaryGhii: plan.beneficiary, fromGhii: plan.provider, nonce: plan.nonce, entries });
  });
  return hold;
}

/** The payment service said that no money moved: the entries are free again and the record goes. */
export async function payoutMovedNothing(storage: Storage, hold: PayoutHold): Promise<void> {
  await storage.transaction(async () => {
    await dropPayoutClaims(storage, { beneficiaryGhii: hold.beneficiary, fromGhii: hold.provider, nonce: hold.nonce, trackingCodes: hold.trackingCodes });
    await storage.deleteMemory(hold.provider, `${PAYOUT_HOLD_PREFIX}${hold.nonce}`);
  });
}

/** The payment service confirmed the transfer: the entries are paid and the record goes, both or neither. Answers how many were paid. */
export async function payoutSettled(storage: Storage, hold: PayoutHold, reference: string): Promise<number> {
  return storage.transaction(async () => {
    const paid = await markEntriesPaid(storage, {
      beneficiaryGhii: hold.beneficiary, fromGhii: hold.provider, trackingCodes: hold.trackingCodes, nonce: hold.nonce,
      rail: `x402:${hold.network}`, reference,
    });
    await storage.deleteMemory(hold.provider, `${PAYOUT_HOLD_PREFIX}${hold.nonce}`);
    return paid;
  });
}

/** Keep and announce a payout without a known outcome. Never throws; each failure is logged. */
export async function keepPayoutHold(
  storage: Storage, hold: Omit<PayoutHold, 'type' | 'about' | 'status' | 'createdAt'>,
): Promise<void> {
  const money = `${(hold.amount / 1_000_000).toFixed(2)} ${hold.currency}`;
  const record: PayoutHold = {
    type: 'aimeat:PossiblePayout',
    about: 'The payment service did not answer when this payout was settled, so it is not known whether the transfer went out. '
      + 'Check the wallet for a transfer with this nonce. While this record is open, these entries are left out of the payout quote. '
      + 'If the transfer did not arrive, send possible_payment_not_arrived with this nonce to POST /v1/commerce/beneficiary/payout.',
    ...hold,
    reason: hold.reason.slice(0, 300),
    status: 'unconfirmed',
    createdAt: new Date().toISOString(),
  };
  logger.error('[beneficiary-payout] x402 settlement outcome unknown: possible payout kept for the provider', {
    provider: hold.provider, beneficiary: hold.beneficiary, amount: hold.amount, currency: hold.currency, nonce: hold.nonce, payer: hold.payer, reason: record.reason,
  });
  try {
    // Only over the record this payout opened: one the operator closed meanwhile keeps what it says.
    await updateRecord<PayoutHold | null>(storage, hold.provider, `${PAYOUT_HOLD_PREFIX}${hold.nonce}`, parseHold,
      cur => (cur && cur.status !== 'unconfirmed' ? UNCHANGED : { ...record, createdAt: cur?.createdAt ?? record.createdAt }), COMMERCE);
  } catch (err) {
    logger.error('[beneficiary-payout] the possible-payout record could not be stored', { nonce: hold.nonce, error: String(err) });
  }
  // notify() is best-effort and never throws.
  await notify(storage, hold.beneficiary, {
    type: 'payout_possible',
    title: `A payout of ${money} may have arrived`,
    body: `The payment service did not answer when ${hold.provider} paid you, so it is not known whether the money arrived. Check your payout address for a transfer from ${hold.payer}. Reference: ${hold.nonce}.`,
    i18n: { key: 'payout_possible', vars: { amount: money, provider: hold.provider, payer: hold.payer, reference: hold.nonce } },
    // The wallet lists the shares owed, the purchases and sales, and the payout rails.
    link: WALLET_LINK,
  });
}

/** The entries of one provider that a payout holds, by the nonce of the payout. */
export function claimsByNonce(entries: Array<{ trackingCode: string; amount: number; payoutClaim?: { nonce: string; at: string } }>): Map<string, { amount: number; at: string; trackingCodes: string[] }> {
  const out = new Map<string, { amount: number; at: string; trackingCodes: string[] }>();
  for (const e of entries) {
    if (!e.payoutClaim) continue;
    const had = out.get(e.payoutClaim.nonce) ?? { amount: 0, at: e.payoutClaim.at, trackingCodes: [] };
    out.set(e.payoutClaim.nonce, { ...had, amount: had.amount + e.amount, trackingCodes: [...had.trackingCodes, e.trackingCode] });
  }
  return out;
}

/**
 * The provider says the transfer of `nonce` did not arrive: the record closes and its entries are
 * quoted again. Null when no open record of this provider and beneficiary has that nonce, `settling`
 * while the payment service is still being asked. The account holder may delete the record from their own
 * memory, so entries that still carry the claim of a missing record are freed as well.
 */
export async function closePayoutHoldNotArrived(
  storage: Storage, providerGhii: string, beneficiaryGhii: string, nonce: string,
): Promise<{ nonce: string; amount: number; currency: string } | 'settling' | null> {
  const key = `${PAYOUT_HOLD_PREFIX}${nonce}`;
  const done = await storage.transaction(async () => {
    let closed: PayoutHold | null = null;
    let busy = false;
    // On the record's version, so two closes at once close it once.
    const stored = await updateRecord<PayoutHold | null>(storage, providerGhii, key, parseHold, hold => {
      closed = null;
      busy = !!hold && hold.status === 'unconfirmed' && hold.beneficiary === beneficiaryGhii && settling(hold);
      if (!hold || busy || hold.status !== 'unconfirmed' || hold.beneficiary !== beneficiaryGhii) return UNCHANGED;
      const next: PayoutHold = { ...hold, status: 'not-arrived', closedAt: new Date().toISOString() };
      delete next.settlingUntil;
      closed = next;
      return next;
    }, COMMERCE);
    if (busy) return 'settling' as const;
    const hold = closed as PayoutHold | null;
    if (hold) {
      await dropPayoutClaims(storage, { beneficiaryGhii, fromGhii: providerGhii, nonce, trackingCodes: hold.trackingCodes });
      return { nonce, amount: hold.amount, currency: hold.currency };
    }
    if (stored) return null;
    const mine = (await listBeneficiaryEntries(storage, beneficiaryGhii)).filter(e => e.fromGhii === providerGhii && e.status === 'released');
    const left = claimsByNonce(mine).get(nonce);
    if (!left) return null;
    await dropPayoutClaims(storage, { beneficiaryGhii, fromGhii: providerGhii, nonce, trackingCodes: left.trackingCodes });
    return { nonce, amount: left.amount, currency: mine.find(e => e.payoutClaim?.nonce === nonce)!.currency };
  });
  if (done && done !== 'settling') logger.info('[beneficiary-payout] possible payout closed: the provider says it did not arrive', { provider: providerGhii, beneficiary: beneficiaryGhii, nonce });
  return done;
}

/** The parse of one stored record, or null when it is not a possible payout kept under its own provider. */
function holdOf(ownerGaii: string, value: unknown): PayoutHold | null {
  const h = value as PayoutHold | null | undefined;
  if (!h || h.type !== 'aimeat:PossiblePayout' || h.provider !== ownerGaii) return null;
  if (typeof h.nonce !== 'string' || typeof h.beneficiary !== 'string' || !Array.isArray(h.trackingCodes)) return null;
  return h;
}

/** Every open possible payout on this node, oldest first: what the operator checks against the chain. */
export async function listOpenPayoutHoldsOnNode(storage: Storage): Promise<PayoutHold[]> {
  const { items } = await listAllMemoryPages(storage, { prefix: PAYOUT_HOLD_PREFIX });
  return items.map(r => holdOf(r.ownerGaii, r.value))
    .filter((h): h is PayoutHold => !!h && h.status === 'unconfirmed' && !settling(h))
    .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/**
 * The possible payouts as the operator reads them, each with the address the beneficiary has set now
 * (`beneficiary_address`, null when they have none) and whether it is the recorded one. A beneficiary may
 * have changed it since, so a difference is something to ask about and no refusal.
 */
export async function possiblePayoutViews(storage: Storage, holds: PayoutHold[]): Promise<Record<string, unknown>[]> {
  const own = new Map<string, string | null>();
  for (const who of new Set(holds.map(h => h.beneficiary))) {
    own.set(who, extractPayTo((await storage.getMemory(who, 'commerce.psp'))?.value) ?? null);
  }
  return holds.map(h => {
    const address = own.get(h.beneficiary) ?? null;
    return { ...possiblePayoutView(h), beneficiary_address: address, address_matches: !!address && address.toLowerCase() === String(h.payTo).toLowerCase() };
  });
}

/** One possible payout as the operator reads it (REST, MCP and the Economy page). */
export function possiblePayoutView(h: PayoutHold): Record<string, unknown> {
  return {
    provider: h.provider, beneficiary: h.beneficiary, nonce: h.nonce, amount: h.amount, currency: h.currency,
    payer: h.payer, pay_to: h.payTo, network: h.network, entries: h.trackingCodes.length, reason: h.reason,
    status: h.status, created_at: h.createdAt, closed_at: h.closedAt ?? null, reference: h.arrivedReference ?? null,
  };
}

export type MarkArrivedResult =
  | { ok: true; hold: PayoutHold; entries: number }
  | { ok: false; code: 'NOT_FOUND' | 'CONFLICT' | 'INVALID_INPUT'; message: string };

/**
 * The operator saw the transfer of a held payout arrive: its entries are marked paid with `reference`,
 * the record closes as 'arrived', and the beneficiary and the provider are told. The entries are paid
 * first and the record closed after, so a failure between the two leaves the entries out of every
 * quote (they read paid) rather than payable a second time; two presses at once pay the entries once
 * (markEntriesPaid moves only released entries) and close the record once. A not-arrived close from
 * the provider that lands between the check and the close is overwritten as 'arrived', because the
 * entries it would quote again are already paid.
 */
export async function markPayoutHoldArrived(
  storage: Storage, args: { providerGhii: string; nonce: string; reference: string; by: string },
): Promise<MarkArrivedResult> {
  const reference = args.reference.trim().slice(0, 300);
  if (!reference) return { ok: false, code: 'INVALID_INPUT', message: 'Give the reference that shows the transfer arrived: the transaction hash or your own case number.' };
  const key = `${PAYOUT_HOLD_PREFIX}${args.nonce}`;
  const rec = await storage.getMemory(args.providerGhii, key);
  const hold = holdOf(args.providerGhii, rec?.value);
  if (!hold) return { ok: false, code: 'NOT_FOUND', message: 'This provider has no possible payout with that nonce.' };
  if (hold.status !== 'unconfirmed') return { ok: false, code: 'CONFLICT', message: `This possible payout is closed already (${hold.status}).` };
  if (settling(hold)) return { ok: false, code: 'CONFLICT', message: 'The payment service is being asked about this payout now. Look again in a minute.' };

  // The beneficiary's book says what the signature covered.
  const codes = new Set(hold.trackingCodes);
  const covered = (await listBeneficiaryEntries(storage, hold.beneficiary))
    .filter(e => codes.has(e.trackingCode) && e.fromGhii === hold.provider && e.currency === hold.currency
      && (e.status === 'released' || e.status === 'paid'));
  const sum = covered.reduce((s, e) => s + e.amount, 0);
  if (!covered.length || sum !== hold.amount) {
    return { ok: false, code: 'CONFLICT', message: `The beneficiary's book does not show ${hold.amount} owed for these entries (it shows ${sum}), so nothing was marked paid.` };
  }

  const paid = await markEntriesPaid(storage, {
    beneficiaryGhii: hold.beneficiary, fromGhii: hold.provider, trackingCodes: hold.trackingCodes, nonce: hold.nonce,
    rail: `x402:${hold.network}`, reference,
  });
  let closed: PayoutHold | null = null;
  await updateRecord<PayoutHold | null>(storage, args.providerGhii, key, v => (v ?? null) as PayoutHold | null, cur => {
    // 'not-arrived' here means the provider's close landed after the check above and before this
    // write: the entries are already paid on the operator's reading of the chain, so the record
    // says what the book says. A second press finds 'arrived' and changes nothing.
    if (!cur || (cur.status !== 'unconfirmed' && cur.status !== 'not-arrived')) return UNCHANGED;
    closed = { ...cur, status: 'arrived', closedAt: new Date().toISOString(), arrivedReference: reference, closedBy: args.by };
    return closed;
  }, { tag: 'commerce', visibility: 'owner', tags: ['commerce'] });
  if (!closed) return { ok: false, code: 'CONFLICT', message: 'Someone closed this possible payout at the same moment.' };
  const done = closed as PayoutHold;
  logger.info('[beneficiary-payout] possible payout marked arrived by the operator', {
    provider: done.provider, beneficiary: done.beneficiary, nonce: done.nonce, amount: done.amount, currency: done.currency, reference, by: args.by, entries: paid,
  });

  const money = `${(done.amount / 1_000_000).toFixed(2)} ${done.currency}`;
  await notify(storage, done.beneficiary, {
    type: 'payout_arrived',
    title: `The payment of ${money} arrived`,
    body: `The people who run this server checked that the payment of ${money} from ${done.provider} arrived. It is now recorded as paid. Reference: ${reference}.`,
    i18n: { key: 'payout_arrived', vars: { amount: money, provider: done.provider, reference } },
    link: WALLET_LINK,
  });
  await notify(storage, done.provider, {
    type: 'payout_arrived_provider',
    title: `Your payment of ${money} arrived`,
    body: `The people who run this server checked that your payment of ${money} to ${done.beneficiary} arrived. It is now recorded as paid, and you do not need to pay it again. Reference: ${reference}.`,
    i18n: { key: 'payout_arrived_provider', vars: { amount: money, beneficiary: done.beneficiary, reference } },
    link: WALLET_LINK,
  });
  return { ok: true, hold: done, entries: paid };
}
