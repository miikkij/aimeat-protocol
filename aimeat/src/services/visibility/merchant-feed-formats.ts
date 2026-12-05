/**
 * @file src/services/visibility/merchant-feed-formats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The feed files for the AI shopping readers, written from one listing of the owner's
 *   products (merchant-feed.ts): Microsoft Merchant Center, Google Merchant Center, OpenAI's product
 *   feed and the Stripe Agentic Commerce catalog. One function per format, each a pure function of
 *   the listing, so a file can be checked against its specification without a node.
 *
 *   THE FIELD NAMES COME FROM THE PUBLISHED SPECIFICATIONS.
 *   - Microsoft Merchant Center (read 2026-10-08, the currency rule 2026-12-05):
 *     learn.microsoft.com/advertising/msa-help hlp_ba_conc_aboutbingmerchantcentercatalogfile and
 *     learn.microsoft.com/advertising/shopping-content/products-resource: a tab-separated file; id
 *     (50), title (150), description (10000, no HTML), link, image_link, price ("23.99 USD", in the
 *     currency of the target country; EUR is on the list), availability ("in stock", "out of stock",
 *     with a space), condition, brand, identifier_exists, return_policy_labels. Microsoft names
 *     "native checkout eligibility" and "Merchant Item ID" in prose only, with no attribute; `id` is
 *     the merchant product id, so nothing else is invented here.
 *   - Google Merchant Center (read 2026-12-05): support.google.com/merchants/answer/7052112 (the
 *     product data specification), /answer/14989239 (the tab-delimited file) and /answer/6324484
 *     (shipping): a tab-delimited text file, one header row, one product per line, no tab or line
 *     break in a value, no trailing tab. Required for every product: id (50), title (150),
 *     description (5000), link, image_link, availability (`in_stock`, `out_of_stock`, with an
 *     underscore), price ("15.00 EUR", ISO 4217, at most two decimals). brand is required for a new
 *     product; identifier_exists `no` says a product has no GTIN or MPN, which holds for a digital
 *     product made here and is not claimed for a shop item; google_product_category is optional, an
 *     id from Google's taxonomy (313 is Software > Computer Software); shipping is
 *     country:region:service:price with an empty position kept (`FI:::0.00 EUR`), and an intangible
 *     product is given shipping 0. `native_commerce(checkout_eligibility)` is not sent: missing means
 *     not eligible for Google's agent checkout, which Google's own page rules out for services and
 *     virtual items (developers.google.com/merchant/ucp/guides/overview/merchant-center).
 *   - OpenAI's product feed (read 2026-12-05): developers.openai.com/commerce/specs/file-upload/products
 *     (the "Product feed schema", listed as Stable): JSON Lines, UTF-8, one item per line. Required:
 *     item_id, title (aim for 150), description (plain text, aim for 5000), url, brand, seller_name,
 *     image_url, availability (`in_stock`, `out_of_stock`, `pre_order`, `backorder`, `unknown`),
 *     price ("79.99 USD": amount, one space, ISO 4217), target_countries (an array of ISO 3166-1
 *     alpha-2) and store_country. Optional and sent: is_eligible_search, condition, product_category
 *     (the seller's own path), seller_url. is_eligible_checkout is left out: omitted means disabled,
 *     and OpenAI's page says checkout needs a separately enabled integration.
 *   - Stripe (read 2026-10-08): docs.stripe.com/agentic-commerce/concepts/catalog-feed: a CSV; id,
 *     title, description, link, image_link, availability (in_stock), price ("15.00 USD"), brand, mpn
 *     (when no gtin), google_product_category, inventory_not_tracked (digital goods). Only what an
 *     agent can buy goes in: an order Stripe takes for anything else could not be delivered.
 * @structure merchantCenterTsv · googleMerchantTsv · openaiProductsJsonl · stripeCatalogCsv
 * @usage res.type('text/plain').send(googleMerchantTsv(listing, settings));
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial: merchantCenterTsv and stripeCatalogCsv moved here from
 *     merchant-feed.ts and write the listing's currency; googleMerchantTsv and openaiProductsJsonl new.
 */
import type { FeedListing, FeedProduct, FeedSettings } from './merchant-feed.js';
import { oneLine, moneyString } from './merchant-feed.js';

/** What a product is, in the seller's own words, for the feeds' free-text category columns. */
const TYPE_OF: Record<FeedProduct['kind'], string> = {
  'offer': 'Digital service',
  'app-tool': 'Software > Digital tool',
  'app-product': 'Software > Digital product',
  'shop-product': 'Shop',
};

