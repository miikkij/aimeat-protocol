/**
 * @file src/services/app/transfer/kept-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records that say what an app may do for a person and name it as `owner/filename`,
 *   put under its new name when it moves with the grants people gave it: an organism's app given to
 *   another member (steps.ts, `keepGrants`).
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
 *   The AI settings follow every move (services/app/ai-settings-names.ts), and so does the hold of an app
 *   that waits for its owner's answer about a library's new holder (cortex/holder-change.ts). The grants
 *   themselves are storage's moveAppGrantsForApp.
 *
 *   An app that moves without its grants takes none of these: people give the new owner's app theirs
 *   again. Run a second time, also after a run that stopped halfway, the records end the same.
 * @structure AppRename · renameAppInItsPermissions(storage, move)
 * @usage if (keepGrants) await renameAppInItsPermissions(storage, { nodeId, fromRef, toRef, remaining });
 * @version-history
 *   v1.1.0 — 2026-12-26 — The kept file writes, and a channel permission that names the app in full.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import type { Storage } from '../../../storage/interface.js';
import { renameAppInMcpGrants } from '../../mcp-client/grants.js';
import { renameAppInRequestRecords } from '../../publish-requests/records.js';
import { renameAppInDelegations } from '../../connections/delegation-binding.js';
import { renameAppInNotificationSettings } from '../../notifications/settings.js';
import { renameAppInFilesWriteKeep } from '../../extension/files-write-keep.js';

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
}
