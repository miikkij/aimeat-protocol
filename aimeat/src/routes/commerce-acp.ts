/**
 * @file src/routes/commerce-acp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ACP merchant surface (TARGET-033 phase 5): Agentic Commerce Protocol -shaped
 *   product feed + checkout endpoints over the same session service the native and UCP adapters
 *   use. The feed lists every PUBLIC, priced agent offer on the node as an ACP-ish product entry
 *   (sku = "offer:<agentGaii>:<offerId>"). Checkout completion settles through the node's
 *   registered payment handlers that settle money: every price here is money, and an item priced
 *   only in morsels is neither listed nor sold here (commerce/protocol-money.ts). The ChatGPT Instant Checkout
 *   program itself is gated on OpenAI's side — this is the merchant-side implementation kept
 *   ready, discoverable at /.well-known/acp.json.
 * @structure
 *   - GET  /v1/commerce/feed                      public product feed (ACP-shaped entries)
 *   - GET  /v1/commerce/tools                     priced app-tool catalog (MCP card pointer target);
 *                                                 ?include=own adds the caller's own free tools
 *   - GET  /.well-known/acp.json                  discovery document
 *   - POST /acp/v1/checkout_sessions              create ({ items: [{ id, quantity }] })
 *   - GET  /acp/v1/checkout_sessions/:id          read (buyer only)
 *   - POST /acp/v1/checkout_sessions/:id/complete ({ payment_data: { provider?, handler?, token? } })
 * @version-history
 *   2026-12-16 — The feed lists money-priced extension actions (sku "ext-call:<ext>:<action>", sold by the checkout's
 *     ext-call item) and the EXCHANGE offerings bought elsewhere, with their `purchase` address (federation phase A.6).
 *   2026-12-14 — GET /v1/commerce/tools says when it is cut: `truncated` (either half left tools out)
 *     and, with include=own, `own_total`. The own half stops at OWN_TOOLS_CAP (5000) instead of the
 *     feed's 500, and comes in key order: it was cut at 500 in heap order, without a word, and an
 *     agent took its owner's republished app for one without tools (incident
 *     get-v1-commerce-tools-include-own-cuts-an-owner-s-own-app-to).
 *   2026-11-28 — include=own asks caller.anonymous, the caller field that covers the minted anonymous token (secaudit2026nov26).
 *   2026-10-21 — include=own asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-16 — A session a completion has claimed reads as ACP status in_progress (QA audit S8-04).
 *   v1.7.0 — 2026-10-11 — Money only (ruling D4): the feed lists money prices and never the currency
 *     "MORSEL"; a checkout opens in a money currency (the request's `currency`, else the first one
 *     the items are priced in) or is refused MONEY_PRICE_REQUIRED; completion names its handler; the
 *     402 block leaves the morsel ledger out.
 *   v1.6.0 — 2026-10-08 — A checkout opened here is attributed to the agent that opened it
 *     (services/visibility/attribution.ts), so the seller's report counts it as an AI purchase.
 *   v1.5.1 — 2026-10-08 — GET /v1/commerce/tools?include=own treats the anonymous identity as no
 *     caller, so an anonymous request gets the priced catalog instead of 500.
 *   v1.5.0 — 2026-10-07 — GET /v1/commerce/tools?include=own: an authenticated caller also gets its
 *     own owner's unpriced callable app tools (price null, own: true), so an agent sees its owner's
 *     free tools in the same read as the priced ones (wish-commerce-tool-catalog-includes-the-caller-
 *     s-own-unpriced-cal). Never another owner's: only the caller's own owner's records are read.
 *   v1.4.0 — 2026-08-10 — Security audit H-3: pass the completing principal to completeSession.
 *   v1.3.0 — 2026-07-14 — Feed app-tool scan extracted to the shared app-tool-catalog enumerator +
 *     dedicated GET /v1/commerce/tools catalog endpoint (TARGET-034 phase D)
 *   v1.2.0 — 2026-07-14 — Feed lists unbound priced tools too (task path) + per-product
 *     `fulfillment: 'call' | 'task'` hint (TARGET-034 phase B)
 *   v1.1.0 — 2026-07-14 — app-tool products in the feed (sku "app-tool:<owner>/<appId>:<tool>")
 *     + app-tool sku checkout + caller JWT threaded into completeSession (TARGET-034 phase A)
 *   v1.1.0 — 2026-07-28 — /.well-known/acp.json carries the four fields the ACP discovery RFC §10
 *     requires — protocol{name,version,supported_versions}, api_base_url, transports,
 *     capabilities.services — plus CORS. It previously said `version: 'draft'` and nothing else a
 *     buyer agent could act on (agent-readability phase 09)
 *   v1.0.0 — 2026-07-13 — Initial ACP merchant surface (TARGET-033 phase 5)
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Offer } from '../models/offer-schemas.js';
import { listPricedAppTools, listOwnCallableAppTools } from '../commerce/app-tool-catalog.js';
import { listPricedActions, listMoneyOfferings } from '../commerce/feed-more.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { resolveIdentity } from '../utils/gaii.js';
import { agentAttribution } from '../services/visibility/attribution.js';
import {
  getSession, completeSession, CommerceError,
} from '../commerce/session-service.js';
import { assertMoneySession, createMoneySession, moneyHandlerFor } from '../commerce/protocol-money.js';
import type { CheckoutSessionRecord } from '../commerce/types.js';
import { PaymentError } from '../commerce/payment-handlers.js';
import { paymentChallenge } from '../commerce/x402.js';

const FEED_CAP = 500;

const CreateSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1).max(500),
    quantity: z.number().int().positive().max(1000).optional(),
  })).min(1).max(20),
  note: z.string().max(2000).optional(),
  /** A money currency; without it, the first one every item is priced in. */
  currency: z.string().min(3).max(10).optional(),
});
const CompleteSchema = z.object({
  payment_data: z.object({
    provider: z.string().max(100).optional(),
    handler: z.string().max(100).optional(),
    token: z.unknown().optional(),
  }).optional(),
});

