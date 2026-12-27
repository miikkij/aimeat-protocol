/**
 * @file src/storage/providers/sqlite/methods/packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package and Package-instance methods, the twin of postgres-kysely/methods/packages.ts.
 *   Extracted from sqlite/index.ts to satisfy max-file-lines; bodies verbatim, bound to SqliteStorage
 *   via prototype merge.
 * @version-history
 *   2026-12-27 — listPackages of the public ones leaves out a closed author's (consumer accounts phase 5).
 *   2026-12-26 — updateInstance `onlyWhile`: nothing is written when the stored component list is no
 *     longer the one the caller read (security review portion 73, F-985e55582c).
 *   2026-12-26 — `archivedFrom`: archiving keeps the status the version had, and listPackages leaves out by
 *     it with `notArchivedFrom` (migration 0200; security review portion 63, decision U4-2).
 *   2026-12-26 — listPackages and listVersions `withoutContent`: a list row carries no component
 *     content (security review portion 63, F-a0f1331112).
 *   2026-12-25 — updatePackage and updateInstance read the row they write with no await between them
 *     (security review portion 58, coherence C6).
 *   v1.6.0 — 2026-12-05 — listPackages `latestPerGroup`: one row per group, the highest version.
 *   v1.5.0 — 2026-12-05 — An instance carries setInstall and dependencyInstances (a JSON column).
 *   v1.4.0 — 2026-10-05 — 10 methods (deserializeSystemPrompt, deserializeSystemPromptVersion,
 *     listSystemPrompts, …) moved to system-extras.ts; 18 methods (deserializeTemplateListing,
 *     deserializeReview, deserializeDiscussion, …) moved to template-listings.ts so the file mirrors
 *     postgres-kysely/methods/packages.ts (secaudit 2026-10, M8).
 *   v1.3.0 — 2026-10-02 — countPackageGroups: the author's package groups with a version not archived,
 *     which the per-author quota counts (it counted version rows).
 *   v1.2.0 — 2026-09-28 — An instance carries `mode` (managed | editable), `forkedAt` and `autoUpdate`.
 *   v1.1.0 — 2026-09-09 — deleteReview, deleteDiscussion and listInstancesByPackage deleted: no caller.
 *   v1.0.0 — 2026-07-13 — Extracted from providers/sqlite/index.ts (max-file-lines)
 */
import type {
  PackageRecord, PackageComponent, PackageFilter, PackageInstanceRecord, InstalledComponent, InstanceFilter,
} from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { PACKAGE_LIST_LIMITS as LIMIT, BUNDLE_SPEC_TEXT, BUNDLE_LEFT_OUT, listedComponents } from '../../../package-list-projection.js';
import { withheldForSql } from '../../../withheld-state.js';

/**
 * The columns of a content-free read (storage/package-list-projection.ts). `c` is one component. The rows
 * to read are chosen by id first: SQLite computes the result columns before it sorts, and `SELECT *` in a
 * sorted read carries the content of every candidate row.
 */
const LISTED_COLUMNS = `p.id, p.packageGroupId, p.name, p.author, p.authorGhii, p.version, p.visibility, p.status, p.archivedFrom, p.upstream,
  p.createdAt, p.updatedAt, substr(p.changelog, 1, ${LIMIT.text}) AS changelog, substr(p.description, 1, ${LIMIT.text}) AS description,
  substr(p.category, 1, ${LIMIT.label}) AS category,
  CASE WHEN length(p.tags) <= ${LIMIT.tags} THEN p.tags ELSE '[]' END AS tags,
  CASE WHEN length(p.manifest) <= ${LIMIT.manifest} THEN p.manifest ELSE '' END AS manifest,
  (SELECT json_group_array(json_object(
      'id', substr(c.value ->> '$.id', 1, ${LIMIT.label}), 'type', c.value ->> '$.type',
      'label', substr(c.value ->> '$.label', 1, ${LIMIT.label}), 'contentHash', c.value ->> '$.contentHash',
      'dependencies', CASE WHEN length(c.value -> '$.dependencies') <= ${LIMIT.tags} THEN json(c.value -> '$.dependencies') ELSE json('[]') END,
      'meta', CASE WHEN length(c.value -> '$.meta') <= ${LIMIT.meta} THEN json(c.value -> '$.meta')
        WHEN c.value -> '$.meta' IS NOT NULL THEN json_object('app', json_object(
          'name', substr(c.value ->> '$.meta.app.name', 1, ${LIMIT.label}), 'icon', substr(c.value ->> '$.meta.app.icon', 1, ${LIMIT.label}),
          'version', substr(c.value ->> '$.meta.app.version', 1, ${LIMIT.label}))) END,
      'content', CASE WHEN c.value ->> '$.type' <> 'memory' OR instr(c.value ->> '$.content', '${BUNDLE_SPEC_TEXT}') = 0 THEN ''
        WHEN length(c.value ->> '$.content') <= ${LIMIT.bundle} THEN c.value ->> '$.content' ELSE '${BUNDLE_LEFT_OUT}' END
    )) FROM json_each(p.components) c) AS components`;

