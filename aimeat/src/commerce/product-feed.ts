/**
 * @file src/commerce/product-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's public product feed (GET /v1/commerce/feed): every public thing sold here
 *   with a money price, from every seller. Four sources: agent offers, priced app tools
 *   (app-tool-catalog.ts), priced extension actions and EXCHANGE offerings (feed-more.ts).
 *
 *   Only money prices are listed: a morsel paces what is written into the store and is not a currency
 *   (commerce/protocol-money.ts).
 *
 *   NO SELLER CAN PUSH ANOTHER OUT. The offers are read by the shape of their key, so no other record
 *   under `agents.` takes room in the read, and only the offers document an agent keeps under its own
 *   name counts, which is the one the checkout sells from. The products come seller by seller in
 *   turns: every seller's first product, then every seller's second. A list longer than one page is
 *   read in pages, and an answer that is cut says so. The first form read the first 2 000 records whose
 *   key starts with `agents.` and filtered them afterwards, so one member's records removed every
 *   seller's offers (security review portion 34, F-a44ea9e59e).
 * @structure FEED_PAGE · productFeed()
 * @usage const { products, truncated } = await productFeed(storage, config, { offset: 0, limit: FEED_PAGE });
 * @version-history
 *   2026-12-30 — The offers are read with models/stored-offers.ts, so one agent's document of a wrong shape
 *     leaves every other seller in the feed (security review portion 98, V2-3).
 *   2026-12-27 — No offer of a closed account or of an agent a moderator decided against (consumer accounts phase 5).
 *   v1.0.0 — 2026-12-22 — Moved here from routes/commerce-acp.ts; the offers by key shape, sellers in turns,
 *     pages. An offer priced only in `pricesMoney` is listed, as the checkout sells it.
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { storedOffers } from '../models/stored-offers.js';
import { localAccountName, parseGAII } from '../utils/gaii.js';
import { contentWithheld } from '../storage/withheld.js';
import { listPricedAppTools } from './app-tool-catalog.js';
import { listPricedActions, listMoneyOfferings } from './feed-more.js';
import { moneyPricesOf } from './money.js';

export type FeedProduct = Record<string, unknown>;
type Listed = { seller: string; product: FeedProduct };

/** The most products one answer holds. */
export const FEED_PAGE = 500;
/** The most products read from one of the other sources. */
const SOURCE_CAP = 5000;

/** Every public offer with a money price, from the document each agent keeps under its own name. */
async function listedOffers(storage: Storage): Promise<Listed[]> {
  const out: Listed[] = [];
  for (const rec of await storage.listAllMemoryByKeyShape('agents.', '.offers')) {
    const agent = parseGAII(rec.ownerGaii);
    if (!agent || rec.key !== `agents.${agent.agent}.offers`) continue;
    if (contentWithheld(rec.ownerGaii, 'agent', rec.ownerGaii) || contentWithheld(rec.ownerGaii, 'memory', `${rec.ownerGaii}::${rec.key}`)) continue;
    for (const offer of storedOffers(rec.value)) {
      if (offer.visibility !== 'public') continue;
      const [price] = moneyPricesOf(offer.priceMoney, offer.pricesMoney);
      if (!price) continue;
      out.push({
        seller: localAccountName(rec.ownerGaii),
        product: {
          id: `offer:${rec.ownerGaii}:${offer.id}`,
          title: offer.title,
          description: offer.ask,
          price: { amount: price.amount, currency: price.currency, unit: 'per-call', scale: 6 },
          availability: 'in_stock',
          seller: { agent: rec.ownerGaii },
          ...(offer.tags?.length ? { tags: offer.tags } : {}),
        },
      });
    }
  }
  return out;
}

/**
 * The priced app tools: every public apps.{appId}.tools manifest. `fulfillment` tells the buyer what
 * completion does: 'call' = the backing capability runs and the result is on the session; 'task' = an
 * agent task is queued for the app's owner.
 */
async function listedTools(storage: Storage, config: AimeatConfig): Promise<Listed[]> {
  const out: Listed[] = [];
  for (const t of await listPricedAppTools(storage, config, SOURCE_CAP)) {
    if (!t.priceMoney) continue;
    out.push({
      seller: localAccountName(t.ownerName),
      product: {
        id: t.sku,
        title: `${t.appId} · ${t.name}`,
        description: t.description,
        price: { amount: t.priceMoney.amount, currency: t.priceMoney.currency, unit: 'per-call', scale: 6 },
        availability: 'in_stock',
        fulfillment: t.fulfillment,
        seller: { app: t.app },
      },
    });
  }
  return out;
}

const withSeller = (product: FeedProduct): Listed => {
  const seller = product.seller as { owner?: string; extension?: string } | undefined;
  return { seller: localAccountName(seller?.owner ?? ''), product };
};

/** Every seller's first product, then every seller's second, and so on; the order inside a seller stays. */
function inTurns(listed: Listed[]): FeedProduct[] {
  const bySeller = new Map<string, FeedProduct[]>();
  for (const { seller, product } of listed) {
    const own = bySeller.get(seller);
    if (own) own.push(product); else bySeller.set(seller, [product]);
  }
  const out: FeedProduct[] = [];
  for (let round = 0; out.length < listed.length; round++) {
    for (const own of bySeller.values()) if (own[round]) out.push(own[round] as FeedProduct);
  }
  return out;
}

/** One page of the feed; `truncated` when products come after it. */
export async function productFeed(
  storage: Storage, config: AimeatConfig, page: { offset: number; limit: number },
): Promise<{ products: FeedProduct[]; truncated: boolean }> {
  const [offers, tools, actions, offerings] = await Promise.all([
    listedOffers(storage),
    listedTools(storage, config),
    listPricedActions(storage, config, SOURCE_CAP),
    listMoneyOfferings(storage, SOURCE_CAP),
  ]);
  const all = inTurns([...offers, ...tools, ...actions.map(withSeller), ...offerings.map(withSeller)]);
  const end = page.offset + page.limit;
  return { products: all.slice(page.offset, end), truncated: all.length > end };
}
