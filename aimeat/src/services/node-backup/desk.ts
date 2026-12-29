/**
 * @file src/services/node-backup/desk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The backups of a running server: what there is, one job at a time, and the restore a
 *   person asks for. GET /v1/admin/backups and its writes (routes/admin/backups.ts) and the MCP tool
 *   aimeat_admin_backup (mcp/node-backup.ts) call these functions.
 *
 *   A RESTORE ON A RUNNING SERVER is asked here and done at the next start, before the database opens:
 *   the file is read to its end first, so what can stop the restore is said while the server still
 *   runs, and then the server restarts itself.
 *
 *   A FILE FROM ANOTHER SERVER. A backup holds database functions, settings and keys, so whoever puts
 *   one back decides what this server runs. A file this server made is known by its mark
 *   (folder.ts originMark) and is restored with the operator's confirmation alone. For any other file
 *   the server writes a one-time code into its own log, and the restore asks for it: a stolen sign-in
 *   does not read the log. A request from the server's own machine needs no code, and neither does the
 *   command line.
 *   ONE ACCOUNT is compared with a backup and restored by account-restore.ts, which takes the same turn:
 *   one job at a time reads or makes a backup.
 * @structure BackupsView · backupsView · startBackup · askRestore · DeskAnswer · runningJob · runJob · progressTold
 * @usage const out = startBackup(config, principal); if (!out.ok) refuse(out);
 * @version-history
 *   v1.1.0 — 2026-12-29 — The jobs of account-restore.ts run here too, one job at a time for all (consumer accounts phase 7).
 *   v1.0.3 — 2026-12-25 — What is wrong with a file is answered by container.ts backupFileAnswer.
 *   v1.0.2 — 2026-12-25 — A restore that waits for the restart names the file that was checked.
 *   v1.0.1 — 2026-12-25 — The page's view reads the backup folder and does not make it.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { envFileAtStart } from '../../config/env-file-at-start.js';
import { logger } from '../../utils/logger.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { emitChange } from '../event-bus.js';
import { canRestart, requestRestart } from '../node/lifecycle.js';
import { SetupCodeGate } from '../node/setup-code.js';
import { BackupFileError, backupFileAnswer, backupKeyFor, readBackupHeader } from './container.js';
import { createBackup, type BackupPhase } from './create.js';
import { waitingFiles } from './files.js';
import { backupDir, backupFileName, backupFolder, backupPath, clearLeftovers, listBackups, readPending, readRestoreNote, writePending, type RestoreNote, type StoredBackup } from './folder.js';
import { RestoreError, checkRestore, peekRestore } from './restore.js';

/** The live domain a page follows to see a job move and the list change. */
export const BACKUPS_DOMAIN = 'node-backups';

export interface BackupJob {
  /** account_check and account_restore read a backup for one account (account-restore.ts). */
  what: 'backup' | 'restore' | 'account_check' | 'account_restore';
  /** The account, for a job on one account. */
  owner?: string;
  /** The backup being made or read. */
  id: string;
  phase: BackupPhase;
  done: number;
  of: number;
  started_at: string;
}
export interface BackupProblem { what: 'backup' | 'restore'; id: string; code: string; message: string; at: string }

export interface BackupsView {
  node_id: string;
  version: string;
  storage: string;
  folder: string;
  backups: StoredBackup[];
  running: BackupJob | null;
  last_problem: BackupProblem | null;
  last_restore: RestoreNote | null;
  /** A restore waits for the next start of the server. */
  restore_waiting: boolean;
  /** Files of a restored backup that wait for their file store. */
  files_waiting: number;
  /** page: the page restores. command_line: several processes serve this node, so all of them are stopped first. */
  restore_with: 'page' | 'command_line';
}

export type DeskAnswer = { ok: true; id: string } | { ok: false; status: number; code: string; message: string };

// process-local: one job at a time in the process that has the folder on its disk.
let running: BackupJob | null = null;
// process-local: the last job's problem, until the next job starts.
let problem: BackupProblem | null = null;
// process-local: the code this process wrote into its own log for a file from another server.
const foreignGate = new SetupCodeGate();

const refuse = (status: number, code: string, message: string): DeskAnswer => ({ ok: false, status, code, message });
export const busy = () => refuse(409, 'BACKUP_RUNNING', 'The server is already making or reading a backup. Wait until it is done, then try again.');
const envFile = () => envFileAtStart()?.loaded ?? null;

export async function backupsView(config: AimeatConfig): Promise<BackupsView> {
  return {
    node_id: config.nodeId, version: getSoftwareVersion(), storage: config.storageProvider, folder: backupFolder(config),
    backups: await listBackups(config), running, last_problem: problem, last_restore: readRestoreNote(config),
    restore_waiting: readPending(config) !== null, files_waiting: waitingFiles(config),
    restore_with: config.nodeProcesses === 'multiple' ? 'command_line' : 'page',
  };
}

export const runningJob = (): BackupJob | null => running;

/** Where the running job is. A page needs no more than two steps a second. */
export function progressTold(): (p: Partial<Pick<BackupJob, 'phase' | 'done' | 'of'>>) => void {
  let told = 0;
  return (p) => {
    if (running) Object.assign(running, p);
    if (Date.now() - told > 500) { told = Date.now(); emitChange(BACKUPS_DOMAIN); }
  };
}

