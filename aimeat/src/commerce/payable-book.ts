/**
 * @file src/commerce/payable-book.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The seller's payable book: one memory record per settled money sale
 *   (`commerce.payable.{trackingCode}` under the seller's GHII) listing what they are owed or have
 *   received and on which rail. AIMEAT never holds the money — this is bookkeeping the receipt and
 *   the Wallet tab read, shared by every money handler so one sale is booked one way.
 * @structure PayableEntry · bookPayable · notePayableBilledVia · reversePayable · payableHolders · listPayables
 * @usage await bookPayable(ctx, sellerGhii, trackingCode, { amount, currency, method: 'stripe', status: 'settled' });
 * @version-history
 *   2026-12-25 — bookPayable writes nothing for an account erased since the payment started (security review
 *     portion 58).
 *   2026-12-23 — A released share reads as settled once it is paid, an entry of a test payment says so, and
 *     reversePayable takes the part of a partial refund (security review portion 43, F-1370bb7148,
 *     F-52cac75f0b, coherence C1).
 *   2026-12-22 — reversePayable: a paid call that failed takes the seller's claim back, and listPayables
 *     leaves a reversed entry out (security review portion 34, F-6569f17282).
 *   2026-12-22 — listPayables reads every page and the books of the account's agents too (security review portion 36,
 *     F-be69762e83).
 *   2026-12-16 — notePayableBilledVia: a charge to a member account's forwarded call names the server that owes it on the
 *     statement (`billedVia`, federation phase A.3).
 *   2026-10-18 — bookPayable appends on the record's version (services/record-cas.ts), so two entries
 *     booked under one tracking code at the same moment both persist
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.0.0 — 2026-07-28 — Extracted into core when the ee/ module was removed; both money handlers
 *     (Stripe, invoice) and the Wallet tab now read one shape.
 */
import type { Storage } from '../storage/interface.js';
import type { PaymentContext } from './types.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { localAccountName } from '../utils/gaii.js';
import { listAllMemoryPages } from '../storage/memory-pages.js';
import { listBeneficiaryEntries, partReturned, type SaleReturn } from './beneficiary-book.js';

/** One line in a seller's payable book. `settled` = the money already reached them. */
export interface PayableEntry {
  amount: number;
  currency: string;
  reference?: string;
  buyerGhii?: string;
  method: string;
  status: 'settled' | 'pending';
  at: string;
  /**
   * The server that owes this on the money statement of the two servers' settlement, for a charge to a
   * member account's forwarded call: the seller invoices that server's operator, not the member account
   * (federation phase A.3).
   */
  billedVia?: string;
  /** Set when the sale did not happen after all: nothing is owed, and the entry is kept as the record of it. */
  reversedAt?: string;
  /** The payment moved no money (seller-money-mode.ts movedNoMoney): shown, and counted in no sum of money. */
  test?: true;
  /** The amount as it was booked, once a partial refund made `amount` smaller. */
  bookedAmount?: number;
  /** How much of the sale had gone back when this entry was last changed, so one refund counts once. */
  saleReturned?: number;
}

const payableKey = (trackingCode: string): string => `commerce.payable.${trackingCode}`;

/** Append one entry to the seller's payable book, creating the record on first use. */
export async function bookPayable(
  ctx: PaymentContext, toGhii: string, trackingCode: string, entry: Omit<PayableEntry, 'at'>,
): Promise<void> {
  const at = new Date().toISOString();
  const book = () => updateRecord(ctx.storage, toGhii, payableKey(trackingCode),
    v => ({ ...((v as { items?: unknown[] } | null | undefined) ?? {}) }),
    value => ({ ...value, items: [...(Array.isArray(value.items) ? value.items : []), { ...entry, at }] }),
    { tag: 'commerce', visibility: 'owner' });
  // An account erased since the payment started gets no entry: the next person with the name would read it.
  await (ctx.accounts ? ctx.accounts.write([toGhii], book) : book());
}

/** Mark the entries of `trackingCode` in the seller's book as owed by server `node` on the statement (phase A.3). */
export async function notePayableBilledVia(storage: Storage, sellerGhii: string, trackingCode: string, node: string): Promise<void> {
  await updateRecord(storage, sellerGhii, payableKey(trackingCode),
    v => ({ ...((v as { items?: unknown[] } | null | undefined) ?? {}) }),
    value => ({ ...value, items: (Array.isArray(value.items) ? value.items : []).map(e => ({ ...(e as object), billedVia: node })) }),
    { tag: 'commerce', visibility: 'owner' });
}