/**
 * A tab-separated file: a header row, one product per line. The listing's own text is already one
 * line with no HTML (oneLine); here a value only loses a tab or a line break, so a category path
 * keeps its `>`. The last column of both files is one that always has a value, because Google's
 * file rules refuse a trailing tab at the end of a line.
 */
const tsv = (cols: string[], rows: string[][]): string =>
  [cols.join('\t'), ...rows.map((r) => r.map((v) => String(v).replace(/[\t\r\n]+/g, ' ').trim()).join('\t'))].join('\n') + '\n';

/** The Microsoft Merchant Center product feed: tab-separated, a header row, one row per product. */
export function merchantCenterTsv(listing: FeedListing, settings: FeedSettings): string {
  const cols = ['id', 'title', 'description', 'link', 'image_link', 'price', 'availability', 'condition', 'brand', 'identifier_exists', 'product_type', 'return_policy_labels', 'seller_name'];
  return tsv(cols, listing.products.map((p) => [
    p.id, p.title, p.description, p.link, p.imageLink, moneyString(p),
    p.inStock ? 'in stock' : 'out of stock', 'new', p.brand, p.physical ? '' : 'no', TYPE_OF[p.kind],
    settings.returnPolicyLabel ? oneLine(settings.returnPolicyLabel, 50) : '', p.brand,
  ]));
}

/** Google's taxonomy id for software, the one category this file can state without guessing. */
const GOOGLE_SOFTWARE = '313';

/**
 * The Google Merchant Center product feed: a tab-delimited text file. `shipping` is filled for a
 * digital product when the owner gave the country they sell to; a shop item's shipping is the
 * owner's own setting in Merchant Center.
 */
export function googleMerchantTsv(listing: FeedListing, settings: FeedSettings): string {
  const cols = ['id', 'title', 'description', 'link', 'image_link', 'availability', 'price', 'brand', 'identifier_exists', 'google_product_category', 'product_type', 'shipping', 'condition'];
  const country = settings.country ?? '';
  return tsv(cols, listing.products.map((p) => [
    p.id, p.title, oneLine(p.description, 5000), p.link, p.imageLink,
    p.inStock ? 'in_stock' : 'out_of_stock', moneyString(p), p.brand,
    p.physical ? '' : 'no',
    p.kind === 'app-tool' || p.kind === 'app-product' ? GOOGLE_SOFTWARE : '',
    TYPE_OF[p.kind],
    !p.physical && country ? `${country}:::0.00 ${p.currency}` : '',
    'new',
  ]));
}

/**
 * OpenAI's product feed: JSON Lines, one item per line. The countries are the one the owner gave,
 * or US, which is what OpenAI's standard upload targets today.
 */
export function openaiProductsJsonl(listing: FeedListing, settings: FeedSettings, storeUrl: string): string {
  const country = settings.country ?? 'US';
  return listing.products.map((p) => JSON.stringify({
    item_id: p.id,
    title: p.title,
    description: oneLine(p.description, 5000),
    url: p.link,
    brand: p.brand,
    seller_name: p.brand,
    image_url: p.imageLink,
    availability: p.inStock ? 'in_stock' : 'out_of_stock',
    price: moneyString(p),
    target_countries: [country],
    store_country: country,
    is_eligible_search: true,
    condition: 'new',
    product_category: TYPE_OF[p.kind],
    seller_url: storeUrl,
  })).join('\n') + (listing.products.length ? '\n' : '');
}

/** A value for a CSV cell (RFC 4180): quoted when it holds a comma, a quote or a line break. */
function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** The products an AI agent can buy through Stripe: the ones the order intake can deliver. */
export const stripeCatalogProducts = (listing: FeedListing): FeedProduct[] => listing.products.filter((p) => p.agentCheckout);

/** The Stripe Agentic Commerce product catalog: comma-separated, a header row, one row per product. */
export function stripeCatalogCsv(listing: FeedListing): string {
  const cols = ['id', 'title', 'description', 'link', 'image_link', 'availability', 'price', 'brand', 'mpn', 'google_product_category', 'inventory_not_tracked'];
  const rows = stripeCatalogProducts(listing).map((p) => [
    p.id, p.title, p.description, p.link, p.imageLink, 'in_stock', moneyString(p),
    p.brand, p.id, 'Software', 'true',
  ].map((v) => csvCell(oneLine(String(v), 5000))).join(','));
  return [cols.join(','), ...rows].join('\n') + '\n';
}
