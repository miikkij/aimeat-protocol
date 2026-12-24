/**
 * @file src/services/organism/owners.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who holds an organism: the read side of ownership.ts, in a file of its own with no import
 *   at run time, so that a module ownership.ts itself reaches (the classification family) can ask it.
 * @structure organismOwners · isOrganismOwner
 * @usage import { organismOwners } from '../organism/owners.js';   // ownership.ts re-exports both
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved unchanged from ownership.ts.
 */
import type { OrganismRecord } from '../../storage/interface.js';

/**
 * Everyone who holds this organism. Falls back to the deprecated single field for a record written
 * before the split, which had exactly one owner and named them there.
 */
export function organismOwners(organism: Pick<OrganismRecord, 'owners' | 'creatorGhii'>): string[] {
  return organism.owners?.length ? organism.owners : [organism.creatorGhii];
}

/** Does this bare owner name hold the organism? The authorization test — never `=== creatorGhii`. */
export function isOrganismOwner(organism: Pick<OrganismRecord, 'owners' | 'creatorGhii'>, name: string): boolean {
  return !!name && organismOwners(organism).includes(name);
}
