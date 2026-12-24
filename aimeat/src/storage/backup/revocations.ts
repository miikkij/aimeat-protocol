/**
 * @file src/storage/backup/revocations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The revocations a restore keeps. A backup holds its access tokens as they were, so a
 *   token somebody revoked after the backup was made would work again after a restore. What the
 *   replaced database knew to be revoked stays revoked: the personal access tokens by their id, and the
 *   signed tokens whose revocation has not expired yet.
 *
 *   ONLY WHAT THIS SERVER KNOWS. A backup restored on an empty machine has no later revocation to read,
 *   and there the operator revokes them again (docs/operations/backup-and-restore.md).
 * @structure keepRevocationsPg · keepRevocationsSqlite
 * @usage
 *   const again = await keepRevocationsPg(client);   // before the tables are dropped
 *   await again();                                   // after the backup's rows are in
 *   keepRevocationsSqlite(incomingPath, presentPath);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: a restore does not bring a revoked token back to use.
 */
import { existsSync } from 'node:fs';
import type pg from 'pg';
import Database from 'better-sqlite3';

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Reads the present revocations and answers the function that writes them after the restore's rows. */
export async function keepRevocationsPg(c: pg.ClientBase): Promise<() => Promise<void>> {
  const has = async (table: string) => (await c.query<{ t: string | null }>('SELECT to_regclass($1)::text AS t', [`"${table}"`])).rows[0].t !== null;
  const tokens = await has('RevokedToken')
    ? (await c.query<{ id: string; tokenHash: string; expiresAt: number }>('SELECT "id", "tokenHash", "expiresAt" FROM "RevokedToken" WHERE "expiresAt" >= $1', [nowSeconds()])).rows
    : [];
  const pats = await has('PersonalAccessToken')
    ? (await c.query<{ id: string }>('SELECT "id" FROM "PersonalAccessToken" WHERE "revoked"')).rows.map(r => r.id)
    : [];
  return async () => {
    if (tokens.length && await has('RevokedToken')) {
      await c.query('INSERT INTO "RevokedToken" ("id", "tokenHash", "expiresAt") SELECT * FROM unnest($1::text[], $2::text[], $3::int[]) ON CONFLICT DO NOTHING',
        [tokens.map(t => t.id), tokens.map(t => t.tokenHash), tokens.map(t => t.expiresAt)]);
    }
    if (pats.length && await has('PersonalAccessToken')) {
      await c.query('UPDATE "PersonalAccessToken" SET "revoked" = true WHERE "id" = ANY($1::text[]) AND NOT "revoked"', [pats]);
    }
  };
}

/** Writes the revocations of the database at `present` into the received one at `incoming`. */
export function keepRevocationsSqlite(incoming: string, present: string): void {
  if (!existsSync(present)) return;
  const has = (db: Database.Database, table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined;
  let tokens: Array<{ token_hash: string; expires_at: number }> = [];
  let pats: Array<{ id: string }> = [];
  try {
    const old = new Database(present, { readonly: true });
    try {
      if (has(old, 'revoked_tokens')) tokens = old.prepare('SELECT token_hash, expires_at FROM revoked_tokens WHERE expires_at >= ?').all(nowSeconds()) as typeof tokens;
      if (has(old, 'personal_access_tokens')) pats = old.prepare('SELECT id FROM personal_access_tokens WHERE revoked = 1').all() as typeof pats;
    } finally { old.close(); }
  } catch (err) {
    // A damaged database is replaced because it cannot be read, its revocations included.
    if (!/^SQLITE_(NOTADB|CORRUPT)/.test(String((err as { code?: unknown }).code))) throw err;
  }
  if (!tokens.length && !pats.length) return;
  const db = new Database(incoming);
  try {
    db.transaction(() => {
      if (has(db, 'revoked_tokens')) {
        const put = db.prepare('INSERT OR IGNORE INTO revoked_tokens (token_hash, expires_at) VALUES (?, ?)');
        for (const t of tokens) put.run(t.token_hash, t.expires_at);
      }
      if (has(db, 'personal_access_tokens')) {
        const revoke = db.prepare('UPDATE personal_access_tokens SET revoked = 1 WHERE id = ? AND revoked = 0');
        for (const p of pats) revoke.run(p.id);
      }
    })();
    // The file is renamed into place next, so nothing of it may stay in a log beside it.
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally { db.close(); }
}
