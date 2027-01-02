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
import { appsInMcpGrants, removeMcpGrantsForApp } from '../mcp-client/grants.js';
import { appsInDelegations, endAppInDelegations } from '../connections/delegation-binding.js';
import { appsInNotificationSettings, endAppInNotificationSettings } from '../notifications/settings.js';
import { appsInFilesWriteKeep, endAppInFilesWriteKeep } from '../extension/files-write-keep.js';
import { appsInCompanyAnswers, endAppInCompanyAnswers } from '../company/company-page-key.js';

/** `remaining`: the filenames of the owner's other apps; a record that names one of them too stays for it. */
export async function endAppPermissions(storage: Storage, nodeId: string, appRef: string, remaining: readonly string[]): Promise<void> {
  await endAppInDelegations(storage, nodeId, appRef, remaining);
  await storage.changeOrganismJoinApp(appRef, null);
  await removeMcpGrantsForApp(storage, appRef, remaining);
  await endAppInCompanyAnswers(storage, appRef);
  await endAppInFilesWriteKeep(storage, nodeId, appRef);
  await endAppInNotificationSettings(storage, appRef);
}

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
 * The named apps that were there, or whose author's account is not the one the name was written for: what an
 * older delete left is among them (services/app/gone-app-rights-once.ts). A name somebody typed for an app
 * its author has not published is left out, because nothing tells it from one that was deleted.
 */
export async function appsOnceThere(storage: Storage, nodeId: string): Promise<string[]> {
  const out: string[] = [];
  for (const { app, typedAt } of await appsWithPermissions(storage, nodeId)) {
    const author = typedAt ? await storage.getOwner(app.slice(0, app.indexOf('/')).toLowerCase()) : null;
    if (!author || !typedAt || Date.parse(author.createdAt) > Date.parse(typedAt)) out.push(app);
  }
  return out;
}

/**
 * The account `ownerName` is erased: every permission that names an app of theirs ends, also one written for
 * an app they never published or deleted before (services/owner/erasure.ts). How many apps were named.
 */
export async function endPermissionsOfAppsOf(storage: Storage, nodeId: string, ownerName: string): Promise<number> {
  const prefix = `${ownerName.toLowerCase()}/`;
  const theirs = new Set((await appsWithPermissions(storage, nodeId)).map(n => canonicalAppId(n.app)).filter(a => a.startsWith(prefix)));
  for (const app of theirs) await endAppPermissions(storage, nodeId, app, []);
  return theirs.size;
}
