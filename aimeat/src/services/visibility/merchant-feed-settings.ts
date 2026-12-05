/**
 * @file src/services/visibility/merchant-feed-settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's product feeds (layer E): the switch and choices (`signals.visibility.feed`)
 *   and the push of the catalog into the owner's OWN Stripe for Stripe's Agentic Commerce Suite,
 *   which is the documented way Copilot Checkout reaches a Stripe merchant.
 *
 *   THE OWNER'S OWN ACCOUNTS ONLY. Merchant Center (Microsoft's and Google's) fetches a feed from the
 *   place's address with the owner's own account there; the catalog goes into the owner's own Stripe
 *   with the secret key the owner set for selling (commerce.psp). The node holds no Merchant Center,
 *   OpenAI or Stripe account of its own and pushes nothing anywhere else.
 *
 *   ONE RECORD. The choices, the last Stripe import and the last fetch of each feed file are fields of
 *   `signals.visibility.feed`. The fetch note is written on the record's version and at most once in
 *   FETCH_NOTE_MS per feed, so a reader that fetches often does not turn every GET into a write.
 *
 *   WHAT EACH FEED NEEDS AT THE OTHER END, as the services' own pages said on 2026-12-05:
 *   - Google: a Merchant Center account with the website verified and claimed, and a product source
 *     "Add products from a file" > "Enter a link to your file" (support.google.com/merchants/answer/12158380,
 *     fetched every 24 hours by default). Product links must be on the claimed domain. Google lists no
 *     services ("Labor, time, effort, expertise ... are not allowed", answer/6150006).
 *   - OpenAI: the seller applies (chatgpt.com/merchants: "Merchants can apply to share product data";
 *     "If you've already applied, you're on the waitlist"; "Shopping is currently live for ChatGPT
 *     users in the U.S."), and after approval gives the feed as a hosted URL in the merchant portal
 *     (developers.openai.com/commerce/guides/submit-product-feeds). A feed opens no checkout
 *     ("Checkout requires a separately enabled integration"), so this node builds none for it.
 *   - Microsoft: a Merchant Center store and a feed with "Automatically download file from URL".
 *     Copilot Checkout: "Only English-language merchants who sell to US buyers are eligible at this
 *     time (supporting USD)" (about.ads.microsoft.com/en/solutions/technology/agentic-commerce).
 *
 *   THE STRIPE IMPORT, as docs.stripe.com/api/v2/commerce/product-catalog-imports describes it
 *   (read 2026-10-08): POST /v2/commerce/product_catalog/imports { feed_type: product, mode },
 *   then PUT the CSV to status_details.awaiting_upload.upload_url.url (valid five minutes), then
 *   GET the import for its status. The API is a preview: the version header is pinned here and the
 *   answer is kept on the record so the owner sees what Stripe said.
 * @structure FEED_KEY · getFeedSettings · setFeedSettings · feedChannelOn · feedUrls · noteFeedFetch ·
 *   describeFeed · syncStripeCatalog · FeedSettingsError
 * @usage const s = await setFeedSettings(storage, ownerGhii, { enabled: true, currency: 'EUR' });
 * @version-history
 *   v1.1.0 — 2026-12-05 — The feed currency (EUR or USD), the country, a switch per feed (Microsoft,
 *     Google, OpenAI), the last fetch of each feed file, and describeFeed's `feeds`: per feed its
 *     address, what it carries by kind, its last fetch and what the seller does at the other end.
 *   v1.0.0 — 2026-10-08 — Initial (layer E).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { FeedSettings, FeedChannel, FeedCurrency, FeedKind, FeedListing } from './merchant-feed.js';
import { listOwnerProducts, feedCurrencyOf, feedCurrencies, moneyString } from './merchant-feed.js';
import { stripeCatalogCsv, stripeCatalogProducts } from './merchant-feed-formats.js';
import { openPspSecret } from '../../commerce/psp-secrets.js';
import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';
import { readText } from '../../utils/read-capped.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

/** The most of a Stripe answer this reads. An import object is a few kB. */
const STRIPE_BODY_MAX = 512 * 1024;

export const FEED_KEY = 'signals.visibility.feed';
/** The version header the Stripe catalog import is pinned to. */
export const STRIPE_CATALOG_VERSION = '2026-09-30.preview';

