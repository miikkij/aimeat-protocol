/**
 * @file src/services/visibility/merchant-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's products as one catalogue for the AI shopping feeds (layer E): everything
 *   the owner sells here with a money price, read at the moment a feed is fetched, so a price change
 *   reaches the next fetch without anybody re-exporting anything. The feed files themselves are
 *   written from this catalogue in merchant-feed-formats.ts.
 *
 *   WHAT IS IN IT. Four kinds of product, each with every money price it has in a currency the node's
 *   payment handlers settle (EUR and USD):
 *   - an offer of one of the owner's agents, when it is public (`offer:<agent>:<offer>`);
 *   - a priced tool of one of the owner's public apps (`app-tool:<owner>/<app>:<tool>`);
 *   - a product an app sells once (services/app-record/products.ts), while the app's sale is open
 *     (`app-product:<owner>/<app>:<product>`);
 *   - an item of a shop the owner runs as an extension that publishes a public `catalog` record
 *     (`{ currency, items: [{ sku, name, description, priceMinor, image }] }`, the shape the shop
 *     package writes), with the units on its shelf from the `availability` record
 *     (`shop-product:<extension>:<sku>`).
 *   A package is left out: it installs on an AIMEAT node, and a shopper in a chat has none.
 *
 *   ONE FEED, ONE CURRENCY. A feed row carries one price, so a listing is made for one currency
 *   (the owner's choice, `currency` in the feed settings, or the `currency` a fetch names). A product
 *   with no price in it is left out of that listing and named with the reason. A product priced in
 *   fractions of a cent is left out, because a feed price has two decimals. A product priced only in a
 *   currency no payment handler here settles is left out of every listing.
 *
 *   WHAT AN AGENT CAN BUY. `agentCheckout` is true for an offer and an app tool: the node's own agent
 *   checkout (commerce/ucp-guest-checkout.ts) and the Stripe agent order intake sell exactly those.
 *   An app's one-time product is bought on the app's page and a shop item in the shop, so a feed lists
 *   them with their page and the checkout refuses them by name.
 *
 *   THE ID IS A HASH OF THE SKU, because a sku is longer than a feed allows and carries characters
 *   Stripe refuses. It is deterministic, so an order that names the id is resolved back to its sku by
 *   building the list again (resolveFeedId).
 * @structure FeedCurrency · FeedKind · FeedSettings · FeedProduct · FeedSkip · FeedListing ·
 *   feedCurrencies · feedIdOf · oneLine · moneyString · listOwnerProducts · resolveFeedId
 * @usage const { products, skipped } = await listOwnerProducts(storage, config, ownerGhii, settings, 'EUR');
 * @version-history
 *   2026-12-30 — oneLine takes the tags out in one pass, so its time grows with the length of the text; the
 *     offers come through models/stored-offers.ts, and a shop's currency and shelf counts are read by type
 *     (security review portion 98, V4-3, V2-12).
 *   2026-12-30 — The tools of a closed app are left out when its manifest is kept under the name without
 *     `.html` too (services/app-record/app-ref.ts closedAppsNamed).
 *   2026-12-26 — The products and tools of an app only its owner opens are left out.
 *   2026-12-16 — The products of an app the operator hid are left out, as its tools already were
 *     (services/app-access/purchase-gate.ts appSaleRefused; security review portion 22, C2).
 *   2026-12-13 — The offers are read per agent of this owner and the app tools from this owner's own
 *     manifests. Both were read from a node-wide window (2000 records, 2000 tools) and kept the owner's
 *     afterwards, so other accounts' records could push the owner's products out of every feed and
 *     make a purchase by feed id fail (finding F-72cdbc0389).
 *   v2.0.0 — 2026-12-05 — The euro beside the dollar (a listing is made for one currency), an app's
 *     one-time products and a shop extension's items beside offers and app tools, a reason code on
 *     every product left out, and the feed writers moved to merchant-feed-formats.ts.
 *   v1.0.1 — 2026-11-20 — The app name comes from services/app-record/app-ref.ts (appDisplayName) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.0.0 — 2026-10-08 — Initial (layer E).
 *   v1.0.1 — 2026-10-10 — oneLine drops tags until nothing changes, then any `<` or `>` left (code
 *     scanning alert 1710).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { storedOffers } from '../../models/stored-offers.js';
import { cutText, objectValue } from '../../utils/stored-value.js';
import { ownPublicManifests } from '../../commerce/app-tool-catalog.js';
import { isToolOffered, toolMoneyPrices } from '../../models/app-tool-schemas.js';
import { listPaymentHandlers } from '../../commerce/payment-handlers.js';
import { MONEY_CURRENCIES, moneyPricesOf, type MoneyCurrency } from '../../commerce/money.js';
import { ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { appDisplayName, closedAppsNamed } from '../app-record/app-ref.js';
import { listProductAppsOf, readAppProducts } from '../app-record/products.js';
import { appSaleRefused } from '../app-access/purchase-gate.js';
import { loadOwnerAgents } from '../owner-scope/owner-identity.js';

/** A currency a feed can show: one the money core prices in. */
export type FeedCurrency = MoneyCurrency;
export type FeedKind = 'offer' | 'app-tool' | 'app-product' | 'shop-product';
/** The feeds an owner switches one by one. The Stripe catalog follows the main switch. */
export type FeedChannel = 'microsoft' | 'google' | 'openai';

