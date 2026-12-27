/**
 * @file src/routes/apps/membership.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's membership costs and how to buy it, for the door of the app: the node's
 *   own join page (/v1/app-join), the SDK (AIMEAT.iam.membership) and an AI reading it over REST.
 *
 *   GET  /v1/apps/:owner/:filename/membership                — the roles for sale (price, period,
 *        renewal, the seller) and, for a signed-in caller, their own standing. Anyone may read it:
 *        a price is public, and nothing in the answer names another person.
 *   POST /v1/apps/:owner/:filename/membership/guest          — buy without an account: the role and
 *        an email address open Stripe's card page on the owner's Stripe (commerce/membership-guest.ts).
 *   POST /v1/apps/:owner/:filename/membership/guest/complete — finish it when the person comes back
 *        with `stripe_session`; the payment is read back from Stripe.
 *
 *   A signed-in buyer buys through the ordinary checkout (POST /v1/commerce/checkout-sessions with a
 *   `membership` line, then its card page), which is what AIMEAT.iam.membership.buy() does.
 * @structure appMembershipRouter
 * @usage app.use(appMembershipRouter(config, storage)) in routes-loader, before the parameterized app routes
 * @version-history
 *   2026-12-26 — Finishing a guest purchase names a closed app only for a purchase it holds (sale-app.ts).
 *   2026-12-22 — `guest.open` is false also when the server sends no mail or the seller's account is deactivated,
 *     and `me` says which subscription was bought with a test payment or waits (security review portion 34,
 *     F-a5ac4f0b14, F-902f326320, C4).
 *   2026-12-16 — The app is looked up by routes/apps/sale-app.ts, shared with products.ts; the
 *     membership page and a new purchase without an account answer 404 NOT_FOUND for an app the
 *     operator hid, and a purchase opened before the hide is completed (security review portion 22, C2,
 *     remark 2). A member reads their own standing in GET /v1/commerce/subscriptions.
 *   2026-12-07 — The not-found answer names the app as sent (appNotFoundMessage; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.0.0 — 2026-11-27 — Initial (wish-sovelluksen-j-senyyden-voi-myyd-maksu-uusinta-ja-p-ttyminen-).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config-types.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { optionalAuth } from '../../auth/middleware.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { resolveIdentity } from '../../utils/gaii.js';
import { CommerceError } from '../../commerce/errors.js';
import { PaymentError } from '../../commerce/payment-handlers.js';
import { getCarryPlan, getMember, seatsTaken, accountOf } from '../../services/app-members/members.js';
import { appDisplayName } from '../../services/app-record/app-ref.js';
import { listSubscriptions } from '../../commerce/subscriptions.js';
import { membershipExt } from '../../commerce/membership-sale.js';
import { openGuestPurchase, completeGuestPurchase, guestPurchaseRefusal, hasGuestPurchase } from '../../commerce/membership-guest.js';
import { saleAppOf } from './sale-app.js';

const GuestSchema = z.object({
  role: z.string().min(1).max(40),
  email: z.string().min(3).max(254),
  return_url: z.string().regex(/^https?:\/\//).max(2000),
  auto_renew: z.boolean().optional(),
}).strict();

const CompleteSchema = z.object({
  purchase: z.string().min(3).max(40),
  stripe_session: z.string().min(3).max(300).optional(),
  /** Only on a node that runs the test money rail (commerce/test-money-handler.ts). */
  handler: z.string().max(60).optional(),
  instrument: z.string().max(200).optional(),
}).strict();

