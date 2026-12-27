/**
 * @file src/storage/providers/postgres-kysely/methods/work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work (task escrow) domain for the Postgres+Kysely backend (Work table). Backs the work
 *   inbox/sent + the owner delete/usage cascades. Translated 1:1 from the Prisma implementation; the
 *   flat cost columns fold back into the nested `cost` object. Replaces the listWorkBy* placeholders.
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-24 — listWorkToForget, setWorkForgetAsk and forgetWorkParty (work-forget.ts; Jouni, 2026-12-24).
 *   2026-12-24 — Work round-trips deliveredAt, when the provider delivered (migration 0181).
 *   2026-12-23 — listUnsettledWorkNodes; appendWorkStep brings no name or words of an erased party back (security
 *     review portion 47).
 *   2026-12-15 — listUnsettledFederatedWork, markWorkSettled and reopenWorkSettlement (federation phase 5.4).
 *   2026-12-15 — Work round-trips federation (work between two servers, migration 0167); appendWorkStep
 *     adds one signed step in one UPDATE (federation phase 5.3).
 *   2026-12-14 — Work round-trips deliveryMetadata, what the provider adds about the delivery (migration 0165).
 *   v1.3.0 — 2026-10-25 — transitionWorkStatus: one conditional UPDATE on the status, so an escrow is
 *     settled or returned once under concurrent calls (secaudit2026oct22).
 *   v1.2.0 — 2026-10-11 — The column costBasePrice maps to cost.toll, the escrowed pacing amount (a
 *     morsel is pacing, not a price). The column keeps its name; no migration. A write that still
 *     carries the 3.26.x `basePrice` stores it as the toll.
 *   v1.1.0 — 2026-10-08 — Work round-trips aiProvenanceId, the record of the delivered output
 *     (migration 0098, aiprov D8).
 *   v1.0.0 — 2026-07-15 — Phase 5: work domain on Postgres+Kysely.
 */
import { sql } from 'kysely';
import type { Selectable } from 'kysely';
import type { SignedWorkStep, WorkFederation, WorkForgetAsk, WorkForgetResult, WorkRecord, WorkToForget } from '../../../interface.js';
import { ERASED_PARTY_PREFIX, erasedPartyTraceIn } from '../../../erased-party.js';
import { forgetWorkPartyDb, listWorkToForgetDb, setWorkForgetAskDb } from './work-forget.js';
import type { Work } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toWork(r: Selectable<Work>): WorkRecord {
  return {
    trackingCode: r.trackingCode, status: r.status, actionId: r.actionId, providerGaii: r.providerGaii, requesterGaii: r.requesterGaii,
    input: r.input as Record<string, unknown>, output: (r.output ?? undefined) as Record<string, unknown> | undefined,
    // costBasePrice keeps its SQL name and holds the escrowed pacing amount, `toll` (not a price).
    cost: { toll: r.costBasePrice, networkFee: r.costNetworkFee, total: r.costTotal, inEscrow: r.costInEscrow },
    ttlExpiresAt: iso(r.ttlExpiresAt), callbackUrl: r.callbackUrl ?? undefined,
    rating: r.ratingScore != null ? { score: r.ratingScore, comment: r.ratingComment ?? undefined } : undefined,
    createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt),
    ...(r.aiProvenanceId ? { aiProvenanceId: r.aiProvenanceId } : {}),
    ...(r.deliveryMetadata != null ? { deliveryMetadata: r.deliveryMetadata as unknown } : {}),
    ...(r.federation != null ? { federation: r.federation as unknown as WorkFederation } : {}),
    ...(r.deliveredAt != null ? { deliveredAt: iso(r.deliveredAt) } : {}),
  };
}

