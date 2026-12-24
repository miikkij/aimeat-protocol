/**
 * @file src/commerce/beneficiary-book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The beneficiary's book: one memory record per settled call that owed a third party
 *   (`commerce.benefit.{trackingCode}` under the BENEFICIARY's own GHII), listing what they are owed,
 *   by whom, and whether it has been released yet.
 *
 *   This is a book of OBLIGATIONS, not a pot of money. The provider was paid their whole cut by the
 *   settlement path and is holding it; an entry here says "and of that, this much is yours". AIMEAT
 *   never took custody at any point, which is exactly what keeps a three-party split out of regulated
 *   payment-institution territory — see the pocket argument in `beneficiary-split.ts`.
 *
 *   ONE RECORD, TWO READERS. The entry lives under the beneficiary because it is their receivable, and
 *   the provider's "what do I owe" view is a filtered prefix scan on `fromGhii` rather than a second
 *   mirrored copy. Two copies of one obligation is two things that can disagree about money.
 * @structure BeneficiaryEntry · entryView · bookBeneficiaryShares · listBeneficiaryEntries ·
 *   listBeneficiaryObligations · settleEntryStatus · reverseAccrual · SaleReturn · partReturned ·
 *   takeBackShare · claimForPayout · dropPayoutClaims · markEntriesPaid · OutsideMark · OUTSIDE_RAIL ·
 *   readShare · markEntryPaidOutside · contestEntryPaidOutside · totalsOf · moneyTotals
 * @usage
 *   await bookBeneficiaryShares(storage, { lines, trackingCode, fromGhii, unit, currency, ... });
 *   const owed = await listBeneficiaryEntries(storage, beneficiaryGhii);
 * @version-history
 *   2026-12-24 — A share paid outside this node: the provider's mark with a reference, and the
 *     beneficiary's answer that the money did not arrive (Jouni, 2026-12-24; beneficiary-outside.ts).
 *   2026-12-23 — One account's lines of one sale are one share, so its second role is booked; an entry
 *     carries the payment, the sale's total and the test mark; takeBackShare takes a refund's part back;
 *     claimForPayout and dropPayoutClaims hold entries while a payout is settled; moneyTotals leaves test
 *     shares out for a provider who takes real payments; the obligations read asks the database for the
 *     provider's records only (security review portion 43).
 *   2026-12-16 — entryView moved here from routes/commerce-beneficiaries.ts as it was, so
 *     aimeat_commerce_beneficiary_earnings answers its fields too (portion 17 coherence remark 18).
 *   2026-10-18 — bookBeneficiaryShares, settleEntryStatus and markEntriesPaid write the record on its
 *     version (updateBook, services/record-cas.ts) and decide on the stored entries, re-read when
 *     another writer wrote in between (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   2026-10-16 — Both reads return every entry, newest first, and `limit` caps what is returned, not
 *     what is read. The earnings read took the beneficiary's first N records in key order, and the
 *     obligations read the first 1000 records of every beneficiary on the node before filtering on the
 *     provider, so totals and payouts were short past those counts (QA audit S8-10).
 *   v1.0.0 — 2026-07-30 — Initial: the accrual half of multi-beneficiary revenue splitting.
 */
import type { Storage } from '../storage/interface.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import type { SplitLine } from './beneficiary-split.js';
import { testPaymentsCount } from './test-payment.js';

