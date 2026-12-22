/**
 * @file src/services/app/grant-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The end of one person's grant to a hosted app: the grant is revoked with its refresh
 *   token, and the devices the person let the app notify go with it. The one place, because the owner's
 *   revoke removed the devices and four other paths (a revoked access token, a new author of the app's
 *   name, a deactivated account, an app that no longer exists) did not.
 * @structure endAppGrant(storage, grant)
 * @usage await endAppGrant(storage, grant);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32).
 */
import type { AppGrantRecord, Storage } from '../../storage/interface.js';

export async function endAppGrant(
  storage: Pick<Storage, 'updateAppGrant' | 'deletePushSubscriptionsForApp'>,
  grant: Pick<AppGrantRecord, 'grantId' | 'app' | 'owner'>,
): Promise<void> {
  await storage.updateAppGrant(grant.grantId, { revoked: true, refreshTokenHash: null });
  await storage.deletePushSubscriptionsForApp(grant.app, grant.owner);
}
