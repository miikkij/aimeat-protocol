/**
 * @file src/services/app/grant-standing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether what an app holds still stands when a token is minted from it: the two questions
 *   the grant routes (routes/app-grants.ts) ask beside the grant row itself.
 *
 *   CLOSED TO THIS PERSON. An app an operator hid keeps what its page keeps: its owner signs in and
 *   renews, and everybody else is answered as for an app that does not exist. Their grant rows stay, so
 *   an app that is shown again works with the refresh token its people already hold.
 *
 *   A CODE AND WHAT CAME AFTER IT. An authorization code lives for a minute between the person's approval
 *   and the exchange. When the person revokes the app in that minute, the code gives nothing; when the
 *   person takes a permission away, the code does not bring it back. A code approved after either works
 *   at once. The revoked rows themselves say it, so every way a grant ends counts.
 * @structure closedToGrantee(storage, app, grantee) · CodeApproval · approvalNow(storage, code, live) ·
 *   draftStays(storage, app, principal)
 * @usage const scopes = await approvalNow(storage, code, live); if (!scopes) refuse('INVALID_GRANT');
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53: F-aee8b8cc30, F-174c04d3ba, F-5359fcaa5f).
 */
import type { AppGrantRecord, Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { isSameAccount } from '../../utils/same-account.js';
import { appClosedNow } from './access.js';
import { effectiveDevLevel, mayAct } from './dev-grant.js';

/** Did an operator hide the app at this grant target (`owner/filename`) from this account? Never from its owner. */
export async function closedToGrantee(
  storage: Pick<Storage, 'findOperatorHiddenApps'>, app: string, grantee: string,
): Promise<boolean> {
  const slash = app.indexOf('/');
  if (slash <= 0) return false; // a portfolio target: no app record to hide
  const ownerName = localAccountName(app.slice(0, slash));
  return !isSameAccount(grantee, ownerName) && appClosedNow(storage, { ownerName, filename: app.slice(slash + 1) });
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

/**
 * Does a refresh token issued to an app's draft stay the draft's when the request names the app's own
 * address? Yes, because the draft's code may be a collaborator's who may not change the live app, and
 * the address is only what the request says. The one exception is a drafter's own token: on the live
 * side it writes nothing, so it may move there (test/e2e-app-space-draft.ts).
 */
export async function draftStays(storage: Storage, app: string, principal: string): Promise<boolean> {
  const slash = app.indexOf('/');
  const owner = localAccountName(app.slice(0, slash));
  if (isSameAccount(principal, owner)) return true;
  const dev = await effectiveDevLevel(storage, { owner, filename: app.slice(slash + 1), principal });
  return !dev || mayAct(dev.level, 'publish');
}
