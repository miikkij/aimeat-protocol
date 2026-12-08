/**
 * @file src/services/app/transfer/custody-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app in operator custody keeps serving its content, and its paid calls, its sales
 *   and its AI use stop until an operator gives it to someone (app space spec §10; ruling 2026-12-08,
 *   item 1: the custody account must not carry another person's costs). The places that start a cost
 *   ask this one function: the AI completion an app's call makes, an app tool call and the open of a
 *   product purchase.
 * @structure APP_IN_CUSTODY · appInCustody
 * @usage if (await appInCustody(storage, nodeId, 'alice/game.html')) refuse(423, APP_IN_CUSTODY, …);
 * @version-history
 *   v1.1.0 — 2026-12-08 — Custody 'organism' stops the same costs; the message names both kinds (app
 *     space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { Storage } from '../../../storage/interface.js';

export const APP_IN_CUSTODY = 'APP_IN_CUSTODY';
export const APP_IN_CUSTODY_MESSAGE = 'This app is in custody: the person who answered for it left or deleted their account, and it waits to be given to someone (by an operator, or by the owners of the organism it belongs to). Until then it serves its content, and its paid calls, sales and AI use are stopped.';

/** Whether the app `owner/filename` (or `owner@node/filename`) is in custody of either kind. */
export async function appInCustody(storage: Storage, nodeId: string, appRef: string): Promise<boolean> {
  const slash = appRef.indexOf('/');
  if (slash <= 0) return false;
  const owner = appRef.slice(0, slash);
  const ghii = owner.includes('@') ? owner : `${owner}@${nodeId}`;
  const id = await storage.getAppIdentityByApp(ghii, appRef.slice(slash + 1));
  return !!id?.custody;
}
