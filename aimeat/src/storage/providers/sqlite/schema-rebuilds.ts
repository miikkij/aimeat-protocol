/**
 * @file src/storage/providers/sqlite/schema-rebuilds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite migrations that ALTER TABLE cannot express, so they rebuild the table: re-keying
 *   push_subscriptions per device, and relaxing push_subscriptions.lastUsedAt, invitations.organismId
 *   and provider_clients.instance. Each rebuild is one transaction and is gated on PRAGMA table_info,
 *   so a fresh database pays nothing.
 * @structure
 *   - splitPushSubscriptionsPerDevice(db)
 *   - relaxPushLastUsedAt(db)
 *   - relaxInvitationsOrganismId(db)
 *   - relaxProviderClientsInstance(db)
 * @usage
 *   import { splitPushSubscriptionsPerDevice, relaxInvitationsOrganismId } from './schema-rebuilds.js';
 * @version-history
 *   v1.1.0 -- 2026-12-25 -- relaxProviderClientsInstance: moved from schema.ts into one transaction, and it
 *     takes back what a start that ended inside the earlier version left (security review portion 59).
 *   v1.0.0 -- 2026-09-06 -- Extracted from schema.ts (max-file-lines).
 */
import type Database from 'better-sqlite3';

/**
 * Re-key push_subscriptions from (ownerName) to (ownerName, endpoint) for databases created before
 * 2026-08-11.
 *
 * WHY. With ownerName as the primary key, registering a subscription replaced the one already there:
 * the owner's laptop went silent when their phone subscribed, and any principal holding a token for
 * the account could redirect the person's whole notification stream to a destination of its choosing
 * by subscribing once (audit H-8). SQLite cannot change a primary key with ALTER, so this is the
 * standard rebuild, gated on PRAGMA table_info so a fresh database (which already has the composite
 * key from schema-tables-1) pays nothing. Every existing row is carried over as it is, and there can
 * be no duplicate to collapse because ownerName was unique.
 */
export function splitPushSubscriptionsPerDevice(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info('push_subscriptions')").all() as Array<{ name: string; pk: number }>;
  if (!cols.length) return;                                   // table not created yet
  const endpoint = cols.find(c => c.name === 'endpoint');
  if (!endpoint || endpoint.pk > 0) return;                   // endpoint is already part of the key

  db.exec('PRAGMA foreign_keys=OFF');
  const tx = db.transaction(() => {
    db.exec(`
      CREATE TABLE push_subscriptions_new (
        ownerName      TEXT NOT NULL,
        endpoint       TEXT NOT NULL,
        keys           TEXT NOT NULL DEFAULT '{}',
        createdAt      TEXT NOT NULL,
        lastUsedAt     TEXT,
        PRIMARY KEY (ownerName, endpoint)
      );
      INSERT INTO push_subscriptions_new (ownerName, endpoint, keys, createdAt, lastUsedAt)
        SELECT ownerName, endpoint, keys, createdAt, lastUsedAt FROM push_subscriptions;
      DROP TABLE push_subscriptions;
      ALTER TABLE push_subscriptions_new RENAME TO push_subscriptions;
    `);
  });
  tx();
  db.exec('PRAGMA foreign_keys=ON');
}

/**
 * Drop the NOT NULL on push_subscriptions.lastUsedAt, so "this device has never accepted anything"
 * has somewhere to be said.
 *
 * The column was written by BOTH the subscribe upsert and a successful send, so a fresh timestamp
 * meant "registered just now" or "received something just now" with no way to tell which. A peer
 * operator read one as proof that Apple had taken a message it had refused (2026-09-15). It carries
 * delivery only now, and a device that has received nothing holds NULL.
 *
 * EXISTING VALUES ARE CARRIED OVER UNTOUCHED. An old row's timestamp is a registration time or a
 * delivery time and nothing here can tell which; clearing them would destroy the real delivery times
 * along with the ambiguous ones. Gated on PRAGMA table_info, so a fresh database pays nothing.
 * Mirrors Postgres migration 0074.
 */
export function relaxPushLastUsedAt(db: Database.Database): void {
  const cols = db.prepare("PRAGMA table_info('push_subscriptions')").all() as Array<{ name: string; notnull: number }>;
  if (!cols.length) return;                                   // table not created yet
  const lastUsed = cols.find(c => c.name === 'lastUsedAt');
  if (!lastUsed || lastUsed.notnull === 0) return;            // already nullable — nothing to do

  const carried = cols.map(c => c.name).join(', ');
  db.exec('PRAGMA foreign_keys=OFF');
  const tx = db.transaction(() => {
    db.exec(`
      CREATE TABLE push_subscriptions_new (
        ownerName      TEXT NOT NULL,
        endpoint       TEXT NOT NULL,
        keys           TEXT NOT NULL DEFAULT '{}',
        createdAt      TEXT NOT NULL,
        lastUsedAt     TEXT,
        -- Listed even though schema.ts adds it AFTER this runs: a database that has it already must
        -- not lose it here, and one that does not is unaffected by a nullable column nothing fills.
        appId          TEXT,
        PRIMARY KEY (ownerName, endpoint)
      );
      INSERT INTO push_subscriptions_new (${carried}) SELECT ${carried} FROM push_subscriptions;
      DROP TABLE push_subscriptions;
      ALTER TABLE push_subscriptions_new RENAME TO push_subscriptions;
    `);
  });
  tx();
  db.exec('PRAGMA foreign_keys=ON');
}