/** One line in a beneficiary's book — a share of one settled call. */
export interface BeneficiaryEntry {
  /**
   * Integer 6-decimal micro-units of `currency`. ALWAYS money.
   *
   * Morsels never appear in this book. They are the node's pacing meter — they bound how often a
   * capability may be called — and are neither money nor a proportion of it, so a morsel-priced call
   * has nothing here to divide. A beneficiary share is revenue or it is not a share.
   */
  amount: number;
  currency: string;
  /** The DEBTOR — the provider whose cut this came out of, and who releases it. */
  fromGhii: string;
  /** Who paid for the call. Context for the beneficiary, never a party to this obligation. */
  buyerGhii?: string;
  reference?: string;
  /** Relative weight this beneficiary held in the pool, so an amount can be explained. */
  weight: number;
  /** Whether the provider's standing configuration named them, or this particular call did. */
  kind: 'static' | 'dynamic';
  note?: string;
  /**
   * `accrued` — owed, and the provider has not agreed to pay it yet.
   * `released` — the provider owns the debt: payable, and on the beneficiary's book.
   * `paid` — the money actually reached them, with the rail and the external reference that proves it.
   * `reversed` — the call it came from was refunded, so the obligation never matured.
   *
   * `released` and `paid` are deliberately separate. Collapsing them would mean a book that cannot
   * tell an agreed debt from a settled one, which is the difference a beneficiary actually cares about.
   */
  status: 'accrued' | 'released' | 'paid' | 'reversed';
  releasedAt?: string;
  /** How it was released: a morsel transfer, or booked onto the beneficiary's payable book. */
  releaseMethod?: string;
  /** When the money actually landed. */
  paidAt?: string;
  /** The rail that moved it, e.g. `x402:base-sepolia` or `invoice`. */
  payoutRail?: string;
  /** What proves it: an onchain transaction hash, a bank reference, an invoice number. */
  payoutReference?: string;
  /** The roles this one share pays, when the split names more than one role for the same account. */
  roles?: string[];
  /** The payment provider's id of the sale's payment, so a refund of it finds the share (sale-refund-books.ts). */
  payment?: string;
  /** What the payment's sale was in all, in micros: what a partial refund is a part of. */
  saleTotal?: number;
  /** The sale was paid with a test payment: no money moved, and no total of money counts it. */
  test?: true;
  /** The share as it was booked, once a partial refund made `amount` smaller. */
  bookedAmount?: number;
  /** What partial refunds took back of the share while it was accrued. */
  takenBack?: number;
  /** How much of the sale had gone back when this entry was last looked at, so one refund counts once. */
  saleReturned?: number;
  /** A payout that is being settled, or whose answer never came, holds this entry (beneficiary-payout.ts). */
  payoutClaim?: { nonce: string; at: string };
  /** What the provider said of payments made outside this node, the newest last (beneficiary-outside.ts). */
  outsideMarks?: OutsideMark[];
  at: string;
}

/** The provider's word that a share was paid outside this node, for example by bank transfer, and the beneficiary's answer to it. */
export interface OutsideMark {
  /** What shows the payment: a bank reference or an invoice number. */
  reference: string;
  at: string;
  /** The principal that wrote it: the provider, or an agent of theirs. */
  by: string;
  /** The beneficiary says the money did not arrive. The share is owed again. */
  contested?: { at: string; by: string; reason?: string };
}

/** The rail of a share paid outside this node. */
export const OUTSIDE_RAIL = 'outside';
/** How many marks a share keeps: the oldest goes when another is written. */
const OUTSIDE_MARKS_KEPT = 10;

/**
 * One entry on the wire, snake-case like every other commerce answer: the view GET
 * /v1/commerce/beneficiary/earnings and /obligations answer, and the fields
 * aimeat_commerce_beneficiary_earnings adds beside the stored record.
 */
export function entryView(e: BeneficiaryEntry & { trackingCode: string }): Record<string, unknown> {
  return {
    tracking_code: e.trackingCode,
    amount: e.amount,
    currency: e.currency,
    from: e.fromGhii,
    buyer: e.buyerGhii ?? null,
    reference: e.reference ?? null,
    weight: e.weight,
    kind: e.kind,
    note: e.note ?? null,
    status: e.status,
    released_at: e.releasedAt ?? null,
    release_method: e.releaseMethod ?? null,
    paid_at: e.paidAt ?? null,
    payout_rail: e.payoutRail ?? null,
    payout_reference: e.payoutReference ?? null,
    roles: e.roles ?? null,
    test: e.test === true,
    taken_back: e.takenBack ?? 0,
    outside_payment: outsideView(e.outsideMarks?.at(-1)),
    at: e.at,
  };
}

/** The newest word on a payment made outside this node, or null when the provider never gave one. */
function outsideView(m: OutsideMark | undefined): Record<string, unknown> | null {
  return m ? {
    reference: m.reference, marked_at: m.at,
    contested: !!m.contested, contested_at: m.contested?.at ?? null, contest_reason: m.contested?.reason ?? null,
  } : null;
}

