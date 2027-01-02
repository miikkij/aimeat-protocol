/**
 * @file scripts/check-data-stores.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Holds the register of data stores (security/data-stores.json) to the code. It fails on a
 *   table, a column that can name a person or a reserved memory key the register does not answer for, on a
 *   row for something that is gone, on a fate that disagrees with storage/erased-account-records.ts, and on
 *   a docs/data-stores.md that is not what the register gives. What a row says is in scripts/lib/data-stores.ts;
 *   test/unit/data-stores.test.ts is the half that runs an erasure.
 * @structure facts(root) · main()
 * @usage
 *   cd aimeat && pnpm check:data-stores     # the gate
 *   cd aimeat && pnpm build:data-stores     # write docs/data-stores.md
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { databaseTables, problemsOf, readRegister, renderPage, REGISTER_PATH, type Facts } from './lib/data-stores.js';
import { CASCADE_TABLES_IN_EXPORT, ERASURE_STEPS_IN_EXPORT } from '../src/services/owner-export/erasure-map.js';
import { ERASED_ACCOUNT_RECORDS } from '../src/storage/erased-account-records.js';
import { ACCOUNT_TABLES, LEFT_OUT } from '../src/storage/backup/account-tables.js';
import { RIGHTS } from '../src/storage/backup/ended-rights.js';
import * as keys from '../src/utils/reserved-keys.js';
import { recordStays } from '../src/services/identity/internal/moved-record.js';

const PAGE = join('..', 'docs', 'data-stores.md');

const sourcesUnder = (dir: string): string => readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter(f => f.endsWith('.ts')).map(f => readFileSync(join(dir, f), 'utf8')).join('\n');

/** What the code says, read from the files and lists that decide it. */
export function facts(root: string): Facts {
  const at = (...p: string[]): string => join(root, 'src', ...p);
  const sqlite = sourcesUnder(at('storage', 'providers', 'sqlite'));
  const exported = sourcesUnder(at('services', 'owner-export'));
  return {
    tables: databaseTables(readFileSync(at('storage', 'providers', 'postgres-kysely', 'db-types.ts'), 'utf8')),
    sqlite: new Set([...sqlite.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? "?(\w+)"?\s*\(/g)].map(m => m[1])),
    steps: ERASURE_STEPS_IN_EXPORT,
    cascade: CASCADE_TABLES_IN_EXPORT,
    rules: ERASED_ACCOUNT_RECORDS,
    restored: new Set(ACCOUNT_TABLES.map(t => t.names[0])),
    leftOut: LEFT_OUT,
    rights: new Set(RIGHTS.map(r => r.tables[0])),
    reserved: [...keys.RESERVED_OWNER_KEY_PREFIXES, ...keys.SERVER_WRITTEN_KEYS, ...keys.SERVER_WRITTEN_KEY_PREFIXES,
      ...keys.SERVICE_OWNED_KEYS, ...keys.SERVICE_OWNED_KEY_PREFIXES],
    keyStays: key => recordStays(key),
    sections: new Set([...exported.matchAll(/'([a-z][a-z_]+)'/g)].map(m => m[1])),
  };
}

function main(): void {
  const register = readRegister(process.cwd());
  const now = facts(process.cwd());
  const problems = problemsOf(register, now);
  if (!problems.length) {
    const page = renderPage(register, now);
    if (process.argv.includes('--write')) writeFileSync(PAGE, page);
    else if (readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n') !== page) problems.push('docs/data-stores.md is not what the register gives. Run pnpm build:data-stores.');
  }
  if (problems.length) {
    console.error(`check:data-stores: ${problems.length} problem(s). The register is aimeat/${REGISTER_PATH}.\n`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(`check:data-stores: ${Object.keys(register.tables).length} tables and ${Object.keys(register.memoryKeys).length} reserved memory keys have an answer.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
