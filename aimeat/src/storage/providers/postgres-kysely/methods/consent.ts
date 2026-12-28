/**
 * @file src/storage/providers/postgres-kysely/methods/consent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Consent domain for the Postgres+Kysely backend (Consent / ConsentAudit). Backs the
 *   workspace-access grant flow and the GDPR consent ledger. findMatchingConsents reuses the shared
 *   recipient/pattern matchers (services/consent + pattern-utils + gaii) so access decisions are
 *   identical across backends. Translated 1:1 from the Prisma implementation.
 * @version-history
 *   2026-12-28 — listConsentAudit takes `action` and `limit` (security review portion 86).
 *   2026-12-26 — An audit entry keeps its own id, as on SQLite: the row got another one, so a reader could
 *     not tell a waiting entry from its stored row, and a repeated write made a second row. An id that is
 *     stored already stays one row (security review portion 72).
 *   v1.5.0 — 2026-12-26 — consentAuditUse: the read count and the last read of several consents.
 *   v1.4.0 — 2026-11-19 — listConsentAudit takes several identities, read in one IN query (feature
 *     audit 2026-11-19, 1.4).
 *   v1.3.0 — 2026-10-12 — A consent's reach is read through consentReachOf: a row holding the older
 *     `private` or `dmz` is answered as `local` (Core 2026-11 AUTHZ-18).
 *   v1.2.0 — 2026-08-23 — consentFacets(), the node-wide SQL roll-up the compliance report reads
 *     (BR-02). The day bucket casts to UTC because grantedAt is a timestamp here and an ISO string
 *     on SQLite; without it the two backends would bucket a near-midnight grant differently.
 *   v1.0.0 — 2026-07-15 — Phase 5: consent on Postgres+Kysely.
 *   v1.1.0 — 2026-07-16 — listConsentsForAgents batch primitive.
 */
import { sql, type Selectable } from 'kysely';
import type { ConsentAuditEntry, ConsentFacet, ConsentFacetQuery, ConsentRecord } from '../../../interface.js';
import type { ConsentAuditFilter } from '../../../repositories/consent.repository.js';
import { matchesRecipient } from '../../../consent-recipient.js';
import { parseGaiiLoose } from '../../../../utils/gaii.js';
import { consentReachOf } from '../../../../utils/consent-reach.js';
import { consentMatchPattern } from '../../../pattern-utils.js';
import type { Consent } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';

const isoOpt = (t: Date | string | null | undefined): string | null => (t == null ? null : (t instanceof Date ? t : new Date(t)).toISOString());
const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toConsent(r: Selectable<Consent>): ConsentRecord {
  return {
    id: r.id, ownerGaii: r.ownerGaii, dataPattern: r.dataPattern, recipient: r.recipient, purpose: r.purpose, scope: consentReachOf(r.scope),
    expires: isoOpt(r.expires), status: r.status as ConsentRecord['status'], grantedAt: iso(r.grantedAt),
    revokedAt: isoOpt(r.revokedAt), metadata: (r.metadata ?? undefined) as ConsentRecord['metadata'],
  };
}

