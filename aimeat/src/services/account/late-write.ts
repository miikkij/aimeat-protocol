/**
 * @file src/services/account/late-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The conditions (storage/account-hold.ts) of a write that is made for an account and can
 *   land after the account is erased: the account is read when the work starts (mark.ts), and the
 *   storage asks for it once more in the write itself.
 *
 *   TWO WAYS TO USE IT. A write that gives a right or stores a credential takes accountsNow: it reads the
 *   accounts at the start and runs any storage write while they stand, or throws AccountGoneError, which
 *   REST and MCP answer as 410 ACCOUNT_GONE. The mail and the messages, which store another row or none
 *   when an account is gone, pass an AccountHold to their storage method.
 *
 *   A NEW TABLE that gives a right or stores a credential is written through accountsNow. Name every
 *   account that the row gives something to or takes something from: the giver and the receiver.
 *
 *   WHAT GOES INTO write(): storage calls only. A model, another server or a file is asked before it,
 *   and events and mails go out after it, because on SQLite it stops every other write of the node and on
 *   PostgreSQL it can run a second time after a lost deadlock.
 * @structure ACCOUNT_GONE · AccountGoneError · AccountsNow · accountsNow(storage, actor, others?, opts?) ·
 *   whileAccountStands(storage, identity, mark) → AccountHold ·
 *   whileAccountsStand(storage, parties) → AccountHold · holdOn(identities, settle)
 * @usage
 *   const accounts = await accountsNow(storage, ownerGhii, [recipient]);   // first, before any check or wait
 *   const row = await accounts.write(() => storage.createConsent(record)); // throws AccountGoneError
 *
 *   const mark = await accountMark(storage, ghii);
 *   const stored = await storage.createOutboundContact(row, whileAccountStands(storage, ghii, mark));   // null: gone
 * @version-history
 *   v1.2.0 — 2026-12-25 — accountsNow and AccountGoneError: one form for every write that gives a right or
 *     stores a credential (security review portion 58, C1).
 *   v1.1.0 — 2026-12-25 — whileAccountsStand: a contact is accepted only while both its accounts stand
 *     (security review, item 51.4a).
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.4a and 51.4b).
 */
import type { AccountHold } from '../../storage/account-hold.js';
import type { Storage } from '../../storage/interface.js';
import { madeAfter, recordIssuedAt } from '../../auth/credential-age.js';
import { localAccountOf } from '../../utils/gaii.js';
import { accountMark } from './mark.js';

/** The code of the refusal, for a caller that maps it to an error of its own. */
export const ACCOUNT_GONE = 'ACCOUNT_GONE';

/** A write whose account was erased after the work for it started. Nothing was stored. */
export class AccountGoneError extends Error {
  readonly code = ACCOUNT_GONE;
  /** Read by the global error handler (middleware/fallback-handlers.ts) and by mcp/tool-fault.ts. */
  readonly status = 410;
  readonly answerCode = ACCOUNT_GONE;
  constructor() {
    super('The account this was started for no longer exists on this node, so nothing was saved for it.');
    this.name = 'AccountGoneError';
  }
}

/** The accounts a piece of work is for, as they were when it started. */
export interface AccountsNow {
  /**
   * Run `store` while every one of these accounts is the one it was at the start, held against their
   * erasure until it is committed. Throws AccountGoneError and stores nothing when one is not.
   */
  write<T>(store: () => Promise<T>): Promise<T>;
}

/**
 * Read the accounts a write is for. Call it when the work starts, before the checks that let the caller
 * act and before any wait.
 *
 * `actor` is the account the request acts for: it was there when the request was admitted, so with none
 * here now it is gone already. `others` are the accounts the row also gives something to or takes
 * something from; a name that nobody has here stays allowed when it was so at the start, as before.
 * An identity of another node has no account here and is never refused.
 *
 * `startedAt` is for work that began in an earlier request (a sign-in round at another service): an
 * actor's account made after that time is another one under the same name.
 */
export async function accountsNow(
  storage: Storage, actor: string | null, others: readonly string[] = [], opts: { startedAt?: string } = {},
): Promise<AccountsNow> {
  const parties: Array<{ identity: string; mark: string | null }> = [];
  for (const identity of new Set([...(actor ? [actor] : []), ...others])) parties.push({ identity, mark: await accountMark(storage, identity) });
  const name = actor && opts.startedAt ? localAccountOf(actor) : null;
  const actorGone = !!actor && (parties[0]!.mark === null
    || (!!name && madeAfter((await storage.getOwner(name))?.createdAt, recordIssuedAt(opts.startedAt))));
  return {
    async write(store) {
      if (actorGone) throw new AccountGoneError();
      const hold = whileAccountsStand<true>(storage, parties);
      return storage.withAccounts(hold.accounts, async () => {
        if (!await hold.settle(true)) throw new AccountGoneError();
        return store();
      });
    },
  };
}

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
