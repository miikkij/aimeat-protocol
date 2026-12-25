/**
 * @file src/storage/providers/postgres-kysely/methods/pat.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Personal Access Token domain for the Postgres+Kysely backend (PersonalAccessToken table).
 *   The raw token is never stored — only its SHA-256 hash. Translated 1:1 from the Prisma provider.
 * @version-history
 *   2026-12-25 — setPatScopesIf: one UPDATE of a live token, conditional on the scope list that was read.
 *   2026-12-13 — parentId is stored and read (migration 0162); listPats takes includeRevoked (security review M3).
 *   2026-10-25 — getPatById, revoked rows included (secaudit2026oct22, exchanged-pat-jwt-outlives-revoke).
 *   v1.1.0 -- 2026-09-06 -- Review item 5.2: listPats filters revoked tokens and orders newest
 *     first, as SQLite always has. The Access page listed every token ever revoked.
 *   v1.0.0 — 2026-07-15 — Phase 5: PAT on Postgres+Kysely.
 */
import type { Selectable } from 'kysely';
import type { PatRecord } from '../../../repositories/pat.repository.js';
import type { PersonalAccessToken } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { scopeListIs } from '../helpers.js';

const isoN = (d: Date | string | null | undefined): string | null => (d == null ? null : (d instanceof Date ? d.toISOString() : new Date(d).toISOString()));

function toPat(p: Selectable<PersonalAccessToken>): PatRecord {
  return {
    id: p.id, tokenHash: p.tokenHash, label: p.label, owner: p.owner, scopes: p.scopes ?? [],
    grantOwner: p.grantOwner, grantOperator: p.grantOperator, readOwnerData: p.readOwnerData, gaii: p.gaii,
    createdAt: isoN(p.createdAt) as string, expiresAt: isoN(p.expiresAt), lastUsedAt: isoN(p.lastUsedAt), revoked: p.revoked,
    parentId: p.parentId ?? null,
  };
}

export const patMethods = {
  async createPat(this: PostgresKyselyStorage, pat: PatRecord): Promise<void> {
    await this.db.insertInto('PersonalAccessToken').values({
      id: pat.id, tokenHash: pat.tokenHash, label: pat.label, owner: pat.owner, scopes: pat.scopes ?? [],
      grantOwner: pat.grantOwner, grantOperator: pat.grantOperator, readOwnerData: pat.readOwnerData, gaii: pat.gaii,
      createdAt: new Date(pat.createdAt), expiresAt: pat.expiresAt ? new Date(pat.expiresAt) : null,
      lastUsedAt: pat.lastUsedAt ? new Date(pat.lastUsedAt) : null, revoked: false,
      parentId: pat.parentId ?? null,
    }).execute();
  },
  async getPatByHash(this: PostgresKyselyStorage, tokenHash: string): Promise<PatRecord | null> {
    const p = await this.db.selectFrom('PersonalAccessToken').selectAll().where('tokenHash', '=', tokenHash).where('revoked', '=', false).executeTakeFirst();
    return p ? toPat(p) : null;
  },
  async getPatById(this: PostgresKyselyStorage, id: string): Promise<PatRecord | null> {
    const p = await this.db.selectFrom('PersonalAccessToken').selectAll().where('id', '=', id).executeTakeFirst();
    return p ? toPat(p) : null;
  },
  // REVOKED TOKENS WERE IN THE LIST, on the production backend only. SQLite has filtered them and
  // ordered newest-first since it was written; this had neither, so the Access page on a Postgres
  // node showed every token the account had ever revoked, indistinguishable from the live ones —
  // and a person looking for "what can reach my data right now" was reading a list that answered a
  // different question. Review item 5.2, 2026-09-06.
  async listPats(this: PostgresKyselyStorage, owner: string, opts?: { includeRevoked?: boolean }): Promise<PatRecord[]> {
    let q = this.db.selectFrom('PersonalAccessToken').selectAll().where('owner', '=', owner);
    if (!opts?.includeRevoked) q = q.where('revoked', '=', false);
    return (await q.orderBy('createdAt', 'desc').execute()).map(toPat);
  },
  async revokePat(this: PostgresKyselyStorage, id: string, owner: string): Promise<boolean> {
    const existing = await this.db.selectFrom('PersonalAccessToken').select('id').where('id', '=', id).where('owner', '=', owner).where('revoked', '=', false).executeTakeFirst();
    if (!existing) return false;
    await this.db.updateTable('PersonalAccessToken').set({ revoked: true }).where('id', '=', id).execute();
    return true;
  },
  async setPatScopesIf(this: PostgresKyselyStorage, id: string, expected: readonly string[], next: string[]): Promise<boolean> {
    const r = await this.db.updateTable('PersonalAccessToken').set({ scopes: next })
      .where('id', '=', id).where('revoked', '=', false).where(scopeListIs('scopes', expected)).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },
  async touchPat(this: PostgresKyselyStorage, id: string, usedAtIso: string): Promise<void> {
    await this.db.updateTable('PersonalAccessToken').set({ lastUsedAt: new Date(usedAtIso) }).where('id', '=', id).execute();
  },
};
