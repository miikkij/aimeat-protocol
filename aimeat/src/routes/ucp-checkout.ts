/**
 * @file src/routes/ucp-checkout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The REST binding of the place's own UCP checkout, version 2026-08-25, for AI
 *   shopping platforms buying for a person with no account here (commerce/ucp-guest-checkout.ts).
 *   Base `/ucp/2026-08-25`, as the business profile at /.well-known/ucp names it:
 *     POST /checkout-sessions · GET /checkout-sessions/{id} · PUT /checkout-sessions/{id}
 *     POST /checkout-sessions/{id}/complete · POST /checkout-sessions/{id}/cancel · GET /orders/{id}
 *   The 2026-04-08 checkout for signed-in AIMEAT buyers stays at /ucp/v1 (routes/commerce-ucp.ts).
 *
 *   AS THE SPEC SAYS (docs/specification/shopping/checkout/rest.md, read 2026-10-08):
 *   - every request carries `UCP-Agent: profile="https://…"`; without it, 400 invalid_profile_url;
 *   - a signed request (RFC 9421) is verified against the keys of the profile it names, and a bad
 *     signature is 401; an unsigned one is taken, because UCP lets a business keep checkout open;
 *   - GET /orders/{id} MUST authenticate the platform, so it takes only a signed request from the
 *     platform that placed the order;
 *   - Idempotency-Key: a repeat with the same body answers with the checkout the first request made or
 *     changed, with another body 409; keys are kept 48 hours, at most 50 updates of one checkout;
 *   - a business outcome (an item not sold, a payment that failed) is HTTP 200 with `messages`; a
 *     protocol error is its HTTP status with `{ code, content }`.
 * @structure ucpCheckoutRouter
 * @usage router.use(ucpCheckoutRouter(config, storage)); // from commerceUcpRouter
 * @version-history
 *   2026-12-22 — A checkout opened signed takes signed calls only, the caller's address and signature
 *     reach the seller's limits, an Idempotency-Key keeps a small record and one checkout a bounded
 *     number of them, and a refused create keeps none (security review portion 34, F-74227e8da0,
 *     F-b05bb53981, F-94f0ec435a).
 *   2026-11-04 — The platform is verified by the declared credential strategy acceptCredential('ucp-platform')
 *     (the orders read: 'ucp-platform-signed') instead of platformOf() in each handler; same answers
 *     (codebase analysis 2026-11-03, item B8).
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion or createMemoryIfAbsent:
 *     both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.0.2 — 2026-10-25 — PUT, complete and cancel answer 404 for a checkout that is absent or another
 *     platform's before an Idempotency-Key is claimed, so they write nothing under the seller
 *     (guestCheckoutExists; secaudit2026oct22).
 *   v1.0.1 — 2026-10-18 — The Idempotency-Key is claimed with a pending record written on the
 *     record's version before the request runs, so two requests with one key at the same moment run
 *     once; the other is 409 idempotency_conflict (wish-rahapolkujen-kilpatilanteet).
 *   v1.0.0 — 2026-10-08 — Initial (AI visibility, layer E).
 */
import { Router, type Request, type Response } from 'express';
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../config-types.js';
import type { Storage } from '../storage/interface.js';
import { rateLimit, ipRateKey } from '../middleware/rate-limit.js';
import { updateRecord, UNCHANGED } from '../services/record-cas.js';
import { logger } from '../utils/logger.js';
import {
  UCP_VERSION, UcpError, createGuestCheckout, readGuestCheckout, updateGuestCheckout, cancelGuestCheckout,
  completeGuestCheckout, sellerPaymentHandlers, toUcpCheckout, toUcpOrder, readUcpOrder, sellerOfSessionId, sellerOfLines,
  requireGuestCheckout, requireGuestRoom, PaidOrderPendingError, type UcpCaller, type UcpGuestSession,
} from '../commerce/ucp-guest-checkout.js';
import { acceptCredential, credentialOf, ucpRawBody } from '../auth/credential-strategies.js';

/** How many updates with an Idempotency-Key one checkout keeps. */
const MAX_KEYS_PER_CHECKOUT = 50;
/** After this long a claimed key whose request never ended may run again. */
const STALE_CLAIM_MS = 10 * 60_000;

// Written out on every route, not built from UCP_VERSION, so the contract check (check:openapi-routes)
// sees each path; a version change edits them together with openapi.yaml.

