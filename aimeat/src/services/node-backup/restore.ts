/**
 * @file src/services/node-backup/restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Puts a backup back, so that the server becomes the one the backup was made of. It runs
 *   when the node does not: from the command line, or at the next start when it was asked on the page.
 *
 *   THE ORDER. (1) The file is read from start to end, so a damaged file or a wrong password changes
 *   nothing. (2) Everything that could stop the restore is asked. (3) What is on the server now is
 *   copied into the backup folder. (4) The database is loaded beside the present one. (5) The settings
 *   and the key file are written, and only then the loaded database takes the old one's place. A
 *   failure in any step leaves the server as it was. What this server knows to be ended (a token, a
 *   session, a password, an agent, a consent) stays ended (storage/backup/revocations.ts), and an account
 *   that was erased after the backup is erased again at the next start (erased-list.ts).
 * @structure RestoreError · frameSource · peekRestore · checkRestore · restoreNode · runPendingRestore · restoreFromFile
 * @usage const done = await restoreNode(config, { path, password, envFile, writeEnvTo });
 * @version-history
 *   v1.3.0 — 2027-01-02 — An account erased after the backup stays erased, and the result says how many.
 *   v1.2.0 — 2026-12-29 — fitsThisServer: the storage and version check, which the restore of one account asks too.
 *   v1.1.3 — 2026-12-26 — Every present secret is asked whether it opens after the restore, and a restore notes
 *     what it left different (history.ts; security review portion 61b).
 *   v1.1.2 — 2026-12-26 — A present secret whose data key the restore writes over gives way to the backup's.
 *   v1.1.1 — 2026-12-25 — A restore on the command line withdraws the one that waits for the next start.
 *   v1.1.0 — 2026-12-25 — Every ended right stays ended, and a waiting restore refuses another file than the checked one.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AimeatConfig } from '../../config.js';
import { databaseIsEmpty, restorePg, type RestoreFrame, type RestoreSource } from '../../storage/backup/pg-restore.js';
import type { PgSchema } from '../../storage/backup/pg-schema.js';
import { keepRevocationsSqlite } from '../../storage/backup/revocations.js';
import { putSqliteInPlace, receiveSqlite, setSqliteAside, sqliteIsEmpty } from '../../storage/backup/sqlite-backup.js';
import { logger } from '../../utils/logger.js';
import { getSoftwareVersion, versionAtLeast } from '../../utils/version.js';
import { backupKeyFor, openBackup, readBackupHeader, type BackupFrame, type BackupHeader } from './container.js';
import { createBackup, verifyBackup } from './create.js';
import { erasedAccountsListed } from './erased-list.js';
import { receiveFiles } from './files.js';
import { historyWith, noteRestore, readLeft, readRestores } from './internal/history.js';
import { backupDir, backupFileName, backupPath, clearPending, isMadeHere, keepNewestSafetyCopies, readPending, writeRestoreNote, type RestoreNote } from './folder.js';
import { applyKeyFile, applySettings, DATA_KEYS, planSettings, type BackupSettings, type SettingsPlan } from './internal/settings.js';
import type { Opens } from '../../storage/backup/ended-rights.js';
import type { RestoreLeft } from '../../storage/backup/restore-left.js';
import { pushSecretContext, webhookSecretContext } from '../agent-messages/outbound-secrets.js';
import { opensWithKeysOf } from '../encryption.js';

export type RestoreCode = 'OTHER_STORAGE' | 'NEWER_VERSION' | 'SETTING_LOCKED' | 'NO_STORAGE' | 'PRESENT_DATA_UNREADABLE';

/** Why a restore cannot start. Nothing was changed. */
export class RestoreError extends Error {
  constructor(public readonly code: RestoreCode, message: string) { super(message); this.name = 'RestoreError'; }
}

type Env = Record<string, string | undefined>;

