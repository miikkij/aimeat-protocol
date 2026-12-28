/**
 * @file src/services/cortex/one-at-a-time.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One change of a cortex at a time, across the processes that share the database: a redeploy
 *   (upsert.ts), an activation and a deactivation (lifecycle.ts), a change of visibility (visibility.ts), and
 *   the cortex part of a package at its install, update and removal (component/replace-part.ts partInTurn).
 *
 *   Each reads the record, changes what the activation made and writes the record's artifacts whole. Two
 *   redeploys at once tore the same activation down twice and the last write recorded one new activation:
 *   the other's schema locks, boards and actions were recorded nowhere, and no deactivation or uninstall
 *   removed them (security review portion 71, F-22b07aeafc). A change to private during a redeploy or an
 *   activation closed the parts of the old one, and the new parts stayed public (portion 87, C-4).
 *
 *   The work reads the record again inside: the one read before it may be the one another change replaced.
 *   It must not call another of these, which would wait for itself.
 * @structure cortexOneAtATime(deps, name, work)
 * @usage return cortexOneAtATime(deps, ext.name, async () => { const now = await storage.getCortexExtension(ext.name); … });
 * @version-history
 *   v1.1.0 — 2026-12-28 — Out of the folder's internal/: the package parts take it too.
 *   v1.0.0 — 2026-12-28 — Moved from upsert.ts (redeployOneAtATime), for the four of them.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { releaseHeldLease, waitForHeldLease } from '../process-lease.js';

/**
 * Run `work` when no other change of the cortex `name` runs. serialByKey orders this process's changes and
 * the held lease `cortex-redeploy.<name>` (services/process-lease.ts) another process's; the lease keeps
 * the name it had when only redeploys took it, so an older version beside this one waits for it too.
 */
export async function cortexOneAtATime<T>(deps: { storage: Storage; config: AimeatConfig }, name: string, work: () => Promise<T>): Promise<T> {
  return serialByKey(`cortex-redeploy:${name}`, async () => {
    const lease = `cortex-redeploy.${name}`;
    await waitForHeldLease(deps.storage, deps.config, lease);
    try {
      return await work();
    } finally {
      await releaseHeldLease(deps.storage, deps.config, lease);
    }
  });
}
