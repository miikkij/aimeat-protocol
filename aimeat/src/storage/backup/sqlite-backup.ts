/**
 * @file src/storage/backup/sqlite-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A SQLite database of the node into a backup and back. The database is one file, so the
 *   backup holds that file: a consistent copy made with SQLite's own online backup, which includes
 *   what still sits in the write-ahead log.
 *
 *   WHILE THE NODE RUNS the copy is made in steps, so requests are answered in between. SQLite starts
 *   the copy again when another connection writes in the middle of it; on a node that never stops
 *   writing that would not end, so after a restart the rest goes in one step.
 *
 *   PUTTING IT BACK. The copy is written beside the database, checked, and renamed over it. The log
 *   files of the old database are removed first: they belong to the file that goes away, and SQLite
 *   would read them into the new one.
 * @structure writeSqliteBackup · sqliteIsEmpty · setSqliteAside · receiveSqlite · unpackSqlite · putSqliteInPlace
 * @usage await writeSqliteBackup(path, tempDir, { owner, key }, sink);
 * @version-history
 *   v1.1.0 — 2026-12-29 — unpackSqlite: the file of a backup beside a running server, for the restore of one account.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import type { BackupSink, DatabaseCounts, ProgressStep, RecordAt, StoredElsewhere } from './pg-backup.js';
import type { RestoreSource } from './pg-restore.js';

/** Pages of one step: about 20 MB, a few hundredths of a second. */
const STEP_PAGES = 5000;
const PIECE = 1024 * 1024;

function countRows(db: Database.Database): { tables: number; rows: number } {
  // The shadow tables of a full-text index are part of the file and not of what a person calls data.
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE '%\\_fts%' ESCAPE '\\'").all() as Array<{ name: string }>).map(r => r.name);
  let rows = 0;
  for (const n of names) rows += (db.prepare(`SELECT count(*) AS n FROM "${n.replace(/"/g, '""')}"`).get() as { n: number }).n;
  return { tables: names.length, rows };
}

/** What the files half needs to know, read from the same copy. */
function readElsewhere(db: Database.Database, at: RecordAt): Pick<DatabaseCounts, 'elsewhere' | 'record'> {
  const has = (table: string, column: string) => (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some(k => k.name === column);
  const elsewhere = has('storage_files', 'blobRef')
    ? db.prepare("SELECT blobRef AS ref, max(size) AS size, min(mimeType) AS type FROM storage_files WHERE blobRef LIKE 'node:%' GROUP BY 1 ORDER BY 1").all() as StoredElsewhere[]
    : [];
  const row = has('memory', 'ownerGaii') ? db.prepare('SELECT value FROM memory WHERE ownerGaii = ? AND key = ?').get(at.owner, at.key) as { value: string | null } | undefined : undefined;
  return { elsewhere, record: row?.value ? JSON.parse(row.value) as unknown : null };
}

/** Copy the database at `path` into `sink`. `tempDir` holds the copy while it is read. */
export async function writeSqliteBackup(path: string, tempDir: string, at: RecordAt, sink: BackupSink, onProgress: (p: ProgressStep) => void = () => { /* nobody watches */ }): Promise<DatabaseCounts> {
  const copy = join(tempDir, `copy-${randomBytes(6).toString('hex')}.db`);
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    let left = Infinity;
    let restarted = false;
    await db.backup(copy, {
      progress: ({ totalPages, remainingPages }) => {
        restarted ||= remainingPages > left;
        left = remainingPages;
        onProgress({ table: '', tables_done: totalPages - remainingPages, tables: totalPages, rows: 0 });
        return restarted ? Math.max(totalPages, 1) : STEP_PAGES;
      },
    });
    const c = new Database(copy, { readonly: true });
    let counts: { tables: number; rows: number };
    let files: Pick<DatabaseCounts, 'elsewhere' | 'record'>;
    try { counts = countRows(c); files = readElsewhere(c, at); } finally { c.close(); }
    const size = statSync(copy).size;
    await sink.entry({ t: 'sqlite', size, ...counts });
    for await (const piece of createReadStream(copy, { highWaterMark: PIECE }) as AsyncIterable<Buffer>) await sink.bytes(piece);
    return { ...counts, left_out: [], ...files };
  } finally {
    db.close();
    for (const end of ['', '-journal', '-wal', '-shm']) rmSync(copy + end, { force: true });
  }
}

/** True when there is no database at `path`, or one without a table. A damaged file is not empty. */
export function sqliteIsEmpty(path: string): boolean {
  if (!existsSync(path)) return true;
  const db = new Database(path, { readonly: true });
  try {
    return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get() === undefined;
  } catch (err) {
    if (/^SQLITE_(NOTADB|CORRUPT)/.test(String((err as { code?: unknown }).code))) return false;
    throw err;
  } finally { db.close(); }
}

/** Copy a database that cannot be read as one, file by file, so nothing of it is lost. */
export function setSqliteAside(path: string, to: string): void {
  for (const end of ['', '-wal', '-shm']) if (existsSync(path + end)) copyFileSync(path + end, to + end);
}

/** Write the backup's database file beside `path` and check it. Answers where it is. */
export async function receiveSqlite(path: string, size: number, source: RestoreSource): Promise<string> {
  const incoming = `${path}.restoring`;
  await unpackSqlite(incoming, size, source);
  try {
    const db = new Database(incoming, { readonly: true });
    try {
      const verdict = db.pragma('quick_check', { simple: true });
      if (verdict !== 'ok') throw new Error(`the database in the backup does not pass its check: ${String(verdict)}`);
    } finally { db.close(); }
    return incoming;
  } catch (err) {
    rmSync(incoming, { force: true });
    throw err;
  }
}

/**
 * Write the backup's database file to `incoming`. Nothing is left there when it is not whole. A running
 * server uses it as it is: SQLite's own check reads the whole file at once and would stop the server for as long.
 */
export async function unpackSqlite(incoming: string, size: number, source: RestoreSource): Promise<void> {
  mkdirSync(dirname(incoming), { recursive: true });
  rmSync(incoming, { force: true });
  const out = createWriteStream(incoming, { mode: 0o600 });
  try {
    for (let got = 0; got < size;) {
      const f = await source.next();
      if (f?.kind !== 'bytes' || got + f.data.length > size) throw new Error('the database in the backup is not whole');
      got += f.data.length;
      if (!out.write(f.data)) await once(out, 'drain');
    }
    out.end();
    await finished(out);
  } catch (err) {
    out.destroy();
    rmSync(incoming, { force: true });
    throw err;
  }
}

/**
 * Rename the received file over the database. The node must not have it open. What the present
 * database has only in its log is written into it first, so a stop between the two steps here leaves
 * it whole; the log must be gone before the rename, or the new database would read the old one's log.
 */
export function putSqliteInPlace(incoming: string, path: string): void {
  if (existsSync(path) && existsSync(`${path}-wal`)) {
    try {
      const db = new Database(path);
      try {
        const [state] = db.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>;
        if (state?.busy) throw new Error(`another program has the database ${path} open. Stop it, then restore again`);
      } finally { db.close(); }
    } catch (err) {
      // A damaged database has no log worth keeping: its files were copied as they are before this.
      if (!/^SQLITE_(NOTADB|CORRUPT)/.test(String((err as { code?: unknown }).code))) throw err;
    }
  }
  for (const end of ['-wal', '-shm']) rmSync(path + end, { force: true });
  renameSync(incoming, path);
  // The read-only check above can leave the log files of the copy behind.
  for (const end of ['-wal', '-shm']) rmSync(incoming + end, { force: true });
}
