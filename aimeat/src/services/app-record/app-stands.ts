/**
 * @file src/services/app-record/app-stands.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an app is there for a right on it to count: a published version, a draft, or an
 *   app in custody (its identity says so). A right somebody was given on one app is a record of its own,
 *   and it must not become a right on a later app of the same name. The build right asks here
 *   (services/app-rights/dev-grant.ts), and so do the two removals of such records
 *   (services/app/delete-sweep.ts, services/app/gone-app-rights-once.ts).
 * @structure appStands(storage, ownerName, filename)
 * @usage if (!(await appStands(storage, 'alice', 'shop.html'))) …
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { Storage } from '../../storage/interface.js';

/**
 * Is there a version, a draft or a custody of this app? The owner is asked as written and in lower case,
 * because a stored app id may hold either (utils/app-name-match.ts); the filename is exact.
 */
export async function appStands(
  storage: Pick<Storage, 'appFilenamesAmong' | 'getAppIdentityByName'>, ownerName: string, filename: string,
): Promise<boolean> {
  for (const name of new Set([ownerName, ownerName.toLowerCase()])) {
    if ((await storage.appFilenamesAmong({ ownerName: name }, [filename])).length) return true;
    if ((await storage.getAppIdentityByName(name, filename))?.custody) return true;
  }
  return false;
}
