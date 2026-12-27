/**
 * @file src/services/packages/catalogue/gallery-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads a gallery listing, and what of it: one answer for the routes under
 *   /v1/templates and for GET /v1/packages/tab.
 *
 *   - A listing with the status `listed` is the public gallery. Any other one (waiting for review,
 *     rejected, suspended) is read by its publisher, whoever acts for that account, and an operator.
 *   - The operator's review (who, when, the comment, the reason of a rejection) is between the operator
 *     and the publisher, so a listing shown to anybody else is without it. So is an edit that waits for
 *     an operator or was rejected (`proposedEdit`, gallery-edit.ts): the rest read the approved text.
 * @structure ListingReader · managesListing(listing, reader) · listingOpenTo(listing, reader) ·
 *   listingFor(listing, reader)
 * @usage if (!listingOpenTo(listing, reader)) return notFound(); res.json({ listing: listingFor(listing, reader) });
 * @version-history
 *   2026-12-27 — A listing of a closed account is read by who manages it only (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-26 — `proposedEdit` is for the publisher and an operator (security review portion 63, U4-5).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-914a3432f6).
 */
import type { TemplateListingRecord } from '../../../storage/interface.js';
import { ownerWithheld } from '../../../storage/withheld.js';

export interface ListingReader {
  /** The caller's account name (`req.auth.owner`): a visitor's is its whole home identity. Absent: no session. */
  owner?: string;
  /** Whether the caller passes the operator check (services/operator/override.ts isOperatorCaller). */
  operator: boolean;
}

/** The publisher's account, or an operator. */
export function managesListing(listing: Pick<TemplateListingRecord, 'publishedBy'>, reader: ListingReader): boolean {
  return reader.operator || (!!reader.owner && listing.publishedBy === reader.owner);
}

/** Whether this reader may see the listing at all: a listed one while the accounts behind it are open. */
export function listingOpenTo(listing: Pick<TemplateListingRecord, 'publishedBy' | 'packageAuthor' | 'status'>, reader: ListingReader): boolean {
  return (listing.status === 'listed' && !ownerWithheld(listing.publishedBy) && !ownerWithheld(listing.packageAuthor))
    || managesListing(listing, reader);
}

/** The listing as this reader sees it: whole for who manages it, without the operator's review for the rest. */
export function listingFor(listing: TemplateListingRecord, reader: ListingReader): TemplateListingRecord {
  if (managesListing(listing, reader)) return listing;
  const shown = { ...listing };
  delete shown.rejectionReason;
  delete shown.reviewComment;
  delete shown.reviewedBy;
  delete shown.reviewedAt;
  delete shown.proposedEdit;
  return shown;
}
