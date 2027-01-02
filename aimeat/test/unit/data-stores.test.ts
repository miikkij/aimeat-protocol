/**
 * @file test/unit/data-stores.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The register of data stores (security/data-stores.json) says what an account erasure does
 *   with every column that can name a person. This erases a real account, on SQLite and on PostgreSQL, with
 *   one row in the database for every column and every form of identity the register names, and compares
 *   what is left with what the register says. A `kept` name is compared too: when an erasure starts to take
 *   it, the register is what is out of date. The second part holds the register's own check: each kind of
 *   disagreement with the code is refused.
 *
 *   NOT HERE. A `through` column (another table decides) and an `ends with app` column have tests of their
 *   own: app-rights-of-gone-apps.test.ts, owner-erasure suites. The export's sections are held by
 *   owner-export-erased-stores.test.ts.
 * @structure Db (one handle for both databases) · probesOf() · the erasure · the check
 * @usage cd aimeat && pnpm exec vitest run test/unit/data-stores.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 *   v1.0.1 — 2027-01-02 — A bar and a backslash stay inside their table cell.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import type pg from 'pg';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { resetPseudonymKey } from '../../src/services/security/pseudonym-key.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';
import { ownNodeDb } from '../helpers/own-node-db.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { facts } from '../../scripts/check-data-stores.js';
import { fateOf, problemsOf, readRegister, renderPage, sqliteNameOf, type Column, type Facts, type Form, type Register } from '../../scripts/lib/data-stores.js';

requirePostgresWhenAsked('data-stores');

const register = readRegister(process.cwd());
const code = facts(process.cwd());
const NODE = 'aimeat-unit-stores-001';
const OLD = '2026-11-01T00:00:00.000Z';
const WHO = 'alicesubject';
const FORMS: Record<Form, string> = { name: WHO, ghii: `${WHO}@${NODE}`, gaii: `helper#${WHO}@${NODE}` };
const SQLITE_PATH = `./test/.data-stores-${process.pid}.db`;

// ── One handle for both databases ─────────────────────────────────────────

interface Field { name: string; type: string; optional: boolean }
interface Db {
  fields(table: string): Promise<Field[]>;
  insert(table: string, row: Record<string, string>): Promise<void>;
  rows(table: string): Promise<Array<Record<string, unknown>>>;
  /** Rows are seeded one by one without the rows they refer to. */
  references(on: boolean): Promise<void>;
}
interface SqliteHandle { pragma(s: string): unknown; prepare(s: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): Array<Record<string, unknown>> } }

