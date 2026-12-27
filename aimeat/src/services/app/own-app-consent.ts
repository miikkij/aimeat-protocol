/**
 * @file src/services/app/own-app-consent.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When the owner's OWN app still asks the owner before it gets a permission.
 *
 *   The owner's own app signs in silently and gets every word its page declares: publishing the app
 *   is the owner's decision about their own account (routes/app-grants.ts, the silent bridge, and
 *   the consent page's auto-approve). Three cases are not the owner's decision, and there the words
 *   the owner's grant lacks go to the owner's one-press consent, listed, instead (secaudit2026oct22,
 *   app-grants/own-app-silent-ignores-publisher-and-owner-narrowing; developer decision 2026-10-25):
 *   - THE LIVE VERSION WAS PUBLISHED BY ANOTHER ACCOUNT, one the owner gave a publisher or full
 *     development right (services/app/publish.ts stamps `manifest.publishedBy` on every version).
 *     The owner's own agent is the owner (purpose rule 2) and counts as the owner here.
 *   - THE OWNER NARROWED THE GRANT BY HAND (PATCH /v1/app-grants/:id stamps scopesFixedAt). A word
 *     the owner took away does not come back without the owner saying yes again.
 *   - THE OWNER ENDED THE WHOLE GRANT (DELETE /v1/app-grants/:id stamps endedByOwnerAt). The next sign-in
 *     asks once; the yes makes a new grant, and the app signs in silently again (Jouni, 2026-12-26). A
 *     grant that ended in another way, or before the stamp existed, asks nothing, as before.
 *   A version the owner published keeps signing in silently, its new words included, as before. A
 *   version published before the stamp existed has no `publishedBy` and is treated as the owner's,
 *   so nothing that signs in today stops doing so at the update (purpose rule 6).
 * @structure OwnAppConsent · ownAppConsentNeed() · endedByOwner()
 * @usage
 *   const need = isOwnApp ? await ownAppConsentNeed(storage, owner, target, existing, wanted) : null;
 *   if (need) return reply({ ok: false, error: 'consent_required', reason: need.reason, added: need.added.join(' ') });
 * @version-history
 *   v1.2.0 — 2026-12-26 — `owner_revoked`: the own app asks once after its owner ended the whole grant
 *     (security review portion 81, U4-11; Jouni, 2026-12-26).
 *   v1.1.0 — 2026-10-27 — A version published through the grant of ANOTHER AUTHOR'S APP
 *     (`manifest.publishedByApp`) asks like one another account published; the owner's own app
 *     publishing through its own grant does not (secaudit2026oct26, app-grant-publisher-reads-as-owner).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22).
 */
import type { Storage, AppGrantRecord } from '../../storage/interface.js';
import { accountOf } from '../app-members/members.js';
import { authorAccountOf } from '../app-access/grant-author.js';
import { beyondGrant } from '../app-record/grant-scopes.js';
import { byAnotherAuthorsApp } from './published-by-app.js';

/** Why the owner's own app asks the owner, and the words it asks for that the owner's grant lacks. */
export interface OwnAppConsent {
  reason: 'publisher_version' | 'owner_narrowed' | 'owner_revoked';
  /** The words the app asks for that the owner's live grant does not hold. */
  added: string[];
  /** publisher_version: who published the live version (a GHII or a GAII, public provenance), or the app whose grant did. */
  publisher?: string;
  /** publisher_version through an app's grant: that app, `<author>/<filename>`. */
  publisherApp?: string;
  /** owner_narrowed: when the owner narrowed the grant. */
  narrowedAt?: string;
}

/**
 * Whether the owner's own app at `target` (`<owner>/<file>`) must ask before it gets `wanted`.
 * Null: it signs in silently, as an own app always has. Only words the grant lacks are ever asked
 * for; a narrower or equal set never asks.
 */
export async function ownAppConsentNeed(
  storage: Pick<Storage, 'getAppByOwnerName' | 'listAppGrantsByOwner'>,
  owner: string,
  target: string,
  existing: Pick<AppGrantRecord, 'scopes' | 'scopesFixedAt'> | null,
  wanted: readonly string[],
): Promise<OwnAppConsent | null> {
  const held = existing?.scopes ?? [];
  const added = beyondGrant(held, wanted);
  if (!added.length) return null;
  const author = authorAccountOf(target);
  if (author) {
    const app = await storage.getAppByOwnerName(author, target.slice(author.length + 1));
    const publisher = app?.manifest?.publishedBy;
    if (typeof publisher === 'string' && publisher && accountOf(publisher) !== accountOf(owner)) {
      return { reason: 'publisher_version', added, publisher };
    }
    // Published through the grant of another author's app: that app is the publisher, though the
    // token acts for the owner (services/app/published-by-app.ts; secaudit2026oct26).
    const byApp = app?.manifest?.publishedByApp;
    if (byAnotherAuthorsApp(byApp, owner)) {
      return { reason: 'publisher_version', added, publisher: byApp, publisherApp: byApp };
    }
  }
  if (existing?.scopesFixedAt) return { reason: 'owner_narrowed', added, narrowedAt: existing.scopesFixedAt };
  // Only an app: the owner's own page (`portfolio:<name>`) has no consent page to be asked on.
  if (!existing && author && endedByOwner(await storage.listAppGrantsByOwner(owner), target)) return { reason: 'owner_revoked', added };
  return null;
}

/**
 * When the owner ended the whole grant of `app` themselves and has given none since, or null. `grants`
 * is every grant of one owner, the ended ones included. A grant made after the end is the owner's new
 * yes, so the question is asked once.
 */
export function endedByOwner(grants: ReadonlyArray<Pick<AppGrantRecord, 'app' | 'createdAt' | 'revoked' | 'endedByOwnerAt'>>, app: string): string | null {
  let ended: string | null = null;
  let given = '';
  for (const g of grants) {
    if (g.app !== app) continue;
    if (!g.revoked) return null;
    if (g.createdAt > given) given = g.createdAt;
    if (g.endedByOwnerAt && g.endedByOwnerAt > (ended ?? '')) ended = g.endedByOwnerAt;
  }
  return ended && ended >= given ? ended : null;
}
