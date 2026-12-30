/**
 * @file src/routes/commerce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Native REST adapter of the commerce core (TARGET-033): checkout sessions over the
 *   protocol-agnostic session service. Create → (update/cancel) → complete with a payment handler;
 *   completion fulfills each line item as an agent TASK on the offer-ask path. Auth mirrors the
 *   offer-invoke precedent (requireAuth, identity via resolveIdentity; sessions are readable and
 *   mutable only by the buyer owner). UCP/ACP/x402 adapters mount beside this later — same core.
 * @structure
 *   - POST   /v1/commerce/checkout-sessions            create (items: [{agent, offer_id, quantity?}])
 *   - GET    /v1/commerce/checkout-sessions/:id        read (buyer only; lazy expiry)
 *   - PATCH  /v1/commerce/checkout-sessions/:id        replace items OR { cancel: true }
 *   - DELETE /v1/commerce/checkout-sessions/:id        remove an unfinished session (409 when completed)
 *   - POST   /v1/commerce/checkout-sessions/:id/complete  charge + fulfill (payment.handler optional)
 *   - GET    /v1/commerce/payout                       which rails can pay this seller
 *   - PUT/DELETE /v1/commerce/payout/x402              the seller's stablecoin address
 *   - PUT/DELETE /v1/commerce/payout/stripe            the seller's OWN Stripe secret
 *   - PUT    /v1/commerce/payout/invoice               invoice credit for items delivered at once
 *   - GET/PUT /v1/commerce/app-tools/:app_id           an app's sellable tool manifest
 * @version-history
 *   2026-12-30 — A path parameter with a `%` in it is a text (routeText), not a 500 (security review portion 98).
 *   2026-12-30 — An app grant lists, reads, changes, cancels and removes only the checkouts it opened
 *     (commerce/checkout-opener.ts).
 *   2026-12-28 — Node 5.0.0: the buyer's side of a hold refuses commerce:sell alone.
 *   2026-12-26 — Opening and completing a checkout take an optional idempotency_key (commerce/checkout-key.ts;
 *     security review portion U4).
 *   2026-12-25 — Imports X402_HANDLER_ID from commerce/x402-facilitator.ts, where it moved.
 *   2026-12-25 — A line that names an extension takes every address the extension's calls take, and a plain
 *     name is read for the app that opens the checkout (commerce/cart-extension-names.ts).
 *   2026-12-25 — A line item takes `expected_price` and `expected_currency`, the price the buyer read, and a
 *     refusal carries its details (commerce/expected-price.ts; security review portion 56).
 *   2026-12-24 — The card page route keeps who opened the page, so what it pays is delivered as them when the
 *     person never comes back (commerce/card-page-opener.ts).
 *   2026-12-22 — A hold is placed, and released by its buyer, with commerce:buy or contract:spend;
 *     commerce:sell alone still passes with the Deprecation headers until 5.0.0 (security review
 *     portion 34, F-1d38fe6068).
 *   2026-12-22 — The payout settings are changed on the stored record (changePsp), DELETE
 *     /v1/commerce/payout/stripe removes the webhook's signing secret too, and GET /v1/commerce/payout
 *     says whether one is stored (security review portion 34, F-3ff974ab6d).
 *   2026-12-22 — The card page route uses or returns a payment the seller still holds from an earlier try
 *     before it opens a page (`already_paid`, or 409 EARLIER_PAYMENT_HELD); opening and changing a session
 *     name the writer, so an owner's own checkout makes room in their bin (security review portion 34).
 *   2026-12-16 — GET /v1/commerce/payout reads the card rail and the invoice choice through readPspStatus
 *     (commerce/psp-record.ts), which aimeat_commerce_psp_status reads too; the answer is the same
 *     (portion 17 coherence remark 20).
 *   2026-12-14 (round 2) — GET /v1/commerce/app-tools/:app_id reads a manifest through
 *     services/app-tools/read.ts, the node MCP tool's function, for the CLI and connector tool.
 *   2026-12-14 — PUT /v1/commerce/app-tools/:app_id publishes an app's tool manifest through
 *     services/app-tools/publish.ts, the node MCP tool's function, for the CLI and connector tool.
 *   v1.11.0 — 2026-11-28 — DELETE /v1/commerce/checkout-sessions/:id removes the buyer's unfinished session;
 *     a completed or completing one answers 409 with the reason. Creating and changing a session answer
 *     413 QUOTA_EXCEEDED past the memory limits and 429 RATE_LIMITED past the opening pace
 *     (commerce/session-record.ts; secaudit2026nov26).
 *   2026-11-25 — An app grant holding neither checkout word opens, reads, changes, pays on the card
 *     page and completes a checkout for its own subscription, and cancels its renewal (checkoutGate,
 *     commerce/app-checkout-reach.ts); a plan of another app's extension answers NOT_THIS_APPS_PRODUCT.
 *   2026-11-21 — Opening, listing, reading and changing a checkout session take contract:spend as well
 *     as commerce:buy (CHECKOUT_SCOPES). An app grant cannot hold commerce:buy, so the library's
 *     openCheckout, subscribe and buyOffer were refused for every app, while the card page and the
 *     completion already took contract:spend.
 *   2026-10-31 — A line item may be `{ kind: 'package-account', app: <group id> }`, a package its author
 *     sells to accounts of this node (services/packages/sale/package-account-checkout.ts).
 *   2026-10-27 — The card page route keeps the Stripe session it opened on the checkout (rememberCardPage),
 *     so the webhook completes only from it (secaudit2026oct26).
 *   2026-10-18 — POST /v1/commerce/checkout-sessions/:id/card: Stripe's own card page for a person,
 *     on the seller's Stripe account; completion takes handler com.stripe.checkout (Comicland v3 A-4).
 *     Line kind `subscription`; GET /v1/commerce/subscriptions and POST …/:ext/:plan/cancel (A-5).
 *   2026-10-16 — PUT /v1/commerce/payout/invoice admits the owner's agent holding commerce:sell and
 *     writes the owner's record through commerce/psp-record.ts, the function aimeat_commerce_invoice_set
 *     calls; readPsp and writePsp moved there unchanged (the chat path for the S8-03 setting).
 *   2026-10-16 — GET /v1/commerce/payout admits the owner's agent holding commerce:sell and reads the owner's
 *     record, as aimeat_commerce_psp_status does on the node MCP; the payout writes stay owner-only, and
 *     aimeat_commerce_psp_delete now refuses an agent as DELETE /payout/stripe does (QA audit D2-02).
 *   2026-10-16 — PUT /v1/commerce/payout/invoice sets whether the seller takes invoice payment for items
 *     delivered as soon as a checkout completes (off by default); GET /v1/commerce/payout reports it as
 *     invoice.accept_immediate (QA audit S8-03).
 *   v1.10.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): commerce:buy (an app: contract:spend, which completeSession also asks) on POST /v1/commerce/checkout-sessions/:id/complete. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.9.0 — 2026-10-11 — A line item may be `{ kind: 'pacing-pack', quantity }`, pacing capacity the
 *     operator sells for money (commerce/pacing-pack.ts); it needs no offer_id or tool.
 *   v1.8.1 — 2026-10-09 — A typed commerce or payment error keeps its sentence through the 500 text
 *     filter (keepErrorMessage); an untyped one answers with the filter's sentence (secrets audit d4, d5).
 *   v1.8.0 — 2026-10-08 — A checkout may carry `attribution` (the page's Referer and utm_source); the
 *     session keeps the channel it names, never the values. An agent's checkout is attributed to the
 *     agent (services/visibility/attribution.ts).
 *   v1.7.1 — 2026-09-26 — A hold's seller comes from localAccountName (utils/gaii.ts), which keeps an
 *     identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.7.0 — 2026-09-16 — The Stripe secrets are stored encrypted (commerce/psp-secrets.ts): every
 *     write to commerce.psp seals them, and PUT /payout/stripe refuses on a node with no encryption
 *     key. The plain key had been readable through the generic memory doors.
 *   v1.6.0 — 2026-08-10 — Security audit H-3: pass the completing principal to completeSession so the
 *     spend gate can see it.
 *   v1.5.0 — 2026-08-06 — Hold rail (TINKI phase 1): POST/GET /v1/commerce/holds,
 *     GET /:id, POST /:id/capture (seller, partial allowed), POST /:id/release
 *   v1.4.0 — 2026-07-28 — Stripe credentials are set here (PUT/DELETE /v1/commerce/payout/stripe)
 *     beside the x402 address, replacing the removed edition's own endpoint; the two rail writes
 *     share writePsp, which keeps the record's version instead of resetting it on every edit
 *   v1.3.0 — 2026-07-14 — app-tool line items ({kind:'app-tool', app:'owner/appId', tool, input})
 *     + caller JWT threaded into completeSession for callable fulfillment (TARGET-034 phase A)
 *   v1.2.0 — 2026-07-13 — Item kinds via the sellable-resolver registry + x402-style 402 accepts (phases 4–5)
 *   v1.1.0 — 2026-07-13 — List endpoints, commerceEnabled gate, config TTL (phase 2)
 *   v1.0.0 — 2026-07-13 — Initial native checkout adapter (TARGET-033 phase 1)
 */
