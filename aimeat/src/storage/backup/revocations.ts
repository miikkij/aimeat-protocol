/**
 * @file src/storage/backup/revocations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a restore keeps of the database it replaces: every right that ended since the backup
 *   was made. A backup holds its credentials as they were, so without this a token somebody revoked, a
 *   password somebody changed and an agent somebody removed would work again after a restore.
 *
 *   The signed tokens whose revocation has not expired yet are carried here, whoever they belong to. The
 *   rest is one list (ended-rights.ts) and one rule (ended-rights-apply.ts).
 *
 *   AN ERASED ACCOUNT comes first (erased-accounts.ts): an account that was erased after the backup goes in
 *   as a reserved name that opens nothing, before the rights are applied, so it is never the operator a
 *   restore keeps when no other is left.
 *
 *   ONLY WHAT THIS SERVER KNOWS. A backup restored on an empty machine has nothing later to read, and
 *   there the operator ends them again (docs/operations/backup-and-restore.md). The erased accounts are
 *   also on a list in the backup folder, which answers without the replaced database.
 * @structure KeepOptions · keepRevocationsPg · keepRevocationsSqlite
 * @usage
 *   const again = await keepRevocationsPg(client, { nodeId });   // before the tables are dropped
 *   await again();                                               // after the backup's rows are in
 *   await keepRevocationsSqlite(incomingPath, presentPath, { nodeId });
 * @version-history
 *   v2.3.0 — 2027-01-02 — An account erased after the backup stays erased (erased-accounts.ts).
 *   v2.2.0 — 2026-12-26 — KeepOptions.onLeft: what the restore leaves different (security review portion 61b).
 *   v2.1.0 — 2026-12-26 — KeepOptions.opens: a data key that the restore writes over.
 *   v2.0.0 — 2026-12-25 — Every ended right is kept, not only access tokens and personal access tokens.
 *   v1.0.0 — 2026-12-24 — Initial: a restore does not bring a revoked token back to use.
 */
import { existsSync } from 'node:fs';
import type pg from 'pg';
import Database from 'better-sqlite3';
import { applyPresentRights, readPresentRights, SAME_HISTORY, type PresentRights, type RestoreHistory } from './ended-rights-apply.js';
import type { Opens } from './ended-rights.js';
import { keepErased, NOTHING_ERASED, readErasures, type Erasures } from './erased-accounts.js';
import type { RestoreLeft } from './restore-left.js';
import { pgRights, sqliteRights, type RightsDb } from './rights-db.js';

export interface KeepOptions {
  /** The node both databases are of. */
  nodeId: string;
  /** What the two have in common. Without it the backup is one of the replaced database itself. */
  history?: RestoreHistory;
  /** Does a sealed value open with the data keys the server has after the restore. */
  opens?: Opens;
  /** Told what the restore leaves different. Not called when the present database could not be read. */
  onLeft?: (left: RestoreLeft | null) => void;
  /** When the account of this name, made at this moment (milliseconds), was erased, by the list in the backup folder. */
  erased?: (name: string, made: number) => number | null;
  /** Bring the accounts back that were erased after the backup (erased-accounts.ts). */
  bringBackErased?: boolean;
  /** Told how many accounts of the backup the next start erases again, and the names of those that came back. */
  onErased?: (accounts: number, broughtBack: string[]) => void;
}

const erasedAgain = async (db: RightsDb, opts: KeepOptions, erased: Erasures): Promise<void> => {
  const { again, broughtBack } = await keepErased(db, opts.nodeId, erased, {
    madeAt: (opts.history ?? SAME_HISTORY).madeAt, listed: opts.erased ?? (() => null), bringBack: opts.bringBackErased,
  });
  opts.onErased?.(again, broughtBack);
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Reads what the present database knows to be ended and answers the function that writes it after the restore's rows. */
export async function keepRevocationsPg(c: pg.ClientBase, opts: KeepOptions): Promise<() => Promise<void>> {
  const has = async (table: string) => (await c.query<{ t: string | null }>('SELECT to_regclass($1)::text AS t', [`"${table}"`])).rows[0].t !== null;
  const tokens = await has('RevokedToken')
    ? (await c.query<{ id: string; tokenHash: string; expiresAt: number }>('SELECT "id", "tokenHash", "expiresAt" FROM "RevokedToken" WHERE "expiresAt" >= $1', [nowSeconds()])).rows
    : [];
  const present = await readPresentRights(pgRights(c), opts.nodeId);
  const erased = await readErasures(pgRights(c), opts.nodeId);
  return async () => {
    if (tokens.length && await has('RevokedToken')) {
      await c.query('INSERT INTO "RevokedToken" ("id", "tokenHash", "expiresAt") SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT DO NOTHING',
        [tokens.map(t => t.id), tokens.map(t => t.tokenHash), tokens.map(t => t.expiresAt)]);
    }
    // The tables are new ones now, so their columns are asked for again.
    await erasedAgain(pgRights(c), opts, erased);
    opts.onLeft?.(await applyPresentRights(pgRights(c), opts.nodeId, present, opts.history ?? SAME_HISTORY, opts.opens));
  };
}

/** Writes what the database at `present` knows to be ended into the received one at `incoming`. */
export async function keepRevocationsSqlite(incoming: string, present: string, opts: KeepOptions): Promise<void> {
  const has = (db: Database.Database, table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  let tokens: Array<{ token_hash: string; expires_at: number }> = [];
  let rights: PresentRights | null = null;
  let erased = NOTHING_ERASED;
  if (existsSync(present)) try {
    const old = new Database(present, { readonly: true });
    try {
      if (has(old, 'revoked_tokens')) tokens = old.prepare('SELECT token_hash, expires_at FROM revoked_tokens WHERE expires_at >= ?').all(nowSeconds()) as typeof tokens;
      rights = await readPresentRights(sqliteRights(old), opts.nodeId);
      erased = await readErasures(sqliteRights(old), opts.nodeId);
    } finally { old.close(); }
  } catch (err) {
    // A damaged database is replaced because it cannot be read, its revocations included.
    if (!/^SQLITE_(NOTADB|CORRUPT)/.test(String((err as { code?: unknown }).code))) throw err;
  }
  const db = new Database(incoming);
  try {
    db.exec('BEGIN');
    if (tokens.length && has(db, 'revoked_tokens')) {
      const put = db.prepare('INSERT OR IGNORE INTO revoked_tokens (token_hash, expires_at) VALUES (?, ?)');
      for (const t of tokens) put.run(t.token_hash, t.expires_at);
    }
    await erasedAgain(sqliteRights(db), opts, erased);
    if (rights) opts.onLeft?.(await applyPresentRights(sqliteRights(db), opts.nodeId, rights, opts.history ?? SAME_HISTORY, opts.opens));
    db.exec('COMMIT');
    // The file is renamed into place next, so nothing of it may stay in a log beside it.
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    if (db.inTransaction) db.exec('ROLLBACK');
    db.close();
  }
}
