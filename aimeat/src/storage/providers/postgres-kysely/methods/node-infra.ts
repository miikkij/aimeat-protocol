/**
 * @file src/storage/providers/postgres-kysely/methods/node-infra.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Node-infrastructure storage domain for the Postgres+Kysely backend: web-push
 *   subscriptions, trusted federation issuers, OIDC/EUDIW verification nonces, realtime rooms, and the
 *   site change log. Translated 1:1 from the Prisma (Mongo) implementation against the same tables.
 *   Excludes node key / maintenance / extensions / escrow / cortex (implemented elsewhere).
 * @structure
 *   - module-level mappers (toPushSub / toTrustedIssuer / toVerificationNonce / toRealtimeRoom / toSiteChangeLog)
 *   - nodeInfraMethods: push-subscription upsert+CRUD, trusted-issuer create/list, nonce CRUD + expiry
 *     sweep, realtime-room create/get/update/delete, site-change-log append + cursor-paginated list
 * @version-history
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   v1.8.0 — 2026-12-24 — A push device's sessionId (migration 0185; security review, item 32.1).
 *   v1.7.0 — 2026-12-23 — A trusted issuer's credentialTypes (migration 0178; security review portion 51,
 *     F-64acf4a30d).
 *   v1.6.0 — 2026-12-22 — A push device's failure count, its registrant, and one endpoint for one account
 *     (markPushSubscriptionFailed, releasePushEndpoint); deletePushSubscriptionsForApp takes an owner
 *     (migration 0171; security review portion 32, F-bdb03560f2, F-4b7742f766).
 *   v1.5.0 — 2026-11-19 — deletePushSubscriptionsForApp: one DELETE for the devices of one app.
 *   v1.4.0 — 2026-11-19 — pseudonymiseSiteChangeLog: an erased account's lines name the erasure's pseudonym.
 *   v1.3.1 — 2026-10-23 — The freshest push subscription read takes LIMIT 1 (check:unbounded-lists).
 *   v1.3.0 — 2026-10-09 — deleteVerificationNonce returns whether it removed the row.
 *   v1.2.0 — 2026-09-09 — getTrustedIssuer, getTrustedIssuerByUrl, deleteTrustedIssuer and
 *     listRealtimeRooms deleted: no caller.
 *   v1.1.0 — 2026-08-11 — Push subscriptions key on (ownerName, endpoint), so an owner's second
 *     device joins the first instead of evicting it (audit H-8). Needs migration 0032.
 *   v1.0.0 — 2026-07-15 — Phase 5: node-infra domain on Postgres+Kysely.
 */
import { sql, type Selectable } from 'kysely';
import type {
  PushSubscriptionRecord, RealtimeRoomRecord, SiteChangeLogEntry, TrustedIssuerRecord, VerificationNonceRecord,
} from '../../../interface.js';
import type { PushSubscription, RealtimeRoom, SiteChangeLog, TrustedIssuer, VerificationNonce } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { appIdIs, jsonb } from '../helpers.js';
import { siteChangeLogNamings } from '../../../erased-logs.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();

