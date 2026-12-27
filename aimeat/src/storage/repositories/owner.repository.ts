/**
 * @file src/storage/repositories/owner.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-layer interface for owner (GHII account) persistence, implemented per backend
 *   (SQLite / Prisma).
 *
 * @structure
 *   - OwnerRepository: createOwner / getOwner / listOwners / updateOwner / deleteOwner
 *
 * @version-history
 *   2026-12-25 — countOwners: how many accounts the node holds, for a limit that grows with them.
 *   2026-12-26 — deleteOwner takes the account's GHII, for an account without a profile (security review portion 59).
 *   2026-12-23 — countOpenOwnersByManager(prefix): how many open accounts each manager has (security review portion 46).
 *   2026-12-15 — listOwnersManagedBy(connectionId, page): a keyset page of one SSO connection's managed accounts.
 *   2026-11-02 — listOperatorNames({ limit }): the active operator accounts without the whole table (services/sign-in/sign-in-policy.ts).
 *   2026-10-26 — listDisabledOwnerNames({ limit }): the disabled accounts without the whole table (services/contact/colleagues.ts).
 *   2026-10-16 — operatorAccountState({ claim: true }): the read inside a transaction is the single claim to
 *     the first operator (an advisory lock on PostgreSQL) (Jouni, 2026-10-16).
 *   2026-10-16 — operatorAccountState: whether any account and any operator exist, as two EXISTS
 *     queries, for the sign-in and registration paths that listed every owner to ask it (QA audit P7-10).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { OwnerRecord } from '../interface.js';

export interface OwnerRepository {
  createOwner(owner: OwnerRecord): Promise<OwnerRecord>;
  getOwner(name: string): Promise<OwnerRecord | null>;
  listOwners(): Promise<OwnerRecord[]>;
  /** How many accounts the node holds, without the rows: a limit that grows with them (services/quota/install-quotas.ts). */
  countOwners(): Promise<number>;
  /**
   * The names of the accounts an operator disabled (disabledAt set), at most `opts.limit`, oldest
   * first. One filtered query, so a reader that must leave disabled people out (services/contact/colleagues.ts)
   * does not read the whole owner table to find the few.
   */
  listDisabledOwnerNames(opts: { limit: number }): Promise<string[]>;
  /**
   * The names of the active accounts that hold the operator role (not disabled), at most
   * `opts.limit`, by name. One filtered query, for the sign-in policy's lockout guard
   * (services/sign-in/sign-in-policy.ts), which asks whether any operator can sign in without a password.
   * `role: 'moderator'` answers the accounts with that role instead (services/moderation/tell-staff.ts).
   */
  listOperatorNames(opts: { limit: number; role?: 'operator' | 'moderator' }): Promise<string[]>;
  /**
   * One keyset page of the accounts whose lifecycle this SSO connection manages (`managedBy`), in
   * byte order of the name, after `page.after` (exclusive), at most `page.limit` (1 to 500). One
   * filtered query on the managedBy index, so the SCIM user list and a connection's re-creation check
   * do not read the whole owner table.
   */
  listOwnersManagedBy(connectionId: string, page: { after?: string; limit: number }): Promise<OwnerRecord[]>;
  /**
   * How many open accounts (not disabled) each manager has, for the managers whose `managedBy` starts
   * with `prefix`, in byte order of the manager. One grouped query on the managedBy index, so the
   * Federation page counts every peer's member accounts (`federation:`) at once. A manager with none is left out.
   */
  countOpenOwnersByManager(prefix: string): Promise<Array<{ managedBy: string; open: number }>>;
  /**
   * Whether any account other than `anonymous` exists, and whether any account holds the operator
   * role. Two EXISTS queries: every registration and every sign-in of an account that is not an
   * operator asks this, and it used to load the whole owner table to answer (QA audit P7-10).
   *
   * `opts.claim`, inside an open transaction, makes the read the single claim to "first operator":
   * PostgreSQL takes a transaction-scoped advisory lock first, so a second transaction that asks the
   * same waits until the first commits and then reads its operator; SQLite serialises transactions
   * already. Used where an account is about to be written with the operator role
   * (services/owner/provisioning.ts rolesAtWrite).
   */
  operatorAccountState(opts?: { claim?: boolean }): Promise<{ anyOwner: boolean; anyOperator: boolean }>;
  updateOwner(name: string, updates: Partial<OwnerRecord>): Promise<OwnerRecord | null>;
  /**
   * Delete an account and everything stored under it. The identities come from the account's profiles; `ghii`
   * is the account's identity on this node, which the caller knows, for an account whose profile was deleted
   * before the account.
   */
  deleteOwner(name: string, ghii?: string): Promise<boolean>;
}
