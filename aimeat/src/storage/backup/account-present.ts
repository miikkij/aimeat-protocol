/**
 * @file src/storage/backup/account-present.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One account's rows in the running server's database, for the restore of one account: what is
 *   there now, compared by a digest of what the person wrote, and the writes that put a row back.
 *
 *   THREE RULES EVERY WRITE KEEPS. It adds a row only where none is (`ON CONFLICT DO NOTHING`), so a value
 *   somebody else holds under a unique index is never taken from them. It holds the account in the same
 *   transaction, so an account that is erased meanwhile gets no row afterwards (storage/account-hold.ts has
 *   the rule), and the same for an agent that is removed. And it replaces a row only while the row is the
 *   one that was compared.
 *
 *   It uses a connection of its own, because the values are the backup's, column by column, and no method of
 *   the storage writes a row in that form. On SQLite a transaction never stays open over a wait, and a lock
 *   the server holds is asked again later without stopping the server.
 * @structure PresentRow · Holder · AccountRows · contentState(t, cells, bytes, columns) · openAccountRows(config)
 * @usage
 *   const db = await openAccountRows(config);
 *   const now = await db.look(t, t.key[db.side], keys, { extra: ['version'], content: t.content });
 *   const added = await db.add([{ t, cells, bytes }], { owner, made, identity });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import type { AimeatConfig } from '../../config.js';
import type { AccountTable } from './account-tables.js';
import type { Cell, Cells } from './account-stage.js';
import { connectForBackup, fixTextForm } from './pg-backup.js';
import { quoteIdent } from './pg-schema.js';

/** A row that is there now: the columns asked for, and the digest of its content columns. */
export interface PresentRow { cells: Cells; state: string }

/** In whose name a row is written: the account as it was when the work began, and the agent when the row is an agent's. */
export interface Holder { owner: string; made: Cell; identity: string }

export interface NewRow { t: AccountTable; cells: Cells; bytes: Buffer | null }

export interface AccountRows {
  /** 0 on PostgreSQL, 1 on SQLite. */
  readonly side: 0 | 1;
  columns(t: AccountTable): Promise<ReadonlySet<string>>;
  /** When the account of this name was made, or null when there is none. */
  made(owner: string): Promise<Cell>;
  /** The rows whose columns `by` hold one of `keys` (each a JSON list), by that key. */
  look(t: AccountTable, by: readonly string[], keys: readonly string[], want: { extra?: readonly string[]; content?: readonly string[] }): Promise<Map<string, PresentRow>>;
  /** Add the rows together. Nothing is written when one of the first `must` is there already. Answers which were added, or null when the account or the agent is gone. */
  add(rows: readonly NewRow[], holder: Holder, must: number): Promise<boolean[] | null>;
  /** Write `set` into the row `key` names while its column `guard` still holds `was`. Null when the account is gone. */
  replace(t: AccountTable, key: string, set: Cells, guard: string, was: Cell, holder: Holder): Promise<boolean | null>;
  close(): Promise<void>;
}

const sha = (v: string | Buffer): string => createHash('sha256').update(v).digest('hex');
const asText = (v: Cell | undefined): string => (v === null || v === undefined ? '' : String(v));

/** The digest of what the person wrote in a row, the same for a row of the backup and one of the database. */
export function contentState(t: AccountTable, cells: Cells, bytes: Buffer | null, columns: readonly string[]): string {
  return columns.map(c => sha(c === t.bytes ? bytes ?? '' : asText(cells[c]))).join('.');
}

/** Ends the transaction without a trace: a row that had to be new was there. */
class NotNew extends Error {
  constructor(readonly added: boolean[]) { super('a row was there already'); }
}
/** What `add` answers when its transaction was undone. */
const undone = (err: unknown): boolean[] => { if (err instanceof NotNew) return err.added; throw err; };

const isAgent = (identity: string) => identity.includes('#') && !identity.startsWith('eco:');

