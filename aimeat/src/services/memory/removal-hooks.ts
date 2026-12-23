/**
 * @file src/services/memory/removal-hooks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is told that a memory record was removed or put back from the bin, after the fact:
 *   the same as stored-files/hooks.ts is for files. The content class pipeline listens, because what it
 *   read from a record (its description, extracted values, fingerprint, kept text) must not outlive it.
 *   What a person decided on its risk marks goes into the bin with it (content/risk-bin.ts).
 *
 *   Set at boot and not imported: the pipeline writes its own records through the memory service, so a
 *   static import would close an import cycle. A write is told on the event bus (onMemoryWrittenEvent).
 *   A removal that does not come here (a record whose time ended) is found by the daily run
 *   (content/leftovers.ts pruneFactsOfGoneItems).
 * @structure MemoryRecordHook · setMemoryRemovalHooks · memoryRemoved · memoryRestored
 * @usage memoryRemoved({ storage, config }, ownerGaii, key);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41, F-d52d69b5cf).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A function told about one record after the fact. It returns at once and never throws. */
export type MemoryRecordHook = (deps: Deps, ownerGaii: string, key: string) => void;

const hooks: { afterRemove?: MemoryRecordHook; afterRestore?: MemoryRecordHook } = {};

/** Set the hooks the delete and the restore call. Called once at boot. */
export function setMemoryRemovalHooks(next: { afterRemove?: MemoryRecordHook; afterRestore?: MemoryRecordHook }): void {
  hooks.afterRemove = next.afterRemove;
  hooks.afterRestore = next.afterRestore;
}

function tell(hook: MemoryRecordHook | undefined, deps: Deps, ownerGaii: string, key: string): void {
  try { hook?.(deps, ownerGaii, key); } catch (err) { logger.warn('memory removal hooks: a hook threw; the change stands', { key, error: String(err) }); }
}

/** A record is gone from its namespace (into the bin, or for good). */
export function memoryRemoved(deps: Deps, ownerGaii: string, key: string): void { tell(hooks.afterRemove, deps, ownerGaii, key); }

/** A record came back from the bin. */
export function memoryRestored(deps: Deps, ownerGaii: string, key: string): void { tell(hooks.afterRestore, deps, ownerGaii, key); }
