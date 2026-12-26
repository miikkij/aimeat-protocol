/**
 * @file src/storage/providers/postgres-kysely/stored-file-size.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a "StorageFile" row holds the size of its file. The one place that knows it is in two
 *   columns; every read, sum and write of a file's size on PostgreSQL uses this.
 *
 *   "size" is an INTEGER, and a file whose bytes are in an object store can be larger than that holds.
 *   Migration 0204 added "sizeBytes" (BIGINT) beside it. A write fills both, "size" held at INT4_MAX.
 *
 *   A READ TAKES "sizeBytes" ONLY WHILE "size" IS AT INT4_MAX. The previous release writes "size" alone,
 *   and during a deploy it writes to the same rows: a small file it stores over a large one leaves the
 *   old "sizeBytes" behind, and "size" then has the true value.
 *
 *   THE CONTRACTION, one release after the first that has this file: fill "sizeBytes" from "size" where
 *   "size" is below INT4_MAX, read "sizeBytes" alone, and keep writing "size". A release later, drop
 *   "size" in a migration with a `-- contract:` line.
 * @structure STORED_FILE_SIZE · storedFileSize()
 * @usage
 *   sql<string>`coalesce(sum(${sql.raw(STORED_FILE_SIZE)}), 0)`
 *   .set({ ...storedFileSize(file.size) })
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (migration 0204).
 */
import { INT4_MAX } from './helpers.js';

/**
 * The size of a file, as SQL over one "StorageFile" row: a BIGINT, which the driver answers as a
 * string, and a sum of it as well, so the reader turns it into a number.
 */
export const STORED_FILE_SIZE = `(CASE WHEN "size" = ${INT4_MAX} THEN coalesce("sizeBytes", "size") ELSE "size" END)`;

/** Both columns for a file of `size` bytes. */
export const storedFileSize = (size: number): { size: number; sizeBytes: number } =>
  ({ size: Math.min(size, INT4_MAX), sizeBytes: size });
