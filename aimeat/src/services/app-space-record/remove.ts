/**
 * @file src/services/app-space-record/remove.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Remove an app's whole space, both sides: every key, every file and every row. The app delete
 *   (services/app/delete-sweep.ts, step 'app space') and the account erasure (services/owner/erasure.ts,
 *   step app_identities, for an app that only ever had a draft) call it, before the stable id goes.
 *   Deleting with the app is the default of phase 1; a later choice to keep the space goes here.
 *
 *   The rows go for good, not to the bin: the space has no person to take them back, and an id that
 *   comes back for a later app of the same name is never this one (utils/app-id.ts). A stored file's
 *   object goes the way every deleted file's does.
 *
 *   NO CHANGE EVENT. The delete announces `apps`, and the space has no reader once its app is gone. A
 *   `memory` or `files` change for an `app:` owner goes to every open stream on the node (part-live.ts).
 * @structure removeAppSpace(storage, appId) → { keys, files, rows }
 * @usage await removeAppSpace(storage, identity.appId);
 * @version-history
 *   v1.2.0 — 2026-12-22 — No `memory` and `files` change to every stream (coherence review of portion 30, C6).
 *   v1.1.0 — 2026-12-08 — The rows of every row space go too (storage/types/app-rows.ts).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { Storage } from '../../storage/interface.js';
import { appSpaceOwner } from '../../utils/app-id.js';
import { SPACE_FILE_PREFIX } from './prefixes.js';

const PAGE = 500;

export async function removeAppSpace(storage: Storage, appId: string): Promise<{ keys: number; files: number; rows: number }> {
  let keys = 0;
  let files = 0;
  const rows = await storage.deleteAppRowsOfApp(appId);
  for (const side of ['live', 'draft'] as const) {
    const owner = appSpaceOwner(appId, side);
    keys += await storage.deleteAllMemory(owner);
    // Page by page from the start: each delete takes the row out of the next page.
    for (;;) {
      const page = await storage.listStorageFilesPage(owner, { prefix: SPACE_FILE_PREFIX, limit: PAGE });
      if (!page.length) break;
      let gone = 0;
      for (const f of page) if (await storage.deleteStorageFile(owner, f.key)) gone++;
      files += gone;
      // A page none of whose rows went would come back the same: stop rather than read it again.
      if (page.length < PAGE || gone === 0) break;
    }
  }
  return { keys, files, rows };
}
