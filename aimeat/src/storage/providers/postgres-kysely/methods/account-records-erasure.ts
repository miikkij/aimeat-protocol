/**
 * @file src/storage/providers/postgres-kysely/methods/account-records-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL for the 28 identity columns an account erasure decides by one list
 *   (../../../erased-account-records.ts): each row is deleted with the account or keeps standing under
 *   the erasure's pseudonym. deleteOwnerCascade (owner-cascade.ts) calls it inside its transaction,
 *   with the pseudonym the work and the receipts took. The SQLite twin is
 *   sqlite/repos/account-records-erasure.ts.
 * @structure eraseAccountRecordsDb(db, name, ghiis, actors, pseudonym)
 * @usage await eraseAccountRecordsDb(db, name, ghiis, actors, pseudonym);
 * @version-history
 *   v1.3.0 — 2026-12-22 — The person leaves the member lists and invitations of every group thread
 *     (threadWithoutAccount), and other people's acceptances of them are deleted (security review
 *     portion 32).
 *   v1.2.0 — 2026-12-06 — ERASED_ACCOUNT_CLEARED: the columns a staying row loses first (a company's
 *     own e-invoice account and key, its signatories).
 *   v1.1.0 — 2026-11-08 — The person's receiver principals are found in the columns a receiver writes
 *     and named by the pseudonym too (RECEIVER_PRINCIPAL_COLUMNS; secaudit2026nov08b round 15).
 *   v1.0.0 — 2026-10-14 — Initial (QA audit 2026-10-14, K3).
 */
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db-types.js';
import { ERASED_ACCOUNT_RECORDS, ERASED_ACCOUNT_CLEARED, RECEIVER_PRINCIPAL_COLUMNS, erasedIdentities, receiverPrincipalPatterns, threadWithoutAccount } from '../../../erased-account-records.js';
import { partyIdentities } from '../../../erased-party.js';

/** Every receiver principal of the person that a row or an audit row names. The list is fixed, never a caller's. */
async function receiverPrincipalsDb(db: Kysely<DB>, name: string, ghiis: string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const pattern of receiverPrincipalPatterns(name, ghiis)) {
    for (const c of RECEIVER_PRINCIPAL_COLUMNS) {
      const column = sql.ref(c.column);
      const r = await sql<{ v: string | null }>`SELECT DISTINCT ${column} AS v FROM ${sql.table(c.pg)} WHERE ${column} LIKE ${pattern} ESCAPE '\\'`.execute(db);
      for (const row of r.rows) if (row.v) found.add(row.v);
    }
  }
  return [...found].sort();
}

/**
 * Take the person and their agents out of the member lists and invitations of every group thread. The
 * rows are locked, so a change of a member list at the same moment (changeConversation) follows it.
 */
async function eraseThreadMembershipDb(db: Kysely<DB>, name: string, ghiis: string[]): Promise<number> {
  let touched = 0;
  for (const ghii of ghiis) {
    const suffix = `#${ghii}`;
    const { rows } = await sql<{ id: string; participants: string[]; invited: string[] | null; createdBy: string; alias: string | null }>`
      SELECT "id", "participants", "invited", "createdBy", "alias" FROM "Conversation" AS c
      WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(c."participants" || COALESCE(c."invited", '[]'::jsonb)) AS e(v)
        WHERE e.v = ${ghii} OR right(e.v, ${suffix.length}) = ${suffix})
      ORDER BY "id" FOR UPDATE`.execute(db);
    for (const r of rows) {
      const left = threadWithoutAccount({ participants: r.participants, invited: r.invited ?? [], createdBy: r.createdBy, alias: r.alias ?? undefined }, name, ghiis);
      if (!left) continue;
      await sql`UPDATE "Conversation" SET "participants" = ${JSON.stringify(left.participants)}::jsonb,
        "invited" = ${JSON.stringify(left.invited)}::jsonb, "createdBy" = ${left.createdBy} WHERE "id" = ${r.id}`.execute(db);
      touched++;
    }
  }
  return touched;
}

/**
 * Delete the acceptances other people gave the person and their agents: an accepted contact writes
 * without a request, and the next holder of the name was not accepted by anybody. A waiting request and
 * a block stay as they are, because both hold the name's messages back.
 */
async function eraseAcceptancesDb(db: Kysely<DB>, name: string, ghiis: string[]): Promise<number> {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  const r = await db.deleteFrom('ContactConsent').where('state', '=', 'accepted')
    .where(eb => eb.or([eb('contactId', 'in', exact), ...suffixPatterns.map(p => eb('contactId', 'like', p))])).executeTakeFirst();
  return Number(r.numDeletedRows ?? 0);
}

/** Delete or pseudonymise every row of the 28 columns that names the person. Returns the rows touched. */
export async function eraseAccountRecordsDb(
  db: Kysely<DB>, name: string, ghiis: string[], actors: string[], pseudonym: string,
): Promise<number> {
  const ids = erasedIdentities(name, ghiis, actors, pseudonym);
  let touched = await eraseThreadMembershipDb(db, name, ghiis) + await eraseAcceptancesDb(db, name, ghiis);
  // A credential and other people's names leave a row that stays, before it takes the pseudonym.
  // The table and the columns come from the fixed list, never from a caller.
  for (const c of ERASED_ACCOUNT_CLEARED) {
    const set = sql.join(c.clear.map(col => sql`${sql.ref(col)} = NULL`), sql`, `);
    for (const { identity } of ids) {
      const r = await sql`UPDATE ${sql.table(c.pg)} SET ${set} WHERE ${sql.ref(c.column)} = ${identity}`.execute(db);
      touched += Number(r.numAffectedRows ?? 0);
    }
  }
  for (const rule of ERASED_ACCOUNT_RECORDS) {
    // The table and column come from the fixed list above, never from a caller.
    const table = sql.table(rule.pg);
    const column = sql.ref(rule.column);
    for (const { identity, replacement } of ids) {
      const r = rule.action === 'delete'
        ? await sql`DELETE FROM ${table} WHERE ${column} = ${identity}`.execute(db)
        : await sql`UPDATE ${table} SET ${column} = ${replacement} WHERE ${column} = ${identity}`.execute(db);
      touched += Number(r.numAffectedRows ?? 0);
    }
  }
  // The receivers' principals, numbered after the identities above so no two values meet.
  const receivers = await receiverPrincipalsDb(db, name, ghiis);
  const receiverIds = erasedIdentities(name, ghiis, [...actors, ...receivers], pseudonym).slice(ids.length);
  for (const c of RECEIVER_PRINCIPAL_COLUMNS) {
    const table = sql.table(c.pg);
    const column = sql.ref(c.column);
    for (const { identity, replacement } of receiverIds) {
      const r = await sql`UPDATE ${table} SET ${column} = ${replacement} WHERE ${column} = ${identity}`.execute(db);
      touched += Number(r.numAffectedRows ?? 0);
    }
  }
  return touched;
}
