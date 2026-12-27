/**
 * @file src/storage/providers/postgres-kysely/methods/packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Package + Package-instance domains for the Postgres+Kysely backend. A Package row is one
 *   version of a package group (all versions share packageGroupId; the (packageGroupId, version) pair is
 *   unique); getLatestPublished returns the highest-version published row in a group. A PackageInstance
 *   row is an installed copy of a package version. Translated 1:1 from the Prisma implementation against
 *   the same tables: the DB-defaulted `id` is omitted on insert and read back via RETURNING (matching the
 *   Mongo backend), a unique-version clash surfaces as PACKAGE_EXISTS, and archivePackageGroup flips every
 *   still-live version to archived.
 * @version-history
 *   2026-12-27 — listPackages of the public ones leaves out a closed author's (consumer accounts phase 5).
 *   2026-12-26 — updateInstance `onlyWhile`: nothing is written when the stored component list is no
 *     longer the one the caller read (security review portion 73, F-985e55582c).
 *   2026-12-26 — `archivedFrom`: archiving keeps the status the version had, and listPackages leaves out by
 *     it with `notArchivedFrom` (migration 0200; security review portion 63, decision U4-2).
 *   2026-12-26 — listPackages and listVersions `withoutContent`: a list row carries no component
 *     content (security review portion 63, F-a0f1331112).
 *   v1.5.0 — 2026-12-05 — listPackages `latestPerGroup`: one row per group, the highest version.
 *   v1.4.1 — 2026-12-05 — createInstance keeps the id the install chose (it let the column default
 *     make a new one, so the install's skills named an id no record had, as SQLite never did).
 *   v1.4.0 — 2026-12-05 — An instance carries setInstall and dependencyInstances (migration 0145).
 *   v1.3.1 — 2026-10-23 — getLatestPublished reads with LIMIT 1 (check:unbounded-lists).
 *   v1.3.0 — 2026-10-02 — countPackageGroups: the author's package groups with a version not archived,
 *     which the per-author quota counts (it counted version rows).
 *   v1.2.0 — 2026-09-28 — An instance carries `mode` (managed | editable) and `forkedAt` (migration 0087),
 *     and `autoUpdate` (migration 0088).
 *   v1.1.0 — 2026-09-09 — listInstancesByPackage deleted: no caller (listInstances filters by package).
 *   v1.0.0 — 2026-07-15 — Phase 5: package catalog + instances on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type {
  PackageRecord, PackageComponent, PackageFilter,
  PackageInstanceRecord, InstalledComponent, InstanceFilter,
} from '../../../interface.js';
import type { Package, PackageInstance } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';
import { PACKAGE_LIST_LIMITS as LIMIT, BUNDLE_SPEC_TEXT, BUNDLE_LEFT_OUT, listedComponents } from '../../../package-list-projection.js';
import { withheldForSql } from '../../../withheld-state.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toPackage(r: Selectable<Package>): PackageRecord {
  return {
    id: r.id,
    packageGroupId: r.packageGroupId,
    name: r.name,
    author: r.author,
    authorGhii: r.authorGhii,
    version: r.version,
    changelog: r.changelog ?? '',
    description: r.description ?? '',
    category: r.category ?? 'other',
    tags: r.tags ?? [],
    visibility: (r.visibility ?? 'private') as PackageRecord['visibility'],
    status: (r.status ?? 'draft') as PackageRecord['status'],
    ...(r.archivedFrom ? { archivedFrom: r.archivedFrom as PackageRecord['status'] } : {}),
    components: (r.components ?? []) as unknown as PackageComponent[],
    manifest: r.manifest ?? '',
    ...(r.upstream ? { upstream: r.upstream as unknown as PackageRecord['upstream'] } : {}),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

/**
 * A read of package rows without component content (storage/package-list-projection.ts): the content stays
 * in the database. `c` is one component, `n` its place in the package.
 */
