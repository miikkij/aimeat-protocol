/**
 * @file src/services/place/withheld.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What somebody outside an organism sees of it while an account is closed or a moderator has
 *   decided against the organism (services/moderation/withheld.ts):
 *     - the organism is kept from them when its creator's account is closed or it was decided against;
 *     - a closed member's name and agents leave the lists of an organism they still see.
 *   Its members keep the organism and see every member: that is what they share among themselves.
 *   With moderation.hide_closed_content off, nothing here changes an answer.
 * @structure organismWithheld(organism) · onRolls(organism, owner) · organismAsSeenBy(organism, owner) ·
 *   organismForPublicRead(storage, id, owner)
 * @usage if (organismWithheld(organism) && !onRolls(organism, owner)) return notFound();
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, rows 1 and 2).
 */
import type { OrganismRecord, Storage } from '../../storage/interface.js';
import { contentWithheld, ownerWithheld } from '../../storage/withheld.js';
import { isOrganismOwner } from './owners.js';

/** Is the organism kept from everybody who is not in it? */
export function organismWithheld(organism: Pick<OrganismRecord, 'id' | 'creatorGhii'>): boolean {
  return contentWithheld(organism.creatorGhii, 'organism', organism.id);
}

/** Does this bare account name stand on the organism's member, admin or owner list? */
export function onRolls(organism: OrganismRecord, owner: string | null | undefined): boolean {
  return !!owner && (organism.members.includes(owner) || (organism.admins ?? []).includes(owner) || isOrganismOwner(organism, owner));
}

/** The record as this account sees it: for one that is not on its rolls, without the closed accounts. */
export function organismAsSeenBy<T extends OrganismRecord>(organism: T, owner: string | null | undefined): T {
  const named = [...organism.members, ...(organism.admins ?? []), ...(organism.owners ?? []), ...(organism.agentGaiis ?? [])];
  if (!named.some(ownerWithheld) || onRolls(organism, owner)) return organism;
  const open = (names: string[]): string[] => names.filter(n => !ownerWithheld(n));
  return {
    ...organism,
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