/** ACP payment providers map onto our handler registry ids; with neither, the session names the choices. */
function handlerFor(paymentData?: { provider?: string; handler?: string }): string | undefined {
  if (paymentData?.handler) return paymentData.handler;
  if (paymentData?.provider === 'stripe') return 'com.stripe.spt';
  return undefined;
}

function parseSku(id: string):
  | { kind: 'offer'; agent: string; offer_id: string }
  | { kind: 'app-tool'; app: string; tool: string }
  | { kind: 'ext-call'; app: string; tool: string }
  | { kind: 'package'; agent: string; app: string; offer_id: string } {
  const parts = id.split(':');
  if (parts[0] === 'offer' && parts.length >= 3) {
    return { kind: 'offer', agent: parts[1] as string, offer_id: parts.slice(2).join(':') };
  }
  if (parts[0] === 'app-tool' && parts.length >= 3) {
    return { kind: 'app-tool', app: parts[1] as string, tool: parts.slice(2).join(':') };
  }
  // One money-priced call of an extension action (federation phase A.6): "ext-call:<ext>:<action>".
  if (parts[0] === 'ext-call' && parts.length >= 3) {
    return { kind: 'ext-call', app: parts[1] as string, tool: parts.slice(2).join(':') };
  }
  // A group id carries "::", so a package sku separates its parts with "|".
  if (id.startsWith('package:')) {
    const [repository, groupId, offerId] = id.slice('package:'.length).split('|');
    if (repository && groupId) return { kind: 'package', agent: repository, app: groupId, offer_id: offerId || 'buy' };
  }
  throw new CommerceError('INVALID_ITEM', 400, `Unparseable sku: ${id} (use "offer:<agentGaii>:<offerId>", "app-tool:<owner>/<appId>:<tool>", "ext-call:<extension>:<action>" or "package:<repository>|<group id>|buy")`);
}

/** ACP status vocabulary over our lifecycle. */
/**
 * The ACP specification version this node's discovery document and checkout surface are written
 * against (agentic-commerce-protocol rfcs/rfc.discovery.md §5.1). Bump it together with the
 * surface, never ahead of it — the field is a conformance claim a buyer agent acts on.
 */
