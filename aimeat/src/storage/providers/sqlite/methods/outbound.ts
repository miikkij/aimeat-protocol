/**
 * @file src/storage/providers/sqlite/methods/outbound.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite (better-sqlite3) implementation of the outbound door (recipient
 *   registry + send log). Schema: schema-tables-3.ts. Email lookups compare lower-cased,
 *   matching the unique index.
 * @structure outboundMethods — contacts · send log
 * @usage merged onto SqliteStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-25 — linkOutboundContact takes an account hold (security review portion 59, F-e8f33f27eb).
 *   2026-12-24 — The three creates take an account hold (account-hold.ts). Mirrors the Postgres provider
 *     (security review, items 51.4a and 51.4b).
 *   2026-12-24 — The recipient lifts their own opt-out, and both their acts are stamped (security review, item 37.1).
 *   2026-12-24 — deleteOutboundMessage and deleteOutboundRecordsOf, for rows written beside an account
 *     erasure. Mirrors the Postgres provider (security review portion 51, change-prover).
 *   2026-12-22 — A contact write names only its columns, a removal keeps the opt-out and the bounce
 *     stop, and the daily limit counts by company id (security review portion 37, F-f3b36c806e, F-9d2e9651e2, F-84e4a6d553).
 *   2026-12-23 — logWhere filters on invoiceId (payment reminders).
 *   v1.2.0 — 2026-08-30 — logWhere filters on organismId (the column has been written since
 *     2026-08-23; this makes it readable per company).
 *   v1.1.0 — 2026-08-17 — TARGET-063: emailHash/links/relation (safeAddColumn in schema.ts) and
 *     the cross-owner promotion lookup findUnresolvedOutboundContactsByEmailHash.
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 2.
 */
import type { OutboundRepository } from '../../../repositories/outbound.repository.js';
import type {
  OutboundContactRecord, OutboundContactQuery, OutboundContactLink, OutboundContactCard, OptOutBy,
  OutboundMessageRecord, OutboundLogQuery, OutboundChannel, OutboundKind, OutboundStatus,
} from '../../../../models/outbound-schemas.js';
import type { AccountHold } from '../../../account-hold.js';
import { writeHeld } from './account-hold.js';
import type { SqliteStorage } from '../index.js';

type Row = Record<string, unknown>;

