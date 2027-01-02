/**
 * @file src/storage/providers/postgres-kysely/methods/subdomain-sites.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Subdomain-site mapping domain for the Postgres+Kysely backend (SubdomainSite table, keyed
 *   by unique `subdomain`). Maps a subdomain to an app or redirect target. Translated 1:1 from Prisma.
 * @version-history
 *   v1.4.0 — 2027-01-02 — listSubdomainSitesByTarget: the mappings of one app or address.
 *   v1.3.0 — 2026-12-25 — deleteSubdomainSite deletes a held label only while it carries the mark the
 *     caller read, when the caller gives it (security review portion 60).
 *   v1.2.0 — 2026-10-25 — The `heldSince` column (migration 0119) is written on create and update (null
 *     clears it) and read back (secaudit2026oct22, app-label-recycled-after-delete).
 *   v1.1.0 — 2026-10-25 — The `origin` column (migration 0116) is written on create and update and read
 *     back, null when unset; listSubdomainSitesPage reads a keyset page in byte order (secaudit2026oct22).
 *   v1.0.0 — 2026-07-15 — Phase 5: subdomain sites on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type { SubdomainSiteRecord } from '../../../interface.js';
import type { SubdomainSite } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toSite(r: Selectable<SubdomainSite>): SubdomainSiteRecord {
  return { subdomain: r.subdomain, kind: r.kind as SubdomainSiteRecord['kind'], target: r.target, enabled: r.enabled, createdBy: r.createdBy, createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt), origin: (r.origin as SubdomainSiteRecord['origin']) ?? null, heldSince: r.heldSince ?? null };
}

/** heldSince as stored: ISO text, or null. */
const heldText = (v: string | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

export const subdomainSiteMethods = {
  async createSubdomainSite(this: PostgresKyselyStorage, site: SubdomainSiteRecord): Promise<SubdomainSiteRecord> {
    const [row] = await this.db.insertInto('SubdomainSite').values({
      subdomain: site.subdomain, kind: site.kind, target: site.target, enabled: site.enabled,
      createdBy: site.createdBy, createdAt: new Date(site.createdAt), updatedAt: new Date(site.updatedAt),
      origin: site.origin ?? null, heldSince: heldText(site.heldSince),
    }).returningAll().execute();
    return toSite(row);
  },
  async getSubdomainSite(this: PostgresKyselyStorage, subdomain: string): Promise<SubdomainSiteRecord | null> {
    const r = await this.db.selectFrom('SubdomainSite').selectAll().where('subdomain', '=', subdomain).executeTakeFirst();
    return r ? toSite(r) : null;
  },
  async listSubdomainSites(this: PostgresKyselyStorage): Promise<SubdomainSiteRecord[]> {
    return (await this.db.selectFrom('SubdomainSite').selectAll().orderBy('subdomain', 'asc').execute()).map(toSite);
  },
  async listSubdomainSitesByTarget(this: PostgresKyselyStorage, target: string): Promise<SubdomainSiteRecord[]> {
    return (await this.db.selectFrom('SubdomainSite').selectAll().where('target', '=', target).orderBy('subdomain', 'asc').execute()).map(toSite);
  },
  async listSubdomainSitesPage(this: PostgresKyselyStorage, query: { after?: string; limit: number }): Promise<SubdomainSiteRecord[]> {
    const limit = Math.min(Math.max(Math.floor(query.limit) || 1, 1), 500);
    // Byte order (COLLATE "C"), the order SQLite gives TEXT: a locale collation that skips '-' would
    // put the labels in another sequence than the SQLite twin, and the page boundary with them.
    let q = this.db.selectFrom('SubdomainSite').selectAll();
    if (query.after) q = q.where(sql<boolean>`"subdomain" COLLATE "C" > ${query.after}`);
    return (await q.orderBy(sql`"subdomain" COLLATE "C"`).limit(limit).execute()).map(toSite);
  },
  async updateSubdomainSite(this: PostgresKyselyStorage, subdomain: string, updates: Partial<Pick<SubdomainSiteRecord, 'kind' | 'target' | 'enabled' | 'updatedAt' | 'origin' | 'heldSince'>>): Promise<SubdomainSiteRecord | null> {
    const data: Record<string, unknown> = { updatedAt: updates.updatedAt ? new Date(updates.updatedAt) : new Date() };
    if (updates.heldSince !== undefined) data.heldSince = heldText(updates.heldSince);
    if (updates.kind !== undefined) data.kind = updates.kind;
    if (updates.target !== undefined) data.target = updates.target;
    if (updates.enabled !== undefined) data.enabled = updates.enabled;
    if (updates.origin !== undefined) data.origin = updates.origin;
    const rows = await this.db.updateTable('SubdomainSite').set(data as never).where('subdomain', '=', subdomain).returningAll().execute();
    return rows[0] ? toSite(rows[0]) : null;
  },
  async deleteSubdomainSite(this: PostgresKyselyStorage, subdomain: string, stillHeldSince?: string): Promise<boolean> {
    let q = this.db.deleteFrom('SubdomainSite').where('subdomain', '=', subdomain);
    if (stillHeldSince !== undefined) q = q.where('heldSince', '=', stillHeldSince);
    const r = await q.executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
};