/** The frames of a file as a source that can look one frame ahead. */
export function frameSource(path: string, key?: Buffer): RestoreSource & { close(): Promise<void> } {
  const it = openBackup(path, key);
  let ahead: RestoreFrame | null | undefined;
  const read = async (): Promise<RestoreFrame | null> => {
    const r = await it.next();
    return r.done ? null : r.value as BackupFrame;
  };
  return {
    async next() { if (ahead !== undefined) { const f = ahead; ahead = undefined; return f; } return read(); },
    async peek() { if (ahead === undefined) ahead = await read(); return ahead; },
    async close() { await it.return(undefined); },
  };
}

export interface RestoreCheck {
  header: BackupHeader;
  plan: SettingsPlan;
  settings: BackupSettings;
  key_file: string | null;
  /** This server made the file and nobody changed it. A file from elsewhere can hold anything. */
  made_here: boolean;
  /** The digest of everything in the file. */
  digest?: string;
  /** When the backup was made and the restores behind its data (history.ts). */
  past: { made_at: string; restores: unknown };
}

interface CheckInput { path: string; key?: Buffer; envFile: string | null; env: Env }

/**
 * What the first part of the file answers: the password, the storage, the version and the settings this
 * server cannot change by itself. Throws what the operator has to do.
 */
export async function peekRestore(config: AimeatConfig, opts: CheckInput): Promise<Omit<RestoreCheck, 'made_here' | 'digest'>> {
  const { header } = await readBackupHeader(opts.path);
  fitsThisServer(config, header);
  const source = frameSource(opts.path, opts.key);
  try {
    const first = await source.next();
    if (first?.kind !== 'entry' || first.value.t !== 'node') throw new Error('the backup does not begin with the node');
    const settings = first.value.settings as BackupSettings;
    if (settings.variables.AIMEAT_NODE_ID !== header.node_id) throw new Error('the backup names two different servers');
    const plan = planSettings(settings, config, opts.env, opts.envFile);
    if (plan.locked.length > 0) {
      throw new RestoreError('SETTING_LOCKED', `The data of this backup opens only with the server id and the keys it was made with, and this server gets ${plan.locked.join(', ')} from its environment, its start command or its configuration file. Remove ${plan.locked.length === 1 ? 'it' : 'them'} there, or set the value the old server had, then restore.`);
    }
    const past = { made_at: typeof first.value.made_at === 'string' ? first.value.made_at : header.created_at, restores: first.value.restores };
    return { header, plan, settings, key_file: first.value.key_file as string | null, past };
  } finally { await source.close(); }
}

/** Whether a backup with this header can be read into this server's database: the storage and the version. Throws what the operator has to do. */
export function fitsThisServer(config: AimeatConfig, header: BackupHeader): void {
  if (config.storageProvider === 'memory') throw new RestoreError('NO_STORAGE', 'This server keeps its data in memory only, so a backup cannot be put back into it. Set AIMEAT_STORAGE to sqlite or postgres-kysely.');
  if (header.storage !== config.storageProvider) {
    const word = (s: string) => (s === 'sqlite' ? 'SQLite' : 'PostgreSQL');
    throw new RestoreError('OTHER_STORAGE', `This backup is of a server that keeps its data in ${word(header.storage)}, and this one uses ${word(config.storageProvider)}. Set AIMEAT_STORAGE=${header.storage} here${header.storage === 'sqlite' ? '' : ' and DATABASE_URL to an empty database'}, then restore.`);
  }
  const here = getSoftwareVersion();
  if (here !== 'unknown' && header.version !== 'unknown' && !versionAtLeast(here, header.version)) {
    throw new RestoreError('NEWER_VERSION', `This backup was made with server version ${header.version}, and this server is ${here}. Update this server first, then restore.`);
  }
}

/** Everything that is asked before a restore: what peekRestore asks, and that the whole file is there. */
export async function checkRestore(config: AimeatConfig, opts: CheckInput): Promise<RestoreCheck> {
  const first = await peekRestore(config, opts);
  const end = await verifyBackup(opts.path, opts.key);
  return { ...first, made_here: isMadeHere(config, end), digest: end.digest };
}