export const workMethods = {
  async createWork(this: PostgresKyselyStorage, w: WorkRecord): Promise<WorkRecord> {
    const [row] = await this.db.insertInto('Work').values({
      trackingCode: w.trackingCode, status: w.status, actionId: w.actionId, providerGaii: w.providerGaii, requesterGaii: w.requesterGaii,
      input: jsonb(w.input), costBasePrice: w.cost.toll ?? (w.cost as { basePrice?: number }).basePrice ?? 0, costNetworkFee: w.cost.networkFee, costTotal: w.cost.total, costInEscrow: w.cost.inEscrow,
      ttlExpiresAt: new Date(w.ttlExpiresAt), callbackUrl: w.callbackUrl ?? null, createdAt: new Date(w.createdAt), updatedAt: new Date(w.updatedAt),
      aiProvenanceId: w.aiProvenanceId ?? null,
      deliveryMetadata: w.deliveryMetadata !== undefined ? jsonb(w.deliveryMetadata) : null,
      federation: w.federation ? jsonb(w.federation) : null,
      deliveredAt: w.deliveredAt ? new Date(w.deliveredAt) : null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).returningAll().execute();
    return toWork(row);
  },
  async getWork(this: PostgresKyselyStorage, trackingCode: string): Promise<WorkRecord | null> {
    const r = await this.db.selectFrom('Work').selectAll().where('trackingCode', '=', trackingCode).executeTakeFirst();
    return r ? toWork(r) : null;
  },
  async updateWork(this: PostgresKyselyStorage, trackingCode: string, updates: Partial<WorkRecord>): Promise<WorkRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.status) data.status = updates.status;
    if (updates.output) data.output = jsonb(updates.output);
    if (updates.updatedAt) data.updatedAt = new Date(updates.updatedAt);
    if (updates.rating) { data.ratingScore = updates.rating.score; data.ratingComment = updates.rating.comment ?? null; }
    if (updates.aiProvenanceId) data.aiProvenanceId = updates.aiProvenanceId;
    if (updates.deliveryMetadata !== undefined) data.deliveryMetadata = jsonb(updates.deliveryMetadata);
    if (updates.federation) data.federation = jsonb(updates.federation);
    if (updates.deliveredAt) data.deliveredAt = new Date(updates.deliveredAt);
    if (Object.keys(data).length === 0) return this.getWork(trackingCode);
    const rows = await this.db.updateTable('Work').set(data as never).where('trackingCode', '=', trackingCode).returningAll().execute();
    return rows[0] ? toWork(rows[0]) : null;
  },
  async appendWorkStep(this: PostgresKyselyStorage, trackingCode: string, step: SignedWorkStep, route?: Pick<WorkFederation, 'via' | 'network' | 'agreement'>): Promise<boolean> {
    // One UPDATE that appends to the stored array, so two steps written at once both stay; the route
    // is set in the same write.
    const appended = sql`jsonb_set("federation", '{steps}', COALESCE("federation"->'steps', '[]'::jsonb) || ${JSON.stringify([step])}::jsonb)`;
    const value = route
      ? sql`(${appended}) || ${JSON.stringify({ via: route.via, network: route.network ?? null, agreement: route.agreement ?? null })}::jsonb`
      : appended;
    let q = this.db.updateTable('Work').set({ federation: value } as never)
      .where('trackingCode', '=', trackingCode).where('federation', 'is not', null);
    // In the same write: no step that names an erased party of this server, or holds its words, comes onto the
    // row. An erasure that is being committed holds the row, and this UPDATE then reads what it left.
    const trace = erasedPartyTraceIn(step.text);
    if (trace) {
      const own = sql`left(CASE "federation"->>'side' WHEN 'provider' THEN "providerGaii" ELSE "requesterGaii" END, ${ERASED_PARTY_PREFIX.length}::int) = ${ERASED_PARTY_PREFIX}`;
      q = q.where(trace === 'words' ? sql<boolean>`NOT (${own} AND "federation"->>'peerNode' <> ${step.node})` : sql<boolean>`NOT (${own})`);
    }
    const r = await q.executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async listUnsettledFederatedWork(this: PostgresKyselyStorage, statuses: readonly string[], peerNode?: string, limit = 5000): Promise<WorkRecord[]> {
    if (statuses.length === 0) return [];
    let q = this.db.selectFrom('Work').selectAll()
      .where('federation', 'is not', null)
      .where(sql`"federation"->>'settlement'`, 'is', null)
      .where('status', 'in', [...statuses]);
    if (peerNode) q = q.where(sql`"federation"->>'peerNode'`, '=', peerNode);
    const rows = await q.orderBy('createdAt', 'asc').limit(Math.max(1, Math.min(limit, 5000))).execute();
    return rows.map(toWork);
  },
  async listUnsettledWorkNodes(this: PostgresKyselyStorage, statuses: readonly string[]): Promise<string[]> {
    if (statuses.length === 0) return [];
    const rows = await this.db.selectFrom('Work').select(sql<string | null>`"federation"->>'peerNode'`.as('node')).distinct()
      .where('federation', 'is not', null)
      .where(sql`"federation"->>'settlement'`, 'is', null)
      .where('status', 'in', [...statuses]).execute();
    return rows.map(r => r.node).filter((n): n is string => !!n).sort();
  },
  async markWorkSettled(this: PostgresKyselyStorage, trackingCode: string, settlementId: string): Promise<boolean> {
    const r = await this.db.updateTable('Work')
      .set({ federation: sql`jsonb_set("federation", '{settlement}', to_jsonb(${settlementId}::text))` } as never)
      .where('trackingCode', '=', trackingCode).where('federation', 'is not', null)
      .where(sql`"federation"->>'settlement'`, 'is', null).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async reopenWorkSettlement(this: PostgresKyselyStorage, trackingCode: string): Promise<boolean> {
    const r = await this.db.updateTable('Work')
      .set({ federation: sql`("federation" - 'settlement') || jsonb_build_object('settledBefore', "federation"->'settlement')` } as never)
      .where('trackingCode', '=', trackingCode).where('federation', 'is not', null)
      .where(sql`"federation"->>'settlement'`, 'is not', null).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async listWorkToForget(this: PostgresKyselyStorage, opts: { dueAt?: string; limit?: number } = {}): Promise<WorkToForget[]> {
    return listWorkToForgetDb(this.db, { dueAt: opts.dueAt, limit: Math.max(1, Math.min(opts.limit ?? 5000, 5000)) });
  },
  async setWorkForgetAsk(this: PostgresKyselyStorage, trackingCodes: readonly string[], ask: WorkForgetAsk): Promise<number> {
    return setWorkForgetAskDb(this.db, trackingCodes, ask);
  },
  async forgetWorkParty(this: PostgresKyselyStorage, trackingCodes: readonly string[], peerNode: string, pseudonym: string): Promise<WorkForgetResult> {
    return this.transaction(() => forgetWorkPartyDb(this.db, trackingCodes, peerNode, pseudonym));
  },
  async transitionWorkStatus(this: PostgresKyselyStorage, trackingCode: string, from: readonly string[], to: string, updatedAt: string): Promise<boolean> {
    if (from.length === 0) return false;
    // READ COMMITTED re-evaluates the WHERE after a concurrent writer commits, so the second of two
    // concurrent calls matches no row once the first moved the status.
    const r = await this.db.updateTable('Work').set({ status: to, updatedAt: new Date(updatedAt) } as never)
      .where('trackingCode', '=', trackingCode).where('status', 'in', [...from]).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async listWorkByProvider(this: PostgresKyselyStorage, gaii: string): Promise<WorkRecord[]> {
    return (await this.db.selectFrom('Work').selectAll().where('providerGaii', '=', gaii).orderBy('createdAt').orderBy('id').execute()).map(toWork);
  },
  async listWorkByRequester(this: PostgresKyselyStorage, gaii: string): Promise<WorkRecord[]> {
    return (await this.db.selectFrom('Work').selectAll().where('requesterGaii', '=', gaii).orderBy('createdAt').orderBy('id').execute()).map(toWork);
  },
  async countPendingWorkByProviders(this: PostgresKyselyStorage, providerGaiis: string[], statuses: string[]): Promise<number> {
    if (providerGaiis.length === 0 || statuses.length === 0) return 0;
    const r = await this.db.selectFrom('Work').select(sql<number>`count(*)`.as('n'))
      .where('providerGaii', 'in', providerGaiis).where('status', 'in', statuses).executeTakeFirst();
    return Number(r?.n ?? 0);
  },
  async listWorkByProviders(this: PostgresKyselyStorage, gaiis: string[]): Promise<WorkRecord[]> {
    if (gaiis.length === 0) return [];
    return (await this.db.selectFrom('Work').selectAll().where('providerGaii', 'in', gaiis).orderBy('createdAt').orderBy('id').execute()).map(toWork);
  },
  async listWorkByRequesters(this: PostgresKyselyStorage, gaiis: string[]): Promise<WorkRecord[]> {
    if (gaiis.length === 0) return [];
    return (await this.db.selectFrom('Work').selectAll().where('requesterGaii', 'in', gaiis).orderBy('createdAt').orderBy('id').execute()).map(toWork);
  },
  async listAllWork(this: PostgresKyselyStorage, limit = 10000): Promise<WorkRecord[]> {
    return (await this.db.selectFrom('Work').selectAll().orderBy('createdAt', 'desc').limit(Math.min(limit, 10000)).execute()).map(toWork);
  },
};
