/**
 * @file src/storage/providers/sqlite/methods/app-domains.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AppDomainRepository on SQLite (table app_domains; schema-app-domains.ts). Mirrors the
 *   PostgreSQL methods of the same file name. A row is replaced by ONE UPDATE conditional on its
 *   version. JSON is TEXT, read and written whole; times are ISO strings.
 * @structure appDomainMethods · toDomain · domainParams · listLimit
 * @usage Object.assign(SqliteStorage.prototype, appDomainMethods) in ../index.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — insertAppDomainCapped; deleteAppDomain on a version; listAppDomains `after`.
 *   v1.0.0 — 2026-12-01 — Initial
 */
import type Database from 'better-sqlite3';
import { logger } from '../../../../utils/logger.js';
import type { AppDomainRow, AppDomainInsertOutcome, AppDomainInsertRule } from '../../../types/app-domains.js';

/**
 * Only `db` is used here, so the `this` type names that field rather than the whole storage class.
 * Importing SqliteStorage from ../index.js would be an import cycle, because index.ts binds this
 * module onto the prototype.
 */
type Db = { db: Database.Database };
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

function domainParams(row: AppDomainRow) {
  return {
    domain: row.domain, ownerGhii: row.ownerGhii, appId: row.appId, state: row.state,
    record: JSON.stringify(row.record ?? {}), createdAt: row.createdAt, updatedAt: row.updatedAt,
  };
}

function listLimit(limit: unknown): number {
  const n = Math.floor(Number(limit ?? 500));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 5000) : 500;
}

const INSERT_DOMAIN = `INSERT OR IGNORE INTO app_domains (domain, ownerGhii, appId, state, record, createdAt, updatedAt, version)
      VALUES (@domain, @ownerGhii, @appId, @state, @record, @createdAt, @updatedAt, @version)`;

export const appDomainMethods = {
  async insertAppDomain(this: Db, row: AppDomainRow): Promise<boolean> {
    return this.db.prepare(INSERT_DOMAIN).run({ ...domainParams(row), version: row.version || 1 }).changes === 1;
  },

  async insertAppDomainCapped(this: Db, row: AppDomainRow, rule: AppDomainInsertRule): Promise<AppDomainInsertOutcome> {
    const run = this.db.transaction((): AppDomainInsertOutcome => {
      const have = this.db.prepare('SELECT version FROM app_domains WHERE domain = ?').get(row.domain) as { version: number } | undefined;
      if (have && Number(have.version) !== rule.replaces) return 'taken';
      const count = (col: 'appId' | 'ownerGhii', value: string) => Number((this.db
        .prepare(`SELECT COUNT(*) AS n FROM app_domains WHERE ${col} = ? AND domain <> ?`).get(value, row.domain) as { n: number }).n);
      // Refused before anything is written: the present row stays.
      if (count('appId', row.appId) >= rule.perApp) return 'app_full';
      if (count('ownerGhii', row.ownerGhii) >= rule.perOwner) return 'owner_full';
      if (have) this.db.prepare('DELETE FROM app_domains WHERE domain = ?').run(row.domain);
      return this.db.prepare(INSERT_DOMAIN).run({ ...domainParams(row), version: row.version || 1 }).changes === 1 ? 'created' : 'taken';
    });
    return run();
  },

  async getAppDomain(this: Db, domain: string): Promise<AppDomainRow | null> {
    const r = this.db.prepare('SELECT * FROM app_domains WHERE domain = ?').get(domain) as Row | undefined;
    return r ? toDomain(r) : null;
  },

  async listAppDomainsOfApp(this: Db, appId: string): Promise<AppDomainRow[]> {
    return (this.db.prepare('SELECT * FROM app_domains WHERE appId = ? ORDER BY createdAt ASC, domain ASC')
      .all(appId) as Row[]).map(toDomain);
  },

  async listAppDomainsOfOwner(this: Db, ownerGhii: string): Promise<AppDomainRow[]> {
    return (this.db.prepare('SELECT * FROM app_domains WHERE ownerGhii = ? ORDER BY createdAt ASC, domain ASC')
      .all(ownerGhii) as Row[]).map(toDomain);
  },

  async listAppDomains(this: Db, opts?: { limit?: number; offset?: number; after?: string }): Promise<AppDomainRow[]> {
    const offset = Math.max(0, Math.floor(Number(opts?.offset ?? 0)) || 0);
    return (this.db.prepare('SELECT * FROM app_domains WHERE domain > ? ORDER BY domain ASC LIMIT ? OFFSET ?')
      .all(opts?.after ?? '', listLimit(opts?.limit), offset) as Row[]).map(toDomain);
  },

  async updateAppDomain(this: Db, row: AppDomainRow, expectedVersion: number): Promise<boolean> {
    // The domain, its owner, its app and its creation time never change.
    const res = this.db.prepare(`UPDATE app_domains SET state = @state, record = @record, updatedAt = @updatedAt, version = @next
      WHERE domain = @domain AND version = @expected`)
      .run({ state: row.state, record: JSON.stringify(row.record ?? {}), updatedAt: row.updatedAt, next: expectedVersion + 1, domain: row.domain, expected: expectedVersion });
    return res.changes === 1;
  },

  async deleteAppDomain(this: Db, domain: string, expectedVersion?: number): Promise<boolean> {
    if (expectedVersion === undefined) return this.db.prepare('DELETE FROM app_domains WHERE domain = ?').run(domain).changes > 0;
    return this.db.prepare('DELETE FROM app_domains WHERE domain = ? AND version = ?').run(domain, expectedVersion).changes > 0;
  },

  async deleteAppDomainsByApp(this: Db, appId: string): Promise<AppDomainRow[]> {
    const run = this.db.transaction((): AppDomainRow[] => {
      const rows = (this.db.prepare('SELECT * FROM app_domains WHERE appId = ?').all(appId) as Row[]).map(toDomain);
      this.db.prepare('DELETE FROM app_domains WHERE appId = ?').run(appId);
      return rows;
    });
    return run();
  },

  async deleteAppDomainsByOwner(this: Db, ownerGhii: string): Promise<number> {
    return this.db.prepare('DELETE FROM app_domains WHERE ownerGhii = ?').run(ownerGhii).changes;
  },
};
