/**
 * @file src/storage/backup/pg-backup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads a whole PostgreSQL database of the node into a backup, while the node runs.
 *
 *   ONE MOMENT. Everything is read inside one REPEATABLE READ, READ ONLY transaction, so the backup is
 *   the database as it was at one instant, however long the reading takes. Writers are not blocked.
 *
 *   VALUES TRAVEL AS TEXT. Every column is read as PostgreSQL's own text form and written back with a
 *   cast to its type, so nothing passes through a JavaScript number or Date on the way. The connection
 *   works in UTC and in the ISO date style, on both sides.
 *
 *   LARGE BYTES GO IN PIECES. A `bytea` value over BYTES_INLINE is read with substring, a piece at a
 *   time: one 700 MB value in one answer is more than the driver can turn into a string.
 * @structure BackupSink · StoredElsewhere · DatabaseCounts · ProgressStep · connectForBackup · fixTextForm · writePgBackup
 * @usage const counts = await writePgBackup(url, { owner, key }, sink, onProgress);
 * @version-history
 *   v1.1.0 — 2026-12-29 — fixTextForm for a whole session, for the restore of one account.
 *   v1.0.2 — 2026-12-26 — The size of a file in a file store is whole at 2 GiB and more (migration 0204).
 *   v1.0.1 — 2026-12-25 — The backup's connection has TCP keepalive.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import pg from 'pg';
import { KEEPALIVE } from '../providers/postgres-kysely/pool-limits.js';
import { STORED_FILE_SIZE } from '../providers/postgres-kysely/stored-file-size.js';
import { readPgSchema, quoteIdent, type PgTable } from './pg-schema.js';

/** Where the parts of a backup go (services/node-backup/container.ts BackupWriter). */
export interface BackupSink {
  entry(value: Record<string, unknown>): Promise<void>;
  bytes(data: Buffer): Promise<void>;
}

/** A file whose bytes the node keeps in a file store of its own instead of the database. */
export interface StoredElsewhere { ref: string; size: number; type: string }

/** Where the node's record of its named file stores is (services/file-store/node-file-stores.ts). */
export interface RecordAt { owner: string; key: string }

/** What the database half of a backup held. */
export interface DatabaseCounts {
  tables: number;
  rows: number;
  left_out: string[];
  /** Files whose rows are in the database and whose bytes are in one of the node's file stores. */
  elsewhere: StoredElsewhere[];
  /** The value of the record `RecordAt` names, or null. */
  record: unknown;
}

export interface ProgressStep { table: string; tables_done: number; tables: number; rows: number }

/** A `bytea` value up to this size travels in its row; a larger one follows the row in pieces. */
const BYTES_INLINE = 64 * 1024;
const PIECE = 8 * 1024 * 1024;
/** Rows of one fetch add up to about this much text, and never more rows than this. */
const BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_ROWS = 500;

/**
 * One connection outside the node's pool: the pool ends a statement after two minutes, and a backup of
 * a large table is not a stalled statement.
 */
export async function connectForBackup(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url, statement_timeout: 0, ...KEEPALIVE });
  // The query that was running rejects with the same error; without a listener it would end the process.
  client.on('error', () => { /* reported by the query it interrupted */ });
  await client.connect();
  return client;
}

/** For the open transaction, or for the whole session: fix how values are written as text, so the text means the same when it is read back. */
export async function fixTextForm(c: pg.ClientBase, reach: 'transaction' | 'session' = 'transaction'): Promise<void> {
  const set = reach === 'session' ? 'SET SESSION' : 'SET LOCAL';
  await c.query(`${set} TimeZone = 'UTC'`);
  await c.query(`${set} DateStyle = 'ISO, YMD'`);
  await c.query(`${set} IntervalStyle = 'postgres'`);
  await c.query(`${set} extra_float_digits = 3`);
  await c.query(`${set} bytea_output = 'hex'`);
}

/** `CASE` keeps a large value out of the row; its length says that pieces follow. */
function selectList(t: PgTable): string {
  const cols = t.columns.filter(k => !k.generated).map(k => {
    const q = quoteIdent(k.name);
    return k.bytes ? `CASE WHEN octet_length(${q}) > ${BYTES_INLINE} THEN 'len:' || octet_length(${q}) ELSE ${q}::text END` : `${q}::text`;
  });
  return ['ctid::text', ...cols].map((c, i) => `${c} AS c${i}`).join(', ');
}

