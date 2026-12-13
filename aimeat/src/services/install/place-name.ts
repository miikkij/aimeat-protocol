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
 * @structure placeName(storage) · placeNameFor(storage, config, auth)
 * @usage const name = await placeNameFor(storage, config, req.auth);   // null: not sold, no place, or a stranger on a closed node
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { signedInOnly } from '../../config/visibility.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { listAppliedSets } from './set-apply.js';

/**
 * The current name of the first shared place the earliest start-up install made, or null when no
 * start-up install made one, or every one it made is gone or archived. An install a person ran later
 * from Get apps is not the place's own and does not name it.
 */
export async function placeName(storage: Storage): Promise<string | null> {
  const startup = (await listAppliedSets(storage))
    .filter(s => s.via === 'startup')
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const set of startup) {
    for (const made of Object.values(set.organisms ?? {})) {
      const org = await storage.getOrganism(made.id);
      const name = org && !org.archived ? org.name.trim() : '';
      if (name) return name;
    }
  }
  return null;
}

/**
 * The place's name as the front page may show it to this caller: only on a node the store sold
 * (site.purchase_plan set), and on a node that shows its content to its own accounts only, to such
 * an account alone. GET /v1/site/header-nav is open on that node too, so a stranger gets null.
 */
export async function placeNameFor(
  storage: Storage, config: Pick<AimeatConfig, 'siteLinks' | 'contentAccess'>, auth: AudienceAuth | null | undefined,
): Promise<string | null> {
  if (!(config.siteLinks?.purchasePlan ?? '').trim()) return null;
  if (signedInOnly(config) && !isNodeAccount(auth)) return null;
  return placeName(storage);
}
