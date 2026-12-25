/**
 * @file src/storage/backup/rights-db.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One table interface over both databases, for the part of a restore that keeps ended rights
 *   ended (ended-rights-apply.ts). It reads and writes named columns of a table that may not exist, or
 *   may lack a column: the present database and the backup can come from two versions of the server.
 *
 *   THE VALUES. PostgreSQL hands every value over as text and takes it back through a cast to the
 *   column's own type, inside a transaction with a fixed text form (pg-backup.ts fixTextForm), so a value
 *   read before the restore is written after it unchanged. SQLite hands over what it stores.
 * @structure Value · Row · Column · RightsDb · pgRights · sqliteRights
 * @usage const db = pgRights(client); await db.rows('Session', ['sessionId', 'revoked']);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: a restore keeps every ended right ended.
 */
import type pg from 'pg';
import type Database from 'better-sqlite3';
import { logger } from '../../utils/logger.js';
import { quoteIdent } from './pg-schema.js';

export type Value = string | number | bigint | Buffer | null;
export type Row = Record<string, Value>;
/** `required`: an insert must name it, because it takes no null and has no value of its own. */
export interface Column { type: string; required: boolean }

export interface RightsDb {
  /** Which of a right's two table names this database uses: 0 PostgreSQL, 1 SQLite. */
  readonly side: 0 | 1;
  /** The columns of a table, empty when the database has no such table. */
  columns(table: string): Promise<Map<string, Column>>;
  rows(table: string, cols: string[], where?: string): Promise<Row[]>;
  /** Set columns of the one row the key names. */
  update(table: string, key: Row, set: Row): Promise<void>;
  remove(table: string, key: Row): Promise<void>;
  /** Add a row; one that is there already stays as it is. */
  insert(table: string, row: Row): Promise<void>;
  flag(on: boolean): Value;
}

/**
 * A value that another row holds under a unique index must not stop a restore. The columns are then
 * written one at a time, so only the one that collides is left as the backup has it.
 */
async function eachOnItsOwn(table: string, set: Row, write: (part: Row) => Promise<void>, collided: (err: unknown) => boolean): Promise<void> {
  try { await write(set); } catch (err) {
    if (!collided(err)) throw err;
    for (const [column, value] of Object.entries(set)) {
      try { await write({ [column]: value }); } catch (one) {
        if (!collided(one)) throw one;
        logger.warn('restore: a value of the replaced database is held by another row of the backup, so the backup\'s value stays', { table, column });
      }
    }
  }
}

/** On a connection inside an open transaction with the fixed text form. */
export function pgRights(c: pg.ClientBase): RightsDb {
  const known = new Map<string, Map<string, Column>>();
  const columns = async (table: string): Promise<Map<string, Column>> => {
    const held = known.get(table);
    if (held) return held;
    const r = await c.query<{ name: string; type: string; required: boolean }>(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AND NOT a.atthasdef AND a.attidentity = '' AS required
       FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''`, [quoteIdent(table)]);
    const found = new Map(r.rows.map(k => [k.name, { type: k.type, required: k.required }]));
    known.set(table, found);
    return found;
  };
  /** `"a" = $1::text::type` for each column, numbered from `at`. */
  const terms = (cols: Map<string, Column>, names: string[], at: number, join: string) =>
    names.map((n, i) => `${quoteIdent(n)} = $${at + i}::text::${cols.get(n)!.type}`).join(join);
  const collided = (err: unknown) => (err as { code?: unknown }).code === '23505';
  return {
    side: 0,
    columns,
    async rows(table, cols, where) {
      return (await c.query<Row>(`SELECT ${cols.map(k => `${quoteIdent(k)}::text AS ${quoteIdent(k)}`).join(', ')} FROM ${quoteIdent(table)}${where ? ` WHERE ${where}` : ''}`)).rows;
    },
    async update(table, key, set) {
      const cols = await columns(table);
      const write = async (part: Row) => {
        const names = Object.keys(part);
        await c.query('SAVEPOINT one_right');
        try {
          await c.query(`UPDATE ${quoteIdent(table)} SET ${terms(cols, names, 1, ', ')} WHERE ${terms(cols, Object.keys(key), names.length + 1, ' AND ')}`, [...Object.values(part), ...Object.values(key)]);
          await c.query('RELEASE SAVEPOINT one_right');
        } catch (err) { await c.query('ROLLBACK TO SAVEPOINT one_right'); throw err; }
      };
      await eachOnItsOwn(table, set, write, collided);
    },
    async remove(table, key) {
      await c.query(`DELETE FROM ${quoteIdent(table)} WHERE ${terms(await columns(table), Object.keys(key), 1, ' AND ')}`, Object.values(key));
    },
    async insert(table, row) {
      const cols = await columns(table);
      const names = Object.keys(row);
      await c.query(`INSERT INTO ${quoteIdent(table)} (${names.map(quoteIdent).join(', ')}) VALUES (${names.map((n, i) => `$${i + 1}::text::${cols.get(n)!.type}`).join(', ')}) ON CONFLICT DO NOTHING`, Object.values(row));
    },
    flag: on => (on ? 'true' : 'false'),
  };
}

export function sqliteRights(db: Database.Database): RightsDb {
  const known = new Map<string, Map<string, Column>>();
  const terms = (names: string[], join: string) => names.map(n => `${quoteIdent(n)} = ?`).join(join);
  const collided = (err: unknown) => /^SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)$/.test(String((err as { code?: unknown }).code));
  return {
    side: 1,
    async columns(table) {
      const held = known.get(table);
      if (held) return held;
      const found = new Map((db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>)
        .map(k => [k.name, { type: k.type, required: (k.notnull === 1 || k.pk > 0) && k.dflt_value === null }]));
      known.set(table, found);
      return found;
    },
    async rows(table, cols, where) {
      return db.prepare(`SELECT ${cols.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)}${where ? ` WHERE ${where}` : ''}`).all() as Row[];
    },
    async update(table, key, set) {
      await eachOnItsOwn(table, set, async part => {
        db.prepare(`UPDATE ${quoteIdent(table)} SET ${terms(Object.keys(part), ', ')} WHERE ${terms(Object.keys(key), ' AND ')}`).run(...Object.values(part), ...Object.values(key));
      }, collided);
    },
    async remove(table, key) {
      db.prepare(`DELETE FROM ${quoteIdent(table)} WHERE ${terms(Object.keys(key), ' AND ')}`).run(...Object.values(key));
    },
    async insert(table, row) {
      const names = Object.keys(row);
      db.prepare(`INSERT OR IGNORE INTO ${quoteIdent(table)} (${names.map(quoteIdent).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...Object.values(row));
    },
    flag: on => (on ? 1 : 0),
  };
}
