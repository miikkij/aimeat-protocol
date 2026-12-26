/**
 * @file src/services/app-space/internal/copy-file.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One stored file copied into an app's own space, for the promote (./promote.ts, from the
 *   draft side) and the adopt tool (./adopt.ts, from the owner's storage). The bytes are read and
 *   written as a new object through the shared file write, never a shared `blobRef`: deleting either
 *   row would delete the object under the other. The copy keeps the source's AI provenance record,
 *   because the record is about these bytes.
 *
 *   WHAT IS THERE ALREADY IS COMPARED BY ITS BYTES, not by its size: a file of the same size with other
 *   content is copied over by a copy, and never taken for the copy by a release that deletes originals.
 * @structure sameStoredBytes(storage, a, b) · copyFileIntoSpace(deps, from, to, mayWrite)
 * @usage const out = await copyFileIntoSpace(deps, { owner, key, size }, { owner: live, key }, budget > 0);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial: the copy promote.ts and adopt.ts each wrote out (security review
 *     portion 30, F-7e783b814a and coherence remark 12).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { writeStorageFile } from '../../stored-files/write.js';

interface StoredAt { owner: string; key: string }

/** Whether two stored files hold the same bytes. False when either is missing. */
export async function sameStoredBytes(storage: Storage, a: StoredAt, b: StoredAt): Promise<boolean> {
  const one = await storage.getStorageFile(a.owner, a.key);
  if (!one) return false;
  const other = await storage.getStorageFile(b.owner, b.key);
  return !!other && Buffer.compare(Buffer.from(one.data), Buffer.from(other.data)) === 0;
}

export type FileCopy =
  | { done: 'same' | 'missing' | 'copied' }
  /** The file needs copying and `mayWrite` was false: nothing was written. */
  | { done: 'waiting' }
  | { done: 'refused'; code: string; message: string };

export async function copyFileIntoSpace(
  deps: { storage: Storage; config: AimeatConfig }, from: StoredAt & { size: number }, to: StoredAt, mayWrite: boolean,
): Promise<FileCopy> {
  const { storage } = deps;
  const there = await storage.getStorageFileMeta(to.owner, to.key);
  if (there && there.size === from.size && await sameStoredBytes(storage, from, to)) return { done: 'same' };
  if (!mayWrite) return { done: 'waiting' };
  const file = await storage.getStorageFile(from.owner, from.key);
  if (!file) return { done: 'missing' };
  const out = await writeStorageFile(deps, to.owner, {
    key: to.key, data: Buffer.from(file.data), mimeType: file.mimeType, visibility: 'private',
    ...(file.aiProvenanceId ? { aiProvenanceId: file.aiProvenanceId } : {}),
  });
  return out.ok ? { done: 'copied' } : { done: 'refused', code: out.code, message: out.message };
}
