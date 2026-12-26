/**
 * @file src/storage/providers/sqlite/repos/account-records-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite SQL for the identity columns an account erasure decides by one list
 *   (../../../erased-account-records.ts ERASED_ACCOUNT_RECORDS): each row is deleted with the account or
 *   keeps standing under the erasure's pseudonym. deleteOwner (methods/identity.ts) calls it inside its
 *   own transaction, with the pseudonym the work and the receipts took. The name inside the values of
 *   other people's records goes with it (named-in-others-erasure.ts). The PostgreSQL twin is
 *   postgres-kysely/methods/account-records-erasure.ts.
 * @structure eraseAccountRecords(db, name, ghiis, actors, pseudonym) · eraseRecordsOfIdentities(db, ids) ·
 *   eraseNamedPlaces(db, name, ghiis, upTo, pseudonym)
 * @usage eraseAccountRecords(this.db, name, ghiis, actors, pseudonym);
 * @version-history
 *   v1.6.0 — 2026-12-26 — The names `<account>/<name>` its uninstalls wrote down are deleted.
 *   v1.6.0 — 2026-12-25 — The marks, contact links, labels and approvals of other people lose the name, in the
 *     erasure and in the pass after its commit (security review portion 59, F-e8f33f27eb, F-29bd08f5de,
 *     F-1b581e15b8, C3).
 *   v1.5.0 — 2026-12-25 — removedActors: the rows of an agent removed before the account go too (change-prover).
 *   v1.4.3 — 2026-12-25 — eraseRecordsOfIdentities is a function of its own, for what removed apps of
 *     erased accounts left (repos/erased-app-remains.ts; security review, decisions of portions 53 and 54).
 *   v1.4.2 — 2026-12-24 — stopUsageRuns is exported for work-forget.ts.
 *   v1.4.1 — 2026-12-23 — stopUsageRuns: a usage summary run beside the erasure writes nothing back (change-prover, security review portion 49).
 *   v1.4.0 — 2026-12-23 — eraseCounterparties: the usage rows of other accounts name the person by the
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
import type Database from 'better-sqlite3';
import { ERASED_ACCOUNT_RECORDS, ERASED_ACCOUNT_CLEARED, ERASED_COUNTERPARTY_TABLES, RECEIVER_PRINCIPAL_COLUMNS, erasedIdentities, receiverPrincipalPatterns, threadWithoutAccount } from '../../../erased-account-records.js';
import { isPartyIdentity, partyIdentities } from '../../../erased-party.js';
import { eraseNamesInOthersRecords } from './named-in-others-erasure.js';
import { renameDoersOf } from './names-left-in-others.js';

/** Every receiver principal of the person that a row or an audit row names. The list is fixed, never a caller's. */
function receiverPrincipals(db: Database.Database, name: string, ghiis: string[]): string[] {
  const found = new Set<string>();
  for (const pattern of receiverPrincipalPatterns(name, ghiis)) {
    for (const c of RECEIVER_PRINCIPAL_COLUMNS) {
      const rows = db.prepare(`SELECT DISTINCT ${c.column} AS v FROM ${c.sqlite} WHERE ${c.column} LIKE ? ESCAPE '\\'`).all(pattern) as Array<{ v: string | null }>;
      for (const r of rows) if (r.v) found.add(r.v);
    }
  }
  return [...found].sort();
}

/**
 * Take the person and their agents out of the member lists and invitations of every group thread. The
 * LIKE narrows the rows (it may admit a near namesake); threadWithoutAccount decides on the parsed lists.
 */