export interface RestoreOptions {
  path: string;
  key?: Buffer;
  /** The .env the start read, or null. */
  envFile: string | null;
  /** Where a new .env goes when there is none. */
  writeEnvTo: string;
  /** The digest of the file the restore was asked and checked for. Another file under its name is refused. */
  expected?: string;
  env?: Env;
  say?: (line: string) => void;
  /** Bring back the accounts that were erased after the backup. Only the command on the server offers it: an
   *  erasure can be a mistake or an attacker's act, and nobody undoes one from the network. */
  withErasedAccounts?: boolean;
}

export interface RestoreDone {
  header: BackupHeader;
  safety_copy: string | null;
  /** Where the database file went that could not be read as a backup. */
  set_aside: string | null;
  tables: number;
  rows: number;
  tables_kept: string[];
  /** Accounts of the backup that were erased after it: they open nothing, and the next start erases them again. */
  erased_again: number;
  /** The names of the accounts that came back because withErasedAccounts was asked. */
  erased_brought_back: string[];
  /** The file the settings went into, null when none were written. */
  env_file: string | null;
  plan: SettingsPlan;
  settings: BackupSettings;
}

/** What a bound value was sealed for; the others are not bound. */
const contextOf: Record<string, (row: Record<string, unknown>) => string> = {
  'Agent.webhookSecret': r => webhookSecretContext(String(r.gaii)),
  'AgentV2PushConfig.token': r => pushSecretContext(String(r.id), 'token'),
  'AgentV2PushConfig.authCredentials': r => pushSecretContext(String(r.id), 'credentials'),
};

/**
 * Whether a sealed value opens with the data keys this server has after the restore. Asked whether or not
 * this restore writes a key over: the operator may have set the backup's key before it, and a restore that
 * was cut off may have written it already.
 */
function secretOpens(plan: SettingsPlan, env: Env, config: AimeatConfig): Opens {
  const set = { AIMEAT_ENCRYPTION_KEY: config.encryptionKey, AIMEAT_ENCRYPTION_KEY_1: config.encryptionKey1, AIMEAT_TOTP_ENCRYPTION_KEY: config.totpSecretEncryptionKey };
  const [encryptionKey, encryptionKey1, totpSecretEncryptionKey] = DATA_KEYS.map(name => plan.write[name] ?? env[name] ?? set[name] ?? null);
  return (value, at) => opensWithKeysOf(value, { encryptionKey, encryptionKey1, totpSecretEncryptionKey }, contextOf[`${at.table}.${at.column}`]?.(at.row) ?? null);
}

