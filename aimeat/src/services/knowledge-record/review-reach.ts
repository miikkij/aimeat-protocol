/**
 * @file src/services/knowledge-record/review-reach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose package an operator's review is about, for the two reads that show the review
 *   (GET /v1/knowledge/:id/reviews and the last review on GET /v1/knowledge/:id/reputation).
 *
 *   WHY. A review is stored by the package's manifest key (`packages/<id>/manifest`) alone, and the
 *   reads asked only whether the caller's account held a record at that key. The packages/ prefix is
 *   not reserved, so another account wrote its own record there and read the operator's moderation
 *   notes on somebody else's package (secaudit2026oct26, GET-reviews:mine-by-global-manifest-key).
 *
 *   THE RULE. The package is the copy its import made first: the import mints the id, so a copy
 *   written by anybody else at that key is always younger. The caller's account reads the reviews
 *   when it holds the oldest live copy of the key on this node. The owner in person and the owner's
 *   agents keep reading the reviews of their packages; the operator's read does not ask this.
 *
 *   A REVIEW STAYS WITH ITS PACKAGE. Once the package is deleted, the oldest live copy is whatever
 *   another account wrote at the key, and the rule above handed that account the operator's reviews of
 *   the deleted package. A review now names the namespace of the copy it was made on (`subjectGaii`), and
 *   a caller reads only the reviews made on its own account's package. A review stored before the field
 *   was bound at the upgrade to the account that then held the package (Postgres migration 0164, SQLite
 *   schema-knowledge-reviews.ts); one whose package was already gone stays unbound and is the operator's
 *   alone (security review 2026-12-13, F-cb6e888508).
 *
 *   A REVIEW BINDS ITS PACKAGE'S SHARING. delist takes the package out of the catalogue and restrict keeps
 *   it to its owner. The owner's later write of the manifest (the sharing PATCH, an approved publish
 *   request, any memory write of the manifest) set it public again and undid the review. The latest of
 *   approve, delist and restrict on the owner's package is the one that stands: under delist the
 *   package's audience goes no wider than the node's members, under restrict no wider than its owner, and
 *   a later approve lifts both. A write within that is unchanged; a wider one is refused with the review's
 *   reason and the way to ask for a new review (security review 2026-12-13, F-13edda7f8b). The manifest
 *   record's own visibility is held the same way under restrict: a plain memory write, PUT, merge PATCH,
 *   bulk write or copy that raises it past private is refused; delist leaves the record readable and
 *   sets no limit on it.
 * @structure holdsOldestPackageCopy(storage, manifestKey, identities) ·
 *   reviewsOfOwnPackage(storage, manifestKey, identities) · standingReview(storage, manifestKey, account) ·
 *   reviewLimitRefusal(storage, manifestKey, audience, account)
 * @usage
 *   const reviews = await reviewsOfOwnPackage(storage, manifestKey, identities); // null → 404
 *   const refused = await reviewLimitRefusal(storage, manifestKey, 'public', localAccountName(ownerGaii));
 * @version-history
 *   2026-12-13 — reviewsOfOwnPackage gives a caller only the reviews made on its own account's package
 *     (F-cb6e888508); standingReview and reviewLimitRefusal hold an operator's delist or restrict over the
 *     owner's later sharing writes (F-13edda7f8b), and under restrict the manifest record's own
 *     visibility too, on every memory write path (security review 2026-12-13).
 *   2026-11-04 — No prefix scan for a storage without getMemoryByKeysAnyOwner: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import type { Storage, MemoryRecord, OperatorReviewRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';

/** Every live copy of `key` on this node, whoever holds it. */
async function copiesOf(storage: Storage, key: string): Promise<MemoryRecord[]> {
  const rows = await storage.getMemoryByKeysAnyOwner([key]);
  return rows.filter(r => r.key === key);
}

/** True when one of `identities` (one account's GHII and agents) holds the oldest copy of the key. */
export async function holdsOldestPackageCopy(storage: Storage, manifestKey: string, identities: readonly string[]): Promise<boolean> {
  const copies = await copiesOf(storage, manifestKey);
  if (!copies.some(r => identities.includes(r.ownerGaii))) return false;
  const time = (r: MemoryRecord) => Date.parse(String(r.createdAt)) || 0;
  const oldest = copies.reduce((a, b) => (time(b) < time(a) || (time(b) === time(a) && b.ownerGaii < a.ownerGaii) ? b : a));
  return identities.includes(oldest.ownerGaii);
}

