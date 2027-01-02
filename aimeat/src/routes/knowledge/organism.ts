/**
 * @file src/routes/knowledge/organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Organism-facing knowledge package routes — contribute a package to an organism,
 *   list packages shared with an organism, and read a package's reputation/quality signals.
 *   Extracted from src/routes/knowledge.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — GET /v1/knowledge/organism/:id reads the agents of the active members, not every agent
 *     of the node. The list is the same.
 *   2026-12-27 — clone_count leaves out a clone kept from the public (consumer accounts phase 5).
 *   2026-12-13 — The reputation's clone_count counts the derived-from rows the clone route wrote, not a
 *     derived-from link any package adds (security review 2026-12-13, F-b46ff1cfaf).
 *   2026-12-13 — The reputation read's last review is one made on the caller's own account's package
 *     (reviewsOfOwnPackage): a review of a deleted package no longer passes to whoever holds its key
 *     later (security review 2026-12-13, F-cb6e888508).
 *   2026-12-13 — POST /v1/knowledge/:id/contribute grants through ensureConsentGranted: a second
 *     contribute of the same package writes no second share, and a new share leaves its grant row in the
 *     trail and its event in the person's feed (coherence review C1, C2). GET /v1/knowledge/organism/:id
 *     reads the active members' own shares too, not only their agents' (coherence review C3).
 *   2026-11-28 — GET /v1/knowledge/organism/:id lists a contributed package only while its author's
 *     account is an active member of the organism (secaudit2026nov26 F5, stored shares).
 *   2026-11-28 — POST /v1/knowledge/:id/contribute asks services/knowledge/organism-contribute.ts, the
 *     check the import's organism share asks too; the answers are unchanged (secaudit2026nov26 F2).
 *   2026-10-31 — Both organism routes admit an active member only; an invited or banned owner is
 *     answered 403 NOT_MEMBER (secaudit2026oct31w2 round 10, f-2026aug-organisms-workspaces-2).
 *   2026-10-27 — The reputation read shows the last review only to the account that holds the oldest
 *     copy of the package's manifest key, as the reviews read does (secaudit2026oct26).
 *   2026-10-19 — POST /v1/knowledge/:id/contribute adds the organism tag on the manifest's version
 *     (record-cas.ts updateMemoryRecord), where it wrote back the manifest it had read (check:atomic-writes).
 *   2026-10-15 — GET /v1/knowledge/:id/reputation reads the manifest by helpers.ts findReadableManifest
 *     and names the last review only to the package owner (feature-list audit 207).
 *   2026-10-13 — GET /v1/knowledge/organism/:id answers a contributed manifest's pacing amount as
 *     sharing.toll_morsels (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): memory:write on POST /v1/knowledge/:id/contribute. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   2026-10-12 — The contribution consent's reach is `local`, the name `private` now has (Core 2026-11 AUTHZ-18).
 *   2026-09-29 — TARGET-082 V4: GET /v1/knowledge/organism/:id passes the contributed manifests
 *     through the caller's classification reader (readerFor, reader.show) before they are listed.
 *   2026-09-28 — Both organism routes refuse an agent the organism does not admit (agentAccess 'listed').
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/knowledge.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — organism-packages + reputation batch the per-agent scans (listConsentsForAgents / listMemoryForOwners)
 */
import type { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, KnowledgeManifest, MemoryRecord } from '../../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { emitChange } from '../../services/event-bus.js';
import type { KnowledgeHelpers } from './helpers.js';
import { agentBarredMessage, barredAgentFor } from '../../services/place/agent-access.js';
import { organismContributeRefusal } from '../../services/knowledge/organism-contribute.js';
import { resolveIdentity, localAccountName } from '../../utils/gaii.js';
import { authorIsActiveMember } from '../../services/knowledge-record/audience.js';
import { updateMemoryRecord, UNCHANGED } from '../../services/record-cas.js';
import { readerFor } from '../../services/classification/reader.js';
import { classificationWarningOf } from '../../services/classification/present-memory.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { presentKnowledgeManifest } from '../../services/morsel/toll-morsels-names.js';
import { reviewsOfOwnPackage } from '../../services/knowledge-record/review-reach.js';
import { linkSourceCopies, isCloneRow } from '../../services/knowledge/package-links.js';
import { packageWithheld } from '../../services/knowledge-record/package-copy.js';
import { ensureConsentGranted } from '../../services/consent/write.js';

