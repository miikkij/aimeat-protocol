/**
 * @file src/services/owner/erasure-after-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step after a restore: the accounts that were erased after the backup was made are
 *   erased again. The restore put each one in as a reserved name that opens nothing
 *   (storage/backup/erased-accounts.ts); the erasure needs the running storage, so it is done here, before the
 *   server answers anybody. It is the retry of an erasure (erasure-pending.ts): it writes no second line in the
 *   log of requests and tells no other server again. Only when the log has no line of that erasure, because the
 *   database that had it was lost, it writes the one the list in the backup folder knows.
 *
 *   THE PERSON'S APPS. The list says which apps the person chose to delete and which to leave here
 *   (services/node-backup/erased-list.ts). An app that was given to somebody goes to the operator: the gift was
 *   after the backup too, and nobody is here to receive it. An app without a word follows the default.
 *
 *   RECORDS A LAW ASKS TO KEEP. On a server where the person confirms that they took them (apps.legal_records
 *   export-and-consent), nobody is here to confirm, so the server holds them, as it does for an app whose
 *   hand-over was refused during an erasure (services/app/transfer/erasure-apps.ts).
 *
 *   ONE THAT FAILS stays reserved: it opens nothing, the Security page has an incident for it, and the next
 *   start tries again.
 * @structure finishErasuresAfterRestore(storage, config) → { erased, left } · eraseRestored(storage, config, pending)
 * @usage await finishErasuresAfterRestore(storage, config); // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: a restore does not bring an erased account back.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { RESTORED_ERASURE_STEP } from '../../storage/backup/erased-accounts.js';
import { logger } from '../../utils/logger.js';
import { isErasureReservation } from '../account/erasure-reservation.js';
import type { ErasureChoice } from '../app/transfer/erasure-plan.js';
import { loggedErasures } from '../compliance/logged-erasures.js';
import { erasedAccountsListed, type ErasedLine } from '../node-backup/erased-list.js';
import { eraseOwner } from './erasure.js';
import { ERASURE_PENDING_PREFIX, forgetPendingErasure, markPendingErasure, readPendingErasure, reportReservedName, type PendingErasure } from './erasure-pending.js';
import { logErasure } from './internal/erasure-log.js';

const APP_PAGE = 500;

/** What the person chose for the apps the account has again. */
async function choicesOf(storage: Storage, ghii: string, line: ErasedLine): Promise<Record<string, ErasureChoice>> {
  const out: Record<string, ErasureChoice> = {};
  let after: string | undefined;
  for (;;) {
    const ids = await storage.listAppIdsOfOwner(ghii, { limit: APP_PAGE, after });
    for (const id of ids) {
      const file = (await storage.getAppIdentity(id))?.filename;
      const choice = file && line.choiceFor(file);
      if (file && choice) out[file] = choice;
    }
    if (ids.length < APP_PAGE) return out;
    after = ids[ids.length - 1];
  }
}

/**
 * Erase one account that a restore reserved. Answers whether a step failed: the name then stays reserved with
 * the restore's mark, so the next start and the operator's retry (erasure-retry.ts) come here again.
 */
export async function eraseRestored(storage: Storage, config: AimeatConfig, pending: PendingErasure): Promise<{ left: boolean }> {
  const { name } = pending;
  // A run that got as far as a failed step wrote the reservation again, so only the first one knows the account.
  const made = pending.steps.every(s => s === RESTORED_ERASURE_STEP) ? Date.parse((await storage.getOwner(name))?.createdAt ?? '') : NaN;
  const line = Number.isFinite(made) ? erasedAccountsListed(config)(name, made) : null;
  const apps = line ? await choicesOf(storage, `${name}@${config.nodeId}`, line) : {};
  const appLegalRecords = config.appLegalRecords === 'export-and-consent' ? 'keep' : config.appLegalRecords;
  const { nameReservedFor } = await eraseOwner(storage, config.nodeId, name, { ...config, appLegalRecords }, { apps });
  if (nameReservedFor) await markPendingErasure(storage, config.nodeId, name, RESTORED_ERASURE_STEP);
  if (Number.isFinite(made) && !(await loggedErasures(storage, config.nodeId)).some(e => e.name === name && Date.parse(e.at) >= made)) {
    await logErasure(storage, config.nodeId, name, line ? new Date(line.at).toISOString() : undefined);
  }
  return { left: !!nameReservedFor };
}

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
      if ((await eraseRestored(storage, config, pending)).left) left++; else erased++;
    } catch (err) {
      left++;
      logger.error('restore: an account that was erased after the backup could not be erased again; it opens nothing, and the next start tries again', { name, error: String(err) });
      await reportReservedName(storage, config, pending);
    }
  }
  if (erased) logger.info('restore: the accounts that were erased after the backup are erased again', { erased });
  return { erased, left };
}