function toContact(r: Row): OutboundContactRecord {
  return {
    id: r.id as string,
    ownerGhii: r.ownerGhii as string,
    name: r.name as string,
    email: r.email as string,
    emailHash: (r.emailHash as string | null) ?? '',
    ghii: (r.ghii as string | null) ?? null,
    tags: JSON.parse((r.tags as string) || '[]') as string[],
    links: JSON.parse((r.links as string) || '[]') as OutboundContactLink[],
    relation: (r.relation as string | null) ?? null,
    optedOut: Number(r.optedOut) === 1,
    optOutAt: (r.optOutAt as string | null) ?? null,
    optOutBy: (r.optOutBy as OptOutBy | null) ?? null,
    unsubscribedAt: (r.unsubscribedAt as string | null) ?? null,
    resubscribedAt: (r.resubscribedAt as string | null) ?? null,
    senderOptOutAt: (r.senderOptOutAt as string | null) ?? null,
    optOutToken: r.optOutToken as string,
    bounceCount: Number(r.bounceCount),
    suppressedAt: (r.suppressedAt as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
  };
}

function toMessage(r: Row): OutboundMessageRecord {
  return {
    id: r.id as string,
    ownerGhii: r.ownerGhii as string,
    organismId: (r.organismId as string | null) ?? null,
    companyId: (r.companyId as string | null) ?? null,
    sentBy: (r.sentBy as string | null) ?? null,
    contactId: r.contactId as string,
    channel: r.channel as OutboundChannel,
    kind: r.kind as OutboundKind,
    subject: r.subject as string,
    templateId: (r.templateId as string | null) ?? null,
    status: r.status as OutboundStatus,
    error: (r.error as string | null) ?? null,
    invoiceId: (r.invoiceId as string | null) ?? null,
    createdAt: r.createdAt as string,
  };
}

function contactWhere(query: OutboundContactQuery): { sql: string; params: unknown[] } {
  const clauses = ['ownerGhii = ?', 'removedAt IS NULL'];
  const params: unknown[] = [query.ownerGhii];
  if (query.optedOut !== undefined) { clauses.push('optedOut = ?'); params.push(query.optedOut ? 1 : 0); }
  if (query.suppressed !== undefined) clauses.push(query.suppressed ? 'suppressedAt IS NOT NULL' : 'suppressedAt IS NULL');
  if (query.tag) {
    clauses.push(`EXISTS (SELECT 1 FROM json_each(outbound_contacts.tags) WHERE json_each.value = ?)`);
    params.push(query.tag);
  }
  return { sql: clauses.join(' AND '), params };
}

function logWhere(query: OutboundLogQuery): { sql: string; params: unknown[] } {
  const clauses = ['ownerGhii = ?'];
  const params: unknown[] = [query.ownerGhii];
  if (query.contactId) { clauses.push('contactId = ?'); params.push(query.contactId); }
  if (query.kind) { clauses.push('kind = ?'); params.push(query.kind); }
  if (query.status) { clauses.push('status = ?'); params.push(query.status); }
  if (query.sentBy) { clauses.push('sentBy = ?'); params.push(query.sentBy); }
  if (query.organismId) { clauses.push('organismId = ?'); params.push(query.organismId); }
  if (query.invoiceId) { clauses.push('invoiceId = ?'); params.push(query.invoiceId); }
  return { sql: clauses.join(' AND '), params };
}

export const outboundMethods: OutboundRepository & ThisType<SqliteStorage> = {
  async createOutboundContact(this: SqliteStorage, contact: OutboundContactRecord, hold?: AccountHold<OutboundContactRecord>): Promise<boolean> {
    return await writeHeld(this, contact, hold, row => this.db.prepare(`
      INSERT INTO outbound_contacts (
        id, ownerGhii, name, email, emailHash, ghii, tags, links, relation,
        optedOut, optOutAt, optOutBy, optOutToken,
        bounceCount, suppressedAt, notes, createdAt, updatedAt
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      row.id, row.ownerGhii, row.name, row.email, row.emailHash, row.ghii,
      JSON.stringify(row.tags), JSON.stringify(row.links), row.relation,
      row.optedOut ? 1 : 0, row.optOutAt, row.optOutBy, row.optOutToken, row.bounceCount,
      row.suppressedAt, row.notes, row.createdAt, row.updatedAt,
    )) !== null;
  },

  async getOutboundContact(this: SqliteStorage, id: string): Promise<OutboundContactRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM outbound_contacts WHERE id = ? AND removedAt IS NULL').get(id) as Row | undefined;
    return r ? toContact(r) : undefined;
  },

  async findOutboundContactByEmail(this: SqliteStorage, ownerGhii: string, email: string): Promise<OutboundContactRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM outbound_contacts WHERE ownerGhii = ? AND lower(email) = ? AND removedAt IS NULL')
      .get(ownerGhii, email.toLowerCase()) as Row | undefined;
    return r ? toContact(r) : undefined;
  },

  async findOutboundContactByToken(this: SqliteStorage, optOutToken: string): Promise<OutboundContactRecord | undefined> {
    // A removed contact's row answers too: the links in the mails it was sent keep working.
    const r = this.db.prepare('SELECT * FROM outbound_contacts WHERE optOutToken = ?').get(optOutToken) as Row | undefined;
    return r ? toContact(r) : undefined;
  },

  async findUnresolvedOutboundContactsByEmailHash(this: SqliteStorage, emailHash: string): Promise<OutboundContactRecord[]> {
    // An empty hash is what a row written before the column existed carries. Matching on it would
    // return every legacy row for every verification, so it is refused rather than queried.
    if (!emailHash) return [];
    const rows = this.db.prepare('SELECT * FROM outbound_contacts WHERE emailHash = ? AND ghii IS NULL AND removedAt IS NULL')
      .all(emailHash) as Row[];
    return rows.map(toContact);
  },

  async listOutboundContacts(this: SqliteStorage, query: OutboundContactQuery): Promise<OutboundContactRecord[]> {
    const { sql, params } = contactWhere(query);
    let stmt = `SELECT * FROM outbound_contacts WHERE ${sql} ORDER BY createdAt DESC`;
    if (query.limit !== undefined) { stmt += ' LIMIT ?'; params.push(query.limit); }
    if (query.offset !== undefined) { stmt += ' OFFSET ?'; params.push(query.offset); }
    const rows = this.db.prepare(stmt).all(...params) as Row[];
    return rows.map(toContact);
  },

  async countOutboundContacts(this: SqliteStorage, query: OutboundContactQuery): Promise<number> {
    const { sql, params } = contactWhere(query);
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM outbound_contacts WHERE ${sql}`).get(...params) as { n: number };
    return Number(r.n);
  },

  async updateOutboundContactCard(this: SqliteStorage, id: string, patch: Partial<OutboundContactCard>, at: string): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.name !== undefined) { sets.push('name = ?'); params.push(patch.name); }
    if (patch.notes !== undefined) { sets.push('notes = ?'); params.push(patch.notes); }
    if (patch.tags !== undefined) { sets.push('tags = ?'); params.push(JSON.stringify(patch.tags)); }
    if (patch.links !== undefined) { sets.push('links = ?'); params.push(JSON.stringify(patch.links)); }
    if (patch.relation !== undefined) { sets.push('relation = ?'); params.push(patch.relation); }
    this.db.prepare(`UPDATE outbound_contacts SET ${[...sets, 'updatedAt = ?'].join(', ')} WHERE id = ? AND removedAt IS NULL`)
      .run(...params, at, id);
  },

  async linkOutboundContact(this: SqliteStorage, id: string, ghii: string, at: string, hold?: AccountHold<string>): Promise<void> {
    await writeHeld(this, ghii, hold, linked =>
      this.db.prepare('UPDATE outbound_contacts SET ghii = ?, updatedAt = ? WHERE id = ? AND removedAt IS NULL').run(linked, at, id));
  },

  async setOutboundOptOut(this: SqliteStorage, id: string, change: { optedOut: true; by: OptOutBy } | { optedOut: false; by?: OptOutBy }, at: string): Promise<void> {
    if (!change.optedOut && change.by === 'recipient') {
      // The sender's own opt-out, when there is one under it, is in force again. An unsubscribe from
      // before unsubscribedAt existed keeps its time from optOutAt.
      this.db.prepare(`UPDATE outbound_contacts SET optedOut = (senderOptOutAt IS NOT NULL), optOutAt = senderOptOutAt,
        optOutBy = CASE WHEN senderOptOutAt IS NULL THEN NULL ELSE 'sender' END, senderOptOutAt = NULL,
        unsubscribedAt = COALESCE(unsubscribedAt, optOutAt), resubscribedAt = ?, updatedAt = ? WHERE id = ? AND optedOut = 1 AND (optOutBy IS NULL OR optOutBy = 'recipient')`).run(at, at, id);
      return;
    }
    if (!change.optedOut) {
      this.db.prepare(`UPDATE outbound_contacts SET optedOut = 0, optOutAt = NULL, optOutBy = NULL, updatedAt = ?
        WHERE id = ? AND optedOut = 1 AND optOutBy = 'sender'`).run(at, id);
      // Under the recipient's opt-out the sender takes back only their own.
      this.db.prepare('UPDATE outbound_contacts SET senderOptOutAt = NULL, updatedAt = ? WHERE id = ? AND senderOptOutAt IS NOT NULL').run(at, id);
      return;
    }
    if (change.by === 'recipient') {
      // The recipient's opt-out is the one in force; the sender's own is remembered under it.
      this.db.prepare(`UPDATE outbound_contacts SET senderOptOutAt = CASE WHEN optedOut = 1 AND optOutBy = 'sender' THEN optOutAt ELSE senderOptOutAt END,
        optedOut = 1, optOutAt = ?, optOutBy = 'recipient', unsubscribedAt = ?, updatedAt = ?
        WHERE id = ? AND (optedOut = 0 OR optOutBy = 'sender')`).run(at, at, at, id);
      return;
    }
    // The sender takes over nothing: under the recipient's opt-out theirs is remembered.
    const set = this.db.prepare(`UPDATE outbound_contacts SET optedOut = 1, optOutAt = ?, optOutBy = 'sender', updatedAt = ?
      WHERE id = ? AND optedOut = 0`).run(at, at, id);
    if (set.changes > 0) return;
    this.db.prepare(`UPDATE outbound_contacts SET senderOptOutAt = ?, updatedAt = ? WHERE id = ? AND optedOut = 1 AND senderOptOutAt IS NULL
      AND (optOutBy IS NULL OR optOutBy = 'recipient')`).run(at, at, id);
  },

  async countOutboundBounce(this: SqliteStorage, id: string, suppressAt: number, at: string): Promise<void> {
    this.db.prepare(`UPDATE outbound_contacts SET bounceCount = bounceCount + 1,
        suppressedAt = CASE WHEN bounceCount + 1 >= ? THEN ? ELSE suppressedAt END, updatedAt = ? WHERE id = ?`)
      .run(suppressAt, at, at, id);
  },

  async clearOutboundBounce(this: SqliteStorage, id: string, at: string): Promise<void> {
    this.db.prepare('UPDATE outbound_contacts SET bounceCount = 0, suppressedAt = NULL, updatedAt = ? WHERE id = ?').run(at, id);
  },

  async markOutboundContactMailed(this: SqliteStorage, id: string, at: string): Promise<boolean> {
    return this.db.prepare('UPDATE outbound_contacts SET mailedAt = ? WHERE id = ? AND removedAt IS NULL').run(at, id).changes > 0;
  },

  async removeOutboundContact(this: SqliteStorage, id: string, emailHash: string, at: string): Promise<void> {
    const gone = this.db.prepare(`DELETE FROM outbound_contacts WHERE id = ? AND optedOut = 0 AND bounceCount = 0 AND suppressedAt IS NULL
      AND mailedAt IS NULL AND NOT EXISTS (SELECT 1 FROM outbound_messages m WHERE m.contactId = outbound_contacts.id AND m.channel = 'email' AND m.status = 'sent')`).run(id);
    if (gone.changes > 0) return;
    // The hash stands where the address was, so the unique index of owner and address still holds.
    this.db.prepare(`UPDATE outbound_contacts SET name = '', email = ?, emailHash = ?, ghii = NULL, tags = '[]', links = '[]',
      relation = NULL, notes = NULL, removedAt = ?, updatedAt = ? WHERE id = ?`).run(emailHash, emailHash, at, at, id);
  },

  async reviveOutboundContact(this: SqliteStorage, contact: OutboundContactRecord, hold?: AccountHold<OutboundContactRecord>): Promise<OutboundContactRecord | undefined> {
    const r = await writeHeld(this, contact, hold, row => this.db.prepare(`UPDATE outbound_contacts SET name = ?, email = ?, ghii = ?, tags = ?, links = ?, relation = ?, notes = ?,
      removedAt = NULL, createdAt = ?, updatedAt = ? WHERE ownerGhii = ? AND emailHash = ? AND removedAt IS NOT NULL RETURNING *`)
      .get(row.name, row.email, row.ghii, JSON.stringify(row.tags), JSON.stringify(row.links), row.relation, row.notes,
        row.createdAt, row.updatedAt, row.ownerGhii, row.emailHash) as Row | undefined);
    return r ? toContact(r) : undefined;
  },

  async createOutboundMessage(this: SqliteStorage, message: OutboundMessageRecord, hold?: AccountHold<OutboundMessageRecord>): Promise<OutboundMessageRecord | null> {
    return writeHeld(this, message, hold, row => {
      this.db.prepare(`
        INSERT INTO outbound_messages (id, ownerGhii, organismId, companyId, sentBy, contactId, channel, kind, subject, templateId, status, error, invoiceId, createdAt)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        row.id, row.ownerGhii, row.organismId ?? null, row.companyId ?? null, row.sentBy ?? null, row.contactId, row.channel, row.kind, row.subject,
        row.templateId, row.status, row.error, row.invoiceId, row.createdAt,
      );
      return row;
    });
  },

  async listOutboundMessages(this: SqliteStorage, query: OutboundLogQuery): Promise<OutboundMessageRecord[]> {
    const { sql, params } = logWhere(query);
    let stmt = `SELECT * FROM outbound_messages WHERE ${sql} ORDER BY createdAt DESC`;
    if (query.limit !== undefined) { stmt += ' LIMIT ?'; params.push(query.limit); }
    if (query.offset !== undefined) { stmt += ' OFFSET ?'; params.push(query.offset); }
    const rows = this.db.prepare(stmt).all(...params) as Row[];
    return rows.map(toMessage);
  },

  async countOutboundMessages(this: SqliteStorage, query: OutboundLogQuery): Promise<number> {
    const { sql, params } = logWhere(query);
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM outbound_messages WHERE ${sql}`).get(...params) as { n: number };
    return Number(r.n);
  },

  async countOutboundMessagesSince(this: SqliteStorage, ownerGhii: string, sinceIso: string, companyId?: string): Promise<number> {
    // companyId undefined counts every send this owner made, which is what the cap has always
    // been. Passed, it counts one company's — so two companies do not share one allowance and one
    // busy company cannot silence the other.
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM outbound_messages
      WHERE ownerGhii = ? AND status = 'sent' AND createdAt >= ?${companyId !== undefined ? ' AND companyId = ?' : ''}`)
      .get(ownerGhii, sinceIso, ...(companyId !== undefined ? [companyId] : [])) as { n: number };
    return Number(r.n);
  },

  async deleteOutboundMessage(this: SqliteStorage, id: string): Promise<boolean> {
    return this.db.prepare('DELETE FROM outbound_messages WHERE id = ?').run(id).changes > 0;
  },

  async deleteOutboundRecordsOf(this: SqliteStorage, ownerGhii: string, writtenUpTo: string): Promise<number> {
    const messages = this.db.prepare('DELETE FROM outbound_messages WHERE ownerGhii = ? AND createdAt <= ?').run(ownerGhii, writtenUpTo).changes;
    return messages + this.db.prepare('DELETE FROM outbound_contacts WHERE ownerGhii = ? AND createdAt <= ?').run(ownerGhii, writtenUpTo).changes;
  },
};
