/**
 * @file src/services/schema-lock/move-to-accounts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-per-node boot step: the schema locks ordinary accounts set before 2026-12-25 govern
 *   their own account's records from now on, as a lock set today does (Core 6.6; account.ts).
 *
 *   WHY. Such a lock was node-wide: it governed every account's writes to a matching key. The rule
 *   changed, and a lock set under the old one must follow it, or the accounts of an older node keep
 *   being held to a stranger's lock.
 *
 *   POSITIVE EVIDENCE ONLY (.claude/rules/backend.md). A lock moves when its holder names an account of
 *   this node that exists, is no operator's and was registered before the lock was set, and its pattern
 *   is neither under `organism.` nor under `csm.`. Its content, holder and time stay. Everything else stays
 *   node-wide as it is:
 *   - a lock of the node itself, of an operator's account, of an organism or of a CSM: node-wide by the
 *     rule;
 *   - a lock older than the account that holds its holder's name now. moveErasedLockHoldersOnce, which
 *     runs before this step, has named each of those on the Security page, and the operator decides it
 *     there (services/csm/erased-lock-holders.ts); changing it afterwards moves it (place.ts);
 *   - a lock under an erasure pseudonym, whose account is gone. The operator removes it as before.
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (services/once-only-step.ts), before the node serves. The
 *   new row is written before the old one goes, and a row that changed between the read and the write is
 *   left as it is. A failed run leaves no record, so the next start tries again.
 * @structure ACCOUNT_LOCKS_KEY · moveLocksToAccountsOnce(storage, config)
 * @usage await moveLocksToAccountsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { lockHolderAccount } from '../csm/erased-lock-holders.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { lockAccountFor } from './account.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const ACCOUNT_LOCKS_KEY = 'migrations.schema-locks-to-accounts';

/** @returns how many locks moved and how many stayed node-wide, or null on a node that ran the step before */
export async function moveLocksToAccountsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ moved: number; stayed: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, ACCOUNT_LOCKS_KEY);
  if (!claim) return null;
  try {
    let moved = 0, stayed = 0;
    for (const lock of await storage.listSchemas()) {
      const holder = lockHolderAccount(lock.lockedBy, config.nodeId);
      const account = holder ? lockAccountFor(lock.keyPattern, holder, false) : undefined;
      const owner = account ? await storage.getOwner(account) : null;
      const older = !!owner && Date.parse(owner.createdAt ?? '') <= Date.parse(lock.setAt);
      if (!account || !owner || isOperatorAccount(owner) || !older) { stayed++; continue; }
      const now = await storage.getSchema(lock.keyPattern, lock.applyTo);
      if (!now || now.lockedBy !== lock.lockedBy) { stayed++; continue; }
      // A lock the account already holds on its own records is newer: it stays, and the old row goes.
      if (!(await storage.getSchema(lock.keyPattern, lock.applyTo, account))) await storage.setSchema({ ...now, account });
      await storage.deleteSchema(lock.keyPattern, lock.applyTo);
      moved++;
    }
    if (moved) logger.info(`${moved} schema lock(s) that ordinary accounts set govern those accounts' own records now`);
    await claim.finish({ at: new Date().toISOString(), moved, stayed });
    return { moved, stayed };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