const benefitKey = (trackingCode: string): string => `commerce.benefit.${trackingCode}`;

/** What one account gets of one sale line: every line of the split that names it, as one share. */
interface PartyShare extends SplitLine { roles: string[] }

/**
 * One share per account. An account that holds two roles of a chain is owed both percents, and the
 * retry rule below knows a booking by its code and its provider, so two lines of one account under one
 * code would read as a retry of each other: the second role was never booked (F-4362b082f4).
 */
function onePerParty(lines: SplitLine[]): PartyShare[] {
  const by = new Map<string, PartyShare>();
  for (const line of lines) {
    if (line.amount <= 0) continue;
    const had = by.get(line.ghii);
    if (!had) { by.set(line.ghii, { ...line, roles: line.role ? [line.role] : [] }); continue; }
    had.amount += line.amount;
    had.weight += line.weight;
    if (line.role && !had.roles.includes(line.role)) had.roles.push(line.role);
    if (line.note && !had.note.split('; ').includes(line.note)) had.note = had.note ? `${had.note}; ${line.note}` : line.note;
  }
  return [...by.values()];
}

/**
 * Book every line of one sale line's split, each under its own beneficiary.
 *
 * Idempotent per `(trackingCode, provider)` in the beneficiary's own record: a retried accrual finds its
 * own entry and writes nothing. A settlement path that books an obligation twice on a retry has invented
 * money, and a tracking code is the one identifier that is stable across the retry. The code names one
 * payment and one line of it (checkout-shares.ts), never two lines.
 */
export async function bookBeneficiaryShares(
  storage: Storage,
  args: {
    lines: SplitLine[];
    trackingCode: string;
    fromGhii: string;
    currency: string;
    buyerGhii?: string;
    reference?: string;
    payment?: string;
    saleTotal?: number;
    test?: boolean;
  },
): Promise<number> {
  let booked = 0;
  for (const line of onePerParty(args.lines)) {
    let added = false;
    await updateBook(storage, line.ghii, args.trackingCode, (value, items) => {
      added = !items.some(i => i.fromGhii === args.fromGhii);   // already booked — a retry, not a second sale
      if (!added) return UNCHANGED;
      return { ...value, items: [...items, {
        amount: line.amount,
        currency: args.currency,
        fromGhii: args.fromGhii,
        buyerGhii: args.buyerGhii,
        reference: args.reference,
        weight: line.weight,
        kind: line.kind,
        note: line.note || undefined,
        ...(line.roles.length > 1 ? { roles: line.roles } : {}),
        ...(args.payment ? { payment: args.payment } : {}),
        ...(args.saleTotal ? { saleTotal: args.saleTotal } : {}),
        ...(args.test ? { test: true as const } : {}),
        status: 'accrued',
        at: new Date().toISOString(),
      }] };
    });
    if (added) booked += 1;
  }
  return booked;
}

type Book = { items?: BeneficiaryEntry[] } & Record<string, unknown>;
const parseBook = (v: unknown): Book => ({ ...((v as Book | null | undefined) ?? {}) });

/**
 * Change one beneficiary's record of one tracking code on its version (services/record-cas.ts):
 * `change` gets the stored value and a copy of its entries, and runs again on the fresh record when
 * another writer wrote it in between, so a check it makes is made on what is stored.
 */
function updateBook(
  storage: Storage, beneficiaryGhii: string, trackingCode: string,
  change: (value: Book, items: BeneficiaryEntry[]) => Book | typeof UNCHANGED,
): Promise<Book> {
  return updateRecord(storage, beneficiaryGhii, benefitKey(trackingCode), parseBook,
    cur => change(cur, Array.isArray(cur.items) ? cur.items.map(i => ({ ...i })) : []),
    { tag: 'beneficiary', tags: ['commerce', 'beneficiary'], visibility: 'owner' });
}

/**
 * What a beneficiary is owed and has been paid, newest first. Every record of the beneficiary is
 * read, on their own identity; `limit` caps how many entries come back, after the sort.
 */
export async function listBeneficiaryEntries(
  storage: Storage, beneficiaryGhii: string, limit = Infinity,
): Promise<Array<BeneficiaryEntry & { trackingCode: string }>> {
  const items = await storage.listMemory(beneficiaryGhii, { prefix: 'commerce.benefit.' });
  return flatten(items).slice(0, limit);
}