export function ucpCheckoutRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const limit = rateLimit({ windowMs: 60_000, max: 120, keyBy: 'ip' });
  // The platform is verified by the route's acceptCredential (auth/credential-strategies.ts): 'ucp-platform'
  // takes an unsigned request and checks a signed one, 'ucp-platform-signed' refuses an unsigned one.
  const platform = { config } as const;
  const profileOf = (req: Request): string => credentialOf(req, 'ucp-platform').profileUrl;
  /** Who calls, for the checkout's own rules: a checkout opened signed takes signed calls, and a caller has a part of a seller's room. */
  const callerOf = (req: Request): UcpCaller => ({ signed: credentialOf(req, 'ucp-platform').signed, address: ipRateKey(req.ip ?? req.socket?.remoteAddress) });

  const protocolError = (res: Response, status: number, code: string, content: string): void => {
    res.status(status).json({ code, content });
  };
  const outcome = (res: Response, e: UcpError): void => {
    res.status(200).json({
      ucp: { version: UCP_VERSION, status: 'error' },
      messages: [{ type: 'error', code: e.code, ...(e.path ? { path: e.path } : {}), content: e.message, severity: e.severity }],
    });
  };
  const fail = (res: Response, e: unknown): void => {
    if (e instanceof UcpError) {
      if (e.httpStatus === 200) outcome(res, e);
      else protocolError(res, e.httpStatus, e.code, e.message);
      return;
    }
    if (e instanceof PaidOrderPendingError) {
      outcome(res, new UcpError(200, 'checkout_locked', 'The payment was taken and the order is still being written on this server. Do not pay again. Read this checkout again in a few minutes.', 'recoverable'));
      return;
    }
    logger.error('ucp: a checkout call failed', { error: String(e) });
    protocolError(res, 500, 'internal_error', 'The checkout could not be handled.');
  };

  /**
   * Idempotency: a repeated key answers what the first request did, and a 409 with another body. The
   * first request with a key claims it with a pending record, written only if nobody wrote the key
   * meanwhile (services/record-cas.ts), so a second request with the same key at the same moment is
   * refused rather than run a second time. A request that ends without an answer to keep marks its
   * claim released, so a retry with the key runs again.
   *
   * What is kept is the status, a hash of the body and the checkout's id, and the answer is made again
   * from the checkout: anybody can send a request here, so a record's size must not be theirs to choose,
   * and one checkout has a bounded number of them (F-94f0ec435a). `first` is asked before a new key is
   * claimed and throws the refusal: a create asks for the seller's room there, so a create that is
   * refused for want of room writes nothing.
   */
  type Replay = { done: boolean; store: (status: number, session: UcpGuestSession) => Promise<void>; release: () => Promise<void> };
  type Prior = { bodyHash: string; status?: number; checkoutId?: string; pending?: string; released?: boolean };
  const IDEM_WRITE = { tag: 'ucp', ttlHours: 48, visibility: 'owner' as const };
  const idemPrefix = (checkoutId: string | null): string => `commerce.ucp.idem.${checkoutId ? checkoutId.slice(-32) : 'new'}.`;

  async function replay(req: Request, res: Response, sellerGhii: string | null, checkoutId: string | null, first: (sellerGhii: string) => Promise<unknown>): Promise<Replay> {
    const profileUrl = profileOf(req);
    const key = req.get('idempotency-key');
    const noop: Replay = { done: false, store: async () => undefined, release: async () => undefined };
    if (!key || !sellerGhii) return noop;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) { protocolError(res, 400, 'invalid_request', 'Idempotency-Key must be 16 to 128 letters, digits, dashes or underscores.'); return { ...noop, done: true }; }
    const memKey = `${idemPrefix(checkoutId)}${createHash('sha256').update(`${profileUrl}|${req.method}|${req.path}|${key}`).digest('hex').slice(0, 40)}`;
    const bodyHash = createHash('sha256').update(ucpRawBody(req) ?? Buffer.alloc(0)).digest('hex');
    const parse = (v: unknown): Prior | null => (v ?? null) as Prior | null;
    const mine = new Date().toISOString();
    if (!parse((await storage.getMemory(sellerGhii, memKey))?.value)) await first(sellerGhii);
    let prior: Prior | null = null;
    await updateRecord(storage, sellerGhii, memKey, parse, (cur) => {
      // A claim whose process stopped is taken over; the checkout itself decides what still runs.
      const over = !cur || cur.released || (!!cur.pending && Date.now() - Date.parse(cur.pending) > STALE_CLAIM_MS);
      prior = over ? null : cur;
      return over ? { bodyHash, pending: mine } : UNCHANGED;
    }, IDEM_WRITE);
    const before = prior as Prior | null;
    if (before) {
      if (before.bodyHash !== bodyHash) protocolError(res, 409, 'idempotency_conflict', 'This Idempotency-Key was used with another body.');
      else if (before.pending) protocolError(res, 409, 'idempotency_conflict', 'A request with this Idempotency-Key is still being handled. Send it again in a moment to read its answer.');
      else {
        try { await answer(res, before.status!, await readGuestCheckout(storage, config, before.checkoutId!, profileUrl, callerOf(req))); } catch (e) { fail(res, e); }
      }
      return { ...noop, done: true };
    }
    const end = async (next: Prior): Promise<void> => {
      try {
        await updateRecord(storage, sellerGhii, memKey, parse, (cur) => (cur?.pending === mine ? next : UNCHANGED), IDEM_WRITE);
      } catch (e) {
        // The request did its work or refused it, and the platform reads which. A repeat of the key waits for STALE_CLAIM_MS.
        logger.error('ucp: how a request with an Idempotency-Key ended could not be kept', { seller: sellerGhii, error: String(e) });
      }
    };
    return {
      done: false,
      release: () => end({ bodyHash, released: true }),
      store: (status, session) => end({ bodyHash, status, checkoutId: session.id }),
    };
  }

  /** The keys one checkout has. The completion and the cancel keep some for themselves, so updates alone cannot take them all. */
  async function requireKeyRoom(req: Request, sellerGhii: string, checkoutId: string): Promise<void> {
    const most = req.method === 'PUT' ? MAX_KEYS_PER_CHECKOUT : MAX_KEYS_PER_CHECKOUT + 10;
    if (await storage.countMemory([sellerGhii], { prefix: idemPrefix(checkoutId), excludeExpired: true }) >= most) {
      throw new UcpError(429, 'rate_limited', `This checkout has had ${most} requests with an Idempotency-Key. Complete it, cancel it, or open a new one.`);
    }
  }

  async function answer(res: Response, status: number, session: UcpGuestSession, store?: Replay['store']): Promise<void> {
    const body = toUcpCheckout(session, config, await sellerPaymentHandlers(storage, config, session.sellerGhii));
    await store?.(status, session);
    res.status(status).json(body);
  }

  router.post('/ucp/2026-08-25/checkout-sessions', limit, acceptCredential('ucp-platform', platform), async (req, res) => {
    const profileUrl = profileOf(req);
    let release = async (): Promise<void> => undefined;
    try {
      const body = (req.body ?? {}) as { line_items?: unknown; buyer?: unknown; context?: { currency?: unknown } };
      // UCP 2026-08-25: the create carries no currency of its own; `context.currency` is the
      // platform's preferred one, and the checkout answers the currency the seller settled on.
      const preferred = body.context?.currency;
      // A create's replay record lives under the seller, who is known only once the lines are read.
      const r = await replay(req, res, await sellerOfLines(storage, config, body.line_items as never, preferred), null,
        (seller) => requireGuestRoom(storage, seller, profileUrl, callerOf(req)));
      if (r.done) return;
      release = r.release;
      const session = await createGuestCheckout(storage, config, { profileUrl, lineItems: body.line_items as never, buyer: body.buyer, currency: preferred, caller: callerOf(req) });
      await answer(res, 201, session, r.store);
    } catch (e) { await release(); fail(res, e); }
  });

  router.get('/ucp/2026-08-25/checkout-sessions/:id', limit, acceptCredential('ucp-platform', platform), async (req, res) => {
    try {
      await answer(res, 200, await readGuestCheckout(storage, config, String(req.params.id), profileOf(req), callerOf(req)));
    } catch (e) { fail(res, e); }
  });

  /**
   * One request that changes a checkout. The refusal of a checkout that is absent, another platform's or
   * opened signed comes before replay() claims an Idempotency-Key, so such a request writes nothing
   * under the seller (secaudit2026oct22).
   */
  const change = (run: (req: Request, id: string) => Promise<UcpGuestSession>) => async (req: Request, res: Response): Promise<void> => {
    const id = String(req.params.id);
    let release = async (): Promise<void> => undefined;
    try {
      await requireGuestCheckout(storage, config, id, profileOf(req), callerOf(req));
      const r = await replay(req, res, sellerOfSessionId(id, config), id, (seller) => requireKeyRoom(req, seller, id));
      if (r.done) return;
      release = r.release;
      await answer(res, 200, await run(req, id), r.store);
    } catch (e) { await release(); fail(res, e); }
  };

  router.put('/ucp/2026-08-25/checkout-sessions/:id', limit, acceptCredential('ucp-platform', platform), change((req, id) => {
    const body = (req.body ?? {}) as { line_items?: unknown; buyer?: unknown };
    return updateGuestCheckout(storage, config, id, profileOf(req), { lineItems: body.line_items as never, buyer: body.buyer, caller: callerOf(req) });
  }));

  router.post('/ucp/2026-08-25/checkout-sessions/:id/complete', limit, acceptCredential('ucp-platform', platform), change((req, id) =>
    completeGuestCheckout(storage, config, id, profileOf(req), (req.body ?? {}).payment, callerOf(req))));

  router.post('/ucp/2026-08-25/checkout-sessions/:id/cancel', limit, acceptCredential('ucp-platform', platform), change((req, id) =>
    cancelGuestCheckout(storage, config, id, profileOf(req), callerOf(req))));

  router.get('/ucp/2026-08-25/orders/:id', limit, acceptCredential('ucp-platform-signed', platform), async (req, res) => {
    const profileUrl = credentialOf(req, 'ucp-platform-signed').profileUrl;
    try {
      res.json(toUcpOrder(await readUcpOrder(storage, config, String(req.params.id), profileUrl), config));
    } catch (e) { fail(res, e); }
  });

  return router;
}
