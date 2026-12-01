/**
 * @file src/storage/types/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of an app's own domains (services/app-domains/): a domain name an app owner
 *   attached to one published app, so the app also runs at that address beside its
 *   `<label>.apps.<apex>` one. One table on both providers: `AppDomain` / `app_domains`, one row per
 *   domain name, the name unique on the node.
 *
 *   THE RECORD COLUMN is the service's whole domain record as JSON (services/app-domains/contract.ts
 *   AppDomainRecord): the verification token, what the last DNS check saw, the approval, the
 *   certificate and the history. The source of truth. The other columns are copies a lookup needs
 *   (whose, which app, which state), written from it on every insert and update, never on their own.
 *   A row is replaced by ONE UPDATE conditional on `version`.
 * @structure AppDomainRow · AppDomainRepository
 * @usage import type { AppDomainRow } from '../storage/interface.js';
 * @version-history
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
  /** The lifecycle state (services/app-domains/contract.ts AppDomainState), copied from the record. */
  state: string;
  /** The service's whole record (see the file header). */
  record: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AppDomainRepository {
  /** Insert a new domain. False when the name already has a row (on any app, of any owner). */
  insertAppDomain(row: AppDomainRow): Promise<boolean>;
  getAppDomain(domain: string): Promise<AppDomainRow | null>;
  /** The domains of one app, oldest first. */
  listAppDomainsOfApp(appId: string): Promise<AppDomainRow[]>;
  /** The domains of one owner, oldest first. */
  listAppDomainsOfOwner(ownerGhii: string): Promise<AppDomainRow[]>;
  /** Every domain on the node, by name, `limit` (500 by default, at most 5000) from `offset`. */
  listAppDomains(opts?: { limit?: number; offset?: number }): Promise<AppDomainRow[]>;
  /** Replace the row on the version read. False when another writer changed it first. */
  updateAppDomain(row: AppDomainRow, expectedVersion: number): Promise<boolean>;
  /** Remove one domain. Whether there was one. */
  deleteAppDomain(domain: string): Promise<boolean>;
  /** Remove every domain of one app. The rows removed, for the server-side certificate cleanup. */
  deleteAppDomainsByApp(appId: string): Promise<AppDomainRow[]>;
  /** Remove every domain this owner holds (account erasure). The number of rows removed. */
  deleteAppDomainsByOwner(ownerGhii: string): Promise<number>;
}
