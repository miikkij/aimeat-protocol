/**
 * @file src/storage/providers/postgres-kysely/methods/moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moderation domain for the Postgres+Kysely backend: content flags, appeals, and profile
 *   matches. Translated 1:1 from the Prisma implementation (providers/mongodb/methods/governance.ts)
 *   against the same tables. Covers flag CRUD + per-target summary aggregation, the appeal ledger, and
 *   the match lifecycle (create/get/list/update + expiry cleanup + per-profile cleanup).
 * @version-history
 *   2026-12-28 — A flag's reporterCouldRead (migration 0209; security review portion 85, A-9).
 *   2026-12-28 — listAppealsFiledBy, and an account erasure takes the appeals of an agent removed since
 *     (security review portion 85, A-3 and H-7).
 *   2026-12-28 — updateFlag writes `targetId`, as SQLite does: the reports about an app follow it to its new
 *     owner (security review portion 85, D-3).
 *   2026-12-28 — getAppealByFlagId answers the newest appeal: a later decision on the flag can be appealed too
 *     (security review portion 85, A-3).
 *   2026-12-27 — A flag's reviewNote (migration 0207), and listActionedTargets (consumer accounts phase 5).
 *   v1.2.0 — 2026-12-26 — listFlagsFiledBy and listFlagsOnContentOf; eraseModerationParty takes the flags on
 *     board posts, actions and apps too (security review portion 72, F-baa78e5a19).
 *   2026-12-25 — updateFlag and updateAppeal take `ifStatus`, a condition in the UPDATE (security review portion 61a, coherence C2).
 *   v1.1.0 — 2026-11-19 — eraseModerationParty: an account erasure removes the flags on the person's
 *     content with their appeals and the person's appeals, and renames their reviews.
 *   v1.0.0 — 2026-07-15 — Phase 5: moderation (flags/appeals/matches) on Postgres+Kysely.
 */
import { sql, type RawBuilder, type Selectable } from 'kysely';
import { moderationTargets } from '../../../erased-logs.js';
import type { AppealRecord, FlagRecord, FlagSummary } from '../../../interface.js';
import type { Appeal, Flag } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoU = (t: Date | string | null | undefined): string | undefined => (t == null ? undefined : iso(t));

function toFlag(r: Selectable<Flag>): FlagRecord {
  return {
    id: r.id, targetType: r.targetType as FlagRecord['targetType'], targetId: r.targetId, flaggedBy: r.flaggedBy,
    reason: r.reason as FlagRecord['reason'], description: r.description ?? undefined, status: r.status as FlagRecord['status'],
    reviewedBy: r.reviewedBy ?? undefined, reviewedAt: isoU(r.reviewedAt), createdAt: iso(r.createdAt),
    ...(r.reviewNote ? { reviewNote: r.reviewNote } : {}), ...(r.reviewedAs ? { reviewedAs: r.reviewedAs as FlagRecord['reviewedAs'] } : {}),
    ...(r.contentOwner ? { contentOwner: r.contentOwner } : {}),
    ...(r.reporterCouldRead == null ? {} : { reporterCouldRead: r.reporterCouldRead }),
  };
}
function toAppeal(r: Selectable<Appeal>): AppealRecord {
  return {
    id: r.id, flagId: r.flagId, appealedBy: r.appealedBy, reason: r.reason, status: r.status as AppealRecord['status'],
    reviewedBy: r.reviewedBy ?? undefined, reviewNote: r.reviewNote ?? undefined, createdAt: iso(r.createdAt), reviewedAt: isoU(r.reviewedAt),
  };
}

/** Whether the identity in an expression is one of the account's, by moderationTargets (../../../erased-logs.ts). */
function theirsOf(identities: string[]): (expr: RawBuilder<unknown>) => RawBuilder<boolean> {
  const { exact, suffixes } = moderationTargets(identities);
  return expr => sql<boolean>`(${expr} = ANY(${exact}::text[])
    OR EXISTS (SELECT 1 FROM unnest(${suffixes}::text[]) AS s(v) WHERE right(${expr}, char_length(s.v)) = s.v))`;
}

