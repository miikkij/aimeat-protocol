/**
 * @file src/storage/providers/postgres-kysely/methods/account-records-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres SQL for the identity columns an account erasure decides by one list
 *   (../../../erased-account-records.ts ERASED_ACCOUNT_RECORDS): each row is deleted with the account or
 *   keeps standing under the erasure's pseudonym. deleteOwnerCascade (owner-cascade.ts) calls it inside
 *   its transaction, with the pseudonym the work and the receipts took. The name inside the values of
 *   other people's records goes with it (named-in-others-erasure.ts). The SQLite twin is
 *   sqlite/repos/account-records-erasure.ts.
 * @structure eraseAccountRecordsDb(db, name, ghiis, actors, pseudonym) · eraseRecordsOfIdentitiesDb(db, ids) ·
 *   eraseNamedPlacesDb(db, name, ghiis, holderSince, pseudonym)
 * @usage await eraseAccountRecordsDb(db, name, ghiis, actors, pseudonym);
 * @version-history
 *   v1.6.0 — 2026-12-26 — The names `<account>/<name>` its uninstalls wrote down are deleted.
 *   v1.6.0 — 2026-12-25 — The marks, contact links, labels and approvals of other people lose the name, in the
 *     erasure and in the pass after its commit (security review portion 59, F-e8f33f27eb, F-29bd08f5de,
 *     F-1b581e15b8, C3).
 *   v1.5.0 — 2026-12-25 — removedActorsDb: the rows of an agent removed before the account go too (change-prover).
 *   v1.4.3 — 2026-12-25 — eraseRecordsOfIdentitiesDb is a function of its own, for what removed apps of
 *     erased accounts left (methods/erased-app-remains.ts; security review, decisions of portions 53 and 54).
 *   v1.4.2 — 2026-12-24 — stopUsageRunsDb is exported for work-forget.ts.
 *   v1.4.1 — 2026-12-23 — stopUsageRunsDb: a usage summary run beside the erasure writes nothing back (change-prover, security review portion 49).
 *   v1.4.0 — 2026-12-23 — eraseCounterpartiesDb: the usage rows of other accounts name the person by the
 *     pseudonym (security review portion 49).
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
import { ERASED_ACCOUNT_RECORDS, ERASED_ACCOUNT_CLEARED, ERASED_COUNTERPARTY_TABLES, RECEIVER_PRINCIPAL_COLUMNS, erasedIdentities, receiverPrincipalPatterns, threadWithoutAccount } from '../../../erased-account-records.js';
import { isPartyIdentity, partyIdentities } from '../../../erased-party.js';
import { lockBoardsOfDb } from './board-threads.js';
import { eraseNamesInOthersRecordsDb } from './named-in-others-erasure.js';
import { renameDoersOfDb } from './names-left-in-others.js';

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

/** When the account that has the name now was made; null when nobody has it. */
type HolderSince = () => Promise<string | null>;

/**
 * Take the person and their agents out of the member lists and invitations of every group thread. The
 * rows are locked, so a change of a member list at the same moment (changeConversation) follows it.
 */