export function registerOrganismRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  helpers: KnowledgeHelpers,
): void {
  const { resolve, findReadableManifest } = helpers;

  /* ── POST /v1/knowledge/:id/contribute — Contribute a package to an organism ── */
  router.post('/v1/knowledge/:id/contribute', requireAuth(), requireRestScope('memory:write'), requireRole('agent'), async (req, res) => {
    const ownerGaii = resolve(req);
    const ghii = req.auth!.owner as string;
    const packageId = req.params.id as string;
    const { organism_id } = req.body;

    if (!organism_id) {
      res.status(400).json(error(config.nodeId, 'MISSING_FIELDS', 'organism_id is required'));
      return;
    }

    // The organism exists, the caller's account is an active member and the organism admits the
    // calling agent: services/knowledge/organism-contribute.ts, which the import's organism share asks too.
    const checked = await organismContributeRefusal(storage, organism_id, ghii, resolveIdentity(req.auth!, config.nodeId));
    if (checked.refusal) {
      res.status(checked.refusal.status).json(error(config.nodeId, checked.refusal.code, checked.refusal.message));
      return;
    }
    const { organism } = checked;

    // Verify the package exists and belongs to the requester
    const manifestKey = `packages/${packageId}/manifest`;
    const manifest = await storage.getMemory(ownerGaii, manifestKey);
    if (!manifest) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found'));
      return;
    }

    // The consent for the organism, once: a second contribute finds it in place and writes no second
    // row (C2). A new one leaves its grant row in the trail and its event in the person's feed (C1).
    await ensureConsentGranted({ storage, config }, ownerGaii, {
      ownerGaii,
      dataPattern: `packages/${packageId}/*`,
      recipient: `organism.${organism_id}`,
      purpose: `Knowledge package contributed to organism: ${organism.name || organism_id}`,
    });

    // Tag the manifest with the organism: on the stored manifest's version (record-cas.ts), so a
    // contribution to another organism at the same moment keeps its tag.
    await updateMemoryRecord(storage, ownerGaii, manifestKey, (rec) => {
      const existingTags = rec?.tags || [];
      return !rec || existingTags.includes(`organism:${organism_id}`) ? UNCHANGED : { tags: [...existingTags, `organism:${organism_id}`] };
    });

    res.status(201).json(success(config.nodeId, {
      package_id: packageId,
      organism_id,
      contributed: true,
    }));
    emitChange('knowledge');
  });

  /* ── GET /v1/knowledge/organism/:id — List packages shared with an organism ── */
  router.get('/v1/knowledge/organism/:id', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const ghii = req.auth!.owner as string;
    const organismId = req.params.id as string;

    // Verify membership: an active one, as above.
    const membership = await storage.getMembership(organismId, ghii);
    if (!membership || membership.status !== 'active') {
      res.status(403).json(error(config.nodeId, 'NOT_MEMBER', 'You are not a member of this organism'));
      return;
    }
    const principal = resolveIdentity(req.auth!, config.nodeId);
    const barred = await barredAgentFor(storage, organismId, principal);
    if (barred) {
      res.status(403).json(error(config.nodeId, 'AGENT_NOT_ADMITTED', agentBarredMessage(barred, principal)));
      return;
    }

    // Find consents granted to this organism for package data — one IN query for the consents of the
    // active members' agents, and the members' own: a person who imports in person files the share
    // under their GHII, which members read through but this list never named (coherence review C3;
    // services/catalogue/directory.ts read the same on 2026-09-08). Only an active member's share counts
    // (below), so no other account's agents are read. The agents keep the order they were made in.
    const members = await storage.listMembers(organismId, { status: 'active' });
    const memberGhiis = members.map(m => (m.ghii.includes('@') ? m.ghii : `${m.ghii}@${config.nodeId}`));
    const memberAgents = Object.values(await storage.getAgentsByOwners([...new Set(members.map(m => localAccountName(m.ghii)))]))
      .flat()
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const holders = [...new Set([...memberAgents.map(a => a.gaii), ...memberGhiis])];
    const consentsByAgent = await storage.listConsentsForAgents(
      holders, { recipient: `organism.${organismId}`, status: 'active' },
    );
    const found: Array<{ record: MemoryRecord; contributedAt: string }> = [];

    for (const holder of holders) {
      const consents = consentsByAgent[holder] ?? [];
      // A share counts while its author's account is an active member, as a manifest's organism
      // audience does (services/knowledge-record/audience.ts): an import before 2026-11-28 granted the
      // consent without asking membership (F2), and a member who left takes their shares along
      // (secaudit2026nov26 F5).
      if (!consents.length || !(await authorIsActiveMember(storage, organismId, localAccountName(holder)))) continue;
      for (const consent of consents) {
        if (consent.dataPattern.startsWith('packages/') && consent.dataPattern.endsWith('/*')) {
          const prefix = consent.dataPattern.replace('/*', '/manifest');
          const manifest = await storage.getMemory(holder, prefix);
          if (manifest && (manifest.value as { type?: string })?.type === 'knowledge-package') {
            found.push({ record: manifest, contributedAt: consent.grantedAt });
          }
        }
      }
    }

    // Contributed manifests are their owners' content: what this caller is shown of them is the
    // classification reader's decision (TARGET-082). Order is kept. A manifest key is never on the
    // credential list, so reader.show on the pair is all presentMemories would do here.
    const shown = await readerFor({ storage, config }, req.auth)
      .show(found, f => memoryTarget(f.record.ownerGaii, f.record.key));
    const packages = shown.map(f => {
      const warning = classificationWarningOf(f);
      return {
        key: f.record.key,
        // A manifest stored before 4.0.0 answers sharing.morsel_price as sharing.toll_morsels.
        manifest: presentKnowledgeManifest(f.record.value),
        ownerGaii: f.record.ownerGaii,
        contributed_at: f.contributedAt,
        ...(warning ? { classificationWarning: warning } : {}),
      };
    });

    res.json(success(config.nodeId, { packages, count: packages.length }));
  });

  /* ── GET /v1/knowledge/:id/reputation — Get quality signals for a package ── */
  router.get('/v1/knowledge/:id/reputation', async (req, res) => {
    const packageId = req.params.id as string;
    const manifestKey = `packages/${packageId}/manifest`;

    // The manifest this caller may read, by the rule GET /v1/knowledge/:id uses: a public one of any
    // account, else the caller's own in any visibility. This read had a lookup of its own with no
    // visibility filter and over agents only, so an unlisted package answered to anybody with its id
    // and a package a person imported in person answered to nobody (feature-list audit 207).
    const readable = await findReadableManifest(req, manifestKey);
    const manifest = readable?.record ?? null;

    if (!manifest) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found'));
      return;
    }

    const value = manifest.value as KnowledgeManifest;

    // Count clones (derived-from links pointing to this package)
    // Only the rows the clone route wrote count (isCloneRow): any account's POST /link with the
    // relation derived-from raised the count (F-b46ff1cfaf, security review 2026-12-13).
    const incomingLinks = await storage.listLinks(manifestKey, { direction: 'incoming', relation: 'derived-from' });
    const linkSources = await linkSourceCopies(storage, config, incomingLinks);
    const cloneCount = incomingLinks.filter(l => {
      const source = linkSources.get(l);
      return isCloneRow(l, source, manifestKey) && !(source && packageWithheld(source));
    }).length;

    // Citation quality
    const refs = value.references || [];
    const verifiedCount = refs.filter(r => r.verified).length;
    const citationQuality = refs.length > 0 ? Math.round((verifiedCount / refs.length) * 100) : null;

    // Flag count (from memory record)
    const flagCount = manifest.flagCount ?? 0;

    // Reviews
    // The moderation record is the package owner's: the account that holds the oldest copy of the key,
    // as GET /v1/knowledge/:id/reviews decides it (services/knowledge-record/review-reach.ts, secaudit2026oct26).
    // Of those, the reviews made on that account's own package: a review stays with the package it was
    // made for once that package is deleted (security review 2026-12-13, F-cb6e888508).
    const reviews = !!readable?.own && !!req.auth ? (await reviewsOfOwnPackage(storage, manifestKey,
      [`${req.auth.owner}@${config.nodeId}`, ...(await storage.getAgentsByOwner(req.auth.owner)).map(a => a.gaii)])) ?? [] : [];
    const lastReview = reviews.length > 0 ? reviews[reviews.length - 1] : null;

    res.json(success(config.nodeId, {
      package_id: packageId,
      clone_count: cloneCount,
      flag_count: flagCount,
      citation_quality_percent: citationQuality,
      references_total: refs.length,
      references_verified: verifiedCount,
      synthesis_level: value.synthesis?.level,
      maturity: value.maturity,
      last_updated: value.updated || manifest.updatedAt,
      // The moderation record is the package owner's to see, as GET /v1/knowledge/:id/reviews rules.
      last_review: lastReview ? {
        action: lastReview.action,
        reason: lastReview.reason,
        timestamp: lastReview.timestamp,
      } : null,
    }));
  });
}