/**
 * What a PROVIDER owes, across every beneficiary.
 *
 * A prefix scan filtered on `fromGhii` rather than a mirrored per-provider record: the obligation has
 * one authoritative row, and both parties read the same one. The database gives only the records that
 * contain the provider's name (`valueContains`), so the read does not grow with everybody else's shares
 * (F-b7d4bf4ca3); the exact test below says which entries are the provider's. Every such record is read:
 * a window of 1000 records across every beneficiary dropped this provider's entries past it.
 * `limit` caps how many entries come back, after the sort.
 */
export async function listBeneficiaryObligations(
  storage: Storage, providerGhii: string, limit = Infinity,
): Promise<Array<BeneficiaryEntry & { trackingCode: string; beneficiaryGhii: string }>> {
  const items = await storage.listAllMemoryByKeyShape('commerce.benefit.', '', { valueContains: providerGhii });
  const out: Array<BeneficiaryEntry & { trackingCode: string; beneficiaryGhii: string }> = [];
  for (const rec of items) {
    const trackingCode = rec.key.slice('commerce.benefit.'.length);
    for (const e of entriesOf(rec.value)) {
      if (e.fromGhii === providerGhii) out.push({ ...e, trackingCode, beneficiaryGhii: rec.ownerGaii });
    }
  }
  return out.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, limit);
}

/**
 * The still-accrued entry owed by one provider under one tracking code, or null.
 *
 * Exists so a caller can learn the RAIL before it flips the status. Deciding how a share will be
 * released needs to know whether it is denominated in the pacing meter or in currency, and that fact
 * lives on the entry — so reading it after the flip means writing the status first and the truth
 * about it second, which is how `release_method` came to be stored as the literal string "pending".
 */
export async function readAccruedEntry(
  storage: Storage, beneficiaryGhii: string, trackingCode: string, fromGhii: string,
): Promise<BeneficiaryEntry | null> {
  return (await sharesUnder(storage, beneficiaryGhii, trackingCode)).find(i => i.fromGhii === fromGhii && i.status === 'accrued') ?? null;
}

/** Every share one beneficiary has under one tracking code. */
async function sharesUnder(storage: Storage, beneficiaryGhii: string, trackingCode: string): Promise<BeneficiaryEntry[]> {
  return entriesOf((await storage.getMemory(beneficiaryGhii, benefitKey(trackingCode)))?.value);
}

/**
 * Flip one accrued entry to a terminal state, in place.
 *
 * Only ever moves `accrued` onwards, so a double release cannot pay twice and a reversal cannot undo
 * money that has already left. Returns the entry it changed, or null when there was nothing in that
 * state to change — which is how the caller learns not to move any funds.
 */
export async function settleEntryStatus(
  storage: Storage,
  args: {
    beneficiaryGhii: string; trackingCode: string; fromGhii: string;
    to: 'released' | 'reversed'; releaseMethod?: string;
  },
): Promise<(BeneficiaryEntry & { beneficiaryGhii: string }) | null> {
  // Decided on the stored record: of two releases at the same moment, one changes the entry and the
  // other finds nothing accrued and answers null, so only one caller moves the money.
  let changed: BeneficiaryEntry | null = null;
  await updateBook(storage, args.beneficiaryGhii, args.trackingCode, (value, items) => {
    const entry = items.find(i => i.fromGhii === args.fromGhii && i.status === 'accrued');
    changed = entry ?? null;
    if (!entry) return UNCHANGED;
    entry.status = args.to;
    entry.releasedAt = new Date().toISOString();
    // A share that ends after a partial refund ends as it was booked, as takeBackShare ends one.
    if (args.to === 'reversed' && entry.bookedAmount !== undefined) {
      entry.amount = entry.bookedAmount;
      delete entry.takenBack;
    }
    if (args.releaseMethod) entry.releaseMethod = args.releaseMethod;
    return { ...value, items };
  });
  return changed ? { ...(changed as BeneficiaryEntry), beneficiaryGhii: args.beneficiaryGhii } : null;
}