async function openPg(url: string): Promise<AccountRows> {
  const c = await connectForBackup(url);
  await fixTextForm(c, 'session');
  const known = new Map<string, Map<string, string>>();
  const typesOf = async (table: string): Promise<Map<string, string>> => {
    const held = known.get(table);
    if (held) return held;
    const r = await c.query<{ name: string; type: string }>(
      `SELECT attname AS name, format_type(atttypid, atttypmod) AS type FROM pg_attribute
       WHERE attrelid = to_regclass($1) AND attnum > 0 AND NOT attisdropped AND attgenerated = ''`, [quoteIdent(table)]);
    const found = new Map(r.rows.map(k => [k.name, k.type]));
    known.set(table, found);
    return found;
  };
  /** In the open transaction. KEY SHARE waits for an erasure that has the row, and then finds none. */
  const stands = async (h: Holder): Promise<boolean> => {
    const owner = await c.query('SELECT 1 FROM "Owner" WHERE "name" = $1 AND "createdAt" = $2::text::timestamp FOR KEY SHARE', [h.owner, h.made]);
    if (owner.rows.length === 0) return false;
    return !isAgent(h.identity) || (await c.query('SELECT 1 FROM "Agent" WHERE "gaii" = $1 FOR KEY SHARE', [h.identity])).rows.length > 0;
  };
  const together = async <T>(h: Holder, work: () => Promise<T>): Promise<T | null> => {
    await c.query('BEGIN');
    try {
      const done = await stands(h) ? await work() : null;
      await c.query('COMMIT');
      return done;
    } catch (err) { await c.query('ROLLBACK'); throw err; }
  };
  return {
    side: 0,
    columns: async t => new Set((await typesOf(t.names[0])).keys()),
    made: async owner => (await c.query<{ at: string }>('SELECT "createdAt"::text AS at FROM "Owner" WHERE "name" = $1', [owner])).rows[0]?.at ?? null,
    async look(t, by, keys, { extra = [], content = [] }) {
      const found = new Map<string, PresentRow>();
      if (keys.length === 0) return found;
      const types = await typesOf(t.names[0]);
      const has = extra.filter(k => types.has(k));
      const parts = keys.map(k => JSON.parse(k) as Array<string | null>);
      const digest = content.map((k, i) => `encode(sha256(${k === t.bytes ? `coalesce(t.${quoteIdent(k)}, ''::bytea)` : `convert_to(coalesce(t.${quoteIdent(k)}::text, ''), 'UTF8')`}), 'hex') AS "digest ${i}"`);
      const list = ['u.at::text AS "at"', ...has.map(k => `t.${quoteIdent(k)}::text AS ${quoteIdent(k)}`), ...digest];
      const r = await c.query<Record<string, string | null>>(
        `SELECT ${list.join(', ')} FROM unnest(${by.map((_, i) => `$${i + 1}::text[]`).join(', ')}) WITH ORDINALITY AS u(${by.map((_, i) => `k${i}`).join(', ')}, at)
         JOIN ${quoteIdent(t.names[0])} t ON ${by.map((k, i) => `t.${quoteIdent(k)} = u.k${i}::${types.get(k)}`).join(' AND ')}`,
        by.map((_, i) => parts.map(p => p[i])));
      for (const row of r.rows) {
        found.set(keys[Number(row.at) - 1], { cells: Object.fromEntries(has.map(k => [k, row[k]])), state: content.map((_, i) => row[`digest ${i}`]).join('.') });
      }
      return found;
    },
    add: (rows, holder, must) => together(holder, async () => {
      const added: boolean[] = [];
      for (const { t, cells, bytes } of rows) {
        const types = await typesOf(t.names[0]);
        const names = Object.keys(cells).filter(k => types.has(k));
        const all = bytes === null || !t.bytes ? names : [...names, t.bytes];
        const r = await c.query(
          `INSERT INTO ${quoteIdent(t.names[0])} (${all.map(quoteIdent).join(', ')}) VALUES (${all.map((k, i) => (k === t.bytes ? `$${i + 1}::bytea` : `$${i + 1}::text::${types.get(k)}`)).join(', ')}) ON CONFLICT DO NOTHING`,
          all.map(k => (k === t.bytes ? bytes : cells[k])));
        added.push(r.rowCount === 1);
        if (r.rowCount !== 1 && added.length <= must) throw new NotNew(added);
      }
      return added;
    }).catch(undone),
    replace: (t, key, set, guard, was, holder) => together(holder, async () => {
      const types = await typesOf(t.names[0]);
      const names = Object.keys(set).filter(k => types.has(k));
      const at = JSON.parse(key) as Cell[];
      const where = t.key[0].map((k, i) => `${quoteIdent(k)} = $${names.length + i + 1}::text::${types.get(k)}`);
      const r = await c.query(
        `UPDATE ${quoteIdent(t.names[0])} SET ${names.map((k, i) => `${quoteIdent(k)} = $${i + 1}::text::${types.get(k)}`).join(', ')}
         WHERE ${where.join(' AND ')} AND ${quoteIdent(guard)} IS NOT DISTINCT FROM $${names.length + at.length + 1}::text::${types.get(guard)}`,
        [...names.map(k => set[k]), ...at, was]);
      return r.rowCount === 1;
    }),
    close: () => c.end(),
  };
}

