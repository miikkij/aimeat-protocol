/**
 * @file src/services/place/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What somebody outside an organism sees of it while an account is closed or a moderator has
 *   decided against the organism (services/moderation/withheld.ts):
 *     - the organism is kept from them when the accounts of all its owners are closed, or when a decision
 *       names the organism (Jouni, 2026-12-28). While one owner is open, the organism and what its other
 *       members published in it stay;
 *     - a closed member's name and agents leave the lists of an organism they still see, an owner's too.
 *   Its members keep the organism and see every member: that is what they share among themselves.
 *   With moderation.hide_closed_content off, nothing here changes an answer.
 * @structure organismWithheld(organism) · onRolls(organism, owner) · organismAsSeenBy(organism, owner) ·
 *   organismForPublicRead(storage, id, owner)
 * @usage if (organismWithheld(organism) && !onRolls(organism, owner)) return notFound();
 * @version-history
 *   v1.1.0 — 2026-12-28 — organismWithheld asks every owner; it asked the first one. organismAsSeenBy leaves a
 *     closed owner out of creatorGhii and createdBy too (security review portion 85, B-2 and C-3).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 1 and 2).
 */
import type { OrganismRecord, Storage } from '../../storage/interface.js';
import { contentWithheld, ownerWithheld } from '../../storage/withheld.js';
import { isOrganismOwner, organismOwners } from './owners.js';

/** Is the organism kept from everybody who is not in it? The filter of listOrganisms answers the same in SQL. */
export function organismWithheld(organism: Pick<OrganismRecord, 'id' | 'owners' | 'creatorGhii'>): boolean {
  return organismOwners(organism).every(ownerWithheld) || contentWithheld(null, 'organism', organism.id);
}

/** Does this bare account name stand on the organism's member, admin or owner list? */
export function onRolls(organism: OrganismRecord, owner: string | null | undefined): boolean {
  return !!owner && (organism.members.includes(owner) || (organism.admins ?? []).includes(owner) || isOrganismOwner(organism, owner));
}

/** The record as this account sees it: for one that is not on its rolls, without the closed accounts. */
export function organismAsSeenBy<T extends OrganismRecord>(organism: T, owner: string | null | undefined): T {
  const named = [
    ...organism.members, ...(organism.admins ?? []), ...organismOwners(organism), ...(organism.agentGaiis ?? []), organism.createdBy,
  ];
  if (!named.some(ownerWithheld) || onRolls(organism, owner)) return organism;
  const open = (names: string[]): string[] => names.filter(n => !ownerWithheld(n));
  return {
    ...organism,
    // creatorGhii mirrors the first owner on the list, here the first one shown. Who made it has no other answer.
    creatorGhii: open(organismOwners(organism))[0] ?? '',
    createdBy: ownerWithheld(organism.createdBy) ? '' : organism.createdBy,
    members: open(organism.members),
    admins: open(organism.admins ?? []),
    agentGaiis: open(organism.agentGaiis ?? []),
    ...(organism.owners ? { owners: open(organism.owners) } : {}),
  };
}

/** The organism of a public read, for the account that asks (nobody when signed out), or null. */
export async function organismForPublicRead(storage: Pick<Storage, 'getOrganism'>, id: string, owner?: string | null): Promise<OrganismRecord | null> {
  const organism = await storage.getOrganism(id);
  return organism && (!organismWithheld(organism) || onRolls(organism, owner)) ? organism : null;
}