export const consentMethods = {
  async createConsent(this: PostgresKyselyStorage, r: ConsentRecord): Promise<ConsentRecord> {
    await this.db.insertInto('Consent').values({
      id: r.id, ownerGaii: r.ownerGaii, dataPattern: r.dataPattern, recipient: r.recipient, purpose: r.purpose, scope: r.scope,
      expires: r.expires ? new Date(r.expires) : null, status: r.status, grantedAt: new Date(r.grantedAt),
      revokedAt: r.revokedAt ? new Date(r.revokedAt) : null, metadata: jsonb(r.metadata ?? null),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).execute();
    return r;
  },
  async getConsent(this: PostgresKyselyStorage, id: string): Promise<ConsentRecord | null> {
    const r = await this.db.selectFrom('Consent').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toConsent(r) : null;
  },
  async listConsents(this: PostgresKyselyStorage, ownerGaii: string, opts?: { status?: 'active' | 'revoked' | 'expired'; recipient?: string }): Promise<ConsentRecord[]> {
    let q = this.db.selectFrom('Consent').selectAll().where('ownerGaii', '=', ownerGaii);
    if (opts?.status) q = q.where('status', '=', opts.status);
    if (opts?.recipient) q = q.where('recipient', '=', opts.recipient);
    // Newest grant first, the same order the SQLite twin now returns. Unordered on both was stable
    // on neither.
    return (await q.orderBy('grantedAt', 'desc').execute()).map(toConsent);
  },
  async listConsentsForAgents(this: PostgresKyselyStorage, ownerGaiis: string[], opts?: { status?: 'active' | 'revoked' | 'expired'; recipient?: string }): Promise<Record<string, ConsentRecord[]>> {
    const out: Record<string, ConsentRecord[]> = {};
    for (const g of ownerGaiis) out[g] = [];
    if (ownerGaiis.length === 0) return out;
    let q = this.db.selectFrom('Consent').selectAll().where('ownerGaii', 'in', ownerGaiis);
    if (opts?.status) q = q.where('status', '=', opts.status);
    if (opts?.recipient) q = q.where('recipient', '=', opts.recipient);
    for (const row of await q.orderBy('grantedAt', 'desc').execute()) {
      const c = toConsent(row);
      (out[c.ownerGaii] ??= []).push(c);
    }
    return out;
  },
  async updateConsent(this: PostgresKyselyStorage, id: string, updates: Partial<ConsentRecord>): Promise<ConsentRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.status) data.status = updates.status;
    if (updates.revokedAt) data.revokedAt = new Date(updates.revokedAt);
    if (updates.expires !== undefined) data.expires = updates.expires ? new Date(updates.expires) : null;
    if (updates.metadata !== undefined) data.metadata = jsonb(updates.metadata ?? null);
    if (Object.keys(data).length === 0) return this.getConsent(id);
    const rows = await this.db.updateTable('Consent').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toConsent(rows[0]) : null;
  },
  async deleteConsent(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('Consent').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
  async findMatchingConsents(this: PostgresKyselyStorage, ownerGaii: string, memoryKey: string, accessorGaii: string): Promise<ConsentRecord[]> {
    const rows = await this.db.selectFrom('Consent').selectAll().where('ownerGaii', '=', ownerGaii).where('status', '=', 'active').execute();
    const now = new Date().toISOString();
    const results: ConsentRecord[] = [];
    for (const row of rows) {
      const consent = toConsent(row);
      if (consent.expires && consent.expires < now) {
        await this.db.updateTable('Consent').set({ status: 'expired' }).where('id', '=', consent.id).execute();
        continue;
      }
      const accessor = parseGaiiLoose(accessorGaii);
      if (!matchesRecipient(consent.recipient, accessorGaii, accessor.owner, accessor.node)) continue;
      if (!consentMatchPattern(consent.dataPattern, memoryKey)) continue;
      results.push(consent);
    }
    return results;
  },
  async consentFacets(this: PostgresKyselyStorage, query?: ConsentFacetQuery): Promise<ConsentFacet[]> {
    // `AT TIME ZONE 'UTC'` is load-bearing, not decoration. grantedAt is a timestamp here and an ISO
    // string on SQLite, where the day is the first ten characters and therefore always UTC. Without
    // the cast this bucket would follow the database server's zone, and the two backends would
    // disagree about which day a grant made near midnight belongs to — a difference that shows up
    // only as a compliance report whose daily numbers do not reconcile between two nodes.
    let q = this.db.selectFrom('Consent as c')
      .select([
        'c.status as status',
        'c.scope as scope',
        sql<string>`to_char(c."grantedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD')`.as('day'),
        sql<string>`COUNT(*)`.as('n'),
      ])
      .groupBy(['c.status', 'c.scope', 'day']);
    if (query?.ownerGhii) q = q.where('c.ownerGaii', '=', query.ownerGhii);
    if (query?.since) q = q.where('c.grantedAt', '>=', new Date(query.since));
    const rows = await q.execute();
    // COUNT() comes back as a bigint string on this driver; Number() is exact well past any
    // plausible grant count.
    return rows.map(r => ({ status: r.status, scope: r.scope, day: r.day, count: Number(r.n) }));
  },

  async expireStaleConsents(this: PostgresKyselyStorage, before: string): Promise<number> {
    const r = await this.db.updateTable('Consent').set({ status: 'expired' })
      .where('status', '=', 'active').where('expires', 'is not', null).where('expires', '<', new Date(before)).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0);
  },
  async addConsentAuditEntry(this: PostgresKyselyStorage, entry: ConsentAuditEntry): Promise<ConsentAuditEntry> {
    await this.db.insertInto('ConsentAudit').values({
      id: entry.id, consentId: entry.consentId, ownerGaii: entry.ownerGaii, accessorGaii: entry.accessorGaii, memoryKey: entry.memoryKey,
      action: entry.action, timestamp: new Date(entry.timestamp), allowed: entry.allowed,
    }).onConflict(oc => oc.column('id').doNothing()).execute();
    return entry;
  },
  async pruneConsentAudit(this: PostgresKyselyStorage, beforeIso: string): Promise<number> {
    const r = await this.db.deleteFrom('ConsentAudit').where('timestamp', '<', new Date(beforeIso)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async consentAuditUse(this: PostgresKyselyStorage, ownerGaii: string, consentIds: readonly string[]): Promise<Array<{ consentId: string; reads: number; lastAt: string }>> {
    if (consentIds.length === 0) return [];
    const rows = await this.db.selectFrom('ConsentAudit')
      .select(eb => ['consentId', eb.fn.countAll<string>().as('reads'), eb.fn.max('timestamp').as('lastAt')])
      .where('ownerGaii', '=', ownerGaii).where('action', '=', 'read').where('allowed', '=', true).where('consentId', 'in', [...consentIds])
      .groupBy('consentId').execute();
    return rows.map(r => ({ consentId: r.consentId, reads: Number(r.reads), lastAt: iso(r.lastAt as Date) }));
  },
  async listConsentAudit(this: PostgresKyselyStorage, ownerGaii: string | readonly string[], opts?: ConsentAuditFilter & { limit?: number }): Promise<ConsentAuditEntry[]> {
    // One identity, or several in one IN query (the account and its agents).
    const owners = typeof ownerGaii === 'string' ? [ownerGaii] : [...ownerGaii];
    if (owners.length === 0) return [];
    let q = this.db.selectFrom('ConsentAudit').selectAll().where('ownerGaii', 'in', owners);
    if (opts?.days) q = q.where('timestamp', '>=', new Date(Date.now() - opts.days * 86400000));
    if (opts?.consentId) q = q.where('consentId', '=', opts.consentId);
    if (opts?.accessorGaii) q = q.where('accessorGaii', '=', opts.accessorGaii);
    if (opts?.action) q = q.where('action', '=', opts.action);
    q = q.orderBy('timestamp', 'desc');
    if (opts?.limit) q = q.limit(Math.max(1, Math.floor(opts.limit)));
    const rows = await q.execute();
    return rows.map(r => ({ id: r.id, consentId: r.consentId, ownerGaii: r.ownerGaii, accessorGaii: r.accessorGaii, memoryKey: r.memoryKey, action: r.action as ConsentAuditEntry['action'], timestamp: iso(r.timestamp), allowed: r.allowed }));
  },
};
