/**
 * @file src/services/node-backup/erased-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of erased accounts in the backup folder. The server's own log of erasures is in its
 *   database (storage/backup/erased-accounts.ts), and a restore is needed most when that database is lost: on
 *   this list a restore still finds the accounts that were erased after the backup was made.
 *
 *   WHAT IT HOLDS. One line for each erased account: the start of a SHA-256 hash of its name and the moment it
 *   was made. No name, no time and nothing else. The backups beside it hold the accounts themselves, so it has
 *   the same protection as they do: a file only the server's own user reads. Somebody who has a name AND the
 *   millisecond it was registered can ask whether that account was erased, and nobody can read a name from it.
 *
 *   HOW IT ENDS. It is needed for as long as a backup from before an erasure is kept anywhere, which the server
 *   cannot know, so it does not shorten it. An operator who has thrown away every older backup may delete the file.
 * @structure ERASED_LIST_FILE · noteErasedAccount(config, name, createdAt) · erasedAccountsListed(config)
 * @usage
 *   noteErasedAccount(config, name, owner.createdAt);             // after an erasure's commit
 *   const listed = erasedAccountsListed(config); listed(name, madeMs)
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: a restore erases again the accounts erased after the backup.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { digestOf } from '../../storage/backup/restore-left.js';
import { logger } from '../../utils/logger.js';
import { appendPrivateFile } from '../../utils/private-file.js';
import { backupDir, backupFolder } from './folder.js';

type DirConfig = Pick<AimeatConfig, 'backupDir'>;

export const ERASED_LIST_FILE = 'erased-accounts.txt';

const lineOf = (name: string, made: number): string => digestOf(`${name}\u0000${made}`);

/** Adds an erased account to the list. Never throws: the erasure is done, and the database's own log has it. */
export function noteErasedAccount(config: DirConfig, name: string, createdAt: string): void {
  if (!config.backupDir) return;
  try {
    appendPrivateFile(join(backupDir(config), ERASED_LIST_FILE), `${lineOf(name, Date.parse(createdAt))}\n`);
  } catch (err) {
    logger.warn('owner-erasure: the account was not added to the list in the backup folder; a restore finds it in the database\'s own log', { error: String(err) });
  }
}

/** Asks the list whether the account of this name, made at this moment (milliseconds), was erased. */
export function erasedAccountsListed(config: DirConfig): (name: string, made: number) => boolean {
  const path = join(backupFolder(config), ERASED_LIST_FILE);
  // A list that is there and cannot be read stops the restore: going on would bring erased people back in silence.
  const lines = new Set(existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean) : []);
  return (name, made) => lines.size > 0 && lines.has(lineOf(name, made));
}
