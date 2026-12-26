/**
 * @file src/services/component/internal/cortex-part-locks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The structure locks a package's cortex part sets when it is registered: which place each
 *   goes to (services/schema-lock/place.ts), and storing all of them or none inside the account's limit.
 *   Taken out of registrar.ts, which was at its line limit.
 * @structure storeCortexPartLocks()
 * @usage
 *   const keys = await storeCortexPartLocks(storage, config.nodeId, accounts, { components, owner, ownerGaii, isOperator, stays, now });
 *   if (!keys) return refusal;   // no room in the account
 * @version-history
 *   v1.2.0 — 2026-12-26 — `room`, the limits of the size of the locks (security review portion 72, F-8b85baf2ef).
 *   v1.0.1 — 2026-12-25 — The limit is the account's own number where it held more before (accountLockMax).
 *   v1.1.0 — 2026-12-25 — No lock for an account erased while the install runs (security review portion 59).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AccountsNow } from '../../account/late-write.js';
import { isOwnersLock, schemaOfPart } from '../../packages/compose/package-component-collisions.js';
import type { LockRoom } from '../../place/lock-room.js';
import { accountLockMax } from '../../schema-lock/limit.js';
import { lockPlace, storeLocks } from '../../schema-lock/place.js';

/**
 * The key patterns locked, for the uninstall to remove, or null when the account has no room and nothing was
 * stored. `accounts` is the installing account, read when the install started: AccountGoneError when it was
 * erased meanwhile. `room` (services/place/lock-room.ts) limits the size of the locks and how many an
 * organism's keys hold: SchemaLockLimitError when one is full.
 */
export async function storeCortexPartLocks(
  storage: Storage, nodeId: string, accounts: AccountsNow,
  part: { components: Record<string, unknown>[]; owner: string; ownerGaii: string; isOperator: boolean; stays?: ReadonlySet<string>; now: string; room?: LockRoom },
): Promise<string[] | null> {
  const { owner, ownerGaii, isOperator, stays, now } = part;
  const room = isOperator ? undefined : part.room;
  const rows: Parameters<typeof storeLocks>[1][number][] = [];
  for (const comp of part.components) {
    if (comp.type !== 'schema' || !comp.key_pattern) continue;
    const keyPattern = comp.key_pattern as string;
    const applyTo = comp.apply_to === 'exact' ? 'exact' : 'prefix';
    // Another holder's node-wide lock reaching here is the same structure (componentCollision
    // refused any other): shared, so it is left as it is and not recorded for this uninstall to remove.
    const held = await storage.getSchema(keyPattern, applyTo);
    if (held && !isOwnersLock(held.lockedBy, owner, ownerGaii)) continue;
    rows.push({
      place: await lockPlace(storage, nodeId, { keyPattern, applyTo, owner, isOperator, stays }),
      record: {
        keyPattern, applyTo, schemaJson: schemaOfPart(comp) as Record<string, unknown>, schemaMode: 'strict',
        lockedBy: ownerGaii, setAt: now, updatedAt: now,
      },
    });
  }
  // No catch: a failure here is storage failing, and the registration has to say so instead of
  // reporting a cortex whose structure lock was never set.
  const max = isOperator || rows.length === 0 ? null : await accountLockMax(storage, nodeId, owner);
  return await storeLocks(storage, rows, max, accounts, room) ? rows.map(r => r.record.keyPattern) : null;
}