import { routeText } from '../utils/uri-decode.js';
import { Router } from 'express';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAnyScope, requireAuth, requireRole, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { keepErrorMessage } from '../middleware/internal-error-text.js';
import { resolveIdentity, localAccountName } from '../utils/gaii.js';
import { pageAttribution, agentAttribution } from '../services/visibility/attribution.js';
import { visitSignals } from '../utils/visit-signals.js';
import { callerOf } from '../middleware/caller.js';
import { isEvmAddressShape, toChecksumAddress, checksumIsWrong, settlementAssetMatch, probeIsContract } from '../commerce/evm-address.js';
import {
  createSession, getSession, updateSessionItems, cancelSession, completeSession, CommerceError,
  listReachedSessions, listOrders, removeSession,
} from '../commerce/session-service.js';
import { openerReaches, openingApp } from '../commerce/checkout-opener.js';
import { CHECKOUT_KEY_MAX } from '../commerce/checkout-key.js';
import { createHold, getHold, listHolds, captureHold, releaseHold } from '../commerce/hold-book.js';
import type { CheckoutSessionRecord } from '../commerce/types.js';
import { PaymentError } from '../commerce/payment-handlers.js';
import { paymentChallenge, x402ExactAccepts } from '../commerce/x402.js';
import { X402_HANDLER_ID, decodeXPayment, getX402Network, getX402Asset, x402SettlementCurrencies } from '../commerce/x402-facilitator.js';
import { pspSecretHint } from '../commerce/psp-secrets.js';
import { readPsp, readPspStatus, changePsp, setInvoiceAcceptImmediate, type PspRecord } from '../commerce/psp-record.js';
import { getEncryptionKey } from '../services/encryption.js';
import { requireRestScope } from '../auth/rest-scope-gate.js';
import { denyScope403 } from '../auth/deny.js';
import { publishAppTools } from '../services/app-tools/publish.js';
import { readAppTools } from '../services/app-tools/read.js';
import { validateBody } from '../models/schemas.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

/** The body PUT /v1/commerce/app-tools/:app_id takes: the MCP tool's input from its catalog entry, less the app in the path. */
const AppToolsPublishBody = z.object(zodShapeFor('aimeat_app_tools_publish')).omit({ app_id: true }).strict();
import { openStripeCheckout, STRIPE_CHECKOUT_HANDLER_ID } from '../commerce/stripe-checkout.js';
import { rememberCardPage } from '../commerce/session-claim.js';
import { cardPageOpenerOf } from '../commerce/card-page-opener.js';
import { settleBeforeCardPage } from '../commerce/session-card-page.js';
import { listSubscriptions, cancelSubscription, readSubscription } from '../commerce/subscriptions.js';
import { cartAsMeant, extensionAsMeant } from '../commerce/cart-extension-names.js';
import { appCheckoutReach, checkoutSpendRefusal, notOwnMessage, CHECKOUT_SCOPES, NOT_OWN_CODE, type CartLine } from '../commerce/app-checkout-reach.js';


/**
 * `gate`, or an app's own subscription (commerce/app-checkout-reach.ts): an app grant holding neither
 * checkout word passes when every line of `cartOf` is a subscription plan of the extension that
 * serves this app, and is refused NOT_THIS_APPS_PRODUCT when a plan is another app's. Every other
 * caller and cart meets `gate` unchanged.
 */