/**
 * Drop the NOT NULL on invitations.organismId for databases created before the node-level
 * registration invite joined this table (remake 4b).
 *
 * SQLite cannot relax a constraint with ALTER, so this is the standard table rebuild — and it is
 * gated on PRAGMA table_info so a fresh database, where the column is already nullable, pays
 * nothing. Rebuilding unconditionally on every boot would rewrite the table for no reason and
 * would be the kind of migration that silently loses a row the day one column is forgotten.
 */
export function relaxInvitationsOrganismId(db: Database.Database): void {
  const cols = db.prepare('PRAGMA table_info(invitations)').all() as Array<{ name: string; notnull: number }>;
  if (!cols.length) return;                                   // table not created yet
  const org = cols.find(c => c.name === 'organismId');
  if (!org || org.notnull === 0) return;                      // already nullable — nothing to do

  const names = cols.map(c => c.name);
  const carried = names.join(', ');
  db.exec('PRAGMA foreign_keys=OFF');
  const tx = db.transaction(() => {
    db.exec(`
      CREATE TABLE invitations_new (
        id               TEXT PRIMARY KEY,
        tokenHash        TEXT NOT NULL,
        organismId       TEXT,
        orgRole          TEXT NOT NULL DEFAULT 'member',
        type             TEXT NOT NULL DEFAULT 'link',
        workspaces       TEXT NOT NULL DEFAULT '[]',
        email            TEXT NOT NULL,
        emailHash        TEXT NOT NULL,
        invitedBy        TEXT NOT NULL,
        provisionedOwner TEXT,
        message          TEXT,
        status           TEXT NOT NULL DEFAULT 'pending',
        createdAt        TEXT NOT NULL,
        expiresAt        TEXT NOT NULL,
        acceptedAt       TEXT,
        acceptedBy       TEXT,
        returnUrl        TEXT,
        meta             TEXT
      );
      INSERT INTO invitations_new (${carried}) SELECT ${carried} FROM invitations;
      DROP TABLE invitations;
      ALTER TABLE invitations_new RENAME TO invitations;
      CREATE INDEX IF NOT EXISTS idx_invitations_tokenHash ON invitations(tokenHash);
      CREATE INDEX IF NOT EXISTS idx_invitations_organismId ON invitations(organismId);
      CREATE INDEX IF NOT EXISTS idx_invitations_emailHash ON invitations(emailHash);
      CREATE INDEX IF NOT EXISTS idx_invitations_expiresAt ON invitations(expiresAt);
    `);
  });
  tx();
  db.exec('PRAGMA foreign_keys=ON');
}

/**
 * Drop the NOT NULL on provider_clients.instance. It was right when every row was a registration at one
 * provider instance; a principal's own client for a provider with one fixed endpoint has no instance.
 *
 * Until 2026-12-25 the rebuild ran without a transaction, so a start that ended inside it left
 * provider_clients_new behind, and nothing else makes a table of that name. When the old table still
 * stands, the leftover is a copy of it: it is dropped and the rebuild runs. When the old table was gone,
 * the schema made an empty provider_clients and the leftover holds the only rows: they are moved in, and
 * a client registered for the same instance since then stays.
 */
export function relaxProviderClientsInstance(db: Database.Database): void {
  const columnsOf = (table: string) => db.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name: string; notnull: number }>;
  const strict = columnsOf('provider_clients').some(c => c.name === 'instance' && c.notnull === 1);
  const leftover = columnsOf('provider_clients_new').length > 0;
  if (!strict && !leftover) return;

  db.transaction(() => {
    if (!strict) {
      db.exec(`
        INSERT OR IGNORE INTO provider_clients (id, provider, instance, principal, clientId, clientSecret, registeredAt)
          SELECT id, provider, instance, principal, clientId, clientSecret, registeredAt FROM provider_clients_new;
        DROP TABLE provider_clients_new;
      `);
      return;
    }
    db.exec(`
      DROP TABLE IF EXISTS provider_clients_new;
      DROP INDEX IF EXISTS idx_provider_clients_key;
      DROP INDEX IF EXISTS idx_provider_clients_principal;
      CREATE TABLE provider_clients_new (
        id           TEXT PRIMARY KEY,
        provider     TEXT NOT NULL,
        instance     TEXT,
        principal    TEXT,
        clientId     TEXT NOT NULL,
        clientSecret TEXT NOT NULL,
        registeredAt TEXT NOT NULL
      );
      INSERT INTO provider_clients_new (id, provider, instance, principal, clientId, clientSecret, registeredAt)
        SELECT id, provider, instance, NULL, clientId, clientSecret, registeredAt FROM provider_clients;
      DROP TABLE provider_clients;
      ALTER TABLE provider_clients_new RENAME TO provider_clients;
    `);
  })();
}
