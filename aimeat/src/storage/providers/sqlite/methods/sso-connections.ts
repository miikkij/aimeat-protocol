/**
 * @file src/storage/providers/sqlite/methods/sso-connections.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite implementation of SsoConnectionRepository (BR-04): CRUD over
 *   `sso_connections` with JSON serialization of domains and the saml block, plus the SCIM
 *   bearer-hash auth read (unique partial index).
 * @structure ssoConnectionMethods — create / get / list / listOfOrganism / update / delete /
 *   unlinkOfOrganism / clearOrganismIf / getByScimTokenHash / getByMcpIssuer
 * @usage Object.assign(SqliteStorage.prototype, ssoConnectionMethods) in ../index.ts
 * @version-history
 *   2026-12-25 — updateSsoConnection reads the row it writes with no await between them, and keeps a field
 *     sent as undefined, as on PostgreSQL (security review portion 58, coherence C6).
 *   v1.4.0 — 2026-12-15 — clearSsoConnectionOrganismIf: one conditional UPDATE for an organism owner's detach.
 *   v1.3.0 — 2026-12-05 — mcpAccess on create, update and read, JSON in TEXT, and getSsoConnectionByMcpIssuer (migration 0150).
 *   v1.2.0 — 2026-12-05 — listSsoConnectionsOfOrganism: the connections bound to one organism, without reading the whole table.
 *   v1.1.0 — 2026-11-11 — unlinkSsoConnectionsOfOrganism.
 *   v1.0.0 — 2026-08-23 — Initial (BR-04 phase 1).
 */
import type { SsoConnectionRecord, SsoConnectionSaml, SsoConnectionMcpAccess } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { namedFields } from '../patch-fields.js';

function toRecord(row: Record<string, unknown>): SsoConnectionRecord {
  return {
    id: row.id as string,
    name: row.name as string,
    organismId: (row.organismId as string) ?? null,
    domains: JSON.parse((row.domains as string) || '[]') as string[],
    saml: row.saml ? JSON.parse(row.saml as string) as SsoConnectionSaml : null,
    mcpAccess: row.mcpAccess ? JSON.parse(row.mcpAccess as string) as SsoConnectionMcpAccess : null,
    allowIdpInitiated: row.allowIdpInitiated === 1,
    loginVisibility: row.loginVisibility === 'hidden' ? 'hidden' : 'listed',
    scimTokenHash: (row.scimTokenHash as string) ?? null,
    scimTokenCreatedAt: (row.scimTokenCreatedAt as string) ?? null,
    lastScimRequestAt: (row.lastScimRequestAt as string) ?? null,
    lastLoginAt: (row.lastLoginAt as string) ?? null,
    createdBy: row.createdBy as string,
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
  };
}

export const ssoConnectionMethods = {
  async createSsoConnection(this: SqliteStorage, record: SsoConnectionRecord): Promise<SsoConnectionRecord> {
    this.db.prepare(
      `INSERT INTO sso_connections (id, name, organismId, domains, saml, allowIdpInitiated,
         loginVisibility, scimTokenHash, scimTokenCreatedAt, lastScimRequestAt, lastLoginAt,
         createdBy, createdAt, updatedAt, mcpAccess)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.name, record.organismId ?? null,
      JSON.stringify(record.domains ?? []),
      record.saml ? JSON.stringify(record.saml) : null,
      record.allowIdpInitiated ? 1 : 0,
      record.loginVisibility,
      record.scimTokenHash ?? null, record.scimTokenCreatedAt ?? null,
      record.lastScimRequestAt ?? null, record.lastLoginAt ?? null,
      record.createdBy, record.createdAt, record.updatedAt,
      record.mcpAccess ? JSON.stringify(record.mcpAccess) : null,
    );
    return record;
  },

  async getSsoConnection(this: SqliteStorage, id: string): Promise<SsoConnectionRecord | null> {
    const row = this.db.prepare('SELECT * FROM sso_connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? toRecord(row) : null;
  },

  async listSsoConnections(this: SqliteStorage): Promise<SsoConnectionRecord[]> {
    const rows = this.db.prepare('SELECT * FROM sso_connections ORDER BY createdAt ASC').all() as Record<string, unknown>[];
    return rows.map(toRecord);
  },

  async listSsoConnectionsOfOrganism(this: SqliteStorage, organismId: string): Promise<SsoConnectionRecord[]> {
    const rows = this.db.prepare('SELECT * FROM sso_connections WHERE organismId = ? ORDER BY createdAt ASC')
      .all(organismId) as Record<string, unknown>[];
    return rows.map(toRecord);
  },

  async updateSsoConnection(this: SqliteStorage, id: string, updates: Partial<SsoConnectionRecord>): Promise<SsoConnectionRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM sso_connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const existing = toRecord(row);
    // id, createdBy and createdAt never change; everything else spreads over the existing row.
    const updated: SsoConnectionRecord = {
      ...existing, ...namedFields(updates),
      id: existing.id, createdBy: existing.createdBy, createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
    };
    this.db.prepare(
      `UPDATE sso_connections SET name = ?, organismId = ?, domains = ?, saml = ?,
         allowIdpInitiated = ?, loginVisibility = ?, scimTokenHash = ?, scimTokenCreatedAt = ?,
         lastScimRequestAt = ?, lastLoginAt = ?, updatedAt = ?, mcpAccess = ? WHERE id = ?`
    ).run(
      updated.name, updated.organismId ?? null,
      JSON.stringify(updated.domains ?? []),
      updated.saml ? JSON.stringify(updated.saml) : null,
      updated.allowIdpInitiated ? 1 : 0,
      updated.loginVisibility,
      updated.scimTokenHash ?? null, updated.scimTokenCreatedAt ?? null,
      updated.lastScimRequestAt ?? null, updated.lastLoginAt ?? null,
      updated.updatedAt,
      updated.mcpAccess ? JSON.stringify(updated.mcpAccess) : null,
      id,
    );
    return updated;
  },

  async deleteSsoConnection(this: SqliteStorage, id: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM sso_connections WHERE id = ?').run(id).changes > 0;
  },

  async unlinkSsoConnectionsOfOrganism(this: SqliteStorage, organismId: string): Promise<number> {
    return this.db.prepare('UPDATE sso_connections SET organismId = NULL, updatedAt = ? WHERE organismId = ?')
      .run(new Date().toISOString(), organismId).changes;
  },

  async clearSsoConnectionOrganismIf(this: SqliteStorage, id: string, expectedOrganismId: string): Promise<boolean> {
    return this.db.prepare('UPDATE sso_connections SET organismId = NULL, updatedAt = ? WHERE id = ? AND organismId = ?')
      .run(new Date().toISOString(), id, expectedOrganismId).changes > 0;
  },

  async getSsoConnectionByScimTokenHash(this: SqliteStorage, hash: string): Promise<SsoConnectionRecord | null> {
    const row = this.db.prepare('SELECT * FROM sso_connections WHERE scimTokenHash = ?').get(hash) as Record<string, unknown> | undefined;
    return row ? toRecord(row) : null;
  },

  // Reads through the unique expression index idx_sso_connections_mcp_issuer (schema.ts, migration 0150).
  async getSsoConnectionByMcpIssuer(this: SqliteStorage, issuer: string): Promise<SsoConnectionRecord | null> {
    const row = this.db.prepare(
      `SELECT * FROM sso_connections WHERE mcpAccess IS NOT NULL AND json_extract(mcpAccess, '$.issuer') = ? LIMIT 1`,
    ).get(issuer) as Record<string, unknown> | undefined;
    return row ? toRecord(row) : null;
  },
};