/**
 * Unwind every accrual booked against one call, because the call was refunded.
 *
 * Reverses only what is still `accrued`. An entry the provider already released is real money that
 * has left their hands, and a refund of the underlying call cannot reach into a third party's account
 * to claw it back — the provider carries that, which is the cost of releasing before the dust settles.
 */
export async function reverseAccrual(
  storage: Storage, trackingCode: string, fromGhii: string,
): Promise<number> {
  const { items } = await storage.listAllMemory({ prefix: benefitKey(trackingCode), limit: 200 });
  let reversed = 0;
  for (const rec of items) {
    const changed = await settleEntryStatus(storage, {
      beneficiaryGhii: rec.ownerGaii, trackingCode, fromGhii, to: 'reversed',
    });
    if (changed) reversed += 1;
  }
  return reversed;
}

/** How much of a payment's sale has gone back in all, against what the sale was. Both in micros. */
export interface SaleReturn { sale: number; returned: number }

/** The part of `amount` that `returned` of the sale stands for: all of it once the whole sale went back. */
export function partReturned(amount: number, r: SaleReturn): number {
  if (r.returned <= 0 || r.sale <= 0) return 0;
  return r.returned >= r.sale ? amount : Math.min(amount, Math.round(amount * (r.returned / r.sale)));
}

/** What one refund did to one share: `taken` came off it, `kept` stays with the beneficiary because it was released or paid. */
export interface ShareTakenBack { beneficiaryGhii: string; trackingCode: string; currency: string; taken: number; kept: number; test: boolean }

/**
 * Take a refund's part of a provider's share back (Jouni, 2026-12-23). A share that is still accrued gets
 * smaller in proportion, and is reversed when the whole sale went back. A share the provider released, or
 * paid, stays with the beneficiary: the answer says how much of it the refund stands for, for the
 * provider to settle with them. `returned` is what has gone back in all, so a report that comes twice
 * changes nothing. Null when it changed nothing.
 */
export async function takeBackShare(
  storage: Storage, args: { beneficiaryGhii: string; trackingCode: string; fromGhii: string; back: SaleReturn },
): Promise<ShareTakenBack | null> {
  let done: ShareTakenBack | null = null;
  await updateBook(storage, args.beneficiaryGhii, args.trackingCode, (value, items) => {
    done = null;
    const entry = items.find(i => i.fromGhii === args.fromGhii);
    const seen = entry?.saleReturned ?? 0;
    if (!entry || entry.status === 'reversed' || args.back.returned <= seen) return UNCHANGED;
    const booked = entry.bookedAmount ?? entry.amount;
    const part = partReturned(booked, args.back) - partReturned(booked, { ...args.back, returned: seen });
    const now = new Date().toISOString();
    entry.saleReturned = args.back.returned;
    if (entry.status === 'accrued') {
      if (args.back.returned >= args.back.sale) {
        entry.amount = booked;
        delete entry.takenBack;
        entry.status = 'reversed';
        entry.releasedAt = now;
      } else {
        entry.bookedAmount = booked;
        entry.takenBack = partReturned(booked, args.back);
        entry.amount = booked - entry.takenBack;
      }
    }
    done = {
      beneficiaryGhii: args.beneficiaryGhii, trackingCode: args.trackingCode, currency: entry.currency, test: entry.test === true,
      taken: entry.status === 'released' || entry.status === 'paid' ? 0 : part,
      kept: entry.status === 'released' || entry.status === 'paid' ? part : 0,
    };
    return { ...value, items };
  });
  return done;
}

/** A payout wanted entries that another payout holds, or that changed since they were quoted. */
export class PayoutEntriesTakenError extends Error {}

/**
 * Claim released entries for one payout, before its settlement is asked for. Every one of them or none:
 * the caller runs this in a transaction, and an entry that is claimed already, is no longer released or
 * has another amount than the one that was signed for throws, which takes the earlier claims back. So of
 * two payouts at the same moment one reaches the payment service (F-985c8a8305).
 */
