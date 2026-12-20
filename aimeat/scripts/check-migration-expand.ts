/**
 * @file scripts/check-migration-expand.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new Postgres migration only expands the schema, so the previous release's code keeps
 *   working on it. A deploy without a gap starts the new version beside the old one on one database:
 *   the new process runs its migrations at start while the old one still serves for some seconds, and
 *   a migration that removes, renames or tightens what the old code uses makes the old process fail
 *   until it stops (wish-node-prerequisites-for-a-deploy-of-aimeat-io-without-a-gap).
 *
 *   THE RULE. A migration file numbered RULE_FROM or later may add: a table, a nullable column or one
 *   with a default, an index, a function. It may not, in one release: drop a table, view, type,
 *   schema, column, index, constraint or default; rename anything; set a column NOT NULL or change its
 *   type; add a NOT NULL column without a default; add a primary key, unique, check or foreign key
 *   constraint, or a unique index, to a table the file did not create. Such a contraction comes one
 *   release later, when no running code uses the old shape, and that file says so on a line
 *   `-- contract: <which release stopped using it, and why>`; the line lets the file contract and
 *   names it for a reviewer. Earlier files are left as they are: 0018, 0033, 0046, 0055 and 0155 would
 *   have broken the code before them.
 *
 *   WHAT IT DOES NOT SEE. A data migration at start (server-bootstrap/service-init.ts) follows the same
 *   rule by hand. An index built in a migration holds the table's writes while it builds (a migration
 *   runs in a transaction, so CONCURRENTLY is not open to it); on a large table that is a pause for the
 *   old process, not a failure, and is left to the author. SQLite's schema code is not read: several
 *   processes on one database need PostgreSQL (docs/it-adoption/18-scope-and-deployment-patterns.md).
 * @structure RULE_FROM · CONTRACT_MARK · stripSql() · statementsOf() · expandFindings() · main()
 * @usage cd aimeat && pnpm check:migration-expand     # in check:fast
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-node-prerequisites-for-a-deploy-of-aimeat-io-without-a-gap).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AIMEAT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = path.join(AIMEAT, 'src/storage/providers/postgres-kysely/migrations');

/** The first migration number the rule holds. Every file before it is on main as it is. */
export const RULE_FROM = 171;

/** A line that lets a file contract, with its reason: `-- contract: 0175 stopped reading x; ...`. */
export const CONTRACT_MARK = /^\s*--\s*contract:\s*(.{20,})$/im;

export interface ExpandFinding { file: string; line: number; statement: string; why: string }

/** The SQL without its comments and quoted text, line breaks kept so a finding names its line. */
export function stripSql(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === '--') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (two === '/*') {
      const end = sql.indexOf('*/', i + 2);
      const body = sql.slice(i, end < 0 ? sql.length : end + 2);
      out += body.replace(/[^\n]/g, ' ');
      i += body.length;
      continue;
    }
    if (sql[i] === '\'') {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === '\'' && sql[j + 1] !== '\'')) j += sql[j] === '\'' ? 2 : 1;
      out += '\'\'' + sql.slice(i + 1, j).replace(/[^\n]/g, '');
      i = j + 1;
      continue;
    }
    if (sql[i] === '$') {
      // A dollar-quoted body ($$ ... $$ or $tag$ ... $tag$): a function's text, not this file's DDL.
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        const body = sql.slice(i, end < 0 ? sql.length : end + tag.length);
        out += body.replace(/[^\n]/g, ' ');
        i += body.length;
        continue;
      }
    }
    out += sql[i];
    i++;
  }
  return out;
}

/** The statements of a stripped file, each with the line it starts on. */
export function statementsOf(stripped: string): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  let line = 1;
  for (const part of stripped.split(';')) {
    const lead = part.length - part.trimStart().length;
    const startLine = line + (part.slice(0, lead).match(/\n/g)?.length ?? 0);
    const text = part.trim().replace(/\s+/g, ' ');
    if (text) out.push({ text, line: startLine });
    line += part.match(/\n/g)?.length ?? 0;
  }
  return out;
}

