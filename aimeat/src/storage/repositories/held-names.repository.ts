/**
 * @file src/storage/repositories/held-names.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-layer interface for what the move to the full identity and the start steps for
 *   what deleted accounts installed and were issued left for the operator: the records they wrote
 *   (Postgres 0086 and sqlite/schema-identity-backfill.ts; settleInstallsOfDeletedAccounts;
 *   settleCredentialsOfDeletedAccounts), and the operator's decision on one name. Both providers
 *   settle a decision the way the move and the account deletion settle a placed row, so a decision
 *   reads the same on either backend.
 * @structure
 *   - getHeldNamesRecord(key) / saveHeldNamesRecord(record, key) — a record, by default the move's
 *     (`migration:0086:held`)
 *   - settleInstallsOfDeletedAccounts(input) — the start step for cortexes and ecosystem apps
 *   - settleCredentialsOfDeletedAccounts() — the start step for app grants, access tokens and sessions
 *   - resolveHeldAccountName(input) — move the name's rows to its holder, or settle them as a
 *     previous holder's
 *   - settleNamesLeftInOthers(input) / settleNamesOlderThanHolder(input) — the names older erasures left
 *     in other people's records: one page of the start step, and the decision on one name
 *   - countLeftRows(input) / eraseRowsOlderThanHolder(input) — the rows older erasures left under a name:
 *     the count of one place, and the decision on one name
 * @version-history
 *   v1.4.0 — 2026-12-26 — countLeftRows and eraseRowsOlderThanHolder (Jouni, 2026-12-26).
 *   v1.3.0 — 2026-12-25 — settleNamesLeftInOthers and settleNamesOlderThanHolder (security review portion 59).
 *   v1.2.0 — 2026-09-26 — settleCredentialsOfDeletedAccounts and its own record
 *     (HELD_CREDENTIALS_RECORD_KEY); a decision covers the app grants and personal access tokens older
 *     than the account that holds the name (`credentials`).
 *   v1.1.0 — 2026-09-26 — settleInstallsOfDeletedAccounts and its record (HELD_INSTALLS_RECORD_KEY);
 *     the record methods take the key; a decision covers the cortexes and ecosystem apps older than
 *     the account that holds the name.
 *   v1.0.0 — 2026-09-26 — Initial.
 */
import type { HeldNamesRecord, HeldNameResolution, HeldNameOutcome } from '../types/held-names.js';
import type { LeftNamesInput, LeftNamesPage } from '../names-left.js';
import type { LeftRowsInput, LeftRowsPage } from '../rows-left.js';

/** The system setting both providers keep the move's record under. */
export const HELD_NAMES_RECORD_KEY = 'migration:0086:held';

/** The system setting both providers keep the start step's record under. Its presence means it ran. */
export const HELD_INSTALLS_RECORD_KEY = 'migration:installs:held';

/**
 * The record of the start step for credentials. A key of its own, so the step runs once on a node
 * where the step above has run already.
 */
export const HELD_CREDENTIALS_RECORD_KEY = 'migration:credentials:held';

export interface HeldAccountNameRepository {
  /** A record (by default the move's), or null when it recorded nothing (or has not run). */
  getHeldNamesRecord(key?: string): Promise<HeldNamesRecord | null>;

  /** Write a record back (by default the move's), for instance with the incident it became. */
  saveHeldNamesRecord(record: HeldNamesRecord, key?: string): Promise<void>;

  /**
   * The start step, once per node, in one transaction with its own record (HELD_INSTALLS_RECORD_KEY).
   * It reads the cortexes (`installedBy`, `installedAt`) and the ecosystem apps (`owner`, `createdAt`)
   * against the account that holds each name now (`createdAt`), and acts on positive evidence only:
   *
   *   - No account holds the name: the rows are a deleted account's, and go as the account deletion
   *     takes an account's apps and cortexes. The work each app is a side of is settled by the
   *     erasure's rule under one new pseudonym, the app goes with what it holds and its recipes (every
   *     token of it stops with its record), and the lines in other people's ledgers that name it take
   *     the pseudonym; each cortex goes with what its activation made.
   *   - An account holds the name and the row is older than that account: the row is HELD. It stays as
   *     it is, and the name is recorded with its counts (`cortexes`, `ecosystem_apps`).
   *   - Otherwise nothing.
   *
   * Only a value an account can be registered under (utils/gaii.ts validateOwnerName) names an
   * account. The node's own installs (`system@<node>`) and a reserved word stay as they are.
   *
   * Returns the record it wrote, or null when an earlier start ran it. `nodeId` is this node's id, for
   * the GHII a deleted account had here. Applies no authorization: the caller is the node's start.
   */
  settleInstallsOfDeletedAccounts(input: { nodeId: string }): Promise<HeldNamesRecord | null>;