/** Restore. The node must not run on this database. */
export async function restoreNode(config: AimeatConfig, opts: RestoreOptions): Promise<RestoreDone> {
  const env = opts.env ?? process.env;
  const say = opts.say ?? ((line: string) => logger.info(`Restore: ${line}`));
  say('reading the backup from start to end');
  const check = await checkRestore(config, { path: opts.path, key: opts.key, envFile: opts.envFile, env });
  const { header, plan } = check;
  const changed = 'The backup file is not the one that was checked when the restore was asked for: its contents have changed since. Look at who can write into the backup folder, then ask for the restore again.';
  if (opts.expected !== undefined && check.digest !== opts.expected) throw new Error(changed);
  // Named for the operator to look at: what the old machine had set and this one has not.
  const notHere = (names: string[] | undefined) => (check.made_here ? [] : (names ?? []).filter(n => !env[n]));
  const settings: BackupSettings = { ...check.settings, machine: [...new Set([...notHere(check.settings.machine), ...plan.machine])], provider: notHere(check.settings.provider) };

  const empty = config.storageProvider === 'sqlite' ? sqliteIsEmpty(config.sqlitePath) : await databaseIsEmpty(config.dbUrl ?? '');
  let safety: string | null = null;
  let aside: string | null = null;
  if (!empty) {
    safety = backupFileName('before-restore', config.nodeId, new Date());
    say(`keeping a copy of what is here now: ${join(backupDir(config), safety)}`);
    try {
      await createBackup(config, { path: join(backupDir(config), safety), envFile: opts.envFile, env });
    } catch (err) {
      // The data here cannot be read as a backup, which is when a restore is needed most.
      const why = err instanceof Error ? err.message : String(err);
      if (config.storageProvider !== 'sqlite') {
        throw new RestoreError('PRESENT_DATA_UNREADABLE', `The database that is here now could not be copied, so it was not replaced: ${why} To restore without it, create an empty database, set DATABASE_URL to it and restore there.`);
      }
      safety = null;
      aside = join(backupDir(config), `not-readable-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.db`);
      say(`the database here could not be copied as a backup (${why}). Its file is kept as it is: ${aside}`);
      setSqliteAside(config.sqlitePath, aside);
    }
  }

  let left: RestoreLeft | null = null;
  const history = historyWith(readRestores(config), check.past, { made_here: check.made_here, left: readLeft(config) });
  let erasedAgain = 0;
  let broughtBack: string[] = [];
  const erasedList = erasedAccountsListed(config);
  const keep = {
    nodeId: header.node_id, history, opens: secretOpens(plan, env, config), onLeft: (l: RestoreLeft | null) => { left = l; },
    erased: (name: string, made: number) => erasedList(name, made)?.at ?? null, bringBackErased: opts.withErasedAccounts === true,
    onErased: (n: number, back: string[]) => { erasedAgain = n; broughtBack = back; },
  };
  const undo: Array<() => void> = [];
  const settingsIn = () => {
    undo.push(applyKeyFile(check.key_file, config, header.node_id));
    undo.push(applySettings(plan, opts.envFile ?? opts.writeEnvTo, env, `Filled in from the backup of ${header.created_at}`));
  };
  const source = frameSource(opts.path, opts.key);
  try {
    await source.next(); // the node entry, read above
    const db = await source.next();
    if (db?.kind !== 'entry') throw new Error('the backup has no database');
    say('putting the database back');
    let result: { tables: number; rows: number; kept_tables: string[] };
    // The files stand after the database, and they are on the disk before the database is final.
    const filesIn = async () => {
      const files = receiveFiles(config);
      undo.push(files.undo);
      for (;;) {
        const f = await source.next();
        if (f?.kind !== 'entry') throw new Error('the backup goes on in a form this version does not know');
        if (f.value.t === 'end') {
          // The file was read once to be checked and is read again here.
          if (f.value.digest !== check.digest) throw new Error(changed);
          files.complete();
          return;
        }
        if (f.value.t !== 'file') throw new Error(`the backup holds something this version does not know: ${f.value.t}`);
        await files.receive(f.value, source);
      }
    };
    if (db.value.t === 'sqlite') {
      const incoming = await receiveSqlite(config.sqlitePath, Number(db.value.size), source);
      try {
        await filesIn();
        await keepRevocationsSqlite(incoming, config.sqlitePath, keep);
        settingsIn();
        putSqliteInPlace(incoming, config.sqlitePath);
      } catch (err) { rmSync(incoming, { force: true }); throw err; }
      result = { tables: Number(db.value.tables), rows: Number(db.value.rows), kept_tables: [] };
    } else if (db.value.t === 'postgres') {
      result = await restorePg(config.dbUrl ?? '', db.value.schema as PgSchema, source, {
        keep,
        beforeCommit: async () => { await filesIn(); settingsIn(); },
      });
    } else throw new Error(`the backup holds a database this version does not know: ${db.value.t}`);
    // The backup is in its place: what fails from here on takes nothing back.
    undo.length = 0;
    try { noteRestore(config, check.past, left); } catch (err) { logger.warn('restore: the list of restores was not written, so the next restore may end access made before this one', { error: String(err) }); }
    await keepNewestSafetyCopies(config).catch((err: unknown) => logger.warn('restore: the older copies of what was replaced were not removed', { error: String(err) }));
    return { header, safety_copy: safety, set_aside: aside, tables: result.tables, rows: result.rows, tables_kept: result.kept_tables, erased_again: erasedAgain, erased_brought_back: broughtBack, env_file: Object.keys(plan.write).length ? opts.envFile ?? opts.writeEnvTo : null, plan, settings };
  } catch (err) {
    for (const back of undo.reverse()) back();
    throw err;
  } finally { await source.close(); }
}