export interface StripeImportState {
  id: string | null;
  status: string;
  at: string;
  successCount: number | null;
  errorCount: number | null;
  /** Stripe's own words when it refused or failed, or the first row errors. */
  message: string | null;
}

/** A feed file: the three the owner switches, and the Stripe catalog file. */
export type FeedFile = FeedChannel | 'stripe';
/** When a feed file was last fetched, and by whom as far as the request said. */
export interface FeedFetch { at: string; reader: 'google' | 'microsoft' | 'openai' | 'stripe' | 'other' }

export interface StoredFeed extends FeedSettings {
  lastStripeImport: StripeImportState | null;
  lastFetch?: Partial<Record<FeedFile, FeedFetch>>;
  updatedAt: string;
}

export class FeedSettingsError extends Error {
  constructor(public code: string, public statusCode: number, message: string) {
    super(message);
    this.name = 'FeedSettingsError';
  }
}

const EMPTY: StoredFeed = {
  enabled: false, brand: null, returnPolicyLabel: null, productLinks: {}, storeUrl: null, stripeProfileId: null,
  lastStripeImport: null, updatedAt: '',
};

function parseFeed(value: unknown): StoredFeed {
  const v = (value ?? {}) as Partial<StoredFeed>;
  return {
    ...EMPTY, ...v,
    enabled: v.enabled === true,
    productLinks: v.productLinks && typeof v.productLinks === 'object' ? { ...v.productLinks } : {},
  };
}

export async function getFeedSettings(storage: Storage, ownerGhii: string): Promise<StoredFeed> {
  return parseFeed((await storage.getMemory(ownerGhii, FEED_KEY))?.value);
}

async function writeFeed(storage: Storage, ownerGhii: string, feed: StoredFeed): Promise<void> {
  const existing = await storage.getMemory(ownerGhii, FEED_KEY);
  const now = new Date().toISOString();
  await storage.setMemory({
    key: FEED_KEY, ownerGaii: ownerGhii, value: feed as unknown as Record<string, unknown>,
    visibility: 'owner', tags: ['signal-visibility'], ttlHours: null,
    version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
  } as MemoryRecord);
}

export interface FeedSettingsInput {
  enabled?: boolean;
  brand?: string | null;
  returnPolicyLabel?: string | null;
  storeUrl?: string | null;
  stripeProfileId?: string | null;
  /** Merged into the stored map; a null value removes that sku's link. */
  productLinks?: Record<string, string | null>;
  /** The currency the feeds show prices in. */
  currency?: string;
  /** The country the owner sells to, two letters; null removes it. */
  country?: string | null;
  /** A switch per feed; only the ones given change. */
  feeds?: Partial<Record<FeedChannel, boolean>>;
}

const MAX_LINKS = 500;
const CHANNELS: readonly FeedChannel[] = ['microsoft', 'google', 'openai'];

/** Whether a feed's address answers: the main switch, and the feed's own (Microsoft is on unless switched off). */
export function feedChannelOn(feed: Pick<FeedSettings, 'enabled' | 'feeds'>, channel: FeedFile): boolean {
  if (!feed.enabled) return false;
  if (channel === 'stripe') return true;
  const own = feed.feeds?.[channel];
  return channel === 'microsoft' ? own !== false : own === true;
}

