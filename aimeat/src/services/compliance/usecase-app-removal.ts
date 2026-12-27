/**
 * @file src/services/compliance/usecase-app-removal.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A deleted app leaves the EU AI Act use-case register with it.
 *
 *   WHY IT EXISTS. An app's delete removed its compliance documents (services/app/delete-sweep.ts)
 *   and left its entry in the node's use-case register, which is the operator's document. An entry
 *   naming only deleted apps stayed in the report's gap list as a use with unanswered questions, a
 *   use that no longer runs (seen 2026-12-16, wish
 *   wish-compliance-register-edit-one-ai-use-case-at-a-time-drop-dele).
 *
 *   WHAT GOES. An entry whose `apps` names this app (its exact filename, or the name without `.html`
 *   when that names no other app of the owner) and nothing else is the app's own entry, and goes.
 *   An entry that names other apps beside it keeps them and drops this one: the other apps still run.
 *   An entry that does not name the app is left as it is. The register is changed on its version
 *   (record-cas.ts updateRecord), as every register write is.
 * @structure removeAppFromUseCases()
 * @usage await removeAppFromUseCases(storage, nodeId, 'alice/shop.html');   // { removed: 1, narrowed: 0 }
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial: the app-delete sweep's step 'ai act register'.
 */
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { appOwnerName, findAppFilename, htmlFilenameOf, splitAppRef } from '../app-record/app-ref.js';
import { USECASES_KEY, systemGhiiFor, type ComplianceUseCase } from '../compliance-record/register.js';

/**
 * Whether an entry's app reference names the deleted app. The register stores the exact filename
 * (register.ts withStoredAppNames), so the exact name matches. A name without an extension that stands
 * for the deleted `.html` file matches too, but only when it names no other app of the owner: two apps
 * whose names differ only in the extension are two apps (app-ref.ts, THE RULE), and the delete of
 * `report.html` must leave the entries of `report.htm` and `report`.
 */
async function namesDeletedApp(
  storage: Storage, entryRef: string, deleted: { owner: string; name: string },
): Promise<boolean> {
  const e = splitAppRef(entryRef);
  if (e.owner === undefined || appOwnerName(e.owner) !== appOwnerName(deleted.owner)) return false;
  if (e.name === deleted.name) return true;
  if (htmlFilenameOf(e.name) !== deleted.name) return false;
  const found = await findAppFilename(storage, { ownerName: appOwnerName(deleted.owner) }, e.name);
  return found.filename === null || found.filename === deleted.name;
}

/**
 * Take one app (`owner/filename`) out of the node's use-case register: its own entry removed, and the
 * app dropped from an entry that names other apps too. Answers how many entries were removed and narrowed.
 */
export async function removeAppFromUseCases(
  storage: Storage, nodeId: string, appRef: string,
): Promise<{ removed: number; narrowed: number }> {
  let removed = 0;
  let narrowed = 0;
  const parts = splitAppRef(appRef);
  const deleted = parts.owner ? { owner: parts.owner, name: parts.name } : null;
  await updateRecord(storage, systemGhiiFor(nodeId), USECASES_KEY,
    (v) => {
      const list = v && typeof v === 'object' && Array.isArray((v as { usecases?: unknown }).usecases)
        ? (v as { usecases: ComplianceUseCase[] }).usecases : [];
      return { usecases: list };
    },
    async (cur) => {
      removed = 0; narrowed = 0;
      const next: ComplianceUseCase[] = [];
      for (const uc of cur.usecases) {
        const apps = Array.isArray(uc.apps) ? uc.apps : [];
        const hit = await Promise.all(apps.map(a => (deleted ? namesDeletedApp(storage, a, deleted) : false)));
        if (!hit.some(Boolean)) { next.push(uc); continue; }
        const rest = apps.filter((_, i) => !hit[i]);
        if (rest.length === 0) { removed++; continue; }
        narrowed++;
        next.push({ ...uc, apps: rest });
      }
      return removed + narrowed === 0 ? UNCHANGED : { usecases: next };
    },
    { tag: 'usecases', tags: ['compliance', 'usecases'] });
  if (removed + narrowed > 0) emitChange('compliance');
  return { removed, narrowed };
}
