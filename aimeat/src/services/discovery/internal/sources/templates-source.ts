/**
 * @file templates-source.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `templates` discovery source — surfaces agent-proposed app templates
 *   (`template.catalog.{id}.manifest` memory records, services/app/template-proposals.ts)
 *   as first-class `type: 'template'` entries. This file did NOT exist before AppDev KB
 *   Phase 6 despite earlier headers claiming otherwise — the prefix was only on the
 *   memory-source exclusion list with no writer. Own scope = the caller's owner identity
 *   set; public scope = public-visibility proposals (empty in v1 where proposals default
 *   private, live the day sharing flips visibility). Visibility-gated like memory hits.
 * @structure createTemplatesSource(storage, config) → DiscoverySource
 * @usage registry.register(createTemplatesSource(storage, config));
 * @version-history
 *   2027-01-02 — A proposal is asked the classification, as the list of public records asks it (Core DATA-27).
 *   2026-12-30 — A record is read through readTemplateProposal, each field in its own type and size
 *     (security review portion 98).
 *   2026-12-28 — The public scope leaves out the proposals of a closed account and those decided against
 *     (security review portion 85, C-5).
 *   2026-12-26 — The own scope answers the owner in person and a caller holding memory:read, never an
 *     ecosystem app, as GET /v1/appdev/templates and the memory source decide (security review portion 70).
 *     The public scope reads every level the node serves as public (publicLevelsServed, coherence C3).
 *   2026-12-23 — A query is matched by purpose (purpose-match.ts): a sentence finds the entry, best first.
 *   v1.1.0 — 2026-08-30 — A query narrows the proposals to the ones whose title, description or tags
 *     carry the words; they used to answer every search.
 *   v1.0.0 — 2026-07-19 — initial (AppDev KB Phase 6).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, MemoryRecord } from '../../../../storage/interface.js';
import type { DiscoveryContext, DiscoveryEntry, DiscoverySource, RawHit } from '../../types.js';
import { normalizeVisibility, toFullOwner } from '../../normalize.js';
import { TEMPLATE_PROPOSAL_KEY_RE, readTemplateProposal, type TemplateProposalManifest } from '../../../app/template-proposals.js';
import { cutText } from '../../../../utils/stored-value.js';
import { pickByPurpose } from '../../../text-match/purpose-match.js';
import { scopeIsCovered } from '../../../../utils/scope-coverage.js';
import { publicLevelsServed } from '../../../closed-node-level.js';
import { withoutWithheldRecords } from '../../../known/withheld.js';
import { memoryTarget } from '../../../classification/labels.js';

export const TEMPLATES_SOURCE_ID = 'templates';
const PREFIX = 'template.catalog.';
const MAX_LIMIT = 100;

interface TemplateHit { rec: MemoryRecord; m: TemplateProposalManifest }

export function createTemplatesSource(storage: Storage, config: AimeatConfig): DiscoverySource {
  return {
    id: TEMPLATES_SOURCE_ID,
    gating: 'visibility',

    async enumerate(ctx: DiscoveryContext): Promise<RawHit[]> {
      const limit = Math.min(ctx.filters.limit ?? 50, MAX_LIMIT);
      let records: MemoryRecord[];

      if (ctx.scope === 'public') {
        // Every level this node serves as public: 'members' too on a node that shows its content to
        // signed-in accounts only (services/closed-node-level.ts; security review portion 70, coherence C3).
        const pages = await Promise.all(publicLevelsServed(config).map(visibility => storage.listAllMemory({ prefix: PREFIX, visibility, limit, leaveOutWithheld: true })));
        records = withoutWithheldRecords(pages.flatMap(p => p.items));
      } else if (ctx.scope === 'own' && ctx.caller.ownerName) {
        // The proposals are the owner's private memory records. GET /v1/appdev/templates lists them on
        // memory:read, and the memory source keeps an ecosystem app to its own GEAI; until 2026-12-26
        // this source listed them to every caller with an owner name (security review portion 70,
        // F-a4689db21f).
        if (ctx.caller.isEcosystem) return [];
        if (!ctx.caller.isOwnerSession && !scopeIsCovered(ctx.caller.scopes, 'memory:read')) return [];
        // Proposals are written under the owner GHII (service invariant), so one listMemory
        // covers the owner set without an agent fan-out.
        const ownerGhii = `${ctx.caller.ownerName}@${config.nodeId}`;
        records = await storage.listMemory(ownerGhii, { prefix: PREFIX, tags: ['template'] });
      } else {
        return []; // shared scope: proposals are not workspace records
      }

      // readTemplateProposal is the one reader of these records; one whose value is no object is left out.
      // What the caller's classification reader does not show is no hit, as in the memory source.
      const proposals = records.filter(r => TEMPLATE_PROPOSAL_KEY_RE.test(r.key));
      const hits = (await ctx.reader.show(proposals, r => memoryTarget(r.ownerGaii, r.key)))
        .map(rec => ({ rec, m: readTemplateProposal(rec) }))
        .filter((h): h is TemplateHit => h.m !== null);
      return pickByPurpose(hits, ctx.filters.q, ({ m }) => ({ name: `${m.title} ${m.id}`, tags: m.tags, lead: m.description }), limit)
        .map(({ item, score }) => ({ sourceId: TEMPLATES_SOURCE_ID, record: item, score }));
    },

    toEntry(raw: RawHit, ctx: DiscoveryContext): DiscoveryEntry {
      const { rec, m } = raw.record as TemplateHit;
      return {
        type: 'template',
        segment: m.tier ?? null,
        id: m.id,
        title: m.title || m.id,
        description: m.description || (cutText(m.reuseNotes, 200) ?? ''),
        tags: [...m.tags, ...(m.model ? [`model:${m.model}`] : [])],
        visibility: normalizeVisibility(rec.visibility),
        owner: toFullOwner(rec.ownerGaii, ctx.nodeId),
        node: ctx.nodeId,
        score: raw.score ?? 0,
        updatedAt: m.updatedAt,
        href: `/v1/memory/${encodeURIComponent(rec.key)}`,
      };
    },
  };
}
