/**
 * @file used-bytes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the stored files of one identity use of its storage quota.
 * @structure getStorageTotalBytes · totalFileBytes · countedFileBytes
 * @usage import { getStorageTotalBytes } from '../file-store/used-bytes.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from quota/quota.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage, StorageFileRecord } from '../../storage/interface.js';

/** Calculate total storage file size for an agent (sum of file.size). A file kept in the storage its
 *  owner connected (`owner:` reference) is kept at their expense and is not counted. */
export async function getStorageTotalBytes(storage: Storage, gaii: string): Promise<number> {
    return totalFileBytes(await storage.listStorageFiles(gaii));
}

export const totalFileBytes = (files: Array<Pick<StorageFileRecord, 'size' | 'blobRef'>>): number =>
    files.reduce((total, f) => total + countedFileBytes(f), 0);

/** What one stored file uses of its owner's storage quota: its size, or nothing for no file and for
 *  one kept in the storage its owner connected. */
export function countedFileBytes(file: Pick<StorageFileRecord, 'size' | 'blobRef'> | null | undefined): number {
    return !file || file.blobRef?.startsWith('owner:') ? 0 : file.size;
}
