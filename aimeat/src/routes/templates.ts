/**
 * @file templates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Template gallery API routes — discovery/social layer for AIMEAT packages.
 *   Manages gallery listings, reviews, threaded discussions, and featured promotions.
 * @structure
 *   - templatesRouter() — main router factory
 *   - POST /v1/templates — create listing
 *   - GET /v1/templates — gallery with filters/sort
 *   - GET /v1/templates/:id — single listing with reviews/discussions
 *   - PATCH /v1/templates/:id — update listing
 *   - DELETE /v1/templates/:id — remove listing
 *   - POST /v1/templates/:id/review — add/update review
 *   - GET /v1/templates/:id/reviews — list reviews
 *   - POST /v1/templates/:id/discussion — add discussion message
 *   - GET /v1/templates/:id/discussions — list discussions
 *   - PATCH /v1/templates/:id/featured — toggle featured
 *   - POST /v1/templates/:id/relist — put a suspended listing back (operator)
 * @usage
 *   import { templatesRouter } from '../routes/templates.js';
 *   app.use(templatesRouter(config, storage));
 * @version-history
 *   2026-12-26 — The edit and the removal of a listing that is not in the gallery, and POST /v1/templates for a
 *     package the caller may not know of, answer another account as what does not exist (consumer accounts phase 3).
 *   2026-12-26 — A publisher's edit of an approved listing waits for an operator, and the gallery shows the
 *     approved text until then (services/packages/catalogue/gallery-edit.ts); approve and reject take the
 *     waiting edit. PATCH and DELETE take packages:publish as well (security review portion 63, decisions
 *     U4-5 and U4-15).
 *   2026-12-26 — A listing that is not in the gallery answers its publisher and an operator only, with its
 *     reviews and discussions, and the operator's review is shown to those two only
 *     (services/packages/catalogue/gallery-view.ts). The create and the edit check the type and length of
 *     every field they store (security review portion 63, F-914a3432f6).
 *   2026-12-25 — A listing is stored only while the account that lists it stands, 410 ACCOUNT_GONE
 *     (services/account/late-write.ts; security review portion 60).
 *   2026-12-24 — A filter given twice to the list answers 400 and names it; it answered 500 (Jouni, 2026-12-24).
 *   v1.9.0 — 2026-12-05 — POST /v1/templates asks packages:publish, which packages:write covers.
 *   v1.8.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.7.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.6.0 — 2026-10-02 — POST /v1/templates asks packages:write, lists only the caller's own package
 *     (an operator any), and a listing by anyone but an operator starts at pending_review. The suspend
 *     route also reads `reason`, the field the admin page sends.
 *   v1.5.0 — 2026-09-12 — Suspending stops being one-way. GET /v1/templates takes a `status`
 *     parameter, refused with 403 for anything but `listed` unless the caller is an operator, so a
 *     suspended or rejected listing can be seen at all; and POST /v1/templates/:id/relist puts a
 *     suspended one back. Before this a suspended listing was invisible at every door and its
 *     owner had to publish a new listing, losing the reviews and the install count with it.
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 5)
 *   v1.1.0 — 2026-03-15 — GHII resolution via identity system
 *   v1.2.0 — 2026-03-15 — enforce templateReviewsEnabled/templateDiscussionsEnabled config; remove (config as any) cast
 *   v1.3.0 — 2026-03-20 — add moderation endpoints: pending, review, approve, reject, suspend
 *   v1.4.0 — 2026-08-23 — SECURITY (audit AI-triage, invariant 1): the review and discussion authors
 *     resolve the owner's GHII (resolveGhii) instead of storing the raw `sub`, closing the two TODOs.
 *     A raw `sub` is a bare name on an owner session and an agent GAII on an agent, so one person
 *     posted under two identities and their unique review doubled.
 *   v1.4.1 — 2026-09-12 — The seven resolveGhii calls take the node. The fix above left `sub` as the
 *     helper's FALLBACK, so the bare name it removed from the normal path was still what a missing
 *     record or a database disturbance produced; the helper composes `owner@nodeId` itself now.
 *     wish-identity-gate-sees-resolveghii.
 */