function listedRows(store: PostgresKyselyStorage) {
  return store.db.selectFrom('Package').select([
    'id', 'packageGroupId', 'name', 'author', 'authorGhii', 'version', 'visibility', 'status', 'archivedFrom', 'upstream', 'createdAt', 'updatedAt',
    sql<string>`left("changelog", ${sql.lit(LIMIT.text)})`.as('changelog'),
    sql<string>`left("description", ${sql.lit(LIMIT.text)})`.as('description'),
    sql<string>`left("category", ${sql.lit(LIMIT.label)})`.as('category'),
    sql<string[] | null>`CASE WHEN length(array_to_string("tags", ',')) <= ${sql.lit(LIMIT.tags)} THEN "tags" END`.as('tags'),
    sql<string>`CASE WHEN length("manifest") <= ${sql.lit(LIMIT.manifest)} THEN "manifest" ELSE '' END`.as('manifest'),
    sql<Package['components']>`(SELECT jsonb_agg(jsonb_build_object(
        'id', left(c->>'id', ${sql.lit(LIMIT.label)}), 'type', c->>'type',
        'label', left(c->>'label', ${sql.lit(LIMIT.label)}), 'contentHash', c->>'contentHash',
        'dependencies', CASE WHEN length((c->'dependencies')::text) <= ${sql.lit(LIMIT.tags)} THEN c->'dependencies' ELSE '[]'::jsonb END,
        'meta', CASE WHEN length((c->'meta')::text) <= ${sql.lit(LIMIT.meta)} THEN c->'meta'
          WHEN c ? 'meta' THEN jsonb_build_object('app', jsonb_build_object(
            'name', left(c#>>'{meta,app,name}', ${sql.lit(LIMIT.label)}), 'icon', left(c#>>'{meta,app,icon}', ${sql.lit(LIMIT.label)}),
            'version', left(c#>>'{meta,app,version}', ${sql.lit(LIMIT.label)}))) END,
        'content', CASE WHEN c->>'type' <> 'memory' OR position(${sql.lit(BUNDLE_SPEC_TEXT)} in c->>'content') = 0 THEN ''
          WHEN length(c->>'content') <= ${sql.lit(LIMIT.bundle)} THEN c->>'content' ELSE ${sql.lit(BUNDLE_LEFT_OUT)} END
      ) ORDER BY n)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof("components") = 'array' THEN "components" ELSE '[]'::jsonb END) WITH ORDINALITY AS e(c, n))`.as('components'),
  ]);
}

/** One row of listedRows as a record. */
function toListed(r: Omit<Selectable<Package>, 'components'> & { components: unknown }): PackageRecord {
  return { ...toPackage(r as Selectable<Package>), components: listedComponents(r.components) };
}

function toInstance(r: Selectable<PackageInstance>): PackageInstanceRecord {
  return {
    id: r.id,
    packageGroupId: r.packageGroupId,
    packageVersion: r.packageVersion,
    packageRecordId: r.packageRecordId,
    owner: r.owner,
    ownerGhii: r.ownerGhii,
    label: r.label ?? '',
    installedComponents: (r.installedComponents ?? []) as unknown as InstalledComponent[],
    status: (r.status ?? 'installed') as PackageInstanceRecord['status'],
    mode: r.mode === 'managed' ? 'managed' : 'editable',
    ...(r.forkedAt ? { forkedAt: iso(r.forkedAt) } : {}),
    autoUpdate: r.autoUpdate === true,
    ...(r.setInstall ? { setInstall: r.setInstall } : {}),
    ...(r.dependencyInstances ? { dependencyInstances: r.dependencyInstances as unknown as Record<string, string> } : {}),
    installedAt: iso(r.installedAt),
    updatedAt: iso(r.updatedAt),
  };
}

