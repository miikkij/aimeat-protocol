/**
 * @file src/services/sharing-groups/reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which sharing groups a caller sees: the list (GET /v1/groups, aimeat_group_list) and
 *   the one group (GET /v1/groups/:id, aimeat_group_get). Both surfaces ask here, so an agent gets the
 *   same groups from the route and from the tool.
 *
 *   THE RULE (developer ruling 2026-11-13, structure programme 2026-11 unit 7):
 *     - The owner in person: the groups they own and the groups they are a member of.
 *     - An agent (or app grant) holding consent:groups, the word that lets it create the owner's
 *       groups and change their members (routes/sharing-groups.ts, QA audit D2-02): the same groups
 *       its owner sees, plus the groups it is a member of itself.
 *     - Without consent:groups: the groups its own identity is a member of, and a group its own
 *       identity owns. An agent does not ride its owner's groups (.claude/rules/security.md, the
 *       owner-to-agent direction).
 *   Until 2026-11-13 the tool showed every agent its owner's groups and the route showed every agent
 *   only its own, so an agent holding consent:groups could change members of groups it could not
 *   list over REST, and an agent without it listed them over MCP.
 * @structure sharingGroupsFor(storage, caller) · sharingGroupFor(storage, caller, id) · seesOwnersGroups(caller) ·
 *   knowsSharingGroup(group, principal, ownerGhii) · groupKnownTo(...identities)
 * @usage
 *   const groups = await sharingGroupsFor(storage, callerOf(req, config.nodeId, storage));
 *   const one = await sharingGroupFor(storage, caller(), groupId); if (!one.ok) refuse(one.code);
 * @version-history
 *   2026-12-26 — groupKnownTo: the same question for a record or a file that names a group (consumer
 *     accounts phase 3).
 *   2026-12-25 — knowsSharingGroup: a group the caller's account neither owns nor is in answers as a
 *     missing one, on the read and on every change (consumer accounts phase 1, row 7).
 *   v1.0.1 — 2026-12-23 — An agent admitted on consent:groups writes the owner's feed line (security
 *     review portion 38, F-910faa33af).
 *   v1.0.0 — 2026-11-13 — Initial (structure programme 2026-11, unit 7).
 */
import type { Storage, SharingGroupRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { noteStandingUse } from '../ai-standing/use.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

type GroupCaller = Pick<CallerContext, 'principal' | 'ownerGhii' | 'inPerson' | 'has'>;

/** True when this caller sees its owner's groups: the owner in person, or a holder of consent:groups. */
export function seesOwnersGroups(caller: GroupCaller): boolean {
    if (caller.inPerson) return true;
    if (!caller.has('consent:groups')) return false;
    // The owner's feed line of an agent admitted on the word (services/ai-standing/use.ts).
    noteStandingUse(caller.principal, ['consent:groups']);
    return true;
}

/** The groups this caller sees, owned ones first, each once. */
export async function sharingGroupsFor(storage: Storage, caller: GroupCaller): Promise<SharingGroupRecord[]> {
    const lists: SharingGroupRecord[][] = [];
    if (seesOwnersGroups(caller)) {
        lists.push(await storage.listSharingGroups(caller.ownerGhii));
        lists.push(await storage.listSharingGroupsByMember(caller.ownerGhii));
    }
    if (!caller.inPerson) lists.push(await storage.listSharingGroupsByMember(caller.principal));
    const seen = new Set<string>();
    return lists.flat().filter(g => (seen.has(g.id) ? false : (seen.add(g.id), true)));
}

/** May this caller read this group: as the list above decides, for one group. */
export function sharingGroupReadable(group: SharingGroupRecord, caller: GroupCaller): boolean {
    const memberOf = (identity: string) => group.members.some(m => m.identifier === identity);
    if (group.ownerGaii === caller.principal || memberOf(caller.principal)) return true;
    return seesOwnersGroups(caller) && (group.ownerGaii === caller.ownerGhii || memberOf(caller.ownerGhii));
}

/** One group as this caller may read it, or the refusal both surfaces answer. */
export async function sharingGroupFor(
    storage: Storage, caller: GroupCaller, groupId: string,
): Promise<{ ok: true; group: SharingGroupRecord } | { ok: false; code: 'NOT_FOUND' | 'ACCESS_DENIED' }> {
    const group = await storage.getSharingGroup(groupId);
    if (!group || !knowsSharingGroup(group, caller.principal, caller.ownerGhii)) return { ok: false, code: 'NOT_FOUND' };
    return sharingGroupReadable(group, caller) ? { ok: true, group } : { ok: false, code: 'ACCESS_DENIED' };
}

/**
 * May this caller know that the group exists: its owner's account, or an account with an identity on
 * its member list. Anyone else gets the answer of a group that does not exist, so a refusal never
 * says that an id is real (Jouni, 2026-12-25). It is no right to read or change the group.
 */
export function knowsSharingGroup(group: Pick<SharingGroupRecord, 'ownerGaii' | 'members'>, principal: string, ownerGhii: string): boolean {
    const ofAccount = (identity: string) => identity === principal || ownerGhiiOf(identity) === ownerGhii;
    return ofAccount(group.ownerGaii) || group.members.some(m => ofAccount(m.identifier));
}

/**
 * knowsSharingGroup for a write that names a group: true when one of `identities` (the writer, and the
 * namespace it writes in) may know the group. A record or a file bound to a group is read by its members,
 * so an account outside the group binds nothing to it (storage/memory-sharing.ts unknownGroupRefusal).
 */
export const groupKnownTo = (...identities: string[]) => (group: Pick<SharingGroupRecord, 'ownerGaii' | 'members'>): boolean =>
    identities.some(i => knowsSharingGroup(group, i, ownerGhiiOf(i)));
