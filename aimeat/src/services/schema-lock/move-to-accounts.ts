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
 *   A SHARED LOCK. Two accounts that installed the same package had one lock between them: the second
 *   install found the same structure already locked and left it as it was, unrecorded
 *   (package-component-collisions.ts isSameLock). When that lock moves to the first account, the second
 *   one's active cortex gets the same lock on its own account's records, so its records stay checked and
 *   the lock is still there to read (Jouni, 2026-12-25).
 *
 *   THE LIMIT. An account that holds the limit of locks or more after the move keeps its number as its own
 *   limit (limit.ts keepAccountLockCount), written as its locks arrive, so a run that stopped halfway and
 *   its next one record the same number.
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (services/once-only-step.ts), before the node serves. The
 *   new row is written before the old one goes, and a row that changed between the read and the write is
 *   left as it is. A failed run leaves no record, so the next start tries again.
 * @structure ACCOUNT_LOCKS_KEY · moveLocksToAccountsOnce(storage, config)
 * @usage await moveLocksToAccountsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.2.0 — 2026-12-25 — An account over the limit of locks after the move keeps its number (limit.ts).
 *   v1.1.0 — 2026-12-25 — keepSharedLock(): another account's cortex that shared a moved lock gets its own.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { CortexExtensionRecord, SchemaRecord, Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { lockHolderAccount } from '../csm/erased-lock-holders.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { isSameLock, schemaOfPart } from '../packages/compose/package-component-collisions.js';
import { lockAccountFor } from './account.js';
import { keepAccountLockCount } from './limit.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const ACCOUNT_LOCKS_KEY = 'migrations.schema-locks-to-accounts';

/**
 * @returns how many locks moved, how many stayed node-wide and how many cortexes of other accounts got a
 *   lock of their own, or null on a node that ran the step before
 */
export async function moveLocksToAccountsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ moved: number; stayed: number; shared: number } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, ACCOUNT_LOCKS_KEY);
  if (!claim) return null;
  try {
    let moved = 0, stayed = 0, shared = 0;
    let cortexes: CortexExtensionRecord[] | null = null;
    const given = accountLocks(storage, config.nodeId);
    for (const lock of await storage.listSchemas()) {
      const holder = lockHolderAccount(lock.lockedBy, config.nodeId);
      const account = holder ? lockAccountFor(lock.keyPattern, holder, false) : undefined;
      const owner = account ? await storage.getOwner(account) : null;
      const older = !!owner && Date.parse(owner.createdAt ?? '') <= Date.parse(lock.setAt);
      if (!account || !owner || isOperatorAccount(owner) || !older) { stayed++; continue; }
      const now = await storage.getSchema(lock.keyPattern, lock.applyTo);
      if (!now || now.lockedBy !== lock.lockedBy) { stayed++; continue; }
      cortexes ??= await storage.listCortexExtensions({ status: 'active', lean: true });
      shared += await keepSharedLock(storage, config.nodeId, now, account, cortexes, given);
      // A lock the account already holds on its own records is newer: it stays, and the old row goes.
      await given({ ...now, account });
      await storage.deleteSchema(lock.keyPattern, lock.applyTo);
      moved++;
    }
    if (moved) logger.info(`${moved} schema lock(s) that ordinary accounts set govern those accounts' own records now; ${shared} cortex(es) of other accounts that shared one hold their own`);
    await claim.finish({ at: new Date().toISOString(), moved, stayed, shared });
    return { moved, stayed, shared };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** Stores a lock on an account's own records unless it holds one there, and keeps the account's count. */
type GiveLock = (lock: SchemaRecord & { account: string }) => Promise<void>;

function accountLocks(storage: Storage, nodeId: string): GiveLock {
  const counts = new Map<string, number>();
  return async lock => {
    const { account } = lock;
    const before = counts.get(account) ?? (await storage.listAccountSchemas(account)).length;
    const holds = !!(await storage.getSchema(lock.keyPattern, lock.applyTo, account));
    const held = holds ? before : before + 1;
    // The number first: a run that stopped between the two finds the lock still node-wide and goes on.
    if (!holds || !counts.has(account)) await keepAccountLockCount(storage, nodeId, account, held);
    if (!holds) await storage.setSchema(lock);
    counts.set(account, held);
  };
}

/**
 * Give each other account whose active cortex carries the same structure on the same pattern a lock of its
 * own, and record it on that cortex, as an install today does. Called before the lock leaves the node-wide
 * rows, so a run that stopped halfway does the rest at the next start.
 * @returns how many cortexes got one
 */
async function keepSharedLock(
  storage: Storage, nodeId: string, lock: SchemaRecord, holder: string, cortexes: readonly CortexExtensionRecord[], give: GiveLock,
): Promise<number> {
  let kept = 0;
  for (const ext of cortexes) {
    const account = localAccountName(ext.installedBy);
    if (account === holder || ext.activationArtifacts.schemaKeys.includes(lock.keyPattern)) continue;
    const carries = (ext.components as unknown as Record<string, unknown>[]).some(c => c.type === 'schema' && c.key_pattern === lock.keyPattern
      && (c.apply_to === 'exact' ? 'exact' : 'prefix') === lock.applyTo && isSameLock(lock, schemaOfPart(c)));
    if (!carries || !(await storage.getOwner(account))) continue;
    await give({ ...lock, account, lockedBy: `${account}@${nodeId}` });
    ext.activationArtifacts = { ...ext.activationArtifacts, schemaKeys: [...ext.activationArtifacts.schemaKeys, lock.keyPattern] };
    await storage.updateCortexExtension(ext.name, { activationArtifacts: ext.activationArtifacts });
    kept++;
  }
  return kept;
}
