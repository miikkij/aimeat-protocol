/**
 * @file src/cli/node-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat backup [FILE]` and `aimeat restore <FILE>`: the whole server in one file, made
 *   and put back from the server's own command line (services/node-backup/).
 *
 *   ON THE SERVER both read the configured database themselves and need no sign-in: whoever runs a
 *   command here reads the database and the .env anyway. A backup is taken while the server runs. A
 *   restore needs it stopped, and says so when it answers on its port.
 *
 *   FROM ANOTHER MACHINE (--url) both use the operator's own token and the routes under
 *   /v1/admin/backups. The file then travels, so it has a password.
 * @structure backupHere · restoreHere · backupFrom · restoreTo · isWholeBackup
 * @usage process.exit(await backupHere(config, { file, password, envFile }));
 * @version-history
 *   v1.2.0 — 2027-01-02 — restore --with-erased-accounts, on the server only.
 *   v1.1.0 — 2026-12-25 — A short password is refused before a backup over the network and warned about on
 *     the server; a refused download says the server's reason; a restore says which waiting one it withdrew.
 *   v1.0.1 — 2026-12-25 — A backup folder that cannot be made is said as "Backup not made", not as a stack trace.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AimeatConfig } from '../config.js';
import { BackupFileError, backupPasswordProblem, readBackupHeader } from '../services/node-backup/container.js';
import { createBackup } from '../services/node-backup/create.js';
import { backupDir, backupFileName } from '../services/node-backup/folder.js';
import { restoreFromFile } from '../services/node-backup/restore.js';
import { PRIVATE_FILE_MODE } from '../utils/private-file.js';
import { TOKEN_HELP, answerOf, refusal, call, type Answer } from './backup-restore.js';

export const BACKUP_PASSWORD_ENV = 'AIMEAT_BACKUP_PASSWORD';
const PASSWORD_HELP = `Give the password with ${BACKUP_PASSWORD_ENV}=<password> or --password <password>.`;

const inWords = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const size = (n: number): string => (n < 1024 * 1024 ? `${Math.ceil(n / 1024)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

/** False for the JSON file `aimeat backup` wrote before version 5: its restore is cli/backup-restore.ts. */
export async function isWholeBackup(file: string): Promise<boolean> {
  try { await readBackupHeader(file); return true; } catch (err) {
    return !(err instanceof BackupFileError && err.code === 'NOT_A_BACKUP');
  }
}

/** Make a backup of this server into `file`, or into the backup folder. Returns the exit code. */
export async function backupHere(config: AimeatConfig, opts: { file?: string; password?: string; envFile: string | null }): Promise<number> {
  try {
    const path = opts.file ? resolve(opts.file) : join(backupDir(config), backupFileName('made', config.nodeId, new Date()));
    const { summary, size: bytes } = await createBackup(config, { path, password: opts.password, envFile: opts.envFile });
    console.log(`Backup made: ${path} (${size(bytes)})`);
    console.log(`  It holds the whole server: ${summary.tables} tables with ${summary.rows} rows, ${summary.files} separately stored files, the server's key and its settings.`);
    if (summary.missing_files.length) console.log(`  ${summary.missing_files.length} file(s) named in the database were already gone from their store: ${summary.missing_files.slice(0, 5).join(', ')}`);
    if (summary.left_out.length) console.log(`  Not the server's own, so not in the backup: ${summary.left_out.join(', ')}`);
    console.log(opts.password
      ? '  The restore asks for the password. Without it nobody can open the file.'
      : `  The file has no password and holds the keys of the server. Keep it as you keep the .env file, or make one with a password: ${PASSWORD_HELP}`);
    // A warning and no refusal: a scheduled backup with a short password goes on being made.
    const weak = opts.password ? backupPasswordProblem(opts.password) : null;
    if (weak) console.warn(`  WARNING: the password is short. ${weak}`);
    console.log(`  Put it back with: aimeat restore "${path}"`);
    return 0;
  } catch (err) {
    console.error(`Backup not made: ${inWords(err)}`);
    return 1;
  }
}