/** The owner's choices for the feeds. Stored in `signals.visibility.feed` (merchant-feed-settings.ts). */
export interface FeedSettings {
  /** The feeds answer only when the owner switched them on. */
  enabled: boolean;
  /** Shown as `brand` and `seller_name`. Defaults to the owner's display name. */
  brand: string | null;
  /** The store's return policy label, as set in Merchant Center (Store settings > UCP settings). */
  returnPolicyLabel: string | null;
  /** A product page per sku, when the owner has one. Otherwise the app's own page, or `storeUrl`. */
  productLinks: Record<string, string>;
  /** Where a product without a page of its own links. Defaults to the place's front page. */
  storeUrl: string | null;
  /**
   * The owner's Stripe network profile (`profile_…`, Stripe Dashboard > Agentic commerce). With it
   * and a selling key, the place's own UCP checkout offers Stripe's `com.stripe.payments` handler.
   */
  stripeProfileId?: string | null;
  /** The currency the feeds show prices in. USD when the owner never chose, as before 2026-12-05. */
  currency?: FeedCurrency;
  /** The country the owner sells to (ISO 3166-1 alpha-2): Google's shipping row and OpenAI's country fields. */
  country?: string | null;
  /** Which feed addresses answer while `enabled` is on. Absent: Microsoft on, Google and OpenAI off. */
  feeds?: Partial<Record<FeedChannel, boolean>>;
}

export interface FeedProduct {
  /** The feed id: `aim` and 20 hex characters of the sku's hash. */
  id: string;
  sku: string;
  kind: FeedKind;
  title: string;
  description: string;
  link: string;
  /** True when `link` is the store's front page rather than a page of this product. */
  linkIsStore: boolean;
  imageLink: string;
  /** The price this listing shows, in 6-decimal micro-units of `currency`. */
  priceMicros: number;
  currency: FeedCurrency;
  /** Every price the product has in a currency taken here, in whole cents. */
  prices: Array<{ amount: number; currency: FeedCurrency }>;
  brand: string;
  /** Whether an AI agent can buy it through the node's agent checkout (an offer or an app tool). */
  agentCheckout: boolean;
  /** False only for a shop item whose shelf count is 0. */
  inStock: boolean;
  /** True for a shop item: something that is shipped. Every other kind is delivered digitally. */
  physical: boolean;
}

/** Why a product is not in a listing. `code` is for a page to say it in the reader's language. */
export interface FeedSkip {
  sku: string;
  title: string;
  kind: FeedKind;
  code: 'no_price' | 'not_whole_cents' | 'currency_not_taken' | 'other_currency' | 'sale_closed';
  /** The currency the product is priced in, when the reason is about a currency. */
  currency?: string;
  reason: string;
}

export interface FeedListing {
  products: FeedProduct[];
  skipped: FeedSkip[];
}

/**
 * The currencies a feed may show: the money core's, as far as a payment handler on this node settles
 * them. A product priced in anything else could be listed and never paid for here.
 */
