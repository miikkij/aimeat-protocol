/**
 * @file test/unit/removed-app-columns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The list an account deletion looks for removed ecosystem apps in
 *   (src/storage/removed-app-columns.ts) names every column the per-identity cascades delete by. A table
 *   added to a cascade and not to the list would leave what a removed app holds in it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/removed-app-columns.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { CASCADE_IDENTITY_COLUMNS } from '../../src/storage/removed-app-columns.js';

const read = (path: string): string => readFileSync(new URL(`../../src/storage/providers/${path}`, import.meta.url), 'utf8');
/** The body of one function, up to the line that closes it at `indent`. */
const body = (source: string, start: string, indent: string): string => {
  const from = source.indexOf(start);
  expect(from, `${start} is in the file`).toBeGreaterThan(0);
  return source.slice(from, source.indexOf(`\n${indent}}`, from));
};

describe('the columns a removed app is looked for in', () => {
  it('are every one the Postgres cascade deletes by', () => {
    const cascade = body(read('postgres-kysely/methods/identity-erasure.ts'), 'export async function cascadeDeleteIdentityData', '');
    const found = new Set<string>();
    for (const statement of cascade.matchAll(/deleteFrom\('(\w+)'\)([\s\S]*?);/g)) {
      for (const column of statement[2]!.matchAll(/\('(\w+)', '=', gaii\)/g)) {
        // A delete by the id of the identity's own connections names the connection, not the table.
        if (!/'in', db\.selectFrom/.test(statement[2]!)) found.add(`${statement[1]}.${column[1]}`);
      }
    }
    expect([...found].sort()).toEqual([...new Set(CASCADE_IDENTITY_COLUMNS.map(c => `${c.pg}.${c.column}`))].sort());
  });

  it('are every one the SQLite cascade deletes by', () => {
    const cascade = body(read('sqlite/methods/owner-cascade.ts'), 'cascadeDeleteAgentData(this: SqliteStorage', '  ');
    const found = new Set<string>(['board_posts.authorGaii']); // read by a recursive query, with its replies
    for (const [, table, where] of cascade.matchAll(/'DELETE FROM (\w+) WHERE ([^'(]*)'\)\.run\(gaii/g)) {
      for (const [, column] of where!.matchAll(/(\w+) = \?/g)) found.add(`${table}.${column}`);
    }
    expect([...found].sort()).toEqual([...new Set(CASCADE_IDENTITY_COLUMNS.map(c => `${c.sqlite}.${c.sqliteColumn ?? c.column}`))].sort());
  });
});