async function writeTable(c: pg.Client, t: PgTable, sink: BackupSink, onRows: (n: number) => void): Promise<number> {
  const cols = t.columns.filter(k => !k.generated);
  await sink.entry({ t: 'table', name: t.name, columns: cols.map(k => k.name) });
  const from = quoteIdent(t.name);
  await c.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT ${selectList(t)} FROM ONLY ${from}`);
  let total = 0;
  let take = t.estimate > 0 ? Math.min(BATCH_ROWS, Math.max(1, Math.floor(BATCH_BYTES / (t.size / t.estimate + 1)))) : 100;
  for (;;) {
    const r = await c.query<Array<string | null>>({ text: `FETCH ${take} FROM backup_rows`, rowMode: 'array' });
    if (r.rows.length === 0) break;
    let batch: Array<Array<string | null>> = [];
    let size = 0;
    const flush = async () => { if (batch.length) await sink.entry({ t: 'rows', rows: batch }); batch = []; };
    for (const [ctid, ...row] of r.rows) {
      for (const v of row) size += v?.length ?? 0;
      const large = cols.flatMap((k, i) => (k.bytes && row[i]?.startsWith('len:') ? [{ at: i, name: k.name, length: Number(row[i]!.slice(4)) }] : []));
      if (large.length === 0) { batch.push(row); continue; }
      await flush();
      for (const l of large) row[l.at] = null;
      await sink.entry({ t: 'row', row, bytes: large.map(l => [l.at, l.length]) });
      for (const l of large) {
        for (let at = 0; at < l.length; at += PIECE) {
          const piece = await c.query<{ piece: Buffer }>(`SELECT substring(${quoteIdent(l.name)} from $1 for $2) AS piece FROM ONLY ${from} WHERE ctid = $3::tid`, [at + 1, PIECE, ctid]);
          await sink.bytes(piece.rows[0].piece);
        }
      }
    }
    await flush();
    total += r.rows.length;
    onRows(r.rows.length);
    // The rows of one table differ in size, so the next fetch is measured on this one.
    take = Math.min(BATCH_ROWS, Math.max(1, Math.min(take * 4, Math.floor((BATCH_BYTES * r.rows.length) / (size + 1)))));
  }
  await c.query('CLOSE backup_rows');
  await sink.entry({ t: 'table-end', name: t.name, rows: total });
  return total;
}

/** What the files half needs to know, read in the same snapshot. A database from before migration 0121 has no `blobRef`, one from before 0204 no `sizeBytes`. */
async function readElsewhere(c: pg.Client, tables: PgTable[], at: RecordAt): Promise<Pick<DatabaseCounts, 'elsewhere' | 'record'>> {
  const has = (table: string, column: string) => tables.some(t => t.name === table && t.columns.some(k => k.name === column));
  const size = has('StorageFile', 'sizeBytes') ? STORED_FILE_SIZE : '"size"';
  const elsewhere = has('StorageFile', 'blobRef')
    ? (await c.query<{ ref: string; size: string; type: string }>(`SELECT "blobRef" AS ref, max(${size})::text AS size, min("mimeType") AS type FROM "StorageFile" WHERE "blobRef" LIKE 'node:%' GROUP BY 1 ORDER BY 1`)).rows
    : [];
  const record = has('Memory', 'ownerGaii')
    ? (await c.query<{ value: unknown }>('SELECT "value" FROM "Memory" WHERE "ownerGaii" = $1 AND "key" = $2', [at.owner, at.key])).rows[0]?.value ?? null
    : null;
  return { elsewhere: elsewhere.map(f => ({ ref: f.ref, size: Number(f.size), type: f.type })), record };
}

/** Read the database at `url` into `sink`. */
export async function writePgBackup(url: string, at: RecordAt, sink: BackupSink, onProgress: (p: ProgressStep) => void = () => { /* nobody watches */ }): Promise<DatabaseCounts> {
  const c = await connectForBackup(url);
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    await fixTextForm(c);
    const schema = await readPgSchema(c);
    await sink.entry({ t: 'postgres', schema });
    let rows = 0;
    for (const [i, t] of schema.tables.entries()) {
      const step = () => onProgress({ table: t.name, tables_done: i, tables: schema.tables.length, rows });
      step();
      await writeTable(c, t, sink, (n) => { rows += n; step(); });
    }
    const files = await readElsewhere(c, schema.tables, at);
    await c.query('COMMIT');
    return { tables: schema.tables.length, rows, left_out: schema.left_out, ...files };
  } finally {
    await c.end();
  }
}