function checkoutGate(config: AimeatConfig, storage: Storage, gate: RequestHandler, cartOf: (req: Request) => Promise<CartLine[] | null>): RequestHandler {
  return async (req, res, next) => {
    if (!req.auth?.app_grant || !req.auth.roles.includes('app')) return gate(req, res, next);
    const caller = callerOf(req, config.nodeId, storage);
    if (CHECKOUT_SCOPES.some(w => caller.has(w))) return gate(req, res, next);
    let cart: CartLine[] | null;
    try {
      cart = await cartOf(req);
    } catch (err) {
      // A session that is not this buyer's meets the scope gate, as it did before this rule.
      if (err instanceof CommerceError && err.code === 'SESSION_NOT_FOUND') return gate(req, res, next);
      return next(err);
    }
    const reach = await appCheckoutReach(storage, req.auth.app_grant, cart ?? []);
    if (reach.kind === 'own') return next();
    if (reach.kind === 'foreign') { res.status(403).json(error(config.nodeId, NOT_OWN_CODE, notOwnMessage(reach))); return; }
    return gate(req, res, next);
  };
}

const ItemsSchema = z.array(z.object({
  kind: z.enum(['offer', 'app-tool', 'ext-call', 'package', 'package-account', 'pacing-pack', 'subscription', 'membership']).optional(),
  agent: z.string().min(1).max(300).optional(),
  offer_id: z.string().min(1).max(100).optional(),
  /** app-tool: the tool name (alias for offer_id) — from the app's apps.{appId}.tools manifest. */
  tool: z.string().min(1).max(100).optional(),
  /** app-tool: "ownerName/appId" — locates the tool manifest. */
  app: z.string().min(3).max(300).optional(),
  /** app-tool: the buyer's tool input, forwarded to the capability invoke at completion. */
  input: z.record(z.string(), z.unknown()).optional(),
  quantity: z.number().int().positive().max(1000).optional(),
  /** The price of one unit the buyer read (micro-units); another price now answers PRICE_CHANGED (commerce/expected-price.ts). */
  expected_price: z.number().int().nonnegative().optional(),
  expected_currency: z.string().length(3).optional(),
}).refine((i) => i.kind === 'pacing-pack' || (i.kind === 'package-account' && !!i.app) || !!(i.offer_id || i.tool), { message: 'Each line item needs offer_id (offers) or tool (app-tools); a pacing pack needs neither, and a package-account line needs only app' }))
  .min(1).max(20);

/** The buyer's own name for one opening or one completion (commerce/checkout-key.ts). */
const CheckoutKey = z.string().min(1).max(CHECKOUT_KEY_MAX).optional();

const CreateSchema = z.object({
  items: ItemsSchema,
  note: z.string().max(2000).optional(),
  currency: z.string().min(3).max(10).optional(),
  /** Where the page that opens the checkout was opened from. Read once into a channel, not kept. */
  attribution: z.object({
    referrer: z.string().max(2048).nullish(),
    utm_source: z.string().max(100).nullish(),
  }).strict().optional(),
  idempotency_key: CheckoutKey,
});

const PatchSchema = z.object({
  items: ItemsSchema.optional(),
  cancel: z.boolean().optional(),
}).refine((b) => b.cancel === true || !!b.items, { message: 'Provide items to update or cancel:true' });

const CompleteSchema = z.object({
  payment: z.object({
    handler: z.string().max(100).optional(),
    instrument: z.unknown().optional(),
  }).optional(),
  idempotency_key: CheckoutKey,
});

function sendCommerceError(res: Response, config: AimeatConfig, err: unknown, extraAccepts: Array<Record<string, unknown>> = []): void {
  if (err instanceof CommerceError || err instanceof PaymentError) {
    // 402 carries the `accepts` block: the AIMEAT-native schemes plus the real x402 `exact` scheme
    // (extraAccepts) when the session is a money one and the seller has a USDC address.
    // A typed commerce or payment error carries a sentence written for the buyer (the Stripe text is
    // already replaced in commerce/stripe-handler.ts), so it passes the 500 text filter. An untyped
    // error below does not: its message is the exception's, and the filter answers for it.
    res.status(err.statusCode).json(keepErrorMessage({
      ...error(config.nodeId, err.code, err.message, undefined, err instanceof CommerceError ? err.details : undefined),
      ...(err.statusCode === 402 ? paymentChallenge(config, extraAccepts) : {}),
    }));
    return;
  }
  const e = err as { message?: string };
  res.status(500).json(error(config.nodeId, 'COMMERCE_ERROR', e.message ?? 'Unexpected commerce error'));
}

/** An EVM account address — the only shape an x402 stablecoin settlement can pay out to. */
const EVM_ADDRESS = /^0x[a-fA-F0-9]{40}$/;
// The seller's payment-settings record (commerce.psp) is read and written in commerce/psp-record.ts,
// which the MCP tool aimeat_commerce_invoice_set shares with PUT /v1/commerce/payout/invoice.


/** The x402 payout address in any of the shapes the facilitator accepts (extractPayTo mirrors this). */
function payToOf(psp: PspRecord): string | null {
  const candidate = psp.payTo ?? psp.address ?? psp.x402?.address ?? psp.x402?.payTo;
  return typeof candidate === 'string' && EVM_ADDRESS.test(candidate.trim()) ? candidate.trim() : null;
}

