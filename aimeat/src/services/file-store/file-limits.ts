/**
 * @file src/services/file-store/file-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The largest file each place takes, asked by an upload (services/stored-files/write.ts) and
 *   by a move of a person's files (owner-file-store-actions.ts), so a move lets nothing in that an upload
 *   refuses. The database takes a file up to the per-file limit (quota.storage_max_file_size_mb). A store
 *   takes one up to the large-file limit (quota.storage_max_chunked_file_size_gb), since those bytes do
 *   not pass through the node.
 * @structure databaseFileMaxBytes(config) · directFileMaxBytes(config)
 * @usage if (size > directFileMaxBytes(config)) return tooLarge();
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial: directFileMaxBytes moved here from stored-files/write.ts, which imports
 *     this folder (security review, decision U3-14).
 */
import type { AimeatConfig } from '../../config.js';

/** The largest file the node's database keeps. */
export function databaseFileMaxBytes(config: AimeatConfig): number {
  return config.storageMaxFileSizeMb * 1024 * 1024;
}

/** The largest file a client may put straight in an object store: the large-file setting
 *  (quota.storage_max_chunked_file_size_gb), since the bytes never pass through the node. */
export function directFileMaxBytes(config: AimeatConfig): number {
  return config.storageMaxChunkedFileSizeGb * 1024 * 1024 * 1024;
}
