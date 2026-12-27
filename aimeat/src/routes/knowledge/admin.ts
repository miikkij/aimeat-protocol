/**
 * @file src/routes/knowledge/admin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-facing knowledge package routes — list all packages for review, import
 *   system knowledge, delete a package, submit an operator review, plus the per-package reviews
 *   list. Extracted from src/routes/knowledge.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-27 — The operator's delete is a decision on a node with moderation.binding_decisions: it needs a
 *     reason and the owner is told (consumer accounts phase 5, row 10).
 *   2026-12-13 — The operator's delete and review find the package in every namespace by the rule the
 *     public read uses (findPackageCopy), so a package imported in person is in reach and a younger
 *     record of an agent at its key takes no action (F-21dd9ee1de). A review names the namespace of the
 *     copy it was made on (subjectGaii), and GET /v1/knowledge/:id/reviews gives a caller only the
 *     reviews of its own account's package (reviewsOfOwnPackage, F-cb6e888508). restrict sets the
 *     package's audience to its owner as well, so a package shared with members or an organism is hidden
 *     from them too (C4). The review writes the manifest on the version it changes (setMemoryIfVersion,
 *     reviewedManifest), so an owner's change landing meanwhile is kept (C10) (security review
 *     2026-12-13).
 *   v1.8.0 — 2026-11-28 — POST /v1/admin/knowledge/import writes the manifest and entries through
 *     writeMemoryRecord after one measure of the memory ceilings over the package
 *     (services/knowledge/package-write.ts); an entry over the value ceiling is 413 QUOTA_EXCEEDED and
 *     nothing is stored (secaudit2026nov26).
 *   2026-11-25 — The manifest validator is imported from services/knowledge-record/manifest-validator.ts.
 *   v1.7.1 — 2026-10-27 — GET /v1/knowledge/:id/reviews answers a caller who is not the operator only
 *     when the caller's account holds the oldest copy of the package's manifest key: another account's
 *     record written at the same key read the operator's review (secaudit2026oct26,
 *     GET-reviews:mine-by-global-manifest-key; services/knowledge-review-reach.ts).
 *   v1.7.1 — 2026-10-27 — The operator's delete and review act on the copy the package's importer wrote
 *     (firstPackageCopy), not on whichever copy the store lists first (secaudit2026oct26).
 *   v1.7.0 — 2026-10-13 — The operator's import writes sharing.toll_morsels, the 4.0.0 name of the
 *     pacing amount (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.6.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): memory:read on GET /v1/knowledge/:id/reviews. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.5.0 — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail. The operator routes ask requireOperator (askOperator with operator:admin) (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/knowledge.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — review-list / delete / find batch the per-agent scans (listMemoryForOwners)
 *   v1.2.0 — 2026-09-04 — GET /v1/knowledge/:id/reviews answers about the caller's OWN packages, or
 *     to an operator. It was requireAuth() alone, so any principal read the operator's moderation
 *     record for any package id on the node. The check is ownership rather than a scope word — a
 *     scope would still have served every package to everyone holding it — and it is bounded to the
 *     caller's own fleet, two indexed reads, rather than the node-wide scan the operator delete does.
 *     A package imported by the person's agent stays readable by the person, because both resolve to
 *     one owner. The refusal is the same 404 a missing package gets: whether a package exists is not
 *     something this door should confirm to a stranger.
 *   v1.3.0 — 2026-09-12 — The list carries `paging` and `facets`, and the gathering moves to
 *     services/knowledge-overview.ts. The count was always returned and never read: the page showed
 *     the first twenty of however many there were. The facets are where the data's own two defects
 *     become visible — one person under two spellings, and a maturity word this node never defined.
 *   v1.4.0 — 2026-09-12 — The operator's import runs the SAME schema the agent's does; it checked
 *     the name and the content type and wrote the rest unvalidated, which is how `maturity` outside
 *     the declared three reached the catalogue. Review and delete search the operator's own
 *     namespace as well as the agents': the operator could not act on a package they had created,
 *     because those two lookups read agents alone while the list always read both.
 *   v1.4.1 — 2026-09-29 — TARGET-082 V4: GET /v1/admin/knowledge hands buildKnowledgeOverview() the
 *     operator's classification reader (readerFor).
 */
