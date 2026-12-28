/**
 * @file package-offers-source.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `package-offers` discovery source: the packages this node sells, as `offering`
 *   entries with segment `package` (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e, phase 5: the offer in discovery
 *   for agents). An agent that searches for something to buy finds the package, its price and the
 *   call that buys it. Read from this node's sales catalogue (package-sale-catalogue.ts); only entries
 *   on sale, in the public scope and in the caller's own scope alike, because a price on sale is
 *   what the node shows every buyer.
 * @structure createPackageOffersSource(storage, config) → DiscoverySource
 * @usage registry.register(createPackageOffersSource(storage, config));
 * @version-history
 *   2026-12-28 — What a closed account of this node sells is not listed (security review portion 85, C-5).
 *   2026-12-23 — A query is matched by purpose (purpose-match.ts): a sentence finds the entry, best first.
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 5).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { ownerWithheld } from '../../../../storage/withheld.js';
import type { DiscoveryContext, DiscoveryEntry, DiscoverySource, RawHit } from '../../types.js';
import { readCatalogue, type CatalogueEntry } from '../../../packages/sale/package-sale-catalogue.js';
import { pickByPurpose } from '../../../text-match/purpose-match.js';

export const PACKAGE_OFFERS_SOURCE_ID = 'package-offers';
const MAX_LIMIT = 100;

const money = (m: { amount: number; currency: string } | null): string => (m ? `${(m.amount / 1_000_000).toFixed(2)} ${m.currency}` : 'no charge');

export function createPackageOffersSource(storage: Storage, config: AimeatConfig): DiscoverySource {
  return {
    id: PACKAGE_OFFERS_SOURCE_ID,
    gating: 'none',

    async enumerate(ctx: DiscoveryContext): Promise<RawHit[]> {
      if (ctx.scope === 'shared') return [];
      const limit = Math.min(ctx.filters.limit ?? 50, MAX_LIMIT);
      // An author of this node whose account is closed sells nothing: their offer answers `paused`.
      const authorClosed = (e: CatalogueEntry): boolean => e.repository === config.nodeId && ownerWithheld(e.group_id.slice(e.group_id.indexOf('::') + 2));
      const onSale = (await readCatalogue(storage)).filter(e => e.state === 'on_sale' && !authorClosed(e));
      return pickByPurpose(onSale, ctx.filters.q, e => ({ name: `${e.title ?? ''} ${e.group_id}` }), limit)
        .map(({ item, score }) => ({ sourceId: PACKAGE_OFFERS_SOURCE_ID, record: item, score }));
    },

    toEntry(raw: RawHit, ctx: DiscoveryContext): DiscoveryEntry {
      const e = raw.record as CatalogueEntry;
      const renewal = e.renewal ? `, then ${money(e.renewal)} per ${e.renewal.period_days} days of updates` : '';
      const qs = new URLSearchParams({ repository: e.repository, group_id: e.group_id }).toString();
      return {
        type: 'offering',
        segment: 'package',
        id: `${e.repository}/${e.group_id}`,
        title: e.title ?? e.group_id,
        description: `A package sold here for ${money(e.price)}${renewal}. Read the terms and buy it with aimeat_package_buy.`,
        tags: ['package', 'for-sale'],
        visibility: 'public',
        owner: `${e.seller_of_record}@${config.nodeId}`,
        node: ctx.nodeId,
        score: raw.score ?? 0,
        updatedAt: e.updatedAt,
        href: `/v1/package-sales/offer?${qs}`,
      };
    },
  };
}