/** The ALTER TABLE target, or null. */
const alteredTable = (s: string): string | null =>
  /^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?("?[\w.]+"?)/i.exec(s)?.[1]?.replace(/"/g, '').toLowerCase() ?? null;

/** The contractions one statement makes, as reasons. */
function contractionsOf(s: string, createdHere: Set<string>): string[] {
  const why: string[] = [];
  const test = (re: RegExp, reason: string) => { if (re.test(s)) why.push(reason); };
  test(/^DROP\s+(TABLE|VIEW|MATERIALIZED\s+VIEW|TYPE|SCHEMA)\b/i, 'drops what the previous release may read');
  test(/^DROP\s+INDEX\b/i, 'drops an index the previous release may need (an ON CONFLICT names a unique index)');
  test(/^ALTER\s+\w+(\s+\w+)?\s+[\w."]+\s+RENAME\b|\bRENAME\s+(COLUMN|CONSTRAINT|TO)\b/i, 'renames what the previous release names');
  const table = alteredTable(s);
  if (table) {
    test(/\bDROP\s+(COLUMN\b|CONSTRAINT\b)/i, 'drops a column or a constraint the previous release may use');
    test(/\bSET\s+NOT\s+NULL\b/i, 'sets a column NOT NULL, which refuses the previous release\'s inserts without it');
    test(/\bALTER\s+(COLUMN\s+)?[\w"]+\s+(SET\s+DATA\s+)?TYPE\b/i, 'changes a column\'s type');
    test(/\bALTER\s+(COLUMN\s+)?[\w"]+\s+DROP\s+DEFAULT\b/i, 'drops a default the previous release\'s inserts may rely on');
    for (const clause of s.split(/\bADD\s+COLUMN\b/i).slice(1)) {
      const col = clause.split(/,\s*ADD\b/i)[0];
      if (/\bNOT\s+NULL\b/i.test(col) && !/\bDEFAULT\b/i.test(col)) { why.push('adds a NOT NULL column without a default, which refuses the previous release\'s inserts'); break; }
    }
    if (!createdHere.has(table) && /\bADD\s+(CONSTRAINT\s+[\w"]+\s+)?(PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|EXCLUDE)\b/i.test(s)) {
      why.push('adds a constraint to an existing table, which can refuse the previous release\'s writes');
    }
  }
  const unique = /^CREATE\s+UNIQUE\s+INDEX\b.*?\bON\s+(?:ONLY\s+)?("?[\w.]+"?)/i.exec(s);
  if (unique && !createdHere.has(unique[1].replace(/"/g, '').toLowerCase())) {
    why.push('adds a unique index to an existing table, which can refuse the previous release\'s writes');
  }
  return why;
}

/** The findings of one migration file: none before RULE_FROM, none in a file with a contract line. */
export function expandFindings(file: string, sql: string): ExpandFinding[] {
  const number = Number(/^(\d+)_/.exec(file)?.[1] ?? NaN);
  if (!Number.isFinite(number) || number < RULE_FROM) return [];
  if (CONTRACT_MARK.test(sql)) return [];
  const statements = statementsOf(stripSql(sql));
  const createdHere = new Set(statements
    .map(st => /^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("?[\w.]+"?)/i.exec(st.text)?.[1])
    .filter((t): t is string => !!t).map(t => t.replace(/"/g, '').toLowerCase()));
  const out: ExpandFinding[] = [];
  for (const st of statements) {
    for (const why of contractionsOf(st.text, createdHere)) out.push({ file, line: st.line, statement: st.text.slice(0, 120), why });
  }
  return out;
}

function main(): void {
  const files = readdirSync(MIGRATIONS).filter(f => f.endsWith('.sql')).sort();
  const findings = files.flatMap(f => expandFindings(f, readFileSync(path.join(MIGRATIONS, f), 'utf-8')));
  const checked = files.filter(f => Number(/^(\d+)_/.exec(f)?.[1]) >= RULE_FROM).length;
  if (findings.length === 0) {
    console.log(`check:migration-expand: ${checked} migration(s) from ${String(RULE_FROM).padStart(4, '0')} on only expand the schema.`);
    return;
  }
  console.error(`check:migration-expand: ${findings.length} contraction(s) in a migration the previous release's code would run beside:`);
  for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.why}\n      ${f.statement}`);
  console.error('Split it: expand now (a nullable column, a new table, a copy), and contract one release later in a file with the line '
    + '`-- contract: <which release stopped using it, and why>`. Why: aimeat/scripts/check-migration-expand.ts.');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
