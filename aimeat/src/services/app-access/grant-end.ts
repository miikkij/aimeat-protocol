/**
 * @file src/services/app-access/grant-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of one person's grant to a hosted app: the grant is revoked with its refresh
 *   token, and the devices the person let the app notify go with it. The one place, because the owner's
 *   revoke removed the devices and four other paths (a revoked access token, a new author of the app's
 *   name, a deactivated account, an app that no longer exists) did not.
 *
 *   `by: 'owner'` is the owner's own revoke of the whole grant, and only that: it is written on the
 *   grant, and the owner's own app then asks before it is signed in again (services/app/own-app-consent.ts).
 * @structure endAppGrant(storage, grant, by?)
 * @usage await endAppGrant(storage, grant);
 * @version-history
 *   v1.1.0 — 2026-12-26 — `by: 'owner'` marks the grant as ended by its owner (Jouni, 2026-12-26).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import type { AppGrantRecord, Storage } from '../../storage/interface.js';

export async function endAppGrant(
  storage: Pick<Storage, 'updateAppGrant' | 'deletePushSubscriptionsForApp'>,
  grant: Pick<AppGrantRecord, 'grantId' | 'app' | 'owner'>,
  by?: 'owner',
): Promise<void> {
  await storage.updateAppGrant(grant.grantId, {
    revoked: true, refreshTokenHash: null, ...(by === 'owner' ? { endedByOwnerAt: new Date().toISOString() } : {}),
  });
  await storage.deletePushSubscriptionsForApp(grant.app, grant.owner);
}
