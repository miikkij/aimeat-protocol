/**
 * @file src/services/node-backup/erased-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list of erased accounts in the backup folder. The server's own log of erasures is in its
 *   database (storage/backup/erased-accounts.ts), and a restore is needed most when that database is lost: on
 *   this list a restore still finds the accounts that were erased after the backup was made.
 *
 *   WHAT IT HOLDS. One line for each erased account: a checksum of its name and the moment it was made, the time
 *   of the erasure, and the person's word on their apps (`d:` delete, `o:` leave on the server, each with a
 *   checksum of the file name, or `*` for every app). No name is in it. But whoever reads it and guesses a name
 *   can find out whether that account was erased, because the moment an account was made can be tried out. The
 *   backups beside it hold the accounts themselves, so it has the same protection as they do: a file only the
 *   server's own user reads.
 *
 *   HOW IT ENDS. It is needed for as long as a backup from before an erasure is kept anywhere, which the server
 *   cannot know, so it does not shorten it. An operator who has thrown away every older backup may delete the file.
 *
 *   A LINE THAT IS NOT WHOLE (the disk was full) names no account. The restore says how many there are, and a new
 *   line never goes on at the end of one.
 * @structure ERASED_LIST_FILE · noteErasedAccount(config, name, createdAt, apps) · ErasedLine · erasedAccountsListed(config)
 * @usage
 *   noteErasedAccount(config, name, owner.createdAt, apps);       // after an erasure's commit
 *   const listed = erasedAccountsListed(config); listed(name, madeMs)?.at
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: a restore erases again the accounts erased after the backup.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { digestOf } from '../../storage/backup/restore-left.js';
import { logger } from '../../utils/logger.js';
import { appendPrivateFile } from '../../utils/private-file.js';
import { EVERY_APP, type ErasureChoice } from '../app/transfer/erasure-plan.js';
import { backupDir, backupFolder } from './folder.js';

type DirConfig = Pick<AimeatConfig, 'backupDir'>;

export const ERASED_LIST_FILE = 'erased-accounts.txt';
const LINE = /^([\w-]{16}) (\d{4}-\d\d-\d\dT[\d:.]+Z)(?: ((?:[do]:(?:\*|[\w-]{16}),?)+))?$/;

const accountOf = (name: string, made: number): string => digestOf(`${name}\u0000${made}`);
const appOf = (name: string, made: number, file: string): string => (file === EVERY_APP ? EVERY_APP : digestOf(`${name}\u0000${made}\u0000${file}`));

/** Adds an erased account to the list. Never throws: the erasure is done, and the database's own log has it. */
export function noteErasedAccount(config: DirConfig, name: string, createdAt: string, apps: Record<string, ErasureChoice> = {}): void {
  if (!config.backupDir) return;
  try {
    const path = join(backupDir(config), ERASED_LIST_FILE);
    const made = Date.parse(createdAt);
    const words = Object.entries(apps).map(([file, choice]) => `${choice === 'delete' ? 'd' : 'o'}:${appOf(name, made, file)}`);
    const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const line = [accountOf(name, made), new Date().toISOString(), ...(words.length ? [words.join(',')] : [])].join(' ');
    appendPrivateFile(path, `${before && !before.endsWith('\n') ? '\n' : ''}${line}\n`);
  } catch (err) {
    logger.warn('owner-erasure: the account was not added to the list in the backup folder; a restore finds it in the database\'s own log', { error: String(err) });
  }
}

/** What the list says of one erased account. */
export interface ErasedLine {
  /** When it was erased (milliseconds). */
  at: number;
  /** The person's word on an app of theirs, null when they gave none. */
  choiceFor(file: string): 'delete' | 'operator' | null;
}

/** Asks the list about the account of this name, made at this moment (milliseconds). Null when it is not on it. */
export function erasedAccountsListed(config: DirConfig): (name: string, made: number) => ErasedLine | null {
  const path = join(backupFolder(config), ERASED_LIST_FILE);
  const lines = new Map<string, { at: number; words: Set<string> }>();
  let broken = 0;
  // A list that is there and cannot be read stops the restore: going on would bring erased people back in silence.
  for (const text of existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean) : []) {
    const m = LINE.exec(text);
    const at = m ? Date.parse(m[2]) : NaN;
    if (!m || !Number.isFinite(at)) { broken++; continue; }
    // An account that was brought back and erased again is there twice; the later one is how it ended.
    if (at >= (lines.get(m[1])?.at ?? 0)) lines.set(m[1], { at, words: new Set((m[3] ?? '').split(',').filter(Boolean)) });
  }
  if (broken) logger.warn('restore: lines of the list of erased accounts are not whole and were passed over; an account erased after the backup can come back', { file: path, lines: broken });
  return (name, made) => {
    const line = lines.get(accountOf(name, made));
    if (!line) return null;
    return {
      at: line.at,
      choiceFor: (file) => {
        for (const which of [appOf(name, made, file), EVERY_APP]) {
          if (line.words.has(`d:${which}`)) return 'delete';
          if (line.words.has(`o:${which}`)) return 'operator';
        }
        return null;
      },
    };
  };
}
