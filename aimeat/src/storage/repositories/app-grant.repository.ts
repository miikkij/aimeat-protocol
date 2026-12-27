/**
 * @file app-grant.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Repository interface for app grants (app_grants). A grant is a
 *              long-lived authorization issued to an in-page app so it can mint
 *              agent tokens that resolve to the granting owner's GHII. The
 *              refresh token hash is rotated on use and nulled on revocation.
 * @structure AppGrantRepository — create/get/update keyed by grantId, plus lookup by refresh
 *            token hash, the live (owner, app) lookup, and listing by owner.
 * @usage import type { AppGrantRepository } from './repositories/app-grant.repository.js';
 * @version-history
 *   2026-12-26 — updateAppGrant takes endedByOwnerAt: the owner ended the whole grant (Jouni, 2026-12-26).
 *   2026-12-24 — setAppGrantScopesIf writes a live grant only, and takes the fields that change with the
 *     words, so a sign-in, a refresh and the owner's narrowing are one conditional statement each
 *     (security review portion 53, F-008447ee23).
 *   2026-12-22 — addAppGrantSpend and giveBackAppGrantSpend: an app's spend counted within its ceiling in
 *     one statement (security review portion 36, F-fba1bbb00d).
 *   2026-12-17 — listAppGrantsForApp: the live grants of one app, compared as revokeAppGrantsForApp
 *     compares, so an unbind reads that app's grants rather than every grant of the node (security
 *     review portion 24, F-09ff51d90a).
 *   2026-12-13 — updateAppGrant takes approvedByPat: the access token whose session approved the
 *     grant, or null for an approval the person gave in another way (migration 0163).
 *   2026-12-08 — moveAppGrantsForApp: an organism's app given to another of its members keeps the
 *     grants people gave it (app space phase 3b).
 *   2026-11-19 — revokeAppGrantsForApp: an app delete revokes its grants in one statement instead of
 *     reading every grant on the node.
 *   2026-11-04 — setAppGrantScopesIf is required: both providers implement it (codebase analysis
 *     2026-11-03, item D-e).
 *   v1.4.0 — 2026-10-18 — setAppGrantScopesIf: the scope list written on the list that was read (check:atomic-writes, boot migrations).
 *   v1.3.0 — 2026-09-26 — updateAppGrant takes ownerAddedScopes: the words the owner added by hand.
 *   v1.2.0 — 2026-09-09 — deleteAppGrant deleted: no caller (a grant is revoked, never removed).
 *   v1.0.0 — 2026-06-20 — Initial: app grants (owner-issued app authorizations)
 *   v1.1.0 — 2026-07-25 — Add getAppGrantByOwnerAndApp: the one-live-grant-per-(owner, app)
 *     invariant needs a direct lookup, not list-all + find (which both consent paths did).
 */
import type { AppGrantRecord } from '../interface.js';

/** What setAppGrantScopesIf writes beside the scope list, in the same statement. */
export type AppGrantScopeWrite = Partial<Pick<AppGrantRecord, 'refreshTokenHash' | 'lastUsedAt' | 'scopesFixedAt' | 'ownerAddedScopes' | 'approvedByPat'>>;

export interface AppGrantRepository {
  createAppGrant(grant: AppGrantRecord): Promise<AppGrantRecord>;
  getAppGrant(grantId: string): Promise<AppGrantRecord | null>;
  getAppGrantByRefreshHash(tokenHash: string): Promise<AppGrantRecord | null>;
  /**
   * The owner's single live (non-revoked) grant for an app, or null. A partial unique index over
   * (owner, app) WHERE NOT revoked makes "single" a DB guarantee — re-consent updates this row
   * rather than stacking another one (which is how one owner accumulated 86 grants).
   */
  getAppGrantByOwnerAndApp(owner: string, app: string): Promise<AppGrantRecord | null>;
  listAppGrantsByOwner(owner: string): Promise<AppGrantRecord[]>;
  /**
   * Every LIVE grant on the node, across all owners. One consumer, and it is the reason this exists:
   * the scope-vocabulary migration (services/scope/vocabulary-migration.ts) has to reach every
   * principal a new permission word could refuse, and app grants are a principal family — the one
   * `requireScope` deliberately does NOT wave through. Walking owners and calling
   * listAppGrantsByOwner would be the same read as N+1 queries at boot.
   *
   * Revoked rows are excluded: a revoked grant mints nothing, so widening its scope list would be
   * writing a permission onto a credential that cannot be used.
   */
  listAppGrants(): Promise<AppGrantRecord[]>;
  updateAppGrant(grantId: string, updates: Partial<Pick<AppGrantRecord, 'refreshTokenHash' | 'lastUsedAt' | 'revoked' | 'scopes' | 'spendCapMorsels' | 'spentMorsels' | 'scopesFixedAt' | 'ownerAddedScopes' | 'approvedByPat' | 'endedByOwnerAt'>>): Promise<AppGrantRecord | null>;
  /**
   * Add `morsels` to what the app has spent, in one statement, only while the sum stays within the ceiling
   * its owner set (no ceiling: always). True when it was added. Read-then-write lost the spend of calls
   * that ran at once, and each of them passed the ceiling.
   */
  addAppGrantSpend(grantId: string, morsels: number): Promise<boolean>;
  /** Give back morsels addAppGrantSpend counted, for a call that was refused or failed. Never below zero. */
  giveBackAppGrantSpend(grantId: string, morsels: number): Promise<void>;
  /**
   * The scope list written only if the grant is live and the stored list still equals `expected`
   * (agent.repository.ts setAgentScopesIf). `also` is written with it in the same statement: what a
   * sign-in, a refresh or the owner's narrowing changes together with the words. False when the list
   * changed or the grant was revoked, and then nothing is written.
   */
  setAppGrantScopesIf(grantId: string, expected: readonly string[], next: string[], also?: AppGrantScopeWrite): Promise<boolean>;
  /**
   * Revoke every live grant for the app `appId` ("owner/filename"), whoever gave it, in one statement,
   * and clear its refresh token hash. The owner part compares without case, the filename with case,
   * as equalAppId (services/app-record/record-keys.ts) does. Answers how many grants it revoked. The app
   * delete sweep (services/app/delete-sweep.ts) reads no grant to do it.
   */
  revokeAppGrantsForApp(appId: string): Promise<number>;
  /**
   * Every live grant for the app `appId` ("owner/filename"), whoever gave it, compared as
   * revokeAppGrantsForApp compares, newest first. At most one per person (the partial unique index
   * over owner and app), so it grows with the app's users, never with the node.
   */
  listAppGrantsForApp(appId: string): Promise<AppGrantRecord[]>;
  /**
   * Re-key every live grant for the app `fromApp` ("owner/filename") to `toApp`, in one statement,
   * compared as revokeAppGrantsForApp compares. Answers how many it moved. An organism's app given to
   * another of the organism's members keeps the access people gave it (services/app/transfer/internal/steps.ts).
   */
  moveAppGrantsForApp(fromApp: string, toApp: string): Promise<number>;
}
