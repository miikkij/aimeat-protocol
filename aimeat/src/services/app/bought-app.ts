/**
 * @file src/services/app/bought-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app of a closed account for the people who took it before the account closed. On a node
 *   that hides a closed account's content (moderation.hide_closed_content) every app of that account reads as
 *   hidden, and a licence keeps the app open for the person who holds it: what a buyer paid for goes on
 *   working. An app that an operator hid, or that a moderator decided against, is closed for its buyers too, as
 *   it was before.
 *
 *   A session-less app origin serves such an app only against a grant minted while the app is hidden
 *   (access-token.ts, the mark `hid`), which the apex gives to a licence holder, and to the members of the
 *   organism the app is opened to (../app-access/read-gate.ts hiddenFromMember). The licence decides, not the
 *   app's pacing amount today: its owner may have made the app free after people took it.
 * @structure mayReadBoughtApp · resolveBoughtApp
 * @usage
 *   if (await hiddenFromReader(current, owner, reader) && !(await mayReadBoughtApp(storage, nodeId, current, auth, version))) → 404
 * @version-history
 *   2026-12-28 — The header names the second holder of such a grant, a member of the organism the app is
 *     opened to (security review portion 85, C-4).
 *   2026-12-28 — An app that has no pacing amount any more is served to its licence holders too;
 *     hiddenByClosureOnly moved to app-record/access-facts.ts (security review portion 85, B-8, B-1).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import type { AppRecord, Storage } from '../../storage/interface.js';
import { ownerCoordinate } from '../../utils/gaii.js';
import { isNodeAccount } from '../audience.js';
import { hiddenByClosureOnly, resolveAppTarget, type HiddenApp } from '../app-record/access-facts.js';
import { hasLicenseUnderAnyName } from '../app-rights/former-names.js';

/** May this caller still read the app of a closed account, by a licence for the version it asks for? */
export async function mayReadBoughtApp(
  storage: Storage, nodeId: string, app: HiddenApp & Pick<AppRecord, 'ownerGaii'>,
  auth: { sub: string; owner: string; roles: string[]; anonymous?: boolean; federated?: boolean } | undefined, version: number,
): Promise<boolean> {
  if (!auth || !hiddenByClosureOnly(app) || !isNodeAccount(auth)) return false;
  return hasLicenseUnderAnyName(storage, ownerCoordinate(auth, nodeId), app.ownerGaii, app.filename, undefined, version);
}

/** The app of a closed account an app origin may serve, only ever against a buyer's or a member's grant, or null. */
export async function resolveBoughtApp(storage: Storage, target: string): Promise<AppRecord | null> {
  const app = await resolveAppTarget(storage, target);
  return app && hiddenByClosureOnly(app) ? app : null;
}