/** The rows `ids` selects, without component content, newest first by `order`. */
function listedPackages(store: SqliteStorage, ids: string, params: unknown[], order: 'createdAt' | 'version'): PackageRecord[] {
  const rows = store.db.prepare(
    `SELECT ${LISTED_COLUMNS} FROM packages p WHERE p.id IN (${ids}) ORDER BY p.${order} DESC`
  ).all(...params) as Record<string, unknown>[];
  return rows.map(r => {
    const p = store.deserializePackage(r);
    return { ...p, components: listedComponents(p.components) };
  });
}

export const packageMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Packages ──
  // ══════════════════════════════════════════════════════════

  deserializePackage(this: SqliteStorage, row: Record<string, unknown>): PackageRecord {
    return {
      id: row.id as string,
      packageGroupId: row.packageGroupId as string,
      name: row.name as string,
      author: row.author as string,
      authorGhii: row.authorGhii as string,
      version: row.version as string,
      changelog: row.changelog as string,
      description: row.description as string,
      category: row.category as string,
      tags: JSON.parse(row.tags as string) as string[],
      visibility: row.visibility as PackageRecord['visibility'],
      status: row.status as PackageRecord['status'],
      ...(row.archivedFrom ? { archivedFrom: row.archivedFrom as PackageRecord['status'] } : {}),
      components: JSON.parse(row.components as string) as PackageComponent[],
      manifest: row.manifest as string,
      ...(row.upstream ? { upstream: JSON.parse(row.upstream as string) as PackageRecord['upstream'] } : {}),
      createdAt: row.createdAt as string,
      updatedAt: row.updatedAt as string,
    };
  },

  async createPackage(this: SqliteStorage, record: PackageRecord): Promise<PackageRecord> {
    try {
      this.db.prepare(
        `INSERT INTO packages (id, packageGroupId, name, author, authorGhii, version, changelog, description, category, tags, visibility, status, components, manifest, upstream, archivedFrom, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        record.id, record.packageGroupId, record.name, record.author,
        record.authorGhii, record.version, record.changelog, record.description,
        record.category, JSON.stringify(record.tags), record.visibility,
        record.status, JSON.stringify(record.components), record.manifest,
        record.upstream ? JSON.stringify(record.upstream) : null, record.archivedFrom ?? null,
        record.createdAt, record.updatedAt,
      );
    } catch (e) {
      if (e instanceof Error && e.message.includes('UNIQUE constraint failed')) {
        throw new Error('PACKAGE_EXISTS', { cause: e });
      }
      throw e;
    }
    return record;
  },

  async getPackage(this: SqliteStorage, id: string): Promise<PackageRecord | null> {
    const row = this.db.prepare('SELECT * FROM packages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializePackage(row) : null;
  },

  async getPackageByGroupAndVersion(this: SqliteStorage, groupId: string, version: string): Promise<PackageRecord | null> {
    const row = this.db.prepare(
      'SELECT * FROM packages WHERE packageGroupId = ? AND version = ?'
    ).get(groupId, version) as Record<string, unknown> | undefined;
    return row ? this.deserializePackage(row) : null;
  },

  async getLatestPublished(this: SqliteStorage, groupId: string): Promise<PackageRecord | null> {
    const row = this.db.prepare(
      `SELECT * FROM packages WHERE packageGroupId = ? AND status = 'published' ORDER BY version DESC LIMIT 1`
    ).get(groupId) as Record<string, unknown> | undefined;
    return row ? this.deserializePackage(row) : null;
  },

  async listPackages(this: SqliteStorage, filter: PackageFilter): Promise<{ packages: PackageRecord[]; total: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.author) { conditions.push('author = ?'); params.push(filter.author); }
    if (filter.category) { conditions.push('category = ?'); params.push(filter.category); }
    if (filter.status) { conditions.push('status = ?'); params.push(filter.status); }
    if (filter.visibility) { conditions.push('visibility = ?'); params.push(filter.visibility); }
    const { accounts: closed } = withheldForSql();
    if (filter.visibility === 'public' && closed.length) {
      conditions.push('author NOT IN (SELECT value FROM json_each(?))');
      params.push(JSON.stringify(closed));
    }
    if (filter.notArchivedFrom?.length) {
      conditions.push(`(status <> 'archived' OR archivedFrom IS NULL OR archivedFrom NOT IN (${filter.notArchivedFrom.map(() => '?').join(', ')}))`);
      params.push(...filter.notArchivedFrom);
    }
    if (filter.search) {
      conditions.push('(name LIKE ? OR description LIKE ? OR tags LIKE ?)');
      const s = `%${filter.search}%`;
      params.push(s, s, s);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;

    if (filter.latestPerGroup) {
      // The version an install takes (getLatestPublished: highest version), one row per group.
      const total = (this.db.prepare(`SELECT COUNT(DISTINCT packageGroupId) as c FROM packages ${where}`).get(...params) as { c: number }).c;
      if (filter.withoutContent) {
        return { packages: listedPackages(this,
          `SELECT id FROM (SELECT id, createdAt, ROW_NUMBER() OVER (PARTITION BY packageGroupId ORDER BY version DESC, createdAt DESC) AS rn
             FROM packages ${where}) WHERE rn = 1 ORDER BY createdAt DESC LIMIT ? OFFSET ?`, [...params, limit, offset], 'createdAt'), total };
      }
      const rows = this.db.prepare(
        `SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY packageGroupId ORDER BY version DESC, createdAt DESC) AS rn
           FROM packages ${where}) WHERE rn = 1 ORDER BY createdAt DESC LIMIT ? OFFSET ?`
      ).all(...params, limit, offset) as Record<string, unknown>[];
      return { packages: rows.map(r => this.deserializePackage(r)), total };
    }
    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM packages ${where}`).get(...params) as { c: number }).c;
    if (filter.withoutContent) {
      return { packages: listedPackages(this,
        `SELECT id FROM packages ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`, [...params, limit, offset], 'createdAt'), total };
    }
    const rows = this.db.prepare(
      `SELECT * FROM packages ${where} ORDER BY createdAt DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset) as Record<string, unknown>[];

    return { packages: rows.map(r => this.deserializePackage(r)), total };
  },

  async listVersions(this: SqliteStorage, groupId: string, limit?: number, offset?: number, opts?: { withoutContent?: boolean }): Promise<{ versions: PackageRecord[]; total: number }> {
    const lim = limit ?? 50;
    const off = offset ?? 0;
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM packages WHERE packageGroupId = ?').get(groupId) as { c: number }).c;
    if (opts?.withoutContent) {
      return { versions: listedPackages(this,
        'SELECT id FROM packages WHERE packageGroupId = ? ORDER BY version DESC LIMIT ? OFFSET ?', [groupId, lim, off], 'version'), total };
    }
    const rows = this.db.prepare(
      'SELECT * FROM packages WHERE packageGroupId = ? ORDER BY version DESC LIMIT ? OFFSET ?'
    ).all(groupId, lim, off) as Record<string, unknown>[];
    return { versions: rows.map(r => this.deserializePackage(r)), total };
  },

  async updatePackage(this: SqliteStorage, id: string, updates: Partial<PackageRecord>): Promise<PackageRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM packages WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const merged = { ...this.deserializePackage(row), ...updates, id };
    this.db.prepare(
      `UPDATE packages SET packageGroupId = ?, name = ?, author = ?, authorGhii = ?, version = ?,
       changelog = ?, description = ?, category = ?, tags = ?, visibility = ?, status = ?,
       components = ?, manifest = ?, upstream = ?, archivedFrom = ?, updatedAt = ? WHERE id = ?`
    ).run(
      merged.packageGroupId, merged.name, merged.author, merged.authorGhii, merged.version,
      merged.changelog, merged.description, merged.category, JSON.stringify(merged.tags),
      merged.visibility, merged.status, JSON.stringify(merged.components), merged.manifest,
      merged.upstream ? JSON.stringify(merged.upstream) : null, merged.archivedFrom ?? null,
      merged.updatedAt, id,
    );
    return merged;
  },

  async archivePackage(this: SqliteStorage, id: string): Promise<boolean> {
    const result = this.db.prepare(
      `UPDATE packages SET archivedFrom = CASE WHEN status = 'archived' THEN archivedFrom ELSE status END,
       status = 'archived', updatedAt = ? WHERE id = ?`
    ).run(new Date().toISOString(), id);
    return result.changes > 0;
  },

  async archivePackageGroup(this: SqliteStorage, groupId: string): Promise<number> {
    const result = this.db.prepare(
      `UPDATE packages SET archivedFrom = status, status = 'archived', updatedAt = ? WHERE packageGroupId = ? AND status != 'archived'`
    ).run(new Date().toISOString(), groupId);
    return result.changes;
  },

  async countPackageGroups(this: SqliteStorage, author: string): Promise<number> {
    const row = this.db.prepare(
      `SELECT COUNT(DISTINCT packageGroupId) as c FROM packages WHERE author = ? AND status != 'archived'`
    ).get(author) as { c: number };
    return row.c;
  },

  // ══════════════════════════════════════════════════════════
  // ── Package Instances ──
  // ══════════════════════════════════════════════════════════

  deserializeInstance(this: SqliteStorage, row: Record<string, unknown>): PackageInstanceRecord {
    return {
      id: row.id as string,
      packageGroupId: row.packageGroupId as string,
      packageVersion: row.packageVersion as string,
      packageRecordId: row.packageRecordId as string,
      owner: row.owner as string,
      ownerGhii: row.ownerGhii as string,
      label: row.label as string,
      installedComponents: JSON.parse(row.installedComponents as string) as InstalledComponent[],
      status: row.status as PackageInstanceRecord['status'],
      mode: row.mode === 'managed' ? 'managed' : 'editable',
      ...(row.forkedAt ? { forkedAt: row.forkedAt as string } : {}),
      autoUpdate: row.autoUpdate === 1 || row.autoUpdate === true,
      ...(row.setInstall ? { setInstall: row.setInstall as string } : {}),
      ...(row.dependencyInstances ? { dependencyInstances: JSON.parse(row.dependencyInstances as string) as Record<string, string> } : {}),
      installedAt: row.installedAt as string,
      updatedAt: row.updatedAt as string,
    };
  },

  async createInstance(this: SqliteStorage, record: PackageInstanceRecord): Promise<PackageInstanceRecord> {
    this.db.prepare(
      `INSERT INTO package_instances (id, packageGroupId, packageVersion, packageRecordId, owner, ownerGhii, label, installedComponents, status, mode, forkedAt, autoUpdate, setInstall, dependencyInstances, installedAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.packageGroupId, record.packageVersion, record.packageRecordId,
      record.owner, record.ownerGhii, record.label,
      JSON.stringify(record.installedComponents), record.status,
      record.mode ?? 'editable', record.forkedAt ?? null, record.autoUpdate ? 1 : 0,
      record.setInstall ?? null, record.dependencyInstances ? JSON.stringify(record.dependencyInstances) : null,
      record.installedAt, record.updatedAt,
    );
    return record;
  },

  async getInstance(this: SqliteStorage, id: string): Promise<PackageInstanceRecord | null> {
    const row = this.db.prepare('SELECT * FROM package_instances WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeInstance(row) : null;
  },

  async listInstances(this: SqliteStorage, filter: InstanceFilter): Promise<{ instances: PackageInstanceRecord[]; total: number }> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.owner) { conditions.push('owner = ?'); params.push(filter.owner); }
    if (filter.ownerGhii) { conditions.push('ownerGhii = ?'); params.push(filter.ownerGhii); }
    if (filter.packageGroupId) { conditions.push('packageGroupId = ?'); params.push(filter.packageGroupId); }
    if (filter.status) { conditions.push('status = ?'); params.push(filter.status); }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;

    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM package_instances ${where}`).get(...params) as { c: number }).c;
    const rows = this.db.prepare(
      `SELECT * FROM package_instances ${where} ORDER BY installedAt DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset) as Record<string, unknown>[];

    return { instances: rows.map(r => this.deserializeInstance(r)), total };
  },

  async updateInstance(
    this: SqliteStorage, id: string, updates: Partial<PackageInstanceRecord>, onlyWhile?: Pick<PackageInstanceRecord, 'installedComponents'>,
  ): Promise<PackageInstanceRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII).
    const row = this.db.prepare('SELECT * FROM package_instances WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const stored = this.deserializeInstance(row);
    if (onlyWhile && JSON.stringify(stored.installedComponents) !== JSON.stringify(onlyWhile.installedComponents)) return null;
    const merged = { ...stored, ...updates, id };
    this.db.prepare(
      `UPDATE package_instances SET packageGroupId = ?, packageVersion = ?, packageRecordId = ?,
       owner = ?, ownerGhii = ?, label = ?, installedComponents = ?, status = ?, mode = ?, forkedAt = ?, autoUpdate = ?,
       setInstall = ?, dependencyInstances = ?, updatedAt = ?
       WHERE id = ?`
    ).run(
      merged.packageGroupId, merged.packageVersion, merged.packageRecordId,
      merged.owner, merged.ownerGhii, merged.label,
      JSON.stringify(merged.installedComponents), merged.status,
      merged.mode ?? 'editable', merged.forkedAt ?? null, merged.autoUpdate ? 1 : 0,
      merged.setInstall ?? null, merged.dependencyInstances ? JSON.stringify(merged.dependencyInstances) : null,
      merged.updatedAt, id,
    );
    return merged;
  },

  async deleteInstance(this: SqliteStorage, id: string): Promise<boolean> {
    const result = this.db.prepare('DELETE FROM package_instances WHERE id = ?').run(id);
    return result.changes > 0;
  },
};
