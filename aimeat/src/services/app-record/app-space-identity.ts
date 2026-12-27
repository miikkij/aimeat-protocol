/**
 * @file src/services/app-record/app-space-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's stable id read from the names a request carries: an app grant names its app
 *   as `owner/filename` (AppGrantRecord.app, the token's `app` claim), and the stable id is what the
 *   app space and a record's `writtenByApp` key on.
 *
 *   NO CACHE. One indexed row read per app write; a cache would be process-local state that a delete
 *   on another process leaves wrong (check:process-local).
 * @structure stableIdOfApp(storage, ownerGhii, filename) · stableIdOfAppRef(storage, nodeId, ref)
 * @usage const id = await stableIdOfAppRef(storage, config.nodeId, caller.app);
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { Storage } from '../../storage/interface.js';

/** The stable id of one owner's app, or null when the app has none (yet). */
export async function stableIdOfApp(
  storage: Pick<Storage, 'getAppIdentityByApp'>, ownerGhii: string, filename: string,
): Promise<string | null> {
  return (await storage.getAppIdentityByApp(ownerGhii, filename))?.appId ?? null;
}

/**
 * The stable id of the app an `owner/filename` reference names on this node, or null when the
 * reference is not an app (a `portfolio:` target, an empty file name) or the app has no id.
 */
export async function stableIdOfAppRef(
  storage: Pick<Storage, 'getAppIdentityByApp'>, nodeId: string, ref: string | null | undefined,
): Promise<string | null> {
  if (!ref || ref.includes(':')) return null;
  const slash = ref.indexOf('/');
  if (slash <= 0 || slash === ref.length - 1) return null;
  const owner = ref.slice(0, slash);
  const filename = ref.slice(slash + 1);
  const ghii = owner.includes('@') ? owner : `${owner}@${nodeId}`;
  return stableIdOfApp(storage, ghii, filename);
}
