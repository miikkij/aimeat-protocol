/**
 * @file src/services/workspace/internal/space-locks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Store the structure locks of a workspace that is there, under the identity that holds the
 *   workspace now. A lock written with the holder read at the start of the request could name the next
 *   account of an erased creator's name, which could then change or remove the structure of the workspace
 *   (services/workspace/holder-write.ts has the rule for every record of a workspace).
 * @structure storeSpaceLocks(deps, at, schemas, holderOf, opts?)
 * @usage
 *   const out = await storeSpaceLocks({ storage, config }, { orgId, ws }, schemas, reg => reg.record.ownerGaii);
 *   if (!out.stored) throw out.full ? … : new WorkspaceMetaError('WS_NOT_FOUND', 'Workspace not found');
 * @version-history
 *   v1.1.0 — 2026-12-26 — The locks answer to the room of the organism (services/place/lock-room.ts;
 *     security review portion 72, F-7e4aeccbbb).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59).
 */
import type { SchemaRecord, Storage } from '../../../storage/interface.js';
import { invalidateSchemaLockCache } from '../../../storage/schema-lock-cache.js';
import { writeAsHolder } from '../holder-write.js';
import { storeOrganismLocks, type LockLimitRefusal, type LockRoomConfig } from '../../place/lock-room.js';
import type { WorkspaceRegistration } from '../../place/meta-read.js';

/** `full`: the limit the locks would go over; null: the workspace was removed meanwhile. */
export type SpaceLocksStored = { stored: true } | { stored: false; full: LockLimitRefusal | null };

/**
 * Lock each namespace of `schemas` strict, all in one step or none. `holderOf` names the lock's holder from
 * the workspace's registration. `onlyNew` leaves a namespace that has a lock as it is.
 */
export async function storeSpaceLocks(
  deps: { storage: Storage; config: LockRoomConfig }, at: { orgId: string; ws: string }, schemas: Record<string, Record<string, unknown>>,
  holderOf: (registration: WorkspaceRegistration) => string, opts: { onlyNew?: boolean } = {},
): Promise<SpaceLocksStored> {
  const { storage, config } = deps;
  const root = `organism.${at.orgId}.w.${at.ws}`;
  const out = await writeAsHolder(storage, at, holderOf, async lockedBy => {
    const now = new Date().toISOString();
    const locks: SchemaRecord[] = [];
    for (const [ns, schemaJson] of Object.entries(schemas)) {
      const keyPattern = `${root}.${ns}`;
      if (opts.onlyNew && await storage.getSchema(keyPattern, 'prefix')) continue;
      locks.push({ keyPattern, applyTo: 'prefix', schemaJson, schemaMode: 'strict', lockedBy, setAt: now, updatedAt: now });
    }
    return storeOrganismLocks(storage, config, at.orgId, locks);
  });
  if (!out || out.value) return { stored: false, full: out?.value ?? null };
  // The storage dropped the cached locks before the commit, and a memory write in between cached the old ones again.
  invalidateSchemaLockCache();
  return { stored: true };
}