async function eraseThreadMembershipDb(db: Kysely<DB>, name: string, ghiis: string[], holderSince?: HolderSince): Promise<number> {
  let touched = 0;
  for (const ghii of ghiis) {
    const suffix = `#${ghii}`;
    const { rows } = await sql<{ id: string; participants: string[]; invited: string[] | null; createdBy: string; alias: string | null; updatedAt: Date }>`
      SELECT "id", "participants", "invited", "createdBy", "alias", "updatedAt" FROM "Conversation" AS c
      WHERE EXISTS (SELECT 1 FROM jsonb_array_elements_text(c."participants" || COALESCE(c."invited", '[]'::jsonb)) AS e(v)
        WHERE e.v = ${ghii} OR right(e.v, ${suffix.length}) = ${suffix})
      ORDER BY "id" FOR UPDATE`.execute(db);
    const since = rows.length && holderSince ? await holderSince() : null;
    for (const r of rows) {
      if (since && new Date(r.updatedAt) > new Date(since)) continue;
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
async function eraseAcceptancesDb(db: Kysely<DB>, name: string, ghiis: string[], holderSince?: HolderSince): Promise<number> {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  const rows = await db.selectFrom('ContactConsent').select(['id', 'updatedAt']).where('state', '=', 'accepted')
    .where(eb => eb.or([eb('contactId', 'in', exact), ...suffixPatterns.map(p => eb('contactId', 'like', p))])).orderBy('id').forUpdate().execute();
  const since = rows.length && holderSince ? await holderSince() : null;
  const gone = rows.filter(r => !since || new Date(r.updatedAt) <= new Date(since)).map(r => r.id);
  if (gone.length) await db.deleteFrom('ContactConsent').where(sql<boolean>`"id" = ANY(${gone}::text[])`).execute();
  return gone.length;
}

/**
 * The two above and the names in other people's records once more, after the erasure's commit, inside
 * the caller's transaction. Each locks its rows and only then asks since when a new holder has the name:
 * a row that names the account while nobody has the name is the erased one's, and a later change of the
 * row waits for this one. The boards of the marked posts are locked first, as in the erasure.
 */
export async function eraseNamedPlacesDb(db: Kysely<DB>, name: string, ghiis: string[], holderSince: HolderSince, pseudonym: string): Promise<number> {
  await lockBoardsOfDb(db, ghiis);
  return await eraseThreadMembershipDb(db, name, ghiis, holderSince) + await eraseAcceptancesDb(db, name, ghiis, holderSince)
    + await renameDoersOfDb(db, name, ghiis, pseudonym, holderSince) + await eraseNamesInOthersRecordsDb(db, name, ghiis, pseudonym, holderSince);
}

/** Name the person by the pseudonym in the usage rows of other accounts (ERASED_COUNTERPARTY_TABLES). */
async function eraseCounterpartiesDb(db: Kysely<DB>, ids: Array<{ identity: string; replacement: string }>): Promise<number> {
  const from = ids.map(i => i.identity);
  const to = ids.map(i => i.replacement);
  const named = (value: ReturnType<typeof sql>) => sql`(SELECT e.r FROM unnest(${from}::text[], ${to}::text[]) AS e(i, r) WHERE e.i = ${value})`;
  const party = sql`"counterpartyGhii"`;
  const inspected = sql`"meta"->>'inspected'`;
  let touched = 0;
  for (const t of ERASED_COUNTERPARTY_TABLES) {
    const setMeta = t.meta
      ? sql`, "meta" = CASE WHEN ${inspected} = ANY(${from}::text[]) THEN jsonb_set("meta", '{inspected}', to_jsonb(${named(inspected)})) ELSE "meta" END`
      : sql``;
    const orMeta = t.meta ? sql`OR ${inspected} = ANY(${from}::text[])` : sql``;
    const r = await sql`UPDATE ${sql.table(t.pg)} SET "counterpartyGhii" = COALESCE(${named(party)}, "counterpartyGhii") ${setMeta}
      WHERE "counterpartyGhii" = ANY(${from}::text[]) ${orMeta}`.execute(db);
    touched += Number(r.numAffectedRows ?? 0);
  }
  return touched;
}

/**
 * Move both cursors of the usage summaries by nothing: a run that read its rows before the
 * erasure writes only while the cursor stands where it read them (advanceUsageRollup), so it writes none of
 * them, and the next run reads the rows as the erasure left them. A longer id sorts after the last counted
 * row and before every other one. Before the rows go, so a run that is writing now ends first.
 */
export async function stopUsageRunsDb(db: Kysely<DB>): Promise<void> {
  await sql`INSERT INTO "UsageRollupState" ("stream", "lastTs", "lastId", "updatedAt") VALUES ('call', '', '0', ${new Date().toISOString()}), ('llm', '', '0', ${new Date().toISOString()})
    ON CONFLICT ("stream") DO UPDATE SET "lastId" = "UsageRollupState"."lastId" || '0'`.execute(db);
}

/**
 * Delete or pseudonymise every row of the listed columns that names one of these identities. The caller ran
 * stopUsageRunsDb first in the same transaction. Returns the rows touched.
 */
export async function eraseRecordsOfIdentitiesDb(db: Kysely<DB>, ids: Array<{ identity: string; replacement: string }>): Promise<number> {
  let touched = 0;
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
  return touched + await eraseCounterpartiesDb(db, ids);
}

/**
 * The agents and apps of the person that one of the listed columns names and `known` does not: an agent
 * removed before the account has no record to list it by, and an agent of the next holder of the name
 * would have the same identity. The tables and columns come from the fixed list, never from a caller.
 */
async function removedActorsDb(db: Kysely<DB>, name: string, ghiis: string[], known: readonly string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const like of partyIdentities(name, ghiis).suffixPatterns) {
    const lookups = ERASED_ACCOUNT_RECORDS.map(({ pg, column }) => sql`SELECT ${sql.ref(column)} AS id FROM ${sql.table(pg)} WHERE ${sql.ref(column)} LIKE ${like}`);
    const { rows } = await sql<{ id: string }>`${sql.join(lookups, sql` UNION `)}`.execute(db);
    for (const r of rows) if (isPartyIdentity(r.id, name, ghiis) && !known.includes(r.id)) found.add(r.id);
  }
  return [...found].sort();
}

/**
 * Delete or pseudonymise every row of the listed columns that names the person, and take the name out of
 * the values of other people's records. Returns the rows touched.
 */
export async function eraseAccountRecordsDb(
  db: Kysely<DB>, name: string, ghiis: string[], listed: string[], pseudonym: string,
): Promise<number> {
  const actors = [...listed, ...await removedActorsDb(db, name, ghiis, listed)];
  const ids = erasedIdentities(name, ghiis, actors, pseudonym);
  await stopUsageRunsDb(db);
  // A released `<account>/<name>` names the person and serves their reinstall alone; a bare one stays below.
  const released = await sql`DELETE FROM "ReleasedComponentName" WHERE left("name", ${name.length + 1}::int) = ${`${name}/`}`.execute(db);
  let touched = Number(released.numAffectedRows ?? 0);
  touched += await eraseThreadMembershipDb(db, name, ghiis) + await eraseAcceptancesDb(db, name, ghiis);
  touched += await eraseRecordsOfIdentitiesDb(db, ids);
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
  return touched + await eraseNamesInOthersRecordsDb(db, name, ghiis, pseudonym);
}