function toPushSub(r: Selectable<PushSubscription>): PushSubscriptionRecord {
  return {
    ownerName: r.ownerName, endpoint: r.endpoint,
    keys: r.keys as unknown as PushSubscriptionRecord['keys'],
    createdAt: iso(r.createdAt),
    lastUsedAt: r.lastUsedAt ? iso(r.lastUsedAt) : null,
    appId: r.appId ?? null,
    failureCount: r.failureCount, failingSince: r.failingSince ? iso(r.failingSince) : null,
    registeredBy: r.registeredBy ?? null, registeredCredentialIssuedAt: r.registeredCredentialIssuedAt ?? null,
    sessionId: r.sessionId ?? null,
  };
}
function toTrustedIssuer(r: Selectable<TrustedIssuer>): TrustedIssuerRecord {
  return {
    id: r.id, name: r.name, url: r.url, publicKey: r.publicKey,
    type: r.type as TrustedIssuerRecord['type'], trusted: r.trusted, addedBy: r.addedBy, createdAt: iso(r.createdAt),
    ...(r.credentialTypes?.length ? { credentialTypes: r.credentialTypes } : {}),
  };
}
function toVerificationNonce(r: Selectable<VerificationNonce>): VerificationNonceRecord {
  return {
    id: r.id, owner: r.owner, type: r.type as VerificationNonceRecord['type'], state: r.state, nonce: r.nonce,
    redirectUri: r.redirectUri, payload: r.payload ?? null,
    createdAt: iso(r.createdAt), expiresAt: iso(r.expiresAt),
  };
}
function toRealtimeRoom(r: Selectable<RealtimeRoom>): RealtimeRoomRecord {
  return {
    id: r.id, appType: r.appType, name: r.name, createdBy: r.createdBy, maxPeers: r.maxPeers,
    isPublic: r.isPublic, tags: r.tags ?? [], peerCount: r.peerCount,
    createdAt: iso(r.createdAt), lastActivityAt: iso(r.lastActivityAt),
  };
}
function toSiteChangeLog(r: Selectable<SiteChangeLog>): SiteChangeLogEntry {
  return { id: r.id, action: r.action as SiteChangeLogEntry['action'], summary: r.summary, changedBy: r.changedBy, changedAt: iso(r.changedAt) };
}

