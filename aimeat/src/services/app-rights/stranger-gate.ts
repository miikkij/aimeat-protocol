/**
 * @file src/services/app-rights/stranger-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an API read of an app tells the caller that the app exists: an unlisted app behind
 *   an access code, and an app only its owner opens, answer a caller with no relation to it as a missing
 *   app does. It asks after the two gates of read-gate.ts, and appReadRefusal() is all of them for the
 *   reads that describe an app.
 *
 *   A file of its own because it asks who may develop the app (dev-grant.ts), which reads organisms and
 *   workspaces. read-gate.ts is imported by the AI policy, and those import the AI service, so the same
 *   question there is an import cycle (check:import-cycles).
 * @structure appReadRefusal() · keptFromStranger() · knowsApp() · appKnownToCaller()
 * @usage
 *   const refusal = await appReadRefusal(storage, config, app, current, reader, notFoundMessage);
 *   if (refusal) return refuse(refusal.status, refusal.code, refusal.message);
 * @version-history
 *   2026-12-26 — appKnownToCaller(): the question for a service that takes the app's own id (its space, its
 *     transfer, its organism and its roles in Central services).
 *   2026-12-26 — knowsApp reads only the app's `access`, so the tool lists ask it from findGatedApps' row.
 *   v1.1.0 — 2026-12-26 — An app only its owner opens is kept from strangers the same way. codedFromStranger
 *     is keptFromStranger, and knowsApp is its question about the caller, which the sign-in gate's answer
 *     asks as well.
 *   v1.0.1 — 2026-12-26 — A member of the organism the app is open to, or belongs to, is no stranger.
 *   v1.0.0 — 2026-12-26 — Initial (consumer accounts phase 1, row 7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import type { CallerContext } from '../caller-context.js';
import { appListingOf } from '../../storage/types/apps.js';
import { isSameAccount } from '../../utils/same-account.js';
import { audienceAllows, isNodeAccount, isOrganismMember, parseAudience } from '../audience.js';
import { effectiveDevLevel } from './dev-grant.js';
import { getMember } from '../app-members/members.js';
import { boundOrganismOf } from './organism-gate.js';
import { appIsOwnerOnly } from '../app-access/access.js';
import { gatesRefusal, type AppReader, type AppRefusal } from '../app-access/read-gate.js';
import { hasLicenseUnderAnyName } from './former-names.js';

/**
 * gatesRefusal() for the reads that describe an app (its versions, forks and lineage): an app behind
 * a code that its owner keeps out of every listing is the missing app's 404 as well for a caller who
 * does not know it (keptFromStranger), and an app only its owner opens answers a caller who knows it
 * 403 instead of that 404.
 */
export async function appReadRefusal(
  storage: Storage, config: AimeatConfig, app: AppRecord, current: AppRecord, reader: AppReader, notFoundMessage: string,
): Promise<AppRefusal | null> {
  const refusal = await gatesRefusal(storage, config, app, current, reader, notFoundMessage, () => knowsApp(storage, app, current, reader));
  if (refusal) return refusal;
  return await keptFromStranger(storage, app, current, reader) ? { status: 404, code: 'NOT_FOUND', message: notFoundMessage } : null;
}

/**
 * Whether an API answer keeps silent about an app: only its owner opens it, or it has an access code
 * and is in no listing, and the caller has no relation to it (knowsApp), no opening grant (minted after
 * the code was given) and no operator's pass. A listed app behind a code is named by its owner's own
 * choice, so it answers as before; so does the page a browser gets at the address, which asks for the
 * code. An app only its owner opens is in nobody else's listing. Ask it after the gates above.
 */
export async function keptFromStranger(
  storage: Storage, app: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename'>, current: AppRecord, reader: AppReader,
): Promise<boolean> {
  if (!appIsOwnerOnly(current) && (!current.accessCode || appListingOf(current) !== 'unlisted')) return false;
  if (reader.accessGranted && await reader.accessGranted(current)) return false;
  if (await knowsApp(storage, app, current, reader)) return false;
  return !(await reader.operatorReads());
}

/**
 * Whether the caller has a relation to the app that already told them of it: the owner's account, a
 * place on the app's member list, a right to develop it, a licence, or membership of the organism the
 * app is open to or belongs to. An app open to anyone or to every signed-in account gives no relation by
 * that.
 */
export async function knowsApp(
  storage: Storage, app: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename'>, current: { access?: string | null }, reader: AppReader,
): Promise<boolean> {
  if (!isNodeAccount(reader.auth)) return false;
  const viewer = await reader.viewerOwner();
  if (isSameAccount(viewer, app.ownerName)) return true;
  if (await getMember(storage, `${app.ownerName}/${app.filename}`, viewer)) return true;
  if (await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal: viewer })) return true;
  const access = parseAudience(current.access);
  if (access?.level === 'organism' && await audienceAllows(storage, access, reader.auth)) return true;
  const bound = await boundOrganismOf(storage, app.ownerGaii, app.filename);
  if (bound && await isOrganismMember(storage, bound.organism.id, reader.auth, bound.organism)) return true;
  return hasLicenseUnderAnyName(storage, ownerCoordinateOf(viewer, app.ownerGaii), app.ownerGaii, app.filename);
}

/**
 * Whether a caller who names an app by its own id (`app_…`) may learn that it exists: anyone for an app
 * that is not kept from strangers, else a caller with a relation to it or the operator. An app the
 * operator hid and one that has only a draft are known to those two alone. A service asks it before it refuses, and answers an
 * unknown caller as it answers an id no app has. The operator's pass writes no trail here: the answer
 * holds nothing of the app.
 */
export async function appKnownToCaller(storage: Storage, caller: CallerContext, app: AppIdentityRow): Promise<boolean> {
  if (!caller.anonymous && !caller.visitor && caller.ownerGhii === app.ownerGhii) return true;
  const reader: AppReader = {
    auth: { ...caller.auth, ...(caller.anonymous ? { anonymous: true } : {}) },
    viewerOwner: async () => caller.owner,
    operatorReads: async () => !caller.anonymous && !caller.visitor && await caller.operator(),
  };
  const named = { ownerName: app.ownerName, ownerGaii: app.ownerGhii, filename: app.filename };
  const current = await storage.getAppByOwnerName(app.ownerName, app.filename);
  if (current && !current.operatorHidden) return !(await keptFromStranger(storage, named, current, reader));
  return await knowsApp(storage, named, current ?? {}, reader) || reader.operatorReads();
}

/** The bare account name in the coordinate form a licence is kept under: on the node of the app's own owner. */
function ownerCoordinateOf(account: string, appOwnerGaii: string): string {
  return account.includes('@') ? account : `${account}@${appOwnerGaii.slice(appOwnerGaii.lastIndexOf('@') + 1)}`;
}
