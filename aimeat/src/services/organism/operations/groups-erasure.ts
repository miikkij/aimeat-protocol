/**
 * @file src/services/organism/operations/groups-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An erased account leaves every group: the hand-kept members of an organism's groups
 *   (every copy of `organism.{id}.meta.groups`, groups-state.ts) and the members of every directory
 *   group an SSO connection pushed (services/sso-record/directory-groups.ts). A read already counts only
 *   active members, so the name stopped counting when the membership went; this step removes the
 *   stored name too, so the next holder of the released account name is in no group the erased person
 *   was in. Called by services/owner/erasure.ts (step organism_groups), before the memberships go.
 * @structure forgetAccountInGroups
 * @usage const n = await forgetAccountInGroups(storage, nodeId, name, organismIds);
 * @version-history
 *   v1.0.1 -- 2026-12-05 -- The directory groups are cleaned by forgetInDirectoryGroups, which pages the stored records instead of reading the connection table.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import { groupsKey, parseState, stateValue } from '../groups-state.js';
import { forgetInDirectoryGroups } from '../../sso-record/directory-groups.js';
import { CAS_ATTEMPTS } from '../../record-cas.js';

/** How many copies of one organism's groups record are read: one per creator, admin or their agent. */
const COPIES = 100;

/** Remove `name` from one copy's groups, on that copy's version. Answers whether it changed. */
async function stripCopy(storage: Storage, key: string, owner: string, name: string): Promise<boolean> {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const rec = await storage.getMemory(owner, key);
    if (!rec) return false;
    const state = parseState(rec.value);
    if (!state.groups.some(g => g.members.includes(name))) return false;
    const groups = state.groups.map(g => (g.members.includes(name) ? { ...g, members: g.members.filter(m => m !== name) } : g));
    const written = { ...rec, value: stateValue({ ...state, groups }), version: rec.version + 1, updatedAt: new Date().toISOString() };
    if (await storage.setMemoryIfVersion(written, rec.version)) return true;
  }
  throw new Error(`${key} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
}

/**
 * Remove the account name from the groups of the organisms named and from every directory group of
 * every connection. Answers how many records it changed.
 */
export async function forgetAccountInGroups(storage: Storage, nodeId: string, name: string, organismIds: Iterable<string>): Promise<number> {
  let changed = 0;
  for (const id of organismIds) {
    const key = groupsKey(id);
    const { items } = await storage.listAllMemory({ prefix: key, limit: COPIES });
    for (const rec of items) {
      if (rec.key === key && await stripCopy(storage, key, rec.ownerGaii, name)) changed++;
    }
  }
  return changed + await forgetInDirectoryGroups(storage, nodeId, name);
}
