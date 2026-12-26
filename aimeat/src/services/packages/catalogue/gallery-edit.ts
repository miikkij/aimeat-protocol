/**
 * @file src/services/packages/catalogue/gallery-edit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an edit of a gallery listing does. The text an operator approved stays in the gallery
 *   until an operator approves the new one (Jouni, 2026-12-26):
 *
 *   - An operator's own edit is the operator's review, so it shows at once.
 *   - A publisher's edit of a listing that was approved (listed, or suspended since) is kept beside it as
 *     `proposedEdit`. Everybody goes on reading the approved text; the publisher and an operator see both.
 *     An edit that puts the approved text back takes the waiting one away.
 *   - A listing nobody approved yet (waiting, rejected) is edited in place: nothing of it is public.
 *
 *   Each write names the listing it was decided on (`ifUpdatedAt`): an edit is decided again when the
 *   listing changed meanwhile, and an approval of a text that was replaced meanwhile writes nothing.
 * @structure ListingChanges · waitingEdit(listing) · editListing(storage, id, changes, operator) ·
 *   approveListing(storage, listing, by, comment) · rejectListing(storage, listing, by, reason)
 * @usage const { listing, waits } = await editListing(storage, id, changes, isOperator);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, decision U4-5).
 */
import type { Storage, TemplateListingRecord } from '../../../storage/interface.js';

type ListingEdit = NonNullable<TemplateListingRecord['proposedEdit']>;
export type ListingChanges = ListingEdit['changes'];

/** The edit that waits for an operator, or null. A rejected one stays readable and does not wait. */
export function waitingEdit(listing: Pick<TemplateListingRecord, 'proposedEdit'>): ListingEdit | null {
  return listing.proposedEdit?.state === 'waiting' ? listing.proposedEdit : null;
}

/** The changes that differ from what the listing shows. */
function differing(listing: TemplateListingRecord, changes: ListingChanges): ListingChanges {
  return Object.fromEntries(Object.entries(changes)
    .filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(listing[field as keyof ListingChanges])));
}

/** What an edit writes on the listing as it is now, and whether it waits for an operator. */
function decide(listing: TemplateListingRecord, changes: ListingChanges, operator: boolean): { updates: Partial<TemplateListingRecord>; waits: boolean } {
  const now = new Date().toISOString();
  if (operator) return { updates: { ...changes, updatedAt: now }, waits: false };
  const waiting = waitingEdit(listing)?.changes;
  if (listing.status !== 'listed' && listing.status !== 'suspended') {
    // Not public yet: an edit left from before the listing was proposed again goes in with this one.
    return { updates: { ...waiting, ...(listing.proposedEdit ? { proposedEdit: null } : {}), ...changes, updatedAt: now }, waits: false };
  }
  const left = differing(listing, { ...waiting, ...changes });
  const waits = Object.keys(left).length > 0;
  return { updates: { proposedEdit: waits ? { state: 'waiting', changes: left, proposedAt: now } : null, updatedAt: now }, waits };
}

/** Edit a listing. `waits`: the change is kept for an operator, and the gallery shows the approved text. */
export async function editListing(
  storage: Storage, id: string, changes: ListingChanges, operator: boolean,
): Promise<{ listing: TemplateListingRecord | null; waits: boolean }> {
  for (let round = 0; round < 5; round++) {
    const listing = await storage.getTemplateListing(id);
    if (!listing) return { listing: null, waits: false };
    if (!Object.keys(changes).length) return { listing, waits: waitingEdit(listing) !== null };
    const { updates, waits } = decide(listing, changes, operator);
    const stored = await storage.updateTemplateListing(id, updates, { ifUpdatedAt: listing.updatedAt });
    if (stored) return { listing: stored, waits };
  }
  throw new Error('The listing changed while the edit was written. Send it again.');
}

/**
 * An operator approves the listing as it was read: a waiting listing enters the gallery, and a waiting
 * edit becomes the listing's text. Null when it changed since, and then nothing is written.
 */
export async function approveListing(storage: Storage, listing: TemplateListingRecord, by: string, comment?: string): Promise<TemplateListingRecord | null> {
  const now = new Date().toISOString();
  return storage.updateTemplateListing(listing.id, {
    ...waitingEdit(listing)?.changes, ...(listing.proposedEdit ? { proposedEdit: null } : {}),
    // A suspended listing stays suspended: putting it back is an act of its own.
    ...(listing.status === 'pending_review' ? { status: 'listed' as const } : {}),
    reviewedBy: by, reviewedAt: now, reviewComment: comment, updatedAt: now,
  }, { ifUpdatedAt: listing.updatedAt });
}

/**
 * An operator rejects what waits. Of a listing that was approved only the edit is rejected: the approved
 * text stays, and the publisher reads the reason beside their own text. Null when it changed since.
 */
export async function rejectListing(storage: Storage, listing: TemplateListingRecord, by: string, reason: string): Promise<TemplateListingRecord | null> {
  const now = new Date().toISOString();
  const edit = listing.status === 'pending_review' ? null : waitingEdit(listing);
  return storage.updateTemplateListing(listing.id, edit
    ? { proposedEdit: { ...edit, state: 'rejected', reason, reviewedAt: now }, updatedAt: now }
    : { status: 'rejected', rejectionReason: reason, reviewedBy: by, reviewedAt: now, updatedAt: now },
  { ifUpdatedAt: listing.updatedAt });
}
