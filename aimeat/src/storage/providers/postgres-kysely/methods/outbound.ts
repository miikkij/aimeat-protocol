/**
 * @file src/storage/providers/postgres-kysely/methods/outbound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres+Kysely implementation of the outbound door (recipient registry +
 *   send log). Schema: migrations/0027_outbound.sql. Email lookups compare lower-cased,
 *   matching the unique index — the same address with different casing is one contact.
 * @structure outboundMethods — contacts · send log
 * @usage merged onto PostgresKyselyStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-25 — linkOutboundContact takes an account hold (security review portion 59, F-e8f33f27eb).
 *   2026-12-24 — The three creates take an account hold (account-hold.ts). No migration (security review,
 *     items 51.4a and 51.4b).
 *   2026-12-24 — The recipient lifts their own opt-out, and both their acts are stamped (migration 0184; security review, item 37.1).
 *   2026-12-24 — deleteOutboundMessage and deleteOutboundRecordsOf, for rows written beside an account
 *     erasure. No migration (security review portion 51, change-prover).
 *   2026-12-22 — A contact write names only its columns, a removal keeps the opt-out and the bounce
 *     stop, and the daily limit counts by company id (migration 0174; security review portion 37, F-f3b36c806e, F-9d2e9651e2, F-84e4a6d553).
 *   2026-12-23 — list/count filter on invoiceId (payment reminders).
 *   v1.2.0 — 2026-08-30 — list/count filter on organismId (the column has been written since
 *     2026-08-23; this makes it readable per company).
 *   v1.1.0 — 2026-08-17 — TARGET-063: emailHash/links/relation (migration 0041) and the
 *     cross-owner promotion lookup findUnresolvedOutboundContactsByEmailHash.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2.
 */
import { sql, type Selectable } from 'kysely';
import type { OutboundRepository } from '../../../repositories/outbound.repository.js';
import type {
  OutboundContactRecord, OutboundContactQuery, OutboundContactLink, OutboundContactCard, OptOutBy,
  OutboundMessageRecord, OutboundLogQuery, OutboundChannel, OutboundKind, OutboundStatus,
} from '../../../../models/outbound-schemas.js';
import type { OutboundContact as ContactRow, OutboundMessage as MessageRow, Json } from '../db-types.js';
import type { AccountHold } from '../../../account-hold.js';
import { writeHeld } from './account-hold.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb } from '../helpers.js';

