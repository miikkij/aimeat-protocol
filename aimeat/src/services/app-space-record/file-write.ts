/**
 * @file src/services/app-space-record/file-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last step of a file write into an app's own space, for the shared file write
 *   (stored-files/write.ts), which has made every other check: the quota asked again and the row
 *   written as one step (./write-lock.ts), so uploads at one moment share one limit. The write asked
 *   the quota earlier too, for a refusal before it did its other work; this answer is the one that holds.
 *
 *   ONLY A FILE THE DATABASE KEEPS. A file bound for an object store, or replacing one there, moves
 *   bytes over the network, which no transaction may wait for: null, and the caller writes it on the
 *   earlier answer.
 * @structure staysInDatabase(storage, record) · createSpaceFile(deps, record, write)
 * @usage const stored = await createSpaceFile(deps, record, write); if (stored && !stored.ok) refuse;
 * @version-history
 *   2026-12-30 — The row write is the caller's (`write`), so it is made while the file's accounts stand.
 *   2026-12-22 — staysInDatabase, asked for a person's file too (stored-files/write.ts).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-4dedf8a1b9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import { fileGoesToDatabase } from '../../storage/blob/file-store-wrap.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { checkStorageQuota } from '../quota/quota.js';
import { withSpaceWriteLock } from './write-lock.js';

/** Whether storing this file touches the database only: its bytes stay there, and so did the ones it replaces. */
export async function staysInDatabase(storage: Storage, record: StorageFileRecord): Promise<boolean> {
  return await fileGoesToDatabase(storage, record) && !(await storage.getStorageFileMeta(record.ownerGaii, record.key))?.blobRef;
}

/** `write` stores the row and may answer null, when the file it replaces is gone (stored-files/write.ts). */
export async function createSpaceFile<T extends StorageFileRecord | null>(
  deps: { storage: Storage; config: AimeatConfig }, record: StorageFileRecord, write: () => Promise<T>,
): Promise<{ ok: true; file: T } | { ok: false; reason: string } | null> {
  const { storage, config } = deps;
  const space = parseAppSpaceOwner(record.ownerGaii);
  const app = space ? await storage.getAppIdentity(space.appId) : null;
  if (!app || !(await staysInDatabase(storage, record))) return null;
  return withSpaceWriteLock(storage, app, async () => {
    const quota = await checkStorageQuota(config, storage, record.ownerGaii, record.size, record.storeChoice, record.mimeType, 0, record.key);
    if (!quota.allowed) return { ok: false as const, reason: quota.reason! };
    return { ok: true as const, file: await write() };
  });
}
