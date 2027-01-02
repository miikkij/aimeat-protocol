/**
 * @file src/services/app-rename/kept-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records that say what an app may do for a person and name it as `owner/filename`,
 *   put under its new name when it moves with the grants people gave it: an organism's app given to
 *   another member (services/app/transfer/internal/steps.ts, `keepGrants`).
 *
 *   WHY. The app's token carries its new name from the move on. A record under the former one decided
 *   nothing: a grant that narrowed the app on a remote MCP server left the open `*` grant beside it to
 *   decide, the app no longer read the publish requests it had filed, and a channel shared with it
 *   refused it (security review portion 76).
 *
 *   ONE LIST. Each store changes its own records; a new record of this kind adds its line here:
 *     - the grants on remote MCP servers, of every account (mcp-client/grants.ts)
 *     - the publish requests it filed (publish-requests/records.ts)
 *     - the shared channels it is bound to, by a binding or by its full name, or kept out of
 *       (connections/delegation-binding.ts)
 *     - each person's choice for its notifications (notifications/settings.ts)
 *     - the list of the apps that store files without storage:write (extension/files-write-keep.ts)
 *     - each person's answer about their company's page and public facts (company/company-page-key.ts)
 *     - the organisms that let it add its signed-in people (Organism.joinApps, changeOrganismJoinApp)
 *   What ends with an app that is deleted is the same list: ./ended-permissions.ts.
 *   The AI settings follow every move (services/app/internal/ai-settings-names.ts), and so does the hold of an app
 *   that waits for its owner's answer about a library's new holder (renameAppInItsHolds, cortex/holder-change.ts).
 *   The grants themselves are storage's moveAppGrantsForApp.
 *
 *   ITS OWN FOLDER, because it uses many services and none of them uses it: a list inside services/app would
 *   tie that folder to each of them in both directions (check:folder-pairs).
 *
 *   An app that moves without its grants takes none of these: people give the new owner's app theirs
 *   again. Run a second time, also after a run that stopped halfway, the records end the same.
 * @structure AppRename · renameAppInItsPermissions(storage, move) · renameAppInItsHolds(storage, config, fromRef, toRef)
 * @usage if (keepGrants) await renameAppInItsPermissions(storage, { nodeId, fromRef, toRef, remaining });
 * @version-history
 *   v1.4.0 — 2027-01-02 — The organisms that name the app in joinApps.
 *   v1.3.0 — 2026-12-27 — The answers about a company's page and public facts.
 *   v1.2.0 — 2026-12-26 — Moved from services/app/transfer/; renameAppInItsHolds added, so the move imports one folder.
 *   v1.1.0 — 2026-12-26 — The kept file writes, and a channel permission that names the app in full.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { renameAppInMcpGrants } from '../mcp-client/grants.js';
import { renameAppInRequestRecords } from '../publish-requests/records.js';
import { renameAppInDelegations } from '../connections/delegation-binding.js';
import { renameAppInNotificationSettings } from '../notifications/settings.js';
import { renameAppInFilesWriteKeep } from '../extension/files-write-keep.js';
import { moveAppInHolderChanges } from '../cortex/holder-change.js';
import { renameAppInCompanyAnswers } from '../company/company-page-key.js';

export interface AppRename {
  nodeId: string;
  /** `owner/filename` before and after. */
  fromRef: string;
  toRef: string;
  /** The filenames of the former owner's other apps: a record that names one of them too stays for it. */
  remaining: readonly string[];
}

export async function renameAppInItsPermissions(storage: Storage, move: AppRename): Promise<void> {
  const { nodeId, fromRef, toRef } = move;
  await renameAppInMcpGrants(storage, fromRef, toRef, move.remaining);
  await renameAppInRequestRecords(storage, fromRef, toRef);
  await renameAppInDelegations(storage, nodeId, fromRef, toRef, move.remaining);
  await renameAppInNotificationSettings(storage, fromRef, toRef);
  await renameAppInFilesWriteKeep(storage, nodeId, fromRef, toRef);
  await renameAppInCompanyAnswers(storage, fromRef, toRef);
  await storage.changeOrganismJoinApp(fromRef, toRef);
}

/** Where the app waits for its owner's answer about a library's new holder, it waits under its new name: with or without the grants. */
export async function renameAppInItsHolds(storage: Storage, config: AimeatConfig, fromRef: string, toRef: string): Promise<void> {
  await moveAppInHolderChanges(storage, config, fromRef, toRef);
}
