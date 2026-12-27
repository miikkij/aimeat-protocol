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
 * @structure eraseFromFunctions(storage, nodeId, name) · takeAgentOffFunctions(storage, gaii)
 * @usage const n = await eraseFromFunctions(storage, nodeId, name);   // name-bound-grants-erasure.ts
 * @version-history
 *   v1.2.2 — 2026-12-22 — `before` reads when a version's grants were given (grantedAtOf; security review portion 33, F-9036d5c202).
 *   v1.2.1 — 2026-12-22 — takeAgentOffFunctions() takes `before`, for a retry (security review portion 31, round 10).
 *   v1.2.0 — 2026-12-22 — takeAgentOffFunctions(): a grant to a removed agent goes with it, so a new agent
 *     of the same name does not have it (security review portion 31).
 *   v1.1.0 — 2026-12-12 — The erased person's runs in other owners' traces lose who called (AI functions phase 4).
 *   v1.0.0 — 2026-12-12 — Initial (change-prover run on AI functions phase 3).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { functionRecords } from '../ai-functions-record/store.js';
import { clearQuotaCountsOf } from './internal/quota.js';
import { forgetCaller } from './internal/trace.js';
import { grantedAtOf, type AiFunctionRecord } from '../ai-functions-record/definition.js';

const PAGE = 200;

/** Every AI function on the node, by its owner and its name. */
async function* everyFunction(storage: Storage): AsyncGenerator<{ owner: string; fn: string }> {
  for (let page = 1; ; page++) {
    const { capabilities } = await storage.listCapabilities({ sourceType: 'ai-function', page, perPage: PAGE });
    for (const cap of capabilities) {
      const [owner, fn] = [cap.ownerGhii, cap.id.slice(cap.id.indexOf('/') + 1)];
      if (owner && fn) yield { owner, fn };
    }
    if (capabilities.length < PAGE) break;
  }
}

/**
 * Take every grant `isTheirs` names off one function, in each of its versions, or in the ones published
 * up to `before`. Answers whether it had one.
 */
async function takeGrantsOff(storage: Storage, owner: string, fn: string, isTheirs: (grant: string) => boolean, before?: string): Promise<boolean> {
  const has = (v: AiFunctionRecord['versions'][number]) => !(before !== undefined && grantedAtOf(v) > before) && (v.def.visibility?.grants ?? []).some(isTheirs);
  const named = (r: AiFunctionRecord | null) => !!r && r.versions.some(has);
  if (!named(await functionRecords(storage).get(owner, fn))) return false;
  // The update writes on the version it read, so an owner's publish in between is never lost.
  // A function deleted between the read and the write needs no change: its record is gone.
  await functionRecords(storage).update(owner, fn, live => {
    if (!live) throw new Error(`the function ${owner}/${fn} went while its grants were read`);
    const versions = live.versions.map(v => {
      const grants = v.def.visibility?.grants ?? [];
      return has(v) ? { ...v, def: { ...v.def, visibility: { ...v.def.visibility, grants: grants.filter(g => !isTheirs(g)) } } } : v;
    });
    return { ...live, versions, updatedAt: new Date().toISOString() };
  }).catch(async err => {
    if (await functionRecords(storage).get(owner, fn)) throw err;
    logger.info('ai-function erasure: a function went while the erased grant was taken off it', { function: `${owner}/${fn}` });
  });
  return true;
}

/** Take the erased `name` off every function's grants and quota counts. Answers how many functions changed. */
export async function eraseFromFunctions(storage: Storage, nodeId: string, name: string): Promise<number> {
  const ghii = `${name}@${nodeId}`;
  const isTheirs = (grant: string) => !grant.startsWith('organism:') && ownerGhiiOf(grant) === ghii;
  let changed = 0;
  for await (const { owner, fn } of everyFunction(storage)) {
    if (owner === ghii) continue;
    let touched = await takeGrantsOff(storage, owner, fn, isTheirs);
    if (await clearQuotaCountsOf(storage, owner, fn, ghii)) touched = true;
    // Their runs in the owner's trace keep the counts and lose who called (trace.ts).
    if (await forgetCaller(storage, owner, fn, c => ownerGhiiOf(c) === ghii)) touched = true;
    if (touched) changed++;
  }
  return changed;
}

/**
 * Take a removed agent off every function shared with it by its GAII, its own owner's included
 * (services/agent/internal/forget-agent-grants.ts). Its runs stay in the counts and the trace: the account that
 * made them is still here. With `before`, a version published after that time keeps it.
 */
export async function takeAgentOffFunctions(storage: Storage, gaii: string, before?: string): Promise<void> {
  for await (const { owner, fn } of everyFunction(storage)) await takeGrantsOff(storage, owner, fn, g => g === gaii, before);
}
