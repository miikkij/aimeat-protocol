/**
 * @file src/routes/commerce-ucp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description UCP checkout adapter (TARGET-033 phase 4): Universal Commerce Protocol (2026-04-08)
 *   shaped endpoints over the protocol-agnostic session service. Implements the conformance
 *   basics — `ucp.version` + `ucp.capabilities` echoed in every response, capability intersection
 *   against the calling platform's profile from the `UCP-Agent` header (fetched via safeFetch,
 *   best-effort) — and the three checkout endpoints. Settlement uses the node's registered
 *   payment handlers that settle money (cards on the seller's own Stripe account, invoice,
 *   stablecoin); a session here is always in money (commerce/protocol-money.ts).
 *   Item ids: "offer:<agentGaii>:<offerId>" or "app-tool:<owner>/<appId>:<tool>".
 * @structure
 *   - POST  /ucp/v1/checkout-sessions            create ({ line_items: [{ item:{id}|ref, quantity }] })
 *   - GET   /ucp/v1/checkout-sessions/:id        read (buyer only)
 *   - PATCH /ucp/v1/checkout-sessions/:id        update line_items OR { cancel: true }
 *   - POST  /ucp/v1/checkout-sessions/:id/complete  ({ payment: { handler?, instrument? } })
 * @version-history
 *   2026-12-22 — A changed cart names the session that changes it (services/quota/room.ts RoomWriter).
 *   v1.5.1 — 2026-10-27 — The UCP-Agent profile is read under a 256 KB ceiling (secaudit2026oct26, keyIsPublished:uncapped-body siblings).
 *   v1.5.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): commerce:buy (an app: contract:spend, which completeSession also asks) on POST /ucp/v1/checkout-sessions/:id/complete. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.4.0 — 2026-10-11 — Money only (ruling D4): a session opens in the request's money currency,
 *     else the first one its items are priced in, or is refused MONEY_PRICE_REQUIRED; a morsel
 *     session opened elsewhere is not shown here; completion names its handler; the session's
 *     handler list and the 402 block leave the morsel ledger out.
 *   v1.3.0 — 2026-10-08 — Mounts the UCP 2026-08-25 guest checkout (routes/ucp-checkout.ts).
 *   v1.2.0 — 2026-10-08 — A checkout opened here is attributed to the platform named in UCP-Agent, or
 *     the User-Agent (services/visibility/attribution.ts), for the seller's AI visibility report.
 *   v1.1.0 — 2026-08-10 — Security audit H-3: pass the completing principal to completeSession.
 *   v1.1.0 — 2026-07-14 — app-tool item ids ("app-tool:<owner>/<appId>:<tool>") + inline ref form
 *     + caller JWT threaded into completeSession (TARGET-034 phase A)
 *   v1.0.0 — 2026-07-13 — Initial UCP adapter (TARGET-033 phase 4)
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { callerOf } from '../middleware/caller.js';
import { error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { safeFetch } from '../utils/url-validator.js';
import { readJson } from '../utils/read-capped.js';
import { logger } from '../utils/logger.js';
import {
  getSession, updateSessionItems, cancelSession, completeSession, CommerceError,
} from '../commerce/session-service.js';
import type { CheckoutSessionRecord } from '../commerce/types.js';
import type { SellableRef } from '../commerce/sellable-resolvers.js';
import { PaymentError } from '../commerce/payment-handlers.js';
import { assertMoneySession, createMoneySession, moneyHandlerFor, moneyPaymentHandlers } from '../commerce/protocol-money.js';
import { paymentChallenge } from '../commerce/x402.js';
import { agentAttribution } from '../services/visibility/attribution.js';
import { ucpCheckoutRouter } from './ucp-checkout.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';

export const UCP_VERSION = '2026-04-08';
const UCP_CAPABILITIES = [{ name: 'dev.ucp.shopping.checkout', version: '1' }];

const LineItemSchema = z.object({
  item: z.union([
    z.object({ id: z.string().min(1).max(500) }),
    z.object({
      kind: z.enum(['offer', 'app-tool', 'package']).optional(),
      agent: z.string().max(300).optional(),
      offer_id: z.string().min(1).max(100).optional(),
      tool: z.string().min(1).max(100).optional(),
      app: z.string().min(3).max(300).optional(),
      input: z.record(z.string(), z.unknown()).optional(),
    }).refine((i) => !!(i.offer_id || i.tool), { message: 'Each item needs offer_id (offers) or tool (app-tools)' }),
  ]),
  quantity: z.number().int().positive().max(1000).optional(),
});
const CreateSchema = z.object({
  line_items: z.array(LineItemSchema).min(1).max(20),
  note: z.string().max(2000).optional(),
  currency: z.string().min(3).max(10).optional(),
});
const PatchSchema = z.object({
  line_items: z.array(LineItemSchema).optional(),
  cancel: z.boolean().optional(),
}).refine((b) => b.cancel === true || !!b.line_items, { message: 'Provide line_items to update or cancel:true' });
const CompleteSchema = z.object({
  payment: z.object({ handler: z.string().max(100).optional(), instrument: z.unknown().optional() }).optional(),
});

/** "offer:<agentGaii>:<offerId>" | "app-tool:<owner>/<appId>:<tool>" → SellableRef */
function parseItemId(id: string): SellableRef {
  const parts = id.split(':');
  if (parts[0] === 'offer' && parts.length >= 3) {
    return { kind: 'offer', agent: parts[1] as string, offer_id: parts.slice(2).join(':') };
  }
  if (parts[0] === 'app-tool' && parts.length >= 3) {
    return { kind: 'app-tool', app: parts[1] as string, tool: parts.slice(2).join(':') };
  }
  // A group id carries "::", so a package id separates its parts with "|".
  if (id.startsWith('package:')) {
    const [repository, groupId, offerId] = id.slice('package:'.length).split('|');
    if (repository && groupId) return { kind: 'package', agent: repository, app: groupId, offer_id: offerId || 'buy' };
  }
  throw new CommerceError('INVALID_ITEM', 400, `Unparseable item id: ${id} (use "offer:<agentGaii>:<offerId>", "app-tool:<owner>/<appId>:<tool>" or "package:<repository>|<group id>|buy")`);
}

