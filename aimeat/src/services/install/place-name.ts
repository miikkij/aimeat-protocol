/**
 * @file src/services/install/place-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name of the place a store sale set up: the shared place (organism) the node's
 *   start-up install made for the buyer, under the name it has now. The store names it from the order
 *   (the buyer's company field) and the owner or their AI may rename it later (aimeat_organism_update),
 *   so the name is read from the organism every time and never copied anywhere.
 *
 *   The front page of a node the store sold (public/views/owner-start.js) shows it as its title, so a
 *   person invited to the place sees the place's own name, not the server's address.
 *
 *   WHO SEES IT. The store makes the place private, and its name is often a family's or a person's
 *   name ("Annan ja Jarin perhe"). So the name goes to the place's own active members, and to anyone
 *   else only when the owner has made the place public. Everyone else gets no name, and the front page
 *   shows a neutral title (Jouni, 2026-12-13).
 * @structure placeOrganism(storage) · placeName(storage) · placeNameFor(storage, config, auth)
 * @usage const name = await placeNameFor(storage, config, req.auth);   // null: not sold, no place, or not for this caller
 * @version-history
 *   2026-12-27 — A public place kept from the public names itself to its members only (consumer accounts phase 5).
 *   2026-12-21 — placeOrganism reads the start-up apply's first record by its key (set-trust.ts
 *     startupRecordPointer). It listed every install-set record of the node on each read of the open
 *     GET /v1/site/header-nav (security review portion 29, F-4dd7f187d2). A node whose start-up apply
 *     ran before the pointer existed is scanned once, and the pointer is written then.
 *   v1.1.0 — 2026-12-13 — The name goes to a caller who is not a member only when the place is public;
 *     a private place names itself to its own members alone (Jouni, 2026-12-13).
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import { signedInOnly } from '../../config/visibility.js';
import { isNodeAccount, isOrganismMember, type AudienceAuth } from '../audience.js';
import { listAppliedSets, appliedValue, type AppliedRecord } from './set-apply.js';
import { NS_INSTALL_SETS, rememberStartupRecord, startupRecordPointer } from '../install-set/set-trust.js';
import { appliedRecordKey } from '../install-set/set-record-key.js';
import { organismWithheld } from '../place/withheld.js';

/**
 * The earliest start-up record. Read by the key the pointer holds (set-trust.ts); a node whose start-up
 * apply ran before the pointer existed has none, so its records are scanned once and the pointer is
 * written, `key: null` when there is no start-up record yet (the apply then writes it).
 */
async function startupRecord(storage: Storage): Promise<AppliedRecord | null> {
  const pointer = await startupRecordPointer(storage);
  if (pointer) return pointer.key ? appliedValue((await storage.getMemory(NS_INSTALL_SETS, pointer.key))?.value) : null;
  const first = (await listAppliedSets(storage))
    .filter(s => s.via === 'startup')
    .sort((a, b) => a.created_at.localeCompare(b.created_at))[0] ?? null;
  await rememberStartupRecord(storage, first ? appliedRecordKey(first.owner, first.bundle.local_group_id) : null);
  return first;
}

/**
 * The first shared place the earliest start-up install made that still exists, is not archived and has
 * a name, or null when there is none. An install a person ran later from Get apps is not the place's
 * own and does not name it.
 */
export async function placeOrganism(storage: Storage): Promise<OrganismRecord | null> {
  const set = await startupRecord(storage);
  for (const made of Object.values(set?.organisms ?? {})) {
    const org = await storage.getOrganism(made.id);
    if (org && !org.archived && org.name.trim()) return org;
  }
  return null;
}

/** The current name of the place (placeOrganism), trimmed, or null when there is none. */
export async function placeName(storage: Storage): Promise<string | null> {
  return (await placeOrganism(storage))?.name.trim() ?? null;
}

/**
 * The place's name as the front page may show it to this caller: only on a node the store sold
 * (site.purchase_plan set); to an active member of the place; to anyone else only when the place is
 * public, and on a node that shows its content to its own accounts only, to such an account alone.
 * GET /v1/site/header-nav is open to everyone, so a stranger on a private place gets null.
 */
export async function placeNameFor(
  storage: Storage, config: Pick<AimeatConfig, 'siteLinks' | 'contentAccess'>, auth: AudienceAuth | null | undefined,
): Promise<string | null> {
  if (!(config.siteLinks?.purchasePlan ?? '').trim()) return null;
  if (signedInOnly(config) && !isNodeAccount(auth)) return null;
  const org = await placeOrganism(storage);
  if (!org) return null;
  const name = org.name.trim();
  if (org.visibility === 'public' && !organismWithheld(org)) return name;
  return (await isOrganismMember(storage, org.id, auth, org)) ? name : null;
}
