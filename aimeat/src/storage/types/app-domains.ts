/**
 * @file src/storage/types/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of an app's own domains (services/app-domains/): a domain name an app owner
 *   attached to one published app, so the app also runs at that address beside its
 *   `<label>.apps.<apex>` one. One table on both providers: `AppDomain` / `app_domains`, one row per
 *   domain name, the name unique on the node.
 *
 *   THE RECORD COLUMN is the service's whole domain record as JSON (services/app-domains/internal/contract.ts
 *   AppDomainRecord): the verification token, what the last DNS check saw, the approval, the
 *   certificate and the history. The source of truth. The other columns are copies a lookup needs
 *   (whose, which app, which state), written from it on every insert and update, never on their own.
 *   A row is replaced by ONE UPDATE conditional on `version`.
 * @structure AppDomainRow · AppDomainInsertOutcome · AppDomainInsertRule · AppDomainRepository
 * @usage import type { AppDomainRow } from '../storage/interface.js';
 * @version-history
 *   v1.1.0 — 2026-12-22 — insertAppDomainCapped counts the limits in its transaction and may replace the
 *     present row; deleteAppDomain takes the version read; listAppDomains pages by name (`after`)
 *     (security review portion 30, F-14ae24c5f0, F-07530c3f46, F-2067368c8b).
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */

/** One domain name attached to one app. */
export interface AppDomainRow {
  /** The domain in ASCII (punycode for an IDN), lower case, no trailing dot. The primary key. */
  domain: string;
  /** The app owner's GHII: whose domain this is. */
  ownerGhii: string;
  /** `owner/filename` of the app, the owner as the bare account name. */
  appId: string;
  /** The lifecycle state (services/app-domains/internal/contract.ts AppDomainState), copied from the record. */
  state: string;
  /** The service's whole record (see the file header). */
  record: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** How a capped insert ended: only `created` wrote anything. */
export type AppDomainInsertOutcome = 'created' | 'taken' | 'app_full' | 'owner_full';

/** The limits a capped insert counts against, and the row it may take the place of. */
export interface AppDomainInsertRule {
  /** The most rows one app may have. */
  perApp: number;
  /** The most rows one owner may have. */
  perOwner: number;
  /** The version of the name's present row, which this insert replaces. Absent: a present row refuses it. */
  replaces?: number;
}

export interface AppDomainRepository {
  /** Insert a new domain. False when the name already has a row (on any app, of any owner). */
  insertAppDomain(row: AppDomainRow): Promise<boolean>;
  /**
   * Insert a new domain under the limits of its app and its owner, counted in the transaction that
   * inserts it, so two inserts at once never pass a limit together. With `replaces`, the name's
   * present row goes in the same transaction, and only on that version; a refusal leaves it in place.
   */
  insertAppDomainCapped(row: AppDomainRow, rule: AppDomainInsertRule): Promise<AppDomainInsertOutcome>;
  getAppDomain(domain: string): Promise<AppDomainRow | null>;
  /** The domains of one app, oldest first. */
  listAppDomainsOfApp(appId: string): Promise<AppDomainRow[]>;
  /** The domains of one owner, oldest first. */
  listAppDomainsOfOwner(ownerGhii: string): Promise<AppDomainRow[]>;
  /**
   * Every domain on the node, by name, `limit` (500 by default, at most 5000) from `offset`, or the ones
   * after the name `after`: a reader of all pages asks with `after`, which a row added or removed
   * between two pages does not shift.
   */
  listAppDomains(opts?: { limit?: number; offset?: number; after?: string }): Promise<AppDomainRow[]>;
  /** Replace the row on the version read. False when another writer changed it first. */
  updateAppDomain(row: AppDomainRow, expectedVersion: number): Promise<boolean>;
  /** Remove one domain, with `expectedVersion` only on that version. Whether a row was removed. */
  deleteAppDomain(domain: string, expectedVersion?: number): Promise<boolean>;
  /** Remove every domain of one app. The rows removed, for the server-side certificate cleanup. */
  deleteAppDomainsByApp(appId: string): Promise<AppDomainRow[]>;
  /** Remove every domain this owner holds (account erasure). The number of rows removed. */
  deleteAppDomainsByOwner(ownerGhii: string): Promise<number>;
}
