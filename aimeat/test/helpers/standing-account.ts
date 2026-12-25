/**
 * @file test/helpers/standing-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account behind the person a unit test acts as. A write that gives a right or stores a
 *   credential is stored only while that account is there (services/account/late-write.ts accountsNow),
 *   as it always is for a person who is signed in to a running node.
 * @structure standingAccount(storage, name)
 * @usage beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Storage } from '../../src/storage/interface.js';

/** Make the account `name`, unless it is there already. */
export async function standingAccount(storage: Pick<Storage, 'getOwner' | 'createOwner'>, name: string): Promise<void> {
  if (await storage.getOwner(name)) return;
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
}