/** A flag's target is content of the account. `post("boardId", "postId")`, from the statement's WITH, is its board posts. */
function onContent(theirs: (expr: RawBuilder<unknown>) => RawBuilder<boolean>): RawBuilder<boolean> {
  return sql<boolean>`(${theirs(sql`split_part("targetId", '::', 1)`)}
    OR ${theirs(sql`COALESCE("contentOwner", '')`)}
    OR ("targetType" = 'app' AND ${theirs(sql`split_part("targetId", '/', 1)`)})
    OR ("targetType" = 'board_post' AND ("targetId" IN (SELECT "postId" FROM post) OR "targetId" IN (SELECT "boardId" || '::' || "postId" FROM post)))
    OR ("targetType" = 'action' AND "targetId" IN (SELECT "actionId" FROM "Action" WHERE ${theirs(sql`"providerGaii"`)})
        AND "targetId" NOT IN (SELECT "actionId" FROM "Action" WHERE NOT ${theirs(sql`"providerGaii"`)})))`;
}

export const moderationMethods = {
  // ── Flags ──
  async createFlag(this: PostgresKyselyStorage, r: FlagRecord): Promise<FlagRecord> {
    await this.db.insertInto('Flag').values({
      id: r.id, targetType: r.targetType, targetId: r.targetId, flaggedBy: r.flaggedBy, reason: r.reason,
      description: r.description ?? null, status: r.status, contentOwner: r.contentOwner ?? null, createdAt: new Date(r.createdAt),
      reporterCouldRead: r.reporterCouldRead ?? null,
    }).execute();
    return r;
  },
  async getFlag(this: PostgresKyselyStorage, id: string): Promise<FlagRecord | null> {
    const r = await this.db.selectFrom('Flag').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toFlag(r) : null;
  },
  async getFlagsByTarget(this: PostgresKyselyStorage, targetType: string, targetId: string): Promise<FlagRecord[]> {
    const rows = await this.db.selectFrom('Flag').selectAll().where('targetType', '=', targetType).where('targetId', '=', targetId).execute();
    return rows.map(toFlag);
  },
  async getFlagByUser(this: PostgresKyselyStorage, targetType: string, targetId: string, flaggedBy: string): Promise<FlagRecord | null> {
    const r = await this.db.selectFrom('Flag').selectAll().where('targetType', '=', targetType).where('targetId', '=', targetId).where('flaggedBy', '=', flaggedBy).executeTakeFirst();
    return r ? toFlag(r) : null;
  },
  async getFlagSummary(this: PostgresKyselyStorage, targetType: string, targetId: string): Promise<FlagSummary | null> {
    const matching = await this.db.selectFrom('Flag').selectAll().where('targetType', '=', targetType).where('targetId', '=', targetId).execute();
    if (matching.length === 0) return null;
    const byReason: Record<string, number> = {};
    let latestFlag = '';
    for (const f of matching) {
      byReason[f.reason] = (byReason[f.reason] ?? 0) + 1;
      const ts = iso(f.createdAt);
      if (ts > latestFlag) latestFlag = ts;
    }
    return { targetType, targetId, totalFlags: matching.length, byReason, latestFlag };
  },
  async updateFlag(this: PostgresKyselyStorage, id: string, updates: Partial<FlagRecord>, ifStatus?: FlagRecord['status']): Promise<FlagRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.targetId) data.targetId = updates.targetId;
    if (updates.status) data.status = updates.status;
    if (updates.reviewedBy) data.reviewedBy = updates.reviewedBy;
    if (updates.reviewedAt) data.reviewedAt = new Date(updates.reviewedAt);
    // Written also when it is empty: a decision without a reason does not keep the reason of the one before.
    if ('reviewNote' in updates) data.reviewNote = updates.reviewNote ?? null;
    if (updates.reviewedAs) data.reviewedAs = updates.reviewedAs;
    if (updates.contentOwner) data.contentOwner = updates.contentOwner;
    if (Object.keys(data).length === 0) return this.getFlag(id);
    let q = this.db.updateTable('Flag').set(data as never).where('id', '=', id);
    if (ifStatus !== undefined) q = q.where('status', '=', ifStatus);
    const rows = await q.returningAll().execute();
    return rows[0] ? toFlag(rows[0]) : null;
  },
  async listFlags(this: PostgresKyselyStorage, opts?: { status?: string; targetType?: string; page?: number; perPage?: number }): Promise<FlagRecord[]> {
    const page = opts?.page ?? 1, perPage = opts?.perPage ?? 20;
    let q = this.db.selectFrom('Flag').selectAll();
    if (opts?.status) q = q.where('status', '=', opts.status);
    if (opts?.targetType) q = q.where('targetType', '=', opts.targetType);
    const rows = await q.orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    return rows.map(toFlag);
  },
  async listActionedTargets(this: PostgresKyselyStorage, opts: { limit: number }): Promise<Array<Pick<FlagRecord, 'targetType' | 'targetId'>>> {
    const rows = await this.db.selectFrom('Flag').select(['targetType', 'targetId']).distinct().where('status', '=', 'actioned')
      .orderBy('targetType').orderBy('targetId').limit(Math.max(0, Math.floor(opts.limit))).execute();
    return rows.map(r => ({ targetType: r.targetType as FlagRecord['targetType'], targetId: r.targetId }));
  },
  async listFlagsFiledBy(this: PostgresKyselyStorage, identities: string[]): Promise<FlagRecord[]> {
    const rows = await this.db.selectFrom('Flag').selectAll().where(theirsOf(identities)(sql`"flaggedBy"`)).orderBy('createdAt', 'desc').execute();
    return rows.map(toFlag);
  },
  async listFlagsOnContentOf(this: PostgresKyselyStorage, identities: string[]): Promise<FlagRecord[]> {
    const theirs = theirsOf(identities);
    const { rows } = await sql<Selectable<Flag>>`
      WITH post("boardId", "postId") AS (SELECT "boardId", "postId" FROM "BoardPost" WHERE ${theirs(sql`"authorGaii"`)})
      SELECT * FROM "Flag" WHERE ${onContent(theirs)}
         OR ("targetType" = 'ai_provenance' AND "targetId" IN (SELECT "id" FROM "AiProvenance" WHERE ${theirs(sql`"ownerGhii"`)}))
       ORDER BY "createdAt" DESC`.execute(this.db);
    return rows.map(toFlag);
  },

  // ── Appeals ──
  async createAppeal(this: PostgresKyselyStorage, r: AppealRecord): Promise<AppealRecord> {
    await this.db.insertInto('Appeal').values({
      id: r.id, flagId: r.flagId, appealedBy: r.appealedBy, reason: r.reason, status: r.status, createdAt: new Date(r.createdAt),
    }).execute();
    return r;
  },
  async getAppeal(this: PostgresKyselyStorage, id: string): Promise<AppealRecord | null> {
    const r = await this.db.selectFrom('Appeal').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toAppeal(r) : null;
  },
  async getAppealByFlagId(this: PostgresKyselyStorage, flagId: string): Promise<AppealRecord | null> {
    const r = await this.db.selectFrom('Appeal').selectAll().where('flagId', '=', flagId).orderBy('createdAt', 'desc').limit(1).executeTakeFirst();
    return r ? toAppeal(r) : null;
  },
  async listAppeals(this: PostgresKyselyStorage, opts?: { status?: string; page?: number; perPage?: number }): Promise<AppealRecord[]> {
    const page = opts?.page ?? 1, perPage = opts?.perPage ?? 20;
    let q = this.db.selectFrom('Appeal').selectAll();
    if (opts?.status) q = q.where('status', '=', opts.status);
    const rows = await q.orderBy('createdAt', 'desc').limit(perPage).offset((page - 1) * perPage).execute();
    return rows.map(toAppeal);
  },
  async listAppealsFiledBy(this: PostgresKyselyStorage, identities: string[]): Promise<AppealRecord[]> {
    const rows = await this.db.selectFrom('Appeal').selectAll().where(theirsOf(identities)(sql`"appealedBy"`)).orderBy('createdAt', 'desc').orderBy('id').execute();
    return rows.map(toAppeal);
  },
  async updateAppeal(this: PostgresKyselyStorage, id: string, updates: Partial<AppealRecord>, ifStatus?: AppealRecord['status']): Promise<AppealRecord | null> {
    const data: Record<string, unknown> = {};
    if (updates.status) data.status = updates.status;
    if (updates.reviewedBy) data.reviewedBy = updates.reviewedBy;
    if (updates.reviewNote) data.reviewNote = updates.reviewNote;
    if (updates.reviewedAt) data.reviewedAt = new Date(updates.reviewedAt);
    if (Object.keys(data).length === 0) return this.getAppeal(id);
    let q = this.db.updateTable('Appeal').set(data as never).where('id', '=', id);
    if (ifStatus !== undefined) q = q.where('status', '=', ifStatus);
    const rows = await q.returningAll().execute();
    return rows[0] ? toAppeal(rows[0]) : null;
  },

  // An account erasure (../../../erased-logs.ts says what each step is for). The twin is
  // sqlite/methods/moderation.ts eraseModerationParty.
  async eraseModerationParty(this: PostgresKyselyStorage, identities: string[], pseudonym: string): Promise<{ flagsRemoved: number; appealsRemoved: number; reviewsRenamed: number }> {
    let flagsRemoved = 0, appealsRemoved = 0, reviewsRenamed = 0;
    // Read before the cascade deletes the posts and the actions the targets name. The posts are the ones
    // it takes: the person's, every post of a board they own, and the replies under any of them.
    const theirs = theirsOf(identities);
    const { rows: gone } = await sql<{ id: string }>`
      WITH RECURSIVE post("boardId", "postId") AS (
        SELECT "boardId", "postId" FROM "BoardPost" WHERE ${theirs(sql`"authorGaii"`)}
           OR "boardId" IN (SELECT "boardId" FROM "Board" WHERE ${theirs(sql`"ownerGaii"`)})
        UNION SELECT p."boardId", p."postId" FROM "BoardPost" p JOIN post t ON p."boardId" = t."boardId" AND p."replyTo" = t."postId")
      SELECT "id" FROM "Flag" WHERE ${onContent(theirs)}`.execute(this.db);
    if (gone.length) {
      const ids = gone.map(r => r.id);
      appealsRemoved += Number((await this.db.deleteFrom('Appeal').where('flagId', 'in', ids).executeTakeFirst()).numDeletedRows ?? 0);
      flagsRemoved += Number((await this.db.deleteFrom('Flag').where('id', 'in', ids).executeTakeFirst()).numDeletedRows ?? 0);
    }
    if (identities.length) {
      appealsRemoved += Number((await this.db.deleteFrom('Appeal').where(theirs(sql`"appealedBy"`)).executeTakeFirst()).numDeletedRows ?? 0);
      reviewsRenamed += Number((await this.db.updateTable('Appeal').set({ reviewedBy: pseudonym }).where('reviewedBy', 'in', identities).executeTakeFirst()).numUpdatedRows ?? 0);
      reviewsRenamed += Number((await this.db.updateTable('Flag').set({ reviewedBy: pseudonym }).where('reviewedBy', 'in', identities).executeTakeFirst()).numUpdatedRows ?? 0);
    }
    return { flagsRemoved, appealsRemoved, reviewsRenamed };
  },
};
