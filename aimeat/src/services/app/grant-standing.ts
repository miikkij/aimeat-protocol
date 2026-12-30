/**
 * @file src/services/app/grant-standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether what an app holds still stands when a token is minted from it: the two questions
 *   the grant routes (routes/app-grants.ts) ask beside the grant row itself.
 *
 *   CLOSED TO THIS PERSON. An app an operator hid keeps what its page keeps: its owner signs in and
 *   renews, and everybody else is answered as for an app that does not exist. Their grant rows stay, so
 *   an app that is shown again works with the refresh token its people already hold. An app only its
 *   owner opens (access 'owner') is the same: an operator reads its page and does not sign in to it.
 *
 *   A CODE AND WHAT CAME AFTER IT. An authorization code lives for a minute between the person's approval
 *   and the exchange. When the person revokes the app in that minute, the code gives nothing; when the
 *   person takes a permission away, the code does not bring it back. A code approved after either works
 *   at once. The revoked rows themselves say it, so every way a grant ends counts.
 * @structure closedToGrantee(storage, app, grantee) · CodeApproval · approvalNow(storage, code, live)
 * @usage const scopes = await approvalNow(storage, code, live); if (!scopes) refuse('INVALID_GRANT');
 * @version-history
 *   2026-12-30 — closedToGrantee takes the reads appClosureOf asks (app-access/access.ts ClosureReads).
 *   2026-12-28 — A member of the organism an app is opened to goes on signing in to it when its owner's account
 *     closes (security review portion 85, C-4).
 *   2026-12-26 — closedToGrantee is true for an app only its owner opens too.
 *   2026-12-25 — draftStays is gone: a draft's refresh token stays the draft's with no exception, so its
 *     mark alone decides (Jouni, 2026-12-25; security review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53: F-aee8b8cc30, F-174c04d3ba, F-5359fcaa5f).
 */
import type { AppGrantRecord, Storage } from '../../storage/interface.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { appClosureOf, keptForCaller, type ClosureReads } from '../app-access/access.js';

/** Is the app at this grant target (`owner/filename`) closed to this account, because an operator hid it, its
 *  owner's account is closed or only its owner opens it (../app-access/access.ts appClosureOf)? Never to its
 *  owner, nor, for an app that only the closed account closes, to a member of the organism it is opened to. */
export async function closedToGrantee(
  storage: ClosureReads & Pick<Storage, 'getOrganism' | 'getMembership'>, app: string, grantee: string,
): Promise<boolean> {
  const slash = app.indexOf('/');
  if (slash <= 0) return false; // a portfolio target: no app record to hide
  const ownerName = localAccountName(app.slice(0, slash));
  if (isSameAccount(grantee, ownerName)) return false;
  const closure = await appClosureOf(storage, { ownerName, filename: app.slice(slash + 1) });
  if (!closure) return false;
  const owner = localAccountOf(grantee);
  return owner === null || !(await keptForCaller(storage, closure, { sub: grantee, owner }));
}

/** What an authorization code records about its approval. A code from before 2026-12-24 has no `approvedAt`. */
export interface CodeApproval {
  owner: string;
  app: string;
  scopes: string[];
  /** The live grant the person had for the app when they approved, or null. */
  standsOn?: string | null;
  approvedAt?: number;
}

/**
 * The words a code still gives, or null when it gives nothing: the person revoked the app after they
 * approved it (the grant the code stood on, or one made after the approval), or took away every word it
 * names. `live` is the person's live grant now, read by the caller.
 */
export async function approvalNow(
  storage: Pick<Storage, 'listAppGrantsByOwner'>, code: CodeApproval, live: AppGrantRecord | null,
): Promise<string[] | null> {
  const approvedAt = code.approvedAt;
  if (approvedAt === undefined) return code.scopes;
  if (!live || live.grantId !== code.standsOn) {
    const ended = (await storage.listAppGrantsByOwner(code.owner)).some(g => g.app === code.app && g.revoked
      && (g.grantId === code.standsOn || Date.parse(g.createdAt) >= approvedAt));
    if (ended) return null;
  }
  const fixed = live?.scopesFixedAt ? Date.parse(live.scopesFixedAt) : NaN;
  if (!live || !(fixed >= approvedAt)) return code.scopes;
  const kept = code.scopes.filter(s => live.scopes.includes(s));
  return kept.length ? kept : null;
}
