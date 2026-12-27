/**
 * @file src/services/node-backup/create.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Makes a backup of the whole node: the settings, the key file, the whole database and the
 *   files of the node's own file stores, in one file. The node goes on running meanwhile.
 *
 *   The file gets its name only when it is whole, and it is read through once from its start to its end
 *   before that: a backup nobody ever read is a hope.
 * @structure BackupPhase · BackupSummary · createBackup · verifyBackup
 * @usage const made = await createBackup(config, { path, password, envFile, onProgress });
 * @version-history
 *   v1.1.0 — 2026-12-25 — A backup names the earlier restores behind its data (history.ts).
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { createWriteStream, renameSync, rmSync, statSync } from 'node:fs';
import type { AimeatConfig } from '../../config.js';
import { writePgBackup } from '../../storage/backup/pg-backup.js';
import { writeSqliteBackup } from '../../storage/backup/sqlite-backup.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { PRIVATE_FILE_MODE } from '../../utils/private-file.js';
import { BACKUP_FORMAT, createBackupWriter, deriveBackupKey, newKdf, openBackup, type BackupHeader } from './container.js';
import { captureKeyFile, captureSettings } from './internal/settings.js';
import { nodeStoresRecord, writeFiles } from './files.js';
import { backupDir, originMark } from './folder.js';
import { readRestores } from './internal/history.js';

export type BackupPhase = 'database' | 'files' | 'checking';

/** What a backup holds, from its last entry. */
export interface BackupSummary {
  tables: number;
  rows: number;
  /** Files copied from the node's own file stores. Files kept in the database are in its rows. */
  files: number;
  file_bytes: number;
  /** Files a row names whose bytes were already gone from their store. */
  missing_files: string[];
  /** Database objects somebody added by hand that a backup does not hold (views, partitioned tables). */
  left_out: string[];
}

export interface CreateOptions {
  path: string;
  password?: string;
  /** The .env the node reads, or null when it reads none. */
  envFile: string | null;
  env?: Record<string, string | undefined>;
  onProgress?: (p: { phase: BackupPhase; done: number; of: number }) => void;
}

/** A disk that is full is the failure an operator can do something about, so it is said in words. */
function inWords(err: unknown): Error {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === 'ENOSPC') return new Error('The disk is full. Free some space, or set another folder for the backups (AIMEAT_BACKUP_DIR), then make the backup again.', { cause: err });
  return err instanceof Error ? err : new Error(String(err));
}

/** Read a backup from its start to its end. Throws a BackupFileError when it is not whole; answers what it holds. */
export async function verifyBackup(path: string, key?: Buffer): Promise<BackupSummary & { digest?: string; origin?: string }> {
  let summary: BackupSummary | null = null;
  for await (const f of openBackup(path, key)) if (f.kind === 'entry' && f.value.t === 'end') summary = f.value as unknown as BackupSummary;
  if (!summary) throw new Error('unreachable: openBackup throws when the end is missing');
  return summary;
}

export async function createBackup(config: AimeatConfig, opts: CreateOptions): Promise<{ header: BackupHeader; summary: BackupSummary; size: number }> {
  if (config.storageProvider === 'memory') throw new Error('This server keeps its data in memory only, so there is nothing to back up. Set AIMEAT_STORAGE to sqlite or postgres-kysely.');
  const kdf = opts.password ? newKdf() : undefined;
  const key = kdf ? await deriveBackupKey(opts.password!, kdf) : undefined;
  const header: BackupHeader = {
    format: BACKUP_FORMAT, node_id: config.nodeId, version: getSoftwareVersion(), created_at: new Date().toISOString(),
    storage: config.storageProvider, ...(kdf ? { encrypted: kdf } : {}),
  };
  const part = `${opts.path}.part`;
  const progress = opts.onProgress ?? (() => { /* nobody watches */ });
  const out = createWriteStream(part, { mode: PRIVATE_FILE_MODE });
  const w = createBackupWriter(out, header, key);
  try {
    await w.entry({
      t: 'node', settings: captureSettings(config, opts.env ?? process.env, opts.envFile), key_file: captureKeyFile(config),
      made_at: header.created_at, restores: readRestores(config),
    });
    const step = (p: { tables_done: number; tables: number }) => progress({ phase: 'database', done: p.tables_done, of: p.tables });
    const at = nodeStoresRecord(config.nodeId);
    const counts = config.storageProvider === 'sqlite'
      ? await writeSqliteBackup(config.sqlitePath, backupDir(config), at, w, step)
      : await writePgBackup(config.dbUrl ?? '', at, w, step);
    const files = await writeFiles(config, counts, w, (done, of) => progress({ phase: 'files', done, of }));
    const summary: BackupSummary = {
      tables: counts.tables, rows: counts.rows, files: files.files, file_bytes: files.bytes, missing_files: files.missing, left_out: counts.left_out,
    };
    await w.end({ ...summary }, digest => ({ origin: originMark(config, digest) }));
    progress({ phase: 'checking', done: 0, of: 1 });
    await verifyBackup(part, key);
    renameSync(part, opts.path);
    return { header, summary, size: statSync(opts.path).size };
  } catch (err) {
    w.abort(err as Error);
    // The stream lets go of the file before Windows allows its removal.
    await new Promise<void>(done => { if (out.closed) done(); else out.once('close', () => done()); });
    rmSync(part, { force: true });
    throw inWords(err);
  }
}
