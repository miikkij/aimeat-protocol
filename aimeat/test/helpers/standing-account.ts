/**
 * @file test/helpers/standing-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account behind the person a unit test acts as. A write that gives a right or stores a
 *   credential is stored only while that account is there (services/account/late-write.ts accountsNow),
 *   as it always is for a person who is signed in to a running node.
 * @structure standingAccount(storage, name) · standingAccountReads (for a storage double)
 * @usage beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
 * @version-history
 *   v1.1.0 — 2026-12-25 — Takes a full identity too, and standingAccountReads for a storage double.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Storage } from '../../src/storage/interface.js';

/**
 * What a storage double answers when the account it is asked for is there. Spread it into the double:
 * `{ ...standingAccountReads, createPackage: … } as unknown as Storage`.
 */
export const standingAccountReads = {
  getGHII: async (ghii: string) => ({ ghii, createdAt: '2026-01-01T00:00:00.000Z' }),
  withAccounts: async <T>(_accounts: readonly string[], work: () => Promise<T>): Promise<T> => work(),
};

/** Make the account of `identity` (`alice` or `alice@node`), unless it is there already. */
export async function standingAccount(storage: Pick<Storage, 'getOwner' | 'createOwner'>, identity: string): Promise<void> {
  const name = identity.replace(/@.*$/, '');
  if (await storage.getOwner(name)) return;
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
}
