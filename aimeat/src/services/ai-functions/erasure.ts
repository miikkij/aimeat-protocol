/**
 * @file src/services/ai-functions/erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account erasure's step for what other owners' AI functions hold about the erased
 *   person by `name@node`: a grant in a function's `visibility.grants` (the person, or one of their
 *   agents), and the person's count in a function's quota record. A deleted account name is released
 *   for reuse (decision 2026-08-10), so a grant left standing made the next person to register the name
 *   a user of someone's private function on its owner's AI, and a count left standing charged them the
 *   erased person's runs (change-prover run on phase 3). A grant an older erasure left is refused at the
 *   time of use instead (reach.ts, services/account/instance.ts heldSince).
 * @structure eraseFromFunctions(storage, nodeId, name)
 * @usage const n = await eraseFromFunctions(storage, nodeId, name);   // name-bound-grants-erasure.ts
 * @version-history
 *   v1.1.0 — 2026-12-12 — The erased person's runs in other owners' traces lose who called (AI functions phase 4).
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run on AI functions phase 3).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { functionRecords } from './store.js';
import { clearQuotaCountsOf } from './quota.js';
import { forgetCaller } from './trace.js';
import type { AiFunctionRecord } from './definition.js';

const PAGE = 200;

/** Take the erased `name` off every function's grants and quota counts. Answers how many functions changed. */
export async function eraseFromFunctions(storage: Storage, nodeId: string, name: string): Promise<number> {
  const ghii = `${name}@${nodeId}`;
  const isTheirs = (grant: string) => !grant.startsWith('organism:') && ownerGhiiOf(grant) === ghii;
  let changed = 0;
  for (let page = 1; ; page++) {
    const { capabilities } = await storage.listCapabilities({ sourceType: 'ai-function', page, perPage: PAGE });
    for (const cap of capabilities) {
      const [owner, fn] = [cap.ownerGhii, cap.id.slice(cap.id.indexOf('/') + 1)];
      if (!owner || !fn || owner === ghii) continue;
      const named = (r: AiFunctionRecord | null) => !!r && r.versions.some(v => (v.def.visibility?.grants ?? []).some(isTheirs));
      let touched = named(await functionRecords(storage).get(owner, fn));
      // The update writes on the version it read, so an owner's publish in between is never lost.
      if (touched) {
        // A function deleted between the read and the write needs no change: its record is gone.
        await functionRecords(storage).update(owner, fn, live => {
          if (!live) throw new Error(`the function ${cap.id} went while its grants were read`);
          const versions = live.versions.map(v => {
            const grants = v.def.visibility?.grants ?? [];
            return grants.some(isTheirs) ? { ...v, def: { ...v.def, visibility: { ...v.def.visibility, grants: grants.filter(g => !isTheirs(g)) } } } : v;
          });
          return { ...live, versions, updatedAt: new Date().toISOString() };
        }).catch(async err => {
          if (await functionRecords(storage).get(owner, fn)) throw err;
          logger.info('ai-function erasure: a function went while the erased grant was taken off it', { function: cap.id });
        });
      }
      if (await clearQuotaCountsOf(storage, owner, fn, ghii)) touched = true;
      // Their runs in the owner's trace keep the counts and lose who called (trace.ts).
      if (await forgetCaller(storage, owner, fn, c => ownerGhiiOf(c) === ghii)) touched = true;
      if (touched) changed++;
    }
    if (capabilities.length < PAGE) break;
  }
  return changed;
}