export async function claimForPayout(
  storage: Storage,
  args: { beneficiaryGhii: string; fromGhii: string; nonce: string; entries: Array<{ trackingCode: string; amount: number }> },
): Promise<void> {
  const at = new Date().toISOString();
  // One order for every payout, so two of them at once wait for each other and never in a circle.
  for (const want of [...args.entries].sort((a, b) => (a.trackingCode < b.trackingCode ? -1 : 1))) {
    await updateBook(storage, args.beneficiaryGhii, want.trackingCode, (value, items) => {
      const entry = items.find(i => i.fromGhii === args.fromGhii && i.status === 'released');
      if (!entry || entry.payoutClaim || entry.amount !== want.amount) {
        throw new PayoutEntriesTakenError(`The share ${want.trackingCode} is not free to be paid.`);
      }
      entry.payoutClaim = { nonce: args.nonce, at };
      return { ...value, items };
    });
  }
}

/** Give back the claims of a payout that moved no money: its entries can be quoted again. */
export async function dropPayoutClaims(
  storage: Storage, args: { beneficiaryGhii: string; fromGhii: string; nonce: string; trackingCodes: string[] },
): Promise<void> {
  for (const trackingCode of args.trackingCodes) {
    await updateBook(storage, args.beneficiaryGhii, trackingCode, (value, items) => {
      const entry = items.find(i => i.fromGhii === args.fromGhii && i.payoutClaim?.nonce === args.nonce);
      if (!entry) return UNCHANGED;
      delete entry.payoutClaim;
      return { ...value, items };
    });
  }
}

/**
 * Mark released entries as PAID, once a rail has confirmed the money moved.
 *
 * Only ever moves `released` onwards, so a confirmation that arrives twice cannot pay twice and a
 * still-accrued share cannot be marked settled without the provider first owning the debt. Returns
 * how many entries it actually changed, which is what the caller reports rather than what it asked for.
 */
export async function markEntriesPaid(
  storage: Storage,
  args: { beneficiaryGhii: string; fromGhii: string; trackingCodes: string[]; rail: string; reference: string; /** The payout: an entry another payout holds is left to it. */ nonce?: string },
): Promise<number> {
  const now = new Date().toISOString();
  let changed = 0;
  for (const trackingCode of args.trackingCodes) {
    let found = false;
    await updateBook(storage, args.beneficiaryGhii, trackingCode, (value, items) => {
      const entry = items.find(i => i.fromGhii === args.fromGhii && i.status === 'released'
        && (!args.nonce || !i.payoutClaim || i.payoutClaim.nonce === args.nonce));
      found = !!entry;
      if (!entry) return UNCHANGED;
      entry.status = 'paid';
      entry.paidAt = now;
      entry.payoutRail = args.rail;
      if (args.reference) entry.payoutReference = args.reference;
      delete entry.payoutClaim;
      return { ...value, items };
    });
    if (found) changed += 1;
  }
  return changed;
}

/** One share as its own record has it, whatever its status. Null when this provider has none under the code. */
export async function readShare(
  storage: Storage, beneficiaryGhii: string, trackingCode: string, fromGhii: string,
): Promise<BeneficiaryEntry | null> {
  return (await sharesUnder(storage, beneficiaryGhii, trackingCode)).find(i => i.fromGhii === fromGhii) ?? null;
}

/**
 * The provider says a released share was paid outside this node: it becomes `paid` on the rail `outside`.
 * Only a released share that no payout holds, so an x402 payout and a mark never settle one share twice.
 * Null when the stored share is in another state.
 */
export async function markEntryPaidOutside(
  storage: Storage,
  args: { beneficiaryGhii: string; fromGhii: string; trackingCode: string; reference: string; by: string },
): Promise<BeneficiaryEntry | null> {
  let changed: BeneficiaryEntry | null = null;
  await updateBook(storage, args.beneficiaryGhii, args.trackingCode, (value, items) => {
    const entry = items.find(i => i.fromGhii === args.fromGhii && i.status === 'released' && !i.payoutClaim);
    changed = entry ?? null;
    if (!entry) return UNCHANGED;
    const at = new Date().toISOString();
    entry.status = 'paid';
    entry.paidAt = at;
    entry.payoutRail = OUTSIDE_RAIL;
    entry.payoutReference = args.reference;
    entry.outsideMarks = [...(entry.outsideMarks ?? []), { reference: args.reference, at, by: args.by }].slice(-OUTSIDE_MARKS_KEPT);
    return { ...value, items };
  });
  return changed;
}

