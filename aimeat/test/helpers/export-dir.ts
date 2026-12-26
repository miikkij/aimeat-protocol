/**
 * @file test/helpers/export-dir.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The folder a test node writes its data exports into: one per database.
 *
 *   WHY. Every test node has the same node id, and every one wrote into `data/exports` under the
 *   working directory. A node removes an export folder of its own id that no job in its database names
 *   (services/owner-export/runner.ts sweepExports, 30 seconds after the start and then hourly), so the
 *   node of one lane removed the folder another lane's export was being written into, and that export
 *   failed with `ENOENT … statfs`. The path is made from the database, so two nodes share a folder
 *   exactly when they share the jobs.
 * @structure exportDirOf(database) · removeExportDir(database)
 * @usage env.AIMEAT_EXPORT_DIR = exportDirOf(target.dbUrl || target.dbPath);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** `database` is the SQLite file (absolute) or the PostgreSQL URL. It is hashed: a URL holds a password. */
export function exportDirOf(database: string): string {
    return join(tmpdir(), 'aimeat-e2e-exports', createHash('sha256').update(database).digest('hex').slice(0, 20));
}

/** Remove what the exports of one database left, beside the emptying of that database. */
export function removeExportDir(database: string): void {
    rmSync(exportDirOf(database), { recursive: true, force: true });
}