const ACP_VERSION = '2026-01-30';

const ACP_STATUS: Record<CheckoutSessionRecord['status'], string> = {
  open: 'ready_for_payment', completed: 'completed', cancelled: 'canceled', expired: 'expired',
  // A completion has claimed the session and is running (commerce/session-claim.ts; QA audit S8-04).
  completing: 'in_progress',
};

function toAcpSession(s: CheckoutSessionRecord) {
  return {
    id: s.id,
    status: ACP_STATUS[s.status] ?? s.status,
    currency: s.currency,
    line_items: s.items.map((i) => ({
      id: i.kind === 'app-tool' ? `app-tool:${i.app ?? i.agent}:${i.offerId}`
        : i.kind === 'ext-call' ? `ext-call:${i.app ?? i.agent}:${i.offerId}`
        : i.kind === 'package' ? `package:${i.agent}|${i.app ?? ''}|${i.offerId}` : `offer:${i.agent}:${i.offerId}`,
      title: i.title, quantity: i.quantity,
      unit_price: i.unitPrice, total: i.unitPrice * i.quantity,
    })),
    totals: [{ type: 'total', amount: s.total }],
    ...(s.receipt ? { payment: { receipt: s.receipt } } : {}),
    ...(s.fulfillment ? { fulfillment: s.fulfillment } : {}),
    expires_at: s.expiresAt,
  };
}

function sendAcpError(res: Response, config: AimeatConfig, err: unknown): void {
  const e = (err instanceof CommerceError || err instanceof PaymentError)
    ? err
    : new CommerceError('COMMERCE_ERROR', 500, (err as { message?: string }).message ?? 'Unexpected commerce error');
  res.status(e.statusCode).json({
    ...error(config.nodeId, e.code, e.message),
    ...(e.statusCode === 402 ? paymentChallenge(config, [], { moneyOnly: true }) : {}),
  });
}

