/**
 * @file src/services/owner/internal/erasure-organisms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking an erased account off one organism's roster, and choosing who holds an organism
 *   the account was the sole owner of. Moved out of services/owner/erasure.ts, which calls it from its
 *   organisms step, when that file passed the 800-line limit (code-files.md); the move changed nothing.
 * @structure OrganismOutcome · removeAccountFromOrganism(storage, organism, name, ghii) ·
 *   nextPersonOf(storage, candidates, erased, nodeId) · leaveOrganismsOf(storage, name, ghii)
 * @usage await leaveOrganismsOf(storage, name, ghii);   // erasure.ts, step memberships
 * @version-history
 *   2026-12-26 — leaveOrganismsOf withdraws the sends and payments of the person's agents that wait for a
 *     lead, as a leave and a removal do (team/departed-approvals.ts; security review portion 62).
 *   2026-12-24 — leaveOrganismsOf: the whole of the step memberships, moved from erasure.ts (the 800-line
 *     limit; the move changed nothing).
 *   2026-12-15 — nextPersonOf cuts a candidate to its account name with localAccountOf (utils/gaii.ts),
 *     not by hand (check:identity-shortening).
 *   2026-12-15 — Moved from erasure.ts. The successor of a sole owner is the first admin or member with an
 *     active account of this node (nextPersonOf): a name the lists kept after its account went was seated
 *     as owner, and the next person to register that name held the organism (open item erasure.ts:328).
 */
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import { ERASED_PARTY_PREFIX, erasedPartyPseudonym } from '../../../storage/erased-party.js';
import { localAccountOf } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { withdrawDepartedApprovals } from '../../team/departed-approvals.js';

/** What taking the erased account off one organism came to. */
export type OrganismOutcome = 'none' | 'removed' | 'handed-on' | 'orphaned';

/**
 * Take the erased account out of one organism's roster: `owners`, `admins` and `members`.
 *
 * THE ARRAYS NAME A PERSON BY THE BARE ACCOUNT NAME, which is released for reuse, so a surviving
 * entry made the next holder of that name an active member, and a manager where this person was
 * creator or admin (secaudit 2026-10). Both spellings are dropped, because a row written by another
 * code path may carry the GHII.
 *
 * THE SOLE OWNER. `owners` is never empty: an organism with no owner is the state nobody can repair
 * from the inside (services/organism/ownership.ts), and the rule for an owner who departs is that
 * somebody else holds it first. An erasure cannot ask, so it hands the organism to the first admin,
 * then to the first member, who has an active account here (nextPersonOf), and that account's
 * membership becomes `creator`. When nobody at all is
 * left, the holder becomes the erasure pseudonym: no account can equal it (erased-party.ts), so the
 * organism is held by nobody rather than by a name somebody can register, and the operator's
 * break-glass (routes/admin/organisms.ts) seats a new owner.
 */
export async function removeAccountFromOrganism(
  storage: Storage, organism: OrganismRecord, name: string, ghii: string,
): Promise<OrganismOutcome> {
  const erased = new Set([name, ghii]);
  const admins = organism.admins ?? [];
  const members = organism.members ?? [];
  // The same fallback organismOwners() uses: a record written before ownership went plural named its
  // one owner in the deprecated mirror.
  const owners = organism.owners?.length ? organism.owners : [organism.creatorGhii];
  const heldIt = owners.some(o => erased.has(o));
  if (!heldIt && !admins.some(a => erased.has(a)) && !members.some(m => erased.has(m))) return 'none';

  // Every list changes one name at a time, as it is when each change runs (organism.repository.ts),
  // so an owner added or a member who joined or left meanwhile is neither lost nor put back: written
  // whole from the organism read above, an owner added during the erasure was lost. Both spellings of
  // the erased account go. The storage removal of an owner refuses to leave no owner and then still
  // lists the name: that is the sole owner, and the successor, chosen from the lists as they are now,
  // holds it first. The successor is seated as a member and taken off the admins list in the same
  // change; the pseudonym is not a member, because it is nobody.
  let outcome: OrganismOutcome = 'removed';
  let successor: string | undefined;
  for (const spelling of erased) {
    const after = await storage.removeOrganismOwnerName(organism.id, spelling);
    if (!after || !(after.owners?.length ? after.owners : [after.creatorGhii]).includes(spelling)) continue;
    successor = await nextPersonOf(storage, [...after.admins, ...after.members], erased, ghii.slice(name.length + 1));
    outcome = successor ? 'handed-on' : 'orphaned';
    await storage.addOrganismOwnerName(organism.id, successor ?? erasedPartyPseudonym(), { member: !!successor });
    await storage.removeOrganismOwnerName(organism.id, spelling);
  }
  for (const spelling of erased) await storage.removeOrganismMemberName(organism.id, spelling);
  if (successor) {
    const membership = await storage.getMembership(organism.id, successor);
    if (membership) await storage.updateMembership(membership.id, { role: 'creator', status: 'active' });
  }
  return outcome;
}

