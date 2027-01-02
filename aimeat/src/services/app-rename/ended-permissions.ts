/**
 * @file src/services/app-rename/ended-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records that say what an app may do for a person and name it as `owner/filename`, ended
 *   when the app is gone: deleted, erased with its owner's account, or its last draft discarded
 *   (services/app/delete-sweep.ts). The list is the one ./kept-permissions.ts puts under a moved app's new
 *   name; a new record of this kind adds a line to both lists here.
 *
 *   WHY. Each of them is found by the name alone. An app that was deleted left them, and whoever publishes
 *   the same file name under the same account name next had them: the channels other people let the first
 *   app publish on, and the organisms that let it add members. An erased account's name becomes free.
 *
 *   A YES ENDS AND A NO STAYS. A grant that gives less than the person's rule for every app, a channel the app was
 *   declined for, a company that said no and a mute stay for as long as the same account has the name: else its
 *   holder deletes the app and publishes it again to be rid of them. When the account is gone they go too.
 *
 *   NOT HERE: the publish requests the app filed. They give the app nothing, they are the list of the person
 *   who answers them, and each goes 30 days after it was made (publish-requests/records.ts). A question that
 *   would give an app something binds only while the record it is about waits for it
 *   (publish-decisions/internal/apply-delegation-binding.ts, company/company-page-key.ts).
 * @structure endAppPermissions(storage, nodeId, appRef, remaining) · appsWithPermissions(storage, nodeId) ·
 *   appsOnceThere(storage, nodeId) · endPermissionsOfAppsOf(storage, nodeId, ownerName)
 * @usage await endAppPermissions(storage, nodeId, 'alice/shop.html', ['notes.html']);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { canonicalAppId } from '../../utils/app-name-match.js';
import { loggedErasures } from '../compliance/logged-erasures.js';
import { appsInMcpGrants, removeMcpGrantsForApp } from '../mcp-client/grants.js';
import { appsInDelegations, endAppInDelegations } from '../connections/delegation-binding.js';
import { appsInNotificationSettings, endAppInNotificationSettings } from '../notifications/settings.js';
import { appsInFilesWriteKeep, endAppInFilesWriteKeep } from '../extension/files-write-keep.js';
import { appsInCompanyAnswers, endAppInCompanyAnswers } from '../company/company-page-key.js';

/**
 * `remaining`: the filenames of the owner's other apps; a record that names one of them too stays for it.
 * `accountErased`: the app's account is being erased, so what people refused the app ends as well.
 */
export async function endAppPermissions(
  storage: Storage, nodeId: string, appRef: string, remaining: readonly string[], accountErased = false,
): Promise<void> {
  const keepNo = !accountErased && !!(await storage.getOwner(authorOf(appRef)));
  await endAppInDelegations(storage, nodeId, appRef, remaining, keepNo);
  await storage.changeOrganismJoinApp(appRef, null);
  await removeMcpGrantsForApp(storage, appRef, remaining, keepNo);
  await endAppInCompanyAnswers(storage, appRef, keepNo);
  await endAppInFilesWriteKeep(storage, nodeId, appRef);
  await endAppInNotificationSettings(storage, appRef, keepNo);
}

const authorOf = (appRef: string): string => appRef.slice(0, appRef.indexOf('/')).toLowerCase();

/** An app a record names, as it is written there; `typedAt` when a person wrote the name and nothing asked whether the app was there. */
interface NamedApp { app: string; typedAt?: string }

/** Every app one of these records names. */
async function appsWithPermissions(storage: Storage, nodeId: string): Promise<NamedApp[]> {
  const known = [
    ...await storage.organismJoinApps(), ...await appsInCompanyAnswers(storage),
    ...await appsInFilesWriteKeep(storage, nodeId), ...await appsInNotificationSettings(storage),
  ];
  return [...await appsInDelegations(storage, nodeId), ...await appsInMcpGrants(storage), ...known.map(app => ({ app }))];
}

/**
 * The named apps that were there: what an older delete left is among them (services/app/gone-app-rights-once.ts).
 * A name somebody typed counts when the log of erasures says that its author's account was erased after it was
 * typed. Any other is left out: it can be a label that names no app, or an app its author has not published, and
 * nothing tells that from one that was deleted.
 */
export async function appsOnceThere(storage: Storage, nodeId: string): Promise<string[]> {
  // The oldest first, so the last erasure of a name is the one that stays.
  const erased = new Map((await loggedErasures(storage, nodeId)).map(e => [e.name.toLowerCase(), Date.parse(e.at)] as const));
  return (await appsWithPermissions(storage, nodeId))
    .filter(({ app, typedAt }) => !typedAt || (erased.get(authorOf(app)) ?? 0) > Date.parse(typedAt))
    .map(n => n.app);
}

/**
 * The account `ownerName` is erased: every permission that names an app of theirs ends, also one written for
 * an app they never published or deleted before (services/owner/erasure.ts). How many apps were named.
 */
export async function endPermissionsOfAppsOf(storage: Storage, nodeId: string, ownerName: string): Promise<number> {
  const prefix = `${ownerName.toLowerCase()}/`;
  const theirs = new Set((await appsWithPermissions(storage, nodeId)).map(n => canonicalAppId(n.app)).filter(a => a.startsWith(prefix)));
  for (const app of theirs) await endAppPermissions(storage, nodeId, app, [], true);
  return theirs.size;
}
