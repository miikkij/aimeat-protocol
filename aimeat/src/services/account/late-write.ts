/**
 * @file src/services/account/late-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The conditions (storage/account-hold.ts) of a write that is made for an account and can
 *   land after the account is erased: the account is read when the work starts (mark.ts), and the
 *   storage asks for it once more in the write itself.
 *
 *   Who uses it: the outbound mail (services/outbound/) and the messages (services/message/,
 *   services/conversation/, services/contact/, services/contacts.ts).
 * @structure whileAccountStands(storage, identity, mark) → AccountHold ·
 *   whileAccountsStand(storage, parties) → AccountHold · holdOn(identities, settle)
 * @usage
 *   const mark = await accountMark(storage, ghii);
 *   const stored = await storage.createOutboundContact(row, whileAccountStands(storage, ghii, mark));   // null: gone
 * @version-history
 *   v1.1.0 — 2026-12-25 — whileAccountsStand: a contact is accepted only while both its accounts stand
 *     (security review, item 51.4a).
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.4a and 51.4b).
 */
import type { AccountHold } from '../../storage/account-hold.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { accountMark } from './mark.js';

/** A condition on the accounts behind `identities`. An identity of another node has no account here to hold. */
export function holdOn<T>(identities: readonly string[], settle: AccountHold<T>['settle']): AccountHold<T> {
  const names = identities.map(localAccountOf).filter((n): n is string => !!n);
  return { accounts: [...new Set(names)].sort(), settle };
}

/** Store the row only while the account behind each identity is the one its mark was read from. */
export function whileAccountsStand<T>(storage: Storage, parties: ReadonlyArray<{ identity: string; mark: string | null }>): AccountHold<T> {
  return holdOn(parties.map(p => p.identity), async row => {
    for (const p of parties) if (await accountMark(storage, p.identity) !== p.mark) return null;
    return row;
  });
}

/** Store the row only while the account behind `identity` is the one `mark` was read from. */
export function whileAccountStands<T>(storage: Storage, identity: string, mark: string | null): AccountHold<T> {
  return whileAccountsStand(storage, [{ identity, mark }]);
}