/** Change the owner's feed settings. Only the fields given change; a bad value is refused before any write. */
export async function setFeedSettings(storage: Storage, ownerGhii: string, input: FeedSettingsInput): Promise<StoredFeed> {
  const url = (raw: string, field: string): string => {
    const u = URL.parse(raw);
    if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) {
      throw new FeedSettingsError('INVALID_INPUT', 400, `${field} must be an absolute https address.`);
    }
    return u.toString();
  };
  const feed = await getFeedSettings(storage, ownerGhii);
  if (input.enabled !== undefined) feed.enabled = input.enabled;
  if (input.brand !== undefined) feed.brand = input.brand ? input.brand.trim().slice(0, 70) || null : null;
  if (input.returnPolicyLabel !== undefined) {
    feed.returnPolicyLabel = input.returnPolicyLabel ? input.returnPolicyLabel.trim().slice(0, 50) || null : null;
  }
  if (input.storeUrl !== undefined) feed.storeUrl = input.storeUrl ? url(input.storeUrl, 'store_url') : null;
  if (input.stripeProfileId !== undefined) {
    const id = input.stripeProfileId ? input.stripeProfileId.trim() : '';
    if (id && !/^profile_[A-Za-z0-9]{4,60}$/.test(id)) {
      throw new FeedSettingsError('INVALID_INPUT', 400, 'stripe_profile_id is the Stripe network profile id from Agentic commerce in the Stripe Dashboard, profile_ followed by letters and digits.');
    }
    feed.stripeProfileId = id || null;
  }
  if (input.currency !== undefined) {
    const taken = feedCurrencies();
    const wanted = String(input.currency).toUpperCase();
    if (!(taken as string[]).includes(wanted)) {
      throw new FeedSettingsError('CURRENCY_NOT_SUPPORTED', 400, `currency must be one of ${taken.join(', ') || '(none: no payment handler on this node settles money)'}: the payment setup of this place takes no ${wanted.slice(0, 10)}.`);
    }
    feed.currency = wanted as FeedCurrency;
  }
  if (input.country !== undefined) {
    const c = input.country ? input.country.trim().toUpperCase() : '';
    if (c && !/^[A-Z]{2}$/.test(c)) throw new FeedSettingsError('INVALID_INPUT', 400, 'country is the two-letter code of the country you sell to, such as FI or US.');
    feed.country = c || null;
  }
  if (input.feeds) {
    const next = { ...(feed.feeds ?? {}) };
    for (const channel of CHANNELS) {
      const on = input.feeds[channel];
      if (on !== undefined) next[channel] = on === true;
    }
    feed.feeds = next;
  }
  if (input.productLinks) {
    for (const [sku, link] of Object.entries(input.productLinks)) {
      if (!sku || sku.length > 300 || ['__proto__', 'constructor', 'prototype'].includes(sku)) {
        throw new FeedSettingsError('INVALID_INPUT', 400, `product_links has a key that is not a sku: ${sku.slice(0, 40)}`);
      }
      if (link === null) delete feed.productLinks[sku];
      else feed.productLinks[sku] = url(link, `product_links["${sku}"]`);
    }
    if (Object.keys(feed.productLinks).length > MAX_LINKS) {
      throw new FeedSettingsError('INVALID_INPUT', 400, `At most ${MAX_LINKS} product links.`);
    }
  }
  feed.updatedAt = new Date().toISOString();
  await writeFeed(storage, ownerGhii, feed);
  return feed;
}

/** Whether the operator left this layer on for the node. On unless set to false. */
export const nodeAllowsFeeds = (config: AimeatConfig): boolean => config.merchantFeedEnabled !== false;

/** The public feed addresses of one owner. */
export function feedUrls(config: AimeatConfig, ownerName: string): { merchant_center: string; google_merchant: string; openai_products: string; stripe_catalog: string } {
  const base = `${config.baseUrl.replace(/\/$/, '')}/v1/visibility/feeds/${encodeURIComponent(ownerName)}`;
  return {
    merchant_center: `${base}/merchant-center.txt`,
    google_merchant: `${base}/google-merchant.txt`,
    openai_products: `${base}/openai-products.jsonl`,
    stripe_catalog: `${base}/stripe-catalog.csv`,
  };
}

/** How long one feed's fetch note stands before the next fetch by the same reader writes again. */
const FETCH_NOTE_MS = 5 * 60_000;

/** Who fetched, from the User-Agent: the feed readers this file names, else `other`. Never the raw header. */
function readerOf(userAgent: string | undefined): FeedFetch['reader'] {
  const ua = (userAgent ?? '').toLowerCase();
  if (/google|adsbot/.test(ua)) return 'google';
  if (/bingbot|msnbot|adidxbot|microsoft/.test(ua)) return 'microsoft';
  if (/openai|gptbot|chatgpt|oai-/.test(ua)) return 'openai';
  if (/stripe/.test(ua)) return 'stripe';
  return 'other';
}

/**
 * Keep when a feed file was last fetched, on the record's version (services/record-cas.ts), so it
 * never overwrites a settings change made at the same moment. Never throws: a fetch is answered
 * whether or not its note could be written.
 */
