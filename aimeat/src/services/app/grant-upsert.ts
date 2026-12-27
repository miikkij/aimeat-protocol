/**
 * @file src/services/app/grant-upsert.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one place an owner's live grant for an app is written: refresh the existing row,
 *   else create it. The silent bridge and the authorization_code exchange (routes/app-grants.ts) and
 *   the install set's grants (services/install-set/set-grants.ts) all write through here, so none of them
 *   can stack a second live grant for the same (owner, app).
 *
 *   PURE EXTRACTION from routes/app-grants.ts on 2026-10-04 (it was the closure upsertGrant), moved
 *   so a service can write a grant without a second implementation. Nothing in it was rewritten;
 *   `storage` is a parameter instead of the router's closure.
 *
 *   The write is conditional on the words that were read (services/scope/list-swap.ts changeAppGrant):
 *   grantWrite answers what one approval writes over one grant, and the caller that decides from the
 *   grant (the silent bridge, the code exchange) decides again when the owner wrote meanwhile.
 *
 *   A refresh token issued to an app's draft starts with DRAFT_REFRESH_PREFIX. The stored hash covers
 *   the prefix, so whoever holds the token can neither take the mark off nor add it to another one.
 * @structure hashGrantToken() · newRefreshToken(draft) · isDraftRefreshToken(raw) · GrantSpec · SavedGrant ·
 *   grantWrite(spec, existing) · upsertAppGrant()
 * @usage const { grantId, rawRefresh, scopes } = await upsertAppGrant(storage, spec, existing);
 * @version-history
 *   v1.2.0 — 2026-12-24 — The words are written on the words that were read, so a word the owner took
 *     away meanwhile is not written back (security review portion 53, F-008447ee23). A draft's refresh
 *     token carries the draft's mark itself (F-5359fcaa5f).
 *   v1.1.0 — 2026-12-13 — GrantSpec.approvedByPat: the access token whose session approved, written on
 *     the grant so revoking that token revokes it (services/owner/pat-approvals.ts; security review M3).
 *   v1.0.0 — 2026-10-04 — Extracted verbatim from routes/app-grants.ts (upsertGrant).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Storage, AppGrantRecord } from '../../storage/interface.js';
import { changeAppGrant, type AppGrantDecision } from '../scope/list-swap.js';
import { afterApproval, withAppPurge } from '../app-record/grant-scopes.js';

/** SHA-256 hex (refresh-token storage). */
export function hashGrantToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The start of every refresh token issued to code that is not the app's published version. */
const DRAFT_REFRESH_PREFIX = 'draft.';

/** A new refresh token of an app grant; `draft` when the code it goes to is not the app's published version. */
export function newRefreshToken(draft: boolean): string {
  return `${draft ? DRAFT_REFRESH_PREFIX : ''}${randomBytes(32).toString('hex')}`;
}

/** Was this refresh token issued to an app's draft? Tokens from before 2026-12-24 carry no mark. */
export function isDraftRefreshToken(raw: string): boolean {
  return raw.startsWith(DRAFT_REFRESH_PREFIX);
}

export interface GrantSpec {
  app: string; appName: string; appOrigin: string; owner: string; gaii: string; scopes: string[]; shown?: string[];
  /**
   * The approval's access token (services/owner/pat-approvals.ts): its id, or null for the person's own
   * sign-in, which clears an earlier token's mark. Left out (the silent bridge, the install set), the
   * grant keeps what it had.
   */
  approvedByPat?: string | null;
  /** The code that signs in is not the app's published version: its refresh token is marked so. */
  draft?: boolean;
}

/** The grant an approval wrote: its id, the refresh token in clear text (once), and the words it holds. */
export interface SavedGrant { grantId: string; rawRefresh: string; scopes: string[] }

/**
 * What one approval writes over the owner's live grant for an app, or the grant it creates.
 *
 * Scopes are replaced by what was just approved, never unioned: the consent screen's Advanced
 * subset must be able to take access away, not only add it. The one exception is a word the OWNER
 * added by hand: it stays unless the consent screen listed it (`spec.shown`) and the owner left it
 * unticked (services/app-record/grant-scopes.ts afterApproval). The answer carries the scopes written.
 */
export function grantWrite(spec: GrantSpec, existing: AppGrantRecord | null): Exclude<AppGrantDecision<SavedGrant>, { stop: SavedGrant }> {
  // An app's delete reaches workspace records for good as it always did (services/app-record/grant-scopes.ts).
  const approved = withAppPurge(spec.scopes);
  const rawRefresh = newRefreshToken(spec.draft === true);
  const now = new Date().toISOString();
  const refreshTokenHash = hashGrantToken(rawRefresh);
  if (existing) {
    const next = afterApproval(approved, existing, spec.shown ?? []);
    return {
      scopes: next.scopes,
      also: {
        refreshTokenHash, lastUsedAt: now, ownerAddedScopes: next.ownerAddedScopes,
        ...(spec.approvedByPat !== undefined ? { approvedByPat: spec.approvedByPat } : {}),
      },
      answer: { grantId: existing.grantId, rawRefresh, scopes: next.scopes },
    };
  }
  const grantId = `appgrant-${randomBytes(16).toString('hex')}`;
  return {
    scopes: approved, also: {},
    create: {
      grantId, app: spec.app, appName: spec.appName, appOrigin: spec.appOrigin,
      owner: spec.owner, gaii: spec.gaii, scopes: approved,
      refreshTokenHash, createdAt: now, lastUsedAt: now, revoked: false,
      approvedByPat: spec.approvedByPat ?? null,
    },
    answer: { grantId, rawRefresh, scopes: approved },
  };
}

/**
 * Establish the owner's SINGLE live grant for an app: refresh the existing one, else create it.
 * `existing` is passed in because callers have already looked it up to make their own policy
 * decision — no second query on the hot silent path.
 *
 * The partial unique index on (owner, app) WHERE NOT revoked makes the invariant a DB guarantee,
 * so two simultaneous first-time consents surface as a constraint violation instead of a duplicate
 * row. Rather than failing the exchange, adopt the row that won the race.
 */
export async function upsertAppGrant(
  storage: Storage,
  spec: GrantSpec,
  existing: AppGrantRecord | null,
): Promise<SavedGrant> {
  let first = true;
  const read = async (): Promise<AppGrantRecord | null> => {
    if (first) { first = false; return existing; }
    return storage.getAppGrantByOwnerAndApp(spec.owner, spec.app);
  };
  return changeAppGrant<SavedGrant>(storage, read, row => grantWrite(spec, row));
}