export function feedCurrencies(): FeedCurrency[] {
  const handlers = listPaymentHandlers();
  return MONEY_CURRENCIES.filter((c) => handlers.some((h) => h.currencies.includes(c)));
}

/** The currency a listing is made for when a fetch names none: the owner's choice, else USD. */
export function feedCurrencyOf(settings: Pick<FeedSettings, 'currency'>): FeedCurrency {
  return settings.currency === 'EUR' ? 'EUR' : 'USD';
}

/** The deterministic feed id of a sku. */
export function feedIdOf(sku: string): string {
  return `aim${createHash('sha256').update(sku).digest('hex').slice(0, 20)}`;
}

/**
 * One line of text a tab-separated or a comma-separated file can hold: no tab, no line break, no
 * HTML. A `<` and the `>` that closes it go with everything between them, nested ones included, so a
 * tag split by another tag (`<scr<b>ipt>`) leaves nothing, and a `<` or `>` without its pair goes alone
 * (code scanning alert 1710). One pass: a pattern repeated until nothing changes took quadratic time.
 */
export function oneLine(text: string, max: number): string {
  const kept: string[] = [];
  /** For each open `<`, how many pieces were kept before it. */
  const open: number[] = [];
  let from = 0;
  for (const bracket of text.matchAll(/[<>]/g)) {
    kept.push(text.slice(from, bracket.index));
    from = bracket.index + 1;
    if (bracket[0] === '<') open.push(kept.length);
    else if (open.length > 0) kept.length = open.pop()!;
  }
  kept.push(text.slice(from));
  return cutText(kept.join('').replace(/[\t\r\n]/g, ' ').replace(/\s{2,}/g, ' ').trim(), max);
}

/** Micro-units to "12.34". Null when the amount is not whole cents. */
function major(micros: number): string | null {
  if (!Number.isInteger(micros) || micros <= 0 || micros % 10_000 !== 0) return null;
  return (micros / 1_000_000).toFixed(2);
}

/** A product's price as every feed format here writes it: "12.34 EUR". */
export function moneyString(p: Pick<FeedProduct, 'priceMicros' | 'currency'>): string {
  return `${(p.priceMicros / 1_000_000).toFixed(2)} ${p.currency}`;
}

/** A URL a feed may carry: absolute https (or http on a local node). */
function safeUrl(raw: string | null | undefined, allowHttp: boolean): string | null {
  const u = raw ? URL.parse(raw) : null;
  if (!u) return null;
  if (u.protocol === 'https:' || (allowHttp && u.protocol === 'http:')) return u.toString();
  return null;
}

const FEED_CAP = 2_000;
/** How many of the owner's extensions are asked for a shop catalogue. */
const SHOP_EXT_CAP = 50;

interface RawPrice { amount: number; currency: string }
interface Candidate extends Omit<FeedProduct, 'priceMicros' | 'currency' | 'prices' | 'id' | 'brand' | 'imageLink'> {
  rawPrices: RawPrice[];
  imageLink?: string | null;
  /** Set when the product is not for sale now for a reason that is not its price. */
  closed?: boolean;
}

/** The shape a shop extension publishes under its `catalog` key (the shop package's public copy). */
interface ShopCatalog { currency?: unknown; items?: unknown }
interface ShopItem { sku?: unknown; name?: unknown; title?: unknown; description?: unknown; priceMinor?: unknown; image?: unknown }

