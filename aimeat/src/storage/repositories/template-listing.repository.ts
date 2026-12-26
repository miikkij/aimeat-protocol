/**
 * @file template-listing.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Template listing repository interface — social/discovery layer on top of
 *   packages. Manages gallery listings, reviews (separate table), and threaded discussions
 *   (separate table). One listing per package group.
 * @structure TemplateListingRepository interface with listing CRUD, review methods, discussion methods
 * @usage import type { TemplateListingRepository } from './template-listing.repository.js';
 * @version-history
 *   2026-12-26 — updateTemplateListing takes `ifUpdatedAt`, and listPendingTemplates answers the waiting
 *     edits of listed listings too (security review portion 63, decision U4-5).
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 1 storage layer)
 *   v1.1.0 — 2026-03-20 — add listPendingTemplates method for moderation workflow
 *   v1.2.0 — 2026-09-09 — deleteReview and deleteDiscussion deleted: no caller.
 */

import type { TemplateListingRecord, TemplateReview, TemplateDiscussion, TemplateFilter } from '../interface.js';

export interface TemplateListingRepository {
  // ── Listings ──
  createTemplateListing(record: TemplateListingRecord): Promise<TemplateListingRecord>;
  getTemplateListing(id: string): Promise<TemplateListingRecord | null>;
  getListingByPackage(packageGroupId: string): Promise<TemplateListingRecord | null>;
  listTemplateListings(filter: TemplateFilter): Promise<{ listings: TemplateListingRecord[]; total: number }>;
  /** `ifUpdatedAt`: write only while the listing's updatedAt is this one; null when it is not, as for a missing one. */
  updateTemplateListing(id: string, updates: Partial<TemplateListingRecord>, opts?: { ifUpdatedAt?: string }): Promise<TemplateListingRecord | null>;
  deleteTemplateListing(id: string): Promise<boolean>;
  incrementInstallCount(listingId: string): Promise<void>;
  /** What waits for an operator: the listings with the status pending_review, and the listed ones with a waiting edit. */
  listPendingTemplates(limit?: number, offset?: number): Promise<TemplateListingRecord[]>;

  // ── Reviews (separate table) ──
  addReview(review: TemplateReview): Promise<TemplateReview>;
  getReviewsByListing(listingId: string, limit?: number, offset?: number): Promise<{ reviews: TemplateReview[]; total: number }>;
  getReviewByAuthor(listingId: string, authorGhii: string): Promise<TemplateReview | null>;
  updateReview(id: string, updates: Partial<TemplateReview>): Promise<TemplateReview | null>;
  recalculateRating(listingId: string): Promise<{ rating: number; reviewCount: number }>;

  // ── Discussions (separate table) ──
  addDiscussion(discussion: TemplateDiscussion): Promise<TemplateDiscussion>;
  getDiscussionsByListing(listingId: string, limit?: number, offset?: number): Promise<{ discussions: TemplateDiscussion[]; total: number }>;
}
