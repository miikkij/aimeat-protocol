/**
 * @file src/storage/providers/sqlite/methods/moderation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite methods for the domain of postgres-kysely/methods/moderation.ts (moderationMethods), so
 *   a fix in one provider finds its twin by file name. Bodies moved verbatim from the files named in the
 *   version history; bound to SqliteStorage via the prototype merge in ../index.ts.
 * @structure moderationMethods
 * @usage Object.assign(SqliteStorage.prototype, moderationMethods) in ../index.ts
 * @version-history
 *   2026-12-28 — A flag's reporterCouldRead, as Postgres migration 0209 (security review portion 85, A-9).
 *   2026-12-28 — listAppealsFiledBy, and an account erasure takes the appeals of an agent removed since
 *     (security review portion 85, A-3 and H-7).
 *   2026-12-28 — getAppealByFlagId answers the newest appeal: a later decision on the flag can be appealed too
 *     (security review portion 85, A-3).
 *   v1.2.0 — 2026-12-26 — listFlagsFiledBy and listFlagsOnContentOf; eraseModerationParty takes the flags on
 *     board posts, actions and apps too (security review portion 72, F-baa78e5a19).
 *   2026-12-25 — updateFlag and updateAppeal take `ifStatus`, asked in the same read (security review portion 61a, coherence C2).
 *   2026-12-25 — updateFlag and updateAppeal read the row they write with no await between them (security
 *     review portion 58, coherence C6).
 *   v1.1.0 — 2026-11-19 — eraseModerationParty: an account erasure removes the flags on the person's
 *     content with their appeals and the person's appeals, and renames their reviews.
 *   v1.0.0 — 2026-10-05 — createFlag, getFlag, getFlagsByTarget, getFlagByUser, getFlagSummary, updateFlag,
 *     listFlags, deserializeFlag moved here from governance.ts; createAppeal, getAppeal, getAppealByFlagId,
 *     listAppeals, updateAppeal, deserializeAppeal moved here from community.ts so the file mirrors
 *     postgres-kysely/methods/moderation.ts (secaudit 2026-10, M8).
 */
import type { FlagRecord, FlagSummary, AppealRecord } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { moderationTargets } from '../../../erased-logs.js';

/** The parameters of `theirs`: the identities of one account, by moderationTargets (../../../erased-logs.ts). */
function whoParams(identities: string[]): { exact: string; suffixes: string } {
  const { exact, suffixes } = moderationTargets(identities);
  return { exact: JSON.stringify(exact), suffixes: JSON.stringify(suffixes) };
}

/** Whether the identity in `expr` is one of the account's. */
const theirs = (expr: string): string =>
  `(${expr} IN (SELECT value FROM json_each(@exact))
    OR EXISTS (SELECT 1 FROM json_each(@suffixes) s WHERE substr(${expr}, -length(s.value)) = s.value))`;

/** `targetId` before the first `separator`, or all of it when it has none. */
const targetBefore = (separator: string): string =>
  `substr(targetId, 1, CASE instr(targetId, '${separator}') WHEN 0 THEN length(targetId) ELSE instr(targetId, '${separator}') - 1 END)`;

/** A flag's target is content of the account. `post(boardId, id)`, from the statement's WITH, is its board posts. */
const onContent = `(${theirs(targetBefore('::'))}
    OR ${theirs("COALESCE(contentOwner, '')")}
    OR (targetType = 'app' AND ${theirs(targetBefore('/'))})
    OR (targetType = 'board_post' AND (targetId IN (SELECT id FROM post) OR targetId IN (SELECT boardId || '::' || id FROM post)))
    OR (targetType = 'action' AND targetId IN (SELECT id FROM actions WHERE ${theirs('providerGaii')})
        AND targetId NOT IN (SELECT id FROM actions WHERE NOT ${theirs('providerGaii')})))`;