export const packageMethods = {
  // ── Package Repository ──
  async createPackage(this: PostgresKyselyStorage, record: PackageRecord): Promise<PackageRecord> {
    // `id` is DB-defaulted (Generated) — omit it and read the generated row back via RETURNING, matching
    // the Mongo backend. A duplicate (packageGroupId, version) trips the unique index → PACKAGE_EXISTS.
    try {
      const row = await this.db.insertInto('Package').values({
        packageGroupId: record.packageGroupId, name: record.name, author: record.author,
        authorGhii: record.authorGhii, version: record.version, changelog: record.changelog,
        description: record.description, category: record.category, tags: record.tags,
        visibility: record.visibility, status: record.status, components: jsonb(record.components),
        manifest: record.manifest,
        upstream: record.upstream ? jsonb(record.upstream) : null,
        archivedFrom: record.archivedFrom ?? null,
        createdAt: new Date(record.createdAt), updatedAt: new Date(record.updatedAt),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).returningAll().executeTakeFirstOrThrow();
      return toPackage(row);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new Error('PACKAGE_EXISTS', { cause: e });
      throw e;
    }
  },

  async getPackage(this: PostgresKyselyStorage, id: string): Promise<PackageRecord | null> {
    const r = await this.db.selectFrom('Package').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toPackage(r) : null;
  },

  async getPackageByGroupAndVersion(this: PostgresKyselyStorage, groupId: string, version: string): Promise<PackageRecord | null> {
    const r = await this.db.selectFrom('Package').selectAll()
      .where('packageGroupId', '=', groupId).where('version', '=', version).executeTakeFirst();
    return r ? toPackage(r) : null;
  },

  async getLatestPublished(this: PostgresKyselyStorage, groupId: string): Promise<PackageRecord | null> {
    const r = await this.db.selectFrom('Package').selectAll()
      .where('packageGroupId', '=', groupId).where('status', '=', 'published')
      .orderBy('version', 'desc').limit(1).executeTakeFirst();
    return r ? toPackage(r) : null;
  },

  async listPackages(this: PostgresKyselyStorage, filter: PackageFilter): Promise<{ packages: PackageRecord[]; total: number }> {
    let q = this.db.selectFrom('Package');
    if (filter.author) q = q.where('author', '=', filter.author);
    if (filter.category) q = q.where('category', '=', filter.category);
    if (filter.status) q = q.where('status', '=', filter.status);
    if (filter.visibility) q = q.where('visibility', '=', filter.visibility);
    const { accounts: closed } = withheldForSql();
    if (filter.visibility === 'public' && closed.length) q = q.where(sql<boolean>`"author" <> ALL(${closed}::text[])`);
    if (filter.notArchivedFrom?.length) {
      const from = filter.notArchivedFrom;
      q = q.where(eb => eb.or([eb('status', '<>', 'archived'), eb('archivedFrom', 'is', null), eb('archivedFrom', 'not in', from)]));
    }
    if (filter.search) {
      const s = `%${filter.search}%`;
      q = q.where(eb => eb.or([eb('name', 'ilike', s), eb('description', 'ilike', s)]));
    }
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;
    if (filter.withoutContent) {
      // The page's ids first: the sort of a content-free list holds ids and dates, never content.
      const ids = filter.latestPerGroup
        ? this.db.selectFrom(q.select(['id', 'createdAt']).distinctOn('packageGroupId')
          .orderBy('packageGroupId').orderBy('version', 'desc').orderBy('createdAt', 'desc').as('l')).select('l.id')
          .orderBy('l.createdAt', 'desc').limit(limit).offset(offset)
        : q.select('id').orderBy('createdAt', 'desc').limit(limit).offset(offset);
      const [rows, totalRow] = await Promise.all([
        listedRows(this).where('id', 'in', ids).orderBy('createdAt', 'desc').execute(),
        q.select(filter.latestPerGroup ? sql<number>`count(distinct "packageGroupId")`.as('c') : sql<number>`count(*)`.as('c')).executeTakeFirst(),
      ]);
      return { packages: rows.map(toListed), total: Number(totalRow?.c ?? 0) };
    }
    if (filter.latestPerGroup) {
      // The version an install takes (getLatestPublished: highest version), one row per group.
      const latest = q.selectAll().distinctOn('packageGroupId')
        .orderBy('packageGroupId').orderBy('version', 'desc').orderBy('createdAt', 'desc');
      const [rows, totalRow] = await Promise.all([
        this.db.selectFrom(latest.as('l')).selectAll().orderBy('createdAt', 'desc').limit(limit).offset(offset).execute(),
        q.select(sql<number>`count(distinct "packageGroupId")`.as('c')).executeTakeFirst(),
      ]);
      return { packages: (rows as Selectable<Package>[]).map(toPackage), total: Number(totalRow?.c ?? 0) };
    }
    const [rows, totalRow] = await Promise.all([
      q.selectAll().orderBy('createdAt', 'desc').limit(limit).offset(offset).execute(),
      q.select(sql<number>`count(*)`.as('c')).executeTakeFirst(),
    ]);
    return { packages: rows.map(toPackage), total: Number(totalRow?.c ?? 0) };
  },

  async listVersions(this: PostgresKyselyStorage, groupId: string, limit?: number, offset?: number, opts?: { withoutContent?: boolean }): Promise<{ versions: PackageRecord[]; total: number }> {
    const lim = limit ?? 50;
    const off = offset ?? 0;
    const q = this.db.selectFrom('Package').where('packageGroupId', '=', groupId);
    if (opts?.withoutContent) {
      const [listed, count] = await Promise.all([
        listedRows(this).where('id', 'in', q.select('id').orderBy('version', 'desc').limit(lim).offset(off)).orderBy('version', 'desc').execute(),
        q.select(sql<number>`count(*)`.as('c')).executeTakeFirst(),
      ]);
      return { versions: listed.map(toListed), total: Number(count?.c ?? 0) };
    }
    const [rows, totalRow] = await Promise.all([
      q.selectAll().orderBy('version', 'desc').limit(lim).offset(off).execute(),
      q.select(sql<number>`count(*)`.as('c')).executeTakeFirst(),
    ]);
    return { versions: rows.map(toPackage), total: Number(totalRow?.c ?? 0) };
  },

  async updatePackage(this: PostgresKyselyStorage, id: string, updates: Partial<PackageRecord>): Promise<PackageRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.name !== undefined) data.name = updates.name;
    if (updates.description !== undefined) data.description = updates.description;
    if (updates.changelog !== undefined) data.changelog = updates.changelog;
    if (updates.category !== undefined) data.category = updates.category;
    if (updates.tags !== undefined) data.tags = updates.tags;
    if (updates.visibility !== undefined) data.visibility = updates.visibility;
    if (updates.status !== undefined) data.status = updates.status;
    if (updates.archivedFrom !== undefined) data.archivedFrom = updates.archivedFrom;
    if (updates.components !== undefined) data.components = jsonb(updates.components);
    if (updates.manifest !== undefined) data.manifest = updates.manifest;
    if (updates.upstream !== undefined) data.upstream = updates.upstream ? jsonb(updates.upstream) : null;
    data.updatedAt = new Date();
    const rows = await this.db.updateTable('Package').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toPackage(rows[0]) : null;
  },

  async archivePackage(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.updateTable('Package')
      .set({
        archivedFrom: sql<string | null>`CASE WHEN "status" = 'archived' THEN "archivedFrom" ELSE "status" END`,
        status: 'archived', updatedAt: new Date(),
      }).where('id', '=', id).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async archivePackageGroup(this: PostgresKyselyStorage, groupId: string): Promise<number> {
    const r = await this.db.updateTable('Package')
      .set({ archivedFrom: sql<string>`"status"`, status: 'archived', updatedAt: new Date() })
      .where('packageGroupId', '=', groupId).where('status', '!=', 'archived').executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },

  async countPackageGroups(this: PostgresKyselyStorage, author: string): Promise<number> {
    const row = await this.db.selectFrom('Package')
      .select(sql<number>`count(distinct "packageGroupId")`.as('c'))
      .where('author', '=', author).where('status', '!=', 'archived').executeTakeFirst();
    return Number(row?.c ?? 0);
  },

  // ── Package Instance Repository ──
  async createInstance(this: PostgresKyselyStorage, record: PackageInstanceRecord): Promise<PackageInstanceRecord> {
    // The install chooses the id before it writes the record, and tags its skills with it
    // (package-skill-component.ts), so the record keeps that id; the column default is for a record without one.
    const row = await this.db.insertInto('PackageInstance').values({
      ...(record.id ? { id: record.id } : {}),
      packageGroupId: record.packageGroupId, packageVersion: record.packageVersion,
      packageRecordId: record.packageRecordId, owner: record.owner, ownerGhii: record.ownerGhii,
      label: record.label, installedComponents: jsonb(record.installedComponents), status: record.status,
      mode: record.mode ?? 'editable', forkedAt: record.forkedAt ? new Date(record.forkedAt) : null,
      autoUpdate: record.autoUpdate === true,
      setInstall: record.setInstall ?? null,
      dependencyInstances: record.dependencyInstances ? jsonb(record.dependencyInstances) : null,
      installedAt: new Date(record.installedAt), updatedAt: new Date(record.updatedAt),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).returningAll().executeTakeFirstOrThrow();
    return toInstance(row);
  },

  async getInstance(this: PostgresKyselyStorage, id: string): Promise<PackageInstanceRecord | null> {
    const r = await this.db.selectFrom('PackageInstance').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toInstance(r) : null;
  },

  async listInstances(this: PostgresKyselyStorage, filter: InstanceFilter): Promise<{ instances: PackageInstanceRecord[]; total: number }> {
    let q = this.db.selectFrom('PackageInstance');
    if (filter.owner) q = q.where('owner', '=', filter.owner);
    if (filter.ownerGhii) q = q.where('ownerGhii', '=', filter.ownerGhii);
    if (filter.packageGroupId) q = q.where('packageGroupId', '=', filter.packageGroupId);
    if (filter.status) q = q.where('status', '=', filter.status);
    const limit = filter.limit ?? 50;
    const offset = filter.offset ?? 0;
    const [rows, totalRow] = await Promise.all([
      q.selectAll().orderBy('installedAt', 'desc').limit(limit).offset(offset).execute(),
      q.select(sql<number>`count(*)`.as('c')).executeTakeFirst(),
    ]);
    return { instances: rows.map(toInstance), total: Number(totalRow?.c ?? 0) };
  },

  async updateInstance(
    this: PostgresKyselyStorage, id: string, updates: Partial<PackageInstanceRecord>, onlyWhile?: Pick<PackageInstanceRecord, 'installedComponents'>,
  ): Promise<PackageInstanceRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.label !== undefined) data.label = updates.label;
    if (updates.status !== undefined) data.status = updates.status;
    if (updates.installedComponents !== undefined) data.installedComponents = jsonb(updates.installedComponents);
    if (updates.packageVersion !== undefined) data.packageVersion = updates.packageVersion;
    if (updates.packageRecordId !== undefined) data.packageRecordId = updates.packageRecordId;
    if (updates.mode !== undefined) data.mode = updates.mode;
    if (updates.forkedAt !== undefined) data.forkedAt = updates.forkedAt ? new Date(updates.forkedAt) : null;
    if (updates.autoUpdate !== undefined) data.autoUpdate = updates.autoUpdate === true;
    if (updates.setInstall !== undefined) data.setInstall = updates.setInstall ?? null;
    if (updates.dependencyInstances !== undefined) data.dependencyInstances = updates.dependencyInstances ? jsonb(updates.dependencyInstances) : null;
    data.updatedAt = new Date();
    let q = this.db.updateTable('PackageInstance').set(data as never).where('id', '=', id);
    // Compared in the statement that writes, so a write that finishes in between is seen.
    if (onlyWhile) q = q.where('installedComponents', '=', jsonb(onlyWhile.installedComponents) as never);
    const rows = await q.returningAll().execute();
    return rows[0] ? toInstance(rows[0]) : null;
  },

  async deleteInstance(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('PackageInstance').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
};