export function appMembershipRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  // Unauthenticated money paths: keyed by address, so one visitor cannot open card pages without end.
  const guestLimit = rateLimit({ windowMs: 3_600_000, max: 20, keyBy: 'ip' });

  /**
   * The app the route names, resolved (`club` → `club.html`), or the answer already sent. `newSale`:
   * the route shows the roles for sale or opens a purchase, so an app closed to new sales is not found.
   * Without it the route finishes the purchase its body names, and a closed app is found only by a
   * purchase it holds (routes/apps/sale-app.ts).
   */
  const appOf = (req: Request, res: Response, newSale = false) => saleAppOf(config, storage, req, res,
    newSale ? { newSale } : { holds: appId => hasGuestPurchase(storage, (req.body as { purchase?: unknown } | undefined)?.purchase, appId) });

  // A refusal of the checkout or of the payment provider (CommerceError, PaymentError) keeps its code and status.
  const fail = (res: Response, err: unknown): void => {
    if (err instanceof CommerceError || err instanceof PaymentError) { res.status(err.statusCode).json(error(config.nodeId, err.code, err.message)); return; }
    throw err;
  };

  router.get('/v1/apps/:owner/:filename/membership', optionalAuth(), async (req, res) => {
    const app = await appOf(req, res, true);
    if (!app) return;
    const plan = await getCarryPlan(storage, app.appId);
    const forSale = [];
    for (const [role, s] of Object.entries(plan?.sale ?? {})) {
      const days = plan?.terms?.[role]?.days ?? null;
      const cap = plan?.seats?.[role];
      forSale.push({
        role, days, renews: s.renews,
        // A role with no price here is sold only on the owner's own Stripe links.
        ...(typeof s.amount === 'number' ? { amount: s.amount, currency: s.currency } : {}),
        buy_here: typeof s.amount === 'number' && !!days,
        seats_left: typeof cap === 'number' ? Math.max(0, cap - await seatsTaken(storage, app.appId, role)) : null,
      });
    }
    const seller = await storage.getGHII(app.ownerGhii);
    let me: Record<string, unknown> | null = null;
    if (req.auth && !isAnonymousPrincipal(req.auth)) {
      const who = resolveIdentity(req.auth, config.nodeId);
      const account = accountOf(who);
      const isOwner = account === app.owner.toLowerCase();
      const member = isOwner ? null : await getMember(storage, app.appId, account);
      const ext = membershipExt(app.appId);
      const subs = isOwner ? [] : (await listSubscriptions(storage, `${req.auth.owner}@${config.nodeId}`)).filter(s => s.ext === ext);
      me = {
        is_owner: isOwner,
        // The end that counts now: a test payment's time counts only while the seller takes test money.
        member: member ? { role: member.role, expires_at: member.expiresAt, ...(member.paid ? { paid_until: member.expiresAt ?? member.paid.until, renews: member.paid.renews } : {}) } : null,
        subscriptions: subs.map(s => ({
          role: s.plan, active_until: s.active_until, auto_renew: s.auto_renew, active: s.active, ext: s.ext,
          ...(s.test ? { test: true } : {}), ...(s.reason ? { reason: s.reason } : {}), ...(s.renewal_waits ? { renewal_waits: s.renewal_waits } : {}),
        })),
      };
    }
    res.setHeader('Cache-Control', me ? 'private, no-store' : 'public, max-age=60');
    res.json(success(config.nodeId, {
      app: app.appId, name: appDisplayName(app.filename),
      seller: { name: app.owner, display_name: seller?.displayName || app.owner },
      for_sale: forSale,
      // A purchase without an account is an invitation by mail: closed registration refuses it, and so does
      // a server that sends no mail and a seller whose account is deactivated.
      guest: { open: forSale.some(r => r.buy_here) && (await guestPurchaseRefusal(storage, config, app.ownerGhii)) === null },
      me,
    }, [
      { description: 'Buy signed in: a checkout with a membership line', method: 'POST', url: '/v1/commerce/checkout-sessions' },
      { description: 'Buy without an account', method: 'POST', url: `/v1/apps/${app.owner}/${app.filename}/membership/guest` },
    ]));
  });

  router.post('/v1/apps/:owner/:filename/membership/guest', guestLimit, async (req, res) => {
    const app = await appOf(req, res, true);
    if (!app) return;
    const parsed = GuestSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '))); return; }
    try {
      const out = await openGuestPurchase(storage, config, {
        appRef: app.appId, role: parsed.data.role, email: parsed.data.email,
        returnUrl: parsed.data.return_url, ...(parsed.data.auto_renew !== undefined ? { autoRenew: parsed.data.auto_renew } : {}),
      });
      res.status(201).json(success(config.nodeId, { purchase: out.purchase, url: out.url, ...(out.testMoney ? { test_money: true } : {}) }));
    } catch (err) { fail(res, err); }
  });

  router.post('/v1/apps/:owner/:filename/membership/guest/complete', guestLimit, async (req, res) => {
    const app = await appOf(req, res);
    if (!app) return;
    const parsed = CompleteSchema.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '))); return; }
    const b = parsed.data;
    try {
      const out = await completeGuestPurchase(storage, config, b.purchase, b.handler ? b.instrument : b.stripe_session, {
        ...(b.handler ? { handler: b.handler } : {}), sellerGhii: app.ownerGhii, appId: app.appId,
      });
      // The same answer whether the address had an account or got an invitation.
      res.json(success(config.nodeId, {
        status: out.status, next: 'email',
        message: 'The membership is paid. Open the message sent to your email address to continue. If you already have an account with that address, sign in: a notification there tells you about the membership.',
      }));
    } catch (err) { fail(res, err); }
  });

  return router;
}