function eraseThreadMembership(db: Database.Database, name: string, ghiis: string[], upTo: string | null = null): number {
  const seen = new Set<string>();
  for (const ghii of ghiis) {
    const like = `%${ghii}"%`;
    const rows = db.prepare('SELECT id, participants, invited, createdBy, alias FROM conversations WHERE (participants LIKE ? OR invited LIKE ?) AND updatedAt <= COALESCE(?, updatedAt)')
      .all(like, like, upTo) as Array<{ id: string; participants: string; invited: string | null; createdBy: string; alias: string | null }>;
    for (const r of rows) {
      const left = threadWithoutAccount({
        participants: JSON.parse(r.participants) as string[], invited: r.invited ? JSON.parse(r.invited) as string[] : [],
        createdBy: r.createdBy, alias: r.alias ?? undefined,
      }, name, ghiis);
      if (!left) continue;
      db.prepare('UPDATE conversations SET participants = ?, invited = ?, createdBy = ? WHERE id = ?')
        .run(JSON.stringify(left.participants), JSON.stringify(left.invited), left.createdBy, r.id);
      seen.add(r.id);
    }
  }
  return seen.size;
}

/**
 * Delete the acceptances other people gave the person and their agents: an accepted contact writes
 * without a request, and the next holder of the name was not accepted by anybody. A waiting request and
 * a block stay as they are, because both hold the name's messages back.
 */
function eraseAcceptances(db: Database.Database, name: string, ghiis: string[], upTo: string | null = null): number {
  const { exact, suffixPatterns } = partyIdentities(name, ghiis);
  const del = (test: string, value: string) => db.prepare(`DELETE FROM contact_consents WHERE state = 'accepted' AND updatedAt <= COALESCE(?, updatedAt) AND contactId ${test}`).run(upTo, value).changes;
  return exact.reduce((n, v) => n + del('= ?', v), 0) + suffixPatterns.reduce((n, p) => n + del("LIKE ? ESCAPE '\\'", p), 0);
}

/**
 * The two above and the names in other people's records once more, after the erasure's commit: rows last
 * changed up to `upTo`, or every row when it is null.
 */
export function eraseNamedPlaces(db: Database.Database, name: string, ghiis: string[], upTo: string | null, pseudonym: string): number {
  return eraseThreadMembership(db, name, ghiis, upTo) + eraseAcceptances(db, name, ghiis, upTo)
    + renameDoersOf(db, name, ghiis, pseudonym, upTo) + eraseNamesInOthersRecords(db, name, ghiis, pseudonym, upTo);
}

/** Name the person by the pseudonym in the usage rows of other accounts (ERASED_COUNTERPARTY_TABLES). */
function eraseCounterparties(db: Database.Database, ids: Array<{ identity: string; replacement: string }>): number {
  const map = JSON.stringify(Object.fromEntries(ids.map(i => [i.identity, i.replacement])));
  const named = (value: string) => `(SELECT e.value FROM json_each(@map) AS e WHERE e.key = ${value})`;
  const inspected = "CASE WHEN json_valid(meta) THEN json_extract(meta, '$.inspected') END";
  let touched = 0;
  for (const t of ERASED_COUNTERPARTY_TABLES) {
    const inMap = (value: string) => `${value} IN (SELECT e.key FROM json_each(@map) AS e)`;
    touched += db.prepare(`UPDATE ${t.sqlite} SET counterpartyGhii = COALESCE(${named('counterpartyGhii')}, counterpartyGhii)
      ${t.meta ? `, meta = CASE WHEN ${inMap(inspected)} THEN json_set(meta, '$.inspected', ${named(inspected)}) ELSE meta END` : ''}
      WHERE ${inMap('counterpartyGhii')} ${t.meta ? `OR ${inMap(inspected)}` : ''}`).run({ map }).changes;
  }
  return touched;
}

/**
 * Move both cursors of the usage summaries by nothing: a run that read its rows before the
 * erasure writes only while the cursor stands where it read them (advanceUsageRollup), so it writes none of
 * them, and the next run reads the rows as the erasure left them. A longer id sorts after the last counted
 * row and before every other one. Before the rows go, so a run that is writing now ends first.
 */