/**
 * The beneficiary says the money of an outside payment did not arrive: the share is released and owed
 * again, and the mark keeps the answer. A share an x402 transfer paid is not touched: the chain shows it.
 * Null when the stored share is not paid outside.
 */
export async function contestEntryPaidOutside(
  storage: Storage,
  args: { beneficiaryGhii: string; fromGhii: string; trackingCode: string; reason?: string; by: string },
): Promise<BeneficiaryEntry | null> {
  let changed: BeneficiaryEntry | null = null;
  await updateBook(storage, args.beneficiaryGhii, args.trackingCode, (value, items) => {
    const entry = items.find(i => i.fromGhii === args.fromGhii && i.status === 'paid' && i.payoutRail === OUTSIDE_RAIL);
    const marks = entry?.outsideMarks ?? [];
    const last = marks.at(-1);
    changed = entry && last ? entry : null;
    if (!entry || !last) return UNCHANGED;
    entry.status = 'released';
    delete entry.paidAt;
    delete entry.payoutRail;
    delete entry.payoutReference;
    const contested = { at: new Date().toISOString(), by: args.by, ...(args.reason ? { reason: args.reason } : {}) };
    entry.outsideMarks = [...marks.slice(0, -1), { ...last, contested }];
    return { ...value, items };
  });
  return changed;
}

function entriesOf(value: unknown): BeneficiaryEntry[] {
  return (value as { items?: BeneficiaryEntry[] } | undefined)?.items ?? [];
}

function flatten(
  records: Array<{ key: string; value: unknown }>,
): Array<BeneficiaryEntry & { trackingCode: string }> {
  const out: Array<BeneficiaryEntry & { trackingCode: string }> = [];
  for (const rec of records) {
    const trackingCode = rec.key.slice('commerce.benefit.'.length);
    for (const e of entriesOf(rec.value)) out.push({ ...e, trackingCode });
  }
  return out.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}

/** One currency's headline, split by the four states an entry can be in. */
export interface BeneficiaryTotals {
    accrued: number;
    released: number;
    paid: number;
    reversed: number;
    entries: number;
}

/**
 * Sum entries into the headline a reader actually wants: by status, and bucketed by CURRENCY.
 *
 * Money micros and morsels are different kinds of quantity, so they are never added together — and
 * there is no morsel bucket at all, because morsels pace usage and are never shared. Getting that
 * wrong produces a number that looks like money and is not.
 *
 * It lived twice, once per door. Two ways of totalling the same ledger is two answers to "what am I
 * owed", which is the one question this whole surface exists to answer.
 */
export function totalsOf(entries: BeneficiaryEntry[]): Record<string, BeneficiaryTotals> {
    const totals: Record<string, BeneficiaryTotals> = {};
    for (const e of entries) {
        const bucket = e.currency;
        const t = totals[bucket] ?? (totals[bucket] = { accrued: 0, released: 0, paid: 0, reversed: 0, entries: 0 });
        t[e.status] += e.amount;
        // What a partial refund took off a share is reversed money too, beside what is left of the share.
        t.reversed += e.takenBack ?? 0;
        t.entries += 1;
    }
    return totals;
}

/**
 * The totals of a reader's shares, and beside them the shares of sales paid with a test payment. A test
 * share counts in `totals` only while its provider takes test money, the rule every purchase follows
 * (test-payment.ts): a provider who takes real payments owes nothing for a sale no money paid
 * (F-52cac75f0b). `test_totals` is there when any entry is a test one.
 */
export async function moneyTotals(
  storage: Storage, entries: BeneficiaryEntry[],
): Promise<{ totals: Record<string, BeneficiaryTotals>; test_totals?: Record<string, BeneficiaryTotals> }> {
  const test = entries.filter(e => e.test);
  if (!test.length) return { totals: totalsOf(entries) };
  const counts = new Map<string, boolean>();
  for (const from of new Set(test.map(e => e.fromGhii))) counts.set(from, await testPaymentsCount(storage, from));
  return { totals: totalsOf(entries.filter(e => !e.test || counts.get(e.fromGhii))), test_totals: totalsOf(test) };
}
