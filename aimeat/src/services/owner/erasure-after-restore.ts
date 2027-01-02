/**
 * @file src/services/owner/erasure-after-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step after a restore: the accounts that were erased after the backup was made are
 *   erased again. The restore put each one in as a reserved name that opens nothing
 *   (storage/backup/erased-accounts.ts); the erasure needs the running storage, so it is done here, before the
 *   server answers anybody. It is the retry of an erasure (erasure-pending.ts): it writes no second line in the
 *   log of requests and tells no other server again.
 *
 *   RECORDS A LAW ASKS TO KEEP. On a server where the person confirms that they took them (apps.legal_records
 *   export-and-consent), nobody is here to confirm, so the server holds them, as it does for an app whose
 *   hand-over was refused during an erasure (services/app/transfer/erasure-apps.ts).
 *
 *   ONE THAT FAILS stays reserved: it opens nothing, the Security page has an incident for it, and the next
 *   start tries again.
 * @structure finishErasuresAfterRestore(storage, config) → { erased, left }
 * @usage await finishErasuresAfterRestore(storage, config); // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: a restore does not bring an erased account back.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { RESTORED_ERASURE_STEP } from '../../storage/backup/erased-accounts.js';
import { logger } from '../../utils/logger.js';
import { isErasureReservation } from '../account/erasure-reservation.js';
import { eraseOwner } from './erasure.js';
import { ERASURE_PENDING_PREFIX, forgetPendingErasure, readPendingErasure, reportReservedName } from './erasure-pending.js';

/** Erase again what a restore brought back. `left` counts the accounts that stay reserved because a step failed. */
export async function finishErasuresAfterRestore(storage: Storage, config: AimeatConfig): Promise<{ erased: number; left: number }> {
  let [erased, left] = [0, 0];
  // Only the node's own records count: the same key in somebody's own memory says nothing here.
  const keys = (await storage.listMemoryKeysByPrefix(ERASURE_PENDING_PREFIX)).filter(r => r.ownerGaii === `system@${config.nodeId}`);
  for (const { key } of keys) {
    const name = key.slice(ERASURE_PENDING_PREFIX.length);
    const pending = await readPendingErasure(storage, config.nodeId, name);
    if (!pending?.steps.includes(RESTORED_ERASURE_STEP)) continue;
    const holder = await storage.getOwner(name);
    if (!isErasureReservation(holder)) {
      // Nobody holds the name, or an operator opened the account again: nothing is left to do here.
      await forgetPendingErasure(storage, config.nodeId, name);
      continue;
    }
    try {
      const { nameReservedFor } = await eraseOwner(storage, config.nodeId, name, { ...config, appLegalRecords: config.appLegalRecords === 'export-and-consent' ? 'keep' : config.appLegalRecords });
      if (nameReservedFor) left++; else erased++;
    } catch (err) {
      left++;
      logger.error('restore: an account that was erased after the backup could not be erased again; it opens nothing, and the next start tries again', { name, error: String(err) });
      await reportReservedName(storage, config, pending);
    }
  }
  if (erased) logger.info('restore: the accounts that were erased after the backup are erased again', { erased });
  return { erased, left };
}