/**
 * The first of `candidates` (admins first, then members) that is a person with an active account of
 * this node: an account record holds the name and is not deactivated. A name the lists still carry
 * after its account went (an older erasure, a removal that failed halfway) is no account, and seating
 * it as owner made the next person to register that name the organism's owner; a deactivated account
 * is a person who left, and could not act on it. An agent and another node's identity are not
 * accounts here (the member routes refuse them, services/invitations.ts), so they are passed over too.
 */
export async function nextPersonOf(
  storage: Storage, candidates: readonly string[], erased: ReadonlySet<string>, nodeId: string,
): Promise<string | undefined> {
  for (const c of candidates) {
    if (erased.has(c) || c.startsWith(ERASED_PARTY_PREFIX) || c.includes('#')) continue;
    if (c.includes('@') && !c.endsWith(`@${nodeId}`)) continue;
    // localAccountOf, because the answer decides who holds the organism (security.md, identity in code).
    const local = localAccountOf(c);
    if (!local) continue;
    const account = await storage.getOwner(local);
    if (account && !account.disabledAt) return c;
  }
  return undefined;
}

/**
 * Organism membership. The row names a person by the BARE account name on create, on open join
 * and on a direct add (organism-lifecycle.ts, invitations.ts), and the erasure read it by GHII
 * only: it matched nothing, deleted nothing and left the roster arrays untouched, so the next
 * holder of the released name was an active member of every organism this person belonged to
 * and a manager where they were creator or admin (secaudit 2026-10). The owner EXPORT was fixed
 * to read both spellings on 2026-09-08; the erasure was not. Both are read here, and the arrays
 * are cleared whether or not a row was found, because they are a second record of the same fact.
 *
 * Answers the step's line for the deletion log, or null when there was nothing.
 */
export async function leaveOrganismsOf(storage: Storage, name: string, ghii: string): Promise<string | null> {
  const byGhii = await storage.listMembershipsByGhii(ghii);
  const byName = await storage.listMembershipsByGhii(name);
  const rows = [...byGhii, ...byName.filter(m => !byGhii.some(g => g.id === m.id))];
  const organismIds = new Set(rows.map(m => m.organismId));
  // An array entry can outlive its row, so the organisms are collected by the roster too. The
  // `member` filter reads `members`, which holds every owner and admin as well.
  for (const spelling of [name, ghii]) {
    for (const o of await storage.listOrganisms({ member: spelling })) organismIds.add(o.id);
  }
  for (const m of rows) await storage.deleteMembership(m.id);

  const counts: Record<OrganismOutcome, number> = { none: 0, removed: 0, 'handed-on': 0, orphaned: 0 };
  for (const id of organismIds) {
    const organism = await storage.getOrganism(id);
    if (!organism) continue;
    await withdrawDepartedApprovals(storage, id, name);
    counts[await removeAccountFromOrganism(storage, organism, name, ghii)]++;
  }
  const touched = counts.removed + counts['handed-on'] + counts.orphaned;
  if (counts.orphaned) {
    logger.warn('eraseOwner: organism left without a live owner', { owner: name, organisms: counts.orphaned });
  }
  const entry = [
    rows.length ? `memberships:${rows.length}` : null,
    touched ? `organism_rosters:${touched}` : null,
    counts['handed-on'] ? `organisms_handed_on:${counts['handed-on']}` : null,
    counts.orphaned ? `organisms_orphaned:${counts.orphaned}` : null,
  ].filter(Boolean).join(',');
  return entry || null;
}