async function shopCandidates(storage: Storage, owner: string, out: Candidate[]): Promise<void> {
  let extensions: Array<{ name: string; installedBy: string }>;
  try {
    extensions = await storage.listExtensions({ status: 'active', lean: true });
  } catch (e) {
    logger.warn('merchant-feed: the extensions could not be listed', { owner, error: String(e) });
    return;
  }
  for (const ext of extensions.filter((x) => x.installedBy === owner).slice(0, SHOP_EXT_CAP)) {
    const ns = `ext:${ext.name}`;
    const row = await storage.getMemory(ns, 'catalog');
    const catalog = row?.visibility === 'public' ? row.value as ShopCatalog : null;
    if (!catalog || !Array.isArray(catalog.items)) continue;
    const currency = typeof catalog.currency === 'string' ? catalog.currency.toUpperCase() : '';
    const units = objectValue(objectValue((await storage.getMemory(ns, 'availability'))?.value)?.units) ?? {};
    for (const raw of catalog.items as ShopItem[]) {
      const sku = typeof raw?.sku === 'string' ? raw.sku : '';
      const title = typeof raw?.name === 'string' ? raw.name : typeof raw?.title === 'string' ? raw.title : '';
      if (!sku || sku.length > 120 || !title) continue;
      const minor = typeof raw.priceMinor === 'number' && Number.isInteger(raw.priceMinor) ? raw.priceMinor : 0;
      const count = Object.hasOwn(units, sku) ? units[sku] : undefined;
      // An object or a list is no count: the item is shown as not in stock.
      const left = count === undefined ? null : typeof count === 'object' ? 0 : Number(count);
      out.push({
        sku: `shop-product:${ext.name}:${sku}`, kind: 'shop-product', title: oneLine(title, 150),
        description: oneLine(typeof raw.description === 'string' && raw.description ? raw.description : title, 5000),
        link: '', linkIsStore: true, imageLink: typeof raw.image === 'string' ? raw.image : null,
        rawPrices: minor > 0 && currency ? [{ amount: minor * 10_000, currency }] : [],
        agentCheckout: false, inStock: left === null || left > 0, physical: true,
      });
    }
  }
}

/**
 * The owner's products for one feed currency, and what was left out with the reason. With
 * `currency` 'any' every product with a listable price is returned at its first price: the checkout
 * and the order intake resolve a feed id that way, whatever currency its feed was read in.
 */
