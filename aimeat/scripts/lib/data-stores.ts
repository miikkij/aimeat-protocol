/**
 * @file scripts/lib/data-stores.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The register of data stores (security/data-stores.json): reading it, holding it to the code,
 *   and writing docs/data-stores.md from it. check-data-stores.ts runs this, and
 *   test/unit/data-stores.test.ts runs a real erasure against what the register says.
 *
 *   WHAT A ROW SAYS. `of`: whose the row is (a person's, shared between people, the node's own). `what`:
 *   what the table holds, in plain words. `columns`: for every column that can name a person, what an
 *   erasure does with it. `step`: the erasure step that takes the rows, for a table outside the storage
 *   cascade. `goes`: a table with no identity column, and what its rows are deleted with. `move`: what of
 *   the table an account move carries. `export`: the export sections, or `out: <why>`.
 *
 *   WHAT A ROW DOES NOT SAY. An answer another list already holds is read from that list: the export from
 *   services/owner-export/erasure-map.ts, the restore of one account from storage/backup/account-tables.ts,
 *   the ended rights of a whole restore from storage/backup/ended-rights.ts. A step of the erasure can take
 *   several tables, so a row may say more exactly than its step where its own table is in the export.
 *
 *   THE FATE OF A COLUMN. `deleted: <forms>` the row goes; `pseudonym: <forms>` the row stays and names the
 *   erasure's pseudonym; `removed: <forms>` the name is taken out of the value; the forms are name, ghii and
 *   gaii. `with <column>` names the same person as that column of the row. `through <Table>: <why>` another
 *   table decides. `ends with app: <why>` names an app. `kept: <why>` the name stays. `not an identity: <what>`.
 * @structure StoreRow · Register · readRegister(root) · databaseTables(source) · sqliteNamesOf(table, row) ·
 *   fateOf(text) · problemsOf(register, facts) · exportAnswer(…) · renderPage(register, facts)
 * @usage const problems = problemsOf(readRegister(process.cwd()), facts);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 *   v1.0.1 — 2027-01-02 — A backslash in a register text is escaped in its table cell, as the bar is.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

export interface StoreRow {
  of: 'person' | 'shared' | 'node';
  what: string;
  step?: string;
  goes?: string;
  /** The table's name on SQLite, when it does not follow from the PostgreSQL name. */
  sqlite?: string;
  move?: string;
  export?: string;
  columns?: Record<string, string>;
}
export interface Register {
  note: string;
  tables: Record<string, StoreRow>;
  /** What each reserved memory key, or key prefix, holds. */
  memoryKeys: Record<string, string>;
}

export const REGISTER_PATH = 'security/data-stores.json';
export const readRegister = (root: string): Register => JSON.parse(readFileSync(join(root, REGISTER_PATH), 'utf8')) as Register;

export type Form = 'name' | 'ghii' | 'gaii';
export type Fate =
  | { kind: 'deleted' | 'pseudonym' | 'removed'; forms: Form[] }
  | { kind: 'with'; column: string }
  | { kind: 'through'; table: string; why: string }
  | { kind: 'ends with app' | 'kept' | 'not an identity'; why: string };

/** The fate a column's text states, or null when the text is not one. */
export function fateOf(text: string): Fate | null {
  const acted = /^(deleted|pseudonym|removed): (.+)$/.exec(text);
  if (acted) {
    const forms = acted[2].split(', ');
    return forms.every(f => f === 'name' || f === 'ghii' || f === 'gaii') && new Set(forms).size === forms.length
      ? { kind: acted[1] as 'deleted', forms: forms as Form[] } : null;
  }
  const same = /^with (\w+)$/.exec(text);
  if (same) return { kind: 'with', column: same[1] };
  const through = /^through (\w+): (.{8,})$/.exec(text);
  if (through) return { kind: 'through', table: through[1], why: through[2] };
  const said = /^(ends with app|kept|not an identity): (.{5,})$/.exec(text);
  return said ? { kind: said[1] as 'kept', why: said[2] } : null;
}
/** The fates an erasure itself carries out on the row. */
const ACTED = new Set(['deleted', 'pseudonym', 'removed']);

/** Column names that can hold a person's, an agent's or an app's identity. */
const IDENTITY = /owner|ghii|gaii|geai|principal/i;
const IDENTITY_TOO = /^(author|authorName|packageAuthor|publisher|holder|actor|account|username|seller|buyer|counterparty|members|participants|invited|admins|recipients|recipient|reader|assignedTo|referredTo|joinApps|email|createdByApp|helper|asker|producer|reactions|onBehalfOf|releasedTo|byAgent|sentByAgentName)$|By(Agent|App|Pat|Principal|Ghii)?$/;
export const mayNameAPerson = (column: string): boolean => IDENTITY.test(column) || IDENTITY_TOO.test(column);