export const nodeInfraMethods = {
  // ── Push subscriptions (one row per DEVICE; upsert on (ownerName, endpoint)) ──
  async createPushSubscription(this: PostgresKyselyStorage, record: PushSubscriptionRecord): Promise<PushSubscriptionRecord> {
    // `id` is omitted so the column default (migration 0003, gen_random_uuid()) mints one. It used to
    // be set to ownerName, which is a second per-owner key and would collide on the owner's second
    // device. Rows written before 2026-08-11 keep their id = ownerName; nothing reads it.
    const shared = {
      endpoint: record.endpoint, keys: jsonb(record.keys),
      lastUsedAt: record.lastUsedAt ? new Date(record.lastUsedAt) : null,
      appId: record.appId ?? null,
      // A device that registers again starts its failure count over, and belongs to whoever registered it now.
      failureCount: 0, failingSince: null, registeredBy: record.registeredBy ?? null,
      registeredCredentialIssuedAt: record.registeredCredentialIssuedAt ?? null, sessionId: record.sessionId ?? null,
    };
    await this.db.insertInto('PushSubscription')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .values({ ownerName: record.ownerName, createdAt: new Date(record.createdAt), ...shared } as any)
      // The conflict path is a device RE-SUBSCRIBING, which refreshes its keys and is not a delivery,
      // so it leaves lastUsedAt where the last successful send put it. Writing it here is what made
      // the column mean two things (migration 0074).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .onConflict(oc => oc.columns(['ownerName', 'endpoint']).doUpdateSet({ keys: shared.keys, appId: shared.appId, failureCount: 0, failingSince: null, registeredBy: shared.registeredBy, registeredCredentialIssuedAt: shared.registeredCredentialIssuedAt, sessionId: shared.sessionId } as any)).execute();
    return record;
  },
  async markPushSubscriptionDelivered(this: PostgresKyselyStorage, ownerName: string, endpoint: string, at: string): Promise<void> {
    await this.db.updateTable('PushSubscription')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set({ lastUsedAt: new Date(at), failureCount: 0, failingSince: null } as any)
      .where('ownerName', '=', ownerName).where('endpoint', '=', endpoint).execute();
  },
  async markPushSubscriptionFailed(this: PostgresKyselyStorage, ownerName: string, endpoint: string, at: string): Promise<{ failures: number; since: string | null }> {
    const r = await this.db.updateTable('PushSubscription')
      .set(eb => ({ failureCount: eb('failureCount', '+', 1), failingSince: eb.fn.coalesce('failingSince', eb.val(new Date(at))) }))
      .where('ownerName', '=', ownerName).where('endpoint', '=', endpoint)
      .returning(['failureCount', 'failingSince']).executeTakeFirst();
    return { failures: r?.failureCount ?? 0, since: r?.failingSince ? iso(r.failingSince) : null };
  },
  async releasePushEndpoint(this: PostgresKyselyStorage, endpoint: string, p256dh: string, keepOwner: string): Promise<number> {
    const r = await this.db.deleteFrom('PushSubscription')
      .where('endpoint', '=', endpoint).where('ownerName', '<>', keepOwner)
      .where(sql<boolean>`"keys"->>'p256dh' = ${p256dh}`).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async getPushSubscription(this: PostgresKyselyStorage, ownerName: string): Promise<PushSubscriptionRecord | null> {
    // NULLS LAST, because null now means "never delivered" and Postgres sorts nulls FIRST on a
    // descending order: without it "the most recently used device" would be a device that has never
    // received anything.
    const r = await this.db.selectFrom('PushSubscription').selectAll().where('ownerName', '=', ownerName)
      .orderBy('lastUsedAt', sql`desc nulls last`).orderBy('endpoint', 'asc').limit(1).executeTakeFirst();
    return r ? toPushSub(r) : null;
  },
  async listPushSubscriptionsByOwner(this: PostgresKyselyStorage, ownerName: string): Promise<PushSubscriptionRecord[]> {
    const rows = await this.db.selectFrom('PushSubscription').selectAll().where('ownerName', '=', ownerName)
      .orderBy('createdAt', 'asc').orderBy('endpoint', 'asc').execute();
    return rows.map(toPushSub);
  },
  async deletePushSubscription(this: PostgresKyselyStorage, ownerName: string, endpoint?: string): Promise<boolean> {
    let q = this.db.deleteFrom('PushSubscription').where('ownerName', '=', ownerName);
    if (endpoint !== undefined) q = q.where('endpoint', '=', endpoint);
    const r = await q.executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
  async deletePushSubscriptionsForApp(this: PostgresKyselyStorage, appId: string, ownerName?: string): Promise<number> {
    let q = this.db.deleteFrom('PushSubscription')
      .where('appId', 'is not', null).where(appIdIs('appId', appId));
    if (ownerName !== undefined) q = q.where('ownerName', '=', ownerName);
    const r = await q.executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },
  async listPushSubscriptions(this: PostgresKyselyStorage): Promise<PushSubscriptionRecord[]> {
    return (await this.db.selectFrom('PushSubscription').selectAll().orderBy('createdAt').orderBy('id').execute()).map(toPushSub);
  },

  // ── Trusted issuers (federation / OIDC verifiers) ──
  async createTrustedIssuer(this: PostgresKyselyStorage, record: TrustedIssuerRecord): Promise<TrustedIssuerRecord> {
    await this.db.insertInto('TrustedIssuer').values({
      id: record.id, name: record.name, url: record.url, publicKey: record.publicKey, type: record.type,
      trusted: record.trusted, addedBy: record.addedBy, createdAt: new Date(record.createdAt),
      credentialTypes: record.credentialTypes ?? null,
    }).execute();
    return record;
  },
  async listTrustedIssuers(this: PostgresKyselyStorage, opts?: { type?: string }): Promise<TrustedIssuerRecord[]> {
    let q = this.db.selectFrom('TrustedIssuer').selectAll();
    if (opts?.type) q = q.where('type', '=', opts.type);
    return (await q.orderBy('createdAt').orderBy('id').execute()).map(toTrustedIssuer);
  },
  // ── Verification nonces (EUDIW/FTN/OIDC state tracking) ──
  async createVerificationNonce(this: PostgresKyselyStorage, record: VerificationNonceRecord): Promise<VerificationNonceRecord> {
    await this.db.insertInto('VerificationNonce').values({
      id: record.id, owner: record.owner, type: record.type, state: record.state, nonce: record.nonce,
      redirectUri: record.redirectUri ?? '', payload: record.payload ?? null,
      createdAt: new Date(record.createdAt), expiresAt: new Date(record.expiresAt),
    }).execute();
    return record;
  },
  async getVerificationNonce(this: PostgresKyselyStorage, state: string): Promise<VerificationNonceRecord | null> {
    const r = await this.db.selectFrom('VerificationNonce').selectAll().where('state', '=', state).executeTakeFirst();
    return r ? toVerificationNonce(r) : null;
  },
  async deleteVerificationNonce(this: PostgresKyselyStorage, state: string): Promise<boolean> {
    const r = await this.db.deleteFrom('VerificationNonce').where('state', '=', state).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },
  async cleanExpiredNonces(this: PostgresKyselyStorage): Promise<number> {
    const r = await this.db.deleteFrom('VerificationNonce').where('expiresAt', '<', new Date()).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0);
  },

  // ── Realtime rooms ──
  async createRealtimeRoom(this: PostgresKyselyStorage, record: RealtimeRoomRecord): Promise<RealtimeRoomRecord> {
    await this.db.insertInto('RealtimeRoom').values({
      id: record.id, appType: record.appType, name: record.name, createdBy: record.createdBy, maxPeers: record.maxPeers,
      isPublic: record.isPublic, tags: record.tags, peerCount: record.peerCount,
      createdAt: new Date(record.createdAt), lastActivityAt: new Date(record.lastActivityAt),
    }).execute();
    return record;
  },
  async getRealtimeRoom(this: PostgresKyselyStorage, id: string): Promise<RealtimeRoomRecord | null> {
    const r = await this.db.selectFrom('RealtimeRoom').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toRealtimeRoom(r) : null;
  },
  async updateRealtimeRoom(this: PostgresKyselyStorage, id: string, updates: Partial<RealtimeRoomRecord>): Promise<RealtimeRoomRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.peerCount !== undefined) data.peerCount = updates.peerCount;
    if (updates.lastActivityAt !== undefined) data.lastActivityAt = new Date(updates.lastActivityAt);
    if (updates.name !== undefined) data.name = updates.name;
    if (updates.isPublic !== undefined) data.isPublic = updates.isPublic;
    if (updates.tags !== undefined) data.tags = updates.tags;
    if (Object.keys(data).length === 0) return this.getRealtimeRoom(id);
    const rows = await this.db.updateTable('RealtimeRoom').set(data as never).where('id', '=', id).returningAll().execute();
    return rows[0] ? toRealtimeRoom(rows[0]) : null;
  },
  async deleteRealtimeRoom(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('RealtimeRoom').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  // ── Site change log (cursor-paginated, newest first) ──
  async addSiteChangeLog(this: PostgresKyselyStorage, entry: SiteChangeLogEntry): Promise<SiteChangeLogEntry> {
    await this.db.insertInto('SiteChangeLog').values({
      id: entry.id, action: entry.action, summary: entry.summary, changedBy: entry.changedBy, changedAt: new Date(entry.changedAt),
    }).execute();
    return entry;
  },
  async listSiteChangeLog(this: PostgresKyselyStorage, limit: number, cursor?: string): Promise<SiteChangeLogEntry[]> {
    let entries = (await this.db.selectFrom('SiteChangeLog').selectAll().orderBy('changedAt', 'desc').execute()).map(toSiteChangeLog);
    if (cursor) {
      const idx = entries.findIndex(e => e.id === cursor);
      if (idx >= 0) entries = entries.slice(idx + 1);
    }
    return entries.slice(0, limit);
  },

  // An account erasure (../../../erased-logs.ts). The twin is sqlite/methods/node-infra.ts.
  async pseudonymiseSiteChangeLog(this: PostgresKyselyStorage, name: string, identities: string[], pseudonym: string): Promise<number> {
    const changed = new Set<string>();
    if (identities.length) {
      const rows = await this.db.updateTable('SiteChangeLog').set({ changedBy: pseudonym }).where('changedBy', 'in', identities).returning('id').execute();
      for (const r of rows) changed.add(r.id);
    }
    for (const { from, to } of siteChangeLogNamings(name, pseudonym)) {
      const r = await sql<{ id: string }>`UPDATE "SiteChangeLog" SET summary = replace(summary, ${from}, ${to}) WHERE strpos(summary, ${from}) > 0 RETURNING id`.execute(this.db);
      for (const row of r.rows) changed.add(row.id);
    }
    return changed.size;
  },
};
