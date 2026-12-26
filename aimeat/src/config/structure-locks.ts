/**
 * @file src/config/structure-locks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's settings for the room of schema locks (services/place/lock-room.ts). A
 *   stored lock over a new limit keeps working: only a change that goes over the limit is refused.
 * @structure StructureLockConfig · structureLockDefaults()
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef).
 */

export interface StructureLockConfig {
  /** The largest single lock, its schema and semantic context, in kB (`quota.structure_lock_max_kb`, 256). */
  structureLockMaxKb: number;
  /** How many locks one organism holds, its workspaces included (`quota.structure_locks_max_per_organism`, 20000). */
  structureLocksMaxPerOrganism: number;
  /**
   * How many MB the locks of one account take together, and separately those of one organism
   * (`quota.structure_locks_quota_mb`, 50).
   */
  structureLocksQuotaMb: number;
}

/** A text that is no number falls back to the default: as NaN it would mean no limit at all. */
const whole = (text: string | undefined, fallback: number): number => Math.max(1, parseInt(text ?? '', 10) || fallback);

/** An ordinary schema takes a few kB, so each default holds many times what one party uses. */
export function structureLockDefaults(): StructureLockConfig {
  return {
    structureLockMaxKb: whole(process.env.AIMEAT_STRUCTURE_LOCK_MAX_KB, 256),
    structureLocksMaxPerOrganism: whole(process.env.AIMEAT_STRUCTURE_LOCKS_MAX_PER_ORGANISM, 20000),
    structureLocksQuotaMb: whole(process.env.AIMEAT_STRUCTURE_LOCKS_QUOTA_MB, 50),
  };
}