export interface Column { name: string; type: string }

/** Every table of the PostgreSQL schema with its columns, read from db-types.ts. */
export function databaseTables(source: string): Map<string, Column[]> {
  const file = ts.createSourceFile('db-types.ts', source, ts.ScriptTarget.Latest, true);
  const named = new Map(file.statements.filter(ts.isInterfaceDeclaration).map(n => [n.name.text, n]));
  const bare = (n: ts.Node): string => n.getText(file).replace(/['"]/g, '');
  const members = (n: ts.InterfaceDeclaration | undefined): Array<{ name: string; type: ts.TypeNode }> =>
    (n?.members ?? []).flatMap(m => (ts.isPropertySignature(m) && m.type ? [{ name: bare(m.name), type: m.type }] : []));
  return new Map(members(named.get('DB')).map(t => [t.name,
    members(named.get(t.type.getText(file))).map(c => ({ name: c.name, type: c.type.getText(file) }))]));
}
/** A flag, a number or a time names nobody, whatever the column is called. */
const holdsText = (c: Column): boolean => !/\b(boolean|number|Date|Timestamp)\b/.test(c.type);

/** The names the table can have on SQLite. */
export function sqliteNamesOf(table: string, row: StoreRow): string[] {
  if (row.sqlite) return [row.sqlite];
  const snake = table.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  return [snake, `${snake}s`, `${snake}es`, snake.replace(/y$/, 'ies'), snake.replace('o_auth', 'oauth'), `${snake.replace('o_auth', 'oauth')}s`];
}

type InExport = { sections: readonly string[] } | { out: string };
export interface Facts {
  tables: Map<string, Column[]>;
  /** Every table name of the SQLite schema. */
  sqlite: ReadonlySet<string>;
  /** services/owner-export/erasure-map.ts. */
  steps: Readonly<Record<string, InExport>>;
  cascade: Readonly<Record<string, InExport>>;
  /** storage/erased-account-records.ts. */
  rules: ReadonlyArray<{ pg: string; column: string; action: string }>;
  /** storage/backup/account-tables.ts: restored with one account, and why the rest are not. */
  restored: ReadonlySet<string>;
  leftOut: Readonly<Record<string, string>>;
  /** storage/backup/ended-rights.ts, by PostgreSQL name. */
  rights: ReadonlySet<string>;
  /** utils/reserved-keys.ts, every key and prefix. */
  reserved: readonly string[];
  /** Whether an account move carries a record under the key (services/identity/internal/moved-record.ts). */
  keyStays: (key: string) => string | null;
  /** The names of the export's sections. */
  sections: ReadonlySet<string>;
}

/** The table's name on SQLite, as the SQLite schema has it. */
export const sqliteNameOf = (table: string, row: StoreRow, facts: Pick<Facts, 'sqlite'>): string | undefined =>
  sqliteNamesOf(table, row).find(n => facts.sqlite.has(n));

/** What the export's own list says of the table, or undefined when it does not name it. */
function listedExport(table: string, row: StoreRow, facts: Facts): InExport | undefined {
  const lite = sqliteNameOf(table, row, facts);
  return lite ? facts.cascade[lite] : undefined;
}
const written = (text: string): InExport => (text.startsWith('out: ') ? { out: text.slice(5) } : { sections: text.split(', ') });
export const exportAnswer = (table: string, row: StoreRow, facts: Facts): InExport | undefined =>
  listedExport(table, row, facts) ?? (row.export ? written(row.export) : undefined) ?? (row.step ? facts.steps[row.step] : undefined);

/** Every place where the register and the code disagree, in words that say what to do. */
export function problemsOf(register: Register, facts: Facts): string[] {
  const out: string[] = [];
  const say = (where: string, text: string): void => { out.push(`${where}: ${text}`); };
  for (const [table, columns] of facts.tables) {
    const row = register.tables[table];
    if (!row) { say(table, 'the table has no row in the register. Say whose it is, what it holds and what an erasure does with each column that names a person.'); continue; }
    for (const c of columns) {
      if (mayNameAPerson(c.name) && holdsText(c) && !row.columns?.[c.name]) say(`${table}.${c.name}`, 'the column can name a person and has no fate in the register.');
    }
  }
  for (const [table, row] of Object.entries(register.tables)) {
    const columns = facts.tables.get(table);
    if (!columns) { say(table, 'the register has a row for a table that is gone. Remove the row.'); continue; }
    if (!['person', 'shared', 'node'].includes(row.of)) say(table, `\`of\` is person, shared or node, not "${row.of}".`);
    if (!row.what || row.what.length < 10) say(table, '`what` says in a sentence what the table holds.');
    const fates = Object.entries(row.columns ?? {}).map(([name, text]) => ({ name, text, fate: fateOf(text) }));
    for (const { name, text, fate } of fates) {
      const at = `${table}.${name}`;
      if (!columns.some(c => c.name === name)) say(at, 'the register names a column that is gone. Remove it.');
      if (!fate) { say(at, `"${text}" is not a fate. scripts/lib/data-stores.ts lists them, and a kept name needs its reason.`); continue; }
      if (fate.kind === 'with') {
        const other = fates.find(f => f.name === fate.column)?.fate;
        if (!other || !ACTED.has(other.kind)) say(at, `it says "with ${fate.column}", and the erasure does nothing by that column.`);
      }
      if (fate.kind === 'through' && !register.tables[fate.table]) say(at, `it names the table ${fate.table}, which the register does not have.`);
    }
    if (row.step && !facts.steps[row.step]) say(table, `no erasure step is called "${row.step}".`);
    if (!sqliteNameOf(table, row, facts)) say(table, 'no table of the SQLite schema has this name. Give its SQLite name in `sqlite`.');
    if (row.of === 'person') {
      if (!row.goes && !fates.some(f => f.fate && (ACTED.has(f.fate.kind) || f.fate.kind === 'through'))) say(table, 'it is a person\'s, and no column says that an erasure takes the row or the name.');
      if (!exportAnswer(table, row, facts)) say(table, 'it is a person\'s, and nothing says where it is in the data export. Name the sections in `export`, or write `out: <why>`.');
      const deletes = row.goes || fates.some(f => f.fate?.kind === 'deleted');
      const lite = sqliteNameOf(table, row, facts);
      if (deletes && !row.step && lite && !facts.cascade[lite]) say(table, 'its rows are deleted with the account outside the storage cascade. Name the erasure step in `step`.');
    }
    if (row.export) {
      if (listedExport(table, row, facts)) say(table, '`export` repeats what services/owner-export/erasure-map.ts says. Remove it here.');
      const answer = written(row.export);
      if ('sections' in answer) for (const s of answer.sections) if (!facts.sections.has(s)) say(table, `the data export has no section "${s}".`);
    }
  }
  for (const rule of facts.rules) {
    const fate = fateOf(register.tables[rule.pg]?.columns?.[rule.column] ?? '');
    const wanted = rule.action === 'delete' ? 'deleted' : 'pseudonym';
    if (fate?.kind !== wanted) say(`${rule.pg}.${rule.column}`, `storage/erased-account-records.ts says ${rule.action}, and the register does not say "${wanted}".`);
  }
  const reserved = new Set(facts.reserved);
  for (const key of reserved) if (!register.memoryKeys[key]) say(`memory key ${key}`, 'the reserved key has no row in `memoryKeys`. Say what it holds.');
  for (const key of Object.keys(register.memoryKeys)) if (!reserved.has(key)) say(`memory key ${key}`, 'it is no longer reserved (utils/reserved-keys.ts). Remove the row.');
  return out;
}

const code = (s: string): string => `\`${s}\``;
const cell = (s: string): string => s.replace(/[\\|]/g, '\\$&').replace(/\s+/g, ' ').trim();

/** What an erasure does with the table, in one cell. */
function erasureCell(row: StoreRow): string {
  const parts: string[] = [];
  const by = new Map<string, string[]>();
  const kept = new Map<string, string[]>();
  for (const [name, text] of Object.entries(row.columns ?? {})) {
    const fate = fateOf(text);
    if (!fate) continue;
    if (fate.kind === 'deleted' || fate.kind === 'pseudonym' || fate.kind === 'removed') by.set(fate.kind, [...(by.get(fate.kind) ?? []), name]);
    if (fate.kind === 'kept') kept.set(fate.why, [...(kept.get(fate.why) ?? []), name]);
    if (fate.kind === 'through') parts.push(`${code(name)}: ${fate.why}.`);
  }
  const list = (kind: string): string => (by.get(kind) ?? []).map(code).join(', ');
  const lines: string[] = [];
  if (row.goes) lines.push(`The row is deleted ${row.goes}.`);
  if (by.has('deleted')) lines.push(`The row is deleted when the person is in ${list('deleted')}.`);
  if (by.has('pseudonym')) lines.push(`${by.has('deleted') ? 'In other people\'s rows a' : 'A'} pseudonym takes the place of the name in ${list('pseudonym')}.`);
  if (by.has('removed')) lines.push(`The name is taken out of ${list('removed')}.`);
  for (const [why, names] of kept) parts.push(`The name stays in ${names.map(code).join(', ')}: ${why}.`);
  const all = [...lines, ...parts];
  return all.length ? all.join(' ') : 'Names no person.';
}
function exportCell(table: string, row: StoreRow, facts: Facts): string {
  const answer = exportAnswer(table, row, facts);
  if (answer) return 'sections' in answer ? `Yes: ${answer.sections.map(code).join(', ')}` : `No. ${answer.out}`;
  return row.of === 'shared' ? 'No. It belongs to the people who share it.' : 'No. It is the node\'s own.';
}
function restoreCell(table: string, row: StoreRow, facts: Facts): string {
  const lite = sqliteNameOf(table, row, facts) ?? '';
  if (facts.restored.has(table)) return 'Yes';
  return facts.leftOut[lite] ? `No. ${facts.leftOut[lite]}` : 'No';
}

const HEADS: Array<[StoreRow['of'], string, string]> = [
  ['person', 'What belongs to one person', 'These rows are one account\'s own, or its agents\' and apps\'.'],
  ['shared', 'What people share', 'These rows belong to an organism, a conversation, a sale or a published thing. They stay when one person leaves.'],
  ['node', 'What is the node\'s own', 'These rows are about the server itself.'],
];

/** docs/data-stores.md, whole. */
export function renderPage(register: Register, facts: Facts): string {
  const lines = [
    '# Data stores', '',
    '<!-- Written by `pnpm build:data-stores` from aimeat/security/data-stores.json and the lists it names. Do not edit it by hand. -->', '',
    'Every table an AIMEAT node keeps, whose it is, and what happens to it when a person erases their account,',
    'exports their data, moves to another server or is restored from a backup. For an operator who answers for',
    'people\'s data, and for a developer who adds a table. What the node promises is in [data-ownership.md](data-ownership.md).', '',
    '## How to read it', '',
    '- **Erasure** says what `DELETE /v1/owners/{name}` does with the row. A pseudonym (`erased:<hash>`) takes the place of the name when the row is somebody else\'s record too, or when the law keeps it.',
    '- **Export** names the sections of the account export (`GET /v1/owners/{name}/export`).',
    '- **Restore of one account** says whether an operator who restores one account from a backup gets the row back.',
    '- **Move.** A move to another server carries what the table "What a move carries" lists. Everything else stays at the old server.',
    '- **Restore of the whole server.** Every table comes back as it was in the backup, with two exceptions. An account erased after the backup is erased again. In the tables marked *right*, a permission or a sign-in that ended after the backup stays ended.',
    '', '`pnpm check:data-stores` refuses a new table, a new column that can name a person and a new reserved memory key that this register does not answer for. `test/unit/data-stores.test.ts` erases a real account on both databases and compares every column with what is said here.', '',
  ];
  const rows = Object.entries(register.tables).sort(([a], [b]) => a.localeCompare(b, 'en'));
  for (const [of, head, intro] of HEADS) {
    lines.push(`## ${head}`, '', intro, '', '| Table | What it holds | Erasure | Export | Restore of one account |', '|---|---|---|---|---|');
    for (const [table, row] of rows.filter(([, r]) => r.of === of)) {
      lines.push(`| ${code(table)}${facts.rights.has(table) ? ' (*right*)' : ''} | ${cell(row.what)} | ${cell(erasureCell(row))} | ${cell(exportCell(table, row, facts))} | ${cell(restoreCell(table, row, facts))} |`);
    }
    lines.push('');
  }
  lines.push('## What a move carries', '', '| Table | What goes to the new server |', '|---|---|');
  for (const [table, row] of rows) if (row.move) lines.push(`| ${code(table)} | ${cell(row.move)} |`);
  lines.push('', '## Reserved memory keys', '',
    'These records are in the table `Memory` under a key that the node itself keeps or reads as a setting. Each is deleted with the account and is in the export section `memories`, where a credential shows only that it is set.', '',
    '| Key | What it holds | Moves with the account |', '|---|---|---|');
  for (const [key, what] of Object.entries(register.memoryKeys).sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const why = facts.keyStays(key.endsWith('.') ? `${key}x` : key);
    lines.push(`| ${code(key)} | ${cell(what)} | ${why === null ? 'Yes' : why === 'secret' ? 'No. It is a credential.' : 'No. A service of this server keeps it.'} |`);
  }
  return `${lines.join('\n')}\n`;
}
