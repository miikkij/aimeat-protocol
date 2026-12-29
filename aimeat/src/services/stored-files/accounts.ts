/**
 * @file src/services/stored-files/accounts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The accounts a stored file is for, read when its upload starts, so the file is stored only
 *   while they stand (services/account/late-write.ts accountsNow). A file is the property of the account
 *   its namespace belongs to; a file in an app's own space (`app:<appId>`) is the app owner's, and names
 *   the person who wrote it. An account erased while the bytes are on their way takes no file: its name is
 *   released, and the next person to register it would hold the file.
 * @structure fileAccountsNow(storage, holder, writer?) → AccountsNow
 * @usage
 *   const accounts = await fileAccountsNow(storage, holder, principal);   // before the body is read
 *   await writeStorageFile(deps, holder, { …, accounts });                // AccountGoneError: 410, nothing stored
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { accountsNow, type AccountsNow } from '../account/late-write.js';

/**
 * Read them before the checks that let the upload in and before its bytes arrive. An identity with no
 * account here at that moment (another node's, the shared anonymous one) stays allowed, as accountsNow
 * says of the accounts beside the actor: whether the caller may write at all is asked by those checks.
 */
export async function fileAccountsNow(storage: Storage, holder: string, writer?: string): Promise<AccountsNow> {
  const space = parseAppSpaceOwner(holder);
  const owner = space ? (await storage.getAppIdentity(space.appId))?.ownerGhii : holder;
  return accountsNow(storage, null, [owner, writer].filter((i): i is string => !!i));
}