/** How often a write asks again for the lock of SQLite, and how long it waits in between: a minute in all. */
const LOCK_TRIES = 1200;
const LOCK_WAIT_MS = 50;

function openSqlite(path: string): AccountRows {
  const db = new Database(path, { fileMustExist: true });
  // The server's own connection is in this thread: waiting for its lock here would stop what has to end first.
  db.pragma('busy_timeout = 0');
  const known = new Map<string, Set<string>>();
  const columnsOf = (table: string): Set<string> => {
    const held = known.get(table);
    if (held) return held;
    const found = new Set((db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>).map(k => k.name));
    known.set(table, found);
    return found;
  };
  const stands = (h: Holder): boolean => db.prepare('SELECT 1 FROM owners WHERE name = ? AND createdAt = ?').get(h.owner, h.made) !== undefined
    && (!isAgent(h.identity) || db.prepare('SELECT 1 FROM agents WHERE gaii = ?').get(h.identity) !== undefined);
  const together = async <T>(h: Holder, work: () => T): Promise<T | null> => {
    const once = db.transaction(() => (stands(h) ? work() : null));
    for (let tries = 1; ; tries++) {
      try { return once.immediate(); } catch (err) {
        if (!/^SQLITE_(BUSY|LOCKED)/.test(String((err as { code?: unknown }).code)) || tries >= LOCK_TRIES) throw err;
      }
      await new Promise(r => { setTimeout(r, LOCK_WAIT_MS); });
    }
  };
  const equal = (names: readonly string[]) => names.map(k => `${quoteIdent(k)} = ?`);
  return {
    side: 1,
    columns: async t => columnsOf(t.names[1]),
    made: async owner => (db.prepare('SELECT createdAt AS at FROM owners WHERE name = ?').get(owner) as { at: Cell } | undefined)?.at ?? null,
    async look(t, by, keys, { extra = [], content = [] }) {
      const found = new Map<string, PresentRow>();
      const has = extra.filter(k => columnsOf(t.names[1]).has(k));
      const list = [...new Set(['rowid AS "at"', ...has.map(quoteIdent), ...content.map(quoteIdent)])];
      const one = db.prepare(`SELECT ${list.join(', ')} FROM ${quoteIdent(t.names[1])} WHERE ${equal(by).join(' AND ')} LIMIT 1`);
      for (const key of keys) {
        const row = one.get(...JSON.parse(key) as Cell[]) as Record<string, Cell | Buffer> | undefined;
        if (!row) continue;
        const bytes = t.bytes ? row[t.bytes] : null;
        found.set(key, {
          cells: Object.fromEntries(has.map(k => [k, row[k] as Cell])),
          state: contentState(t, row as Cells, Buffer.isBuffer(bytes) ? bytes : bytes ? Buffer.from(String(bytes)) : null, content),
        });
      }
      return found;
    },
    add: (rows, holder, must) => together(holder, () => rows.reduce<boolean[]>((added, { t, cells, bytes }) => {
      const names = Object.keys(cells).filter(k => columnsOf(t.names[1]).has(k));
      const all = bytes === null || !t.bytes ? names : [...names, t.bytes];
      const isNew = db.prepare(`INSERT INTO ${quoteIdent(t.names[1])} (${all.map(quoteIdent).join(', ')}) VALUES (${all.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`)
        .run(...all.map(k => (k === t.bytes ? bytes : cells[k]))).changes === 1;
      added.push(isNew);
      if (!isNew && added.length <= must) throw new NotNew(added);
      return added;
    }, [])).catch(undone),
    replace: (t, key, set, guard, was, holder) => together(holder, () => {
      const names = Object.keys(set).filter(k => columnsOf(t.names[1]).has(k));
      return db.prepare(`UPDATE ${quoteIdent(t.names[1])} SET ${equal(names).join(', ')} WHERE ${equal(t.key[1]).join(' AND ')} AND ${quoteIdent(guard)} IS ?`)
        .run(...names.map(k => set[k]), ...JSON.parse(key) as Cell[], was).changes === 1;
    }),
    close: async () => { db.close(); },
  };
}

/** The rows of the server's own database. */
export async function openAccountRows(config: Pick<AimeatConfig, 'storageProvider' | 'sqlitePath' | 'dbUrl'>): Promise<AccountRows> {
  return config.storageProvider === 'sqlite' ? openSqlite(config.sqlitePath) : openPg(config.dbUrl ?? '');
}
