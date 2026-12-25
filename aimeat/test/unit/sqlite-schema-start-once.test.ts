/**
 * @file test/unit/sqlite-schema-start-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two SQLite schema changes that run at a start. The first value of
 *   direct_messages.ownerReadAt is set once, in the start that adds the column, so a message the person
 *   has not opened stays unread over a restart. The rebuild of provider_clients is one transaction, so
 *   a start that ended inside it leaves nothing half done, and the rows an earlier version left in the
 *   rebuild's own table come back.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-2b1fda1034 and F-2cc8d274ab).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { initializeSchema } from '../../src/storage/providers/sqlite/schema.js';

let db: Database.Database;
beforeEach(() => { db = new Database(':memory:'); });
afterEach(() => { db.close(); });

const T1 = '2026-01-01T10:00:00.000Z';
const T2 = '2026-01-02T10:00:00.000Z';
const ALICE = 'alice@n1';
const BOB = 'bob@n1';

describe('direct_messages.ownerReadAt', () => {
  const add = (id: string, m: { direction: 'inbound' | 'outbound'; sender?: string; readAt?: string }) =>
    db.prepare(`INSERT INTO direct_messages (id, ownerGhii, conversationId, senderGhii, recipientGhii, body, direction, originNodeId, createdAt, readAt)
      VALUES (?, ?, 'c1', ?, ?, 'hello', ?, 'n1', ?, ?)`)
      .run(id, ALICE, m.sender ?? BOB, ALICE, m.direction, T1, m.readAt ?? null);
  const seenAt = (id: string) =>
    (db.prepare('SELECT ownerReadAt FROM direct_messages WHERE id = ?').get(id) as { ownerReadAt: string | null }).ownerReadAt;

  it('stays empty over a restart for a message the person has not opened', () => {
    initializeSchema(db);
    // An agent of the person answered in a group, and the recipient read it: the person has not seen it.
    add('from-agent', { direction: 'outbound', sender: `helper#${ALICE}`, readAt: T2 });
    add('read-by-agent', { direction: 'inbound', readAt: T2 });
    add('new', { direction: 'inbound' });
    initializeSchema(db);
    expect(seenAt('from-agent')).toBeNull();
    expect(seenAt('read-by-agent')).toBeNull();
    expect(seenAt('new')).toBeNull();
  });

  it('is filled once when an older database gets the column', () => {
    initializeSchema(db);
    db.exec('DROP INDEX idx_direct_messages_owner_unread; ALTER TABLE direct_messages DROP COLUMN ownerReadAt;');
    add('sent', { direction: 'outbound', sender: ALICE });
    add('read', { direction: 'inbound', readAt: T2 });
    add('unread', { direction: 'inbound' });
    initializeSchema(db);
    expect(seenAt('sent')).toBe(T1);
    expect(seenAt('read')).toBe(T2);
    expect(seenAt('unread')).toBeNull();
  });
});

describe('the rebuild of provider_clients', () => {
  const columnsOf = (table: string) => db.prepare(`PRAGMA table_info('${table}')`).all() as { name: string; notnull: number }[];
  const clients = () => db.prepare('SELECT id, instance, clientId, clientSecret, principal FROM provider_clients ORDER BY id').all();
  /** The table as it was before a principal could bring a client of their own. */
  const oldTable = (secret = 'TEXT NOT NULL') => db.exec(`
    CREATE TABLE provider_clients (id TEXT PRIMARY KEY, provider TEXT NOT NULL, instance TEXT NOT NULL,
      clientId TEXT NOT NULL, clientSecret ${secret}, registeredAt TEXT NOT NULL);
    INSERT INTO provider_clients VALUES ('pc-1', 'mastodon', 'https://one.example', 'cid-1', 'enc-1', '${T1}');`);
  /** The table the rebuild fills before it takes the old one's place. */
  const rebuildTable = () => db.exec(`
    CREATE TABLE provider_clients_new (id TEXT PRIMARY KEY, provider TEXT NOT NULL, instance TEXT, principal TEXT,
      clientId TEXT NOT NULL, clientSecret TEXT NOT NULL, registeredAt TEXT NOT NULL);`);
  const one = { id: 'pc-1', instance: 'https://one.example', clientId: 'cid-1', clientSecret: 'enc-1', principal: null };

  it('leaves the old table whole when it does not finish, and the next start completes it', () => {
    oldTable('TEXT');
    db.exec(`INSERT INTO provider_clients VALUES ('pc-2', 'mastodon', 'https://two.example', 'cid-2', NULL, '${T1}')`);
    expect(() => initializeSchema(db)).toThrow(/NOT NULL/);
    expect(columnsOf('provider_clients_new')).toEqual([]);
    expect(db.prepare('SELECT id FROM provider_clients ORDER BY id').all()).toEqual([{ id: 'pc-1' }, { id: 'pc-2' }]);

    db.exec("DELETE FROM provider_clients WHERE id = 'pc-2'");
    initializeSchema(db);
    expect(clients()).toEqual([one]);
    expect(columnsOf('provider_clients').find(c => c.name === 'instance')!.notnull).toBe(0);
  });

  it('starts when an earlier version stopped before the old table was dropped', () => {
    oldTable();
    rebuildTable();
    db.exec("INSERT INTO provider_clients_new SELECT id, provider, instance, NULL, clientId, clientSecret, registeredAt FROM provider_clients");
    initializeSchema(db);
    expect(clients()).toEqual([one]);
    expect(columnsOf('provider_clients_new')).toEqual([]);
  });

  it('brings back the rows when an earlier version stopped after the old table was dropped', () => {
    rebuildTable();
    db.exec(`INSERT INTO provider_clients_new VALUES ('pc-1', 'mastodon', 'https://one.example', NULL, 'cid-1', 'enc-1', '${T1}')`);
    initializeSchema(db);
    expect(clients()).toEqual([one]);
    expect(columnsOf('provider_clients_new')).toEqual([]);
  });

  it('keeps the client registered since then when both name one instance', () => {
    initializeSchema(db);
    db.exec(`INSERT INTO provider_clients (id, provider, instance, clientId, clientSecret, registeredAt)
      VALUES ('pc-9', 'mastodon', 'https://one.example', 'cid-9', 'enc-9', '${T2}')`);
    rebuildTable();
    db.exec(`INSERT INTO provider_clients_new VALUES ('pc-1', 'mastodon', 'https://one.example', NULL, 'cid-1', 'enc-1', '${T1}'),
      ('pc-3', 'mastodon', 'https://three.example', NULL, 'cid-3', 'enc-3', '${T1}')`);
    initializeSchema(db);
    expect(clients()).toEqual([
      { id: 'pc-3', instance: 'https://three.example', clientId: 'cid-3', clientSecret: 'enc-3', principal: null },
      { id: 'pc-9', instance: 'https://one.example', clientId: 'cid-9', clientSecret: 'enc-9', principal: null },
    ]);
  });

  it('leaves a current database as it is, a person\'s own client included', () => {
    initializeSchema(db);
    db.exec(`INSERT INTO provider_clients (id, provider, instance, principal, clientId, clientSecret, tenant, registeredAt)
      VALUES ('pc-5', 'microsoft', NULL, '${ALICE}', 'cid-5', 'enc-5', 'dir-5', '${T1}')`);
    initializeSchema(db);
    expect(db.prepare('SELECT principal, tenant, clientId FROM provider_clients').all())
      .toEqual([{ principal: ALICE, tenant: 'dir-5', clientId: 'cid-5' }]);
  });
});
