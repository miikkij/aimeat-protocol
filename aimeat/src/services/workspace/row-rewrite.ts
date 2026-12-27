/**
 * @file src/services/workspace/row-rewrite.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Rewrite a stored row in place: the same content with another address, writer tag or pseudonym,
 *   on the version that was read, also in the deleted-memory bin, and with what a person decided on its
 *   content risk marks kept. For an erasure, a departure and a move of files.
 * @structure rewriteRow(storage, rec, patch) · rewriteRowOnVersion(storage, rec, patchOf, changed) ·
 *   rewriteBinnedRow(storage, rec, patchOf, changed) · keepDecisions(deps, changed, last)
 * @usage if (await rewriteRowOnVersion(storage, rec, cur => ({ value: next(cur) }), changed)) n++;
 *   await keepDecisions({ storage, config }, changed, true);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved out of operations/place-files.ts unchanged, because services outside this folder
 *     import its root and never its operations.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { keepDecisionOverNodeWrite, type NodeWrite } from '../content/risk-node-write.js';
import { CAS_ATTEMPTS } from '../record-cas.js';

type Deps = { storage: Storage; config: AimeatConfig };

/**
 * Rewrite a row in place: the same content with another writer tag, another address or a pseudonym
 * in an identity field. setMemory archives the value it replaces when the key is trackable; that
 * entry is not an earlier version of the content (and at an erasure it would keep the name), so it
 * is taken out again.
 */
export async function rewriteRow(storage: Storage, rec: MemoryRecord, patch: { value?: unknown; tags?: string[] }): Promise<void> {
  await storage.setMemory({ ...rec, ...patch });
  if (rec.trackable) await storage.deleteMemoryHistoryVersion(rec.ownerGaii, rec.key, rec.version);
}

/**
 * rewriteRow on the version the row was read at. `patchOf` makes the change from the row as it is
 * (null: nothing to change); when another write lands between the read and this write, the row is
 * read again and `patchOf` runs on it, so that write is kept and the change is made on top of it.
 * keepPlaceFiles reads every record before it moves the files, which can take a while, and wrote the
 * value it had read back over a member's edit made meanwhile (coherence review 2026-12-13, C6).
 * Answers whether the row was rewritten; false when it is gone, needs no change, or other writes
 * came first every time. A value that changed is put into `changed`, for keepDecisions.
 */
export async function rewriteRowOnVersion(
  storage: Storage, rec: MemoryRecord, patchOf: (cur: MemoryRecord) => { value?: unknown; tags?: string[] } | null, changed: NodeWrite[],
): Promise<boolean> {
  let cur: MemoryRecord | null = rec;
  for (let attempt = 0; attempt < CAS_ATTEMPTS && cur; attempt++) {
    const patch = patchOf(cur);
    if (!patch) return false;
    if (await storage.setMemoryIfVersion({ ...cur, ...patch }, cur.version)) {
      if (cur.trackable) await storage.deleteMemoryHistoryVersion(cur.ownerGaii, cur.key, cur.version);
      if ('value' in patch && JSON.stringify(patch.value) !== JSON.stringify(cur.value)) {
        changed.push({ subject: { kind: 'memory', owner: cur.ownerGaii, key: cur.key }, before: cur.value, after: patch.value });
      }
      return true;
    }
    cur = await storage.getMemory(rec.ownerGaii, rec.key);
  }
  if (cur) logger.warn('place-files: other writes overtook every rewrite of a record; its addresses were left as they are', { key: rec.key });
  return false;
}

/**
 * rewriteRowOnVersion for a record in the deleted-memory bin: it stays there, deleted when and by whom it
 * was. One that was restored between the read and this write is rewritten as the live record it is again.
 */
export async function rewriteBinnedRow(
  storage: Storage, rec: MemoryRecord, patchOf: (cur: MemoryRecord) => { value?: unknown; tags?: string[] } | null, changed: NodeWrite[],
): Promise<boolean> {
  const patch = patchOf(rec);
  if (!patch) return false;
  if (await storage.rewriteBinnedMemory({ ...rec, ...patch })) return true;
  const live = await storage.getMemory(rec.ownerGaii, rec.key);
  return live ? rewriteRowOnVersion(storage, live, patchOf, changed) : false;
}

/** How many changed values wait in memory before their content risk decisions are taken along. */
const DECISIONS_PAGE = 50;

/**
 * An address or an identity field changed in these rows and no words did: what a person decided on
 * their content risk marks stays (services/content/risk-node-write.ts). One write per page of rows;
 * `last` for what is left.
 */
export async function keepDecisions(deps: Deps, changed: NodeWrite[], last = false): Promise<void> {
  if (changed.length && (last || changed.length >= DECISIONS_PAGE)) await keepDecisionOverNodeWrite(deps, changed.splice(0));
}