import { Router, type Request } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage, TemplateListingRecord, TemplateReview, TemplateDiscussion } from '../storage/interface.js';
import { requireAnyScope, requireAuth, requireOperator, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { singleQuery } from '../middleware/single-query.js';
import { emitChange } from '../services/event-bus.js';
import { accountsNow, AccountGoneError } from '../services/account/late-write.js';
import { resolveGhii } from '../utils/ghii-resolver.js';
import { isOperatorCaller, operatorOverride } from '../services/operator/override.js';
import { approveListing, editListing, rejectListing, waitingEdit, type ListingChanges } from '../services/packages/catalogue/gallery-edit.js';
import { listingFor, listingOpenTo, type ListingReader } from '../services/packages/catalogue/gallery-view.js';
import { knowsPackage } from '../services/packages/compose/package-read.js';
import { INPUT_LIMITS, boundedText, documentText, requiredText } from '../models/input-limits.js';

const VALID_SORTS = ['rating', 'installs', 'newest'] as const;

/** What a listing shows, as the create and the edit take it: every public gallery page reads these types. */
const ListingFieldsSchema = z.object({
  title: requiredText(INPUT_LIMITS.title).optional(),
  description: boundedText(INPUT_LIMITS.text).optional(),
  // Data URIs or addresses: the request body limit bounds one picture.
  screenshots: z.array(documentText()).max(50).optional(),
  category: boundedText(INPUT_LIMITS.name).optional(),
  tags: z.array(boundedText(INPUT_LIMITS.name)).max(100).optional(),
});

/** The first field of a listing that has a wrong type or is too long, as one sentence, or null. */
function firstProblem(parsed: z.ZodSafeParseResult<unknown>): string | null {
  if (parsed.success) return null;
  const { path, message } = parsed.error.issues[0]!;
  return `${path.join('.') || 'The body'}: ${message}`;
}

/** A listing's life: pending_review, then listed or rejected, and a listed one can be suspended. */
const VALID_STATUSES = ['listed', 'pending_review', 'rejected', 'suspended'] as const;
type ListingStatus = typeof VALID_STATUSES[number];

const LISTING_CHANGED = 'The listing changed after it was read. Read it again before you decide.';

export function templatesRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  /** The caller as a reader of the gallery: the account it acts for, and whether it passes the operator check. */
  const readerOf = async (req: Request): Promise<ListingReader> => ({
    ...(req.auth?.owner ? { owner: req.auth.owner } : {}), operator: await isOperatorCaller(storage, req.auth),
  });
  /** The listing with this id when this caller may see it, else null, whether it exists or not. */
  const listingHere = async (req: Request, id: string): Promise<TemplateListingRecord | null> => {
    const listing = await storage.getTemplateListing(id);
    return listing && listingOpenTo(listing, await readerOf(req)) ? listing : null;
  };

  // ── POST /v1/templates — Create listing ─────────────────────────────
  // A listing puts a package in the gallery, so it is a package write: packages:write, the author's own
  // package only, and a listing made by anyone but an operator waits for review, as one proposed with
  // POST /v1/packages/:groupId/propose does. It used to need only a sign-in, list any package of anyone,
  // and appear at once (package sale design, T8). Since 2026-12-05 the word is packages:publish, which
  // packages:write covers (utils/scope-coverage.ts): listing a package is publishing it.
  router.post('/v1/templates', requireAuth(), requireScope('packages:publish'), async (req, res) => {
    const owner = req.auth!.owner;
    const accounts = await accountsNow(storage, owner);
    // The operator in person, or the operator's agent holding operator:admin (the MCP answer).
    const isOperator = await isOperatorCaller(storage, req.auth);

    // Role check: operator always allowed, owner only if configured
    const createRole = config.packageCreateRole ?? 'owner';
    if (!isOperator && createRole === 'operator') {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only operators can create template listings'));
      return;
    }

    const { packageGroupId, title, description, screenshots, category, tags } = req.body ?? {};

    if (!packageGroupId || typeof packageGroupId !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'packageGroupId is required'));
      return;
    }
    if (!title || typeof title !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'title is required'));
      return;
    }
    if (!description || typeof description !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'description is required'));
      return;
    }
    const problem = firstProblem(ListingFieldsSchema.safeParse(req.body ?? {}));
    if (problem) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', problem));
      return;
    }

    try {
      // Validate that the package exists; one the caller has no relation to answers as a missing one.
      const pkg = await storage.getLatestPublished(packageGroupId);
      if (!pkg || !(await knowsPackage(storage, pkg, { owner, isOperator }))) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package group not found or has no published version'));
        return;
      }
      if (pkg.author !== owner && !(await operatorOverride(storage, config, req.auth,
        { ownerOf: pkg.author, area: 'template', action: 'list', subject: pkg.name }))) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the package\'s author lists it in the gallery.'));
        return;
      }

      // Check for duplicate listing
      const existing = await storage.getListingByPackage(packageGroupId);
      if (existing) {
        res.status(409).json(error(config.nodeId, 'CONFLICT', 'A listing already exists for this package group'));
        return;
      }

      const now = new Date().toISOString();
      const authorGhii = await resolveGhii(storage, owner, config);

      const record: TemplateListingRecord = {
        id: randomUUID(),
        packageGroupId,
        packageName: pkg.name,
        packageAuthor: pkg.author,
        publishedBy: owner,
        publishedByGhii: authorGhii,
        title,
        description,
        screenshots: screenshots ?? [],
        category: category ?? '',
        tags: tags ?? [],
        featured: false,
        installCount: 0,
        rating: 0,
        reviewCount: 0,
        // An operator's listing is the operator's review; everyone else's waits for one.
        status: isOperator ? 'listed' : 'pending_review',
        ...(isOperator ? {} : { proposedAt: now, proposedBy: owner }),
        createdAt: now,
        updatedAt: now,
      };

      const created = await accounts.write(() => storage.createTemplateListing(record));
      emitChange('templates');
      res.status(201).json(success(config.nodeId, { listing: created }));
    } catch (err) {
      if (err instanceof AccountGoneError) throw err;
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── GET /v1/templates — Gallery with filters/sort ───────────────────
  router.get('/v1/templates', singleQuery(config.nodeId, 'category', 'tags'), async (req, res) => {
    try {
      const category = req.query.category as string | undefined;
      const tagsParam = req.query.tags as string | undefined;
      const tags = tagsParam ? tagsParam.split(',').map(t => t.trim()).filter(Boolean) : undefined;
      const featuredParam = req.query.featured as string | undefined;
      const featured = featuredParam === 'true' ? true : featuredParam === 'false' ? false : undefined;
      const sortParam = req.query.sort as string | undefined;
      const sort = sortParam && VALID_SORTS.includes(sortParam as typeof VALID_SORTS[number]) ? sortParam as typeof VALID_SORTS[number] : undefined;
      const search = req.query.search as string | undefined;
      const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 100);
      const offset = Math.max(parseInt(req.query.offset as string, 10) || 0, 0);

      // The gallery is the listed ones and nothing else, which is why this was pinned. An operator
      // needs the other three: a suspended listing used to be invisible from every door, so the
      // page that suspended it could not show it again or say what had become of it. Asking for a
      // status other than `listed` is refused for anyone who is not an operator, rather than
      // silently narrowed — a read that answers a different question than it was asked is how a
      // caller ends up trusting a set it never requested.
      const statusParam = req.query.status as string | undefined;
      if (statusParam !== undefined && !VALID_STATUSES.includes(statusParam as ListingStatus)) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `status must be one of ${VALID_STATUSES.join(', ')}`));
        return;
      }
      if (statusParam !== undefined && statusParam !== 'listed' && !(await isOperatorCaller(storage, req.auth))) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only an operator can list templates that are not listed'));
        return;
      }

      const result = await storage.listTemplateListings({
        category,
        tags,
        featured,
        sort,
        search,
        limit,
        offset,
        status: (statusParam as ListingStatus | undefined) ?? 'listed',
      });

      const reader = await readerOf(req);
      res.json(success(config.nodeId, { templates: result.listings.map(l => listingFor(l, reader)), total: result.total }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── GET /v1/templates/pending — List pending templates (operator) ──
  router.get('/v1/templates/pending', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 100);
      const offset = Math.max(parseInt(req.query.offset as string, 10) || 0, 0);

      const listings = await storage.listPendingTemplates(limit, offset);
      res.json(success(config.nodeId, { templates: listings, total: listings.length }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── GET /v1/templates/:id/review — Review details for moderation (operator) ──
  router.get('/v1/templates/:id/review', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;

    try {
      const listing = await storage.getTemplateListing(id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      const pkg = await storage.getLatestPublished(listing.packageGroupId);
      if (!pkg) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found or has no published version'));
        return;
      }

      res.json(success(config.nodeId, {
        listing,
        manifest: {
          name: pkg.name,
          author: pkg.author,
          version: pkg.version,
          description: pkg.description,
          category: pkg.category,
          tags: pkg.tags,
          changelog: pkg.changelog,
        },
        components: pkg.components,
        dryRun: { conflicts: [], warnings: [] },
      }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── POST /v1/templates/:id/approve — Approve listing (operator) ──
  router.post('/v1/templates/:id/approve', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;

    try {
      const listing = await storage.getTemplateListing(id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }
      if (listing.status !== 'pending_review' && !waitingEdit(listing)) {
        res.status(400).json(error(config.nodeId, 'INVALID_STATUS', `Cannot approve a listing with status "${listing.status}". Only pending_review listings can be approved.`));
        return;
      }

      const reviewedBy = await resolveGhii(storage, req.auth!.owner, config);
      // `seen_at`: the `updatedAt` of the listing the operator read, so only that text is approved.
      const { comment, seen_at: seenAt } = req.body ?? {};
      const updated = seenAt !== undefined && seenAt !== listing.updatedAt ? null
        : await approveListing(storage, listing, reviewedBy, comment ?? undefined);
      if (!updated) {
        res.status(409).json(error(config.nodeId, 'LISTING_CHANGED', LISTING_CHANGED));
        return;
      }

      emitChange('templates');
      res.json(success(config.nodeId, { listing: updated }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── POST /v1/templates/:id/reject — Reject listing (operator) ──
  router.post('/v1/templates/:id/reject', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const { reason } = req.body ?? {};

    if (!reason || typeof reason !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'reason is required and must be a string'));
      return;
    }

    try {
      const listing = await storage.getTemplateListing(id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }
      if (listing.status !== 'pending_review' && !waitingEdit(listing)) {
        res.status(400).json(error(config.nodeId, 'INVALID_STATUS', `Cannot reject a listing with status "${listing.status}". Only pending_review listings can be rejected.`));
        return;
      }

      const updated = await rejectListing(storage, listing, await resolveGhii(storage, req.auth!.owner, config), reason);
      if (!updated) {
        res.status(409).json(error(config.nodeId, 'LISTING_CHANGED', LISTING_CHANGED));
        return;
      }

      emitChange('templates');
      res.json(success(config.nodeId, { listing: updated }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── POST /v1/templates/:id/suspend — Suspend listed template (operator) ──
  router.post('/v1/templates/:id/suspend', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;

    try {
      const listing = await storage.getTemplateListing(id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }
      if (listing.status !== 'listed') {
        res.status(400).json(error(config.nodeId, 'INVALID_STATUS', `Cannot suspend a listing with status "${listing.status}". Only listed templates can be suspended.`));
        return;
      }

      const reviewedBy = await resolveGhii(storage, req.auth!.owner, config);
      const now = new Date().toISOString();
      // openapi.yaml names the field `reason`, and the admin page sends it; the route read only
      // `comment`, so every suspension lost its reason. `comment` stays readable for older callers.
      const { reason, comment } = req.body ?? {};
      const why = typeof reason === 'string' && reason ? reason : typeof comment === 'string' && comment ? comment : undefined;

      const updated = await storage.updateTemplateListing(id, {
        status: 'suspended',
        reviewedBy,
        reviewedAt: now,
        reviewComment: why,
        updatedAt: now,
      });

      emitChange('templates');
      res.json(success(config.nodeId, { listing: updated }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── POST /v1/templates/:id/relist — Put a suspended listing back (operator) ──
  //
  // Suspending was one-way: nothing set a listing back to `listed`, and `approve` takes only
  // pending_review, so an operator who suspended something by mistake had no way back and the
  // listing's owner had to publish a new one, losing its reviews and its install count with it.
  router.post('/v1/templates/:id/relist', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;

    try {
      const listing = await storage.getTemplateListing(id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }
      if (listing.status !== 'suspended') {
        res.status(400).json(error(config.nodeId, 'INVALID_STATUS', `Cannot relist a listing with status "${listing.status}". Only suspended templates can be put back.`));
        return;
      }

      const reviewedBy = await resolveGhii(storage, req.auth!.owner, config);
      const now = new Date().toISOString();
      const { comment } = req.body ?? {};

      const updated = await storage.updateTemplateListing(id, {
        status: 'listed',
        reviewedBy,
        reviewedAt: now,
        reviewComment: comment ?? undefined,
        updatedAt: now,
      });

      emitChange('templates');
      res.json(success(config.nodeId, { listing: updated }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── GET /v1/templates/:id — Single listing with reviews/discussions ─
  router.get('/v1/templates/:id', async (req, res) => {
    const id = req.params.id as string;

    try {
      const listing = await storage.getTemplateListing(id);
      const reader = await readerOf(req);
      if (!listing || !listingOpenTo(listing, reader)) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      const [reviewsResult,discussionsResult] = await Promise.all([
        storage.getReviewsByListing(id, 10, 0),
        storage.getDiscussionsByListing(id, 20, 0),
      ]);

      res.json(success(config.nodeId, {
        listing: listingFor(listing, reader),
        reviews: reviewsResult.reviews,
        discussions: discussionsResult.discussions,
      }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── PATCH /v1/templates/:id — Update listing ───────────────────────
  // packages:publish, the word that publishes a listing; app:write is the one this route asked before.
  router.patch('/v1/templates/:id', requireAuth(), requireAnyScope('packages:publish', 'app:write'), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;

    try {
      const listing = await listingHere(req, id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      // Must be the publisher or an operator
      if (listing.publishedBy !== owner && !(await operatorOverride(storage, config, req.auth,
        { ownerOf: listing.publishedBy, area: 'template', action: 'update', subject: listing.title }))) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the publisher or an operator can update this listing'));
        return;
      }

      const problem = firstProblem(ListingFieldsSchema.safeParse(req.body ?? {}));
      if (problem) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', problem));
        return;
      }
      const { title, description, screenshots, category, tags } = req.body ?? {};
      const changes: ListingChanges = {};
      if (title !== undefined) changes.title = title;
      if (description !== undefined) changes.description = description;
      if (screenshots !== undefined) changes.screenshots = screenshots;
      if (category !== undefined) changes.category = category;
      if (tags !== undefined) changes.tags = tags;

      // The text an operator approved stays in the gallery until an operator approves the new one.
      const edited = await editListing(storage, id, changes, await isOperatorCaller(storage, req.auth));
      if (!edited.listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }
      emitChange('templates');
      res.json(success(config.nodeId, { listing: edited.listing, ...(edited.waits ? { waiting_for_review: true } : {}) }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── DELETE /v1/templates/:id — Remove listing ──────────────────────
  router.delete('/v1/templates/:id', requireAuth(), requireAnyScope('packages:publish', 'app:manage'), async (req, res) => {
    const id = req.params.id as string;
    const owner = req.auth!.owner;

    try {
      const listing = await listingHere(req, id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      // Must be the publisher or an operator
      if (listing.publishedBy !== owner && !(await operatorOverride(storage, config, req.auth,
        { ownerOf: listing.publishedBy, area: 'template', action: 'delete', subject: listing.title }))) {
        res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Only the publisher or an operator can delete this listing'));
        return;
      }

      await storage.deleteTemplateListing(id);
      emitChange('templates');
      res.json(success(config.nodeId, { deleted: true }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── POST /v1/templates/:id/review — Add/update review ──────────────
  router.post('/v1/templates/:id/review', requireAuth(), requireScope('social:write'), async (req, res) => {
    if (!config.templateReviewsEnabled) {
      res.status(403).json(error(config.nodeId, 'DISABLED', 'Reviews are switched off on this server. Whoever runs it can turn them on.'));
      return;
    }

    const listingId = req.params.id as string;
    const owner = req.auth!.owner;
    // The author key must be the owner's GHII, the same resolver the earlier handlers use — not the
    // raw `sub`, which is a bare name on an owner session and an agent GAII on an agent, so the same
    // person would post under two identities and their UNIQUE(listingId, authorGhii) review would
    // double (audit AI-triage 2026-08-23, invariant 1).
    const authorGhii = await resolveGhii(storage, owner, config);

    const { rating, comment } = req.body ?? {};

    if (typeof rating !== 'number' || !Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'rating must be an integer between 1 and 5'));
      return;
    }
    if (typeof comment !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'comment must be a string'));
      return;
    }

    try {
      // Verify listing exists
      const listing = await storage.getTemplateListing(listingId);
      if (!listing || !listingOpenTo(listing, await readerOf(req))) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      // Check if user already reviewed this listing
      const existing = await storage.getReviewByAuthor(listingId, authorGhii);

      if (existing) {
        // Update existing review
        const updated = await storage.updateReview(existing.id, { rating, comment });
        await storage.recalculateRating(listingId);
        emitChange('templates');
        res.json(success(config.nodeId, { review: updated }));
      } else {
        // Create new review
        const now = new Date().toISOString();
        const review: TemplateReview = {
          id: randomUUID(),
          listingId,
          authorGhii,
          authorName: owner,
          rating,
          comment,
          createdAt: now,
        };
        const created = await storage.addReview(review);
        await storage.recalculateRating(listingId);
        emitChange('templates');
        res.status(201).json(success(config.nodeId, { review: created }));
      }
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── GET /v1/templates/:id/reviews — List reviews ───────────────────
  router.get('/v1/templates/:id/reviews', async (req, res) => {
    if (!config.templateReviewsEnabled) {
      res.json(success(config.nodeId, { reviews: [], total: 0 }));
      return;
    }

    const listingId = req.params.id as string;
    const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string, 10) || 0, 0);

    try {
      // The reviews of a listing this reader may not see answer as those of an id that does not exist.
      const listing = await storage.getTemplateListing(listingId);
      if (!listing || !listingOpenTo(listing, await readerOf(req))) {
        res.json(success(config.nodeId, { reviews: [], total: 0 }));
        return;
      }
      const result = await storage.getReviewsByListing(listingId, limit, offset);
      res.json(success(config.nodeId, { reviews: result.reviews, total: result.total }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── POST /v1/templates/:id/discussion — Add discussion message ─────
  router.post('/v1/templates/:id/discussion', requireAuth(), requireScope('social:write'), async (req, res) => {
    if (!config.templateDiscussionsEnabled) {
      res.status(403).json(error(config.nodeId, 'DISABLED', 'Discussions are switched off on this server. Whoever runs it can turn them on.'));
      return;
    }

    const listingId = req.params.id as string;
    const owner = req.auth!.owner;
    // The author key must be the owner's GHII, the same resolver the earlier handlers use — not the
    // raw `sub`, which is a bare name on an owner session and an agent GAII on an agent, so the same
    // person would post under two identities and their UNIQUE(listingId, authorGhii) review would
    // double (audit AI-triage 2026-08-23, invariant 1).
    const authorGhii = await resolveGhii(storage, owner, config);

    const { message, parentId } = req.body ?? {};

    if (!message || typeof message !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'message must be a non-empty string'));
      return;
    }

    try {
      // Verify listing exists
      const listing = await storage.getTemplateListing(listingId);
      if (!listing || !listingOpenTo(listing, await readerOf(req))) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      const now = new Date().toISOString();
      const discussion: TemplateDiscussion = {
        id: randomUUID(),
        listingId,
        authorGhii,
        authorName: owner,
        message,
        parentId: parentId ?? undefined,
        createdAt: now,
      };

      const created = await storage.addDiscussion(discussion);
      emitChange('templates');
      res.status(201).json(success(config.nodeId, { discussion: created }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── GET /v1/templates/:id/discussions — List discussions ────────────
  router.get('/v1/templates/:id/discussions', async (req, res) => {
    if (!config.templateDiscussionsEnabled) {
      res.json(success(config.nodeId, { discussions: [], total: 0 }));
      return;
    }

    const listingId = req.params.id as string;
    const limit = Math.min(Math.max(parseInt(req.query.limit as string, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset as string, 10) || 0, 0);

    try {
      const listing = await storage.getTemplateListing(listingId);
      if (!listing || !listingOpenTo(listing, await readerOf(req))) {
        res.json(success(config.nodeId, { discussions: [], total: 0 }));
        return;
      }
      const result = await storage.getDiscussionsByListing(listingId, limit, offset);
      res.json(success(config.nodeId, { discussions: result.discussions, total: result.total }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  // ── PATCH /v1/templates/:id/featured — Toggle featured (operator) ──
  router.patch('/v1/templates/:id/featured', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    const { featured } = req.body ?? {};

    if (typeof featured !== 'boolean') {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'featured must be a boolean'));
      return;
    }

    try {
      const listing = await storage.getTemplateListing(id);
      if (!listing) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Template listing not found'));
        return;
      }

      const updated = await storage.updateTemplateListing(id, {
        featured,
        updatedAt: new Date().toISOString(),
      });
      emitChange('templates');
      res.json(success(config.nodeId, { listing: updated }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'INTERNAL', (err as Error).message));
    }
  });

  return router;
}
