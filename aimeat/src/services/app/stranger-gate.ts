/**
 * @file src/services/app/stranger-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an API read of an app tells the caller that the app exists: an unlisted app behind
 *   an access code answers a caller with no relation to it as a missing app does. It asks after the two
 *   gates of read-gate.ts, and appReadRefusal() is all of them for the reads that describe an app.
 *
 *   A file of its own because it asks who may develop the app (dev-grant.ts), which reads organisms and
 *   workspaces. read-gate.ts is imported by the AI policy, and those import the AI service, so the same
 *   question there is an import cycle (check:import-cycles).
 * @structure appReadRefusal() · codedFromStranger()
 * @usage
 *   const refusal = await appReadRefusal(storage, config, app, current, reader, notFoundMessage);
 *   if (refusal) return refuse(refusal.status, refusal.code, refusal.message);
 * @version-history
 *   v1.0.1 — 2026-12-26 — A member of the organism the app is open to, or belongs to, is no stranger.
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 1, row 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import { appListingOf } from '../../storage/types/apps.js';
import { isSameAccount } from '../../utils/same-account.js';
import { audienceAllows, isNodeAccount, isOrganismMember, parseAudience } from '../audience.js';
import { effectiveDevLevel } from './dev-grant.js';
import { getMember } from './members.js';
import { boundOrganismOf } from './organism-binding/gate.js';
import { gatesRefusal, type AppReader } from './read-gate.js';
import { hasLicenseUnderAnyName } from './transfer/former-names.js';

/**
 * gatesRefusal() for the reads that describe an app (its versions, forks and lineage): an app behind
 * a code that its owner keeps out of every listing is the missing app's 404 as well for a caller who
 * does not know it (codedFromStranger).
 */
export async function appReadRefusal(
  storage: Storage, config: AimeatConfig, app: AppRecord, current: AppRecord, reader: AppReader, notFoundMessage: string,
): Promise<{ status: number; code: string; message: string } | null> {
  const refusal = await gatesRefusal(storage, config, app, current, reader, notFoundMessage);
  if (refusal) return refusal;
  return await codedFromStranger(storage, app, current, reader) ? { status: 404, code: 'NOT_FOUND', message: notFoundMessage } : null;
}

/**
 * Whether an API answer keeps silent about an app: it has an access code, it is in no listing, and
 * the caller has no relation to it. A relation is the owner's account, an opening grant (minted after
 * the code was given), a place on the app's member list, a right to develop it, a licence, membership
 * of the organism the app is open to or belongs to, or the operator's pass. An app open to anyone or to
 * every signed-in account gives no relation by that. A listed app is named by its owner's own choice, so it answers as before; so does
 * the page a browser gets at the address, which asks for the code. Ask it after the gates above.
 */
export async function codedFromStranger(
  storage: Storage, app: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename'>, current: AppRecord, reader: AppReader,
): Promise<boolean> {
  if (!current.accessCode || appListingOf(current) !== 'unlisted') return false;
  if (reader.accessGranted && await reader.accessGranted()) return false;
  if (isNodeAccount(reader.auth)) {
    const viewer = await reader.viewerOwner();
    if (isSameAccount(viewer, app.ownerName)) return false;
    if (await getMember(storage, `${app.ownerName}/${app.filename}`, viewer)) return false;
    if (await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal: viewer })) return false;
    const access = parseAudience(current.access);
    if (access?.level === 'organism' && await audienceAllows(storage, access, reader.auth)) return false;
    const bound = await boundOrganismOf(storage, app.ownerGaii, app.filename);
    if (bound && await isOrganismMember(storage, bound.organism.id, reader.auth, bound.organism)) return false;
    if (await hasLicenseUnderAnyName(storage, ownerCoordinateOf(viewer, app.ownerGaii), app.ownerGaii, app.filename)) return false;
  }
  return !(await reader.operatorReads());
}

/** The bare account name in the coordinate form a licence is kept under: on the node of the app's own owner. */
function ownerCoordinateOf(account: string, appOwnerGaii: string): string {
  return account.includes('@') ? account : `${account}@${appOwnerGaii.slice(appOwnerGaii.lastIndexOf('@') + 1)}`;
}