export async function noteFeedFetch(storage: Storage, ownerGhii: string, file: FeedFile, userAgent: string | undefined): Promise<void> {
  const reader = readerOf(userAgent);
  try {
    await updateRecord(storage, ownerGhii, FEED_KEY, parseFeed, (cur) => {
      const last = cur.lastFetch?.[file];
      if (last && last.reader === reader && Date.now() - Date.parse(last.at) < FETCH_NOTE_MS) return UNCHANGED;
      return { ...cur, lastFetch: { ...(cur.lastFetch ?? {}), [file]: { at: new Date().toISOString(), reader } } };
    }, { tag: 'signal-visibility', ttlHours: null, visibility: 'owner' });
  } catch (e) {
    logger.warn('merchant-feed: a feed fetch could not be noted', { file, error: String(e) });
  }
}

const KINDS: readonly FeedKind[] = ['offer', 'app-tool', 'app-product', 'shop-product'];
const byKind = (products: Array<{ kind: FeedKind }>): Record<FeedKind, number> =>
  Object.fromEntries(KINDS.map((k) => [k, products.filter((p) => p.kind === k).length])) as Record<FeedKind, number>;

/** One feed as the page and the tool read it. `needs` are codes a page says in the reader's language; `todo` says the same in English. */
function feedBlock(
  id: FeedFile, feed: StoredFeed, url: string, format: string, listing: FeedListing,
  needs: Array<[code: string, sentence: string] | null>, extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const products = id === 'stripe' ? stripeCatalogProducts(listing) : listing.products;
  const open = needs.filter((n): n is [string, string] => !!n);
  return {
    id, on: feedChannelOn(feed, id), url, format, currency: feedCurrencyOf(feed),
    carries: { total: products.length, by_kind: byKind(products) },
    last_fetch: feed.lastFetch?.[id] ?? null,
    needs: open.map(([code]) => code), todo: open.map(([, sentence]) => sentence), ...extra,
  };
}

/**
 * The feed as REST and MCP answer it: the settings, the public addresses, what is listed and what
 * was left out with the reason, each feed with what it carries and what the seller does at the other
 * end, the agent checkout's state, the last Stripe import, and what the owner still has to do.
 */
