/**
 * @file src/services/place/lock-room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How much room schema locks have, and the refusal of a change that would go over it.
 *
 *   THREE SETTINGS (config/structure-locks.ts). One lock has a largest size (structureLockMaxKb). The locks
 *   on the keys of one organism, its workspaces' included, have a largest number
 *   (structureLocksMaxPerOrganism). The locks of one account on its own records, and separately those of one
 *   organism, have a largest size together (structureLocksQuotaMb). How many locks one account holds is
 *   services/schema-lock/limit.ts.
 *
 *   WHY AN ORGANISM. A lock on an organism's keys is node-wide, and each memory write of the node chooses
 *   its lock out of all of those. An account's own locks were limited; an organism's were not, neither in
 *   number nor in size.
 *
 *   A LOCK THAT IS THERE KEEPS WORKING: a limit refuses only a change that goes over it and makes that
 *   number larger (storage/schema-lock-size.ts lockLimitHit). The store counts in the same step as it
 *   writes, on both backends.
 *
 *   A CORTEX OR A PACKAGE brings its locks in a manifest, which has a size limit of its own
 *   (cortexMaxLibSizeKb). One of its locks may be as large as the larger of the two, so a cortex that is
 *   installed today can be installed again.
 *
 *   In this folder because services/schema-lock and services/workspace both store such locks.
 * @structure LockLimitRefusal · LockRoom · lockRoom(config, from?) · organismOfKey(pattern) ·
 *   lockRoomRefusal(hit, room, whose) · organismLockRefusal(storage, room, organismId, adds, leaves?) ·
 *   storeOrganismLocks(storage, config, organismId, records) · locksOfOrganisms(storage)
 * @usage
 *   const full = await storeOrganismLocks(storage, config, orgId, locks);
 *   if (full) throw new WorkspaceMetaError(full.code, full.message, full.details);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef).
 */
import type { AimeatConfig } from '../../config.js';
import type { SchemaLockHead, SchemaRecord, Storage } from '../../storage/interface.js';
import { lockLimitHit, lockRowKey, type HeldLock, type LockLimitHit, type LockLimits } from '../../storage/schema-lock-size.js';

export interface LockLimitRefusal {
  status: 413; code: 'QUOTA_EXCEEDED'; message: string;
  /** `setting` names the operator's setting, where the limit is one. */
  details: { limit: number; setting?: string };
}

export type LockRoomConfig = Pick<AimeatConfig,
  'structureLockMaxKb' | 'structureLocksMaxPerOrganism' | 'structureLocksQuotaMb' | 'cortexMaxLibSizeKb'>;

/** The limits of this node. `locks` is an organism's number; an account's is accountLockMax. */
export interface LockRoom extends LockLimits {
  locks: number; totalBytes: number; lockBytes: number;
  /** The setting `lockBytes` comes from. */
  lockSetting: string;
}

/** The room of this node. `from` 'library': the locks come from a cortex or a package. */
export function lockRoom(config: LockRoomConfig, from: 'caller' | 'library' = 'caller'): LockRoom {
  const byManifest = from === 'library' && config.cortexMaxLibSizeKb > config.structureLockMaxKb;
  return {
    locks: config.structureLocksMaxPerOrganism,
    totalBytes: config.structureLocksQuotaMb * 1024 * 1024,
    lockBytes: (byManifest ? config.cortexMaxLibSizeKb : config.structureLockMaxKb) * 1024,
    lockSetting: byManifest ? 'cortex.max_lib_size_kb' : 'quota.structure_lock_max_kb',
  };
}

/** The organism whose keys a pattern names, or null. The store counts by the same two forms. */
export const organismOfKey = (keyPattern: string): string | null => /^organism\.([^.*]+)(?:\.|$)/.exec(keyPattern)?.[1] ?? null;

const ASK = 'or ask whoever runs this node to raise the setting.';