export function stopUsageRuns(db: Database.Database): void {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO usage_rollup_state (stream, lastTs, lastId, updatedAt) VALUES ('call', '', '0', ?), ('llm', '', '0', ?)
    ON CONFLICT(stream) DO UPDATE SET lastId = lastId || '0'`).run(now, now);
}

/**
 * Delete or pseudonymise every row of the listed columns that names one of these identities. The caller ran
 * stopUsageRuns first in the same transaction. Returns the rows touched.
 */
export function eraseRecordsOfIdentities(db: Database.Database, ids: Array<{ identity: string; replacement: string }>): number {
  let touched = 0;
  // A credential and other people's names leave a row that stays, before it takes the pseudonym.
  for (const c of ERASED_ACCOUNT_CLEARED) {
    const set = c.clear.map(col => `${col} = NULL`).join(', ');
    for (const { identity } of ids) touched += db.prepare(`UPDATE ${c.sqlite} SET ${set} WHERE ${c.column} = ?`).run(identity).changes;
  }
  for (const rule of ERASED_ACCOUNT_RECORDS) {
    for (const { identity, replacement } of ids) {
      touched += rule.action === 'delete'
        ? db.prepare(`DELETE FROM ${rule.sqlite} WHERE ${rule.column} = ?`).run(identity).changes
        : db.prepare(`UPDATE ${rule.sqlite} SET ${rule.column} = ? WHERE ${rule.column} = ?`).run(replacement, identity).changes;
    }
  }
  return touched + eraseCounterparties(db, ids);
}

/**
 * The agents and apps of the person that one of the listed columns names and `known` does not: an agent
 * removed before the account has no record to list it by, and an agent of the next holder of the name
 * would have the same identity. The tables and columns come from the fixed list, never from a caller.
 */
function removedActors(db: Database.Database, name: string, ghiis: string[], known: readonly string[]): string[] {
  const lookup = db.prepare(ERASED_ACCOUNT_RECORDS.map(({ sqlite, column }) =>
    `SELECT ${column} AS id FROM ${sqlite} WHERE ${column} LIKE @like ESCAPE '\\'`).join(' UNION '));
  const found = partyIdentities(name, ghiis).suffixPatterns.flatMap(like => lookup.all({ like }) as { id: string }[]).map(r => r.id);
  // LIKE ignores case here, so the exact test decides.
  return [...new Set(found)].filter(id => isPartyIdentity(id, name, ghiis) && !known.includes(id)).sort();
}

/**
 * Delete or pseudonymise every row of the listed columns that names the person, and take the name out of
 * the values of other people's records. Returns the rows touched.
 */
export function eraseAccountRecords(
  db: Database.Database, name: string, ghiis: string[], listed: string[], pseudonym: string,
): number {
  const actors = [...listed, ...removedActors(db, name, ghiis, listed)];
  const ids = erasedIdentities(name, ghiis, actors, pseudonym);
  stopUsageRuns(db);
  // A released `<account>/<name>` names the person and serves their reinstall alone; a bare one stays below.
  let touched = db.prepare('DELETE FROM released_component_names WHERE substr(name, 1, ?) = ?').run(name.length + 1, `${name}/`).changes;
  touched += eraseThreadMembership(db, name, ghiis) + eraseAcceptances(db, name, ghiis) + eraseRecordsOfIdentities(db, ids);
  // The receivers' principals, numbered after the identities above so no two values meet.
  const receivers = receiverPrincipals(db, name, ghiis);
  const receiverIds = erasedIdentities(name, ghiis, [...actors, ...receivers], pseudonym).slice(ids.length);
  for (const c of RECEIVER_PRINCIPAL_COLUMNS) {
    for (const { identity, replacement } of receiverIds) {
      touched += db.prepare(`UPDATE ${c.sqlite} SET ${c.column} = ? WHERE ${c.column} = ?`).run(replacement, identity).changes;
    }
  }
  return touched + eraseNamesInOthersRecords(db, name, ghiis, pseudonym);
}
