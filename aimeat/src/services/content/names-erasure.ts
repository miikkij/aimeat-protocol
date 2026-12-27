/**
 * @file src/services/content/names-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account erasure (services/owner/erasure.ts) and the content records of workspaces and
 *   organisms that name the person: a workspace document's shared fingerprint (`madeBy`, and who
 *   corrected it) and the content settings of a workspace or an organism (who changed them, and who
 *   chose rules+ai). Both are held by the node's own identity, so no deletion by holder reaches them,
 *   and they belong to the place, which stays. Each name gets the erasure's pseudonym.
 *
 *   WHO PAYS AFTER IT. `detectBy` is who pays for a place's model check. It becomes the pseudonym too and
 *   is not removed: a layer without it falls back to whoever changed the layer last, who never chose to
 *   pay. The pseudonym runs nothing, so the check goes on with the rules alone and the people who run the
 *   place are told (risk-core.ts payerNow), and a later holder of the freed name pays for nothing.
 * @structure eraseContentNamesOf
 * @usage const n = await eraseContentNamesOf(storage, nodeId, ghii, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-167fe0c0a3).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { SHARED_PROFILE_PART, systemOwnerOf } from '../place/shared-profile-key.js';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const PAGE = 1000;
const SETTINGS_END = '.meta.contentclass';

/** Give every place's content record that names the account, or an identity that acts for it, the pseudonym. Answers how many changed. */
export async function eraseContentNamesOf(storage: Storage, nodeId: string, ghii: string, pseudonym: string): Promise<number> {
  const theirs = (v: unknown): boolean => typeof v === 'string' && !!v && (v === ghii || ownerGhiiOf(v) === ghii);
  /** `o` with the named fields renamed; the same object when none names the account. */
  const renamed = (o: Json, fields: readonly string[]): Json => {
    const hit = fields.filter((f) => theirs(o[f]));
    return hit.length ? { ...o, ...Object.fromEntries(hit.map((f) => [f, pseudonym])) } : o;
  };
  /** The same for an object inside `o`. */
  const inside = (o: Json, field: string, change: (v: Json) => Json): Json => {
    const v = o[field];
    if (!isObj(v)) return o;
    const next = change(v);
    return next === v ? o : { ...o, [field]: next };
  };
  const fingerprint = (v: Json): Json =>
    inside(renamed(v, ['madeBy']), 'profile', (p) => inside(p, 'corrected', (c) => renamed(c, ['by'])));
  const settings = (v: Json): Json => inside(renamed(v, ['by']), 'risk', (r) => renamed(r, ['by', 'detectBy']));

  const system = systemOwnerOf(nodeId);
  let changed = 0;
  for (let after: string | undefined; ;) {
    const page = await storage.listMemoryMeta(system, { prefix: 'organism.', tags: ['contentclass'], limit: PAGE, ...(after ? { after } : {}) });
    for (const { key } of page) {
      const change = key.includes(`.${SHARED_PROFILE_PART}`) ? fingerprint : key.endsWith(SETTINGS_END) ? settings : null;
      if (!change) continue;
      let hit = false;
      await updateRecord(storage, system, key, (v) => v, (cur) => {
        const next = isObj(cur) ? change(cur) : cur;
        hit = next !== cur;
        return hit ? next : UNCHANGED;
      }, { tag: 'contentclass', visibility: 'private' });
      if (hit) changed++;
    }
    if (page.length < PAGE) return changed;
    after = page[page.length - 1]!.key;
  }
}
