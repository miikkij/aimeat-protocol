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
 * @structure stableIdOfApp(storage, ownerGhii, filename) · stableIdOfAppRef(storage, nodeId, ref) ·
 *   appOfWrite(storage, nodeId)
 * @usage const id = await stableIdOfAppRef(storage, config.nodeId, caller.app);
 * @version-history
 *   v1.1.0 — 2027-01-02 — appOfWrite: the app the running request writes for (Core ID-04).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { Storage } from '../../storage/interface.js';
import { currentAppGrant } from '../../utils/request-context.js';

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

/**
 * The stable id of the app whose grant authorizes the running request, or undefined when the request
 * carries none: the person, an agent, a scheduled run. An app grant resolves to the owner's own
 * identity, so a write that stores only the principal does not say that an app made it. What is
 * written keeps this id as `writtenByApp` (Core ID-04). The grant is read from the request context,
 * so a presigned upload minted under a grant names the app too (noteAppGrant).
 */
export async function appOfWrite(storage: Pick<Storage, 'getAppIdentityByApp'>, nodeId: string): Promise<string | undefined> {
  const app = currentAppGrant()?.app;
  return app ? await stableIdOfAppRef(storage, nodeId, app) ?? undefined : undefined;
}
