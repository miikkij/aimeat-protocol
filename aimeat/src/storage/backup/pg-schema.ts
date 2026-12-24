/**
 * @file src/storage/backup/pg-schema.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a PostgreSQL database of the node is made of, read from the database's own catalog
 *   as statements that make it again: types, sequences, functions, tables, keys, indexes and triggers.
 *
 *   WHY THE CATALOG AND NOT THE MIGRATION FILES. A backup is an exact copy. A database that has been
 *   upgraded for a year is not always what the migration files alone produce (a table of an earlier
 *   storage backend, an index an operator added), and rows do not fit a table that differs. The
 *   catalog says what is there, and PostgreSQL itself writes most of the statements (pg_get_*def).
 *   The migration ledger is one of the tables, so after a restore the node applies exactly the
 *   migrations the backup did not have yet.
 *
 *   NOT IN IT: roles, grants, row security and extensions. They belong to the database server. The
 *   node's own migrations create none of them; a view or a partitioned table somebody added by hand is
 *   named in `left_out`, so the backup says so itself.
 * @structure PgTable · PgSchema · quoteIdent · quoteLiteral · readPgSchema
 * @usage const schema = await readPgSchema(client);   // inside the snapshot the rows are read in
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import type pg from 'pg';

export interface PgColumn {
  name: string;
  type: string;
  /** The column's definition after its name, for CREATE TABLE. */
  ddl: string;
  /** Computed by the database, so it is neither read nor written. */
  generated: boolean;
  bytes: boolean;
}

export interface PgTable {
  name: string;
  unlogged: boolean;
  columns: PgColumn[];
  /** Rows the planner believes the table has, for progress and the fetch size. */
  estimate: number;
  size: number;
}

export interface PgSchema {
  /** The schema the statements name. */
  schema: string;
  server: number;
  enums: Array<{ name: string; labels: string[] }>;
  sequences: Array<{ name: string; type: string; start: string; increment: string; min: string; max: string; cycle: boolean; last: string; called: boolean; ownedBy: { table: string; column: string } | null }>;
  functions: Array<{ signature: string; ddl: string }>;
  tables: PgTable[];
  /** Primary keys, unique, check and exclusion constraints; foreign keys last. */
  constraints: Array<{ table: string; name: string; type: string; ddl: string }>;
  indexes: Array<{ name: string; ddl: string }>;
  triggers: Array<{ table: string; name: string; ddl: string }>;
  /** Objects a backup does not hold, by name. */
  left_out: string[];
}

export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;
export const quoteLiteral = (text: string): string => `'${text.replace(/'/g, "''")}'`;

async function rows<T extends pg.QueryResultRow>(c: pg.ClientBase, text: string, values: unknown[] = []): Promise<T[]> {
  return (await c.query<T>(text, values)).rows;
}

/** Objects of an extension are the extension's. */
const notOfExtension = (oid: string, cls: string) => `NOT EXISTS (SELECT 1 FROM pg_depend e WHERE e.objid = ${oid} AND e.classid = '${cls}'::regclass AND e.deptype = 'e')`;

async function readTables(c: pg.ClientBase, ns: string): Promise<PgTable[]> {
  const tables = await rows<{ oid: string; name: string; unlogged: boolean; estimate: string; size: string }>(c, `
    SELECT r.oid::text AS oid, r.relname AS name, r.relpersistence = 'u' AS unlogged,
           greatest(r.reltuples, 0)::bigint::text AS estimate, pg_table_size(r.oid)::text AS size
    FROM pg_class r WHERE r.relnamespace = $1::oid AND r.relkind = 'r' AND NOT r.relispartition AND ${notOfExtension('r.oid', 'pg_class')}
    ORDER BY r.relname`, [ns]);
  const columns = await rows<{ rel: string; name: string; type: string; notnull: boolean; def: string | null; generated: string; identity: string; collation: string | null }>(c, `
    SELECT a.attrelid::text AS rel, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
           pg_get_expr(d.adbin, d.adrelid) AS def, a.attgenerated AS generated, a.attidentity AS identity,
           CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation THEN quote_ident(cn.nspname) || '.' || quote_ident(co.collname) END AS collation
    FROM pg_attribute a JOIN pg_class r ON r.oid = a.attrelid JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    LEFT JOIN pg_collation co ON co.oid = a.attcollation LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
    WHERE r.relnamespace = $1::oid AND r.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY a.attrelid, a.attnum`, [ns]);
  return tables.map(t => ({
    name: t.name, unlogged: t.unlogged, estimate: Number(t.estimate), size: Number(t.size),
    columns: columns.filter(k => k.rel === t.oid).map(k => ({
      name: k.name, type: k.type, bytes: k.type === 'bytea', generated: k.generated !== '',
      ddl: [
        k.type,
        k.collation ? `COLLATE ${k.collation}` : '',
        k.generated !== '' ? `GENERATED ALWAYS AS (${k.def}) STORED` : k.identity ? `GENERATED ${k.identity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY` : k.def !== null ? `DEFAULT ${k.def}` : '',
        k.notnull ? 'NOT NULL' : '',
      ].filter(Boolean).join(' '),
    })),
  }));
}

