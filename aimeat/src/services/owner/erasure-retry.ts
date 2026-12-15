/**
 * @file src/services/owner/erasure-retry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's "retry" on a name an erasure keeps reserved (services/owner/erasure-pending.ts):
 *   the erasure of the reserved name runs again, with the agents and the pseudonym the first run
 *   recorded. When every step succeeds, the reservation and its record go and the name is free; when a
 *   step fails again, the name stays reserved and a new incident names what is still left.
 *
 *   An action of an incident entry (services/incident-entries.ts EntryActor), reached through
 *   services/incident-decisions.ts by the route POST /v1/admin/security/incidents/:id/resolve, the MCP
 *   tool aimeat_admin_incident_resolve and its CLI twin, and by the Security page. Operator only.
 *
 *   It never erases an account: when the name is held by anything other than the reservation (a person
 *   the operator let register it, a reservation the operator reactivated), it runs nothing.
 * @structure retryReservedName(storage, config, entry)
 * @usage decideIncidentEntry(config, storage, input, retryReservedName)
 * @version-history
 *   2026-12-15 — Initial (F-2eeac82ed3; the developer's decision of 2026-12-15).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { IncidentEntry } from '../security-incident.js';
import { eraseOwner } from './erasure.js';
import { forgetPendingErasure, isErasureReservation, readPendingErasure } from './erasure-pending.js';

/** The offered action of an `erasure_reserved_name` entry: run the erasure of the reserved name again. */
export async function retryReservedName(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  const name = entry.id;
  const holder = await storage.getOwner(name);
  if (!holder) {
    await forgetPendingErasure(storage, config.nodeId, name);
    return `the name "${name}" was free already; nothing was run`;
  }
  if (!isErasureReservation(holder)) return `an account holds the name "${name}" now; nothing was run`;
  await eraseOwner(storage, config.nodeId, name, config);
  if (!(await storage.getOwner(name))) return `the erasure of "${name}" ran again and every step succeeded; the name is free`;
  const left = await readPendingErasure(storage, config.nodeId, name);
  return `the erasure of "${name}" ran again and these steps failed again: ${(left?.steps ?? []).join(', ') || 'unknown'}; the name stays reserved, and a new incident names them`;
}
