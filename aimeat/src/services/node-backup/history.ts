/**
 * @file src/services/node-backup/history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which backups this server's data has gone back to, so a restore can tell a right that was
 *   ended from one that this database never held.
 *
 *   A restore keeps every ended right ended, and a right that is in the backup and missing here counts as
 *   ended. That is wrong in two cases. Somebody goes back to the copy a restore made of what it replaced:
 *   everything made between the backup and that restore is missing here because the restore took it away.
 *   And somebody rehearses a move: the new machine got a first backup, the old one went on, and the second
 *   backup holds what the new machine never saw. The list says until when the two were one database.
 *
 *   The list is a file in the backup folder and in every backup, and never a row in the database: a
 *   restored database is the backup's, row for row.
 * @structure RestoreLine · readRestores · noteRestore · historyWith
 * @usage historyWith(readRestores(config), { restores: node.restores, made_at: node.made_at });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: a restore keeps every ended right ended.
 */
import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { writePrivateFile } from '../../utils/private-file.js';
import type { RestoreHistory } from '../../storage/backup/ended-rights-apply.js';
import { backupDir, backupFolder } from './folder.js';

type DirConfig = Pick<AimeatConfig, 'backupDir'>;

/** One restore: a random id, and when the backup it brought back was made. */
export interface RestoreLine { id: string; from: string }

const FILE = 'restores.json';

const linesOf = (value: unknown): RestoreLine[] =>
  (Array.isArray(value) ? value : []).filter((l): l is RestoreLine => typeof l?.id === 'string' && typeof l?.from === 'string').map(({ id, from }) => ({ id, from }));

/** The restores behind this server's data, oldest first. */
export function readRestores(config: DirConfig): RestoreLine[] {
  const path = join(backupFolder(config), FILE);
  if (!existsSync(path)) return [];
  try { return linesOf(JSON.parse(readFileSync(path, 'utf8'))); } catch (err) {
    logger.warn('node backup: the list of earlier restores cannot be read and is taken as empty', { error: String(err) });
    return [];
  }
}

/** Called when a backup is in its place: this server's data has the backup's past now, and this restore. */
export function noteRestore(config: DirConfig, backup: { restores: unknown; made_at: string }): void {
  writePrivateFile(join(backupDir(config), FILE), JSON.stringify([...linesOf(backup.restores), { id: randomBytes(8).toString('hex'), from: backup.made_at }]));
}

/** What the present data and a backup have in common. A backup from before the list has none, as a server that never restored. */
export function historyWith(present: RestoreLine[], backup: { restores: unknown; made_at: string }): RestoreHistory {
  const theirs = linesOf(backup.restores);
  const madeAt = Date.parse(backup.made_at);
  let i = 0;
  while (present[i] && present[i].id === theirs[i]?.id) i++;
  const parted = [present[i], theirs[i]].filter(l => l !== undefined).map(l => Date.parse(l.from)).filter(ms => !Number.isNaN(ms));
  return { madeAt: Number.isNaN(madeAt) ? 0 : madeAt, commonUntil: parted.length ? Math.min(...parted) : Infinity };
}