export async function listOwnerProducts(
  storage: Storage, config: AimeatConfig, ownerGhii: string, settings: FeedSettings,
  currency: FeedCurrency | 'any' = feedCurrencyOf(settings),
): Promise<FeedListing> {
  const base = config.baseUrl.replace(/\/$/, '');
  const allowHttp = base.startsWith('http://');
  const owner = localAccountName(ownerGhii);
  const ownerRec = await storage.getOwner(owner).catch((e: unknown) => {
    logger.warn('merchant-feed: the owner could not be read', { owner, error: String(e) });
    return null;
  });
  const brand = oneLine(settings.brand || (ownerRec as { displayName?: string } | null)?.displayName || owner, 70);
  const store = safeUrl(settings.storeUrl, allowHttp) ?? `${base}/`;
  const fallbackImage = `${base}/og-image.png`;
  const linkFor = (sku: string, own: string | null): { link: string; linkIsStore: boolean } => {
    const chosen = Object.hasOwn(settings.productLinks, sku) ? safeUrl(settings.productLinks[sku], allowHttp) : null;
    if (chosen) return { link: chosen, linkIsStore: false };
    if (own) return { link: own, linkIsStore: false };
    return { link: store, linkIsStore: true };
  };
  const appPage = (appId: string): string => `${base}/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(appId)}?mode=inline`;
  const found: Candidate[] = [];

  // Offers of the owner's agents: `agents.<name>.offers`, written under the agent's own GAII. Read
  // per agent of this owner, so other accounts' records never crowd them out of a node-wide window
  // (finding F-72cdbc0389).
  const agents = (await loadOwnerAgents(storage, owner)).filter((a) => ownerGhiiOf(a.gaii) === ownerGhii);
  const offerRecords = await Promise.all(agents.map((a) => storage.getMemory(a.gaii, `agents.${a.name}.offers`)));
  for (const rec of offerRecords) {
    if (!rec) continue;
    for (const offer of storedOffers(rec.value)) {
      if (offer.visibility !== 'public') continue;
      const sku = `offer:${rec.ownerGaii}:${offer.id}`;
      found.push({
        sku, kind: 'offer', title: oneLine(offer.title, 150), description: oneLine(offer.ask, 5000),
        ...linkFor(sku, null), rawPrices: moneyPricesOf(offer.priceMoney, offer.pricesMoney),
        agentCheckout: true, inStock: true, physical: false,
      });
    }
  }

  // Priced app tools on the owner's public apps: the owner's own manifests, under the same gates as
  // the node-wide catalog (public and well-formed, offered, the app open to more than its owner), so
  // other owners' tools never crowd them out of a node-wide window (finding F-72cdbc0389).
  const manifests = await ownPublicManifests(storage, ownerGhii, config);
  const closed = new Set((await closedAppsNamed(storage,
    manifests.map((m) => ({ ownerName: m.ownerName, filename: m.appId })),
  )).map((a) => `${a.ownerName}\u0000${a.filename}`));
  for (const m of manifests) {
    if (closed.has(`${m.ownerName}\u0000${m.appId}`)) continue;
    for (const tool of m.tools) {
      if (!isToolOffered(tool)) continue;
      const sku = `app-tool:${m.ownerName}/${m.appId}:${tool.name}`;
      found.push({
        sku, kind: 'app-tool', title: oneLine(`${appDisplayName(m.appId)}: ${tool.name}`, 150),
        description: oneLine(tool.description || tool.name, 5000), ...linkFor(sku, appPage(m.appId)),
        rawPrices: toolMoneyPrices(tool), agentCheckout: true, inStock: true, physical: false,
      });
    }
  }

  // The products the owner's apps sell once (services/app-record/products.ts). An app the operator hid sells
  // nothing new, so its products are left out as its tools are (services/app-access/purchase-gate.ts).
  for (const appRef of await listProductAppsOf(storage, owner)) {
    const declared = await readAppProducts(storage, appRef);
    const filename = appRef.slice(appRef.indexOf('/') + 1);
    const app = declared ? await storage.getApp(ownerGhii, filename) : null;
    if (!declared || !app || appSaleRefused(app)) continue;
    for (const p of declared.products) {
      const sku = `app-product:${owner}/${filename}:${p.id}`;
      found.push({
        sku, kind: 'app-product', title: oneLine(`${appDisplayName(filename)}: ${p.title}`, 150),
        description: oneLine(p.description || p.title, 5000), ...linkFor(sku, appPage(filename)),
        rawPrices: [{ amount: p.amount, currency: p.currency }], agentCheckout: false, inStock: true, physical: false,
        closed: !declared.open,
      });
    }
  }

  // The items of the shops the owner runs as extensions.
  await shopCandidates(storage, owner, found);

  const taken = feedCurrencies();
  const products: FeedProduct[] = [];
  const skipped: FeedSkip[] = [];
  for (const c of found.slice(0, FEED_CAP)) {
    const skip = (code: FeedSkip['code'], reason: string, cur?: string): void => {
      skipped.push({ sku: c.sku, title: c.title, kind: c.kind, code, ...(cur ? { currency: cur } : {}), reason });
    };
    if (c.closed) { skip('sale_closed', 'the app\'s sale is not open'); continue; }
    if (c.rawPrices.length === 0) { skip('no_price', 'no money price'); continue; }
    const listable = c.rawPrices.filter((p): p is { amount: number; currency: FeedCurrency } => (taken as string[]).includes(p.currency));
    if (listable.length === 0) {
      const cur = c.rawPrices[0]!.currency;
      skip('currency_not_taken', `priced in ${cur}, which the payment setup of this place does not take (it takes ${taken.join(' and ') || 'no currency'})`, cur);
      continue;
    }
    const whole = listable.filter((p) => major(p.amount) !== null);
    if (whole.length === 0) { skip('not_whole_cents', `the ${listable[0]!.currency} price is not whole cents`, listable[0]!.currency); continue; }
    const shown = currency === 'any' ? whole[0]! : whole.find((p) => p.currency === currency);
    if (!shown) {
      skip('other_currency', `no ${currency} price; it is priced in ${whole.map((p) => p.currency).join(' and ')}`, whole[0]!.currency);
      continue;
    }
    const link = c.kind === 'shop-product' ? linkFor(c.sku, null) : { link: c.link, linkIsStore: c.linkIsStore };
    products.push({
      id: feedIdOf(c.sku), sku: c.sku, kind: c.kind, title: c.title, description: c.description, ...link,
      imageLink: safeUrl(c.imageLink, allowHttp) ?? fallbackImage,
      priceMicros: shown.amount, currency: shown.currency, prices: whole, brand,
      agentCheckout: c.agentCheckout, inStock: c.inStock, physical: c.physical,
    });
  }
  return { products, skipped };
}

/** The product a feed id stands for, among the owner's current products. */
export function resolveFeedId(listing: FeedListing, id: string): FeedProduct | null {
  return listing.products.find((p) => p.id === id) ?? null;
}