export async function describeFeed(
  storage: Storage, config: AimeatConfig, ownerGhii: string, ownerName: string,
): Promise<Record<string, unknown>> {
  const feed = await getFeedSettings(storage, ownerGhii);
  const currency = feedCurrencyOf(feed);
  const listing = await listOwnerProducts(storage, config, ownerGhii, feed, currency);
  const urls = feedUrls(config, ownerName);
  const psp = (await storage.getMemory(ownerGhii, 'commerce.psp'))?.value as { secretKey?: unknown } | undefined;
  const hasKey = !!openPspSecret(config, psp?.secretKey);
  const toStore = listing.products.filter((p) => p.linkIsStore).length;
  const services = listing.products.filter((p) => p.kind === 'offer').length;

  const todo: string[] = [];
  if (!feed.enabled) todo.push('Switch the feeds on (enabled: true): until then every feed address answers 404.');
  if (listing.products.length === 0) todo.push(`Give a public offer, an app tool, an app's product or a shop item a ${currency} price in whole cents: only those can be listed in this currency.`);
  if (toStore) todo.push(`${toStore} product(s) link to the store's front page. Merchant Center expects a page per product with the same price: set product_links for them.`);
  if (!feed.returnPolicyLabel) todo.push('Set the return policy in Merchant Center (Store settings > UCP settings) and give its label here (return_policy_label); Microsoft requires one for Copilot Checkout.');
  if (!feed.stripeProfileId) todo.push('For AI platforms that pay through this server\'s own UCP checkout (Stripe shared payment tokens), give your Stripe network profile id (stripe_profile_id, profile_…) from Agentic commerce in the Stripe Dashboard.');
  todo.push('In your own Merchant Center account, add a feed with "Automatically download file from URL" and the merchant_center address. Merchant Center fetches it once a day, so a price change reaches it by the next day.');

  const feeds = [
    feedBlock('microsoft', feed, urls.merchant_center, 'tab-separated text', listing, [
      ['microsoft_account', 'In your own Microsoft Merchant Center store, add a feed with "Automatically download file from URL" and this address. It is fetched once a day.'],
      feed.returnPolicyLabel ? null : ['return_policy', 'Set the return policy in Merchant Center (Store settings > UCP settings) and give its label here (return_policy_label); Microsoft requires one for Copilot Checkout.'],
      toStore ? ['product_pages', `${toStore} product(s) link to the store's front page. Merchant Center expects a page per product with the same price: set product_links for them.`] : null,
      currency === 'USD' ? null : ['copilot_usd', 'Copilot Checkout takes only English-language merchants who sell to US buyers, in USD. A euro feed is listed in Microsoft Shopping; for Copilot Checkout give Merchant Center this address with ?currency=USD.'],
    ]),
    feedBlock('google', feed, urls.google_merchant, 'tab-delimited text', listing, [
      ['google_account', 'In your own Google Merchant Center account, verify and claim your website, then add a product source: "Add products from a file" > "Enter a link to your file", with this address. Google fetches it every 24 hours by default.'],
      ['google_domain', 'Google accepts a product only when its page is on the website you claimed in Merchant Center: set store_url and product_links to pages on that website.'],
      feed.country ? null : ['country', 'Give the country you sell to (country, two letters): the feed then states shipping 0 for a digital product, which Google requires in most countries.'],
      services ? ['google_services', `${services} product(s) are offers of an agent. Google lists no services (work, time or expertise that leaves no product); Merchant Center disapproves those rows.`] : null,
    ]),
    feedBlock('openai', feed, urls.openai_products, 'JSON Lines', listing, [
      ['openai_approval', 'OpenAI takes a product feed only from a seller it approved. Apply at chatgpt.com/merchants; an applicant is on a waitlist, and shopping in ChatGPT is live for users in the United States. After approval, give this address as the hosted URL in OpenAI\'s merchant portal.'],
      ['openai_no_checkout', 'An accepted feed shows the products in ChatGPT and opens no checkout there: OpenAI enables checkout as a separate integration, and a buyer completes the purchase on the product\'s own page.'],
      feed.country ? null : ['country', 'Give the country you sell to (country, two letters): without it the feed says US, which OpenAI\'s standard format targets today.'],
    ], { status: 'waits_for_approval', countries: [feed.country ?? 'US'] }),
    feedBlock('stripe', feed, urls.stripe_catalog, 'CSV', listing, [
      hasKey ? null : ['stripe_key', 'Set your Stripe secret key for selling in the Wallet tab (Selling & payments), signed in yourself.'],
      feed.stripeProfileId ? null : ['stripe_profile', 'Give your Stripe network profile id (stripe_profile_id, profile_…) from Agentic commerce in the Stripe Dashboard.'],
    ], { last_import: feed.lastStripeImport }),
  ];

  return {
    enabled: feed.enabled,
    node_enabled: nodeAllowsFeeds(config),
    brand: feed.brand,
    return_policy_label: feed.returnPolicyLabel,
    store_url: feed.storeUrl,
    stripe_profile_id: feed.stripeProfileId ?? null,
    currency,
    currencies: feedCurrencies(),
    country: feed.country ?? null,
    product_links: feed.productLinks,
    urls,
    feeds,
    // The place's own agent checkout (UCP, no account): what it sells and whether it can charge.
    checkout: {
      currencies: feedCurrencies(), stripe_key: hasKey, stripe_profile: !!feed.stripeProfileId,
      ready: hasKey && !!feed.stripeProfileId,
      sells: byKind(listing.products.filter((p) => p.agentCheckout)),
    },
    products: listing.products.map((p) => ({
      id: p.id, sku: p.sku, kind: p.kind, title: p.title, price: moneyString(p),
      price_micros: p.priceMicros, currency: p.currency,
      prices: p.prices.map((x) => moneyString({ priceMicros: x.amount, currency: x.currency })),
      agent_checkout: p.agentCheckout, in_stock: p.inStock, link: p.link, link_is_store_front: p.linkIsStore,
    })),
    skipped: listing.skipped,
    stripe: feed.lastStripeImport,
    todo,
    reading: 'Every feed shows one currency: the one chosen here, or the one a fetch names with ?currency=EUR or ?currency=USD. A product with no price in it is left out and named in skipped. Offers and app tools can be bought by an AI agent through this place\'s own checkout; an app\'s one-time product and a shop item are listed with their page and bought there. Copilot Checkout serves US buyers in USD. Packages are not listed: a package installs on an AIMEAT node, and a shopper in a chat has none.',
  };
}