const noteOf = (d: RestoreDone, id: string, askedBy: string | null): RestoreNote => ({
  ok: true, at: new Date().toISOString(), backup: { id, node_id: d.header.node_id, created_at: d.header.created_at }, asked_by: askedBy,
  safety_copy: d.safety_copy, set_aside: d.set_aside, tables: d.tables, rows: d.rows, settings_written: Object.keys(d.plan.write), env_file: d.env_file, settings_kept: d.plan.kept, settings_unwritten: d.plan.unwritable,
  machine_settings: [...d.settings.machine, ...d.settings.provider ?? []], tables_kept: d.tables_kept, erased_again: d.erased_again, problem: null,
});

/**
 * At start, before the database is opened: the restore somebody asked for on the page. It runs once.
 * When it fails the server starts on the data it had, and the page says what went wrong. Answers true
 * when a restore was done, so the start reads its settings again.
 */
export async function runPendingRestore(config: AimeatConfig, where: { envFile: string | null; writeEnvTo: string }): Promise<boolean> {
  const pending = readPending(config);
  if (!pending) return false;
  logger.warn(`Restore: ${pending.asked_by} asked for the backup ${pending.id} to be put back${pending.made_here === false ? '. Another server made that file' : ''}`);
  const failed = (problem: string): RestoreNote => ({
    ok: false, at: new Date().toISOString(), backup: { id: pending.id, node_id: '', created_at: '' }, asked_by: pending.asked_by, safety_copy: null, set_aside: null,
    tables: 0, rows: 0, settings_written: [], env_file: null, settings_kept: [], settings_unwritten: [], machine_settings: [], tables_kept: [], problem,
  });
  // Taken off first: a restore that ends the process must not run again at every start. The note that
  // stands meanwhile is what the page shows when it did.
  writeRestoreNote(config, failed('The server stopped while the backup was being put back. Look at the data: when it is not that of the backup, ask for the restore again.'));
  clearPending(config);
  try {
    const path = backupPath(config, pending.id);
    if (!path) throw new Error('the backup file is not in the backup folder any more');
    const done = await restoreNode(config, { path, key: pending.key ? Buffer.from(pending.key, 'hex') : undefined, expected: pending.digest, ...where });
    writeRestoreNote(config, noteOf(done, pending.id, pending.asked_by));
    logger.warn(`Restore: done. ${done.tables} tables and ${done.rows} rows are back from ${done.header.created_at}`);
    return true;
  } catch (err) {
    const problem = err instanceof Error ? err.message : String(err);
    logger.error(`Restore: not done, and nothing was changed. ${problem}`);
    writeRestoreNote(config, failed(problem));
    return false;
  }
}

/**
 * For the command line: from a path and a password. A restore that somebody asked for on the page before
 * and that still waits is withdrawn when this one succeeded: the next start would put it over this one.
 * `withdrawn` is the backup it named. When this one fails, that one still waits.
 */
export async function restoreFromFile(config: AimeatConfig, opts: Omit<RestoreOptions, 'key'> & { password?: string }): Promise<RestoreDone & { withdrawn: string | null }> {
  const { header } = await readBackupHeader(opts.path);
  const done = await restoreNode(config, { ...opts, key: await backupKeyFor(header, opts.password) });
  let withdrawn: string | null = null;
  try {
    withdrawn = readPending(config)?.id ?? null;
    clearPending(config);
  } catch (err) {
    // The data is restored, so this is no failed restore.
    logger.warn('Restore: a restore asked for on the page before may still wait, and the next start would put it over this one. Remove restore-pending.json from the backup folder before the start.', { error: String(err) });
  }
  writeRestoreNote(config, noteOf(done, basename(opts.path), null));
  return { ...done, withdrawn };
}
