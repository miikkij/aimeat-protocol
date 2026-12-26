/**
 * @file src/commerce/payment-accounts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The accounts of a payment's seller and buyer, as they were before the money was collected.
 *   A provider can take seconds to answer, and an account can be erased in that time. Its name is then free
 *   for the next person who registers it. So nothing about the payment is written under a name whose account
 *   is gone, and no book of somebody else names the erased person.
 *
 *   A completion makes it before the collect and carries it on the PaymentContext, so what records a payment
 *   that did not go back (undelivered-payment.ts, possible-payment.ts) asks the same accounts.
 *
 *   An identity with no account here when the payment started (a guest, a party, a place, another node's
 *   person) has none to lose and is never called gone.
 * @structure PaymentAccounts · paymentAccounts(storage, identities)
 * @usage
 *   const accounts = await paymentAccounts(storage, [sellerGhii, buyerGhii]);   // before the collect
 *   await accounts.write([sellerGhii, buyerGhii], () => storeTheSale());        // throws AccountGoneError
 * @version-history
 *   2026-12-26 — writeForSeller also writes the buyer's line of a pacing that came back; no code change
 *     (security review portion 60).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58).
 */
import type { Storage } from '../storage/interface.js';
import { AccountGoneError, whileAccountsStand } from '../services/account/late-write.js';
import { accountMark } from '../services/account/mark.js';
import { erasedPartyPseudonym } from '../storage/erased-party.js';

export interface PaymentAccounts {
  /** Read one more account now, for work that finds out later whom it is about. One that is known already stays as it was. */
  add(identity: string): Promise<void>;
  /** Whether the account behind `identity` was here when the payment started and is not here now. */
  gone(identity: string): Promise<boolean>;
  /** The name a book of somebody else gives `identity`: a pseudonym when its account is gone, one for each payment. */
  nameOf(identity: string): Promise<string>;
  /**
   * Run `store` while the accounts of `identities` stand, held against their erasure until it is committed.
   * Throws AccountGoneError and stores nothing when one is gone. Storage calls only (services/account/late-write.ts).
   */
  write<T>(identities: readonly string[], store: () => Promise<T>): Promise<T>;
  /** write() for a purchase that is claimed: `gone` is the answer when an account it belongs to is gone. */
  claim<T>(identities: readonly string[], store: () => Promise<T>): Promise<T | 'gone'>;
  /**
   * Store a record of the seller's that names the buyer. `store` gets the name to write. Null, and nothing
   * stored, when the seller's account is gone. The buyer's own ledger line that names the seller is the same
   * rule with the two changed over (services/metered/settlement.ts).
   */
  writeForSeller<T>(sellerGhii: string, buyer: string, store: (buyerName: string) => Promise<T>): Promise<T | null>;
  /** For notify(): a notice reaches only the account that was here when the payment started. */
  noticeFor(identity: string): { accountSince?: string };
}

/** Read the accounts behind `identities` now. Call it before the collect. */
export async function paymentAccounts(storage: Storage, identities: ReadonlyArray<string | null | undefined>): Promise<PaymentAccounts> {
  const startedAt = new Date().toISOString();
  const marks = new Map<string, string | null>();
  const pseudonyms = new Map<string, string>();
  const add = async (identity: string): Promise<void> => {
    if (identity && !marks.has(identity)) marks.set(identity, await accountMark(storage, identity));
  };
  for (const identity of identities) if (identity) await add(identity);

  const gone = async (identity: string): Promise<boolean> => {
    const mark = marks.get(identity);
    return !!mark && await accountMark(storage, identity) !== mark;
  };
  const pseudonymOf = (identity: string): string => {
    const name = pseudonyms.get(identity) ?? erasedPartyPseudonym();
    pseudonyms.set(identity, name);
    return name;
  };
  const write = async <T>(who: readonly string[], store: () => Promise<T>): Promise<T> => {
    // Only the ones that had an account: a seller without one stays allowed, as before.
    const parties = [...new Set(who)].filter(identity => marks.get(identity)).map(identity => ({ identity, mark: marks.get(identity)! }));
    if (!parties.length) return store();
    const hold = whileAccountsStand<true>(storage, parties);
    return storage.withAccounts(hold.accounts, async () => {
      if (!await hold.settle(true)) throw new AccountGoneError();
      return store();
    });
  };
  const orGone = async <T>(work: Promise<T>): Promise<T | null> => {
    try {
      return await work;
    } catch (err) {
      if (err instanceof AccountGoneError) return null;
      throw err;
    }
  };

  return {
    add, gone, write,
    async claim(identities, store) {
      const claimed = await orGone(write(identities, async () => ({ answer: await store() })));
      return claimed ? claimed.answer : 'gone';
    },
    nameOf: async identity => (await gone(identity) ? pseudonymOf(identity) : identity),
    async writeForSeller(sellerGhii, buyer, store) {
      const stored = await orGone(write([sellerGhii, buyer], () => store(buyer)));
      if (stored !== null || await gone(sellerGhii)) return stored;
      return orGone(write([sellerGhii], () => store(pseudonymOf(buyer))));
    },
    noticeFor: identity => (marks.get(identity) ? { accountSince: startedAt } : {}),
  };
}