import type { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import type { AimeatConfig } from '../../config.js';
import type { Storage, KnowledgeManifest, MemoryRecord, OperatorReviewRecord, OperatorReviewAction } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import type { KnowledgeHelpers } from './helpers.js';
import { findPackageCopy } from '../../services/knowledge-record/package-copy.js';
import { deletePackageCopy } from '../../services/knowledge/delete-package.js';
import { actDone, actGate } from '../../services/moderation/decision.js';
import { CAS_ATTEMPTS } from '../../services/record-cas.js';
import { validateManifest } from '../../services/knowledge-record/manifest-validator.js';
import { buildKnowledgeOverview, DEFAULT_PER_PAGE } from '../../services/knowledge/overview.js';
import { readerFor } from '../../services/classification/reader.js';
import { isOperatorCaller } from '../../services/operator/override.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { reviewsOfOwnPackage } from '../../services/knowledge-record/review-reach.js';
import { writePackageRecords } from '../../services/knowledge/package-write.js';
import { callerOf } from '../../middleware/caller.js';
import { isForeignPrincipal } from '../../utils/gaii.js';
import { OPERATOR_ADMIN_SCOPE } from '../../utils/scope-coverage.js';

/** The manifest record as the operator's review action leaves it, one version on from `current`. */
function reviewedManifest(current: MemoryRecord, action: OperatorReviewAction, now: string): MemoryRecord {
  const next: MemoryRecord = { ...current, updatedAt: now, version: current.version + 1 };
  const value = { ...(current.value as KnowledgeManifest) };
  value.sharing = { ...value.sharing };
  switch (action) {
    case 'approve':
      next.flagCount = 0;
      break;
    case 'flag':
      next.flagCount = (current.flagCount ?? 0) + 5;
      break;
    case 'delist':
      value.sharing.catalog_listed = false;
      next.value = value;
      break;
    case 'restrict':
      // The audience too: the readers of a package shared with members or an organism admit by the
      // manifest's sharing.audience, not by the record's visibility, so a restricted package stayed
      // open to them (security review 2026-12-13, coherence C4).
      next.visibility = 'private';
      value.sharing.catalog_listed = false;
      value.sharing.audience = 'owner';
      next.value = value;
      break;
    case 'note':
      break;
  }
  return next;
}

export function registerAdminRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  helpers: KnowledgeHelpers,
): void {
  const { resolve } = helpers;

  /* ── GET /v1/admin/knowledge — the operator's list, the SHAPE of the collection, and the count ──
   *
   * THE COUNT IS THE POINT. This route has always paginated and always returned `total`; the page
   * asked for page one, read only `packages`, and showed the first twenty of however many there
   * were. On a moderation surface that is the one failure it cannot have, so `page` now carries
   * number, per_page, total and pages together and nothing has to infer them.
   *
   * `facets` is the other half: by author, by kind, by how finished, counted over EVERYTHING that
   * matched rather than over the page. It is where two defects in the data become visible — one
   * person stored under two spellings, and a maturity word this node does not define.
   * → services/knowledge/overview.ts
   */
  router.get('/v1/admin/knowledge', requireAuth(), requireOperator(storage), async (req, res) => {
    const str = (k: string) => (typeof req.query[k] === 'string' ? req.query[k] as string : undefined);
    const data = await buildKnowledgeOverview(config, storage, resolve(req), readerFor({ storage, config }, req.auth), {
      page: parseInt(str('page') || '1'),
      perPage: parseInt(str('limit') || String(DEFAULT_PER_PAGE)),
      flagged: req.query.flagged === 'true',
      ...(str('author') ? { author: str('author') } : {}),
      ...(str('author_key') ? { authorKey: str('author_key') } : {}),
      ...(str('content_type') ? { contentType: str('content_type') } : {}),
      ...(str('q') ? { q: str('q') } : {}),
    });
    // The old flat fields stay beside the new ones: this list has other readers, and none of them
    // should have to learn a new shape to keep working.
    const paging = data.paging as { number: number; per_page: number; total: number };
    res.json(success(config.nodeId, {
      ...data,
      total: paging.total,
      page: paging.number,
      per_page: paging.per_page,
    }));
  });

  /* ── POST /v1/admin/knowledge/import — Operator creates system knowledge ── */
  router.post('/v1/admin/knowledge/import', requireAuth(), requireOperator(storage), async (req, res) => {
    const operatorGaii = resolve(req);
    const ownerName = req.auth!.owner as string;
    const { name, content_type, tags, maturity, visibility, catalog_listed, entries } = req.body;

    if (!name || typeof name !== 'string') {
      res.status(400).json(error(config.nodeId, 'INVALID_NAME', 'Package name is required'));
      return;
    }

    const validTypes = ['idea', 'research', 'plan', 'dataset', 'document', 'tutorial', 'collection', 'article', 'story', 'fiction'];
    if (!content_type || !validTypes.includes(content_type)) {
      res.status(400).json(error(config.nodeId, 'INVALID_TYPE', `content_type must be one of: ${validTypes.join(', ')}`));
      return;
    }

    if (!entries || !Array.isArray(entries) || entries.length === 0) {
      res.status(400).json(error(config.nodeId, 'NO_ENTRIES', 'At least one entry is required'));
      return;
    }

    const packageId = uuidv4();
    const now = new Date().toISOString();
    const manifestKey = `packages/${packageId}/manifest`;
    const parsedTags = (typeof tags === 'string' ? tags.split(',').map((t: string) => t.trim()).filter(Boolean) : (tags || [])) as string[];
    const entryVisibility: MemoryRecord['visibility'] = visibility === 'operator' ? 'private' : 'public';

    const manifest: KnowledgeManifest = {
      type: 'knowledge-package',
      name,
      version: '1.0.0',
      author: ownerName,
      content_type: content_type as KnowledgeManifest['content_type'],
      tags: parsedTags,
      language: 'en',
      maturity: maturity || 'published',
      synthesis: { level: 'original', description: 'System knowledge created by operator' },
      references: [],
      entries: entries.map((e: { title?: string }, i: number) => ({
        key: `packages/${packageId}/entry-${i}`,
        title: e.title || `Entry ${i + 1}`,
        visibility: entryVisibility as 'public' | 'private' | 'owner',
      })),
      links: [],
      sharing: {
        catalog_listed: catalog_listed ?? (visibility !== 'operator'),
        allow_clone: visibility !== 'operator',
        toll_morsels: 0,
      },
      created: now,
      updated: now,
    };

    // THE SAME SCHEMA THE AGENT'S IMPORT PASSES. This door checked the name and the content type
    // and then wrote whatever it had assembled, so `maturity` outside draft | review | published
    // went straight into the catalogue — while the unprivileged door refused it with the field
    // named. The privileged path being the unvalidated one is the wrong way round: an operator's
    // mistake lands with the node's own authority behind it.
    if (!validateManifest(manifest)) {
      res.status(400).json(error(config.nodeId, 'SCHEMA_VALIDATION',
        'The description file for this package has something wrong in it. The details below say which part.',
        undefined, validateManifest.errors));
      return;
    }

    // The manifest and each entry through the shared memory writer, after one measure of the memory
    // ceilings over all of them (services/knowledge/package-write.ts): this route wrote with
    // storage.setMemory, past the value-size and key ceilings and the byte budget (secaudit2026nov26).
    // requireOperator asked operator:admin, so that is the word the writes are authorised by.
    const who = callerOf(req, config.nodeId, storage);
    const entryTags = ['knowledge-entry', 'system-knowledge', content_type, ...parsedTags];
    const written = await writePackageRecords({ storage, config }, {
      ...who.principalView, targetGaii: operatorGaii, federated: isForeignPrincipal(req.auth),
    }, [
      { key: manifestKey, value: manifest, visibility: entryVisibility, tags: ['knowledge-package', 'system-knowledge', content_type, ...parsedTags] },
      ...entries.map((e: { title?: string; content?: string }, i: number) => ({
        key: `packages/${packageId}/entry-${i}`, value: { title: e.title || `Entry ${i + 1}`, body: e.content || '' }, visibility: entryVisibility, tags: entryTags,
      })),
    ], 'rest.admin_knowledge_import', OPERATOR_ADMIN_SCOPE);
    if (!written.ok) {
      res.status(written.status).json(error(config.nodeId, written.code, written.message, undefined, written.details));
      return;
    }
    const createdEntries = manifest.entries.map(e => e.key);

    res.status(201).json(success(config.nodeId, {
      package_id: packageId,
      manifest_key: manifestKey,
      entries_created: createdEntries.length,
      visibility,
      catalog_listed: manifest.sharing.catalog_listed,
    }));
    emitChange('knowledge');
  });

  /* ── DELETE /v1/admin/knowledge/:id — Operator deletes a package ── */
  router.delete('/v1/admin/knowledge/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    const packageId = req.params.id as string;
    const manifestKey = `packages/${packageId}/manifest`;

    // Every namespace a package can be stored in (each account's own, each agent's, the operator's
    // among them), and of the records at the key the copy the package's importer wrote: the rule the
    // public read uses (services/knowledge-record/package-copy.ts). This read agents and the operator alone, so
    // a package imported in person answered 404 while it was served to everyone, and a younger record of
    // an agent at its key was deleted instead (security review 2026-12-13, F-21dd9ee1de).
    const hit = await findPackageCopy(storage, config.nodeId, manifestKey);

    if (hit) {
      const reason = (req.body as { reason?: unknown } | undefined)?.reason ?? req.query.reason;
      const target = { type: 'knowledge' as const, id: `${hit.ownerGaii}::${packageId}`, owner: hit.ownerGaii };
      const held = await actGate({ storage, config }, req.auth!, target, 'delete', reason);
      if (held) {
        res.status(held.status).json(error(config.nodeId, held.code, held.message));
        return;
      }
      // The manifest and all entries under the owning identity (services/knowledge/delete-package.ts).
      await deletePackageCopy(storage, hit.ownerGaii, packageId);
      await actDone({ storage, config }, req.auth!, target, 'delete', reason);
    }

    if (!hit) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found'));
      return;
    }

    res.json(success(config.nodeId, { deleted: packageId }));
    emitChange('knowledge');
  });

  /* ── POST /v1/admin/knowledge/:id/review — Operator reviews a package ── */
  router.post('/v1/admin/knowledge/:id/review', requireAuth(), requireOperator(storage), async (req, res) => {
    const operatorGaii = resolve(req);
    const packageId = req.params.id as string;
    const { reason, custom_text, action: reviewAction } = req.body;

    const validReasons = ['routine_review', 'legal_compliance', 'community_report', 'content_quality', 'storage_issue', 'custom'];
    const validActions = ['approve', 'flag', 'delist', 'restrict', 'note'];

    if (!reason || !validReasons.includes(reason)) {
      res.status(400).json(error(config.nodeId, 'INVALID_REASON', `reason must be one of: ${validReasons.join(', ')}`));
      return;
    }
    if (!reviewAction || !validActions.includes(reviewAction)) {
      res.status(400).json(error(config.nodeId, 'INVALID_ACTION', `action must be one of: ${validActions.join(', ')}`));
      return;
    }

    const manifestKey = `packages/${packageId}/manifest`;

    // The package by the rule the public read uses, in every namespace (as the delete above).
    const manifest: MemoryRecord | null = await findPackageCopy(storage, config.nodeId, manifestKey);

    if (!manifest) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found'));
      return;
    }

    const now = new Date().toISOString();

    // Create review record. It names the namespace of the copy it was made on, so it stays with that
    // package and never passes to whoever holds the key after the package is deleted
    // (services/knowledge-record/review-reach.ts, security review 2026-12-13, F-cb6e888508).
    const review: OperatorReviewRecord = {
      id: uuidv4(),
      packageId: manifestKey,
      subjectGaii: manifest.ownerGaii,
      operatorGaii,
      reason: reason as OperatorReviewRecord['reason'],
      customText: custom_text,
      action: reviewAction as OperatorReviewAction,
      timestamp: now,
    };
    await storage.createReview(review);

    // Create audit entry (transparent to package owner)
    await storage.addConsentAuditEntry({
      id: uuidv4(),
      consentId: 'operator-review',
      ownerGaii: manifest.ownerGaii,
      accessorGaii: operatorGaii,
      memoryKey: manifestKey,
      action: 'read' as const,
      timestamp: now,
      allowed: true,
    });

    // Apply the action to the package, on the version of the manifest it is applied to: the read above
    // was a bulk read, and an owner's change of the manifest that landed before this write was lost to
    // it (security review 2026-12-13, coherence C10). On a conflict the action runs again on a fresh read.
    for (let attempt = 0; ; attempt++) {
      const current = await storage.getMemory(manifest.ownerGaii, manifestKey);
      if (!current) break;
      if (await storage.setMemoryIfVersion(reviewedManifest(current, reviewAction as OperatorReviewAction, now), current.version)) break;
      if (attempt + 1 >= CAS_ATTEMPTS) throw new Error(`${manifestKey} changed under every one of ${CAS_ATTEMPTS} attempts; try again`);
    }

    res.json(success(config.nodeId, {
      review_id: review.id,
      action: reviewAction,
      reason,
      package_id: packageId,
    }));
    emitChange('knowledge');
  });

  /* ── GET /v1/knowledge/:id/reviews — List operator reviews for a package ── */
  // The one route in this file that is not operator-only, and it must not be: a person whose package
  // was actioned deserves to read why, and e2e-knowledge asserts exactly that ("Package owner can see
  // operator reviews", through the AGENT that imported it). What it must not be is what it was —
  // requireAuth() alone, so any principal read the operator's moderation record for ANY package id on
  // the node, other people's included, with nothing in the chain asking who was calling.
  //
  // The gate is ownership, not a scope word: a scope would still have served every package to
  // everyone holding it. Bounded to the CALLER'S OWN fleet rather than the node's — the operator's
  // delete route above scans every agent on the node to find a package, which is fine once for a
  // moderator and wrong on a read anyone can make. Two indexed reads: the owner's agents, then one
  // keyed lookup across that owner's identities. A package imported by the person's agent is read by
  // the person's browser session and by that agent alike, because both resolve to the same owner.
  router.get('/v1/knowledge/:id/reviews', requireAuth(), requireRestScope('memory:read'), async (req, res) => {
    const packageId = req.params.id as string;
    const manifestKey = `packages/${packageId}/manifest`;

    let reviews: OperatorReviewRecord[];
    if (await isOperatorCaller(storage, req.auth)) {
      reviews = await storage.listReviews(manifestKey);
    } else {
      const owner = req.auth!.owner;
      const identities = [`${owner}@${config.nodeId}`, ...(await storage.getAgentsByOwner(owner)).map(a => a.gaii)];
      // The package is the copy its import made first; a record another account writes at the same
      // key is younger and reads no review (secaudit2026oct26). Of the reviews, the caller reads those
      // made on its own account's package: a review stays with the package it was made for once that
      // package is deleted (services/knowledge-record/review-reach.ts, security review 2026-12-13, F-cb6e888508).
      const own = await reviewsOfOwnPackage(storage, manifestKey, identities);
      if (!own) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such package.'));
        return;
      }
      reviews = own;
    }

    res.json(success(config.nodeId, {
      reviews: reviews.map(r => ({
        id: r.id,
        reason: r.reason,
        action: r.action,
        custom_text: r.customText,
        timestamp: r.timestamp,
      })),
      count: reviews.length,
    }));
  });
}
