/**
 * @file src/services/node-backup/folder.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The folder a server keeps its backups in: their names, the list, removal, an upload in
 *   parts, and the restore that waits for the next start.
 *
 *   A backup is made under a `.part` name and renamed when it is whole, so a file with the backup's
 *   name is always a whole backup. An id is the file's name, held to one pattern, so no id leads out of
 *   the folder. Files are readable by the server's own user only.
 *
 *   NOTHING IS REMOVED BY ITSELF but the copies a restore makes of what it replaces: the newest
 *   SAFETY_COPIES stay. A backup somebody made stays until somebody removes it.
 * @structure BackupKind · StoredBackup · backupFolder · backupDir · backupFileName · backupPath · originMark · isMadeHere · listBackups ·
 *   removeBackup · keepNewestSafetyCopies · clearLeftovers · clearUnfinishedReadings · uploads (startUpload, addUploadPart,
 *   finishUpload) · PendingRestore · writePending / readPending / clearPending · RestoreNote ·
 *   writeRestoreNote / readRestoreNote
 * @usage const list = await listBackups(config);
 * @version-history
 *   v1.4.0 — 2027-01-02 — The note of a restore says how many erased accounts it did not bring back.
 *   v1.3.0 — 2026-12-29 — clearLeftovers takes the folder of an unfinished restore of one account too, and
 *     clearUnfinishedReadings takes it at start.
 *   v1.2.0 — 2026-12-25 — A waiting restore names the file it was checked with, and an upload never replaces a file.
 *   v1.1.1 — 2026-12-25 — backupFolder: reading the list no longer makes the folder.
 *   v1.1.0 — 2026-12-24 — The path of a backup or an upload is built from the name in the folder's own listing,
 *     never from the text of the request (code scanning alerts 1937 to 1949).
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { ensurePrivateDir, PRIVATE_FILE_MODE, writePrivateFile } from '../../utils/private-file.js';
import { logger } from '../../utils/logger.js';
import { readBackupHeader } from './container.js';

type DirConfig = Pick<AimeatConfig, 'backupDir'>;

/** made: somebody made it here. before-restore: a restore kept what it replaced. uploaded: brought here. */
export type BackupKind = 'made' | 'before-restore' | 'uploaded';

export interface StoredBackup {
  id: string;
  kind: BackupKind;
  created_at: string;
  node_id: string;
  version: string;
  storage: string;
  size: number;
  password: boolean;
}

export const BACKUP_SUFFIX = '.aimeat-backup';
/** The copies kept of what restores replaced. */
const SAFETY_COPIES = 2;
const PREFIX: Record<BackupKind, string> = { made: 'aimeat', 'before-restore': 'before-restore', uploaded: 'uploaded' };
const ID_RE = /^(aimeat|before-restore|uploaded)-[A-Za-z0-9._-]{1,180}\.aimeat-backup$/;
const UPLOAD_RE = /^up_[0-9a-f]{16}$/;

/** Where the backups are, for whoever only reads: a start and the page work where the folder cannot be made. */
export const backupFolder = (config: DirConfig): string => resolve(config.backupDir);

/** The same folder, made when it is not there: for whoever writes into it. */
export function backupDir(config: DirConfig): string {
  const dir = backupFolder(config);
  ensurePrivateDir(dir);
  return dir;
}

/** `aimeat-<node>-2026-12-24-150405.aimeat-backup`: sorts by time, and says which server it is. */
export function backupFileName(kind: BackupKind, nodeId: string, at: Date): string {
  const stamp = at.toISOString().slice(0, 19).replace('T', '-').replace(/:/g, '');
  return `${PREFIX[kind]}-${nodeId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)}-${stamp}-${randomBytes(2).toString('hex')}${BACKUP_SUFFIX}`;
}

/** The path of a backup in the folder, or null when the id is not one or the file is not there. */
export function backupPath(config: DirConfig, id: string): string | null {
  return fileNamed(config, id, ID_RE);
}