  /**
   * The start step for credentials, once per node, in one transaction with its own record
   * (HELD_CREDENTIALS_RECORD_KEY). It reads the app grants (`owner`, `createdAt`), the personal access
   * tokens (`owner`, `createdAt`) and the session rows (`owner`) against the account that holds each
   * name now (`createdAt`), and acts on positive evidence only:
   *
   *   - No account holds the name: its app grants, access tokens and session rows (revoked ones
   *     included) go, through the function the account deletion calls.
   *   - An account holds the name and a grant or token was created before that account: it is HELD.
   *     It stays as it is, and the name is recorded with its counts (`app_grants`, `access_tokens`).
   *     Its tokens are refused whatever the decision (auth/credential-age.ts). Nothing is held for
   *     session rows.
   *   - Otherwise nothing.
   *
   * Only a value an account can be registered under names an account, as for the step above. Returns
   * the record it wrote, or null when an earlier start ran it. Applies no authorization: the caller is
   * the node's start.
   */
  settleCredentialsOfDeletedAccounts(): Promise<HeldNamesRecord | null>;

  /**
   * One page of one part of the names that account erasures before 2026-12-25 left in other people's
   * records (names-left.ts says what counts as evidence), in one transaction that reads who holds the
   * names after it has the rows. A name no account of this node holds goes as an erasure takes it: a
   * contact loses its link, a help question its helper and a help route its referral; a mark goes; a
   * label, a decided approval and the fields that say who archived, deleted or invited take
   * `pseudonymOf(name)`, and an approval that waits goes. A contact
   * last written before the account that holds the name was made loses its link too. Any other row older
   * than that account stays and is counted in `older`. Applies no authorization: the caller is the
   * node's start (services/owner/names-left-once.ts).
   */
  settleNamesLeftInOthers(input: LeftNamesInput): Promise<LeftNamesPage>;

  /**
   * The operator's decision that the rows counted in `older` under `name` were a previous holder's: they
   * are settled as above, up to when the account that holds the name now was made, in one transaction.
   * Everything under the name when nobody holds it any more; nothing while an unfinished erasure keeps it
   * reserved. Returns the rows changed. Applies no authorization: the caller is the decision on the
   * incident (services/incident-acts/decisions.ts).
   */
  settleNamesOlderThanHolder(input: { name: string; nodeId: string; pseudonym: string }): Promise<number>;

  /**
   * The rows of one place an erasure reaches (rows-left.ts LEFT_ROW_PARTS), counted by the account name of
   * this node that they hold, with the oldest and the newest time. Changes nothing. A place of events
   * answers in pages: `next` goes back as `after`. Applies no authorization: the caller is the node's
   * start (services/owner/rows-left-once.ts).
   */
  countLeftRows(input: LeftRowsInput): Promise<LeftRowsPage>;

  /**
   * The operator's decision that the rows of `name` that are older than the account that has the name now
   * were an earlier holder's: they go or take `pseudonym` as an erasure's own do, in one transaction.
   * Nothing the current account wrote changes, and nothing at all changes when no account holds the name
   * or an unfinished erasure keeps it reserved. Returns the rows changed. Applies no authorization: the
   * caller is the decision on the incident (services/incident-acts/decisions.ts).
   */
  eraseRowsOlderThanHolder(input: { name: string; nodeId: string; pseudonym: string }): Promise<number>;

  /**
   * Settle what stays under the bare account name `name`, in one transaction.
   *
   * 'holder': the name's rows are the holder's. Its local actions, the sides of work under the bare
   * name and the lines filed under it move to `holderGhii`. An action whose id `holderGhii` already
   * publishes stays where it is. The lines in other people's ledgers that name the account stay as
   * they are: they name the holder. The cortexes, ecosystem apps, app grants and access tokens older
   * than the holder's account stay as they are: they are the holder's.
   *
   * 'previous': the rows were a previous holder's, and are settled as deleting that account would
   * have settled them: its local actions go; its work is settled by the erasure's rule (open work
   * cancelled, held morsels back only to an account that existed when the row was written, finished
   * work and disputes under one new pseudonym); its own lines go; the lines in other people's ledgers
   * that name it and are older than `namingBefore` take the same pseudonym. The cortexes and ecosystem
   * apps older than `namingBefore` go as the start step takes a deleted account's, under the same
   * pseudonym, and the app grants and access tokens created before it go through the function the
   * account deletion calls.
   *
   * `rows` (default true) covers what the move recorded (actions, work, lines); `installs` (default
   * true) covers the cortexes and ecosystem apps; `credentials` (default true) the app grants and
   * access tokens. The caller passes what the name's entry holds, so a decision never acts on a kind
   * of row another decision already settled.
   *
   * Applies no authorization: the caller is the operator's decision (services/account-name/held-account-names.ts).
   */
  resolveHeldAccountName(input: {
    name: string;
    resolution: HeldNameResolution;
    /** The GHII to move to. Required for 'holder' when `rows` is on. */
    holderGhii: string | null;
    /** The holder's creation time from the record: rows older than this are held. */
    namingBefore: string;
    /** This node's id, for the GHII a previous holder had here. */
    nodeId?: string;
    rows?: boolean;
    installs?: boolean;
    credentials?: boolean;
  }): Promise<HeldNameOutcome>;
}