export function commerceRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // Kill-switch: AIMEAT_COMMERCE_ENABLED=false turns the whole surface off (503, machine-readable).
  router.use('/v1/commerce', (_req, res, next) => {
    if (!config.commerceEnabled) {
      res.status(503).json(error(config.nodeId, 'FEATURE_DISABLED', 'Commerce checkout is disabled on this node (AIMEAT_COMMERCE_ENABLED=false)'));
      return;
    }
    next();
  });

  /** Buyer-owner guard: load the caller's session or 404/403 (a foreign id is indistinguishable from missing). */
  async function loadOwnSession(req: Request): Promise<CheckoutSessionRecord> {
    const buyerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const id = routeText(req.params.id);
    const session = await getSession(storage, buyerGhii, id, config);
    if (!session) throw new CommerceError('SESSION_NOT_FOUND', 404, `Checkout session not found: ${id}`);
    return session;
  }

  /**
   * loadOwnSession for a read, a change and a removal: an app grant finds only the checkouts it opened
   * (commerce/checkout-opener.ts). The card page and the completion ask the app's permission to spend.
   */
  async function loadReachedSession(req: Request): Promise<CheckoutSessionRecord> {
    const session = await loadOwnSession(req);
    if (!openerReaches(session, req.auth!)) throw new CommerceError('SESSION_NOT_FOUND', 404, `Checkout session not found: ${session.id}`);
    return session;
  }

  // The carts checkoutGate reads: the lines a create sends, a stored session's lines (with the lines a
  // change sends), and the one plan a cancel names. A cart that cannot be read meets the scope gate.
  // An extension's plain name is read as the app's own calls read it (commerce/cart-extension-names.ts).
  const deps = { storage, config };
  const sentCart = async (req: Request) => {
    const items = CreateSchema.safeParse(req.body).data?.items;
    return items ? cartAsMeant(deps, req, items) : null;
  };
  const storedCart = async (req: Request) => (await loadOwnSession(req)).items;
  const changedCart = async (req: Request) => [...(await loadOwnSession(req)).items, ...await cartAsMeant(deps, req, PatchSchema.safeParse(req.body).data?.items ?? [])];
  // A cancel names the extension as the buyer's list does (the stored name), or as the page writes it. The
  // gate and the cancel read it alike, so an app cancels only the plan the gate let it name.
  const planExtension = async (from: Pick<Request, 'auth' | 'headers'>, ext: string, plan: string) => {
    const held = from.auth?.owner ? await readSubscription(storage, `${from.auth.owner}@${config.nodeId}`, ext, plan) : null;
    return held ? ext : extensionAsMeant(deps, from, ext);
  };
  const planCart = async (req: Request) => [{ kind: 'subscription', app: await planExtension(req, req.params.ext as string, req.params.plan as string) }];

  // POST /v1/commerce/checkout-sessions — open a session against one seller's offers.
  /* ── Seller payout settings ────────────────────────────────────────────────────────────────────
   * Which rails can actually pay this seller, and the one setting the seller owns for each. The two
   * rails are deliberately reported apart: Stripe moves fiat (EUR/USD) to a connected account, x402
   * moves a stablecoin on-chain to an address the seller controls. Reading tells you which of your money
   * listings can settle at all — an x402 sale without an address fails with SELLER_NO_X402_ADDRESS.
   * WHO. The owner in person, or their agent holding commerce:sell, the word aimeat_commerce_psp_status
   * declares: a seller's agent pricing an offer needs to know whether a money sale can settle. It is a
   * read, and the secret is never in it (keyHint is the last four characters). The writes below stay
   * the owner's in person (decision D5). requireRole('agent') keeps an app grant and an ecosystem app
   * out (QA audit D2-02). */
  router.get('/v1/commerce/payout', requireAuth(), requireRole('agent'), requireScope('commerce:sell'), async (req, res) => {
    const ownerGhii = callerOf(req, config.nodeId, storage).ownerGhii;
    // The card rail and the invoice choice as aimeat_commerce_psp_status reads them (commerce/psp-record.ts).
    const status = await readPspStatus(storage, ownerGhii);
    const psp = status.psp;
    const address = payToOf(psp);
    // What the stablecoin rail can settle is READ FROM THE NETWORK REGISTRY, never hardcoded: the
    // seller is told the real currency list for the network this node runs on, and which token each
    // one settles in. One address receives them all, so a new currency asks for no new setting.
    const network = getX402Network(config.x402Network);
    const assets = x402SettlementCurrencies(network).map((currency) => {
      const asset = getX402Asset(network, currency)!;
      return { currency, symbol: asset.symbol, address: asset.address, decimals: asset.decimals };
    });
    return res.json(success(config.nodeId, {
      x402: {
        enabled: config.x402Enabled,
        network: config.x402Network,
        testnet: config.x402Network !== 'base',
        configured: !!address,
        address,
        currencies: assets.map((a) => a.currency),
        assets,
        note: config.x402Enabled
          ? `Stablecoin settlement: the buyer signs a payment in the token matching the price (${assets.map((a) => `${a.currency} → ${a.symbol}`).join(', ')}) and the facilitator settles it straight to this address. No key is held by the node.`
          : 'The node operator has not enabled x402 on this node (AIMEAT_X402_ENABLED).',
      },
      stripe: {
        configured: status.configured,
        provider: status.provider,
        keyHint: status.keyHint,
        // Without it Stripe's events are not read here, a refund made in Stripe among them.
        webhook_configured: status.webhookConfigured,
        currencies: ['EUR', 'USD'],
        note: 'Card settlement in real currency on YOUR OWN Stripe account: you are the merchant of record and the money goes to your balance. This node never holds the key or the funds.',
      },
      invoice: {
        // Always available: it captures nothing, so it needs no credential. Worth reporting beside
        // the other two, because it is the answer for a seller who bills separately.
        available: true,
        currencies: ['EUR', 'USD'],
        // Items delivered as soon as the checkout completes take it only when the seller says so
        // (PUT /v1/commerce/payout/invoice; QA audit S8-03).
        accept_immediate: status.invoiceAcceptImmediate,
        note: status.invoiceAcceptImmediate
          ? 'Take a money order without any payment provider — the obligation is booked and you invoice it out of band, also for items delivered at once.'
          : 'Take a money order without any payment provider — the obligation is booked and you invoice it out of band. Items delivered as soon as the checkout completes are not sold this way until you turn accept_immediate on.',
      },
    }));
  });

  /** Store the seller's OWN Stripe secret. Merges: the x402 address in the same record survives.
   *  Optional webhook_secret is the endpoint signing secret for /v1/commerce/webhooks/stripe/:owner
   *  (per-seller, because every seller runs their own Stripe account — there is no node-level key). */
  router.put('/v1/commerce/payout/stripe', requireAuth(), requireRole('owner'), async (req, res) => {
    const raw = (req.body ?? {}) as { secret_key?: unknown; provider?: unknown; webhook_secret?: unknown };
    const secretKey = typeof raw.secret_key === 'string' ? raw.secret_key.trim() : '';
    if (secretKey.length < 8 || secretKey.length > 200) {
      return res.status(400).json(error(config.nodeId, 'INVALID_PSP',
        'secret_key must be your Stripe secret (8-200 characters). It is stored server-side and never returned by any endpoint.'));
    }
    const webhookSecret = typeof raw.webhook_secret === 'string' ? raw.webhook_secret.trim() : '';
    if (webhookSecret && (webhookSecret.length < 8 || webhookSecret.length > 200)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_PSP',
        'webhook_secret must be the Stripe endpoint signing secret (8-200 characters).'));
    }
    const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim().slice(0, 60) : 'stripe';
    // Refuse before you write: a node that cannot encrypt would store the key where every memory
    // door can read it (commerce/psp-secrets.ts).
    const encKey = getEncryptionKey(config);
    if (!encKey) {
      return res.status(503).json(error(config.nodeId, 'ENCRYPTION_NOT_CONFIGURED',
        'This node cannot store a payment secret safely because it has no encryption key. Ask whoever runs it to set AIMEAT_ENCRYPTION_KEY.'));
    }
    const ownerGhii = resolveIdentity(req.auth!, config.nodeId);
    const stored = await changePsp(storage, ownerGhii, (cur) => ({
      ...cur, provider, secretKey, ...(webhookSecret ? { webhookSecret } : {}),
    }), encKey);
    return res.json(success(config.nodeId, {
      configured: true, provider, keyHint: pspSecretHint(secretKey),
      webhook_configured: !!stored.webhookSecret || undefined,
      note: 'Money sales now settle on this Stripe account. The secret is never returned by any endpoint.',
    }));
  });

  /**
   * Remove the Stripe credentials: the key, and the webhook's signing secret, which is a secret of the
   * same Stripe account and stayed stored and in use until 2026-12-22 (F-3ff974ab6d). The x402 address
   * in the same record is untouched. The answer says what stops with the webhook.
   */
  router.delete('/v1/commerce/payout/stripe', requireAuth(), requireRole('owner'), async (req, res) => {
    const ownerGhii = resolveIdentity(req.auth!, config.nodeId);
    let hadWebhook = false;
    await changePsp(storage, ownerGhii, ({ secretKey: _key, provider: _provider, webhookSecret, ...rest }: PspRecord) => { hadWebhook = !!webhookSecret; return rest; }, getEncryptionKey(config));
    return res.json(success(config.nodeId, {
      configured: false,
      webhook_configured: false,
      note: 'Card sales now fail until credentials are set again. Stablecoin and invoice settlement are unaffected.'
        + (hadWebhook ? ' The webhook\'s signing secret was removed too, so this node no longer hears about payments and refunds in that Stripe account: enter a later refund in your books yourself, and end what it paid for.' : ''),
    }));
  });

  /**
   * Set the x402 payout address. Guarded, because this is the one hand-typed value in the whole
   * stablecoin flow and a settlement to the wrong target is irreversible: the shape, then the EIP-55
   * checksum (catches a typo the eye cannot), then a check that it is not one of our own settlement
   * TOKEN contracts (the address most likely to be on a seller's clipboard while setting this up),
   * then — when the operator configured an RPC — whether the chain says it holds contract code.
   * Merges into the record, so the Stripe credentials survive.
   */
  router.put('/v1/commerce/payout/x402', requireAuth(), requireRole('owner'), async (req, res) => {
    const raw = (req.body ?? {}) as { address?: unknown };
    const address = typeof raw.address === 'string' ? raw.address.trim() : '';
    if (!isEvmAddressShape(address)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_ADDRESS',
        'address must be an EVM account address: 0x followed by 40 hex characters'));
    }
    if (checksumIsWrong(address)) {
      return res.status(400).json(error(config.nodeId, 'ADDRESS_CHECKSUM',
        'This wallet address does not check out, which almost always means a character was mistyped or lost in copying. Copy it again from your wallet. '
        + 'Paste it again from your wallet, or send it in all lowercase if your wallet does not use mixed case.'));
    }
    const token = settlementAssetMatch(address);
    if (token) {
      return res.status(400).json(error(config.nodeId, 'ADDRESS_IS_TOKEN_CONTRACT',
        `That is the ${token.currency === 'EUR' ? 'EURC' : 'USDC'} token contract on ${token.network}, not a wallet. `
        + 'Funds settled there cannot be recovered. Use the address of an account you hold the key for.'));
    }
    const isContract = await probeIsContract(config.x402RpcUrl, address);
    if (isContract === true) {
      return res.status(400).json(error(config.nodeId, 'ADDRESS_IS_CONTRACT',
        'This address belongs to a program rather than to a person, so it cannot receive your payouts. Use your own wallet address. '
        + 'If this is a smart-contract wallet you control, ask the operator to allow it.'));
    }
    // Store the canonical EIP-55 form: mixed case is what a wallet shows, so the seller can compare.
    const canonical = toChecksumAddress(address);
    const ownerGhii = resolveIdentity(req.auth!, config.nodeId);
    await changePsp(storage, ownerGhii, (cur) => ({ ...cur, payTo: canonical }), getEncryptionKey(config));
    return res.json(success(config.nodeId, {
      configured: true, address: canonical, network: config.x402Network,
      // One address receives every settlement asset this network carries — report them all, so the
      // seller sees that the same setting covers both a USD sale and a EUR one.
      currencies: x402SettlementCurrencies(getX402Network(config.x402Network)),
      enabled: config.x402Enabled,
      checked: { shape: true, checksum: true, notTokenContract: true, onChain: isContract === null ? 'skipped' : 'account' },
    }));
  });

  /** Remove the payout address only — Stripe credentials in the same record are untouched. */
  router.delete('/v1/commerce/payout/x402', requireAuth(), requireRole('owner'), async (req, res) => {
    const ownerGhii = resolveIdentity(req.auth!, config.nodeId);
    await changePsp(storage, ownerGhii, ({ payTo: _payTo, address: _address, ...rest }: PspRecord) => {
      if (!rest.x402) return rest;
      const x402 = { ...rest.x402 };
      delete x402.address;
      delete x402.payTo;
      return { ...rest, x402 };
    }, getEncryptionKey(config));
    return res.json(success(config.nodeId, { configured: false, note: 'Stablecoin sales now fail until an address is set again. Card/invoice settlement is unaffected.' }));
  });

  /**
   * Whether this seller gives invoice credit for what is delivered as soon as a checkout completes (a
   * tool call, a package grant, a pay token, a pacing pack). Off by default: the invoice rail captures
   * nothing, and such a line cannot be withheld afterwards, so a buyer could take it for a book entry
   * the seller never agreed to (QA audit S8-03). A task the seller can still decline is open to the
   * invoice rail either way. Merges into the record, so the other rails' settings survive.
   * WHO. The owner in person, or their agent holding commerce:sell, the word aimeat_commerce_invoice_set
   * declares: it is a selling policy and carries no secret, so a seller's agent can set it from chat as
   * it reads the payout state. requireRole('agent') keeps an app grant and an ecosystem app out, and
   * the record is the OWNER's (callerOf().ownerGhii), whoever acts.
   */
  router.put('/v1/commerce/payout/invoice', requireAuth(), requireRole('agent'), requireScope('commerce:sell'), async (req, res) => {
    const raw = (req.body ?? {}) as { accept_immediate?: unknown };
    if (typeof raw.accept_immediate !== 'boolean') {
      return res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
        'Send accept_immediate: true to take invoice payment for items delivered as soon as the checkout completes, or false to refuse it.'));
    }
    const ownerGhii = callerOf(req, config.nodeId, storage).ownerGhii;
    const accept = await setInvoiceAcceptImmediate(storage, config, ownerGhii, raw.accept_immediate);
    return res.json(success(config.nodeId, { accept_immediate: accept }));
  });

  /**
   * PUT /v1/commerce/app-tools/:app_id — publish (replace) the sellable tool manifest of one of the
   * owner's apps: services/app-tools/publish.ts, the function the node MCP tool aimeat_app_tools_publish
   * runs, with the words that tool declares (commerce:sell and memory:write). Body { tools, odps?,
   * provenance? }. The manifest is the OWNER's, whoever publishes. The CLI and connector tool wrote the
   * record over POST /v1/memory, which stored a manifest the MCP tool refuses and answered ok.
   */
  /**
   * GET /v1/commerce/app-tools/:app_id — read an app's tool manifest, or one tool of it with ?tool=:
   * services/app-tools/read.ts, the function the node MCP tool aimeat_app_tools_get runs. The owner is
   * the caller's account unless ?owner= or the app reference (`alice/shop`) names another, as a bare
   * name, a GHII or `user:alice`; another owner's manifest is read only when it is public. The CLI tool
   * read the memory record itself and refused a bare owner or answered `alice/shop` with its own.
   */
  router.get('/v1/commerce/app-tools/:app_id', requireAuth(), async (req, res) => {
    const who = callerOf(req, config.nodeId, storage);
    const owner = typeof req.query.owner === 'string' && req.query.owner ? req.query.owner : undefined;
    const tool = typeof req.query.tool === 'string' && req.query.tool ? req.query.tool : undefined;
    const read = await readAppTools({ storage, config }, { owner: who.owner, auth: who.auth }, { appRef: req.params.app_id as string, owner, tool });
    if (!read.ok) return res.status(read.status).json(error(config.nodeId, read.code, read.message));
    return res.json(success(config.nodeId, read.data));
  });

  router.put('/v1/commerce/app-tools/:app_id', requireAuth(), requireRole('agent'), requireScope('commerce:sell'), requireScope('memory:write'),
    validateBody(AppToolsPublishBody, config.nodeId), async (req, res) => {
    // validateBody refused anything the strict schema does not hold, so the body read here is the one it checked.
    const { tools, odps, provenance } = req.body as { tools?: unknown; odps?: unknown; provenance?: unknown };
    const who = callerOf(req, config.nodeId, storage);
    const published = await publishAppTools({ storage, config }, { ...who.principalView, ownerGhii: who.ownerGhii },
      { appId: req.params.app_id as string, tools, odps, provenance, pipeline: 'rest.commerce.app_tools' });
    if (!published.ok) {
      return res.status(published.status).json(error(config.nodeId, published.code, published.message, published.status,
        published.details as Record<string, unknown> | undefined));
    }
    return res.json(success(config.nodeId, published.data));
  });

  // commerce:buy, or contract:spend: an app grant cannot hold commerce:buy, and the card page and the
  // completion already take contract:spend, so an app that may pay could not open what it pays for.
  // An app with neither opens a checkout for its own subscription (checkoutGate).
  router.post('/v1/commerce/checkout-sessions', requireAuth(), checkoutGate(config, storage, requireAnyScope(...CHECKOUT_SCOPES),sentCart), async (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message)); return; }
    try {
      const visit = visitSignals((n) => req.get(n), undefined, req.hostname, config.baseUrl);
      const given = parsed.data.attribution;
      const attribution = given
        ? pageAttribution({ referrer: given.referrer, utmSource: given.utm_source, selfHosts: visit.selfHosts, optedOut: visit.optedOut })
        : (callerOf(req, config.nodeId, storage).kind === 'agent' ? agentAttribution({ userAgent: visit.userAgent, gaii: resolveIdentity(req.auth!, config.nodeId) }) : undefined);
      const session = await createSession(storage, config, {
        buyerOwner: req.auth!.owner as string,
        buyerIdentity: resolveIdentity(req.auth!, config.nodeId),
        items: await cartAsMeant(deps, req, parsed.data.items),
        note: parsed.data.note,
        currency: parsed.data.currency,
        attribution,
        writer: callerOf(req, config.nodeId, storage).auth,
        idempotencyKey: parsed.data.idempotency_key,
        openedBy: openingApp(req.auth!),
      });
      res.status(201).json(success(config.nodeId, { session }, [
        { description: 'Complete checkout', method: 'POST', url: `/v1/commerce/checkout-sessions/${session.id}/complete` },
        { description: 'Update items', method: 'PATCH', url: `/v1/commerce/checkout-sessions/${session.id}` },
      ]));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // GET /v1/commerce/checkout-sessions — the buyer's sessions (purchases), newest first; an app's own ones for an app.
  router.get('/v1/commerce/checkout-sessions', requireAuth(), requireAnyScope(...CHECKOUT_SCOPES), async (req, res) => {
    const buyerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const sessions = await listReachedSessions(storage, buyerGhii, req.auth!, limit);
    res.json(success(config.nodeId, { sessions, total: sessions.length }));
  });

  // GET /v1/commerce/orders — the seller's received orders (completed sessions), newest first.
  router.get('/v1/commerce/orders', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    const sellerGhii = `${req.auth!.owner}@${config.nodeId}`;
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const orders = await listOrders(storage, sellerGhii, limit);
    res.json(success(config.nodeId, { orders, total: orders.length }));
  });

  // GET /v1/commerce/checkout-sessions/:id — buyer reads their session (lazy expiry applies).
  router.get('/v1/commerce/checkout-sessions/:id', requireAuth(), checkoutGate(config, storage, requireAnyScope(...CHECKOUT_SCOPES),storedCart), async (req, res) => {
    try {
      const session = await loadReachedSession(req);
      res.json(success(config.nodeId, { session }));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // PATCH /v1/commerce/checkout-sessions/:id — replace the cart, or cancel.
  router.patch('/v1/commerce/checkout-sessions/:id', requireAuth(), checkoutGate(config, storage, requireAnyScope(...CHECKOUT_SCOPES),changedCart), async (req, res) => {
    const parsed = PatchSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message)); return; }
    try {
      let session = await loadReachedSession(req);
      session = parsed.data.cancel === true
        ? await cancelSession(storage, session, config)
        : await updateSessionItems(storage, config, session, await cartAsMeant(deps, req, parsed.data.items!), callerOf(req, config.nodeId, storage).auth);
      res.json(success(config.nodeId, { session }));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // DELETE /v1/commerce/checkout-sessions/:id — remove an unfinished session (open, cancelled,
  // expired). Who may cancel a session may remove it. A completed one is the buyer's purchase record
  // and answers 409 SESSION_COMPLETED; one being paid answers 409 SESSION_COMPLETING
  // (commerce/session-record.ts).
  router.delete('/v1/commerce/checkout-sessions/:id', requireAuth(), checkoutGate(config, storage, requireAnyScope(...CHECKOUT_SCOPES), storedCart), async (req, res) => {
    try {
      const session = await loadReachedSession(req);
      const removed = await removeSession(storage, session.buyerGhii, session.id, resolveIdentity(req.auth!, config.nodeId));
      if (!removed) throw new CommerceError('SESSION_NOT_FOUND', 404, `Checkout session not found: ${session.id}`);
      res.json(success(config.nodeId, { removed: true, id: session.id }));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // ── Holds: the covered-bid / deferred-capture rail (TINKI phase 1) ──

  const HoldCreateSchema = z.object({
    seller: z.string().min(1).max(200),
    amount: z.number().int().positive(),
    currency: z.string().min(3).max(10),
    purpose: z.string().min(1).max(40),
    reference: z.string().min(1).max(200),
    payment: z.object({
      handler: z.string().min(1).max(100).optional(),
      instrument: z.unknown().optional(),
    }).optional(),
  });

  /**
   * A hold commits the buyer's money, so the buyer's side asks a buying word (CHECKOUT_SCOPES), and
   * commerce:sell alone is not one. False: refused here.
   */
  function mayActAsBuyer(req: Request, res: Response): boolean {
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.inPerson || CHECKOUT_SCOPES.some((w) => caller.has(w))) return true;
    denyScope403(req, res, [...CHECKOUT_SCOPES], `One of these scopes is required: ${CHECKOUT_SCOPES.join(', ')}`, undefined, true);
    return false;
  }

  // POST /v1/commerce/holds — authorize money on the buyer's instrument toward one seller.
  router.post('/v1/commerce/holds', requireAuth(), requireAnyScope(...CHECKOUT_SCOPES, 'commerce:sell'), async (req, res) => {
    const parsed = HoldCreateSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_HOLD', parsed.error.message)); return; }
    if (!mayActAsBuyer(req, res)) return;
    try {
      const hold = await createHold(storage, config, {
        buyerOwner: req.auth!.owner as string,
        buyerIdentity: resolveIdentity(req.auth!, config.nodeId),
        sellerOwner: localAccountName(parsed.data.seller),
        amount: parsed.data.amount,
        currency: parsed.data.currency,
        purpose: parsed.data.purpose,
        reference: parsed.data.reference,
        handlerId: parsed.data.payment?.handler,
        instrument: parsed.data.payment?.instrument,
        caller: { ...callerOf(req, config.nodeId, storage).auth, appGrantId: req.auth!.app_grant ?? null },
      });
      res.status(201).json(success(config.nodeId, { hold }, [
        { description: 'Capture (seller)', method: 'POST', url: `/v1/commerce/holds/${hold.id}/capture` },
        { description: 'Release', method: 'POST', url: `/v1/commerce/holds/${hold.id}/release` },
      ]));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // GET /v1/commerce/holds — the caller's holds: side=buyer (default) or side=seller (inbound).
  router.get('/v1/commerce/holds', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    const side = String(req.query.side ?? 'buyer') === 'seller' ? 'seller' as const : 'buyer' as const;
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit ?? '50'), 10) || 50));
    const holds = await listHolds(storage, config, req.auth!.owner as string, side, limit);
    res.json(success(config.nodeId, { holds, total: holds.length }));
  });

  // GET /v1/commerce/holds/:id — buyer or seller reads (lazy expiry applies; others get 404).
  router.get('/v1/commerce/holds/:id', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    try {
      const hold = await getHold(storage, config, req.auth!.owner as string, req.params.id as string);
      res.json(success(config.nodeId, { hold }));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // POST /v1/commerce/holds/:id/capture — seller settles up to the held amount (partial allowed).
  router.post('/v1/commerce/holds/:id/capture', requireAuth(), requireScope('commerce:sell'), async (req, res) => {
    const amount = req.body?.amount;
    if (amount !== undefined && (typeof amount !== 'number' || !Number.isInteger(amount))) {
      res.status(400).json(error(config.nodeId, 'INVALID_HOLD', 'amount must be an integer number of micro-units'));
      return;
    }
    try {
      const hold = await captureHold(storage, config, req.auth!.owner as string, req.params.id as string, amount);
      res.json(success(config.nodeId, { hold }));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  /** Which word releases a hold: the seller's side asks commerce:sell, the buyer's side a buying word. */
  const holdSideGate: RequestHandler = async (req, res, next) => {
    try {
      const asked = await getHold(storage, config, req.auth!.owner as string, req.params.id as string);
      if (asked.sellerGhii === `${req.auth!.owner}@${config.nodeId}`) {
        const caller = callerOf(req, config.nodeId, storage);
        if (!caller.inPerson && !caller.has('commerce:sell')) {
          denyScope403(req, res, ['commerce:sell'], 'Scope "commerce:sell" is required to release a hold placed toward you.');
          return;
        }
      } else if (!mayActAsBuyer(req, res)) return;
    } catch (err) { sendCommerceError(res, config, err); return; }
    next();
  };

  // POST /v1/commerce/holds/:id/release — buyer or seller cancels an open hold.
  router.post('/v1/commerce/holds/:id/release', requireAuth(), requireAnyScope(...CHECKOUT_SCOPES, 'commerce:sell'), holdSideGate, async (req, res) => {
    try {
      const hold = await releaseHold(storage, config, req.auth!.owner as string, req.params.id as string);
      res.json(success(config.nodeId, { hold }));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  // POST /v1/commerce/checkout-sessions/:id/complete — charge + fulfill.
  // GET /v1/commerce/subscriptions — the buyer's subscriptions, running and ended (commerce/subscriptions.ts).
  router.get('/v1/commerce/subscriptions', requireAuth(), requireScope('wallet:read'), async (req, res) => {
    res.json(success(config.nodeId, { subscriptions: await listSubscriptions(storage, `${req.auth!.owner}@${config.nodeId}`) }));
  });

  // POST /v1/commerce/subscriptions/:ext/:plan/cancel — stop the renewal; the paid period runs to its end.
  // An app with neither word cancels the renewal of a plan of its own extension (checkoutGate).
  router.post('/v1/commerce/subscriptions/:ext/:plan/cancel', requireAuth(), checkoutGate(config, storage, requireRestScope('commerce:buy', { orScope: 'contract:spend' }),planCart), async (req, res) => {
    const plan = req.params.plan as string;
    const ext = await planExtension({ auth: req.auth, headers: req.headers }, req.params.ext as string, plan);
    const out = await cancelSubscription(storage, `${req.auth!.owner}@${config.nodeId}`, ext, plan);
    if (!out) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'You have no such subscription.')); return; }
    res.json(success(config.nodeId, { subscription: out }));
  });

  // POST /v1/commerce/checkout-sessions/:id/card — Stripe's own card page for this checkout, on the
  // seller's Stripe account (commerce/stripe-checkout.ts). A person pays there and comes back to
  // `return_url` with stripe_session, and completing with handler com.stripe.checkout and that id as
  // the instrument finishes the purchase; the Stripe webhook finishes it when they never come back.
  // An agent has no card to type in and pays with a saved card or x402, so it is refused here; an
  // app is asked the spend permission before any page is opened, as completion asks it, and an app
  // paying its own subscription here needs none (commerce/app-checkout-reach.ts).
  router.post('/v1/commerce/checkout-sessions/:id/card', requireAuth(), checkoutGate(config, storage, requireRestScope('commerce:buy', { orScope: 'contract:spend' }),storedCart), async (req, res) => {
    const returnUrl = typeof req.body?.return_url === 'string' ? req.body.return_url : '';
    if (!/^https?:\/\//.test(returnUrl) || returnUrl.length > 2000) {
      res.status(400).json(error(config.nodeId, 'INVALID_CHECKOUT', 'The address to come back to after paying is missing or is not a web address. Send the address of the page the person pays from.'));
      return;
    }
    const caller = callerOf(req, config.nodeId, storage);
    if (caller.kind === 'agent') {
      res.status(403).json(error(config.nodeId, 'PERSON_ONLY', 'The card page is for a person typing in a card. Ask your owner to pay there, or pay with a card your owner saved.'));
      return;
    }
    try {
      const session = await loadOwnSession(req);
      const spend = await checkoutSpendRefusal(storage, { roles: [...caller.roles], scopes: [...caller.scopes], appGrantId: req.auth!.app_grant ?? null }, session, STRIPE_CHECKOUT_HANDLER_ID);
      if (spend) throw spend;
      // A payment of an earlier try that the seller still holds is used or returned before a new page.
      const ready = await settleBeforeCardPage({ config, storage }, session, returnUrl);
      if (ready.paid) {
        res.json(success(config.nodeId, { url: ready.paid.url, stripe_session: ready.paid.stripeSession, handler: STRIPE_CHECKOUT_HANDLER_ID, already_paid: true }, [
          { description: 'An earlier payment pays for this checkout: complete with this stripe_session, nothing more is charged', method: 'POST', url: `/v1/commerce/checkout-sessions/${encodeURIComponent(session.id)}/complete` },
        ]));
        return;
      }
      const page = await openStripeCheckout(config, ready.session, await readPsp(storage, session.sellerGhii), returnUrl);
      // The webhook completes the checkout only from a page the node opened (stripe-checkout-complete.ts).
      await rememberCardPage(storage, session, page.stripeSession, cardPageOpenerOf(req.auth!));
      res.json(success(config.nodeId, { url: page.url, stripe_session: page.stripeSession, handler: STRIPE_CHECKOUT_HANDLER_ID }, [
        { description: 'Send the person to the card page', method: 'GET', url: page.url },
        { description: 'Then complete with the stripe_session they return with', method: 'POST', url: `/v1/commerce/checkout-sessions/${encodeURIComponent(session.id)}/complete` },
      ]));
    } catch (err) { sendCommerceError(res, config, err); }
  });

  router.post('/v1/commerce/checkout-sessions/:id/complete', requireAuth(), checkoutGate(config, storage, requireRestScope('commerce:buy', { orScope: 'contract:spend' }),storedCart), async (req, res) => {
    const parsed = CompleteSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_CHECKOUT', parsed.error.message)); return; }
    let session: CheckoutSessionRecord | undefined;
    try {
      session = await loadOwnSession(req);
      const callerJwt = (req.headers.authorization || '').replace('Bearer ', '');
      // x402: a buyer settling in USDC returns the signed proof in the X-PAYMENT header. When present
      // it becomes the payment instrument and (unless another handler is named) selects the x402 handler.
      const xPayment = decodeXPayment(req.header('X-PAYMENT') ?? undefined);
      const handlerId = parsed.data.payment?.handler ?? (xPayment ? X402_HANDLER_ID : undefined);
      const instrument = xPayment ?? parsed.data.payment?.instrument;
      const completed = await completeSession(storage, config, session, handlerId, instrument, callerJwt, req.auth ? { sub: req.auth.sub, roles: req.auth.roles, scopes: req.auth.scopes ?? [], appGrantId: req.auth.app_grant ?? null } : null,
        { idempotencyKey: parsed.data.idempotency_key });
      res.json(success(config.nodeId, { session: completed }, [
        { description: 'Wallet balance', method: 'GET', url: '/v1/wallet' },
      ]));
    } catch (err) {
      // On a 402 from an x402 (money) session, enrich the accepts with the exact scheme the buyer signs.
      sendCommerceError(res, config, err, session ? await x402ExactAccepts(config, storage, session) : []);
    }
  });

  return router;
}