function toRefs(lineItems: z.infer<typeof CreateSchema>['line_items']): SellableRef[] {
  return lineItems.map((li) => {
    const ref: SellableRef = 'id' in li.item ? parseItemId(li.item.id) : { ...li.item };
    ref.quantity = li.quantity ?? 1;
    return ref;
  });
}

const itemId = (i: CheckoutSessionRecord['items'][number]) =>
  i.kind === 'app-tool' ? `app-tool:${i.app ?? i.agent}:${i.offerId}`
    : i.kind === 'package' ? `package:${i.agent}|${i.app ?? ''}|${i.offerId}`
      : `offer:${i.agent}:${i.offerId}`;

/** Map our session record onto a UCP-shaped checkout_session. */
function toUcpSession(s: CheckoutSessionRecord) {
  return {
    id: s.id,
    status: s.status,
    currency: s.currency,
    line_items: s.items.map((i) => ({
      item: { id: itemId(i), title: i.title },
      quantity: i.quantity,
      unit_price: i.unitPrice,
      total: i.unitPrice * i.quantity,
    })),
    totals: { grand_total: s.total },
    payment: {
      handlers: moneyPaymentHandlers().map((h) => ({ id: h.id, currencies: h.currencies })),
      ...(s.receipt ? { receipt: s.receipt } : {}),
    },
    ...(s.fulfillment ? { fulfillment: s.fulfillment } : {}),
    expires_at: s.expiresAt,
    created_at: s.createdAt,
    updated_at: s.updatedAt,
  };
}

/**
 * Capability negotiation (best-effort): the platform advertises its profile URL in the UCP-Agent
 * header; we fetch it and intersect capabilities. A failed fetch never blocks checkout — the
 * response then carries only OUR capabilities.
 */
