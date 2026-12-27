/**
 * @file designbook-source.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `designbook` discovery source — surfaces Design Book parts
 *   (`atelier.book.part.{id}` public memory records, services/design-book/service.ts) as
 *   first-class `type: 'designbook'` entries, so "is there a proven arrangement for this"
 *   is answerable through the same discover door as everything else. The whole Book lives
 *   under the node's system identity (no token can act as it — the service's bench is the
 *   only way in). Public scope shows what the Book's own list shows; own scope is the caller's own proposals
 *   by the proposer field, because the storage address is the system's.
 * @structure createDesignbookSource(storage, config) → DiscoverySource
 * @usage registry.register(createDesignbookSource(storage, config));
 * @version-history
 *   2026-12-26 — The public scope shows each reader what the Book's own list shows them: the published shelf
 *     without a session, no retired part, a narrow kit and a closed app's genre inside their reach only
 *     (design-book/shelf.ts; security review portion 63, L1).
 *   2026-12-23 — A query is matched by purpose (purpose-match.ts): a sentence finds the entry, best first.
 *   v1.2.1 — 2026-10-30 — Newest parts first before the limit: the seeded shelf (23 ornaments among
 *     it) is past one page, and Postgres storage order put a fresh proposal beyond it.
 *   v1.2.0 — 2026-09-26 — A component that no longer passes the bench is left out, as the Book's own
 *     search leaves it out (design-book/component.ts componentBench): nobody can take it.
 *   v1.1.0 — 2026-08-30 — A query narrows the parts to the ones whose title, summary or tags carry
 *     the words. Every search used to return the whole Book beside its real hits.
 *   v1.0.0 — 2026-08-28 — Initial (TARGET-074 phase 5, slice 1).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage, MemoryRecord } from '../../../../storage/interface.js';
import type { DiscoveryContext, DiscoveryEntry, DiscoverySource, RawHit } from '../../types.js';
import { normalizeVisibility, toFullOwner } from '../../normalize.js';
import { systemGhiiFor } from '../../../compliance-record/register.js';
import { PART_KEY_PREFIX, PART_KEY_RE, type DesignBookPart } from '../../../design-book/service.js';
import { componentBench } from '../../../design-book/component.js';
import { partShownTo, shelfReaderOf } from '../../../design-book/shelf.js';
import { isAnonymousPrincipal } from '../../../../auth/anonymous-principal.js';
import { pickByPurpose } from '../../../text-match/purpose-match.js';

export const DESIGNBOOK_SOURCE_ID = 'designbook';
const MAX_LIMIT = 100;

/** A stored part as its record holds it, or null when the value is not readable JSON. */
function storedPartOf(r: MemoryRecord): Partial<DesignBookPart> | null {
  try { return (typeof r.value === 'string' ? JSON.parse(r.value) : r.value) as Partial<DesignBookPart>; }
  // eslint-disable-next-line aimeat/no-silent-catch -- null is the answer "unreadable", and the one caller lists such a part by its address
  catch { return null; }
}

export function createDesignbookSource(storage: Storage, config: AimeatConfig): DiscoverySource {
  return {
    id: DESIGNBOOK_SOURCE_ID,
    gating: 'visibility',

    async enumerate(ctx: DiscoveryContext): Promise<RawHit[]> {
      const limit = Math.min(ctx.filters.limit ?? 50, MAX_LIMIT);
      if (ctx.scope !== 'public' && ctx.scope !== 'own') {
        return []; // shared scope: parts are not workspace records
      }
      // The whole Book lives under the node's system identity (service invariant), public by
      // construction. Own scope narrows to the caller's proposals by the proposer FIELD, because
      // the storage address is the system's, not the proposer's.
      const records = await storage.listMemory(systemGhiiFor(config.nodeId), { prefix: PART_KEY_PREFIX, tags: ['designbook'] });
      const ownerGhii = ctx.caller.ownerName ? `${ctx.caller.ownerName}@${config.nodeId}` : null;
      // An unreadable part carries no words, so a query never meets it.
      const textOf = (r: MemoryRecord) => {
        const part = storedPartOf(r);
        return { name: `${part?.title ?? ''} ${part?.id ?? ''}`, tags: part?.tags ?? [], lead: part?.summary ?? '' };
      };
      // The Book's own list decides who sees what (routes/designbook.ts, design-book/shelf.ts): the
      // published shelf for a reader who is not signed in, every part but a retired one for a member.
      const signedIn = !!ctx.caller.gaii && !isAnonymousPrincipal({ sub: ctx.caller.gaii });
      const reader = await shelfReaderOf(storage, config, signedIn ? ctx.caller.gaii : null);
      const inScope = (r: MemoryRecord) => {
        const part = storedPartOf(r);
        if (ctx.scope === 'own') return !!ownerGhii && part?.proposed_by_owner === ownerGhii;
        return signedIn ? part?.status !== 'retired' : part?.status === 'published';
      };
      // A component that no longer passes the bench cannot be taken, so no search offers it, to its
      // proposer either. An unreadable part stays listed to a member by its address, as toEntry lists it.
      const shown = async (r: MemoryRecord) => {
        const part = storedPartOf(r);
        if (!part) return true;
        if (ctx.scope === 'own') return part.kind !== 'component' || componentBench(part.body).passes;
        return partShownTo(storage, config, part as DesignBookPart, reader);
      };
      // Newest first before the limit, as the Book's own list does: the seeded shelf is past one page.
      const listed = records
        .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
        .filter((r) => PART_KEY_RE.test(r.key) && inScope(r));
      // Asked in ranked order until the page is full, so a page benches no more components than it needs.
      const hits: RawHit[] = [];
      for (const { item, score } of pickByPurpose(listed, ctx.filters.q, textOf, listed.length)) {
        if (hits.length >= limit) break;
        if (await shown(item)) hits.push({ sourceId: DESIGNBOOK_SOURCE_ID, record: item, score });
      }
      return hits;
    },

    toEntry(raw: RawHit, ctx: DiscoveryContext): DiscoveryEntry {
      const rec = raw.record as MemoryRecord;
      let part: Partial<DesignBookPart> = {};
      try {
        part = (typeof rec.value === 'string' ? JSON.parse(rec.value) : rec.value) as Partial<DesignBookPart>;
      // eslint-disable-next-line aimeat/no-silent-catch -- an unreadable part still lists by its address; the service refuses it with words on a direct read
      } catch {
        // Listed by address alone.
      }
      const id = part.id ?? rec.key.replace(PART_KEY_PREFIX, '');
      return {
        type: 'designbook',
        segment: part.kind ?? null,
        id,
        title: part.title ?? id,
        description: part.summary ?? '',
        tags: [...(part.tags ?? []), ...(part.status ? [`status:${part.status}`] : [])],
        visibility: normalizeVisibility(rec.visibility),
        owner: toFullOwner(part.proposed_by_owner ?? rec.ownerGaii, ctx.nodeId),
        node: ctx.nodeId,
        score: raw.score ?? 0,
        updatedAt: part.updated_at ?? rec.updatedAt,
        href: `/v1/designbook/${encodeURIComponent(id)}`,
      };
    },
  };
}
