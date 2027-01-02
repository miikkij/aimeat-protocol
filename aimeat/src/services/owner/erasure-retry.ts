/**
 * @file src/services/owner/erasure-retry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's "retry" on a name an erasure keeps reserved (services/owner/erasure-pending.ts):
 *   the erasure of the reserved name runs again, with the agents and the pseudonym the first run
 *   recorded. When every step succeeds, the reservation and its record go and the name is free; when a
 *   step fails again, the name stays reserved and a new incident names what is still left.
 *
 *   An action of an incident entry (services/incident/incident-entries.ts EntryActor), reached through
 *   services/incident-acts/decisions.ts by the route POST /v1/admin/security/incidents/:id/resolve, the MCP
 *   tool aimeat_admin_incident_resolve and its CLI twin, and by the Security page. Operator only.
 *
 *   It never erases an account: when the name is held by anything other than the reservation (a person
 *   the operator let register it, a reservation the operator reactivated), it runs nothing.
 * @structure retryReservedName(storage, config, entry)
 * @usage decideIncidentEntry(config, storage, input, retryReservedName)
 * @version-history
 *   2027-01-02 — A name that a restore reserved is erased as the next start would do it (erasure-after-restore.ts).
 *   2026-12-23 — What the retry answers no longer repeats the erased name (security review portion 45, F-d3eeebaa40).
 *   2026-12-15 — Initial (F-2eeac82ed3; the developer's decision of 2026-12-15).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { IncidentEntry } from '../security-incident.js';
import { RESTORED_ERASURE_STEP } from '../../storage/backup/erased-accounts.js';
import { eraseOwner } from './erasure.js';
import { eraseRestored } from './erasure-after-restore.js';
import { forgetPendingErasure, readPendingErasure } from './erasure-pending.js';
import { isErasureReservation } from '../account/erasure-reservation.js';

/** The offered action of an `erasure_reserved_name` entry: run the erasure of the reserved name again. */
export async function retryReservedName(storage: Storage, config: AimeatConfig, entry: IncidentEntry): Promise<string> {
  const name = entry.id;
  const holder = await storage.getOwner(name);
  if (!holder) {
    await forgetPendingErasure(storage, config.nodeId, name);
    return 'the name was free already; nothing was run';
  }
  // The answers do not repeat the name: they are written on the incident after the erasure took it out.
  if (!isErasureReservation(holder)) return 'an account holds the name now; nothing was run';
  const pending = await readPendingErasure(storage, config.nodeId, name);
  if (pending?.steps.includes(RESTORED_ERASURE_STEP)) await eraseRestored(storage, config, pending);
  else await eraseOwner(storage, config.nodeId, name, config);
  if (!(await storage.getOwner(name))) return 'the erasure ran again and every step succeeded; the name is free';
  const left = await readPendingErasure(storage, config.nodeId, name);
  return `the erasure ran again and these steps failed again: ${(left?.steps ?? []).join(', ') || 'unknown'}; the name stays reserved, and a new incident names them`;
}