/** Read everything the schema the connection works in is made of. */
export async function readPgSchema(c: pg.ClientBase): Promise<PgSchema> {
  const [{ schema, ns, server }] = await rows<{ schema: string; ns: string; server: string }>(c,
    "SELECT current_schema() AS schema, (SELECT oid::text FROM pg_namespace WHERE nspname = current_schema()) AS ns, current_setting('server_version_num') AS server");
  const enums = await rows<{ name: string; labels: string[] }>(c, `
    SELECT t.typname AS name, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
    FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typnamespace = $1::oid AND ${notOfExtension('t.oid', 'pg_type')} GROUP BY t.typname ORDER BY 1`, [ns]);
  // An identity column's sequence (dependency 'i') comes with its column; its position is kept here too.
  const sequences = await rows<PgSchema['sequences'][number] & { own_table: string | null; own_column: string | null; dep: string | null }>(c, `
    SELECT r.relname AS name, format_type(s.seqtypid, NULL) AS type, s.seqstart::text AS start, s.seqincrement::text AS increment,
           s.seqmin::text AS min, s.seqmax::text AS max, s.seqcycle AS cycle, o.relname AS own_table, a.attname AS own_column, d.deptype::text AS dep
    FROM pg_class r JOIN pg_sequence s ON s.seqrelid = r.oid
    LEFT JOIN pg_depend d ON d.objid = r.oid AND d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') AND d.refobjsubid > 0
    LEFT JOIN pg_class o ON o.oid = d.refobjid LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
    WHERE r.relnamespace = $1::oid AND ${notOfExtension('r.oid', 'pg_class')} ORDER BY 1`, [ns]);
  const seqs: PgSchema['sequences'] = [];
  for (const s of sequences) {
    const [pos] = await rows<{ last: string; called: boolean }>(c, `SELECT last_value::text AS last, is_called AS called FROM ${quoteIdent(schema)}.${quoteIdent(s.name)}`);
    seqs.push({
      name: s.name, type: s.dep === 'i' ? 'identity' : s.type, start: s.start, increment: s.increment, min: s.min, max: s.max, cycle: s.cycle,
      last: pos.last, called: pos.called, ownedBy: s.own_table && s.own_column ? { table: s.own_table, column: s.own_column } : null,
    });
  }
  const functions = await rows<{ signature: string; ddl: string }>(c, `
    SELECT quote_ident(p.proname) || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature, pg_get_functiondef(p.oid) AS ddl
    FROM pg_proc p WHERE p.pronamespace = $1::oid AND p.prokind IN ('f', 'p') AND ${notOfExtension('p.oid', 'pg_proc')} ORDER BY 1`, [ns]);
  const constraints = await rows<{ table: string; name: string; type: string; ddl: string }>(c, `
    SELECT r.relname AS table, k.conname AS name, k.contype::text AS type, pg_get_constraintdef(k.oid) AS ddl
    FROM pg_constraint k JOIN pg_class r ON r.oid = k.conrelid
    WHERE r.relnamespace = $1::oid AND r.relkind = 'r' AND k.contype IN ('p', 'u', 'c', 'x', 'f')
    ORDER BY k.contype = 'f', k.contype <> 'p', r.relname, k.conname`, [ns]);
  const indexes = await rows<{ name: string; ddl: string }>(c, `
    SELECT i.relname AS name, pg_get_indexdef(i.oid) AS ddl
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class r ON r.oid = x.indrelid
    WHERE r.relnamespace = $1::oid AND r.relkind = 'r' AND x.indisvalid
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.oid AND k.contype IN ('p', 'u', 'x'))
    ORDER BY i.relname`, [ns]);
  const triggers = await rows<{ table: string; name: string; ddl: string }>(c, `
    SELECT r.relname AS table, t.tgname AS name, pg_get_triggerdef(t.oid) AS ddl
    FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid
    WHERE r.relnamespace = $1::oid AND r.relkind = 'r' AND NOT t.tgisinternal ORDER BY 1, 2`, [ns]);
  const leftOut = await rows<{ what: string }>(c, `
    SELECT CASE relkind WHEN 'v' THEN 'view ' WHEN 'm' THEN 'materialized view ' WHEN 'p' THEN 'partitioned table ' ELSE 'foreign table ' END || relname AS what
    FROM pg_class r WHERE relnamespace = $1::oid AND relkind IN ('v', 'm', 'p', 'f') AND ${notOfExtension('r.oid', 'pg_class')} ORDER BY 1`, [ns]);
  return {
    schema, server: Number(server), enums, sequences: seqs, functions, tables: await readTables(c, ns),
    constraints, indexes, triggers, left_out: leftOut.map(l => l.what),
  };
}