/** Whether a server answers on the port of this configuration. */
async function isRunning(config: AimeatConfig): Promise<boolean> {
  // No answer is the answer: nothing listens there, so the server is stopped.
  return fetch(`http://localhost:${config.port}/v1/health`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
}

/** Put a backup back on this server. Returns the exit code. */
export async function restoreHere(config: AimeatConfig, opts: { file: string; password?: string; envFile: string | null; writeEnvTo: string; withErasedAccounts?: boolean }): Promise<number> {
  if (!existsSync(opts.file)) { console.error(`Restore not done: there is no file ${opts.file}`); return 1; }
  if (await isRunning(config)) {
    console.error(`Restore not done: the server is running on port ${config.port}. Stop it, run the restore again, then start it. Or restore on its Maintenance page: ${config.baseUrl}/v1/admin?tab=maintenance`);
    return 1;
  }
  try {
    const done = await restoreFromFile(config, { path: resolve(opts.file), password: opts.password, envFile: opts.envFile, writeEnvTo: opts.writeEnvTo, withErasedAccounts: opts.withErasedAccounts, say: line => console.log(`  ${line}`) });
    console.log(`Restored: this is the server ${done.header.node_id} as it was on ${done.header.created_at}, ${done.tables} tables with ${done.rows} rows.`);
    if (done.safety_copy) console.log(`  What was here before is in ${join(backupDir(config), done.safety_copy)}. To go back: aimeat restore "${join(backupDir(config), done.safety_copy)}"`);
    if (done.set_aside) console.log(`  The database that was here could not be read. Its file is kept: ${done.set_aside}`);
    const written = Object.keys(done.plan.write);
    if (written.length) console.log(`  Settings written into ${opts.envFile ?? opts.writeEnvTo}: ${written.join(', ')}`);
    if (done.plan.kept.length) console.log(`  This server has its own value for these, and kept it: ${done.plan.kept.join(', ')}`);
    if (done.plan.unwritable.length) console.log(`  Set these by hand, a .env file cannot hold their values: ${done.plan.unwritable.join(', ')}`);
    if (done.settings.machine.length) console.log(`  The old server also had these settings of its own machine. Set them here if this server needs them: ${done.settings.machine.join(', ')}`);
    if (done.erased_again) console.log(`  Accounts in the backup that were erased after it was made: ${done.erased_again}. Nobody can sign in with them, and the next start erases them again. If an erasure was a mistake, run the same command with --with-erased-accounts.`);
    if (done.erased_brought_back.length) console.log(`  Accounts that were erased after the backup and are back with their data: ${done.erased_brought_back.join(', ')}. A person who asked for the erasure has a right to it: erase that account again.`);
    else if (opts.withErasedAccounts) console.log('  No account of the backup was erased after it, so --with-erased-accounts changed nothing.');
    if (done.tables_kept.length) console.log(`  Tables that are not the server's were left as they are: ${done.tables_kept.join(', ')}`);
    if (done.withdrawn) console.log(`  The restore of ${done.withdrawn} that was asked for on the Maintenance page and waited for the next start is withdrawn. To do it all the same, ask for it again.`);
    console.log('  Start the server: aimeat start');
    return 0;
  } catch (err) {
    console.error(`Restore not done, and nothing was changed: ${inWords(err)}`);
    if (err instanceof BackupFileError && err.code === 'PASSWORD_REQUIRED') console.error(`  ${PASSWORD_HELP}`);
    return 1;
  }
}

// ── Over the network ─────────────────────────────────────────────────

interface View {
  backups?: Array<{ id: string; size: number }>;
  running?: { id: string } | null;
  last_problem?: { id: string; code: string; message: string } | null;
  restore_waiting?: boolean;
  last_restore?: { ok: boolean; at: string; problem: string | null; backup: { id: string } | null } | null;
}

/** The command has no live stream, so it asks until the job it started is over. Null when it went well. */
async function jobProblem(api: Api, id: string): Promise<{ code: string; message: string } | null> {
  for (;;) {
    await wait(1000);
    const r = await api('GET', '');
    if (!r.ok) throw new Error(refusal('Reading the backups', r));
    const v = r.body?.data as View;
    if (v.running?.id === id) continue;
    return v.last_problem?.id === id ? v.last_problem : null;
  }
}

type Api = (method: string, path: string, body?: unknown) => Promise<Answer>;
const apiOf = (baseUrl: string, token: string): Api => (method, path, body) => call(`${baseUrl}/v1/admin/backups${path}`, {
  method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
  ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

/** Make a backup on a running server and bring it here. Returns the exit code. */
export async function backupFrom(opts: { baseUrl: string; token: string; file?: string; password?: string }): Promise<number> {
  if (!opts.token) { console.error(`aimeat backup --url needs an operator token. ${TOKEN_HELP}`); return 1; }
  if (!opts.password) { console.error(`Backup not made: a backup that leaves the server needs a password. ${PASSWORD_HELP}`); return 1; }
  // Asked before the server makes a backup that its download would then refuse.
  const weak = backupPasswordProblem(opts.password);
  if (weak) { console.error(`Backup not made: ${weak}`); return 1; }
  const api = apiOf(opts.baseUrl, opts.token);
  let part: string | null = null;
  try {
    const made = await api('POST', '', {});
    if (!made.ok) { console.error(`${refusal('Backup', made)}\n  No file was written.`); return 1; }
    const id = String((made.body?.data as { id?: unknown }).id);
    const problem = await jobProblem(api, id);
    if (problem) { console.error(`Backup not made: ${problem.message}`); return 1; }
    const file = resolve(opts.file ?? id);
    part = `${file}.part`;
    const resp = await fetch(`${opts.baseUrl}/v1/admin/backups/${encodeURIComponent(id)}/download`, {
      method: 'POST', headers: { Authorization: `Bearer ${opts.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: opts.password }),
    });
    if (!resp.ok || !resp.body) { console.error(`Backup made on the server as ${id}, but not downloaded. ${refusal('The download', await answerOf(resp))}`); return 1; }
    await pipeline(Readable.fromWeb(resp.body as import('node:stream/web').ReadableStream), createWriteStream(part, { mode: PRIVATE_FILE_MODE }));
    renameSync(part, file);
    console.log(`Backup written to ${file} (${size(statSync(file).size)}). It holds the whole server, and the restore asks for the password.`);
    console.log(`  A copy is also on the server: ${id}`);
    return 0;
  } catch (err) {
    if (part) rmSync(part, { force: true });
    console.error(`Backup failed: ${inWords(err)}. No file was written.`);
    return 1;
  }
}

/** Send a backup to a running server and put it back there. Returns the exit code. */
export async function restoreTo(opts: { baseUrl: string; token: string; file: string; password?: string; code?: string }): Promise<number> {
  if (!opts.token) { console.error(`aimeat restore --url needs an operator token. ${TOKEN_HELP}`); return 1; }
  const api = apiOf(opts.baseUrl, opts.token);
  try {
    const { header } = await readBackupHeader(opts.file);
    const up = await api('POST', '/uploads', {});
    if (!up.ok) { console.error(`${refusal('Restore', up)}\n  Nothing was changed.`); return 1; }
    const { upload_id: upload, part_bytes: partBytes } = up.body?.data as { upload_id: string; part_bytes: number };
    let sent = 0;
    for await (const part of createReadStream(opts.file, { highWaterMark: partBytes }) as AsyncIterable<Buffer>) {
      const r = await call(`${opts.baseUrl}/v1/admin/backups/uploads/${upload}?offset=${sent}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${opts.token}`, 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(part),
      });
      if (!r.ok) { console.error(`${refusal('Sending the file', r)}\n  Nothing was changed.`); return 1; }
      sent += part.length;
    }
    const got = await api('POST', `/uploads/${upload}/finish`, {});
    if (!got.ok) { console.error(`${refusal('Restore', got)}\n  Nothing was changed.`); return 1; }
    const id = String((got.body?.data as { id?: unknown }).id);
    const asked = await api('POST', `/${encodeURIComponent(id)}/restore`, { confirm: header.node_id, password: opts.password, code: opts.code });
    if (!asked.ok) { console.error(`${refusal('Restore', asked)}\n  Nothing was changed.`); return 1; }
    const problem = await jobProblem(api, id).catch(() => null); // eslint-disable-line aimeat/no-silent-catch -- the server that restarts stops answering, which is the restore going on
    if (problem) {
      console.error(`Restore not done, and nothing was changed: ${problem.message}`);
      if (problem.code === 'CODE_REQUIRED') console.error('  Run the same command again with --code <the code>.');
      return 1;
    }
    console.log(`The server took the backup of ${header.node_id} and restarts to put it back. Its Maintenance page says how it went: ${opts.baseUrl}/v1/admin?tab=maintenance`);
    return 0;
  } catch (err) {
    console.error(`Restore failed: ${inWords(err)}`);
    return 1;
  }
}