function toContact(r: Selectable<ContactRow>): OutboundContactRecord {
  return {
    id: r.id,
    ownerGhii: r.ownerGhii,
    name: r.name,
    email: r.email,
    emailHash: r.emailHash ?? '',
    ghii: r.ghii ?? null,
    tags: (r.tags as string[] | null) ?? [],
    links: (r.links as OutboundContactLink[] | null) ?? [],
    relation: r.relation ?? null,
    optedOut: r.optedOut,
    optOutAt: r.optOutAt ?? null,
    optOutBy: (r.optOutBy as OptOutBy | null) ?? null,
    unsubscribedAt: r.unsubscribedAt ?? null,
    resubscribedAt: r.resubscribedAt ?? null,
    senderOptOutAt: r.senderOptOutAt ?? null,
    optOutToken: r.optOutToken,
    bounceCount: r.bounceCount,
    suppressedAt: r.suppressedAt ?? null,
    notes: r.notes ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toMessage(r: Selectable<MessageRow>): OutboundMessageRecord {
  return {
    id: r.id,
    ownerGhii: r.ownerGhii,
    organismId: r.organismId ?? null,
    companyId: r.companyId ?? null,
    sentBy: r.sentBy ?? null,
    contactId: r.contactId,
    channel: r.channel as OutboundChannel,
    kind: r.kind as OutboundKind,
    subject: r.subject,
    templateId: r.templateId ?? null,
    status: r.status as OutboundStatus,
    error: r.error ?? null,
    invoiceId: r.invoiceId ?? null,
    createdAt: r.createdAt,
  };
}

export const outboundMethods: OutboundRepository & ThisType<PostgresKyselyStorage> = {
  async createOutboundContact(this: PostgresKyselyStorage, contact: OutboundContactRecord, hold?: AccountHold<OutboundContactRecord>): Promise<boolean> {
    return await writeHeld(this, contact, hold, row => this.db.insertInto('OutboundContact').values({
      id: row.id, ownerGhii: row.ownerGhii, name: row.name, email: row.email,
      emailHash: row.emailHash,
      ghii: row.ghii, tags: jsonb(row.tags) as unknown as Json,
      links: jsonb(row.links) as unknown as Json, relation: row.relation,
      optedOut: row.optedOut, optOutAt: row.optOutAt, optOutBy: row.optOutBy, optOutToken: row.optOutToken,
      bounceCount: row.bounceCount, suppressedAt: row.suppressedAt, notes: row.notes,
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    }).execute()) !== null;
  },

  async getOutboundContact(this: PostgresKyselyStorage, id: string): Promise<OutboundContactRecord | undefined> {
    const r = await this.db.selectFrom('OutboundContact').selectAll().where('id', '=', id).where('removedAt', 'is', null).executeTakeFirst();
    return r ? toContact(r) : undefined;
  },

  async findOutboundContactByEmail(this: PostgresKyselyStorage, ownerGhii: string, email: string): Promise<OutboundContactRecord | undefined> {
    const r = await this.db.selectFrom('OutboundContact').selectAll()
      .where('ownerGhii', '=', ownerGhii)
      .where(sql<boolean>`lower("email") = ${email.toLowerCase()}`)
      .where('removedAt', 'is', null)
      .executeTakeFirst();
    return r ? toContact(r) : undefined;
  },

  async findOutboundContactByToken(this: PostgresKyselyStorage, optOutToken: string): Promise<OutboundContactRecord | undefined> {
    // A removed contact's row answers too: the links in the mails it was sent keep working.
    const r = await this.db.selectFrom('OutboundContact').selectAll()
      .where('optOutToken', '=', optOutToken)
      .executeTakeFirst();
    return r ? toContact(r) : undefined;
  },

  async findUnresolvedOutboundContactsByEmailHash(this: PostgresKyselyStorage, emailHash: string): Promise<OutboundContactRecord[]> {
    // An empty hash is what a row written before migration 0041 carries. Matching on it would
    // return every legacy row for every verification, so it is refused rather than queried.
    if (!emailHash) return [];
    const rows = await this.db.selectFrom('OutboundContact').selectAll()
      .where('emailHash', '=', emailHash)
      .where('ghii', 'is', null)
      .where('removedAt', 'is', null)
      .execute();
    return rows.map(toContact);
  },

  async listOutboundContacts(this: PostgresKyselyStorage, query: OutboundContactQuery): Promise<OutboundContactRecord[]> {
    let q = this.db.selectFrom('OutboundContact').selectAll().where('ownerGhii', '=', query.ownerGhii).where('removedAt', 'is', null);
    if (query.optedOut !== undefined) q = q.where('optedOut', '=', query.optedOut);
    if (query.suppressed !== undefined) q = query.suppressed ? q.where('suppressedAt', 'is not', null) : q.where('suppressedAt', 'is', null);
    if (query.tag) q = q.where(sql<boolean>`"tags" @> ${JSON.stringify([query.tag])}::jsonb`);
    q = q.orderBy('createdAt', 'desc');
    if (query.limit !== undefined) q = q.limit(query.limit);
    if (query.offset !== undefined) q = q.offset(query.offset);
    const rows = await q.execute();
    return rows.map(toContact);
  },

  async countOutboundContacts(this: PostgresKyselyStorage, query: OutboundContactQuery): Promise<number> {
    let q = this.db.selectFrom('OutboundContact').select(sql<number>`count(*)`.as('n')).where('ownerGhii', '=', query.ownerGhii).where('removedAt', 'is', null);
    if (query.optedOut !== undefined) q = q.where('optedOut', '=', query.optedOut);
    if (query.suppressed !== undefined) q = query.suppressed ? q.where('suppressedAt', 'is not', null) : q.where('suppressedAt', 'is', null);
    if (query.tag) q = q.where(sql<boolean>`"tags" @> ${JSON.stringify([query.tag])}::jsonb`);
    const r = await q.executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async updateOutboundContactCard(this: PostgresKyselyStorage, id: string, patch: Partial<OutboundContactCard>, at: string): Promise<void> {
    await this.db.updateTable('OutboundContact').set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      ...(patch.tags !== undefined ? { tags: jsonb(patch.tags) as unknown as Json } : {}),
      ...(patch.links !== undefined ? { links: jsonb(patch.links) as unknown as Json } : {}),
      ...(patch.relation !== undefined ? { relation: patch.relation } : {}),
      updatedAt: at,
    }).where('id', '=', id).where('removedAt', 'is', null).execute();
  },

  async linkOutboundContact(this: PostgresKyselyStorage, id: string, ghii: string, at: string, hold?: AccountHold<string>): Promise<void> {
    await writeHeld(this, ghii, hold, linked =>
      this.db.updateTable('OutboundContact').set({ ghii: linked, updatedAt: at }).where('id', '=', id).where('removedAt', 'is', null).execute());
  },

  async setOutboundOptOut(this: PostgresKyselyStorage, id: string, change: { optedOut: true; by: OptOutBy } | { optedOut: false; by?: OptOutBy }, at: string): Promise<void> {
    if (!change.optedOut) {
      const lift = this.db.updateTable('OutboundContact').where('id', '=', id).where('optedOut', '=', true);
      if (change.by === 'recipient') {
        // The sender's own opt-out, when there is one under it, is in force again. An unsubscribe from
        // before unsubscribedAt existed keeps its time from optOutAt.
        await lift.set({
          optedOut: sql<boolean>`"senderOptOutAt" IS NOT NULL`, optOutAt: sql<string | null>`"senderOptOutAt"`,
          optOutBy: sql<string | null>`CASE WHEN "senderOptOutAt" IS NULL THEN NULL ELSE 'sender' END`,
          senderOptOutAt: null, resubscribedAt: at, updatedAt: at,
          unsubscribedAt: sql<string | null>`COALESCE("unsubscribedAt", "optOutAt")`,
        }).where((eb) => eb.or([eb('optOutBy', 'is', null), eb('optOutBy', '=', 'recipient')])).execute();
        return;
      }
      await lift.set({ optedOut: false, optOutAt: null, optOutBy: null, updatedAt: at }).where('optOutBy', '=', 'sender').execute();
      // Under the recipient's opt-out the sender takes back only their own.
      await this.db.updateTable('OutboundContact').set({ senderOptOutAt: null, updatedAt: at })
        .where('id', '=', id).where('senderOptOutAt', 'is not', null).execute();
      return;
    }
    if (change.by === 'recipient') {
      // The recipient's opt-out is the one in force; the sender's own is remembered under it.
      await this.db.updateTable('OutboundContact').set({
        optedOut: true, optOutAt: at, optOutBy: 'recipient', unsubscribedAt: at, updatedAt: at,
        senderOptOutAt: sql<string | null>`CASE WHEN "optedOut" AND "optOutBy" = 'sender' THEN "optOutAt" ELSE "senderOptOutAt" END`,
      }).where('id', '=', id).where((eb) => eb.or([eb('optedOut', '=', false), eb('optOutBy', '=', 'sender')])).execute();
      return;
    }
    // The sender takes over nothing: under the recipient's opt-out theirs is remembered.
    const own = this.db.updateTable('OutboundContact').where('id', '=', id);
    const set = await own.set({ optedOut: true, optOutAt: at, optOutBy: 'sender', updatedAt: at }).where('optedOut', '=', false).executeTakeFirst();
    if (Number(set.numUpdatedRows ?? 0) > 0) return;
    await own.set({ senderOptOutAt: at, updatedAt: at }).where('optedOut', '=', true).where('senderOptOutAt', 'is', null)
      .where((eb) => eb.or([eb('optOutBy', 'is', null), eb('optOutBy', '=', 'recipient')])).execute();
  },

  async countOutboundBounce(this: PostgresKyselyStorage, id: string, suppressAt: number, at: string): Promise<void> {
    await this.db.updateTable('OutboundContact').set({
      bounceCount: sql<number>`"bounceCount" + 1`,
      suppressedAt: sql<string | null>`CASE WHEN "bounceCount" + 1 >= ${suppressAt} THEN ${at}::text ELSE "suppressedAt" END`,
      updatedAt: at,
    }).where('id', '=', id).execute();
  },

  async clearOutboundBounce(this: PostgresKyselyStorage, id: string, at: string): Promise<void> {
    await this.db.updateTable('OutboundContact').set({ bounceCount: 0, suppressedAt: null, updatedAt: at }).where('id', '=', id).execute();
  },

  async markOutboundContactMailed(this: PostgresKyselyStorage, id: string, at: string): Promise<boolean> {
    const r = await this.db.updateTable('OutboundContact').set({ mailedAt: at }).where('id', '=', id).where('removedAt', 'is', null).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async removeOutboundContact(this: PostgresKyselyStorage, id: string, emailHash: string, at: string): Promise<void> {
    const gone = await this.db.deleteFrom('OutboundContact').where('id', '=', id)
      .where('optedOut', '=', false).where('bounceCount', '=', 0).where('suppressedAt', 'is', null).where('mailedAt', 'is', null)
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM "OutboundMessage" m WHERE m."contactId" = "OutboundContact"."id" AND m."channel" = 'email' AND m."status" = 'sent')`)
      .executeTakeFirst();
    if (Number(gone.numDeletedRows ?? 0) > 0) return;
    // The hash stands where the address was, so the unique index of owner and address still holds.
    await this.db.updateTable('OutboundContact').set({
      name: '', email: emailHash, emailHash, ghii: null, tags: jsonb([]) as unknown as Json, links: jsonb([]) as unknown as Json,
      relation: null, notes: null, removedAt: at, updatedAt: at,
    }).where('id', '=', id).execute();
  },

  async reviveOutboundContact(this: PostgresKyselyStorage, contact: OutboundContactRecord, hold?: AccountHold<OutboundContactRecord>): Promise<OutboundContactRecord | undefined> {
    const r = await writeHeld(this, contact, hold, row => this.db.updateTable('OutboundContact').set({
      name: row.name, email: row.email, ghii: row.ghii,
      tags: jsonb(row.tags) as unknown as Json, links: jsonb(row.links) as unknown as Json,
      relation: row.relation, notes: row.notes, removedAt: null, createdAt: row.createdAt, updatedAt: row.updatedAt,
    }).where('ownerGhii', '=', row.ownerGhii).where('emailHash', '=', row.emailHash).where('removedAt', 'is not', null)
      .returningAll().executeTakeFirst());
    return r ? toContact(r) : undefined;
  },

  async createOutboundMessage(this: PostgresKyselyStorage, message: OutboundMessageRecord, hold?: AccountHold<OutboundMessageRecord>): Promise<OutboundMessageRecord | null> {
    return writeHeld(this, message, hold, async row => {
      await this.db.insertInto('OutboundMessage').values({
        id: row.id, ownerGhii: row.ownerGhii, organismId: row.organismId ?? null, companyId: row.companyId ?? null,
        sentBy: row.sentBy ?? null, contactId: row.contactId,
        channel: row.channel, kind: row.kind, subject: row.subject,
        templateId: row.templateId, status: row.status, error: row.error,
        invoiceId: row.invoiceId, createdAt: row.createdAt,
      }).execute();
      return row;
    });
  },

  async listOutboundMessages(this: PostgresKyselyStorage, query: OutboundLogQuery): Promise<OutboundMessageRecord[]> {
    let q = this.db.selectFrom('OutboundMessage').selectAll().where('ownerGhii', '=', query.ownerGhii);
    if (query.contactId) q = q.where('contactId', '=', query.contactId);
    if (query.kind) q = q.where('kind', '=', query.kind);
    if (query.status) q = q.where('status', '=', query.status);
    if (query.sentBy) q = q.where('sentBy', '=', query.sentBy);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.invoiceId) q = q.where('invoiceId', '=', query.invoiceId);
    q = q.orderBy('createdAt', 'desc');
    if (query.limit !== undefined) q = q.limit(query.limit);
    if (query.offset !== undefined) q = q.offset(query.offset);
    const rows = await q.execute();
    return rows.map(toMessage);
  },

  async countOutboundMessages(this: PostgresKyselyStorage, query: OutboundLogQuery): Promise<number> {
    let q = this.db.selectFrom('OutboundMessage').select(sql<number>`count(*)`.as('n')).where('ownerGhii', '=', query.ownerGhii);
    if (query.contactId) q = q.where('contactId', '=', query.contactId);
    if (query.kind) q = q.where('kind', '=', query.kind);
    if (query.status) q = q.where('status', '=', query.status);
    if (query.sentBy) q = q.where('sentBy', '=', query.sentBy);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.invoiceId) q = q.where('invoiceId', '=', query.invoiceId);
    const r = await q.executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async countOutboundMessagesSince(this: PostgresKyselyStorage, ownerGhii: string, sinceIso: string, companyId?: string): Promise<number> {
    // companyId undefined counts every send this owner made, which is what the cap has always
    // been. Passed, it counts one company's — so two companies do not share one allowance and one
    // busy company cannot silence the other.
    let q = this.db.selectFrom('OutboundMessage')
      .select(sql<number>`count(*)`.as('n'))
      .where('ownerGhii', '=', ownerGhii)
      .where('status', '=', 'sent')
      .where('createdAt', '>=', sinceIso);
    if (companyId !== undefined) q = q.where('companyId', '=', companyId);
    const r = await q.executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async deleteOutboundMessage(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('OutboundMessage').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async deleteOutboundRecordsOf(this: PostgresKyselyStorage, ownerGhii: string, writtenUpTo: string): Promise<number> {
    const messages = await this.db.deleteFrom('OutboundMessage')
      .where('ownerGhii', '=', ownerGhii).where('createdAt', '<=', writtenUpTo).executeTakeFirst();
    const contacts = await this.db.deleteFrom('OutboundContact')
      .where('ownerGhii', '=', ownerGhii).where('createdAt', '<=', writtenUpTo).executeTakeFirst();
    return Number(messages.numDeletedRows ?? 0) + Number(contacts.numDeletedRows ?? 0);
  },
};
