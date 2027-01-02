/**
 * @file src/routes/apps/products.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app sells once, how one of its products is bought without an account, and
 *   whether a purchase is paid: for the SDK (AIMEAT.commerce products and purchases), for an AI
 *   reading it over REST, and for the app's owner.
 *
 *   GET  /v1/apps/:owner/:filename/products                 the products, whether the sale is open
 *        and the seller's mode (live, test). Anyone may read it: a price is public.
 *   PUT  /v1/apps/:owner/:filename/products                 the owner replaces them and opens or
 *        closes the sale (services/app-record/products.ts).
 *   POST /v1/apps/:owner/:filename/purchases                buy one product: Stripe's card page on
 *        the owner's Stripe account (commerce/product-sale.ts). No account.
 *   POST /v1/apps/:owner/:filename/purchases/:id/complete   finish it when the buyer comes back with
 *        `stripe_session`; the payment is read back from Stripe.
 *   GET  /v1/apps/:owner/:filename/purchases/:id            is it paid, what it covers. The id is
 *        what the buyer holds; whoever holds it reads it.
 *   POST /v1/apps/:owner/:filename/purchases/:id/use        bind one thing to a paid purchase.
 *   GET  /v1/apps/:owner/:filename/purchases                the owner's sales, in pages.
 *   GET  /v1/apps/:owner/:filename/sale-check               the owner's check before real money
 *        (services/app/internal/sale-readiness.ts).
 * @structure appProductsRouter
 * @usage app.use(appProductsRouter(config, storage)) in routes-loader, before the parameterized app routes
 * @version-history
 *   2026-12-26 — A route about one purchase names a closed app only for a purchase it holds (sale-app.ts).
 *   2026-12-16 — The app is looked up by routes/apps/sale-app.ts, shared with membership.ts; the product
 *     list and a new purchase of an app the operator hid answer 404 NOT_FOUND, and a purchase opened
 *     before the hide is completed, read and used as before (security review portion 22, C2, remark 2).
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.0.1 — 2026-12-03 — The products' `mode` comes from sellerMoneyMode, the one rule an EXCHANGE
 *     offering's detail uses too.
 *   v1.0.0 — 2026-12-01 — Initial (wish-stripe-maksujen-nopea-k-ytt-notto-sovelluksiin-maksupohja-ja).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { requireAuth } from '../../auth/middleware.js';
import { requireScopeOrOwnApp } from '../../auth/app-own-gate.js';
import { CommerceError } from '../../commerce/errors.js';
import { PaymentError } from '../../commerce/payment-handlers.js';
import { sellerMoneyMode } from '../../commerce/seller-money-mode.js';
import { appDisplayName } from '../../services/app-record/app-ref.js';
import { readAppProducts } from '../../services/app-record/products.js';
import { saleAppOf } from './sale-app.js';
import { shownProduct, setProductsOp, readSalesOp, readSaleCheckOp } from '../../services/app/product-ops.js';
import { sendAppOp } from '../app-op-answer.js';
import { openProductPurchase, completeProductPurchase, hasProductPurchase, readProductPurchase, useProductPurchase } from '../../commerce/product-sale.js';

const BuySchema = z.object({
  product: z.string().min(1).max(40),
  ref: z.string().min(1).max(200).optional(),
  email: z.string().min(3).max(254).optional(),
  return_url: z.string().regex(/^https?:\/\//).max(2000),
}).strict();

const CompleteSchema = z.object({
  stripe_session: z.string().min(3).max(300).optional(),
  /** Only on a node that runs the test money rail (commerce/test-money-handler.ts). */
  handler: z.string().max(60).optional(),
  instrument: z.string().max(200).optional(),
}).strict();

const UseSchema = z.object({ ref: z.string().min(1).max(200) }).strict();

/**
 * The shape of a products write: a list of at most 50 objects and the sale switch. What each product
 * must hold is the service's to say (services/app-record/products.ts), which names every problem at once.
 */
const ProductsSchema = z.object({
  products: z.array(z.record(z.string().max(40), z.unknown())).max(50),
  open: z.boolean().optional(),
}).strict();

const refOf = (req: Request) => ({ owner: String(req.params.owner ?? ''), filename: String(req.params.filename ?? '') });

