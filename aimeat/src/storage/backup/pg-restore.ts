/**
 * @file src/storage/backup/pg-restore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Puts a PostgreSQL backup back: the node's tables are replaced with the backup's, whole.
 *
 *   ALL OR NOTHING. Dropping the present tables, making the backup's and loading every row happen in
 *   one transaction. Anything that goes wrong rolls it back, and the database is what it was before.
 *   The rows of every table are counted against the backup before the commit.
 *
 *   WHAT IS DROPPED. The tables the backup holds, and the tables this server version's migrations
 *   create (a table from a later version than the backup would keep today's rows beside yesterday's).
 *   A table that is neither is somebody else's: it stays, and the result names it.
 *
 *   THE ORDER. Tables without keys, then rows, then keys, indexes and foreign keys, then triggers. A
 *   trigger that keeps totals must not count the rows of a backup that holds the totals already.
 * @structure RestoreSource · PgRestoreResult · PgRestoreProblem · migrationTables ·
 *   databaseIsEmpty · readBytes · newerThanThisServer · restorePg
 * @usage await restorePg(url, schema, source, { keep: { nodeId }, beforeCommit });
 * @version-history
 *   v1.1.0 — 2026-12-25 — Every right that ended since the backup stays ended (revocations.ts).
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { logger } from '../../utils/logger.js';
import { connectForBackup, fixTextForm } from './pg-backup.js';
import { quoteIdent, quoteLiteral, type PgSchema } from './pg-schema.js';
import { keepRevocationsPg, type KeepOptions } from './revocations.js';

/** The frames of the database half, from its `postgres` entry on (services/node-backup/container.ts). */
export type RestoreFrame = { kind: 'entry'; value: Record<string, unknown> & { t: string } } | { kind: 'bytes'; data: Buffer };
/** Answers the next frame, or null at the end. `peek` leaves it for the next reader. */
export interface RestoreSource { next(): Promise<RestoreFrame | null>; peek(): Promise<RestoreFrame | null> }

export interface PgRestoreResult { tables: number; rows: number; kept_tables: string[] }

/** A reason a restore cannot run on this database, said before anything is changed. */
export class PgRestoreProblem extends Error {
  constructor(message: string) { super(message); this.name = 'PgRestoreProblem'; }
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'providers', 'postgres-kysely', 'migrations');
const LEDGER = '_kysely_migrations';
/** Rows of one INSERT carry about this much text. */
const INSERT_BYTES = 4 * 1024 * 1024;

const migrationFiles = () => readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql'));

/** Every table a migration of this version creates. */
export function migrationTables(): Set<string> {
  const names = new Set<string>([LEDGER]);
  for (const f of migrationFiles()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8').replace(/--.*$/gm, '');
    for (const m of sql.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|([A-Za-z_][\w$]*))/gi)) names.add(m[1] ?? m[2].toLowerCase());
  }
  return names;
}