export function commerceAcpRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // ── Discovery + feed (public, also served when commerce is disabled — they say so) ──

  router.get('/.well-known/acp.json', (_req, res) => {
    const b = config.baseUrl;
    // Discovery is public metadata; a browser-resident buyer agent must be able to read it.
    res.set('Access-Control-Allow-Origin', '*');
    res.json({
      // ACP discovery RFC §10. This document previously carried `version: 'draft'` and none of the
      // four required fields, so a buyer agent following the spec found no protocol, no API base
      // and no service list — it could not tell this was an ACP seller at all.
      protocol: {
        name: 'acp',
        version: ACP_VERSION,
        supported_versions: [ACP_VERSION],
      },
      api_base_url: `${b}/acp/v1`,
      // REST only, deliberately. The node runs an MCP server, but the ACP surface is not exposed
      // over it, and listing "mcp" would send a buyer to a transport that does not answer ACP.
      transports: ['rest'],
      capabilities: {
        // Only what this node actually serves: checkout session create / get / complete. Orders,
        // carts and delegate_payment are ACP services we have no routes for.
        services: ['checkout'],
      },
      version: ACP_VERSION,
      commerce_enabled: config.commerceEnabled,
      feed: { url: `${b}/v1/commerce/feed`, format: 'json' },
      checkout: { base_url: `${b}/acp/v1/checkout_sessions` },
      // App-tool products also surface IN-PAGE via the WebMCP bridge (TARGET-034 phase C).
      webmcp: { library: `${b}/v1/libs/aimeat-webmcp.js`, app_listing: `${b}/v1/apps/{owner}/{filename}/webmcp` },
      note: 'ACP merchant surface over the AIMEAT commerce core. Every price is money, and payment settles on the SELLER\'s own Stripe account, by stablecoin to the seller\'s own address, or offline by invoice.',
    });
  });

  // Every PUBLIC, priced agent offer on the node, as an ACP-shaped product entry.
  router.get('/v1/commerce/feed', async (_req, res) => {
    if (!config.commerceEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Commerce is disabled on this node')); return;
    }
    const { items } = await storage.listAllMemory({ prefix: 'agents.', limit: 2000 });
    const products: Array<Record<string, unknown>> = [];
    for (const rec of items) {
      if (!/^agents\.[^.]+\.offers$/.test(rec.key)) continue;
      const offers = ((rec.value as { offers?: Offer[] } | undefined)?.offers) ?? [];
      for (const offer of offers) {
        if ((offer.visibility ?? 'private') !== 'public') continue;
        // A product here has a money price. An offer priced only in morsels is not listed: a morsel
        // paces writes and is not a currency (commerce/protocol-money.ts).
        if (!offer.priceMoney) continue;
        const price = { amount: offer.priceMoney.amount, currency: offer.priceMoney.currency, unit: 'per-call', scale: 6 };
        products.push({
          id: `offer:${rec.ownerGaii}:${offer.id}`,
          title: offer.title,
          description: offer.ask,
          price,
          availability: 'in_stock',
          seller: { agent: rec.ownerGaii },
          ...(offer.tags?.length ? { tags: offer.tags } : {}),
        });
        if (products.length >= FEED_CAP) break;
      }
      if (products.length >= FEED_CAP) break;
    }
    // Priced app-tools (TARGET-034): every PUBLIC apps.{appId}.tools manifest contributes its
    // priced tools as products (sku "app-tool:<owner>/<appId>:<tool>"). `fulfillment` tells the
    // buyer what completion does: 'call' = the backing capability runs synchronously and the
    // result rides on the session; 'task' = an agent TASK is queued for the app owner (phase B).
    // One shared scanner (app-tool-catalog.ts) feeds this, /v1/commerce/tools, and the MCP card.
    if (products.length < FEED_CAP) {
      for (const t of await listPricedAppTools(storage, config, FEED_CAP - products.length)) {
        // Money-priced tools only, for the same reason as the offers above.
        if (!t.priceMoney) continue;
        const appId = t.app.split('/').slice(1).join('/');
        products.push({
          id: t.sku,
          title: `${appId} · ${t.name}`,
          description: t.description,
          price: { amount: t.priceMoney.amount, currency: t.priceMoney.currency, unit: 'per-call', scale: 6 },
          availability: 'in_stock',
          fulfillment: t.fulfillment,
          seller: { app: t.app },
        });
      }
    }
    // Money-priced extension actions and the EXCHANGE offerings the checkout does not sell as an app
    // tool, each with how it is bought (federation phase A.6, commerce/feed-more.ts).
    if (products.length < FEED_CAP) products.push(...await listPricedActions(storage, config, FEED_CAP - products.length));
    if (products.length < FEED_CAP) products.push(...await listMoneyOfferings(storage, FEED_CAP - products.length));
    res.json({ version: 'draft', updated_at: new Date().toISOString(), products, total: products.length });
  });

  // The dedicated priced-app-tool catalog (TARGET-034 phase D): the MCP Server Card's
  // commerce_tools target — full normalized entries (sku, schema, price, WebMCP invoke,
  // ready-made checkout item) from the same shared scanner the feed uses. Public.
  //
  // ?include=own adds the AUTHENTICATED caller's own owner's unpriced callable tools after the priced
  // entries, each with `price: null` and `own: true`, so an agent reads what it can buy and what its
  // owner gives it for free in one call. Opt-in, so a client that reads the catalog as "things for
  // sale" sees the same list it always did. An anonymous caller or a visitor from another node has no
  // owner here and gets the priced catalog unchanged. The own entries are not sold, so they are
  // served even when commerce is off; the priced half is then empty.
  router.get('/v1/commerce/tools', async (req, res) => {
    const include = typeof req.query.include === 'string' ? req.query.include.split(',') : [];
    // The anonymous identity anonymous mode injects is no caller: callerOf refuses it (v1.0.1), and
    // asking anyway answered 500 to every anonymous ?include=own on such a node.
    const caller = include.includes('own') && req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null;
    const ownerGhii = caller && !caller.anonymous && !caller.visitor ? caller.ownerGhii : null;
    if (!config.commerceEnabled && !ownerGhii) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Commerce is disabled on this node')); return;
    }
    // One entry past the cap is asked for, so the answer knows whether the priced half was cut.
    const pricedRead = config.commerceEnabled ? await listPricedAppTools(storage, config, FEED_CAP + 1) : [];
    const priced = pricedRead.slice(0, FEED_CAP);
    // The own half has its own, larger cap (OWN_TOOLS_CAP): an agent that does not find its owner's
    // tool here concludes the tool does not exist (incident 2026-12-14, the own half was cut at 500).
    const own = ownerGhii ? await listOwnCallableAppTools(storage, config, ownerGhii) : null;
    const tools = [...priced, ...(own?.tools ?? [])];
    const truncated = pricedRead.length > FEED_CAP || (own !== null && own.total > own.tools.length);
    res.json({
      version: 'draft',
      updated_at: new Date().toISOString(),
      note: 'Priced app-tools sellable through the commerce checkout. Payment IS the invocation: open + complete a checkout session with checkout_item (+ your input); a callable tool returns its result on session.fulfillment.results, a task tool queues the order. Unpaid HTTP invokes answer 402 with x402 accepts.'
        + (ownerGhii ? ' Entries with own: true are your own owner\'s unpriced tools: no checkout, POST your input to webmcp.invoke with your token.' : '')
        + (truncated ? ' This answer is cut: not every tool is listed. Read one app\'s tools with GET /v1/apps/<owner>/<file>/webmcp or the MCP tool aimeat_app_tools_get.' : ''),
      checkout: { create: { method: 'POST', url: `${config.baseUrl}/v1/commerce/checkout-sessions` } },
      tools,
      total: tools.length,
      truncated,
      ...(own ? { own_total: own.total } : {}),
    });
  });

  // ── Checkout (authenticated; every session here is in money, commerce/protocol-money.ts) ──

  router.use('/acp/v1', (_req, res, next) => {
    if (!config.commerceEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Commerce checkout is disabled on this node')); return;
    }
    next();
  });

  async function loadOwnSession(req: Request): Promise<CheckoutSessionRecord> {
    const buyerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const id = decodeURIComponent(req.params.id as string);
    const session = await getSession(storage, buyerGhii, id, config);
    if (!session) throw new CommerceError('SESSION_NOT_FOUND', 404, `Checkout session not found: ${id}`);
    assertMoneySession(session);
    return session;
  }

  router.post('/acp/v1/checkout_sessions', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message)); return; }
    try {
      const session = await createMoneySession(storage, config, {
        buyerOwner: req.auth!.owner as string,
        buyerIdentity: resolveIdentity(req.auth!, config.nodeId),
        items: parsed.data.items.map((i) => ({ ...parseSku(i.id), quantity: i.quantity ?? 1 })),
        note: parsed.data.note,
        attribution: agentAttribution({ userAgent: req.get('user-agent'), gaii: resolveIdentity(req.auth!, config.nodeId) }),
      }, parsed.data.currency);
      res.status(201).json(toAcpSession(session));
    } catch (err) { sendAcpError(res, config, err); }
  });

  router.get('/acp/v1/checkout_sessions/:id', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    try { res.json(toAcpSession(await loadOwnSession(req))); }
    catch (err) { sendAcpError(res, config, err); }
  });

  router.post('/acp/v1/checkout_sessions/:id/complete', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    const parsed = CompleteSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message)); return; }
    try {
      const session = await loadOwnSession(req);
      const callerJwt = (req.headers.authorization || '').replace('Bearer ', '');
      const completed = await completeSession(
        storage, config, session,
        moneyHandlerFor(session, handlerFor(parsed.data.payment_data)),
        parsed.data.payment_data?.token,
        callerJwt,
        req.auth ? { sub: req.auth.sub, roles: req.auth.roles, scopes: req.auth.scopes ?? [], appGrantId: req.auth.app_grant ?? null } : null,
      );
      res.json(toAcpSession(completed));
    } catch (err) { sendAcpError(res, config, err); }
  });

  return router;
}