/** Runs a job of another file in the background, in the one turn there is. `work` keeps its own problem and never throws. The caller asked runningJob first. */
export function runJob(job: Pick<BackupJob, 'what' | 'id' | 'owner'>, work: () => Promise<void>): void {
  running = { ...job, phase: 'checking', done: 0, of: 1, started_at: new Date().toISOString() };
  emitChange(BACKUPS_DOMAIN);
  void work().finally(() => { running = null; emitChange(BACKUPS_DOMAIN); });
}

/** Runs one job in the background. Its end, good or bad, is on the view and on the live stream. */
function run(what: BackupProblem['what'], id: string, work: () => Promise<void>): void {
  running = { what, id, phase: what === 'backup' ? 'database' : 'checking', done: 0, of: 1, started_at: new Date().toISOString() };
  problem = null;
  emitChange(BACKUPS_DOMAIN);
  void work().catch((err: unknown) => {
    const code = err instanceof BackupFileError || err instanceof RestoreError || err instanceof CodeNeeded ? err.code : what === 'backup' ? 'BACKUP_FAILED' : 'RESTORE_FAILED';
    const message = err instanceof Error ? err.message : String(err);
    problem = { what, id, code, message, at: new Date().toISOString() };
    if (!(err instanceof CodeNeeded)) logger.error(`node backup: the ${what} was not done`, { backup: id, code, error: message });
  }).finally(() => { running = null; emitChange(BACKUPS_DOMAIN); });
}

/** Make a backup in the folder. Answers at once; the job goes on in the background. */
export function startBackup(config: AimeatConfig): DeskAnswer {
  if (running) return busy();
  if (config.storageProvider === 'memory') return refuse(409, 'NO_STORAGE', 'This server keeps its data in memory only, so there is nothing to back up. Set AIMEAT_STORAGE to sqlite or postgres-kysely.');
  const id = backupFileName('made', config.nodeId, new Date());
  const onProgress = progressTold();
  run('backup', id, async () => {
    clearLeftovers(config);
    const made = await createBackup(config, {
      path: join(backupDir(config), id), envFile: envFile(), onProgress,
    });
    logger.info('node backup: made', { backup: id, tables: made.summary.tables, rows: made.summary.rows, files: made.summary.files, size: made.size });
    if (made.summary.missing_files.length > 0) logger.warn('node backup: some files the database names were already gone from their store', { files: made.summary.missing_files.slice(0, 20), count: made.summary.missing_files.length });
    if (made.summary.left_out.length > 0) logger.warn('node backup: the database holds objects that are not the node\'s and are not in the backup', { objects: made.summary.left_out });
  });
  return { ok: true, id };
}

/** The file came from another server, and the code from this server's log was not given. */
class CodeNeeded extends Error {
  readonly code = 'CODE_REQUIRED';
}

export interface RestoreAsk {
  id: string;
  /** The node id the backup is of, typed or sent back by whoever confirms. */
  confirm?: string;
  password?: string;
  /** The code from the server's log, for a file another server made. */
  code?: string;
  /** The request came from the server's own machine. */
  from_this_machine: boolean;
  asked_by: string;
}

/**
 * Ask for a restore. What the file's first part answers is answered here; the rest of the file is
 * read in the background, and then the server restarts and puts the backup back. `accepted` runs once
 * the restore is certain, before the restart.
 */
export async function askRestore(config: AimeatConfig, ask: RestoreAsk, accepted: () => void): Promise<DeskAnswer> {
  if (running) return busy();
  if (config.nodeProcesses === 'multiple') {
    return refuse(409, 'STOP_EVERY_PROCESS', 'Several processes serve this server, and all of them must be stopped before its data is replaced. Stop them, then run on the server: aimeat restore <file>.');
  }
  const path = backupPath(config, ask.id);
  if (!path) return refuse(404, 'NOT_FOUND', 'There is no such backup in the backup folder.');
  let key: Buffer | undefined;
  const env = process.env;
  try {
    const { header } = await readBackupHeader(path);
    if (ask.confirm !== header.node_id) {
      return refuse(400, 'CONFIRM_REQUIRED', `A restore replaces everything on this server with the backup. Send confirm: "${header.node_id}", the server the backup is of, to do it.`);
    }
    key = await backupKeyFor(header, ask.password);
    await peekRestore(config, { path, key, envFile: envFile(), env });
  } catch (err) {
    if (err instanceof BackupFileError) return { ok: false, ...backupFileAnswer(err) };
    if (err instanceof RestoreError) return refuse(409, err.code, err.message);
    throw err;
  }
  // Another request may have started a job while this one read.
  if (running) return busy();
  run('restore', ask.id, async () => {
    const check = await checkRestore(config, { path, key, envFile: envFile(), env });
    if (!check.made_here && !ask.from_this_machine && !foreignGate.take(ask.code)) {
      logger.warn(`Restore code: ${foreignGate.issue()} — ${ask.asked_by} asked to restore a backup that this server did not make (${ask.id}). Enter the code on the Maintenance page to go on. If nobody of you asked for this, change that account's password.`);
      throw new CodeNeeded('Another server made this backup. This server wrote a one-time code into its log. Enter the code to restore the backup.');
    }
    foreignGate.commit();
    writePending(config, { id: ask.id, key: key?.toString('hex') ?? null, asked_by: ask.asked_by, asked_at: new Date().toISOString(), digest: check.digest, made_here: check.made_here });
    accepted();
    // The page reads that the restore waits before the server goes.
    setTimeout(() => {
      if (!requestRestart()) logger.warn('Restore: the backup is put back when this server starts the next time. Restart it now.');
    }, 1000).unref();
  });
  return { ok: true, id: ask.id };
}

/** Whether the server restarts itself for a restore, or somebody has to. */
export const restartsItself = (): boolean => canRestart();