const tablesNow = async (c: pg.ClientBase): Promise<string[]> =>
  (await c.query<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind IN ('r', 'p') ORDER BY 1")).rows.map(r => r.name);

/** True when the database holds none of the node's tables, so there is nothing to keep a copy of. */
export async function databaseIsEmpty(url: string): Promise<boolean> {
  const c = await connectForBackup(url);
  try {
    const known = migrationTables();
    return !(await tablesNow(c)).some(t => known.has(t));
  } finally { await c.end(); }
}

/** A definition PostgreSQL wrote names the schema it was read in; the restore may run in another one. */
function inSchema(ddl: string, from: string, to: string): string {
  if (from === to) return ddl;
  const plain = /^[a-z_][a-z0-9_$]*$/.test(from) ? [`${from}.`, `${quoteIdent(from)}.`] : [`${quoteIdent(from)}.`];
  // The first mention is the object itself or its table; a function's body is left as it is.
  for (const p of plain) {
    const at = ddl.indexOf(p);
    if (at >= 0) return ddl.slice(0, at) + `${quoteIdent(to)}.` + ddl.slice(at + p.length);
  }
  return ddl;
}

async function dropNodeTables(c: pg.ClientBase, s: PgSchema): Promise<string[]> {
  const known = migrationTables();
  for (const t of s.tables) known.add(t.name);
  const kept: string[] = [];
  for (const t of await tablesNow(c)) {
    if (known.has(t)) await c.query(`DROP TABLE IF EXISTS ${quoteIdent(t)} CASCADE`);
    else kept.push(t);
  }
  for (const q of s.sequences) await c.query(`DROP SEQUENCE IF EXISTS ${quoteIdent(q.name)} CASCADE`);
  for (const f of s.functions) await c.query(`DROP FUNCTION IF EXISTS ${f.signature} CASCADE`);
  for (const e of s.enums) await c.query(`DROP TYPE IF EXISTS ${quoteIdent(e.name)} CASCADE`);
  return kept;
}

async function createTables(c: pg.ClientBase, s: PgSchema, here: string): Promise<void> {
  for (const e of s.enums) await c.query(`CREATE TYPE ${quoteIdent(e.name)} AS ENUM (${e.labels.map(quoteLiteral).join(', ')})`);
  for (const q of s.sequences) {
    if (q.type === 'identity') continue;
    await c.query(`CREATE SEQUENCE ${quoteIdent(q.name)} AS ${q.type} INCREMENT ${q.increment} MINVALUE ${q.min} MAXVALUE ${q.max} START ${q.start}${q.cycle ? ' CYCLE' : ''}`);
  }
  for (const f of s.functions) await c.query(inSchema(f.ddl, s.schema, here));
  for (const t of s.tables) {
    const cols = t.columns.map(k => `${quoteIdent(k.name)} ${k.ddl}`).join(',\n  ');
    await c.query(`CREATE ${t.unlogged ? 'UNLOGGED ' : ''}TABLE ${quoteIdent(t.name)} (\n  ${cols}\n)`);
  }
}

async function finishTables(c: pg.ClientBase, s: PgSchema, here: string): Promise<void> {
  const keys = s.constraints.filter(k => k.type !== 'f');
  const foreign = s.constraints.filter(k => k.type === 'f');
  const add = (k: PgSchema['constraints'][number]) => c.query(`ALTER TABLE ${quoteIdent(k.table)} ADD CONSTRAINT ${quoteIdent(k.name)} ${k.ddl}`);
  for (const k of keys) await add(k);
  for (const i of s.indexes) await c.query(inSchema(i.ddl, s.schema, here));
  for (const k of foreign) await add(k);
  for (const q of s.sequences) {
    const name = q.type === 'identity' && q.ownedBy
      ? (await c.query<{ n: string }>('SELECT pg_get_serial_sequence($1, $2) AS n', [quoteIdent(q.ownedBy.table), q.ownedBy.column])).rows[0].n
      : quoteIdent(q.name);
    if (q.type !== 'identity' && q.ownedBy) await c.query(`ALTER SEQUENCE ${name} OWNED BY ${quoteIdent(q.ownedBy.table)}.${quoteIdent(q.ownedBy.column)}`);
    await c.query('SELECT setval($1::regclass, $2::bigint, $3)', [name, q.last, q.called]);
  }
  for (const t of s.triggers) await c.query(inSchema(t.ddl, s.schema, here));
}

/** Reads the rows of one table and writes them. Answers how many there were. */
async function loadTable(c: pg.ClientBase, s: PgSchema, name: string, source: RestoreSource): Promise<number> {
  const table = s.tables.find(t => t.name === name);
  if (!table) throw new Error(`the backup has rows for a table it does not describe: ${name}`);
  const cols = table.columns.filter(k => !k.generated);
  const names = cols.map(k => quoteIdent(k.name)).join(', ');
  const many = `INSERT INTO ${quoteIdent(name)} (${names}) OVERRIDING SYSTEM VALUE SELECT ${cols.map((k, i) => `u.c${i}::${k.type}`).join(', ')} FROM unnest(${cols.map((_, i) => `$${i + 1}::text[]`).join(', ')}) AS u(${cols.map((_, i) => `c${i}`).join(', ')})`;
  const insert = async (rows: Array<Array<string | null>>) => { await c.query(many, cols.map((_, i) => rows.map(r => r[i]))); };
  let held: Array<Array<string | null>> = [];
  let size = 0;
  let total = 0;
  const flush = async () => { if (held.length) await insert(held); held = []; size = 0; };
  for (;;) {
    const f = await source.next();
    if (!f || f.kind !== 'entry') throw new Error(`the rows of ${name} end without their count`);
    if (f.value.t === 'rows') {
      const rows = f.value.rows as Array<Array<string | null>>;
      total += rows.length;
      if (cols.length === 0) { for (let i = 0; i < rows.length; i++) await c.query(`INSERT INTO ${quoteIdent(name)} DEFAULT VALUES`); continue; }
      for (const r of rows) { held.push(r); for (const v of r) size += v?.length ?? 0; }
      if (size >= INSERT_BYTES) await flush();
      continue;
    }
    if (f.value.t === 'row') {
      const row = f.value.row as Array<string | null>;
      const values: Array<string | Buffer | null> = [...row];
      for (const [at, length] of f.value.bytes as Array<[number, number]>) values[at] = await readBytes(source, length);
      await c.query(`INSERT INTO ${quoteIdent(name)} (${names}) OVERRIDING SYSTEM VALUE VALUES (${cols.map((k, i) => (k.bytes ? `$${i + 1}::bytea` : `$${i + 1}::text::${k.type}`)).join(', ')})`, values);
      total++;
      continue;
    }
    if (f.value.t !== 'table-end') throw new Error(`unexpected entry in the rows of ${name}: ${f.value.t}`);
    await flush();
    const written = Number((await c.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${quoteIdent(name)}`)).rows[0].n);
    if (total !== f.value.rows || written !== total) throw new Error(`${name}: the backup says ${String(f.value.rows)} rows, ${written} were written`);
    return total;
  }
}

/** The bytes that follow an entry, put together. */
export async function readBytes(source: RestoreSource, length: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(length);
  for (let at = 0; at < length;) {
    const f = await source.next();
    if (f?.kind !== 'bytes' || at + f.data.length > length) throw new Error('the bytes of a value are not whole');
    at += f.data.copy(out, at);
  }
  return out;
}

/** Why this server cannot take a backup's database, or null: it knows migrations this version does not. */
export function newerThanThisServer(ledger: string[]): string | null {
  const known = new Set(migrationFiles());
  const unknown = ledger.filter(f => !known.has(f));
  return unknown.length ? `This backup was made with a newer server: its database has ${unknown.length} change(s) this version does not know (${unknown[0]}). Update this server first, then restore.` : null;
}

/**
 * Replace the node's tables in the database at `url` with the backup's. `source` stands at the frame
 * after the `postgres` entry. `beforeCommit` runs when every row is in place and nothing is final yet;
 * when it throws, the database stays as it was.
 */
export async function restorePg(url: string, schema: PgSchema, source: RestoreSource, opts: {
  /** The node the database is of, and what it has in common with the backup (revocations.ts). */
  keep: KeepOptions; beforeCommit?: () => Promise<void>; onTable?: (name: string, done: number, of: number) => void;
}): Promise<PgRestoreResult> {
  const c = await connectForBackup(url);
  try {
    await c.query('BEGIN');
    // A server that still runs holds its tables only for a moment at a time; a lock that is not had in
    // half a minute belongs to something that does not let go.
    await c.query("SET LOCAL lock_timeout = '30s'");
    await c.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    await c.query('SET LOCAL check_function_bodies = off');
    await fixTextForm(c);
    const here = (await c.query<{ s: string | null }>('SELECT current_schema() AS s')).rows[0].s;
    if (!here) throw new PgRestoreProblem('The database has no schema this server may write to. Check the database user\'s rights, then restore again.');
    const revokeAgain = await keepRevocationsPg(c, opts.keep);
    const kept = await dropNodeTables(c, schema);
    await createTables(c, schema, here);
    let tables = 0;
    let rows = 0;
    for (;;) {
      const f = await source.peek();
      if (f?.kind !== 'entry' || f.value.t !== 'table') break;
      await source.next();
      opts.onTable?.(String(f.value.name), tables, schema.tables.length);
      const n = await loadTable(c, schema, String(f.value.name), source);
      if (f.value.name === LEDGER) {
        const names = (await c.query<{ name: string }>(`SELECT name FROM ${quoteIdent(LEDGER)}`)).rows.map(r => r.name);
        const newer = newerThanThisServer(names);
        if (newer) throw new PgRestoreProblem(newer);
      }
      rows += n;
      tables++;
    }
    if (tables !== schema.tables.length) throw new Error(`the backup describes ${schema.tables.length} tables and holds the rows of ${tables}`);
    await finishTables(c, schema, here);
    await revokeAgain();
    await opts.beforeCommit?.();
    await c.query('COMMIT');
    // The planner knows nothing of tables this new; without it the first minutes are slow. The data is
    // in place whether this works or not, and the database does it by itself later.
    await c.query('ANALYZE').catch((err: unknown) => logger.warn('restore: the database statistics were not refreshed', { error: String(err) }));
    return { tables, rows, kept_tables: kept };
  } catch (err) {
    // The error that stopped the restore is the one to report; a failed rollback ends with the connection.
    // eslint-disable-next-line aimeat/no-silent-catch -- the caller throws the real error right after this
    await c.query('ROLLBACK').catch(() => { /* the connection ends below, and the transaction with it */ });
    throw err;
  } finally {
    await c.end();
  }
}
