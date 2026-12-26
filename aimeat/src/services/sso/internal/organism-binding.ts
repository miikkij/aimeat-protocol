/**
 * @file src/services/sso/internal/organism-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owners of an organism learn when an SSO connection is bound to it. A bound
 *   connection's sign-in and directory add the organisation's people to the organism as active
 *   members, past its join policy (services/sso/membership.ts). An operator, or an agent holding
 *   operator:admin, binds a connection to any organism at once, and nothing waits for the
 *   organism's owners (Jouni, 2026-12-15; F-dd4309bf83). When the binder neither owns nor administers
 *   the organism, its owners get a notification that names the connection, who bound it, what it
 *   does, and that they can remove it (PATCH /v1/organisms/:id/groups `detach_connection`,
 *   services/sso/connections.ts detachConnectionFromOrganism), and the server log keeps a line, as
 *   the operator's other acts on another account's organism do (routes/admin/organisms.ts).
 * @structure ConnectionBinder · tellOrganismOfBinding
 * @usage await tellOrganismOfBinding(config, storage, record, record.organismId, { owner: 'op', principal: 'claude#op@node' });
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (F-dd4309bf83, the developer's decision of 2026-12-15).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SsoConnectionRecord } from '../../../storage/interface.js';
import { notify } from '../../notify.js';
import { organismLink } from '../../notifications/links.js';
import { organismOwners, isOrganismOwner } from '../../place/owners.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';

/** Who binds a connection: the account (a bare owner name) and the principal that acted (the owner, or the agent's GAII). */
export interface ConnectionBinder { owner: string; principal: string }

/**
 * Tell the organism's owners that a connection was bound to it, unless the binder owns or
 * administers the organism. Best effort: a failure is logged and never undoes the binding.
 * Returns how many owners were told.
 */
export async function tellOrganismOfBinding(
  config: Pick<AimeatConfig, 'nodeId'>, storage: Storage,
  conn: Pick<SsoConnectionRecord, 'id' | 'name'>, organismId: string, by: ConnectionBinder,
): Promise<number> {
  try {
    const organism = await storage.getOrganism(organismId);
    if (!organism) return 0;
    if (isOrganismOwner(organism, by.owner) || (organism.admins ?? []).includes(by.owner)) return 0;
    logger.warn('[sso-organism-binding] a connection was bound to an organism the binder does not hold', {
      connection: conn.id, organism: organismId, by: by.principal,
    });
    let told = 0;
    for (const owner of organismOwners(organism)) {
      const sent = await notify(storage, `${owner}@${config.nodeId}`, {
        type: 'sso_connection_bound_organism',
        title: `"${organism.name}": the organisation sign-in ${conn.name} now adds people here`,
        body: `${by.principal} connected the organisation sign-in ${conn.name} to this shared place. Its sign-in and its directory now add `
          + 'the organisation\'s people as members of the place, whatever the place\'s join policy says. '
          + 'If you do not want that, ask your AI to remove the organisation sign-in from the place.',
        link: organismLink(organismId),
        i18n: { key: 'sso_connection_bound_organism', vars: { connection: conn.name, by: by.principal }, orgVars: { org: organismId } },
      });
      if (sent.stored) told++;
    }
    emitChange('notifications');
    return told;
  } catch (err) {
    logger.warn('[sso-organism-binding] the owners of an organism were not told of a binding', { connection: conn.id, organism: organismId, error: String(err) });
    return 0;
  }
}
