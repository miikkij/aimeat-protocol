/**
 * @file src/services/node-backup/internal/history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which backups this server's data has gone back to, so a restore can tell a right that was
 *   ended from one that this database never held, and which of two sides is the newer one.
 *
 *   A restore keeps every ended right ended, and a right that is in the backup and missing here counts as
 *   ended. That is wrong in two cases. Somebody goes back to the copy a restore made of what it replaced:
 *   everything made between the backup and that restore is missing here because the restore took it away.
 *   And somebody rehearses a move: the new machine got a first backup, the old one went on, and the second
 *   backup holds what the new machine never saw. The list says until when the two were one database.
 *
 *   THE LIST is a file in the backup folder and in every backup, and never a row in the database: a
 *   restored database is the backup's, row for row.
 *
 *   THE NOTE beside it says what those restores left different here (storage/backup/restore-left.ts). It
 *   speaks of this server's own database, so it is in no backup. With it a backup this server made before
 *   its last restore is an earlier state of the server, and what somebody changed since is the newer one.
 *   The note names the restore it belongs to; one that names another is not used.
 *
 *   NOTHING TO GO BY. The backup knows a restore this server has no list of (the backup folder is a new
 *   one), or the note is gone: `unknown`, and the narrower right counts.
 * @structure RestoreLine · readRestores · readLeft · noteRestore · historyWith
 * @usage historyWith(readRestores(config), { restores: node.restores, made_at: node.made_at }, { made_here, left: readLeft(config) });
 * @version-history
 *   v1.1.0 — 2026-12-26 — What a restore left different, and which side is newer (security review portion 61b).
 *   v1.0.0 — 2026-12-25 — Initial: a restore keeps every ended right ended.
 */
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { writePrivateFile } from '../../../utils/private-file.js';
import type { RestoreHistory } from '../../../storage/backup/ended-rights-apply.js';
import type { RestoreLeft } from '../../../storage/backup/restore-left.js';
import { backupDir, backupFolder } from '../folder.js';

type DirConfig = Pick<AimeatConfig, 'backupDir'>;

/** One restore: a random id, when the backup it brought back was made, and when it was done. */
export interface RestoreLine { id: string; from: string; at?: string }

const FILE = 'restores.json';
const LEFT = 'restore-left.json';

const linesOf = (value: unknown): RestoreLine[] =>
  (Array.isArray(value) ? value : []).filter((l): l is RestoreLine => typeof l?.id === 'string' && typeof l?.from === 'string')
    .map(({ id, from, at }) => ({ id, from, ...(typeof at === 'string' ? { at } : {}) }));

/** A file of the backup folder, undefined when it is not there or cannot be read. */
function readJson(config: DirConfig, file: string, taken: string): unknown {
  const path = join(backupFolder(config), file);
  if (!existsSync(path)) return undefined;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch (err) {
    logger.warn(`node backup: ${taken}`, { file, error: String(err) });
    return undefined;
  }
}

/** The restores behind this server's data, oldest first. */
export function readRestores(config: DirConfig): RestoreLine[] {
  return linesOf(readJson(config, FILE, 'the list of earlier restores cannot be read and is taken as empty'));
}

/**
 * What the restores behind this server's data left different. Null: the last one had nothing to compare
 * with (the database it replaced could not be read, or was of nobody in the backup). Undefined: not known.
 */
export function readLeft(config: DirConfig): RestoreLeft | null | undefined {
  const last = readRestores(config).at(-1);
  const note = readJson(config, LEFT, 'the note of what the last restore changed cannot be read') as { restore?: unknown; left?: Partial<RestoreLeft> | null } | null | undefined;
  if (!last || !note || note.restore !== last.id) return undefined;
  if (note.left === null) return null;
  const whole = Array.isArray(note.left?.brought) && typeof note.left.taken === 'object' && typeof note.left.cells === 'object';
  return whole ? note.left as RestoreLeft : undefined;
}

/** Called when a backup is in its place: this server's data has the backup's past now, and this restore. */
export function noteRestore(config: DirConfig, backup: { restores: unknown; made_at: string }, left: RestoreLeft | null): void {
  const line: RestoreLine = { id: randomBytes(8).toString('hex'), from: backup.made_at, at: new Date().toISOString() };
  // The note first: it counts only when the list names its restore.
  writePrivateFile(join(backupDir(config), LEFT), JSON.stringify({ restore: line.id, left }));
  writePrivateFile(join(backupDir(config), FILE), JSON.stringify([...linesOf(backup.restores), line]));
}

/**
 * What the present data and a backup have in common. A backup from before the list has none, as a server
 * that never restored. `made_here`: this server made the backup. `left`: what readLeft answers.
 */
export function historyWith(present: RestoreLine[], backup: { restores: unknown; made_at: string }, here: { made_here: boolean; left: RestoreLeft | null | undefined }): RestoreHistory {
  const theirs = linesOf(backup.restores);
  const made = Date.parse(backup.made_at);
  let i = 0;
  while (present[i] && present[i].id === theirs[i]?.id) i++;
  const parted = [present[i], theirs[i]].filter(l => l !== undefined).map(l => Date.parse(l.from)).filter(ms => !Number.isNaN(ms));
  const madeAt = Number.isNaN(made) ? 0 : made;
  const commonUntil = parted.length ? Math.min(...parted) : Infinity;
  // Made here, after the backup the server went back to and before it did: a state this server left behind.
  const before = here.made_here && madeAt > commonUntil && present[i] !== undefined && madeAt <= Date.parse(present[i].at ?? '');
  return {
    madeAt, commonUntil, left: here.left ?? undefined, earlierHere: before && here.left !== undefined && here.left !== null,
    unknown: before ? here.left === undefined : present[i] === undefined && theirs[i] !== undefined,
  };
}