export const moderationMethods = {

  // ══════════════════════════════════════════════════════════
  // ── Flags (Moderation) ──
  // ══════════════════════════════════════════════════════════

  async createFlag(this: SqliteStorage, record: FlagRecord): Promise<FlagRecord> {
    this.db.prepare(
      `INSERT INTO flags (id, targetType, targetId, flaggedBy, reason, description, status, reviewedBy, reviewedAt, createdAt, contentOwner, reporterCouldRead)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.targetType, record.targetId, record.flaggedBy,
      record.reason, record.description ?? null, record.status,
      record.reviewedBy ?? null, record.reviewedAt ?? null, record.createdAt, record.contentOwner ?? null,
      record.reporterCouldRead === undefined ? null : Number(record.reporterCouldRead),
    );
    return record;
  },

  async getFlag(this: SqliteStorage, id: string): Promise<FlagRecord | null> {
    const row = this.db.prepare('SELECT * FROM flags WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeFlag(row) : null;
  },

  async getFlagsByTarget(this: SqliteStorage, targetType: string, targetId: string): Promise<FlagRecord[]> {
    const rows = this.db.prepare('SELECT * FROM flags WHERE targetType = ? AND targetId = ?').all(targetType, targetId) as Record<string, unknown>[];
    return rows.map(r => this.deserializeFlag(r));
  },

  async getFlagByUser(this: SqliteStorage, targetType: string, targetId: string, flaggedBy: string): Promise<FlagRecord | null> {
    const row = this.db.prepare('SELECT * FROM flags WHERE targetType = ? AND targetId = ? AND flaggedBy = ?').get(targetType, targetId, flaggedBy) as Record<string, unknown> | undefined;
    return row ? this.deserializeFlag(row) : null;
  },

  async getFlagSummary(this: SqliteStorage, targetType: string, targetId: string): Promise<FlagSummary | null> {
    const rows = this.db.prepare('SELECT * FROM flags WHERE targetType = ? AND targetId = ?').all(targetType, targetId) as Record<string, unknown>[];
    if (rows.length === 0) return null;

    const byReason: Record<string, number> = {};
    let latestFlag = '';
    for (const r of rows) {
      const reason = r.reason as string;
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      if ((r.createdAt as string) > latestFlag) latestFlag = r.createdAt as string;
    }

    return {
      targetType,
      targetId,
      totalFlags: rows.length,
      byReason,
      latestFlag,
    };
  },

  async updateFlag(this: SqliteStorage, id: string, updates: Partial<FlagRecord>, ifStatus?: FlagRecord['status']): Promise<FlagRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII). The
    // status condition is asked in that read, so it holds for the write.
    const row = this.db.prepare('SELECT * FROM flags WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row || (ifStatus !== undefined && row.status !== ifStatus)) return null;
    const updated = { ...this.deserializeFlag(row), ...updates };
    this.db.prepare(
      `UPDATE flags SET targetType = ?, targetId = ?, flaggedBy = ?, reason = ?,
       description = ?, status = ?, reviewedBy = ?, reviewedAt = ?, reviewNote = ?, reviewedAs = ?, contentOwner = ?, createdAt = ? WHERE id = ?`
    ).run(
      updated.targetType, updated.targetId, updated.flaggedBy, updated.reason,
      updated.description ?? null, updated.status,
      updated.reviewedBy ?? null, updated.reviewedAt ?? null, updated.reviewNote ?? null, updated.reviewedAs ?? null, updated.contentOwner ?? null, updated.createdAt, id,
    );
    return updated;
  },

  async listFlags(this: SqliteStorage, opts?: { status?: string; targetType?: string; page?: number; perPage?: number }): Promise<FlagRecord[]> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    let sql = 'SELECT * FROM flags WHERE 1=1';
    const params: unknown[] = [];

    if (opts?.status) { sql += ' AND status = ?'; params.push(opts.status); }
    if (opts?.targetType) { sql += ' AND targetType = ?'; params.push(opts.targetType); }

    sql += ' ORDER BY createdAt DESC';
    sql += ' LIMIT ? OFFSET ?';
    params.push(perPage, (page - 1) * perPage);

    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeFlag(r));
  },

  async listActionedTargets(this: SqliteStorage, opts: { limit: number }): Promise<Array<Pick<FlagRecord, 'targetType' | 'targetId'>>> {
    return this.db.prepare(`SELECT DISTINCT targetType, targetId FROM flags WHERE status = 'actioned' ORDER BY targetType, targetId LIMIT ?`)
      .all(Math.max(0, Math.floor(opts.limit))) as Array<Pick<FlagRecord, 'targetType' | 'targetId'>>;
  },

  async listFlagsFiledBy(this: SqliteStorage, identities: string[]): Promise<FlagRecord[]> {
    const rows = this.db.prepare(`SELECT * FROM flags WHERE ${theirs('flaggedBy')} ORDER BY createdAt DESC`)
      .all(whoParams(identities)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeFlag(r));
  },

  async listFlagsOnContentOf(this: SqliteStorage, identities: string[]): Promise<FlagRecord[]> {
    const rows = this.db.prepare(
      `WITH post(boardId, id) AS (SELECT boardId, id FROM board_posts WHERE ${theirs('authorGaii')})
       SELECT * FROM flags WHERE ${onContent}
          OR (targetType = 'ai_provenance' AND targetId IN (SELECT id FROM ai_provenance WHERE ${theirs('ownerGhii')}))
       ORDER BY createdAt DESC`,
    ).all(whoParams(identities)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeFlag(r));
  },

  deserializeFlag(this: SqliteStorage, row: Record<string, unknown>): FlagRecord {
    const record: FlagRecord = {
      id: row.id as string,
      targetType: row.targetType as FlagRecord['targetType'],
      targetId: row.targetId as string,
      flaggedBy: row.flaggedBy as string,
      reason: row.reason as FlagRecord['reason'],
      status: row.status as FlagRecord['status'],
      createdAt: row.createdAt as string,
    };
    if (row.description) record.description = row.description as string;
    if (row.reviewedBy) record.reviewedBy = row.reviewedBy as string;
    if (row.reviewedAt) record.reviewedAt = row.reviewedAt as string;
    if (row.reviewNote) record.reviewNote = row.reviewNote as string;
    if (row.contentOwner) record.contentOwner = row.contentOwner as string;
    if (row.reporterCouldRead != null) record.reporterCouldRead = row.reporterCouldRead === 1;
    if (row.reviewedAs) record.reviewedAs = row.reviewedAs as FlagRecord['reviewedAs'];
    return record;
  },

  // ══════════════════════════════════════════════════════════
  // ── Appeals ──
  // ══════════════════════════════════════════════════════════

  async createAppeal(this: SqliteStorage, record: AppealRecord): Promise<AppealRecord> {
    this.db.prepare(
      `INSERT INTO appeals (id, flagId, appealedBy, reason, status, reviewedBy, reviewNote, createdAt, reviewedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.flagId, record.appealedBy, record.reason,
      record.status, record.reviewedBy ?? null,
      record.reviewNote ?? null, record.createdAt, record.reviewedAt ?? null,
    );
    return record;
  },

  async getAppeal(this: SqliteStorage, id: string): Promise<AppealRecord | null> {
    const row = this.db.prepare('SELECT * FROM appeals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.deserializeAppeal(row) : null;
  },

  async getAppealByFlagId(this: SqliteStorage, flagId: string): Promise<AppealRecord | null> {
    const row = this.db.prepare('SELECT * FROM appeals WHERE flagId = ? ORDER BY createdAt DESC, rowid DESC LIMIT 1').get(flagId) as Record<string, unknown> | undefined;
    return row ? this.deserializeAppeal(row) : null;
  },

  async listAppeals(this: SqliteStorage, opts?: { status?: string; page?: number; perPage?: number }): Promise<AppealRecord[]> {
    const page = opts?.page ?? 1;
    const perPage = opts?.perPage ?? 20;
    let sql = 'SELECT * FROM appeals WHERE 1=1';
    const params: unknown[] = [];

    if (opts?.status) { sql += ' AND status = ?'; params.push(opts.status); }

    sql += ' ORDER BY createdAt DESC LIMIT ? OFFSET ?';
    params.push(perPage, (page - 1) * perPage);

    const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAppeal(r));
  },

  async listAppealsFiledBy(this: SqliteStorage, identities: string[]): Promise<AppealRecord[]> {
    const rows = this.db.prepare(`SELECT * FROM appeals WHERE ${theirs('appealedBy')} ORDER BY createdAt DESC, id`)
      .all(whoParams(identities)) as Record<string, unknown>[];
    return rows.map(r => this.deserializeAppeal(r));
  },

  async updateAppeal(this: SqliteStorage, id: string, updates: Partial<AppealRecord>, ifStatus?: AppealRecord['status']): Promise<AppealRecord | null> {
    // Read and written with no await between them: every column is written (see updateGHII), and the
    // status condition is asked in that read.
    const row = this.db.prepare('SELECT * FROM appeals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row || (ifStatus !== undefined && row.status !== ifStatus)) return null;
    const existing = this.deserializeAppeal(row);
    const updated = { ...existing, ...updates, id: existing.id };
    this.db.prepare(
      `UPDATE appeals SET flagId = ?, appealedBy = ?, reason = ?, status = ?,
       reviewedBy = ?, reviewNote = ?, createdAt = ?, reviewedAt = ? WHERE id = ?`
    ).run(
      updated.flagId, updated.appealedBy, updated.reason, updated.status,
      updated.reviewedBy ?? null, updated.reviewNote ?? null,
      updated.createdAt, updated.reviewedAt ?? null, id,
    );
    return updated;
  },

  deserializeAppeal(this: SqliteStorage, row: Record<string, unknown>): AppealRecord {
    const record: AppealRecord = {
      id: row.id as string,
      flagId: row.flagId as string,
      appealedBy: row.appealedBy as string,
      reason: row.reason as string,
      status: row.status as AppealRecord['status'],
      createdAt: row.createdAt as string,
    };
    if (row.reviewedBy) record.reviewedBy = row.reviewedBy as string;
    if (row.reviewNote) record.reviewNote = row.reviewNote as string;
    if (row.reviewedAt) record.reviewedAt = row.reviewedAt as string;
    return record;
  },

  // An account erasure (../../../erased-logs.ts says what each step is for). The twin is
  // postgres-kysely/methods/moderation.ts eraseModerationParty.
  async eraseModerationParty(this: SqliteStorage, identities: string[], pseudonym: string): Promise<{ flagsRemoved: number; appealsRemoved: number; reviewsRenamed: number }> {
    let flagsRemoved = 0, appealsRemoved = 0, reviewsRenamed = 0;
    // Read before the cascade deletes the posts and the actions the targets name. The posts are the ones
    // it takes: the person's, every post of a board they own, and the replies under any of them.
    const gone = this.db.prepare(
      `WITH RECURSIVE post(boardId, id) AS (
         SELECT boardId, id FROM board_posts WHERE ${theirs('authorGaii')}
            OR boardId IN (SELECT id FROM boards WHERE ${theirs('ownerGaii')})
         UNION SELECT p.boardId, p.id FROM board_posts p JOIN post t ON p.boardId = t.boardId AND p.replyTo = t.id)
       SELECT id FROM flags WHERE ${onContent}`,
    ).all(whoParams(identities)) as Array<{ id: string }>;
    for (const { id: flagId } of gone) {
      appealsRemoved += this.db.prepare('DELETE FROM appeals WHERE flagId = ?').run(flagId).changes;
      flagsRemoved += this.db.prepare('DELETE FROM flags WHERE id = ?').run(flagId).changes;
    }
    appealsRemoved += this.db.prepare(`DELETE FROM appeals WHERE ${theirs('appealedBy')}`).run(whoParams(identities)).changes;
    for (const id of identities) {
      reviewsRenamed += this.db.prepare('UPDATE appeals SET reviewedBy = ? WHERE reviewedBy = ?').run(pseudonym, id).changes;
      reviewsRenamed += this.db.prepare('UPDATE flags SET reviewedBy = ? WHERE reviewedBy = ?').run(pseudonym, id).changes;
    }
    return { flagsRemoved, appealsRemoved, reviewsRenamed };
  },
};
