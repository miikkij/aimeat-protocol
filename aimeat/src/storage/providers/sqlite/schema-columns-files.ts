/**
 * @file sqlite/schema-columns-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The storage_files columns added after the table, for existing SQLite databases: the
 *   UTF-8 verdict, the AI-provenance record and the object reference of a file whose bytes live in an
 *   S3 or Azure Blob store, and the row's version. Called by initializeSchema where the provenance column was always added.
 * @structure applyFileColumns
 * @usage applyFileColumns(safeAddColumn, sql => db.exec(sql));
 * @version-history
 *   2027-01-02 — storage_files.writtenByApp (mirrors Postgres 0212), and the metadata index holds it under
 *     a new name, because CREATE INDEX IF NOT EXISTS keeps the columns of the one that is there.
 *   v1.2.0 — 2026-12-23 — idx_storage_files_meta: the facts of files are read without their bytes.
 *   v1.1.0 — 2026-11-08 — storage_files.rowVersion (mirrors Postgres 0128; secaudit2026nov08b round 15b,
 *     file-store/relocate-from-store-rewrites-stale-row).
 *   v1.0.0 — 2026-10-29 — utf8Verified and aiProvenanceId (with its index) moved out of schema.ts
 *     unchanged (max-file-lines), plus storage_files.blobRef and its index (mirrors Postgres 0121;
 *     wish-tiedostot-azure-blob-storageen-tai-aws-s3-een-noden-yhteinen).
 */
import type { SafeAddColumn } from './schema-columns-scheduler.js';

export function applyFileColumns(safeAddColumn: SafeAddColumn, exec: (sql: string) => void): void {
  // TARGET-063: does the whole file decode as UTF-8? Settled on write, so a byte-range or HEAD
  // response can name the charset without loading the file. No DEFAULT: NULL means "not
  // established", which is a different thing from "not UTF-8" and is read as such.
  safeAddColumn('storage_files', 'utf8Verified', 'INTEGER');
  // A stored file's AI-provenance record, and the index PUBLICLY_LINKED reads. Mirrors Postgres 0096.
  safeAddColumn('storage_files', 'aiProvenanceId', 'TEXT');
  exec('CREATE INDEX IF NOT EXISTS idx_storage_files_ai_provenance ON storage_files(aiProvenanceId) WHERE aiProvenanceId IS NOT NULL;');
  // Where the bytes are when the row does not hold them: "<storeId>|<objectKey>", NULL for a file
  // whose bytes are in `data`. The index serves the orphan sweep. Mirrors Postgres 0121.
  safeAddColumn('storage_files', 'blobRef', 'TEXT');
  exec('CREATE INDEX IF NOT EXISTS idx_storage_files_blob_ref ON storage_files(blobRef) WHERE blobRef IS NOT NULL;');
  // The row's version: a random token every write of the row replaces, NULL until the first write
  // after this column was added. A move of the bytes writes only while it is unchanged. Mirrors Postgres 0128.
  safeAddColumn('storage_files', 'rowVersion', 'TEXT');
  // The app whose grant wrote the bytes, by its stable id; NULL for a write no app made. Mirrors Postgres 0212.
  safeAddColumn('storage_files', 'writtenByApp', 'TEXT');
  // Every fact about a file, without its bytes. SQLite reaches a column after `data` only by reading
  // each page of the bytes before it, so a list of an owner's files read all of them, and every write
  // makes that list for the quota check: 580 ms a write at 1,788 files (526 MB), 4 ms from this index.
  // The columns are META_COLUMNS of methods/files.ts; test/unit/sqlite-file-listing-plans.test.ts
  // fails when one is missing here. PostgreSQL keeps the bytes outside the row and needs none.
  exec('DROP INDEX IF EXISTS idx_storage_files_meta;');
  exec(`CREATE INDEX IF NOT EXISTS idx_storage_files_meta_app ON storage_files(ownerGaii, key, visibility, mimeType,
    size, tags, groupId, workspaceRef, federate, utf8Verified, aiProvenanceId, blobRef, rowVersion, writtenByApp, createdAt);`);
}