/**
 * Take back what `trackingCode` gave the seller a claim to: every entry of it is marked reversed and
 * stays as the record of it. With `back`, the part of the sale that went back so far takes its part of
 * each entry, and the whole sale takes all of it. A second call for the same refund changes nothing.
 */
export async function reversePayable(storage: Storage, sellerGhii: string, trackingCode: string, back?: SaleReturn): Promise<void> {
  await updateRecord<{ items?: PayableEntry[] } | null>(storage, sellerGhii, payableKey(trackingCode),
    v => (v && typeof v === 'object' ? v as { items?: PayableEntry[] } : null),
    cur => {
      const items = cur?.items;
      if (!Array.isArray(items)) return UNCHANGED;
      const at = new Date().toISOString();
      const after = items.map(e => (e.reversedAt ? e : takeBack(e, back, at)));
      return after.some((e, i) => e !== items[i]) ? { ...cur, items: after } : UNCHANGED;
    }, { tag: 'commerce', visibility: 'owner' });
}

/** One entry less what went back of its sale, or the same object when this refund is in it already. */
function takeBack(e: PayableEntry, back: SaleReturn | undefined, at: string): PayableEntry {
  const booked = e.bookedAmount ?? e.amount;
  if (!back || back.returned >= back.sale) return { ...e, amount: booked, ...(back ? { saleReturned: back.returned } : {}), reversedAt: at };
  if (back.returned <= (e.saleReturned ?? 0)) return e;
  return { ...e, amount: booked - partReturned(booked, back), bookedAmount: booked, saleReturned: back.returned };
}

/** The namespaces a seller's payable entries are in: the account's, and those of its agents (listPayables says why). */
export async function payableHolders(storage: Storage, sellerGhii: string): Promise<Set<string>> {
  return new Set([sellerGhii, ...(await storage.getAgentsByOwner(localAccountName(sellerGhii))).map(a => a.gaii)]);
}

const SHARE_CODE = 'benef_';

/**
 * Every payable entry booked for a seller, newest first: every page, and what was booked in the name of one of
 * the account's agents. A listing an agent made named the agent as the seller until 2026-12-22, so the money
 * of its contracts is in the agent's namespace (security review portion 36, F-be69762e83). It is the
 * account's money: an agent acts for its owner.
 *
 * A RELEASED SHARE IS PAID IN THE SHARE'S OWN RECORD. Its entry here (`benef_<code>`) was written once,
 * `pending`, and stayed pending after the payout (F-1370bb7148), so whether it is paid is read from the
 * share (beneficiary-book.ts), which every payout writes. Entries written before 2026-12-23 are right too.
 */
export async function listPayables(
  storage: Storage, sellerGhii: string,
): Promise<Array<PayableEntry & { trackingCode: string }>> {
  const out: Array<PayableEntry & { trackingCode: string }> = [];
  for (const holder of await payableHolders(storage, sellerGhii)) {
    const { items } = await listAllMemoryPages(storage, { prefix: 'commerce.payable.', ownerPrefix: holder });
    for (const rec of items) {
      if (rec.ownerGaii !== holder) continue;
      const trackingCode = rec.key.slice('commerce.payable.'.length);
      const entries = (rec.value as { items?: PayableEntry[] } | undefined)?.items ?? [];
      for (const e of entries) if (!e.reversedAt) out.push({ ...e, trackingCode });
    }
  }
  const shares = out.filter(e => e.status === 'pending' && e.trackingCode.startsWith(SHARE_CODE));
  if (shares.length) {
    // `buyerGhii` of a share's entry is the provider who owes it (beneficiary-release.ts).
    const paid = new Set((await listBeneficiaryEntries(storage, sellerGhii))
      .filter(e => e.status === 'paid').map(e => `${SHARE_CODE}${e.trackingCode}\n${e.fromGhii}`));
    for (const e of shares) if (paid.has(`${e.trackingCode}\n${e.buyerGhii}`)) e.status = 'settled';
  }
  return out.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
}