async function negotiate(req: Request): Promise<Array<{ name: string; version: string }>> {
  const profileUrl = req.headers['ucp-agent'];
  if (typeof profileUrl !== 'string' || !/^https?:\/\//.test(profileUrl)) return UCP_CAPABILITIES;
  try {
    const res = await safeFetch(profileUrl, { signal: AbortSignal.timeout(3000) });
    // Read under a ceiling: the address comes from the request header (secaudit2026oct26).
    const profile = await readJson(res, 256 * 1024) as { ucp?: { capabilities?: unknown } };
    // UCP declares `capabilities` as an object keyed by capability name. Profiles in the wild also
    // carry the older array-of-{name} shape (this node served one until 2026-07-28), and a peer
    // whose shape we do not read intersects to nothing — which silently degrades to "no shared
    // capabilities" rather than failing loudly. Read both.
    const caps = profile.ucp?.capabilities;
    const theirs = new Set(
      Array.isArray(caps)
        ? (caps as Array<{ name?: string }>).map((c) => c.name)
        : (caps && typeof caps === 'object' ? Object.keys(caps) : []),
    );
    const shared = UCP_CAPABILITIES.filter((c) => theirs.has(c.name));
    return shared.length ? shared : UCP_CAPABILITIES;
  } catch (err) {
    logger.warn(`[ucp] platform profile fetch failed (${profileUrl}): ${err instanceof Error ? err.message : String(err)}`);
    return UCP_CAPABILITIES;
  }
}

function ucpEnvelope(capabilities: Array<{ name: string; version: string }>, body: object) {
  return { ucp: { version: UCP_VERSION, capabilities }, ...body };
}

function sendUcpError(res: Response, config: AimeatConfig, err: unknown): void {
  const e = (err instanceof CommerceError || err instanceof PaymentError)
    ? err
    : new CommerceError('COMMERCE_ERROR', 500, (err as { message?: string }).message ?? 'Unexpected commerce error');
  res.status(e.statusCode).json(ucpEnvelope(UCP_CAPABILITIES, {
    ...error(config.nodeId, e.code, e.message),
    ...(e.statusCode === 402 ? paymentChallenge(config, [], { moneyOnly: true }) : {}),
  }));
}

export function commerceUcpRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  router.use('/ucp/v1', (_req, res, next) => {
    if (!config.commerceEnabled) {
      res.status(503).json(ucpEnvelope(UCP_CAPABILITIES, error(config.nodeId, 'FEATURE_DISABLED', 'Commerce checkout is disabled on this node')));
      return;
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

  router.post('/ucp/v1/checkout-sessions', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(ucpEnvelope(UCP_CAPABILITIES, error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message))); return; }
    try {
      const capabilities = await negotiate(req);
      const session = await createMoneySession(storage, config, {
        buyerOwner: req.auth!.owner as string,
        buyerIdentity: resolveIdentity(req.auth!, config.nodeId),
        items: toRefs(parsed.data.line_items),
        note: parsed.data.note,
        attribution: agentAttribution({ ucpAgent: req.get('ucp-agent'), userAgent: req.get('user-agent'), gaii: resolveIdentity(req.auth!, config.nodeId) }),
      }, parsed.data.currency);
      res.status(201).json(ucpEnvelope(capabilities, { checkout_session: toUcpSession(session) }));
    } catch (err) { sendUcpError(res, config, err); }
  });

  router.get('/ucp/v1/checkout-sessions/:id', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    try {
      const session = await loadOwnSession(req);
      res.json(ucpEnvelope(UCP_CAPABILITIES, { checkout_session: toUcpSession(session) }));
    } catch (err) { sendUcpError(res, config, err); }
  });

  router.patch('/ucp/v1/checkout-sessions/:id', requireAuth(), requireScope('commerce:buy'), async (req, res) => {
    const parsed = PatchSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(ucpEnvelope(UCP_CAPABILITIES, error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message))); return; }
    try {
      let session = await loadOwnSession(req);
      session = parsed.data.cancel === true
        ? await cancelSession(storage, session, config)
        : await updateSessionItems(storage, config, session, toRefs(parsed.data.line_items!), callerOf(req, config.nodeId, storage).auth);
      res.json(ucpEnvelope(UCP_CAPABILITIES, { checkout_session: toUcpSession(session) }));
    } catch (err) { sendUcpError(res, config, err); }
  });

  router.post('/ucp/v1/checkout-sessions/:id/complete', requireAuth(), requireRestScope('commerce:buy', { orScope: 'contract:spend' }), async (req, res) => {
    const parsed = CompleteSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(ucpEnvelope(UCP_CAPABILITIES, error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message))); return; }
    try {
      const session = await loadOwnSession(req);
      const callerJwt = (req.headers.authorization || '').replace('Bearer ', '');
      const completed = await completeSession(storage, config, session, moneyHandlerFor(session, parsed.data.payment?.handler), parsed.data.payment?.instrument, callerJwt, req.auth ? { sub: req.auth.sub, roles: req.auth.roles, scopes: req.auth.scopes ?? [], appGrantId: req.auth.app_grant ?? null } : null);
      res.json(ucpEnvelope(UCP_CAPABILITIES, { checkout_session: toUcpSession(completed) }));
    } catch (err) { sendUcpError(res, config, err); }
  });

  // UCP 2026-08-25 for AI shopping platforms buying for a person with no account here (layer E),
  // at /ucp/2026-08-25. This 2026-04-08 surface for signed-in AIMEAT buyers stays as it is.
  router.use(ucpCheckoutRouter(config, storage));

  return router;
}