/** True when the review was made on a package of this account (`account` is a bare account name). */
function madeOnAccount(review: OperatorReviewRecord, account: string): boolean {
  return !!review.subjectGaii && !!account && localAccountName(review.subjectGaii) === account;
}

/**
 * The operator's reviews of the package one account holds, for a caller who is not the operator:
 * null when the account does not hold the package (the caller's answer is 404), else the reviews made
 * on that account's package. `identities` are the account's GHII and its agents' GAIIs.
 */
export async function reviewsOfOwnPackage(storage: Storage, manifestKey: string, identities: readonly string[]): Promise<OperatorReviewRecord[] | null> {
  if (!(await holdsOldestPackageCopy(storage, manifestKey, identities))) return null;
  const accounts = new Set(identities.map(localAccountName));
  return (await storage.listReviews(manifestKey)).filter(r => [...accounts].some(a => madeOnAccount(r, a)));
}

/** The review that stands over the sharing of this account's package: the latest delist or restrict not followed by an approve. */
export async function standingReview(storage: Storage, manifestKey: string, account: string): Promise<OperatorReviewRecord | null> {
  const deciding = (await storage.listReviews(manifestKey))
    .filter(r => madeOnAccount(r, account) && (r.action === 'approve' || r.action === 'delist' || r.action === 'restrict'));
  const last = deciding[deciding.length - 1];
  return last && last.action !== 'approve' ? last : null;
}

/** How wide a package audience reaches: owner, an organism, the node's members, public. */
function audienceWidth(audience: string): number {
  if (audience === 'public') return 3;
  if (audience === 'members') return 2;
  if (audience.startsWith('organism:')) return 1;
  return 0;
}

/** How wide a memory record's visibility reaches: owner or private, a group or organism, the node's members, public. */
function visibilityWidth(visibility: string | undefined): number {
  if (!visibility || visibility === 'owner' || visibility === 'private') return 0;
  if (visibility === 'public') return 3;
  if (visibility === 'members') return 2;
  return 1;
}

/** The widest audience a standing review leaves the owner: restrict keeps the package to its owner, delist off the catalogue. */
const WIDEST_UNDER: Record<string, number> = { restrict: 0, delist: 2 };
/**
 * The widest the manifest record's own visibility may be raised to under a standing review. restrict made
 * the record private; delist changes the listing only and leaves the record readable, so it sets none.
 */
const WIDEST_RECORD_UNDER: Record<string, number> = { restrict: 0 };

export interface ReviewLimitRefusal { ok: false; status: 403; code: 'OPERATOR_REVIEW_LIMIT'; message: string }

/** The manifest record's visibility as a write leaves it (`after`) and as it is stored (`before`). */
export interface ManifestRecordLevel { after?: string; before?: string }

/**
 * The refusal for giving the package at `manifestKey` of `account` (a bare account name) the audience
 * `audience` (a package audience: owner, organism:<id>, members, public), or for raising its manifest
 * record's visibility (`level`), past what the operator's standing review allows; else null. A record
 * visibility is refused only as a raise over the stored one, so a write that keeps the record where it
 * is passes. No read when the write widens nothing, which every review allows.
 */
export async function reviewLimitRefusal(
  storage: Storage, manifestKey: string, audience: string, account: string, level?: ManifestRecordLevel,
): Promise<ReviewLimitRefusal | null> {
  const width = audienceWidth(audience);
  const recordWidth = level?.after !== undefined && visibilityWidth(level.after) > visibilityWidth(level.before) ? visibilityWidth(level.after) : 0;
  if (width === 0 && recordWidth === 0) return null;
  const standing = await standingReview(storage, manifestKey, account);
  if (!standing) return null;
  if (width <= (WIDEST_UNDER[standing.action] ?? 3) && recordWidth <= (WIDEST_RECORD_UNDER[standing.action] ?? 3)) return null;
  const reason = standing.customText ? `"${standing.customText}"` : standing.reason.replace(/_/g, ' ');
  const allowed = standing.action === 'restrict'
    ? 'Until then the package stays with you; you can still change its other settings.'
    : 'Until then you can share it with this node\'s members or an organism, but not list it publicly.';
  return {
    ok: false, status: 403, code: 'OPERATOR_REVIEW_LIMIT',
    message: `The node's operator ${standing.action === 'restrict' ? 'restricted' : 'delisted'} this package on `
      + `${standing.timestamp.slice(0, 10)} (reason: ${reason}). ${allowed} `
      + 'To share it wider, ask the operator for a new review: send a message to support@operators (POST /v1/messages, or aimeat_dm_send).',
  };
}