function sqliteDb(storage: Storage): Db {
  const db = (storage as unknown as { db: SqliteHandle }).db;
  const nameOf = (table: string): string => sqliteNameOf(table, register.tables[table], code)!;
  return {
    fields: async table => db.prepare(`PRAGMA table_xinfo("${nameOf(table)}")`).all().filter(c => c.hidden === 0)
      .map(c => ({ name: String(c.name), type: String(c.type), optional: c.notnull === 0 && c.pk === 0 || c.dflt_value !== null || (c.pk === 1 && /^INTEGER$/i.test(String(c.type))) })),
    insert: async (table, row) => {
      const names = Object.keys(row);
      db.prepare(`INSERT INTO "${nameOf(table)}" (${names.map(n => `"${n}"`).join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...Object.values(row));
    },
    rows: async table => db.prepare(`SELECT * FROM "${nameOf(table)}"`).all(),
    references: async on => { db.pragma(`foreign_keys = ${on ? 'ON' : 'OFF'}`); },
  };
}

function postgresDb(storage: Storage): Db {
  const pool = (storage as unknown as { pool: pg.Pool }).pool;
  const types = new Map<string, Map<string, string>>();
  let dropped: Array<{ t: string; n: string; d: string }> = [];
  return {
    fields: async table => {
      const { rows } = await pool.query(`SELECT column_name c, udt_name u, is_nullable = 'YES' OR column_default IS NOT NULL OR is_identity = 'YES' o FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = $1 AND is_generated <> 'ALWAYS' ORDER BY ordinal_position`, [table]);
      types.set(table, new Map(rows.map(r => [r.c as string, r.u as string])));
      return rows.map(r => ({ name: r.c as string, type: r.u as string, optional: r.o as boolean }));
    },
    insert: async (table, row) => {
      const names = Object.keys(row);
      const as = types.get(table)!;
      await pool.query(`INSERT INTO "${table}" (${names.map(n => `"${n}"`).join(',')}) VALUES (${names.map((n, i) => `$${i + 1}::text::${as.get(n)}`).join(',')})`, Object.values(row));
    },
    rows: async table => (await pool.query(`SELECT to_jsonb(x) j FROM "${table}" x`)).rows.map(r => r.j as Record<string, unknown>),
    references: async on => {
      if (on) { for (const k of dropped) await pool.query(`ALTER TABLE ${k.t} ADD CONSTRAINT "${k.n}" ${k.d} NOT VALID`); return; }
      dropped = (await pool.query(`SELECT conrelid::regclass::text t, conname n, pg_get_constraintdef(oid) d FROM pg_constraint WHERE contype = 'f' AND connamespace = current_schema()::regnamespace`)).rows;
      for (const k of dropped) await pool.query(`ALTER TABLE ${k.t} DROP CONSTRAINT "${k.n}"`);
    },
  };
}

// ── What is seeded ────────────────────────────────────────────────────────

/** Lists the code reads entry by entry, so a filler object in them would stop it. */
const LISTS = /actions|participants|invited|members|owners|admins|steps|items|gaiis|tags|recipients|scopes|objectTypes|lines|vouches|history|roles|domains/i;
/** The stored shape of a column that holds a name inside an object. */
const SHAPED: Record<string, (who: string) => unknown> = {
  'SharingGroup.members': who => [{ identifier: who }],
  'BoardPost.reactions': who => ({ thanks: [who] }),
  'ContentLabel.suggestion': who => ({ label: 'internal', by: who, at: OLD }),
  'ContentLabel.history': who => [{ label: 'internal', by: who, at: OLD }],
  'JoinRequest.via': () => ({ kind: 'app', ref: `${WHO}/shop.html`, label: 'Shop' }),
};
/** A column with a fixed list of values, and a column SQLite calls something else. */
const FIXED: Record<string, string> = { 'SubdomainSite.kind': 'app' };
const OTHER_NAME: Record<string, string> = { group: 'grp' };
/** An app is found by both of its owner columns, and the bare name is what the second holds. */
const BOTH: Record<string, { column: string; form: Form }> = { 'App.ownerGaii': { column: 'ownerName', form: 'name' } };
const HOLDS: Record<string, Form> = { 'App.ownerName': 'name' };
let n = 0;
/** A value for a column the row must have. */
function filler(table: string, c: Column, f: Field, mark: string): string {
  const fixed = FIXED[`${table}.${c.name}`];
  if (fixed) return fixed;
  const pgArray = f.type.startsWith('_');
  if (c.name === 'appId') return `app_01900000-0000-7000-8000-${String(n).padStart(12, '0')}`;
  if (pgArray) return '{}';
  if (/string\[\]/.test(c.type)) return '[]';
  if (/Json/.test(c.type)) return LISTS.test(c.name) ? '[]' : '{}';
  if (/Timestamp|Date/.test(c.type)) return OLD;
  if (/number/.test(c.type) || /^(INTEGER|REAL|int[248]|numeric|float[48])$/i.test(f.type)) return '1';
  if (/boolean/.test(c.type)) return f.type === 'bool' ? 'false' : '0';
  if (/Buffer|Uint8Array/.test(c.type)) return '\\x00';
  return f.type === 'uuid' ? `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` : mark;
}
function valueFor(table: string, c: Column, f: Field, who: string): string {
  const shaped = SHAPED[`${table}.${c.name}`];
  if (shaped) return JSON.stringify(shaped(who));
  if (f.type.startsWith('_')) return `{"${who}"}`;
  return /string\[\]|Json/.test(c.type) || (/^(members|owners|admins|participants|invited|agentGaiis|allowedGaiis)$/.test(c.name)) ? JSON.stringify([who]) : who;
}

type Want = 'deleted' | 'pseudonym' | 'removed' | 'kept' | 'gone';
interface Probe { table: string; column: string; form: Form; want: Want; mark: string | null }

/** One row for each column and form the register speaks of: that column names alice, nothing else in the row does. */
async function seedProbes(db: Db): Promise<{ probes: Probe[]; refused: string[] }> {
  const probes: Probe[] = []; const refused: string[] = [];
  for (const [table, row] of Object.entries(register.tables)) {
    const columns = new Map(code.tables.get(table)!.map(c => [c.name, c]));
    // The register names a column as PostgreSQL does. A few SQLite tables write the same name in snake case.
    const stored = await db.fields(table);
    const fieldOf = (name: string): Field | undefined => stored.find(f => f.name === name)
      ?? stored.find(f => f.name === name.replace(/([A-Z])/g, '_$1').toLowerCase() || f.name === OTHER_NAME[name]);
    const fields = [...columns.keys()].flatMap(name => { const f = fieldOf(name); return f ? [{ ...f, name, stored: f.name }] : []; });
    const before = await db.rows(table);
    for (const [column, text] of Object.entries(row.columns ?? {})) {
      const fate = fateOf(text)!;
      let forms: Form[]; let want: Want; let beside: { column: string; form: Form } | null = null;
      if (fate.kind === 'deleted' || fate.kind === 'pseudonym' || fate.kind === 'removed') { forms = fate.forms; want = fate.kind; beside = BOTH[`${table}.${column}`] ?? null; }
      else if (fate.kind === 'kept') { forms = ['ghii']; want = 'kept'; }
      else if (fate.kind === 'with') {
        const other = fateOf(row.columns![fate.column]) as { forms: Form[] };
        forms = [HOLDS[`${table}.${column}`] ?? 'ghii']; want = 'gone'; beside = { column: fate.column, form: other.forms.includes('ghii') ? 'ghii' : other.forms[0] };
      } else continue;
      for (const form of forms) {
        n++;
        const mark = `mk${String(n).padStart(6, '0')}z`;
        const made: Record<string, string> = {};
        for (const f of fields) if (!f.optional && f.name !== column) made[f.name] = filler(table, columns.get(f.name)!, f, mark);
        if (!Object.values(made).includes(mark)) {
          const spare = fields.find(f => f.name !== column && f.name !== beside?.column && /^text$/i.test(f.type) && /^(Generated<)?string/.test(columns.get(f.name)?.type ?? '') && !/At$|Id$|^(status|kind|type)$/.test(f.name));
          if (spare) made[spare.name] = mark;
        }
        const field = (name: string): (typeof fields)[number] => fields.find(f => f.name === name)!;
        if (!field(column)) { refused.push(`${table}.${column}: no such column here`); break; }
        made[column] = valueFor(table, columns.get(column)!, field(column), FORMS[form]);
        if (beside) made[beside.column] = valueFor(table, columns.get(beside.column)!, field(beside.column), FORMS[beside.form]);
        const storedName = field(column).stored;
        try {
          await db.insert(table, Object.fromEntries(Object.entries(made).map(([name, v]) => [field(name).stored, v])));
          probes.push({ table, column: storedName, form, want, mark: Object.values(made).includes(mark) ? mark : null });
        } catch (err) {
          // The account's own row, which is there already and can be there once.
          if (before.some(r => r[storedName] === FORMS[form])) { probes.push({ table, column: storedName, form, want, mark: null }); continue; }
          refused.push(`${table}.${column} (${form}): ${(err as Error).message.slice(0, 160)}`);
        }
      }
    }
  }
  return { probes, refused };
}

/** What is wrong with the row now, or null when it is what the register says. */
function judge(p: Probe, rows: Array<Record<string, unknown>>): string | null {
  const text = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v ?? null));
  const row = p.mark ? rows.find(r => Object.values(r).includes(p.mark)) : rows.find(r => text(r[p.column]) === FORMS[p.form]);
  const value = row ? text(row[p.column]) : '';
  const named = value.includes(WHO);
  const at = `${p.table}.${p.column} (${p.form})`;
  if (p.want === 'deleted') return row ? `${at}: the register says the row is deleted, and it is there with ${value.slice(0, 80)}` : null;
  if (p.want === 'gone') return named ? `${at}: the register says it goes with the other column, and it still names the person: ${value.slice(0, 80)}` : null;
  if (!p.mark) return null;
  if (!row) return `${at}: the register says the row stays (${p.want}), and it is gone`;
  if (p.want === 'kept') return named ? null : `${at}: the register says the name stays, and the erasure took it: ${value.slice(0, 80)}`;
  if (named) return `${at}: the register says ${p.want}, and the name is there: ${value.slice(0, 80)}`;
  return p.want === 'pseudonym' && !value.includes('erased:') ? `${at}: no pseudonym in place of the name: ${value.slice(0, 80)}` : null;
}

// ── The erasure ───────────────────────────────────────────────────────────

const open: Storage[] = [];
afterAll(async () => {
  for (const s of open) await (s as unknown as { close?: () => unknown }).close?.();
  for (const suffix of ['', '-wal', '-shm']) rmSync(SQLITE_PATH + suffix, { force: true });
});

async function person(st: Storage, name: string): Promise<void> {
  const ghii = `${name}@${NODE}`;
  await st.createOwner({ name, publicKey: 'k', roles: ['owner'], createdAt: OLD } as never);
  await st.createGHII({ username: name, nodeId: NODE, ghii, displayName: name, passwordHash: 'x', verificationLevel: 0, ownerName: name, createdAt: OLD, updatedAt: OLD, totpEnabled: false } as never);
  await st.createAgent({ name: 'helper', owner: name, gaii: `helper#${ghii}`, displayName: 'helper', capabilities: [], publicKey: 'agent-key', trustScore: 0, morselBalance: 0, createdAt: OLD, lastSeen: OLD, defaultScopes: [] } as never);
}

const kinds = process.env.DATABASE_URL ? ['sqlite', 'postgres-kysely'] as const : ['sqlite'] as const;

describe.each(kinds)('the register of data stores, against an erasure on %s', kind => {
  it('every column has the fate it says, and every reserved memory key goes with the account', async () => {
    const own = kind === 'postgres-kysely' ? await ownNodeDb('data-stores', { backend: 'postgres-kysely' }) : null;
    const storage = await createStorage({ provider: kind, sqlitePath: SQLITE_PATH, dbUrl: own?.dbUrl });
    open.push(storage);
    resetPseudonymKey();
    const config = { ...loadConfig().config, nodeId: NODE, backupDir: '' } as AimeatConfig;
    await person(storage, WHO);
    await person(storage, 'bobother');
    const db = kind === 'sqlite' ? sqliteDb(storage) : postgresDb(storage);

    await db.references(false);
    const { probes, refused } = await seedProbes(db);
    await db.references(true);
    expect(refused, 'rows the database did not take, so nothing was compared').toEqual([]);

    // The reserved keys, where a record of theirs can be: the person, their agent, and the node's own room for the account.
    const holders = [FORMS.ghii, FORMS.gaii, serviceNamespaceOf(FORMS.ghii)];
    for (const ownerGaii of holders) for (const key of code.reserved) {
      await storage.setMemory({ key: key.endsWith('.') ? `${key}probe` : key, ownerGaii, value: {}, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: OLD, updatedAt: OLD } as never);
    }

    const result = await eraseOwner(storage, NODE, WHO, config);
    expect(result.nameReservedFor ?? [], 'steps of the erasure that failed').toEqual([]);

    const wrong: string[] = [];
    const held = new Map<string, Array<Record<string, unknown>>>();
    for (const p of probes) {
      if (!held.has(p.table)) held.set(p.table, await db.rows(p.table));
      const problem = judge(p, held.get(p.table)!);
      if (problem) wrong.push(problem);
    }
    expect(wrong).toEqual([]);
    expect(probes.length).toBeGreaterThan(400);
    const left = (await db.rows('Memory')).filter(r => holders.includes(String(r.ownerGaii))).map(r => `${String(r.ownerGaii)} ${String(r.key)}`);
    expect(left, 'records of the erased account').toEqual([]);
  }, 240_000);
});

// ── The check ─────────────────────────────────────────────────────────────

describe('pnpm check:data-stores', () => {
  const changed = (edit: (r: Register) => void): string[] => { const r = structuredClone(register); edit(r); return problemsOf(r, code); };

  it('accepts the register as it is', () => { expect(problemsOf(register, code)).toEqual([]); });

  it('refuses a table, a column and a reserved memory key the register does not answer for', () => {
    expect(changed(r => { delete r.tables.Consent; }).some(p => p.startsWith('Consent: the table has no row'))).toBe(true);
    expect(changed(r => { delete r.tables.Consent.columns!.recipient; })).toContain('Consent.recipient: the column can name a person and has no fate in the register.');
    expect(changed(r => { delete r.memoryKeys['finance.']; }).some(p => p.startsWith('memory key finance.'))).toBe(true);
    const more: Facts = { ...code, tables: new Map([...code.tables, ['Diary', [{ name: 'writtenBy', type: 'string' }]]]) };
    expect(problemsOf(register, more).some(p => p.startsWith('Diary: the table has no row'))).toBe(true);
  });

  it('refuses a row or a column that is gone', () => {
    expect(changed(r => { r.tables.Diary = { of: 'node', what: 'A table nobody has.' }; }).some(p => p.startsWith('Diary: the register has a row for a table that is gone'))).toBe(true);
    expect(changed(r => { r.tables.Consent.columns!.grantedTo = 'deleted: ghii'; })).toContain('Consent.grantedTo: the register names a column that is gone. Remove it.');
  });

  it('refuses a kept name without a reason, and a fate the erasure list contradicts', () => {
    expect(changed(r => { r.tables.Consent.columns!.recipient = 'kept'; }).some(p => p.includes('is not a fate'))).toBe(true);
    expect(changed(r => { r.tables.Consent.columns!.recipient = 'deleted: ghii'; }).some(p => p.startsWith('Consent.recipient: storage/erased-account-records.ts says pseudonymise'))).toBe(true);
    expect(changed(r => { r.tables.Passkey.columns!.ghii = 'with label'; }).some(p => p.startsWith('Passkey.ghii: it says "with label"'))).toBe(true);
  });

  it('refuses a person\'s table with no answer for the export or the erasure step', () => {
    expect(changed(r => { delete r.tables.Company.export; }).some(p => p.startsWith('Company: it is a person\'s, and nothing says where it is in the data export'))).toBe(true);
    expect(changed(r => { r.tables.Company.export = 'firms'; })).toContain('Company: the data export has no section "firms".');
    expect(changed(r => { delete r.tables.Passkey.step; }).some(p => p.startsWith('Passkey: its rows are deleted with the account outside the storage cascade'))).toBe(true);
    expect(changed(r => { r.tables.Passkey.step = 'keys'; })).toContain('Passkey: no erasure step is called "keys".');
  });

  it('writes a page that names every table and every reserved key', () => {
    const page = renderPage(register, code);
    for (const name of [...Object.keys(register.tables), ...Object.keys(register.memoryKeys)]) expect(page).toContain(`\`${name}\``);
  });

  it('a bar and a backslash in a register text stay inside their table cell', () => {
    const edited = structuredClone(register);
    edited.tables.Passkey.what = 'Ends with a backslash and a bar \\| here';
    expect(renderPage(edited, code)).toContain('| Ends with a backslash and a bar \\\\\\| here |');
  });
});