/** The answer at one of the limits of `room`. `whose`: whose locks were counted. */
export function lockRoomRefusal(hit: LockLimitHit, room: LockRoom, whose: 'account' | 'organism'): LockLimitRefusal {
  const full = (limit: number, setting: string, message: string): LockLimitRefusal =>
    ({ status: 413, code: 'QUOTA_EXCEEDED', message, details: { limit, setting } });
  if (hit === 'lockBytes') {
    return full(room.lockBytes, room.lockSetting,
      `One structure lock can be ${room.lockBytes / 1024} kB on this node (${room.lockSetting}), and this one is larger. Shorten the texts in its schema, or lock fewer fields, ${ASK}`);
  }
  if (hit === 'locks') {
    return full(room.locks, 'quota.structure_locks_max_per_organism',
      `One organism, with its workspaces, can hold ${room.locks} structure locks on this node (quota.structure_locks_max_per_organism), and this would take it over that. Remove some you no longer need, ${ASK}`);
  }
  return full(room.totalBytes, 'quota.structure_locks_quota_mb',
    `The structure locks of one ${whose} can take ${room.totalBytes / 1024 / 1024} MB together on this node (quota.structure_locks_quota_mb), and this would take them over that. Remove some you no longer need, ${ASK}`);
}

/**
 * The limit that `adds` would go over beside the locks on one organism's keys, once the rows in `leaves`
 * (lockRowKey) are gone, or null. Reads only: for a caller that writes something else before the locks.
 */
export async function organismLockRefusal(
  storage: Storage, room: LockRoom, organismId: string, adds: readonly HeldLock[], leaves: ReadonlySet<string> = new Set(),
): Promise<LockLimitRefusal | null> {
  if (adds.length === 0) return null;
  const root = `organism.${organismId}`;
  const held = (await storage.listSchemas(root, { heads: true }))
    .filter(l => l.keyPattern === root || l.keyPattern.startsWith(`${root}.`))
    .map(l => ({ row: lockRowKey(l), bytes: l.bytes ?? 0 })).filter(h => !leaves.has(h.row));
  const hit = lockLimitHit(held, adds, room);
  return hit && lockRoomRefusal(hit, room, 'organism');
}

/** An organism whose locks come to this many bytes is read in one query, a larger one lock by lock. */
const READ_AT_ONCE = 1024 * 1024;

/**
 * Every lock below an organism's keys, with its schema, one organism at a time: for a step that looks at
 * them all, which would otherwise hold the schemas of a whole node in memory together.
 */
export async function* locksOfOrganisms(storage: Storage): AsyncGenerator<SchemaRecord> {
  const organisms = new Map<string, SchemaLockHead[]>();
  for (const head of await storage.listSchemas('organism.', { heads: true })) {
    const id = organismOfKey(head.keyPattern);
    if (!id || head.keyPattern === `organism.${id}`) continue;
    const heads = organisms.get(id);
    if (heads) heads.push(head); else organisms.set(id, [head]);
  }
  for (const [id, heads] of organisms) {
    if (heads.reduce((sum, h) => sum + (h.bytes ?? 0), 0) <= READ_AT_ONCE) { yield* await storage.listSchemas(`organism.${id}.`); continue; }
    for (const head of heads) {
      const lock = await storage.getSchema(head.keyPattern, head.applyTo);
      if (lock) yield lock;
    }
  }
}

/**
 * Store locks on the keys of one organism, all or none, or answer the limit they would go over. A caller
 * inside a transaction throws on a refusal, so what it wrote before goes too.
 */
export async function storeOrganismLocks(
  storage: Storage, config: LockRoomConfig, organismId: string, records: readonly SchemaRecord[],
): Promise<LockLimitRefusal | null> {
  const room = lockRoom(config);
  const hit = await storage.setOrganismSchemas(organismId, records, room);
  return hit && lockRoomRefusal(hit, room, 'organism');
}
