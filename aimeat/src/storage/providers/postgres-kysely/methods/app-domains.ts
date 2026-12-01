/**
 * @file src/storage/providers/postgres-kysely/methods/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppDomainRepository on PostgreSQL (table "AppDomain"; migration 0140). Mirrors the
 *   SQLite methods of the same file name.
 *
 *   A row is replaced by ONE UPDATE conditional on its version, so under READ COMMITTED a second writer
 *   re-reads the row the first one changed and its version test fails. JSON is TEXT, read and written
 *   whole, so both backends store the same bytes.
 * @structure appDomainMethods · toDomain · domainColumns · listLimit
 * @usage Object.assign(PostgresKyselyStorage.prototype, appDomainMethods) in ../index.ts
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial
 */
import type { Kysely } from 'kysely';
import { logger } from '../../../../utils/logger.js';
import type { DB } from '../db-types.js';
import type { AppDomainRow } from '../../../types/app-domains.js';

/**
 * Only `db` is used here, so the `this` type names it rather than the whole storage class. Importing
 * PostgresKyselyStorage from ../index.js would be an import cycle, because index.ts binds this module
 * onto the prototype.
 */
type Db = { db: Kysely<DB> };
type Row = Record<string, unknown>;

function toDomain(r: Row): AppDomainRow {
  let rec: unknown;
  try {
    rec = typeof r.record === 'string' && r.record ? JSON.parse(r.record) as unknown : undefined;
  } catch (err) {
    // A malformed column reads as empty (repository contract), and the fault is logged.
    logger.warn('app-domains: the record column did not parse', { domain: String(r.domain), error: String(err) });
  }
  return {
    domain: r.domain as string, ownerGhii: r.ownerGhii as string, appId: r.appId as string, state: r.state as string,
    record: rec && typeof rec === 'object' && !Array.isArray(rec) ? rec as Record<string, unknown> : {},
    createdAt: r.createdAt as string, updatedAt: r.updatedAt as string, version: Number(r.version ?? 1),
  };
}

function domainColumns(row: AppDomainRow) {
  return {
    ownerGhii: row.ownerGhii, appId: row.appId, state: row.state, record: JSON.stringify(row.record ?? {}),
    createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function listLimit(limit: unknown): number {
  const n = Math.floor(Number(limit ?? 500));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 5000) : 500;
}

export const appDomainMethods = {
  async insertAppDomain(this: Db, row: AppDomainRow): Promise<boolean> {
    const res = await this.db.insertInto('AppDomain')
      .values({ domain: row.domain, ...domainColumns(row), version: row.version || 1 })
      .onConflict(oc => oc.column('domain').doNothing())
      .executeTakeFirst();
    return Number(res.numInsertedOrUpdatedRows ?? 0) === 1;
  },

  async getAppDomain(this: Db, domain: string): Promise<AppDomainRow | null> {
    const r = await this.db.selectFrom('AppDomain').selectAll().where('domain', '=', domain).executeTakeFirst();
    return r ? toDomain(r as unknown as Row) : null;
  },

  async listAppDomainsOfApp(this: Db, appId: string): Promise<AppDomainRow[]> {
    const rows = await this.db.selectFrom('AppDomain').selectAll().where('appId', '=', appId)
      .orderBy('createdAt', 'asc').orderBy('domain', 'asc').execute();
    return rows.map(r => toDomain(r as unknown as Row));
  },

  async listAppDomainsOfOwner(this: Db, ownerGhii: string): Promise<AppDomainRow[]> {
    const rows = await this.db.selectFrom('AppDomain').selectAll().where('ownerGhii', '=', ownerGhii)
      .orderBy('createdAt', 'asc').orderBy('domain', 'asc').execute();
    return rows.map(r => toDomain(r as unknown as Row));
  },

  async listAppDomains(this: Db, opts?: { limit?: number; offset?: number }): Promise<AppDomainRow[]> {
    const rows = await this.db.selectFrom('AppDomain').selectAll().orderBy('domain', 'asc')
      .limit(listLimit(opts?.limit)).offset(Math.max(0, Math.floor(Number(opts?.offset ?? 0)) || 0)).execute();
    return rows.map(r => toDomain(r as unknown as Row));
  },

  async updateAppDomain(this: Db, row: AppDomainRow, expectedVersion: number): Promise<boolean> {
    // The domain, its owner, its app and its creation time never change.
    const res = await this.db.updateTable('AppDomain')
      .set({ state: row.state, record: JSON.stringify(row.record ?? {}), updatedAt: row.updatedAt, version: expectedVersion + 1 })
      .where('domain', '=', row.domain).where('version', '=', expectedVersion)
      .executeTakeFirst();
    return Number(res.numUpdatedRows) === 1;
  },

  async deleteAppDomain(this: Db, domain: string): Promise<boolean> {
    const res = await this.db.deleteFrom('AppDomain').where('domain', '=', domain).executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  },

  async deleteAppDomainsByApp(this: Db, appId: string): Promise<AppDomainRow[]> {
    const rows = await this.db.deleteFrom('AppDomain').where('appId', '=', appId).returningAll().execute();
    return rows.map(r => toDomain(r as unknown as Row));
  },

  async deleteAppDomainsByOwner(this: Db, ownerGhii: string): Promise<number> {
    const res = await this.db.deleteFrom('AppDomain').where('ownerGhii', '=', ownerGhii).executeTakeFirst();
    return Number(res.numDeletedRows);
  },
};
