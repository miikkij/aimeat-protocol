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
 *   (access-token.ts, the mark `hid`), which the apex gives to a licence holder.
 * @structure hiddenByClosureOnly · mayReadBoughtApp · resolveBoughtApp
 * @usage
 *   if (await hiddenFromReader(current, owner, reader) && !(await mayReadBoughtApp(storage, nodeId, current, auth, version))) → 404
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppRecord, Storage } from '../../storage/interface.js';
import { targetWithheld } from '../../storage/withheld-state.js';
import { ownerCoordinate } from '../../utils/gaii.js';
import { isNodeAccount } from '../audience.js';
import { resolveAppTarget } from '../app-record/access-facts.js';
import { appIsPaced } from '../app-record/pacing.js';
import { hasLicenseUnderAnyName } from '../app-rights/former-names.js';

type HiddenApp = Pick<AppRecord, 'ownerName' | 'filename'> & Partial<Pick<AppRecord, 'withheld'>>;

/** Is the app hidden for no other reason than its owner's closed account? `withheld` is only on a row whose hide is not stored. */
export function hiddenByClosureOnly(app: HiddenApp): boolean {
  return app.withheld === true && !targetWithheld('app', `${app.ownerName}/${app.filename}`);
}

/** May this caller still read the app of a closed account, by a licence for the version it asks for? */
export async function mayReadBoughtApp(
  storage: Storage, nodeId: string, app: HiddenApp & Pick<AppRecord, 'ownerGaii'>,
  auth: { sub: string; owner: string; roles: string[]; anonymous?: boolean; federated?: boolean } | undefined, version: number,
): Promise<boolean> {
  if (!auth || !hiddenByClosureOnly(app) || !isNodeAccount(auth)) return false;
  return hasLicenseUnderAnyName(storage, ownerCoordinate(auth, nodeId), app.ownerGaii, app.filename, undefined, version);
}

/** The app of a closed account an app origin may serve against a buyer's grant, or null. */
export async function resolveBoughtApp(config: AimeatConfig, storage: Storage, target: string): Promise<AppRecord | null> {
  const app = await resolveAppTarget(storage, target);
  return app && hiddenByClosureOnly(app) && appIsPaced(config, app.manifest) ? app : null;
}