/** The path of the file `id` names, built from the folder's own listing, so no part of it is the caller's text. */
function fileNamed(config: DirConfig, id: string, form: RegExp): string | null {
  if (!form.test(id)) return null;
  const dir = backupDir(config);
  const name = readdirSync(dir).find(n => n === id);
  return name === undefined ? null : join(dir, name);
}

const kindOf = (id: string): BackupKind => (id.startsWith('before-restore-') ? 'before-restore' : id.startsWith('uploaded-') ? 'uploaded' : 'made');

const ORIGIN_KEY = 'origin.key';

/**
 * The mark of a backup this server made: a keyed digest of its contents. The key stays in the backup
 * folder and is in no backup, so a file that carries the mark was made here and is unchanged, also
 * after it was downloaded and brought back.
 */
export function originMark(config: DirConfig, digest: string): string {
  const path = join(backupDir(config), ORIGIN_KEY);
  if (!existsSync(path)) writePrivateFile(path, randomBytes(32).toString('hex'));
  return createHmac('sha256', Buffer.from(readFileSync(path, 'utf8').trim(), 'hex')).update(digest).digest('hex');
}

/** Whether this server made the backup these values are the end of. */
export function isMadeHere(config: DirConfig, end: { digest?: unknown; origin?: unknown }): boolean {
  if (typeof end.digest !== 'string' || typeof end.origin !== 'string') return false;
  const want = Buffer.from(originMark(config, end.digest), 'utf8');
  const got = Buffer.from(end.origin, 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The whole backups of the folder, newest first. */
export async function listBackups(config: DirConfig): Promise<StoredBackup[]> {
  const dir = backupFolder(config);
  const out: StoredBackup[] = [];
  if (!existsSync(dir)) return out;
  for (const id of readdirSync(dir).filter(n => ID_RE.test(n))) {
    try {
      const { header } = await readBackupHeader(join(dir, id));
      out.push({
        id, kind: kindOf(id), created_at: header.created_at, node_id: header.node_id, version: header.version,
        storage: header.storage, size: statSync(join(dir, id)).size, password: Boolean(header.encrypted),
      });
    } catch (err) {
      logger.warn('node backup: a file in the backup folder cannot be read as a backup', { file: id, error: String(err) });
    }
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function removeBackup(config: DirConfig, id: string): boolean {
  const path = backupPath(config, id);
  if (!path) return false;
  rmSync(path);
  return true;
}

/** Called after a restore made its own copy. */
export async function keepNewestSafetyCopies(config: DirConfig): Promise<void> {
  for (const old of (await listBackups(config)).filter(b => b.kind === 'before-restore').slice(SAFETY_COPIES)) removeBackup(config, old.id);
}

/** What a backup or an upload that never finished left behind, when it is older than a day. */
export function clearLeftovers(config: DirConfig, now = Date.now()): void {
  const dir = backupDir(config);
  for (const name of readdirSync(dir).filter(n => /\.part$|^up_[0-9a-f]{16}$|^copy-[0-9a-f]{12}\.db|^account-\d+-[0-9a-f]{12}$/.test(n))) {
    if (now - statSync(join(dir, name)).mtimeMs > 24 * 3600 * 1000) rmSync(join(dir, name), { force: true, recursive: true });
  }
}

const runs = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
};

/**
 * At start: the folders (account-<process>-…) in which a restore of one account kept the unpacked backup when its
 * process ended. They hold everybody's rows in the open, so they do not wait for a day. This process has started none.
 */
export function clearUnfinishedReadings(config: DirConfig): void {
  const dir = backupFolder(config);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const pid = /^account-(\d+)-[0-9a-f]{12}$/.exec(name)?.[1];
    if (pid && (Number(pid) === process.pid || !runs(Number(pid)))) rmSync(join(dir, name), { force: true, recursive: true });
  }
}

// ── A backup brought here, in parts ──────────────────────────────────

/** Parts, because a proxy in front of the server refuses a body the size of a backup. */
export function startUpload(config: DirConfig): string {
  clearLeftovers(config);
  const id = `up_${randomBytes(8).toString('hex')}`;
  writePrivateFile(join(backupDir(config), id), '');
  return id;
}

export type UploadProblem = 'NO_SUCH_UPLOAD' | 'WRONG_OFFSET';

/** Append a part. `offset` is what the sender believes is here; a part sent twice is answered, not doubled. */
export async function addUploadPart(config: DirConfig, id: string, offset: number, part: Buffer): Promise<{ size: number } | { problem: UploadProblem; size: number }> {
  const path = fileNamed(config, id, UPLOAD_RE);
  if (!path) return { problem: 'NO_SUCH_UPLOAD', size: 0 };
  const size = statSync(path).size;
  if (offset + part.length === size) return { size };
  if (offset !== size) return { problem: 'WRONG_OFFSET', size };
  const fh = await open(path, 'r+');
  try {
    for (let at = 0; at < part.length;) at += (await fh.write(part, at, part.length - at, size + at)).bytesWritten;
  } finally { await fh.close(); }
  return { size: size + part.length };
}

/** The upload is complete: check that it is a backup and give it its name. Null when there is no such upload. */
export async function finishUpload(config: DirConfig, id: string): Promise<string | null> {
  const path = fileNamed(config, id, UPLOAD_RE);
  if (!path) return null;
  try {
    const { header } = await readBackupHeader(path);
    const made = new Date(header.created_at);
    const name = takeName(config, () => backupFileName('uploaded', header.node_id, Number.isNaN(made.getTime()) ? new Date() : made));
    const to = join(backupDir(config), name);
    try { renameSync(path, to); } catch (err) { rmSync(to, { force: true }); throw err; }
    return name;
  } catch (err) {
    rmSync(path, { force: true });
    throw err;
  }
}

/** A name no file has: its file is made here, empty, so the rename that follows replaces nothing but that. */
function takeName(config: DirConfig, draw: () => string): string {
  for (let tries = 0; ; tries++) {
    const name = draw();
    try {
      closeSync(openSync(join(backupDir(config), name), 'wx', PRIVATE_FILE_MODE));
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST' || tries > 100) throw err;
    }
  }
}

// ── A restore that waits for the next start ──────────────────────────

/** A restore asked for on the running server. It runs before the next start opens the database. */
export interface PendingRestore {
  id: string;
  /** The file's key (hex), made from the password when it was asked. The password itself is not kept. */
  key: string | null;
  asked_by: string;
  asked_at: string;
  /** The digest of the file that was checked. One asked for before this was kept has none. */
  digest?: string;
  /** This server made that file. */
  made_here?: boolean;
}

const PENDING = 'restore-pending.json';
const NOTE = 'restore-result.json';

export const writePending = (config: DirConfig, p: PendingRestore): void => writePrivateFile(join(backupDir(config), PENDING), JSON.stringify(p));

export function readPending(config: DirConfig): PendingRestore | null {
  // Asked at every start, so it does not make the folder.
  const path = join(backupFolder(config), PENDING);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as PendingRestore : null;
}

export const clearPending = (config: DirConfig): void => rmSync(join(backupFolder(config), PENDING), { force: true });

/** What became of the last restore, for the page: the server restarted in between and has no other memory of it. */
export interface RestoreNote {
  ok: boolean;
  at: string;
  backup: { id: string; node_id: string; created_at: string } | null;
  asked_by: string | null;
  /** The copy of what was replaced, to go back with. */
  safety_copy: string | null;
  /** Where the database file went that was here and could not be read. */
  set_aside: string | null;
  tables: number;
  rows: number;
  /** Settings the restore wrote, and the file it wrote them into. */
  settings_written: string[];
  env_file: string | null;
  settings_kept: string[];
  settings_unwritten: string[];
  machine_settings: string[];
  tables_kept: string[];
  /** Accounts of the backup that were erased after it and are erased again. Absent in a note of an earlier version. */
  erased_again?: number;
  problem: string | null;
}

export const writeRestoreNote = (config: DirConfig, note: RestoreNote): void => writePrivateFile(join(backupDir(config), NOTE), JSON.stringify(note, null, 2));

export function readRestoreNote(config: DirConfig): RestoreNote | null {
  const path = join(backupFolder(config), NOTE);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as RestoreNote : null;
}
