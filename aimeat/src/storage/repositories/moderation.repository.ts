/**
 * @file src/storage/repositories/moderation.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface segment for moderation — the CRUD contract each backend implements
 *   for content flags and appeals.
 *
 * @structure
 *   - ModerationRepository: interface grouping flag ops (createFlag/getFlagSummary/listFlags/...),
 *     appeal ops (createAppeal/getAppealByFlagId/...)
 *
 * @version-history
 *   2026-12-28 — getAppealByFlagId answers the newest appeal (security review portion 85, A-3).
 *   2026-12-28 — listAppealsFiledBy: every appeal of one account, for the data export (portion 85, A-3 and H-7).
 *   2026-12-27 — listActionedTargets (services/moderation/withheld.ts).
 *   v1.3.0 — 2026-12-26 — listFlagsFiledBy and listFlagsOnContentOf: every flag of one account, for the
 *     data export (security review portion 72, F-baa78e5a19).
 *   v1.2.0 — 2026-12-25 — updateFlag and updateAppeal take `ifStatus`: a decision written only on the
 *     status it read (security review portion 61a, coherence C2).
 *   v1.1.0 — 2026-11-19 — eraseModerationParty: what an account erasure does to flags and appeals.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { FlagRecord, FlagSummary, AppealRecord } from '../interface.js';

export interface ModerationRepository {
  createFlag(record: FlagRecord): Promise<FlagRecord>;
  getFlag(id: string): Promise<FlagRecord | null>;
  getFlagsByTarget(targetType: string, targetId: string): Promise<FlagRecord[]>;
  getFlagByUser(targetType: string, targetId: string, flaggedBy: string): Promise<FlagRecord | null>;
  getFlagSummary(targetType: string, targetId: string): Promise<FlagSummary | null>;
  /**
   * A partial update. With `ifStatus`, made only while the flag has that status, in one statement: of
   * two decisions at once on the status both read, one changes the row, and the other gets null.
   */
  updateFlag(id: string, updates: Partial<FlagRecord>, ifStatus?: FlagRecord['status']): Promise<FlagRecord | null>;
  listFlags(opts?: { status?: string; targetType?: string; page?: number; perPage?: number }): Promise<FlagRecord[]>;
  /** Every target with at least one flag a moderator actioned, each once. */
  listActionedTargets(opts: { limit: number }): Promise<Array<Pick<FlagRecord, 'targetType' | 'targetId'>>>;
  /** Every flag these identities, or an agent or outside app of the person among them, filed. Newest first, no page. */
  listFlagsFiledBy(identities: string[]): Promise<FlagRecord[]>;
  /**
   * Every flag on the content of the person these identities name (storage/erased-logs.ts): their memory
   * records, board posts, actions, apps and AI statements, their agents and themself. Newest first, no page.
   */
  listFlagsOnContentOf(identities: string[]): Promise<FlagRecord[]>;
  createAppeal(record: AppealRecord): Promise<AppealRecord>;
  getAppeal(id: string): Promise<AppealRecord | null>;
  /** The newest appeal of a flag. A flag has one for each decision on it that its owner appealed. */
  getAppealByFlagId(flagId: string): Promise<AppealRecord | null>;
  listAppeals(opts?: { status?: string; page?: number; perPage?: number }): Promise<AppealRecord[]>;
  /** Every appeal these identities, or an agent or outside app of the person among them, made. Newest first, no page. */
  listAppealsFiledBy(identities: string[]): Promise<AppealRecord[]>;
  /** A partial update; with `ifStatus` only while the appeal has that status, as updateFlag. */
  updateAppeal(id: string, updates: Partial<AppealRecord>, ifStatus?: AppealRecord['status']): Promise<AppealRecord | null>;
  /**
   * An account erasure (storage/erased-logs.ts): the flags on the person's own content go with their
   * appeals, the person's own appeals go, and a review the person made names `pseudonym`.
   */
  eraseModerationParty(identities: string[], pseudonym: string): Promise<{ flagsRemoved: number; appealsRemoved: number; reviewsRenamed: number }>;
}
