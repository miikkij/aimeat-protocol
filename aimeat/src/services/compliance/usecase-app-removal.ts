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
 *   WHAT GOES. An entry whose `apps` names this app and nothing else is the app's own entry, and goes.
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
import { appDisplayName, splitAppRef } from '../app/app-ref.js';
import { USECASES_KEY, systemGhiiFor, type ComplianceUseCase } from './register.js';

/** The same app named with or without `.html`, as an entry may hold either. */
const sameApp = (a: string, b: string): boolean => {
  const x = splitAppRef(a);
  const y = splitAppRef(b);
  return x.owner === y.owner && appDisplayName(x.name) === appDisplayName(y.name);
};

/**
 * Take one app (`owner/filename`) out of the node's use-case register: its own entry removed, and the
 * app dropped from an entry that names other apps too. Answers how many entries were removed and narrowed.
 */
export async function removeAppFromUseCases(
  storage: Storage, nodeId: string, appRef: string,
): Promise<{ removed: number; narrowed: number }> {
  let removed = 0;
  let narrowed = 0;
  await updateRecord(storage, systemGhiiFor(nodeId), USECASES_KEY,
    (v) => {
      const list = v && typeof v === 'object' && Array.isArray((v as { usecases?: unknown }).usecases)
        ? (v as { usecases: ComplianceUseCase[] }).usecases : [];
      return { usecases: list };
    },
    (cur) => {
      removed = 0; narrowed = 0;
      const next: ComplianceUseCase[] = [];
      for (const uc of cur.usecases) {
        const apps = Array.isArray(uc.apps) ? uc.apps : [];
        if (!apps.some(a => sameApp(a, appRef))) { next.push(uc); continue; }
        const rest = apps.filter(a => !sameApp(a, appRef));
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
