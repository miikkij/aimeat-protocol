/**
 * @file src/services/node-backup/internal/account-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Opens a backup of the whole server for the restore of ONE account: proves the file, reads the
 *   account's rows into a private folder beside the backups, and removes that folder at the end.
 *
 *   ONLY A FILE THIS SERVER MADE. A backup from elsewhere can hold any content under any name, and what it
 *   says would be written into a person's account as their own. The restore of the whole server asks for a
 *   code from the server's log for such a file (desk.ts); here it is refused for everybody.
 *
 *   THE FILE IS READ TWICE: first to its end, which proves that it is whole and made here, and then for the
 *   rows. The second reading must end in the same digest, so a file changed in between brings nothing.
 * @structure AccountRestoreError · OpenedBackup · withAccountOf(ctx, ask, work)
 * @usage await withAccountOf(ctx, { owner, path, key, onProgress }, async (b) => compare(b));
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { randomBytes, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { AccountStage, stageFromPg, stageFromSqlite, type Cell, type StageFound } from '../../../storage/backup/account-stage.js';
import { openAccountRows, type AccountRows } from '../../../storage/backup/account-present.js';
import { whenMs } from '../../../storage/backup/ended-rights.js';
import { unpackSqlite } from '../../../storage/backup/sqlite-backup.js';
import type { RestoreSource } from '../../../storage/backup/pg-restore.js';
import { verifyBackup, type BackupPhase } from '../create.js';
import { backupDir, isMadeHere } from '../folder.js';
import { frameSource } from '../restore.js';
import { settlePast } from './account-past.js';
import { scopeOf, type AccountScope } from './account-scope.js';

export type AccountRestoreCode = 'OTHER_SERVER' | 'NOT_IN_BACKUP' | 'OTHER_ACCOUNT' | 'NOT_FOUND';

/** Why one account cannot be restored from this file. Nothing was changed. */
export class AccountRestoreError extends Error {
  constructor(public readonly code: AccountRestoreCode, message: string) { super(message); this.name = 'AccountRestoreError'; }
}

export interface Ctx { config: AimeatConfig; storage: Storage }

export interface OpenedBackup {
  scope: AccountScope;
  stage: AccountStage;
  db: AccountRows;
  /** When the account was made, in the form the database has it: the mark every write asks for. */
  made: Cell;
  found: StageFound;
  /** The bytes of a file the node's own store held, or null when the backup has none. */
  storedFile(ref: string): Buffer | null;
}

export interface ReadAsk { owner: string; path: string; key?: Buffer; onProgress(phase: BackupPhase): void }

const nameOf = (ref: string) => createHash('sha256').update(ref).digest('hex');

/** The folder of one reading. clearLeftovers (folder.ts) removes one a stopped server left. */
const readingFolder = (config: AimeatConfig): string => join(backupDir(config), `account-${process.pid}-${randomBytes(6).toString('hex')}`);

/** Read the files after the tables: the wanted ones to the disk, the others past. Ends at the digest. */
async function readFiles(source: RestoreSource, wanted: ReadonlySet<string>, dir: string): Promise<string> {
  for (;;) {
    const f = await source.next();
    if (!f) throw new Error('the backup has no end');
    if (f.kind !== 'entry') continue;
    if (f.value.t === 'end') return String(f.value.digest);
    if (f.value.t !== 'file' || !wanted.has(String(f.value.ref))) continue;
    const fh = await open(join(dir, nameOf(String(f.value.ref))), 'w', 0o600);
    try {
      for (;;) {
        const part = await source.next();
        if (!part) throw new Error('a file of the backup is not whole');
        if (part.kind === 'entry') break;
        await fh.writeFile(part.data);
      }
    } finally { await fh.close(); }
  }
}

function filesOf(stage: AccountStage): Set<string> {
  const refs = new Set<string>();
  for (const part of stage.rows('file')) for (const r of part) if (String(r.cells.blobRef ?? '').startsWith('node:')) refs.add(String(r.cells.blobRef));
  return refs;
}

/** Prove the file, read the account's rows out of it, and run `work` with them. The rows are removed at the end, whatever happened. */
export async function withAccountOf<T>(ctx: Ctx, ask: ReadAsk, work: (b: OpenedBackup) => Promise<T>): Promise<T> {
  const { config } = ctx;
  ask.onProgress('checking');
  const end = await verifyBackup(ask.path, ask.key);
  if (!isMadeHere(config, end)) {
    throw new AccountRestoreError('OTHER_SERVER', 'This server did not make this backup, so one account is not restored from it: the file could hold anything under the person\'s name. Choose a backup this server made.');
  }
  const scope = await scopeOf(ctx, ask.owner);
  const dir = readingFolder(config);
  let stage: AccountStage | null = null;
  let db: AccountRows | null = null;
  const source = frameSource(ask.path, ask.key);
  try {
    mkdirSync(dir, { mode: 0o700 });
    ask.onProgress('database');
    await source.next();
    const data = await source.next();
    if (data?.kind !== 'entry') throw new Error('the backup has no database');
    let found: StageFound;
    if (data.value.t === 'sqlite') {
      const file = join(dir, 'backup.db');
      await unpackSqlite(file, Number(data.value.size), source);
      stage = AccountStage.open(join(dir, 'rows.db'), 1);
      found = await stageFromSqlite(file, stage, scope.who);
      rmSync(file, { force: true });
    } else {
      stage = AccountStage.open(join(dir, 'rows.db'), 0);
      found = await stageFromPg(source, stage, scope.who);
    }
    ask.onProgress('files');
    if (await readFiles(source, filesOf(stage), dir) !== end.digest) throw new Error('The backup file changed while the server read it. Nothing was restored.');

    db = await openAccountRows(config);
    const made = await db.made(ask.owner);
    if (made === null) throw new AccountRestoreError('NOT_FOUND', `There is no account named ${ask.owner} on this server now.`);
    if (found.made === null) throw new AccountRestoreError('NOT_IN_BACKUP', `The backup has no account named ${ask.owner}. The account was made after the backup.`);
    if (whenMs(found.made) !== whenMs(made)) {
      throw new AccountRestoreError('OTHER_ACCOUNT', `The account named ${ask.owner} in the backup is another account: it was deleted, and the name was taken again later. Its content is not given to the present account.`);
    }
    return await work({
      scope: await settlePast(ctx, scope, stage, found), stage, db, made, found,
      storedFile: (ref) => { const at = join(dir, nameOf(ref)); return existsSync(at) ? readFileSync(at) : null; },
    });
  } finally {
    await source.close();
    stage?.close();
    await db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