/** One Stripe call with the owner's key, JSON in and out. Stripe's own message comes back on failure. */
async function stripeV2(key: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await safeFetch(`https://api.stripe.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      'Stripe-Version': STRIPE_CATALOG_VERSION,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const text = await readText(res, STRIPE_BODY_MAX);
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(text) as Record<string, unknown>; } catch (e) {
    // A proxy or an outage answers HTML: keep the first words of it as the reason.
    logger.warn('merchant-feed: Stripe answered something that is not JSON', { status: res.status, error: String(e) });
    parsed = { error: { message: text.slice(0, 200) } };
  }
  if (!res.ok) {
    const msg = (parsed.error as { message?: string } | undefined)?.message ?? `Stripe answered ${res.status}`;
    throw new FeedSettingsError('STRIPE_REFUSED', res.status === 401 || res.status === 403 ? 403 : 502, msg);
  }
  return parsed;
}

function importState(obj: Record<string, unknown>): StripeImportState {
  const status = String(obj.status ?? 'unknown');
  const details = (obj.status_details ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const d = details[status] ?? {};
  const samples = Array.isArray(d.samples) ? (d.samples as Array<{ field?: string; error_message?: string }>) : [];
  return {
    id: typeof obj.id === 'string' ? obj.id : null,
    status,
    at: new Date().toISOString(),
    successCount: typeof d.success_count === 'number' ? d.success_count : null,
    errorCount: typeof d.error_count === 'number' ? d.error_count : null,
    message: typeof d.failure_message === 'string' ? d.failure_message
      : samples.length ? samples.slice(0, 3).map((s) => `${s.field ?? '?'}: ${s.error_message ?? ''}`).join('; ') : null,
  };
}

/**
 * Push the owner's catalog into their own Stripe, or, with `checkOnly`, read the last import's
 * status again. The result is kept on the feed record either way.
 */
export async function syncStripeCatalog(
  storage: Storage, config: AimeatConfig, ownerGhii: string, opts: { checkOnly?: boolean } = {},
): Promise<StripeImportState> {
  const feed = await getFeedSettings(storage, ownerGhii);
  const psp = (await storage.getMemory(ownerGhii, 'commerce.psp'))?.value as { secretKey?: unknown } | undefined;
  const key = openPspSecret(config, psp?.secretKey);
  if (!key) {
    throw new FeedSettingsError('PSP_NOT_CONFIGURED', 409, 'No Stripe key is set for selling. The owner sets it in the Wallet tab (Selling & payments), signed in themselves.');
  }
  let state: StripeImportState;
  if (opts.checkOnly) {
    if (!feed.lastStripeImport?.id) throw new FeedSettingsError('NOT_FOUND', 404, 'No catalog was sent to Stripe yet.');
    state = importState(await stripeV2(key, 'GET', `/v2/commerce/product_catalog/imports/${encodeURIComponent(feed.lastStripeImport.id)}`));
  } else {
    if (!feed.enabled) throw new FeedSettingsError('FEED_OFF', 409, 'The product feed is off. Switch it on first (enabled: true).');
    const listing = await listOwnerProducts(storage, config, ownerGhii, feed);
    if (stripeCatalogProducts(listing).length === 0) {
      throw new FeedSettingsError('NOTHING_TO_SEND', 409, `No product can be sent: an offer or a tool needs a public ${feedCurrencyOf(feed)} price in whole cents.`);
    }
    const created = await stripeV2(key, 'POST', '/v2/commerce/product_catalog/imports', {
      feed_type: 'product', mode: 'replace', metadata: { file_name: 'aimeat-catalog.csv' },
    });
    const upload = ((created.status_details as Record<string, { upload_url?: { url?: string } }> | undefined)?.awaiting_upload?.upload_url?.url) ?? null;
    if (!upload) throw new FeedSettingsError('STRIPE_REFUSED', 502, 'Stripe gave no upload address for the catalog.');
    const put = await safeFetch(upload, {
      method: 'PUT', headers: { 'Content-Type': 'text/csv' }, body: stripeCatalogCsv(listing),
      signal: AbortSignal.timeout(30_000),
    });
    if (!put.ok) throw new FeedSettingsError('STRIPE_REFUSED', 502, `Stripe refused the catalog file (${put.status}).`);
    state = { ...importState(created), status: 'processing' };
  }
  feed.lastStripeImport = state;
  feed.updatedAt = new Date().toISOString();
  await writeFeed(storage, ownerGhii, feed);
  return state;
}
