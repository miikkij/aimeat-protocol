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
 *
 *   A cortex is its name and the account that installed it. When an account is erased and its name taken
 *   again, the new account's cortex of the same name does not wait for a change of the erased one's.
 * @structure cortexOneAtATime(deps, { name, installedBy }, work)
 * @usage return cortexOneAtATime(deps, ext, async () => { const now = await storage.getCortexExtension(ext.name); … });
 * @version-history
 *   v1.2.0 — 2026-12-28 — The turn is per cortex and installing account, not per name alone.
 *   v1.1.0 — 2026-12-28 — Out of the folder's internal/: the package parts take it too.
 *   v1.0.0 — 2026-12-28 — Moved from upsert.ts (redeployOneAtATime), for the four of them.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { accountMark } from '../account/mark.js';
import { releaseHeldLease, waitForHeldLease } from '../process-lease.js';

/**
 * Run `work` when no other change of the cortex runs. serialByKey orders this process's changes and the held
 * lease `cortex-redeploy.<name>` (services/process-lease.ts) another process's. Both carry which account
 * `installedBy` is now (services/account/mark.ts), and the name alone when no account stands behind it, as
 * for a cortex the node seeds.
 */
export async function cortexOneAtATime<T>(
  deps: { storage: Storage; config: AimeatConfig }, cortex: { name: string; installedBy: string }, work: () => Promise<T>,
): Promise<T> {
  const mark = await accountMark(deps.storage, cortex.installedBy);
  const lease = `cortex-redeploy.${cortex.name}${mark ? `.${mark.replace(/\W+/g, '-')}` : ''}`;
  return serialByKey(lease, async () => {
    await waitForHeldLease(deps.storage, deps.config, lease);
    try {
      return await work();
    } finally {
      await releaseHeldLease(deps.storage, deps.config, lease);
    }
  });
}