export function appProductsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  // Unauthenticated money path: keyed by address, so one visitor cannot open card pages without end.
  const buyLimit = rateLimit({ windowMs: 3_600_000, max: 20, keyBy: 'ip' });
  // Reads and completions by the purchase id, which has 90 random bits: a limit against guessing.
  const holderLimit = rateLimit({ windowMs: 600_000, max: 300, keyBy: 'ip' });

  /**
   * The app the route names, resolved (`club` → `club.html`), or the answer already sent. `newSale`:
   * the route lists the products or opens a purchase, so an app closed to new sales is not found.
   * Without it the route is about the purchase in its address, and a closed app is found only by a
   * purchase it holds (routes/apps/sale-app.ts).
   */
  const appOf = (req: Request, res: Response, newSale = false) => saleAppOf(config, storage, req, res,
    newSale ? { newSale } : { holds: appId => hasProductPurchase(storage, config, appId, String(req.params.id ?? '')) });

  // A refusal of the purchase or of the payment provider keeps its code and status.
  const fail = (res: Response, err: unknown): void => {
    if (err instanceof CommerceError || err instanceof PaymentError) { res.status(err.statusCode).json(error(config.nodeId, err.code, err.message)); return; }
    throw err;
  };
  const invalid = (res: Response, issues: z.ZodIssue[]): void => {
    res.status(400).json(error(config.nodeId, 'INVALID_INPUT', issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')));
  };
  router.get('/v1/apps/:owner/:filename/products', async (req, res) => {
    const app = await appOf(req, res, true);
    if (!app) return;
    const declared = await readAppProducts(storage, app.appId);
    const psp = (await storage.getMemory(app.ownerGhii, 'commerce.psp'))?.value ?? undefined;
    const seller = await storage.getGHII(app.ownerGhii);
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json(success(config.nodeId, {
      app: app.appId, name: appDisplayName(app.filename),
      seller: { name: app.owner, display_name: seller?.displayName || app.owner },
      open: !!declared?.open,
      // `test`: the card page takes test cards only and no money moves; a purchase made now is a test purchase.
      mode: sellerMoneyMode(config, psp),
      products: (declared?.products ?? []).map(shownProduct),
    }, [
      { description: 'Buy one product, no account needed', method: 'POST', url: `/v1/apps/${app.owner}/${app.filename}/purchases` },
    ]));
  });

  // The owner's four operations are services/app/product-ops.ts, which aimeat_app_manage runs too.
  // The app's own token may run them when the app's owner is the one signed in.
  router.put('/v1/apps/:owner/:filename/products', requireAuth(), requireScopeOrOwnApp('commerce:sell'), validateBody(ProductsSchema, config.nodeId), async (req, res) =>
    sendAppOp(res, config.nodeId, await setProductsOp(storage, config, req.auth!, refOf(req), req.body)));

  router.get('/v1/apps/:owner/:filename/sale-check', requireAuth(), requireScopeOrOwnApp('commerce:sell'), async (req, res) =>
    sendAppOp(res, config.nodeId, await readSaleCheckOp(storage, config, req.auth!, refOf(req))));

  router.get('/v1/apps/:owner/:filename/purchases', requireAuth(), requireScopeOrOwnApp('commerce:sell'), async (req, res) =>
    sendAppOp(res, config.nodeId, await readSalesOp(storage, config, req.auth!, refOf(req),
      // Named one by one, so the tool parameters and the fields this route reads are the same list (check:field-reach).
      { limit: req.query.limit, offset: req.query.offset, status: req.query.status })));

  router.post('/v1/apps/:owner/:filename/purchases', buyLimit, async (req, res) => {
    const app = await appOf(req, res, true);
    if (!app) return;
    const parsed = BuySchema.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error.issues); return; }
    const b = parsed.data;
    try {
      const out = await openProductPurchase(storage, config, {
        appRef: app.appId, product: b.product, returnUrl: b.return_url,
        ...(b.ref !== undefined ? { ref: b.ref } : {}), ...(b.email !== undefined ? { email: b.email } : {}),
      });
      res.status(201).json(success(config.nodeId, { purchase: out.purchase, url: out.url, ...(out.testMoney ? { test_money: true } : {}) }, [
        { description: 'Finish it when the buyer is back from the card page', method: 'POST', url: `/v1/apps/${app.owner}/${app.filename}/purchases/${out.purchase}/complete` },
      ]));
    } catch (err) { fail(res, err); }
  });

  router.post('/v1/apps/:owner/:filename/purchases/:id/complete', holderLimit, async (req, res) => {
    const app = await appOf(req, res);
    if (!app) return;
    const parsed = CompleteSchema.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error.issues); return; }
    const b = parsed.data;
    try {
      const out = await completeProductPurchase(storage, config, app.appId, String(req.params.id ?? ''), b.handler ? b.instrument : b.stripe_session, {
        ...(b.handler ? { handler: b.handler } : {}),
      });
      res.json(success(config.nodeId, out.view));
    } catch (err) { fail(res, err); }
  });

  router.get('/v1/apps/:owner/:filename/purchases/:id', holderLimit, async (req, res) => {
    const app = await appOf(req, res);
    if (!app) return;
    try {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(success(config.nodeId, await readProductPurchase(storage, config, app.appId, String(req.params.id ?? ''))));
    } catch (err) { fail(res, err); }
  });

  router.post('/v1/apps/:owner/:filename/purchases/:id/use', holderLimit, async (req, res) => {
    const app = await appOf(req, res);
    if (!app) return;
    const parsed = UseSchema.safeParse(req.body ?? {});
    if (!parsed.success) { invalid(res, parsed.error.issues); return; }
    try {
      res.json(success(config.nodeId, await useProductPurchase(storage, config, app.appId, String(req.params.id ?? ''), parsed.data.ref)));
    } catch (err) { fail(res, err); }
  });

  return router;
}
