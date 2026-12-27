/**
 * @file src/routes/visibility-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's product feeds over REST (layer E): read and change the feed, push the
 *   catalog into the owner's own Stripe, and the four public feed files (Microsoft Merchant Center,
 *   Google Merchant Center, OpenAI's product feed, the Stripe catalog) that a reader with the address
 *   fetches. A fetch may name the currency (`?currency=EUR` or `USD`); without it the feed shows the
 *   owner's chosen currency. The MCP tool aimeat_visibility_feed calls the same service functions
 *   (services/visibility/merchant-feed-settings.ts).
 *
 *   THE PUBLIC FILES ANSWER ONE 404 for every failure: an unknown owner, a feed that is off, a node
 *   that switched feeds off. The address must not tell a stranger which accounts exist or sell.
 * @structure visibilityFeedRouter
 * @usage router.use(visibilityFeedRouter(config, storage)); // from visibilityRouter
 * @version-history
 *   2026-12-27 — The feeds of a closed account answer the same 404 (consumer accounts phase 5).
 *   v1.1.0 — 2026-12-05 — The Google Merchant Center and OpenAI feed files, `currency`, `country` and
 *     `feeds` in the settings, `?currency=` on a fetch, and a note of each fetch on the feed record.
 *   v1.0.0 — 2026-10-08 — Initial (layer E).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { callerOf } from '../middleware/caller.js';
import { localAccountOf } from '../utils/gaii.js';
import { ownerWithheld } from '../storage/withheld.js';
import {
  getFeedSettings, setFeedSettings, syncStripeCatalog, describeFeed, nodeAllowsFeeds, feedChannelOn, noteFeedFetch,
  FeedSettingsError, type FeedFile,
} from '../services/visibility/merchant-feed-settings.js';
import { listOwnerProducts, feedCurrencies, feedCurrencyOf } from '../services/visibility/merchant-feed.js';
import { merchantCenterTsv, googleMerchantTsv, openaiProductsJsonl, stripeCatalogCsv } from '../services/visibility/merchant-feed-formats.js';

const FeedSchema = z.object({
  enabled: z.boolean().optional(),
  brand: z.string().max(70).nullable().optional(),
  return_policy_label: z.string().max(50).nullable().optional(),
  store_url: z.string().max(2048).nullable().optional(),
  stripe_profile_id: z.string().max(80).nullable().optional(),
  product_links: z.record(z.string().max(300), z.string().max(2048).nullable()).optional(),
  currency: z.string().min(3).max(3).optional(),
  country: z.string().max(2).nullable().optional(),
  feeds: z.object({ microsoft: z.boolean().optional(), google: z.boolean().optional(), openai: z.boolean().optional() }).strict().optional(),
}).strict();

const SyncSchema = z.object({ check_only: z.boolean().optional() }).strict();

export function visibilityFeedRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const publicLimit = rateLimit({ windowMs: 60_000, max: 60, keyBy: 'ip' });

  /** The account whose feed this is, with its name. A visitor from another node has none here. */
  function ownerOf(req: Request, res: Response): { ghii: string; name: string } | null {
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.visitor) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'A session from another node has no product feed here.'));
      return null;
    }
    return { ghii: caller.ownerGhii, name: caller.owner };
  }
  const fail = (res: Response, e: unknown): void => {
    if (e instanceof FeedSettingsError) { res.status(e.statusCode).json(error(config.nodeId, e.code, e.message)); return; }
    throw e;
  };

  router.get('/v1/visibility/feed', requireAuth(), requireScope('signals:read'), async (req, res) => {
    const owner = ownerOf(req, res);
    if (!owner) return;
    res.json(success(config.nodeId, await describeFeed(storage, config, owner.ghii, owner.name)));
  });

  router.put('/v1/visibility/feed', requireAuth(), requireScope('signals:write'), async (req, res) => {
    const parsed = FeedSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    const owner = ownerOf(req, res);
    if (!owner) return;
    try {
      await setFeedSettings(storage, owner.ghii, {
        enabled: parsed.data.enabled, brand: parsed.data.brand, returnPolicyLabel: parsed.data.return_policy_label,
        storeUrl: parsed.data.store_url, productLinks: parsed.data.product_links, stripeProfileId: parsed.data.stripe_profile_id,
        currency: parsed.data.currency, country: parsed.data.country, feeds: parsed.data.feeds,
      });
    } catch (e) { fail(res, e); return; }
    res.json(success(config.nodeId, await describeFeed(storage, config, owner.ghii, owner.name), [
      { description: 'Push the catalog into your own Stripe', method: 'POST', url: '/v1/visibility/feed/stripe-sync' },
    ]));
  });

  router.post('/v1/visibility/feed/stripe-sync', requireAuth(), requireScope('signals:write'), async (req, res) => {
    const parsed = SyncSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.message)); return; }
    const owner = ownerOf(req, res);
    if (!owner) return;
    if (!nodeAllowsFeeds(config)) { res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Product feeds are switched off on this node.')); return; }
    try {
      res.json(success(config.nodeId, { stripe: await syncStripeCatalog(storage, config, owner.ghii, { checkOnly: parsed.data.check_only }) }));
    } catch (e) { fail(res, e); }
  });

  // ── The public feed files ──────────────────────────────────────────────────────────────────

  async function publicFeed(req: Request, res: Response, file: FeedFile): Promise<void> {
    const notFound = (): void => { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Unknown feed', undefined, undefined, [])); };
    const name = String(req.params.owner ?? '');
    if (!/^[a-z0-9_-]{1,60}$/i.test(name) || !nodeAllowsFeeds(config)) return notFound();
    const ghii = `${name}@${config.nodeId}`;
    if (!localAccountOf(ghii) || ownerWithheld(ghii) || !(await storage.getOwner(name))) return notFound();
    const feed = await getFeedSettings(storage, ghii);
    if (!feedChannelOn(feed, file)) return notFound();
    // The currency a fetch names, when it is one this place takes. Any other is refused by name: a
    // reader that asked for one currency is never handed prices in another.
    const asked = typeof req.query.currency === 'string' ? req.query.currency.toUpperCase() : '';
    const currency = asked ? feedCurrencies().find((c) => c === asked) ?? null : feedCurrencyOf(feed);
    if (!currency) {
      res.status(400).json(error(config.nodeId, 'CURRENCY_NOT_SUPPORTED', `This feed is read in ${feedCurrencies().join(' or ')}; the payment setup of this place takes no other currency.`));
      return;
    }
    const listing = await listOwnerProducts(storage, config, ghii, feed, currency);
    void noteFeedFetch(storage, ghii, file, req.get('user-agent'));
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (file === 'microsoft') res.type('text/plain; charset=utf-8').send(merchantCenterTsv(listing, feed));
    else if (file === 'google') res.type('text/plain; charset=utf-8').send(googleMerchantTsv(listing, feed));
    else if (file === 'openai') {
      res.type('application/jsonl; charset=utf-8').send(openaiProductsJsonl(listing, feed, feed.storeUrl ?? `${config.baseUrl.replace(/\/$/, '')}/`));
    } else res.type('text/csv; charset=utf-8').send(stripeCatalogCsv(listing));
  }

  router.get('/v1/visibility/feeds/:owner/merchant-center.txt', publicLimit, (req, res) => publicFeed(req, res, 'microsoft'));
  router.get('/v1/visibility/feeds/:owner/google-merchant.txt', publicLimit, (req, res) => publicFeed(req, res, 'google'));
  router.get('/v1/visibility/feeds/:owner/openai-products.jsonl', publicLimit, (req, res) => publicFeed(req, res, 'openai'));
  router.get('/v1/visibility/feeds/:owner/stripe-catalog.csv', publicLimit, (req, res) => publicFeed(req, res, 'stripe'));

  return router;
}
