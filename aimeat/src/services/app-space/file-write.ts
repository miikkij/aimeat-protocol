/**
 * @file src/services/app-space/file-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last step of a file write into an app's own space, for the shared file write
 *   (stored-files/write.ts), which has made every other check: the quota asked again and the row
 *   written as one step (./write-lock.ts), so uploads at one moment share one limit. The write asked
 *   the quota earlier too, for a refusal before it did its other work; this answer is the one billed.
 *
 *   ONLY A FILE THE DATABASE KEEPS. A file bound for an object store, or replacing one there, moves
 *   bytes over the network, which no transaction may wait for: null, and the caller writes it on the
 *   earlier answer.
 * @structure createSpaceFile(deps, record)
 * @usage const stored = await createSpaceFile(deps, record); if (stored && !stored.ok) refuse;
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-4dedf8a1b9).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import { fileGoesToDatabase } from '../../storage/blob/file-store-wrap.js';
import { parseAppSpaceOwner } from '../../utils/app-id.js';
import { chargeOverage, checkStorageQuota } from '../quota.js';
import { withSpaceWriteLock } from './write-lock.js';

export async function createSpaceFile(
  deps: { storage: Storage; config: AimeatConfig }, record: StorageFileRecord,
): Promise<{ ok: true; file: StorageFileRecord; overageMorsels: number } | { ok: false; reason: string } | null> {
  const { storage, config } = deps;
  const space = parseAppSpaceOwner(record.ownerGaii);
  const app = space ? await storage.getAppIdentity(space.appId) : null;
  if (!app || !(await fileGoesToDatabase(storage, record))) return null;
  if ((await storage.getStorageFileMeta(record.ownerGaii, record.key))?.blobRef) return null;
  return withSpaceWriteLock(storage, app, async () => {
    const quota = await checkStorageQuota(config, storage, record.ownerGaii, record.size, record.storeChoice, record.mimeType, 0, record.key);
    if (!quota.allowed) return { ok: false as const, reason: quota.reason! };
    const file = await storage.createStorageFile(record);
    if (quota.overageMorsels > 0) await chargeOverage(storage, record.ownerGaii, quota.overageMorsels, 'storage_overage');
    return { ok: true as const, file, overageMorsels: quota.overageMorsels };
  });
}
